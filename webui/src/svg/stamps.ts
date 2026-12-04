/**
 * Single-line vector stroke font and simple geometric stamps for EggBot plotting.
 * Coordinates are in artwork space (origin top-left or centered as specified).
 */

import hersheyFonts from 'hersheytext/hersheytext.min.json';
import { parsePath, samplePath } from './path.js';

export interface Point2D {
  x: number;
  y: number;
}

export type StampKind = 'circle' | 'star' | 'heart' | 'border' | 'grid';

export type StrokeFontId =
  | 'sans'
  | 'serif'
  | 'mono'
  | 'script'
  | 'futural'
  | 'futuram'
  | 'timesr'
  | 'timesi'
  | 'timesib'
  | 'timesrb'
  | 'scripts'
  | 'scriptc'
  | 'cursive'
  | 'gothicger'
  | 'gothiceng'
  | 'gothicita'
  | (string & {});

export const STROKE_FONTS: readonly { id: StrokeFontId; label: string }[] = [
  { id: 'sans', label: 'Sans (Built-in)' },
  { id: 'serif', label: 'Serif (Built-in)' },
  { id: 'mono', label: 'Mono (Built-in)' },
  { id: 'script', label: 'Script (Built-in)' },
  { id: 'futural', label: 'Hershey Sans (Single-Line)' },
  { id: 'futuram', label: 'Hershey Sans Medium' },
  { id: 'timesr', label: 'Hershey Serif' },
  { id: 'timesi', label: 'Hershey Serif Italic' },
  { id: 'timesrb', label: 'Hershey Serif Bold' },
  { id: 'timesib', label: 'Hershey Serif Bold Italic' },
  { id: 'scripts', label: 'Hershey Script (Cursive)' },
  { id: 'scriptc', label: 'Hershey Script Bold' },
  { id: 'cursive', label: 'Hershey Cursive' },
  { id: 'gothicger', label: 'Hershey Gothic German' },
  { id: 'gothiceng', label: 'Hershey Gothic English' },
  { id: 'gothicita', label: 'Hershey Gothic Italian' },
];

const HERSHEY_FONT_IDS = new Set<string>([
  'futural',
  'futuram',
  'timesr',
  'timesi',
  'timesib',
  'timesrb',
  'scripts',
  'scriptc',
  'cursive',
  'gothicger',
  'gothiceng',
  'gothicita',
]);

function hersheyTextToPolylines(
  text: string,
  fontId: string,
  x: number,
  y: number,
  fontSize: number,
): Point2D[][] {
  const fontData = (hersheyFonts as Record<string, { chars: Array<{ d: string; o: number } | null> }>)[
    fontId
  ];
  if (!fontData?.chars) return [];

  const lines = text.split(/\r?\n/);
  const out: Point2D[][] = [];
  const lineHeight = fontSize * 1.35;
  const scale = fontSize / 21;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li] ?? '';
    if (!line) continue;
    let cursorX = 0;
    const lineY = y + li * lineHeight;

    for (const ch of line) {
      const code = ch.charCodeAt(0) - 33;
      if (code < 0) {
        cursorX += 8 * 1.68;
        continue;
      }
      const g = fontData.chars[code];
      if (!g) {
        cursorX += 8 * 1.68;
        continue;
      }
      if (g.d) {
        const parsed = parsePath(g.d);
        if (parsed.ok) {
          const subpaths = samplePath(parsed.commands, { tolerance: 0.1 });
          for (const pts of subpaths) {
            if (pts.length >= 2) {
              out.push(
                pts.map((pt) => ({
                  x: x + (cursorX + pt.x) * scale,
                  y: lineY + (pt.y - 1) * scale,
                })),
              );
            }
          }
        }
      }
      cursorX += (Number(g.o) || 8) * 1.68;
    }
  }
  return out;
}

/**
 * Minimalist 4x6 single-line Hershey-inspired glyph strokes.
 * Each glyph is a list of polylines in normalized [0..1] x [0..1] cell space.
 */
const GLYPHS: Record<string, number[][][]> = {
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.2, 0.65], [0.8, 0.65]]],
  B: [[[0, 1], [0, 0], [0.75, 0], [0.95, 0.15], [0.95, 0.35], [0.75, 0.5], [0, 0.5]], [[0.75, 0.5], [1, 0.65], [1, 0.85], [0.75, 1], [0, 1]]],
  C: [[[1, 0.15], [0.75, 0], [0.25, 0], [0, 0.2], [0, 0.8], [0.25, 1], [0.75, 1], [1, 0.85]]],
  D: [[[0, 0], [0, 1], [0.65, 1], [1, 0.75], [1, 0.25], [0.65, 0], [0, 0]]],
  E: [[[1, 0], [0, 0], [0, 1], [1, 1]], [[0, 0.5], [0.75, 0.5]]],
  F: [[[1, 0], [0, 0], [0, 1]], [[0, 0.5], [0.75, 0.5]]],
  G: [[[1, 0.15], [0.75, 0], [0.25, 0], [0, 0.2], [0, 0.8], [0.25, 1], [0.8, 1], [1, 0.8], [1, 0.55], [0.55, 0.55]]],
  H: [[[0, 0], [0, 1]], [[1, 0], [1, 1]], [[0, 0.5], [1, 0.5]]],
  I: [[[0.2, 0], [0.8, 0]], [[0.5, 0], [0.5, 1]], [[0.2, 1], [0.8, 1]]],
  J: [[[0.2, 0], [0.9, 0]], [[0.7, 0], [0.7, 0.8], [0.45, 1], [0.2, 1], [0, 0.8]]],
  K: [[[0, 0], [0, 1]], [[1, 0], [0, 0.55], [1, 1]]],
  L: [[[0, 0], [0, 1], [1, 1]]],
  M: [[[0, 1], [0, 0], [0.5, 0.55], [1, 0], [1, 1]]],
  N: [[[0, 1], [0, 0], [1, 1], [1, 0]]],
  O: [[[0.25, 0], [0.75, 0], [1, 0.2], [1, 0.8], [0.75, 1], [0.25, 1], [0, 0.8], [0, 0.2], [0.25, 0]]],
  P: [[[0, 1], [0, 0], [0.75, 0], [1, 0.15], [1, 0.38], [0.75, 0.52], [0, 0.52]]],
  Q: [[[0.25, 0], [0.75, 0], [1, 0.2], [1, 0.8], [0.75, 1], [0.25, 1], [0, 0.8], [0, 0.2], [0.25, 0]], [[0.6, 0.7], [1, 1]]],
  R: [[[0, 1], [0, 0], [0.75, 0], [1, 0.15], [1, 0.35], [0.75, 0.5], [0, 0.5]], [[0.55, 0.5], [1, 1]]],
  S: [[[1, 0.15], [0.75, 0], [0.25, 0], [0, 0.15], [0, 0.38], [0.25, 0.5], [0.75, 0.5], [1, 0.62], [1, 0.85], [0.75, 1], [0.25, 1], [0, 0.85]]],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
  U: [[[0, 0], [0, 0.8], [0.25, 1], [0.75, 1], [1, 0.8], [1, 0]]],
  V: [[[0, 0], [0.5, 1], [1, 0]]],
  W: [[[0, 0], [0.25, 1], [0.5, 0.45], [0.75, 1], [1, 0]]],
  X: [[[0, 0], [1, 1]], [[1, 0], [0, 1]]],
  Y: [[[0, 0], [0.5, 0.5], [1, 0]], [[0.5, 0.5], [0.5, 1]]],
  Z: [[[0, 0], [1, 0], [0, 1], [1, 1]]],
  '0': [[[0.25, 0], [0.75, 0], [1, 0.2], [1, 0.8], [0.75, 1], [0.25, 1], [0, 0.8], [0, 0.2], [0.25, 0]], [[0.15, 0.85], [0.85, 0.15]]],
  '1': [[[0.25, 0.2], [0.55, 0], [0.55, 1]], [[0.2, 1], [0.9, 1]]],
  '2': [[[0, 0.2], [0.25, 0], [0.75, 0], [1, 0.2], [1, 0.42], [0, 1], [1, 1]]],
  '3': [[[0, 0.15], [0.25, 0], [0.75, 0], [1, 0.18], [1, 0.38], [0.75, 0.48], [0.4, 0.48]], [[0.75, 0.48], [1, 0.62], [1, 0.85], [0.75, 1], [0.25, 1], [0, 0.85]]],
  '4': [[[0.75, 1], [0.75, 0], [0, 0.68], [1, 0.68]]],
  '5': [[[1, 0], [0.1, 0], [0, 0.45], [0.75, 0.45], [1, 0.6], [1, 0.85], [0.75, 1], [0.2, 1], [0, 0.85]]],
  '6': [[[0.85, 0.1], [0.65, 0], [0.25, 0], [0, 0.25], [0, 0.8], [0.25, 1], [0.75, 1], [1, 0.8], [1, 0.6], [0.75, 0.45], [0, 0.45]]],
  '7': [[[0, 0], [1, 0], [0.35, 1]]],
  '8': [[[0.25, 0.48], [0, 0.35], [0, 0.15], [0.25, 0], [0.75, 0], [1, 0.15], [1, 0.35], [0.75, 0.48], [0.25, 0.48], [0, 0.62], [0, 0.85], [0.25, 1], [0.75, 1], [1, 0.85], [1, 0.62], [0.75, 0.48]]],
  '9': [[[1, 0.52], [0.25, 0.52], [0, 0.38], [0, 0.18], [0.25, 0], [0.75, 0], [1, 0.2], [1, 0.78], [0.75, 1], [0.3, 1], [0.1, 0.88]]],
  '-': [[[0.15, 0.5], [0.85, 0.5]]],
  '+': [[[0.5, 0.2], [0.5, 0.8]], [[0.15, 0.5], [0.85, 0.5]]],
  '.': [[[0.45, 0.9], [0.55, 0.9], [0.55, 1], [0.45, 1], [0.45, 0.9]]],
  '!': [[[0.5, 0], [0.5, 0.7]], [[0.46, 0.9], [0.54, 0.9], [0.54, 1], [0.46, 1], [0.46, 0.9]]],
  '?': [[[0.1, 0.2], [0.3, 0], [0.75, 0], [0.95, 0.18], [0.95, 0.38], [0.5, 0.55], [0.5, 0.72]], [[0.46, 0.9], [0.54, 0.9], [0.54, 1], [0.46, 1], [0.46, 0.9]]],
  ':': [[[0.45, 0.25], [0.55, 0.25], [0.55, 0.35], [0.45, 0.35], [0.45, 0.25]], [[0.45, 0.75], [0.55, 0.75], [0.55, 0.85], [0.45, 0.85], [0.45, 0.75]]],
  '/': [[[0.1, 1], [0.9, 0]]],
};

export function textToPolylines(
  text: string,
  options: {
    x: number;
    y: number;
    fontSize: number;
    letterSpacing?: number;
    font?: StrokeFontId;
  },
): Point2D[][] {
  const { x, y, fontSize, font = 'sans' } = options;
  if (HERSHEY_FONT_IDS.has(font)) {
    return hersheyTextToPolylines(text, font, x, y, fontSize);
  }
  const defaultSpacing =
    font === 'mono' ? 0.45 : font === 'script' ? 0.22 : 0.35;
  const letterSpacing = options.letterSpacing ?? defaultSpacing;
  const charW =
    font === 'mono'
      ? fontSize * 0.72
      : font === 'script'
        ? fontSize * 0.6
        : fontSize * 0.65;
  const charH = fontSize;
  const advance = charW + fontSize * letterSpacing;
  const slant = font === 'script' ? fontSize * 0.24 : 0;
  const serifHalf = font === 'serif' ? charW * 0.18 : 0;
  const strokes: Point2D[][] = [];

  const upper = text.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    if (ch === ' ') continue;
    const glyph = GLYPHS[ch];
    if (!glyph) continue;
    const ox = x + i * advance;
    for (const poly of glyph) {
      strokes.push(
        poly.map(([gx, gy]) => ({
          x: ox + gx * charW + (1 - gy) * slant,
          y: y + gy * charH,
        })),
      );

      // Add crisp serif ticks at vertical stem endpoints when font === 'serif'
      if (serifHalf > 0 && poly.length >= 2) {
        for (const [endIdx, adjIdx] of [
          [0, 1],
          [poly.length - 1, poly.length - 2],
        ] as const) {
          const [gx, gy] = poly[endIdx];
          const [ax, ay] = poly[adjIdx];
          const isVertical = Math.abs(gx - ax) < 0.15 && Math.abs(gy - ay) > 0.2;
          if (isVertical && (gy === 0 || gy === 1)) {
            const px = ox + gx * charW;
            const py = y + gy * charH;
            strokes.push([
              { x: px - serifHalf, y: py },
              { x: px + serifHalf, y: py },
            ]);
          }
        }
      }
    }
  }
  return strokes;
}

export function createGraphicStamp(
  kind: StampKind,
  options: { cx: number; cy: number; size: number },
): Point2D[][] {
  const { cx, cy, size } = options;
  const r = size / 2;

  switch (kind) {
    case 'circle': {
      const n = 32;
      const pts: Point2D[] = [];
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * Math.PI * 2;
        pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
      }
      return [pts];
    }
    case 'star': {
      const pts: Point2D[] = [];
      for (let i = 0; i <= 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rad = i % 2 === 0 ? r : r * 0.42;
        pts.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
      }
      return [pts];
    }
    case 'heart': {
      const n = 36;
      const pts: Point2D[] = [];
      const scale = r / 17;
      for (let i = 0; i <= n; i++) {
        const t = (i / n) * Math.PI * 2;
        const hx = 16 * Math.pow(Math.sin(t), 3);
        const hy = -(
          13 * Math.cos(t) -
          5 * Math.cos(2 * t) -
          2 * Math.cos(3 * t) -
          Math.cos(4 * t)
        );
        pts.push({ x: cx + hx * scale, y: cy + hy * scale });
      }
      return [pts];
    }
    case 'border': {
      return [
        [
          { x: cx - r, y: cy - r },
          { x: cx + r, y: cy - r },
          { x: cx + r, y: cy + r },
          { x: cx - r, y: cy + r },
          { x: cx - r, y: cy - r },
        ],
      ];
    }
    case 'grid': {
      const lines: Point2D[][] = [];
      const steps = 4;
      for (let i = 0; i <= steps; i++) {
        const offset = -r + (i / steps) * size;
        lines.push([
          { x: cx - r, y: cy + offset },
          { x: cx + r, y: cy + offset },
        ]);
        lines.push([
          { x: cx + offset, y: cy - r },
          { x: cx + offset, y: cy + r },
        ]);
      }
      return lines;
    }
  }
}
