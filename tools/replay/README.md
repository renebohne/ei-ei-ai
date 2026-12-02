# tools/replay — golden-fixture replay harness

Standalone Node script, **zero npm dependencies**. Feeds a fixture's
requests to a device implementation and diffs every response byte-for-byte.

Part of issue 003; the fixture format itself is documented in
`protocol/README.md`.

```text
tools/replay/
  replay.js     CLI: --self-test / --validate / --list / --device
  selftest.js   the harness's own test suite (issue 003's red-phase artifact)
  lib/
    bytes.js    byte-string codec (\r \n \\ \xHH) + latin1 helpers
    parse.js    strict fixture parser + canonical serializer
    diff.js     first-differing-byte rendering for loud failures
    run.js      runScenario(scenario, device) -> report
    corpus.js   corpus loader + validator (naming, D9, N1-N29, coverage)
```

## Commands

```sh
node tools/replay/replay.js --self-test
```

Runs the harness's own suite: a known-good fixture passes; deliberately
corrupted fixtures (flipped byte, swapped line ending, truncated, extended,
unexpected silence, unexpected speech) all fail loudly with byte-offset
diffs; parse → serialize → parse is stable; malformed fixtures throw with
file and line; and the real corpus under `protocol/fixtures/` parses, lints,
round-trips, covers N1–N29 and every v1 command on all three profiles.
Exit 0 green / 1 red. **This is the red→green proof for the harness itself.**

```sh
node tools/replay/replay.js --validate [paths...]   # default: protocol/fixtures
```

Parse, lint and round-trip every `*.trace` under each path, plus the
corpus-wide checks (D9 flags, N1–N29 presence, per-profile command coverage).
Prints a stats line per directory, or every error with `file:line`.

```sh
node tools/replay/replay.js --list [paths...]
node tools/replay/replay.js --device <module.js> [paths...]
```

`--device` replays every fixture against a device implementation exported by
`<module.js>` as `createDevice(profile)`, printing `PASS`/`FAIL` per
scenario with the full diff on failure. Simulators (issues 004–006) can use
this directly, or `require()` the `lib/` modules from their own test suites
for finer control (e.g. filtering by profile or scenario id).

## The device contract

The harness is synchronous and deterministic; a device is a plain object:

```js
// example-device.js — the smallest conforming fake
const { parseFixture } = require('../tools/replay/lib/parse');

module.exports.createDevice = (profile) => {
  return {
    profile,
    reset() { /* restore boot state; called once before step 1 */ },
    feed(request) {
      // request is a latin1 string: charCodeAt(i) is byte i.
      // Return the COMPLETE response bytes as a string,
      // or '' when the device is silent (the @silence case).
      switch (request) {
        case 'v\r': return 'EBBv13_and_above Protocol emulated by eieiai V0.1\r\n';
        case 'QM\r': return 'QM,0,0,0,0\r\nOK\r\n';
        default: return 'unknown CMD\r\n';
      }
    },
    control(directive, arg) {
      // Required only if the scenarios you replay use directives.
      // directive: 'advance-time' (arg: '1000'), 'pin' (arg: 'RB2 low').
      // Must NOT emit response bytes; return '' or undefined.
    },
  };
};
```

Contract violations are loud failures, not exceptions out of the runner:

- `profile` mismatch, missing `reset()`/`feed()`, `feed()` returning a
  non-string or throwing — each reported per step, and the run continues so
  one pass reports every problem.
- a `feed()` fault poisons only its own pending response; the paired expect
  step does not double-report.
- a scenario with `@advance-time`/`@pin` against a device without
  `control()` fails with the directive named.
- any bytes emitted during a directive fail the step.

## Failure output

Every mismatch renders both byte strings in the fixture escape syntax, the
step index, and the first differing byte:

```
scenario 'eieiai-version' step 3: response bytes differ
  request  : "V\r"
  expected : "EBBv13_and_above Protocol emulated by eieiai V0.1\r\n" (51 bytes)
  actual   : "EBBv13_and_above Protocol emulated by EIEIAI V0.1\r\n" (51 bytes)
  first difference at byte offset 40: expected 0x65 'e' (escaped e), actual 0x45 'E' (escaped E)
```

## Integration notes

- **Simulators:** `require('../../tools/replay/lib/corpus')` →
  `validateCorpus('protocol/fixtures')` for the full lint, then
  `loadCorpus(...)` + `runScenario(scenario, yourDevice)` per fixture.
  Filter with `scenario.profile` / `scenario.id`.
- **Firmware:** `pio test -e native` integration lands with issue 008; the
  native tests will read the same `*.trace` files (the grammar is
  deliberately trivial to parse in C++ — line-based, five step forms,
  one escape rule).
- **What `--validate` cannot catch:** a semantically wrong byte inside an
  expected response parses and lints fine — it is only detectable by
  *replaying* against an implementation. That is why the corpus contract is
  enforced twice: `--validate` for syntax/lint, simulator replay for bytes.
