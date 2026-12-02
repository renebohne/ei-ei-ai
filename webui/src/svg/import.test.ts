// @vitest-environment happy-dom
//
// The platform DOMParser exists here (it does NOT in the node environment
// of the other 019 test files — that is the whole point of the pragma).

/**
 * SVG import — issue 019, RED phase (test engineer).
 *
 * `./import.js` does not exist yet — every test below is red until the
 * green phase implements it. This file IS the contract for
 * `src/svg/import.ts`, the entry point of the graphics pipeline
 * (PROJECT_PLAN.md §6.5 stage 1-2). Its output feeds the job engine (020)
 * and both previews (021/030).
 *
 * ## Unit convention — viewBox -> object millimeters (PIN)
 *
 * - The root viewBox maps onto an `objectWidthMm`-wide band: uniform scale
 *   s = objectWidthMm / viewBoxWidth, viewBox min-x/min-y -> (0,0). Height
 *   follows the aspect ratio (import does NOT letterbox — placement on the
 *   physical object is the Map stage, §6.5 step 4). y stays DOWN, exactly
 *   as authored: a shape at the visual bottom of the design has the LARGER
 *   y in output mm. No viewBox -> width/height attributes are the design
 *   extent in user units; "Npx" is N units; "Nmm" converts at 96/25.4
 *   units per mm (CSS mm). No viewBox and no usable width -> readable
 *   error, code 'bad-viewbox'.
 * - stroke-width scales by the same s: 1 user unit of pen width becomes
 *   s mm (SVG 1.1 §11.4 default stroke-width is 1).
 * - Every fixture below uses viewBox "0 0 100 100" with objectWidthMm=100
 *   so expectations are hand-checkable in raw design units.
 *
 * ## Paint resolution (owner pins)
 *
 * - Stroke color resolves from the element's `style` attribute first
 *   (`style="stroke:#ff0000"` — design tools emit this constantly), then
 *   the `stroke` presentation attribute, then the inherited value from
 *   ancestors (each ancestor level: style attr beats presentation attr).
 *   Inline style beats presentation attributes — the CSS cascade order.
 * - When NO stroke resolves (absent everywhere, or explicitly "none"):
 *   the shape is IMPORTED with the documented default strokeColor
 *   'black' and strokeWidth 1·s, and counted in `defaultStrokes`
 *   (aggregated by tag, sorted). Shapes are never dropped for being
 *   unstroked — fill-only shapes are still drawable by the 027 hatch
 *   engine, so their geometry must survive the import.
 * - `fill` is captured on every polyline: the resolved fill color
 *   (same resolution rules as stroke: style attr > presentation attr >
 *   inherited) or null when absent or "none". v1 plotting ignores it;
 *   027 consumes it. KNOWN v1 deviation: SVG's initial fill is black —
 *   we resolve absent fill to null instead, because treating every
 *   stroke-art shape as filled-black would misrepresent the design.
 * - KNOWN v1 LIMITATION (pinned by a test below): CSS-class styling —
 *   `<style>` blocks and `class=` attributes — is NOT parsed. Geometry
 *   still imports; the stroke falls to the default and the shape appears
 *   in `defaultStrokes`; the `<style>` element itself is reported as
 *   skipped-unsupported so the user sees why.
 *
 * ## The report (feeds 021 messaging)
 *
 * - `skipped` counts ELEMENTS that produced no output, aggregated by
 *   (tag, reason), sorted by tag then reason:
 *     'unsupported' — v1 cannot plot this element type (text, image,
 *       use, unknown tags, style). Subtree-granular: an unsupported
 *       element's children are not reported individually.
 *     'invalid'      — spec-error input (unparseable d/transform/points,
 *       negative width/radius...).
 *     'empty'        — valid, but no geometry (d="", moveto-only d,
 *       zero width/height/radius).
 *   It is NEVER about paint: unstroked shapes import (see defaultStrokes).
 * - `defaultStrokes` counts shapes imported with the default stroke,
 *   aggregated by tag, sorted by tag.
 * - Never-rendered-by-spec containers (`defs`, `symbol`, `title`, `desc`,
 *   `metadata`) are silently ignored: not walked, not reported.
 * - Errors throw `SvgImportError` with a `code`:
 *     'xml-parse'   — malformed XML (DOMParser reports a parse error)
 *     'no-svg-root' — parsed, but the root element is not <svg>
 *     'bad-viewbox' — no usable viewBox/width to scale with
 *
 * ## Structure walk
 *
 * Containers walked: `svg`, `g`, `a`. A nested `<svg>` is a TRANSPARENT
 * container: its x/y/width/viewBox are ignored (v1 pin — full viewport
 * semantics would be a separate issue). Drawable: path, rect, circle,
 * ellipse, line, polyline, polygon. An unparseable transform attribute
 * skips the element's whole subtree (reported 'invalid' under that
 * element's tag) — plotting geometry at a silently-wrong position is
 * worse than reporting the skip.
 */
import { describe, it, expect } from 'vitest';
import { SvgImportError, importSvg } from './import.js';
import type { ImportOptions, SvgImportErrorCode } from './import.js';
import { arcPoint, cubicPoint, expectPointsClose, findPoint, maxCurveToPolylineDistance, polylineLength } from './test-helpers.js';

import rectDoc from './__fixtures__/rect.svg?raw';
import circleDoc from './__fixtures__/circle.svg?raw';
import ellipseDoc from './__fixtures__/ellipse.svg?raw';
import lineDoc from './__fixtures__/line.svg?raw';
import polylineDoc from './__fixtures__/polyline.svg?raw';
import polygonDoc from './__fixtures__/polygon.svg?raw';
import pathDoc from './__fixtures__/path.svg?raw';
import nestedTransformsDoc from './__fixtures__/nested-transforms.svg?raw';
import skippedElementsDoc from './__fixtures__/skipped-elements.svg?raw';
import emptyPathDoc from './__fixtures__/empty-path.svg?raw';
import noDrawableDoc from './__fixtures__/no-drawable.svg?raw';
import mmScaleDoc from './__fixtures__/mm-scale.svg?raw';
import badSyntaxDoc from './__fixtures__/bad-syntax.svg?raw';
import notSvgRootDoc from './__fixtures__/not-svg-root.svg?raw';
import noViewboxDoc from './__fixtures__/no-viewbox.svg?raw';
import styleStrokeDoc from './__fixtures__/style-stroke.svg?raw';
import inheritedStrokeDoc from './__fixtures__/inherited-stroke.svg?raw';
import unstyledShapeDoc from './__fixtures__/unstyled-shape.svg?raw';

const pt = (x: number, y: number) => ({ x, y });
const EPS = 1e-9;

/** Standard options: viewBox 100 wide onto 100mm -> 1mm per user unit. */
const OPTS: ImportOptions = { objectWidthMm: 100 };

/** Assert importSvg throws SvgImportError with the given code. */
function expectImportError(source: string, options: ImportOptions, code: SvgImportErrorCode): SvgImportError {
  let caught: unknown = null;
  try {
    importSvg(source, options);
  } catch (e) {
    caught = e;
  }
  expect(caught, `expected SvgImportError (${code}) for: ${source.slice(0, 60)}`).toBeInstanceOf(SvgImportError);
  const err = caught as SvgImportError;
  expect(err.code).toBe(code);
  expect(err.message.length).toBeGreaterThan(0);
  return err;
}

describe('basic shapes -> polylines in object mm', () => {
  it('rect.svg: sharp rect exact; rounded rect spec start, boundary, closure', () => {
    const result = importSvg(rectDoc, OPTS);

    expect(result.polylines).toHaveLength(2);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);

    // sharp rect — fully pinned output object
    expect(result.polylines[0]).toEqual({
      points: [pt(10, 20), pt(40, 20), pt(40, 60), pt(10, 60), pt(10, 20)],
      strokeColor: '#112233',
      strokeWidth: 2,
      fill: null,
    });

    // rounded rect — sampled interior, exact boundary structure
    const rounded = result.polylines[1];
    expect(rounded.strokeColor).toBe('black');
    expect(rounded.strokeWidth).toBe(1); // SVG default 1 user unit -> 1mm
    expect(rounded.fill).toBeNull();
    const boundary = [
      pt(65, 20), pt(85, 20), pt(90, 25), pt(90, 45),
      pt(85, 50), pt(65, 50), pt(60, 45), pt(60, 25),
    ];
    let at = -1;
    for (const b of boundary) {
      const next = findPoint(rounded.points, b, EPS);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    expect(rounded.points[rounded.points.length - 1]).toEqual(pt(65, 20));
  });

  it('rect.svg: import is deterministic — same input, deep-equal result', () => {
    expect(importSvg(rectDoc, OPTS)).toEqual(importSvg(rectDoc, OPTS));
  });

  it('circle.svg: starts at 3 o’clock, closed, on-circle, within DEFAULT tolerance (0.05mm)', () => {
    const result = importSvg(circleDoc, OPTS);
    expect(result.polylines).toHaveLength(1);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);

    const circle = result.polylines[0];
    expect(circle.strokeColor).toBe('#f00'); // shorthand passes through verbatim
    expect(circle.strokeWidth).toBe(1);
    expect(circle.fill).toBeNull();
    const points = circle.points;
    expect(points[0]).toEqual(pt(80, 50)); // (cx+r, cy) — SVG 1.1 §9.3
    expect(points[points.length - 1]).toEqual(pt(80, 50)); // closed exactly
    for (const p of points) {
      expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(30, 6);
    }
    // tolerance semantics: every true circle point within the default
    // tolerance (0.05mm) of the polyline — this pins the DEFAULT value.
    const curve = (t: number) => arcPoint(pt(50, 50), 30, 30, 0, 0, 2 * Math.PI, t);
    expect(maxCurveToPolylineDistance(curve, points, 720)).toBeLessThanOrEqual(0.05 + EPS);
    expect(polylineLength(points)).toBeGreaterThan(60 * Math.PI * 0.99);
    expect(polylineLength(points)).toBeLessThan(60 * Math.PI * 1.01);
  });

  it('ellipse.svg: starts at 3 o’clock, closed, on-ellipse, extremes within tolerance', () => {
    const result = importSvg(ellipseDoc, OPTS);
    expect(result.polylines).toHaveLength(1);
    const ellipse = result.polylines[0];
    expect(ellipse.strokeColor).toBe('#00aa88');
    expect(ellipse.strokeWidth).toBe(1.5);
    expect(ellipse.fill).toBeNull();

    const points = ellipse.points;
    expect(points[0]).toEqual(pt(90, 50)); // (cx+rx, cy)
    expect(points[points.length - 1]).toEqual(pt(90, 50));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      expect(((p.x - 50) / 40) ** 2 + ((p.y - 50) / 20) ** 2).toBeCloseTo(1, 6);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    expect(Math.abs(minX - 10)).toBeLessThanOrEqual(0.05 + EPS);
    expect(Math.abs(maxX - 90)).toBeLessThanOrEqual(0.05 + EPS);
    expect(Math.abs(minY - 30)).toBeLessThanOrEqual(0.05 + EPS);
    expect(Math.abs(maxY - 70)).toBeLessThanOrEqual(0.05 + EPS);
    // perimeter reference (2e6-segment quadrature): 193.768964
    expect(polylineLength(points)).toBeGreaterThan(193.768964 * 0.99);
    expect(polylineLength(points)).toBeLessThan(193.768964 * 1.01);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('line.svg: exactly its two endpoints, full output object', () => {
    const result = importSvg(lineDoc, OPTS);
    expect(result.polylines).toEqual([
      { points: [pt(10, 10), pt(40, 20)], strokeColor: '#00cc00', strokeWidth: 2, fill: null },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('polyline.svg: exact points, open (no closing point), fill="none" -> null', () => {
    const result = importSvg(polylineDoc, OPTS);
    expect(result.polylines).toEqual([
      { points: [pt(10, 80), pt(30, 80), pt(40, 60)], strokeColor: 'blue', strokeWidth: 3, fill: null },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('polygon.svg: closes back to the start; fill captured for 027', () => {
    const result = importSvg(polygonDoc, OPTS);
    expect(result.polylines).toEqual([
      {
        points: [pt(10, 10), pt(30, 10), pt(20, 30), pt(10, 10)],
        strokeColor: 'purple',
        strokeWidth: 1,
        fill: 'lime',
      },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });
});

describe('path element', () => {
  it('path.svg: one polyline per subpath, all inheriting stroke from the root svg', () => {
    const result = importSvg(pathDoc, OPTS);
    expect(result.polylines).toHaveLength(3);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);

    for (const polyline of result.polylines) {
      expect(polyline.strokeColor).toBe('green'); // inherited from <svg>
      expect(polyline.strokeWidth).toBe(1.5);
      expect(polyline.fill).toBeNull();
    }

    // subpath 1: straight commands + H/V/h + Z — exact
    expect(result.polylines[0].points).toEqual([
      pt(10, 10), pt(30, 10), pt(40, 10), pt(40, 20), pt(30, 20), pt(10, 10),
    ]);
    // subpath 2: one cubic — endpoints exact, interior within tolerance
    const cubic = result.polylines[1].points;
    expect(cubic[0]).toEqual(pt(50, 10));
    expect(cubic[cubic.length - 1]).toEqual(pt(80, 10));
    const curve = (t: number) => cubicPoint(pt(50, 10), pt(60, 0), pt(70, 20), pt(80, 10), t);
    expect(maxCurveToPolylineDistance(curve, cubic, 1000)).toBeLessThanOrEqual(0.05 + EPS);
    // reference length (1e5-segment quadrature): 32.748040
    expect(polylineLength(cubic)).toBeGreaterThan(32.74804 * 0.98);
    expect(polylineLength(cubic)).toBeLessThan(32.74804 * 1.02);
    // subpath 3: implicit lineto repetition — exact
    expect(result.polylines[2].points).toEqual([pt(90, 10), pt(90, 30), pt(100, 30)]);
  });
});

describe('transforms and paint resolution through the tree', () => {
  it('nested-transforms.svg: compose nested groups; stroke="none" imports with the default', () => {
    const result = importSvg(nestedTransformsDoc, OPTS);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([{ tag: 'polygon', count: 1 }]);
    expect(result.polylines).toHaveLength(4);

    // translate(10,10) > scale(2) > line (0,0)-(10,0)
    expect(result.polylines[0]).toEqual({
      points: [pt(10, 10), pt(30, 10)],
      strokeColor: 'red', // own attribute beats the group
      strokeWidth: 2, // inherited from the outer g
      fill: null,
    });

    // rotate(90) on the element itself, under translate(10,10)
    expectPointsClose(result.polylines[1].points, [
      pt(10, 10), pt(10, 20), pt(0, 20), pt(0, 10), pt(10, 10),
    ], 1e-9);
    expect(result.polylines[1].strokeColor).toBe('#123456');
    expect(result.polylines[1].strokeWidth).toBe(2);
    expect(result.polylines[1].fill).toBeNull();

    // translate(10,0) scale(2) list on one group; stroke="none" ->
    // DEFAULT stroke 'black', still imported, still reported.
    expect(result.polylines[2]).toEqual({
      points: [pt(12, 2), pt(14, 2), pt(12, 4), pt(12, 2)],
      strokeColor: 'black',
      strokeWidth: 2,
      fill: null,
    });

    // <a> is walked like a group
    expect(result.polylines[3]).toEqual({
      points: [pt(1, 50), pt(2, 50)],
      strokeColor: '#123456',
      strokeWidth: 2,
      fill: null,
    });
  });

  it('style-stroke.svg: style attribute resolves stroke/stroke-width and outranks presentation attributes', () => {
    const result = importSvg(styleStrokeDoc, OPTS);
    expect(result.polylines).toHaveLength(3);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);

    // style-only stroke
    expect(result.polylines[0]).toEqual({
      points: [pt(10, 10), pt(20, 10)],
      strokeColor: '#ff0000',
      strokeWidth: 1,
      fill: null,
    });
    // style beats the presentation attribute for BOTH stroke and stroke-width
    expect(result.polylines[1]).toEqual({
      points: [pt(10, 20), pt(20, 20)],
      strokeColor: '#ff0000', // not 'blue'
      strokeWidth: 3, // not 1
      fill: null,
    });
    // a fill declaration inside style is captured too
    expect(result.polylines[2]).toEqual({
      points: [pt(10, 30), pt(20, 30)],
      strokeColor: 'blue',
      strokeWidth: 1,
      fill: '#00ff00',
    });
  });

  it('inherited-stroke.svg: resolution through nested groups — inherit, attribute override, style override', () => {
    const result = importSvg(inheritedStrokeDoc, OPTS);
    expect(result.polylines).toHaveLength(4);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
    const colors = result.polylines.map((p) => p.strokeColor);
    expect(colors).toEqual(['red', 'green', 'purple', 'orange']);
    for (const polyline of result.polylines) {
      expect(polyline.strokeWidth).toBe(1);
      expect(polyline.fill).toBeNull();
    }
  });

  it('unstyled-shape.svg: default stroke "black", defaultStrokes report, fill-only shape still imports', () => {
    const result = importSvg(unstyledShapeDoc, OPTS);
    expect(result.skipped).toEqual([]); // unstroked is NOT skipped
    // aggregated by tag, sorted by tag
    expect(result.defaultStrokes).toEqual([{ tag: 'circle', count: 1 }, { tag: 'rect', count: 2 }]);
    expect(result.polylines).toHaveLength(3);

    expect(result.polylines[0]).toEqual({
      points: [pt(10, 10), pt(30, 10), pt(30, 30), pt(10, 30), pt(10, 10)],
      strokeColor: 'black',
      strokeWidth: 1,
      fill: null,
    });
    expect(result.polylines[1]).toEqual({
      points: [pt(40, 10), pt(60, 10), pt(60, 30), pt(40, 30), pt(40, 10)],
      strokeColor: 'black',
      strokeWidth: 1,
      fill: null,
    });
    // fill-only circle: geometry survives (027 hatch engine), stroke defaulted
    const circle = result.polylines[2];
    expect(circle.strokeColor).toBe('black');
    expect(circle.strokeWidth).toBe(1);
    expect(circle.fill).toBe('#0a0');
    for (const p of circle.points) {
      expect(Math.hypot(p.x - 70, p.y - 20)).toBeCloseTo(5, 6);
    }
  });
});

describe('skip report (feeds 021 messaging)', () => {
  it('skipped-elements.svg: text/image/use and unknown tags, by tag with counts, subtree-granular', () => {
    const result = importSvg(skippedElementsDoc, OPTS);
    expect(result.polylines).toEqual([
      { points: [pt(30, 30), pt(40, 40)], strokeColor: '#abc', strokeWidth: 1, fill: null },
    ]);
    expect(result.defaultStrokes).toEqual([]);
    expect(result.skipped).toEqual([
      { tag: 'image', reason: 'unsupported', count: 1 },
      { tag: 'text', reason: 'unsupported', count: 1 }, // tspan NOT reported
      { tag: 'use', reason: 'unsupported', count: 1 },
      { tag: 'weirdthing', reason: 'unsupported', count: 1 },
    ]);
  });

  it('empty-path.svg: no-geometry paths aggregate as "empty", not an error', () => {
    const result = importSvg(emptyPathDoc, OPTS);
    expect(result.polylines).toEqual([
      {
        points: [pt(10, 10), pt(30, 10), pt(30, 30), pt(10, 30), pt(10, 10)],
        strokeColor: '#444',
        strokeWidth: 3,
        fill: null,
      },
    ]);
    expect(result.defaultStrokes).toEqual([]);
    // d="" / moveto-only d / missing d — three variants, one aggregated entry
    expect(result.skipped).toEqual([{ tag: 'path', reason: 'empty', count: 3 }]);
  });

  it('a document with no drawable elements imports empty without error', () => {
    const result = importSvg(noDrawableDoc, OPTS);
    expect(result.polylines).toEqual([]);
    expect(result.skipped).toEqual([]); // <title> is never rendered by spec — silently ignored
    expect(result.defaultStrokes).toEqual([]);
  });

  it('a document whose only content is reported-unsupported still imports without error', () => {
    const result = importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>x</text></svg>',
      OPTS,
    );
    expect(result.polylines).toEqual([]);
    expect(result.skipped).toEqual([{ tag: 'text', reason: 'unsupported', count: 1 }]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('KNOWN LIMITATION (pinned): <style> blocks and class= are not parsed — geometry imports, stroke defaults', () => {
    const result = importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
        '<style>.a { stroke: red; }</style>' +
        '<line x1="0" y1="0" x2="10" y2="0" class="a"/>' +
        '</svg>',
      OPTS,
    );
    expect(result.polylines).toHaveLength(1); // the geometry is NOT lost
    expect(result.polylines[0].strokeColor).toBe('black'); // class not resolved -> default
    expect(result.polylines[0].strokeWidth).toBe(1);
    expect(result.defaultStrokes).toEqual([{ tag: 'line', count: 1 }]);
    expect(result.skipped).toEqual([{ tag: 'style', reason: 'unsupported', count: 1 }]);
  });

  it('an unparseable transform attribute skips that subtree as "invalid"', () => {
    const result = importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
        '<g transform="rotate(x)"><line x1="0" y1="0" x2="10" y2="10" stroke="red"/></g>' +
        '</svg>',
      OPTS,
    );
    expect(result.polylines).toEqual([]);
    expect(result.skipped).toEqual([{ tag: 'g', reason: 'invalid', count: 1 }]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('an unparseable transform on a drawable element skips that element as "invalid"', () => {
    const result = importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
        '<line x1="0" y1="0" x2="10" y2="10" transform="nonsense" stroke="red"/>' +
        '</svg>',
      OPTS,
    );
    expect(result.polylines).toEqual([]);
    expect(result.skipped).toEqual([{ tag: 'line', reason: 'invalid', count: 1 }]);
    expect(result.defaultStrokes).toEqual([]);
  });
});

describe('viewBox -> object mm mapping', () => {
  it('mm-scale.svg: non-zero viewBox origin -> (0,0); scale and stroke-width in mm', () => {
    const result = importSvg(mmScaleDoc, { objectWidthMm: 50 });
    expect(result.polylines).toEqual([
      {
        points: [pt(0, 0), pt(50, 0), pt(50, 25), pt(0, 25), pt(0, 0)],
        strokeColor: '#0f0',
        strokeWidth: 1, // 4 user units x 0.25 mm/unit
        fill: null,
      },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('no-viewbox.svg: width/height attributes become the design extent', () => {
    const result = importSvg(noViewboxDoc, { objectWidthMm: 200 });
    expect(result.polylines).toEqual([
      {
        points: [pt(20, 20), pt(180, 20), pt(180, 80), pt(20, 80), pt(20, 20)],
        strokeColor: '#556',
        strokeWidth: 4, // 2 user units x 2 mm/unit
        fill: null,
      },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });

  it('width="50mm" converts at 96/25.4 units per mm (CSS mm)', () => {
    const result = importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="25mm">' +
        '<rect x="0" y="0" width="100" height="50" stroke="red"/>' +
        '</svg>',
      { objectWidthMm: 100 },
    );
    expect(result.polylines).toHaveLength(1);
    const rect = result.polylines[0];
    // s = 100 / (50 * 96 / 25.4) = 2540/4800 mm per user unit
    const s = 2540 / 4800;
    expectPointsClose(rect.points, [
      pt(0, 0), pt(100 * s, 0), pt(100 * s, 50 * s), pt(0, 50 * s), pt(0, 0),
    ], 1e-9);
    expect(rect.strokeColor).toBe('red');
    expect(rect.strokeWidth).toBeCloseTo(1 * s, 9);
    expect(rect.fill).toBeNull();
  });

  it('a nested <svg> is a transparent container: its x/y/width/viewBox are ignored', () => {
    const result = importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
        '<svg x="20" y="10" width="50" height="50"><line x1="0" y1="0" x2="10" y2="10" stroke="red"/></svg>' +
        '</svg>',
      OPTS,
    );
    expect(result.polylines).toEqual([
      { points: [pt(0, 0), pt(10, 10)], strokeColor: 'red', strokeWidth: 1, fill: null },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.defaultStrokes).toEqual([]);
  });
});

describe('error cases — readable SvgImportError, never silence', () => {
  it('malformed XML throws with code xml-parse and a readable message', () => {
    const err = expectImportError(badSyntaxDoc, OPTS, 'xml-parse');
    expect(err.message).toMatch(/parse|xml/i);
  });

  it('empty and whitespace-only input throw xml-parse', () => {
    expectImportError('', OPTS, 'xml-parse');
    expectImportError('   ', OPTS, 'xml-parse');
  });

  it('a parsed document whose root is not <svg> throws no-svg-root naming the root tag', () => {
    const err = expectImportError(notSvgRootDoc, OPTS, 'no-svg-root');
    expect(err.message).toContain('catalog');
  });

  it('unusable viewBox/width throws bad-viewbox', () => {
    const ns = 'xmlns="http://www.w3.org/2000/svg"';
    expectImportError(`<svg ${ns} viewBox="0 0 -10 5"/>`, OPTS, 'bad-viewbox');
    expectImportError(`<svg ${ns} viewBox="10 20 30"/>`, OPTS, 'bad-viewbox');
    expectImportError(`<svg ${ns}><line x1="0" y1="0" x2="1" y2="1"/></svg>`, OPTS, 'bad-viewbox');
  });
});
