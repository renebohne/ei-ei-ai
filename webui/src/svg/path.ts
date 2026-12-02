/**
 * SVG 1.1 path layer (issue 019) — pure functions, no DOM, and
 * deliberately no `getPointAtLength`/`getTotalLength` (unavailable in
 * test DOMs and non-deterministic across engines anyway).
 *
 * `parsePath` implements the §8.3 grammar:
 * - a path must begin with a moveto (§8.3.2), otherwise the parse fails;
 * - extra coordinate pairs after M are implicit LINETOs (relative after
 *   m), every other command repeats its full argument tuple (§8.3.1);
 * - lexing is greedy (§8.3.9: "M 100-200", "M 0.6.5", exponents);
 * - arc flags are single digits with optional separators ("0110" →
 *   flags 0,1 then the number 10 — compact optimizer output);
 * - an empty d is NOT an error (§8.3.9) — zero commands, the import
 *   layer reports it as an empty element;
 * - unbalanced/garbage data fails the whole path: a plotter silently
 *   drawing a DIFFERENT shape than the artist sees is the worst outcome.
 *
 * Output is absolute commands with H/V folded into lineTos and S/T
 * reflections applied. Arc conversion follows the W3C implementation
 * notes F.6.5/F.6.6 (endpoint → center parameterization, radii scaled
 * up when too small, zero radii and coincident endpoints degenerate).
 *
 * `samplePath` flattens to polylines, one per pen-down subpath.
 * Tolerance is the sagitta: the max deviation between the true curve and
 * its chords. Subdivision is flatness-driven — a curve that is already
 * straight samples to exactly its two endpoints.
 */

import { scanNumber } from './matrix.js';
import type { Point, ToleranceOptions } from './types.js';

export type PathCommand =
  | { type: 'moveTo'; to: Point }
  | { type: 'lineTo'; to: Point }
  | { type: 'curveTo'; control1: Point; control2: Point; to: Point }
  | { type: 'quadTo'; control: Point; to: Point }
  | {
      type: 'arcTo';
      rx: number;
      ry: number;
      rotationDeg: number;
      largeArc: boolean;
      sweep: boolean;
      to: Point;
    }
  | { type: 'close' };

export type PathParseResult =
  | { readonly ok: true; readonly commands: PathCommand[] }
  | { readonly ok: false; readonly error: string; readonly position: number };

/** Endpoint → center arc conversion (W3C F.6.5/F.6.6). Angles in radians. */
export interface ArcCenterParameterization {
  center: Point;
  rx: number;
  ry: number;
  rotationDeg: number;
  startAngle: number;
  sweepAngle: number;
}

const WS = ' \t\r\n\f';

/** Beyond this subdivision depth a curve is accepted as flat (float noise guard). */
const MAX_DEPTH = 24;

function isNumberStart(c: string | undefined): boolean {
  return c !== undefined && (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9'));
}

function isCommandLetter(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

/**
 * Convert an elliptical-arc endpoint parameterization to the center form.
 *
 * W3C "Implementation Notes" F.6.5 with the F.6.6 radii correction:
 * radii too small for the chord are scaled UP (not rejected). Returns
 * null for the two degenerate cases — zero radii (the arc degenerates
 * to a straight line, F.6 step 2) and identical endpoints (the arc is
 * omitted entirely, §8.3.8).
 */
export function arcToCenterParameterization(
  from: Point,
  to: Point,
  rx: number,
  ry: number,
  rotationDeg: number,
  largeArc: boolean,
  sweep: boolean,
): ArcCenterParameterization | null {
  // Negative radii are absolute-valued (F.6 step 2); zero means degenerate.
  const Rx = Math.abs(rx);
  const Ry = Math.abs(ry);
  if (Rx === 0 || Ry === 0) return null;
  if (from.x === to.x && from.y === to.y) return null;

  const phi = (rotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  // Step 1: transform so the ellipse becomes a circle (x1', y1').
  const dx2 = (from.x - to.x) / 2;
  const dy2 = (from.y - to.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // Step 2 (F.6.6): scale the radii up if they cannot reach the chord.
  let radiusX = Rx;
  let radiusY = Ry;
  const lambda = (x1p * x1p) / (radiusX * radiusX) + (y1p * y1p) / (radiusY * radiusY);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    radiusX *= s;
    radiusY *= s;
  }

  // Step 3: center in the transformed frame.
  const numerator =
    radiusX * radiusX * radiusY * radiusY -
    radiusX * radiusX * y1p * y1p -
    radiusY * radiusY * x1p * x1p;
  const denominator = radiusX * radiusX * y1p * y1p + radiusY * radiusY * x1p * x1p;
  const co =
    Math.sqrt(Math.max(0, numerator) / denominator) * (largeArc === sweep ? -1 : 1);
  const cxp = (co * radiusX * y1p) / radiusY;
  const cyp = (-co * radiusY * x1p) / radiusX;

  // Step 4: center back in the original frame.
  const cx = cosPhi * cxp - sinPhi * cyp + (from.x + to.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (from.y + to.y) / 2;

  // Step 5: start and sweep angles.
  const startAngle = Math.atan2((y1p - cyp) / radiusY, (x1p - cxp) / radiusX);
  const endAngle = Math.atan2((-y1p - cyp) / radiusY, (-x1p - cxp) / radiusX);
  let sweepAngle = endAngle - startAngle;
  if (!sweep && sweepAngle > 0) sweepAngle -= 2 * Math.PI;
  else if (sweep && sweepAngle < 0) sweepAngle += 2 * Math.PI;

  return {
    center: { x: cx, y: cy },
    rx: radiusX,
    ry: radiusY,
    rotationDeg,
    startAngle,
    sweepAngle,
  };
}

/** One elliptical-arc argument tuple: radii, rotation, flags, endpoint. */
interface ArcTuple {
  rx: number;
  ry: number;
  rotationDeg: number;
  largeArc: boolean;
  sweep: boolean;
  x: number;
  y: number;
}

/**
 * Parse the `d` attribute grammar (§8.3). Total: returns a result union,
 * never throws. Zero commands for empty/whitespace input (§8.3.9).
 */
export function parsePath(d: string): PathParseResult {
  const n = d.length;
  const commands: PathCommand[] = [];
  let i = 0;
  let cur: Point = { x: 0, y: 0 };
  let subpathStart: Point = { x: 0, y: 0 };
  let relative = false;
  let prevKind: 'cubic' | 'quad' | 'other' = 'other';
  let lastCubicControl2: Point = { x: 0, y: 0 };
  let lastQuadControl: Point = { x: 0, y: 0 };

  const fail = (error: string, position: number): PathParseResult => ({
    ok: false,
    error,
    position: Math.max(0, Math.min(position, n)),
  });
  const skipWsp = (): void => {
    while (i < n && WS.includes(d[i])) i++;
  };
  const skipCommaWsp = (): void => {
    skipWsp();
    if (i < n && d[i] === ',') {
      i++;
      skipWsp();
    }
  };
  const readNumber = (): number | null => {
    const scanned = scanNumber(d, i);
    if (scanned === null) return null;
    i = scanned.next;
    return scanned.value;
  };
  // A coordinate pair: the separator between x and y is optional because
  // number lexing is greedy ("100-200" → 100,-200).
  const readCoordPair = (): Point | null => {
    const x = readNumber();
    if (x === null) return null;
    skipCommaWsp();
    const y = readNumber();
    if (y === null) return null;
    return { x, y };
  };
  const readCoordTriple = (): { a: Point; b: Point; c: Point } | null => {
    const a = readCoordPair();
    if (a === null) return null;
    skipCommaWsp();
    const b = readCoordPair();
    if (b === null) return null;
    skipCommaWsp();
    const c = readCoordPair();
    if (c === null) return null;
    return { a, b, c };
  };
  const readArcTuple = (): ArcTuple | null => {
    const rx = readNumber();
    if (rx === null) return null;
    skipCommaWsp();
    const ry = readNumber();
    if (ry === null) return null;
    skipCommaWsp();
    const rotationDeg = readNumber();
    if (rotationDeg === null) return null;
    // Flags are single digits; the separators around them are optional
    // (§8.3.9): "0110" → flags 0,1 then the number 10.
    skipCommaWsp();
    if (i >= n || (d[i] !== '0' && d[i] !== '1')) return null;
    const largeArc = d[i] === '1';
    i++;
    skipCommaWsp();
    if (i >= n || (d[i] !== '0' && d[i] !== '1')) return null;
    const sweep = d[i] === '1';
    i++;
    skipCommaWsp();
    const x = readNumber();
    if (x === null) return null;
    skipCommaWsp();
    const y = readNumber();
    if (y === null) return null;
    return { rx, ry, rotationDeg, largeArc, sweep, x, y };
  };
  /** After a full argument tuple: does another tuple follow? */
  const moreArgsFollow = (): boolean => {
    skipCommaWsp();
    return i < n && isNumberStart(d[i]);
  };
  const relativePoint = (raw: Point): Point =>
    relative ? { x: cur.x + raw.x, y: cur.y + raw.y } : raw;

  for (;;) {
    skipWsp();
    if (i >= n) break;
    const letter = d[i];
    if (!isCommandLetter(letter)) {
      return fail(`expected a path command letter at position ${i}`, i);
    }
    if (commands.length === 0 && letter !== 'M' && letter !== 'm') {
      return fail(`a path must begin with a moveto command, got "${letter}"`, i);
    }
    const letterPos = i;
    i++; // consume the letter
    const upper = letter.toUpperCase();
    relative = letter !== upper;
    skipCommaWsp(); // separator between the command letter and its first argument

    switch (upper) {
      case 'M': {
        const firstPair = readCoordPair();
        if (firstPair === null) return fail(`command "${letter}" needs a coordinate pair`, i);
        const start = relativePoint(firstPair);
        commands.push({ type: 'moveTo', to: start });
        cur = start;
        subpathStart = start;
        prevKind = 'other';
        // Extra pairs are implicit LINETOs (§8.3.2).
        while (moreArgsFollow()) {
          const pair = readCoordPair();
          if (pair === null) return fail(`incomplete coordinate pair after "${letter}"`, i);
          const to = relativePoint(pair);
          commands.push({ type: 'lineTo', to });
          cur = to;
        }
        break;
      }
      case 'L': {
        const firstPair = readCoordPair();
        if (firstPair === null) return fail(`command "${letter}" needs a coordinate pair`, i);
        const firstTo = relativePoint(firstPair);
        commands.push({ type: 'lineTo', to: firstTo });
        cur = firstTo;
        while (moreArgsFollow()) {
          const pair = readCoordPair();
          if (pair === null) return fail(`incomplete coordinate pair after "${letter}"`, i);
          const to = relativePoint(pair);
          commands.push({ type: 'lineTo', to });
          cur = to;
        }
        prevKind = 'other';
        break;
      }
      case 'H':
      case 'V': {
        const first = readNumber();
        if (first === null) return fail(`command "${letter}" needs a coordinate`, i);
        const emit = (value: number): void => {
          const to =
            upper === 'H'
              ? { x: relative ? cur.x + value : value, y: cur.y }
              : { x: cur.x, y: relative ? cur.y + value : value };
          commands.push({ type: 'lineTo', to });
          cur = to;
        };
        emit(first);
        while (moreArgsFollow()) {
          const value = readNumber();
          if (value === null) return fail(`incomplete argument after "${letter}"`, i);
          emit(value);
        }
        prevKind = 'other';
        break;
      }
      case 'C': {
        const firstTriple = readCoordTriple();
        if (firstTriple === null) {
          return fail(`command "${letter}" needs three coordinate pairs`, i);
        }
        const emit = (t: { a: Point; b: Point; c: Point }): void => {
          const control1 = relativePoint(t.a);
          const control2 = relativePoint(t.b);
          const to = relativePoint(t.c);
          commands.push({ type: 'curveTo', control1, control2, to });
          lastCubicControl2 = control2;
          prevKind = 'cubic';
          cur = to;
        };
        emit(firstTriple);
        while (moreArgsFollow()) {
          const t = readCoordTriple();
          if (t === null) return fail(`incomplete argument list after "${letter}"`, i);
          emit(t);
        }
        break;
      }
      case 'S': {
        const firstC2 = readCoordPair();
        if (firstC2 === null) return fail(`command "${letter}" needs two coordinate pairs`, i);
        skipCommaWsp();
        const firstTo = readCoordPair();
        if (firstTo === null) return fail(`command "${letter}" needs two coordinate pairs`, i);
        const emit = (c2raw: Point, toraw: Point): void => {
          const control2 = relativePoint(c2raw);
          const to = relativePoint(toraw);
          // Reflect the previous cubic's second control through the
          // current point; without a preceding curve use the point itself.
          const control1 =
            prevKind === 'cubic'
              ? { x: 2 * cur.x - lastCubicControl2.x, y: 2 * cur.y - lastCubicControl2.y }
              : { x: cur.x, y: cur.y };
          commands.push({ type: 'curveTo', control1, control2, to });
          lastCubicControl2 = control2;
          prevKind = 'cubic';
          cur = to;
        };
        emit(firstC2, firstTo);
        while (moreArgsFollow()) {
          const c2 = readCoordPair();
          if (c2 === null) return fail(`incomplete argument list after "${letter}"`, i);
          skipCommaWsp();
          const to = readCoordPair();
          if (to === null) return fail(`incomplete argument list after "${letter}"`, i);
          emit(c2, to);
        }
        break;
      }
      case 'Q': {
        const firstControl = readCoordPair();
        if (firstControl === null) return fail(`command "${letter}" needs two coordinate pairs`, i);
        skipCommaWsp();
        const firstTo = readCoordPair();
        if (firstTo === null) return fail(`command "${letter}" needs two coordinate pairs`, i);
        const emit = (craw: Point, toraw: Point): void => {
          const control = relativePoint(craw);
          const to = relativePoint(toraw);
          commands.push({ type: 'quadTo', control, to });
          lastQuadControl = control;
          prevKind = 'quad';
          cur = to;
        };
        emit(firstControl, firstTo);
        while (moreArgsFollow()) {
          const c = readCoordPair();
          if (c === null) return fail(`incomplete argument list after "${letter}"`, i);
          skipCommaWsp();
          const to = readCoordPair();
          if (to === null) return fail(`incomplete argument list after "${letter}"`, i);
          emit(c, to);
        }
        break;
      }
      case 'T': {
        const firstPair = readCoordPair();
        if (firstPair === null) return fail(`command "${letter}" needs a coordinate pair`, i);
        const emit = (raw: Point): void => {
          const to = relativePoint(raw);
          // Reflect the previous quadratic's control; without one use the
          // current point (§8.3.7).
          const control =
            prevKind === 'quad'
              ? { x: 2 * cur.x - lastQuadControl.x, y: 2 * cur.y - lastQuadControl.y }
              : { x: cur.x, y: cur.y };
          commands.push({ type: 'quadTo', control, to });
          lastQuadControl = control;
          prevKind = 'quad';
          cur = to;
        };
        emit(firstPair);
        while (moreArgsFollow()) {
          const pair = readCoordPair();
          if (pair === null) return fail(`incomplete argument list after "${letter}"`, i);
          emit(pair);
        }
        break;
      }
      case 'A': {
        const first = readArcTuple();
        if (first === null) return fail(`command "${letter}" needs an argument list`, i);
        const emit = (t: ArcTuple): void => {
          const to = relative ? { x: cur.x + t.x, y: cur.y + t.y } : { x: t.x, y: t.y };
          commands.push({
            type: 'arcTo',
            rx: t.rx,
            ry: t.ry,
            rotationDeg: t.rotationDeg,
            largeArc: t.largeArc,
            sweep: t.sweep,
            to,
          });
          cur = to;
        };
        emit(first);
        while (moreArgsFollow()) {
          const t = readArcTuple();
          if (t === null) return fail(`incomplete argument list after "${letter}"`, i);
          emit(t);
        }
        prevKind = 'other';
        break;
      }
      case 'Z': {
        commands.push({ type: 'close' });
        cur = subpathStart; // §8.3.3: the current point returns to the subpath start
        prevKind = 'other';
        break;
      }
      default:
        return fail(`unknown path command "${letter}"`, letterPos);
    }
  }

  return { ok: true, commands };
}

// ---------------------------------------------------------------------------
// Sampling: curves → polylines within the sagitta tolerance.
// ---------------------------------------------------------------------------

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Flatness of a cubic: the deviation of the curve from the chord is at
 * most (3/4)·max distance of the control points from the chord line (the
 * perpendicular component of B(t) is 3t(1-t)[(1-t)·d1 + t·d2]). The
 * projection guard additionally requires the control points to project
 * inside the chord segment — without it a self-crossing curve with
 * near-coincident endpoints could be accepted while its true deviation
 * from the SEGMENT (not the line) exceeds the tolerance.
 */
function cubicIsFlat(p0: Point, c1: Point, c2: Point, p3: Point, tolerance: number): boolean {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const chord2 = dx * dx + dy * dy;
  if (chord2 === 0) {
    return (
      0.75 *
        Math.max(
          Math.hypot(c1.x - p0.x, c1.y - p0.y),
          Math.hypot(c2.x - p0.x, c2.y - p0.y),
        ) <=
      tolerance
    );
  }
  const chord = Math.sqrt(chord2);
  const d1 = Math.abs(dx * (c1.y - p0.y) - dy * (c1.x - p0.x)) / chord;
  const d2 = Math.abs(dx * (c2.y - p0.y) - dy * (c2.x - p0.x)) / chord;
  if (0.75 * Math.max(d1, d2) > tolerance) return false;
  const t1 = ((c1.x - p0.x) * dx + (c1.y - p0.y) * dy) / chord2;
  const t2 = ((c2.x - p0.x) * dx + (c2.y - p0.y) * dy) / chord2;
  return t1 >= 0 && t1 <= 1 && t2 >= 0 && t2 <= 1;
}

/** Same idea for a quadratic (perpendicular component 2t(1-t)·d1). */
function quadIsFlat(p0: Point, c: Point, p2: Point, tolerance: number): boolean {
  const dx = p2.x - p0.x;
  const dy = p2.y - p0.y;
  const chord2 = dx * dx + dy * dy;
  if (chord2 === 0) {
    return 0.5 * Math.hypot(c.x - p0.x, c.y - p0.y) <= tolerance;
  }
  const chord = Math.sqrt(chord2);
  const d1 = Math.abs(dx * (c.y - p0.y) - dy * (c.x - p0.x)) / chord;
  if (0.5 * d1 > tolerance) return false;
  const t1 = ((c.x - p0.x) * dx + (c.y - p0.y) * dy) / chord2;
  return t1 >= 0 && t1 <= 1;
}

/** Append the interior points of a flat-enough cubic (endpoints excluded). */
function flattenCubic(
  p0: Point,
  c1: Point,
  c2: Point,
  p3: Point,
  tolerance: number,
  depth: number,
  out: Point[],
): void {
  if (depth >= MAX_DEPTH || cubicIsFlat(p0, c1, c2, p3, tolerance)) return;
  const l1 = midpoint(p0, c1);
  const m1 = midpoint(c1, c2);
  const r2 = midpoint(c2, p3);
  const l2 = midpoint(l1, m1);
  const r1 = midpoint(m1, r2);
  const m = midpoint(l2, r1); // the on-curve point at t = 0.5
  flattenCubic(p0, l1, l2, m, tolerance, depth + 1, out);
  out.push(m);
  flattenCubic(m, r1, r2, p3, tolerance, depth + 1, out);
}

function flattenQuad(p0: Point, c: Point, p2: Point, tolerance: number, depth: number, out: Point[]): void {
  if (depth >= MAX_DEPTH || quadIsFlat(p0, c, p2, tolerance)) return;
  const m1 = midpoint(p0, c);
  const m2 = midpoint(c, p2);
  const m = midpoint(m1, m2); // the on-curve point at t = 0.5
  flattenQuad(p0, m1, m, tolerance, depth + 1, out);
  out.push(m);
  flattenQuad(m, m2, p2, tolerance, depth + 1, out);
}

/**
 * Interior points of an arc, evenly spaced in the parameter angle so that
 * the sagitta r_max·(1 − cos(δ/2)) of every chord stays within tolerance
 * (conservative: the anisotropic scaling of the ellipse frame can only
 * shrink distances). Endpoints are the caller's exact `from`/`to`.
 */
function sampleArcInterior(arc: ArcCenterParameterization, tolerance: number): Point[] {
  const maxRadius = Math.max(arc.rx, arc.ry);
  const total = Math.abs(arc.sweepAngle);
  let step = 2 * Math.PI;
  if (tolerance < 2 * maxRadius) {
    step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / maxRadius)));
  }
  const segments = Math.max(1, Math.ceil(total / step));
  const phi = (arc.rotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const points: Point[] = [];
  for (let k = 1; k < segments; k++) {
    const angle = arc.startAngle + arc.sweepAngle * (k / segments);
    const ex = arc.rx * Math.cos(angle);
    const ey = arc.ry * Math.sin(angle);
    points.push({
      x: arc.center.x + cosPhi * ex - sinPhi * ey,
      y: arc.center.y + sinPhi * ex + cosPhi * ey,
    });
  }
  return points;
}

/**
 * Flatten parsed commands into polylines — one per pen-down subpath.
 *
 * - each moveto starts a new polyline (a moveto never drawn after is
 *   dropped, not an empty polyline);
 * - `close` appends an exact copy of the subpath start (no duplicate when
 *   the pen already sits there) and ends the subpath; drawing after a
 *   close continues from the close point in a NEW subpath (§8.3.3);
 * - consecutive duplicate points never reach the output;
 * - a straight curve samples to exactly its two endpoints.
 */
export function samplePath(commands: readonly PathCommand[], options: ToleranceOptions): Point[][] {
  const tolerance = Math.max(options.tolerance, 1e-9);
  const subs: Point[][] = [];
  // Held in an object so closures share it without TS's outer-scope flow
  // analysis collapsing the union (assignments inside closures are
  // invisible to it).
  const state: { open: Point[] | null } = { open: null };
  let cur: Point = { x: 0, y: 0 };
  let subpathStart: Point = { x: 0, y: 0 };

  const finalize = (): void => {
    if (state.open !== null && state.open.length >= 2) subs.push(state.open);
    state.open = null;
  };
  const drawPoints = (points: readonly Point[]): void => {
    if (state.open === null) state.open = [{ x: cur.x, y: cur.y }];
    for (const p of points) {
      const open = state.open;
      const last = open[open.length - 1];
      if (last.x === p.x && last.y === p.y) continue;
      open.push(p);
    }
  };

  for (const cmd of commands) {
    switch (cmd.type) {
      case 'moveTo':
        finalize();
        cur = cmd.to;
        subpathStart = cmd.to;
        break;
      case 'lineTo':
        drawPoints([cmd.to]);
        cur = cmd.to;
        break;
      case 'curveTo': {
        const interior: Point[] = [];
        flattenCubic(cur, cmd.control1, cmd.control2, cmd.to, tolerance, 0, interior);
        interior.push(cmd.to);
        drawPoints(interior);
        cur = cmd.to;
        break;
      }
      case 'quadTo': {
        const interior: Point[] = [];
        flattenQuad(cur, cmd.control, cmd.to, tolerance, 0, interior);
        interior.push(cmd.to);
        drawPoints(interior);
        cur = cmd.to;
        break;
      }
      case 'arcTo': {
        const center = arcToCenterParameterization(
          cur,
          cmd.to,
          cmd.rx,
          cmd.ry,
          cmd.rotationDeg,
          cmd.largeArc,
          cmd.sweep,
        );
        if (center === null) {
          // F.6: zero radii → straight line to the endpoint; identical
          // endpoints → omitted. Both reduce to "pen to the endpoint"
          // (the duplicate-endpoint case collapses via the dedup rule).
          drawPoints([cmd.to]);
          cur = cmd.to;
          break;
        }
        const interior = sampleArcInterior(center, tolerance);
        interior.push(cmd.to);
        drawPoints(interior);
        cur = cmd.to;
        break;
      }
      case 'close':
        if (state.open !== null) {
          const last = state.open[state.open.length - 1];
          if (last.x !== subpathStart.x || last.y !== subpathStart.y) {
            state.open.push({ x: subpathStart.x, y: subpathStart.y });
          }
          finalize();
        }
        cur = subpathStart;
        break;
    }
  }
  finalize();
  return subs;
}
