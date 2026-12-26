import { createMasteringEngine } from './engine/index.js';
import { Preview, testSignal, layeredDemo, playbackGain, readTrack, rateOptions } from './audio.js';
import { bindMixer, bindTools } from './mixer.js';
import { bindRack } from './rack.js';
import { bindRecorder } from './recorder.js';
import { bindSampler } from './sampler.js';
import { element, rateLabel, stamp, number, createProfiles, fringe, drawCurve, drawWave, paintPreview } from './visuals.js';
import { bindGuide } from './guide.js';
import { bindStemImport, isStemZip } from './stem-import.js';
import { bindStems } from './stems.js';
import { bindTempo } from './tempo.js';
import { bindArrange } from './arrange.js';
import { bindBackups } from './backups.js';
import { bindPresets, presetControls, restorePreset } from './presets.js';

const $ = element;
const setPressed = (id, state) => $(id).setAttribute('aria-pressed', String(state));
const preview = new Preview(() => {
  paintPreview(preview);
  tempo?.transport();
}, {
  error:report,
  stopped() {
    queueMicrotask(() => {
      if (deferred && !preview.playing && !locked) schedule(true);
    });
  },
  mode(value) {
    const label = $('liveMode');
    label.hidden = false;
    label.dataset.mode = value;
    label.textContent = value === 'rendered' ? 'Rendered' : 'Live FX';
    label.title = value === 'rendered' ? 'Live processing is unavailable. Playing the measured preview.' :
      'Track and master effects run during playback. Pause for full-track measurements.';
  }
});
const frameLimit = (navigator.deviceMemory || (navigator.maxTouchPoints > 1 ? 4 : 8)) <= 4
  ? 14400000 : 36000000;
const bands = ['low_db', 'mid_db', 'high_db'];
const faders = ['intensity', ...bands, 'input_gain_db', 'ceiling_db', 'amount'];
let engine, source, master, settings, applied, reference, presets, mixer, rack, showTool, mixing, recording, sampler;
let waiting = false, locked = true, original = false, amount = 70;
let backups, tempo, arrange, stemImport;
let generation = 0, timer = null, downloadURL = null;
let lastWave = null, deferred = false, dryGain = -4.5;

function progress(label = '', fraction = 0) {
  if ($('activity').textContent !== label) $('activity').textContent = label;
  $('progress').hidden = !label;
  const p = Math.floor(100 * Math.min(1, Math.max(.02, fraction)));
  $('progress').setAttribute('aria-valuenow', p);
  $('progress').style.width = p + '%';
}

function report(error) {
  if (error?.name === 'AbortError') return;
  $('message').querySelector('span').textContent = error?.message || 'Couldn’t complete this action.';
  $('message').hidden = false;
}

function playAction(action) {
  try { action(); }
  catch (error) { preview.pause(); report(error); }
}

function draw() {
  if (!engine) return;
  drawCurve(engine, waiting ? settings : applied || settings, source?.sampleRate || 48000);
  if (lastWave) drawWave(lastWave);
  tempo?.draw();
}

function showFader(key) {
  const slider = $(key);
  const output = slider.parentElement.querySelector('output');
  const percent = key === 'intensity' || key === 'amount';
  const auto = key === 'input_gain_db' && settings.auto_gain;
  const value = auto ? dryGain :
    key === 'amount' ? amount : settings[key];
  slider.value = value;
  const min = Number(slider.min), max = Number(slider.max);
  const pos = n => 100 * Math.max(0, Math.min(1, (n - min) / (max - min))) + '%';
  slider.style.setProperty('--pos', pos(value));
  slider.style.setProperty('--center', pos(min < 0 && max > 0 ? 0 : min));
  // Imported presets can carry fractional percentages beyond the slider step.
  const label = percent ? Number(value.toFixed(2)) + '%' : number(value, true) + (key === 'ceiling_db' ? ' dBTP' : ' dB');
  output.textContent = auto && !source ? 'Auto' : label;
  slider.setAttribute('aria-valuetext', output.textContent);
  slider.disabled = locked || !!auto || (bands.includes(key) && !!settings.eq_bypass);
}

// Freeze automatic gain from the unprocessed project. A boost in either
// insert chain must remain a boost on playback and in the exported file.
function resolvedSettings(controls = settings, gain = dryGain) {
  return {...controls, fx:controls.fxBypass ? undefined : controls.fx, insertHeadroom:true, auto_gain:0,
    input_gain_db:controls.auto_gain ? gain : controls.input_gain_db};
}

function sync() {
  const loaded = !!source, ready = !!master && !waiting;
  const pending = mixer.pending && !deferred;
  presets.sync(locked);
  mixer.sync(locked, deferred);
  rack(settings.fx,locked,!!settings.fxBypass);
  const busy = locked || (waiting && !deferred) || pending;
  recording(busy);
  arrange.sync(busy);
  stemImport.sync(busy);
  $('layerStems').hidden = !loaded;
  $('layerStems').disabled = busy;
  sampler(locked || pending);
  backups.sync(locked);
  $('editSample').disabled = !loaded || locked || pending;
  const dirty = presets.active || !!settings.fx?.length || !!reference || amount !== 70 ||
    Object.keys(engine.defaults).some(key => settings[key] !== engine.defaults[key]);
  $('reset').disabled = locked || !dirty;
  for (const id of ['choose', 'demo', 'vocal', 'open', 'trackChoice']) $(id).disabled = locked || pending;
  $('add').disabled = !loaded || locked || pending;
  $('remove').disabled = locked;
  $('add').textContent = reference ? 'Replace' : 'Add reference';
  $('remove').hidden = $('amountControl').hidden = !reference;
  $('refName').textContent = reference ? reference.title : 'Reference';
  const paused = !!(reference && amount && applied && !applied.match_enabled);
  $('referenceHint').textContent = paused ?
    'Match paused. Both tracks need at least three seconds of measurable audio.' :
    'Match tone, width and loudness to a second track.';
  $('showMatch').classList.toggle('matchPaused',paused);
  $('showMatch').title = paused ? 'Reference matching paused' : 'Reference matching';
  $('export').disabled = (!ready && !deferred) || locked;
  $('open').hidden = $('player').hidden = $('readings').hidden = !loaded;
  if (!loaded) $('compactPlay').hidden = true;
  $('drop').hidden = loaded;
  tempo.sync(locked);
  $('monitor').classList.toggle('empty', !loaded);
  $('monitor').setAttribute('aria-busy', String(locked || (waiting && !deferred)));
  $('picker').disabled = $('eq').disabled = $('auto_gain').disabled = locked;
  $('picker').value = String(settings.profile);
  const buttons = $('profiles').children;
  for (let i = 0; i < buttons.length; ++i) {
    buttons[i].setAttribute('aria-pressed', String(i === settings.profile));
    buttons[i].disabled = locked;
  }
  $('miniCurve').replaceChildren(buttons[settings.profile].firstElementChild.cloneNode(true));
  $('blurb').textContent = engine.profiles[settings.profile].blurb;
  $('auto_gain').checked = !!settings.auto_gain;
  setPressed('eq', !settings.eq_bypass);
  $('eq').querySelector('span').textContent = settings.eq_bypass ? 'EQ off' : 'EQ on';
  for (const key of faders) showFader(key);
  drawCurve(engine, waiting ? settings : applied || settings, source?.sampleRate || 48000);
  if (!source) {
    $('title').textContent = $('metadata').textContent = '';
    $('envelope').removeAttribute('d');
    $('ticks').replaceChildren();
    $('measureNote').hidden = $('liveMode').hidden = true;
    for (const id of ['rewind','play','compactPlay','loop','seek','level','original','master']) $(id).disabled = true;
    for (const id of ['lufs', 'peak', 'lra', 'rms', 'live']) $(id).textContent = '—';
    return;
  }
  $('title').textContent = source.title;
  $('metadata').textContent = (source.codec ? source.codec.toUpperCase() + ' · ' : '') +
    rateLabel(source.sampleRate) + (source.converted ? ' decoded' : '') +
    (source.channels === 1 ? ' · Mono · ' : ' · Stereo · ') + stamp(preview.duration, true);
  for (const id of ['rewind','play','compactPlay','loop','seek','level','original']) $(id).disabled = locked;
  $('master').disabled = locked || !master;
  setPressed('original', original || !master);
  setPressed('master', !original && !!master);
  setPressed('loop', preview.loop);
  const selected = (original || !master) ? source : master;
  $('monitor').classList.toggle('isOriginal', selected === source);
  const live = resolvedSettings();
  if (reference && amount && applied?.match_enabled)
    for (const key of ['match_enabled','match_gains_db','match_trim_db','match_width']) live[key] = applied[key];
  const level = playbackGain(source,master,$('level').checked);
  preview.configure(engine.module, mixer.project, live, original, level);
  playAction(() => preview.select(selected, $('level').checked));
  const waveform = deferred ? source : selected;
  if (lastWave !== waveform) {
    lastWave = waveform;
    drawWave(waveform);
  }
  const stats = original && !mixer.pending ? source.stats : !original && ready ? master.stats : null;
  $('measureNote').hidden = !deferred;
  $('lufs').textContent = number(stats?.lufs_integrated);
  $('peak').textContent = number(stats?.true_peak_db);
  $('lra').textContent = number(preview.duration >= 3 ? stats?.lra : null);
  $('rms').textContent = number(stats?.rms_db);
}

// Queued work can be superseded in the worker. The revision also guards against
// results from an active job arriving after a newer edit on the main thread.
function invalidate() {
  clearTimeout(timer);
  mixing?.abort();
  mixing = undefined;
  return ++generation;
}

const lostRuntime = error => ['WasmMemoryError', 'RuntimeError', 'SourceLostError'].includes(error.name);

async function restoreSource() {
  locked = true;
  preview.pause();
  progress('Restoring audio…');
  sync();
  try {
    await engine.load(source);
    return true;
  } catch {
    source = master = reference = lastWave = applied = null;
    mixer.commit(null);
    waiting = false;
    preview.load(null);
    report(new Error('The worker ran out of memory. Choose a shorter file.'));
    return false;
  } finally {
    locked = false;
    progress();
    sync();
  }
}

// Muting the last audible layer or trimming to a one-shot should not
// invalidate a project. Keep its reference and retry after the next edit.
async function matchSettings(processor,ref,strength,base,notify,existing) {
  try { return await processor.match(ref,strength/100,base,notify); }
  catch (error) {
    if (existing && error.name==='MatchSignalError') return null;
    throw error;
  }
}

async function makeMix(revision, ref) {
  const base = resolvedSettings();
  const matching = ref && amount > 0;
  const start = matching ? .55 : 0;
  const onProgress = (label, offset, weight) => p => {
    if (revision === generation) progress(label, offset + weight * p);
  };
  let parameters = base;
  if (matching) {
    const notify = onProgress('Matching reference…', 0, start);
    notify(0);
    const match = await matchSettings(engine,ref,amount,base,notify,ref===reference);
    if (revision !== generation) return false;
    parameters = { ...base, ...match };
  }
  const notify = onProgress('Measuring master…', start, 1 - start);
  notify(0);
  const next = await engine.render(parameters, notify);
  if (revision !== generation) return false;
  master = next;
  applied = parameters;
  waiting = false;
  return true;
}

async function sumProject(project, revision) {
  const controller = mixing = new AbortController();
  const notify = p => { if (revision === generation) progress('Mixing layers…',p); };
  notify(0);
  const result = await engine.mixLayers(project.items, project.rate, frameLimit, notify, controller.signal, true);
  if (revision !== generation) throw new DOMException('Newer layer edit', 'AbortError');
  return {...result, title:project.name, codec:project.items.length === 1 ? '1 layer' : project.items.length+' layers'};
}

function schedule(immediate = false) {
  const revision = invalidate();
  waiting = !!source;
  // Listening never depends on the file worker. Only reference fitting and
  // loudness-matched monitoring need fresh measurements while playing.
  deferred = !!source && preview.live && !reference && !$('level').checked;
  sync();
  if (!source || deferred) { progress(); return; }
  progress(mixer.pending ? 'Mixing layers…' : 'Measuring master…');
  timer = setTimeout(() => measure(revision), immediate ? 0 : preview.live ? 400 : 135);
}

async function measure(revision) {
  const project = mixer.pending ? mixer.project : null;
  try {
    // Never publish a partial edit. The previous mix remains playable and
    // exports stay disabled until the latest arrangement is mastered.
    let next;
    if (project) {
      next = await sumProject(project,revision);
      const measured = await engine.load(next);
      if (revision !== generation) return;
      Object.assign(next,measured);
    }
    if (!await makeMix(revision, reference)) return;
    if (project) {
      source = next;
      mixer.commit(project);
      playAction(() => preview.replace(source, original ? source : master, $('level').checked));
    }
  } catch (error) {
    if (revision !== generation) return;
    if (project) {
      mixer.rollback();
      if (!await restoreSource()) return;
      report(error);
      schedule(true);
      return;
    }
    master = null;
    applied = null;
    waiting = false;
    original = true;
    if (lostRuntime(error) && !await restoreSource()) return;
    report(error);
  }
  progress();
  sync();
  return !!master && !waiting;
}

// User actions that consume a complete file must first commit the newest
// live draft. Never download a master measured before the last edit.
async function commitLive() {
  if (!deferred) return true;
  const revision = invalidate();
  deferred = false;
  locked = true;
  preview.pause();
  sync();
  try { return await measure(revision); }
  finally { locked = false; sync(); }
}

function edit(key, value) {
  if (locked || (key === 'amount' ? amount : settings[key]) === value) return;
  if (key === 'amount') amount = value;
  else settings = {...settings, [key]: value};
  schedule();
}

async function confirmReplace() {
  const dialog = $('replaceMix');
  dialog.returnValue = '';
  dialog.showModal();
  await new Promise(resolve => dialog.addEventListener('close',resolve,{once:true}));
  return dialog.returnValue === 'replace';
}

async function openTrack(input, asReference = false, append = false) {
  if (Array.isArray(input) && input.some(file=>/\.eblproj$/i.test(file.name))) {
    if (input.length!==1 || asReference) return report(new Error('Open one project backup at a time.'));
    return backups.open(input[0]);
  }
  if (deferred && !await commitLive()) return;
  if (locked || mixer.pending || document.querySelector('dialog[open]') || (asReference && !source)) return;
  const files = Array.isArray(input) ? input : [input];
  if (!files.length) return;
  if (asReference && files.length > 1) return report(new Error('Choose just one reference track.'));
  if (files.some(isStemZip)) {
    if (asReference) return report(new Error('Use one audio file as a reference. Open a stems ZIP in Layers.'));
    return stemImport.open(files);
  }
  if (files.length + (append ? mixer.count : 0) > 8) return stemImport.open(files);
  if (!asReference && !append && (mixer.project?.protect || arrange.hasDraft) && !await confirmReplace()) return;
  append = append && !!source;
  const revision = invalidate(), resume = waiting;
  $('message').hidden = true;
  preview.pause();
  locked = true;
  sync();
  const reading = asReference ? 'Reading reference…' : 'Reading audio…';
  progress(reading);
  let staged = false;
  try {
    if (!append && !asReference && source) await backups.flush();
    const notify = p => progress(reading, p);
    let next, tracks = [], project;
    if (input === 'vocal') {
      const demo = await layeredDemo(engine,frameLimit,notify);
      next = demo.mix;
      tracks = demo.tracks;
    } else if (input === 'signal') {
      next = {...testSignal(),title:'Stereo test signal'};
      tracks.push(next);
    } else {
      let remaining = 2*frameLimit - (append ? mixer.frames : 0);
      for (const [i,file] of files.entries()) {
        if (remaining < 1) throw new Error('This mix is full. Remove a layer or use shorter audio.');
        const clip = await readTrack(file,engine,Math.min(frameLimit,remaining),p => notify((i+p)/files.length));
        remaining -= clip.left.length;
        clip.title = file.name.replace(/\.[^.]+$/, '') || 'Untitled';
        tracks.push(clip);
      }
      if (tracks.length === 1 && !append) next = tracks[0];
    }
    if (asReference) {
      // Preserve the last usable reference and master if matching fails.
      if (await makeMix(revision, next)) reference = next;
    } else {
      project = mixer.plan(tracks,append,next?.title,input === 'vocal');
      if (!next) next = await sumProject(project,revision);
      progress('Analyzing audio…');
      staged = true;
      const measured = await engine.load(next);
      if (append) {
        if (!await makeMix(revision,reference)) return;
        source = {...next,...measured};
        mixer.commit(project,true);
        playAction(() => preview.replace(source, original ? source : master, $('level').checked));
      } else {
        dryGain = measured.autoGainDb;
        $('liveMode').hidden = true;
        source = {...next,...measured};
        mixer.commit(project);
        reference = master = lastWave = applied = null;
        original = false;
        preview.load(source);
        backups.begin();
      }
      if (mixer.count > 1) showTool('Layers');
      locked = false;
      if (!append) schedule(true);
      else { progress(); sync(); }
      return true;
    }
  } catch (error) {
    if (source && (staged || lostRuntime(error)) && !await restoreSource()) return;
    report(error);
    if (resume) {
      locked = false;
      schedule(true);
      return;
    }
  }
  locked = false;
  progress();
  sync();
}

// Stage newly recorded, arranged and restored audio on an independent
// worker. A failed match, decoder or effects graph must leave the previous
// project playable and the unsaved take or edit available for another try.
async function stageProject(project, controls, gain, ref, strength, notify, worker, signal) {
  let candidate = worker;
  try {
    candidate ??= await createMasteringEngine();
    const mix = await candidate.mixLayers(project.items,project.rate,frameLimit,p=>notify(.45*p),signal,true);
    notify(.45);
    const measurement = await candidate.load(mix);
    const nextSource = {...mix,...measurement,title:project.name,
      codec:project.items.length===1 ? '1 layer' : project.items.length+' layers'};
    const nextGain = gain ?? measurement.autoGainDb;
    const base = resolvedSettings(controls,nextGain);
    const match = ref && strength > 0 ?
      await matchSettings(candidate,ref,strength,base,p=>notify(.45+.2*p),true) : null;
    const parameters = {...base,...match};
    const nextMaster = await candidate.render(parameters,p=>notify(.65+.35*p));
    if (signal?.aborted) throw new DOMException('Import canceled.','AbortError');
    const old = engine;
    engine = candidate;
    candidate = undefined;
    old.dispose();
    source = nextSource;
    master = nextMaster;
    applied = parameters;
    settings = controls;
    dryGain = nextGain;
    amount = strength;
    reference = ref;
    deferred = waiting = false;
    lastWave = null;
    $('message').hidden = true;
  } finally { candidate?.dispose(); }
}

// A zero-track mix cannot be rendered or backed up. Park only the dry
// project and its settings in mixer history, never a stale measured mix.
async function removeLast() {
  if (locked || !source || mixer.count !== 1) return;
  locked = true;
  invalidate();
  preview.pause();
  sync();
  try {
    await backups.flush();
    mixer.detach({settings,amount,reference,dryGain,original,preset:presets.selected,
      tempo:tempo.session, time:preview.time, loop:preview.loop, level:$('level').checked});
    backups.suspend();
    waiting = deferred = original = false;
    source = master = reference = applied = lastWave = null;
    settings = engine.defaults;
    amount = 70;
    dryGain = -4.5;
    presets.clear();
    preview.load(null);
    preview.setLoop(false);
    $('level').checked = false;
    tempo.session = null;
    $('message').hidden = true;
    engine.unload().catch(report);
  } catch (error) { report(error); }
  finally {
    locked = false;
    if (waiting) schedule(true);
    else { progress(); sync(); }
  }
  if (!source) $('undoRemoval').focus();
}

async function restoreLast({project,state}) {
  if (locked || source || !state) return;
  locked = true;
  invalidate();
  sync();
  try {
    // Build on a separate worker so a failed restore leaves Undo available.
    await stageProject(project,state.settings,state.dryGain,state.reference,state.amount,
      p=>progress('Restoring layer…',p));
    mixer.reattach();
    original = state.original;
    presets.restoreSelection(state.preset);
    preview.load(source);
    preview.setLoop(state.loop);
    preview.seek(state.time);
    $('level').checked = state.level;
    tempo.session = state.tempo;
    backups.resume();
    showTool('Layers');
  } catch (error) { report(error); }
  finally {
    locked = false;
    progress();
    sync();
  }
  if (source) $('layerList').querySelector('.layerSelect')?.focus();
}

async function restoreProject(saved,notify) {
  if (locked) throw new Error('Wait for the studio to finish processing.');
  const restored = restorePreset(saved.controls);
  const nextSettings = {...engine.defaults,...restored.settings,fxBypass:saved.fxBypass};
  const project = mixer.fromBackup(saved.project);
  locked = true;
  invalidate();
  preview.pause();
  sync();
  try {
    await stageProject(project,nextSettings,saved.dryGain,saved.reference || null,restored.amount,notify);
    mixer.commit(project,false,saved.active);
    tempo.restore(saved.tempo);
    original = false;
    presets.clear();
    $('liveMode').hidden = true;
    preview.load(source);
    showTool('Layers');
  } finally {
    locked = false;
    if (waiting) schedule(true);
    else sync();
  }
}

async function commitLayers({next,index}) {
  if (locked || mixer.pending || waiting) throw new Error('Wait for the current mix to finish.');
  const append = !!source;
  locked = true;
  invalidate();
  preview.pause();
  sync();
  try {
    await stageProject(next,settings,append ? dryGain : null,reference,amount,p=>progress('Preparing layers…',p));
    mixer.commit(next,append,index);
    if (append) preview.replace(source,original ? source : master,$('level').checked);
    else {
      original = false;
      preview.load(source);
      backups.begin();
    }
    showTool('Layers');
    return true;
  } finally {
    locked = false;
    progress();
    sync();
  }
}

// Decode one selected file at a time and use the same worker to stage the
// resulting mix. On failure or cancellation, no partial project is installed.
async function importTracks({batch,append,name,signal,notify}) {
  if (locked || mixer.pending || waiting) throw new Error('Wait for the current mix to finish, then try again.');
  if (!batch.length || batch.length + (append ? mixer.count : 0) > 8)
    throw new Error('Choose tracks that fit within eight layers.');
  locked = true;
  invalidate();
  preview.pause();
  sync();
  let worker;
  const stop = () => { if (worker !== engine) worker?.dispose(); };
  const check = () => { if (signal.aborted) throw new DOMException('Import canceled.','AbortError'); };
  signal.addEventListener('abort',stop,{once:true});
  try {
    if (!append && source) await backups.flush();
    check();
    worker = await createMasteringEngine();
    check();
    const tracks = [];
    let available = 2*frameLimit - (append ? mixer.frames : 0);
    for (const [i,entry] of batch.entries()) {
      if (available < 1) throw new Error('This mix is full. Choose fewer or shorter tracks.');
      const tick = p => notify('Reading ' + (i+1) + ' of ' + batch.length + ' · ' + entry.title,
        .65 * (i+p)/batch.length);
      tick(0);
      try {
        const file = await entry.read(p=>tick(.3*p));
        check();
        const track = await readTrack(file,worker,Math.min(frameLimit,available),p=>tick(.3+.7*p));
        check();
        available -= track.left.length;
        tracks.push({...track,title:entry.title});
      } catch (error) {
        check();
        throw new Error(entry.title + ' · ' + (error.message || 'Couldn’t open this track.') +
          ' Uncheck it to import the rest, or try a WAV export.');
      }
    }
    const next = mixer.plan(tracks,append,name);
    next.protect = true;
    await stageProject(next,settings,append ? dryGain : null,append ? reference : null,amount,
      p=>notify('Mixing layers…',.65+.35*p),worker,signal);
    mixer.commit(next,append);
    if (append) preview.replace(source,original ? source : master,$('level').checked);
    else {
      original = false;
      $('liveMode').hidden = true;
      preview.load(source);
      backups.begin();
    }
    showTool('Layers');
  } finally {
    signal.removeEventListener('abort',stop);
    stop();
    locked = false;
    sync();
  }
}

function bindControls() {
  presets = bindPresets({
    profiles: engine.profiles,
    current: () => presetControls(settings, amount),
    hasReference: () => !!reference,
    pause: () => preview.pause(),
    apply: saved => {
      settings = {...engine.defaults, ...saved.settings};
      amount = saved.amount;
      // Recompute the match using the reference currently loaded in the studio.
      schedule(true);
    }
  });
  tempo = bindTempo({preview,report,changed:()=>backups.sync(locked)});
  const getTempo = () => tempo.settings;
  mixer = bindMixer({schedule,report,currentTime:() => preview.time,presets,frameLimit,getTempo,removeLast,restoreLast,
    metadata:()=>backups.sync(locked)});
  showTool = bindTools(draw);
  stemImport = bindStemImport({mixer,frameLimit,preview,commitLive,apply:importTracks,report,confirmReplace});
  rack = bindRack({presets, mixer, report, openFX:() => showTool('Fx'),
    bypassMaster:value => edit('fxBypass',value),
    applyMaster(fx) {
      if (!fx && settings.fxBypass) settings = {...settings,fxBypass:false};
      edit('fx',fx);
    }
  });
  // Capture belongs to this window and survives a project worker swap.
  recording = bindRecorder({preview,mixer,frameLimit,tempo,commitLive:() => deferred && commitLive(),
    keep:(_take,_offset,takes,index) => commitLayers(mixer.planTakes(takes,index)),
    comp:takes => arrange.open('comp',[],takes)});
  arrange = bindArrange({preview,mixer,frameLimit,commitLive,showLayers:()=>showTool('Layers'),report,
    getTempo,getEngine:()=>engine,mixLayers:(...args)=>engine.mixLayers(...args),
    keepScratch:()=>recording.alternates().length,
    commit:edit => {
      if (!edit.scratch) return commitLayers(mixer.planArrangement(edit));
      const comp = {...edit.track,title:edit.name,offset:edit.offset};
      return commitLayers(mixer.planTakes([comp,...recording.alternates()]));
    }
  });
  sampler = bindSampler({preview,mixer,frameLimit,openTrack,commitLive,report,
    showLayers:() => showTool('Layers')});
  let latest, controlSource;
  backups = bindBackups({frameLimit,boundedName,report,pause:()=>preview.pause(),restore:restoreProject,
    rename(name) {
      if (!source || locked) return;
      source.title = name;
      mixer.rename(name);
      $('title').textContent = name;
    },
    snapshot() {
      const project = mixer.project;
      if (!project) { latest = controlSource = null; return null; }
      const active = project.items.indexOf(mixer.selected);
      if (latest?.project!==project || latest.active!==active || controlSource!==settings || latest.tempo!==getTempo() ||
          latest.reference!==reference || latest.controls.matchAmount!==amount || latest.dryGain!==dryGain) {
        latest = {project,active,tempo:getTempo(),controls:presetControls(settings,amount),reference,dryGain,fxBypass:!!settings.fxBypass};
        controlSource = settings;
      }
      return latest;
    }
  });
  // Saving, renaming and deleting can change Reset without a DSP revision.
  $('presetDialog').addEventListener('close', sync);
  const warnDraft = () => { $('backupDraft').hidden = !arrange.hasDraft; };
  $('arrange').addEventListener('close',warnDraft);
  $('backupDialog').addEventListener('beforetoggle',warnDraft);
  createProfiles(engine, profile => edit('profile', profile));
  for (const key of faders) {
    const input = $(key);
    input.parentElement.htmlFor = key;
    input.setAttribute('aria-label', input.parentElement.firstChild.textContent.trim());
    input.addEventListener('input', () => edit(key, Number(input.value)));
    input.addEventListener('dblclick', () => {
      if (!input.disabled) edit(key, key === 'amount' ? 70 : engine.defaults[key]);
    });
  }
  $('auto_gain').addEventListener('change', e => edit('auto_gain', Number(e.target.checked)));
  $('eq').onclick = () => edit('eq_bypass', 1 - settings.eq_bypass);
  for (const id of ['toneTab','gainTab']) $(id).onclick = () => {
    $('tone').classList.toggle('showGain',id === 'gainTab');
    setPressed('toneTab', id === 'toneTab');
    setPressed('gainTab', id === 'gainTab');
    draw();
  };
  $('reset').onclick = () => {
    presets.clear();
    settings = engine.defaults;
    reference = null;
    amount = 70;
    schedule(true);
  };
  $('remove').onclick = () => { reference = null; schedule(true); };
  $('choose').onclick = $('open').onclick = () => $('file').click();
  $('add').onclick = () => $('reference').click();
  $('demo').onclick = () => openTrack('signal');
  $('vocal').onclick = () => openTrack('vocal');
  $('trackChoice').onchange = e => {
    const choice = e.target.value;
    e.target.value = '';
    if (choice === 'file') $('file').click();
    else if (choice) openTrack(choice);
  };
  $('addLayer').onclick = () => $('layerFiles').click();
  for (const id of ['file','reference','layerFiles']) {
    $(id).addEventListener('change', e => {
      const files = Array.from(e.target.files);
      e.target.value = '';
      if (files.length) openTrack(files, id === 'reference', id === 'layerFiles');
    });
  }
  document.addEventListener('dragover', e => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!locked && !document.querySelector('dialog[open]')) document.body.classList.add('drag');
  });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
  document.addEventListener('drop', e => {
    e.preventDefault();
    document.body.classList.remove('drag');
    if (locked || document.querySelector('dialog[open]')) return;
    const files = Array.from(e.dataTransfer.files);
    const asReference = !!source && !!e.target.closest?.('.reference');
    openTrack(files, asReference, !!source && !asReference);
  });
  let resize;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resize);
    resize = requestAnimationFrame(draw);
  });
}

function bindTransport() {
  function toggle() {
    if (preview.playing) preview.pause();
    else preview.play().catch(report);
  }
  function select(dry) {
    if (!dry && !master) return;
    original = dry;
    sync();
  }
  function seek(t) { playAction(() => preview.seek(t)); }
  $('original').onclick = () => select(true);
  $('master').onclick = () => select(false);
  $('level').addEventListener('change', () => deferred ? schedule() : sync());
  $('play').onclick = $('compactPlay').onclick = toggle;
  // Keep listening available when the waveform has scrolled out of reach.
  if (typeof IntersectionObserver !== 'undefined') {
    const transport = new IntersectionObserver(([entry]) => {
      const past = entry.boundingClientRect.bottom <= (entry.rootBounds?.top || 0);
      $('compactPlay').hidden = !source || entry.isIntersecting || !past;
    },{rootMargin:'-60px 0px 0px 0px'});
    transport.observe($('play'));
  }
  $('rewind').onclick = () => seek(0);
  $('loop').onclick = () => {
    playAction(() => preview.setLoop(!preview.loop));
    setPressed('loop', preview.loop);
  };
  $('seek').addEventListener('input', e => seek(Number(e.target.value) * preview.duration));
  document.addEventListener('keydown', e => {
    if (!source || locked || document.querySelector('dialog[open]') || e.altKey || e.metaKey || e.ctrlKey ||
        e.target.closest?.('select,textarea,input:not([type=range])')) return;
    if (e.code === 'Space') {
      if (e.target.closest?.('button')) return;
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if (e.code === 'KeyA') select(true);
    else if (e.code === 'KeyB') select(false);
    else if (e.code === 'KeyL' && !e.repeat) $('loop').click();
    else if (e.code === 'KeyM' && !e.repeat) $('toggleClick').click();
    else if (['ArrowLeft', 'ArrowRight'].includes(e.code) &&
             (!e.target.closest?.('input') || e.target === $('seek'))) {
      e.preventDefault();
      seek(preview.time + (e.shiftKey ? .25 : 5) * (e.code === 'ArrowLeft' ? -1 : 1));
    }
  });
  window.addEventListener('pagehide', () => { preview.pause(); preview.release(); });
}

function forgetDownload() {
  if (downloadURL) URL.revokeObjectURL(downloadURL);
  downloadURL = null;
  $('download').noValidate = false;
  $('filename').defaultValue = '';
  $('retry').hidden = true;
  $('retry').removeAttribute('href');
}

function refreshRates() {
  const rate = master.sampleRate, menu = $('outputRate');
  const {rates, available, selected} = rateOptions($('format').value, rate, master.left.length, frameLimit);
  menu.replaceChildren();
  for (const value of rates) {
    const option = document.createElement('option');
    option.value = String(value);
    option.disabled = !available.includes(value);
    option.textContent = rateLabel(value) + (option.disabled ? ' · Track too long' : rate === value ? ' · Source' : '');
    menu.appendChild(option);
  }
  menu.value = String(selected);
  showFormat();
}

function exportOptions(kind, rate, frames) {
  const lossy = kind === 'mp3' || kind === 'aac';
  const compressed = lossy || kind === 'alac';
  const output = Number($('outputRate').value);
  const count = Math.max(1, Math.round(frames * (output / rate)));
  const suffix = kind === 'mp3' ? 'mp3' : compressed ? 'm4a' : kind === 'flac' ? 'flac' : 'wav';
  const bytes = lossy ? frames * (kind === 'mp3' ? 40000 : 32000) / rate :
    compressed || kind === 'flac' ? 0 : 44 + count * Number(kind) / 4;
  return {suffix, output, lossy, compressed, bytes};
}

function showFormat() {
  forgetDownload();
  const kind = $('format').value;
  const {suffix, output, lossy, compressed, bytes} = exportOptions(kind, master.sampleRate, master.left.length);
  const size = bytes ? ' · ' + (compressed ? '≈ ' : '') +
    (bytes < 100000 ? Math.ceil(bytes / 1000) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB') : '';
  const rate = (output !== master.sampleRate ? 'Convert to ' : '') + rateLabel(output);
  $('fileInfo').textContent = '.' + suffix + ' · ' + rate + ' · Stereo' + size;
  $('lossy').hidden = !lossy;
  const tooLong = !output || Math.round(master.left.length * (output / master.sampleRate)) > frameLimit;
  $('exportError').hidden = !tooLong;
  if (tooLong) $('exportError').textContent =
    'This track is too long at the available rates. Choose a lossless format at the source rate or a shorter track.';
  $('encode').disabled = tooLong;
  $('encode').textContent = 'Download';
  $('cancel').textContent = 'Cancel';
  $('cancel').hidden = false;
}

// Reserve room for the suffix and extension on filesystems with byte limits.
// Keep a user's chosen name when switching between the two M4A codecs.
function boundedName(value, maxBytes, maxUnits = 140) {
  const encoder = new TextEncoder();
  const groups = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter().segment(value) : value;
  let result = '';
  for (const item of groups) {
    const character = item.segment ?? item;
    if (result.length + character.length > maxUnits) break;
    maxBytes -= encoder.encode(character).length;
    if (maxBytes < 0) break;
    result += character;
  }
  return result.trim();
}

function suggestedName(profile, kind) {
  const label = kind === 'aac' ? ' (AAC)' : kind === 'alac' ? ' (ALAC)' : '';
  const suffix = ' - ' + profile + ' Master' + label;
  const title = boundedName(source.title, 235 - new TextEncoder().encode(suffix).length, 140 - suffix.length);
  return (title || 'Track') + suffix;
}

function bindExport() {
  const save = $('save');
  let exportTicket = 0, controller, suggestion;
  bindStems({frameLimit,mixer,preview,commitLive,report,mixLayers:(...args)=>engine.mixLayers(...args),
    recover:async error=>{ if (lostRuntime(error)) await restoreSource(); }});
  $('export').onclick = async () => {
    if (deferred && !await commitLive()) return;
    if (!master || locked || waiting || $('presetDialog').open) return;
    preview.pause();
    const name = engine.profiles[settings.profile].name;
    suggestion = suggestedName(name, $('format').value);
    $('filename').value = suggestion;
    $('summary').textContent = 'Preview · ' + name + ' · ' + Number(settings.intensity.toFixed(2)) + '% · ' +
      number(master.stats.lufs_integrated) + ' LUFS · ' + number(master.stats.true_peak_db) + ' dBTP';
    refreshRates();
    save.showModal();
  };
  $('format').addEventListener('change', () => {
    if ($('filename').value === suggestion) {
      suggestion = suggestedName(engine.profiles[settings.profile].name, $('format').value);
      $('filename').value = suggestion;
    }
    refreshRates();
  });
  $('outputRate').addEventListener('change', showFormat);
  $('filename').addEventListener('input', showFormat);
  $('cancel').onclick = () => save.close();
  save.addEventListener('close', () => {
    ++exportTicket;
    $('openStems').disabled = false;
    controller?.abort();
    controller = null;
    $('encode').disabled = $('format').disabled = $('filename').disabled = $('outputRate').disabled = false;
    if (downloadURL) {
      const pending = downloadURL;
      // A few browsers start reading the Blob after the dialog closes.
      downloadURL = null;
      setTimeout(() => URL.revokeObjectURL(pending), 30000);
    }
    forgetDownload();
  });
  $('download').addEventListener('submit', async e => {
    e.preventDefault();
    if ($('encode').disabled || !master || waiting || locked) return;
    if (downloadURL) { save.close(); return; }
    const ticket = ++exportTicket;
    const kind = $('format').value;
    const filename = boundedName($('filename').value.trim().replace(/\.(wav|wave|flac|aiff?|mp3|m4a|aac|alac)$/i, '')
      .replace(/[\u0000-\u001F/\\:*?"<>|]/g, '_').replace(/^[.\s]+|[.\s]+$/g, ''), 235);
    if (!filename) {
      $('exportError').textContent = 'Enter a file name.';
      $('exportError').hidden = false;
      return;
    }
    $('encode').disabled = $('format').disabled = $('filename').disabled = $('outputRate').disabled = true;
    $('encode').textContent = 'Encoding…';
    $('openStems').disabled = true;
    const audio = master;
    const {suffix, output, compressed} = exportOptions(kind, audio.sampleRate, audio.left.length);
    try {
      const notify = p => {
        if (ticket === exportTicket) $('encode').textContent = 'Encoding ' + Math.round(100 * p) + '%';
      };
      let blob;
      controller = new AbortController();
      const conversion = output !== audio.sampleRate ? {rate: output, frameLimit, settings: applied} : null;
      const options = {conversion, signal: controller.signal};
      if (compressed) blob = await engine.encodeCompressed(audio, kind, notify, options);
      else if (kind === 'flac') blob = await engine.encodeFlac(audio, notify, options);
      else blob = await engine.encodeWav(audio, Number(kind), notify, options);
      if (ticket !== exportTicket || !save.open) return;
      downloadURL = URL.createObjectURL(blob);
      // A reused anchor can retain the first opaque blob URL after href changes.
      // Give each export its own anchor and a stable link to the same bytes.
      const link = document.createElement('a');
      link.id = 'retry';
      $('retry').replaceWith(link);
      link.href = downloadURL;
      link.download = filename + '.' + suffix;
      $('fileInfo').textContent = '.' + suffix + ' · ' + rateLabel(output) + ' · Stereo · ' +
        (blob.size < 100000 ? Math.ceil(blob.size / 1000) + ' KB' : (blob.size / 1e6).toFixed(1) + ' MB');
      link.textContent = 'Download ' + link.download + ' again';
      link.hidden = false;
      $('cancel').hidden = true;
      // iOS can reset autocomplete=off fields while showing the file preview.
      // Preserve the actual entry through that reset. Done only closes the
      // success screen and must work even if the browser cleared the field.
      $('filename').defaultValue = $('filename').value;
      $('download').noValidate = true;
      $('encode').textContent = 'Done';
      link.click();
    } catch (error) {
      if (ticket !== exportTicket) return;
      if (lostRuntime(error)) {
        if (!await restoreSource()) { save.close(); return; }
        if (ticket !== exportTicket) return;
      }
      $('encode').textContent = 'Download';
      $('exportError').textContent = error.message || 'Couldn’t encode this file. Try WAV.';
      $('exportError').hidden = false;
    } finally {
      if (ticket === exportTicket) $('openStems').disabled = false;
      if (ticket === exportTicket)
        $('encode').disabled = $('format').disabled = $('filename').disabled = $('outputRate').disabled = false;
    }
  });
}

function showStudioLinks() {
  // Keep the opening and download notices identical. They are separate
  // from the audio download anchors, which are replaced after every export.
  const links = document.querySelector('#drop .studioLinks');
  for (const id of ['exportLinks','backupReady','stemLinks']) $(id).append(links.cloneNode(true));
  const current = location.hostname === 'effbandlab.lol';
  const original = location.hostname === 'effbandlab.nuttypitch64.chatgpt.site';
  $('originHelp').hidden = !(current || original);
  $('fromOriginal').hidden = !current;
  $('toCustom').hidden = !original;
}

async function start() {
  fringe();
  showStudioLinks();
  bindGuide();
  $('dismiss').onclick = () => { $('message').hidden = true; };
  try {
    engine = await createMasteringEngine();
    settings = engine.defaults;
    bindControls();
    bindTransport();
    bindExport();
    locked = false;
    sync();
    progress();
    if (['https:', 'http:'].includes(location.protocol) && 'serviceWorker' in navigator)
      navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  } catch (error) {
    progress();
    const hint = location.protocol === 'file:' ? ' Open the bundled EffBandLab.html in a modern browser.' : ' Reload the page to try again.';
    report(new Error('Couldn’t start the local engine. ' + error.message + hint));
  }
}

start();
