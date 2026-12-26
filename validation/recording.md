# Native PCM recording checks

The capture interface in [effbandlab.h](../Sources/EffBandLabCore/include/effbandlab.h) takes float32 PCM from one producer. The checks use generated samples and impulses. They require no microphone, permissions or audio service.

```sh
# On macOS, select the Xcode compiler and sanitizer runtimes.
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
sh validation/check-recording.sh release
sh validation/check-recording.sh sanitizers
sh validation/check-core.sh release
```

The release binary intercepts C++ allocation and deallocation on the simulated tap and injects allocation failures at each stage of finishing a take. The sanitizer builds use their own allocation hooks. One run checks address safety and undefined behavior, and a separate run checks for races while another thread reads meters.

## Lifetime and budgeting

- Allocate the recorder before installing the tap. At 48 kHz, three minutes need 34,560,000 bytes for mono or 69,120,000 bytes for stereo. Finishing a full three-minute take needs another 69,120,000 bytes for stereo PCM. Leave room for the backing track, output, conversion table and other app state.
- Push complete LR pairs or separate planes. A short count on valid input means the end of the budget. Stop the tap and wait for its callbacks before resetting, finishing or freeing the recorder.
- A successful finish resets the recorder and returns a new audio handle. The handle survives recorder reuse and destruction. Release the recorder before mixing when possible. An allocation failure preserves the take for retry. Reset discards the logical recording and retains the allocated storage for reuse.
- Mixing leaves both inputs intact. Offset and duration use the backing sample rate. Subtract measured device latency from the start position before passing the offset. A negative offset cuts the beginning of the take. A zero duration preserves the longer timeline. A positive duration pads or trims to the requested frame count.
- The conversion test compares every output sample against a full conversion followed by placement. A separate impulse check predicts the peak frame and amplitude at each rate. The allocation test exercises a 32-frame selection of a two-second take at 8× conversion and rejects a full-length PCM allocation.

## Takes, alignment and count-in

The [tempo and recording suite](../Tests/EffBandLabStudioTests/TempoTakeTests.swift) uses synthetic mono and stereo buffers. It checks a count-in ending inside a callback, timing across sample rates, guide playback delayed by insert preparation, cancellation, interruptions and keeping alternate passes as muted layers. The [comp suite](../Tests/EffBandLabStudioTests/CompTests.swift) checks the output against independently placed sample ranges. Run both from the project root with Xcode selected.

```sh
xcrun swift test -c release -j 2 --filter 'TempoTakeTests|CompTests'
```

For the browser counterpart, run `node Web/tests/recorder.mjs`, `node Web/tests/microphones.mjs` and the [Safari input check](../docs/VERIFICATION.md#repeat-the-checks). The Safari test substitutes a generated stream, switches virtual inputs, closes the identification stream, counts in twice and checks that the chosen take and its alternate both reach the mixer.

Actual input routing, permissions, clock drift, end-to-end latency and callback deadlines require device testing.
