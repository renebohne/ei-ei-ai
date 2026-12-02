/**
 * Transport contract — issue 015 (PROJECT_PLAN.md §6.1).
 *
 * Everything above the transport layer (detection, EBB client, job engine)
 * is written against this interface so it can be driven by MockTransport in
 * CI and by real transports in the field. All serial I/O lives behind it —
 * nothing outside `src/transport` may touch `navigator.serial` (AGENTS.md).
 */

/** Options for opening a port. The device profile decides the values (PP§6.2). */
export interface OpenOptions {
  /**
   * Baud rate — required on purpose (D11): the 9600 default and the 115200
   * auto-detect candidate belong to the device profile, so a transport
   * always takes an explicit rate and never guesses.
   */
  baud: number;
}

/**
 * A byte-stream connection to a plotter.
 *
 * `read()` is single-consumer (a serial port has one reader) and is expected
 * to be iterated for the whole session; iteration ends — cleanly, after
 * draining already-buffered chunks — when the port is closed or the device
 * goes away.
 */
export interface Transport {
  /** Configure and open the port. Rejects when already open or unavailable. */
  open(options: OpenOptions): Promise<void>;

  /**
   * Close the port. Idempotent. An explicit close is NOT a device removal:
   * it never fires the onDisconnect callback.
   */
  close(): Promise<void>;

  /** Send bytes to the device. Rejects when the port is not open/writable. */
  write(data: Uint8Array): Promise<void>;

  /** Incoming byte chunks, in arrival order. */
  read(): AsyncIterable<Uint8Array>;

  /**
   * Device-removal callback (cable pulled, USB gone). One slot: a later
   * registration replaces the earlier one.
   */
  onDisconnect(cb: () => void): void;
}
