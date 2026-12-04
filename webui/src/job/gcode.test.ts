import { describe, it, expect } from 'vitest';
import { buildExportFilename, jobToGcode } from './gcode.js';
import { createDefaultPens } from '../pens/pens.js';
import type { ProcessedJob } from '../processing/pipeline.js';

function makeSampleJob(multiPen = false): ProcessedJob {
  const pens = createDefaultPens();
  const p1 = pens[0]!;
  const p2 = pens[1] ?? pens[0]!;
  return {
    projectedStrokes: [],
    commands: [
      {
        kind: 'move',
        durationMs: 200,
        eggSteps: 100,
        armSteps: 50,
        m1: 100,
        m2: 50,
        penDown: false,
        pen: p1,
        fromLonDeg: 0,
        fromLatDeg: 0,
        toLonDeg: 15,
        toLatDeg: 5,
      },
      { kind: 'pen', down: true, delayMs: 150, pen: p1 },
      {
        kind: 'move',
        durationMs: 300,
        eggSteps: 200,
        armSteps: 100,
        m1: 200,
        m2: 100,
        penDown: true,
        pen: p1,
        fromLonDeg: 15,
        fromLatDeg: 5,
        toLonDeg: 45,
        toLatDeg: 15,
      },
      { kind: 'pen', down: false, delayMs: 150, pen: p1 },
      ...(multiPen
        ? [
            { kind: 'pen' as const, down: true, delayMs: 150, pen: p2 },
            {
              kind: 'move' as const,
              durationMs: 200,
              eggSteps: 50,
              armSteps: -50,
              m1: 50,
              m2: -50,
              penDown: true,
              pen: p2,
              fromLonDeg: 45,
              fromLatDeg: 15,
              toLonDeg: 60,
              toLatDeg: 0,
            },
            { kind: 'pen' as const, down: false, delayMs: 150, pen: p2 },
          ]
        : []),
      {
        kind: 'move',
        durationMs: 250,
        eggSteps: -300,
        armSteps: -150,
        m1: -300,
        m2: -150,
        penDown: false,
        pen: multiPen ? p2 : p1,
        fromLonDeg: multiPen ? 60 : 45,
        fromLatDeg: multiPen ? 0 : 15,
        toLonDeg: 0,
        toLatDeg: 0,
      },
    ],
    stats: {
      strokeCount: multiPen ? 2 : 1,
      totalDrawMm: 10,
      totalTravelMm: 5,
      estimatedDurationMs: 1050,
      penSwapCount: multiPen ? 1 : 0,
      outOfBoundsPoints: 0,
      safeBounds: { minLatDeg: -55, maxLatDeg: 55 },
    },
  };
}

describe('jobToGcode', () => {
  it('emits valid Grbl/FluidNC G-code with G21, G90, G0 rapid travel, G1 feed draw, M3 servo, and home park', () => {
    const gcode = jobToGcode(makeSampleJob(false), {
      penUpServo: 180,
      penDownServo: 140,
      feedRateDegPerMin: 1800,
    });

    const lines = gcode.split('\n');
    expect(lines).toContain('G21');
    expect(lines).toContain('G90');
    expect(lines[lines.length - 1]).toBe('M5');
    expect(gcode).toContain('M3 S180');
    expect(gcode).toContain('G0 X15.000 Y5.000');
    expect(gcode).toContain('M3 S140');
    expect(gcode).toContain('G1 X45.000 Y15.000 F1800');
    expect(gcode).toContain('G0 X0.000 Y0.000');
  });

  it('emits M0 pen-swap pause and comment when pen changes', () => {
    const gcode = jobToGcode(makeSampleJob(true), {
      penUpServo: 180,
      penDownServo: 140,
    });

    expect(gcode).toContain('M0');
    expect(gcode).toContain('Swap pen');
  });

  it('supports Z-axis and M3/M5 spindle-on-off pen modes', () => {
    const zGcode = jobToGcode(makeSampleJob(false), {
      penMode: 'z-axis',
      penUpServo: 5,
      penDownServo: 0,
      feedRateDegPerMin: 1200,
    });
    expect(zGcode).toContain('G0 Z5');
    expect(zGcode).toContain('G1 Z0 F1200');

    const mGcode = jobToGcode(makeSampleJob(false), {
      penMode: 'spindle-on-off',
      penDownServo: 255,
    });
    expect(mGcode).toContain('M3 S255');
    expect(mGcode).toContain('M5');

    const cGcode = jobToGcode(makeSampleJob(false), {
      penMode: 'custom',
      customPenUpCmd: 'M280 P0 S90',
      customPenDownCmd: 'M280 P0 S40',
    });
    expect(cGcode).toContain('M280 P0 S90');
    expect(cGcode).toContain('M280 P0 S40');
  });

  it('builds eieiai_<svg>_<timestamp>.<ext> filenames cleanly', () => {
    const dt = new Date(2026, 11, 4, 17, 7, 51);
    expect(buildExportFilename('easter/01-spring-carousel.svg', 'gcode', dt)).toBe(
      'eieiai_01-spring-carousel_20261204-170751.gcode',
    );
    expect(buildExportFilename('My Egg Design!.svg', 'ebb', dt)).toBe(
      'eieiai_My-Egg-Design_20261204-170751.ebb',
    );
  });
});
