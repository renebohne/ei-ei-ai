/**
 * SVG import — issue 019, RED phase (test engineer).
 *
 * Pure path layer: `./path.js` does not exist yet — every test below is red
 * until the green phase implements it. This file IS the contract for
 * `src/svg/path.ts`. It deliberately avoids every DOM path API
 * (getPointAtLength/getTotalLength are unavailable in jsdom AND happy-dom) —
 * the whole point of the pure layer is that none of it is needed.
 *
 * Grammar semantics pinned to SVG 1.1 §8.3 (https://www.w3.org/TR/SVG11/paths.html):
 * - A path must begin with a moveto (§8.3.2: "A path data segment (if there
 *   is one) must begin with a moveto command") — otherwise the parse fails.
 * - Extra coordinate pairs after M are implicit LINETOs, relative after m
 *   (§8.3.2). For every other command the command letter may be dropped and
 *   the command repeats (§8.3.1).
 * - Lexing is greedy per the BNF notes (§8.3.9): "M 100-200" → (100,-200),
 *   "M 0.6.5" → (0.6, 0.5); exponents are legal ("1e1").
 * - Arc flags are single digits and the separators around the second flag
 *   are optional (§8.3.9 elliptical-arc production): "0110" → flags 0,1
 *   then the number 10 — compact flags are common in optimizer output.
 * - An empty d is NOT an error — it disables rendering (§8.3.9: "the BNF
 *   allows the path d attribute to be empty"). parsePath returns ok with
 *   zero commands; the import layer reports it as an empty element.
 * - Unbalanced/garbage data fails the whole path (SVG 1.1 error
 *   processing): for a plotter, silently drawing a DIFFERENT shape than
 *   the artist sees is worse than skipping the path.
 * - All commands are resolved to absolute form with H/V folded into
 *   lineTos and S/T reflections already applied.
 *
 * Arc conversion pinned to the W3C implementation notes F.6.5/F.6.6
 * (endpoint → center parameterization, radii scaled up when too small).
 * Golden values below were computed with an independent port of the W3C
 * pseudocode and cross-checked by hand (endpoint-on-circle, chord/sagitta).
 *
 * Sampling: adaptive, tolerance = max deviation between true curve and
 * chord. The property tests assert exactly that (every true-curve point
 * within tolerance of the polyline) plus the issue's convergence property
 * (polyline length → true length as tolerance shrinks). A curve that is
 * already straight must sample to exactly its two endpoints — a sampler
 * that subdivides flat segments fails.
 */

import { describe, it, expect } from 'vitest';
import { arcToCenterParameterization, parsePath, samplePath } from './path.js';
import type { PathCommand, PathParseResult } from './path.js';
import { arcPoint, cubicPoint, maxCurveToPolylineDistance, pointToPolylineDistance, polylineLength, quadPoint } from './test-helpers.js';

const pt = (x: number, y: number) => ({ x, y });
const EPS = 1e-9;

/** Narrow an ok parse (fails loudly with the parser error otherwise). */
function commands(d: string): PathCommand[] {
  const r: PathParseResult = parsePath(d);
  expect(r.ok, `parsePath(${JSON.stringify(d)}) unexpectedly failed`).toBe(true);
  if (!r.ok) throw new Error(`${r.error} @ ${r.position}`);
  return r.commands;
}

/** Sample a d-string at the given tolerance and return the single subpath. */
function sampleOne(d: string, tolerance: number) {
  const subs = samplePath(commands(d), { tolerance });
  expect(subs).toHaveLength(1);
  return subs[0];
}

describe('parsePath — command grammar', () => {
  it('parses M and L', () => {
    expect(commands('M 10 10 L 30 10')).toEqual([{ type: 'moveTo', to: pt(10, 10) }, { type: 'lineTo', to: pt(30, 10) }]);
  });

  it('resolves relative m/l against the current point (first m is from the origin)', () => {
    expect(commands('m 10 10 l 5 0')).toEqual([{ type: 'moveTo', to: pt(10, 10) }, { type: 'lineTo', to: pt(15, 10) }]);
  });

  it('extra pairs after M are implicit LINETOs, not movetos (§8.3.2)', () => {
    expect(commands('M 1 2 3 4')).toEqual([{ type: 'moveTo', to: pt(1, 2) }, { type: 'lineTo', to: pt(3, 4) }]);
  });

  it('implicit pairs after m are relative linetos', () => {
    expect(commands('m 1 2 3 4')).toEqual([{ type: 'moveTo', to: pt(1, 2) }, { type: 'lineTo', to: pt(4, 6) }]);
  });

  it('repeats L implicitly and folds H/V into lineTos against the current point', () => {
    expect(commands('M 0 0 L 1 2 3 4')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'lineTo', to: pt(1, 2) },
      { type: 'lineTo', to: pt(3, 4) },
    ]);
    expect(commands('M 5 5 H 10 V 15 h -5 v -5')).toEqual([
      { type: 'moveTo', to: pt(5, 5) },
      { type: 'lineTo', to: pt(10, 5) },
      { type: 'lineTo', to: pt(10, 15) },
      { type: 'lineTo', to: pt(5, 15) },
      { type: 'lineTo', to: pt(5, 10) },
    ]);
  });

  it('parses absolute and relative cubic Béziers', () => {
    expect(commands('M 0 0 C 1 2 3 4 5 6')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'curveTo', control1: pt(1, 2), control2: pt(3, 4), to: pt(5, 6) },
    ]);
    expect(commands('M 1 1 c 1 2 3 4 5 6')).toEqual([
      { type: 'moveTo', to: pt(1, 1) },
      { type: 'curveTo', control1: pt(2, 3), control2: pt(4, 5), to: pt(6, 7) },
    ]);
  });

  it('repeats C implicitly', () => {
    expect(commands('M 0 0 C 1 0 2 0 3 0 4 0 5 0 6 0')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'curveTo', control1: pt(1, 0), control2: pt(2, 0), to: pt(3, 0) },
      { type: 'curveTo', control1: pt(4, 0), control2: pt(5, 0), to: pt(6, 0) },
    ]);
  });

  it('S reflects the previous cubic’s second control point through the current point (§8.3.6)', () => {
    expect(commands('M 0 0 C 1 1 2 2 3 3 S 9 9 10 10')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'curveTo', control1: pt(1, 1), control2: pt(2, 2), to: pt(3, 3) },
      { type: 'curveTo', control1: pt(4, 4), control2: pt(9, 9), to: pt(10, 10) },
    ]);
  });

  it('S with no preceding curve uses the current point as first control', () => {
    expect(commands('M 0 0 S 1 1 2 2')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'curveTo', control1: pt(0, 0), control2: pt(1, 1), to: pt(2, 2) },
    ]);
  });

  it('S after a non-curve command also uses the current point', () => {
    expect(commands('M 0 0 C 1 1 2 2 3 3 L 4 4 S 9 9 10 10')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'curveTo', control1: pt(1, 1), control2: pt(2, 2), to: pt(3, 3) },
      { type: 'lineTo', to: pt(4, 4) },
      { type: 'curveTo', control1: pt(4, 4), control2: pt(9, 9), to: pt(10, 10) },
    ]);
  });

  it('parses Q and reflects T through the previous control point (§8.3.7)', () => {
    expect(commands('M 0 0 Q 2 0 4 4 T 8 8')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'quadTo', control: pt(2, 0), to: pt(4, 4) },
      { type: 'quadTo', control: pt(6, 8), to: pt(8, 8) },
    ]);
    expect(commands('M 0 0 T 3 3')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'quadTo', control: pt(0, 0), to: pt(3, 3) },
    ]);
  });

  it('parses Z (and lowercase z) as close', () => {
    expect(commands('M 1 1 L 2 2 Z')).toEqual([
      { type: 'moveTo', to: pt(1, 1) },
      { type: 'lineTo', to: pt(2, 2) },
      { type: 'close' },
    ]);
    expect(commands('M 1 1 L 2 2 z')).toHaveLength(3);
  });

  it('parses absolute and relative arcs with rotation and flags', () => {
    expect(commands('M 0 0 A 5 5 0 0 1 10 0')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      {
        type: 'arcTo',
        rx: 5,
        ry: 5,
        rotationDeg: 0,
        largeArc: false,
        sweep: true,
        to: pt(10, 0),
      },
    ]);
    expect(commands('M 1 1 a 5 3 30 1 0 10 -1')).toEqual([
      { type: 'moveTo', to: pt(1, 1) },
      {
        type: 'arcTo',
        rx: 5,
        ry: 3,
        rotationDeg: 30,
        largeArc: true,
        sweep: false,
        to: pt(11, 0),
      },
    ]);
  });

  it('arc flags lex as single digits with optional separators: "0110" -> flags 0,1 then x=10 (§8.3.9 BNF)', () => {
    // Optimized exports emit exactly this compaction; a number-oriented lexer
    // would misread 0110 as one integer and lose the arc.
    expect(commands('M 0 0 a 5 5 0 0110 5')).toEqual([
      { type: 'moveTo', to: pt(0, 0) },
      { type: 'arcTo', rx: 5, ry: 5, rotationDeg: 0, largeArc: false, sweep: true, to: pt(10, 5) },
    ]);
  });

  it('lexes greedily like the spec’s own examples: "M 100-200" and "M 0.6.5" (§8.3.9)', () => {
    expect(commands('M 100-200')).toEqual([{ type: 'moveTo', to: pt(100, -200) }]);
    expect(commands('M 0.6.5')).toEqual([{ type: 'moveTo', to: pt(0.6, 0.5) }]);
  });

  it('accepts exponents and leading dots, and comma/space chaos', () => {
    expect(commands('M 1e1 2e-1')).toEqual([{ type: 'moveTo', to: pt(10, 0.2) }]);
    expect(commands('M .5-.5')).toEqual([{ type: 'moveTo', to: pt(0.5, -0.5) }]);
    expect(commands('M10,10L20,20l5,5z')).toEqual([
      { type: 'moveTo', to: pt(10, 10) },
      { type: 'lineTo', to: pt(20, 20) },
      { type: 'lineTo', to: pt(25, 25) },
      { type: 'close' },
    ]);
  });

  it('accepts newlines inside path data (§8.3.1)', () => {
    expect(commands('M 1 1\nL 2 2')).toEqual([{ type: 'moveTo', to: pt(1, 1) }, { type: 'lineTo', to: pt(2, 2) }]);
  });
});

describe('parsePath — degenerate and invalid input', () => {
  it('empty and whitespace-only d parse to zero commands (§8.3.9: not an error)', () => {
    expect(commands('')).toEqual([]);
    expect(commands('   \n\t ')).toEqual([]);
  });

  it('a lone moveto parses to a single command', () => {
    expect(commands('M 5 5')).toEqual([{ type: 'moveTo', to: pt(5, 5) }]);
  });

  const badPaths = ['M 10', 'M 1 2 L 1 2 3', 'M 0 0 C 1 2', 'M 0 0 A 5 5 0 0', 'L 1 2'];
  for (const d of badPaths) {
    it(`rejects unbalanced/garbage data: ${JSON.stringify(d)}`, () => {
      const r = parsePath(d);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.length).toBeGreaterThan(0);
        expect(r.position).toBeGreaterThanOrEqual(0);
        expect(r.position).toBeLessThanOrEqual(d.length);
      }
    });
  }

  it('a path that does not start with moveto is an error (§8.3.2)', () => {
    // "L 1 2" is covered above; "Z" alone is the same rule.
    expect(parsePath('Z').ok).toBe(false);
  });

  it('reports the character position of an unknown command letter', () => {
    const r = parsePath('M 0 0 X 5 5');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.position).toBe(6); // index of 'X'
  });
});

describe('arcToCenterParameterization — W3C F.6.5/F.6.6 goldens', () => {
  const CLOSE = 1e-6;

  it('quarter circle sweep=1: (0,0)->(5,5) r=5 has center (0,5), start -90°, sweep +90°', () => {
    const r = arcToCenterParameterization(pt(0, 0), pt(5, 5), 5, 5, 0, false, true);
    expect(r).not.toBeNull();
    if (!r) throw new Error('unreachable');
    expect(r.center.x).toBeCloseTo(0, 9);
    expect(r.center.y).toBeCloseTo(5, 9);
    expect(r.rx).toBeCloseTo(5, 12);
    expect(r.ry).toBeCloseTo(5, 12);
    expect(r.rotationDeg).toBe(0);
    expect(r.startAngle).toBeCloseTo(-Math.PI / 2, 9);
    expect(r.sweepAngle).toBeCloseTo(Math.PI / 2, 9);
  });

  it('quarter circle sweep=0: center (5,0), start 180°, sweep -90° (sweep sign follows the flag)', () => {
    const r = arcToCenterParameterization(pt(0, 0), pt(5, 5), 5, 5, 0, false, false);
    expect(r).not.toBeNull();
    if (!r) throw new Error('unreachable');
    expect(r.center.x).toBeCloseTo(5, 9);
    expect(r.center.y).toBeCloseTo(0, 9);
    expect(r.startAngle).toBeCloseTo(Math.PI, 9);
    expect(r.sweepAngle).toBeCloseTo(-Math.PI / 2, 9);
  });

  it('the four flag combinations on (0,0)->(6,0) r=5 pick the four different arcs', () => {
    // Hand-check: chord 6 with r=5 puts the two circle centers at (3,±4);
    // span is ±2·asin(3/5) for small arcs, ±(2π − that) for large ones.
    const SMALL = 2 * Math.asin(0.6); // 1.2870022175865687
    const LARGE = 2 * Math.PI - SMALL; // 4.996183089593018
    const START_LOWER = Math.atan2(0.8, -0.6); // 2.214297... (center (3,-4))
    const START_UPPER = -START_LOWER; // (center (3,4))

    const s1l0 = arcToCenterParameterization(pt(0, 0), pt(6, 0), 5, 5, 0, false, true);
    expect(s1l0?.center.x).toBeCloseTo(3, CLOSE);
    expect(s1l0?.center.y).toBeCloseTo(4, CLOSE); // sweep=1 small arc lives on the lower-center circle
    expect(s1l0?.startAngle).toBeCloseTo(START_UPPER, CLOSE);
    expect(s1l0?.sweepAngle).toBeCloseTo(SMALL, CLOSE);

    const s0l0 = arcToCenterParameterization(pt(0, 0), pt(6, 0), 5, 5, 0, false, false);
    expect(s0l0?.center.y).toBeCloseTo(-4, CLOSE);
    expect(s0l0?.sweepAngle).toBeCloseTo(-SMALL, CLOSE);

    const s1l1 = arcToCenterParameterization(pt(0, 0), pt(6, 0), 5, 5, 0, true, true);
    expect(s1l1?.center.y).toBeCloseTo(-4, CLOSE);
    expect(s1l1?.startAngle).toBeCloseTo(START_LOWER, CLOSE);
    expect(s1l1?.sweepAngle).toBeCloseTo(LARGE, CLOSE);

    const s0l1 = arcToCenterParameterization(pt(0, 0), pt(6, 0), 5, 5, 0, true, false);
    expect(s0l1?.center.y).toBeCloseTo(4, CLOSE);
    expect(s0l1?.sweepAngle).toBeCloseTo(-LARGE, CLOSE);
  });

  it('scales too-small radii up (F.6.6): (0,0)->(10,0) with rx=ry=1 becomes the half circle r=5', () => {
    const r = arcToCenterParameterization(pt(0, 0), pt(10, 0), 1, 1, 0, false, true);
    expect(r).not.toBeNull();
    if (!r) throw new Error('unreachable');
    expect(r.rx).toBeCloseTo(5, 9);
    expect(r.ry).toBeCloseTo(5, 9);
    expect(r.center.x).toBeCloseTo(5, 9);
    expect(r.center.y).toBeCloseTo(0, 9);
    expect(r.startAngle).toBeCloseTo(Math.PI, 9);
    expect(r.sweepAngle).toBeCloseTo(Math.PI, 9);
  });

  it('returns null for the degenerate cases: zero radii and identical endpoints', () => {
    // F.6: a zero radius means the arc degenerates to a straight line;
    // identical endpoints mean the arc is omitted entirely (§8.3.8).
    expect(arcToCenterParameterization(pt(0, 0), pt(10, 0), 0, 5, 0, false, true)).toBeNull();
    expect(arcToCenterParameterization(pt(0, 0), pt(10, 0), 5, 0, 0, false, true)).toBeNull();
    expect(arcToCenterParameterization(pt(3, 3), pt(3, 3), 5, 5, 0, true, true)).toBeNull();
  });

  it('converts a rotated elliptical arc (rx=5 ry=3 rot=30°) — golden from the W3C pseudocode', () => {
    const r = arcToCenterParameterization(pt(0, 0), pt(6, 0), 5, 3, 30, false, true);
    expect(r).not.toBeNull();
    if (!r) throw new Error('unreachable');
    expect(r.center.x).toBeCloseTo(4.33128047094055, 6);
    expect(r.center.y).toBeCloseTo(2.49799919935936, 6);
    expect(r.rx).toBeCloseTo(5, 9);
    expect(r.ry).toBeCloseTo(3, 9);
    expect(r.rotationDeg).toBeCloseTo(30, 9);
    expect(r.startAngle).toBeCloseTo(3.140822830116463, 6);
    expect(r.sweepAngle).toBeCloseTo(1.6108070011488849, 6);
    // both endpoints lie exactly on the rotated ellipse around that center
    for (const p of [pt(0, 0), pt(6, 0)]) {
      const dx = p.x - r.center.x;
      const dy = p.y - r.center.y;
      const phi = -Math.PI / 6;
      const u = Math.cos(phi) * dx - Math.sin(phi) * dy;
      const v = Math.sin(phi) * dx + Math.cos(phi) * dy;
      expect((u * u) / 25 + (v * v) / 9).toBeCloseTo(1, 9);
    }
  });
});

describe('samplePath — polylines per subpath', () => {
  it('straight segments pass through exactly — no sampling noise', () => {
    const points = sampleOne('M 1 2 L 3 4 H 5 V 6', 0.01);
    expect(points).toEqual([pt(1, 2), pt(3, 4), pt(5, 4), pt(5, 6)]);
  });

  it('each moveto starts a new polyline', () => {
    const subs = samplePath(commands('M 1 1 L 2 2 M 5 5 L 6 6'), { tolerance: 0.01 });
    expect(subs).toEqual([
      [pt(1, 1), pt(2, 2)],
      [pt(5, 5), pt(6, 6)],
    ]);
  });

  it('Z closes the polyline with an exact copy of the subpath start', () => {
    expect(sampleOne('M 1 1 L 3 1 L 1 3 Z', 0.01)).toEqual([pt(1, 1), pt(3, 1), pt(1, 3), pt(1, 1)]);
  });

  it('Z at the subpath start does not duplicate the point', () => {
    expect(sampleOne('M 1 1 L 3 1 L 1 1 Z', 0.01)).toEqual([pt(1, 1), pt(3, 1), pt(1, 1)]);
  });

  it('drawing after Z continues from the closed point in a NEW subpath (§8.3.3)', () => {
    const subs = samplePath(commands('M 1 1 L 2 2 Z L 3 3'), { tolerance: 0.01 });
    expect(subs).toEqual([
      [pt(1, 1), pt(2, 2), pt(1, 1)],
      [pt(1, 1), pt(3, 3)],
    ]);
  });

  it('a path with only a moveto produces no polylines', () => {
    expect(samplePath(commands('M 5 5'), { tolerance: 0.01 })).toEqual([]);
  });

  it('a lone moveto between draws disappears without splitting the polyline', () => {
    expect(samplePath(commands('M 1 1 L 2 2 M 9 9'), { tolerance: 0.01 })).toEqual([[pt(1, 1), pt(2, 2)]]);
  });

  it('zero-length lines collapse — no consecutive duplicate points reach the planner', () => {
    expect(sampleOne('M 0 0 L 0 0 L 5 0', 0.01)).toEqual([pt(0, 0), pt(5, 0)]);
  });

  it('a curve that is already straight samples to exactly its two endpoints', () => {
    // A tolerance-based adaptive sampler has nothing to subdivide here; one
    // that subdivides uniformly would waste every stroke. This pin is
    // deliberate (see report): sampling must be flatness-driven.
    expect(sampleOne('M 0 0 C 0 0 10 0 10 0', 0.01)).toEqual([pt(0, 0), pt(10, 0)]);
  });
});

describe('samplePath — tolerance semantics and the convergence property', () => {

  it('quarter-circle arc: endpoints exact, on-circle, and every true point within tolerance', () => {
    const points = sampleOne('M 0 0 A 5 5 0 0 1 5 5', 0.1);
    expect(points[0]).toEqual(pt(0, 0));
    expect(points[points.length - 1]).toEqual(pt(5, 5));
    const center = pt(0, 5);
    for (const p of points) {
      expect(Math.hypot(p.x - center.x, p.y - center.y)).toBeCloseTo(5, 6);
    }
    const curve = (t: number) => arcPoint(center, 5, 5, 0, -Math.PI / 2, Math.PI / 2, t);
    expect(maxCurveToPolylineDistance(curve, points, 1000)).toBeLessThanOrEqual(0.1 + EPS);
  });

  it('arc with rx=0 is a straight line to the endpoint (F.6)', () => {
    expect(sampleOne('M 0 0 A 0 5 0 0 1 10 0', 0.01)).toEqual([pt(0, 0), pt(10, 0)]);
  });

  it('an arc with identical endpoints is omitted entirely (§8.3.8)', () => {
    expect(sampleOne('M 0 0 L 5 0 A 5 5 0 0 1 5 0 L 10 0', 0.01)).toEqual([pt(0, 0), pt(5, 0), pt(10, 0)]);
  });

  it('too-small arc radii are scaled up, not rejected (F.6.6): half circle of length 5π through (5,-5)', () => {
    const points = sampleOne('M 0 0 A 1 1 0 0 1 10 0', 0.05);
    expect(polylineLength(points)).toBeGreaterThan(Math.PI * 5 * 0.98);
    expect(polylineLength(points)).toBeLessThan(Math.PI * 5 * 1.02);
    expect(pointToPolylineDistance(pt(5, -5), points)).toBeLessThanOrEqual(0.05 + EPS); // over the top
    expect(pointToPolylineDistance(pt(5, 5), points)).toBeGreaterThan(0.5); // not under
  });

  it('the four flag combinations draw four different arcs (bulge side + length)', () => {
    // small arcs are ~6.435011 long, large ones ~24.980915 (r=5, span ±2·asin(3/5)).
    // The apex assertions are point-to-SEGMENT distances (the sagitta
    // guarantee): an apex need not be a sampled vertex.
    const smallLen = 10 * Math.asin(0.6); // 2·5·asin(0.6)
    const largeLen = Math.PI * 2 * 5 - smallLen;
    const tol = 0.05;

    const s1l0 = sampleOne('M 0 0 A 5 5 0 0 1 6 0', tol);
    expect(pointToPolylineDistance(pt(3, -1), s1l0)).toBeLessThanOrEqual(tol + EPS); // over the top
    expect(pointToPolylineDistance(pt(3, 1), s1l0)).toBeGreaterThan(0.5);
    expect(polylineLength(s1l0)).toBeGreaterThan(smallLen * 0.98);

    const s0l0 = sampleOne('M 0 0 A 5 5 0 0 0 6 0', tol);
    expect(pointToPolylineDistance(pt(3, 1), s0l0)).toBeLessThanOrEqual(tol + EPS); // under the bottom
    expect(pointToPolylineDistance(pt(3, -1), s0l0)).toBeGreaterThan(0.5);
    expect(polylineLength(s0l0)).toBeGreaterThan(smallLen * 0.98);

    const s1l1 = sampleOne('M 0 0 A 5 5 0 1 1 6 0', tol);
    expect(pointToPolylineDistance(pt(3, -9), s1l1)).toBeLessThanOrEqual(tol + EPS); // far over the top
    expect(pointToPolylineDistance(pt(3, 1), s1l1)).toBeGreaterThan(0.5);
    expect(polylineLength(s1l1)).toBeGreaterThan(largeLen * 0.98);

    const s0l1 = sampleOne('M 0 0 A 5 5 0 1 0 6 0', tol);
    expect(pointToPolylineDistance(pt(3, 9), s0l1)).toBeLessThanOrEqual(tol + EPS); // far under the bottom
    expect(pointToPolylineDistance(pt(3, -1), s0l1)).toBeGreaterThan(0.5);
    expect(polylineLength(s0l1)).toBeGreaterThan(largeLen * 0.98);
  });

  it('rotated elliptical arcs sample onto the rotated ellipse', () => {
    const center = arcToCenterParameterization(pt(0, 0), pt(6, 0), 5, 3, 30, false, true);
    expect(center).not.toBeNull();
    if (!center) throw new Error('unreachable');
    const points = sampleOne('M 0 0 A 5 3 30 0 1 6 0', 0.05);
    expect(points[0]).toEqual(pt(0, 0));
    expect(points[points.length - 1]).toEqual(pt(6, 0));
    const phi = -Math.PI / 6;
    for (const p of points) {
      const dx = p.x - center.center.x;
      const dy = p.y - center.center.y;
      const u = Math.cos(phi) * dx - Math.sin(phi) * dy;
      const v = Math.sin(phi) * dx + Math.cos(phi) * dy;
      expect((u * u) / 25 + (v * v) / 9).toBeCloseTo(1, 6);
    }
    const curve = (t: number) =>
      arcPoint(center.center, center.rx, center.ry, center.rotationDeg, center.startAngle, center.sweepAngle, t);
    expect(maxCurveToPolylineDistance(curve, points, 1000)).toBeLessThanOrEqual(0.05 + EPS);
  });

  // The issue’s checklist item: sampled polyline length converges toward the
  // true length as tolerance shrinks. Reference lengths computed with
  // 10^5-segment uniform quadrature of the true curve (error < 10^-7 rel):
  //   quarter circle  2.5π = 7.853981634 (analytic)
  //   cubic wiggle    44.141603
  // Reference errors of a flatness sampler: ~0.6%/0.04%/0.003% (circle) and
  // ~0.2%/0.015%/0.001% (cubic) — the bands below leave ≥4x margin.
  const QUARTER = 2.5 * Math.PI;
  const CUBIC_REF = 44.141603;
  const wiggleCurve = (t: number) =>
    cubicPoint(pt(0, 0), pt(10, 30), pt(20, -10), pt(30, 20), t);

  it('length converges to the true quarter-circle length as tolerance shrinks', () => {
    const err010 = Math.abs(polylineLength(sampleOne('M 0 0 A 5 5 0 0 1 5 5', 0.1)) - QUARTER);
    const err001 = Math.abs(polylineLength(sampleOne('M 0 0 A 5 5 0 0 1 5 5', 0.01)) - QUARTER);
    const err0001 = Math.abs(polylineLength(sampleOne('M 0 0 A 5 5 0 0 1 5 5', 0.001)) - QUARTER);
    expect(err010).toBeLessThanOrEqual(QUARTER * 0.03);
    expect(err001).toBeLessThanOrEqual(QUARTER * 0.0075);
    expect(err0001).toBeLessThanOrEqual(QUARTER * 0.003);
    expect(err0001).toBeLessThanOrEqual(err001);
    expect(err001).toBeLessThanOrEqual(err010);
  });

  it('length converges to the true cubic length as tolerance shrinks', () => {
    const d = 'M 0 0 C 10 30 20 -10 30 20';
    const p010 = sampleOne(d, 0.1);
    const p001 = sampleOne(d, 0.01);
    const p0001 = sampleOne(d, 0.001);
    expect(p010[0]).toEqual(pt(0, 0));
    expect(p010[p010.length - 1]).toEqual(pt(30, 20));
    const err010 = Math.abs(polylineLength(p010) - CUBIC_REF);
    const err001 = Math.abs(polylineLength(p001) - CUBIC_REF);
    const err0001 = Math.abs(polylineLength(p0001) - CUBIC_REF);
    expect(err010).toBeLessThanOrEqual(CUBIC_REF * 0.01);
    expect(err001).toBeLessThanOrEqual(CUBIC_REF * 0.0025);
    expect(err0001).toBeLessThanOrEqual(CUBIC_REF * 0.001);
    expect(err0001).toBeLessThanOrEqual(err001);
    expect(err001).toBeLessThanOrEqual(err010);
    // tolerance semantics: every point of the true cubic is within tolerance
    // of the sampled polyline at that tolerance.
    expect(maxCurveToPolylineDistance(wiggleCurve, p001, 1000)).toBeLessThanOrEqual(0.01 + EPS);
  });

  it('quadratic Béziers sample within tolerance and land their endpoints exactly', () => {
    const d = 'M 0 0 Q 30 -20 30 20';
    const points = sampleOne(d, 0.01);
    expect(points[0]).toEqual(pt(0, 0));
    expect(points[points.length - 1]).toEqual(pt(30, 20));
    const curve = (t: number) => quadPoint(pt(0, 0), pt(30, -20), pt(30, 20), t);
    expect(maxCurveToPolylineDistance(curve, points, 1000)).toBeLessThanOrEqual(0.01 + EPS);
    // true length (10^5-sample reference): 51.370684
    expect(Math.abs(polylineLength(points) - 51.370684)).toBeLessThanOrEqual(51.370684 * 0.005);
    // the control point is never on the curve — sampled points stay away from it
    expect(pointToPolylineDistance(pt(30, -20), points)).toBeGreaterThan(5);
  });
});
