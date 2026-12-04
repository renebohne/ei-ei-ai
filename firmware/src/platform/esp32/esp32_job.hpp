#pragma once

// ESP32 LittleFS on-device .ebb job storage, autonomous playback, and NVS access password.

#if defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include <FS.h>
#include <LittleFS.h>
#include <Preferences.h>
#include "core/job_control.hpp"
#include "protocol/eieiai/eieiai_device.hpp"

namespace eieiai::platform::esp32 {

struct Esp32JobManager {
  ::eieiai::core::JobControlState state{};
  ::eieiai::core::JobStorageHooks hooks{};
  ::eieiai::core::AccessControl access{};
  File upload_file{};
  File play_file{};
  uint32_t upload_written = 0;
  bool fs_ready = false;
};

inline Esp32JobManager& jobManager() {
  static Esp32JobManager m;
  return m;
}

inline void refreshStorageStats() {
  auto& m = jobManager();
  if (!m.fs_ready) return;
  m.state.storage_total = static_cast<uint32_t>(LittleFS.totalBytes());
  const uint32_t used = static_cast<uint32_t>(LittleFS.usedBytes());
  m.state.storage_free = m.state.storage_total > used ? (m.state.storage_total - used) : 0u;
}

inline void loadAccessPassword(::eieiai::core::AccessControl& access) {
  Preferences prefs;
  if (!prefs.begin("eieiai_auth", true)) return;
  const String pw = prefs.getString("pw", "");
  prefs.end();
  access.setPassword(pw.c_str());
}

inline void saveAccessPassword(void* ctx) {
  auto* access = static_cast<::eieiai::core::AccessControl*>(ctx);
  if (!access) return;
  Preferences prefs;
  if (!prefs.begin("eieiai_auth", false)) return;
  prefs.putString("pw", access->password);
  prefs.end();
}

inline bool espJobBegin(void* ctx, const char* name, uint32_t size) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  if (!m || !m->fs_ready || m->state.isActive()) return false;
  if (m->upload_file) m->upload_file.close();
  if (m->play_file) m->play_file.close();
  m->upload_file = LittleFS.open("/job.ebb", "w");
  if (!m->upload_file) return false;
  m->upload_written = 0;
  m->state.beginUpload(name, size);
  return true;
}

inline bool espJobWrite(void* ctx, const char* data, uint16_t len, uint32_t* out_written) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  if (!m || !m->upload_file) return false;
  const size_t w = m->upload_file.write(reinterpret_cast<const uint8_t*>(data), len);
  if (w != len) return false;
  m->upload_written += static_cast<uint32_t>(w);
  if (out_written) *out_written = m->upload_written;
  return true;
}

inline bool espJobEnd(void* ctx, uint32_t* out_size) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  if (!m || !m->upload_file) return false;
  m->upload_file.close();
  m->state.finishUpload(m->upload_written);
  if (out_size) *out_size = m->upload_written;
  refreshStorageStats();
  return true;
}

inline bool espJobStart(void* ctx) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  if (!m || !m->fs_ready || m->state.isActive() || m->state.upload_open) return false;
  if (m->play_file) m->play_file.close();
  m->play_file = LittleFS.open("/job.ebb", "r");
  if (!m->play_file || m->play_file.size() == 0) {
    if (m->play_file) m->play_file.close();
    return false;
  }
  m->state.bytes_total = static_cast<uint32_t>(m->play_file.size());
  return m->state.start();
}

inline bool espJobPause(void* ctx) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  return m ? m->state.pause() : false;
}

inline bool espJobResume(void* ctx) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  return m ? m->state.resume() : false;
}

inline void espJobAbort(void* ctx) {
  auto* m = static_cast<Esp32JobManager*>(ctx);
  if (!m) return;
  if (m->play_file) m->play_file.close();
  m->state.abort();
}

inline void initJobControl(::eieiai::protocol::eieiai::EieiaiDevice& dev) {
  auto& m = jobManager();
  m.fs_ready = LittleFS.begin(true);
  m.state.storage_supported = m.fs_ready;
  if (m.fs_ready) {
    refreshStorageStats();
    if (LittleFS.exists("/job.ebb")) {
      File f = LittleFS.open("/job.ebb", "r");
      if (f) {
        m.state.bytes_total = static_cast<uint32_t>(f.size());
        m.state.setName("job.ebb");
        f.close();
      }
    }
  }
  m.hooks.begin_upload = espJobBegin;
  m.hooks.write_chunk = espJobWrite;
  m.hooks.end_upload = espJobEnd;
  m.hooks.start_job = espJobStart;
  m.hooks.pause_job = espJobPause;
  m.hooks.resume_job = espJobResume;
  m.hooks.abort_job = espJobAbort;
  m.hooks.ctx = &m;

  loadAccessPassword(m.access);
  m.access.on_password_saved = saveAccessPassword;
  m.access.save_ctx = &m.access;

  dev.attachJobControl(&m.state, &m.hooks);
  dev.attachAccessControl(&m.access);
}

inline void serviceJobPlayback(::eieiai::protocol::eieiai::EieiaiDevice& dev) {
  auto& m = jobManager();
  if (m.state.state != ::eieiai::core::JobState::Running || !m.play_file) return;

  ::eieiai::protocol::eieiai::Response sink;
  dev.setInternalFeed(true);
  // Keep 2 slots free in the 16-entry action queue for ES / immediate queries.
  while (m.state.state == ::eieiai::core::JobState::Running &&
         dev.machine().queueDepth() + 2u < ::eieiai::core::ActionQueue::kCapacity) {
    if (!m.play_file.available()) {
      m.play_file.close();
      m.state.finish();
      break;
    }
    const String line = m.play_file.readStringUntil('\n');
    m.state.bytes_done = static_cast<uint32_t>(m.play_file.position());
    if (line.length() == 0) continue;
    sink.clear();
    for (size_t i = 0; i < line.length(); ++i) {
      dev.feed(static_cast<uint8_t>(line[i]), sink);
    }
    dev.feed('\n', sink);
  }
  dev.setInternalFeed(false);
}

}  // namespace eieiai::platform::esp32

#endif  // ARDUINO_ARCH_ESP32
