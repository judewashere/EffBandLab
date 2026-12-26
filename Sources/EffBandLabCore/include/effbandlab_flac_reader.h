#ifndef EFFBANDLAB_FLAC_READER_H
#define EFFBANDLAB_FLAC_READER_H
#include "effbandlab.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Decode a native .flac file (mono or stereo, 8–384 kHz) off the audio
 * thread. max_frames must be positive. On success, channels receives the
 * original channel count and the returned stereo handle is owned by the
 * caller. Release it using ebl_audio_free. A null return indicates an error
 * or cancellation. Progress, ctx, channels and the error buffer are optional.
 * A progress callback can cancel a decode by returning zero. */
ebl_audio *ebl_flac_read(const char *path, int64_t max_frames, int32_t *channels,
                         ebl_progress_fn progress, void *ctx, char *err, int32_t err_len);

#ifdef __cplusplus
}
#endif
#endif
