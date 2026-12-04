import { describe, it, expect } from 'vitest';
import {
  createDefaultPens,
  extractSvgColors,
  resolvePenAssignments,
  type PenProfile,
} from './pens.js';

describe('pens & color mapping', () => {
  it('provides sensible default physical pen presets', () => {
    const pens = createDefaultPens();
    expect(pens.length).toBeGreaterThanOrEqual(3);
    expect(pens[0].tipWidthMm).toBeGreaterThan(0);
    expect(pens[0].drawSpeedMmPerSec).toBeGreaterThan(0);
    expect(pens[0].speedPct).toBe(100);
    expect(pens[0].servoDownOffset).toBe(0);
  });

  it('extracts unique normalized hex colors from strokes', () => {
    const colors = extractSvgColors([
      { color: '#FF0000' },
      { color: '#ff0000' },
      { color: '#00AA55' },
      { color: undefined },
    ]);
    expect(colors).toEqual(['#ff0000', '#00aa55']);
  });

  it('maps each color to its assigned pen, or overrides all with a single pen', () => {
    const pens: PenProfile[] = createDefaultPens();
    const mapping = {
      '#ff0000': pens[1].id,
      '#00aa55': pens[2].id,
    };

    const multi = resolvePenAssignments(['#ff0000', '#00aa55', '#999999'], pens, {
      singlePenMode: false,
      singlePenId: pens[0].id,
      colorMap: mapping,
    });
    expect(multi['#ff0000'].id).toBe(pens[1].id);
    expect(multi['#00aa55'].id).toBe(pens[2].id);
    expect(multi['#999999'].id).toBe(pens[0].id); // fallback to primary

    const single = resolvePenAssignments(['#ff0000', '#00aa55'], pens, {
      singlePenMode: true,
      singlePenId: pens[1].id,
      colorMap: mapping,
    });
    expect(single['#ff0000'].id).toBe(pens[1].id);
    expect(single['#00aa55'].id).toBe(pens[1].id);
  });
});
