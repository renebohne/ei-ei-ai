/**
 * Golden-corpus loader — issue 018 RED-phase test scaffolding (test engineer).
 *
 * NOT a production module. Vitest's test-discovery pattern matches only
 * `*.test.ts` files, so this filename is never run as a test; `vite build`
 * never reaches it (only test files import it), and production code must
 * not import it. It exists so the 018 tests
 * script MockTransport from the byte-exact rows in
 * `protocol/fixtures/{ebb,legacy,eieiai}/` instead of retyping wire bytes —
 * the same pattern detect.test.ts uses inline, factored out because three 018
 * test files share it. The green phase (018) delivers `client.ts` only; this
 * file is not part of that surface.
 *
 * Trace format (issue 003): a `--> <escaped bytes>` line opens an exchange;
 * every following `<-- <escaped bytes>` line belongs to it; all other lines
 * are metadata (`#` comments, `scenario:`/`source:`/`timing:` headers,
 * `@advance-time` choreography) and are ignored — the loader maps BYTE rows
 * only; timing choreography is the test's fake-timer business. A response
 * line of exactly `<-- @silence` (the legacy §5.2 silence rows) means zero
 * bytes back and maps onto a step with no `response` — MockTransport's
 * silence.
 *
 * Each exchange maps mechanically onto a ScriptStep: request bytes →
 * `expect` (the mock rejects any other written bytes, so a corpus row doubles
 * as a byte-discipline assertion), the concatenated response lines →
 * `response` delivered as ONE read chunk (chunk boundaries are irrelevant to
 * the LineSplitter, so one chunk per exchange is faithful).
 */

import { readFileSync } from 'node:fs';
import type { ScriptStep } from '../transport/mock.js';

/** Fixture directory names under `protocol/fixtures/`. */
export type CorpusDir = 'ebb' | 'legacy' | 'eieiai';

/** One `--> request` exchange with the response bytes that follow it. */
export interface TraceExchange {
  /** Wire bytes of the request, terminators included (e.g. `SM,1000,400,0\r`). */
  request: string;
  /**
   * Wire bytes of the whole response (all `<--` lines concatenated), or null
   * when the trace marks the exchange `@silence` — zero bytes back.
   */
  response: string | null;
}

/** Trace files record `\r`/`\n` as two literal characters; unescape to bytes. */
function unescapeWire(text: string): string {
  return text.replaceAll('\\r', '\r').replaceAll('\\n', '\n');
}

/** Loads one trace file into its request/response exchanges, in file order. */
export function loadExchanges(dir: CorpusDir, traceName: string): TraceExchange[] {
  const url = new URL(`../../../protocol/fixtures/${dir}/${traceName}.trace`, import.meta.url);
  const exchanges: TraceExchange[] = [];
  let responseLines: string[] = [];
  let silence = false;
  const closeCurrent = (): void => {
    const current = exchanges.at(-1);
    if (current !== undefined) {
      current.response = silence && responseLines.length === 0 ? null : responseLines.join('');
    }
  };
  for (const rawLine of readFileSync(url, 'utf8').split('\n')) {
    const line = rawLine.trimEnd();
    if (line.startsWith('--> ')) {
      closeCurrent();
      exchanges.push({ request: unescapeWire(line.slice(4)), response: '' });
      responseLines = [];
      silence = false;
    } else if (exchanges.length > 0 && line.startsWith('<-- ')) {
      const wire = line.slice(4);
      if (wire === '@silence') {
        silence = true;
      } else {
        responseLines.push(unescapeWire(wire));
      }
    }
    // Every other line is trace metadata — no bytes live in it.
  }
  closeCurrent();
  return exchanges;
}

/**
 * Maps a trace's exchanges onto MockTransport steps, in file order: request →
 * `expect`, response → `response`, `@silence` → a step with no response.
 * (`delayMs` stays the test's choreography — traces carry no per-row latency.)
 */
export function traceSteps(dir: CorpusDir, traceName: string): ScriptStep[] {
  return loadExchanges(dir, traceName).map((exchange) =>
    exchange.response === null
      ? { expect: exchange.request }
      : { expect: exchange.request, response: exchange.response },
  );
}

/**
 * The exact response bytes for one request row of a trace — the
 * byte-authoritative way to script a single exchange. Throws when the row is
 * missing or silent, so a corpus change that breaks a test's assumption fails
 * loudly instead of silently scripting nothing.
 */
export function traceResponse(dir: CorpusDir, traceName: string, request: string): string {
  const exchange = loadExchanges(dir, traceName).find((e) => e.request === request);
  if (exchange === undefined || exchange.response === null) {
    throw new Error(`no response row for '--> ${request}' in ${dir}/${traceName}.trace`);
  }
  return exchange.response;
}
