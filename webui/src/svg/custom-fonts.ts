/**
 * Client-side custom font loader (.ttf / .otf / .woff) using opentype.js (MIT).
 * Lazy-loaded on demand so it adds zero bytes to the initial bundle.
 * Converts glyph outlines into ArtworkStroke[] for outline or hatched plotting.
 */

import type { ArtworkStroke } from '../processing/pipeline.js';
import type { Point2D } from './stamps.js';

export interface CustomFontEntry {
  id: string;
  label: string;
}

interface StoredFont {
  id: string;
  label: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  font: any;
}

const registry = new Map<string, StoredFont>();

export function isCustomFontId(fontId: string): boolean {
  return fontId.startsWith('custom:');
}

export function listCustomFonts(): CustomFontEntry[] {
  return Array.from(registry.values()).map(({ id, label }) => ({ id, label }));
}

export async function loadCustomFont(
  fileName: string,
  buffer: ArrayBuffer,
): Promise<CustomFontEntry> {
  const opentypeMod = await import('opentype.js');
  const opentype = opentypeMod.default ?? opentypeMod;
  const font = opentype.parse(buffer);
  const rawName =
    font.names?.fullName?.en ||
    font.names?.fontFamily?.en ||
    fileName.replace(/\.(ttf|otf|woff2?)$/i, '') ||
    'Custom Font';
  const id = `custom:${rawName}`;
  registry.set(id, { id, label: rawName, font });
  return { id, label: rawName };
}

function sampleQuad(p0: Point2D, p1: Point2D, p2: Point2D, steps = 6): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push({
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    });
  }
  return out;
}

function sampleCubic(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  steps = 8,
): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

export function customFontTextToStrokes(
  fontId: string,
  text: string,
  options: { x: number; y: number; fontSize: number; color: string },
): ArtworkStroke[] | null {
  const entry = registry.get(fontId);
  if (!entry) return null;

  const { x, y, fontSize, color } = options;
  const baselineY = y + fontSize * 0.85;
  const path = entry.font.getPath(text, x, baselineY, fontSize);
  const strokes: ArtworkStroke[] = [];
  let current: Point2D[] = [];

  const flush = (closed: boolean) => {
    if (current.length >= 2) {
      strokes.push({
        points: current,
        color,
        closed,
        filled: closed,
      });
    }
    current = [];
  };

  for (const cmd of path.commands as Array<{
    type: string;
    x?: number;
    y?: number;
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
  }>) {
    if (cmd.type === 'M' && cmd.x !== undefined && cmd.y !== undefined) {
      flush(false);
      current = [{ x: cmd.x, y: cmd.y }];
    } else if (cmd.type === 'L' && cmd.x !== undefined && cmd.y !== undefined) {
      current.push({ x: cmd.x, y: cmd.y });
    } else if (
      cmd.type === 'Q' &&
      cmd.x1 !== undefined &&
      cmd.y1 !== undefined &&
      cmd.x !== undefined &&
      cmd.y !== undefined
    ) {
      const prev = current[current.length - 1] ?? { x: cmd.x, y: cmd.y };
      current.push(...sampleQuad(prev, { x: cmd.x1, y: cmd.y1 }, { x: cmd.x, y: cmd.y }));
    } else if (
      cmd.type === 'C' &&
      cmd.x1 !== undefined &&
      cmd.y1 !== undefined &&
      cmd.x2 !== undefined &&
      cmd.y2 !== undefined &&
      cmd.x !== undefined &&
      cmd.y !== undefined
    ) {
      const prev = current[current.length - 1] ?? { x: cmd.x, y: cmd.y };
      current.push(
        ...sampleCubic(
          prev,
          { x: cmd.x1, y: cmd.y1 },
          { x: cmd.x2, y: cmd.y2 },
          { x: cmd.x, y: cmd.y },
        ),
      );
    } else if (cmd.type === 'Z') {
      if (current.length >= 2) {
        const first = current[0]!;
        const last = current[current.length - 1]!;
        if (Math.hypot(first.x - last.x, first.y - last.y) > 0.01) {
          current.push({ ...first });
        }
      }
      flush(true);
    }
  }
  flush(false);
  return strokes;
}
