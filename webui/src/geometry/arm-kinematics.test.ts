import { describe, it, expect } from 'vitest';
import {
  solveArmAngleForLatitude,
  computeSafeLatitudeBounds,
} from './arm-kinematics.js';
import { createObjectPreset } from './egg-surface.js';
import { createMachineGeometryPreset } from '../profiles/machine-settings.js';

describe('arm-arc kinematics & safe latitude bounds', () => {
  it('solves exact Motor 2 arm angle for a target surface latitude', () => {
    const egg = createObjectPreset('chicken');
    const geo = createMachineGeometryPreset('herbert-b1');

    expect(solveArmAngleForLatitude(0, egg, geo)).toBeCloseTo(0, 4);

    const pos45 = solveArmAngleForLatitude(45, egg, geo);
    const neg45 = solveArmAngleForLatitude(-45, egg, geo);
    expect(pos45).toBeGreaterThan(15);
    expect(pos45).toBeLessThan(35);
    expect(neg45).toBeLessThan(-15);
    expect(neg45).toBeGreaterThan(-35);
  });

  it('computes collision-free latitude bounds from chuck and tailstock cup diameters', () => {
    const egg = createObjectPreset('chicken');
    const geo = createMachineGeometryPreset('herbert-b1');
    const bounds = computeSafeLatitudeBounds(egg, geo);

    expect(bounds.minLatDeg).toBeGreaterThan(-70);
    expect(bounds.minLatDeg).toBeLessThan(-35);
    expect(bounds.maxLatDeg).toBeGreaterThan(30);
    expect(bounds.maxLatDeg).toBeLessThan(70);

    // Larger chuck cup should shrink the safe negative latitude bound
    const bigChuck = { ...geo, chuckDiameterMm: 34 };
    const tighter = computeSafeLatitudeBounds(egg, bigChuck);
    expect(tighter.minLatDeg).toBeGreaterThan(bounds.minLatDeg);
  });
});
