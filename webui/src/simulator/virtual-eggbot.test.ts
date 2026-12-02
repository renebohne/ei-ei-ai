import { describe, it, expect } from 'vitest';
import {
  VirtualEggbotSimulator,
  computeTipContact,
  formatDuration,
} from './virtual-eggbot.js';
import { createObjectPreset } from '../geometry/egg-surface.js';
import { createDefaultPens } from '../pens/pens.js';
import type { ProcessedJob } from '../processing/pipeline.js';

function sampleJob(): ProcessedJob {
  const pen = createDefaultPens()[0];
  return {
    projectedStrokes: [],
    commands: [
      {
        kind: 'move',
        durationMs: 100,
        eggSteps: 50,
        armSteps: 0,
        m1: 50,
        m2: 0,
        penDown: false,
        pen,
        fromLonDeg: 0,
        fromLatDeg: 0,
        toLonDeg: 10,
        toLatDeg: 0,
      },
      { kind: 'pen', down: true, delayMs: 50, pen },
      {
        kind: 'move',
        durationMs: 200,
        eggSteps: 100,
        armSteps: 40,
        m1: 100,
        m2: 40,
        penDown: true,
        pen,
        fromLonDeg: 10,
        fromLatDeg: 0,
        toLonDeg: 30,
        toLatDeg: 15,
      },
      { kind: 'pen', down: false, delayMs: 50, pen },
    ],
    stats: {
      strokeCount: 1,
      totalDrawMm: 10,
      totalTravelMm: 5,
      estimatedDurationMs: 400,
      penSwapCount: 0,
      outOfBoundsPoints: 0,
      safeBounds: { minLatDeg: -55, maxLatDeg: 55 },
    },
  };
}

describe('VirtualEggbotSimulator', () => {
  it('advances kinematics and interpolates pen position at adjustable speed', () => {
    const sim = new VirtualEggbotSimulator(sampleJob());
    sim.setSpeed(2);

    // 125ms real * 2x = 250ms sim -> 100ms travel + 50ms pen-down + 100ms into 200ms draw (halfway)
    sim.step(125);
    const s = sim.getState();
    expect(s.simTimeMs).toBe(250);
    expect(s.penDown).toBe(true);
    expect(s.currentLonDeg).toBeCloseTo(20, 4);
    expect(s.currentLatDeg).toBeCloseTo(7.5, 4);
    expect(s.drawnSegments).toHaveLength(1);
    expect(s.drawnSegments[0].toLonDeg).toBeCloseTo(20, 4);
  });

  it('seeks to 100% and formats duration cleanly', () => {
    const sim = new VirtualEggbotSimulator(sampleJob());
    sim.seek(1);
    const s = sim.getState();
    expect(s.finished).toBe(true);
    expect(s.progress).toBe(1);
    expect(s.drawnSegments).toHaveLength(1);
    expect(s.drawnSegments[0].toLonDeg).toBeCloseTo(30, 4);
    expect(formatDuration(65000)).toBe('1:05');
  });

  it('applies paint only when nib touches surface and widens line under higher spring pressure', () => {
    const egg = createObjectPreset('chicken');
    // Rest radius = 14mm: equator (~21.5mm) has high pressure, pole (~7mm) loses contact
    const eqContact = computeTipContact(egg, 0, true, 0.4, 14);
    expect(eqContact.inContact).toBe(true);
    expect(eqContact.effectiveWidthMm).toBeGreaterThan(0.4);

    const poleGap = computeTipContact(egg, 75, true, 0.4, 14);
    expect(poleGap.inContact).toBe(false);
    expect(poleGap.effectiveWidthMm).toBe(0);

    const penUp = computeTipContact(egg, 0, false, 0.4, 14);
    expect(penUp.inContact).toBe(false);
  });
});
