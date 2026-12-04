/**
 * WebSerialTransport — the thin Web Serial adapter (issue 016; PP§6.1, D15).
 *
 * The browser API cannot be unit-tested, so everything testable lives above
 * this layer and runs against MockTransport in CI. This module only bridges
 * the `Transport` contract onto the four Web Serial surfaces the product
 * uses: `requestPort` with VID/PID filters, `port.open({ baudRate })`, the
 * `port.readable` / `port.writable` streams, and the port's `disconnect`
 * event.
 *
 * The API is constructor-injected — this file never touches
 * `navigator.serial` (AGENTS.md); production passes it at the call site in
 * `src/ui` (later issue). `SerialLike` / `SerialPortLike` below are minimal
 * structural types: no `@types/web-serial`, and FakeSerial
 * (`./fake-serial.ts`) satisfies them with no casts.
 *
 * Structure — mock.ts patterns kept deliberately, so both transports behave
 * identically above the wire:
 * - Eager read loop: open() starts a loop that pulls chunks off the
 *   readable into an internal queue the moment they arrive, so a read()
 *   consumer that starts late still sees every chunk in arrival order.
 * - Internal queue + one wakeup slot: read() drains the queue, then parks
 *   until the next chunk or session end. Single consumer (types.ts).
 * - Per-write writer with `releaseLock()` in `finally`: a failed write must
 *   not leave the port locked — real Web Serial, like the fake, rejects
 *   `port.close()` while a stream is locked.
 * - ONE disconnect listener per session, guarded: the listener reacts only
 *   while its port is the session's current port and the session is open;
 *   close() removes it as well, so a stale event on the closed port can
 *   never reach the UI as a "device removed" signal.
 *
 * Timing (protocol/ebb-commands.md §2.5): open() resolves the moment the
 * port is open and the loop is live. It does NOT wait out the Uno's
 * DTR-auto-reset bootloader silence — that ~1.5–2 s window and the
 * re-probing belong to detection (issue 017), which owns the post-open
 * timeline. The transport just opens and streams.
 *
 * close ≠ disconnect (types.ts): close() never fires onDisconnect. It ends
 * the loop's stream consumption with exactly one cancel, waits for the
 * loop to release the readable, then releases the port — and a read()
 * iteration drains the chunks the transport had already buffered before
 * it ends. On disconnect the event is the source of truth; the OS stream
 * simply ends with the device. Bytes still inside the serial stream at
 * close time belong to the OS and die with `port.close()`, as in the real
 * API.
 *
 * State machine: idle → opening → open → {closed | disconnected}, where
 * idle covers never-opened and failed-open (a picker cancel or a failed
 * `port.open()` returns there, so retrying is a clean second attempt).
 * open() from closed/disconnected starts a fresh session — the reconnect
 * path. close() during a pending open() is a caller bug: the open's
 * outcome wins (the UI serializes the two).
 */

import type { OpenOptions, Transport } from './types.js';

/** VID/PID picker filter — structural mirror of the spec's SerialPortFilter. */
export interface SerialPortFilter {
  usbVendorId: number;
  usbProductId?: number;
}

/** Structural mirror of the spec's SerialPortRequestOptions (filters only). */
export interface SerialPortRequestOptions {
  filters?: readonly SerialPortFilter[];
}

/**
 * The `navigator.serial` surface the adapter uses. Structural on purpose:
 * the browser's own type declarations are not a dependency, and FakeSerial
 * satisfies this with no casts.
 */
export interface SerialLike {
  requestPort(options?: SerialPortRequestOptions): Promise<SerialPortLike>;
}

/**
 * The port surface the adapter uses: open/close, the two byte streams, and
 * the `disconnect` event. `forget()` is out of scope for issue 016.
 */
export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  setSignals?: (signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
  }) => Promise<void>;
  addEventListener(type: 'disconnect', listener: () => void): void;
  removeEventListener(type: 'disconnect', listener: () => void): void;
}

/** Constructor options. Both members are optional on purpose (see members). */
export interface WebSerialTransportOptions {
  /**
   * The Web Serial API — production passes `navigator.serial`, which
   * lib.dom types as optional. Absent (or undefined) is legal here and is
   * rejected at open() time with a readable error instead, so the UI can
   * turn exactly that message into a friendly "WebSerial not available"
   * notice.
   */
  serial?: SerialLike;

  /**
   * VID/PID filters forwarded to `requestPort`, constraining the browser's
   * port picker (the UI cannot filter for itself — it may not touch
   * `navigator.serial`). Unconfigured means unconstrained: the
   * "show all ports" escape hatch, spelled as a NO filters argument — a
   * real empty-array filters argument is a browser TypeError, so absence
   * is the only unconstrained spelling.
   */
  filters?: readonly SerialPortFilter[];
}

/** Session lifecycle; see the module doc for the transitions. */
type SessionState = 'idle' | 'opening' | 'open' | 'disconnected' | 'closed';

export class WebSerialTransport implements Transport {
  private readonly serial: SerialLike | undefined;
  private readonly filters: readonly SerialPortFilter[] | undefined;

  private state: SessionState = 'idle';
  private port: SerialPortLike | null = null;
  /** The listener this session registered on `port` (removed at close). */
  private disconnectListener: (() => void) | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  /** The read loop's completion promise — never rejects. */
  private readLoop: Promise<void> | null = null;
  private disconnectCb: (() => void) | null = null;

  /** Chunks already read off the OS stream, waiting for read() consumers. */
  private readonly queue: Uint8Array[] = [];
  /** True once this session's byte stream is over (close or disconnect). */
  private ended = false;
  /** Wakeup for the parked read() consumer (single consumer, types.ts). */
  private wakeup: (() => void) | null = null;

  constructor(options: WebSerialTransportOptions = {}) {
    this.serial = options.serial;
    this.filters = options.filters;
  }

  async open(options: OpenOptions): Promise<void> {
    if (this.state === 'opening' || this.state === 'open') {
      throw new Error('WebSerialTransport: open() while already open');
    }
    this.state = 'opening';

    try {
      const serial = this.serial;
      if (serial === undefined) {
        // A bare serial.requestPort dereference would surface as a
        // TypeError; the UI matches this message for its friendly notice.
        throw new Error(
          'WebSerialTransport: Web Serial API not available in this browser',
        );
      }

      // A (re)open starts a fresh byte stream. No read() consumer survives
      // the previous session (close/disconnect ended every iteration), and
      // its leftovers must not bleed into the new one.
      this.detachStaleSession();
      this.queue.length = 0;
      this.ended = false;

      // Filters configured → constrain the picker; absent → no argument at
      // all (the unconstrained escape hatch, see the options doc).
      const port =
        this.filters === undefined
          ? await serial.requestPort()
          : await serial.requestPort({ filters: this.filters });

      // §2.5: open and stream, no DTR/bootloader wait — detection
      // (issue 017) owns the post-open timeline.
      await port.open({ baudRate: options.baud });
      // Assert DTR+RTS together: keeps ESP32 auto-reset circuits (DTR==RTS) out of reset/bootloader
      // while enabling native USB CDC ports (e.g. RP2040 TinyUSB) that require DTR=true.
      await port.setSignals?.({ dataTerminalReady: true, requestToSend: true }).catch(() => {});

      const reader = port.readable.getReader();
      const listener = (): void => {
        // Stale-event guards: react only while this event's port is the
        // current session's port and the session is open. A late event on
        // a closed, replaced, or already-dead port must never reach the UI.
        if (port !== this.port || this.state !== 'open') return;
        this.state = 'disconnected';
        this.endConsumerStream(); // reads end here; the OS stream dies on its own
        this.disconnectCb?.();
      };
      port.addEventListener('disconnect', listener);

      this.port = port;
      this.disconnectListener = listener;
      this.reader = reader;
      this.state = 'open';
      // Eager loop: live before open() resolves, so chunks arriving before
      // the first read() iteration are buffered, in order. Fire-and-forget
      // on purpose — open() must not depend on the first read resolving.
      this.readLoop = this.runReadLoop(reader);
    } catch (e) {
      // Picker cancelled, or the port failed to open: no listener, no
      // reader, nothing dangles. Cancel-then-connect is normal UX — the
      // next open() is a clean second attempt.
      this.state = 'idle';
      throw e;
    }
  }

  async close(): Promise<void> {
    // No session to release: never-opened (idle), already closed
    // (idempotent), or racing an in-flight open (whose outcome wins — the
    // UI serializes the two).
    if (this.state !== 'open' && this.state !== 'disconnected') return;
    this.state = 'closed';

    // Consumers drain the queue they already own, then end (mock.ts's
    // close semantics; chunks still inside the OS stream die with
    // port.close(), as in the real API).
    this.endConsumerStream();

    const port = this.port;
    const listener = this.disconnectListener;
    const reader = this.reader;
    const loop = this.readLoop;
    this.port = null;
    this.disconnectListener = null;
    this.reader = null;
    this.readLoop = null;

    // Primary stale-event defense (the listener's port/state guards back
    // it up): no disconnect event on the closed port can reach the UI.
    if (port !== null && listener !== null) {
      port.removeEventListener('disconnect', listener);
    }

    // End the loop's stream consumption: exactly one cancel reaches the
    // readable's underlying source. An already-exited loop (disconnect
    // ended its stream) has released the reader and nulled this field —
    // canceling a released reader would throw, and there is nothing left
    // to cancel.
    if (reader !== null) {
      try {
        await reader.cancel('WebSerialTransport: session closed by the host');
      } catch {
        // The device may vanish mid-close (real Chrome errors the stream
        // instead); the cleanup path must still resolve.
      }
    }

    // Wait for the loop to release the readable before releasing the port:
    // real Web Serial, like the fake, rejects port.close() while locked.
    if (loop !== null) {
      await loop; // never rejects (runReadLoop owns every failure mode)
    }

    if (port !== null) {
      try {
        await port.close();
      } catch {
        // After a disconnect the port is gone — close() must still
        // resolve. In the healthy path the fake's closeCalls counter is
        // the observable proof that both streams were released first.
      }
    }
  }

  onDisconnect(cb: () => void): void {
    this.disconnectCb = cb; // one slot: a later registration replaces the earlier one
  }

  read(): AsyncIterable<Uint8Array> {
    return this.readChunks();
  }

  /** Pulse DTR/RTS hardware lines (used by the AVR bootloader flasher). */
  async setSignals(signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
  }): Promise<void> {
    const port = this.port;
    if (port && typeof port.setSignals === 'function') {
      await port.setSignals(signals);
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.state === 'idle' || this.state === 'opening') {
      throw new Error('WebSerialTransport: write() before open()');
    }
    if (this.state === 'disconnected') {
      throw new Error('WebSerialTransport: write() after disconnect');
    }
    if (this.state === 'closed') {
      throw new Error('WebSerialTransport: write() after close()');
    }
    const port = this.port;
    if (port === null) {
      // Unreachable while the state machine holds ('open' implies a port);
      // kept explicit so strict null checks never need a cast.
      throw new Error('WebSerialTransport: write() while open but portless');
    }
    const writer = port.writable.getWriter();
    try {
      await writer.write(data);
    } finally {
      // Always release: a failed write must not leave the port locked
      // (real Web Serial, like the fake, rejects port.close() while a
      // stream is locked — the tests observe exactly that).
      writer.releaseLock();
    }
  }

  private detachStaleSession(): void {
    // Only reachable when the previous session ended by DISCONNECT without
    // a close() (the reconnect path): its listener is inert (guards) but
    // still registered on the dead port — remove it before dropping the
    // reference.
    const port = this.port;
    const listener = this.disconnectListener;
    if (port !== null && listener !== null) {
      port.removeEventListener('disconnect', listener);
    }
    this.port = null;
    this.disconnectListener = null;
    this.reader = null;
    this.readLoop = null;
  }

  /**
   * The eager read loop. Pulls chunks off the readable into the internal
   * queue the moment they arrive. Exits when the stream ends — close()
   * cancels it, a disconnect closes it — and never rejects: a rejected
   * loop promise would leak as an unhandled rejection.
   */
  private async runReadLoop(
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<void> {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || value === undefined) break;
        this.deliver(value);
      }
    } catch {
      // The stream errored without a disconnect event (real Chrome can
      // error the stream instead of ending it on removal). The EVENT is
      // the removal signal, never the stream: end the session's reads
      // without inventing a disconnect.
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The stream's own death may have released the reader already.
      }
      if (this.reader === reader) this.reader = null;
      // A bare stream end must not hang read(). Idempotent — a close or
      // the disconnect handler may have ended the consumer already.
      this.endConsumerStream();
    }
  }

  private deliver(chunk: Uint8Array): void {
    if (this.ended) return; // the session is over: late bytes die with it
    this.queue.push(chunk);
    this.wakeConsumer();
  }

  /** End the session's byte stream: consumers drain the queue, then stop. */
  private endConsumerStream(): void {
    this.ended = true;
    this.wakeConsumer();
  }

  private wakeConsumer(): void {
    const wake = this.wakeup;
    this.wakeup = null;
    wake?.();
  }

  private async *readChunks(): AsyncGenerator<Uint8Array, void, void> {
    for (;;) {
      while (this.queue.length > 0) yield this.queue.shift()!;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wakeup = resolve;
      });
    }
  }
}

/** Opens a WebSerialTransport at the requested bootloader baud rate for flashing. */
export async function openFlashTransport(baudRate = 115200): Promise<WebSerialTransport> {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { serial?: SerialLike }) : undefined;
  const transport = new WebSerialTransport({ serial: nav?.serial });
  await transport.open({ baud: baudRate });
  return transport;
}
