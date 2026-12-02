/**
 * WebSerialTransport — issue 016, RED phase (test engineer).
 *
 * `./webserial.js` does not exist yet: every test below is red until the
 * green phase implements the thin Web Serial adapter. By pinned design the
 * adapter is constructor-injectable — `new WebSerialTransport({ serial })` —
 * where `serial` is a minimal structural mirror of the Web Serial surface we
 * use: `requestPort` (with VID/PID filters), `port.open({ baudRate })`, the
 * `port.readable` / `port.writable` streams, and the port's `disconnect` event
 * via `addEventListener`. Production wiring passes `navigator.serial` at the
 * call site in `src/ui` (later issues — AGENTS.md: nothing else may touch
 * `navigator.serial`); these tests inject `FakeSerial` (`./fake-serial.js`,
 * self-checked in `./fake-serial.test.ts`). No `@types/web-serial`, no DOM,
 * no polyfills: Node's real ReadableStream/WritableStream power the fake.
 *
 * Contract being pinned (Transport, `./types.ts`; semantics mock.ts set):
 * - open({ baud }) requests the port via the injected serial, opens it with
 *   the given baud rate, wires the read loop and ONE disconnect listener, and
 *   resolves — WITHOUT waiting. `protocol/ebb-commands.md` §2.5: opening
 *   asserts DTR → the Uno resets → ~1.5–2 s of bootloader silence before `v`
 *   answers. That wait belongs to DETECTION (issue 017), not the transport:
 *   the transport just opens and streams. Pinned by the fake-timer test —
 *   open() must resolve with zero simulated time and leave no timer behind.
 * - open() rejects cleanly (readable Error, not a TypeError) when the serial
 *   API is missing entirely, when the user cancels the picker (real Chrome:
 *   NotFoundError — and a RETRY must then succeed: cancel-then-connect is
 *   normal UX), and when the port's open() fails (real: port-in-use
 *   NetworkError). The missing-API message pins "WebSerial … not available"
 *   because the UI (later issue) turns exactly that into a friendly notice.
 * - A double open rejects without re-requesting or re-opening a port.
 * - VID/PID filters given at construction are forwarded to `requestPort`
 *   (the UI cannot filter for itself — it may not touch `navigator.serial`);
 *   unconfigured means unconstrained, the "show all ports" escape hatch (a
 *   real empty-array filters argument is a TypeError in the browser).
 * - write() forwards bytes to the port writer in order; rejects before open,
 *   after close, after disconnect, and on writer errors.
 * - read() yields chunks in arrival order, respecting chunk boundaries —
 *   byte-stream pass-through; line framing is `./framing.ts`'s job, above
 *   this layer. A read() started after close or after disconnect ends
 *   immediately with no chunks (no hang on a dead stream).
 * - The port's disconnect event fires onDisconnect exactly once and ends
 *   read() cleanly. close ≠ disconnect (types.ts doc, mock.ts semantics).
 * - close() is idempotent, releases the port exactly once, never fires
 *   onDisconnect, and ends read() after draining already-buffered chunks.
 *   "Already-buffered" is mock.ts's definition: chunks the transport had
 *   already read off the stream into its own queue (the tests settle before
 *   closing so the pin is deterministic). Bytes still inside the serial
 *   stream at close time belong to the OS and die with port.close(), as in
 *   the real API — nothing observable pins those.
 * - Cleanup: after close the read loop's stream consumption is canceled
 *   exactly once and a STALE disconnect event (fired on the closed port)
 *   must not reach onDisconnect; after disconnect a fresh read() ends
 *   immediately and close() still resolves. No busy-wait, no dangling
 *   handles — and a leaked promise rejection fails this whole suite loudly.
 *
 * Typing pins: test 1 binds the instance to `Transport`, and the missing-API
 * test constructs with `serial: undefined` — the green constructor must
 * ACCEPT a possibly-absent API (production passes `navigator.serial`, which
 * lib.dom types as optional) and reject at open() time instead. `npm run
 * typecheck` is therefore red on the missing module by design; vitest does
 * not typecheck, `npm test` shows the behavioral red.
 *
 * Deliberately unpinned (green-phase freedom, flagged for issue 017+):
 * whether the disconnect path calls port.close() at all (the port is gone);
 * retry after a FAILED port.open(); exact write() error wordings; read()
 * before open (no stream exists yet — not a mock.ts pin either); concurrent
 * read() iterations (single-consumer per types.ts); a mid-session stream
 * ERROR with no disconnect event (the fake ends the stream on the event;
 * the transport must never hang or leak there — the suite's unhandled-
 * rejection failure is the guard). `port.forget()` is out of scope for 016.
 */

import { describe, it, expect, vi } from 'vitest';
import { WebSerialTransport } from './webserial.js';
import { FakeSerial } from './fake-serial.js';
import type { Transport } from './types.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

/**
 * Let microtask-only stream plumbing settle. Every mechanism in play (real
 * Web Streams, the adapter's queue/wakeup) runs on microtasks; one macrotask
 * boundary flushes the whole chain. A few turns make it deterministic.
 */
const settle = async (turns = 4): Promise<void> => {
  for (let i = 0; i < turns; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const startReading = (transport: Transport): { chunks: Uint8Array[]; done: Promise<void> } => {
  const chunks: Uint8Array[] = [];
  const done = (async () => {
    for await (const chunk of transport.read()) chunks.push(chunk);
  })();
  return { chunks, done };
};

// eieiai §3.1 version-line bytes (protocol/fixture-seeds.md), split at an
// arbitrary offset the way a serial driver would split them; the adapter
// passes chunks through untouched and framing.ts reassembles above it.
const VERSION_PART_A = 'EBBv13_and_above Protocol emulated by eieiai ';
const VERSION_PART_B = 'V0.1\r\n';

describe('WebSerialTransport — thin adapter over an injected Web Serial API', () => {
  it('open({baud}) requests the port, opens it at the baud rate, wires the read loop and one disconnect listener', async () => {
    const fake = new FakeSerial();
    // Bound to the Transport contract: the adapter must satisfy it.
    const transport: Transport = new WebSerialTransport({ serial: fake });

    await transport.open({ baud: 115200 });

    expect(fake.requestPortCalls).toBe(1);
    expect(fake.port.openCalls).toBe(1);
    expect(fake.port.lastBaudRate).toBe(115200);
    expect(fake.port.disconnectListenerCount).toBe(1);

    // The read loop is already live: chunks that arrive before the first
    // read() iteration are buffered by the transport and arrive in order.
    fake.port.enqueue(enc(VERSION_PART_A));
    fake.port.enqueue(enc(VERSION_PART_B));
    const { chunks, done } = startReading(transport);
    await settle();
    expect(chunks.map(dec)).toEqual([VERSION_PART_A, VERSION_PART_B]);

    await transport.close();
    await done;
    expect(fake.port.closeCalls).toBe(1);
  });

  it('resolves open() with zero simulated time — no DTR/bootloader wait (§2.5 is detection’s, issue 017)', async () => {
    vi.useFakeTimers();
    try {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      const opening = transport.open({ baud: 9600 });

      // Flush microtasks ONLY: no timer may have to fire for open() to end.
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 8; i++) await Promise.resolve();
      // Hangs → test timeout (red) if the transport waits out the §2.5 window.
      await opening;
      expect(vi.getTimerCount()).toBe(0);

      await transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects open() with a readable "WebSerial not available" error when the API is missing entirely', async () => {
    // `serial: undefined` also pins the constructor TYPE to accept a possibly
    // absent API — production passes `navigator.serial` (optional in lib.dom).
    const transport = new WebSerialTransport({ serial: undefined });
    let err: unknown;
    try {
      await transport.open({ baud: 9600 });
    } catch (e) {
      err = e;
    }
    // A bare `serial.requestPort` dereference would surface as a TypeError
    // here — the UI later matches this message instead.
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(TypeError);
    expect(String(err)).toMatch(/webserial/i);
    expect(String(err)).toMatch(/not available/i);

    // Absent property behaves identically.
    const absent = new WebSerialTransport({} as { serial: FakeSerial });
    await expect(absent.open({ baud: 9600 })).rejects.toThrow(/not available/i);
  });

  it('rejects open() when the user cancels the port picker — and a retry succeeds', async () => {
    const fake = new FakeSerial();
    fake.rejectNextRequestPort = new Error('NotFoundError: The user did not select a port.');
    const transport = new WebSerialTransport({ serial: fake });

    await expect(transport.open({ baud: 9600 })).rejects.toThrow();
    expect(fake.requestPortCalls).toBe(1);
    expect(fake.port.openCalls).toBe(0);

    // Cancel-then-connect is normal UX: the second attempt gets the port.
    await transport.open({ baud: 9600 });
    expect(fake.requestPortCalls).toBe(2);
    expect(fake.port.openCalls).toBe(1);
    await transport.close();
    expect(fake.port.closeCalls).toBe(1);
  });

  it('rejects open() when the port fails to open; the transport stays closed', async () => {
    const fake = new FakeSerial();
    fake.port.openError = new Error('NetworkError: The port is in use by another tab.');
    const transport = new WebSerialTransport({ serial: fake });

    await expect(transport.open({ baud: 9600 })).rejects.toThrow();

    // Not open: writes reject…
    await expect(transport.write(enc('v\r'))).rejects.toThrow();

    // …and no listener from the failed open may dangle: a later disconnect
    // event on this port must not fire the callback.
    let disconnects = 0;
    transport.onDisconnect(() => {
      disconnects += 1;
    });
    fake.port.simulateDisconnect();
    await settle();
    expect(disconnects).toBe(0);
  });

  it('rejects a double open without re-requesting or re-opening the port', async () => {
    const fake = new FakeSerial();
    const transport = new WebSerialTransport({ serial: fake });
    await transport.open({ baud: 9600 });

    await expect(transport.open({ baud: 9600 })).rejects.toThrow();
    expect(fake.requestPortCalls).toBe(1);
    expect(fake.port.openCalls).toBe(1);

    await transport.close();
  });

  it('forwards VID/PID filters to requestPort; unconfigured means unconstrained (show-all escape hatch)', async () => {
    const fake = new FakeSerial();
    const filters = [{ usbVendorId: 0x2341, usbProductId: 0x0043 }]; // Uno-style VID/PID
    const transport = new WebSerialTransport({ serial: fake, filters });
    await transport.open({ baud: 9600 });
    expect(fake.lastRequestOptions).toEqual({ filters });
    await transport.close();

    const unfilteredFake = new FakeSerial();
    const unfiltered = new WebSerialTransport({ serial: unfilteredFake });
    await unfiltered.open({ baud: 9600 });
    // No filters constraint on the request (requestPort() / requestPort({})
    // are both fine — an empty filters array is a TypeError in the browser).
    expect(unfilteredFake.lastRequestOptions?.filters).toBeUndefined();
    await unfiltered.close();
  });

  describe('write()', () => {
    it('forwards bytes to the port writer in order', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      await transport.open({ baud: 9600 });

      await transport.write(enc('v\r'));
      await transport.write(enc('SP,2\r'));
      expect(fake.port.written.map(dec)).toEqual(['v\r', 'SP,2\r']);

      await transport.close();
    });

    it('rejects before open, after close, and after disconnect', async () => {
      const before = new WebSerialTransport({ serial: new FakeSerial() });
      await expect(before.write(enc('v\r'))).rejects.toThrow();

      const closing = new WebSerialTransport({ serial: new FakeSerial() });
      await closing.open({ baud: 9600 });
      await closing.close();
      await expect(closing.write(enc('v\r'))).rejects.toThrow();

      const fake = new FakeSerial();
      const unplugged = new WebSerialTransport({ serial: fake });
      await unplugged.open({ baud: 9600 });
      fake.port.simulateDisconnect();
      await settle();
      await expect(unplugged.write(enc('v\r'))).rejects.toThrow();
      await unplugged.close();
    });

    it('rejects on writer errors and does not leave the port locked', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      await transport.open({ baud: 9600 });
      fake.port.writeError = new Error('simulated OS write failure');

      await expect(transport.write(enc('v\r'))).rejects.toThrow();

      // Lock hygiene: a resolving close() proves the failed write released
      // the writer (fake port.close() rejects while a stream is locked).
      await transport.close();
      expect(fake.port.closeCalls).toBe(1);
    });
  });

  describe('read()', () => {
    it('yields chunks in arrival order, respecting chunk boundaries', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      await transport.open({ baud: 9600 });

      fake.port.enqueue(enc(VERSION_PART_A));
      fake.port.enqueue(enc(VERSION_PART_B));
      fake.port.enqueue(enc('OK\r\n'));

      const { chunks, done } = startReading(transport);
      await settle();
      await transport.close();
      await done;

      expect(chunks.map(dec)).toEqual([VERSION_PART_A, VERSION_PART_B, 'OK\r\n']);
    });

    it('ends a read() started after close with no chunks', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      await transport.open({ baud: 9600 });
      await transport.close();

      const seen: string[] = [];
      for await (const chunk of transport.read()) seen.push(dec(chunk));
      expect(seen).toEqual([]);
    });

    it('ends a read() started after disconnect with no chunks', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      await transport.open({ baud: 9600 });
      fake.port.simulateDisconnect();
      await settle();

      const seen: string[] = [];
      for await (const chunk of transport.read()) seen.push(dec(chunk));
      expect(seen).toEqual([]);
    });
  });

  describe('device removal — the port disconnect event (close ≠ disconnect)', () => {
    it('fires onDisconnect exactly once, delivers buffered chunks, ends read() cleanly; writes then reject and close still resolves', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      let disconnects = 0;
      transport.onDisconnect(() => {
        disconnects += 1;
      });
      await transport.open({ baud: 9600 });

      const { chunks, done } = startReading(transport);
      fake.port.enqueue(enc('OK\r\n'));
      await settle();
      expect(disconnects).toBe(0); // sanity: bytes flowing ≠ device removed

      fake.port.simulateDisconnect();
      await settle();
      expect(disconnects).toBe(1); // exactly once — the event, not per chunk

      await done; // read() iteration ends cleanly, after the buffered chunk
      expect(chunks.map(dec)).toEqual(['OK\r\n']);

      await expect(transport.write(enc('v\r'))).rejects.toThrow(); // the port is gone
      await transport.close(); // the UI cleanup path still resolves
    });
  });

  describe('close()', () => {
    it('is idempotent, releases the port exactly once, never fires onDisconnect, and drains buffered chunks first', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      let disconnects = 0;
      transport.onDisconnect(() => {
        disconnects += 1;
      });
      await transport.open({ baud: 9600 });

      const { chunks, done } = startReading(transport);
      fake.port.enqueue(enc('unknown CMD\r\nOK\r\n')); // legacy §3.3/N10 bytes
      await settle();

      await transport.close();
      await transport.close(); // idempotent
      await done;

      expect(chunks.map(dec)).toEqual(['unknown CMD\r\nOK\r\n']); // drained first
      expect(fake.port.closeCalls).toBe(1); // released exactly once
      expect(disconnects).toBe(0); // an explicit close is not a device removal
    });

    it('is a no-op on a never-opened transport', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      await transport.close(); // resolves without ever requesting a port
      await transport.close();
      expect(fake.requestPortCalls).toBe(0);
      expect(fake.port.closeCalls).toBe(0);
    });
  });

  describe('cleanup — no read-loop work remains', () => {
    it('after close: the read loop is canceled exactly once, streams are unlocked, and a stale disconnect event fires nothing', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      let disconnects = 0;
      transport.onDisconnect(() => {
        disconnects += 1;
      });
      await transport.open({ baud: 9600 });
      const { done } = startReading(transport);
      await settle();

      await transport.close();
      await done;

      // The loop's stream consumption ended: exactly one cancel reached the
      // readable's underlying source, and no stream stayed locked.
      expect(fake.port.readableCancelReasons.length).toBe(1);
      expect(fake.port.readable.locked).toBe(false);
      expect(fake.port.writable.locked).toBe(false);

      // A disconnect event on the already-closed port must not reach the UI
      // as a "device removed" signal (listener removed or guarded — either).
      fake.port.simulateDisconnect();
      await settle();
      expect(disconnects).toBe(0);
    });

    it('after disconnect: the ended session leaves nothing running — one callback only, a fresh read() ends immediately, close() resolves', async () => {
      const fake = new FakeSerial();
      const transport = new WebSerialTransport({ serial: fake });
      let disconnects = 0;
      transport.onDisconnect(() => {
        disconnects += 1;
      });
      await transport.open({ baud: 9600 });
      const { done } = startReading(transport);

      fake.port.simulateDisconnect();
      await done; // the iteration ended with the stream — no busy-wait survives it

      // One unplug stays one callback, even if the port somehow re-fires.
      fake.port.simulateDisconnect();
      await settle();
      expect(disconnects).toBe(1);

      // A fresh iteration on the dead session ends immediately.
      const seen: string[] = [];
      for await (const chunk of transport.read()) seen.push(dec(chunk));
      expect(seen).toEqual([]);

      await transport.close(); // the UI cleanup path still resolves
    });
  });
});
