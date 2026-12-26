import { element, stamp, number } from './visuals.js';
import { createRecorder, recordingUnavailable } from './engine/recording.js';

const $ = element;

function explain(error, selected = false) {
  if (['NotAllowedError', 'SecurityError'].includes(error.name))
    return 'Microphone access is off. Allow it in browser settings. On iPhone or iPad, open the HTTPS address in Safari and allow the microphone.';
  if (selected && ['OverconstrainedError','NotFoundError'].includes(error.name))
    return 'The selected microphone is unavailable. Reconnect it or choose another input.';
  if (selected && error.name === 'NotSupportedError')
    return 'This browser can’t confirm the selected input. Choose System default and set the microphone on your device.';
  if (error.name === 'NotFoundError') return 'No microphone found. Connect one or add a file.';
  if (error.name === 'NotReadableError') return 'The microphone is busy. Close other recording apps and try again.';
  if (error.name === 'AbortError') return 'Recording canceled. Start again when you’re ready.';
  return error.message || 'Couldn’t start recording. Try adding an audio file.';
}

// Remember a selection only in this tab. Device IDs never enter a layer,
// preset, download, network request or browser storage.
function microphonePicker(recorder, dialog, start) {
  const field = $('micSource'), action = $('findMics'), hint = $('micHint');
  const permissionNote = 'Find microphones briefly turns on the mic to show device names. No audio is saved.';
  const deviceNames = new Map();
  let previous;
  let id = '', label = '', generation = 0, listening, identifying = false;
  let permission = false, missing = false, visible = false;
  function option(value, text) {
    const row = document.createElement('option');
    row.value = value;
    row.textContent = text;
    return row;
  }
  function note(text, warning = false) {
    hint.textContent = text;
    hint.classList.toggle('warning', warning);
  }
  function sync() {
    start.disabled = identifying || missing;
    field.disabled = identifying || field.options.length === 1;
    action.disabled = identifying;
    action.textContent = identifying ? 'Checking…' : permission ? 'Find microphones' : 'Refresh';
  }
  function apply({inputs, needsPermission, supported}, requested) {
    permission = supported && needsPermission;
    const rows = [option('', 'System default')];
    // Two identical USB models often have the same label. Keep their numbers
    // stable while the browser keeps their IDs, even after reordering.
    for (const input of inputs) {
      const name = input.label || 'Microphone';
      if (!deviceNames.has(name)) deviceNames.set(name,new Set());
      deviceNames.get(name).add(input.deviceId);
    }
    for (const input of inputs) {
      const name = input.label || 'Microphone';
      const ids = [...deviceNames.get(name)];
      const suffix = ids.length > 1 || !input.label ? ' ' + (ids.indexOf(input.deviceId) + 1) : '';
      rows.push(option(input.deviceId, name + suffix));
    }
    const added = previous && rows.slice(1).find(row=>!previous.has(row.value));
    previous = new Set(inputs.map(input => input.deviceId));
    const current = rows.find(row => row.value === id);
    missing = !current;
    if (missing) {
      const absent = option(id, 'Unavailable · ' + label);
      absent.disabled = true;
      rows.push(absent);
    } else label = current.textContent;
    field.replaceChildren(...rows);
    field.value = id;
    action.hidden = !supported;
    if (missing) note('Reconnect your microphone or choose another input.' + (permission ? ' ' + permissionNote : ''), true);
    else if (!supported) note('Choose the input in your device’s audio settings.');
    else if (permission) note(requested
      ? 'Your browser is hiding some input names. Use System default or check microphone access.'
      : permissionNote);
    else if (!inputs.length) note('Your browser only offers System default. Connect a microphone and refresh.');
    else if (requested) note(inputs.length + (inputs.length === 1 ? ' microphone available.' : ' microphones available.'));
    else if (added) note(added.textContent + ' connected.');
    else note('');
  }
  async function refresh(manual = false) {
    if (!visible || identifying || !dialog.open || recorder.state !== 'idle') return;
    const ticket = ++generation;
    identifying = manual && permission;
    if (identifying) {
      note('Allow microphone access to see available inputs…');
      sync();
    }
    try {
      const result = await (identifying ? recorder.enableInputs() : recorder.listInputs());
      if (visible && ticket === generation && dialog.open) apply(result, manual);
    } catch (error) {
      if (ticket !== generation || !visible) return;
      note(identifying ? explain(error) : 'Couldn’t refresh inputs. Choose System default or try again.', true);
      action.hidden = false;
    } finally {
      if (ticket === generation) {
        identifying = false;
        sync();
      }
    }
  }
  action.onclick = () => refresh(true);
  field.onchange = () => {
    id = field.value;
    label = field.selectedOptions[0]?.textContent || '';
    missing = false;
    note(permission ? permissionNote : '');
    $('micStatus').textContent = '';
    sync();
  };
  function resume() { if (!document.hidden && visible) refresh(); }
  return {
    get id() { return id; },
    get label() { return id ? label : 'System default'; },
    show() {
      if (visible) return;
      visible = true;
      $('inputOptions').hidden = false;
      sync();
      listening = recorder.onInputsChanged(() => refresh());
      document.addEventListener('visibilitychange', resume);
      refresh();
    },
    hide() {
      ++generation;
      visible = identifying = false;
      previous = undefined;
      $('inputOptions').hidden = true;
      document.removeEventListener('visibilitychange', resume);
      listening?.();
      listening = null;
    }
  };
}

export function bindRecorder({engine,preview,mixer,frameLimit,keep,commitLive,tempo,comp}) {
  const dialog = $('capture'), start = $('recordStart'), stop = $('recordStop');
  const time = $('recordTime'), level = $('micLevel').firstElementChild;
  const status = $('micStatus'), add = $('keepTake'), listen = $('hearTake');
  const triggers = ['recordHome','recordPlayer','recordLayer'].map($).filter(Boolean);
  const choose = $('recordPosition'), backing = $('listenAlong'), cancel = $('cancelTake');
  const keepAll = $('keepAll'), selector = $('takeChoice'), another = $('anotherTake');
  const confirm = $('takeConfirm');
  let audition, listenTicket = 0, nextNumber = 1, request = 0, saving = false;
  let selected = 0, offset = 0, state, stopCue, committingComp = false;
  const tray = [];
  const current = () => tray[selected]?.take;
  const frames = () => tray.reduce((sum,item)=>sum + item.take.left.length,0);
  const slots = () => 8 - mixer.count;
  const unload = e => { e.preventDefault(); e.returnValue = true; };

  function render(mode, message = '') {
    state = mode;
    const capturing = mode === 'recording', idle = mode === 'ready', done = mode === 'done';
    const pending = !!tray.length;
    $('captureTitle').textContent = capturing ? 'Recording' : mode === 'count' ? 'Count-in' :
      done ? tray.length > 1 ? 'Review takes' : 'Review take' :
      pending ? 'Record another take' : mixer.count ? 'Record a layer' : 'Record audio';
    if (idle) inputs.show();
    else inputs.hide();
    $('capturePrivacy').hidden = !idle;
    $('recordOptions').hidden = !idle || !mixer.count;
    choose.disabled = pending;
    $('captureTempo').hidden = !idle;
    $('countDisplay').hidden = mode !== 'count';
    $('takeDisplay').hidden = !capturing && !done;
    $('micLevel').hidden = !capturing;
    $('takeTray').hidden = !done;
    $('returnTakes').hidden = !(idle && pending);
    cancel.textContent = done || (idle && pending) ? tray.length > 1 ? 'Discard all' : 'Discard' : 'Cancel';
    cancel.disabled = saving;
    start.hidden = !idle;
    stop.hidden = !capturing;
    listen.hidden = add.hidden = !done;
    status.textContent = message;
    status.classList.toggle('warning', mode === 'unavailable' || (idle && !!message));
  }

  function updateChoice() {
    const multiple = tray.length > 1, allFit = tray.length <= slots();
    const remaining = 2 * frameLimit - mixer.frames - frames();
    keepAll.disabled = !allFit;
    if (!allFit) keepAll.checked = false;
    $('keepAllLabel').hidden = !multiple || !allFit;
    $('compTakes').hidden = !multiple || !comp;
    another.disabled = tray.length >= 8 || remaining < .1 * (current()?.sampleRate || 48000);
    const advice = !allFit ? 'Only ' + slots() + ' layer slots left. Keep one take or a comp.' :
      multiple ? 'Choose a take to hear it or use it as the starting point for a comp.' :
      'Record another pass at the same start time, then choose or combine takes.';
    $('takeAdvice').textContent = (another.disabled ? 'Take limit reached. ' : '') + advice;
    add.textContent = multiple ? keepAll.checked ? 'Keep all' : 'Keep selected' : 'Add layer';
  }
  function review(message) {
    stopAudition();
    const entry = tray[selected];
    if (!entry) return render('ready',message);
    selector.replaceChildren(...tray.map(({take},i) => {
      const row = document.createElement('option');
      row.value = i;
      row.textContent = take.title + ' · ' + stamp(take.frames / take.sampleRate,true);
      return row;
    }));
    selector.value = selected;
    selector.parentElement.hidden = tray.length < 2;
    $('activeMic').textContent = entry.route;
    time.textContent = stamp(entry.take.frames / entry.take.sampleRate,true);
    updateChoice();
    render('done',message || entry.note);
  }
  selector.onchange = () => { selected = Number(selector.value); review(); };
  keepAll.onchange = updateChoice;
  another.onclick = () => {
    if (state !== 'done' || saving || another.disabled) return;
    stopAudition();
    render('ready');
    start.focus();
  };
  $('returnTakes').onclick = () => {
    if (state === 'ready' && tray.length) { recorder.cancel(); review(); }
  };

  function clearCue() { stopCue?.(); stopCue = null; }
  const options = {
    unlock: () => preview.unlock(), frameLimit,
    onStart(info) {
      const {sampleRate, limit, mode, deviceLabel} = info;
      $('activeMic').textContent = inputs.id && inputs.label.startsWith(deviceLabel) ?
        inputs.label : deviceLabel || inputs.label;
      time.textContent = '0:00.0';
      level.style.width = '0';
      level.classList.remove('hot');
      const hint = mode === 'script' ? ' · Basic mode' : '';
      const recording = () => {
        render('recording', 'Up to ' + stamp(limit / sampleRate) + ' at this position' + hint + '. Keep the app open.');
        stop.focus();
      };
      if (!tempo) return recording();
      stopCue = tempo.monitorCapture({...info,offset},({beat,remaining}) => {
        if (state !== 'count') render('count','Recording starts after the count-in.');
        $('countBeat').textContent = beat || 'Ready';
        $('countRemaining').textContent = remaining + (remaining === 1 ? ' beat left' : ' beats left');
      },recording,error => {
        if (state === 'count') recorder.cancel();
        else status.textContent = 'Click stopped. ' + error.message;
      });
    },
    onLevel({sampleRate, frames, peak}) {
      time.textContent = stamp(frames / sampleRate, true);
      level.style.width = Math.min(100, Math.max(0, 100 + 40 * Math.log10(peak))) + '%';
      level.classList.toggle('hot', peak >= .99);
    }
  };
  const recorder = engine ? engine.createRecorder(options) : createRecorder(options);
  const inputs = microphonePicker(recorder,dialog,start);

  function stopAudition() {
    ++listenTicket;
    const voice = audition;
    audition = null;
    if (voice) {
      voice.onended = null;
      try { voice.stop(); } catch { /* Already finished. */ }
      voice.disconnect();
    }
    listen.textContent = 'Listen';
  }
  function abortRun() {
    ++request;
    inputs.hide();
    stopAudition();
    clearCue();
    recorder.cancel();
  }
  function reset() {
    abortRun();
    window.removeEventListener('beforeunload',unload);
    selected = offset = tray.length = 0;
    committingComp = false;
    keepAll.checked = true;
  }
  async function begin() {
    if (recorder.state !== 'idle' || state !== 'ready' || !dialog.open || start.disabled || saving) return;
    const ticket = ++request;
    if (!tray.length) offset = mixer.count && choose.value === 'now' ? preview.time : 0;
    const audio = mixer.count && backing.checked && offset < preview.duration ? preview.selected : null;
    const buffer = audio && preview.cache?.get(audio);
    render('waiting','Waiting for microphone access…');
    try {
      const clip = await recorder.start({
        deviceId:inputs.id, offset, projectRate:mixer.project?.rate || tray[0]?.take.sampleRate,
        otherFrames:mixer.frames + frames(), minimumSeconds:.1, leadIn:tempo?.leadIn || 0,
        guide:buffer?.getChannelData ? buffer : audio
      });
      if (ticket !== request || !dialog.open) return;
      clearCue();
      const {left,right,sampleRate,channels,frames:n} = clip;
      const take = {left,right,sampleRate,channels,frames:n,offset,codec:'Microphone',
        title:'Vocal take ' + nextNumber++};
      const peak = clip.peak >= .99 ? 'Near clipping. Move a little farther from the mic.' :
        clip.peak < .0001 ? 'Almost silent. Check your microphone.' :
          'Peak ' + number(20 * Math.log10(clip.peak)) + ' dBFS';
      const note = (clip.reason === 'interrupted' ? 'Take interrupted. ' : '') + peak +
        ' · Starts at ' + stamp(offset,true);
      if (!tray.length) window.addEventListener('beforeunload',unload);
      selected = tray.length;
      // Device names stay in the review tray. Never copy them into projects.
      tray.push({take,note,route:$('activeMic').textContent});
      review();
      add.focus();
    } catch (error) {
      if (ticket !== request || !dialog.open) return;
      clearCue();
      render('ready',explain(error,!!inputs.id));
    }
  }

  async function open() {
    if (saving || document.querySelector('dialog[open]')) return;
    const pending = commitLive?.();
    if (pending && !await pending) return;
    preview.pause();
    choose.options[1].textContent = 'Playhead · ' + stamp(preview.time,true);
    choose.value = preview.time > .05 && mixer.count ? 'now' : '0';
    backing.checked = true;
    dialog.showModal();
    if (tray.length) review();
    else if (recorder.supported) render('ready');
    else render('unavailable',recordingUnavailable);
    (tray.length ? add : start.hidden || start.disabled ? cancel : start).focus();
  }
  for (const trigger of triggers) trigger.onclick = () => { if (!trigger.disabled) open(); };
  start.onclick = begin;
  stop.onclick = () => {
    stop.hidden = true;
    status.textContent = 'Finishing take…';
    clearCue();
    recorder.stop();
  };
  listen.onclick = async () => {
    if (audition) { stopAudition(); return; }
    const ticket = ++listenTicket;
    try {
      const ctx = await preview.unlock(), take = current();
      if (ticket !== listenTicket || !take || !dialog.open) return;
      const voice = audition = ctx.createBufferSource();
      voice.buffer = ctx.createBuffer(1,take.left.length,take.sampleRate);
      voice.buffer.copyToChannel(take.left,0);
      voice.connect(ctx.destination);
      voice.onended = () => { if (audition === voice) stopAudition(); };
      voice.start();
      listen.textContent = 'Stop';
    } catch {
      if (ticket !== listenTicket) return;
      stopAudition();
      status.textContent = 'Unable to preview here. You can still use the take.';
    }
  };

  function confirmLoss(title,note,button) {
    $('takeConfirmTitle').textContent = title;
    $('takeConfirmNote').textContent = note;
    $('takeContinue').textContent = button;
    confirm.returnValue = '';
    confirm.showModal();
    return new Promise(resolve => confirm.addEventListener('close',
      () => resolve(confirm.returnValue === 'yes'),{once:true}));
  }
  $('takeBack').onclick = () => confirm.close('no');
  $('takeContinue').onclick = () => confirm.close('yes');
  add.onclick = async () => {
    if (state !== 'done' || !current() || !dialog.open || saving) return;
    stopAudition();
    const all = tray.length > 1 && keepAll.checked;
    if (!all && tray.length > 1 && !await confirmLoss('Keep this take only?',
        'The other takes will be discarded once this layer is added.','Keep selected')) return;
    saving = true;
    render('saving','Adding to your mix…');
    let message = 'Couldn’t mix this take. Try again or discard it.';
    try {
      const takes = all ? tray.map(x=>x.take) : [current()];
      if (await keep(current(),offset,takes,all ? selected : 0)) {
        reset();
        dialog.close();
        return;
      }
    } catch (error) { message = error.message || message; }
    finally { saving = false; }
    review(message);
  };
  $('compTakes').onclick = async () => {
    if (saving || !comp || state !== 'done' || tray.length < 2) return;
    stopAudition();
    const keepOriginals = keepAll.checked && tray.length + 1 <= slots();
    if (!keepOriginals && !await confirmLoss('Keep only the finished comp?',
        (tray.length + 1 > slots() ? 'There aren’t enough free layers to keep all takes with the comp. ' : '') +
        'Adding a comp will discard the individual takes. Cancel in Timeline to return to them.','Open timeline')) return;
    saving = true;
    committingComp = keepOriginals;
    try {
      const takes = [current(), ...tray.filter((_,i)=>i !== selected).map(x=>x.take)];
      if (await comp(takes)) {
        reset();
        dialog.close();
      }
    } catch (error) { status.textContent = error.message; }
    finally { saving = committingComp = false; }
  };
  async function leave() {
    if (saving || confirm.open) return;
    if (['count','recording','waiting'].includes(state)) {
      // Cancel just this pass. Earlier takes remain available.
      abortRun();
      if (tray.length) { review(); return; }
    } else if (tray.length) {
      stopAudition();
      if (!await confirmLoss('Discard ' + (tray.length > 1 ? 'all takes?' : 'this take?'),
          'These recordings have not been added to your project or a backup.','Discard')) return;
    }
    reset();
    dialog.close();
  }
  cancel.onclick = leave;
  dialog.addEventListener('cancel',event => { event.preventDefault(); leave(); });
  dialog.addEventListener('close',() => { if (!dialog.open && !saving) abortRun(); });
  document.addEventListener('visibilitychange',() => { if (document.hidden) stopAudition(); });
  window.addEventListener('pagehide',stopAudition);
  function sync(busy) {
    for (const trigger of triggers) {
      trigger.hidden = false;
      trigger.disabled = busy || mixer.count >= 8;
    }
  }
  sync.alternates = () => committingComp ? tray.map(x=>x.take) : [];
  return sync;
}
