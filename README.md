# EffBandLab

[Open the studio](https://effbandlab.lol) · [Source on GitHub](https://github.com/judewashere/EffBandLab) · [Buy me a coffee](https://buymeacoffee.com/judealxnder) · [Run from source](#run-from-source) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE) · [Third-party credits](THIRD_PARTY.md)

EffBandLab is an open-source audio studio for the web, macOS, iPhone and iPad. [Bring in an old BandLab song](#bring-in-a-bandlab-project), record several takes and arrange up to eight layers. Play samples as an instrument and adjust track and master effects while you listen. [Back up the editable project](#back-up-a-project), [export aligned stems](#export-stems) or save a stereo master as WAV, FLAC, MP3 or M4A.

The [public PWA](https://effbandlab.lol) runs without an account. It uses the same C++20 processor as the Apple apps, compiled to WebAssembly. The studio processes audio on your device.

![EffBandLab web mixer with the vocal and ocean surf on separate layers](docs/previews/web-mixer.png)

## First session

1. [Open EffBandLab](https://effbandlab.lol) and choose **Try vocal demo**. Press **Play**. In **Layers**, solo **Spoken vocal**, turn Solo off and lower **Ocean surf**.
2. Try **FX → Track** on the vocal, then switch to **Master** to process the full mix. Use bypass to hear the difference.
3. Set the [tempo](#set-tempo-and-count-in), [record a take](#record-from-a-microphone) or [edit a clip](#arrange-clips-and-crossfade). Add the result to the mix.
4. Choose **Backups** to keep an editable copy. Choose **Export master** for a file you can play or share.

Choose **Guide** in the studio to search the built-in instructions. On the web, press **?** outside a text field. On Mac, iPhone or iPad, look for **Studio guide**, **Guide** or the book icon in a tool. The guides also work offline once the app is installed.

### Start with an empty studio

1. Open **Layers** and select the track you want to remove.
2. On the web, tap **Remove** below the layer controls. In the Apple apps, tap the trash icon and confirm **Remove layer**. Repeat until the last layer is gone. Playback stops and the opening screen returns.
3. To bring the last track and its settings back, tap **Undo removal** before starting another mix or closing the app. Use **Undo** in Layers to restore earlier removals.

Saved backups, presets and source files stay available. See **Undo removal** in the [installed web app](docs/previews/web-app-empty-after-removal.png) or the [native iPhone app](docs/previews/iphone-empty-after-removal.png).

## Bring in a BandLab project

The quickest way to keep your vocals, backing and other parts separate is to download the tracks together. A **stem** is an audio file for one part of the song.

1. On BandLab web, open **Library**, choose the song, then **⋯ → Download Stems**. Choose WAV if available. On a phone, open **Studio → Mix View** and use **⋯** on each track to export WAV or M4A to Files. See [BandLab’s download instructions](https://help.bandlab.com/hc/en-us/articles/115002959774-Downloading-Mixdowns-and-Tracks).
2. In EffBandLab, choose **Import BandLab tracks** on the opening screen or in **Layers**. Select **Choose ZIP or tracks** on the web or **Choose files or ZIP** in the Apple apps. Pick the ZIP directly, or select several audio files together. You can also drop a ZIP onto the web studio.
3. Review the filenames, choose the parts you want and tap **Import**. The button shows how many tracks you selected. Each becomes a layer starting at 0:00. Keep any leading silence so the parts line up. Use **Solo** to check them, set the original BPM if you know it and [save a project backup](#back-up-a-project).

A mix holds eight layers, including any already open. For a larger song, export related parts together or choose just the ones you need. If a ZIP is unavailable or the app reports a skipped file, extract it first and select WAV, AIFF, FLAC, MP3 or M4A files. On a phone, smaller groups can help with memory limits.

Keep the original BandLab project for MIDI notes, automation, editable effects, revisions and individual region cuts. Export instrument parts as audio. Effects you hear in a stem stay in the recording. To adjust effects here, use dry stems and [import the FX preset separately](#import-a-bandlab-preset). The track importer runs locally, needs no BandLab sign-in and cannot open a song URL.

[Web import screen](docs/previews/web-app-import.png) · [Select tracks on iPhone](docs/previews/iphone-import-selection.png) · [ZIP selection in the Home Screen app](docs/previews/web-app-track-review.png)

**Just want to master the song?** Download one stereo mixdown from BandLab and choose **Open audio**.

## Run from source

From the repository root, serve the development version with Python 3.9 or later. It uses the checked-in WebAssembly and audio assets.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory Web
```

Open [the local studio](http://127.0.0.1:8000/). Choose **Try vocal demo** to hear the example or **Record** to select a microphone. Use **Ctrl+C** in the terminal to stop the server.

For a standalone HTML file and a static web package, run `python3 scripts/build-web.py`. For the native apps, open `EffBandLab.xcodeproj` in Xcode. See [build and verification](#build-and-verify), [release instructions](docs/GITHUB.md) and [hosting options](docs/DISTRIBUTION.md). A clean checkout includes checked-in encoder resources and their source archives.

## Moving to effbandlab.lol

Your saved projects stay with the browser or Home Screen app that created them. Open your original app or the [previous address](https://effbandlab.nuttypitch64.chatgpt.site) in that browser. Choose **Backups → Download backup**, then open [effbandlab.lol](https://effbandlab.lol) and choose **Backups → Open backup**. Check the layers and save the project there. Export personal presets separately. Keep the original installation until you have checked the new copies.

## Use Safari as an app

Open the [public studio](https://effbandlab.lol) in Safari. On iPhone tap **Share → Add to Home Screen**, turn on **Open as Web App** if available and tap **Add**. In the compact toolbar, tap **…** to find Share. If needed, expand the share sheet with **View More**. On Mac choose **File → Add to Dock**. See [Apple’s iPhone guide](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios) and [Mac guide](https://support.apple.com/en-us/104996).

The app caches its tools and demo after the first successful online installation. Local projects and presets can live in separate storage in Safari, the Home Screen app and the single-file edition. Use a [project backup](#back-up-a-project) to move a session between them. Export your preset library entries separately.

To save a mix, choose **Export → Format → Download**. If the Home Screen app shows a [file preview](docs/previews/web-app-download.png), choose **Open in… → Save to Files**, select a location and tap **Save**. Close the preview with **×**, then tap **Done** to return to the studio.

## Set tempo and count in

Choose the **BPM** value next to the metronome or in recording setup. Enter 30–300 BPM or tap several beats on **Tap tempo**. Set 1–12 beats per bar and a grid of a whole, half or quarter beat. Adjusting the grid keeps the recorded audio at its original speed.

- Turn on the metronome to hear the beat during playback and recording. The first beat of each bar is accented. On the web, **M** toggles the click.
- Choose **Off**, **1**, **2** or **4** bars for the recording count-in. The countdown works with the continuous click off. Recording and play-along start together after the last count.
- **Snap** aligns timeline edits to the grid. On the web, use **Layers → Name, timing & trim → Snap start** to move an existing layer. On Apple, turn on the grid and snap to seek by the chosen interval.

The click stays out of recorded audio, masters and stems. Use headphones so the mic cannot pick it up from speakers. Project backups remember the tempo, beats per bar, subdivision, snap and count-in. Each session has its own click switch, volume and grid visibility. [Tempo controls on iPhone](docs/previews/web-app-tempo.png)

## Record from a microphone

1. Tap the red **Record** next to **Open audio** or **Play**. Opening setup never requests microphone permission.
2. Connect the desired mic. Open **Microphone** and select its name. If names are hidden, choose **Find microphones** and grant access. On the web this briefly opens and releases an input to identify devices. It saves no recording. **Refresh** rescans when a browser misses a device change. On iOS, use **Find microphones** to check available routes.
3. The studio remembers your choice between takes in the current browser tab or Apple app window. It keeps the selection in memory and leaves microphone IDs out of presets. Choose **System default** to clear the selection and follow your device’s routing. If a named mic is disconnected, reconnect it or explicitly select another input. A browser that cannot confirm a requested mic will ask you to use System default. Availability depends on the OS, adapter, interface and [browser permissions](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/enumerateDevices).
4. With a backing track, choose the beginning or move the playhead and start there. Use wired headphones and enable play-along to hear the backing without feeding the live mic into the speakers. Tap **Start recording**, watch the meter and keep the app in front. Tap **Stop** when finished.
5. On the web choose **Listen**, then **Add layer** or **Discard**. On Apple choose **New track** or **Overdub**, preview the take and choose **Use take**. An overdub gets its own layer with separate inserts. Web capture is mono. Native apps accept mono or stereo and use the first pair on larger interfaces. The native take limit is five minutes or the available recording budget, whichever is shorter.

In the [recording panel](docs/previews/web-app-record.png), use the [input picker](docs/previews/web-device.png) for one microphone at a time. Record different inputs in successive takes. Adjust start time to compensate for hardware latency. The web studio also lets you trim a layer. See the [web recorder API](Web/engine/README.md) and [native capture checks](validation/recording.md).

## Keep takes and make a comp

A **comp** combines your favorite phrases from different takes into one performance.

1. After **Stop**, choose **Another take → Start recording**. Keep the same start point and count-in for each pass. Select a take and choose **Listen** or **Preview** to compare.
2. To keep every pass, leave **Keep alternate takes as muted layers** checked on the web or enable **Keep all takes as layers** on Apple. Choose **Keep all**. The selected take plays and the alternates stay muted in **Layers**.
3. To combine passes, select the best starting take and choose **Comp takes**. Pick another source take, mark a phrase and audition it. On the web, set **Start**, **End** and **Blend**, then **Use section**. On Apple, set **In**, **Out** and a short crossfade, then **Use range**. Repeat as needed and undo a change if a join sounds abrupt.
4. On the web choose **Add layer**. On Apple save the comp as a take, then keep the chosen take or all takes. Check the alternates in **Layers** before you back up.

The take tray is temporary. Three originals and one comp need four free layers. If space is tight, save the originals as layers in a separate project before committing just the comp. Canceling an extra pass lets you return to the takes already in the tray.

## Arrange clips and crossfade

Select a layer and open **[Timeline](docs/previews/web-app-timeline.png)**. The editor uses dry audio. Place the playhead inside a clip and tap **Split**. Zoom in for precise changes. **Duplicate** repeats a clip. Use **Undo** or **Redo** in the editor as you work.

| Task | Web and installed PWA | Mac, iPhone and iPad apps |
| --- | --- | --- |
| Move a clip | Drag its body or enter **Position** in seconds or frames. | Set an exact frame or move the clip to the playhead. Covered audio is replaced. |
| Trim or borrow a phrase | Drag an edge or enter **Take in** and **Take out**. In **Comp takes** select a source range. | Set **In** and **Out** on a source, then choose **Use range**. Out is the first excluded frame. |
| Smooth a join | Overlap two clips and choose **Crossfade**. For a single edge, set **Fade in** or **Fade out** in milliseconds. | Set a crossfade when inserting a range. Shorten it for very short phrases. |
| Keep the source | **Add layer** renders the edit and mutes contributing layers. | Add the edit as a new layer and check which originals are audible. |

Play the edited audio before applying it. **Replace** keeps the target layer’s mix settings and inserts while changing its source audio. Save a backup first if you need the earlier version. A backup stores the applied result as audio. On the web you can close Timeline, import more layers and continue the same draft. If changing a source’s timing hides the draft, undo that change in Layers. Apply the edit before backing up, replacing sources or closing the app.

## Export stems

Open **Export master → Export stems** or **Layers → Export stems** on the web. [See the selection screen](docs/previews/web-app-stems.png). In the Apple apps choose **Export → Stems**. The ZIP contains stereo 32-bit float WAVs at the project sample rate.

| Mode | What each file contains |
| --- | --- |
| **Dry** | The layer’s audio with applied edits, trims and start position, before inserts, volume and pan |
| **Processed** | The same timing with active track inserts, volume and pan |
| **Both** | Separate dry and processed files for each selected layer |

**Audible** follows mute and solo. **All** includes muted takes and layers outside the solo group. Use **None** to start an individual selection. Check for private or discarded takes before sharing. Choose **Download ZIP** or save through Files.

Every WAV covers the same project duration. Line the files up at zero in another editor, or open the ZIP again with **Import BandLab tracks**. Use one version per part to avoid doubling it. Start with low monitoring volume because processed stems can exceed 0 dBFS. Master inserts, the mastering profile, reference matching, limiter and click stay out of stems. For a listening copy with those mastering choices, export the stereo master.

## Back up a project

Open **Backups** in the toolbar (the mint history button on small screens) or press **⌘S / Ctrl+S**. Add any pending takes, comps, timeline edits, slices or keyboard performances to your mix first.

| What you want to keep | Web and installed PWA | Native Mac, iPhone and iPad |
| --- | --- | --- |
| An editable project file | **Rename** if needed, then **Download backup** | **Save project backup** |
| A recovery copy here | **Save here** or enable **Autosave until I close this project** | **Save snapshot** |
| A previous project | **Open backup** or use **Restore** or **Previous** beside a local copy | **Restore project from Files** or pick a snapshot |
| A finished stereo mix | **Export master** | **Export master** |

The portable `.eblproj` file includes the dry audio, muted layers, trimmed sections, any reference, timing, tempo grid, levels, effect chains and mastering controls. Custom grid settings need a version of EffBandLab with tempo support. Treat it like the original recordings when sharing. Review the title and layer count before you choose **Restore project**. Save a copy of the open mix first. Restoring replaces that mix and clears undo history.

On iPhone, if the app previews the file, choose **Open in… → Save to Files**, pick the destination and tap **Save**. To reopen it later, choose **Open backup** and browse to that file. [Backup controls on iPhone](docs/previews/web-app-backups.png) · [Project file guide](docs/PROJECTS.md)

**Keep a downloaded copy somewhere safe.** The PWA keeps the last two local saves per project. Its autosave is opt-in for the current session. Wait for **Saved here** before closing. The native apps keep two manual snapshots across projects. Browser storage may be cleared or reclaimed. A local save on a lost device cannot be recovered from another device. No account or cloud service is required.

## Live mixing and effects

1. Add up to eight layers. In the web demo, solo **Spoken vocal** and **Ocean surf** separately, then lower the surf. In the native apps choose **Layers → Add audio** to add another recording.
2. Choose **FX → Track** on the web or **Track FX** on Apple. Pick the channel and add an effect. Try a compressor followed by a short reverb. Open the effect to adjust its parameters. Move, duplicate, bypass or remove stages while listening.
3. Choose **Master** in the web rack or **Master FX** on Apple. This independent chain processes the sum once. Each channel and the master can hold up to 20 effects. The 16 types include parametric and graphic EQ, dynamics, delay, pitch, modulation and saturation.
4. Adjust channel volume, balance, mute, solo and start time. The web mixer also has trim controls and up to 32 undo/redo steps, subject to memory. The Apple mixer supports frame placement and undo for consecutive removals. Changes to the native arrangement that alter its structure stop playback.

**Signal path**

Dry audio → track inserts → level and balance → sum → master inserts → mastering profile and limiter.

**[Live FX](docs/previews/web-live-studio.png)** means the browser is processing audio as it plays. If the browser cannot stream the effects, **Rendered** identifies a measured preview. Pause to refresh full-track readings. **Match level** and reference matching can run measurements during playback. Auto gain uses the initial dry input so an insert boost stays audible. Exports always use the latest settings and may apply a final whole-file true-peak correction. Leave space at clip ends for delay and reverb tails.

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

Read the converted stages and warnings. **Save only** adds the preset to your library. **Save & apply** also changes the active sound. From the layer importer, **Save to layer** targets only the selected layer. Supported settings, order and bypass states are translated to local effects. Results are approximate. The review flags skipped stages and constrained values. The FX importer cannot read private links, account libraries, plug-in binaries or entire projects. For a song, use [Import BandLab tracks](#bring-in-a-bandlab-project). For a blocked or expired link, use the source FX JSON or obtain a fresh share link.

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
