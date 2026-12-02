#include <unity.h>
#include "core/machine.hpp"
#include "protocol/ebb/ebb_parser.hpp"
#include "protocol/json/json_channel.hpp"
#include "platform/native/native_hal.hpp"

void setUp() {}
void tearDown() {}

// Boot safety invariants (matrix §2.2), asserted against the canonical M1
// Machine API since issue 010 subsumed the placeholder struct. Upgraded, not
// weakened: the original four asserts (pen up, motors disabled, two zero
// positions) all survive, expressed through the wire-abstract axis naming
// (matrix §2.6), plus state/queue/busy.
void test_boot_safety_invariants() {
  eieiai::core::Machine m;
  TEST_ASSERT_TRUE(m.state() == eieiai::core::MachineState::BOOT);
  TEST_ASSERT_TRUE(m.penUp());                  // pen up at boot
  TEST_ASSERT_FALSE(m.motorsEnabled());        // motors disabled at boot
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(0));
  TEST_ASSERT_EQUAL_INT32(0, m.positionSteps(1));
  TEST_ASSERT_EQUAL_UINT8(0, m.queueDepth());  // queue empty at boot
  TEST_ASSERT_FALSE(m.busy());
}

void test_skeleton_headers_compile() {
  TEST_ASSERT_EQUAL_STRING("eieiai-0.1.0", eieiai::core::kFirmwareVersion);
  eieiai::protocol::ebb::EbbParser ebb;
  eieiai::protocol::json::JsonChannel json;
  eieiai::platform::native::NativeHal hal;
  (void)ebb;
  (void)json;
  (void)hal;
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_boot_safety_invariants);
  RUN_TEST(test_skeleton_headers_compile);
  return UNITY_END();
}
