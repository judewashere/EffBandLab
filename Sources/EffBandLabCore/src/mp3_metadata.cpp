// Bounded inspection of MP3 timing. Files without reliable metadata are left
// to the decoder. No audio is decoded, estimated from bitrate or modified.
#include "../include/effbandlab.h"

#include <array>
#include <cstdio>
#include <cstring>
#include <memory>
#include <sys/stat.h>

namespace {
using Packet = std::array<uint8_t, 1441>; // MPEG-1 320 kbps, 32 kHz plus padding

uint32_t be32(const uint8_t *p) {
  return uint32_t(p[0]) << 24 | uint32_t(p[1]) << 16 | uint32_t(p[2]) << 8 | p[3];
}

struct Header {
  int rate, samples, bytes, tag;
};

Header parse(const uint8_t *p) {
  const int version = (p[1] >> 3) & 3, br = p[2] >> 4, sr = (p[2] >> 2) & 3;
  if (p[0] != 0xff || (p[1] & 0xe6) != 0xe2 || version == 1 || !br || br == 15 || sr == 3) return {};
  static constexpr int rates[] = {44100, 48000, 32000};
  static constexpr int v1[] = {0,32,40,48,56,64,80,96,112,128,160,192,224,256,320};
  static constexpr int v2[] = {0,8,16,24,32,40,48,56,64,80,96,112,128,144,160};
  const int rate = rates[sr] / (version == 3 ? 1 : version == 2 ? 2 : 4);
  const int bytes = (version == 3 ? 144000 * v1[br] : 72000 * v2[br]) / rate + ((p[2] >> 1) & 1);
  const bool mono = (p[3] >> 6) == 3;
  const int side = version == 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  return {rate, version == 3 ? 1152 : 576, bytes, 4 + side};
}

bool marker(const uint8_t *p) {
  return !std::memcmp(p, "Xing", 4) || !std::memcmp(p, "Info", 4);
}

// The tag CRC covers the MPEG header up to, but excluding, the CRC itself.
// Some Lavc writers calculate it over the stereo-sized, zero-padded tag.
bool validCRC(const Packet &b, int end, bool lavc) {
  const uint16_t expected = uint16_t(b[end]) << 8 | b[end + 1];
  uint16_t crc = 0;
  for (int i = 0; i < 190; ++i) {
    if (i == end && (crc == expected || !lavc)) return crc == expected;
    if (i < end) crc ^= b[i];
    for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ (crc & 1 ? 0xa001 : 0);
  }
  return crc == expected;
}

// A byte discrepancy alone can be a retagged file. Only report truncation
// when an otherwise consistent packet sequence also runs out early. Read
// each packet's own rate index and padding so variable bitrates are valid.
bool shortStream(FILE *f, int64_t remaining, const Header &first, uint32_t count) {
  Packet b{};
  for (uint32_t i = 0; i < count; ++i) {
    if (remaining < 4) return true;
    if (std::fread(b.data(), 1, 4, f) != 4) return false;
    const Header h = parse(b.data());
    if (h.rate != first.rate || h.samples != first.samples || h.bytes > int(b.size())) return false;
    if (remaining < h.bytes) return true;
    if (std::fread(b.data() + 4, 1, h.bytes - 4, f) != size_t(h.bytes - 4)) return false;
    if (h.bytes >= h.tag + 4 && marker(b.data() + h.tag)) return false;
    remaining -= h.bytes;
  }
  return false;
}
} // namespace

extern "C" int32_t ebl_mp3_inspect(const char *path, ebl_mp3_metadata *out) {
  if (!out) return 0;
  *out = {};
  struct stat info{};
  if (!path || ::stat(path, &info) || !S_ISREG(info.st_mode)) return 0;
  std::unique_ptr<FILE, decltype(&std::fclose)> file(std::fopen(path, "rb"), std::fclose);
  FILE *f = file.get();
  if (!f || ::fstat(fileno(f), &info)) return 0;
  Packet b{};
  int64_t size = info.st_size;
  for (int tags = 0; ; ++tags) {
    if (size < 10 || std::fread(b.data(), 1, 10, f) != 10) return 0;
    if (std::memcmp(b.data(), "ID3", 3)) break;
    if (tags >= 8 || b[3] < 2 || b[3] > 4 || (be32(b.data()+6) & 0x80808080)) return 0;
    const int body = (b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9];
    const int skip = body + (b[3] == 4 && (b[5] & 16) ? 10 : 0);
    size -= 10 + skip;
    if (size < 10 || std::fseek(f, skip, SEEK_CUR)) return 0;
  }

  const Header h = parse(b.data());
  if (!h.rate || !(b[1] & 1) || h.bytes < h.tag + 12 || h.bytes > size || h.bytes > int(b.size()) ||
      std::fread(b.data() + 10, 1, h.bytes - 10, f) != size_t(h.bytes - 10)) return 0;
  const uint8_t *xing = b.data() + h.tag;
  if (!marker(xing)) return 0;
  const uint32_t flags = be32(xing + 4), count = be32(xing + 8);
  if (!(flags & 1) || flags > 15 || !count) return 0;
  const int tag = h.tag + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (tag + 36 > h.bytes) return 0;
  const uint8_t *lame = b.data() + tag;
  const bool lavc = !std::memcmp(lame, "Lavc", 4);
  if ((!lavc && std::memcmp(lame, "LAME", 4)) || !validCRC(b, tag + 34, lavc)) return 0;

  const int64_t declared = be32(lame + 28);
  const int delay = lame[21] * 16 + (lame[22] >> 4);
  const int padding = (lame[22] & 15) * 256 + lame[23];
  const int64_t pcm = int64_t(count) * h.samples - delay - padding;
  if (declared <= h.bytes || ((flags & 2) && be32(xing + 12) != declared) ||
      delay == 4095 || padding == 4095 || !(delay || padding) || pcm <= 0) return 0;

  // The stream byte total excludes the ID3 tags. Never return a shorter
  // playback length for concatenated streams or unfamiliar trailing data.
  if (size > declared) {
    uint8_t tail[3];
    if (size - declared != 128 || std::fseek(f, -128, SEEK_END) ||
        std::fread(tail, 1, 3, f) != 3 || std::memcmp(tail, "TAG", 3)) return 0;
    size -= 128;
  }
  const bool shortFile = size < declared;
  if (shortFile && !shortStream(f, size - h.bytes, h, count)) return 0;
  *out = {shortFile ? 0 : pcm, count, h.rate, h.samples, delay, padding, shortFile ? 1 : 0};
  return 1;
}
