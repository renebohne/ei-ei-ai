#pragma once

// Runtime configuration, board profiles, and CRC-protected storage contract (issue 012).
// Portable-core rules: <stdint.h> / <stddef.h> only, no Arduino headers, no heap.

#include <stddef.h>
#include <stdint.h>
#include "core/motion.hpp"

namespace eieiai::core {

enum class BoardId : uint8_t {
  UnoCncV3 = 0,
  MegaPi = 1,
  Esp32S3 = 2,
  Esp32D1R32 = 3,
  SkrPico = 4,
  MksDlc32 = 5,
  MksTinyBee = 6,
};

inline constexpr uint8_t kI2soPinBase = 128;
inline constexpr uint8_t kI2soPinMax = 159;

inline bool isI2soPin(uint8_t pin) { return pin >= kI2soPinBase && pin <= kI2soPinMax; }
inline uint8_t i2soIndex(uint8_t pin) { return static_cast<uint8_t>(pin - kI2soPinBase); }
inline uint8_t i2soPin(uint8_t idx) { return static_cast<uint8_t>(kI2soPinBase + idx); }
inline bool hasI2so(BoardId board) {
  return board == BoardId::MksDlc32 || board == BoardId::MksTinyBee;
}
inline bool supportsWifi(BoardId board) {
  return board == BoardId::Esp32S3 || board == BoardId::Esp32D1R32 ||
         board == BoardId::MksDlc32 || board == BoardId::MksTinyBee;
}

enum class ConfigSource : uint8_t {
  Stored = 0,
  DefaultEmpty = 1,
  DefaultCorrupt = 2,
};

enum class ConfigError : uint8_t {
  Ok = 0,
  ReservedPin = 1,
  DuplicatePin = 2,
  InvalidParam = 3,
  StorageError = 4,
};

struct MotorConfig {
  uint16_t steps_per_rev = 200;
  uint8_t microstepping = 16;
  bool invert_dir = false;
  uint8_t step_pin = 0;
  uint8_t dir_pin = 0;
  uint8_t enable_pin = 0;
  // Optional hardware microstepping / driver control pins (0xFF = unused/jumpered).
  uint8_t ms1_pin = 0xFF;
  uint8_t ms2_pin = 0xFF;
  uint8_t ms3_pin = 0xFF;
  uint8_t reset_pin = 0xFF;
  uint8_t sleep_pin = 0xFF;
};

struct ServoConfig {
  uint8_t pin = 4;
  uint16_t up_pos = 16000;
  uint16_t down_pos = 20000;
  uint16_t raise_delay_ms = 250;
  uint16_t lower_delay_ms = 250;
  bool invert_dir = false;
};

struct MachineConfig {
  uint8_t egg_axis = 0;  // 0 = motor[0], 1 = motor[1]
  MotorConfig motor[2]{};
  ServoConfig servo{};
  uint32_t max_speed_sps[2] = {2000, 2000};
  uint32_t max_accel_sps2[2] = {8000, 8000};
  uint32_t junction_deviation_um = 50;
  uint32_t idle_timeout_ms = 10000;
};

struct PersistedConfigRecord {
  static constexpr uint32_t kMagic = 0x45494346u;  // "EICF"
  static constexpr uint16_t kVersion = 1;

  uint32_t magic = kMagic;
  uint16_t version = kVersion;
  uint16_t reserved = 0;
  MachineConfig config{};
  uint32_t crc32 = 0;
};

class ConfigStorage {
 public:
  virtual bool read(uint8_t* dst, uint16_t len) = 0;
  virtual bool write(const uint8_t* src, uint16_t len) = 0;
  virtual bool erase() = 0;

 protected:
  ~ConfigStorage() = default;
};

inline uint32_t computeCrc32(const uint8_t* data, size_t len) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < len; ++i) {
    crc ^= data[i];
    for (uint8_t b = 0; b < 8; ++b) {
      const uint32_t mask = static_cast<uint32_t>(-static_cast<int32_t>(crc & 1u));
      crc = (crc >> 1) ^ (0xEDB88320u & mask);
    }
  }
  return ~crc;
}

inline MotorConfig makeMotorConfig(uint16_t spr, uint8_t ms, bool inv,
                                   uint8_t step, uint8_t dir, uint8_t en,
                                   uint8_t ms1 = 0xFF, uint8_t ms2 = 0xFF,
                                   uint8_t ms3 = 0xFF, uint8_t rst = 0xFF,
                                   uint8_t slp = 0xFF) {
  MotorConfig m{};
  m.steps_per_rev = spr;
  m.microstepping = ms;
  m.invert_dir = inv;
  m.step_pin = step;
  m.dir_pin = dir;
  m.enable_pin = en;
  m.ms1_pin = ms1;
  m.ms2_pin = ms2;
  m.ms3_pin = ms3;
  m.reset_pin = rst;
  m.sleep_pin = slp;
  return m;
}

inline ServoConfig makeServoConfig(uint8_t pin, uint16_t up, uint16_t down,
                                   uint16_t raise_ms, uint16_t lower_ms,
                                   bool inv) {
  ServoConfig s{};
  s.pin = pin;
  s.up_pos = up;
  s.down_pos = down;
  s.raise_delay_ms = raise_ms;
  s.lower_delay_ms = lower_ms;
  s.invert_dir = inv;
  return s;
}

inline MachineConfig defaultConfig(BoardId board) {
  MachineConfig cfg{};
  cfg.egg_axis = 0;
  if (board == BoardId::MegaPi) {
    // MegaPi (ATmega2560): Port1 = D12/D11/D35 (+MS1..3/RST/SLP), Port2 = D8/D7/D36, Servo = A6 (60)
    cfg.motor[0] = makeMotorConfig(200, 16, false, 12, 11, 35, 34, 33, 32, 31, 18);
    cfg.motor[1] = makeMotorConfig(200, 16, false, 8, 7, 36, 37, 40, 41, 38, 19);
    cfg.servo = makeServoConfig(60, 16000, 20000, 250, 250, false);
  } else if (board == BoardId::Esp32D1R32) {
    // Wemos D1 R32 (ESP32 in Uno R3 form factor) + CNC Shield v3:
    // X = GPIO26/16, Y = GPIO25/17, EN = GPIO12, Z+/D12 Servo = GPIO19
    cfg.motor[0] = makeMotorConfig(200, 16, false, 26, 16, 12);
    cfg.motor[1] = makeMotorConfig(200, 16, false, 25, 17, 12);
    cfg.servo = makeServoConfig(19, 16000, 20000, 250, 250, false);
  } else if (board == BoardId::Esp32S3) {
    // ESP32-S3 DevKitC: GPIO 4/5 (M1), GPIO 7/15 (M2), EN = GPIO 6, Servo = GPIO 16
    cfg.motor[0] = makeMotorConfig(200, 16, false, 4, 5, 6);
    cfg.motor[1] = makeMotorConfig(200, 16, false, 7, 15, 6);
    cfg.servo = makeServoConfig(16, 16000, 20000, 250, 250, false);
  } else if (board == BoardId::SkrPico) {
    // BTT SKR Pico v1.0 (RP2040 + TMC2209 UART on GPIO8/9):
    // X = GPIO11/10/12, Y = GPIO6/5/7, SERVOS = GPIO29
    cfg.motor[0] = makeMotorConfig(200, 16, false, 11, 10, 12);
    cfg.motor[1] = makeMotorConfig(200, 16, false, 6, 5, 7);
    cfg.servo = makeServoConfig(29, 16000, 20000, 250, 250, false);
  } else if (board == BoardId::MksDlc32) {
    // MKS DLC32 v2.0/v2.1 (ESP32 + 74HC595 I2SO on BCK=16, WS=17, DATA=21):
    // X = I2SO.1/I2SO.2/I2SO.0, Y = I2SO.5/I2SO.6/I2SO.0, TTL/Servo = GPIO32
    cfg.motor[0] = makeMotorConfig(200, 16, false, i2soPin(1), i2soPin(2), i2soPin(0));
    cfg.motor[1] = makeMotorConfig(200, 16, false, i2soPin(5), i2soPin(6), i2soPin(0));
    cfg.servo = makeServoConfig(32, 16000, 20000, 250, 250, false);
  } else if (board == BoardId::MksTinyBee) {
    // MKS TinyBee v1.0 (ESP32 + 3x 74HC595 I2SO on BCK=25, WS=26, DATA=27):
    // X = I2SO.1/I2SO.2/I2SO.0, Y = I2SO.4/I2SO.5/I2SO.3, 3D Touch/Servo = GPIO2
    cfg.motor[0] = makeMotorConfig(200, 16, false, i2soPin(1), i2soPin(2), i2soPin(0));
    cfg.motor[1] = makeMotorConfig(200, 16, false, i2soPin(4), i2soPin(5), i2soPin(3));
    cfg.servo = makeServoConfig(2, 16000, 20000, 250, 250, false);
  } else {
    // Uno + CNC Shield v3 (default)
    cfg.motor[0] = makeMotorConfig(200, 16, false, 2, 5, 8);
    cfg.motor[1] = makeMotorConfig(200, 16, false, 3, 6, 8);
    cfg.servo = makeServoConfig(4, 16000, 20000, 250, 250, false);
  }
  cfg.max_speed_sps[0] = 2000;
  cfg.max_speed_sps[1] = 2000;
  cfg.max_accel_sps2[0] = 8000;
  cfg.max_accel_sps2[1] = 8000;
  cfg.junction_deviation_um = 50;
  cfg.idle_timeout_ms = 10000;
  return cfg;
}

inline bool isValidMicrostepping(uint8_t ms) {
  return ms == 1 || ms == 2 || ms == 4 || ms == 8 || ms == 16 || ms == 32;
}

inline bool isReservedPin(uint8_t pin, BoardId board) {
  if (pin == 0xFF) return false;
  if (board == BoardId::UnoCncV3) {
    return pin <= 1 || pin > 19;  // D0/D1 UART reserved; Uno has D0..D19
  }
  if (board == BoardId::MegaPi) {
    return pin <= 1 || pin > 69;  // D0/D1 UART0 reserved; Mega2560 has D0..D69
  }
  if (board == BoardId::Esp32D1R32) {
    return pin == 1 || pin == 3 || (pin >= 6 && pin <= 11) || pin > 39;
  }
  if (board == BoardId::Esp32S3) {
    return (pin >= 26 && pin <= 32) || pin > 48;
  }
  if (board == BoardId::SkrPico) {
    return pin == 8 || pin == 9 || pin > 29;  // GPIO8/9 reserved for TMC2209 UART bus
  }
  if (board == BoardId::MksDlc32) {
    if (isI2soPin(pin)) return false;
    return pin == 1 || pin == 3 || (pin >= 6 && pin <= 11) ||
           pin == 16 || pin == 17 || pin == 21 || pin > 39;
  }
  if (board == BoardId::MksTinyBee) {
    if (isI2soPin(pin)) return false;
    return pin == 1 || pin == 3 || (pin >= 6 && pin <= 11) ||
           pin == 25 || pin == 26 || pin == 27 || pin > 39;
  }
  return false;
}

inline ConfigError validateConfig(const MachineConfig& cfg, BoardId board) {
  if (cfg.egg_axis > 1) return ConfigError::InvalidParam;
  for (uint8_t i = 0; i < 2; ++i) {
    if (cfg.motor[i].steps_per_rev == 0 ||
        !isValidMicrostepping(cfg.motor[i].microstepping) ||
        cfg.max_speed_sps[i] == 0 || cfg.max_accel_sps2[i] == 0) {
      return ConfigError::InvalidParam;
    }
    const uint8_t pins[] = {
        cfg.motor[i].step_pin, cfg.motor[i].dir_pin, cfg.motor[i].enable_pin,
        cfg.motor[i].ms1_pin,  cfg.motor[i].ms2_pin, cfg.motor[i].ms3_pin,
        cfg.motor[i].reset_pin, cfg.motor[i].sleep_pin,
    };
    for (uint8_t p : pins) {
      if (isReservedPin(p, board)) return ConfigError::ReservedPin;
    }
  }
  if (isReservedPin(cfg.servo.pin, board)) return ConfigError::ReservedPin;
  if (cfg.servo.up_pos == 0 || cfg.servo.down_pos == 0) return ConfigError::InvalidParam;

  // Check duplicate pins (enable_pin may be shared between motor[0] and motor[1] as on CNC Shield v3).
  const uint8_t unique_pins[] = {
      cfg.motor[0].step_pin,
      cfg.motor[0].dir_pin,
      cfg.motor[1].step_pin,
      cfg.motor[1].dir_pin,
      cfg.servo.pin,
  };
  for (size_t i = 0; i < sizeof(unique_pins); ++i) {
    for (size_t j = i + 1; j < sizeof(unique_pins); ++j) {
      if (unique_pins[i] == unique_pins[j]) return ConfigError::DuplicatePin;
    }
    if (unique_pins[i] == cfg.motor[0].enable_pin ||
        unique_pins[i] == cfg.motor[1].enable_pin) {
      return ConfigError::DuplicatePin;
    }
  }
  return ConfigError::Ok;
}

inline MotionLimits toMotionLimits(const MachineConfig& cfg) {
  MotionLimits lim{};
  lim.max_speed_sps[0] = cfg.max_speed_sps[0];
  lim.max_speed_sps[1] = cfg.max_speed_sps[1];
  lim.max_accel_sps2[0] = cfg.max_accel_sps2[0];
  lim.max_accel_sps2[1] = cfg.max_accel_sps2[1];
  lim.junction_deviation_um = cfg.junction_deviation_um;
  return lim;
}

inline bool resolvePenUp(uint8_t sp_state, bool servo_inverted) {
  const bool official_up = (sp_state != 0);
  return servo_inverted ? !official_up : official_up;
}

inline int32_t scaleEbbSteps(int32_t ebb_steps, uint8_t microstepping, int32_t& error_acc) {
  const int64_t scaled =
      (static_cast<int64_t>(ebb_steps) * static_cast<int64_t>(microstepping)) +
      static_cast<int64_t>(error_acc);
  const int32_t out = static_cast<int32_t>(scaled / 16);
  error_acc = static_cast<int32_t>(scaled - static_cast<int64_t>(out) * 16);
  return out;
}

class ConfigManager {
 public:
  ConfigManager(BoardId board, ConfigStorage& storage)
      : board_(board), storage_(storage), active_(defaultConfig(board)) {}

  ConfigSource load() {
    PersistedConfigRecord rec{};
    if (!storage_.read(reinterpret_cast<uint8_t*>(&rec), sizeof(rec))) {
      active_ = defaultConfig(board_);
      source_ = ConfigSource::DefaultEmpty;
      return source_;
    }
    if (rec.magic != PersistedConfigRecord::kMagic ||
        rec.version != PersistedConfigRecord::kVersion) {
      // Uninitialized EEPROM (0xFF) reports DefaultEmpty; anything else is corrupt.
      const bool all_ff = (rec.magic == 0xFFFFFFFFu);
      active_ = defaultConfig(board_);
      source_ = all_ff ? ConfigSource::DefaultEmpty : ConfigSource::DefaultCorrupt;
      return source_;
    }
    const uint32_t expected =
        computeCrc32(reinterpret_cast<const uint8_t*>(&rec.config), sizeof(rec.config));
    if (rec.crc32 != expected || validateConfig(rec.config, board_) != ConfigError::Ok) {
      active_ = defaultConfig(board_);
      source_ = ConfigSource::DefaultCorrupt;
      return source_;
    }
    active_ = rec.config;
    source_ = ConfigSource::Stored;
    return source_;
  }

  ConfigError apply(const MachineConfig& next, bool persist) {
    const ConfigError err = validateConfig(next, board_);
    if (err != ConfigError::Ok) return err;
    if (persist) {
      PersistedConfigRecord rec{};
      rec.config = next;
      rec.crc32 =
          computeCrc32(reinterpret_cast<const uint8_t*>(&rec.config), sizeof(rec.config));
      if (!storage_.write(reinterpret_cast<const uint8_t*>(&rec), sizeof(rec))) {
        return ConfigError::StorageError;
      }
      source_ = ConfigSource::Stored;
    }
    active_ = next;
    return ConfigError::Ok;
  }

  bool reset(bool clear_storage = true) {
    active_ = defaultConfig(board_);
    source_ = ConfigSource::DefaultEmpty;
    return clear_storage ? storage_.erase() : true;
  }

  const MachineConfig& config() const { return active_; }
  ConfigSource source() const { return source_; }
  BoardId board() const { return board_; }

 private:
  BoardId board_;
  ConfigStorage& storage_;
  MachineConfig active_;
  ConfigSource source_ = ConfigSource::DefaultEmpty;
};

}  // namespace eieiai::core
