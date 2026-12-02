'use strict';
/*
 * Scenario replay runner (issue 003).
 *
 * Feeds a parsed scenario's request bytes, in order, to a device
 * implementation and diffs every response byte-for-byte.
 *
 * Device contract (synchronous, no I/O in the harness):
 *
 *   device = {
 *     profile: string,               // must equal scenario.profile
 *     reset(),                       // required: restore boot state; the
 *                                    // harness calls it once before step 1
 *     feed(request: string): string, // required: full response bytes for
 *                                    // the request; '' when the device is
 *                                    // silent. Strings are latin1 views:
 *                                    // charCodeAt(i) is byte i.
 *     control(directive: string, arg: string): string | undefined,
 *                                    // required iff the scenario uses @
 *                                    // directives. directive is
 *                                    // 'advance-time' (arg: millisecond
 *                                    // count) or 'pin' (arg: 'NAME value').
 *                                    // Must not emit response bytes; any
 *                                    // returned string is treated as an
 *                                    // unexpected emission and fails.
 *   }
 *
 * runScenario never throws for device misbehavior — every violation becomes
 * a failure entry with a fully rendered message, and the run continues so
 * one pass reports every mismatch.
 */

const { bytesToLatin1, latin1ToBytes, bytesEqual } = require('./bytes');
const {
  describeMismatch, describeSilenceViolation, describeDirectiveEmission,
} = require('./diff');

function runScenario(scenario, device) {
  const failures = [];
  const sid = scenario.id;

  const contract = (message) => failures.push({ kind: 'error', stepIndex: null, message });

  if (!device || typeof device !== 'object') {
    contract(`scenario '${sid}': device must be an object implementing `
      + '{ profile, reset(), feed(request) }');
    return finish(scenario, failures);
  }
  if (typeof device.feed !== 'function') {
    contract(`scenario '${sid}': device must implement feed(request) -> response string`);
  }
  if (typeof device.reset !== 'function') {
    contract(`scenario '${sid}': device must implement reset() — scenarios replay from boot state`);
  }
  if (typeof device.profile !== 'string' || device.profile !== scenario.profile) {
    contract(`scenario '${sid}': device profile '${String(device.profile)}' does not match `
      + `scenario profile '${scenario.profile}'`);
  }
  if (failures.length > 0) return finish(scenario, failures);

  try {
    device.reset();
  } catch (e) {
    contract(`scenario '${sid}': device.reset() threw: ${e.message}`);
  }

  let pending = null; // { stepIndex, response } for the request in flight

  scenario.steps.forEach((st, i) => {
    if (st.kind === 'send') {
      let resp = '';
      let poisoned = false;
      try {
        resp = device.feed(bytesToLatin1(st.bytes));
      } catch (e) {
        failures.push({
          kind: 'error', stepIndex: i,
          message: `scenario '${sid}' step ${i}: device.feed() threw: ${e.message}`,
        });
        poisoned = true;
        resp = '';
      }
      if (typeof resp !== 'string') {
        failures.push({
          kind: 'error', stepIndex: i,
          message: `scenario '${sid}' step ${i}: device.feed() must return a string `
          + `(got ${typeof resp}) — return '' when the device is silent`,
        });
        poisoned = true;
        resp = '';
      }
      // A faulted feed already reported its own error; do not also emit a
      // bogus "sent 0 bytes" mismatch for the paired expect step.
      pending = { stepIndex: i, response: resp, poisoned };
      return;
    }

    if (st.kind === 'expect') {
      if (pending && pending.poisoned) { pending = null; return; }
      let actual;
      try {
        actual = latin1ToBytes(pending ? pending.response : '');
      } catch (e) {
        failures.push({
          kind: 'error', stepIndex: i,
          message: `scenario '${sid}' step ${i}: device.feed() returned non-latin1 characters: ${e.message}`,
        });
        pending = null;
        return;
      }
      if (!bytesEqual(actual, st.bytes)) {
        const reqStep = pending ? scenario.steps[pending.stepIndex] : st;
        failures.push({
          kind: 'mismatch', stepIndex: i,
          message: describeMismatch({
            scenarioId: sid,
            stepIndex: i,
            request: reqStep && reqStep.kind === 'send' ? reqStep.bytes : null,
            expected: st.bytes,
            actual,
          }),
        });
      }
      pending = null;
      return;
    }

    if (st.kind === 'silence') {
      if (pending && pending.response !== '') {
        failures.push({
          kind: 'mismatch', stepIndex: i,
          message: describeSilenceViolation({
            scenarioId: sid,
            stepIndex: i,
            timeout: st.timeout,
            actual: latin1ToBytes(pending.response),
          }),
        });
      }
      pending = null;
      return;
    }

    // Directives: @advance-time / @pin
    const directive = st.kind === 'advance-time' ? 'advance-time' : 'pin';
    const arg = st.kind === 'advance-time' ? String(st.ms) : `${st.name} ${st.value}`;
    if (typeof device.control !== 'function') {
      failures.push({
        kind: 'error', stepIndex: i,
        message: `scenario '${sid}' step ${i}: scenario uses @${directive} `
        + 'but the device does not implement control(directive, arg)',
      });
      return;
    }
    let out;
    try {
      out = device.control(directive, arg);
    } catch (e) {
      failures.push({
        kind: 'error', stepIndex: i,
        message: `scenario '${sid}' step ${i}: device.control('${directive}') threw: ${e.message}`,
      });
      return;
    }
    if (typeof out === 'string' && out !== '') {
      failures.push({
        kind: 'mismatch', stepIndex: i,
        message: describeDirectiveEmission({
          scenarioId: sid,
          stepIndex: i,
          directive: st.kind,
          actual: latin1ToBytes(out),
        }),
      });
    }
  });

  return finish(scenario, failures);
}

function finish(scenario, failures) {
  return {
    scenarioId: scenario.id,
    profile: scenario.profile,
    channel: scenario.channel,
    ok: failures.length === 0,
    steps: scenario.steps.length,
    failures,
  };
}

module.exports = { runScenario };
