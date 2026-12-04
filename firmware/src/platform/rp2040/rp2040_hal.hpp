#pragma once

// RP2040 / BIGTREETECH SKR Pico v1.0 platform HAL:
//   - Flash-backed EEPROM storage (`EEPROM.h` in Arduino-Pico)
//   - Hardware alarm timer (`add_alarm_in_us`) consuming `core::StepGenerator` events
//   - Hardware PWM 50 Hz servo (`analogWriteFreq(50)` + `analogWriteRange(20000)`) with SC,11/12 ramping
//   - TMC2209 single-wire UART setup on `Serial2` (TX=GPIO8, RX=GPIO9, X=addr 0, Y=addr 2)

#if defined(ARDUINO_ARCH_RP2040)

#include <Arduino.h>
#include <EEPROM.h>
#include <pico/time.h>
#include "core/config.hpp"
#include "core/motion.hpp"

namespace eieiai::platform::rp2040 {

class Rp2040EepromStorage final : public ::eieiai::core::ConfigStorage {
 public:
  void beginOnce() {
    if (!begun_) {
      EEPROM.begin(256);
      begun_ = true;
    }
  }

  bool read(uint8_t* dst, uint16_t len) override {
    beginOnce();
    for (uint16_t i = 0; i < len; ++i) {
      dst[i] = EEPROM.read(static_cast<int>(i));
    }
    return true;
  }

  bool write(const uint8_t* src, uint16_t len) override {
    beginOnce();
    for (uint16_t i = 0; i < len; ++i) {
      EEPROM.write(static_cast<int>(i), src[i]);
    }
    return EEPROM.commit();
  }

  bool erase() override {
    beginOnce();
    for (uint16_t i = 0; i < sizeof(::eieiai::core::PersistedConfigRecord); ++i) {
      EEPROM.write(static_cast<int>(i), 0xFF);
    }
    return EEPROM.commit();
  }

 private:
  bool begun_ = false;
};

namespace tmc2209 {

inline uint8_t crc8(const uint8_t* data, uint8_t len) {
  uint8_t crc = 0;
  for (uint8_t i = 0; i < len; ++i) {
    uint8_t cur = data[i];
    for (uint8_t j = 0; j < 8; ++j) {
      if ((crc >> 7) ^ (cur & 0x01u)) {
        crc = static_cast<uint8_t>((crc << 1) ^ 0x07u);
      } else {
        crc = static_cast<uint8_t>(crc << 1);
      }
      cur >>= 1;
    }
  }
  return crc;
}

inline void writeReg(uint8_t addr, uint8_t reg, uint32_t val) {
  uint8_t pkt[8] = {
      0x05,
      addr,
      static_cast<uint8_t>(reg | 0x80u),
      static_cast<uint8_t>((val >> 24) & 0xFFu),
      static_cast<uint8_t>((val >> 16) & 0xFFu),
      static_cast<uint8_t>((val >> 8) & 0xFFu),
      static_cast<uint8_t>(val & 0xFFu),
      0x00,
  };
  pkt[7] = crc8(pkt, 7);
  Serial2.write(pkt, sizeof(pkt));
  Serial2.flush();
}

inline uint8_t mresFromMicrostepping(uint8_t ms) {
  switch (ms) {
    case 1: return 8;
    case 2: return 7;
    case 4: return 6;
    case 8: return 5;
    case 16: return 4;
    case 32: return 3;
    default: return 4;  // 1/16
  }
}

inline void configureDriver(uint8_t uart_addr, uint8_t microstepping) {
  // GCONF: pdn_disable (bit 6) | mstep_reg_select (bit 7) | multistep_filt (bit 8)
  writeReg(uart_addr, 0x00, (1u << 6) | (1u << 7) | (1u << 8));
  // IHOLD_IRUN: IHOLD=6, IRUN=16 (~50% RMS), IHOLDDELAY=4
  writeReg(uart_addr, 0x10, (4u << 16) | (16u << 8) | 6u);
  // CHOPCONF: toff=3, hstrt=5, hend=1, tbl=2, mres=(0..8), intpol=1 (bit 28)
  const uint32_t mres = mresFromMicrostepping(microstepping);
  const uint32_t chop = (1u << 28) | (mres << 24) | (2u << 15) | (1u << 7) | (5u << 4) | 3u;
  writeReg(uart_addr, 0x6C, chop);
}

inline void initBusOnce() {
  static bool started = false;
  if (started) return;
  started = true;
  Serial2.setTX(8);
  Serial2.setRX(9);
  Serial2.begin(115200);
}

}  // namespace tmc2209

inline uint16_t ebbServoToPulseUs(uint16_t ebb_pos) {
  const uint32_t us = (static_cast<uint32_t>(ebb_pos) * 10u) / 120u;
  return us < 600u ? 600u : (us > 2400u ? 2400u : static_cast<uint16_t>(us));
}

struct Rp2040State {
  uint8_t step_pin[2] = {0xFF, 0xFF};
  uint8_t dir_pin[2] = {0xFF, 0xFF};
  uint8_t en_pin[2] = {0xFF, 0xFF};
  bool invert_dir[2] = {false, false};

  uint8_t servo_pin = 0xFF;
  uint16_t servo_pulse_us = 1500;
  uint16_t servo_target_us = 1500;
  uint16_t servo_step_us = 0;
  uint32_t last_servo_ramp_ms = 0;

  ::eieiai::core::StepGenerator gen{};
  volatile bool active = false;
  alarm_id_t alarm_id = 0;
};

inline Rp2040State& state() {
  static Rp2040State s;
  return s;
}

inline void writeServoPulseUs(uint16_t pulse_us) {
  auto& st = state();
  if (st.servo_pin == 0xFF) return;
  analogWrite(st.servo_pin, pulse_us);
}

inline int64_t onStepAlarm(alarm_id_t, void*) {
  auto& st = state();
  if (!st.active) return 0;

  ::eieiai::core::StepEvent ev{};
  if (!st.gen.next(ev)) {
    st.active = false;
    return 0;
  }

  for (uint8_t axis = 0; axis < 2; ++axis) {
    if (ev.step_mask & (1u << axis)) {
      const bool pos_dir = (ev.dir_mask & (1u << axis)) != 0;
      const bool hw_dir = st.invert_dir[axis] ? !pos_dir : pos_dir;
      if (st.dir_pin[axis] != 0xFF) digitalWrite(st.dir_pin[axis], hw_dir ? HIGH : LOW);
      if (st.step_pin[axis] != 0xFF) {
        digitalWrite(st.step_pin[axis], HIGH);
        delayMicroseconds(2);
        digitalWrite(st.step_pin[axis], LOW);
      }
    }
  }

  const int64_t next_us = ev.dt_us < 10u ? 10 : static_cast<int64_t>(ev.dt_us);
  return -next_us;  // negative = repeat relative to previous alarm fire time
}

inline void stopStepping() {
  auto& st = state();
  noInterrupts();
  st.active = false;
  if (st.alarm_id > 0) {
    cancel_alarm(st.alarm_id);
    st.alarm_id = 0;
  }
  interrupts();
}

inline void startStepping(const ::eieiai::core::MoveSegment& seg,
                          const ::eieiai::core::SegmentPlan& plan) {
  stopStepping();
  auto& st = state();
  noInterrupts();
  st.gen.start(seg, plan);
  if (plan.actual_duration_us > 0 && (seg.steps[0] != 0 || seg.steps[1] != 0)) {
    st.active = true;
    st.alarm_id = add_alarm_in_us(20, onStepAlarm, nullptr, true);
  }
  interrupts();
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
    if (m.step_pin != 0xFF) {
      pinMode(m.step_pin, OUTPUT);
      digitalWrite(m.step_pin, LOW);
    }
    if (m.dir_pin != 0xFF) {
      pinMode(m.dir_pin, OUTPUT);
      digitalWrite(m.dir_pin, LOW);
    }
    if (m.enable_pin != 0xFF) {
      pinMode(m.enable_pin, OUTPUT);
      digitalWrite(m.enable_pin, motors_enabled ? LOW : HIGH);
    }
  }

  // SKR Pico v1.0 TMC2209 UART addresses: X = 0, Y = 2
  tmc2209::initBusOnce();
  tmc2209::configureDriver(0, cfg.motor[0].microstepping);
  tmc2209::configureDriver(2, cfg.motor[1].microstepping);

  if (cfg.servo.pin != 0xFF && cfg.servo.pin != st.servo_pin) {
    st.servo_pin = cfg.servo.pin;
    analogWriteFreq(50);
    analogWriteRange(20000);
    pinMode(st.servo_pin, OUTPUT);
    writeServoPulseUs(st.servo_pulse_us);
  }
}

inline void setMotorsHardware(bool enabled) {
  auto& st = state();
  for (uint8_t i = 0; i < 2; ++i) {
    if (st.en_pin[i] != 0xFF) {
      digitalWrite(st.en_pin[i], enabled ? LOW : HIGH);
    }
  }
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

}  // namespace eieiai::platform::rp2040

#endif  // ARDUINO_ARCH_RP2040
