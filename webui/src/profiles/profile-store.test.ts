/**
 * ProfileStore — the injectable persistence port — issue 017, RED phase
 * (test engineer).
 *
 * `./profile-store.js` does not exist yet: every test below is red
 * (module missing) until the green phase implements the port.
 *
 * ## What is pinned and why
 *
 * - **The port lives in the domain** (`src/profiles`): detection and the
 *   profile layer consume it; the IndexedDB implementation lands in
 *   `src/persist` with issue 018 (AGENTS.md: "structured persistence goes
 *   through IndexedDB wrappers in `src/persist`" — the WRAPPER, not the
 *   port). Dependency direction: persist → profiles, never the reverse.
 * - **NO fake-indexeddb dependency** (issue text): unit tests run against
 *   `MemoryProfileStore` below — a test-side fake implementing the port.
 *   The real store is exercised in 018 against the real IndexedDB.
 * - **What is stored:** `{ profileId, baud }` — the dialect plus the baud
 *   the working session actually used. That is everything a fast reconnect
 *   needs (profile id → DeviceProfile lookup; baud → reopen without
 *   probing). The identity line and fallback flag are deliberately NOT
 *   persisted: they describe one boot's chatter, not the port's dialect,
 *   and a fallback detection should not be enshrined as a port's truth —
 *   the reconnect path re-detects when it can.
 * - **The key:** VID/PID/serial (issue text: "persisted per
 *   VID/PID/serial"). `serialNumber` is optional — the browser's port info
 *   surface may not expose it.
 * - **Key identity is a port contract, not an implementation detail** —
 *   `portKeyEquals` is production code because the IndexedDB wrapper
 *   (018) and the reconnect wiring (022) must agree with this fake on
 *   when two keys address the same record. Absent and explicitly
 *   `undefined` serials are the same key; differing serials are different
 *   keys.
 *
 * The store/save wiring itself (WHO calls save, and WHEN) is not pinned
 * here: the caller needs the port's VID/PID from the Web Serial port
 * object, which the `Transport` contract deliberately does not expose —
 * that wiring belongs to the real console (022). Issue 017 delivers the
 * port; the round-trip below is its acceptance test.
 */

import { describe, it, expect } from 'vitest';
import { portKeyEquals } from './profile-store.js';
import type { ProfileStore, PortKey, StoredProfile } from './profile-store.js';

// Realistic flavor: 0x2341 is the Arduino SA VID, 0x0403 FTDI's.
const UNO_KEY: PortKey = { usbVendorId: 0x2341, usbProductId: 0x0043 };

/** The test-side in-memory fake — NO IndexedDB, no fake-indexeddb. */
class MemoryProfileStore implements ProfileStore {
  private readonly entries: Array<{ key: PortKey; profile: StoredProfile }> = [];

  async save(key: PortKey, profile: StoredProfile): Promise<void> {
    const existing = this.entries.find((entry) => portKeyEquals(entry.key, key));
    if (existing === undefined) {
      this.entries.push({ key: { ...key }, profile: { ...profile } });
    } else {
      existing.profile = { ...profile };
    }
  }

  async load(key: PortKey): Promise<StoredProfile | null> {
    const found = this.entries.find((entry) => portKeyEquals(entry.key, key));
    return found === undefined ? null : { ...found.profile };
  }
}

describe('portKeyEquals — when two port keys address the same record', () => {
  it('equal fields are the same key — including absent ≡ explicitly undefined serial', () => {
    expect(portKeyEquals(UNO_KEY, { usbVendorId: 0x2341, usbProductId: 0x0043 })).toBe(true);
    expect(
      portKeyEquals(UNO_KEY, { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: undefined }),
    ).toBe(true);
    expect(
      portKeyEquals(
        { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: 'A1' },
        { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: 'A1' },
      ),
    ).toBe(true);
  });

  it('a differing vid, pid, or serial is a different key', () => {
    expect(portKeyEquals(UNO_KEY, { usbVendorId: 0x0403, usbProductId: 0x0043 })).toBe(false);
    expect(portKeyEquals(UNO_KEY, { usbVendorId: 0x2341, usbProductId: 0x6001 })).toBe(false);
    expect(portKeyEquals(UNO_KEY, { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: 'A1' })).toBe(false);
    expect(
      portKeyEquals(
        { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: 'A1' },
        { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: 'B2' },
      ),
    ).toBe(false);
  });
});

describe('ProfileStore round-trip — a detected profile survives store/load', () => {
  it('saves and loads a detected profile by port key', async () => {
    const store = new MemoryProfileStore();
    await store.save(UNO_KEY, { profileId: 'eggduino-legacy', baud: 9600 });
    await expect(store.load(UNO_KEY)).resolves.toEqual({ profileId: 'eggduino-legacy', baud: 9600 });
  });

  it('resolves null for a key that was never saved — absence is null, not a throw', async () => {
    const store = new MemoryProfileStore();
    await expect(store.load(UNO_KEY)).resolves.toBeNull();
  });

  it('addresses records by key EQUALITY, not object identity', async () => {
    const store = new MemoryProfileStore();
    await store.save(UNO_KEY, { profileId: 'eggduino-legacy', baud: 9600 });
    // A fresh, structurally equal key object addresses the same record.
    await store.save({ usbVendorId: 0x2341, usbProductId: 0x0043 }, { profileId: 'eieiai', baud: 115200 });
    await expect(store.load({ usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: undefined })).resolves.toEqual(
      { profileId: 'eieiai', baud: 115200 },
    );
  });

  it('the last save for a key wins — a re-detection updates the record', async () => {
    const store = new MemoryProfileStore();
    await store.save(UNO_KEY, { profileId: 'eggduino-legacy', baud: 9600 });
    await store.save(UNO_KEY, { profileId: 'eieiai', baud: 115200 }); // e.g. the board was reflashed
    await expect(store.load(UNO_KEY)).resolves.toEqual({ profileId: 'eieiai', baud: 115200 });
  });

  it('distinct keys stay isolated — including the serialNumber distinction', async () => {
    const store = new MemoryProfileStore();
    const withSerial: PortKey = { usbVendorId: 0x2341, usbProductId: 0x0043, serialNumber: 'A1' };
    await store.save(UNO_KEY, { profileId: 'eggduino-legacy', baud: 9600 });
    await store.save(withSerial, { profileId: 'eieiai', baud: 9600 });
    await expect(store.load(UNO_KEY)).resolves.toEqual({ profileId: 'eggduino-legacy', baud: 9600 });
    await expect(store.load(withSerial)).resolves.toEqual({ profileId: 'eieiai', baud: 9600 });
  });
});
