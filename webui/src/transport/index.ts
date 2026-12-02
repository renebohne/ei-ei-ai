/**
 * Serial transports (issues 015+).
 *
 * All serial I/O goes through this module — nothing else may touch
 * `navigator.serial`. Implementations: MockTransport (CI + simulator
 * development); WebSerialTransport (Chrome/Edge desktop, issue 016 — the
 * injected `navigator.serial` API is passed to it at the call site in
 * `src/ui`); planned: WebSocketTransport (ESP32, M6). Line framing for
 * every wire profile (LineSplitter + ResponseFramer) lives here too.
 */

export type { Transport, OpenOptions } from './types.js';
export { LineSplitter, ResponseFramer } from './framing.js';
export type {
  DeviceResponse,
  FramingProfile,
  LineSplitterOptions,
  ResponseFramerOptions,
} from './framing.js';
export { MockTransport } from './mock.js';
export type { ScriptStep } from './mock.js';
export { WebSerialTransport } from './webserial.js';
export type {
  SerialLike,
  SerialPortLike,
  SerialPortFilter,
  SerialPortRequestOptions,
  WebSerialTransportOptions,
} from './webserial.js';
