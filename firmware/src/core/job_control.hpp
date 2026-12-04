#pragma once

// Portable on-device job playback state & client access control.
// Pure C++: no Arduino headers, no heap, fixed buffers.

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace eieiai::core {

enum class JobState : uint8_t {
  Idle = 0,
  Running = 1,
  Paused = 2,
};

inline const char* jobStateName(JobState s) {
  switch (s) {
    case JobState::Idle: return "idle";
    case JobState::Running: return "running";
    case JobState::Paused: return "paused";
  }
  return "idle";
}

struct JobControlState {
  bool storage_supported = false;
  JobState state = JobState::Idle;
  char name[48] = {};
  uint32_t bytes_total = 0;
  uint32_t bytes_done = 0;
  uint32_t storage_total = 0;
  uint32_t storage_free = 0;
  uint16_t speed_pct = 100;
  bool upload_open = false;

  bool isActive() const {
    return state == JobState::Running || state == JobState::Paused;
  }

  void setName(const char* src) {
    memset(name, 0, sizeof(name));
    if (src && src[0] != '\0') {
      strncpy(name, src, sizeof(name) - 1u);
    }
  }

  void beginUpload(const char* job_name, uint32_t expected_size) {
    setName(job_name);
    bytes_total = expected_size;
    bytes_done = 0;
    speed_pct = 100;
    upload_open = true;
  }

  bool setSpeedPct(int32_t pct) {
    if (pct < 10 || pct > 500) return false;
    speed_pct = static_cast<uint16_t>(pct);
    return true;
  }

  void finishUpload(uint32_t actual_size) {
    upload_open = false;
    bytes_total = actual_size;
    bytes_done = 0;
  }

  bool start() {
    if (isActive() || upload_open || bytes_total == 0u) return false;
    state = JobState::Running;
    bytes_done = 0;
    return true;
  }

  bool pause() {
    if (state != JobState::Running) return false;
    state = JobState::Paused;
    return true;
  }

  bool resume() {
    if (state != JobState::Paused) return false;
    state = JobState::Running;
    return true;
  }

  void abort() {
    state = JobState::Idle;
  }

  void finish() {
    state = JobState::Idle;
    bytes_done = bytes_total;
  }
};

struct JobStorageHooks {
  bool (*begin_upload)(void* ctx, const char* name, uint32_t size) = nullptr;
  bool (*write_chunk)(void* ctx, const char* data, uint16_t len, uint32_t* out_written) = nullptr;
  bool (*end_upload)(void* ctx, uint32_t* out_size) = nullptr;
  bool (*start_job)(void* ctx) = nullptr;
  bool (*pause_job)(void* ctx) = nullptr;
  bool (*resume_job)(void* ctx) = nullptr;
  void (*abort_job)(void* ctx) = nullptr;
  void* ctx = nullptr;
};

enum class ClientChannel : uint8_t {
  Usb = 0,
  WebSocket = 1,
};

struct AccessControl {
  char password[33] = {};
  bool usb_authed = false;
  bool ws_authed = false;
  void (*on_password_saved)(void* ctx) = nullptr;
  void* save_ctx = nullptr;

  bool hasPassword() const { return password[0] != '\0'; }

  bool setPassword(const char* pw) {
    if (!pw) return false;
    const size_t len = strlen(pw);
    if (len >= sizeof(password)) return false;
    memset(password, 0, sizeof(password));
    if (len > 0u) memcpy(password, pw, len);
    // Changing or clearing password re-locks channels until re-authed (or unlocked if cleared).
    usb_authed = !hasPassword();
    ws_authed = !hasPassword();
    return true;
  }

  bool isAuthed(ClientChannel ch) const {
    if (!hasPassword()) return true;
    return ch == ClientChannel::Usb ? usb_authed : ws_authed;
  }

  bool authenticate(ClientChannel ch, const char* attempt) {
    if (!hasPassword()) {
      usb_authed = true;
      ws_authed = true;
      return true;
    }
    if (!attempt) return false;
    if (strcmp(password, attempt) != 0) return false;
    if (ch == ClientChannel::Usb) usb_authed = true;
    else ws_authed = true;
    return true;
  }

  void resetChannelAuth(ClientChannel ch) {
    if (ch == ClientChannel::Usb) usb_authed = false;
    else ws_authed = false;
  }
};

}  // namespace eieiai::core
