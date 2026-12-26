#include "profiles.hpp"

#include <algorithm>

namespace ebl {

namespace {

using F = Filter;

CompParams comp(double threshold, double ratio, double attackMs, double releaseMs, double knee = 8) {
  CompParams c;
  c.thresholdDb = threshold;
  c.ratio = ratio;
  c.attackMs = attackMs;
  c.releaseMs = releaseMs;
  c.kneeDb = knee;
  return c;
}

// Light and heavy variants: scale how far each stage moves from neutral.
ProfileParams scaled(const ProfileParams &base, double k, double makeupDelta) {
  ProfileParams p = base;
  for (EqBand &b : p.eq) {
    if (b.type == F::Peak || b.type == F::LowShelf || b.type == F::HighShelf)
      b.gainDb *= k;
    else if (b.type == F::HighPass && b.q > 0.707)
      b.q = 0.707 + (b.q - 0.707) * k;
  }
  auto ratio = [k](double r) { return 1 + (r - 1) * k; };
  for (CompParams &c : p.mb) c.ratio = ratio(c.ratio);
  p.glue.ratio = ratio(p.glue.ratio);
  p.deessRatio = ratio(p.deessRatio);
  p.transientAttackDb *= k;
  p.transientSustainDb *= k;
  p.width = 1 + (p.width - 1) * k;
  p.colour.drive *= k;
  p.colour.exciter *= k;
  p.colour.clipDb *= k;
  p.makeupDb += makeupDelta;
  return p;
}

Profile make(const char *name, const char *blurb, bool hasReference, const ProfileParams &base) {
  return {name, blurb, hasReference, scaled(base, 0.5, -2.0), base, scaled(base, 1.4, 2.0)};
}

std::vector<Profile> build() {
  std::vector<Profile> list;

  { // Universal
    ProfileParams p;
    p.eq = {{{F::LowShelf, 213.2, 0.84, 0.60},
             {F::Peak, 409.2, -1.06, 3.44},
             {F::Peak, 1696.8, 1.22, 2.31},
             {F::HighShelf, 4119.2, 1.35, 0.61},
             {F::Peak, 2214.6, -0.68, 4.82}}};
    p.glue = comp(-30.0, 1.511, 30, 250);
    p.makeupDb = 9.70;
    list.push_back(make("Universal", "An even lift across the whole range", true, p));
  }
  { // Fire
    ProfileParams p;
    p.eq = {{{F::HighPass, 28.9, 0, 3.38},
             {F::LowShelf, 99.4, 11.39, 0.41},
             {F::Peak, 249.5, -3.79, 1.42},
             {F::Peak, 3193.8, 0.73, 2.92},
             {F::HighShelf, 3830.0, 3.78, 0.91},
             {F::LowPass, 20000.0, 0, 0.76},
             {F::LowPass, 14634.2, 0, 0.67}}};
    p.glue = comp(-42.2, 1.242, 25, 200);
    p.makeupDb = 9.40;
    list.push_back(make("Fire", "Heavy low end and a bright top", true, p));
  }
  { // Clarity
    ProfileParams p;
    p.eq = {{{F::LowShelf, 112.1, 3.60, 0.58},
             {F::Peak, 369.0, -2.60, 1.18},
             {F::Peak, 1110.8, -0.18, 2.76},
             {F::HighShelf, 3423.1, 3.98, 0.67},
             {F::Peak, 6970.4, 0.77, 1.24},
             {F::Peak, 120.3, -1.45, 3.04},
             {F::Peak, 317.0, 1.84, 1.20}}};
    p.glue = comp(-30.0, 1.128, 30, 250);
    p.makeupDb = 5.40;
    list.push_back(make("Clarity", "Thins the low mids to open up the highs", true, p));
  }
  { // Tape
    ProfileParams p;
    p.eq = {{{F::LowShelf, 91.5, -1.13, 0.66},
             {F::Peak, 361.1, 0.85, 0.67},
             {F::Peak, 3047.0, -3.60, 0.95},
             {F::HighShelf, 4655.7, 3.77, 0.83},
             {F::Peak, 584.5, 0.28, 1.22}}};
    p.glue = comp(-29.0, 1.111, 30, 300);
    p.glueFeedback = true;
    // the reference renders show no even harmonics, so no bias
    p.colour.drive = 0.7;
    p.makeupDb = 9.20;
    list.push_back(make("Tape", "Warm low mids, relaxed upper mids, airy top", true, p));
  }
  { // Natural
    ProfileParams p;
    p.eq = {{{F::LowShelf, 100, 0.8, 0.7},
             {F::Peak, 300, -0.6, 0.9},
             {F::Peak, 3500, 0.5, 0.8},
             {F::HighShelf, 10000, 1.2, 0.7}}};
    p.glue = comp(-18, 1.4, 30, 250);
    p.deessRatio = 1.5;
    p.deessThresholdDb = -28;
    p.makeupDb = 9.0;
    list.push_back(make("Natural", "Gentle glue with little change in tone", false, p));
  }
  { // Spatial
    ProfileParams p;
    p.eq = {{{F::LowShelf, 100, 0.8, 0.7},
             {F::Peak, 500, -0.8, 0.8},
             {F::HighShelf, 8000, 2.0, 0.7}}};
    p.glue = comp(-18, 1.4, 30, 250);
    p.width = 1.35;
    p.monoBelowHz = 120;
    p.colour.exciter = 0.05;
    p.colour.exciterHz = 6000;
    p.makeupDb = 9.0;
    list.push_back(make("Spatial", "Wider sides with the bass kept centred", false, p));
  }
  { // Cinematic
    ProfileParams p;
    p.eq = {{{F::HighPass, 24, 0, 0.707},
             {F::LowShelf, 80, 2.8, 0.7},
             {F::Peak, 320, -1.2, 0.8},
             {F::Peak, 2500, -0.6, 0.9},
             {F::HighShelf, 9000, 2.2, 0.7}}};
    p.mb = {{comp(-20, 1.6, 35, 220), comp(-22, 1.3, 25, 220), comp(-26, 1.3, 10, 150)}};
    p.width = 1.2;
    p.monoBelowHz = 90;
    p.colour.drive = 0.7;
    p.colour.mix = 0.5;
    p.makeupDb = 8.5;
    p.releaseSeconds = 0.25;
    list.push_back(make("Cinematic", "Deep lows, soft mids and room to breathe", false, p));
  }
  { // Punch
    ProfileParams p;
    p.eq = {{{F::Peak, 65, 2.2, 1.0},
             {F::Peak, 350, -1.5, 1.0},
             {F::Peak, 3200, 1.2, 0.9},
             {F::HighShelf, 10000, 0.8, 0.7}}};
    p.mb = {{comp(-18, 2.0, 40, 90), comp(-22, 1.6, 30, 100), comp(-26, 1.4, 8, 80)}};
    p.transientAttackDb = 3.0;
    p.colour.clipDb = -5.0;
    p.makeupDb = 10.0;
    p.releaseSeconds = 0.08;
    list.push_back(make("Punch", "Sharper hits and a tighter bottom end", false, p));
  }
  return list;
}

// Normalise into [mn, mx], interpolate, convert back.
double lin(double a, double b, double t, double mn, double mx) {
  const double x = normLin(a, mn, mx), y = normLin(b, mn, mx);
  return denormLin(x + (y - x) * t, mn, mx);
}
double geo(double a, double b, double t, double mn, double mx) {
  const double x = normLog(a, mn, mx), y = normLog(b, mn, mx);
  return denormLog(x + (y - x) * t, mn, mx);
}

void mix(CompParams &out, const CompParams &a, const CompParams &b, double t) {
  out.thresholdDb = lin(a.thresholdDb, b.thresholdDb, t, -80, 0);
  out.ratio = geo(a.ratio, b.ratio, t, 1, 40);
  out.kneeDb = lin(a.kneeDb, b.kneeDb, t, 0, 40);
  out.attackMs = geo(a.attackMs, b.attackMs, t, 0.05, 500);
  out.releaseMs = geo(a.releaseMs, b.releaseMs, t, 1, 5000);
  out.makeupDb = lin(a.makeupDb, b.makeupDb, t, -24, 24);
}

} // namespace

const std::vector<Profile> &profiles() {
  static const std::vector<Profile> list = build();
  return list;
}

ProfileParams interpolate(const ProfileParams &a, const ProfileParams &b, double t) {
  t = clamp01(t);
  if (t <= 0) return a;
  if (t >= 1) return b;
  ProfileParams p = a; // filter types and flags come from the profile itself
  for (int i = 0; i < kEqBands; ++i) {
    if (p.eq[i].type == F::Off) continue;
    p.eq[i].freq = geo(a.eq[i].freq, b.eq[i].freq, t, 10, 24000);
    p.eq[i].gainDb = lin(a.eq[i].gainDb, b.eq[i].gainDb, t, -36, 36);
    p.eq[i].q = geo(a.eq[i].q, b.eq[i].q, t, 0.05, 30);
  }
  p.xoverLow = geo(a.xoverLow, b.xoverLow, t, 20, 1000);
  p.xoverHigh = geo(a.xoverHigh, b.xoverHigh, t, 500, 16000);
  for (int i = 0; i < 3; ++i) mix(p.mb[i], a.mb[i], b.mb[i], t);
  mix(p.glue, a.glue, b.glue, t);
  p.deessThresholdDb = lin(a.deessThresholdDb, b.deessThresholdDb, t, -80, 0);
  p.deessRatio = geo(a.deessRatio, b.deessRatio, t, 1, 40);
  p.transientAttackDb = lin(a.transientAttackDb, b.transientAttackDb, t, -24, 24);
  p.transientSustainDb = lin(a.transientSustainDb, b.transientSustainDb, t, -24, 24);
  p.width = lin(a.width, b.width, t, 0, 3);
  p.monoBelowHz = lin(a.monoBelowHz, b.monoBelowHz, t, 0, 500);
  p.makeupDb = lin(a.makeupDb, b.makeupDb, t, -24, 36);
  p.colour.drive = lin(a.colour.drive, b.colour.drive, t, 0, 8);
  p.colour.bias = lin(a.colour.bias, b.colour.bias, t, -1, 1);
  p.colour.mix = lin(a.colour.mix, b.colour.mix, t, 0, 1);
  p.colour.exciter = lin(a.colour.exciter, b.colour.exciter, t, 0, 1);
  p.colour.clipDb = lin(a.colour.clipDb, b.colour.clipDb, t, -24, 0);
  p.releaseSeconds = geo(a.releaseSeconds, b.releaseSeconds, t, 0.005, 3);
  return p;
}

ProfileParams paramsForIntensity(const Profile &p, double intensity) {
  const double x = std::clamp(std::isfinite(intensity) ? intensity : 50.0, 0.0, 100.0);
  return x <= 50 ? interpolate(p.light, p.base, x / 50) : interpolate(p.base, p.heavy, (x - 50) / 50);
}

} // namespace ebl
