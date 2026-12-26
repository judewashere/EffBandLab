#include "checks.hpp"
#include "match.hpp"
#include "player.hpp"

#include <cstdio>
#include <cstring>
#include <limits>

namespace test {
using namespace ebl;

void api() {
  const ebl_settings d = defaults();
  CHECK(d.profile == 0 && d.auto_gain && !d.bypass && !d.match_enabled);
  CHECK(d.input_gain_db == -4.5 && d.intensity == 50 && d.ceiling_db == -1 && d.match_width == 1);
  CHECK(ebl_profile_count() == 8 && ebl_profile_name(-1)[0] == 0 && !ebl_profile_has_reference(8));
  for (int i = 0; i < 8; ++i) {
    CHECK(*ebl_profile_name(i) && *ebl_profile_blurb(i));
    CHECK(ebl_profile_has_reference(i) == (i < 4));
  }
  auto bad = d;
  bad.profile = -1;
  bad.intensity = NAN;
  bad.ceiling_db = -20;
  bad.low_db = INFINITY;
  bad.high_db = 20;
  bad.match_width = 4;
  bad.match_gains_db[0] = -7;
  const auto sane = checked(bad);
  CHECK(sane.profile == 0 && sane.intensity == 50 && sane.ceiling_db == -6 && sane.low_db == 0);
  CHECK(sane.high_db == 6 && sane.match_width == 1.4 && sane.match_gains_db[0] == -6);
  NEAR(autoInputGainDb(0), -4.5, 0);
  NEAR(autoInputGainDb(0.1), 15.5, 1e-12);
  NEAR(autoInputGainDb(0.001), 20, 0);
  NEAR(autoInputGainDb(1), -4.5, 0);

  float l[] = {0.25f, 0.5f, NAN, -INFINITY, 100}, r[] = {0.5f, 0.75f, -0.25f, INFINITY, -100};
  CHECK(!ebl_audio_create(nullptr, r, 5, 48000));
  CHECK(!ebl_audio_create(l, r, 0, 48000) && !ebl_audio_create(l, r, kMaxFrames + 1, 48000));
  CHECK(!ebl_audio_create(l, r, 5, NAN) && !ebl_audio_create(l, r, 5, 7999));
  AudioHandle a(ebl_audio_create(l, r, 5, 48000), ebl_audio_free);
  CHECK(a && ebl_audio_frames(a.get()) == 5 && ebl_audio_sample_rate(a.get()) == 48000);
  l[0] = -1;
  const float *left = ebl_audio_channel(a.get(), 0), *right = ebl_audio_channel(a.get(), 1);
  CHECK(left[0] == .25f && left[2] == 0 && left[3] == 0 && right[3] == 0);
  CHECK(left[4] == 64 && right[4] == -64 && !ebl_audio_channel(a.get(), 2));
  CHECK(!ebl_audio_resample(a.get(), -1));
  float mins[10], maxs[10];
  ebl_peaks(a.get(), 10, mins, maxs);
  CHECK(mins[0] == .25f && maxs[1] == .5f && mins[4] == -.25f && maxs[9] == 64);
  AudioHandle same(ebl_audio_resample(a.get(), 48000), ebl_audio_free);
  a.reset();
  CHECK(same && ebl_audio_channel(same.get(), 0)[0] == .25f);
}

void filters() {
  const double sr = 48000;
  const auto peak = Coeffs::design(Filter::Peak, sr, 1000, 6, 0.7);
  NEAR(peak.magnitudeDb(1000, sr), 6, 1e-10);
  NEAR(peak.magnitudeDb(0, sr), 0, 1e-10);
  CHECK(Coeffs::design(Filter::LowShelf, sr, 110, 0, 1).isIdentity());
  NEAR(compressorGainDb(-6, -18, 4, 0), -9, 1e-12);
  NEAR(compressorGainDb(-18, -18, 2, 8), -0.5, 1e-12);
  NEAR(compressorGainDb(-25, -18, 2, 8), 0, 1e-12);
  Crossover3 xover;
  xover.design(sr, 160, 2800);
  std::vector<std::complex<double>> freq(8192);
  for (size_t i = 0; i < freq.size(); ++i) {
    double l, m, h;
    xover.split(0, i == 0 ? 1 : 0, l, m, h);
    freq[i] = l + m + h;
  }
  fft(freq);
  for (const auto &z : freq) NEAR(std::abs(z), 1, 1e-10);

  auto s = defaults();
  const double f[] = {60, 1000, 8000, NAN};
  double base[4], adjusted[4], bypass[4];
  ebl_profile_curve(0, &s, sr, f, base, 4);
  s.mid_db = 4;
  ebl_profile_curve(0, &s, sr, f, adjusted, 4);
  NEAR(adjusted[1] - base[1], 4, 1e-9);
  CHECK(adjusted[3] == 0);
  s.eq_bypass = 1;
  ebl_profile_curve(0, &s, sr, f, bypass, 4);
  CHECK(std::equal(std::begin(base), std::end(base), bypass));
}

void metering() {
  const auto silence = signals::blank(48000, 3.1);
  ebl_stats st{};
  analyze(silence, st);
  CHECK(st.peak_db <= -120 && st.true_peak_db <= -120 && st.lufs_integrated == -120);
  CHECK(st.lra == 0 && st.crest_db == 0);
  for (double sr : {8000., 11025., 44100., 48000., 96000., 192000., 384000.}) {
    auto tone = signals::sine(sr, 3, 1000, -20);
    const auto m = measureLoudness(tone);
    NEAR(m.integrated, -20, 0.08);
    NEAR(m.momentaryMax, -20, 0.08);
    NEAR(m.shortMax, -20, 0.08);
    NEAR(m.range, 0, 0.02);
    LiveMeter live;
    live.prepare(sr);
    for (int64_t i = 0; i < tone.frames(); ++i) live.push(tone.l[i], tone.r[i]);
    NEAR(live.lufs(30), m.shortMax, 1e-9);
    live.clear();
    CHECK(live.lufs(4) == -120 && live.lufs(30) == -120);
    if (sr != 48000) continue;
    analyze(tone, st);
    NEAR(st.peak_db, -20, 1e-5);
    NEAR(st.rms_db, -23.0103, 1e-5);
    NEAR(st.crest_db, 3.0103, 1e-5);
    NEAR(st.correlation, 1, 1e-12);
    CHECK(st.side_db == -120);
    const auto spectrumPeak = std::max_element(std::begin(st.spectrum_db), std::end(st.spectrum_db));
    CHECK(spectrumPeak == st.spectrum_db + 17);
    NEAR(*spectrumPeak, st.rms_db, 0.1);
    for (auto &v : tone.r) v = -v;
    analyze(tone, st);
    NEAR(st.correlation, -1, 1e-12);
    CHECK(st.side_db == 120);
    NEAR(st.lufs_integrated, m.integrated, 1e-8);
    std::fill(tone.r.begin(), tone.r.end(), 0);
    NEAR(measureLoudness(tone).integrated, m.integrated - 3.0103, 1e-5);
  }
  auto gated = signals::steps(48000, {-90, -90, -20, -20, -20, -20, -90, -90});
  NEAR(measureLoudness(gated).integrated, -20, 0.4);
  CHECK(measureLoudness(signals::sine(48000, .399, 1000, -20)).integrated == -120);
  auto quarter = signals::sine(48000, .1, 12000, -3, kPi / 4);
  CHECK(linToDb(truePeak(quarter) / samplePeak(quarter)) > 2.9);
  auto last = signals::blank(48000, .2);
  last.r.back() = 1;
  NEAR(truePeak(last), 1, 0);
  const auto power = bandPowers(last);
  CHECK(power.side[17] > 0 && power.mid[17] > 0);
}

void rendering() {
  auto in = signals::whiteNoise(48000, .217, -18, true);
  in.l.front() = .125f;
  in.r.back() = -.125f;
  auto s = defaults();
  s.auto_gain = 0;
  s.input_gain_db = 0;
  ProfileParams neutral;
  neutral.makeupDb = 0;
  const auto straight = render(in, s, {}, &neutral);
  CHECK(straight.l == in.l && straight.r == in.r);
  auto source = handle(in);
  s.bypass = 1;
  struct ProgressState { double previous = -1, stop = 2; int calls = 0; bool ordered = true; };
  auto callback = [](double value, void *ctx) -> int32_t {
    auto &p = *static_cast<ProgressState *>(ctx);
    p.ordered &= value >= 0 && value >= p.previous && value <= 1;
    ++p.calls;
    p.previous = value;
    return value < p.stop;
  };
  ProgressState p;
  AudioHandle dry(ebl_render(source.get(), &s, callback, &p), ebl_audio_free);
  CHECK(dry && p.ordered && p.previous == 1);
  CHECK(std::equal(in.l.begin(), in.l.end(), ebl_audio_channel(dry.get(), 0)));
  CHECK(std::equal(in.r.begin(), in.r.end(), ebl_audio_channel(dry.get(), 1)));
  for (int bypass : {0, 1}) {
    s.bypass = bypass;
    for (double stop : {0., .25, 1.}) {
      p = {};
      p.stop = stop;
      AudioHandle cancelled(ebl_render(source.get(), &s, callback, &p), ebl_audio_free);
      CHECK(!cancelled && p.ordered && p.previous >= stop);
    }
  }
  s.bypass = 0;
  p = {};
  AudioHandle wet(ebl_render(source.get(), &s, callback, &p), ebl_audio_free);
  CHECK(wet && p.ordered && p.calls >= 4 && p.previous == 1);
  const auto same = render(in, s);
  CHECK(std::equal(same.l.begin(), same.l.end(), ebl_audio_channel(wet.get(), 0)));
  CHECK(std::equal(same.r.begin(), same.r.end(), ebl_audio_channel(wet.get(), 1)));
  auto mono = signals::sine(44100, .07, 997, -12);
  auto swapped = in;
  swapped.l.swap(swapped.r);
  for (int i = 0; i < ebl_profile_count(); ++i) {
    s.profile = i;
    for (double intensity : {0., 17., 50., 83., 100.}) {
      s.intensity = intensity;
      const auto a = render(mono, s);
      CHECK(a.l == a.r && a.frames() == mono.frames() && a.sampleRate == mono.sampleRate);
      CHECK(samplePeak(a) > 0 && std::all_of(a.l.begin(), a.l.end(), [](float v) {return std::isfinite(v);}));
    }
    const auto a = render(in, s), b = render(swapped, s);
    CHECK(a.l == b.r && a.r == b.l);
  }
}

// Direct, unblocked interpolation with a selectable oversampling ratio.
// Compare the streaming detector against both the raw grid and a much
// denser reference, without sharing its history buffer or peak refinement.
static double directPeak(const Audio &a, int oversample) {
  double result = samplePeak(a);
  for (int p = 1; p < oversample; ++p) {
    double h[32], sum = 0;
    for (int k = 0; k < 32; ++k) {
      const double d = k + double(p) / oversample - 16;
      h[k] = sinc(d) * kaiser(d / 16., 9);
      sum += h[k];
    }
    for (auto ch : {&a.l, &a.r})
      for (int64_t i = 0; i < a.frames() + 32; ++i) {
        double v = 0, reflection = 0;
        for (int k = 0; k < 32; ++k) {
          if (i >= k && i - k < a.frames()) v += (*ch)[i - k] * h[k];
          if (i >= 16 && i < k && k - i < a.frames()) reflection += (*ch)[k - i] * h[k];
        }
        result = std::max({result, std::abs(v / sum), std::abs((v + reflection) / sum)});
      }
  }
  return result;
}

void ceilings() {
  auto s = defaults();
  s.auto_gain = 0;
  s.input_gain_db = 8;
  s.ceiling_db = -3;
  int count = 0;
  double worst = -1e30, gridDifference = 0;
  for (double sr : {8000., 16000., 44100., 48000., 96000., 192000., 384000.}) {
    const auto white = signals::whiteNoise(sr, .1, -1, true);
    auto tail = white;
    tail.l.back() = 6;
    const Audio cases[] = {signals::sine(sr, .1, sr / 4, -2, kPi / 4),
                           signals::sine(sr, .1, sr / 5, -2, 1.1),
                           signals::logSweep(sr, .1, 40, .49 * sr, -1), white,
                           signals::impulse(sr, .1, 0, .03), tail};
    for (int i = 0; i < ebl_profile_count(); ++i) {
      s.profile = i;
      for (const Audio &signal : cases) {
        const auto out = render(signal, s);
        CHECK(out.frames() == signal.frames());
        const double measured = truePeak(out);
        CHECK(measured >= samplePeak(out) && measured > 0);
        if (sr == 48000) {
          CHECK(measured >= directPeak(out, 4) - 1e-10);
          if (i == 0 || i == 4) {
            const double delta = linToDb(measured / directPeak(out, 32));
            gridDifference = std::max(gridDifference, std::fabs(delta));
          }
        }
        const double overshoot = linToDb(measured) - s.ceiling_db;
        worst = std::max(worst, overshoot);
        CHECK(overshoot <= 1e-6);
        ++count;
      }
    }
  }
  CHECK(count == 336 && worst > -0.011 && worst <= -0.00999);
  std::printf("      %d linked-limit cases, highest estimate %.6f dBTP, max 32x difference %.5f dB\n",
              count, worst + s.ceiling_db, gridDifference);
  CHECK(gridDifference <= .02);
}

void matching() {
  auto s = defaults();
  const auto source = signals::pinkNoise(16000, 3.3, -10, true);
  const auto before = render(source, s);
  const auto in = handle(source);
  auto target = before;
  for (int64_t i = 0; i < target.frames(); ++i)
    target.r[i] = target.l[i] = .25f * (target.l[i] + target.r[i]);
  const auto ref = handle(target);
  const auto silent = handle(signals::blank(16000, 3.2)), brief = handle(signals::blank(16000, .5));
  char message[80] = {};
  s.match_trim_db = 2;
  CHECK(ebl_match(in.get(), silent.get(), &s, 1, message, sizeof message) != 0);
  CHECK(*message && s.match_trim_db == 2);
  CHECK(ebl_match(in.get(), brief.get(), &s, 1, message, 4) != 0);
  CHECK(message[3] == 0 && s.match_trim_db == 2);
  CHECK(ebl_match(in.get(), ref.get(), &s, NAN, message, sizeof message) == 1);
  struct Monitor { double stop = 0, last = -1; bool ordered = true; };
  auto poll = [](double value, void *ctx) -> int32_t {
    auto &p = *static_cast<Monitor *>(ctx);
    p.ordered &= value >= p.last && value >= 0 && value <= 1;
    p.last = value;
    return value < p.stop;
  };
  for (double stop : {0., .04, .16, .29, .41, .52, .62, .68, 1.}) {
    Monitor m{stop};
    CHECK(ebl_match_with_progress(in.get(), ref.get(), &s, 1, message, sizeof message, poll, &m) == 2);
    CHECK(s.match_trim_db == 2 && !s.match_enabled && m.ordered && m.last >= stop);
  }
  CHECK(ebl_match(in.get(), ref.get(), &s, 0, message, sizeof message) == 0);
  const auto noChange = render(source, s);
  CHECK(noChange.l == before.l && noChange.r == before.r);
  Monitor success{2};
  CHECK(ebl_match_with_progress(in.get(), ref.get(), &s, 1, message, sizeof message, poll, &success) == 0);
  CHECK(success.ordered && success.last == 1);
  CHECK(s.match_enabled && s.match_width >= .7 && s.match_width < 1);
  CHECK(s.match_trim_db >= -18 && s.match_trim_db <= 18);
  for (double g : s.match_gains_db) CHECK(std::isfinite(g) && std::fabs(g) <= 6);
  const auto after = render(source, s);
  const double goal = measureLoudness(target).integrated;
  const double start = std::abs(measureLoudness(before).integrated - goal);
  const double finish = std::abs(measureLoudness(after).integrated - goal);
  CHECK(start > 3 && finish < .3);
  std::printf("      reference loudness error %.3f -> %.3f LU\n", start, finish);
}

} // namespace test
