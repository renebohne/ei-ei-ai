#pragma once

// ESP32 / ESP32-S3 platform HAL (issue 039):
//   - NVS persistent storage (`Preferences`)
//   - Hardware timer (`hw_timer_t`) consuming `core::StepGenerator` events
//   - LEDC 50 Hz hardware PWM servo with smooth `SC,11`/`SC,12` ramping

#if defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include <Preferences.h>
#include <esp_idf_version.h>
#if defined(CONFIG_IDF_TARGET_ESP32)
#include <soc/gpio_struct.h>
#endif
#include "core/config.hpp"
#include "core/motion.hpp"

namespace eieiai::platform::esp32 {

class Esp32NvsStorage final : public ::eieiai::core::ConfigStorage {
 public:
  bool read(uint8_t* dst, uint16_t len) override {
    Preferences prefs;
    if (!prefs.begin("eieiai", true)) return false;
    const size_t stored_len = prefs.getBytesLength("cfg");
    bool ok = false;
    if (stored_len == len) {
      ok = prefs.getBytes("cfg", dst, len) == len;
    }
    prefs.end();
    return ok;
  }

  bool write(const uint8_t* src, uint16_t len) override {
    Preferences prefs;
    if (!prefs.begin("eieiai", false)) return false;
    const size_t written = prefs.putBytes("cfg", src, len);
    prefs.end();
    return written == len;
  }

  bool erase() override {
    Preferences prefs;
    if (!prefs.begin("eieiai", false)) return false;
    const bool ok = prefs.remove("cfg");
    prefs.end();
    return ok;
  }
};

inline uint16_t ebbServoToPulseUs(uint16_t ebb_pos) {
  const uint32_t us = (static_cast<uint32_t>(ebb_pos) * 10u) / 120u;
  return us < 600u ? 600u : (us > 2400u ? 2400u : static_cast<uint16_t>(us));
}

struct Esp32IsrState {
  uint8_t step_pin[2] = {0xFF, 0xFF};
  uint8_t dir_pin[2] = {0xFF, 0xFF};
  uint8_t en_pin[2] = {0xFF, 0xFF};
  bool invert_dir[2] = {false, false};

  uint8_t servo_pin = 0xFF;
  uint16_t servo_pulse_us = 1500;
  uint16_t servo_target_us = 1500;
  uint16_t servo_step_us = 0;  // 0 = instant, >0 = max us per 20 ms frame
  uint32_t last_servo_ramp_ms = 0;

  uint8_t i2so_bck_pin = 0xFF;
  uint8_t i2so_ws_pin = 0xFF;
  uint8_t i2so_data_pin = 0xFF;
  uint8_t i2so_bits = 0;
  uint32_t i2so_shadow = 0;

  ::eieiai::core::StepGenerator gen{};
  volatile bool active = false;
  hw_timer_t* timer = nullptr;
  portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
};

inline Esp32IsrState& state() {
  static Esp32IsrState s;
  return s;
}

inline void fastGpioWrite(uint8_t pin, bool high) {
#if defined(CONFIG_IDF_TARGET_ESP32)
  if (pin < 32u) {
    const uint32_t mask = 1u << pin;
    if (high) GPIO.out_w1ts = mask;
    else GPIO.out_w1tc = mask;
    return;
  }
#endif
  digitalWrite(pin, high ? HIGH : LOW);
}

inline void flushI2so() {
  auto& st = state();
  if (st.i2so_bits == 0 || st.i2so_bck_pin == 0xFF) return;
  const uint32_t word = st.i2so_shadow;
  for (int8_t bit = static_cast<int8_t>(st.i2so_bits) - 1; bit >= 0; --bit) {
    fastGpioWrite(st.i2so_data_pin, ((word >> bit) & 1u) != 0u);
    fastGpioWrite(st.i2so_bck_pin, true);
    fastGpioWrite(st.i2so_bck_pin, false);
  }
  fastGpioWrite(st.i2so_ws_pin, true);
  fastGpioWrite(st.i2so_ws_pin, false);
}

inline void initI2so(uint8_t bck, uint8_t ws, uint8_t data, uint8_t bits) {
  auto& st = state();
  st.i2so_bck_pin = bck;
  st.i2so_ws_pin = ws;
  st.i2so_data_pin = data;
  st.i2so_bits = bits;
  st.i2so_shadow = 0;
  pinMode(bck, OUTPUT);
  pinMode(ws, OUTPUT);
  pinMode(data, OUTPUT);
  digitalWrite(bck, LOW);
  digitalWrite(ws, LOW);
  digitalWrite(data, LOW);
  flushI2so();
}

inline void setPinState(uint8_t pin, bool high) {
  if (pin == 0xFF) return;
  if (::eieiai::core::isI2soPin(pin)) {
    const uint32_t mask = 1u << ::eieiai::core::i2soIndex(pin);
    auto& st = state();
    if (high) st.i2so_shadow |= mask;
    else st.i2so_shadow &= ~mask;
    return;
  }
  digitalWrite(pin, high ? HIGH : LOW);
}

inline void writeServoPulseUs(uint16_t pulse_us) {
  auto& st = state();
  if (st.servo_pin == 0xFF) return;
  // 50 Hz = 20,000 us period, 16-bit duty (0..65535)
  const uint32_t duty = (static_cast<uint32_t>(pulse_us) * 65535u) / 20000u;
#if ESP_IDF_VERSION_MAJOR >= 5
  ledcWrite(st.servo_pin, duty);
#else
  ledcWrite(0, duty);
#endif
}

inline void armStepTimerUs(uint32_t dt_us) {
  auto& st = state();
  if (!st.timer) return;
  const uint64_t delay = dt_us < 10u ? 10u : dt_us;
#if ESP_IDF_VERSION_MAJOR >= 5
  timerWrite(st.timer, 0);
  timerAlarm(st.timer, delay, false, 0);
#else
  timerAlarmWrite(st.timer, delay, false);
  timerAlarmEnable(st.timer);
#endif
}

inline void onStepTimer() {
  auto& st = state();
  if (!st.active) return;

  ::eieiai::core::StepEvent ev{};
  if (!st.gen.next(ev)) {
    st.active = false;
    return;
  }

  for (uint8_t axis = 0; axis < 2; ++axis) {
    if (ev.step_mask & (1u << axis)) {
      const bool pos_dir = (ev.dir_mask & (1u << axis)) != 0;
      const bool hw_dir = st.invert_dir[axis] ? !pos_dir : pos_dir;
      setPinState(st.dir_pin[axis], hw_dir);
    }
  }
  flushI2so();
  for (uint8_t axis = 0; axis < 2; ++axis) {
    if (ev.step_mask & (1u << axis)) {
      setPinState(st.step_pin[axis], true);
    }
  }
  flushI2so();
  delayMicroseconds(2);
  for (uint8_t axis = 0; axis < 2; ++axis) {
    if (ev.step_mask & (1u << axis)) {
      setPinState(st.step_pin[axis], false);
    }
  }
  flushI2so();

  armStepTimerUs(ev.dt_us);
}

inline void initTimerOnce() {
  auto& st = state();
  if (st.timer) return;
#if ESP_IDF_VERSION_MAJOR >= 5
  st.timer = timerBegin(1000000);  // 1 MHz (1 us/tick)
  timerAttachInterrupt(st.timer, &onStepTimer);
#else
  st.timer = timerBegin(0, 80, true);  // 80 MHz / 80 = 1 MHz
  timerAttachInterrupt(st.timer, &onStepTimer, true);
#endif
}

inline void stopStepping() {
  auto& st = state();
  portENTER_CRITICAL(&st.mux);
  st.active = false;
  portEXIT_CRITICAL(&st.mux);
}

inline void startStepping(const ::eieiai::core::MoveSegment& seg,
                          const ::eieiai::core::SegmentPlan& plan) {
  initTimerOnce();
  auto& st = state();
  portENTER_CRITICAL(&st.mux);
  st.active = false;
  st.gen.start(seg, plan);
  if (plan.actual_duration_us > 0 && (seg.steps[0] != 0 || seg.steps[1] != 0)) {
    st.active = true;
    armStepTimerUs(20);
  }
  portEXIT_CRITICAL(&st.mux);
}

inline void applyHardwareConfig(const ::eieiai::core::MachineConfig& cfg, bool motors_enabled) {
  stopStepping();
  auto& st = state();
  for (uint8_t i = 0; i < 2; ++i) {
    const auto& m = cfg.motor[i];
    st.step_pin[i] = m.step_pin;
    st.dir_pin[i] = m.dir_pin;
    st.en_pin[i] = m.enable_pin;
    st.invert_dir[i] = m.invert_dir;
    if (m.step_pin != 0xFF && !::eieiai::core::isI2soPin(m.step_pin)) {
      pinMode(m.step_pin, OUTPUT);
    }
    if (m.dir_pin != 0xFF && !::eieiai::core::isI2soPin(m.dir_pin)) {
      pinMode(m.dir_pin, OUTPUT);
    }
    if (m.enable_pin != 0xFF && !::eieiai::core::isI2soPin(m.enable_pin)) {
      pinMode(m.enable_pin, OUTPUT);
    }
    setPinState(m.step_pin, false);
    setPinState(m.dir_pin, false);
    setPinState(m.enable_pin, !motors_enabled);
  }
  flushI2so();
  if (cfg.servo.pin != 0xFF && cfg.servo.pin != st.servo_pin) {
    st.servo_pin = cfg.servo.pin;
#if ESP_IDF_VERSION_MAJOR >= 5
    ledcAttach(st.servo_pin, 50, 16);
#else
    ledcSetup(0, 50, 16);
    ledcAttachPin(st.servo_pin, 0);
#endif
    writeServoPulseUs(st.servo_pulse_us);
  }
}

inline void setMotorsHardware(bool enabled) {
  auto& st = state();
  for (uint8_t i = 0; i < 2; ++i) {
    setPinState(st.en_pin[i], !enabled);
  }
  flushI2so();
}

inline void setServoEbbPos(uint16_t ebb_pos, uint16_t rate = 0) {
  auto& st = state();
  const uint16_t us = ebbServoToPulseUs(ebb_pos);
  st.servo_target_us = us;
  if (rate == 0u) {
    st.servo_step_us = 0;
    st.servo_pulse_us = us;
    writeServoPulseUs(us);
  } else {
    const uint32_t scaled = (static_cast<uint32_t>(rate) * 12u + 50u) / 100u;
    st.servo_step_us = scaled < 4u ? 4u : (scaled > 1000u ? 1000u : static_cast<uint16_t>(scaled));
  }
}

inline void serviceServoRamp(uint32_t now_ms) {
  auto& st = state();
  if (st.servo_step_us == 0 || st.servo_pulse_us == st.servo_target_us) return;
  if (now_ms - st.last_servo_ramp_ms < 20u) return;
  st.last_servo_ramp_ms = now_ms;
  if (st.servo_pulse_us < st.servo_target_us) {
    const uint16_t diff = st.servo_target_us - st.servo_pulse_us;
    st.servo_pulse_us += (diff > st.servo_step_us) ? st.servo_step_us : diff;
  } else {
    const uint16_t diff = st.servo_pulse_us - st.servo_target_us;
    st.servo_pulse_us -= (diff > st.servo_step_us) ? st.servo_step_us : diff;
  }
  writeServoPulseUs(st.servo_pulse_us);
}

}  // namespace eieiai::platform::esp32

#endif  // ARDUINO_ARCH_ESP32
