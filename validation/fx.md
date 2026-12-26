# Stereo insert processor

The Apple app and browser use the same [C++ implementation](../Sources/EffBandLabCore/src/fx.hpp). A converted preset describes an ordered set of local effects. The sound of a particular third-party pedal, impulse response or dynamics detector is an approximation. The measurements here compare the local implementations and their stated transfer functions. They do not establish sample equivalence to BandLab.

## Offline processing order

For interactive playback, see [live effects, mastering and transport](live.md). The streaming path preserves history across blocks and reports its latency to the host.

1. Keep the decoded recording as the dry source.
2. Process the enabled effects in file order at the recording's sample rate. Each stage receives the previous stage's stereo output. Empty chains preserve the original samples.
3. Feed the result into mixing or mastering. When comparing a live and offline pass, use the same explicitly resolved input gain and reference settings. For export at another rate, convert the insert output before mastering.

The offline output has two planar float channels, the source rate and exactly the source frame count. Delay and reverb can ring into existing silence. Their tails stop at the end of the clip. Oversampled saturation and the pitch shifter compensate their internal latency.

Each stage mixes `dry × input + wet × processed` with independent linear coefficients. The processor keeps floating-point headroom between effects. The original standalone APIs reduce the entire clip uniformly when the final insert output would exceed 1 in sample magnitude. For subsequent mixing or mastering, `ebl_apply_fx_headroom`, `applyFxHeadroom` and `cacheSourceFxHeadroom` retain peaks above unity. An extreme intermediate boost above 10⁸ receives an emergency uniform reduction before the next stage to prevent float overflow.

## Row format

Each enabled stage is a row of 12 finite doubles, in the order `[opcode, v1, …, v9, wet, dry]`. The integer opcode selects one line below. All unused slots are zero. Each of the last two columns accepts 0 through 2. A full insert conventionally uses wet 1 and dry 0. For a 30% blend, use wet 0.3 and dry 0.7. Bypassed rows stay in a saved preset and are omitted from the buffer sent to the processor.

The following ranges are inclusive. Trim and makeup values are −60…36 dB. EQ gains are −36…36 dB. Thresholds are −120…24 dB. Attack and release are 0…10 **seconds**. Frequency fields are 0…96,000 Hz unless a center frequency is required, in which case the minimum is 5 Hz. Q is 0…30. Biquad design frequencies and Q are bounded to 5 Hz…49% of the actual sample rate and 0.05…30 respectively.

| Opcode | Effect | Used parameter slots in order |
| --- | --- | --- |
| 1 | Gain | Gain −96…36 dB |
| 2 | Three-band EQ | Low, mid and high gains, mid Hz, low Hz, high Hz, mid Q, trim |
| 3 | Graphic EQ | Seven gains at 100, 200, 400, 800, 1600, 3200 and 6400 Hz, trim, Q |
| 4 | Filter | Type integer 1…7, center Hz, EQ gain, Q, trim |
| 5 | Compressor | Threshold, ratio 1…100, attack, release, knee 0…48 dB, makeup |
| 6 | Gate | Threshold, attack, release, closed attenuation 0…120 dB, hold 0…2 seconds |
| 7 | De-esser | Center Hz, threshold, ratio 0 or 1…100, Q |
| 8 | Reverb | RT60 0.05…30 seconds, predelay 0…500 ms, damping Hz, stereo width 0…2, high-pass Hz, room scale 0 or 0.5…2 |
| 9 | Delay | Left 0.1…4000 ms, right 0 or 0.1…4000 ms, feedback −0.98…0.98, crossfeed 0…1, high-pass Hz, low-pass Hz, stereo width 0…2, wet trim |
| 10 | Width | Low and high side multipliers 0…4, crossover Hz |
| 11 | Saturation | Drive −24…48 dB, trim, low-pass Hz, bias −0.5…0.5 |
| 12 | Chorus | Rate 0…20 Hz, depth 0…40 ms, center delay 0…100 ms, feedback −0.95…0.95, phase offset −360…360° |
| 13 | Pitch | Shift −12…12 semitones |
| 14 | Tremolo and auto-pan | Rate 0…20 Hz, depth 0…1, spread 0…360°, mode integer 0 for tremolo or 1 for auto-pan |
| 15 | Lo-fi | Integer depth 1…24 bits, sample hold factor 1…256, including fractions |
| 16 | Phaser | Rate 0…20 Hz, sweep depth 0…1, feedback −0.95…0.95 |

- **EQ** uses low and high shelves with a sweepable mid bell. Zero frequencies select low 120 Hz, mid 1 kHz and high 6 kHz. A zero mid Q selects 0.8. The graphic EQ uses √2 as its default Q and skips fixed centers at or above Nyquist.
- **Filter** types 1 through 7 select peak, low shelf, high shelf, high-pass, low-pass, band-pass and notch. Only peak and shelving filters use EQ gain. Zero Q selects 1/√2.
- **Dynamics** use linked stereo detection. The compressor uses a smoothed RMS detector with user-controlled gain attack and release. The gate opens on either channel. A zero gate range or hold selects 60 dB or 20 ms respectively. The de-esser cuts the detected band with default ratio 6 and Q 1.4 when those slots are zero.
- **Room and delay** use zero cutoff to disable a filter. Reverb uses eight damped feedback lines with an orthogonal mixing matrix and a default room scale of 1. Its RT60 is the nominal low-frequency decay. Delay uses linear fractional interpolation with a minimum of one sample. A right delay of zero uses the left time. Crossfeed 1 starts a ping-pong echo on the left using the stereo average. The filters sit in the feedback path. Wet trim and width affect the returned echoes only.
- **Stereo width** of 1 passes the side component unchanged, while 0 gives mono. Opcode 10 uses only the first multiplier when crossover Hz is zero. Otherwise complementary first-order branches split the side channel.
- **Saturation** uses 4× oversampling, level-compensated tanh waveshaping, DC removal for biased drive and optional tone filtering. Zero low-pass frequency disables the tone filter.
- **Chorus** raises a very short center delay as needed to leave at least one sample at the minimum of the modulation. **Pitch** uses stereo-linked waveform-similarity overlap-add with 40 ms hops and a bounded alignment search. It preserves duration and can color transients or change formants. **Auto-pan** uses equal-power channel gains. Spread sets the starting LFO phase for auto-pan and the inter-channel phase for tremolo. **Lo-fi** uses a symmetric mid-tread quantizer and sample hold. **Phaser** uses six all-pass sections sweeping up to 300…2400 Hz. Blend in dry signal to hear the moving notches.

## Offline interfaces and limits

- The [C interface](../Sources/EffBandLabCore/include/effbandlab.h) accepts 0…20 rows. `ebl_fx_valid` checks the count, pointer, opcode, ranges, finite numbers and unused fields. `ebl_apply_fx` returns an independently owned immutable handle, released with `ebl_audio_free`. Zero stages can use a null row pointer and share the original immutable storage. An invalid program, allocation failure or cancellation returns a null handle. Progress ranges from 0 to 1 and returning 0 from the callback cancels.
- `ebl_player_master_from` accepts a processed source of exactly the original rate and length. A null alternate source selects the ordinary path. Existing settings, C API entry points and mastering profiles are unchanged.
- For standalone [WebAssembly](../Web/engine/bridge.cpp) work, prepare slot 1 with `prepare(1, frames, rate)`, write its two channels, then copy the active rows to a Float64Array at `fxParameters()`. Check `fxValid(count)` and call `applyFx(count)`. Read both channels using fresh views after possible memory growth and call `releaseScratch()`. The optional `resampleScratch(rate, frameLimit)` converts slot 1 and returns the number of frames, or zero on failure. It preserves finite floating-point headroom.
- For a loaded source, `cacheSourceFx(count)` clears scratch storage and creates a separate feed from slot 0. Call it **before** staging a reference in slot 1. Passing zero restores the original feed. Loading a different source also clears the cache. Standalone scratch operations leave both the dry recording and this cache intact.
- Each pass releases its effect history before preparing the next. Even at 384 kHz the longest stereo delay requires at most 24,576,032 bytes of history, independent of stage count. This is additional to the PCM buffers. Native preview can retain the original, a processed feed and a mastered take. The web runtime checks for those buffers, reference PCM and conversion space before allocating.

## Reproduction

Run from the project root using Node and a C++20 compiler. The second command uses full Xcode on this Mac, where the standalone Command Line Tools sanitizer runtime failed to initialize under sandboxing.

```sh
node validation/check-fx.mjs
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer node validation/check-fx.mjs --sanitizers
sh scripts/build-wasm.sh --check
```

The harness compiles a native executable in a new temporary directory. It uses nonmusical tones, noise and impulses. It checks physical filter response, compressor gain, gate timing, stereo phase, delay repeats, reverb decay, pitch, cancellation and A/B playback. It compares the actual WASM build against the native C API at 8, 22.05, 44.1, 48, 96 and 384 kHz and at short block boundaries, with a tolerance of 10⁻⁶ full scale. The converter and compiled DSP also validate 9,024 mutated parameter rows independently.

The release run covered 139 cases and 9,633,946 channel samples with a maximum absolute difference of 1.49 × 10⁻⁸. The one-second undamped reverb test decayed 29.404 dB over 500 ms. Zero-crossing counts for a 440 Hz diagnostic at −12, −5, +7 and +12 semitones gave 220, 330, 660 and 880 Hz over an 800 ms observation window.
