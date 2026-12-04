#pragma once

// eieiai device adapter — CANONICAL API (issue 009 red phase).
//
// Owns one `core::Machine`, applies accepted EBB commands to it, and emits the
// byte-exact eieiai response text. This is the layer between the pure parser
// (protocol/ebb/ebb_parser.hpp) and the portable machine model (core/).
//
// Contract sources (protocol/ebb-commands.md, eieiai column):
//   §2.1  — uniform framing: every response ends `\r\n`; data line (when the
//           command has one) precedes `OK\r\n`. The only response without an
//           `OK` is the version line (`v`/`V`, DEC3/DEC24). The only response
//           with no bytes at all is an empty line (the LF half of CRLF).
//   §2.2  — boot: pen up, motors disabled, positions zero. Boot query bytes
//           (DEC18): QP `1`, QG `10`, QM `QM,0,0,0,0`, QS `0,0`, QN `0`.
//   §2.8  — SM/SP/TP enqueue Move/Pen actions; handlers never block. ES is
//           immediate and queue-clearing (DEC2). Everything else is immediate
//           config/state/query.
//   §3.7  — QM: `QM,<cmd>,<m1>,<m2>,<fifo>\r\nOK\r\n`, where cmd/m1/m2/fifo
//           are 0/1 flags (cmd = an action is executing, m1/m2 = that action
//           is a Move with nonzero steps on the axis, fifo = the queue is not
//           empty).
//   §3.8  — QG: two uppercase hex digits, then `\r\nOK\r\n`. Bits: 7 RB5,
//           6 RB2, 5 PRG, 4 PEN (1 = up), 3 CMD, 2 MTR1, 1 MTR2, 0 FIFO.
//           eieiai has no RB5/RB2/PRG hardware, so those bits are always 0;
//           boot is `10`, a two-axis move with two queued moves is `1F`.
//   §3.9  — ES: five values `interrupted,fifo1,fifo2,rem1,rem2`, then OK
//           (DEC2/DEC22; motor power unchanged, pen raised).
//   §3.3/§3.4 — SP/TP are queued Pen actions; TP toggles the target of the
//           last *enqueued* pen action.
//   §3.5  — QP reflects the most recent STARTED pen action, never a queued one
//           (DEC14).
//   §4.1–§4.9 — QS/CS/NI/ND/SN/QN/SL/QL/QB are immediate; `EM` never zeroes
//           positions (DEC23), `CS` is the only zeroing primitive.
//   §5.3  — one uniform error line for unknown/missing/malformed/extra/
//           out-of-range: `unknown CMD\r\n` (DEC6). Never silence, never a
//           double line, never a silent clamp.
//
// Time: injected by the caller. `advanceTimeMs()` is the only clock driver and
// must not emit bytes (the fixture `@advance-time` contract). Command handlers
// service the machine at the current clock after enqueueing, so a command can
// start an action without the clock moving (matrix §2.8: ACK on enqueue).
//
// Portable-core rules: no heap, no String, fixed static buffers, never
// blocks.
//
// Explicitly NOT pinned here (open points for the orchestrator; the red suite
// does not assert them):
//   * the wire reply when the 16-action FIFO is full (§2.4 pins credits, not
//     rejection bytes);
//   * how ESTOP is cleared on the wire — v1 has no clear command, and §3.9
//     only says "ESTOP (or IDLE after clear)". The fixture corpus never sends
//     motion after `ES`, so the adapter must not invent a mapping yet.
//   * `SC,4`/`SC,5` boot values. They are stored here but never affect a wire
//     byte; DEC17 sources them from the JSON channel and DEC8 forbids relying
//     on defaults.

#include <stddef.h>
#include <stdint.h>

#include "core/config.hpp"
#include "core/job_control.hpp"
#include "core/machine.hpp"
#include "core/wifi_config.hpp"
#include "protocol/ebb/ebb_parser.hpp"
#include "protocol/json/json_channel.hpp"

#if defined(__AVR__)
#include <avr/pgmspace.h>
#define EIEIAI_PSTR(s) PSTR(s)
#define EIEIAI_STRCMP_P(s, p) strcmp_P((s), (p))
#else
#define EIEIAI_PSTR(s) (s)
#define EIEIAI_STRCMP_P(s, p) strcmp((s), (p))
#endif

namespace eieiai::protocol::eieiai {

/// Fixed-capacity response accumulator. Sized at 576 bytes so both EBB
/// replies and JSON management channel responses (`config.get` with motion
/// limits) fit cleanly without truncation.
struct Response {
#if defined(__AVR__)
  static constexpr uint16_t kCapacity = 576;
#else
  static constexpr uint16_t kCapacity = 768;
#endif

  char bytes[kCapacity] = {};
  uint16_t length = 0;

  void clear();
  bool empty() const;
  void appendChar(char c);
  void append(const char* text);
  void appendP(const char* progmem_text);
  void appendBytes(const uint8_t* data, uint16_t count);
};

/// The eieiai wire device. One instance represents one firmware session.
class EieiaiDevice {
 public:
  EieiaiDevice() = default;

  /// Restore the boot posture: fresh machine in IDLE (pen up, motors
  /// disabled, positions zero), parser reset, time zero, node/layer zero,
  /// queued pen target up. Called once before a fixture replay.
  void reset();

  /// Feed one received byte. When the byte completes a line, the exact
  /// response bytes are appended to `out` (which is NOT cleared). Incomplete
  /// lines and ignored empty lines append nothing.
  void feed(uint8_t byte, Response& out);

  /// Advance the injected device clock by `ms` milliseconds and service the
  /// machine. Emits no bytes. The fixture directive `@advance-time <ms>` maps
  /// directly onto this call.
  void advanceTimeMs(uint32_t ms);

  /// Last injected clock value, in milliseconds.
  uint32_t nowMs() const;

  /// Attach a persistent configuration manager (optional for pure-EBB tests).
  void attachConfig(::eieiai::core::ConfigManager* cfg) { cfg_ = cfg; }
  const ::eieiai::core::ConfigManager* config() const { return cfg_; }

  using WifiSaveCallback = void (*)(void* ctx);
  void attachWifi(::eieiai::core::WifiCredentials* wifi,
                  WifiSaveCallback save_cb = nullptr, void* ctx = nullptr,
                  const ::eieiai::core::WifiRuntimeStatus* rt = nullptr) {
    wifi_ = wifi;
    wifi_save_cb_ = save_cb;
    wifi_save_ctx_ = ctx;
    wifi_rt_ = rt;
  }

  void attachJobControl(::eieiai::core::JobControlState* job_ctrl,
                        const ::eieiai::core::JobStorageHooks* hooks = nullptr) {
    job_ctrl_ = job_ctrl;
    job_hooks_ = hooks;
  }

  void attachAccessControl(::eieiai::core::AccessControl* access) {
    access_ctrl_ = access;
  }

  void setActiveChannel(::eieiai::core::ClientChannel ch) { active_channel_ = ch; }
  void setInternalFeed(bool internal) { internal_feed_ = internal; }
  uint32_t takePendingBaudRate() {
    const uint32_t r = pending_baud_rate_;
    pending_baud_rate_ = 0;
    return r;
  }

  /// Read-only access to the machine model (tests / diagnostics).
  const ::eieiai::core::Machine& machine() const;

  /// Effective EBB servo positions (initialized from config with invert_dir,
  /// and updated live by SC,4 / SC,5).
  int32_t penUpPos() const { return pen_up_pos_; }
  int32_t penDownPos() const { return pen_down_pos_; }
  int32_t penUpRate() const { return pen_up_rate_; }
  int32_t penDownRate() const { return pen_down_rate_; }

 private:
  bool enqueueAction(const ::eieiai::core::Action& action);
  bool enqueuePen(bool pen_up, uint32_t duration_us);
  void handleCommand(const ::eieiai::protocol::ebb::Command& command, Response& out);
  void handleJsonLine(const char* line, Response& out);

  ::eieiai::protocol::ebb::EbbParser parser_{};
  ::eieiai::core::Machine machine_{};
  ::eieiai::core::ConfigManager* cfg_ = nullptr;
  uint32_t now_us_ = 0;
  int32_t pen_up_pos_ = 0;    // SC,4 — stored, never affects a wire byte
  int32_t pen_down_pos_ = 0;  // SC,5 — stored, never affects a wire byte
  int32_t pen_up_rate_ = 0;   // SC,11 — 0 = instant, >0 = ramp rate
  int32_t pen_down_rate_ = 0; // SC,12 — 0 = instant, >0 = ramp rate
  bool pen_target_up_ = true;  // target of the last ENQUEUED SP/TP, for TP
  uint32_t node_count_ = 0;
  uint8_t layer_ = 0;
  static constexpr uint16_t kMaxJsonLine =
#if defined(EIEIAI_TARGET_UNO)
      256;
#elif defined(EIEIAI_TARGET_ESP32)
      1280;
#else
      640;
#endif
  char json_buf_[kMaxJsonLine] = {};
  uint16_t json_len_ = 0;
  bool in_json_line_ = false;
  bool json_overlong_ = false;
  ::eieiai::core::WifiCredentials* wifi_ = nullptr;
  WifiSaveCallback wifi_save_cb_ = nullptr;
  void* wifi_save_ctx_ = nullptr;
  const ::eieiai::core::WifiRuntimeStatus* wifi_rt_ = nullptr;
  ::eieiai::core::JobControlState* job_ctrl_ = nullptr;
  const ::eieiai::core::JobStorageHooks* job_hooks_ = nullptr;
  ::eieiai::core::AccessControl* access_ctrl_ = nullptr;
  ::eieiai::core::ClientChannel active_channel_ = ::eieiai::core::ClientChannel::Usb;
  bool internal_feed_ = false;
  uint32_t pending_baud_rate_ = 0;
};

// ---------------------------------------------------------------------------
// GREEN implementation. Response plumbing plus the device behavior: accepted
// commands map onto `core::Machine`, queries format the exact eieiai bytes,
// and every parser error collapses to the one uniform error line.
// ---------------------------------------------------------------------------

namespace detail {

inline void appendUnsignedDecimal(Response& out, uint32_t value) {
  char digits[10];
  uint8_t count = 0;
  do {
    digits[count++] = static_cast<char>('0' + (value % 10u));
    value /= 10u;
  } while (value != 0);
  while (count > 0) out.appendChar(digits[--count]);
}

inline void appendSignedDecimal(Response& out, int32_t value) {
  if (value < 0) {
    out.appendChar('-');
    appendUnsignedDecimal(out, static_cast<uint32_t>(-static_cast<int64_t>(value)));
    return;
  }
  appendUnsignedDecimal(out, static_cast<uint32_t>(value));
}

inline void appendHexByte(Response& out, uint8_t value) {
  auto nibble = [](uint8_t n) -> char {
    return static_cast<char>(n < 10 ? ('0' + n) : ('A' + (n - 10)));
  };
  out.appendChar(nibble((value >> 4) & 0x0fu));
  out.appendChar(nibble(value & 0x0fu));
}

inline void appendPinJson(Response& out, uint8_t pin, ::eieiai::core::BoardId board) {
  out.appendChar('"');
  if (::eieiai::core::isI2soPin(pin)) {
    out.appendP(EIEIAI_PSTR("I2SO."));
    appendUnsignedDecimal(out, ::eieiai::core::i2soIndex(pin));
  } else if (board == ::eieiai::core::BoardId::MegaPi && pin >= 54 && pin <= 69) {
    out.appendChar('A');
    appendUnsignedDecimal(out, static_cast<uint32_t>(pin - 54));
  } else {
    out.appendChar('D');
    appendUnsignedDecimal(out, pin);
  }
  out.appendChar('"');
}

inline void appendMotorJson(Response& out, const ::eieiai::core::MotorConfig& m,
                            ::eieiai::core::BoardId board) {
  out.appendP(EIEIAI_PSTR("{\"stepsPerRev\":"));
  appendUnsignedDecimal(out, m.steps_per_rev);
  out.appendP(EIEIAI_PSTR(",\"microstepping\":"));
  appendUnsignedDecimal(out, m.microstepping);
  out.appendP(EIEIAI_PSTR(",\"invertDirection\":"));
  out.appendP(m.invert_dir ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
  out.appendP(EIEIAI_PSTR(",\"pins\":{\"step\":"));
  appendPinJson(out, m.step_pin, board);
  out.appendP(EIEIAI_PSTR(",\"dir\":"));
  appendPinJson(out, m.dir_pin, board);
  out.appendP(EIEIAI_PSTR(",\"enable\":"));
  appendPinJson(out, m.enable_pin, board);
  out.appendP(EIEIAI_PSTR("}}"));
}

}  // namespace detail

inline void Response::clear() {
  length = 0;
  bytes[0] = '\0';
}

inline bool Response::empty() const { return length == 0; }

inline void Response::appendChar(char c) {
  if (length + 1 < kCapacity) {
    bytes[length++] = c;
    bytes[length] = '\0';
  }
}

inline void Response::append(const char* text) {
  if (text == nullptr) return;
  for (uint16_t i = 0; text[i] != '\0'; ++i) appendChar(text[i]);
}

inline void Response::appendP(const char* progmem_text) {
  if (progmem_text == nullptr) return;
#if defined(__AVR__)
  for (uint16_t i = 0;; ++i) {
    const char c = static_cast<char>(pgm_read_byte(progmem_text + i));
    if (c == '\0') break;
    appendChar(c);
  }
#else
  append(progmem_text);
#endif
}

inline void Response::appendBytes(const uint8_t* data, uint16_t count) {
  if (data == nullptr) return;
  for (uint16_t i = 0; i < count; ++i) appendChar(static_cast<char>(data[i]));
}

inline void EieiaiDevice::reset() {
  parser_.reset();
  machine_ = ::eieiai::core::Machine{};
  machine_.bootComplete();
  now_us_ = 0;
  if (cfg_) {
    const auto& s = cfg_->config().servo;
    pen_up_pos_ = static_cast<int32_t>(s.invert_dir ? s.down_pos : s.up_pos);
    pen_down_pos_ = static_cast<int32_t>(s.invert_dir ? s.up_pos : s.down_pos);
  } else {
    pen_up_pos_ = 0;
    pen_down_pos_ = 0;
    pen_up_rate_ = 0;
    pen_down_rate_ = 0;
  }
  pen_target_up_ = true;
  node_count_ = 0;
  layer_ = 0;
  json_len_ = 0;
  in_json_line_ = false;
  json_overlong_ = false;
}

inline bool EieiaiDevice::enqueueAction(const ::eieiai::core::Action& action) {
  if (machine_.enqueue(action) != ::eieiai::core::EnqueueResult::Accepted) {
    return false;  // QueueFull / RejectedState (latched ESTOP) -> uniform error
  }
  // ACK on enqueue: start the action now if the machine is idle. This keeps
  // "first SM starts at t=0" true for the fixture clock.
  machine_.service(now_us_);
  return true;
}

inline bool EieiaiDevice::enqueuePen(bool pen_up, uint32_t duration_us) {
  ::eieiai::core::Action action{};
  action.type = ::eieiai::core::ActionType::Pen;
  action.pen_up = pen_up ? 1 : 0;
  action.duration_us = duration_us;
  return enqueueAction(action);
}

inline void EieiaiDevice::handleCommand(const ::eieiai::protocol::ebb::Command& command,
                                        Response& out) {
  using ::eieiai::core::Action;
  using ::eieiai::core::ActionType;
  using ::eieiai::protocol::ebb::CommandId;

  if (!internal_feed_) {
    const bool mutates_motion =
        command.id == CommandId::EnableMotors ||
        command.id == CommandId::StepperConfigure ||
        command.id == CommandId::SetPen ||
        command.id == CommandId::TogglePen ||
        command.id == CommandId::StepperMove ||
        command.id == CommandId::ClearSteps;
    if (mutates_motion) {
      if ((access_ctrl_ && !access_ctrl_->isAuthed(active_channel_)) ||
          (job_ctrl_ && job_ctrl_->isActive())) {
        out.appendP(EIEIAI_PSTR("unknown CMD\r\n"));
        return;
      }
    }
  }

  switch (command.id) {
    case CommandId::Version:
      out.appendP(EIEIAI_PSTR("EBBv13_and_above Protocol emulated by eieiai V0.1\r\n"));
      return;

    case CommandId::EnableMotors:
      machine_.setMotorsEnabled(command.args[0] != 0);
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::StepperConfigure:
      if (command.args[0] == 4) {
        pen_up_pos_ = command.args[1];
      } else if (command.args[0] == 5) {
        pen_down_pos_ = command.args[1];
      } else if (command.args[0] == 11) {
        pen_up_rate_ = command.args[1];
      } else if (command.args[0] == 12) {
        pen_down_rate_ = command.args[1];
      }
      // 6/7 are OK-ignored.
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::SetPen: {
      const bool up = command.args[0] != 0;
      const uint32_t duration =
          command.argc == 2 ? static_cast<uint32_t>(command.args[1]) * 1000u : 0u;
      if (!enqueuePen(up, duration)) {
        out.appendP(EIEIAI_PSTR("unknown CMD\r\n"));
        return;
      }
      pen_target_up_ = up;
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;
    }

    case CommandId::TogglePen: {
      const bool up = !pen_target_up_;
      const uint32_t duration =
          command.argc == 1 ? static_cast<uint32_t>(command.args[0]) * 1000u : 0u;
      if (!enqueuePen(up, duration)) {
        out.appendP(EIEIAI_PSTR("unknown CMD\r\n"));
        return;
      }
      pen_target_up_ = up;
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;
    }

    case CommandId::QueryPen:
      out.appendChar(machine_.penUp() ? '1' : '0');
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;

    case CommandId::StepperMove: {
      Action action{};
      action.type = ActionType::Move;
      uint32_t dur_us = static_cast<uint32_t>(command.args[0]) * 1000u;
      if (internal_feed_ && job_ctrl_ && job_ctrl_->speed_pct != 100u && dur_us > 0u) {
        uint64_t scaled = (static_cast<uint64_t>(dur_us) * 100u) / job_ctrl_->speed_pct;
        if (scaled < 1000u) scaled = 1000u;
        if (scaled > 100000000u) scaled = 100000000u;
        dur_us = static_cast<uint32_t>(scaled);
      }
      action.duration_us = dur_us;
      action.steps[0] = command.args[1];
      action.steps[1] = command.argc == 3 ? command.args[2] : 0;
      if (action.steps[0] == 0 && action.steps[1] == 0) {
        action.type = ActionType::Delay;  // zero-step SM = Delay (matrix §3.6)
      }
      if (!enqueueAction(action)) {
        out.appendP(EIEIAI_PSTR("unknown CMD\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;
    }

    case CommandId::QueryMotors:
      out.appendP(EIEIAI_PSTR("QM,"));
      out.appendChar(machine_.busy() ? '1' : '0');
      out.appendChar(',');
      out.appendChar(machine_.axisMoving(0) ? '1' : '0');
      out.appendChar(',');
      out.appendChar(machine_.axisMoving(1) ? '1' : '0');
      out.appendChar(',');
      out.appendChar(machine_.queueDepth() > 0 ? '1' : '0');
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;

    case CommandId::QueryGeneral: {
      uint8_t bits = 0;
      if (machine_.penUp()) bits |= 0x10;        // PEN
      if (machine_.busy()) bits |= 0x08;         // CMD
      if (machine_.axisMoving(0)) bits |= 0x04;  // MTR1
      if (machine_.axisMoving(1)) bits |= 0x02;  // MTR2
      if (machine_.queueDepth() > 0) bits |= 0x01;  // FIFO
      detail::appendHexByte(out, bits);
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;
    }

    case CommandId::QueryStepPosition:
      detail::appendSignedDecimal(out, machine_.positionSteps(0));
      out.appendChar(',');
      detail::appendSignedDecimal(out, machine_.positionSteps(1));
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;

    case CommandId::EmergencyStop: {
      if (job_ctrl_ && job_ctrl_->isActive()) {
        if (job_hooks_ && job_hooks_->abort_job) {
          job_hooks_->abort_job(job_hooks_->ctx);
        } else {
          job_ctrl_->abort();
        }
      }
      const ::eieiai::core::EstopReport report = machine_.emergencyStop();
      pen_target_up_ = true;  // ES raises the pen; the queued target follows
      out.appendChar(report.interrupted ? '1' : '0');
      out.appendChar(',');
      detail::appendSignedDecimal(out, report.fifo_steps[0]);
      out.appendChar(',');
      detail::appendSignedDecimal(out, report.fifo_steps[1]);
      out.appendChar(',');
      detail::appendSignedDecimal(out, report.rem_steps[0]);
      out.appendChar(',');
      detail::appendSignedDecimal(out, report.rem_steps[1]);
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;
    }

    case CommandId::ClearSteps:
      machine_.clearPosition();
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::SetNodeCount:
      node_count_ = command.unsigned_arg;
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::QueryNodeCount:
      detail::appendUnsignedDecimal(out, node_count_);
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;

    case CommandId::NodeIncrement:
      node_count_ += 1u;  // intended 32-bit wrap (DEC9)
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::NodeDecrement:
      node_count_ -= 1u;  // intended 32-bit wrap (DEC9)
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::SetLayer:
      layer_ = static_cast<uint8_t>(command.args[0]);
      out.appendP(EIEIAI_PSTR("OK\r\n"));
      return;

    case CommandId::QueryLayer:
      detail::appendUnsignedDecimal(out, layer_);
      out.appendP(EIEIAI_PSTR("\r\nOK\r\n"));
      return;

    case CommandId::QueryButton:
      out.appendP(EIEIAI_PSTR("0\r\nOK\r\n"));  // no PRG hardware in eieiai (DEC9)
      return;

    case CommandId::None:
      break;
  }
  out.appendP(EIEIAI_PSTR("unknown CMD\r\n"));
}

inline void EieiaiDevice::handleJsonLine(const char* line, Response& out) {
  using namespace ::eieiai::protocol::json;
  namespace jd = ::eieiai::protocol::json::detail;
  using ::eieiai::core::BoardId;
  using ::eieiai::core::ConfigError;
  using ::eieiai::core::MachineConfig;

  const size_t len = strlen(line);
  if (!jd::validateJsonSyntax(line)) {
    out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"unknown\",\"error\":\"malformed_json\"}\r\n"));
    return;
  }
  char cmd[24] = {};
  const char* cmd_val = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("cmd"));
  if (!cmd_val || !jd::readJsonString(cmd_val, cmd, sizeof(cmd))) {
    out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"unknown\",\"error\":\"missing_cmd\"}\r\n"));
    return;
  }

  const BoardId board = cfg_ ? cfg_->board() : BoardId::UnoCncV3;

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("hello")) == 0) {
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"hello\",\"protocol\":1,\"firmware\":\"eieiai-0.1.0\",\"board\":\""));
    out.appendP(JsonChannel::boardName(board));
    out.appendP(EIEIAI_PSTR("\",\"mcu\":\""));
    out.appendP(JsonChannel::mcuName(board));
    out.appendP(EIEIAI_PSTR("\",\"wifi\":"));
    out.appendP(::eieiai::core::supportsWifi(board) ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
    if (access_ctrl_) {
      out.appendP(EIEIAI_PSTR(",\"authRequired\":"));
      out.appendP(access_ctrl_->hasPassword() ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
    }
    out.appendP(EIEIAI_PSTR(",\"capabilities\":[\"json\",\"lookahead\",\"eeprom\",\"baud-115200\""));
    if (job_ctrl_ && job_ctrl_->storage_supported) {
      out.appendP(EIEIAI_PSTR(",\"job-storage\""));
    }
    out.appendP(EIEIAI_PSTR("]}\r\n"));
    return;
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("auth")) == 0) {
    if (!access_ctrl_) {
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"auth\"}\r\n"));
      return;
    }
    char pw[33] = {};
    const char* pw_val = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("password"));
    if (!pw_val || !jd::readJsonString(pw_val, pw, sizeof(pw)) ||
        !access_ctrl_->authenticate(active_channel_, pw)) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"auth\",\"error\":\"invalid_password\"}\r\n"));
      return;
    }
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"auth\"}\r\n"));
    return;
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("status")) == 0) {
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"status\",\"state\":\""));
    out.appendP(JsonChannel::stateName(machine_.state()));
    out.appendP(EIEIAI_PSTR("\",\"eggSteps\":"));
    ::eieiai::protocol::eieiai::detail::appendSignedDecimal(out, machine_.positionSteps(0));
    out.appendP(EIEIAI_PSTR(",\"armSteps\":"));
    ::eieiai::protocol::eieiai::detail::appendSignedDecimal(out, machine_.positionSteps(1));
    out.appendP(EIEIAI_PSTR(",\"queueDepth\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, machine_.queueDepth());
    out.appendP(EIEIAI_PSTR(",\"queueCap\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, ::eieiai::core::ActionQueue::kCapacity);
    out.appendP(EIEIAI_PSTR(",\"penDown\":"));
    out.appendP(machine_.penUp() ? EIEIAI_PSTR("false") : EIEIAI_PSTR("true"));
    out.appendP(EIEIAI_PSTR(",\"motorsEnabled\":"));
    out.appendP(machine_.motorsEnabled() ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
    if (wifi_rt_ && ::eieiai::core::supportsWifi(board)) {
      out.appendP(EIEIAI_PSTR(",\"wifiMode\":\""));
      out.append(::eieiai::core::wifiModeName(wifi_rt_->mode));
      out.appendP(EIEIAI_PSTR("\",\"ip\":\""));
      out.append(wifi_rt_->ip);
      out.appendChar('"');
    }
    if (job_ctrl_ && job_ctrl_->storage_supported) {
      out.appendP(EIEIAI_PSTR(",\"storageFreeBytes\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, job_ctrl_->storage_free);
      out.appendP(EIEIAI_PSTR(",\"storageTotalBytes\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, job_ctrl_->storage_total);
      out.appendP(EIEIAI_PSTR(",\"jobState\":\""));
      out.append(::eieiai::core::jobStateName(job_ctrl_->state));
      out.appendP(EIEIAI_PSTR("\",\"jobName\":\""));
      out.append(job_ctrl_->name);
      out.appendP(EIEIAI_PSTR("\",\"jobBytesDone\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, job_ctrl_->bytes_done);
      out.appendP(EIEIAI_PSTR(",\"jobBytesTotal\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, job_ctrl_->bytes_total);
      out.appendP(EIEIAI_PSTR(",\"speedPct\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, job_ctrl_->speed_pct);
    }
    out.appendP(EIEIAI_PSTR(",\"lastError\":null}\r\n"));
    return;
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("baud")) == 0) {
    int32_t rate = 0;
    const char* v = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("rate"));
    if (!v || !jd::readJsonInt(v, rate) || (rate != 9600 && rate != 115200)) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"baud\",\"error\":\"invalid_args\"}\r\n"));
      return;
    }
    pending_baud_rate_ = static_cast<uint32_t>(rate);
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"baud\",\"rate\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, pending_baud_rate_);
    out.appendP(EIEIAI_PSTR("}\r\n"));
    return;
  }

  auto requireAuth = [&]() -> bool {
    if (access_ctrl_ && !access_ctrl_->isAuthed(active_channel_)) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\""));
      out.append(cmd);
      out.appendP(EIEIAI_PSTR("\",\"error\":\"unauthorized\"}\r\n"));
      return false;
    }
    return true;
  };

  if (strncmp(cmd, "job.", 4) == 0) {
    if (!requireAuth()) return;
    if (!job_ctrl_ || !job_ctrl_->storage_supported || !job_hooks_) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\""));
      out.append(cmd);
      out.appendP(EIEIAI_PSTR("\",\"error\":\"unsupported\"}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.begin")) == 0) {
      if (job_ctrl_->isActive()) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.begin\",\"error\":\"plot_active\"}\r\n"));
        return;
      }
      char jname[48] = "job.ebb";
      if (const char* v = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("name"))) {
        if (!jd::readJsonString(v, jname, sizeof(jname))) {
          out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.begin\",\"error\":\"invalid_args\"}\r\n"));
          return;
        }
      }
      int32_t jsize = 0;
      if (const char* v = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("size"))) {
        if (!jd::readJsonInt(v, jsize) || jsize < 0) {
          out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.begin\",\"error\":\"invalid_args\"}\r\n"));
          return;
        }
      }
      if (!job_hooks_->begin_upload || !job_hooks_->begin_upload(job_hooks_->ctx, jname, static_cast<uint32_t>(jsize))) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.begin\",\"error\":\"storage_error\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.begin\"}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.chunk")) == 0) {
      if (job_ctrl_->isActive()) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.chunk\",\"error\":\"plot_active\"}\r\n"));
        return;
      }
      char chunk[512] = {};
      const char* v = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("data"));
      if (!v || !jd::readJsonString(v, chunk, sizeof(chunk))) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.chunk\",\"error\":\"invalid_args\"}\r\n"));
        return;
      }
      uint32_t written = 0;
      if (!job_hooks_->write_chunk || !job_hooks_->write_chunk(job_hooks_->ctx, chunk, static_cast<uint16_t>(strlen(chunk)), &written)) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.chunk\",\"error\":\"storage_error\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.chunk\",\"bytesWritten\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, written);
      out.appendP(EIEIAI_PSTR("}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.end")) == 0) {
      uint32_t total = 0;
      if (!job_hooks_->end_upload || !job_hooks_->end_upload(job_hooks_->ctx, &total)) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.end\",\"error\":\"storage_error\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.end\",\"size\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, total);
      out.appendP(EIEIAI_PSTR("}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.start")) == 0) {
      if (job_ctrl_->isActive()) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.start\",\"error\":\"plot_active\"}\r\n"));
        return;
      }
      if (!job_hooks_->start_job || !job_hooks_->start_job(job_hooks_->ctx)) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.start\",\"error\":\"no_job\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.start\"}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.pause")) == 0) {
      if (!job_hooks_->pause_job || !job_hooks_->pause_job(job_hooks_->ctx)) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.pause\",\"error\":\"not_running\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.pause\"}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.resume")) == 0) {
      if (!job_hooks_->resume_job || !job_hooks_->resume_job(job_hooks_->ctx)) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.resume\",\"error\":\"not_paused\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.resume\"}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.abort")) == 0) {
      if (job_hooks_->abort_job) job_hooks_->abort_job(job_hooks_->ctx);
      else job_ctrl_->abort();
      machine_.emergencyStop();
      pen_target_up_ = true;
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.abort\"}\r\n"));
      return;
    }
    if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("job.speed")) == 0) {
      int32_t pct = 100;
      const char* v = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("percent"));
      if (!v || !jd::readJsonInt(v, pct) || !job_ctrl_->setSpeedPct(pct)) {
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"job.speed\",\"error\":\"invalid_args\"}\r\n"));
        return;
      }
      out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"job.speed\",\"percent\":"));
      ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, job_ctrl_->speed_pct);
      out.appendP(EIEIAI_PSTR("}\r\n"));
      return;
    }
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("es.clear")) == 0) {
    if (machine_.state() == ::eieiai::core::MachineState::ESTOP) {
      machine_.clearEstop();
      pen_target_up_ = true;
    }
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"es.clear\",\"state\":\""));
    out.appendP(JsonChannel::stateName(machine_.state()));
    out.appendP(EIEIAI_PSTR("\"}\r\n"));
    return;
  }

  if (!cfg_) {
    out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\""));
    out.append(cmd);
    out.appendP(EIEIAI_PSTR("\",\"error\":\"no_config_storage\"}\r\n"));
    return;
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("config.get")) == 0) {
    const MachineConfig& c = cfg_->config();
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"config.get\",\"configSource\":\""));
    out.appendP(JsonChannel::sourceName(cfg_->source()));
    out.appendP(EIEIAI_PSTR("\",\"config\":{\"eggAxis\":\""));
    out.appendP(c.egg_axis == 1 ? EIEIAI_PSTR("motor2") : EIEIAI_PSTR("motor1"));
    out.appendP(EIEIAI_PSTR("\",\"motor1\":"));
    ::eieiai::protocol::eieiai::detail::appendMotorJson(out, c.motor[0], board);
    out.appendP(EIEIAI_PSTR(",\"motor2\":"));
    ::eieiai::protocol::eieiai::detail::appendMotorJson(out, c.motor[1], board);
    out.appendP(EIEIAI_PSTR(",\"servo\":{\"upPosition\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.servo.up_pos);
    out.appendP(EIEIAI_PSTR(",\"downPosition\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.servo.down_pos);
    out.appendP(EIEIAI_PSTR(",\"invertDirection\":"));
    out.appendP(c.servo.invert_dir ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
    out.appendP(EIEIAI_PSTR(",\"raiseDelayMs\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.servo.raise_delay_ms);
    out.appendP(EIEIAI_PSTR(",\"lowerDelayMs\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.servo.lower_delay_ms);
    out.appendP(EIEIAI_PSTR(",\"pin\":"));
    ::eieiai::protocol::eieiai::detail::appendPinJson(out, c.servo.pin, board);
    out.appendP(EIEIAI_PSTR("},\"motion\":{\"maxSpeedSps\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.max_speed_sps[0]);
    out.appendP(EIEIAI_PSTR(",\"maxAccelSps2\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.max_accel_sps2[0]);
    out.appendP(EIEIAI_PSTR(",\"junctionDeviation\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.junction_deviation_um);
    out.appendP(EIEIAI_PSTR("},\"safety\":{\"idleTimeoutMs\":"));
    ::eieiai::protocol::eieiai::detail::appendUnsignedDecimal(out, c.idle_timeout_ms);
    out.appendChar('}');
    if (wifi_ && ::eieiai::core::supportsWifi(board)) {
      auto appendEscaped = [&](const char* s) {
        out.appendChar('"');
        for (; s && *s; ++s) {
          if (*s == '"' || *s == '\\') out.appendChar('\\');
          out.appendChar(*s);
        }
        out.appendChar('"');
      };
      out.appendP(EIEIAI_PSTR(",\"wifi\":{\"enabled\":"));
      out.appendP(wifi_->enabled ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
      out.appendP(EIEIAI_PSTR(",\"hostname\":"));
      appendEscaped(wifi_->hostname);
      out.appendP(EIEIAI_PSTR(",\"apSsid\":"));
      appendEscaped(wifi_->ap_ssid);
      out.appendP(EIEIAI_PSTR(",\"apHasPassword\":"));
      out.appendP(wifi_->ap_password[0] != '\0' ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
      out.appendP(EIEIAI_PSTR(",\"ssid\":"));
      appendEscaped(wifi_->ssid);
      out.appendP(EIEIAI_PSTR(",\"hasPassword\":"));
      out.appendP(wifi_->password[0] != '\0' ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
      out.appendChar('}');
    }
    if (access_ctrl_) {
      out.appendP(EIEIAI_PSTR(",\"hasAccessPassword\":"));
      out.appendP(access_ctrl_->hasPassword() ? EIEIAI_PSTR("true") : EIEIAI_PSTR("false"));
    }
    out.appendP(EIEIAI_PSTR("}}\r\n"));
    return;
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("config.reset")) == 0) {
    if (!requireAuth()) return;
    if (job_ctrl_ && job_ctrl_->isActive()) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.reset\",\"error\":\"plot_active\"}\r\n"));
      return;
    }
    if (!machine_.canApplyConfig()) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.reset\",\"error\":\"busy\"}\r\n"));
      return;
    }
    cfg_->reset(true);
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"config.reset\",\"configSource\":\""));
    out.appendP(JsonChannel::sourceName(cfg_->source()));
    out.appendP(EIEIAI_PSTR("\"}\r\n"));
    return;
  }

  if (EIEIAI_STRCMP_P(cmd, EIEIAI_PSTR("config.set")) == 0) {
    if (!requireAuth()) return;
    if (job_ctrl_ && job_ctrl_->isActive()) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"plot_active\"}\r\n"));
      return;
    }
    if (!machine_.canApplyConfig()) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"busy\",\"detail\":\"must be IDLE\"}\r\n"));
      return;
    }
    bool persist = false;
    if (const char* pv = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("persist"))) {
      jd::readJsonBool(pv, persist);
    }
    const char* c_val = jd::findJsonKey(line, line + len, EIEIAI_JSON_PSTR("config"));
    const char* c_end = jd::findObjectEnd(c_val);
    if (!c_val || !c_end) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_config\",\"detail\":\"missing config object\"}\r\n"));
      return;
    }
    MachineConfig next = cfg_->config();
    if (const char* ax = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("eggAxis"))) {
      char ax_buf[12] = {};
      if (jd::readJsonString(ax, ax_buf, sizeof(ax_buf))) {
        next.egg_axis = (EIEIAI_STRCMP_P(ax_buf, EIEIAI_PSTR("motor2")) == 0) ? 1 : 0;
      }
    }
    if (const char* m1 = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("motor1"))) {
      if (const char* m1_end = jd::findObjectEnd(m1)) {
        jd::parseMotorPatch(m1, m1_end, board, next.motor[0]);
      }
    }
    if (const char* m2 = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("motor2"))) {
      if (const char* m2_end = jd::findObjectEnd(m2)) {
        jd::parseMotorPatch(m2, m2_end, board, next.motor[1]);
      }
    }
    if (const char* sv = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("servo"))) {
      if (const char* sv_end = jd::findObjectEnd(sv)) {
        int32_t iv = 0;
        bool bv = false;
        if (const char* v = jd::findJsonKey(sv, sv_end, EIEIAI_JSON_PSTR("upPosition"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) next.servo.up_pos = static_cast<uint16_t>(iv);
        }
        if (const char* v = jd::findJsonKey(sv, sv_end, EIEIAI_JSON_PSTR("downPosition"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) next.servo.down_pos = static_cast<uint16_t>(iv);
        }
        if (const char* v = jd::findJsonKey(sv, sv_end, EIEIAI_JSON_PSTR("invertDirection"))) {
          if (jd::readJsonBool(v, bv)) next.servo.invert_dir = bv;
        }
        if (const char* v = jd::findJsonKey(sv, sv_end, EIEIAI_JSON_PSTR("raiseDelayMs"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) next.servo.raise_delay_ms = static_cast<uint16_t>(iv);
        }
        if (const char* v = jd::findJsonKey(sv, sv_end, EIEIAI_JSON_PSTR("lowerDelayMs"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) next.servo.lower_delay_ms = static_cast<uint16_t>(iv);
        }
        if (const char* v = jd::findJsonKey(sv, sv_end, EIEIAI_JSON_PSTR("pin"))) {
          uint8_t pin = 0;
          if (jd::parsePinName(v, board, pin)) next.servo.pin = pin;
        }
      }
    }
    if (const char* mo = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("motion"))) {
      if (const char* mo_end = jd::findObjectEnd(mo)) {
        int32_t iv = 0;
        if (const char* v = jd::findJsonKey(mo, mo_end, EIEIAI_JSON_PSTR("maxSpeedSps"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) {
            next.max_speed_sps[0] = next.max_speed_sps[1] = static_cast<uint32_t>(iv);
          }
        }
        if (const char* v = jd::findJsonKey(mo, mo_end, EIEIAI_JSON_PSTR("maxAccelSps2"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) {
            next.max_accel_sps2[0] = next.max_accel_sps2[1] = static_cast<uint32_t>(iv);
          }
        }
      }
    }
    if (const char* sf = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("safety"))) {
      if (const char* sf_end = jd::findObjectEnd(sf)) {
        int32_t iv = 0;
        if (const char* v = jd::findJsonKey(sf, sf_end, EIEIAI_JSON_PSTR("idleTimeoutMs"))) {
          if (jd::readJsonInt(v, iv) && iv >= 0) next.idle_timeout_ms = static_cast<uint32_t>(iv);
        }
      }
    }

    ::eieiai::core::WifiCredentials next_wifi{};
    bool has_wifi_patch = false;
    if (const char* wf = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("wifi"))) {
      if (const char* wf_end = jd::findObjectEnd(wf)) {
        if (!wifi_ || !::eieiai::core::supportsWifi(board)) {
          out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"wifi_unsupported\"}\r\n"));
          return;
        }
        has_wifi_patch = true;
        next_wifi = *wifi_;
        bool en_v = next_wifi.enabled;
        if (const char* v = jd::findJsonKey(wf, wf_end, EIEIAI_JSON_PSTR("enabled"))) {
          if (jd::readJsonBool(v, en_v)) next_wifi.enabled = en_v;
        }
        char host_buf[33] = {};
        char ap_ssid_buf[33] = {};
        char ap_pass_buf[65] = {};
        char ssid_buf[33] = {};
        char pass_buf[65] = {};
        const char* host_ptr = next_wifi.hostname;
        const char* ap_ssid_ptr = next_wifi.ap_ssid;
        const char* ap_pass_ptr = next_wifi.ap_password;
        const char* ssid_ptr = next_wifi.ssid;
        const char* pass_ptr = next_wifi.password;
        if (const char* v = jd::findJsonKey(wf, wf_end, EIEIAI_JSON_PSTR("hostname"))) {
          if (!jd::readJsonString(v, host_buf, sizeof(host_buf))) {
            out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_wifi_config\"}\r\n"));
            return;
          }
          host_ptr = host_buf;
        }
        if (const char* v = jd::findJsonKey(wf, wf_end, EIEIAI_JSON_PSTR("apSsid"))) {
          if (!jd::readJsonString(v, ap_ssid_buf, sizeof(ap_ssid_buf))) {
            out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_wifi_config\"}\r\n"));
            return;
          }
          ap_ssid_ptr = ap_ssid_buf;
        }
        if (const char* v = jd::findJsonKey(wf, wf_end, EIEIAI_JSON_PSTR("apPassword"))) {
          if (!jd::readJsonString(v, ap_pass_buf, sizeof(ap_pass_buf))) {
            out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_wifi_config\"}\r\n"));
            return;
          }
          ap_pass_ptr = ap_pass_buf;
        }
        if (const char* v = jd::findJsonKey(wf, wf_end, EIEIAI_JSON_PSTR("ssid"))) {
          if (!jd::readJsonString(v, ssid_buf, sizeof(ssid_buf))) {
            out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_wifi_config\"}\r\n"));
            return;
          }
          ssid_ptr = ssid_buf;
        }
        if (const char* v = jd::findJsonKey(wf, wf_end, EIEIAI_JSON_PSTR("password"))) {
          if (!jd::readJsonString(v, pass_buf, sizeof(pass_buf))) {
            out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_wifi_config\"}\r\n"));
            return;
          }
          pass_ptr = pass_buf;
        }
        if (!::eieiai::core::setWifiApConfig(next_wifi, host_ptr, ap_ssid_ptr, ap_pass_ptr) ||
            !::eieiai::core::setWifiCredentials(next_wifi, ssid_ptr, pass_ptr)) {
          out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_wifi_config\"}\r\n"));
          return;
        }
      }
    }

    const ConfigError err = cfg_->apply(next, persist);
    if (err != ConfigError::Ok) {
      out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_config\"}\r\n"));
      return;
    }
    if (has_wifi_patch && wifi_) {
      *wifi_ = next_wifi;
      if (persist && wifi_save_cb_) {
        wifi_save_cb_(wifi_save_ctx_);
      }
    }
    if (access_ctrl_) {
      if (const char* apw = jd::findJsonKey(c_val, c_end, EIEIAI_JSON_PSTR("accessPassword"))) {
        char pw_buf[33] = {};
        if (!jd::readJsonString(apw, pw_buf, sizeof(pw_buf)) || !access_ctrl_->setPassword(pw_buf)) {
          out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"config.set\",\"error\":\"invalid_access_password\"}\r\n"));
          return;
        }
        if (persist && access_ctrl_->on_password_saved) {
          access_ctrl_->on_password_saved(access_ctrl_->save_ctx);
        }
      }
    }
    pen_up_pos_ = static_cast<int32_t>(next.servo.invert_dir ? next.servo.down_pos : next.servo.up_pos);
    pen_down_pos_ = static_cast<int32_t>(next.servo.invert_dir ? next.servo.up_pos : next.servo.down_pos);
    out.appendP(EIEIAI_PSTR("{\"ok\":true,\"cmd\":\"config.set\",\"persisted\":"));
    out.append(persist ? "true" : "false");
    out.appendP(EIEIAI_PSTR("}\r\n"));
    return;
  }

  out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\""));
  out.append(cmd);
  out.appendP(EIEIAI_PSTR("\",\"error\":\"unknown_cmd\"}\r\n"));
}

inline void EieiaiDevice::feed(uint8_t byte, Response& out) {
  if (!in_json_line_ && parser_.length() == 0 && byte == '{') {
    in_json_line_ = true;
    json_len_ = 0;
    json_overlong_ = false;
  }
  if (in_json_line_) {
    if (byte == '\r' || byte == '\n') {
      in_json_line_ = false;
      if (json_overlong_) {
        json_len_ = 0;
        json_overlong_ = false;
        out.appendP(EIEIAI_PSTR("{\"ok\":false,\"cmd\":\"unknown\",\"error\":\"line_too_long\"}\r\n"));
        return;
      }
      json_buf_[json_len_] = '\0';
      json_len_ = 0;
      handleJsonLine(json_buf_, out);
      return;
    }
    if (json_len_ + 1 < kMaxJsonLine) {
      json_buf_[json_len_++] = static_cast<char>(byte);
    } else {
      json_overlong_ = true;
    }
    return;
  }

  const ::eieiai::protocol::ebb::ParseResult result = parser_.feed(byte);
  switch (result.status) {
    case ::eieiai::protocol::ebb::ParseStatus::NeedMore:
    case ::eieiai::protocol::ebb::ParseStatus::Ignored:
      return;  // no bytes for an incomplete line or the LF half of CRLF
    case ::eieiai::protocol::ebb::ParseStatus::Ok:
      handleCommand(result.command, out);
      return;
    default:
      out.appendP(EIEIAI_PSTR("unknown CMD\r\n"));  // one uniform error line (DEC6)
      return;
  }
}

inline void EieiaiDevice::advanceTimeMs(uint32_t ms) {
  now_us_ += ms * 1000u;
  machine_.service(now_us_);
  // The clock is the only driver and this call emits no bytes: the fixture
  // directive `@advance-time <ms>` maps directly here.
}

inline uint32_t EieiaiDevice::nowMs() const { return now_us_ / 1000u; }

inline const ::eieiai::core::Machine& EieiaiDevice::machine() const {
  return machine_;
}

}  // namespace eieiai::protocol::eieiai
