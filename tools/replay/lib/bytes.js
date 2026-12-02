'use strict';
/*
 * Byte-string codec for the golden fixture format (issue 003).
 *
 * Fixture files are LF-terminated text. Byte lines (requests, responses)
 * encode bytes as printable ASCII plus escapes:
 *
 *   \r    -> 0x0D        \n    -> 0x0A
 *   \\    -> 0x5C        \xHH  -> byte 0xHH (two hex digits)
 *
 * Raw bytes inside byte lines must be printable ASCII (0x20..0x7E);
 * anything else must be escaped. This keeps fixture files diffable and
 * greppable while remaining byte-exact. charCodeAt(i) of the latin1 view
 * of a byte string is the byte value (all fixture bytes fit a byte).
 */

const PRINTABLE_MIN = 0x20;
const PRINTABLE_MAX = 0x7e;

class ByteFormatError extends Error {
  constructor(message, line = 0) {
    super(message);
    this.name = 'ByteFormatError';
    this.line = line;
  }
}

function unescapeBytes(text, line = 0) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 0x5c) { // backslash escape
      const next = i + 1 < text.length ? text[i + 1] : null;
      if (next === 'r') { out.push(0x0d); i += 2; }
      else if (next === 'n') { out.push(0x0a); i += 2; }
      else if (next === '\\') { out.push(0x5c); i += 2; }
      else if (next === 'x') {
        const hex = text.slice(i + 2, i + 4);
        if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
          throw new ByteFormatError(`malformed \\xHH escape (got "\\x${hex}")`, line);
        }
        out.push(parseInt(hex, 16));
        i += 4;
      } else {
        throw new ByteFormatError(
          `unknown escape "\\${next ?? ''}" (allowed: \\r, \\n, \\\\, \\xHH)`, line);
      }
    } else if (ch >= PRINTABLE_MIN && ch <= PRINTABLE_MAX) {
      out.push(ch);
      i += 1;
    } else {
      throw new ByteFormatError(
        `raw byte 0x${ch.toString(16).padStart(2, '0').toUpperCase()} is not printable ASCII `
        + '— encode it as \\r, \\n or \\xHH', line);
    }
  }
  return Uint8Array.from(out);
}

function escapeBytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x0d) out += '\\r';
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x5c) out += '\\\\';
    else if (b >= PRINTABLE_MIN && b <= PRINTABLE_MAX) out += String.fromCharCode(b);
    else out += `\\x${b.toString(16).padStart(2, '0').toUpperCase()}`;
  }
  return out;
}

function bytesToLatin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function latin1ToBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c > 0xff) {
      throw new ByteFormatError(
        `character U+${c.toString(16).toUpperCase()} does not fit in a byte — `
        + 'device strings must be latin1 (one char per byte)', 0);
    }
    out[i] = c;
  }
  return out;
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

module.exports = {
  ByteFormatError,
  unescapeBytes,
  escapeBytes,
  bytesToLatin1,
  latin1ToBytes,
  bytesEqual,
};
