/**
 * EBB wire client (issues 016+): command framing, response parsing, and
 * profile-specific flow control (FIFO credits vs one-move-at-a-time).
 * Pure state machines — DOM-free, unit-tested against MockTransport.
 */

export { EBB_CLIENT_TIMING, EbbClient, EbbCommandError } from './client.js';
export type {
  ClientState,
  EbbAction,
  EbbCommandErrorKind,
  EbbClientOptions,
  PenState,
  RunCallbacks,
  RunResult,
  SendOptions,
} from './client.js';
