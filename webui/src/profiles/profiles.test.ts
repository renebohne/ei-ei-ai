/**
 * DeviceProfile data — issue 017, RED phase (test engineer).
 *
 * `./profiles.js` does not exist yet: every test below is red (module
 * missing) until the green phase implements the three dialect descriptors.
 *
 * Contract being pinned — PROJECT_PLAN.md §6.2's `DeviceProfile` interface,
 * with every value traceable to the protocol corpus:
 *
 * - `ebb3` — protocol/ebb-commands.md §1.1/§2.1 (stock rows are D9:
 *   documentation-derived, never hardware-validated), §2.4 (3-in-flight
 *   FIFO), §3.1 (`V`), §3.6 (24-bit `SM` step bound; 1.31–25,000 steps/s
 *   window).
 * - `eggduino-legacy` — EBB_PROTOCOL.md §9 (the host-facing pacing
 *   contract: one move at a time, ≤2000 steps/s, ±32767 steps per `SM`
 *   axis arg), §2.1/§3.1 (case-sensitive, only lowercase `v` registered),
 *   §3.3 (pen polarity inverted — LEGACY DIVERGENCE), negative fixtures
 *   N01–N05 (no QM/QG/QS/ES at all).
 * - `eieiai` — DEC3 (identity/both cases), DEC4 (Pen actions enqueue),
 *   DEC5 (±16,777,215 `SM` steps), DEC7 (16-action FIFO), PP§5.7 (JSON
 *   channel), §2.2 (QM/QG/QS boot queries exist → features true).
 *
 * Two spec resolutions pinned here (flagged in the red report for the
 * orchestrator to sync into the docs):
 *
 * 1. **`limits.maxStepsPerMove` is an interface extension over the plan's
 *    §6.2 sketch** (which has only `maxFifo`/`maxStepRate`). The legacy
 *    16-bit `atoi` bound (±32767, EBB_PROTOCOL.md §9) must live somewhere
 *    the job engine (020) and EBB client (018) can read per-profile; there
 *    was no field for it.
 * 2. **`eieiai`'s `limits.maxStepRate` is deliberately NOT value-pinned.**
 *    No Decision freezes the eieiai step-rate ceiling —
 *    protocol/fixture-seeds.md §8.3 item 3 explicitly defers it to the M1
 *    motion model (legacy's 2000 is AccelStepper-specific, stock's 25,000
 *    is EBB hardware). This file only asserts the field is present and
 *    sane; the value the green phase carries is provisional and M1 re-pins
 *    it (fixture + spec changed together, per AGENTS.md).
 */

import { describe, it, expect } from 'vitest';
import { PROFILES } from './profiles.js';
import type { DeviceProfile } from './profiles.js';

describe('DeviceProfile data — the three dialects (PP§6.2)', () => {
  it('exposes exactly the three plan ids, each self-consistent', () => {
    expect(Object.keys(PROFILES).sort()).toEqual(['ebb3', 'eggduino-legacy', 'eieiai']);
    for (const [id, profile] of Object.entries(PROFILES)) {
      expect(profile.id).toBe(id);
    }
  });

  it('ebb3: stock EBB 2.x (D9 beta) — 9600, official pen, QM/QG/ES/QS + FIFO credits, 3-in-flight', () => {
    expect(PROFILES['ebb3']).toEqual({
      id: 'ebb3',
      // UI label — pinned here so the connect panel renders a stable name;
      // wording itself is a UI decision the orchestrator may re-pin.
      label: 'Stock EBB',
      // D11/PP§11 via §2.1 — 9600 is plan-derived; "Do not cite E2 for it."
      baud: 9600,
      // Official spelling (E2§V, §3.1 row 1). Detection still probes with
      // lowercase `v\r` — the dialect is case-insensitive (§3.1 row 2);
      // that probe decision is pinned separately in detect.test.ts.
      versionCommand: 'V',
      // Case-insensitive dialect (E2§Syntax): upper-casing outgoing
      // commands is always safe and matches the official examples — the
      // one profile where rewriting is legal.
      commandCase: 'upper',
      // Official polarity; TP is immediate in 2.x (DEC4, §7 row TP) —
      // only 3.0+ FIFOs it, and 3.x is refused outright.
      pen: { polarity: 'ebb', queued: false },
      // QM/QG/ES/QS all documented (§3.7–§3.9, §4.1); FIFO flow control
      // via QM/QG (§2.4); no JSON channel on stock hardware (§2.1).
      features: { qm: true, qg: true, es: true, qs: true, fifo: true, json: false },
      limits: {
        // §2.1/§2.4: 3 motion commands in flight (1 executing + 1 in the
        // 1-deep FIFO + 1 in the USB command processor); a 4th blocks USB.
        maxFifo: 3,
        // §3.6: stock's documented speed window tops at 25,000 steps/s.
        maxStepRate: 25000,
        // §3.6: 24-bit `SM` step bound ("stock's proven bound").
        maxStepsPerMove: 16777215,
      },
    } satisfies DeviceProfile);
  });

  it('eggduino-legacy: the §9 pacing contract — one move at a time, ≤2000 steps/s, ≤32767 steps/SM', () => {
    expect(PROFILES['eggduino-legacy']).toEqual({
      id: 'eggduino-legacy',
      label: 'Eggduino (legacy)',
      // ED:89, EP§1 — 9600, 8N1, no flow control.
      baud: 9600,
      // §3.1: ONLY lowercase `v` is registered (N6 — `V\r` is `unknown CMD`).
      versionCommand: 'v',
      // Case-sensitive, exact `strncmp` (SC:99): the host must send each
      // command's registered spelling verbatim — any case rewriting would
      // break `v`. 'asis' is not a style choice here, it is a hard rule.
      commandCase: 'asis',
      // §3.3 LEGACY DIVERGENCE: pen polarity inverted. No queue exists at
      // all (EP§9): SP/TP execute inline with the post-ACK delay.
      pen: { polarity: 'inverted', queued: false },
      // N01–N05: QM/QG/QS/ES are unregistered (`unknown CMD`); no FIFO, no
      // JSON channel — `OK` is the only status signal (EP§9).
      features: { qm: false, qg: false, es: false, qs: false, fifo: false, json: false },
      limits: {
        // "One move at a time; wait for OK, pace by move duration + margin"
        // (EP§9, PP§6.4) — maxFifo 1 means nothing beyond the executing
        // move may be in flight.
        maxFifo: 1,
        // EP§9 speed clamp: `setSpeed()` silently clamps to ±2000 and an
        // over-speed move takes LONGER than commanded — plan ≤2000.
        maxStepRate: 2000,
        // EP§9 argument width: `atoi()` into 16-bit `int` — keep
        // |steps| ≤ 32767 per axis per command.
        maxStepsPerMove: 32767,
      },
    } satisfies DeviceProfile);
  });

  it('eieiai: our firmware — 9600, official pen (queued), full feature set, 16-action FIFO', () => {
    const profile = PROFILES['eieiai'];
    expect(profile.id).toBe('eieiai');
    expect(profile.label).toBe('Ei-Ei-Ai (eieiai)');
    // 9600 default; the 115200 auto-detect candidate (D11) arrives with
    // the JSON capability work in 002 — a single `baud` number is the v1
    // shape.
    expect(profile.baud).toBe(9600);
    // §3.1: both `v` and `V` answered; the registered/probe spelling is
    // lowercase `v` (DEC3), so that is the profile's version command.
    expect(profile.versionCommand).toBe('v');
    // Case-insensitive dialect (PP§5.6) — but the writer sends registered
    // spellings as-is; case-insensitivity is a tolerance, not an
    // invitation to rewrite.
    expect(profile.commandCase).toBe('asis');
    // Official polarity; Pen/TP actions ENQUEUE (DEC4 — "eieiai queues
    // regardless", deliberately anticipating 3.x semantics).
    expect(profile.pen).toEqual({ polarity: 'ebb', queued: true });
    // QM/QG/ES/QS all implemented (§3.7–§3.9, §4.1; §2.2 boot queries);
    // 16-action FIFO respected via credits (§2.4); the `{`-prefixed JSON
    // management channel exists (PP§5.7) — but note: detection does NOT
    // use it in v1 (D15 — deferred to 002, pinned in detect.test.ts).
    expect(profile.features).toEqual({ qm: true, qg: true, es: true, qs: true, fifo: true, json: true });
    expect(profile.limits.maxFifo).toBe(16); // DEC7 (compile-time FIFO)
    expect(profile.limits.maxStepsPerMove).toBe(16777215); // DEC5 (N18 bound fixture)
    // maxStepRate: NOT value-pinned — see the module doc. Only the field's
    // presence and sanity are pinned until M1 freezes the ceiling.
    expect(profile.limits.maxStepRate).toBeGreaterThan(0);
  });
});
