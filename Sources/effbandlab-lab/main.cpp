// Validation and tuning tool.
//
//   effbandlab-lab targets <renders-dir> <out.csv>   measure reference renders
//   effbandlab-lab compare <targets.csv> [renders-dir inputs-dir]
//   effbandlab-lab fit <targets.csv> [profile]       tune reference profiles
//   effbandlab-lab report                            behaviour of all profiles
//   effbandlab-lab bench                             speed and latency
//
// "Reference renders" are files named NN-name_Mastered_<Profile>_<id>.wav made
// from the two test signals below (1 kHz tone, 20 Hz-20 kHz sweep).
#include "analysis.hpp"
#include "engine.hpp"
#include "signals.hpp"

#include <chrono>
#include <cstdio>
#include <cstring>
#include <dirent.h>
#include <fstream>
#include <future>
#include <map>
#include <sstream>
#include <thread>

using namespace ebl;

namespace {

constexpr double kRate = 44100, kSweepSeconds = 30, kToneSeconds = 15;
constexpr double kTonePeakDb = -33.074, kSweepPeakDb = -23.010;

Audio toneInput() { return signals::sine(48000, kToneSeconds, 1000, kTonePeakDb); }
Audio sweepInput() { return signals::logSweep(48000, kSweepSeconds, 20, 20000, kSweepPeakDb); }

// Gain of a rendered sweep at frequency f, from the level around the moment the
// sweep passes f.
double sweepGainDb(const Audio &out, double f, double seconds) {
  const double t = seconds * std::log(f / 20.0) / std::log(1000.0);
  const double width = std::max(0.06 * seconds / kSweepSeconds, 8.0 / f);
  const int64_t a = std::max<int64_t>(0, static_cast<int64_t>((t - width / 2) * out.sampleRate));
  const int64_t b = std::min<int64_t>(out.frames(), static_cast<int64_t>((t + width / 2) * out.sampleRate));
  double e = 0;
  for (int64_t i = a; i < b; ++i) e += double(out.l[i]) * out.l[i];
  e /= std::max<int64_t>(1, b - a);
  return 10 * std::log10(std::max(e * 2, 1e-20)) - kSweepPeakDb;
}

double rmsDb(const Audio &a, double from, double to) {
  const int64_t x = static_cast<int64_t>(from * a.sampleRate);
  const int64_t y = std::min<int64_t>(a.frames(), static_cast<int64_t>(to * a.sampleRate));
  double e = 0;
  for (int64_t i = x; i < y; ++i) e += double(a.l[i]) * a.l[i];
  return 10 * std::log10(std::max(e / std::max<int64_t>(1, y - x), 1e-20));
}

const std::vector<double> &targetFrequencies() {
  static const std::vector<double> f = [] {
    std::vector<double> v;
    for (int i = 0; i < 72; ++i) v.push_back(25.0 * std::pow(18000.0 / 25.0, i / 71.0));
    return v;
  }();
  return f;
}

struct Target {
  std::vector<std::pair<double, double>> sweep; // frequency, gain dB
  double toneRmsDb = 0, sweepPeakDb = 0, sweepRmsDb = 0, sweepLufs = 0;
  bool ok = false;
};

std::map<std::string, Target> readTargets(const std::string &path) {
  std::map<std::string, Target> out;
  std::ifstream in(path);
  std::string line;
  while (std::getline(in, line)) {
    if (line.empty() || line[0] == '#') continue;
    std::stringstream ss(line);
    std::string profile, kind, x, v;
    std::getline(ss, profile, ',');
    std::getline(ss, kind, ',');
    std::getline(ss, x, ',');
    std::getline(ss, v, ',');
    if (kind == "profile") continue; // header
    Target &t = out[profile];
    const double value = std::atof(v.c_str());
    if (kind == "sweep") t.sweep.push_back({std::atof(x.c_str()), value});
    else if (kind == "tone_rms") t.toneRmsDb = value;
    else if (kind == "sweep_peak") t.sweepPeakDb = value;
    else if (kind == "sweep_rms") t.sweepRmsDb = value;
    else if (kind == "sweep_lufs") t.sweepLufs = value;
    t.ok = true;
  }
  return out;
}

std::string findRender(const std::string &dir, const std::string &prefix, const std::string &profile) {
  const std::string start = prefix + "_Mastered_" + profile + "_";
  std::string best;
  if (DIR *d = opendir(dir.c_str())) {
    while (const dirent *e = readdir(d)) {
      const std::string n = e->d_name;
      if (n.rfind(start, 0) == 0 && n.size() > 4 && n.substr(n.size() - 4) == ".wav")
        if (best.empty() || n < best) best = n;
    }
    closedir(d);
  }
  return best.empty() ? "" : dir + "/" + best;
}

bool loadRender(const std::string &dir, const std::string &prefix, const std::string &profile, Audio &a) {
  const std::string path = findRender(dir, prefix, profile);
  std::string error;
  return !path.empty() && readWav(path, a, error);
}

int cmdTargets(const std::string &dir, const std::string &csv) {
  std::ofstream out(csv);
  out << "# Levels and sweep gain measured from reference renders of the two\n"
         "# test signals (1 kHz tone at -33.074 dBFS, sweep at -23.010 dBFS).\n"
         "profile,kind,x,value\n";
  int found = 0;
  for (const Profile &p : profiles()) {
    Audio tone, sweep;
    if (!loadRender(dir, "01-reference-tone", p.name, tone) ||
        !loadRender(dir, "02-frequency-sweep", p.name, sweep))
      continue;
    ++found;
    char buf[160];
    auto put = [&](const char *kind, double x, double v) {
      std::snprintf(buf, sizeof buf, "%s,%s,%.2f,%.3f\n", p.name, kind, x, v);
      out << buf;
    };
    put("tone_rms", 1000, rmsDb(tone, 5, 10));
    ebl_stats st;
    analyze(sweep, st);
    put("sweep_peak", 0, st.peak_db);
    put("sweep_rms", 0, st.rms_db);
    put("sweep_lufs", 0, st.lufs_integrated);
    for (double f : targetFrequencies()) put("sweep", f, sweepGainDb(sweep, f, kSweepSeconds));
  }
  std::printf("measured %d profiles into %s\n", found, csv.c_str());
  return found ? 0 : 1;
}

ebl_settings referenceSettings(int profile) {
  ebl_settings s{};
  s.profile = profile;
  s.intensity = 50;
  s.auto_gain = 0; // Fixed gain for the calibration runs in validation/README.md.
  s.input_gain_db = -4.5;
  s.ceiling_db = -1;
  s.match_width = 1;
  return s;
}

struct Score {
  double rms = 0, max = 0, maxAt = 0, tone = 0;
};

Score score(const Audio &sweepOut, double sweepSeconds, const Audio &toneOut, const Target &t) {
  Score s;
  double sum = 0, wsum = 0;
  for (auto [f, g] : t.sweep) {
    const double e = sweepGainDb(sweepOut, f, sweepSeconds) - g;
    const double w = (f >= 30 && f <= 16000) ? 1.0 : 0.25;
    sum += w * e * e;
    wsum += w;
    if (std::fabs(e) > std::fabs(s.max) && f >= 30 && f <= 16000) { s.max = e; s.maxAt = f; }
  }
  s.rms = std::sqrt(sum / std::max(wsum, 1e-9));
  const double n = toneOut.frames() / toneOut.sampleRate;
  s.tone = rmsDb(toneOut, n * 0.6, n * 0.95) - t.toneRmsDb;
  return s;
}

// ---- tuning ----

struct Knob {
  double *value;
  double lo, hi, step;
  bool logarithmic;
};

std::vector<Knob> knobsFor(ProfileParams &p) {
  std::vector<Knob> k;
  for (EqBand &b : p.eq) {
    if (b.type == Filter::Off) continue;
    k.push_back({&b.freq, 18, 20000, 0.12, true});
    if (b.type == Filter::Peak || b.type == Filter::LowShelf || b.type == Filter::HighShelf)
      k.push_back({&b.gainDb, -12, 24, 0.6, false});
    k.push_back({&b.q, 0.3, 6, 0.18, true});
  }
  k.push_back({&p.makeupDb, 0, 24, 0.4, false});
  k.push_back({&p.glue.thresholdDb, -48, -12, 2.0, false});
  k.push_back({&p.glue.ratio, 1.0001, 2.5, 0.12, true});
  return k;
}

double cost(const ProfileParams &p, int profile, const Target &t, const Audio &sweepIn, const Audio &toneIn,
            double sweepSeconds) {
  const ebl_settings s = referenceSettings(profile);
  ProfileParams q = p;
  q.colour = ColourParams{}; // unity gain at these levels; skip it while tuning
  const Audio a = render(sweepIn, s, {}, &q), b = render(toneIn, s, {}, &q);
  const Score sc = score(a, sweepSeconds, b, t);
  return sc.rms * sc.rms + 0.05 * sc.max * sc.max + 0.7 * sc.tone * sc.tone;
}

void printParams(const char *name, const ProfileParams &p) {
  const char *types[] = {"Off", "Peak", "LowShelf", "HighShelf", "HighPass", "LowPass", "BandPass", "AllPass"};
  std::printf("  // %s\n    p.eq = {{", name);
  bool first = true;
  for (const EqBand &b : p.eq) {
    if (b.type == Filter::Off) continue;
    std::printf("%s{F::%s, %.1f, %.2f, %.2f}", first ? "" : ",\n             ",
                types[static_cast<int>(b.type)], b.freq, b.gainDb, b.q);
    first = false;
  }
  std::printf("}};\n    glue: threshold %.1f ratio %.3f; makeupDb %.2f\n", p.glue.thresholdDb, p.glue.ratio,
              p.makeupDb);
}

int cmdFit(const std::string &csv, const std::string &only) {
  const auto targets = readTargets(csv);
  const double seconds = 10; // shorter sweep for tuning; `compare` uses 30 s
  const Audio sweepIn = resample(signals::logSweep(48000, seconds, 20, 20000, kSweepPeakDb), kRate);
  const Audio toneIn = resample(signals::sine(48000, 2, 1000, kTonePeakDb), kRate);
  const unsigned threads = std::max(2u, std::thread::hardware_concurrency() - 2);

  for (size_t index = 0; index < profiles().size(); ++index) {
    const Profile &profile = profiles()[index];
    if (!targets.count(profile.name) || (!only.empty() && only != profile.name)) continue;
    const Target &t = targets.at(profile.name);
    ProfileParams best = profile.base;
    double bestCost = cost(best, int(index), t, sweepIn, toneIn, seconds);
    std::printf("%s: start cost %.4f\n", profile.name, bestCost);
    double scale = 1.0;
    for (int round = 0; round < 90 && scale > 0.04; ++round) {
      const size_t count = knobsFor(best).size();
      std::vector<ProfileParams> moves;
      for (size_t i = 0; i < count; ++i)
        for (double dir : {1.0, -1.0}) {
          ProfileParams m = best;
          Knob k = knobsFor(m)[i];
          const double step = k.step * scale * dir;
          *k.value = std::clamp(k.logarithmic ? *k.value * std::exp(step) : *k.value + step, k.lo, k.hi);
          moves.push_back(m);
        }
      std::vector<double> costs(moves.size());
      for (size_t at = 0; at < moves.size(); at += threads) {
        std::vector<std::future<double>> jobs;
        for (size_t i = at; i < std::min(moves.size(), at + threads); ++i)
          jobs.push_back(std::async(std::launch::async, [&, i] {
            return cost(moves[i], int(index), t, sweepIn, toneIn, seconds);
          }));
        for (size_t i = 0; i < jobs.size(); ++i) costs[at + i] = jobs[i].get();
      }
      // combine every improving move; keep the combination only if it beats
      // the best single move
      ProfileParams combined = best;
      size_t winner = moves.size();
      double winnerCost = bestCost;
      for (size_t i = 0; i < count; ++i) {
        const size_t up = 2 * i, down = 2 * i + 1;
        const size_t pick = costs[up] < costs[down] ? up : down;
        if (costs[pick] < bestCost - 1e-6) *knobsFor(combined)[i].value = *knobsFor(moves[pick])[i].value;
        if (costs[pick] < winnerCost - 1e-6) { winner = pick; winnerCost = costs[pick]; }
      }
      if (winner == moves.size()) { scale *= 0.6; continue; }
      const double combinedCost = cost(combined, int(index), t, sweepIn, toneIn, seconds);
      if (combinedCost < winnerCost) { best = combined; bestCost = combinedCost; }
      else { best = moves[winner]; bestCost = winnerCost; }
    }
    std::printf("%s: final cost %.4f\n", profile.name, bestCost);
    printParams(profile.name, best);
    std::fflush(stdout);
  }
  return 0;
}

double toneAmplitude(const Audio &a, double freq, double from, double seconds) {
  const int64_t x = static_cast<int64_t>(from * a.sampleRate), n = static_cast<int64_t>(seconds * a.sampleRate);
  double c = 0, s = 0, w = 0;
  for (int64_t i = 0; i < n; ++i) {
    const double h = 0.5 - 0.5 * std::cos(2 * kPi * i / n);
    const double p = 2 * kPi * freq * i / a.sampleRate;
    c += h * a.l[x + i] * std::cos(p);
    s += h * a.l[x + i] * std::sin(p);
    w += h;
  }
  return 2 * std::hypot(c, s) / w;
}

// ---- comparison with the references ----

// Level of (reference - ours) after the best alignment within +/-300 samples
// and the best single gain, relative to the reference.
void nullTest(const Audio &ref, const Audio &ours, int &lag, double &residualDb) {
  const int64_t n = std::min(ref.frames(), ours.frames()) - 600;
  double best = -1e300;
  lag = 0;
  for (int d = -300; d <= 300; ++d) {
    double xy = 0, yy = 0;
    for (int64_t i = 300; i < n; i += 7) {
      const double y = ours.l[i - d];
      xy += ref.l[i] * y;
      yy += y * y;
    }
    const double c = yy > 0 ? xy / std::sqrt(yy) : 0;
    if (c > best) { best = c; lag = d; }
  }
  double xy = 0, yy = 0, xx = 0;
  for (int64_t i = 300; i < n; ++i) {
    const double x = ref.l[i], y = ours.l[i - lag];
    xy += x * y;
    yy += y * y;
    xx += x * x;
  }
  const double g = yy > 0 ? xy / yy : 0;
  residualDb = xx > 0 ? 10 * std::log10(std::max((xx - g * xy) / xx, 1e-12)) : 0;
}

int cmdCompare(const std::string &csv, const std::string &renders, const std::string &inputs) {
  const auto targets = readTargets(csv);
  Audio sweep48 = sweepInput(), tone48 = toneInput();
  if (!inputs.empty()) {
    std::string error;
    Audio s, t;
    if (readWav(inputs + "/02-frequency-sweep.wav", s, error) && readWav(inputs + "/01-reference-tone.wav", t, error)) {
      auto worst = [](const Audio &a, const Audio &b) {
        double d = std::fabs(double(a.frames() - b.frames()));
        for (int64_t i = 0; i < std::min(a.frames(), b.frames()); ++i)
          d = std::max(d, std::fabs(double(a.l[i]) - b.l[i]));
        return d;
      };
      std::printf("generated inputs vs files: max sample difference sweep %.2g, tone %.2g\n\n",
                  worst(s, sweep48), worst(t, tone48));
      sweep48 = s;
      tone48 = t;
    }
  }
  const Audio sweepIn = resample(sweep48, kRate), toneIn = resample(tone48, kRate);

  std::printf("| Profile | Response error, RMS / worst (30 Hz-16 kHz) | Tone level | Sweep peak (ref / ours) | "
              "Sweep RMS (ref / ours) | Sweep LUFS (ref / ours) |\n|---|---|---|---|---|---|\n");
  std::vector<std::string> nulls, harmonics;
  for (size_t index = 0; index < profiles().size(); ++index) {
    const Profile &p = profiles()[index];
    if (!targets.count(p.name)) continue;
    const Target &t = targets.at(p.name);
    const ebl_settings s = referenceSettings(int(index));
    const Audio a = render(sweepIn, s), b = render(toneIn, s);
    const Score sc = score(a, kSweepSeconds, b, t);
    ebl_stats st;
    analyze(a, st);
    std::printf("| %s | %.2f dB / %+.2f dB at %.0f Hz | %+.2f dB | %.2f / %.2f | %.2f / %.2f | %.1f / %.1f |\n",
                p.name, sc.rms, sc.max, sc.maxAt, sc.tone, t.sweepPeakDb, st.peak_db, t.sweepRmsDb, st.rms_db,
                t.sweepLufs, st.lufs_integrated);
    Audio refTone;
    if (!renders.empty() && loadRender(renders, "01-reference-tone", p.name, refTone)) {
      auto dbc = [](const Audio &x, int k) {
        return 20 * std::log10(std::max(toneAmplitude(x, 1000.0 * k, 5, 1), 1e-12) / toneAmplitude(x, 1000, 5, 1));
      };
      const Audio longTone = render(resample(tone48, kRate), s);
      char buf[200];
      std::snprintf(buf, sizeof buf, "| %s | %.0f / %.0f | %.0f / %.0f |", p.name, dbc(refTone, 2), dbc(longTone, 2),
                    dbc(refTone, 3), dbc(longTone, 3));
      harmonics.push_back(buf);
    }
    if (!renders.empty()) {
      for (const char *which : {"01-reference-tone", "02-frequency-sweep"}) {
        Audio ref;
        if (!loadRender(renders, which, p.name, ref)) continue;
        const Audio &ours = std::strcmp(which, "01-reference-tone") == 0 ? b : a;
        int lag = 0;
        double residual = 0;
        nullTest(ref, ours, lag, residual);
        char buf[240];
        std::snprintf(buf, sizeof buf, "| %s | %s | %lld / %lld | %d | %.1f dB |", p.name, which + 3,
                      static_cast<long long>(ref.frames()), static_cast<long long>(ours.frames()), lag, residual);
        nulls.push_back(buf);
      }
    }
  }
  if (!nulls.empty()) {
    std::printf("\n| Profile | Signal | Frames (ref / ours) | Reference delay, samples | Null-test residual |\n"
                "|---|---|---|---|---|\n");
    for (const auto &line : nulls) std::printf("%s\n", line.c_str());
  }
  if (!harmonics.empty()) {
    std::printf("\nHarmonics on the 1 kHz tone, dB below the tone (16-bit renders bottom out near -80).\n\n"
                "| Profile | 2nd (ref / ours) | 3rd (ref / ours) |\n|---|---|---|\n");
    for (const auto &line : harmonics) std::printf("%s\n", line.c_str());
  }
  return 0;
}

// ---- behaviour report ----

double thdPercent(const Audio &out, double f) {
  const double fundamental = toneAmplitude(out, f, 1, 1);
  double e = 0;
  for (int k = 2; k * f < out.sampleRate / 2; ++k) e += std::pow(toneAmplitude(out, k * f, 1, 1), 2);
  return 100 * std::sqrt(e) / std::max(fundamental, 1e-12);
}

double imdPercent(const Audio &out) { // SMPTE: 60 Hz and 7 kHz, 4:1
  const double carrier = toneAmplitude(out, 7000, 1, 1);
  double e = 0;
  for (int k = 1; k <= 3; ++k)
    for (double f : {7000 - 60.0 * k, 7000 + 60.0 * k}) e += std::pow(toneAmplitude(out, f, 1, 1), 2);
  return 100 * std::sqrt(e) / std::max(carrier, 1e-12);
}

int cmdReport() {
  const double sr = kRate;
  auto run = [&](int profile, const Audio &in, double intensity = 50) {
    ebl_settings s = referenceSettings(profile);
    s.intensity = intensity;
    return render(in, s);
  };
  std::printf("All renders: 44.1 kHz, input gain -4.5 dB, intensity 50, ceiling -1 dBTP.\n\n");

  std::printf("### Frequency and phase response (impulse at -40 dBFS)\n\n"
              "| Profile | 40 Hz | 100 Hz | 400 Hz | 1 kHz | 3 kHz | 8 kHz | 16 kHz | Group delay 100 Hz / 1 kHz | "
              "Residual delay |\n|---|---|---|---|---|---|---|---|---|---|\n");
  for (size_t i = 0; i < profiles().size(); ++i) {
    const Audio in = signals::impulse(sr, 1.5, -40, 0.25);
    const Audio out = run(int(i), in);
    const int size = 65536;
    const int64_t at = static_cast<int64_t>(0.25 * sr);
    std::vector<std::complex<double>> x(size);
    for (int k = 0; k < size; ++k) x[k] = at + k - 2000 >= 0 && at + k - 2000 < out.frames() ? out.l[at + k - 2000] : 0;
    fft(x);
    auto mag = [&](double f) {
      return 20 * std::log10(std::abs(x[static_cast<int>(f * size / sr)]) / dbToLin(-40) + 1e-12);
    };
    auto delayMs = [&](double f) {
      const int k = static_cast<int>(f * size / sr);
      // remove the known 2000-sample offset before differencing the phase
      const auto rot = [&](int b) { return x[b] * std::polar(1.0, 2 * kPi * b * 2000.0 / size); };
      return -std::arg(rot(k + 1) * std::conj(rot(k))) / (2 * kPi / size) / sr * 1000;
    };
    int64_t peakAt = 0;
    for (int64_t k = 0; k < out.frames(); ++k)
      if (std::fabs(out.l[k]) > std::fabs(out.l[peakAt])) peakAt = k;
    std::printf("| %s | %+.1f | %+.1f | %+.1f | %+.1f | %+.1f | %+.1f | %+.1f | %.2f / %.2f ms | %lld samples |\n",
                profiles()[i].name, mag(40), mag(100), mag(400), mag(1000), mag(3000), mag(8000), mag(16000),
                delayMs(100), delayMs(1000), static_cast<long long>(peakAt - at));
  }

  std::printf("\n### Distortion and dynamics\n\n"
              "| Profile | THD 1 kHz -20 dBFS | THD 1 kHz -3 dBFS | IMD -6 dBFS | Output for 1 kHz at "
              "-50 / -30 / -20 / -10 / 0 dBFS (RMS) | Drum-loop crest change | Drum-loop LUFS in / out |\n"
              "|---|---|---|---|---|---|---|\n");
  const std::vector<double> levels = {-50, -30, -20, -10, 0};
  const Audio music = signals::music(sr, 12);
  ebl_stats musicIn;
  analyze(music, musicIn);
  Audio two = signals::sine(sr, 3, 60, -6 - 1.94);
  const Audio hi = signals::sine(sr, 3, 7000, -6 - 13.98);
  for (int64_t k = 0; k < two.frames(); ++k) { two.l[k] += hi.l[k]; two.r[k] += hi.r[k]; }
  for (size_t i = 0; i < profiles().size(); ++i) {
    const Audio quiet = run(int(i), signals::sine(sr, 3, 1000, -20));
    const Audio loud = run(int(i), signals::sine(sr, 3, 1000, -3));
    const Audio imd = run(int(i), two);
    const Audio step = run(int(i), signals::steps(sr, levels));
    const Audio m = run(int(i), music);
    ebl_stats st;
    analyze(m, st);
    std::printf("| %s | %.3f %% | %.3f %% | %.3f %% |", profiles()[i].name, thdPercent(quiet, 1000),
                thdPercent(loud, 1000), imdPercent(imd));
    for (size_t k = 0; k < levels.size(); ++k) std::printf("%s%.1f", k ? " / " : " ", rmsDb(step, k + 0.5, k + 0.95));
    std::printf(" | %+.1f dB | %.1f / %.1f |\n", st.crest_db - musicIn.crest_db, musicIn.lufs_integrated,
                st.lufs_integrated);
  }

  std::printf("\n### Stereo, safety and intensity\n\n"
              "| Profile | Side level change, wide noise | Stress: true peak at intensity 100 | Silence stays silent | "
              "Same length | Drum-loop LUFS at intensity 0 / 50 / 100 |\n|---|---|---|---|---|---|\n");
  const Audio wide = signals::pinkNoise(sr, 6, -12, true);
  ebl_stats wideIn;
  analyze(wide, wideIn);
  Audio stress = signals::whiteNoise(sr, 4, 0, true);
  const Audio boom = signals::sine(sr, 4, 45, 6);
  for (int64_t k = 0; k < stress.frames(); ++k) {
    stress.l[k] = std::clamp(stress.l[k] * 0.7f + boom.l[k], -1.f, 1.f);
    stress.r[k] = std::clamp(stress.r[k] * 0.7f + boom.r[k], -1.f, 1.f);
  }
  for (size_t i = 0; i < profiles().size(); ++i) {
    ebl_stats st;
    analyze(run(int(i), wide), st);
    const Audio hard = run(int(i), stress, 100);
    const Audio silent = run(int(i), signals::blank(sr, 2));
    double lufs[3];
    for (int k = 0; k < 3; ++k) lufs[k] = measureLoudness(run(int(i), music, k * 50.0)).integrated;
    std::printf("| %s | %+.1f dB | %.2f dBTP | %s | %s | %.1f / %.1f / %.1f |\n", profiles()[i].name,
                st.side_db - wideIn.side_db, linToDb(truePeak(hard)), samplePeak(silent) == 0 ? "yes" : "NO",
                hard.frames() == stress.frames() ? "yes" : "NO", lufs[0], lufs[1], lufs[2]);
  }
  return 0;
}

int cmdBench() {
  const Audio in = signals::pinkNoise(48000, 240, -6, true);
  std::printf("Input: 4 minutes of stereo noise at 48 kHz, single thread.\n\n"
              "| Profile | Render time | Times real time | Latency |\n|---|---|---|---|\n");
  for (size_t i = 0; i < profiles().size(); ++i) {
    ebl_settings s = referenceSettings(int(i));
    const auto t0 = std::chrono::steady_clock::now();
    const Audio out = render(in, s);
    const double sec = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    const Engine engine(48000, s, -4.5);
    std::printf("| %s | %.2f s | %.0f | %d samples (%.2f ms) |\n", profiles()[i].name, sec, 240 / sec,
                engine.latency(), engine.latency() / 48.0);
  }
  auto timed = [](const char *label, auto fn) {
    const auto t0 = std::chrono::steady_clock::now();
    fn();
    std::printf("%s: %.2f s\n", label,
                std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count());
  };
  std::printf("\n");
  timed("Analysis (loudness, true peak, spectrum) of the same file", [&] {
    ebl_stats st;
    analyze(in, st);
  });
  timed("Resample 48 kHz to 44.1 kHz", [&] { resample(in, 44100); });
  return 0;
}

} // namespace

int main(int argc, char **argv) {
  const std::string cmd = argc > 1 ? argv[1] : "";
  if (cmd == "targets" && argc == 4) return cmdTargets(argv[2], argv[3]);
  if (cmd == "fit" && argc >= 3) return cmdFit(argv[2], argc > 3 ? argv[3] : "");
  if (cmd == "compare" && argc >= 3) return cmdCompare(argv[2], argc > 3 ? argv[3] : "", argc > 4 ? argv[4] : "");
  if (cmd == "report") return cmdReport();
  if (cmd == "bench") return cmdBench();
  std::fprintf(stderr, "usage: effbandlab-lab targets|compare|fit|report|bench\n");
  return 2;
}
