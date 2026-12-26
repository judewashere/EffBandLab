// Offline, ordered stereo inserts, shared by the immutable C API and WASM.
// This is independent of mastering profiles. Each stage owns its history
// only for the duration of one pass over the planar float input.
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
    head_ = 0;
  }
  double read(double distance) const {
    const int whole = static_cast<int>(distance);
    const double fraction = distance - whole;
    int i = head_ - whole;
    if (i < 0) i += int(data_.size());
    const int j = i ? i - 1 : int(data_.size()) - 1;
    return data_[i] + fraction * (data_[j] - data_[i]);
  }
  void write(double x) {
    data_[head_] = flushDenorm(x);
    if (++head_ == int(data_.size())) head_ = 0;
  }
private:
  std::vector<double> data_;
  int head_ = 0;
};

struct LFO {
  double step, phase = 0;
  LFO(double hz, double rate) : step(2 * kPi * hz / rate) {}
  double next() {
    const double now = phase;
    phase += step;
    if (phase >= 2 * kPi) phase -= 2 * kPi;
    return now;
  }
};

// A diffuse stereo feedback delay network. An orthogonal Hadamard transform
// keeps the feedback energy bounded. Each return loses 60 dB per RT60 at DC,
// and a one-pole low-pass damps high frequencies on subsequent reflections.
class Room {
public:
  void prepare(double sr, const double *r) {
    constexpr double seconds[8]{.01513, .01997, .02461, .03011, .03589, .04183, .04753, .05369};
    const double scale = use(r[6], 1);
    for (int i = 0; i < 8; ++i) {
      auto &line = lines_[i];
      line.data.assign(size_t(std::lround(seconds[i] * sr * scale)), 0.);
      line.loss = std::pow(10., -3.0 * line.data.size() / (sr * r[1]));
      line.feed = std::sqrt(1 - line.loss * line.loss) * .5;
    }
    // Validated at up to 384 kHz and 500 ms, at most 192,000 frames.
    pre_ = static_cast<int>(std::lround(sr * r[2] * .001));
    damp_ = r[3] ? std::exp(-2 * kPi * std::min(r[3] / sr, .49)) : 0;
    spread_ = r[4];
    for (int c = 0; c < 2; ++c) {
      if (pre_) predelay_[c].prepare(pre_);
      if (r[5]) hp_[c].c = Coeffs::design(Filter::HighPass, sr, r[5], 0, .7071067811865476);
    }
  }
  void tick(double &l, double &r) {
    double left = hp_[0].tick(l), right = hp_[1].tick(r);
    if (pre_) {
      const double oldL = predelay_[0].read(pre_), oldR = predelay_[1].read(pre_);
      predelay_[0].write(left);
      predelay_[1].write(right);
      left = oldL;
      right = oldR;
    }
    double v[8];
    l = r = 0;
    for (int i = 0; i < 8; ++i) {
      auto &line = lines_[i];
      const double x = line.data[line.head];
      l += (i & 2) ? -x : x;
      r += (i & 4) ? -x : x;
      line.history = flushDenorm(x + damp_ * (line.history - x));
      v[i] = line.history * line.loss;
    }
    // Output and feedback vectors are both normalized by sqrt(8).
    constexpr double norm = .3535533905932737622;
    l *= norm;
    r *= norm;
    width(l, r, spread_);
    for (int h = 1; h < 8; h *= 2)
      for (int i = 0; i < 8; i += 2 * h)
        for (int j = i; j < i + h; ++j) {
          const double a = v[j], b = v[j + h];
          v[j] = a + b;
          v[j + h] = a - b;
        }
    for (int i = 0; i < 8; ++i) {
      auto &line = lines_[i];
      const double input = (i & 1) ? left - right : left + right;
      line.data[line.head] = flushDenorm(v[i] * norm + input * line.feed);
      if (++line.head == line.data.size()) line.head = 0;
    }
  }
private:
  struct Line {
    std::vector<double> data;
    size_t head = 0;
    double loss = 0, history = 0, feed = 0;
  } lines_[8];
  Ring predelay_[2];
  Biquad hp_[2];
  int pre_ = 0;
  double damp_ = 0, spread_ = 1;
};

class Stage {
public:
  Stage(Audio &audio, const double *row, const Progress &progress, bool last)
      : audio_(audio), r_(row), progress_(progress), sr_(audio.sampleRate), last_(last) {}
  bool process();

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

  bool equalize();
  bool delay();
  bool chorus();
  bool pitch();
  bool modulate();
  Audio &audio_;
  const double *r_;
  const Progress &progress_;
  const double sr_;
  const bool last_;
};

inline bool Stage::equalize() {
  const double *p = r_;
  FilterBank bank;
  auto add = [&](Filter type, double hz, double db, double q) {
    bank.add(Coeffs::design(type, sr_, hz, db, q));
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
      if (hz < .5 * sr_) add(Filter::Peak, hz, p[i + 1], use(p[9], 1.4142135623730951));
    }
  } else {
    const int kind = int(p[1]);
    const double q = use(p[4], butter);
    trim = dbToLin(p[5]);
    if (kind == 7) {
      // The complement of a unity-peak band-pass is a notch.
      Coeffs c = Coeffs::design(Filter::BandPass, sr_, p[2], 0, q);
      c.b0 = 1 - c.b0;
      c.b1 = c.a1 - c.b1;
      c.b2 = c.a2 - c.b2;
      bank.add(c);
    } else {
      constexpr Filter types[]{Filter::Off, Filter::Peak, Filter::LowShelf, Filter::HighShelf,
                               Filter::HighPass, Filter::LowPass, Filter::BandPass};
      add(types[kind], p[2], p[3], q);
    }
  }
  return run([&](double &l, double &r) { bank.tick(l, r); l *= trim; r *= trim; });
}

inline bool Stage::delay() {
  const double *p = r_;
  const double frames[] = {std::max(1., p[1] * sr_ * .001), std::max(1., use(p[2], p[1]) * sr_ * .001)};
  Ring taps[2];
  FilterBank filters;
  for (int c = 0; c < 2; ++c) taps[c].prepare(frames[c]);
  if (p[5]) filters.add(Coeffs::design(Filter::HighPass, sr_, p[5], 0, .7071067811865476));
  if (p[6]) filters.add(Coeffs::design(Filter::LowPass, sr_, p[6], 0, .7071067811865476));
  const double feedback = p[3], cross = p[4], trim = dbToLin(p[8]);
  return run([&](double &l, double &r) {
    double a = taps[0].read(frames[0]), b = taps[1].read(frames[1]);
    filters.tick(a, b);
    // Feed a ping-pong echo from the left, including for a mono source.
    // Spread and output trim do not enter the bounded feedback loop.
    taps[0].write(l + .5 * cross * (r - l) + feedback * ((1 - cross) * a + cross * b));
    taps[1].write((1 - cross) * r + feedback * ((1 - cross) * b + cross * a));
    width(a, b, p[7]);
    l = a * trim;
    r = b * trim;
  });
}

inline bool Stage::chorus() {
  const double *p = r_;
  const double depth = p[2] * sr_ * .001, center = std::max(depth + 1, p[3] * sr_ * .001);
  Ring taps[2];
  for (auto &tap : taps) tap.prepare(center + depth);
  LFO oscillator(p[1], sr_);
  const double offset = p[5] * kPi / 180;
  return run([&](double &l, double &r) {
    const double phase = oscillator.next();
    const double a = taps[0].read(center + depth * std::sin(phase));
    const double b = taps[1].read(center + depth * std::sin(phase + offset));
    taps[0].write(l + p[4] * a);
    taps[1].write(r + p[4] * b);
    l = a;
    r = b;
  });
}

// Waveform-similarity overlap-add at a constant output duration. A short
// look-ahead ring permits in-place processing. Both channels share a search
// result so stereo timing survives the overlap. This is a granular shifter,
// not a formant-preserving vocal correction or a note detector.
inline bool Stage::pitch() {
  if (r_[1] == 0) return run([](double &, double &) {});
  const double ratio = std::pow(2., r_[1] / 12), slope = ratio - 1.;
  const int hop = int(std::lround(sr_ * .040)), search = int(std::lround(sr_ * .008));
  const int latency = hop + search + 3;
  Ring history[2];
  for (auto &h : history) h.prepare(2 * latency + 2);
  FilterBank lowpass;
  if (ratio > 1) {
    for (double q : {.541196100146197, 1.306562964876377})
      lowpass.add(Coeffs::design(Filter::LowPass, sr_, .46 * sr_ / ratio, 0, q));
  }
  int old = 0, next = 0;
  auto align = [&] {
    // Compare 64 points from the first half of the upcoming crossfade.
    // A coarse search plus refinement bounds CPU even at 384 kHz.
    constexpr int points = 64;
    double sample[2][points], distance[points], energy = 0;
    for (int k = 0; k < points; ++k) {
      const double from = latency + 1. - (k + .5) * ratio * (.5 * hop / points);
      distance[k] = from + slope * hop;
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
    const int stride = std::max(1, int(sr_ / 12000));
    for (int j = -search; j <= search; j += stride) test(j);
    const int center = offset;
    for (int j = std::max(-search, center - stride); j <= std::min(search, center + stride); ++j) test(j);
    return offset;
  };
  int64_t position = -latency;
  return run([&](double &l, double &r) {
    lowpass.tick(l, r);
    history[0].write(l);
    history[1].write(r);
    const int64_t i = position++;
    if (i < 0) return;
    const int j = int(i % hop);
    if (!j) { old = next; next = align(); }
    const double a = latency + 1. - j * slope - old;
    const double b = latency + 1. - (j - hop) * slope - next;
    const double t = .5 - .5 * std::cos(kPi * j / hop);
    l = (1 - t) * history[0].read(a) + t * history[0].read(b);
    r = (1 - t) * history[1].read(a) + t * history[1].read(b);
  }, latency);
}

inline bool Stage::modulate() {
  const double *p = r_;
  LFO oscillator(p[1], sr_);
  if (int(p[0]) == Tremolo) {
    const double offset = p[3] * kPi / 180, depth = p[2];
    return run([&](double &l, double &r) {
      const double phase = oscillator.next();
      if (p[4]) {
        // Equal-power pan around a unity center position.
        const double x = depth * std::sin(phase + offset);
        l *= std::sqrt(1 - x);
        r *= std::sqrt(1 + x);
      } else {
        l *= 1 - .5 * depth * (1 + std::sin(phase));
        r *= 1 - .5 * depth * (1 + std::sin(phase + offset));
      }
    });
  }
  // Six energy-preserving first-order all-pass sections per channel. The
  // normalized lattice is stable even during a sweep with feedback enabled.
  double history[2][6]{}, previous[2]{};
  return run([&](double &l, double &r) {
    const double f = 300 * std::pow(2., 1.5 + 1.5 * p[2] * std::sin(oscillator.next()));
    const double t = std::tan(kPi * f / sr_);
    const double a = (t - 1) / (t + 1), b = std::sqrt(1 - a * a);
    auto tick = [&](double v, int c) {
      v += previous[c] * p[3];
      for (auto &z : history[c]) {
        const double y = a * v + b * z;
        z = flushDenorm(b * v - a * z);
        v = y;
      }
      return previous[c] = v;
    };
    l = tick(l, 0);
    r = tick(r, 1);
  });
}

inline bool Stage::process() {
  const double *p = r_;
  if (p[10] == 0) return run([](double &, double &) {});
  switch (int(p[0])) {
    case Gain: {
      const double gain = dbToLin(p[1]);
      return run([&](double &l, double &r) { l *= gain; r *= gain; });
    }
    case EQ3: case Graphic: case FilterBand: return equalize();
    case Compression: {
      Compressor c;
      c.prepare({p[1], p[2], p[5], 1000 * p[3], 1000 * p[4], p[6]}, sr_);
      return run([&](double &l, double &r) {
        const double g = c.gain(std::max(std::fabs(l), std::fabs(r)));
        l *= g;
        r *= g;
      });
    }
    case Gate: {
      const double threshold = dbToLin(p[1]), closed = dbToLin(-use(p[4], 60));
      const double attack = onePole(p[2], sr_), release = onePole(p[3], sr_);
      const int hold = int(std::lround(sr_ * use(p[5], .02)));
      int remaining = 0;
      double gain = closed;
      return run([&](double &l, double &r) {
        if (std::max(std::fabs(l), std::fabs(r)) >= threshold) remaining = hold + 1;
        const double target = remaining ? 1. : closed;
        gain = target + (remaining ? attack : release) * (gain - target);
        if (remaining) --remaining;
        l *= gain;
        r *= gain;
      });
    }
    case DeEss: {
      DynamicCut de;
      de.prepare(sr_, p[1], use(p[4], 1.4), p[2], use(p[3], 6));
      return run([&](double &l, double &r) { de.tick(l, r); });
    }
    case Reverb: {
      Room room;
      room.prepare(sr_, p);
      return run([&](double &l, double &r) { room.tick(l, r); });
    }
    case Delay: return delay();
    case Width: {
      if (!p[3] || p[1] == p[2])
        return run([&](double &l, double &r) { width(l, r, p[1]); });
      // Complementary first-order branches sum exactly to the original
      // side signal. Their quadrature at crossover avoids a resonant boost.
      const double t = std::tan(kPi * std::clamp(p[3] / sr_, 5. / sr_, .49));
      Biquad low;
      low.c.b0 = low.c.b1 = t / (1 + t);
      low.c.a1 = (t - 1) / (1 + t);
      return run([&](double &l, double &r) {
        const double side = .5 * (l - r);
        const double delta = (p[2] - 1) * side + (p[1] - p[2]) * low.tick(side);
        l += delta;
        r -= delta;
      });
    }
    case Saturation: {
      ColourStage stage;
      Poly4 oversampling;
      oversampling.design(ColourStage::kTaps, 6.8);
      ColourParams params;
      params.drive = dbToLin(p[1]);
      params.bias = p[4];
      stage.prepare(params, sr_, &oversampling);
      const double trim = dbToLin(p[2]);
      FilterBank tone;
      if (p[3]) tone.add(Coeffs::design(Filter::LowPass, sr_, p[3], 0, .7071067811865476));
      return run([&](double &l, double &r) {
        stage.tick(l, r);
        tone.tick(l, r);
        l *= trim;
        r *= trim;
      }, stage.latency());
    }
    case Chorus: return chorus();
    case Pitch: return pitch();
    case Tremolo: case Phaser: return modulate();
    case LoFi: {
      const double scale = std::pow(2., p[1] - 1);
      double remainder = 0, heldL = 0, heldR = 0;
      auto quantize = [&](double x) {
        return (x >= 0 ? std::floor(x * scale + .5) : std::ceil(x * scale - .5)) / scale;
      };
      return run([&](double &l, double &r) {
        if (remainder <= 0) {
          heldL = quantize(l);
          heldR = quantize(r);
          remainder += p[2];
        }
        --remainder;
        l = heldL;
        r = heldR;
      });
    }
  }
  return false;
}

inline bool apply(Audio &audio, const double *stages, int count, const Progress &progress = {}) {
  if (!valid(stages, count) || audio.frames() <= 0 || audio.l.size() != audio.r.size() ||
      !(audio.sampleRate >= 8000 && audio.sampleRate <= 384000)) return false;
  // A synchronous host progress callback may update the WASM parameter
  // scratch area for a later edit. Render a snapshot of this validated rack.
  double rows[EBL_FX_STRIDE * EBL_FX_MAX_STAGES];
  for (int i = 0; i < count * EBL_FX_STRIDE; ++i) rows[i] = stages[i];
  if (progress && !progress(0)) return false;
  for (int i = 0; i < count; ++i) {
    auto section = progress.range(double(i) / count, double(i + 1) / count);
    Stage stage(audio, rows + i * EBL_FX_STRIDE, section, i == count - 1);
    if (!stage.process()) return false;
  }
  return count || !progress || progress(1);
}

} // namespace ebl::fx
