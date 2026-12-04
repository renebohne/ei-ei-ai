#include <unity.h>
#include <string.h>
#include "core/config.hpp"
#include "core/wifi_config.hpp"
#include "platform/avr/avr_hal.hpp"

using namespace eieiai::core;

class MemoryConfigStorage : public ConfigStorage {
 public:
  bool read(uint8_t* dst, uint16_t len) override {
    if (!has_data_ || len > sizeof(buf_)) return false;
    memcpy(dst, buf_, len);
    return true;
  }
  bool write(const uint8_t* src, uint16_t len) override {
    if (len > sizeof(buf_)) return false;
    memcpy(buf_, src, len);
    has_data_ = true;
    return true;
  }
  bool erase() override {
    has_data_ = false;
    memset(buf_, 0xFF, sizeof(buf_));
    return true;
  }
  void corruptByte(uint16_t idx) {
    if (idx < sizeof(buf_)) buf_[idx] ^= 0x55u;
  }

 private:
  uint8_t buf_[128] = {};
  bool has_data_ = false;
};

void setUp() {}
void tearDown() {}

void test_board_defaults_uno_and_megapi() {
  const MachineConfig uno = defaultConfig(BoardId::UnoCncV3);
  TEST_ASSERT_EQUAL_UINT8(2, uno.motor[0].step_pin);
  TEST_ASSERT_EQUAL_UINT8(5, uno.motor[0].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(8, uno.motor[0].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(3, uno.motor[1].step_pin);
  TEST_ASSERT_EQUAL_UINT8(6, uno.motor[1].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(4, uno.servo.pin);
  TEST_ASSERT_TRUE(validateConfig(uno, BoardId::UnoCncV3) == ConfigError::Ok);

  const MachineConfig megapi = defaultConfig(BoardId::MegaPi);
  TEST_ASSERT_EQUAL_UINT8(12, megapi.motor[0].step_pin);
  TEST_ASSERT_EQUAL_UINT8(11, megapi.motor[0].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(35, megapi.motor[0].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(8, megapi.motor[1].step_pin);
  TEST_ASSERT_EQUAL_UINT8(7, megapi.motor[1].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(36, megapi.motor[1].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(60, megapi.servo.pin);  // A6 on Mega2560 = 60
  TEST_ASSERT_TRUE(validateConfig(megapi, BoardId::MegaPi) == ConfigError::Ok);

  const MachineConfig d1r32 = defaultConfig(BoardId::Esp32D1R32);
  TEST_ASSERT_EQUAL_UINT8(26, d1r32.motor[0].step_pin);
  TEST_ASSERT_EQUAL_UINT8(16, d1r32.motor[0].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(12, d1r32.motor[0].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(25, d1r32.motor[1].step_pin);
  TEST_ASSERT_EQUAL_UINT8(17, d1r32.motor[1].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(19, d1r32.servo.pin);
  TEST_ASSERT_TRUE(validateConfig(d1r32, BoardId::Esp32D1R32) == ConfigError::Ok);

  const MachineConfig s3 = defaultConfig(BoardId::Esp32S3);
  TEST_ASSERT_TRUE(validateConfig(s3, BoardId::Esp32S3) == ConfigError::Ok);

  const MachineConfig pico = defaultConfig(BoardId::SkrPico);
  TEST_ASSERT_EQUAL_UINT8(11, pico.motor[0].step_pin);
  TEST_ASSERT_EQUAL_UINT8(10, pico.motor[0].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(12, pico.motor[0].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(6, pico.motor[1].step_pin);
  TEST_ASSERT_EQUAL_UINT8(5, pico.motor[1].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(7, pico.motor[1].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(29, pico.servo.pin);
  TEST_ASSERT_TRUE(validateConfig(pico, BoardId::SkrPico) == ConfigError::Ok);

  const MachineConfig dlc32 = defaultConfig(BoardId::MksDlc32);
  TEST_ASSERT_EQUAL_UINT8(128 + 1, dlc32.motor[0].step_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 2, dlc32.motor[0].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 0, dlc32.motor[0].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 5, dlc32.motor[1].step_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 6, dlc32.motor[1].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 0, dlc32.motor[1].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(32, dlc32.servo.pin);
  TEST_ASSERT_TRUE(validateConfig(dlc32, BoardId::MksDlc32) == ConfigError::Ok);

  const MachineConfig tinybee = defaultConfig(BoardId::MksTinyBee);
  TEST_ASSERT_EQUAL_UINT8(128 + 1, tinybee.motor[0].step_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 2, tinybee.motor[0].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 0, tinybee.motor[0].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 4, tinybee.motor[1].step_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 5, tinybee.motor[1].dir_pin);
  TEST_ASSERT_EQUAL_UINT8(128 + 3, tinybee.motor[1].enable_pin);
  TEST_ASSERT_EQUAL_UINT8(2, tinybee.servo.pin);
  TEST_ASSERT_TRUE(validateConfig(tinybee, BoardId::MksTinyBee) == ConfigError::Ok);
}

void test_validation_rejects_uart_pins_duplicates_and_bad_steps() {
  MachineConfig cfg = defaultConfig(BoardId::UnoCncV3);

  cfg.motor[0].step_pin = 0;  // D0 UART RX reserved
  TEST_ASSERT_TRUE(validateConfig(cfg, BoardId::UnoCncV3) == ConfigError::ReservedPin);

  cfg = defaultConfig(BoardId::UnoCncV3);
  cfg.motor[1].dir_pin = cfg.motor[0].step_pin;  // duplicate step/dir
  TEST_ASSERT_TRUE(validateConfig(cfg, BoardId::UnoCncV3) == ConfigError::DuplicatePin);

  cfg = defaultConfig(BoardId::UnoCncV3);
  cfg.motor[0].steps_per_rev = 0;
  TEST_ASSERT_TRUE(validateConfig(cfg, BoardId::UnoCncV3) == ConfigError::InvalidParam);

  cfg = defaultConfig(BoardId::UnoCncV3);
  cfg.motor[1].microstepping = 3;  // not 1,2,4,8,16,32
  TEST_ASSERT_TRUE(validateConfig(cfg, BoardId::UnoCncV3) == ConfigError::InvalidParam);

  // I2S shift-register bus pins on DLC32 (16,17,21) and TinyBee (25,26,27) are reserved
  cfg = defaultConfig(BoardId::MksDlc32);
  cfg.servo.pin = 16;
  TEST_ASSERT_TRUE(validateConfig(cfg, BoardId::MksDlc32) == ConfigError::ReservedPin);

  cfg = defaultConfig(BoardId::MksTinyBee);
  cfg.servo.pin = 25;
  TEST_ASSERT_TRUE(validateConfig(cfg, BoardId::MksTinyBee) == ConfigError::ReservedPin);
}

void test_storage_round_trip_and_corrupt_fallback() {
  MemoryConfigStorage storage;
  ConfigManager mgr(BoardId::MegaPi, storage);

  TEST_ASSERT_TRUE(mgr.load() == ConfigSource::DefaultEmpty);
  TEST_ASSERT_EQUAL_UINT8(12, mgr.config().motor[0].step_pin);

  MachineConfig updated = mgr.config();
  updated.egg_axis = 1;
  updated.motor[0].invert_dir = true;
  updated.motor[1].microstepping = 32;
  updated.servo.up_pos = 14500;
  updated.servo.down_pos = 20500;
  updated.max_speed_sps[0] = 2500;
  TEST_ASSERT_TRUE(mgr.apply(updated, true) == ConfigError::Ok);

  // Reload into a fresh manager
  ConfigManager mgr2(BoardId::MegaPi, storage);
  TEST_ASSERT_TRUE(mgr2.load() == ConfigSource::Stored);
  TEST_ASSERT_EQUAL_UINT8(1, mgr2.config().egg_axis);
  TEST_ASSERT_TRUE(mgr2.config().motor[0].invert_dir);
  TEST_ASSERT_EQUAL_UINT8(32, mgr2.config().motor[1].microstepping);
  TEST_ASSERT_EQUAL_UINT16(14500, mgr2.config().servo.up_pos);

  // Corrupt one byte -> falls back to defaults & reports DefaultCorrupt
  storage.corruptByte(10);
  ConfigManager mgr3(BoardId::MegaPi, storage);
  TEST_ASSERT_TRUE(mgr3.load() == ConfigSource::DefaultCorrupt);
  TEST_ASSERT_EQUAL_UINT8(0, mgr3.config().egg_axis);
}

void test_pen_polarity_and_ebb_step_conversion() {
  // Official EBB: SP,0 -> pen down, SP,1 -> pen up
  TEST_ASSERT_FALSE(resolvePenUp(0, false));
  TEST_ASSERT_TRUE(resolvePenUp(1, false));
  // Inverted servo flag swaps physical state
  TEST_ASSERT_TRUE(resolvePenUp(0, true));
  TEST_ASSERT_FALSE(resolvePenUp(1, true));

  // 16x microstepping: 1:1 with EBB steps; 32x: 2x steps; 8x: 0.5x with error carry
  int32_t err = 0;
  TEST_ASSERT_EQUAL_INT32(100, scaleEbbSteps(100, 16, err));
  TEST_ASSERT_EQUAL_INT32(200, scaleEbbSteps(100, 32, err));
  err = 0;
  TEST_ASSERT_EQUAL_INT32(0, scaleEbbSteps(1, 8, err));
  TEST_ASSERT_EQUAL_INT32(1, scaleEbbSteps(1, 8, err));
}

void test_to_motion_limits_mapping() {
  MachineConfig cfg = defaultConfig(BoardId::UnoCncV3);
  cfg.max_speed_sps[0] = 1800;
  cfg.max_accel_sps2[1] = 6500;
  cfg.junction_deviation_um = 40;
  const MotionLimits lim = toMotionLimits(cfg);
  TEST_ASSERT_EQUAL_UINT32(1800, lim.max_speed_sps[0]);
  TEST_ASSERT_EQUAL_UINT32(6500, lim.max_accel_sps2[1]);
  TEST_ASSERT_EQUAL_UINT32(40, lim.junction_deviation_um);
}

void test_avr_conversion_helpers() {
  using namespace eieiai::platform::avr;
  const auto ms16 = a4988MicrostepPins(16);
  TEST_ASSERT_TRUE(ms16.ms1 && ms16.ms2 && ms16.ms3);
  const auto ms8 = a4988MicrostepPins(8);
  TEST_ASSERT_TRUE(ms8.ms1 && ms8.ms2 && !ms8.ms3);
  const auto ms1 = a4988MicrostepPins(1);
  TEST_ASSERT_TRUE(!ms1.ms1 && !ms1.ms2 && !ms1.ms3);

  TEST_ASSERT_EQUAL_UINT16(600, ebbServoToPulseUs(6000));
  TEST_ASSERT_EQUAL_UINT16(1500, ebbServoToPulseUs(16000));
  TEST_ASSERT_EQUAL_UINT16(2400, ebbServoToPulseUs(26000));
}

void test_wifi_boot_ap_window_and_sta_transition() {
  WifiCredentials creds{};
  WifiBootStateMachine sm{};
  sm.begin(0, false);  // no SSID configured yet
  TEST_ASSERT_TRUE(sm.phase() == WifiPhase::ApWindow);
  TEST_ASSERT_EQUAL_UINT32(60000u, sm.apRemainingMs(0));
  TEST_ASSERT_FALSE(sm.step(59999u, creds.hasSsid()));
  TEST_ASSERT_TRUE(sm.phase() == WifiPhase::ApWindow);

  // Without SSID, after 60s stays in AP fallback (still serving "eieiai")
  TEST_ASSERT_FALSE(sm.step(60000u, creds.hasSsid()));
  TEST_ASSERT_TRUE(sm.phase() == WifiPhase::ApFallback);

  // With SSID configured, after 60s transitions to Station mode
  TEST_ASSERT_TRUE(setWifiCredentials(creds, "HomeNet", "secret123"));
  TEST_ASSERT_TRUE(creds.hasSsid());
  sm.begin(1000u, true);
  TEST_ASSERT_TRUE(sm.phase() == WifiPhase::ApWindow);
  TEST_ASSERT_FALSE(sm.step(60999u, creds.hasSsid()));
  TEST_ASSERT_TRUE(sm.step(61000u, creds.hasSsid()));
  TEST_ASSERT_TRUE(sm.phase() == WifiPhase::Station);

  // Default hostname and SoftAP settings + validation
  TEST_ASSERT_EQUAL_STRING("eieiai", creds.hostname);
  TEST_ASSERT_EQUAL_STRING("eieiai", creds.ap_ssid);
  TEST_ASSERT_EQUAL_STRING("", creds.ap_password);
  TEST_ASSERT_FALSE(setWifiApConfig(creds, "eggbot-1", "my-eggbot", "short"));  // <8 chars
  TEST_ASSERT_TRUE(setWifiApConfig(creds, "eggbot-1", "my-eggbot", "12345678"));
  TEST_ASSERT_EQUAL_STRING("eggbot-1", creds.hostname);
  TEST_ASSERT_EQUAL_STRING("my-eggbot", creds.ap_ssid);
  TEST_ASSERT_EQUAL_STRING("12345678", creds.ap_password);
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_board_defaults_uno_and_megapi);
  RUN_TEST(test_validation_rejects_uart_pins_duplicates_and_bad_steps);
  RUN_TEST(test_storage_round_trip_and_corrupt_fallback);
  RUN_TEST(test_pen_polarity_and_ebb_step_conversion);
  RUN_TEST(test_to_motion_limits_mapping);
  RUN_TEST(test_avr_conversion_helpers);
  RUN_TEST(test_wifi_boot_ap_window_and_sta_transition);
  return UNITY_END();
}
