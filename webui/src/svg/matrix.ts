/**
 * SVG 1.1 transform layer (issue 019) — pure functions, no DOM.
 *
 * A `Matrix` holds the SVG `matrix(a,b,c,d,e,f)` order (coords.html §7):
 * a point maps as x' = a·x + c·y + e and y' = b·x + d·y + f, with y
 * pointing DOWN (screen space). Angles are degrees; a positive angle
 * rotates screen-clockwise (§7.4).
 *
 * `composeTransforms(outer, inner)` applies `inner` to a point FIRST —
 * the order SVG nesting and transform lists require (the child transform
 * hits the point, then the parent's; in a list "T1 T2" T1 is outermost).
 *
 * `parseTransform` is total: it never throws, an unparseable list is
 * `{ ok: false, error, position }` and the import layer turns that into a
 * skipped subtree.
 */

import type { Point } from './types.js';

/** The six SVG matrix components in `matrix(a,b,c,d,e,f)` order. */
export type Matrix = [number, number, number, number, number, number];

/** Identity — maps every point to itself. */
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export type TransformParseResult =
  | { readonly ok: true; readonly matrix: Matrix }
  | { readonly ok: false; readonly error: string; readonly position: number };

const WS = ' \t\r\n\f';

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9';
}

/** Characters that may start an SVG `number` production. */
function isNumberStart(c: string | undefined): boolean {
  return c !== undefined && (c === '-' || c === '+' || c === '.' || isDigit(c));
}

function isNameChar(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

/**
 * Scan one SVG `number` at `pos`, greedily per the path-data BNF notes
 * (SVG 1.1 §8.3.9): "100-200" is (100,-200), "0.6.5" is (0.6,0.5), and
 * exponents are legal ("1e1"). The same production is used by transform
 * lists (§7.6). Returns null when no number starts at `pos`.
 *
 * Exported for `path.ts` — one lexer for the one SVG number grammar.
 */
export function scanNumber(text: string, pos: number): { value: number; next: number } | null {
  let i = pos;
  const start = i;
  if (text[i] === '+' || text[i] === '-') i++;
  let digits = 0;
  while (i < text.length && isDigit(text[i])) {
    i++;
    digits++;
  }
  if (text[i] === '.') {
    i++;
    while (i < text.length && isDigit(text[i])) {
      i++;
      digits++;
    }
  }
  if (digits === 0) return null;
  if (text[i] === 'e' || text[i] === 'E') {
    let j = i + 1;
    if (text[j] === '+' || text[j] === '-') j++;
    let exponentDigits = 0;
    while (j < text.length && isDigit(text[j])) {
      j++;
      exponentDigits++;
    }
    if (exponentDigits > 0) i = j;
    // Without exponent digits the 'e' is not part of the number; leave it
    // for the caller to reject as an unexpected character.
  }
  const value = Number(text.slice(start, i));
  if (!Number.isFinite(value)) return null;
  return { value, next: i };
}

/** Map a point through `m` (x' = a·x + c·y + e, y' = b·x + d·y + f). */
export function applyMatrix(m: Matrix, p: Point): Point {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

/** The matrix product outer·inner: apply `inner` to a point FIRST. */
export function composeTransforms(outer: Matrix, inner: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** translate(tx,ty) — ty defaults to 0 (§7.6). */
export function translateMatrix(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

/** scale(sx,sy) — sy defaults to sx, like SVG scale(2) (§7.6). */
export function scaleMatrix(sx: number, sy: number = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0];
}

/** rotate(deg) about the origin, degrees, y-down screen-clockwise (§7.4). */
export function rotateMatrix(degrees: number): Matrix {
  const rad = (degrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
}

interface TransformFunction {
  minArgs: number;
  maxArgs: number;
  arity: string;
  build: (args: readonly number[]) => Matrix;
}

const TRANSFORM_FUNCTIONS: Record<string, TransformFunction> = {
  matrix: {
    minArgs: 6,
    maxArgs: 6,
    arity: 'exactly 6',
    build: (a) => [a[0], a[1], a[2], a[3], a[4], a[5]],
  },
  translate: {
    minArgs: 1,
    maxArgs: 2,
    arity: '1 or 2',
    build: (a) => translateMatrix(a[0], a.length > 1 ? a[1] : 0),
  },
  scale: {
    minArgs: 1,
    maxArgs: 2,
    arity: '1 or 2',
    build: (a) => scaleMatrix(a[0], a.length > 1 ? a[1] : a[0]),
  },
  rotate: {
    minArgs: 1,
    maxArgs: 3,
    arity: '1 or 3',
    build: (a) => {
      if (a.length < 3) return rotateMatrix(a[0]);
      const cx = a[1];
      const cy = a[2];
      // rotate(a, cx, cy) ≡ translate(cx,cy) rotate(a) translate(-cx,-cy)
      return composeTransforms(
        composeTransforms(translateMatrix(cx, cy), rotateMatrix(a[0])),
        translateMatrix(-cx, -cy),
      );
    },
  },
  skewx: {
    minArgs: 1,
    maxArgs: 1,
    arity: 'exactly 1',
    build: (a) => [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0],
  },
  skewy: {
    minArgs: 1,
    maxArgs: 1,
    arity: 'exactly 1',
    build: (a) => [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0],
  },
};

/**
 * Parse an SVG transform list (§7.6): whitespace-tolerant, comma-or-space
 * argument separators, names case-insensitive like browsers accept.
 * An empty or whitespace-only list is the identity. Never throws.
 */
export function parseTransform(list: string): TransformParseResult {
  const n = list.length;
  let i = 0;
  const fail = (error: string, position: number): TransformParseResult => ({
    ok: false,
    error,
    position: Math.max(0, Math.min(position, n)),
  });
  const skipWsp = (): void => {
    while (i < n && WS.includes(list[i])) i++;
  };

  skipWsp();
  if (i >= n) return { ok: true, matrix: [1, 0, 0, 1, 0, 0] };

  let acc: Matrix | null = null;
  for (;;) {
    const nameStart = i;
    while (i < n && isNameChar(list[i])) i++;
    if (i === nameStart) return fail(`expected a transform function name at position ${i}`, i);
    const name = list.slice(nameStart, i);
    const fn = TRANSFORM_FUNCTIONS[name.toLowerCase()];
    if (fn === undefined) return fail(`unknown transform function "${name}"`, nameStart);
    skipWsp();
    if (list[i] !== '(') return fail(`expected "(" after transform function "${name}"`, i);
    i++; // '('

    const args: number[] = [];
    skipWsp();
    if (i < n && list[i] !== ')') {
      for (;;) {
        const scanned = scanNumber(list, i);
        if (scanned === null) return fail(`expected a number in transform function "${name}"`, i);
        args.push(scanned.value);
        i = scanned.next;
        skipWsp();
        if (i < n && list[i] === ',') {
          i++;
          skipWsp();
          continue; // a comma must be followed by another number
        }
        if (i < n && isNumberStart(list[i])) continue; // bare whitespace separator
        break;
      }
    }
    if (i >= n || list[i] !== ')') return fail(`missing ")" for transform function "${name}"`, i);
    i++; // ')'
    if (args.length < fn.minArgs || args.length > fn.maxArgs) {
      return fail(`transform function "${name}" takes ${fn.arity} argument(s), got ${args.length}`, nameStart);
    }

    // The FIRST transform in a list is the outer matrix (§7.6), so later
    // functions compose on the INSIDE.
    const m = fn.build(args);
    acc = acc === null ? m : composeTransforms(acc, m);

    skipWsp();
    if (i >= n) return { ok: true, matrix: acc };
    if (!isNameChar(list[i])) {
      return fail(`unexpected character "${list[i]}" in transform list`, i);
    }
  }
}
