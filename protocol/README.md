# protocol/ — the wire contract and its golden fixtures

This directory is the shared contract between the firmware, the WebUI, and
the simulators. Everything here is **normative in this order**:

1. `protocol/ebb-commands.md` — the v1 wire matrix (issue 001). **If it and
   any fixture ever disagree, the matrix wins**: regenerate the fixture and,
   if behavior actually changed, update the matrix and the fixture together
   in the same change (AGENTS.md). Never fix one alone.
2. `protocol/fixtures/` — the golden request/response traces (issue 003).
   Every simulator (issues 004–006), the firmware's native replay tests
   (issue 008), and anything else that speaks the wire must pass these files
   byte-for-byte. `--validate` enforces the corpus rules below.
3. `protocol/fixture-seeds.md` — the byte-exact annex the fixtures were
   seeded from. Superseded by `fixtures/`; kept as provenance for the
   N1–N29 citations and the source-conflict log.

Deliberately **not** here yet: `capabilities.schema.json` and captured
real-device traces (issue 007).

---

## The golden fixture format

Text-based, LF-terminated, one scenario per file. A fixture is a named
session: ordered request/response pairs with **exact bytes**, plus the
preconditions and timing annotations a device must be told about up front.

```
protocol/fixtures/
  ebb/       29 scenarios   (stock EBB 2.x — documentation-derived, D9)
  legacy/    36 scenarios   (Eggduino V1.6a — oracle-verified)
  eieiai/    49 scenarios   (our firmware V0.1 — contract decisions DEC1–24;
                             6 of them carry `channel: json`, issue 002)
```

Naming rule (linted): a scenario in `protocol/fixtures/<profile>/<name>.trace`
must carry the id `<profile>-<name>` — e.g. `eieiai/es-midmove-worked.trace`
has `scenario: eieiai-es-midmove-worked`. Ids are unique across the corpus.
The channel is a header, not a directory: JSON scenarios sit on the `eieiai`
profile with `channel: json`.

### Example

```
# QG at boot - PEN only (matrix 3.8)
scenario: eieiai-qg-boot
profile: eieiai
source: protocol/ebb-commands.md 3.8, 2.2 (DEC1)
precondition: boot - pen up (PEN=1); RB5/RB2/PRG read 0 (no such hardware); no motion

--> QG\r
<-- 10\r\nOK\r\n
```

### Header keys

| Key | Cardinality | Meaning |
|---|---|---|
| `scenario:` | required, once | `<profile>-<kebab-name>`, unique |
| `profile:` | required, once | `ebb` / `legacy` / `eieiai` |
| `d9:` | iff `profile: ebb` | must be `true`. Marks every byte as documentation-derived, unvalidated on hardware (D9 standing flag). Forbidden on `legacy`/`eieiai`. |
| `channel:` | optional, once | `ebb` (default) or `json` — the issue 002 extension point, see below |
| `source:` | optional, repeatable | citations, order preserved |
| `precondition:` | optional, repeatable | pinned preconditions — the environmental or prior-state facts a device needs before step 1 |
| `timing:` | optional, repeatable | timing annotations — **documented, never asserted** by the replay harness |
| `notes:` | optional, repeatable | anything else worth remembering at a glance |

Comments (`#`) and blank lines are allowed anywhere. Header keys must come
before the first step. The parser rejects everything else loudly, with
file and line.

### Steps

| Line | Meaning |
|---|---|
| `--> <bytes>` | host sends; byte-exact, non-empty |
| `<-- <bytes>` | device replies; byte-exact |
| `<-- @silence` | device sends **zero bytes within the timeout** — how the format expresses silence (default 2000 ms; `@silence timeout=1500` overrides). For a simulator this means `feed()` returns `''`; for real-host tooling the timeout is the wait window. |
| `@advance-time <ms>` | directive: advance simulated time; the device must not emit bytes while advancing. This is how mid-move scenarios pin *when* a query or stop happens. |
| `@pin <NAME> <value>` | directive: set an external input. v1 vocabulary: `RB2`/`RB5` = `low`\|`high`, `PRG` = `pressed`. |

Every request must be followed immediately by its response line. Byte
escapes: `\r` (0x0D), `\n` (0x0A), `\\` (0x5C), `\xHH` (any byte); raw bytes
in byte lines must be printable ASCII — CR, LF and controls are always
escaped, which is what keeps these files diffable in git.

Directives are forwarded by the harness to the device's `control()` hook
(`tools/replay/README.md`); a device that does not implement the hook fails
loudly rather than skipping the scenario.

### What `--validate` checks over the corpus

- every `*.trace` parses; ids follow the naming rule and are unique;
- every scenario has request/response steps;
- parse → serialize → parse is stable for every file (canonical form);
- the D9 header contract holds (ebb always flagged, others never);
- negative fixtures **N1–N29** exist exactly once each on the profile the
  annex assigns (N1–13, N29 `legacy`; N14–16 `ebb`; N17–28 `eieiai`);
- **every v1 command** (must + should tier) is exercised at least once per
  profile — for `legacy`, `QM`/`QG`/`QS`/`CS`/`ES` coverage *is* their
  negative fixtures, exactly as the matrix's legacy column says.

---

## What the fixtures deliberately do not encode

Per the issue 003 dispatch notes and the matrix's unpinned registry:

- **U5** — stock error bytes beyond N14–N16 (missing/malformed/extra args on
  `ebb`). Only the three pinned `!`-family rows are fixtures; hosts rely on
  the leading-`!` classification rule (matrix §5.1).
- **U6** — an over-rate `SM` on `eieiai`. The step-rate ceiling is deferred
  to the M1 motion model (DEC13); no fixture assumes one.
- **DTR auto-reset silence** (~1.5–2 s after port open, matrix §2.5). It is
  transport timing, not a byte response — it belongs to issue 016's
  transport tests, not to a request/response trace.
- **LF-first lines on legacy** (`v\n` *then* a later `\r`) beyond the
  `terminator-framing` scenario, which pins the rule itself: LF is ignored,
  CR executes.
- **Reset defaults** anywhere. Every scenario that moves the pen sends
  explicit `SC,4`/`SC,5` first (DEC8).

## Preconditions issue 003 pinned (the matrix deferred them here)

- **The worked `ES` stop point** (`eieiai/es-midmove-worked.trace`): stopped
  at t = 10 s of the 60 s move — 10,000 of 60,000 steps done per axis, so
  50,000 remain each; the two queued moves contribute 30,000 per axis to the
  fifo fields. `@advance-time 10000` *is* the pin. The trailing `QM` asserts
  the queue was cleared (DEC2) via the §3.7 idle row.
- **The ebb `QS` doc packet** (`1421,-429`): produced by `CS` + exactly one
  completed `SM,2000,1421,-429`.
- **The ebb `QN` doc packet** (`1234567890`): produced by a preceding
  `SN,1234567890`.
- **The ebb `ES` mid-move doc packet** (`1,50,1200,18634,9848`): the first
  SM is executing with **no steps landed** (stop at motion start, frozen
  sim-time), the second sits in the FIFO with 50/1200 steps. Chosen so the
  doc-quoted bytes are reproduced exactly without depending on any step-rate
  model.
- **The ebb `QG` boot byte `D0`**: nothing attached to B2/B5 (DEC19) —
  RB5/RB2 float high on weak pull-ups.
- **The ebb `QG` doc packet `3E`**: kept byte-exact per DEC1; under the
  corrected PEN bit table (matrix §3.8 correction note) the producing state
  is pen **up** mid-move with RB2/RB5 pulled low and PRG pressed — the doc's
  prose described pen-down under the pre-correction polarity, and the byte
  is the contract. Hosts mask bits anyway (DEC19).
- **The legacy `QP` stale-after-`SC,5` quirk**: issue 003 pins `SC,5,7000`
  (penUpPos := 7°) so the `penState==penUpPos` compare goes visibly stale
  while the pen is physically still up at 52°.
- **The legacy 63-char buffer**: overflow *characters* are dropped and the
  truncated line still executes (oracle `SerialCommand.cpp` else-branch);
  see the fixture's notes for the reading of the matrix's condensed phrase.
- **Boot states** (matrix §2.2): eieiai boot queries `QP`→`1`,
  `QG`→`10`, `QM`→`QM,0,0,0,0`, `QS`→`0,0`; legacy `QP`→`1`, `QN`→`0`.

## JSON-channel scenarios (issue 002)

The JSON management channel is a scenario *channel*, not a separate profile:
`eieiai` scenarios carry `channel: json`, and their request/response lines are
JSON lines — still just bytes, still LF/CR-escaped, still replayed
byte-for-byte by the same harness. Nothing about parsing, diffing, or
validation changes; `json` is rejected on `ebb`/`legacy` (the channel is
eieiai-only, matrix §2.7). The six normative scenarios are `hello`, `status`,
`config.get`, `config.set` (valid + invalid), and `config.reset` in
`fixtures/eieiai/`; their bytes come from `protocol/json-channel.md` (issue
002). A structural (schema) check on top of the byte diff remains a possible
later extension.

## The replay harness

`tools/replay/` — standalone Node, zero npm dependencies:

```sh
node tools/replay/replay.js --self-test     # harness's own red/green suite
node tools/replay/replay.js --validate      # parse + lint + round-trip the corpus
node tools/replay/replay.js --list           # id, profile, steps, file
node tools/replay/replay.js --device <mod>   # replay against createDevice(profile)
```

Simulators (issues 004–006) either use `--device` or require the libraries
directly (`lib/parse.js`, `lib/run.js`, `lib/corpus.js`) from their own test
suites. The firmware's native tests join via `pio test -e native` with
issue 008. The device contract (profile, `reset()`, `feed()`, optional
`control()`) is documented in `tools/replay/README.md`.

## Consumers

| Consumer | What it takes from here |
|---|---|
| issue 004 `legacy-sim` | all `legacy/` scenarios, incl. the silence cases (N8/N9) and quirks (N10, NI/ND no-op, atoi, overflow) |
| issue 005 `ebb-sim` | all `ebb/` scenarios — doc-derived, D9-flagged |
| issue 006 `eieiai-sim` | all `eieiai/` scenarios + the JSON scenarios once issue 002 lands |
| issue 008 firmware native tests | the `eieiai/` scenarios via golden-trace replay |
| issue 015 transport/splitter | the framing scenarios (`terminator-framing`, `ebb/qp-pen-boot.trace`'s LF-CR quirk, the `!`-family rows) |
| issue 017 detection | version scenarios + the grep-relevant identity bytes |
| issue 018 flow control | `qm-*`, `qg-*`, and the FIFO-count scenarios |
