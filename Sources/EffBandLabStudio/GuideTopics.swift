import Foundation

/// Static, searchable and fully available offline on both Apple platforms.
struct GuideTopic: Identifiable, Equatable, Sendable {
    struct Step: Sendable {
        let title: String
        let body: String
        init(_ title: String, _ body: String) { self.title = title; self.body = body }
    }
    let id: String
    let section: String
    let icon: String
    let title: String
    let summary: String
    let steps: [Step]
    let related: String
    var next: Self? { Self.index.first { $0.id == related } }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }

    static func matching(_ raw: String) -> [Self] {
        let terms = raw.split(whereSeparator: \.isWhitespace)
        guard !terms.isEmpty else { return index }
        return index.filter { topic in
            let text = ([topic.id, topic.title, topic.summary, topic.section] +
                        topic.steps.map { $0.title + " " + $0.body }).joined(separator: " ")
            return terms.allSatisfy { term in
                if text.localizedStandardContains(String(term)) { return true }
                return text.replacingOccurrences(of: "-", with: "").localizedStandardContains(String(term))
            }
        }
    }

    static let index: [Self] = [
        .start, .bandLabProject, .listen, .backups, .web,
        .recording, .takes, .tempo, .layers, .timeline, .sampler, .instrument,
        .effects, .processors, .profiles, .meters, .reference,
        .presets, .bandLab, .export, .stems, .troubleshooting
    ]

    static let start = Self(id: "start", section: "First steps", icon: "play.circle",
        title: "Make your first mix", summary: "Open a file, listen, adjust and save.", steps: [
            Step("Start with a sound", "Choose Open audio, drop a file into the studio or try the vocal demo. Record opens microphone setup. Add audio in Layers keeps the current mix when you bring in another part."),
            Step("Listen as you work", "Press Play and drag across the waveform to seek. Pick a profile and adjust Intensity. Try Original to hear a single dry track, or Mix to hear your layered arrangement with track effects. Switch back to Master to hear the final processing."),
            Step("Keep two kinds of copy", "Save a project backup to reopen the layers and settings later. Export a master for listening or sharing. Your input files stay untouched."),
            Step("Find the source code", "Open source beside Buy me a coffee opens EffBandLab on GitHub. Use the information button in this guide or Export to read credits and licenses offline.")
        ], related: "listen")

    static let backups = Self(id: "backups", section: "First steps", icon: "externaldrive",
        title: "Back up and restore", summary: "Carry a project between devices and recover a previous mix.", steps: [
            Step("Make a portable backup", "Open Backups and save a project file to Files or the Finder. Copy the .eblproj to a second location. It contains uncompressed audio, including muted layers and any reference, plus mixer and master settings. A trimmed browser clip can include hidden audio outside its visible edges. Share only with people you trust."),
            Step("Finish your edits", "Add any microphone takes, timeline edits, comp or keyboard performance to Layers first. They travel as audio. The backup leaves out drafts, undo history, microphone preferences, the preset library, held keys and the playhead. A committed crop can permanently remove audio outside the slice."),
            Step("Plan for storage", "A minute of 48 kHz stereo takes about 23 MB. A project can contain eight layers and a reference. Duplicate layers can share one recording. Available memory also limits project length, so a desktop project may be too large for a phone. Keep enough free space for the staged and saved copies."),
            Step("Check the length", "At 48 kHz this device allows about \(Display.time(Double(StereoPCM.frameLimit) / 48_000)) per source or project timeline. The combined layer audio budget is twice that frame count. Higher sample rates use it faster."),
            Step("Save a local snapshot", "Apple snapshots are manual. The latest and previous snapshots share two slots across your projects. A newer snapshot can replace the oldest. Deleting the app or its data can remove both."),
            Step("Restore safely", "Open Backups even in an empty studio. Choose Restore project from Files or a snapshot, check the preview, then confirm replacement. Save the current mix first. A failed check leaves your current project open. A custom tempo grid needs a version of the app that supports project format 2."),
            Step("Protect privacy", "Project files are unencrypted. They can include parts that never appear in the final mix. Export a master for someone who should hear only the finished track. A synced folder follows the privacy and sharing settings of its storage provider.")
        ], related: "web")

    static let recording = Self(id: "recording", section: "Make and arrange", icon: "mic",
        title: "Record audio", summary: "Choose a mic, listen with headphones and keep a dry take.", steps: [
            Step("Prepare the input", "Connect your microphone before recording. On iPhone or iPad, Find microphones can ask for permission to list inputs. Pick a device or leave System default. A specific choice stays selected in this window, even after unplugging it."),
            Step("Make a take", "Use headphones for play-along to prevent the speaker sound reaching the microphone. Choose the beginning or the playhead and press Start recording. Keep peaks below 0 dB. Stop and preview the dry take before applying it."),
            Step("Know the capture limits", "The Apple app can take mono or stereo. A larger interface uses the first pair. Each take is limited to five minutes or the available recording budget, whichever comes first. Leave the studio in front. A disconnected device, interruption or backgrounding stops capture. Review any audio captured before the interruption."),
            Step("Place the take", "An overdub adds a new layer. Replacing opens the take by itself. Keep a backup of the previous arrangement before recording over it.")
        ], related: "takes")

    static let layers = Self(id: "layers", section: "Make and arrange", icon: "square.3.layers.3d",
        title: "Mix layers", summary: "Choose which track to edit and blend up to eight layers.", steps: [
            Step("Select, then edit", "Open Layers and select a row. Add audio imports another recording into this project. Duplicate gives a layer its own controls. The insert rack and sampler follow your selection."),
            Step("Balance the parts", "Set the starting offset and layer level. Balance attenuates the opposite side. Solo can isolate several parts at once. Mute still wins over Solo."),
            Step("Remove a layer", "Select any layer, tap the trash button and confirm Remove layer. Removing the last one returns you to an empty studio with default settings. Your source files, saved presets and backups stay unchanged."),
            Step("Undo a removal", "Choose Undo removal in the empty studio to restore the last layer and its settings. In Layers, use the undo arrow to reverse earlier consecutive removals. Starting a new track or making another layer edit replaces this history. Save a backup before larger changes.")
        ], related: "timeline")

    static let sampler = Self(id: "sampler", section: "Make and arrange", icon: "pianokeys",
        title: "Edit and play samples", summary: "Cut a precise region, play chords or record a performance.", steps: [
            Step("Define the slice", "The sampler opens the selected dry source. Zoom and drag the edges or enter sample positions. In includes its frame. Out is the first frame outside the selection. Set fades to smooth abrupt cuts and reverse to play backwards."),
            Step("Play the keys", "Set a root note, then use several keys for chords. Attack and decay shape the beginning. Sustain sets the held level. Release is the fade after you lift a key. A loop crossfade softens the join."),
            Step("Keep the result", "Recording the keys captures dry sampler audio without opening the microphone. Use the selection or performance as another layer to preserve the original part. Replacing a layer keeps its live inserts.")
        ], related: "instrument")

    static let effects = Self(id: "effects", section: "Shape the sound", icon: "slider.horizontal.3",
        title: "Build an effects chain", summary: "Place effects on a single track or across the whole mix.", steps: [
            Step("Follow the signal", "Track inserts process the selected dry source. The mix goes through master effects and then the mastering profile. Live processing changes what you hear without writing over the recording."),
            Step("Choose the right rack", "Select the part in Layers and open Track FX, or open Master FX for the entire mix. Each rack can hold 20 effects. Quick add inserts one stage. Expand it to adjust parameters. Use the order controls to move, duplicate, bypass or remove it."),
            Step("Test the order", "Try an EQ before a compressor to prevent one boomy frequency from controlling the whole part. Wet sets the processed contribution and Dry keeps some of the incoming sound. Raising both can increase the level. Bypass a stage to hear the difference."),
            Step("Leave room for tails", "A delay or reverb in a track insert ends with its clip. Leave enough silence inside the clip to hear the decay. A master effect can ring across other layers, up to the end of the project."),
            Step("Reuse a chain", "Use Save rack as preset to keep the effects with your mastering settings. In another rack use Import to load the effects. Check the active channel first.")
        ], related: "processors")

    static let export = Self(id: "export", section: "Save and share", icon: "square.and.arrow.up",
        title: "Export audio", summary: "Save a listening copy or prepare tracks for another studio.", steps: [
            Step("Choose the delivery format", "Export saves the processed master. Choose a lossless WAV for further work or a smaller compressed file for sharing. Original, Mix and Match level are listening controls and do not change the export."),
            Step("Choose a format", "Use WAV 24-bit or AIFF 24-bit for a high-quality delivery file. WAV 16-bit supports older players. WAV 32-bit float suits further processing. FLAC and M4A ALAC compress without lossy coding. MP3 and M4A AAC are smaller listening copies."),
            Step("Check the rate", "Choose the source rate where possible. Increasing the sample rate cannot recover missing detail. If a format cannot hold the length at the chosen rate, try another rate or a lossless format."),
            Step("Verify the copy", "Select a new filename and listen to the saved audio. Lossy compression may raise peaks. Lower the ceiling if the encoded file clips. For editable sessions, also save a project backup.")
        ], related: "stems")
}

extension GuideTopic {
    static let bandLabProject = Self(id: "bandlab-project", section: "First steps", icon: "square.and.arrow.down",
        title: "Bring a BandLab project over", summary: "Rebuild an old song from exported audio tracks or open a stereo mixdown.", steps: [
            Step("Choose what to keep", "For a single track, export a mixdown from BandLab and choose Open audio here. To keep parts such as vocals and drums separate, export stems. EffBandLab can open audio files. It cannot open a BandLab song link or restore the original session’s MIDI notes, automation or edit history."),
            Step("Export from BandLab on the web", "In Library, find your song. Open its ⋯ menu, choose Download Stems and select WAV. If the download is a ZIP, choose it directly in the importer. Keep each stem’s leading silence so the parts share the same starting point."),
            Step("Export from BandLab on mobile", "Open the song in Studio and switch to Mix View. Open ⋯ on each track and export its audio as WAV or M4A. Render any MIDI instruments to audio in BandLab first. Keep the original BandLab project if you may want to edit those notes later."),
            Step("Bring in several tracks", "Choose Import BandLab tracks on the home screen or in Layers. Select one ZIP or multiple audio files. Review the filenames and choose the parts you want. If the ZIP cannot be opened, extract it and select the audio files. A project holds eight layers. For a larger song, import a subset or group related tracks into fewer stems."),
            Step("Check a ZIP", "The Apple importer lists supported WAV, AIFF, M4A, MP3 and FLAC audio. A ZIP can contain up to 512 entries and be up to 16 GB, with up to 1 GB per audio file. It ignores folders and unrelated files. If a warning lists skipped audio, extract or re-export those tracks separately. Choose one version per pair when dry and processed stems appear together."),
            Step("Check the alignment", "Import adds selected parts together at frame zero. Every new layer keeps its audio separate. Check the starts in Layers, then use Solo to listen to individual parts. If you added to an existing session, one layer undo reverses the batch. For a single file you can still use Open audio or Add audio."),
            Step("Bring in effects separately", "A public BandLab FX preset link can recreate supported effects in the insert rack. Skip that step for an effect already printed into the audio. Save a project backup here when the mix is ready.")
        ], related: "bandlab")

    static let listen = Self(id: "listen", section: "First steps", icon: "headphones",
        title: "Listen and compare", summary: "Seek, loop a passage and judge the sound at a comparable level.", steps: [
            Step("Move through the track", "Tap or drag across the waveform to seek. Use the return button to go back to the beginning. Loop repeats the project. The moving line marks the playhead. The two bar meters at the top show left and right playback levels."),
            Step("Compare the right signals", "On one unadjusted layer, Original plays the dry recording before inserts. In a layered or adjusted mix, Mix includes track inserts, levels, balance, mute and solo. Master adds the final rack and mastering profile."),
            Step("Use Match level", "A louder sound can seem better at first. Enable Match level to compare at a more similar loudness. Turn it off to hear the actual delivery level. Pause to refresh any pending track-wide measurements."),
            Step("Use a keyboard on Mac", "Space controls playback. L toggles loop. A selects Original or Mix, and B selects Master. Command-O opens audio, Command-S opens Backups, and Command-E opens Export. A focused text field or open sheet can take over a shortcut.")
        ], related: "meters")

    static let web = Self(id: "web", section: "First steps", icon: "globe",
        title: "Move between Apple and the web", summary: "Transfer sessions, install the web app and understand local saves.", steps: [
            Step("Carry a session", "On Apple, open Backups and choose Save project backup. In the web studio at effbandlab.lol choose Backups, then Open backup. For the other direction use Download backup in the browser and Restore project from Files on Apple."),
            Step("Install the web app (PWA)", "On iPhone or iPad, open the website in Safari and choose Share, then Add to Home Screen. Open the installed web app online once so it can cache its tools. If a download shows a preview, use the sharing menu to save it to Files and keep the .eblproj extension."),
            Step("Move from an older address", "Web storage belongs to the app and browser that created it. Return to your old tab, address, single-file copy or Home Screen installation and download the backup there. Verify that the new app restores it before deleting the old copy. Move individual presets separately as JSON."),
            Step("Understand autosave", "The web app keeps up to two local saves per project. Use Save here or opt into autosave for that session and wait for Saved here. In Apple apps choose Save snapshot manually. Browser storage can be cleared or reclaimed, so keep an independent project file."),
            Step("Expect small differences", "Web Original includes the mix and inserts. The Apple version calls that comparison Mix on layered arrangements. The browser can use a rendered preview if live processing is unavailable. Web recording uses mono. The web sampler includes extra clipboard tools and effect monitoring.")
        ], related: "backups")

    static let takes = Self(id: "takes", section: "Make and arrange", icon: "rectangle.stack",
        title: "Record multiple takes and comp", summary: "Keep alternate passes and assemble the best phrases.", steps: [
            Step("Record another pass", "After Stop, use Preview to hear the selected take dry. Tap Another take and Start recording to try again. For an aligned set, use the same starting point, headphones and count-in each time. You can select an earlier take even if a later attempt fails."),
            Step("Build a comp", "With two or more passes, tap Comp takes. The chosen pass is the starting point. Select a source take, set In and Out around a phrase and choose Use range. Listen to the join, set a short crossfade or undo and try another phrase. Save the comp as a new take for review."),
            Step("Keep alternatives", "Keep all takes as layers adds every pass, with the others muted. The project can hold eight layers in total, including any backing. An extra comp can take you over the limit. Remove unwanted passes or keep just one after confirming. The current recording tray stays in memory only."),
            Step("Protect the backing", "Overdub adds to the current mix. New track replaces the open layers and clears the reference. The preview is still dry and the studio effects stay editable. Once you return to the studio, save a project backup.")
        ], related: "timeline")

    static let tempo = Self(id: "tempo", section: "Make and arrange", icon: "metronome",
        title: "Tempo, grid and count-in", summary: "Follow beats without changing the speed of your audio.", steps: [
            Step("Set the clock", "Tap the BPM value beside Timeline or in recording setup. Enter 30–300 BPM, use the plus and minus buttons or tap several beats in time. Set the number of beats in each bar from 1 to 12. The first beat gets a stronger click."),
            Step("Place edits", "Show the beat grid with the grid icon. Choose a whole, half or quarter beat as the snap interval. When snap and grid are on, waveform seeking follows that interval. Turn snap off for free movement. The bar and beat readout starts at 1.1."),
            Step("Hear the click", "The metronome button toggles the click during playback and recording. Set the click volume in Tempo & grid. Use headphones while recording so the mic cannot pick up the click from speakers. The digital click is excluded from masters and stems."),
            Step("Count in", "Choose one, two or four bars before recording. The count-in sounds even when the ongoing metronome is off. The counter shows beats remaining. The backing begins after the count-in, and the take starts there too. Stop during the count to cancel that pass."),
            Step("Move the grid with the project", "Backups preserve tempo, bar length, subdivision, snap and count-in. Whether you hear the click, its volume and whether you see the grid stay in the current window.")
        ], related: "recording")

    static let timeline = Self(id: "timeline", section: "Make and arrange", icon: "scissors",
        title: "Split, move and crossfade", summary: "Edit clips on a timeline with sample-level positioning.", steps: [
            Step("Choose the starting part", "Select a layer, then choose Timeline or Edit timeline in Layers. The editor uses dry audio at the project sample rate. Zoom in and move the playhead inside a clip to enable Split."),
            Step("Rearrange a passage", "Select the clip to move. Set an exact frame or position the playhead and move the clip there. Duplicate repeats a clip. Remove makes a gap. Moving over existing audio replaces the covered range. Use the editor’s Undo and Redo while deciding."),
            Step("Borrow a phrase", "Choose a source layer, enter In and Out, and audition that region. Out is the first excluded frame. Use range replaces the corresponding time span. Choose a crossfade to soften the joins. A very short clip leaves little room for a fade."),
            Step("Keep the result", "Listen before applying. Add as a layer keeps the starting part. Replacing the selected layer preserves its inserts, level and balance. Either commits the edit as dry audio. The clip history stays inside the editor, so keep a backup of the earlier mix.")
        ], related: "tempo")

    static let instrument = Self(id: "instrument", section: "Make and arrange", icon: "music.quarternote.3",
        title: "Play chords and record keys", summary: "Use the dry sample as a 16-voice instrument.", steps: [
            Step("Tune the slice", "In Keys choose a root note, then use fine tuning to align the sample to the song. The root plays at its original pitch before tuning. Higher and lower notes change playback speed. Key settings affect the next note."),
            Step("Shape the envelope", "In ADSR, Attack controls how quickly a note starts. Decay moves it toward Sustain, the held level. Release sets the fade after key-up. Try a longer release for pads and a short one for percussion. Enable a loop and adjust its crossfade for sustained notes."),
            Step("Play several notes", "Touch multiple keys together or latch a chord one note at a time. Apple playback supports 16 voices. On the web the instrument supports 24 and can monitor through effects. The Apple sampler auditions dry audio."),
            Step("Record the keyboard", "Record keys captures a dry performance without using the microphone. Play, choose Stop take, listen and use Add as layer to keep the source. Reopen Sampler on that layer to trim the performance. Use slice keeps the source pitch.")
        ], related: "effects")

    static let processors = Self(id: "processors", section: "Shape the sound", icon: "waveform",
        title: "Choose an effect", summary: "Find a processor for level, tone, dynamics, space or movement.", steps: [
            Step("Gain", "Raise or lower the signal at a specific point. Try reducing gain before a distortion stage or matching levels after an EQ."),
            Step("Three-band EQ and Graphic EQ", "Use three broad bands to balance bass, mids and highs. Use the graphic bands to make smaller corrections around specific frequencies. A narrow cut often cleans a mix more gently than a broad boost."),
            Step("Filter", "Use a high-pass to reduce rumble or a low-pass to soften a bright part. A peak or notch targets a smaller area. Higher Q narrows the range."),
            Step("Compressor", "Threshold selects when level reduction starts. Ratio sets how strongly it acts. A slower attack lets more of the initial hit through. Release decides how quickly the gain recovers. Use makeup gain to compensate."),
            Step("Noise gate and De-esser", "A gate turns down quiet gaps. Add hold or release if it cuts words short. A de-esser turns down strong sibilance near the selected frequency. Ease the threshold if consonants start to disappear."),
            Step("Studio reverb and Delay", "Reverb adds a room around the part. Predelay separates the initial sound from its reflections. Delay creates repeats. Feedback controls how long they last. A beat in milliseconds is 60,000 divided by BPM."),
            Step("Stereo width", "Widen the upper range for space and keep lows near the middle. Check on a mono speaker as well as headphones to catch cancellations."),
            Step("Tape saturation and Lo-fi", "Tape saturation adds harmonics with drive. Adjust output level for a fair comparison. Lo-fi reduces resolution or effective sample rate for a rougher texture."),
            Step("Chorus, Phaser and Tremolo & auto-pan", "Chorus layers a moving detuned sound. Phaser sweeps through the tone. Tremolo changes volume in time and auto-pan moves the balance. Reduce depth for subtle motion."),
            Step("Pitch shift", "Move a part up or down by up to an octave in semitones. Try a small shift blended with the dry signal for width. Extreme values can introduce audible texture.")
        ], related: "effects")

    static let profiles = Self(id: "profiles", section: "Shape the sound", icon: "dial.medium",
        title: "Shape the master", summary: "Choose a profile, control loudness and correct the tone.", steps: [
            Step("Start gently", "Pick a profile and adjust Intensity while listening. At 0% the profile uses its lightest setting. Use Original or Mix for comparison. Try two profiles on the same section with Match level enabled."),
            Step("Adjust input", "Auto gain starts from the initial dry source. A louder insert or a new layer can still raise the mix level. Turn Auto gain off to set the input in dB yourself."),
            Step("Use Tone", "Change Low, Mid and High a little at a time. Turn EQ off to compare without losing the three band settings. The curve shows the equalizer shape."),
            Step("Set a ceiling", "The ceiling limits the final output peak. Leave extra room for lossy formats, then listen to the saved file. The final export can apply a whole-file true-peak correction."),
            Step("Know what Reset clears", "Reset restores the master controls, removes the reference and clears effects on the selected track. Other layers keep their channel controls. Save important settings first.")
        ] + SoundProfile.all.map { Step($0.name, $0.blurb) }, related: "meters")

    static let meters = Self(id: "meters", section: "Shape the sound", icon: "chart.bar",
        title: "Read the meters", summary: "Use loudness, peaks and range to check what you hear.", steps: [
            Step("Integrated loudness", "LUFS summarizes perceived loudness across the program. A value closer to zero is louder. Pause after making changes so full-track measurements can settle. Silent or very short audio may have no useful reading."),
            Step("True peak", "dBTP estimates peaks between samples as well as at the samples themselves. Watch this when setting the ceiling. Converting to a lossy format can change the final peaks."),
            Step("Range and RMS", "Range in LU describes variation in loudness. A larger range often reflects greater differences between quiet and loud passages. RMS describes average signal energy in dB."),
            Step("Live readings", "The moving left and right meters and Live loudness follow the current playback. The integrated values describe a longer span. Use both and listen for pumping or harshness before raising the level.")
        ], related: "reference")

    static let reference = Self(id: "reference", section: "Shape the sound", icon: "waveform.path.ecg",
        title: "Match a reference", summary: "Use another recording as a local guide for tone, width and loudness.", steps: [
            Step("Choose the reference", "Load your main audio first. In Reference choose Add, then select another file with the balance you want. Matching analyzes it locally. Its audio is kept separate from the mix."),
            Step("Blend the correction", "Start with a modest match amount. Compare a quiet passage and a loud one, then adjust. Match level changes the comparison volume. Reference matching changes the master and therefore the export."),
            Step("If matching pauses", "Short or silent material may offer too little information for matching. The studio retains the reference and amount in a restored project. Try a longer audible passage or replace the reference."),
            Step("Remove it when sharing", "Remove reference clears the correction. A project backup includes loaded reference audio, while a master or stem export never includes the reference recording.")
        ], related: "profiles")

    static let presets = Self(id: "presets", section: "Save and share", icon: "bookmark",
        title: "Save and recall presets", summary: "Keep repeatable settings separate from your recordings.", steps: [
            Step("Save a sound", "Open My presets and choose Save as new. Give it a name up to 40 characters. It stores mastering controls and the master effects. A project backup keeps the full per-layer arrangement."),
            Step("Recall or update", "Recall loads the settings while keeping the current audio and reference. Change a control and choose Update to replace that preset after confirmation. Save as new keeps the earlier version."),
            Step("Move or remove one preset", "Open the preset’s actions to export JSON, rename or delete it. Save a separate file before deleting. Import JSON reads a saved EffBandLab preset on another device. Your personal preset list stays local."),
            Step("Reuse just the chain", "Use the rack’s Import action to load saved effects on a chosen layer or master. Presets with effects use version 2. The app also reads the original settings-only version.")
        ], related: "bandlab")

    static let bandLab = Self(id: "bandlab", section: "Save and share", icon: "link",
        title: "Import BandLab FX", summary: "Review a public preset link or convert supported FX JSON locally.", steps: [
            Step("Copy the share link", "In BandLab, open FX, My Presets and Share. Copy a public preset link. In EffBandLab choose My presets and Import from BandLab, then paste the link or settings JSON."),
            Step("Review first", "Set the tempo for time-based effects and choose Review preset. Read the converted effect order, bypass states and warnings. The local effects approximate supported settings. Unsupported stages can be skipped and out-of-range values adjusted."),
            Step("Choose the destination", "Set a clear name. Save only keeps a library entry. Save & apply also changes the current sound. Use Import in the track rack when only one layer should change."),
            Step("Understand network use", "Reviewing a link sends its preset identifier to BandLab over HTTPS. The app sends no audio or credentials. Paste FX JSON for local conversion. A private link, expired share, song link or entire BandLab project cannot supply a public FX preset.")
        ], related: "effects")

    static let stems = Self(id: "stems", section: "Save and share", icon: "square.stack.3d.up",
        title: "Export aligned stems", summary: "Hand off one file per layer for mixing elsewhere.", steps: [
            Step("Choose a processing point", "In Export choose Stems. Dry includes edits, trims and offsets before inserts and faders. Processed includes enabled track inserts, level and balance. Both gives you each version in the same ZIP."),
            Step("Check the selection", "Audible is the initial selection and honors mute and solo. All includes every layer. None lets you build a selection from scratch. Selecting a muted take explicitly includes its sound. Check for private alternatives before sharing."),
            Step("Save ZIP", "Each file is stereo 32-bit float WAV at the project rate. Silence pads the beginning and end so every file covers the same project duration. Applied clips and comp edits are included. Master inserts, the mastering profile, click and reference are excluded."),
            Step("Rebuild the mix", "Unzip the archive and line up all processed files at the same project start. Keep those faders at unity and balances centered. Choose one set of versions to avoid doubling a layer. Lower monitoring volume before playback because floating-point stems can exceed 0 dBFS.")
        ], related: "export")

    static let troubleshooting = Self(id: "troubleshooting", section: "Save and share", icon: "questionmark.circle",
        title: "Troubleshooting", summary: "Recover from silence, device changes, slow playback or save failures.", steps: [
            Step("No sound", "Check your output, playback position, layer offsets, mute and solo. Select a known audible layer. If Mix plays but Master is silent, bypass effects in sequence and check gain. If Original plays, check the track inserts too."),
            Step("Missing microphone", "Reconnect the interface, choose Find microphones or refresh, then pick the exact input again. To follow the system route, choose System default. If access was denied, open Privacy & Security in Settings or System Settings and enable Microphone access for EffBandLab."),
            Step("Timing feels late", "Use wired headphones and keep the same interface between passes. Automatic alignment uses available route timing. To correct a remaining offset, adjust a layer’s start frame or use the timeline to trim its leading silence."),
            Step("Clicks, stalls or a rejected rack", "Pause, then restart. For a heavy chain, shorten long delays or bypass effects until playback is stable. Close other audio apps if the route is busy. A lower sample rate or shorter source can reduce memory pressure."),
            Step("A file will not open", "Download cloud files fully before importing. Try a complete WAV if a compressed file is truncated. A project that exceeds phone memory may open on a desktop. Use a previous snapshot or fresh copy if a backup fails validation."),
            Step("Saving failed", "Keep the mix open. Free space for both a temporary file and the saved copy. Choose a writable location and save again. Export fewer stems at a time if needed. Check the new file before removing old copies.")
        ], related: "backups")
}
