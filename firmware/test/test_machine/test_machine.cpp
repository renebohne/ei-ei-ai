// Issue 010 — RED phase: formal machine state machine & action queue.
//
// Targets firmware/src/core/machine.hpp. In the red phase that header is an
// inert stub: only the two boot-posture tests and the capacity constant can
// pass; the behavioral core of the spec below must fail until the green
// phase implements it.
//
// Every expectation is contract-backed:
//   DEC2  — ES immediate, queue-clearing, five-value report (matrix §3.9)
//   DEC7  — 16-action FIFO, compile-time constant (matrix §2.1, §2.4)
//   DEC14 — commanded pen reflects the most recent STARTED pen action (§3.5)
//   DEC22 — motor power UNCHANGED across ES (§3.9)
//   DEC23 — EM never zeroes positions; CS is the only zeroing (§3.2, §4.2)
//   matrix §2.2 — boot safety invariants; §2.6 — wire-abstract axes;
//           §2.8 — eieiai execution model; §3.7/§3.8 — QM/QG status mapping.
//
// Timing semantics pinned by this suite (the machine's clock advances only
// through service(now_us)):
//   * An action started by service(T) occupies the active slot over
//     [T, T + duration_us] and completes in the first service() call with
//     (now - T) >= duration_us — UNSIGNED subtraction, wrap-safe (§010 #8).
//   * One service() call completes everything due, pops the next queued
//     action, and starts it at the same instant (its start time is the
//     predecessor's completion instant — deterministic, independent of
//     host polling cadence). A Sync marker executes within that same call
//     and consumes no time.
//   * requestPause() freezes the active action's served time as of the last
//     service() call; resume() measures the remaining time from the
//     machine's internal clock at the resume call; the action then credits
//     its FULL steps (§010 #5).

#include <unity.h>

#include "core/machine.hpp"

using eieiai::core::Action;
using eieiai::core::ActionQueue;
using eieiai::core::ActionType;
using eieiai::core::EnqueueResult;
using eieiai::core::EstopReport;
using eieiai::core::Machine;
using eieiai::core::MachineState;

void setUp() {}
void tearDown() {}

// ---------- builders (Action is a plain aggregate) ----------

static Action makeMove(int32_t s0, int32_t s1, uint32_t dur_us) {
  return Action{ActionType::Move, {s0, s1}, dur_us, 0};
}

static Action makeDelay(uint32_t dur_us) {
  return Action{ActionType::Delay, {0, 0}, dur_us, 0};
}

static Action makePen(bool up, uint32_t settle_us) {
  const uint8_t pu = up ? 1u : 0u;
  return Action{ActionType::Pen, {0, 0}, settle_us, pu};
}

static Action makeSync() { return Action{ActionType::Sync, {0, 0}, 0, 0}; }

static bool accepted(EnqueueResult r) { return r == EnqueueResult::Accepted; }
static bool rejectedState(EnqueueResult r) {
  return r == EnqueueResult::RejectedState;
}
static bool queueFullResult(EnqueueResult r) { return r == EnqueueResult::QueueFull; }

static void assertEstop(const EstopReport& r, uint8_t interrupted,
                         int32_t f0, int32_t f1, int32_t r0, int32_t r1) {
  TEST_ASSERT_EQUAL_UINT8(interrupted, r.interrupted);
  TEST_ASSERT_EQUAL_INT32(f0, r.fifo_steps[0]);
  TEST_ASSERT_EQUAL_INT32(f1, r.fifo_steps[1]);
  TEST_ASSERT_EQUAL_INT32(r0, r.rem_steps[0]);
  TEST_ASSERT_EQUAL_INT32(r1, r.rem_steps[1]);
}

// ---------- state builders (valid paths only) ----------

static void reachIdle(Machine& m) {
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

static void reachRunning(Machine& m, int32_t s0, int32_t s1, uint32_t dur_us) {
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(s0, s1, dur_us))));
  m.service(0);  // pop + start at t=0
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
}

// ===========================================================================
// A. ActionQueue ring (DEC7 — matrix §2.1)
// ===========================================================================

void test_queue_capacity_is_16_dec7() {
  // DEC7: FIFO capacity is a compile-time 16 actions (~256 B on AVR).
  TEST_ASSERT_EQUAL_UINT8(16, ActionQueue::kCapacity);
}

void test_queue_fifo_order_full_boundary_no_overwrite() {
  ActionQueue q;
  TEST_ASSERT_TRUE(q.empty());
  TEST_ASSERT_FALSE(q.full());
  TEST_ASSERT_EQUAL_UINT8(0, q.size());

  // Pushes 1..16 all succeed; the ring is exactly full at 16.
  for (uint8_t i = 0; i < ActionQueue::kCapacity; ++i) {
    TEST_ASSERT_TRUE(q.push(makeMove(i + 1, -(i + 1), 100)));
    TEST_ASSERT_EQUAL_UINT8(i + 1, q.size());
  }
  TEST_ASSERT_TRUE(q.full());
  TEST_ASSERT_EQUAL_UINT8(ActionQueue::kCapacity, q.size());

  // The 17th push fails WITHOUT overwriting anything.
  TEST_ASSERT_FALSE(q.push(makeMove(999, 999, 1)));
  TEST_ASSERT_EQUAL_UINT8(ActionQueue::kCapacity, q.size());
  TEST_ASSERT_TRUE(q.full());

  // Strict FIFO order; the rejected overflow push clobbered nothing.
  for (uint8_t i = 0; i < ActionQueue::kCapacity; ++i) {
    Action out;
    TEST_ASSERT_TRUE(q.pop(out));
    TEST_ASSERT_TRUE(out.type == ActionType::Move);
    TEST_ASSERT_EQUAL_INT32(i + 1, out.steps[0]);
    TEST_ASSERT_EQUAL_INT32(-(i + 1), out.steps[1]);
    TEST_ASSERT_EQUAL_UINT32(100, out.duration_us);
  }
  TEST_ASSERT_TRUE(q.empty());
  TEST_ASSERT_EQUAL_UINT8(0, q.size());
  Action out;
  TEST_ASSERT_FALSE(q.pop(out));  // pop on empty returns false

  // Ring wrap: interleaved push/pop keeps strict FIFO order across the
  // storage boundary.
  for (uint8_t i = 0; i < 10; ++i) {
    TEST_ASSERT_TRUE(q.push(makeMove(100 + i, 0, 1)));
  }
  for (uint8_t i = 0; i < 4; ++i) {
    Action out2;
    TEST_ASSERT_TRUE(q.pop(out2));
    TEST_ASSERT_EQUAL_INT32(100 + i, out2.steps[0]);
  }
  for (uint8_t i = 0; i < 6; ++i) {
    TEST_ASSERT_TRUE(q.push(makeMove(200 + i, 0, 1)));
  }
  TEST_ASSERT_EQUAL_UINT8(12, q.size());
  for (uint8_t i = 0; i < 6; ++i) {
    Action out2;
    TEST_ASSERT_TRUE(q.pop(out2));
    TEST_ASSERT_EQUAL_INT32(104 + i, out2.steps[0]);
  }
  for (uint8_t i = 0; i < 6; ++i) {
    Action out2;
    TEST_ASSERT_TRUE(q.pop(out2));
    TEST_ASSERT_EQUAL_INT32(200 + i, out2.steps[0]);
  }
  TEST_ASSERT_TRUE(q.empty());
}

void test_queue_clear_empties_without_corrupting_storage() {
  ActionQueue q;
  for (uint8_t i = 0; i < 5; ++i) {
    TEST_ASSERT_TRUE(q.push(makeMove(i + 1, 0, 1)));
  }
  q.clear();
  TEST_ASSERT_TRUE(q.empty());
  TEST_ASSERT_EQUAL_UINT8(0, q.size());
  TEST_ASSERT_FALSE(q.full());
  // Storage is reusable after clear; FIFO order restarts from scratch.
  TEST_ASSERT_TRUE(q.push(makeMove(42, -42, 7)));
  Action out;
  TEST_ASSERT_TRUE(q.pop(out));
  TEST_ASSERT_EQUAL_INT32(42, out.steps[0]);
  TEST_ASSERT_EQUAL_INT32(-42, out.steps[1]);
  TEST_ASSERT_EQUAL_UINT32(7, out.duration_us);
}

// ===========================================================================
// B. Boot safety (matrix §2.2) — issue 010 #6
// ===========================================================================

void test_boot_safety_invariants() {
  Machine m;
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  TEST_ASSERT_TRUE(m.penUp());                     // pen up at boot
  TEST_ASSERT_FALSE(m.motorsEnabled());           // motors disabled at boot
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));  // wire-abstract axis 1
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(1));  // wire-abstract axis 2
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());     // queue empty at boot
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_FALSE(m.axisMoving(0));
  TEST_ASSERT_FALSE(m.axisMoving(1));
  TEST_ASSERT_FALSE(m.queueFull());
  // QM idle mirror: QM,0,0,0,0 (matrix §3.7).
  TEST_ASSERT_FALSE(m.canApplyConfig());
}

void test_boot_to_idle_only_via_boot_complete() {
  Machine m;
  // Enqueue is rejected in BOOT; the queue stays empty.
  TEST_ASSERT_TRUE(rejectedState(m.enqueue(makeMove(10, 0, 1000))));
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());

  // service() is a safe no-op in BOOT: ten minutes of injected time
  // neither starts anything nor implicitly completes boot.
  m.service(600000000u);
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());

  // BOOT -> IDLE only via the explicit call.
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_TRUE(m.penUp());
  TEST_ASSERT_FALSE(m.motorsEnabled());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(1));

  // A second bootComplete changes nothing.
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

// ===========================================================================
// C. Exhaustive state-transition matrix (issue 010 "Tests first" #1)
// ===========================================================================
// For every state x trigger: valid triggers take their documented effect;
// invalid triggers change NOTHING (state, queue depth, active action) and
// the machine still completes its pending work afterwards.

void test_matrix_from_boot() {
  // --- invalid triggers from BOOT change nothing ---
  Machine m;
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  TEST_ASSERT_TRUE(rejectedState(m.enqueue(makeMove(1, 1, 100))));
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());
  TEST_ASSERT_FALSE(m.requestPause());
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  TEST_ASSERT_FALSE(m.resume());
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  m.service(5000000);
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_FALSE(m.canApplyConfig());
  // EM is an immediate primitive: effective in BOOT, no state transition,
  // positions untouched (DEC23).
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(m.motorsEnabled());
  TEST_ASSERT_TRUE(m.state() == MachineState::BOOT);
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  m.setMotorsEnabled(false);
  TEST_ASSERT_FALSE(m.motorsEnabled());

  // --- valid triggers from BOOT ---
  Machine m2;
  EstopReport r = m2.emergencyStop();  // ES accepted in EVERY state
  assertEstop(r, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  TEST_ASSERT_TRUE(m2.penUp());
  TEST_ASSERT_FALSE(m2.motorsEnabled());  // unchanged (DEC22)
  m2.clearEstop();
  TEST_ASSERT_TRUE(m2.state() == MachineState::IDLE);

  Machine m3;
  m3.enterFault();  // a safety fault may be declared from any state
  TEST_ASSERT_TRUE(m3.state() == MachineState::FAULT);
  TEST_ASSERT_TRUE(m3.penUp());
  TEST_ASSERT_FALSE(m3.motorsEnabled());
  m3.clearFault();
  TEST_ASSERT_TRUE(m3.state() == MachineState::IDLE);

  // BOOT -> IDLE via bootComplete; the machine is usable afterwards.
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(1, 2, 100))));
}

void test_matrix_from_idle() {
  Machine m;
  reachIdle(m);

  // --- invalid triggers from IDLE change nothing (queue untouched) ---
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(5, 5, 1000))));  // marker
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_FALSE(m.requestPause());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_FALSE(m.resume());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_TRUE(m.canApplyConfig());  // valid ONLY here

  // Still works: the queued marker runs in strict FIFO order.
  m.service(0);
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  m.service(1000);
  TEST_ASSERT_EQUAL_INT32(5, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(5, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);  // drained
  m.service(2000000);  // empty queue: service is a no-op, stays IDLE
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_FALSE(m.busy());

  // --- valid triggers from IDLE ---
  Machine m2;
  reachIdle(m2);
  EstopReport r = m2.emergencyStop();  // idle: nothing executing
  assertEstop(r, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  TEST_ASSERT_TRUE(m2.penUp());
  TEST_ASSERT_FALSE(m2.motorsEnabled());  // unchanged (DEC22)
  m2.clearEstop();
  TEST_ASSERT_TRUE(m2.state() == MachineState::IDLE);

  Machine m3;
  reachIdle(m3);
  m3.enterFault();
  TEST_ASSERT_TRUE(m3.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m3.motorsEnabled());
  m3.clearFault();
  TEST_ASSERT_TRUE(m3.state() == MachineState::IDLE);
}

void test_matrix_from_running() {
  // m1: invalid probes must not disturb the active or queued work.
  Machine m;
  reachRunning(m, 100, 40, 1000000);  // active Move started at t=0
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(7, 3, 100))));  // queued marker
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());

  m.bootComplete();  // invalid
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  m.clearEstop();  // invalid
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  m.clearFault();  // invalid
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_FALSE(m.resume());  // invalid
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_FALSE(m.canApplyConfig());
  // An early service() neither completes nor disturbs the active action.
  m.service(500000);
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.axisMoving(0));
  TEST_ASSERT_TRUE(m.axisMoving(1));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));  // credit at completion

  // Still works: active completes at t=1e6 with FULL steps, then marker.
  m.service(1000000);
  TEST_ASSERT_EQUAL_INT32(100, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(40, m.positionSteps(1));
  m.service(1000100);
  TEST_ASSERT_EQUAL_INT32(107, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(43, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);

  // --- valid transitions from RUNNING ---
  Machine m2;
  reachRunning(m2, 100, 40, 1000000);
  TEST_ASSERT_TRUE(m2.requestPause());  // RUNNING -> PAUSED
  TEST_ASSERT_TRUE(m2.state() == MachineState::PAUSED);
  TEST_ASSERT_TRUE(m2.resume());  // PAUSED -> RUNNING
  TEST_ASSERT_TRUE(m2.state() == MachineState::RUNNING);
  TEST_ASSERT_TRUE(accepted(m2.enqueue(makeMove(7, 3, 100))));
  // ES from RUNNING at zero served time: interrupted, no progress credited.
  EstopReport r = m2.emergencyStop();
  assertEstop(r, 1, 7, 3, 100, 40);
  TEST_ASSERT_EQUAL_INT32(0, m2.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, m2.positionSteps(1));
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  TEST_ASSERT_EQUAL_UINT8(0, m2.queueDepth());
  TEST_ASSERT_FALSE(m2.busy());

  // enterFault from RUNNING: abort, clear, pen up, motors OFF.
  Machine m3;
  reachRunning(m3, 100, 40, 1000000);
  m3.enterFault();
  TEST_ASSERT_TRUE(m3.state() == MachineState::FAULT);
  TEST_ASSERT_TRUE(m3.penUp());
  TEST_ASSERT_FALSE(m3.motorsEnabled());
  TEST_ASSERT_EQUAL_UINT8(0, m3.queueDepth());
  TEST_ASSERT_FALSE(m3.busy());
}

void test_matrix_from_paused() {
  // Active Move (100 ms) frozen at 40 ms served; one queued marker.
  const uint32_t kHold = 600000000u;  // ten minutes held while paused
  Machine m;
  reachRunning(m, 200, 100, 100000);
  m.service(40000);  // 40% served
  TEST_ASSERT_TRUE(m.requestPause());
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(7, 3, 100))));  // PAUSED admission
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());

  // Invalid probes: nothing frozen thaws, nothing queued starts.
  m.service(kHold);  // ten minutes while held
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  TEST_ASSERT_TRUE(m.busy());                  // frozen action still active
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());  // marker not started
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));  // no completion/credit
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  TEST_ASSERT_FALSE(m.requestPause());  // already paused
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  TEST_ASSERT_FALSE(m.canApplyConfig());

  // Still works: resume -> frozen move completes after its REMAINING 60 ms
  // (measured from the machine clock at resume = kHold), FULL steps; then
  // the marker admitted during PAUSED runs.
  TEST_ASSERT_TRUE(m.resume());
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  m.service(kHold + 59999u);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  m.service(kHold + 60000u);
  TEST_ASSERT_EQUAL_INT32(200, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(100, m.positionSteps(1));
  m.service(kHold + 60100u);
  TEST_ASSERT_EQUAL_INT32(207, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(103, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);

  // --- valid triggers from PAUSED ---
  // ES from PAUSED aborts using PRE-PAUSE progress (40% served).
  Machine m2;
  reachRunning(m2, 200, 100, 100000);
  m2.service(40000);
  TEST_ASSERT_TRUE(m2.requestPause());
  TEST_ASSERT_TRUE(accepted(m2.enqueue(makeMove(7, 3, 100))));
  EstopReport r = m2.emergencyStop();
  assertEstop(r, 1, 7, 3, 120, 60);
  TEST_ASSERT_EQUAL_INT32(80, m2.positionSteps(0));  // 200*40000/100000
  TEST_ASSERT_EQUAL_INT32(40, m2.positionSteps(1));   // 100*40000/100000
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m2.busy());
}

void test_matrix_from_estop() {
  Machine m;
  reachIdle(m);
  m.setMotorsEnabled(true);  // prove motor power survives (DEC22)
  EstopReport first = m.emergencyStop();
  assertEstop(first, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_TRUE(m.motorsEnabled());  // unchanged (DEC22)

  // Invalid probes: ESTOP is sticky; only clearEstop leaves it.
  TEST_ASSERT_TRUE(rejectedState(m.enqueue(makeMove(1, 1, 100))));
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m.requestPause());
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m.resume());
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m.canApplyConfig());
  m.service(100000000);  // service is a safe no-op in ESTOP
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m.busy());
  // EM after ES works — the WebUI stop flow sends EM,0 (matrix §3.9, DEC22).
  m.setMotorsEnabled(false);
  TEST_ASSERT_FALSE(m.motorsEnabled());
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(m.motorsEnabled());

  // ES in ESTOP is idempotent: still ESTOP, nothing left to report.
  EstopReport again = m.emergencyStop();
  assertEstop(again, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);

  // Recovery: clearEstop -> IDLE; power state untouched by the clear.
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_TRUE(m.motorsEnabled());
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(1, 2, 100))));  // usable

  // enterFault from ESTOP: a fault may always be declared (flagged).
  Machine m2;
  reachIdle(m2);
  m2.emergencyStop();
  m2.enterFault();
  TEST_ASSERT_TRUE(m2.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m2.motorsEnabled());  // fault disables motors
  m2.clearFault();
  TEST_ASSERT_TRUE(m2.state() == MachineState::IDLE);
}

void test_matrix_from_fault() {
  Machine m;
  reachIdle(m);
  m.enterFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m.motorsEnabled());
  TEST_ASSERT_TRUE(m.penUp());

  // Invalid probes: FAULT is sticky; only clearFault (or ES) leaves it.
  TEST_ASSERT_TRUE(rejectedState(m.enqueue(makeMove(1, 1, 100))));
  m.bootComplete();
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m.requestPause());
  TEST_ASSERT_FALSE(m.resume());
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m.canApplyConfig());
  m.service(100000000);  // service is a safe no-op in FAULT
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m.busy());
  // EM in FAULT: immediate primitive (flagged for review — see report).
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(m.motorsEnabled());
  m.setMotorsEnabled(false);
  TEST_ASSERT_FALSE(m.motorsEnabled());

  // Recovery: clearFault -> IDLE; machine usable.
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(1, 2, 100))));

  // ES is accepted in FAULT too (flagged: recovery via ES + clearEstop).
  Machine m2;
  reachIdle(m2);
  m2.enterFault();
  EstopReport r = m2.emergencyStop();
  assertEstop(r, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  m2.clearEstop();
  TEST_ASSERT_TRUE(m2.state() == MachineState::IDLE);

  // enterFault is idempotent in FAULT.
  Machine m3;
  reachIdle(m3);
  m3.enterFault();
  m3.enterFault();
  TEST_ASSERT_TRUE(m3.state() == MachineState::FAULT);
}

// ===========================================================================
// D. Execution order & per-action semantics (matrix §2.8) — issue 010 #2
// ===========================================================================

void test_execution_interleaved_order() {
  Machine m;
  reachIdle(m);

  // Mixed batch: pen-down (400us settle) -> move (600us) -> sync ->
  // pen-up (200us settle) -> delay (100us) -> zero-step move (250us) ->
  // move (400us).
  TEST_ASSERT_TRUE(accepted(m.enqueue(makePen(false, 400))));    // A0
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(10, 20, 600))));  // A1
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeSync())));            // A2
  TEST_ASSERT_TRUE(accepted(m.enqueue(makePen(true, 200))));    // A3
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeDelay(100))));        // A4
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(0, 0, 250))));   // A5 zero-step
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(-5, 5, 400))));  // A6
  TEST_ASSERT_EQUAL_UINT8(7, m.queueDepth());

  // DEC14: the queued pen-down has NOT started — commanded pen stays up.
  // Enqueueing alone never runs anything.
  TEST_ASSERT_TRUE(m.penUp());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_FALSE(m.busy());

  // t=0: A0 starts. The pen flips at START (not at enqueue).
  m.service(0);
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  TEST_ASSERT_FALSE(m.penUp());
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_FALSE(m.axisMoving(0));  // a settle is not motion
  TEST_ASSERT_FALSE(m.axisMoving(1));
  TEST_ASSERT_EQUAL_UINT8(6, m.queueDepth());  // active popped, not counted

  // t=399: still settling.
  m.service(399);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_FALSE(m.penUp());

  // t=400: settle done -> A1 starts IN THE SAME service call.
  m.service(400);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.axisMoving(0));
  TEST_ASSERT_TRUE(m.axisMoving(1));
  TEST_ASSERT_EQUAL_UINT8(5, m.queueDepth());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));  // nothing completed yet

  // t=999: 1us left on A1 — no completion, no credit.
  m.service(999);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.axisMoving(0));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));

  // t=1000: A1 completes (full credit), A2 Sync executes instantly in the
  // same call (consuming no time), A3 starts at t=1000 and flips the pen.
  m.service(1000);
  TEST_ASSERT_EQUAL_INT32(10, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(20, m.positionSteps(1));
  TEST_ASSERT_EQUAL_UINT8(1, m.syncCount());
  TEST_ASSERT_TRUE(m.penUp());
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_FALSE(m.axisMoving(0));  // pen settle again
  TEST_ASSERT_EQUAL_UINT8(3, m.queueDepth());

  // t=1200: A3 settle done -> A4 (pure delay) starts.
  m.service(1200);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.penUp());
  TEST_ASSERT_EQUAL_UINT8(2, m.queueDepth());

  // t=1299: delay still running.
  m.service(1299);
  TEST_ASSERT_TRUE(m.busy());

  // t=1300: delay done -> A5 zero-step move: busy, NO axis moving.
  m.service(1300);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_FALSE(m.axisMoving(0));
  TEST_ASSERT_FALSE(m.axisMoving(1));
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_EQUAL_INT32(10, m.positionSteps(0));  // zero steps credited 0

  // t=1549: the zero-step move still holds the slot (250us duration).
  m.service(1549);
  TEST_ASSERT_TRUE(m.busy());

  // t=1550: A5 done -> A6 (two-axis, nonzero) starts.
  m.service(1550);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.axisMoving(0));
  TEST_ASSERT_TRUE(m.axisMoving(1));
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());

  // t=1949: 1us left.
  m.service(1949);
  TEST_ASSERT_TRUE(m.busy());

  // t=1950: A6 completes; queue drained -> IDLE.
  m.service(1950);
  TEST_ASSERT_EQUAL_INT32(5, m.positionSteps(0));   // 10 - 5
  TEST_ASSERT_EQUAL_INT32(25, m.positionSteps(1)); // 20 + 5
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_UINT8(1, m.syncCount());
  TEST_ASSERT_TRUE(m.penUp());
}

void test_pen_reflects_started_not_queued_dec14() {
  // matrix §3.5 / DEC14: the commanded pen state reflects the most recent
  // STARTED pen action — a queued-but-not-started pen action never flips it.
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(30, -30, 10000))));
  m.service(0);  // move active
  TEST_ASSERT_TRUE(m.busy());

  // Queue a pen-DOWN behind the running move: pen stays up.
  TEST_ASSERT_TRUE(accepted(m.enqueue(makePen(false, 100))));
  TEST_ASSERT_TRUE(m.penUp());
  m.service(5000);  // mid-move: pen action still merely queued
  TEST_ASSERT_TRUE(m.penUp());

  // The move completes; the pen action STARTS and flips the state.
  m.service(10000);
  TEST_ASSERT_FALSE(m.penUp());
  TEST_ASSERT_TRUE(m.busy());  // settle holds the active slot
  m.service(10100);
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);

  // Queue a pen-UP while down and idle: still down until it starts.
  TEST_ASSERT_TRUE(accepted(m.enqueue(makePen(true, 100))));
  TEST_ASSERT_FALSE(m.penUp());  // queued, not started
  m.service(10100);              // starts now
  TEST_ASSERT_TRUE(m.penUp());
  m.service(10300);
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

void test_move_completes_with_full_credit_on_schedule() {
  Machine m;
  reachIdle(m);
  m.clearPosition();  // CS: the only zeroing primitive (DEC23)
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(400, -766, 1000000))));
  m.service(0);
  TEST_ASSERT_TRUE(m.busy());
  m.service(999999);  // 1us left: no completion
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));  // credit at completion only
  m.service(1000000);
  TEST_ASSERT_EQUAL_INT32(400, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-766, m.positionSteps(1));
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

// ===========================================================================
// E. Emergency stop (DEC2 — matrix §3.9) — issue 010 #3
// ===========================================================================

void test_es_dec2_worked_scenario() {
  // Core-level mirror of the DEC2 fixture (matrix §3.9):
  //   executing SM,60000,60000,-60000 stopped at t=10 s of 60 s (10,000 of
  //   60,000 steps done per axis), with SM,60000,30000,0 and
  //   SM,60000,0,30000 queued  ->  ES reports 1,30000,30000,50000,50000.
  // The aborted move credits position proportionally:
  //   per axis  position += (steps * elapsed_us) / duration_us
  // with integer truncation and an int64 intermediate — 60000 * 10e6
  // overflows int32, so AVR-safe math is load-bearing here.
  Machine m;
  reachIdle(m);
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(60000, -60000, 60000000u))));
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(30000, 0, 60000000u))));
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(0, 30000, 60000000u))));
  m.service(0);  // first move executing, popped from the ring
  TEST_ASSERT_EQUAL_UINT8(2, m.queueDepth());
  m.service(10000000u);  // t = 10 s of 60 s
  TEST_ASSERT_TRUE(m.busy());
  // QM mid-fixture mirror (matrix §3.7): 1 executing + 2 queued -> all four
  // QM fields 1 -> QM,1,1,1,1.
  TEST_ASSERT_TRUE(m.axisMoving(0));
  TEST_ASSERT_TRUE(m.axisMoving(1));

  EstopReport r = m.emergencyStop();
  assertEstop(r, 1, 30000, 30000, 50000, 50000);
  // Proportional credit: axis1 +10000, axis2 -10000 (truncating, int64-safe).
  TEST_ASSERT_EQUAL_INT32(10000, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-10000, m.positionSteps(1));
  // Immediate and queue-clearing (DEC2): nothing active, nothing queued.
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_FALSE(m.axisMoving(0));
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());
  // DEC22: motor power UNCHANGED (deliberate stock mirror).
  TEST_ASSERT_TRUE(m.motorsEnabled());
  // Recovery.
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_TRUE(m.motorsEnabled());  // the clear touches nothing else
}

void test_es_aborts_with_int64_math_and_truncation() {
  // The credit formula: per axis  (steps * elapsed_us) / duration_us  with
  // C++ truncation toward zero. 3*3333/10000 = 0.9999 -> 0 on BOTH signs;
  // a floor implementation would credit -1 on the negative axis and fail.
  // (rem_steps deliberately not asserted here — see the red-phase report
  // for the rem-formula ambiguity handed to the orchestrator.)
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(3, -3, 10000))));
  m.service(0);
  m.service(3333);
  TEST_ASSERT_TRUE(m.busy());
  m.emergencyStop();
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(1));
}

void test_es_from_paused_uses_prepause_progress() {
  // Frozen at 40% (last service before the pause); ten minutes of wall
  // time pass while held — the abort must use the PRE-PAUSE progress,
  // never raw wall time (which would over-credit 500%).
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(200, 100, 100000))));
  m.service(0);
  m.service(40000);  // 40% served
  TEST_ASSERT_TRUE(m.requestPause());
  m.service(600000000u);  // ten minutes held: no completion, no credit
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));

  EstopReport r = m.emergencyStop();
  assertEstop(r, 1, 0, 0, 120, 60);  // rem = 200-80, 100-40
  TEST_ASSERT_EQUAL_INT32(80, m.positionSteps(0));  // 200*40000/100000
  TEST_ASSERT_EQUAL_INT32(40, m.positionSteps(1));  // 100*40000/100000
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  TEST_ASSERT_FALSE(m.busy());
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

void test_es_raises_pen_and_keeps_motor_power() {
  // Pen-after-ES: the matrix is silent; issue 010 says ES "raises pen (or
  // holds safe state)". This suite pins pen-UP on ES (flagged for review).
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makePen(false, 50))));
  m.service(0);
  m.service(50);  // pen down, settled
  TEST_ASSERT_FALSE(m.penUp());
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(100, 100, 1000000))));
  m.service(50);  // move starts (clock still 50)
  TEST_ASSERT_TRUE(m.busy());

  EstopReport r = m.emergencyStop();
  assertEstop(r, 1, 0, 0, 100, 100);  // zero served time -> full rem
  TEST_ASSERT_TRUE(m.penUp());         // raised
  TEST_ASSERT_TRUE(m.motorsEnabled());  // DEC22: unchanged

  // The disabled polarity is equally unchanged:
  Machine m2;
  reachIdle(m2);
  m2.emergencyStop();
  TEST_ASSERT_FALSE(m2.motorsEnabled());  // was off, stays off
  TEST_ASSERT_TRUE(m2.penUp());
}

void test_es_idempotent_in_estop() {
  Machine m;
  reachIdle(m);
  EstopReport first = m.emergencyStop();
  assertEstop(first, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  EstopReport second = m.emergencyStop();
  assertEstop(second, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m.state() == MachineState::ESTOP);
  m.clearEstop();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);

  // Also idempotent when arriving from BOOT.
  Machine m2;
  m2.emergencyStop();
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  TEST_ASSERT_TRUE(m2.penUp());
  EstopReport again = m2.emergencyStop();
  assertEstop(again, 0, 0, 0, 0, 0);
  TEST_ASSERT_TRUE(m2.state() == MachineState::ESTOP);
  m2.clearEstop();
  TEST_ASSERT_TRUE(m2.state() == MachineState::IDLE);
}

// ===========================================================================
// F. Queue-full boundary at capacity-1 / capacity / capacity+1 (DEC7) —
//    issue 010 #4
// ===========================================================================

void test_queue_full_boundary_from_idle() {
  Machine m;
  reachIdle(m);
  // 1..15 accepted and not full; the 16th accepted (now full); 17th rejected.
  for (uint8_t i = 1; i <= 15; ++i) {
    TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(i, -i, 100))));
    TEST_ASSERT_EQUAL_UINT8(i, m.queueDepth());
    TEST_ASSERT_FALSE(m.queueFull());
  }
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(16, -16, 100))));
  TEST_ASSERT_TRUE(m.queueFull());
  TEST_ASSERT_EQUAL_UINT8(16, m.queueDepth());
  TEST_ASSERT_TRUE(queueFullResult(m.enqueue(makeMove(17, -17, 100))));
  TEST_ASSERT_EQUAL_UINT8(16, m.queueDepth());  // no overwrite
  TEST_ASSERT_TRUE(m.queueFull());

  // FIFO order intact: after k completions exactly the first k pushes are
  // credited (cumulative sums prove strict order); drain returns to IDLE.
  m.service(0);   // #1 starts at t=0
  m.service(100);  // #1 done, #2 starts -> 14 queued
  TEST_ASSERT_EQUAL_INT32(1, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-1, m.positionSteps(1));
  TEST_ASSERT_EQUAL_UINT8(14, m.queueDepth());
  m.service(200);
  TEST_ASSERT_EQUAL_INT32(3, m.positionSteps(0));  // 1+2
  m.service(300);
  TEST_ASSERT_EQUAL_INT32(6, m.positionSteps(0));  // 1+2+3
  m.service(800);
  TEST_ASSERT_EQUAL_INT32(36, m.positionSteps(0));  // sum 1..8
  m.service(1600);
  TEST_ASSERT_EQUAL_INT32(136, m.positionSteps(0));  // sum 1..16
  TEST_ASSERT_EQUAL_INT32(-136, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_FALSE(m.busy());
  // The rejected 17th never materialized.
  m.service(1700);
  TEST_ASSERT_EQUAL_INT32(136, m.positionSteps(0));
}

void test_queue_full_boundary_with_active_action() {
  // The ring holds 16 QUEUED-NOT-STARTED actions regardless of the active
  // slot: the executing action was popped from the ring when it started.
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(1, 1, 1000000))));  // active-to-be
  m.service(0);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());  // popped: ring empty again
  TEST_ASSERT_FALSE(m.queueFull());

  for (uint8_t i = 1; i <= 16; ++i) {
    TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(i + 1, 0, 100))));
  }
  TEST_ASSERT_TRUE(m.queueFull());
  TEST_ASSERT_EQUAL_UINT8(16, m.queueDepth());
  TEST_ASSERT_TRUE(queueFullResult(m.enqueue(makeMove(99, 0, 100))));

  // A slot is freed the moment the next action is popped: after the active
  // move completes and queued #2 starts, one more push fits again.
  m.service(1000000);
  TEST_ASSERT_EQUAL_INT32(1, m.positionSteps(0));  // active move credited
  TEST_ASSERT_EQUAL_UINT8(15, m.queueDepth());
  TEST_ASSERT_FALSE(m.queueFull());
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(99, 0, 100))));
  TEST_ASSERT_EQUAL_UINT8(16, m.queueDepth());
}

// ===========================================================================
// G. Pause / resume without losing steps — issue 010 #5
// ===========================================================================

void test_pause_resume_without_losing_steps() {
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(300, -150, 100000))));
  m.service(0);      // starts at t=0
  m.service(40000);  // 40 ms served; not yet complete
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));  // no early credit
  TEST_ASSERT_TRUE(m.requestPause());
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);

  // Held far past the deadline: NO completion while paused.
  m.service(500000000u);  // ~8.3 minutes past the 100 ms deadline
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(1));

  TEST_ASSERT_TRUE(m.resume());
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  // The remaining 60 ms are measured from the machine clock at the resume
  // (500000000): not one microsecond sooner, not later.
  m.service(500000000u);          // 0 ms since resume
  TEST_ASSERT_TRUE(m.busy());
  m.service(500000000u + 59999u);  // 59.999 ms since resume
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  m.service(500000000u + 60000u);  // exactly the remaining time
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_EQUAL_INT32(300, m.positionSteps(0));   // FULL steps, no loss
  TEST_ASSERT_EQUAL_INT32(-150, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

void test_enqueue_during_paused_runs_only_after_resume() {
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(100, 0, 100000))));
  m.service(0);
  m.service(20000);
  TEST_ASSERT_TRUE(m.requestPause());

  // PAUSED admission (contract): the push is accepted and waits.
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(11, 7, 50000))));
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());

  // Held ten minutes: the queued action must NOT start, the frozen one
  // must NOT complete.
  m.service(600000000u);
  TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));

  TEST_ASSERT_TRUE(m.resume());
  // Frozen move: 80 ms remain, measured from the clock at resume.
  m.service(600000000u + 80000u);
  TEST_ASSERT_EQUAL_INT32(100, m.positionSteps(0));  // frozen move done
  TEST_ASSERT_TRUE(m.busy());                        // marker now active
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());
  // The marker admitted during PAUSED runs its 50 ms from 600080000.
  m.service(600000000u + 80000u + 49999u);
  TEST_ASSERT_TRUE(m.busy());
  m.service(600000000u + 80000u + 50000u);
  TEST_ASSERT_EQUAL_INT32(111, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(7, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

// ===========================================================================
// H. Wrap-safe elapsed time — issue 010 #8
// ===========================================================================

void test_service_survives_uint32_microsecond_rollover() {
  // ~71.6-minute rollover: an action whose window straddles the uint32
  // wrap must complete ON SCHEDULE because elapsed time is computed by
  // unsigned subtraction of timestamps, never by comparing raw
  // now >= deadline.
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(50, -25, 100000))));
  const uint32_t kStart = 0xFFFFFF00u;  // 256 us before the wrap
  m.service(kStart);                    // move starts here
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);

  m.service(0xFFFFFFFFu);  // t = wrap - 1
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));

  // kStart + 100000 wraps around to 99744. One microsecond before the
  // deadline: still busy.
  m.service(99743u);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));

  m.service(99744u);  // exactly on schedule, past the wrap
  TEST_ASSERT_FALSE(m.busy());
  TEST_ASSERT_EQUAL_INT32(50, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-25, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

// ===========================================================================
// I. EM / CS position semantics (DEC23) — issue 010 #7
// ===========================================================================

void test_em_never_zeroes_positions_cs_does() {
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(10, 20, 1000))));
  m.service(0);
  m.service(1000);
  TEST_ASSERT_EQUAL_INT32(10, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(20, m.positionSteps(1));

  // DEC23: motor enable/disable never zeroes the counters.
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(m.motorsEnabled());
  TEST_ASSERT_EQUAL_INT32(10, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(20, m.positionSteps(1));
  m.setMotorsEnabled(false);
  TEST_ASSERT_FALSE(m.motorsEnabled());
  TEST_ASSERT_EQUAL_INT32(10, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(20, m.positionSteps(1));

  // CS is the ONLY zeroing primitive.
  m.clearPosition();
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(1));
  // Clearing disturbs neither state nor pen.
  TEST_ASSERT_TRUE(m.penUp());
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

void test_em_midmove_does_not_abort_motion() {
  // EM is immediate state, never a queue action: cutting power mid-move
  // neither pauses nor aborts the machine model's motion.
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(40, 40, 100000))));
  m.service(0);
  m.setMotorsEnabled(false);
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_TRUE(m.state() == MachineState::RUNNING);
  m.service(99999);
  TEST_ASSERT_TRUE(m.busy());
  m.service(100000);
  TEST_ASSERT_EQUAL_INT32(40, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(40, m.positionSteps(1));
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
}

// ===========================================================================
// J. Config gating — issue 010 #9
// ===========================================================================

void test_can_apply_config_only_in_idle() {
  Machine m;                                   // BOOT
  TEST_ASSERT_FALSE(m.canApplyConfig());
  m.bootComplete();                            // IDLE
  TEST_ASSERT_TRUE(m.canApplyConfig());
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(10, 10, 100000))));
  m.service(0);                                // RUNNING
  TEST_ASSERT_FALSE(m.canApplyConfig());
  TEST_ASSERT_TRUE(m.requestPause());          // PAUSED
  TEST_ASSERT_FALSE(m.canApplyConfig());
  TEST_ASSERT_TRUE(m.resume());                // RUNNING
  TEST_ASSERT_FALSE(m.canApplyConfig());
  m.emergencyStop();                           // ESTOP
  TEST_ASSERT_FALSE(m.canApplyConfig());
  m.clearEstop();                              // IDLE again
  TEST_ASSERT_TRUE(m.canApplyConfig());
  m.enterFault();                              // FAULT
  TEST_ASSERT_FALSE(m.canApplyConfig());
  m.clearFault();                              // IDLE again
  TEST_ASSERT_TRUE(m.canApplyConfig());
}

// ===========================================================================
// K. Safety fault — issue 010 #10
// ===========================================================================

void test_fault_from_running_clears_everything_and_disables_motors() {
  Machine m;
  reachIdle(m);
  // Pen down and motors on, then motion with a queued backlog.
  TEST_ASSERT_TRUE(accepted(m.enqueue(makePen(false, 50))));
  m.service(0);
  m.service(50);
  TEST_ASSERT_FALSE(m.penUp());
  m.setMotorsEnabled(true);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(100, 100, 1000000))));
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(1, 1, 1000))));
  m.service(50);  // long move active, one queued
  TEST_ASSERT_TRUE(m.busy());
  TEST_ASSERT_EQUAL_UINT8(1, m.queueDepth());

  m.enterFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m.busy());            // active aborted
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());  // queue cleared
  TEST_ASSERT_TRUE(m.penUp());            // pen raised
  TEST_ASSERT_FALSE(m.motorsEnabled());   // motors DISABLED (unlike ES)
  // service() is a safe no-op in FAULT.
  m.service(2000000000u);
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_FALSE(m.busy());
  // Recovery.
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_TRUE(m.penUp());
}

void test_fault_cycle_preserves_positions() {
  // Positions survive the fault cycle: nothing but CS zeroes them (DEC23).
  // (Fault-abort position credit with an ACTIVE move is deliberately not
  // asserted — unpinned by the contract; see the red-phase report.)
  Machine m;
  reachIdle(m);
  TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(30, -40, 1000))));
  m.service(0);
  m.service(1000);
  TEST_ASSERT_EQUAL_INT32(30, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-40, m.positionSteps(1));

  m.enterFault();  // from IDLE: nothing active to abort
  TEST_ASSERT_TRUE(m.state() == MachineState::FAULT);
  TEST_ASSERT_EQUAL_INT32(30, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-40, m.positionSteps(1));
  m.clearFault();
  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_INT32(30, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(-40, m.positionSteps(1));
}

void test_twelve_minute_soak_with_pauses_preserves_exact_steps() {
  Machine m;
  reachIdle(m);
  m.setMotorsEnabled(true);

  uint32_t now_us = 0;
  int32_t expected_x = 0;
  int32_t expected_y = 0;
  constexpr int kTotalMoves = 2500;  // 2500 * 300ms = 750,000ms (12.5 minutes)

  int enqueued = 0;
  while (enqueued < kTotalMoves) {
    if (m.queueDepth() < ActionQueue::kCapacity) {
      const int32_t dx = (enqueued % 2 == 0) ? 15 : -11;
      const int32_t dy = (enqueued % 3 == 0) ? 7 : -3;
      TEST_ASSERT_TRUE(accepted(m.enqueue(makeMove(dx, dy, 300000u))));
      m.service(now_us);
      expected_x += dx;
      expected_y += dy;
      ++enqueued;
    } else {
      now_us += 100000u;  // 100 ms tick
      m.service(now_us);
    }

    // Periodic mid-move pause/resume every 500 moves
    if (enqueued > 0 && enqueued % 500 == 0 && m.state() == MachineState::RUNNING) {
      TEST_ASSERT_TRUE(m.requestPause());
      TEST_ASSERT_TRUE(m.state() == MachineState::PAUSED);
      now_us += 250000u;
      m.service(now_us);  // time passes while paused; must not lose steps
      TEST_ASSERT_TRUE(m.resume());
    }
  }

  // Drain remaining queued moves
  while (m.busy()) {
    now_us += 100000u;
    m.service(now_us);
  }

  TEST_ASSERT_TRUE(m.state() == MachineState::IDLE);
  TEST_ASSERT_EQUAL_INT32(expected_x, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(expected_y, m.positionSteps(1));
}

int main() {
  UNITY_BEGIN();
  // A. ActionQueue ring (DEC7)
  RUN_TEST(test_queue_capacity_is_16_dec7);
  RUN_TEST(test_queue_fifo_order_full_boundary_no_overwrite);
  RUN_TEST(test_queue_clear_empties_without_corrupting_storage);
  // B. Boot safety (matrix §2.2)
  RUN_TEST(test_boot_safety_invariants);
  RUN_TEST(test_boot_to_idle_only_via_boot_complete);
  // C. Exhaustive state-transition matrix (issue 010 #1)
  RUN_TEST(test_matrix_from_boot);
  RUN_TEST(test_matrix_from_idle);
  RUN_TEST(test_matrix_from_running);
  RUN_TEST(test_matrix_from_paused);
  RUN_TEST(test_matrix_from_estop);
  RUN_TEST(test_matrix_from_fault);
  // D. Execution order & per-action semantics (issue 010 #2)
  RUN_TEST(test_execution_interleaved_order);
  RUN_TEST(test_pen_reflects_started_not_queued_dec14);
  RUN_TEST(test_move_completes_with_full_credit_on_schedule);
  // E. Emergency stop (DEC2 — issue 010 #3)
  RUN_TEST(test_es_dec2_worked_scenario);
  RUN_TEST(test_es_aborts_with_int64_math_and_truncation);
  RUN_TEST(test_es_from_paused_uses_prepause_progress);
  RUN_TEST(test_es_raises_pen_and_keeps_motor_power);
  RUN_TEST(test_es_idempotent_in_estop);
  // F. Queue-full boundary (DEC7 — issue 010 #4)
  RUN_TEST(test_queue_full_boundary_from_idle);
  RUN_TEST(test_queue_full_boundary_with_active_action);
  // G. Pause / resume (issue 010 #5)
  RUN_TEST(test_pause_resume_without_losing_steps);
  RUN_TEST(test_enqueue_during_paused_runs_only_after_resume);
  // H. Wrap-safe time (issue 010 #8)
  RUN_TEST(test_service_survives_uint32_microsecond_rollover);
  // I. EM / CS semantics (DEC23 — issue 010 #7)
  RUN_TEST(test_em_never_zeroes_positions_cs_does);
  RUN_TEST(test_em_midmove_does_not_abort_motion);
  // J. Config gating (issue 010 #9)
  RUN_TEST(test_can_apply_config_only_in_idle);
  // K. Safety fault (issue 010 #10)
  RUN_TEST(test_fault_from_running_clears_everything_and_disables_motors);
  RUN_TEST(test_fault_cycle_preserves_positions);
  // L. 12.5-minute soak with periodic mid-move pause/resume (issue 036)
  RUN_TEST(test_twelve_minute_soak_with_pauses_preserves_exact_steps);
  return UNITY_END();
}
