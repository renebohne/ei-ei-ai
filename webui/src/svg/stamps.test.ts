import { describe, it, expect } from 'vitest';
import {
  textToPolylines,
  createGraphicStamp,
  STROKE_FONTS,
  type StrokeFontId,
} from './stamps.js';

describe('stroke-font text & graphic stamps', () => {
  it('renders single-line vector polylines for alphanumeric text', () => {
    const strokes = textToPolylines('EGG 2026!', {
      x: 10,
      y: 20,
      fontSize: 12,
    });
    expect(strokes.length).toBeGreaterThan(5);
    for (const poly of strokes) {
      expect(poly.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('supports distinct built-in, Hershey, and EMS single-line vector stroke fonts', () => {
    const ids = STROKE_FONTS.map((f) => f.id);
    expect(ids).toEqual(
      expect.arrayContaining(['sans', 'serif', 'mono', 'script', 'futural', 'timesr', 'scripts', 'gothicger']),
    );
    const outputs = new Map<StrokeFontId, ReturnType<typeof textToPolylines>>();
    for (const { id } of STROKE_FONTS) {
      const polys = textToPolylines('HI', { x: 0, y: 0, fontSize: 16, font: id });
      expect(polys.length).toBeGreaterThan(0);
      outputs.set(id, polys);
    }
    // Serif adds serif strokes compared to sans
    expect(outputs.get('serif')!.length).toBeGreaterThan(outputs.get('sans')!.length);
    // Script slants top points right relative to bottom points
    const sansFirst = outputs.get('sans')![0];
    const scriptFirst = outputs.get('script')![0];
    expect(scriptFirst[0].x).not.toBeCloseTo(sansFirst[0].x, 2);
  });

  it('generates closed star, circle, heart, and border stamps', () => {
    const circle = createGraphicStamp('circle', { cx: 50, cy: 50, size: 20 });
    expect(circle.length).toBe(1);
    expect(circle[0].length).toBeGreaterThanOrEqual(16);

    const star = createGraphicStamp('star', { cx: 50, cy: 50, size: 20 });
    expect(star.length).toBe(1);
    expect(star[0].length).toBe(11); // 5 outer + 5 inner + close

    const heart = createGraphicStamp('heart', { cx: 50, cy: 50, size: 20 });
    expect(heart.length).toBe(1);
    expect(heart[0].length).toBeGreaterThanOrEqual(20);

    const border = createGraphicStamp('border', { cx: 50, cy: 50, size: 40 });
    expect(border.length).toBe(1);
    expect(border[0].length).toBe(5);
  });
});
