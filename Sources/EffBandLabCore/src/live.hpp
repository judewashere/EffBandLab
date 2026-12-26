// Stateful stereo FX and optional mastering. Each stream has one owner.
// No host callbacks, locks or per-block memory management on this path.
#pragma once

#include "engine.hpp"
#include "fx.hpp"

namespace ebl {

class Live {
public:
  Live() = default;
  Live(const Live &) = delete;
  Live &operator=(const Live &) = delete;

  static int estimate(double sr, const double *rows, int count, bool master, bool *full = nullptr,
                      double *storage = nullptr, bool compact = false) {
    if (!(sr >= 8000 && sr <= 384000) || count < 0 || count > EBL_LIVE_MAX_STAGES ||
        (count && !rows)) return -1;
    int samples = master ? int(std::lround(.002 * sr)) - 1 +
                        (TruePeak::kTaps - 1) / 2 + ColourStage::kTaps - 1 : 0;
    // A conservative budget for both master banks, fixed storage, filter
    // histories, alignment and delay lines. Prefer full-length adjustable
    // taps, falling back to exact tap lengths on densely populated racks.
    constexpr double budget = 64. * 1024 * 1024;
    double bytes = sizeof(Live) + 1024 * 1024;
    double extra = 0;
    for (int i = 0; i < count; ++i) {
      const double *p = rows + i * EBL_FX_STRIDE;
      if (!fx::validRow(p)) return -1;
      const int op = int(p[0]), latency = fx::delayFrames(sr, op);
      samples += latency;
      bytes += 1024 + 2 * latency * sizeof(double);
      if (op == fx::Delay) {
        const double requested = std::ceil(fx::delayTap(p, 0, sr)) + std::ceil(fx::delayTap(p, 1, sr));
        bytes += requested * sizeof(double);
        extra += (2 * std::ceil(4 * sr) - requested) * sizeof(double);
      } else if (op == fx::Reverb) bytes += sr * 1.6 * sizeof(double);
      else if (op == fx::Chorus) bytes += sr * .3 * sizeof(double);
      else if (op == fx::Pitch) bytes += 4 * latency * sizeof(double);
      else if (op == fx::Saturation) bytes += 32768;
    }
    const bool reserve = !compact && bytes + extra <= budget;
    if (full) *full = reserve;
    if (storage) *storage = bytes + (reserve ? extra : 0);
    return bytes <= budget ? samples : -1;
  }

  static bool mastering(const ebl_settings *s) { return s && !s->bypass; }
  static bool validGain(double gain) { return gain >= -20 && gain <= 20; }
  int latency() const { return latency_; }
  double sampleRate() const { return rate_; }

  // Call once on a freshly constructed instance.
  bool prepare(double sr, const double *rows, int count, const ebl_settings *master, double gain,
               bool compact = false) {
    bool full;
    const bool enabled = mastering(master);
    const int frames = estimate(sr, rows, count, enabled, &full, nullptr, compact);
    if (rate_ || frames < 0 || !validGain(gain)) return false;
    rate_ = sr;
    count_ = count;
    latency_ = frames;
    fade_ = std::max(1, int(std::lround(sr * .008)));
    for (int i = 0; i < count; ++i)
      stages_[i].prepare(sr, rows + i * EBL_FX_STRIDE, full);
    enabled_ = enabled;
    if (enabled_) {
      settings_ = checked(*master);
      gain_ = gain;
      for (auto &e : masters_) e.prepareLive(rate_, settings_, gain_, 0);
      masterSkip_ = masters_[0].latency();
    }
    return true;
  }

  bool compatible(const double *rows, int count, const ebl_settings *master, double gain) const {
    if (!rate_ || !validGain(gain) || mastering(master) != enabled_ ||
        count != count_ || (count && !rows)) return false;
    for (int i = 0; i < count; ++i) {
      const double *p = rows + i * EBL_FX_STRIDE;
      if (!fx::validRow(p) || !stages_[i].unit.compatible(p)) return false;
    }
    return true;
  }

  bool update(const double *rows, int count, const ebl_settings *master, double gain) {
    if (!compatible(rows, count, master, gain)) return false;
    const int fade = started_ ? fade_ : 0;
    for (int i = 0; i < count_; ++i)
      stages_[i].unit.configure(rows + i * EBL_FX_STRIDE, fade);
    if (enabled_) {
      const ebl_settings s = checked(*master);
      if (fade && s.profile != settings_.profile) {
        // A changed profile can enable an entirely different crossover
        // or colour topology. Prime its independent latency before fading.
        transition_ = masters_[active_].latency() + fade;
        masters_[1 - active_].prepareLive(rate_, s, gain, 0);
      } else {
        masters_[transition_ ? 1 - active_ : active_].prepareLive(rate_, s, gain, fade);
      }
      settings_ = s;
      gain_ = gain;
    }
    return true;
  }

  void reset() {
    for (int i = 0; i < count_; ++i) stages_[i].reset();
    started_ = false;
    active_ = transition_ = 0;
    if (enabled_) {
      masters_[0].prepareLive(rate_, settings_, gain_, 0);
      masterSkip_ = masters_[0].latency();
    }
  }

  bool process(float *l, float *r, int n, int remaining = int(kMaxFrames), float inputLimit = 64.f) {
    if (!rate_ || !l || !r || n < 1 || n > EBL_LIVE_MAX_FRAMES) return false;
    const uintptr_t a = reinterpret_cast<uintptr_t>(l), b = reinterpret_cast<uintptr_t>(r);
    if ((a > b ? a - b : b - a) < size_t(n) * sizeof(float)) return false;
    started_ = true;
    for (int i = 0; i < n; ++i) {
      l[i] = std::isfinite(l[i]) ? std::clamp(l[i], -inputLimit, inputLimit) : 0;
      r[i] = std::isfinite(r[i]) ? std::clamp(r[i], -inputLimit, inputLimit) : 0;
    }
    // Stage-by-stage offline renders cut every insert at the source end.
    // During a finite drain, let each insert finish its delay but never
    // feed its tail into a later noncausal stage or the master limiter.
    int64_t end = remaining;
    auto trim = [&] {
      if (end < n) for (int i = end > 0 ? int(end) : 0; i < n; ++i) l[i] = r[i] = 0;
    };
    trim();
    int skip = 0;
    for (int i = 0; i < count_ && skip < n; ++i) {
      skip += stages_[i].process(l + skip, r + skip, n - skip);
      end += stages_[i].latency;
      trim();
    }
    if (enabled_ && skip < n) {
      processMaster(l + skip, r + skip, n - skip);
      end = int64_t(remaining) + latency_;
      trim();
    }
    return true;
  }

private:
  struct Stage {
    fx::Unit unit;
    fx::Ring dryL, dryR;
    int latency = 0, skip = 0;
    void prepare(double rate, const double *row, bool full) {
      unit.prepare(rate, row, true, full);
      skip = latency = fx::delayFrames(rate, int(row[0]));
      if (latency) { dryL.prepare(latency); dryR.prepare(latency); }
    }
    void reset() {
      unit.reset();
      skip = latency;
      dryL.reset();
      dryR.reset();
    }
    // The next stage must not advance a modulator or sample-hold clock
    // while a preceding compensated insert is still filling its history.
    int process(float *left, float *right, int n) {
      const int priming = std::min(skip, n);
      for (int i = 0; i < n; ++i) {
        double l = left[i], r = right[i];
        const double dl = latency ? dryL.read(latency) : l;
        const double dr = latency ? dryR.read(latency) : r;
        if (latency) { dryL.write(l); dryR.write(r); }
        unit.tick(l, r);
        if (i < priming) { left[i] = right[i] = 0; continue; }
        const double dry = unit.dry(), wet = unit.wet();
        l = dry * dl + wet * l;
        r = dry * dr + wet * r;
        // Reserve unity protection for the optional final limiter. This
        // emergency bound only prevents extreme chains overflowing float.
        left[i] = std::isfinite(l) ? float(std::clamp(l, -1.e8, 1.e8)) : 0;
        right[i] = std::isfinite(r) ? float(std::clamp(r, -1.e8, 1.e8)) : 0;
      }
      skip -= priming;
      return priming;
    }
  } stages_[EBL_LIVE_MAX_STAGES];

  void processMaster(float *l, float *r, int n) {
    if (!transition_) masters_[active_].process(l, r, n);
    else {
      float *a = scratch_[0], *b = scratch_[1];
      for (int i = 0; i < n; ++i) { a[i] = l[i]; b[i] = r[i]; }
      masters_[active_].process(l, r, n);
      masters_[1 - active_].process(a, b, n);
      for (int i = 0; i < n; ++i) {
        if (!transition_) { l[i] = a[i]; r[i] = b[i]; continue; }
        if (transition_ <= fade_) {
          const float w = float(transition_) / fade_;
          l[i] = a[i] + w * (l[i] - a[i]);
          r[i] = b[i] + w * (r[i] - b[i]);
        }
        if (!--transition_) active_ = 1 - active_;
      }
    }
    const int priming = std::min(masterSkip_, n);
    for (int i = 0; i < priming; ++i) l[i] = r[i] = 0;
    masterSkip_ -= priming;
  }

  Engine masters_[2];
  float scratch_[2][EBL_LIVE_MAX_FRAMES];
  ebl_settings settings_{};
  double rate_ = 0, gain_ = 0;
  int count_ = 0, latency_ = 0, fade_ = 0;
  int active_ = 0, transition_ = 0, masterSkip_ = 0;
  bool enabled_ = false, started_ = false;
};

} // namespace ebl
