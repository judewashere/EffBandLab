#include "match.hpp"

#include "analysis.hpp"
#include "engine.hpp"

namespace ebl {

namespace {

constexpr int B = EBL_SPECTRUM_BANDS, K = EBL_MATCH_BANDS;

// Solve a small symmetric positive-definite system by Gaussian elimination.
std::array<double, K> solve(std::array<std::array<double, K>, K> a, std::array<double, K> y) {
  for (int c = 0; c < K; ++c)
    for (int r = c + 1; r < K; ++r) {
      const double f = a[r][c] / a[c][c];
      for (int k = c; k < K; ++k) a[r][k] -= f * a[c][k];
      y[r] -= f * y[c];
    }
  std::array<double, K> x{};
  for (int r = K - 1; r >= 0; --r) {
    double s = y[r];
    for (int k = r + 1; k < K; ++k) s -= a[r][k] * x[k];
    x[r] = s / a[r][r];
  }
  return x;
}

double sideRatio(const SpectrumPair &p) {
  double mid = 0, side = 0;
  for (int b = 0; b < B; ++b) {
    const double f = bandCentres()[b];
    if (f < 180 || f > 12500) continue;
    mid += p.mid[b];
    side += p.side[b];
  }
  return mid > 0 ? std::min(side / mid, 1e12) : (side > 0 ? 1e12 : 0);
}

} // namespace

bool matchReference(const Audio &source, const Audio &reference, ebl_settings &settings, double amount,
                    std::string &error, const Progress &progress) {
  ebl_settings s = settings; // leave the previous result intact on failure
  if (!std::isfinite(amount)) {
    error = "Choose a valid reference amount.";
    return false;
  }
  amount = clamp01(amount);
  auto cancelled = [&] {
    error = "Reference matching cancelled.";
    return false;
  };
  auto longEnough = [](const Audio &a) { return a.frames() >= 3 * a.sampleRate; };
  if (!longEnough(source) || !longEnough(reference)) {
    error = "Both tracks need at least three seconds of audio.";
    return false;
  }
  auto stage = progress.range(0, .04);
  const Loudness refLoudness = measureLoudness(reference, stage);
  if (stage.cancelled()) return cancelled();
  stage = progress.range(.04, .08);
  const Loudness srcLoudness = measureLoudness(source, stage);
  if (stage.cancelled()) return cancelled();
  if (refLoudness.integrated <= -60 || srcLoudness.integrated <= -60) {
    error = "One of the tracks is silent or nearly silent.";
    return false;
  }

  s.match_enabled = 0;
  s.match_trim_db = 0;
  s.match_width = 1;
  for (double &g : s.match_gains_db) g = 0;
  s.bypass = 0;
  if (amount == 0) {
    if (progress && !progress(1)) return cancelled();
    s.match_enabled = 1;
    settings = s;
    return true;
  }

  // Compare the reference with what the chosen profile already produces.
  Audio current = render(source, s, progress.range(.08, .28));
  if (current.frames() == 0) return cancelled();
  stage = progress.range(.28, .40);
  const SpectrumPair have = bandPowers(current, stage);
  if (stage.cancelled()) return cancelled();
  stage = progress.range(.40, .52);
  const SpectrumPair want = bandPowers(reference, stage);
  if (stage.cancelled()) return cancelled();
  stage = progress.range(.52, .55);
  const double start = measureLoudness(current, stage).integrated;
  current = {}; // release both channels before the iterative renders
  if (stage.cancelled()) return cancelled();
  const double nyquist = 0.5 * std::min(source.sampleRate, reference.sampleRate);

  std::array<double, B> diff{}, weight{};
  double haveTotal = 0, wantTotal = 0;
  for (int b = 0; b < B; ++b) {
    haveTotal += have.mid[b] + have.side[b];
    wantTotal += want.mid[b] + want.side[b];
  }
  if (!(haveTotal > 0 && wantTotal > 0)) {
    error = "Both tracks need measurable audio in the matching bands.";
    return false;
  }
  double sum = 0, wsum = 0;
  for (int b = 0; b < B; ++b) {
    const double f = bandCentres()[b];
    const double h = have.mid[b] + have.side[b], w = want.mid[b] + want.side[b];
    // ignore bands either track barely contains
    if (f > nyquist * 0.9 || h < haveTotal * 1e-7 || w < wantTotal * 1e-7) continue;
    diff[b] = 10 * std::log10(w) - 10 * std::log10(h);
    weight[b] = (f >= 40 && f <= 16000) ? 1.0 : 0.2;
    if (f >= 100 && f <= 8000) { sum += diff[b]; wsum += 1; }
  }
  const double offset = wsum > 0 ? sum / wsum : 0; // level is handled by loudness
  for (int b = 0; b < B; ++b)
    if (weight[b] > 0) diff[b] = std::clamp(diff[b] - offset, -9.0, 9.0);
  for (int pass = 0; pass < 2; ++pass) { // smooth: follow tone, not notes
    std::array<double, B> out = diff;
    for (int b = 0; b < B; ++b) {
      double v = 0.5 * diff[b], w = 0.5;
      if (b > 0 && weight[b - 1] > 0) { v += 0.25 * diff[b - 1]; w += 0.25; }
      if (b < B - 1 && weight[b + 1] > 0) { v += 0.25 * diff[b + 1]; w += 0.25; }
      out[b] = weight[b] > 0 ? v / w : 0;
    }
    diff = out;
  }

  // Ridge-regularised least squares over the band filters' responses.
  std::array<std::array<double, K>, B> basis{};
  for (int k = 0; k < K; ++k) {
    const EqBand e = matchBand(k, 3.0);
    const Coeffs c = Coeffs::design(e.type, source.sampleRate, e.freq, e.gainDb, e.q);
    for (int b = 0; b < B; ++b)
      basis[b][k] = c.magnitudeDb(std::min(bandCentres()[b], nyquist * 0.95), source.sampleRate) / 3.0;
  }
  std::array<std::array<double, K>, K> normal{};
  std::array<double, K> rhs{};
  for (int i = 0; i < K; ++i) {
    for (int j = 0; j < K; ++j)
      for (int b = 0; b < B; ++b) normal[i][j] += weight[b] * basis[b][i] * basis[b][j];
    for (int b = 0; b < B; ++b) rhs[i] += weight[b] * basis[b][i] * diff[b];
    normal[i][i] += 0.6;
  }
  const std::array<double, K> gains = solve(normal, rhs);
  for (int k = 0; k < K; ++k) s.match_gains_db[k] = std::clamp(gains[k], -6.0, 6.0) * amount;

  const double haveSide = sideRatio(have), wantSide = sideRatio(want);
  if (haveSide > 1e-4) { // a stereo source can be narrowed toward a mono reference
    const double w = std::clamp(std::sqrt(wantSide / haveSide), 0.7, 1.4);
    s.match_width = 1 + (w - 1) * amount;
  }

  // Loudness: the limiter is not linear, so converge by rendering.
  s.match_enabled = 1;
  const double target = start + amount * (std::min(refLoudness.integrated, -8.0) - start);
  for (int pass = 0; pass < 3; ++pass) {
    const double base = .55 + pass * .15;
    const Audio candidate = render(source, s, progress.range(base, base + .13));
    if (candidate.frames() == 0) return cancelled();
    stage = progress.range(base + .13, base + .15);
    const double have_ = measureLoudness(candidate, stage).integrated;
    if (stage.cancelled()) return cancelled();
    const double residual = target - have_;
    const double nextTrim = std::clamp(s.match_trim_db + residual, -18.0, 18.0);
    if (nextTrim == s.match_trim_db) break;
    // Apply the small final correction too. A sub-0.2 LU residual does
    // not warrant another full render, but discarding it costs precision.
    s.match_trim_db = nextTrim;
    if (std::fabs(residual) < 0.2) break;
  }
  if (progress && !progress(1)) return cancelled();
  settings = s;
  return true;
}

} // namespace ebl
