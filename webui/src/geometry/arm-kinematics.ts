/**
 * Arm-arc inverse kinematics and chuck/tailstock safe-zone bounds
 * based on physical EggBot MachineGeometry.
 */

import {
  surfaceRadiusAtLatitude,
  type ObjectDimensions,
} from './egg-surface.js';
import type { MachineGeometry } from '../profiles/machine-settings.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Computes the physical Motor 2 arm swing angle (degrees from vertical)
 * required to place the pen nib at `latDeg` on the egg/ball surface.
 */
export function solveArmAngleForLatitude(
  latDeg: number,
  dims: ObjectDimensions,
  geo: MachineGeometry,
): number {
  const phi = Math.max(-85, Math.min(85, latDeg)) * DEG_TO_RAD;
  const surfaceX = (dims.heightMm / 2) * Math.sin(phi);
  const surfaceY = surfaceRadiusAtLatitude(dims, latDeg);
  const dy = Math.max(4, geo.pivotHeightMm - surfaceY);
  return Math.atan2(surfaceX, dy) * RAD_TO_DEG;
}

/**
 * Computes the collision-free [minLatDeg, maxLatDeg] range where the egg/ball
 * surface radius clears both the headstock chuck cup and tailstock cup.
 */
export function computeSafeLatitudeBounds(
  dims: ObjectDimensions,
  geo: MachineGeometry,
  clearanceMm = 2,
): { minLatDeg: number; maxLatDeg: number } {
  const chuckR = geo.chuckDiameterMm / 2 + clearanceMm;
  const tailR = geo.tailstockDiameterMm / 2 + clearanceMm;

  let minLatDeg = 0;
  for (let lat = 0; lat >= -85; lat -= 0.5) {
    if (surfaceRadiusAtLatitude(dims, lat) >= chuckR) {
      minLatDeg = lat;
    } else {
      break;
    }
  }

  let maxLatDeg = 0;
  for (let lat = 0; lat <= 85; lat += 0.5) {
    if (surfaceRadiusAtLatitude(dims, lat) >= tailR) {
      maxLatDeg = lat;
    } else {
      break;
    }
  }

  return { minLatDeg, maxLatDeg };
}
