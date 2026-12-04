#pragma once

// ESP32 Wi-Fi provisioning AP ("eieiai" @ 192.168.4.1) + 60s boot AP -> STA transition.

#if defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <stdio.h>
#include "core/config.hpp"
#include "core/wifi_config.hpp"
#include "platform/esp32/esp32_hal.hpp"
#include "platform/esp32/esp32_job.hpp"
#include "platform/esp32/esp32_ws.hpp"
#include "protocol/eieiai/eieiai_device.hpp"
#include "protocol/json/json_channel.hpp"

namespace eieiai::platform::esp32 {

struct Esp32WifiPortal {
  ::eieiai::core::WifiCredentials creds{};
  ::eieiai::core::WifiBootStateMachine sm{};
  ::eieiai::core::WifiRuntimeStatus runtime{};
  ::eieiai::core::ConfigManager* cfg_mgr = nullptr;
  ::eieiai::protocol::eieiai::EieiaiDevice* device = nullptr;
  WebServer server{80};
  bool initialized = false;
  bool radio_active = false;
  char last_notice[96] = {};
};

inline Esp32WifiPortal& wifiPortal() {
  static Esp32WifiPortal p;
  return p;
}

inline void loadWifiCredentials(::eieiai::core::WifiCredentials& out) {
  Preferences prefs;
  if (!prefs.begin("eieiai_wifi", true)) return;
  out.enabled = prefs.getBool("en", true);
  const String s = prefs.getString("ssid", "");
  const String pw = prefs.getString("pass", "");
  const String host = prefs.getString("host", "eieiai");
  const String ap_s = prefs.getString("ap_ssid", "eieiai");
  const String ap_pw = prefs.getString("ap_pass", "");
  prefs.end();
  ::eieiai::core::setWifiCredentials(out, s.c_str(), pw.c_str());
  ::eieiai::core::setWifiApConfig(out, host.c_str(), ap_s.c_str(), ap_pw.c_str());
}

inline bool saveWifiCredentials(const ::eieiai::core::WifiCredentials& creds) {
  Preferences prefs;
  if (!prefs.begin("eieiai_wifi", false)) return false;
  prefs.putBool("en", creds.enabled);
  prefs.putString("ssid", creds.ssid);
  prefs.putString("pass", creds.password);
  prefs.putString("host", creds.hostname);
  prefs.putString("ap_ssid", creds.ap_ssid);
  prefs.putString("ap_pass", creds.ap_password);
  prefs.end();
  return true;
}

inline void setRuntimeStatus(::eieiai::core::WifiRuntimeMode mode, const char* ip) {
  auto& rt = wifiPortal().runtime;
  rt.mode = mode;
  memset(rt.ip, 0, sizeof(rt.ip));
  if (ip) {
    strncpy(rt.ip, ip, sizeof(rt.ip) - 1);
  }
}

inline void stopWifiRadio() {
  auto& p = wifiPortal();
  wsServer().stop();
  MDNS.end();
  WiFi.softAPdisconnect(true);
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
  p.radio_active = false;
  setRuntimeStatus(::eieiai::core::WifiRuntimeMode::Off, "");
}

inline void startSoftAp(const ::eieiai::core::WifiCredentials& creds) {
  WiFi.mode(WIFI_AP);
  WiFi.setHostname(creds.hostname);
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1),
                    IPAddress(255, 255, 255, 0));
  const char* ap_pass = creds.ap_password[0] != '\0' ? creds.ap_password : nullptr;
  WiFi.softAP(creds.ap_ssid, ap_pass);
  MDNS.end();
  MDNS.begin(creds.hostname);
  wsServer().begin();
  wifiPortal().radio_active = true;
  setRuntimeStatus(::eieiai::core::WifiRuntimeMode::Ap, "192.168.4.1");
}

inline void startStation(const ::eieiai::core::WifiCredentials& creds) {
  if (!creds.hasSsid()) return;
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(creds.hostname);
  WiFi.begin(creds.ssid, creds.password);
  MDNS.end();
  MDNS.begin(creds.hostname);
  wsServer().begin();
  wifiPortal().radio_active = true;
  setRuntimeStatus(::eieiai::core::WifiRuntimeMode::StaConnecting, "");
}

inline void startApSta(const ::eieiai::core::WifiCredentials& creds) {
  if (!creds.hasSsid()) {
    startSoftAp(creds);
    return;
  }
  WiFi.mode(WIFI_AP_STA);
  WiFi.setHostname(creds.hostname);
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1),
                    IPAddress(255, 255, 255, 0));
  const char* ap_pass = creds.ap_password[0] != '\0' ? creds.ap_password : nullptr;
  WiFi.softAP(creds.ap_ssid, ap_pass);
  WiFi.begin(creds.ssid, creds.password);
  MDNS.end();
  MDNS.begin(creds.hostname);
  wsServer().begin();
  wifiPortal().radio_active = true;
  setRuntimeStatus(::eieiai::core::WifiRuntimeMode::StaConnecting, "");
}

inline String htmlEscape(const char* s) {
  String out;
  for (; s && *s; ++s) {
    if (*s == '&') out += F("&amp;");
    else if (*s == '<') out += F("&lt;");
    else if (*s == '>') out += F("&gt;");
    else if (*s == '"') out += F("&quot;");
    else out += *s;
  }
  return out;
}

inline void handleRoot() {
  auto& p = wifiPortal();
  if (!p.cfg_mgr) {
    p.server.send(500, "text/plain", "ConfigManager not attached");
    return;
  }
  const auto& cfg = p.cfg_mgr->config();
  const auto board = p.cfg_mgr->board();
  const uint32_t rem_s = (p.sm.apRemainingMs(millis()) + 999u) / 1000u;

  String html;
  html.reserve(3200);
  html += F("<!doctype html><html><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>Ei-Ei-Ai Setup</title><style>"
            "body{font-family:system-ui,sans-serif;max-width:640px;margin:20px auto;padding:0 14px;background:#111827;color:#f3f4f6}"
            "h1{font-size:1.3rem;margin:0 0 8px}h2{font-size:1rem;margin:18px 0 8px;color:#93c5fd}"
            ".card{background:#1f2937;border:1px solid #374151;border-radius:10px;padding:14px;margin:12px 0}"
            "label{display:block;font-size:.85rem;margin:8px 0 3px;color:#d1d5db}"
            "input,select{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid #4b5563;background:#111827;color:#f9fafb}"
            ".row{display:grid;grid-template-columns:1fr 1fr;gap:10px}"
            "button{margin-top:12px;padding:9px 14px;border:0;border-radius:6px;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}"
            "button.sec{background:#374151;margin-right:8px}"
            ".msg{background:#065f46;padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.9rem}"
            ".meta{font-size:.85rem;color:#9ca3af}"
            "</style></head><body><h1>Ei-Ei-Ai Controller Setup</h1>");

  html += F("<div class='meta'>Board: <b>");
  html += ::eieiai::protocol::json::JsonChannel::boardName(board);
  html += F("</b> &middot; Host: <b>");
  html += htmlEscape(p.creds.hostname);
  html += F("</b> &middot; Wi-Fi: <b>");
  if (p.sm.phase() == ::eieiai::core::WifiPhase::ApWindow) {
    html += F("AP \"");
    html += htmlEscape(p.creds.ap_ssid);
    html += F("\" (");
    html += String(rem_s);
    html += F("s left before STA)");
  } else if (p.sm.phase() == ::eieiai::core::WifiPhase::Station) {
    if (WiFi.status() == WL_CONNECTED) {
      html += F("STA ");
      html += WiFi.localIP().toString();
    } else {
      html += F("STA connecting...");
    }
  } else {
    html += F("AP \"");
    html += htmlEscape(p.creds.ap_ssid);
    html += F("\" (no home Wi-Fi configured)");
  }
  html += F("</b></div>");

  if (p.last_notice[0] != '\0') {
    html += F("<div class='msg'>");
    html += htmlEscape(p.last_notice);
    html += F("</div>");
    p.last_notice[0] = '\0';
  }

  html += F("<form method='POST' action='/save'>"
            "<div class='card'><h2>Device &amp; Wi-Fi</h2>"
            "<label><input style='width:auto' type='checkbox' name='wifi_en' value='1'");
  if (p.creds.enabled) html += F(" checked");
  html += F("> Enable Wi-Fi (uncheck to disable Wi-Fi radio)</label>"
            "<label>Hostname</label>"
            "<input name='host' maxlength='32' required value='");
  html += htmlEscape(p.creds.hostname);
  html += F("'><div class='row'><div><label>Setup AP SSID (after reboot)</label>"
            "<input name='ap_ssid' maxlength='32' required value='");
  html += htmlEscape(p.creds.ap_ssid);
  html += F("'></div><div><label>Setup AP Password (blank = open, or 8+ chars)</label>"
            "<input type='password' name='ap_pass' maxlength='63' value='");
  html += htmlEscape(p.creds.ap_password);
  html += F("'></div></div>"
            "<label>Home Wi-Fi SSID (leave blank to stay in AP mode)</label>"
            "<input name='ssid' maxlength='32' value='");
  html += htmlEscape(p.creds.ssid);
  html += F("'><label>Home Wi-Fi Password</label>"
            "<input type='password' name='pass' maxlength='64' value='");
  html += htmlEscape(p.creds.password);
  html += F("'></div>");

  html += F("<div class='card'><h2>Motors &amp; Kinematics</h2>"
            "<label>Egg Rotation Axis</label><select name='egg_axis'>"
            "<option value='0'");
  if (cfg.egg_axis == 0) html += F(" selected");
  html += F(">Motor 1 (X)</option><option value='1'");
  if (cfg.egg_axis == 1) html += F(" selected");
  html += F(">Motor 2 (Y)</option></select>");

  for (int i = 0; i < 2; ++i) {
    const auto& m = cfg.motor[i];
    const String idx = String(i);
    html += "<div class='row'><div><label>Motor " + String(i + 1) + " Steps/Rev</label>"
            "<input type='number' name='spr" + idx + "' min='1' max='6400' value='" +
            String(m.steps_per_rev) + "'></div><div><label>Microstepping</label><select name='ms" + idx + "'>";
    const uint8_t ms_opts[] = {1, 2, 4, 8, 16, 32};
    for (uint8_t opt : ms_opts) {
      html += "<option value='" + String(opt) + "'";
      if (m.microstepping == opt) html += F(" selected");
      html += ">1/" + String(opt) + "</option>";
    }
    html += "</select></div></div><label><input style='width:auto' type='checkbox' name='inv" + idx +
            "' value='1'" + (m.invert_dir ? " checked" : "") + "> Invert Motor " + String(i + 1) +
            " Direction</label>";
  }
  html += F("</div>");

  html += F("<div class='card'><h2>Pen Servo &amp; Safety</h2><div class='row'>"
            "<div><label>Pen Up Position</label><input type='number' name='up_pos' min='1000' max='35000' value='");
  html += String(cfg.servo.up_pos);
  html += F("'></div><div><label>Pen Down Position</label><input type='number' name='down_pos' min='1000' max='35000' value='");
  html += String(cfg.servo.down_pos);
  html += F("'></div></div><div class='row'><div><label>Raise Delay (ms)</label>"
            "<input type='number' name='raise_ms' min='0' max='5000' value='");
  html += String(cfg.servo.raise_delay_ms);
  html += F("'></div><div><label>Lower Delay (ms)</label>"
            "<input type='number' name='lower_ms' min='0' max='5000' value='");
  html += String(cfg.servo.lower_delay_ms);
  html += F("'></div></div><label><input style='width:auto' type='checkbox' name='inv_s' value='1'");
  if (cfg.servo.invert_dir) html += F(" checked");
  html += F("> Invert Servo Direction</label>"
            "<label>Idle Timeout (ms, 0 = off)</label><input type='number' name='idle_ms' min='0' max='600000' value='");
  html += String(cfg.idle_timeout_ms);
  html += F("'></div><button type='submit'>Save Configuration</button></form>");

  html += F("<div class='card'><h2>Quick Actions</h2>"
            "<form style='display:inline' method='POST' action='/pen?pos=up'><button class='sec' type='submit'>Test Pen Up</button></form>"
            "<form style='display:inline' method='POST' action='/pen?pos=down'><button class='sec' type='submit'>Test Pen Down</button></form>"
            "<form style='display:inline' method='POST' action='/reboot'><button class='sec' type='submit'>Reboot</button></form>"
            "</div></body></html>");

  p.server.send(200, "text/html", html);
}

inline void handleSave() {
  auto& p = wifiPortal();
  auto& access = jobManager().access;
  if (access.hasPassword() && !p.server.authenticate("admin", access.password)) {
    return p.server.requestAuthentication();
  }
  if (!p.cfg_mgr || !p.device) {
    p.server.send(500, "text/plain", "Not initialized");
    return;
  }
  if (p.device->machine().state() != ::eieiai::core::MachineState::IDLE) {
    p.server.send(409, "text/plain", "Machine is busy (not IDLE)");
    return;
  }

  ::eieiai::core::WifiCredentials next_creds = p.creds;
  next_creds.enabled = p.server.hasArg("wifi_en");
  const String ssid = p.server.arg("ssid");
  const String pass = p.server.arg("pass");
  const String host = p.server.arg("host");
  const String ap_ssid = p.server.arg("ap_ssid");
  const String ap_pass = p.server.arg("ap_pass");
  if (!::eieiai::core::setWifiCredentials(next_creds, ssid.c_str(), pass.c_str())) {
    p.server.send(400, "text/plain", "Invalid Home Wi-Fi SSID or password length");
    return;
  }
  if (!::eieiai::core::setWifiApConfig(next_creds, host.c_str(), ap_ssid.c_str(),
                                        ap_pass.c_str())) {
    p.server.send(400, "text/plain",
                  "Invalid hostname, AP SSID, or AP password (must be empty or 8..63 chars)");
    return;
  }
  p.creds = next_creds;
  saveWifiCredentials(p.creds);

  auto next = p.cfg_mgr->config();
  if (p.server.hasArg("egg_axis")) {
    next.egg_axis = static_cast<uint8_t>(p.server.arg("egg_axis").toInt() ? 1 : 0);
  }
  for (int i = 0; i < 2; ++i) {
    const String idx = String(i);
    if (p.server.hasArg("spr" + idx)) {
      const long v = p.server.arg("spr" + idx).toInt();
      if (v > 0 && v <= 6400) next.motor[i].steps_per_rev = static_cast<uint16_t>(v);
    }
    if (p.server.hasArg("ms" + idx)) {
      const long v = p.server.arg("ms" + idx).toInt();
      if (v > 0 && v <= 32) next.motor[i].microstepping = static_cast<uint8_t>(v);
    }
    next.motor[i].invert_dir = p.server.hasArg("inv" + idx);
  }
  if (p.server.hasArg("up_pos")) next.servo.up_pos = static_cast<uint16_t>(p.server.arg("up_pos").toInt());
  if (p.server.hasArg("down_pos")) next.servo.down_pos = static_cast<uint16_t>(p.server.arg("down_pos").toInt());
  if (p.server.hasArg("raise_ms")) next.servo.raise_delay_ms = static_cast<uint16_t>(p.server.arg("raise_ms").toInt());
  if (p.server.hasArg("lower_ms")) next.servo.lower_delay_ms = static_cast<uint16_t>(p.server.arg("lower_ms").toInt());
  next.servo.invert_dir = p.server.hasArg("inv_s");
  if (p.server.hasArg("idle_ms")) next.idle_timeout_ms = static_cast<uint32_t>(p.server.arg("idle_ms").toInt());

  const auto err = p.cfg_mgr->apply(next, true);
  if (err != ::eieiai::core::ConfigError::Ok) {
    snprintf(p.last_notice, sizeof(p.last_notice), "Wi-Fi saved, config rejected (%u)",
             static_cast<unsigned>(err));
  } else {
    snprintf(p.last_notice, sizeof(p.last_notice), "Saved to flash!");
  }
  p.server.sendHeader("Location", "/");
  p.server.send(303);
}

inline void handlePen() {
  auto& p = wifiPortal();
  auto& access = jobManager().access;
  if (access.hasPassword() && !p.server.authenticate("admin", access.password)) {
    return p.server.requestAuthentication();
  }
  if (!p.device || !p.cfg_mgr) {
    p.server.send(500, "text/plain", "Not initialized");
    return;
  }
  if (p.device->machine().state() == ::eieiai::core::MachineState::IDLE) {
    const bool up = p.server.arg("pos") != "down";
    const auto& s = p.cfg_mgr->config().servo;
    setServoEbbPos(up ? s.up_pos : s.down_pos);
    snprintf(p.last_notice, sizeof(p.last_notice), up ? "Pen raised" : "Pen lowered");
  }
  p.server.sendHeader("Location", "/");
  p.server.send(303);
}

inline void handleReboot() {
  auto& p = wifiPortal();
  auto& access = jobManager().access;
  if (access.hasPassword() && !p.server.authenticate("admin", access.password)) {
    return p.server.requestAuthentication();
  }
  p.server.send(200, "text/html",
                "<!doctype html><html><body style='font-family:sans-serif;background:#111827;color:#f3f4f6'>"
                "<h2>Rebooting...</h2><p>AP \"eieiai\" (192.168.4.1) will be available for 60s.</p></body></html>");
  delay(200);
  ESP.restart();
}

inline void applyWifiRuntimeState() {
  auto& p = wifiPortal();
  if (!p.creds.enabled) {
    if (p.radio_active) stopWifiRadio();
    return;
  }
  const bool first_start = !p.radio_active;
  if (p.creds.hasSsid()) {
    p.sm.forceStation();
    startStation(p.creds);
  } else {
    p.sm.begin(millis(), false);
    startSoftAp(p.creds);
  }
  if (first_start) {
    p.server.begin();
  }
}

inline void onWifiSavedFromProtocol(void*) {
  saveWifiCredentials(wifiPortal().creds);
  applyWifiRuntimeState();
}

inline void initWifi(::eieiai::core::ConfigManager& cfg_mgr,
                     ::eieiai::protocol::eieiai::EieiaiDevice& device,
                     uint32_t now_ms) {
  auto& p = wifiPortal();
  p.cfg_mgr = &cfg_mgr;
  p.device = &device;
  loadWifiCredentials(p.creds);
  p.server.on("/", HTTP_GET, handleRoot);
  p.server.on("/save", HTTP_POST, handleSave);
  p.server.on("/pen", HTTP_POST, handlePen);
  p.server.on("/reboot", HTTP_POST, handleReboot);
  p.initialized = true;
  if (p.creds.enabled) {
    p.sm.begin(now_ms, p.creds.hasSsid());
    if (p.creds.hasSsid()) {
      startApSta(p.creds);
    } else {
      startSoftAp(p.creds);
    }
    p.server.begin();
  } else {
    stopWifiRadio();
  }
}

inline void serviceWifi(uint32_t now_ms) {
  auto& p = wifiPortal();
  if (!p.initialized || !p.creds.enabled || !p.radio_active) return;
  p.server.handleClient();
  if (p.sm.step(now_ms, p.creds.hasSsid())) {
    WiFi.softAPdisconnect(true);
    WiFi.mode(WIFI_STA);
  }
  if (p.creds.hasSsid()) {
    if (WiFi.status() == WL_CONNECTED) {
      const String ip_str = WiFi.localIP().toString();
      setRuntimeStatus(::eieiai::core::WifiRuntimeMode::Station, ip_str.c_str());
    } else {
      setRuntimeStatus(::eieiai::core::WifiRuntimeMode::StaConnecting, "");
    }
  }
}

}  // namespace eieiai::platform::esp32

#endif  // ARDUINO_ARCH_ESP32
