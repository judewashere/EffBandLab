// Verify the real freestanding binary against native C++ on diagnostic PCM.
// node validation/check-fx.mjs [--sanitizers]
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { validFxRow } from '../Web/bandlab.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'effbandlab-fx-'));
const binary = join(work, 'check');
const src = join(root, 'Sources/EffBandLabCore/src');
const rows = [
  [1, -4.5], [2, 2, -3, 3.5, 2300, 140, 7000, 1.2, -.3],
  [3, 4, -2.4, 1, 0, 5, 1.2, -3.5, 0, 1.4], [4, 4, 110, 0, 1.2],
  [5, -24.9, 4.2, .001, .074, 6.1, .9], [6, -31, .005, .2, 46, .025],
  [7, 5200, -36, 5, 1.4], [8, 2.3, 13.5, 4800, 1.4, 100, .8],
  [9, 12.3, 19.7, .8, .9, 105, 5100, 1.2, 1], [10, .57, 1.6, 250],
  [11, 13, 3, 10400, .23], [12, 1.4, 4, 12.3, .33, 115],
  [13, 6.85], [14, 3.2, .7, 128, 0], [15, 13, 4.5], [16, .81, .75, .2]
].map((fields, i) => row(fields, [7, 8, 11, 15].includes(i) ? .45 : 1,
                                  [7, 8, 11, 15].includes(i) ? .65 : 0));
function row(fields, wet = 1, dry = 0) {
  return [...fields, ...Array(10 - fields.length).fill(0), wet, dry];
}
function run(command, args, options = {}) {
  const proc = spawnSync(command, args, {cwd: root, maxBuffer: 96 * 1024 * 1024, ...options});
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(command + ' failed: ' + proc.stderr + '\n' + proc.signal);
  return proc.stdout;
}
function build() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--sanitizers'))
    throw Error('Usage: node validation/check-fx.mjs [--sanitizers]');
  const mode = args.length ? ['-O1', '-g', '-fno-omit-frame-pointer',
      '-fsanitize=address,undefined,float-cast-overflow', '-fno-sanitize-recover=all'] : ['-O3'];
  run(process.env.CXX || 'clang++', ['-std=c++20', ...mode, '-Wall', '-Wextra', '-Wpedantic',
    '-Werror', '-Wno-pass-failed', '-I' + src, 'validation/check-fx.cpp',
    ...readdirSync(src).filter(f => f.endsWith('.cpp')).sort().map(f => join(src, f)),
    '-o', binary]);
  process.stdout.write(run(binary, []));
}

const measurements = {samples: 0, changed: 0, maxError: 0, cases: 0};
const module = new WebAssembly.Module(readFileSync(join(root, 'Web/engine/effbandlab.wasm')));
const progress = [];
const dsp = new WebAssembly.Instance(module, {
  math: Math,
  host: {
    progress: p => progress.push(p),
    readFlac() { throw Error('Unexpected FLAC read'); },
    writePcm() { throw Error('Unexpected PCM write'); },
    outOfMemory() { throw Error('Unexpected out-of-memory condition'); }
  }
}).exports;
const memory = () => dsp.memory.buffer;
const pcm = (slot, c, n) => new Float32Array(memory(), dsp.channel(slot, c), n);
const params = () => new Float64Array(memory(), dsp.parameters(), 22);
function setFx(fx) {
  const data = new Float64Array(memory(), dsp.fxParameters(), 240);
  data.fill(NaN); // check that only active rows are consulted
  data.set(fx.flat());
  return dsp.fxValid(fx.length);
}
function validators() {
  let checks = 0;
  for (const template of rows) {
    for (let field = 0; field < 12; ++field) {
      for (const n of [NaN, -Infinity, Infinity, -121, -120, -97, -96, -60, -36, -24, -12, -1,
          -.98, -.95, -.5, -.001, 0, .01, .05, .1, .25, .5, .95, .98, 1, 1.01, 2, 4, 5, 7,
          10, 12, 16, 20, 24, 30, 36, 40, 48, 100, 120, 256, 360, 500, 4000, 96000, 96001]) {
        const copy = template.slice();
        copy[field] = n;
        assert.equal(setFx([copy]), Number(validFxRow(copy)), 'Validator disagreement at ' + copy);
        ++checks;
      }
    }
  }
  assert.equal(dsp.fxValid(-1), 0);
  assert.equal(dsp.fxValid(21), 0);
  console.log('Converter/WASM validation agreement for ' + checks + ' row mutations.');
}
function signal(sr, n) {
  let state = 137;
  const noise = () => ((state = Math.imul(state, 1664525) + 1013904223 | 0) / 2147483648);
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; ++i) {
    l[i] = .055 * noise() + .18 * Math.sin(2 * Math.PI * 737 * i / sr);
    r[i] = .042 * noise() - .13 * Math.sin(2 * Math.PI * 147 * i / sr);
    if (i % 11131 === 4) l[i] -= .64;
    if (i % 4371 === 7) r[i] += .45;
  }
  l[n - 1] = .7;
  return {n, sr, l, r};
}
function load(slot, audio) {
  const {sr, n, l, r} = audio;
  assert.equal(dsp.prepare(slot, n, sr), 1);
  pcm(slot, 0, n).set(l);
  pcm(slot, 1, n).set(r);
}
function withProgress(call) {
  progress.length = 0;
  const result = call();
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert(progress.every((p, i) => p >= 0 && p <= 1 && (!i || p >= progress[i - 1])));
  return result;
}
function compare(audio, cases) {
  const {n, sr, l, r} = audio;
  const bytes = values => Buffer.from(values.buffer, values.byteOffset, values.byteLength);
  const input = Buffer.concat(cases.flatMap(fx => [bytes(new Int32Array([n, sr, fx.length])),
    bytes(new Float64Array(fx.flat())), bytes(l), bytes(r)]));
  const out = run(binary, ['--pipe'], {input});
  assert.equal(out.length, 8 * n * cases.length);
  const expected = new Float32Array(out.buffer, out.byteOffset, out.length / 4);
  let pos = 0;
  for (const fx of cases) {
    load(1, audio);
    assert.equal(setFx(fx), 1);
    assert.equal(withProgress(() => dsp.applyFx(fx.length)), 1);
    for (let c = 0; c < 2; ++c) {
      const result = pcm(1, c, n);
      for (const value of result) {
        const delta = Math.abs(value - expected[pos++]);
        if (!Number.isFinite(value) || Math.abs(value) > 1 || !(delta <= 1e-6))
          throw Error('Native/WASM divergence ' + delta + ' at ' + sr + ' Hz, FX ' +
                      fx.map(x => x[0]) + ', sample ' + pos);
        measurements.changed += Number(delta !== 0);
        measurements.maxError = Math.max(delta, measurements.maxError);
        ++measurements.samples;
      }
    }
    ++measurements.cases;
    dsp.releaseScratch();
  }
}
function cacheTests() {
  const a = signal(44100, 44101);
  load(0, a);
  dsp.analyzeSource();
  const dryGain = dsp.autoGainDb();
  params()[8] = 1; // bypass the mastering engine to expose the chosen pre-FX PCM
  assert.equal(setFx([rows[0]]), 1);
  assert.equal(withProgress(() => dsp.cacheSourceFx(1)), 1);
  assert(Math.abs(dsp.autoGainDb() - dryGain - 4.5) < 1e-5);
  assert.equal(dsp.cacheSourceFx(21), 0);
  dsp.render();
  const wet = pcm(1, 0, a.n).slice();
  const gain = Math.pow(10, -4.5 / 20);
  assert(wet.every((v, i) => Math.abs(v - gain * a.l[i]) < 1e-7));
  assert.deepEqual(pcm(0, 0, a.n), a.l);
  assert.deepEqual(pcm(0, 1, a.n), a.r);
  dsp.releaseScratch();
  const n = Math.round(a.n * 48000 / a.sr);
  assert.equal(dsp.renderConverted(48000, n), n);
  const converted = pcm(1, 0, n).slice();
  load(1, a);
  assert.equal(dsp.applyFx(1), 1);
  assert.equal(dsp.resampleScratch(48000, n - 1), 0);
  assert.equal(withProgress(() => dsp.resampleScratch(48000, n)), n);
  assert.deepEqual(pcm(1, 0, n), converted);
  assert.equal(dsp.cacheSourceFx(0), 1);
  assert.equal(dsp.autoGainDb(), dryGain);
  dsp.render();
  assert.deepEqual(pcm(1, 0, a.n), a.l);
  load(1, a);
  pcm(1, 0, a.n).fill(70);
  assert.equal(dsp.resampleScratch(48000, n), n);
  assert(Math.abs(pcm(1, 0, n)[1600] - 70) < .01);
  // Invalid rows must leave scratch intact. Replacing source clears any cache.
  const invalid = [row([17]), row([1, NaN]), row([1, 8, 1]), row([9, 100, 200, 1]),
    row([4, 8, 100]), row([5, -24, .2]), row([14, 3, .5, 0, .4]), row([15, 10.25, 1])];
  for (const bad of invalid) {
    assert.equal(setFx([bad]), 0);
    assert.equal(dsp.applyFx(1), 0);
    assert(Math.abs(pcm(1, 0, n)[1600] - 70) < .01);
  }
  assert.equal(setFx([rows[0]]), 1);
  assert.equal(dsp.cacheSourceFx(1), 1);
  load(0, a);
  dsp.render();
  assert.deepEqual(pcm(1, 0, a.n), a.l);
  function cycle() {
    assert.equal(setFx([rows[7], rows[8], rows[10]]), 1);
    assert.equal(dsp.cacheSourceFx(3), 1);
    dsp.render();
    dsp.releaseScratch();
    assert.equal(dsp.cacheSourceFx(0), 1);
  }
  cycle();
  const peakBytes = memory().byteLength;
  for (let i = 0; i < 8; ++i) cycle();
  assert.equal(memory().byteLength, peakBytes);
  console.log('WASM dry source, cache reset, resampling, validation, and stable memory verified.');
}

try {
  build();
  assert.equal(dsp.profileCount(), 8);
  validators();
  const cases = [[], ...rows.map(r => [r]), [row([13, -7])], [row([14, 1.5, .6, 30, 1])],
    [rows[4], rows[8], rows[7], rows[5], rows[6], rows[1], rows[7], rows[9]], rows,
    [...rows, ...rows.slice(0, 4)]];
  for (const rate of [8000, 22050, 44100, 48000, 96000, 384000])
    compare(signal(rate, Math.min(rate, 48000) + 33), cases);
  for (const n of [1, 2, 3, 1023, 4095, 4096, 4097]) compare(signal(48000, n), [rows]);
  cacheTests();
  console.log('Native/WASM FX agreement', measurements);
} finally {
  rmSync(work, {recursive: true, force: true});
}
