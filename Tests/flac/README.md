# FLAC implementation and verification

The codec uses the native FLAC stream layout described in [RFC 9639](https://www.rfc-editor.org/rfc/rfc9639.html). The Apple and WebAssembly targets compile the same C++ reader and writer. FFmpeg and FFprobe are test tools only.

## Native interface

Include `effbandlab_flac.h` for `ebl_flac_write` or `ebl_flac_write_planar`. Both write stereo 24-bit audio at the input rate, return zero on success and preserve the original destination on failure. The native writer creates a temporary file beside the destination and renames it after the final flush. It processes at most 4,096 samples per channel in a block, including short final blocks.

Quantization matches the app's 24-bit WAV writer. It clamps to signed 24-bit range and applies deterministic triangular dither, which can introduce one least-significant bit of noise on digital silence. FLAC losslessly represents those integers. Repeated export of a decoded file applies dither again.

Include `effbandlab_flac_reader.h` for `ebl_flac_read`. Pass a positive frame budget for the device. Check the returned handle and free it with `ebl_audio_free`. The optional progress callback can cancel before decoding or after each frame. The reader duplicates mono into both float channels and reports the original channel count separately. Run both import and export off the audio thread.

## Scope

- Native streams beginning with the FLAC signature, one or two channels, integer rates from 8,000 to 384,000 Hz and 4–32 bits per sample. Audio enters the engine as Float32. Its precision limits apply to inputs wider than 24 bits.
- Constant, verbatim, fixed and linear prediction, both Rice parameter widths, escaped residuals, wasted bits and the four stereo channel assignments.
- Header CRC-8 and frame CRC-16 checks, frame sequence validation, channel and sample bounds, exact declared lengths and cancellation. The writer leaves the optional stream MD5 unset. The reader skips the MD5 and non-audio metadata. A stream without a declared length can end on any complete final frame.
- Limits include 64 MiB for metadata, 4,096 additional metadata blocks, 2 MiB per coded frame and 1,048,576 zero bits per unary value. Total input is bounded by 66 MiB plus twelve bytes per allowed sample frame. The caller's decoded frame limit is capped at the engine maximum of 345,600,000. These bounds can exclude unusually large or inefficiently coded streams. The reader rejects wrapped streams, prefixes and trailing tags.

## Tests

Run `python3 Tests/flac/roundtrip.py` from the project root with Python 3, a C++20 compiler, FFmpeg and FFprobe. All fixtures are local synthetic signals and temporary files.

The suite checks exports against the exact PCM bytes of the 24-bit WAV writer, verifies the FLAC checksums independently and compares decoded samples with FFmpeg. It covers short files, final blocks of one sample, long frame counters, unusual sample rates, silence, clipping, noise and all stereo assignments. It also checks independent FFmpeg-generated mono and stereo streams, variable blocking, unknown length, escaped residuals, 33-bit side channels, limits, failed writes, cancellation and malformed or truncated files. Run `node Web/tests/verify.mjs` for native-to-worker parity.
