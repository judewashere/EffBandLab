// Synchronous bindings for one local WebAssembly instance. The UI only uses
// profile metadata and EQ curves here. Audio processing runs in worker.js.
export const defaults = Object.freeze({
  profile: 0, intensity: 50, auto_gain: 1, input_gain_db: -4.5,
  low_db: 0, mid_db: 0, high_db: 0, eq_bypass: 0, bypass: 0, ceiling_db: -1,
  match_enabled: 0, match_trim_db: 0, match_width: 1,
  match_gains_db: Object.freeze(Array(9).fill(0))
});

// Keep scalar fields in the same order as bridge.cpp's parameter array.
const keys = Object.keys(defaults).filter(key => key !== 'match_gains_db');
const meterKeys = [
  'peak_db', 'true_peak_db', 'rms_db', 'lufs_integrated', 'lufs_momentary_max',
  'lufs_short_max', 'lra', 'crest_db', 'correlation', 'side_db'
];
const decoder = new TextDecoder();
const outOfMemoryText = 'This audio exceeds available memory. Try a shorter file or the native app.';

export function checkRate(rate) {
  if (!Number.isFinite(rate) || rate < 8000 || rate > 384000)
    throw new RangeError('The sample rate must be between 8 and 384 kHz.');
}

// Accept either an AudioBuffer or a pair of planar channels. The returned
// views still belong to the caller, never detach them when posting to a Worker.
export function channels(audio) {
  if (audio?.numberOfChannels > 2 || audio?.channels > 2)
    throw new TypeError('Choose a mono or stereo track.');
  const left = audio?.left ?? audio?.getChannelData?.(0);
  const right = audio?.right ?? (audio?.numberOfChannels > 1 ? audio.getChannelData(1) : left);
  if (!(left instanceof Float32Array) || !(right instanceof Float32Array) ||
      !left.length || left.length !== right.length)
    throw new TypeError('Load nonempty audio with equal-length left and right channels.');
  checkRate(audio.sampleRate);
  return { left, right, sampleRate: audio.sampleRate };
}

export function checkMemory(totalFrames) {
  // Allow headroom for the stack, profiles, FFT, filter state and loudness gates.
  if (!Number.isSafeInteger(totalFrames) || totalFrames < 0 || totalFrames * 8 > 2 ** 31 - 32 * 1024 * 1024)
    throw new RangeError(outOfMemoryText);
}

// Capture only the active DSP rows. Names and UI metadata stay out of the
// worker message. The native FX validator owns opcode-specific constraints.
export function snapshotFx(fx) {
  if (fx == null) return [];
  if (!Array.isArray(fx) || fx.length > 20) throw new RangeError('Choose up to 20 effects.');
  const active = [];
  for (const item of fx) {
    if (!item || typeof item !== 'object' ||
        (item.bypass !== undefined && typeof item.bypass !== 'boolean'))
      throw new TypeError('Invalid effect or bypass state.');
    if (item.bypass) continue;
    const row = item.values;
    if (!(Array.isArray(row) || row instanceof Float64Array) || row.length !== 12)
      throw new TypeError('Each active effect requires 12 values.');
    const values = Array.from(row);
    if (!values.every(Number.isFinite)) throw new TypeError('Effect values must be finite numbers.');
    active.push({values});
  }
  return active;
}

export function controlValues(input, values = new Float64Array(keys.length + 9)) {
  keys.forEach((k, i) => { values[i] = input?.[k] ?? defaults[k]; });
  for (let i = 0; i < 9; ++i) values[keys.length + i] = input?.match_gains_db?.[i] ?? 0;
  return values;
}

// In units of stereo float frames, include the sinc coefficient table for
// steep downsampling ratios, e.g. a 384 kHz layer on an 8 kHz timeline.
function resamplerSpace(from, to) {
  return from === to ? 0 : Math.ceil(64 * Math.max(1, from / to)) * 2048 + 2;
}

export function createRuntime(module, onProgress = () => {}) {
  let decoding = null, report = onProgress;
  function withProgress(callback, action) {
    const previous = report;
    report = callback;
    try { return action(); }
    finally { report = previous; }
  }
  // The native decoder pulls 64 KiB at a time. Neither compressed input nor
  // the full decoded song is copied into the WebAssembly heap.
  function readFlac(address, maximum) {
    if (!decoding) return -1;
    const d = decoding;
    const count = Math.min(maximum, d.bytes.length - d.at);
    new Uint8Array(dsp.memory.buffer, address, count).set(d.bytes.subarray(d.at, d.at + count));
    d.at += count;
    return count;
  }
  function writePcm(leftPtr, rightPtr, count, rate, channelCount, expected) {
    const d = decoding;
    if (!d || count <= 0 || count > d.limit - d.frames) return 0;
    try {
      // Grow with verified frames, never with an untrusted header alone.
      if (d.frames + count > d.left.length) {
        const n = Math.min(expected || d.limit, Math.max(65536, d.frames + count, 2 * d.left.length));
        const left = new Float32Array(n), right = new Float32Array(n);
        left.set(d.left);
        right.set(d.right);
        d.left = left;
        d.right = right;
      }
      d.left.set(new Float32Array(dsp.memory.buffer, leftPtr, count), d.frames);
      d.right.set(new Float32Array(dsp.memory.buffer, rightPtr, count), d.frames);
      d.frames += count;
      d.sampleRate = rate;
      d.channels = channelCount;
      return 1;
    } catch {
      return 0;
    }
  }
  const dsp = new WebAssembly.Instance(module, {
    math: Math,
    host: {
      readFlac, writePcm, progress: p => report(p),
      outOfMemory() {
        const failure = new RangeError(outOfMemoryText);
        failure.name = 'WasmMemoryError';
        throw failure;
      }
    }
  }).exports;
  // WebAssembly memory.grow invalidates old views. Reacquire after every call
  // that may allocate, even if the address of the underlying data is stable.
  const doubles = (ptr, n) => new Float64Array(dsp.memory.buffer, ptr, n);
  const channel = (slot, side, n) => new Float32Array(dsp.memory.buffer, dsp.channel(slot, side), n);
  function text(ptr) {
    const bytes = new Uint8Array(dsp.memory.buffer);
    return decoder.decode(bytes.subarray(ptr, bytes.indexOf(0, ptr)));
  }
  const profiles = Object.freeze(Array.from({length: dsp.profileCount()}, (_, i) => Object.freeze({
    name: text(dsp.profileName(i)),
    blurb: text(dsp.profileBlurb(i)),
    hasReference: !!dsp.hasReference(i)
  })));
  function parameters(input) {
    controlValues(input, doubles(dsp.parameters(), keys.length + 9));
  }
  function stats(ptr) {
    const data = doubles(ptr, meterKeys.length + 31);
    const result = {};
    meterKeys.forEach((key, i) => { result[key] = data[i]; });
    result.spectrum_db = Array.from(data.subarray(meterKeys.length));
    return result;
  }
  function curve(settings, sampleRate, freqs) {
    checkRate(sampleRate);
    const result = Float64Array.from(freqs);
    if (!result.every(f => Number.isFinite(f) && f >= 0))
      throw new RangeError('EQ frequencies must be finite and nonnegative.');
    parameters(settings);
    const ptr = dsp.curveBuffer();
    for (let start = 0; start < result.length; start += 2048) {
      const part = result.subarray(start, start + 2048);
      doubles(ptr, part.length).set(part);
      dsp.curve(sampleRate, part.length);
      part.set(doubles(ptr, part.length));
    }
    return result;
  }
  let frames = 0, sampleRate = 0, cached = [], headroom = false, dryGain = 0, wetGain = 0;
  const resident = () => frames * (cached.length ? 2 : 1);
  function allocate(slot, n, rate) {
    if (!dsp.prepare(slot, n, rate)) throw new Error('Unsupported audio length or rate.');
    return {left: channel(slot, 0, n), right: channel(slot, 1, n)};
  }
  function stage({left, right, sampleRate}, slot) {
    const input = allocate(slot, left.length, sampleRate);
    input.left.set(left);
    input.right.set(right);
  }
  function load(audio) {
    const input = channels(audio);
    checkMemory(2 * input.left.length);
    stage(input, 0);
    frames = input.left.length;
    sampleRate = input.sampleRate;
    cached = [];
    const sourceStats = stats(dsp.analyzeSource());
    dryGain = dsp.autoGainDb();
    return {stats: sourceStats, autoGainDb: dryGain};
  }
  function writeFx(values) {
    const count = values.length / 12;
    if (count) {
      doubles(dsp.fxParameters(), values.length).set(values);
      if (!dsp.fxValid(count)) throw new RangeError('Invalid effect type or parameter range.');
    }
    return count;
  }
  // Slot 0 remains dry. Match, preview and rate-converted export share one
  // wet source, keyed by ordered numeric values rather than UI identifiers.
  function withSource(settings, scratchFrames, action) {
    const values = snapshotFx(settings?.fx).flatMap(item => item.values);
    checkMemory(frames * (values.length ? 2 : 1) + scratchFrames);
    const preserve = !!settings?.insertHeadroom;
    const changed = values.length !== cached.length || (values.length && preserve !== headroom) ||
      values.some((v, i) => v !== cached[i]);
    const share = changed && values.length ? .35 : 0;
    try {
      if (changed) {
        const count = writeFx(values);
        cached = [];
        const cache = preserve ? dsp.cacheSourceFxHeadroom : dsp.cacheSourceFx;
        if (!withProgress(p => onProgress(share * p), () => cache(count)))
          throw new Error('Could not process the source effects.');
        headroom = preserve;
        cached = values;
        if (count) wetGain = dsp.autoGainDb();
      }
      parameters(settings);
      return share ? withProgress(p => onProgress(share + (1 - share) * p), action) : action();
    } finally {
      dsp.releaseScratch();
    }
  }
  function render(settings) {
    if (!frames) throw new Error('Load a track before mastering.');
    return withSource(settings, frames, () => {
      const output = stats(dsp.render());
      return {
        left: channel(1, 0, frames).slice(), right: channel(1, 1, frames).slice(),
        sampleRate, stats: output, autoGainDb: cached.length ? wetGain : dryGain
      };
    });
  }
  function renderConverted(settings, rate, frameLimit) {
    if (!frames) throw new Error('Load a track before mastering.');
    checkRate(rate);
    const n = Math.max(1, Math.round(frames * (rate / sampleRate)));
    if (!Number.isSafeInteger(frameLimit) || frameLimit < n)
      throw new RangeError('The converted track exceeds the frame limit. Try a shorter file or a lossless format.');
    return withSource(settings, 2 * n + resamplerSpace(sampleRate, rate), () => {
      if (dsp.renderConverted(rate, Math.min(345600000, frameLimit)) !== n)
        throw new Error('Couldn’t convert this sample rate.');
      return {
        left: channel(1, 0, n).slice(), right: channel(1, 1, n).slice(), sampleRate: rate
      };
    });
  }
  function match(audio, amount = 1, settings = defaults) {
    if (!frames) throw new Error('Load a track before matching.');
    if (!Number.isFinite(amount)) throw new RangeError('The match amount must be finite.');
    const input = channels(audio);
    return withSource(settings, frames + input.left.length, () => {
      stage(input, 1);
      const err = dsp.match(amount);
      if (err) {
        const failure = new Error(text(err));
        if (/three seconds of audio|silent or nearly silent|measurable audio in the matching bands/.test(failure.message))
          failure.name = 'MatchSignalError';
        throw failure;
      }
      const values = doubles(dsp.parameters(), keys.length + 9);
      return {
        match_enabled: values[10], match_trim_db: values[11], match_width: values[12],
        match_gains_db: Array.from(values.subarray(keys.length))
      };
    });
  }
  function runFx(count, callback, preserve = false) {
    const process = preserve ? dsp.applyFxHeadroom : dsp.applyFx;
    if (!withProgress(callback, () => process(count)))
      throw new Error('Could not process these effects.');
  }
  function applyFx(audio, fx, reuse = false) {
    const {left, right, sampleRate} = channels(audio);
    const values = snapshotFx(fx).flatMap(item => item.values);
    const result = {left: reuse ? left : left.slice(),
      right: reuse && right !== left ? right : right.slice(), sampleRate, channels: 2};
    onProgress(0);
    if (!values.length) { onProgress(1); return result; }
    checkMemory(resident() + left.length);
    const count = writeFx(values);
    try {
      stage(result, 1);
      runFx(count, onProgress);
      result.left.set(channel(1, 0, left.length));
      result.right.set(channel(1, 1, left.length));
      return result;
    } finally {
      dsp.releaseScratch();
    }
  }
  // Only one clip needs to be resident at a time. The worker streams the
  // trimmed PCM into slot 1, consumes fresh views, then releases the slot.
  async function processLayer(layer, rate, fill, consume, progress) {
    const {inputFrames, inputRate, length, fx} = layer;
    const convert = inputRate !== rate;
    const count = writeFx(snapshotFx(fx).flatMap(item => item.values));
    checkMemory(resident() + inputFrames + (convert ? length + resamplerSpace(inputRate, rate) : 0));
    try {
      await fill(allocate(1, inputFrames, inputRate));
      const share = count && convert ? .35 : count ? 1 : 0;
      if (count) runFx(count, p => progress(p * share), layer.insertHeadroom);
      if (convert) {
        const n = withProgress(p => progress(share + p * (1 - share)),
          () => dsp.resampleScratch(rate, length));
        if (n !== length) throw new Error('Could not convert the layer sample rate.');
      }
      consume(channel(1, 0, length), channel(1, 1, length));
    } finally {
      dsp.releaseScratch();
    }
  }
  function decodeFlac(bytes, maxFrames = 50000000) {
    if (!Number.isSafeInteger(maxFrames) || maxFrames <= 0) throw new RangeError('Invalid FLAC frame limit.');
    const limit = Math.min(345600000, maxFrames);
    const d = decoding = {
      bytes: new Uint8Array(bytes), at: 0, limit, frames: 0,
      left: new Float32Array(), right: new Float32Array()
    };
    try {
      const error = dsp.decodeFlac(limit);
      if (error) throw new Error(text(error));
      return {
        left: d.left.subarray(0, d.frames), right: d.right.subarray(0, d.frames),
        sampleRate: d.sampleRate, channels: d.channels
      };
    } finally {
      decoding = null;
    }
  }
  function encodeFlac(audio) {
    const {left, right, sampleRate: rate} = channels(audio);
    if (!Number.isInteger(rate)) throw new RangeError('FLAC requires a whole-number sample rate.');
    onProgress(0);
    const headerSize = dsp.flacBegin(left.length, rate);
    if (!headerSize) throw new RangeError('Unsupported FLAC length or sample rate.');
    const block = dsp.flacBlockSize();
    const L = new Float32Array(dsp.memory.buffer, dsp.flacInput(0), block);
    const R = new Float32Array(dsp.memory.buffer, dsp.flacInput(1), block);
    const bytes = new Uint8Array(dsp.memory.buffer, dsp.flacData(), block * 6 + 64);
    // Blob parts retain completed frames while the next block reuses the
    // same bounded WASM scratch space. Aggregate groups to limit object count.
    let frames = [bytes.slice(0, headerSize)];
    const parts = [];
    for (let at = 0; at < left.length; at += block) {
      const n = Math.min(block, left.length - at);
      L.set(left.subarray(at, at + n));
      R.set(right.subarray(at, at + n));
      const count = dsp.flacBlock(n);
      if (!count) throw new Error('Could not encode a FLAC frame.');
      frames.push(bytes.slice(0, count));
      onProgress((at + n) / left.length);
      if (frames.length >= 64) {
        parts.push(new Blob(frames));
        frames = [];
      }
    }
    if (frames.length) parts.push(new Blob(frames));
    return new Blob(parts, {type: 'audio/flac'});
  }
  return { profiles, curve, load, render, renderConverted, match, applyFx, processLayer,
    encodeFlac, decodeFlac, memoryBytes: () => dsp.memory.buffer.byteLength };
}
