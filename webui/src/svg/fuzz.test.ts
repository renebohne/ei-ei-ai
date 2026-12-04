// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { importSvg, SvgImportError } from './import.js';

const DEFAULT_OPTS = {
  objectWidthMm: 100,
  objectHeightMm: 50,
};

function assertFiniteResult(source: string): void {
  try {
    const res = importSvg(source, DEFAULT_OPTS);
    for (const poly of res.polylines) {
      for (const pt of poly.points) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
    }
  } catch (err) {
    expect(err).toBeInstanceOf(SvgImportError);
  }
}

describe('SVG malformed-input & fuzz corpus (issue 037)', () => {
  it('rejects malformed XML and non-SVG roots with SvgImportError', () => {
    const badDocs = [
      '',
      '   \n\t  ',
      '<svg><path d="M0 0 L10 10"',
      '<svg><g></svg></g>',
      '<html><body>not svg</body></html>',
      '<not-svg xmlns="http://www.w3.org/2000/svg"/>',
      '<svg viewBox="0 0 0 100"><path d="M0 0 L10 10"/></svg>',
      '<svg viewBox="abc def ghi jkl"><path d="M0 0 L10 10"/></svg>',
    ];
    for (const doc of badDocs) {
      expect(() => importSvg(doc, DEFAULT_OPTS)).toThrow(SvgImportError);
    }
  });

  it('handles empty SVG documents cleanly', () => {
    const empty1 = importSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"/>', DEFAULT_OPTS);
    expect(empty1.polylines).toEqual([]);
    const empty2 = importSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><g/></svg>', DEFAULT_OPTS);
    expect(empty2.polylines).toEqual([]);
  });

  it('never emits NaN or Infinity coordinates on huge numbers or degenerate transforms', () => {
    const trickySvgs = [
      '<svg viewBox="0 0 100 100"><path d="M 1e308 1e308 L -1e308 -1e308"/></svg>',
      '<svg viewBox="0 0 100 100"><path d="M 1e309 0 L 10 10"/></svg>',
      '<svg viewBox="0 0 100 100"><g transform="matrix(0,0,0,0,0,0)"><path d="M 0 0 L 50 50"/></g></svg>',
      '<svg viewBox="0 0 100 100"><g transform="skewX(90)"><path d="M 0 0 L 50 50"/></g></svg>',
      '<svg viewBox="0 0 100 100"><g transform="translate(1e308,0)"><g transform="scale(1e10)"><path d="M 1 1 L 2 2"/></g></g></svg>',
      '<svg viewBox="0 0 100 100"><g transform="rotate(NaN)"><path d="M 0 0 L 10 10"/></g></svg>',
      '<svg viewBox="0 0 100 100"><g transform="garbage(1,2)"><path d="M 0 0 L 10 10"/></g></svg>',
      '<svg viewBox="0 0 100 100"><path d="M NaN Infinity L 10 20 Z"/><path d="A 0 0 0 0 0 10 10"/><path d="???"/></svg>',
      '<svg viewBox="0 0 100 100"><rect x="1e308" y="0" width="1e308" height="10"/><circle cx="0" cy="0" r="1e308"/></svg>',
    ];
    for (const svg of trickySvgs) {
      assertFiniteResult(svg);
    }
  });

  it('handles deeply nested <g> elements (10000 levels) without stack overflow', () => {
    const depth = 10000;
    const open = '<g>'.repeat(depth);
    const close = '</g>'.repeat(depth);
    const deepSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${open}<path d="M 10 10 L 90 90"/>${close}</svg>`;
    const res = importSvg(deepSvg, DEFAULT_OPTS);
    expect(res.polylines.length).toBe(1);
    expect(res.polylines[0].points.length).toBeGreaterThanOrEqual(2);
  });
});
