/**
 * Lightweight WebSerial / Transport client for Grbl 1.1, FluidNC, and grblHAL.
 * Completely independent of EbbClient so EggDuino and eieiai paths remain untouched.
 */

import type { Transport } from '../transport/types.js';

export interface GrblStatus {
  state: string;
  mpos?: [number, number, number];
  raw: string;
}

export interface GrblMotorSync {
  eggStepsPerRev: number;
  armStepsPerRev: number;
  invertEgg: boolean;
  invertArm: boolean;
  maxSpeedDegPerMin?: number;
  maxAccelDegPerSec2?: number;
}

export class GrblClient {
  private readonly transport: Transport;
  private buffer = '';
  private lineQueue: string[] = [];
  private waiters: Array<() => void> = [];
  private closed = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(transport: Transport) {
    this.transport = transport;
    void this.startReadLoop();
  }

  private async startReadLoop(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.transport.read()) {
        this.buffer += decoder.decode(chunk, { stream: true });
        const parts = this.buffer.split(/\r\n|\n|\r/);
        this.buffer = parts.pop() ?? '';
        for (const p of parts) {
          const trimmed = p.trim();
          if (trimmed) {
            this.lineQueue.push(trimmed);
            const w = this.waiters.shift();
            w?.();
          }
        }
      }
    } catch {
      // Transport closed or aborted
    } finally {
      this.closed = true;
      while (this.waiters.length > 0) {
        this.waiters.shift()?.();
      }
    }
  }

  private nextLine(timeoutMs = 5000): Promise<string> {
    if (this.lineQueue.length > 0) {
      return Promise.resolve(this.lineQueue.shift()!);
    }
    if (this.closed) {
      return Promise.reject(new Error('Serial port closed'));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onLine);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for Grbl response'));
      }, timeoutMs);
      const onLine = () => {
        clearTimeout(timer);
        if (this.lineQueue.length > 0) {
          resolve(this.lineQueue.shift()!);
        } else {
          reject(new Error('Serial port closed'));
        }
      };
      this.waiters.push(onLine);
    });
  }

  private enqueueWrite(fn: () => Promise<void>): Promise<void> {
    const p = this.writeChain.then(fn, fn);
    this.writeChain = p.catch(() => {});
    return p;
  }

  async send(line: string, timeoutMs = 10000): Promise<string> {
    let result = 'ok';
    await this.enqueueWrite(async () => {
      const payload = new TextEncoder().encode(line.trim() + '\n');
      await this.transport.write(payload);
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const rem = Math.max(50, deadline - Date.now());
        const reply = await this.nextLine(rem);
        if (reply === 'ok') {
          result = 'ok';
          return;
        }
        if (reply.startsWith('error:') || reply.startsWith('ALARM:')) {
          throw new Error(`Grbl ${reply} for "${line.trim()}"`);
        }
        // Skip async status/banner lines (<...>, [MSG:...], Grbl ...)
      }
    });
    return result;
  }

  async sendRealtime(char: string): Promise<void> {
    await this.transport.write(new TextEncoder().encode(char));
  }

  async pause(): Promise<void> {
    await this.sendRealtime('!');
  }

  async resume(): Promise<void> {
    await this.sendRealtime('~');
  }

  async abort(): Promise<void> {
    await this.sendRealtime('\x18');
  }

  async queryStatus(timeoutMs = 500): Promise<GrblStatus | null> {
    await this.sendRealtime('?');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const idx = this.lineQueue.findIndex((l) => l.startsWith('<') && l.endsWith('>'));
      if (idx >= 0) {
        const raw = this.lineQueue.splice(idx, 1)[0]!;
        const inner = raw.slice(1, -1);
        const state = inner.split('|')[0] ?? 'Unknown';
        return { state, raw };
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    return null;
  }

  async syncMotorSettings(cfg: GrblMotorSync): Promise<void> {
    const xStepsPerDeg = (cfg.eggStepsPerRev / 360).toFixed(4);
    const yStepsPerDeg = (cfg.armStepsPerRev / 360).toFixed(4);
    const dirMask = (cfg.invertEgg ? 1 : 0) | (cfg.invertArm ? 2 : 0);
    await this.send(`$100=${xStepsPerDeg}`);
    await this.send(`$101=${yStepsPerDeg}`);
    await this.send(`$3=${dirMask}`);
    if (cfg.maxSpeedDegPerMin !== undefined) {
      const rate = Math.max(60, Math.round(cfg.maxSpeedDegPerMin));
      await this.send(`$110=${rate}`);
      await this.send(`$111=${rate}`);
    }
    if (cfg.maxAccelDegPerSec2 !== undefined) {
      const accel = Math.max(10, Math.round(cfg.maxAccelDegPerSec2));
      await this.send(`$120=${accel}`);
      await this.send(`$121=${accel}`);
    }
  }
}
