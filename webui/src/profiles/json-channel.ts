/**
 * Codec and 1:1 MachineSettings <-> DeviceMachineConfig mapping for the
 * Ei-Ei-Ai JSON management channel (`protocol/json-channel.md`).
 */

import {
  MICROSTEPPING_OPTIONS,
  type AxisId,
  type MachineSettings,
  type Microstepping,
  type MotorSettings,
  type ServoSettings,
} from './machine-settings.js';

export type MachineStateName =
  | 'BOOT'
  | 'IDLE'
  | 'RUNNING'
  | 'PAUSED'
  | 'ESTOP'
  | 'FAULT';

export type ConfigSource = 'stored' | 'default_empty' | 'default_corrupt';

export interface DeviceMotionConfig {
  maxSpeedSps: number;
  maxAccelSps2: number;
  junctionDeviation: number;
}

export interface DeviceSafetyConfig {
  idleTimeoutMs: number;
}

export interface DeviceMachineConfig {
  eggAxis: AxisId;
  motor1: MotorSettings;
  motor2: MotorSettings;
  servo: ServoSettings;
  motion: DeviceMotionConfig;
  safety: DeviceSafetyConfig;
}

export const DEFAULT_DEVICE_MOTION_CONFIG: DeviceMotionConfig = {
  maxSpeedSps: 2000,
  maxAccelSps2: 8000,
  junctionDeviation: 0.05,
};

export const DEFAULT_DEVICE_SAFETY_CONFIG: DeviceSafetyConfig = {
  idleTimeoutMs: 10000,
};

export type JsonChannelRequest =
  | { cmd: 'hello' }
  | { cmd: 'status' }
  | { cmd: 'es.clear' }
  | { cmd: 'config.get' }
  | { cmd: 'config.set'; config: Partial<DeviceMachineConfig>; persist?: boolean }
  | { cmd: 'config.reset' };

export interface JsonErrorResponse {
  ok: false;
  cmd: string;
  error: string;
  detail?: string;
}

export interface JsonHelloResponse {
  ok: true;
  cmd: 'hello';
  protocol: number;
  firmware: string;
  board: string;
  mcu: string;
  capabilities: string[];
}

export interface JsonStatusResponse {
  ok: true;
  cmd: 'status';
  state: MachineStateName;
  eggSteps: number;
  armSteps: number;
  queueDepth: number;
  queueCap: number;
  penDown: boolean;
  motorsEnabled: boolean;
  lastError: string | null;
}

export interface JsonConfigGetResponse {
  ok: true;
  cmd: 'config.get';
  configSource: ConfigSource;
  config: DeviceMachineConfig;
}

export interface JsonConfigSetResponse {
  ok: true;
  cmd: 'config.set';
  persisted: boolean;
}

export interface JsonConfigResetResponse {
  ok: true;
  cmd: 'config.reset';
  configSource: ConfigSource;
}

export interface JsonEsClearResponse {
  ok: true;
  cmd: 'es.clear';
  state: MachineStateName;
}

export type JsonChannelResponse =
  | JsonErrorResponse
  | JsonHelloResponse
  | JsonStatusResponse
  | JsonEsClearResponse
  | JsonConfigGetResponse
  | JsonConfigSetResponse
  | JsonConfigResetResponse;

export function buildJsonCommand(req: JsonChannelRequest): string {
  return `${JSON.stringify(req)}\n`;
}

export function parseJsonResponse(rawLine: string): JsonChannelResponse {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('{')) {
    throw new Error('Not a JSON channel response');
  }
  const parsed = JSON.parse(trimmed) as Partial<JsonChannelResponse>;
  if (typeof parsed.ok !== 'boolean' || typeof parsed.cmd !== 'string') {
    throw new Error('Malformed JSON channel response: missing ok/cmd');
  }
  return parsed as JsonChannelResponse;
}

function normalizeMicrostepping(val: number): Microstepping {
  return (MICROSTEPPING_OPTIONS as readonly number[]).includes(val)
    ? (val as Microstepping)
    : 16;
}

export function machineSettingsToDeviceConfig(
  settings: MachineSettings,
  extras?: {
    motion?: Partial<DeviceMotionConfig>;
    safety?: Partial<DeviceSafetyConfig>;
  },
): DeviceMachineConfig {
  return {
    eggAxis: settings.eggAxis,
    motor1: {
      stepsPerRev: settings.motor1.stepsPerRev,
      microstepping: settings.motor1.microstepping,
      invertDirection: settings.motor1.invertDirection,
      pins: { ...settings.motor1.pins },
    },
    motor2: {
      stepsPerRev: settings.motor2.stepsPerRev,
      microstepping: settings.motor2.microstepping,
      invertDirection: settings.motor2.invertDirection,
      pins: { ...settings.motor2.pins },
    },
    servo: { ...settings.servo },
    motion: {
      ...DEFAULT_DEVICE_MOTION_CONFIG,
      ...(extras?.motion ?? {}),
    },
    safety: {
      ...DEFAULT_DEVICE_SAFETY_CONFIG,
      ...(extras?.safety ?? {}),
    },
  };
}

export function deviceConfigToMachineSettings(
  dev: DeviceMachineConfig,
  base: MachineSettings,
): MachineSettings {
  return {
    eggAxis: dev.eggAxis === 'motor2' ? 'motor2' : 'motor1',
    motor1: {
      stepsPerRev: Math.max(1, Math.round(dev.motor1.stepsPerRev)),
      microstepping: normalizeMicrostepping(dev.motor1.microstepping),
      invertDirection: Boolean(dev.motor1.invertDirection),
      pins: { ...base.motor1.pins, ...dev.motor1.pins },
    },
    motor2: {
      stepsPerRev: Math.max(1, Math.round(dev.motor2.stepsPerRev)),
      microstepping: normalizeMicrostepping(dev.motor2.microstepping),
      invertDirection: Boolean(dev.motor2.invertDirection),
      pins: { ...base.motor2.pins, ...dev.motor2.pins },
    },
    servo: {
      ...base.servo,
      ...dev.servo,
    },
    geometry: { ...base.geometry },
  };
}
