/**
 * ProfileStore — the injectable persistence port — issue 017.
 *
 * **What is stored:** `{ profileId, baud }` — the dialect plus the baud the
 * working session actually used. That is everything a fast reconnect needs
 * (profile id → DeviceProfile lookup; baud → reopen without probing). The
 * identity line and the fallback flag are deliberately NOT part of
 * `StoredProfile`: they describe one boot's chatter, not the port's
 * dialect, and a fallback detection must not be enshrined as a port's
 * truth — the reconnect path re-detects when it can.
 *
 * **Where the port lives:** here, in the domain (`src/profiles`). Detection
 * and the profile layer consume it; the IndexedDB WRAPPER lands in
 * `src/persist` with issue 018 (AGENTS.md names the wrapper, not the
 * port). Dependency direction: persist → profiles, never the reverse.
 * Unit tests run against an in-memory fake (profile-store.test.ts's
 * `MemoryProfileStore`) — no fake-indexeddb dependency.
 *
 * **The key:** VID/PID/serial. `serialNumber` is optional — the browser's
 * port-info surface may not expose it. Key identity is a port contract,
 * not an implementation detail: `portKeyEquals` is production code because
 * the IndexedDB wrapper (018) and the reconnect wiring (022) must agree
 * with the fakes on when two keys address the same record. Absent and
 * explicitly `undefined` serials are the same key; differing serials are
 * different keys.
 *
 * Who calls `save`, and when, is deliberately NOT pinned here: the caller
 * needs the port's VID/PID from the Web Serial port object, which the
 * `Transport` contract does not expose — that wiring belongs to the real
 * console (022). Issue 017 delivers the port; the round-trip in
 * profile-store.test.ts is its acceptance test.
 */

import type { ProfileId } from './profiles.js';

/**
 * Which physical port a stored profile belongs to. Field names mirror the
 * browser's `SerialPortInfo` (usbVendorId/usbProductId/serialNumber) so
 * 022 can build a key from `port.getInfo()` without renaming anything.
 */
export interface PortKey {
  usbVendorId: number;
  usbProductId: number;
  /** The port's serial number, when the browser exposes it. */
  serialNumber?: string;
}

/** Everything a fast reconnect needs for one port. */
export interface StoredProfile {
  /** The detected (or assumed) dialect — a `PROFILES` key. */
  profileId: ProfileId;
  /** The baud the working session actually used. */
  baud: number;
}

/**
 * Injectable per-port profile persistence. `load` resolves `null` for a
 * key that was never saved — absence is null, not a throw.
 */
export interface ProfileStore {
  /** Create or replace (last save wins) the record for `key`. */
  save(key: PortKey, profile: StoredProfile): Promise<void>;
  /** The stored profile for `key`, or null when there is none. */
  load(key: PortKey): Promise<StoredProfile | null>;
}

/**
 * Do two keys address the same record? Absent ≡ explicitly `undefined`
 * for `serialNumber`; a differing vid, pid, or serial is a different key.
 */
export function portKeyEquals(a: PortKey, b: PortKey): boolean {
  return (
    a.usbVendorId === b.usbVendorId &&
    a.usbProductId === b.usbProductId &&
    a.serialNumber === b.serialNumber
  );
}
