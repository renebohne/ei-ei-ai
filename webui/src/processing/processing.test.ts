import { describe, it, expect } from 'vitest';
import {
  generateParallelHatch,
  generateCrossHatch,
  generateConcentricFill,
} from './hatch.js';
import {
  optimizeStrokeOrder,
  totalTravelDistance,
  groupAndOptimizeByPen,
} from './travel-optimizer.js';
import { processArtworkToJob, scaleMoveDurationMs } from './pipeline.js';
import { createObjectPreset } from '../geometry/egg-surface.js';
import { createDefaultPens } from '../pens/pens.js';
import { createDefaultMachineSettings } from '../profiles/machine-settings.js';

const SQUARE = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

describe('fill algorithms (hatch, cross-hatch, concentric)', () => {
  it('generates parallel hatch lines inside a polygon at arbitrary angle', () => {
    const lines = generateParallelHatch(SQUARE, { spacing: 2, angleDeg: 0, inset: 0.5 });
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const seg of lines) {
      expect(seg.length).toBe(2);
      expect(seg[0].y).toBeCloseTo(seg[1].y, 4);
      expect(seg[0].x).toBeGreaterThanOrEqual(0);
      expect(seg[0].x).toBeLessThanOrEqual(10);
    }
  });

  it('generates cross-hatch with roughly double the strokes of parallel hatch', () => {
    const single = generateParallelHatch(SQUARE, { spacing: 2, angleDeg: 45 });
    const cross = generateCrossHatch(SQUARE, { spacing: 2, angleDeg: 45 });
    expect(cross.length).toBeGreaterThan(single.length);
  });

  it('generates concentric inward loops for a closed polygon', () => {
    const loops = generateConcentricFill(SQUARE, { spacing: 1.5, inset: 0.5 });
    expect(loops.length).toBeGreaterThanOrEqual(2);
    // Each successive loop should be smaller than the previous
    expect(loops[0].length).toBe(5);
  });
});

describe('travel optimizer (nearest-neighbor + 2-opt + reversal)', () => {
  it('reduces pen-up travel distance compared to naive order', () => {
    const scrambled = [
      [{ x: 0, y: 0 }, { x: 1, y: 0 }],
      [{ x: 100, y: 0 }, { x: 101, y: 0 }],
      [{ x: 2, y: 0 }, { x: 3, y: 0 }],
      [{ x: 102, y: 0 }, { x: 103, y: 0 }],
    ];
    const before = totalTravelDistance(scrambled);
    const optimized = optimizeStrokeOrder(scrambled);
    const after = totalTravelDistance(optimized);
    expect(after).toBeLessThan(before);
    expect(optimized).toHaveLength(4);
  });

  it('groups strokes by penId and optimizes within each group', () => {
    const items = [
      { penId: 'a', points: [{ x: 50, y: 0 }, { x: 51, y: 0 }] },
      { penId: 'b', points: [{ x: 10, y: 0 }, { x: 11, y: 0 }] },
      { penId: 'a', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
    ];
    const grouped = groupAndOptimizeByPen(items);
    expect(grouped.map((g) => g.penId)).toEqual(['a', 'a', 'b']);
  });
});

describe('processArtworkToJob pipeline', () => {
  it('generates projected strokes and kinematic motor/servo commands with duration estimate', () => {
    const pens = createDefaultPens();
    const machine = createDefaultMachineSettings('eggduino-legacy');
    const dims = createObjectPreset('chicken');
    const job = processArtworkToJob(
      {
        width: 100,
        height: 100,
        strokes: [{ points: SQUARE.map((p) => ({ x: p.x + 40, y: p.y + 40 })), closed: true, filled: true }],
      },
      dims,
      pens,
      { singlePenMode: true, singlePenId: pens[0].id, colorMap: {} },
      {
        fillMode: 'hatch',
        hatchAngleDeg: 45,
        overlapRatio: 0.2,
        sphericalCompensation: true,
        optimizeTravel: true,
      },
      machine,
    );

    expect(job.projectedStrokes.length).toBeGreaterThan(1);
    expect(job.commands.some((c) => c.kind === 'pen' && c.down)).toBe(true);
    expect(job.commands.some((c) => c.kind === 'move' && c.penDown)).toBe(true);
    expect(job.stats.estimatedDurationMs).toBeGreaterThan(0);
    expect(job.stats.totalDrawMm).toBeGreaterThan(0);
  });

  it('scales hardware SM move duration inversely with runtime speed multiplier', () => {
    expect(scaleMoveDurationMs(100, 1)).toBe(100);
    expect(scaleMoveDurationMs(100, 0.5)).toBe(200);
    expect(scaleMoveDurationMs(100, 2)).toBe(50);
    expect(scaleMoveDurationMs(15, 4)).toBe(10); // clamped >= 10ms
  });

  it('applies each pen own fillMode when fillMode is per-pen', () => {
    const pens = createDefaultPens();
    const machine = createDefaultMachineSettings('eggduino-legacy');
    const dims = createObjectPreset('chicken');
    // pen[0] = cross-hatch (more strokes), pen[1] = none (outline only)
    const customPens = [
      { ...pens[0], fillMode: 'cross-hatch' as const },
      { ...pens[1], fillMode: 'none' as const },
    ];
    const sq = SQUARE.map((p) => ({ x: p.x + 40, y: p.y + 40 }));

    const jobPerPen = processArtworkToJob(
      {
        width: 100,
        height: 100,
        strokes: [
          { points: sq, color: '#111827', closed: true, filled: true },
          { points: sq, color: '#ef4444', closed: true, filled: true },
        ],
      },
      dims,
      customPens,
      {
        singlePenMode: false,
        singlePenId: customPens[0].id,
        colorMap: { '#111827': customPens[0].id, '#ef4444': customPens[1].id },
      },
      {
        fillMode: 'per-pen',
        hatchAngleDeg: 45,
        overlapRatio: 0.2,
        sphericalCompensation: true,
        optimizeTravel: false,
      },
      machine,
    );

    const blackStrokes = jobPerPen.projectedStrokes.filter(
      (s) => s.pen.id === customPens[0].id,
    );
    const redStrokes = jobPerPen.projectedStrokes.filter(
      (s) => s.pen.id === customPens[1].id,
    );
    expect(blackStrokes.length).toBeGreaterThan(2); // cross-hatched
    expect(redStrokes.length).toBe(1); // outline only ('none')
  });
});
