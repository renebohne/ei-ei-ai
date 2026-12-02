#pragma once

// Motion kernel — CANONICAL API (issue 011 red phase).
//
// Standalone, pure-C++ motion math for the eieiai firmware. Nothing here
// touches `core::Machine`, the protocol layers, HAL headers or hardware
// timers: issue 032 wires this kernel into the action queue and the AVR
// Timer1 ISR. The kernel is deterministic and integer-only in its hot path
// (no floating point, no heap, no `String`, fixed storage).
//
// Three layers:
//   1. `planSegment()` — one segment's trapezoidal/triangular velocity
//      envelope from a nominal `SM` duration and the hard `MotionLimits`.
//   2. `StepGenerator` — the fixed-point two-axis DDA that turns a planned
//      segment into `(dt_us, step_mask, dir_mask)` events.
//   3. `LookaheadPlanner` — a 16-segment junction-speed queue (forward /
//      backward passes) that plans the head segment on `pop()`.
//
// Units and conventions:
//   * Steps are `int32_t` per axis; axis 0 = motor1, axis 1 = motor2.
//   * Speeds are steps per second along the DOMINANT axis ("path speed");
//     a segment's per-axis rate is `path_speed * |steps[axis]| / dominant`.
//   * Acceleration is steps/second² along the dominant axis.
//   * Durations are microseconds (`uint32_t`).
//   * `step_mask` bit 0 = axis 0, bit 1 = axis 1; a set bit means "step this
//     axis on this event". `dir_mask` uses the same bits; a set bit means the
//     positive direction (steps[axis] > 0).
//   * The dominant axis is `max(|steps[0]|, |steps[1]|)`; ties go to axis 0.
//     There is exactly one event per dominant-axis step, so `step_mask` is
//     never zero. A zero-step segment emits no events.
//
// Duration rule (owner ruling, issue 011):
//   `max_speed_sps` / `max_accel_sps2` are HARD CEILINGS. The requested
//   nominal speed is `dominant_steps * 1e6 / duration_us`, capped at the
//   per-axis limits. The planner ramps subject to the acceleration ceilings;
//   when the nominal duration is physically too short it STRETCHES the
//   segment (actual_duration_us > duration_us) instead of exceeding a limit
//   or stalling. When the nominal duration is feasible it is honored (the
//   trapezoid is shaped to finish in `duration_us`); only an infeasible
//   request stretches. All time math uses 64-bit intermediates and saturated
//   `uint32_t` outputs: a path longer than ~4295 s of motion saturates the
//   time fields at UINT32_MAX rather than wrapping.
//
// Portable-core rules (AGENTS.md): <stdint.h> only, no heap, no `String`,
// fixed static storage, never blocks.

#include <stdint.h>

namespace eieiai::core {

/// Hard motion ceilings. Issue 012 maps `MachineConfig`'s motion fields into
/// this struct; issue 011 is deliberately independent of that model.
struct MotionLimits {
  uint32_t max_speed_sps[2] = {2000, 2000};
  uint32_t max_accel_sps2[2] = {8000, 8000};
  /// Cornering allowance. Treated as a dimensionless tuning scalar for now
  /// (larger = keeps more speed through a corner). 012 may refine it with a
  /// steps-per-unit conversion; the kernel only needs a monotonic knob.
  uint32_t junction_deviation_um = 50;
};

/// One EBB `SM` segment: signed steps per axis plus the nominal duration the
/// host asked for. The planner may stretch the duration (see file header).
struct MoveSegment {
  int32_t steps[2] = {0, 0};
  uint32_t duration_us = 0;
};

/// One DDA event. `dt_us` is the delay from the previous event (for the first
/// event, from the segment start). At least one axis steps per event.
struct StepEvent {
  uint32_t dt_us = 0;
  uint8_t step_mask = 0;
  uint8_t dir_mask = 0;
};

/// A planned segment: the velocity envelope and the phase split.
/// `cruise_speed_sps` is the peak speed for a triangular profile.
/// The phase step counts always sum to the dominant step count.
struct SegmentPlan {
  MoveSegment move{};
  uint32_t entry_speed_sps = 0;
  uint32_t cruise_speed_sps = 0;
  uint32_t exit_speed_sps = 0;
  uint32_t accel_sps2 = 0;
  uint32_t accel_steps = 0;
  uint32_t cruise_steps = 0;
  uint32_t decel_steps = 0;
  uint32_t accel_us = 0;
  uint32_t cruise_us = 0;
  uint32_t decel_us = 0;
  uint32_t actual_duration_us = 0;  // may exceed the nominal duration
  bool triangular = false;          // no cruise phase (peak below the cap)
};

/// Plan one segment.
///
/// Rules:
///   * dominant == 0            -> all-zero plan (no motion, no duration).
///   * duration_us == 0         -> plan at the limit speed (no division by zero).
///   * per-axis ceilings        -> the dominant path speed is the tightest
///                                 `max_speed_sps[axis] * dominant / |steps[axis]|`.
///   * same for acceleration    -> the dominant path acceleration is the
///                                 tightest `max_accel_sps2[axis] * dominant / |steps[axis]|`.
///   * entry/exit speeds        -> clamped to `[0, cruise]` and to the speeds
///                                 reachable within the segment (no impossible
///                                 deceleration).
///   * too short for the cap    -> triangular: solve the peak speed that fits
///                                 both ramps, `cruise_steps == 0`, and set
///                                 `triangular = true`.
///   * nominal too fast/short   -> stretch `actual_duration_us`; never exceed
///                                 a limit.
SegmentPlan planSegment(const MoveSegment& move, uint32_t entry_speed_sps,
                        uint32_t exit_speed_sps, const MotionLimits& limits);

/// Pure two-axis DDA over one planned segment.
///
/// `start()` arms the generator; `next()` yields one event per dominant-axis
/// step in time order and returns false when the segment is exhausted or
/// aborted. The emitted per-axis step counts are exactly `|move.steps[axis]|`.
/// `remainingUs()` reports the time from the last emitted event to the planned
/// segment end (zero once exhausted or aborted).
///
/// Abort is the kernel half of `ES` (issue 032 wires the actual `ES` handler):
/// `abort()` stops immediately and `remainingSteps()` reports what was not
/// emitted.
class StepGenerator {
 public:
  void start(const MoveSegment& move, const SegmentPlan& plan);
  bool next(StepEvent& event);
  bool done() const;
  void abort();
  int32_t remainingSteps(uint8_t axis) const;
  int32_t emittedSteps(uint8_t axis) const;
  uint32_t remainingUs() const;

 private:
  // Timestamp (microseconds from segment start) of the event at `index`
  // (0-based), derived from the plan's phase counts and speeds.
  uint64_t eventTimeUs(uint32_t index) const;

  MoveSegment move_{};
  SegmentPlan plan_{};
  uint32_t steps_abs_[2] = {0, 0};  // |move_.steps[axis]|
  uint32_t emitted_[2] = {0, 0};
  uint32_t err_[2] = {0, 0};        // Bresenham accumulators
  uint32_t total_steps_ = 0;        // dominant step count
  uint32_t accel_steps_ = 0;        // sanitized plan phase counts
  uint32_t cruise_steps_ = 0;
  uint32_t next_index_ = 0;         // 0-based index of the next event
  uint64_t last_time_us_ = 0;       // timestamp of the last emitted event
  bool finished_ = true;
};

/// Fixed-capacity junction-lookahead queue over `MoveSegment`s.
///
/// Junction speeds are computed from the direction change between consecutive
/// segments and `junction_deviation_um`, then capped by what the surrounding
/// segments can reach under their acceleration ceilings (forward/backward
/// passes). Collinear segments keep speed across the boundary; a full reversal
/// drops to zero; a 90° corner keeps an intermediate speed below the collinear
/// speed; the queue tail always exits at zero. `setEntrySpeed()` supplies the
/// speed the machine already has when the queue head starts (defaults to
/// zero; a value within the head's speed ceiling is used as-is, a larger one
/// is clamped). `pop()` plans the head with its computed entry/exit
/// speeds and shifts the queue, keeping entry continuity for streaming.
class LookaheadPlanner {
 public:
  static constexpr uint8_t kCapacity = 16;  // DEC7 FIFO depth

  void configure(const MotionLimits& limits);
  const MotionLimits& limits() const;

  void reset();
  void setEntrySpeed(uint32_t entry_speed_sps);

  uint32_t entrySpeed(uint8_t index) const;
  uint32_t exitSpeed(uint8_t index) const;
  const MoveSegment& segment(uint8_t index) const;

  uint8_t size() const;
  bool empty() const;

  /// Appends a segment and recomputes the junction speeds. False when full.
  bool push(const MoveSegment& move);

  /// Plans the head with its entry/exit speeds, then removes it. False when
  /// empty.
  bool pop(SegmentPlan& plan);

  /// Re-run the forward/backward passes (called by push/pop).
  void recompute();

 private:
  MotionLimits limits_{};
  MoveSegment queue_[kCapacity] = {};
  uint32_t entry_[kCapacity] = {};
  uint32_t exit_[kCapacity] = {};
  uint8_t size_ = 0;
  uint32_t head_entry_speed_sps_ = 0;
};

// ---------------------------------------------------------------------------
// GREEN PHASE (issue 011). Integer-only helpers shared by the three layers.
// Everything lives in `detail`, is header-only and pulls in no new headers.
// ---------------------------------------------------------------------------
namespace detail {

inline uint64_t absSteps(int32_t v) {
  return v < 0 ? static_cast<uint64_t>(-static_cast<int64_t>(v))
               : static_cast<uint64_t>(v);
}

/// |steps| as uint32; the magnitude of INT32_MIN (2^31) still fits.
inline uint32_t absSteps32(int32_t v) {
  const uint64_t a = absSteps(v);
  return a > 0xFFFFFFFFull ? 0xFFFFFFFFu : static_cast<uint32_t>(a);
}

inline uint32_t satU32(uint64_t v) {
  return v > 0xFFFFFFFFull ? 0xFFFFFFFFu : static_cast<uint32_t>(v);
}

inline uint64_t satAdd(uint64_t a, uint64_t b) {
  return (a > UINT64_MAX - b) ? UINT64_MAX : a + b;
}

#if defined(__AVR__)
__attribute__((noinline))
#endif
inline uint64_t satMul(uint64_t a, uint64_t b) {
  if (a == 0 || b == 0) return 0;
  if (a > UINT64_MAX / b) return UINT64_MAX;
  return a * b;
}

/// (a * b) / c with saturation; integer only, 64-bit safe.
#if defined(__AVR__)
__attribute__((noinline))
#endif
inline uint64_t mulDivSat(uint64_t a, uint64_t b, uint64_t c) {
  if (c == 0) return UINT64_MAX;
  if (a == 0 || b == 0) return 0;
  if (a > UINT64_MAX / b) return UINT64_MAX;
  return (a * b) / c;
}

/// Restoring integer square root, floor(sqrt(n)). No division, no floats.
#if defined(__AVR__)
__attribute__((noinline))
#endif
inline uint64_t isqrt64(uint64_t n) {
  uint64_t x = 0;
  uint64_t bit = static_cast<uint64_t>(1) << 62;
  while (bit > n) bit >>= 2;
  while (bit != 0) {
    if (n >= x + bit) {
      n -= x + bit;
      x = (x >> 1) + bit;
    } else {
      x >>= 1;
    }
    bit >>= 2;
  }
  return x;
}

/// Integer division rounded to nearest (ties up); `den` must be non-zero.
#if defined(__AVR__)
__attribute__((noinline))
#endif
inline uint64_t divRound(uint64_t num, uint64_t den) {
  if (den == 0) return 0;
  const uint64_t half = den / 2;
  if (num > UINT64_MAX - half) return UINT64_MAX / den;
  return (num + half) / den;
}

inline uint32_t dominantSteps(const MoveSegment& m) {
  const uint32_t a0 = absSteps32(m.steps[0]);
  const uint32_t a1 = absSteps32(m.steps[1]);
  return (a0 >= a1) ? a0 : a1;
}

/// Dominant-axis ("path") ceilings for one segment: the tightest per-axis
/// limit expressed in dominant-axis steps. Never returns zero (a zero ceiling
/// is degenerate; clamping to 1 sps keeps the math defined).
struct PathCaps {
  uint32_t speed_sps = 0;
  uint32_t accel_sps2 = 0;
};

inline PathCaps pathCaps(const MoveSegment& m, const MotionLimits& lim) {
  PathCaps caps{};
  const uint64_t dom = dominantSteps(m);
  if (dom == 0) return caps;
  uint64_t speed = UINT64_MAX;
  uint64_t accel = UINT64_MAX;
  for (uint8_t a = 0; a < 2; ++a) {
    const uint64_t s = absSteps(m.steps[a]);
    if (s == 0) continue;
    const uint64_t sp = (static_cast<uint64_t>(lim.max_speed_sps[a]) * dom) / s;
    const uint64_t ac =
        (static_cast<uint64_t>(lim.max_accel_sps2[a]) * dom) / s;
    if (sp < speed) speed = sp;
    if (ac < accel) accel = ac;
  }
  caps.speed_sps = satU32(speed);
  caps.accel_sps2 = satU32(accel);
  if (caps.speed_sps == 0) caps.speed_sps = 1;
  if (caps.accel_sps2 == 0) caps.accel_sps2 = 1;
  return caps;
}

/// Unit direction of a segment in Q16 (fixed point, 1.0 == 65536).
struct DirQ16 {
  int32_t x = 0;
  int32_t y = 0;
};

inline DirQ16 directionQ16(const MoveSegment& m) {
  DirQ16 d{};
  const uint64_t len = isqrt64(satAdd(satMul(absSteps(m.steps[0]), absSteps(m.steps[0])),
                                      satMul(absSteps(m.steps[1]), absSteps(m.steps[1]))));
  if (len == 0) return d;
  d.x = static_cast<int32_t>((satMul(absSteps(m.steps[0]), 65536) / len) *
                             (m.steps[0] < 0 ? -1 : 1));
  d.y = static_cast<int32_t>((satMul(absSteps(m.steps[1]), 65536) / len) *
                             (m.steps[1] < 0 ? -1 : 1));
  return d;
}

/// Junction speed (dominant-axis sps) between two consecutive segments.
/// GRBL-style junction deviation: sin(theta/2) = sqrt((1-cos)/2) with
/// cos = -dot; v = sqrt(a * dev * sh / (1 - sh)). Collinear -> the cap,
/// 90 degrees -> an intermediate speed, a reversal -> 0.
inline uint32_t junctionSpeed(const MoveSegment& prev, const MoveSegment& next,
                              const PathCaps& prev_caps, const PathCaps& next_caps,
                              uint32_t junction_deviation_um) {
  const uint32_t cap = prev_caps.speed_sps < next_caps.speed_sps
                           ? prev_caps.speed_sps
                           : next_caps.speed_sps;
  const uint32_t accel = prev_caps.accel_sps2 < next_caps.accel_sps2
                             ? prev_caps.accel_sps2
                             : next_caps.accel_sps2;
  const DirQ16 a = directionQ16(prev);
  const DirQ16 b = directionQ16(next);
  if ((a.x == 0 && a.y == 0) || (b.x == 0 && b.y == 0)) return 0;
  // cos_theta = -(a . b), Q16.
  const int64_t dot = static_cast<int64_t>(a.x) * b.x + static_cast<int64_t>(a.y) * b.y;
  const int64_t cos_q16 = -(dot / 65536);  // [-65536, 65536]
  // 0.5 * (1 - cos) in Q16.
  const uint64_t half_q16 = static_cast<uint64_t>(65536 - cos_q16) / 2;
  const uint64_t sh_q16 = isqrt64(half_q16 * 65536);  // sin(theta/2) in Q16
  if (sh_q16 == 0) return 0;                          // full reversal
  if (sh_q16 >= 65536) return cap;                    // collinear: keep the cap
  const uint64_t v2 = satMul(satMul(accel, junction_deviation_um), sh_q16) /
                      (65536 - sh_q16);
  const uint64_t v = isqrt64(v2);
  return satU32(v < cap ? v : cap);
}

}  // namespace detail

inline SegmentPlan planSegment(const MoveSegment& move, uint32_t entry_speed_sps,
                               uint32_t exit_speed_sps, const MotionLimits& limits) {
  using detail::isqrt64;
  using detail::satAdd;
  using detail::satMul;
  using detail::satU32;

  SegmentPlan plan{};
  plan.move = move;
  const uint64_t dom = detail::dominantSteps(move);
  if (dom == 0) return plan;  // no motion: all-zero plan

  const detail::PathCaps caps = detail::pathCaps(move, limits);
  const uint64_t v_cap = caps.speed_sps;
  const uint64_t accel = caps.accel_sps2;

  // Entry/exit: clamp to the path ceiling, then to what this segment can
  // physically reach (never require an impossible deceleration).
  uint64_t e = entry_speed_sps < v_cap ? entry_speed_sps : v_cap;
  uint64_t x = exit_speed_sps < v_cap ? exit_speed_sps : v_cap;
  for (uint8_t pass = 0; pass < 2; ++pass) {
    const uint64_t x_reach =
        isqrt64(satAdd(satMul(x, x), satMul(2, satMul(accel, dom))));
    if (e > x_reach) e = x_reach;
    const uint64_t e_reach =
        isqrt64(satAdd(satMul(e, e), satMul(2, satMul(accel, dom))));
    if (x > e_reach) x = e_reach;
  }
  const uint64_t v_lo = e > x ? e : x;

  // Peak speed: honor the feasible nominal duration, otherwise stretch at
  // the cap. The nominal time equation for a trapezoid is
  //   v^2 - (e + x + A*T) v + (A*D + (e^2 + x^2)/2) = 0
  // and the physically meaningful solution is the lower root.
  uint64_t peak = v_cap;
  if (move.duration_us == 0) {
    peak = v_cap;  // no nominal time: run at the limit speed
  } else {
    const uint64_t b =
        e + x + satMul(accel, move.duration_us) / 1000000u;  // e + x + A*T
    const uint64_t c =
        satAdd(satMul(accel, dom), satAdd(satMul(e, e), satMul(x, x)) / 2);
    const uint64_t bb = satMul(b, b);
    const uint64_t four_c = satMul(4, c);
    if (bb >= four_c) {
      const uint64_t root = isqrt64(bb - four_c);
      peak = (b - root) / 2;  // lower root
      if (peak < v_lo) peak = v_lo;
      if (peak > v_cap) peak = v_cap;
    } else {
      peak = v_cap;  // request too short: stretch
    }
  }

  // Triangular when both ramps do not fit in the segment.
  const uint64_t peak_sq = satMul(peak, peak);
  const uint64_t ramp_num =
      satAdd(peak_sq - satMul(e, e), peak_sq - satMul(x, x));
  const bool triangular = ramp_num > satMul(2, satMul(accel, dom));
  if (triangular) {
    // cruise_steps == 0: v^2 = A*D + (e^2 + x^2)/2.
    peak = isqrt64(satAdd(satMul(accel, dom),
                          satAdd(satMul(e, e), satMul(x, x)) / 2));
    if (peak < v_lo) peak = v_lo;
    if (peak > v_cap) peak = v_cap;
  }

  const uint64_t two_a = satMul(2, accel);
  uint64_t accel_steps = 0;
  uint64_t decel_steps = 0;
  uint64_t cruise_steps = 0;
  if (triangular) {
    accel_steps = detail::divRound(satMul(peak, peak) - satMul(e, e), two_a);
    if (accel_steps > dom) accel_steps = dom;
    decel_steps = dom - accel_steps;
    cruise_steps = 0;
  } else {
    accel_steps = detail::divRound(satMul(peak, peak) - satMul(e, e), two_a);
    decel_steps = detail::divRound(satMul(peak, peak) - satMul(x, x), two_a);
    if (satAdd(accel_steps, decel_steps) > dom) {
      // Rounding overshoot on a plan whose ramps just fit: drop the cruise.
      if (accel_steps > dom) accel_steps = dom;
      decel_steps = dom - accel_steps;
      cruise_steps = 0;
    } else {
      cruise_steps = dom - accel_steps - decel_steps;
    }
  }

  const uint64_t accel_us = detail::mulDivSat(peak - e, 1000000, accel);
  const uint64_t decel_us = detail::mulDivSat(peak - x, 1000000, accel);
  const uint64_t cruise_us =
      (peak == 0) ? 0 : detail::mulDivSat(cruise_steps, 1000000, peak);
  const uint64_t actual_us = satAdd(satAdd(accel_us, cruise_us), decel_us);

  plan.entry_speed_sps = satU32(e);
  plan.cruise_speed_sps = satU32(peak);
  plan.exit_speed_sps = satU32(x);
  plan.accel_sps2 = satU32(accel);
  plan.accel_steps = satU32(accel_steps);
  plan.cruise_steps = satU32(cruise_steps);
  plan.decel_steps = satU32(decel_steps);
  plan.accel_us = satU32(accel_us);
  plan.cruise_us = satU32(cruise_us);
  plan.decel_us = satU32(decel_us);
  plan.actual_duration_us = satU32(actual_us);
  plan.triangular = triangular;
  return plan;
}

// ---------------------------------------------------------------------------
// StepGenerator
// ---------------------------------------------------------------------------

inline void StepGenerator::start(const MoveSegment& move, const SegmentPlan& plan) {
  move_ = move;
  plan_ = plan;
  steps_abs_[0] = detail::absSteps32(move.steps[0]);
  steps_abs_[1] = detail::absSteps32(move.steps[1]);
  total_steps_ = steps_abs_[0] >= steps_abs_[1] ? steps_abs_[0] : steps_abs_[1];
  // Sanitize the phase split so it always covers every dominant step.
  accel_steps_ = plan.accel_steps < total_steps_ ? plan.accel_steps : total_steps_;
  const uint32_t left = total_steps_ - accel_steps_;
  cruise_steps_ = plan.cruise_steps < left ? plan.cruise_steps : left;
  emitted_[0] = emitted_[1] = 0;
  err_[0] = err_[1] = 0;
  next_index_ = 0;
  last_time_us_ = 0;
  finished_ = (total_steps_ == 0);
}

inline uint64_t StepGenerator::eventTimeUs(uint32_t index) const {
  using detail::isqrt64;
  using detail::mulDivSat;
  using detail::satAdd;
  using detail::satMul;
  const uint64_t s = static_cast<uint64_t>(index) + 1u;  // steps reached
  const uint64_t dom = total_steps_;
  const uint64_t accel = plan_.accel_sps2 == 0 ? 1u : plan_.accel_sps2;
  const uint64_t e = plan_.entry_speed_sps;
  const uint64_t v = plan_.cruise_speed_sps;
  if (s <= accel_steps_) {
    // s = e*t + A*t^2/2  =>  t = (sqrt(e^2 + 2*A*s) - e) / A
    const uint64_t rad = satAdd(satMul(e, e), satMul(2, satMul(accel, s)));
    return mulDivSat(isqrt64(rad) - e, 1000000, accel);
  }
  const uint64_t accel_us = plan_.accel_us;
  if (s <= static_cast<uint64_t>(accel_steps_) + cruise_steps_) {
    if (v == 0) return accel_us;
    return satAdd(accel_us, mulDivSat(s - accel_steps_, 1000000, v));
  }
  // Deceleration: u = steps remaining, v_inst = sqrt(x^2 + 2*A*u).
  const uint64_t u = dom > s ? dom - s : 0;
  const uint64_t x = plan_.exit_speed_sps;
  const uint64_t rad = satAdd(satMul(x, x), satMul(2, satMul(accel, u)));
  const uint64_t root = isqrt64(rad);
  const uint64_t into_decel = mulDivSat(v > root ? v - root : 0, 1000000, accel);
  return satAdd(satAdd(accel_us, plan_.cruise_us), into_decel);
}

inline bool StepGenerator::next(StepEvent& event) {
  if (finished_) return false;
  const uint64_t now_us = eventTimeUs(next_index_);
  const uint64_t dt = now_us > last_time_us_ ? now_us - last_time_us_ : 0;
  event.dt_us = detail::satU32(dt);
  event.step_mask = 0;
  event.dir_mask = 0;
  for (uint8_t axis = 0; axis < 2; ++axis) {
    if (steps_abs_[axis] == 0) continue;
    // Bresenham: exactly floor((n+1)*|s|/D) - floor(n*|s|/D) steps so far.
    err_[axis] += steps_abs_[axis];
    if (err_[axis] >= total_steps_) {
      err_[axis] -= total_steps_;
      event.step_mask |= static_cast<uint8_t>(1u << axis);
      if (move_.steps[axis] > 0) event.dir_mask |= static_cast<uint8_t>(1u << axis);
      ++emitted_[axis];
    }
  }
  last_time_us_ = now_us;
  ++next_index_;
  if (next_index_ >= total_steps_) finished_ = true;
  return true;
}

inline bool StepGenerator::done() const { return finished_; }

inline void StepGenerator::abort() { finished_ = true; }

inline int32_t StepGenerator::remainingSteps(uint8_t axis) const {
  if (axis > 1) return 0;
  const uint32_t rem = steps_abs_[axis] - emitted_[axis];
  return rem > 0x7FFFFFFFu ? INT32_MAX : static_cast<int32_t>(rem);
}

inline int32_t StepGenerator::emittedSteps(uint8_t axis) const {
  if (axis > 1) return 0;
  return emitted_[axis] > 0x7FFFFFFFu ? INT32_MAX
                                      : static_cast<int32_t>(emitted_[axis]);
}

inline uint32_t StepGenerator::remainingUs() const {
  if (finished_ || total_steps_ == 0) return 0;
  const uint64_t actual = plan_.actual_duration_us;
  if (last_time_us_ >= actual) return 0;
  return detail::satU32(actual - last_time_us_);
}

inline void LookaheadPlanner::configure(const MotionLimits& limits) {
  limits_ = limits;
  recompute();
}

inline const MotionLimits& LookaheadPlanner::limits() const { return limits_; }

inline void LookaheadPlanner::reset() {
  size_ = 0;
  head_entry_speed_sps_ = 0;
}

inline void LookaheadPlanner::setEntrySpeed(uint32_t entry_speed_sps) {
  head_entry_speed_sps_ = entry_speed_sps;
  recompute();
}

inline uint32_t LookaheadPlanner::entrySpeed(uint8_t index) const {
  return index < size_ ? entry_[index] : 0;
}

inline uint32_t LookaheadPlanner::exitSpeed(uint8_t index) const {
  return index < size_ ? exit_[index] : 0;
}

inline const MoveSegment& LookaheadPlanner::segment(uint8_t index) const {
  return index < size_ ? queue_[index] : queue_[0];
}

inline uint8_t LookaheadPlanner::size() const { return size_; }

inline bool LookaheadPlanner::empty() const { return size_ == 0; }

inline bool LookaheadPlanner::push(const MoveSegment& move) {
  if (size_ == kCapacity) return false;
  queue_[size_] = move;
  ++size_;
  recompute();
  return true;
}

inline bool LookaheadPlanner::pop(SegmentPlan& plan) {
  if (size_ == 0) return false;
  plan = planSegment(queue_[0], entry_[0], exit_[0], limits_);
  // Streaming continuity: the next head enters at the popped segment's exit.
  head_entry_speed_sps_ = exit_[0];
  for (uint8_t i = 1; i < size_; ++i) {
    queue_[i - 1] = queue_[i];
  }
  --size_;
  recompute();
  return true;
}

inline void LookaheadPlanner::recompute() {
  using detail::isqrt64;
  using detail::satAdd;
  using detail::satMul;

  if (size_ == 0) return;

  detail::PathCaps caps[kCapacity]{};
  uint32_t junction[kCapacity] = {};
  for (uint8_t i = 0; i < size_; ++i) {
    caps[i] = detail::pathCaps(queue_[i], limits_);
  }
  for (uint8_t i = 0; i + 1 < size_; ++i) {
    junction[i] = detail::junctionSpeed(queue_[i], queue_[i + 1], caps[i], caps[i + 1],
                                        limits_.junction_deviation_um);
  }
  junction[size_ - 1] = 0;  // the queue tail always stops

  // Forward pass: each exit is bounded by the junction, the speed ceiling and
  // the distance available to accelerate.
  uint32_t entry = head_entry_speed_sps_;
  for (uint8_t i = 0; i < size_; ++i) {
    if (entry > caps[i].speed_sps) entry = caps[i].speed_sps;
    entry_[i] = entry;
    uint64_t exit = junction[i];
    if (exit > caps[i].speed_sps) exit = caps[i].speed_sps;
    const uint64_t dom = detail::dominantSteps(queue_[i]);
    const uint64_t reach = isqrt64(satAdd(satMul(entry, entry),
                                          satMul(2, satMul(caps[i].accel_sps2, dom))));
    if (exit > reach) exit = reach;
    exit_[i] = static_cast<uint32_t>(exit);
    entry = exit_[i];
  }
  // Keep the junction continuous when the next segment's ceiling is lower
  // than this segment's computed exit.
  for (uint8_t i = 0; i + 1 < size_; ++i) {
    if (exit_[i] > entry_[i + 1]) exit_[i] = entry_[i + 1];
  }

  // Backward pass: each entry must be able to decelerate to its exit within
  // the segment. Reductions propagate toward the head.
  for (int i = static_cast<int>(size_) - 1; i >= 0; --i) {
    const uint64_t dom = detail::dominantSteps(queue_[i]);
    const uint64_t reach = isqrt64(satAdd(satMul(exit_[i], exit_[i]),
                                          satMul(2, satMul(caps[i].accel_sps2, dom))));
    if (entry_[i] > reach) {
      entry_[i] = static_cast<uint32_t>(reach);
      if (i > 0 && exit_[i - 1] > entry_[i]) exit_[i - 1] = entry_[i];
    }
  }
}

}  // namespace eieiai::core
