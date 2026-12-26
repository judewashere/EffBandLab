# Studio verification

The Mac, iOS and web studios produce 320 kbps MP3, M4A with AAC-LC at a 256 kbps target and M4A with 24-bit Apple Lossless. The CLI supports the same choices through a local FFmpeg installation. These checks use the [credited vocal demo](../README.md#hear-the-vocal-demo) and generated diagnostic material.

## Recording, inputs and layer checks

The release Swift suite passed all 125 tests. Thirteen cover recording and input selection. They exercise explicit selection across takes, clearing the choice through System default, separate studio windows, a stereo pair from a four-input interface, stable identities for two microphones with matching names, denied access, cancellation during discovery, an unexpected route substitution, an interrupted take, layer alignment, reference preservation, multiple takes with effects, export and undo. The simulator tests open **Record** with and without a track, verify access to **Microphone**, **Find microphones** and **Start recording**, then cancel. They never press a real hardware access button. [Native iPhone example](previews/iphone-record.png) · [Native iPad example](previews/ipad-record.png)

The native choice stays in the current studio window. These views use a synthetic USB input. A [remembered input](previews/input-unverified.png) can be verified by Find microphones or Start recording. A [missing input](previews/input-missing.png) disables Start after discovery. The [reconnected device](previews/input-returned.png) restores it. Selecting System default clears the preference.

The [native recorder tests](../validation/recording.md) simulate a callback producer and concurrent meter reads. The 1,025-block run found no C++ allocations or deallocations on capture. Injected failures during finalization preserved the take for retry. The checks compare arbitrary offsets and bounded output against full resampling, including 44.1, 48 and 96 kHz, and exercise address, undefined-behavior and thread sanitizers.

The web tests capture from the initial Record control, add an overdub at 0.375 s from the player and add a third take from Layers. Discovery releases its temporary input. Named selection requests the exact ID. Simulated removal, a new default, missing identity, delayed grants and a return from another app exercise cancellation and recovery. No input identifiers enter the layer or personal preset. Separate tests cover fallback capture when the browser has no usable AudioWorklet.

An additional Chrome run used Chromium’s generated microphone inputs in an isolated profile. Selecting the second input delivered the same peak as a parallel Web Audio meter. The studio recorded a take from each device in sequence, checked both active names, added both layers and exported 67,712 stereo frames at 48 kHz in a 24-bit WAV. No hardware mic was involved. A separate file-fed test source returned silence to both the independent meter and the studio, so this result uses Chromium’s built-in pulses. [Two-input result](previews/web-two-inputs.png)

The two demo layers sum exactly to the original over 2,116,800 channel samples. The mixer tests include eight overlapping layers, mixed sample rates, solo, mute, silence, pan, offsets, trim, duplicate, remove, undo and transactional rollback. The whole-mix and per-layer processors preserve effect order, bypass and offline export.

### Removing the final layer

- [Browser tests](../Web/tests/mixer-studio.mjs) remove the first track, then the last. They check that the empty studio has no transport, waveform or export and accepts new audio. Undo keeps the previous audio available after a failed import. The WAV master matches byte for byte at both 44.1 and 48 kHz.
- [Live playback tests](../Web/tests/production-studio.mjs) remove both tracks while effects are running and restore the two tracks, their inserts and the exact master. [Session tests](../Web/tests/session-studio.mjs) cover the playhead, tempo, a timeline draft, a failed restore and retry, a pending autosave, storage failure and starting a new song without changing the old local save.
- [Apple tests](../Tests/EffBandLabStudioTests/LayerTests.swift) remove eight layers in sequence and undo each removal. They also verify that clearing a playing track stops the output and keeps presets, source files and snapshots. The iPhone and iPad simulator tests import two stems through Files, remove both and recover each layer.

## BandLab migration and songwriting tools

The tests use synthetic signals, files exported by both builds and the bundled demo. No private BandLab account or project was used. This validates exported audio interchange. The app cannot retrieve a private BandLab session, restore MIDI notes or reconstruct automation.

| Feature | What the tests check |
| --- | --- |
| Import BandLab tracks | [Browser ZIP reader](../Web/tests/stem-archive.mjs) and Apple fixtures cover stored and DEFLATE data, nested folders, Unicode filenames, unsupported entries, wrong sizes and CRCs, archive limits, cancellation and retry. An invalid second file leaves the open mix unchanged. Adding the selection can be undone in one step. |
| Stem export | [Web exports](../Web/tests/session.mjs) are checked with Python’s ZIP reader and independent WAV parsing. The Apple tests read eight web files and the web tests read six Apple files. Independent FFmpeg decoding matched all 14 WAV data blocks sample for sample. The checks include mixed rates, timing, trims, dry and processed versions, mute, solo, inserts, bypass and floating-point headroom. |
| Timeline | [Browser editor](../Web/tests/arrange.mjs) and [Apple timeline](../Tests/EffBandLabStudioTests/TimelineTests.swift) tests check frame positions, zoom, edits, overlaps, preview and cancellation. Applying a replacement preserves the target’s insert settings. Undo restores the previous source. |
| Takes and comping | [Comp tests](../Tests/EffBandLabStudioTests/CompTests.swift) compare aligned phrases and complementary fades to independent frame data. [Studio tests](../Web/tests/session-studio.mjs) cover a second pass, interruptions, audition, selecting a take, preserving muted alternatives, saving a comp and undo. |
| Metronome and count-in | The browser simulates five minutes at 137 BPM. [Apple clock tests](../Tests/EffBandLabStudioTests/TempoTakeTests.swift) include a million-beat rounding check, looping, seeking, a count-in ending inside an input buffer, backing at a different rate and a long rack that must finish warming up before the playhead advances. |

Both the Apple and web guides include searchable steps for these workflows. The native iPhone and iPad checks save a ZIP in Files, relaunch the app, choose the saved archive, select the dry set from paired stems and confirm that the expected two layers reopen. The web app includes a dedicated import action on the home screen, in Layers and in the guide. In the installed Safari app the test exports two dry stems, saves the ZIP to Files, opens it through the guide, reviews two tracks, adds them to the demo and checks for four independent layers. It then removes all four, verifies the [empty studio](previews/web-app-empty-after-removal.png) can open or record new audio, undoes the final removal and verifies that export is available again.

[Import instructions](previews/web-app-import.png) · [iPhone track selection](previews/iphone-import-selection.png) · [iPad track selection](previews/ipad-import-selection.png) · [Safari ZIP review](previews/web-app-track-review.png)

## Live effects, sampler and project recovery

- The [live engine checks](../validation/live.md) found exact agreement in 136 native stream and offline cases and 40 layered Mix and Master playback comparisons through the final frame. A separate native and WebAssembly comparison covered 185 cases and 6,142,074 samples. The largest absolute difference was 2.98 × 10⁻⁸. The tests include finite drains, rapid edits, delay continuity, looping, seeking and processor resets.
- The studio tests change active track and master chains while playback continues. They verify per-track presets, bypass, preservation of dry audio, a deferred measurement and an export using the latest revision. The sampler tests exercise sample-accurate selections, edit undo, transposition, sustain and release, note stealing, dry audition and adding a recorded chord as another editable layer.
- The [project exchange checks](PROJECTS.md#file-format-for-contributors) load a web file in Swift and an Apple file in the web reader and studio. They check a shared source, mixed sample rates, trims, placement, active layer, reference, bypass and controls. Both directions also preserve a version 2 grid at 137 BPM with seven beats per bar and a two-bar count-in. The browser rejects 193 damaged, incomplete or unsupported project cases. Appending a layer retains the open timeline draft and its undo history. Reversing a conflicting layer edit can restore a temporarily hidden draft. A separate restore and re-export in the web studio produced the same WAV, byte for byte. Tests cover invalid lengths, corrupted audio and manifests, quota failure, concurrent saves, retaining the previous version and a failed render during restore.
- The iPhone and iPad simulator tests include layer creation, insert controls, sampling, a saved snapshot and its restore review. [iPhone backups](previews/iphone-backups.png) · [iPad backups](previews/ipad-backups.png)
- The native iPhone simulator saved the bundled demo to Files, quit, relaunched with an empty studio, picked the file, displayed the review and [restored a playable project](previews/iphone-file-restored.png). The browser reader decoded the 8,467,753-byte file. All 2,116,800 channel samples matched an independent decode of the stereo demo. The UI test covers the full system save panel, including the suggested filename used when preparing the file.

## Safari and the public site

- All 58 published files were checked with anonymous HTTPS requests. The check follows the host’s index redirect, verifies JavaScript and WASM media types, and factors out a host-injected browser check from the HTML comparison. The 56 cached app assets exclude the worker itself and the optional codec source ZIP. A real browser upgrade activated the next build, cleared its predecessor’s scoped cache and left the active page intact.
- A disposable iOS 26.5 iPhone 17 simulator opened the [public site](https://effbandlab.lol) in Safari and installed it with **Open as Web App**. Both Safari and the icon launch exercised the guide, BandLab importer, preset panel, microphone selector, demo layers, tempo, timeline duplication and undo, mute, Original/Master, export and stem selection. The software keyboard stayed closed when opening Export. [Home Screen studio](previews/web-app-home.png) · [Recording setup](previews/web-app-record.png) · [Export](previews/web-app-export.png)
- The Home Screen app exercised [inserts](previews/web-app-inserts.png), [sample editing](previews/web-app-sampler.png), the [instrument](previews/web-app-keys.png), [local saves](previews/web-app-backups.png) and restore. A project downloaded from the public build was saved to Files, selected through the [file picker](previews/web-backup-picker.png), [reviewed](previews/web-backup-review.png) and [reopened with two layers](previews/web-app-reopened.png). In a separate local run, the Mac studio opened the iPhone simulator’s 16,935,153-byte project, restored it, saved a snapshot and wrote a new project file. The web reader verified all layer settings, master controls and 4,233,600 dry channel samples against the first file and independently decoded demo and surf sources.
- A [muted Safari AudioWorklet](previews/safari-live.png) at 48 kHz verified independent track and master gains, live changes, a keyboard through both racks, dry audition and a four-note bounce. A local [offline recovery test](previews/safari-recovery.png) disabled asset delivery after installing the app, reopened a fresh page, restored the newest and previous saves and checked the portable audio.
- In Safari, a download of the local release candidate’s demo master produced a 24-bit stereo WAV with 1,058,400 frames at 44.1 kHz in the disposable simulator. Separate in-memory MP3, AAC and ALAC round trips each yielded 1,058,400 frames. A generated AudioWorklet signal captured all 45,001 samples exactly with a silent output. [Safari audio report](previews/safari-audio.png)
- On the installed web app, **Open in… → Save to Files → On My iPhone → Save** kept a WAV byte-for-byte identical to Safari’s download. After returning from the [preview](previews/web-app-download.png), **Done** closed the dialog and the next export opened without triggering the keyboard. Successive saves produced MP3 at 320 kbps, M4A with AAC at about 255 kbps and M4A with 24-bit Apple Lossless. FFmpeg decoded all 1,058,400 intended stereo frames per file at 44.1 kHz, respecting the AAC container duration. At zero offset, the MP3 and AAC correlations with the WAV were 0.99987 and 0.99904 respectively. Apple Lossless decoded identically to the WAV.
- An isolated test page replaced the device list with two synthetic inputs and generated a real Web Audio stream. Safari’s input test added, removed, reconnected and selected a virtual USB device, ran a count-in, captured two takes at 48 kHz, selected the earlier take, kept both passes, placed the result with a 0.25 s offset, checked every stereo sample and decoded its 24-bit master. [Safari input report](previews/safari-inputs.png)
- The BandLab translator handled two public eight-effect presets. A Safari run entered a real public link in **Import from BandLab**, displayed all eight converted effects and completed **Save & apply**. This establishes link compatibility for the examples. The local processors approximate those effects. It does not establish sonic equivalence or guarantee future service access.
- The independent native and WASM insert checks cover 16 processing types, mixed chains up to 20 stages, validation boundaries, near-empty inputs, cancellation and recovery. See [engine notes](../Web/engine/README.md). A preset with no translated effect can never masquerade as an imported chain.

## Vocal demo and personal presets

The apps share a 24-second stereo FLAC with 1,058,400 frames at 44.1 kHz. Source measurements in the app were −18.7 LUFS and −3.6 dBTP. The automatic Universal master measured −13.0 LUFS. The [Shoreline Voice preset](Shoreline-Voice.effbandlab.json) gave the speech more midrange presence, widened the surf and kept additional peak headroom. It uses manual gain, so check levels when using it on other recordings.

The table shows the unmodified output of the native workflow with that preset. FFmpeg decoded the same duration for each file and measured the following levels.

| File | Bytes | kbps | True peak in dBTP | Integrated LUFS | Correlation with WAV |
| --- | ---: | ---: | ---: | ---: | ---: |
| `Master.wav` | 6,350,444 | 2,116.8 | −1.525 | −15.714 | 1.000000 |
| `Master-MP3.mp3` | 962,350 | 320.0 | −1.361 | −15.712 | 0.999842 |
| `Master-AAC.m4a` | 770,170 | 254.9 | −1.320 | −15.743 | 0.998908 |
| `Master-ALAC.m4a` | 4,650,208 | 1,549.5 | −1.525 | −15.714 | 1.000000 |

- The WAV and ALAC masters decoded to identical 24-bit PCM. The original WAV matched the bundled FLAC sample for sample. The archive also includes the preset, credits and measured file hashes.
- The Apple workflow loaded the demo, recalled the starter, changed the midrange and recalled the preset at 9 seconds while monitoring Original with Match level enabled. The stored master was recovered at the same playhead position. A switch to the test signal retained the controls.
- The single-file web studio imported the Apple preset, saved a new variation, compared the original and master and recalled the original settings. Its 32-bit float render differed from the Mac reference by at most 7.46 × 10⁻⁹ per sample. The harness used a real worker and DSP in a simulated DOM.
- The Apple and JavaScript tests cover duplicate names, Unicode, invalid input, storage problems, renames, updates, deletion and sharing. The web parser rejected 103 malformed objects. A separate 1,024-case transfer check preserved all ten controls through JavaScript, Swift and back.
- On iOS 26.5, the iPhone 17 and iPad Pro 13-inch simulators exercised the demo, A/B selection, saving a named preset, relaunch, recall, switching tracks and opening Export. App-hosted tests exercised WebKit and JavaScriptCore. The four mastered files matched the Mac exports byte for byte and reopened at the correct rate and length. A separate VBR mono MP3 decoded on the iPad simulator with a signal-to-error ratio of 74.26 dB at zero offset relative to FFmpeg.

## Diagnostic export

The native studio loaded an MP3 of a 12-second stereo noise signal and matched it to a separately rendered AAC reference at 44.1 kHz. The test used Universal at 50% intensity and 70% reference matching. With **Original** and **Match level** still enabled, each saved file matched a direct render of the selected master. This checks that monitoring choices stay out of exports.

FFprobe checked the format and stream count. FFmpeg decoded each output to 529,200 stereo frames at 44.1 kHz. Apple `afinfo` also reported 529,200 valid frames for the three compressed files. FFmpeg's `ebur128` filter measured the decoded results.

| File | Bytes | kbps | True peak in dBTP | Integrated LUFS | Correlation with WAV |
| --- | ---: | ---: | ---: | ---: | ---: |
| `Master.wav` | 3,175,244 | 2,116.8 | −1.012 | −14.090 | 1.000000 |
| `Master-MP3.mp3` | 482,742 | 320.0 | −0.867 | −14.106 | 0.997204 |
| `Master-AAC.m4a` | 385,186 | 254.5 | −0.838 | −14.188 | 0.994044 |
| `Master-ALAC.m4a` | 2,725,538 | 1,816.3 | −1.012 | −14.090 | 1.000000 |

The ALAC and WAV decodes were byte-identical. Both contain the same dithered 24-bit PCM. The MP3 and AAC peaks rose by 0.145 dB and 0.174 dB on this signal. The limiter ceiling applies to PCM before encoding. Bitrates, compression ratios and peak changes depend on the recording. Correlation checks timing and waveform agreement. It cannot establish perceived sound quality.

The local `dist/EffBandLab-Codec-Check.zip` contains those four files, `Measurements.csv` with the encoded and decoded SHA-256 digests and a short guide. The archive is generated from the Swift workflow by [package-examples.py](../Tests/codecs/package-examples.py).

## Codec tests

| Test | Result |
| --- | --- |
| Swift suite | All 125 tests passed, including 12 compressed audio and workflow tests, nine preset tests and the bundled vocal workflow |
| Independent imports | 12 tagged MP3, AAC and ALAC files at 44.1/48 kHz mono and stereo, plus four matched AAC controls with perceptual noise substitution disabled |
| Independent app exports | 12 files, all with the expected decoder frame count. Peak markers at the start, buffer boundaries and end shifted at most one sample |
| Native and web comparison | 12 exports, 2,276,522 bytes identical. Apple and web used separate PCM readers and block sizes of 32,768 and 3,571 frames |
| Encoder matrix | 65 rate, channel and length cases, including one frame. 1,200,253 stereo frames decoded with exact lengths. Apple verified 54 packet-table counts. Lowest first and last burst correlations were 0.95391 and 0.95996 |
| Adaptive ALAC compression | 18 additional fixtures with 415,944 frames. Both decoders matched the 24-bit WAV samples across 91 compressed and 26 plain packets |
| External ALAC files | 40 independent files, 735,880 frames of 16/24-bit audio matched the original PCM and FFmpeg. 24 malformed files and packet layouts were rejected |
| M4A edits | Three AAC and five ALAC files with independent start and end edits reproduced exact PCM slices in the native, web and CLI checks |
| Web import | 20 reads, 1,845,070 frames compared to FFmpeg. Includes eight simulated padded decoder cases. 36 truncated files rejected. Seven lower MP3 rates from 8 to 32 kHz preserved |
| Web and iOS encoder resources | 16 block transfers through the packaged Apple bridge matched the worker encoder byte for byte. The bridge test ran under Node |
| CLI | 50 general checks and 118 compressed-audio checks passed, including file replacement guards and failure cleanup |
| Native header handling | 9,150 MP3 and 336 M4A cases passed with AddressSanitizer and UndefinedBehaviorSanitizer |

A second, longer test exported 7,938,257 frames per format at 44.1 kHz, a little over three minutes. The first and last blocks, buffer boundaries and interior points were checked against the source. The lowest zero-shift correlations across 42 channel windows were 0.992148 for MP3 and 0.955386 for AAC. Each window agreed more closely at zero shift than at any tested sample or packet offset. All 15,876,514 ALAC channel samples matched the 24-bit WAV output and the bundled decoder. The ALAC file occupied 40,002,923 bytes. The same signal used 47,645,680 bytes with plain ALAC packets.

The command-line and studio paths check declared lengths conservatively. An untagged MP3 or an M4A box extending to EOF can lack enough information to detect a short copy. Such inputs depend on the decoder. Unsupported edit lists and multitrack media can also require the system decoder.

## Studio and signal processor

- The packaged HTML test started the actual worker, selected all eight profiles, exercised A/B, gain, looping, reset, rollback and matching, generated typed downloads and reimported MP3 and both M4A codecs. It canceled AAC, immediately exported MP3 and checked source preservation during sample-rate conversion. The hosted service worker test checked all 56 cached resources and verified that user files were excluded.
- Tests cover a 96 kHz input converted to 48 kHz MP3 and explicit 44.1 kHz output in five formats. Input duration and the device frame limit determine eligible conversion rates. For long 8 kHz recordings the tests cover 48, 44.1 and 32 kHz defaults as well as the case where none fit.
- The WebAssembly processor matched native results across 73 renders, eight reference matches and 7,677,034 channel samples with a maximum absolute sample difference of 5.96 × 10⁻⁸. Nine sample-rate conversions compared another 386,944 samples with a maximum difference of 1.50 × 10⁻⁸ or less.
- The [C++ suite](../validation/README.md) passed 13 release groups and the same 13 with address and undefined-behavior checks. The three threaded player groups passed ThreadSanitizer. Limiter checks covered 336 stress cases. The maximum integrated loudness difference in 18 FFmpeg comparisons was 0.009 LU.
- The [FLAC suite](../Tests/flac/README.md) passed 52 round trips covering 8,602,404 stereo frames and 24 independent streams. It rejected 93 invalid or truncated streams.

## Environment limits

Core Audio and the offline mixer were available for the final run. The native MP3 timing check caught a 529-frame double trim on tagged files when Apple had already compensated the synthesis delay. The reader now distinguishes that decoder from an untrimmed PCM path. The AAC tests separately check the two decoders with and without perceptual noise substitution, which can generate different samples even at the same timing. The bundled ALAC decoder and all three export encoders ran locally. The Mac sandbox may limit the optional FFmpeg fallback.

The automated web workflow used a simulated audio device, with FFmpeg behind the test Web Audio interface. Headless Chrome separately exercised the interface, local preset storage and [actual browser audio decoders](previews/browser-codecs.png). A worker mastered the vocal demo with the imported JSON preset. The test compared fresh MP3, AAC and ALAC exports to a 24-bit WAV at zero offset. Chrome Web Audio delivered all 1,058,400 frames per channel for MP3 and AAC with correlations of at least 0.999840 and 0.998897 respectively. The built-in ALAC reader returned the exact WAV samples. These tests used generated or bundled material. Real microphone routing, acoustic feedback, Bluetooth latency, long takes under memory pressure and the system save panels on a physical phone still require device testing. See the [interface report](FRONTEND.md).

The universal Mac app and CLI passed local signature and architecture checks. The unsigned iOS device build linked for ARM64, and the simulator build linked for ARM64 and x86-64. Both contained the icon catalog, expected codec resources and identical FLAC demo. Physical iOS hardware and a signed device build remain untested. See [distribution notes](DISTRIBUTION.md).

## Repeat the checks

From a source copy on a Mac with Xcode, FFmpeg, FFprobe, Node and Python 3, run the following.

```sh
npm ci --prefix Web/tests --ignore-scripts
validation/check-codecs.sh
scripts/build-wasm.sh --check
node Web/tests/verify.mjs
validation/check-core.sh all
validation/check-recording.sh release
validation/check-recording.sh sanitizers
node validation/check-live.mjs --sanitizers
sh validation/live-layers.sh --sanitizers
node validation/check-fx.mjs --sanitizers
python3 Tests/flac/roundtrip.py
```

The first script builds its own fixtures, runs the Swift suite, exchanges portable projects and aligned ZIP stems, packages examples and verifies the CLI and web implementations. It leaves the web files, vocal files, diagnostic package and CLI in `dist`. The WASM binary comparison requires a matching compiler and linker. The [codec notes](../Web/codecs/README.md) list the pinned upstream packages for verifying the encoder assets separately.

To exercise the browser's own decoders, serve [the browser check](../Web/tests/browser-audio.html) over local HTTP. The following commands stage only the built web resources, test page and starter JSON in a temporary directory. Open `http://127.0.0.1:8021/Web/tests/browser-audio.html` and wait for all three results. Stop the server with Control-C.

```sh
check="$(mktemp -d)"
mkdir -p "$check/Web/tests" "$check/docs"
unzip -q dist/EffBandLab-Web.zip -d "$check/Web"
cp Web/tests/browser-{audio,inputs}.html "$check/Web/tests/"
cp docs/Shoreline-Voice.effbandlab.json "$check/docs/"
python3 -m http.server --bind 127.0.0.1 --directory "$check" 8021
```

The [input test](../Web/tests/browser-inputs.html) runs only on localhost. Choose **Run input checks**. It installs a generated source before making any recorder call. It exits if that replacement fails.

After `validation/check-codecs.sh`, use XcodeGen and an installed simulator runtime for the optional iOS checks. Each command creates and removes a dedicated simulator and a temporary project.

```sh
validation/check-ios.sh
validation/check-ios.sh com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB
validation/check-safari.sh --public
```

The Safari script uses the installed iPhone 17 runtime and English UI labels. It checks that the GitHub and coffee links appear without opening either site during the recording or download tests. The `--public` option runs the installation workflow against the public site. Omit it to use the local packaged site. The codec, live processing, input and offline recovery tests always use a loopback server with camera and microphone permissions disabled. No personal Safari profile is used. Set `EBL_SIM_RESULTS` to a fresh absolute directory to retain the UI test bundles.

To repeat the full Swift suite and keep the test outputs, choose a fresh temporary directory.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
work="$(mktemp -d)"
export EBL_CODEC_FIXTURES="$work/inputs"
export EBL_SNAPSHOT_DIR="$work/previews"
export EBL_PORTABLE_FIXTURES="$work/projects"
export EBL_STEM_FIXTURES="$work/stems"
npm ci --prefix Web/tests --ignore-scripts
python3 scripts/build-web.py
node Web/tests/project.mjs
node Web/tests/session.mjs
python3 Tests/codecs/generate-fixtures.py "$EBL_CODEC_FIXTURES"
xcrun swift test -c release -j 2 --scratch-path "$work/swift"
python3 Tests/codecs/generate-fixtures.py "$EBL_CODEC_FIXTURES" --verify-exports
python3 Tests/codecs/package-examples.py "$EBL_CODEC_FIXTURES"
python3 Tests/codecs/package-examples.py "$EBL_CODEC_FIXTURES" --vocal
node Web/tests/presets.mjs
node Web/tests/bandlab.mjs
node Web/tests/recorder.mjs
node Web/tests/microphones.mjs
node Web/tests/layers.mjs
node Web/tests/project.mjs
node Web/tests/session.mjs
node Web/tests/arrange.mjs
node Web/tests/stem-archive.mjs
node Web/tests/studio.mjs
node Web/tests/bridge.mjs
```

## Live device checks

1. Start at a low playback volume. Open the diagnostic MP3 and compare Original and Master. Seek near the start and end, then loop and switch between the two takes.
2. Add the AAC file as a reference. Check that the timeline stays on the source. Cancel an export, then save one file of each codec through the normal system panel.
3. Reopen each result in the studio and a separate player. Confirm a stereo 12-second duration at 44.1 kHz and check both ends for an added pause. Keep the AAC and ALAC files side by side.
4. With headphones at a low level, connect a mic you control. Check the selected name and meter before keeping a short dry take. Try stopping, discarding, recording at the playhead and exporting. After keeping a take, open Record again and confirm that the same device is selected. Disconnect and reconnect it, then check the selected route. Repeat with a different mic to check for an unintended fallback.
5. On iPhone and iPad, repeat with Files and an actual device audio route. Confirm that large text fits the export sheet. In a hosted browser, reload offline and try the second download link if the automatic download was blocked.
