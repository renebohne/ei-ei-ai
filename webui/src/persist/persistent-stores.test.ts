/**
 * createPersistentStores — the browser-persistence selection surface —
 * issue 048, RED phase (test engineer).
 *
 * `./persistent-stores.js` does not exist yet: every test below is red
 * (module missing) until the green phase implements it.
 *
 * ## What is pinned and why
 *
 * Both 022-era stores are in-memory today (main.ts passes
 * createMemoryObjectProfileStore(); the detected-device profile store
 * likewise has no real backing), so the owner's calibration dies on
 * reload — the known session-loss gap issue 048 closes. But IndexedDB
 * is not always THERE: old-Firefox and private-mode profiles have
 * `typeof indexedDB === 'undefined'`, and even where the global
 * exists an open can fail or throw (quota, corruption, version
 * poison). The UI must never die for that: selection falls back to
 * the in-memory references AND reports the fallback.
 *
 * This file pins the SELECTION + INIT logic — the pure, node-testable
 * heart of the issue — through the surface below. The IndexedDB
 * adapter itself is thin and browser-verified at the owner's next
 * session (the established NO-fake-indexeddb split: AGENTS.md, issue
 * 022 part D, issue 048's What). No test here opens a working
 * database; the two fakes at the bottom of this file exist only to
 * drive SELECTION and FAILURE.
 *
 * ## The pinned surface (the green phase implements `persistent-stores.ts`)
 *
 *   export type StoreBackend = 'indexeddb' | 'memory';
 *
 *   export interface PersistentStores {
 *     objectProfiles: ObjectProfileStore;   // issue 022's port
 *     deviceProfiles: ProfileStore;         // issue 017's port
 *     backend: StoreBackend;                // the resolved backing
 *     notice: string | null;                // the fallback report
 *     ready: Promise<void>;                 // init; settles, never rejects
 *   }
 *
 *   export function createPersistentStores(options: {
 *     indexedDB?: IDBFactory;               // the `indexedDB` global, injected
 *   }): PersistentStores;
 *
 * Semantics:
 * - **Selection is by presence, synchronously.** A non-undefined
 *   `indexedDB` selects the IDB path — `backend === 'indexeddb'`,
 *   `notice === null` — before any open attempt, even for a factory
 *   that will fail at open (presence is the only synchronous signal;
 *   the open is init's business). An absent global — the option
 *   omitted or explicitly `undefined`, the
 *   `typeof indexedDB === 'undefined'` case — returns the in-memory
 *   fallback AND reports it: `backend === 'memory'` plus a non-empty
 *   notice. The notice's wording is the adapter's; that a fallback is
 *   REPORTED (never a silent downgrade) is the contract.
 * - **Init settles, never rejects — never a dead UI.** `ready`
 *   resolves in every branch. After a failed or throwing open it has
 *   resolved INTO the fallback: `backend === 'memory'`, notice set,
 *   and the stores satisfy their ports end to end (the round-trips
 *   below). The absent case is usable immediately — the memory path
 *   has nothing to wait for.
 *
 * ## What stays UNpinned (the red brief's part C)
 *
 * - The IDB SUCCESS path: the adapter's actual IndexedDB calls (open
 *   → onupgradeneeded → createObjectStore → transaction put/get), and
 *   the database name/version/store names — thin, browser-verified at
 *   the owner's next session against the same ports. The fakes below
 *   can only fail; a working database would be fake-indexeddb written
 *   by hand, which the issue text and AGENTS.md forbid.
 * - `main.ts`'s store swap (memory → createPersistentStores) —
 *   composition glue, the orchestrator's.
 * - Pre-ready WRITE policy on the IDB path (queue-and-replay vs
 *   reject-until-open vs swap-then-replay) — the adapter's own; these
 *   pins observe state only after `ready` settles (and immediately on
 *   the absent path, where there is no init to wait for).
 *
 * The sample record below already carries issue 048's provenance flag
 * (`stepsPerRevSource`, pinned by object-profile-provenance.test.ts):
 * writing it against the TARGET contract means the green phase never
 * has to edit this file.
 */

import { describe, it, expect } from 'vitest';
import { createPersistentStores } from './persistent-stores.js';
import type { PersistentStores } from './persistent-stores.js';
import type { ObjectProfileRecord } from './object-profile-store.js';
import type { PortKey, StoredProfile } from '../profiles/profile-store.js';

/**
 * A full record in the post-048 shape — object-profile-store.test.ts's
 * sample plus the provenance flag this issue adds.
 */
function sampleRecord(overrides: Partial<ObjectProfileRecord> = {}): ObjectProfileRecord {
  return {
    id: 'egg-1',
    name: 'Reference egg',
    circumferenceMm: 180,
    stepsPerRev: 3200,
    axialStepsPerMm: 80,
    axialSpanMm: 120,
    penUpClearanceMm: 15,
    penDownClearanceMm: 2,
    seamMm: 0,
    calibrated: false,
    stepsPerRevSource: 'default',
    ...overrides,
  };
}

// Realistic flavor: 0x2341 is the Arduino SA VID, 0x0403 FTDI's.
const UNO_KEY: PortKey = { usbVendorId: 0x2341, usbProductId: 0x0043 };
const UNO_PROFILE: StoredProfile = { profileId: 'eggduino-legacy', baud: 9600 };

// --- the two IDB-like fakes (selection + failure only — see the header) ------------

/**
 * A factory-like whose open() THROWS synchronously — the "the open
 * call itself goes wrong" case (a poisoned versioned DB, a security
 * policy, a broken global).
 */
const throwingFactory = {
  open(): never {
    throw new Error('fake indexedDB: open() throws');
  },
} as unknown as IDBFactory;

/** The handler shapes a real IDBRequest supports — the fake honors either. */
type RequestHandler = ((event: unknown) => void) | null;

/**
 * A request-like that errors asynchronously, whichever standard event
 * style the adapter registered: property assignment
 * (`request.onerror = …`) or `addEventListener('error', …)`. It fires
 * on a microtask — after open()'s synchronous frame, by which point
 * any correct adapter has registered its handlers — and NEVER fires
 * success. An adapter that registers no error handler leaves `ready`
 * unsettled and fails these tests on the timeout: that is exactly the
 * dead-UI bug this surface exists to forbid.
 */
class FailingOpenRequest {
  /** What a real request exposes as `event.target.error` / `request.error`. */
  readonly error: Error;
  onsuccess: RequestHandler = null;
  onerror: RequestHandler = null;
  onupgradeneeded: RequestHandler = null;

  constructor(error: Error) {
    this.error = error;
  }

  addEventListener(type: string, callback: (event: unknown) => void): void {
    // Unify the addEventListener style onto the on* properties, so the
    // single microtask below fires whichever style was registered.
    if (type === 'success') this.onsuccess = callback;
    else if (type === 'error') this.onerror = callback;
    else if (type === 'upgradeneeded') this.onupgradeneeded = callback;
  }
}

/**
 * A factory-like whose open() returns a request that errors
 * asynchronously — the ordinary "the open attempt fails" case.
 */
const erroringFactory = {
  open(): FailingOpenRequest {
    const request = new FailingOpenRequest(
      new Error('fake indexedDB: open() errors asynchronously'),
    );
    queueMicrotask(() => {
      const handler = request.onerror;
      if (handler) handler({ target: request });
    });
    return request;
  },
} as unknown as IDBFactory;

// --- the shared fallback assertion --------------------------------------------------

/**
 * Every "fell back" test shares this: reported as memory (never a
 * silent downgrade), and BOTH stores still satisfy their ports — the
 * in-memory reference semantics (object-profile-store.test.ts,
 * profile-store.test.ts).
 */
async function expectMemoryFallbackUsable(stores: PersistentStores): Promise<void> {
  expect(stores.backend).toBe('memory');
  expect(stores.notice ?? '').not.toBe(''); // reported: non-null, non-empty

  // Object-profile side: save/get/list round-trip, absence is null.
  await stores.objectProfiles.save(sampleRecord());
  await expect(stores.objectProfiles.get('egg-1')).resolves.toEqual(sampleRecord());
  await expect(stores.objectProfiles.get('never-saved')).resolves.toBeNull();
  await expect(stores.objectProfiles.list()).resolves.toHaveLength(1);

  // Device-profile side: save/load round-trip, absence is null (017's port).
  await stores.deviceProfiles.save(UNO_KEY, UNO_PROFILE);
  await expect(stores.deviceProfiles.load(UNO_KEY)).resolves.toEqual(UNO_PROFILE);
  await expect(
    stores.deviceProfiles.load({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
  ).resolves.toBeNull();
}

// --- the tests ----------------------------------------------------------------------

describe('createPersistentStores — selection by presence (the synchronous half)', () => {
  it('a present IDB-like factory selects the IndexedDB path — before any open attempt', () => {
    // Even a factory that will THROW at open (reused below) selects the
    // IDB path: presence is the only synchronous signal.
    const stores = createPersistentStores({ indexedDB: throwingFactory });
    expect(stores.backend).toBe('indexeddb');
    expect(stores.notice).toBeNull();
    // The result carries both ports, whichever backing they have.
    for (const method of ['save', 'get', 'list', 'delete'] as const) {
      expect(typeof stores.objectProfiles[method]).toBe('function');
    }
    expect(typeof stores.deviceProfiles.save).toBe('function');
    expect(typeof stores.deviceProfiles.load).toBe('function');
  });

  it('an explicitly undefined indexedDB (old Firefox / private mode) falls back to memory, reported, usable immediately', async () => {
    const stores = createPersistentStores({ indexedDB: undefined });
    expect(stores.backend).toBe('memory');
    expect(stores.notice ?? '').not.toBe('');

    // Usable WITHOUT awaiting anything — the memory path has no init.
    await stores.objectProfiles.save(sampleRecord());
    await expect(stores.objectProfiles.get('egg-1')).resolves.toMatchObject({
      stepsPerRevSource: 'default',
    });

    // And init still settles — never a dead UI.
    await expect(stores.ready).resolves.toBeUndefined();
    await expectMemoryFallbackUsable(stores);
  });

  it('an omitted indexedDB option is the same absent case', async () => {
    const stores = createPersistentStores({});
    expect(stores.backend).toBe('memory');
    expect(stores.notice ?? '').not.toBe('');
    await expect(stores.ready).resolves.toBeUndefined();
  });
});

describe('createPersistentStores — async init: a failing open falls back, reported, never a dead UI', () => {
  it('an open() that throws synchronously: ready resolves INTO the fallback', async () => {
    const stores = createPersistentStores({ indexedDB: throwingFactory });
    expect(stores.backend).toBe('indexeddb'); // the planned path, pre-init
    await expect(stores.ready).resolves.toBeUndefined();
    await expectMemoryFallbackUsable(stores);
  });

  it('an open() whose request errors asynchronously (the onerror event path): the same fallback', async () => {
    const stores = createPersistentStores({ indexedDB: erroringFactory });
    expect(stores.backend).toBe('indexeddb'); // the planned path, pre-init
    await expect(stores.ready).resolves.toBeUndefined();
    await expectMemoryFallbackUsable(stores);
  });
});
