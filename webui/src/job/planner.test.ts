/**
 * Job engine — issue 020, RED phase (test engineer). Part 2 of 4.
 *
 * The planner (`src/job/planner.ts`, PROJECT_PLAN.md §6.5 step 7 / §6.9):
 * imported polylines in object mm → an ordered, deterministic `EbbAction[]`
 * the 018 client streams verbatim. `./planner.js` does not exist yet —
 * every test below is red until the green phase implements it. This file
 * IS the contract.
 *
 * ## The planning algorithm (the pins)
 *
 * 1. START POSITION: the plan assumes the machine sits at step (0,0).
 *    Legacy has no position query (N3) and no homing (EP§8); 022's wizard
 *    owns the physical start placement. Every plan is therefore a pure
 *    function of its input — that is what makes golden snapshots possible.
 * 2. PER STROKE, in input order (never reordered — order optimization is
 *    026's explicit later stage):
 *      [travel to the stroke start (pen up)] · pen down · chunks… · pen up
 *    - The first stroke's travel runs from (0,0); a stroke starting at the
 *      origin needs no travel (a zero-delta move is no move).
 *    - Consecutive strokes get the full pen-up / pen-down pair even when
 *      they share an endpoint — strokes are never silently joined.
 *    - Segments are NEVER merged, not even collinear ones: v1 keeps the
 *      author's vertices verbatim (merging is 026's optimization).
 *    - The plan ends pen-up (safety invariant: never finish a plot with
 *      the pen down).
 * 3. TRAVEL: one straight line from the previous position to the next
 *    stroke's start at `travelFeedRateMmPerSec`, chunked by the same rules
 *    as drawing moves.
 * 4. CHUNKING (one `SM` per chunk): a segment's step deltas come from the
 *    mapped endpoints. Split rule: N = ceil(max(|axis1Δ|,|axis2Δ|) /
 *    deviceProfile.limits.maxStepsPerMove); per-chunk deltas by trunc-
 *    interpolation so they sum EXACTLY to the segment delta — continuous
 *    endpoints, the host-side answer to legacy's 16-bit atoi bound
 *    (EP§9, "keep |steps| ≤ 32767 per axis per command").
 * 5. DURATION: durationMs = max(1, ceil(chunkLenMm / feed × 1000),
 *    ceil(maxAxisSteps × 1000 / deviceProfile.limits.maxStepRate)) with
 *    chunkLenMm = segmentLenMm / N. The §9 speed clamp is planned in —
 *    "an over-speed move silently takes LONGER than its commanded
 *    duration" on the firmware, so the planner never commands over-speed:
 *    the duration is stretched, the steps never are. The cap applies to
 *    pen-up travels too (the machine limit is pen-state-blind).
 * 6. PEN SETTLE: explicit settleMs on BOTH directions (default 500 —
 *    §3.3 legacy default / EBB_CLIENT_TIMING.legacyPenSettleDefaultMs), so
 *    ebb (0 ms internal default) and eieiai (no settle action when
 *    omitted) behave identically to legacy's 500 ms.
 * 7. ZERO-DELTA chunks (both axes round to the same step) emit no move —
 *    sub-step motion is unobservable.
 * 8. Out-of-span strokes are still planned in full (model.ts flags them;
 *    the planner never silently drops or clips — gating is the caller's).
 * 9. DETERMINISM: identical jobs → byte-identical plans (snapshot below
 *    and in golden.test.ts).
 *
 * ## Options validation
 *
 * feedRateMmPerSec / travelFeedRateMmPerSec: positive finite (readable
 * error naming the field). penSettleMs: integer ≥ 1 — eieiai rejects a
 * settle of 0 at the wire (§3.3 DEC20), so the planner never emits one.
 */

import { describe, it, expect } from 'vitest';
import { PLANNER_DEFAULTS, planJob } from './planner.js';
import type { PlotJob } from './planner.js';
import { mapPolylines } from './model.js';
import type { ObjectProfile } from './model.js';
import { PROFILES } from '../profiles/profiles.js';
import type { SvgPolyline } from '../svg/import.js';
import type { EbbAction } from '../ebb/client.js';

// --- helpers -------------------------------------------------------------------

/** Base profile: rotation 32 steps/mm, axial 100 steps/mm, span 100 mm. */
const objectProfile = (overrides: Partial<ObjectProfile> = {}): ObjectProfile => ({
  name: 'Planner test egg',
  circumferenceMm: 100,
  stepsPerRev: 3200,
  axialStepsPerMm: 100,
  axialSpanMm: 100,
  penUpClearanceMm: 2,
  penDownClearanceMm: 0,
  seamMm: 0,
  ...overrides,
});

const pl = (coords: ReadonlyArray<readonly [number, number]>): SvgPolyline => ({
  points: coords.map(([x, y]) => ({ x, y })),
  strokeColor: 'black',
  strokeWidth: 1,
  fill: null,
});

const job = (
  polylines: readonly SvgPolyline[],
  options: PlotJob['options'],
  object: ObjectProfile = objectProfile(),
): PlotJob => ({ polylines, objectProfile: object, deviceProfile: PROFILES['eggduino-legacy'], options });

const move = (durationMs: number, axis1: number, axis2: number): EbbAction => ({
  kind: 'move',
  durationMs,
  axis1,
  axis2,
});
const penDown = (settleMs = 500): EbbAction => ({ kind: 'pen', state: 'down', settleMs });
const penUp = (settleMs = 500): EbbAction => ({ kind: 'pen', state: 'up', settleMs });

// --- pinned constants ----------------------------------------------------------

describe('PLANNER_DEFAULTS — the pinned constants', () => {
  it('feed 25 mm/s, travel 50 mm/s, pen settle 500 ms', () => {
    expect(PLANNER_DEFAULTS).toEqual({
      // 25 mm/s keeps the seed profile (axial 80 steps/mm) exactly at the
      // legacy 2000 steps/s cap — no silent stretching by default.
      feedRateMmPerSec: 25,
      travelFeedRateMmPerSec: 50,
      // §3.3 legacy default; EBB_CLIENT_TIMING.legacyPenSettleDefaultMs.
      penSettleMs: 500,
    });
  });
});

// --- stroke planning -----------------------------------------------------------

describe('stroke planning — pen transitions, moves, travels', () => {
  it('a stroke at the origin: [pen down, move…, pen up] — no travel when the delta from (0,0) is zero', () => {
    // (0,0)→(25,0): 25 mm at 25 mm/s = 1000 ms; axis2 800 steps → 800 steps/s,
    // under the 2000 cap. The plan starts pen-down and ends pen-up.
    const plan = planJob(job([pl([[0, 0], [25, 0]])], undefined));
    expect(plan.actions).toEqual([penDown(), move(1000, 0, 800), penUp()]);
  });

  it('consecutive strokes: pen up, travel at the travel feed, pen down — travel measured stroke-end to next start', () => {
    // S1 (0,0)→(20,0): move 800 ms (axis2 640 steps → 800 steps/s ✓).
    // Travel (20,0)→(20,20): delta (2000,0); 20 mm at 50 mm/s = 400 ms
    // ideal, but 2000 steps ≥ 2000 steps/s needs 1000 ms — TRAVELS STRETCH
    // TOO (the machine cap is pen-state-blind).
    // S2 (20,20)→(20,40): 800 ms ideal, stretched to 1000 ms by its own
    // 2000 steps.
    const plan = planJob(
      job([pl([[0, 0], [20, 0]]), pl([[20, 20], [20, 40]])], undefined),
    );
    expect(plan.actions).toEqual([
      penDown(),
      move(800, 0, 640),
      penUp(),
      move(1000, 2000, 0), // the travel — stretched
      penDown(),
      move(1000, 2000, 0), // the stroke — stretched
      penUp(),
    ]);
  });

  it('strokes sharing an endpoint still get the full pen-up / pen-down pair', () => {
    // S1 ends where S2 starts: no travel (zero delta), but never a silent
    // join — the boundary is the author's, not the planner's.
    const plan = planJob(
      job([pl([[0, 0], [10, 0]]), pl([[10, 0], [10, 10]])], undefined),
    );
    expect(plan.actions).toEqual([
      penDown(),
      move(400, 0, 320),
      penUp(),
      penDown(),
      // 10 mm at 25 mm/s wants 400 ms, but 1000 axial steps at ≤ 2000
      // steps/s needs 500 ms — even this small stroke is stretched.
      move(500, 1000, 0),
      penUp(),
    ]);
  });

  it('strokes stay in document order — no travel-distance optimization here (that is 026)', () => {
    // S3's start is NEARER to S1's end than S2's, but S2 comes second in
    // the document, so S2 is travelled to second. Pin the exact sequence.
    const plan = planJob(
      job(
        [
          pl([[0, 0], [10, 0]]), // ends at steps (0, 320)
          pl([[90, 0], [90, 10]]), // far: travel from (0,320) → (1000,2880)
          pl([[15, 0], [15, 5]]), // near: would be closer, but third
        ],
        undefined,
      ),
    );
    expect(plan.actions).toEqual([
      penDown(),
      move(400, 0, 320),
      penUp(),
      // travel 1: mm (10,0)→(90,0) — to S2's START; len 80 mm at 50 mm/s
      // = 1600 ms; max steps 2560 → 1280 ms, no stretch.
      move(1600, 0, 2560),
      penDown(),
      // (90,0)→(90,10): 400 ms ideal, 1000 axial steps → stretched to 500.
      move(500, 1000, 0),
      penUp(),
      // travel 2: mm (90,10)→(15,0); len √(75²+10²)=75.664 mm → 1513.27 →
      // ceil 1514 ms; max steps 2400 → 1200 ms, no stretch.
      move(1514, -1000, -2400),
      penDown(),
      // (15,0)→(15,5): 200 ms ideal, 500 steps → stretched to 250 ms.
      move(250, 500, 0),
      penUp(),
    ]);
  });

  it('segments are never merged, not even collinear ones', () => {
    // Three collinear points = two segments = two moves. Merging would
    // change the golden stream; it belongs to 026, not here.
    const plan = planJob(job([pl([[0, 0], [10, 0], [20, 0]])], undefined));
    expect(plan.actions).toEqual([
      penDown(),
      move(400, 0, 320),
      move(400, 0, 320),
      penUp(),
    ]);
  });

  it('penSettleMs overrides the settle on every pen action', () => {
    const plan = planJob(job([pl([[0, 0], [25, 0]])], { penSettleMs: 300 }));
    expect(plan.actions).toEqual([penDown(300), move(1000, 0, 800), penUp(300)]);
  });
});

// --- feed rates ----------------------------------------------------------------

describe('feed rates', () => {
  it('feedRateMmPerSec sets the drawing feed: duration = ceil(len / feed × 1000)', () => {
    // 25 mm at 50 mm/s = 500 ms; 800 steps / 0.5 s = 1600 steps/s ✓.
    const plan = planJob(job([pl([[0, 0], [25, 0]])], { feedRateMmPerSec: 50 }));
    expect(plan.actions).toEqual([penDown(), move(500, 0, 800), penUp()]);
  });

  it('travelFeedRateMmPerSec sets the travel feed independently', () => {
    // Travel (5,0)→(15,0) is 10 mm of pure rotation (320 steps):
    //   default 50 mm/s → 200 ms (1600 steps/s, no stretch);
    //   option  25 mm/s → 400 ms.
    const base = [pl([[0, 0], [5, 0]]), pl([[15, 0], [20, 0]])];
    const fast = planJob(job(base, undefined));
    expect(fast.actions).toEqual([
      penDown(),
      move(200, 0, 160),
      penUp(),
      move(200, 0, 320),
      penDown(),
      move(200, 0, 160),
      penUp(),
    ]);
    const slow = planJob(job(base, { travelFeedRateMmPerSec: 25 }));
    expect(slow.actions).toEqual([
      penDown(),
      move(200, 0, 160),
      penUp(),
      move(400, 0, 320), // only the travel changed
      penDown(),
      move(200, 0, 160),
      penUp(),
    ]);
  });
});

// --- legacy limit enforcement (EBB_PROTOCOL.md §9) ------------------------------

describe('legacy limits — ±32767 per axis, 2000 steps/s', () => {
  // The axial-heavy profile: 400 steps/mm (a real T8-leadscrew build),
  // span widened so the strokes below stay in-span.
  const heavy = (): ObjectProfile =>
    objectProfile({ axialStepsPerMm: 400, axialSpanMm: 200 });

  it('a stroke needing > 32767 steps splits into continuous chunks (deltas sum exactly)', () => {
    // (0,0)→(0,100): 40000 steps → N = ceil(40000/32767) = 2 → chunks of
    // 20000 steps. Each: 50 mm at 25 mm/s = 2000 ms ideal, but 20000 steps
    // at ≤ 2000 steps/s needs 10000 ms — the §9 clamp planned in.
    const plan = planJob(job([pl([[0, 0], [0, 100]])], undefined, heavy()));
    expect(plan.actions).toEqual([
      penDown(),
      move(10000, 20000, 0),
      move(10000, 20000, 0),
      penUp(),
    ]);
    // Continuous endpoints: the chunks reconstruct the segment exactly.
    const moves = plan.actions.filter((a): a is Extract<EbbAction, { kind: 'move' }> => a.kind === 'move');
    expect(moves.reduce((sum, m) => sum + m.axis1, 0)).toBe(40000);
    expect(moves.reduce((sum, m) => sum + m.axis2, 0)).toBe(0);
  });

  it('a two-axis split sizes N by the binding axis and splits BOTH axes proportionally', () => {
    // (0,0)→(75,100) on a 400/400 steps-per-mm profile: deltas (40000,
    // 30000) → N = 2 → per-chunk (20000, 15000). Each chunk: 62.5 mm →
    // 2500 ms ideal, stretched to 10000 ms by its 20000 steps.
    const diag = objectProfile({ axialStepsPerMm: 400, stepsPerRev: 40000, axialSpanMm: 200 });
    const plan = planJob(job([pl([[0, 0], [75, 100]])], undefined, diag));
    expect(plan.actions).toEqual([
      penDown(),
      move(10000, 20000, 15000),
      move(10000, 20000, 15000),
      penUp(),
    ]);
  });

  it('exactly at ±32767 there is no split (the bound is inclusive)', () => {
    // 81.9175 mm × 400 = 32767 steps — one move, stretched to ceil(32767/2)
    // = 16384 ms (its own §9 duration, len/feed is only 3277 ms).
    const plan = planJob(job([pl([[0, 0], [0, 81.9175]])], undefined, heavy()));
    expect(plan.actions).toEqual([penDown(), move(16384, 32767, 0), penUp()]);
  });

  it('one step past the bound splits into two (32768 → 16384 + 16384)', () => {
    const plan = planJob(job([pl([[0, 0], [0, 81.92]])], undefined, heavy()));
    expect(plan.actions).toEqual([
      penDown(),
      move(8192, 16384, 0),
      move(8192, 16384, 0),
      penUp(),
    ]);
  });

  it('uneven splits stay continuous: 32769 → 16384 + 16385, each at its own stretched duration', () => {
    // The trunc interpolation keeps the chunks summing exactly; each
    // chunk's duration uses ITS OWN step count (16385 steps → ceil(8192.5)
    // = 8193 ms) — deterministic to the millisecond.
    const plan = planJob(job([pl([[0, 0], [0, 81.9225]])], undefined, heavy()));
    expect(plan.actions).toEqual([
      penDown(),
      move(8192, 16384, 0),
      move(8193, 16385, 0),
      penUp(),
    ]);
  });

  it('a very long stroke splits into three (70000 steps → 23333 + 23333 + 23334)', () => {
    const plan = planJob(job([pl([[0, 0], [0, 175]])], undefined, heavy()));
    expect(plan.actions).toEqual([
      penDown(),
      move(11667, 23333, 0),
      move(11667, 23333, 0),
      move(11667, 23334, 0),
      penUp(),
    ]);
  });

  it('an over-rate feed stretches the DURATION, never the steps (EP§9: over-speed takes longer)', () => {
    // (0,0)→(0,10) at 400 steps/mm = 4000 steps. 10 mm at 25 mm/s wants
    // 400 ms → 10000 steps/s — double the legacy cap. The planner commands
    // 2000 ms (exactly 2000 steps/s) and the same 4000 steps.
    const plan = planJob(job([pl([[0, 0], [0, 10]])], undefined, heavy()));
    expect(plan.actions).toEqual([penDown(), move(2000, 4000, 0), penUp()]);
  });

  it('limits are read from the device profile: the same stroke neither splits nor stretches on ebb3', () => {
    // ebb3: maxStepsPerMove 16777215, maxStepRate 25000 (§3.6). 40000 steps
    // in one move; 100 mm at 25 mm/s = 4000 ms; 40000 steps / 4 s =
    // 10000 steps/s, under the 25000 cap → no stretch.
    const ebbJob: PlotJob = {
      polylines: [pl([[0, 0], [0, 100]])],
      objectProfile: heavy(),
      deviceProfile: PROFILES['ebb3'],
      options: undefined,
    };
    const plan = planJob(ebbJob);
    expect(plan.actions).toEqual([penDown(), move(4000, 40000, 0), penUp()]);
  });
});

// --- determinism, degenerate inputs, flags --------------------------------------

describe('determinism and degenerate inputs', () => {
  it('identical jobs plan byte-identically', () => {
    const polylines = [
      pl([[0, 0], [20, 0]]),
      pl([[20, 20], [20, 40]]),
      pl([[90, 0], [90, 10]]),
    ];
    const a = planJob(job(polylines, undefined));
    const b = planJob(job(polylines, undefined));
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('empty input plans to an empty plan', () => {
    const plan = planJob(job([], undefined));
    expect(plan).toEqual({ actions: [], mapping: { strokes: [], outOfSpanCount: 0 } });
  });

  it('a stroke whose points collapse to the same step draws nothing (sub-step motion is unobservable)', () => {
    // 0.01 mm at 32 steps/mm rounds to 0 steps on both ends.
    const plan = planJob(job([pl([[0, 0], [0.01, 0]])], undefined));
    expect(plan.actions).toEqual([penDown(), penUp()]);
  });

  it('out-of-span strokes are still planned in full — the flag is data, never a silent clip', () => {
    // Span 45, axial 80: y 40→50 is flagged by the mapping, but the pen
    // still travels there and draws — gating the plot on the flag is the
    // caller's job (021 preview / 023 plot gate).
    const out = objectProfile({ axialSpanMm: 45, axialStepsPerMm: 80 });
    const plan = planJob(job([pl([[0, 40], [0, 50]])], undefined, out));
    expect(plan.mapping.outOfSpanCount).toBe(1);
    expect(plan.mapping.strokes[0]!.outOfSpan).toBe(true);
    expect(plan.actions).toEqual([
      // travel from (0,0) → (3200,0): 40 mm at 50 mm/s = 800 ms ideal,
      // stretched to 1600 ms by 3200 steps.
      move(1600, 3200, 0),
      penDown(),
      // the stroke itself: 10 mm at 25 mm/s = 400 ms; 800 steps = exactly
      // 2000 steps/s — no stretch.
      move(400, 800, 0),
      penUp(),
    ]);
  });

  it('the plan carries the mapping result verbatim — one mapping implementation, no drift', () => {
    // Previews (021) and the planner must read the same mapped geometry;
    // if the planner re-implemented mapping, the two could diverge.
    const object = objectProfile({ axialStepsPerMm: 400, axialSpanMm: 50 });
    const polylines = [pl([[0, 40], [0, 50]]), pl([[10, 10], [30, 10]])];
    const plan = planJob(job(polylines, undefined, object));
    expect(plan.mapping).toEqual(mapPolylines(object, polylines));
  });
});

// --- options validation ---------------------------------------------------------

describe('options validation — readable errors naming the field', () => {
  const valid = [pl([[0, 0], [10, 0]])];

  it('rejects a non-positive or non-finite feedRateMmPerSec', () => {
    expect(() => planJob(job(valid, { feedRateMmPerSec: 0 }))).toThrow(/feedRateMmPerSec/);
    expect(() => planJob(job(valid, { feedRateMmPerSec: -25 }))).toThrow(/feedRateMmPerSec/);
    expect(() => planJob(job(valid, { feedRateMmPerSec: Number.NaN }))).toThrow(/feedRateMmPerSec/);
  });

  it('rejects a non-positive or non-finite travelFeedRateMmPerSec', () => {
    expect(() => planJob(job(valid, { travelFeedRateMmPerSec: 0 }))).toThrow(/travelFeedRateMmPerSec/);
    expect(() =>
      planJob(job(valid, { travelFeedRateMmPerSec: Number.POSITIVE_INFINITY })),
    ).toThrow(/travelFeedRateMmPerSec/);
  });

  it('rejects penSettleMs < 1 or non-integer — eieiai rejects 0 at the wire (§3.3 DEC20)', () => {
    expect(() => planJob(job(valid, { penSettleMs: 0 }))).toThrow(/penSettleMs/);
    expect(() => planJob(job(valid, { penSettleMs: 500.5 }))).toThrow(/penSettleMs/);
  });
});
