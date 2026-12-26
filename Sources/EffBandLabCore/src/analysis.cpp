#include "analysis.hpp"

namespace ebl {

// Coefficients derived from the analogue prototypes of the BS.1770 filters,
// which reproduces the published 48 kHz values and works at other rates.
void KFilter::prepare(double fs) {
  {
    const double f0 = 1681.974450955533, g = 3.999843853973347, q = 0.7071752369554196;
    const double k = std::tan(kPi * f0 / fs);
    const double vh = std::pow(10.0, g / 20.0), vb = std::pow(vh, 0.4996667741545416);
    const double a0 = 1 + k / q + k * k;
    Coeffs c;
    c.b0 = (vh + vb * k / q + k * k) / a0;
    c.b1 = 2 * (k * k - vh) / a0;
    c.b2 = (vh - vb * k / q + k * k) / a0;
    c.a1 = 2 * (k * k - 1) / a0;
    c.a2 = (1 - k / q + k * k) / a0;
    shelf = Biquad(c);
  }
  {
    const double f0 = 38.13547087602444, q = 0.5003270373238773;
    const double k = std::tan(kPi * f0 / fs);
    const double a0 = 1 + k / q + k * k;
    Coeffs c;
    c.b0 = 1; c.b1 = -2; c.b2 = 1;
    c.a1 = 2 * (k * k - 1) / a0;
    c.a2 = (1 - k / q + k * k) / a0;
    highpass = Biquad(c);
  }
}

namespace {
double toLufs(double energy) { return energy > 1e-20 ? -0.691 + 10 * std::log10(energy) : -200; }
} // namespace

Loudness measureLoudness(const Audio &a, const Progress &progress) {
  Loudness result;
  // Round absolute boundaries instead of accumulating a rounded hop length.
  // At 11025 Hz, for example, 30 rounded hops would overshoot three seconds.
  auto boundary = [&](size_t index) { return std::llround(a.sampleRate * index / 10.0); };
  int64_t next = boundary(1);
  std::vector<double> hops; // mean-square energy per 100 ms, both channels summed
  KFilter kl, kr;
  kl.prepare(a.sampleRate);
  kr.prepare(a.sampleRate);
  double sum = 0;
  int count = 0;
  for (int64_t i = 0; i < a.frames(); ++i) {
    if (i % 65536 == 0 && progress && !progress(double(i) / a.frames())) return {};
    const double l = kl.tick(a.l[i]), r = kr.tick(a.r[i]);
    sum += l * l + r * r;
    ++count;
    if (i + 1 == next) {
      hops.push_back(sum / count);
      next = boundary(hops.size() + 1);
      sum = 0;
      count = 0;
    }
  }
  auto windows = [&](int n) {
    std::vector<double> w;
    if (static_cast<int>(hops.size()) < n) return w;
    w.reserve(hops.size() - n + 1);
    for (size_t i = 0; i + n <= hops.size(); ++i) {
      double s = 0;
      for (int k = 0; k < n; ++k) s += hops[i + k];
      w.push_back(s / n);
    }
    return w;
  };
  const std::vector<double> m = windows(4), s = windows(30);
  for (double e : m) result.momentaryMax = std::max(result.momentaryMax, toLufs(e));
  for (double e : s) result.shortMax = std::max(result.shortMax, toLufs(e));

  // integrated: absolute gate at -70 LUFS, then relative gate 10 LU down
  auto gatedMean = [](const std::vector<double> &w, double gate) {
    double s = 0;
    size_t n = 0;
    for (double e : w)
      if (toLufs(e) > gate) { s += e; ++n; }
    return n ? s / n : 0.0;
  };
  const double absolute = gatedMean(m, -70);
  if (absolute > 0) {
    const double v = gatedMean(m, std::max(-70.0, toLufs(absolute) - 10));
    result.integrated = std::max(-120.0, toLufs(v));
  }
  // loudness range (EBU Tech 3342)
  const double abs3 = gatedMean(s, -70);
  if (abs3 > 0) {
    const double gate = std::max(-70.0, toLufs(abs3) - 20);
    std::vector<double> levels;
    for (double e : s)
      if (toLufs(e) > gate) levels.push_back(toLufs(e));
    if (levels.size() > 1) {
      std::sort(levels.begin(), levels.end());
      auto pct = [&](double p) { return levels[static_cast<size_t>(p * (levels.size() - 1) + 0.5)]; };
      result.range = pct(0.95) - pct(0.10);
    }
  }
  return result;
}

double truePeak(const Audio &a) {
  StereoPeak meter;
  for (int64_t i = 0; i < a.frames(); ++i) meter.push(a.l[i], a.r[i]);
  return meter.finish();
}

void fft(std::vector<std::complex<double>> &x) {
  const size_t n = x.size();
  for (size_t i = 1, j = 0; i < n; ++i) {
    size_t bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) std::swap(x[i], x[j]);
  }
  for (size_t len = 2; len <= n; len <<= 1) {
    const std::complex<double> w = std::polar(1.0, -2 * kPi / double(len));
    for (size_t i = 0; i < n; i += len) {
      std::complex<double> t = 1;
      for (size_t k = 0; k < len / 2; ++k) {
        const auto u = x[i + k], v = x[i + k + len / 2] * t;
        x[i + k] = u + v;
        x[i + k + len / 2] = u - v;
        t *= w;
      }
    }
  }
}

const std::array<double, EBL_SPECTRUM_BANDS> &bandCentres() {
  static const std::array<double, EBL_SPECTRUM_BANDS> centres = [] {
    std::array<double, EBL_SPECTRUM_BANDS> c{};
    for (int i = 0; i < EBL_SPECTRUM_BANDS; ++i) c[i] = 1000.0 * std::pow(2.0, (i - 17) / 3.0);
    return c;
  }();
  return centres;
}

SpectrumPair bandPowers(const Audio &a, const Progress &progress) {
  SpectrumPair out;
  const int size = a.sampleRate > 50000 ? 16384 : 8192;
  std::vector<double> window(size);
  double windowPower = 0;
  for (int i = 0; i < size; ++i) {
    window[i] = 0.5 - 0.5 * std::cos(2 * kPi * i / size);
  }
  std::vector<double> mid(size / 2, 0), side(size / 2, 0);
  std::vector<std::complex<double>> m(size), s(size);
  // Include partial head and tail windows. Normalize by the weight of
  // actual samples so a short clip isn't attenuated by zero padding.
  for (int64_t at = -size / 2; at < a.frames(); at += size / 2) {
    if (progress && !progress(double(at + size / 2) / (a.frames() + size / 2))) return {};
    for (int i = 0; i < size; ++i) {
      const bool in = at + i >= 0 && at + i < a.frames();
      if (in) windowPower += window[i] * window[i];
      const double l = in ? a.l[at + i] : 0, r = in ? a.r[at + i] : 0;
      m[i] = window[i] * 0.5 * (l + r);
      s[i] = window[i] * 0.5 * (l - r);
    }
    fft(m);
    fft(s);
    for (int k = 0; k < size / 2; ++k) {
      mid[k] += std::norm(m[k]);
      side[k] += std::norm(s[k]);
    }
  }
  const double norm = windowPower > 0 ? 2.0 / (windowPower * size) : 0;
  const double binHz = a.sampleRate / size;
  for (int b = 0; b < EBL_SPECTRUM_BANDS; ++b) {
    const double lo = bandCentres()[b] * std::pow(2.0, -1.0 / 6), hi = bandCentres()[b] * std::pow(2.0, 1.0 / 6);
    // Each bin covers [k-0.5, k+0.5] bins; count the part inside the band so
    // that narrow low bands are not empty or lumpy.
    const int k0 = std::max(1, static_cast<int>(std::floor(lo / binHz)));
    const int k1 = std::min(size / 2 - 1, static_cast<int>(std::ceil(hi / binHz)));
    for (int k = k0; k <= k1; ++k) {
      const double overlap = std::min(hi, (k + 0.5) * binHz) - std::max(lo, (k - 0.5) * binHz);
      if (overlap <= 0) continue;
      const double share = overlap / binHz;
      out.mid[b] += share * mid[k] * norm;
      out.side[b] += share * side[k] * norm;
    }
  }
  return out;
}

void analyze(const Audio &a, ebl_stats &out) {
  const double peak = samplePeak(a);
  double ll = 0, rr = 0, lr = 0, mm = 0, ss = 0;
  for (int64_t i = 0; i < a.frames(); ++i) {
    const double l = a.l[i], r = a.r[i];
    ll += l * l;
    rr += r * r;
    lr += l * r;
    mm += 0.25 * (l + r) * (l + r);
    ss += 0.25 * (l - r) * (l - r);
  }
  const double n = std::max<double>(1, double(a.frames()));
  const double rms = std::sqrt((ll + rr) / (2 * n));
  out.peak_db = linToDb(peak);
  out.true_peak_db = linToDb(truePeak(a));
  out.rms_db = linToDb(rms);
  const Loudness l = measureLoudness(a);
  out.lufs_integrated = l.integrated;
  out.lufs_momentary_max = l.momentaryMax;
  out.lufs_short_max = l.shortMax;
  out.lra = l.range;
  out.crest_db = rms > 0 ? linToDb(peak) - linToDb(rms) : 0;
  out.correlation = ll > 0 && rr > 0 ? std::clamp(lr / std::sqrt(ll * rr), -1.0, 1.0) : 1;
  out.side_db = mm > 0 ? 10 * std::log10(std::clamp(ss / mm, 1e-12, 1e12))
                       : (ss > 0 ? 120 : -120);
  const SpectrumPair p = bandPowers(a);
  for (int b = 0; b < EBL_SPECTRUM_BANDS; ++b)
    out.spectrum_db[b] = 10 * std::log10(std::max(p.mid[b] + p.side[b], 1e-20));
}

} // namespace ebl
