/**
 * Pen-up travel optimization: Nearest-Neighbor + 2-Opt + stroke reversal,
 * plus per-pen grouping to minimize pen swaps.
 */

import type { Point2D } from './hatch.js';

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function totalTravelDistance(strokes: ReadonlyArray<readonly Point2D[]>): number {
  let total = 0;
  for (let i = 1; i < strokes.length; i++) {
    const prev = strokes[i - 1];
    const curr = strokes[i];
    if (prev.length === 0 || curr.length === 0) continue;
    total += dist(prev[prev.length - 1], curr[0]);
  }
  return total;
}

export function optimizeStrokeOrder(
  strokes: ReadonlyArray<readonly Point2D[]>,
): Point2D[][] {
  const nonEmpty = strokes.filter((s) => s.length >= 2).map((s) => s.map((p) => ({ ...p })));
  if (nonEmpty.length <= 1) return nonEmpty;

  // 1. Greedy Nearest-Neighbor with direction reversal
  const remaining = nonEmpty.slice(1);
  const tour: Point2D[][] = [nonEmpty[0]];
  let cursor = nonEmpty[0][nonEmpty[0].length - 1];

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestReverse = false;
    let bestDist = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const s = remaining[i];
      const dStart = dist(cursor, s[0]);
      const dEnd = dist(cursor, s[s.length - 1]);
      if (dStart < bestDist) {
        bestDist = dStart;
        bestIdx = i;
        bestReverse = false;
      }
      if (dEnd < bestDist) {
        bestDist = dEnd;
        bestIdx = i;
        bestReverse = true;
      }
    }

    const chosen = remaining.splice(bestIdx, 1)[0];
    if (bestReverse) chosen.reverse();
    tour.push(chosen);
    cursor = chosen[chosen.length - 1];
  }

  // 2. Bounded 2-Opt pass to untangle crossings
  const n = tour.length;
  let improved = true;
  let passes = 0;
  while (improved && passes < 8) {
    improved = false;
    passes++;
    for (let i = 0; i < n - 2; i++) {
      for (let j = i + 2; j < n; j++) {
        const aEnd = tour[i][tour[i].length - 1];
        const bStart = tour[i + 1][0];
        const cEnd = tour[j][tour[j].length - 1];
        const dStart = j + 1 < n ? tour[j + 1][0] : null;

        const currentCost =
          dist(aEnd, bStart) + (dStart ? dist(cEnd, dStart) : 0);
        const swappedCost =
          dist(aEnd, cEnd) + (dStart ? dist(bStart, dStart) : 0);

        if (swappedCost + 1e-6 < currentCost) {
          // Reverse sub-segment [i+1 .. j] and reverse each polyline inside it
          const slice = tour.slice(i + 1, j + 1).reverse();
          for (const poly of slice) poly.reverse();
          tour.splice(i + 1, j - i, ...slice);
          improved = true;
        }
      }
    }
  }

  return tour;
}

export interface PenStroke {
  penId: string;
  points: Point2D[];
}

export function groupAndOptimizeByPen(
  strokes: ReadonlyArray<PenStroke>,
): PenStroke[] {
  const groups = new Map<string, Point2D[][]>();
  for (const s of strokes) {
    const list = groups.get(s.penId);
    if (list) list.push(s.points);
    else groups.set(s.penId, [s.points]);
  }

  const output: PenStroke[] = [];
  for (const [penId, polyList] of groups) {
    const optimized = optimizeStrokeOrder(polyList);
    for (const points of optimized) {
      output.push({ penId, points });
    }
  }
  return output;
}
