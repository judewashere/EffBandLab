/* EffBandLab mastering engine: C interface used by the macOS app.
 * The C++ classes behind it live in ../src. */
#ifndef EFFBANDLAB_H
#define EFFBANDLAB_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define EBL_MATCH_BANDS 9
#define EBL_SPECTRUM_BANDS 31

typedef struct ebl_audio ebl_audio;
typedef struct ebl_player ebl_player;
typedef struct ebl_recorder ebl_recorder;
typedef struct ebl_live ebl_live;

/* MP3 Xing/Info metadata. packet_count excludes the metadata frame. A
 * positive pcm_frames is the gapless length, in frames per channel. The
 * delay is the encoder delay only, without synthesis decoder latency. */
typedef struct {
  int64_t pcm_frames, packet_count;
  int32_t sample_rate, samples_per_packet;
  int32_t delay, padding;
  int32_t truncated;
} ebl_mp3_metadata;

/* Returns 1 for validated metadata, including a confirmed short file.
 * Missing, ambiguous or unsupported metadata returns 0 with a zeroed out.
 * Never infer a playback length from unvalidated file size or bitrate. */
int32_t ebl_mp3_inspect(const char *path, ebl_mp3_metadata *out);

/* Returns 1 only when a top-level moov or mdat box in an identified
 * ISO media container explicitly extends past EOF. 0 does not imply
 * decodability or a complete file when the length is unknown. */
int32_t ebl_m4a_is_truncated(const char *path);

typedef struct {
  int32_t profile;            /* 0 .. ebl_profile_count() - 1 */
  double intensity;           /* 0 .. 100. 0 is the light variant, not bypass */
  int32_t auto_gain;          /* derive input gain from the file's peak */
  double input_gain_db;       /* used when auto_gain == 0; -20 .. +20 */
  double low_db, mid_db, high_db; /* -6 .. +6 */
  int32_t eq_bypass;
  int32_t bypass;             /* mastering bypass: output equals input */
  double ceiling_db;          /* true-peak ceiling, -6 .. 0 dBTP */
  int32_t match_enabled;
  double match_gains_db[EBL_MATCH_BANDS];
  double match_trim_db;       /* loudness gain found by reference matching */
  double match_width;         /* side-channel multiplier, 0.7 .. 1.4 */
} ebl_settings;

typedef struct {
  double peak_db, true_peak_db, rms_db;
  double lufs_integrated, lufs_momentary_max, lufs_short_max, lra;
  double crest_db, correlation, side_db;
  double spectrum_db[EBL_SPECTRUM_BANDS];
} ebl_stats;

typedef struct {
  double position_seconds;
  float peak_l_db, peak_r_db;
  float lufs_momentary, lufs_short;
  int32_t playing;
  int32_t has_master;         /* a mastered take covers the playhead */
} ebl_meters;

void ebl_settings_default(ebl_settings *s);

int32_t ebl_profile_count(void);
const char *ebl_profile_name(int32_t i);
const char *ebl_profile_blurb(int32_t i);
/* 1 if the profile was tuned against a measured reference export. */
int32_t ebl_profile_has_reference(int32_t i);
/* Tonal curve (EQ stages only, in dB, without make-up gain) at the given
 * frequencies, for drawing. */
void ebl_profile_curve(int32_t i, const ebl_settings *s, double sample_rate,
                      const double *freqs, double *out_db, int32_t n);

/* Synchronous progress in [0, 1]. Return zero to cancel the operation. */
typedef int32_t (*ebl_progress_fn)(double progress, void *ctx);

/* Audio is stereo float, deinterleaved. The data is copied. */
ebl_audio *ebl_audio_create(const float *left, const float *right, int64_t frames,
                          double sample_rate);
void ebl_audio_free(ebl_audio *a);
int64_t ebl_audio_frames(const ebl_audio *a);
double ebl_audio_sample_rate(const ebl_audio *a);
const float *ebl_audio_channel(const ebl_audio *a, int32_t channel);

/* ---- PCM capture ----
 * Create off the audio thread. Storage is max_frames * channels * 4 bytes,
 * with 1 or 2 channels, 8000..384000 Hz and 1..345600000 frames. Choose a
 * budget that also leaves room for the finished stereo buffer and backing.
 * NULL means invalid configuration or allocation failure. */
ebl_recorder *ebl_recorder_create(double sample_rate, int32_t channels, int64_t max_frames);
/* One tap writer. Both calls copy float32 frames without allocating,
 * waiting or overwriting earlier frames. A partial return means capacity
 * was reached. Mono reads only left. Stereo requires both planes or LRLR.
 * Nonfinite samples become silence and finite samples retain headroom to
 * +/-64. The caller owns each input buffer through the end of this call. */
int32_t ebl_recorder_push_planar(ebl_recorder *r, const float *left, const float *right,
                                 int32_t frames);
int32_t ebl_recorder_push_interleaved(ebl_recorder *r, const float *samples, int32_t frames);
/* These queries are safe while recording. Peak values are linear sample
 * amplitudes across both channels for this take and the last accepted block. */
int64_t ebl_recorder_frames(const ebl_recorder *r);
int64_t ebl_recorder_capacity(const ebl_recorder *r);
int32_t ebl_recorder_channels(const ebl_recorder *r);
double ebl_recorder_sample_rate(const ebl_recorder *r);
float ebl_recorder_peak(const ebl_recorder *r);
float ebl_recorder_block_peak(const ebl_recorder *r);
/* Stop the tap and wait for its callbacks before reset, finish or free.
 * Reset discards the current take and reuses the allocated storage. Finish
 * returns independently owned stereo PCM (mono duplicated), then resets.
 * NULL on empty input or allocation failure leaves the take intact. */
void ebl_recorder_reset(ebl_recorder *r);
ebl_audio *ebl_recorder_finish(ebl_recorder *r);
void ebl_recorder_free(ebl_recorder *r);

/* Offline overdub. Both inputs stay unchanged. Convert the take to the
 * backing rate, then place it at offset_frames in backing frames. Negative
 * offsets trim the take's start. The absolute offset and output length
 * must each be at most 345600000 frames. Linear gains are in [0,16].
 * The mix retains headroom to +/-64 without normalization or limiting.
 * duration_frames == 0 keeps the full timeline. Positive durations trim
 * or pad with silence to that exact length. Returns owned stereo PCM or
 * NULL on invalid arguments, failure or cancellation. */
ebl_audio *ebl_recorder_mix(const ebl_audio *backing, const ebl_audio *take,
                            int64_t offset_frames, double backing_gain, double take_gain,
                            int64_t duration_frames, ebl_progress_fn progress, void *ctx);

/* Ordered stereo inserts. Each enabled row is 12 doubles, laid out as
 * [opcode, v1...v9, wet, dry]. Unused slots are zero. Wet/dry are linear.
 * See validation/fx.md for the exact units, defaults and accepted ranges.
 * A count of zero is a valid pass-through, including a NULL stages pointer. */
#define EBL_FX_MAX_STAGES 20
#define EBL_FX_STRIDE 12
int32_t ebl_fx_valid(const double *stages, int32_t count);
/* Returns an independently owned immutable handle on success. Neither
 * source nor settings change on failure or cancellation (NULL result). */
ebl_audio *ebl_apply_fx(const ebl_audio *audio, const double *stages, int32_t count,
                        ebl_progress_fn progress, void *ctx);
/* Same as ebl_apply_fx, retaining peaks above unity for further processing.
 * Use before layer gains and mastering. No final whole-file normalization. */
ebl_audio *ebl_apply_fx_headroom(const ebl_audio *audio, const double *stages, int32_t count,
                                 ebl_progress_fn progress, void *ctx);

/* ---- live stereo inserts and mastering ----
 * Up to two ordered racks, each using the same 12-double rows as offline.
 * Flatten the active rows into one sequence. NULL master or master->bypass
 * disables mastering after the inserts. Resolve input gain beforehand,
 * including when using automatic gain. Valid range is -20..+20 dB.
 * Creation and destruction belong off the audio thread. The processor
 * copies settings and parameters and owns its history. */
#define EBL_LIVE_MAX_STAGES (2 * EBL_FX_MAX_STAGES)
#define EBL_LIVE_MAX_FRAMES 2048
ebl_live *ebl_live_create(double sample_rate, const double *stages, int32_t count,
                          const ebl_settings *master, double resolved_gain_db);
void ebl_live_free(ebl_live *live);
/* One caller at a time. Two distinct, nonoverlapping float32 buffers.
 * Returns 1 on success, 0 for invalid pointers or frame counts.
 * Process 1..2048 frames at a time, without allocating, waiting or locking.
 * At the end of a stream, send zero input to flush latency and tails. */
int32_t ebl_live_process(ebl_live *live, float *left, float *right, int32_t frames);
/* For finite clips, input_remaining = clip_frames - current_input_frame.
 * Continue counting into negative values while draining the latency.
 * Each insert discards its own tail at the compensated clip boundary. */
int32_t ebl_live_process_finite(ebl_live *live, float *left, float *right,
                                int32_t frames, int32_t input_remaining);
int32_t ebl_live_latency(const ebl_live *live);
/* Change compatible controls at block boundaries, retaining delay lines.
 * A zero return leaves the active program unchanged. Prepare a replacement
 * off the audio thread when changing topology or latency. */
int32_t ebl_live_update(ebl_live *live, const double *stages, int32_t count,
                        const ebl_settings *master, double resolved_gain_db);
void ebl_live_reset(ebl_live *live);

ebl_audio *ebl_audio_resample(const ebl_audio *a, double sample_rate);
/* Same conversion, with optional monotone progress during filter setup and
 * conversion. Returns NULL on cancellation or failure. Input is unchanged. */
ebl_audio *ebl_audio_resample_with_progress(const ebl_audio *audio, double sample_rate,
                                            ebl_progress_fn progress, void *context);
/* bits: 16 or 24 (PCM, dithered) or 32 (float). Returns 0 on success. */
int32_t ebl_wav_write(const ebl_audio *a, const char *path, int32_t bits,
                     char *err, int32_t err_len);
void ebl_peaks(const ebl_audio *a, int32_t buckets, float *mins, float *maxs);

void ebl_analyze(const ebl_audio *a, ebl_stats *out);
double ebl_auto_gain_db(const ebl_audio *a);

/* Returns NULL on cancellation or failure. */
ebl_audio *ebl_render(const ebl_audio *in, const ebl_settings *s,
                    ebl_progress_fn progress, void *ctx);

/* Fill s->match_* so that `source` moves toward `reference`.
 * amount 0..1. Returns 0 on success. */
int32_t ebl_match(const ebl_audio *source, const ebl_audio *reference,
                 ebl_settings *s, double amount, char *err, int32_t err_len);
/* Same operation with monotone progress. Return 0 from the callback to
 * cancel. Returns 0 on success, 1 on error or 2 on cancellation. Failure
 * and cancellation both leave the previous settings untouched. */
int32_t ebl_match_with_progress(const ebl_audio *source, const ebl_audio *reference,
                               ebl_settings *s, double amount, char *err, int32_t err_len,
                               ebl_progress_fn progress, void *ctx);

/* ---- preview player ---- */
ebl_player *ebl_player_create(void);
/* Stop the render callback and wait for background jobs before freeing. */
void ebl_player_free(ebl_player *p);
/* Retains both immutable channels independently of the caller's handle.
 * Returns 1 on success. On failure the previous source remains intact.
 * Use the source sample rate for playback. */
int32_t ebl_player_try_set_source(ebl_player *p, const ebl_audio *a);
void ebl_player_set_source(ebl_player *p, const ebl_audio *a);
/* One audio thread only. Never allocates, locks or blocks. */
void ebl_player_render(ebl_player *p, float *left, float *right, int32_t frames);
/* Same callback, also returning its zero-based source start frame. When
 * non-NULL, advanced receives the audible frame count, zero while paused,
 * priming or unavailable. Looping callbacks may span multiple wraps. */
int64_t ebl_player_render_timed(ebl_player *p, float *left, float *right, int32_t frames,
                               int32_t *advanced);
/* Control thread. Live seeks and restarts prime compensated inserts here.
 * Callbacks during the handoff or extended warmup return silence without
 * advancing past the requested frame. */
void ebl_player_set_playing(ebl_player *p, int32_t playing);
void ebl_player_seek(ebl_player *p, double seconds);
void ebl_player_set_original(ebl_player *p, int32_t listen_original);
void ebl_player_set_loop(ebl_player *p, int32_t loop);
void ebl_player_set_level_match(ebl_player *p, int32_t on);
void ebl_player_meters(ebl_player *p, ebl_meters *out);
/* Control thread. Publish a live program for this player's current dry
 * source. The live master takes priority over background renders. Calls to
 * master_from still supply statistics, level matching and waveform data.
 * Returns 1 on success. A rejected program leaves the previous one intact.
 * Source replacement or clear_live returns to rendered playback. */
int32_t ebl_player_set_live(ebl_player *p, const double *stages, int32_t count,
                            const ebl_settings *master, double resolved_gain_db);
#define EBL_MAX_LAYERS 8
/* Immutable project-rate stereo clip and editable insert chain. Offset is
 * nonnegative in project frames. Gain is linear [0,16]. Pan is stereo
 * balance [-1,1], center preserves both channels. Mute wins over solo.
 * Use a stable nonzero unique id, or 0 for index-based identity. */
typedef struct {
  const ebl_audio *audio;
  int64_t offset_frames;
  double gain;
  double pan;
  int32_t mute;
  int32_t solo;
  const double *stages;
  int32_t count;
  uint64_t id;
} ebl_layer;
/* Control thread. Publish 1…8 layers that fit the current timeline.
 * Retains the audio, copies settings, accepts at most 20 inserts per
 * layer and 20 on the summed master. Original plays the layer mix with
 * layer inserts, before any master processing. Returns 0 on failure. */
int32_t ebl_player_set_layers(ebl_player *p, const ebl_layer *layers, int32_t layer_count,
                              const double *master_stages, int32_t master_count,
                              const ebl_settings *master, double resolved_gain_db);
/* Same sum as the layered player's Original feed. No normalization,
 * master FX or profile. The caller owns the resulting audio. */
ebl_audio *ebl_mix_layers(const ebl_layer *layers, int32_t layer_count, double sample_rate,
                          int64_t frames, ebl_progress_fn progress, void *context);
void ebl_player_clear_live(ebl_player *p);
int32_t ebl_player_live_latency(const ebl_player *p);
/* Call on the control thread before ebl_player_master. Supersedes older jobs. */
uint64_t ebl_player_request(ebl_player *p);
/* Background thread. Renders `s` and publishes it for playback.
 * Returns 1 when finished, 0 if a newer request replaced it. */
int32_t ebl_player_master(ebl_player *p, const ebl_settings *s, uint64_t request,
                         ebl_stats *stats_out, int32_t buckets, float *mins,
                         float *maxs);
/* A non-NULL input replaces the mastering feed only. It must match the
 * retained source's rate and duration. Original playback and level matching
 * use the retained dry source. The input need only live through this call. */
int32_t ebl_player_master_from(ebl_player *p, const ebl_audio *input, const ebl_settings *s,
                              uint64_t request, ebl_stats *stats_out, int32_t buckets,
                              float *mins, float *maxs);
/* Like master_from, with a separate pre-master mix for level matching.
 * Both inputs must have the retained source's rate and duration. */
int32_t ebl_player_master_with_mix(ebl_player *p, const ebl_audio *input, const ebl_audio *mix,
                                  const ebl_settings *s, uint64_t request, ebl_stats *stats_out,
                                  int32_t buckets, float *mins, float *maxs);

#ifdef __cplusplus
}
#endif
#endif
