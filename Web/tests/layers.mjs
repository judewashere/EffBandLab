import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { createMasteringEngine } from '../engine/index.js';
import { createRuntime } from '../engine/runtime.js';
import { layerBlock } from '../engine/layers.js';
import { decodeWav } from '../engine/wav-reader.js';

const wasm = new URL('../engine/effbandlab.wasm', import.meta.url);
const bytes = readFileSync(wasm);
const largestTransfers = [];
const requests = [];
globalThis.fetch = async url => {
  assert.equal(url.href, wasm.href);
  return new Response(bytes);
};
globalThis.Worker = class {
  constructor(url, {type}) {
    assert.equal(type, 'module');
    this.thread = new Worker(new URL('worker-host.mjs', import.meta.url), {workerData: url.href, execArgv: []});
    this.thread.on('message', data => {
      if (data.read) requests.push(data.read.index);
      this.onmessage({data});
    });
    this.thread.on('error', error => this.onerror(error));
  }
  postMessage(data, transfer) {
    if (data.op === 'samples') largestTransfers.push(transfer?.reduce((sum, b) => sum + b.byteLength, 0) || 0);
    this.thread.postMessage(data, transfer);
  }
  terminate() { this.thread.terminate(); }
};
function noise(sampleRate, frames, seed = 103) {
  const channel = () => Float32Array.from({length: frames}, () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed / 2 ** 34;
  });
  return {left: channel(), right: channel(), sampleRate, channels: 2};
}
const gain = {slug: 'gain', bypass: false, values: [1, -6, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]};
const delay = {slug: 'echo', bypass: false, values: [9, 100, 100, .5, 0, 0, 0, 1, 0, 0, .4, 1]};

// Compile a tiny independent driver against the native public API. Only the
// compiler output goes to a private temporary directory. PCM goes over pipes.
const nativeProgram = `
#include "effbandlab.h"
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <vector>
using Audio = std::unique_ptr<ebl_audio, decltype(&ebl_audio_free)>;
Audio readTrack(int n, double rate) {
  std::vector<float> l(n), r(n);
  if (std::fread(l.data(), sizeof(float), n, stdin) != size_t(n) ||
      std::fread(r.data(), sizeof(float), n, stdin) != size_t(n)) std::exit(2);
  return Audio(ebl_audio_create(l.data(), r.data(), n, rate), ebl_audio_free);
}
int main(int argc, char **argv) {
  if (argc != 8) return 1;
  const int n = std::atoi(argv[1]), count = std::atoi(argv[3]), refN = std::atoi(argv[5]);
  const double rate = std::atof(argv[2]), target = std::atof(argv[4]);
  auto source = readTrack(n, rate);
  std::vector<double> values(count * EBL_FX_STRIDE);
  if (std::fread(values.data(), sizeof(double), values.size(), stdin) != values.size()) return 3;
  if (!source || !ebl_fx_valid(values.data(), count)) return 4;
  Audio wet(ebl_apply_fx(source.get(), values.data(), count, nullptr, nullptr), ebl_audio_free);
  if (!wet) return 5;
  ebl_settings s;
  ebl_settings_default(&s);
  s.profile = 3; s.intensity = 67.25; s.low_db = 1.25; s.mid_db = -0.5; s.ceiling_db = -1.75;
  if (refN) {
    auto reference = readTrack(refN, std::atof(argv[6]));
    char err[512]{};
    if (ebl_match(wet.get(), reference.get(), &s, .63, err, sizeof(err))) {
      std::fputs(err, stderr);
      return 6;
    }
  }
  if (target != rate) wet.reset(ebl_audio_resample(wet.get(), target));
  if (!wet) return 7;
  if (std::atoi(argv[7])) wet.reset(ebl_render(wet.get(), &s, nullptr, nullptr));
  if (!wet) return 8;
  const size_t frames = ebl_audio_frames(wet.get());
  for (int i = 0; i < 2; ++i)
    if (std::fwrite(ebl_audio_channel(wet.get(),i), sizeof(float), frames, stdout) != frames) return 9;
  return 0;
}`;

function run(command, args, input) {
  const child = spawnSync(command, args.map(String), {input, maxBuffer: 16 << 20});
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(command + ' failed (' + child.status + ') ' + child.stderr);
  return child.stdout;
}
function buildOracle(scratch) {
  const core = fileURLToPath(new URL('../../Sources/EffBandLabCore', import.meta.url));
  const units = ['analysis', 'audio', 'capi', 'engine', 'flac_reader', 'flac_writer', 'match',
    'm4a_metadata', 'mp3_metadata', 'player', 'profiles'];
  const binary = join(scratch, 'oracle');
  run(process.env.CXX || 'clang++', ['-std=c++20', '-O2', '-I' + join(core, 'include'),
    ...units.map(unit => join(core, 'src', unit + '.cpp')), '-x', 'c++', '-', '-o', binary], nativeProgram);
  return (track, fx, {rate = track.sampleRate, ref, render = false} = {}) => {
    const rows = fx.filter(item => !item.bypass);
    const data = [track.left, track.right, Float64Array.from(rows.flatMap(item => item.values))];
    if (ref) data.push(ref.left, ref.right);
    const pcm = run(binary, [track.left.length, track.sampleRate, rows.length, rate,
      ref?.left.length ?? 0, ref?.sampleRate ?? 0, Number(render)],
      Buffer.concat(data.map(view => Buffer.from(view.buffer, view.byteOffset, view.byteLength))));
    const n = Math.max(1, Math.round(track.left.length * (rate / track.sampleRate)));
    assert.equal(pcm.length, n * 8);
    return {sampleRate: rate, left: new Float32Array(pcm.buffer, pcm.byteOffset, n),
      right: new Float32Array(pcm.buffer, pcm.byteOffset + 4 * n, n)};
  };
}

function compare(actual, expected, tolerance = 0) {
  assert.equal(actual.sampleRate, expected.sampleRate);
  let maximum = 0;
  for (const key of ['left', 'right']) {
    const a = actual[key], b = expected[key];
    assert(a instanceof Float32Array && a.length === b.length);
    for (let i = 0; i < a.length; ++i) maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
  }
  assert(maximum <= tolerance, 'PCM maximum error ' + maximum + ' exceeded ' + tolerance);
  return maximum;
}

async function progressCheck(callback) {
  const values = [];
  const result = await callback(p => values.push(p));
  assert(values.length >= 2 && values.at(-1) === 1);
  values.forEach((p, i) => assert(p >= 0 && p <= 1 && (!i || p >= values[i - 1])));
  return result;
}

async function timeline(engine) {
  const rate = 8000, step = 1 / rate;
  const track = {left: Float32Array.of(1, 2, 3, 4), right: Float32Array.of(-4, -3, -2, -1),
    sampleRate: rate, channels: 2};
  const mono = {left: Float32Array.of(.25, -.125), channels: 1, sampleRate: rate};
  const mix = layers => engine.mixLayers(layers, rate, 100);
  const result = await progressCheck(p => engine.mixLayers([
    {track, trimStart: step, trimEnd: step, offset: 2 * step, gainDb: 20 * Math.log10(2), pan: .5},
    {track: mono, offset: step, pan: -1},
    {track, muted: true, offset: 3 * step}
  ], rate, 7, p));
  assert.equal(result.channels, 2);
  assert.deepEqual([...result.left], [0, .25, 1.875, 3, 0, 0, 0]);
  assert.deepEqual([...result.right], [0, 0, -6, -4, 0, 0, 0]);
  const solo = await mix([{track}, {track: mono, solo: true}]);
  assert.deepEqual([...solo.left], [.25, -.125, 0, 0]);
  assert.deepEqual(solo.left, solo.right);
  assert.notEqual(solo.left.buffer, solo.right.buffer);
  const transfers = largestTransfers.length;
  for (const layers of [[{track, muted: true}], [{track: mono, muted: true, solo: true}, {track}]]) {
    const silent = await mix(layers);
    assert.deepEqual(silent.left, new Float32Array(4));
    assert.deepEqual(silent.right, silent.left);
  }
  assert.equal(largestTransfers.length, transfers);
  const tiny = Math.pow(2, -16);
  const precise = await mix([2 ** 20, tiny, -(2 ** 20)].map(sample =>
    ({track: {...mono, left: Float32Array.of(sample)}})));
  assert.equal(precise.left[0], tiny, 'Round only once after summing');
  const unusual = await mix([{track: {...mono, left: Float32Array.of(Infinity, NaN, -Infinity, 128)}}]);
  assert.deepEqual([...unusual.right], [0, 0, 0, 128]);

  const n = layerBlock * 2 + 29;
  const wide = noise(48000, n);
  const original = structuredClone(wide);
  const layers = Array.from({length: 8}, (_, i) => ({
    track: wide, gainDb: i * 3 - 12, pan: (i - 3) / 4,
    trimStart: (i * 53 + .25) / 48000, trimEnd: (i * 137 + .75) / 48000,
    offset: (i * 173 + .75) / 48000
  }));
  const entries = layers.map(layer => ({
    offset: Math.round(layer.offset * 48000), trim: Math.round(layer.trimStart * 48000),
    end: n - Math.round(layer.trimEnd * 48000), pan: layer.pan, amp: 10 ** (layer.gainDb / 20)
  }));
  const total = Math.max(...entries.map(e => e.offset + e.end - e.trim));
  const left = new Float64Array(total), right = new Float64Array(total);
  for (const e of entries) {
    const l = e.amp * Math.min(1, 1 - e.pan), r = e.amp * Math.min(1, 1 + e.pan);
    for (let i = e.trim; i < e.end; ++i) {
      left[e.offset + i - e.trim] += wide.left[i] * l;
      right[e.offset + i - e.trim] += wide.right[i] * r;
    }
  }
  const firstRead = requests.length;
  const actual = await progressCheck(p => engine.mixLayers(layers, 48000, total, p));
  assert.deepEqual(requests.slice(firstRead, firstRead + 16), [0,1,2,3,4,5,6,7,0,1,2,3,4,5,6,7]);
  compare(actual, {sampleRate: 48000, left: new Float32Array(left), right: new Float32Array(right)});
  compare(wide, original);
  assert.equal(Math.max(...largestTransfers), 1024 ** 2);
  assert.equal(track.left.length, 4);
  assert.equal(mono.left.length, 2);
  console.log('Trim, offset, pan, mute/solo, stereo headroom and eight overlapping clips passed exactly.');
}

async function limits(engine) {
  const track = noise(44100, 8001);
  const mix = item => engine.mixLayers([{track, ...item}], 44100, 8001);
  for (const item of [{muted: 1}, {solo: 'yes'}, {pan: -1.001}, {gainDb: 60.1}, {gainDb: NaN},
    {offset: -1}, {offset: Infinity}, {trimStart: NaN}, {trimEnd: -1}, {trimStart: 1}, {trimEnd: 1},
    {track: {...track, channels: 3}}, {track: {...track, right: null}}, {track: {...track, sampleRate: 7999}},
    {track: {...track, left: new Float32Array(0)}}, {track: {...track, right: track.right.subarray(1)}},
    {offset: 1 / 44100, muted: true}, {offset: 1e300}, {fx: [{values: [1]}]}])
    await assert.rejects(mix(item));
  for (const items of [null, [], new Array(1), Array(9).fill({track})])
    await assert.rejects(engine.mixLayers(items, 44100));
  await assert.rejects(engine.mixLayers([{track}], 384001));
  await assert.rejects(engine.mixLayers([{track}], 44100, NaN));
  await assert.rejects(engine.mixLayers([{track}], 48000, 8001), /frame limit/);
  await assert.rejects(mix({track: {...track, left: track.left.slice().fill(3e38)}, gainDb: 60}), /floating/);
  for (const fx of [{}, Array(21).fill(gain), [null], [{bypass: 1}], [{values: [1, 2]}],
    [{values: Array(12).fill(NaN)}], [{values: Array(12).fill('0')}], [{values: Array(12).fill(0)}],
    [{values: [1, 38, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]}]]) {
    await assert.rejects(engine.applyFx(track, fx));
    await assert.rejects(mix({fx}));
  }
  const bypass = [{...gain, bypass: true}];
  for (const fx of [undefined, null, [], bypass]) {
    const output = await progressCheck(p => engine.applyFx(track, fx, p));
    compare(output, track);
    assert.notEqual(output.left.buffer, track.left.buffer);
    assert.equal(output.channels, 2);
  }
  compare(await mix({}), track);
  console.log('Malformed inputs, overflow, limits, 20-stage cap, bypass and recovery passed.');
}

// One valid row for each native opcode. Test individually so a downstream
// gate or limiter cannot hide a mismatch in an earlier insert.
function stage(op, ...parameters) {
  return {slug: 'stage-' + op, bypass: false,
    values: [op, ...parameters, ...Array(9 - parameters.length).fill(0), .8, .2]};
}
const effects = [
  gain,
  stage(2, 2, 1, -1, 100, 1200, 9000, .9, -.25),
  stage(3, 3, 2, 1, 0, -1, -2, -3, -1, 1),
  stage(4, 3, 2000, 2, .7, -1),
  stage(5, -25, 4, .02, .1, 5, 1),
  stage(6, -20, .003, .08, 30, .01),
  stage(7, 6000, -28, 6, .8),
  stage(8, .85, 5, 8000, .8, 100, .9),
  delay,
  stage(10, .6, 1.25, 200),
  stage(11, 3, -1, 14000, .1),
  stage(12, .7, 8, 16, .3, 35),
  stage(13, 2),
  stage(14, 4, .6, 70, 1),
  stage(15, 10, 3),
  stage(16, 1, .6, .25)
];

async function nativeParity(engine, native) {
  const probe = noise(44100, 21003);
  let maximum = 0;
  for (const fx of effects) {
    const actual = await progressCheck(p => engine.applyFx(probe, [fx], p));
    maximum = Math.max(maximum, compare(actual, native(probe, [fx]), 2e-6));
  }
  const longChain = [...effects, delay, gain, delay, gain];
  compare(await engine.applyFx(probe, longChain), native(probe, longChain), 1e-5);
  console.log('All 16 insert types and a 20-stage chain passed. Largest single-insert native difference ' + maximum + '.');

  const source = noise(48000, 154579, 318), ref = noise(44100, 137123, 416);
  const snapshot = structuredClone(source);
  const chain = [delay, {...gain, bypass: true}, effects[1], gain];
  const settings = {...engine.defaults, profile: 3, intensity: 67.25, low_db: 1.25,
    mid_db: -.5, ceiling_db: -1.75, fx: chain};
  const info = await engine.load(source);
  const bypass = {...settings, bypass: 1};
  const wet = await engine.applyFx(source, chain);
  const referenceWet = native(source, chain);
  compare(wet, referenceWet, 2e-6);
  const wetPreview = await engine.render(bypass);
  compare(wetPreview, wet);
  const dryPreview = await engine.render({...bypass, fx: []});
  compare(dryPreview, source);
  assert.equal(dryPreview.autoGainDb, info.autoGainDb);
  assert.notEqual(wetPreview.autoGainDb, dryPreview.autoGainDb);
  const matched = await progressCheck(p => engine.match(ref, .63, settings, p));
  assert.equal(matched.match_enabled, 1);
  const final = {...settings, ...matched};
  const result = await progressCheck(p => engine.render(final, p));
  const want = native(source, chain, {render: true, ref});
  const previewError = compare(result, want, 1e-5);
  const wav = await engine.encodeWav(result, 32);
  compare(decodeWav(await wav.arrayBuffer()), result);

  const rate = 44100, frameLimit = Math.round(source.left.length * (rate / source.sampleRate));
  const conversion = {rate, frameLimit, settings: final};
  const converted = await progressCheck(p => engine.encodeWav(result, 32, p, {conversion}));
  const rendered = decodeWav(await converted.arrayBuffer());
  const exportError = compare(rendered, native(source, chain, {rate, render: true, ref}), 1e-5);
  await assert.rejects(engine.encodeWav(result, 32, null,
    {conversion: {...conversion, frameLimit: frameLimit - 1}}), /frame limit/);

  // Layer scratch and standalone inserts must not change either cached feed.
  const start = 158, end = 701, offset = 47;
  const trimmed = {sampleRate: source.sampleRate,
    left: source.left.subarray(start, -end), right: source.right.subarray(start, -end)};
  const expected = native(trimmed, chain, {rate});
  const layer = {track: source, fx: chain, trimStart: start / source.sampleRate,
    trimEnd: end / source.sampleRate, offset: offset / rate};
  const mixed = await progressCheck(p => engine.mixLayers([layer], rate, frameLimit, p));
  for (const side of ['left', 'right']) assert(mixed[side].subarray(0, offset).every(v => v === 0));
  compare({sampleRate: rate, left: mixed.left.subarray(offset), right: mixed.right.subarray(offset)}, expected, 2e-6);
  compare(await engine.mixLayers([{track: source, fx: chain}], source.sampleRate), wet);
  const layered = await engine.mixLayers([{track: ref}, layer, {track: ref, pan: 1},
    {track: ref, gainDb: -3}, {track: ref, fx: [delay]}], rate);
  const standalone = await engine.mixLayers([{track: ref}, {track: expected, offset: offset / rate},
    {track: ref, pan: 1}, {track: ref, gainDb: -3}, {track: native(ref, [delay])}], rate);
  compare(layered, standalone, 2e-6);
  await engine.applyFx(probe, [delay]);
  await assert.rejects(engine.render({...bypass, fx: [{values: Array(12).fill(0)}]}), /effect/);
  compare(await engine.render(bypass), wet);
  compare(await engine.render({...bypass, fx: null}), source);
  compare(source, snapshot);
  assert.equal(Object.hasOwn(engine.defaults, 'fx'), false);
  const changing = structuredClone(chain);
  const captured = engine.render({...bypass, fx: changing});
  changing[0].values[1] = 250;
  compare(await captured, wet);
  compare(await engine.render({...bypass, fx: changing}), await engine.applyFx(source, changing));
  await engine.load(ref);
  compare(await engine.render(bypass), await engine.applyFx(ref, chain));
  console.log('Dry/wet switching, match, trimmed insert, rate-converted mix and exports passed. ' +
    'Native peak errors ' + previewError + ' (preview) and ' + exportError + ' (converted export).');
}

async function conversionTests(engine, native) {
  const n = 96003;
  const input = {left: new Float32Array(n), right: new Float32Array(n), sampleRate: 48000};
  for (let i = 0; i < n; ++i) {
    input.left[i] = .5 * Math.sin(i * 2 * Math.PI * 13000 / input.sampleRate);
    input.right[i] = .5 * Math.sin(i * 2 * Math.PI * 250 / input.sampleRate);
  }
  const layer = await progressCheck(p => engine.mixLayers([{track: input}], 16000, 32001, p));
  compare(layer, native(input, [], {rate: 16000}), 1e-6);
  const rms = data => Math.sqrt(data.subarray(128, -128).reduce((sum, x) => sum + x * x, 0) / (data.length - 256));
  assert(rms(layer.left) < 1e-5 && rms(layer.right) > .35, 'Reject aliases while preserving low frequencies');
  for (const [from, to, frames] of [[8000, 384000, 217], [384000, 8000, 1], [96000, 44100, 10001]]) {
    const track = noise(from, frames);
    compare(await engine.mixLayers([{track}], to), native(track, [], {rate: to}), 1e-6);
  }
  const dry = noise(16000, 5000);
  const combination = await engine.mixLayers([{track: input}, {track: dry}], 16000);
  for (const side of ['left', 'right']) {
    const expected = layer[side].slice();
    for (let i = 0; i < dry.left.length; i++) expected[i] += dry[side][i];
    assert.deepEqual(combination[side], expected);
  }
  console.log('Sinc conversion, mixed rates and anti-alias rejection passed (8 to 384 kHz).');
}

async function stress(engine) {
  const track = noise(48000, layerBlock * 2 + 1);
  const options = {bypass: 1, fx: [gain, delay]};
  const layer = {track, fx: [delay]};
  const limit = track.left.length;
  await engine.load(track);
  const expected = await engine.render(options);
  const controller = new AbortController();
  controller.abort();
  const cancelled = error => error.name === 'AbortError';
  await assert.rejects(engine.mixLayers([layer], 44100, limit, null, controller.signal), cancelled);
  for (const threshold of [0, .02, .5, 1]) {
    const current = new AbortController(), queued = new AbortController();
    const a = engine.mixLayers([layer], 44100, limit, progress => {
      if (progress >= threshold) current.abort();
    }, current.signal);
    const b = engine.mixLayers([{track}], 48000, limit, null, queued.signal);
    queued.abort();
    await Promise.all([assert.rejects(a, cancelled), assert.rejects(b, cancelled)]);
    compare(await engine.render(options), expected);
  }
  compare(await engine.mixLayers([{track}], 48000, limit), track);
  const rt = createRuntime(new WebAssembly.Module(bytes));
  const length = Math.round(limit * (44100 / track.sampleRate));
  const descriptor = {inputRate: track.sampleRate, inputFrames: limit, fx: [delay], length};
  async function cycle() {
    rt.load(track);
    compare(rt.render(options), expected);
    const treated = rt.applyFx(track, [delay]);
    const output = rt.renderConverted({...options, fx: [delay]}, 44100, length);
    await rt.processLayer(descriptor, 44100, input => {
      input.left.set(track.left);
      input.right.set(track.right);
    }, (left, right) => compare({sampleRate: 44100, left, right}, output), () => {});
    compare(rt.render({...options, fx: [delay]}), treated);
    compare(rt.render({bypass: 1}), track);
  }
  await cycle();
  const plateau = rt.memoryBytes();
  for (let i = 0; i < 9; ++i) await cycle();
  assert.equal(rt.memoryBytes(), plateau, 'WASM heap grew across identical repeated operations');
  console.log('Queued and active cancellation passed. Stable heap ' + plateau + ' bytes across ten cycles.');
}

const scratch = mkdtempSync(join(tmpdir(), 'eff-layer-check-'));
const engine = await createMasteringEngine();
try {
  await timeline(engine);
  await limits(engine);
  const native = buildOracle(scratch);
  await nativeParity(engine, native);
  await conversionTests(engine, native);
  await stress(engine);
} finally {
  engine.dispose();
  rmSync(scratch, {recursive: true, force: true});
}
