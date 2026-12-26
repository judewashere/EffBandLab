// Native, non-destructive layer mix. The control thread owns all buffers.
// Live playback and offline export use the same compensated block renderer.
#pragma once

#include "live.hpp"

#include <memory>

namespace ebl {

struct LayerPlan {
  struct Clip {
    std::shared_ptr<const Audio> audio;
    int64_t offset = 0;
    uint64_t id = 0;
    double gainL = 0, gainR = 0;
    int count = 0;
    double rows[EBL_FX_MAX_STAGES * EBL_FX_STRIDE]{};
  };
  Clip clips[EBL_MAX_LAYERS];
  int count = 0;

  // Copy the rows and retain the PCM before calling any host callbacks.
  template<class Retain> bool capture(const ebl_layer *layers, int n, Retain retain) {
    if (!layers || n < 1 || n > EBL_MAX_LAYERS) return false;
    bool solo = false;
    for (int i = 0; i < n; ++i) solo = solo || layers[i].solo;
    for (int i = 0; i < n; ++i) {
      const auto &s = layers[i];
      if (!s.audio || s.offset_frames < 0 || !(s.gain >= 0 && s.gain <= 16) ||
          !(s.pan >= -1 && s.pan <= 1) || (s.mute != 0 && s.mute != 1) ||
          (s.solo != 0 && s.solo != 1) || !fx::valid(s.stages, s.count)) return false;
      for (int j = 0; j < i; ++j) if (s.id && s.id == layers[j].id) return false;
      auto &c = clips[i];
      c.audio = retain(s.audio);
      c.offset = s.offset_frames;
      c.id = s.id;
      const double gain = s.mute || (solo && !s.solo) ? 0 : s.gain;
      c.gainL = gain * (1 - std::max(0., s.pan));
      c.gainR = gain * (1 + std::min(0., s.pan));
      c.count = s.count;
      if (s.count) std::copy_n(s.stages, s.count * EBL_FX_STRIDE, c.rows);
    }
    count = n;
    return true;
  }

  bool fits(double rate, int64_t frames) const {
    if (!count || !(rate >= 8000 && rate <= 384000) || frames <= 0 || frames > kMaxFrames)
      return false;
    for (int i = 0; i < count; ++i) {
      const auto &c = clips[i];
      if (!c.audio || c.audio->sampleRate != rate || c.audio->frames() <= 0 ||
          c.offset > frames - c.audio->frames()) return false;
    }
    return true;
  }
};

class LayerBus {
  struct Voice {
    std::shared_ptr<const Audio> audio;
    int64_t offset = 0;
    uint64_t id = 0;
    std::unique_ptr<Live> fx;
    int latency = 0;
    LiveRamp gainL, gainR;
    bool started = false;

    void mix(const LayerPlan::Clip &c, int fade) {
      gainL.set(c.gainL, started ? fade : 0);
      gainR.set(c.gainR, started ? fade : 0);
    }
  };
  Voice voices_[EBL_MAX_LAYERS];
  int count_ = 0, latency_ = 0, fade_ = 0;
  int64_t frames_ = 0, origin_ = 0, elapsed_ = 0;
  float workL_[EBL_LIVE_MAX_FRAMES], workR_[EBL_LIVE_MAX_FRAMES];
  double sumL_[EBL_LIVE_MAX_FRAMES], sumR_[EBL_LIVE_MAX_FRAMES];

public:
  // Each Live processor also enforces its own 64 MiB budget. Prefer
  // adjustable four-second taps where the graph budget permits them.
  static bool fitsBudget(const LayerPlan &plan, double rate, const double *rows, int count,
                         bool master, bool compact) {
    if (count < 0 || count > EBL_FX_MAX_STAGES) return false;
    double storage = 0;
    const int delay = Live::estimate(rate, rows, count, master, nullptr, &storage, compact);
    if (delay < 0) return false;
    storage += sizeof(LayerBus) + 2 * delay * sizeof(float) + 256 * 1024;
    for (int i = 0; i < plan.count; ++i) {
      const auto &c = plan.clips[i];
      if (!c.count) continue;
      double extra = 0;
      if (Live::estimate(rate, c.rows, c.count, false, nullptr, &extra, compact) < 0) return false;
      storage += extra;
    }
    return storage <= 96. * 1024 * 1024;
  }

  bool prepare(const LayerPlan &plan, double rate, int64_t frames, bool compact) {
    if (!plan.fits(rate, frames)) return false;
    frames_ = frames;
    count_ = plan.count;
    fade_ = std::max(1, int(std::lround(.008 * rate)));
    for (int i = 0; i < count_; ++i) {
      auto &v = voices_[i];
      const auto &c = plan.clips[i];
      v.audio = c.audio;
      v.offset = c.offset;
      v.id = c.id;
      v.mix(c, 0);
      if (!c.count) continue;
      v.fx = std::make_unique<Live>();
      if (!v.fx->prepare(rate, c.rows, c.count, nullptr, 0, compact)) return false;
      v.latency = v.fx->latency();
      latency_ = std::max(latency_, v.latency);
    }
    return true;
  }

  // Control thread reads only immutable topology and reserved capacities.
  bool compatible(const LayerPlan &plan) const {
    if (count_ != plan.count) return false;
    for (int i = 0; i < count_; ++i) {
      const auto &c = plan.clips[i];
      const auto &v = voices_[i];
      if (c.id != v.id || c.audio != v.audio || c.offset != v.offset ||
          (v.fx ? !v.fx->compatible(c.rows, c.count, nullptr, 0) : c.count != 0)) return false;
    }
    return true;
  }

  // Only the audio thread changes the state of a published graph.
  void update(const LayerPlan &plan) {
    for (int i = 0; i < count_; ++i) {
      auto &v = voices_[i];
      const auto &c = plan.clips[i];
      v.mix(c, fade_);
      if (v.fx) v.fx->update(c.rows, c.count, nullptr, 0);
    }
  }
  int latency() const { return latency_; }

  void reset(int64_t origin) {
    origin_ = origin;
    elapsed_ = 0;
    for (int i = 0; i < count_; ++i) {
      auto &v = voices_[i];
      if (v.started && v.fx) v.fx->reset();
      v.started = false;
      v.gainL.set(v.gainL.target, 0);
      v.gainR.set(v.gainR.target, 0);
    }
  }

  // Every voice sees at most n samples, even for one-frame loops or very
  // long pitch shifters. Faster voices start later so the first valid
  // output of every chain occupies the same compensated timeline.
  int process(float *left, float *right, int n, bool loop) {
    std::fill_n(sumL_, n, 0.);
    std::fill_n(sumR_, n, 0.);
    const int skip = int(std::clamp<int64_t>(latency_ - elapsed_, 0, n));
    const int64_t out = origin_ + elapsed_ - latency_;
    for (int i = 0; i < count_; ++i) {
      auto &v = voices_[i];
      const Audio &a = *v.audio;
      const int64_t input = out + v.latency;
      const int64_t start = std::max(origin_, v.offset);
      const int64_t end = v.offset + a.frames();
      const int first = int(std::clamp<int64_t>(start - input, 0, n));
      const int last = loop ? n : int(std::clamp<int64_t>(end - out, 0, n));
      if (first >= last) continue;
      v.started = true;
      for (int j = first; j < last; ++j) {
        const int64_t at = (loop ? (input + j) % frames_ : input + j) - v.offset;
        const bool active = at >= 0 && at < a.frames();
        workL_[j] = active ? a.l[at] : 0;
        workR_[j] = active ? a.r[at] : 0;
      }
      if (v.fx) v.fx->process(workL_ + first, workR_ + first, last - first,
                             loop ? int(kMaxFrames) : int(end - input - first), 1.e8f);
      for (int j = first; j < last; ++j) {
        const double gl = v.gainL.next(), gr = v.gainR.next();
        if (j < skip) continue;
        const int64_t pos = loop ? (out + j) % frames_ : out + j;
        if (pos < v.offset || pos >= end) continue;
        sumL_[j] += workL_[j] * gl;
        sumR_[j] += workR_[j] * gr;
      }
    }
    for (int i = 0; i < n; ++i) {
      left[i] = float(sumL_[i]);
      right[i] = float(sumR_[i]);
    }
    elapsed_ += n;
    return skip;
  }
};

inline Audio mixLayers(const LayerPlan &plan, double rate, int64_t frames,
                       ebl_progress_fn progress, void *context) {
  if (!plan.fits(rate, frames) || (progress && !progress(0, context))) return {};
  auto bus = std::make_unique<LayerBus>();
  const bool compact = !LayerBus::fitsBudget(plan, rate, nullptr, 0, false, false);
  if ((compact && !LayerBus::fitsBudget(plan, rate, nullptr, 0, false, true)) ||
      !bus->prepare(plan, rate, frames, compact)) return {};
  Audio output;
  output.sampleRate = rate;
  output.l.reserve(frames);
  output.r.reserve(frames);
  float l[EBL_LIVE_MAX_FRAMES], r[EBL_LIVE_MAX_FRAMES];
  const int64_t total = frames + bus->latency();
  for (int64_t at = 0; at < total;) {
    const int n = int(std::min<int64_t>(EBL_LIVE_MAX_FRAMES, total - at));
    const int skip = bus->process(l, r, n, false);
    output.l.insert(output.l.end(), l + skip, l + n);
    output.r.insert(output.r.end(), r + skip, r + n);
    at += n;
    if (progress && !progress(double(at) / total, context)) return {};
  }
  return output;
}

} // namespace ebl
