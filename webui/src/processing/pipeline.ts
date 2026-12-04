/**
 * End-to-end artwork -> surface projection -> motor-command pipeline.
 * Produces both Step 1 (3D surface projection) and Step 2 / Hardware
 * (exact motor & servo command stream).
 */

import {
  compensateSphericalDistortion,
  mapNormalizedToSurfaceAngles,
  surfacePoint3D,
  surfaceRadiusAtLatitude,
  type ObjectDimensions,
  type Point3D,
} from '../geometry/egg-surface.js';
import {
  computeSafeLatitudeBounds,
  solveArmAngleForLatitude,
} from '../geometry/arm-kinematics.js';
import {
  resolvePenAssignments,
  normalizeHexColor,
  type PenAssignmentConfig,
  type PenProfile,
} from '../pens/pens.js';
import {
  degreesToSteps,
  resolveAxisMapping,
  type MachineSettings,
} from '../profiles/machine-settings.js';
import {
  generateConcentricFill,
  generateCrossHatch,
  generateParallelHatch,
  type Point2D,
} from './hatch.js';
import { groupAndOptimizeByPen } from './travel-optimizer.js';

export type FillMode = 'per-pen' | 'none' | 'hatch' | 'cross-hatch' | 'concentric';

export interface ArtworkStroke {
  points: Point2D[];
  color?: string;
  closed?: boolean;
  filled?: boolean;
}

export interface ArtworkDocument {
  width: number;
  height: number;
  strokes: ArtworkStroke[];
}

export interface ProcessingOptions {
  fillMode: FillMode;
  hatchAngleDeg: number;
  overlapRatio: number; // e.g. 0.2 = 20% overlap
  sphericalCompensation: boolean;
  optimizeTravel: boolean;
  /** When true (e.g. eieiai firmware), hardware applies motor.invertDirection via DIR pin. */
  firmwareHandlesInvert?: boolean;
  /** Optional user artwork transform on the egg surface. */
  transform?: {
    offsetLonDeg: number;
    offsetLatDeg: number;
    scale: number;
    scaleX?: number;
    scaleY?: number;
    rotateDeg: number;
  };
}

export interface SurfacePoint {
  lonDeg: number;
  latDeg: number;
  point3D: Point3D;
}

export interface ProjectedStroke {
  pen: PenProfile;
  points: SurfacePoint[];
}

export type KinematicCommand =
  | {
      kind: 'pen';
      down: boolean;
      delayMs: number;
      pen: PenProfile;
    }
  | {
      kind: 'move';
      durationMs: number;
      eggSteps: number;
      armSteps: number;
      m1: number;
      m2: number;
      penDown: boolean;
      pen: PenProfile;
      fromLonDeg: number;
      fromLatDeg: number;
      toLonDeg: number;
      toLatDeg: number;
    };

export interface ProcessedJob {
  projectedStrokes: ProjectedStroke[];
  commands: KinematicCommand[];
  stats: {
    strokeCount: number;
    totalDrawMm: number;
    totalTravelMm: number;
    estimatedDurationMs: number;
    penSwapCount: number;
    outOfBoundsPoints: number;
    safeBounds: { minLatDeg: number; maxLatDeg: number };
  };
}

function approxSurfaceArcMm(
  dims: ObjectDimensions,
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const midLat = (lat1 + lat2) / 2;
  const rLon = surfaceRadiusAtLatitude(dims, midLat);
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dx = rLon * dLon;
  const dy = (dims.heightMm / 2) * dLat;
  return Math.hypot(dx, dy);
}

/**
 * Scales an EBB SM move duration at runtime for live hardware speed control.
 * Slower speed (< 1x) increases move duration; faster speed (> 1x) reduces it.
 */
export function scaleMoveDurationMs(
  baseDurationMs: number,
  speedMultiplier: number,
): number {
  const safeSpeed = Math.max(0.1, Math.min(10, speedMultiplier));
  return Math.max(10, Math.round(baseDurationMs / safeSpeed));
}

export function processArtworkToJob(
  doc: ArtworkDocument,
  dims: ObjectDimensions,
  pens: readonly PenProfile[],
  penConfig: PenAssignmentConfig,
  options: ProcessingOptions,
  machine: MachineSettings,
): ProcessedJob {
  const w = Math.max(1, doc.width);
  const h = Math.max(1, doc.height);
  const colors = doc.strokes.map((s) => normalizeHexColor(s.color));
  const penByColor = resolvePenAssignments(colors, pens, penConfig);

  // 1. Expand filled shapes using selected fill algorithm
  const rawPenStrokes: Array<{ pen: PenProfile; points: Point2D[] }> = [];
  for (const s of doc.strokes) {
    if (s.points.length < 2) continue;
    const pen = penByColor[normalizeHexColor(s.color)] ?? pens[0];
    rawPenStrokes.push({ pen, points: s.points });

    const effectiveFill =
      options.fillMode === 'per-pen' ? pen.fillMode : options.fillMode;
    const effectiveAngle =
      options.fillMode === 'per-pen' ? pen.hatchAngleDeg : options.hatchAngleDeg;
    const effectiveOverlap =
      options.fillMode === 'per-pen' ? pen.overlapRatio : options.overlapRatio;

    if (s.closed && s.filled && effectiveFill !== 'none') {
      // Convert pen tip width (mm) into artwork coordinate spacing
      const mmPerArtUnit =
        (Math.PI * dims.equatorDiameterMm) / Math.max(1, w);
      const spacingMm = Math.max(
        0.15,
        pen.tipWidthMm * (1 - Math.min(0.8, Math.max(0, effectiveOverlap))),
      );
      const artSpacing = spacingMm / Math.max(0.01, mmPerArtUnit);

      let fills: Point2D[][] = [];
      if (effectiveFill === 'hatch') {
        fills = generateParallelHatch(s.points, {
          spacing: artSpacing,
          angleDeg: effectiveAngle,
        });
      } else if (effectiveFill === 'cross-hatch') {
        fills = generateCrossHatch(s.points, {
          spacing: artSpacing,
          angleDeg: effectiveAngle,
        });
      } else if (effectiveFill === 'concentric') {
        fills = generateConcentricFill(s.points, { spacing: artSpacing });
      }
      for (const f of fills) {
        rawPenStrokes.push({ pen, points: f });
      }
    }
  }

  // 2. Travel optimization & per-pen grouping
  const ordered = options.optimizeTravel
    ? groupAndOptimizeByPen(
        rawPenStrokes.map((r) => ({ penId: r.pen.id, points: r.points })),
      ).map((g) => ({
        pen: pens.find((p) => p.id === g.penId) ?? pens[0],
        points: g.points,
      }))
    : rawPenStrokes;

  // 3. Project onto egg/ball surface (preserving physical aspect ratio + user transform + per-shape spherical compensation)
  const tx = options.transform ?? {
    offsetLonDeg: 0,
    offsetLatDeg: 0,
    scale: 1,
    rotateDeg: 0,
  };
  const rotRad = (tx.rotateDeg * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);
  const scaleX = tx.scaleX ?? tx.scale;
  const scaleY = tx.scaleY ?? tx.scale;

  const projectedStrokes: ProjectedStroke[] = ordered.map((item) => {
    // Compute shape's uncompensated center longitude so spherical compensation
    // widens each shape symmetrically around its own center (never drifting away from 0°).
    let sumLon = 0;
    const basePoints = item.points.map((pt) => {
      // Normalize centered at (0, 0) in [-0.5 .. 0.5]
      const nx = pt.x / w - 0.5;
      const ny = 0.5 - pt.y / h;
      // Apply user rotation & independent X/Y scale around artwork center
      const rx = (nx * cosR - ny * sinR) * scaleX;
      const ry = (nx * sinR + ny * cosR) * scaleY;
      const base = mapNormalizedToSurfaceAngles(rx + 0.5, ry + 0.5, dims);
      const lon = base.lonDeg + tx.offsetLonDeg;
      const lat = Math.max(-85, Math.min(85, base.latDeg + tx.offsetLatDeg));
      sumLon += lon;
      return { lon, lat };
    });

    const shapeLonCenter =
      basePoints.length > 0 ? sumLon / basePoints.length : 0;

    const surfacePoints: SurfacePoint[] = basePoints.map(({ lon, lat }) => {
      const lonDeg = options.sphericalCompensation
        ? shapeLonCenter + compensateSphericalDistortion(lon - shapeLonCenter, lat, dims)
        : lon;
      return {
        lonDeg,
        latDeg: lat,
        point3D: surfacePoint3D(dims, lonDeg, lat),
      };
    });
    return { pen: item.pen, points: surfacePoints };
  });

  // 4. Convert surface strokes into exact motor/servo kinematic commands
  const safeBounds = computeSafeLatitudeBounds(dims, machine.geometry);
  let outOfBoundsPoints = 0;
  for (const stroke of projectedStrokes) {
    for (const pt of stroke.points) {
      if (pt.latDeg < safeBounds.minLatDeg || pt.latDeg > safeBounds.maxLatDeg) {
        outOfBoundsPoints++;
      }
    }
  }

  const effectiveMachine = options.firmwareHandlesInvert
    ? {
        ...machine,
        motor1: { ...machine.motor1, invertDirection: false },
        motor2: { ...machine.motor2, invertDirection: false },
      }
    : machine;
  const mapping = resolveAxisMapping(effectiveMachine);
  const commands: KinematicCommand[] = [];
  let curLon = 0;
  let curLat = 0;
  let curEggStepAcc = 0;
  let curArmStepAcc = 0;
  let totalDrawMm = 0;
  let totalTravelMm = 0;
  let estimatedDurationMs = 0;
  let lastPenId: string | null = null;
  let penSwapCount = 0;
  const travelSpeedMmPerSec = 55;

  for (const stroke of projectedStrokes) {
    if (stroke.points.length < 2) continue;
    if (lastPenId !== null && lastPenId !== stroke.pen.id) {
      penSwapCount++;
    }
    lastPenId = stroke.pen.id;

    // Travel (pen up) to stroke start
    const first = stroke.points[0];
    const travelDist = approxSurfaceArcMm(
      dims,
      curLon,
      curLat,
      first.lonDeg,
      first.latDeg,
    );
    const targetEggStart = degreesToSteps(first.lonDeg, mapping.eggMotor);
    const targetArmStart = degreesToSteps(
      solveArmAngleForLatitude(first.latDeg, dims, machine.geometry),
      mapping.armMotor,
    );
    const dEggTravel = targetEggStart - curEggStepAcc;
    const dArmTravel = targetArmStart - curArmStepAcc;

    if (dEggTravel !== 0 || dArmTravel !== 0) {
      const dur = Math.max(20, Math.round((travelDist / travelSpeedMmPerSec) * 1000));
      const wire = mapping.toWireSteps(dEggTravel, dArmTravel);
      commands.push({
        kind: 'move',
        durationMs: dur,
        eggSteps: dEggTravel,
        armSteps: dArmTravel,
        m1: wire.m1,
        m2: wire.m2,
        penDown: false,
        pen: stroke.pen,
        fromLonDeg: curLon,
        fromLatDeg: curLat,
        toLonDeg: first.lonDeg,
        toLatDeg: first.latDeg,
      });
      totalTravelMm += travelDist;
      estimatedDurationMs += dur;
      curEggStepAcc = targetEggStart;
      curArmStepAcc = targetArmStart;
    }
    curLon = first.lonDeg;
    curLat = first.latDeg;

    // Pen down
    const downDelay = machine.servo.lowerDelayMs + stroke.pen.penDownDwellMs;
    commands.push({ kind: 'pen', down: true, delayMs: downDelay, pen: stroke.pen });
    estimatedDurationMs += downDelay;

    // Draw segments
    for (let i = 1; i < stroke.points.length; i++) {
      const next = stroke.points[i];
      const segDist = approxSurfaceArcMm(
        dims,
        curLon,
        curLat,
        next.lonDeg,
        next.latDeg,
      );
      const targetEgg = degreesToSteps(next.lonDeg, mapping.eggMotor);
      const targetArm = degreesToSteps(
        solveArmAngleForLatitude(next.latDeg, dims, machine.geometry),
        mapping.armMotor,
      );
      const dEgg = targetEgg - curEggStepAcc;
      const dArm = targetArm - curArmStepAcc;

      if (dEgg !== 0 || dArm !== 0) {
        const penSpeedScale = Math.max(25, Math.min(200, stroke.pen.speedPct ?? 100)) / 100;
        const dur = Math.max(
          10,
          Math.round((segDist / Math.max(1, stroke.pen.drawSpeedMmPerSec * penSpeedScale)) * 1000),
        );
        const wire = mapping.toWireSteps(dEgg, dArm);
        commands.push({
          kind: 'move',
          durationMs: dur,
          eggSteps: dEgg,
          armSteps: dArm,
          m1: wire.m1,
          m2: wire.m2,
          penDown: true,
          pen: stroke.pen,
          fromLonDeg: curLon,
          fromLatDeg: curLat,
          toLonDeg: next.lonDeg,
          toLatDeg: next.latDeg,
        });
        totalDrawMm += segDist;
        estimatedDurationMs += dur;
        curEggStepAcc = targetEgg;
        curArmStepAcc = targetArm;
      }
      curLon = next.lonDeg;
      curLat = next.latDeg;
    }

    // Pen up
    const upDelay = machine.servo.raiseDelayMs;
    commands.push({ kind: 'pen', down: false, delayMs: upDelay, pen: stroke.pen });
    estimatedDurationMs += upDelay;
  }

  // Return to home (0,0) pen-up at the end of the job so both simulator and hardware park cleanly.
  if (commands.length > 0 && (curEggStepAcc !== 0 || curArmStepAcc !== 0)) {
    const returnEgg = -curEggStepAcc;
    const returnArm = -curArmStepAcc;
    const returnDist = approxSurfaceArcMm(dims, curLon, curLat, 0, 0);
    const returnDur = Math.max(
      150,
      Math.round((returnDist / travelSpeedMmPerSec) * 1000),
    );
    const wire = mapping.toWireSteps(returnEgg, returnArm);
    const lastPen = projectedStrokes[projectedStrokes.length - 1]!.pen;
    commands.push({
      kind: 'move',
      durationMs: returnDur,
      eggSteps: returnEgg,
      armSteps: returnArm,
      m1: wire.m1,
      m2: wire.m2,
      penDown: false,
      pen: lastPen,
      fromLonDeg: curLon,
      fromLatDeg: curLat,
      toLonDeg: 0,
      toLatDeg: 0,
    });
    totalTravelMm += returnDist;
    estimatedDurationMs += returnDur;
  }

  return {
    projectedStrokes,
    commands,
    stats: {
      strokeCount: projectedStrokes.length,
      totalDrawMm,
      totalTravelMm,
      estimatedDurationMs,
      penSwapCount,
      outOfBoundsPoints,
      safeBounds,
    },
  };
}
