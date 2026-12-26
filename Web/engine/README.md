# EffBandLab browser engine

The live player runs the C++ processor in an AudioWorklet. A separate browser worker runs the same C++ inserts, sample-rate conversion, profile, rendering, metering, reference matching and FLAC code as the Apple app. The supplied `effbandlab.wasm` is ready to use. Its only imports are JavaScript math functions and host callbacks for progress, memory errors and FLAC buffers. Audio stays on the device.

## Integration

Keep the JavaScript modules under `engine/` and `codecs/` alongside `engine/effbandlab.wasm`. Serve those directories on the same origin as the UI. The release package made by `python3 scripts/build-web.py` includes all dependencies and the codec notices. The following example assumes a browser module with a local FLAC file in `file`.

```js
import { createMasteringEngine, encodeWav } from './engine/index.js';

const engine = await createMasteringEngine();
try {
  const source = await engine.decodeFlac(file, 24_000_000);
  const { stats, autoGainDb } = await engine.load(source);
  const settings = { ...engine.defaults, profile: 1, intensity: 45, ceiling_db: -1 };
  const result = await engine.render(settings, fraction => console.log(fraction));
  const wav = encodeWav(result, 24);
  const flac = await engine.encodeFlac(result);
} finally {
  engine.dispose();
}
```

An input can be an AudioBuffer or an object with `left`, optional `right` and `sampleRate`. Provide one Float32Array per channel. Loading copies the data and duplicates mono into stereo. Rendering preserves the input frame count and sample rate. Progress callbacks receive fractions between 0 and 1.

### Source-rate WAV and AIFF import

Two standalone, synchronous readers preserve the source sample rate without creating an AudioContext. Both accept ArrayBuffers and typed views, with the same output fields and default frame limit as `engine.decodeFlac`. Each reads mono or stereo audio from 8 to 384 kHz. They reject compressed encodings and files larger than 3 GiB.

```js
import { decodeWav } from './engine/wav-reader.js';
import { decodeAiff } from './engine/aiff-reader.js';

const wav = decodeWav(await wavFile.arrayBuffer(), 24_000_000);
const aiff = decodeAiff(await aiffFile.arrayBuffer(), 24_000_000);
```

- RIFF/WAVE supports PCM at 8, 16, 24 or 32 bits and IEEE floats at 32 or 64 bits, including WAVE_FORMAT_EXTENSIBLE.
- AIFF uses signed PCM up to 32 bits. AIFF-C accepts `NONE`, `twos`, `sowt`, `in24`, `in32`, unsigned 8-bit `raw ` and 32/64-bit IEEE floats (`fl32`, `fl64`, `FL32`, `FL64`). The reader checks the 80-bit source rate, sound-data offset and frame count. See [Apple's AIFF-C specification](https://www.mmsp.ece.mcgill.ca/Documents/AudioFormats/AIFF/Docs/AIFF-C.9.26.91.pdf) and [McGill's format notes](https://www-mmsp.ece.mcgill.ca/MMSP/Documents/AudioFormats/AIFF/AIFF.html).

### Mastering API

| API | Result |
| --- | --- |
| `engine.module` | Compiled WebAssembly module for the live player. Each active processor has independent state |
| `engine.profiles` | Array of names, descriptions and measured-reference flags |
| `engine.defaults` | Immutable controls using field names from `effbandlab.h` |
| `engine.curve(settings, rate, frequencies)` | Synchronous tonal response in dB at the requested frequencies in Hz. Works before loading audio |
| `await engine.load(audio)` | Source statistics and automatic input gain |
| `await engine.unload()` | Release the worker’s audio and cancel queued loads, renders and matches. Load another source before rendering or matching again |
| `engine.createRecorder(options)` | A reusable mono PCM recorder. Only `start()` and `enableInputs()` request microphone access |
| `await engine.applyFx(audio, fx, onProgress)` | Process an independent track and return stereo PCM at its original rate and length |
| `await engine.mixLayers(layers, rate, maxFrames, onProgress, signal, insertHeadroom)` | Mix up to eight layers into stereo PCM at the project rate |
| `await engine.match(reference, amount, settings, onProgress)` | Match fields to merge into settings. Amount ranges from 0 to 1. Both tracks need at least three seconds of measurable audio |
| `await engine.render(settings, onProgress)` | Left and right Float32Arrays, sample rate, post-insert `autoGainDb` and measured output statistics |
| `encodeWav(audio, bits)` | Synchronous WAV Blob. Select 16 or 24 for dithered integer PCM, or 32 for floating point |
| `await engine.encodeWav(audio, bits, onProgress, options)` | The same WAV bytes on the audio worker, with progress events |
| `await engine.decodePcm(blob, maxFrames, onProgress)` | Decode WAV or AIFF on the audio worker at the file's sample rate |
| `await engine.encodeFlac(audio, onProgress, options)` | Stereo 24-bit FLAC Blob with the same dither as 24-bit WAV |
| `await engine.decodeFlac(fileOrBytes, maxFrames, onProgress)` | Stereo PCM, sample rate and original channel count. Accepts a Blob, ArrayBuffer or typed view. The default cap is 50 million frames |
| `await engine.encodeCompressed(audio, format, onProgress, options)` | Stereo MP3, AAC-LC or Apple Lossless Blob. Use `'mp3'`, `'aac'` or `'alac'`. Both M4A choices use `audio/mp4` |
| `await engine.decodeAlac(bytes, maxFrames, onProgress)` | Transfer ownership of one ArrayBuffer to the worker. Returns decoded PCM, or `null` when the stream needs a system decoder |
| `engine.dispose()` | Cancel active captures, dispose associated recorders, terminate the worker and reject outstanding jobs |

### Recording a layer

Create a recorder before or after loading audio. Call `start()` from an explicit user gesture so the browser can resume its audio context and request microphone permission. Use a secure HTTPS page. On iPhone and iPad, open the address in Safari and allow microphone access.

```js
const recorder = engine.createRecorder({
  frameLimit: 24_000_000,
  onStart: ({startFrame, sampleRate}) => showStartTime(startFrame / sampleRate),
  onLevel: ({peak, frames, sampleRate}) => updateMeter(peak, frames / sampleRate)
});
startButton.onclick = async () => {
  try {
    const take = await recorder.start({projectRate: 48000, offset: 0});
    await engine.load(take);
  } catch (error) {
    if (error.name !== 'AbortError') showMessage(error.message);
  }
};
stopButton.onclick = () => recorder.stop();
discardButton.onclick = () => recorder.cancel();
```

- `start()` returns a promise for the completed take. `stop()` finalizes the recording. `cancel()` discards it and rejects the pending promise with `AbortError`. The recorder can start again after cancellation or a denied request. `dispose()` permanently closes it.
- The take has one shared mono Float32Array in `left` and `right`, plus `channels: 1`, `sampleRate`, `frames`, `peak`, `offset`, `startFrame`, `mode`, `reason`, `deviceId` and `deviceLabel`. Use `{track: take, offset: take.offset}` when adding to an existing mix. Audio stays in memory.
- Set `offset` in project seconds, `projectRate` in Hz and `otherFrames` to the total input frames already held by the mix. The capture limit reserves room for the playhead offset, rate conversion and other layers. The default `frameLimit` is 36 million frames. `minimumSeconds` defaults to zero with at least one sample required. The studio requests 0.1 seconds.
- The optional `unlock` factory returns a shared AudioContext or a promise for one. The engine closes only contexts it creates. Supply `guide` to `start()` as an AudioBuffer or planar PCM to play the backing track from the requested offset. The input never feeds the speakers. Wired headphones help reduce device delay and prevent microphone bleed.
- `leadIn` is a finite number of seconds from 0 through 96. The input gate and backing share the target frame. `onStart` receives `context`, `startFrame` and `sampleRate` once the input is armed. Schedule monitoring relative to `startFrame / sampleRate`. The permission prompt consumes none of the count-in. See [the capture controller](../recorder.js) for how pending takes survive a canceled second pass.
- AudioWorklet uses a scheduled frame on the guide's audio clock and transfers 4,096-sample PCM packets plus the final partial packet. The older-browser ScriptProcessor fallback uses buffered callbacks, so its start timing is approximate. Neither mode measures physical input or headphone latency.
- Leaving the page interrupts capture and stops the stream. If a permission request resolves after cancellation, the late stream is released. If the audio thread is suspended before flushing its tail, completed packets remain available as an interrupted take.

#### Choosing an input

Opening **Record**, refreshing the list, or canceling the dialog never starts a microphone. **Find microphones** briefly requests the system microphone to reveal names. It saves no audio. **Start recording** requests the selected input and records a take.

- `await recorder.listInputs()` returns `{inputs, supported, needsPermission}` without opening a stream. Each input has a browser-issued `deviceId` and a possibly empty `label`. Empty IDs, duplicate IDs, and browser routing aliases are omitted. Keep a separate **System default** option with the empty ID, including when enumeration is unsupported.
- Call `await recorder.enableInputs()` only from an explicit permission button. During the `identifying` state, this temporarily opens the default microphone to reveal labels and returns the same list shape. It creates no recording graph. The stream closes on completion, cancellation, error, page exit or a four-second enumeration timeout after grant.
- `const unsubscribe = recorder.onInputsChanged(refresh)` calls `refresh()` on device changes or window focus. Refresh by calling `listInputs()` again. Call `unsubscribe()` when closing the picker. Provide a manual refresh for browsers without reliable device events.
- `recorder.start({deviceId})` requests the exact selected ID. Omit the ID or pass `''` for the system route. The engine verifies the granted track before connecting it. A missing, mismatched or unverifiable selection rejects with `NotFoundError`, `OverconstrainedError` or `NotSupportedError`. There is no automatic retry on a different microphone.
- Both `onStart` and the take report the actual `deviceId` and `deviceLabel` available from the browser. Either string can be empty on a restricted default route. Treat identifiers as private and temporary. The studio excludes them from layers, presets and exports.
- Disconnecting, muting or changing the active route ends the take with `reason: 'interrupted'` when samples have arrived. A detected replacement microphone's packet is discarded. If the browser reports no route identifiers or device events, changes can be detected only through available track or context signals.

### Inserts and layers

`applyFx` and `mixLayers` work before loading a source and leave the loaded source untouched. Each returns `{left, right, sampleRate, channels: 2}`. For a whole-mix chain, load the unprocessed mix once and pass `settings.fx` to match, preview and converted export. Merge the fields from `match` into the same settings so the chain is retained.

```js
const gain = {slug: 'gain', bypass: false, values: [1, -6, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]};
const echo = {slug: 'echo', bypass: false, values: [9, 100, 100, .5, 0, 0, 0, 1, 0, 0, .4, 1]};
const mix = await engine.mixLayers([
  {track: first, trimStart: .1, gainDb: -3, pan: -.25, fx: [echo]},
  {track: second, offset: 1.5, trimEnd: .2, pan: .25}
], 48000, 24_000_000);
await engine.load(mix);
const settings = {...engine.defaults, fx: [gain]};
const matched = await engine.match(reference, .7, settings);
const final = {...settings, ...matched};
const result = await engine.render(final);
```

Each ordered chain holds up to 20 entries. An empty or absent chain passes audio through. The worker skips entries with `bypass: true`. Each active row has exactly 12 finite numbers in `values`, consisting of the opcode, nine parameters, wet gain and dry gain. The UI uses `slug` for identification. The native [FX validator](../../Sources/EffBandLabCore/src/fx.hpp) checks parameter domains and the order of the rows defines processing order. The 22 mastering parameters and `engine.defaults` are unchanged.

The engine keeps slot 0 dry and caches one processed source across matching, fader edits, preview and converted export. Loading a source or changing the active rows invalidates that cache. Mastering bypass alone still includes the inserts. For Original playback, use the unprocessed loaded audio. A standalone `applyFx` result already includes its inserts, so omit them from `settings.fx` if you load that result.

The mixer uses the following timing and gain rules.

- Supply one to eight layers. `track` is required. The optional fields `offset`, `trimStart`, `trimEnd`, `gainDb` and `pan` default to zero. `muted` and `solo` default to false.
- Head and tail trims remove seconds rounded to the nearest source frame and must leave at least one frame. The optional layer `fx` runs on this trimmed clip. Windowed-sinc conversion then produces the nearest project frame count, with a minimum of one. `offset` places the start in seconds rounded to a project frame. Timing values must be finite and nonnegative.
- Gain accepts −60 to +60 dB. Balance runs from −1 to +1 and linearly attenuates the opposite side. Center is unity on both channels. Mono feeds both sides equally.
- Any solo flag selects the solo set. Mute takes priority. Project length is the latest clip end, including inaudible clips. All-muted projects retain their duration. The default frame limit is 50 million. Set a smaller limit to fit the device.
- Overlaps accumulate in double precision. The mix preserves headroom above unity without clipping or normalizing the sum. Nonfinite input samples become silence. By default, the standalone FX stage applies a linked output trim when an active chain exceeds unity. Set the sixth argument of `mixLayers` to `true` and use `insertHeadroom: true` in the master settings to preserve insert gain for the final limiter. This is the studio’s behavior.

Keep input PCM unchanged until the mix settles. The worker requests only audible spans, in transfers of at most 1 MiB. At a common rate without layer inserts, overlapping tracks need just one reusable 2 MiB page for double-precision summation. Caller-owned buffers remain attached. Pass an optional `AbortSignal` as the fifth argument to discard a superseded mix. Canceled requests reject with `AbortError`. Synchronous native passes can finish their current clip before the worker receives cancellation.

### Live playback

Create and resume an AudioContext in a user gesture. Keep the engine available until the player closes. This example uses the `gain` and `echo` rows above. `autoGainDb` comes from the initial dry load. Fixing its value keeps automatic input gain from cancelling subsequent boosts.

```js
import { createLiveOutput } from './live.js';

const context = new AudioContext();
await context.resume();
const live = await createLiveOutput(context, engine.module, context.destination,
  event => console.log(event));
const project = {rate: 48000, items: [
  {id: 1, track: first, fx: [echo]},
  {id: 2, track: second, offset: 1.5, pan: .25}
]};
const settings = {...engine.defaults, auto_gain: 0, input_gain_db: autoGainDb,
  insertHeadroom: true, fx: [gain]};
const plan = {project, settings, original: false, level: 1, loop: false};
live.configure(plan);
live.start(0, 1); // Position in seconds and a unique playback sequence number.

// In a later fader or bypass handler, send the updated plan.
function bypassMasterInserts() {
  live.configure({...plan, settings: {...settings, fx: []}});
}
async function finishListening() {
  live.stop();
  live.close();
  await context.close();
}
```

Reuse each layer ID and its immutable `track` while editing controls. A new source needs a new object. The worklet receives a private PCM copy once per attached source. A layer’s `fxBypass` skips its entire chain. Resolve the master rack to an empty array when bypassed. `original: true` keeps the adjusted layer mix and skips the final inserts and mastering profile.

`live.mode` reports `worklet` or `buffered`. The latter is a ScriptProcessor fallback. The studio can also play an offline render when live preparation fails. See [live timing and continuity tests](../../validation/live.md) for latency compensation, transport, smoothing and finite input. Offline export uses the worker to mix the same sources and controls. A final whole-file peak check can reduce the exported level.

### Click, tempo and capture

[tempo.js](tempo.js) exports `defaultTempo`, `checkedTempo`, `tapTempo`, `nearestGrid`, `countInSeconds` and `clickClock`. Use the same validated grid for editing, recording and [portable projects](../../docs/PROJECTS.md#file-format-for-contributors). The clock computes every beat from the time origin to avoid accumulating rounding error. Its short monitor pulses connect directly to the listening destination.

```js
import { checkedTempo, countInSeconds, clickClock } from './engine/tempo.js';

const tempo = checkedTempo({bpm: 137, beats: 4, division: 2, snap: true, countIn: 1});
let clock;
const mic = engine.createRecorder({
  onStart({context, startFrame, sampleRate}) {
    clock = clickClock(context, {tempo, level: .25, start: startFrame / sampleRate,
      offset: 0, count: true, click: false});
  }
});
async function recordPass() {
  try {
    return await mic.start({projectRate: 48000, offset: 0, leadIn: countInSeconds(tempo)});
  } finally {
    clock?.stop();
  }
}
```

Call `recordPass` from a user gesture and `mic.stop()` from the stop control. The example plays just the count-in. Set `click: true` for a continuing beat. Stop a playback clock before seeking or changing the loop, and start a new clock at the revised offset. The [studio clock controller](../tempo.js) handles interruptions, pulse indicators, looping and count-in with the continuous click disabled.

### Arrange clips and comp takes

[arrange.js](arrange.js) edits up to 128 clips without changing the source planes. Start with a project containing a `rate` and an `items` array of mixer layers. Clip ranges use integer project frames with the right endpoint excluded. A take starts at frame zero of its untrimmed material, after source-rate conversion. A clip’s `start` places it on the project clock.

```js
import { createArrangement, renderArrangement } from './engine/arrange.js';

const editor = createArrangement(project, 0, 24_000_000);
const clip = editor.selected;
if (clip.length > 1) {
  editor.split(clip.start + Math.floor(clip.length / 2));
  editor.edit({gainDb: -3});
}
const edited = await renderArrangement(editor, {mixLayers: engine.mixLayers});
```

`split` selects the right-hand clip. Use `appendSources(items)` to expose newly added layers to the existing draft while preserving clip indices and undo history. Use `edit({start, from, length, gainDb, fadeIn, fadeOut})` to change individual fields. `neighbors()` returns overlapping clips eligible for `crossfade(id)`. Use `comp(sourceIndex, from, to, blendFrames)` to replace the corresponding time span while keeping later material in place. Group drag updates with a common edit key, then call `endEdit()`. `undo()` and `redo()` change the draft.

The renderer accepts `signal` and `onProgress`. It returns dry stereo PCM with `offset` in seconds. Use it as `{track: edited, offset: edited.offset}`. Replacing a layer affects its source. Adding a layer preserves earlier passes. Only applied PCM and the layers you retain are saved.

### Export and reopen stems

```js
import { stemPlan, exportStems } from './engine/stems.js';
import { readStemArchive } from './engine/stem-archive.js';
import { readTrack } from './audio.js';

const frameLimit = 24_000_000;
const {layers} = stemPlan(project, frameLimit);
const selected = layers.filter(layer => layer.audible).map(layer => layer.index);
if (selected.length) {
  const zip = await exportStems({project, frameLimit, mode: 'dry',
    selected, mixLayers: engine.mixLayers});
  const archive = await readStemArchive(zip, {frameLimit});
  const file = await archive.read(archive.entries[0]);
  const track = await readTrack(file, engine, frameLimit);
  console.log(file.name, track.sampleRate, track.left.length);
}
```

`selected` contains explicit zero-based layer indices and overrides mute and solo. `mode` is `'dry'`, `'processed'` or `'both'`. Dry preserves timing and trims. Processed includes active track inserts, gain and pan. All files are stereo 32-bit float WAVs padded to the project duration. The archive excludes the master chain, profile, click and reference. Export accepts an `AbortSignal` as `signal` and an `onProgress(fraction, filename)` callback.

The reader lists entries before decoding. `skipped` counts all omitted entries, including `skippedAudio` recognized audio files that are empty, oversized, encrypted or use unsupported compression. Pass an original entry object to `archive.read(entry, {signal, onProgress})`. Extraction is serialized and verifies the declared size and CRC. Support covers stored and DEFLATE entries. Compressed files require `DecompressionStream('deflate-raw')`. If unsupported, extract the ZIP outside the app and choose the audio files together.

The browser reader accepts ZIPs below 4 GiB with up to 1,024 directory entries and 256 selectable audio entries. The central directory is capped at 8 MiB and total declared expansion at 8 GiB. Individual files are also limited by the device frame budget. The studio accepts eight layers in a project. [Track import](../stem-import.js) and [the studio](../app.js) prepare selected files before installing the candidate mix, so a cancel or decoder failure leaves the prior project available.

### Sampler and project files

```js
import { createSampleEditor, createSampler } from './engine/sampler.js';

const editor = createSampleEditor(first, {maxFrames: 24_000_000});
editor.select(0, Math.min(24000, editor.frames)); // Exclusive end in frames.
const instrument = createSampler(context, context.destination, {polyphony: 24});
instrument.setSample(editor.selection(false), {root: 60, attack: .005, release: .12});
instrument.noteOn('pointer-1', 60, .8);
instrument.noteOn('pointer-2', 64, .8);
// On each pointer release, call noteOff with its original ID.
instrument.noteOff('pointer-1');
instrument.noteOff('pointer-2');
instrument.dispose();
```

Use `editor.selection()` for an independent copy and `selection(false)` for a read-only view. Enclose a performance in `instrument.startRecording()` and `instrument.stopRecording()` to obtain notes and duration. `bounceSampler` renders the notes and `pitchSample` transposes one slice. Add the resulting dry PCM to the project to include it in a backup.

`createProjectCodec(frameLimit)` in [project.js](project.js) provides asynchronous `encode(snapshot)` and `decode(blob)` for portable files. `pack(snapshot)` separates the manifest header and audio for reuse in [local recovery](recovery.js). Treat the decoded snapshot as a candidate until its mix is ready. The studio builds it with a second worker, then switches after validation and rendering succeed. See the [project format and exchange tests](../../docs/PROJECTS.md).

### Compressed audio and sample rates

Use `readTrack(file, engine, maxFrames, onProgress)` from [audio.js](../audio.js) to select a decoder from the file contents. MP3 and AAC use Web Audio. The worker handles standard single-track ALAC files with a Web Audio fallback. Keep the original File available when calling `decodeAlac` directly, since the transferred buffer can no longer be read. [media-info.js](media-info.js) checks the container, reads the source rate and handles known priming and padding lengths. A decoder that already returned the presentation frames requires no further trimming.

For a same-rate export, pass the rendered take directly. To change rates, first load the source and supply `conversion` in the options. The worker uses the source after its inserts, converts it with the shared windowed-sinc resampler and masters it with the supplied controls. Use the final matched settings when a reference is active.

```js
const controller = new AbortController();
const options = {
  signal: controller.signal,
  conversion: {rate: 44100, frameLimit: 24_000_000, settings}
};
const mp3 = await engine.encodeCompressed(result, 'mp3', console.log, options);
```

Call `controller.abort()` to remove a queued request or interrupt a long compressed export between blocks. Synchronous worker steps can finish before cancellation is observed. Discard a result if the user has already closed its dialog. A rejected format or rate leaves the loaded take available. See the [encoder specifications and test matrix](../codecs/README.md) for compatible rates, quality settings and codec licenses.

Rendering runs offline in a worker. While a render is in progress the UI can keep playing the previous take. A new render replaces an older waiting render. Matches follow the same rule. Loading a new source clears pending work for the old source. Superseded jobs reject with `AbortError`. A running job can finish after a newer request arrives, so check the request generation before displaying results.

The worker holds one source, optionally its processed copy, and an output during rendering. Each stereo float buffer takes eight bytes per frame. Reference matching also holds the reference audio. Layer conversion needs room for one trimmed clip and its converted output. The mixer retains double-precision pages only while additional contributions are pending. Leave room for copies held by the UI, browser audio system and exports. The module's linear memory starts at 2 MiB and can grow to 2 GiB, subject to the browser's available memory. Release the engine after the session to release its high-water allocation.

## Rebuild and verify

From the project root, use a C++20 Clang frontend, a compatible LLVM WebAssembly linker and Node.js. The script discovers `wasm-ld` on PATH or in Rust's host toolchain. Set `CXX` and `WASM_LD` to override those paths. This build uses Apple Clang 17 and the local Rust toolchain's LLD 23.1.5. It needs no package installation or network access.

```sh
scripts/build-wasm.sh
scripts/build-wasm.sh --check
node Web/tests/verify.mjs
npm ci --prefix Web/tests --ignore-scripts
node Web/tests/layers.mjs
node Web/tests/live.mjs
node Web/tests/live-resample.mjs
node Web/tests/sampler.mjs
node Web/tests/session.mjs
node Web/tests/arrange.mjs
node Web/tests/stem-archive.mjs
node Web/tests/project.mjs
node Web/tests/recovery.mjs
node Web/tests/recorder.mjs
node Web/tests/microphones.mjs
python3 scripts/build-web.py
node Web/tests/studio.mjs
python3 Tests/flac/roundtrip.py
```

The build emits WebAssembly-targeted LLVM bitcode, then links and optimizes it. `freestanding.hpp` supplies the small subset of C++ facilities used by the shared sources. No system headers or settings are changed. The check compares a fresh build against the supplied binary, byte for byte. Different compiler versions can produce different binaries.

The Node test drives the actual module worker in a separate Node thread with local file input. A separately compiled native executable renders the same PCM through the public C API. Tests cover all eight profiles, 8–384 kHz, reference matching, EQ curves, progress, queue replacement, bypass, FLAC import, byte-identical WAV and FLAC encoding for the same input, and repeated memory reuse.

`layers.mjs` compares all 16 insert types, a 20-stage chain, matched preview and converted export against native C++ using synthetic input. It checks exact eight-layer alignment, transfer boundaries, headroom, trimming, mute and solo behavior, mixed rates, cancellation and repeated heap reuse.

`recorder.mjs` uses the test package's jsdom dependency, virtual streams and the real engine worker. It checks frame alignment, silent monitoring, permission races, older-browser fallback, interruption, disposal and placement in a mix. The full-app test connects two identically named virtual microphones, switches their order, recovers an interrupted overdub and records through the system route. No hardware microphone is used.

WAV tests compare decoded samples with the native CLI reader. Both WAV and AIFF tests cover malformed headers, truncation and frame limits. When FFmpeg is available, the suite creates AIFF and AIFF-C fixtures with FFmpeg and, on macOS, Apple's `afconvert`. It compares every decoded sample against FFmpeg's output. The final Python command requires FFmpeg and FFprobe. See [FLAC validation](../../Tests/flac/README.md).
