/**
 * The planner — issue 020 (PROJECT_PLAN.md §6.5 step 7 / §6.9).
 *
 * Imported polylines (object mm) → an ordered, deterministic `EbbAction[]`
 * that the 018 client streams verbatim. A pure function of its input:
 * the plan assumes the machine sits at step (0,0) — legacy has no
 * position query (N3) and no homing (EBB_PROTOCOL.md §8), and 022's
 * wizard owns the physical start placement. That purity is what makes
 * the golden snapshot possible.
 *
 * ## The algorithm (ratified in the 020 red-phase review)
 *
 * 1. Per stroke, in input order (never reordered — order optimization is
 *    026's explicit later stage):
 *
 *        [travel to the stroke start (pen up)] · pen down · chunks… · pen up
 *
 *    The first stroke's travel runs from (0,0); a stroke starting at the
 *    origin needs no travel (a zero-delta move is no move). Consecutive
 *    strokes get the full pen-up / pen-down pair even when they share an
 *    endpoint — strokes are never silently joined. Segments are never
 *    merged, not even collinear ones: v1 keeps the author's vertices
 *    verbatim. The plan ends pen-up (safety invariant). No return-home.
 * 2. TRAVEL: one straight line from the previous position to the next
 *    stroke's start at `travelFeedRateMmPerSec`, chunked by the same
 *    rules as drawing moves.
 * 3. CHUNKING (one `SM` per chunk): N = ceil(max(|axis1Δ|, |axis2Δ|) /
 *    deviceProfile.limits.maxStepsPerMove); per-chunk deltas by
 *    trunc-interpolation so they sum EXACTLY to the segment delta —
 *    continuous endpoints, the host-side answer to legacy's 16-bit
 *    `atoi` bound (EBB_PROTOCOL.md §9: keep |steps| ≤ 32767 per axis
 *    per command).
 * 4. DURATION: durationMs = max(1, ceil(chunkLenMm / feed × 1000),
 *    ceil(maxChunkSteps × 1000 / deviceProfile.limits.maxStepRate))
 *    with chunkLenMm = segmentLenMm / N. The §9 speed clamp is planned
 *    in — an over-speed move silently takes LONGER than commanded on
 *    the firmware, so the planner never commands over-speed: the
 *    duration is stretched, the steps never are. The cap applies to
 *    pen-up travels too (the machine limit is pen-state-blind).
 * 5. PEN SETTLE: an explicit `settleMs` on BOTH directions (default
 *    500 — §3.3 legacy default / EBB_CLIENT_TIMING.legacyPenSettleDefaultMs),
 *    so ebb (0 ms internal default) and eieiai (no settle action when
 *    omitted) behave identically to legacy's 500 ms.
 * 6. Zero-delta segments (both axes round to the same step) emit no
 *    move — sub-step motion is unobservable.
 * 7. Out-of-span strokes are still planned in full: model.ts flags
 *    them, the planner never silently drops or clips — gating is the
 *    caller's (021 preview / 023 plot gate).
 *
 * Segment lengths are derived from the mapped step deltas (converted
 * back through the same profile constants), so travels and drawing
 * moves share one code path and a seam-shifted or multi-rev start is
 * paced by what the machine actually rotates. All pinned test values
 * map to exact step counts, so this equals the authored Euclidean
 * length wherever the two could differ.
 *
 * Determinism: identical jobs plan byte-identically (enforced by
 * planner.test.ts and the golden snapshot). DOM-free by construction.
 */

import { mapPolylines } from './model.js';
import type { MappingResult, MappedPoint, ObjectProfile } from './model.js';
import type { EbbAction } from '../ebb/client.js';
import type { DeviceProfile } from '../profiles/profiles.js';
import type { SvgPolyline } from '../svg/import.js';

// --- the job ---------------------------------------------------------------------

/** Feed/pacing overrides; every field optional, each pinned in PLANNER_DEFAULTS. */
export interface PlotOptions {
  /** Drawing feed, mm/s. Default 25 — keeps the 80 steps/mm seed profile exactly at the legacy 2000 steps/s cap. */
  feedRateMmPerSec?: number;
  /** Pen-up travel feed, mm/s. Default 50. */
  travelFeedRateMmPerSec?: number;
  /** Pen settle on BOTH directions, ms, integer ≥ 1 (eieiai rejects 0 at the wire, §3.3 DEC20). Default 500. */
  penSettleMs?: number;
}

/** Everything one plot needs: artwork, the object, the device, the options. */
export interface PlotJob {
  polylines: readonly SvgPolyline[];
  objectProfile: ObjectProfile;
  deviceProfile: DeviceProfile;
  options?: PlotOptions;
}

/** The pinned defaults (§3.3 legacy default settle; feeds ratified in the red review). */
export const PLANNER_DEFAULTS = {
  feedRateMmPerSec: 25,
  travelFeedRateMmPerSec: 50,
  penSettleMs: 500,
} as const;

/** A planned job: the wire-abstract action stream plus the mapping it was built from. */
export interface JobPlan {
  actions: EbbAction[];
  /**
   * The mapPolylines result, verbatim — previews (021) and the planner
   * read the same mapped geometry; one mapping implementation, no drift.
   */
  mapping: MappingResult;
}

// --- options ---------------------------------------------------------------------

interface ResolvedOptions {
  feedRateMmPerSec: number;
  travelFeedRateMmPerSec: number;
  penSettleMs: number;
}

/** Resolve defaults, then validate: readable errors naming the field. */
function resolveOptions(options: PlotOptions | undefined): ResolvedOptions {
  const feedRateMmPerSec = options?.feedRateMmPerSec ?? PLANNER_DEFAULTS.feedRateMmPerSec;
  const travelFeedRateMmPerSec =
    options?.travelFeedRateMmPerSec ?? PLANNER_DEFAULTS.travelFeedRateMmPerSec;
  const penSettleMs = options?.penSettleMs ?? PLANNER_DEFAULTS.penSettleMs;

  if (!Number.isFinite(feedRateMmPerSec) || feedRateMmPerSec <= 0) {
    throw new Error(
      `planJob: options.feedRateMmPerSec must be a positive finite number (got ${feedRateMmPerSec})`,
    );
  }
  if (!Number.isFinite(travelFeedRateMmPerSec) || travelFeedRateMmPerSec <= 0) {
    throw new Error(
      `planJob: options.travelFeedRateMmPerSec must be a positive finite number (got ${travelFeedRateMmPerSec})`,
    );
  }
  if (!Number.isInteger(penSettleMs) || penSettleMs < 1) {
    throw new Error(
      `planJob: options.penSettleMs must be an integer ≥ 1 (got ${penSettleMs}) — ` +
        'eieiai rejects a settle of 0 at the wire (§3.3 DEC20)',
    );
  }
  return { feedRateMmPerSec, travelFeedRateMmPerSec, penSettleMs };
}

// --- segment chunking --------------------------------------------------------------

/**
 * Chunk `index` (0-based) of a `total`-step axis delta split into `chunks`
 * moves, by trunc-interpolation: consecutive trunc boundaries, so the
 * chunk deltas sum EXACTLY to `total` (deterministic, no drift).
 */
function chunkDelta(total: number, index: number, chunks: number): number {
  return Math.trunc((total * (index + 1)) / chunks) - Math.trunc((total * index) / chunks);
}

// --- the planner -------------------------------------------------------------------

/**
 * Plan a job into the ordered action stream. Deterministic: identical
 * jobs produce byte-identical plans.
 */
export function planJob(job: PlotJob): JobPlan {
  const options = resolveOptions(job.options);
  const mapping = mapPolylines(job.objectProfile, job.polylines);
  const limits = job.deviceProfile.limits;
  const object = job.objectProfile;

  const actions: EbbAction[] = [];
  // The plan's assumed start: step (0,0), the switch-on reference.
  let current: MappedPoint = { axis1: 0, axis2: 0 };

  /**
   * One straight motion from `current` to `target`, split into
   * limit-legal chunks. A zero-delta target emits nothing. `current`
   * always advances to `target` — the next segment starts where this
   * one ended, even when the steps collapsed.
   */
  const emitMove = (target: MappedPoint, feedMmPerSec: number): void => {
    const d1 = target.axis1 - current.axis1;
    const d2 = target.axis2 - current.axis2;
    current = target;
    if (d1 === 0 && d2 === 0) return;

    // One SM per ≤ maxStepsPerMove chunk (the binding axis sizes N;
    // both axes split proportionally).
    const chunks = Math.ceil(Math.max(Math.abs(d1), Math.abs(d2)) / limits.maxStepsPerMove);

    // The segment's physical length, from the step deltas through the
    // same profile constants the mapping used.
    const segmentLenMm = Math.hypot(
      d1 / object.axialStepsPerMm,
      (d2 * object.circumferenceMm) / object.stepsPerRev,
    );
    const chunkLenMm = segmentLenMm / chunks;

    for (let i = 0; i < chunks; i++) {
      const c1 = chunkDelta(d1, i, chunks);
      const c2 = chunkDelta(d2, i, chunks);
      const maxChunkSteps = Math.max(Math.abs(c1), Math.abs(c2));
      const durationMs = Math.max(
        1,
        Math.ceil((chunkLenMm / feedMmPerSec) * 1000),
        Math.ceil((maxChunkSteps * 1000) / limits.maxStepRate),
      );
      actions.push({ kind: 'move', durationMs, axis1: c1, axis2: c2 });
    }
  };

  for (const stroke of mapping.strokes) {
    // mapPolylines guarantees ≥ 2 points per stroke (sub-2-point input
    // drops there), so the start point always exists.
    // Travel to the stroke start, pen up; then draw, then lift.
    emitMove(stroke.points[0], options.travelFeedRateMmPerSec);
    actions.push({ kind: 'pen', state: 'down', settleMs: options.penSettleMs });
    for (let i = 1; i < stroke.points.length; i++) {
      emitMove(stroke.points[i], options.feedRateMmPerSec);
    }
    actions.push({ kind: 'pen', state: 'up', settleMs: options.penSettleMs });
  }

  return { actions, mapping };
}
