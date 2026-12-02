#include <unity.h>
#include <string.h>
#include "core/config.hpp"
#include "protocol/eieiai/eieiai_device.hpp"
#include "protocol/json/json_channel.hpp"

using namespace eieiai::core;
using namespace eieiai::protocol::eieiai;
using namespace eieiai::protocol::json;

class MemStorage : public ConfigStorage {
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

 private:
  uint8_t buf_[128] = {};
  bool has_data_ = false;
};

static void feedLine(EieiaiDevice& dev, const char* line, Response& out) {
  out.clear();
  for (size_t i = 0; line[i] != '\0'; ++i) {
    dev.feed(static_cast<uint8_t>(line[i]), out);
  }
}

void setUp() {}
void tearDown() {}

void test_hello_and_status() {
  MemStorage storage;
  ConfigManager cfg(BoardId::MegaPi, storage);
  cfg.load();
  EieiaiDevice dev;
  dev.attachConfig(&cfg);
  dev.reset();

  Response out;
  feedLine(dev, "{\"cmd\":\"hello\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"cmd\":\"hello\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"board\":\"megapi\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"mcu\":\"atmega2560\""));

  feedLine(dev, "{\"cmd\":\"status\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"state\":\"IDLE\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"queueCap\":16"));
}

void test_config_get_set_and_reset_roundtrip() {
  MemStorage storage;
  ConfigManager cfg(BoardId::UnoCncV3, storage);
  cfg.load();
  EieiaiDevice dev;
  dev.attachConfig(&cfg);
  dev.reset();

  Response out;
  feedLine(dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"configSource\":\"default_empty\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"eggAxis\":\"motor1\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"step\":\"D2\""));

  // Valid config.set with persist=true
  feedLine(
      dev,
      "{\"cmd\":\"config.set\",\"persist\":true,\"config\":{"
      "\"eggAxis\":\"motor2\","
      "\"motor1\":{\"stepsPerRev\":400,\"microstepping\":32,\"invertDirection\":true},"
      "\"servo\":{\"upPosition\":15000,\"downPosition\":21000},"
      "\"motion\":{\"maxSpeedSps\":2500,\"maxAccelSps2\":9000,\"junctionDeviation\":0.04},"
      "\"safety\":{\"idleTimeoutMs\":15000}"
      "}}\n",
      out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"persisted\":true"));

  TEST_ASSERT_EQUAL_UINT8(1, cfg.config().egg_axis);
  TEST_ASSERT_EQUAL_UINT16(400, cfg.config().motor[0].steps_per_rev);
  TEST_ASSERT_EQUAL_UINT8(32, cfg.config().motor[0].microstepping);
  TEST_ASSERT_TRUE(cfg.config().motor[0].invert_dir);
  TEST_ASSERT_EQUAL_UINT16(15000, cfg.config().servo.up_pos);
  TEST_ASSERT_EQUAL_UINT32(2500, cfg.config().max_speed_sps[0]);
  TEST_ASSERT_EQUAL_UINT32(15000, cfg.config().idle_timeout_ms);

  // Invalid config.set (D0 reserved + stepsPerRev 0) must not mutate active config
  feedLine(
      dev,
      "{\"cmd\":\"config.set\",\"persist\":true,\"config\":{"
      "\"motor1\":{\"stepsPerRev\":0,\"pins\":{\"step\":\"D0\"}}}}\n",
      out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":false"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"error\":\"invalid_config\""));
  TEST_ASSERT_EQUAL_UINT16(400, cfg.config().motor[0].steps_per_rev);

  // Reset restores defaults
  feedLine(dev, "{\"cmd\":\"config.reset\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"configSource\":\"default_empty\""));
  TEST_ASSERT_EQUAL_UINT8(0, cfg.config().egg_axis);
}

void test_interleaved_ebb_and_es_clear() {
  MemStorage storage;
  ConfigManager cfg(BoardId::UnoCncV3, storage);
  cfg.load();
  EieiaiDevice dev;
  dev.attachConfig(&cfg);
  dev.reset();

  Response out;
  feedLine(dev, "SM,1000,200,0\r", out);
  TEST_ASSERT_EQUAL_STRING("OK\r\n", out.bytes);

  // config.set rejected while RUNNING
  feedLine(dev, "{\"cmd\":\"config.set\",\"config\":{\"eggAxis\":\"motor2\"}}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":false"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"error\":\"busy\""));

  // ES latches ESTOP; SM is rejected until es.clear
  feedLine(dev, "ES\r", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "OK\r\n"));
  feedLine(dev, "SM,100,10,0\r", out);
  TEST_ASSERT_EQUAL_STRING("unknown CMD\r\n", out.bytes);

  feedLine(dev, "{\"cmd\":\"es.clear\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"state\":\"IDLE\""));

  // SM works again after es.clear
  feedLine(dev, "SM,100,10,0\r", out);
  TEST_ASSERT_EQUAL_STRING("OK\r\n", out.bytes);
}

void test_malformed_json_recovers_cleanly() {
  EieiaiDevice dev;
  dev.reset();
  Response out;
  feedLine(dev, "{not valid json\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":false"));
  feedLine(dev, "v\r", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "EBBv13"));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_hello_and_status);
  RUN_TEST(test_config_get_set_and_reset_roundtrip);
  RUN_TEST(test_interleaved_ebb_and_es_clear);
  RUN_TEST(test_malformed_json_recovers_cleanly);
  return UNITY_END();
}
