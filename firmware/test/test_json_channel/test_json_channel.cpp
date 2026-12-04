#include <unity.h>
#include <string.h>
#include "core/config.hpp"
#include "core/job_control.hpp"
#include "core/wifi_config.hpp"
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

void test_i2so_board_hello_and_pin_roundtrip() {
  MemStorage storage;
  ConfigManager cfg(BoardId::MksDlc32, storage);
  cfg.load();
  EieiaiDevice dev;
  dev.attachConfig(&cfg);
  dev.reset();

  Response out;
  feedLine(dev, "{\"cmd\":\"hello\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"board\":\"mks-dlc32\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"mcu\":\"esp32\""));

  feedLine(dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"step\":\"I2SO.1\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"dir\":\"I2SO.2\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"enable\":\"I2SO.0\""));

  // Remap motor2 step/dir via I2SO.3/I2SO.4 (Z slot on DLC32)
  feedLine(dev, "{\"cmd\":\"config.set\",\"config\":{\"motor2\":{\"pins\":{\"step\":\"I2SO.3\",\"dir\":\"I2SO.4\"}}}}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  feedLine(dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"step\":\"I2SO.3\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"dir\":\"I2SO.4\""));
}

void test_wifi_hello_and_config_password_redacted() {
  MemStorage storage;
  ConfigManager uno_cfg(BoardId::UnoCncV3, storage);
  uno_cfg.load();
  EieiaiDevice uno_dev;
  uno_dev.attachConfig(&uno_cfg);
  uno_dev.reset();

  Response out;
  feedLine(uno_dev, "{\"cmd\":\"hello\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"wifi\":false"));

  ConfigManager esp_cfg(BoardId::MksDlc32, storage);
  esp_cfg.load();
  WifiCredentials wifi{};
  setWifiCredentials(wifi, "HomeNet", "secret123");
  setWifiApConfig(wifi, "eieiai", "eieiai", "appass123");
  bool saved_called = false;
  EieiaiDevice esp_dev;
  esp_dev.attachConfig(&esp_cfg);
  esp_dev.attachWifi(
      &wifi, [](void* ctx) { *static_cast<bool*>(ctx) = true; }, &saved_called);
  esp_dev.reset();

  feedLine(esp_dev, "{\"cmd\":\"hello\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"wifi\":true"));

  feedLine(esp_dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"hostname\":\"eieiai\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"apSsid\":\"eieiai\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"apHasPassword\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ssid\":\"HomeNet\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"hasPassword\":true"));
  // Passwords must NEVER be readable
  TEST_ASSERT_NULL(strstr(out.bytes, "secret123"));
  TEST_ASSERT_NULL(strstr(out.bytes, "appass123"));

  // Update hostname & SSID without touching existing passwords
  feedLine(
      esp_dev,
      "{\"cmd\":\"config.set\",\"persist\":true,\"config\":{\"wifi\":{\"hostname\":\"eggbot-lab\",\"ssid\":\"LabWifi\"}}}\n",
      out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_TRUE(saved_called);
  TEST_ASSERT_EQUAL_STRING("eggbot-lab", wifi.hostname);
  TEST_ASSERT_EQUAL_STRING("LabWifi", wifi.ssid);
  TEST_ASSERT_EQUAL_STRING("secret123", wifi.password);
  TEST_ASSERT_EQUAL_STRING("appass123", wifi.ap_password);

  // Reject invalid short AP password
  feedLine(
      esp_dev,
      "{\"cmd\":\"config.set\",\"config\":{\"wifi\":{\"apPassword\":\"123\"}}}\n",
      out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":false"));
}

void test_wifi_disable_and_status_dhcp_ip() {
  MemStorage storage;
  ConfigManager esp_cfg(BoardId::MksDlc32, storage);
  esp_cfg.load();
  WifiCredentials wifi{};
  TEST_ASSERT_TRUE(wifi.enabled);
  WifiRuntimeStatus wifi_rt{};
  wifi_rt.mode = WifiRuntimeMode::Station;
  memcpy(wifi_rt.ip, "192.168.178.42", 15);

  EieiaiDevice dev;
  dev.attachConfig(&esp_cfg);
  dev.attachWifi(&wifi, nullptr, nullptr, &wifi_rt);
  dev.reset();

  Response out;
  feedLine(dev, "{\"cmd\":\"status\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"wifiMode\":\"sta\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ip\":\"192.168.178.42\""));

  feedLine(dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"enabled\":true"));

  feedLine(dev, "{\"cmd\":\"config.set\",\"persist\":true,\"config\":{\"wifi\":{\"enabled\":false}}}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_FALSE(wifi.enabled);

  feedLine(dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"enabled\":false"));
  TEST_ASSERT_TRUE(eieiai::protocol::json::detail::validateJsonSyntax(out.bytes));
}

struct MockJobFs {
  char buf[512] = {};
  uint32_t len = 0;
  bool open = false;
  JobControlState* state = nullptr;
};

static bool mockBegin(void* ctx, const char* name, uint32_t size) {
  auto* fs = static_cast<MockJobFs*>(ctx);
  fs->len = 0;
  fs->open = true;
  fs->state->beginUpload(name, size);
  return true;
}
static bool mockWrite(void* ctx, const char* data, uint16_t len, uint32_t* out_written) {
  auto* fs = static_cast<MockJobFs*>(ctx);
  if (!fs->open || fs->len + len > sizeof(fs->buf)) return false;
  memcpy(fs->buf + fs->len, data, len);
  fs->len += len;
  if (out_written) *out_written = fs->len;
  return true;
}
static bool mockEnd(void* ctx, uint32_t* out_size) {
  auto* fs = static_cast<MockJobFs*>(ctx);
  if (!fs->open) return false;
  fs->open = false;
  fs->state->finishUpload(fs->len);
  if (out_size) *out_size = fs->len;
  return true;
}
static bool mockStart(void* ctx) {
  return static_cast<MockJobFs*>(ctx)->state->start();
}
static bool mockPause(void* ctx) {
  return static_cast<MockJobFs*>(ctx)->state->pause();
}
static bool mockResume(void* ctx) {
  return static_cast<MockJobFs*>(ctx)->state->resume();
}
static void mockAbort(void* ctx) {
  static_cast<MockJobFs*>(ctx)->state->abort();
}

void test_job_storage_upload_lifecycle_and_plot_lock() {
  MemStorage storage;
  ConfigManager esp_cfg(BoardId::Esp32D1R32, storage);
  esp_cfg.load();

  JobControlState job_state{};
  job_state.storage_supported = true;
  job_state.storage_total = 1000000u;
  job_state.storage_free = 950000u;

  MockJobFs fs{};
  fs.state = &job_state;
  JobStorageHooks hooks{};
  hooks.begin_upload = mockBegin;
  hooks.write_chunk = mockWrite;
  hooks.end_upload = mockEnd;
  hooks.start_job = mockStart;
  hooks.pause_job = mockPause;
  hooks.resume_job = mockResume;
  hooks.abort_job = mockAbort;
  hooks.ctx = &fs;

  EieiaiDevice dev;
  dev.attachConfig(&esp_cfg);
  dev.attachJobControl(&job_state, &hooks);
  dev.reset();

  Response out;
  feedLine(dev, "{\"cmd\":\"hello\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"job-storage\""));

  feedLine(dev, "{\"cmd\":\"job.begin\",\"name\":\"test.ebb\",\"size\":14}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));

  feedLine(dev, "{\"cmd\":\"job.chunk\",\"data\":\"SM,100,10,0\\n\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));

  feedLine(dev, "{\"cmd\":\"job.end\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_EQUAL_UINT32(12u, fs.len);
  TEST_ASSERT_EQUAL_STRING("SM,100,10,0\n", fs.buf);

  feedLine(dev, "{\"cmd\":\"job.start\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));

  feedLine(dev, "{\"cmd\":\"status\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"jobState\":\"running\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"storageFreeBytes\":950000"));
  TEST_ASSERT_TRUE(eieiai::protocol::json::detail::validateJsonSyntax(out.bytes));

  // External motion and config.set must be rejected while plot is active
  feedLine(dev, "{\"cmd\":\"config.set\",\"config\":{\"eggAxis\":\"motor2\"}}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"plot_active\""));

  feedLine(dev, "{\"cmd\":\"job.pause\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  feedLine(dev, "{\"cmd\":\"job.resume\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  feedLine(dev, "{\"cmd\":\"job.abort\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_TRUE(job_state.state == JobState::Idle);
}

void test_access_password_auth_gating_and_redaction() {
  MemStorage storage;
  ConfigManager esp_cfg(BoardId::Esp32D1R32, storage);
  esp_cfg.load();

  AccessControl access{};
  access.setPassword("egg1234");

  EieiaiDevice dev;
  dev.attachConfig(&esp_cfg);
  dev.attachAccessControl(&access);
  dev.reset();
  dev.setActiveChannel(ClientChannel::WebSocket);

  Response out;
  feedLine(dev, "{\"cmd\":\"hello\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"authRequired\":true"));

  // config.get must report hasAccessPassword:true without leaking password
  feedLine(dev, "{\"cmd\":\"config.get\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"hasAccessPassword\":true"));
  TEST_ASSERT_NULL(strstr(out.bytes, "egg1234"));

  // Unauthenticated mutating command is rejected
  feedLine(dev, "{\"cmd\":\"config.set\",\"config\":{\"eggAxis\":\"motor2\"}}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"unauthorized\""));

  // Wrong password rejected
  feedLine(dev, "{\"cmd\":\"auth\",\"password\":\"wrong\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"invalid_password\""));

  // Correct password unlocks channel
  feedLine(dev, "{\"cmd\":\"auth\",\"password\":\"egg1234\"}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));

  feedLine(dev, "{\"cmd\":\"config.set\",\"config\":{\"eggAxis\":\"motor2\"}}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
}

void test_job_speed_scales_internal_playback_moves() {
  MemStorage storage;
  ConfigManager esp_cfg(BoardId::Esp32D1R32, storage);
  esp_cfg.load();

  JobControlState job_state{};
  job_state.storage_supported = true;
  JobStorageHooks hooks{};

  EieiaiDevice dev;
  dev.attachConfig(&esp_cfg);
  dev.attachJobControl(&job_state, &hooks);
  dev.reset();

  Response out;
  feedLine(dev, "{\"cmd\":\"job.speed\",\"percent\":5}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"invalid_args\""));

  feedLine(dev, "{\"cmd\":\"job.speed\",\"percent\":200}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_EQUAL_UINT16(200u, job_state.speed_pct);

  // Simulate internal playback of SM,1000,10,0 at 200% speed -> 500 ms
  dev.setInternalFeed(true);
  feedLine(dev, "SM,1000,10,0\n", out);
  dev.setInternalFeed(false);
  TEST_ASSERT_TRUE(dev.machine().busy());
  dev.advanceTimeMs(500);
  TEST_ASSERT_FALSE(dev.machine().busy());
  TEST_ASSERT_EQUAL_INT32(10, dev.machine().positionSteps(0));
}

void test_baud_command_sets_pending_rate_and_rejects_invalid() {
  EieiaiDevice dev;
  dev.reset();
  Response out;

  feedLine(dev, "{\"cmd\":\"baud\",\"rate\":115200}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"cmd\":\"baud\""));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"rate\":115200"));
  TEST_ASSERT_EQUAL_UINT32(115200u, dev.takePendingBaudRate());
  TEST_ASSERT_EQUAL_UINT32(0u, dev.takePendingBaudRate());

  feedLine(dev, "{\"cmd\":\"baud\",\"rate\":9600}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":true"));
  TEST_ASSERT_EQUAL_UINT32(9600u, dev.takePendingBaudRate());

  feedLine(dev, "{\"cmd\":\"baud\",\"rate\":12345}\n", out);
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"ok\":false"));
  TEST_ASSERT_NOT_NULL(strstr(out.bytes, "\"error\":\"invalid_args\""));
  TEST_ASSERT_EQUAL_UINT32(0u, dev.takePendingBaudRate());
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_hello_and_status);
  RUN_TEST(test_config_get_set_and_reset_roundtrip);
  RUN_TEST(test_interleaved_ebb_and_es_clear);
  RUN_TEST(test_malformed_json_recovers_cleanly);
  RUN_TEST(test_i2so_board_hello_and_pin_roundtrip);
  RUN_TEST(test_wifi_hello_and_config_password_redacted);
  RUN_TEST(test_wifi_disable_and_status_dhcp_ip);
  RUN_TEST(test_job_storage_upload_lifecycle_and_plot_lock);
  RUN_TEST(test_access_password_auth_gating_and_redaction);
  RUN_TEST(test_job_speed_scales_internal_playback_moves);
  RUN_TEST(test_baud_command_sets_pending_rate_and_rejects_invalid);
  return UNITY_END();
}
