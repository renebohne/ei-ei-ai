import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { EbbClient } from '../ebb/client.js';
import { PROFILES } from './profiles.js';
import { ResponseFramer } from '../transport/framing.js';
import { MockTransport } from '../transport/mock.js';
import { createDefaultMachineSettings } from './machine-settings.js';
import {
  buildJsonCommand,
  parseJsonResponse,
  machineSettingsToDeviceConfig,
  deviceConfigToMachineSettings,
  DEFAULT_DEVICE_MOTION_CONFIG,
  DEFAULT_DEVICE_SAFETY_CONFIG,
} from './json-channel.js';

describe('JSON management channel codec & fixtures', () => {
  it('maps MachineSettings <-> DeviceMachineConfig 1:1', () => {
    const base = createDefaultMachineSettings('eieiai');
    base.eggAxis = 'motor2';
    base.motor1.invertDirection = true;
    base.motor2.microstepping = 32;
    base.servo.upPosition = 15200;
    base.servo.downPosition = 20800;

    const dev = machineSettingsToDeviceConfig(base, {
      motion: { maxSpeedSps: 2500, maxAccelSps2: 9000, junctionDeviation: 0.04 },
      safety: { idleTimeoutMs: 12000 },
    });
    expect(dev.eggAxis).toBe('motor2');
    expect(dev.motor1.invertDirection).toBe(true);
    expect(dev.motor2.microstepping).toBe(32);
    expect(dev.motion.maxSpeedSps).toBe(2500);
    expect(dev.safety.idleTimeoutMs).toBe(12000);

    const roundTrip = deviceConfigToMachineSettings(dev, base);
    expect(roundTrip.eggAxis).toBe('motor2');
    expect(roundTrip.motor1.invertDirection).toBe(true);
    expect(roundTrip.motor2.microstepping).toBe(32);
    expect(roundTrip.servo.upPosition).toBe(15200);
    expect(roundTrip.servo.downPosition).toBe(20800);
    expect(roundTrip.geometry).toEqual(base.geometry);
  });

  it('serializes JSON commands as single-line JSON terminated by LF', () => {
    const line = buildJsonCommand({ cmd: 'hello' });
    expect(line).toBe('{"cmd":"hello"}\n');

    const cfgLine = buildJsonCommand({
      cmd: 'config.set',
      persist: true,
      config: machineSettingsToDeviceConfig(createDefaultMachineSettings('eieiai'), {
        motion: DEFAULT_DEVICE_MOTION_CONFIG,
        safety: DEFAULT_DEVICE_SAFETY_CONFIG,
      }),
    });
    expect(cfgLine.startsWith('{')).toBe(true);
    expect(cfgLine.endsWith('\n')).toBe(true);
    expect(cfgLine.slice(0, -1)).not.toContain('\n');
  });

  it('validates and parses all golden JSON fixtures in protocol/fixtures/eieiai/', () => {
    const dir = resolve(process.cwd(), '../protocol/fixtures/eieiai');
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.trace'))
      .filter((f) => /^channel: json$/m.test(readFileSync(resolve(dir, f), 'utf8')))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(6);

    for (const file of files) {
      const text = readFileSync(resolve(dir, file), 'utf8');
      const lines = text.split(/\r?\n/);
      const reqLines = lines.filter((l) => l.startsWith('--> '));
      const resLines = lines.filter((l) => l.startsWith('<-- '));
      expect(reqLines.length).toBeGreaterThan(0);
      expect(resLines.length).toBe(reqLines.length);

      for (const resLine of resLines) {
        const rawJson = resLine.slice(4).replace(/(\\r)?\\n$/, '');
        const parsed = parseJsonResponse(rawJson);
        expect(parsed).toBeDefined();
      }
    }
  });

  it('sends config.get / config.set over EbbClient.sendJson without colliding with EBB', async () => {
    const mock = new MockTransport([
      {
        expect: '{"cmd":"config.get"}\n',
        response:
          '{"ok":true,"cmd":"config.get","configSource":"stored","config":{"eggAxis":"motor2","motor1":{"stepsPerRev":200,"microstepping":16,"invertDirection":true,"pins":{"step":"D12","dir":"D11","enable":"D35"}},"motor2":{"stepsPerRev":200,"microstepping":16,"invertDirection":false,"pins":{"step":"D8","dir":"D7","enable":"D36"}},"servo":{"upPosition":15500,"downPosition":20500,"invertDirection":false,"raiseDelayMs":250,"lowerDelayMs":250,"pin":"A6"},"motion":{"maxSpeedSps":2000,"maxAccelSps2":8000,"junctionDeviation":0.05},"safety":{"idleTimeoutMs":10000}}}\r\n',
      },
      {
        expect: 'v\r',
        response: 'EBBv13_and_above Protocol emulated by eieiai V0.1\r\n',
      },
    ]);
    await mock.open({ baud: 9600 });
    const client = new EbbClient({
      transport: mock,
      profile: PROFILES.eieiai,
      framing: new ResponseFramer({ profile: 'eieiai', idleMs: 50 }),
    });

    const res = await client.sendJson({ cmd: 'config.get' });
    expect(res.ok).toBe(true);
    if (res.ok && res.cmd === 'config.get') {
      const imported = deviceConfigToMachineSettings(
        res.config,
        createDefaultMachineSettings('eieiai'),
      );
      expect(imported.eggAxis).toBe('motor2');
      expect(imported.motor1.invertDirection).toBe(true);
      expect(imported.motor1.pins.step).toBe('D12');
      expect(imported.servo.pin).toBe('A6');
    }

    const ver = await client.send('v');
    expect(ver.lines[0]).toContain('eieiai');
    await mock.close();
  });
});
