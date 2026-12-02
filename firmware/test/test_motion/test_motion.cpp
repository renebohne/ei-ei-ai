// Issue 011 — RED phase: fixed-point DDA, trapezoidal profile, lookahead.
//
// Targets firmware/src/core/motion.hpp. In the red phase that header is an
// inert stub: planSegment returns an all-zero plan (move preserved),
// StepGenerator yields nothing, and LookaheadPlanner never accepts a segment.
// Every behavioral assertion below must fail until the green phase implements
// the kernel.
//
// Contract source of truth: firmware/src/core/motion.hpp (issue 011 API).
// Pinned conventions (do not re-litigate in tests):
//   * axis 0 = motor1, axis 1 = motor2
//   * dominant axis = max(|s0|,|s1|), ties to axis 0
//   * exactly one event per dominant step; step_mask != 0 on every event
//   * step_mask bit 0/1 => step axis 0/1; dir_mask bit set => positive dir
//   * max_speed_sps / max_accel_sps2 are hard ceilings
//   * when nominal duration_us is physically feasible the plan honors it;
//     otherwise actual_duration_us is stretched (never exceeds a ceiling)
//   * dominant == 0 => all-zero plan
//   * duration_us == 0 => plan at the limit speed (no division by zero)
//   * tail of LookaheadPlanner always exits at 0
//
// Deliberately-green guards (stub already satisfies them):
//   * test_plan_zero_step_move_is_all_zero
//   * test_generator_zero_step_move
//   * test_planner_default_limits
//   * test_planner_pop_empty_returns_false

#include <unity.h>

#include <stdint.h>

#include "core/motion.hpp"

using eieiai::core::LookaheadPlanner;
using eieiai::core::MotionLimits;
using eieiai::core::MoveSegment;
using eieiai::core::SegmentPlan;
using eieiai::core::StepEvent;
using eieiai::core::StepGenerator;
using eieiai::core::planSegment;

void setUp() {}
void tearDown() {}

static int32_t abs32(int32_t v) { return v < 0 ? -v : v; }

static uint32_t dominantSteps(const MoveSegment& m) {
  const uint32_t a0 = static_cast<uint32_t>(abs32(m.steps[0]));
  const uint32_t a1 = static_cast<uint32_t>(abs32(m.steps[1]));
  return (a0 >= a1) ? a0 : a1;
}

static MoveSegment makeMove(int32_t s0, int32_t s1, uint32_t dur_us) {
  MoveSegment m{};
  m.steps[0] = s0;
  m.steps[1] = s1;
  m.duration_us = dur_us;
  return m;
}

static void assertMoveEq(const MoveSegment& a, const MoveSegment& b) {
  TEST_ASSERT_EQUAL_INT32(a.steps[0], b.steps[0]);
  TEST_ASSERT_EQUAL_INT32(a.steps[1], b.steps[1]);
  TEST_ASSERT_EQUAL_UINT32(a.duration_us, b.duration_us);
}

// Drives a started generator to exhaustion, counting emitted steps/masks.
// max_events bounds the loop so a buggy impl cannot hang the test process.
struct GenStats {
  uint32_t events = 0;
  uint32_t step_count[2] = {0, 0};
  uint64_t total_dt_us = 0;
  bool saw_zero_mask = false;
  bool saw_bad_mask_bit = false;
  bool dir_ok = true;
};

static GenStats runGenerator(StepGenerator& gen, const MoveSegment& move,
                             uint32_t max_events) {
  GenStats st{};
  StepEvent ev{};
  while (st.events < max_events && gen.next(ev)) {
    st.events++;
    st.total_dt_us += ev.dt_us;
    if (ev.step_mask == 0) st.saw_zero_mask = true;
    if ((ev.step_mask & ~0x03u) != 0) st.saw_bad_mask_bit = true;
    for (uint8_t axis = 0; axis < 2; ++axis) {
      const uint8_t bit = static_cast<uint8_t>(1u << axis);
      if ((ev.step_mask & bit) != 0) {
        st.step_count[axis]++;
        const bool dir_pos = (ev.dir_mask & bit) != 0;
        if (move.steps[axis] > 0 && !dir_pos) st.dir_ok = false;
        if (move.steps[axis] < 0 && dir_pos) st.dir_ok = false;
        if (move.steps[axis] == 0) st.saw_bad_mask_bit = true;
      }
    }
  }
  return st;
}

// ============================================================================
// A. planSegment
// ============================================================================

void test_plan_zero_step_move_is_all_zero() {
  // Contract: dominant == 0 => all-zero plan. Stub happens to return this;
  // keep as a guard — if it ever regresses to nonzero, we catch it.
  const MoveSegment move = makeMove(0, 0, 12345);
  const SegmentPlan plan = planSegment(move, 0, 0, MotionLimits{});
  assertMoveEq(move, plan.move);
  TEST_ASSERT_EQUAL_UINT32(0, plan.entry_speed_sps);
  TEST_ASSERT_EQUAL_UINT32(0, plan.cruise_speed_sps);
  TEST_ASSERT_EQUAL_UINT32(0, plan.exit_speed_sps);
  TEST_ASSERT_EQUAL_UINT32(0, plan.accel_sps2);
  TEST_ASSERT_EQUAL_UINT32(0, plan.accel_steps);
  TEST_ASSERT_EQUAL_UINT32(0, plan.cruise_steps);
  TEST_ASSERT_EQUAL_UINT32(0, plan.decel_steps);
  TEST_ASSERT_EQUAL_UINT32(0, plan.accel_us);
  TEST_ASSERT_EQUAL_UINT32(0, plan.cruise_us);
  TEST_ASSERT_EQUAL_UINT32(0, plan.decel_us);
  TEST_ASSERT_EQUAL_UINT32(0, plan.actual_duration_us);
  TEST_ASSERT_FALSE(plan.triangular);
}

void test_plan_dominant_axis_selection() {
  const MotionLimits lim{};
  // single-axis X
  {
    const MoveSegment m = makeMove(1000, 0, 1000000);
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    assertMoveEq(m, p.move);
    TEST_ASSERT_EQUAL_UINT32(1000, p.accel_steps + p.cruise_steps + p.decel_steps);
  }
  // single-axis Y
  {
    const MoveSegment m = makeMove(0, -800, 1000000);
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    TEST_ASSERT_EQUAL_UINT32(800, p.accel_steps + p.cruise_steps + p.decel_steps);
  }
  // diagonal, X dominant
  {
    const MoveSegment m = makeMove(500, 100, 1000000);
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    TEST_ASSERT_EQUAL_UINT32(500, p.accel_steps + p.cruise_steps + p.decel_steps);
  }
  // tie -> axis 0 (dominant count is |axis0|)
  {
    const MoveSegment m = makeMove(300, -300, 1000000);
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    TEST_ASSERT_EQUAL_UINT32(300, p.accel_steps + p.cruise_steps + p.decel_steps);
  }
}

void test_plan_phase_counts_and_times_sum() {
  const MotionLimits lim{};
  const MoveSegment moves[] = {
      makeMove(1000, 0, 2000000),
      makeMove(0, 500, 500000),
      makeMove(1200, 600, 1000000),
      makeMove(-300, 900, 750000),
  };
  for (const MoveSegment& m : moves) {
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    const uint32_t dom = dominantSteps(m);
    TEST_ASSERT_EQUAL_UINT32(dom, p.accel_steps + p.cruise_steps + p.decel_steps);
    // Phase times sum to actual duration. Allow 1us slack for integer rounding.
    const uint64_t sum_us =
        static_cast<uint64_t>(p.accel_us) + p.cruise_us + p.decel_us;
    const uint64_t actual = p.actual_duration_us;
    const uint64_t diff = (sum_us > actual) ? (sum_us - actual) : (actual - sum_us);
    TEST_ASSERT_TRUE_MESSAGE(diff <= 1, "phase time sum must match actual_duration_us");
  }
}

void test_plan_zero_duration_uses_limit_speed() {
  MotionLimits lim{};
  lim.max_speed_sps[0] = 1000;
  lim.max_speed_sps[1] = 1000;
  lim.max_accel_sps2[0] = 5000;
  lim.max_accel_sps2[1] = 5000;
  const MoveSegment m = makeMove(2000, 0, 0);
  const SegmentPlan p = planSegment(m, 0, 0, lim);
  TEST_ASSERT_TRUE(p.actual_duration_us > 0);
  TEST_ASSERT_TRUE(p.cruise_speed_sps > 0);
  TEST_ASSERT_TRUE(p.cruise_speed_sps <= 1000);
  TEST_ASSERT_EQUAL_UINT32(2000, p.accel_steps + p.cruise_steps + p.decel_steps);
}

void test_plan_respects_per_axis_speed_cap() {
  MotionLimits lim{};
  lim.max_speed_sps[0] = 500;   // tight
  lim.max_speed_sps[1] = 5000;
  lim.max_accel_sps2[0] = 50000;
  lim.max_accel_sps2[1] = 50000;
  // Diagonal where axis 1 has more steps but axis 0 is the tight cap.
  // dominant = 2000 (axis 1). axis 0 travels 1000 steps.
  // effective cap from axis 0 = 500 * 2000 / 1000 = 1000 sps on dominant.
  // effective cap from axis 1 = 5000 * 2000 / 2000 = 5000 sps.
  // So cruise/path speed must be <= 1000.
  const MoveSegment m = makeMove(1000, 2000, 0);
  const SegmentPlan p = planSegment(m, 0, 0, lim);
  TEST_ASSERT_TRUE(p.cruise_speed_sps > 0);
  TEST_ASSERT_TRUE(p.cruise_speed_sps <= 1000);
  TEST_ASSERT_EQUAL_UINT32(2000, p.accel_steps + p.cruise_steps + p.decel_steps);
}

void test_plan_triangular_short_move() {
  MotionLimits lim{};
  lim.max_speed_sps[0] = 5000;
  lim.max_speed_sps[1] = 5000;
  lim.max_accel_sps2[0] = 1000;  // low accel forces triangle
  lim.max_accel_sps2[1] = 1000;
  // Short move: nominal 1000 sps needs 500 steps to reach and 500 to stop;
  // only 100 steps are available, so the profile must be triangular.
  const MoveSegment m = makeMove(100, 0, 100000);
  const SegmentPlan p = planSegment(m, 0, 0, lim);
  TEST_ASSERT_TRUE(p.triangular);
  TEST_ASSERT_EQUAL_UINT32(0, p.cruise_steps);
  TEST_ASSERT_TRUE(p.cruise_speed_sps > 0);
  TEST_ASSERT_TRUE(p.cruise_speed_sps < 5000);
  TEST_ASSERT_TRUE(p.actual_duration_us > 0);
  TEST_ASSERT_TRUE(p.actual_duration_us > m.duration_us);
  TEST_ASSERT_EQUAL_UINT32(100, p.accel_steps + p.cruise_steps + p.decel_steps);
}

void test_plan_stretch_infeasible_and_honor_feasible() {
  MotionLimits lim{};
  lim.max_speed_sps[0] = 2000;
  lim.max_speed_sps[1] = 2000;
  lim.max_accel_sps2[0] = 4000;
  lim.max_accel_sps2[1] = 4000;

  // Infeasible: 2000 steps in 100ms => 20000 sps, way above cap.
  {
    const MoveSegment m = makeMove(2000, 0, 100000);
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    TEST_ASSERT_TRUE(p.actual_duration_us > m.duration_us);
    TEST_ASSERT_TRUE(p.cruise_speed_sps > 0);
    TEST_ASSERT_TRUE(p.cruise_speed_sps <= 2000);
  }

  // Feasible: 100 steps in 2s => 50 sps, well within limits. The accel is
  // enormous so the ramp costs <=50us; the contract says the nominal
  // duration is honored, and we allow 100us for integer rounding.
  {
    lim.max_accel_sps2[0] = 1000000;
    lim.max_accel_sps2[1] = 1000000;
    const MoveSegment m = makeMove(100, 0, 2000000);
    const SegmentPlan p = planSegment(m, 0, 0, lim);
    const uint32_t diff = (p.actual_duration_us > m.duration_us)
                              ? (p.actual_duration_us - m.duration_us)
                              : (m.duration_us - p.actual_duration_us);
    TEST_ASSERT_TRUE_MESSAGE(diff <= 100, "feasible nominal duration should be honored");
    TEST_ASSERT_TRUE(p.actual_duration_us >= m.duration_us - 100);
  }
}

void test_plan_entry_exit_clamped() {
  MotionLimits lim{};
  lim.max_speed_sps[0] = 1000;
  lim.max_speed_sps[1] = 1000;
  lim.max_accel_sps2[0] = 100000;
  lim.max_accel_sps2[1] = 100000;
  // Nominal 1000 sps (2000 dominant steps in 2 s); cap is 1000.
  const MoveSegment m = makeMove(1000, 2000, 2000000);
  const SegmentPlan p = planSegment(m, 500000, 500000, lim);  // absurd entry/exit
  TEST_ASSERT_TRUE(p.cruise_speed_sps > 0);
  TEST_ASSERT_TRUE(p.entry_speed_sps <= p.cruise_speed_sps);
  TEST_ASSERT_TRUE(p.exit_speed_sps <= p.cruise_speed_sps);
  TEST_ASSERT_EQUAL_UINT32(2000, p.accel_steps + p.cruise_steps + p.decel_steps);
  // No phase may exceed the per-axis ceilings at cruise.
  const uint32_t dom = dominantSteps(m);
  for (uint8_t axis = 0; axis < 2; ++axis) {
    const uint32_t steps = static_cast<uint32_t>(abs32(m.steps[axis]));
    if (steps == 0) continue;
    const uint64_t axis_rate = static_cast<uint64_t>(p.cruise_speed_sps) * steps;
    const uint64_t axis_cap = static_cast<uint64_t>(lim.max_speed_sps[axis]) * dom;
    TEST_ASSERT_TRUE_MESSAGE(axis_rate <= axis_cap, "cruise exceeds per-axis cap");
  }
}

void test_plan_large_steps_near_int32_bounds() {
  MotionLimits lim{};
  lim.max_speed_sps[0] = 2000;
  lim.max_speed_sps[1] = 2000;
  lim.max_accel_sps2[0] = 8000;
  lim.max_accel_sps2[1] = 8000;
  // Very large move; do NOT iterate the generator over it. The duration
  // would exceed uint32 microseconds, so we deliberately assert only the
  // overflow-free invariants (counts, cap) and leave the duration policy to
  // the orchestrator.
  const MoveSegment m = makeMove(2000000000, -2000000000, 0);
  const SegmentPlan p = planSegment(m, 0, 0, lim);
  assertMoveEq(m, p.move);
  const uint32_t dom = dominantSteps(m);
  TEST_ASSERT_EQUAL_UINT32(dom, p.accel_steps + p.cruise_steps + p.decel_steps);
  TEST_ASSERT_TRUE(p.cruise_speed_sps > 0);
  TEST_ASSERT_TRUE(p.cruise_speed_sps <= 2000);
  TEST_ASSERT_FALSE(p.triangular);  // enormous distance reaches the cap
}

// ============================================================================
// B. StepGenerator
// ============================================================================

void test_generator_exact_step_counts() {
  const MotionLimits lim{};
  const MoveSegment cases[] = {
      makeMove(1000, 0, 1000000),
      makeMove(0, 800, 1000000),
      makeMove(600, 300, 1000000),
      makeMove(-700, -350, 1000000),
      makeMove(500, -250, 1000000),
      makeMove(-100, 200, 1000000),
  };
  for (const MoveSegment& m : cases) {
    const uint32_t dom = dominantSteps(m);
    const SegmentPlan plan = planSegment(m, 0, 0, lim);
    StepGenerator gen;
    gen.start(m, plan);
    const GenStats st = runGenerator(gen, m, dom + 16);
    TEST_ASSERT_EQUAL_UINT32(dom, st.events);
    TEST_ASSERT_EQUAL_UINT32(static_cast<uint32_t>(abs32(m.steps[0])), st.step_count[0]);
    TEST_ASSERT_EQUAL_UINT32(static_cast<uint32_t>(abs32(m.steps[1])), st.step_count[1]);
    TEST_ASSERT_FALSE(st.saw_zero_mask);
    TEST_ASSERT_FALSE(st.saw_bad_mask_bit);
    TEST_ASSERT_TRUE(st.dir_ok);
    TEST_ASSERT_TRUE(gen.done());
  }
}

void test_generator_direction_masks() {
  const MotionLimits lim{};
  const MoveSegment cases[] = {
      makeMove(1000, 0, 1000000),    // axis 0 positive
      makeMove(-1000, 0, 1000000),   // axis 0 negative
      makeMove(0, -800, 1000000),    // axis 1 negative
      makeMove(500, -250, 1000000),  // mixed + / -
      makeMove(-500, 250, 1000000),  // mixed - / +
  };
  for (const MoveSegment& m : cases) {
    const uint32_t dom = dominantSteps(m);
    const SegmentPlan plan = planSegment(m, 0, 0, lim);
    StepGenerator gen;
    gen.start(m, plan);
    const GenStats st = runGenerator(gen, m, dom + 16);
    TEST_ASSERT_EQUAL_UINT32(dom, st.events);
    TEST_ASSERT_TRUE(st.dir_ok);
    TEST_ASSERT_EQUAL_UINT32(static_cast<uint32_t>(abs32(m.steps[0])), st.step_count[0]);
    TEST_ASSERT_EQUAL_UINT32(static_cast<uint32_t>(abs32(m.steps[1])), st.step_count[1]);
  }
}

void test_generator_timing_profile() {
  // A long move planned at the speed cap produces a full trapezoid:
  // 250 accel steps, 3500 cruise steps, 250 decel steps at the defaults.
  const MotionLimits lim{};
  const MoveSegment m = makeMove(4000, 0, 0);
  const SegmentPlan plan = planSegment(m, 0, 0, lim);
  const uint32_t a = plan.accel_steps;
  const uint32_t c = plan.cruise_steps;
  const uint32_t d = plan.decel_steps;
  const uint32_t dom = a + c + d;
  TEST_ASSERT_TRUE_MESSAGE(dom == 4000, "plan phase counts must cover the move");
  TEST_ASSERT_TRUE(a > 0);
  TEST_ASSERT_TRUE(c > 0);
  TEST_ASSERT_TRUE(d > 0);
  TEST_ASSERT_FALSE(plan.triangular);

  StepGenerator gen;
  gen.start(m, plan);
  StepEvent ev{};
  uint32_t idx = 0;
  uint32_t dt_early = 0;
  uint32_t dt_mid_accel = 0;
  uint32_t dt_cruise1 = 0;
  uint32_t dt_cruise2 = 0;
  uint32_t dt_decel_start = 0;
  uint32_t dt_last = 0;
  uint32_t max_dt = 0;
  uint64_t total_dt = 0;
  bool zero_mask = false;
  while (idx < dom + 16 && gen.next(ev)) {
    if (idx == 1) dt_early = ev.dt_us;
    if (idx == a / 2) dt_mid_accel = ev.dt_us;
    if (idx == a + c / 4) dt_cruise1 = ev.dt_us;
    if (idx == a + (3 * c) / 4) dt_cruise2 = ev.dt_us;
    if (idx == a + c) dt_decel_start = ev.dt_us;
    if (idx == dom - 1) dt_last = ev.dt_us;
    if (ev.dt_us > max_dt) max_dt = ev.dt_us;
    if (ev.step_mask == 0) zero_mask = true;
    total_dt += ev.dt_us;
    idx++;
  }
  TEST_ASSERT_EQUAL_UINT32(dom, idx);
  TEST_ASSERT_FALSE(zero_mask);

  // Total time matches the plan within 1% (or 2us for tiny segments).
  const uint64_t actual = plan.actual_duration_us;
  const uint64_t tol = (actual / 100 > 2) ? (actual / 100) : 2;
  const uint64_t diff = (total_dt > actual) ? (total_dt - actual) : (actual - total_dt);
  TEST_ASSERT_TRUE_MESSAGE(diff <= tol, "sum(dt_us) must match actual_duration_us");
  TEST_ASSERT_TRUE_MESSAGE(max_dt <= actual, "a single dt_us must not exceed the segment");

  // Phase shape: accel intervals decrease, cruise is near-constant, decel
  // intervals increase. Compare windows, never exact per-event values.
  TEST_ASSERT_TRUE_MESSAGE(dt_early > dt_mid_accel, "accel intervals must decrease");
  TEST_ASSERT_TRUE_MESSAGE(dt_mid_accel >= dt_cruise1, "accel end must be <= cruise");
  const uint32_t cruise_tol = (dt_cruise1 / 10 > 2) ? (dt_cruise1 / 10) : 2;
  const uint32_t cruise_diff =
      (dt_cruise1 > dt_cruise2) ? (dt_cruise1 - dt_cruise2) : (dt_cruise2 - dt_cruise1);
  TEST_ASSERT_TRUE_MESSAGE(cruise_diff <= cruise_tol, "cruise intervals must be near-constant");
  TEST_ASSERT_TRUE_MESSAGE(dt_decel_start <= dt_last, "decel intervals must increase");
  TEST_ASSERT_TRUE_MESSAGE(dt_last > dt_cruise2, "last interval must exceed cruise");
}

void test_generator_done_and_remaining_at_exhaustion() {
  const MotionLimits lim{};
  const MoveSegment m = makeMove(500, -200, 1000000);
  const SegmentPlan plan = planSegment(m, 0, 0, lim);
  const uint32_t dom = dominantSteps(m);
  StepGenerator gen;
  gen.start(m, plan);
  TEST_ASSERT_FALSE(gen.done());

  StepEvent ev{};
  uint32_t emitted = 0;
  while (emitted < dom && gen.next(ev)) {
    emitted++;
  }
  TEST_ASSERT_EQUAL_UINT32(dom, emitted);
  TEST_ASSERT_TRUE(gen.done());
  StepEvent again{};
  TEST_ASSERT_FALSE(gen.next(again));
  TEST_ASSERT_EQUAL_INT32(static_cast<int32_t>(abs32(m.steps[0])), gen.emittedSteps(0));
  TEST_ASSERT_EQUAL_INT32(static_cast<int32_t>(abs32(m.steps[1])), gen.emittedSteps(1));
  TEST_ASSERT_EQUAL_INT32(0, gen.remainingSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, gen.remainingSteps(1));
  TEST_ASSERT_EQUAL_UINT32(0, gen.remainingUs());
}

void test_generator_abort_mid_segment() {
  const MotionLimits lim{};
  const MoveSegment m = makeMove(1000, 400, 2000000);
  const SegmentPlan plan = planSegment(m, 0, 0, lim);
  const uint32_t dom = dominantSteps(m);
  StepGenerator gen;
  gen.start(m, plan);
  TEST_ASSERT_FALSE(gen.done());

  const uint32_t half = dom / 2;
  uint32_t tally[2] = {0, 0};
  StepEvent ev{};
  for (uint32_t i = 0; i < half; ++i) {
    TEST_ASSERT_TRUE(gen.next(ev));
    for (uint8_t axis = 0; axis < 2; ++axis) {
      if ((ev.step_mask & static_cast<uint8_t>(1u << axis)) != 0) tally[axis]++;
    }
  }
  gen.abort();
  TEST_ASSERT_TRUE(gen.done());
  TEST_ASSERT_FALSE(gen.next(ev));

  for (uint8_t axis = 0; axis < 2; ++axis) {
    const uint32_t total = static_cast<uint32_t>(abs32(m.steps[axis]));
    TEST_ASSERT_EQUAL_INT32(static_cast<int32_t>(tally[axis]), gen.emittedSteps(axis));
    TEST_ASSERT_EQUAL_INT32(static_cast<int32_t>(total - tally[axis]),
                            gen.remainingSteps(axis));
    TEST_ASSERT_EQUAL_INT32(static_cast<int32_t>(total),
                            gen.emittedSteps(axis) + gen.remainingSteps(axis));
  }
  TEST_ASSERT_EQUAL_UINT32(0, gen.remainingUs());
}

void test_generator_remaining_us_decreases() {
  const MotionLimits lim{};
  const MoveSegment m = makeMove(2000, 0, 0);
  const SegmentPlan plan = planSegment(m, 0, 0, lim);
  StepGenerator gen;
  gen.start(m, plan);
  TEST_ASSERT_FALSE(gen.done());

  StepEvent ev{};
  TEST_ASSERT_TRUE(gen.next(ev));
  const uint32_t r1 = gen.remainingUs();
  TEST_ASSERT_TRUE(r1 > 0);
  TEST_ASSERT_TRUE(r1 <= plan.actual_duration_us);
  for (uint32_t i = 0; i < 100; ++i) {
    TEST_ASSERT_TRUE(gen.next(ev));
  }
  const uint32_t r2 = gen.remainingUs();
  TEST_ASSERT_TRUE(r2 < r1);
}

void test_generator_zero_step_move() {
  // Degenerate guard: no dominant step => no events, immediately done.
  const MotionLimits lim{};
  const MoveSegment m = makeMove(0, 0, 12345);
  const SegmentPlan plan = planSegment(m, 0, 0, lim);
  StepGenerator gen;
  gen.start(m, plan);
  TEST_ASSERT_TRUE(gen.done());
  StepEvent ev{};
  TEST_ASSERT_FALSE(gen.next(ev));
  TEST_ASSERT_EQUAL_INT32(0, gen.remainingSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, gen.remainingSteps(1));
  TEST_ASSERT_EQUAL_INT32(0, gen.emittedSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, gen.emittedSteps(1));
  TEST_ASSERT_EQUAL_UINT32(0, gen.remainingUs());
}

// ============================================================================
// C. LookaheadPlanner
// ============================================================================

void test_planner_default_limits() {
  // Defaults come from MotionLimits' in-class initialisers. Guard only.
  LookaheadPlanner p;
  TEST_ASSERT_EQUAL_UINT32(2000, p.limits().max_speed_sps[0]);
  TEST_ASSERT_EQUAL_UINT32(2000, p.limits().max_speed_sps[1]);
  TEST_ASSERT_EQUAL_UINT32(8000, p.limits().max_accel_sps2[0]);
  TEST_ASSERT_EQUAL_UINT32(8000, p.limits().max_accel_sps2[1]);
  TEST_ASSERT_EQUAL_UINT32(50, p.limits().junction_deviation_um);
}

void test_planner_configure_stores_limits() {
  LookaheadPlanner p;
  MotionLimits lim{};
  lim.max_speed_sps[0] = 1111;
  lim.max_speed_sps[1] = 2222;
  lim.max_accel_sps2[0] = 3333;
  lim.max_accel_sps2[1] = 4444;
  lim.junction_deviation_um = 77;
  p.configure(lim);
  TEST_ASSERT_EQUAL_UINT32(1111, p.limits().max_speed_sps[0]);
  TEST_ASSERT_EQUAL_UINT32(2222, p.limits().max_speed_sps[1]);
  TEST_ASSERT_EQUAL_UINT32(3333, p.limits().max_accel_sps2[0]);
  TEST_ASSERT_EQUAL_UINT32(4444, p.limits().max_accel_sps2[1]);
  TEST_ASSERT_EQUAL_UINT32(77, p.limits().junction_deviation_um);
}

void test_planner_capacity_and_reset() {
  LookaheadPlanner p;
  TEST_ASSERT_EQUAL_UINT8(16, LookaheadPlanner::kCapacity);
  TEST_ASSERT_TRUE(p.empty());
  TEST_ASSERT_EQUAL_UINT8(0, p.size());

  for (uint8_t i = 0; i < LookaheadPlanner::kCapacity; ++i) {
    TEST_ASSERT_TRUE(p.push(makeMove(1000 + i, 0, 1000000)));
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(i + 1), p.size());
    TEST_ASSERT_FALSE(p.empty());
  }
  TEST_ASSERT_FALSE(p.push(makeMove(1, 0, 1000)));
  TEST_ASSERT_EQUAL_UINT8(LookaheadPlanner::kCapacity, p.size());

  p.reset();
  TEST_ASSERT_TRUE(p.empty());
  TEST_ASSERT_EQUAL_UINT8(0, p.size());
  TEST_ASSERT_TRUE(p.push(makeMove(42, -42, 1000)));
  TEST_ASSERT_EQUAL_UINT8(1, p.size());
}

void test_planner_fifo_order_and_pop() {
  LookaheadPlanner p;
  const MoveSegment segs[4] = {
      makeMove(1000, 0, 1000000),
      makeMove(0, 800, 1000000),
      makeMove(-500, 500, 1000000),
      makeMove(300, -100, 1000000),
  };
  for (const MoveSegment& s : segs) {
    TEST_ASSERT_TRUE(p.push(s));
  }
  TEST_ASSERT_EQUAL_UINT8(4, p.size());
  for (uint8_t i = 0; i < 4; ++i) {
    assertMoveEq(segs[i], p.segment(i));
  }

  for (uint8_t i = 0; i < 4; ++i) {
    SegmentPlan plan{};
    TEST_ASSERT_TRUE(p.pop(plan));
    assertMoveEq(segs[i], plan.move);
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(3 - i), p.size());
  }
  TEST_ASSERT_TRUE(p.empty());
  SegmentPlan none{};
  TEST_ASSERT_FALSE(p.pop(none));
}

void test_planner_tail_exits_zero() {
  LookaheadPlanner p;
  TEST_ASSERT_TRUE(p.push(makeMove(10000, 0, 1000000)));
  TEST_ASSERT_TRUE(p.push(makeMove(10000, 0, 1000000)));
  TEST_ASSERT_TRUE(p.push(makeMove(10000, 0, 1000000)));
  TEST_ASSERT_EQUAL_UINT8(3, p.size());
  TEST_ASSERT_EQUAL_UINT32(0, p.exitSpeed(2));

  SegmentPlan plan{};
  TEST_ASSERT_TRUE(p.pop(plan));
  TEST_ASSERT_EQUAL_UINT8(2, p.size());
  TEST_ASSERT_EQUAL_UINT32(0, p.exitSpeed(1));

  TEST_ASSERT_TRUE(p.pop(plan));
  TEST_ASSERT_EQUAL_UINT8(1, p.size());
  TEST_ASSERT_EQUAL_UINT32(0, p.exitSpeed(0));
}

void test_planner_collinear_junction() {
  // Header: entrySpeed(0) is the head entry and defaults to zero; the
  // junction between segments 0 and 1 is exitSpeed(0) / entrySpeed(1).
  LookaheadPlanner p;
  for (uint8_t i = 0; i < 3; ++i) {
    TEST_ASSERT_TRUE(p.push(makeMove(10000, 0, 1000000)));
  }
  TEST_ASSERT_EQUAL_UINT8(3, p.size());
  const uint32_t j0 = p.exitSpeed(0);
  const uint32_t j1 = p.exitSpeed(1);
  TEST_ASSERT_TRUE(j0 > 0);
  TEST_ASSERT_TRUE(j1 > 0);
  TEST_ASSERT_TRUE(j0 <= 2000);
  TEST_ASSERT_TRUE(j1 <= 2000);
  TEST_ASSERT_TRUE(p.entrySpeed(1) > 0);
  TEST_ASSERT_TRUE(p.entrySpeed(1) <= 2000);
}

void test_planner_full_reversal_zero() {
  LookaheadPlanner p;
  TEST_ASSERT_TRUE(p.push(makeMove(1000, 0, 1000000)));
  TEST_ASSERT_TRUE(p.push(makeMove(-1000, 0, 1000000)));
  TEST_ASSERT_EQUAL_UINT8(2, p.size());
  TEST_ASSERT_EQUAL_UINT32(0, p.exitSpeed(0));
  TEST_ASSERT_EQUAL_UINT32(0, p.entrySpeed(1));
}

void test_planner_corner_below_collinear() {
  LookaheadPlanner collinear;
  LookaheadPlanner corner;
  TEST_ASSERT_TRUE(collinear.push(makeMove(10000, 0, 1000000)));
  TEST_ASSERT_TRUE(collinear.push(makeMove(10000, 0, 1000000)));
  TEST_ASSERT_TRUE(corner.push(makeMove(10000, 0, 1000000)));
  TEST_ASSERT_TRUE(corner.push(makeMove(0, 10000, 1000000)));
  TEST_ASSERT_EQUAL_UINT8(2, collinear.size());
  TEST_ASSERT_EQUAL_UINT8(2, corner.size());

  const uint32_t j_collinear = collinear.exitSpeed(0);
  const uint32_t j_corner = corner.exitSpeed(0);
  TEST_ASSERT_TRUE(j_collinear > 0);
  TEST_ASSERT_TRUE(j_corner > 0);
  TEST_ASSERT_TRUE(j_corner < j_collinear);
  TEST_ASSERT_TRUE(j_collinear <= 2000);
  TEST_ASSERT_TRUE(j_corner <= 2000);
}

void test_planner_set_entry_speed_and_pop_continuity() {
  LookaheadPlanner p;
  for (uint8_t i = 0; i < 3; ++i) {
    TEST_ASSERT_TRUE(p.push(makeMove(20000, 0, 10000000)));
  }
  p.setEntrySpeed(500);
  TEST_ASSERT_EQUAL_UINT32(500, p.entrySpeed(0));
  const uint32_t head_entry = p.entrySpeed(0);
  const uint32_t head_exit = p.exitSpeed(0);
  TEST_ASSERT_TRUE(head_exit > 0);

  SegmentPlan plan{};
  TEST_ASSERT_TRUE(p.pop(plan));
  TEST_ASSERT_EQUAL_UINT32(head_entry, plan.entry_speed_sps);
  TEST_ASSERT_EQUAL_UINT32(head_exit, plan.exit_speed_sps);
  TEST_ASSERT_EQUAL_UINT8(2, p.size());
  // Streaming continuity: the new head enters at the old head's exit speed.
  TEST_ASSERT_EQUAL_UINT32(head_exit, p.entrySpeed(0));
}

void test_planner_recompute_idempotent() {
  LookaheadPlanner p;
  TEST_ASSERT_TRUE(p.push(makeMove(1000, 0, 1000000)));
  TEST_ASSERT_TRUE(p.push(makeMove(1000, 0, 1000000)));
  TEST_ASSERT_TRUE(p.push(makeMove(0, 1000, 1000000)));
  TEST_ASSERT_TRUE(p.push(makeMove(0, 1000, 1000000)));
  TEST_ASSERT_EQUAL_UINT8(4, p.size());

  uint32_t entry[4] = {0, 0, 0, 0};
  uint32_t exit[4] = {0, 0, 0, 0};
  for (uint8_t i = 0; i < 4; ++i) {
    entry[i] = p.entrySpeed(i);
    exit[i] = p.exitSpeed(i);
  }

  p.recompute();
  for (uint8_t i = 0; i < 4; ++i) {
    TEST_ASSERT_EQUAL_UINT32(entry[i], p.entrySpeed(i));
    TEST_ASSERT_EQUAL_UINT32(exit[i], p.exitSpeed(i));
  }

  p.recompute();
  for (uint8_t i = 0; i < 4; ++i) {
    TEST_ASSERT_EQUAL_UINT32(entry[i], p.entrySpeed(i));
    TEST_ASSERT_EQUAL_UINT32(exit[i], p.exitSpeed(i));
  }
}

void test_planner_pop_empty_returns_false() {
  // Degenerate guard: pop on an empty queue must not touch the plan.
  LookaheadPlanner p;
  SegmentPlan plan{};
  TEST_ASSERT_TRUE(p.empty());
  TEST_ASSERT_FALSE(p.pop(plan));
}

int main() {
  UNITY_BEGIN();
  // A. planSegment
  RUN_TEST(test_plan_zero_step_move_is_all_zero);
  RUN_TEST(test_plan_dominant_axis_selection);
  RUN_TEST(test_plan_phase_counts_and_times_sum);
  RUN_TEST(test_plan_zero_duration_uses_limit_speed);
  RUN_TEST(test_plan_respects_per_axis_speed_cap);
  RUN_TEST(test_plan_triangular_short_move);
  RUN_TEST(test_plan_stretch_infeasible_and_honor_feasible);
  RUN_TEST(test_plan_entry_exit_clamped);
  RUN_TEST(test_plan_large_steps_near_int32_bounds);
  // B. StepGenerator
  RUN_TEST(test_generator_exact_step_counts);
  RUN_TEST(test_generator_direction_masks);
  RUN_TEST(test_generator_timing_profile);
  RUN_TEST(test_generator_done_and_remaining_at_exhaustion);
  RUN_TEST(test_generator_abort_mid_segment);
  RUN_TEST(test_generator_remaining_us_decreases);
  RUN_TEST(test_generator_zero_step_move);
  // C. LookaheadPlanner
  RUN_TEST(test_planner_default_limits);
  RUN_TEST(test_planner_configure_stores_limits);
  RUN_TEST(test_planner_capacity_and_reset);
  RUN_TEST(test_planner_fifo_order_and_pop);
  RUN_TEST(test_planner_tail_exits_zero);
  RUN_TEST(test_planner_collinear_junction);
  RUN_TEST(test_planner_full_reversal_zero);
  RUN_TEST(test_planner_corner_below_collinear);
  RUN_TEST(test_planner_set_entry_speed_and_pop_continuity);
  RUN_TEST(test_planner_recompute_idempotent);
  RUN_TEST(test_planner_pop_empty_returns_false);
  return UNITY_END();
}
