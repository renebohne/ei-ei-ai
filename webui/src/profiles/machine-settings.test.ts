import { describe, it, expect } from 'vitest';
import {
  createDefaultMachineSettings,
  createMachineSettingsForProfile,
  createMotionSettingsPreset,
  degreesToSteps,
  inferMotionPreset,
  isEieiaiMachineProfile,
  isGcodeMachineProfile,
  microstepsPerRev,
  stepsToDegrees,
  effectiveServoPositions,
  resolveAxisMapping,
  MICROSTEPPING_OPTIONS,
} from './machine-settings.js';

describe('machine-settings', () => {
  it('provides standard microstepping options', () => {
    expect(MICROSTEPPING_OPTIONS).toEqual([1, 2, 4, 8, 16, 32]);
  });

  it('creates sensible defaults for eggduino-legacy (Uno + CNC Shield v3)', () => {
    const s = createDefaultMachineSettings('eggduino-legacy');
    expect(s.motor1.stepsPerRev).toBe(200);
    expect(s.motor1.microstepping).toBe(16);
    expect(microstepsPerRev(s.motor1)).toBe(3200);
    expect(s.motor1.pins.step).toBe('D2');
    expect(s.motor2.pins.step).toBe('D3');
    expect(s.servo.pin).toBe('D12');
    expect(s.geometry.preset).toBe('herbert-b1');
    expect(s.geometry.armLengthMm).toBe(72.5);
  });

  it('converts degrees to steps and back respecting microstepping and invertDirection', () => {
    const motor = createDefaultMachineSettings('ebb3').motor1;
    // 200 * 16 = 3200 steps/rev -> 90 deg = 800 steps
    expect(degreesToSteps(90, motor)).toBe(800);
    expect(stepsToDegrees(800, motor)).toBeCloseTo(90, 5);

    const inverted = { ...motor, invertDirection: true };
    expect(degreesToSteps(90, inverted)).toBe(-800);
    expect(stepsToDegrees(-800, inverted)).toBeCloseTo(90, 5);
  });

  it('swaps effective servo up/down positions when servo is inverted', () => {
    const servo = createDefaultMachineSettings('ebb3').servo;
    const normal = effectiveServoPositions(servo);
    expect(normal.up).toBe(servo.upPosition);
    expect(normal.down).toBe(servo.downPosition);

    const inverted = effectiveServoPositions({ ...servo, invertDirection: true });
    expect(inverted.up).toBe(servo.downPosition);
    expect(inverted.down).toBe(servo.upPosition);
  });

  it('maps egg and arm steps to M1/M2 according to eggAxis', () => {
    const s = createDefaultMachineSettings('eggduino-legacy');
    expect(resolveAxisMapping(s).toWireSteps(100, 20)).toEqual({ m1: 100, m2: 20 });

    const swapped = { ...s, eggAxis: 'motor2' as const };
    const mapping = resolveAxisMapping(swapped);
    expect(mapping.eggAxis).toBe('motor2');
    expect(mapping.armAxis).toBe('motor1');
    expect(mapping.toWireSteps(100, 20)).toEqual({ m1: 20, m2: 100 });
  });

  it('creates tailored MachineSettings for G-Code and eieiai machine profiles', () => {
    const skr = createMachineSettingsForProfile('grblhal-skr-pico');
    expect(isGcodeMachineProfile(skr.machineProfile)).toBe(true);
    expect(isEieiaiMachineProfile(skr.machineProfile)).toBe(false);
    expect(skr.servo.pin).toBe('GPIO29');
    expect(skr.gcode?.penMode).toBe('servo-s');

    const megapi = createMachineSettingsForProfile('eieiai-megapi');
    expect(isEieiaiMachineProfile(megapi.machineProfile)).toBe(true);
    expect(isGcodeMachineProfile(megapi.machineProfile)).toBe(false);
    expect(megapi.servo.pin).toBe('A6');
  });

  it('creates motion presets and infers custom when numeric values are edited', () => {
    const prec = createMotionSettingsPreset('precision');
    expect(prec.preset).toBe('precision');
    expect(prec.maxSpeedSps).toBeLessThan(createMotionSettingsPreset('balanced').maxSpeedSps);
    expect(inferMotionPreset(prec)).toBe('precision');

    const fast = createMotionSettingsPreset('fast');
    expect(fast.maxAccelSps2).toBeGreaterThan(createMotionSettingsPreset('balanced').maxAccelSps2);
    expect(inferMotionPreset(fast)).toBe('fast');

    expect(inferMotionPreset({ ...prec, maxSpeedSps: prec.maxSpeedSps + 1 })).toBe('custom');
  });
});
