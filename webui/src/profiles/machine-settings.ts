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
  /** Servo lift speed (SC,11): 0 = instant/full speed, 1..500 = smooth ramp (eieiai firmware). */
  raiseRate?: number;
  /** Servo drop speed (SC,12): 0 = instant/full speed, 1..500 = smooth ramp (eieiai firmware). */
  lowerRate?: number;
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

export type MachineProfileId =
  | 'auto'
  | 'auto-wifi'
  | 'eggduino-uno'
  | 'eieiai-uno'
  | 'eieiai-megapi'
  | 'eieiai-skr-pico'
  | 'eieiai-esp32-d1-r32'
  | 'eieiai-esp32s3'
  | 'eieiai-mks-dlc32'
  | 'eieiai-mks-tinybee'
  | 'ebb-original'
  | 'fluidnc-mks'
  | 'grblhal-skr-pico'
  | 'custom-gcode';

export type GcodePenMode = 'servo-s' | 'z-axis' | 'spindle-on-off' | 'custom';

export interface GcodeSettings {
  penMode: GcodePenMode;
  penUpValue: number;
  penDownValue: number;
  customPenUpCmd?: string;
  customPenDownCmd?: string;
  feedRateDegPerMin: number;
}

export interface MachineProfilePreset {
  id: MachineProfileId;
  label: string;
  transportHint: string;
  protocolKind: 'auto' | 'eggduino' | 'eieiai' | 'ebb' | 'gcode';
}

export const MACHINE_PROFILE_PRESETS: readonly MachineProfilePreset[] = [
  {
    id: 'auto',
    label: 'Auto-detect (USB)',
    transportHint: 'Auto-detect EggDuino, Ei-Ei-Ai, EBB, or Grbl/FluidNC over USB',
    protocolKind: 'auto',
  },
  {
    id: 'auto-wifi',
    label: 'Auto-detect (Wi-Fi)',
    transportHint: 'Connect to Ei-Ei-Ai over LAN WebSocket (hostname or IP)',
    protocolKind: 'auto',
  },
  {
    id: 'eggduino-uno',
    label: 'EggDuino (Uno + CNC Shield v3)',
    transportHint: 'USB WebSerial · 9600 baud · Legacy EBB',
    protocolKind: 'eggduino',
  },
  {
    id: 'eieiai-uno',
    label: 'Ei-Ei-Ai (Uno + CNC Shield v3)',
    transportHint: 'USB WebSerial · 9600 baud · EBB + JSON + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'eieiai-megapi',
    label: 'Ei-Ei-Ai (Makeblock MegaPi)',
    transportHint: 'USB WebSerial · 9600 baud · EBB + JSON + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'eieiai-skr-pico',
    label: 'Ei-Ei-Ai (BTT SKR Pico · RP2040)',
    transportHint: 'USB WebSerial · 9600 baud · EBB + JSON + TMC2209 + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'eieiai-esp32-d1-r32',
    label: 'Ei-Ei-Ai (Wemos D1 R32 · ESP32)',
    transportHint: 'USB / Wi-Fi · 9600 baud · EBB + JSON + Wi-Fi + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'eieiai-esp32s3',
    label: 'Ei-Ei-Ai (ESP32-S3)',
    transportHint: 'USB / Wi-Fi · 9600 baud · EBB + JSON + Wi-Fi + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'eieiai-mks-dlc32',
    label: 'Ei-Ei-Ai (MKS DLC32 · ESP32)',
    transportHint: 'USB WebSerial · 9600 baud · EBB + JSON + I2SO + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'eieiai-mks-tinybee',
    label: 'Ei-Ei-Ai (MKS TinyBee · ESP32)',
    transportHint: 'USB WebSerial · 9600 baud · EBB + JSON + I2SO + Servo Speed',
    protocolKind: 'eieiai',
  },
  {
    id: 'ebb-original',
    label: 'Original EggBot (EiBotBoard)',
    transportHint: 'USB WebSerial · 9600 baud · Stock EBB',
    protocolKind: 'ebb',
  },
  {
    id: 'fluidnc-mks',
    label: 'MKS DLC32 / TinyBee (FluidNC)',
    transportHint: 'USB WebSerial · 115200 baud · G-Code (WiFi/IP planned)',
    protocolKind: 'gcode',
  },
  {
    id: 'grblhal-skr-pico',
    label: 'BTT SKR Pico (grblHAL)',
    transportHint: 'USB WebSerial · 115200 baud · G-Code · TMC2209 + GPIO 29 servo',
    protocolKind: 'gcode',
  },
  {
    id: 'custom-gcode',
    label: 'Custom Grbl / G-Code Plotter',
    transportHint: 'USB WebSerial · 115200 baud · G-Code',
    protocolKind: 'gcode',
  },
];

export function isGcodeMachineProfile(id?: MachineProfileId): boolean {
  return id === 'fluidnc-mks' || id === 'grblhal-skr-pico' || id === 'custom-gcode';
}

export function isEieiaiMachineProfile(id?: MachineProfileId): boolean {
  return (
    id === 'eieiai-uno' ||
    id === 'eieiai-megapi' ||
    id === 'eieiai-skr-pico' ||
    id === 'eieiai-esp32-d1-r32' ||
    id === 'eieiai-esp32s3' ||
    id === 'eieiai-mks-dlc32' ||
    id === 'eieiai-mks-tinybee'
  );
}

/** Map a firmware `hello.board` string to the corresponding UI machine profile preset. */
export function boardToMachineProfileId(board?: string): MachineProfileId {
  switch (board) {
    case 'esp32-d1-r32':
      return 'eieiai-esp32-d1-r32';
    case 'esp32s3':
      return 'eieiai-esp32s3';
    case 'mks-dlc32':
      return 'eieiai-mks-dlc32';
    case 'mks-tinybee':
      return 'eieiai-mks-tinybee';
    case 'skr-pico':
      return 'eieiai-skr-pico';
    case 'megapi':
      return 'eieiai-megapi';
    default:
      return 'eieiai-uno';
  }
}

export type MotionPresetId = 'precision' | 'balanced' | 'fast' | 'custom';

export interface MotionSettings {
  preset: MotionPresetId;
  maxSpeedSps: number;
  maxAccelSps2: number;
  junctionDeviation: number;
}

export const MOTION_PRESETS: Record<
  Exclude<MotionPresetId, 'custom'>,
  Omit<MotionSettings, 'preset'>
> = {
  precision: { maxSpeedSps: 1200, maxAccelSps2: 4000, junctionDeviation: 25 },
  balanced: { maxSpeedSps: 2000, maxAccelSps2: 8000, junctionDeviation: 50 },
  fast: { maxSpeedSps: 3200, maxAccelSps2: 14000, junctionDeviation: 80 },
};

export function createMotionSettingsPreset(
  preset: MotionPresetId = 'balanced',
): MotionSettings {
  const base =
    preset === 'custom' ? MOTION_PRESETS.balanced : MOTION_PRESETS[preset];
  return {
    preset,
    ...base,
  };
}

export function inferMotionPreset(
  m: Pick<MotionSettings, 'maxSpeedSps' | 'maxAccelSps2' | 'junctionDeviation'>,
): MotionPresetId {
  for (const id of ['precision', 'balanced', 'fast'] as const) {
    const p = MOTION_PRESETS[id];
    if (
      m.maxSpeedSps === p.maxSpeedSps &&
      m.maxAccelSps2 === p.maxAccelSps2 &&
      m.junctionDeviation === p.junctionDeviation
    ) {
      return id;
    }
  }
  return 'custom';
}

export interface MachineSettings {
  /** Selected high-level machine profile (drives defaults & progressive UI disclosure). */
  machineProfile?: MachineProfileId;
  /** Which physical motor driver rotates the egg/ball. The other moves the pen arm. */
  eggAxis: AxisId;
  motor1: MotorSettings;
  motor2: MotorSettings;
  servo: ServoSettings;
  geometry: MachineGeometry;
  motion?: MotionSettings;
  gcode?: GcodeSettings;
}

export function createDefaultGcodeSettings(
  profileId: MachineProfileId = 'fluidnc-mks',
): GcodeSettings {
  return {
    penMode: profileId === 'custom-gcode' ? 'z-axis' : 'servo-s',
    penUpValue: profileId === 'custom-gcode' ? 5 : 180,
    penDownValue: profileId === 'custom-gcode' ? 0 : 140,
    customPenUpCmd: 'M280 P0 S90',
    customPenDownCmd: 'M280 P0 S40',
    feedRateDegPerMin: 1800,
  };
}

export function createDefaultMachineSettings(
  profileId: ProfileId = 'eggduino-legacy',
): MachineSettings {
  const isEbb = profileId === 'ebb3';
  const machineProfile: MachineProfileId = isEbb
    ? 'ebb-original'
    : profileId === 'eieiai'
      ? 'eieiai-uno'
      : 'eggduino-uno';
  return {
    machineProfile,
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
      raiseRate: 0,
      lowerRate: 0,
      pin: isEbb ? 'RB4' : 'D12',
    },
    gcode: createDefaultGcodeSettings(),
  };
}

export function createMachineSettingsForProfile(id: MachineProfileId): MachineSettings {
  if (id === 'auto') {
    return { ...createDefaultMachineSettings('eggduino-legacy'), machineProfile: 'auto' };
  }
  if (id === 'auto-wifi') {
    return { ...createDefaultMachineSettings('eieiai'), machineProfile: 'auto-wifi' };
  }
  if (id === 'ebb-original') return createDefaultMachineSettings('ebb3');
  if (id === 'eieiai-uno') return createDefaultMachineSettings('eieiai');
  if (id === 'eieiai-megapi') {
    const base = createDefaultMachineSettings('eieiai');
    return {
      ...base,
      machineProfile: 'eieiai-megapi',
      motor1: { ...base.motor1, pins: { step: 'D12', dir: 'D11', enable: 'D35' } },
      motor2: { ...base.motor2, pins: { step: 'D8', dir: 'D7', enable: 'D36' } },
      servo: { ...base.servo, pin: 'A6' },
    };
  }
  if (id === 'eieiai-skr-pico') {
    const base = createDefaultMachineSettings('eieiai');
    return {
      ...base,
      machineProfile: 'eieiai-skr-pico',
      motor1: { ...base.motor1, pins: { step: 'GPIO11', dir: 'GPIO10', enable: 'GPIO12' } },
      motor2: { ...base.motor2, pins: { step: 'GPIO6', dir: 'GPIO5', enable: 'GPIO7' } },
      servo: { ...base.servo, pin: 'GPIO29' },
    };
  }
  if (id === 'eieiai-esp32-d1-r32') {
    const base = createDefaultMachineSettings('eieiai');
    return {
      ...base,
      machineProfile: 'eieiai-esp32-d1-r32',
      motor1: { ...base.motor1, pins: { step: 'D26', dir: 'D16', enable: 'D12' } },
      motor2: { ...base.motor2, pins: { step: 'D25', dir: 'D17', enable: 'D12' } },
      servo: { ...base.servo, pin: 'D19' },
    };
  }
  if (id === 'eieiai-esp32s3') {
    const base = createDefaultMachineSettings('eieiai');
    return {
      ...base,
      machineProfile: 'eieiai-esp32s3',
    };
  }
  if (id === 'eieiai-mks-dlc32') {
    const base = createDefaultMachineSettings('eieiai');
    return {
      ...base,
      machineProfile: 'eieiai-mks-dlc32',
      motor1: { ...base.motor1, pins: { step: 'I2SO.1', dir: 'I2SO.2', enable: 'I2SO.0' } },
      motor2: { ...base.motor2, pins: { step: 'I2SO.5', dir: 'I2SO.6', enable: 'I2SO.0' } },
      servo: { ...base.servo, pin: 'GPIO32' },
    };
  }
  if (id === 'eieiai-mks-tinybee') {
    const base = createDefaultMachineSettings('eieiai');
    return {
      ...base,
      machineProfile: 'eieiai-mks-tinybee',
      motor1: { ...base.motor1, pins: { step: 'I2SO.1', dir: 'I2SO.2', enable: 'I2SO.0' } },
      motor2: { ...base.motor2, pins: { step: 'I2SO.4', dir: 'I2SO.5', enable: 'I2SO.3' } },
      servo: { ...base.servo, pin: 'GPIO2' },
    };
  }
  if (id === 'fluidnc-mks') {
    const base = createDefaultMachineSettings('eggduino-legacy');
    return {
      ...base,
      machineProfile: 'fluidnc-mks',
      motor1: { ...base.motor1, pins: { step: 'I2SO.1', dir: 'I2SO.2', enable: 'I2SO.0' } },
      motor2: { ...base.motor2, pins: { step: 'I2SO.5', dir: 'I2SO.6', enable: 'I2SO.4' } },
      servo: { ...base.servo, pin: 'GPIO25 / IO2' },
      gcode: createDefaultGcodeSettings('fluidnc-mks'),
    };
  }
  if (id === 'grblhal-skr-pico') {
    const base = createDefaultMachineSettings('eggduino-legacy');
    return {
      ...base,
      machineProfile: 'grblhal-skr-pico',
      motor1: { ...base.motor1, pins: { step: 'GPIO11', dir: 'GPIO10', enable: 'GPIO12' } },
      motor2: { ...base.motor2, pins: { step: 'GPIO6', dir: 'GPIO5', enable: 'GPIO7' } },
      servo: { ...base.servo, pin: 'GPIO29' },
      gcode: createDefaultGcodeSettings('grblhal-skr-pico'),
    };
  }
  if (id === 'custom-gcode') {
    const base = createDefaultMachineSettings('eggduino-legacy');
    return {
      ...base,
      machineProfile: 'custom-gcode',
      gcode: createDefaultGcodeSettings('custom-gcode'),
    };
  }
  return createDefaultMachineSettings('eggduino-legacy');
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
