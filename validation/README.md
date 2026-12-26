# EffBandLab core checks

See [recording checks](recording.md) for microphone capture, resampling, overdubs and callback safety. Run `node validation/check-fx.mjs --sanitizers` for native and WebAssembly effect comparisons. The [studio checks](../docs/VERIFICATION.md) include device discovery, routing, Safari and exported audio.

From the project root, run `validation/check-core.sh all` on a Mac with Clang, Python 3 and FFmpeg with the `ebur128` filter. The script compiles one test binary at a time in a temporary directory and removes the test audio afterward. It uses generated tones, sweeps, transients and seeded noise. No user tracks or network access are needed.

| Command suffix | What runs |
| --- | --- |
| `release` | All 13 C++ test groups with release optimizations, including calls across the C interface |
| `release ceilings matching` | Only the named groups |
| `sanitizers` | AddressSanitizer and UndefinedBehaviorSanitizer on the full suite, then ThreadSanitizer on the three player groups |
| `meters` | Independent FFmpeg measurements with fixture-specific error limits |
| `reference` | Existing lab tool against the unchanged [reference targets](reference-targets.csv) |
| `benchmark` | End-to-end reference matching and rendering of 12-second test buffers |

SwiftPM users can also run `swift run -c release effbandlab-tests` for the 13 groups. The tests use explicit failure checks that remain active in release builds. File tests cover WAV decoding, deterministic PCM dithering, 32-bit float round trips, failed exports and native FLAC round trips against 24-bit WAV. The player tests exercise seeking, pausing, replay, looping, A/B switching, level matching, result cancellation and simultaneous control, rendering and source changes.

## Independent loudness and peak check

The [baseline](meter-before.csv) came from a snapshot of the C++ source taken before these repairs. The [current measurements](meter-after.csv) use the same 18 signals and FFmpeg 9.0.2. Each row measures the rendered file from that version of the engine. The two versions can produce different audio levels. The delta columns subtract the engine reading from FFmpeg's reading of that same file.

| Sample rate | Highest FFmpeg peak before | Highest FFmpeg peak after | Largest absolute loudness difference after | Largest absolute peak difference after |
| --- | ---: | ---: | ---: | ---: |
| 44.1 kHz | +0.620 dBTP | −1.012 dBTP | 0.009 LU | 0.032 dB |
| 48 kHz | +0.580 dBTP | −1.012 dBTP | 0.007 LU | 0.180 dB |
| 96 kHz | +0.867 dBTP | −1.012 dBTP | 0.009 LU | 0.120 dB |

Each four-second stereo fixture uses +8 dB of manual input gain to stress the limiter, a −1 dBTP ceiling, intensity 50 and 32-bit float output. The inputs include white noise, asymmetric impulse clusters, a 1 kHz tone, a 20 Hz to 20 kHz sweep, a quarter-rate tone with a phase offset, and a tone that starts abruptly. These are test settings. For the current files, all 18 FFmpeg readings fell below the requested ceiling.

The engine uses four interpolation phases with a 16-sample window radius and refines local extrema between grid points. It measures the emitted floats with both silent and reflected starts, flushes the ending and applies a single gain to both channels if the peak exceeds the selected ceiling minus 0.01 dB. Bypass preserves the decoded samples. The final gain correction applies to the full offline render and its completed preview. A short preview rendered while settings are changing can differ until the full render replaces it.

The separate `ceilings` group stresses 336 combinations of profiles, sample rates and signals. A direct 32× convolution check on 12 of the 48 kHz cases differed from the production estimate by at most 0.00420 dB. FFmpeg's metadata rounds the linear peak to three decimal places, roughly ±0.005 dB at −1 dBTP. Its sampling grid can miss an extremum found by the refined estimate. The largest difference here was conservative, with the engine reporting the higher peak.

The `meters` command allows at most 0.05 LU integrated discrepancy, 0.25 dB absolute peak discrepancy, 0.01 dB external overshoot including rounding and 0.00001 dB internal overshoot. These tolerances cover these fixtures. Subsequent lossy encoding, external conversion or device processing can change peaks. These local measurements do not certify standards compliance.

To save fresh measurements to a separate file, use `python3 validation/compare-meters.py --check --output /tmp/effbandlab-meters.csv`. The optional `--core` argument accepts another source snapshot's `EffBandLabCore/src` directory. The archived baseline is retained as measurements only.

## Matching and reference data

The [timing sample](match-timings.csv) measures one local Apple Silicon run with release optimizations. The source is deterministic stereo pink noise. Its reference is a quieter, mono sum of the initial Universal master. A full-strength match reduced the fixture's integrated loudness error from about 9 LU to below 0.0001 LU at all three rates. The width adjustment is intentionally bounded. A match can reach the loudness target without reproducing the reference stereo image or spectrum. The timing columns exclude file decoding and user-interface work. The maximum interval between progress polls occurred during the 96 kHz run and was 2.19 ms on that run.

The [calibration CSV](reference-targets.csv) contains 304 numbers from four sets of tone and sweep renders. For each of Universal, Fire, Clarity and Tape, it records gain at 72 frequencies, tone RMS, sweep peak, sweep RMS and integrated loudness. The [lab tool](../Sources/effbandlab-lab/main.cpp) compares those values against the local processor at 50% intensity, fixed −4.5 dB input gain and a −1 dBTP ceiling. The project includes the numeric targets and fitted profiles. It excludes the source render files. This comparison describes only the tested inputs and settings.

The original four measured profiles retained weighted sweep-response RMS differences of 0.06 dB for Universal, 0.24 dB for Fire, 0.09 dB for Clarity and 0.06 dB for Tape at the lab tool's displayed precision. The remaining four profiles have no targets in that CSV. Scalar measurements cannot establish bitwise equivalence with a third-party engine.
