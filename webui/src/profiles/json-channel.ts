/**
 * Codec and 1:1 MachineSettings <-> DeviceMachineConfig mapping for the
 * Ei-Ei-Ai JSON management channel (`protocol/json-channel.md`).
 */

import {
  MICROSTEPPING_OPTIONS,
  inferMotionPreset,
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

export interface DeviceWifiConfig {
  enabled?: boolean;
  hostname: string;
  apSsid: string;
  apHasPassword: boolean;
  ssid: string;
  hasPassword: boolean;
}

export interface DeviceWifiPatch {
  enabled?: boolean;
  hostname?: string;
  apSsid?: string;
  apPassword?: string;
  ssid?: string;
  password?: string;
}

export interface DeviceMachineConfig {
  eggAxis: AxisId;
  motor1: MotorSettings;
  motor2: MotorSettings;
  servo: ServoSettings;
  motion: DeviceMotionConfig;
  safety: DeviceSafetyConfig;
  wifi?: DeviceWifiConfig;
  hasAccessPassword?: boolean;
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
  | { cmd: 'auth'; password: string }
  | { cmd: 'status' }
  | { cmd: 'es.clear' }
  | { cmd: 'config.get' }
  | {
      cmd: 'config.set';
      config: Partial<Omit<DeviceMachineConfig, 'wifi' | 'hasAccessPassword'>> & {
        wifi?: DeviceWifiPatch;
        accessPassword?: string;
      };
      persist?: boolean;
    }
  | { cmd: 'config.reset' }
  | { cmd: 'job.begin'; name: string; size: number }
  | { cmd: 'job.chunk'; data: string }
  | { cmd: 'job.end' }
  | { cmd: 'job.start' }
  | { cmd: 'job.pause' }
  | { cmd: 'job.resume' }
  | { cmd: 'job.abort' }
  | { cmd: 'job.speed'; percent: number }
  | { cmd: 'baud'; rate: 9600 | 115200 };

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
  wifi?: boolean;
  authRequired?: boolean;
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
  wifiMode?: 'off' | 'ap' | 'sta_connecting' | 'sta';
  ip?: string;
  storageFreeBytes?: number;
  storageTotalBytes?: number;
  jobState?: 'idle' | 'running' | 'paused';
  jobName?: string;
  jobBytesDone?: number;
  jobBytesTotal?: number;
  speedPct?: number;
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

export interface JsonSimpleOkResponse {
  ok: true;
  cmd: 'auth' | 'baud' | 'job.begin' | 'job.end' | 'job.start' | 'job.pause' | 'job.resume' | 'job.abort' | 'job.speed';
  rate?: number;
  size?: number;
  percent?: number;
}

export interface JsonJobChunkResponse {
  ok: true;
  cmd: 'job.chunk';
  bytesWritten: number;
}

export type JsonChannelResponse =
  | JsonErrorResponse
  | JsonHelloResponse
  | JsonStatusResponse
  | JsonConfigGetResponse
  | JsonConfigSetResponse
  | JsonConfigResetResponse
  | JsonEsClearResponse
  | JsonSimpleOkResponse
  | JsonJobChunkResponse;

export function buildJsonCommand(req: JsonChannelRequest): string {
  return `${JSON.stringify(req)}\n`;
}

export function parseJsonResponse(rawLine: string): JsonChannelResponse {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('{')) {
    throw new Error('Not a JSON channel response');
  }
  let parsed: Partial<JsonChannelResponse>;
  try {
    parsed = JSON.parse(trimmed) as Partial<JsonChannelResponse>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${msg} [len=${trimmed.length}, tail=${trimmed.slice(-80)}]`);
  }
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
      ...(settings.motion
        ? {
            maxSpeedSps: settings.motion.maxSpeedSps,
            maxAccelSps2: settings.motion.maxAccelSps2,
            junctionDeviation: settings.motion.junctionDeviation,
          }
        : {}),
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
    motion: {
      preset: inferMotionPreset(dev.motion),
      maxSpeedSps: dev.motion.maxSpeedSps,
      maxAccelSps2: dev.motion.maxAccelSps2,
      junctionDeviation: dev.motion.junctionDeviation,
    },
  };
}
