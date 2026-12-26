// Stereo audio buffer, WAV files and sample-rate conversion.
#pragma once

#include "progress.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

struct ebl_audio;

namespace ebl {

struct Audio {
  double sampleRate = 44100;
  std::vector<float> l, r;
  int64_t frames() const { return static_cast<int64_t>(l.size()); }
  void resize(int64_t n) { l.assign(n, 0.f); r.assign(n, 0.f); }
};

// Longest input accepted, in frames (60 minutes at 96 kHz).
constexpr int64_t kMaxFrames = int64_t(60) * 60 * 96000;

// Transfer an already-decoded stereo buffer to an immutable C handle
// without duplicating either channel. Returns null on invalid input or OOM.
ebl_audio *takeAudio(Audio &&audio) noexcept;

inline double samplePeak(const Audio &a) {
  float p = 0;
  for (float v : a.l) p = std::max(p, std::fabs(v));
  for (float v : a.r) p = std::max(p, std::fabs(v));
  return p;
}
// Replaces NaN and infinity with silence and bounds wild values.
inline void sanitize(Audio &a) {
  for (auto *ch : {&a.l, &a.r})
    for (float &v : *ch)
      v = std::isfinite(v) ? std::clamp(v, -64.f, 64.f) : 0.f;
}

// PCM 8/16/24/32-bit and 32/64-bit float, including WAVE_FORMAT_EXTENSIBLE.
// Mono is duplicated; channels beyond the second are ignored.
bool readWav(const std::string &path, Audio &out, std::string &error);
bool parseWav(const uint8_t *data, size_t size, Audio &out, std::string &error);
// bits: 16 or 24 (TPDF dithered) or 32 (float). Writes to a temporary file
// first so a failed export never leaves a half-written one.
bool writeWav(const std::string &path, const Audio &a, int bits, std::string &error);

// Empty result on cancellation, invalid rates or an oversized output.
Audio resample(const Audio &in, double outRate);
Audio resample(const Audio &in, double outRate, const Progress &progress);

#ifndef __wasm__
// Native overdubs use the same sinc kernel at an exact output-frame offset.
// The caller checks for overlap and uses this only for different rates.
Audio resampleWindow(const Audio &in, double outRate, int64_t offset, int64_t duration,
                     const Progress &progress);
#endif

// Lowest and highest sample (either channel) in each of `buckets` slices.
void computePeaks(const std::vector<float> &l, const std::vector<float> &r, int buckets, float *mins,
                  float *maxs);

} // namespace ebl
