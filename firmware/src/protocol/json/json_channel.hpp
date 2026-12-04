#pragma once

// Zero-heap JSON management channel parser & formatter (issues 002, 013, 051).
// Portable-core rules: <stdint.h>/<stddef.h>/<stdlib.h>/<string.h> only, no Arduino/heap.

#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "core/config.hpp"
#include "core/machine.hpp"

namespace eieiai::protocol::json {

namespace detail {

inline void skipWs(const char*& p) {
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') ++p;
}

#if defined(__AVR__)
#include <avr/pgmspace.h>
#define EIEIAI_JSON_PSTR(s) PSTR(s)
inline bool matchKeyP(const char* p, const char* key_p) {
  const size_t klen = strlen_P(key_p);
  return strncmp_P(p, key_p, klen) == 0 && p[klen] == '"';
}
inline size_t strlenP(const char* s) { return strlen_P(s); }
#else
#define EIEIAI_JSON_PSTR(s) (s)
inline bool matchKeyP(const char* p, const char* key_p) {
  const size_t klen = strlen(key_p);
  return strncmp(p, key_p, klen) == 0 && p[klen] == '"';
}
inline size_t strlenP(const char* s) { return strlen(s); }
#endif

/// Finds a JSON key inside `[obj_start, obj_end)` at nesting depth 0 relative to `obj_start`.
/// Returns pointer to the value token (after `:`), or nullptr if not found.
inline const char* findJsonKey(const char* obj_start, const char* obj_end, const char* key) {
  const char* p = obj_start;
  skipWs(p);
  if (*p != '{') return nullptr;
  ++p;
  int depth = 0;
  bool in_str = false;
  while (p < obj_end && *p != '\0') {
    if (in_str) {
      if (*p == '\\' && (p + 1) < obj_end) {
        p += 2;
        continue;
      }
      if (*p == '"') in_str = false;
      ++p;
      continue;
    }
    if (*p == '"') {
      if (depth == 0 && matchKeyP(p + 1, key)) {
        const char* q = p + 1 + strlenP(key) + 1;
        skipWs(q);
        if (*q == ':') {
          ++q;
          skipWs(q);
          return q;
        }
      }
      in_str = true;
      ++p;
      continue;
    }
    if (*p == '{' || *p == '[') ++depth;
    else if (*p == '}' || *p == ']') {
      if (depth == 0) return nullptr;
      --depth;
    }
    ++p;
  }
  return nullptr;
}

/// Find the matching closing `}` for an object starting at `obj_start` (`*obj_start == '{'`).
inline const char* findObjectEnd(const char* obj_start) {
  if (!obj_start || *obj_start != '{') return nullptr;
  const char* p = obj_start + 1;
  int depth = 1;
  bool in_str = false;
  while (*p != '\0') {
    if (in_str) {
      if (*p == '\\' && *(p + 1) != '\0') {
        p += 2;
        continue;
      }
      if (*p == '"') in_str = false;
      ++p;
      continue;
    }
    if (*p == '"') in_str = true;
    else if (*p == '{') ++depth;
    else if (*p == '}') {
      --depth;
      if (depth == 0) return p + 1;
    }
    ++p;
  }
  return nullptr;
}

inline bool readJsonString(const char* val, char* out, size_t cap) {
  if (!val || *val != '"') return false;
  ++val;
  size_t i = 0;
  while (*val != '\0' && *val != '"') {
    char ch = *val;
    if (ch == '\\' && *(val + 1) != '\0') {
      ++val;
      switch (*val) {
        case 'n': ch = '\n'; break;
        case 'r': ch = '\r'; break;
        case 't': ch = '\t'; break;
        default: ch = *val; break;
      }
    }
    if (i + 1 < cap) out[i++] = ch;
    ++val;
  }
  if (*val != '"') return false;
  out[i] = '\0';
  return true;
}

inline bool readJsonBool(const char* val, bool& out) {
  if (!val) return false;
  if (strncmp(val, "true", 4) == 0) {
    out = true;
    return true;
  }
  if (strncmp(val, "false", 5) == 0) {
    out = false;
    return true;
  }
  return false;
}

inline bool readJsonInt(const char* val, int32_t& out) {
  if (!val) return false;
  if (*val != '-' && (*val < '0' || *val > '9')) return false;
  errno = 0;
  char* end = nullptr;
  const long v = strtol(val, &end, 10);
  if (end == val || errno == ERANGE) return false;
  out = static_cast<int32_t>(v);
  return true;
}

/// Parse pin string like "D2", "12", "A6" -> pin number (MegaPi A6 = 60, Uno A0 = 14).
inline bool parsePinName(const char* val, ::eieiai::core::BoardId board, uint8_t& out) {
  char buf[12] = {};
  if (!readJsonString(val, buf, sizeof(buf))) return false;
  if (::eieiai::core::hasI2so(board) &&
      (buf[0] == 'I' || buf[0] == 'i') && buf[1] == '2' &&
      (buf[2] == 'S' || buf[2] == 's') && (buf[3] == 'O' || buf[3] == 'o') &&
      buf[4] == '.') {
    int32_t n = 0;
    if (!readJsonInt(buf + 5, n) || n < 0 || n > 31) return false;
    out = ::eieiai::core::i2soPin(static_cast<uint8_t>(n));
    return true;
  }
  if (buf[0] == 'D' || buf[0] == 'd') {
    int32_t n = 0;
    if (!readJsonInt(buf + 1, n) || n < 0 || n > 69) return false;
    out = static_cast<uint8_t>(n);
    return true;
  }
  if (buf[0] == 'A' || buf[0] == 'a') {
    int32_t n = 0;
    if (!readJsonInt(buf + 1, n) || n < 0 || n > 15) return false;
    const uint8_t base = (board == ::eieiai::core::BoardId::MegaPi) ? 54 : 14;
    out = static_cast<uint8_t>(base + n);
    return true;
  }
  int32_t n = 0;
  if (!readJsonInt(buf, n) || n < 0 || n > 69) return false;
  out = static_cast<uint8_t>(n);
  return true;
}

inline bool validateJsonSyntax(const char* s) {
  int depth = 0;
  bool in_str = false;
  for (const char* p = s; *p != '\0'; ++p) {
    if (in_str) {
      if (*p == '\\' && *(p + 1) != '\0') {
        ++p;
        continue;
      }
      if (*p == '"') in_str = false;
      continue;
    }
    if (*p == '"') in_str = true;
    else if (*p == '{' || *p == '[') ++depth;
    else if (*p == '}' || *p == ']') {
      --depth;
      if (depth < 0) return false;
    }
  }
  return !in_str && depth == 0;
}

inline void parseMotorPatch(const char* obj, const char* obj_end,
                            ::eieiai::core::BoardId board,
                            ::eieiai::core::MotorConfig& m) {
  int32_t iv = 0;
  bool bv = false;
  if (const char* v = findJsonKey(obj, obj_end, EIEIAI_JSON_PSTR("stepsPerRev"))) {
    if (readJsonInt(v, iv)) m.steps_per_rev = static_cast<uint16_t>(iv < 0 ? 0 : iv);
  }
  if (const char* v = findJsonKey(obj, obj_end, EIEIAI_JSON_PSTR("microstepping"))) {
    if (readJsonInt(v, iv)) m.microstepping = static_cast<uint8_t>(iv < 0 ? 0 : iv);
  }
  if (const char* v = findJsonKey(obj, obj_end, EIEIAI_JSON_PSTR("invertDirection"))) {
    if (readJsonBool(v, bv)) m.invert_dir = bv;
  }
  if (const char* p_val = findJsonKey(obj, obj_end, EIEIAI_JSON_PSTR("pins"))) {
    if (const char* p_end = findObjectEnd(p_val)) {
      uint8_t pin = 0;
      if (const char* s = findJsonKey(p_val, p_end, EIEIAI_JSON_PSTR("step"))) {
        if (parsePinName(s, board, pin)) m.step_pin = pin;
      }
      if (const char* d = findJsonKey(p_val, p_end, EIEIAI_JSON_PSTR("dir"))) {
        if (parsePinName(d, board, pin)) m.dir_pin = pin;
      }
      if (const char* e = findJsonKey(p_val, p_end, EIEIAI_JSON_PSTR("enable"))) {
        if (parsePinName(e, board, pin)) m.enable_pin = pin;
      }
    }
  }
}

}  // namespace detail

class JsonChannel {
 public:
  /// Returns a PROGMEM pointer on AVR (normal const char* on native/32-bit).
  static inline const char* stateName(::eieiai::core::MachineState s) {
    switch (s) {
      case ::eieiai::core::MachineState::BOOT: return EIEIAI_JSON_PSTR("BOOT");
      case ::eieiai::core::MachineState::IDLE: return EIEIAI_JSON_PSTR("IDLE");
      case ::eieiai::core::MachineState::RUNNING: return EIEIAI_JSON_PSTR("RUNNING");
      case ::eieiai::core::MachineState::PAUSED: return EIEIAI_JSON_PSTR("PAUSED");
      case ::eieiai::core::MachineState::ESTOP: return EIEIAI_JSON_PSTR("ESTOP");
      case ::eieiai::core::MachineState::FAULT: return EIEIAI_JSON_PSTR("FAULT");
    }
    return EIEIAI_JSON_PSTR("FAULT");
  }

  static inline const char* sourceName(::eieiai::core::ConfigSource s) {
    switch (s) {
      case ::eieiai::core::ConfigSource::Stored: return EIEIAI_JSON_PSTR("stored");
      case ::eieiai::core::ConfigSource::DefaultEmpty: return EIEIAI_JSON_PSTR("default_empty");
      case ::eieiai::core::ConfigSource::DefaultCorrupt: return EIEIAI_JSON_PSTR("default_corrupt");
    }
    return EIEIAI_JSON_PSTR("default_empty");
  }

  static inline const char* boardName(::eieiai::core::BoardId b) {
    switch (b) {
      case ::eieiai::core::BoardId::UnoCncV3: return EIEIAI_JSON_PSTR("uno");
      case ::eieiai::core::BoardId::MegaPi: return EIEIAI_JSON_PSTR("megapi");
      case ::eieiai::core::BoardId::Esp32S3: return EIEIAI_JSON_PSTR("esp32s3");
      case ::eieiai::core::BoardId::Esp32D1R32: return EIEIAI_JSON_PSTR("esp32-d1-r32");
      case ::eieiai::core::BoardId::SkrPico: return EIEIAI_JSON_PSTR("skr-pico");
      case ::eieiai::core::BoardId::MksDlc32: return EIEIAI_JSON_PSTR("mks-dlc32");
      case ::eieiai::core::BoardId::MksTinyBee: return EIEIAI_JSON_PSTR("mks-tinybee");
    }
    return EIEIAI_JSON_PSTR("uno");
  }

  static inline const char* mcuName(::eieiai::core::BoardId b) {
    switch (b) {
      case ::eieiai::core::BoardId::UnoCncV3: return EIEIAI_JSON_PSTR("atmega328p");
      case ::eieiai::core::BoardId::MegaPi: return EIEIAI_JSON_PSTR("atmega2560");
      case ::eieiai::core::BoardId::Esp32S3: return EIEIAI_JSON_PSTR("esp32s3");
      case ::eieiai::core::BoardId::Esp32D1R32: return EIEIAI_JSON_PSTR("esp32");
      case ::eieiai::core::BoardId::SkrPico: return EIEIAI_JSON_PSTR("rp2040");
      case ::eieiai::core::BoardId::MksDlc32:
      case ::eieiai::core::BoardId::MksTinyBee: return EIEIAI_JSON_PSTR("esp32");
    }
    return EIEIAI_JSON_PSTR("atmega328p");
  }
};

}  // namespace eieiai::protocol::json
