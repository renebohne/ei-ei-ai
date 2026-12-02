/**
 * MockTransport — issue 015, RED phase (test engineer).
 *
 * `./mock.js` does not exist yet: every test below is red until the green
 * phase implements it.
 *
 * Contract being pinned:
 * - `new MockTransport(script)` — an ordered list of ScriptSteps. Each
 *   `write()` consumes the next step in order (one step per write; the
 *   script IS the scenario).
 * - Step semantics: `expect` (when present) must match the written bytes
 *   exactly or write() rejects — naming both decoded strings in the error —
 *   and the step is NOT consumed; a matching write emits `response` as ONE
 *   read chunk after `delayMs` of simulated time (global setTimeout; tests
 *   drive it with vitest fake timers so the whole WebUI can be TDD'd
 *   deterministically without real sleeps); a step with `disconnect: true`
 *   fires the onDisconnect callback after its delay and ends the byte
 *   stream (further writes reject). A step with neither response nor
 *   disconnect is silence (legacy §5 N8/N9 rows).
 * - `writes` records EVERY write() call in call order — accepted or
 *   rejected — so tests can assert what the host sent.
 * - `close()` is idempotent, ends read() iteration cleanly, and does NOT
 *   fire onDisconnect (an explicit close is not a device removal).
 *   `onDisconnect` holds one callback slot; a later registration replaces
 *   the earlier one.
 * - State machine: write before open rejects; double open rejects; write
 *   after close or disconnect rejects; write past the end of the script
 *   rejects.
 *
 * Future mapping point (issue 003 — deliberate deferral, not a TODO):
 * golden scenarios in `protocol/fixtures/` will freeze byte-exact
 * request/response rows with timing metadata (per
 * `protocol/fixture-seeds.md`). The loader is a thin adapter that maps each
 * row onto ScriptStep mechanically — request bytes → `expect`, response
 * bytes → `response`, row timing → `delayMs` — so the mock surface here is
 * kept byte-exact and fixture-shaped on purpose.
 *
 * Seed rows used inline below (protocol/fixture-seeds.md): eieiai `v\r`
 * handshake (§3.1), legacy `SP,2` double response (§3.3 / N10), legacy
 * `EM\r` silence (N8), ebb `QM\r` no-OK with LF-CR ending (§3.7).
 *
 * Mock-level timing note: legacy's "never write into the post-ACK delay
 * windows" rule (§0.3 legacy rule 5, EP§9) is job-engine pacing; the
 * per-step delayMs here is exactly what lets those future tests script the
 * unserviced window deterministically.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockTransport } from './mock.js';
import type { ScriptStep } from './mock.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

// eieiai §3.1 handshake response — no OK after the version line (DEC3).
const EIEIAI_VERSION = 'EBBv13_and_above Protocol emulated by eieiai V0.1\r\n';

const startReading = (mock: MockTransport): { chunks: Uint8Array[]; done: Promise<void> } => {
  const chunks: Uint8Array[] = [];
  const done = (async () => {
    for await (const chunk of mock.read()) chunks.push(chunk);
  })();
  return { chunks, done };
};

describe('MockTransport — scripted request→response replay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('replays a scripted sequence in order, one chunk per response', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: EIEIAI_VERSION }, // eieiai §3.1 handshake
      { expect: 'SP,2\r', response: 'unknown CMD\r\nOK\r\n', delayMs: 30 }, // legacy §3.3/N10 double response
    ]);
    await mock.open({ baud: 9600 });
    const { chunks, done } = startReading(mock);

    await mock.write(enc('v\r'));
    await vi.advanceTimersByTimeAsync(0);
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION]);
    expect(chunks[0]).toBeInstanceOf(Uint8Array);

    await mock.write(enc('SP,2\r'));
    await vi.advanceTimersByTimeAsync(29);
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION]); // delay not yet elapsed
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION, 'unknown CMD\r\nOK\r\n']);

    await mock.close();
    await done;
  });

  it('captures every write attempt — accepted or rejected — in call order', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: EIEIAI_VERSION },
      { expect: 'v\r', response: EIEIAI_VERSION },
    ]);
    await mock.open({ baud: 9600 });
    await mock.write(enc('V\r')).catch(() => {}); // recorded even though it mismatches
    await mock.write(enc('v\r'));
    expect(mock.writes.map(dec)).toEqual(['V\r', 'v\r']);
    await mock.close();
  });

  it('rejects a mismatched write with a descriptive error and does not consume the step', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_VERSION }]);
    await mock.open({ baud: 9600 });
    const { chunks, done } = startReading(mock);

    let message = '';
    try {
      await mock.write(enc('V\r'));
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain('v\r'); // the expected bytes are named
    expect(message).toContain('V\r'); // the actual bytes are named

    await mock.write(enc('v\r')); // step 0 was not consumed — it is still there
    await vi.advanceTimersByTimeAsync(0);
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION]);
    await mock.close();
    await done;
  });

  it('holds legacy byte discipline: "v\\n" (no CR) and "V\\r" (wrong case) both miss (§0.3 legacy rules 3–4)', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_VERSION }]);
    await mock.open({ baud: 9600 });
    const { chunks, done } = startReading(mock);

    await expect(mock.write(enc('v\n'))).rejects.toThrow(); // LF never executes (SC:80,117)
    await expect(mock.write(enc('V\r'))).rejects.toThrow(); // case-sensitive match (SC:99, N6)
    await mock.write(enc('v\r'));
    await vi.advanceTimersByTimeAsync(0);
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION]);
    await mock.close();
    await done;
  });

  it('emits a response only after its scripted delay', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_VERSION, delayMs: 40 }]);
    await mock.open({ baud: 9600 });
    const { chunks, done } = startReading(mock);

    await mock.write(enc('v\r'));
    expect(chunks).toEqual([]); // not emitted synchronously
    await vi.advanceTimersByTimeAsync(39);
    expect(chunks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION]);
    await mock.close();
    await done;
  });

  it('emits nothing for a silent step (legacy EM\\r — N8)', async () => {
    const mock = new MockTransport([{ expect: 'EM\r' }]);
    await mock.open({ baud: 9600 });
    const { chunks, done } = startReading(mock);

    await mock.write(enc('EM\r'));
    await vi.advanceTimersByTimeAsync(2000); // bootloader-scale silence
    expect(chunks).toEqual([]);
    await mock.close();
    await done;
  });

  it('fires the scripted disconnect after its delay and ends the byte stream', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: EIEIAI_VERSION, delayMs: 5 },
      { expect: 'QM\r', disconnect: true, delayMs: 30 },
    ]);
    await mock.open({ baud: 9600 });
    const { done } = startReading(mock);
    let disconnects = 0;
    mock.onDisconnect(() => {
      disconnects += 1;
    });

    await mock.write(enc('v\r'));
    await vi.advanceTimersByTimeAsync(5);
    await mock.write(enc('QM\r'));
    await vi.advanceTimersByTimeAsync(29);
    expect(disconnects).toBe(0); // not before the scripted moment
    await vi.advanceTimersByTimeAsync(1);
    expect(disconnects).toBe(1);

    await done; // read() iteration ends on the disconnect
    await expect(mock.write(enc('SP,0\r'))).rejects.toThrow(); // the port is gone
    await mock.close();
  });

  it('ends read() iteration cleanly on close(), delivering buffered chunks first', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_VERSION }]);
    await mock.open({ baud: 9600 });
    const { chunks, done } = startReading(mock);

    await mock.write(enc('v\r'));
    await vi.advanceTimersByTimeAsync(0);
    await mock.close();
    await done; // resolves — no hang, no rejection
    expect(chunks.map(dec)).toEqual([EIEIAI_VERSION]);
  });

  it('ends a read() started after close with no chunks', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_VERSION }]);
    await mock.open({ baud: 9600 });
    await mock.close();
    const seen: string[] = [];
    for await (const chunk of mock.read()) seen.push(dec(chunk));
    expect(seen).toEqual([]);
  });

  it('does not fire onDisconnect on explicit close', async () => {
    let disconnects = 0;
    const mock = new MockTransport([]);
    mock.onDisconnect(() => {
      disconnects += 1;
    });
    await mock.open({ baud: 9600 });
    await mock.close();
    expect(disconnects).toBe(0);
  });

  it('keeps one disconnect callback slot — a later registration replaces the earlier', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const mock = new MockTransport([{ expect: 'v\r', disconnect: true }]);
    mock.onDisconnect(first);
    mock.onDisconnect(second);
    await mock.open({ baud: 9600 });
    await mock.write(enc('v\r'));
    await vi.advanceTimersByTimeAsync(0);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('rejects write before open, rejects a double open, and makes close idempotent', async () => {
    const mock = new MockTransport([]);
    await expect(mock.write(enc('v\r'))).rejects.toThrow();
    await mock.open({ baud: 9600 });
    await expect(mock.open({ baud: 9600 })).rejects.toThrow();
    await mock.close();
    await mock.close(); // idempotent — resolves rather than rejecting
  });

  it('rejects write after close', async () => {
    const mock = new MockTransport([]);
    await mock.open({ baud: 9600 });
    await mock.close();
    await expect(mock.write(enc('v\r'))).rejects.toThrow();
  });

  it('rejects a write past the end of the script', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_VERSION }]);
    await mock.open({ baud: 9600 });
    await mock.write(enc('v\r'));
    await expect(mock.write(enc('QM\r'))).rejects.toThrow();
    await mock.close();
  });

  it('replays one scripted scenario byte-identically across two runs (determinism)', async () => {
    const script: ScriptStep[] = [
      { expect: 'v\r', response: EIEIAI_VERSION, delayMs: 7 }, // eieiai §3.1 handshake
      { expect: 'SP,2\r', response: 'unknown CMD\r\nOK\r\n', delayMs: 30 }, // legacy §3.3/N10
      { expect: 'EM\r' }, // legacy N8 silence
      { expect: 'QM\r', response: 'QM,0,0,0,0\n\r', delayMs: 12 }, // ebb §3.7 no-OK, LF-CR
      { expect: 'QM\r', disconnect: true, delayMs: 25 }, // cable pulled mid-session
    ];

    const run = async () => {
      const mock = new MockTransport(script);
      let disconnects = 0;
      mock.onDisconnect(() => {
        disconnects += 1;
      });
      await mock.open({ baud: 9600 });
      const { chunks, done } = startReading(mock);

      await mock.write(enc('v\r'));
      await vi.advanceTimersByTimeAsync(7);
      const s1 = chunks.map(dec);

      await mock.write(enc('SP,2\r'));
      await vi.advanceTimersByTimeAsync(30);
      const s2 = chunks.map(dec);

      await mock.write(enc('EM\r'));
      await vi.advanceTimersByTimeAsync(2000); // silence
      const s3 = chunks.map(dec);

      await mock.write(enc('QM\r'));
      await vi.advanceTimersByTimeAsync(12);
      const s4 = chunks.map(dec);

      await mock.write(enc('QM\r'));
      await vi.advanceTimersByTimeAsync(25);
      await done;
      const s5 = chunks.map(dec);

      return { snaps: [s1, s2, s3, s4, s5], writes: mock.writes.map(dec), disconnects };
    };

    const first = await run();
    const second = await run();
    expect(second).toEqual(first); // byte-identical replay

    // ...and the replay matches the seed rows, not just itself:
    expect(first.snaps[0]).toEqual([EIEIAI_VERSION]);
    expect(first.snaps[1]).toEqual([EIEIAI_VERSION, 'unknown CMD\r\nOK\r\n']);
    expect(first.snaps[2]).toEqual(first.snaps[1]); // N8: silence adds nothing
    expect(first.snaps[3]).toEqual([...first.snaps[2], 'QM,0,0,0,0\n\r']);
    expect(first.snaps[4]).toEqual(first.snaps[3]); // the disconnect emits no bytes
    expect(first.writes).toEqual(['v\r', 'SP,2\r', 'EM\r', 'QM\r', 'QM\r']);
    expect(first.disconnects).toBe(1);
  });
});
