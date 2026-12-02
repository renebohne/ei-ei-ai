/**
 * Transport contract — issue 015, RED phase (test engineer).
 *
 * Pins PROJECT_PLAN.md §6.1's interface, to be implemented in `./types.js`:
 *
 *   interface Transport {
 *     open(options: OpenOptions): Promise<void>;
 *     close(): Promise<void>;
 *     write(data: Uint8Array): Promise<void>;
 *     read(): AsyncIterable<Uint8Array>;
 *     onDisconnect(cb: () => void): void;
 *   }
 *
 * The contract is verified two ways:
 * - compile-time (`npm run typecheck`): the exported pins below only
 *   typecheck when `./types.js` declares exactly these members and
 *   `OpenOptions` requires `baud` (D11: 9600 default / 115200 auto-detect
 *   is profile-driven; PP§6.2 DeviceProfile.baud).
 * - runtime (`npm test`): the five members are checked on the first
 *   implementation, MockTransport. `./types.js` exports types only, so its
 *   red shows up as the typecheck failure (TS2307) plus this file's runtime
 *   import of `./mock.js`.
 *
 * Profile-id note: the framing rules in `protocol/fixture-seeds.md` §0.3
 * label the three devices 'ebb' | 'legacy' | 'eieiai' (DEC24 renamed our
 * token from 'ng'; the DeviceProfile id is 'eieiai', renamed from
 * 'eggduino-ng' — plan §6.2 already aligned). The framing module follows
 * the seed labels (the normative framing source); mapping from
 * DeviceProfile.id to a framing profile is a profiles-layer concern that
 * lands with the device-profiles issue.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Transport, OpenOptions } from './types.js';
import { MockTransport } from './mock.js';

// Compile-time contract pins (exported so noUnusedLocals stays satisfied).
// 1. MockTransport must be structurally assignable to Transport.
export const _mockSatisfiesTransport = (t: MockTransport): Transport => t;
// 2. OpenOptions.baud is required, not optional.
export type OpenOptionsRequiresBaud = OpenOptions extends { baud: number } ? true : false;
export const _openOptionsRequiresBaud: OpenOptionsRequiresBaud = true;

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('Transport contract (PROJECT_PLAN §6.1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exposes open, close, write, and onDisconnect as methods', () => {
    const t: Transport = _mockSatisfiesTransport(new MockTransport([]));
    for (const member of ['open', 'close', 'write', 'onDisconnect'] as const) {
      expect(typeof t[member]).toBe('function');
    }
  });

  it('read() returns an async iterable of byte chunks', async () => {
    const t: Transport = new MockTransport([]);
    await t.open({ baud: 9600 });
    const stream = t.read();
    expect(typeof stream[Symbol.asyncIterator]).toBe('function');
    await t.close();
  });

  it('open() takes OpenOptions (baud) and close() resolves', async () => {
    const t: Transport = new MockTransport([]);
    await t.open({ baud: 9600 }); // D11: the profile carries the baud
    await t.close();
  });

  it('write() accepts Uint8Array bytes and resolves', async () => {
    const mock = new MockTransport([
      { expect: 'v\r', response: 'EBBv13_and_above Protocol emulated by eieiai V0.1\r\n' }, // eieiai §3.1 handshake
    ]);
    const t: Transport = _mockSatisfiesTransport(mock);
    await t.open({ baud: 9600 });
    await t.write(enc('v\r'));
    await t.close();
  });

  it('onDisconnect(cb) registers a callback and returns void', () => {
    const t: Transport = new MockTransport([]);
    expect(t.onDisconnect(() => {})).toBeUndefined();
  });
});
