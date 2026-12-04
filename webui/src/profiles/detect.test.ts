/**
 * Device detection — issue 017, RED phase (test engineer).
 *
 * `./detect.js` does not exist yet: every test below is red (module
 * missing) until the green phase implements the §2.5/PP§6.3 handshake over
 * a `Transport`.
 *
 * ## What is pinned
 *
 * **The universal probe.** Detection sends exactly `v\r` — lowercase. §3.1:
 * stock EBB is case-insensitive and answers `v\r` with the same version
 * line as `V\r`; legacy answers ONLY lowercase `v`; eieiai answers both.
 * One probe spelling classifies all three profiles, avoids the `V\r` →
 * `unknown CMD` noise on legacy, and needs no per-profile branching. (The
 * ebb3 profile's `versionCommand: 'V'` documents the official spelling;
 * the probe constant here is deliberately the universal one.)
 *
 * **The timeline** (`DETECTION_TIMING`, §2.5 "wait after open and
 * re-probe; it must not treat that silence as 'no device'"):
 * - `initialSilenceMs = 2000` — opening the port asserts DTR → the Uno
 *   resets → ~1.5–2 s of bootloader silence. Detection waits the FULL
 *   upper bound after open() before the first probe, so the probe
 *   normally lands after the bootloader.
 * - `probeTimeoutMs = 2500` — per-probe budget for the version line,
 *   strictly larger than the 2 s bootloader window so a device whose
 *   bootloader runs long (plus line latency) still answers in time.
 * - `maxProbes = 2` — one probe plus ONE re-probe ("re-probe rather than
 *   fail fast", §2.5). No third attempt.
 *
 * Total worst case: open at t=0 → probe #1 at t=2000 → probe #2 at
 * t=4500 → give up at t=7000 with the conservative fallback.
 *
 * **Classification** (§3.1 greps — CASE-SENSITIVE substrings):
 * `EB Firmware Version` → ebb3; `Eggduino-Firmware` → legacy;
 * `eieiai` → eieiai. The all-lowercase `eieiai` token is load-bearing
 * (DEC24) — a mis-cased token is ambiguity, not a match.
 *
 * **Ambiguity → conservative fallback, never a refusal** (PP§6.3 step 5,
 * §7 "ambiguity is not evidence of 3.x"): garbage replies, both probes
 * timing out, an empty/ended byte stream, mis-cased identity tokens — all
 * resolve `{ profileId: 'ebb3', identityLine: null, baud, fallback: true }`.
 * The ONLY rejection is a classified EBB **3.x** line (PP§6.3 step 6,
 * §1.4): `UnsupportedEbbFirmwareError` carrying the extracted firmware.
 *
 * **eieiai in v1 is version-grep ONLY** (D15): no `{"cmd":"hello"}` is
 * sent and no capabilities are loaded — that half is deferred to 002.
 *
 * **Lifecycle:** detection opens the transport itself (baud from options,
 * default 9600, D11) and NEVER closes it — the caller owns the port
 * (022's console keeps it for plotting; a failed probe path closes it
 * itself). Multi-baud candidate retry (9600 → 115200) is deferred to 002
 * with the eieiai capability load; v1 detection is single-baud.
 *
 * **Identity bytes are the golden corpus, not retyped constants**: the
 * version lines below are parsed at runtime from
 * `protocol/fixtures/{ebb,legacy,eieiai}/version.trace` (the
 * `--> v\r` exchange), so these tests fail if the corpus changes shape.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { MockTransport } from '../transport/mock.js';
import type { Transport } from '../transport/types.js';
import type { OpenOptions } from '../transport/types.js';
import {
  detectDevice,
  detectGrblDevice,
  parseEbbFirmwareVersion,
  UnsupportedEbbFirmwareError,
  DETECTION_TIMING,
} from './detect.js';
import type { DetectionResult } from './detect.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

// The pinned timeline (see module doc). These literals are the contract;
// DETECTION_TIMING must agree with them, and the boundary tests below
// drive the machine to exactly these instants.
const DTR_WAIT_MS = 2000;
const PROBE_TIMEOUT_MS = 2500;

/**
 * Transport wrapper that records every open()'s options — the only way to
 * observe the baud detection chose (MockTransport itself ignores it, by
 * design: a scripted device has no wire).
 */
class OpenSpy implements Transport {
  readonly opens: OpenOptions[] = [];

  constructor(private readonly inner: Transport) {}

  async open(options: OpenOptions): Promise<void> {
    this.opens.push({ ...options });
    await this.inner.open(options);
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  write(data: Uint8Array): Promise<void> {
    return this.inner.write(data);
  }

  read(): AsyncIterable<Uint8Array> {
    return this.inner.read();
  }

  onDisconnect(cb: () => void): void {
    this.inner.onDisconnect(cb);
  }
}

// --- golden-corpus loading -------------------------------------------------
//
// The trace files record wire bytes in escaped notation (`\r`/`\n` are two
// literal characters in the file; verified byte-level), one `--> request`
// exchange per block with the response lines that follow. Test-side
// scaffolding only — the production fixture loader (003/018) is a separate
// deliverable.

interface TraceExchange {
  request: string;
  responses: string[];
}

function unescapeWire(s: string): string {
  return s.replaceAll('\\r', '\r').replaceAll('\\n', '\n');
}

function parseExchanges(traceText: string): TraceExchange[] {
  const exchanges: TraceExchange[] = [];
  let current: TraceExchange | null = null;
  for (const rawLine of traceText.split('\n')) {
    const line = rawLine.trimEnd();
    if (line.startsWith('--> ')) {
      current = { request: unescapeWire(line.slice(4)), responses: [] };
      exchanges.push(current);
    } else if (line.startsWith('<-- ') && current !== null) {
      current.responses.push(unescapeWire(line.slice(4)));
    }
  }
  return exchanges;
}

function versionResponse(traceName: 'ebb' | 'legacy' | 'eieiai', request: string): string {
  const url = new URL(`../../../protocol/fixtures/${traceName}/version.trace`, import.meta.url);
  const exchange = parseExchanges(readFileSync(url, 'utf8')).find((e) => e.request === request);
  if (exchange === undefined) {
    throw new Error(`no '--> ${request}' exchange in ${traceName}/version.trace`);
  }
  if (exchange.responses.length !== 1) {
    // §3.1: the version response is ONE data line and never sends OK.
    throw new Error(`expected one response line for '${request}' in ${traceName}, got ${exchange.responses.length}`);
  }
  return exchange.responses[0];
}

/** The identity line without its CRLF — the verbatim line the splitter emits. */
const wireLine = (wire: string): string => {
  if (!wire.endsWith('\r\n')) {
    throw new Error(`fixture response lacks the CRLF terminator: ${JSON.stringify(wire)}`);
  }
  return wire.slice(0, -2);
};

// The real identity bytes, straight from the golden corpus (§3.1 matrix).
const EBB_IDENTITY = versionResponse('ebb', 'v\r');
const LEGACY_IDENTITY = versionResponse('legacy', 'v\r');
const EIEIAI_IDENTITY = versionResponse('eieiai', 'v\r');
const EBB_LINE = wireLine(EBB_IDENTITY);
const LEGACY_LINE = wireLine(LEGACY_IDENTITY);
const EIEIAI_LINE = wireLine(EIEIAI_IDENTITY);

// A synthesized 3.x identity (D9): no capture exists — 3.x is out of
// oracle scope (§1.1) and §7 pins only "the V response format differs on
// 3.x". The line mirrors the 2.x shape with a 3.x version substring.
const EBB_3X_IDENTITY = 'EBBv13_and_above EB Firmware Version 3.0.1\r\n';
const EBB_3X_LINE = wireLine(EBB_3X_IDENTITY);

describe('detectDevice — the §2.5 / PP§6.3 handshake over a Transport', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins the documented detection timeline constants (§2.5 DTR window; one re-probe)', () => {
    expect(DETECTION_TIMING.initialSilenceMs).toBe(DTR_WAIT_MS);
    expect(DETECTION_TIMING.probeTimeoutMs).toBe(PROBE_TIMEOUT_MS);
    expect(DETECTION_TIMING.maxProbes).toBe(2);
  });

  it('waits out the DTR window after open, then probes once with the universal "v\\r" and classifies the legacy identity from the golden trace', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: LEGACY_IDENTITY }]);
    const spy = new OpenSpy(mock);
    let settled: DetectionResult | undefined;
    const detection = detectDevice(spy).then((result) => {
      settled = result;
      return result;
    });

    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS - 1);
    expect(spy.opens).toEqual([{ baud: 9600 }]); // opened once, at the D11 default, before any probe
    expect(mock.writes.map(dec)).toEqual([]); // §2.5: bootloader silence — nothing is written into the reset window

    await vi.advanceTimersByTimeAsync(1); // t = 2000: the DTR window is out
    expect(mock.writes.map(dec)).toEqual(['v\r']); // the universal probe — MockTransport enforces the exact bytes

    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 2000); // generous tail: response + any line-idle framing
    await expect(detection).resolves.toEqual({
      profileId: 'eggduino-legacy',
      identityLine: LEGACY_LINE,
      baud: 9600,
      fallback: false,
    });
    expect(settled).toBeDefined();
    await mock.close();
  });

  it('classifies the stock EBB identity from the golden trace — the case-insensitive dialect answers the lowercase probe (§3.1)', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EBB_IDENTITY }]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + 2000);
    await expect(detection).resolves.toEqual({
      profileId: 'ebb3',
      identityLine: EBB_LINE,
      baud: 9600,
      fallback: false,
    });
    expect(mock.writes.map(dec)).toEqual(['v\r']);
    await mock.close();
  });

  it('classifies eieiai by the version grep ONLY — v1 sends no {"cmd":"hello"} (D15: JSON hello + capabilities are 002)', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: EIEIAI_IDENTITY },
      // Trap step: a wrong implementation that sends the v1-deferred JSON
      // hello would consume this step and fail the writes assertion below.
      // 002 owns the hello and the capability load.
      { expect: '{"cmd":"hello"}', response: '{"result":{}}\r\n' },
    ]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + 2000);
    await expect(detection).resolves.toEqual({
      profileId: 'eieiai',
      identityLine: EIEIAI_LINE,
      baud: 9600,
      fallback: false,
    });
    expect(mock.writes.map(dec)).toEqual(['v\r']); // exactly one write — no JSON on the wire in v1
    await mock.close();
  });

  it('still succeeds when the version line lands only ~2 s after the probe — inside the probe-timeout budget (§2.5 tolerance)', async () => {
    // The scripted device stays silent for the full bootloader-scale span
    // AFTER the probe before answering — a slow-to-answer firmware.
    const mock = new MockTransport([{ expect: 'v\r', response: EIEIAI_IDENTITY, delayMs: 2000 }]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + 2000 + 1000);
    await expect(detection).resolves.toEqual({
      profileId: 'eieiai',
      identityLine: EIEIAI_LINE,
      baud: 9600,
      fallback: false,
    });
    expect(mock.writes.map(dec)).toEqual(['v\r']); // the answer beat the 2500 ms probe timeout — no re-probe needed
    await mock.close();
  });

  it('re-probes exactly once when the bootloader eats the first probe, and classifies the second answer', async () => {
    const mock = new MockTransport([
      { expect: 'v\r' }, // silence: the probe died in the reset window (§2.5)
      { expect: 'v\r', response: LEGACY_IDENTITY }, // the re-probe answers
    ]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS);
    expect(mock.writes.map(dec)).toEqual(['v\r']); // probe #1 at the end of the DTR window
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS - 1);
    expect(mock.writes.map(dec)).toEqual(['v\r']); // probe #1's timeout has not expired yet — still waiting
    await vi.advanceTimersByTimeAsync(1); // t = 4500: probe #1 timed out
    expect(mock.writes.map(dec)).toEqual(['v\r', 'v\r']); // exactly ONE re-probe
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 2000);
    await expect(detection).resolves.toEqual({
      profileId: 'eggduino-legacy',
      identityLine: LEGACY_LINE,
      baud: 9600,
      fallback: false,
    });
    await mock.close();
  });

  it('gives up after both probes time out and resolves the conservative ebb3 fallback (PP§6.3 step 5)', async () => {
    const mock = new MockTransport([{ expect: 'v\r' }, { expect: 'v\r' }]);
    let settled: DetectionResult | undefined;
    const detection = detectDevice(mock).then((result) => {
      settled = result;
      return result;
    });

    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + PROBE_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined(); // t = 6999: probe #2's timeout is still running

    await vi.advanceTimersByTimeAsync(1); // t = 7000: probe #2 timed out
    await expect(detection).resolves.toEqual({
      profileId: 'ebb3', // the conservative dialect — PP§6.3 step 5
      identityLine: null, // nothing usable arrived; no identity is invented
      baud: 9600, // the port IS open at 9600 — the caller may still talk EBB
      fallback: true,
    });
    expect(mock.writes.map(dec)).toEqual(['v\r', 'v\r']); // exactly two probes — never a third
    await mock.close();
  });

  it('treats unclassifiable bytes as ambiguity — conservative ebb3, null identity (PP§6.3 step 5)', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: 'ziggy stardust\r\n' },
      { expect: 'v\r', response: 'star man\r\n' },
    ]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS * 2 + 500);
    await expect(detection).resolves.toEqual({
      profileId: 'ebb3',
      identityLine: null,
      baud: 9600,
      fallback: true,
    });
    expect(mock.writes.map(dec)).toEqual(['v\r', 'v\r']); // a garbage reply is probed again, never trusted
    await mock.close();
  });

  it('classifies by CASE-SENSITIVE grep — a mis-cased identity token is ambiguity, not a match (§3.1)', async () => {
    // §3.1: the greps are case-sensitive substrings; DEC24's all-lowercase
    // `eieiai` token is load-bearing for exactly this reason.
    const misCased = 'EBBv13_and_above Protocol emulated by Eggduino-FIRMWARE V1.6a\r\n';
    const mock = new MockTransport([
      { expect: 'v\r', response: misCased },
      { expect: 'v\r', response: misCased },
    ]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS * 2 + 500);
    await expect(detection).resolves.toEqual({
      profileId: 'ebb3',
      identityLine: null,
      baud: 9600,
      fallback: true,
    });
    await mock.close();
  });

  it('resolves the conservative fallback when the byte stream ends empty (device gone mid-probe) — and never writes into the dead port', async () => {
    // The stream delivers zero bytes and ends (cable pulled right after
    // the probe). Detection must not hang and must not re-probe into a
    // disconnected port — the ended stream IS the answer.
    const mock = new MockTransport([{ expect: 'v\r', disconnect: true, delayMs: 0 }]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + 500);
    await expect(detection).resolves.toEqual({
      profileId: 'ebb3',
      identityLine: null,
      baud: 9600,
      fallback: true,
    });
    expect(mock.writes.map(dec)).toEqual(['v\r']); // no re-probe after the stream died
    await mock.close();
  });

  it('REFUSES an EBB 3.x identity with the typed refusal error (PP§6.3 step 6) — synthesized 3.x line (D9, §7)', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EBB_3X_IDENTITY }]);
    let refusal: unknown;
    const detection = detectDevice(mock);
    // The rejection handler is attached AT CREATION: the refusal fires
    // while the timers advance below, and a handler attached only after
    // would leave a real unhandled-rejection window in the harness.
    detection.then(undefined, (err: unknown) => {
      refusal = err;
    });
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + 500);
    expect(refusal).toBeInstanceOf(UnsupportedEbbFirmwareError);
    const err = refusal as UnsupportedEbbFirmwareError;
    expect(err.firmware).toBe('3.0.1'); // the extracted version rides on the typed error
    expect(err.message).toContain('3.0.1'); // "stop and tell the user" (§7): the version is IN the message
    expect(err.message.toLowerCase()).toContain('support'); // "unsupported" / "not supported"
    expect(mock.writes.map(dec)).toEqual(['v\r']); // a classified 3.x line is refused immediately — no re-probe, no silent fallback
    await mock.close();
  });

  it('opens at an explicit candidate baud and reports it in the result (multi-baud retry itself is deferred to 002/D11)', async () => {
    const mock = new MockTransport([{ expect: 'v\r', response: EBB_IDENTITY }]);
    const spy = new OpenSpy(mock);
    const detection = detectDevice(spy, { baud: 115200 }); // the eieiai auto-detect candidate (D11) as an arbitrary explicit rate
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + 500);
    expect(spy.opens).toEqual([{ baud: 115200 }]); // options flow to open() unchanged
    await expect(detection).resolves.toEqual({
      profileId: 'ebb3',
      identityLine: EBB_LINE,
      baud: 115200,
      fallback: false,
    });
    await mock.close();
  });

  it('leaves the transport OPEN after detection — the caller owns the port lifecycle (022 keeps it for plotting)', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: EIEIAI_IDENTITY },
      { expect: 'QM\r' }, // silence — only the write succeeding matters below
    ]);
    const detection = detectDevice(mock);
    await vi.advanceTimersByTimeAsync(DTR_WAIT_MS + PROBE_TIMEOUT_MS + 500);
    await detection;
    await mock.write(enc('QM\r')); // still writable → detection did not close the port
    await mock.close();
  });
});

describe('parseEbbFirmwareVersion — the ebb version-line parse (§3.1; feeds the §7 3.x refusal)', () => {
  it('extracts the firmware number from the golden ebb identity line', () => {
    expect(parseEbbFirmwareVersion(EBB_LINE)).toBe('2.4.2');
  });

  it('extracts the field-range versions 2.6.x–2.8.x — the substring varies, the format does not (§1.4)', () => {
    expect(parseEbbFirmwareVersion('EBBv13_and_above EB Firmware Version 2.6.3')).toBe('2.6.3');
    expect(parseEbbFirmwareVersion('EBBv13_and_above EB Firmware Version 2.8.1')).toBe('2.8.1');
  });

  it('extracts the synthesized 3.x version (D9 — §7 marker row)', () => {
    expect(parseEbbFirmwareVersion(EBB_3X_LINE)).toBe('3.0.1');
  });

  it('returns null for non-ebb identity lines and garbage — only the ebb line carries a firmware number', () => {
    expect(parseEbbFirmwareVersion(LEGACY_LINE)).toBeNull();
    expect(parseEbbFirmwareVersion(EIEIAI_LINE)).toBeNull();
    expect(parseEbbFirmwareVersion('')).toBeNull();
    expect(parseEbbFirmwareVersion('EB Firmware Version')).toBeNull(); // token missing
    expect(parseEbbFirmwareVersion('EBBv13_and_above EB Firmware Version')).toBeNull(); // token missing
  });

  it('detectGrblDevice detects FluidNC / grblHAL / Grbl at 115200 baud via $I', async () => {
    vi.useFakeTimers();
    try {
      const mock = new MockTransport([
        { expect: '$I\n', response: '[VER:3.7 FluidNC v3.7.12]\r\nok\r\n' },
      ]);
      const pending = detectGrblDevice(mock);
      await vi.advanceTimersByTimeAsync(700);
      await expect(pending).resolves.toEqual({
        profileId: 'ebb3',
        identityLine: '[VER:3.7 FluidNC v3.7.12]',
        baud: 115200,
        fallback: false,
        transportKind: 'grbl',
      });
      await mock.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
