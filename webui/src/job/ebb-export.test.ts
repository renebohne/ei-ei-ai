import { describe, it, expect } from 'vitest';
import { jobToEbb } from './ebb-export.js';
import { createDefaultPens } from '../pens/pens.js';
import { createObjectPreset } from '../geometry/egg-surface.js';
import { createDefaultMachineSettings } from '../profiles/machine-settings.js';
import { processArtworkToJob, type ProcessedJob } from '../processing/pipeline.js';

describe('jobToEbb', () => {
  it('exports SC/EM/SP/SM command stream with official or inverted pen polarity', () => {
    const pen = createDefaultPens()[0]!;
    const job: ProcessedJob = {
      projectedStrokes: [],
      commands: [
        {
          kind: 'move',
          durationMs: 200,
          eggSteps: 100,
          armSteps: 0,
          m1: 100,
          m2: 0,
          penDown: false,
          pen,
          fromLonDeg: 0,
          fromLatDeg: 0,
          toLonDeg: 10,
          toLatDeg: 0,
        },
        { kind: 'pen', down: true, delayMs: 150, pen },
        {
          kind: 'move',
          durationMs: 300,
          eggSteps: 200,
          armSteps: 50,
          m1: 200,
          m2: 50,
          penDown: true,
          pen,
          fromLonDeg: 10,
          fromLatDeg: 0,
          toLonDeg: 30,
          toLatDeg: 10,
        },
      ],
      stats: {
        strokeCount: 1,
        totalDrawMm: 10,
        totalTravelMm: 5,
        estimatedDurationMs: 650,
        penSwapCount: 0,
        outOfBoundsPoints: 0,
        safeBounds: { minLatDeg: -55, maxLatDeg: 55 },
      },
    };

    const eieiaiEbb = jobToEbb(job, {
      upPos: 18000,
      downPos: 14000,
      invertedPen: false,
      raiseRate: 100,
      lowerRate: 150,
    });
    expect(eieiaiEbb).toContain('SC,4,18000');
    expect(eieiaiEbb).toContain('SC,5,14000');
    expect(eieiaiEbb).toContain('SC,11,100');
    expect(eieiaiEbb).toContain('SC,12,150');
    expect(eieiaiEbb).toContain('EM,1,1');
    expect(eieiaiEbb).toContain('SP,1,150');
    expect(eieiaiEbb).toContain('SP,0,150');
    expect(eieiaiEbb).toContain('SM,300,200,50');

    const legacyEbb = jobToEbb(job, {
      upPos: 18000,
      downPos: 14000,
      invertedPen: true,
    });
    expect(legacyEbb).toContain('SC,5,18000');
    expect(legacyEbb).toContain('SC,4,14000');
    expect(legacyEbb).toContain('SP,0,150');
    expect(legacyEbb).toContain('SP,1,150');
  });

  it('scales move duration by per-pen speedPct and emits per-pen servoDownOffset SC commands', () => {
    const pens = createDefaultPens();
    pens[0] = { ...pens[0]!, drawSpeedMmPerSec: 20, speedPct: 100, servoDownOffset: 500 };
    pens[1] = { ...pens[1]!, drawSpeedMmPerSec: 20, speedPct: 50, servoDownOffset: -300 };

    const dims = createObjectPreset('chicken');
    const machine = createDefaultMachineSettings('eieiai');
    const doc = {
      width: 100,
      height: 60,
      strokes: [
        {
          color: '#111827',
          points: [
            { x: 10, y: 30 },
            { x: 30, y: 30 },
          ],
        },
        {
          color: '#ef4444',
          points: [
            { x: 30, y: 30 },
            { x: 50, y: 30 },
          ],
        },
      ],
    };

    const job = processArtworkToJob(doc, dims, pens, {
      singlePenMode: false,
      singlePenId: pens[0]!.id,
      colorMap: { '#111827': pens[0]!.id, '#ef4444': pens[1]!.id },
    }, {
      fillMode: 'none',
      hatchAngleDeg: 45,
      overlapRatio: 0.2,
      sphericalCompensation: true,
      optimizeTravel: false,
    }, machine);

    const pen0Move = job.commands.find((c) => c.kind === 'move' && c.penDown && c.pen.id === pens[0]!.id);
    const pen1Move = job.commands.find((c) => c.kind === 'move' && c.penDown && c.pen.id === pens[1]!.id);
    expect(pen0Move && pen1Move).toBeTruthy();
    if (pen0Move?.kind === 'move' && pen1Move?.kind === 'move') {
      expect(pen1Move.durationMs).toBeGreaterThanOrEqual(pen0Move.durationMs * 1.8);
    }

    const ebb = jobToEbb(job, { upPos: 18000, downPos: 14000, invertedPen: false });
    expect(ebb).toContain('SC,5,14500');
    expect(ebb).toContain('SC,5,13700');
  });
});
