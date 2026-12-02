/**
 * The run-level streamer — issue 020 (PROJECT_PLAN.md §6.5 step 8 / §6.9).
 *
 * Drives an injected EBB client through a planned job: progress,
 * pause/resume, stop, batch repeat. The streamer tracks ITS OWN state
 * machine and forwards results — the wire behavior (pacing, safe
 * points, drain proofs) lives in the 018 client and stays there.
 *
 * ## The 018 closure note, honored by construction
 *
 * "Drive it via start()/callbacks and NEVER re-implement pacing." The
 * streamer hands `client.start()` the planner's action list UNCHANGED —
 * no injected delays, no re-chunking, no pacing arithmetic of its own.
 *
 * ## The state machine
 *
 *   'idle' → 'running' → {'pausing' → 'paused' → 'running'}
 *           → 'complete' | {'stopping' → 'stopped'} | 'error'
 *
 * 'complete' and 'stopped' allow a fresh `run()`/`repeat()` (the
 * ornament workflow: plot → finish/stop → swap object → repeat).
 * 'error' is terminal: the client is poisoned (018 A1) and the UI must
 * re-detect and build a new client; the streamer just reports it.
 *
 * ## Pause / resume — pass-through
 *
 * Safe-point semantics are the CLIENT's (legacy: the pacing window, QP
 * at gate-open; FIFO: the QM-proven drain). `resume()` resolves the
 * client's QS-reported position VERBATIM (or null on legacy, N3): the
 * streamer never edits the remaining action list, so what the caller
 * does with a mid-pause position drift is 023's policy, never silently
 * forged geometry here.
 *
 * Mid-run failures RESOLVE as `{outcome:'error', error}` (018 C8); a
 * REJECTED `start()` is the one different failure — nothing ever ran,
 * so the streamer restores itself untouched.
 *
 * DOM-free by construction (architecture rule).
 */

import { planJob } from './planner.js';
import type { PlotJob } from './planner.js';
import type { EbbAction, PenState, RunCallbacks, RunResult } from '../ebb/client.js';

/**
 * Exactly the client surface the streamer drives. The real `EbbClient`
 * (018) satisfies this structurally — no production change was needed
 * to make the pair true.
 */
export interface EbbClientLike {
  start(actions: readonly EbbAction[], callbacks?: RunCallbacks): Promise<RunResult>;
  pause(): Promise<{ pen: PenState }>;
  resume(): Promise<{ axis1: number; axis2: number } | null>;
  stop(): Promise<void>;
}

/** The full state union the streamer may ever report. */
export type StreamerState =
  | 'idle'
  | 'running'
  | 'pausing'
  | 'paused'
  | 'stopping'
  | 'stopped'
  | 'complete'
  | 'error';

/**
 * Streaming signals for the UI; every callback optional. `onRunEnd`
 * fires exactly once per run with the client's verbatim `RunResult` —
 * including error outcomes, whose `error` is carried on the result.
 */
export interface StreamerCallbacks {
  onProgress?: (info: { sent: number; completed: number; total: number }) => void;
  onActionComplete?: (index: number) => void;
  onRunEnd?: (result: RunResult) => void;
}

/** States a fresh run may start from (a settled run, or nothing yet). */
const STARTABLE_STATES: ReadonlySet<StreamerState> = new Set(['idle', 'complete', 'stopped']);
/** States an aborting stop() is legal in. */
const STOPPABLE_STATES: ReadonlySet<StreamerState> = new Set(['running', 'pausing', 'paused']);

export class JobStreamer {
  private readonly client: EbbClientLike;
  private streamerState: StreamerState = 'idle';
  /** The last job handed to run() — the batch-repeat input (PP §6.7). */
  private retainedJob: PlotJob | null = null;
  /** The callbacks of the last run, reused by a bare repeat(). */
  private retainedCallbacks: StreamerCallbacks | undefined;

  constructor(client: EbbClientLike) {
    this.client = client;
  }

  /** The run-level state machine. */
  get state(): StreamerState {
    return this.streamerState;
  }

  /** The last job handed to run(), for the UI and for repeat(). */
  get lastJob(): PlotJob | null {
    return this.retainedJob;
  }

  /**
   * Plan and stream `job`. The client receives the planner's action list
   * UNCHANGED; progress passes through verbatim; the returned promise
   * settles with the client's verbatim `RunResult`.
   */
  async run(job: PlotJob, callbacks?: StreamerCallbacks): Promise<RunResult> {
    this.assertStartable('run');
    const plan = planJob(job);
    const wrapped: RunCallbacks = {
      onProgress: (info) => callbacks?.onProgress?.(info),
      onActionComplete: (index) => callbacks?.onActionComplete?.(index),
    };

    const previousState = this.streamerState;
    const previousJob = this.retainedJob;
    const previousCallbacks = this.retainedCallbacks;

    // A synchronous refusal throws before anything below runs — the
    // streamer is untouched.
    const runPromise = this.client.start(plan.actions, wrapped);
    this.retainedJob = job;
    this.retainedCallbacks = callbacks;
    this.streamerState = 'running';

    let result: RunResult;
    try {
      result = await runPromise;
    } catch (error) {
      // A rejected start() (the client's own guard — mid-run failures
      // resolve as {outcome:'error'} instead): nothing ever ran, so the
      // streamer is restored exactly as it was.
      this.streamerState = previousState;
      this.retainedJob = previousJob;
      this.retainedCallbacks = previousCallbacks;
      throw error;
    }

    this.streamerState = result.outcome;
    callbacks?.onRunEnd?.(result);
    return result;
  }

  /**
   * Pause at the client's next safe point. Pass-through: the drain (QM
   * proof / pacing window) is the client's; this resolves its `{pen}`.
   */
  async pause(): Promise<{ pen: PenState }> {
    if (this.streamerState !== 'running') {
      throw new Error(
        `pause() refused: streamer state is '${this.streamerState}' — a running plot is required`,
      );
    }
    this.streamerState = 'pausing';
    const pen = await this.client.pause();
    this.streamerState = 'paused';
    return pen;
  }

  /**
   * Resume feeding. Resolves the client's QS-reported position VERBATIM
   * (null on legacy, N3) — the streamer never edits the remaining
   * action list.
   */
  async resume(): Promise<{ axis1: number; axis2: number } | null> {
    if (this.streamerState !== 'paused') {
      throw new Error(
        `resume() refused: streamer state is '${this.streamerState}' — a paused plot is required`,
      );
    }
    const position = await this.client.resume();
    this.streamerState = 'running';
    return position;
  }

  /**
   * Abort the active run. `client.stop()` already waits out the abort
   * path (ES/EM,0 + pen raise); the run settles 'stopped' with its own
   * last word on the state if it lands first.
   */
  async stop(): Promise<void> {
    if (!STOPPABLE_STATES.has(this.streamerState)) {
      throw new Error(
        `stop() refused: streamer state is '${this.streamerState}' — an active plot is required`,
      );
    }
    this.streamerState = 'stopping';
    await this.client.stop();
    if (this.streamerState === 'stopping') this.streamerState = 'stopped';
  }

  /**
   * Batch repeat (PP §6.7): re-run the retained job. Planner determinism
   * hands `client.start()` a byte-identical action list. Without
   * callbacks the last run's are reused; with, the fresh ones.
   */
  async repeat(callbacks?: StreamerCallbacks): Promise<RunResult> {
    this.assertStartable('repeat');
    if (this.retainedJob === null) {
      throw new Error('repeat() refused: no job has been run yet — run(job) first');
    }
    return this.run(this.retainedJob, callbacks ?? this.retainedCallbacks);
  }

  /** A fresh run needs a settled streamer; 'error' is terminal (018 A1). */
  private assertStartable(caller: string): void {
    if (STARTABLE_STATES.has(this.streamerState)) return;
    const terminal =
      this.streamerState === 'error'
        ? ' — the client is terminal; re-detect and build a new client and streamer'
        : '';
    throw new Error(`${caller}() refused: streamer state is '${this.streamerState}'${terminal}`);
  }
}
