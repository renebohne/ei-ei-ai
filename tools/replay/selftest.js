'use strict';
/*
 * Replay-harness self-test — issue 003's red-phase artifact.
 *
 * Run:  node tools/replay/selftest.js
 *   or: node tools/replay/replay.js --self-test
 *
 * Proves the three properties the issue demands of the harness:
 *   (a) a known-good fixture passes,
 *   (b) a deliberately corrupted fixture fails loudly with a useful diff,
 *   (c) parse -> serialize -> parse is stable,
 * plus the corpus contract for protocol/fixtures/:
 *   every file parses, round-trips, ids/naming/D9 rules hold,
 *   negative fixtures N1..N29 exist with the right profiles,
 *   and every v1 command (must + should tier) is exercised on all
 *   three profiles (ebb / legacy / eieiai).
 *
 * No npm dependencies. Exits 0 on green, 1 on any failure.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXTURES = path.join(ROOT, 'protocol', 'fixtures');

// ---------------------------------------------------------------------------
// Load the modules under test. When the harness does not exist yet this is
// the red phase: fail loudly with the exact reason instead of crashing.
// ---------------------------------------------------------------------------
let lib = null;
try {
  lib = {
    bytes: require('./lib/bytes'),
    parse: require('./lib/parse'),
    diff: require('./lib/diff'),
    run: require('./lib/run'),
    corpus: require('./lib/corpus'),
  };
} catch (e) {
  console.error('SELF-TEST RED — harness modules missing or broken:');
  console.error('  ' + e.message);
  console.error('Expected tools/replay/lib/{bytes,parse,diff,run,corpus}.js.');
  console.error('Implement the harness, then re-run.');
  process.exit(1);
}

const {
  unescapeBytes, escapeBytes, bytesToLatin1, latin1ToBytes, bytesEqual,
} = lib.bytes;
const {
  parseFixture, serializeFixture, scenarioEquals, FixtureParseError,
} = lib.parse;
const { runScenario } = lib.run;
const { validateCorpus } = lib.corpus;

// ---------------------------------------------------------------------------
// Tiny check framework.
// ---------------------------------------------------------------------------
const checks = [];
let passed = 0;
let failed = 0;

function test(name, fn) { checks.push({ name, fn }); }
function ok(cond, msg) { if (!cond) throw new Error(msg); }
function eq(actual, expectedVal, msg) {
  if (actual !== expectedVal) {
    throw new Error(`${msg}: expected ${JSON.stringify(expectedVal)}, got ${JSON.stringify(actual)}`);
  }
}
function throwsWith(fn, substring, msg) {
  let threw = null;
  try { fn(); } catch (e) { threw = e; }
  ok(threw !== null, `${msg}: expected a throw, nothing was thrown`);
  ok(threw.message.includes(substring),
    `${msg}: error message ${JSON.stringify(threw.message)} does not contain ${JSON.stringify(substring)}`);
  return threw;
}
function deepEq(actual, expectedVal, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expectedVal);
  ok(a === b, `${msg}:\n  expected: ${b}\n  actual:   ${a}`);
}

// ---------------------------------------------------------------------------
// Inline fixture texts used by the harness's own tests. These are harness
// test data, not protocol fixtures.
// ---------------------------------------------------------------------------
const EIEIAI_VERSION = 'EBBv13_and_above Protocol emulated by eieiai V0.1';

const GOOD_TEXT = [
  '# harness self-test fixture - eieiai version handshake (matrix 3.1)',
  'scenario: eieiai-selftest-version',
  'profile: eieiai',
  'source: protocol/ebb-commands.md 3.1 (DEC3 + DEC24)',
  'precondition: both cases answered, no OK after the version line',
  '',
  '--> v\\r',
  `<-- ${EIEIAI_VERSION}\\r\\n`,
  '',
  '--> V\\r',
  `<-- ${EIEIAI_VERSION}\\r\\n`,
  '',
].join('\n');

const RICH_TEXT = [
  '# harness self-test fixture - exercises every key, step kind and escape',
  'scenario: ebb-selftest-rich',
  'profile: ebb',
  'd9: true',
  'source: inline self-test',
  'source: second source line is kept in order',
  'precondition: pins low, a literal backslash byte, and \\xHH escapes',
  'timing: none - byte-exact replay only',
  'notes: parse -> serialize must be stable',
  '',
  '@pin RB2 low',
  '@pin RB5 low',
  '',
  '--> A\\x42C\\r',
  '<-- OK\\x0D\\n',
  '',
  '--> ZZ\\\\q\\r',
  '<-- !8 Err:Unknown command \'ZZ\'\\r\\n',
  '',
  '--> QP\\r',
  '<-- @silence timeout=1500',
  '',
  '@advance-time 1500',
  '',
  '--> EM,1,1\\r',
  '<-- OK\\r\\n',
  '',
].join('\n');

// ---------------------------------------------------------------------------
// Byte codec.
// ---------------------------------------------------------------------------
test('bytes: unescape decodes \\r \\n \\\\ and printable ASCII', () => {
  eq(bytesToLatin1(unescapeBytes('V\\r')), 'V\r', 'V\\r');
  eq(bytesToLatin1(unescapeBytes('OK\\r\\n')), 'OK\r\n', 'OK\\r\\n');
  eq(bytesToLatin1(unescapeBytes('a\\\\b')), 'a\\b', 'backslash');
});

test('bytes: unescape decodes \\xHH (upper and lower hex)', () => {
  eq(bytesToLatin1(unescapeBytes('OK\\x0D\\x0A')), 'OK\r\n', 'upper hex');
  eq(bytesToLatin1(unescapeBytes('\\x41\\x42')), 'AB', 'lower hex');
});

test('bytes: unescape rejects malformed escapes loudly', () => {
  throwsWith(() => unescapeBytes('\\q', 3), 'unknown escape', '\\q');
  throwsWith(() => unescapeBytes('\\x1G', 3), 'malformed \\xHH', '\\x1G');
  throwsWith(() => unescapeBytes('\\x4', 3), 'malformed \\xHH', 'short hex');
  throwsWith(() => unescapeBytes('trailing\\', 3), 'unknown escape', 'lone trailing backslash');
});

test('bytes: unescape rejects raw non-printable / non-ASCII bytes', () => {
  throwsWith(() => unescapeBytes('a\tb', 1), 'not printable ASCII', 'raw tab');
  throwsWith(() => unescapeBytes('caf\u00e9', 1), 'not printable ASCII', 'raw non-ASCII');
  throwsWith(() => unescapeBytes('a\rb', 1), 'not printable ASCII', 'raw CR reaches the codec');
});

test('bytes: escape is the canonical inverse of unescape', () => {
  const samples = ['V\\r', 'OK\\r\\n', 'a\\\\b', 'OK\\x0D\\n', 'unknown CMD\\r\\n'];
  for (const s of samples) {
    const round = escapeBytes(unescapeBytes(s));
    eq(bytesToLatin1(unescapeBytes(round)), bytesToLatin1(unescapeBytes(s)), `round trip of ${s}`);
  }
  eq(escapeBytes(unescapeBytes('A\\x42C\\r')), 'ABC\\r', 'canonicalization folds \\xHH of printable bytes');
  eq(escapeBytes(Uint8Array.from([0x07])), '\\x07', 'control byte escapes as \\xHH');
});

test('bytes: bytesEqual and latin1 helpers behave', () => {
  ok(bytesEqual(unescapeBytes('OK\\r\\n'), unescapeBytes('OK\\r\\n')), 'equal arrays');
  ok(!bytesEqual(unescapeBytes('OK\\r\\n'), unescapeBytes('OK\\n\\r')), 'swapped endings differ');
  eq(bytesToLatin1(latin1ToBytes('OK\r\n')), 'OK\r\n', 'latin1 round trip');
});

// ---------------------------------------------------------------------------
// Parser: known-good texts.
// ---------------------------------------------------------------------------
test('parse: known-good fixture parses with all fields', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  eq(sc.id, 'eieiai-selftest-version', 'scenario id');
  eq(sc.profile, 'eieiai', 'profile');
  eq(sc.d9, false, 'eieiai never carries d9');
  eq(sc.channel, 'ebb', 'channel defaults to ebb');
  eq(sc.sources.length, 1, 'source lines');
  eq(sc.preconditions.length, 1, 'precondition lines');
  eq(sc.steps.length, 4, 'steps: send + expect twice');
  eq(sc.steps[0].kind, 'send', 'step 0 kind');
  eq(bytesToLatin1(sc.steps[0].bytes), 'v\r', 'step 0 request bytes');
  eq(sc.steps[1].kind, 'expect', 'step 1 kind');
  eq(bytesToLatin1(sc.steps[1].bytes), `${EIEIAI_VERSION}\r\n`, 'step 1 expected bytes');
});

test('parse: rich fixture parses every header key, step kind and escape', () => {
  const sc = parseFixture(RICH_TEXT, { file: 'rich.trace' });
  eq(sc.id, 'ebb-selftest-rich', 'id');
  eq(sc.profile, 'ebb', 'profile');
  eq(sc.d9, true, 'ebb carries d9: true');
  eq(sc.channel, 'ebb', 'channel');
  eq(sc.sources.length, 2, 'repeatable source lines');
  eq(sc.sources[1], 'second source line is kept in order', 'source order preserved');
  eq(sc.timings.length, 1, 'timing lines');
  eq(sc.notes.length, 1, 'notes lines');
  eq(sc.steps.length, 11, 'pin, pin, send, expect, send, expect, send, silence, advance, send, expect');
  eq(sc.steps[0].kind, 'pin', 'step 0 is a pin directive');
  eq(sc.steps[0].name, 'RB2', 'pin name');
  eq(sc.steps[0].value, 'low', 'pin value');
  eq(sc.steps[8].kind, 'advance-time', 'advance-time step');
  eq(sc.steps[8].ms, 1500, 'advance-time arg');
  eq(bytesToLatin1(sc.steps[3].bytes), 'OK\r\n', '\\x0D\\n decodes to CR LF');
  eq(bytesToLatin1(sc.steps[4].bytes), 'ZZ\\q\r', 'literal backslash byte survives');
  eq(sc.steps[7].kind, 'silence', 'silence step');
  eq(sc.steps[7].timeout, 1500, 'silence timeout parsed');
});

test('parse: silence without timeout gets the documented default', () => {
  const sc = parseFixture('scenario: x\nprofile: eieiai\n\n--> EM\\r\n<-- @silence\n', { file: 's.trace' });
  eq(sc.steps[1].timeout, 2000, 'default silence timeout is 2000 ms');
});

test('parse: channel json is accepted on eieiai (issue 002 extension point)', () => {
  // Byte content of JSON scenarios is not normative until issue 002; the
  // point here is that the channel key parses, serializes, and replays
  // exactly like any byte scenario.
  const text = 'scenario: x\nprofile: eieiai\nchannel: json\n'
    + '\n--> {"cmd":"hello"}\\n\n<-- {"ok":true}\\n\n';
  const sc = parseFixture(text, { file: 'json.trace' });
  eq(sc.channel, 'json', 'channel key parsed');
  const again = parseFixture(serializeFixture(sc), { file: 'json-serialized.trace' });
  eq(again.channel, 'json', 'channel survives serialization');
});

test('parse: FixtureParseError carries file and line', () => {
  const err = throwsWith(
    () => parseFixture('scenario: x\nprofile: nope\n', { file: 'bad.trace' }),
    'bad.trace:2', 'error cites file:line');
  ok(err instanceof FixtureParseError, 'error class');
});

// ---------------------------------------------------------------------------
// Parser: every malformed input must fail loudly, never silently.
// ---------------------------------------------------------------------------
const PARSE_ERRORS = [
  ['missing scenario key', 'profile: eieiai\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['missing profile key', 'scenario: x\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['bad profile value', 'scenario: x\nprofile: foo\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['ebb without d9', 'scenario: x\nprofile: ebb\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['ebb with d9 false', 'scenario: x\nprofile: ebb\nd9: false\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['eieiai must not carry d9', 'scenario: x\nprofile: eieiai\nd9: true\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['unknown header key', 'scenario: x\nprofile: eieiai\nfoo: bar\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['duplicate scenario key', 'scenario: x\nscenario: y\nprofile: eieiai\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['header after steps', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n<-- OK\\r\\n\nnotes: late\n'],
  ['raw CR anywhere in the file', 'scenario: x\r\nprofile: eieiai\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['empty header value', 'scenario: x\nprofile: eieiai\nsource:    \n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['response without request', 'scenario: x\nprofile: eieiai\n\n<-- OK\\r\n\n'],
  ['two requests in a row', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n--> v\\r\n<-- OK\\r\\n\n'],
  ['request without response at EOF', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n'],
  ['empty request bytes', 'scenario: x\nprofile: eieiai\n\n--> \n<-- OK\\r\\n\n'],
  ['empty expected bytes instead of @silence', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n<-- \n'],
  ['directive between request and response', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n@advance-time 5\n<-- OK\\r\\n\n'],
  ['bad silence timeout', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n<-- @silence timeout=abc\n'],
  ['zero silence timeout', 'scenario: x\nprofile: eieiai\n\n--> v\\r\n<-- @silence timeout=0\n'],
  ['advance-time without arg', 'scenario: x\nprofile: eieiai\n@advance-time\n'],
  ['negative advance-time', 'scenario: x\nprofile: eieiai\n@advance-time -5\n'],
  ['pin without value', 'scenario: x\nprofile: eieiai\n@pin RB2\n'],
  ['lowercase pin name', 'scenario: x\nprofile: eieiai\n@pin rb2 low\n'],
  ['unknown directive', 'scenario: x\nprofile: eieiai\n@frobnicate 1\n'],
  ['garbage line in header region', 'scenario: x\nprofile: eieiai\nwhat is this\n'],
  ['scenario id with spaces', 'scenario: two words\nprofile: eieiai\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['channel json on non-eieiai profile', 'scenario: x\nprofile: ebb\nd9: true\nchannel: json\n\n--> v\\r\n<-- OK\\r\\n\n'],
  ['bad channel value', 'scenario: x\nprofile: eieiai\nchannel: mqtt\n\n--> v\\r\n<-- OK\\r\\n\n'],
];
for (const [name, text] of PARSE_ERRORS) {
  test(`parse error: ${name}`, () => {
    throwsWith(() => parseFixture(text, { file: 'malformed.trace' }), '', `malformed input "${name}" must throw`);
  });
}

// ---------------------------------------------------------------------------
// (c) parse -> serialize -> parse is stable.
// ---------------------------------------------------------------------------
function plain(sc) {
  return {
    id: sc.id, profile: sc.profile, d9: sc.d9, channel: sc.channel,
    sources: sc.sources, preconditions: sc.preconditions,
    timings: sc.timings, notes: sc.notes,
    steps: sc.steps.map((st) => {
      // NOTE: source line numbers are provenance, not content — the
      // canonical serializer reflows lines, so round-trip equality
      // compares step payloads only.
      const o = { kind: st.kind };
      if (st.kind === 'send' || st.kind === 'expect') o.bytes = bytesToLatin1(st.bytes);
      if (st.kind === 'silence') o.timeout = st.timeout;
      if (st.kind === 'advance-time') o.ms = st.ms;
      if (st.kind === 'pin') { o.name = st.name; o.value = st.value; }
      return o;
    }),
  };
}

test('round-trip: parse -> serialize -> parse is stable (rich fixture)', () => {
  const first = parseFixture(RICH_TEXT, { file: 'rich.trace' });
  const second = parseFixture(serializeFixture(first), { file: 'rich-serialized.trace' });
  deepEq(plain(second), plain(first), 'second parse differs from first');
  ok(scenarioEquals(first, second), 'scenarioEquals agrees');
});

test('round-trip: parse -> serialize -> parse is stable (good fixture)', () => {
  const first = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const second = parseFixture(serializeFixture(first), { file: 'good-serialized.trace' });
  deepEq(plain(second), plain(first), 'second parse differs from first');
});

test('round-trip: serialization is deterministic', () => {
  const first = parseFixture(RICH_TEXT, { file: 'rich.trace' });
  const once = serializeFixture(first);
  const twice = serializeFixture(parseFixture(once, { file: 'once.trace' }));
  eq(twice, once, 'serialize(parse(serialize(x))) must equal serialize(x)');
});

// ---------------------------------------------------------------------------
// (a) + (b) replay against a scripted device.
// ---------------------------------------------------------------------------
// The scripted device speaks exactly the scenario's expected responses and
// records everything it is asked. It stays silent for any request that does
// not byte-match the scripted one, so a corrupted request fails loudly.
function scriptedDevice(scenario, opts = {}) {
  const sends = [];
  for (let i = 0; i < scenario.steps.length; i++) {
    const st = scenario.steps[i];
    if (st.kind !== 'send') continue;
    const reply = scenario.steps[i + 1]; // parser guarantees a response step
    sends.push({ request: bytesToLatin1(st.bytes), reply });
  }
  const state = { resetCalls: 0, feeds: [], controls: [] };
  return {
    profile: opts.profile ?? scenario.profile,
    reset() { state.resetCalls += 1; },
    feed(request) {
      state.feeds.push(request);
      const idx = state.feeds.length - 1;
      const pair = sends[idx];
      if (!pair || pair.request !== request) return '';
      let resp = pair.reply.kind === 'silence' ? '' : bytesToLatin1(pair.reply.bytes);
      const c = opts.corrupt;
      if (c && c.step === idx) {
        if (c.type === 'flip') resp = resp.slice(0, c.at) + String.fromCharCode(resp.charCodeAt(c.at) ^ 0x20) + resp.slice(c.at + 1);
        if (c.type === 'truncate') resp = resp.slice(0, -1);
        if (c.type === 'extend') resp = resp + 'X';
        if (c.type === 'newline-swap') resp = resp.replace(/\r\n$/, '\n');
        if (c.type === 'silent') resp = '';
        if (c.type === 'speak') resp = 'OK\r\n';
      }
      return resp;
    },
    control(directive, arg) {
      state.controls.push({ directive, arg });
      return '';
    },
    _state: state,
  };
}

test('replay: known-good fixture passes against a faithful device', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = scriptedDevice(sc);
  const result = runScenario(sc, dev);
  ok(result.ok, `expected pass, failures: ${JSON.stringify(result.failures)}`);
  eq(result.failures.length, 0, 'no failures');
  eq(result.steps, 4, 'step count reported');
  deepEq(dev._state.feeds, ['v\r', 'V\r'], 'device received the exact request bytes in order');
  eq(dev._state.resetCalls, 1, 'reset() called exactly once');
});

test('replay: directives are forwarded to control() with parsed args', () => {
  const sc = parseFixture(RICH_TEXT, { file: 'rich.trace' });
  const dev = scriptedDevice(sc);
  const result = runScenario(sc, dev);
  ok(result.ok, `expected pass, failures: ${JSON.stringify(result.failures)}`);
  deepEq(dev._state.controls, [
    { directive: 'pin', arg: 'RB2 low' },
    { directive: 'pin', arg: 'RB5 low' },
    { directive: 'advance-time', arg: '1500' },
  ], 'control calls');
});

test('replay: silent steps pass when the device says nothing', () => {
  const sc = parseFixture(
    'scenario: eieiai-selftest-silence\nprofile: eieiai\n\n--> EM\\r\n<-- @silence\n',
    { file: 'silence.trace' });
  const result = runScenario(sc, scriptedDevice(sc));
  ok(result.ok, `expected pass, failures: ${JSON.stringify(result.failures)}`);
});

const CORRUPTIONS = [
  ['flipped byte in response', { type: 'flip', at: 40 }],
  ['CR replaced by bare LF', { type: 'newline-swap' }],
  ['truncated response', { type: 'truncate' }],
  ['response longer than expected', { type: 'extend' }],
  ['device silent when bytes were expected', { type: 'silent' }],
];
for (const [name, corrupt] of CORRUPTIONS) {
  test(`replay: corrupted fixture fails loudly — ${name}`, () => {
    const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
    const dev = scriptedDevice(sc, { corrupt: { step: 1, ...corrupt } });
    const result = runScenario(sc, dev);
    ok(!result.ok, 'corrupted replay must fail');
    eq(result.failures.length, 1, 'exactly one failure');
    const msg = result.failures[0].message;
    ok(msg.includes('step 3'), `failure must cite the step index, got: ${msg}`);
    ok(msg.includes('expected') && msg.includes('actual'),
      `failure must render expected and actual, got: ${msg}`);
  });
}

test('replay: diff pinpoints the first differing byte', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = scriptedDevice(sc, { corrupt: { step: 1, type: 'flip', at: 40 } });
  const result = runScenario(sc, dev);
  const msg = result.failures[0].message;
  ok(msg.includes('first difference at byte offset 40'),
    `diff must name the offset, got: ${msg}`);
  ok(/expected 0x[0-9a-f]{2}/.test(msg), `diff must hex-render the expected byte, got: ${msg}`);
});

test('replay: truncated response reports end-of-response at the offset', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const expectedLen = sc.steps[3].bytes.length;
  const dev = scriptedDevice(sc, { corrupt: { step: 1, type: 'truncate' } });
  const result = runScenario(sc, dev);
  const msg = result.failures[0].message;
  ok(msg.includes('end of response'), `got: ${msg}`);
  ok(msg.includes(`${expectedLen} bytes`) && msg.includes(`${expectedLen - 1} bytes`),
    `both lengths must be shown, got: ${msg}`);
});

test('replay: expected-silence step fails when the device speaks', () => {
  const sc = parseFixture(
    'scenario: eieiai-selftest-silence2\nprofile: eieiai\n\n--> EM\\r\n<-- @silence\n',
    { file: 'silence.trace' });
  const dev = scriptedDevice(sc, { corrupt: { step: 0, type: 'speak' } });
  const result = runScenario(sc, dev);
  ok(!result.ok, 'must fail');
  const msg = result.failures[0].message;
  ok(msg.includes('expected silence'), `message must say silence was expected, got: ${msg}`);
  ok(msg.includes('"OK\\r\\n"'), `message must render the unexpected bytes, got: ${msg}`);
});

test('replay: a corrupted request surfaces as a response mismatch', () => {
  // The device is scripted for the original bytes; a mutated request byte
  // makes the device stay silent and the step fails loudly.
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const mutated = {
    ...sc,
    steps: sc.steps.map((st, i) => (i === 2
      ? { ...st, bytes: unescapeBytes('X\\r') }
      : st)),
  };
  const dev = scriptedDevice(sc); // scripted for the ORIGINAL requests
  const result = runScenario(mutated, dev);
  ok(!result.ok, 'must fail');
  ok(result.failures[0].message.includes('sent 0 bytes'),
    `message must report the empty response, got: ${result.failures[0].message}`);
});

test('replay: device without control() fails loudly on directives', () => {
  const sc = parseFixture(RICH_TEXT, { file: 'rich.trace' });
  const dev = scriptedDevice(sc);
  delete dev.control;
  const result = runScenario(sc, dev);
  ok(!result.ok, 'must fail');
  ok(result.failures[0].message.includes('control'),
    `message must name the missing control() hook, got: ${result.failures[0].message}`);
});

test('replay: profile mismatch is a loud contract error', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = scriptedDevice(sc, { profile: 'ebb' });
  const result = runScenario(sc, dev);
  ok(!result.ok, 'must fail');
  ok(result.failures[0].message.includes('does not match'),
    `message must name the mismatch, got: ${result.failures[0].message}`);
});

test('replay: missing reset() is a loud contract error', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = scriptedDevice(sc);
  delete dev.reset;
  const result = runScenario(sc, dev);
  ok(!result.ok, 'must fail');
  ok(result.failures[0].message.includes('reset'),
    `message must name the missing reset(), got: ${result.failures[0].message}`);
});

test('replay: feed() returning a non-string is a loud contract error', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = { profile: 'eieiai', reset() {}, feed() { return undefined; } };
  const result = runScenario(sc, dev);
  ok(!result.ok, 'must fail');
  ok(result.failures[0].message.includes('must return a string'),
    `got: ${result.failures[0].message}`);
});

test('replay: feed() throwing is caught and reported', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = { profile: 'eieiai', reset() {}, feed() { throw new Error('boom'); } };
  const result = runScenario(sc, dev);
  ok(!result.ok, 'must fail');
  ok(result.failures[0].message.includes('threw') && result.failures[0].message.includes('boom'),
    `got: ${result.failures[0].message}`);
});

test('replay: a throwing device does not abort the run', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const dev = { profile: 'eieiai', reset() {}, feed() { throw new Error('boom'); } };
  const result = runScenario(sc, dev);
  eq(result.failures.length, 2, 'both request steps report their failure');
});

test('replay: runs are deterministic', () => {
  const sc = parseFixture(GOOD_TEXT, { file: 'good.trace' });
  const r1 = runScenario(sc, scriptedDevice(sc, { corrupt: { step: 0, type: 'flip', at: 5 } }));
  const r2 = runScenario(sc, scriptedDevice(sc, { corrupt: { step: 0, type: 'flip', at: 5 } }));
  eq(JSON.stringify(r1.failures), JSON.stringify(r2.failures), 'identical failure reports');
});

// ---------------------------------------------------------------------------
// Corrupted fixture FILES must fail validate() loudly, naming file + line.
// (A flipped byte inside expected responses is only detectable at replay
// time — the replay corruption tests above cover it; validate() catches
// syntax, header-contract, and lint corruption.)
// ---------------------------------------------------------------------------
test('validate: corrupted fixture files fail loudly with file and line', () => {
  const tmpBase = path.join(os.tmpdir(), 'opencode');
  fs.mkdirSync(tmpBase, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpBase, 'replay-selftest-'));
  try {
    // Flat naming like the real corpus's <profile>/<basename>.trace rule:
    // scenario id = <profile>-<basename>.
    const good = GOOD_TEXT.replace('scenario: eieiai-selftest-version', 'scenario: eieiai-good');
    fs.writeFileSync(path.join(dir, 'good.trace'), good);
    fs.writeFileSync(path.join(dir, 'bad-syntax.trace'),
      'scenario: eieiai-bad-syntax\nprofile: eieiai\n\n--> v\\r\n<-- OK\r\n\n');
    fs.writeFileSync(path.join(dir, 'bad-d9.trace'),
      'scenario: ebb-bad-d9\nprofile: ebb\n\n--> v\\r\n<-- OK\\r\\n\n');
    fs.writeFileSync(path.join(dir, 'wrong-id.trace'),
      'scenario: legacy-wrong-name\nprofile: legacy\n\n--> v\\r\n<-- EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a\\r\\n\n');

    const report = validateCorpus(dir);
    ok(!report.ok, `validate must fail on a corrupted corpus, errors: ${JSON.stringify(report.errors)}`);
    const all = report.errors.map((e) => `${e.file}:${e.line ?? ''} ${e.message}`).join('\n');
    ok(!all.includes('good.trace'), `the good file must not be flagged, got: ${all}`);
    ok(all.includes('bad-syntax.trace:5'), `must cite file:line for the raw CR, got: ${all}`);
    ok(all.includes('bad-d9.trace'), `must flag the missing d9 flag, got: ${all}`);
    ok(all.includes('wrong-id.trace') && all.includes('legacy-wrong-name'),
      `must flag the id/basename mismatch, got: ${all}`);
    eq(report.stats.files, 4, 'all four files examined');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The real corpus under protocol/fixtures/.
// ---------------------------------------------------------------------------
test('corpus: every fixture parses, lints, and round-trips', () => {
  ok(fs.existsSync(FIXTURES), `protocol/fixtures/ must exist at ${FIXTURES}`);
  const report = validateCorpus(FIXTURES);
  const first = report.errors.slice(0, 5).map((e) => `  ${e.file}:${e.line ?? '?'} ${e.message}`).join('\n');
  ok(report.ok, `corpus validation failed (${report.errors.length} errors):\n${first}`);
});

test('corpus: negative fixtures N1..N29 exist with the right profiles', () => {
  const report = validateCorpus(FIXTURES);
  const nErrors = report.errors.filter((e) => /N\d+/.test(e.message));
  eq(nErrors.length, 0, `N-index errors: ${nErrors.map((e) => e.message).join('; ')}`);
});

test('corpus: every v1 command is exercised on all three profiles', () => {
  const report = validateCorpus(FIXTURES);
  const covErrors = report.errors.filter((e) => e.message.includes('no scenario exercises'));
  eq(covErrors.length, 0, `coverage errors: ${covErrors.map((e) => e.message).join('; ')}`);
});

test('corpus: a real fixture replays green against a faithful device', () => {
  const report = validateCorpus(FIXTURES);
  const anyEieiai = report.fixtures.find((f) => f.scenario.profile === 'eieiai');
  ok(anyEieiai, 'corpus must contain at least one eieiai fixture');
  const result = runScenario(anyEieiai.scenario, scriptedDevice(anyEieiai.scenario));
  ok(result.ok, `replay of ${anyEieiai.scenario.id} failed: ${JSON.stringify(result.failures)}`);
});

test('corpus: D9 flags — every ebb scenario carries d9, others never', () => {
  const report = validateCorpus(FIXTURES);
  const ebb = report.fixtures.filter((f) => f.scenario.profile === 'ebb');
  ok(ebb.length > 0, 'corpus must contain ebb fixtures');
  ok(ebb.every((f) => f.scenario.d9 === true), 'every ebb scenario must carry d9: true');
  const others = report.fixtures.filter((f) => f.scenario.profile !== 'ebb');
  ok(others.every((f) => f.scenario.d9 === false), 'legacy/eieiai scenarios must never carry d9');
});

// ---------------------------------------------------------------------------
function run() {
  for (const { name, fn } of checks) {
    try {
      fn();
      passed += 1;
      console.log(`ok ${passed + failed} - ${name}`);
    } catch (e) {
      failed += 1;
      console.error(`not ok ${passed + failed} - ${name}`);
      console.error('    ' + String(e.message).split('\n').join('\n    '));
    }
  }
  const total = passed + failed;
  console.log(`\n${passed}/${total} checks passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

if (require.main === module) {
  process.exit(run());
}

module.exports = { run };
