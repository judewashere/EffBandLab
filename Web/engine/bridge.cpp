// Browser adapter. All signal processing, measurements, presets and reference
// matching come directly from the same C++ sources as the native app.
#include "analysis.hpp"
#include "engine.hpp"
#include "fx.hpp"
#include "live.hpp"
#include "match.hpp"

namespace {
ebl::Audio source, processed, temporary;
const ebl::Audio &feed() { return processed.frames() ? processed : source; }
double fxRows[EBL_LIVE_MAX_STAGES * EBL_FX_STRIDE]{};
ebl_stats stats{};
constexpr int controls = 13;
double values[controls + EBL_MATCH_BANDS]{};
static_assert(sizeof(stats) == (10 + EBL_SPECTRUM_BANDS) * sizeof(double));
static_assert(offsetof(ebl_stats, spectrum_db) == 10 * sizeof(double));

ebl_settings settings() {
  ebl_settings s{};
  s.profile = values[0] >= 0 && values[0] < ebl::profiles().size() ? int(values[0]) : 0;
  s.intensity = values[1];
  s.auto_gain = values[2] != 0;
  s.input_gain_db = values[3];
  s.low_db = values[4];
  s.mid_db = values[5];
  s.high_db = values[6];
  s.eq_bypass = values[7] != 0;
  s.bypass = values[8] != 0;
  s.ceiling_db = values[9];
  s.match_enabled = values[10] != 0;
  s.match_trim_db = values[11];
  s.match_width = values[12];
  for (int i = 0; i < EBL_MATCH_BANDS; ++i) s.match_gains_db[i] = values[controls + i];
  return ebl::checked(s);
}
extern "C" __attribute__((import_module("host"), import_name("progress")))
void report(double fraction);
bool reportProgress(double p) { report(p); return true; }
} // namespace

#define EXPORT(fn) extern "C" __attribute__((export_name(#fn)))
EXPORT(profileCount) int profileCount() { return int(ebl::profiles().size()); }
EXPORT(profileName) const char *profileName(unsigned i) {
  return i < ebl::profiles().size() ? ebl::profiles()[i].name : "";
}
EXPORT(profileBlurb) const char *profileBlurb(unsigned i) {
  return i < ebl::profiles().size() ? ebl::profiles()[i].blurb : "";
}
EXPORT(hasReference) int hasReference(unsigned i) {
  return i < ebl::profiles().size() && ebl::profiles()[i].hasReference;
}
EXPORT(parameters) double *parameters() { return values; }

// JS writes the two channels into the returned track after allocation.
// It copies the output to transferable arrays before releasing the scratch track.
EXPORT(prepare) int prepare(int reference, int frames, double rate) {
  if (frames <= 0 || frames > ebl::kMaxFrames || !(rate >= 8000 && rate <= 384000)) return 0;
  temporary = {};
  if (!reference) { processed = {}; source = {}; }
  auto &track = reference ? temporary : source;
  track.sampleRate = rate;
  track.resize(frames);
  return 1;
}
EXPORT(channel) float *channel(int scratch, int right) {
  auto &track = scratch ? temporary : source;
  return right ? track.r.data() : track.l.data();
}
EXPORT(analyzeSource) const ebl_stats *analyzeSource() {
  ebl::sanitize(source);
  ebl::analyze(source, stats);
  return &stats;
}
EXPORT(autoGainDb) double autoGainDb() { return ebl::autoInputGainDb(ebl::samplePeak(feed())); }
EXPORT(fxParameters) double *fxParameters() { return fxRows; }
EXPORT(fxValid) int fxValid(int count) { return ebl::fx::valid(fxRows, count); }

// Live monitoring owns an isolated module instance. Prepare off the render
// path, then reuse the same PCM views and update at quantum boundaries.
namespace {
alignas(ebl::Live) unsigned char liveStorage[sizeof(ebl::Live)];
ebl::Live *live = nullptr;
float livePCM[2][EBL_LIVE_MAX_FRAMES];
}
EXPORT(liveLeft) float *liveLeft() { return livePCM[0]; }
EXPORT(liveRight) float *liveRight() { return livePCM[1]; }
EXPORT(liveCapacity) int liveCapacity() { return EBL_LIVE_MAX_FRAMES; }
EXPORT(liveLatency) int liveLatency() { return live ? live->latency() : 0; }
EXPORT(liveEstimateLatency) int liveEstimateLatency(int count, double rate, int master) {
  return ebl::Live::estimate(rate, fxRows, count, master && !settings().bypass);
}
EXPORT(liveRelease) void liveRelease() {
  if (live) { live->~Live(); live = nullptr; }
}
EXPORT(livePrepare) int livePrepare(int count, double rate, int master, double gain) {
  if (!ebl::Live::validGain(gain) || liveEstimateLatency(count, rate, master) < 0) return 0;
  const auto s = settings();
  liveRelease();
  live = new (liveStorage) ebl::Live;
  return live->prepare(rate, fxRows, count, master ? &s : nullptr, gain);
}
EXPORT(liveUpdate) int liveUpdate(int count, int master, double gain) {
  const auto s = settings();
  return live && live->update(fxRows, count, master ? &s : nullptr, gain);
}
EXPORT(liveReset) void liveReset() { if (live) live->reset(); }
EXPORT(liveProcess) int liveProcess(int frames) {
  return live && live->process(livePCM[0], livePCM[1], frames);
}
EXPORT(liveProcessFinite) int liveProcessFinite(int frames, int inputRemaining) {
  return live && live->process(livePCM[0], livePCM[1], frames, inputRemaining);
}
// Standalone processing uses the caller's scratch slot. Neither the original
// nor the current mastering feed is replaced by a layer conversion.
static int processScratch(int count, bool normalize) {
  if (!fxValid(count) || !temporary.frames()) return 0;
  ebl::sanitize(temporary);
  return ebl::fx::apply(temporary, fxRows, count, reportProgress, normalize);
}
EXPORT(applyFx) int applyFx(int count) { return processScratch(count, true); }
EXPORT(applyFxHeadroom) int applyFxHeadroom(int count) { return processScratch(count, false); }
EXPORT(resampleScratch) int resampleScratch(double rate, int frameLimit) {
  if (!temporary.frames() || !(rate >= 8000 && rate <= 384000) || frameLimit < 1 ||
      std::llround(temporary.frames() * (rate / temporary.sampleRate)) > frameLimit) return 0;
  if (rate != temporary.sampleRate) {
    auto next = ebl::resample(temporary, rate, reportProgress);
    if (!next.frames()) return 0;
    temporary = static_cast<ebl::Audio &&>(next);
  } else { report(0); report(1); }
  return int(temporary.frames());
}
// Cache before loading a reference. This order lets the freestanding
// allocator recycle all scratch storage above the two persistent tracks.
static int cacheFx(int count, bool normalize) {
  if (!fxValid(count) || !source.frames()) return 0;
  temporary = {};
  processed = {};
  if (!count) return 1;
  processed = source;
  if (ebl::fx::apply(processed, fxRows, count, reportProgress, normalize)) return 1;
  processed = {};
  return 0;
}
EXPORT(cacheSourceFx) int cacheSourceFx(int count) { return cacheFx(count, true); }
EXPORT(cacheSourceFxHeadroom) int cacheSourceFxHeadroom(int count) { return cacheFx(count, false); }
EXPORT(render) const ebl_stats *render() {
  temporary = {};
  temporary = ebl::render(feed(), settings(), reportProgress);
  ebl::analyze(temporary, stats);
  return &stats;
}
// Convert the active feed, then master at the destination rate so the limiter
// sees the converted samples. Keep the preview source and parameters intact.
EXPORT(renderConverted) int renderConverted(double rate, int frameLimit) {
  temporary = {};
  if (!source.frames() || !(rate >= 8000 && rate <= 384000) || frameLimit < 1 ||
      std::llround(source.frames() * (rate / source.sampleRate)) > frameLimit) return 0;
  const ebl::Progress progress(reportProgress);
  auto converted = ebl::resample(feed(), rate, progress.range(0, .32));
  if (!converted.frames()) return 0;
  temporary = ebl::render(converted, settings(), progress.range(.32, 1));
  return int(temporary.frames());
}
EXPORT(match) const char *match(double amount) {
  ebl::sanitize(temporary);
  ebl_settings s = settings();
  std::string error{};
  if (!ebl::matchReference(feed(), temporary, s, amount, error, reportProgress)) return error;
  values[10] = s.match_enabled;
  values[11] = s.match_trim_db;
  values[12] = s.match_width;
  for (int i = 0; i < EBL_MATCH_BANDS; ++i) values[controls + i] = s.match_gains_db[i];
  return nullptr;
}
EXPORT(releaseScratch) void releaseScratch() { temporary = {}; }

// Same tonal-only response as ebl_profile_curve. The host may call this
// before a source is loaded, independently of the audio Worker's queue.
namespace { double frequencies[2048]; }
EXPORT(curveBuffer) double *curveBuffer() { return frequencies; }
EXPORT(curve) void curve(double rate, unsigned n) {
  if (n > 2048 || !(rate >= 8000 && rate <= 384000)) return;
  const auto s = settings();
  const auto p = ebl::paramsForIntensity(ebl::profiles()[s.profile], s.intensity);
  const auto filters = ebl::toneFilters(s, p, rate);
  for (unsigned i = 0; i < n; ++i) {
    double db = 0;
    for (const auto &c : filters)
      db += c.magnitudeDb(std::min(frequencies[i], rate * 0.49), rate);
    frequencies[i] = db;
  }
}
