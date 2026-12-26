// Opening the picker is passive. Only enableInputs() and start() request a device.
const modules = new WeakMap();
export const recordingUnavailable = 'Recording needs microphone access on a secure HTTPS page. On iPhone or iPad, open the HTTPS address in Safari and allow the microphone. You can also add a recording from Files.';
const aborted = () => new DOMException('Recording canceled.', 'AbortError');
const busy = () => new DOMException('The recorder is closed or already in use.', 'InvalidStateError');
const selectionUnsupported = () => new DOMException(
  'This browser can’t verify the selected microphone. Choose System default or try another browser.', 'NotSupportedError');

function mediaDevices() {
  try { return globalThis.isSecureContext !== false && globalThis.navigator?.mediaDevices; }
  catch { return null; }
}

const physical = id => !!id && id !== 'default' && id !== 'communications';
function deviceInfo(track) {
  let settings;
  try { settings = track.getSettings?.(); } catch { /* Private or disconnected input. */ }
  return {deviceId: settings?.deviceId || '', groupId: settings?.groupId || '', deviceLabel: track.label || ''};
}

// Enumeration alone never opens a device. Browser routing aliases belong to
// the System default choice. An opaque ID is the only selectable hardware key.
async function enumerate(media, enabled = false) {
  if (!media?.enumerateDevices)
    return {inputs: [], supported: false, needsPermission: false};
  const devices = await media.enumerateDevices();
  const labels = new Map();
  let hidden = false, found = false, unnamedAlias = false;
  for (const {kind, deviceId, label} of devices) {
    if (kind !== 'audioinput') continue;
    found = true;
    if (!deviceId?.trim()) { hidden = true; continue; }
    if (!physical(deviceId)) { unnamedAlias ||= !label?.trim(); continue; }
    if (!labels.get(deviceId)) labels.set(deviceId, label?.trim() || '');
  }
  const inputs = Array.from(labels, ([deviceId, label]) => ({deviceId, label}));
  return {inputs, supported: true,
    needsPermission: hidden || (!found && !enabled) || (unnamedAlias && !inputs.length) ||
      inputs.some(input => !input.label)};
}

// Some mobile browsers only expose changes after returning from system
// settings. A focus refresh is harmless and never requests permission.
function watchDevices(media, listener) {
  media?.addEventListener?.('devicechange', listener);
  globalThis.window?.addEventListener('focus', listener);
  return () => {
    media?.removeEventListener?.('devicechange', listener);
    globalThis.window?.removeEventListener('focus', listener);
  };
}

// This function is serialized into a self-contained audio-thread module.
// Full packets transfer their underlying storage. Only the tail needs a copy.
export function microphoneWorklet() {
  class Capture extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.start = options.processorOptions.frame;
      this.limit = options.processorOptions.limit;
      this.count = 0;
      this.buffer = new Float32Array(4096);
      this.port.onmessage = ({data}) => {
        if (data.stop) this.end();
      };
    }
    flush() {
      if (!this.count) return;
      const samples = this.count === this.buffer.length ? this.buffer : this.buffer.slice(0, this.count);
      this.port.postMessage(samples, [samples.buffer]);
      this.count = 0;
      if (!this.done) this.buffer = new Float32Array(4096);
    }
    end() {
      if (this.done) return;
      this.done = true;
      this.flush();
      this.port.postMessage('end');
    }
    process(inputs, outputs) {
      // Keep the graph active without feeding any microphone audio back.
      for (const channel of outputs[0]) channel.fill(0);
      if (this.done) return false;
      const input = inputs[0]?.[0], frames = outputs[0][0].length;
      for (let i = Math.max(0, this.start - currentFrame); i < frames; ++i) {
        const sample = input?.[i];
        this.buffer[this.count++] = Number.isFinite(sample) ? sample : 0;
        if (--this.limit === 0) { this.end(); return false; }
        if (this.count === this.buffer.length) this.flush();
      }
      return true;
    }
  }
  registerProcessor('eff-microphone', Capture);
}

export async function prepareMicrophone(context) {
  if (!context.audioWorklet?.addModule) throw new Error(recordingUnavailable);
  if (!modules.has(context)) {
    const module = new Blob(['(' + microphoneWorklet.toString() + ')()'], {type: 'text/javascript'});
    const url = URL.createObjectURL(module);
    const ready = Promise.resolve().then(() => context.audioWorklet.addModule(url))
      .finally(() => URL.revokeObjectURL(url));
    modules.set(context, ready);
    try { await ready; }
    catch (error) { modules.delete(context); throw error; }
  }
  return modules.get(context);
}

function validRate(rate) {
  return Number.isFinite(rate) && rate >= 8000 && rate <= 384000;
}

// Bound the capture in its own clock, leaving space for the converted
// clip at its project position and for the other layers already in memory.
export function recordingLimit(contextRate, projectRate, frameLimit, otherFrames = 0, offset = 0) {
  if (!validRate(contextRate) || !validRate(projectRate) ||
      !Number.isSafeInteger(frameLimit) || frameLimit <= 0 || frameLimit > 345600000 ||
      !Number.isSafeInteger(otherFrames) || otherFrames < 0 || !Number.isFinite(offset) || offset < 0)
    throw new RangeError('Invalid recording rate, frame limit or position.');
  const remaining = frameLimit - Math.round(offset * projectRate);
  return Math.max(0, Math.min(frameLimit, 2 * frameLimit - otherFrames,
    Math.floor(remaining * (contextRate / projectRate))));
}

function stopStream(stream) {
  for (const track of stream?.getTracks?.() ?? stream?.getAudioTracks?.() ?? []) {
    try { track.stop(); } catch { /* A disconnected device may already be closed. */ }
  }
}

function disconnect(node) {
  try { node?.disconnect(); } catch { /* Already disconnected. */ }
}

function stopGuide(run) {
  if (!run.guide) return;
  try { run.guide.stop(); } catch { /* Never started or already finished. */ }
  disconnect(run.guide);
  disconnect(run.trim);
  run.guide = run.trim = null;
}

function prepareGuide(run, audio) {
  if (!audio) return;
  const {ctx} = run;
  const cached = typeof audio.getChannelData === 'function';
  const frames = cached ? audio.length : audio.left?.length;
  if (!frames || !validRate(audio.sampleRate)) throw new TypeError('Invalid backing audio.');
  if (run.offset >= frames / audio.sampleRate) return;
  const source = ctx.createBufferSource();
  run.guide = source;
  // Reuse an existing AudioBuffer from the preview cache when possible.
  if (cached) source.buffer = audio;
  else {
    const left = audio.left, right = audio.right ?? left;
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array) ||
        left.length !== right.length)
      throw new TypeError('Invalid backing audio.');
    // A short remaining capture window need not duplicate the entire guide.
    const end = Math.min(frames, Math.ceil((run.offset + run.limit / run.sampleRate) * audio.sampleRate));
    try {
      source.buffer = ctx.createBuffer(2, end, audio.sampleRate);
      source.buffer.copyToChannel(left.subarray(0, end), 0);
      source.buffer.copyToChannel(right.subarray(0, end), 1);
    } catch {
      throw new Error('Unable to play this backing track. Turn off “Play the mix” and try again.');
    }
  }
  run.trim = ctx.createGain();
  run.trim.gain.value = .65;
  source.connect(run.trim);
  run.trim.connect(ctx.destination);
}

// Set up the microphone and optional backing track as separate graph paths.
// The recorder can own a context or share one provided by a preview player.
export function createRecorder({unlock, frameLimit = 36000000, onStart, onLevel} = {}, onDispose) {
  recordingLimit(48000, 48000, frameLimit);
  for (const hook of [unlock, onStart, onLevel]) {
    if (hook !== undefined && typeof hook !== 'function') throw new TypeError('Invalid recording callback.');
  }
  let active, disposed = false;
  const subscriptions = new Set();
  function onInputsChanged(callback) {
    if (disposed) throw busy();
    if (typeof callback !== 'function') throw new TypeError('Provide a microphone change callback.');
    const remove = watchDevices(mediaDevices(), () => callback());
    subscriptions.add(remove);
    return () => { if (subscriptions.delete(remove)) remove(); };
  }
  async function listInputs() {
    if (disposed) throw busy();
    return enumerate(mediaDevices());
  }
  function supported() {
    try {
      return typeof mediaDevices()?.getUserMedia === 'function' &&
        !!(unlock || globalThis.AudioContext || globalThis.webkitAudioContext);
    } catch { return false; }
  }

  function release(run) {
    active = null;
    clearTimeout(run.timer);
    clearTimeout(run.deadline);
    run.unwatch?.();
    globalThis.window?.removeEventListener('pagehide', run.interrupt);
    globalThis.document?.removeEventListener('visibilitychange', run.visibility);
    if (run.contextChange) run.ctx.removeEventListener?.('statechange', run.contextChange);
    run.track?.removeEventListener?.('ended', run.interrupt);
    run.track?.removeEventListener?.('mute', run.interrupt);
    stopStream(run.stream);
    run.stream = null;
    stopGuide(run);
    disconnect(run.source);
    if (run.node?.port) {
      const port = run.node.port;
      port.onmessage = port.onmessageerror = run.node.onprocessorerror = null;
      if (!run.stopping) {
        try { port.postMessage({stop: true}); } catch { /* The port closed first. */ }
      }
      try { port.close(); } catch { /* Already closed. */ }
    } else if (run.node) run.node.onaudioprocess = null;
    disconnect(run.node);
    if (run.owned) {
      try { run.ctx.close()?.catch(() => {}); } catch { /* Already closed. */ }
    }
  }
  function fail(run, error) {
    if (run !== active) return;
    release(run);
    run.chunks.length = 0;
    run.reject(error);
  }
  function finish(run, reason) {
    if (run !== active) return;
    const outcome = reason || run.reason || 'limit';
    if (!run.frames && outcome === 'interrupted')
      return fail(run, new Error('The microphone was interrupted before any audio arrived.'));
    if (run.frames < run.minimum && outcome !== 'interrupted') return fail(run, new Error(run.minimum > 1 ?
      'Record for at least ' + run.minimumSeconds + ' seconds.' : 'No audio was recorded. Try a longer take.'));
    release(run);
    try {
      const {frames, peak, offset, sampleRate, startFrame, mode, deviceId, deviceLabel} = run;
      const pcm = run.chunks.length === 1 ? run.chunks[0] : new Float32Array(frames);
      if (run.chunks.length > 1) {
        let at = 0;
        for (const chunk of run.chunks) { pcm.set(chunk, at); at += chunk.length; }
      }
      run.resolve({left: pcm, right: pcm, sampleRate, channels: 1, peak, frames,
        offset, startFrame, mode, deviceId, deviceLabel, reason: outcome});
    } catch {
      run.reject(new Error('Not enough memory for this take. Record a shorter clip.'));
    } finally { run.chunks.length = 0; }
  }
  function append(run, data) {
    if (run !== active || run.discardTail) return;
    if (!run.stopping && changedRoute(run)) return routeLost(run);
    try {
      if (!(data instanceof Float32Array) || !data.length) throw new Error('Invalid microphone audio.');
      const count = Math.min(data.length, run.limit - run.frames);
      const samples = count === data.length ? data : data.slice(0, count);
      let peak = 0;
      for (let i = 0; i < count; ++i) {
        if (!Number.isFinite(samples[i])) samples[i] = 0;
        peak = Math.max(peak, Math.abs(samples[i]));
      }
      run.chunks.push(samples);
      run.frames += count;
      run.peak = Math.max(peak, run.peak);
      onLevel?.({frames: run.frames, sampleRate: run.sampleRate, peak});
      if (run.frames === run.limit) finish(run, 'limit');
    } catch (error) { run.frames ? finish(run, 'interrupted') : fail(run, error); }
  }
  function requestStop(run, reason) {
    if (run !== active || run.stopping) return;
    if (!run.recording) return fail(run, aborted());
    if (run.track.readyState !== 'ended' && changedRoute(run)) {
      run.discardTail = true;
      reason = 'interrupted';
    }
    run.stopping = true;
    run.reason = reason;
    if (!run.node.port) return finish(run);
    // Stop the device immediately, even if backgrounding suspends the audio
    // thread before it can flush its last partial packet.
    try { run.node.port.postMessage({stop: true}); }
    catch { finish(run, 'interrupted'); return; }
    stopStream(run.stream);
    run.stream = null;
    stopGuide(run);
    if (run === active) run.timer = setTimeout(() => finish(run, 'interrupted'), 400);
  }
  function changedRoute(run) {
    const next = deviceInfo(run.track);
    return (run.requested && next.deviceId !== run.requested) ||
      (run.deviceId && next.deviceId && run.deviceId !== next.deviceId) ||
      (run.groupId && next.groupId && run.groupId !== next.groupId) ||
      (!physical(run.deviceId) && run.deviceLabel && next.deviceLabel && run.deviceLabel !== next.deviceLabel);
  }
  function routeLost(run) {
    // A packet received after a confirmed route switch may already contain
    // samples from a different microphone. Retain only prior packets.
    run.discardTail = true;
    requestStop(run, 'interrupted');
  }
  async function checkInputs(run) {
    if (active !== run || run.stopping) return;
    if (changedRoute(run)) return routeLost(run);
    if (!physical(run.deviceId)) return;
    const check = ++run.check;
    let list;
    try { list = await enumerate(run.media, true); }
    catch { return; } // A transient enumeration failure doesn't prove loss.
    if (active !== run || run.stopping || run.check !== check) return;
    if (changedRoute(run)) return routeLost(run);
    if (list.supported && (list.inputs.length || !list.needsPermission) &&
        !list.inputs.some(item => item.deviceId === run.deviceId))
      requestStop(run, 'interrupted');
  }
  async function contextFor(run) {
    if (unlock) return unlock();
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    run.ctx = new Context();
    run.owned = true;
    await run.ctx.resume();
    return run.ctx;
  }
  async function permission(run) {
    const audio = {channelCount: 1, echoCancellation: false, autoGainControl: false, noiseSuppression: false};
    if (run.requested) {
      const constraints = run.media.getSupportedConstraints?.();
      if (constraints && !constraints.deviceId) throw selectionUnsupported();
      audio.deviceId = {exact: run.requested};
    }
    const stream = await run.media.getUserMedia({video: false, audio});
    if (run !== active) { stopStream(stream); return; }
    run.stream = stream;
    // A granted stream can arrive while WebKit is waiting for a suspended
    // context or an audio worklet that never starts. Release hardware even
    // if those promises never settle. Permission prompts have no time limit.
    if (!run.identifying) run.deadline = setTimeout(() => {
      if (active !== run || run.recording) return;
      if (run.preparing) modules.delete(run.ctx);
      fail(run, new DOMException('Audio setup timed out. Reopen the recorder and try again.', 'TimeoutError'));
    }, 10000);
    const tracks = stream.getAudioTracks();
    run.track = tracks[0];
    if (!run.track || run.track.readyState === 'ended')
      throw new DOMException('The microphone disconnected. Choose another input.', 'NotFoundError');
    Object.assign(run, deviceInfo(run.track));
    if (run.requested) {
      // Older WebKit may ignore unsupported constraints. Never route an
      // unverified stream to the graph, even when the displayed labels match.
      if (!run.deviceId || tracks.length !== 1) throw selectionUnsupported();
      if (run.deviceId !== run.requested) throw new DOMException(
        'The selected microphone is unavailable. Choose another input.', 'OverconstrainedError');
    }
    run.track.addEventListener('ended', run.interrupt, {once: true});
  }
  async function identify(run) {
    await permission(run);
    if (active !== run) return;
    // Some engines expose labels only while a track is live. If enumeration
    // stalls, release that temporary stream even without an explicit cancel.
    run.deadline = setTimeout(() => fail(run, new DOMException(
      'Microphone identification took too long. Try again.', 'TimeoutError')), 4000);
    const list = await enumerate(run.media, true);
    if (active !== run) return;
    release(run);
    run.resolve(list);
  }
  function processor(run, worklet) {
    const {ctx, startFrame, sampleRate, limit} = run;
    if (worklet) {
      try {
        const node = new AudioWorkletNode(ctx, 'eff-microphone', {
          processorOptions: {frame: startFrame, limit}, numberOfInputs: 1, numberOfOutputs: 1,
          outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit'
        });
        run.mode = 'worklet';
        node.port.onmessage = ({data}) => data === 'end' ? finish(run) : append(run, data);
        node.port.onmessageerror = node.onprocessorerror = () =>
          run.frames ? finish(run, 'interrupted') :
            fail(run, new Error('The audio processor stopped. Try recording again.'));
        return node;
      } catch (error) {
        if (!ctx.createScriptProcessor) throw error;
      }
    }
    if (!ctx.createScriptProcessor) throw new Error(recordingUnavailable);
    // Older Safari can capture PCM via ScriptProcessor. Its input belongs to
    // the previous block and is reused, so copy only the portion after the gate.
    const node = ctx.createScriptProcessor(2048, 1, 1);
    run.mode = 'script';
    let next;
    node.onaudioprocess = event => {
      try {
        event.outputBuffer.getChannelData(0).fill(0);
        if (run !== active) return;
        const input = event.inputBuffer.getChannelData(0);
        const end = event.playbackTime > 0 ? event.playbackTime : ctx.currentTime;
        const at = next ?? Math.round(end * sampleRate) - input.length;
        next = at + input.length;
        const first = Math.max(0, startFrame - at);
        if (first < input.length) append(run, input.slice(first, first + limit - run.frames));
      } catch (error) { run.frames ? finish(run, 'interrupted') : fail(run, error); }
    };
    return node;
  }
  async function arm(run, {guide, projectRate, otherFrames = 0, minimumSeconds = 0, leadIn = 0}) {
    const {offset} = run;
    if (!Number.isFinite(leadIn) || leadIn < 0 || leadIn > 96) throw new RangeError('Invalid count-in.');
    const noSpace = 'No space at this position. Start earlier or remove a layer.';
    const preflight = projectRate ?? 8000;
    if (!recordingLimit(preflight, preflight, frameLimit, otherFrames, offset)) throw new Error(noSpace);
    if (!Number.isFinite(minimumSeconds) || minimumSeconds < 0) throw new RangeError('Invalid minimum duration.');
    // Begin both operations inside the original button gesture on iOS.
    const [ctx] = await Promise.all([contextFor(run), permission(run)]);
    if (active !== run) return;
    run.ctx = ctx;
    if (ctx.state !== 'running') await ctx.resume();
    if (active !== run) return;
    const rate = run.sampleRate = ctx.sampleRate;
    run.limit = recordingLimit(rate, projectRate ?? rate, frameLimit, otherFrames, offset);
    run.minimumSeconds = minimumSeconds;
    run.minimum = Math.max(1, Math.ceil(rate * minimumSeconds));
    if (run.limit < run.minimum) throw new Error(noSpace);
    const worklet = !!globalThis.AudioWorkletNode && !!ctx.audioWorklet?.addModule;
    let ready = false;
    if (worklet) {
      run.preparing = true;
      try { await prepareMicrophone(ctx); ready = true; }
      catch { if (!ctx.createScriptProcessor) throw new Error(recordingUnavailable); }
      finally { run.preparing = false; }
    }
    if (active !== run) return;
    if (ctx.state !== 'running') throw new Error('Audio is paused. Return to the app and try recording again.');
    if (changedRoute(run)) throw new DOMException('The microphone changed. Choose an input again.', 'NotFoundError');
    prepareGuide(run, guide);
    run.source = ctx.createMediaStreamSource(run.stream);
    // Schedule after permission, graph preparation and any large buffer copy.
    run.startFrame = Math.ceil((ctx.currentTime + .12 + leadIn) * rate);
    run.node = processor(run, ready);
    run.source.connect(run.node);
    run.node.connect(ctx.destination);
    run.guide?.start(run.startFrame / rate, offset);
    run.recording = true;
    run.track.addEventListener('mute', run.interrupt, {once: true});
    run.unwatch = watchDevices(run.media, () => checkInputs(run));
    run.contextChange = () => { if (ctx.state !== 'running') run.interrupt(); };
    ctx.addEventListener?.('statechange', run.contextChange);
    clearTimeout(run.deadline);
    run.deadline = setTimeout(() => requestStop(run, 'limit'), 1500 + 1000 * (leadIn + run.limit / rate));
    onStart?.({sampleRate: rate, limit: run.limit, startFrame: run.startFrame, mode: run.mode, context:ctx,
      deviceId: run.deviceId, deviceLabel: run.deviceLabel});
  }
  function begin(settings) {
    const run = active = {...settings, media: mediaDevices(), frames: 0, peak: 0, chunks: [], check: 0};
    run.result = new Promise((resolve, reject) => { run.resolve = resolve; run.reject = reject; });
    run.interrupt = () => requestStop(run, 'interrupted');
    run.visibility = () => { if (document.hidden) run.interrupt(); };
    globalThis.window?.addEventListener('pagehide', run.interrupt);
    globalThis.document?.addEventListener('visibilitychange', run.visibility);
    return run;
  }
  function enableInputs() {
    if (disposed || active) return Promise.reject(busy());
    const media = mediaDevices();
    if (!media?.getUserMedia || !media.enumerateDevices)
      return Promise.reject(new DOMException('This browser cannot list microphone inputs.', 'NotSupportedError'));
    const run = begin({identifying: true});
    identify(run).catch(error => fail(run, error));
    return run.result;
  }
  function start(options = {}) {
    if (disposed || active) return Promise.reject(busy());
    if (!supported()) return Promise.reject(new Error(recordingUnavailable));
    if (!options || typeof options !== 'object' || Array.isArray(options))
      return Promise.reject(new TypeError('Invalid recording options.'));
    const {offset = 0, deviceId = ''} = options;
    if (typeof deviceId !== 'string') return Promise.reject(new TypeError('Invalid microphone identifier.'));
    const run = begin({offset, requested: deviceId});
    arm(run, options).catch(error => fail(run, error));
    return run.result;
  }
  function cancel() { if (active) fail(active, aborted()); }
  return {
    start, listInputs, enableInputs, onInputsChanged,
    stop() {
      const run = active;
      if (run) requestStop(run, 'stopped');
      return run?.result;
    },
    cancel,
    get supported() { return !disposed && supported(); },
    get state() {
      return disposed ? 'disposed' : !active ? 'idle' : active.identifying ? 'identifying' :
        active.stopping ? 'stopping' : active.recording ? 'recording' : 'requesting';
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      for (const remove of subscriptions) remove();
      subscriptions.clear();
      onDispose?.();
    }
  };
}
