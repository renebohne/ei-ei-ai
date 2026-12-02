// @vitest-environment happy-dom
//
// importSvg needs the platform DOMParser; the job stages under test are
// pure. The pragma is the same split import.test.ts uses.

/**
 * Job engine — issue 020, RED phase (test engineer). Part 4 of 4.
 *
 * GOLDEN end-to-end: a real fixture SVG through the whole pure pipeline —
 * `importSvg` (019) → `planJob` (mapping + planning, 020) — pinned as a
 * byte-stable command-action snapshot. `./planner.js` (and `./model.js`
 * behind it) do not exist yet: every test below is red until the green
 * phase implements them. This file IS the contract — PROJECT_PLAN.md
 * §6.5 steps 1–2 and 4–7 in one deterministic sweep.
 *
 * The fixture (`__fixtures__/golden.svg`) is two sharp polylines — no
 * arcs, so import performs no curve sampling and every number below is
 * hand-checkable; its header comment carries the same expected stream.
 * The golden profile is a full-wrap band: 100 mm circumference at 3200
 * steps/rev (32 steps/mm rotation), 100 steps/mm axial, span 100 mm,
 * seam 0. Device: legacy (±32767 per move, 2000 steps/s — EP§9). Options:
 * planner defaults (feed 25, travel 50, settle 500).
 *
 * Determinism is the deliverable (issue: "identical inputs → identical
 * command sequence"): the same SVG planned twice must stringify to the
 * same bytes, and the pinned list below is those bytes.
 */

import { describe, it, expect } from 'vitest';
import goldenDoc from './__fixtures__/golden.svg?raw';
import { importSvg } from '../svg/import.js';
import type { SvgPolyline } from '../svg/import.js';
import { planJob } from './planner.js';
import type { JobPlan } from './planner.js';
import type { ObjectProfile } from './model.js';
import { PROFILES } from '../profiles/profiles.js';
import type { EbbAction } from '../ebb/client.js';

/** Full-wrap band: 32 steps/mm rotation, 100 steps/mm axial, seam 0. */
const objectProfile: ObjectProfile = {
  name: 'Golden 100 mm cylinder',
  circumferenceMm: 100,
  stepsPerRev: 3200,
  axialStepsPerMm: 100,
  axialSpanMm: 100,
  penUpClearanceMm: 2,
  penDownClearanceMm: 0,
  seamMm: 0,
};

/** The whole pure pipeline, fresh per call. */
const pipeline = (): { polylines: SvgPolyline[]; plan: JobPlan } => {
  const imported = importSvg(goldenDoc, { objectWidthMm: 100 });
  const plan = planJob({
    polylines: imported.polylines,
    objectProfile,
    deviceProfile: PROFILES['eggduino-legacy'],
    options: undefined,
  });
  return { polylines: imported.polylines, plan };
};

describe('golden — fixture SVG → import → map + plan (issue 020, end to end)', () => {
  it('imports the fixture cleanly and produces the pinned nine-action stream', () => {
    const { polylines, plan } = pipeline();

    // The fixture itself, pinned: two authored strokes, nothing skipped,
    // nothing defaulted (both carry explicit strokes).
    expect(polylines).toEqual([
      {
        points: [
          { x: 10, y: 10 },
          { x: 30, y: 10 },
          { x: 30, y: 30 },
        ],
        strokeColor: '#112233',
        strokeWidth: 2,
        fill: null,
      },
      {
        points: [
          { x: 60, y: 20 },
          { x: 80, y: 20 },
        ],
        strokeColor: 'black',
        strokeWidth: 1,
        fill: null,
      },
    ]);

    // The mapping: axis1 = y × 100 (pen), axis2 = x × 3200/100 = x × 32
    // (rotation); both strokes in span; paint carried verbatim.
    expect(plan.mapping.strokes).toEqual([
      {
        points: [
          { axis1: 1000, axis2: 320 },
          { axis1: 1000, axis2: 960 },
          { axis1: 3000, axis2: 960 },
        ],
        outOfSpan: false,
        strokeColor: '#112233',
        strokeWidth: 2,
        fill: null,
      },
      {
        points: [
          { axis1: 2000, axis2: 1920 },
          { axis1: 2000, axis2: 2560 },
        ],
        outOfSpan: false,
        strokeColor: 'black',
        strokeWidth: 1,
        fill: null,
      },
    ]);
    expect(plan.mapping.outOfSpanCount).toBe(0);

    // The command-action snapshot — hand-checked in the fixture header.
    const expected: EbbAction[] = [
      // travel (0,0)→(320,1000): √200 mm at 50 mm/s wants 283 ms, but
      // 1000 axial steps at ≤ 2000 steps/s needs 500 ms — stretched.
      { kind: 'move', durationMs: 500, axis1: 1000, axis2: 320 },
      { kind: 'pen', state: 'down', settleMs: 500 },
      // (10,10)→(30,10): 20 mm at 25 mm/s = 800 ms; 640 steps = 800 steps/s.
      { kind: 'move', durationMs: 800, axis1: 0, axis2: 640 },
      // (30,10)→(30,30): 800 ms ideal, stretched to 1000 ms by 2000 steps
      // at the 2000 steps/s cap (EP§9 planned in, never left to firmware).
      { kind: 'move', durationMs: 1000, axis1: 2000, axis2: 0 },
      { kind: 'pen', state: 'up', settleMs: 500 },
      // travel (960,3000)→(1920,2000): √1000 mm at 50 mm/s = 632.46 →
      // ceil 633 ms; max steps 1000 → only 500 ms, so no stretch.
      { kind: 'move', durationMs: 633, axis1: -1000, axis2: 960 },
      { kind: 'pen', state: 'down', settleMs: 500 },
      // (60,20)→(80,20): 20 mm at 25 mm/s = 800 ms; 640 steps ✓.
      { kind: 'move', durationMs: 800, axis1: 0, axis2: 640 },
      // the plan ends pen-up — never finish a plot with the pen down.
      { kind: 'pen', state: 'up', settleMs: 500 },
    ];
    expect(plan.actions).toEqual(expected);
  });

  it('is byte-stable: two independent runs of the whole pipeline stringify identically', () => {
    const first = pipeline();
    const second = pipeline();
    expect(JSON.stringify(first.plan)).toBe(JSON.stringify(second.plan));
    expect(first.plan).toEqual(second.plan);
    // The import stage is deterministic too (019's guarantee, re-pinned at
    // the pipeline level so a regression anywhere in the chain is caught).
    expect(first.polylines).toEqual(second.polylines);
  });

  it('the golden snapshot is the exact JSON of the plan (no hidden fields, no unstable key order)', () => {
    // The byte-level pin: the full plan's JSON, written out once. Any
    // change to the stream — an extra action, a changed duration, a new
    // field — breaks this string.
    const { plan } = pipeline();
    expect(JSON.stringify(plan)).toBe(
      JSON.stringify({
        actions: [
          { kind: 'move', durationMs: 500, axis1: 1000, axis2: 320 },
          { kind: 'pen', state: 'down', settleMs: 500 },
          { kind: 'move', durationMs: 800, axis1: 0, axis2: 640 },
          { kind: 'move', durationMs: 1000, axis1: 2000, axis2: 0 },
          { kind: 'pen', state: 'up', settleMs: 500 },
          { kind: 'move', durationMs: 633, axis1: -1000, axis2: 960 },
          { kind: 'pen', state: 'down', settleMs: 500 },
          { kind: 'move', durationMs: 800, axis1: 0, axis2: 640 },
          { kind: 'pen', state: 'up', settleMs: 500 },
        ],
        mapping: {
          strokes: [
            {
              points: [
                { axis1: 1000, axis2: 320 },
                { axis1: 1000, axis2: 960 },
                { axis1: 3000, axis2: 960 },
              ],
              outOfSpan: false,
              strokeColor: '#112233',
              strokeWidth: 2,
              fill: null,
            },
            {
              points: [
                { axis1: 2000, axis2: 1920 },
                { axis1: 2000, axis2: 2560 },
              ],
              outOfSpan: false,
              strokeColor: 'black',
              strokeWidth: 1,
              fill: null,
            },
          ],
          outOfSpanCount: 0,
        },
      }),
    );
  });
});
