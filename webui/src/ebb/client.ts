/**
 * The EBB wire client — issue 018 (PROJECT_PLAN.md §6.4).
 *
 * One client drives one already-open port for one session. Detection owns
 * `open()` (017); the caller owns `close()`; this client never touches
 * either. Every dialect fact (case rule, pen polarity, limits, features)
 * is read from the injected `DeviceProfile` — nothing is re-encoded here.
 *
 * - **Correlation (A1).** A serial command processor answers serially, so
 *   responses are matched to commands FIFO in write order: the oldest
 *   pending `send()` gets the next completed `DeviceResponse`. A timeout
 *   or a device refusal breaks that alignment (a late ACK makes the next
 *   response ambiguous) and POISONS the instance — terminal
 *   `state: 'error'`, every further command refused. The safe reconnect is
 *   re-detect + a NEW client; this instance is deliberately not
 *   resettable (ratified in the 018 red review). A rejected *write* is
 *   the one non-fatal failure: nothing reached the wire, so alignment
 *   survives.
 * - **Byte discipline (A2).** The writer applies the profile's case rule
 *   and appends `\r` (§2.1 host line rule; legacy never executes LF-only
 *   lines). Commands are validated client-side — at most 63 printable
 *   chars, no control bytes — so an over-long command can never reach a
 *   port that would silently truncate and execute its remainder.
 * - **Flow control (B3/B4).** FIFO dialects (ebb, eieiai) stream ahead:
 *   writes go out back-to-back while in-flight actions stay under
 *   `limits.maxFifo`, and credits are released ONLY by `QM` proof under
 *   the conservative-batch reading (`0,0,0,0` → all; `1,…,0` → exactly
 *   one; `1,…,1` → nothing — QM cannot count a 16-deep queue). Legacy
 *   paces one move at a time (EBB_PROTOCOL.md §9): a single writer gate
 *   binds EVERY write — stream actions, low-level `send()`, and the stop
 *   path's `EM,0` alike — armed at each ACK for the full dead window the
 *   ACK opened (move duration, stretched to the silent §9 speed clamp
 *   when over-speed; pen settle — 500 ms by default; or the zero-step SM
 *   delay) plus `legacyMarginMs`, because serial is unserviced inside
 *   those windows and the 64-byte RX buffer overflows silently.
 * - **Plot control (C6/C7).** `start()` streams a deterministic action
 *   list under a run-outcome state machine; `pause()` stops feeding,
 *   waits out the current action (a QM-proven drain on FIFO dialects,
 *   the open pacing window on legacy), then asks `QP` once; `resume()`
 *   does the `QS` round-trip where the dialect has it (null on legacy,
 *   which answers `unknown CMD`); `stop()` aborts — `ES` on ebb/eieiai,
 *   `EM,0` on legacy, never `ES` there — and raises the pen first when
 *   the client's tracked pen state is `down`. A run settles 'complete'
 *   only on proof: the last window's end (legacy) or a QM idle report
 *   (FIFO) — never the last ACK alone.
 * - **Safe stop on failure (C8).** A mid-stream timeout, garbage response,
 *   or disconnect settles the run `{outcome:'error', error}` with the
 *   `EbbCommandError` kind discriminating, fires `onError` once, and
 *   writes nothing more; reconnection is the UI's business (a new client
 *   after re-detection).
 *
 * DOM-free by construction (architecture rule): pure state machines over
 * the `Transport` contract, unit-tested against MockTransport.
 */

import { LineSplitter } from '../transport/framing.js';
import type { DeviceResponse, ResponseFramer } from '../transport/framing.js';
import type { Transport } from '../transport/types.js';
import {
  buildJsonCommand,
  parseJsonResponse,
  type JsonChannelRequest,
  type JsonChannelResponse,
} from '../profiles/json-channel.js';
import type { DeviceProfile } from '../profiles/profiles.js';
import { createBackgroundTimer, type TimerScheduler } from './background-timer.js';

// --- public surface -----------------------------------------------------------

/** Pen position as every dialect reports and accepts it. */
export type PenState = 'up' | 'down';

/** One plotted action, wire-abstract (§2.6: axis1/axis2, never pen/rotation). */
export type EbbAction =
  | { kind: 'move'; durationMs: number; axis1: number; axis2: number }
  | { kind: 'pen'; state: PenState; settleMs?: number }
  | { kind: 'delay'; durationMs: number };

/** Streaming signals for an active run; every callback is optional. */
export interface RunCallbacks {
  /** Fires on every sent- or completed-count change. */
  onProgress?: (info: { sent: number; completed: number; total: number }) => void;
  /** Fires once per action, in action order, when completion is PROVEN. */
  onActionComplete?: (index: number) => void;
  /** Fires at most once — how the UI learns a run died. */
  onError?: (error: EbbCommandError) => void;
}

/** How a run ended. `sent` counts actions whose command reached the wire. */
export interface RunResult {
  outcome: 'complete' | 'stopped' | 'error';
  sent: number;
  error?: EbbCommandError;
}

/** The per-command wait budget override. */
export interface SendOptions {
  /** Response wait from the WRITE (flow control may hold the write first). */
  timeoutMs?: number;
}

/** Every failure mode the client can report, discriminated by `kind`. */
export type EbbCommandErrorKind =
  /** No satisfying response within the wait budget (§2.3 legacy rule 1). */
  | 'timeout'
  /** Error-classified response, or garbage — a reply without its OK. */
  | 'device-error'
  /** The transport refused the write (port gone underneath the client). */
  | 'write-failed'
  /** Client-side rejection before any write (§2.1 host line rule). */
  | 'invalid-command'
  /** The device went away mid-session (onDisconnect / ended stream). */
  | 'disconnected'
  /** The instance is terminal (poisoned or disconnected) and refuses work. */
  | 'unavailable';

/**
 * A failed command round-trip. `command` is the wire spelling the client
 * wrote (post case-rule); `lines` carries the verbatim response lines for
 * device-error classifications.
 */
export class EbbCommandError extends Error {
  readonly command: string;
  readonly kind: EbbCommandErrorKind;
  readonly lines?: string[];

  constructor(command: string, kind: EbbCommandErrorKind, message: string, lines?: string[]) {
    super(message);
    this.name = 'EbbCommandError';
    this.command = command;
    this.kind = kind;
    this.lines = lines;
  }
}

/**
 * The pinned pacing/wait numbers (§9 / §3.3 / §2.3; ratified in the red
 * review). The legacy margins are driven to the millisecond in
 * client-flow.test.ts.
 */
export const EBB_CLIENT_TIMING = {
  /** Wait-for-OK budget per command, from the write (N8/N9 are exactly this). */
  responseTimeoutMs: 2000,
  /** Added to every legacy dead window: covers device-side parser latency. */
  legacyMarginMs: 50,
  /** §3.3 legacy: a bare SP/TP settles 500 ms with serial unserviced. */
  legacyPenSettleDefaultMs: 500,
} as const;

/** The run-outcome state machine (C6). Terminal: complete/stopped/error. */
export type ClientState =
  | 'idle'
  | 'running'
  | 'pausing'
  | 'paused'
  | 'stopping'
  | 'stopped'
  | 'complete'
  | 'error';

export interface EbbClientOptions {
  /** An ALREADY-OPEN port. Detection opened it; the caller closes it. */
  transport: Transport;
  /** The shared device descriptor — every dialect fact is read from it. */
  profile: DeviceProfile;
  /** A ResponseFramer pre-configured for the dialect (015/016). */
  framing: ResponseFramer;
  /** Optional timer scheduler (defaults to Worker-backed background-safe timer). */
  timer?: TimerScheduler;
}

// --- internal helpers ---------------------------------------------------------

/** §2.1 host line rule: ≤ 63 printable chars + terminator. */
const MAX_COMMAND_CHARS = 63;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * What a run may settle as — the error variant is forced by the type to
 * carry its `EbbCommandError`, so "an error outcome without an error"
 * cannot be constructed.
 */
type SettleInput =
  | { outcome: 'complete' | 'stopped'; sent: number }
  | { outcome: 'error'; sent: number; error: EbbCommandError };

/** One in-flight `send()`: the head of this queue gets the next response. */
interface PendingSend {
  /** Wire spelling actually written (post case-rule, no terminator). */
  command: string;
  resolve: (response: DeviceResponse) => void;
  reject: (error: EbbCommandError) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Per-run state. One run at a time; a fresh context per `start()`. */
interface RunContext {
  readonly actions: readonly EbbAction[];
  readonly callbacks: RunCallbacks | undefined;
  /** Actions whose command was written to the wire. */
  sent: number;
  /** Actions whose completion is PROVEN (window end / QM report). */
  completed: number;
  /**
   * Dispatched-but-unACKed action sends, in dispatch order — pruned as
   * each lands, so this is exactly the outstanding set (FIFO dialects).
   */
  acks: Promise<DeviceResponse>[];
  pauseRequested: boolean;
  stopRequested: boolean;
  pauseDeferred: Deferred<{ pen: PenState }> | null;
  /** Wakes the loop parked at a pause: resume vs stop. */
  controlDeferred: Deferred<'resume' | 'stop'> | null;
  /** A QM is unanswered; `pollWake` fires when its answer is processed. */
  pollInFlight: boolean;
  pollWake: Deferred<void> | null;
  settled: boolean;
  resolveRun: (result: RunResult) => void;
}

// --- the client ----------------------------------------------------------------

export class EbbClient {
  private readonly transport: Transport;
  private readonly profile: DeviceProfile;
  private readonly framer: ResponseFramer;
  private readonly splitter = new LineSplitter({ maxLineBytes: 1024 });
  private readonly encoder = new TextEncoder();
  /**
   * The legacy writer gate. FIFO dialects (`features.fifo`) stream ahead;
   * the one-move-at-a-time contract (EP§9) is exactly "no queue", so the
   * gate is the non-FIFO mode.
   */
  private readonly gated: boolean;

  private clientState: ClientState = 'idle';
  /** First fatal error (timeout / device-error / disconnect), for messages. */
  private fatalError: EbbCommandError | null = null;
  /** Wire commands awaiting a response, in write order (FIFO correlation). */
  private readonly pending: PendingSend[] = [];
  private readonly pendingJson: Array<{
    resolve: (res: JsonChannelResponse) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout> | null;
  }> = [];
  /** Legacy gate: no write may precede this instant (fake-clock friendly). */
  private gateUntil = 0;
  /** The client's model of the pen: §2.2 boot state is UP. */
  private penState: PenState = 'up';
  /** The active run, if any — also the single-writer claim on the wire. */
  private run: { readonly ctx: RunContext; readonly promise: Promise<RunResult> } | null = null;
  private readonly disconnectListeners = new Set<() => void>();
  private readonly timer: TimerScheduler;

  constructor(options: EbbClientOptions) {
    this.transport = options.transport;
    this.profile = options.profile;
    this.framer = options.framing;
    this.timer = options.timer ?? createBackgroundTimer();
    this.gated = !options.profile.features.fifo;
    // The client owns response drawing (§2.3): one callback, registered
    // once; correlation works on DeviceResponse objects, never raw lines.
    this.framer.onResponse((response) => this.handleResponse(response));
    // Device removal is the client's error channel to the UI (022).
    options.transport.onDisconnect(() => this.die('device disconnected'));
    this.startPump();
  }

  /** The run-outcome state machine. */
  get state(): ClientState {
    return this.clientState;
  }

  /** Subscribe to unexpected device disconnect events; returns an unsubscribe callback. */
  onDisconnect(cb: () => void): () => void {
    if (this.fatalError?.kind === 'disconnected') {
      cb();
      return () => {};
    }
    this.disconnectListeners.add(cb);
    return () => {
      this.disconnectListeners.delete(cb);
    };
  }

  // --- command/response correlation (A1) ------------------------------------

  /**
   * One command round-trip. `command` is the bare wire command (no
   * terminator); the writer applies the profile's case rule and appends
   * `\r`. Resolves with the FIFO-correlated `DeviceResponse`. The wait
   * budget starts at the WRITE, so flow control (the legacy gate) may
   * hold the command first without spending it. Rejects with
   * `EbbCommandError`; 'timeout' and 'device-error' poison the client.
   */
  async send(command: string, options: SendOptions = {}): Promise<DeviceResponse> {
    if (this.clientState === 'error') {
      throw new EbbCommandError(
        command,
        'unavailable',
        `client is in terminal error state (${this.fatalError === null ? 'unknown cause' : this.fatalError.kind}); ` +
          `"${command}" refused — re-detect and build a new client`,
      );
    }
    this.validateCommand(command);
    if (this.gated) {
      // The gate binds EVERY write, low-level sends included (C7): the
      // stop path's safety and the TP→QP pacing both depend on it.
      await this.waitGate();
    }
    const wire = this.applyCase(command);
    const timeoutMs = options.timeoutMs ?? EBB_CLIENT_TIMING.responseTimeoutMs;
    return new Promise<DeviceResponse>((resolve, reject) => {
      const pending: PendingSend = { command: wire, resolve, reject, timer: null };
      // Registered before the write: a same-tick response must find its
      // pending entry, and the wait budget runs from this instant.
      this.pending.push(pending);
      pending.timer = setTimeout(() => {
        this.removePending(pending);
        const error = new EbbCommandError(
          wire,
          'timeout',
          `no response to "${wire}" within ${timeoutMs} ms`,
        );
        // A late ACK makes the NEXT response ambiguous — alignment is gone.
        this.poison(error);
        reject(error);
      }, timeoutMs);
      void this.transport.write(this.encoder.encode(`${wire}\r`)).then(undefined, (writeError: unknown) => {
        // Nothing reached the wire: alignment survives, the client stays usable.
        this.removePending(pending);
        if (pending.timer !== null) clearTimeout(pending.timer);
        reject(new EbbCommandError(wire, 'write-failed', `write of "${wire}" failed: ${String(writeError)}`));
      });
    });
  }

  /**
   * DEC8 made real: explicit servo endpoints before any SP, in the order
   * the golden traces themselves use. Values are EBB servo units (83.3 ns
   * each); polarity per profile — legacy's params are inverted (SC,5 = up,
   * §3.2b LEGACY DIVERGENCE), ebb/eieiai follow the official SC,4 = up.
   */
  async configurePen(
    up: number,
    down: number,
    rateUp?: number,
    rateDown?: number,
  ): Promise<void> {
    if (this.run !== null) {
      // One writer at a time: the run loop owns the wire while it is active.
      throw new Error(`configurePen() refused while a plot is active (state: ${this.clientState})`);
    }
    const inverted = this.profile.pen.polarity === 'inverted';
    const upWire = inverted ? `SC,5,${up}` : `SC,4,${up}`;
    const downWire = inverted ? `SC,4,${down}` : `SC,5,${down}`;
    await this.send(upWire);
    await this.send(downWire);
    if (rateUp !== undefined) {
      await this.send(`SC,11,${Math.max(0, Math.round(rateUp))}`);
    }
    if (rateDown !== undefined) {
      await this.send(`SC,12,${Math.max(0, Math.round(rateDown))}`);
    }
  }

  // --- plot control (C6/C7) --------------------------------------------------

  /**
   * Streams `actions` to the device and settles with the run's outcome —
   * RESOLVING for error outcomes too: a long-running op reports how it
   * ended, `onError` is the streaming signal. One run at a time; the
   * client may take a fresh run after a settled one (complete/stopped).
   */
  async start(actions: readonly EbbAction[], callbacks?: RunCallbacks): Promise<RunResult> {
    if (this.clientState !== 'idle' && this.clientState !== 'complete' && this.clientState !== 'stopped') {
      throw new Error(`start() refused: state is ${this.clientState} (one run at a time; error is terminal)`);
    }
    const ctx: RunContext = {
      actions,
      callbacks,
      sent: 0,
      completed: 0,
      acks: [],
      pauseRequested: false,
      stopRequested: false,
      pauseDeferred: null,
      controlDeferred: null,
      pollInFlight: false,
      pollWake: null,
      settled: false,
      resolveRun: () => {},
    };
    const promise = new Promise<RunResult>((resolve) => {
      ctx.resolveRun = resolve;
    });
    this.run = { ctx, promise };
    this.clientState = 'running';
    // The loop's first pass runs synchronously to its first park, so the
    // initial writes are on the wire before start() returns.
    if (this.gated) {
      void this.runLegacy(ctx);
    } else {
      void this.runFifo(ctx);
    }
    return promise;
  }

  /**
   * Stops feeding immediately; the current action finishes on the device;
   * then ONE status query (`QP`) resolves `{pen}`. FIFO dialects drain by
   * polling QM to idle (reusing an in-flight poll, never stacking one);
   * legacy waits out the open pacing window so its QP lands at
   * gate-open, never inside the unserviced window.
   */
  async pause(): Promise<{ pen: PenState }> {
    if (this.clientState !== 'running' || this.run === null) {
      throw new Error(`pause() refused: state is ${this.clientState} (a running plot is required)`);
    }
    const ctx = this.run.ctx;
    ctx.pauseRequested = true;
    this.clientState = 'pausing';
    const deferred = createDeferred<{ pen: PenState }>();
    ctx.pauseDeferred = deferred;
    // The run loop resolves this at the post-drain QP; a run error
    // rejects it via settleRun.
    return deferred.promise;
  }

  /**
   * Resumes feeding. Where the dialect has `QS` (ebb/eieiai; legacy
   * answers `unknown CMD`, N3) the round-trip runs first and resolves the
   * reported position for 020's re-planning; legacy resolves null.
   */
  async resume(): Promise<{ axis1: number; axis2: number } | null> {
    if (this.clientState !== 'paused' || this.run === null) {
      throw new Error(`resume() refused: state is ${this.clientState} (a paused plot is required)`);
    }
    this.clientState = 'running';
    const ctx = this.run.ctx;
    let position: { axis1: number; axis2: number } | null = null;
    if (this.profile.features.qs) {
      try {
        position = this.parsePositionResponse(await this.send('QS'));
      } catch (error) {
        this.runError(ctx, error);
        ctx.controlDeferred?.resolve('stop'); // wake the parked loop so it exits
        ctx.controlDeferred = null;
        throw error;
      }
    }
    ctx.controlDeferred?.resolve('resume');
    ctx.controlDeferred = null;
    return position;
  }

  /**
   * Aborts. `ES` where the dialect has it (immediate and queue-clearing,
   * §3.9) with its ACK awaited; legacy sends the `EM,0` fallback and NEVER
   * `ES` (N5/DEC2) — through the writer gate, so it cannot land inside an
   * open dead window. If the tracked pen state is DOWN the pen is raised
   * before the run settles 'stopped'; when it is already up no redundant
   * SP opens a pointless 500 ms window.
   */
  async stop(): Promise<void> {
    if (
      this.run === null ||
      (this.clientState !== 'running' && this.clientState !== 'pausing' && this.clientState !== 'paused')
    ) {
      throw new Error(`stop() refused: state is ${this.clientState} (an active plot is required)`);
    }
    const run = this.run;
    run.ctx.stopRequested = true;
    this.clientState = 'stopping';
    // Wake the loop if it is parked in a pause; otherwise the flag is
    // checked at its next checkpoint.
    run.ctx.controlDeferred?.resolve('stop');
    run.ctx.controlDeferred = null;
    const result = await run.promise;
    if (result.outcome === 'error') {
      throw result.error;
    }
  }

  /** Send a JSON management channel command (`{...}\n`) and await its JSON reply. */
  async sendJson(
    req: JsonChannelRequest,
    timeoutMs = 2000,
  ): Promise<JsonChannelResponse> {
    if (this.clientState === 'error') {
      throw new Error('Client is in error state');
    }
    const wire = buildJsonCommand(req);
    return new Promise<JsonChannelResponse>((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.pendingJson.indexOf(entry);
          if (idx >= 0) this.pendingJson.splice(idx, 1);
          reject(new Error(`JSON command ${req.cmd} timed out`));
        }, timeoutMs),
      };
      this.pendingJson.push(entry);
      this.transport.write(new TextEncoder().encode(wire)).catch((err) => {
        const idx = this.pendingJson.indexOf(entry);
        if (idx >= 0) this.pendingJson.splice(idx, 1);
        clearTimeout(entry.timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private handleJsonLine(line: string): void {
    const entry = this.pendingJson.shift();
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    try {
      entry.resolve(parseJsonResponse(line));
    } catch (err) {
      entry.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  // --- the read side -----------------------------------------------------------

  /** Owns the LineSplitter and the single read pump for the session. */
  private startPump(): void {
    void (async (): Promise<void> => {
      try {
        for await (const chunk of this.transport.read()) {
          for (const line of this.splitter.push(chunk)) {
            if (line.trimStart().startsWith('{')) {
              this.handleJsonLine(line);
            } else {
              this.framer.pushLine(line);
            }
          }
        }
      } catch {
        // The transports honor the contract by ENDING iteration, not
        // throwing; a throw means the port is unusable either way.
        this.die('the byte stream ended with an error');
      }
    })();
  }

  /** FIFO correlation: the oldest pending command gets this response. */
  private handleResponse(response: DeviceResponse): void {
    const pending = this.pending.shift();
    if (pending === undefined) {
      return; // unsolicited bytes — nothing correlates, nothing changes
    }
    if (pending.timer !== null) clearTimeout(pending.timer);
    if (response.error) {
      const error = new EbbCommandError(
        pending.command,
        'device-error',
        `device rejected "${pending.command}": ${response.lines.join(' / ')}`,
        response.lines,
      );
      this.poison(error);
      pending.reject(error);
      return;
    }
    if (response.completedBy === 'idle' && !this.isNoOkResponse(pending.command)) {
      // The dialect reply for this command is OK-terminated; a response
      // that completed without one is protocol garbage.
      const error = new EbbCommandError(
        pending.command,
        'device-error',
        `no OK for "${pending.command}": ${response.lines.join(' / ')}`,
        response.lines,
      );
      this.poison(error);
      pending.reject(error);
      return;
    }
    if (this.gated) {
      // The window is armed at the ACK — the instant this response
      // completed — never at the write.
      this.armGate(pending.command);
    }
    pending.resolve(response);
  }

  /**
   * §2.3 rule 2 — the only replies that legitimately complete without an
   * `OK` line. ebb: QM/QG/V (bare data line); legacy/eieiai: the version
   * line (eieiai answers both spellings; QM/QS append OK there).
   */
  private isNoOkResponse(command: string): boolean {
    switch (this.profile.id) {
      case 'ebb3':
        return command === 'QM' || command === 'QG' || command === 'V';
      case 'eggduino-legacy':
        return command === 'v';
      case 'eieiai':
        return command === 'v' || command === 'V';
    }
  }

  // --- the legacy writer gate (B4/B5) ------------------------------------------

  /** Waits out the open dead window, if any. Instant when the gate is open. */
  private async waitGate(): Promise<void> {
    const remaining = this.gateUntil - Date.now();
    if (remaining > 0) {
      await new Promise<void>((resolve) => {
        this.timer.setTimeout(resolve, remaining);
      });
    }
  }

  /**
   * Arms the gate at the ACK of `command` for the dead window it opens
   * plus `legacyMarginMs`. Instant commands (SC, QP, EM, v, …) arm
   * nothing — the gate stays open behind them.
   */
  private armGate(command: string): void {
    const windowMs = this.legacyWindowMs(command);
    if (windowMs > 0) {
      this.gateUntil = Date.now() + windowMs + EBB_CLIENT_TIMING.legacyMarginMs;
    }
  }

  /**
   * The dead window a command opens with serial unserviced (EBB_PROTOCOL.md
   * §9). `SM` = max(commanded, stretched): the §9 speed clamp silently
   * stretches an over-speed move to max(|axis|)·1000 / maxStepRate steps/s
   * — pace by what the motion will actually take, never what was asked.
   * `SP` = its settle argument, 500 ms by default (§3.3); `TP` mirrors it
   * (§3.4). Everything else is instant.
   */
  private legacyWindowMs(command: string): number {
    const name = command.split(',')[0];
    switch (name) {
      case 'SM': {
        const parts = command.split(',');
        if (parts.length < 2) return 0;
        const duration = Number(parts[1]);
        const axis1 = parts.length > 2 ? Number(parts[2]) : 0;
        const axis2 = parts.length > 3 ? Number(parts[3]) : 0;
        if (!Number.isFinite(duration) || !Number.isFinite(axis1) || !Number.isFinite(axis2)) return 0;
        const stretched =
          (Math.max(Math.abs(axis1), Math.abs(axis2)) * 1000) / this.profile.limits.maxStepRate;
        return Math.max(duration, stretched);
      }
      case 'SP': {
        const parts = command.split(',');
        if (parts.length > 2) {
          const settle = Number(parts[2]);
          if (Number.isFinite(settle)) return Math.max(0, settle);
        }
        return EBB_CLIENT_TIMING.legacyPenSettleDefaultMs;
      }
      case 'TP': {
        const parts = command.split(',');
        if (parts.length > 1) {
          const settle = Number(parts[1]);
          if (Number.isFinite(settle)) return Math.max(0, settle);
        }
        return EBB_CLIENT_TIMING.legacyPenSettleDefaultMs;
      }
      default:
        return 0;
    }
  }

  // --- the wire writer -----------------------------------------------------------

  /** §2.1: upper-casing is legal only where the dialect is case-insensitive. */
  private applyCase(command: string): string {
    return this.profile.commandCase === 'upper' ? command.toUpperCase() : command;
  }

  /** §2.1 host line rule, enforced before any write can leave the client. */
  private validateCommand(command: string): void {
    if (command.length > MAX_COMMAND_CHARS) {
      throw new EbbCommandError(
        command,
        'invalid-command',
        `"${command}" is ${command.length} printable chars — the host line rule caps at ${MAX_COMMAND_CHARS}`,
      );
    }
    for (let i = 0; i < command.length; i++) {
      const code = command.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) {
        throw new EbbCommandError(
          command,
          'invalid-command',
          `"${command}" contains a control byte (0x${code.toString(16)}) — the wire line is printable ASCII plus CR`,
        );
      }
    }
  }

  /** Wire spelling for one action — the universal three-arg SM form (C4). */
  private actionWire(action: EbbAction): string {
    switch (action.kind) {
      case 'move':
        // Legacy's parser rejects the short form, so axis2 is never omitted.
        return `SM,${action.durationMs},${action.axis1},${action.axis2}`;
      case 'delay':
        // §3.6: the delay primitive is a zero-step SM.
        return `SM,${action.durationMs},0,0`;
      case 'pen':
        return this.penWire(action.state, action.settleMs);
    }
  }

  /**
   * §3.3 polarity: official SP,1 = up / SP,0 = down; legacy inverted
   * (SP,0 = up / SP,1 = down). Settle appended when given, bare otherwise
   * (§3.3's 500 ms default then applies on the device).
   */
  private penWire(state: PenState, settleMs?: number): string {
    const value =
      this.profile.pen.polarity === 'inverted' ? (state === 'up' ? 0 : 1) : state === 'up' ? 1 : 0;
    return settleMs === undefined ? `SP,${value}` : `SP,${value},${settleMs}`;
  }

  // --- legacy run loop (one move at a time) ------------------------------------

  private async runLegacy(ctx: RunContext): Promise<void> {
    try {
      for (let i = 0; i < ctx.actions.length; i++) {
        await this.waitGate(); // parks through the previous window
        if (ctx.settled) return;
        if (ctx.stopRequested) {
          await this.abort(ctx);
          return;
        }
        if (ctx.pauseRequested) {
          // The gate just opened: every written action is proven complete,
          // so the drain IS this checkpoint — QP goes out right here.
          await this.pauseQueryAndPark(ctx);
          if (ctx.settled) return;
          if (ctx.stopRequested) {
            await this.abort(ctx);
            return;
          }
        }
        const action = ctx.actions[i];
        // send() resolves at the ACK; handleResponse has already armed
        // the gate for the window that ACK opened (armed at the ACK,
        // never at the write — the slow-ACK pacing test pins that).
        await this.send(this.actionWire(action));
        if (ctx.settled) return;
        if (action.kind === 'pen') this.penState = action.state;
        ctx.sent = i + 1;
        this.emitProgress(ctx);
        this.scheduleLegacyProof(ctx, i);
      }
      // All written: the run settles only when the LAST window ends —
      // motion is still running after the last ACK.
      for (;;) {
        await this.waitGate();
        if (ctx.settled) return;
        if (ctx.stopRequested) {
          await this.abort(ctx);
          return;
        }
        if (ctx.pauseRequested) {
          await this.pauseQueryAndPark(ctx);
          if (ctx.settled) return;
          if (ctx.stopRequested) {
            await this.abort(ctx);
            return;
          }
          continue;
        }
        this.settleRun(ctx, { outcome: 'complete', sent: ctx.sent });
        return;
      }
    } catch (error) {
      this.runError(ctx, error);
    }
  }

  /**
   * Proves action `index` complete at the end of the window its ACK opened
   * — the same instant the gate opens for the next write.
   */
  private scheduleLegacyProof(ctx: RunContext, index: number): void {
    const delay = Math.max(0, this.gateUntil - Date.now());
    this.timer.setTimeout(() => {
      if (ctx.settled) return;
      ctx.completed += 1;
      ctx.callbacks?.onActionComplete?.(index);
      this.emitProgress(ctx);
    }, delay);
  }

  // --- FIFO run loop (stream ahead under credits) -------------------------------

  private async runFifo(ctx: RunContext): Promise<void> {
    try {
      for (;;) {
        if (ctx.settled) return;
        if (ctx.stopRequested) {
          await this.abort(ctx);
          return;
        }
        if (ctx.pauseRequested && ctx.completed >= ctx.sent) {
          // Drained (or nothing was ever fed): one QP, then park.
          await this.pauseQueryAndPark(ctx);
          continue;
        }
        if (!ctx.pauseRequested && ctx.sent < ctx.actions.length && ctx.sent - ctx.completed < this.profile.limits.maxFifo) {
          this.dispatchAction(ctx, ctx.sent);
          continue;
        }
        if (!ctx.pauseRequested && ctx.completed >= ctx.actions.length) {
          // Every action PROVEN complete — the run settles here, never on
          // the last ACK alone.
          this.settleRun(ctx, { outcome: 'complete', sent: ctx.sent });
          return;
        }
        // Blocked (no credits) or unproven (all sent). Let outstanding
        // ACKs land first — QM cannot usefully be asked before the device
        // has even confirmed receipt — then poll, one at a time.
        if (ctx.acks.length > 0) {
          await Promise.all(ctx.acks);
          continue;
        }
        if (ctx.pollInFlight) {
          const wake = ctx.pollWake;
          ctx.pollWake = null;
          await wake?.promise;
          continue;
        }
        this.pollFifo(ctx);
      }
    } catch (error) {
      this.runError(ctx, error);
    }
  }

  /**
   * Fire-and-forget dispatch: on FIFO dialects the ACK only confirms
   * enqueue — no completion signal — so the loop never waits for it; the
   * promise is kept only until it settles (the pre-poll ACK drain and
   * error routing), then pruned so the outstanding set stays O(maxFifo).
   */
  private dispatchAction(ctx: RunContext, index: number): void {
    const action = ctx.actions[index];
    const wire = this.actionWire(action);
    ctx.sent += 1;
    if (action.kind === 'pen') this.penState = action.state;
    this.emitProgress(ctx);
    const ack = this.send(wire);
    ctx.acks.push(ack);
    void ack.then(
      () => {
        this.pruneAck(ctx, ack);
      },
      (error: unknown) => {
        this.pruneAck(ctx, ack);
        this.runError(ctx, error);
      },
    );
  }

  /** A settled ACK leaves the outstanding set (they land in dispatch order). */
  private pruneAck(ctx: RunContext, ack: Promise<DeviceResponse>): void {
    const index = ctx.acks.indexOf(ack);
    if (index !== -1) ctx.acks.splice(index, 1);
  }

  /**
   * One QM round-trip, never stacked: the loop dispatches a poll only
   * when none is unanswered, and the drain reuses the in-flight one.
   */
  private pollFifo(ctx: RunContext): void {
    ctx.pollInFlight = true;
    const wake = createDeferred<void>();
    ctx.pollWake = wake;
    void this.send('QM').then(
      (response) => {
        ctx.pollInFlight = false;
        try {
          this.applyQM(ctx, response);
        } catch (error) {
          this.runError(ctx, error);
        }
        wake.resolve();
      },
      (error: unknown) => {
        ctx.pollInFlight = false;
        this.runError(ctx, error);
        wake.resolve();
      },
    );
  }

  /**
   * The conservative-batch QM reading (§3.7; ratified in the red review).
   * Fields after the name: [busy, busy, busy, queue]. A non-empty queue
   * proves NOTHING (QM cannot count a 16-deep queue); queue empty + all
   * clear → the device is idle, everything written is complete; queue
   * empty + any busy → exactly one action still executes. Released
   * credits fire completions in action order.
   */
  private applyQM(ctx: RunContext, response: DeviceResponse): void {
    const data = response.lines.length > 0 ? response.lines[0] : '';
    const fields = data.split(',');
    const values = fields.slice(1).map(Number);
    const shapeOk =
      fields.length >= 5 && fields[0] === 'QM' && values.length === 4 && values.every(Number.isFinite);
    if (!shapeOk) {
      throw new EbbCommandError(
        'QM',
        'device-error',
        `unrecognized QM status report: ${JSON.stringify(response.lines)}`,
        response.lines,
      );
    }
    if (values[3] === 1) return; // FIFO non-empty: nothing is PROVEN complete
    const executing = values[0] !== 0 || values[1] !== 0 || values[2] !== 0;
    const release = Math.max(0, ctx.sent - ctx.completed - (executing ? 1 : 0));
    for (let k = 0; k < release; k++) {
      ctx.completed += 1;
      ctx.callbacks?.onActionComplete?.(ctx.completed - 1);
    }
    if (release > 0) this.emitProgress(ctx);
  }

  // --- shared control paths ------------------------------------------------------

  /**
   * The pause's status query: `QP` at the drained/gate-open instant, the
   * answer resolves `pause()`, then the loop parks until resume()/stop().
   * §3.5: 1 = up, 0 = down on all profiles — the device's word wins the
   * tracked state.
   */
  private async pauseQueryAndPark(ctx: RunContext): Promise<void> {
    const response = await this.send('QP');
    if (ctx.settled) return;
    const pen = this.parsePenResponse(response);
    this.penState = pen;
    ctx.pauseRequested = false;
    const deferred = ctx.pauseDeferred;
    ctx.pauseDeferred = null;
    deferred?.resolve({ pen });
    if (!ctx.stopRequested) this.clientState = 'paused';
    const reason = await this.parkControl(ctx);
    if (ctx.settled) return;
    if (reason === 'stop') {
      await this.abort(ctx);
    }
  }

  /** Parks the loop until resume() (or a stop) wakes it. */
  private parkControl(ctx: RunContext): Promise<'resume' | 'stop'> {
    if (ctx.stopRequested) return Promise.resolve('stop');
    const deferred = createDeferred<'resume' | 'stop'>();
    ctx.controlDeferred = deferred;
    return deferred.promise;
  }

  /**
   * The stop path's abort, shared by both loops. ES where the dialect has
   * it, `EM,0` on legacy (never ES — N5/DEC2); both through the writer
   * gate, so neither can land inside an open dead window. Then the pen,
   * raised only when the tracked state is down.
   */
  private async abort(ctx: RunContext): Promise<void> {
    await this.send(this.profile.features.es ? 'ES' : 'EM,0');
    if (this.penState === 'down') {
      await this.send(this.penWire('up'));
      this.penState = 'up';
    }
    this.settleRun(ctx, { outcome: 'stopped', sent: ctx.sent });
  }

  // --- outcomes ---------------------------------------------------------------

  /** Sets the run's outcome exactly once; fires onError exactly once. */
  private settleRun(ctx: RunContext, input: SettleInput): void {
    if (ctx.settled) return;
    ctx.settled = true;
    if (this.run?.ctx === ctx) this.run = null;
    if (input.outcome === 'error') {
      ctx.callbacks?.onError?.(input.error);
      const deferred = ctx.pauseDeferred;
      ctx.pauseDeferred = null;
      deferred?.reject(input.error);
    }
    this.clientState = input.outcome;
    ctx.resolveRun(input);
  }

  /** Any loop-path failure becomes the run's single error outcome. */
  private runError(ctx: RunContext, error: unknown): void {
    const commandError =
      error instanceof EbbCommandError
        ? error
        : new EbbCommandError('', 'device-error', String(error));
    this.settleRun(ctx, { outcome: 'error', sent: ctx.sent, error: commandError });
  }

  private emitProgress(ctx: RunContext): void {
    ctx.callbacks?.onProgress?.({ sent: ctx.sent, completed: ctx.completed, total: ctx.actions.length });
  }

  // --- response data-line parsers ------------------------------------------------

  /** §3.5: `1` = up, `0` = down, on every profile. */
  private parsePenResponse(response: DeviceResponse): PenState {
    const line = response.lines.length > 0 ? response.lines[0] : '';
    if (line === '1') return 'up';
    if (line === '0') return 'down';
    throw new EbbCommandError(
      'QP',
      'device-error',
      `unrecognized QP pen report: ${JSON.stringify(response.lines)}`,
      response.lines,
    );
  }

  /** §4.1 QS: the data line is `<axis1>,<axis2>`. */
  private parsePositionResponse(response: DeviceResponse): { axis1: number; axis2: number } {
    const line = response.lines.length > 0 ? response.lines[0] : '';
    const parts = line.split(',');
    const axis1 = Number(parts[0]);
    const axis2 = Number(parts[1]);
    if (!Number.isInteger(axis1) || !Number.isInteger(axis2)) {
      throw new EbbCommandError(
        'QS',
        'device-error',
        `unrecognized QS position report: ${JSON.stringify(response.lines)}`,
        response.lines,
      );
    }
    return { axis1, axis2 };
  }

  // --- failure handling ------------------------------------------------------------

  /** Terminal: a timeout or device-error poisons the whole instance. */
  private poison(error: EbbCommandError): void {
    if (this.clientState !== 'error') {
      this.clientState = 'error';
      this.fatalError = error;
      this.timer.dispose?.();
    }
  }

  /**
   * The device is gone (onDisconnect, or the byte stream ended). Every
   * pending send rejects 'disconnected', an active run settles
   * `{outcome:'error'}`, and nothing is ever written again — the client
   * reports; reconnection (re-detect + new client) is the UI's business.
   */
  private die(message: string): void {
    const pendings = this.pending.splice(0);
    for (const pending of pendings) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.reject(
        new EbbCommandError(pending.command, 'disconnected', `${message} before "${pending.command}" was answered`),
      );
    }
    const jsonPendings = this.pendingJson.splice(0);
    for (const pending of jsonPendings) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.reject(new EbbCommandError('', 'disconnected', message));
    }
    const error = new EbbCommandError(
      pendings.length > 0 ? pendings[0].command : '',
      'disconnected',
      message,
    );
    this.poison(error);
    const run = this.run;
    if (run !== null && !run.ctx.settled) {
      this.settleRun(run.ctx, { outcome: 'error', sent: run.ctx.sent, error });
    }
    for (const listener of [...this.disconnectListeners]) {
      try {
        listener();
      } catch {
        // Disconnect listeners must not break remaining subscribers.
      }
    }
  }

  private removePending(pending: PendingSend): void {
    const index = this.pending.indexOf(pending);
    if (index !== -1) this.pending.splice(index, 1);
  }
}
