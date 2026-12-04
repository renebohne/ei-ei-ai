import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackgroundTimer, type TimerScheduler } from './background-timer.js';
import { EbbClient } from './client.js';
import { PROFILES } from '../profiles/profiles.js';
import { ResponseFramer } from '../transport/framing.js';
import { MockTransport } from '../transport/mock.js';

describe('createBackgroundTimer', () => {
  const originalWorker = globalThis.Worker;
  const originalBlob = globalThis.Blob;
  const originalCreateObjectURL = globalThis.URL?.createObjectURL;
  const originalRevokeObjectURL = globalThis.URL?.revokeObjectURL;

  afterEach(() => {
    vi.useRealTimers();
    if (originalWorker === undefined) {
      delete (globalThis as Record<string, unknown>).Worker;
    } else {
      globalThis.Worker = originalWorker;
    }
    if (originalBlob === undefined) {
      delete (globalThis as Record<string, unknown>).Blob;
    } else {
      globalThis.Blob = originalBlob;
    }
    if (globalThis.URL) {
      if (originalCreateObjectURL) {
        globalThis.URL.createObjectURL = originalCreateObjectURL;
      }
      if (originalRevokeObjectURL) {
        globalThis.URL.revokeObjectURL = originalRevokeObjectURL;
      }
    }
  });

  it('falls back to globalThis.setTimeout when Worker is unavailable', () => {
    vi.useFakeTimers();
    delete (globalThis as Record<string, unknown>).Worker;

    const timer = createBackgroundTimer();
    const fired: string[] = [];
    timer.setTimeout(() => fired.push('a'), 50);
    const cancelId = timer.setTimeout(() => fired.push('b'), 50);
    timer.clearTimeout(cancelId);

    vi.advanceTimersByTime(49);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual(['a']);
    timer.dispose?.();
  });

  it('uses a Dedicated Worker when available and cancels via clear message', () => {
    const posted: Array<{ type: string; id: number; delayMs?: number }> = [];
    let terminated = false;
    let onMessageHandler: ((ev: { data: { type: string; id: number } }) => void) | undefined;

    class FakeWorker {
      constructor(_url: string | URL) {}
      set onmessage(fn: ((ev: { data: { type: string; id: number } }) => void) | null) {
        onMessageHandler = fn ?? undefined;
      }
      postMessage(msg: { type: string; id: number; delayMs?: number }) {
        posted.push(msg);
      }
      terminate() {
        terminated = true;
      }
    }

    (globalThis as Record<string, unknown>).Worker = FakeWorker;
    if (typeof globalThis.Blob === 'undefined') {
      (globalThis as Record<string, unknown>).Blob = class {};
    }
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-worker');
    const revokeSpy = vi.fn();
    globalThis.URL.revokeObjectURL = revokeSpy;

    const timer: TimerScheduler = createBackgroundTimer();
    const fired: number[] = [];
    const id1 = timer.setTimeout(() => fired.push(1), 42);
    const id2 = timer.setTimeout(() => fired.push(2), 100);
    timer.clearTimeout(id2);

    expect(posted).toEqual([
      { type: 'set', id: id1, delayMs: 42 },
      { type: 'set', id: id2, delayMs: 100 },
      { type: 'clear', id: id2 },
    ]);

    const dispatchWorkerMsg = onMessageHandler as
      | ((ev: { data: { type: string; id: number } }) => void)
      | undefined;
    dispatchWorkerMsg?.({ data: { type: 'fire', id: id1 } });
    // Firing an already-cleared id must be a no-op
    dispatchWorkerMsg?.({ data: { type: 'fire', id: id2 } });
    expect(fired).toEqual([1]);

    timer.dispose?.();
    expect(terminated).toBe(true);
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-worker');
  });

  it('falls back to globalThis.setTimeout if Worker constructor throws', () => {
    vi.useFakeTimers();
    (globalThis as Record<string, unknown>).Worker = class {
      constructor() {
        throw new Error('CSP blocked Worker');
      }
    };
    if (typeof globalThis.Blob === 'undefined') {
      (globalThis as Record<string, unknown>).Blob = class {};
    }
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-worker');
    globalThis.URL.revokeObjectURL = vi.fn();

    const timer = createBackgroundTimer();
    let ran = false;
    timer.setTimeout(() => {
      ran = true;
    }, 25);

    vi.advanceTimersByTime(25);
    expect(ran).toBe(true);
  });

  it('EbbClient routes eggduino-legacy waitGate and proof timers through injected TimerScheduler', async () => {
    vi.useFakeTimers();
    const transport = new MockTransport([
      { expect: 'SM,100,10,0\r', response: 'OK\r\n' },
      { expect: 'SM,80,10,0\r', response: 'OK\r\n' },
    ]);
    await transport.open({ baud: PROFILES['eggduino-legacy'].baud });
    const framing = new ResponseFramer({ profile: 'legacy', idleMs: 50 });
    const scheduledDelays: number[] = [];
    const customTimer: TimerScheduler = {
      setTimeout(cb, delayMs) {
        scheduledDelays.push(delayMs);
        return globalThis.setTimeout(cb, delayMs) as unknown as number;
      },
      clearTimeout(id) {
        globalThis.clearTimeout(id);
      },
    };

    const client = new EbbClient({
      transport,
      profile: PROFILES['eggduino-legacy'],
      framing,
      timer: customTimer,
    });

    const runPromise = client.start([
      { kind: 'move', durationMs: 100, axis1: 10, axis2: 0 },
      { kind: 'move', durationMs: 80, axis1: 10, axis2: 0 },
    ]);

    await vi.runAllTimersAsync();
    const res = await runPromise;
    expect(res.outcome).toBe('complete');
    // Both scheduleLegacyProof and waitGate used the injected scheduler (>0 delays: 100+50ms, 80+50ms)
    expect(scheduledDelays.some((d) => d >= 100)).toBe(true);
    expect(scheduledDelays.some((d) => d >= 80)).toBe(true);
  });
});
