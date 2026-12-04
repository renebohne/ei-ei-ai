/**
 * Background-tab-safe timer scheduler.
 *
 * Chromium clamps main-thread `setTimeout` calls to >= 1000 ms when a tab is
 * in the background. Running `setTimeout` inside a Dedicated Web Worker avoids
 * main-thread timer throttling so legacy EggDuino pacing (`waitGate` and
 * `scheduleLegacyProof`) keeps running at full speed when the user switches
 * tabs or minimizes/covers the window.
 *
 * Falls back cleanly to `globalThis.setTimeout` in Node/Vitest or when
 * Workers are blocked by CSP.
 */

export interface TimerScheduler {
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
  dispose?(): void;
}

const WORKER_SOURCE = `
const timers = new Map();
self.onmessage = (e) => {
  const msg = e.data;
  if (!msg) return;
  if (msg.type === 'set') {
    const t = setTimeout(() => {
      timers.delete(msg.id);
      self.postMessage({ type: 'fire', id: msg.id });
    }, msg.delayMs);
    timers.set(msg.id, t);
  } else if (msg.type === 'clear') {
    const t = timers.get(msg.id);
    if (t !== undefined) {
      clearTimeout(t);
      timers.delete(msg.id);
    }
  }
};
`;

function createFallbackTimer(): TimerScheduler {
  const handles = new Map<number, ReturnType<typeof setTimeout>>();
  let nextId = 1;

  return {
    setTimeout(callback: () => void, delayMs: number): number {
      const id = nextId++;
      const handle = globalThis.setTimeout(() => {
        handles.delete(id);
        callback();
      }, Math.max(0, delayMs));
      handles.set(id, handle);
      return id;
    },
    clearTimeout(id: number): void {
      const handle = handles.get(id);
      if (handle !== undefined) {
        globalThis.clearTimeout(handle);
        handles.delete(id);
      }
    },
    dispose(): void {
      for (const handle of handles.values()) {
        globalThis.clearTimeout(handle);
      }
      handles.clear();
    },
  };
}

export function createBackgroundTimer(): TimerScheduler {
  const canUseWorker =
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function';

  if (!canUseWorker) {
    return createFallbackTimer();
  }

  let blobUrl: string | null = null;
  let worker: Worker | null = null;
  try {
    const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
    blobUrl = URL.createObjectURL(blob);
    worker = new Worker(blobUrl);
  } catch {
    if (blobUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(blobUrl);
    }
    return createFallbackTimer();
  }

  const callbacks = new Map<number, () => void>();
  let nextId = 1;

  worker.onmessage = (event: MessageEvent<{ type: string; id: number }>) => {
    const data = event.data;
    if (!data || data.type !== 'fire') return;
    const cb = callbacks.get(data.id);
    if (cb) {
      callbacks.delete(data.id);
      cb();
    }
  };

  return {
    setTimeout(callback: () => void, delayMs: number): number {
      const id = nextId++;
      callbacks.set(id, callback);
      worker!.postMessage({ type: 'set', id, delayMs: Math.max(0, delayMs) });
      return id;
    },
    clearTimeout(id: number): void {
      if (callbacks.delete(id)) {
        worker!.postMessage({ type: 'clear', id });
      }
    },
    dispose(): void {
      callbacks.clear();
      worker?.terminate();
      if (blobUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(blobUrl);
      }
      worker = null;
      blobUrl = null;
    },
  };
}
