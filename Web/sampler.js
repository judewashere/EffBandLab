import { createSampleEditor, createSampler, samplerDefaults, pitchSample, bounceSampler } from './engine/sampler.js';
import { sampleWave } from './sample-wave.js';
import { createSamplerMonitor } from './live.js';
import { element, rateLabel } from './visuals.js';

const $ = element;
const names = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const noteName = note => names[note%12] + (Math.floor(note/12)-1);
const keyCodes = ['KeyA','KeyW','KeyS','KeyE','KeyD','KeyF','KeyT','KeyG','KeyY','KeyH','KeyU','KeyJ',
  'KeyK','KeyO','KeyL','KeyP','Semicolon','Quote','BracketRight','Backslash','Digit7','Digit8','Digit9','Digit0'];
const pianoKeys = ['A','W','S','E','D','F','T','G','Y','H','U','J','K','O','L','P',';',"'",
  ']','\\','7','8','9','0'];
const settings = [
  ['sampleRoot','root'],['sampleTune','tune'],['sampleLevel','gainDb'],['sampleFade','crossfade'],
  ['sampleAttack','attack',1000],['sampleDecay','decay',1000],['sampleSustain','sustain',100],['sampleRelease','release',1000]
];
const operations = {normalize:[-1,-60,0,'dB'],gain:[3,-60,60,'dB'],crossfade:[5,.1,500,'ms']};
const precise = (frames,rate) => (frames/rate).toFixed(6)+' s';
const duration = t => t < .1 ? Number((t*1000).toFixed(3))+' ms' : t.toFixed(3)+' s';
const selectionHelp = 'Drag to select audio. Out is the first excluded frame.';
const keysHelp = 'Play chords by touch or with the A, W, S, E, D keys. Record keys captures notes only.';

export function bindSampler({preview, mixer, frameLimit, openTrack, commitLive, showLayers, report}) {
  const dialog = $('sampler'), confirm = $('sampleConfirm'), chooser = $('sampleSource');
  const held = new Map(), keys = [], instrumentSettings = new WeakMap();
  const editing = [...$('sampleEditor').querySelectorAll('input,button,select')];
  const wave = sampleWave({change:changedSelection,blocked});
  let clip, editor, instrument, options, output, playing, listen, take, loading, record, controller;
  let monitorJob, rack;
  let version = 0, octave = 4, dirty = 0, instrumentTab = false, tick = 0, needsSample = true;

  function message(text, error = false) {
    $('sampleStatus').textContent = text;
    $('sampleStatus').classList.toggle('warning',error);
  }
  function problem(error) {
    if (error?.name !== 'AbortError') message(error?.message || 'Could not edit this sample.',true);
  }
  function blocked() { return !editor || !!record || !!controller || !!loading; }
  function room() { return mixer.count < 8; }
  function setTab(play) {
    instrumentTab = play;
    $('editTab').setAttribute('aria-pressed',String(!play));
    $('instrumentTab').setAttribute('aria-pressed',String(play));
    $('sampleHistory').hidden = $('sampleEditor').hidden = play;
    $('sampleLoopControl').hidden = $('sampleInstrument').hidden = !play;
    if (!record && !controller) message(play ? keysHelp : selectionHelp);
  }

  function refresh() {
    if (!editor) return;
    const {frames, start, end, audio, canUndo, canRedo, canPaste} = editor;
    const locked = blocked(), full = start === 0 && end === frames;
    $('sampleIn').value = start;
    $('sampleIn').max = end-1;
    $('sampleOut').min = start+1;
    $('sampleOut').max = frames;
    $('sampleOut').value = end;
    $('sampleStartTime').textContent = precise(start,audio.sampleRate);
    $('sampleEndTime').textContent = precise(end,audio.sampleRate);
    $('sampleDuration').textContent = duration((end-start)/audio.sampleRate);
    $('sampleFrames').textContent = (end-start).toLocaleString()+' frames';
    $('sampleFormat').textContent = rateLabel(audio.sampleRate) + (audio.channels === 1 ? ' · Mono' : ' · Stereo');
    for (const node of editing) {
      const {edit,edge,shift} = node.dataset;
      let off = locked;
      if (['cut','crop','delete'].includes(edit) || node.id === 'sampleAll') off ||= full;
      if (edit === 'paste' || edit === 'insert') off ||= !canPaste;
      if (edge) off ||= edge === 'in' ? shift === '-1' ? !start : start+1 >= end :
        shift === '-1' ? end-1 <= start : end === frames;
      node.disabled = off;
    }
    $('sampleSource').disabled = locked || mixer.count < 2;
    $('sampleUndo').disabled = locked || !canUndo;
    $('sampleRedo').disabled = locked || !canRedo;
    $('sampleReplace').disabled = locked || !dirty || !!take;
    $('sampleAdd').disabled = $('addPitched').disabled = locked || !room() || !!take;
    $('sampleRecord').disabled = locked || !room() || !!take;
    $('sampleListen').disabled = locked;
    $('sampleStop').hidden = !record;
    $('sampleRecord').hidden = !!record;
    $('sampleLoop').disabled = locked;
    for (const [id] of settings) $(id).disabled = locked;
    $('sampleFade').disabled = locked || !options.loop;
    $('samplePitch').disabled = locked;
    $('sampleMonitor').disabled = locked || !!take;
    $('cancelSampleRender').hidden = !controller;
    $('performanceBar').hidden = !take;
    $('addKeys').disabled = locked || !take || !room();
    $('hearKeys').disabled = $('discardKeys').disabled = locked || !take;
    if (take) $('performanceInfo').textContent = take.count+(take.count===1?' note · ':' notes · ')+duration(take.left.length/take.sampleRate);
    $('samplePanic').disabled = !instrument && !playing;
    for (const key of keys) key.disabled = !!controller;
  }

  function drawEnvelope() {
    const {attack:a,decay:d,sustain:s,release:r} = options;
    const span = (a+d+r) || 1, x = 5+112*a/span, y = x+5+112*d/span, z = 175-112*r/span;
    const level = 56-52*s;
    $('sampleShape').setAttribute('d','M2 56 L'+x+' 4 L'+y+' '+level+' H'+z+' L178 56');
  }
  function refreshKeys() {
    const base = (octave+1)*12;
    $('sampleOctave').textContent = 'C'+octave;
    $('octaveDown').disabled = octave <= -1;
    $('octaveUp').disabled = octave >= 7;
    for (let i = 0; i < keys.length; ++i) {
      const key = keys[i], note = base+i;
      key.dataset.note = note;
      key.classList.toggle('rootKey', note === options.root);
      key.setAttribute('aria-label','Play '+noteName(note));
      key.title = noteName(note) + ' · ' + pianoKeys[i];
      key.firstChild.textContent = note%12 === 0 || note === options.root ? noteName(note) : '';
    }
  }
  function adjust() {
    if (!editor || blocked()) return;
    const next = {...options,loop:$('sampleLoop').checked};
    for (const [id,key,scale = 1] of settings) {
      const node = $(id);
      if (!node.value || !node.validity.valid) {
        node.value = options[key]*scale;
        message('Choose a value in range for '+node.parentElement.textContent.trim().split('\n')[0]+'.',true);
        return;
      }
      next[key] = Number(node.value)/scale;
    }
    try {
      instrument?.setOptions(next);
      if (next.root !== options.root) $('samplePitch').value = next.root;
      options = next;
      instrumentSettings.set(clip.track,next);
      refreshKeys();
      drawEnvelope();
      refresh();
    } catch (error) { problem(error); }
  }
  function animate() {
    tick = 0;
    if (!editor) return;
    const voices = instrument?.voiceCount || 0;
    $('sampleVoices').textContent = voices+' / 24';
    if (listen) {
      const at = editor.start + Math.round((preview.context.currentTime-listen.start)*editor.audio.sampleRate);
      if (at >= editor.end) stopListen();
      else wave.playhead(at);
    }
    if (record) {
      const seconds = instrument.recordDuration;
      message('Recording keys · '+seconds.toFixed(1)+' s · '+instrument.recordedNotes+' notes');
      if (seconds >= frameLimit/mixer.project.rate - options.release - .25) stopRecording();
    }
    if (voices || listen || record) tick = requestAnimationFrame(animate);
  }
  function monitor() {
    if (!tick) tick = requestAnimationFrame(animate);
    $('samplePanic').disabled = false;
  }
  function stopListen() {
    if (listen) instrument?.noteOff('listen');
    listen = null;
    wave.playhead(NaN);
    const button = $('sampleListen');
    button.querySelector('use').setAttribute('href','#i-play');
    button.querySelector('span').textContent = 'Listen';
  }
  function stopPerformance() {
    if (!playing) return;
    playing.onended = null;
    playing.stop();
    playing.disconnect();
    playing = null;
    $('hearKeys').textContent = 'Listen';
  }
  function release(id) {
    const key = held.get(id);
    if (!key) return;
    held.delete(id);
    instrument?.noteOff(id);
    if (![...held.values()].includes(key)) key.setAttribute('aria-pressed','false');
  }
  function silence() {
    ++version;
    for (const id of held.keys()) release(id);
    stopListen();
    stopPerformance();
    instrument?.panic();
  }
  function changedSelection() {
    silence();
    needsSample = true;
    refresh();
  }

  function disconnectFX() {
    monitorJob = null;
    rack?.close();
    rack = null;
    output?.disconnect();
    if (output && output.context === preview.context) output.connect(preview.bus);
  }
  function monitorFailed(error) {
    disconnectFX();
    $('sampleMonitor').value = 'dry';
    problem(error);
  }
  async function connectFX(context) {
    const mode = $('sampleMonitor').value;
    if (mode === 'dry' || rack) return true;
    if (!monitorJob) {
      // Several fingers can land in the same event loop. Initialize just one
      // effects path and reject stale work after dismissal or source changes.
      const job = createSamplerMonitor(context,preview.model,mode === 'track' ? clip : null,
        preview.bus,monitorFailed).then(result => {
        if (job !== monitorJob) { result.close(); return false; }
        rack = result;
        output.disconnect();
        output.connect(rack.input);
        return true;
      }, error => {
        if (job === monitorJob) monitorFailed(error);
        return false;
      });
      monitorJob = job;
    }
    return monitorJob;
  }
  // Monitoring is downstream from every voice. Neither the clip editor nor
  // a captured keyboard performance ever receives the monitor's wet output.
  async function ready(audition = false) {
    const ticket = version;
    const context = preview.context?.state === 'running' ? preview.context : await preview.unlock();
    if (!editor || ticket !== version || !dialog.open) return false;
    if (!instrument || output.context !== context) {
      instrument?.dispose();
      disconnectFX();
      output?.disconnect();
      output = context.createGain();
      output.connect(preview.bus);
      instrument = createSampler(context,output,{polyphony:24,auditionOutput:preview.bus});
      needsSample = true;
    }
    if (needsSample) {
      instrument.setSample(editor.selection(false),options);
      needsSample = false;
    }
    if (!audition && !await connectFX(context)) return false;
    return editor && ticket === version && dialog.open;
  }
  async function press(id, key) {
    if (!editor || !key || controller || held.get(id) === key || loading) return;
    if (held.has(id)) release(id);
    held.set(id,key);
    key.setAttribute('aria-pressed','true');
    try {
      if (!await ready() || held.get(id) !== key) {
        if (held.get(id) === key) release(id);
        return;
      }
      instrument.noteOn(id,Number(key.dataset.note),Number($('sampleVelocity').value)/127);
      monitor();
    } catch (error) { release(id); problem(error); }
  }
  async function audition() {
    if (blocked()) return;
    const stop = !!listen;
    silence();
    if (stop) return;
    try {
      if (!await ready(true)) return;
      instrument.noteOn('listen',options.root,1,{audition:true});
      listen = {start:preview.context.currentTime};
      $('sampleListen').querySelector('use').setAttribute('href','#i-pause');
      $('sampleListen').querySelector('span').textContent = 'Stop';
      monitor();
    } catch (error) { problem(error); }
  }

  function pickEdge(edge, frame) {
    if (blocked()) return;
    try {
      const start = edge === 'in';
      editor.select(start ? frame : editor.start,start ? editor.end : frame);
      changedSelection();
      wave.refresh(frame);
    } catch (error) { problem(error); refresh(); }
  }
  function transform(action) {
    if (blocked()) return;
    try {
      silence();
      const before = editor.frames;
      if (action === 'undo' || action === 'redo') {
        if (!editor[action]()) return;
        dirty += action === 'undo' ? -1 : 1;
      } else if (action === 'all') editor.select(0,editor.frames);
      else if (action === 'snap') editor.snap();
      else {
        const value = operations[action] ? $('sampleValue').valueAsNumber : undefined;
        const changed = editor.edit(action,value);
        if (action === 'copy') message('Copied the selected frames.');
        else if (changed) {
          ++dirty;
          message(editor.canUndo ? 'Replace layer keeps the full edit. Add slice uses only the selection.' :
            'Large edit. Close the sampler to return to the source.');
        } else message('The selection is unchanged.');
      }
      needsSample = true;
      refresh();
      if (before !== editor.frames || action === 'all') wave.set(editor);
      else wave.refresh(editor.start);
    } catch (error) { problem(error); }
  }
  function updateProcess() {
    const config = operations[$('sampleAction').value];
    $('sampleValueBox').hidden = !config;
    if (!config) return;
    const [value,min,max,unit] = config;
    Object.assign($('sampleValue'),{value,min,max});
    $('sampleUnit').textContent = unit;
  }
  function save(audio, kind) {
    if (!editor || !clip || !audio?.left.length) return;
    const replace = kind === 'edit';
    const title = replace ? clip.name : clip.name.slice(0,62)+' · '+kind;
    const track = {left:audio.left,right:audio.right,channels:audio.channels,sampleRate:audio.sampleRate,title};
    mixer.select(clip.id);
    mixer.useSample(track,replace,clip.offset,kind !== 'slice' && $('sampleMonitor').value === 'track');
    dialog.close();
    showLayers();
  }
  async function render(action) {
    if (!editor || controller) return;
    const job = controller = new AbortController();
    silence();
    refresh();
    try {
      await action({
        sampleRate:mixer.project.rate,maxFrames:frameLimit,signal:job.signal,
        onProgress:p => { if (controller === job) message('Preparing layer · '+Math.floor(p*100)+'%'); }
      });
    } catch (error) {
      if (controller === job && error.name === 'AbortError') message('Canceled. Your selection is unchanged.');
      else problem(error);
    } finally {
      if (controller === job) controller = null;
      refresh();
    }
  }
  async function startRecording() {
    if (blocked() || take || !room()) return;
    silence();
    try {
      loading = true;
      refresh();
      if (!await ready()) return;
      record = {audio:editor.selection(false),options:{...options}};
      instrument.startRecording();
      monitor();
    } catch (error) { record = null; problem(error); }
    finally { loading = false; refresh(); }
  }
  async function stopRecording() {
    if (!record) return;
    const capture = record;
    record = null;
    try {
      const recorded = instrument.stopRecording();
      silence();
      if (!recorded.notes.length) { message('Play a key while recording to create a take.'); return; }
      await render(async target => {
        const result = await bounceSampler(capture.audio,recorded.notes,capture.options,
          {...target,duration:recorded.duration});
        if (target.signal.aborted) return;
        take = {...result,count:recorded.notes.length};
        message('Listen to your take or add it as a new layer.');
      });
    } catch (error) { problem(error); }
    finally { refresh(); }
  }
  async function hearPerformance() {
    if (!take || controller) return;
    if (playing) return stopPerformance();
    silence();
    const ticket = version;
    try {
      const context = await preview.unlock();
      if (ticket !== version || !take || !dialog.open) return;
      let buffer;
      try { buffer = context.createBuffer(take.channels,take.left.length,take.sampleRate); }
      catch { buffer = context.createBuffer(take.channels,take.left.length,context.sampleRate); }
      buffer.copyToChannel(take.left,0);
      if (take.channels === 2) buffer.copyToChannel(take.right,1);
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.playbackRate.value = take.sampleRate/buffer.sampleRate;
      if (!await connectFX(context) || ticket !== version || !dialog.open) return;
      node.connect(output);
      node.onended = () => {
        node.disconnect();
        if (node === playing) { playing = null; $('hearKeys').textContent = 'Listen'; }
      };
      node.start();
      playing = node;
      $('hearKeys').textContent = 'Stop';
      monitor();
    } catch (error) { problem(error); }
  }

  function clear() {
    controller?.abort();
    controller = null;
    if (tick) cancelAnimationFrame(tick);
    tick = 0;
    silence();
    wave.set(null);
    instrument?.dispose();
    disconnectFX();
    output?.disconnect();
    editor = instrument = clip = output = record = take = loading = null;
    dirty = 0;
  }
  function load(target) {
    const track = target.track;
    const from = Math.round(target.trimStart*track.sampleRate);
    const to = track.left.length - Math.round(target.trimEnd*track.sampleRate);
    const left = track.left.subarray(from,to);
    const audio = {left,right:track.right?.subarray(from,to) || left,
      sampleRate:track.sampleRate,channels:track.channels};
    const next = createSampleEditor(audio,{maxFrames:frameLimit});
    clear();
    editor = next;
    clip = target;
    chooser.value = String(target.id);
    options = instrumentSettings.get(track) || {...samplerDefaults,gainDb:-9};
    octave = Math.min(7,Math.floor(options.root/12)-1);
    for (const [id,key,scale = 1] of settings) $(id).value = options[key]*scale;
    $('samplePitch').value = options.root;
    $('sampleLoop').checked = options.loop;
    $('sampleMonitor').value = 'dry';
    $('monitorDescription').textContent = 'Listen always plays the dry selection.';
    $('sampleVoices').textContent = '0 / 24';
    needsSample = true;
    wave.set(editor);
    drawEnvelope();
    refreshKeys();
    refresh();
    setTab(false);
    if (!room()) message('All eight layers are in use. You can still edit or replace this layer.');
  }
  async function open() {
    if (document.querySelector('dialog[open]')) return;
    if (!mixer.selected) { $('samplerFile').click(); return; }
    if (!await commitLive()) return;
    preview.pause();
    chooser.replaceChildren(...mixer.project.items.map((item,i) => {
      const option = document.createElement('option');
      option.textContent = (i+1)+' · '+item.name;
      option.value = item.id;
      return option;
    }));
    try {
      load(mixer.selected);
      dialog.showModal();
      dialog.scrollTop = 0;
      wave.refresh();
    } catch (error) { clear(); report(error); }
  }
  function discard(next) {
    if (confirm.open) return;
    if (!dirty && !take && !record && !controller) return next();
    // Stop the take at the close request. Time spent deciding whether
    // to keep it should never add silence to the performance.
    if (record) stopRecording();
    else silence();
    confirm.showModal();
    confirm.returnValue = '';
    confirm.addEventListener('close',() => {
      if (confirm.returnValue === 'discard') next();
    },{once:true});
  }
  function close() { discard(() => dialog.close()); }
  chooser.onchange = () => {
    const next = mixer.project.items.find(x => x.id === Number(chooser.value));
    chooser.value = clip.id;
    if (!next || next === clip) return;
    discard(() => { try { load(next); } catch (e) { problem(e); } });
  };
  $('sampleKeep').onclick = () => confirm.close('keep');
  $('sampleDiscard').onclick = () => confirm.close('discard');
  $('showSampler').onclick = $('editSample').onclick = open;
  $('samplerFile').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file && await openTrack(file)) await open();
  };
  $('sampleClose').onclick = close;
  dialog.addEventListener('cancel',e => { e.preventDefault(); close(); });
  dialog.addEventListener('close',() => { if (!dialog.open) clear(); });
  $('editTab').onclick = () => setTab(false);
  $('instrumentTab').onclick = () => setTab(true);
  $('sampleListen').onclick = audition;
  $('sampleUndo').onclick = () => transform('undo');
  $('sampleRedo').onclick = () => transform('redo');
  $('sampleAll').onclick = () => transform('all');
  $('sampleSnap').onclick = () => transform('snap');
  for (const [id,edge] of [['sampleIn','in'],['sampleOut','out']]) {
    $(id).onchange = () => pickEdge(edge,$(id).valueAsNumber);
    $(id).onkeydown = e => { if (e.key === 'Enter') $(id).blur(); };
  }
  for (const node of editing) {
    const {edge,edit,shift} = node.dataset;
    if (edge) node.onclick = () => pickEdge(edge,(edge === 'in' ? editor.start : editor.end)+Number(shift));
    if (edit) node.onclick = () => transform(edit);
  }
  $('sampleAction').onchange = updateProcess;
  $('sampleProcess').onclick = () => transform($('sampleAction').value);
  for (const [id] of settings) $(id).onchange = adjust;
  $('sampleLoop').onchange = adjust;
  $('sampleMonitor').onchange = () => {
    silence();
    disconnectFX();
    const track = $('sampleMonitor').value === 'track';
    const tip = track ? 'New key and pitch layers copy these inserts, volume and pan.' :
      'Listen always plays the dry selection.';
    $('monitorDescription').textContent = tip;
    message(tip);
  };
  $('sampleVelocity').oninput = e => { $('sampleTouchVelocity').value = e.target.value; };
  $('sampleTouchVelocity').oninput = e => { $('sampleVelocity').value = e.target.value; };
  $('samplePanic').onclick = () => { silence(); disconnectFX(); };
  $('sampleRecord').onclick = startRecording;
  $('sampleStop').onclick = stopRecording;
  $('hearKeys').onclick = hearPerformance;
  $('discardKeys').onclick = () => { stopPerformance(); take = null; refresh(); message(keysHelp); };
  $('cancelSampleRender').onclick = () => controller?.abort();
  $('addPitched').onclick = () => render(async target => {
    const note = Number($('samplePitch').value);
    const audio = await pitchSample(editor.selection(false),note,options,target);
    if (!target.signal.aborted) save(audio,noteName(note));
  });
  for (const [id,kind] of [['sampleAdd','slice'],['sampleReplace','edit'],['addKeys','keys']])
    $(id).onclick = () => {
      try { save(kind === 'keys' ? take : kind === 'edit' ? editor.audio : editor.selection(),kind); }
      catch (error) { problem(error); }
    };

  for (let note = 0; note < 128; ++note) {
    for (const id of ['sampleRoot','samplePitch']) {
      const option = document.createElement('option');
      option.value = note;
      option.textContent = noteName(note);
      $(id).append(option);
    }
  }
  function changeOctave(shift) {
    silence();
    octave = Math.max(-1,Math.min(7,octave+shift));
    refreshKeys();
  }
  $('octaveDown').onclick = () => changeOctave(-1);
  $('octaveUp').onclick = () => changeOctave(1);
  let white = 0;
  const keyboard = $('sampleKeys');
  for (let i = 0; i < keyCodes.length; ++i) {
    const key = document.createElement('button'), black = names[i%12].includes('♯');
    key.type = 'button';
    key.className = black ? 'sharpKey' : 'whiteKey';
    key.style.setProperty('--x',white);
    key.setAttribute('aria-pressed','false');
    key.append(document.createElement('span'),document.createElement('kbd'));
    key.lastChild.textContent = pianoKeys[i];
    if (!black) ++white;
    key.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      key.setPointerCapture?.(e.pointerId);
      press('ptr'+e.pointerId,key);
    };
    key.onpointermove = e => {
      const id = 'ptr'+e.pointerId;
      if (!held.has(id)) return;
      const over = document.elementFromPoint?.(e.clientX,e.clientY)?.closest('#sampleKeys button');
      if (over) press(id,over);
    };
    key.onpointerup = key.onpointercancel = key.onlostpointercapture = e => release('ptr'+e.pointerId);
    key.oncontextmenu = e => e.preventDefault();
    // Keyboard and screen-reader activation also play a finite note.
    key.onclick = e => {
      if (e.detail) return;
      const id = 'tap'+i;
      press(id,key);
      setTimeout(() => release(id),280);
    };
    keys.push(key);
    keyboard.append(key);
  }
  document.addEventListener('keydown',event => {
    if (!dialog.open || confirm.open || !editor || event.altKey ||
        event.target.closest?.('select,textarea,input:not([type=range])')) return;
    if (event.ctrlKey || event.metaKey) {
      const action = {KeyZ:event.shiftKey ? 'redo' : 'undo',KeyY:'redo',KeyA:'all',KeyX:'cut',
        KeyC:'copy',KeyV:event.shiftKey ? 'insert' : 'paste'}[event.code];
      if (action) { event.preventDefault(); if (!event.repeat) transform(action); }
      return;
    }
    const i = keyCodes.indexOf(event.code);
    if (i !== -1) {
      event.preventDefault();
      if (!event.repeat) press(event.code,keys[i]);
    } else if (event.code === 'Space' && !event.target.closest?.('button')) {
      event.preventDefault();
      if (!event.repeat) audition();
    } else if (event.code === 'Delete' || event.code === 'Backspace') {
      event.preventDefault();
      if (!event.repeat && editor.end-editor.start < editor.frames) transform('delete');
    } else if (event.code === 'KeyZ' || event.code === 'KeyX') {
      event.preventDefault();
      if (!event.repeat) changeOctave(event.code === 'KeyZ' ? -1 : 1);
    }
  });
  document.addEventListener('keyup',event => release(event.code));
  const interrupt = () => {
    if (!dialog.open) return;
    if (record) stopRecording();
    else silence();
  };
  window.addEventListener('blur',interrupt);
  window.addEventListener('pagehide',interrupt);
  document.addEventListener('visibilitychange',() => { if (document.hidden) interrupt(); });
  return busy => { $('showSampler').disabled = busy; };
}
