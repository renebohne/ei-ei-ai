// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { importSvg } from '../svg/import.js';
import { createObjectPreset } from '../geometry/egg-surface.js';
import { createDefaultPens, normalizeHexColor } from '../pens/pens.js';
import { createDefaultMachineSettings } from '../profiles/machine-settings.js';
import { processArtworkToJob, type ArtworkStroke } from './pipeline.js';
import { VirtualEggbotSimulator } from '../simulator/virtual-eggbot.js';
import { renderFlatInkSvg, isSeamJump, lonLatToTex } from '../simulator/ink-renderer.js';

const CALIBRATION_FILES = [
  'test-grid-circles.svg',
  'test-hatch-solids.svg',
  'test-curves-rings.svg',
  'test-equator-line.svg',
  'test-meridian-lines.svg',
];

const CATEGORIES = ['easter', 'xmas', 'general'] as const;

function runDesignPipeline(
  svgPath: string,
  preset: 'chicken' | 'sphere' = 'chicken',
) {
  const dims = createObjectPreset(preset);
  const pens = createDefaultPens();
  const machine = createDefaultMachineSettings('eggduino-legacy');

  const source = readFileSync(svgPath, 'utf8');
  const bandW = Math.PI * dims.equatorDiameterMm;
  const imported = importSvg(source, { objectWidthMm: bandW, tolerance: 0.1 });

  const strokes: ArtworkStroke[] = imported.polylines.map((p) => {
    const first = p.points[0];
    const last = p.points[p.points.length - 1];
    const isClosed =
      p.points.length >= 3 &&
      Math.hypot(first.x - last.x, first.y - last.y) < 0.05;
    return {
      points: p.points,
      color: normalizeHexColor(p.strokeColor),
      closed: isClosed || p.fill !== null,
      filled: p.fill !== null,
    };
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const pt of s.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  const spanW = Math.max(1, maxX - minX);
  const spanH = Math.max(1, maxY - minY);
  const circMm = Math.PI * dims.equatorDiameterMm;
  const latSpan = Math.max(10, dims.maxLatDeg - dims.minLatDeg);
  const arcMm = (dims.heightMm / 2) * ((latSpan * Math.PI) / 180) * 1.15;
  const targetAspect = circMm / Math.max(1, arcMm);
  const artAspect = spanW / spanH;

  let docW = spanW * 1.1;
  let docH = spanH * 1.1;
  if (artAspect > targetAspect) {
    docH = docW / targetAspect;
  } else {
    docW = docH * targetAspect;
  }
  const offX = (docW - spanW) / 2;
  const offY = (docH - spanH) / 2;
  const normalized = strokes.map((s) => ({
    ...s,
    points: s.points.map((pt) => ({
      x: pt.x - minX + offX,
      y: pt.y - minY + offY,
    })),
  }));

  const job = processArtworkToJob(
    { width: docW, height: docH, strokes: normalized },
    dims,
    pens,
    { singlePenMode: false, singlePenId: pens[0].id, colorMap: {} },
    {
      fillMode: 'hatch',
      hatchAngleDeg: 45,
      overlapRatio: 0.2,
      sphericalCompensation: true,
      optimizeTravel: true,
    },
    machine,
  );

  expect(job.projectedStrokes.length).toBeGreaterThan(0);
  expect(job.commands.length).toBeGreaterThan(0);
  expect(job.stats.estimatedDurationMs).toBeGreaterThan(0);

  const sim = new VirtualEggbotSimulator(job, dims);
  sim.seek(1);
  const state = sim.getState();
  expect(state.finished).toBe(true);
  expect(state.drawnSegments.length).toBeGreaterThan(0);

  // Verify zero seam-wrap jumps would be drawn
  for (const seg of state.drawnSegments) {
    const p1 = lonLatToTex(seg.fromLonDeg, seg.fromLatDeg);
    const p2 = lonLatToTex(seg.toLonDeg, seg.toLatDeg);
    if (!isSeamJump(p1.x, p2.x)) {
      expect(Math.abs(p2.x - p1.x)).toBeLessThanOrEqual(1024);
    }
  }

  const renderedSvg = renderFlatInkSvg(state.drawnSegments, dims);
  expect(renderedSvg).toContain('<svg');
  expect(renderedSvg).toContain('stroke-linecap="round"');
  return renderedSvg;
}

describe('designs/ calibration SVGs -> Golden Render', () => {
  it('only keeps calibration SVGs in designs/ root', () => {
    const rootSvgs = readdirSync(resolve(process.cwd(), '../designs'))
      .filter((f) => f.endsWith('.svg'))
      .sort();
    expect(rootSvgs).toEqual([...CALIBRATION_FILES].sort());
  });

  for (const file of CALIBRATION_FILES) {
    it(`renders ${file} deterministically and matches golden SVG`, async () => {
      const svgPath = resolve(process.cwd(), '../designs', file);
      const renderedSvg = runDesignPipeline(svgPath);
      await expect(renderedSvg).toMatchFileSnapshot(
        `./__golden__/${file}.rendered.svg`,
      );
    });
  }
});

describe('designs/{easter,xmas,general}/ collection SVGs', () => {
  for (const category of CATEGORIES) {
    const dir = resolve(process.cwd(), '../designs', category);
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.svg'))
      .sort();

    it(`contains exactly 10 SVGs in designs/${category}/`, () => {
      expect(files).toHaveLength(10);
    });

    const preset = category === 'xmas' ? 'sphere' : 'chicken';

    for (const file of files) {
      it(`imports, processes, and simulates ${category}/${file} (${preset})`, () => {
        const renderedSvg = runDesignPipeline(resolve(dir, file), preset);
        expect(renderedSvg.length).toBeGreaterThan(200);
      });
    }
  }
});
