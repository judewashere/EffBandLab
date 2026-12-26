#ifndef EFFBANDLAB_FLAC_H
#define EFFBANDLAB_FLAC_H
#include "effbandlab.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Stereo, 24-bit signed FLAC with the same deterministic TPDF quantization
 * as ebl_wav_write(..., 24, ...). No sample-rate conversion. The rate must
 * be an integer from 8,000 to 384,000 Hz. Both functions return 0 on success
 * or 1 on failure and write a message when err and err_len are provided.
 * Use off the audio thread. The caller owns the input throughout the call. */
int32_t ebl_flac_write(const ebl_audio *audio, const char *path, char *err, int32_t err_len);
int32_t ebl_flac_write_planar(const float *left, const float *right, int64_t frames,
                             double sample_rate, const char *path, char *err, int32_t err_len);

#ifdef __cplusplus
}
#endif
#endif
