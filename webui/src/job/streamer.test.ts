/**
 * Job engine — issue 020, RED phase (test engineer). Part 3 of 4.
 *
 * The streamer (`src/job/streamer.ts`, PROJECT_PLAN.md §6.5 step 8 / §6.9):
 * the run-level state machine that drives an injected EBB client through a
 * planned job — progress, pause/resume, stop, batch repeat.
 * `./streamer.js` does not exist yet — every test below is red until the
 * green phase implements it. This file IS the contract.
 *
 * ## Injection, not wiring
 *
 * The streamer depends on `EbbClientLike` — exactly the four methods it
 * needs: `start / pause / resume / stop`. The real `EbbClient` (018)
 * satisfies it STRUCTURALLY, so no production change is needed to make
 * these tests true of the real pair. The tests below run against a
 * hand-scripted fake with manually-resolved promises: they pin the
 * STREAMER's contract — the wire behavior was pinned in 018 against
 * MockTransport and stays there.
 *
 * ## The 018 closure note, pinned as a test
 *
 * "Drive it via start()/callbacks and NEVER re-implement pacing." The
 * streamer hands `client.start()` the planner's action list UNCHANGED —
 * no injected delays, no re-chunking, no pacing arithmetic of its own.
 * Pacing (legacy one-move-at-a-time windows, FIFO credits, the QM proof)
 * lives in the client and was ratified there.
 *
 * ## The state machine
 *
 *   'idle' → 'running' → {'pausing' → 'paused' → 'running'}
 *           → 'complete' | {'stopping' → 'stopped'} | 'error'
 *
 * 'complete' and 'stopped' allow a fresh `run()`/`repeat()` (the ornament
 * workflow: plot → finish/stop → swap object → repeat). 'error' is
 * terminal: the client is poisoned (018 A1) and the UI must re-detect and
 * build a new client; the streamer just reports it.
 *
 * ## Pause / resume
 *
 * Pass-through: safe-point semantics are the CLIENT's (legacy: the pacing
 * window, QP at gate-open; FIFO: the QM-proven drain). The streamer only
 * tracks its own state and forwards the results. `resume()` resolves the
 * client's QS-reported position VERBATIM ({axis1, axis2}, or null on
 * legacy, N3) — the streamer never edits the remaining action list, so
 * what the caller does with a mid-pause position drift (e.g. a jog during
 * 022's wizard) is 023's policy, not silently-forged geometry here.
 *
 * ## Batch repeat (PP §6.7: "one-click re-run of the last job with the
 * same object profile")
 *
 * `repeat(callbacks?)` re-runs the retained job: `client.start()` receives
 * a byte-identical action list (planner determinism). Without callbacks
 * the last run's callbacks are reused; with, the fresh ones.
 */

import { describe, it, expect } from 'vitest';
import { EbbCommandError } from '../ebb/client.js';
import type { EbbAction, PenState, RunCallbacks, RunResult } from '../ebb/client.js';
import { PROFILES } from '../profiles/profiles.js';
import { JobStreamer } from './streamer.js';
import type { EbbClientLike, StreamerCallbacks, StreamerState } from './streamer.js';
import type { PlotJob } from './planner.js';
import type { ObjectProfile } from './model.js';
import type { SvgPolyline } from '../svg/import.js';

// --- the fake client -------------------------------------------------------------

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Manually-scripted EBB client: every method records its call and parks on
 * a promise the TEST resolves. `settleX()` resolves the latest outstanding
 * call — the tests thereby pin exactly when the streamer may proceed.
 */
class FakeEbbClient implements EbbClientLike {
  readonly startCalls: { actions: readonly EbbAction[]; callbacks?: RunCallbacks }[] = [];
  pauseCount = 0;
  resumeCount = 0;
  stopCount = 0;
  /** When set, the next start() throws synchronously (a poisoned client). */
  failNextStart: Error | null = null;

  // Deferreds are named *Deferred on purpose: a field named like an
  // EbbClientLike method would shadow the prototype method on every
  // instance and turn the fake into a harness bug.
  private runDeferred: Deferred<RunResult> | null = null;
  private pauseDeferred: Deferred<{ pen: PenState }> | null = null;
  private resumeDeferred: Deferred<{ axis1: number; axis2: number } | null> | null = null;
  private stopDeferred: Deferred<void> | null = null;

  start(actions: readonly EbbAction[], callbacks?: RunCallbacks): Promise<RunResult> {
    if (this.failNextStart !== null) {
      const error = this.failNextStart;
      this.failNextStart = null;
      throw error;
    }
    this.startCalls.push({ actions: [...actions], callbacks });
    const d = deferred<RunResult>();
    this.runDeferred = d;
    this.pauseDeferred = null;
    this.resumeDeferred = null;
    this.stopDeferred = null;
    return d.promise;
  }

  pause(): Promise<{ pen: PenState }> {
    this.pauseCount += 1;
    const d = deferred<{ pen: PenState }>();
    this.pauseDeferred = d;
    return d.promise;
  }

  resume(): Promise<{ axis1: number; axis2: number } | null> {
    this.resumeCount += 1;
    const d = deferred<{ axis1: number; axis2: number } | null>();
    this.resumeDeferred = d;
    return d.promise;
  }

  stop(): Promise<void> {
    this.stopCount += 1;
    const d = deferred<void>();
    this.stopDeferred = d;
    return d.promise;
  }

  // -- test-side controls --
  settleRun(result: RunResult): void {
    this.runDeferred?.resolve(result);
  }
  settlePause(pen: PenState): void {
    this.pauseDeferred?.resolve({ pen });
  }
  settleResume(position: { axis1: number; axis2: number } | null): void {
    this.resumeDeferred?.resolve(position);
  }
  settleStop(): void {
    this.stopDeferred?.resolve();
  }
  emitProgress(info: { sent: number; completed: number; total: number }): void {
    this.startCalls.at(-1)?.callbacks?.onProgress?.(info);
  }
  emitComplete(index: number): void {
    this.startCalls.at(-1)?.callbacks?.onActionComplete?.(index);
  }
}

// --- helpers -------------------------------------------------------------------

const objectProfile: ObjectProfile = {
  name: 'Streamer test egg',
  circumferenceMm: 100,
  stepsPerRev: 3200,
  axialStepsPerMm: 100,
  axialSpanMm: 100,
  penUpClearanceMm: 2,
  penDownClearanceMm: 0,
  seamMm: 0,
};

const polylines: SvgPolyline[] = [
  { points: [{ x: 0, y: 0 }, { x: 25, y: 0 }], strokeColor: 'black', strokeWidth: 1, fill: null },
];

const job = (object: ObjectProfile = objectProfile): PlotJob => ({
  polylines,
  objectProfile: object,
  deviceProfile: PROFILES['eggduino-legacy'],
  options: undefined,
});

/**
 * The plan for `job()` at planner defaults — hand-computed once here so
 * the streamer tests never depend on the planner's internals:
 * (0,0)→(25,0) from the origin: no travel, 25 mm at 25 mm/s = 1000 ms,
 * axis2 = 800 steps (800 steps/s, under the legacy cap).
 */
const plannedActions: readonly EbbAction[] = [
  { kind: 'pen', state: 'down', settleMs: 500 },
  { kind: 'move', durationMs: 1000, axis1: 0, axis2: 800 },
  { kind: 'pen', state: 'up', settleMs: 500 },
];

interface Sink {
  readonly callbacks: StreamerCallbacks;
  readonly progress: { sent: number; completed: number; total: number }[];
  readonly completed: number[];
  readonly runEnds: RunResult[];
}

const sink = (): Sink => {
  const progress: Sink['progress'] = [];
  const completed: number[] = [];
  const runEnds: RunResult[] = [];
  return {
    progress,
    completed,
    runEnds,
    callbacks: {
      onProgress: (info) => {
        progress.push({ ...info });
      },
      onActionComplete: (index) => {
        completed.push(index);
      },
      onRunEnd: (result) => {
        runEnds.push(result);
      },
    },
  };
};

/** The full state union the streamer may ever report. */
const STREAMER_STATES: readonly StreamerState[] = [
  'idle',
  'running',
  'pausing',
  'paused',
  'stopping',
  'stopped',
  'complete',
  'error',
];

// --- run: the verbatim feed ------------------------------------------------------

describe('run() — plans, feeds the client VERBATIM, tracks state', () => {
  it('a fresh streamer is idle, and its state is always inside the pinned union', async () => {
    const streamer = new JobStreamer(new FakeEbbClient());
    expect(streamer.state).toBe('idle');
    expect(STREAMER_STATES).toContain(streamer.state);
  });

  it('hands client.start() the planner actions UNCHANGED — the 018 note: never rewrite pacing', async () => {
    // No injected delays, no re-chunked moves, no extra pen actions: the
    // array is byte-for-byte the plan. Pacing is the client's.
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    expect(fake.startCalls).toHaveLength(1);
    expect(fake.startCalls[0]!.actions).toEqual(plannedActions);
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    const result = await running;
    expect(result).toEqual({ outcome: 'complete', sent: 3 });
    expect(streamer.state).toBe('complete');
  });

  it('forwards the client progress verbatim — the client counts, the streamer reports', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const s = sink();
    const running = streamer.run(job(), s.callbacks);
    fake.emitProgress({ sent: 1, completed: 0, total: 3 });
    fake.emitProgress({ sent: 1, completed: 1, total: 3 });
    fake.emitProgress({ sent: 3, completed: 3, total: 3 });
    fake.emitComplete(0);
    fake.emitComplete(1);
    fake.emitComplete(2);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running;
    // total is the plan length; sent/completed pass through in order.
    expect(s.progress).toEqual([
      { sent: 1, completed: 0, total: 3 },
      { sent: 1, completed: 1, total: 3 },
      { sent: 3, completed: 3, total: 3 },
    ]);
    expect(s.completed).toEqual([0, 1, 2]);
    expect(s.runEnds).toEqual([{ outcome: 'complete', sent: 3 }]);
  });

  it('an empty job streams an empty action list — nothing to plot is a complete run', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run({ ...job(), polylines: [] });
    expect(fake.startCalls[0]!.actions).toEqual([]);
    fake.settleRun({ outcome: 'complete', sent: 0 });
    const result = await running;
    expect(result.outcome).toBe('complete');
    expect(streamer.state).toBe('complete');
  });

  it('retains the job for the UI (lastJob) and updates it per run', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    expect(streamer.lastJob).toBeNull();
    const first = job();
    const running = streamer.run(first);
    expect(streamer.lastJob).toEqual(first);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running;
    const second = job({ ...objectProfile, name: 'Second egg' });
    const running2 = streamer.run(second);
    expect(streamer.lastJob).toEqual(second);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running2;
  });
});

// --- pause / resume --------------------------------------------------------------

describe('pause() / resume() — pass-through to the client, state tracked', () => {
  it('pause(): pausing → paused; the safe point is the client\'s (018 owns drain/QP)', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    const pausing = streamer.pause();
    expect(streamer.state).toBe('pausing');
    expect(fake.pauseCount).toBe(1);
    fake.settlePause('down');
    const paused = await pausing;
    expect(paused).toEqual({ pen: 'down' });
    expect(streamer.state).toBe('paused');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running;
  });

  it('resume() on a QS dialect resolves the reported position VERBATIM', async () => {
    // The corpus QS row (qs-position: 1421,-429) — the streamer adds
    // nothing and changes nothing; acting on a mid-pause drift is the
    // caller's policy (023), never silently-forged geometry here.
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    const pausing = streamer.pause();
    fake.settlePause('up');
    await pausing;
    const resumed = streamer.resume();
    expect(fake.resumeCount).toBe(1);
    fake.settleResume({ axis1: 1421, axis2: -429 });
    const position = await resumed;
    expect(position).toEqual({ axis1: 1421, axis2: -429 });
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    const result = await running;
    expect(result.outcome).toBe('complete');
  });

  it('resume() on legacy resolves null (no QS — N3) and still resumes', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    const pausing = streamer.pause();
    fake.settlePause('up');
    await pausing;
    const resumed = streamer.resume();
    fake.settleResume(null);
    const position = await resumed;
    expect(position).toBeNull();
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running;
  });
});

// --- stop -----------------------------------------------------------------------

describe('stop() — aborts, clears the active run', () => {
  it('stop(): stopping → stopped; the run settles stopped; a fresh run is allowed after', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const s = sink();
    const running = streamer.run(job(), s.callbacks);
    const stopping = streamer.stop();
    expect(streamer.state).toBe('stopping');
    expect(fake.stopCount).toBe(1);
    fake.settleStop();
    fake.settleRun({ outcome: 'stopped', sent: 2 });
    await stopping;
    const result = await running;
    expect(result).toEqual({ outcome: 'stopped', sent: 2 });
    expect(streamer.state).toBe('stopped');
    expect(s.runEnds).toEqual([{ outcome: 'stopped', sent: 2 }]);
    // "stop clears": the active run is gone — a brand-new job runs next.
    const running2 = streamer.run(job());
    expect(fake.startCalls).toHaveLength(2);
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running2;
    expect(streamer.state).toBe('complete');
  });
});

// --- error outcome ---------------------------------------------------------------

describe('error runs — terminal, passed through', () => {
  it('an error outcome settles the streamer \'error\' with the client\'s error carried', async () => {
    // The client RESOLVES error outcomes (018 C8 — a long-running op
    // reports how it ended); the streamer mirrors that instead of throwing.
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const s = sink();
    const running = streamer.run(job(), s.callbacks);
    const failure = new EbbCommandError('SM,1000,400,0', 'timeout', 'no response');
    fake.settleRun({ outcome: 'error', sent: 2, error: failure });
    const result = await running;
    expect(result.outcome).toBe('error');
    expect(result.error).toBe(failure);
    expect(streamer.state).toBe('error');
    expect(s.runEnds).toEqual([{ outcome: 'error', sent: 2, error: failure }]);
  });

  it('a client that refuses start() outright rejects run() verbatim; the streamer state is untouched', async () => {
    // A poisoned client throws from start() (018's 'unavailable' path) —
    // nothing ever ran, so the streamer's state does not move.
    const fake = new FakeEbbClient();
    fake.failNextStart = new Error('client is in terminal error state');
    const streamer = new JobStreamer(fake);
    await expect(streamer.run(job())).rejects.toThrow(/terminal error state/);
    expect(streamer.state).toBe('idle');
  });
});

// --- batch repeat ----------------------------------------------------------------

describe('repeat() — batch repeat of the retained job+profile', () => {
  it('re-runs the retained job: client.start() gets a byte-identical action list', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const s = sink();
    const first = streamer.run(job(), s.callbacks);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await first;
    const second = streamer.repeat();
    expect(fake.startCalls).toHaveLength(2);
    expect(fake.startCalls[1]!.actions).toEqual(fake.startCalls[0]!.actions);
    expect(fake.startCalls[1]!.actions).toEqual(plannedActions);
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    const result = await second;
    expect(result.outcome).toBe('complete');
    expect(streamer.state).toBe('complete');
  });

  it('repeat() without callbacks reuses the last run\'s callbacks', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const s = sink();
    const first = streamer.run(job(), s.callbacks);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await first;
    const second = streamer.repeat();
    fake.emitProgress({ sent: 1, completed: 0, total: 3 });
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await second;
    // The same sink saw both runs.
    expect(s.progress).toEqual([{ sent: 1, completed: 0, total: 3 }]);
    expect(s.runEnds).toHaveLength(2);
  });

  it('repeat(callbacks) routes the re-run to the fresh callbacks', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const first = streamer.run(job(), sink().callbacks);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await first;
    const fresh = sink();
    const second = streamer.repeat(fresh.callbacks);
    fake.emitProgress({ sent: 3, completed: 3, total: 3 });
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await second;
    expect(fresh.progress).toEqual([{ sent: 3, completed: 3, total: 3 }]);
  });

  it('repeat() after a stop re-runs the same job (the ornament workflow)', async () => {
    // plot → stop (egg out of alignment) → swap/re-seat the object →
    // repeat: the SAME job+profile re-plans byte-identically.
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    const stopping = streamer.stop();
    fake.settleStop();
    fake.settleRun({ outcome: 'stopped', sent: 1 });
    await stopping;
    await running;
    const again = streamer.repeat();
    expect(fake.startCalls[1]!.actions).toEqual(fake.startCalls[0]!.actions);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    const result = await again;
    expect(result.outcome).toBe('complete');
  });

  it('repeat() with no retained job refuses (readable error)', async () => {
    const streamer = new JobStreamer(new FakeEbbClient());
    await expect(streamer.repeat()).rejects.toThrow(/job/);
    expect(streamer.state).toBe('idle');
  });
});

// --- refusals --------------------------------------------------------------------

describe('refusals — the streamer guards its own state machine', () => {
  it('run() while a run is active refuses, naming the state', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    await expect(streamer.run(job())).rejects.toThrow(/running/);
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running;
    // After a settled run a fresh run is allowed (client permits start()
    // from 'complete').
    const running2 = streamer.run(job());
    expect(streamer.state).toBe('running');
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running2;
  });

  it('pause() / resume() / stop() refuse outside their states, naming the state', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    await expect(streamer.pause()).rejects.toThrow(/idle/);
    await expect(streamer.resume()).rejects.toThrow(/idle/);
    await expect(streamer.stop()).rejects.toThrow(/idle/);

    const running = streamer.run(job());
    await expect(streamer.resume()).rejects.toThrow(/running/); // only a paused plot resumes
    const pausing = streamer.pause();
    await expect(streamer.pause()).rejects.toThrow(/pausing/); // one pause at a time
    fake.settlePause('up');
    await pausing;
    await expect(streamer.pause()).rejects.toThrow(/paused/);
    fake.settleRun({ outcome: 'complete', sent: 3 });
    await running;
    await expect(streamer.pause()).rejects.toThrow(/complete/);
  });

  it('an error streamer refuses further runs — the client is terminal (018 A1)', async () => {
    const fake = new FakeEbbClient();
    const streamer = new JobStreamer(fake);
    const running = streamer.run(job());
    fake.settleRun({ outcome: 'error', sent: 2, error: new EbbCommandError('SM,1,0,0', 'timeout', 'x') });
    await running;
    await expect(streamer.run(job())).rejects.toThrow(/error/);
    await expect(streamer.repeat()).rejects.toThrow(/error/);
    expect(streamer.state).toBe('error');
  });
});
