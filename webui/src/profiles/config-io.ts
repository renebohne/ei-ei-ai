/**
 * Versioned JSON export/import for all session-to-session user configuration:
 * MachineSettings, PenLibrary, PenAssignmentConfig, ObjectDimensions, and Processing preferences.
 */

import {
  createObjectPreset,
  type ObjectDimensions,
} from '../geometry/egg-surface.js';
import {
  createDefaultPens,
  type PenAssignmentConfig,
  type PenProfile,
} from '../pens/pens.js';
import {
  createDefaultMachineSettings,
  createMotionSettingsPreset,
  type MachineSettings,
} from './machine-settings.js';

export interface EggBotConfigBundle {
  version: 1;
  machine: MachineSettings;
  pens: PenProfile[];
  penConfig: PenAssignmentConfig;
  objectDims: ObjectDimensions;
  processing: {
    sphericalCompensation: boolean;
    optimizeTravel: boolean;
    plotSpeedPct: number;
  };
}

export function serializeConfigBundle(bundle: EggBotConfigBundle): string {
  return JSON.stringify(bundle, null, 2);
}

export function parseConfigBundle(rawJson: string): EggBotConfigBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid configuration file: could not parse JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid configuration file: expected a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new Error(
      `Unsupported configuration version: ${String(obj.version ?? 'missing')}.`,
    );
  }

  const defMachine = createDefaultMachineSettings('eggduino-legacy');
  const rawMachine = (obj.machine ?? {}) as Partial<MachineSettings>;
  const machine: MachineSettings = {
    eggAxis: rawMachine.eggAxis === 'motor2' ? 'motor2' : 'motor1',
    motor1: {
      ...defMachine.motor1,
      ...(rawMachine.motor1 ?? {}),
      pins: { ...defMachine.motor1.pins, ...(rawMachine.motor1?.pins ?? {}) },
    },
    motor2: {
      ...defMachine.motor2,
      ...(rawMachine.motor2 ?? {}),
      pins: { ...defMachine.motor2.pins, ...(rawMachine.motor2?.pins ?? {}) },
    },
    servo: { ...defMachine.servo, ...(rawMachine.servo ?? {}) },
    geometry: { ...defMachine.geometry, ...(rawMachine.geometry ?? {}) },
    ...(rawMachine.motion
      ? { motion: { ...createMotionSettingsPreset('balanced'), ...rawMachine.motion } }
      : {}),
  };

  const defPens = createDefaultPens();
  const pens =
    Array.isArray(obj.pens) && obj.pens.length > 0
      ? (obj.pens as PenProfile[]).map((p, idx) => ({
          ...(defPens[idx] ?? defPens[0]),
          speedPct: p.speedPct ?? 100,
          servoDownOffset: p.servoDownOffset ?? 0,
          ...p,
        }))
      : defPens;

  const rawPenConfig = (obj.penConfig ?? {}) as Partial<PenAssignmentConfig>;
  const penConfig: PenAssignmentConfig = {
    singlePenMode: rawPenConfig.singlePenMode ?? true,
    singlePenId: rawPenConfig.singlePenId ?? pens[0].id,
    colorMap: { ...(rawPenConfig.colorMap ?? {}) },
  };

  const defDims = createObjectPreset('chicken');
  const rawDims = (obj.objectDims ?? {}) as Partial<ObjectDimensions>;
  const objectDims: ObjectDimensions = {
    ...defDims,
    ...rawDims,
  };

  const rawProc = (obj.processing ?? {}) as Partial<
    EggBotConfigBundle['processing']
  >;
  const processing = {
    sphericalCompensation: rawProc.sphericalCompensation ?? true,
    optimizeTravel: rawProc.optimizeTravel ?? true,
    plotSpeedPct:
      typeof rawProc.plotSpeedPct === 'number'
        ? Math.max(10, Math.min(500, rawProc.plotSpeedPct))
        : 100,
  };

  return {
    version: 1,
    machine,
    pens,
    penConfig,
    objectDims,
    processing,
  };
}
