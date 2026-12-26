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

export function bindRecorder({engine, preview, mixer, frameLimit, keep, commitLive}) {
  const dialog = $('capture'), start = $('recordStart'), stop = $('recordStop');
  const time = $('recordTime'), level = $('micLevel').firstElementChild;
  const status = $('micStatus'), add = $('keepTake'), listen = $('hearTake');
  const triggers = ['recordHome', 'recordPlayer', 'recordLayer'].map($).filter(Boolean);
  const choose = $('recordPosition'), backing = $('listenAlong');
  let take, audition, numberOfTakes = 0, listenTicket = 0, request = 0, saving = false;
  function render(mode, message = '') {
    const capturing = mode === 'recording', idle = mode === 'ready', done = mode === 'done';
    $('captureTitle').textContent = capturing ? 'Recording' : done ? 'Review take' :
      mixer.count ? 'Record a layer' : 'Record audio';
    if (idle) inputs.show();
    else inputs.hide();
    $('capturePrivacy').hidden = !idle;
    $('recordOptions').hidden = !idle || !mixer.count;
    $('takeDisplay').hidden = !capturing && !done;
    $('micLevel').hidden = !capturing;
    $('cancelTake').textContent = done ? 'Discard' : 'Cancel';
    start.hidden = !idle;
    stop.hidden = !capturing;
    listen.hidden = add.hidden = !done;
    status.textContent = message;
    status.classList.toggle('warning', mode === 'unavailable' || (idle && !!message));
  }
  const options = {
    unlock: () => preview.unlock(), frameLimit,
    onStart({sampleRate, limit, mode, deviceLabel}) {
      $('activeMic').textContent = inputs.id && inputs.label.startsWith(deviceLabel) ?
        inputs.label : deviceLabel || inputs.label;
      time.textContent = '0:00.0';
      level.style.width = '0';
      level.classList.remove('hot');
      const hint = mode === 'script' ? ' · Basic mode' : '';
      render('recording', 'Up to ' + stamp(limit / sampleRate) + ' at this position' + hint + '. Keep the app open.');
      stop.focus();
    },
    onLevel({sampleRate, frames, peak}) {
      time.textContent = stamp(frames / sampleRate, true);
      level.style.width = Math.min(100, Math.max(0, 100 + 40 * Math.log10(peak))) + '%';
      level.classList.toggle('hot', peak >= .99);
    }
  };
  const recorder = engine ? engine.createRecorder(options) : createRecorder(options);
  const inputs = microphonePicker(recorder, dialog, start);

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
  function cancel() {
    ++request;
    inputs.hide();
    stopAudition();
    recorder.cancel();
    take = null;
  }
  async function begin() {
    if (recorder.state !== 'idle' || take || !dialog.open || start.hidden || start.disabled) return;
    const ticket = ++request;
    const offset = mixer.count && choose.value === 'now' ? preview.time : 0;
    const audio = mixer.count && backing.checked && offset < preview.duration ? preview.selected : null;
    const buffer = audio && preview.cache?.get(audio);
    render('waiting', 'Waiting for microphone access…');
    try {
      const clip = await recorder.start({
        deviceId: inputs.id, offset, projectRate: mixer.project?.rate, otherFrames: mixer.frames,
        minimumSeconds: .1, guide: buffer?.getChannelData ? buffer : audio
      });
      if (ticket !== request || !dialog.open) return;
      const {left, right, sampleRate, channels, frames} = clip;
      take = {left, right, sampleRate, channels, frames, offset, codec: 'Microphone',
        title: 'Vocal take ' + (numberOfTakes + 1)};
      time.textContent = stamp(clip.frames / clip.sampleRate, true);
      const peak = clip.peak >= .99 ? 'Near clipping. Try a little more distance from the mic.' :
        clip.peak < .0001 ? 'Almost silent. Check your microphone.' :
          'Peak ' + number(20 * Math.log10(clip.peak)) + ' dBFS';
      const note = clip.reason === 'interrupted' ? 'Take interrupted. ' : '';
      render('done', note + peak + ' · Starts at ' + stamp(offset, true));
      add.focus();
    } catch (error) {
      if (ticket === request && dialog.open) render('ready', explain(error, !!inputs.id));
    }
  }
  async function open() {
    if (saving || document.querySelector('dialog[open]')) return;
    const pending = commitLive?.();
    if (pending && !await pending) return;
    preview.pause();
    choose.options[1].textContent = 'Playhead · ' + stamp(preview.time, true);
    choose.value = preview.time > .05 && mixer.count ? 'now' : '0';
    backing.checked = true;
    dialog.showModal();
    if (take) render('done', 'Couldn’t mix this take. Try again or discard it.');
    else if (recorder.supported) render('ready');
    else render('unavailable', recordingUnavailable);
    (take ? add : start.hidden || start.disabled ? $('cancelTake') : start).focus();
  }
  for (const trigger of triggers) trigger.onclick = () => { if (!trigger.disabled) open(); };
  start.onclick = begin;
  stop.onclick = () => {
    stop.hidden = true;
    status.textContent = 'Finishing take…';
    recorder.stop();
  };
  listen.onclick = async () => {
    if (audition) { stopAudition(); return; }
    const ticket = ++listenTicket;
    try {
      const ctx = await preview.unlock();
      if (ticket !== listenTicket || !take || !dialog.open) return;
      const voice = audition = ctx.createBufferSource();
      voice.buffer = ctx.createBuffer(1, take.left.length, take.sampleRate);
      voice.buffer.copyToChannel(take.left, 0);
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
  add.onclick = async () => {
    if (!take || !dialog.open || saving) return;
    const clip = take;
    saving = true;
    take = null;
    stopAudition();
    dialog.close();
    try {
      if (await keep(clip, clip.offset)) { ++numberOfTakes; return; }
    } catch { /* Retain this take for another attempt. */ }
    finally { saving = false; }
    take = clip;
    open();
  };
  $('cancelTake').onclick = () => { cancel(); dialog.close(); };
  dialog.addEventListener('cancel', cancel);
  dialog.addEventListener('close', () => { if (!dialog.open && !saving) cancel(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopAudition(); });
  window.addEventListener('pagehide', stopAudition);
  return busy => {
    for (const trigger of triggers) {
      trigger.hidden = false;
      trigger.disabled = busy || mixer.count >= 8;
    }
  };
}
