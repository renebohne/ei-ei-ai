#pragma once

// Lightweight non-blocking RFC 6455 WebSocket server on port 81 for ESP32 LAN plotting.

#if defined(ARDUINO_ARCH_ESP32)

#include <Arduino.h>
#include <WiFi.h>
#include <stdint.h>
#include <string.h>
#include <type_traits>

namespace eieiai::platform::esp32 {

namespace ws_detail {

inline uint32_t rol32(uint32_t v, uint8_t bits) {
  return (v << bits) | (v >> (32u - bits));
}

inline void sha1Digest(const uint8_t* data, size_t len, uint8_t out[20]) {
  uint32_t h[5] = {0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u};
  // Input is at most ~76 bytes (40-byte key + 36-byte GUID), so <= 2 blocks of 64 bytes.
  uint8_t msg[128] = {};
  if (len > 119u) len = 119u;
  memcpy(msg, data, len);
  msg[len] = 0x80u;
  const size_t total_bytes = (len + 9u <= 64u) ? 64u : 128u;
  const uint64_t bit_len = static_cast<uint64_t>(len) * 8u;
  for (int i = 0; i < 8; ++i) {
    msg[total_bytes - 1u - i] = static_cast<uint8_t>((bit_len >> (i * 8)) & 0xFFu);
  }
  for (size_t off = 0; off < total_bytes; off += 64u) {
    uint32_t w[80] = {};
    for (int i = 0; i < 16; ++i) {
      const size_t idx = off + static_cast<size_t>(i) * 4u;
      w[i] = (static_cast<uint32_t>(msg[idx]) << 24) |
             (static_cast<uint32_t>(msg[idx + 1]) << 16) |
             (static_cast<uint32_t>(msg[idx + 2]) << 8) |
             static_cast<uint32_t>(msg[idx + 3]);
    }
    for (int i = 16; i < 80; ++i) {
      w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
    for (int i = 0; i < 80; ++i) {
      uint32_t f = 0, k = 0;
      if (i < 20) {
        f = (b & c) | ((~b) & d);
        k = 0x5A827999u;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ED9EBA1u;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8F1BBCDCu;
      } else {
        f = b ^ c ^ d;
        k = 0xCA62C1D6u;
      }
      const uint32_t temp = rol32(a, 5) + f + e + k + w[i];
      e = d;
      d = c;
      c = rol32(b, 30);
      b = a;
      a = temp;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
  }
  for (int i = 0; i < 5; ++i) {
    out[i * 4 + 0] = static_cast<uint8_t>((h[i] >> 24) & 0xFFu);
    out[i * 4 + 1] = static_cast<uint8_t>((h[i] >> 16) & 0xFFu);
    out[i * 4 + 2] = static_cast<uint8_t>((h[i] >> 8) & 0xFFu);
    out[i * 4 + 3] = static_cast<uint8_t>(h[i] & 0xFFu);
  }
}

inline void base64Encode(const uint8_t* in, size_t len, char* out) {
  static constexpr const char kB64[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t oi = 0;
  for (size_t i = 0; i < len; i += 3) {
    const uint32_t b0 = in[i];
    const uint32_t b1 = (i + 1 < len) ? in[i + 1] : 0u;
    const uint32_t b2 = (i + 2 < len) ? in[i + 2] : 0u;
    const uint32_t tri = (b0 << 16) | (b1 << 8) | b2;
    out[oi++] = kB64[(tri >> 18) & 0x3Fu];
    out[oi++] = kB64[(tri >> 12) & 0x3Fu];
    out[oi++] = (i + 1 < len) ? kB64[(tri >> 6) & 0x3Fu] : '=';
    out[oi++] = (i + 2 < len) ? kB64[tri & 0x3Fu] : '=';
  }
  out[oi] = '\0';
}

}  // namespace ws_detail

class Esp32WsServer {
 public:
  void begin() {
    if (started_) return;
    server_.begin();
    server_.setNoDelay(true);
    started_ = true;
  }

  void stop() {
    if (client_) client_.stop();
    handshake_done_ = false;
    resetFrameParser();
    if (started_) {
      server_.stop();
      started_ = false;
    }
  }

  template <typename ByteFn, typename DisconnectFn = void (*)(void)>
  void poll(ByteFn&& on_byte, DisconnectFn&& on_disconnect = nullptr) {
    if (!started_) return;

    if (server_.hasClient()) {
      WiFiClient next = server_.accept();
      if (next) {
        if (client_ && client_.connected()) {
          next.print("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\nBusy: another client is connected\r\n");
          next.stop();
        } else {
          client_ = next;
          client_.setNoDelay(true);
          handshake_done_ = false;
          hdr_len_ = 0;
          resetFrameParser();
        }
      }
    }

    if (!client_ || !client_.connected()) {
      if (handshake_done_) {
        handshake_done_ = false;
        if constexpr (!std::is_same_v<DisconnectFn, std::nullptr_t>) {
          on_disconnect();
        }
      }
      return;
    }

    if (!handshake_done_) {
      pollHandshake();
      return;
    }

    pollFrames(on_byte);
  }

  void sendText(const char* data, size_t len) {
    if (!handshake_done_ || !client_ || !client_.connected() || len == 0) return;
    uint8_t hdr[4] = {};
    size_t hdr_len = 2;
    hdr[0] = 0x81;  // FIN + Text
    if (len < 126u) {
      hdr[1] = static_cast<uint8_t>(len);
    } else if (len <= 65535u) {
      hdr[1] = 126u;
      hdr[2] = static_cast<uint8_t>((len >> 8) & 0xFFu);
      hdr[3] = static_cast<uint8_t>(len & 0xFFu);
      hdr_len = 4;
    } else {
      return;
    }
    client_.write(hdr, hdr_len);
    client_.write(reinterpret_cast<const uint8_t*>(data), len);
  }

 private:
  WiFiServer server_{81};
  WiFiClient client_{};
  bool started_ = false;
  bool handshake_done_ = false;

  char hdr_buf_[768] = {};
  size_t hdr_len_ = 0;

  enum class FrameStage : uint8_t { OpLen0, OpLen1, Len16_0, Len16_1, Mask, Payload };
  FrameStage stage_ = FrameStage::OpLen0;
  uint8_t opcode_ = 0;
  bool masked_ = false;
  uint16_t payload_len_ = 0;
  uint16_t payload_pos_ = 0;
  uint8_t mask_key_[4] = {};
  uint8_t mask_pos_ = 0;

  void resetFrameParser() {
    stage_ = FrameStage::OpLen0;
    opcode_ = 0;
    masked_ = false;
    payload_len_ = 0;
    payload_pos_ = 0;
    mask_pos_ = 0;
  }

  void pollHandshake() {
    while (client_.available() > 0 && hdr_len_ + 1 < sizeof(hdr_buf_)) {
      const int c = client_.read();
      if (c < 0) break;
      hdr_buf_[hdr_len_++] = static_cast<char>(c);
      hdr_buf_[hdr_len_] = '\0';
      if (hdr_len_ >= 4 && strcmp(hdr_buf_ + hdr_len_ - 4, "\r\n\r\n") == 0) {
        completeHandshake();
        return;
      }
    }
    if (hdr_len_ + 1 >= sizeof(hdr_buf_)) {
      client_.stop();
    }
  }

  void completeHandshake() {
    const char* key_hdr = nullptr;
    for (const char* p = hdr_buf_; *p; ++p) {
      if (strncasecmp(p, "Sec-WebSocket-Key:", 18) == 0) {
        key_hdr = p + 18;
        break;
      }
    }
    if (!key_hdr) {
      client_.stop();
      return;
    }
    while (*key_hdr == ' ' || *key_hdr == '\t') ++key_hdr;
    char combined[96] = {};
    size_t klen = 0;
    while (key_hdr[klen] && key_hdr[klen] != '\r' && key_hdr[klen] != '\n' && klen < 40) {
      combined[klen] = key_hdr[klen];
      ++klen;
    }
    static constexpr const char kGuid[] = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    memcpy(combined + klen, kGuid, sizeof(kGuid));  // includes '\0'

    uint8_t sha1[20] = {};
    ws_detail::sha1Digest(reinterpret_cast<const uint8_t*>(combined), klen + sizeof(kGuid) - 1, sha1);

    char b64[32] = {};
    ws_detail::base64Encode(sha1, sizeof(sha1), b64);

    client_.print(
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Accept: ");
    client_.print(b64);
    client_.print("\r\n\r\n");
    handshake_done_ = true;
    resetFrameParser();
  }

  template <typename ByteFn>
  void pollFrames(ByteFn&& on_byte) {
    while (client_.available() > 0) {
      const int raw = client_.read();
      if (raw < 0) break;
      const uint8_t b = static_cast<uint8_t>(raw);
      switch (stage_) {
        case FrameStage::OpLen0:
          opcode_ = b & 0x0Fu;
          stage_ = FrameStage::OpLen1;
          break;
        case FrameStage::OpLen1:
          masked_ = (b & 0x80u) != 0u;
          payload_len_ = b & 0x7Fu;
          payload_pos_ = 0;
          if (payload_len_ == 126u) {
            stage_ = FrameStage::Len16_0;
          } else if (payload_len_ == 127u) {
            client_.stop();
            return;
          } else if (masked_) {
            mask_pos_ = 0;
            stage_ = FrameStage::Mask;
          } else if (payload_len_ == 0u) {
            handleEmptyFrame();
            resetFrameParser();
          } else {
            stage_ = FrameStage::Payload;
          }
          break;
        case FrameStage::Len16_0:
          payload_len_ = static_cast<uint16_t>(b) << 8;
          stage_ = FrameStage::Len16_1;
          break;
        case FrameStage::Len16_1:
          payload_len_ |= b;
          if (masked_) {
            mask_pos_ = 0;
            stage_ = FrameStage::Mask;
          } else if (payload_len_ == 0u) {
            handleEmptyFrame();
            resetFrameParser();
          } else {
            stage_ = FrameStage::Payload;
          }
          break;
        case FrameStage::Mask:
          mask_key_[mask_pos_++] = b;
          if (mask_pos_ >= 4u) {
            if (payload_len_ == 0u) {
              handleEmptyFrame();
              resetFrameParser();
            } else {
              stage_ = FrameStage::Payload;
            }
          }
          break;
        case FrameStage::Payload: {
          const uint8_t ch = masked_ ? (b ^ mask_key_[payload_pos_ & 3u]) : b;
          if (opcode_ == 0x1u || opcode_ == 0x2u || opcode_ == 0x0u) {
            on_byte(ch);
          }
          ++payload_pos_;
          if (payload_pos_ >= payload_len_) {
            if (opcode_ == 0x8u) {
              client_.stop();
              return;
            }
            if (opcode_ == 0x9u) {
              uint8_t pong[2] = {0x8Au, 0x00u};
              client_.write(pong, 2);
            }
            resetFrameParser();
          }
          break;
        }
      }
    }
  }

  void handleEmptyFrame() {
    if (opcode_ == 0x8u) {
      client_.stop();
    } else if (opcode_ == 0x9u) {
      uint8_t pong[2] = {0x8Au, 0x00u};
      client_.write(pong, 2);
    }
  }
};

inline Esp32WsServer& wsServer() {
  static Esp32WsServer s;
  return s;
}

}  // namespace eieiai::platform::esp32

#endif  // ARDUINO_ARCH_ESP32
