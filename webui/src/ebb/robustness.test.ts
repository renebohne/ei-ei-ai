import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LineSplitter, ResponseFramer, type DeviceResponse } from '../transport/framing.js';
import { MockTransport, type ScriptStep } from '../transport/mock.js';
import { PROFILES } from '../profiles/profiles.js';
import { EbbClient, EbbCommandError } from './client.js';
import { JobStreamer } from '../job/streamer.js';
import { planJob } from '../job/planner.js';
import { DEFAULT_OBJECT_PROFILE } from '../job/model.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('serial fuzzing and timeout/disconnect recovery (issue 037)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('LineSplitter + ResponseFramer recover cleanly from wrong-baud binary noise, NULs, partial lines, and 10KB overlong lines', async () => {
    const splitter = new LineSplitter();
    const framer = new ResponseFramer({ profile: 'eieiai', idleMs: 50 });
    const responses: DeviceResponse[] = [];
    framer.onResponse((r) => responses.push(r));

    const feedBytes = (bytes: Uint8Array): void => {
      for (const line of splitter.push(bytes)) {
        framer.pushLine(line);
      }
    };

    // Wrong-baud noise + NUL + partial CR + 10KB garbage line + valid OK
    feedBytes(new Uint8Array([0xff, 0xfe, 0x00, 0x81, 0x9f, 0x0d, 0x80, 0x0a]));
    feedBytes(enc('X'.repeat(10_000) + '\r\n'));
    feedBytes(enc('OK\r\n'));

    await vi.advanceTimersByTimeAsync(100);
    expect(responses.some((r) => r.completedBy === 'ok' && !r.error)).toBe(true);
  });

  it('EbbClient never deadlocks on command timeout and refuses subsequent commands cleanly', async () => {
    const script: ScriptStep[] = [
      // Device never answers SM
      { expect: 'SM,100,10,0\r' },
    ];
    const mock = new MockTransport(script);
    await mock.open({ baud: 9600 });
    const client = new EbbClient({
      transport: mock,
      profile: PROFILES.eieiai,
      framing: new ResponseFramer({ profile: 'eieiai', idleMs: 50 }),
    });

    let err1: unknown;
    const p1 = client.send('SM,100,10,0', { timeoutMs: 100 }).catch((e) => {
      err1 = e;
    });
    await vi.advanceTimersByTimeAsync(150);
    await p1;

    expect(err1).toBeInstanceOf(EbbCommandError);
    expect((err1 as EbbCommandError).kind).toBe('timeout');
    expect(client.state).toBe('error');

    let err2: unknown;
    await client.send('QP').catch((e) => {
      err2 = e;
    });
    expect(err2).toBeInstanceOf(EbbCommandError);
    expect((err2 as EbbCommandError).kind).toBe('unavailable');

    await mock.close();
  });

  it('JobStreamer settles to error and preserves completed count on mid-stream client disconnect', async () => {
    const plotJob = {
      polylines: [{ points: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 30 }], strokeColor: 'black', strokeWidth: 0.4, fill: null }],
      objectProfile: DEFAULT_OBJECT_PROFILE,
      deviceProfile: PROFILES.eieiai,
    };
    const plan = planJob(plotJob);

    const script: ScriptStep[] = [
      { expect: 'EM,1,1\r', response: 'OK\r\n' },
      { expect: 'SC,4,16000\r', response: 'OK\r\n' },
      { expect: 'SC,5,20000\r', response: 'OK\r\n' },
      { disconnect: true, delayMs: 5 },
    ];
    const mock = new MockTransport(script);
    await mock.open({ baud: 9600 });
    const client = new EbbClient({
      transport: mock,
      profile: PROFILES.eieiai,
      framing: new ResponseFramer({ profile: 'eieiai', idleMs: 50 }),
    });

    const streamer = new JobStreamer(client);
    const runPromise = streamer.run(plotJob);
    await vi.advanceTimersByTimeAsync(200);
    const result = await runPromise;
    expect(result.outcome).toBe('error');
    expect(result.error).toBeInstanceOf(EbbCommandError);

    expect(streamer.state).toBe('error');
    expect(result.sent).toBeGreaterThan(0);
    expect(result.sent).toBeLessThanOrEqual(plan.actions.length);

    await mock.close();
  });
});
