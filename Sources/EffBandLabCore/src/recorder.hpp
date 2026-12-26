// The device provides the tap. This buffer owns only PCM and has one writer.
#pragma once

#include "audio.hpp"

#include <atomic>

static_assert(std::atomic<int64_t>::is_always_lock_free);
static_assert(std::atomic<float>::is_always_lock_free);

struct ebl_recorder {
  const double sampleRate;
  const int32_t channels;
  const int64_t capacity;
  // One plane for a mono device. Expand to stereo only when committing.
  std::vector<float> samples;
  std::atomic<int64_t> frames{0};
  std::atomic<float> peak{0}, blockPeak{0};

  ebl_recorder(double rate, int32_t count, int64_t limit)
      : sampleRate(rate), channels(count), capacity(limit), samples(size_t(limit) * count) {}

  int32_t push(const float *left, const float *right, int32_t count, bool interleaved) noexcept {
    if (count <= 0 || !left || (channels == 2 && !interleaved && !right)) return 0;
    const int64_t start = frames.load(std::memory_order_relaxed);
    const int32_t accepted = int32_t(std::min<int64_t>(count, capacity - start));
    if (!accepted) return 0;

    float high = 0;
    const int stride = interleaved ? channels : 1;
    for (int ch = 0; ch < channels; ++ch) {
      const float *input = ch == 0 ? left : (interleaved ? left + 1 : right);
      float *output = samples.data() + ch * capacity + start;
      for (int32_t i = 0; i < accepted; ++i) {
        const float x = input[i * stride];
        const float y = std::isfinite(x) ? std::clamp(x, -64.f, 64.f) : 0.f;
        output[i] = y;
        high = std::max(high, std::fabs(y));
      }
    }
    blockPeak.store(high, std::memory_order_relaxed);
    peak.store(std::max(peak.load(std::memory_order_relaxed), high), std::memory_order_relaxed);
    frames.store(start + accepted, std::memory_order_release);
    return accepted;
  }

  void reset() noexcept {
    blockPeak.store(0, std::memory_order_relaxed);
    peak.store(0, std::memory_order_relaxed);
    frames.store(0, std::memory_order_release);
  }

  ebl::Audio snapshot() const {
    const int64_t n = frames.load(std::memory_order_acquire);
    if (!n) return {};
    ebl::Audio result;
    result.sampleRate = sampleRate;
    const float *left = samples.data();
    const float *right = channels == 1 ? left : left + capacity;
    result.l.assign(left, left + n);
    result.r.assign(right, right + n);
    return result;
  }
};

namespace ebl {

inline Audio mixRecording(const Audio &backing, const Audio &take, int64_t offset,
                          double backingGain, double takeGain, int64_t duration,
                          const Progress &progress) {
  if (!(backingGain >= 0 && backingGain <= 16 && takeGain >= 0 && takeGain <= 16) ||
      duration < 0 || duration > kMaxFrames || offset < -kMaxFrames || offset > kMaxFrames)
    return {};
  const double ratio = backing.sampleRate / take.sampleRate;
  const int64_t converted = std::max<int64_t>(1, std::llround(take.frames() * ratio));
  const int64_t frames = duration ? duration : std::max(backing.frames(), offset + converted);
  if (frames > kMaxFrames) return {};
  const bool audible = takeGain && offset < frames && offset + converted > 0;
  const bool convert = audible && backing.sampleRate != take.sampleRate;
  // Keep only the output planes. Converted samples land at their final
  // offset, so even a long take trimmed to a short window needs no copy.
  Audio output;
  if (convert) {
    output = resampleWindow(take, backing.sampleRate, offset, frames, progress.range(0, .75));
    if (output.frames() != frames) return {};
  } else {
    if (progress && !progress(0)) return {};
    output.sampleRate = backing.sampleRate;
    output.l.reserve(frames);
    output.r.reserve(frames);
  }

  const Progress report = progress.range(convert ? .75 : 0, 1);
  // The timeline can have leading or trailing silence on either input.
  // Accumulate in double precision and keep headroom for later mastering.
  for (int64_t at = 0; at < frames;) {
    const int64_t end = std::min(frames, at + 16384);
    for (; at < end; ++at) {
      double left = 0, right = 0;
      if (at < backing.frames()) {
        left = backingGain * backing.l[at];
        right = backingGain * backing.r[at];
      }
      if (convert) {
        left += takeGain * output.l[at];
        right += takeGain * output.r[at];
        output.l[at] = float(std::clamp(left, -64., 64.));
        output.r[at] = float(std::clamp(right, -64., 64.));
      } else {
        const int64_t source = at - offset;
        if (audible && source >= 0 && source < converted) {
          left += takeGain * take.l[source];
          right += takeGain * take.r[source];
        }
        output.l.push_back(float(std::clamp(left, -64., 64.)));
        output.r.push_back(float(std::clamp(right, -64., 64.)));
      }
    }
    if (report && !report(double(end) / frames)) return {};
  }
  return output;
}

} // namespace ebl
