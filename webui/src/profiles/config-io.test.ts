import { describe, it, expect } from 'vitest';
import {
  serializeConfigBundle,
  parseConfigBundle,
  type EggBotConfigBundle,
} from './config-io.js';
import {
  createDefaultMachineSettings,
  createMotionSettingsPreset,
} from './machine-settings.js';
import { createDefaultPens } from '../pens/pens.js';
import { createObjectPreset } from '../geometry/egg-surface.js';

describe('config-io JSON export/import', () => {
  it('round-trips machine settings, pens, object dimensions, and processing preferences', () => {
    const machine = createDefaultMachineSettings('eggduino-legacy');
    machine.eggAxis = 'motor2';
    machine.motor1.invertDirection = true;
    machine.servo.downPosition = 12345;
    machine.motion = createMotionSettingsPreset('precision');

    const pens = createDefaultPens();
    pens[0].tipWidthMm = 0.6;
    pens[0].fillMode = 'concentric';
    pens[0].hatchAngleDeg = 90;
    pens[0].speedPct = 65;
    pens[0].servoDownOffset = -400;

    const objectDims = { ...createObjectPreset('duck'), flip180: true };

    const bundle: EggBotConfigBundle = {
      version: 1,
      machine,
      pens,
      penConfig: {
        singlePenMode: false,
        singlePenId: pens[1].id,
        colorMap: { '#ff0000': pens[1].id },
      },
      objectDims,
      processing: {
        sphericalCompensation: false,
        optimizeTravel: true,
        plotSpeedPct: 75,
      },
    };

    const json = serializeConfigBundle(bundle);
    const restored = parseConfigBundle(json);

    expect(restored.machine.eggAxis).toBe('motor2');
    expect(restored.machine.motor1.invertDirection).toBe(true);
    expect(restored.machine.servo.downPosition).toBe(12345);
    expect(restored.machine.motion?.preset).toBe('precision');
    expect(restored.machine.motion?.maxSpeedSps).toBe(1200);
    expect(restored.pens[0].tipWidthMm).toBe(0.6);
    expect(restored.pens[0].fillMode).toBe('concentric');
    expect(restored.pens[0].hatchAngleDeg).toBe(90);
    expect(restored.pens[0].speedPct).toBe(65);
    expect(restored.pens[0].servoDownOffset).toBe(-400);
    expect(restored.objectDims.preset).toBe('duck');
    expect(restored.objectDims.flip180).toBe(true);
    expect(restored.processing.plotSpeedPct).toBe(75);
  });

  it('rejects malformed JSON or unsupported versions cleanly', () => {
    expect(() => parseConfigBundle('{not json')).toThrow(/Invalid configuration/);
    expect(() => parseConfigBundle(JSON.stringify({ version: 99 }))).toThrow(
      /Unsupported configuration version/,
    );
  });
});
