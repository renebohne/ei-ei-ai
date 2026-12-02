import { describe, it, expect } from 'vitest';
import {
  createObjectPreset,
  surfaceRadiusAtLatitude,
  surfacePoint3D,
  mapNormalizedToSurfaceAngles,
  compensateSphericalDistortion,
} from './egg-surface.js';

describe('egg-surface geometry', () => {
  it('creates sphere and chicken egg presets with valid bounds', () => {
    const sphere = createObjectPreset('sphere');
    expect(sphere.heightMm).toBe(sphere.equatorDiameterMm);
    expect(sphere.asymmetry).toBe(0);

    const egg = createObjectPreset('chicken');
    expect(egg.heightMm).toBeGreaterThan(egg.equatorDiameterMm);
    expect(egg.asymmetry).toBeGreaterThan(0);
  });

  it('computes symmetric radius for sphere and tapered radius for egg', () => {
    const sphere = createObjectPreset('sphere');
    expect(surfaceRadiusAtLatitude(sphere, 0)).toBeCloseTo(sphere.equatorDiameterMm / 2, 4);
    expect(surfaceRadiusAtLatitude(sphere, 45)).toBeCloseTo(
      surfaceRadiusAtLatitude(sphere, -45),
      4,
    );

    const egg = createObjectPreset('chicken');
    // Positive latitude (pointed top) is narrower than negative latitude (rounded bottom)
    expect(surfaceRadiusAtLatitude(egg, 45)).toBeLessThan(
      surfaceRadiusAtLatitude(egg, -45),
    );

    // Flipping 180° reverses which end is narrower
    const flipped = { ...egg, flip180: true };
    expect(surfaceRadiusAtLatitude(flipped, 45)).toBeGreaterThan(
      surfaceRadiusAtLatitude(flipped, -45),
    );
  });

  it('maps 3D surface points on equator to expected radius and left-to-right orientation', () => {
    const sphere = createObjectPreset('sphere');
    const p = surfacePoint3D(sphere, 0, 0);
    expect(Math.hypot(p.x, p.z)).toBeCloseTo(sphere.equatorDiameterMm / 2, 4);
    expect(p.y).toBeCloseTo(0, 4);

    // Viewed from +X with +Y up, right-hand side is -Z: increasing lonDeg must go left-to-right
    const pRight = surfacePoint3D(sphere, 10, 0);
    expect(pRight.z).toBeLessThan(0);
  });

  it('maps normalized [0..1] coordinates into drawable latitude bounds', () => {
    const egg = createObjectPreset('chicken');
    const bottom = mapNormalizedToSurfaceAngles(0.5, 0, egg);
    const top = mapNormalizedToSurfaceAngles(0.5, 1, egg);
    expect(bottom.latDeg).toBeCloseTo(egg.minLatDeg, 4);
    expect(top.latDeg).toBeCloseTo(egg.maxLatDeg, 4);
    expect(bottom.lonDeg).toBeCloseTo(0, 4);
  });

  it('compensates longitude spread at higher latitudes where radius shrinks', () => {
    const sphere = createObjectPreset('sphere');
    const eq = compensateSphericalDistortion(10, 0, sphere);
    const highLat = compensateSphericalDistortion(10, 60, sphere);
    // At 60 deg, cos(60) = 0.5 -> longitude must double to preserve physical arc length
    expect(eq).toBeCloseTo(10, 4);
    expect(highLat).toBeCloseTo(20, 4);
  });
});
