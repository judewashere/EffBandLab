// Deterministic test signals shared by the tests and the validation tool.
#pragma once

#include "audio.hpp"
#include "dsp.hpp"

namespace ebl::signals {

inline Audio blank(double sr, double seconds) {
  Audio a;
  a.sampleRate = sr;
  a.resize(static_cast<int64_t>(std::llround(sr * seconds)));
  return a;
}

inline Audio sine(double sr, double seconds, double freq, double peakDb, double phase = 0) {
  Audio a = blank(sr, seconds);
  const double amp = dbToLin(peakDb);
  for (int64_t i = 0; i < a.frames(); ++i)
    a.l[i] = a.r[i] = static_cast<float>(amp * std::sin(2 * kPi * freq * i / sr + phase));
  return a;
}

// Exponential (constant time per octave) sine sweep.
inline Audio logSweep(double sr, double seconds, double f0, double f1, double peakDb) {
  Audio a = blank(sr, seconds);
  const double amp = dbToLin(peakDb), k = std::log(f1 / f0);
  for (int64_t i = 0; i < a.frames(); ++i) {
    const double t = i / sr;
    const double phase = 2 * kPi * f0 * seconds / k * (std::exp(t / seconds * k) - 1);
    a.l[i] = a.r[i] = static_cast<float>(amp * std::sin(phase));
  }
  return a;
}

inline Audio impulse(double sr, double seconds, double peakDb, double atSeconds = 0.1) {
  Audio a = blank(sr, seconds);
  const int64_t i = static_cast<int64_t>(atSeconds * sr);
  if (i < a.frames()) a.l[i] = a.r[i] = static_cast<float>(dbToLin(peakDb));
  return a;
}

struct Noise {
  uint64_t s = 0x2545F4914F6CDD1Dull;
  double next() { // uniform in [-1, 1)
    s ^= s << 13;
    s ^= s >> 7;
    s ^= s << 17;
    return static_cast<double>(s >> 11) * (2.0 / 9007199254740992.0) - 1.0;
  }
};

inline Audio whiteNoise(double sr, double seconds, double peakDb, bool stereo = false) {
  Audio a = blank(sr, seconds);
  const double amp = dbToLin(peakDb);
  Noise n;
  for (int64_t i = 0; i < a.frames(); ++i) {
    a.l[i] = static_cast<float>(amp * n.next());
    a.r[i] = stereo ? static_cast<float>(amp * n.next()) : a.l[i];
  }
  return a;
}

// Paul Kellet's filtered-noise approximation of 1/f.
inline Audio pinkNoise(double sr, double seconds, double peakDb, bool stereo = false) {
  Audio a = blank(sr, seconds);
  Noise n;
  double st[2][7] = {};
  auto pink = [&](int c) {
    const double w = n.next();
    double *b = st[c];
    b[0] = 0.99886 * b[0] + w * 0.0555179;
    b[1] = 0.99332 * b[1] + w * 0.0750759;
    b[2] = 0.96900 * b[2] + w * 0.1538520;
    b[3] = 0.86650 * b[3] + w * 0.3104856;
    b[4] = 0.55000 * b[4] + w * 0.5329522;
    b[5] = -0.7616 * b[5] - w * 0.0168980;
    const double out = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362;
    b[6] = w * 0.115926;
    return out * 0.11;
  };
  for (int64_t i = 0; i < a.frames(); ++i) {
    a.l[i] = static_cast<float>(pink(0));
    a.r[i] = stereo ? static_cast<float>(pink(1)) : a.l[i];
  }
  const double gain = dbToLin(peakDb) / std::max(samplePeak(a), 1e-9);
  for (auto *ch : {&a.l, &a.r})
    for (float &v : *ch) v = static_cast<float>(v * gain);
  return a;
}

// One second at each level, loudest last.
inline Audio steps(double sr, const std::vector<double> &levelsDb, double freq = 1000) {
  Audio a = blank(sr, double(levelsDb.size()));
  for (int64_t i = 0; i < a.frames(); ++i) {
    const size_t k = std::min(levelsDb.size() - 1, static_cast<size_t>(i / sr));
    a.l[i] = a.r[i] = static_cast<float>(dbToLin(levelsDb[k]) * std::sin(2 * kPi * freq * i / sr));
  }
  return a;
}

// A drum-and-bass-like loop: kick, snare, hats, bass line and a wide pad,
// at 100 BPM. Peak is -6 dBFS.
inline Audio music(double sr, double seconds) {
  Audio a = blank(sr, seconds);
  Noise n;
  const double beat = 0.6;
  double hp = 0, prev = 0;
  const double notes[4] = {55.0, 55.0, 65.41, 49.0};
  for (int64_t i = 0; i < a.frames(); ++i) {
    const double t = i / sr;
    const double inBeat = std::fmod(t, beat), inHalf = std::fmod(t, beat / 2);
    const int beatNo = static_cast<int>(t / beat);
    const double white = n.next();
    hp = 0.8 * (hp + white - prev);
    prev = white;
    const double kick = beatNo % 2 == 0
                            ? std::sin(2 * kPi * (50 * inBeat + 4 * (1 - std::exp(-inBeat * 30)))) *
                                  std::exp(-inBeat * 9)
                            : 0;
    const double snare = beatNo % 2 == 1 ? (0.7 * white + 0.3 * std::sin(2 * kPi * 190 * inBeat)) *
                                               std::exp(-inBeat * 18)
                                         : 0;
    const double hat = hp * std::exp(-inHalf * 60);
    const double note = notes[(beatNo / 4) % 4];
    const double bass = std::sin(2 * kPi * note * t) * 0.8 + std::sin(2 * kPi * note * 2 * t) * 0.2;
    const double padL = std::sin(2 * kPi * 440.0 * t) + std::sin(2 * kPi * 659.3 * t);
    const double padR = std::sin(2 * kPi * 441.7 * t) + std::sin(2 * kPi * 657.1 * t);
    const double mid = 0.9 * kick + 0.5 * snare + 0.18 * hat + 0.35 * bass;
    a.l[i] = static_cast<float>(mid + 0.06 * padL);
    a.r[i] = static_cast<float>(mid + 0.06 * padR);
  }
  const double gain = dbToLin(-6) / std::max(samplePeak(a), 1e-9);
  for (auto *ch : {&a.l, &a.r})
    for (float &v : *ch) v = static_cast<float>(v * gain);
  return a;
}

} // namespace ebl::signals
