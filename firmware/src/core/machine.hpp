#pragma once

// Ei-Ei-Ai M1 core machine model — CANONICAL HEADER (issue 010).
//
// The portable, non-blocking machine: an explicit state machine over a
// fixed-capacity action FIFO. Wire formats (protocol/ebb, protocol/json) map
// commands onto this model; platforms only implement HAL contracts.
//
// Contract backing (see protocol/ebb-commands.md):
//   DEC2  — ES immediate and queue-clearing, five-value report (matrix §3.9)
//   DEC7  — 16-action FIFO, compile-time constant (matrix §2.1, §2.4)
//   DEC14 — commanded pen reflects the most recent STARTED pen action (§3.5)
//   DEC22 — motor power is UNCHANGED by ES (matrix §3.9)
//   DEC23 — EM never zeroes positions; CS is the only zeroing (§3.2, §4.2)
//   matrix §2.2 — boot safety invariants; §2.6 — wire-abstract axes;
//           §2.8 — eieiai execution model; §3.7/§3.8 — QM/QG status mapping.
//
// Timing model: time is injected via service(now_us); it is the only driver
// and never blocks. An action started at T occupies the active slot over
// [T, T + duration_us] and completes in the first service() call whose
// elapsed (now - T, unsigned and wrap-safe) is >= duration_us. Successive
// actions start at their predecessor's completion instant (deterministic,
// independent of host polling cadence); a Sync completes instantly. When the
// queue drains and nothing is active the machine returns to IDLE.
//
// requestPause() freezes the active action's served time as of the last
// service() call; time spent PAUSED never counts toward the deadline, and
// resume() measures the remaining time from the machine clock at the resume
// call — so a paused/resumed move credits its FULL steps (no lost steps).
//
// Portable-core rules (AGENTS.md): <stdint.h> only (no <cstdint>, no Arduino
// headers), no heap, no String, fixed static storage, never blocks.

#include <stdint.h>

namespace eieiai::core {

/// Portable firmware version string reported by protocol layers.
inline constexpr const char* kFirmwareVersion = "eieiai-0.1.0";

enum class MachineState : uint8_t { BOOT, IDLE, RUNNING, PAUSED, ESTOP, FAULT };

enum class ActionType : uint8_t { Move, Pen, Delay, Sync };

struct Action {
  ActionType type;
  int32_t steps[2];      // Move: signed per-axis steps, wire-abstract motor1/motor2
  uint32_t duration_us;  // Move/Delay total duration; Pen: settle after the flip
  uint8_t pen_up;        // Pen action: 1 = up, 0 = down (official EBB polarity)
};

enum class EnqueueResult : uint8_t { Accepted, QueueFull, RejectedState };

struct EstopReport {
  uint8_t interrupted;    // 1 = an action was executing when ES arrived
  int32_t fifo_steps[2];  // per-axis steps summed across cleared queued Moves
  int32_t rem_steps[2];   // per-axis steps REMAINING in the interrupted Move
                          // (an unsigned count per §3.9, always >= 0)
};

// Fixed-capacity ring buffer, no heap, static storage, strict FIFO order.
class ActionQueue {
 public:
#if defined(EIEIAI_TARGET_UNO)
  static constexpr uint8_t kCapacity = 8;
#else
  static constexpr uint8_t kCapacity = 16;  // DEC7
#endif

  /// Returns false when full — never overwrites.
  bool push(const Action& a) {
    if (count_ == kCapacity) return false;
    data_[tail_] = a;
    tail_ = static_cast<uint8_t>((tail_ + 1u) % kCapacity);
    ++count_;
    return true;
  }

  /// Returns false when empty.
  bool pop(Action& out) {
    if (count_ == 0) return false;
    out = data_[head_];
    head_ = static_cast<uint8_t>((head_ + 1u) % kCapacity);
    --count_;
    return true;
  }

  void clear() { head_ = tail_ = count_ = 0; }
  uint8_t size() const { return count_; }
  bool full() const { return count_ == kCapacity; }
  bool empty() const { return count_ == 0; }

 private:
  Action data_[kCapacity]{};
  uint8_t head_ = 0;
  uint8_t tail_ = 0;
  uint8_t count_ = 0;
};

// The machine model. Time is injected; service() is the only driver and
// must never block. Boot: BOOT state, pen up, motors disabled, pos 0.
class Machine {
 public:
  MachineState state() const { return state_; }

  /// BOOT -> IDLE; a no-op in every other state.
  void bootComplete() {
    if (state_ == MachineState::BOOT) state_ = MachineState::IDLE;
  }

  // Accepted in IDLE/RUNNING/PAUSED (PAUSED admission is safe: nothing
  // executes while held; hosts may pre-fill). RejectedState in
  // BOOT/ESTOP/FAULT. QueueFull when the ring is full, never overwrites.
  EnqueueResult enqueue(const Action& a) {
    if (state_ == MachineState::BOOT || state_ == MachineState::ESTOP ||
        state_ == MachineState::FAULT) {
      return EnqueueResult::RejectedState;
    }
    if (queue_.full()) return EnqueueResult::QueueFull;
    queue_.push(a);
    return EnqueueResult::Accepted;
  }

  // Accepted in EVERY state (incl. BOOT/ESTOP/FAULT — idempotent there):
  // abort the active action (proportional position credit for a Move),
  // clear the queue, raise the pen, leave motor power unchanged (DEC22),
  // transition to ESTOP.
  EstopReport emergencyStop() {
    EstopReport report = abortActiveAndClear();
    pen_up_ = true;
    state_ = MachineState::ESTOP;
    return report;
  }

  /// ESTOP -> IDLE; a no-op in every other state.
  void clearEstop() {
    if (state_ == MachineState::ESTOP) state_ = MachineState::IDLE;
  }

  // Safety fault (host-silence timeout wiring lands in issue 034): abort
  // active, clear queue, pen up, motors DISABLED, -> FAULT. Accepted from
  // any state; idempotent in FAULT.
  void enterFault() {
    abortActiveAndClear();
    pen_up_ = true;
    motors_enabled_ = false;
    state_ = MachineState::FAULT;
  }

  /// FAULT -> IDLE; a no-op in every other state.
  void clearFault() {
    if (state_ == MachineState::FAULT) state_ = MachineState::IDLE;
  }

  /// RUNNING -> PAUSED, freezing the active action's clock at the served
  /// time of the last service() call. False when not RUNNING.
  bool requestPause() {
    if (state_ != MachineState::RUNNING || !has_active_) return false;
    state_ = MachineState::PAUSED;
    return true;
  }

  /// PAUSED -> RUNNING; the remaining time is measured from the machine
  /// clock at the resume call. False when not PAUSED.
  bool resume() {
    if (state_ != MachineState::PAUSED) return false;
    active_start_us_ = last_now_us_ - active_served_us_;
    state_ = MachineState::RUNNING;
    return true;
  }

  /// Non-blocking driver. Pops the next action when idle and the queue is
  /// non-empty (IDLE -> RUNNING), completes everything due, and starts the
  /// successor at the predecessor's completion instant. A Pen action flips
  /// the commanded pen state at START; a Sync completes instantly. A Move
  /// credits its full steps to position at completion. When the queue
  /// drains and nothing is active: RUNNING -> IDLE.
  void service(uint32_t now_us) {
    last_now_us_ = now_us;
    if (state_ != MachineState::IDLE && state_ != MachineState::RUNNING) return;

    for (;;) {
      if (!has_active_) {
        if (!startNext(now_us)) {
          state_ = MachineState::IDLE;
          return;
        }
      }
      const uint32_t elapsed = now_us - active_start_us_;  // wrap-safe
      if (elapsed < active_duration_us_) {
        active_served_us_ = elapsed;
        state_ = MachineState::RUNNING;
        return;
      }
      const uint32_t completion_us = active_start_us_ + active_duration_us_;
      finishActive();
      if (!startNext(completion_us)) {
        state_ = MachineState::IDLE;
        return;
      }
    }
  }

  /// Config changes (config.set/config.reset) are allowed only in IDLE —
  /// never mid-motion.
  bool canApplyConfig() const { return state_ == MachineState::IDLE; }

  // Status primitives; the protocol layer (issue 009) maps these onto
  // QM/QG/QS/QP wire bytes.
  bool busy() const { return has_active_; }
  bool axisMoving(uint8_t axis) const {
    return has_active_ && active_.type == ActionType::Move && axis < 2 &&
           active_.steps[axis] != 0;
  }
  uint8_t queueDepth() const { return queue_.size(); }
  bool queueFull() const { return queue_.full(); }
  bool penUp() const { return pen_up_; }
  bool motorsEnabled() const { return motors_enabled_; }
  void setMotorsEnabled(bool on) { motors_enabled_ = on; }  // never zeroes positions (DEC23)
  int32_t positionSteps(uint8_t axis) const {
    return axis < 2 ? positions_[axis] : 0;
  }
  void clearPosition() { positions_[0] = positions_[1] = 0; }
  uint8_t syncCount() const { return sync_count_; }
  const Action& activeAction() const { return active_; }
  uint32_t activeSeq() const { return active_seq_; }

 private:
  bool startNext(uint32_t start_us) {
    Action next;
    if (!queue_.pop(next)) return false;
    active_ = next;
    has_active_ = true;
    ++active_seq_;
    active_start_us_ = start_us;
    active_served_us_ = 0;
    active_duration_us_ = (next.type == ActionType::Sync) ? 0u : next.duration_us;
    if (next.type == ActionType::Pen) pen_up_ = next.pen_up != 0;
    if (next.type == ActionType::Sync) ++sync_count_;
    state_ = MachineState::RUNNING;
    return true;
  }

  void finishActive() {
    if (active_.type == ActionType::Move) applySteps(active_.steps[0], active_.steps[1]);
    has_active_ = false;
  }

  // Abort + clear with the DEC2 report semantics. The interrupted Move is
  // credited proportionally to its served time; queued Moves are summed
  // per axis and discarded.
  EstopReport abortActiveAndClear() {
    EstopReport report{};
    if (has_active_) {
      report.interrupted = 1;
      if (active_.type == ActionType::Move) {
        const int32_t credited0 =
            creditSteps(active_.steps[0], active_served_us_, active_duration_us_);
        const int32_t credited1 =
            creditSteps(active_.steps[1], active_served_us_, active_duration_us_);
        applySteps(credited0, credited1);
        // §3.9 reports REMAINING STEPS (a count), not signed displacement:
        // the worked scenario stops a -60000 axis after 10000 steps and
        // reports 50000, not -50000.
        report.rem_steps[0] = remainingMagnitude(active_.steps[0], credited0);
        report.rem_steps[1] = remainingMagnitude(active_.steps[1], credited1);
      }
      has_active_ = false;
    }
    Action queued;
    while (queue_.pop(queued)) {
      if (queued.type == ActionType::Move) {
        report.fifo_steps[0] += queued.steps[0];
        report.fifo_steps[1] += queued.steps[1];
      }
    }
    return report;
  }

  // Per axis: (steps * served_us) / duration_us, truncating toward zero.
  // The int64 intermediate keeps the 24-bit step bound x 65 s legal window
  // from overflowing int32 (the DEC2 worked scenario is exactly this case).
  static int32_t creditSteps(int32_t steps, uint32_t served_us, uint32_t duration_us) {
    if (duration_us == 0) return 0;
    const int64_t numerator =
        static_cast<int64_t>(steps) * static_cast<int64_t>(served_us);
    return static_cast<int32_t>(numerator / static_cast<int64_t>(duration_us));
  }

  // §3.9 rem field: |steps| - |credited| expressed as a non-negative count.
  static int32_t remainingMagnitude(int32_t steps, int32_t credited) {
    const int64_t remaining =
        static_cast<int64_t>(steps) - static_cast<int64_t>(credited);
    const int64_t magnitude = remaining < 0 ? -remaining : remaining;
    return magnitude > INT32_MAX ? INT32_MAX : static_cast<int32_t>(magnitude);
  }

  void applySteps(int32_t d0, int32_t d1) {
    positions_[0] = static_cast<int32_t>(static_cast<int64_t>(positions_[0]) + d0);
    positions_[1] = static_cast<int32_t>(static_cast<int64_t>(positions_[1]) + d1);
  }

  MachineState state_ = MachineState::BOOT;
  ActionQueue queue_{};
  Action active_{};
  bool has_active_ = false;
  uint32_t active_seq_ = 0;
  uint32_t active_start_us_ = 0;
  uint32_t active_served_us_ = 0;  // served time of the active action (freezes on pause)
  uint32_t active_duration_us_ = 0;
  int32_t positions_[2] = {0, 0};
  bool pen_up_ = true;
  bool motors_enabled_ = false;
  uint8_t sync_count_ = 0;
  uint32_t last_now_us_ = 0;  // last injected clock; resume() measures from it
};

}  // namespace eieiai::core
