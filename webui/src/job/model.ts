/**
 * The object profile and the object-mm → machine-step mapping — issue 020
 * (PROJECT_PLAN.md §2.2 / §6.5 step 4 / §6.10).
 *
 * The mapping is pure geometry, never restyling: paint carries through
 * verbatim, strokes keep input order and count, and a stroke with fewer
 * than two points is nothing drawable and drops silently.
 *
 * ## Axis assignment (§2.6, wire-abstract)
 *
 *     axis1 = SM arg2 = PEN/AXIAL axis  ← design y (mm down the egg)
 *     axis2 = SM arg3 = ROTATION axis  ← design x (mm around the egg)
 *
 * "legacy arg2 = pen axis, arg3 = rotation axis" (ebb-commands.md §2.6
 * legacy row); the EggBot world wires M1 = pen arm, M2 = egg rotation.
 *
 * ## The mapping (ratified in the 020 red-phase review)
 *
 *     axis1 = Math.round(yMm × axialStepsPerMm)
 *     axis2 = Math.round((xMm + seamNorm) × stepsPerRev / circumferenceMm)
 *
 * - Nearest-step rounding (JS `Math.round`; ties toward +∞) — the only
 *   rounding in the engine, applied once, here.
 * - NO per-point modulo: full-wrap designs map x linearly and positions
 *   beyond one revolution are legal machine coordinates (the rotation
 *   axis has no limit switch and no homing — EBB_PROTOCOL.md §8). A
 *   stroke's points are never re-based mid-stroke: consecutive deltas
 *   stay exactly as authored. Re-basing after a mid-pause jog is the
 *   caller's policy (022/023), never forged geometry here.
 * - `seamNorm` is `seamMm` normalized modulo the circumference (any
 *   finite seam is accepted — negative seams wrap too), so any slider
 *   value lands somewhere on the object.
 * - Out-of-span strokes (ANY point with yMm < 0 or yMm > axialSpanMm,
 *   judged on the authored millimeters, span inclusive on both ends)
 *   are FLAGGED — `outOfSpan: true`, counted in `outOfSpanCount` — and
 *   NEVER clipped: the flag is data for the caller's gate (021 preview /
 *   023 plot gate); x never flags (rotation is cyclic).
 * - `penUpClearanceMm` / `penDownClearanceMm` are carried profile data
 *   only — the mapping does not consume them (their plotting-time
 *   consumer is the servo trim in 022's wizard and the 3D preview).
 *
 * DOM-free by construction (architecture rule).
 */

import type { SvgPolyline } from '../svg/import.js';

// --- the profile ----------------------------------------------------------------

/**
 * One plottable object — PP §2.2 "one source of truth". Profiles are
 * stored and selected at plot time, so the shape is plain data.
 */
export interface ObjectProfile {
  /** UI label (a stable name is part of the stored data). */
  name: string;
  /** Object circumference at the drawing band, mm. */
  circumferenceMm: number;
  /**
   * Rotation steps per full revolution. Seed 3200 — the oracle's only
   * number: 16× jumpers × 200-step motor (EBB_PROTOCOL.md §8).
   */
  stepsPerRev: number;
  /**
   * Pen-axis steps per mm — a mechanical property of the build, measured
   * per machine (022's wizard); the seed 80 (GT2-20 belt) is provisional.
   */
  axialStepsPerMm: number;
  /** Usable axial span, mm. In-span means 0 ≤ y ≤ axialSpanMm inclusive. */
  axialSpanMm: number;
  /** Carried data (PP §2.2 clearances) — consumed by the servo trim / 3D preview. */
  penUpClearanceMm: number;
  penDownClearanceMm: number;
  /**
   * Where the design's x = 0 lands on the circumference, object mm.
   * Wrapping: normalized modulo `circumferenceMm`, so any finite value
   * (negative included) is accepted.
   */
  seamMm: number;
}

/**
 * The seed default (pinned field for field in model.test.ts). Only
 * `stepsPerRev` is oracle-pinned; the other physicals are provisional
 * until measured on the real machine (issue 022).
 */
export const DEFAULT_OBJECT_PROFILE: ObjectProfile = {
  name: 'Chicken egg (seed)',
  circumferenceMm: 140,
  stepsPerRev: 3200,
  axialStepsPerMm: 80,
  axialSpanMm: 45,
  penUpClearanceMm: 2,
  penDownClearanceMm: 0,
  seamMm: 0,
};

// --- the mapped result ----------------------------------------------------------

/** A point in machine steps, wire-abstract (axis1 = pen/axial, axis2 = rotation). */
export interface MappedPoint {
  axis1: number;
  axis2: number;
}

/** One stroke mapped to machine steps; geometry plus its verbatim paint. */
export interface MappedStroke {
  points: MappedPoint[];
  /** True when ANY authored point sat outside the axial span (never clipped). */
  outOfSpan: boolean;
  strokeColor: string;
  strokeWidth: number;
  fill: string | null;
}

/** The whole mapping result — the shared input of preview (021) and planner. */
export interface MappingResult {
  strokes: MappedStroke[];
  /** How many strokes carry the out-of-span flag. */
  outOfSpanCount: number;
}

// --- validation ------------------------------------------------------------------

/**
 * Profile validation: readable errors naming the offending field.
 * `circumferenceMm` / `stepsPerRev` / `axialStepsPerMm` must be positive
 * finite; `axialSpanMm` finite and ≥ 0; `seamMm` finite (any finite seam
 * wraps). `name` and the clearances are carried data — not validated
 * here (nothing computes with them).
 */
function validateProfile(profile: ObjectProfile): void {
  if (!Number.isFinite(profile.circumferenceMm) || profile.circumferenceMm <= 0) {
    throw new Error(
      `ObjectProfile.circumferenceMm must be a positive finite number (got ${profile.circumferenceMm})`,
    );
  }
  if (!Number.isFinite(profile.stepsPerRev) || profile.stepsPerRev <= 0) {
    throw new Error(
      `ObjectProfile.stepsPerRev must be a positive finite number (got ${profile.stepsPerRev})`,
    );
  }
  if (!Number.isFinite(profile.axialStepsPerMm) || profile.axialStepsPerMm <= 0) {
    throw new Error(
      `ObjectProfile.axialStepsPerMm must be a positive finite number (got ${profile.axialStepsPerMm})`,
    );
  }
  if (!Number.isFinite(profile.axialSpanMm) || profile.axialSpanMm < 0) {
    throw new Error(
      `ObjectProfile.axialSpanMm must be a finite number ≥ 0 (got ${profile.axialSpanMm})`,
    );
  }
  if (!Number.isFinite(profile.seamMm)) {
    throw new Error(`ObjectProfile.seamMm must be a finite number (got ${profile.seamMm})`);
  }
}

// --- the mapping -----------------------------------------------------------------

/**
 * Map imported polylines (object mm) onto machine steps.
 *
 * Deterministic: the same profile and polylines always produce the same
 * result. Strokes keep input order and count; sub-2-point strokes drop.
 * Out-of-span strokes are flagged and counted, never clipped — gating on
 * the flag is the caller's job.
 */
export function mapPolylines(
  profile: ObjectProfile,
  polylines: readonly SvgPolyline[],
): MappingResult {
  validateProfile(profile);

  // The seam wraps: any finite value normalizes onto [0, circumference).
  const seamNorm =
    ((profile.seamMm % profile.circumferenceMm) + profile.circumferenceMm) %
    profile.circumferenceMm;

  const strokes: MappedStroke[] = [];
  let outOfSpanCount = 0;
  for (const polyline of polylines) {
    if (polyline.points.length < 2) continue;

    const points: MappedPoint[] = polyline.points.map((p) => ({
      axis1: Math.round(p.y * profile.axialStepsPerMm),
      axis2: Math.round(((p.x + seamNorm) * profile.stepsPerRev) / profile.circumferenceMm),
    }));

    // The span is a physical mm limit: judged on the authored millimeters,
    // never on the rounded steps.
    const outOfSpan = polyline.points.some((p) => p.y < 0 || p.y > profile.axialSpanMm);
    if (outOfSpan) outOfSpanCount += 1;

    strokes.push({
      points,
      outOfSpan,
      strokeColor: polyline.strokeColor,
      strokeWidth: polyline.strokeWidth,
      fill: polyline.fill,
    });
  }

  return { strokes, outOfSpanCount };
}
