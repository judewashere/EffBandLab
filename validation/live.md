# Live effects, mastering and transport

Both native and WebAssembly builds compile [the same stateful processor](../Sources/EffBandLabCore/src/live.hpp). The sixteen [effect types and row formats](fx.md) are shared with offline rendering. Each processor owns one stereo stream, two optional mastering banks for profile transitions and all filter, delay and modulation history. Input buffers belong to the caller.

## Running the checks

From the root of the source tree, use a C++20 compiler and Node.js. The main check uses the included WebAssembly module. It compiles the native reference into a temporary directory, compares both implementations, then removes the temporary files. No microphone, real project or network is involved.

```sh
node validation/check-live.mjs
sh validation/live-layers.sh
```

For a full Mac check, use Xcode’s compiler and sanitizer runtimes. The WebAssembly rebuild additionally needs `wasm-ld` or a Rust installation providing it. The byte comparison depends on the same compiler and linker versions as the checked-in module.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
sh scripts/build-wasm.sh --check
node validation/check-live.mjs --sanitizers
sh validation/live-layers.sh --sanitizers
node validation/check-fx.mjs
sh validation/check-core.sh release
```

- **Timing and fidelity.** The native test compares single effects, mixed chains and all eight mastering profiles, including matching EQ, with offline rendering. It varies block sizes from one to 2,048 frames and compares against fixed 128-frame blocks after a reset. The Node test compares generated stereo PCM between native and WASM at 8, 44.1, 48, 96 and 384 kHz.
- **Continuity.** The suite checks gain ramps, pitch changes during sustained input, a delay echo that outlives an edit, delay feedback during the ramp and clean history after reset. It also tests player transport, original playback, background renders and concurrent program replacement.
- **Layer timing.** The native layer checks compare a double-precision sum of independent offline renders with the live Mix and Master feeds through the last sample. They exercise unequal clip offsets and processing delays, stereo balance, solo and mute, held echoes, a loop shorter than the pitch latency, comparison loudness, concurrent edits, cancellation and aggregate memory rejection. They also check finite drains as short as one input frame.
- **Resource use.** The optimized native check intercepts C++ allocation and deallocation on the simulated audio thread. The WASM check traps unexpected host operations and verifies that the linear memory buffer stays attached during processing and edits. The sanitizer option adds address, undefined-behavior and thread checks. The displayed timings describe the current host and load. They do not certify deadline behavior on physical devices.

## Native API

1. Call [`ebl_live_create`](../Sources/EffBandLabCore/include/effbandlab.h) off the audio thread. Provide the actual sample rate, ordered enabled rows, a settings pointer or NULL, and resolved input gain in dB. The processor copies these values. Rates are 8,000…384,000 Hz. The standalone processor accepts up to 40 rows for two flattened 20-insert racks.
2. Feed distinct left and right float32 buffers to `ebl_live_process`. Each call replaces 1…2,048 frames in place and returns 1 on success. Split longer callbacks into blocks. Use one processing thread per stream. Query `ebl_live_latency` for the exact initial delay. Send zero input to drain buffered samples and any tails you want to keep.
3. Call `ebl_live_update` on that same thread between blocks. Changing controls on the same ordered opcodes preserves delay lines, oscillator phases and compatible dynamics state. A zero return leaves the current program active. A change in rate, stage count, opcode order, mastering bypass or required memory can require a replacement. Prepare the replacement separately and fade between aligned streams.
4. Call `ebl_live_reset` between blocks on a discontinuity to discard history without changing the selected program. After all callbacks finish, call `ebl_live_free` off the audio thread.

For a native file player, `ebl_player_set_live` stages program changes from the control thread. It owns the audio-thread processor and its settings. Existing transport, A/B switching, meters and background measurement remain available. The player reads ahead to align the wet and dry timelines. Startup can prime before publication. A completed offline take supplies its measured level-match factor. `ebl_player_clear_live` restores background-rendered playback. Loading a new source discards the previous live program.

Use `ebl_player_render_timed` for the native monitor when a click or recording guide must follow the audible transport. It returns the zero-based start frame and writes the number of frames that advanced to the optional last argument. Paused or priming callbacks report zero. A looping callback can cross the end of the project more than once. Advance beat positions only over rendered frames, wrapping at the actual end. The [Apple monitor](../Sources/EffBandLabStudio/Preview.swift) and [recording guide](../Sources/EffBandLabStudio/Capture.swift) use that information to keep a long insert chain’s warmup out of their beat and alignment calculations.

Use the control thread for `ebl_player_seek` and `ebl_player_set_playing`. Seeking and restarting prime the compensated inserts at the requested frame. The control thread can prepare up to 16,384 input frames per jump, with a lower limit for dense racks. Callbacks during that handoff output silence. If more lookahead is needed, each callback prepares up to the greater of 256 frames or the callback length. The playhead stays at the requested frame until playback can start with the attenuation, insert processing and original/master selection intact. A seek begins a new filter and delay history at that point. To hear the exact tail of a preceding event, play through that event.

For a finite clip, use `ebl_live_process_finite` for every block. Pass `input_remaining = clip_frames - current_input_frame`, counting from the first input frame of the block. Continue into negative values during the drain. Discard the first `ebl_live_latency` frames of output and keep exactly the clip length. Each insert advances its own latency before trimming its tail. The native player does this automatically when looping is off.

## Native layer mixing

1. Convert each immutable stereo clip to the project rate before calling the mixer. Set the player's source to a nominal timeline that contains every clip. Audio buffers can be shared. A new timeline is necessary when the project rate or duration changes.
2. Supply 1…8 `ebl_layer` records to `ebl_player_set_layers`. Use a stable unique nonzero ID for each layer, or zero for index-based identity. Offsets are integer project frames from zero. Each layer supports 0…20 insert rows, then a linear gain of 0…16 and a stereo balance of −1…1. Center preserves both channels. Turning left attenuates only the right channel, and vice versa. If any layer has solo enabled, only solo layers contribute. Mute always silences a layer.
3. The player retains the clips and copies the settings before returning. While playing, compatible edits preserve insert history and ramp layer levels over 8 ms. Changes to clip identity, offset, insert order, required capacity or master enablement can require a new graph and a 10 ms crossfade. A rejected program leaves the active graph intact. Each graph has an estimated storage budget of 96 MiB for processors and alignment buffers, with up to two graphs resident during replacement. Source audio, background renders and simultaneous offline operations require separate memory.
4. The player sums the compensated layer signals in double precision and sends the result to 0…20 master inserts followed by optional profile processing. The Original switch plays the layer mix before these master stages. Both feeds align to the same audible playhead. Reported latency is the largest layer delay plus the master delay. A continuous loop preserves processor history and gates the layer output to its clip region on each pass.
5. For export, `ebl_mix_layers` returns the same layer mix with float32 headroom, sample-accurate offsets and silence outside each clip. It accepts a synchronous cancellation callback. Feed the result through `ebl_apply_fx_headroom` for master inserts and then master with the same resolved settings. For offline waveform and comparison loudness, pass the master-insert output and pre-master mix separately to `ebl_player_master_with_mix`. A background measurement does not replace the audible live program.

## WASM interface

Use a separate instance for each simultaneous stream. Write enabled rows as consecutive Float64 values at `fxParameters()` and existing mastering controls at `parameters()`. Both addresses are byte offsets in the module’s exported memory. A zero master flag processes inserts only. The settings bypass flag has the same effect.

| Export | Contract |
| --- | --- |
| `liveEstimateLatency(count, rate, masterFlag)` | Returns delay in frames for the current rows and settings, or −1 for an unsupported configuration. |
| `livePrepare(count, rate, masterFlag, resolvedGainDb)` | Validates and initializes fresh history. Returns 1 on success, 0 on invalid input or a rejected memory budget. Preparation can grow memory. |
| `liveLeft()`, `liveRight()`, `liveCapacity()` | Float32 planar byte offsets and capacity in frames. Create typed array views after preparation. |
| `liveProcess(n)` | Processes the first n frames in place, returning 1 on success or 0 on invalid input. |
| `liveProcessFinite(n, inputRemaining)` | Applies the same finite clip boundary as the native API. The signed count includes the current block and becomes negative during the drain. |
| `liveUpdate(count, masterFlag, resolvedGainDb)` | Reads newly written controls. Returns 1 for a compatible change or 0 if unsupported. |
| `liveLatency()`, `liveReset()`, `liveRelease()` | Query the configured delay, discard history or release storage. |

The memory preflight allows at most 64 MiB of estimated processor storage per stream, including conservative headroom. It reserves 4-second delay taps where possible. A dense chain may reserve only its configured tap lengths. Longer taps then require a new preparation. The host must budget separately for simultaneous layers, old and new streams during fades, source PCM and the WASM runtime. If the host reports allocation failure, discard that instance and retain the prior working stream.

## Latency, gain and delivery

- Mastering adds `round(rate × 0.002) + 63` frames. Each saturation stage adds 48 frames. Each pitch stage adds `round(rate × 0.040) + round(rate × 0.008) + 3` frames. Pitch and saturation keep their latency even at neutral or zero wet to avoid timeline shifts. Musical delays and reverb predelay are intentional effects and remain audible.
- Most continuous gains ramp over 8 ms. Profile changes prime a second mastering chain before fading across. Pitch changes enter on the next 40 ms grain boundary and overlap with the outgoing grain. A stream cannot inspect an entire future file for automatic gain. Pass a resolved gain in −20…20 dB, typically derived from the dry file. For a matching comparison use the same explicit gain and matching parameters offline.
- Insert outputs retain headroom above unity. Use `ebl_apply_fx_headroom` or WASM `applyFxHeadroom` and `cacheSourceFxHeadroom` to retain that headroom between offline inserts, mixing and mastering. The original offline FX APIs still apply the final whole-clip peak guard. Keep an appropriate output limiter when monitoring a standalone insert rack.
- Static parity is measured after compensating latency. The continuous-stream test excludes the final latency window because tails remain active. The finite-stream checks include that window. Offline mastering can also apply a final whole-file true-peak correction after the look-ahead limiter. Live processing cannot retroactively apply that correction. Very large boosts can reach the emergency numerical bounds and change the comparison.
