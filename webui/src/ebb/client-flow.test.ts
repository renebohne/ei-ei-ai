/**
 * EBB client — issue 018, RED phase (test engineer).
 *
 * Part 2 of 3 (flow control): the per-profile pacing contract — §2.4 of
 * `protocol/ebb-commands.md`, `EBB_PROTOCOL.md` §9, and the limits 017
 * pinned. `./client.js` does not exist yet: every test below is red (module
 * missing) until the green phase implements it.
 *
 * **FIFO credits (ebb/eieiai, B3).** The client streams ahead but never
 * lets in-flight actions exceed `profile.limits.maxFifo` (ebb 3, eieiai 16
 * — §2.4/DEC7). Completion knowledge comes from `QM` polls (there is no
 * per-command completion signal on either dialect); the pinned reading of
 * the QM fields is the conservative one:
 * - `QM,0,0,0,0` → everything written is complete (device idle);
 * - `QM,1,…,0` (executing, FIFO empty) → exactly one action still in flight;
 * - `QM,1,…,1` (FIFO non-empty) → nothing is PROVEN complete — no credits
 *   are released for a busy-with-queue answer.
 * The client must use every proven-free credit ("stream ahead", §2.4): with
 * maxFifo 3, one `QM,1,1,1,0` answer after three in flight frees two
 * credits and TWO more moves go out. It polls when blocked, never while it
 * still has credits, and never a second poll while one is unanswered.
 * Completion callbacks fire in action order as polls prove batches done.
 * A run settles 'complete' only once every action is PROVEN complete
 * (legacy: its window elapsed; fifo: a QM reports idle) — never on the last
 * ACK alone.
 *
 * **Legacy one-move pacing (B4/B5).** EBB_PROTOCOL.md §9: `OK` is the only
 * status signal; `SM` blocks on the previous move BEFORE ACKing, so the ACK
 * precedes the new motion — a strict send→wait-OK loop is the only safe
 * strategy, and the NEXT write must additionally wait out the window the
 * ACK just opened (the move's duration — or the SP/TP settle, or the
 * zero-step SM delay) plus a margin, because serial is unserviced inside
 * those windows and the 64-byte RX buffer overflows silently.
 * Pinned timing model (every boundary below is driven to the millisecond):
 * - The window is armed at the ACK, never at the write (the slow-ACK test).
 * - Window for a move = max(commanded duration, stretched duration): §9's
 *   speed clamp silently stretches an over-speed move to
 *   max(|axis|)·1000 / 2000 steps/s — the over-speed test paces a 100 ms
 *   command as 2000 ms (the sm-overspeed-stretch.trace row).
 * - Window for `{kind:'pen'}` = settleMs, or the §3.3 default 500 ms
 *   (`legacyPenSettleDefaultMs`) when no settle was sent — the same rule
 *   covers a low-level `TP` (§3.4 mirrors §3.3).
 * - Window for `{kind:'delay'}` = durationMs (`SM,d,0,0` — the delay
 *   primitive, sm-delay-deadwindow.trace).
 * - Margin = `legacyMarginMs` (50 ms, inside the dispatch's 50–100 ms
 *   guidance): it covers device-side parser latency (loop-poll stepping,
 *   EP§9) with a wide margin over the ms-scale loop pass, while staying
 *   small against the 500 ms default dead window.
 * - The gate binds EVERY write — stream actions and low-level sends alike
 *   (the TP→QP test): the stop path's safety depends on that (018 C7).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockTransport } from '../transport/mock.js';
import type { ScriptStep } from '../transport/mock.js';
import { ResponseFramer } from '../transport/framing.js';
import type { FramingProfile } from '../transport/framing.js';
import { PROFILES } from '../profiles/profiles.js';
import type { DeviceProfile, ProfileId } from '../profiles/profiles.js';
import { EbbClient, EBB_CLIENT_TIMING } from './client.js';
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
const delayAction = (durationMs: number): EbbAction => ({ kind: 'delay', durationMs });

interface Sink {
  callbacks: RunCallbacks;
  completed: number[];
  progress: { sent: number; completed: number; total: number }[];
  errors: unknown[];
}
const sink = (): Sink => {
  const completed: number[] = [];
  const progress: Sink['progress'] = [];
  const errors: unknown[] = [];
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

/** Start a run and record when it settles (the detect.test.ts pattern). */
const startRun = (
  client: EbbClient,
  actions: readonly EbbAction[],
  callbacks?: RunCallbacks,
): { run: Promise<RunResult>; settled: () => RunResult | undefined } => {
  let result: RunResult | undefined;
  const run = client.start(actions, callbacks).then((value) => {
    result = value;
    return value;
  });
  return { run, settled: () => result };
};

describe('FIFO-credit flow control (§2.4; issue 018 B3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ebb: never a 4th motion command in flight; QM depth changes release credits; free credits are used to refill', async () => {
    // Five moves against the 3-in-flight cap (§2.1/§2.4: 1 executing + 1 in
    // the 1-deep FIFO + 1 in the USB command processor; a 4th blocks USB).
    // The script's step order IS the assertion: after three SMs the next
    // write must be a QM poll, and the mock's byte-exact `expect` rejects
    // any premature SM,4.
    const smBytes = (i: number): string => `SM,1000,250,${-766 - i}\r`;
    const smStep = (i: number): ScriptStep => ({ expect: smBytes(i), response: 'OK\r\n' });
    const actions: EbbAction[] = [0, 1, 2, 3, 4].map((i) => move(1000, 250, -766 - i));
    const script: ScriptStep[] = [
      smStep(0),
      smStep(1),
      smStep(2), // three in flight — the cap is full
      { expect: 'QM\r', response: 'QM,1,1,1,1\n\r', delayMs: 400 }, // busy + queue: nothing proven complete
      { expect: 'QM\r', response: 'QM,1,1,1,0\n\r' }, // executing only -> two credits free
      smStep(3),
      smStep(4), // refill to three in flight
      { expect: 'QM\r', response: 'QM,0,0,0,0\n\r' }, // idle -> everything proven complete
    ];
    const { client, mock } = await makeClient('ebb3', script);
    const s = sink();
    const { run, settled } = startRun(client, actions, s.callbacks);

    await advance(50); // t=50: three moves + the first poll out; the QM answer is due at t=400
    expect(writesOf(mock)).toEqual([smBytes(0), smBytes(1), smBytes(2), 'QM\r']);
    expect(client.state).toBe('running');

    await advance(2000); // the poll loop, the refill, and the idle proof all land
    const result = await run;
    expect(result.outcome).toBe('complete');
    expect(result.sent).toBe(5);
    expect(writesOf(mock)).toEqual([
      smBytes(0),
      smBytes(1),
      smBytes(2),
      'QM\r',
      'QM\r',
      smBytes(3),
      smBytes(4),
      'QM\r',
    ]);
    // Completions are proven in action order: 0,1 when the queue drained,
    // 2,3,4 at the final idle poll.
    expect(s.completed).toEqual([0, 1, 2, 3, 4]);
    expect(s.progress.at(-1)).toEqual({ sent: 5, completed: 5, total: 5 });
    expect(s.errors).toEqual([]);
    expect(settled()).toBeDefined();
    expect(client.state).toBe('complete');
    await mock.close();
  });

  it('eieiai: the 16-action FIFO is respected — no 17th action before QM proves completions (DEC7)', async () => {
    // Eighteen moves against the 16-action FIFO (DEC7, §2.4: hosts respect
    // credits; QM reports live state, DEC1 framing). Same credit arithmetic
    // as ebb — only the cap differs.
    const row = traceSteps('eieiai', 'qm-midmove')[0]!.expect; // the corpus move row `SM,1000,400,-766\r`
    const actions: EbbAction[] = Array.from({ length: 18 }, () => move(1000, 400, -766));
    const script: ScriptStep[] = [
      ...Array.from({ length: 16 }, (): ScriptStep => ({ expect: row, response: 'OK\r\n' })),
      { expect: 'QM\r', response: 'QM,1,1,1,1\r\nOK\r\n', delayMs: 400 }, // busy: no credits released
      { expect: 'QM\r', response: 'QM,1,1,1,0\r\nOK\r\n' }, // one in flight -> 15 credits
      { expect: row, response: 'OK\r\n' },
      { expect: row, response: 'OK\r\n' }, // the two remaining moves
      { expect: 'QM\r', response: 'QM,0,0,0,0\r\nOK\r\n' }, // idle proof
    ];
    const { client, mock } = await makeClient('eieiai', script);
    const s = sink();
    const { run } = startRun(client, actions, s.callbacks);

    await advance(50); // t=50: sixteen moves + the first poll; the answer is due at t=400
    const wire = writesOf(mock);
    expect(wire).toHaveLength(17);
    expect(wire.slice(0, 16)).toEqual(Array.from({ length: 16 }, () => row));
    expect(wire[16]).toBe('QM\r'); // blocked -> polling, not a 17th motion command

    await advance(4000);
    const result = await run;
    expect(result.outcome).toBe('complete');
    expect(writesOf(mock)).toEqual([
      ...Array.from({ length: 16 }, () => row),
      'QM\r',
      'QM\r',
      row,
      row,
      'QM\r',
    ]);
    expect(s.completed).toEqual(Array.from({ length: 18 }, (_, i) => i));
    expect(s.progress.at(-1)).toEqual({ sent: 18, completed: 18, total: 18 });
    expect(s.errors).toEqual([]);
    await mock.close();
  });
});

describe('legacy one-move pacing — ACK + window + margin (EBB_PROTOCOL.md §9; issue 018 B4)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('paces the second move at ACK + duration + margin — never earlier, and the run completes only when the last window ends', async () => {
    // legacy/sm-move.trace row 2: `SM,1000,400,0\r` -> `OK\r\n`, ACK precedes
    // the motion. The window is 1000 + 50 (legacyMarginMs); the run settles
    // when the SECOND move's window ends — motion is still running after the
    // last ACK, and 'complete' must not precede physical completion.
    const smBytes = 'SM,1000,400,0\r';
    const script: ScriptStep[] = [
      { expect: smBytes, response: 'OK\r\n' },
      { expect: smBytes, response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const s = sink();
    const { run, settled } = startRun(client, [move(1000, 400, 0), move(1000, 400, 0)], s.callbacks);

    await advance(1049); // t≈1049 — the whole first window has nearly elapsed
    expect(writesOf(mock)).toEqual([smBytes]); // no second move into the unserviced window
    await advance(3); // t≈1050 = ACK(0) + 1000 + 50 (slack: fake-clock flush drift)
    expect(writesOf(mock)).toEqual([smBytes, smBytes]);
    await advance(1045); // t≈2095-2098: still inside the last window — completion is not legal yet
    expect(settled()).toBeUndefined(); // the run may settle only at ACK(≈1050) + 1000 + 50
    await advance(10); // the last window is out
    const result = await run;
    expect(result.outcome).toBe('complete');
    expect(result.sent).toBe(2);
    expect(s.completed).toEqual([0, 1]); // each window's end proves its action
    expect(s.progress.at(-1)).toEqual({ sent: 2, completed: 2, total: 2 });
    expect(s.errors).toEqual([]);
    expect(client.state).toBe('complete');
    await mock.close();
  });

  it('paces from the ACK, never the write — a scripted slow ACK never causes overrun', async () => {
    // A device that takes 800 ms to ACK (the pre-ACK block can bite; EP§9)
    // must push the whole window out with it. A pacer anchored on the write
    // would fire at t=1050 — inside the still-running move — and is caught
    // by the t=1849 assertion below.
    const smBytes = 'SM,1000,400,0\r';
    const script: ScriptStep[] = [
      { expect: smBytes, response: 'OK\r\n', delayMs: 800 },
      { expect: smBytes, response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const { run } = startRun(client, [move(1000, 400, 0), move(1000, 400, 0)]);

    await advance(799); // t=799: the ACK has not even arrived
    expect(writesOf(mock)).toEqual([smBytes]);
    await advance(1); // t=800: the ACK lands
    expect(writesOf(mock)).toEqual([smBytes]);
    await advance(1049); // t=1849 — a write-anchored pacer would have fired at 1050
    expect(writesOf(mock)).toEqual([smBytes]);
    await advance(3); // t≈1850 = ACK(800) + 1000 + 50
    expect(writesOf(mock)).toEqual([smBytes, smBytes]);
    const result = await advance(1100).then(() => run);
    expect(result.outcome).toBe('complete');
    await mock.close();
  });

  it('the SP settle window is never written into: next write at ACK + settle + margin (corpus SP row)', async () => {
    // legacy/sp-pen.trace row 4: `SP,1,300\r` -> `OK\r\n`, then the 300 ms
    // post-ACK delay with serial unserviced (§3.3) — never write into it
    // (§2.3 rule 5). Pen DOWN on legacy is SP,1 (inverted polarity).
    const script: ScriptStep[] = [
      { expect: 'SP,1,300\r', response: 'OK\r\n' },
      { expect: 'SM,1000,400,0\r', response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const { run } = startRun(client, [pen('down', 300), move(1000, 400, 0)]);

    await advance(349); // t=349: still inside the 300 ms dead window
    expect(writesOf(mock)).toEqual(['SP,1,300\r']);
    await advance(3); // t≈350 = ACK(0) + 300 + 50
    expect(writesOf(mock)).toEqual(['SP,1,300\r', 'SM,1000,400,0\r']);
    const result = await advance(1100).then(() => run);
    expect(result.outcome).toBe('complete');
    await mock.close();
  });

  it('a bare SP opens the 500 ms default dead window (§3.3) — pinned by legacyPenSettleDefaultMs', async () => {
    // §3.3 legacy: "delay omitted -> 500 ms default", unconditional
    // post-ACK delay(arg) with serial unserviced. The client sends the bare
    // `SP,1` when no settle was given and paces the §3.3 default.
    const script: ScriptStep[] = [
      { expect: 'SP,1\r', response: 'OK\r\n' },
      { expect: 'SM,1000,400,0\r', response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const { run } = startRun(client, [pen('down'), move(1000, 400, 0)]);

    expect(EBB_CLIENT_TIMING.legacyPenSettleDefaultMs).toBe(500);
    await advance(549); // t=549: the default window + margin has one ms to go
    expect(writesOf(mock)).toEqual(['SP,1\r']);
    await advance(3); // t≈550 = ACK(0) + 500 + 50
    expect(writesOf(mock)).toEqual(['SP,1\r', 'SM,1000,400,0\r']);
    const result = await advance(1100).then(() => run);
    expect(result.outcome).toBe('complete');
    await mock.close();
  });

  it('a zero-step SM delay action paces identically (the delay primitive, corpus row)', async () => {
    // legacy/sm-delay-deadwindow.trace: `SM,500,0,0\r` -> `OK\r\n`, then
    // `delay(500)` with serial unserviced — a dead window like any other
    // (§3.6). {kind:'delay'} maps onto the zero-step SM on every profile.
    const script: ScriptStep[] = [
      { expect: 'SM,500,0,0\r', response: 'OK\r\n' },
      { expect: 'SM,1000,400,0\r', response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const { run } = startRun(client, [delayAction(500), move(1000, 400, 0)]);

    await advance(549);
    expect(writesOf(mock)).toEqual(['SM,500,0,0\r']);
    await advance(3); // t≈550 = ACK(0) + 500 + 50
    expect(writesOf(mock)).toEqual(['SM,500,0,0\r', 'SM,1000,400,0\r']);
    const result = await advance(1100).then(() => run);
    expect(result.outcome).toBe('complete');
    await mock.close();
  });

  it('an over-speed move is paced by its STRETCHED duration (§9 silent clamp; corpus row)', async () => {
    // legacy/sm-overspeed-stretch.trace: `SM,100,0,4000\r` — commanded
    // 40,000 steps/s, clamped to the 2000 steps/s ceiling: motion lasts
    // ~2000 ms, not 100 ms, with no notice on the wire (§3.6/§9). The client
    // paces by effective duration = max(100, 4000·1000/2000 = 2000) — the
    // issue's over-speed mock: the client still paces correctly even though
    // the planner (020) should never emit such a move.
    const script: ScriptStep[] = [
      { expect: 'SM,100,0,4000\r', response: 'OK\r\n' },
      { expect: 'SM,1000,400,0\r', response: 'OK\r\n' },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const { run } = startRun(client, [move(100, 0, 4000), move(1000, 400, 0)]);

    await advance(2049); // t=2049: the commanded duration elapsed long ago — the move has not
    expect(writesOf(mock)).toEqual(['SM,100,0,4000\r']);
    await advance(3); // t≈2050 = ACK(0) + stretched 2000 + 50
    expect(writesOf(mock)).toEqual(['SM,100,0,4000\r', 'SM,1000,400,0\r']);
    const result = await advance(1100).then(() => run);
    expect(result.outcome).toBe('complete');
    await mock.close();
  });

  it('the writer gate binds low-level sends too: after a bare TP the next write waits out the default window (corpus TP/QP rows)', async () => {
    // legacy/tp-toggle.trace rows 1 and 2: `TP\r` -> `OK\r\n`, then the 500 ms
    // post-ACK delay; the first TP toggles the boot-up pen DOWN, so the QP
    // after it answers `0\r\nOK\r\n`. §3.4 mirrors §3.3's default — the
    // writer must recognize TP as a window-opening command even though the
    // client's own flows prefer SP (DEC4).
    const script: ScriptStep[] = [
      { expect: 'TP\r', response: 'OK\r\n' },
      { expect: 'QP\r', response: traceResponse('legacy', 'tp-toggle', 'QP\r') },
    ];
    const { client, mock } = await makeClient('eggduino-legacy', script);
    const tp = client.send('TP');
    await advance(1); // the ACK lands at t≈0 and arms the default window
    await tp;
    const qp = client.send('QP'); // gated — QP must not land inside the window
    await advance(548); // ≈549: the 500 ms default window + margin is still armed
    expect(writesOf(mock)).toEqual(['TP\r']);
    await advance(3); // ≈550 = ACK(0) + 500 + 50
    expect(writesOf(mock)).toEqual(['TP\r', 'QP\r']);
    const response = await advance(3).then(() => qp); // the write happened; its response follows
    expect(response.lines).toEqual(['0', 'OK']); // tp-toggle.trace QP row: toggled down
    await mock.close();
  });
});
