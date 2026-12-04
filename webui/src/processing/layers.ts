/**
 * Non-destructive layered artwork model for SVG imports, editable vector text,
 * and graphic stamps. Pure TypeScript (no DOM).
 */

import {
  createGraphicStamp,
  textToPolylines,
  type Point2D,
  type StampKind,
  type StrokeFontId,
} from '../svg/stamps.js';
import {
  customFontTextToStrokes,
  isCustomFontId,
} from '../svg/custom-fonts.js';
import type { ArtworkDocument, ArtworkStroke } from './pipeline.js';

export interface BaseLayer {
  id: string;
  name: string;
  visible: boolean;
  mirrorX: boolean;
  mirrorY: boolean;
  rotateDeg: number;
  scale: number;
  scaleY?: number;
}

export interface TextLayer extends BaseLayer {
  kind: 'text';
  text: string;
  font: StrokeFontId;
  fontSize: number;
  color: string;
  x: number;
  y: number;
}

export interface StampLayer extends BaseLayer {
  kind: 'stamp';
  stampKind: StampKind;
  size: number;
  color: string;
  filled: boolean;
  cx: number;
  cy: number;
}

export interface SvgLayer extends BaseLayer {
  kind: 'svg';
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  strokes: ArtworkStroke[];
}

export type ArtworkLayer = TextLayer | StampLayer | SvgLayer;

let nextLayerSeq = 1;
function makeLayerId(prefix: string): string {
  return `${prefix}-${nextLayerSeq++}`;
}

export function createTextLayer(
  opts: Partial<Omit<TextLayer, 'id' | 'kind'>> & { text: string },
): TextLayer {
  return {
    id: makeLayerId('text'),
    kind: 'text',
    name: opts.name ?? `Text: ${opts.text.slice(0, 18)}`,
    visible: opts.visible ?? true,
    text: opts.text,
    font: opts.font ?? 'sans',
    fontSize: opts.fontSize ?? 16,
    color: opts.color ?? '#1e293b',
    x: opts.x ?? 10,
    y: opts.y ?? 22,
    mirrorX: opts.mirrorX ?? false,
    mirrorY: opts.mirrorY ?? false,
    rotateDeg: opts.rotateDeg ?? 0,
    scale: opts.scale ?? 1,
  };
}

export function createStampLayer(
  opts: Partial<Omit<StampLayer, 'id' | 'kind'>> & { kind: StampKind },
): StampLayer {
  return {
    id: makeLayerId('stamp'),
    kind: 'stamp',
    name: opts.name ?? `Stamp: ${opts.kind}`,
    visible: opts.visible ?? true,
    stampKind: opts.kind,
    size: opts.size ?? 24,
    color: opts.color ?? '#1e293b',
    filled:
      opts.filled ??
      (opts.kind === 'star' || opts.kind === 'heart' || opts.kind === 'circle'),
    cx: opts.cx ?? 50,
    cy: opts.cy ?? 30,
    mirrorX: opts.mirrorX ?? false,
    mirrorY: opts.mirrorY ?? false,
    rotateDeg: opts.rotateDeg ?? 0,
    scale: opts.scale ?? 1,
  };
}

export function createSvgLayer(opts: {
  name: string;
  width: number;
  height: number;
  strokes: ArtworkStroke[];
}): SvgLayer {
  return {
    id: makeLayerId('svg'),
    kind: 'svg',
    name: opts.name,
    visible: true,
    width: opts.width,
    height: opts.height,
    offsetX: 0,
    offsetY: 0,
    strokes: opts.strokes,
    mirrorX: false,
    mirrorY: false,
    rotateDeg: 0,
    scale: 1,
  };
}

export function moveLayer(
  layers: readonly ArtworkLayer[],
  id: string,
  direction: 'up' | 'down',
): ArtworkLayer[] {
  const idx = layers.findIndex((l) => l.id === id);
  if (idx < 0) return [...layers];
  const target = direction === 'up' ? idx - 1 : idx + 1;
  if (target < 0 || target >= layers.length) return [...layers];
  const copy = [...layers];
  const [item] = copy.splice(idx, 1);
  copy.splice(target, 0, item);
  return copy;
}

function transformLayerStrokes(
  strokes: readonly ArtworkStroke[],
  layer: BaseLayer,
  offsetX = 0,
  offsetY = 0,
): ArtworkStroke[] {
  if (strokes.length === 0) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const cx = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
  const cy = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;
  const rad = (layer.rotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = (layer.mirrorX ? -1 : 1) * layer.scale;
  const sy = (layer.mirrorY ? -1 : 1) * (layer.scaleY ?? layer.scale);

  const mapPoint = (pt: Point2D): Point2D => {
    const dx = (pt.x - cx) * sx;
    const dy = (pt.y - cy) * sy;
    return {
      x: cx + dx * cos - dy * sin + offsetX,
      y: cy + dx * sin + dy * cos + offsetY,
    };
  };

  return strokes.map((s) => ({
    ...s,
    points: s.points.map(mapPoint),
  }));
}

export function composeLayersToArtwork(
  layers: readonly ArtworkLayer[],
  baseWidth = 100,
  baseHeight = 60,
): ArtworkDocument {
  let width = baseWidth;
  let height = baseHeight;
  const allStrokes: ArtworkStroke[] = [];

  for (const layer of layers) {
    if (!layer.visible) continue;

    if (layer.kind === 'svg') {
      width = Math.max(width, layer.width);
      height = Math.max(height, layer.height);
      allStrokes.push(
        ...transformLayerStrokes(layer.strokes, layer, layer.offsetX, layer.offsetY),
      );
    } else if (layer.kind === 'text') {
      const customStrokes = isCustomFontId(layer.font)
        ? customFontTextToStrokes(layer.font, layer.text, {
            x: layer.x,
            y: layer.y,
            fontSize: layer.fontSize,
            color: layer.color,
          })
        : null;
      const raw: ArtworkStroke[] =
        customStrokes ??
        textToPolylines(layer.text, {
          x: layer.x,
          y: layer.y,
          fontSize: layer.fontSize,
          font: layer.font,
        }).map((pts) => ({
          points: pts,
          color: layer.color,
          closed: false,
          filled: false,
        }));
      width = Math.max(width, layer.x + layer.text.length * layer.fontSize);
      height = Math.max(height, layer.y + layer.fontSize * 1.5);
      allStrokes.push(...transformLayerStrokes(raw, layer));
    } else if (layer.kind === 'stamp') {
      const polys = createGraphicStamp(layer.stampKind, {
        cx: layer.cx,
        cy: layer.cy,
        size: layer.size,
      });
      const raw: ArtworkStroke[] = polys.map((pts) => ({
        points: pts,
        color: layer.color,
        closed: layer.stampKind !== 'grid',
        filled: layer.filled,
      }));
      allStrokes.push(...transformLayerStrokes(raw, layer));
    }
  }

  return { width, height, strokes: allStrokes };
}
