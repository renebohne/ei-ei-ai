#pragma once

// Clean-room AVR HAL for Uno R3 + CNC Shield v3 (`EIEIAI_TARGET_UNO`) and
// Makeblock MegaPi ATmega2560 (`EIEIAI_TARGET_MEGAPI`) — issues 031–034.
//
// Host-testable pure conversion helpers live at the top; AVR register/ISR
// drivers are guarded by `#if defined(__AVR__)`.

#include <stdint.h>
#include "core/config.hpp"

namespace eieiai::platform::avr {

struct MicrostepPinsState {
  bool ms1;
  bool ms2;
  bool ms3;
};

/// A4988 microstepping pin truth table (used on MegaPi & standard StepSticks).
inline MicrostepPinsState a4988MicrostepPins(uint8_t microstepping) {
  switch (microstepping) {
    case 1:  return {false, false, false};
    case 2:  return {true, false, false};
    case 4:  return {false, true, false};
    case 8:  return {true, true, false};
    case 16:
    default: return {true, true, true};
  }
}

/// Maps EBB servo position (typically ~6000..26000) to RC servo pulse width in µs (600..2400).
inline uint16_t ebbServoToPulseUs(uint16_t ebb_pos) {
  if (ebb_pos <= 6000u) return 600u;
  if (ebb_pos >= 26000u) return 2400u;
  // Linear map: 6000 -> 600 us, 26000 -> 2400 us (span = 1800 us over 20000 units)
  const uint32_t delta = static_cast<uint32_t>(ebb_pos - 6000u);
  return static_cast<uint16_t>(600u + (delta * 1800u) / 20000u);
}

}  // namespace eieiai::platform::avr

#if defined(__AVR__)

#include <Arduino.h>
#include <avr/eeprom.h>
#include <avr/interrupt.h>
#include <avr/wdt.h>
#include "core/motion.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace eieiai::platform::avr {

struct FastPin {
  volatile uint8_t* out_reg = nullptr;
  uint8_t mask = 0;
  uint8_t pin = 0xFF;

  void bind(uint8_t arduino_pin, bool output_mode = true, bool initial_high = false) {
    pin = arduino_pin;
    if (arduino_pin == 0xFF) {
      out_reg = nullptr;
      mask = 0;
      return;
    }
    if (output_mode) {
      pinMode(arduino_pin, OUTPUT);
      digitalWrite(arduino_pin, initial_high ? HIGH : LOW);
    }
    const uint8_t port = digitalPinToPort(arduino_pin);
    out_reg = portOutputRegister(port);
    mask = digitalPinToBitMask(arduino_pin);
  }

  inline void setHigh() const {
    if (out_reg) *out_reg |= mask;
  }
  inline void setLow() const {
    if (out_reg) *out_reg &= static_cast<uint8_t>(~mask);
  }
  inline void write(bool high) const {
    if (high) setHigh();
    else setLow();
  }
};

class AvrEepromStorage final : public ::eieiai::core::ConfigStorage {
 public:
  bool read(uint8_t* dst, uint16_t len) override {
    eeprom_read_block(dst, reinterpret_cast<const void*>(0), len);
    return true;
  }
  bool write(const uint8_t* src, uint16_t len) override {
    eeprom_update_block(src, reinterpret_cast<void*>(0), len);
    return true;
  }
  bool erase() override {
    for (uint16_t i = 0; i < sizeof(::eieiai::core::PersistedConfigRecord); ++i) {
      eeprom_update_byte(reinterpret_cast<uint8_t*>(i), 0xFF);
    }
    return true;
  }
};

// ── Global ISR state (single machine instance on AVR) ──────────────────────
namespace isr_state {

struct State {
  FastPin step_pin[2]{};
  FastPin dir_pin[2]{};
  FastPin en_pin[2]{};
  FastPin servo_pin{};

  bool invert_dir[2] = {false, false};
#if defined(EIEIAI_TARGET_UNO)
  // Lightweight 32-bit Bresenham + trapezoidal ramp for ATmega328P 32KB Flash budget.
  uint32_t steps_abs[2] = {0, 0};
  uint32_t err[2] = {0, 0};
  uint32_t total_steps = 0;
  uint32_t step_idx = 0;
  uint32_t accel_steps = 0;
  uint32_t decel_start = 0;
  uint32_t dt_cruise_us = 500;
  uint32_t dt_start_us = 1500;
  uint8_t dir_mask = 0;
#else
  ::eieiai::core::StepGenerator step_gen{};
#endif
  volatile bool move_active = false;
  volatile uint32_t remaining_idle_us = 0;
  volatile uint16_t servo_pulse_ticks = 375;   // 1500 us / 4 us = 375 ticks
  volatile uint16_t servo_target_ticks = 375;  // target ticks for ramped servo moves
  volatile uint8_t servo_step_ticks = 0;       // 0 = instant, >0 = max ticks per 20 ms frame
  volatile uint8_t servo_phase = 0;            // 0 = high pulse, 1..N = low period
};

inline State& s() {
  static State instance{};
  return instance;
}

inline void stopStepping() {
  TIMSK1 &= static_cast<uint8_t>(~(1u << OCIE1A));
#if !defined(EIEIAI_TARGET_UNO)
  s().step_gen.abort();
#endif
  s().move_active = false;
  s().remaining_idle_us = 0;
  s().step_pin[0].setLow();
  s().step_pin[1].setLow();
}

#if defined(EIEIAI_TARGET_UNO)
inline void startSteppingUno(int32_t s0, int32_t s1, uint32_t duration_us,
                             uint32_t max_sps, uint32_t max_accel) {
  const uint32_t a0 = s0 < 0 ? static_cast<uint32_t>(-s0) : static_cast<uint32_t>(s0);
  const uint32_t a1 = s1 < 0 ? static_cast<uint32_t>(-s1) : static_cast<uint32_t>(s1);
  const uint32_t dom = a0 >= a1 ? a0 : a1;
  if (dom == 0) return;

  uint32_t dt_cruise = duration_us / dom;
  const uint32_t min_dt = max_sps > 0 ? (1000000ul / max_sps) : 500ul;
  if (dt_cruise < min_dt) dt_cruise = min_dt;
  if (dt_cruise < 50ul) dt_cruise = 50ul;

  uint32_t ramp = (max_sps > 0 && max_accel > 0) ? ((max_sps * max_sps) / (2ul * max_accel)) : 0;
  if (ramp > dom / 2ul) ramp = dom / 2ul;

  cli();
  auto& st = s();
  st.steps_abs[0] = a0;
  st.steps_abs[1] = a1;
  st.err[0] = 0;
  st.err[1] = 0;
  st.total_steps = dom;
  st.step_idx = 0;
  st.accel_steps = ramp;
  st.decel_start = dom - ramp;
  st.dt_cruise_us = dt_cruise;
  st.dt_start_us = dt_cruise * 3ul;
  st.dir_mask = static_cast<uint8_t>((s0 > 0 ? 1u : 0u) | (s1 > 0 ? 2u : 0u));
  st.move_active = true;
  st.remaining_idle_us = 0;
  TCCR1A = 0;
  TCCR1B = (1u << WGM12) | (1u << CS11);
  TCNT1 = 0;
  OCR1A = 20;
  TIFR1 |= (1u << OCF1A);
  TIMSK1 |= (1u << OCIE1A);
  sei();
}
#else
inline void startStepping(const ::eieiai::core::MoveSegment& move,
                          const ::eieiai::core::SegmentPlan& plan) {
  cli();
  s().step_gen.start(move, plan);
  if (s().step_gen.done()) {
    s().move_active = false;
    sei();
    return;
  }
  s().move_active = true;
  s().remaining_idle_us = 0;
  // Arm Timer1 CTC (prescaler 8 -> 2 MHz = 0.5 us/tick) to fire immediately.
  TCCR1A = 0;
  TCCR1B = (1u << WGM12) | (1u << CS11);
  TCNT1 = 0;
  OCR1A = 20;  // 10 us initial fire
  TIFR1 |= (1u << OCF1A);
  TIMSK1 |= (1u << OCIE1A);
  sei();
}
#endif

inline void startServoTimer2() {
  cli();
  // Timer2 CTC mode, prescaler 64 -> 4 us/tick at 16 MHz (max 1020 us per compare)
  TCCR2A = (1u << WGM21);
  TCCR2B = (1u << CS22);
  TCNT2 = 0;
  OCR2A = 250;  // 1000 us base tick
  TIFR2 |= (1u << OCF2A);
  TIMSK2 |= (1u << OCIE2A);
  sei();
}

}  // namespace isr_state

inline void applyHardwareConfig(const ::eieiai::core::MachineConfig& cfg, bool motors_enabled) {
  cli();
  auto& st = isr_state::s();
  for (uint8_t i = 0; i < 2; ++i) {
    const auto& m = cfg.motor[i];
    st.invert_dir[i] = m.invert_dir;
    st.step_pin[i].bind(m.step_pin, true, false);
    st.dir_pin[i].bind(m.dir_pin, true, false);
    st.en_pin[i].bind(m.enable_pin, true, !motors_enabled);
    if (m.reset_pin != 0xFF) {
      pinMode(m.reset_pin, OUTPUT);
      digitalWrite(m.reset_pin, HIGH);
    }
    if (m.sleep_pin != 0xFF) {
      pinMode(m.sleep_pin, OUTPUT);
      digitalWrite(m.sleep_pin, HIGH);
    }
    if (m.ms1_pin != 0xFF && m.ms2_pin != 0xFF && m.ms3_pin != 0xFF) {
      const MicrostepPinsState ms = a4988MicrostepPins(m.microstepping);
      pinMode(m.ms1_pin, OUTPUT);
      pinMode(m.ms2_pin, OUTPUT);
      pinMode(m.ms3_pin, OUTPUT);
      digitalWrite(m.ms1_pin, ms.ms1 ? HIGH : LOW);
      digitalWrite(m.ms2_pin, ms.ms2 ? HIGH : LOW);
      digitalWrite(m.ms3_pin, ms.ms3 ? HIGH : LOW);
    }
  }
  st.servo_pin.bind(cfg.servo.pin, true, false);
  sei();
}

inline void setServoEbbPos(uint16_t ebb_pos, uint16_t rate = 0) {
  const uint16_t us = ebbServoToPulseUs(ebb_pos);
  const uint16_t raw_ticks = static_cast<uint16_t>(us / 4u);
  const uint16_t clamped = raw_ticks < 150u ? 150u : (raw_ticks > 600u ? 600u : raw_ticks);
  uint8_t step_ticks = 0;
  if (rate > 0u) {
    const uint32_t scaled = (static_cast<uint32_t>(rate) * 3u + 50u) / 100u;
    step_ticks = scaled < 1u ? 1u : (scaled > 250u ? 250u : static_cast<uint8_t>(scaled));
  }
  cli();
  isr_state::s().servo_target_ticks = clamped;
  isr_state::s().servo_step_ticks = step_ticks;
  if (step_ticks == 0u) {
    isr_state::s().servo_pulse_ticks = clamped;
  }
  sei();
}

inline void setMotorsHardware(bool enabled) {
  auto& st = isr_state::s();
  st.en_pin[0].write(!enabled);
  st.en_pin[1].write(!enabled);
}

}  // namespace eieiai::platform::avr

// ── AVR Interrupt Service Routines ─────────────────────────────────────────
ISR(TIMER1_COMPA_vect) {
  auto& st = eieiai::platform::avr::isr_state::s();
  if (!st.move_active) {
    TIMSK1 &= static_cast<uint8_t>(~(1u << OCIE1A));
    return;
  }
  if (st.remaining_idle_us > 0) {
    const uint32_t chunk = st.remaining_idle_us > 30000u ? 30000u : st.remaining_idle_us;
    st.remaining_idle_us -= chunk;
    OCR1A = static_cast<uint16_t>(chunk * 2u);
    return;
  }
#if defined(EIEIAI_TARGET_UNO)
  if (st.step_idx >= st.total_steps) {
    st.move_active = false;
    TIMSK1 &= static_cast<uint8_t>(~(1u << OCIE1A));
    return;
  }
  uint8_t smask = 0;
  for (uint8_t a = 0; a < 2; ++a) {
    if (st.steps_abs[a] == 0) continue;
    st.err[a] += st.steps_abs[a];
    if (st.err[a] >= st.total_steps) {
      st.err[a] -= st.total_steps;
      smask |= static_cast<uint8_t>(1u << a);
      const bool pos = (st.dir_mask & static_cast<uint8_t>(1u << a)) != 0;
      st.dir_pin[a].write(st.invert_dir[a] ? !pos : pos);
    }
  }
  __builtin_avr_delay_cycles(16);
  for (uint8_t a = 0; a < 2; ++a) {
    if (smask & static_cast<uint8_t>(1u << a)) st.step_pin[a].setHigh();
  }
  __builtin_avr_delay_cycles(32);
  st.step_pin[0].setLow();
  st.step_pin[1].setLow();

  const uint32_t idx = st.step_idx++;
  if (st.step_idx >= st.total_steps) {
    st.move_active = false;
    TIMSK1 &= static_cast<uint8_t>(~(1u << OCIE1A));
    return;
  }
  uint32_t next_us = st.dt_cruise_us;
  if (st.accel_steps > 0) {
    if (idx < st.accel_steps) {
      const uint32_t rem = st.accel_steps - idx;
      next_us = st.dt_cruise_us + ((st.dt_start_us - st.dt_cruise_us) * rem) / st.accel_steps;
    } else if (idx >= st.decel_start) {
      const uint32_t into = idx - st.decel_start + 1u;
      next_us = st.dt_cruise_us + ((st.dt_start_us - st.dt_cruise_us) * into) / st.accel_steps;
    }
  }
#else
  // Clear OCIE1A and re-enable global interrupts during heavy step math so
  // Timer2 (50 Hz servo PWM) and UART RX can preempt without servo jitter.
  // OCIE1A == 0 guarantees TIMER1_COMPA_vect cannot re-enter itself.
  TIMSK1 &= static_cast<uint8_t>(~(1u << OCIE1A));
  sei();

  ::eieiai::core::StepEvent ev{};
  if (!st.step_gen.next(ev)) {
    cli();
    st.move_active = false;
    return;
  }
  // Set DIR before STEP pulse
  for (uint8_t a = 0; a < 2; ++a) {
    if (ev.step_mask & static_cast<uint8_t>(1u << a)) {
      const bool pos = (ev.dir_mask & static_cast<uint8_t>(1u << a)) != 0;
      st.dir_pin[a].write(st.invert_dir[a] ? !pos : pos);
    }
  }
  __builtin_avr_delay_cycles(16);  // ~1 us dir setup
  cli();
  for (uint8_t a = 0; a < 2; ++a) {
    if (ev.step_mask & static_cast<uint8_t>(1u << a)) st.step_pin[a].setHigh();
  }
  __builtin_avr_delay_cycles(32);  // ~2 us step pulse
  st.step_pin[0].setLow();
  st.step_pin[1].setLow();

  if (st.step_gen.done()) {
    st.move_active = false;
    return;
  }
  uint32_t next_us = ev.dt_us < 20u ? 20u : ev.dt_us;
#endif
  if (next_us > 30000u) {
    st.remaining_idle_us = next_us - 30000u;
    next_us = 30000u;
  }
  uint16_t target_ticks = static_cast<uint16_t>(next_us * 2u);
  const uint16_t elapsed = TCNT1;
  if (target_ticks <= elapsed + 16u) {
    target_ticks = static_cast<uint16_t>(elapsed + 16u);
  }
  OCR1A = target_ticks;
  TIFR1 |= (1u << OCF1A);
  TIMSK1 |= (1u << OCIE1A);
}

// Timer2 50 Hz software-PWM servo driver (20 ms frame = 20 x 1 ms slots, 4 us/tick)
ISR(TIMER2_COMPA_vect) {
  auto& st = eieiai::platform::avr::isr_state::s();
  static uint8_t frame_ms = 0;
  static uint16_t rem_ticks = 0;

  if (st.servo_phase == 0) {
    // Start of 20 ms frame: ramp pulse toward target if rate > 0, then drive HIGH
    if (st.servo_step_ticks == 0u) {
      st.servo_pulse_ticks = st.servo_target_ticks;
    } else if (st.servo_pulse_ticks < st.servo_target_ticks) {
      const uint16_t diff = st.servo_target_ticks - st.servo_pulse_ticks;
      st.servo_pulse_ticks += (diff > st.servo_step_ticks) ? st.servo_step_ticks : diff;
    } else if (st.servo_pulse_ticks > st.servo_target_ticks) {
      const uint16_t diff = st.servo_pulse_ticks - st.servo_target_ticks;
      st.servo_pulse_ticks -= (diff > st.servo_step_ticks) ? st.servo_step_ticks : diff;
    }
    st.servo_pin.setHigh();
    frame_ms = 0;
    const uint16_t pt = st.servo_pulse_ticks;
    if (pt <= 250u) {
      OCR2A = static_cast<uint8_t>(pt);
      rem_ticks = 0;
      st.servo_phase = 1;
    } else {
      OCR2A = 250;
      rem_ticks = pt - 250u;
      st.servo_phase = 2;
    }
    return;
  }
  if (st.servo_phase == 2) {
    if (rem_ticks > 250u) {
      OCR2A = 250;
      rem_ticks -= 250u;
    } else {
      OCR2A = static_cast<uint8_t>(rem_ticks < 10u ? 10u : rem_ticks);
      rem_ticks = 0;
      st.servo_phase = 1;
    }
    return;
  }
  if (st.servo_phase == 1) {
    st.servo_pin.setLow();
    OCR2A = 250;  // 1 ms low ticks until 20 ms frame completes
    st.servo_phase = 3;
    return;
  }
  ++frame_ms;
  if (frame_ms >= 18u) {
    st.servo_phase = 0;
  }
}

#endif  // __AVR__
