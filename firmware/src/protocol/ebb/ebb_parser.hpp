#pragma once

// EBB wire-subset line parser — CANONICAL API (issue 009 red phase).
//
// This layer is pure: bytes in, a typed command or a documented error class
// out. It performs no I/O, owns no response strings and never touches the
// machine model. The device adapter in protocol/eieiai/ maps the result onto
// `core::Machine` and formats the wire reply.
//
// Contract sources (protocol/ebb-commands.md):
//   §2.1  — eieiai framing: case-insensitive, CR or LF accepted (CRLF works
//           because the trailing LF is an ignored empty line), uniform `\r\n`
//           responses (DEC1).
//   §2.1  — 63 printable characters per line (DEC16); a 64th character makes
//           the whole line overlong. Overlong lines are discarded through the
//           line terminator, flagged once, and the parser recovers cleanly on
//           the next line. A truncated line is never parsed or executed.
//   §3    — per-command accepted forms and ranges used by the pure validator.
//   §5.3  — DEC6: unknown commands, missing/malformed/extra arguments and
//           out-of-range values are all distinguishable here; the adapter
//           collapses them onto the one uniform `unknown CMD\r\n` error line.
//
// Portable-core rules (AGENTS.md): <stdint.h>/<stddef.h> only, no heap, no
// String, fixed static storage, never blocks. The green implementation must
// use strtol/strtoul-style validation (never 16-bit atoi), and must not
// allocate.
//
// Error classification (normative for this API):
//   UnknownCommand    — the command token is not one of the registered v1
//                       commands. Later-tier commands (XM, SE, PO, CU, HM, LM,
//                       LT) are intentionally NOT registered (matrix §1.2).
//   MalformedArgument — registered command with the wrong argument count, an
//                       empty or non-numeric token, trailing token garbage, a
//                       byte outside the token alphabet (control, space, DEL,
//                       non-ASCII), or an SC parameter outside the accepted
//                       set {4,5,6,7,11,12} (matrix §3.2b, DEC8).
//   OutOfRange        — a syntactically numeric argument outside the
//                       command's pinned range, including int32 overflow /
//                       underflow (strtol ERANGE) and the per-command bounds
//                       in §3.2–§3.6 (EM 0–5 + matched pairs DEC21, SC value
//                       ranges DEC15, SM 1–65535 ms / ±16777215 DEC5,
//                       SP/TP 1–65535 ms DEC20, SN u32 DEC9, SL 0–127
//                       DEC10). Classification is syntax-first: a negative
//                       number for an unsigned-range slot is OutOfRange, not
//                       MalformedArgument.
//   LineTooLong       — returned ONCE at the terminating byte after the line
//                       was discarded. The next feed() starts a fresh line.
//   Ignored           — empty/blank line (e.g. the LF half of CRLF). No
//                       response is generated.
//   NeedMore          — no terminator yet; keep feeding.
//   Ok                — a fully validated command; `command` is populated.
//
// Explicitly NOT pinned here (open points for the orchestrator; nothing in
// the matrix or the frozen fixtures decides them, so the red suite does not
// assert them):
//   * SC,6 / SC,7 accepted value range — the fixtures only exercise value 1;
//     the matrix pins only the accepted *parameter* set, not ranges for 6/7.
//     The green phase applies the SC,11/12 window (0..65535) to both.
//   * whether surrounding whitespace is stripped (matrix §2.1 says no
//     whitespace inside a command; nothing says a space is ignored). The
//     green phase does not strip: space/tab are outside the token alphabet
//     and therefore MalformedArgument.
//   * the wire reply when the 16-action FIFO is full (matrix §2.4 pins
//     credits, not the rejection bytes).

#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

namespace eieiai::protocol::ebb {

/// Registered v1 eieiai command identifiers. `None` is only the default value
/// of an incomplete/failed result.
enum class CommandId : uint8_t {
  None = 0,
  Version,             // v / V
  EnableMotors,        // EM
  StepperConfigure,    // SC
  SetPen,              // SP
  TogglePen,           // TP
  QueryPen,            // QP
  StepperMove,         // SM
  QueryMotors,         // QM
  QueryGeneral,        // QG
  QueryStepPosition,   // QS
  EmergencyStop,       // ES
  ClearSteps,          // CS
  SetNodeCount,        // SN
  QueryNodeCount,      // QN
  NodeIncrement,       // NI
  NodeDecrement,       // ND
  SetLayer,            // SL
  QueryLayer,          // QL
  QueryButton,         // QB
};

/// Result of feeding one byte. See the classification table above.
enum class ParseStatus : uint8_t {
  NeedMore = 0,
  Ok,
  Ignored,
  UnknownCommand,
  MalformedArgument,
  OutOfRange,
  LineTooLong,
};

/// A validated command. The meaning of the argument slots is per command:
///   Version/Query*/ES/CS/NI/ND/QB : argc 0
///   EM       : argc 1 or 2, args[i] in 0..5, argc 2 requires equal values
///              (DEC11 + DEC21)
///   SC       : argc 2, args[0] in {4,5,6,7,11,12}, args[1] validated per
///              param (4/5: 1..65535, 11/12: 0..65535, DEC15)
///   SP       : argc 1 or 2, args[0] in 0..1, optional args[1] is duration ms
///   TP       : argc 0 or 1, optional args[0] is duration ms
///   SM       : argc 2 or 3, args[0] duration ms, args[1..2] signed steps
///   SL       : argc 1, args[0] in 0..127
///   SN       : argc 1, the value is in `unsigned_arg` (u32; it does not fit
///              a signed int32 at the top of its range)
/// All validation happens before ParseStatus::Ok is returned.
struct Command {
  CommandId id = CommandId::None;
  uint8_t argc = 0;
  int32_t args[3] = {0, 0, 0};
  uint32_t unsigned_arg = 0;  // SetNodeCount only
};

struct ParseResult {
  ParseStatus status = ParseStatus::NeedMore;
  Command command{};

  bool ok() const { return status == ParseStatus::Ok; }
};

/// Fixed-buffer, byte-at-a-time line parser. One instance owns one line at a
/// time; reset() returns it to its initial state (also used after errors).
class EbbParser {
 public:
  /// Maximum number of printable characters per line, excluding the CR/LF
  /// terminator. DEC16 / matrix §2.1.
  static constexpr uint8_t kMaxLineLength = 63;

  /// Maximum numeric argument slots in a v1 command (SM is the widest).
  static constexpr uint8_t kMaxArgs = 3;

  /// Discard any partial line and return to the initial state.
  void reset();

  /// Feed exactly one byte. The returned result describes the line at its
  /// terminator (CR or LF); intermediate bytes return NeedMore.
  ParseResult feed(uint8_t byte);

  uint8_t length() const { return length_; }

 private:
  char line_[kMaxLineLength + 1] = {};  // one line, NUL-terminated at parse time
  uint8_t length_ = 0;                  // stored printable bytes (<= 63)
  bool overlong_ = false;               // a 64th byte arrived; discard the line
  bool invalid_ = false;                // a byte outside the token alphabet arrived
};

// ---------------------------------------------------------------------------
// GREEN implementation. The parser is pure: it validates the whole line and
// never touches the machine model or I/O. Numeric conversion uses strtol /
// strtoul (never atoi) and validates the full token, including ERANGE.
// ---------------------------------------------------------------------------

namespace detail {

inline char upperAscii(char c) {
  return (c >= 'a' && c <= 'z') ? static_cast<char>(c - 'a' + 'A') : c;
}

/// Map a command token (case-insensitive) onto its CommandId. `None` means the
/// token is not one of the registered v1 commands.
inline CommandId matchCommand(const char* token) {
  if (token == nullptr || token[0] == '\0') return CommandId::None;
  const char c0 = upperAscii(token[0]);
  if (token[1] == '\0') {
    return c0 == 'V' ? CommandId::Version : CommandId::None;
  }
  if (token[2] != '\0') return CommandId::None;
  const char c1 = upperAscii(token[1]);
  if (c0 == 'E' && c1 == 'M') return CommandId::EnableMotors;
  if (c0 == 'S' && c1 == 'C') return CommandId::StepperConfigure;
  if (c0 == 'S' && c1 == 'P') return CommandId::SetPen;
  if (c0 == 'T' && c1 == 'P') return CommandId::TogglePen;
  if (c0 == 'Q' && c1 == 'P') return CommandId::QueryPen;
  if (c0 == 'S' && c1 == 'M') return CommandId::StepperMove;
  if (c0 == 'Q' && c1 == 'M') return CommandId::QueryMotors;
  if (c0 == 'Q' && c1 == 'G') return CommandId::QueryGeneral;
  if (c0 == 'Q' && c1 == 'S') return CommandId::QueryStepPosition;
  if (c0 == 'E' && c1 == 'S') return CommandId::EmergencyStop;
  if (c0 == 'C' && c1 == 'S') return CommandId::ClearSteps;
  if (c0 == 'S' && c1 == 'N') return CommandId::SetNodeCount;
  if (c0 == 'Q' && c1 == 'N') return CommandId::QueryNodeCount;
  if (c0 == 'N' && c1 == 'I') return CommandId::NodeIncrement;
  if (c0 == 'N' && c1 == 'D') return CommandId::NodeDecrement;
  if (c0 == 'S' && c1 == 'L') return CommandId::SetLayer;
  if (c0 == 'Q' && c1 == 'L') return CommandId::QueryLayer;
  if (c0 == 'Q' && c1 == 'B') return CommandId::QueryButton;
  return CommandId::None;
}

/// Strict signed decimal: the whole token must be consumed and fit int32.
/// Syntax errors are MalformedArgument; numeric overflow is OutOfRange
/// (syntax-first classification).
inline bool parseSignedToken(const char* token, int32_t& out, ParseStatus& error) {
  if (token == nullptr || token[0] == '\0') {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  errno = 0;
  char* end = nullptr;
  const long value = strtol(token, &end, 10);
  if (end == token) {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  if (errno == ERANGE) {
    error = ParseStatus::OutOfRange;
    return false;
  }
  if (end == nullptr || *end != '\0') {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  if (value < static_cast<long>(INT32_MIN) || value > static_cast<long>(INT32_MAX)) {
    error = ParseStatus::OutOfRange;
    return false;
  }
  out = static_cast<int32_t>(value);
  return true;
}

/// Strict unsigned decimal for SN. A negative numeric token is OutOfRange,
/// not Malformed (syntax-first), and the full u32 range is accepted even on
/// platforms where `long` is signed 32-bit (strtoul).
inline bool parseUnsignedToken(const char* token, uint32_t& out, ParseStatus& error) {
  if (token == nullptr || token[0] == '\0') {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  const char* digits = token;
  bool negative = false;
  if (*digits == '+' || *digits == '-') {
    negative = (*digits == '-');
    ++digits;
  }
  if (*digits == '\0') {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  for (const char* p = digits; *p != '\0'; ++p) {
    if (*p < '0' || *p > '9') {
      error = ParseStatus::MalformedArgument;
      return false;
    }
  }
  if (negative) {
    error = ParseStatus::OutOfRange;
    return false;
  }
  errno = 0;
  char* end = nullptr;
  const unsigned long value = strtoul(token, &end, 10);
  if (end == token) {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  if (errno == ERANGE) {
    error = ParseStatus::OutOfRange;
    return false;
  }
  if (end == nullptr || *end != '\0') {
    error = ParseStatus::MalformedArgument;
    return false;
  }
  if (value > static_cast<unsigned long>(UINT32_MAX)) {
    error = ParseStatus::OutOfRange;
    return false;
  }
  out = static_cast<uint32_t>(value);
  return true;
}

/// Validate a registered command's argument vector and populate `out`.
/// Arity wins over numeric parsing: an extra/missing argument is Malformed
/// even when the remaining tokens are valid numbers.
inline ParseStatus validateCommand(CommandId id, char* const* args, uint8_t argc,
                                   Command& out) {
  out = Command{};
  out.id = id;
  out.argc = argc;
  ParseStatus error = ParseStatus::Ok;

  switch (id) {
    case CommandId::Version:
    case CommandId::QueryPen:
    case CommandId::QueryMotors:
    case CommandId::QueryGeneral:
    case CommandId::QueryStepPosition:
    case CommandId::EmergencyStop:
    case CommandId::ClearSteps:
    case CommandId::QueryNodeCount:
    case CommandId::QueryButton:
    case CommandId::NodeIncrement:
    case CommandId::NodeDecrement:
    case CommandId::QueryLayer:
      return argc == 0 ? ParseStatus::Ok : ParseStatus::MalformedArgument;

    case CommandId::EnableMotors: {
      if (argc != 1 && argc != 2) return ParseStatus::MalformedArgument;
      int32_t first = 0;
      if (!parseSignedToken(args[0], first, error)) return error;
      if (first < 0 || first > 5) return ParseStatus::OutOfRange;
      if (argc == 2) {
        int32_t second = 0;
        if (!parseSignedToken(args[1], second, error)) return error;
        if (second < 0 || second > 5) return ParseStatus::OutOfRange;
        if (first != second) return ParseStatus::MalformedArgument;  // DEC21
        out.args[1] = second;
      }
      out.args[0] = first;
      return ParseStatus::Ok;
    }

    case CommandId::StepperConfigure: {
      if (argc != 2) return ParseStatus::MalformedArgument;
      int32_t param = 0;
      if (!parseSignedToken(args[0], param, error)) return error;
      bool accepted = param == 4 || param == 5 || param == 6 || param == 7 ||
                      param == 11 || param == 12;
      if (!accepted) return ParseStatus::MalformedArgument;  // DEC8
      int32_t value = 0;
      if (!parseSignedToken(args[1], value, error)) return error;
      const int32_t low = (param == 4 || param == 5) ? 1 : 0;  // DEC15
      if (value < low || value > 65535) return ParseStatus::OutOfRange;
      out.args[0] = param;
      out.args[1] = value;
      return ParseStatus::Ok;
    }

    case CommandId::SetPen: {
      if (argc != 1 && argc != 2) return ParseStatus::MalformedArgument;
      int32_t state = 0;
      if (!parseSignedToken(args[0], state, error)) return error;
      if (state != 0 && state != 1) return ParseStatus::OutOfRange;
      out.args[0] = state;
      if (argc == 2) {
        int32_t duration = 0;
        if (!parseSignedToken(args[1], duration, error)) return error;
        if (duration < 1 || duration > 65535) return ParseStatus::OutOfRange;  // DEC20
        out.args[1] = duration;
      }
      return ParseStatus::Ok;
    }

    case CommandId::TogglePen: {
      if (argc > 1) return ParseStatus::MalformedArgument;
      if (argc == 1) {
        int32_t duration = 0;
        if (!parseSignedToken(args[0], duration, error)) return error;
        if (duration < 1 || duration > 65535) return ParseStatus::OutOfRange;  // DEC20
        out.args[0] = duration;
      }
      return ParseStatus::Ok;
    }

    case CommandId::StepperMove: {
      if (argc != 2 && argc != 3) return ParseStatus::MalformedArgument;
      int32_t duration = 0;
      if (!parseSignedToken(args[0], duration, error)) return error;
      if (duration < 1 || duration > 65535) return ParseStatus::OutOfRange;  // DEC5
      int32_t steps1 = 0;
      if (!parseSignedToken(args[1], steps1, error)) return error;
      if (steps1 < -16777215 || steps1 > 16777215) return ParseStatus::OutOfRange;
      out.args[0] = duration;
      out.args[1] = steps1;
      if (argc == 3) {
        int32_t steps2 = 0;
        if (!parseSignedToken(args[2], steps2, error)) return error;
        if (steps2 < -16777215 || steps2 > 16777215) return ParseStatus::OutOfRange;
        out.args[2] = steps2;
      }
      return ParseStatus::Ok;
    }

    case CommandId::SetNodeCount: {
      if (argc != 1) return ParseStatus::MalformedArgument;
      uint32_t value = 0;
      if (!parseUnsignedToken(args[0], value, error)) return error;
      out.unsigned_arg = value;
      return ParseStatus::Ok;
    }

    case CommandId::SetLayer: {
      if (argc != 1) return ParseStatus::MalformedArgument;
      int32_t value = 0;
      if (!parseSignedToken(args[0], value, error)) return error;
      if (value < 0 || value > 127) return ParseStatus::OutOfRange;  // DEC10
      out.args[0] = value;
      return ParseStatus::Ok;
    }

    case CommandId::None:
      break;
  }
  return ParseStatus::UnknownCommand;
}

}  // namespace detail

inline void EbbParser::reset() {
  length_ = 0;
  overlong_ = false;
  invalid_ = false;
}

inline ParseResult EbbParser::feed(uint8_t byte) {
  ParseResult result;  // NeedMore

  if (byte == '\r' || byte == '\n') {
    if (overlong_) {
      reset();
      result.status = ParseStatus::LineTooLong;
      return result;
    }
    if (invalid_) {
      reset();
      result.status = ParseStatus::MalformedArgument;
      return result;
    }
    if (length_ == 0) {
      reset();
      result.status = ParseStatus::Ignored;  // empty line, e.g. the LF half of CRLF
      return result;
    }

    line_[length_] = '\0';
    char* tokens[5] = {};  // command + up to 4 args (enough to flag extras)
    uint8_t token_count = 1;
    tokens[0] = line_;
    for (uint8_t i = 0; i < length_; ++i) {
      if (line_[i] != ',') continue;
      line_[i] = '\0';
      if (token_count < 5) tokens[token_count++] = &line_[i + 1];
    }

    const uint8_t argc = static_cast<uint8_t>(token_count - 1);
    const CommandId id = detail::matchCommand(tokens[0]);
    reset();
    if (id == CommandId::None) {
      result.status = ParseStatus::UnknownCommand;
      return result;
    }
    result.status = detail::validateCommand(id, tokens + 1, argc, result.command);
    return result;
  }

  // The token alphabet is printable ASCII minus space (0x21..0x7e). A
  // control byte, a space/tab, DEL or a non-ASCII byte poisons the line; it
  // is never executed, even if a command token precedes it.
  if (byte < 0x21 || byte > 0x7e) {
    invalid_ = true;
    return result;
  }

  if (length_ < kMaxLineLength) {
    line_[length_++] = static_cast<char>(byte);
  } else {
    overlong_ = true;  // 64th byte: discard the line through the terminator
  }
  return result;
}

}  // namespace eieiai::protocol::ebb
