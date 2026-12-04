/**
 * SVG import — the entry point of the graphics pipeline (issue 019).
 *
 * DOMParser is used for DOCUMENT STRUCTURE ONLY (the walk); every
 * geometric decision lives in the pure layers (`matrix.ts`, `path.ts`,
 * `shapes.ts`). Production reads the parser from `globalThis` so the
 * same code runs against the browser's DOMParser and the test
 * environment's (happy-dom exposes it as a global; the package-level
 * ESM export is unusable).
 *
 * ## Unit convention — viewBox → object millimeters
 *
 * The root viewBox maps onto an `objectWidthMm`-wide band: uniform scale
 * s = objectWidthMm / viewBoxWidth, viewBox min-x/min-y → (0,0). Height
 * follows the aspect ratio — import does NOT letterbox (placement on
 * the physical object is the Map stage, plan §6.5 step 4). y stays DOWN
 * exactly as authored. No viewBox → the width attribute is the design
 * extent in user units ("Npx" is N units, "Nmm" converts at 96/25.4
 * units per mm — CSS mm). No viewBox and no usable width →
 * SvgImportError 'bad-viewbox'.
 *
 * stroke-width is in user units and scales by s only — element
 * transforms position geometry, they do not resize the pen.
 *
 * ## Paint resolution (CSS cascade order)
 *
 * stroke/stroke-width/fill resolve from the element's `style` attribute
 * first, then the presentation attribute, then the inherited value
 * (each ancestor level: style beats presentation). No stroke resolved
 * (absent everywhere or explicitly "none") → the shape imports with the
 * documented default strokeColor 'black' and strokeWidth 1·s and is
 * counted in `defaultStrokes` — unstroked shapes are never dropped
 * (their geometry feeds the 027 hatch engine). fill absent or "none" →
 * null (KNOWN v1 deviation from SVG's initial-black: treating every
 * stroke-art shape as filled-black would misrepresent the design).
 *
 * KNOWN v1 LIMITATION: `<style>` blocks and class= selectors are not
 * parsed. Geometry still imports, the stroke falls to the default, and
 * the `<style>` element itself is reported unsupported so the user sees
 * why.
 *
 * ## Structure walk
 *
 * Containers: svg (nested svg is TRANSPARENT — its x/y/width/viewBox
 * are ignored), g, a. Never-rendered-by-spec containers (defs, symbol,
 * title, desc, metadata) are silently ignored. Drawable: path, rect,
 * circle, ellipse, line, polyline, polygon. Everything else (text,
 * image, use, style, unknown tags) is reported 'unsupported' and its
 * subtree is not walked. An unparseable transform skips the element's
 * whole subtree ('invalid') — plotting geometry at a silently-wrong
 * position is worse than reporting the skip.
 */

import { applyMatrix, composeTransforms, parseTransform } from './matrix.js';
import type { Matrix } from './matrix.js';
import { parsePath, samplePath } from './path.js';
import {
  circleOutline,
  ellipseOutline,
  lineSegment,
  polygonFromCoords,
  polylineFromCoords,
  rectOutline,
} from './shapes.js';
import type { CircleSpec, EllipseSpec, LineSpec, RectSpec } from './shapes.js';
import type { Point } from './types.js';

/** Max curve-to-chord deviation in object millimeters (default 0.05). */
const DEFAULT_TOLERANCE_MM = 0.05;

/** Floor for the tolerance option — keeps sampling finite and sane. */
const MIN_TOLERANCE_MM = 1e-6;

export interface ImportOptions {
  /** Width of the physical drawing band the design maps onto, in mm. */
  objectWidthMm: number;
  /**
   * Max deviation between true curves and sampled polylines, in mm.
   * Default 0.05 — fine enough for pen plotting, coarse enough to keep
   * point counts low. Clamped to ≥ 1e-6.
   */
  tolerance?: number;
}

/** One pen-down stroke: points in object mm, plus its resolved paint. */
export interface SvgPolyline {
  points: Point[];
  /** Stroke color as authored ('none'/absent → the default 'black'). */
  strokeColor: string;
  /** Pen width in mm (user-unit width scaled by s; default 1·s). */
  strokeWidth: number;
  /** Resolved fill color, or null when absent/none — captured for 027. */
  fill: string | null;
}

/** Why an element produced no output. Never about paint. */
export type SkipReason = 'unsupported' | 'invalid' | 'empty';

/** An element type that produced no output, aggregated. */
export interface SkippedElement {
  tag: string;
  reason: SkipReason;
  count: number;
}

/** Shapes imported with the default stroke, aggregated by tag. */
export interface DefaultStrokeShape {
  tag: string;
  count: number;
}

export interface SvgImportResult {
  /** Pen-down strokes in document order, points in object mm. */
  polylines: SvgPolyline[];
  /** Elements that produced no output, sorted by tag then reason. */
  skipped: SkippedElement[];
  /** Shapes imported with the default 'black' stroke, sorted by tag. */
  defaultStrokes: DefaultStrokeShape[];
}

export type SvgImportErrorCode = 'xml-parse' | 'no-svg-root' | 'bad-viewbox';

/** Readable import failure — never silence a file the user cannot plot. */
export class SvgImportError extends Error {
  readonly code: SvgImportErrorCode;

  constructor(code: SvgImportErrorCode, message: string) {
    super(message);
    this.name = 'SvgImportError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// XML parsing (structure only)
// ---------------------------------------------------------------------------

/**
 * Parse the source as XML. happy-dom — like browsers — reports a
 * malformed document by embedding a <parsererror> element (sometimes
 * inside a fallback HTML document), so the whole document is scanned.
 * Whitespace-only and empty input land on the same path.
 */
function hasParserError(doc: Document): boolean {
  const root = doc.documentElement;
  if (!root) return false;
  const stack: Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (elementTag(el) === 'parsererror') return true;
    for (let i = 0; i < el.children.length; i += 1) {
      stack.push(el.children[i]);
    }
  }
  return false;
}

function parseXml(source: string): Document {
  const parser: typeof DOMParser | undefined = globalThis.DOMParser;
  if (parser === undefined) {
    throw new SvgImportError('xml-parse', 'SVG import: no XML DOMParser is available in this environment.');
  }
  const doc = new parser().parseFromString(source, 'image/svg+xml');
  if (hasParserError(doc)) {
    throw new SvgImportError(
      'xml-parse',
      'SVG import: could not parse the file as XML — the document is not well-formed.',
    );
  }
  return doc;
}

function elementTag(el: Element): string {
  return el.localName || el.tagName;
}

// ---------------------------------------------------------------------------
// Length/viewBox handling
// ---------------------------------------------------------------------------

const LENGTH_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(px|mm|cm|in|pt|pc)?$/i;

/**
 * An SVG <length> in user units: unitless and px are identity, the CSS
 * absolute units convert at 96 px per inch. Returns null for anything
 * unusable (percentages, font-relative units, garbage).
 */
function parseLengthUnits(raw: string): number | null {
  const match = LENGTH_RE.exec(raw.trim());
  if (match === null) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  switch (match[2]?.toLowerCase()) {
    case undefined:
    case '':
    case 'px':
      return value;
    case 'mm':
      return (value * 96) / 25.4;
    case 'cm':
      return (value * 960) / 25.4;
    case 'in':
      return value * 96;
    case 'pt':
      return (value * 96) / 72;
    case 'pc':
      return value * 16;
    default:
      return null;
  }
}

/**
 * Read a length attribute: undefined when absent, null when present but
 * unusable, the user-unit value otherwise.
 */
function readLength(el: Element, name: string): number | undefined | null {
  const raw = el.getAttribute(name);
  if (raw === null) return undefined;
  return parseLengthUnits(raw);
}

interface Mapping {
  /** user units → mm (viewBox scale; stroke width scales by this only). */
  s: number;
  /** Root transform: viewBox min → (0,0) plus the s scale. */
  matrix: Matrix;
}

function computeMapping(root: Element, options: ImportOptions): Mapping {
  const bad = (message: string): SvgImportError =>
    new SvgImportError('bad-viewbox', `SVG import: ${message}`);

  const objectWidthMm = options.objectWidthMm;
  if (!Number.isFinite(objectWidthMm) || objectWidthMm <= 0) {
    throw bad(`objectWidthMm must be a positive number, got ${objectWidthMm}.`);
  }

  let minX = 0;
  let minY = 0;
  let designWidth: number;

  const viewBox = root.getAttribute('viewBox');
  if (viewBox !== null) {
    const parts = viewBox.trim().split(/[\s,]+/).filter((p) => p.length > 0);
    if (parts.length !== 4) {
      throw bad(`the viewBox must have 4 numbers (min-x min-y width height), got ${parts.length}: "${viewBox}".`);
    }
    const nums = parts.map(Number);
    if (!nums.every((v) => Number.isFinite(v))) {
      throw bad(`the viewBox is not a list of numbers: "${viewBox}".`);
    }
    minX = nums[0];
    minY = nums[1];
    if (nums[2] <= 0 || nums[3] <= 0) {
      throw bad(`the viewBox width/height must be positive: "${viewBox}".`);
    }
    designWidth = nums[2];
  } else {
    const widthAttr = root.getAttribute('width');
    if (widthAttr === null) {
      throw bad('the SVG has no viewBox and no width attribute — there is nothing to scale with.');
    }
    const width = parseLengthUnits(widthAttr);
    if (width === null || width <= 0) {
      throw bad(`cannot use the width attribute "${widthAttr}" as the design width.`);
    }
    designWidth = width;
  }

  const s = objectWidthMm / designWidth;
  return { s, matrix: [s, 0, 0, s, -minX * s, -minY * s] };
}

// ---------------------------------------------------------------------------
// Paint resolution (CSS cascade: style attribute > presentation attribute
// > inherited, per ancestor level)
// ---------------------------------------------------------------------------

interface PaintContext {
  stroke: string | null;
  strokeWidth: number | null;
  fill: string | null;
}

const BASE_PAINT: PaintContext = { stroke: null, strokeWidth: null, fill: null };

/** Declarations of a `style` attribute, lowercased keys, last one wins. */
function parseStyleAttribute(raw: string | null): Map<string, string> {
  const declarations = new Map<string, string>();
  if (raw === null) return declarations;
  for (const chunk of raw.split(';')) {
    const colon = chunk.indexOf(':');
    if (colon < 0) continue;
    const key = chunk.slice(0, colon).trim().toLowerCase();
    const value = chunk.slice(colon + 1).trim();
    if (key.length === 0 || value.length === 0) continue;
    declarations.set(key, value);
  }
  return declarations;
}

/**
 * Resolve an element's own stroke: the style attribute beats the
 * presentation attribute; "none" (or an empty value) resolves to null
 * and inherits as null.
 */
function resolvePaint(el: Element, inherited: PaintContext): PaintContext {
  const style = parseStyleAttribute(el.getAttribute('style'));

  const rawStroke = style.get('stroke') ?? el.getAttribute('stroke');
  let stroke = inherited.stroke;
  if (rawStroke !== undefined && rawStroke !== null && rawStroke.trim() !== '') {
    const value = rawStroke.trim();
    stroke = value.toLowerCase() === 'none' ? null : value;
  }

  const rawWidth = style.get('stroke-width') ?? el.getAttribute('stroke-width');
  let strokeWidth = inherited.strokeWidth;
  if (rawWidth !== undefined && rawWidth !== null && rawWidth.trim() !== '') {
    const value = Number(rawWidth.trim());
    if (Number.isFinite(value) && value >= 0) strokeWidth = value;
  }

  const rawFill = style.get('fill') ?? el.getAttribute('fill');
  let fill = inherited.fill;
  if (rawFill !== undefined && rawFill !== null && rawFill.trim() !== '') {
    const value = rawFill.trim();
    fill = value.toLowerCase() === 'none' ? null : value;
  }

  return { stroke, strokeWidth, fill };
}

// ---------------------------------------------------------------------------
// Structure walk
// ---------------------------------------------------------------------------

/** Never rendered by spec — not walked, not reported. */
const IGNORED_TAGS = new Set(['defs', 'symbol', 'title', 'desc', 'metadata']);
/** Walked as containers; a nested <svg> is transparent (viewport ignored). */
const CONTAINER_TAGS = new Set(['svg', 'g', 'a']);
const DRAWABLE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

type GeometryResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'ok'; readonly subpaths: Point[][] };

/** Largest singular value of the linear part — how the matrix scales deviations. */
function matrixLinearScale(m: Matrix): number {
  const [a, b, c, d] = m;
  const trace = a * a + b * b + c * c + d * d;
  if (trace === 0) return 0;
  const aa = a * a + c * c;
  const bb = b * b + d * d;
  const off = a * b + c * d;
  const det = aa * bb - off * off;
  const disc = (trace * trace) / 4 - det;
  return Math.sqrt(Math.max(0, trace / 2 + Math.sqrt(Math.max(0, disc))));
}

function dedupeConsecutive(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last !== undefined && last.x === p.x && last.y === p.y) continue;
    out.push(p);
  }
  return out;
}

/** Read the `points` attribute as a flat coordinate list. */
function readPointList(el: Element): { kind: 'missing' } | { kind: 'invalid' } | { kind: 'ok'; coords: number[] } {
  const raw = el.getAttribute('points');
  if (raw === null) return { kind: 'missing' };
  const parts = raw.trim().split(/[\s,]+/).filter((p) => p.length > 0);
  const coords: number[] = [];
  for (const part of parts) {
    const value = Number(part);
    if (!Number.isFinite(value)) return { kind: 'invalid' };
    coords.push(value);
  }
  if (coords.length % 2 !== 0) return { kind: 'invalid' };
  return { kind: 'ok', coords };
}

/**
 * Geometry for one drawable element, sampled in USER units (the caller
 * has already divided the mm tolerance by the accumulated transform's
 * scale). 'empty' = valid but nothing drawable; 'invalid' = spec-error
 * input.
 */
function drawableGeometry(el: Element, tag: string, tolerance: number): GeometryResult {
  switch (tag) {
    case 'path': {
      const d = el.getAttribute('d');
      if (d === null) return { kind: 'empty' };
      const parsed = parsePath(d);
      if (!parsed.ok) return { kind: 'invalid' };
      const subpaths = samplePath(parsed.commands, { tolerance });
      if (subpaths.length === 0) return { kind: 'empty' };
      return { kind: 'ok', subpaths };
    }
    case 'rect': {
      const x = readLength(el, 'x');
      const y = readLength(el, 'y');
      const width = readLength(el, 'width');
      const height = readLength(el, 'height');
      const rx = readLength(el, 'rx');
      const ry = readLength(el, 'ry');
      if (x === null || y === null || width === null || height === null || rx === null || ry === null) {
        return { kind: 'invalid' };
      }
      if (width === undefined || height === undefined) return { kind: 'empty' };
      if (width < 0 || height < 0) return { kind: 'invalid' };
      if (width === 0 || height === 0) return { kind: 'empty' };
      const spec: RectSpec = { x: x ?? 0, y: y ?? 0, width, height };
      // Negative radii are spec-invalid but §9.2 treats them as unset —
      // rectOutline does the clamping; they are not an import error.
      if (rx !== undefined) spec.rx = rx;
      if (ry !== undefined) spec.ry = ry;
      const points = rectOutline(spec, { tolerance });
      if (points === null) return { kind: 'empty' };
      return { kind: 'ok', subpaths: [points] };
    }
    case 'circle': {
      const cx = readLength(el, 'cx');
      const cy = readLength(el, 'cy');
      const r = readLength(el, 'r');
      if (cx === null || cy === null || r === null) return { kind: 'invalid' };
      if (r === undefined) return { kind: 'empty' };
      if (r < 0) return { kind: 'invalid' };
      if (r === 0) return { kind: 'empty' };
      const spec: CircleSpec = { cx: cx ?? 0, cy: cy ?? 0, r };
      const points = circleOutline(spec, { tolerance });
      if (points === null) return { kind: 'empty' };
      return { kind: 'ok', subpaths: [points] };
    }
    case 'ellipse': {
      const cx = readLength(el, 'cx');
      const cy = readLength(el, 'cy');
      const rx = readLength(el, 'rx');
      const ry = readLength(el, 'ry');
      if (cx === null || cy === null || rx === null || ry === null) return { kind: 'invalid' };
      if (rx === undefined || ry === undefined) return { kind: 'empty' };
      if (rx < 0 || ry < 0) return { kind: 'invalid' };
      if (rx === 0 || ry === 0) return { kind: 'empty' };
      const spec: EllipseSpec = { cx: cx ?? 0, cy: cy ?? 0, rx, ry };
      const points = ellipseOutline(spec, { tolerance });
      if (points === null) return { kind: 'empty' };
      return { kind: 'ok', subpaths: [points] };
    }
    case 'line': {
      // §9.5: all four coordinates default to 0.
      const x1 = readLength(el, 'x1');
      const y1 = readLength(el, 'y1');
      const x2 = readLength(el, 'x2');
      const y2 = readLength(el, 'y2');
      if (x1 === null || y1 === null || x2 === null || y2 === null) return { kind: 'invalid' };
      const spec: LineSpec = { x1: x1 ?? 0, y1: y1 ?? 0, x2: x2 ?? 0, y2: y2 ?? 0 };
      const points = lineSegment(spec);
      if (points === null) return { kind: 'empty' };
      return { kind: 'ok', subpaths: [points] };
    }
    case 'polyline':
    case 'polygon': {
      const list = readPointList(el);
      if (list.kind === 'missing') return { kind: 'empty' };
      if (list.kind === 'invalid') return { kind: 'invalid' };
      const { coords } = list;
      if (coords.length < 4) return { kind: 'empty' };
      const points =
        tag === 'polygon' ? polygonFromCoords(coords) : polylineFromCoords(coords);
      if (points === null) return { kind: 'empty' };
      return { kind: 'ok', subpaths: [points] };
    }
    default:
      // Unreachable: the walk only dispatches drawable tags here.
      return { kind: 'invalid' };
  }
}

interface WalkContext {
  polylines: SvgPolyline[];
  skipCounts: Map<string, number>;
  defaultStrokeCounts: Map<string, number>;
  s: number;
  toleranceMm: number;
}

function isFiniteMatrix(m: Matrix): boolean {
  return (
    Number.isFinite(m[0]) &&
    Number.isFinite(m[1]) &&
    Number.isFinite(m[2]) &&
    Number.isFinite(m[3]) &&
    Number.isFinite(m[4]) &&
    Number.isFinite(m[5])
  );
}

function importDrawable(el: Element, tag: string, matrix: Matrix, paint: PaintContext, ctx: WalkContext): void {
  if (!isFiniteMatrix(matrix)) {
    noteSkip(ctx, tag, 'invalid');
    return;
  }
  // Sample in user units: dividing the mm tolerance by the accumulated
  // scale keeps the POST-transform deviation within the mm tolerance.
  const scale = matrixLinearScale(matrix);
  const userTolerance = Math.max(
    1e-6,
    scale > 0 && Number.isFinite(scale) ? ctx.toleranceMm / scale : ctx.toleranceMm,
  );

  const geometry = drawableGeometry(el, tag, userTolerance);
  if (geometry.kind !== 'ok') {
    noteSkip(ctx, tag, geometry.kind);
    return;
  }

  // Map every subpath into object mm; collapse duplicates the transform
  // may have created (e.g. a degenerate scale) so the planner never sees
  // a zero-length segment, and reject subpaths with non-finite coords.
  const mapped: Point[][] = [];
  let hadNonFinite = false;
  for (const subpath of geometry.subpaths) {
    const transformed = subpath.map((p) => applyMatrix(matrix, p));
    if (transformed.some((pt) => !Number.isFinite(pt.x) || !Number.isFinite(pt.y))) {
      hadNonFinite = true;
      continue;
    }
    const points = dedupeConsecutive(transformed);
    if (points.length >= 2) mapped.push(points);
  }
  if (mapped.length === 0) {
    noteSkip(ctx, tag, hadNonFinite ? 'invalid' : 'empty');
    return;
  }

  const usesDefaultStroke = paint.stroke === null;
  const strokeColor = paint.stroke ?? 'black';
  const strokeWidth = (paint.strokeWidth ?? 1) * ctx.s;
  for (const points of mapped) {
    ctx.polylines.push({ points, strokeColor, strokeWidth, fill: paint.fill });
  }
  if (usesDefaultStroke) noteDefaultStroke(ctx, tag);
}

function noteSkip(ctx: WalkContext, tag: string, reason: SkipReason): void {
  const key = `${tag} ${reason}`;
  ctx.skipCounts.set(key, (ctx.skipCounts.get(key) ?? 0) + 1);
}

function noteDefaultStroke(ctx: WalkContext, tag: string): void {
  ctx.defaultStrokeCounts.set(tag, (ctx.defaultStrokeCounts.get(tag) ?? 0) + 1);
}

function walkElement(rootEl: Element, rootMatrix: Matrix, rootPaint: PaintContext, ctx: WalkContext): void {
  const stack: Array<{ el: Element; matrix: Matrix; inherited: PaintContext }> = [
    { el: rootEl, matrix: rootMatrix, inherited: rootPaint },
  ];

  while (stack.length > 0) {
    const { el, matrix, inherited } = stack.pop()!;
    const tag = elementTag(el);
    if (IGNORED_TAGS.has(tag)) continue;

    let composed = matrix;
    const transform = el.getAttribute('transform');
    if (transform !== null) {
      const parsed = parseTransform(transform);
      if (!parsed.ok || !isFiniteMatrix(parsed.matrix)) {
        // Skip the whole subtree: geometry at a silently-wrong position
        // would be worse than the reported skip.
        noteSkip(ctx, tag, 'invalid');
        continue;
      }
      composed = composeTransforms(matrix, parsed.matrix);
      if (!isFiniteMatrix(composed)) {
        noteSkip(ctx, tag, 'invalid');
        continue;
      }
    }

    const paint = resolvePaint(el, inherited);

    if (CONTAINER_TAGS.has(tag)) {
      const children = el.children;
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ el: children[i], matrix: composed, inherited: paint });
      }
      continue;
    }
    if (DRAWABLE_TAGS.has(tag)) {
      importDrawable(el, tag, composed, paint, ctx);
      continue;
    }
    // text, image, use, style, and anything unknown — subtree-granular:
    // children are neither walked nor reported individually.
    noteSkip(ctx, tag, 'unsupported');
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Import an SVG document into pen-down polylines in object millimeters.
 *
 * Throws `SvgImportError` for the three whole-document failures
 * ('xml-parse', 'no-svg-root', 'bad-viewbox'); everything element-level
 * is reported through the result instead. Deterministic: the same input
 * and options always produce a deep-equal result.
 */
export function importSvg(source: string, options: ImportOptions): SvgImportResult {
  const doc = parseXml(source);
  const root = doc.documentElement;
  if (root === null || root === undefined) {
    throw new SvgImportError('xml-parse', 'SVG import: the document is empty — no XML root element.');
  }
  const rootTag = elementTag(root);
  if (rootTag !== 'svg') {
    throw new SvgImportError('no-svg-root', `SVG import: the document root is <${rootTag}>, not <svg>.`);
  }

  const mapping = computeMapping(root, options);
  const ctx: WalkContext = {
    polylines: [],
    skipCounts: new Map(),
    defaultStrokeCounts: new Map(),
    s: mapping.s,
    toleranceMm: Math.max(options.tolerance ?? DEFAULT_TOLERANCE_MM, MIN_TOLERANCE_MM),
  };

  walkElement(root, mapping.matrix, BASE_PAINT, ctx);

  const skipped: SkippedElement[] = [];
  for (const [key, count] of ctx.skipCounts) {
    const space = key.indexOf(' ');
    skipped.push({
      tag: key.slice(0, space),
      reason: key.slice(space + 1) as SkipReason,
      count,
    });
  }
  skipped.sort((p, q) =>
    p.tag < q.tag ? -1 : p.tag > q.tag ? 1 : p.reason < q.reason ? -1 : p.reason > q.reason ? 1 : 0,
  );

  const defaultStrokes: DefaultStrokeShape[] = [...ctx.defaultStrokeCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((p, q) => (p.tag < q.tag ? -1 : p.tag > q.tag ? 1 : 0));

  return { polylines: ctx.polylines, skipped, defaultStrokes };
}
