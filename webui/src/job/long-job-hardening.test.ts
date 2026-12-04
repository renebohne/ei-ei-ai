import { describe, it, expect } from 'vitest';
import { EbbCommandError, type EbbAction, type RunCallbacks, type RunResult } from '../ebb/client.js';
import { PROFILES } from '../profiles/profiles.js';
import type { SvgPolyline } from '../svg/import.js';
import { DEFAULT_OBJECT_PROFILE } from './model.js';
import type { PlotJob } from './planner.js';
import { JobStreamer, type EbbClientLike } from './streamer.js';

function makeSoakPolylines(count: number): SvgPolyline[] {
  const polylines: SvgPolyline[] = [];
  for (let i = 0; i < count; i++) {
    const y = (i % 20) * 2 + 10;
    polylines.push({
      points: [
        { x: 10, y },
        { x: 40, y: y + 1 },
      ],
      strokeColor: '#111827',
      strokeWidth: 0.4,
      fill: 'none',
    });
  }
  return polylines;
}

function makePlotJob(polylines: readonly SvgPolyline[]): PlotJob {
  return {
    polylines,
    objectProfile: DEFAULT_OBJECT_PROFILE,
    deviceProfile: PROFILES.eieiai,
  };
}

function makeScriptedClient(opts?: {
  failAtIndex?: number;
  legacyResumeNull?: boolean;
}): EbbClientLike {
  let paused = false;
  let resumeWaiter: (() => void) | null = null;

  return {
    async start(actions: readonly EbbAction[], callbacks?: RunCallbacks): Promise<RunResult> {
      await Promise.resolve();
      let sent = 0;
      for (let i = 0; i < actions.length; i++) {
        while (paused) {
          await new Promise<void>((resolve) => {
            resumeWaiter = resolve;
          });
        }
        if (opts?.failAtIndex !== undefined && i === opts.failAtIndex) {
          const err = new EbbCommandError('SM', 'disconnected', 'USB unplugged');
          callbacks?.onError?.(err);
          return { outcome: 'error', sent, error: err };
        }
        sent++;
        callbacks?.onProgress?.({ sent, completed: sent, total: actions.length });
        callbacks?.onActionComplete?.(i);
      }
      return { outcome: 'complete', sent };
    },
    async pause() {
      paused = true;
      return { pen: 'up' };
    },
    async resume() {
      paused = false;
      const w = resumeWaiter;
      resumeWaiter = null;
      w?.();
      return opts?.legacyResumeNull ? null : { axis1: 120, axis2: -40 };
    },
    async stop() {
      paused = false;
    },
  };
}

describe('036 long-job hardening: soak, pause/resume, reconnect', () => {
  it('completes a 1000+ action soak without overrun and tracks exact progress', async () => {
    const client = makeScriptedClient();
    const streamer = new JobStreamer(client);
    const polylines = makeSoakPolylines(300); // > 1,000 planned EBB actions
    let lastProgress = { sent: 0, completed: 0, total: 0 };

    const result = await streamer.run(makePlotJob(polylines), {
      onProgress: (p) => {
        lastProgress = p;
      },
    });

    expect(result.outcome).toBe('complete');
    expect(streamer.state).toBe('complete');
    expect(lastProgress.total).toBeGreaterThan(1000);
    expect(lastProgress.completed).toBe(lastProgress.total);
  });

  it('supports mid-job pause and resume on both eieiai (QS) and legacy (null)', async () => {
    for (const legacy of [false, true]) {
      const client = makeScriptedClient({ legacyResumeNull: legacy });
      const streamer = new JobStreamer(client);
      const polylines = makeSoakPolylines(8);

      let pausedOnce = false;
      const res = await streamer.run(makePlotJob(polylines), {
        onProgress: (p) => {
          if (!pausedOnce && p.completed === 5) {
            pausedOnce = true;
            void streamer.pause().then(async (pauseRes) => {
              expect(pauseRes.pen).toBe('up');
              expect(streamer.state).toBe('paused');
              const pos = await streamer.resume();
              expect(pos).toEqual(legacy ? null : { axis1: 120, axis2: -40 });
            });
          }
        },
      });

      expect(res.outcome).toBe('complete');
      expect(streamer.state).toBe('complete');
    }
  });

  it('recovers from mid-job disconnect by resuming on a fresh client', async () => {
    const c1 = makeScriptedClient({ failAtIndex: 15 });
    const s1 = new JobStreamer(c1);
    const polylines = makeSoakPolylines(10);
    let completedBeforeDrop = 0;

    const first = await s1.run(makePlotJob(polylines), {
      onProgress: (p) => {
        completedBeforeDrop = p.completed;
      },
    });

    expect(first.outcome).toBe('error');
    expect(s1.state).toBe('error');
    expect(completedBeforeDrop).toBe(15);

    // Reconnect with a fresh client and run remaining polylines cleanly
    const c2 = makeScriptedClient();
    const s2 = new JobStreamer(c2);
    const second = await s2.run(makePlotJob(polylines.slice(3)));

    expect(second.outcome).toBe('complete');
    expect(s2.state).toBe('complete');
  });
});
