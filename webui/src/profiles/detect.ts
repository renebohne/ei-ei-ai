/**
 * Device detection — issue 017 (PROJECT_PLAN.md §6.3; ebb-commands.md §2.5,
 * §3.1, §7).
 *
 * The handshake, over any `Transport` (MockTransport in CI, WebSerial in
 * the field):
 *
 * 1. **Open** the transport at the candidate baud (default 9600, D11).
 *    Detection owns opening; it NEVER closes — the caller owns the port
 *    lifecycle (022's console keeps it for plotting; a failed probe path
 *    closes it itself). Multi-baud candidate retry is 002's (D15).
 * 2. **Wait out the DTR window** (`initialSilenceMs`, §2.5): opening the
 *    port asserts DTR → the Uno resets → ~1.5–2 s of bootloader silence
 *    before `v` answers. Detection waits the FULL upper bound after
 *    open() so the first probe normally lands after the bootloader;
 *    chatter arriving inside the window is bootloader noise and is
 *    dropped, never classified.
 * 3. **Probe** with the universal `v\r` — lowercase (§3.1): stock answers
 *    it (case-insensitive), legacy answers ONLY it, eieiai answers both.
 *    One spelling classifies all three dialects and needs no per-profile
 *    branching; `V\r` would be `unknown CMD` noise on legacy.
 * 4. **Classify** the first answer line by the §3.1 greps — CASE-SENSITIVE
 *    substrings: `EB Firmware Version` → ebb3, `Eggduino-Firmware` →
 *    legacy, `eieiai` → eieiai (the all-lowercase token is load-bearing,
 *    DEC24). A classified EBB line is then version-checked: 2.x is the
 *    detected ebb3 profile; any other parseable version (3.x, 4.x, …) is
 *    REFUSED with `UnsupportedEbbFirmwareError` (PP§6.3 step 6, §7 — the
 *    host does not guess 2.x behavior; only 2.x is supported in v1).
 * 5. **Re-probe once** on silence or unclassifiable bytes
 *    (`probeTimeoutMs` per probe, `maxProbes` total — §2.5 "re-probe
 *    rather than fail fast"). No third attempt.
 * 6. **Degrade conservatively** when both probes are spent
 *    (PP§6.3 step 5): garbage replies, timeouts, mis-cased identity
 *    tokens, an empty/ended byte stream — all resolve the ONE fallback
 *    `{ profileId: 'ebb3', identityLine: null, baud, fallback: true }`.
 *    Ambiguity is not evidence of 3.x; the only rejection is a classified
 *    non-2.x EBB line.
 *
 * eieiai is version-grep ONLY in v1 (D15): no `{"cmd":"hello"}` is sent
 * and no capabilities are loaded — that half is deferred to 002.
 */

import { LineSplitter } from '../transport/framing.js';
import type { Transport } from '../transport/types.js';
import type { ProfileId } from './profiles.js';

/** The pinned §2.5 timeline — see the module doc and detect.test.ts. */
export const DETECTION_TIMING = {
  /** Full bootloader-silence window after open() (DTR auto-reset). */
  initialSilenceMs: 2000,
  /** Per-probe budget for the version line; > the bootloader window. */
  probeTimeoutMs: 2500,
  /** One probe plus ONE re-probe. No third attempt. */
  maxProbes: 2,
} as const;

/** D11: the v1 candidate baud; the 115200 auto-detect arrives with 002. */
const DEFAULT_BAUD = 9600;

/**
 * The universal probe (§3.1) — lowercase on purpose (see the module doc).
 * The ebb3 profile's `versionCommand: 'V'` documents the official
 * spelling; this constant is deliberately the universal one.
 */
const PROBE_BYTES = new TextEncoder().encode('v\r');

/** Candidate baud for this detection attempt (D11). @default 9600 */
export interface DetectOptions {
  baud?: number;
}

/** What detection learned about the device (PP§6.3). */
export interface DetectionResult {
  /** The dialect the rest of the session must speak. */
  profileId: ProfileId;
  /**
   * The device's verbatim version line (CRLF stripped), or null when
   * nothing usable arrived — no identity is ever invented.
   */
  identityLine: string | null;
  /** The baud the port is actually open at — the caller may keep talking. */
  baud: number;
  /** `false`: detected from an identity line. `true`: assumed (fallback). */
  fallback: boolean;
  /** `'grbl'` when Grbl / FluidNC / grblHAL G-code firmware was detected. */
  transportKind?: 'ebb' | 'grbl';
}

/**
 * PP§6.3 step 6 / §7: the device identified as EBB firmware v1 does not
 * support. Carries the extracted version so the UI can tell the user
 * exactly what it found. Thrown only for a CLASSIFIED non-2.x EBB line —
 * never for ambiguity.
 */
export class UnsupportedEbbFirmwareError extends Error {
  /** The extracted version substring, e.g. `'3.0.1'`. */
  readonly firmware: string;

  constructor(firmware: string) {
    super(
      `EBB firmware ${firmware} is not supported — this product supports EBB firmware 2.x only`,
    );
    this.name = 'UnsupportedEbbFirmwareError';
    this.firmware = firmware;
  }
}

// --- version-line parse (§3.1) ----------------------------------------------

const EBB_VERSION_TOKEN = 'EB Firmware Version';
/** `2.4.2`, `2.6.3`, `3.0.1` — at least one dot, digits only. */
const VERSION_PATTERN = /^(\d+(?:\.\d+)+)/;

/**
 * Extracts the firmware number from an ebb version line, or null when the
 * line is not an ebb identity or carries no parseable version. Only the
 * ebb line has a firmware number (§3.1).
 */
export function parseEbbFirmwareVersion(line: string): string | null {
  const at = line.indexOf(EBB_VERSION_TOKEN);
  if (at === -1) return null;
  const rest = line.slice(at + EBB_VERSION_TOKEN.length).trimStart();
  const match = VERSION_PATTERN.exec(rest);
  return match === null ? null : match[1];
}

// --- classification (§3.1 greps — case-sensitive) ---------------------------

type Classification =
  | { kind: 'ebb'; version: string }
  | { kind: 'eggduino-legacy' }
  | { kind: 'eieiai' }
  | { kind: 'grbl' }
  | { kind: 'unclassifiable' };

function classifyIdentityLine(line: string): Classification {
  // Fixed order, first match wins: the three tokens never co-occur in a
  // real identity line, and a deterministic order keeps synthetic inputs
  // deterministic too.
  if (line.includes(EBB_VERSION_TOKEN)) {
    const version = parseEbbFirmwareVersion(line);
    // The token without a parseable version is not a usable identity —
    // it degrades to the conservative fallback, never a guessed match.
    return version === null ? { kind: 'unclassifiable' } : { kind: 'ebb', version };
  }
  if (line.includes('Eggduino-Firmware')) return { kind: 'eggduino-legacy' };
  if (line.includes('eieiai')) return { kind: 'eieiai' };
  if (
    line.startsWith('Grbl ') ||
    line.includes('FluidNC') ||
    line.includes('grblHAL') ||
    line.startsWith('[VER:')
  ) {
    return { kind: 'grbl' };
  }
  return { kind: 'unclassifiable' };
}

// --- the read side: a line feed over the transport's byte stream -----------

/** What a probe's wait produced. */
type ProbeReply = { status: 'line'; line: string } | { status: 'timeout' } | { status: 'dead' };

/**
 * Splits the transport's read stream into lines (the normative §2.3
 * LineSplitter — tolerant of every terminator convention, so chunk
 * boundaries can never corrupt an identity line) and hands them to one
 * consumer with liveness. `dead` means the byte stream ended: cable
 * pulled, USB gone — the port has no more answers.
 *
 * The feed never ends the stream itself and is abandoned when detection
 * settles (the `Transport` contract is single-consumer for the session;
 * 022 opens its own consumption). `onDisconnect` stays free for the UI —
 * the ended read stream is detection's removal signal.
 */
class LineFeed {
  private readonly splitter = new LineSplitter();
  private readonly lines: string[] = [];
  private ended = false;
  private wakeup: (() => void) | null = null;

  constructor(transport: Transport) {
    // Fire-and-forget on purpose: detection must not depend on the first
    // chunk, and the loop must never reject out of a background task.
    void this.run(transport).catch(() => {
      // Unreachable while the transports honor the contract (their read()
      // generators end instead of throwing); kept so a hostile transport
      // can never turn the feed into an unhandled rejection.
      this.ended = true;
      this.release();
    });
  }

  /** True once the byte stream has ended (cleanly, after buffered lines). */
  get dead(): boolean {
    return this.ended;
  }

  /** Drop everything buffered — bootloader chatter is noise, not identity. */
  drain(): void {
    this.lines.length = 0;
    this.splitter.reset();
  }

  /**
   * The next line, the probe-timeout expiring first, or the stream's end —
   * whichever comes first. A buffered line outranks a concurrent end (the
   * contract ends iteration only after draining what already arrived).
   *
   * Note for the EBB-client/console authors (018/022): answers are NOT
   * queued across probes — when the timeout wins, the abandoned waiter may
   * consume a line that lands in the gap before the next `next()` parks.
   * That is deliberately conservative (worst case the re-probe asks again
   * or detection degrades to the fallback), and the corpus never exercises
   * it: a real device answers every probe.
   */
  next(timeoutMs: number): Promise<ProbeReply> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    return Promise.race([
      this.awaitLine(),
      new Promise<ProbeReply>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timeout' }), timeoutMs);
      }),
    ]).finally(() => {
      // A settled race must not leave a live timer behind.
      if (timer !== null) clearTimeout(timer);
    });
  }

  private async run(transport: Transport): Promise<void> {
    for await (const chunk of transport.read()) {
      for (const line of this.splitter.push(chunk)) {
        this.lines.push(line);
        this.release();
      }
    }
    this.ended = true;
    this.release();
  }

  private async awaitLine(): Promise<ProbeReply> {
    for (;;) {
      if (this.lines.length > 0) {
        return { status: 'line', line: this.lines.shift()! };
      }
      if (this.ended) return { status: 'dead' };
      await new Promise<void>((resolve) => {
        this.wakeup = resolve;
      });
    }
  }

  private release(): void {
    const wake = this.wakeup;
    this.wakeup = null;
    wake?.();
  }
}

// --- the handshake -----------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function conservativeFallback(baud: number): DetectionResult {
  // PP§6.3 step 5: the port IS open and speaks the EBB baseline — assume
  // it, say so (`fallback: true`), and invent no identity.
  return { profileId: 'ebb3', identityLine: null, baud, fallback: true };
}

/**
 * Detects which dialect sits on the other side of `transport`.
 *
 * Opens the transport (never closes it — the caller owns the port),
 * waits out the DTR/bootloader window, then probes with the universal
 * `v\r` and classifies the answer per §3.1. Resolves with the detected
 * profile, the ONE conservative fallback, or rejects with
 * `UnsupportedEbbFirmwareError` (classified non-2.x EBB only) — or with
 * whatever `open()`/`write()` rejected with, for the caller to surface.
 */
export async function detectDevice(
  transport: Transport,
  options: DetectOptions = {},
): Promise<DetectionResult> {
  const baud = options.baud ?? DEFAULT_BAUD;

  // PP§6.3: detection owns opening, the caller owns closing.
  await transport.open({ baud });

  const feed = new LineFeed(transport);

  // §2.5: the FULL bootloader window before the first probe — the probe
  // must normally land after the reset. Nothing is written into it.
  await sleep(DETECTION_TIMING.initialSilenceMs);
  // Any line that landed inside the window is bootloader noise.
  feed.drain();

  // The stream ended before any probe (cable gone during the reset
  // window): the dead port IS the answer — never probe into it.
  if (feed.dead) return conservativeFallback(baud);

  for (let probe = 0; probe < DETECTION_TIMING.maxProbes; probe++) {
    await transport.write(PROBE_BYTES);

    let reply = await feed.next(DETECTION_TIMING.probeTimeoutMs);
    for (let extra = 0; extra < 3 && reply.status === 'line'; extra++) {
      const classified = classifyIdentityLine(reply.line);
      switch (classified.kind) {
        case 'ebb': {
          const major = Number(classified.version.split('.')[0]);
          if (major === 2) {
            return { profileId: 'ebb3', identityLine: reply.line, baud, fallback: false };
          }
          throw new UnsupportedEbbFirmwareError(classified.version);
        }
        case 'eggduino-legacy':
          return { profileId: 'eggduino-legacy', identityLine: reply.line, baud, fallback: false };
        case 'eieiai':
          return { profileId: 'eieiai', identityLine: reply.line, baud, fallback: false };
        case 'grbl':
          return {
            profileId: 'ebb3',
            identityLine: reply.line,
            baud,
            fallback: false,
            transportKind: 'grbl',
          };
        case 'unclassifiable':
          // Wait briefly in case a stray boot-noise line preceded the real reply.
          reply = await feed.next(150);
          break;
      }
    }

    if (reply.status === 'dead') {
      return conservativeFallback(baud);
    }
  }

  // Both probes spent without a usable answer: PP§6.3 step 5.
  return conservativeFallback(baud);
}

/**
 * Probes an already-open (or newly opened) transport at 115200 baud with `$I\n`
 * to detect Grbl / FluidNC / grblHAL controllers. Returns null if not Grbl.
 */
export async function detectGrblDevice(
  transport: Transport,
  baud = 115200,
): Promise<DetectionResult | null> {
  await transport.open({ baud });
  const feed = new LineFeed(transport);
  await sleep(600);
  feed.drain();
  if (feed.dead) return null;

  await transport.write(new TextEncoder().encode('$I\n'));
  const deadline = Date.now() + 800;
  while (Date.now() < deadline) {
    const rem = Math.max(50, deadline - Date.now());
    const reply = await feed.next(rem);
    if (reply.status !== 'line') break;
    const classified = classifyIdentityLine(reply.line);
    if (classified.kind === 'grbl') {
      return {
        profileId: 'ebb3',
        identityLine: reply.line,
        baud,
        fallback: false,
        transportKind: 'grbl',
      };
    }
  }
  return null;
}
