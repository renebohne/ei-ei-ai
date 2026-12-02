/**
 * Transport framing — issue 015, RED phase (test engineer).
 *
 * `./framing.js` (LineSplitter + ResponseFramer) does not exist yet: every
 * test below is red until the green phase implements it. This file IS the
 * framing contract. The normative rules come from `protocol/fixture-seeds.md`
 * §0.3, which postdates issue 015's file and supersedes its plain
 * "\r\n splitting" phrasing. Byte-exact rows cited inline come from the
 * seed tables (§3.1, §3.2, §3.5, §3.7, §3.8, §3.3, §5).
 *
 * LineSplitter — one tolerant splitter for all three profiles
 * (legacy/eieiai uniform `\r\n` is a subset of the tolerance):
 * - Every 0x0D and every 0x0A byte terminates a line on its own; the CR/LF
 *   pair is never matched (§0.3 ebb rule 1). Reason: ebb data lines end
 *   `\n\r` (QP/QM/QS/ES) while other ebb lines end `\r\n` (QB/QL/QN/QG/V)
 *   — both orders occur in one session (§0.1).
 * - Empty segments between consecutive terminators are dropped: no profile
 *   sends a meaningful empty line, and dropping them keeps `OK\r\n` from
 *   producing a phantom second frame. (Resolved ambiguity — flagged in the
 *   red report.)
 * - Bytes are buffered raw; a line is decoded only when its terminator
 *   arrives, so OS chunk boundaries can never corrupt line content.
 * - Oversize guard (the "escape" behavior the issue asks to have
 *   documented; the EBB subset has no escape character — §0 defines none):
 *   when a pending line exceeds `maxLineBytes` the splitter discards that
 *   line — everything up to and including its next terminator — counting
 *   one drop, then resyncs. The default cap must pass every legal line
 *   (longest seed line: the 61-byte legacy version line, §3.1) while still
 *   bounding an unterminated flood.
 *
 * ResponseFramer — per-profile response boundaries:
 * - Exactly two things complete a response: an exact `OK` line, or
 *   line-idle — `idleMs` with no new line since the LAST one (the window
 *   resets per line). Line-idle is what makes the three ebb no-`OK`
 *   responses complete (QM, QG, V — §0.3 ebb rule 2; QG and V were missing
 *   from the issue's quirk list, see seeds §7.3) and the legacy/eieiai version
 *   lines complete the same way (§3.1: no OK after the version line on any
 *   profile).
 * - Error lines are classified but never response-completing on their
 *   own: legacy's byte-exact `SP,2` double response `unknown CMD\r\nOK\r\n`
 *   (§3.3 / N10) is ONE response completed by its OK; eieiai's single-line
 *   `unknown CMD` errors (N25) and ebb's `!` errors (N14–N16) complete
 *   via line-idle.
 * - Classification is by line shape only: ebb — any line starting with `!`
 *   (§0.3 ebb rule 4; UBW-derived family, D9 — never match error text);
 *   legacy/eieiai — the exact `unknown CMD` line (§0.1).
 * - The ebb `QM,`-prefixed data line passes through verbatim (§0.3 ebb
 *   rule 3); parsing its fields belongs to the EBB client.
 *
 * Deliberately out of scope for 015 (future mapping points, not TODOs):
 * legacy zero-byte silence rows (§5 N8/N9) are EBB-client wait-for-OK
 * timeouts; `QG` bitmask interpretation (§0.3 ebb rule 5) is EBB-client;
 * eieiai `{`-prefixed JSON lines (PP§5.7) are routed above the framer; the
 * golden-fixture loader is issue 003.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LineSplitter, ResponseFramer } from './framing.js';
import type { DeviceResponse } from './framing.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('LineSplitter — tolerant byte stream to response lines (§0.3 rule 1)', () => {
  it('splits a CRLF-terminated line', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('OK\r\n'))).toEqual(['OK']);
  });

  it('accepts a lone CR terminator', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('OK\r'))).toEqual(['OK']);
  });

  it('accepts a lone LF terminator', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('1\n'))).toEqual(['1']);
  });

  it('frames an ebb LF-CR data line followed by a CRLF OK in one stream (§3.5 QP: `1\\n\\rOK\\r\\n`)', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('1\n\rOK\r\n'))).toEqual(['1', 'OK']);
  });

  it('treats \\n\\r and \\r\\n identically — never matches on the pair', () => {
    const crlf = new LineSplitter();
    const lfcr = new LineSplitter();
    expect(crlf.push(enc('OK\r\n'))).toEqual(['OK']);
    expect(lfcr.push(enc('OK\n\r'))).toEqual(['OK']);
    expect(crlf.droppedLines).toBe(0);
    expect(lfcr.droppedLines).toBe(0);
  });

  it("does not emit the pair's second terminator byte as an empty line", () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('OK\r'))).toEqual(['OK']);
    expect(splitter.push(enc('\n'))).toEqual([]);
  });

  it('drops empty segments between consecutive terminators', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('\r\n\r\n'))).toEqual([]);
    expect(splitter.push(enc('OK\r\n\r\nOK\r\n'))).toEqual(['OK', 'OK']);
  });

  it('reassembles a line fed one byte at a time (byte-split boundaries inside a line)', () => {
    const splitter = new LineSplitter();
    const line = 'EBBv13_and_above Protocol emulated by eieiai V0.1';
    const out: string[] = [];
    for (const ch of line) out.push(...splitter.push(enc(ch)));
    expect(out).toEqual([]);
    expect(splitter.push(enc('\r\n'))).toEqual([line]);
  });

  it('handles chunk boundaries mid-line and between the CR and LF of a pair', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(enc('QM,0,0,0'))).toEqual([]);
    expect(splitter.push(enc(',0\n'))).toEqual(['QM,0,0,0,0']); // ebb QM data ends LF-CR (§3.7)
    expect(splitter.push(enc('\r'))).toEqual([]); // the CR of the \n\r pair: empty segment, dropped
    expect(splitter.push(enc('OK\r'))).toEqual(['OK']);
    expect(splitter.push(enc('\n'))).toEqual([]);
  });

  it('is chunking-invariant: byte-by-byte and whole-buffer feeds produce identical lines (mixed ebb endings, §0.1)', () => {
    const bytes =
      '1\n\rOK\r\n' + // QP boot (§3.5: LF-CR data + CRLF OK)
      'QM,1,1,1,0\n\r' + // QM mid-move (§3.7: LF-CR, no OK)
      'D0\r\n' + // QG boot (§3.8: CRLF, no OK)
      'EBBv13_and_above EB Firmware Version 2.4.2\r\n'; // V (§3.1: CRLF, no OK)
    const expected = [
      '1',
      'OK',
      'QM,1,1,1,0',
      'D0',
      'EBBv13_and_above EB Firmware Version 2.4.2',
    ];

    const whole = new LineSplitter();
    expect(whole.push(enc(bytes))).toEqual(expected);

    const bytewise = new LineSplitter();
    const lines: string[] = [];
    for (const b of enc(bytes)) lines.push(...bytewise.push(new Uint8Array([b])));
    expect(lines).toEqual(expected);
  });

  it('passes the longest legal seed line (61-byte legacy version, §3.1) with default options', () => {
    const splitter = new LineSplitter();
    const line = 'EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a';
    expect(splitter.push(enc(line + '\r\n'))).toEqual([line]);
  });

  it('at an explicit cap passes maxLineBytes exactly and drops one byte over', () => {
    const splitter = new LineSplitter({ maxLineBytes: 63 }); // cross-profile legal cap (§0.1 input-limits row)
    expect(splitter.push(enc('A'.repeat(63) + '\r\n'))).toEqual(['A'.repeat(63)]);
    expect(splitter.push(enc('A'.repeat(64) + '\r\n'))).toEqual([]);
    expect(splitter.droppedLines).toBe(1);
  });

  it('discards an oversized line whole and resyncs at the next terminator', () => {
    const splitter = new LineSplitter({ maxLineBytes: 63 });
    expect(splitter.push(enc('A'.repeat(200) + '\r\n'))).toEqual([]);
    expect(splitter.droppedLines).toBe(1);
    expect(splitter.push(enc('OK\r\n'))).toEqual(['OK']); // no garbage tail survives
    expect(splitter.droppedLines).toBe(1);
  });

  it('counts one drop per oversized line, not per byte', () => {
    const splitter = new LineSplitter({ maxLineBytes: 8 });
    splitter.push(enc('A'.repeat(20) + '\r\n'));
    splitter.push(enc('A'.repeat(20) + '\r\n'));
    expect(splitter.droppedLines).toBe(2);
    expect(splitter.push(enc('OK\r\n'))).toEqual(['OK']);
  });

  it('bounds buffering on an unterminated flood — the guard fires without a terminator', () => {
    const splitter = new LineSplitter(); // default options
    expect(splitter.push(new Uint8Array(100_000).fill(0x41))).toEqual([]);
    expect(splitter.droppedLines).toBeGreaterThanOrEqual(1); // it did not buffer 100 KB
    expect(splitter.push(enc('\r\n'))).toEqual([]); // the first terminator resyncs the stream
    expect(splitter.push(enc('OK\r\n'))).toEqual(['OK']);
  });
});

describe('ResponseFramer — response boundaries per profile (§0.3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const collectInto = (framer: ResponseFramer): DeviceResponse[] => {
    const got: DeviceResponse[] = [];
    framer.onResponse((r: DeviceResponse) => got.push(r));
    return got;
  };

  it('completes an OK-terminated response on the OK line and cancels the idle timer', async () => {
    const framer = new ResponseFramer({ profile: 'legacy', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('1'); // legacy QP data line (§3.5)
    expect(got).toEqual([]);
    framer.pushLine('OK');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['1', 'OK'], completedBy: 'ok', error: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(got).toHaveLength(1); // idle timer was cancelled — no phantom response
  });

  it('completes a bare-OK response (eieiai EM,1,1 → OK only, §3.2)', () => {
    const framer = new ResponseFramer({ profile: 'eieiai', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('OK');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['OK'], completedBy: 'ok', error: false });
  });

  it("frames legacy SP,2's byte-exact double response as ONE response (§3.3 / N10)", async () => {
    const framer = new ResponseFramer({ profile: 'legacy', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('unknown CMD');
    expect(got).toEqual([]); // the error line does not complete the response
    framer.pushLine('OK');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      lines: ['unknown CMD', 'OK'],
      completedBy: 'ok',
      error: true,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(got).toHaveLength(1);
  });

  it('completes ebb QM on line-idle — no OK ever comes — and passes the QM,-prefixed line verbatim (§3.7)', async () => {
    const framer = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('QM,0,0,0,0');
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(49);
    expect(got).toEqual([]); // idle not yet elapsed
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['QM,0,0,0,0'], completedBy: 'idle', error: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(got).toHaveLength(1); // no phantom after idle completion either
  });

  it('completes ebb QG on line-idle (§3.8 — second of the three no-OK responses, §7.3)', async () => {
    const framer = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('D0'); // ebb QG boot byte (§3.8)
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['D0'], completedBy: 'idle', error: false });
  });

  it('completes the ebb version line on line-idle (§3.1 — third no-OK response, §7.3)', async () => {
    const framer = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('EBBv13_and_above EB Firmware Version 2.4.2');
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      lines: ['EBBv13_and_above EB Firmware Version 2.4.2'],
      completedBy: 'idle',
      error: false,
    });
  });

  it('completes the eieiai version handshake line on line-idle (§3.1 eieiai row: no OK after the version line)', async () => {
    const framer = new ResponseFramer({ profile: 'eieiai', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('EBBv13_and_above Protocol emulated by eieiai V0.1');
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      lines: ['EBBv13_and_above Protocol emulated by eieiai V0.1'],
      completedBy: 'idle',
      error: false,
    });
  });

  it('classifies ebb "!…"-prefixed lines as errors by prefix only, never by text (§0.3 rule 4; N14)', async () => {
    const framer = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine("!8 Err:Unknown command 'ZZ'"); // N14 bytes (UBW family, D9)
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ["!8 Err:Unknown command 'ZZ'"], completedBy: 'idle', error: true });

    const framer2 = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got2 = collectInto(framer2);
    framer2.pushLine('!0 Err:not in any documented table'); // proves text independence
    await vi.advanceTimersByTimeAsync(50);
    expect(got2).toHaveLength(1);
    expect(got2[0]).toMatchObject({ lines: ['!0 Err:not in any documented table'], completedBy: 'idle', error: true });
  });

  it('classifies eieiai "unknown CMD" as an error and completes it on idle (N25: eieiai errors carry no OK)', async () => {
    const framer = new ResponseFramer({ profile: 'eieiai', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('unknown CMD');
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['unknown CMD'], completedBy: 'idle', error: true });
  });

  it('measures line-idle from the last line, so a slowly-arriving multi-line response completes as one', async () => {
    // No seed row is multi-line-without-OK; this pins the generic idle
    // semantics (the idle window resets per line) — flagged in the red report.
    const framer = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('A');
    await vi.advanceTimersByTimeAsync(30);
    framer.pushLine('B'); // resets the idle window
    await vi.advanceTimersByTimeAsync(49);
    expect(got).toEqual([]); // not idle yet since B
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['A', 'B'], completedBy: 'idle', error: false });
  });

  it('starts a fresh response after one completes — eieiai QM then QP back-to-back (§3.7/§3.5)', async () => {
    const framer = new ResponseFramer({ profile: 'eieiai', idleMs: 50 });
    const got = collectInto(framer);
    framer.pushLine('QM,0,0,0,0');
    framer.pushLine('OK');
    framer.pushLine('1');
    framer.pushLine('OK');
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ lines: ['QM,0,0,0,0', 'OK'], completedBy: 'ok', error: false });
    expect(got[1]).toMatchObject({ lines: ['1', 'OK'], completedBy: 'ok', error: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(got).toHaveLength(2); // no phantoms
  });

  it('composes with LineSplitter: raw ebb QM bytes become one idle-completed response', async () => {
    const splitter = new LineSplitter();
    const framer = new ResponseFramer({ profile: 'ebb', idleMs: 50 });
    const got = collectInto(framer);
    for (const line of splitter.push(enc('QM,0,0,0,0\n\r'))) framer.pushLine(line);
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ lines: ['QM,0,0,0,0'], completedBy: 'idle', error: false });
  });

  it('composes with LineSplitter: raw legacy SP,2 bytes become one OK-completed, error-flagged response', async () => {
    const splitter = new LineSplitter();
    const framer = new ResponseFramer({ profile: 'legacy', idleMs: 50 });
    const got = collectInto(framer);
    for (const line of splitter.push(enc('unknown CMD\r\nOK\r\n'))) framer.pushLine(line);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      lines: ['unknown CMD', 'OK'],
      completedBy: 'ok',
      error: true,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(got).toHaveLength(1);
  });
});
