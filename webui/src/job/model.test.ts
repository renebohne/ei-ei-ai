/**
 * Job engine — issue 020, RED phase (test engineer). Part 1 of 4.
 *
 * The object-profile model and the object-mm → machine-steps mapping
 * (`src/job/model.ts`, PROJECT_PLAN.md §2.2 / §6.5 step 4 / §6.10).
 * `./model.js` does not exist yet: every test below is red until the green
 * phase implements it. This file IS the contract.
 *
 * ## The ObjectProfile shape (PP §2.2 "one source of truth")
 *
 *     name                UI label (PP §6.10: profiles are stored, selected
 *                         at plot time — a stable name is part of the data).
 *     circumferenceMm     object circumference at the drawing band, mm.
 *     stepsPerRev         rotation steps per full revolution. Seed 3200 —
 *                         the oracle's only number: "At 16× jumpers with a
 *                         200-step motor, one revolution is 3200 steps"
 *                         (EBB_PROTOCOL.md §8).
 *     axialStepsPerMm     pen-axis steps per mm — "a mechanical property of
 *                         the build and must be measured — it is not
 *                         recoverable from this folder" (EP§8). The seed
 *                         value 80 (GT2-20 belt: 3200 steps / 40 mm) is
 *                         PROVISIONAL, reported as an ambiguity.
 *     axialSpanMm         usable axial span, mm (PP §2.2 "usable axial
 *                         span"). In-span means 0 ≤ y ≤ axialSpanMm,
 *                         INCLUSIVE on both ends.
 *     penUpClearanceMm /  carried profile data (PP §2.2 "pen up/down
 *     penDownClearanceMm  clearances") — the mapping does NOT consume them;
 *                         their plotting-time consumer is the servo trim in
 *                         022's wizard and the 3D preview. Pinned here only
 *                         as fields of the shape with seed values 2 / 0.
 *     seamMm              where the design's x = 0 lands on the
 *                         circumference, in object mm. Configurable and
 *                         WRAPPING: normalized modulo circumferenceMm
 *                         (negative seams wrap too), so any slider value is
 *                         accepted and 020 need not police the input range.
 *
 * ## Axis assignment (§2.6, wire-abstract)
 *
 *     axis1 = SM arg2 = PEN/AXIAL axis  ← design y (mm down the egg).
 *     axis2 = SM arg3 = ROTATION axis   ← design x (mm around the egg).
 * Traceable: "legacy arg2 = pen axis, arg3 = rotation axis"
 * (ebb-commands.md §2.6/§3.6 legacy row); the EggBot world wires M1 = pen
 * arm, M2 = egg rotation; eieiai's physical mapping rides BoardConfig and
 * follows the same convention.
 *
 * ## The mapping (pin)
 *
 *     axis1 = Math.round(yMm × axialStepsPerMm)
 *     axis2 = Math.round((xMm + seamNorm) × stepsPerRev / circumferenceMm)
 *
 * - Nearest-step rounding (JS Math.round semantics — deterministic; ties
 *   toward +∞).
 * - NO per-point modulo: full-wrap designs map x linearly and positions
 *   beyond one revolution are legal machine coordinates (the rotation axis
 *   has no limit switch and no homing — EP§8). A stroke's points are never
 *   re-based mid-stroke: consecutive deltas stay exactly as authored.
 * - Out-of-span strokes (ANY point with yMm < 0 or yMm > axialSpanMm) are
 *   FLAGGED — `outOfSpan: true` on the stroke, counted in the result — and
 *   NEVER clipped: every point keeps its full mapped value. x never flags
 *   (rotation is cyclic; there is no out-of-range x).
 * - Paint (strokeColor/strokeWidth/fill) carries through verbatim — the
 *   profile mapping is geometry, not restyling.
 * - Strokes keep input order and count; a stroke with fewer than 2 points
 *   is nothing drawable and drops silently (import never emits one).
 * - Profile validation throws a readable Error naming the offending
 *   field: circumferenceMm/stepsPerRev/axialStepsPerMm must be positive
 *   finite; axialSpanMm finite and ≥ 0; seamMm finite.
 */

import { describe, it, expect } from 'vitest';
import { DEFAULT_OBJECT_PROFILE, mapPolylines } from './model.js';
import type { MappingResult, ObjectProfile } from './model.js';
import type { SvgPolyline } from '../svg/import.js';

// --- helpers -------------------------------------------------------------------

/** Base profile with hand-checkable numbers: rotation 32 steps/mm, axial 100. */
const baseProfile = (): ObjectProfile => ({
  name: 'Test object',
  circumferenceMm: 100,
  stepsPerRev: 3200,
  axialStepsPerMm: 100,
  axialSpanMm: 100,
  penUpClearanceMm: 2,
  penDownClearanceMm: 0,
  seamMm: 0,
});

const profile = (overrides: Partial<ObjectProfile> = {}): ObjectProfile => ({
  ...baseProfile(),
  ...overrides,
});

/** One pen-down stroke in object mm with explicit paint. */
const pl = (
  coords: ReadonlyArray<readonly [number, number]>,
  paint: { strokeColor?: string; strokeWidth?: number; fill?: string | null } = {},
): SvgPolyline => ({
  points: coords.map(([x, y]) => ({ x, y })),
  strokeColor: paint.strokeColor ?? 'black',
  strokeWidth: paint.strokeWidth ?? 1,
  fill: paint.fill ?? null,
});

// --- the seed profile ----------------------------------------------------------

describe('ObjectProfile — the seed default (PP §2.2)', () => {
  it('DEFAULT_OBJECT_PROFILE is pinned field for field', () => {
    expect(DEFAULT_OBJECT_PROFILE).toEqual({
      name: 'Chicken egg (seed)',
      circumferenceMm: 140,
      // EBB_PROTOCOL.md §8: 16× jumpers × 200-step motor = 3200 steps/rev.
      stepsPerRev: 3200,
      // PROVISIONAL seed (GT2-20 belt: 3200 steps / 40 mm) — measured per build.
      axialStepsPerMm: 80,
      axialSpanMm: 45,
      penUpClearanceMm: 2,
      penDownClearanceMm: 0,
      seamMm: 0,
    });
  });

  it('the seed is self-consistent: one full revolution maps to stepsPerRev, the span maps within itself', () => {
    const result = mapPolylines(DEFAULT_OBJECT_PROFILE, [pl([[0, 0], [140, 45]])]);
    // x = circumference → exactly stepsPerRev (axis2); y = span → 45 mm × 80.
    expect(result.strokes[0]!.points).toEqual([
      { axis1: 0, axis2: 0 },
      { axis1: 3600, axis2: 3200 },
    ]);
    expect(result.outOfSpanCount).toBe(0);
  });
});

// --- the mapping math ----------------------------------------------------------

describe('mapping — object mm → steps', () => {
  it('x maps as xMm × stepsPerRev ÷ circumference (axis2); y maps via axial steps/mm (axis1)', () => {
    // 25 mm around a 100 mm circumference of 3200 steps → 800 steps.
    const result = mapPolylines(profile(), [pl([[25, 10], [50, 10]])]);
    expect(result.strokes[0]!.points).toEqual([
      { axis1: 1000, axis2: 800 }, // 10 mm axial × 100 steps/mm; 25 mm × 3200/100
      { axis1: 1000, axis2: 1600 },
    ]);
  });

  it('axis1 is the pen/axial axis (design y) and axis2 the rotation axis (design x) — §2.6', () => {
    // A vertical-only stroke moves axis1 only; a horizontal-only stroke
    // moves axis2 only. Wires the §2.6 legacy pin into the job engine.
    const vertical = mapPolylines(profile(), [pl([[10, 0], [10, 40]])]);
    expect(vertical.strokes[0]!.points).toEqual([
      { axis1: 0, axis2: 320 },
      { axis1: 4000, axis2: 320 },
    ]);
    const horizontal = mapPolylines(profile(), [pl([[10, 40], [30, 40]])]);
    expect(horizontal.strokes[0]!.points).toEqual([
      { axis1: 4000, axis2: 320 },
      { axis1: 4000, axis2: 960 },
    ]);
  });

  it('rounds to the nearest step (Math.round), negative coordinates included', () => {
    // 144 mm circumference: 1 mm → 22.22 → 22; 2 mm → 44.44 → 44; −1 mm → −22.
    const p = profile({ circumferenceMm: 144 });
    const result = mapPolylines(p, [pl([[-1, 0], [1, 0], [2, 0]])]);
    expect(result.strokes[0]!.points.map((pt) => pt.axis2)).toEqual([-22, 22, 44]);
  });
});

// --- seam placement ------------------------------------------------------------

describe('seam placement — configurable, wrapping', () => {
  it('offsets the whole design: axis2 = (x + seam) × stepsPerRev / circumference', () => {
    const p = profile({ seamMm: 10 });
    const result = mapPolylines(p, [pl([[0, 0], [25, 0]])]);
    expect(result.strokes[0]!.points.map((pt) => pt.axis2)).toEqual([320, 1120]);
  });

  it('wraps: a seam at or beyond the circumference normalizes modulo circumference', () => {
    // seam 150 on a 100 mm object ≡ 50 mm: x=0 → 1600 steps.
    const p = profile({ seamMm: 150 });
    const result = mapPolylines(p, [pl([[0, 0], [10, 0]])]);
    expect(result.strokes[0]!.points[0]!.axis2).toBe(1600);
  });

  it('wraps negative seams the same way (seam −30 on 100 mm ≡ 70 mm)', () => {
    const p = profile({ seamMm: -30 });
    const result = mapPolylines(p, [pl([[0, 0], [10, 0]])]);
    expect(result.strokes[0]!.points[0]!.axis2).toBe(2240);
  });

  it('full wraps map linearly: positions beyond one revolution are legal (no modulo, no flag)', () => {
    // x = 130 mm on a 100 mm circumference → 4160 steps = 1 rev + 160. The
    // rotation axis has no limit switch (EP§8) and x is cyclic — no
    // out-of-range concept, no re-basing mid-stroke.
    const result = mapPolylines(profile(), [pl([[0, 0], [130, 0]])]);
    expect(result.strokes[0]!.points.map((pt) => pt.axis2)).toEqual([0, 4160]);
    expect(result.strokes[0]!.outOfSpan).toBe(false);
    expect(result.outOfSpanCount).toBe(0);
  });
});

// --- out-of-span ---------------------------------------------------------------

describe('out-of-span strokes — flagged, never clipped', () => {
  it('flags a stroke with any point beyond the axial span; the point keeps its full mapped value', () => {
    // Span 45 mm, axial 80 steps/mm: y=50 is out of span and still maps to
    // a full 4000 steps — clipping it to the span would lie about the plan.
    const p = profile({ axialSpanMm: 45, axialStepsPerMm: 80 });
    const result = mapPolylines(p, [pl([[0, 40], [0, 50]])]);
    expect(result.strokes[0]!.points).toEqual([
      { axis1: 3200, axis2: 0 },
      { axis1: 4000, axis2: 0 },
    ]);
    expect(result.strokes[0]!.outOfSpan).toBe(true);
    expect(result.outOfSpanCount).toBe(1);
  });

  it('flags y < 0 exactly like y > span', () => {
    const p = profile({ axialSpanMm: 45 });
    const result = mapPolylines(p, [pl([[0, -5], [0, 5]])]);
    expect(result.strokes[0]!.outOfSpan).toBe(true);
    expect(result.outOfSpanCount).toBe(1);
  });

  it('the span is INCLUSIVE on both ends: y = span does not flag', () => {
    const p = profile({ axialSpanMm: 45, axialStepsPerMm: 80 });
    const result = mapPolylines(p, [pl([[0, 45], [10, 45]])]);
    expect(result.strokes[0]!.outOfSpan).toBe(false);
    expect(result.outOfSpanCount).toBe(0);
  });

  it('the flag is judged on object mm, not on mapped steps', () => {
    // y = 45.01 mm rounds to 3601 steps — indistinguishable at the wire —
    // but the span is a physical mm limit and 45.01 > 45 flags.
    const p = profile({ axialSpanMm: 45, axialStepsPerMm: 80 });
    const result = mapPolylines(p, [pl([[0, 45], [0, 45.01]])]);
    expect(result.strokes[0]!.points[1]!.axis1).toBe(3601);
    expect(result.strokes[0]!.outOfSpan).toBe(true);
  });

  it('counts per stroke: in-span strokes stay false', () => {
    const p = profile({ axialSpanMm: 45, axialStepsPerMm: 80 });
    const result: MappingResult = mapPolylines(p, [
      pl([[0, 0], [0, 40]]),
      pl([[0, 0], [0, 50]]),
      pl([[0, 0], [0, 30]]),
    ]);
    expect(result.strokes.map((s) => s.outOfSpan)).toEqual([false, true, false]);
    expect(result.outOfSpanCount).toBe(1);
  });
});

// --- paint and structure -------------------------------------------------------

describe('paint and structure carry through', () => {
  it('strokeColor, strokeWidth and fill are carried verbatim onto the mapped stroke', () => {
    const result = mapPolylines(profile(), [
      pl([[0, 0], [10, 0]], { strokeColor: '#ff5000', strokeWidth: 2.5, fill: '#abcdef' }),
    ]);
    expect(result.strokes[0]!.strokeColor).toBe('#ff5000');
    expect(result.strokes[0]!.strokeWidth).toBe(2.5);
    expect(result.strokes[0]!.fill).toBe('#abcdef');
  });

  it('strokes keep input order and count', () => {
    const result = mapPolylines(profile(), [
      pl([[1, 0], [2, 0]]),
      pl([[5, 5], [6, 6]]),
      pl([[9, 9], [8, 8]]),
    ]);
    expect(result.strokes.map((s) => s.points[0]!.axis2)).toEqual([32, 160, 288]);
    expect(result.outOfSpanCount).toBe(0);
  });

  it('a stroke with fewer than two points is nothing drawable and drops silently', () => {
    const result = mapPolylines(profile(), [pl([[5, 5]]), pl([[0, 0], [10, 0]])]);
    expect(result.strokes).toHaveLength(1);
    expect(result.strokes[0]!.points[0]!.axis2).toBe(0);
  });
});

// --- validation ----------------------------------------------------------------

describe('profile validation — readable errors naming the field', () => {
  it('rejects a non-positive or non-finite circumferenceMm', () => {
    expect(() => mapPolylines(profile({ circumferenceMm: 0 }), [])).toThrow(/circumferenceMm/);
    expect(() => mapPolylines(profile({ circumferenceMm: -140 }), [])).toThrow(/circumferenceMm/);
    expect(() => mapPolylines(profile({ circumferenceMm: Number.NaN }), [])).toThrow(/circumferenceMm/);
  });

  it('rejects a non-positive stepsPerRev', () => {
    expect(() => mapPolylines(profile({ stepsPerRev: -1 }), [])).toThrow(/stepsPerRev/);
    expect(() => mapPolylines(profile({ stepsPerRev: Number.POSITIVE_INFINITY }), [])).toThrow(/stepsPerRev/);
  });

  it('rejects a non-positive axialStepsPerMm', () => {
    expect(() => mapPolylines(profile({ axialStepsPerMm: 0 }), [])).toThrow(/axialStepsPerMm/);
    expect(() => mapPolylines(profile({ axialStepsPerMm: Number.NaN }), [])).toThrow(/axialStepsPerMm/);
  });

  it('rejects a negative axialSpanMm', () => {
    expect(() => mapPolylines(profile({ axialSpanMm: -1 }), [])).toThrow(/axialSpanMm/);
  });

  it('rejects a non-finite seamMm (any finite value is accepted — it wraps)', () => {
    expect(() => mapPolylines(profile({ seamMm: Number.NaN }), [])).toThrow(/seamMm/);
    expect(() => mapPolylines(profile({ seamMm: Number.POSITIVE_INFINITY }), [])).toThrow(/seamMm/);
  });
});
