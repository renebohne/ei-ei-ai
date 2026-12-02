/**
 * MockTransport — scripted request→response replay for CI — issue 015.
 *
 * One `write()` consumes the next ScriptStep in order: the script IS the
 * scenario. A step's `expect` must match the written bytes exactly (byte
 * discipline: legacy `v\n` never executes, `V\r` is the wrong case) or the
 * write rejects WITHOUT consuming the step; a matching write emits
 * `response` as ONE read chunk after `delayMs` of simulated time (global
 * setTimeout — drive it with vitest fake timers, no real sleeps); a step
 * with `disconnect: true` fires the onDisconnect callback after its delay
 * and ends the byte stream; a step with neither is silence (legacy §5
 * N8/N9 rows).
 *
 * Golden-fixture compatibility (issue 003): each fixture row maps
 * mechanically onto a ScriptStep — request bytes → `expect`, response
 * bytes → `response`, row timing → `delayMs` — so the future loader is a
 * thin adapter and this surface stays byte-exact by design. A step with
 * both `response` and `disconnect` is a script-author error; disconnect
 * wins and the response never arrives.
 *
 * `close()` is idempotent, ends read() iteration cleanly (delivering
 * already-buffered chunks first) and does NOT fire onDisconnect — an
 * explicit close is not a device removal. `onDisconnect` holds one
 * callback slot; a later registration replaces the earlier one.
 */

import type { OpenOptions, Transport } from './types.js';

/** One scripted request→reaction row. See the module doc for semantics. */
export interface ScriptStep {
  /** Bytes the next write must match exactly (decoded). Absent: any write. */
  expect?: string;
  /** Bytes emitted as ONE read chunk after `delayMs`. Absent: silence. */
  response?: string;
  /** Fire onDisconnect after `delayMs` and end the byte stream. */
  disconnect?: boolean;
  /** Simulated device latency before response/disconnect fires. @default 0 */
  delayMs?: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class MockTransport implements Transport {
  /** Every write() attempt in call order — accepted or rejected alike. */
  readonly writes: Uint8Array[] = [];

  private readonly script: readonly ScriptStep[];
  private cursor = 0;
  private opened = false;
  private portClosed = false;
  private disconnected = false;
  private ended = false;
  private disconnectCb: (() => void) | null = null;
  private readonly queue: Uint8Array[] = [];
  private wakeup: (() => void) | null = null;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(script: readonly ScriptStep[]) {
    this.script = script;
  }

  async open(_options: OpenOptions): Promise<void> {
    // The mock ignores the baud rate — a scripted device has no wire. The
    // parameter stays so the contract (and profiles, D11) shape the call.
    if (this.opened) throw new Error('MockTransport: open() called twice');
    this.opened = true;
  }

  async close(): Promise<void> {
    if (!this.portClosed) {
      this.portClosed = true;
      this.endStream();
    }
  }

  onDisconnect(cb: () => void): void {
    this.disconnectCb = cb;
  }

  read(): AsyncIterable<Uint8Array> {
    return this.readStream();
  }

  async write(data: Uint8Array): Promise<void> {
    this.writes.push(data.slice()); // every attempt, even one that rejects below

    if (!this.opened) throw new Error('MockTransport: write() before open()');
    if (this.portClosed) throw new Error('MockTransport: write() after close()');
    if (this.disconnected) throw new Error('MockTransport: write() after disconnect');

    const step = this.script.at(this.cursor);
    if (step === undefined) {
      throw new Error(`MockTransport: script exhausted after ${this.script.length} step(s)`);
    }
    if (step.expect !== undefined) {
      const expected = encoder.encode(step.expect);
      if (!bytesEqual(expected, data)) {
        const actual = decoder.decode(data);
        throw new Error(
          `MockTransport: write ${this.writes.length} mismatched script step ${this.cursor}: expected "${step.expect}", got "${actual}"`,
        );
      }
    }
    this.cursor += 1; // only a matching write consumes the step

    const delayMs = step.delayMs ?? 0;
    if (step.disconnect === true) {
      this.schedule(delayMs, () => {
        this.disconnected = true;
        this.endStream(); // the port is gone: nothing further arrives
        this.disconnectCb?.();
      });
    } else if (step.response !== undefined) {
      const chunk = encoder.encode(step.response);
      this.schedule(delayMs, () => this.deliver(chunk));
    }
    // else: silent step — the host hears nothing at all.
  }

  private schedule(delayMs: number, fire: () => void): void {
    const handle = setTimeout(() => {
      this.pendingTimers.delete(handle);
      fire();
    }, delayMs);
    this.pendingTimers.add(handle);
  }

  private deliver(chunk: Uint8Array): void {
    // Unreachable while close()/disconnect cancel pending timers; kept so a
    // future edit can never deliver into an ended stream.
    if (this.ended) return;
    this.queue.push(chunk);
    this.releaseReader();
  }

  private endStream(): void {
    for (const handle of this.pendingTimers) clearTimeout(handle);
    this.pendingTimers.clear();
    this.ended = true;
    this.releaseReader();
  }

  private releaseReader(): void {
    const wake = this.wakeup;
    this.wakeup = null;
    wake?.();
  }

  private async *readStream(): AsyncGenerator<Uint8Array, void, void> {
    for (;;) {
      while (this.queue.length > 0) yield this.queue.shift()!;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wakeup = resolve;
      });
    }
  }
}
