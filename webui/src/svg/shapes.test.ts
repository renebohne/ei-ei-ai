/**
 * SVG import — issue 019, RED phase (test engineer).
 *
 * Pure basic-shapes layer: `./shapes.js` does not exist yet — every test
 * below is red until the green phase implements it. This file IS the
 * contract for `src/svg/shapes.ts`.
 *
 * Pinned to SVG 1.1 chapter 9 (https://www.w3.org/TR/SVG11/shapes.html):
 * - rect outline is the spec's own path decomposition (§9.2): starts at
 *   (x+rx, y), runs clockwise, corner arcs with sweep-flag 1, closed.
 *   Effective rx/ry follow the 7-step algorithm: unset rx takes ry (and
 *   vice versa), invalid (e.g. negative) values are treated as unset,
 *   rx clamps to width/2 and ry to height/2. Rounded corners are
 *   APPROXIMATED (arc-sampled at the same tolerance) — the spec itself
 *   maps them to arc commands, so rejecting them would be stricter than
 *   the spec. (Decision from issue 019, see report.)
 * - circle/ellipse outlines start at the 3 o'clock point (§9.3/§9.4:
 *   "begins at the '3 o'clock' point"), closed; direction is not pinned.
 * - A zero width/height/radius "disables rendering" (§9.2/§9.3: valid but
 *   nothing drawn) — the function returns null and the import layer
 *   reports the element as empty. NEGATIVE values are spec errors — also
 *   null, reported as invalid. The distinction is the import layer's job;
 *   these functions only say "no drawable geometry".
 * - polyline/polygon with an odd coordinate count are spec errors
 *   (§9.6/§9.7: "the element is in error") — null. Polygon closes with an
 *   exact copy of the first point, without duplicating it when the input
 *   already ends there.
 */

import { describe, it, expect } from 'vitest';
import { circleOutline, ellipseOutline, lineSegment, polygonFromCoords, polylineFromCoords, rectOutline } from './shapes.js';
import { arcPoint, findPoint, maxCurveToPolylineDistance, pointToPolylineDistance, polylineLength } from './test-helpers.js';

const pt = (x: number, y: number) => ({ x, y });
const EPS = 1e-9;

describe('rectOutline', () => {
  it('sharp rect: the four corners, starting and ending at (x,y), exactly', () => {
    const points = rectOutline({ x: 10, y: 20, width: 30, height: 40 }, { tolerance: 0.01 });
    expect(points).not.toBeNull();
    expect(points).toEqual([pt(10, 20), pt(40, 20), pt(40, 60), pt(10, 60), pt(10, 20)]);
  });

  it('rounded rect: straight runs exact, corner arcs sampled, closed, spec start point', () => {
    // SVG 1.1 §9.2 decomposition: start (x+rx,y); clockwise; corner arcs
    // are ellipses of radii (rx,ry) centered at the inset corners.
    const spec = { x: 60, y: 20, width: 30, height: 30, rx: 5, ry: 5 };
    const points = rectOutline(spec, { tolerance: 0.05 });
    expect(points).not.toBeNull();
    if (!points) throw new Error('unreachable');
    const boundary = [
      pt(65, 20), pt(85, 20), // top edge
      pt(90, 25), pt(90, 45), // right edge
      pt(85, 50), pt(65, 50), // bottom edge
      pt(60, 45), pt(60, 25), // left edge
    ];
    let at = -1;
    for (const b of boundary) {
      const next = findPoint(points, b, EPS);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // closed with an exact copy of the start point
    expect(points[points.length - 1]).toEqual(pt(65, 20));
    // each corner arc comes within tolerance of its analytic midpoint
    // (midpoint-to-SEGMENT distance — the sagitta guarantee; the midpoint
    // need not be a sampled vertex)
    const k = 5 * Math.SQRT1_2;
    for (const mid of [pt(85 + k, 25 - k), pt(85 + k, 45 + k), pt(65 - k, 45 + k), pt(65 - k, 25 - k)]) {
      expect(pointToPolylineDistance(mid, points)).toBeLessThanOrEqual(0.05 + EPS);
    }
    // and the corners stay near the true boundary, not through the middle
    expect(pointToPolylineDistance(pt(90, 20), points)).toBeGreaterThan(0.05);
    expect(pointToPolylineDistance(pt(60, 20), points)).toBeGreaterThan(0.05);
  });

  it('ry defaults to rx (§9.2 step 3)', () => {
    const withRy = rectOutline({ x: 0, y: 0, width: 30, height: 30, rx: 5 }, { tolerance: 0.05 });
    const both = rectOutline({ x: 0, y: 0, width: 30, height: 30, rx: 5, ry: 5 }, { tolerance: 0.05 });
    expect(withRy).toEqual(both);
  });

  it('rx defaults to ry (§9.2 step 4)', () => {
    const withRx = rectOutline({ x: 0, y: 0, width: 30, height: 30, ry: 7 }, { tolerance: 0.05 });
    const both = rectOutline({ x: 0, y: 0, width: 30, height: 30, rx: 7, ry: 7 }, { tolerance: 0.05 });
    expect(withRx).toEqual(both);
  });

  it('rx and ry clamp to half width / half height independently (§9.2 steps 5-6)', () => {
    const clamped = rectOutline({ x: 0, y: 0, width: 30, height: 40, rx: 100 }, { tolerance: 0.05 });
    const explicit = rectOutline({ x: 0, y: 0, width: 30, height: 40, rx: 15, ry: 20 }, { tolerance: 0.05 });
    expect(clamped).toEqual(explicit);
  });

  it('a negative radius is treated as unset (§9.2: invalid -> implicit values) — sharp corners', () => {
    const bad = rectOutline({ x: 0, y: 0, width: 30, height: 40, rx: -5 }, { tolerance: 0.05 });
    const sharp = rectOutline({ x: 0, y: 0, width: 30, height: 40 }, { tolerance: 0.05 });
    expect(bad).toEqual(sharp);
  });

  it('returns null for non-positive width or height (nothing drawable)', () => {
    expect(rectOutline({ x: 0, y: 0, width: 0, height: 10 }, { tolerance: 0.05 })).toBeNull();
    expect(rectOutline({ x: 0, y: 0, width: -5, height: 10 }, { tolerance: 0.05 })).toBeNull();
    expect(rectOutline({ x: 0, y: 0, width: 10, height: 0 }, { tolerance: 0.05 })).toBeNull();
  });
});

describe('circleOutline', () => {
  it('closed, starts at the 3 o’clock point, every point on the circle, tolerance holds', () => {
    const points = circleOutline({ cx: 5, cy: 5, r: 3 }, { tolerance: 0.01 });
    expect(points).not.toBeNull();
    if (!points) throw new Error('unreachable');
    expect(points[0]).toEqual(pt(8, 5)); // (cx+r, cy) — SVG 1.1 §9.3
    expect(points[points.length - 1]).toEqual(pt(8, 5)); // closed exactly
    for (const p of points) {
      expect(Math.hypot(p.x - 5, p.y - 5)).toBeCloseTo(3, 6);
    }
    const curve = (t: number) => arcPoint(pt(5, 5), 3, 3, 0, 0, 2 * Math.PI, t);
    expect(maxCurveToPolylineDistance(curve, points, 720)).toBeLessThanOrEqual(0.01 + EPS);
    expect(polylineLength(points)).toBeGreaterThan(2 * Math.PI * 3 * 0.995);
    expect(polylineLength(points)).toBeLessThan(2 * Math.PI * 3 * 1.005);
  });

  it('returns null for zero or negative radius', () => {
    expect(circleOutline({ cx: 5, cy: 5, r: 0 }, { tolerance: 0.01 })).toBeNull();
    expect(circleOutline({ cx: 5, cy: 5, r: -3 }, { tolerance: 0.01 })).toBeNull();
  });
});

describe('ellipseOutline', () => {
  it('closed, starts at the 3 o’clock point, on the ellipse, extremes within tolerance', () => {
    const points = ellipseOutline({ cx: 5, cy: 5, rx: 4, ry: 2 }, { tolerance: 0.05 });
    expect(points).not.toBeNull();
    if (!points) throw new Error('unreachable');
    expect(points[0]).toEqual(pt(9, 5)); // (cx+rx, cy) — SVG 1.1 §9.4
    expect(points[points.length - 1]).toEqual(pt(9, 5));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      expect(((p.x - 5) / 4) ** 2 + ((p.y - 5) / 2) ** 2).toBeCloseTo(1, 6);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    // the sampled extremes may miss the true extremes by at most the sagitta
    expect(Math.abs(minX - 1)).toBeLessThanOrEqual(0.05 + EPS);
    expect(Math.abs(maxX - 9)).toBeLessThanOrEqual(0.05 + EPS);
    expect(Math.abs(minY - 3)).toBeLessThanOrEqual(0.05 + EPS);
    expect(Math.abs(maxY - 7)).toBeLessThanOrEqual(0.05 + EPS);
    // perimeter reference (2e6-segment quadrature): 19.3768964
    expect(polylineLength(points)).toBeGreaterThan(19.3768964 * 0.99);
    expect(polylineLength(points)).toBeLessThan(19.3768964 * 1.01);
  });

  it('returns null for zero or negative radii', () => {
    expect(ellipseOutline({ cx: 5, cy: 5, rx: 0, ry: 2 }, { tolerance: 0.01 })).toBeNull();
    expect(ellipseOutline({ cx: 5, cy: 5, rx: 4, ry: 0 }, { tolerance: 0.01 })).toBeNull();
    expect(ellipseOutline({ cx: 5, cy: 5, rx: -4, ry: 2 }, { tolerance: 0.01 })).toBeNull();
  });
});

describe('lineSegment', () => {
  it('is exactly its two endpoints', () => {
    expect(lineSegment({ x1: 1, y1: 2, x2: 3, y2: 4 })).toEqual([pt(1, 2), pt(3, 4)]);
  });

  it('returns null when the line has zero length (a dot cannot be a pen-down stroke)', () => {
    expect(lineSegment({ x1: 2, y1: 2, x2: 2, y2: 2 })).toBeNull();
  });
});

describe('polylineFromCoords / polygonFromCoords', () => {
  it('polyline: the exact points, open (no closing point added)', () => {
    expect(polylineFromCoords([1, 2, 3, 4, 5, 6])).toEqual([pt(1, 2), pt(3, 4), pt(5, 6)]);
  });

  it('polyline: odd coordinate count, fewer than two points, or empty -> null (§9.6 error)', () => {
    expect(polylineFromCoords([1, 2, 3, 4, 5])).toBeNull();
    expect(polylineFromCoords([1, 2])).toBeNull();
    expect(polylineFromCoords([])).toBeNull();
  });

  it('polygon: points plus an exact closing point', () => {
    expect(polygonFromCoords([10, 0, 20, 10, 0, 10])).toEqual([pt(10, 0), pt(20, 10), pt(0, 10), pt(10, 0)]);
  });

  it('polygon: input already ending at the start point gets NO duplicate', () => {
    expect(polygonFromCoords([0, 0, 10, 0, 0, 0])).toEqual([pt(0, 0), pt(10, 0), pt(0, 0)]);
  });

  it('polygon: two points still close into a valid (degenerate but drawable) triangle edge', () => {
    expect(polygonFromCoords([0, 0, 5, 5])).toEqual([pt(0, 0), pt(5, 5), pt(0, 0)]);
  });

  it('polygon: odd count, one point, or empty -> null', () => {
    expect(polygonFromCoords([0, 0, 10, 0, 5])).toBeNull();
    expect(polygonFromCoords([0, 0])).toBeNull();
    expect(polygonFromCoords([])).toBeNull();
  });
});
