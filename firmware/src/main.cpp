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
#elif defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include "core/config.hpp"
#include "core/motion.hpp"
#include "platform/esp32/esp32_hal.hpp"
#include "platform/esp32/esp32_job.hpp"
#include "platform/esp32/esp32_wifi.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace {

#if defined(EIEIAI_TARGET_ESP32_D1_R32)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::Esp32D1R32;
#elif defined(EIEIAI_TARGET_MKS_DLC32)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MksDlc32;
#elif defined(EIEIAI_TARGET_MKS_TINYBEE)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MksTinyBee;
#else
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::Esp32S3;
#endif

eieiai::platform::esp32::Esp32NvsStorage g_storage;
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
#if defined(EIEIAI_TARGET_MKS_DLC32)
  eieiai::platform::esp32::initI2so(16, 17, 21, 8);
#elif defined(EIEIAI_TARGET_MKS_TINYBEE)
  eieiai::platform::esp32::initI2so(25, 26, 27, 24);
#endif
  g_config.load();
  const auto& boot_cfg = g_config.config();
  g_applied_cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&boot_cfg), sizeof(boot_cfg));

  eieiai::platform::esp32::applyHardwareConfig(boot_cfg, false);
  g_device.attachConfig(&g_config);
  g_device.reset();
  g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
  eieiai::platform::esp32::setServoEbbPos(g_last_servo_pos);

  Serial.begin(9600);
  g_last_ms = millis();
  g_last_rx_ms = g_last_ms;
  eieiai::platform::esp32::initWifi(g_config, g_device, g_last_ms);
  eieiai::platform::esp32::initJobControl(g_device);
  g_device.attachWifi(&eieiai::platform::esp32::wifiPortal().creds,
                      &eieiai::platform::esp32::onWifiSavedFromProtocol, nullptr,
                      &eieiai::platform::esp32::wifiPortal().runtime);
}

void loop() {
  const uint32_t now_ms = millis();
  const uint32_t dt_ms = now_ms - g_last_ms;
  if (dt_ms > 0) {
    g_last_ms = now_ms;
    g_device.advanceTimeMs(dt_ms);
  }
  eieiai::platform::esp32::serviceServoRamp(now_ms);
  eieiai::platform::esp32::serviceWifi(now_ms);
  eieiai::platform::esp32::serviceJobPlayback(g_device);

  if (Serial.available() > 0) {
    g_device.setActiveChannel(eieiai::core::ClientChannel::Usb);
    while (Serial.available() > 0) {
      const int b = Serial.read();
      if (b < 0) break;
      g_last_rx_ms = now_ms;
      g_resp.clear();
      g_device.feed(static_cast<uint8_t>(b), g_resp);
      if (!g_resp.empty()) {
        Serial.write(reinterpret_cast<const uint8_t*>(g_resp.bytes), g_resp.length);
        if (const uint32_t new_baud = g_device.takePendingBaudRate()) {
          Serial.flush();
#if defined(EIEIAI_TARGET_ESP32)
          Serial.updateBaudRate(new_baud);
#else
          Serial.begin(new_baud);
#endif
        }
      }
    }
  }

  g_device.setActiveChannel(eieiai::core::ClientChannel::WebSocket);
  eieiai::platform::esp32::wsServer().poll(
      [&](uint8_t b) {
        g_last_rx_ms = now_ms;
        g_resp.clear();
        g_device.feed(b, g_resp);
        if (!g_resp.empty()) {
          eieiai::platform::esp32::wsServer().sendText(g_resp.bytes, g_resp.length);
        }
      },
      []() {
        eieiai::platform::esp32::jobManager().access.resetChannelAuth(
            eieiai::core::ClientChannel::WebSocket);
      });

  const auto& m = g_device.machine();
  const auto& cfg = g_config.config();

  if (m.state() == eieiai::core::MachineState::ESTOP ||
      m.state() == eieiai::core::MachineState::FAULT) {
    eieiai::platform::esp32::stopStepping();
  }

  if (m.busy() && cfg.idle_timeout_ms > 0 &&
      (now_ms - g_last_rx_ms) > cfg.idle_timeout_ms) {
    eieiai::platform::esp32::stopStepping();
    eieiai::platform::esp32::setMotorsHardware(false);
    g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
    eieiai::platform::esp32::setServoEbbPos(g_last_servo_pos);
  }

  const uint32_t cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg));
  if (cfg_crc != g_applied_cfg_crc) {
    g_applied_cfg_crc = cfg_crc;
    eieiai::platform::esp32::applyHardwareConfig(cfg, m.motorsEnabled());
  }

  if (m.motorsEnabled() != g_last_motors_en) {
    g_last_motors_en = m.motorsEnabled();
    eieiai::platform::esp32::setMotorsHardware(g_last_motors_en);
  }

  const uint16_t target_servo_pos = static_cast<uint16_t>(
      m.penUp() ? g_device.penUpPos() : g_device.penDownPos());
  if (target_servo_pos != g_last_servo_pos) {
    g_last_servo_pos = target_servo_pos;
    const int32_t rate_raw = m.penUp() ? g_device.penUpRate() : g_device.penDownRate();
    const uint16_t rate = rate_raw > 0 ? static_cast<uint16_t>(rate_raw > 65535 ? 65535 : rate_raw) : 0u;
    eieiai::platform::esp32::setServoEbbPos(target_servo_pos, rate);
  }

  if (m.busy() && m.activeSeq() != g_last_active_seq) {
    g_last_active_seq = m.activeSeq();
    const auto& act = m.activeAction();
    if (act.type == eieiai::core::ActionType::Move) {
      const int32_t s0 = eieiai::core::scaleEbbSteps(
          act.steps[0], cfg.motor[0].microstepping, g_ebb_err[0]);
      const int32_t s1 = eieiai::core::scaleEbbSteps(
          act.steps[1], cfg.motor[1].microstepping, g_ebb_err[1]);
      eieiai::core::MoveSegment seg{};
      seg.steps[0] = s0;
      seg.steps[1] = s1;
      seg.duration_us = act.duration_us;
      const eieiai::core::SegmentPlan plan = eieiai::core::planSegment(
          seg, 0, 0, eieiai::core::toMotionLimits(cfg));
      eieiai::platform::esp32::startStepping(seg, plan);
    }
  }
}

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
    const int32_t rate_raw = m.penUp() ? g_device.penUpRate() : g_device.penDownRate();
    const uint16_t rate = rate_raw > 0 ? static_cast<uint16_t>(rate_raw > 65535 ? 65535 : rate_raw) : 0u;
    eieiai::platform::avr::setServoEbbPos(target_servo_pos, rate);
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
#elif defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include "core/config.hpp"
#include "core/motion.hpp"
#include "platform/esp32/esp32_hal.hpp"
#include "platform/esp32/esp32_job.hpp"
#include "platform/esp32/esp32_wifi.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace {

#if defined(EIEIAI_TARGET_ESP32_D1_R32)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::Esp32D1R32;
#elif defined(EIEIAI_TARGET_MKS_DLC32)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MksDlc32;
#elif defined(EIEIAI_TARGET_MKS_TINYBEE)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MksTinyBee;
#else
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::Esp32S3;
#endif

eieiai::platform::esp32::Esp32NvsStorage g_storage;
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
#if defined(EIEIAI_TARGET_MKS_DLC32)
  eieiai::platform::esp32::initI2so(16, 17, 21, 8);
#elif defined(EIEIAI_TARGET_MKS_TINYBEE)
  eieiai::platform::esp32::initI2so(25, 26, 27, 24);
#endif
  g_config.load();
  const auto& boot_cfg = g_config.config();
  g_applied_cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&boot_cfg), sizeof(boot_cfg));

  eieiai::platform::esp32::applyHardwareConfig(boot_cfg, false);
  g_device.attachConfig(&g_config);
  g_device.reset();
  g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
  eieiai::platform::esp32::setServoEbbPos(g_last_servo_pos);

  Serial.begin(9600);
  g_last_ms = millis();
  g_last_rx_ms = g_last_ms;
  eieiai::platform::esp32::initWifi(g_config, g_device, g_last_ms);
  eieiai::platform::esp32::initJobControl(g_device);
  g_device.attachWifi(&eieiai::platform::esp32::wifiPortal().creds,
                      &eieiai::platform::esp32::onWifiSavedFromProtocol, nullptr,
                      &eieiai::platform::esp32::wifiPortal().runtime);
}

void loop() {
  const uint32_t now_ms = millis();
  const uint32_t dt_ms = now_ms - g_last_ms;
  if (dt_ms > 0) {
    g_last_ms = now_ms;
    g_device.advanceTimeMs(dt_ms);
  }
  eieiai::platform::esp32::serviceServoRamp(now_ms);
  eieiai::platform::esp32::serviceWifi(now_ms);
  eieiai::platform::esp32::serviceJobPlayback(g_device);

  if (Serial.available() > 0) {
    g_device.setActiveChannel(eieiai::core::ClientChannel::Usb);
    while (Serial.available() > 0) {
      const int b = Serial.read();
      if (b < 0) break;
      g_last_rx_ms = now_ms;
      g_resp.clear();
      g_device.feed(static_cast<uint8_t>(b), g_resp);
      if (!g_resp.empty()) {
        Serial.write(reinterpret_cast<const uint8_t*>(g_resp.bytes), g_resp.length);
        if (const uint32_t new_baud = g_device.takePendingBaudRate()) {
          Serial.flush();
#if defined(EIEIAI_TARGET_ESP32)
          Serial.updateBaudRate(new_baud);
#else
          Serial.begin(new_baud);
#endif
        }
      }
    }
  }

  g_device.setActiveChannel(eieiai::core::ClientChannel::WebSocket);
  eieiai::platform::esp32::wsServer().poll(
      [&](uint8_t b) {
        g_last_rx_ms = now_ms;
        g_resp.clear();
        g_device.feed(b, g_resp);
        if (!g_resp.empty()) {
          eieiai::platform::esp32::wsServer().sendText(g_resp.bytes, g_resp.length);
        }
      },
      []() {
        eieiai::platform::esp32::jobManager().access.resetChannelAuth(
            eieiai::core::ClientChannel::WebSocket);
      });

  const auto& m = g_device.machine();
  const auto& cfg = g_config.config();

  if (m.state() == eieiai::core::MachineState::ESTOP ||
      m.state() == eieiai::core::MachineState::FAULT) {
    eieiai::platform::esp32::stopStepping();
  }

  if (m.busy() && cfg.idle_timeout_ms > 0 &&
      (now_ms - g_last_rx_ms) > cfg.idle_timeout_ms) {
    eieiai::platform::esp32::stopStepping();
    eieiai::platform::esp32::setMotorsHardware(false);
    g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
    eieiai::platform::esp32::setServoEbbPos(g_last_servo_pos);
  }

  const uint32_t cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg));
  if (cfg_crc != g_applied_cfg_crc) {
    g_applied_cfg_crc = cfg_crc;
    eieiai::platform::esp32::applyHardwareConfig(cfg, m.motorsEnabled());
  }

  if (m.motorsEnabled() != g_last_motors_en) {
    g_last_motors_en = m.motorsEnabled();
    eieiai::platform::esp32::setMotorsHardware(g_last_motors_en);
  }

  const uint16_t target_servo_pos = static_cast<uint16_t>(
      m.penUp() ? g_device.penUpPos() : g_device.penDownPos());
  if (target_servo_pos != g_last_servo_pos) {
    g_last_servo_pos = target_servo_pos;
    const int32_t rate_raw = m.penUp() ? g_device.penUpRate() : g_device.penDownRate();
    const uint16_t rate = rate_raw > 0 ? static_cast<uint16_t>(rate_raw > 65535 ? 65535 : rate_raw) : 0u;
    eieiai::platform::esp32::setServoEbbPos(target_servo_pos, rate);
  }

  if (m.busy() && m.activeSeq() != g_last_active_seq) {
    g_last_active_seq = m.activeSeq();
    const auto& act = m.activeAction();
    if (act.type == eieiai::core::ActionType::Move) {
      const int32_t s0 = eieiai::core::scaleEbbSteps(
          act.steps[0], cfg.motor[0].microstepping, g_ebb_err[0]);
      const int32_t s1 = eieiai::core::scaleEbbSteps(
          act.steps[1], cfg.motor[1].microstepping, g_ebb_err[1]);
      eieiai::core::MoveSegment seg{};
      seg.steps[0] = s0;
      seg.steps[1] = s1;
      seg.duration_us = act.duration_us;
      const eieiai::core::SegmentPlan plan = eieiai::core::planSegment(
          seg, 0, 0, eieiai::core::toMotionLimits(cfg));
      eieiai::platform::esp32::startStepping(seg, plan);
    }
  }
}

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

#elif defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include "core/config.hpp"
#include "core/motion.hpp"
#include "platform/esp32/esp32_hal.hpp"
#include "platform/esp32/esp32_job.hpp"
#include "platform/esp32/esp32_wifi.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace {

#if defined(EIEIAI_TARGET_ESP32_D1_R32)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::Esp32D1R32;
#elif defined(EIEIAI_TARGET_MKS_DLC32)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MksDlc32;
#elif defined(EIEIAI_TARGET_MKS_TINYBEE)
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::MksTinyBee;
#else
constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::Esp32S3;
#endif

eieiai::platform::esp32::Esp32NvsStorage g_storage;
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
#if defined(EIEIAI_TARGET_MKS_DLC32)
  eieiai::platform::esp32::initI2so(16, 17, 21, 8);
#elif defined(EIEIAI_TARGET_MKS_TINYBEE)
  eieiai::platform::esp32::initI2so(25, 26, 27, 24);
#endif
  g_config.load();
  const auto& boot_cfg = g_config.config();
  g_applied_cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&boot_cfg), sizeof(boot_cfg));

  eieiai::platform::esp32::applyHardwareConfig(boot_cfg, false);
  g_device.attachConfig(&g_config);
  g_device.reset();
  g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
  eieiai::platform::esp32::setServoEbbPos(g_last_servo_pos);

  Serial.begin(9600);
  g_last_ms = millis();
  g_last_rx_ms = g_last_ms;
  eieiai::platform::esp32::initWifi(g_config, g_device, g_last_ms);
  eieiai::platform::esp32::initJobControl(g_device);
  g_device.attachWifi(&eieiai::platform::esp32::wifiPortal().creds,
                      &eieiai::platform::esp32::onWifiSavedFromProtocol, nullptr,
                      &eieiai::platform::esp32::wifiPortal().runtime);
}

void loop() {
  const uint32_t now_ms = millis();
  const uint32_t dt_ms = now_ms - g_last_ms;
  if (dt_ms > 0) {
    g_last_ms = now_ms;
    g_device.advanceTimeMs(dt_ms);
  }
  eieiai::platform::esp32::serviceServoRamp(now_ms);
  eieiai::platform::esp32::serviceWifi(now_ms);
  eieiai::platform::esp32::serviceJobPlayback(g_device);

  if (Serial.available() > 0) {
    g_device.setActiveChannel(eieiai::core::ClientChannel::Usb);
    while (Serial.available() > 0) {
      const int b = Serial.read();
      if (b < 0) break;
      g_last_rx_ms = now_ms;
      g_resp.clear();
      g_device.feed(static_cast<uint8_t>(b), g_resp);
      if (!g_resp.empty()) {
        Serial.write(reinterpret_cast<const uint8_t*>(g_resp.bytes), g_resp.length);
        if (const uint32_t new_baud = g_device.takePendingBaudRate()) {
          Serial.flush();
#if defined(EIEIAI_TARGET_ESP32)
          Serial.updateBaudRate(new_baud);
#else
          Serial.begin(new_baud);
#endif
        }
      }
    }
  }

  g_device.setActiveChannel(eieiai::core::ClientChannel::WebSocket);
  eieiai::platform::esp32::wsServer().poll(
      [&](uint8_t b) {
        g_last_rx_ms = now_ms;
        g_resp.clear();
        g_device.feed(b, g_resp);
        if (!g_resp.empty()) {
          eieiai::platform::esp32::wsServer().sendText(g_resp.bytes, g_resp.length);
        }
      },
      []() {
        eieiai::platform::esp32::jobManager().access.resetChannelAuth(
            eieiai::core::ClientChannel::WebSocket);
      });

  const auto& m = g_device.machine();
  const auto& cfg = g_config.config();

  if (m.state() == eieiai::core::MachineState::ESTOP ||
      m.state() == eieiai::core::MachineState::FAULT) {
    eieiai::platform::esp32::stopStepping();
  }

  if (m.busy() && cfg.idle_timeout_ms > 0 &&
      (now_ms - g_last_rx_ms) > cfg.idle_timeout_ms) {
    eieiai::platform::esp32::stopStepping();
    eieiai::platform::esp32::setMotorsHardware(false);
    g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
    eieiai::platform::esp32::setServoEbbPos(g_last_servo_pos);
  }

  const uint32_t cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg));
  if (cfg_crc != g_applied_cfg_crc) {
    g_applied_cfg_crc = cfg_crc;
    eieiai::platform::esp32::applyHardwareConfig(cfg, m.motorsEnabled());
  }

  if (m.motorsEnabled() != g_last_motors_en) {
    g_last_motors_en = m.motorsEnabled();
    eieiai::platform::esp32::setMotorsHardware(g_last_motors_en);
  }

  const uint16_t target_servo_pos = static_cast<uint16_t>(
      m.penUp() ? g_device.penUpPos() : g_device.penDownPos());
  if (target_servo_pos != g_last_servo_pos) {
    g_last_servo_pos = target_servo_pos;
    const int32_t rate_raw = m.penUp() ? g_device.penUpRate() : g_device.penDownRate();
    const uint16_t rate = rate_raw > 0 ? static_cast<uint16_t>(rate_raw > 65535 ? 65535 : rate_raw) : 0u;
    eieiai::platform::esp32::setServoEbbPos(target_servo_pos, rate);
  }

  if (m.busy() && m.activeSeq() != g_last_active_seq) {
    g_last_active_seq = m.activeSeq();
    const auto& act = m.activeAction();
    if (act.type == eieiai::core::ActionType::Move) {
      const int32_t s0 = eieiai::core::scaleEbbSteps(
          act.steps[0], cfg.motor[0].microstepping, g_ebb_err[0]);
      const int32_t s1 = eieiai::core::scaleEbbSteps(
          act.steps[1], cfg.motor[1].microstepping, g_ebb_err[1]);
      eieiai::core::MoveSegment seg{};
      seg.steps[0] = s0;
      seg.steps[1] = s1;
      seg.duration_us = act.duration_us;
      const eieiai::core::SegmentPlan plan = eieiai::core::planSegment(
          seg, 0, 0, eieiai::core::toMotionLimits(cfg));
      eieiai::platform::esp32::startStepping(seg, plan);
    }
  }
}

#elif defined(ARDUINO_ARCH_RP2040)

#include <Arduino.h>
#include "core/config.hpp"
#include "core/motion.hpp"
#include "platform/rp2040/rp2040_hal.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace {

constexpr eieiai::core::BoardId kBoardId = eieiai::core::BoardId::SkrPico;

eieiai::platform::rp2040::Rp2040EepromStorage g_storage;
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
  Serial.begin(9600);
  g_config.load();
  const auto& boot_cfg = g_config.config();
  g_applied_cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&boot_cfg), sizeof(boot_cfg));

  eieiai::platform::rp2040::applyHardwareConfig(boot_cfg, false);
  g_device.attachConfig(&g_config);
  g_device.reset();
  g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
  eieiai::platform::rp2040::setServoEbbPos(g_last_servo_pos);

  g_last_ms = millis();
  g_last_rx_ms = g_last_ms;
}

void loop() {
  const uint32_t now_ms = millis();
  const uint32_t dt_ms = now_ms - g_last_ms;
  if (dt_ms > 0) {
    g_last_ms = now_ms;
    g_device.advanceTimeMs(dt_ms);
  }
  eieiai::platform::rp2040::serviceServoRamp(now_ms);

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

  if (m.state() == eieiai::core::MachineState::ESTOP ||
      m.state() == eieiai::core::MachineState::FAULT) {
    eieiai::platform::rp2040::stopStepping();
  }

  if (m.busy() && cfg.idle_timeout_ms > 0 &&
      (now_ms - g_last_rx_ms) > cfg.idle_timeout_ms) {
    eieiai::platform::rp2040::stopStepping();
    eieiai::platform::rp2040::setMotorsHardware(false);
    g_last_servo_pos = static_cast<uint16_t>(g_device.penUpPos());
    eieiai::platform::rp2040::setServoEbbPos(g_last_servo_pos);
  }

  const uint32_t cfg_crc = eieiai::core::computeCrc32(
      reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg));
  if (cfg_crc != g_applied_cfg_crc) {
    g_applied_cfg_crc = cfg_crc;
    eieiai::platform::rp2040::applyHardwareConfig(cfg, m.motorsEnabled());
  }

  if (m.motorsEnabled() != g_last_motors_en) {
    g_last_motors_en = m.motorsEnabled();
    eieiai::platform::rp2040::setMotorsHardware(g_last_motors_en);
  }

  const uint16_t target_servo_pos = static_cast<uint16_t>(
      m.penUp() ? g_device.penUpPos() : g_device.penDownPos());
  if (target_servo_pos != g_last_servo_pos) {
    g_last_servo_pos = target_servo_pos;
    const int32_t rate_raw = m.penUp() ? g_device.penUpRate() : g_device.penDownRate();
    const uint16_t rate = rate_raw > 0 ? static_cast<uint16_t>(rate_raw > 65535 ? 65535 : rate_raw) : 0u;
    eieiai::platform::rp2040::setServoEbbPos(target_servo_pos, rate);
  }

  if (m.busy() && m.activeSeq() != g_last_active_seq) {
    g_last_active_seq = m.activeSeq();
    const auto& act = m.activeAction();
    if (act.type == eieiai::core::ActionType::Move) {
      const int32_t s0 = eieiai::core::scaleEbbSteps(
          act.steps[0], cfg.motor[0].microstepping, g_ebb_err[0]);
      const int32_t s1 = eieiai::core::scaleEbbSteps(
          act.steps[1], cfg.motor[1].microstepping, g_ebb_err[1]);
      eieiai::core::MoveSegment seg{};
      seg.steps[0] = s0;
      seg.steps[1] = s1;
      seg.duration_us = act.duration_us;
      const eieiai::core::SegmentPlan plan = eieiai::core::planSegment(
          seg, 0, 0, eieiai::core::toMotionLimits(cfg));
      eieiai::platform::rp2040::startStepping(seg, plan);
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
