import { describe, it, expect } from 'vitest';
import { workerSleep } from './worker-timer.js';

describe('workerSleep', () => {
  it('resolves after the requested delay (falling back cleanly when Worker is absent)', async () => {
    const t0 = Date.now();
    await workerSleep(10);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(5);
  });
});
