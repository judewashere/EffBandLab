import { mediaInfo, playbackRange } from './engine/media-info.js';
import { createLiveOutput } from './live.js';

// Only the hosted build reads the asset by URL. build-web.py embeds the same
// bytes for local files. In both cases the worker uses the studio's FLAC decoder.
async function demoFile() {
  const response = await fetch(new URL('./demo/dream.flac', import.meta.url));
  if (!response.ok) throw new Error('Couldn’t load the bundled vocal demo.');
  return response.blob();
}

export async function vocalDemo(engine, maxFrames, progress) {
  const track = await engine.decodeFlac(await demoFile(), maxFrames, progress);
  return {...track, title: 'A Dream Within a Dream', codec: 'Vocal demo'};
}

async function surfFile() {
  const response = await fetch(new URL('./mixer/surf.flac', import.meta.url));
  if (!response.ok) throw new Error('Couldn’t load the surf layer. Try again when connected.');
  return response.blob();
}

// The 16-bit FLAC mix and its separately printed surf stem lie on the same
// integer grid. Subtracting in float32 and adding back at unity is exact.
export async function layeredDemo(engine, maxFrames, progress) {
  const mix = await vocalDemo(engine, maxFrames, p => progress(.5*p));
  const sea = await engine.decodeFlac(await surfFile(), maxFrames, p => progress(.5+.5*p));
  if (mix.sampleRate !== sea.sampleRate || mix.left.length !== sea.left.length ||
      sea.channels !== 2 || mix.channels !== 2) throw new Error('The vocal and surf files do not match.');
  const left = new Float32Array(mix.left.length), right = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) {
    left[i] = mix.left[i] - sea.left[i];
    right[i] = mix.right[i] - sea.right[i];
  }
  return {mix, tracks:[{title:'Spoken vocal', left, right, sampleRate:mix.sampleRate, channels:2},
    {...sea, title:'Ocean surf'}]};
}

export function rateOptions(kind, rate, frames, frameLimit) {
  const rates = kind === 'mp3' ? [32000, 44100, 48000] :
    kind === 'aac' ? [32000, 44100, 48000, 64000, 88200, 96000] :
    [...new Set([44100, 48000, 88200, 96000, ...(Number.isInteger(rate) ? [rate] : [])])].sort((a, b) => a - b);
  const available = rates.filter(value => Math.round(frames * (value / rate)) <= frameLimit);
  const selected = [rate, 48000, 44100, 32000].find(value => available.includes(value)) ?? rates[0];
  return {rates, available, selected};
}

// The same non-musical, deterministic stereo diagnostic as StereoPCM.testSignal().
export function testSignal() {
  const sampleRate = 48000, n = 12 * sampleRate;
  const left = new Float32Array(n), right = new Float32Array(n);
  let state = 551, slow = 0, fast = 0;
  function noise() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  }
  for (let i = 0; i < n; ++i) {
    const t = i / sampleRate;
    const x = noise();
    slow += .014 * (x - slow);
    fast += .2 * (x - fast);
    const fade = Math.min(1, (12 - t) * 8, t * 40);
    const env = (.22 + .78 * Math.exp(-2.2 * (t % 1.5))) * (.67 - .27 * Math.cos(t * 2.6)) * fade;
    const mid = slow * 1.3 + fast * .2 + x * (.04 + .03 * Math.cos(t * 3.1));
    const side = .04 * noise() * Math.sin(.9 * t);
    left[i] = env * (mid + side);
    right[i] = env * (mid - side);
  }
  return { left, right, sampleRate, channels: 2 };
}

// Browsers allocate an entire AudioBuffer in decodeAudioData(). Check a local
// file's declared duration first when its container exposes one. The decoded
// frame count is still validated because metadata may be approximate.
async function checkDuration(file, maxFrames, sampleRate) {
  if (typeof Audio === 'undefined') return;
  const media = new Audio();
  const url = URL.createObjectURL(file);
  let timeout;
  try {
    const duration = await new Promise(resolve => {
      timeout = setTimeout(() => resolve(NaN), 3500);
      media.preload = 'metadata';
      media.onloadedmetadata = () => resolve(media.duration);
      media.onerror = () => resolve(NaN);
      media.src = url;
    });
    if (Number.isFinite(duration) && duration * sampleRate > maxFrames + 4096)
      throw new Error('This track is too long for browser memory. Try a shorter file or use the Mac app.');
  } finally {
    clearTimeout(timeout);
    media.onloadedmetadata = media.onerror = null;
    media.removeAttribute('src');
    media.load();
    URL.revokeObjectURL(url);
  }
}

export async function readTrack(file, engine, maxFrames, progress) {
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1) throw new RangeError('Invalid track frame limit.');
  if (!file.size) throw new Error('This file is empty.');
  if (file.size > 64 * 1024 ** 2 + 16 * maxFrames)
    throw new Error('This file is too large for browser processing. Try a shorter track or the Mac app.');
  const tag = String.fromCharCode(...new Uint8Array(await file.slice(0, 4).arrayBuffer()));
  if (tag === 'fLaC') return engine.decodeFlac(file, maxFrames, progress);
  if (tag === 'RIFF' || tag === 'FORM') return engine.decodePcm(file, maxFrames, progress);
  let bytes = await file.arrayBuffer();
  const info = mediaInfo(new Uint8Array(bytes));
  const rate = info?.sampleRate || 48000;
  if (info?.frames > maxFrames)
    throw new Error('This track is too long for browser memory. Try a shorter file or the Mac app.');
  if (info?.codec === 'alac' && engine?.decodeAlac) {
    const decoded = await engine.decodeAlac(bytes, maxFrames, progress);
    if (decoded) return {...decoded, codec: 'alac'};
    bytes = await file.arrayBuffer();
  }
  // A platform decoder can materialize the entire media stream, even if
  // only a short interval is selected by the movie edit.
  if (info?.mediaFrames > maxFrames + 16384)
    throw new Error('The underlying audio is too long for browser memory. Try a shorter source file.');
  if (!info?.frames) await checkDuration(file, maxFrames, rate);
  // Use the file's clock even when the speaker device runs at another rate.
  // A browser with a narrower Web Audio rate range can decode at 48 kHz.
  let buffer;
  try {
    const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    let context;
    try { context = new Context(2, 1, rate); }
    catch { context = new Context(2, 1, 48000); }
    if (info?.frames && info.frames * context.sampleRate / rate > maxFrames)
      throw new RangeError('This track exceeds the browser frame limit.');
    buffer = await context.decodeAudioData(bytes);
  } catch (error) {
    if (error instanceof RangeError) throw error;
    const name = info?.codec === 'alac' ? 'Apple Lossless' : info?.codec === 'aac' ? 'M4A (AAC)' :
      info?.codec === 'mp3' ? 'MP3' : 'this file';
    throw new Error('This browser couldn’t decode ' + name + '. Try another local copy, WAV or FLAC.');
  }
  if (buffer.numberOfChannels < 1 || buffer.numberOfChannels > 2)
    throw new Error('Choose a mono or stereo track.');
  const {start, end} = playbackRange(info, buffer.length, buffer.sampleRate);
  if (end <= start || end - start > maxFrames)
    throw new Error('The decoded track is empty or too long. Try a shorter file.');
  const left = buffer.getChannelData(0).subarray(start, end);
  return {
    left, right: buffer.numberOfChannels === 2 ? buffer.getChannelData(1).subarray(start, end) : left,
    sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels,
    codec: info?.codec, converted: buffer.sampleRate !== info?.sampleRate
  };
}

export function playbackGain(source, target, enabled) {
  if (!source || !target || source === target || !enabled) return 1;
  const a = source.stats.lufs_integrated, b = target.stats.lufs_integrated;
  const difference = a > -70 && b > -70 ? a - b : 0;
  return 10 ** (Math.min(difference, -target.stats.true_peak_db) / 20);
}

// Each take has its own gain envelope, allowing short linear crossfades without
// changing the samples sent to export. No AudioContext is opened on page load.
export class Preview {
  constructor(update, {stopped, mode, error} = {}) {
    this.update = update;
    this.stopped = stopped;
    this.mode = mode;
    this.error = error;
    this.sequence = 0;
    this.cache = new WeakMap();
    this.offset = 0;
    this.loop = false;
    this.match = false;
    this.ticket = 0;
    this.frame = 0;
  }
  get duration() {
    if (this.active?.live) return this.model.duration;
    return this.source ? this.source.left.length / this.source.sampleRate : 0;
  }
  get playing() { return !!this.active; }
  get live() { return !!this.active?.live; }
  get time() {
    if (!this.active) return this.offset;
    const now = Math.max(0, this.context.currentTime - this.active.begin);
    return this.loop ? now % this.duration : Math.min(now, this.duration);
  }
  release() {
    clearTimeout(this.idle);
    this.player?.close();
    this.player = null;
  }
  configure(module, project, settings, original, level) {
    const duration = Math.max(...project.items.map(c => c.offset +
      c.track.left.length / c.track.sampleRate - c.trimStart - c.trimEnd));
    this.model = {module, project, settings, original, level, duration, loop:this.loop};
    if (this.live) {
      try { this.player.configure(this.model); }
      catch (e) { this.failed(e); }
    }
  }
  failed(error) {
    this.pause();
    this.release();
    this.noLive = true;
    this.mode?.('rendered');
    this.error?.(error);
  }
  finished() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.active = null;
    if (this.player) this.idle = setTimeout(() => this.release(), 30000);
    this.update();
    this.stopped?.();
  }
  receive(data) {
    if (data.error) return this.failed(new Error(data.error));
    if (!this.live || this.active.id !== data.id) return;
    if (data.ended) {
      this.offset = this.duration;
      this.finished();
    } else this.active.begin = data.when - data.at;
  }
  load(source) {
    this.pause();
    this.release();
    this.model = null;
    this.noLive = false;
    this.offset = 0;
    this.source = this.selected = source;
    this.cache = new WeakMap();
    this.update();
  }
  // Measurements and recording guides may finish during a performance.
  // Only the compatibility player needs a new source in that case.
  replace(source, take, match) {
    const at = this.time;
    this.source = source;
    this.selected = take;
    this.match = match;
    this.cache = new WeakMap();
    this.offset = at < this.duration ? at : this.loop ? at % this.duration : this.duration;
    if (this.live) { this.update(); return; }
    if (this.active && this.offset >= this.duration) {
      this.pause();
      this.offset = this.duration;
    } else if (this.active) this.startAt(this.offset);
    this.update();
  }
  select(audio, match) {
    if (!audio || (audio === this.selected && this.match === match)) return;
    this.selected = audio;
    this.match = match;
    if (this.active && !this.live) this.startAt();
  }
  setLoop(enabled) {
    // Pin the current time before changing from a wrapped timeline.
    const at = this.time;
    this.loop = enabled;
    if (this.model) this.model.loop = enabled;
    if (this.live) {
      this.active.begin = this.context.currentTime - at;
      this.player.configure(this.model);
    } else if (this.active) this.startAt(at);
  }
  seek(time) {
    if (!this.duration || !Number.isFinite(time)) return;
    this.offset = Math.min(Math.max(time, 0), Math.max(0, this.duration - 1 / this.source.sampleRate));
    if (this.active) this.startAt(this.offset);
    this.update();
  }
  async unlock() {
    if (!this.context || this.context.state === 'closed') {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) throw new Error('Playback requires a browser with Web Audio.');
      this.release();
      const rate = this.model?.project.rate;
      try {
        this.context = new Context({latencyHint:'interactive',
          ...(rate && rate <= 96000 ? {sampleRate:rate} : {})});
      } catch { this.context = new Context(); }
      const context = this.context;
      const splitter = context.createChannelSplitter(2);
      this.bus = context.createGain();
      this.bus.connect(context.destination);
      this.bus.connect(splitter);
      this.analyzers = [0, 1].map(i => {
        const meter = context.createAnalyser();
        meter.fftSize = 2048;
        splitter.connect(meter, i);
        return meter;
      });
      this.samples = new Float32Array(2048);
      context.onstatechange = () => {
        if (this.active && context.state !== 'running') this.pause();
      };
    }
    await this.context.resume();
    return this.context;
  }
  async play() {
    if (!this.selected || this.active) return;
    const ticket = ++this.ticket;
    await this.unlock();
    if (ticket !== this.ticket) return;
    clearTimeout(this.idle);
    if (this.model && !this.noLive && !this.player) {
      const player = await createLiveOutput(this.context, this.model.module, this.bus, data => this.receive(data));
      if (ticket !== this.ticket) { player?.close(); return; }
      this.player = player;
      this.noLive = !player;
    }
    this.mode?.(this.player?.mode || 'rendered');
    if (this.player) {
      try { this.player.configure(this.model); }
      catch (error) { this.failed(error); return; }
    }
    this.startAt(this.offset >= this.duration ? 0 : this.offset);
    const tick = () => {
      if (!this.active) return;
      this.update();
      this.frame = requestAnimationFrame(tick);
    };
    tick();
  }
  pause() {
    ++this.ticket;
    this.offset = this.time;
    if (!this.active) return;
    if (this.live) this.player.stop();
    else this.fadeOut(this.context.currentTime);
    this.finished();
  }
  fadeOut(now) {
    const { node, envelope, gain, start } = this.active;
    this.active = null;
    const current = gain * Math.min(1, Math.max(0, (now - start) / .010));
    envelope.gain.cancelScheduledValues(now);
    envelope.gain.setValueAtTime(current, now);
    envelope.gain.linearRampToValueAtTime(0, now + .010);
    node.stop(now + .011);
  }
  startAt(offset) {
    const ctx = this.context, take = this.selected;
    if (this.player) {
      const id = ++this.sequence;
      this.active = {live:true, id, begin:ctx.currentTime - offset};
      this.player.start(offset, id);
      this.update();
      return;
    }
    let audio = this.cache.get(take);
    if (!audio) {
      try {
        audio = ctx.createBuffer(2, take.left.length, take.sampleRate);
        audio.copyToChannel(take.left, 0);
        audio.copyToChannel(take.right, 1);
      } catch {
        throw new Error('This browser can’t preview this length or sample rate. You can still export the master.');
      }
      this.cache.set(take, audio);
    }
    const node = ctx.createBufferSource(), envelope = ctx.createGain();
    node.buffer = audio;
    node.loop = this.loop;
    node.connect(envelope);
    envelope.connect(this.bus);
    const gain = playbackGain(this.source, take, this.match);
    const start = ctx.currentTime;
    // Read the playhead after copying the new buffer. Preserve the same sample
    // position when switching between the original and the processed take.
    const at = offset ?? this.time;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain, start + .010);
    node.onended = () => {
      node.disconnect();
      envelope.disconnect();
      if (this.active?.node !== node) return;
      this.offset = this.duration;
      this.finished();
    };
    node.start(start, at);
    if (this.active) this.fadeOut(start);
    this.active = { node, envelope, gain, start, begin: start - at };
  }
  peaks() {
    if (!this.active) return [-Infinity, -Infinity];
    return this.analyzers.map(meter => {
      meter.getFloatTimeDomainData(this.samples);
      let peak = 0;
      for (const sample of this.samples) peak = Math.max(peak, Math.abs(sample));
      return 20 * Math.log10(peak);
    });
  }
}
