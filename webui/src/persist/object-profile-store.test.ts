/**
 * ObjectProfileStore — the injectable object-profile persistence port —
 * issue 022 parts B and D, RED phase (test engineer).
 *
 * `./object-profile-store.js` does not exist yet: every test below is red
 * (module missing) until the green phase implements it.
 *
 * ## What is pinned and why
 *
 * - **The record.** `ObjectProfileRecord = ObjectProfile & { id, calibrated }`.
 *   The `ObjectProfile` field set is NOT invented here — it is issue 020's
 *   contract, pinned field-for-field by `src/job/model.test.ts` (name,
 *   circumferenceMm, stepsPerRev, axialStepsPerMm, axialSpanMm,
 *   penUpClearanceMm, penDownClearanceMm, seamMm) and traced there to
 *   PP§2.2 / EBB_PROTOCOL.md §8. This file adds exactly the two
 *   persistence fields:
 *     - `id` — the CRUD key (020's ObjectProfile deliberately has none;
 *       identity is a storage concern, not a mapping concern);
 *     - `calibrated` — the issue's "measure me" flag: false on the seeded
 *       profile, set to true when the calibration wizard completes
 *       (machine-console.test.ts pins that flip). The issue text names
 *       the *pen-axis* scale as the thing flagged "measure me"
 *       (EP§8: axial steps/mm "is a mechanical property of the build and
 *       must be measured"); reconciled here as ONE profile-level flag the
 *       wizard clears, because the wizard as briefed corrects
 *       stepsPerRev only — splitting it into per-axis flags is a spec
 *       change for the orchestrator, not a silent one here.
 * - **The port + a production in-memory implementation.** The tests below
 *   round-trip through `createMemoryObjectProfileStore()` — a REAL export
 *   of this module, the "injected in-memory port" the console's unit
 *   tests run against. It is the reference semantics for the port; the
 *   IndexedDB adapter (a separate module in src/persist) implements the
 *   same interface.
 * - **CRUD shape.** `save` = create-or-replace keyed by `id` (last write
 *   wins, mirroring 017's ProfileStore); `list` = read-all; `get` =
 *   read-one, resolving `null` for an unknown id (absence is null, not a
 *   throw — the ProfileStore precedent); `delete` = remove, idempotent
 *   on an unknown id.
 * - **No aliasing.** The store snapshots on save and copies on load — a
 *   caller mutating its input after save, or mutating a loaded record,
 *   can never corrupt what the next read returns. Deep discipline: the
 *   nested `shape`-free record is still copied wholesale.
 *
 * ## The IDB split (issue 022 part D)
 *
 * NO fake-indexeddb dependency: the IndexedDB adapter is verified in the
 * REAL BROWSER at checkpoint 2 (the issue's hardware Definition of done
 * — the owner's real Eggduino session). This file pins the PORT contract
 * every implementation must satisfy; the browser checkpoint verifies the
 * adapter against the same port. Nothing here opens IndexedDB.
 *
 * ## The 020 dependency
 *
 * `ObjectProfile` is imported for TYPE ONLY from `../job/model.js` —
 * 020's red was landing concurrently with this one (its `model.ts` was a
 * throwaway winnability proof at the time). If 020's green changes the
 * ObjectProfile field set, this file's samples change with it — the
 * orchestrator reconciles; the persist module's `ObjectProfileRecord`
 * must stay `ObjectProfile & { id, calibrated }` so the job engine and
 * the store can never disagree about what a profile is.
 */

import { describe, it, expect } from 'vitest';
import { createMemoryObjectProfileStore } from './object-profile-store.js';
import type { ObjectProfileRecord, ObjectProfileStore } from './object-profile-store.js';

/**
 * A full record — every field of 020's pinned ObjectProfile shape plus
 * the two persistence fields this module adds.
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

describe('ObjectProfileStore — CRUD round-trip through the in-memory port', () => {
  it('a fresh store lists no profiles — absence is an empty list, not a throw', async () => {
    const store: ObjectProfileStore = createMemoryObjectProfileStore();
    await expect(store.list()).resolves.toEqual([]);
  });

  it('save + get round-trips a whole record — the structural pin for the stored shape', async () => {
    const store = createMemoryObjectProfileStore();
    const record = sampleRecord();
    await store.save(record);
    await expect(store.get('egg-1')).resolves.toEqual(record);
  });

  it('get resolves null for an id that was never saved', async () => {
    const store = createMemoryObjectProfileStore();
    await store.save(sampleRecord());
    await expect(store.get('never-saved')).resolves.toBeNull();
  });

  it('saving the same id again replaces the record — last write wins (the ProfileStore precedent)', async () => {
    const store = createMemoryObjectProfileStore();
    await store.save(sampleRecord({ stepsPerRev: 3200, calibrated: false }));
    // e.g. the calibration wizard corrected the scale.
    await store.save(sampleRecord({ stepsPerRev: 3600, calibrated: true }));
    await expect(store.get('egg-1')).resolves.toEqual(
      sampleRecord({ stepsPerRev: 3600, calibrated: true }),
    );
  });

  it('list returns every saved record', async () => {
    const store = createMemoryObjectProfileStore();
    await store.save(sampleRecord());
    await store.save(sampleRecord({ id: 'egg-2', name: 'Goose egg' }));
    const all = await store.list();
    expect(all).toHaveLength(2);
    const ids = all.map((record) => record.id).sort();
    expect(ids).toEqual(['egg-1', 'egg-2']);
    await expect(store.get('egg-2')).resolves.toMatchObject({ name: 'Goose egg' });
  });

  it('delete removes the record', async () => {
    const store = createMemoryObjectProfileStore();
    await store.save(sampleRecord());
    await store.delete('egg-1');
    await expect(store.get('egg-1')).resolves.toBeNull();
    await expect(store.list()).resolves.toEqual([]);
  });

  it('delete of an id that was never saved resolves silently — idempotent', async () => {
    const store = createMemoryObjectProfileStore();
    await expect(store.delete('never-saved')).resolves.toBeUndefined();
    // And the store is still usable afterwards.
    await store.save(sampleRecord());
    await expect(store.get('egg-1')).resolves.toMatchObject({ name: 'Reference egg' });
  });

  it('the store never aliases the caller\'s record — saves snapshot, loads copy', async () => {
    const store = createMemoryObjectProfileStore();
    const record = sampleRecord();
    await store.save(record);

    // Mutating the caller's object after save must not leak into the store.
    record.stepsPerRev = 999;
    record.name = 'mutated';
    await expect(store.get('egg-1')).resolves.toMatchObject({ stepsPerRev: 3200, name: 'Reference egg' });

    // Mutating a LOADED record must not corrupt the next read either.
    const loaded = await store.get('egg-1');
    if (loaded === null) throw new Error('expected the saved record');
    loaded.stepsPerRev = 777;
    await expect(store.get('egg-1')).resolves.toMatchObject({ stepsPerRev: 3200 });
  });
});
