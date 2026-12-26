#include "../include/effbandlab.h"

#include "analysis.hpp"
#include "engine.hpp"
#include "fx.hpp"
#include "layers.hpp"
#include "match.hpp"
#include "player.hpp"
#include "recorder.hpp"

#include <cstring>
#include <memory>
#include <new>

// A player and the caller may keep independent handles on the same decoded
// samples. No shared_ptr operations happen on the render thread.
struct ebl_audio {
  std::shared_ptr<const ebl::Audio> data;
};
struct ebl_player {
  ebl::Player player;
};
struct ebl_live {
  ebl::Live stream;
};

namespace {
void report(const char *message, char *err, int32_t len) {
  if (err && len > 0) {
    std::strncpy(err, message, static_cast<size_t>(len - 1));
    err[len - 1] = 0;
  }
}
ebl_audio *wrap(ebl::Audio &&a) {
  if (a.frames() == 0) return nullptr;
  return new ebl_audio{std::make_shared<const ebl::Audio>(std::move(a))};
}
std::shared_ptr<const ebl::Audio> retainLayer(const ebl_audio *audio) { return audio->data; }
} // namespace

ebl_audio *ebl::takeAudio(Audio &&audio) noexcept {
  if (audio.frames() <= 0 || audio.frames() > kMaxFrames || audio.l.size() != audio.r.size() ||
      !(audio.sampleRate >= 8000 && audio.sampleRate <= 384000)) return nullptr;
  try {
    sanitize(audio);
    return wrap(std::move(audio));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}

extern "C" {

void ebl_settings_default(ebl_settings *s) {
  if (!s) return;
  *s = ebl_settings{};
  s->profile = 0;
  s->intensity = 50;
  s->auto_gain = 1;
  s->input_gain_db = -4.5;
  s->ceiling_db = -1.0;
  s->match_width = 1;
}

int32_t ebl_profile_count(void) {
  try {
    return static_cast<int32_t>(ebl::profiles().size());
  } catch (const std::bad_alloc &) {
    return 0;
  }
}

static const ebl::Profile *profileAt(int32_t i) {
  if (i < 0 || i >= ebl_profile_count()) return nullptr;
  return &ebl::profiles()[static_cast<size_t>(i)];
}
const char *ebl_profile_name(int32_t i) { const auto *p = profileAt(i); return p ? p->name : ""; }
const char *ebl_profile_blurb(int32_t i) { const auto *p = profileAt(i); return p ? p->blurb : ""; }
int32_t ebl_profile_has_reference(int32_t i) {
  const auto *p = profileAt(i);
  return p && p->hasReference ? 1 : 0;
}

void ebl_profile_curve(int32_t i, const ebl_settings *s, double sr, const double *freqs,
                      double *out_db, int32_t n) {
  if (!out_db || n <= 0) return;
  if (!freqs || !s || !(sr >= 8000 && sr <= 384000)) {
    std::fill_n(out_db, n, 0.);
    return;
  }
  try {
    ebl_settings settings = ebl::checked(*s);
    if (profileAt(i)) settings.profile = i;
    const auto params = ebl::paramsForIntensity(ebl::profiles()[settings.profile], settings.intensity);
    const auto filters = ebl::toneFilters(settings, params, sr);
    for (int32_t k = 0; k < n; ++k) {
      double db = 0;
      if (std::isfinite(freqs[k]) && freqs[k] >= 0)
        for (const auto &c : filters) db += c.magnitudeDb(std::min(freqs[k], sr * 0.49), sr);
      out_db[k] = db;
    }
  } catch (const std::bad_alloc &) {
    std::fill_n(out_db, n, 0.);
  }
}

ebl_audio *ebl_audio_create(const float *left, const float *right, int64_t frames, double sr) {
  if (!left || !right || frames <= 0 || frames > ebl::kMaxFrames || !(sr >= 8000 && sr <= 384000))
    return nullptr;
  try {
    ebl::Audio a;
    a.sampleRate = sr;
    a.l.assign(left, left + frames);
    a.r.assign(right, right + frames);
    return ebl::takeAudio(std::move(a));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
void ebl_audio_free(ebl_audio *a) { delete a; }
int64_t ebl_audio_frames(const ebl_audio *a) { return a ? a->data->frames() : 0; }
double ebl_audio_sample_rate(const ebl_audio *a) { return a ? a->data->sampleRate : 0; }
const float *ebl_audio_channel(const ebl_audio *a, int32_t channel) {
  if (!a || channel < 0 || channel > 1) return nullptr;
  return channel == 0 ? a->data->l.data() : a->data->r.data();
}

ebl_recorder *ebl_recorder_create(double rate, int32_t channels, int64_t maxFrames) {
  if (!(rate >= 8000 && rate <= 384000) || (channels != 1 && channels != 2) ||
      maxFrames <= 0 || maxFrames > ebl::kMaxFrames) return nullptr;
  try {
    return new ebl_recorder(rate, channels, maxFrames);
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
int32_t ebl_recorder_push_planar(ebl_recorder *r, const float *left, const float *right,
                                 int32_t frames) {
  return r ? r->push(left, right, frames, false) : 0;
}
int32_t ebl_recorder_push_interleaved(ebl_recorder *r, const float *samples, int32_t frames) {
  return r ? r->push(samples, nullptr, frames, true) : 0;
}
int64_t ebl_recorder_frames(const ebl_recorder *r) {
  return r ? r->frames.load(std::memory_order_acquire) : 0;
}
int64_t ebl_recorder_capacity(const ebl_recorder *r) { return r ? r->capacity : 0; }
int32_t ebl_recorder_channels(const ebl_recorder *r) { return r ? r->channels : 0; }
double ebl_recorder_sample_rate(const ebl_recorder *r) { return r ? r->sampleRate : 0; }
float ebl_recorder_peak(const ebl_recorder *r) {
  return r ? r->peak.load(std::memory_order_relaxed) : 0;
}
float ebl_recorder_block_peak(const ebl_recorder *r) {
  return r ? r->blockPeak.load(std::memory_order_relaxed) : 0;
}
void ebl_recorder_reset(ebl_recorder *r) { if (r) r->reset(); }
ebl_audio *ebl_recorder_finish(ebl_recorder *r) {
  if (!r) return nullptr;
  try {
    auto *result = wrap(r->snapshot());
    if (result) r->reset();
    return result;
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
void ebl_recorder_free(ebl_recorder *r) { delete r; }
ebl_audio *ebl_recorder_mix(const ebl_audio *backing, const ebl_audio *take,
                            int64_t offset, double backingGain, double takeGain,
                            int64_t duration, ebl_progress_fn progress, void *ctx) {
  if (!backing || !take) return nullptr;
  try {
    ebl::Progress report;
    if (progress) report = [=](double fraction) { return progress(fraction, ctx) != 0; };
    return wrap(ebl::mixRecording(*backing->data, *take->data, offset, backingGain,
                                  takeGain, duration, report));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}

int32_t ebl_fx_valid(const double *stages, int32_t count) {
  return ebl::fx::valid(stages, count) ? 1 : 0;
}
ebl_live *ebl_live_create(double rate, const double *rows, int32_t count,
                          const ebl_settings *master, double gain) {
  try {
    auto live = std::make_unique<ebl_live>();
    if (!live->stream.prepare(rate, rows, count, master, gain)) return nullptr;
    return live.release();
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
void ebl_live_free(ebl_live *live) { delete live; }
int32_t ebl_live_process(ebl_live *live, float *left, float *right, int32_t frames) {
  return live && live->stream.process(left, right, frames);
}
int32_t ebl_live_process_finite(ebl_live *live, float *left, float *right, int32_t frames,
                                int32_t remaining) {
  return live && live->stream.process(left, right, frames, remaining);
}
int32_t ebl_live_latency(const ebl_live *live) { return live ? live->stream.latency() : 0; }
int32_t ebl_live_update(ebl_live *live, const double *rows, int32_t count,
                        const ebl_settings *master, double gain) {
  return live && live->stream.update(rows, count, master, gain);
}
void ebl_live_reset(ebl_live *live) { if (live) live->stream.reset(); }
static ebl_audio *applyFx(const ebl_audio *audio, const double *stages, int32_t count,
                          ebl_progress_fn progress, void *ctx, bool normalize) {
  if (!audio || !ebl::fx::valid(stages, count)) return nullptr;
  try {
    if (progress && !progress(0, ctx)) return nullptr;
    if (!count) {
      if (progress && !progress(1, ctx)) return nullptr;
      return new ebl_audio{audio->data};
    }
    ebl::Audio output;
    output.sampleRate = audio->data->sampleRate;
    const auto n = audio->data->l.size();
    output.l.reserve(n);
    output.r.reserve(n);
    for (size_t at = 0; at < n; at += 65536) {
      const size_t end = std::min(n, at + 65536);
      output.l.insert(output.l.end(), audio->data->l.data() + at, audio->data->l.data() + end);
      output.r.insert(output.r.end(), audio->data->r.data() + at, audio->data->r.data() + end);
      if (progress && !progress(.04 * double(end) / n, ctx)) return nullptr;
    }
    ebl::Progress callback;
    if (progress) callback = [=](double v) { return progress(v, ctx) != 0; };
    if (!ebl::fx::apply(output, stages, count, callback.range(.04, 1), normalize)) return nullptr;
    return wrap(std::move(output));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
ebl_audio *ebl_apply_fx(const ebl_audio *audio, const double *stages, int32_t count,
                        ebl_progress_fn progress, void *ctx) {
  return applyFx(audio, stages, count, progress, ctx, true);
}
ebl_audio *ebl_apply_fx_headroom(const ebl_audio *audio, const double *stages, int32_t count,
                                 ebl_progress_fn progress, void *ctx) {
  return applyFx(audio, stages, count, progress, ctx, false);
}
ebl_audio *ebl_audio_resample(const ebl_audio *a, double sr) {
  return ebl_audio_resample_with_progress(a, sr, nullptr, nullptr);
}
ebl_audio *ebl_audio_resample_with_progress(const ebl_audio *a, double sr,
                                            ebl_progress_fn progress, void *ctx) {
  if (!a || !(sr >= 8000 && sr <= 384000)) return nullptr;
  try {
    if (sr == a->data->sampleRate) {
      if (progress && (!progress(0, ctx) || !progress(1, ctx))) return nullptr;
      return new ebl_audio{a->data};
    }
    ebl::Progress callback;
    if (progress) callback = [=](double fraction) { return progress(fraction, ctx) != 0; };
    return wrap(ebl::resample(*a->data, sr, callback));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
int32_t ebl_wav_write(const ebl_audio *a, const char *path, int32_t bits, char *err, int32_t len) {
  if (!a || !path) { report("Nothing to write.", err, len); return 1; }
  try {
    std::string message;
    if (ebl::writeWav(path, *a->data, bits, message)) return 0;
    report(message.c_str(), err, len);
  } catch (const std::bad_alloc &) {
    report("Not enough memory to write this track.", err, len);
  }
  return 1;
}

void ebl_peaks(const ebl_audio *a, int32_t buckets, float *mins, float *maxs) {
  if (a && buckets > 0 && mins && maxs)
    ebl::computePeaks(a->data->l, a->data->r, buckets, mins, maxs);
}

void ebl_analyze(const ebl_audio *a, ebl_stats *out) {
  if (!a || !out) return;
  try {
    ebl::analyze(*a->data, *out);
  } catch (const std::bad_alloc &) {
    *out = {};
    out->peak_db = out->true_peak_db = out->rms_db = -240;
    out->lufs_integrated = out->lufs_momentary_max = out->lufs_short_max = -120;
    out->side_db = -120;
    std::fill_n(out->spectrum_db, EBL_SPECTRUM_BANDS, -200.);
  }
}
double ebl_auto_gain_db(const ebl_audio *a) {
  return a ? ebl::autoInputGainDb(ebl::samplePeak(*a->data)) : -4.5;
}

ebl_audio *ebl_render(const ebl_audio *in, const ebl_settings *s, ebl_progress_fn progress, void *ctx) {
  if (!in || !s) return nullptr;
  try {
    ebl::Progress callback;
    if (progress) callback = [=](double p) { return progress(p, ctx) != 0; };
    return wrap(ebl::render(*in->data, *s, callback));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}

int32_t ebl_match(const ebl_audio *source, const ebl_audio *reference, ebl_settings *s, double amount,
                 char *err, int32_t len) {
  return ebl_match_with_progress(source, reference, s, amount, err, len, nullptr, nullptr);
}
int32_t ebl_match_with_progress(const ebl_audio *source, const ebl_audio *reference,
                                ebl_settings *s, double amount, char *err, int32_t len,
                                ebl_progress_fn progress, void *ctx) {
  if (!source || !reference || !s) { report("Load a track and a reference first.", err, len); return 1; }
  try {
    bool stopped = false;
    ebl::Progress callback;
    if (progress) callback = [&](double p) {
      stopped = progress(p, ctx) == 0;
      return !stopped;
    };
    std::string message;
    if (ebl::matchReference(*source->data, *reference->data, *s, amount, message, callback)) return 0;
    report(message.c_str(), err, len);
    if (stopped) return 2;
  } catch (const std::bad_alloc &) {
    report("Not enough memory to compare these tracks.", err, len);
  }
  return 1;
}

ebl_player *ebl_player_create(void) { return new (std::nothrow) ebl_player(); }
void ebl_player_free(ebl_player *p) { delete p; }
int32_t ebl_player_try_set_source(ebl_player *p, const ebl_audio *a) {
  if (!p || !a) return 0;
  try {
    p->player.setSource(a->data);
    return 1;
  } catch (const std::bad_alloc &) {
    return 0;
  }
}
void ebl_player_set_source(ebl_player *p, const ebl_audio *a) {
  (void)ebl_player_try_set_source(p, a);
}
void ebl_player_render(ebl_player *p, float *l, float *r, int32_t n) {
  (void)ebl_player_render_timed(p, l, r, n, nullptr);
}
int64_t ebl_player_render_timed(ebl_player *p, float *l, float *r, int32_t n, int32_t *advanced) {
  if (p) return p->player.render(l, r, n, advanced);
  if (advanced) *advanced = 0;
  if (l && r && n > 0) {
    std::fill_n(l, n, 0.f);
    std::fill_n(r, n, 0.f);
  }
  return 0;
}
void ebl_player_set_playing(ebl_player *p, int32_t v) { if (p) p->player.setPlaying(v != 0); }
void ebl_player_seek(ebl_player *p, double s) { if (p) p->player.seek(s); }
void ebl_player_set_original(ebl_player *p, int32_t v) { if (p) p->player.setOriginal(v != 0); }
void ebl_player_set_loop(ebl_player *p, int32_t v) { if (p) p->player.setLoop(v != 0); }
void ebl_player_set_level_match(ebl_player *p, int32_t v) { if (p) p->player.setLevelMatch(v != 0); }
int32_t ebl_player_set_layers(ebl_player *p, const ebl_layer *layers, int32_t layer_count,
                              const double *rows, int32_t count,
                              const ebl_settings *master, double gain) {
  if (!p) return 0;
  try {
    ebl::LayerPlan plan;
    return plan.capture(layers, layer_count, retainLayer) &&
           p->player.setLive(rows, count, master, gain, &plan);
  } catch (const std::bad_alloc &) {
    return 0;
  }
}
ebl_audio *ebl_mix_layers(const ebl_layer *layers, int32_t layer_count, double rate,
                          int64_t frames, ebl_progress_fn progress, void *context) {
  try {
    ebl::LayerPlan plan;
    if (!plan.capture(layers, layer_count, retainLayer)) return nullptr;
    return wrap(ebl::mixLayers(plan, rate, frames, progress, context));
  } catch (const std::bad_alloc &) {
    return nullptr;
  }
}
void ebl_player_meters(ebl_player *p, ebl_meters *out) { if (p && out) p->player.meters(*out); }
int32_t ebl_player_set_live(ebl_player *p, const double *rows, int32_t count,
                            const ebl_settings *master, double gain) {
  if (!p) return 0;
  try {
    return p->player.setLive(rows, count, master, gain);
  } catch (const std::bad_alloc &) {
    return 0;
  }
}
void ebl_player_clear_live(ebl_player *p) { if (p) p->player.clearLive(); }
int32_t ebl_player_live_latency(const ebl_player *p) { return p ? p->player.liveLatency() : 0; }
uint64_t ebl_player_request(ebl_player *p) { return p ? p->player.request() : 0; }
int32_t ebl_player_master(ebl_player *p, const ebl_settings *s, uint64_t request, ebl_stats *stats,
                         int32_t buckets, float *mins, float *maxs) {
  return ebl_player_master_from(p, nullptr, s, request, stats, buckets, mins, maxs);
}
int32_t ebl_player_master_from(ebl_player *p, const ebl_audio *input, const ebl_settings *s,
                              uint64_t request, ebl_stats *stats, int32_t buckets,
                              float *mins, float *maxs) {
  if (!p || !s) return 0;
  try {
    return p->player.master(*s, request, stats, buckets, mins, maxs,
                            input ? input->data.get() : nullptr) ? 1 : 0;
  } catch (const std::bad_alloc &) {
    return 0;
  }
}
int32_t ebl_player_master_with_mix(ebl_player *p, const ebl_audio *input, const ebl_audio *mix,
                                  const ebl_settings *s, uint64_t request, ebl_stats *stats,
                                  int32_t buckets, float *mins, float *maxs) {
  if (!p || !input || !mix || !s) return 0;
  try {
    return p->player.master(*s, request, stats, buckets, mins, maxs,
                            input->data.get(), mix->data.get());
  } catch (const std::bad_alloc &) {
    return 0;
  }
}

} // extern "C"
