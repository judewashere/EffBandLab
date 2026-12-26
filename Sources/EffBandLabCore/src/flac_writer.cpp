// Dependency-free 24-bit stereo FLAC exporter for native and browser builds.
// Wire format: https://www.rfc-editor.org/rfc/rfc9639.html (sections 7–9).
#include "../include/effbandlab_flac.h"
#include "audio.hpp"
#include "dsp.hpp"
#include "flac_crc.hpp"

#ifndef __wasm__
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <unistd.h>
#endif

namespace {
constexpr int blockSize = 4096;
constexpr int depth = 24;

// Two verbatim channel subframes bound the encoded size regardless of which
// transform or Rice parameter is considered. Leave room for both CRCs,
// the coded frame number, optional size/rate fields and byte padding.
struct Bits {
  uint8_t data[blockSize * 6 + 64];
  size_t size = 0;
  uint64_t pending = 0;
  unsigned count = 0;
  bool failed = false;

  void reset() { size = 0; pending = 0; count = 0; failed = false; }

  // Append the low n bits, most significant first. All fields are <=32 bits.
  void put(uint32_t x, unsigned n) {
    if (failed || n > 32) { failed = true; return; }
    pending = (pending << n) | (x & ((uint64_t{1} << n) - 1));
    count += n;
    while (count >= 8) {
      count -= 8;
      if (size == sizeof data) { failed = true; return; }
      data[size++] = uint8_t(pending >> count);
    }
  }
  void align() { if (count) put(0, 8 - count); }

  void unary(uint32_t zeros) {
    while (zeros >= 32) { put(0, 32); zeros -= 32; }
    put(1, zeros + 1);
  }
  void frameNumber(uint32_t value) {
    if (value < 128) { put(value, 8); return; }
    const int bytes = value < 0x800 ? 2 : value < 0x10000 ? 3 : value < 0x200000 ? 4 :
                      value < 0x4000000 ? 5 : 6;
    put((0xffu << (8 - bytes)) | (value >> (6 * (bytes - 1))), 8);
    for (int b = bytes - 2; b >= 0; --b) put(0x80 | ((value >> (6 * b)) & 63), 8);
  }
};

uint8_t crc8(const Bits &bits) {
  uint8_t crc = 0;
  for (size_t j = 0; j < bits.size; ++j) crc = ebl::flac::crc8(crc, bits.data[j]);
  return crc;
}
uint16_t crc16(const Bits &bits) {
  uint16_t crc = 0;
  for (size_t j = 0; j < bits.size; ++j) crc = ebl::flac::crc16(crc, bits.data[j]);
  return crc;
}

struct RateField { unsigned code, value, bits; };
RateField rateField(unsigned hz) {
  constexpr unsigned common[]{0, 88200, 176400, 192000, 8000, 16000, 22050, 24000,
                              32000, 44100, 48000, 96000};
  for (unsigned i = 1; i < 12; ++i) if (hz == common[i]) return {i, 0, 0};
  if (hz % 1000 == 0 && hz <= 255000) return {12, hz / 1000, 8};
  if (hz <= 65535) return {13, hz, 16};
  if (hz % 10 == 0) return {14, hz / 10, 16};
  return {0, 0, 0}; // e.g. 96001 Hz is expressible only in STREAMINFO.
}

// The widest input is a signed 25-bit side channel. Four differences
// multiply the absolute bound by at most 16, safely inside signed 32 bits.
inline uint32_t folded(const int32_t *s, int order) {
  int32_t residual = *s;
  switch (order) {
    case 1: residual -= s[-1]; break;
    case 2: residual -= 2 * s[-1] - s[-2]; break;
    case 3: residual -= 3 * s[-1] - 3 * s[-2] + s[-3]; break;
    case 4: residual -= 4 * s[-1] - 6 * s[-2] + 4 * s[-3] - s[-4]; break;
  }
  return uint32_t(residual >= 0 ? 2 * residual : -2 * residual - 1);
}

struct Plan {
  unsigned bits, width;
  int order; // -2 constant, -1 verbatim, 0..4 fixed prediction
  unsigned rice;
  const int32_t *samples;
};

struct Encoder {
  Bits out;
  int32_t left[blockSize], right[blockSize], mid[blockSize], side[blockSize];
  uint32_t codes[blockSize];
  ebl::Dither dither{0}; // seeded by begin(), keeps static WASM storage zero-initialized
  RateField rate{};
  int64_t remaining = 0;
  uint32_t number = 0;

  int begin(int64_t frames, double sampleRate) {
    if (frames <= 0 || frames > ebl::kMaxFrames || !(sampleRate >= 8000 && sampleRate <= 384000) ||
        sampleRate != std::floor(sampleRate)) return 0;
    remaining = frames;
    number = 0;
    rate = rateField(unsigned(sampleRate));
    dither = {};
    out.reset();
    out.put(0x664c6143, 32); // fLaC
    out.put(0x80000022, 32); // one final metadata block, STREAMINFO, 34 bytes
    out.put(blockSize, 16); out.put(blockSize, 16);
    out.put(0, 24); out.put(0, 24); // encoded frame sizes unknown before writing
    out.put(uint32_t(sampleRate), 20);
    out.put(1, 3); out.put(depth - 1, 5);
    out.put(uint32_t(frames >> 32), 4); out.put(uint32_t(frames), 32);
    for (int j = 0; j < 4; ++j) out.put(0, 32); // optional stream MD5 unavailable
    return int(out.size);
  }

  int32_t quantize(float v) {
    if (!std::isfinite(v)) v = 0;
    constexpr double scale = 8388608.0;
    const double sample = std::floor(double(v) * scale + 0.5 + dither.tpdf());
    return int32_t(std::clamp(sample, -scale, scale - 1));
  }

  Plan choose(const int32_t *samples, unsigned width, int n) {
    int j = 1;
    while (j < n && samples[j] == samples[0]) ++j;
    if (j == n) return {8 + width, width, -2, 0, samples};
    Plan best{8 + width * unsigned(n), width, -1, 0, samples};
    for (int order = 0; order <= 4 && order < n; ++order) {
      uint64_t sum = 0;
      for (int i = order; i < n; ++i) {
        codes[i] = folded(samples + i, order);
        sum += codes[i];
      }
      const unsigned count = unsigned(n - order);
      unsigned base = 0;
      for (auto mean = sum / count; mean > 1; mean >>= 1) ++base;
      // Price candidates around log2(mean) using their actual bit counts,
      // including warm-up samples, method and one unpartitioned Rice code.
      for (unsigned k = base ? base - 1 : 0; k <= base + 1 && k <= 30; ++k) {
        uint64_t cost = 8 + unsigned(order) * width + 6 + (k <= 14 ? 4 : 5) + count * (k + 1);
        if (cost >= best.bits) continue;
        for (int i = order; i < n; ++i) cost += codes[i] >> k;
        if (cost < best.bits) best = {unsigned(cost), width, order, k, samples};
      }
    }
    return best;
  }

  void subframe(const Plan &p, int n) {
    if (p.order == -2) {
      out.put(0, 8);
      out.put(uint32_t(p.samples[0]), p.width);
    } else if (p.order == -1) {
      out.put(2, 8);
      for (int i = 0; i < n; ++i) out.put(uint32_t(p.samples[i]), p.width);
    } else {
      out.put(unsigned(8 + p.order) << 1, 8);
      for (int i = 0; i < p.order; ++i) out.put(uint32_t(p.samples[i]), p.width);
      out.put(p.rice > 14 ? 1 : 0, 2);
      out.put(0, 4); // partition order zero, valid for every final block size
      out.put(p.rice, p.rice > 14 ? 5 : 4);
      for (int i = p.order; i < n; ++i) {
        const uint32_t code = folded(p.samples + i, p.order);
        out.unary(code >> p.rice);
        out.put(code, p.rice);
      }
    }
  }

  int frame(const float *l, const float *r, int n) {
    if (n <= 0 || n != std::min<int64_t>(blockSize, remaining)) return 0;
    for (int i = 0; i < n; ++i) {
      left[i] = quantize(l[i]);
      right[i] = quantize(r[i]);
      mid[i] = (left[i] + right[i]) >> 1;
      side[i] = left[i] - right[i];
    }
    const auto L = choose(left, depth, n), R = choose(right, depth, n);
    const auto M = choose(mid, depth, n), S = choose(side, depth + 1, n);
    Plan a = L, b = R;
    unsigned channels = 1;
    auto consider = [&](unsigned assignment, Plan x, Plan y) {
      if (x.bits + y.bits < a.bits + b.bits) { channels = assignment; a = x; b = y; }
    };
    consider(8, L, S);
    consider(9, S, R);
    consider(10, M, S);

    out.reset();
    out.put(0xfff8, 16); // sync, fixed blocking strategy
    out.put(n == blockSize ? 12 : n <= 256 ? 6 : 7, 4);
    out.put(rate.code, 4);
    out.put(channels, 4);
    out.put(12, 4); // 24-bit signal, reserved bit clear
    out.frameNumber(number);
    if (n != blockSize) out.put(unsigned(n - 1), n <= 256 ? 8 : 16);
    out.put(rate.value, rate.bits);
    out.put(crc8(out), 8);
    subframe(a, n);
    subframe(b, n);
    out.align();
    out.put(crc16(out), 16);
    remaining -= n;
    ++number;
    return out.failed ? 0 : int(out.size);
  }
};
} // namespace

#ifdef __wasm__
// A dedicated Web Worker serializes exports. JS feeds one block at a time,
// so encoding never needs a second copy of the whole track in WASM memory.
namespace {
Encoder encoder;
float input[2][blockSize];
}
#define FLAC_EXPORT(name) extern "C" __attribute__((export_name(#name)))
FLAC_EXPORT(flacBegin) int flacBegin(int frames, double rate) { return encoder.begin(frames, rate); }
FLAC_EXPORT(flacInput) float *flacInput(int channel) { return input[channel != 0]; }
FLAC_EXPORT(flacData) const uint8_t *flacData() { return encoder.out.data; }
FLAC_EXPORT(flacBlockSize) int flacBlockSize() { return blockSize; }
FLAC_EXPORT(flacBlock) int flacBlock(int n) { return encoder.frame(input[0], input[1], n); }
#else
extern "C" int32_t ebl_flac_write_planar(const float *left, const float *right, int64_t frames,
                                          double rate, const char *path, char *err, int32_t len) {
  auto fail = [&](const char *reason) {
    if (err && len > 0) std::snprintf(err, size_t(len), "%s", reason);
    return int32_t(1);
  };
  if (err && len > 0) err[0] = 0;
  if (!left || !right || !path || !*path) return fail("Invalid audio or FLAC output path.");
  try {
    auto encoder = std::make_unique<Encoder>();
    const int header = encoder->begin(frames, rate);
    if (!header) return fail("FLAC requires a nonempty track and a whole-number sample rate from 8 to 384 kHz.");
    // Prepare allocations before opening the file. Only replace the destination
    // once every frame and the final flush have succeeded.
    const std::string destination(path);
    std::string tmp = destination.substr(0, destination.find_last_of('/') + 1) + ".effbandlab-flac-XXXXXX";
    const int fd = ::mkstemp(tmp.data());
    if (fd < 0) return fail("Cannot create a temporary FLAC file in that folder.");
    std::FILE *file = ::fdopen(fd, "wb");
    if (!file) {
      ::close(fd);
      std::remove(tmp.c_str());
      return fail("Cannot open the temporary FLAC file.");
    }
    auto write = [&](int n) {
      return n > 0 && std::fwrite(encoder->out.data, 1, size_t(n), file) == size_t(n);
    };
    bool ok = write(header);
    for (int64_t start = 0; ok && start < frames; start += blockSize) {
      const int n = int(std::min<int64_t>(blockSize, frames - start));
      ok = write(encoder->frame(left + start, right + start, n));
    }
    if (std::fclose(file) != 0) ok = false;
    if (ok && std::rename(tmp.c_str(), path) == 0) return 0;
    std::remove(tmp.c_str());
    return fail("Could not finish writing the FLAC file. Check available space and permissions.");
  } catch (...) {
    return fail("Could not prepare the FLAC export.");
  }
}
extern "C" int32_t ebl_flac_write(const ebl_audio *audio, const char *path, char *err, int32_t len) {
  return ebl_flac_write_planar(ebl_audio_channel(audio, 0), ebl_audio_channel(audio, 1),
                               ebl_audio_frames(audio), ebl_audio_sample_rate(audio), path, err, len);
}
#endif
