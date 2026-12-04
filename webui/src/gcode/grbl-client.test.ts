import { describe, it, expect } from 'vitest';
import { GrblClient } from './grbl-client.js';
import { MockTransport } from '../transport/mock.js';

describe('GrblClient', () => {
  it('sends G-code lines and resolves on ok, rejecting on error:', async () => {
    const t = new MockTransport([
      { expect: 'G0 X10 Y0\n', response: 'ok\r\n' },
      { expect: 'G99\n', response: 'error:20\r\n' },
    ]);
    await t.open({ baud: 115200 });
    const client = new GrblClient(t);

    await expect(client.send('G0 X10 Y0')).resolves.toBe('ok');
    await expect(client.send('G99')).rejects.toThrow(/error:20/);
  });

  it('supports pause (!), resume (~), soft-reset abort (0x18), and ? status query', async () => {
    const t = new MockTransport([
      { expect: '?', response: '<Run|MPos:10.000,5.000,0.000|FS:1200,0>\r\n' },
      { expect: '!' },
      { expect: '~' },
      { expect: '\x18' },
    ]);
    await t.open({ baud: 115200 });
    const client = new GrblClient(t);

    const status = await client.queryStatus();
    expect(status?.state).toBe('Run');

    await client.pause();
    await client.resume();
    await client.abort();
    expect(t.writes).toHaveLength(4);
  });

  it('syncs motor steps/deg ($100/$101) and direction invert ($3) from MachineSettings', async () => {
    const t = new MockTransport([
      { expect: '$100=8.8889\n', response: 'ok\r\n' },
      { expect: '$101=8.8889\n', response: 'ok\r\n' },
      { expect: '$3=1\n', response: 'ok\r\n' },
      { expect: '$110=2400\n', response: 'ok\r\n' },
      { expect: '$111=2400\n', response: 'ok\r\n' },
      { expect: '$120=120\n', response: 'ok\r\n' },
      { expect: '$121=120\n', response: 'ok\r\n' },
    ]);
    await t.open({ baud: 115200 });
    const client = new GrblClient(t);

    await client.syncMotorSettings({
      eggStepsPerRev: 3200,
      armStepsPerRev: 3200,
      invertEgg: true,
      invertArm: false,
      maxSpeedDegPerMin: 2400,
      maxAccelDegPerSec2: 120,
    });
    expect(t.writes).toHaveLength(7);
  });
});
