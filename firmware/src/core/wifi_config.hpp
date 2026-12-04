#pragma once

// Portable Wi-Fi provisioning state machine & credential model for Wi-Fi-capable targets.
// Pure C++: no Arduino headers, no heap.

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace eieiai::core {

inline constexpr uint32_t kWifiBootApWindowMs = 60000u;

struct WifiCredentials {
  bool enabled = true;
  char ssid[33] = {};
  char password[65] = {};
  char hostname[33] = "eieiai";
  char ap_ssid[33] = "eieiai";
  char ap_password[65] = {};

  bool hasSsid() const { return ssid[0] != '\0'; }
};

enum class WifiRuntimeMode : uint8_t {
  Off = 0,
  Ap = 1,
  StaConnecting = 2,
  Station = 3,
};

struct WifiRuntimeStatus {
  WifiRuntimeMode mode = WifiRuntimeMode::Off;
  char ip[16] = {};
};

inline const char* wifiModeName(WifiRuntimeMode m) {
  switch (m) {
    case WifiRuntimeMode::Off: return "off";
    case WifiRuntimeMode::Ap: return "ap";
    case WifiRuntimeMode::StaConnecting: return "sta_connecting";
    case WifiRuntimeMode::Station: return "sta";
  }
  return "off";
}

inline bool setWifiCredentials(WifiCredentials& dst, const char* ssid, const char* password) {
  if (!ssid) return false;
  const size_t ssid_len = strlen(ssid);
  const size_t pass_len = password ? strlen(password) : 0u;
  if (ssid_len > 32u || pass_len > 64u) return false;
  if (ssid != dst.ssid) {
    memset(dst.ssid, 0, sizeof(dst.ssid));
    if (ssid_len > 0u) memcpy(dst.ssid, ssid, ssid_len);
  }
  if (password != dst.password) {
    memset(dst.password, 0, sizeof(dst.password));
    if (pass_len > 0u) memcpy(dst.password, password, pass_len);
  }
  return true;
}

inline bool setWifiApConfig(WifiCredentials& dst, const char* hostname,
                            const char* ap_ssid, const char* ap_password) {
  if (!hostname || !ap_ssid) return false;
  const size_t host_len = strlen(hostname);
  const size_t ap_len = strlen(ap_ssid);
  const size_t pass_len = ap_password ? strlen(ap_password) : 0u;
  if (host_len == 0u || host_len > 32u || ap_len == 0u || ap_len > 32u) return false;
  if (pass_len > 0u && (pass_len < 8u || pass_len > 63u)) return false;
  if (hostname != dst.hostname) {
    memset(dst.hostname, 0, sizeof(dst.hostname));
    memcpy(dst.hostname, hostname, host_len);
  }
  if (ap_ssid != dst.ap_ssid) {
    memset(dst.ap_ssid, 0, sizeof(dst.ap_ssid));
    memcpy(dst.ap_ssid, ap_ssid, ap_len);
  }
  if (ap_password != dst.ap_password) {
    memset(dst.ap_password, 0, sizeof(dst.ap_password));
    if (pass_len > 0u) memcpy(dst.ap_password, ap_password, pass_len);
  }
  return true;
}

enum class WifiPhase : uint8_t {
  ApWindow = 0,    // First 60s after boot: always serves AP "eieiai" (192.168.4.1)
  ApFallback = 1,  // >60s with no SSID configured: keep serving AP "eieiai"
  Station = 2,     // >60s with SSID configured: switched to STA client mode
};

class WifiBootStateMachine {
 public:
  void begin(uint32_t now_ms, bool /*has_ssid*/) {
    boot_ms_ = now_ms;
    phase_ = WifiPhase::ApWindow;
  }

  /// Advance state machine. Returns true once when transitioning from ApWindow -> Station.
  bool step(uint32_t now_ms, bool has_ssid) {
    if (phase_ != WifiPhase::ApWindow) return false;
    if (static_cast<uint32_t>(now_ms - boot_ms_) < kWifiBootApWindowMs) return false;
    if (has_ssid) {
      phase_ = WifiPhase::Station;
      return true;
    }
    phase_ = WifiPhase::ApFallback;
    return false;
  }

  uint32_t apRemainingMs(uint32_t now_ms) const {
    if (phase_ != WifiPhase::ApWindow) return 0u;
    const uint32_t elapsed = static_cast<uint32_t>(now_ms - boot_ms_);
    return elapsed >= kWifiBootApWindowMs ? 0u : (kWifiBootApWindowMs - elapsed);
  }

  WifiPhase phase() const { return phase_; }

  void forceStation() { phase_ = WifiPhase::Station; }

 private:
  uint32_t boot_ms_ = 0;
  WifiPhase phase_ = WifiPhase::ApWindow;
};

}  // namespace eieiai::core
