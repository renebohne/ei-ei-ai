/**
 * EBB client — issue 018, RED phase (test engineer).
 *
 * Part 1 of 3 (core): the command/response correlation contract, the
 * per-dialect byte discipline, and the surface pins. `./client.js` does not
 * exist yet: every test below is red (module missing) until the green phase
 * implements it. This file IS the contract for:
 *
 * **Construction (D).** `new EbbClient({ transport, profile, framing })`:
 * - `transport` — an ALREADY-OPEN port. Detection owns open() and never
 *   closes (017's lifecycle pin); the caller owns close(). The client never
 *   opens and never closes.
 * - `profile` — the shared DeviceProfile (017); every dialect fact (case,
 *   polarity, limits) is read from it, never re-encoded here.
 * - `framing` — a `ResponseFramer` (015/016) pre-configured for the dialect.
 *   The client owns the read pump and the LineSplitter, registers the
 *   framer's single response callback, and draws correlation from
 *   `DeviceResponse` objects — never from raw lines (§2.3).
 * - The client registers `transport.onDisconnect` in the constructor (one
 *   slot; the client's error channel is how the UI learns of removal — 022).
 *
 * **`send(command, options?)` — one command round-trip (A1).** `command` is
 * the bare wire command (no terminator); the writer applies the profile's
 * case rule and appends `\r` (§2.1 host line rule). Resolves with the
 * correlated `DeviceResponse`. Responses arrive in command order (a serial
 * command processor answers serially), so correlation is FIFO: the oldest
 * pending command gets the next response. Rejects with `EbbCommandError`
 * (fields `command`, `kind`, optional `lines`) when:
 * - `kind: 'timeout'` — no satisfying response within `timeoutMs`
 *   (`EBB_CLIENT_TIMING.responseTimeoutMs`, overridable per call). Legacy's
 *   silence rows (§5.2 N8/N9) are exactly this case; the error names the
 *   command. The wait starts at the WRITE, not at the send() call (flow
 *   control may delay the write first — the pacing tests pin that).
 * - `kind: 'device-error'` — the response was error-classified (`unknown
 *   CMD`, ebb's `!` family — §5.4), OR garbage: a response that completes
 *   without an `OK` line for a command whose dialect reply is OK-terminated
 *   (the no-OK forms are exactly §2.1's: ebb QM/QG/V, legacy/eieiai version
 *   lines). `lines` carries the verbatim response lines.
 * - `kind: 'write-failed'` — the transport rejected the write (port gone).
 * - `kind: 'invalid-command'` — client-side rejection before any write
 *   (§2.1: more than 63 printable chars).
 * A timeout or device-error BREAKS correlation alignment (the next response
 * can no longer be matched with certainty) — the client instance becomes
 * terminal `state: 'error'` and refuses further commands. The UI handles
 * reconnection by re-detecting and building a NEW client; this instance is
 * deliberately not resettable (interpretation, flagged in the red report).
 *
 * **`configurePen(up, down)` (A2).** Values in EBB servo units (83.3 ns).
 * The DEC8 host rule made real: explicit `SC,4`/`SC,5` before any `SP`,
 * polarity-mapped per profile, in the order the golden traces themselves use
 * — legacy `SC,5` (up) then `SC,4` (down) (sp-pen.trace; params inverted,
 * §3.2b); ebb/eieiai `SC,4` (up) then `SC,5` (down) (sc-configure.trace /
 * sp-pen.trace).
 *
 * **Byte discipline (A2).** legacy `commandCase: 'asis'` — registered
 * spellings verbatim (lowercase `v` is the trap: an upper-casing writer gets
 * `unknown CMD` from real hardware and a mock mismatch here); ebb
 * `commandCase: 'upper'` — upper-casing is the one legal rewrite; eieiai
 * 'asis'. Every profile: commands end `\r` and never contain `\n` (§2.1),
 * ≤ 63 printable chars.
 *
 * **`EBB_CLIENT_TIMING` (D).** { responseTimeoutMs: 2000,
 * legacyMarginMs: 50, legacyPenSettleDefaultMs: 500 } — the pacing half of
 * these constants is driven to the millisecond in client-flow.test.ts; this
 * file pins the values and the response-timeout boundary.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockTransport } from '../transport/mock.js';
import type { ScriptStep } from '../transport/mock.js';
import { ResponseFramer } from '../transport/framing.js';
import type { FramingProfile, DeviceResponse } from '../transport/framing.js';
import type { Transport } from '../transport/types.js';
import { PROFILES } from '../profiles/profiles.js';
import type { DeviceProfile, ProfileId } from '../profiles/profiles.js';
import { EbbClient, EBB_CLIENT_TIMING, EbbCommandError } from './client.js';
import type { RunResult } from './client.js';
import { traceResponse, traceSteps } from './client-corpus.js';

const dec = new TextDecoder();

/** Line-idle window for the injected framer — 015's ResponseFramer contract. */
const FRAMER_IDLE_MS = 50;

/** ProfileId → the framer's wire label (015's FramingProfile). */
const FRAMING_PROFILE: Record<ProfileId, FramingProfile> = {
  ebb3: 'ebb',
  'eggduino-legacy': 'legacy',
  eieiai: 'eieiai',
};

/**
 * Builds the client exactly as 022's console will: an ALREADY-OPEN transport
 * (detection owns open(), the caller owns close() — 017's lifecycle pin), the
 * shared profile descriptor, and a ResponseFramer wired for the dialect.
 */
const makeClient = async (
  profileId: ProfileId,
  script: readonly ScriptStep[],
): Promise<{ client: EbbClient; mock: MockTransport }> => {
  const profile: DeviceProfile = PROFILES[profileId];
  const mock = new MockTransport(script);
  await mock.open({ baud: profile.baud });
  const client = new EbbClient({
    transport: mock,
    profile,
    framing: new ResponseFramer({ profile: FRAMING_PROFILE[profileId], idleMs: FRAMER_IDLE_MS }),
  });
  return { client, mock };
};

/** Every write so far, decoded — the byte-discipline observable. */
const writesOf = (mock: MockTransport): string[] => mock.writes.map((b) => dec.decode(b));

/** Fire a send and advance fake time so the response can land. */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

// The three identity lines, straight from the golden corpus (§3.1).
const EBB_VERSION_WIRE = traceResponse('ebb', 'version', 'V\r'); // answers V\r and v\r alike
const LEGACY_VERSION_WIRE = traceResponse('legacy', 'version', 'v\r');
const EIEIAI_VERSION_WIRE = traceResponse('eieiai', 'version', 'v\r');

describe('EbbClient surface — constructor, states, constants (issue 018 D)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins the documented client timing constants', () => {
    // responseTimeoutMs: legacy wait-for-OK loops need a timeout (§2.3 legacy
    // rule 1); the host only writes when the device is idle, so ACKs are
    // prompt — 2 s covers a very slow ACK (the L2 flow test scripts 800 ms)
    // with a wide margin. legacyMarginMs and legacyPenSettleDefaultMs are the
    // §9 pacing numbers driven to the millisecond in client-flow.test.ts.
    expect(EBB_CLIENT_TIMING.responseTimeoutMs).toBe(2000);
    expect(EBB_CLIENT_TIMING.legacyMarginMs).toBe(50);
    expect(EBB_CLIENT_TIMING.legacyPenSettleDefaultMs).toBe(500);
  });

  it('a fresh client is idle; control calls before any run reject', async () => {
    const { client, mock } = await makeClient('eieiai', []);
    expect(client.state).toBe('idle');
    await expect(client.pause()).rejects.toThrow();
    await expect(client.resume()).rejects.toThrow();
    await expect(client.stop()).rejects.toThrow();
    expect(client.state).toBe('idle'); // a rejected control call is not a state change
    expect(mock.writes).toHaveLength(0); // nothing was written into the port
    await mock.close();
  });

  it('start() while a run is active rejects — one run at a time', async () => {
    const script: ScriptStep[] = [{ expect: 'SM,1000,400,0\r', response: 'OK\r\n' }];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    let settled: RunResult | undefined;
    const run = client
      .start([{ kind: 'move', durationMs: 1000, axis1: 400, axis2: 0 }])
      .then((result) => {
        settled = result;
        return result;
      });
    await advance(100);
    expect(client.state).toBe('running');
    await expect(client.start([{ kind: 'delay', durationMs: 10 }])).rejects.toThrow();
    await advance(2100); // the first run's window ends and it completes
    const result = await run;
    expect(result.outcome).toBe('complete');
    expect(settled).toBeDefined();
    await mock.close();
  });
});

describe('command/response correlation — send() (issue 018 A1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves a data+OK response with the full DeviceResponse (legacy QP boot row)', async () => {
    // legacy qp-pen.trace row 1 (also §2.2): QP at boot -> `1\r\nOK\r\n`.
    const script: ScriptStep[] = [
      { expect: 'QP\r', response: traceResponse('legacy', 'qp-pen', 'QP\r') },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const pending = client.send('QP');
    await advance(200);
    const response: DeviceResponse = await pending;
    expect(response.lines).toEqual(['1', 'OK']);
    expect(response.completedBy).toBe('ok');
    expect(response.error).toBe(false);
    expect(writesOf(mock)).toEqual(['QP\r']);
    await mock.close();
  });

  it('correlates two in-flight sends FIFO — each promise gets its own response', async () => {
    // QP (qp-pen.trace row 1) then QN (qn-boot.trace) — both immediate
    // commands, so two sends may be pending at once; responses come back in
    // command order and each resolves its own promise.
    const script: ScriptStep[] = [
      { expect: 'QP\r', response: traceResponse('legacy', 'qp-pen', 'QP\r') },
      { expect: 'QN\r', response: traceResponse('legacy', 'qn-boot', 'QN\r') },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const qp = client.send('QP');
    const qn = client.send('QN');
    await advance(200);
    const [qpResponse, qnResponse] = await Promise.all([qp, qn]);
    expect(qpResponse.lines).toEqual(['1', 'OK']); // QP's answer went to QP's promise
    expect(qnResponse.lines).toEqual(['0', 'OK']); // QN's answer went to QN's promise
    expect(writesOf(mock)).toEqual(['QP\r', 'QN\r']);
    await mock.close();
  });

  it('a missing OK rejects after the per-command timeout with the command named (legacy EM silence, N8)', async () => {
    // neg-N08-em-silence.trace: `EM\r` -> @silence — zero bytes. §2.3 legacy
    // rule 1: "Wait-for-OK loops need a timeout". This IS that timeout.
    const script: ScriptStep[] = [{ expect: 'EM\r' }];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    let caught: EbbCommandError | undefined;
    const pending = client.send('EM').catch((err: unknown) => {
      caught = err as EbbCommandError;
    });
    await advance(EBB_CLIENT_TIMING.responseTimeoutMs - 1); // t≈1999
    expect(caught).toBeUndefined(); // still waiting — the timeout has not expired
    await advance(3); // ≈2000: the timeout expires
    await pending;
    expect(caught).toBeInstanceOf(EbbCommandError);
    expect(caught!.command).toBe('EM');
    expect(caught!.kind).toBe('timeout');
    expect(caught!.message).toContain('EM'); // the command is named in the error
    expect(writesOf(mock)).toEqual(['EM\r']);
    await mock.close();
  });

  it('a timed-out command breaks correlation — the client instance is terminal and refuses further commands', async () => {
    // After a timeout the NEXT response can no longer be matched with
    // certainty (the late ACK may still arrive), so the safe semantics are a
    // terminal error state: no further writes from this instance; the UI
    // reconnects (re-detect, new client). "Safe stop; clean state for
    // reconnect" — the disconnect/timeout half of the issue's What.
    const script: ScriptStep[] = [{ expect: 'EM\r' }]; // N8 silence
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const pending = client.send('EM').catch(() => {});
    await advance(EBB_CLIENT_TIMING.responseTimeoutMs + 100);
    await pending;
    expect(client.state).toBe('error');
    await expect(client.send('EM,1')).rejects.toThrow();
    expect(client.state).toBe('error');
    expect(mock.writes).toHaveLength(1); // the refused send never reached the wire
    await mock.close();
  });

  it('a per-command {timeoutMs} overrides the default wait', async () => {
    const script: ScriptStep[] = [{ expect: 'QP\r' }]; // silence — no OK is coming
    const { client, mock } = await makeClient('eggduino-legacy', script);
    let caught: EbbCommandError | undefined;
    const pending = client.send('QP', { timeoutMs: 500 }).catch((err: unknown) => {
      caught = err as EbbCommandError;
    });
    await advance(499);
    expect(caught).toBeUndefined();
    await advance(3); // ≈500 — the override expires
    await pending;
    expect(caught).toBeInstanceOf(EbbCommandError);
    expect(caught!.kind).toBe('timeout');
    expect(writesOf(mock)).toEqual(['QP\r']);
    await mock.close();
  });

  it('an error-classified response rejects with kind device-error (eieiai SL,128, N27)', async () => {
    // neg-N27-sl-range.trace row 1: SL,128 -> `unknown CMD\r\n`. The client
    // never deliberately sends this to a device; the row pins the
    // error-classification path (§5.4 — the framer flags the line, the
    // client turns it into a rejection carrying the verbatim lines).
    const script: ScriptStep[] = [
      { expect: 'SL,128\r', response: traceResponse('eieiai', 'neg-N27-sl-range', 'SL,128\r') },
    ];
    const { client, mock } = await makeClient('eieiai', script);
    let caught: EbbCommandError | undefined;
    const pending = client.send('SL,128').catch((err: unknown) => {
      caught = err as EbbCommandError;
    });
    await advance(200); // the error line completes the response by line-idle
    await pending;
    expect(caught).toBeInstanceOf(EbbCommandError);
    expect(caught!.kind).toBe('device-error');
    expect(caught!.command).toBe('SL,128');
    expect(caught!.lines).toEqual(['unknown CMD']);
    expect(caught!.message).toContain('unknown CMD');
    expect(client.state).toBe('error'); // a device refusal is as fatal as a timeout
    expect(writesOf(mock)).toEqual(['SL,128\r']);
    await mock.close();
  });

  it('a rejected transport write surfaces as kind write-failed', async () => {
    // The real transports reject when the port closed underneath the client
    // (WebSerial) — the error kind is how the UI tells that apart from a
    // device refusal.
    const closedPort: Transport = {
      open: () => Promise.resolve(),
      close: () => Promise.resolve(),
      write: () => Promise.reject(new Error('port closed')),
      // A port that never yields bytes: the read pump parks, nothing races
      // the rejected write.
      async *read(): AsyncIterable<Uint8Array> {
        await new Promise<void>(() => {});
      },
      onDisconnect: () => {},
    };
    const profile = PROFILES.eieiai;
    const client = new EbbClient({
      transport: closedPort,
      profile,
      framing: new ResponseFramer({ profile: 'eieiai', idleMs: FRAMER_IDLE_MS }),
    });
    let caught: EbbCommandError | undefined;
    const pending = client.send('QP').catch((err: unknown) => {
      caught = err as EbbCommandError;
    });
    await advance(100);
    await pending;
    expect(caught).toBeInstanceOf(EbbCommandError);
    expect(caught!.kind).toBe('write-failed');
    expect(caught!.command).toBe('QP');
  });

  it('notifies onDisconnect listeners and rejects pendingJson when transport disconnects while idle', async () => {
    const script: ScriptStep[] = [
      { expect: '{"cmd":"status"}\n', disconnect: true, delayMs: 10 },
    ];
    const { client, mock } = await makeClient('eieiai', script);
    const onDisconnectCalls: number[] = [];
    const unsubscribe = client.onDisconnect(() => {
      onDisconnectCalls.push(1);
    });

    let caughtJson: unknown;
    const jsonPromise = client.sendJson({ cmd: 'status' }).catch((err: unknown) => {
      caughtJson = err;
    });

    await advance(50);
    await jsonPromise;

    expect(onDisconnectCalls).toEqual([1]);
    expect(caughtJson).toBeInstanceOf(EbbCommandError);
    expect((caughtJson as EbbCommandError).kind).toBe('disconnected');
    expect(client.state).toBe('error');
    unsubscribe();
    await mock.close();
  });
});

describe('byte discipline per dialect (issue 018 A2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('legacy: send("v") writes the registered lowercase spelling verbatim and the no-OK version line resolves by line-idle', async () => {
    // §3.1: ONLY lowercase `v` is registered (case-sensitive strncmp, N6).
    // commandCase 'asis' means the writer must not rewrite anything — the
    // mock's byte-exact `expect` fails an upper-casing implementation.
    // §3.1/§2.3: no OK after the version line; the response completes by
    // line-idle and still satisfies the send.
    const script: ScriptStep[] = [{ expect: 'v\r', response: LEGACY_VERSION_WIRE }];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const pending = client.send('v');
    await advance(200); // > the framer's idle window
    const response = await pending;
    expect(writesOf(mock)).toEqual(['v\r']);
    expect(response.completedBy).toBe('idle');
    expect(response.error).toBe(false);
    expect(response.lines).toEqual([LEGACY_VERSION_WIRE.slice(0, -2)]); // the verbatim line, CRLF stripped
    await mock.close();
  });

  it('ebb: commandCase upper — lowercase input is upper-cased on the wire (v -> V) and the version response resolves', async () => {
    // The one profile where rewriting is legal (E2§Syntax, case-insensitive).
    // ebb/version.trace documents both spellings answered identically; the
    // client's writer sends the official `V\r`.
    const script: ScriptStep[] = [{ expect: 'V\r', response: EBB_VERSION_WIRE }];
    const { client, mock } = await makeClient('ebb3', script);
    const pending = client.send('v');
    await advance(200);
    const response = await pending;
    expect(writesOf(mock)).toEqual(['V\r']);
    expect(response.completedBy).toBe('idle'); // no OK after the version line (§3.1)
    expect(response.lines).toEqual([EBB_VERSION_WIRE.slice(0, -2)]);
    await mock.close();
  });

  it('eieiai: registered spellings as-is — send("v") writes `v\\r` and the version line resolves', async () => {
    // 'asis' here is the same verbatim-spelling rule as legacy (eieiai's case
    // tolerance is on the DEVICE side — the writer does not exploit it).
    const script: ScriptStep[] = [{ expect: 'v\r', response: EIEIAI_VERSION_WIRE }];
    const { client, mock } = await makeClient('eieiai', script);
    const pending = client.send('v');
    await advance(200);
    const response = await pending;
    expect(writesOf(mock)).toEqual(['v\r']);
    expect(response.completedBy).toBe('idle');
    expect(response.lines).toEqual([EIEIAI_VERSION_WIRE.slice(0, -2)]);
    await mock.close();
  });

  it('legacy configurePen: SC,5 = pen UP, SC,4 = pen DOWN (inverted polarity), SC,5 first — corpus rows', async () => {
    // legacy/sp-pen.trace opens with exactly these two rows (SC,5,13000 then
    // SC,4,14000 — §3.2b LEGACY DIVERGENCE: param 5 sets pen-UP on legacy).
    // The client maps logical up/down onto the profile's inverted params and
    // keeps the trace's own order. DEC8: hosts send explicit SC before SP.
    const script: ScriptStep[] = traceSteps('legacy', 'sp-pen').slice(0, 2);
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const pending = client.configurePen(13000, 14000);
    await advance(200);
    await pending;
    const wire = writesOf(mock);
    expect(wire).toEqual(['SC,5,13000\r', 'SC,4,14000\r']);
    for (const command of wire) {
      expect(command.endsWith('\r')).toBe(true); // §2.1: the host line rule is CR-terminated
      expect(command.includes('\n')).toBe(false); // legacy never executes LF-only lines (SC:80,117)
    }
    await mock.close();
  });

  it('eieiai configurePen: SC,4 = pen UP, SC,5 = pen DOWN (official polarity), SC,4 first — corpus rows', async () => {
    // eieiai/sp-pen.trace rows 1-2 (SC,4,12000 then SC,5,16000 — official
    // param meaning, DEC8).
    const script: ScriptStep[] = traceSteps('eieiai', 'sp-pen').slice(0, 2);
    const { client, mock } = await makeClient('eieiai', script);
    const pending = client.configurePen(12000, 16000);
    await advance(200);
    await pending;
    expect(writesOf(mock)).toEqual(['SC,4,12000\r', 'SC,5,16000\r']);
    await mock.close();
  });

  it('ebb configurePen: SC,4 = pen UP, SC,5 = pen DOWN, SC,4 first — corpus rows', async () => {
    // ebb/sc-configure.trace rows 1-2 (SC,4,8000 then SC,5,16000, D9).
    const script: ScriptStep[] = traceSteps('ebb', 'sc-configure');
    const { client, mock } = await makeClient('ebb3', script);
    const pending = client.configurePen(8000, 16000);
    await advance(200);
    await pending;
    expect(writesOf(mock)).toEqual(['SC,4,8000\r', 'SC,5,16000\r']);
    await mock.close();
  });

  it('rejects a command beyond the 63-printable-char host line rule before any write (§2.1)', async () => {
    // §2.1 host line rule: send ≤ 63 printable chars + `\r` — safe on every
    // profile. A 64-char command is refused client-side, never on the wire
    // (legacy would silently truncate at 63 and execute the remainder,
    // SC.h:37-39 — the guard exists to make that impossible).
    const { client, mock } = await makeClient('eggduino-legacy', []);
    const tooLong = `SM,1000,${'1'.repeat(56)}`; // 64 printable chars
    expect(tooLong.length).toBe(64);
    let caught: EbbCommandError | undefined;
    const pending = client.send(tooLong).catch((err: unknown) => {
      caught = err as EbbCommandError;
    });
    await advance(100);
    await pending;
    expect(caught).toBeInstanceOf(EbbCommandError);
    expect(caught!.kind).toBe('invalid-command');
    expect(caught!.command).toBe(tooLong);
    expect(mock.writes).toHaveLength(0); // nothing reached the wire
    await mock.close();
  });
});
