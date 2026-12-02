/**
 * FakeSerial — a faked Web Serial API for the WebSerialTransport tests
 * (issue 016, test engineer).
 *
 * The real browser API cannot be unit-tested, so this file mirrors the exact
 * surface the adapter is allowed to use — `requestPort(options)` with VID/PID
 * filters, `port.open({ baudRate })`, the `port.readable` / `port.writable`
 * streams, and the port's `disconnect` event via `addEventListener` —
 * structurally: a green `webserial.ts` declaring its own minimal `SerialLike`
 * is satisfied by this fake with no casts, and no `@types/web-serial`
 * dependency is needed anywhere. Node's real ReadableStream/WritableStream
 * (globals since Node 18) power the streams, so chunking, lock and error
 * semantics behave like the browser's — no polyfills, no DOM.
 *
 * Fidelity decisions, each mirroring real Web Serial behavior:
 * - `port.close()` REJECTS while `readable`/`writable` is locked: Chromium
 *   rejects close() until the host has released its reader/writer. A
 *   transport whose close() resolves has therefore provably released the
 *   port's streams — that is how the tests observe "releases the port".
 * - `simulateDisconnect()` fires the registered `disconnect` listeners once
 *   (one unplug, one event), then CLOSES the readable — the OS stream ends
 *   with the device, and bytes already enqueued still drain. Chromium may
 *   error the stream instead; the transport must treat the EVENT as the
 *   source of truth, never the stream's end.
 * - `requestPort()` hands out the port without opening it; the picker's
 *   "user cancelled" path is a rejected promise (Chrome: NotFoundError),
 *   scripted one-shot via `rejectNextRequestPort`.
 * - `readable`/`writable` exist from construction; the adapter may touch
 *   them only between open() and close() — that is its state machine's job,
 *   not the fake's.
 *
 * Self-check: `./fake-serial.test.ts` verifies this fake against bare Web
 * Streams, so a red `webserial.test.ts` means "adapter missing", never
 * "harness broken".
 */

/** Structural mirror of the spec's SerialPortFilter (usbProductId optional). */
export interface FakeSerialPortFilter {
  usbVendorId: number;
  usbProductId?: number;
}

/** Structural mirror of the spec's SerialPortRequestOptions. */
export interface FakeRequestPortOptions {
  filters?: FakeSerialPortFilter[];
}

export class FakeSerialPort {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;

  /** Bytes accepted by the writable sink, in write order. */
  readonly written: Uint8Array[] = [];
  /** Reasons the readable's underlying source was canceled (by the host). */
  readonly readableCancelReasons: string[] = [];

  /** open() attempts so far (failed attempts included). */
  openCalls = 0;
  /** Baud rate of the last open() attempt, failed or not. */
  lastBaudRate: number | null = null;
  /** Successful close() calls (port release is the host's job). */
  closeCalls = 0;
  disconnected = false;

  /** While set, the next open() rejects with this error. */
  openError: Error | null = null;
  /** While set, every writable sink write rejects with this error. */
  writeError: Error | null = null;

  private streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  private readonly disconnectListeners: (() => void)[] = [];

  constructor() {
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.streamController = controller;
      },
      cancel: (reason) => {
        this.readableCancelReasons.push(String(reason));
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        if (this.writeError !== null) throw this.writeError;
        this.written.push(chunk);
      },
    });
  }

  async open(options: { baudRate: number }): Promise<void> {
    this.openCalls += 1;
    this.lastBaudRate = options.baudRate;
    if (this.openError !== null) throw this.openError;
  }

  async close(): Promise<void> {
    if (this.readable.locked || this.writable.locked) {
      throw new Error(
        'FakeSerialPort: close() while a stream is still locked — real Web Serial rejects too: release the reader/writer first',
      );
    }
    this.closeCalls += 1;
  }

  addEventListener(type: 'disconnect', listener: () => void): void {
    if (type !== 'disconnect') {
      throw new Error(`FakeSerialPort: unsupported event type "${type}"`);
    }
    this.disconnectListeners.push(listener);
  }

  removeEventListener(type: 'disconnect', listener: () => void): void {
    if (type !== 'disconnect') return;
    const index = this.disconnectListeners.indexOf(listener);
    if (index >= 0) this.disconnectListeners.splice(index, 1);
  }

  /** Test handle: a device→host chunk enters the OS stream. */
  enqueue(chunk: Uint8Array): void {
    if (this.streamController === null) {
      throw new Error('FakeSerialPort: enqueue() before construction completed');
    }
    this.streamController.enqueue(chunk);
  }

  /** Test handle: the device was unplugged. One unplug, one event. */
  simulateDisconnect(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    for (const listener of [...this.disconnectListeners]) listener();
    try {
      this.streamController?.close();
    } catch {
      // Already closed or canceled by the host — nothing left to end.
    }
  }

  /** How many disconnect listeners the host currently has registered. */
  get disconnectListenerCount(): number {
    return this.disconnectListeners.length;
  }
}

export class FakeSerial {
  /** The one port this fake browser would offer. */
  readonly port: FakeSerialPort = new FakeSerialPort();

  requestPortCalls = 0;
  lastRequestOptions: FakeRequestPortOptions | undefined = undefined;
  /** One-shot: the next requestPort() rejects with this error, then clears. */
  rejectNextRequestPort: Error | null = null;

  async requestPort(options?: FakeRequestPortOptions): Promise<FakeSerialPort> {
    this.requestPortCalls += 1;
    this.lastRequestOptions = options;
    if (this.rejectNextRequestPort !== null) {
      const error = this.rejectNextRequestPort;
      this.rejectNextRequestPort = null;
      throw error;
    }
    return this.port;
  }
}
