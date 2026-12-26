// FLAC frame checksum updates, RFC 9639 sections 9.1.8 and 9.3.
#pragma once
#include <cstdint>

namespace ebl::flac {
inline uint8_t crc8(uint8_t crc, uint8_t byte) {
  crc ^= byte;
  for (int i = 0; i < 8; ++i) crc = uint8_t((crc << 1) ^ (crc & 0x80 ? 0x07 : 0));
  return crc;
}
struct Crc16Table {
  uint16_t word[256]{};
  constexpr Crc16Table() {
    for (int byte = 0; byte < 256; ++byte) {
      uint16_t v = uint16_t(byte << 8);
      for (int i = 0; i < 8; ++i) v = uint16_t((v << 1) ^ (v & 0x8000 ? 0x8005 : 0));
      word[byte] = v;
    }
  }
};
inline uint16_t crc16(uint16_t crc, uint8_t byte) {
  static constexpr Crc16Table table;
  return uint16_t((crc << 8) ^ table.word[(crc >> 8) ^ byte]);
}
} // namespace ebl::flac
