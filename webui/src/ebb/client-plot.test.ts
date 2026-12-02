/**
 * EBB client — issue 018, RED phase (test engineer).
 *
 * Part 3 of 3 (plot control): the start/pause/resume/stop state machine and
 * the safe-stop paths. `./client.js` does not exist yet: every test below is
 * red (module missing) until the green phase implements it.
 *
 * **The state machine (C6).** `client.state`:
 * 'idle' → 'running' → {'pausing' → 'paused' → 'running'} → 'complete' |
 * {'stopping' → 'stopped'} | 'error'. Terminal states are 'complete',
 * 'stopped', 'error'. `start(actions, callbacks?)` settles with
 * `{ outcome: 'complete' | 'stopped' | 'error', sent, error? }` — it
 * RESOLVES for error outcomes too (a long-running op reports how it ended;
 * the live `onError` callback is the UI's streaming signal, `RunResult.error`
 * the awaiter's).
 *
 * - **Pause** stops feeding immediately; the current action finishes on the
 *   device; then ONE status query: `QP`, and `pause()` resolves
 *   `{ pen: 'up' | 'down' }` (§3.5: 1 = up, 0 = down on all profiles).
 *   "Finishes" per dialect: fifo profiles poll `QM` until it reports idle
 *   (the drain reuses an in-flight poll, never stacking a second);
 *   legacy waits out the open pacing window — its `QP` lands at gate-open,
 *   never inside the unserviced window (EP§9).
 * - **Resume** is the `QS` round-trip where the dialect has it (§4.1:
 *   ebb/eieiai; legacy answers `unknown CMD`, N3 — legacy sends NO query).
 *   `resume()` resolves the reported position `{axis1, axis2}` (parsed from
 *   the QS data line) or `null` on legacy. Re-planning from that position is
 *   020's job; this client only delivers the round-trip.
 * - **Stop** aborts: ebb/eieiai send `ES` and wait for its ACK (§3.9;
 *   ES is immediate and queue-clearing), legacy sends the `EM,0` fallback
 *   and NEVER `ES` (N5/DEC2). Safety ordering (C7): if the client's tracked
 *   pen state is DOWN, the pen is RAISED after the abort (`SP` up) before
 *   the run settles 'stopped' — never leave the pen down mid-stream; when
 *   the pen is already up no redundant SP is sent. Legacy's abort obeys the
 *   writer gate (EM,0 cannot land inside an open dead window).
 * - **A run settles 'complete' only when every action is PROVEN complete**
 *   — fifo dialects via a QM idle report, legacy via the last window's end.
 *
 * **Safe stop on failure (C8).** Mid-stream timeout, garbage response, or
 * disconnect: the run settles `{ outcome: 'error', error }` with the
 * `EbbCommandError` kind discriminating ('timeout' / 'device-error' /
 * 'disconnected'), `onError` fires once, state is terminal 'error', and
 * NOTHING more is written — the client reports; the UI handles
 * reconnection (a new client after re-detection).
 *
 * Timing determinism: every pause/stop call below is placed inside a
 * scripted latency window (a delayed response), so the exact instant of the
 * call cannot race the flush. Boundaries are asserted to the millisecond
 * where the contract pins them (legacy gates), and by full write-sequence
 * equality elsewhere (the mock's byte-exact `expect` rejects any wrong
 * write, so an over-eager implementation fails loudly, not silently).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockTransport } from '../transport/mock.js';
import type { ScriptStep } from '../transport/mock.js';
import { ResponseFramer } from '../transport/framing.js';
import type { FramingProfile } from '../transport/framing.js';
import { PROFILES } from '../profiles/profiles.js';
import type { DeviceProfile, ProfileId } from '../profiles/profiles.js';
import { EbbClient, EbbCommandError } from './client.js';
import type { EbbAction, RunCallbacks, RunResult } from './client.js';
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

const writesOf = (mock: MockTransport): string[] => mock.writes.map((b) => dec.decode(b));
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const move = (durationMs: number, axis1: number, axis2: number): EbbAction => ({
  kind: 'move',
  durationMs,
  axis1,
  axis2,
});
const pen = (state: 'up' | 'down', settleMs?: number): EbbAction =>
  settleMs === undefined ? { kind: 'pen', state } : { kind: 'pen', state, settleMs };

interface Sink {
  callbacks: RunCallbacks;
  completed: number[];
  progress: { sent: number; completed: number; total: number }[];
  errors: EbbCommandError[];
}
const sink = (): Sink => {
  const completed: number[] = [];
  const progress: Sink['progress'] = [];
  const errors: EbbCommandError[] = [];
  return {
    completed,
    progress,
    errors,
    callbacks: {
      onProgress: (info) => {
        progress.push({ ...info });
      },
      onActionComplete: (index) => {
        completed.push(index);
      },
      onError: (error) => {
        errors.push(error);
      },
    },
  };
};

describe('start → stream → complete (issue 018 C6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('eieiai: streams the corpus move rows, ACKs on enqueue, and completes after the QM idle proof', async () => {
    // The owner's device takes its first commanded motion here — byte-exact
    // rows from eieiai/sm-move.trace: `SM,1000,400,-766\r` (row 1) and the
    // axis2=0 move of row 2 written in the client's explicit two-axis form
    // (the trace's row 2 omits axis2; the client never does — legacy
    // REQUIRES three args, so the one-axis short form is never emitted
    // cross-profile). §3.6 eieiai: ACK on enqueue, handler never blocks; the
    // run completes on the QM idle proof (qm-idle.trace).
    const script: ScriptStep[] = [
      ...traceSteps('eieiai', 'sm-move').slice(0, 1),
      { expect: 'SM,1000,400,0\r', response: 'OK\r\n' },
      { expect: 'QM\r', response: traceResponse('eieiai', 'qm-idle', 'QM\r') },
    ];
    const actions: EbbAction[] = [move(1000, 400, -766), move(1000, 400, 0)];
    const { client, mock } = await makeClient('eieiai', script);
    const s = sink();
    let settled: RunResult | undefined;
    const run = client.start(actions, s.callbacks).then((result) => {
      settled = result;
      return result;
    });

    await advance(500); // both ACKs land immediately; the proof poll completes on its OK
    const result = await run;
    expect(result).toEqual({ outcome: 'complete', sent: 2 }); // no error field on a clean run
    expect(settled).toBeDefined();
    expect(client.state).toBe('complete');
    expect(writesOf(mock)).toEqual(['SM,1000,400,-766\r', 'SM,1000,400,0\r', 'QM\r']);
    expect(s.completed).toEqual([0, 1]);
    expect(s.progress.at(-1)).toEqual({ sent: 2, completed: 2, total: 2 });
    expect(s.errors).toEqual([]);
    await mock.close();
  });
});

describe('pause / resume (issue 018 C6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ebb: pause stops feeding and drains via QM, queries QP; resume does the QS round-trip and resumes feeding', async () => {
    // Five moves against the 3-in-flight cap. The pause call lands inside a
    // scripted 500 ms QM latency so it cannot race the flush. QM answers on
    // ebb have no OK (§3.7) — they complete by line-idle; the QP row is the
    // boot pen-up (qp-pen-boot.trace, `1\n\rOK\r\n` — LF-CR data line); the
    // QS row is the doc-quoted qs-position packet `1421,-429\n\rOK\r\n`,
    // scripted as a representative mid-plot position to prove real parsing.
    const smBytes = (i: number): string => `SM,1000,250,${-766 - i}\r`;
    const smStep = (i: number): ScriptStep => ({ expect: smBytes(i), response: 'OK\r\n' });
    const actions: EbbAction[] = [0, 1, 2, 3, 4].map((i) => move(1000, 250, -766 - i));
    const script: ScriptStep[] = [
      smStep(0),
      smStep(1),
      smStep(2),
      { expect: 'QM\r', response: 'QM,1,1,1,1\n\r' }, // blocked feeder polls: still busy
      { expect: 'QM\r', response: 'QM,1,1,1,1\n\r', delayMs: 500 }, // busy — the pause window
      { expect: 'QM\r', response: 'QM,0,0,0,0\n\r' }, // drained: everything proven complete
      { expect: 'QP\r', response: traceResponse('ebb', 'qp-pen-boot', 'QP\r') },
      { expect: 'QS\r', response: traceResponse('ebb', 'qs-position', 'QS\r') },
      smStep(3),
      smStep(4), // feeding resumes after the pause
      { expect: 'QM\r', response: 'QM,0,0,0,0\n\r' }, // proof of the tail
    ];
    const { client, mock } = await makeClient('ebb3', script);
    const s = sink();
    const run = client.start(actions, s.callbacks);

    await advance(200); // t=200: three moves + two polls out; the second poll answers at ~550
    expect(writesOf(mock)).toEqual([smBytes(0), smBytes(1), smBytes(2), 'QM\r', 'QM\r']);
    expect(client.state).toBe('running');

    const pausing = client.pause();
    await advance(100); // t=300: the drain is waiting on the in-flight poll
    expect(client.state).toBe('pausing');
    expect(writesOf(mock)).toHaveLength(5); // no feeding, no stacked poll while one is in flight

    await advance(1000); // the poll answers, the drain re-polls to idle, QP lands
    const paused = await pausing;
    expect(paused).toEqual({ pen: 'up' }); // ebb QP: 1 = up (qp-pen-boot row)
    expect(client.state).toBe('paused');
    expect(writesOf(mock)).toEqual([
      smBytes(0),
      smBytes(1),
      smBytes(2),
      'QM\r',
      'QM\r',
      'QM\r',
      'QP\r',
    ]); // moves 3 and 4 were never fed

    const resumed = client.resume();
    await advance(500); // the QS round-trip, then feeding resumes and proves the tail
    const position = await resumed;
    expect(position).toEqual({ axis1: 1421, axis2: -429 }); // parsed from the QS data line
    const result = await run;
    expect(result.outcome).toBe('complete');
    expect(writesOf(mock)).toEqual([
      smBytes(0),
      smBytes(1),
      smBytes(2),
      'QM\r',
      'QM\r',
      'QM\r',
      'QP\r',
      'QS\r',
      smBytes(3),
      smBytes(4),
      'QM\r',
    ]);
    expect(s.completed).toEqual([0, 1, 2, 3, 4]);
    expect(s.errors).toEqual([]);
    await mock.close();
  });

  it('legacy: pause waits out the open window, queries QP at gate-open; resume sends NO QS and resumes feeding (position null)', async () => {
    // Legacy has no QM and no QS (N1/N3 — both `unknown CMD`): the "current
    // action finishes" is the pacing window itself, the status query is QP
    // (registered), and resume's position is unknowable — null. The QP must
    // not land inside the unserviced window (EP§9): it goes out exactly at
    // gate-open.
    const smBytes = 'SM,1000,400,0\r';
    const script: ScriptStep[] = [
      { expect: smBytes, response: 'OK\r\n' },
      { expect: 'QP\r', response: traceResponse('legacy', 'qp-pen', 'QP\r') }, // boot: 1\r\nOK\r\n
      { expect: smBytes, response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const s = sink();
    const run = client.start([move(1000, 400, 0), move(1000, 400, 0)], s.callbacks);

    await advance(100); // t=100: the first move is out, its window runs to t=1050
    expect(writesOf(mock)).toEqual([smBytes]);
    const pausing = client.pause();
    await advance(400); // t=500: still inside the window
    expect(client.state).toBe('pausing');
    expect(writesOf(mock)).toEqual([smBytes]); // no QP into the dead window
    await advance(1000); // t=1500: the gate opened at 1050, QP went out and was answered
    const paused = await pausing;
    expect(paused).toEqual({ pen: 'up' }); // legacy QP boot row: 1 = up
    expect(client.state).toBe('paused');
    expect(writesOf(mock)).toEqual([smBytes, 'QP\r']); // the second move was never fed

    const resumed = client.resume();
    await advance(100);
    const position = await resumed;
    expect(position).toBeNull(); // no QS on legacy — N3; nothing was written for it
    expect(client.state).toBe('running');
    const result = await advance(2100).then(() => run);
    expect(result.outcome).toBe('complete');
    const wire = writesOf(mock);
    expect(wire).toEqual([smBytes, 'QP\r', smBytes]);
    expect(wire.includes('QS\r')).toBe(false); // legacy resume never queries QS
    expect(s.completed).toEqual([0, 1]);
    expect(s.errors).toEqual([]);
    await mock.close();
  });

  it('eieiai: pause drains via QM and queries QP; resume does the QS round-trip with corpus position bytes', async () => {
    // qs-after-move.trace's QS row (`400,-766\r\nOK\r\n`) as the reported
    // position. Both moves are already sent when the pause lands, and the
    // drain proves them complete — so resume has nothing left to feed and
    // the run settles complete right after the QS round-trip (no re-proof:
    // nothing has happened since the drain proved the queue empty).
    const smBytes = 'SM,1000,400,-766\r';
    const script: ScriptStep[] = [
      { expect: smBytes, response: 'OK\r\n' },
      { expect: smBytes, response: 'OK\r\n' },
      { expect: 'QM\r', response: 'QM,1,1,1,1\r\nOK\r\n', delayMs: 400 }, // proof poll — the pause window
      { expect: 'QM\r', response: 'QM,0,0,0,0\r\nOK\r\n' }, // drained
      { expect: 'QP\r', response: traceResponse('eieiai', 'qp-pen-boot', 'QP\r') },
      { expect: 'QS\r', response: traceResponse('eieiai', 'qs-after-move', 'QS\r') },
    ];
    const { client, mock } = await makeClient('eieiai', script);
    const s = sink();
    const run = client.start([move(1000, 400, -766), move(1000, 400, -766)], s.callbacks);

    await advance(100); // t=100: both moves out (16 credits), proof poll pending until t=400
    expect(writesOf(mock)).toEqual([smBytes, smBytes, 'QM\r']);
    const pausing = client.pause();
    await advance(100);
    expect(client.state).toBe('pausing');
    await advance(1000); // the poll answers busy, the drain re-polls to idle, QP lands
    const paused = await pausing;
    expect(paused).toEqual({ pen: 'up' }); // eieiai QP boot: 1\r\nOK\r\n
    expect(client.state).toBe('paused');
    expect(writesOf(mock)).toEqual([smBytes, smBytes, 'QM\r', 'QM\r', 'QP\r']);

    const resumed = client.resume();
    await advance(500);
    const position = await resumed;
    expect(position).toEqual({ axis1: 400, axis2: -766 }); // qs-after-move row
    const result = await run;
    expect(result.outcome).toBe('complete'); // nothing left to feed — complete at resume
    expect(writesOf(mock)).toEqual([smBytes, smBytes, 'QM\r', 'QM\r', 'QP\r', 'QS\r']);
    expect(s.completed).toEqual([0, 1]);
    expect(s.errors).toEqual([]);
    expect(client.state).toBe('complete');
    await mock.close();
  });
});

describe('stop — abort, pen safety, per-dialect fallback (issue 018 C6/C7)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('legacy: stop during a pen action — the gate holds EM,0 out of the dead window, then pen up; never ES (N5/DEC2)', async () => {
    // Pen DOWN mid-stream (SP,1,300 — sp-pen.trace row 4, inverted polarity:
    // SP,1 = down on legacy). The stop lands inside the 300 ms settle window:
    // EM,0 (the N5 fallback row) cannot land until the window ends; then the
    // pen must come back up (SP,0 — sp-pen.trace row 3) before the run
    // settles. ES is unregistered on legacy — never sent (FI:3-18).
    const script: ScriptStep[] = [
      { expect: 'SP,1,300\r', response: 'OK\r\n' },
      { expect: 'EM,0\r', response: 'OK\r\n' }, // neg-N05-es-fallback.trace row 2
      { expect: 'SP,0\r', response: 'OK\r\n' }, // sp-pen.trace row 3: pen up
    ];
    const actions: EbbAction[] = [pen('down', 300), move(1000, 400, 0), move(1000, 400, 0)];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const s = sink();
    const run = client.start(actions, s.callbacks);

    await advance(100); // t=100: the pen action is ACK'd; its window runs to t=350
    expect(writesOf(mock)).toEqual(['SP,1,300\r']);
    const stopping = client.stop();
    await advance(200); // t=300: still inside the window
    expect(client.state).toBe('stopping');
    expect(writesOf(mock)).toEqual(['SP,1,300\r']); // EM,0 must not land in the dead window
    await advance(1000); // t=1300: gate opened at 350 -> EM,0 -> OK -> SP,0 -> OK
    await stopping;
    expect(client.state).toBe('stopped');
    const result = await run;
    expect(result.outcome).toBe('stopped');
    const wire = writesOf(mock);
    expect(wire).toEqual(['SP,1,300\r', 'EM,0\r', 'SP,0\r']);
    expect(wire.includes('ES\r')).toBe(false); // N5: legacy has no ES
    expect(wire.some((w) => w.startsWith('SM,'))).toBe(false); // the moves were never fed
    expect(s.errors).toEqual([]);
    await mock.close();
  });

  it('legacy: stop with the pen already up sends EM,0 only — no ES, no redundant pen command', async () => {
    // The pen-raise on stop is conditional on the client's tracked pen state
    // (boot: up, §2.2) — a redundant SP would open a pointless 500 ms dead
    // window for nothing.
    const smBytes = 'SM,1000,400,0\r';
    const script: ScriptStep[] = [
      { expect: smBytes, response: 'OK\r\n' },
      { expect: 'EM,0\r', response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const s = sink();
    const run = client.start([move(1000, 400, 0), move(1000, 400, 0)], s.callbacks);

    await advance(100); // t=100: the first move is out, window to t=1050
    expect(writesOf(mock)).toEqual([smBytes]);
    const stopping = client.stop();
    await advance(300); // t=400: still inside the move's window
    expect(client.state).toBe('stopping');
    expect(writesOf(mock)).toEqual([smBytes]);
    await advance(1000); // t=1400: gate opened at 1050 -> EM,0 -> OK
    await stopping;
    expect(client.state).toBe('stopped');
    const result = await run;
    expect(result.outcome).toBe('stopped');
    const wire = writesOf(mock);
    expect(wire).toEqual([smBytes, 'EM,0\r']);
    expect(wire.includes('ES\r')).toBe(false); // never ES on legacy (N5)
    expect(wire.some((w) => w.startsWith('SP'))).toBe(false); // pen already up — no SP
    expect(s.errors).toEqual([]);
    await mock.close();
  });

  it('ebb: stop mid-stream sends ES (acknowledged) then raises the pen (corpus rows, official polarity)', async () => {
    // Pen DOWN on ebb is SP,0 (official polarity — ebb/sp-pen.trace row 4).
    // Three actions fill the 3-in-flight cap and the completion-proof QM
    // poll goes out right behind them (the poll-after-all-sent rule the
    // C6 test pins); the stop call lands inside that poll's scripted
    // latency. ES goes out as the next command and its ACK is awaited
    // (§3.9 — immediate, queue-clearing; the es-idle.trace row); then the
    // pen comes up (SP,1 — sp-pen.trace row 3). Responses stay in write
    // order throughout (the delayed ES step keeps its ACK behind the poll's).
    const script: ScriptStep[] = [
      { expect: 'SP,0,300\r', response: 'OK\r\n' },
      { expect: 'SM,1000,250,-766\r', response: 'OK\r\n' },
      { expect: 'SM,1000,250,-767\r', response: 'OK\r\n' },
      { expect: 'QM\r', response: 'QM,1,1,1,1\n\r', delayMs: 400 }, // the stop window
      { expect: 'ES\r', response: traceResponse('ebb', 'es-idle', 'ES\r'), delayMs: 500 },
      { expect: 'SP,1\r', response: 'OK\r\n' },
    ];
    const actions: EbbAction[] = [pen('down', 300), move(1000, 250, -766), move(1000, 250, -767)];
    const { client, mock } = await makeClient('ebb3', script);
    const s = sink();
    const run = client.start(actions, s.callbacks);

    await advance(100); // t=100: pen + both moves + the proof poll out; the QM answer is due at t=400
    expect(writesOf(mock)).toEqual(['SP,0,300\r', 'SM,1000,250,-766\r', 'SM,1000,250,-767\r', 'QM\r']);
    expect(client.state).toBe('running');
    const stopping = client.stop();
    await advance(1200); // the late QM answer resolves the moot poll; ES + its ACK, then the pen-up ACK
    await stopping;
    expect(client.state).toBe('stopped');
    const result = await run;
    expect(result.outcome).toBe('stopped');
    expect(result.sent).toBe(3);
    expect(writesOf(mock)).toEqual([
      'SP,0,300\r',
      'SM,1000,250,-766\r',
      'SM,1000,250,-767\r',
      'QM\r',
      'ES\r',
      'SP,1\r',
    ]);
    expect(s.errors).toEqual([]);
    await mock.close();
  });

  it('eieiai: stop mid-stream sends ES (acknowledged) then raises the pen (corpus rows)', async () => {
    // Same shape as ebb with eieiai bytes: the moves are the qm-midmove
    // scenario rows; ES is the es-idle eieiai row (immediate,
    // queue-clearing, DEC2); SP,1 is the eieiai sp-pen row 3 (official
    // polarity up). The stop lands inside the proof poll's latency.
    const script: ScriptStep[] = [
      { expect: 'SP,0,300\r', response: 'OK\r\n' }, // eieiai sp-pen row 4: pen down
      { expect: 'SM,1000,400,-766\r', response: 'OK\r\n' }, // qm-midmove row 1
      { expect: 'SM,1000,300,0\r', response: 'OK\r\n' }, // qm-midmove row 2
      { expect: 'QM\r', response: 'QM,1,1,1,1\r\nOK\r\n', delayMs: 400 }, // the stop window
      { expect: 'ES\r', response: traceResponse('eieiai', 'es-idle', 'ES\r'), delayMs: 500 },
      { expect: 'SP,1\r', response: 'OK\r\n' }, // eieiai sp-pen row 3: pen up
    ];
    const actions: EbbAction[] = [pen('down', 300), move(1000, 400, -766), move(1000, 300, 0)];
    const { client, mock } = await makeClient('eieiai', script);
    const s = sink();
    const run = client.start(actions, s.callbacks);

    await advance(100);
    expect(writesOf(mock)).toEqual(['SP,0,300\r', 'SM,1000,400,-766\r', 'SM,1000,300,0\r', 'QM\r']);
    const stopping = client.stop();
    await advance(1200);
    await stopping;
    expect(client.state).toBe('stopped');
    const result = await run;
    expect(result.outcome).toBe('stopped');
    expect(writesOf(mock)).toEqual([
      'SP,0,300\r',
      'SM,1000,400,-766\r',
      'SM,1000,300,0\r',
      'QM\r',
      'ES\r',
      'SP,1\r',
    ]);
    expect(s.errors).toEqual([]);
    await mock.close();
  });
});

describe('safe stop on failure — disconnect, timeout, garbage (issue 018 C8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a mid-stream missing OK settles the run as an error and stops feeding (legacy silence)', async () => {
    // The device ACKs nothing (a silence row in the middle of a stream).
    // The per-command timeout fires, the run settles outcome 'error' with
    // the command named, and the second move is never written.
    const smBytes = 'SM,1000,400,0\r';
    const script: ScriptStep[] = [{ expect: smBytes }]; // silence — no OK is coming
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const s = sink();
    const run = client.start([move(1000, 400, 0), move(1000, 400, 0)], s.callbacks);

    await advance(100); // t=100: the first move is out, unanswered
    expect(writesOf(mock)).toEqual([smBytes]);
    await advance(2000); // the per-command timeout expires at t=2100
    const result = await run;
    expect(result.outcome).toBe('error');
    expect(result.error).toBeInstanceOf(EbbCommandError);
    expect(result.error!.kind).toBe('timeout');
    expect(result.error!.command).toBe('SM,1000,400,0');
    expect(result.error!.message).toContain('SM,1000,400,0');
    expect(client.state).toBe('error');
    expect(writesOf(mock)).toEqual([smBytes]); // feeding stopped — no second move
    expect(s.errors).toHaveLength(1);
    expect(s.errors[0]!.kind).toBe('timeout');
    await mock.close();
  });

  it('a garbage response settles the run as an error (eieiai)', async () => {
    // A response that is neither OK, an error line, nor a known data shape:
    // it completes by line-idle without the OK the dialect's SM reply
    // requires — protocol garbage. The client classifies it 'device-error'
    // with the verbatim lines carried, and the stream stops feeding.
    const script: ScriptStep[] = [{ expect: 'SM,1000,400,-766\r', response: 'Zorp\r\n' }];
    const { client, mock } = await makeClient('eieiai', script);
    const s = sink();
    const run = client.start([move(1000, 400, -766)], s.callbacks);

    await advance(100); // the garbage line completes the response by line-idle
    const result = await run;
    expect(result.outcome).toBe('error');
    expect(result.error).toBeInstanceOf(EbbCommandError);
    expect(result.error!.kind).toBe('device-error');
    expect(result.error!.lines).toEqual(['Zorp']);
    expect(client.state).toBe('error');
    expect(s.errors).toHaveLength(1);
    expect(writesOf(mock)).toEqual(['SM,1000,400,-766\r']); // nothing else was written
    await mock.close();
  });

  it('a disconnect mid-stream settles the run as an error with kind disconnected — no further writes', async () => {
    // The second move's write triggers the removal: the mock fires the
    // onDisconnect callback (registered by the client in its constructor)
    // and ends the byte stream. The client reports a consistent safe stop;
    // reconnection is the UI's business.
    const smBytes = 'SM,1000,400,0\r';
    const script: ScriptStep[] = [
      { expect: smBytes, response: 'OK\r\n' },
      { expect: smBytes, disconnect: true, delayMs: 0 },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const s = sink();
    const run = client.start([move(1000, 400, 0), move(1000, 400, 0)], s.callbacks);

    await advance(100); // the first move is out and ACK'd; the gate runs to t=1050
    expect(writesOf(mock)).toEqual([smBytes]);
    await advance(1000); // t=1100: the second write lands and the device goes away
    const result = await run;
    expect(result.outcome).toBe('error');
    expect(result.error).toBeInstanceOf(EbbCommandError);
    expect(result.error!.kind).toBe('disconnected');
    expect(client.state).toBe('error');
    expect(writesOf(mock)).toEqual([smBytes, smBytes]);
    expect(s.errors).toHaveLength(1);
    expect(s.errors[0]!.kind).toBe('disconnected');
    await mock.close();
  });
});
