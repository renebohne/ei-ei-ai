/**
 * ObjectProfileStore — the injectable object-profile persistence port —
 * issue 022 (PROJECT_PLAN.md §2.2 / §6.10).
 *
 * **The record.** `ObjectProfileRecord = ObjectProfile & { id,
 * calibrated }` — 020's mapping contract plus exactly the two
 * persistence fields this module adds:
 * - `id` — the CRUD key (020's ObjectProfile deliberately has none;
 *   identity is a storage concern, not a mapping concern);
 * - `calibrated` — the issue's "measure me" flag: false on the seeded
 *   profile, set to true when the calibration wizard completes
 *   (machine-console.test.ts pins that flip). One profile-level flag,
 *   not per-axis: the wizard as briefed corrects stepsPerRev only, and
 *   a pen-axis-specific flag would stick forever.
 *
 * `ObjectProfile` is declared here STRUCTURALLY, field-for-field 020's
 * pinned shape (src/job/model.test.ts: name, circumferenceMm,
 * stepsPerRev, axialStepsPerMm, axialSpanMm, penUpClearanceMm,
 * penDownClearanceMm, seamMm). 020's green lands concurrently with this
 * module, so the type is local rather than imported; the record type
 * itself must stay `ObjectProfile & { id, calibrated }` so the job
 * engine and the store can never disagree about what a profile is.
 *
 * **The port + a production in-memory implementation.**
 * `createMemoryObjectProfileStore()` is a REAL export — the reference
 * semantics every implementation must satisfy: `save` = create-or-
 * replace keyed by `id` (last write wins, mirroring 017's
 * ProfileStore); `get` resolves `null` for an unknown id (absence is
 * null, not a throw — the ProfileStore precedent); `delete` is
 * idempotent; and NO aliasing — saves snapshot, loads copy, so a
 * caller mutating its input after save (or mutating a loaded record)
 * can never corrupt what the next read returns. The copy is deep on
 * principle: the record is flat today, but 028/030 add shape params,
 * and the discipline must not quietly become shallow.
 *
 * **The IDB split (issue 022 part D).** No fake-indexeddb dependency:
 * the IndexedDB adapter — a sibling module in this directory,
 * implementing the same interface — is verified in the REAL BROWSER at
 * checkpoint 2 (the issue's hardware Definition of done). This file
 * pins the PORT contract; the browser checkpoint verifies the adapter
 * against the same port. Nothing here opens IndexedDB.
 */

/** 020's object mapping contract (PP §2.2) — structurally identical, field for field. */
export interface ObjectProfile {
  /** UI label — profiles are stored and selected at plot time (PP §6.10). */
  name: string;
  /** Object circumference at the drawing band, mm. */
  circumferenceMm: number;
  /** Rotation steps per full revolution (seed 3200, EBB_PROTOCOL.md §8). */
  stepsPerRev: number;
  /**
   * Pen-axis steps per mm — "a mechanical property of the build and
   * must be measured" (EP§8). The seed 80 is PROVISIONAL (GT2-20 belt:
   * 3200 steps / 40 mm).
   */
  axialStepsPerMm: number;
  /** Usable axial span, mm. */
  axialSpanMm: number;
  /** Carried profile data (PP §2.2 pen clearances) — consumed at plotting time. */
  penUpClearanceMm: number;
  penDownClearanceMm: number;
  /** Where the design's x = 0 lands on the circumference, object mm. */
  seamMm: number;
}

/** A stored profile: the mapping shape plus the persistence fields. */
export type StepsPerRevSource = 'default' | 'measured' | 'mcu';

export interface ObjectProfileRecord extends ObjectProfile {
  /** The CRUD key (020's ObjectProfile deliberately has none). */
  id: string;
  /** The "measure me" flag — false until the calibration wizard completes. */
  calibrated: boolean;
  /** Provenance of `stepsPerRev`. */
  stepsPerRevSource: StepsPerRevSource;
}

/**
 * Injectable object-profile persistence — the port every store
 * implementation satisfies (the in-memory reference below, and the
 * IndexedDB adapter that lands with the browser checkpoint).
 */
export interface ObjectProfileStore {
  /** Create or replace the record for `record.id` — last write wins. */
  save(record: ObjectProfileRecord): Promise<void>;
  /** The stored record for `id`, or null when there is none. */
  get(id: string): Promise<ObjectProfileRecord | null>;
  /** Every stored record. */
  list(): Promise<ObjectProfileRecord[]>;
  /** Remove the record for `id`; an unknown id resolves silently. */
  delete(id: string): Promise<void>;
}

/**
 * Deep-copies plain data so the store never aliases a caller's record.
 * The recursion is deliberate (see the module doc): profile records
 * gain nested fields in later issues, and the no-aliasing contract must
 * survive them without a store rewrite.
 */
function snapshot<T>(value: T): T {
  if (Array.isArray(value)) {
    const copy: unknown[] = value.map((item) => snapshot(item));
    return copy as T;
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      copy[key] = snapshot(source[key]);
    }
    return copy as T;
  }
  return value;
}

/**
 * The in-memory reference implementation — the port's semantics,
 * pinned by object-profile-store.test.ts. The console's unit tests run
 * against it; production may inject the IndexedDB adapter instead, and
 * both must behave identically.
 */
export function createMemoryObjectProfileStore(): ObjectProfileStore {
  const records = new Map<string, ObjectProfileRecord>();
  return {
    async save(record: ObjectProfileRecord): Promise<void> {
      records.set(record.id, snapshot(record));
    },
    async get(id: string): Promise<ObjectProfileRecord | null> {
      const record = records.get(id);
      return record === undefined ? null : snapshot(record);
    },
    async list(): Promise<ObjectProfileRecord[]> {
      return [...records.values()].map((record) => snapshot(record));
    },
    async delete(id: string): Promise<void> {
      records.delete(id);
    },
  };
}
