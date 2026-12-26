// The mastering chain: input gain, EQ, de-esser, multiband and bus
// compression, transient shaping, width, colour, make-up, limiter.
#pragma once

#include "../include/effbandlab.h"
#include "audio.hpp"
#include "profiles.hpp"
#include "progress.hpp"

namespace ebl {

// Reference-matching EQ layout (design frequencies shared with match.cpp).
EqBand matchBand(int i, double gainDb);

// Clamps every field into range and replaces non-finite values.
ebl_settings checked(const ebl_settings &s);
double resolveInputGainDb(const ebl_settings &s, double peak);

// The tonal (EQ-only) filters that settings select.
std::vector<Coeffs> toneFilters(const ebl_settings &s, const ProfileParams &p, double sampleRate);

class Engine {
public:
  // `override` replaces the profile parameters (used by the tuning tool).
  Engine(double sampleRate, const ebl_settings &s, double inputGainDb,
         const ProfileParams *override = nullptr);
  Engine(const Engine &) = delete;
  Engine &operator=(const Engine &) = delete;

  int latency() const { return colour_.latency() + limiter_.latency(); }
  void process(float *l, float *r, int n); // in place; output lags by latency()
  double takeLimiterReductionDb() { return limiter_.takeReductionDb(); }

private:
  ProfileParams p_;
  Poly4 colourFilter_, tpFilter_;
  FilterBank eq_;
  DynamicCut deess_;
  bool multiband_ = false;
  Crossover3 crossover_;
  Compressor mb_[3], glue_;
  bool glueOn_ = false;
  TransientShaper shaper_;
  Biquad sideHighPass_;
  bool monoBass_ = false;
  double inputGain_ = 1, width_ = 1, makeup_ = 1;
  ColourStage colour_;
  Limiter limiter_;
};

// Offline render compensates the engine's fixed latency, preserves length
// and trims remaining true-peak overshoot with a 0.01 dB safety margin.
// `progress` may return false to cancel, in which case the result is empty.
Audio render(const Audio &in, const ebl_settings &s, const Progress &progress = {},
             const ProfileParams *override = nullptr);

} // namespace ebl
