# EffBandLab

[Open the studio](https://effbandlab.nuttypitch64.chatgpt.site) · [Run from source](#run-from-source) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE) · [Third-party credits](THIRD_PARTY.md)

EffBandLab is an open-source audio studio for the web, macOS, iPhone and iPad. Record vocals, mix up to eight layers, play a sample as an instrument and adjust track and master effects during playback. [Back up the editable project](#back-up-a-project) or export a stereo master as WAV, FLAC, MP3 or M4A.

The [public PWA](https://effbandlab.nuttypitch64.chatgpt.site) runs without an account. It uses the same C++20 processor as the Apple apps, compiled to WebAssembly. The studio processes audio on your device.

![Live track inserts on the spoken vocal, with the master selected](docs/previews/web-live-studio.png)

## Run from source

From the repository root, serve the development version with Python 3.9 or later. It uses the checked-in WebAssembly and audio assets.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory Web
```

Open [the local studio](http://127.0.0.1:8000/). Choose **Try vocal demo** to hear the example or **Record** to select a microphone. Use **Ctrl+C** in the terminal to stop the server.

For a standalone HTML file and a static web package, run `python3 scripts/build-web.py`. For the native apps, open `EffBandLab.xcodeproj` in Xcode. See [build and verification](#build-and-verify), [release instructions](docs/GITHUB.md) and [hosting options](docs/DISTRIBUTION.md). A clean checkout includes checked-in encoder resources and their source archives.

## Use Safari as an app

Open the [public studio](https://effbandlab.nuttypitch64.chatgpt.site) in Safari. On iPhone tap **Share → Add to Home Screen**, turn on **Open as Web App** if available and tap **Add**. In the compact toolbar, tap **…** to find Share. If needed, expand the share sheet with **View More**. On Mac choose **File → Add to Dock**. See [Apple’s iPhone guide](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios) and [Mac guide](https://support.apple.com/en-us/104996).

The app caches its tools and demo after the first successful online installation. Local projects and presets can live in separate storage in Safari, the Home Screen app and the single-file edition. Use a [project backup](#back-up-a-project) to move a session between them. Export your preset library entries separately.

To save a mix, choose **Export → Format → Download**. If the Home Screen app shows a [file preview](docs/previews/web-app-download.png), choose **Open in… → Save to Files**, select a location and tap **Save**. Close the preview with **×**, then tap **Done** to return to the studio.

## Record from a microphone

1. Tap the red **Record** next to **Open audio** or **Play**. Opening setup never requests microphone permission.
2. Connect the desired mic. Open **Microphone** and select its name. If names are hidden, choose **Find microphones** and grant access. On the web this briefly opens and releases an input to identify devices. It saves no recording. **Refresh** rescans when a browser misses a device change. On iOS, use **Find microphones** to check available routes.
3. The studio remembers your choice between takes in the current browser tab or Apple app window. It keeps the selection in memory and leaves microphone IDs out of presets. Choose **System default** to clear the selection and follow your device’s routing. If a named mic is disconnected, reconnect it or explicitly select another input. A browser that cannot confirm a requested mic will ask you to use System default. Availability depends on the OS, adapter, interface and [browser permissions](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/enumerateDevices).
4. With a backing track, choose the beginning or move the playhead and start there. Use wired headphones and enable play-along to hear the backing without feeding the live mic into the speakers. Tap **Start recording**, watch the meter and keep the app in front. Tap **Stop** when finished.
5. On the web choose **Listen**, then **Add layer** or **Discard**. On Apple choose **New track** or **Overdub**, preview the take and choose **Use take**. An overdub gets its own layer with separate inserts. Web capture is mono. Native apps accept mono or stereo and use the first pair on larger interfaces. The native take limit is five minutes or the available recording budget, whichever is shorter.

In the [recording panel](docs/previews/web-app-record.png), use the [input picker](docs/previews/web-device.png) for one microphone at a time. Record different inputs in successive takes. Adjust start time to compensate for hardware latency. The web studio also lets you trim a layer. See the [web recorder API](Web/engine/README.md) and [native capture checks](validation/recording.md).

## Back up a project

Open **Backups** in the toolbar (the mint history button on small screens) or press **⌘S / Ctrl+S**. Add any pending take, slice or keyboard performance to your mix first.

| What you want to keep | Web and installed PWA | Native Mac, iPhone and iPad |
| --- | --- | --- |
| An editable project file | **Rename** if needed, then **Download backup** | **Save project backup** |
| A recovery copy here | **Save here** or enable **Autosave until I close this project** | **Save snapshot** |
| A previous project | **Open backup** or use **Restore** or **Previous** beside a local copy | **Restore project from Files** or pick a snapshot |
| A finished stereo mix | **Export master** | **Export master** |

The portable `.eblproj` file includes the dry audio, muted layers, trimmed sections, any reference, timing, levels, effect chains and mastering controls. Treat it like the original recordings when sharing. Review the title and layer count before you choose **Restore project**. Save a copy of the open mix first. Restoring replaces that mix and clears undo history.

On iPhone, if the app previews the file, choose **Open in… → Save to Files**, pick the destination and tap **Save**. To reopen it later, choose **Open backup** and browse to that file. [Backup controls on iPhone](docs/previews/web-app-backups.png) · [Project file guide](docs/PROJECTS.md)

**Keep a downloaded copy somewhere safe.** The PWA keeps the last two local saves per project. Its autosave is opt-in for the current session. Wait for **Saved here** before closing. The native apps keep two manual snapshots across projects. Browser storage may be cleared or reclaimed. A local save on a lost device cannot be recovered from another device. No account or cloud service is required.

## Live mixing and effects

1. Add up to eight layers. In the web demo, solo **Spoken vocal** and **Ocean surf** separately, then lower the surf. In the native apps choose **Layers → Add audio** to add another recording.
2. Choose **FX → Track** on the web or **Track FX** on Apple. Pick the channel and add an effect. Try a compressor followed by a short reverb. Open the effect to adjust its parameters. Move, duplicate, bypass or remove stages while listening.
3. Choose **Master** in the web rack or **Master FX** on Apple. This independent chain processes the sum once. Each channel and the master can hold up to 20 effects. The 16 types include parametric and graphic EQ, dynamics, delay, pitch, modulation and saturation.
4. Adjust channel volume, balance, mute, solo and start time. The web mixer also has trim controls and up to 32 undo/redo steps, subject to memory. Apple’s mixer supports frame placement and one undo. Changes to the native arrangement that alter its structure stop playback.

**Signal path**

Dry audio → track inserts → level and balance → sum → master inserts → mastering profile and limiter.

**Live FX** means the browser is processing audio as it plays. If the browser cannot stream the effects, **Rendered** identifies a measured preview. Pause to refresh full-track readings. **Match level** and reference matching can run measurements during playback. Auto gain uses the initial dry input so an insert boost stays audible. Exports always use the latest settings and may apply a final whole-file true-peak correction. Leave space at clip ends for delay and reverb tails.

On the web, **Original** includes the channel edits and inserts. In the native apps this comparison is called **Mix** for a layered arrangement. **Original** on a single unadjusted native layer plays the dry source. **Master** includes the final rack and profile. The studio keeps the source audio separate from these effects.

## Use the sampler

Select a layer and open **Sampler**. Drag over the waveform, zoom in, then enter the **In** and **Out** frames or move either edge one frame at a time. Out is the first excluded frame. Snap to a zero crossing to reduce clicks. Listen to the dry selection, then adjust fades, reverse or gain.

- **Web editor** also supports crop, cut, copy, paste, insert, delete, silence, normalization, DC removal and loop crossfades. **Replace layer** uses the entire edit with the channel settings intact. **Add slice** creates a separate layer from the selection. The sampler has its own undo and redo history.
- **Instrument** lets you set the root note, tuning, attack, decay, sustain, release and loop fade. Play multiple keys by touch or use **A W S E D F T G Y H U J K**. In the browser, **Z / X** shift octaves and **All off** releases the keyboard. The web instrument supports 24 voices. Apple supports 16 and can latch notes.
- **Record keys** captures a performance without using the microphone. Choose **Stop → Listen → Add performance** on the web or **Stop take → Add as layer** on Apple. The performance becomes dry audio. To keep working with a slice at its original pitch, add the slice itself.
- For live keyboard effects on the web, open **Instrument → Monitor** and choose **Master** or **Track + master**. Scroll inside the panel on small screens. The latter also copies the inserts, level and pan to a new performance or pitched layer. **Listen** above the waveform still auditions the dry selection.

![The sampler playing four voices from a selected vocal region](docs/previews/web-sampler.png)

## Import a BandLab preset

In BandLab, use **FX → My Presets → Share** and copy the link. [BandLab’s preset sharing instructions](https://help.bandlab.com/hc/en-us/articles/6443820016665-Sharing-your-Effects-Presets) explain where to find it. In EffBandLab choose **My presets → Import from BandLab**. On the web you can also tap **BandLab FX** in Sound or use **Import from BandLab** in FX. Paste a public preset link or supported FX JSON. Set the delay tempo if applicable and choose **Review preset**.

Read the converted stages and warnings. **Save only** adds the preset to your library. **Save & apply** also changes the active sound. From the layer importer, **Save to layer** targets only the selected layer. Supported settings, order and bypass states are translated to local effects. Results are approximate. The review flags skipped stages and constrained values. Private links, account libraries, plug-in binaries and entire projects are outside the importer’s scope. For a blocked or expired link, use the source FX JSON or obtain a fresh share link.

A link review sends the preset identifier to BandLab over HTTPS. The app sends no audio, account credentials or local file paths. Pasted JSON is converted locally. Existing EffBandLab presets use **Import JSON**. New exports with effects use preset version 2. The original version 1 settings remain readable.

## Open a local build

- After building on macOS 14 or later, open `dist/EffBandLab.app`. The universal build supports Apple silicon and Intel. The supplied copy uses a local ad-hoc signature.
- For offline browser use, open `dist/EffBandLab.html` in a browser with WebAssembly, workers and Web Audio. The page embeds its processor, codecs, artwork and notices. It needs no server. Use the [web package](docs/DISTRIBUTION.md) for a hosted, installable version.
- For iPhone and iPad development, open `EffBandLab.xcodeproj` in Xcode and select the **EffBandLab iOS** scheme. The deployment target is iOS 17. See [build and distribution notes](docs/DISTRIBUTION.md) for signing and test limits.

The source archive contains the project, tests and build tools. Run the commands below to create `dist` from a source copy.

## Hear the vocal demo

Choose **Try vocal demo** and press Play. Turn on **Match level** and switch between **Original** and **Master**. Listen to the close, centered voice at the start, the waves behind the next lines and the fading vocal echoes near the end. Try **Clarity** for the consonants, then **Spatial** for the stereo image.

The 24-second demo uses two excerpts from [Kristin Hughes’s reading of Edgar Allan Poe’s *A Dream Within a Dream*, take 10](https://librivox.org/a-dream-within-a-dream-by-edgar-allan-poe/) and [Denis Chardonnet’s stereo surf recording, *Vagues et Sternes*](https://commons.wikimedia.org/wiki/File:DenisChardonnet_-_Vagues_et_Sternes.ogg). The [LibriVox recording is in the US public domain](https://librivox.org/pages/public-domain/) and the surf is CC0. The edit adds level automation, stereo delays and reverb. The app includes the stereo mix as a lossless FLAC. The web studio reconstructs the isolated vocal with a second, aligned surf file. The two layers recombine exactly. The original **Test signal** remains available for diagnostics.

For the example master, open **My presets**, import [Shoreline Voice](docs/Shoreline-Voice.effbandlab.json), then select the saved preset. On the web, choose **Apply**. It uses Spatial at 48%, a small midrange lift and a −1.5 dBTP ceiling. Listen to the original and four exports in `dist/EffBandLab-Vocal-Demo.zip`.

## Make a preset

1. Start with a profile and dial in intensity, tone, gain, ceiling and reference amount. You can save settings with or without a track loaded.
2. Open **My presets** from the web toolbar or the Apple profile panel. On Mac, iPhone or iPad, choose **Save as new**, name it and choose **Save**. On the web, enter a name and choose **Save new**. Names can contain up to 40 characters.
3. Select a saved row to recall it. In a browser, select the name and choose **Apply**. After further edits, use **Update** to replace the saved settings or save a new variation. Reset leaves the library intact.
4. Use **…** on Apple devices for rename, update, export and delete. The browser shows these actions below the selected preset. To move a preset between devices or browsers, export its JSON file and import it on the other device. Importing adds a new item and leaves the current mix alone until you recall it.

Use **Track presets** in a web channel rack to save or recall just that channel’s effects. Use **+ Add effect → Append saved FX** to chain a saved rack after existing stages. On Apple choose **Save rack** to save it with the current mastering settings, or **Import** in either rack to append just the effects. Recalling a master preset keeps the channel inserts intact.

Presets are local to the app or browser. Browser storage can depend on the exact page address, especially for local files. Export a copy before moving the page or clearing site data. A preset carries settings and an optional chain. Use a project backup to include audio, reference tracks and all the racks together.

![Saved presets and an edit to the active preset](docs/previews/presets-saved.png)

## Master a track

1. Start at a comfortable volume. Choose **Open audio**, drop one file, or try a built-in sample. Use the menu beside the loaded track title to switch to the vocal demo or the 12-second stereo noise signal.
2. Pick a profile and set **Intensity**. Adjust the low shelf, midrange and high shelf. Switch off **Auto gain** to set input gain manually. The ceiling applies to the rendered PCM.
3. Compare **Original** and **Master** at the same playhead position. **Match level** changes monitoring gain only. The meters follow playback. During live edits the web waveform shows the last measured mix until analysis catches up.
4. To match another recording, choose **Add reference**. Each track needs at least three seconds of measurable audio. **Amount** controls the influence on tone, width and level. A rejected file leaves the last usable track and reference in place.
5. Choose **Export master**, a format and a sample rate. The app re-renders the source at the chosen rate before limiting it. It saves the master even if Original is selected. In the browser, use the second download link if the first download is blocked.

Space toggles playback. A selects Original, B selects Master, and L toggles looping. The Mac app also supports ⌘O for Open and ⌘E for Export. In the browser, use the left and right arrows to seek five seconds or hold Shift for quarter-second steps.

## MP3 and M4A

![MP3 and both M4A choices in Export master](docs/previews/export-aac.png)

| Choice | Output | When to use it |
| --- | --- | --- |
| MP3 | MPEG-1 Layer III, 320 kbps CBR, `.mp3` | Broad player compatibility |
| M4A with AAC | AAC-LC, 256 kbps target, `.m4a` | A smaller listening copy. The measured average varies with the audio |
| M4A with ALAC | Apple Lossless, 24-bit, `.m4a` | Keep the same dithered PCM samples as a 24-bit WAV |

The interface labels imported MP3, AAC and ALAC separately. The suggested names for the two M4A exports include `(AAC)` or `(ALAC)` so you can keep both. MP3 supports 32, 44.1 and 48 kHz. AAC adds 64, 88.2 and 96 kHz. Lossless M4A supports integer source rates from 8 to 384 kHz. The app and browser default to the source rate when supported. Otherwise they try 48, 44.1 and 32 kHz in order and show which conversion fits the track. The CLI requires an explicit compatible `--rate` when converting an unsupported rate.

Lossy encoding can change levels and raise decoded peaks. Leave headroom for the player or delivery service. Use WAV, FLAC or ALAC when exact 24-bit PCM is important. See the [verification report](docs/VERIFICATION.md) for measured differences on the same source.

| Client | Input | Other exports |
| --- | --- | --- |
| Apple studio | Mono or stereo WAV, AIFF, FLAC, MP3 and M4A | WAV 16/24-bit PCM or 32-bit float, FLAC 24-bit, AIFF 24-bit |
| Web studio | Mono or stereo WAV, AIFF, FLAC, MP3 and M4A | WAV 16/24-bit PCM or 32-bit float, FLAC 24-bit |
| CLI | WAV, FLAC, MP3 and M4A | WAV 16/24-bit PCM or 32-bit float, FLAC 24-bit |

The Apple and web studios read standard single-track mono and stereo ALAC locally, including a single normal-speed edit to the beginning or end. MP3 and AAC import uses Apple audio services or the browser’s Web Audio decoder. The Mac code can also try a local FFmpeg when system decoding fails and execution is allowed. The studio export encoders are bundled. Only the CLI requires a separate FFmpeg executable for MP3 and M4A. It looks in `/opt/homebrew/bin` and `/usr/local/bin`.

Use local, unprotected audio. The app creates a new stereo file and omits artwork, tags and unrelated streams. It keeps full tracks in memory. The browser caps tracks at 14.4 or 36 million frames depending on device hints, roughly five or twelve and a half minutes at 48 kHz. Native limits scale with available physical memory. Close other projects or choose a shorter source if an import or rate conversion exceeds the budget.

## Command line

```sh
dist/effbandlab profiles
dist/effbandlab analyze 'Mix.mp3'
dist/effbandlab render 'Mix.m4a' 'Listening.mp3' --profile Universal --rate 48000
dist/effbandlab render 'Mix.mp3' 'Listening.m4a' --m4a-codec aac
dist/effbandlab match 'Mix.wav' 'Reference.mp3' 'Archive.m4a' --m4a-codec alac --amount 0.7
dist/effbandlab --help
```

The output extension selects the container. M4A defaults to AAC. The CLI refuses input and reference aliases, directories and links as destinations. It can replace an existing regular output file on success. Use a new name to preserve a previous export.

## Build and verify

On a Mac with full Xcode, Python 3 and Node, run these commands from the project root.

```sh
python3 scripts/build-web.py
scripts/build-mac.sh
scripts/build-cli.sh
```

The web packaging script uses the checked-in WASM and pinned encoder assets. It also regenerates the Apple JavaScript resources and offline notices. Run it after changing codec code. Run `xcodegen generate` after changing Apple target membership. The generated project is included. See [browser engine notes](Web/engine/README.md) for a rebuild of the shared DSP.

The full codec check requires Xcode, Node 22.13 or later, the test dependencies, FFmpeg and FFprobe. It generates its own fixtures and refreshes the local web, CLI, vocal demo and diagnostic packages.

```sh
npm ci --prefix Web/tests --ignore-scripts
validation/check-codecs.sh
```

- [Codec implementation, source provenance and license notices](Web/codecs/README.md)
- [Live signal path and timing tests](validation/live.md), [signal processor validation](validation/README.md) and [native microphone API checks](validation/recording.md)
- [Reproducible checks and platform limits](docs/VERIFICATION.md)
- [Interface previews and visual checks](docs/FRONTEND.md)
- [Build, signing and distribution](docs/DISTRIBUTION.md)

## License and attribution

Original EffBandLab code and documentation use the [MIT license](LICENSE). The [third-party notes](THIRD_PARTY.md) explain the separate terms for the encoders and demo recordings. [Contributions](CONTRIBUTING.md) are welcome. See [security reporting](SECURITY.md) for sensitive issues.

EffBandLab is independent of BandLab. The preset importer translates supported settings to local effects. Universal, Fire, Clarity and Tape were calibrated against [measured reference targets](validation/README.md#matching-and-reference-data). Natural, Spatial, Cinematic and Punch have no matching reference exports in the available set.
