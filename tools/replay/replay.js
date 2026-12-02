#!/usr/bin/env node
'use strict';
/*
 * Golden-fixture replay harness CLI (issue 003).
 *
 * Standalone Node script, no npm dependencies.
 *
 *   node tools/replay/replay.js --self-test
 *       Run the harness's own tests (known-good passes, corrupted fails
 *       loudly, parse -> serialize -> parse stable, corpus contract).
 *
 *   node tools/replay/replay.js --validate [paths...]
 *       Parse, lint, and round-trip every fixture under each path
 *       (directories are searched recursively for *.trace; default:
 *       protocol/fixtures). Also checks N1..N29 coverage and per-profile
 *       v1 command coverage across the union of all given directories.
 *
 *   node tools/replay/replay.js --list [paths...]
 *       List scenarios: id, profile, file, step count.
 *
 *   node tools/replay/replay.js --device <module.js> [paths...]
 *       Replay every fixture against a device implementation exported by
 *       <module.js> as createDevice(profile). Simulators (issues 004-006)
 *       either use this entry point or require() the lib/ modules directly
 *       from their own test suites.
 *
 * See tools/replay/README.md for the device contract and protocol/README.md
 * for the fixture format.
 */

const path = require('path');
const { parseFixture, FixtureParseError } = require('./lib/parse');
const { runScenario } = require('./lib/run');
const { validateCorpus, listTraceFiles } = require('./lib/corpus');
const { escapeBytes } = require('./lib/bytes');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_FIXTURES = path.join(ROOT, 'protocol', 'fixtures');

const USAGE = `usage:
  replay.js --self-test
  replay.js --validate [paths...]      (default: ${DEFAULT_FIXTURES})
  replay.js --list     [paths...]
  replay.js --device <module.js> [paths...]
`;

function collectFiles(args) {
  const targets = args.length > 0 ? args : [DEFAULT_FIXTURES];
  const files = [];
  for (const t of targets) {
    if (/\.(trace|txt)$/.test(t)) {
      files.push(t);
    } else {
      for (const f of listTraceFiles(t)) files.push(f);
    }
  }
  return [...new Set(files)].sort();
}

function loadScenarios(files) {
  const scenarios = [];
  const errors = [];
  for (const file of files) {
    try {
      const fs = require('fs');
      const text = fs.readFileSync(file, 'utf8');
      const scenario = parseFixture(text, { file });
      scenarios.push(scenario);
    } catch (e) {
      errors.push(e instanceof FixtureParseError ? e.message : `${file}: ${e.message}`);
    }
  }
  return { scenarios, errors };
}

function cmdValidate(args) {
  const dirs = args.filter((a) => !a.startsWith('--'));
  const targets = dirs.length > 0 ? dirs : [DEFAULT_FIXTURES];
  let ok = true;
  for (const dir of targets) {
    const report = validateCorpus(dir);
    ok = ok && report.ok;
    if (report.ok) {
      const s = report.stats;
      console.log(`ok ${dir}: ${s.scenarios} scenarios (${s.files} files, `
        + `ebb=${s.byProfile.ebb} legacy=${s.byProfile.legacy} eieiai=${s.byProfile.eieiai}, `
        + `${s.steps} steps, ${s.silenceSteps} silence, ${s.directiveSteps} directives)`);
    } else {
      console.error(`FAIL ${dir}: ${report.errors.length} error(s)`);
      for (const e of report.errors) {
        console.error(`  ${e.file}:${e.line ?? 0} ${e.message}`);
      }
    }
  }
  return ok ? 0 : 1;
}

function cmdList(args) {
  const files = collectFiles(args);
  const { scenarios, errors } = loadScenarios(files);
  for (const e of errors) console.error(e);
  for (const sc of scenarios) {
    console.log(`${sc.profile}\t${sc.id}\t${sc.steps.length} steps\t${sc.file}`);
  }
  return errors.length > 0 || scenarios.length === 0 ? 1 : 0;
}

function cmdDevice(moduleArg, args) {
  const fs = require('fs');
  if (!moduleArg) {
    console.error('replay.js --device needs a module path');
    console.error(USAGE);
    return 1;
  }
  const modPath = path.resolve(process.cwd(), moduleArg);
  if (!fs.existsSync(modPath)) {
    console.error(`device module not found: ${modPath}`);
    return 1;
  }
  const mod = require(modPath);
  if (typeof mod.createDevice !== 'function') {
    console.error(`${modPath} must export createDevice(profile)`);
    return 1;
  }

  const files = collectFiles(args);
  const { scenarios, errors } = loadScenarios(files);
  for (const e of errors) console.error(e);
  let failed = errors.length;
  let passed = 0;
  for (const sc of scenarios) {
    const device = mod.createDevice(sc.profile);
    const result = runScenario(sc, device);
    if (result.ok) {
      passed += 1;
      console.log(`PASS ${sc.id} (${result.steps} steps)`);
    } else {
      failed += 1;
      console.error(`FAIL ${sc.id}`);
      for (const f of result.failures) {
        console.error('  ' + f.message.split('\n').join('\n  '));
      }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed (${files.length} files)`);
  return failed === 0 ? 0 : 1;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    console.error(USAGE);
    return argv.length === 0 ? 1 : 0;
  }
  if (argv[0] === '--self-test') {
    return require('./selftest').run();
  }
  if (argv[0] === '--validate') {
    return cmdValidate(argv.slice(1));
  }
  if (argv[0] === '--list') {
    return cmdList(argv.slice(1));
  }
  if (argv[0] === '--device') {
    return cmdDevice(argv[1], argv.slice(2));
  }
  console.error(`unknown option '${argv[0]}'`);
  console.error(USAGE);
  return 1;
}

process.exit(main());
