// Ordered stereo inserts. Live and offline paths use the same stateful
// effect kernels with separate timing, mixing and delivery policies.
#pragma once

#include "../include/effbandlab.h"
#include "audio.hpp"
#include "dsp.hpp"

#include <limits>

namespace ebl::fx {

enum Op {
  Gain = 1, EQ3, Graphic, FilterBand, Compression, Gate, DeEss, Reverb, Delay,
  Width, Saturation, Chorus, Pitch, Tremolo, LoFi, Phaser
};

inline bool validRow(const double *r) {
  for (int i = 0; i < EBL_FX_STRIDE; ++i) if (!std::isfinite(r[i])) return false;
  auto in = [r](int i, double lo, double hi) { return r[i] >= lo && r[i] <= hi; };
  auto integer = [&](int i, int lo, int hi) { return in(i, lo, hi) && r[i] == std::floor(r[i]); };
  auto hz = [&](int i) { return in(i, 0, 96000); };
  auto eq = [&](int i) { return in(i, -36, 36); };
  auto trim = [&](int i) { return in(i, -60, 36); };
  auto threshold = [&](int i) { return in(i, -120, 24); };
  auto end = [r](int last) {
    for (int i = last + 1; i <= 9; ++i) if (r[i] != 0) return false;
    return true;
  };
  if (!integer(0, Gain, Phaser) || !in(10, 0, 2) || !in(11, 0, 2)) return false;
  switch (int(r[0])) {
    case Gain: return in(1, -96, 36) && end(1);
    case EQ3: return eq(1) && eq(2) && eq(3) && hz(4) && hz(5) && hz(6) &&
                     in(7, 0, 30) && trim(8) && end(8);
    case Graphic: return eq(1) && eq(2) && eq(3) && eq(4) && eq(5) && eq(6) && eq(7) &&
                         trim(8) && in(9, 0, 30);
    case FilterBand: return integer(1, 1, 7) && in(2, 5, 96000) && eq(3) &&
                            in(4, 0, 30) && trim(5) && end(5);
    case Compression: return threshold(1) && in(2, 1, 100) && in(3, 0, 10) &&
                             in(4, 0, 10) && in(5, 0, 48) && trim(6) && end(6);
    case Gate: return threshold(1) && in(2, 0, 10) && in(3, 0, 10) &&
                      in(4, 0, 120) && in(5, 0, 2) && end(5);
    case DeEss: return in(1, 5, 96000) && threshold(2) && (r[3] == 0 || in(3, 1, 100)) &&
                       in(4, 0, 30) && end(4);
    case Reverb: return in(1, .05, 30) && in(2, 0, 500) && hz(3) && in(4, 0, 2) &&
                        hz(5) && (r[6] == 0 || in(6, .5, 2)) && end(6);
    case Delay: return in(1, .1, 4000) && (r[2] == 0 || in(2, .1, 4000)) &&
                       in(3, -.98, .98) && in(4, 0, 1) && hz(5) && hz(6) &&
                       in(7, 0, 2) && trim(8) && end(8);
    case Width: return in(1, 0, 4) && in(2, 0, 4) && hz(3) && end(3);
    case Saturation: return in(1, -24, 48) && trim(2) && hz(3) && in(4, -.5, .5) && end(4);
    case Chorus: return in(1, 0, 20) && in(2, 0, 40) && in(3, 0, 100) &&
                        in(4, -.95, .95) && in(5, -360, 360) && end(5);
    case Pitch: return in(1, -12, 12) && end(1);
    case Tremolo: return in(1, 0, 20) && in(2, 0, 1) && in(3, 0, 360) &&
                         integer(4, 0, 1) && end(4);
    case LoFi: return integer(1, 1, 24) && in(2, 1, 256) && end(2);
    case Phaser: return in(1, 0, 20) && in(2, 0, 1) && in(3, -.95, .95) && end(3);
  }
  return false;
}

inline bool valid(const double *stages, int count) {
  if (count < 0 || count > EBL_FX_MAX_STAGES || (count && !stages)) return false;
  for (int i = 0; i < count; ++i)
    if (!validRow(stages + i * EBL_FX_STRIDE)) return false;
  return true;
}

inline double use(double n, double fallback) { return n != 0 ? n : fallback; }

inline void width(double &l, double &r, double scale) {
  const double difference = (l - r) * .5 * (scale - 1);
  l += difference;
  r -= difference;
}

// head points to the next write, so distance 1 reads the last sample.
// Capacity includes the older neighbour required by linear interpolation.
class Ring {
public:
  void prepare(double maximum) {
    data_.assign(static_cast<size_t>(std::ceil(maximum)) + 2, 0.);
    reset();
  }
  void reset() { head_ = valid_ = 0; }
  bool fits(double distance) const { return distance + 2 <= data_.size(); }
  double read(double distance) const {
    const int whole = static_cast<int>(distance);
    if (whole > valid_) return 0;
    const double fraction = distance - whole;
    int i = head_ - whole;
    if (i < 0) i += int(data_.size());
    if (fraction == 0) return data_[i];
    const int j = i ? i - 1 : int(data_.size()) - 1;
    const double older = whole == valid_ ? 0 : data_[j];
    return data_[i] + fraction * (older - data_[i]);
  }
  void write(double x) {
    data_[head_] = flushDenorm(x);
    if (++head_ == int(data_.size())) head_ = 0;
    if (valid_ < int(data_.size())) ++valid_;
  }
private:
  std::vector<double> data_;
  int head_ = 0, valid_ = 0;
};

struct LFO {
  double step = 0, phase = 0;
  double next() {
    const double now = phase;
    phase += step;
    if (phase >= 2 * kPi) phase -= 2 * kPi;
    return now;
  }
};

// A diffuse stereo feedback delay network. Orthogonal feedback conserves
// energy. Each line loses 60 dB per RT60 at DC and damps higher frequencies.
class Room {
public:
  void prepare(double sr, const double *p, bool live) {
    for (int i = 0; i < 8; ++i)
      lines_[i].data.prepare(length(i, sr, live ? 2 : use(p[6], 1)));
    const double capacity = live ? std::lround(sr * .5) : std::lround(sr * p[2] * .001);
    for (auto &tap : predelay_) tap.prepare(capacity);
  }
  void configure(double sr, const double *p, int fade) {
    for (int i = 0; i < 8; ++i) {
      auto &line = lines_[i];
      if (!fade) { line.history = 0; line.data.reset(); }
      const int size = length(i, sr, use(p[6], 1));
      line.size.set(size, fade);
      line.loss = std::pow(10., -3.0 * size / (sr * p[1]));
      line.feed = std::sqrt(1 - line.loss * line.loss) * .5;
    }
    pre_.set(std::lround(sr * p[2] * .001), fade);
    damp_ = p[3] ? std::exp(-2 * kPi * std::min(p[3] / sr, .49)) : 0;
    spread_.set(p[4], fade);
    for (int c = 0; c < 2; ++c) {
      if (!fade) { predelay_[c].reset(); hp_[c].reset(); }
      hp_[c].c = p[5] ? Coeffs::design(Filter::HighPass, sr, p[5], 0, .7071067811865476) : Coeffs{};
    }
  }
  void tick(double &l, double &r) {
    const double distance = pre_.next();
    auto input = [&](int c, double x) {
      x = hp_[c].tick(x);
      // Keep a rolling input history even with zero predelay.
      const double y = distance >= 1 ? predelay_[c].read(distance)
                       : (!distance ? x : x + distance * (predelay_[c].read(1) - x));
      predelay_[c].write(x);
      return y;
    };
    const double left = input(0, l), right = input(1, r);
    double v[8];
    l = r = 0;
    for (int i = 0; i < 8; ++i) {
      auto &line = lines_[i];
      const double x = line.data.read(line.size.next());
      l += (i & 2) ? -x : x;
      r += (i & 4) ? -x : x;
      line.history = flushDenorm(x + damp_ * (line.history - x));
      v[i] = line.history * line.loss;
    }
    constexpr double norm = .3535533905932737622;
    l *= norm;
    r *= norm;
    width(l, r, spread_.next());
    for (int h = 1; h < 8; h *= 2)
      for (int i = 0; i < 8; i += 2 * h)
        for (int j = i; j < i + h; ++j) {
          const double a = v[j], b = v[j + h];
          v[j] = a + b;
          v[j + h] = a - b;
        }
    for (int i = 0; i < 8; ++i) {
      auto &line = lines_[i];
      const double feed = (i & 1) ? left - right : left + right;
      line.data.write(v[i] * norm + feed * line.feed);
    }
  }
private:
  static int length(int i, double sr, double scale) {
    constexpr double seconds[8]{.01513, .01997, .02461, .03011, .03589, .04183, .04753, .05369};
    return int(std::lround(seconds[i] * sr * scale));
  }
  struct Line {
    Ring data;
    LiveRamp size;
    double loss = 0, history = 0, feed = 0;
  } lines_[8];
  Ring predelay_[2];
  Biquad hp_[2];
  LiveRamp pre_, spread_;
  double damp_ = 0;
};

inline int pitchLatency(double rate) {
  return int(std::lround(rate * .040) + std::lround(rate * .008)) + 3;
}

// Stereo-linked waveform-similarity overlap-add. Keep a constant delay even
// at neutral pitch in a live rack so crossing zero cannot shift the playhead.
class PitchShift {
public:
  void prepare(double rate) {
    sr = rate;
    hop = int(std::lround(sr * .040));
    search = int(std::lround(sr * .008));
    latency = pitchLatency(sr);
    for (auto &h : history) h.prepare(2 * latency + 2);
  }
  void configure(double semitones, int fade) {
    const double ratio = std::pow(2., semitones / 12);
    targetSlope = ratio - 1.;
    Coeffs coeffs[2];
    int n = 0;
    if (ratio > 1) {
      for (double q : {.541196100146197, 1.306562964876377})
        coeffs[n++] = Coeffs::design(Filter::LowPass, sr, .46 * sr / ratio, 0, q);
    }
    lowpass.set(coeffs, n, fade);
    if (!fade) {
      position = -latency;
      oldSlope = slope = targetSlope;
      old = next = 0;
      for (auto &h : history) h.reset();
    }
  }
  void tick(double &l, double &r) {
    lowpass.tick(l, r);
    history[0].write(l);
    history[1].write(r);
    const int64_t i = position++;
    if (i < 0) return;
    const int j = int(i % hop);
    if (!j) {
      // A dial change must not jump either active read head. Give the
      // incoming grain the latest slope, then overlap it with the previous
      // one. At a fixed setting both slopes equal the offline pitch ratio.
      oldSlope = slope;
      slope = targetSlope;
      old = next;
      next = slope ? align() : 0;
    }
    if (!slope && !oldSlope) {
      l = history[0].read(latency + 1);
      r = history[1].read(latency + 1);
      old = next = 0;
      return;
    }
    const double a = latency + 1. - j * oldSlope - old;
    const double b = latency + 1. - (j - hop) * slope - next;
    const double t = .5 - .5 * std::cos(kPi * j / hop);
    l = (1 - t) * history[0].read(a) + t * history[0].read(b);
    r = (1 - t) * history[1].read(a) + t * history[1].read(b);
  }
private:
  int align() const {
    // Compare 64 points from the first half of the upcoming crossfade.
    // A coarse search plus refinement bounds CPU even at 384 kHz.
    constexpr int points = 64;
    double sample[2][points], distance[points], energy = 0;
    for (int k = 0; k < points; ++k) {
      const double from = latency + 1. - (k + .5) * (oldSlope + 1.) * (.5 * hop / points);
      distance[k] = latency + 1. - (k + .5) * (slope + 1.) * (.5 * hop / points) + slope * hop;
      for (int c = 0; c < 2; ++c) {
        const double a = history[c].read(from - old);
        sample[c][k] = a;
        energy += a * a;
      }
    }
    if (energy < 1e-15) return 0;
    double best = -2.;
    int offset = 0;
    auto test = [&](int candidate) {
      double dot = 0, norm = 0;
      for (int k = 0; k < points; ++k)
        for (int c = 0; c < 2; ++c) {
          const double b = history[c].read(distance[k] - candidate);
          dot += b * sample[c][k];
          norm += b * b;
        }
      // Prefer small displacements among otherwise equivalent periods.
      const double score = 2 * dot / (energy + norm) - .01 * double(candidate * candidate) / (search * search);
      if (score > best) { best = score; offset = candidate; }
    };
    const int stride = std::max(1, int(sr / 12000));
    for (int j = -search; j <= search; j += stride) test(j);
    const int center = offset;
    for (int j = std::max(-search, center - stride); j <= std::min(search, center + stride); ++j) test(j);
    return offset;
  }
  int hop = 0, search = 0, latency = 0, old = 0, next = 0;
  double sr = 0, oldSlope = 0, slope = 0, targetSlope = 0;
  int64_t position = 0;
  Ring history[2];
  LiveFilters<2> lowpass;
};

template<class Push> inline double designEq(const double *p, double sr, Push push) {
  auto add = [&](Filter type, double hz, double db, double q) {
    push(Coeffs::design(type, sr, hz, db, q));
  };
  constexpr double butter = .7071067811865476;
  double trim = dbToLin(p[8]);
  if (int(p[0]) == EQ3) {
    add(Filter::LowShelf, use(p[5], 120), p[1], butter);
    add(Filter::Peak, use(p[4], 1000), p[2], use(p[7], .8));
    add(Filter::HighShelf, use(p[6], 6000), p[3], butter);
  } else if (int(p[0]) == Graphic) {
    // Do not stack several unrepresentable treble bands at Nyquist on a
    // narrow-band file. Their physical center frequencies are fixed.
    for (int i = 0; i < 7; ++i) {
      const int hz = 100 << i;
      if (hz < .5 * sr) add(Filter::Peak, hz, p[i + 1], use(p[9], 1.4142135623730951));
    }
  } else {
    const int kind = int(p[1]);
    const double q = use(p[4], butter);
    trim = dbToLin(p[5]);
    if (kind == 7) {
      // The complement of a unity-peak band-pass is a notch.
      Coeffs c = Coeffs::design(Filter::BandPass, sr, p[2], 0, q);
      c.b0 = 1 - c.b0;
      c.b1 = c.a1 - c.b1;
      c.b2 = c.a2 - c.b2;
      push(c);
    } else {
      constexpr Filter types[]{Filter::Off, Filter::Peak, Filter::LowShelf, Filter::HighShelf,
                               Filter::HighPass, Filter::LowPass, Filter::BandPass};
      add(types[kind], p[2], p[3], q);
    }
  }
  return trim;
}

inline int delayFrames(double sr, int op) {
  if (op == Saturation) return ColourStage::kTaps - 1;
  return op == Pitch ? pitchLatency(sr) : 0;
}
inline double delayTap(const double *p, int c, double sr) {
  return std::max(1., (c ? use(p[2], p[1]) : p[1]) * sr * .001);
}

class Unit {
public:
  void prepare(double sr, const double *row, bool live, bool fullDelay = true) {
    sr_ = sr;
    op_ = int(row[0]);
    switch (op_) {
      case Reverb: room_.prepare(sr, row, live); break;
      case Delay:
        for (int c = 0; c < 2; ++c)
          taps_[c].prepare(live && fullDelay ? sr * 4 : delayTap(row, c, sr));
        break;
      case Chorus: {
        const double maxDepth = sr * .001 * (live ? 40 : row[2]);
        const double maxCenter = sr * .001 * (live ? 100 : row[3]);
        for (auto &tap : taps_) tap.prepare(std::max(maxDepth + 1, maxCenter) + maxDepth);
        break;
      }
      case Saturation: oversampling_.design(ColourStage::kTaps, 6.8); break;
      case Pitch: pitch_.prepare(sr); break;
    }
    configure(row, 0);
  }
  bool compatible(const double *p) const {
    return int(p[0]) == op_ && (op_ != Delay ||
        (taps_[0].fits(delayTap(p, 0, sr_)) && taps_[1].fits(delayTap(p, 1, sr_))));
  }
  void configure(const double *row, int fade) {
    if (fade) {
      bool changed = false;
      for (int i = 1; i < EBL_FX_STRIDE; ++i) if (params_[i] != row[i]) changed = true;
      if (!changed) return;
    }
    for (int i = 0; i < EBL_FX_STRIDE; ++i) params_[i] = row[i];
    const auto *p = params_;
    const double sr = sr_;
    if (!fade) {
      oscillator_.phase = 0;
      for (auto &tap : taps_) tap.reset();
    }
    wet_.set(p[10], fade);
    dry_.set(p[11], fade);
    Coeffs coeffs[7];
    int count = 0;
    auto add = [&](const Coeffs &c) { if (!c.isIdentity()) coeffs[count++] = c; };
    constexpr double butter = .7071067811865476;
    switch (op_) {
      case Gain: trim_.set(dbToLin(p[1]), fade); break;
      case EQ3: case Graphic: case FilterBand:
        trim_.set(designEq(p, sr, add), fade);
        break;
      case Compression:
        compressor_.prepare({p[1], p[2], p[5], 1000 * p[3], 1000 * p[4], 0}, sr, false, fade > 0);
        trim_.set(dbToLin(p[6]), fade);
        break;
      case Gate:
        threshold_ = dbToLin(p[1]);
        closed_ = dbToLin(-use(p[4], 60));
        attack_ = onePole(p[2], sr);
        release_ = onePole(p[3], sr);
        hold_ = int(std::lround(sr * use(p[5], .02)));
        if (!fade) { remaining_ = 0; gate_ = closed_; }
        break;
      case DeEss: de_.prepare(sr, p[1], use(p[4], 1.4), p[2], use(p[3], 6), fade > 0); break;
      case Reverb: room_.configure(sr, p, fade); break;
      case Delay:
        for (int c = 0; c < 2; ++c) a_[c].set(delayTap(p, c, sr), fade);
        if (p[5]) add(Coeffs::design(Filter::HighPass, sr, p[5], 0, butter));
        if (p[6]) add(Coeffs::design(Filter::LowPass, sr, p[6], 0, butter));
        feedback_.set(p[3], fade);
        spread_.set(p[7], fade);
        trim_.set(dbToLin(p[8]), fade);
        break;
      case Width: {
        a_[0].set(p[1], fade);
        a_[1].set(p[2], fade);
        const double t = std::tan(kPi * std::clamp(p[3] / sr, 5. / sr, .49));
        low_.c.b0 = low_.c.b1 = t / (1 + t);
        low_.c.a1 = (t - 1) / (1 + t);
        if (!fade) low_.reset();
        break;
      }
      case Saturation: {
        ColourParams params;
        params.drive = dbToLin(p[1]);
        params.bias = p[4];
        colour_.prepare(params, sr, &oversampling_, fade > 0);
        trim_.set(dbToLin(p[2]), fade);
        if (p[3]) add(Coeffs::design(Filter::LowPass, sr, p[3], 0, butter));
        break;
      }
      case Chorus: {
        const double depth = p[2] * sr * .001;
        a_[0].set(depth, fade);
        a_[1].set(std::max(depth + 1, p[3] * sr * .001), fade);
        feedback_.set(p[4], fade);
        angle_.set(p[5] * kPi / 180, fade);
        oscillator_.step = 2 * kPi * p[1] / sr;
        break;
      }
      case Pitch: pitch_.configure(p[1], fade); break;
      case Tremolo: case Phaser:
        a_[0].set(p[2], fade);
        oscillator_.step = 2 * kPi * p[1] / sr;
        angle_.set(p[3] * kPi / 180, fade);
        feedback_.set(p[3], fade);
        if (!fade) {
          for (auto &channel : lattice_) for (double &history : channel) history = 0;
          previous_[0] = previous_[1] = 0;
        }
        break;
      case LoFi:
        scale_ = std::pow(2., p[1] - 1);
        if (!fade) remainder_ = heldL_ = heldR_ = 0;
        break;
    }
    filters_.set(coeffs, count, fade);
  }
  void reset() { configure(params_, 0); }
  double wet() { return wet_.next(); }
  double dry() { return dry_.next(); }
  void tick(double &l, double &r) {
    const auto *p = params_;
    switch (op_) {
      case Gain: case EQ3: case Graphic: case FilterBand: case Saturation: {
        if (op_ == Saturation) colour_.tick(l, r);
        filters_.tick(l, r);
        const double gain = trim_.next();
        l *= gain;
        r *= gain;
        break;
      }
      case Compression: {
        const double g = compressor_.gain(std::max(std::fabs(l), std::fabs(r))) * trim_.next();
        l *= g;
        r *= g;
        break;
      }
      case Gate: {
        if (std::max(std::fabs(l), std::fabs(r)) >= threshold_) remaining_ = hold_ + 1;
        const double target = remaining_ ? 1. : closed_;
        gate_ = target + (remaining_ ? attack_ : release_) * (gate_ - target);
        if (remaining_) --remaining_;
        l *= gate_;
        r *= gate_;
        break;
      }
      case DeEss: de_.tick(l, r); break;
      case Reverb: room_.tick(l, r); break;
      case Delay: {
        double a = taps_[0].read(a_[0].next()), b = taps_[1].read(a_[1].next());
        filters_.tick(a, b);
        const double feedback = feedback_.next(), cross = p[4], trim = trim_.next();
        // Ping-pong is fed from the left, including with a mono source.
        // Spread and output trim stay outside the bounded feedback loop.
        taps_[0].write(l + .5 * cross * (r - l) + feedback * ((1 - cross) * a + cross * b));
        taps_[1].write((1 - cross) * r + feedback * ((1 - cross) * b + cross * a));
        width(a, b, spread_.next());
        l = a * trim;
        r = b * trim;
        break;
      }
      case Width: {
        const double lo = a_[0].next(), hi = a_[1].next();
        if (!p[3] || lo == hi) width(l, r, lo);
        else {
          const double side = .5 * (l - r);
          const double delta = (hi - 1) * side + (lo - hi) * low_.tick(side);
          l += delta;
          r -= delta;
        }
        break;
      }
      case Chorus: {
        const double phase = oscillator_.next();
        const double depth = a_[0].next(), center = a_[1].next(), feedback = feedback_.next();
        const double a = taps_[0].read(std::max(1., center + depth * std::sin(phase)));
        const double b = taps_[1].read(std::max(1., center + depth * std::sin(phase + angle_.next())));
        taps_[0].write(l + feedback * a);
        taps_[1].write(r + feedback * b);
        l = a;
        r = b;
        break;
      }
      case Pitch: pitch_.tick(l, r); break;
      case Tremolo: {
        const double phase = oscillator_.next(), depth = a_[0].next(), offset = angle_.next();
        if (p[4]) {
          const double x = std::clamp(depth * std::sin(phase + offset), -1., 1.);
          l *= std::sqrt(1 - x);
          r *= std::sqrt(1 + x);
        } else {
          l *= 1 - .5 * depth * (1 + std::sin(phase));
          r *= 1 - .5 * depth * (1 + std::sin(phase + offset));
        }
        break;
      }
      case LoFi: {
        auto quantize = [&](double x) {
          return (x >= 0 ? std::floor(x * scale_ + .5) : std::ceil(x * scale_ - .5)) / scale_;
        };
        if (remainder_ <= 0) {
          heldL_ = quantize(l);
          heldR_ = quantize(r);
          remainder_ += p[2];
        }
        --remainder_;
        l = heldL_;
        r = heldR_;
        break;
      }
      case Phaser: {
        // Six normalized first-order all-pass sections in a stable lattice.
        const double f = 300 * std::pow(2., 1.5 + 1.5 * a_[0].next() * std::sin(oscillator_.next()));
        const double t = std::tan(kPi * f / sr_);
        const double a = (t - 1) / (t + 1), b = std::sqrt(1 - a * a);
        const double strength = feedback_.next();
        auto run = [&](double v, int c) {
          v += previous_[c] * strength;
          for (auto &z : lattice_[c]) {
            const double y = a * v + b * z;
            z = flushDenorm(b * v - a * z);
            v = y;
          }
          return previous_[c] = v;
        };
        l = run(l, 0);
        r = run(r, 1);
        break;
      }
    }
  }
private:
  int op_ = 0;
  double sr_ = 0, params_[EBL_FX_STRIDE]{};
  LiveRamp trim_, wet_, dry_, a_[2], feedback_, angle_, spread_;
  LiveFilters<7> filters_;
  Biquad low_;
  Compressor compressor_;
  DynamicCut de_;
  double threshold_ = 0, closed_ = 0, attack_ = 0, release_ = 0, gate_ = 0;
  int hold_ = 0, remaining_ = 0;
  Room room_;
  Ring taps_[2];
  Poly4 oversampling_;
  ColourStage colour_;
  LFO oscillator_;
  PitchShift pitch_;
  double scale_ = 0, remainder_ = 0, heldL_ = 0, heldR_ = 0;
  double lattice_[2][6]{}, previous_[2]{};
};

class Stage {
public:
  Stage(Audio &audio, const double *row, const Progress &progress, bool last)
      : audio_(audio), r_(row), progress_(progress), sr_(audio.sampleRate), last_(last) {}
  bool process() {
    if (r_[10] == 0 || (int(r_[0]) == Pitch && !r_[1]))
      return run([](double &, double &) {});
    Unit unit;
    unit.prepare(sr_, r_, false);
    return run([&](double &l, double &r) { unit.tick(l, r); }, delayFrames(sr_, int(r_[0])));
  }

private:
  // Render one complete stage at a time. For a latency-compensated insert,
  // the original dry sample still exists at the output index until we mix.
  template<class Tick> bool run(Tick tick, int latency = 0) {
    const int64_t n = audio_.frames(), total = n + latency;
    const double wet = r_[10], dry = r_[11];
    double peak = 0;
    for (int64_t i = 0; i < total; ++i) {
      if (!(i & 4095) && progress_ && !progress_(.96 * double(i) / total)) return false;
      double l = i < n ? audio_.l[i] : 0, r = i < n ? audio_.r[i] : 0;
      tick(l, r);
      const int64_t j = i - latency;
      if (j < 0) continue;
      l = dry * audio_.l[j] + wet * l;
      r = dry * audio_.r[j] + wet * r;
      if (!std::isfinite(l) || !std::isfinite(r)) return false;
      peak = std::max(peak, std::max(std::fabs(l), std::fabs(r)));
      audio_.l[j] = static_cast<float>(l);
      audio_.r[j] = static_cast<float>(r);
    }
    // Preserve floating-point headroom between stages. A pathological stack
    // of boosts may need an earlier uniform reduction to avoid float overflow.
    // At delivery use one common gain, never hard clip the stereo waveform.
    const double limit = last_ ? 1. : 1e8;
    if (peak > limit) {
      const double scale = limit / peak * (1 - 2 * std::numeric_limits<float>::epsilon());
      for (int64_t j = 0; j < n; ++j) {
        if (!(j & 4095) && progress_ && !progress_(.96 + .04 * double(j) / n)) return false;
        audio_.l[j] = static_cast<float>(audio_.l[j] * scale);
        audio_.r[j] = static_cast<float>(audio_.r[j] * scale);
      }
    }
    return !progress_ || progress_(1);
  }

  Audio &audio_;
  const double *r_;
  const Progress &progress_;
  const double sr_;
  const bool last_;
};

inline bool apply(Audio &audio, const double *stages, int count, const Progress &progress = {},
                  bool normalize = true) {
  if (!valid(stages, count) || audio.frames() <= 0 || audio.l.size() != audio.r.size() ||
      !(audio.sampleRate >= 8000 && audio.sampleRate <= 384000)) return false;
  // A synchronous host progress callback may update the WASM parameter
  // scratch area for a later edit. Render a snapshot of this validated rack.
  double rows[EBL_FX_STRIDE * EBL_FX_MAX_STAGES];
  for (int i = 0; i < count * EBL_FX_STRIDE; ++i) rows[i] = stages[i];
  if (progress && !progress(0)) return false;
  for (int i = 0; i < count; ++i) {
    auto section = progress.range(double(i) / count, double(i + 1) / count);
    Stage stage(audio, rows + i * EBL_FX_STRIDE, section, normalize && i == count - 1);
    if (!stage.process()) return false;
  }
  return count || !progress || progress(1);
}

} // namespace ebl::fx
