/**
 * ObjectProfileRecord.stepsPerRevSource — the D17 provenance flag —
 * issue 048, RED phase (test engineer).
 *
 * ## What is pinned and why
 *
 * Issue 048's field-level provenance: `stepsPerRev` gains a source
 * flag — the D17 machine/object split (PROJECT_PLAN.md's D17 row:
 * machine truth may live on the MCU once the JSON channel exists;
 * object data stays browser-side by nature; IndexedDB carries both
 * meanwhile) made visible on the stored record:
 * - `'default'` — the seeded profile's value (the console's
 *   seedObjectProfile; the seed numbers are 020's pinned
 *   DEFAULT_OBJECT_PROFILE, EBB_PROTOCOL.md §8 for the 3200);
 * - `'measured'` — the calibration wizard's save: the measured value
 *   replaces the default, and the record says so;
 * - `'mcu'` — RESERVED for the D17 `config.get` seed (issues 002 /
 *   031 — our firmware's JSON management channel, NOT this issue):
 *   the type admits it; no behavior is pinned here.
 *
 * The pin is on the RECORD TYPE and the PORT, not on any one store
 * implementation: whatever backs the port (the in-memory reference
 * today, 048's IndexedDB adapter next) must carry the flag whole.
 *
 * ## Where the console-side flips are pinned (not here)
 *
 * machine-console.test.ts already asserts EXACT record shapes with
 * `toEqual` — the mount-time seed test and the wizard-save test. Once
 * the green phase adds the REQUIRED field, those existing exact-shape
 * pins FORCE the console changes — the seed stamps `'default'`, the
 * wizard's save stamps `'measured'` — or that existing suite goes
 * red. The red-phase rule bars this file from touching it; this file
 * pins the port side: records carrying each value survive save/load
 * whole, through the in-memory reference every implementation must
 * match.
 *
 * ## The serialization contract (the IDB adapter's)
 *
 * A record is plain, JSON-safe data, and save→get returns it WHOLE —
 * flag included. Whatever 048's IndexedDB adapter writes (structured
 * clone or a JSON string), the stored form is this shape; a load that
 * reconstructs records field-by-field must not drop the flag.
 * Browser-verified at the owner's next session against this same
 * contract — the established no-fake-indexeddb split.
 *
 * ## The red shape (honesty about this file)
 *
 * The runtime round-trips below PASS against today's in-memory store
 * (its snapshot copy carries unknown fields), so this file's red is
 * at `npm run typecheck`, not `npm test`: the record type does not
 * admit the flag yet — TS2353 on the literals below, and the
 * type-level pins at the top do not compile. That is precisely the
 * production change this issue makes to `object-profile-store.ts`,
 * and the Definition of done requires typecheck clean.
 *
 * ## What stays UNpinned
 *
 * - The `'mcu'` seed's BEHAVIOR (D17 `config.get`, a later firmware
 *   issue); here the type only admits the value.
 * - How the console UI displays the source ("UI shows which" — the
 *   issue's UI line; pinned when that UI lands).
 * - The IDB adapter's actual IndexedDB calls (thin, browser-verified;
 *   see persistent-stores.test.ts's header).
 */

import { describe, it, expect, expectTypeOf } from 'vitest';
import { createMemoryObjectProfileStore } from './object-profile-store.js';
import type { ObjectProfileRecord, ObjectProfileStore } from './object-profile-store.js';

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

/**
 * The wizard's save: machine-console.test.ts's numbers — the owner
 * measures 160 mm around the egg where 180 mm was expected →
 * corrected = 180 × 3200 / 160 = 3600 (src/ui/calibration.ts),
 * `calibrated: true` — plus the provenance flip to `'measured'`.
 */
const MEASURED_WIZARD_SAVE: ObjectProfileRecord = sampleRecord({
  stepsPerRev: 3600,
  calibrated: true,
  stepsPerRevSource: 'measured',
});

/** The reserved D17 JSON-channel seed — round-trips, nothing more. */
const MCU_SEEDED: ObjectProfileRecord = sampleRecord({ stepsPerRevSource: 'mcu' });

describe('ObjectProfileRecord.stepsPerRevSource — the type-level pin', () => {
  it('the flag is REQUIRED on the record and its type is exactly the three-value union', () => {
    // Presence + requiredness: a record type whose stepsPerRevSource is
    // missing (or optional, or wider than the union) does not satisfy a
    // required field of that union.
    expectTypeOf<
      ObjectProfileRecord extends { stepsPerRevSource: 'default' | 'measured' | 'mcu' } ? true : false
    >().toEqualTypeOf<true>();
    // Exactness: not `string`, not widened, not optional (an optional
    // field would surface `undefined` in the indexed type).
    expectTypeOf<ObjectProfileRecord['stepsPerRevSource']>().toEqualTypeOf<
      'default' | 'measured' | 'mcu'
    >();
  });
});

describe('the provenance flag through the port — save/load carries it whole', () => {
  it('the seeded default ("default") round-trips whole', async () => {
    const store: ObjectProfileStore = createMemoryObjectProfileStore();
    await store.save(sampleRecord());
    await expect(store.get('egg-1')).resolves.toEqual(sampleRecord());
  });

  it('the wizard save ("measured") replaces the seed — last write wins, flag and all', async () => {
    // The console-side flip (the wizard's save stamps 'measured') is
    // pinned by machine-console.test.ts's exact-shape assertion; this
    // pins that the PORT carries the wizard's value whole.
    const store: ObjectProfileStore = createMemoryObjectProfileStore();
    await store.save(sampleRecord()); // the seed: stepsPerRevSource 'default'
    await store.save(MEASURED_WIZARD_SAVE); // the wizard's save: 'measured'
    await expect(store.get('egg-1')).resolves.toEqual(MEASURED_WIZARD_SAVE);
  });

  it('"mcu" (the reserved D17 JSON-channel seed) round-trips — the type admits it; no behavior here', async () => {
    const store: ObjectProfileStore = createMemoryObjectProfileStore();
    await store.save(MCU_SEEDED);
    await expect(store.get('egg-1')).resolves.toEqual(MCU_SEEDED);
  });

  it('the serialization contract: every variant is plain JSON data and comes back WHOLE — the IDB adapter must honor this shape', async () => {
    const store: ObjectProfileStore = createMemoryObjectProfileStore();
    for (const record of [sampleRecord(), MEASURED_WIZARD_SAVE, MCU_SEEDED]) {
      // JSON-safe: whatever the adapter writes (structured clone or a
      // JSON string), no field is a function, a Date, or an undefined
      // that silently vanishes.
      expect(JSON.parse(JSON.stringify(record))).toEqual(record);
      // And the port round-trip returns the record WHOLE — flag included.
      await store.save(record);
      await expect(store.get(record.id)).resolves.toEqual(record);
    }
  });
});
