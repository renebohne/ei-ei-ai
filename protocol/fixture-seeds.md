# EBB subset — fixture seeds (v1 contract)

**Status:** red-phase seed document for issue 001 (`protocol/ebb-commands.md`) and
issue 003 (`protocol/fixtures/` golden fixtures). Produced by the test engineer,
Dec 2026. This file contains no fixtures and no implementation — only the
byte-exact seeds, their timing semantics, and their sources.

**Standing flag (D9):** we own no stock EBB. **Every stock-EBB (`ebb` profile)
byte below is documentation-derived and unvalidated on hardware.** Each `ebb`
row carries a `(D9)` tag. `legacy` rows are verified against the read-only
`EggDuino/` oracle (code-line citations). `eieiai` rows are contract decisions —
ours to define — and cite the binding issue-001 Decisions.

## Legend

- **E2§X** — public *EBB Command Set, v1.8.0–v2.8.1* (`ebb2.html`), section X.
  Fetched Dec 2026. This is the stock oracle (issue dispatch notes; PROJECT_PLAN
  §4). The v3.0+ page is used **only** for "3.x would differ here" markers (§9).
- **UBW** — *UBW Firmware D v1.4.5 documentation*
  (`schmalzhaus.com/UBW/Doc/FirmwareDDocumentation_v145.html`). E2§Introduction
  states the EBB "is based on the UBW firmware… the same type of errors are
  returned" and delegates there; UBW is therefore the only public source for the
  stock error-line family.
- **EP§Y** — `EBB_PROTOCOL.md` (repo root), section Y.
- **PP§Z / D#** — `PROJECT_PLAN.md` section Z / plan decision # (e.g. D9 =
  no stock EBB owned; D11 = 9600 default, 115200 auto-detect).
- **DEC1–DEC24** — the binding Decisions (issue 001, closed: 1–10 dispatch,
  11–19 seed review, 20–23 matrix review; issue 044: DEC24 — the naming
  amendment that produced every `eieiai` in this file).
- **FI / HF / ED / SC / AS** — `EggDuino/Functions.ino` /
  `Helper_Functions.ino` / `EggDuino.ino` / `SerialCommand.cpp|.h` /
  `AccelStepper.cpp`, with line numbers (read-only oracle, verified Dec 2026).
- Byte notation: `\r` = 0x0D, `\n` = 0x0A, written explicitly in every request
  and response. Quoted `(D9)` = documentation-derived, unvalidated on hardware.

## Coverage matrix (19 commands × 3 profiles — all cells filled)

| Command | ebb (stock EBB 2.x) | legacy (Eggduino V1.6a) | eieiai (eieiai V0.1) |
|---|---|---|---|
| `v`/`V` | §3.1 | §3.1 (incl. `V` → error) | §3.1 (both cases) |
| `EM` | §3.2 (two-arg) | §3.2 (one-arg **and** two-arg) | §3.2 |
| `SC` | §3.2b | §3.2b (params 4/5 **inverted**) | §3.2b |
| `SP` | §3.3 (official polarity) | §3.3 (**inverted** polarity) | §3.3 (official) |
| `TP` | §3.4 (immediate) | §3.4 | §3.4 (queued) |
| `QP` | §3.5 | §3.5 | §3.5 |
| `SM` | §3.6 (24-bit) | §3.6 (16-bit `atoi`) | §3.6 (±16,777,215, 1–65535 ms) |
| `QM` | §3.7 (no `OK`) | §3.7 → `unknown CMD` | §3.7 |
| `QG` | §3.8 (no `OK`) | §3.8 → `unknown CMD` | §3.8 |
| `ES` | §3.9 | §3.9 → `unknown CMD` + `EM,0` fallback | §3.9 (five values) |
| `QS` | §4.1 | §4.1 → `unknown CMD` | §4.1 |
| `CS` | §4.2 | §4.2 → `unknown CMD` | §4.2 |
| `NI` | §4.3 | §4.3 (bug: no-op) | §4.3 (intended) |
| `ND` | §4.4 | §4.4 (bug: no-op) | §4.4 (intended) |
| `SN` | §4.5 | §4.5 | §4.5 |
| `QN` | §4.6 | §4.6 | §4.6 |
| `SL` | §4.7 (0–127) | §4.7 (unrestricted) | §4.7 (0–127, DEC10) |
| `QL` | §4.8 | §4.8 | §4.8 |
| `QB` | §4.9 | §4.9 (always 0) | §4.9 (always 0, DEC9) |

Negative fixtures: §5 (legacy unregistered commands, EIEIAI range/malformed
rejections, unknown-command probes for all three profiles).

---

## §0 Framing per profile

### §0.1 Summary

| Property | ebb (stock EBB 2.x) | legacy (Eggduino V1.6a) | eieiai (eieiai V0.1) |
|---|---|---|---|
| Baud | 9600 — **not stated anywhere in E2**; plan-derived (PP§11, D11) | 9600, 8N1, no flow control (ED:89, EP§1) | 9600 default, 115200 auto-detect (D11, PP§M4) |
| Command terminator | `<CR>` (UBW heritage also accepts `<LF>`/CRLF; E2§Syntax + UBW "Notes for ALL commands") | **`\r` only** — LF-only does not execute (SC:33,80,117; EP§1) | CR or LF accepted (PP§5.6) |
| Case | Commands case-insensitive (E2§Syntax) | **Case-sensitive**, exact `strncmp` match (SC:99); only `v` lowercase registered | Case-insensitive (PP§5.6); `v` and `V` both answered (DEC3) |
| Max command length | 64 chars **including** terminating CR; no whitespace inside a command (E2§Syntax, UBW) | 63 printable chars input buffer, 20-char command name, overflow silently discarded (SC.h:37-39) | Not frozen (open point §8.6); WebUI cross-profile rule: ≤63 printable chars |
| Data-line ending | **Inconsistent per command**: `\n\r` after `QP`/`QM`/`QS`/`ES` data; `\r\n` after `QB`/`QL`/`QN`/`QG`/version (E2§QP/QM/QS/ES/QB/QL/QN/QG/V) | Uniform `\r\n` (HF:33-39, FI:28,33,39,57) | Uniform `\r\n` (DEC1) |
| `OK` frame | `OK\r\n` — **except** `QM`, `QG`, `V` send **no** `OK` (E2§QM/QG/V) | `OK\r\n` always (when a response happens at all) | `OK\r\n` always, **except** `v`/`V` (version line only, DEC3) |
| Error line | `!<n> Err:<text>\r\n` family, UBW-derived (E2§Introduction delegates to UBW; exact EBB codes/text undocumented, D9) | `unknown CMD\r\n` (HF:37-39) **plus silence cases** (missing args on `EM`/`SC` — FI:175-251; EP§7) | Uniform `unknown CMD\r\n` for unknown command AND missing/malformed/out-of-range args — never silence (DEC6) |
| FIFO capacity | **3 motion commands** max in flight: 1 executing + 1 in the 1-deep FIFO + 1 stuck in the USB command processor; a 4th blocks USB (E2§QM) | **No queue.** One move at a time; wait for `OK`, then pace by move duration + margin (EP§9, PP§6.4) | **16 actions** (compile-time constant, reported via JSON hello; DEC7) |
| JSON channel | never (stock) | never (stock) | lines starting `{` are JSON, never reach the EBB parser (PP§5.7) |

### §0.2 Boot state (fixture preconditions)

- **ebb:** pen **up** — "EBB firmware resets with pen in 'up' (*servo_min*)
  state" (E2§TP); *servo_min*=12000 (1.0 ms), *servo_max*=16000 (1.33 ms) on
  reset (E2§SC, E2§SP) — **internal doc conflict, see §7.1, never relied on
  (DEC8)**. RB2/RB5 are weak-pull-up inputs → read high (E2§Initial I/O
  configuration). Motor boot state is **not documented** in E2 (gap, §7.7); no
  fixture relies on it. Global step counters 0 at boot (E2§HM context).
  All ebb boot claims (D9).
- **legacy:** motors **disabled** (enable pins driven HIGH = active-low
  disable), servo written to `penUpPos` = 52° → pen up, `penState==penUpPos`
  (HF:1-17, ED:72-78, EP§8). No watchdog, no disconnect timeout (EP§8). Port
  open asserts DTR → Uno auto-resets → ~1.5–2 s bootloader silence before `v`
  answers; re-probe after open (EP§9).
- **eieiai:** pen **up**, motors **disabled** at boot; watchdog on; disconnect
  timeout stops motion (PP§5.8 — release blockers). `QP`→`1`, `QG`→`10`,
  `QM`→all-zero, `QS`→`0,0` (proposed, §8.8).

### §0.3 Line-splitter tolerance rules (WebUI framing, issue 015)

- **ebb** — the hostile one:
  1. Split on **each** `\r` and `\n` independently (both `\n\r` and `\r\n`
     occur in one session, varying per command — §0.1). Never match on the pair.
  2. Tolerate responses that **never send `OK`**: `QM`, `QG`, `V` — a single
     data line followed by line-idle is a complete response.
  3. Tolerate the `QM,`-prefixed data line.
  4. Classify **any line starting with `!`** as an error (UBW-derived format;
     exact codes unvalidated, D9) — do not string-match error text.
  5. Parse `QG` by **bitmask**, never equality — RB5/RB2 bits depend on
     external wiring (E2§QG, E2§Initial I/O).
- **legacy:**
  1. Uniform `\r\n`; every response is `OK\r\n`, `unknown CMD\r\n`, the
     version line — or **nothing** (silence cases, §0.1). Wait-for-`OK` loops
     need a timeout.
  2. Back-to-back double responses exist (`SP,2` → `unknown CMD\r\nOK\r\n`,
     §3.3) — don't assume one line per command.
  3. The writer **must always append `\r`** (LF-only never executes, SC:80,117).
  4. Case-sensitive: send exact registered spellings (`v`, `EM`, …).
  5. Never write into the post-ACK delay windows (§6) — the 64-byte RX buffer
     overflows silently and starves stepping (EP§9).
- **eieiai:** uniform `\r\n` + `OK\r\n`, except `v`/`V` (version line only). One
  uniform error line. Case-insensitive. `{`-prefixed lines are a different
  channel (PP§5.7).

### §0.4 Axis naming note (wire-abstract)

`SM` axis arguments and the motor fields of `QM`/`QG`/`QS` are **wire-abstract**
(motor 1 / motor 2). The physical mapping is a device-profile property, not a
wire-fixture property: legacy arg2 = **pen** axis, arg3 = **rotation** (EP§4–5,
ED:31-39); stock is axis1/axis2 with no documented physical role (E2§SM); eieiai
mirrors stock field order, physical mapping via `BoardConfig` (PP§5.4, DEC1).
Fixtures below stay axis-abstract.

---

## Must-tier — identity

### §3.1 `v` / `V` — version / identity

No `OK` after the version line on **all three** profiles. Detection greps are
case-sensitive substrings (PP§6.3): `EB Firmware Version` → ebb;
`Eggduino-Firmware` → legacy; `eieiai` → eieiai (DEC3; token renamed by
DEC24, issue 044).

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `V\r` | `EBBv13_and_above EB Firmware Version 2.4.2\r\n` | Immediate; no `OK`; version varies by unit | E2§V (D9, doc-quoted example) |
| ebb | `v\r` | same as `V\r` | Immediate (commands case-insensitive) | E2§Syntax (D9, synthesized) |
| legacy | `v\r` | `EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a\r\n` | Immediate; no `OK` | ED:29, FI:253-256, EP§2 |
| legacy | `V\r` | `unknown CMD\r\n` | Immediate — **negative fixture**: `V` is not registered (only lowercase `v`) | FI:3, SC:99 |
| eieiai | `v\r` | `EBBv13_and_above Protocol emulated by eieiai V0.1\r\n` | Immediate; no `OK` | DEC3, PP§5.6 |
| eieiai | `V\r` | `EBBv13_and_above Protocol emulated by eieiai V0.1\r\n` | Immediate; no `OK` — both cases answered | DEC3 |

**3.x marker:** V response format differs on 3.x → detection must refuse 3.x
with a clear message (PP§4, PP§6.3; the v3.0 page is out of scope per source
hygiene). See §9.

---

## Must-tier — configuration

### §3.2 `EM` — Enable Motors

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `EM,1,1\r` | `OK\r\n` | FIFO-queued on ≥2.8.0, immediate on ≤2.7.0 — field range 2.6.x–2.8.x **spans both**; fixtures must not depend on it (§7.9) | E2§EM (D9) |
| ebb | `EM,0,0\r` | `OK\r\n` | Same; both motors disabled (freewheel) | E2§EM (D9, doc example) |
| legacy | `EM,1\r` | `OK\r\n` | Immediate; one-arg form: motors on | FI:187-198 |
| legacy | `EM,0\r` | `OK\r\n` | Immediate; motors off | FI:189 |
| legacy | `EM,5,1\r` | `OK\r\n` | Immediate — **two-arg form uses the SECOND argument** (first is ignored): motors ON despite arg1=5 | FI:200-211, "cheat" comment FI:199, EP§4 |
| legacy | `EM,2,0\r` | `OK\r\n` | Immediate; second-arg-wins → motors OFF | FI:200-211 |
| eieiai | `EM,1,1\r` | `OK\r\n` | Immediate (proposed §8.1 — no EM action exists in the queue model); both axes energized via shared enable pin | PP§5.2 (action set has no EM), PP App. B |
| eieiai | `EM,0,0\r` | `OK\r\n` | Immediate; both axes disabled | PP§5.8 boot-state kin |
| eieiai | `EM\r` | `unknown CMD\r\n` | Immediate — **never silence** (contrast legacy row below) | DEC6 |

**Argument semantics divergence.** Stock: `EM,Enable1,Enable2`, each 0–5; 0
disables; nonzero enables; **Enable1 (only) sets the global step mode**
(1=1/16 default, 2=1/8, 3=1/4, 4=1/2, 5=full); Enable2 ∈ 0/nonzero only
(E2§EM). Up to v2.7.0 Enable2 was optional (omitted → motor 2 unchanged)
(E2§EM). Legacy: 0/1 only, one-arg or second-arg-wins two-arg (FI:175-212).
EIEIAI proposal (open point §8.1): accept `EM,a[,b]` with a,b ∈ {0,1} applied to
both axes; values 2–5 accepted-but-documented-no-op (microstepping is
jumper-fixed on CNC Shield v3) following DEC8's OK-ignored precedent.

**Legacy negative fixtures:** `EM\r` → **no bytes at all** (both if-branches
false — the silence bug) (FI:175-212, EP§7). `EM,2\r` → `unknown CMD\r\n`
(FI:195-197).

**Interaction (ebb):** since v2.6.2 every `EM` zeroes the global step counters
→ `QS` reads `0,0` after any `EM` (E2§EM version history) (D9).

### §3.2b `SC` — Stepper/servo mode Configure

Units on all profiles that accept 4/5: EBB servo units, 83.3 ns each
(E2§S2/§SC). **Scenario rule (DEC8): fixtures never rely on reset defaults —
every scenario sends explicit `SC,4`/`SC,5` before `SP`.**

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SC,4,8000\r` | `OK\r\n` | Immediate | E2§SC (D9, doc-quoted example); SC,4 = *servo_min* = **pen up** |
| ebb | `SC,5,16000\r` | `OK\r\n` | Immediate | E2§SC (D9, synthesized); SC,5 = *servo_max* = **pen down** |
| legacy | `SC,5,13000\r` | `OK\r\n` | Immediate — **LEGACY DIVERGENCE: param 5 sets pen-UP** (stock: pen-down); `penUpPos = (int)((13000−6000)/133.3) = 52°` | FI:231, EP§4 |
| legacy | `SC,4,14000\r` | `OK\r\n` | Immediate — param 4 sets pen-DOWN (stock: pen-up); `penDownPos = (int)((14000−6000)/133.3) = 60°` | FI:227, EP§4 |
| legacy | `SC,6,1\r` | `OK\r\n` | Immediate; accepted, ignored | FI:235-237 |
| legacy | `SC,7,1\r` | `OK\r\n` | Immediate; accepted, ignored | FI:238-240 |
| legacy | `SC,11,50\r` | `OK\r\n` | Immediate; stored, currently unused | FI:241-243, EP§4 |
| legacy | `SC,12,50\r` | `OK\r\n` | Immediate; stored, currently unused | FI:244-246 |
| eieiai | `SC,4,12000\r` | `OK\r\n` | Immediate; pen-**up** position in EBB servo units (official polarity, mirrors stock param meaning) | DEC8, PP§5.6 |
| eieiai | `SC,5,16000\r` | `OK\r\n` | Immediate; pen-**down** position | DEC8 |
| eieiai | `SC,6,1\r` | `OK\r\n` | Immediate; OK-ignored | DEC8 |
| eieiai | `SC,7,1\r` | `OK\r\n` | Immediate; OK-ignored | DEC8 |
| eieiai | `SC,11,50\r` | `OK\r\n` | Immediate; stored-unused, documented | DEC8 |
| eieiai | `SC,12,50\r` | `OK\r\n` | Immediate; stored-unused, documented | DEC8 |

**Negative fixtures.** Legacy: `SC,4\r` (value missing) → **no bytes** (outer
condition false — silence bug) (FI:225, EP§7); `SC,9,100\r` → `unknown CMD\r\n`
(FI:247-248). EIEIAI (DEC8 "other params → uniform error" + DEC6): each of
`SC,1,1\r`, `SC,2,0\r`, `SC,8,8\r`, `SC,9,3\r`, `SC,13,1\r`, `SC,0,0\r`,
`SC,255,0\r` → `unknown CMD\r\n`; and `SC,4\r` (missing value) →
`unknown CMD\r\n` — **never silence**, deliberately unlike legacy.

**Reset-default conflict (inline, per DEC8):** E2§SC/§SP state boot defaults
12000/16000; the E2 FAQ (A1) states 16000/20000 — internal contradiction
(§7.1); the v3.0 page changed them again (issue open point 8). Unvalidatable
(D9); no fixture relies on any default.

**Legacy interaction quirk (legacy-sim material, EP§9):** after `SC,5`
redefines `penUpPos`, `QP`'s `penState==penUpPos` compare goes stale — `QP` can
report `0` while the pen is physically up, and `TP` can flip to pen-down.
Hosts must re-issue `SP` after any `SC,5` (FI:22-30, FI:165-173).

### §3.3 `SP` — Set Pen State

**Polarity is the headline divergence.** Official EBB: `SP,1` = pen **up**
(servo move to *servo_min*), `SP,0` = pen **down** (*servo_max*) (E2§SP).
Legacy is **inverted**: `SP,0` = pen up, `SP,1` = pen down (FI:118-125, EP§4,
PP App. A). EIEIAI follows official polarity (PP§5.6, configurable invert flag).

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SP,1\r` | `OK\r\n` | FIFO-queued; ACK on queueing; *duration* omitted → 0 ms internal delay | E2§SP (D9) |
| ebb | `SP,0,300\r` | `OK\r\n` | FIFO-queued; pen down; 300 ms elapse between pen-move start and next command | E2§SP (D9) |
| legacy | `SP,0\r` | `OK\r\n` | Pen **up** (inverted). Pre-ACK block on current move, then servo write, then `OK`, then **500 ms post-ACK delay with serial unserviced** | FI:118-121, FI:139-142; EP§5/§9 |
| legacy | `SP,1,300\r` | `OK\r\n` | Pen down. Pre-ACK block, servo write, `OK`, then `delay(300)` unserviced | FI:123-137 |
| legacy | `SP,2\r` | `unknown CMD\r\nOK\r\n` | **Byte-exact double response** (error, then OK), then 500 ms unserviced delay — the invalid-value path falls through to the ACK branch | FI:128-141, EP§7 |
| legacy | `SP\r` | `unknown CMD\r\n` | Immediate error (no args) | FI:144-145 |
| eieiai | `SP,1\r` | `OK\r\n` | **Queued** pen-up action; ACK on enqueue; no host-visible dead time | PP§5.6 ("SP and TP are queued"), PP§5.2 |
| eieiai | `SP,0,300\r` | `OK\r\n` | Queued pen-down + 300 ms settle delay inside the queue | PP§5.6 |
| eieiai | `SP,2\r` | `unknown CMD\r\n` | Immediate — out-of-range value rejected | DEC6 |
| eieiai | `SP\r` | `unknown CMD\r\n` | Immediate — missing arg rejected, never silence | DEC6 |

**Duration semantics.** Stock/EIEIAI: an intentional delay between pen-move start
and the next command — not pen speed (pen slew is SC,10/11/12) (E2§SP).
Legacy: unconditional post-ACK `delay(arg)` — 500 ms default — during which
serial is unserviced (EP§9). Stock's optional third arg (`portBpin`, v2.1.1+,
E2§SP) is dropped on EIEIAI → proposed reject as malformed (§8.2).

### §3.4 `TP` — Toggle Pen

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `TP\r` | `OK\r\n` | **Immediate** (v2.x); boot pen up → toggles down; *duration* omitted → 0 ms | E2§TP (D9) |
| ebb | `TP,300\r` | `OK\r\n` | Immediate toggle; 300 ms before next command | E2§TP (D9) |
| legacy | `TP\r` | `OK\r\n` | Toggle (`penState==penUpPos` → down, else up), `OK`, then **500 ms post-ACK delay unserviced**; pre-ACK block on current move | FI:148-173, EP§9 |
| legacy | `TP,300\r` | `OK\r\n` | Toggle, `OK`, then `delay(300)` unserviced | FI:155-162 |
| eieiai | `TP\r` | `OK\r\n` | **Queued** (DEC4); ACK on enqueue; no host-visible dead time | DEC4, PP§5.6 |
| eieiai | `TP,300\r` | `OK\r\n` | Queued toggle + 300 ms settle in queue | DEC4 |

**3.x marker:** stock TP is immediate in v2.x but FIFO'd in v3.0+ (issue open
point 4, DEC4 context) — the exact case DEC4 freezes differently per profile:
`ebb` = immediate (v2.x doc-exact), `eieiai` = queued. See §9.

**Legacy quirk:** toggle compares `penState==penUpPos`, so it goes stale after
`SC,5` (EP§9) — re-issue `SP` after any `SC,5`.

---

## Must-tier — motion, status, stop

### §3.5 `QP` — Query Pen

`1` = pen up, `0` = pen down on all profiles.

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QP\r` | `1\n\rOK\r\n` (boot: pen up) | Immediate; **data line ends LF-CR** | E2§QP (D9; doc-quoted example `1<NL><CR>OK<CR><NL>`) |
| ebb | `QP\r` (pen down) | `0\n\rOK\r\n` | Immediate | E2§QP (D9, synthesized) |
| legacy | `QP\r` | `1\r\nOK\r\n` (boot) | Immediate; `penState==penUpPos` compare — stale after `SC,5` (§3.2b) | FI:22-30 |
| eieiai | `QP\r` | `1\r\nOK\r\n` (boot) | Immediate; commanded state of the most recent **started** pen action — a merely queued `SP` does not yet flip it (mirrors stock rule) | DEC1 mirror of E2§QP; flagged §8.4 |
| eieiai | `QP\r` right after queued-but-not-started `SP,0` | `1\r\nOK\r\n` (still up) | Immediate | same |

**Stock rule (mirrored by eieiai):** "If a pen up/down command is pending in the
FIFO, it will only report the new state of the pen after the pen move has been
started." (E2§QP) (D9).

### §3.6 `SM` — Stepper Move

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SM,1000,250,-766\r` | `OK\r\n` | FIFO-queued; ACK on queueing; constant-velocity; steps quantized to the 25 kHz ISR tick | E2§SM (D9, doc-quoted example) |
| ebb | `SM,1000,250\r` | `OK\r\n` | One-axis form: AxisSteps2 optional → 0 | E2§SM (D9) |
| ebb | `SM,500,0,0\r` | `OK\r\n` | **Delay form:** both steps zero → 500 ms delay in the FIFO | E2§SM (D9) |
| ebb | `SM,1000,16777215,0\r` | `OK\r\n` | Accept at the 24-bit step bound (16,777.215 steps/s — inside stock's 1.31–25000 steps/s window) | E2§SM (D9, synthesized) |
| ebb | `SM,1000,16777216,0\r` | `!6 Err:Invalid parameter value\r\n` family — **bytes undocumented in E2; UBW-derived; unvalidated (D9)**; move not executed | Rejected (too large), error printed since v2.2.8 | E2§SM version history + UBW error list |
| ebb | `SM,0,100,100\r` | error line (same family, D9) | Rejected — duration 0 invalid | E2§SM ("A value of 0 for *duration* is invalid and will be rejected") (D9) |
| legacy | `SM,1000,0,-200\r` | `OK\r\n` | **Blocks on the previous move before ACK; ACK precedes the new motion** (stepping runs in `loop()`) | FI:85-105, EP§5/§6; HF:83-131; rotation axis = arg3 |
| legacy | `SM,1000,400,0\r` | `OK\r\n` | Same; pen axis = arg2 | FI:85-105, EP§4-5 |
| legacy | `SM,500,0,0\r` | `OK\r\n` | **ACK, then `delay(500)` with serial unserviced** — a dead window | FI:99-102, EP§9 |
| legacy | `SM,100,0,4000\r` | `OK\r\n` | **Over-speed silent stretch:** commanded 40,000 steps/s → clamped to 2,000 → motion lasts ~2,000 ms, not 100 ms | HF:10-13 (`setMaxSpeed(2000)`), AS:289-293 (`constrain` clamp), EP§5/§9 |
| legacy | `SM,1000\r` | `unknown CMD\r\n` | Immediate; missing step args → `parseSMArgs` fails | FI:92-95, HF:61-81 |
| eieiai | `SM,1000,400,-766\r` | `OK\r\n` | **Queued; ACK on enqueue; handler never blocks**; Bresenham across both axes during execution | DEC5, PP§5.2/§5.3, AGENTS.md ("never block in a command handler") |
| eieiai | `SM,1000,400\r` | `OK\r\n` | One-axis form: axis2 optional → 0 | DEC5 |
| eieiai | `SM,500,0,0\r` | `OK\r\n` | Enqueued `Delay(500 ms)` action; parser stays live (contrast legacy) | DEC5 + PP§5.2 |
| eieiai | `SM,65535,400,0\r` | `OK\r\n` | Accept at duration max | DEC5 |
| eieiai | `SM,1000,16777215,0\r` | `OK\r\n` | Accept at +step bound | DEC5 |
| eieiai | `SM,1000,-16777215,0\r` | `OK\r\n` | Accept at −step bound | DEC5 |
| eieiai | `SM,65536,400,0\r` | `unknown CMD\r\n` | Rejected — out of range, **never silently clamped** | DEC5 + DEC6 |
| eieiai | `SM,0,400,0\r` | `unknown CMD\r\n` | Rejected — duration 0 | DEC5 + DEC6 |
| eieiai | `SM,1000,16777216,0\r` | `unknown CMD\r\n` | Rejected — above +step bound | DEC5 + DEC6 |
| eieiai | `SM,1000,-16777216,0\r` | `unknown CMD\r\n` | Rejected — below −step bound | DEC5 + DEC6 |
| eieiai | `SM,1000\r` | `unknown CMD\r\n` | Rejected — missing args, **never silence** | DEC6 |
| eieiai | `SM,1000,abc,5\r` | `unknown CMD\r\n` | Rejected — malformed numeric, **no `atoi`-to-zero fudge** | DEC6 |
| eieiai | `SM,1000,400,100,1\r` | `unknown CMD\r\n` | Rejected — extra arg; v3.0-only `clear` dropped (strict reading, §8.2) | DEC5 + DEC6 |

**Argument ranges per profile.** Stock: duration 1–16,777,215 ms; steps
±16,777,215; AxisSteps2 optional; speed window 1.31–25,000 steps/s, violations
error out and the move is not executed (v2.2.8+); pre-2.2.5 firmware was
16-bit (E2§SM). Legacy: parsed with `atoi` into 16-bit `int` / `uint16_t` —
host must keep |steps| ≤ 32,767 per axis and duration ≤ 65,535 (EP§9); no
validation, non-numeric → 0. EIEIAI: duration 1–65,535 ms, steps ±16,777,215
("stock's proven bound", DEC5); out-of-range rejected, never clamped.

**3.x marker:** the `clear` fourth arg is v3.0-only and dropped on EIEIAI for v1
(DEC5). See §9.

### §3.7 `QM` — Query Motors

Fields (all profiles that answer): `CommandStatus` (nonzero = any motion
command executing), `Motor1Status`/`Motor2Status` (1 = moving, 0 = idle),
`FIFOStatus` (nonzero = queue not empty) (E2§QM).

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QM\r` | `QM,0,0,0,0\n\r` (idle) | Immediate; **no `OK`**; data line = `QM,`-prefixed, **ends LF-CR** | E2§QM (D9, synthesized from documented format) |
| ebb | `QM\r` mid two-axis move, queue empty | `QM,1,1,1,0\n\r` | Immediate; no `OK` | E2§QM (D9, synthesized) |
| legacy | `QM\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** (not registered) | FI:3-18, FI:258-260, HF:37-39 |
| eieiai | `QM\r` (idle) | `QM,0,0,0,0\r\nOK\r\n` | Immediate; live queue state; field content mirrors stock, framing uniform | DEC1 + DEC7 |
| eieiai | `QM\r` while a two-axis SM executes, 2 SMs queued | `QM,1,1,1,1\r\nOK\r\n` | Immediate | DEC1 + DEC7 (synthesized scenario) |

**Flow control (feeds issue 018).** Stock: only **three** motion commands can
be executing/queued — 1 executing + 1 in the 1-deep FIFO + 1 stuck in the USB
command processor; once filled, the whole USB command processor blocks until
the FIFO drains (E2§QM). Host rule for `ebb`: never have more than 2 motion
commands in flight beyond the executing one; poll `QM`/`QG` (D9). Legacy: no
queue — send one move, wait `OK`, pace by duration + margin (EP§9, PP§6.4).
EIEIAI: 16-action FIFO (DEC7); `QM` reports live occupancy; hosts respect credits.

### §3.8 `QG` — Query General

One hexadecimal byte, uppercase, two characters, no prefix (E2§QG example
`3E`). Bits (v2.x meanings, mirrored by EIEIAI per DEC1):

| Bit | 7 | 6 | 5 | 4 | 3 | 2 | 1 | 0 |
|---|---|---|---|---|---|---|---|---|
| Name | RB5 | RB2 | PRG | PEN | CMD | MTR1 | MTR2 | FIFO |
| Meaning | GPIO RB5 | GPIO RB2 | PRG pressed since last `QB`/`QG` | 1 = pen up | command executing | motor 1 moving | motor 2 moving | queue not empty |

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QG\r` | `D0\r\n` (boot: RB5=RB2=1 pull-ups, PRG=0, PEN=1 up, CMD/MTR1/MTR2/FIFO=0) | Immediate; **no `OK`** | E2§QG + E2§Initial I/O pin table (D9, synthesized; §8.9 preconditions: nothing attached to B2/B5) |
| ebb | `QG\r` (doc scenario) | `3E\r\n` — "RB5 and RB2 are low, the PRG button has been pressed, the pen is down, a command is being executed, Motor 1 and Motor 2 are moving, and the FIFO motion queue is empty" | Immediate; no `OK` | E2§QG (D9, doc-quoted example packet) |
| legacy | `QG\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| eieiai | `QG\r` (boot) | `10\r\nOK\r\n` (PEN=1; RB5/RB2/PRG bits read 0 — no such hardware) | Immediate | DEC1 ("QG's v2.x bit meanings with button bits reading 0") |
| eieiai | `QG\r` mid two-axis move, 2 queued, pen up | `1F\r\nOK\r\n` (PEN+CMD+MTR1+MTR2+FIFO) | Immediate | DEC1 (synthesized scenario) |

**WebUI rule:** mask bits, never equality-compare — ebb's RB5/RB2 bits follow
external wiring (§0.3). Bit 4 note: E2 corrected an earlier inverted
definition of the PEN bit (E2§QG version history) — the seeds use the
corrected one (1 = up), matching `QP`.

### §3.9 `ES` — E Stop

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `ES\r` (idle) | `0,0,0,0,0\n\rOK\r\n` | Immediate; aborts in-progress SM, deletes queued SMs from FIFO, motors **stay energized**; **data line ends LF-CR** | E2§ES (D9, doc-quoted example packet) |
| ebb | `ES\r` (mid-move) | `1,50,1200,18634,9848\n\rOK\r\n` | Immediate; fields: interrupted, fifo_steps1, fifo_steps2 (24-bit unsigned), steps_rem1, steps_rem2 | E2§ES (D9, doc-quoted example packet) |
| ebb | `ES,1\r` | same five values + motors disabled — **v2.8.0+ only**; WebUI sends bare `ES` on ebb | Immediate | E2§ES (D9) |
| legacy | `ES\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| legacy | `EM,0\r` (the stop fallback, sent right after) | `OK\r\n` | Motors disabled. **A legacy stop cannot interrupt the in-flight move:** `EM,0` is parsed between steps during motion (motors cut, stepping state continues), but during the pre-ACK `moveToDestination()` wait and all post-ACK `delay()` windows serial is unserviced, so it lands only after those | DEC2 (fallback encoding), FI:175-212, ED:94-97, EP§9 |
| eieiai | `ES\r` (idle) | `0,0,0,0,0\r\nOK\r\n` | **Immediate and queue-clearing** (safety invariant); five values mirror v2.x field order | DEC2, PP§5.8 |
| eieiai | `ES\r` (worked mid-move scenario) | `1,30000,30000,50000,50000\r\nOK\r\n` | Immediate. Preconditions (sim-time controlled): executing `SM,60000,60000,-60000` stopped at t=10 s of 60 s (10,000 of 60,000 steps done per axis → 50,000 remaining each); two queued `SM,60000,30000,0` + `SM,60000,0,30000` (fifo 30,000 per axis) — all cleared | DEC2 (synthesized; issue 003 pins the time point) |
| eieiai | `ES,1\r` | `unknown CMD\r\n` | Rejected — `DisableMotors` arg dropped in v1 (DEC2) → malformed per DEC6 (reading flagged §8.2) | DEC2 + DEC6 |

**Version note (ebb):** the five-value form is v2.2.9+; ES in v2.2.7–v2.2.8
returned a single value (E2§ES version history). The field range 2.6.x–2.8.x
(PP§4) is safely five-value; do not back-port this fixture to older firmware.

---

## §4 Should-tier

### §4.1 `QS` — Query Step position

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QS\r` | `1421,-429\n\rOK\r\n` | Immediate; int32 positions; snapshot accurate at query instant but changes as steps land — poll after motion completes; **data line ends LF-CR** | E2§QS (D9, doc-quoted example packet; scenario preconditions to be pinned in issue 003) |
| ebb | `QS\r` after boot / any `EM` (v2.6.2+) / `CS` | `0,0\n\rOK\r\n` | Immediate | E2§QS + E2§EM (D9, synthesized) |
| legacy | `QS\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| eieiai | `QS\r` (boot) | `0,0\r\nOK\r\n` | Immediate; int32 positions | PP§5.6 ("QS reports step positions"), PP§5.2 |
| eieiai | `QS\r` after `CS\r` + completed `SM,1000,400,-766\r` | `400,-766\r\nOK\r\n` | Immediate | PP§5.6 (synthesized) |

### §4.2 `CS` — Clear Step position

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `CS\r` | `OK\r\n` | Immediate; zeroes both global step positions; added v2.4.3 | E2§CS (D9) |
| legacy | `CS\r` | `unknown CMD\r\n` | Immediate — **required negative fixture** | FI:3-18 |
| eieiai | `CS\r` | `OK\r\n` | Immediate; following `QS\r` → `0,0\r\nOK\r\n` | PP§5.6 (pause/resume support) |

### §4.3 `NI` — Node count Increment / §4.4 `ND` — Node count Decrement

**The three-way divergence fixture** (after `SN,5`, then `NI`, then `QN`):

| Profile | `NI\r` reply | `QN\r` reply after `SN,5; NI` | Why |
|---|---|---|---|
| ebb | `OK\r\n` | `6\r\nOK\r\n` | Intended 32-bit increment | E2§NI/QN (D9) |
| legacy | `OK\r\n` | `5\r\nOK\r\n` | **Bug: `nodeCount=nodeCount++` — no-op**; reproduced only by `legacy-sim` | FI:75-77, EP§4, DEC9 |
| eieiai | `OK\r\n` | `6\r\nOK\r\n` | Intended 32-bit increment | DEC9 |

Mirror table for `ND` (after `SN,5; ND`): ebb → `4\r\nOK\r\n`; legacy →
`5\r\nOK\r\n`; eieiai → `4\r\nOK\r\n`. Both commands immediate on all profiles.
Legacy `NI`/`ND` still ACK (`OK\r\n`) despite being no-ops (FI:75-83).

### §4.5 `SN` — Set Node count

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SN,123456789\r` | `OK\r\n` | Immediate; unsigned 32-bit | E2§SN (D9, doc-quoted example) |
| legacy | `SN,42\r` | `OK\r\n` | Immediate | FI:62-73 |
| legacy | `SN\r` | `unknown CMD\r\n` | Immediate; missing arg | FI:70-72 |
| legacy | `SN,abc\r` | `OK\r\n` — with nodeCount=0 (`atoi` → 0, silently accepted) | Immediate — the atoi silence behavior EIEIAI must not copy | FI:67-68, EP§7 |
| eieiai | `SN,42\r` | `OK\r\n` | Immediate; 32-bit | DEC9 |
| eieiai | `SN,4294967295\r` | `OK\r\n` | Accept at u32 bound | DEC9 (synthesized) |
| eieiai | `SN,4294967296\r` | `unknown CMD\r\n` | Rejected — out of range | DEC9 + DEC6 |
| eieiai | `SN,-1\r` | `unknown CMD\r\n` | Rejected — counter is unsigned | DEC9 + DEC6 |
| eieiai | `SN,abc\r` | `unknown CMD\r\n` | Rejected — malformed, **no atoi-to-zero fudge** | DEC6 |

### §4.6 `QN` — Query Node count

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QN\r` | `1234567890\r\nOK\r\n` | Immediate; **data line ends CR-LF** (unlike QP/QS) | E2§QN (D9, doc-quoted example packet) |
| legacy | `QN\r` (boot) | `0\r\nOK\r\n` | Immediate; `nodeCount` inits 0 | FI:56-59, ED:79 |
| eieiai | `QN\r` (boot) | `0\r\nOK\r\n` | Immediate | DEC9 |

### §4.7 `SL` — Set Layer

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `SL,4\r` | `OK\r\n` | Immediate; range 0–127 | E2§SL (D9, doc-quoted example) |
| legacy | `SL,4\r` | `OK\r\n` | Immediate | FI:43-54 |
| legacy | `SL,999\r` | `OK\r\n` | Immediate — **divergence: unrestricted `atoi`** (stock caps at 127); `layer` is 16-bit `unsigned int` | FI:48-49, ED:80; DEC10 context |
| legacy | `SL\r` | `unknown CMD\r\n` | Immediate; missing arg | FI:52-53 |
| eieiai | `SL,4\r` | `OK\r\n` | Immediate | DEC10 |
| eieiai | `SL,127\r` | `OK\r\n` | Accept at bound | DEC10 |
| eieiai | `SL,128\r` | `unknown CMD\r\n` | Rejected — out of stock range | DEC10 + DEC6 |
| eieiai | `SL,-1\r` | `unknown CMD\r\n` | Rejected | DEC10 + DEC6 |

### §4.8 `QL` — Query Layer

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QL\r` (after `SL,4`) | `4\r\nOK\r\n` | Immediate; **data line ends CR-LF** | E2§QL (D9, doc-quoted example) |
| legacy | `QL\r` (after `SL,4`) | `4\r\nOK\r\n` | Immediate | FI:38-41 |
| legacy | `QL\r` (after `SL,999`) | `999\r\nOK\r\n` | Immediate — demonstrates the unrestricted range | FI:38-41 |
| eieiai | `QL\r` (after `SL,4`) | `4\r\nOK\r\n` | Immediate | mirrors |

### §4.9 `QB` — Query Button

| Profile | Host sends | Device replies (exact bytes) | Timing | Sources |
|---|---|---|---|---|
| ebb | `QB\r` (no press since last `QB`) | `0\r\nOK\r\n` | Immediate; PRG-since-last-query semantics; **data line ends CR-LF** | E2§QB (D9) |
| ebb | `QB\r` (PRG pressed since last query) | `1\r\nOK\r\n` | Immediate | E2§QB (D9) |
| legacy | `QB\r` | `0\r\nOK\r\n` — **always** on stock builds: buttons are compiled out by default (pin conflict with the rotation step pin) | Immediate; the clear-after-read at FI:35 is moot | FI:32-36, ED:45-47, EP§7/§9 |
| eieiai | `QB\r` | `0\r\nOK\r\n` — **always-0 query** kept for host compatibility | Immediate | DEC9 |

**3.x marker:** QB is deprecated in favor of `QG` on 3.x (PP§4) — another
justification for the refuse-on-3.x detection rule. See §9.

---

## §5 Negative fixtures — consolidated index

| # | Profile | Probe | Expected bytes | Why / sources |
|---|---|---|---|---|
| N1 | legacy | `QM\r` | `unknown CMD\r\n` | Unregistered — FI:3-18 verified (16 registered commands, no `QM`); FI:258-260 → HF:37-39 |
| N2 | legacy | `QG\r` | `unknown CMD\r\n` | same |
| N3 | legacy | `QS\r` | `unknown CMD\r\n` | same |
| N4 | legacy | `CS\r` | `unknown CMD\r\n` | same |
| N5 | legacy | `ES\r` | `unknown CMD\r\n` | same; stop fallback = `EM,0` (§3.9) |
| N6 | legacy | `V\r` | `unknown CMD\r\n` | Only lowercase `v` registered (FI:3); case-sensitive match (SC:99) |
| N7 | legacy | `sp,1\r` (lowercase) | `unknown CMD\r\n` | Case-sensitive |
| N8 | legacy | `EM\r` | **no bytes** — silence | Both branches false (FI:175-212); EP§7 |
| N9 | legacy | `SC,4\r` | **no bytes** — silence | Outer condition false (FI:225); EP§7 |
| N10 | legacy | `SP,2\r` | `unknown CMD\r\nOK\r\n` — **both lines, in that order** | Error path falls through to ACK branch (FI:128-141); EP§7 |
| N11 | legacy | `SM,1000\r` | `unknown CMD\r\n` | `parseSMArgs` fails (FI:92-95) |
| N12 | legacy | `EM,2\r` | `unknown CMD\r\n` | One-arg default branch (FI:195-197) |
| N13 | legacy | `SC,9,100\r` | `unknown CMD\r\n` | Unknown SC param (FI:247-248) |
| N14 | ebb | `ZZ\r` | `!8 Err:Unknown command 'ZZ'\r\n` — **family pinned via UBW; exact EBB code/text undocumented (D9)**; splitter: any `!`-leading line = error | E2§Introduction delegates error style to UBW; UBW error list (`!4` missing param, `!6` invalid value, `!7` extra param, `!8` unknown command) |
| N15 | ebb | `SM,1000,16777216,0\r` | `!6 Err:Invalid parameter value\r\n` family (D9) | E2§SM: too-large params error since v2.2.8; bytes UBW-derived |
| N16 | ebb | `SM,0,100,100\r` | error family (D9) | E2§SM: duration 0 rejected |
| N17 | eieiai | `ZZ\r` | `unknown CMD\r\n` | DEC6 |
| N18 | eieiai | `SM,1000,16777216,0\r` / `SM,1000,-16777216,0\r` | `unknown CMD\r\n` | DEC5 + DEC6 (boundary assert) |
| N19 | eieiai | `SM,65536,400,0\r` / `SM,0,400,0\r` | `unknown CMD\r\n` | DEC5 + DEC6 |
| N20 | eieiai | `SM,1000\r` / `SM,1000,abc,5\r` / `SM\r` | `unknown CMD\r\n` | DEC6 — missing/malformed, never silence |
| N21 | eieiai | `SM,1000,400,100,1\r` | `unknown CMD\r\n` | DEC5 (clear dropped) + DEC6; strict reading flagged §8.2 |
| N22 | eieiai | `SC,1,1\r` / `SC,2,0\r` / `SC,8,8\r` / `SC,9,3\r` / `SC,13,1\r` / `SC,0,0\r` / `SC,255,0\r` | `unknown CMD\r\n` | DEC8 (other params → uniform error) |
| N23 | eieiai | `SC,4\r` | `unknown CMD\r\n` | DEC6 — **deliberate divergence from legacy silence (N9)** |
| N24 | eieiai | `EM\r` | `unknown CMD\r\n` | DEC6 — deliberate divergence from legacy silence (N8) |
| N25 | eieiai | `SP,2\r` / `SP\r` | `unknown CMD\r\n` (single line — **deliberate divergence from legacy N10**) | DEC6 |
| N26 | eieiai | `ES,1\r` | `unknown CMD\r\n` | DEC2 (no DisableMotors in v1) + DEC6 |
| N27 | eieiai | `SL,128\r` / `SL,-1\r` | `unknown CMD\r\n` | DEC10 + DEC6 |
| N28 | eieiai | `SN,4294967296\r` / `SN,-1\r` / `SN,abc\r` | `unknown CMD\r\n` | DEC9 + DEC6 |
| N29 | legacy | `SE\r` / `PO\r` | `OK\r\n` — fake ACKs from stubs | FI:8-10, FI:262-264; registered but **outside v1 tiers** (PP§5.6 "later") |

Registered-command count check (issue requirement): legacy registers exactly
**16** commands — `v, EM, SC, SP, SM, SE, TP, PO, NI, ND, SN, QN, SL, QL, QP,
QB` (FI:3-18). `SE` and `PO` are stubs (N29). `QM`, `QG`, `QS`, `CS`, `ES` are
**not** in the table → N1–N5 verified.

---

## §6 Timing summary (every claim sourced above; condensed for the matrix)

| Behavior | ebb | legacy | eieiai |
|---|---|---|---|
| `SM` ACK vs motion | ACK on queueing (FIFO) | **ACK after previous move completes, before new motion starts** (FI:90-97); then async stepping in `loop()` (ED:94-97) | ACK on enqueue; handler never blocks (PP§5.2) |
| `SP`/`TP` execution | FIFO-queued (`SP`); `TP` immediate (E2§TP, v2.x) | Immediate servo write, then ACK, then **post-ACK `delay(arg)` — 500 ms default — serial unserviced** (FI:133-142, FI:158-162; EP§9) | Queued pen actions (DEC4/PP§5.6); no host-visible dead time |
| Zero-step `SM` | Delay inside FIFO (E2§SM) | **ACK then `delay(duration)` unserviced** (FI:99-102) | Enqueued `Delay` action; parser live (PP§5.2) |
| Over-speed move | Error, move rejected (1.31–25,000 steps/s window, E2§SM) | **Silent stretch:** clamp at 2,000 steps/s → move takes longer than commanded (HF:10-13, AS:289-293; EP§9) | No v1-frozen rate ceiling (§8.3); planner avoids the regime |
| `EM` | FIFO ≥2.8.0 / immediate ≤2.7.0; zeroes `QS` since v2.6.2 (E2§EM) | Immediate, parsed between steps during motion | Immediate (proposed §8.1) |
| `ES` | Immediate; abort + FIFO purge; motors stay energized (E2§ES) | Not implemented — fallback `EM,0`; cannot interrupt in-flight move or land inside delay windows (EP§9) | **Immediate + queue-clearing, safety invariant** (DEC2, PP§5.8) |
| `QM`/`QG` pacing | 3-in-flight cap, 4th blocks USB (E2§QM) | n/a (no queue) — one-at-a-time pacing (EP§9) | 16-action credits (DEC7) |
| Boot | Pen up (E2§TP) | Pen up (52°), motors disabled (HF:1-17); ~1.5–2 s DTR auto-reset silence (EP§9) | Pen up, motors disabled, watchdog, disconnect timeout (PP§5.8) |
| Input limits | ≤64 chars incl. CR (E2§Syntax) | 63 printable chars / 20-char name (SC.h:37-39) | TBD (§8.6); WebUI rule ≤63 |

---

## §7 Source conflicts found (reported, not silently resolved)

1. **ebb2.html internal contradiction on SC,4/SC,5 reset defaults.** E2§SC and
   E2§SP ("Default positions") state *servo_min*=12000 (1.0 ms) and
   *servo_max*=16000 (1.33 ms) on reset; the same page's FAQ answer A1 states
   "servo_min (defaults to 16000, or 1.33 ms) and servo_max (defaults to 20000,
   or 1.6 ms)". Direct internal contradiction. Unvalidatable (D9).
   **Neutralized by DEC8** (fixtures never rely on reset defaults; every
   scenario sends explicit `SC,4`/`SC,5`). The conflict is marked inline at
   §3.2b. No Decision is overridden.
2. **v2.x vs v3.0 reset defaults** (12000/16000 vs 22565/15302, issue open
   point 8) — pre-known, unvalidatable (D9), DEC8-neutralized, marked inline.
   Reported for completeness; the seeds never touch defaults.
3. **Issue open point 1's quirk enumeration is incomplete.** The Decisions list
   `\n\r` data lines (QP/QM/QS/ES), `\r\n` (QB/QL/QN), and QM's no-`OK` form —
   but the docs show **two more no-`OK` responses**: `QG` replies with a single
   hex byte + `\r\n` and **no `OK`** (E2§QG response spec: `Status
   Byte<CR><NL>`), and `V` replies with the version line only (E2§V; known
   from both oracles but absent from the quirk list). DEC1's general rule
   ("doc-exact per command") covers both, so the seeds encode them without
   conflict — but **issue 015's line-splitter must expect THREE no-`OK`
   responses on ebb (`QM`, `QG`, `V`)**, not one. Flagged in §0.3.
4. **Historical note (superseded by DEC24):** an early dispatch note
   alleged a casing discrepancy between plan §6.3 and §5.6; no such
   discrepancy ever existed in the plan text. DEC24 (issue 044) has since
   renamed the token wholesale — the identity is now `eieiai`.
5. **Stock error-line bytes are undocumented.** E2 states that errors occur
   (e.g. SM out-of-range "a proper error will be printed back to the host",
   v2.2.8+) but never prints one; error style is delegated to the UBW docs
   (E2§Introduction). Seeds pin the UBW family `!<n> Err:<text>\r\n` with
   number/text flagged (D9), and make the WebUI classify by the leading `!` so
   any real mapping stays compatible (N14-N16).
6. **Stock baud is undocumented.** E2 never states a baud; the ebb-profile
   9600 is plan-derived (PP§11, D11). No conflict — flagged so nobody cites E2
   for it.
7. **Stock motor boot state is undocumented** in E2 (pen state is, motor
   enable is not). No fixture relies on it; QM/QG idle fixtures assume "no
   motion at boot", which is safe either way.
8. **ES shape history:** five-value ES is v2.2.9+; v2.2.7-v2.2.8 returned a
   single `0`/`1` value (E2§ES version history). Outside the 2.6.x-2.8.x field
   range (PP§4); noted at §3.9 so the fixture is never back-ported.
9. **EM execution differs across the field range** (immediate ≤v2.7.0,
   FIFO-queued ≥v2.8.0, E2§EM version history) and `Enable2` was optional up
   to v2.7.0. Fixtures avoid depending on either; the WebUI's "send EM at safe
   points" rule is compatible with both (§0.1, §6).

---

## §8 Open points — proposals NOT fixed by any Decision

These are seed proposals where DEC1-DEC10 are silent. The orchestrator must
confirm or amend before issue 003 freezes golden fixtures; nothing here
overrides a Decision.

1. **EIEIAI `EM` argument set.** Proposed: accept `EM,a[,b]`, a,b ∈ {0,1}, applied
   to **both** axes (CNC Shield v3 shares one enable pin); one-arg form
   accepted (stock ≤v2.7.0 and legacy both tolerate it); values 2-5
   accepted-but-documented-no-op (microstepping is jumper-fixed), following
   DEC8's OK-ignored precedent for `SC,6/7`. No-args or non-numeric → error
   (DEC6). §3.2 seeds only the {0,1} rows as frozen; the 2-5 row is proposal.
2. **EIEIAI extra-argument strictness.** DEC5 "drops" the v3.0 `clear` arg and
   DEC2 "drops" `DisableMotors`; "dropped" is read as **rejected** via DEC6
   (malformed) rather than ignored: `SM,d,a,b,x` → error (N21), `ES,1` →
   error (N26), and `SP,v,d,pin` (stock's `portBpin`, v2.1.1+) → error.
   Alternative reading (accept-and-ignore) was rejected in the seeds because
   the WebUI is the only host (D1) and strict rejection surfaces host bugs.
   Flagged at every affected row.
3. **EIEIAI `SM` step-rate ceiling.** No Decision or plan number fixes one
   (legacy's 2,000 steps/s is AccelStepper-specific; stock's 1.31–25,000 is
   EBB hardware). Proposed: defer to the M1 motion model (issues 010-012);
   until then EIEIAI fixtures avoid over-rate `SM`. The ±16,777,215 *count* bound
   (DEC5) is frozen regardless.
4. **EIEIAI `QP` reflection point.** Proposed mirror of the stock rule (E2§QP):
   state flips when the pen action **starts**, not when it is queued (§3.5
   rows). Consistent with DEC1's mirror-stock-semantics principle but not
   enumerated there.
5. **EIEIAI `SC` value ranges.** DEC8 fixes which params are accepted, not their
   ranges. Proposed: mirror stock — `SC,4/5` value ∈ 1-65535 (E2§SC),
   `SC,11/12` ∈ 0-65535; out-of-range → error (DEC6).
6. **EIEIAI input line-length cap.** Not frozen anywhere; M1 will pick it. WebUI
   cross-profile rule in the meantime: ≤63 printable chars (the smallest cap
   among profiles, legacy's).
7. **EIEIAI boot pen positions** (the values `SC,4/5` reset to): TBD via JSON
   config; no fixture relies on them (DEC8 scenario rule).
8. **EIEIAI `QS` boot value** `0,0`: proposed (fresh boot); nothing contradicts.
9. **ebb `QG` boot byte `D0`** assumes RB5/RB2 float high (weak pull-ups,
   E2§Initial I/O). External wiring can pull them low — fixture
   preconditions must state "nothing attached to B2/B5", and the WebUI must
   mask (§0.3).

---

## §9 "3.x would differ here" markers (v3.0 page used only for this)

| Where | 3.x difference | Consequence for us | Source |
|---|---|---|---|
| `V` | Response format differs on 3.x | Detection must recognize 3.x and **refuse with a clear message** (rare on EggBots; unsupported in v1) | PP§4, PP§6.3; issue dispatch notes (source hygiene) |
| `TP` | FIFO'd on 3.0+ (immediate in v2.x) | `ebb` profile encodes v2.x-immediate (DEC4); `eieiai` queues regardless | DEC4; issue open point 4 |
| `SM` | `clear` fourth arg exists only on 3.x | Dropped for EIEIAI v1 (rejected, §8.2); `ebb` profile is 2.x-form only | DEC5 |
| `QB` | Deprecated on 3.x in favor of `QG` | `QB` kept in v1 should-tier for 2.x-era compat; EIEIAI implements it as always-0 (DEC9) | PP§4, DEC9 |
| `R` (outside v1 tiers) | Number of `OK` replies to `R` changed on 3.x | Cited only as the concrete example behind the refuse-on-3.x rule; `R` is not in the v1 set | PP§4 |

---

*End of seeds. Consumers: issue 001 → `protocol/ebb-commands.md` (prose matrix
derived from §0-§4 with inline divergence marks); issue 003 →
`protocol/fixtures/` (each row above is one golden request/response pair;
scenario preconditions noted per row; every ebb fixture carries the D9
unvalidated flag in its metadata).*
