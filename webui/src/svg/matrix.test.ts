/**
 * SVG import — issue 019, RED phase (test engineer).
 *
 * Pure transform layer: `./matrix.js` does not exist yet — every test below
 * is red until the green phase implements it. This file IS the contract for
 * `src/svg/matrix.ts`, pinned to the SVG 1.1 transform grammar
 * (https://www.w3.org/TR/SVG11/coords.html §7):
 *
 * - `Matrix` is the SVG `matrix(a,b,c,d,e,f)` order with the mapping
 *   x' = a·x + c·y + e, y' = b·x + d·y + f. Angles are degrees, in the
 *   SVG y-down system where a positive angle rotates screen-clockwise
 *   (§7.4: "rotate(a) ... rotate(2a) ... has the effect of rotating the
 *   coordinate system axes by a degrees" with y down).
 * - `composeTransforms(outer, inner)` is the matrix product outer·inner:
 *   apply `inner` to a point FIRST, then `outer`. SVG nesting
 *   (`<g transform=T1><g transform=T2>>`) maps T1·T2 — the child transform
 *   hits the point first — and a transform LIST "T1 T2" composes the same
 *   way (T1 outermost). Both are pinned below with hand-computed points.
 * - `parseTransform` is total: it never throws, it returns a result union.
 *   An unparseable transform list is reported as `{ ok: false, error,
 *   position }`; the import layer turns that into a skipped subtree.
 * - Empty/whitespace-only list is the identity (the attribute is optional
 *   everywhere it appears).
 */

import { describe, it, expect } from 'vitest';
import {
  IDENTITY,
  applyMatrix,
  composeTransforms,
  parseTransform,
  rotateMatrix,
  scaleMatrix,
  translateMatrix,
} from './matrix.js';
import type { Matrix, TransformParseResult } from './matrix.js';

const TRIG = 1e-9; // expectations involving sin/cos of non-special angles

/** Narrow an ok result (fails loudly if the parse unexpectedly failed). */
function expectOk(result: TransformParseResult): Matrix {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`unexpected parse failure: ${result.error}`);
  return result.matrix;
}

/** First point where the two matrices disagree, or -1 if identical. */
function firstMismatch(a: Matrix, b: Matrix): number {
  for (let i = 0; i < 6; i++) if (Math.abs(a[i] - b[i]) > TRIG) return i;
  return -1;
}

describe('matrix constructors (SVG matrix(a,b,c,d,e,f) order)', () => {
  it('IDENTITY maps a point to itself', () => {
    expect(applyMatrix(IDENTITY, { x: 3.5, y: -2 })).toEqual({ x: 3.5, y: -2 });
  });

  it('translateMatrix(3,4) is [1,0,0,1,3,4] and translates', () => {
    expect(translateMatrix(3, 4)).toEqual([1, 0, 0, 1, 3, 4]);
    expect(applyMatrix(translateMatrix(3, 4), { x: 2, y: 2 })).toEqual({ x: 5, y: 6 });
  });

  it('scaleMatrix(2,3) scales x and y independently', () => {
    expect(scaleMatrix(2, 3)).toEqual([2, 0, 0, 3, 0, 0]);
    expect(applyMatrix(scaleMatrix(2, 3), { x: 1, y: 1 })).toEqual({ x: 2, y: 3 });
  });

  it('scaleMatrix(2) defaults sy to sx (uniform scale, like SVG scale(2))', () => {
    expect(scaleMatrix(2)).toEqual([2, 0, 0, 2, 0, 0]);
    expect(applyMatrix(scaleMatrix(2), { x: 3, y: 4 })).toEqual({ x: 6, y: 8 });
  });

  it('rotateMatrix(90) is [0,1,-1,0,0,0] — +x maps to +y (screen-clockwise, y down)', () => {
    const m = rotateMatrix(90);
    expect(firstMismatch(m, [0, 1, -1, 0, 0, 0])).toBe(-1);
    const p = applyMatrix(m, { x: 1, y: 0 });
    expect(Math.abs(p.x)).toBeLessThan(TRIG);
    expect(p.y).toBeCloseTo(1, 12);
  });

  it('rotateMatrix(-90) maps +x to -y', () => {
    const p = applyMatrix(rotateMatrix(-90), { x: 1, y: 0 });
    expect(Math.abs(p.x)).toBeLessThan(TRIG);
    expect(p.y).toBeCloseTo(-1, 12);
  });

  it('rotateMatrix(30) is the textbook rotation matrix in degrees', () => {
    const m = rotateMatrix(30);
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    expect(firstMismatch(m, [c, s, -s, c, 0, 0])).toBe(-1);
  });
});

describe('composeTransforms — the nested-transform order pin', () => {
  it('compose(outer=translate(10,0), inner=scale(2)) applies scale FIRST: (1,0) -> (12,0)', () => {
    const m = composeTransforms(translateMatrix(10, 0), scaleMatrix(2));
    expect(firstMismatch(m, [2, 0, 0, 2, 10, 0])).toBe(-1);
    expect(applyMatrix(m, { x: 1, y: 0 })).toEqual({ x: 12, y: 0 });
  });

  it('the same matrices reversed apply translate first: (1,0) -> (22,0)', () => {
    const m = composeTransforms(scaleMatrix(2), translateMatrix(10, 0));
    expect(applyMatrix(m, { x: 1, y: 0 })).toEqual({ x: 22, y: 0 });
  });

  it('three-deep nesting (parent translate > child scale > leaf rotate) matches the fixture geometry', () => {
    // nested-transforms.svg: translate(10,10) -> scale(2) -> line (0,0)-(10,0)
    // rotate is the LEAF-most here for the rect variant; this pins associativity:
    // compose(compose(T, S), R) must equal compose(T, compose(S, R)).
    const T = translateMatrix(10, 10);
    const S = scaleMatrix(2);
    const R = rotateMatrix(90);
    const left = composeTransforms(composeTransforms(T, S), R);
    const right = composeTransforms(T, composeTransforms(S, R));
    expect(firstMismatch(left, right)).toBe(-1);
    // rect corner (10,0) rotated -> (0,10), scaled -> (0,20), translated -> (10,30)
    const p = applyMatrix(left, { x: 10, y: 0 });
    expect(Math.abs(p.x - 10)).toBeLessThan(TRIG);
    expect(p.y).toBeCloseTo(30, 9);
  });
});

describe('parseTransform — SVG transform-list grammar (§7.6)', () => {
  it('empty and whitespace-only lists are the identity, not errors', () => {
    expect(expectOk(parseTransform(''))).toEqual(IDENTITY);
    expect(expectOk(parseTransform('   \n\t '))).toEqual(IDENTITY);
  });

  it('translate(10) defaults ty to 0', () => {
    const m = expectOk(parseTransform('translate(10)'));
    expect(firstMismatch(m, [1, 0, 0, 1, 10, 0])).toBe(-1);
  });

  it('translate(10, 20) parses literally', () => {
    expect(expectOk(parseTransform('translate(10, 20)'))).toEqual([1, 0, 0, 1, 10, 20]);
  });

  it('scale(2) is uniform; scale(2,3) is per-axis', () => {
    expect(applyMatrix(expectOk(parseTransform('scale(2)')), { x: 3, y: 4 })).toEqual({ x: 6, y: 8 });
    expect(applyMatrix(expectOk(parseTransform('scale(2,3)')), { x: 3, y: 4 })).toEqual({ x: 6, y: 12 });
  });

  it('rotate(45, 10, 10) rotates about the given center: (20,10) -> (10+10cos45, 10+10sin45)', () => {
    const m = expectOk(parseTransform('rotate(45, 10, 10)'));
    const p = applyMatrix(m, { x: 20, y: 10 });
    const expect45 = 10 + 10 * Math.SQRT1_2;
    expect(p.x).toBeCloseTo(expect45, 9);
    expect(p.y).toBeCloseTo(expect45, 9);
  });

  it('rotate(0.5) accepts fractional degrees', () => {
    const m = expectOk(parseTransform('rotate(0.5)'));
    expect(firstMismatch(m, rotateMatrix(0.5))).toBe(-1);
  });

  it('matrix(...) parses into the tuple verbatim', () => {
    expect(expectOk(parseTransform('matrix(2,0,0,3,1,1)'))).toEqual([2, 0, 0, 3, 1, 1]);
  });

  it('skewX(30) shears x by y: (0,1) -> (tan30, 1)', () => {
    const p = applyMatrix(expectOk(parseTransform('skewX(30)')), { x: 0, y: 1 });
    expect(p.x).toBeCloseTo(Math.tan(Math.PI / 6), 9);
    expect(p.y).toBeCloseTo(1, 12);
  });

  it('skewY(30) shears y by x: (1,0) -> (1, tan30)', () => {
    const p = applyMatrix(expectOk(parseTransform('skewY(30)')), { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(1, 12);
    expect(p.y).toBeCloseTo(Math.tan(Math.PI / 6), 9);
  });

  it('a LIST composes left-to-right with the FIRST transform outermost: translate(10,0) scale(2) -> (1,0) = (12,0)', () => {
    // SVG 1.1 §7.6: transforms apply "in the order provided"; the first is the
    // outer matrix — scale hits the point, then translate. This is THE classic
    // ordering trap and the fixture geometry depends on it.
    const m = expectOk(parseTransform('translate(10,0) scale(2)'));
    expect(firstMismatch(m, composeTransforms(translateMatrix(10, 0), scaleMatrix(2)))).toBe(-1);
    expect(applyMatrix(m, { x: 1, y: 0 })).toEqual({ x: 12, y: 0 });
  });

  it('the reversed list scale(2) translate(10,0) applies translate first: (1,0) -> (22,0)', () => {
    expect(applyMatrix(expectOk(parseTransform('scale(2) translate(10,0)')), { x: 1, y: 0 })).toEqual({
      x: 22,
      y: 0,
    });
  });

  it('tolerates arbitrary whitespace and space/comma mixtures', () => {
    const clean = expectOk(parseTransform('translate(10,10) scale(2)'));
    const messy = expectOk(parseTransform('  translate( 10 , 10 )   scale( 2 )  '));
    expect(firstMismatch(clean, messy)).toBe(-1);
  });

  it('garbage reports ok:false with a position — never throws', () => {
    for (const bad of ['nonsense', 'translate', 'translate(10', 'translate(10,)', 'rotate(a)', 'matrix(1,2,3)', 'scale()']) {
      const r = parseTransform(bad);
      expect(r.ok, `expected ok:false for ${JSON.stringify(bad)}`).toBe(false);
      if (!r.ok) {
        expect(r.error.length).toBeGreaterThan(0);
        expect(r.position).toBeGreaterThanOrEqual(0);
        expect(r.position).toBeLessThanOrEqual(bad.length);
      }
    }
  });
});
