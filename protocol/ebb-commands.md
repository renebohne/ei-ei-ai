# EBB command matrix — the v1 wire contract

**Status:** normative. Issue 001 (green phase), December 2026.
**Audience:** every EBB parser, every simulator (`ebb-sim`, `legacy-sim`,
`eieiai-sim`), the WebUI EBB client, and the new firmware's `protocol/ebb/` layer.

**Fixture annex:** `protocol/fixture-seeds.md` — byte-exact seeds, negative
fixtures, scenario preconditions, and the source-conflict log. The seeds are
the annex to this matrix, not a peer document: **if the two ever conflict,
this matrix wins and the seeds must be regenerated.** Issue 003 codifies the
golden-fixture format (`protocol/fixtures/`) that supersedes the seeds.

**Binding decisions:** DEC1–DEC23 (`issues/closed/001-protocol-command-matrix.md`)
plus **DEC24** — the eieiai naming amendment
(`issues/current_sprint/044-project-rename-ei-ei-ai.md`) — are frozen and
encoded here. Deliberately unpinned points remain marked inline and are
collected in §8.2.

## Contents

1. Scope, profiles, tiers, standing flags
2. Framing (normative)
3. v1 must-tier commands (§3.1–§3.9)
4. v1 should-tier commands (§4.1–§4.9)
5. Error behavior
6. Cross-command interactions
7. 3.x markers and the refusal rule
8. Fixture annex relationship

---

## 1. Scope

### 1.1 Device profiles

| Profile | Hardware | Oracle | Status of every byte below |
|---|---|---|---|
| `ebb` | stock EBB / EiBotBoard, firmware 2.x (field range 2.6.x–2.8.x) | public *EBB Command Set, v1.8.0–v2.8.1* (`ebb2.html`) | documentation-derived, **unvalidated on hardware (D9)** — every row carries `(D9)` |
| `legacy` | Eggduino V1.6a (Uno R3 + CNC-Shield-class wiring) | read-only `EggDuino/` source + `EBB_PROTOCOL.md` | verified against source, line-cited |
| `eieiai` | eieiai V0.1 (our firmware: Uno R3 + CNC Shield v3, later ESP32-S3) | the binding Decisions DEC1–DEC24 | ours to define; firmware and `eieiai-sim` must conform |

Notes:

- The `ebb` profile exists for the WebUI and `ebb-sim` only. Our firmware
  never runs on EBB hardware (PP§3 non-goals); `eieiai` is the only profile whose
  bytes we control.
- Source hygiene: the stock oracle is the **v2.x** command reference, not the
  v3.0+ page. The v3.0 page is used only for the "3.x would differ here"
  markers (§7), which justify the refusal rule.
- The plan's `DeviceProfile` ids (PP§6.2: `ebb3`, `eggduino-legacy`,
  `eieiai`) are UI identifiers — our id was renamed from `eggduino-ng` by
  DEC24 (issue 044); the wire names in this matrix are
  `ebb` / `legacy` / `eieiai`. WebUI issues own the id strings — nothing here
  depends on the `ebb3` label matching a 3.x device (we refuse 3.x, §7).

### 1.2 Command tiers

| Tier | Commands | Purpose |
|---|---|---|
| **v1 must** | `v`/`V`, `EM`, `SC`, `SP`, `TP`, `QP`, `SM`, `QM`, `QG`, `ES` | plotting, status, stop |
| **v1 should** | `QS`, `CS`, `NI`, `ND`, `SN`, `QN`, `SL`, `QL`, `QB` | legacy compatibility, pause/resume |
| **later** (out of v1 scope) | `CU`, `HM`, `LM`, `LT`, `XM`, `SE`, `PO` | checksums, homing, low-level moves, engraver (PP§5.6) |

Later-tier commands get no fixture and no WebUI use in v1. On `eieiai` they are
simply not registered — they hit the uniform error line (DEC6) until a later
issue adds them. **Legacy quirk:** `SE` and `PO` *are* registered on legacy
as stubs returning fake `OK\r\n` ACKs (FI:8-10, FI:262-264) — outside the v1
tiers, never to be relied on (negative fixture N29 in the annex).

### 1.3 D9 standing flag

> **D9.** We own no stock EBB (D9, PP§4/§13). Every `ebb`-profile byte in
> this matrix is derived from the public EBB v2.x documentation and is
> **unvalidated on hardware**; each `ebb` row carries a `(D9)` tag. `legacy`
> rows are verified against the read-only `EggDuino/` oracle (code-line
> citations). `eieiai` rows are contract decisions — ours to define and test.
> Stock-EBB support in the WebUI ships beta, capability-detected, and
> sim-validated only.

### 1.4 Field-firmware range and the 3.x refusal rule

Real EggBots in the field mostly run EBB firmware 2.6.x–2.8.x; 3.x is rare
(PP§4). The v1 command set is entirely 2.x-era. Two consequences:

- The `ebb` profile pins only behaviors that hold across 2.6.x–2.8.x, or
  explicitly marks where the range spans a change (e.g. `EM` execution,
  §3.2).
- Detection **must** recognize a device identifying as EBB firmware 3.x and
  refuse it with a clear message rather than guess behavior (PP§6.3 step 6;
  the concrete 3.x deltas are in §7).

### 1.5 Reading conventions and source legend

- Byte notation: `\r` = 0x0D, `\n` = 0x0A, written explicitly in every
  request and response.
- Byte-exact example tables are normative. Scenario preconditions that issue
  003 must pin (e.g. the exact stop instant of the worked `ES` scenario) live
  in the annex.
- Divergence marks appear inline: **LEGACY DIVERGENCE** (legacy differs from
  official EBB semantics) and **EIEIAI DIVERGENCE** (eieiai deliberately differs
  from one or both oracles). EIEIAI deliberately does **not** copy legacy's
  silence/fall-through bugs (DEC6) — those are marked wherever they contrast.
- Source tags are retained on every claim:

  - **E2§X** — public *EBB Command Set, v1.8.0–v2.8.1* (`ebb2.html`) §X. The
    stock oracle. Everything sourced here is (D9).
  - **UBW** — *UBW Firmware D v1.4.5 documentation*. E2§Introduction states
    the EBB "is based on the UBW firmware… the same type of errors are
    returned" and delegates there; UBW is the only public source for the
    stock error-line family.
  - **EP§Y** — `EBB_PROTOCOL.md` §Y (legacy reverse-engineering).
  - **PP§Z / D#** — `PROJECT_PLAN.md` §Z / plan decision # (D9 = no stock
    EBB; D11 = 9600 default, 115200 auto-detect).
  - **DEC1–DEC24** — the binding Decisions (issue 001, closed: 1–10 from
    dispatch, 11–19 from seed review, 20–23 from matrix review; issue 044:
    DEC24, the naming amendment).
  - **FI / HF / ED / SC / AS** — `EggDuino/Functions.ino` /
    `Helper_Functions.ino` / `EggDuino.ino` / `SerialCommand.cpp|.h` /
    `AccelStepper.cpp`, with line numbers (read-only oracle).
  - **(D9)** — documentation-derived, unvalidated on hardware.

### 1.6 Command index

| # | Command | Tier | Section | Headline divergence |
|---|---|---|---|---|
| 1 | `v`/`V` | must | §3.1 | legacy answers only lowercase `v`; eieiai identity frozen (DEC24) |
| 2 | `EM` | must | §3.2 | legacy second-arg-wins + missing-arg silence; eieiai 0–5, shared enable pin |
| 3 | `SC` | must | §3.2b | legacy params 4/5 **inverted**; eieiai strict accepted set |
| 4 | `SP` | must | §3.3 | legacy polarity **inverted**; eieiai strict rejection, no double response |
| 5 | `TP` | must | §3.4 | ebb immediate (v2.x) vs eieiai queued (DEC4) |
| 6 | `QP` | must | §3.5 | legacy stale after `SC,5`; ebb/eieiai report started-not-queued |
| 7 | `SM` | must | §3.6 | legacy 16-bit `atoi`, blocking, silent over-speed; eieiai strict ranges |
| 8 | `QM` | must | §3.7 | legacy unregistered; ebb sends no `OK` |
| 9 | `QG` | must | §3.8 | legacy unregistered; ebb sends no `OK`; eieiai boot byte `10` |
| 10 | `ES` | must | §3.9 | legacy unregistered (`EM,0` fallback); ebb motors stay energized |
| 11 | `QS` | should | §4.1 | legacy unregistered; ebb `EM` zeroes it since v2.6.2 |
| 12 | `CS` | should | §4.2 | legacy unregistered |
| 13 | `NI` | should | §4.3 | legacy no-op bug (`nodeCount=nodeCount++`) |
| 14 | `ND` | should | §4.4 | legacy no-op bug |
| 15 | `SN` | should | §4.5 | legacy `atoi`-to-zero; eieiai strict unsigned 32-bit |
| 16 | `QN` | should | §4.6 | none (uniform) |
| 17 | `SL` | should | §4.7 | legacy unrestricted; eieiai 0–127 (DEC10) |
| 18 | `QL` | should | §4.8 | none (uniform) |
| 19 | `QB` | should | §4.9 | legacy always-0 (buttons compiled out); eieiai always-0 by decision |

---

## 2. Framing (normative)

### 2.1 Per-profile transport and framing

| Property | `ebb` | `legacy` | `eieiai` |
|---|---|---|---|
| Baud | 9600 — **not stated anywhere in E2**; plan-derived (PP§11, D11). Do not cite E2 for it. | 9600, 8N1, no flow control (ED:89, EP§1) | 9600 default; 115200 auto-detect (D11, PP§M4) |
| Command terminator | `<CR>`; UBW heritage also accepts `<LF>`/CRLF (E2§Syntax + UBW "Notes for ALL commands") | **`\r` only** — LF-only does not execute; CRLF works because the trailing `\n` is ignored (SC:33,80,117; EP§1) | CR or LF accepted (PP§5.6) |
| Case | case-insensitive (E2§Syntax) | **case-sensitive**, exact `strncmp` (SC:99); only `v` is registered lowercase | case-insensitive; `v` and `V` both answered (PP§5.6, DEC3) |
| Max input line | 64 chars **including** the terminating CR; no whitespace inside a command (E2§Syntax, UBW) — i.e. 63 printable chars | 63 printable chars, 20-char command name; overflow silently discarded (SC.h:37-39, EP§7) | **63 printable chars (DEC16)** |
| Host line rule | Send ≤ 63 printable chars + `\r` — safe on every profile; this is the WebUI cross-profile writer rule | same | same |
| Data-line ending | **Inconsistent per command**: `\n\r` after `QP`/`QM`/`QS`/`ES` data lines; `\r\n` after `QB`/`QL`/`QN`/`QG`/version (E2§QP/QM/QS/ES/QB/QL/QN/QG/V) | uniform `\r\n` (HF:33-39, FI:28,33,39,57) | uniform `\r\n` (DEC1) |
| `OK` frame | `OK\r\n` — **except `QM`, `QG`, `V` send no `OK`** (E2§QM/QG/V) | `OK\r\n` for every command except the version line (no `OK`) — and the silence cases send nothing at all (§5.2) | `OK\r\n` always, **except `v`/`V`** (version line only, DEC3) |
| Error line | `!<n> Err:<text>\r\n` family, UBW-derived; exact codes/text undocumented (D9) — §5.1 | `unknown CMD\r\n` (HF:37-39) **plus silence cases** (§5.2) | uniform `unknown CMD\r\n` for unknown commands **and** missing/malformed/out-of-range/extra args (DEC6) — §5.3 |
| FIFO capacity | **3 motion commands in flight**: 1 executing + 1 in the 1-deep FIFO + 1 stuck in the USB command processor; a 4th blocks USB (E2§QM) | **none** — one move at a time; wait for `OK`, pace by move duration + margin (EP§9, PP§6.4) | **16 actions** (compile-time constant, ~256 B on AVR, reported via the JSON hello; DEC7) |
| JSON channel | never (stock) | never (stock) | lines starting `{` are JSON and never reach the EBB parser (PP§5.7) |

**Response frame (general rule).** Responses follow legacy EBB style: an
optional data line, then `OK\r\n` (AGENTS.md; PP§5.6). The per-profile
exceptions are exactly those in the `OK` frame row above — no others. On `eieiai`
the frame is deliberately uniform (one data-line style, one ACK, one error
line — DEC1, DEC6); the WebUI still tolerates `ebb`'s inconsistencies per
§2.3.

### 2.2 Boot states (fixture preconditions)

- **ebb** (all claims D9): pen **up** — "EBB firmware resets with pen in
  'up' (*servo_min*) state" (E2§TP). Documented reset endpoints are
  *servo_min* = 12000 (1.0 ms) / *servo_max* = 16000 (1.33 ms) (E2§SC, E2§SP)
  — **internal doc conflict, §3.2b note; never relied on (DEC8)**. RB2/RB5
  are weak-pull-up inputs → read high (E2§Initial I/O); the `QG` boot-byte
  fixture requires nothing attached to B2/B5 (DEC19). Motor boot state is
  **not documented** in E2 (gap) — no fixture relies on it. Global step
  counters are 0 at boot (E2§HM context).
- **legacy:** motors **disabled** (enable pins driven HIGH = active-low
  disable); servo written to `penUpPos` = 52° → pen up; `penState==penUpPos`
  (HF:1-17, ED:72-78, EP§8). No watchdog, no disconnect timeout (EP§8).
  Boot queries: `QP` → `1\r\nOK\r\n`, `QN` → `0\r\nOK\r\n` (ED:79).
- **eieiai:** pen **up**, motors **disabled** at boot; watchdog on; disconnect
  timeout stops motion and disables motors (PP§5.8 — release blockers).
  Boot queries: `QP` → `1\r\nOK\r\n`, `QG` → `10\r\nOK\r\n`,
  `QM` → `QM,0,0,0,0\r\nOK\r\n`, `QS` → `0,0\r\nOK\r\n` (DEC18). Boot pen
  position **values** are firmware config set via the JSON channel (DEC17);
  fixtures assert only "pen up at boot" (DEC8 scenario rule covers the rest).

### 2.3 Line-splitter rules (feeds issue 015)

**ebb — the hostile profile:**

1. Split on **each** `\r` and `\n` independently: both `\n\r` and `\r\n`
   occur in one session, varying per command (§2.1). Never match on the pair.
2. Tolerate responses that **never send `OK`**: `QM`, `QG`, `V` — a single
   data line followed by line-idle is a complete response.
3. Tolerate the `QM,`-prefixed data line.
4. Classify **any line starting with `!`** as an error (UBW-derived format;
   exact codes unvalidated, D9) — do not string-match error text.
5. Parse `QG` by **bitmask**, never equality — the RB5/RB2 bits follow
   external wiring (E2§QG, E2§Initial I/O; DEC19).

**legacy:**

1. Uniform `\r\n`; every response is `OK\r\n`, `unknown CMD\r\n`, the
   version line — or **nothing** (silence cases, §5.2). Wait-for-`OK` loops
   need a timeout.
2. Back-to-back double responses exist (`SP,2` →
   `unknown CMD\r\nOK\r\n`, §3.3) — do not assume one line per command.
3. The writer **must always append `\r`** (LF-only never executes, SC:80,117).
4. Case-sensitive: send exact registered spellings (`v`, `EM`, …).
5. Never write into the post-ACK delay windows (§3.3, §3.4, §3.6) — the
   64-byte RX buffer overflows silently and starves stepping (EP§9).

**eieiai:** uniform `\r\n` + `OK\r\n`, except `v`/`V` (version line only). One
uniform error line. Case-insensitive. `{`-prefixed lines are a different
channel (PP§5.7).

### 2.4 FIFO capacities and flow control (feeds issue 018)

- **ebb:** never more than 2 motion commands in flight beyond the executing
  one (the 3-in-flight cap is structural, §3.7); poll `QM`/`QG` (E2§QM, D9).
- **legacy:** no queue and no status queries — send one move, wait for
  `OK`, pace by move duration + margin; never rely on the 64-byte RX buffer
  (EP§9, PP§6.4).
- **eieiai:** 16-action FIFO (DEC7); `QM` reports live occupancy; hosts respect
  credits. The capacity is reported via the JSON hello (DEC7).

### 2.5 DTR auto-reset and detection probing

- Opening the serial port asserts DTR → the Uno resets → **~1.5–2 s of
  bootloader silence** before `v` answers. A host must wait after open and
  re-probe; it must not treat that silence as "no device" (EP§9, verified
  for legacy). The same board-level mechanism applies to `eieiai` on Uno R3
  hardware **[derived]** — the seeds assert it only for legacy; eieiai runs on
  the same board, so detection should assume the same window.
- Probing sequence (PP§6.3): open at candidate baud rates (default 9600,
  optional 115200); send `v\r` (`V\r` for ebb); classify by the version-line
  greps (§3.1); for `eieiai`, send `{"cmd":"hello"}` and load
  capabilities; fall back to conservative EBB behavior if detection is
  ambiguous; **refuse 3.x** (§7).
- Detection cannot rely on VID/PID for legacy-class boards (EP§9); enumerate
  ports and probe with `v`.

### 2.6 Axis naming (wire-abstract)

`SM` axis arguments and the motor fields of `QM`/`QG`/`QS` are
**wire-abstract**: motor 1 / motor 2. The physical mapping is a device
property, not a wire property: legacy arg2 = **pen** axis, arg3 = **rotation**
axis (EP§4–5, ED:31-39); stock is axis1/axis2 with no documented physical
role (E2§SM); eieiai mirrors stock field order with physical mapping via
`BoardConfig` (PP§5.4, DEC1). Fixtures stay axis-abstract.

### 2.7 JSON management channel (`eieiai` only)

Lines starting `{` never reach the EBB parser (PP§5.7). The channel carries
identity, capability flags (including FIFO capacity, DEC7), telemetry,
settings (including boot pen positions, DEC17) — and **rich error
diagnostics**, which never appear in the EBB stream (DEC6). Stock EBB and
stock Eggduino never see this channel.

### 2.8 eieiai execution model (summary)

- `SM`, `SP`, `TP` **enqueue** actions (`Move`, `Pen`, `Delay`) — handlers
  never block (PP§5.2, PP§5.6; DEC4, DEC5).
- `ES` is **immediate and queue-clearing** (DEC2, PP§5.8).
- Everything else (`EM`, `SC`, `QP`, `QM`, `QG`, `QS`, `CS`, `NI`, `ND`,
  `SN`, `QN`, `SL`, `QL`, `QB`) is immediate state/config/query — no action
  types exist for them in the queue model (PP§5.2 action set:
  `Move`/`Pen`/`Delay`/`Stop`). Where a Decision is silent on timing, this
  is the derivation used and it is flagged in the command section.

---

## 3. v1 must-tier commands

### 3.1 `v` / `V` — version / identity

**Purpose.** Identity handshake; the detection probe (PP§6.3). No `OK` after
the version line on **all three** profiles.

**Syntax.** No arguments. Case handling per §2.1.

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `V\r` | `EBBv13_and_above EB Firmware Version 2.4.2\r\n` | Immediate; no `OK`; version substring varies by unit (doc-quoted example; field units run 2.6.x–2.8.x — the substring varies, the format does not) | E2§V (D9, doc-quoted) |
| ebb | `v\r` | same as `V\r` | Immediate (commands case-insensitive) | E2§Syntax (D9, synthesized) |
| legacy | `v\r` | `EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a\r\n` | Immediate; no `OK` | ED:29, FI:253-256, EP§2 |
| legacy | `V\r` | `unknown CMD\r\n` | Immediate — **LEGACY DIVERGENCE**: only lowercase `v` is registered (case-sensitive match) | FI:3, SC:99 |
| eieiai | `v\r` | `EBBv13_and_above Protocol emulated by eieiai V0.1\r\n` | Immediate; no `OK` | DEC3 + DEC24, PP§5.6 |
| eieiai | `V\r` | `EBBv13_and_above Protocol emulated by eieiai V0.1\r\n` | Immediate; no `OK` — both cases answered | DEC3 + DEC24 |

**Detection greps** (case-sensitive substrings, PP§6.3): `EB Firmware
Version` → ebb; `Eggduino-Firmware` → legacy; `eieiai` → eieiai. DEC24
(issue 044) renamed the token from DEC3's `EggDuino-NG`; the greps remain
case-sensitive substrings, so the all-lowercase `eieiai` spelling is
load-bearing. DEC3's other rules stand: no `OK` after the version line,
and both `v`/`V` answered.

**Divergences.** EIEIAI answers both `v` and `V` (legacy answers only `v`;
stock answers both). **3.x marker:** the V response format differs on 3.x —
detection must refuse (§7).

### 3.2 `EM` — Enable Motors

**Purpose.** Enable or disable stepper motor power.

**Syntax and ranges.**

- ebb: `EM,<Enable1>[,<Enable2>]` (E2§EM, D9) — each value 0–5; 0 disables,
  nonzero enables; **Enable1 (only) sets the global step mode** (1 = 1/16
  default, 2 = 1/8, 3 = 1/4, 4 = 1/2, 5 = full); Enable2 is 0/nonzero only;
  Enable2 optional up to v2.7.0 (omitted → motor 2 unchanged). The WebUI
  always sends the two-arg form on ebb.
- legacy: `EM,<0|1>` or `EM,<any>,<0|1>` (FI:175-212) — **LEGACY
  DIVERGENCE**: the two-arg form uses the **second** argument; the first is
  ignored (the "cheat", FI:199, EP§4).
- eieiai: `EM,<a>[,<b>]`, a,b ∈ 0–5 (DEC11) — 0 = disable, 1–5 = enable,
  applied to **both** axes (the CNC Shield v3 shares one enable pin);
  stock's microstep-mode meaning of values 2–5 is accepted and **documented
  as a no-op** (microstepping is jumper-fixed); one-arg form accepted;
  missing/non-numeric args → the uniform error line (DEC6); a third argument
  is outside the accepted form → uniform error line (DEC11 + DEC6); mixed
  two-arg values (e.g. `EM,1,0`) are **rejected** (DEC21) — one shared
  enable pin cannot honor per-motor enable. Accepted forms:
  `EM,0` / `EM,1` / `EM,0,0` / `EM,1,1` (values 0–5 per DEC11's no-op rule).

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `EM,1,1\r` | `OK\r\n` | FIFO-queued on ≥2.8.0, immediate on ≤2.7.0 — the field range **spans both**; fixtures must not depend on it | E2§EM (D9) |
| ebb | `EM,0,0\r` | `OK\r\n` | Same; both motors disabled (freewheel) | E2§EM (D9, doc example) |
| legacy | `EM,1\r` | `OK\r\n` | Immediate; motors on | FI:187-198 |
| legacy | `EM,0\r` | `OK\r\n` | Immediate; motors off | FI:189 |
| legacy | `EM,5,1\r` | `OK\r\n` | Immediate — **LEGACY DIVERGENCE**: second-arg-wins → motors ON despite arg1=5 | FI:200-211, FI:199, EP§4 |
| legacy | `EM,2,0\r` | `OK\r\n` | Immediate; second-arg-wins → motors OFF | FI:200-211 |
| legacy | `EM\r` | *(no bytes at all)* | Immediate — **silence case** (both if-branches false) | FI:175-212, EP§7 |
| legacy | `EM,2\r` | `unknown CMD\r\n` | Immediate; one-arg default branch (only 0/1 accepted) | FI:195-197 |
| eieiai | `EM,1,1\r` | `OK\r\n` | Immediate; both axes energized via the shared enable pin | DEC11, PP§5.2 |
| eieiai | `EM,0,0\r` | `OK\r\n` | Immediate; both axes disabled | DEC11, PP§5.8 |
| eieiai | `EM\r` | `unknown CMD\r\n` | Immediate — **EIEIAI DIVERGENCE**: never silence (contrast legacy) | DEC6 |

**Timing.** ebb: see the version-span note above — hosts send `EM` at safe
points, compatible with both behaviors (E2§EM, D9). legacy: immediate; the
parser runs between steps during motion, so `EM,0` can land mid-move —
which is exactly what the legacy stop fallback relies on (§3.9). eieiai:
immediate — no `EM` action type exists in the queue model (PP§5.2; DEC11 is
silent on timing, §2.8 derivation).

**Interactions.** ebb: since v2.6.2 **every `EM` zeroes the global step
counters** → `QS` reads `0,0` after any `EM` (E2§EM version history, D9).
**EIEIAI DIVERGENCE:** eieiai does **not** zero `QS` on `EM` (DEC23) — step
positions persist across motor enable/disable, and `CS` is the only
zeroing primitive. Pause/resume (PP§6.4) depends on this.

### 3.2b `SC` — Stepper/servo mode Configure

**Purpose.** Device configuration. For the v1 wire the pinned parameters are
the pen servo endpoints (`SC,4`/`SC,5`) plus a small accepted set.

**Units.** EBB servo units, 83.3 ns each, on every profile that accepts 4/5
(E2§S2/§SC).

**Scenario rule (DEC8).** Fixtures never rely on reset defaults — every
scenario sends explicit `SC,4`/`SC,5` before `SP`. Hosts should do the same.

**Syntax and ranges.**

- ebb: E2§SC documents a broad parameter set (spanning 1–13, including the
  `SC,10/11/12` pen-slew group referenced by E2§SP). v1 pins only: param 4 =
  *servo_min* = **pen up**, param 5 = *servo_max* = **pen down** (official
  polarity) (E2§SC, D9).
- legacy: params 4/5 (**inverted**, below), 6/7 (accepted, ignored), 11/12
  (stored, currently unused) (FI:225-246).
- eieiai: accepted set = {4 (**pen-up**), 5 (**pen-down**), 6, 7 (OK-ignored),
  11, 12 (stored-unused, documented)}; **all other params → the uniform
  error line** (DEC8) — including stock's slew param `SC,10` (**EIEIAI
  DIVERGENCE** from stock's accepted set). Ranges: `SC,4/5` value 1–65535,
  `SC,11/12` value 0–65535; out-of-range → uniform error line (DEC15).

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SC,4,8000\r` | `OK\r\n` | Immediate; param 4 = *servo_min* = pen up | E2§SC (D9, doc-quoted) |
| ebb | `SC,5,16000\r` | `OK\r\n` | Immediate; param 5 = *servo_max* = pen down | E2§SC (D9, synthesized) |
| legacy | `SC,5,13000\r` | `OK\r\n` | Immediate — **LEGACY DIVERGENCE**: param 5 sets pen-**UP** (stock: pen-down); `penUpPos = (int)((13000-6000)/133.3) = 52°` | FI:231, EP§4 |
| legacy | `SC,4,14000\r` | `OK\r\n` | Immediate — param 4 sets pen-**DOWN** (stock: pen-up); `penDownPos = (int)((14000-6000)/133.3) = 60°` | FI:227, EP§4 |
| legacy | `SC,6,1\r` | `OK\r\n` | Immediate; accepted, ignored | FI:235-237 |
| legacy | `SC,7,1\r` | `OK\r\n` | Immediate; accepted, ignored | FI:238-240 |
| legacy | `SC,11,50\r` | `OK\r\n` | Immediate; stored, currently unused | FI:241-243, EP§4 |
| legacy | `SC,12,50\r` | `OK\r\n` | Immediate; stored, currently unused | FI:244-246 |
| legacy | `SC,4\r` | *(no bytes at all)* | Immediate — **silence case** (value missing; outer condition false) | FI:225, EP§7 |
| legacy | `SC,9,100\r` | `unknown CMD\r\n` | Immediate; unknown param | FI:247-248 |
| eieiai | `SC,4,12000\r` | `OK\r\n` | Immediate; pen-**up** position in EBB servo units, official polarity (mirrors stock param meaning) | DEC8, PP§5.6 |
| eieiai | `SC,5,16000\r` | `OK\r\n` | Immediate; pen-**down** position | DEC8 |
| eieiai | `SC,6,1\r` | `OK\r\n` | Immediate; OK-ignored | DEC8 |
| eieiai | `SC,7,1\r` | `OK\r\n` | Immediate; OK-ignored | DEC8 |
| eieiai | `SC,11,50\r` | `OK\r\n` | Immediate; stored-unused, documented | DEC8 |
| eieiai | `SC,12,50\r` | `OK\r\n` | Immediate; stored-unused, documented | DEC8 |
| eieiai | `SC,4\r` | `unknown CMD\r\n` | Immediate — **EIEIAI DIVERGENCE**: never silence (contrast legacy) | DEC6 |
| eieiai | `SC,1,1\r`, `SC,2,0\r`, `SC,8,8\r`, `SC,9,3\r`, `SC,13,1\r`, `SC,0,0\r`, `SC,255,0\r` | `unknown CMD\r\n` (each) | Immediate; params outside the accepted set | DEC8 + DEC6 |

**Reset-default conflict (inline, per DEC8).** E2§SC/§SP state boot defaults
*servo_min* = 12000 (1.0 ms) / *servo_max* = 16000 (1.33 ms); the same
page's FAQ (A1) says 16000/20000; the v3.0 page changed them again
(22565/15302). Internal contradiction, unvalidatable (D9). **No fixture or
host flow relies on any default** (DEC8).

**Interaction (legacy).** After `SC,5` redefines `penUpPos`, the
`penState==penUpPos` comparisons go stale — `QP` can report `0` while the pen
is physically up at the old angle, and `TP` can flip to pen-down regardless.
**Hosts must re-issue `SP` after any `SC,5`** (FI:22-30, FI:165-173, EP§9).

### 3.3 `SP` — Set Pen State

**Purpose.** Move the pen to the up or down endpoint, with an optional
settle duration.

**Polarity — the headline divergence.** Official EBB: `SP,1` = pen **up**
(move to *servo_min*), `SP,0` = pen **down** (*servo_max*) (E2§SP).
**LEGACY DIVERGENCE**: inverted — `SP,0` = pen up, `SP,1` = pen down
(FI:118-125, EP§4, PP App. A). EIEIAI follows official polarity; the mechanical
servo invert is a firmware config flag (JSON channel), never a wire behavior
(PP§5.6).

**Syntax and ranges.**

- ebb: `SP,<0|1>[,<durationMs>[,<portBpin>]]` — duration omitted → 0 ms
  internal delay; `portBpin` optional since v2.1.1 (E2§SP, D9). The WebUI
  never sends `portBpin`.
- legacy: `SP,<0|1>[,<delayMs>]` — delay omitted → **500 ms default**;
  unconditional post-ACK `delay(arg)` with serial unserviced (EP§9).
- eieiai: `SP,<0|1>[,<durationMs>]` — a third argument (stock's `portBpin`) is
  **rejected** (DEC12). Duration omitted → no settle action is enqueued
  (mirrors stock's 0 ms rule; §2.8 derivation). Duration range **frozen at
  1–65535 ms** (DEC20, mirroring DEC5's `SM` window); out-of-range → the
  uniform error line (DEC6 pattern).

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SP,1\r` | `OK\r\n` | FIFO-queued; ACK on queueing; duration omitted → 0 ms internal delay | E2§SP (D9) |
| ebb | `SP,0,300\r` | `OK\r\n` | FIFO-queued; pen down; 300 ms elapse between pen-move start and the next command | E2§SP (D9) |
| legacy | `SP,0\r` | `OK\r\n` | Pen **up** (inverted). Pre-ACK block on the current move, then servo write, then `OK`, then a **500 ms post-ACK delay with serial unserviced** | FI:118-121, FI:139-142, EP§5/§9 |
| legacy | `SP,1,300\r` | `OK\r\n` | Pen down. Pre-ACK block, servo write, `OK`, then `delay(300)` unserviced | FI:123-137 |
| legacy | `SP,2\r` | `unknown CMD\r\nOK\r\n` | **Byte-exact double response** (error, then `OK`), then 500 ms unserviced delay — the invalid-value path falls through to the ACK branch | FI:128-141, EP§7 |
| legacy | `SP\r` | `unknown CMD\r\n` | Immediate error (no args) | FI:144-145 |
| eieiai | `SP,1\r` | `OK\r\n` | **Queued** pen-up action; ACK on enqueue; no host-visible dead time | PP§5.6, PP§5.2 |
| eieiai | `SP,0,300\r` | `OK\r\n` | Queued pen-down + 300 ms settle delay inside the queue | PP§5.6 |
| eieiai | `SP,2\r` | `unknown CMD\r\n` | Immediate — **EIEIAI DIVERGENCE**: single error line, never the legacy double response | DEC6 |
| eieiai | `SP\r` | `unknown CMD\r\n` | Immediate — missing arg rejected, never silence | DEC6 |
| eieiai | `SP,1,300,11\r` | `unknown CMD\r\n` | Immediate — extra arg (`portBpin`) rejected | DEC12 + DEC6 |

**Duration semantics.** Stock/EIEIAI: an intentional delay between pen-move
start and the next command — **not pen speed** (pen slew is `SC,10/11/12` on
stock, E2§SP). Legacy: unconditional post-ACK `delay(arg)` — 500 ms default
— during which serial is unserviced (EP§9).

**Timing.** ebb: FIFO-queued, ACK on queueing. legacy: pre-ACK block on the
current move (`moveToDestination()`), servo write, `OK`, then the dead
window — never write into it (§2.3). eieiai: queued `Pen` action, ACK on
enqueue, settle delay runs inside the queue; pen changes cannot race motion
(PP§5.6).

### 3.4 `TP` — Toggle Pen

**Purpose.** Toggle the pen to the opposite state; optional settle duration.

**Syntax.** `TP[,<durationMs>]` on all profiles; duration follows the `SP`
duration rule per profile (ebb: delay before next command; legacy: post-ACK
`delay`, 500 ms default; eieiai: settle inside the queue, range frozen with
`SP`'s — 1–65535 ms, DEC20).

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `TP\r` | `OK\r\n` | **Immediate** (v2.x); boot pen up → toggles down; duration omitted → 0 ms | E2§TP (D9) |
| ebb | `TP,300\r` | `OK\r\n` | Immediate toggle; 300 ms before the next command | E2§TP (D9) |
| legacy | `TP\r` | `OK\r\n` | Toggle (`penState==penUpPos` → down, else up); pre-ACK block on the current move; `OK`; then a **500 ms post-ACK delay unserviced** | FI:148-173, EP§9 |
| legacy | `TP,300\r` | `OK\r\n` | Toggle, `OK`, then `delay(300)` unserviced | FI:155-162 |
| eieiai | `TP\r` | `OK\r\n` | **Queued** (DEC4); ACK on enqueue; no host-visible dead time | DEC4, PP§5.6 |
| eieiai | `TP,300\r` | `OK\r\n` | Queued toggle + 300 ms settle in the queue | DEC4 |

**Timing divergence (DEC4).** `ebb` = immediate, doc-exact for v2.x — the
WebUI only sends pen commands at safe points and prefers `SP`. `eieiai` =
queued. **EIEIAI DIVERGENCE** vs ebb v2.x: eieiai deliberately adopts the
queueing stock itself moved to on 3.0+ (§7) so pen changes cannot race
motion.

**Legacy quirk.** The toggle compares `penState==penUpPos`, so it goes
stale after `SC,5` (§3.2b) — re-issue `SP` after any `SC,5` (EP§9).

### 3.5 `QP` — Query Pen

**Purpose.** Query the commanded pen state. `1` = up, `0` = down on **all**
profiles. Immediate everywhere.

**Syntax.** `QP`, no arguments.

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QP\r` | `1\n\rOK\r\n` (boot: pen up) | Immediate; **data line ends LF-CR** | E2§QP (D9, doc-quoted `1<NL><CR>OK<CR><NL>`) |
| ebb | `QP\r` (pen down) | `0\n\rOK\r\n` | Immediate | E2§QP (D9, synthesized) |
| legacy | `QP\r` | `1\r\nOK\r\n` (boot) | Immediate; `penState==penUpPos` compare — **stale after `SC,5`** | FI:22-30 |
| eieiai | `QP\r` (boot) | `1\r\nOK\r\n` | Immediate; commanded state of the most recent **started** pen action | DEC14, mirror of E2§QP |
| eieiai | `QP\r` right after a queued-but-not-started `SP,0\r` | `1\r\nOK\r\n` (still up) | Immediate | DEC14 |

**Reflection rule (ebb and eieiai).** Stock: "If a pen up/down command is pending
in the FIFO, it will only report the new state of the pen after the pen move
has been started." (E2§QP, D9). EIEIAI mirrors this exactly (DEC14): `QP`
reflects a **started** pen action, never a merely queued one.

**Legacy divergence.** `QP` compares `penState==penUpPos`, so after `SC,5`
redefines `penUpPos` it can report `0` while the pen is physically up —
re-issue `SP` after any `SC,5` (FI:22-30, EP§9).

### 3.6 `SM` — Stepper Move

**Purpose.** Constant-velocity coordinated two-axis move — the plotting
workhorse — and the delay primitive (both steps zero = pure delay).

**Syntax and ranges.**

- ebb: `SM,<durationMs>,<AxisSteps1>[,<AxisSteps2>]` (E2§SM, D9) — duration
  1–16,777,215 ms; steps ±16,777,215 (24-bit); `AxisSteps2` optional → 0;
  speed window 1.31–25,000 steps/s — violations error out and **the move is
  not executed** (since v2.2.8); pre-2.2.5 firmware was 16-bit (do not
  back-port fixtures).
- legacy: `SM,<durationMs>,<penSteps>,<rotSteps>` — arg2 = pen axis, arg3 =
  rotation axis (§2.6). Parsed with `atoi` into 16-bit `int`/`uint16_t` —
  **no validation**, non-numeric → 0; host-side limits: |steps| ≤ 32,767 per
  axis, duration ≤ 65,535 (EP§9). Over-speed is **silently stretched**
  (below).
- eieiai: `SM,<durationMs>,<axis1>[,<axis2>]` (DEC5) — duration **1–65,535 ms**;
  steps **±16,777,215** ("stock's proven bound"); `axis2` optional → 0.
  Out-of-range, missing, malformed, or extra arguments → the uniform error
  line — **rejected, never silently clamped**, never `atoi`-to-zero (DEC5 +
  DEC6 + DEC12). The v3.0-only `clear` fourth arg is **rejected** (DEC5 +
  DEC12). Step-rate ceiling: **deferred to the M1 motion model** (DEC13) —
  no v1 fixture assumes an over-rate `SM` on eieiai.

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SM,1000,250,-766\r` | `OK\r\n` | FIFO-queued; ACK on queueing; constant velocity; steps quantized to the 25 kHz ISR tick | E2§SM (D9, doc-quoted) |
| ebb | `SM,1000,250\r` | `OK\r\n` | One-axis form: AxisSteps2 optional → 0 | E2§SM (D9) |
| ebb | `SM,500,0,0\r` | `OK\r\n` | **Delay form**: both steps zero → 500 ms delay in the FIFO | E2§SM (D9) |
| ebb | `SM,1000,16777215,0\r` | `OK\r\n` | Accept at the 24-bit step bound (16,777.215 steps/s — inside the 1.31–25,000 steps/s window) | E2§SM (D9, synthesized) |
| ebb | `SM,1000,16777216,0\r` | `!6 Err:Invalid parameter value\r\n` family — **bytes UBW-derived; undocumented in E2 (D9)**; move not executed | Rejected (too large); error printed since v2.2.8 | E2§SM version history + UBW |
| ebb | `SM,0,100,100\r` | error line (same family, D9) | Rejected — duration 0 is invalid | E2§SM (D9) |
| legacy | `SM,1000,0,-200\r` | `OK\r\n` | **Blocks on the previous move before ACK; ACK precedes the new motion** (stepping runs in `loop()`) | FI:85-105, EP§5/§6, HF:83-131; rotation axis = arg3 |
| legacy | `SM,1000,400,0\r` | `OK\r\n` | Same; pen axis = arg2 | FI:85-105, EP§4-5 |
| legacy | `SM,500,0,0\r` | `OK\r\n` | **ACK, then `delay(500)` with serial unserviced** — a dead window | FI:99-102, EP§9 |
| legacy | `SM,100,0,4000\r` | `OK\r\n` | **Over-speed silent stretch**: commanded 40,000 steps/s → clamped to 2,000 → motion lasts ~2,000 ms, not 100 ms | HF:10-13, AS:289-293, EP§5/§9 |
| legacy | `SM,1000\r` | `unknown CMD\r\n` | Immediate; missing step args → `parseSMArgs` fails | FI:92-95, HF:61-81 |
| eieiai | `SM,1000,400,-766\r` | `OK\r\n` | **Queued; ACK on enqueue; handler never blocks**; Bresenham across both axes during execution | DEC5, PP§5.2/§5.3, AGENTS.md |
| eieiai | `SM,1000,400\r` | `OK\r\n` | One-axis form: axis2 optional → 0 | DEC5 |
| eieiai | `SM,500,0,0\r` | `OK\r\n` | Enqueued `Delay(500 ms)` action; parser stays live (contrast legacy) | DEC5 + PP§5.2 |
| eieiai | `SM,65535,400,0\r` | `OK\r\n` | Accept at the duration max | DEC5 |
| eieiai | `SM,1000,16777215,0\r` | `OK\r\n` | Accept at the +step bound | DEC5 |
| eieiai | `SM,1000,-16777215,0\r` | `OK\r\n` | Accept at the −step bound | DEC5 |
| eieiai | `SM,65536,400,0\r` | `unknown CMD\r\n` | Rejected — duration out of range, never clamped | DEC5 + DEC6 |
| eieiai | `SM,0,400,0\r` | `unknown CMD\r\n` | Rejected — duration 0 | DEC5 + DEC6 |
| eieiai | `SM,1000,16777216,0\r` | `unknown CMD\r\n` | Rejected — above the +step bound | DEC5 + DEC6 |
| eieiai | `SM,1000,-16777216,0\r` | `unknown CMD\r\n` | Rejected — below the −step bound | DEC5 + DEC6 |
| eieiai | `SM,1000\r` | `unknown CMD\r\n` | Rejected — missing args, **never silence** | DEC6 |
| eieiai | `SM,1000,abc,5\r` | `unknown CMD\r\n` | Rejected — malformed numeric, **no `atoi`-to-zero fudge** | DEC6 |
| eieiai | `SM,1000,400,100,1\r` | `unknown CMD\r\n` | Rejected — extra arg; the v3.0-only `clear` is dropped (strict reading, DEC12) | DEC5 + DEC6 + DEC12 |

**Timing.** ebb: ACK on queueing (FIFO); the host chunks paths for
acceleration — each segment executes exactly, at constant velocity. legacy:
the handler blocks on the previous move **before** ACK; `OK` precedes the
new motion; stepping happens asynchronously in `loop()` (EP§5/§6). Dead
windows with serial unserviced: the zero-step `delay(duration)`, and all
`SP`/`TP` post-ACK delays — never write into them (EP§9). eieiai: ACK on
enqueue; the handler never blocks; the queue drains under the motion model
(PP§5.2/§5.3).

**Divergences.** Legacy axis order (pen/rotation) vs stock/eieiai
motor-1/motor-2 (§2.6); legacy 16-bit `atoi` with silent over-speed stretch
vs stock's hard error window vs eieiai's frozen count bound with no v1 rate
ceiling (DEC13); eieiai's duration cap (65,535) is **narrower** than stock's
(16,777,215) — **EIEIAI DIVERGENCE**.

**3.x marker.** The `clear` fourth arg exists only on 3.x (§7).

### 3.7 `QM` — Query Motors

**Purpose.** Motion and queue status. Fields on every profile that answers:
`CommandStatus` (nonzero = any motion command executing), `Motor1Status` /
`Motor2Status` (1 = moving, 0 = idle), `FIFOStatus` (nonzero = queue not
empty) (E2§QM).

**Syntax.** `QM`, no arguments; immediate where implemented.

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QM\r` (idle) | `QM,0,0,0,0\n\r` | Immediate; **no `OK`**; data line is `QM,`-prefixed and **ends LF-CR** | E2§QM (D9, synthesized from documented format) |
| ebb | `QM\r` mid two-axis move, queue empty | `QM,1,1,1,0\n\r` | Immediate; no `OK` | E2§QM (D9, synthesized) |
| legacy | `QM\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** (not registered) | FI:3-18, FI:258-260, HF:37-39 |
| eieiai | `QM\r` (idle) | `QM,0,0,0,0\r\nOK\r\n` | Immediate; live queue state; field content mirrors stock, framing uniform | DEC1 + DEC7 |
| eieiai | `QM\r` while a two-axis SM executes, 2 SMs queued | `QM,1,1,1,1\r\nOK\r\n` | Immediate | DEC1 + DEC7 (synthesized scenario) |

**EIEIAI framing divergence:** the data line keeps stock's `QM,` prefix and
field order (DEC1) but ends `\r\n` and **does** append `OK\r\n` (unlike
stock's bare, LF-CR form). The WebUI tolerates both (§2.3).

**Flow control (feeds issue 018).** Stock: only **three** motion commands
can be executing/queued — 1 executing + 1 in the 1-deep FIFO + 1 stuck in
the USB command processor; once filled, the whole USB command processor
blocks until the FIFO drains (E2§QM, D9). Host rule for `ebb`: never more
than 2 motion commands in flight beyond the executing one; poll `QM`/`QG`.
Legacy: no queue and no `QM` — one move at a time, wait `OK`, pace by
duration + margin (EP§9, PP§6.4). EIEIAI: 16-action FIFO (DEC7); `QM` reports
live occupancy; hosts respect credits.

### 3.8 `QG` — Query General

**Purpose.** One-byte status snapshot. The reply is one hexadecimal byte,
uppercase, two characters, no prefix (E2§QG example `3E`).

**Bit table** (v2.x meanings, mirrored by eieiai per DEC1):

| Bit | 7 | 6 | 5 | 4 | 3 | 2 | 1 | 0 |
|---|---|---|---|---|---|---|---|---|
| Name | RB5 | RB2 | PRG | PEN | CMD | MTR1 | MTR2 | FIFO |
| Meaning | GPIO RB5 | GPIO RB2 | PRG pressed since last `QB`/`QG` | 1 = pen up | command executing | motor 1 moving | motor 2 moving | queue not empty |

**Syntax.** `QG`, no arguments; immediate where implemented.

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QG\r` (boot) | `D0\r\n` (RB5=RB2=1 pull-ups, PRG=0, PEN=1 up, CMD/MTR1/MTR2/FIFO=0) | Immediate; **no `OK`** | E2§QG + E2§Initial I/O (D9, synthesized; DEC19 precondition: nothing attached to B2/B5) |
| ebb | `QG\r` (doc scenario) | `3E\r\n` — "RB5 and RB2 are low, the PRG button has been pressed, the pen is down, a command is being executed, Motor 1 and Motor 2 are moving, and the FIFO motion queue is empty" | Immediate; no `OK` | E2§QG (D9, doc-quoted example packet) |
| legacy | `QG\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| eieiai | `QG\r` (boot) | `10\r\nOK\r\n` (PEN=1; RB5/RB2/PRG read 0 — no such hardware) | Immediate | DEC1 |
| eieiai | `QG\r` mid two-axis move, 2 queued, pen up | `1F\r\nOK\r\n` (PEN+CMD+MTR1+MTR2+FIFO) | Immediate | DEC1 (synthesized scenario) |

**PEN-bit correction note (D9).** E2§QG version history records a corrected
definition of the PEN bit; this matrix uses the corrected one (**1 = up**),
matching `QP`. The doc-quoted `3E` example packet encodes its "pen down"
scenario under the **pre-correction** polarity — under the corrected table
the same physical state reads `2E`. Kept byte-for-byte doc-exact per DEC1;
inert in practice because the WebUI **masks bits and never
equality-compares** (DEC19).

**WebUI rules.** Parse by bitmask, never equality — ebb's RB5/RB2 bits
follow external wiring (§2.3). The boot-byte `D0` fixture requires nothing
attached to B2/B5 (DEC19).

### 3.9 `ES` — E Stop

**Purpose.** Abort the executing move and clear queued motion. On `eieiai` this
is a **safety invariant**: immediate and queue-clearing (PP§5.8, DEC2).

**Syntax.** ebb: `ES` or `ES,1` (v2.8.0+ only, see below). legacy: not
registered — the stop fallback is `EM,0` (DEC2 encodes the fallback in the
fixture). eieiai: `ES` only — `ES,1` is rejected (DEC2 + DEC12).

**Byte-exact examples.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `ES\r` (idle) | `0,0,0,0,0\n\rOK\r\n` | Immediate; aborts the in-progress SM, deletes queued SMs from the FIFO, **motors stay energized**; data line ends LF-CR | E2§ES (D9, doc-quoted) |
| ebb | `ES\r` (mid-move) | `1,50,1200,18634,9848\n\rOK\r\n` | Immediate; fields: interrupted, fifo_steps1, fifo_steps2 (24-bit unsigned), steps_rem1, steps_rem2 | E2§ES (D9, doc-quoted) |
| ebb | `ES,1\r` | same five values + motors disabled — **v2.8.0+ only**; the WebUI sends bare `ES` on ebb (the field range includes 2.6.x) | Immediate | E2§ES (D9) |
| legacy | `ES\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| legacy | `EM,0\r` (the stop fallback, sent right after) | `OK\r\n` | Motors disabled. **A legacy stop cannot interrupt the in-flight move:** `EM,0` is parsed between steps during motion (motors cut, stepping state continues), but during the pre-ACK `moveToDestination()` wait and all post-ACK `delay()` windows serial is unserviced, so it lands only after those | DEC2 (fallback encoding), FI:175-212, ED:94-97, EP§9 |
| eieiai | `ES\r` (idle) | `0,0,0,0,0\r\nOK\r\n` | **Immediate and queue-clearing** (safety invariant); five values mirror v2.x field order, framing uniform | DEC2, PP§5.8 |
| eieiai | `ES\r` (worked mid-move scenario) | `1,30000,30000,50000,50000\r\nOK\r\n` | Immediate. Preconditions (sim-time controlled): executing `SM,60000,60000,-60000` stopped at t=10 s of 60 s (10,000 of 60,000 steps done per axis → 50,000 remaining each); two queued `SM,60000,30000,0` + `SM,60000,0,30000` (fifo 30,000 per axis) — all cleared | DEC2 (synthesized; issue 003 pins the time point) |
| eieiai | `ES,1\r` | `unknown CMD\r\n` | Rejected — `DisableMotors` arg dropped in v1 → malformed | DEC2 + DEC12 + DEC6 |

**Field semantics (all five-value rows).** `<interrupted>` = a motion
command was executing; `<fifo1>/<fifo2>` = per-axis steps summed across the
cleared queued moves; `<rem1>/<rem2>` = per-axis steps remaining in the
interrupted executing move.

**Version note (ebb).** The five-value form is v2.2.9+; `ES` in
v2.2.7–v2.2.8 returned a single value (E2§ES version history). The field
range 2.6.x–2.8.x (PP§4) is safely five-value — do not back-port this
fixture to older firmware.

**Frozen (DEC22, eieiai).** Motor power state after `ES`: **unchanged** — eieiai
mirrors stock (motors stay as they were). This is a deliberate divergence
from the disconnect-timeout rule (PP§5.8), which governs host *absence*,
not a host-commanded stop; the WebUI's stop flow may follow with `EM,0`
when the user wants freewheel. Consistent with DEC2 dropping the
`DisableMotors` arg.

---

## 4. v1 should-tier commands

### 4.1 `QS` — Query Step position

**Purpose.** Global step positions, `int32` per axis — the pause/resume
primitive (PP§6.4).

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QS\r` | `1421,-429\n\rOK\r\n` | Immediate; snapshot accurate at the query instant but changes as steps land — poll after motion completes; **data line ends LF-CR** | E2§QS (D9, doc-quoted; scenario preconditions pinned in issue 003) |
| ebb | `QS\r` after boot, any `EM` (v2.6.2+), or `CS` | `0,0\n\rOK\r\n` | Immediate | E2§QS + E2§EM (D9, synthesized) |
| legacy | `QS\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| eieiai | `QS\r` (boot) | `0,0\r\nOK\r\n` | Immediate; int32 positions | DEC18, PP§5.6 |
| eieiai | `QS\r` after `CS\r` + completed `SM,1000,400,-766\r` | `400,-766\r\nOK\r\n` | Immediate | PP§5.6 (synthesized) |

**Interaction.** ebb: every `EM` zeroes `QS` since v2.6.2 (§3.2). eieiai:
`EM` does **not** zero `QS` (DEC23; §3.2).

### 4.2 `CS` — Clear Step position

**Purpose.** Zero both global step counters — the resume-half of
pause/resume.

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `CS\r` | `OK\r\n` | Immediate; zeroes both global step positions; added v2.4.3 | E2§CS (D9) |
| legacy | `CS\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| eieiai | `CS\r` | `OK\r\n` | Immediate; a following `QS\r` → `0,0\r\nOK\r\n` | PP§5.6 (pause/resume support) |

### 4.3 `NI` — Node count Increment / 4.4 `ND` — Node count Decrement

**Purpose.** Adjust the host-visible node counter. The three-way divergence
fixture (after `SN,5`, then `NI`, then `QN`):

| Profile | `NI\r` reply | `QN\r` reply after `SN,5; NI` | Why | Sources |
|---|---|---|---|---|
| ebb | `OK\r\n` | `6\r\nOK\r\n` | Intended 32-bit increment | E2§NI/QN (D9) |
| legacy | `OK\r\n` | `5\r\nOK\r\n` | **LEGACY DIVERGENCE — bug: `nodeCount=nodeCount++` is a no-op**; reproduced only by `legacy-sim` | FI:75-77, EP§4, DEC9 |
| eieiai | `OK\r\n` | `6\r\nOK\r\n` | Intended 32-bit increment | DEC9 |

Mirror table for `ND` (after `SN,5; ND`): ebb → `QN` = `4\r\nOK\r\n`;
legacy → `5\r\nOK\r\n`; eieiai → `4\r\nOK\r\n`. Both commands are immediate on
all profiles. Legacy `NI`/`ND` still ACK (`OK\r\n`) despite being no-ops
(FI:75-83). EIEIAI implements the **intended** behavior (DEC9) — the legacy bug
must not be ported to the firmware or `eieiai-sim`.

### 4.5 `SN` — Set Node count

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SN,123456789\r` | `OK\r\n` | Immediate; unsigned 32-bit | E2§SN (D9, doc-quoted) |
| legacy | `SN,42\r` | `OK\r\n` | Immediate | FI:62-73 |
| legacy | `SN\r` | `unknown CMD\r\n` | Immediate; missing arg | FI:70-72 |
| legacy | `SN,abc\r` | `OK\r\n` — with nodeCount=0 (`atoi` → 0, silently accepted) | Immediate — the `atoi` silence behavior EIEIAI must not copy | FI:67-68, EP§7 |
| eieiai | `SN,42\r` | `OK\r\n` | Immediate; 32-bit | DEC9 |
| eieiai | `SN,4294967295\r` | `OK\r\n` | Accept at the u32 bound | DEC9 (synthesized) |
| eieiai | `SN,4294967296\r` | `unknown CMD\r\n` | Rejected — out of range | DEC9 + DEC6 |
| eieiai | `SN,-1\r` | `unknown CMD\r\n` | Rejected — the counter is unsigned | DEC9 + DEC6 |
| eieiai | `SN,abc\r` | `unknown CMD\r\n` | Rejected — malformed, **no `atoi`-to-zero fudge** | DEC6 |

### 4.6 `QN` — Query Node count

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QN\r` | `1234567890\r\nOK\r\n` | Immediate; **data line ends CR-LF** (unlike QP/QS) | E2§QN (D9, doc-quoted; scenario precondition — the prior `SN` — pinned in issue 003) |
| legacy | `QN\r` (boot) | `0\r\nOK\r\n` | Immediate; `nodeCount` inits 0 | FI:56-59, ED:79 |
| eieiai | `QN\r` (boot) | `0\r\nOK\r\n` | Immediate | DEC9 |

### 4.7 `SL` — Set Layer

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SL,4\r` | `OK\r\n` | Immediate; range 0–127 | E2§SL (D9, doc-quoted) |
| legacy | `SL,4\r` | `OK\r\n` | Immediate | FI:43-54 |
| legacy | `SL,999\r` | `OK\r\n` | Immediate — **LEGACY DIVERGENCE**: unrestricted `atoi` (stock caps at 127); `layer` is a 16-bit `unsigned int` | FI:48-49, ED:80 |
| legacy | `SL\r` | `unknown CMD\r\n` | Immediate; missing arg | FI:52-53 |
| eieiai | `SL,4\r` | `OK\r\n` | Immediate | DEC10 |
| eieiai | `SL,127\r` | `OK\r\n` | Accept at the bound | DEC10 |
| eieiai | `SL,128\r` | `unknown CMD\r\n` | Rejected — out of the stock range | DEC10 + DEC6 |
| eieiai | `SL,-1\r` | `unknown CMD\r\n` | Rejected | DEC10 + DEC6 |

### 4.8 `QL` — Query Layer

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QL\r` (after `SL,4`) | `4\r\nOK\r\n` | Immediate; **data line ends CR-LF** | E2§QL (D9, doc-quoted) |
| legacy | `QL\r` (after `SL,4`) | `4\r\nOK\r\n` | Immediate | FI:38-41 |
| legacy | `QL\r` (after `SL,999`) | `999\r\nOK\r\n` | Immediate — demonstrates the unrestricted range | FI:38-41 |
| eieiai | `QL\r` (after `SL,4`) | `4\r\nOK\r\n` | Immediate | mirrors |

### 4.9 `QB` — Query Button

**Purpose.** PRG-button query with pressed-since-last-query semantics on
stock; kept in v1 for 2.x-era host compatibility.

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QB\r` (no press since last `QB`) | `0\r\nOK\r\n` | Immediate; **data line ends CR-LF** | E2§QB (D9) |
| ebb | `QB\r` (PRG pressed since last query) | `1\r\nOK\r\n` | Immediate | E2§QB (D9) |
| legacy | `QB\r` | `0\r\nOK\r\n` — **always** on stock builds: buttons are compiled out by default (pin conflict with the rotation step pin); the clear-after-read at FI:35 is moot | Immediate | FI:32-36, ED:45-47, EP§7/§9 |
| eieiai | `QB\r` | `0\r\nOK\r\n` — **always-0 query** kept for host compatibility | Immediate | DEC9 |

**3.x marker:** `QB` is deprecated in favor of `QG` on 3.x (§7).

---

## 5. Error behavior

### 5.1 ebb — the `!` family and the classification rule

Stock errors are `!<n> Err:<text>\r\n` — a UBW-derived format; E2§Introduction
delegates the error style there, and **the exact EBB codes/text are
undocumented (D9)**. The UBW code list, for context only: `!4` missing
parameter, `!6` invalid parameter value, `!7` extra parameter, `!8` unknown
command.

**Classification rule (normative for hosts and `ebb-sim`): any line whose
first byte is `!` is an error.** Never string-match the text; any real
mapping stays compatible (§2.3).

Pinned examples (N14–N16 in the annex):

- `ZZ\r` → `!8 Err:Unknown command 'ZZ'\r\n` family — family pinned via
  UBW, exact bytes undocumented (D9).
- `SM,1000,16777216,0\r` → `!6 Err:Invalid parameter value\r\n` family
  (D9); the move is not executed.
- `SM,0,100,100\r` → error family (D9) — duration 0 is invalid.

**[not frozen]:** error bytes for other classes on ebb (missing args,
malformed numerics, extra args) — only the three examples above are pinned;
hosts rely on the `!`-classification rule, and the WebUI never deliberately
sends malformed commands to stock hardware.

### 5.2 legacy — error line, silence cases, fall-through

Legacy has two response primitives (HF:37-39): `OK\r\n` and
`unknown CMD\r\n`. On top of those, three malformation behaviors —
enumerated, and **none of them may be ported to eieiai** (DEC6):

1. **Silence — no bytes at all:**
   - `EM\r` (no args) — both if-branches false (FI:175-212) — annex N8.
   - `SC,4\r` (value missing) — the outer condition false (FI:225) — N9.
   Wait-for-response loops on legacy need timeouts (§2.3).
2. **Double response:** `SP,2\r` → `unknown CMD\r\nOK\r\n` — both lines, in
   that order; the error path falls through to the ACK branch, then the
   500 ms dead window follows (FI:128-141) — N10.
3. **`atoi`-to-zero silent acceptance:** non-numeric arguments become 0 and
   the command ACKs `OK` — e.g. `SN,abc\r` → `OK\r\n` with nodeCount=0
   (FI:67-68, EP§7).

Plus the structural negatives: unregistered commands → `unknown CMD\r\n`
(`QM`, `QG`, `QS`, `CS`, `ES` — N1–N5; `V` — N6; lowercase `sp` — N7), and
printable characters beyond the 63-char buffer are silently discarded while
the truncated 63-char line still executes (SC:117-126; fixture
`legacy/input-overflow.trace` pins the oracle behavior).

Registered-command count check: legacy registers exactly 16 commands —
`v, EM, SC, SP, SM, SE, TP, PO, NI, ND, SN, QN, SL, QL, QP, QB` (FI:3-18).
`QM`/`QG`/`QS`/`CS`/`ES` are **not** in that table; `SE`/`PO` are stubs
returning fake `OK` (N29).

### 5.3 eieiai — one uniform error line

`unknown CMD\r\n` — for **all** of (DEC6):

1. unknown commands (`ZZ\r` — N17);
2. known commands with **missing** args (`SM,1000\r`, `SP\r`, `SC,4\r`,
   `EM\r` — N20/N23/N24);
3. **malformed** numeric args (`SM,1000,abc,5`, `SN,abc` — no
   `atoi`-to-zero fudge — N20/N28);
4. **out-of-range** values (`SM,65536,…`, `SM,1000,16777216,…`, `SL,128`,
   `SN,-1`, … — N18/N19/N27/N28);
5. **extra** args beyond the accepted form (`SM,…,1`, `ES,1`, `SP,v,d,pin` —
   DEC12, N21/N26).

Never silence, never a double line, never a silent clamp. **EIEIAI deliberately
diverges from legacy's silence cases (N8/N9), double response (N10), and
`atoi` behaviors — and from ebb's `!`-family bytes.** The rationale (DEC12):
the WebUI is the only host, so strict rejection surfaces planner bugs.
Rich diagnostics live in the JSON channel (DEC6), never in the EBB stream.

### 5.4 Classification summary

| Probe class | Example | ebb | legacy | eieiai |
|---|---|---|---|---|
| Unknown command | `ZZ\r` | `!8 Err:Unknown command 'ZZ'\r\n` family (UBW-pinned, exact bytes undocumented — D9) | `unknown CMD\r\n` | `unknown CMD\r\n` |
| Missing argument | `EM\r`, `SC,4\r`, `SP\r`, `SM,1000\r`, `SN\r` | `!`-family, code not pinned (D9) | **silence** (`EM`, `SC`) / `unknown CMD\r\n` (`SP`, `SM`, `SN`) | `unknown CMD\r\n` — always |
| Malformed numeric | `SM,1000,abc,5`, `SN,abc` | `!`-family, not pinned (D9) | `atoi` → 0, command executes (`SN,abc` → `OK`, value 0) | `unknown CMD\r\n` |
| Out-of-range value | `SM,1000,16777216,0`, `SM,0,400,0`, `SL,128`, `SN,-1` | `!6 Err:Invalid parameter value\r\n` family for SM (D9); move not executed | no validation — accepted (`SL,999` → `OK`); over-speed SM **silently stretches** (§3.6) | `unknown CMD\r\n` |
| Extra argument | `SM,d,a,b,x`, `ES,1`, `SP,v,d,pin` | command-specific (`SP`'s `portBpin` is legal v2.1.1+; `ES,1` legal ≥2.8.0 only) — not pinned, do not rely | not pinned by v1 fixtures | `unknown CMD\r\n` (DEC12) |
| Invalid value with fall-through | `SP,2\r` | not pinned for 2.x (v3.0's `SP,2/3` immediate variants are out of scope) | `unknown CMD\r\nOK\r\n` — double response | `unknown CMD\r\n` — single line |

The full 29-row negative-fixture index (N1–N29) with code citations lives in
the annex §5 and feeds issue 003 directly.

---

## 6. Cross-command interactions

| Rule | Profiles | Detail |
|---|---|---|
| `EM` zeroes the global step counters → `QS` reads `0,0` after any `EM` | ebb, since v2.6.2 (E2§EM, D9) | eieiai **does not zero** (DEC23, deliberate divergence — positions persist for pause/resume; §3.2) |
| `QP`/`TP` go stale after `SC,5` | legacy only | The `penState==penUpPos` compare breaks once `penUpPos` is redefined; `QP` can report `0` with the pen up, `TP` can flip to pen-down. **Re-issue `SP` after any `SC,5`** (FI:22-30, FI:165-173, EP§9) |
| `QP` reflects the most recent **started** (not queued) pen action | ebb (E2§QP), eieiai (DEC14) | A queued-but-not-started `SP,0` leaves `QP` at `1` (§3.5) |
| Never rely on reset defaults; send explicit `SC,4`/`SC,5` before `SP` | all hosts (DEC8) | The stock docs' default conflict is marked at §3.2b |
| `SP`/`TP` duration is a settle delay, not pen slew | ebb, eieiai | Pen slew is `SC,10/11/12` on stock (E2§SP); on eieiai slew params are not in the accepted set (§3.2b) |
| Zero-step `SM` is the delay primitive | all three (semantics differ) | ebb: delay in FIFO; legacy: ACK then unserviced `delay()` (dead window); eieiai: enqueued `Delay` action, parser live (§3.6) |
| Stop paths | all three, differently | ebb `ES` (motors stay energized; `ES,1` only ≥2.8.0); legacy `EM,0` fallback — cannot interrupt the in-flight move nor land inside dead windows; eieiai `ES` — immediate, queue-clearing (§3.9) |
| Flow-control pacing | all three, differently | ebb: ≤2 queued beyond executing, poll `QM`/`QG`; legacy: one move, wait `OK`, pace by duration + margin; eieiai: 16-action credits (§2.4) |
| `QG`/`QB` interplay | ebb | The PRG bit means "pressed since the last `QB`/`QG`" (§3.8) |
| Legacy auto-enable on first move | legacy | `prepareMove()` enables motors if disabled; they stay enabled until `EM,0` or power cycle — a vanished host leaves them energized (EP§8) |

---

## 7. 3.x markers and the refusal rule

The v3.0 command-set page is **out of scope as an oracle** (source hygiene,
§1.1); it is used only to justify refusal and to mark where 3.x differs:

| Where | 3.x difference | Consequence for v1 | Source |
|---|---|---|---|
| `V` | response format differs | detection must recognize 3.x and **refuse with a clear message** (rare on EggBots; unsupported in v1) | PP§4, PP§6.3 |
| `TP` | FIFO'd on 3.0+ (immediate in v2.x) | `ebb` encodes v2.x-immediate (DEC4); `eieiai` queues regardless — eieiai's choice anticipates the 3.x semantics deliberately | DEC4 |
| `SM` | the `clear` fourth arg exists only on 3.x | dropped for eieiai v1 — **rejected** (DEC5 + DEC12); the `ebb` profile is 2.x-form only | DEC5 |
| `QB` | deprecated on 3.x in favor of `QG` | `QB` stays in the v1 should-tier for 2.x-era compat; eieiai implements it as always-0 (DEC9) | PP§4, DEC9 |
| `R` (outside v1 tiers) | the number of `OK` replies to `R` changed on 3.x | cited as the concrete example behind the refusal rule; `R` is not in the v1 set | PP§4 |

**Refusal rule (normative for detection, PP§6.3 step 6):** if a device
identifies as EBB firmware 3.x — by its version line or any unambiguous 3.x
marker — the host **stops and tells the user**. It does not guess 2.x
behavior, does not fall back silently, and does not attempt a subset
session. If detection is merely ambiguous (unknown device, garbage replies),
the host falls back to **conservative EBB behavior** (PP§6.3 step 5) —
ambiguity is not evidence of 3.x.

---

## 8. Fixture annex relationship

### 8.1 Precedence and regeneration

- `protocol/fixture-seeds.md` is the annex to this matrix: byte-exact rows,
  scenario preconditions, the N1–N29 negative index, and the source-conflict
  log. Issue 003 turns each row into a golden fixture in
  `protocol/fixtures/`; every `ebb` fixture carries the D9
  unvalidated-on-hardware flag in its metadata.
- **If this matrix and the seeds ever conflict, this matrix wins**; the
  seeds must be regenerated to match. After issue 003 lands, protocol
  behavior changes require updating this matrix and the golden fixtures
  together (AGENTS.md: fix the fixture *and* the spec together).
- The seeds' §8 "open points" are **resolved** by DEC11–DEC19; where the
  seeds still read "proposed/not frozen" (e.g. their §0.1 line-length cell),
  the Decision governs and this matrix encodes it.

### 8.2 Unfrozen-points registry (issue 003 pins each before a golden fixture exercises it)

| # | Point | Where marked | Neutral proposal (non-binding) |
|---|---|---|---|
| U1 | eieiai `SP`/`TP` duration numeric range — DEC5 pins only `SM` | §3.3, §3.4 | **Frozen by DEC20**: 1–65535 ms; out-of-range → uniform error line |
| U2 | eieiai `EM` with mixed two-arg values (`EM,1,0`) — one shared enable pin, DEC11 silent on precedence | §3.2 | **Frozen by DEC21**: rejected (uniform error line); matched pairs only |
| U3 | eieiai motor power state after `ES` — DEC2 pins shape/timing only | §3.9 | **Frozen by DEC22**: unchanged (mirrors stock; the WebUI may follow with `EM,0`) |
| U4 | eieiai `EM`→`QS` zeroing — ebb does it since v2.6.2; DEC1's mirror list does not cover interactions | §3.2, §4.1 | **Frozen by DEC23**: eieiai does **not** zero on `EM` — positions persist for pause/resume; `CS` is the only zeroing primitive |
| U5 | ebb error bytes beyond N14–N16 (missing/malformed/extra args) | §5.1 | none — rely on the `!` classification rule; never send deliberate malformations to stock hardware |
| U6 | eieiai step-rate ceiling — **deferred to M1 by DEC13**, not a gap | §3.6 | none; no v1 fixture assumes an over-rate `SM` on eieiai |

---

*End of matrix. Consumers: issue 003 → `protocol/fixtures/` (one golden
request/response pair per row above, scenario preconditions from the annex,
D9 flags on every ebb fixture); `ebb-sim`/`legacy-sim`/`eieiai-sim` → pass the
fixtures; WebUI issues 015/017/018 → framing (§2), profiles (§1.1), and flow
control (§2.4) respectively; firmware `protocol/ebb/` → the `eieiai` column of
every table.*
