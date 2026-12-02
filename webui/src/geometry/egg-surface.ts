/**
 * Parametric sphere and ovoid (egg) surface geometry, 3D mapping,
 * and spherical/ovoid distortion compensation.
 */

export type ObjectPresetId = 'chicken' | 'duck' | 'sphere' | 'custom';

export interface ObjectDimensions {
  preset: ObjectPresetId;
  heightMm: number;
  equatorDiameterMm: number;
  /** 0 = symmetric ellipsoid/sphere; ~0.15 = typical chicken egg taper. */
  asymmetry: number;
  /** True when the egg is mounted 180° flipped (pointed end on the left chuck). */
  flip180?: boolean;
  minLatDeg: number;
  maxLatDeg: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export function createObjectPreset(preset: ObjectPresetId): ObjectDimensions {
  switch (preset) {
    case 'chicken':
      return {
        preset: 'chicken',
        heightMm: 57,
        equatorDiameterMm: 43,
        asymmetry: 0.15,
        minLatDeg: -55,
        maxLatDeg: 55,
      };
    case 'duck':
      return {
        preset: 'duck',
        heightMm: 68,
        equatorDiameterMm: 48,
        asymmetry: 0.14,
        minLatDeg: -55,
        maxLatDeg: 55,
      };
    case 'sphere':
      return {
        preset: 'sphere',
        heightMm: 60,
        equatorDiameterMm: 60,
        asymmetry: 0,
        minLatDeg: -65,
        maxLatDeg: 65,
      };
    case 'custom':
    default:
      return {
        preset: 'custom',
        heightMm: 57,
        equatorDiameterMm: 43,
        asymmetry: 0.15,
        minLatDeg: -55,
        maxLatDeg: 55,
      };
  }
}

const DEG_TO_RAD = Math.PI / 180;

export function surfaceRadiusAtLatitude(
  dims: ObjectDimensions,
  latDeg: number,
): number {
  const phi = Math.max(-90, Math.min(90, latDeg)) * DEG_TO_RAD;
  const rEq = dims.equatorDiameterMm / 2;
  const asym = dims.flip180 ? -dims.asymmetry : dims.asymmetry;
  const taper = 1 - asym * Math.sin(phi);
  return Math.max(0, rEq * Math.cos(phi) * taper);
}

export function surfacePoint3D(
  dims: ObjectDimensions,
  lonDeg: number,
  latDeg: number,
): Point3D {
  const theta = lonDeg * DEG_TO_RAD;
  const phi = Math.max(-90, Math.min(90, latDeg)) * DEG_TO_RAD;
  const r = surfaceRadiusAtLatitude(dims, latDeg);
  const y = (dims.heightMm / 2) * Math.sin(phi);
  return {
    x: r * Math.cos(theta),
    y,
    z: -r * Math.sin(theta),
  };
}

export function mapNormalizedToSurfaceAngles(
  u: number,
  v: number,
  dims: ObjectDimensions,
): { lonDeg: number; latDeg: number } {
  const lonDeg = (u - 0.5) * 360;
  const latDeg = dims.minLatDeg + v * (dims.maxLatDeg - dims.minLatDeg);
  return { lonDeg, latDeg };
}

/**
 * Scales a longitude offset relative to the center meridian so physical arc
 * length is preserved at higher latitudes where surface radius shrinks.
 */
export function compensateSphericalDistortion(
  lonDeg: number,
  latDeg: number,
  dims: ObjectDimensions,
): number {
  const rEq = dims.equatorDiameterMm / 2;
  const rLocal = surfaceRadiusAtLatitude(dims, latDeg);
  if (rEq <= 0 || rLocal <= 1e-3) return lonDeg;
  const factor = Math.min(4, rEq / rLocal);
  return lonDeg * factor;
}
