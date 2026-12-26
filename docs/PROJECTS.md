# Keeping an editable project

A project backup lets you return to individual layers and change the mix. A WAV, MP3, M4A or FLAC export gives you a finished stereo file. Save both when you need a master for listening and a session for further editing.

## Save and recover

Finish an overdub or keyboard take and **add it to the mix**. Apply any sampler edits you want to keep. Open **Backups** in the top bar. On a small phone look for the mint history icon in the web studio or the archive box in the native app.

| Action | Web, including the installed PWA | Mac, iPhone and iPad apps |
| --- | --- | --- |
| Save a portable file | **Download backup** | **Save project backup** |
| Open a portable file | **Open backup** or drop one `.eblproj` on the studio | **Restore project from Files** |
| Keep a local copy | **Save here** or opt in to **Autosave until I close this project** | **Save snapshot** |
| Recover a local copy | **Restore** for the latest or **Previous** for the one before it | Choose the snapshot by title and time |
| Remove local saves | **Delete** next to that project, then confirm | **Clear snapshots**, then confirm |

### On iPhone with the web app

1. To save from the [Home Screen app](previews/web-app-backups.png), tap **Download backup**. If a preview appears, tap **Open in… → Save to Files**. Pick a location, then **Save**. The file can have a generic document icon. Keep the `.eblproj` extension.
2. To restore, open **Backups → Open backup**, choose **Choose File** if prompted, and [browse to your file](previews/web-backup-picker.png). Open the studio first rather than relying on a file preview to launch it.
3. Verify the [project name, layer count and sample rate](previews/web-backup-review.png). If you need to save the current mix first, cancel the review and download it. Choose **Restore project** to replace the current mix.
4. Check the layer list. You can solo a track, move its inserts, or choose the master and export another version.

### On iPhone and iPad with the native app

1. Choose **Backups → Save project backup**. In Files, pick a destination and tap **Save**. Check the [saved filename](previews/iphone-file-saved.png) in Backups before closing. For protection if the device is lost, choose a location that you can also access elsewhere.
2. After reopening the app, choose **Backups → Restore project from Files**. You can do this with the studio empty. In the [file picker](previews/iphone-file-picker.png), select the `.eblproj` file.
3. Check the [layer list and settings](previews/iphone-file-review.png), then tap **Restore project**. If a mix is open, the app asks before replacing it. The [restored project](previews/iphone-file-restored.png) is editable. The file you selected stays unchanged.

### Local storage

The PWA uses this browser’s IndexedDB. It stores audio only after you choose **Save here** or turn on autosave. Autosave starts with a save, then waits briefly for edits to settle. Wait for **Saved here** before leaving. Closing the current project ends that opt-in. The next project and any restored session start with autosave off. Selecting a previous save leaves the newer save available. Saving that older state creates a separate project. Concurrent changes from two tabs also produce separate copies.

Each web project has room for its two newest local saves. Fader edits reuse the original audio. The Apple apps keep the two latest manual snapshots across projects and ask before replacing the oldest. The [Apple backup sheet](previews/iphone-backups.png) also offers a separate file. Deleting local copies leaves an open mix and files you downloaded intact.

Safari, a Home Screen installation, another browser and the standalone HTML file can have separate storage. Private browsing, storage pressure, clearing site data or uninstalling an app can remove local saves. The service worker caches the app and the included demo. It never stores your project in its offline asset cache. Keep an independent downloaded copy on another device or in storage you control. A file placed in iCloud Drive or a similar folder follows the sync settings for that folder.

## What moves with you

- A backup contains the project title, rate, selected layer, dry source audio for all layers, layer names, offsets, trims, mute, solo, levels and pan. It includes both insert chains and their bypass flags, master settings, the dry gain used for auto gain, and any loaded reference audio. A sample or keyboard take added to the mix travels as audio.
- A trim hides material in the arrangement. It still travels in the source audio. A committed crop or replacement changes the layer’s source. Keep a separate copy before replacing a layer if you may need the earlier edit.
- The file contains no microphone IDs, permission grants, device routes, account data, preset library, history, clipboard, playhead, currently held keys, unfinished recording or unapplied sampler changes. Save any reusable presets separately. Give projects and layers names you would be comfortable sharing.
- Files are unencrypted. Share a stereo export if the recipient should hear only the final mix. Keep personal project files out of public repositories and bug reports.
- A short or silent mix can keep its reference with matching paused. Matching can resume when both recordings have enough measurable audio. Native apps convert mixed-rate material for playback and retain the portable sources for re-saving. Projects must fit the destination device’s memory and duration limits.

## If something goes wrong

Leave the studio open if a save fails. Download a portable file first. Then free storage, reopen **Backups** and retry **Save here**. If the download did not start, use the backup link shown after preparation. Browsers with supported file sharing may also offer **Save or share…**.

If a file is incomplete, get a fresh copy or restore the previous save. The studio checks the file before replacing a session. Reopening on a desktop can help if a phone has less memory. Each minute of 48 kHz stereo source audio is about 23 MB. Duplicate layers can share audio. A reference adds its own source.

## File format for contributors

The [.eblproj web reader and writer](../Web/engine/project.js) and [Apple implementation](../Sources/EffBandLabStudio/ProjectArchive.swift) share the following layout. All integers in the fixed header are little-endian.

| Byte range | Data |
| --- | --- |
| 0–7 | ASCII `EBLPROJ1` |
| 8–11 | Unsigned 32-bit manifest byte count, at most 512 KiB |
| 12–15 | Unsigned standard CRC-32 of the UTF-8 manifest bytes |
| 16 onward | Manifest, then unpadded source planes in the order declared by `sources` |

The manifest has `format: "effbandlab.project"` and `version: 1`. Its top-level fields are `name`, `rate`, `active`, `dryGain`, `controls`, `fxBypass`, `layers`, `sources` and optional `reference`, in addition to the format and version. `controls` follows the preset schema. Source descriptors give `frames`, `sampleRate`, `channels` and `crc32`. Each source is finite little-endian float32 PCM, left channel first and right channel second for stereo. CRC-32 covers both planes together for stereo. Checksums detect unintended changes. They provide no proof of authorship.

Layers reference zero-based source indices. Offsets are integer project frames. Trims count frames removed from each end at the source rate. Each layer carries its own `fx` array and `fxBypass` flag, independently of the master. The web reader rejects unsupported versions, duplicate or unexpected JSON members, invalid controls, out-of-range geometry, mismatched checksums, unreferenced data and incorrect lengths. See [file tests](../Web/tests/project.mjs) and [recovery tests](../Web/tests/recovery.mjs).

Run the cross-platform checks with a temporary fixture directory. This exercises the web writer, the Apple reader and writer, then the web reader and the full studio UI.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export EBL_PORTABLE_FIXTURES="$(mktemp -d)"
npm ci --prefix Web/tests --ignore-scripts
python3 scripts/build-web.py
node Web/tests/project.mjs
xcrun swift test -c release --filter ProjectBackupTests
node Web/tests/project.mjs
node Web/tests/recovery.mjs
node Web/tests/studio.mjs
```
