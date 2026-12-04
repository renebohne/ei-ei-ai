/**
 * Line framing for the EBB-era serial byte stream — issue 015.
 *
 * The rules encoded here are normative in `protocol/ebb-commands.md` §2.3
 * (splitter tolerance, error classification) and restated byte-exact in
 * `protocol/fixture-seeds.md` §0.3. One tolerant LineSplitter serves all
 * three wire profiles — the uniform `\r\n` of `legacy`/`eieiai` is a subset
 * of the tolerance — and ResponseFramer draws per-profile response
 * boundaries on the lines it emits.
 *
 * ## LineSplitter
 *
 * - Every 0x0D and every 0x0A byte terminates a line on its own; the CR/LF
 *   pair is never matched. ebb data lines end LF-CR (QP/QM/QS/ES) while
 *   other ebb lines end CR-LF (QB/QL/QN/QG/V) — both orders occur in one
 *   session, so a pair-matching splitter would corrupt framing (§2.3 rule 1).
 * - Empty segments between consecutive terminators are dropped: no profile
 *   sends a meaningful empty line, and dropping them keeps `OK\r\n` from
 *   producing a phantom second frame.
 * - Bytes are buffered raw and a line is decoded only when its terminator
 *   arrives, so OS chunk boundaries can never corrupt line content.
 * - Escape/timeout behavior, documented per the issue: the EBB subset has
 *   no escape character (§0 defines none), so the bound on garbage is the
 *   oversize guard below; time-based recovery is ResponseFramer's
 *   line-idle completion.
 * - Oversize guard: when a pending line would exceed `maxLineBytes`
 *   (default 256) the splitter counts one dropped line and discards that
 *   line whole — everything up to and including its next terminator — then
 *   resyncs. The count fires when the cap is exceeded, not at the
 *   terminator, so an unterminated flood is bounded too. A line of exactly
 *   `maxLineBytes` is legal (the default passes the 61-byte longest legal
 *   seed line with a wide margin).
 *
 * ## ResponseFramer
 *
 * - Exactly two things complete a response: an exact `OK` line, or
 *   line-idle — `idleMs` with no new line since the LAST line (the window
 *   resets per line). Line-idle is what completes ebb's three no-`OK`
 *   responses (QM, QG, V — §2.3 rule 2) and the version line on every
 *   profile.
 * - Error lines are classified but never response-completing on their own:
 *   legacy's `SP,2` double response (`unknown CMD` + `OK`, §3.3/N10) is ONE
 *   response completed by its OK; eieiai's single-line `unknown CMD` (N25)
 *   and ebb's `!` errors (N14–N16) complete via line-idle.
 * - Classification is by line shape only: ebb — any line starting with `!`
 *   (UBW-derived family, D9 — never match error text); legacy/eieiai — the
 *   exact `unknown CMD` line.
 * - The ebb `QM,`-prefixed data line passes through verbatim (§2.3 rule 3);
 *   parsing its fields belongs to the EBB client.
 *
 * Deliberately out of scope (future mapping points, not TODOs): legacy
 * zero-byte silence rows (§5 N8/N9) are EBB-client wait-for-OK timeouts;
 * `QG` bitmask interpretation (§2.3 rule 5) is EBB-client; eieiai
 * `{`-prefixed JSON lines (PP§5.7) are routed above the framer.
 */

const CR = 0x0d;
const LF = 0x0a;

/** Default cap: bounds an unterminated flood while passing every legal line. */
const DEFAULT_MAX_LINE_BYTES = 256;

const decoder = new TextDecoder();

export interface LineSplitterOptions {
  /**
   * Maximum bytes buffered for a single line. A line of exactly this many
   * bytes is legal; one byte more is discarded (counted in `droppedLines`)
   * together with the rest of that line up to its next terminator.
   * @default 256
   */
  maxLineBytes?: number;
}

/**
 * Splits a raw device byte stream into response lines, tolerant of every
 * terminator convention the three profiles use. Chunking-invariant: feeding
 * the same bytes one byte at a time or in arbitrary chunks yields the same
 * lines.
 */
export class LineSplitter {
  private readonly maxLineBytes: number;
  private pending: number[] = [];
  private discarding = false;
  private dropped = 0;

  constructor(options: LineSplitterOptions = {}) {
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  }

  /** Lines discarded by the oversize guard so far (one count per line). */
  get droppedLines(): number {
    return this.dropped;
  }

  /**
   * Feed raw bytes; returns every line completed in this chunk, decoded
   * only at its terminator. Never throws: hostile input costs at most one
   * dropped line.
   */
  push(bytes: Uint8Array): string[] {
    const lines: string[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i];
      if (byte === CR || byte === LF) {
        if (this.discarding) {
          // Terminator of a line already discarded: resync, emit nothing.
          this.discarding = false;
        } else if (this.pending.length > 0) {
          lines.push(decoder.decode(Uint8Array.from(this.pending)));
          this.pending = [];
        }
        // Empty segment between terminators: dropped, not counted.
      } else if (this.discarding) {
        // Tail of a line already counted as dropped — skip it.
      } else if (this.pending.length >= this.maxLineBytes) {
        // This line is over the cap: count one drop now (the guard must
        // fire even without a terminator, or a flood would buffer forever)
        // and discard the line whole, through its next terminator.
        this.dropped += 1;
        this.discarding = true;
        this.pending = [];
      } else {
        this.pending.push(byte);
      }
    }
    return lines;
  }

  /** Discard any partial unterminated line (e.g. bootloader noise). */
  reset(): void {
    this.pending = [];
    this.discarding = false;
  }
}

/** Wire profile whose response shapes the framer tolerates (§0.3 labels). */
export type FramingProfile = 'ebb' | 'legacy' | 'eieiai';

export interface ResponseFramerOptions {
  /** Wire profile — selects the error-line shape and no-OK tolerances. */
  profile: FramingProfile;
  /**
   * Line-idle window: a response completes when no new line has arrived
   * for this long since the last one. Measured from the LAST line, so a
   * slowly-arriving multi-line response still frames as one.
   */
  idleMs: number;
}

/** One complete device response, in arrival order, verbatim. */
export interface DeviceResponse {
  /** Response lines as the splitter emitted them. */
  lines: string[];
  /** What completed the response. */
  completedBy: 'ok' | 'idle';
  /** True when any line in the response was classified as an error. */
  error: boolean;
}

function isErrorLine(line: string, profile: FramingProfile): boolean {
  switch (profile) {
    case 'ebb':
      // Any line starting with '!' — UBW-derived family (D9); never match
      // error text, the codes are undocumented.
      return line.startsWith('!');
    case 'legacy':
    case 'eieiai':
      // The exact error line both firmwares emit.
      return line === 'unknown CMD';
  }
}

/**
 * Draws per-profile response boundaries on a stream of decoded lines.
 *
 * Responses complete on an exact `OK` line (legacy style — any data lines
 * before it belong to the same response, so legacy's `SP,2` double response
 * is one response) or on line-idle (ebb's QM/QG/V and every profile's
 * version line never send `OK`). Error lines classify but never complete:
 * an error line only ever ends up inside a response completed by its OK or
 * by idle.
 */
export class ResponseFramer {
  private readonly profile: FramingProfile;
  private readonly idleMs: number;
  private lines: string[] = [];
  private error = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private responseCb: ((response: DeviceResponse) => void) | null = null;

  constructor(options: ResponseFramerOptions) {
    this.profile = options.profile;
    this.idleMs = options.idleMs;
  }

  /** Response callback. One slot: a later registration replaces the earlier. */
  onResponse(cb: (response: DeviceResponse) => void): void {
    this.responseCb = cb;
  }

  /** Feed one decoded line (as emitted by LineSplitter). */
  pushLine(line: string): void {
    if (isErrorLine(line, this.profile)) this.error = true;
    this.lines.push(line);
    if (line === 'OK') {
      this.complete('ok');
      return;
    }
    // Not OK (error lines included): reset the idle window — it is
    // measured from the LAST line, never from the first.
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.complete('idle');
    }, this.idleMs);
  }

  private complete(completedBy: 'ok' | 'idle'): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.lines.length === 0) return; // never emit a phantom response
    const response: DeviceResponse = { lines: this.lines, completedBy, error: this.error };
    this.lines = [];
    this.error = false;
    this.responseCb?.(response);
  }
}
