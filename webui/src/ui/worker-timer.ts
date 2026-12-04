/**
 * Background-tab-safe sleep helper using an inline Blob Web Worker.
 * Chrome throttles window.setTimeout() to >=1000 ms in inactive tabs, which
 * stalls hardware plot polling (QM) and pacing. Web Worker timers are not
 * subject to the 1000 ms background-tab clamp.
 */

interface PendingSleep {
  resolve: () => void;
  fallbackTimer?: ReturnType<typeof setTimeout>;
}

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map<number, PendingSleep>();

function getWorker(): Worker | null {
  if (sharedWorker) return sharedWorker;
  if (workerFailed) return null;
  if (
    typeof Worker === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  try {
    const code = `
      self.onmessage = function (e) {
        const id = e.data.id;
        const ms = e.data.ms;
        setTimeout(function () {
          self.postMessage(id);
        }, ms);
      };
    `;
    const blob = new Blob([code], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = (ev: MessageEvent<number>) => {
      const entry = pending.get(ev.data);
      if (entry) {
        pending.delete(ev.data);
        if (entry.fallbackTimer !== undefined) clearTimeout(entry.fallbackTimer);
        entry.resolve();
      }
    };
    worker.onerror = () => {
      workerFailed = true;
      sharedWorker = null;
      for (const [id, entry] of pending.entries()) {
        pending.delete(id);
        if (entry.fallbackTimer !== undefined) clearTimeout(entry.fallbackTimer);
        entry.resolve();
      }
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

export function workerSleep(ms: number): Promise<void> {
  const delay = Math.max(0, ms);
  const worker = getWorker();
  if (!worker) {
    return new Promise((resolve) => setTimeout(resolve, delay));
  }
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, { resolve });
    worker.postMessage({ id, ms: delay });
  });
}
