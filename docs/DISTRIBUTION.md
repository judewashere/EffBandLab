# Local builds and distribution

The [web studio](https://effbandlab.lol) is publicly available over HTTPS without an account. Use Safari’s **Share → Add to Home Screen** on iPhone or **File → Add to Dock** on Mac. The packaged native builds are local. They have no Developer ID or App Store distribution signature. The provisional bundle identifier is `com.effbandlab.studio`. For a signed release, choose an identifier controlled by the developer and set the team in Xcode.

## Preserve work during an update

Use **Backups → Download backup** in the browser or **Save project backup** in an Apple app before moving the site, changing its domain, clearing storage or replacing a build. Keep the resulting `.eblproj` outside the deployment directory. Open it in the new studio and check the layers before removing the earlier copy. See [saving and recovering a project](PROJECTS.md) for mobile steps and the contents of a backup.

The PWA caches static resources and keeps up to two local saves per project when the user chooses to save or enables autosave. A different browser, installed app or origin can have a separate database. Apple apps keep the two latest manual snapshots across projects in their own container. Neither mechanism uploads a session to the site. Publish only the packaged static assets.

## Available packages

| File under `dist/` | Use |
| --- | --- |
| `EffBandLab.app` | Universal Mac app, locally signed with the hardened runtime and App Sandbox |
| `EffBandLab-macOS.zip` | The same app in a ZIP. Expand it with Archive Utility or `ditto -x -k` |
| `effbandlab` | Universal Mac command-line program |
| `EffBandLab.html` | Single-file offline browser studio with the demo, processor, codecs and credits embedded |
| `EffBandLab-Web.zip` | Static files for a web server, including the demo and a versioned service worker |
| `A-Dream-Within-a-Dream.wav` and `A-Dream-Within-a-Dream.mp3` | The 24-second stereo vocal mix before studio processing, in PCM and a listening copy |
| `Shoreline-Voice.effbandlab.json` | Transferable preset for the vocal demo. Choose **My presets** to import, then recall it |
| `EffBandLab-Vocal-Demo.zip` | Original WAV, preset, four mastered exports, measurements and credits |
| `EffBandLab-Codec-Check.zip` | Short WAV, MP3, AAC and ALAC exports of a diagnostic signal with a measurements table |
| `EffBandLab-Source.zip` | Studio sources, checked-in generated assets, local codec notices, project, docs and test tools |
| `EffBandLab-Codec-Source.zip` | Corresponding LAME and FFmpeg sources, license texts, bridges, bindings and build notes |
| `SHA256SUMS` | SHA-256 records for eleven files. Run `shasum -a 256 -c SHA256SUMS` inside `dist` |

The source package excludes user audio, archived research, compiled third-party applications, developer-specific settings, build products and npm test dependencies. The audio encoders include third-party WebAssembly modules. See [codec provenance and licenses](../Web/codecs/README.md). The [vendor directory](../vendor/codec-sources/) contains the two pinned upstream source archives. The [project license](../LICENSE) covers original code and documentation. See [third-party credits](../THIRD_PARTY.md) and [GitHub release steps](GITHUB.md). Review the exact licenses, the availability of corresponding source, replacement and relinking requirements and the intended distribution method before sharing a release. Keep the acknowledgments accessible offline. The hosted edition offers the corresponding [codec sources](https://effbandlab.lol/codec-source.zip) in the export dialog. [Source details](CODEC-SOURCE.md) list exact archives, build scripts and checksums.

## Rebuild on macOS

The generated Xcode project is included. The tested toolchain used Xcode 26.6, Swift 6.3.3, Node 26.15.1, Python 3 and FFmpeg 9.0.2. Use the full Xcode developer directory for Swift tests and Apple builds. The browser package needs Python 3 with the checked-in assets. The [DSP rebuild](../Web/engine/README.md) also uses Clang and an LLVM WebAssembly linker. `xcodegen generate` is necessary after changing target membership or `project.yml`.

```sh
python3 scripts/build-web.py
scripts/build-mac.sh
scripts/build-cli.sh
npm ci --prefix Web/tests --ignore-scripts
validation/check-codecs.sh
python3 scripts/package-source.py
python3 scripts/verify-release.py --write
(cd dist && shasum -a 256 -c SHA256SUMS)
```

Run `python3 scripts/verify-release.py` without `--write` to recheck a build. It extracts the Mac ZIP in a temporary directory, checks both binary architectures and signatures, compares local sandbox entitlements and dependencies, rebuilds the HTML in memory and compares the hosted and Apple resources with their sources. It checks the source archive against the allow-list, verifies both sets of masters against their measurement tables and compares the bundled starter preset and original WAV with the individual files. The manifest covers the exact local artifacts. Code signing and Xcode build metadata can vary on a new build.

### Mac

Open the application on macOS 14 or later. The CLI uses a local FFmpeg with libmp3lame, AAC and ALAC support in `/opt/homebrew/bin` or `/usr/local/bin` for compressed input and output. The studio includes local encoders. MP3 and AAC import uses system decoders first. A Mac FFmpeg fallback is available where execution is permitted. Sandbox restrictions can prevent that fallback from running. Standard ALAC tracks use the bundled reader first so playback edits are respected.

The app has a microphone usage description and the sandbox audio input entitlement. Device choice applies to the capture unit. Each studio window remembers its input until the window closes or the user chooses System default. The app leaves the Mac’s default input unchanged. Outgoing network access supports public preset lookups. The local signature has no Developer ID or notarization ticket. For broader distribution use a signing identity and the appropriate Xcode archive workflow. See [Apple's Mac distribution guide](https://developer.apple.com/macos/distribution/).

### iPhone and iPad

Open `EffBandLab.xcodeproj`, select **EffBandLab iOS**, select a signing team and choose an iOS 17 or later destination. The iOS version uses a private, in-memory WebKit context for MP3 and AAC encoding. Its bundled scripts receive sample blocks through [callAsyncJavaScript](https://developer.apple.com/documentation/webkit/wkwebview/callasyncjavascript(_:arguments:in:contentworld:)). ALAC uses JavaScriptCore directly. No webpage or encoder is fetched to render audio. The microphone purpose string is bundled for both Apple targets. iOS asks for access only on **Find microphones** or **Start recording**. When a preference is set, the input must match it before recording. An interruption ends capture. The app has no background recording mode.

The unsigned device and simulator builds included the icon catalog, local encoder resources and demo FLAC. The iOS 26.5 iPhone 17 and iPad Pro 13-inch simulators exercised recording setup and cancellation, the microphone picker, demo, preset import and recall, tempo and timeline editing, backup restore and round-trip stem ZIPs through Files. An app-hosted test checked the iOS encoders against the four macOS masters. Run `validation/check-ios.sh` after the codec checks for a repeat on a new disposable simulator. The run also writes a project to the simulator’s local Files folder and tests [restoring it after relaunch](PROJECTS.md#on-iphone-and-ipad-with-the-native-app). This requires XcodeGen and a compatible simulator runtime. No physical device, signed archive or App Store distribution was tested. No installable iOS package is included.

Before a release, repeat the [device checks](VERIFICATION.md#live-device-checks) and validate the archive in Xcode. Apple documents the [Team ID](https://developer.apple.com/help/glossary/team-id/), [TestFlight](https://developer.apple.com/testflight/) and [App Store submission](https://developer.apple.com/app-store/submitting/) workflows.

### Browser

Open `EffBandLab.html` locally in a browser that allows a Blob worker, WebAssembly and Web Audio. This edition has no service worker and needs no web server. If a browser blocks an automatic download, use the link that appears after encoding. Some browsers restrict audio decoding, workers or persistent storage when opening local files. Export presets as JSON before switching between this edition and a hosted site. The editions may have separate browser storage. To record, prefer an HTTPS deployment or localhost. Opening setup and passive refresh do not start capture. **Find microphones** may briefly use the default input to reveal labels. Only **Start recording** creates a take. Users may also select a recording from Files.

For the hosted edition, extract `EffBandLab-Web.zip` as a directory on an HTTPS origin. Keep subdirectories intact, serve `index.html` by default and provide JavaScript and `application/wasm` MIME types. Replace the entire set together on an update and let the browser revalidate `service-worker.js`. Only the static files in that version's list are cached. Selected files, recording paths and downloads stay outside that cache. After a successful online load and service worker installation, close old tabs and verify a fresh load while offline. On iPhone, Safari also offers [Add to Home Screen](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios). Keep microphone access enabled for the app’s own origin. An embedded preview may block it. Device names and IDs can be withheld by the browser. The studio never silently retries a named input with the default.

For a portable web directory with a codec source link in Export, run `python3 scripts/stage-site.py --static dist/pages` after the web build. Choose a new directory for each staging run. The script uses the two checked-in source tarballs by default. The separate source download stays out of the offline cache. Host only this output directory. The [Pages guide](GITHUB.md#optional-github-pages-site) explains how to preview the build.

For a dedicated Sites checkout, use the following command. An optional second directory argument can supply another copy of the same verified archives.

```sh
python3 scripts/stage-site.py "$SITE_CHECKOUT"
```

The **Open source** and **Buy me a coffee** links point to [GitHub](https://github.com/judewashere/EffBandLab) and the [support page](https://buymeacoffee.com/judealxnder). Neither service is needed at startup. Importing a ZIP of stems or a group of local audio files runs on the device.

On the hosted page, reviewing a public share link makes a request to the BandLab FX preset endpoint. Credentials, redirects and referrer forwarding are disabled. BandLab may restrict access or change its API. A compatible pasted JSON preset converts locally. No EffBandLab account, audio upload service or background sync is involved.

Browser availability of MP3 and AAC input depends on the host Web Audio decoder. For ALAC, the included decoder handles common single-track mono and stereo material, with system fallback for other layouts. Confirm import, playback and saving in the actual target browser before distribution.
