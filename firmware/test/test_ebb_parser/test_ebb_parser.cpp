// Issue 009 — RED phase: EBB line parser + eieiai device adapter.
//
// The suite has two halves:
//   1. Byte-for-byte replay of every frozen eieiai EBB scenario in
//      `protocol/fixtures/eieiai/*.trace` (43 files). Requests are decoded
//      with the fixture grammar (`\r`, `\n`, `\\`, `\xHH`); `@advance-time`
//      drives the injected clock; `@silence`/`@pin` are rejected loudly
//      because no eieiai fixture uses them. A coverage guard fails if a
//      non-JSON trace exists that this suite does not replay.
//   2. Direct unit tests for the pure parser boundaries a whole-scenario
//      replay cannot isolate (exact 63-character line, +1 overlong discard,
//      CR/LF/CRLF, control/NUL bytes, int32/u32 bounds, per-command ranges),
//      plus device-level unit tests for the uniform error line, the
//      queue-length boundary, and queued-vs-started pen reflection.
//
// Contract sources: protocol/ebb-commands.md §2.1/§3/§5.3, protocol/README.md
// (golden-fixture grammar), DEC1/DEC2/DEC3/DEC5/DEC6/DEC7/DEC8/DEC9/DEC10/
// DEC11/DEC12/DEC14/DEC15/DEC16/DEC18/DEC20/DEC21/DEC22/DEC23/DEC24.
//
// RED-phase expectation: the headers in firmware/src/protocol/ebb/ and
// firmware/src/protocol/eieiai/ are inert stubs, so every fixture replay and
// every behavioral unit test below fails. The existing test_native and
// test_machine suites must stay green.

#include <dirent.h>
#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <unity.h>

#include "protocol/ebb/ebb_parser.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

using eieiai::protocol::ebb::CommandId;
using eieiai::protocol::ebb::EbbParser;
using eieiai::protocol::ebb::ParseResult;
using eieiai::protocol::ebb::ParseStatus;
using eieiai::protocol::eieiai::EieiaiDevice;
using eieiai::protocol::eieiai::Response;

void setUp() {}
void tearDown() {}

namespace {

// ===========================================================================
// Fixture reader — protocol/README.md grammar
// ===========================================================================

constexpr size_t kMaxByteString = 512;
constexpr size_t kMaxPath = 512;

struct ByteString {
  uint8_t bytes[kMaxByteString] = {};
  size_t length = 0;
};

char g_fixture_dir[kMaxPath] = {};
bool g_fixture_dir_ready = false;

bool directoryExists(const char* path) {
  DIR* dir = opendir(path);
  if (dir == nullptr) return false;
  closedir(dir);
  return true;
}

bool copyPath(char* out, size_t cap, const char* value) {
  if (value == nullptr) return false;
  const size_t n = strlen(value);
  if (n + 1 > cap) return false;
  memcpy(out, value, n);
  out[n] = '\0';
  return true;
}

void resolveFixtureDir() {
  if (g_fixture_dir_ready) return;

  const char* candidates[] = {
      "protocol/fixtures/eieiai",
      "../protocol/fixtures/eieiai",
      "../../protocol/fixtures/eieiai",
  };
  for (const char* candidate : candidates) {
    if (directoryExists(candidate) &&
        copyPath(g_fixture_dir, sizeof g_fixture_dir, candidate)) {
      g_fixture_dir_ready = true;
      return;
    }
  }

  // PlatformIO's native runner sets PROJECT_DIR to the `firmware/` project
  // root; the corpus lives one level up.
  const char* project_dir = getenv("PROJECT_DIR");
  if (project_dir != nullptr) {
    char path[kMaxPath];
    const char* suffix = "/../protocol/fixtures/eieiai";
    const size_t n = strlen(project_dir);
    if (n + strlen(suffix) + 1 <= sizeof path) {
      memcpy(path, project_dir, n);
      memcpy(path + n, suffix, strlen(suffix) + 1);
      if (directoryExists(path) && copyPath(g_fixture_dir, sizeof g_fixture_dir, path)) {
        g_fixture_dir_ready = true;
        return;
      }
    }
  }

  // Fallback: derive the repo root from this file's absolute path
  // (<repo>/firmware/test/test_ebb_parser/<file>.cpp).
  const char* file = __FILE__;
  if (file[0] == '/') {
    const char* marker = "/test/test_ebb_parser/";
    const char* found = strstr(file, marker);
    if (found != nullptr) {
      const size_t prefix_len = static_cast<size_t>(found - file);
      const char* suffix = "/../protocol/fixtures/eieiai";
      char path[kMaxPath];
      if (prefix_len + strlen(suffix) + 1 <= sizeof path) {
        memcpy(path, file, prefix_len);
        memcpy(path + prefix_len, suffix, strlen(suffix) + 1);
        if (directoryExists(path) && copyPath(g_fixture_dir, sizeof g_fixture_dir, path)) {
          g_fixture_dir_ready = true;
          return;
        }
      }
    }
  }
}

bool fixturePath(const char* name, char* out, size_t cap) {
  const size_t dir_len = strlen(g_fixture_dir);
  const size_t name_len = strlen(name);
  if (dir_len + name_len + 2 > cap) return false;
  memcpy(out, g_fixture_dir, dir_len);
  out[dir_len] = '/';
  memcpy(out + dir_len + 1, name, name_len);
  out[dir_len + 1 + name_len] = '\0';
  return true;
}

void printFixtureContext(const char* file, unsigned line) {
  UnityPrint(file);
  UnityPrint(":");
  UnityPrintNumber(static_cast<int>(line));
  UnityPrint(": ");
}

void failFixture(const char* file, unsigned line, const char* reason) {
  printFixtureContext(file, line);
  UnityPrint(reason);
  UNITY_PRINT_EOL();
  TEST_FAIL_MESSAGE("eieiai fixture replay failed");
}

int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool decodeBytes(const char* text, ByteString& out, const char* file, unsigned line) {
  out.length = 0;
  const size_t n = strlen(text);
  for (size_t i = 0; i < n; ++i) {
    const unsigned char c = static_cast<unsigned char>(text[i]);
    if (c != '\\') {
      if (c < 0x20 || c > 0x7e) {
        failFixture(file, line, "raw byte is not printable ASCII (escape CR/LF/controls)");
        return false;
      }
      if (out.length >= kMaxByteString) {
        failFixture(file, line, "byte string exceeds the test reader limit");
        return false;
      }
      out.bytes[out.length++] = c;
      continue;
    }
    if (i + 1 >= n) {
      failFixture(file, line, "dangling backslash in byte string");
      return false;
    }
    const char esc = text[++i];
    uint8_t decoded = 0;
    if (esc == 'r') {
      decoded = 0x0d;
    } else if (esc == 'n') {
      decoded = 0x0a;
    } else if (esc == '\\') {
      decoded = 0x5c;
    } else if (esc == 'x') {
      if (i + 2 >= n) {
        failFixture(file, line, "\\x escape needs exactly two hex digits");
        return false;
      }
      const int hi = hexValue(text[i + 1]);
      const int lo = hexValue(text[i + 2]);
      if (hi < 0 || lo < 0) {
        failFixture(file, line, "\\x escape has a non-hex digit");
        return false;
      }
      decoded = static_cast<uint8_t>((hi << 4) | lo);
      i += 2;
    } else {
      failFixture(file, line, "unknown byte escape");
      return false;
    }
    if (out.length >= kMaxByteString) {
      failFixture(file, line, "byte string exceeds the test reader limit");
      return false;
    }
    out.bytes[out.length++] = decoded;
  }
  if (out.length == 0) {
    failFixture(file, line, "empty byte string (request/response lines must be non-empty)");
    return false;
  }
  return true;
}

void escapeBytes(const uint8_t* data, size_t length, char* out, size_t cap) {
  static const char* hex = "0123456789ABCDEF";
  size_t k = 0;
  for (size_t i = 0; i < length && k + 5 < cap; ++i) {
    const unsigned char c = data[i];
    if (c == 0x0d) {
      out[k++] = '\\';
      out[k++] = 'r';
    } else if (c == 0x0a) {
      out[k++] = '\\';
      out[k++] = 'n';
    } else if (c == '\\') {
      out[k++] = '\\';
      out[k++] = '\\';
    } else if (c >= 0x20 && c <= 0x7e) {
      out[k++] = static_cast<char>(c);
    } else {
      out[k++] = '\\';
      out[k++] = 'x';
      out[k++] = hex[(c >> 4) & 0x0f];
      out[k++] = hex[c & 0x0f];
    }
  }
  out[k] = '\0';
}

void failResponse(const char* file, unsigned line, const ByteString& request,
                  const ByteString& expected, const Response& actual) {
  char req_esc[1024];
  char exp_esc[1024];
  char act_esc[1024];
  escapeBytes(request.bytes, request.length, req_esc, sizeof req_esc);
  escapeBytes(expected.bytes, expected.length, exp_esc, sizeof exp_esc);
  escapeBytes(reinterpret_cast<const uint8_t*>(actual.bytes), actual.length, act_esc,
              sizeof act_esc);
  printFixtureContext(file, line);
  UnityPrint("request  : \"");
  UnityPrint(req_esc);
  UnityPrint("\"");
  UNITY_PRINT_EOL();
  printFixtureContext(file, line);
  UnityPrint("expected : \"");
  UnityPrint(exp_esc);
  UnityPrint("\" (");
  UnityPrintNumberUnsigned(expected.length);
  UnityPrint(" bytes)");
  UNITY_PRINT_EOL();
  printFixtureContext(file, line);
  UnityPrint("actual   : \"");
  UnityPrint(act_esc);
  UnityPrint("\" (");
  UnityPrintNumberUnsigned(actual.length);
  UnityPrint(" bytes)");
  UNITY_PRINT_EOL();
  TEST_FAIL_MESSAGE("eieiai fixture response mismatch");
}

void replayFixture(const char* name) {
  resolveFixtureDir();
  if (!g_fixture_dir_ready) {
    UnityPrint("could not resolve protocol/fixtures/eieiai from the test cwd, ");
    UnityPrint("PROJECT_DIR, or __FILE__; expected the repo's frozen eieiai corpus");
    UNITY_PRINT_EOL();
    TEST_FAIL_MESSAGE("fixture corpus path did not resolve");
    return;
  }

  char path[kMaxPath];
  if (!fixturePath(name, path, sizeof path)) {
    UnityPrint("fixture path is too long: ");
    UnityPrint(name);
    UNITY_PRINT_EOL();
    TEST_FAIL_MESSAGE("fixture path too long");
    return;
  }

  FILE* file = fopen(path, "rb");
  if (file == nullptr) {
    UnityPrint("cannot open fixture: ");
    UnityPrint(path);
    UNITY_PRINT_EOL();
    TEST_FAIL_MESSAGE("fixture file missing");
    return;
  }

  EieiaiDevice device;
  device.reset();

  char line[2048];
  unsigned line_no = 0;
  bool seen_step = false;
  bool have_request = false;
  ByteString request;

  while (fgets(line, sizeof line, file) != nullptr) {
    ++line_no;
    size_t len = strlen(line);
    while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) {
      line[--len] = '\0';
    }
    if (len == 0) continue;
    if (line[0] == '#') continue;

    if (line[0] == '@') {
      if (have_request) {
        failFixture(name, line_no, "directive appears between a request and its response");
        fclose(file);
        return;
      }
      if (strncmp(line, "@advance-time ", 14) == 0) {
        const char* arg = line + 14;
        errno = 0;
        char* end = nullptr;
        const unsigned long ms = strtoul(arg, &end, 10);
        if (errno != 0 || end == arg || *end != '\0') {
          failFixture(name, line_no, "@advance-time needs one decimal millisecond value");
          fclose(file);
          return;
        }
        if (ms > 0xffffffffUL) {
          failFixture(name, line_no, "@advance-time exceeds uint32 milliseconds");
          fclose(file);
          return;
        }
        device.advanceTimeMs(static_cast<uint32_t>(ms));
        continue;
      }
      failFixture(name, line_no,
                  "unsupported directive (the eieiai corpus uses only @advance-time)");
      fclose(file);
      return;
    }

    if (strncmp(line, "--> ", 4) == 0) {
      if (have_request) {
        failFixture(name, line_no, "request without a preceding response");
        fclose(file);
        return;
      }
      if (!decodeBytes(line + 4, request, name, line_no)) {
        fclose(file);
        return;
      }
      have_request = true;
      seen_step = true;
      continue;
    }

    if (strncmp(line, "<-- ", 4) == 0) {
      if (!have_request) {
        failFixture(name, line_no, "response without a preceding request");
        fclose(file);
        return;
      }
      const char* payload = line + 4;
      if (strncmp(payload, "@silence", 8) == 0) {
        failFixture(name, line_no,
                    "@silence is not part of the eieiai corpus (the device must speak)");
        fclose(file);
        return;
      }
      ByteString expected;
      if (!decodeBytes(payload, expected, name, line_no)) {
        fclose(file);
        return;
      }
      Response actual;
      actual.clear();
      for (size_t i = 0; i < request.length; ++i) {
        device.feed(request.bytes[i], actual);
      }
      if (actual.length != expected.length ||
          memcmp(actual.bytes, expected.bytes, expected.length) != 0) {
        failResponse(name, line_no, request, expected, actual);
        fclose(file);
        return;
      }
      have_request = false;
      continue;
    }

    // Header keys are allowed before the first step and ignored. Everything
    // else is a grammar error, never silently skipped.
    if (!seen_step && strchr(line, ':') != nullptr) {
      if (strncmp(line, "profile:", 8) == 0) {
        const char* profile = line + 8;
        while (*profile == ' ' || *profile == '\t') ++profile;
        if (strcmp(profile, "eieiai") != 0) {
          failFixture(name, line_no, "profile header is not eieiai");
          fclose(file);
          return;
        }
      }
      continue;
    }

    failFixture(name, line_no, "unrecognized fixture line");
    fclose(file);
    return;
  }

  if (have_request) {
    failFixture(name, line_no, "fixture ends with a request and no response");
    fclose(file);
    return;
  }
  fclose(file);
}

// One entry per frozen EBB scenario. The table is both the runner source and
// the coverage guard's expected set, so a new fixture cannot be forgotten.
struct FixtureCase {
  const char* name;
  void (*run)();
};

#define FIXTURE_CASE(function_name, file_name) \
  static void function_name() { replayFixture(file_name); }

FIXTURE_CASE(test_fixture_cs_clear, "cs-clear.trace")
FIXTURE_CASE(test_fixture_em_enable, "em-enable.trace")
FIXTURE_CASE(test_fixture_em_mixed_rejected, "em-mixed-rejected.trace")
FIXTURE_CASE(test_fixture_es_idle, "es-idle.trace")
FIXTURE_CASE(test_fixture_es_midmove_worked, "es-midmove-worked.trace")
FIXTURE_CASE(test_fixture_framing_case_and_lf, "framing-case-and-lf.trace")
FIXTURE_CASE(test_fixture_neg_N17_unknown_command, "neg-N17-unknown-command.trace")
FIXTURE_CASE(test_fixture_neg_N18_sm_step_bound, "neg-N18-sm-step-bound.trace")
FIXTURE_CASE(test_fixture_neg_N19_sm_duration, "neg-N19-sm-duration.trace")
FIXTURE_CASE(test_fixture_neg_N20_sm_missing_malformed, "neg-N20-sm-missing-malformed.trace")
FIXTURE_CASE(test_fixture_neg_N21_sm_extra_arg, "neg-N21-sm-extra-arg.trace")
FIXTURE_CASE(test_fixture_neg_N22_sc_params, "neg-N22-sc-params.trace")
FIXTURE_CASE(test_fixture_neg_N23_sc_missing_value, "neg-N23-sc-missing-value.trace")
FIXTURE_CASE(test_fixture_neg_N24_em_missing, "neg-N24-em-missing.trace")
FIXTURE_CASE(test_fixture_neg_N25_sp_invalid, "neg-N25-sp-invalid.trace")
FIXTURE_CASE(test_fixture_neg_N26_es_arg, "neg-N26-es-arg.trace")
FIXTURE_CASE(test_fixture_neg_N27_sl_range, "neg-N27-sl-range.trace")
FIXTURE_CASE(test_fixture_neg_N28_sn_invalid, "neg-N28-sn-invalid.trace")
FIXTURE_CASE(test_fixture_node_dec, "node-dec.trace")
FIXTURE_CASE(test_fixture_node_inc, "node-inc.trace")
FIXTURE_CASE(test_fixture_pen_duration_range, "pen-duration-range.trace")
FIXTURE_CASE(test_fixture_qb_button, "qb-button.trace")
FIXTURE_CASE(test_fixture_qg_boot, "qg-boot.trace")
FIXTURE_CASE(test_fixture_qg_midmove, "qg-midmove.trace")
FIXTURE_CASE(test_fixture_ql_query_layer, "ql-query-layer.trace")
FIXTURE_CASE(test_fixture_qm_idle, "qm-idle.trace")
FIXTURE_CASE(test_fixture_qm_midmove, "qm-midmove.trace")
FIXTURE_CASE(test_fixture_qn_boot, "qn-boot.trace")
FIXTURE_CASE(test_fixture_qp_pen_boot, "qp-pen-boot.trace")
FIXTURE_CASE(test_fixture_qp_queued_not_started, "qp-queued-not-started.trace")
FIXTURE_CASE(test_fixture_qs_after_move, "qs-after-move.trace")
FIXTURE_CASE(test_fixture_qs_boot, "qs-boot.trace")
FIXTURE_CASE(test_fixture_qs_em_not_zeroed, "qs-em-not-zeroed.trace")
FIXTURE_CASE(test_fixture_sc_configure, "sc-configure.trace")
FIXTURE_CASE(test_fixture_sc_range_rejected, "sc-range-rejected.trace")
FIXTURE_CASE(test_fixture_sl_set_layer, "sl-set-layer.trace")
FIXTURE_CASE(test_fixture_sm_delay, "sm-delay.trace")
FIXTURE_CASE(test_fixture_sm_move, "sm-move.trace")
FIXTURE_CASE(test_fixture_sn_set_node, "sn-set-node.trace")
FIXTURE_CASE(test_fixture_sp_extra_arg_rejected, "sp-extra-arg-rejected.trace")
FIXTURE_CASE(test_fixture_sp_pen, "sp-pen.trace")
FIXTURE_CASE(test_fixture_tp_toggle, "tp-toggle.trace")
FIXTURE_CASE(test_fixture_version, "version.trace")

const FixtureCase kFixtureCases[] = {
    {"cs-clear.trace", test_fixture_cs_clear},
    {"em-enable.trace", test_fixture_em_enable},
    {"em-mixed-rejected.trace", test_fixture_em_mixed_rejected},
    {"es-idle.trace", test_fixture_es_idle},
    {"es-midmove-worked.trace", test_fixture_es_midmove_worked},
    {"framing-case-and-lf.trace", test_fixture_framing_case_and_lf},
    {"neg-N17-unknown-command.trace", test_fixture_neg_N17_unknown_command},
    {"neg-N18-sm-step-bound.trace", test_fixture_neg_N18_sm_step_bound},
    {"neg-N19-sm-duration.trace", test_fixture_neg_N19_sm_duration},
    {"neg-N20-sm-missing-malformed.trace", test_fixture_neg_N20_sm_missing_malformed},
    {"neg-N21-sm-extra-arg.trace", test_fixture_neg_N21_sm_extra_arg},
    {"neg-N22-sc-params.trace", test_fixture_neg_N22_sc_params},
    {"neg-N23-sc-missing-value.trace", test_fixture_neg_N23_sc_missing_value},
    {"neg-N24-em-missing.trace", test_fixture_neg_N24_em_missing},
    {"neg-N25-sp-invalid.trace", test_fixture_neg_N25_sp_invalid},
    {"neg-N26-es-arg.trace", test_fixture_neg_N26_es_arg},
    {"neg-N27-sl-range.trace", test_fixture_neg_N27_sl_range},
    {"neg-N28-sn-invalid.trace", test_fixture_neg_N28_sn_invalid},
    {"node-dec.trace", test_fixture_node_dec},
    {"node-inc.trace", test_fixture_node_inc},
    {"pen-duration-range.trace", test_fixture_pen_duration_range},
    {"qb-button.trace", test_fixture_qb_button},
    {"qg-boot.trace", test_fixture_qg_boot},
    {"qg-midmove.trace", test_fixture_qg_midmove},
    {"ql-query-layer.trace", test_fixture_ql_query_layer},
    {"qm-idle.trace", test_fixture_qm_idle},
    {"qm-midmove.trace", test_fixture_qm_midmove},
    {"qn-boot.trace", test_fixture_qn_boot},
    {"qp-pen-boot.trace", test_fixture_qp_pen_boot},
    {"qp-queued-not-started.trace", test_fixture_qp_queued_not_started},
    {"qs-after-move.trace", test_fixture_qs_after_move},
    {"qs-boot.trace", test_fixture_qs_boot},
    {"qs-em-not-zeroed.trace", test_fixture_qs_em_not_zeroed},
    {"sc-configure.trace", test_fixture_sc_configure},
    {"sc-range-rejected.trace", test_fixture_sc_range_rejected},
    {"sl-set-layer.trace", test_fixture_sl_set_layer},
    {"sm-delay.trace", test_fixture_sm_delay},
    {"sm-move.trace", test_fixture_sm_move},
    {"sn-set-node.trace", test_fixture_sn_set_node},
    {"sp-extra-arg-rejected.trace", test_fixture_sp_extra_arg_rejected},
    {"sp-pen.trace", test_fixture_sp_pen},
    {"tp-toggle.trace", test_fixture_tp_toggle},
    {"version.trace", test_fixture_version},
};

constexpr size_t kFixtureCaseCount = sizeof kFixtureCases / sizeof kFixtureCases[0];

const FixtureCase* findFixtureCase(const char* name) {
  for (size_t i = 0; i < kFixtureCaseCount; ++i) {
    if (strcmp(kFixtureCases[i].name, name) == 0) return &kFixtureCases[i];
  }
  return nullptr;
}

bool isJsonChannelFixture(const char* path) {
  FILE* file = fopen(path, "rb");
  if (file == nullptr) return false;
  char line[512];
  bool json = false;
  while (fgets(line, sizeof line, file) != nullptr) {
    if (strncmp(line, "channel:", 8) == 0 && strstr(line, "json") != nullptr) {
      json = true;
      break;
    }
  }
  fclose(file);
  return json;
}

// Cross-check the corpus: every non-JSON trace on disk must be replayed, and
// the replayed count must be the 43 frozen EBB scenarios.
void test_fixture_corpus_is_fully_replayed() {
  resolveFixtureDir();
  if (!g_fixture_dir_ready) {
    TEST_FAIL_MESSAGE("fixture corpus path did not resolve");
    return;
  }

  TEST_ASSERT_EQUAL_UINT(43, static_cast<unsigned>(kFixtureCaseCount));

  DIR* dir = opendir(g_fixture_dir);
  if (dir == nullptr) {
    TEST_FAIL_MESSAGE("cannot open the fixture corpus directory");
    return;
  }

  unsigned ebb_on_disk = 0;
  unsigned json_on_disk = 0;
  struct dirent* entry = nullptr;
  while ((entry = readdir(dir)) != nullptr) {
    const char* name = entry->d_name;
    const size_t n = strlen(name);
    if (n < 7 || strcmp(name + n - 6, ".trace") != 0) continue;

    char path[kMaxPath];
    if (!fixturePath(name, path, sizeof path)) {
      closedir(dir);
      TEST_FAIL_MESSAGE("fixture path too long during the coverage check");
      return;
    }

    if (findFixtureCase(name) != nullptr) {
      ++ebb_on_disk;
      continue;
    }
    if (isJsonChannelFixture(path)) {
      ++json_on_disk;
      continue;
    }

    UnityPrint("non-JSON fixture is not replayed by this suite: ");
    UnityPrint(name);
    UNITY_PRINT_EOL();
    closedir(dir);
    TEST_FAIL_MESSAGE("unreplayed eieiai fixture (add it to kFixtureCases)");
    return;
  }
  closedir(dir);

  TEST_ASSERT_EQUAL_UINT(43, ebb_on_disk);
  TEST_ASSERT_EQUAL_UINT(7, json_on_disk);  // hello/status/config.*/es.clear live in test_json
}

// ===========================================================================
// Pure parser unit tests
// ===========================================================================

// The last line fed through parseBody(), so a failed assertion names the exact
// command instead of only the helper's line number.
char g_last_body[160] = {};

ParseResult parseBody(EbbParser& parser, const char* body, uint8_t terminator = '\r') {
  snprintf(g_last_body, sizeof g_last_body, "%s%s", body, terminator == '\r' ? "\\r" : "\\n");
  parser.reset();
  ParseResult result;
  for (const char* p = body; *p != '\0'; ++p) {
    result = parser.feed(static_cast<uint8_t>(*p));
  }
  return parser.feed(terminator);
}

char g_last_message[200] = {};

const char* bodyMessage() {
  snprintf(g_last_message, sizeof g_last_message, "line \"%s\"", g_last_body);
  return g_last_message;
}

void labelManualBody(const char* label) {
  snprintf(g_last_body, sizeof g_last_body, "%s", label);
}

void assertOk(const ParseResult& result, CommandId id, uint8_t argc) {
  TEST_ASSERT_EQUAL_INT_MESSAGE(static_cast<int>(ParseStatus::Ok),
                                static_cast<int>(result.status), bodyMessage());
  TEST_ASSERT_EQUAL_INT_MESSAGE(static_cast<int>(id),
                                static_cast<int>(result.command.id), bodyMessage());
  TEST_ASSERT_EQUAL_UINT8_MESSAGE(argc, result.command.argc, bodyMessage());
}

void assertStatus(const ParseResult& result, ParseStatus expected) {
  TEST_ASSERT_EQUAL_INT_MESSAGE(static_cast<int>(expected),
                                static_cast<int>(result.status), bodyMessage());
}

void test_parser_version_and_case_insensitive_commands() {
  EbbParser parser;
  assertOk(parseBody(parser, "v"), CommandId::Version, 0);
  assertOk(parseBody(parser, "V"), CommandId::Version, 0);
  assertOk(parseBody(parser, "sm,1000,400"), CommandId::StepperMove, 2);
  assertOk(parseBody(parser, "sP,1"), CommandId::SetPen, 1);
  assertOk(parseBody(parser, "qM"), CommandId::QueryMotors, 0);
  assertOk(parseBody(parser, "qg"), CommandId::QueryGeneral, 0);
  assertOk(parseBody(parser, "qS"), CommandId::QueryStepPosition, 0);
  assertOk(parseBody(parser, "eS"), CommandId::EmergencyStop, 0);
  assertOk(parseBody(parser, "qB"), CommandId::QueryButton, 0);
  assertOk(parseBody(parser, "em,1,1"), CommandId::EnableMotors, 2);
  assertOk(parseBody(parser, "sc,4,12000"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "cs"), CommandId::ClearSteps, 0);
  assertOk(parseBody(parser, "sn,5"), CommandId::SetNodeCount, 1);
  assertOk(parseBody(parser, "ni"), CommandId::NodeIncrement, 0);
  assertOk(parseBody(parser, "nd"), CommandId::NodeDecrement, 0);
  assertOk(parseBody(parser, "sl,4"), CommandId::SetLayer, 1);
  assertOk(parseBody(parser, "ql"), CommandId::QueryLayer, 0);
  assertOk(parseBody(parser, "qn"), CommandId::QueryNodeCount, 0);
  assertOk(parseBody(parser, "tp,300"), CommandId::TogglePen, 1);
  assertOk(parseBody(parser, "qm"), CommandId::QueryMotors, 0);
}

void test_parser_cr_lf_and_crlf() {
  EbbParser parser;
  ParseResult r = parseBody(parser, "QP", '\r');
  assertOk(r, CommandId::QueryPen, 0);

  r = parseBody(parser, "QP", '\n');
  assertOk(r, CommandId::QueryPen, 0);

  parser.reset();
  for (const char* p = "QP"; *p != '\0'; ++p) parser.feed(static_cast<uint8_t>(*p));
  r = parser.feed('\r');
  assertOk(r, CommandId::QueryPen, 0);
  r = parser.feed('\n');
  assertStatus(r, ParseStatus::Ignored);

  // A fresh command after CRLF works; the LF half is not a command.
  for (const char* p = "QG"; *p != '\0'; ++p) parser.feed(static_cast<uint8_t>(*p));
  r = parser.feed('\r');
  assertOk(r, CommandId::QueryGeneral, 0);
  r = parser.feed('\n');
  assertStatus(r, ParseStatus::Ignored);
}

void test_parser_fuzz_corpus_recovers_per_line() {
  EbbParser parser;
  // Deterministic fuzz corpus: wrong-baud high-bit noise, NULs, partial lines,
  // 200-byte overlong garbage, extreme/malformed args, and JSON-like fragments.
  const uint8_t noise[] = {0xFF, 0xFE, 0x00, 0x81, 0xA5, 0x1B, '\r'};
  for (uint8_t b : noise) {
    parser.feed(b);
  }
  for (int i = 0; i < 200; ++i) {
    parser.feed(static_cast<uint8_t>('A' + (i % 26)));
  }
  TEST_ASSERT_EQUAL(ParseStatus::LineTooLong, parser.feed('\r').status);

  const char* garbageLines[] = {
      "SM,99999999999999,0,0",
      "SM,100,abc,def",
      "SC,999,1",
      "EM,2,1",
      "SP,-1,100",
      "{bad json",
      ";;;,,,",
  };
  for (const char* line : garbageLines) {
    ParseResult res = parseBody(parser, line);
    TEST_ASSERT_TRUE(res.status != ParseStatus::Ok && res.status != ParseStatus::NeedMore);
  }
  // Recovery is immediate: the next valid command parses cleanly.
  assertOk(parseBody(parser, "QP"), CommandId::QueryPen, 0);
}

void test_parser_unknown_and_malformed_are_distinguishable() {
  EbbParser parser;
  assertStatus(parseBody(parser, "ZZ"), ParseStatus::UnknownCommand);
  // Later-tier commands are not registered in v1 (matrix §1.2).
  assertStatus(parseBody(parser, "XM,1000,1,1"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "HM"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "LM,1,2"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "LT"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "SE,1"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "PO"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "CU,1"), ParseStatus::UnknownCommand);

  assertStatus(parseBody(parser, "SM,1000,abc,5"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SM,1000"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SM"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SM,1000,400,100,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SM,1000,,5"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SM,1000,400x,5"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "EM,1,0"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "EM,1,1,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SC,1,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SC,10,50"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SC,255,0"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SC,4"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SP,1,300,11"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SP,,300"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "ES,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QP,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "v,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QM,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QG,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QS,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "CS,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QB,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QN,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "QL,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "NI,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "ND,1"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SN,1,2"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SL,1,2"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "TP,1,2"), ParseStatus::MalformedArgument);
}

void test_parser_int32_bounds_and_sm_limits() {
  EbbParser parser;

  // Per-command SM bounds (matrix §3.6, DEC5): 1..65535 ms and
  // ±16,777,215 steps. Exact bounds accept; one past rejects.
  assertOk(parseBody(parser, "SM,65535,400,0"), CommandId::StepperMove, 3);
  assertStatus(parseBody(parser, "SM,65536,400,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,0,400,0"), ParseStatus::OutOfRange);
  assertOk(parseBody(parser, "SM,1000,16777215,0"), CommandId::StepperMove, 3);
  assertOk(parseBody(parser, "SM,1000,-16777215,0"), CommandId::StepperMove, 3);
  assertStatus(parseBody(parser, "SM,1000,16777216,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,1000,-16777216,0"), ParseStatus::OutOfRange);

  // int32 boundaries themselves are numeric, not malformed; they are out of
  // the SM range. One past int32 (strtol overflow) is also OutOfRange.
  assertStatus(parseBody(parser, "SM,2147483647,0,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,1000,2147483647,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,1000,-2147483648,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,2147483648,0,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,1000,2147483648,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SM,1000,-2147483649,0"), ParseStatus::OutOfRange);

  // Optional axis2 and the zero-step delay form.
  assertOk(parseBody(parser, "SM,1000,400"), CommandId::StepperMove, 2);
  assertOk(parseBody(parser, "SM,500,0,0"), CommandId::StepperMove, 3);
  assertOk(parseBody(parser, "SM,1000,0,300"), CommandId::StepperMove, 3);
}

void test_parser_em_sc_sp_tp_ranges() {
  EbbParser parser;

  // EM: 0..5, one or two matched args (DEC11 + DEC21).
  assertOk(parseBody(parser, "EM,1"), CommandId::EnableMotors, 1);
  assertOk(parseBody(parser, "EM,1,1"), CommandId::EnableMotors, 2);
  assertOk(parseBody(parser, "EM,0,0"), CommandId::EnableMotors, 2);
  assertOk(parseBody(parser, "EM,3,3"), CommandId::EnableMotors, 2);
  assertStatus(parseBody(parser, "EM,6"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "EM,-1"), ParseStatus::OutOfRange);

  // SC accepted set {4,5,6,7,11,12} (DEC8); value ranges 4/5 = 1..65535,
  // 11/12 = 0..65535 (DEC15). 6/7 have no pinned range — only the fixture
  // value 1 is asserted here.
  assertOk(parseBody(parser, "SC,4,12000"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,5,16000"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,6,1"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,7,1"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,11,0"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,11,50"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,12,50"), CommandId::StepperConfigure, 2);
  assertOk(parseBody(parser, "SC,12,65535"), CommandId::StepperConfigure, 2);
  assertStatus(parseBody(parser, "SC,4,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SC,5,65536"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SC,11,65536"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SC,12,65536"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SC,0,0"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SC,255,0"), ParseStatus::MalformedArgument);

  // SP/TP duration range 1..65535 (DEC20); SP value 0/1 and no third arg.
  assertOk(parseBody(parser, "SP,1"), CommandId::SetPen, 1);
  assertOk(parseBody(parser, "SP,0"), CommandId::SetPen, 1);
  assertOk(parseBody(parser, "SP,0,300"), CommandId::SetPen, 2);
  assertOk(parseBody(parser, "SP,0,65535"), CommandId::SetPen, 2);
  assertStatus(parseBody(parser, "SP,2"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SP,0,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SP,0,65536"), ParseStatus::OutOfRange);

  assertOk(parseBody(parser, "TP"), CommandId::TogglePen, 0);
  assertOk(parseBody(parser, "TP,300"), CommandId::TogglePen, 1);
  assertOk(parseBody(parser, "TP,65535"), CommandId::TogglePen, 1);
  assertStatus(parseBody(parser, "TP,0"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "TP,65536"), ParseStatus::OutOfRange);
}

void test_parser_sn_u32_and_sl_range() {
  EbbParser parser;

  ParseResult r = parseBody(parser, "SN,42");
  assertOk(r, CommandId::SetNodeCount, 1);
  TEST_ASSERT_EQUAL_UINT32_MESSAGE(42u, r.command.unsigned_arg, bodyMessage());

  r = parseBody(parser, "SN,2147483647");
  assertOk(r, CommandId::SetNodeCount, 1);
  TEST_ASSERT_EQUAL_UINT32_MESSAGE(2147483647u, r.command.unsigned_arg, bodyMessage());

  r = parseBody(parser, "SN,4294967295");
  assertOk(r, CommandId::SetNodeCount, 1);
  TEST_ASSERT_EQUAL_UINT32_MESSAGE(4294967295u, r.command.unsigned_arg, bodyMessage());

  assertStatus(parseBody(parser, "SN,4294967296"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SN,-1"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SN,-2147483648"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SN,abc"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SN"), ParseStatus::MalformedArgument);

  assertOk(parseBody(parser, "SL,0"), CommandId::SetLayer, 1);
  r = parseBody(parser, "SL,4");
  assertOk(r, CommandId::SetLayer, 1);
  TEST_ASSERT_EQUAL_INT32(4, r.command.args[0]);
  assertOk(parseBody(parser, "SL,127"), CommandId::SetLayer, 1);
  assertStatus(parseBody(parser, "SL,128"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SL,-1"), ParseStatus::OutOfRange);
  assertStatus(parseBody(parser, "SL"), ParseStatus::MalformedArgument);
  assertStatus(parseBody(parser, "SL,1,2"), ParseStatus::MalformedArgument);
}

void test_parser_argumentless_queries_take_no_args() {
  EbbParser parser;
  assertOk(parseBody(parser, "QP"), CommandId::QueryPen, 0);
  assertOk(parseBody(parser, "QM"), CommandId::QueryMotors, 0);
  assertOk(parseBody(parser, "QG"), CommandId::QueryGeneral, 0);
  assertOk(parseBody(parser, "QS"), CommandId::QueryStepPosition, 0);
  assertOk(parseBody(parser, "ES"), CommandId::EmergencyStop, 0);
  assertOk(parseBody(parser, "CS"), CommandId::ClearSteps, 0);
  assertOk(parseBody(parser, "QB"), CommandId::QueryButton, 0);
  assertOk(parseBody(parser, "QN"), CommandId::QueryNodeCount, 0);
  assertOk(parseBody(parser, "QL"), CommandId::QueryLayer, 0);
  assertOk(parseBody(parser, "NI"), CommandId::NodeIncrement, 0);
  assertOk(parseBody(parser, "ND"), CommandId::NodeDecrement, 0);
}

void test_parser_exact_max_line_and_overlong_recovery() {
  EbbParser parser;

  // The pinned buffer limits are load-bearing for the cases below (DEC16).
  TEST_ASSERT_EQUAL_UINT8(63, EbbParser::kMaxLineLength);
  TEST_ASSERT_EQUAL_UINT8(3, EbbParser::kMaxArgs);

  // 6 + 57 = 63 printable characters, exactly the DEC16 limit. Leading zeros
  // are legal strtol input; the value is 0, inside SC,11's 0..65535 range.
  char max_line[80];
  memcpy(max_line, "SC,11,", 6);
  for (int i = 0; i < 57; ++i) max_line[6 + i] = '0';
  max_line[63] = '\0';
  TEST_ASSERT_EQUAL_UINT8(63, static_cast<uint8_t>(strlen(max_line)));
  ParseResult r = parseBody(parser, max_line);
  assertOk(r, CommandId::StepperConfigure, 2);
  TEST_ASSERT_EQUAL_INT32(11, r.command.args[0]);
  TEST_ASSERT_EQUAL_INT32(0, r.command.args[1]);

  // 64 printable characters: the line is discarded through the terminator,
  // flagged once, and the next line is parsed normally.
  char too_long[80];
  memcpy(too_long, "SC,11,", 6);
  for (int i = 0; i < 58; ++i) too_long[6 + i] = '0';
  too_long[64] = '\0';
  TEST_ASSERT_EQUAL_UINT8(64, static_cast<uint8_t>(strlen(too_long)));

  labelManualBody("64-character SC line");
  parser.reset();
  for (const char* p = too_long; *p != '\0'; ++p) parser.feed(static_cast<uint8_t>(*p));
  r = parser.feed('\r');
  assertStatus(r, ParseStatus::LineTooLong);
  r = parser.feed('\n');
  assertStatus(r, ParseStatus::Ignored);

  // Recovery: a fresh command on the same parser instance.
  labelManualBody("QP\\r");
  for (const char* p = "QP"; *p != '\0'; ++p) parser.feed(static_cast<uint8_t>(*p));
  r = parser.feed('\r');
  assertOk(r, CommandId::QueryPen, 0);
}

void test_parser_control_nul_and_garbage_bytes() {
  EbbParser parser;

  // NUL and other control bytes inside a line are malformed, never executed.
  labelManualBody("QP\\x00\\r");
  parser.reset();
  parser.feed(static_cast<uint8_t>('Q'));
  parser.feed(static_cast<uint8_t>('P'));
  parser.feed(0x00);
  ParseResult r = parser.feed('\r');
  assertStatus(r, ParseStatus::MalformedArgument);

  labelManualBody("\\x01\\r");
  parser.reset();
  parser.feed(0x01);
  r = parser.feed('\r');
  assertStatus(r, ParseStatus::MalformedArgument);

  labelManualBody("\\x7f\\r");
  parser.reset();
  parser.feed(0x7f);
  r = parser.feed('\r');
  assertStatus(r, ParseStatus::MalformedArgument);

  labelManualBody("\\x80\\r");
  parser.reset();
  parser.feed(0x80);
  r = parser.feed('\r');
  assertStatus(r, ParseStatus::MalformedArgument);

  // Printable garbage is an unknown command; recovery is immediate.
  assertStatus(parseBody(parser, "!!!"), ParseStatus::UnknownCommand);
  assertStatus(parseBody(parser, "ZZ"), ParseStatus::UnknownCommand);
  assertOk(parseBody(parser, "QP"), CommandId::QueryPen, 0);
}

void test_parser_empty_lines_are_ignored() {
  EbbParser parser;
  assertStatus(parseBody(parser, "", '\r'), ParseStatus::Ignored);
  assertStatus(parseBody(parser, "", '\n'), ParseStatus::Ignored);

  labelManualBody("two bare terminators");
  parser.reset();
  ParseResult r = parser.feed('\r');
  assertStatus(r, ParseStatus::Ignored);
  r = parser.feed('\n');
  assertStatus(r, ParseStatus::Ignored);

  assertOk(parseBody(parser, "QP"), CommandId::QueryPen, 0);
}

// ===========================================================================
// Device adapter unit tests
// ===========================================================================

char g_last_request[160] = {};

void feedRequest(EieiaiDevice& device, const char* request, Response& out) {
  snprintf(g_last_request, sizeof g_last_request, "%s", request);
  out.clear();
  for (const char* p = request; *p != '\0'; ++p) {
    device.feed(static_cast<uint8_t>(*p), out);
  }
}

void assertResponse(const Response& actual, const char* expected) {
  const size_t expected_len = strlen(expected);
  if (actual.length == expected_len &&
      memcmp(actual.bytes, expected, expected_len) == 0) {
    return;
  }
  char actual_esc[512];
  char expected_esc[512];
  escapeBytes(reinterpret_cast<const uint8_t*>(actual.bytes), actual.length, actual_esc,
              sizeof actual_esc);
  escapeBytes(reinterpret_cast<const uint8_t*>(expected), expected_len, expected_esc,
              sizeof expected_esc);
  UnityPrint("request \"");
  UnityPrint(g_last_request);
  UnityPrint("\" ");
  UnityPrint("expected \"");
  UnityPrint(expected_esc);
  UnityPrint("\" actual \"");
  UnityPrint(actual_esc);
  UnityPrint("\"");
  UNITY_PRINT_EOL();
  TEST_FAIL_MESSAGE("device response mismatch");
}

void test_device_version_line_exact_bytes() {
  const char* expected = "EBBv13_and_above Protocol emulated by eieiai V0.1\r\n";

  EieiaiDevice lower;
  lower.reset();
  Response out;
  feedRequest(lower, "v\r", out);
  assertResponse(out, expected);

  EieiaiDevice upper;
  upper.reset();
  feedRequest(upper, "V\r", out);
  assertResponse(out, expected);
}

void test_device_boot_queries_dec18() {
  EieiaiDevice device;
  device.reset();
  Response out;

  feedRequest(device, "QP\r", out);
  assertResponse(out, "1\r\nOK\r\n");

  feedRequest(device, "QG\r", out);
  assertResponse(out, "10\r\nOK\r\n");

  feedRequest(device, "QM\r", out);
  assertResponse(out, "QM,0,0,0,0\r\nOK\r\n");

  feedRequest(device, "QS\r", out);
  assertResponse(out, "0,0\r\nOK\r\n");

  feedRequest(device, "QN\r", out);
  assertResponse(out, "0\r\nOK\r\n");

  feedRequest(device, "QB\r", out);
  assertResponse(out, "0\r\nOK\r\n");

  feedRequest(device, "QL\r", out);
  assertResponse(out, "0\r\nOK\r\n");

  TEST_ASSERT_TRUE(device.machine().penUp());
  TEST_ASSERT_FALSE(device.machine().motorsEnabled());
}

void test_device_uniform_error_line_for_malformed_input() {
  EieiaiDevice device;
  device.reset();
  Response out;

  const char* requests[] = {
      "ZZ\r",
      "SM,1000\r",
      "SM,1000,abc,5\r",
      "SM,1000,16777216,0\r",
      "SM,65536,400,0\r",
      "SM,1000,400,100,1\r",
      "SP,2\r",
      "SP,1,300,11\r",
      "ES,1\r",
      "SL,128\r",
      "SN,4294967296\r",
      "SC,1,1\r",
      "SC,4\r",
      "EM,1,0\r",
      "EM\r",
  };
  for (const char* request : requests) {
    feedRequest(device, request, out);
    assertResponse(out, "unknown CMD\r\n");
  }
}

void test_device_line_length_boundary_63_vs_64() {
  EieiaiDevice device;
  device.reset();
  Response out;

  // 63 characters: `SC,11,` + 57 zeros. A valid accepted-set command, so the
  // only thing under test is the line-length boundary.
  char at_limit[80];
  memcpy(at_limit, "SC,11,", 6);
  for (int i = 0; i < 57; ++i) at_limit[6 + i] = '0';
  at_limit[63] = '\r';
  at_limit[64] = '\0';
  feedRequest(device, at_limit, out);
  assertResponse(out, "OK\r\n");

  // 64 characters: discarded as a whole, one error line, then recovery.
  char over_limit[80];
  memcpy(over_limit, "SC,11,", 6);
  for (int i = 0; i < 58; ++i) over_limit[6 + i] = '0';
  over_limit[64] = '\r';
  over_limit[65] = '\0';
  feedRequest(device, over_limit, out);
  assertResponse(out, "unknown CMD\r\n");

  feedRequest(device, "QP\r", out);
  assertResponse(out, "1\r\nOK\r\n");
}

void test_device_crlf_is_one_command() {
  EieiaiDevice device;
  device.reset();
  Response out;

  feedRequest(device, "QP\r\n", out);
  assertResponse(out, "1\r\nOK\r\n");
}

void test_device_es_reports_and_is_idempotent() {
  EieiaiDevice device;
  device.reset();
  Response out;

  feedRequest(device, "ES\r", out);
  assertResponse(out, "0,0,0,0,0\r\nOK\r\n");

  // Matrix §2.8 / core::Machine: ES is accepted in every state.
  feedRequest(device, "ES\r", out);
  assertResponse(out, "0,0,0,0,0\r\nOK\r\n");

  // The queue is cleared and nothing is executing.
  feedRequest(device, "QM\r", out);
  assertResponse(out, "QM,0,0,0,0\r\nOK\r\n");
  TEST_ASSERT_TRUE(device.machine().penUp());
}

void test_device_tp_is_queued_not_started() {
  EieiaiDevice device;
  device.reset();
  Response out;

  // Pinned shape of qp-queued-not-started.trace (DEC14): a pen action behind
  // an executing move is queued, so QP still reports the started state.
  feedRequest(device, "SM,1000,400,0\r", out);
  assertResponse(out, "OK\r\n");

  feedRequest(device, "TP\r", out);
  assertResponse(out, "OK\r\n");

  feedRequest(device, "QP\r", out);
  assertResponse(out, "1\r\nOK\r\n");

  // The move completes at 1000 ms; the queued toggle then starts (flipping
  // the commanded pen at START) and completes.
  device.advanceTimeMs(1000);
  feedRequest(device, "QP\r", out);
  assertResponse(out, "0\r\nOK\r\n");
}

void test_device_cs_is_the_only_zeroing_primitive() {
  EieiaiDevice device;
  device.reset();
  Response out;

  feedRequest(device, "SM,1000,400,-766\r", out);
  assertResponse(out, "OK\r\n");
  device.advanceTimeMs(1000);

  feedRequest(device, "QS\r", out);
  assertResponse(out, "400,-766\r\nOK\r\n");

  // DEC23: EM leaves positions intact.
  feedRequest(device, "EM,1,1\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QS\r", out);
  assertResponse(out, "400,-766\r\nOK\r\n");

  // CS zeroes them.
  feedRequest(device, "CS\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QS\r", out);
  assertResponse(out, "0,0\r\nOK\r\n");
}

void test_device_ni_nd_and_sn_counters() {
  EieiaiDevice device;
  device.reset();
  Response out;

  feedRequest(device, "SN,5\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "NI\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QN\r", out);
  assertResponse(out, "6\r\nOK\r\n");
  feedRequest(device, "ND\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QN\r", out);
  assertResponse(out, "5\r\nOK\r\n");

  // u32 wrap-around is intended 32-bit behaviour (DEC9), not an error.
  feedRequest(device, "SN,4294967295\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "NI\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QN\r", out);
  assertResponse(out, "0\r\nOK\r\n");
}

void test_device_sl_ql_layer_range() {
  EieiaiDevice device;
  device.reset();
  Response out;

  feedRequest(device, "SL,0\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QL\r", out);
  assertResponse(out, "0\r\nOK\r\n");

  feedRequest(device, "SL,127\r", out);
  assertResponse(out, "OK\r\n");
  feedRequest(device, "QL\r", out);
  assertResponse(out, "127\r\nOK\r\n");

  // Rejected values leave the layer untouched.
  feedRequest(device, "SL,128\r", out);
  assertResponse(out, "unknown CMD\r\n");
  feedRequest(device, "QL\r", out);
  assertResponse(out, "127\r\nOK\r\n");
}

}  // namespace

int main() {
  resolveFixtureDir();
  UNITY_BEGIN();

  // Frozen eieiai corpus: all 43 EBB scenarios, named in the table above.
  for (size_t i = 0; i < kFixtureCaseCount; ++i) {
    UnityDefaultTestRun(kFixtureCases[i].run, kFixtureCases[i].name, __LINE__);
  }
  RUN_TEST(test_fixture_corpus_is_fully_replayed);

  // Pure parser: framing, classification, ranges, buffer boundaries.
  RUN_TEST(test_parser_version_and_case_insensitive_commands);
  RUN_TEST(test_parser_cr_lf_and_crlf);
  RUN_TEST(test_parser_unknown_and_malformed_are_distinguishable);
  RUN_TEST(test_parser_int32_bounds_and_sm_limits);
  RUN_TEST(test_parser_em_sc_sp_tp_ranges);
  RUN_TEST(test_parser_sn_u32_and_sl_range);
  RUN_TEST(test_parser_argumentless_queries_take_no_args);
  RUN_TEST(test_parser_exact_max_line_and_overlong_recovery);
  RUN_TEST(test_parser_control_nul_and_garbage_bytes);
  RUN_TEST(test_parser_empty_lines_are_ignored);
  RUN_TEST(test_parser_fuzz_corpus_recovers_per_line);

  // Device adapter: framing, boot bytes, uniform errors, ES, pen, counters.
  RUN_TEST(test_device_version_line_exact_bytes);
  RUN_TEST(test_device_boot_queries_dec18);
  RUN_TEST(test_device_uniform_error_line_for_malformed_input);
  RUN_TEST(test_device_line_length_boundary_63_vs_64);
  RUN_TEST(test_device_crlf_is_one_command);
  RUN_TEST(test_device_es_reports_and_is_idempotent);
  RUN_TEST(test_device_tp_is_queued_not_started);
  RUN_TEST(test_device_cs_is_the_only_zeroing_primitive);
  RUN_TEST(test_device_ni_nd_and_sn_counters);
  RUN_TEST(test_device_sl_ql_layer_range);

  return UNITY_END();
}
