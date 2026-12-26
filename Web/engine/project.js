import { crc } from './checksum.js';
import { defaultTempo, checkedTempo } from './tempo.js';
import { restorePreset } from '../presets.js';

// EBLPROJ1 is a bounded UTF-8 manifest followed by unpadded, little-endian
// planar Float32 PCM. The table of sources keeps duplicates cheap. Only
// committed source audio and the named mixer controls cross this boundary.
const utf8 = new TextEncoder();
const signature = utf8.encode('EBLPROJ1');
const prefix = 16, maxManifest = 512 * 1024, chunk = 131072;
const mime = 'application/octet-stream';
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function requireValid(ok, reason = 'Invalid project data.') {
  if (!ok) throw new Error(reason);
}
function fields(value, names) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k)),
    'Missing or unexpected project fields.');
}
const within = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const rate = n => within(n, 8000, 384000);
const list = (a, lo, hi) => Array.isArray(a) && integer(a.length, lo, hi);
const flag = x => typeof x === 'boolean';
const badText = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;
const validName = s => typeof s === 'string' && s.length && s.length <= 1024 &&
  !badText.test(s) && utf8.encode(s).length <= 1024;
const audioSize = source => source.frames * source.channels * 4;
const tooLong = 'This project exceeds the audio limit on this device.';
const damaged = 'The project is incomplete or damaged. Try another backup.';

function title(value, fallback) {
  if (typeof value !== 'string') return fallback;
  // Preserve separators in human titles ("Lead / Chorus"). If any slash
  // looks like a path separator, keep only the local file's basename.
  let name = value.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').trim();
  if (/(?:^|\S)[\\/]|[\\/](?:\S|$)/u.test(name)) name = name.split(/[\\/]/).pop().trim();
  if (!name) return fallback;
  if (validName(name)) return name;
  const bytes = utf8.encode(name.slice(0, 1024));
  let end = 1024;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end)).trim() || fallback;
}

// JSON.parse overwrites earlier duplicate members. Count separators outside
// strings against the validated, shallow schema, including escaped key names.
// Also reject a nonzero numeric literal rounded to zero, as the Apple client does.
function checkJSON(text, value) {
  const numeric = /\s*(-?[\d.]+)(?:[Ee][+-]?\d+)?/y;
  let quoted = false, count = 0;
  for (let i = 0; i < text.length; ++i) {
    if (quoted && text[i] === '\\') ++i;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && ':,['.includes(text[i])) {
      if (text[i] === ':') ++count;
      numeric.lastIndex = i + 1;
      const token = numeric.exec(text);
      if (token && Number(token[0]) === 0 && /[1-9]/.test(token[1]))
        throw new Error('A project value is too small to represent.');
    }
  }
  function members(x) {
    if (!x || typeof x !== 'object') return 0;
    let n = Array.isArray(x) ? 0 : Object.keys(x).length;
    for (const item of Object.values(x)) n += members(item);
    return n;
  }
  requireValid(count === members(value), 'Duplicate project fields.');
}

function validate(m, limit) {
  const top = ['format','version','name','rate','active','dryGain','controls','fxBypass','layers','sources'];
  if (m?.version === 2) {
    top.push('tempo');
    checkedTempo(m.tempo);
  }
  const ref = m && Object.hasOwn(m, 'reference');
  fields(m, ref ? [...top,'reference'] : top);
  requireValid(m.format === 'effbandlab.project' && [1,2].includes(m.version), 'Unsupported project version.');
  requireValid(validName(m.name) && rate(m.rate) && within(m.dryGain, -20, 20) && flag(m.fxBypass));
  requireValid(list(m.layers, 1, 8) && list(m.sources, 1, 9) && integer(m.active, 0, m.layers.length - 1));
  // Reuse precisely the same profile, effect and opcode validation as presets.
  const master = restorePreset(m.controls);
  m.controls = {...m.controls, ...(master.settings.fx ? {fx:master.settings.fx} : {})};
  let size = 0;
  for (const source of m.sources) {
    fields(source, ['frames','sampleRate','channels','crc32']);
    requireValid(rate(source.sampleRate) && integer(source.channels, 1, 2) && integer(source.crc32, 0, 0xffffffff));
    requireValid(integer(source.frames, 1, limit), tooLong);
    size += audioSize(source);
  }
  const used = new Set();
  let distinct = 0;
  for (const layer of m.layers) {
    fields(layer, ['source','name','offset','trimStart','trimEnd','gainDb','pan','muted','solo','fx','fxBypass']);
    requireValid(integer(layer.source, 0, m.sources.length - 1) && validName(layer.name));
    requireValid(within(layer.gainDb, -60, 12) && within(layer.pan, -1, 1) &&
      flag(layer.muted) && flag(layer.solo) && flag(layer.fxBypass) && list(layer.fx, 0, 20));
    layer.fx = layer.fx.length ? restorePreset({...m.controls, fx:layer.fx}).settings.fx : [];
    const source = m.sources[layer.source];
    requireValid([layer.offset, layer.trimStart, layer.trimEnd].every(x => integer(x, 0, limit)));
    const frames = source.frames - layer.trimStart - layer.trimEnd;
    requireValid(frames > 0, 'A layer has no audio after trimming.');
    requireValid(layer.offset + Math.max(1, Math.round(frames * (m.rate / source.sampleRate))) <= limit, tooLong);
    if (!used.has(layer.source)) distinct += source.frames;
    requireValid(distinct <= 2 * limit, tooLong);
    used.add(layer.source);
  }
  if (ref) {
    fields(m.reference, ['source','name']);
    requireValid(integer(m.reference.source, 0, m.sources.length - 1) && validName(m.reference.name));
    used.add(m.reference.source);
  }
  requireValid(used.size === m.sources.length, 'Unreferenced project audio.');
  return size;
}

// Capture mutable controls before the first asynchronous read. Channel views
// are immutable throughout the mixer, sampler and history. Their identity is
// sufficient even if a title or another piece of track metadata changes.
function snapshotOf({project, active, controls, fxBypass, dryGain, reference, tempo = defaultTempo}) {
  requireValid(list(project?.items, 1, 8), 'Choose a project with one to eight layers.');
  const tracks = [], sources = [];
  function add(track) {
    const {left, right, channels, sampleRate} = track;
    requireValid(left instanceof Float32Array && (channels === 1 ||
      (channels === 2 && right instanceof Float32Array && right.length === left.length)),
      'Each source needs mono or stereo floating-point audio.');
    const index = tracks.findIndex(t => t.left === left && t.channels === channels &&
      (channels === 1 || t.right === right) && t.sampleRate === sampleRate);
    if (index >= 0) return index;
    tracks.push({left, right, channels, sampleRate});
    return sources.push({frames:left.length, sampleRate, channels, crc32:0}) - 1;
  }
  function frames(seconds, sampleRate) {
    requireValid(Number.isFinite(seconds) && seconds >= 0, 'Invalid layer timing.');
    return Math.round(seconds * sampleRate);
  }
  const layers = project.items.map(({track, name, offset, trimStart, trimEnd, gainDb, pan,
    muted, solo, fx = [], fxBypass = false}, i) => ({
    source:add(track), name:title(name ?? track.title, 'Layer ' + (i + 1)), offset:frames(offset, project.rate),
    trimStart:frames(trimStart, track.sampleRate), trimEnd:frames(trimEnd, track.sampleRate),
    gainDb, pan, muted, solo, fx, fxBypass
  }));
  const manifest = {format:'effbandlab.project', version:1, name:title(project.name, 'Untitled'), rate:project.rate,
    active, dryGain, controls, fxBypass, layers, sources};
  // Keep the exact v1 representation for a session using the default grid.
  const grid = checkedTempo(tempo);
  if (grid !== defaultTempo) { manifest.version = 2; manifest.tempo = grid; }
  if (reference != null) manifest.reference = {source:add(reference), name:title(reference.title, 'Reference')};
  return {manifest, tracks};
}

function headerFor(manifest) {
  const bytes = utf8.encode(JSON.stringify(manifest));
  requireValid(bytes.length <= maxManifest, 'Project settings exceed 512 KiB.');
  const header = new Uint8Array(prefix), fields = new DataView(header.buffer);
  header.set(signature);
  fields.setUint32(8, bytes.length, true);
  fields.setUint32(12, crc(bytes), true);
  return new Blob([header, bytes], {type:mime});
}

function check(signal) {
  if (signal?.aborted) throw new DOMException('Project operation cancelled.', 'AbortError');
}
function progress(total, {signal, onProgress}) {
  let done = 0, last = performance.now();
  onProgress?.(0);
  check(signal);
  return async n => {
    done += n;
    check(signal);
    onProgress?.(done / total);
    check(signal);
    if (done < total && performance.now() - last >= 8) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
      last = performance.now();
      check(signal);
    }
  };
}

async function read(blob, start, length, signal) {
  const bytes = new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
  check(signal);
  requireValid(bytes.length === length, damaged);
  return bytes;
}
function finite(samples) {
  for (let i = 0; i < samples.length; ++i) {
    if (!Number.isFinite(samples[i])) throw new Error('Project audio contains an invalid sample.');
  }
}
function swap(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < bytes.length; i += 4) view.setUint32(i, view.getUint32(i), true);
}

export function createProjectCodec(frameLimit) {
  requireValid(integer(frameLimit, 1, 345600000), 'Invalid project frame limit.');
  // Keep no audio alive after both the current project and history release
  // their channel arrays. A stereo edit can replace just one of its planes.
  const mono = new WeakMap(), stereo = new WeakMap();
  function cached({left, right, channels}) {
    return channels === 1 ? mono.get(left) : stereo.get(left)?.get(right);
  }
  function remember(track, blob, crc32) {
    // Two asynchronous saves can finish the same source concurrently.
    const existing = cached(track);
    if (existing) return existing.blob;
    const {left, right, channels} = track;
    if (channels === 1) mono.set(left, {blob, crc32});
    else {
      if (!stereo.has(left)) stereo.set(left, new WeakMap());
      stereo.get(left).set(right, {blob, crc32});
    }
    return blob;
  }
  function media(track) { return track && cached(track)?.blob; }

  async function pack(snapshot, options = {}) {
    check(options.signal);
    const {manifest, tracks} = snapshotOf(snapshot);
    const advance = progress(validate(manifest, frameLimit), options);
    const audio = [];
    for (const [i, source] of manifest.sources.entries()) {
      const {left, right} = tracks[i];
      const saved = cached(tracks[i]);
      if (saved) {
        source.crc32 = saved.crc32;
        audio.push(saved.blob);
        await advance(saved.blob.size);
        continue;
      }
      // Create small immutable Blob parts as we go. A final Blob concatenates
      // their backing stores without requiring a whole-project ArrayBuffer.
      const parts = [];
      for (const channel of source.channels === 2 ? [left, right] : [left]) {
        for (let first = 0; first < source.frames; first += chunk) {
          const samples = channel.subarray(first, first + chunk);
          finite(samples);
          let bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
          if (!littleEndian) { bytes = bytes.slice(); swap(bytes); }
          source.crc32 = crc(bytes, source.crc32);
          parts.push(new Blob([bytes]));
          await advance(bytes.length);
        }
      }
      const blob = new Blob(parts);
      requireValid(blob.size === audioSize(source), damaged);
      audio.push(remember(tracks[i], blob, source.crc32));
    }
    check(options.signal);
    return {header:headerFor(manifest), audio};
  }

  async function encode(snapshot, options = {}) {
    const {header, audio} = await pack(snapshot, options);
    check(options.signal);
    return new Blob([header, ...audio], {type:mime});
  }

  async function decode(blob, options = {}) {
    const {signal} = options;
    check(signal);
    requireValid(typeof blob?.slice === 'function' && integer(blob.size, prefix + 1, prefix + maxManifest + 24 * frameLimit),
      'Choose an EffBandLab project that fits on this device.');
    const head = await read(blob, 0, prefix, signal);
    requireValid(signature.every((x, i) => x === head[i]), 'Choose an EffBandLab project (.eblproj).');
    const view = new DataView(head.buffer), length = view.getUint32(8, true);
    requireValid(integer(length, 1, maxManifest) && prefix + length <= blob.size, damaged);
    const bytes = await read(blob, prefix, length, signal);
    requireValid(crc(bytes) === view.getUint32(12, true), damaged);
    let text, m;
    try {
      text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
      m = JSON.parse(text);
    } catch { throw new Error('The project settings are unreadable.'); }
    const size = validate(m, frameLimit);
    checkJSON(text, m);
    let pos = prefix + length;
    requireValid(pos + size === blob.size, damaged);
    const advance = progress(size, options);
    const tracks = [];
    for (const [i, source] of m.sources.entries()) {
      const {frames, channels, sampleRate} = source;
      const left = new Float32Array(frames), right = channels === 1 ? left : new Float32Array(frames);
      let crc32 = 0;
      for (const channel of channels === 1 ? [left] : [left, right]) {
        for (let first = 0; first < frames; first += chunk) {
          const n = 4 * Math.min(chunk, frames - first);
          const block = await read(blob, pos, n, signal);
          crc32 = crc(block, crc32);
          if (!littleEndian) swap(block);
          const samples = new Float32Array(block.buffer);
          finite(samples);
          channel.set(samples, first);
          pos += n;
          await advance(n);
        }
      }
      requireValid(crc32 === source.crc32, damaged);
      const title = m.layers.find(layer => layer.source === i)?.name ?? m.reference.name;
      const track = {left, right, channels, sampleRate, title};
      // Keep slices of an in-memory recovery Blob, but never make the next
      // save dependent on a File that could be moved or deleted after import.
      if (blob.constructor === Blob) remember(track, blob.slice(pos - audioSize(source), pos), crc32);
      tracks.push(track);
    }
    check(signal);
    const items = m.layers.map(({source, offset, trimStart, trimEnd, ...layer}) => {
      const track = tracks[source];
      return {...layer, track, offset:offset / m.rate,
        trimStart:trimStart / track.sampleRate, trimEnd:trimEnd / track.sampleRate};
    });
    const {name, rate, active, controls, fxBypass, dryGain} = m;
    const snapshot = {project:{name, rate, items}, active, controls, fxBypass, dryGain};
    if (m.version === 2) snapshot.tempo = checkedTempo(m.tempo);
    if (m.reference) snapshot.reference = {...tracks[m.reference.source], title:m.reference.name};
    // Only expose source identities after the entire file passed validation.
    // IndexedDB can map verified slices back to its existing object keys.
    if (options.onSource) tracks.forEach((track, index) => options.onSource(track, index));
    return snapshot;
  }
  return {pack, encode, decode, media};
}
