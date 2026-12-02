'use strict';
/*
 * Byte-diff rendering for replay failures (issue 003).
 *
 * Every failure message must be self-contained: the scenario id, the step
 * index, the request bytes, both byte strings rendered in the fixture
 * escape syntax, and the first differing byte with its offset — so a red
 * replay tells the implementer exactly what to fix without opening a
 * debugger.
 */

const { escapeBytes } = require('./bytes');

const FULL_RENDER_MAX = 72; // escaped chars; longer strings get windowed

function renderBytes(bytes, { maxWidth = FULL_RENDER_MAX } = {}) {
  const esc = escapeBytes(bytes);
  if (esc.length <= maxWidth) {
    return `"${esc}" (${bytes.length} bytes)`;
  }
  const head = esc.slice(0, 24);
  const tail = esc.slice(-24);
  return `"${head}" (+${esc.length - 48} chars) "${tail}" (${bytes.length} bytes)`;
}

function describeByte(b) {
  const hex = b.toString(16).padStart(2, '0');
  const printable = (b >= 0x20 && b <= 0x7e) ? ` '${String.fromCharCode(b)}'` : '';
  return `0x${hex}${printable} (escaped ${escapeBytes(Uint8Array.of(b))})`;
}

function describeMismatch({ scenarioId, stepIndex, request, expected, actual }) {
  const L = [];
  L.push(`scenario '${scenarioId}' step ${stepIndex}: response bytes differ`);
  L.push(`  request  : ${request ? renderBytes(request) : '(none)'}`);
  L.push(`  expected : ${renderBytes(expected)}`);
  L.push(`  actual   : ${renderBytes(actual)}`);

  if (actual.length === 0) {
    L.push(`  device sent 0 bytes (silence) where ${expected.length} bytes were expected`);
    return L.join('\n');
  }

  const min = Math.min(expected.length, actual.length);
  let offset = -1;
  for (let i = 0; i < min; i++) {
    if (expected[i] !== actual[i]) { offset = i; break; }
  }

  if (offset === -1) {
    // Common prefix, different lengths.
    offset = min;
    const kind = actual.length < expected.length ? 'shorter' : 'longer';
    L.push(`  first difference at byte offset ${offset}: `
      + `expected ${describeByte(expected[offset] ?? 0)}, `
      + (actual.length < expected.length ? 'actual: end of response' : describeByte(actual[offset] ?? 0)));
    L.push(`  the response is ${kind} than expected `
      + `(expected ${expected.length} bytes, actual ${actual.length} bytes)`);
  } else {
    L.push(`  first difference at byte offset ${offset}: `
      + `expected ${describeByte(expected[offset])}, actual ${describeByte(actual[offset])}`);
    if (expected.length !== actual.length) {
      L.push(`  lengths differ as well (expected ${expected.length} bytes, actual ${actual.length} bytes)`);
    }
  }
  return L.join('\n');
}

function describeSilenceViolation({ scenarioId, stepIndex, timeout, actual }) {
  return [
    `scenario '${scenarioId}' step ${stepIndex}: `
    + `expected silence (timeout ${timeout} ms) but the device sent ${actual.length} bytes`,
    `  actual   : ${renderBytes(actual)}`,
  ].join('\n');
}

function describeDirectiveEmission({ scenarioId, stepIndex, directive, actual }) {
  return [
    `scenario '${scenarioId}' step ${stepIndex}: `
    + `device emitted ${actual.length} bytes during @${directive} `
    + '— directives must not produce response bytes',
    `  actual   : ${renderBytes(actual)}`,
  ].join('\n');
}

module.exports = {
  renderBytes,
  describeByte,
  describeMismatch,
  describeSilenceViolation,
  describeDirectiveEmission,
};
