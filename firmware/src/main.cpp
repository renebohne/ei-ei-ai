#if defined(EIEIAI_NOT_IMPLEMENTED)
#error "Ei-Ei-Ai MCU target is not yet implemented (see issues/open/039-esp32-backend.md)."
#endif

#ifndef UNIT_TEST

#if defined(__AVR__)

#include <Arduino.h>
#include <avr/wdt.h>
#include "core/config.hpp"
#include "core/motion.hpp"
#include "platform/avr/avr_hal.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace {

#if defined(EIEIAI_TARGET_MEGAPI)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MegaPi;
#else
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::UnoCncV3;
#endif

eieiai::platform::avr::AvrEepromStorage g_storage;
eieiai::core::ConfigManager g_config(kBoardId, g_storage);
eieiai::protocol::eieiai::EieiaiDevice g_device;
eieiai::protocol::eieiai::Response g_resp;

uint32_t g_last_ms = 0;
uint32_t g_last_rx_ms = 0;
uint32_t g_last_active_seq = 0;
int32_t g_ebb_err[2] = {0, 0};
uint16_t g_last_servo_pos = 0;
bool g_last_motors_en = false;
uint32_t g_applied_cfg_crc = 0;

}  // namespace

void setup() {
  wdt_disable();
  g_config.load();
  const auto& boot_cfg = g_config.config();
  g_applied_cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&boot_cfg), sizeof(boot_cfg));

  eieiai::platform::avr::applyHardwareConfig(boot_cfg, false);
  g_device.attachConfig(&g_config);
  g_device.reset();
  g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
  eieiai::platform::avr::setServoEbbPos(g_last_servo_pos);
  eieiai::platform::avr::isr_state::startServoTimer2();

  Serial.begin(9600);
  g_last_ms = millis();
  g_last_rx_ms = g_last_ms;
  wdt_enable(WDTO_2S);
}

void loop() {
  wdt_reset();

  const uint32_t now_ms = millis();
  const uint32_t dt_ms = now_ms - g_last_ms;
  if (dt_ms > 0) {
    g_last_ms = now_ms;
    g_device.advanceTimeMs(dt_ms);
  }

  while (Serial.available() > 0) {
    const int b = Serial.read();
    if (b < 0) break;
    g_last_rx_ms = now_ms;
    g_resp.clear();
    g_device.feed(static_cast<uint8_t>(b), g_resp);
    if (!g_resp.empty()) {
      Serial.write(reinterpret_cast<const uint8_t*>(g_resp.bytes), g_resp.length);
    }
  }

  const auto& m = g_device.machine();
  const auto& cfg = g_config.config();

  // Safety: immediate stop on ESTOP/FAULT
  if (m.state() == eieiai::core::MachineState::ESTOP ||
      m.state() == eieiai::core::MachineState::FAULT) {
    eieiai::platform::avr::isr_state::stopStepping();
  }

  // Safety: host-silence disconnect timeout while actively running
  if (m.busy() && cfg.idle_timeout_ms > 0 &&
      (now_ms - g_last_rx_ms) > cfg.idle_timeout_ms) {
    eieiai::platform::avr::isr_state::stopStepping();
    eieiai::platform::avr::setMotorsHardware(false);
    g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
    eieiai::platform::avr::setServoEbbPos(g_last_servo_pos);
  }

  // Apply runtime config changes (pins, microstepping, motion limits)
  const uint32_t cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg));
  if (cfg_crc != g_applied_cfg_crc) {
    g_applied_cfg_crc = cfg_crc;
    eieiai::platform::avr::applyHardwareConfig(cfg, m.motorsEnabled());
  }

  if (m.motorsEnabled() != g_last_motors_en) {
    g_last_motors_en = m.motorsEnabled();
    eieiai::platform::avr::setMotorsHardware(g_last_motors_en);
  }

  const uint16_t target_servo_pos = static_cast<uint16_t>(
      m.penUp() ? g_device.penUpPos() : g_device.penDownPos());
  if (target_servo_pos != g_last_servo_pos) {
    g_last_servo_pos = target_servo_pos;
    eieiai::platform::avr::setServoEbbPos(target_servo_pos);
  }

  // Start hardware Timer1 stepping whenever a new Move action becomes active
  if (m.busy() && m.activeSeq() != g_last_active_seq) {
    g_last_active_seq = m.activeSeq();
    const auto& act = m.activeAction();
    if (act.type == eieiai::core::ActionType::Move) {
      const int32_t s0 = eieiai::core::scaleEbbSteps(
          act.steps[0], cfg.motor[0].microstepping, g_ebb_err[0]);
      const int32_t s1 = eieiai::core::scaleEbbSteps(
          act.steps[1], cfg.motor[1].microstepping, g_ebb_err[1]);
#if defined(EIEIAI_TARGET_UNO)
      const uint32_t max_sp = cfg.max_speed_sps[0] < cfg.max_speed_sps[1]
                                  ? cfg.max_speed_sps[0]
                                  : cfg.max_speed_sps[1];
      const uint32_t max_ac = cfg.max_accel_sps2[0] < cfg.max_accel_sps2[1]
                                  ? cfg.max_accel_sps2[0]
                                  : cfg.max_accel_sps2[1];
      eieiai::platform::avr::isr_state::startSteppingUno(s0, s1, act.duration_us, max_sp, max_ac);
#else
      eieiai::core::MoveSegment seg{};
      seg.steps[0] = s0;
      seg.steps[1] = s1;
      seg.duration_us = act.duration_us;
      const eieiai::core::SegmentPlan plan = eieiai::core::planSegment(
          seg, 0, 0, eieiai::core::toMotionLimits(cfg));
      eieiai::platform::avr::isr_state::startStepping(seg, plan);
#endif
    }
  }
}

#else

#include "core/machine.hpp"

int main() {
  eieiai::core::Machine machine;
  machine.bootComplete();
  // Safety invariant at boot: pen up and motors disabled.
  return (machine.penUp() && !machine.motorsEnabled()) ? 0 : 1;
}

#endif  // __AVR__

#endif  // UNIT_TEST
