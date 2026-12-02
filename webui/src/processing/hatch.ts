/**
 * Solid fill algorithms: Parallel Hatch, Cross-Hatch, and Concentric Fill.
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface HatchOptions {
  /** Line-to-line spacing (typically pen.tipWidthMm * (1 - overlap)). */
  spacing: number;
  /** Primary hatch angle in degrees. */
  angleDeg?: number;
  /** Optional inward margin from polygon boundary. */
  inset?: number;
}

function rotatePoint(p: Point2D, rad: number): Point2D {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

function insetPolygon(poly: readonly Point2D[], inset: number): Point2D[] {
  if (inset <= 0 || poly.length < 3) return poly.map((p) => ({ ...p }));
  let cx = 0;
  let cy = 0;
  for (const p of poly) {
    cx += p.x;
    cy += p.y;
  }
  cx /= poly.length;
  cy /= poly.length;

  return poly.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy);
    if (len <= inset) return { x: cx, y: cy };
    const scale = (len - inset) / len;
    return { x: cx + dx * scale, y: cy + dy * scale };
  });
}

export function generateParallelHatch(
  polygon: readonly Point2D[],
  options: HatchOptions,
): Point2D[][] {
  const spacing = Math.max(0.05, options.spacing);
  const angleRad = ((options.angleDeg ?? 45) * Math.PI) / 180;
  const poly = insetPolygon(polygon, options.inset ?? 0);
  if (poly.length < 3) return [];

  const rotated = poly.map((p) => rotatePoint(p, -angleRad));
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of rotated) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const result: Point2D[][] = [];
  let rowIdx = 0;
  for (let y = minY + spacing * 0.5; y <= maxY - spacing * 0.25; y += spacing) {
    const xs: number[] = [];
    for (let i = 0; i < rotated.length; i++) {
      const a = rotated[i];
      const b = rotated[(i + 1) % rotated.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        const t = (y - a.y) / (b.y - a.y);
        xs.push(a.x + t * (b.x - a.x));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const p0 = rotatePoint({ x: xs[k], y }, angleRad);
      const p1 = rotatePoint({ x: xs[k + 1], y }, angleRad);
      result.push(rowIdx % 2 === 0 ? [p0, p1] : [p1, p0]);
    }
    rowIdx++;
  }
  return result;
}

export function generateCrossHatch(
  polygon: readonly Point2D[],
  options: HatchOptions & { secondaryAngleDeg?: number },
): Point2D[][] {
  const primary = options.angleDeg ?? 45;
  const secondary = options.secondaryAngleDeg ?? primary + 90;
  return [
    ...generateParallelHatch(polygon, { ...options, angleDeg: primary }),
    ...generateParallelHatch(polygon, { ...options, angleDeg: secondary }),
  ];
}

export function generateConcentricFill(
  polygon: readonly Point2D[],
  options: { spacing: number; inset?: number },
): Point2D[][] {
  const spacing = Math.max(0.05, options.spacing);
  if (polygon.length < 3) return [];

  let cx = 0;
  let cy = 0;
  for (const p of polygon) {
    cx += p.x;
    cy += p.y;
  }
  cx /= polygon.length;
  cy /= polygon.length;

  let maxR = 0;
  for (const p of polygon) {
    maxR = Math.max(maxR, Math.hypot(p.x - cx, p.y - cy));
  }
  if (maxR <= 0) return [];

  const loops: Point2D[][] = [];
  const startInset = options.inset ?? 0;
  for (let d = startInset; d < maxR - spacing * 0.25; d += spacing) {
    const scale = (maxR - d) / maxR;
    if (scale <= 0.05) break;
    const loop = polygon.map((p) => ({
      x: cx + (p.x - cx) * scale,
      y: cy + (p.y - cy) * scale,
    }));
    loop.push({ ...loop[0] });
    loops.push(loop);
  }
  return loops;
}
