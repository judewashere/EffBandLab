// EffBandLab DSP building blocks. No platform dependencies.
// All processing is in double precision; audio buffers are float.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace ebl {

constexpr double kPi = 3.14159265358979323846;

inline double dbToLin(double db) { return std::pow(10.0, db / 20.0); }
inline double linToDb(double x) { return 20.0 * std::log10(std::max(x, 1e-12)); }
inline double flushDenorm(double v) { return std::fabs(v) < 1e-20 ? 0.0 : v; }
inline double onePole(double seconds, double sampleRate) {
  return seconds <= 0 ? 0.0 : std::exp(-1.0 / (seconds * sampleRate));
}

// ---- parameter domains (intensity interpolation) ----
inline double clamp01(double v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
inline double normLin(double v, double mn, double mx) {
  return mx == mn ? 0 : clamp01((v - mn) / (mx - mn));
}
inline double denormLin(double n, double mn, double mx) {
  return mn + clamp01(n) * (mx - mn);
}
inline double normLog(double v, double mn, double mx) {
  if (v <= 0 || mn <= 0 || mx <= 0 || mn == mx) return 0;
  return clamp01(std::log(v / mn) / std::log(mx / mn));
}
inline double denormLog(double n, double mn, double mx) {
  return mn * std::pow(mx / mn, clamp01(n));
}

// Automatic input gain: bring the file's sample peak to -4.5 dBFS, never
// turning down by more than 4.5 dB or up by more than 20 dB. Silence and
// full-scale (or over) material get the default.
inline double autoInputGainDb(double peak) {
  const double floorAmp = dbToLin(-70.0);
  if (std::isfinite(peak) && peak > floorAmp && peak < 1.0)
    return std::clamp(-4.5 - 20.0 * std::log10(peak), -4.5, 20.0);
  return -4.5;
}

// ---- biquad (RBJ cookbook designs, transposed direct form II) ----
enum class Filter : int { Off, Peak, LowShelf, HighShelf, HighPass, LowPass, BandPass, AllPass };

struct Coeffs {
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;

  static Coeffs design(Filter type, double sampleRate, double freq, double gainDb, double q) {
    Coeffs c;
    if (type == Filter::Off) return c;
    if ((type == Filter::Peak || type == Filter::LowShelf || type == Filter::HighShelf) &&
        std::fabs(gainDb) < 1e-9)
      return c;
    freq = std::clamp(freq, 5.0, sampleRate * 0.49);
    q = std::clamp(q, 0.05, 30.0);
    const double A = std::pow(10.0, gainDb / 40.0);
    const double w = 2.0 * kPi * freq / sampleRate;
    const double cw = std::cos(w), sw = std::sin(w);
    const double alpha = sw / (2.0 * q);
    const double k = 2.0 * std::sqrt(A) * alpha;
    double b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
    switch (type) {
      case Filter::Peak:
        b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
        break;
      case Filter::LowShelf:
        b0 = A * ((A + 1) - (A - 1) * cw + k);
        b1 = 2 * A * ((A - 1) - (A + 1) * cw);
        b2 = A * ((A + 1) - (A - 1) * cw - k);
        a0 = (A + 1) + (A - 1) * cw + k;
        a1 = -2 * ((A - 1) + (A + 1) * cw);
        a2 = (A + 1) + (A - 1) * cw - k;
        break;
      case Filter::HighShelf:
        b0 = A * ((A + 1) + (A - 1) * cw + k);
        b1 = -2 * A * ((A - 1) + (A + 1) * cw);
        b2 = A * ((A + 1) + (A - 1) * cw - k);
        a0 = (A + 1) - (A - 1) * cw + k;
        a1 = 2 * ((A - 1) - (A + 1) * cw);
        a2 = (A + 1) - (A - 1) * cw - k;
        break;
      case Filter::HighPass:
        b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
        break;
      case Filter::LowPass:
        b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
        break;
      case Filter::BandPass:
        b0 = alpha; b1 = 0; b2 = -alpha;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
        break;
      case Filter::AllPass:
        b0 = 1 - alpha; b1 = -2 * cw; b2 = 1 + alpha;
        a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
        break;
      case Filter::Off: break;
    }
    c.b0 = b0 / a0; c.b1 = b1 / a0; c.b2 = b2 / a0; c.a1 = a1 / a0; c.a2 = a2 / a0;
    return c;
  }

  double magnitudeDb(double freq, double sampleRate) const {
    const double w = 2.0 * kPi * freq / sampleRate;
    const double c1 = std::cos(w), s1 = std::sin(w), c2 = std::cos(2 * w), s2 = std::sin(2 * w);
    const double nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
    const double dr = 1 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
    return 10.0 * std::log10(std::max((nr * nr + ni * ni) / (dr * dr + di * di), 1e-24));
  }
  bool isIdentity() const { return b0 == 1 && b1 == 0 && b2 == 0 && a1 == 0 && a2 == 0; }
};

struct Biquad {
  Coeffs c;
  double z1 = 0, z2 = 0;
  Biquad() = default;
  explicit Biquad(const Coeffs &k) : c(k) {}
  inline double tick(double x) {
    const double y = c.b0 * x + z1;
    z1 = flushDenorm(c.b1 * x - c.a1 * y + z2);
    z2 = flushDenorm(c.b2 * x - c.a2 * y);
    return y;
  }
  void reset() { z1 = z2 = 0; }
};

// A stereo chain of biquads.
struct FilterBank {
  std::vector<std::array<Biquad, 2>> stages;
  void add(const Coeffs &c) {
    if (!c.isIdentity()) stages.push_back({Biquad(c), Biquad(c)});
  }
  inline void tick(double &l, double &r) {
    for (auto &s : stages) { l = s[0].tick(l); r = s[1].tick(r); }
  }
};

struct LiveRamp {
  double value = 0, target = 0, delta = 0;
  int left = 0;
  void set(double v, int frames) {
    if (!frames) { target = value = v; left = 0; }
    else if (v != target) { target = v; left = frames; delta = (v - value) / frames; }
  }
  double next() {
    if (left && !--left) value = target;
    else if (left) value += delta;
    return value;
  }
};

// Two fixed filter banks let a live EQ move to new coefficients without
// interpolating high-Q poles or reinterpreting delay state at a new frequency.
// Unchanged sections keep their state. No arrays grow during an edit.
template<int N> class LiveFilters {
public:
  void set(const Coeffs *coefficients, int count, int fade) {
    bool changed = count != count_;
    for (int i = 0; !changed && i < count; ++i) changed = !same(coefficients[i], now_[i][0].c);
    if (fade && !changed) return;
    oldCount_ = count_;
    for (int i = 0; i < oldCount_; ++i)
      for (int c = 0; c < 2; ++c) old_[i][c] = now_[i][c];
    for (int i = 0; i < count; ++i)
      if (!fade || i >= count_ || !same(coefficients[i], now_[i][0].c))
        now_[i][0] = now_[i][1] = Biquad(coefficients[i]);
    count_ = count;
    remaining_ = duration_ = fade;
  }
  void tick(double &l, double &r) {
    double a = l, b = r;
    for (int i = 0; i < count_; ++i) {
      l = now_[i][0].tick(l);
      r = now_[i][1].tick(r);
    }
    if (remaining_) {
      for (int i = 0; i < oldCount_; ++i) {
        a = old_[i][0].tick(a);
        b = old_[i][1].tick(b);
      }
      const double w = double(remaining_--) / duration_;
      l += w * (a - l);
      r += w * (b - r);
    }
  }
private:
  static bool same(const Coeffs &a, const Coeffs &b) {
    return a.b0 == b.b0 && a.b1 == b.b1 && a.b2 == b.b2 && a.a1 == b.a1 && a.a2 == b.a2;
  }
  Biquad now_[N][2], old_[N][2];
  int count_ = 0, oldCount_ = 0, remaining_ = 0, duration_ = 0;
};

// ---- three-band Linkwitz-Riley crossover (24 dB/oct) ----
// low + mid + high is all-pass: flat magnitude.
struct Crossover3 {
  struct Channel {
    Biquad lp1a, lp1b, hp1a, hp1b, lp2a, lp2b, hp2a, hp2b, ap;
  } ch[2];
  void design(double sampleRate, double f1, double f2) {
    const double q = 0.70710678118654752;
    for (auto &c : ch) {
      c.lp1a.c = c.lp1b.c = Coeffs::design(Filter::LowPass, sampleRate, f1, 0, q);
      c.hp1a.c = c.hp1b.c = Coeffs::design(Filter::HighPass, sampleRate, f1, 0, q);
      c.lp2a.c = c.lp2b.c = Coeffs::design(Filter::LowPass, sampleRate, f2, 0, q);
      c.hp2a.c = c.hp2b.c = Coeffs::design(Filter::HighPass, sampleRate, f2, 0, q);
      c.ap.c = Coeffs::design(Filter::AllPass, sampleRate, f2, 0, q);
    }
  }
  inline void split(int i, double x, double &low, double &mid, double &high) {
    Channel &c = ch[i];
    const double lo = c.lp1b.tick(c.lp1a.tick(x));
    const double rest = c.hp1b.tick(c.hp1a.tick(x));
    low = c.ap.tick(lo); // phase-align the low band with the upper split
    mid = c.lp2b.tick(c.lp2a.tick(rest));
    high = c.hp2b.tick(c.hp2a.tick(rest));
  }
};

// ---- compressor ----
struct CompParams {
  double thresholdDb = 0, ratio = 1, kneeDb = 6, attackMs = 20, releaseMs = 150, makeupDb = 0;
  bool active() const { return ratio > 1.0001 || std::fabs(makeupDb) > 1e-9; }
};

// Static curve: gain change in dB (<= 0) for a detector level in dB.
inline double compressorGainDb(double levelDb, double thresholdDb, double ratio, double kneeDb) {
  if (ratio <= 1.0) return 0.0;
  const double slope = 1.0 / ratio - 1.0;
  const double over = levelDb - thresholdDb;
  if (kneeDb > 0) {
    if (2 * over <= -kneeDb) return 0.0;
    if (2 * std::fabs(over) < kneeDb) {
      const double t = over + kneeDb / 2;
      return slope * t * t / (2 * kneeDb);
    }
  }
  return over > 0 ? slope * over : 0.0;
}

// Stereo-linked compressor with an RMS detector. Feed-forward detects the
// input; feedback detects its own previous output.
class Compressor {
public:
  void prepare(const CompParams &p, double sampleRate, bool feedback = false, bool keep = false) {
    p_ = p;
    feedback_ = feedback;
    att_ = onePole(p.attackMs / 1000.0, sampleRate);
    rel_ = onePole(p.releaseMs / 1000.0, sampleRate);
    det_ = onePole(std::clamp(p.attackMs / 1000.0, 0.005, 0.05), sampleRate);
    makeup_ = dbToLin(p.makeupDb);
    if (keep) return;
    power_ = 0;
    gr_ = 0;
    lin_ = 1;
    last_ = 0;
  }
  // key = the larger channel magnitude; returns the linear gain to apply.
  inline double gain(double key) {
    const double x = feedback_ ? last_ : key;
    power_ = flushDenorm(x * x + det_ * (power_ - x * x));
    const double levelDb = 10.0 * std::log10(power_ + 1e-24);
    const double target = compressorGainDb(levelDb, p_.thresholdDb, p_.ratio, p_.kneeDb);
    const double coef = target < gr_ ? att_ : rel_;
    gr_ = flushDenorm(target + coef * (gr_ - target));
    lin_ = gr_ == 0 ? 1.0 : dbToLin(gr_);
    last_ = key * lin_;
    return lin_ * makeup_;
  }
  double reductionDb() const { return gr_; }

private:
  CompParams p_;
  bool feedback_ = false;
  double att_ = 0, rel_ = 0, det_ = 0, makeup_ = 1, power_ = 0, gr_ = 0, lin_ = 1, last_ = 0;
};

// Dynamic EQ cut around one frequency; used as a de-esser. When the band is
// below threshold the signal passes through bit-exact.
class DynamicCut {
public:
  void prepare(double sampleRate, double freq, double q, double thresholdDb, double ratio,
               bool keep = false) {
    active_ = ratio > 1.0001;
    for (auto &b : bp_) {
      b.c = Coeffs::design(Filter::BandPass, sampleRate, freq, 0, q);
      if (!keep) b.reset();
    }
    CompParams p;
    p.thresholdDb = thresholdDb; p.ratio = ratio; p.kneeDb = 4; p.attackMs = 1; p.releaseMs = 60;
    comp_.prepare(p, sampleRate, false, keep);
  }
  inline void tick(double &l, double &r) {
    if (!active_) return;
    const double bl = bp_[0].tick(l), br = bp_[1].tick(r);
    const double g = comp_.gain(std::max(std::fabs(bl), std::fabs(br)));
    l -= (1 - g) * bl;
    r -= (1 - g) * br;
  }

private:
  bool active_ = false;
  Biquad bp_[2];
  Compressor comp_;
};

// Raises or lowers attacks and tails by comparing fast and slow envelopes.
class TransientShaper {
public:
  void prepare(double sampleRate, double attackDb, double sustainDb, bool keep = false) {
    attack_ = attackDb;
    sustain_ = sustainDb;
    active_ = std::fabs(attackDb) > 1e-6 || std::fabs(sustainDb) > 1e-6;
    fa_ = onePole(0.0005, sampleRate);
    sa_ = onePole(0.025, sampleRate);
    r_ = onePole(0.080, sampleRate);
    sr_ = onePole(0.300, sampleRate);
    smooth_ = onePole(0.001, sampleRate);
    if (keep) return;
    fast_ = slow_ = shortT_ = longT_ = 0;
    g_ = 0;
  }
  inline double gain(double key) {
    if (!active_) return 1.0;
    fast_ = follow(fast_, key, fa_, r_);
    slow_ = follow(slow_, key, sa_, r_);
    shortT_ = follow(shortT_, key, fa_, r_);
    longT_ = follow(longT_, key, fa_, sr_);
    double db = 0;
    if (slow_ > 1e-5)
      db += attack_ * std::clamp(linToDb(fast_) - linToDb(slow_), 0.0, 12.0) / 12.0;
    if (shortT_ > 1e-5)
      db += sustain_ * std::clamp(linToDb(longT_) - linToDb(shortT_), 0.0, 12.0) / 12.0;
    g_ = db + smooth_ * (g_ - db);
    return dbToLin(g_);
  }

private:
  static double follow(double env, double x, double a, double r) {
    const double c = x > env ? a : r;
    return flushDenorm(x + c * (env - x));
  }
  double attack_ = 0, sustain_ = 0, fa_ = 0, sa_ = 0, r_ = 0, sr_ = 0, smooth_ = 0;
  double fast_ = 0, slow_ = 0, shortT_ = 0, longT_ = 0, g_ = 0;
  bool active_ = false;
};

// ---- windowed-sinc FIR helpers ----
inline double besselI0(double x) {
  double sum = 1, term = 1;
  for (int k = 1; k < 64; ++k) {
    term *= (x / (2.0 * k)) * (x / (2.0 * k));
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}
inline double sinc(double x) {
  return std::fabs(x) < 1e-12 ? 1.0 : std::sin(kPi * x) / (kPi * x);
}
inline double kaiser(double t, double beta) { // t in [-1, 1]
  if (t <= -1 || t >= 1) return 0;
  return besselI0(beta * std::sqrt(1 - t * t)) / besselI0(beta);
}

// 4x polyphase interpolation / decimation filter. Length is 4*(T-1)+1, so the
// delay is a whole number of base-rate samples and phase 0 is a pure delay.
struct Poly4 {
  int T = 0; // taps in phase 0
  std::array<std::vector<double>, 4> phase;
  std::vector<double> proto;
  void design(int taps, double beta, double windowExtension = 1) {
    T = taps;
    const int N = 4 * (T - 1) + 1;
    const double c = (N - 1) / 2.0;
    proto.assign(N, 0);
    for (int i = 0; i < N; ++i)
      proto[i] = sinc((i - c) / 4.0) * kaiser((i - c) / (c + windowExtension), beta);
    for (int p = 0; p < 4; ++p) {
      phase[p].assign(T, 0);
      double sum = 0;
      for (int k = 0; k < T; ++k) {
        const int i = p + 4 * k;
        phase[p][k] = i < N ? proto[i] : 0;
        sum += phase[p][k];
      }
      for (double &v : phase[p]) v /= sum;
    }
    double total = 0;
    for (double v : proto) total += v;
    for (double &v : proto) v /= total; // unity DC gain for decimation
  }
  int delay() const { return (T - 1) / 2; } // base-rate samples, one direction
};

// At a fixed stream rate, resetting histories overwrites existing storage.
// This keeps resets independent of vector::assign's allocation policy.
template<class T> inline void initializeHistory(std::vector<T> &dst, int n, T value) {
  if (dst.size() != size_t(n)) dst.assign(n, value);
  else for (T &v : dst) v = value;
}

// History buffer that keeps a contiguous window of the most recent samples.
class History {
public:
  void resize(int n) { n_ = n; initializeHistory(buf_, 2 * n, 0.0); pos_ = 0; }
  inline void push(double x) {
    pos_ = (pos_ == 0 ? n_ : pos_) - 1;
    buf_[pos_] = buf_[pos_ + n_] = x;
  }
  // at(0) is the newest sample.
  inline const double *data() const { return buf_.data() + pos_; }

private:
  std::vector<double> buf_;
  int n_ = 0, pos_ = 0;
};

class Upsampler4 {
public:
  void prepare(const Poly4 *f) { f_ = f; h_.resize(f->T); }
  inline void tick(double x, double out[4]) {
    h_.push(x);
    const double *d = h_.data();
    out[0] = d[f_->delay()]; // phase 0 is a pure delay
    for (int p = 1; p < 4; ++p) {
      const double *c = f_->phase[p].data();
      double s = 0;
#if defined(__clang__) && !defined(__wasm__)
#pragma clang loop vectorize(enable) interleave(enable)
#endif
      for (int k = 0; k < f_->T; ++k) s += c[k] * d[k];
      out[p] = s;
    }
  }

private:
  const Poly4 *f_ = nullptr;
  History h_;
};

class Downsampler4 {
public:
  void prepare(const Poly4 *f) { f_ = f; h_.resize(static_cast<int>(f->proto.size()) + 3); }
  inline double tick(const double in[4]) {
    for (int p = 0; p < 4; ++p) h_.push(in[p]);
    const double *d = h_.data() + 3; // output is aligned with in[0]
    const double *c = f_->proto.data();
    const size_t n = f_->proto.size();
    double s = 0;
#if defined(__clang__) && !defined(__wasm__)
#pragma clang loop vectorize(enable) interleave(enable)
#endif
    for (size_t i = 0; i < n; ++i) s += c[i] * d[i];
    return s;
  }

private:
  const Poly4 *f_ = nullptr;
  History h_;
};

// ---- colour stage: tape-style saturation, harmonic exciter, soft clipper ----
struct ColourParams {
  double drive = 0;   // 0 = off; larger = earlier saturation
  double bias = 0;    // asymmetry: adds even harmonics
  double mix = 1;     // saturation wet amount
  double exciter = 0; // 0..1 amount of generated upper harmonics
  double exciterHz = 4000;
  double clipDb = 0;  // soft-clip ceiling in dBFS, ahead of make-up gain; 0 = off
  bool active() const { return (drive > 1e-6 && mix > 1e-6) || exciter > 1e-6 || clipDb < -1e-6; }
};

// Small-signal gain is exactly 1.
inline double saturate(double x, double drive, double bias) {
  const double t = std::tanh(bias);
  return (std::tanh(drive * x + bias) - t) / (drive * (1 - t * t));
}
// Linear below the knee, then a tanh bend that approaches the ceiling.
inline double softClip(double x, double knee, double ceiling) {
  const double a = std::fabs(x);
  if (a <= knee) return x;
  const double room = ceiling - knee;
  const double y = knee + room * std::tanh((a - knee) / room);
  return x < 0 ? -y : y;
}

class ColourStage {
public:
  static constexpr int kTaps = 49; // 193-tap filter: 24 samples each way
  void prepare(const ColourParams &p, double sampleRate, const Poly4 *filter, bool keep = false) {
    const bool preserve = keep && active_ == p.active();
    p_ = p;
    active_ = p.active();
    ceiling_ = dbToLin(std::min(p.clipDb, 0.0));
    knee_ = ceiling_ * dbToLin(-3);
    if (preserve) return;
    latency_ = 2 * filter->delay();
    for (int c = 0; c < 2; ++c) {
      up_[c].prepare(filter);
      down_[c].prepare(filter);
      const Coeffs hp = Coeffs::design(Filter::HighPass, sampleRate * 4, p.exciterHz, 0, 0.707);
      exIn_[c] = Biquad(hp);
      exOut_[c] = Biquad(hp);
      dc_[c] = Biquad(Coeffs::design(Filter::HighPass, sampleRate, 5.0, 0, 0.707));
      initializeHistory(delay_[c], latency_, 0.);
    }
    pos_ = 0;
  }
  int latency() const { return latency_; }
  inline void tick(double &l, double &r) {
    if (!active_) { // constant latency whether or not anything is shaped
      const double ol = delay_[0][pos_], orr = delay_[1][pos_];
      delay_[0][pos_] = l;
      delay_[1][pos_] = r;
      pos_ = (pos_ + 1) % latency_;
      l = ol;
      r = orr;
      return;
    }
    l = channel(0, l);
    r = channel(1, r);
  }

private:
  inline double channel(int c, double x) {
    double os[4];
    up_[c].tick(x, os);
    for (double &v : os) {
      double y = v;
      if (p_.drive > 1e-6 && p_.mix > 1e-6) y += p_.mix * (saturate(v, p_.drive, p_.bias) - v);
      if (p_.exciter > 1e-6) {
        const double band = exIn_[c].tick(v);
        const double harm = std::tanh(4.0 * band) / 4.0 - band + band * std::fabs(band) * 2.0;
        y += p_.exciter * exOut_[c].tick(harm);
      }
      if (p_.clipDb < -1e-6) y = softClip(y, knee_, ceiling_);
      v = y;
    }
    double out = down_[c].tick(os);
    if (p_.bias != 0 && p_.drive > 1e-6) out = dc_[c].tick(out);
    return out;
  }

  ColourParams p_;
  bool active_ = false;
  int latency_ = 0, pos_ = 0;
  double knee_ = 1, ceiling_ = 1;
  Upsampler4 up_[2];
  Downsampler4 down_[2];
  Biquad exIn_[2], exOut_[2], dc_[2];
  std::vector<double> delay_[2];
};

// ---- true-peak estimate (4x interpolation) ----
class TruePeak {
public:
  // A 16-sample radius resolves substantially more near-Nyquist energy
  // than the original 6-sample radius, especially for broadband transients.
  static constexpr int kTaps = 33;
  static void design(Poly4 &filter) { filter.design(kTaps, 9.0, 0); }
  void prepare(const Poly4 *f) { up_.prepare(f); prev_ = 0; }
  // Returns the peak magnitude belonging to the sample `delay()` ago,
  // including the inter-sample points on both sides of it.
  inline double tick(double x) {
    double os[4];
    up_.tick(x, os);
    const double after = std::max({std::fabs(os[1]), std::fabs(os[2]), std::fabs(os[3])});
    const double result = std::max({std::fabs(os[0]), after, prev_});
    prev_ = after;
    return result;
  }

private:
  Upsampler4 up_;
  double prev_ = 0;
};

// Measure the finite float samples being delivered. A time-varying gain
// or the final cut can introduce new inter-sample peaks. Refine extrema
// between 4x grid points so a differently phased meter sees similar peaks.
class StereoPeak {
public:
  StereoPeak() {
    TruePeak::design(filter_);
    left_.up.prepare(&filter_);
    right_.up.prepare(&filter_);
  }
  StereoPeak(const StereoPeak &) = delete; // interpolators reference filter_
  StereoPeak &operator=(const StereoPeak &) = delete;

  inline void push(float l, float r) {
    if (seen_ < TruePeak::kTaps) {
      left_.head[seen_] = l;
      right_.head[seen_] = r;
      ++seen_;
    }
    left_.detect(l, peak_);
    right_.detect(r, peak_);
  }
  double finish() {
    left_.finish(filter_, peak_);
    right_.finish(filter_, peak_);
    return peak_;
  }

private:
  struct Channel {
    Upsampler4 up;
    double previous[4]{};
    float head[TruePeak::kTaps]{};

    inline void detect(float sample, double &peak) {
      double v[8] = {previous[0], previous[1], previous[2], previous[3]};
      up.tick(sample, v + 4);
      for (int i = 2; i < 6; ++i) {
        const double magnitude = std::fabs(v[i]);
        peak = std::max(peak, magnitude);
        // Only local maxima close to the running maximum need refinement.
        if (magnitude < 0.85 * peak || magnitude < std::fabs(v[i - 1]) ||
            magnitude <= std::fabs(v[i + 1])) continue;
        const double *q = v + i;
        const double a = 0.5 * (q[-1] + q[1]) - q[0], b = 0.5 * (q[1] - q[-1]);
        if (a == 0) continue;
        // Quartic through the five surrounding 4x samples. Start at the
        // three-point parabolic vertex, then refine the stationary point.
        const double c4 = (q[-2] - 4*q[-1] + 6*q[0] - 4*q[1] + q[2]) / 24;
        const double c3 = (q[2] - 2*q[1] + 2*q[-1] - q[-2]) / 12;
        const double c2 = a - c4, c1 = b - c3;
        double t = std::clamp(-b / (2 * a), -0.5, 0.5);
        const double slope = c1 + t * (2*c2 + t * (3*c3 + t * 4*c4));
        const double curve = 2*c2 + t * (6*c3 + t * 12*c4);
        if (curve != 0) t = std::clamp(t - slope / curve, -0.5, 0.5);
        const double value = q[0] + t * (c1 + t * (c2 + t * (c3 + t * c4)));
        peak = std::max(peak, std::fabs(value));
      }
      for (int i = 0; i < 4; ++i) previous[i] = v[i + 4];
    }

    void finish(const Poly4 &filter, double &peak) {
      for (int i = 0; i < TruePeak::kTaps; ++i) detect(0, peak);
      // A file may follow silence, or a rate converter may initialize
      // its filter by reflecting x[-k] = x[k]. Test the latter as well
      // over the only interval affected, after priming the history.
      up.prepare(&filter);
      double ignored = 0;
      for (int i = filter.delay() + 1; i > 0; --i) detect(head[i], ignored);
      for (int i = 0; i < TruePeak::kTaps; ++i)
        detect(head[i], i < filter.delay() ? ignored : peak);
    }
  };
  Poly4 filter_;
  Channel left_, right_;
  int seen_ = 0;
  double peak_ = 0;
};

// ---- look-ahead true-peak limiter ----
// Gain is the box-filtered, release-smoothed sliding minimum of the required
// gain, so it is always at or below what each peak needs when that peak
// reaches the output.
class Limiter {
public:
  void prepare(double sampleRate, double ceilingDb, double releaseSeconds, const Poly4 *tpFilter,
               bool keep = false) {
    ceiling_ = dbToLin(ceilingDb);
    L_ = std::max(8, static_cast<int>(std::lround(0.002 * sampleRate)));
    tpDelay_ = tpFilter->delay();
    // Release coefficient: the envelope closes 99% of the gap (two decades)
    // every `releaseSeconds`.
    release_ = std::pow(10.0, -2.0 / (sampleRate * std::max(releaseSeconds, 0.001)));
    if (keep) return;
    for (int c = 0; c < 2; ++c) {
      tp_[c].prepare(tpFilter);
      initializeHistory(audio_[c], latency(), 0.);
    }
    initializeHistory(qv_, L_ + 1, 1.);
    initializeHistory(qi_, L_ + 1, int64_t(0));
    initializeHistory(box_, L_, 1.);
    boxSum_ = L_;
    head_ = tail_ = 0;
    count_ = 0;
    apos_ = bpos_ = 0;
    env_ = 1;
    minGain_ = 1;
  }
  int latency() const { return L_ - 1 + tpDelay_; }
  inline void tick(double &l, double &r) {
    const double peak = std::max(tp_[0].tick(l), tp_[1].tick(r));
    const double need = peak > ceiling_ ? ceiling_ / peak : 1.0;

    // sliding minimum of `need` over the last L_ samples (monotonic queue)
    const int cap = L_ + 1;
    while (head_ != tail_ && qv_[(tail_ + cap - 1) % cap] >= need) tail_ = (tail_ + cap - 1) % cap;
    qv_[tail_] = need;
    qi_[tail_] = count_;
    tail_ = (tail_ + 1) % cap;
    while (qi_[head_] <= count_ - L_) head_ = (head_ + 1) % cap;
    const double held = qv_[head_];
    ++count_;

    env_ = held < env_ ? held : held + (env_ - held) * release_;

    boxSum_ += env_ - box_[bpos_];
    box_[bpos_] = env_;
    if (++bpos_ == L_) {
      bpos_ = 0;
      boxSum_ = 0; // recompute once per window so rounding cannot drift
      for (double v : box_) boxSum_ += v;
    }
    const double g = std::min(1.0, boxSum_ / L_);
    minGain_ = std::min(minGain_, g);

    const int n = latency();
    double outL = audio_[0][apos_], outR = audio_[1][apos_];
    audio_[0][apos_] = l;
    audio_[1][apos_] = r;
    if (++apos_ == n) apos_ = 0;
    // The last clamp only catches floating-point rounding.
    l = std::clamp(outL * g, -ceiling_, ceiling_);
    r = std::clamp(outR * g, -ceiling_, ceiling_);
  }
  // Deepest gain since the last call, in dB (<= 0).
  double takeReductionDb() {
    const double v = linToDb(minGain_);
    minGain_ = 1;
    return v;
  }

private:
  double ceiling_ = 1, release_ = 0, env_ = 1, boxSum_ = 0, minGain_ = 1;
  int L_ = 8, tpDelay_ = 0, head_ = 0, tail_ = 0, apos_ = 0, bpos_ = 0;
  int64_t count_ = 0;
  std::vector<double> qv_, box_, audio_[2];
  std::vector<int64_t> qi_;
  TruePeak tp_[2];
};

// ---- TPDF dither for integer export ----
struct Dither {
  uint64_t state = 0x9E3779B97F4A7C15ull; // fixed seed: exports are repeatable
  double uniform() {
    state ^= state << 13;
    state ^= state >> 7;
    state ^= state << 17;
    return static_cast<double>(state >> 11) * (1.0 / 9007199254740992.0);
  }
  double tpdf() {
    const double first = uniform(); // fix the draw order across compilers
    return first - uniform(); // +/- 1 LSB
  }
};

} // namespace ebl
