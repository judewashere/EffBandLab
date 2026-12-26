# Local audio codecs

The runtime uses `encoder.js`, `m4a.js`, `m4a-edit.js`, `wasm.js`, `lame-data.js`, `aac-data.js` and `alac-reader.js`. These are static modules. Calls are synchronous and use no network, browser codec service or filesystem. The browser runs them in the existing audio worker. `scripts/build-web.py` packages the same modules for Apple and offline use.

```js
import { createEncoder } from './encoder.js';
import { decodePlainAlac } from './alac-reader.js';

const stream = createEncoder('alac', sampleRate, left.length);
for (let i = 0; i < left.length; i += 32768) {
  stream.push(left.subarray(i, i + 32768), right.subarray(i, i + 32768));
}
const bytes = stream.finish();
const decoded = decodePlainAlac(bytes, left.length);
```

Supply Float32Array channels. An omitted right channel duplicates the left. Exports are stereo. The caller resamples when necessary. Input must match the declared frame count exactly.

| Format | Rates in kHz | Encoding |
| --- | --- | --- |
| `mp3` | 32, 44.1, 48 | LAME 320 kbps constant bitrate. A Xing frame carries the count and LAME gapless fields. |
| `aac` | 32, 44.1, 48, 64, 88.2, 96 | AAC-LC in M4A, targeting 256 kbps. The track edit removes the first 1,024 samples and the final packet duration trims padding. |
| `alac` | 8–384, integer Hz | Apple Lossless in M4A. Adaptive compression preserves the same dithered 24-bit integers as WAV and FLAC. |

ALAC processes up to 4,096 stereo frames per packet. The encoder estimates independent versus mid/side stereo and direct versus first-difference prediction. It codes residuals with adaptive Golomb codes and zero runs. It keeps a compressed packet only when it is smaller than the corresponding plain packet. Very short and incompressible blocks use ALAC escape mode. File size depends on the signal. Allow up to six bytes per stereo frame plus packet and container overhead.

`decodePlainAlac(bytes, maxFrames)` accepts a Uint8Array and returns stereo Float32Arrays, rate and source channel count. It handles compressed and escape-mode mono/stereo ALAC in a single unfragmented M4A track. The decoder validates packet layout and time tables before decoding. Unsupported profiles return `null` for system fallback. The default limit is 50 million frames. Callers should pass their device budget. Ordinary 16- and 24-bit streams have independent coverage. Multitrack movies, complex edit lists and 20-bit samples are outside this fallback. MP3 and AAC imports depend on the host decoder.

The optional third argument to `decodePlainAlac` is a progress callback. Returning `false` interrupts the read with an `AbortError`. A single standard forward edit is applied to the media before returning PCM. The reader honors sample-clock edits and avoids losing the end of a track to rounding on a coarser movie clock.

## Verification

Run these from the project root with Node, FFmpeg and FFprobe. On macOS the tests also use `afinfo`.

```sh
node Web/codecs/generate.mjs --check
node Web/tests/compressed.mjs
node Web/tests/long-codecs.mjs
node Web/tests/media-imports.mjs
```

The local run matched exact decoded and declared lengths for 65 exports totaling 1,200,253 stereo frames. Apple recognized all 54 tested valid lengths. Minimum first and last noise-burst correlations were 0.95391 and 0.95996. Every ALAC output sample matched 24-bit WAV. All 735,880 frames in 40 independently encoded ALAC imports matched the original PCM and FFmpeg. The suite also rejected 24 malformed containers and packet layouts.

Another 18 ALAC checks covered 415,944 frames across 91 compressed and 26 plain packets, including one-sample files and partial blocks. The local reader, FFmpeg and 24-bit WAV all agreed, and Apple reported the expected lengths. Payload sizes relative to raw PCM were 5.08% for silence, 50.11% for quiet noise, 68.05% for correlated stereo and 48.84% for mixed blocks. Independent full-scale noise used plain packets at 100.02% including packet headers. The percentages describe only the synthetic test signals.

## Assets, source and licenses

`node Web/codecs/generate.mjs` extracts the two unmodified WebAssembly resources and accompanying files from the local npm cache. It verifies the SHA-512 of each archive and the SHA-256 of each WASM resource. An optional directory argument accepts `mediabunny-mp3-encoder-1.66.0.tgz` and `mediabunny-aac-encoder-1.66.0.tgz` from `npm pack` for the packages below. The extractor never executes package code. Rebuild instructions for replacing a codec are in each upstream README. The import and export mappings in `wasm.js` must match the chosen build.

- [Mediabunny MP3 encoder 1.66.0](https://www.npmjs.com/package/@mediabunny/mp3-encoder/v/1.66.0) bundles [LAME 3.100](https://lame.sourceforge.io/) under the GNU Library GPL v2 or later. The [local notices, source bridge and build instructions](third-party/lame/) identify the [source archive](https://sourceforge.net/projects/lame/files/lame/3.100/lame-3.100.tar.gz).
- [Mediabunny AAC encoder 1.66.0](https://www.npmjs.com/package/@mediabunny/aac-encoder/v/1.66.0) bundles [FFmpeg at commit 60a2818f](https://github.com/FFmpeg/FFmpeg/tree/60a2818f76dcd1fee3155b1791304af104a0fc1b) under LGPL v2.1 or later. The [local notices, source bridge and build instructions](third-party/aac/) record the build options.
- The two included C bridges retain their Mozilla Public License 2.0 notices. The ALAC implementation is original JavaScript. Format references include [Apple's ALAC project](https://macosforge.github.io/alac/) and [Apple's AAC priming guide](https://developer.apple.com/documentation/quicktime-file-format/appendix_g_audio_priming_handling_encoder_delay_in_aac).

These local assets include the C bridges and license texts. The [vendor directory](../../vendor/codec-sources/) contains the full LAME and FFmpeg source archives. [Source instructions](../../docs/CODEC-SOURCE.md) cover checksums and replacement. Run `python3 scripts/check-source.py` for offline verification of the checked-in materials. The optional `generate.mjs --check` process requires the two matching Mediabunny npm tarballs separately. Before redistribution, review source availability, replacement and relinking obligations for the exact build and delivery method. See the included licenses and [FFmpeg's licensing guidance](https://ffmpeg.org/legal.html).
