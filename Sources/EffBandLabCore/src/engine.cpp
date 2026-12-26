#include "engine.hpp"

#include <limits>

namespace ebl {

EqBand matchBand(int i, double gainDb) {
  static const double freq[EBL_MATCH_BANDS] = {80, 130, 250, 500, 1000, 2000, 4000, 7500, 11000};
  EqBand b;
  b.gainDb = gainDb;
  b.freq = freq[i];
  if (i == 0) { b.type = Filter::LowShelf; b.q = 0.707; }
  else if (i == EBL_MATCH_BANDS - 1) { b.type = Filter::HighShelf; b.q = 0.707; }
  else { b.type = Filter::Peak; b.q = 1.0; }
  return b;
}

ebl_settings checked(const ebl_settings &in) {
  ebl_settings s = in;
  auto bound = [](double v, double lo, double hi, double fallback) {
    return std::isfinite(v) ? std::clamp(v, lo, hi) : fallback;
  };
  const int count = static_cast<int>(profiles().size());
  if (s.profile < 0 || s.profile >= count) s.profile = 0;
  s.intensity = bound(s.intensity, 0, 100, 50);
  s.input_gain_db = bound(s.input_gain_db, -20, 20, -4.5);
  s.low_db = bound(s.low_db, -6, 6, 0);
  s.mid_db = bound(s.mid_db, -6, 6, 0);
  s.high_db = bound(s.high_db, -6, 6, 0);
  s.ceiling_db = bound(s.ceiling_db, -6, 0, -1);
  for (double &g : s.match_gains_db) g = bound(g, -6, 6, 0);
  s.match_trim_db = bound(s.match_trim_db, -18, 18, 0);
  s.match_width = bound(s.match_width, 0.7, 1.4, 1);
  return s;
}

double resolveInputGainDb(const ebl_settings &s, double peak) {
  return s.auto_gain ? autoInputGainDb(peak) : s.input_gain_db;
}

template<typename Visit>
static void visitTone(const ebl_settings &s, const ProfileParams &p, double sr, Visit emit) {
  auto add = [&](const EqBand &b) {
    const Coeffs c = Coeffs::design(b.type, sr, b.freq, b.gainDb, b.q);
    if (!c.isIdentity()) emit(c);
  };
  for (const EqBand &b : p.eq) add(b);
  if (!s.eq_bypass) {
    add({Filter::LowShelf, 120, s.low_db, 0.707});
    add({Filter::Peak, 1000, s.mid_db, 0.7});
    add({Filter::HighShelf, 6000, s.high_db, 0.707});
  }
  if (s.match_enabled)
    for (int i = 0; i < EBL_MATCH_BANDS; ++i) add(matchBand(i, s.match_gains_db[i]));
}

std::vector<Coeffs> toneFilters(const ebl_settings &s, const ProfileParams &p, double sr) {
  std::vector<Coeffs> out;
  visitTone(s, p, sr, [&](const Coeffs &c) { out.push_back(c); });
  return out;
}

Engine::Engine(double sr, const ebl_settings &raw, double inputGainDb, const ProfileParams *override) {
  const ebl_settings s = checked(raw);
  p_ = override ? *override : paramsForIntensity(profiles()[s.profile], s.intensity);
  colourFilter_.design(ColourStage::kTaps, 6.8);
  TruePeak::design(tpFilter_);
  for (const Coeffs &c : toneFilters(s, p_, sr)) eq_.add(c);
  configure(sr, s, inputGainDb, false);
}

void Engine::prepareLive(double sr, const ebl_settings &s, double gain, int fade) {
  if (!live_) {
    colourFilter_.design(ColourStage::kTaps, 6.8);
    TruePeak::design(tpFilter_);
    live_ = true;
  }
  p_ = paramsForIntensity(profiles()[s.profile], s.intensity);
  Coeffs filters[kEqBands + 3 + EBL_MATCH_BANDS];
  int count = 0;
  visitTone(s, p_, sr, [&](const Coeffs &c) { filters[count++] = c; });
  liveEq_.set(filters, count, fade);
  configure(sr, s, gain, fade > 0);
  liveGain_.set(inputGain_, fade);
  liveWidth_.set(width_, fade);
  liveMakeup_.set(makeup_, fade);
}

void Engine::configure(double sr, const ebl_settings &s, double inputGainDb, bool keep) {
  inputGain_ = dbToLin(inputGainDb);
  deess_.prepare(sr, p_.deessHz, 1.4, p_.deessThresholdDb, p_.deessRatio, keep);

  multiband_ = p_.mb[0].active() || p_.mb[1].active() || p_.mb[2].active();
  if (multiband_) {
    if (!keep) crossover_ = {};
    crossover_.design(sr, p_.xoverLow, p_.xoverHigh);
    for (int i = 0; i < 3; ++i) mb_[i].prepare(p_.mb[i], sr, false, keep);
  }
  glueOn_ = p_.glue.active();
  if (glueOn_) glue_.prepare(p_.glue, sr, p_.glueFeedback, keep);
  shaper_.prepare(sr, p_.transientAttackDb, p_.transientSustainDb, keep);

  width_ = p_.width * (s.match_enabled ? s.match_width : 1.0);
  monoBass_ = p_.monoBelowHz > 10;
  if (monoBass_ && !keep)
    sideHighPass_ = Biquad(Coeffs::design(Filter::HighPass, sr, p_.monoBelowHz, 0, 0.707));

  makeup_ = dbToLin(p_.makeupDb + (s.match_enabled ? s.match_trim_db : 0.0));
  colour_.prepare(p_.colour, sr, &colourFilter_, keep);
  limiter_.prepare(sr, s.ceiling_db, p_.releaseSeconds, &tpFilter_, keep);
}

void Engine::process(float *left, float *right, int n) {
  for (int i = 0; i < n; ++i) {
    double l = std::isfinite(left[i]) ? std::clamp<double>(left[i], -64, 64) : 0;
    double r = std::isfinite(right[i]) ? std::clamp<double>(right[i], -64, 64) : 0;
    if (live_) {
      inputGain_ = liveGain_.next();
      width_ = liveWidth_.next();
      makeup_ = liveMakeup_.next();
    }
    l *= inputGain_;
    r *= inputGain_;
    if (live_) liveEq_.tick(l, r);
    else eq_.tick(l, r);
    deess_.tick(l, r);

    if (multiband_) {
      double bl[3], br[3];
      crossover_.split(0, l, bl[0], bl[1], bl[2]);
      crossover_.split(1, r, br[0], br[1], br[2]);
      l = r = 0;
      for (int b = 0; b < 3; ++b) {
        const double g = mb_[b].gain(std::max(std::fabs(bl[b]), std::fabs(br[b])));
        l += bl[b] * g;
        r += br[b] * g;
      }
    }
    if (glueOn_) {
      const double g = glue_.gain(std::max(std::fabs(l), std::fabs(r)));
      l *= g;
      r *= g;
    }
    const double t = shaper_.gain(std::max(std::fabs(l), std::fabs(r)));
    l *= t;
    r *= t;

    if (monoBass_ || width_ != 1.0) {
      const double m = 0.5 * (l + r);
      double side = 0.5 * (l - r);
      if (monoBass_) side = sideHighPass_.tick(side);
      side *= width_;
      l = m + side;
      r = m - side;
    }
    colour_.tick(l, r); // before make-up, so its character does not depend on it
    l *= makeup_;
    r *= makeup_;
    limiter_.tick(l, r);
    left[i] = static_cast<float>(l);
    right[i] = static_cast<float>(r);
  }
}

Audio render(const Audio &in, const ebl_settings &raw, const Progress &progress,
             const ProfileParams *override) {
  const ebl_settings s = checked(raw);
  if (progress && !progress(0)) return {};
  if (s.bypass) {
    Audio copy = in;
    if (progress && !progress(1)) return {};
    return copy;
  }
  Audio out;
  out.sampleRate = in.sampleRate;
  out.resize(in.frames());
  if (in.frames() == 0) return out;

  Engine engine(in.sampleRate, s, resolveInputGainDb(s, samplePeak(in)), override);
  StereoPeak meter;
  const int64_t latency = engine.latency();
  const int64_t total = in.frames() + latency;
  constexpr int kBlock = 4096;
  float l[kBlock], r[kBlock];
  for (int64_t at = 0; at < total; at += kBlock) {
    const int n = static_cast<int>(std::min<int64_t>(kBlock, total - at));
    for (int i = 0; i < n; ++i) {
      const int64_t j = at + i;
      l[i] = j < in.frames() ? in.l[j] : 0.f;
      r[i] = j < in.frames() ? in.r[j] : 0.f;
    }
    engine.process(l, r, n);
    for (int i = 0; i < n; ++i) {
      const int64_t j = at + i - latency;
      if (j >= 0) {
        out.l[j] = l[i];
        out.r[j] = r[i];
        meter.push(l[i], r[i]);
      }
    }
    if (progress && !progress(0.98 * double(at + n) / double(total))) return {};
  }
  // Re-check the delivered file, including its edges. Only trim peaks
  // within 0.01 dB of the ceiling. The guard covers the observed 32x-grid
  // difference and meter rounding in validation. Leave quieter files alone.
  const double peak = meter.finish(), ceiling = dbToLin(s.ceiling_db - 0.01);
  if (peak > ceiling) {
    const double trim = ceiling / peak * (1.0 - 4.0 * std::numeric_limits<float>::epsilon());
    for (int64_t j = 0; j < out.frames(); ++j) {
      out.l[j] = static_cast<float>(out.l[j] * trim);
      out.r[j] = static_cast<float>(out.r[j] * trim);
      if (progress && j % 65536 == 0 && !progress(0.98 + 0.02 * double(j) / out.frames()))
        return {};
    }
  }
  if (progress && !progress(1)) return {};
  return out;
}

} // namespace ebl
