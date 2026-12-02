/**
 * Machine kinematics, servo calibration, and GPIO pinout configuration.
 *
 * Used by the Settings tab, the kinematic simulator, and the EBB job builder.
 */

import type { ProfileId } from './profiles.js';

export const MICROSTEPPING_OPTIONS = [1, 2, 4, 8, 16, 32] as const;
export type Microstepping = (typeof MICROSTEPPING_OPTIONS)[number];

export interface MotorPins {
  step: string;
  dir: string;
  enable: string;
}

export interface MotorSettings {
  stepsPerRev: number;
  microstepping: Microstepping;
  invertDirection: boolean;
  pins: MotorPins;
}

export interface ServoSettings {
  /** EBB SC,4 / SC,5 range (typically ~10000..25000 on EBB, or 0..180 deg mapped). */
  upPosition: number;
  downPosition: number;
  invertDirection: boolean;
  raiseDelayMs: number;
  lowerDelayMs: number;
  pin: string;
}

export type AxisId = 'motor1' | 'motor2';

export type ChassisPresetId = 'herbert-b1' | 'original-eggbot' | 'custom';

export interface MachineGeometry {
  preset: ChassisPresetId;
  /** Length of the swinging pen arm from pivot to pen nib (mm). */
  armLengthMm: number;
  /** Height of the pen arm pivot above the egg spindle centerline (mm). */
  pivotHeightMm: number;
  /** Diameter of the headstock egg cup (mm). */
  chuckDiameterMm: number;
  /** Diameter of the tailstock egg cup (mm). */
  tailstockDiameterMm: number;
}

export function createMachineGeometryPreset(
  preset: ChassisPresetId = 'herbert-b1',
): MachineGeometry {
  switch (preset) {
    case 'herbert-b1':
      // Measured from STLs/herbert_b1/files/ (EggBot_02/03 ~72.5mm arm, EggBot_08/24 ~20-24mm cups)
      return {
        preset: 'herbert-b1',
        armLengthMm: 72.5,
        pivotHeightMm: 62,
        chuckDiameterMm: 24,
        tailstockDiameterMm: 20,
      };
    case 'original-eggbot':
      return {
        preset: 'original-eggbot',
        armLengthMm: 82,
        pivotHeightMm: 68,
        chuckDiameterMm: 22,
        tailstockDiameterMm: 22,
      };
    case 'custom':
    default:
      return {
        preset: 'custom',
        armLengthMm: 72.5,
        pivotHeightMm: 62,
        chuckDiameterMm: 24,
        tailstockDiameterMm: 20,
      };
  }
}

export interface MachineSettings {
  /** Which physical motor driver rotates the egg/ball. The other moves the pen arm. */
  eggAxis: AxisId;
  motor1: MotorSettings;
  motor2: MotorSettings;
  servo: ServoSettings;
  geometry: MachineGeometry;
}

export function createDefaultMachineSettings(
  profileId: ProfileId = 'eggduino-legacy',
): MachineSettings {
  const isEbb = profileId === 'ebb3';
  return {
    eggAxis: 'motor1',
    geometry: createMachineGeometryPreset(isEbb ? 'original-eggbot' : 'herbert-b1'),
    motor1: {
      stepsPerRev: 200,
      microstepping: 16,
      invertDirection: false,
      pins: isEbb
        ? { step: 'RB6', dir: 'RB7', enable: 'RB5' }
        : { step: 'D2', dir: 'D5', enable: 'D8' },
    },
    motor2: {
      stepsPerRev: 200,
      microstepping: 16,
      invertDirection: false,
      pins: isEbb
        ? { step: 'RA0', dir: 'RA1', enable: 'RA2' }
        : { step: 'D3', dir: 'D6', enable: 'D8' },
    },
    servo: {
      upPosition: 18000,
      downPosition: 14000,
      invertDirection: false,
      raiseDelayMs: 150,
      lowerDelayMs: 150,
      pin: isEbb ? 'RB4' : 'D12',
    },
  };
}

export function microstepsPerRev(motor: MotorSettings): number {
  return Math.max(1, Math.round(motor.stepsPerRev) * motor.microstepping);
}

export function degreesToSteps(degrees: number, motor: MotorSettings): number {
  const sign = motor.invertDirection ? -1 : 1;
  return Math.round((degrees / 360) * microstepsPerRev(motor) * sign);
}

export function stepsToDegrees(steps: number, motor: MotorSettings): number {
  const sign = motor.invertDirection ? -1 : 1;
  return (steps / microstepsPerRev(motor)) * 360 * sign;
}

export function effectiveServoPositions(servo: ServoSettings): {
  up: number;
  down: number;
} {
  return servo.invertDirection
    ? { up: servo.downPosition, down: servo.upPosition }
    : { up: servo.upPosition, down: servo.downPosition };
}

export function resolveAxisMapping(settings: MachineSettings): {
  eggAxis: AxisId;
  armAxis: AxisId;
  eggMotor: MotorSettings;
  armMotor: MotorSettings;
  toWireSteps: (eggSteps: number, armSteps: number) => { m1: number; m2: number };
} {
  const eggAxis = settings.eggAxis;
  const armAxis: AxisId = eggAxis === 'motor1' ? 'motor2' : 'motor1';
  return {
    eggAxis,
    armAxis,
    eggMotor: settings[eggAxis],
    armMotor: settings[armAxis],
    toWireSteps: (eggSteps: number, armSteps: number) =>
      eggAxis === 'motor1'
        ? { m1: eggSteps, m2: armSteps }
        : { m1: armSteps, m2: eggSteps },
  };
}
