/**
 * Headless, DOM-free flat ink-map projection & golden SVG renderer.
 * Shared coordinate & physical nib-width math with egg-viewer.ts so automated
 * Node/Vitest tests verify the exact same output as the browser simulator.
 */

import type { ObjectDimensions } from '../geometry/egg-surface.js';
import type { InkSegment } from './virtual-eggbot.js';

export const TEX_W = 2048;
export const TEX_H = 1024;

export function lonLatToTex(
  lonDeg: number,
  latDeg: number,
): { x: number; y: number } {
  const lon = (((lonDeg + 180) % 360) + 360) % 360 - 180;
  const u = (lon + 180) / 360;
  const v = (90 - Math.max(-90, Math.min(90, latDeg))) / 180;
  return { x: u * TEX_W, y: v * TEX_H };
}

export function mmToTexPx(mm: number, dims: ObjectDimensions): number {
  const circ = Math.max(10, Math.PI * dims.equatorDiameterMm);
  return Math.max(1.5, (mm / circ) * TEX_W);
}

export function isSeamJump(x1: number, x2: number): boolean {
  return Math.abs(x2 - x1) > TEX_W * 0.5;
}

export function renderFlatInkSvg(
  segments: readonly InkSegment[],
  dims: ObjectDimensions,
): string {
  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TEX_W} ${TEX_H}" width="${TEX_W}" height="${TEX_H}">`,
    `  <rect width="${TEX_W}" height="${TEX_H}" fill="#f6f1e7"/>`,
  ];

  // Safe latitude bounds
  for (const bound of [dims.minLatDeg, dims.maxLatDeg]) {
    const y = (((90 - bound) / 180) * TEX_H).toFixed(1);
    lines.push(
      `  <line x1="0" y1="${y}" x2="${TEX_W}" y2="${y}" stroke="#f59e0b" stroke-opacity="0.45" stroke-width="2" stroke-dasharray="10,8"/>`,
    );
  }

  for (const seg of segments) {
    const p1 = lonLatToTex(seg.fromLonDeg, seg.fromLatDeg);
    const p2 = lonLatToTex(seg.toLonDeg, seg.toLatDeg);
    if (isSeamJump(p1.x, p2.x)) continue;
    const w = mmToTexPx(seg.tipWidthMm, dims).toFixed(2);
    lines.push(
      `  <line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${seg.color}" stroke-width="${w}" stroke-linecap="round"/>`,
    );
  }

  lines.push('</svg>');
  return lines.join('\n');
}
