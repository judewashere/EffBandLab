import { element } from './visuals.js';

const $ = element;

// Ship the guide as part of the app so it also works in offline sessions.
// Each action leads to the real control and follows its availability.
const topics = [
  {
    key:'start', title:'Make your first mix', tags:'demo test signal beginner import audio files',
    intro:'Try the two-layer vocal demo or open your own recording. Your audio stays on this device.',
    steps:[
      'Choose Try vocal demo and press Play. In Layers, solo Spoken vocal to hear it alone. Turn Solo off, select Ocean surf and lower its volume.',
      'Open Sound and choose a profile. Adjust Intensity, then switch between Original and Master with Match level on. Listen for changes in the voice and the stereo image.',
      'Choose Backups → Download backup to keep an editable project. Export master creates a listening copy. Export stems gives you aligned layers for another editor.'
    ],
    note:'Open audio accepts mono or stereo WAV, AIFF, FLAC, MP3 and M4A. Select several files to start a layered mix. Use Add layer to keep the current project.',
    action:['vocal','Try vocal demo']
  },
  {
    key:'migrate', title:'Bring in a BandLab project', tags:'old songs transfer migrate zip download stems import projects wav files mobile',
    intro:'Choose a ZIP or several audio files at once. Each track becomes a layer starting at 0:00.',
    steps:[
      'On BandLab web, open your Library and select a song. Use its ⋯ menu to download stems, or choose Project → Download → Tracks in Studio. Choose WAV when possible. For a finished stereo copy, download a mixdown instead.',
      'On a phone, open the song in BandLab Studio. In Mix View, use ⋯ on each track and save the audio to Files. Render MIDI instruments as audio and keep the silence before each part.',
      'In EffBandLab choose Import BandLab tracks on the opening screen or in Layers. Select one ZIP or all the audio files together. Check the names, pick the tracks and choose Import. Choose one version of each dry and processed pair. If a track is skipped or the ZIP won’t open, unzip it and select the audio files directly.',
      'Check alignment in Layers and set the original BPM. If you have more than eight parts, make a few submixes first. Download a project backup once everything sounds right.'
    ],
    note:'Project URLs, MIDI notes, editing history and automation stay in BandLab. Effects already audible in a file are part of that audio. To adjust the effects here, export dry tracks and import the FX preset separately.',
    action:['importStemsHome','Import BandLab tracks']
  },
  {
    key:'record', title:'Record with a microphone', tags:'input usb adapter device earbuds latency permission overdub',
    intro:'Open Record beside Play, in Layers or on the opening screen. The microphone only turns on when you request access or begin a take.',
    steps:[
      'Choose System default or select a named microphone. Find microphones briefly opens the input to reveal names. Use Refresh after plugging in an interface. Check the selected name, especially with two similar devices.',
      'Choose the beginning or the current playhead. Use wired headphones if you enable Play the mix or Click. Tap the BPM row for a count-in.',
      'Press Start recording and keep the app in front. If the meter reaches red, back away from the mic or reduce its input gain. Tap Stop and Listen, then Add layer.'
    ],
    note:'Web recording captures one mono input at a time. Device names stay in this session. If the browser cannot confirm a specific input, choose System default and use the device’s audio settings. Adjust Start at and Trim in to correct hardware delay.',
    action:['recordPlayer','Open recorder']
  },
  {
    key:'takes', title:'Keep and combine takes', tags:'comp comping alternate passes overdub section blend',
    intro:'A comp is one performance assembled from several passes. All passes in a take group share the same start time.',
    steps:[
      'After Stop, choose Another take, then Start recording. Backing audio and the count-in use the same position. Cancel during the new pass to return to earlier takes.',
      'Pick a take and Listen. Keep all adds the selected take and mutes the others. To combine performances, select the take you want to start with and open Comp takes.',
      'Choose a source take. Drag over the phrase or set Start and End. Listen, set Blend in milliseconds to smooth the joins, then choose Use section. Repeat for the next phrase.',
      'Play the edit and choose Add layer. Keep alternate takes as muted layers saves the originals with the comp if there’s space. Open Layers to unmute them later.'
    ],
    note:'The tray holds up to eight passes and the mix holds eight layers. The tray is temporary. A comp plus three originals needs four free slots. If space is tight, keep the takes as layers first and make a backup.',
    action:['recordPlayer','Open recorder']
  },
  {
    key:'tempo', title:'Metronome, grid and count-in', tags:'bpm click tempo song tap bars beats snap subdivision speed',
    intro:'Select the BPM value beside the metronome. The grid sets editing positions and the click marks beats. Changing tempo leaves the audio at its original speed.',
    steps:[
      'Type 30 to 300 BPM or tap several beats on Tap tempo. Set 1 to 12 beats per bar. Choose a beat, half-beat or quarter-beat grid and Apply.',
      'Use Click or the metronome icon to hear the beat during playback and recording. A higher click marks each new bar. Change the click level in the BPM panel.',
      'Choose a recording count-in of 1, 2 or 4 bars. Count-in also works with Click off. The microphone capture and backing start together after the count.',
      'Enable Snap for timeline edits. For an existing layer choose Name, timing & trim → Snap start. The main waveform shows fewer grid lines on long songs.'
    ],
    note:'Tempo, meter, subdivision, timeline snap and count-in travel in project backups. Click, its volume and waveform visibility stay in this session. Use headphones to keep speaker sound out of the mic.',
    action:['openTempo','Open tempo & grid']
  },
  {
    key:'timeline', title:'Arrange clips and crossfade', tags:'timeline split move duplicate overlap delete position frames fades drag trim draft',
    intro:'Select a layer and open Timeline. The editor starts from its trimmed, dry audio. Other layers can provide material for the same edit.',
    steps:[
      'Tap the ruler or enter Playhead in seconds or frames. Zoom with + and −. Split inside a clip, then drag the new clip or set Position. Drag the edges or change Take in and Take out to trim it.',
      'Use Duplicate to repeat a clip. In Comp takes, Add at playhead inserts a selected range as another clip. Overlapping clips sound together.',
      'Overlap the end of one clip with the start of another. Select a clip, choose Crossfade and pick the other clip if asked. For one edge, enter Fade in or Fade out in milliseconds.',
      'Play the dry edit. Use Undo or Redo as needed. Start over discards the draft after confirmation. Add layer renders the arrangement as audio and mutes contributing layers. Replace changes the selected source while keeping that layer’s mix settings.'
    ],
    note:'Adding tracks keeps a draft. If a trim or move hides it, undo that change in Layers. Apply the edit before replacing sources, closing the app or backing up. The backup stores the rendered layer. Individual draft cuts stay in the editor.',
    action:['showArrange','Open timeline']
  },
  {
    key:'layers', title:'Layer, trim and balance', tags:'tracks mute solo rename delay nudge offset undo remove duplicate',
    intro:'Each project holds up to eight layers. The first source sets the project sample rate. The mixer aligns other rates automatically.',
    steps:[
      'Choose Layers → Add layer or drop files onto a loaded mix. Select the name or waveform of the layer you want to change.',
      'Use Volume and Pan to adjust the balance. Mute silences a layer. Solo leaves only soloed layers audible. A muted layer stays silent even when soloed.',
      'Open Name, timing & trim. Start at sets the layer position in seconds. Trim in and Trim end hide audio at the two edges. Start at playhead moves the layer to the cursor.',
      'Duplicate makes another layer with independent settings. Reset layer clears its mixing changes. Remove takes the selected layer out of the mix. Removing the last layer returns to the empty studio. Choose Undo removal before opening or recording a new track to bring it back. Saved backups stay available.'
    ],
    note:'Trimmed sections and muted layers remain in a project backup. For a listening copy, export the master. History shares the original audio and retains up to 32 edits as memory allows.',
    action:['showLayers','Open layers']
  },
  {
    key:'effects', title:'Track and master effects', tags:'fx rack insert chain bypass compression eq stereo delay reverb pitch gate plugin',
    intro:'The signal runs through track effects, track volume and pan, the mix bus, master effects and finally the mastering profile and limiter.',
    steps:[
      'Open FX → Track and choose a layer. Select + Add effect. Open a stage to change its controls, then move, duplicate, bypass or remove it. Each rack holds up to 20 effects.',
      'For a vocal, try a high-pass filter to reduce rumble, a compressor to even out loud phrases, a de-esser for sharp consonants and a little reverb for space. Compare each stage with bypass.',
      'Switch to Master to process the full mix. Use the rack bypass to compare the whole chain. Append saved FX adds a saved chain after the current stages.',
      'Live FX means the studio updates as it plays. Rendered means the browser is using a measured preview. Pause to refresh the waveform and full-track measurements.'
    ],
    note:'Inserts remain adjustable and leave the source unchanged. Delay and reverb stop at the layer boundary. Leave enough audio after a phrase for its tail to finish.',
    action:['showFx','Open FX']
  },
  {
    key:'processors', title:'Choose an effect', tags:'eq tone de-esser filter chorus tape tremolo phaser threshold dynamics compressor release wet dry',
    intro:'A stage processes the sound it receives from the stage above it. Listen with one change at a time. Bypass the stage to check your work.',
    steps:[
      'Use Gain for level. Choose three-band EQ to balance lows, mids and highs. Graphic EQ offers more fixed bands. Filter can reduce rumble with a high-pass or isolate a narrow frequency with a notch.',
      'A compressor reduces louder phrases above Threshold. Ratio sets how strongly. Attack and Release shape the response. A gate turns down quiet gaps. A de-esser reduces sharp S sounds in a chosen frequency range.',
      'Reverb adds room reflections. Delay adds repeats. Feedback changes their length. For one beat of delay, divide 60,000 by BPM to get milliseconds. Mix a little wet signal with the dry input.',
      'Stereo spread changes width. Chorus adds a moving detuned layer, phaser sweeps the tone, tremolo varies volume and auto pan moves the balance. Pitch shift moves the part up or down.',
      'Tape saturation adds harmonics. Lo-fi reduces resolution for a rougher sound. Check the output level after adding drive or blending Wet and Dry.'
    ],
    note:'If a stage causes an unexpected jump in volume, reduce the gain going into it and compare with bypass at a comfortable level.',
    action:['showFx','Open FX']
  },
  {
    key:'master', title:'Master and read the meters', tags:'sound tone gain eq ceiling profile loudness clipping dbtp lufs rms lra compare a b limiter level',
    intro:'Choose a profile in Sound and set Intensity. Listen at a comfortable level while comparing the same passage.',
    steps:[
      'Adjust lows, mids and highs under Tone. EQ off bypasses those bands. Under Gain, Auto gain starts from the dry input. Turn it off to set input gain yourself. Ceiling limits the rendered PCM peak.',
      'Original includes track edits and inserts. Master adds the master rack and profile. Match level adjusts playback volume for comparison. It leaves the exported master unchanged.',
      'Integrated LUFS measures loudness across the track. True peak in dBTP estimates peaks between samples. Range in LU describes loudness variation. RMS measures average signal level. Live peak follows playback.'
    ],
    note:'A dash can mean a recording is too short or quiet to measure. Leave extra peak headroom for MP3 or AAC. Reset returns mastering controls to their defaults and removes the reference.',
    action:['showSound','Open sound']
  },
  {
    key:'match', title:'Match a reference', tags:'tone width fit reference loudness analysis amount',
    intro:'Use another track to guide tone, stereo width and loudness. You need at least three seconds of measurable audio in both tracks.',
    steps:[
      'Open your mix, choose Match and add a reference from this device. You can also drop a file onto the reference panel.',
      'Adjust Amount, then compare at the same playhead. If matching pauses, check the length, mute and solo settings. Replace or remove the reference whenever you like.'
    ],
    note:'The reference guides processing and travels with a backup. It is never mixed into the listening copy or included in a stem.',
    action:['showMatch','Open match']
  },
  {
    key:'sampler', title:'Edit a sample precisely', tags:'sampler frames zero crop slice cut copy paste reverse normalize dc silence loop',
    intro:'Open Sampler and choose the source layer. Listen plays the dry selection. The source stays unchanged until you choose how to apply the edit.',
    steps:[
      'Drag across the waveform. Use Fit to zoom to the selection or Full to see the sample. Enter exact In and Out frames. Out is the first excluded frame. Snap to zero moves boundaries toward a zero crossing to reduce clicks.',
      'Crop keeps the selection. Cut, Copy, Paste, Insert and Delete edit regions. Try Reverse or a fade. Normalize adjusts peak level, Gain changes level by an amount, Remove DC centers the waveform and Silence keeps its duration.',
      'Use Loop crossfade to soften a repeating boundary. Undo or Redo edits. Choose Add slice to keep the original, or Replace layer to change its source.'
    ],
    note:'Add a slice or performance before closing the sampler. Unapplied changes, clipboard contents and keyboard settings are temporary.',
    action:['showSampler','Open sampler']
  },
  {
    key:'keys', title:'Play and record the keyboard', tags:'instrument keys pitch transpose note loop sampler polyphonic adsr envelope velocity',
    intro:'In Sampler, select your sound and choose Instrument. Play several notes together by touch or with A W S E D F T G Y H U J K.',
    steps:[
      'Set Root note, Tune in cents and Volume. Loop keys sustains the sample while a key is held. Adjust Loop fade to soften the seam.',
      'Attack controls the rise, Decay moves toward the Sustain level and Release fades after you let go. Set Velocity for how hard the notes play. Use Z and X to shift octaves or All off to release notes.',
      'For one transposition choose Add pitched layer. For a performance choose Record keys → Stop → Listen → Add performance. The web instrument can play up to 24 voices.',
      'Monitor offers Dry, Master or Track + master. The last choice also copies that track’s inserts, volume and pan to a new performance or pitched layer.'
    ],
    note:'Recording keys uses the instrument, so microphone permission is unnecessary. The performance becomes dry audio with any copied inserts still editable.',
    action:['showSampler','Open sampler']
  },
  {
    key:'presets', title:'Save a custom preset', tags:'settings library track presets recall apply save update rename delete json',
    intro:'A preset saves a sound you can reuse. A project backup keeps your actual recordings and arrangement.',
    steps:[
      'Set the profile, intensity, tone, gain, ceiling, reference amount and any master effects. In My presets, name the current settings and choose Save new.',
      'Select a saved preset and choose Apply. Use Update after editing to change that entry or save a new variation. Reset leaves the library intact.',
      'Use Track presets in a layer’s FX rack for a chain on just that layer. Use the JSON export and import controls to move personal presets between devices or browser installations.'
    ],
    note:'Presets do not contain audio, the reference file or microphone settings. Save a separate copy of your presets before clearing browser data.',
    action:['presets','Open my presets']
  },
  {
    key:'bandlab', title:'Import BandLab FX', tags:'preset link public share paste json bpm bandlab',
    intro:'Copy the public preset link from BandLab’s FX → My Presets → Share, or use supported effects JSON.',
    steps:[
      'Open My presets → Import from BandLab. Paste the link or JSON. Set the delay tempo if needed and choose Review preset.',
      'Check the stage order and warnings. Save only adds the preset to your library. Save & apply also changes the master. To target one layer, start the import in its FX rack.',
      'If a public link is blocked or expired, try a new share link or paste the source JSON. Private libraries, plug-in binaries and entire BandLab projects are outside the importer’s scope.'
    ],
    note:'Conversion is approximate. The review identifies skipped stages and limited values. A link lookup sends a preset identifier to BandLab. Pasted JSON is converted locally. Your audio is never sent.',
    action:['presets','Open my presets']
  },
  {
    key:'export', title:'Export WAV, FLAC, MP3 or M4A', tags:'download stereo master aac alac mp3 lossy lossless formats sample rate',
    intro:'Choose Export master, enter a file name and select Format and Sample rate. Download renders the latest master even while Original is selected.',
    steps:[
      'Use 24-bit WAV or FLAC for lossless delivery. WAV also offers 16-bit PCM and 32-bit float. M4A with Apple Lossless keeps the same 24-bit samples as a 24-bit WAV.',
      'MP3 uses 320 kbps. M4A with AAC targets 256 kbps. Both reduce file size and can raise decoded peaks. Leave headroom and play the downloaded file to check it.',
      'Keep the source rate unless you need another one. MP3 supports 32, 44.1 and 48 kHz. AAC also supports 64, 88.2 and 96 kHz. The menu disables rates that exceed device limits.'
    ],
    note:'Use the repeat download link if the browser blocks the first attempt. On iPhone, use Open in… → Save to Files if a preview opens. Close the preview and choose Done.',
    action:['export','Open export']
  },
  {
    key:'stems', title:'Export aligned stems', tags:'wav zip dry processed separate tracks layers bounce multitrack',
    intro:'Open Export master → Export stems or use Export stems in Layers. Get one ZIP of aligned stereo 32-bit float WAV files at the project rate.',
    steps:[
      'Choose Dry for the original layer sound with its trims and position. Processed includes the active track effects, volume and pan. Both creates two files per selected layer.',
      'Audible follows mute and solo. All includes muted takes and layers outside the solo group. Use None and tick individual layers for a custom selection.',
      'Choose Download ZIP, extract the files and place every WAV at time zero in your other editor. Each has the same duration, including leading and trailing silence.'
    ],
    note:'Master effects, matching, the profile, limiter and click stay out. Processed stems can peak above 0 dBFS. Reduce playback gain as needed. For large projects, export fewer layers per ZIP.',
    action:['layerStems','Open stem export']
  },
  {
    key:'backups', title:'Back up and restore a project', tags:'save local autosave eblproj backup download recover rename lost files restore snapshots version',
    intro:'Add pending takes, sampler performances and timeline edits to the mix first. A downloaded .eblproj file is your portable editable copy.',
    steps:[
      'Open Backups. Rename the project if needed and choose Download backup. Keep a copy on another device or in storage you control.',
      'For quick recovery choose Save here or turn on Autosave until I close this project. Wait for Saved here. This browser keeps the two newest saves per project. Autosave starts off on a new or restored project.',
      'Choose Open backup or Restore. Review the layers and confirm. A project includes original audio, even hidden trims, muted takes and a loaded reference, plus mixing controls, inserts, tempo and applied edits.',
      'Keep personal presets separately. Undo history, draft clip positions, microphone IDs and temporary recordings are excluded. Custom grid settings need a version of the app with tempo support.'
    ],
    note:'Backups are unencrypted. Clearing website data, uninstalling an app or losing a device can erase local saves. Share a master when others should only hear the finished song.',
    action:['backups','Open backups']
  },
  {
    key:'safari', title:'Install on iPhone or Mac', tags:'safari pwa ios mobile ipad offline home screen web app domain effbandlab.lol',
    intro:'Open effbandlab.lol in Safari. The studio works in the browser or as an installed web app.',
    steps:[
      'On iPhone or iPad, use Share → Add to Home Screen. Turn on Open as Web App if offered, then tap Add. Look under … or View More if the command is hidden. On Mac, choose File → Add to Dock.',
      'Let the studio load online once to cache its tools and demo. Open it again after installation. Public preset links need internet. You can use imported JSON offline.',
      'Safari, a Home Screen app and an older web address may keep separate saves. Download a backup from the original installation and use Open backup in the new one. Transfer presets separately.'
    ],
    note:'Keep the old installation until you have checked the restored layers. The Backups panel on the public site links to the original address.',
    action:['backups','Open backups']
  },
  {
    key:'keyshelp', title:'Shortcuts and troubleshooting', tags:'help keyboard storage limits silent blocked broken errors troubleshooting shortcuts privacy security',
    intro:'Use ? to open this guide. Escape closes a dialog or prompts you to protect an edit. The studio handles audio locally and needs no account.',
    steps:[
      'In the main studio, Space plays or pauses. A selects Original, B selects Master, L toggles Loop and M toggles the click. Left and Right seek five seconds. Hold Shift for quarter-second steps. Ctrl or ⌘ with S opens Backups.',
      'For silence, check Mute and Solo, device output and volume. Tap Play again after returning to the app. If a recording is interrupted, review any captured audio before retrying.',
      'For a missing mic, use the HTTPS site, allow microphone access in browser settings and reconnect the device. Use System default if the browser hides input names. Keep the app visible while recording.',
      'For import or memory errors, try a shorter mono or stereo file, close unused tabs or use a desktop. At 48 kHz, device limits allow about 5 or 12½ minutes per track. Unprotected local WAV and FLAC avoid browser-specific MP3 and AAC decoding.'
    ],
    note:'Choose Open source beside Buy me a coffee to view the code on GitHub. Both links open external sites. Credits and licenses are included in Export master.'
  }
];

function normalize(value) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[-–—]/g,' ');
}

export function bindGuide() {
  const dialog = $('guideDialog'), search = $('guideSearch'), list = $('guideTopics');
  const header = $('guideTopicTitle'), article = $('guideArticle'), action = $('guideAction');
  const entries = topics.map(topic=>{
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'guide-' + topic.key;
    button.textContent = topic.title;
    button.setAttribute('aria-controls','guideArticle');
    button.onclick = () => choose(topic,true);
    list.append(button);
    const title = normalize(topic.title + ' ' + topic.tags);
    return {button,topic,title,text:normalize([title,topic.intro,...topic.steps,topic.note].join(' '))};
  });
  function choose(topic,reading = false) {
    dialog.classList.toggle('reading',reading);
    for (const row of entries) {
      if (row.topic === topic) row.button.setAttribute('aria-current','true');
      else row.button.removeAttribute('aria-current');
    }
    article.hidden = !topic;
    if (!topic) return;
    header.textContent = topic.title;
    $('guideIntro').textContent = topic.intro;
    $('guideSteps').replaceChildren(...topic.steps.map(text=>{
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }));
    $('guideNote').textContent = topic.note;
    action.hidden = true;
    if (topic.action) {
      let [control,label] = topic.action;
      if (control === 'recordPlayer' && $('player').hidden) control = 'recordHome';
      if (control === 'importStemsHome' && !$('player').hidden) control = 'importStemsLayer';
      if (control === 'vocal' && !$('player').hidden) [control,label] = ['showLayers','Open layers'];
      const target = $(control);
      if (!target.disabled && !target.hidden) {
        action.textContent = label;
        action.hidden = false;
        action.onclick = () => {
          if (target.disabled || target.hidden) return;
          dialog.close();
          target.click();
          if (['showSound','showLayers','showFx','showMatch'].includes(control)) {
            target.focus({preventScroll:true});
            $('tools').scrollIntoView?.({block:'start'});
          }
        };
      }
    }
    if (reading) header.focus({preventScroll:true});
    article.scrollTop = 0;
  }
  function filter() {
    const words = normalize(search.value.trim()).split(/\s+/).filter(Boolean);
    const matches = [];
    for (const row of entries) {
      row.button.hidden = !words.every(word=>row.text.includes(word));
      if (!row.button.hidden) matches.push(row);
    }
    // Show title matches first but keep a stable reading order otherwise.
    matches.sort((a,b)=>words.filter(word=>b.title.includes(word)).length -
      words.filter(word=>a.title.includes(word)).length);
    list.replaceChildren(...matches.map(row=>row.button));
    list.scrollTop = 0;
    $('guideEmpty').hidden = !!matches.length;
    $('guideResults').textContent = matches.length + (matches.length === 1 ? ' topic' : ' topics');
    choose(matches[0]?.topic);
  }
  function open() {
    if (document.querySelector('dialog[open]')) return;
    search.value = '';
    filter();
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  $('showGuide').onclick = open;
  $('closeGuide').onclick = () => dialog.close();
  $('guideBack').onclick = () => {
    dialog.classList.remove('reading');
    list.querySelector('[aria-current]')?.focus();
  };
  search.oninput = filter;
  search.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      list.querySelector('button')?.click();
    }
  };
  document.addEventListener('keydown',e=>{
    if (e.key !== '?' || e.ctrlKey || e.altKey || e.metaKey || e.repeat ||
        e.target.closest?.('input,select,textarea,[contenteditable]') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    open();
  });
}
