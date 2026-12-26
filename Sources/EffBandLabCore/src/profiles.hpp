// The eight mastering profiles and intensity interpolation.
// Every value here is EffBandLab's own. Levels are calibrated around an input
// gain of -4.5 dB (see validation/README.md).
#pragma once

#include "dsp.hpp"

#include <array>
#include <vector>

namespace ebl {

struct EqBand {
  Filter type = Filter::Off;
  double freq = 1000, gainDb = 0, q = 0.707;
};

constexpr int kEqBands = 7;

struct ProfileParams {
  std::array<EqBand, kEqBands> eq{};
  double xoverLow = 160, xoverHigh = 2800;
  std::array<CompParams, 3> mb{}; // low, mid, high
  CompParams glue{};
  bool glueFeedback = false;
  double deessHz = 6500, deessThresholdDb = -30, deessRatio = 1;
  double transientAttackDb = 0, transientSustainDb = 0;
  double width = 1, monoBelowHz = 0;
  double makeupDb = 10;
  ColourParams colour{};
  double releaseSeconds = 0.12;
};

struct Profile {
  const char *name;
  const char *blurb;
  bool hasReference; // tuned against a measured reference export
  ProfileParams light, base, heavy;
};

const std::vector<Profile> &profiles();

// 0 = light, 50 = base, 100 = heavy. Values between anchors are normalised
// into their parameter's domain, interpolated, then converted back:
// linearly for decibel and amount values, logarithmically for frequencies,
// times and ratios.
ProfileParams interpolate(const ProfileParams &a, const ProfileParams &b, double t);
ProfileParams paramsForIntensity(const Profile &p, double intensity);

} // namespace ebl
