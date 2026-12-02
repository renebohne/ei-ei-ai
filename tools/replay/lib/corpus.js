'use strict';
/*
 * Corpus loading and validation (issue 003).
 *
 * validateCorpus(root) checks everything the golden corpus promises:
 *   - every *.trace file parses,
 *   - scenario ids follow '<profile>-<basename>' and are unique,
 *   - every scenario has request/response steps,
 *   - parse -> serialize -> parse is stable for every file,
 *   - the D9 header contract holds (enforced by the parser; recounted here),
 *   - negative fixtures N1..N29 exist exactly once each, on the profile the
 *     annex assigns (N1-13,N29 legacy; N14-16 ebb; N17-28 eieiai),
 *   - every v1 command (must + should tier) is exercised at least once per
 *     profile — the legacy coverage of QM/QG/QS/CS/ES is their negative
 *     fixtures, which is exactly what the matrix's legacy column says.
 *
 * The result is a report: { ok, errors, fixtures, stats }. Errors carry
 * file, line and a bare message (no file:line prefix — the report renderer
 * adds location).
 */

const fs = require('fs');
const path = require('path');
const { parseFixture, serializeFixture, scenarioEquals, FixtureParseError } = require('./parse');
const { bytesToLatin1 } = require('./bytes');

const PROFILES = ['ebb', 'legacy', 'eieiai'];

// The 19 v1 commands (must + should). 'V' covers both 'v' and 'V' — the
// coverage check compares heads case-insensitively (casing itself is a
// per-profile byte claim tested by the scenarios, not by this lint).
const REQUIRED_HEADS = [
  'V', 'EM', 'SC', 'SP', 'TP', 'QP', 'SM', 'QM', 'QG', 'ES',
  'QS', 'CS', 'NI', 'ND', 'SN', 'QN', 'SL', 'QL', 'QB',
];

// Annex N-index -> owning profile (protocol/fixture-seeds.md 5).
const N_INDEX = {
  legacy: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 29],
  ebb: [14, 15, 16],
  eieiai: [17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28],
};

const NEG_ID_RE = /(?:^|-)neg-N(\d{2})(?:-|$)/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function profileOfN(n) {
  for (const p of PROFILES) {
    if (N_INDEX[p].includes(n)) return p;
  }
  return null;
}

function listTraceFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.trace')) out.push(p);
    }
  };
  walk(root);
  return out.sort();
}

function loadCorpus(root) {
  const files = listTraceFiles(root);
  const fixtures = [];
  const errors = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      errors.push({ file, line: 0, message: `unreadable: ${e.message}` });
      continue;
    }
    try {
      const scenario = parseFixture(text, { file });
      fixtures.push({ file, rel: path.relative(root, file), scenario });
    } catch (e) {
      if (e instanceof FixtureParseError) {
        const prefix = `${e.file}:${e.line}: `;
        const bare = e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message;
        errors.push({ file, line: e.line, message: bare });
      } else {
        errors.push({ file, line: 0, message: e.message });
      }
    }
  }
  return { root, files, fixtures, errors };
}

// --- individual checks ------------------------------------------------------

function lintNaming(fixtures, errors) {
  const seenIds = new Map();
  for (const { file, scenario: sc } of fixtures) {
    const base = path.basename(file, '.trace');
    const expectedId = `${sc.profile}-${base}`;
    if (sc.id !== expectedId) {
      errors.push({
        file, line: 0,
        message: `scenario id '${sc.id}' must be '${expectedId}' `
          + '(profile tag + file basename, kebab-case)',
      });
    }
    if (seenIds.has(sc.id)) {
      errors.push({
        file, line: 0,
        message: `duplicate scenario id '${sc.id}' (also in ${seenIds.get(sc.id)})`,
      });
    } else {
      seenIds.set(sc.id, file);
    }
    if (!sc.steps.some((st) => st.kind === 'send')) {
      errors.push({ file, line: 0, message: 'scenario has no request/response steps' });
    }
  }
}

function lintRoundTrip(fixtures, errors) {
  for (const { file, scenario: sc } of fixtures) {
    let again;
    try {
      again = parseFixture(serializeFixture(sc), { file });
    } catch (e) {
      errors.push({ file, line: 0, message: `re-serialization does not parse: ${e.message}` });
      continue;
    }
    if (!scenarioEquals(sc, again)) {
      errors.push({
        file, line: 0,
        message: 'parse -> serialize -> parse is not stable for this file',
      });
    }
  }
}

function headOf(sendStep) {
  const s = bytesToLatin1(sendStep.bytes).split(',')[0].trim().toUpperCase();
  return /^[A-Z]+$/.test(s) ? s : null;
}

function lintCoverage(fixtures, errors) {
  for (const profile of PROFILES) {
    const heads = new Set();
    for (const { scenario: sc } of fixtures) {
      if (sc.profile !== profile) continue;
      for (const st of sc.steps) {
        if (st.kind !== 'send') continue;
        const h = headOf(st);
        if (h) heads.add(h);
      }
    }
    for (const req of REQUIRED_HEADS) {
      if (!heads.has(req)) {
        errors.push({
          file: `<corpus:${profile}>`, line: 0,
          message: `profile '${profile}': no scenario exercises '${req}' `
            + '(v1 must/should coverage gap)',
        });
      }
    }
  }
}

function lintNIndex(fixtures, errors) {
  const found = new Map(); // n -> [files]
  for (const { file, scenario: sc } of fixtures) {
    const m = sc.id.match(NEG_ID_RE);
    if (!m) continue;
    const n = Number(m[1]);
    if (n < 1 || n > 29) {
      errors.push({
        file, line: 0,
        message: `unknown negative fixture N${pad2(n)} — the annex index is N1..N29`,
      });
      continue;
    }
    const expectedProfile = profileOfN(n);
    if (sc.profile !== expectedProfile) {
      errors.push({
        file, line: 0,
        message: `N${pad2(n)} belongs to profile '${expectedProfile}' but this scenario is on '${sc.profile}'`,
      });
      continue;
    }
    if (!found.has(n)) found.set(n, []);
    found.get(n).push(file);
  }
  for (const profile of PROFILES) {
    for (const n of N_INDEX[profile]) {
      const hits = found.get(n) ?? [];
      if (hits.length === 0) {
        errors.push({
          file: `<corpus:${profile}>`, line: 0,
          message: `negative fixture N${pad2(n)} (profile '${profile}') is missing from the corpus`,
        });
      } else if (hits.length > 1) {
        errors.push({
          file: `<corpus:${profile}>`, line: 0,
          message: `negative fixture N${pad2(n)} is encoded more than once: ${hits.join(', ')}`,
        });
      }
    }
  }
}

// --- the whole report -------------------------------------------------------

function validateCorpus(root) {
  const { files, fixtures, errors } = loadCorpus(root);

  if (files.length === 0) {
    errors.push({
      file: root, line: 0,
      message: 'no *.trace files found — does the fixtures directory exist?',
    });
  }

  lintNaming(fixtures, errors);
  lintRoundTrip(fixtures, errors);
  lintCoverage(fixtures, errors);
  lintNIndex(fixtures, errors);

  const byProfile = { ebb: 0, legacy: 0, eieiai: 0 };
  let steps = 0;
  let silenceSteps = 0;
  let directiveSteps = 0;
  for (const { scenario: sc } of fixtures) {
    byProfile[sc.profile] = (byProfile[sc.profile] ?? 0) + 1;
    for (const st of sc.steps) {
      steps += 1;
      if (st.kind === 'silence') silenceSteps += 1;
      if (st.kind === 'advance-time' || st.kind === 'pin') directiveSteps += 1;
    }
  }

  return {
    root,
    ok: errors.length === 0,
    errors,
    fixtures,
    stats: {
      files: files.length,
      scenarios: fixtures.length,
      byProfile,
      steps,
      silenceSteps,
      directiveSteps,
    },
  };
}

module.exports = {
  listTraceFiles,
  loadCorpus,
  validateCorpus,
  REQUIRED_HEADS,
  N_INDEX,
};
