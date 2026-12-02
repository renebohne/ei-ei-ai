/**
 * Shared helpers for the issue 019 SVG-import tests. Test-only code, pure
 * functions — no production module imports (those are the system under
 * test), so these helpers load even in the red phase.
 */

import { expect } from 'vitest';

/** Distance between two points. */
export function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Euclidean length of a polyline (sum of segment lengths). */
export function polylineLength(points: readonly { x: number; y: number }[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += dist(points[i - 1], points[i]);
  return length;
}

/** Shortest distance from a point to one segment [a, b]. */
function pointToSegmentDistance(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  if (l2 === 0) return dist(p, a);
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + t * vx, y: a.y + t * vy });
}

/**
 * Shortest distance from a point to a polyline's segments (0 if it lies on
 * it). Used for the sampling-tolerance property: every point of the TRUE
 * curve must be this close to the sampled polyline.
 */
export function pointToPolylineDistance(
  p: { x: number; y: number },
  points: readonly { x: number; y: number }[],
): number {
  if (points.length === 0) return Number.POSITIVE_INFINITY;
  if (points.length === 1) return dist(p, points[0]);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i++) {
    best = Math.min(best, pointToSegmentDistance(p, points[i - 1], points[i]));
  }
  return best;
}

/** A point on a cubic Bézier with control points p0..p3 at parameter t. */
export function cubicPoint(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/** A point on a quadratic Bézier with control points p0..p2 at parameter t. */
export function quadPoint(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/** An arc point in center parameterization: angle = start + sweep*t. */
export function arcPoint(
  center: { x: number; y: number },
  rx: number,
  ry: number,
  rotationDeg: number,
  startAngle: number,
  sweepAngle: number,
  t: number,
): { x: number; y: number } {
  const angle = startAngle + sweepAngle * t;
  const phi = (rotationDeg * Math.PI) / 180;
  const ex = rx * Math.cos(angle);
  const ey = ry * Math.sin(angle);
  return {
    x: center.x + Math.cos(phi) * ex - Math.sin(phi) * ey,
    y: center.y + Math.sin(phi) * ex + Math.cos(phi) * ey,
  };
}

/** Max distance from the true curve f (sampled at n parameters) to the polyline. */
export function maxCurveToPolylineDistance(
  f: (t: number) => { x: number; y: number },
  polyline: readonly { x: number; y: number }[],
  n = 512,
): number {
  let worst = 0;
  for (let i = 0; i <= n; i++) {
    worst = Math.max(worst, pointToPolylineDistance(f(i / n), polyline));
  }
  return worst;
}

/** Assert every point of `points` matches `expected` within `tolerance`, in order. */
export function expectPointsClose(
  actual: readonly { x: number; y: number }[],
  expected: readonly { x: number; y: number }[],
  tolerance: number,
): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(actual[i].x - expected[i].x)).toBeLessThanOrEqual(tolerance);
    expect(Math.abs(actual[i].y - expected[i].y)).toBeLessThanOrEqual(tolerance);
  }
}

/** Index of the first point equal to `p` within `tolerance`, or -1. */
export function findPoint(
  points: readonly { x: number; y: number }[],
  p: { x: number; y: number },
  tolerance: number,
): number {
  for (let i = 0; i < points.length; i++) {
    if (Math.abs(points[i].x - p.x) <= tolerance && Math.abs(points[i].y - p.y) <= tolerance) {
      return i;
    }
  }
  return -1;
}
