'use strict';
/*
 * Golden-fixture parser and canonical serializer (issue 003).
 *
 * A fixture file holds exactly ONE scenario:
 *
 *   # comment
 *   scenario: <kebab-case id>            required, unique in the corpus
 *   profile: ebb | legacy | eieiai       required
 *   d9: true                            required iff profile is ebb
 *   channel: ebb | json                 optional, default ebb; json is
 *                                       eieiai-only (issue 002 extension
 *                                       point — the harness replays both
 *                                       identically, byte for byte)
 *   source: <citation>                  optional, repeatable, order kept
 *   precondition: <text>                optional, repeatable
 *   timing: <text>                      optional, repeatable (annotation,
 *                                       never asserted)
 *   notes: <text>                       optional, repeatable
 *
 *   --> <bytes>          host sends (escaped, must be non-empty)
 *   <-- <bytes>          device replies, byte-exact
 *   <-- @silence [timeout=<ms>]         device sends nothing within the
 *                                       timeout (default 2000 ms)
 *   @advance-time <ms>   directive: advance simulated time; the device
 *                        must not emit bytes while advancing
 *   @pin <NAME> <value>  directive: set an external input; v1 vocabulary
 *                        RB2/RB5 = low|high, PRG = pressed
 *
 * Header lines come first; steps follow; comments and blank lines are
 * allowed anywhere. Every request must be followed immediately by its
 * response line. The parser is strict: anything malformed throws
 * FixtureParseError with file and line, never silently.
 */

const { unescapeBytes, escapeBytes, bytesToLatin1 } = require('./bytes');

class FixtureParseError extends Error {
  constructor(message, { file, line } = {}) {
    super(`${file ?? '<memory>'}:${line ?? 0}: ${message}`);
    this.name = 'FixtureParseError';
    this.file = file ?? '<memory>';
    this.line = line ?? 0;
  }
}

const PROFILES = ['ebb', 'legacy', 'eieiai'];
const CHANNELS = ['ebb', 'json'];
const HEADER_KEYS = ['scenario', 'profile', 'd9', 'channel', 'source', 'precondition', 'timing', 'notes'];
const REPEATABLE = { source: 'sources', precondition: 'preconditions', timing: 'timings', notes: 'notes' };
const SINGLE_KEYS = new Set(['scenario', 'profile', 'd9', 'channel']);
const DEFAULT_SILENCE_TIMEOUT_MS = 2000;
const SCENARIO_ID_RE = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;
const HEADER_LINE_RE = /^([a-z][a-z0-9]*): ?(.*)$/;

function parseFixture(text, opts = {}) {
  const file = opts.file ?? '<memory>';
  if (typeof text !== 'string') {
    throw new FixtureParseError('fixture text must be a string', { file, line: 0 });
  }
  if (text.charCodeAt(0) === 0xfeff) {
    throw new FixtureParseError('fixture starts with a byte-order mark', { file, line: 1 });
  }
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  // Fixture files are LF-terminated; CR is always an escape, never raw.
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('\r')) {
      throw new FixtureParseError(
        'raw CR in fixture text — fixture files are LF-terminated and bytes '
        + 'are written as escapes; write \\r instead', { file, line: i + 1 });
    }
  }

  const headerEntries = [];
  const rawSteps = [];
  let inSteps = false;
  let pendingRequestLine = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;

    if (raw.length === 0) continue; // blank
    if (/^\s*#/.test(raw)) continue; // comment (leading whitespace allowed)

    if (raw.startsWith('--> ') || raw.startsWith('<-- ') || raw.startsWith('@')) {
      if (!inSteps) inSteps = true;
      if (raw.startsWith('--> ')) {
        if (pendingRequestLine) {
          throw new FixtureParseError(
            `the request on line ${pendingRequestLine} has no expected response `
            + "('<-- bytes' or '<-- @silence')", { file, line: lineNo });
        }
        pendingRequestLine = lineNo;
        rawSteps.push({ kind: 'send', text: raw.slice(4), line: lineNo });
      } else if (raw.startsWith('<-- ')) {
        if (!pendingRequestLine) {
          throw new FixtureParseError(
            'expected response without a preceding request', { file, line: lineNo });
        }
        pendingRequestLine = 0;
        rawSteps.push({ kind: 'response', text: raw.slice(4), line: lineNo });
      } else { // a directive
        if (pendingRequestLine) {
          throw new FixtureParseError(
            'directive between a request and its expected response — put '
            + 'directives before the request', { file, line: lineNo });
        }
        rawSteps.push({ kind: 'directive', text: raw, line: lineNo });
      }
      continue;
    }

    const m = raw.match(HEADER_LINE_RE);
    if (m) {
      if (inSteps) {
        throw new FixtureParseError(
          `header key '${m[1]}' is not allowed after the first step — headers come first`,
          { file, line: lineNo });
      }
      headerEntries.push({ key: m[1], value: m[2].trim(), line: lineNo });
      continue;
    }

    throw new FixtureParseError(
      'unrecognized line — expected a "key: value" header, a #comment, a '
      + 'blank line, or a step (--> / <-- / @directive)', { file, line: lineNo });
  }

  if (pendingRequestLine) {
    throw new FixtureParseError(
      `the request on line ${pendingRequestLine} has no expected response `
      + "('<-- bytes' or '<-- @silence')", { file, line: pendingRequestLine });
  }

  // ---- header validation (order-independent) -----------------------------
  const sc = {
    id: null,
    profile: null,
    d9: false,
    channel: 'ebb',
    sources: [],
    preconditions: [],
    timings: [],
    notes: [],
    steps: [],
    file,
  };
  const seen = new Set();
  let rawD9;
  let rawChannel;
  let profileLine = 0;

  for (const { key, value, line } of headerEntries) {
    if (!HEADER_KEYS.includes(key)) {
      throw new FixtureParseError(
        `unknown header key '${key}' (allowed: ${HEADER_KEYS.join(', ')})`, { file, line });
    }
    if (value === '') {
      throw new FixtureParseError(`header key '${key}' needs a value`, { file, line });
    }
    if (SINGLE_KEYS.has(key)) {
      if (seen.has(key)) {
        throw new FixtureParseError(`duplicate ${key} key`, { file, line });
      }
      seen.add(key);
    }
    switch (key) {
      case 'scenario':
        if (!SCENARIO_ID_RE.test(value)) {
          throw new FixtureParseError(
            `scenario id '${value}' must be alphanumeric kebab-case`, { file, line });
        }
        sc.id = value;
        break;
      case 'profile':
        if (!PROFILES.includes(value)) {
          throw new FixtureParseError(
            `profile '${value}' is not one of ${PROFILES.join(' / ')}`, { file, line });
        }
        sc.profile = value;
        profileLine = line;
        break;
      case 'd9':
        rawD9 = value;
        break;
      case 'channel':
        if (!CHANNELS.includes(value)) {
          throw new FixtureParseError(
            `channel '${value}' is not one of ${CHANNELS.join(' / ')}`, { file, line });
        }
        rawChannel = value;
        break;
      default: {
        const list = REPEATABLE[key];
        sc[list].push(value);
      }
    }
  }

  if (sc.id === null) {
    throw new FixtureParseError('missing required header key: scenario', { file, line: 1 });
  }
  if (sc.profile === null) {
    throw new FixtureParseError('missing required header key: profile', { file, line: 1 });
  }

  if (rawD9 !== undefined) {
    if (rawD9 !== 'true') {
      throw new FixtureParseError(`d9 must be 'true' when present (got '${rawD9}')`, { file, line: 1 });
    }
    if (sc.profile !== 'ebb') {
      throw new FixtureParseError(
        `the d9 flag marks ebb rows as documentation-derived (D9 standing flag) — `
        + `profile '${sc.profile}' must not carry it`, { file, line: 1 });
    }
    sc.d9 = true;
  } else if (sc.profile === 'ebb') {
    throw new FixtureParseError(
      "profile 'ebb' must carry 'd9: true' — every stock-EBB byte is "
      + 'documentation-derived and unvalidated on hardware', { file, line: profileLine || 1 });
  }

  if (rawChannel !== undefined) {
    if (rawChannel === 'json' && sc.profile !== 'eieiai') {
      throw new FixtureParseError(
        'the JSON management channel is eieiai-only (plan 5.7)', { file, line: 1 });
    }
    sc.channel = rawChannel;
  }

  // ---- steps --------------------------------------------------------------
  for (const raw of rawSteps) {
    if (raw.kind === 'send') {
      const bytes = unescapeOrThrow(raw.text, file, raw.line);
      if (bytes.length === 0) {
        throw new FixtureParseError('request bytes must not be empty', { file, line: raw.line });
      }
      sc.steps.push({ kind: 'send', bytes, request: bytesToLatin1(bytes), line: raw.line });
    } else if (raw.kind === 'response') {
      if (raw.text === '@silence' || raw.text.startsWith('@silence ')) {
        const rest = raw.text.slice('@silence'.length).trim();
        let timeout = DEFAULT_SILENCE_TIMEOUT_MS;
        if (rest !== '') {
          const m = rest.match(/^timeout=(\d+)(ms)?$/);
          if (!m) {
            throw new FixtureParseError(
              "malformed @silence step — allowed forms: '<-- @silence' or "
              + "'<-- @silence timeout=<ms>'", { file, line: raw.line });
          }
          timeout = Number(m[1]);
          if (timeout <= 0) {
            throw new FixtureParseError(
              'silence timeout must be a positive millisecond count', { file, line: raw.line });
          }
        }
        sc.steps.push({ kind: 'silence', timeout, line: raw.line });
      } else {
        const bytes = unescapeOrThrow(raw.text, file, raw.line);
        if (bytes.length === 0) {
          throw new FixtureParseError(
            'empty expected response — use @silence to expect no bytes', { file, line: raw.line });
        }
        sc.steps.push({ kind: 'expect', bytes, line: raw.line });
      }
    } else { // directive
      let m;
      if ((m = raw.text.match(/^@advance-time\s+(\d+)$/))) {
        sc.steps.push({ kind: 'advance-time', ms: Number(m[1]), line: raw.line });
      } else if (/^@advance-time\b/.test(raw.text)) {
        throw new FixtureParseError(
          '@advance-time needs a non-negative millisecond count '
          + '(@advance-time 1500)', { file, line: raw.line });
      } else if ((m = raw.text.match(/^@pin\s+([A-Z][A-Z0-9_]*)\s+([a-z][a-z0-9_]*)$/))) {
        sc.steps.push({ kind: 'pin', name: m[1], value: m[2], line: raw.line });
      } else if (/^@pin\b/.test(raw.text)) {
        throw new FixtureParseError(
          '@pin needs an uppercase NAME and a lowercase VALUE — e.g. @pin RB2 low',
          { file, line: raw.line });
      } else {
        throw new FixtureParseError(
          `unknown directive '${raw.text.split(/\s+/)[0]}' (allowed: `
          + '@advance-time <ms>, @pin <NAME> <VALUE>)', { file, line: raw.line });
      }
    }
  }

  return sc;
}

function unescapeOrThrow(text, file, line) {
  try {
    return unescapeBytes(text, line);
  } catch (e) {
    throw new FixtureParseError(e.message, { file, line });
  }
}

// ---------------------------------------------------------------------------
// Canonical serializer. parse -> serialize -> parse is stable: the second
// parse is scenario-equal to the first (source line numbers are provenance
// and are not compared).
// ---------------------------------------------------------------------------
function serializeFixture(sc) {
  const L = [];
  L.push(`scenario: ${sc.id}`);
  L.push(`profile: ${sc.profile}`);
  if (sc.d9) L.push('d9: true');
  if (sc.channel !== 'ebb') L.push(`channel: ${sc.channel}`);
  for (const s of sc.sources) L.push(`source: ${s}`);
  for (const p of sc.preconditions) L.push(`precondition: ${p}`);
  for (const t of sc.timings) L.push(`timing: ${t}`);
  for (const n of sc.notes) L.push(`notes: ${n}`);
  L.push('');
  for (let i = 0; i < sc.steps.length; i++) {
    const st = sc.steps[i];
    switch (st.kind) {
      case 'send':
        L.push(`--> ${escapeBytes(st.bytes)}`);
        break;
      case 'expect':
        L.push(`<-- ${escapeBytes(st.bytes)}`);
        break;
      case 'silence':
        L.push(st.timeout === DEFAULT_SILENCE_TIMEOUT_MS
          ? '<-- @silence'
          : `<-- @silence timeout=${st.timeout}`);
        break;
      case 'advance-time':
        L.push(`@advance-time ${st.ms}`);
        break;
      case 'pin':
        L.push(`@pin ${st.name} ${st.value}`);
        break;
      default:
        throw new Error(`cannot serialize step kind '${st.kind}'`);
    }
    // Airy canonical form: one blank line after each complete pair or
    // directive group, except at the very end.
    if ((st.kind === 'expect' || st.kind === 'silence') && i < sc.steps.length - 1) {
      L.push('');
    }
  }
  return L.join('\n') + '\n';
}

// Content equality: ignores source line numbers and file paths.
function scenarioEquals(a, b) {
  const { bytesEqual } = require('./bytes');
  if (a.id !== b.id || a.profile !== b.profile || a.d9 !== b.d9 || a.channel !== b.channel) return false;
  if (a.sources.join('\u0000') !== b.sources.join('\u0000')) return false;
  if (a.preconditions.join('\u0000') !== b.preconditions.join('\u0000')) return false;
  if (a.timings.join('\u0000') !== b.timings.join('\u0000')) return false;
  if (a.notes.join('\u0000') !== b.notes.join('\u0000')) return false;
  if (a.steps.length !== b.steps.length) return false;
  for (let i = 0; i < a.steps.length; i++) {
    const x = a.steps[i];
    const y = b.steps[i];
    if (x.kind !== y.kind) return false;
    if (x.kind === 'send' || x.kind === 'expect') {
      if (!bytesEqual(x.bytes, y.bytes)) return false;
    } else if (x.kind === 'silence') {
      if (x.timeout !== y.timeout) return false;
    } else if (x.kind === 'advance-time') {
      if (x.ms !== y.ms) return false;
    } else if (x.kind === 'pin') {
      if (x.name !== y.name || x.value !== y.value) return false;
    }
  }
  return true;
}

module.exports = {
  FixtureParseError,
  parseFixture,
  serializeFixture,
  scenarioEquals,
  PROFILES,
  DEFAULT_SILENCE_TIMEOUT_MS,
};
