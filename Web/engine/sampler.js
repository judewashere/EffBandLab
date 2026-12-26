import { channels, checkRate } from './runtime.js';

// Selections are half-open PCM frame intervals. No time or screen coordinate
// is rounded here. A snapshot owns planar data, with one plane for mono.
const maxAudioFrames = 36000000;
const maxNotes = 8192;
const safety = .002;

function range(value, lo, hi, label, whole = false) {
  if (!Number.isFinite(value) || value < lo || value > hi || (whole && !Number.isSafeInteger(value)))
    throw new RangeError(label + ' must be ' + (whole ? 'a whole number ' : '') + 'between ' + lo + ' and ' + hi + '.');
  return value;
}
function frameLimit(n) {
  return range(n, 1, maxAudioFrames, 'The frame limit', true);
}
function pcm(format, left, right) {
  return Object.freeze({left, right: format.channels === 1 ? left : right,
    channels: format.channels, sampleRate: format.sampleRate});
}
function planes(audio, fn) {
  return pcm(audio, fn(audio.left), audio.channels === 2 ? fn(audio.right) : null);
}
function source(track, maximum = maxAudioFrames) {
  const {left, right, sampleRate} = channels(track);
  const count = track.channels ?? track.numberOfChannels ?? (left === right ? 1 : 2);
  if (count !== 1 && count !== 2 || count === 2 && !track.right && !track.getChannelData)
    throw new TypeError('Choose a mono or stereo sample.');
  if (left.length > maximum) throw new RangeError('The sample exceeds the frame limit.');
  return pcm({channels: count, sampleRate}, left, right);
}
function clean(data) {
  for (let i = 0; i < data.length; ++i)
    if (!Number.isFinite(data[i])) data[i] = 0;
  return data;
}
function section(audio, from, to, copy = true) {
  return planes(audio, data => copy ? data.slice(from, to) : data.subarray(from, to));
}
function replace(audio, at, count, insert) {
  if (count === audio.left.length) return insert;
  const join = (data, clip) => {
    const out = new Float32Array(data.length - count + clip.length);
    out.set(data.subarray(0, at));
    out.set(clip, at);
    out.set(data.subarray(at + count), at + clip.length);
    return out;
  };
  return pcm(audio, join(audio.left, insert.left),
    audio.channels === 2 ? join(audio.right, insert.right) : null);
}

// Blend opposing edges with complementary half-cosine weights. The two
// boundary samples meet exactly. Neither loop period nor tuning changes.
function blend(data, frames) {
  const n = Math.min(frames, Math.floor(data.length / 2));
  for (let i = 0; i < n; i++) {
    const last = data.length - 1 - i;
    const a = data[i], b = data[last], weight = .25 * (1 + Math.cos(Math.PI * i / n));
    data[i] = (1 - weight) * a + weight * b;
    data[last] = (1 - weight) * b + weight * a;
  }
}

function process(clip, action, value) {
  const {left, right, channels, sampleRate} = clip;
  const n = left.length;
  let factor, frames;
  switch (action) {
    case 'normalize': {
      const target = range(value ?? -1, -60, 0, 'The normalization target in dB');
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
      if (!peak) return false;
      factor = 10 ** (target / 20) / peak;
      break;
    }
    case 'gain':
      factor = 10 ** (range(value, -60, 60, 'Gain in dB') / 20);
      if (factor === 1) return false;
      break;
    case 'crossfade':
      if (!(range(value ?? 5, 0, 500, 'The crossfade in milliseconds') > 0) || n < 2)
        throw new RangeError('Choose at least two frames and a positive crossfade.');
      frames = Math.max(1, Math.round((value ?? 5) * sampleRate / 1000));
      break;
    case 'reverse': case 'silence': case 'fadeIn': case 'fadeOut': case 'dc': break;
    default: throw new TypeError('Unknown sample edit.');
  }
  for (const data of channels === 1 ? [left] : [left, right]) {
    if (action === 'reverse') data.reverse();
    else if (action === 'silence') data.fill(0);
    else if (action === 'crossfade') blend(data, frames);
    else if (action === 'fadeIn' || action === 'fadeOut') {
      const fadeIn = action === 'fadeIn';
      for (let i = 0; i < n; ++i) data[i] *= (fadeIn ? i : n - 1 - i) / Math.max(1, n - 1);
    } else {
      let offset = 0;
      if (action === 'dc') {
        for (let i = 0; i < n; ++i) offset += data[i];
        offset /= n;
        factor = 1;
      }
      for (let i = 0; i < n; ++i) {
        data[i] = (data[i] - offset) * factor;
        if (!Number.isFinite(data[i])) throw new RangeError('Reduce the sample gain.');
      }
    }
  }
  return true;
}

function nearest(audio, frame) {
  const {left, right, sampleRate} = audio, length = left.length;
  range(frame, 0, length, 'The snap frame', true);
  if (frame === 0 || frame === length) return frame;
  const crossing = (data, i) => data[i - 1] < 0 && data[i] >= 0 || data[i - 1] > 0 && data[i] <= 0;
  // Check equidistant candidates together. Prefer the quieter stereo edge.
  for (let d = 0; d <= Math.round(.005 * sampleRate); ++d) {
    let best = frame, level = Infinity;
    for (const i of [frame - d, frame + d]) {
      if (i < 0 || i >= length) continue;
      const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      if (peak < level && (peak === 0 || crossing(left, i) || crossing(right, i))) {
        best = i;
        level = peak;
      }
    }
    if (level !== Infinity) return best;
  }
  return frame;
}

export function createSampleEditor(track, {
  maxFrames = maxAudioFrames, historyBytes = 64 * 1024 * 1024, historySteps = 64
} = {}) {
  frameLimit(maxFrames);
  range(historyBytes, 0, Number.MAX_SAFE_INTEGER, 'The history budget', true);
  range(historySteps, 0, 1024, 'The history step limit', true);
  let audio = planes(source(track, maxFrames), data => clean(new Float32Array(data)));
  let start = 0, end = audio.left.length, revision = 0, clipboard;
  const previous = [], next = [];
  const bytes = audio.channels * Float32Array.BYTES_PER_ELEMENT;
  let used = 0;

  function select(from, to, snap = false) {
    range(from, 0, audio.left.length - 1, 'The in frame', true);
    range(to, from + 1, audio.left.length, 'The out frame', true);
    let lo = snap ? nearest(audio, from) : from;
    let hi = snap ? nearest(audio, to) : to;
    if (lo >= hi) { lo = from; hi = to; }
    if (lo === start && hi === end) return false;
    start = lo;
    end = hi;
    return true;
  }

  // Store only the part an operation removed. Inverting a splice exchanges
  // that region with the newly removed samples. Charge the larger side once
  // so undo and redo can never exceed the same total PCM budget.
  function apply(at, count, insert, lo, hi, cut = false) {
    const length = audio.left.length - count + insert.left.length;
    if (length < 1) throw new RangeError('Leave at least one frame in the sample.');
    if (length > maxFrames) throw new RangeError('Pasting would exceed the frame limit.');
    const cost = Math.max(count, insert.left.length) * bytes;
    const retain = historySteps > 0 && cost <= historyBytes;
    const before = retain || cut ? count === audio.left.length ? audio : section(audio, at, at + count) : null;
    const result = replace(audio, at, count, insert);
    for (const entry of next) used -= entry.cost;
    next.length = 0;
    while (previous.length && (!retain || previous.length >= historySteps || used + cost > historyBytes))
      used -= previous.shift().cost;
    if (retain) {
      previous.push({at, count: insert.left.length, insert: before, start, end, lo, hi, cost});
      used += cost;
    }
    if (cut) clipboard = before;
    audio = result;
    start = lo;
    end = hi;
    ++revision;
    return true;
  }

  function restore(stack, other) {
    if (!stack.length) return false;
    const entry = stack[stack.length - 1];
    const {at, count, insert, lo, hi, cost} = entry;
    const inverse = count === audio.left.length ? audio : section(audio, at, at + count);
    const result = replace(audio, at, count, insert);
    other.push({at, count: insert.left.length, insert: inverse, start: lo, end: hi,
      lo: entry.start, hi: entry.end, cost});
    stack.pop();
    start = entry.start;
    end = entry.end;
    audio = result;
    ++revision;
    return true;
  }

  function edit(action, value) {
    const count = end - start;
    if (action === 'copy') {
      clipboard = section(audio, start, end);
      return true;
    }
    if (action === 'crop') {
      if (count === audio.left.length) return false;
      return apply(0, audio.left.length, section(audio, start, end), 0, count);
    }
    if (action === 'delete' || action === 'cut') {
      const length = audio.left.length - count;
      const lo = Math.min(start, length - 1);
      return apply(start, count, section(audio, 0, 0), lo, Math.min(length, lo + count), action === 'cut');
    }
    if (action === 'paste' || action === 'insert') {
      if (!clipboard) throw new Error('Copy or cut audio before pasting.');
      const at = action === 'insert' ? end : start;
      return apply(at, end - at, clipboard, at, at + clipboard.left.length);
    }
    const clip = section(audio, start, end);
    return process(clip, action, value) && apply(start, count, clip, start, end);
  }

  return Object.freeze({
    // Borrowed snapshots stay valid across edits. Use selection() for a
    // detached copy when transferring ownership to a layer or worker.
    get audio() { return audio; },
    get frames() { return audio.left.length; },
    get start() { return start; },
    get end() { return end; },
    get revision() { return revision; },
    get canUndo() { return previous.length > 0; },
    get canRedo() { return next.length > 0; },
    get canPaste() { return !!clipboard; },
    get historyBytes() { return used; },
    select, edit,
    snap(frame) { return frame === undefined ? select(start, end, true) : nearest(audio, frame); },
    selection(copy = true) { return section(audio, start, end, copy); },
    undo() { return restore(previous, next); },
    redo() { return restore(next, previous); }
  });
}

export const samplerDefaults = Object.freeze({
  root: 60, tune: 0, attack: .005, decay: .08, sustain: 1, release: .12,
  loop: false, crossfade: 5, gainDb: 0
});

function midi(value) {
  return range(value, 0, 127, 'The MIDI note', true);
}
function settings(values, base = samplerDefaults) {
  const {root, tune, attack, decay, sustain, release, loop, crossfade, gainDb} = {...base, ...values};
  midi(root);
  range(tune, -2400, 2400, 'Tuning in cents');
  for (const seconds of [attack, decay, release]) range(seconds, 0, 30, 'Envelope time in seconds');
  range(sustain, 0, 1, 'Sustain');
  if (typeof loop !== 'boolean') throw new TypeError('Loop must be on or off.');
  range(crossfade, 0, 500, 'The crossfade in milliseconds');
  range(gainDb, -60, 24, 'Instrument gain in dB');
  return Object.freeze({root, tune, attack, decay, sustain, release, loop, crossfade, gainDb});
}
function pitch(note, options) {
  return 2 ** ((midi(note) - options.root + options.tune / 100) / 12);
}
function overlap(options, sampleRate) {
  return options.loop ? Math.round(options.crossfade * sampleRate / 1000) : 0;
}

// One piecewise-linear gain curve drives both AudioParam automation and
// deterministic PCM rendering, including releases during attack or decay.
function valueAt(points, age) {
  let [start, a] = points[0];
  for (let i = 1; i < points.length; i++) {
    const [end, b] = points[i];
    if (age < end) return a + (b - a) * ((age - start) / (end - start));
    start = end;
    a = b;
  }
  return a;
}
function envelope(duration, velocity, options) {
  const peak = range(velocity, 0, 1, 'Velocity') * 10 ** (options.gainDb / 20);
  const edge = Math.min(safety, duration / 4);
  const attack = Math.max(edge, options.attack);
  const points = [[0, 0], [attack, peak]];
  if (options.sustain !== 1)
    points.push([attack + Math.max(edge, options.decay), peak * options.sustain]);
  if (duration === Infinity) return points;
  const cut = duration - edge;
  const tail = valueAt(points, cut);
  while (points.at(-1)[0] >= cut) points.pop();
  points.push([cut, tail], [duration, 0]);
  return points;
}
function releaseAt(voice, age, release) {
  if (age >= voice.end) return false;
  const points = voice.points;
  const level = valueAt(points, age);
  while (points.length && points.at(-1)[0] >= age) points.pop();
  voice.end = Math.min(voice.end, age + Math.max(safety, release));
  points.push([age, level], [voice.end, 0]);
  return true;
}

// Some browsers support high-rate source files but reject an AudioBuffer
// above their device's rate limit. Retain every source frame and compensate
// using playbackRate instead of resampling twice.
function bufferFor(context, audio) {
  const frames = audio.left.length;
  let buffer;
  try { buffer = context.createBuffer(audio.channels, frames, audio.sampleRate); }
  catch (error) {
    if (audio.sampleRate === context.sampleRate) throw error;
    buffer = context.createBuffer(audio.channels, frames, context.sampleRate);
  }
  for (let side = 0; side < audio.channels; ++side) {
    const data = buffer.getChannelData(side);
    data.set(side ? audio.right : audio.left);
    clean(data);
  }
  return {buffer, sampleRate: audio.sampleRate, frames, channels: audio.channels};
}

function getBuffer(sample, options, context) {
  const width = overlap(options, sample.sampleRate);
  if (!width) return sample.buffer;
  if (width !== sample.width) {
    const buffer = context.createBuffer(sample.channels, sample.frames, sample.buffer.sampleRate);
    for (let i = 0; i < sample.channels; ++i) {
      const data = buffer.getChannelData(i);
      data.set(sample.buffer.getChannelData(i));
      blend(data, width);
    }
    sample.looped = buffer;
    sample.width = width;
  }
  return sample.looped;
}

export function createSampler(context, output, {polyphony = 24, auditionOutput = output} = {}) {
  range(polyphony, 1, 64, 'Polyphony', true);
  if (!context?.createBufferSource || !context.createGain || !context.createBuffer ||
      !output || output.context && output.context !== context)
    throw new TypeError('Provide an audio context and an output node in the same graph.');
  const voices = new Set(), fading = new Set(), held = new Map();
  let options = samplerDefaults, sample, recording, disposed = false;

  function ready() {
    if (disposed || context.state === 'closed') throw new Error('This sample instrument has closed.');
  }
  function closeKey(voice, age) {
    if (held.get(voice.id) !== voice) return;
    held.delete(voice.id);
    if (voice.event) voice.event.duration = Math.min(age, voice.end);
  }
  function finished(voice) {
    if (!voices.delete(voice) && !fading.delete(voice)) return;
    closeKey(voice, Math.max(0, context.currentTime - voice.start));
    voice.node.onended = null;
    voice.node.disconnect();
    voice.gain.disconnect();
  }
  function expire() {
    for (const set of [voices, fading]) {
      for (const voice of set) if (voice.start + voice.end <= context.currentTime) finished(voice);
    }
  }
  function stop(voice) {
    // A burst can exhaust even the short fading queue. Preserve the hard
    // cutoff so a captured performance cannot resurrect the evicted tail.
    if (voice.event && voice.session === recording)
      voice.event.stop = Math.max(0, context.currentTime - voice.start);
    try { voice.node.stop(); } catch { /* already stopped */ }
    finished(voice);
  }
  function release(voice, now, fast = false) {
    const age = Math.max(0, now - voice.start);
    closeKey(voice, age);
    if (!releaseAt(voice, age, fast ? safety : voice.release)) return finished(voice);
    if (fast) {
      // Leave a short declick tail when stealing a voice, bounded even
      // under a burst of simultaneous pointer or MIDI events.
      if (voice.event && voice.session === recording) voice.event.cut = age;
      if (fading.size >= polyphony) stop(fading.values().next().value);
      voices.delete(voice);
      fading.add(voice);
    }
    const param = voice.gain.gain, end = voice.start + voice.end;
    const level = voice.points.at(-2)[1];
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(level, now);
      param.linearRampToValueAtTime(0, end);
      voice.node.stop(end);
    } catch { stop(voice); }
  }
  function panic() {
    const now = context.currentTime;
    for (const voice of voices) release(voice, now, true);
  }
  function allNotesOff() {
    const now = context.currentTime;
    for (const voice of held.values()) release(voice, now);
  }

  function noteOn(id, note, velocity = 1, {audition = false} = {}) {
    ready();
    if (!sample) throw new Error('Choose a sample to play first.');
    if (typeof id !== 'string' && !Number.isFinite(id)) throw new TypeError('Provide a note or pointer ID.');
    const capture = !audition && recording;
    if (capture && recording.notes.length >= maxNotes)
      throw new RangeError('Finish this take before recording more notes.');
    const config = audition ? {...samplerDefaults, attack: 0, release: 0} : options;
    const speed = audition ? 1 : pitch(note, config);
    const end = config.loop ? Infinity : sample.frames / (sample.sampleRate * speed);
    const points = envelope(end, audition ? 1 : velocity, config);
    const buffer = getBuffer(sample, config, context);
    const node = context.createBufferSource(), gain = context.createGain();
    const start = context.currentTime;
    const voice = {id, node, gain, start, points, end, release: config.release};
    try {
      node.buffer = buffer;
      node.loop = config.loop;
      node.playbackRate.value = speed * sample.sampleRate / buffer.sampleRate;
      const param = gain.gain;
      param.setValueAtTime(0, start);
      for (let i = 1; i < points.length; ++i)
        param.linearRampToValueAtTime(points[i][1], start + points[i][0]);
      node.connect(gain);
      gain.connect(audition ? auditionOutput : output);
      node.onended = () => finished(voice);
      node.start(start);
    } catch (error) {
      node.onended = null;
      node.disconnect();
      gain.disconnect();
      throw error;
    }

    expire();
    if (held.has(id)) release(held.get(id), start, true);
    if (voices.size >= polyphony) {
      // Prefer a key already in release, then the oldest held note.
      let oldest = voices.values().next().value;
      for (const v of voices) if (held.get(v.id) !== v) { oldest = v; break; }
      release(oldest, start, true);
    }
    if (capture) {
      voice.session = recording;
      voice.event = {note, velocity, start: start - recording.since, duration: 0};
      recording.notes.push(voice.event);
    }
    voices.add(voice);
    held.set(id, voice);
    return true;
  }

  function noteOff(id) {
    const voice = held.get(id);
    if (!voice) return false;
    release(voice, context.currentTime);
    return true;
  }

  return Object.freeze({
    get options() { return options; },
    get activeCount() { expire(); return held.size; },
    get voiceCount() { expire(); return voices.size; },
    get recording() { return !!recording; },
    get recordedNotes() { return recording?.notes.length ?? 0; },
    get recordDuration() { return recording ? context.currentTime - recording.since : 0; },
    setSample(audio, values) {
      ready();
      const config = settings(values, options);
      const prepared = audio ? bufferFor(context, source(audio)) : null;
      if (prepared) getBuffer(prepared, config, context);
      panic();
      sample = prepared;
      options = config;
    },
    setOptions(values) {
      ready();
      const config = settings(values, options);
      if (sample && config.loop) getBuffer(sample, config, context);
      options = config;
    },
    noteOn, noteOff, allNotesOff, panic,
    startRecording() {
      ready();
      if (recording) throw new Error('This performance is already recording.');
      if (!sample) throw new Error('Choose a sample before recording.');
      panic();
      recording = {since: context.currentTime, notes: []};
    },
    stopRecording() {
      if (!recording) throw new Error('Start a performance before stopping it.');
      allNotesOff();
      const duration = context.currentTime - recording.since;
      const notes = recording.notes.map(event => ({...event}));
      recording = null;
      return {notes, duration};
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const voice of voices) stop(voice);
      for (const voice of fading) stop(voice);
      recording = sample = null;
    }
  });
}

// Offline transposition uses a band-limited interpolator, including a
// low-pass before pitching up. A shared Blackman-windowed sinc table needs
// no per-note coefficient allocation. Wider ratios are reduced in stages.
const radius = 24, resolution = 2048, blockSize = 2048;
let kernel;
function filter() {
  if (kernel) return kernel;
  kernel = new Float64Array(radius * resolution + 2);
  for (let i = 0; i < radius * resolution; ++i) {
    const t = Math.PI * i / resolution, x = t * .96;
    const window = .42 + .5 * Math.cos(t / radius) + .08 * Math.cos(2 * t / radius);
    kernel[i] = window * (i ? Math.sin(x) / x : 1);
  }
  return kernel;
}

function mixSpan(input, step, loop, output, offset, frame, count, points) {
  const {left, right, channels} = input, n = left.length;
  const stereo = channels === 2, direct = step === 1 || n === 1;
  const table = direct ? null : filter();
  const half = Math.ceil(radius * Math.max(1, step));
  const scale = resolution / Math.max(1, step);
  let segment = 0;
  for (let j = 0; j < count; ++j) {
    const index = frame + j;
    while (segment + 1 < points.length && points[segment + 1][0] <= index) ++segment;
    const a = points[segment], b = points[segment + 1];
    const gain = b ? a[1] + (b[1] - a[1]) * ((index - a[0]) / (b[0] - a[0])) : a[1];
    if (gain === 0) continue;
    const position = loop ? index * step % n : index * step;
    let l, r;
    if (direct) {
      const at = n === 1 ? 0 : Math.min(n - 1, position);
      l = left[at];
      r = right[at];
    } else {
      let norm = 0, sumL = 0, sumR = 0;
      const base = Math.floor(position);
      let cursor = base - half + 1;
      if (loop) cursor = (cursor % n + n) % n;
      for (let k = base - half + 1; k <= base + half; ++k) {
        const t = Math.abs(position - k) * scale, low = Math.floor(t);
        if (low < table.length - 1) {
          const h = table[low] + (t - low) * (table[low + 1] - table[low]);
          const at = loop ? cursor : Math.max(0, Math.min(n - 1, cursor));
          sumL += h * left[at];
          if (stereo) sumR += h * right[at];
          norm += h;
        }
        if (++cursor === n && loop) cursor = 0;
      }
      l = sumL / norm;
      if (stereo) r = sumR / norm;
    }
    output.left[offset + j] += gain * l;
    if (stereo) output.right[offset + j] += gain * r;
  }
}

function checkCancelled(signal) {
  if (signal?.aborted)
    throw Object.assign(new Error('Sample rendering was cancelled.'), {name: 'AbortError'});
}
function timer(signal, onProgress) {
  const now = () => globalThis.performance?.now() ?? Date.now();
  let deadline = now() + 12, previous = -1;
  return function progress(fraction) {
    checkCancelled(signal);
    if (onProgress && (fraction === 1 || fraction - previous >= .01)) {
      previous = fraction;
      onProgress(fraction);
      checkCancelled(signal);
    }
    if (fraction > 0 && fraction < 1 && now() >= deadline) {
      return new Promise(resolve => setTimeout(resolve, 0)).then(() => {
        checkCancelled(signal);
        deadline = now() + 12;
      });
    }
  };
}

async function render(track, notes, options, {
  sampleRate = track?.sampleRate, maxFrames = maxAudioFrames, duration = 0, signal, onProgress
} = {}, single = false) {
  checkCancelled(signal);
  const original = source(track), config = settings(options);
  checkRate(sampleRate);
  frameLimit(maxFrames);
  const timeLimit = maxFrames / sampleRate;
  const loop = !single && config.loop;
  let frames = Math.round(sampleRate * range(duration, 0, timeLimit, 'The take length'));
  if (!Array.isArray(notes) || !notes.length || notes.length > maxNotes)
    throw new RangeError('Play at least one note, up to ' + maxNotes + ' per take.');
  const plan = notes.map(event => {
    const {note, velocity = 1, start = 0, duration, cut, stop} = event;
    const at = Math.round(sampleRate * range(start, 0, timeLimit, 'Note start'));
    const speed = pitch(note, config);
    const end = loop ? Infinity : original.left.length / (original.sampleRate * speed);
    const points = single ? [[0, 10 ** (config.gainDb / 20)]] : envelope(end, velocity, config);
    const voice = {end, points};
    if (!single) {
      releaseAt(voice, range(duration, 0, timeLimit, 'Note duration'), config.release);
      if (cut !== undefined) releaseAt(voice, range(cut, 0, timeLimit, 'Voice cutoff'), safety);
    }
    let to = at + Math.max(1, Math.round(sampleRate * voice.end));
    if (stop !== undefined) {
      range(stop, 0, timeLimit, 'Voice stop');
      to = Math.min(to, Math.round((start + stop) * sampleRate));
    }
    if (to > maxFrames) throw new RangeError('The rendered sample exceeds the frame limit. Shorten the take or raise the pitch.');
    frames = Math.max(1, frames, to);
    if (to <= at || !points.some(point => point[1] !== 0)) return null;
    for (const point of points) point[0] *= sampleRate;
    return {at, to, points, step: speed * original.sampleRate / sampleRate};
  }).filter(Boolean).sort((a, b) => a.at - b.at);

  const ends = plan.map(voice => voice.to).sort((a, b) => a - b);
  let ended = 0;
  for (let i = 0; i < plan.length; i++) {
    while (ends[ended] <= plan[i].at) ++ended;
    if (i - ended >= 128) throw new RangeError('Too many overlapping sampler voices.');
  }

  const progress = timer(signal, onProgress);
  progress(0);
  const width = loop ? overlap(config, original.sampleRate) : 0;
  const input = planes(original, plane => {
    const data = clean(new Float32Array(plane));
    if (width) blend(data, width);
    return data;
  });
  if (single && plan[0].step === 1 && config.gainDb === 0) {
    progress(1);
    return pcm({channels: input.channels, sampleRate}, input.left, input.right);
  }
  const allocate = n => planes(input, () => new Float32Array(n));
  const levels = [input];
  const largestStep = plan.reduce((high, event) => Math.max(high, event.step), 1);
  let preparation = 0;
  const sizes = [];
  for (let n = input.left.length; n > 1 && largestStep * n / input.left.length > 8;) {
    n = Math.ceil(n / 2);
    sizes.push(n);
    preparation += n;
  }
  const work = preparation + frames;
  let done = 0;
  for (const n of sizes) {
    const source = levels.at(-1), level = allocate(n);
    const step = source.left.length / n;
    for (let i = 0; i < n; i += blockSize) {
      const length = Math.min(blockSize, n - i);
      mixSpan(source, step, loop, level, i, i, length, [[0, 1]]);
      done += length;
      const pause = progress(done / work);
      if (pause) await pause;
    }
    levels.push(level);
  }
  for (const event of plan) {
    let level = 0;
    while (level + 1 < levels.length && event.step * levels[level].left.length / input.left.length > 8)
      ++level;
    event.input = levels[level];
    if (level) event.step *= event.input.left.length / input.left.length;
  }

  // Sum in double precision by output page, independent of how often the
  // main thread yields. Never normalize a layer or clip simultaneous notes.
  const output = allocate(frames);
  const accumulator = planes(input, () => new Float64Array(blockSize));
  let next = 0;
  const active = new Set();
  for (let at = 0; at < frames; at += blockSize) {
    const stop = Math.min(frames, at + blockSize);
    accumulator.left.fill(0);
    if (input.channels === 2) accumulator.right.fill(0);
    while (next < plan.length && plan[next].at < stop) active.add(plan[next++]);
    for (const voice of active) {
      const first = Math.max(at, voice.at);
      mixSpan(voice.input, voice.step, loop, accumulator, first - at,
        first - voice.at, Math.min(stop, voice.to) - first, voice.points);
      if (voice.to <= stop) active.delete(voice);
      const pause = progress((done + at) / work);
      if (pause) await pause;
    }
    for (let j = at; j < stop; ++j) {
      output.left[j] = accumulator.left[j - at];
      if (input.channels === 2) output.right[j] = accumulator.right[j - at];
      if (!Number.isFinite(output.left[j]) || !Number.isFinite(output.right[j]))
        throw new RangeError('Reduce the instrument gain before rendering.');
    }
    const pause = progress((done + stop) / work);
    if (pause) await pause;
  }
  return pcm({channels: input.channels, sampleRate}, output.left, output.right);
}

export async function bounceSampler(audio, notes, options, renderOptions) {
  return render(audio, notes, options, renderOptions);
}

// Single selection transposition omits keyboard shaping and loop playback.
// At unity tuning, gain and sample rate this is a sample-for-sample copy.
export async function pitchSample(audio, note, options, renderOptions) {
  return render(audio, [{note}], options, renderOptions, true);
}
