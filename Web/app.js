import { createMasteringEngine } from './engine/index.js';
import { Preview, testSignal, layeredDemo, readTrack, rateOptions } from './audio.js';
import { bindMixer, bindTools } from './mixer.js';
import { bindRack } from './rack.js';
import { bindRecorder } from './recorder.js';
import { element, rateLabel, stamp, number, createProfiles, fringe, drawCurve, drawWave, paintPreview } from './visuals.js';
import { bindPresets, presetControls } from './presets.js';

const $ = element;
const setPressed = (id, state) => $(id).setAttribute('aria-pressed', String(state));
const preview = new Preview(() => paintPreview(preview));
const frameLimit = (navigator.deviceMemory || (navigator.maxTouchPoints > 1 ? 4 : 8)) <= 4
  ? 14400000 : 36000000;
const bands = ['low_db', 'mid_db', 'high_db'];
const faders = ['intensity', ...bands, 'input_gain_db', 'ceiling_db', 'amount'];
let engine, source, master, settings, applied, reference, presets, mixer, rack, showTool, mixing, recording;
let waiting = false, locked = true, original = false, amount = 70;
let generation = 0, timer = null, downloadURL = null;
let lastWave = null;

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
}

function showFader(key) {
  const slider = $(key);
  const output = slider.parentElement.querySelector('output');
  const percent = key === 'intensity' || key === 'amount';
  const auto = key === 'input_gain_db' && settings.auto_gain;
  const value = auto ? master?.autoGainDb ?? source?.autoGainDb ?? settings.input_gain_db :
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

function sync() {
  const loaded = !!source, ready = !!master && !waiting;
  presets.sync(locked);
  mixer.sync(locked);
  rack(settings.fx,locked);
  recording(locked || waiting || mixer.pending);
  const dirty = presets.active || !!settings.fx?.length || !!reference || amount !== 70 ||
    Object.keys(engine.defaults).some(key => settings[key] !== engine.defaults[key]);
  $('reset').disabled = locked || !dirty;
  for (const id of ['choose', 'demo', 'vocal', 'open', 'trackChoice']) $(id).disabled = locked || mixer.pending;
  $('add').disabled = !loaded || locked || mixer.pending;
  $('remove').disabled = locked;
  $('add').textContent = reference ? 'Replace' : 'Add reference';
  $('remove').hidden = $('amountControl').hidden = !reference;
  $('refName').textContent = reference ? reference.title : 'Reference';
  $('export').disabled = !ready || locked;
  $('open').hidden = $('player').hidden = $('readings').hidden = !loaded;
  if (!loaded) $('compactPlay').hidden = true;
  $('drop').hidden = loaded;
  $('monitor').classList.toggle('empty', !loaded);
  $('monitor').setAttribute('aria-busy', String(locked || waiting));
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
  playAction(() => preview.select(selected, $('level').checked));
  if (lastWave !== selected) {
    lastWave = selected;
    drawWave(selected);
  }
  const stats = original ? source.stats : ready ? master.stats : null;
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

async function makeMix(revision, ref) {
  const base = settings;
  const matching = ref && amount > 0;
  const start = matching ? .55 : 0;
  const onProgress = (label, offset, weight) => p => {
    if (revision === generation) progress(label, offset + weight * p);
  };
  let parameters = base;
  if (matching) {
    const notify = onProgress('Matching reference…', 0, start);
    notify(0);
    const match = await engine.match(ref, amount / 100, base, notify);
    if (revision !== generation) return false;
    parameters = { ...base, ...match };
  }
  const notify = onProgress('Rendering master…', start, 1 - start);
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
  const result = await engine.mixLayers(project.items, project.rate, frameLimit, notify, controller.signal);
  if (revision !== generation) throw new DOMException('Newer layer edit', 'AbortError');
  return {...result, title:project.name, codec:project.items.length === 1 ? '1 layer' : project.items.length+' layers'};
}

function schedule(immediate = false) {
  const revision = invalidate();
  waiting = !!source;
  sync();
  if (!source) return;
  progress(mixer.pending ? 'Mixing layers…' : 'Rendering master…');
  timer = setTimeout(async () => {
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
  }, immediate ? 0 : 135);
}

function edit(key, value) {
  if (locked || (key === 'amount' ? amount : settings[key]) === value) return;
  if (key === 'amount') amount = value;
  else settings = {...settings, [key]: value};
  schedule();
}

async function openTrack(input, asReference = false, append = false) {
  if (locked || mixer.pending || document.querySelector('dialog[open]') || (asReference && !source)) return;
  const files = Array.isArray(input) ? input : [input];
  if (!files.length) return;
  if (asReference && files.length > 1) return report(new Error('Choose just one reference track.'));
  if (files.length + (append ? mixer.count : 0) > 8) return report(new Error('A mix can hold up to eight layers.'));
  if (!asReference && !append && mixer.count > 1 && !mixer.project.demo) {
    const dialog = $('replaceMix');
    dialog.returnValue = '';
    dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close',resolve,{once:true}));
    if (dialog.returnValue !== 'replace') return;
  }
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
    const notify = p => progress(reading, p);
    let next, tracks = [], project;
    if (input?.recording) {
      tracks.push(input.recording);
      if (!append) next = input.recording;
    } else if (input === 'vocal') {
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
      if (input?.offset && append) project.items.at(-1).offset = input.offset;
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
        source = {...next,...measured};
        mixer.commit(project);
        reference = master = lastWave = applied = null;
        original = false;
        preview.load(source);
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
  mixer = bindMixer({schedule,report,currentTime:() => preview.time,presets,frameLimit});
  rack = bindRack({apply:fx => edit('fx',fx),presets});
  showTool = bindTools(draw);
  recording = bindRecorder({engine,preview,mixer,frameLimit,
    keep:(recording,offset) => openTrack({recording,offset},false,true)});
  // Saving, renaming and deleting can change Reset without a DSP revision.
  $('presetDialog').addEventListener('close', sync);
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
  $('level').addEventListener('change', sync);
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
    else if (['ArrowLeft', 'ArrowRight'].includes(e.code) &&
             (!e.target.closest?.('input') || e.target === $('seek'))) {
      e.preventDefault();
      seek(preview.time + (e.shiftKey ? .25 : 5) * (e.code === 'ArrowLeft' ? -1 : 1));
    }
  });
  window.addEventListener('pagehide', () => preview.pause());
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
  $('export').onclick = () => {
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
      if (ticket === exportTicket)
        $('encode').disabled = $('format').disabled = $('filename').disabled = $('outputRate').disabled = false;
    }
  });
}

async function start() {
  fringe();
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
