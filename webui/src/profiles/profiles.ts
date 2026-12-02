/**
 * DeviceProfile data — issue 017 (PROJECT_PLAN.md §6.2).
 *
 * One descriptor per wire dialect, every value traceable to the protocol
 * corpus (`protocol/ebb-commands.md`; `EBB_PROTOCOL.md` for the legacy
 * oracle). The job engine (020), EBB client (018), and detection
 * (./detect.ts) all read their dialect's facts from here — no other module
 * re-encodes baud, case, polarity, or limits.
 *
 * Two extensions over the plan's §6.2 sketch, both ratified in issue 017's
 * red-phase review:
 *
 * - `limits.maxStepsPerMove` — the legacy 16-bit `atoi` bound (±32767,
 *   EBB_PROTOCOL.md §9) must be readable per-profile by the job engine
 *   and EBB client; the plan's sketch had no field for it.
 * - `eieiai.limits.maxStepRate` is **provisional** (DEC13 defers the frozen
 *   ceiling to M1's motion model). The corpus pins no value; the number
 *   carried here mirrors the AVR build's stepper ceiling and is re-pinned
 *   — fixture and spec together — when M1 freezes it.
 */

/** The three wire dialects v1 speaks (plan §6.2). */
export type ProfileId = 'ebb3' | 'eggduino-legacy' | 'eieiai';

/**
 * Outgoing command spelling. `'upper'`: the dialect is case-insensitive, so
 * upper-casing outgoing commands is always safe (stock EBB, E2§Syntax).
 * `'asis'`: the dialect matches commands case-sensitively (legacy `strncmp`,
 * SC:99) or answers both cases but expects registered spellings (eieiai) —
 * rewriting would break `v`.
 */
export type CommandCase = 'upper' | 'asis';

/** Pen servo semantics (DEC4, §3.3). */
export interface PenSpec {
  /** `'ebb'`: official polarity; `'inverted'`: legacy divergence (§3.3). */
  polarity: 'ebb' | 'inverted';
  /** True when Pen actions enqueue (eieiai, DEC4); false when immediate. */
  queued: boolean;
}

/** Which optional command families and channels the dialect implements. */
export interface ProfileFeatures {
  /** `QM` Query Motors (§3.7). */
  qm: boolean;
  /** `QG` Query General (§3.8). */
  qg: boolean;
  /** `ES` E Stop (§3.9). */
  es: boolean;
  /** `QS` Query Step position (§4.1). */
  qs: boolean;
  /** FIFO flow control via QM/QG credits (§2.4). */
  fifo: boolean;
  /** The `{`-prefixed JSON management channel (PP§5.7, eieiai only). */
  json: boolean;
}

/** Motion/pacing bounds the writers and job engine must respect. */
export interface ProfileLimits {
  /**
   * How many motion commands may be in flight (executing + queued +
   * accepted by the USB processor) before the host must pace. Legacy's
   * one-move-at-a-time contract (EP§9) is `1`; stock's is 3 (§2.4);
   * eieiai's compile-time FIFO is 16 (DEC7).
   */
  maxFifo: number;
  /** Ceiling on commanded steps/s (§3.6 for stock; EP§9 for legacy). */
  maxStepRate: number;
  /** Per-axis `SM` step magnitude bound (§3.6 stock; EP§9 legacy atoi). */
  maxStepsPerMove: number;
}

/** One dialect's contract — plan §6.2. */
export interface DeviceProfile {
  id: ProfileId;
  /** UI label; pinned by profiles.test.ts so panels render stable names. */
  label: string;
  /** Default/only baud for v1 (D11; the 115200 candidate arrives with 002). */
  baud: number;
  /** The registered version-command spelling (§3.1). */
  versionCommand: string;
  commandCase: CommandCase;
  pen: PenSpec;
  features: ProfileFeatures;
  limits: ProfileLimits;
}

export const PROFILES: Record<ProfileId, DeviceProfile> = {
  /**
   * Stock EBB 2.x (D9 beta — documentation-derived, never
   * hardware-validated): the wire baseline every dialect emulates.
   */
  ebb3: {
    id: 'ebb3',
    label: 'Stock EBB',
    // D11/PP§11 via §2.1 — 9600, plan-derived.
    baud: 9600,
    // Official spelling (E2§V, §3.1 row 1). Detection still probes with the
    // universal lowercase `v\r` — the dialect is case-insensitive (§3.1
    // row 2); the probe constant lives in detect.ts.
    versionCommand: 'V',
    // Case-insensitive dialect (E2§Syntax): upper-casing outgoing commands
    // is always safe — the one profile where rewriting is legal.
    commandCase: 'upper',
    // Official polarity; TP is immediate in 2.x (DEC4, §7 row TP) — only
    // 3.0+ FIFOs it, and 3.x is refused outright by detection.
    pen: { polarity: 'ebb', queued: false },
    // QM/QG/ES/QS documented (§3.7–§3.9, §4.1); FIFO flow control via
    // QM/QG (§2.4); no JSON channel on stock hardware (§2.1).
    features: { qm: true, qg: true, es: true, qs: true, fifo: true, json: false },
    limits: {
      // §2.1/§2.4: 1 executing + 1 in the 1-deep FIFO + 1 in the USB
      // command processor; a 4th blocks USB.
      maxFifo: 3,
      // §3.6: stock's documented speed window tops at 25,000 steps/s.
      maxStepRate: 25000,
      // §3.6: the 24-bit `SM` step bound.
      maxStepsPerMove: 16777215,
    },
  },

  /**
   * The legacy Eggduino firmware (the oracle, EBB_PROTOCOL.md): the
   * §9 host-facing pacing contract — one move at a time.
   */
  'eggduino-legacy': {
    id: 'eggduino-legacy',
    label: 'Eggduino (legacy)',
    // ED:89, EP§1 — 9600, 8N1, no flow control.
    baud: 9600,
    // §3.1: ONLY lowercase `v` is registered (N6 — `V\r` is `unknown CMD`).
    versionCommand: 'v',
    // Case-sensitive, exact `strncmp` (SC:99): each command's registered
    // spelling must be sent verbatim — 'asis' is a hard rule, not a style.
    commandCase: 'asis',
    // §3.3 LEGACY DIVERGENCE: pen polarity inverted. No queue exists at
    // all (EP§9): SP/TP execute inline with the post-ACK delay.
    pen: { polarity: 'inverted', queued: false },
    // N01–N05: QM/QG/QS/ES unregistered (`unknown CMD`); no FIFO, no JSON
    // channel — `OK` is the only status signal (EP§9).
    features: { qm: false, qg: false, es: false, qs: false, fifo: false, json: false },
    limits: {
      // "One move at a time; wait for OK, pace by move duration + margin"
      // (EP§9, PP§6.4): nothing beyond the executing move may be in flight.
      maxFifo: 1,
      // EP§9: `setSpeed()` silently clamps to ±2000 and an over-speed move
      // takes LONGER than commanded — plan at most 2000.
      maxStepRate: 2000,
      // EP§9: `atoi()` into a 16-bit `int` — keep |steps| ≤ 32767 per axis.
      maxStepsPerMove: 32767,
    },
  },

  /**
   * Ei-Ei-Ai's own firmware (`eieiai`): the full v1 feature set,
   * deliberately anticipating 3.x pen semantics (DEC4).
   */
  eieiai: {
    id: 'eieiai',
    label: 'Ei-Ei-Ai (eieiai)',
    // 9600 default (D11); the 115200 auto-detect candidate arrives with
    // the JSON capability work in 002.
    baud: 9600,
    // §3.1: both `v` and `V` answered; the registered spelling (DEC3).
    versionCommand: 'v',
    // Case-insensitive dialect (PP§5.6) — a tolerance, not an invitation
    // to rewrite: the writer sends registered spellings as-is.
    commandCase: 'asis',
    // Official polarity; Pen/TP actions ENQUEUE (DEC4 — "eieiai queues
    // regardless").
    pen: { polarity: 'ebb', queued: true },
    // QM/QG/ES/QS implemented (§3.7–§3.9, §4.1; §2.2 boot queries); the
    // 16-action FIFO respected via credits (§2.4); the `{`-prefixed JSON
    // management channel exists (PP§5.7) — detection does NOT use it in
    // v1 (D15: deferred to 002).
    features: { qm: true, qg: true, es: true, qs: true, fifo: true, json: true },
    limits: {
      // DEC7: the compile-time FIFO holds 16 actions.
      maxFifo: 16,
      // PROVISIONAL (DEC13): the corpus freezes no eieiai step-rate
      // ceiling; M1's motion model re-pins this with its fixture. The
      // carried value mirrors the AVR build's stepper ceiling.
      maxStepRate: 2000,
      // DEC5: the full 24-bit `SM` step range (N18 bound fixture).
      maxStepsPerMove: 16777215,
    },
  },
};
