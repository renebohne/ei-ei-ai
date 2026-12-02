/**
 * SVG 1.1 basic shapes → outlines (issue 019) — pure functions, no DOM.
 *
 * Pinned to chapter 9 (https://www.w3.org/TR/SVG11/shapes.html):
 * - rect: the spec's own path decomposition (§9.2) — start at (x+rx,y),
 *   run clockwise, corner arcs are ellipses of radii (rx,ry) with sweep
 *   flag 1, closed. Effective radii follow the §9.2 algorithm: an unset
 *   rx takes ry (and vice versa), invalid (e.g. negative) values are
 *   treated as unset, then rx clamps to width/2 and ry to height/2.
 *   Rounded corners are APPROXIMATED by arc sampling at the same
 *   tolerance — the spec itself maps them to arc commands.
 * - circle/ellipse: start at the 3 o'clock point (§9.3/§9.4), closed.
 *   Direction is not pinned; we draw screen-clockwise (sweep 1).
 * - zero width/height/radius disables rendering; negative values are
 *   spec errors. Both mean "no drawable geometry" here (null); the
 *   import layer decides which to report as empty vs invalid.
 * - polyline/polygon with an odd coordinate count are spec errors
 *   (§9.6/§9.7) — null. Polygon closes with an exact copy of the first
 *   point, without duplicating it when the input already ends there.
 *
 * The heavy lifting (arc sampling, dedup, closure) reuses `samplePath`,
 * which keeps one flatness implementation for the whole pipeline.
 */

import { samplePath } from './path.js';
import type { PathCommand } from './path.js';
import type { Point, ToleranceOptions } from './types.js';

export interface RectSpec {
  x: number;
  y: number;
  width: number;
  height: number;
  rx?: number;
  ry?: number;
}

export interface CircleSpec {
  cx: number;
  cy: number;
  r: number;
}

export interface EllipseSpec {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface LineSpec {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Run the command list through the sampler and return its one subpath. */
function sampleOutline(commands: PathCommand[], options: ToleranceOptions): Point[] | null {
  const subs = samplePath(commands, options);
  return subs.length > 0 ? subs[0] : null;
}

function arcCorner(
  rx: number,
  ry: number,
  to: Point,
): { type: 'arcTo'; rx: number; ry: number; rotationDeg: number; largeArc: boolean; sweep: boolean; to: Point } {
  return { type: 'arcTo', rx, ry, rotationDeg: 0, largeArc: false, sweep: true, to };
}

/**
 * Rect outline per the §9.2 decomposition, or null when nothing is
 * drawable (non-positive width or height).
 */
export function rectOutline(spec: RectSpec, options: ToleranceOptions): Point[] | null {
  const { x, y, width, height } = spec;
  if (!(width > 0) || !(height > 0)) return null;

  // §9.2 effective radii: invalid (negative or non-finite) means unset;
  // an unset rx takes ry and vice versa; then clamp to half the extent.
  const validRx = spec.rx !== undefined && Number.isFinite(spec.rx) && spec.rx >= 0 ? spec.rx : undefined;
  const validRy = spec.ry !== undefined && Number.isFinite(spec.ry) && spec.ry >= 0 ? spec.ry : undefined;
  const rx = Math.min(validRx ?? validRy ?? 0, width / 2);
  const ry = Math.min(validRy ?? validRx ?? 0, height / 2);

  // §9.2 rounded-rect path decomposition, clockwise from (x+rx, y).
  // With rx = ry = 0 every corner arc degenerates into a zero-length
  // line that the sampler's duplicate rule collapses — the sharp case
  // comes out as exactly the four corners.
  const start: Point = { x: x + rx, y };
  const commands: PathCommand[] = [
    { type: 'moveTo', to: start },
    { type: 'lineTo', to: { x: x + width - rx, y } },
    arcCorner(rx, ry, { x: x + width, y: y + ry }),
    { type: 'lineTo', to: { x: x + width, y: y + height - ry } },
    arcCorner(rx, ry, { x: x + width - rx, y: y + height }),
    { type: 'lineTo', to: { x: x + rx, y: y + height } },
    arcCorner(rx, ry, { x, y: y + height - ry }),
    { type: 'lineTo', to: { x, y: y + ry } },
    arcCorner(rx, ry, start),
    { type: 'close' },
  ];
  return sampleOutline(commands, options);
}

/** Circle outline from the 3 o'clock point, closed; null for r ≤ 0. */
export function circleOutline(spec: CircleSpec, options: ToleranceOptions): Point[] | null {
  return ellipseOutline({ cx: spec.cx, cy: spec.cy, rx: spec.r, ry: spec.r }, options);
}

/** Ellipse outline from the 3 o'clock point, closed; null for rx/ry ≤ 0. */
export function ellipseOutline(spec: EllipseSpec, options: ToleranceOptions): Point[] | null {
  const { cx, cy, rx, ry } = spec;
  if (!(rx > 0) || !(ry > 0)) return null;
  // A full ellipse is two half arcs — one arc command cannot express a
  // full turn (identical endpoints are omitted, §8.3.8).
  const start: Point = { x: cx + rx, y: cy };
  const opposite: Point = { x: cx - rx, y: cy };
  const commands: PathCommand[] = [
    { type: 'moveTo', to: start },
    { type: 'arcTo', rx, ry, rotationDeg: 0, largeArc: false, sweep: true, to: opposite },
    { type: 'arcTo', rx, ry, rotationDeg: 0, largeArc: false, sweep: true, to: start },
    { type: 'close' },
  ];
  return sampleOutline(commands, options);
}

/**
 * A line is exactly its two endpoints; a zero-length line is a dot —
 * not a pen-down stroke — so it has no drawable geometry (null).
 */
export function lineSegment(spec: LineSpec): Point[] | null {
  const a: Point = { x: spec.x1, y: spec.y1 };
  const b: Point = { x: spec.x2, y: spec.y2 };
  if (a.x === b.x && a.y === b.y) return null;
  return [a, b];
}

/**
 * Polyline from a flat coordinate list [x0,y0,x1,y1,...]. Fewer than two
 * points, an odd count, or nothing at all is no drawable geometry —
 * null (the §9.6 error cases; the import layer decides the wording).
 */
export function polylineFromCoords(coords: readonly number[]): Point[] | null {
  if (coords.length < 4 || coords.length % 2 !== 0) return null;
  const points: Point[] = [];
  for (let i = 0; i < coords.length; i += 2) {
    points.push({ x: coords[i], y: coords[i + 1] });
  }
  return points;
}

/**
 * Polygon from a flat coordinate list — the polyline plus an exact
 * closing copy of the first point (§9.7 path mapping ends in
 * closepath), never a duplicate when the input already ends there.
 */
export function polygonFromCoords(coords: readonly number[]): Point[] | null {
  const open = polylineFromCoords(coords);
  if (open === null) return null;
  const first = open[0];
  const last = open[open.length - 1];
  if (first.x !== last.x || first.y !== last.y) {
    open.push({ x: first.x, y: first.y });
  }
  return open;
}
