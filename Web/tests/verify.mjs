// Run with node Web/tests/verify.mjs. No network, music or external fixtures.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Worker as NodeWorker } from 'node:worker_threads';
import { createRuntime } from '../engine/runtime.js';
import { createMasteringEngine, encodeWav } from '../engine/index.js';
import { decodeWav } from '../engine/wav-reader.js';
import { verifyWav } from './wav-reader.mjs';
import { verifyAiff } from './aiff-reader.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const core = join(root, 'Sources/EffBandLabCore');
const scratch = mkdtempSync(join(tmpdir(), 'effbandlab-compare-'));
const binary = join(scratch, 'native');
const wasm = new URL('../engine/effbandlab.wasm', import.meta.url);
const bytes = readFileSync(wasm);
const freqs = [20, 55, 120, 500, 875, 2200, 6700, 11250, 17000, 22000];

// Use the public browser API and transfers, substituting only the script host
// and a local file read for the browser's HTTP response.
globalThis.fetch = async url => {
  assert.equal(url.href, wasm.href, 'Only the local WASM module should be fetched');
  return new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } });
};
globalThis.Worker = class {
  constructor(url, {type}) {
    assert.equal(type, 'module');
    this.thread = new NodeWorker(new URL('./worker-host.mjs', import.meta.url), {workerData: url.href});
    this.thread.on('message', data => this.onmessage?.({data}));
    this.thread.on('messageerror', error => this.onmessageerror?.(error));
    this.thread.on('error', error => this.onerror?.(error));
  }
  postMessage(...args) { this.thread.postMessage(...args); }
  terminate() { this.thread.terminate(); }
};

function run(program, args, input) {
  const result = spawnSync(program, args.map(String), { input, cwd: scratch, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(program + ' exited with ' + result.status + '\n' + result.stderr);
  return result.stdout;
}
function buildNative() {
  const units = ['analysis', 'audio', 'capi', 'engine', 'flac_reader', 'flac_writer', 'match',
    'm4a_metadata', 'mp3_metadata', 'player', 'profiles'];
  run(process.env.CXX || 'clang++', [
    '-std=c++20', '-O3', '-I' + join(core, 'include'), '-I' + join(core, 'src'),
    join(root, 'Web/tests/native.cpp'), ...units.map(unit => join(core, 'src', unit + '.cpp')),
    '-o', binary
  ]);
}
function native(audio, settings, ref, amount, exportFiles) {
  const s = settings;
  const data = [audio.left, audio.right, ...(ref ? [ref.left, ref.right] : [])];
  const info = JSON.parse(run(binary, [
    audio.left.length, audio.sampleRate, s.profile, s.intensity, s.auto_gain, s.input_gain_db,
    s.ceiling_db, s.low_db, s.mid_db, s.high_db, s.eq_bypass, s.bypass,
    ref?.left.length ?? 0, ref?.sampleRate ?? 0, amount, Number(exportFiles)
  ], Buffer.concat(data.map(a => Buffer.from(a.buffer, a.byteOffset, a.byteLength)))));
  const raw = readFileSync(join(scratch, 'result.f32'));
  assert.equal(raw.length, audio.left.length * 8);
  info.output = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  return info;
}

// Nonmusical, deterministic test input with noise, asymmetric transients,
// near-Nyquist energy, low-frequency motion and quiet sections.
function signal(sampleRate, n, seed = 17) {
  const left = new Float32Array(n), right = new Float32Array(n);
  function noise() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed / 2147483648;
  }
  for (let i = 0; i < n; ++i) {
    const t = i / sampleRate, amplitude = 0.12 + 0.11 * Math.cos(2.3 * t);
    left[i] = amplitude * (Math.sin(2 * Math.PI * 71 * t) + noise() * 0.7);
    right[i] = amplitude * (Math.sin(Math.PI * 0.913 * i) * 0.6 + noise());
    if (i % 9721 === 4) right[i] += 0.85;
    if (i % 14351 === 77) left[i] -= 0.89;
  }
  left[n - 1] = 0.953125;
  return { left, right, sampleRate };
}

const maxima = { sample: 0, meter: 0, curve: 0, match: 0, spectrum: 0 };
let channelsCompared = 0, renders = 0, references = 0, different = 0;
function check(field, actual, expected, label) {
  const delta = Math.abs(actual - expected);
  assert(Number.isFinite(delta), label + ' must be finite');
  maxima[field] = Math.max(maxima[field], delta);
}
function vector(field, actual, expected, label) {
  assert.equal(actual.length, expected.length);
  actual.forEach((v, i) => check(field, v, expected[i], label + '[' + i + ']'));
}
function meters(got, expected, tag) {
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'spectrum_db') vector('spectrum', got[key], value, tag + '.' + key);
    else check('meter', got[key], value, tag + '.' + key);
  }
}
function checkProgress(progress) {
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert(progress.every((p, i) => !i || progress[i - 1] <= p));
}
async function compare(engine, profile, scenario) {
  const { rate, n, intensity, ref, exportFiles = false, ...options } = scenario;
  const audio = signal(rate, n, 29 + profile);
  const settings = { ...engine.defaults, profile, intensity, ...options };
  const amount = 0.73;
  const expected = native(audio, settings, ref, amount, exportFiles);
  assert.deepEqual(engine.profiles[profile], {
    name: expected.name, blurb: expected.blurb, hasReference: expected.hasReference
  });
  const source = await engine.load(audio);
  assert.equal(audio.left.length, n, 'Loading must not detach the original buffers');
  check('meter', source.autoGainDb, expected.autoGainDb, 'auto gain');
  meters(source.stats, expected.source, 'source');
  if (ref) {
    const progress = [];
    const matched = await engine.match(ref, amount, settings, p => progress.push(p));
    checkProgress(progress);
    assert.equal(matched.match_enabled, 1);
    vector('match', matched.match_gains_db, expected.match_gains_db, 'match');
    for (const key of ['match_trim_db', 'match_width'])
      check('match', matched[key], expected[key], key);
    Object.assign(settings, matched);
    ++references;
  }
  vector('curve', engine.curve(settings, rate, freqs), expected.curve, 'EQ');
  const progress = [];
  const output = await engine.render(settings, p => progress.push(p));
  checkProgress(progress);
  assert.equal(output.sampleRate, rate);
  assert.equal(output.left.length, n);
  assert.equal(output.right.length, n);
  if (!settings.bypass)
    assert(output.stats.true_peak_db <= settings.ceiling_db + 0.00001, 'Ceiling exceeded');
  meters(output.stats, expected.out, 'master');
  for (const [ch, values] of [output.left, output.right].entries()) {
    for (let i = 0; i < n; ++i) {
      const delta = Math.abs(values[i] - expected.output[n * ch + i]);
      if (delta !== 0) ++different;
      if (!Number.isFinite(delta)) throw new Error('Nonfinite rendered output');
      maxima.sample = Math.max(maxima.sample, delta);
    }
    channelsCompared += n;
  }
  if (exportFiles) {
    const encoderProgress = [], decoderProgress = [];
    const lossless = await engine.encodeFlac(audio, p => encoderProgress.push(p));
    checkProgress(encoderProgress);
    assert.equal(lossless.type, 'audio/flac');
    const flac = Buffer.from(await lossless.arrayBuffer());
    assert(flac.equals(readFileSync(join(scratch, 'native.flac'))), 'FLAC bytes differ from native');
    const decoded = await engine.decodeFlac(lossless, n, p => decoderProgress.push(p));
    checkProgress(decoderProgress);
    assert.equal(decoded.channels, 2);
    assert.equal(decoded.sampleRate, rate);
    assert.equal(decoded.left.length, n);
    const pcm = readFileSync(join(scratch, '24.wav')).subarray(44);
    for (let i = 0; i < n; ++i) {
      assert.equal(decoded.left[i], pcm.readIntLE(6 * i, 3) / 8388608);
      assert.equal(decoded.right[i], pcm.readIntLE(6 * i + 3, 3) / 8388608);
    }
    await assert.rejects(engine.decodeFlac(flac, n - 1), /limit/);
    await assert.rejects(engine.decodeFlac(flac.subarray(0, -1)), /FLAC/);
    flac[flac.length - 1] ^= 1;
    await assert.rejects(engine.decodeFlac(flac), /checksum/);
    flac[flac.length - 1] ^= 1;
    // A bad file must leave the current source and the next decode usable.
    assert.deepEqual((await engine.render({bypass: 1})).left, audio.left);
    assert.deepEqual((await engine.decodeFlac(flac)).left, decoded.left);
    for (const bits of [16, 24, 32]) {
      const wav = encodeWav(audio, bits);
      assert.equal(wav.type, 'audio/wav');
      const got = Buffer.from(await wav.arrayBuffer());
      const want = readFileSync(join(scratch, bits + '.wav'));
      assert(got.equals(want), bits + '-bit WAV bytes differ from native');
      const unpacked = decodeWav(got, n);
      assert.equal(unpacked.sampleRate, rate);
      assert.equal(unpacked.channels, 2);
      const waveEncodeProgress = [], waveDecodeProgress = [];
      const workerWav = await engine.encodeWav(audio, bits, p => waveEncodeProgress.push(p));
      checkProgress(waveEncodeProgress);
      assert(Buffer.from(await workerWav.arrayBuffer()).equals(want), 'Worker WAV bytes differ from native');
      const workerPCM = await engine.decodePcm(workerWav, n, p => waveDecodeProgress.push(p));
      checkProgress(waveDecodeProgress);
      assert.deepEqual(workerPCM, unpacked);
      if (bits === 16) {
        for (let i = 0; i < n; ++i) {
          assert.equal(unpacked.left[i], want.readInt16LE(44 + 4 * i) / 32768);
          assert.equal(unpacked.right[i], want.readInt16LE(46 + 4 * i) / 32768);
        }
      } else {
        const original = bits === 24 ? decoded : audio;
        assert.deepEqual(unpacked.left, original.left);
        assert.deepEqual(unpacked.right, original.right);
      }
    }
  }
  ++renders;
}
async function edges(engine) {
  await assert.rejects(engine.render(), /Load/);
  await assert.rejects(engine.encodeWav(signal(48000, 2), 20), /Choose/);
  await assert.rejects(engine.decodePcm(new Blob([])), /nonempty/);
  await assert.rejects(engine.decodePcm(new Blob(['test'])), /WAV/);
  await assert.rejects(engine.decodePcm(new Blob(['FORM'])), /AIFF/);
  await assert.rejects(engine.decodePcm(new Blob(['RIFF']), 0), /limit/);
  await assert.rejects(engine.decodePcm(encodeWav(signal(48000, 7)), 6), /limit/);
  await assert.rejects(engine.encodeFlac(signal(44100.5, 10)), /whole-number/);
  const tiny = await engine.encodeFlac(signal(8000, 1));
  const tinyBuffer = await tiny.arrayBuffer();
  assert.equal(Buffer.from(tinyBuffer).subarray(0, 4).toString(), 'fLaC');
  assert.equal((await engine.decodeFlac(tinyBuffer, 1)).left.length, 1);
  assert(tinyBuffer.byteLength > 42);
  await assert.rejects(engine.decodeFlac(tinyBuffer, 0), /limit/);
  await assert.rejects(engine.decodeFlac(new Uint8Array([1, 2, 3, 4])), /FLAC/);
  await assert.rejects(engine.match(signal(44100, 5)), /Load/);
  await assert.rejects(engine.load(signal(1000, 10)), /rate/);
  await assert.rejects(engine.load({...signal(48000, 10), numberOfChannels: 6}), /stereo/);
  await assert.rejects(engine.load({ left: new Float32Array(), sampleRate: 44100 }), /nonempty/);
  await assert.rejects(engine.load({ ...signal(48000, 15), right: new Float32Array(12) }), /equal/);
  assert.throws(() => encodeWav(signal(44100, 1), 8), /bits/);
  assert.throws(() => engine.curve({}, 48000, [-1]), /frequencies/);
  const long = engine.curve({}, 48000, Array(4101).fill(1000));
  assert(long.every(x => x === long[0] && Number.isFinite(x)));
  const mono = new Float32Array([NaN, Infinity, -Infinity, -100, 100, -0.97, 0.5]);
  await engine.load({left: mono, sampleRate: 48000});
  const safe = await engine.render({bypass: true});
  assert.deepEqual(safe.left, new Float32Array([0, 0, 0, -64, 64, -0.97, 0.5]));
  assert.deepEqual(safe.right, safe.left);
  await assert.rejects(engine.match({left: mono, sampleRate: 48000}, 1), /three seconds/);
  const silent = {left: new Float32Array(33075), sampleRate: 11025};
  const empty = await engine.load(silent);
  assert.equal(empty.stats.lufs_integrated, -120);
  await assert.rejects(engine.match(silent), /silent/);
  const input = signal(44100, 50237);
  await engine.load(input);
  const active = engine.render({profile: 6});
  const dropped = assert.rejects(engine.render({profile: 2}), {name: 'AbortError'});
  const settings = {bypass: true};
  const latest = engine.render(settings);
  settings.bypass = false;
  await Promise.all([active, dropped]);
  assert.deepEqual((await latest).left, input.left);
  const blocker = engine.render({profile: 7});
  const staleMatch = assert.rejects(engine.match(input), {name: 'AbortError'});
  const activeMatch = assert.rejects(engine.match(input), /three seconds/);
  await Promise.all([blocker, staleMatch, activeMatch]);
  const first = engine.render({profile: 6});
  const stale = assert.rejects(engine.render({profile: 4}), {name: 'AbortError'});
  const reloaded = engine.load({left: mono, sampleRate: 44100});
  await Promise.all([first, stale, reloaded]);
  assert.deepEqual((await engine.render({bypass: 1})).left, safe.left);
  const playing = engine.render({profile: 7});
  const superseded = assert.rejects(engine.render({profile: 3}), {name: 'AbortError'});
  await Promise.all([playing,superseded,engine.unload()]);
  await assert.rejects(engine.render(), /Load a track/);
  await assert.rejects(engine.match(input), /Load a track/);
  await engine.load(input);
  assert.deepEqual((await engine.render({bypass: 1})).left,input.left);
  console.log('Unloading clears queued work and the active source. A new source renders normally.');
}
async function conversionChecks(engine) {
  const progress = [];
  const runtime = createRuntime(new WebAssembly.Module(bytes), p => progress.push(p));
  const settings = {...engine.defaults, profile: 3, intensity: 87, high_db: -1.4, ceiling_db: -2.5};
  let maximum = 0, samples = 0, fixtures = 0;
  for (const [rate, frames] of [[8000, 3001], [22050, 5633], [32000, 32769], [44100, 9371],
    [48000, 12345], [88200, 19987], [96000, 147457], [192000, 23097], [384000, 9001]]) {
    const audio = signal(rate, frames, 5487);
    const target = 48000, count = Math.max(1, Math.round(frames * (target / rate)));
    run(binary, ['--converted', frames, rate, target],
      Buffer.concat([Buffer.from(audio.left.buffer), Buffer.from(audio.right.buffer)]));
    const raw = readFileSync(join(scratch, 'converted.f32'));
    assert.equal(raw.length, count * 8);
    runtime.load(audio);
    assert.throws(() => runtime.renderConverted(settings, target, count - 1), /frame limit/);
    progress.length = 0;
    const output = runtime.renderConverted(settings, target, count);
    checkProgress(progress);
    assert.equal(output.sampleRate, target);
    for (const [index, data] of [output.left, output.right].entries()) {
      assert.equal(data.length, count);
      for (let i = 0; i < count; ++i) {
        maximum = Math.max(maximum, Math.abs(data[i] - raw.readFloatLE(4 * (index * count + i))));
        ++samples;
      }
    }
    assert.deepEqual(runtime.render({bypass:1}).left, audio.left);
    ++fixtures;
  }
  assert(maximum <= 1e-6, 'Resampled PCM differs from Apple engine');
  const high = signal(96000, 123457);
  await engine.load(high);
  const conversion = {rate:48000, frameLimit:100000, settings};
  const results = [];
  await assert.rejects(engine.encodeCompressed(high, 'mp3'), /rate/);
  await assert.rejects(engine.encodeCompressed(high, 'invalid'), /MP3/);
  await assert.rejects(engine.encodeCompressed(high, 'mp3', null, {
    conversion: {...conversion, frameLimit: 100}
  }), /frame limit/);
  const mp3 = await engine.encodeCompressed(high, 'mp3', f => results.push(f), {conversion});
  checkProgress(results);
  assert.equal(mp3.type, 'audio/mpeg');
  const controller = new AbortController();
  const encode = engine.encodeCompressed(high, 'aac', null, {signal:controller.signal});
  controller.abort();
  await assert.rejects(encode, {name: 'AbortError'});
  await assert.rejects(engine.encodeCompressed(high, 'aac', null, {signal:controller.signal}), {name: 'AbortError'});
  assert.deepEqual((await engine.render({bypass:1})).right, high.right);
  console.log('Converted master parity: ' + fixtures + ' source rates, ' + samples +
    ' samples, maximum absolute error ' + maximum + '. Worker cancellation and format limits passed.');
}

function memoryReuse() {
  const rt = createRuntime(new WebAssembly.Module(bytes));
  const source = signal(22050, 69341), ref = signal(24000, 75213, 184);
  function use() {
    rt.load(source);
    const params = rt.match(ref, 0.6, {profile: 0});
    rt.render(params);
    rt.load(signal(8000, 1));
    rt.render({profile: 3});
  }
  use();
  const plateau = rt.memoryBytes();
  assert(plateau > 2097152, 'Exercise WASM memory growth');
  for (let i = 0; i < 12; ++i) use();
  assert.equal(rt.memoryBytes(), plateau, 'WASM allocation grows across repeated loads');
  console.log('Memory reuse passed at ' + plateau + ' bytes after 12 repeated load/match/render cycles.');
}
let engine;
try {
  buildNative();
  verifyWav(input => JSON.parse(run(binary, ['--wav'], input)));
  verifyAiff(scratch);
  engine = await createMasteringEngine();
  await edges(engine);
  await conversionChecks(engine);
  const reference = signal(48000, 150729, 7267);
  for (let profile = 0; profile < engine.profiles.length; ++profile) {
    for (const scenario of [
      {rate: 8000, n: 4097, intensity: 0, eq_bypass: 1, ceiling_db: -6},
      {rate: 11025, n: 33075, intensity: 21.25, low_db: 6, high_db: -3.5, ceiling_db: -0.1},
      {rate: 44100, n: 192471, intensity: 50, exportFiles: profile === 0},
      {rate: 48000, n: 31873, intensity: 100, auto_gain: 0, input_gain_db: 12, ceiling_db: -2},
      {rate: 96000, n: 50007, intensity: 79.5, mid_db: -3, low_db: 2.5, high_db: -5},
      {rate: 192000, n: 17391, intensity: 12, auto_gain: 0, input_gain_db: -18},
      {rate: 384000, n: 9167, intensity: 100, ceiling_db: 0},
      {rate: 44100, n: 138807, intensity: 62, mid_db: 2, ref: reference},
      {rate: 48000, n: 1, intensity: 75}
    ]) await compare(engine, profile, scenario);
  }
  await compare(engine, 0, {rate: 48000, n: 23405, intensity: 50, bypass: 1});
  console.log(JSON.stringify({renders, references, channelsCompared, different, maxima}, null, 2));
  assert(maxima.sample <= 0.000001, 'PCM delta > 1e-6 full scale');
  assert(maxima.meter <= 0.0001, 'Meter delta > 1e-4');
  assert(maxima.spectrum <= 0.001, 'Spectral delta > 0.001 dB');
  assert(maxima.curve <= 0.000001, 'EQ delta > 1e-6 dB');
  assert(maxima.match <= 0.0001, 'Reference delta > 1e-4');
  memoryReuse();
  const stopped = assert.rejects(engine.render(), {name: 'AbortError'});
  engine.dispose();
  await stopped;
  await assert.rejects(engine.render(), /closed/);
  console.log('Passed worker, queue, bypass, matching, native PCM, meters, EQ and byte-exact WAV and FLAC export, FLAC import and corruption checks.');
} finally {
  engine?.dispose();
  rmSync(scratch, {recursive: true, force: true});
}
