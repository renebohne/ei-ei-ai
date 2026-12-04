import { describe, it, expect } from 'vitest';
import {
  createTextLayer,
  createStampLayer,
  createSvgLayer,
  composeLayersToArtwork,
  moveLayer,
  type ArtworkLayer,
} from './layers.js';

describe('artwork layers', () => {
  it('creates and composes editable text layers with font, size, and color', () => {
    const layer = createTextLayer({
      text: 'NOEL',
      font: 'sans',
      fontSize: 14,
      color: '#a3282e',
      x: 10,
      y: 20,
    });
    const art1 = composeLayersToArtwork([layer], 100, 60);
    expect(art1.strokes.length).toBeGreaterThan(0);
    expect(art1.strokes.every((s) => s.color === '#a3282e')).toBe(true);

    // Edit text layer properties non-destructively
    const edited: ArtworkLayer = {
      ...layer,
      text: 'NOEL!',
      font: 'serif',
      fontSize: 22,
      color: '#2e5b3f',
    };
    const art2 = composeLayersToArtwork([edited], 100, 60);
    expect(art2.strokes.length).toBeGreaterThan(art1.strokes.length);
    expect(art2.strokes.every((s) => s.color === '#2e5b3f')).toBe(true);
  });

  it('mirrors a layer horizontally (mirrorX) and vertically (mirrorY) around its center', () => {
    // 'L' is asymmetric in both X and Y
    const base = createTextLayer({
      text: 'L',
      font: 'sans',
      fontSize: 20,
      color: '#111111',
      x: 10,
      y: 10,
    });
    const normal = composeLayersToArtwork([base], 100, 60);
    const mirroredX = composeLayersToArtwork([{ ...base, mirrorX: true }], 100, 60);
    const mirroredY = composeLayersToArtwork([{ ...base, mirrorY: true }], 100, 60);

    // Normal 'L' has its vertical stem on the left (minX) and horizontal foot at bottom (maxY)
    const normalPts = normal.strokes.flatMap((s) => s.points);
    const mxPts = mirroredX.strokes.flatMap((s) => s.points);
    const myPts = mirroredY.strokes.flatMap((s) => s.points);

    // Bounding box stays identical
    const minX = Math.min(...normalPts.map((p) => p.x));
    const maxX = Math.max(...normalPts.map((p) => p.x));
    expect(Math.min(...mxPts.map((p) => p.x))).toBeCloseTo(minX, 4);
    expect(Math.max(...mxPts.map((p) => p.x))).toBeCloseTo(maxX, 4);

    // In 'L', first point is top-left (minX, minY); after mirrorX it becomes top-right (maxX, minY)
    expect(normal.strokes[0].points[0].x).toBeCloseTo(minX, 4);
    expect(mirroredX.strokes[0].points[0].x).toBeCloseTo(maxX, 4);

    // After mirrorY, top-left (minX, minY) becomes bottom-left (minX, maxY)
    const minY = Math.min(...normalPts.map((p) => p.y));
    const maxY = Math.max(...normalPts.map((p) => p.y));
    expect(normal.strokes[0].points[0].y).toBeCloseTo(minY, 4);
    expect(mirroredY.strokes[0].points[0].y).toBeCloseTo(maxY, 4);
    expect(myPts.length).toBe(normalPts.length);
  });

  it('skips hidden layers and preserves layer order', () => {
    const t1 = createTextLayer({ text: 'A', color: '#ff0000' });
    const s1 = createStampLayer({ kind: 'star', color: '#00ff00', cx: 50, cy: 30, size: 20 });
    const svg1 = createSvgLayer({
      name: 'ring.svg',
      width: 100,
      height: 60,
      strokes: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], color: '#0000ff', closed: false, filled: false }],
    });

    const visibleAll = composeLayersToArtwork([t1, s1, svg1], 100, 60);
    expect(visibleAll.strokes.some((s) => s.color === '#00ff00')).toBe(true);

    const hiddenStamp = composeLayersToArtwork([t1, { ...s1, visible: false }, svg1], 100, 60);
    expect(hiddenStamp.strokes.some((s) => s.color === '#00ff00')).toBe(false);
    expect(hiddenStamp.strokes.some((s) => s.color === '#ff0000')).toBe(true);
    expect(hiddenStamp.strokes.some((s) => s.color === '#0000ff')).toBe(true);

    const moved = moveLayer([t1, s1, svg1], svg1.id, 'up');
    expect(moved.map((l) => l.id)).toEqual([t1.id, svg1.id, s1.id]);
  });

  it('scales Y independently without changing X span when scaleY is set', () => {
    const svg = createSvgLayer({
      name: 'box.svg',
      width: 100,
      height: 60,
      strokes: [
        {
          points: [
            { x: 10, y: 10 },
            { x: 90, y: 50 },
          ],
          color: '#111111',
          closed: false,
          filled: false,
        },
      ],
    });
    const scaled = composeLayersToArtwork([{ ...svg, scale: 1, scaleY: 0.5 }], 100, 60);
    const [p0, p1] = scaled.strokes[0]!.points;
    expect(p1!.x - p0!.x).toBeCloseTo(80, 5);
    expect(p1!.y - p0!.y).toBeCloseTo(20, 5);
  });
});
