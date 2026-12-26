// Compare live resampling against the independent, offline C++ FIR in WASM.
// No Web Audio device, microphone, browser, file fixture or network required.
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRuntime, defaults } from '../engine/runtime.js';
import { mixLayers, planLayers } from '../engine/layers.js';
import { liveResampler } from '../engine/live-resample.js';
import { createLiveMixer, liveFilter, livePlan } from '../engine/live.js';
import { createLiveOutput } from '../live.js';

const module = new WebAssembly.Module(readFileSync(new URL('../engine/effbandlab.wasm', import.meta.url)));
const runtime = createRuntime(module);
const dry = {...defaults, auto_gain: 0, input_gain_db: 0, bypass: 1};
const pitch = {values: [13, 5.25, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]};
const echo = {values: [9, 5, 5, .5, 0, 0, 0, 1, 0, 0, .2, .6]};
const lookup = liveFilter();
let checks = 0, converted = 0, commonPeak = 0, exoticPeak = 0;
function media(rate, length, mono = false) {
  let state = 159;
  const channel = () => Float32Array.from({length}, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return i === 19 ? .52 : i === length - 20 ? -.48 : state / 2 ** 33 - .25;
  });
  const left = channel();
  return {left, right: mono ? left : channel(), sampleRate: rate, channels: mono ? 1 : 2};
}
function compare(output, expected, exotic = false) {
  let peak = 0;
  for (const side of ['left', 'right']) {
    assert.equal(output[side].length, expected[side].length);
    for (let i = 0; i < expected[side].length; ++i)
      peak = Math.max(peak, Math.abs(output[side][i] - expected[side][i]));
  }
  if (exotic) exoticPeak = Math.max(exoticPeak, peak);
  else commonPeak = Math.max(commonPeak, peak);
  assert(peak <= (exotic ? 1e-6 : 1.2e-7), 'peak PCM error ' + peak);
  ++checks;
  converted += expected.left.length;
}
async function offline(items, rate) {
  const {plan, sources} = planLayers(items, rate, 36000000);
  for (const clip of plan.active) clip.insertHeadroom = true;
  return mixLayers(plan, runtime, async (index, at, n) => {
    const {left, right} = sources[index];
    return {left: left.subarray(at, at + n), right: right.subarray(at, at + n)};
  }, () => {});
}
function play(mixer, n, sizes = [128]) {
  const left = new Float32Array(n), right = new Float32Array(n);
  for (let at = 0, k = 0; at < n; k++) {
    const stop = Math.min(n, at + sizes[k % sizes.length]);
    mixer.process(left.subarray(at, stop), right.subarray(at, stop));
    at = stop;
  }
  return {left, right};
}

assert.throws(() => liveResampler(0, 44100));
assert.throws(() => liveResampler(48000, Infinity));
for (const [from, rate, exotic = false] of [
  [44100, 48000], [48000, 44100], [96000, 44100], [44100, 96000],
  [96000, 32000], [11025, 48000], [384000, 48000], [384000, 8000],
  [8000, 384000], [47999, 44100, true], [96000.5, 48000, true]
]) {
  const bank = liveResampler(from, rate);
  assert.equal(bank.interpolate, exotic);
  assert(bank.weights.byteLength <= 2146304);
  assert.equal(bank.weights.length, 2 * bank.half * (bank.phases + 1));
  assert(bank.weights.every(Number.isFinite));
  if (rate > from) assert.deepEqual(bank.weights, liveResampler(from, rate, lookup).weights);
  const track = media(from, Math.round(.075 * from));
  const items = [{id: 1, track, gainDb: -2, pan: .125, offset: 3 / rate, trimStart: 12 / from, trimEnd: 13 / from}];
  const plan = livePlan({items}, dry, rate, () => 1);
  const mixer = createLiveMixer(module, rate);
  mixer.setSource(1, track);
  mixer.setResampler(from, bank);
  mixer.configure(plan);
  mixer.start(0, false);
  const expected = await offline(items, rate);
  const output = play(mixer, plan.frames);
  compare(output, expected, exotic);
  assert.equal(mixer.playing, false);
  mixer.start(0, false);
  const different = play(mixer, plan.frames, [1, 37, 115, 1024, 2048, 3]);
  assert.deepEqual(different, output);
  const seek = Math.floor(plan.frames * .43);
  mixer.start(seek / rate, false);
  const part = play(mixer, plan.frames - seek);
  assert.deepEqual(part.left, output.left.subarray(seek));
  assert.deepEqual(part.right, output.right.subarray(seek));
  mixer.configure({...plan, loop: true});
  mixer.start(0, false);
  const looped = play(mixer, 2 * plan.frames, [93, 1024]);
  for (const side of ['left', 'right']) {
    assert.deepEqual(looped[side].subarray(0, plan.frames), output[side]);
    assert.deepEqual(looped[side].subarray(plan.frames), output[side]);
  }
  mixer.dispose();
}

{
  // The streaming FIR must read the post-insert, compensated sample at
  // every tap. A second layer shares media but uses a different offset.
  const rate = 44100;
  const a = media(48000, 9403), b = media(32000, 6500, true);
  const items = [
    {id: 1, track: a, offset: 0, fx: [pitch, echo]},
    {id: 2, track: a, offset: .012, trimStart: .009, gainDb: -3},
    {id: 3, track: b, offset: .0003, gainDb: -2}
  ];
  const expected = await offline(items, rate);
  for (const legacy of [false, true]) {
    const mixer = createLiveMixer(module, rate);
    if (legacy) mixer.setFilter(lookup);
    mixer.setSource(1, a);
    mixer.setSource(2, b);
    const plan = livePlan({items}, dry, rate, track => track === a ? 1 : 2);
    mixer.configure(plan);
    mixer.start(0, false);
    compare(play(mixer, plan.frames, [17, 128, 1000]), expected);
    mixer.dispose();
  }
}

{
  // A one-frame loop with compensated pitch used to prime the pitch shifter
  // once per output frame. Count reads instead of relying on wall-clock time.
  const rate = 48000, track = media(384000, 1);
  const mixer = createLiveMixer(module, rate);
  let reads = 0;
  const left = new Proxy(track.left, {
    get(data, key) {
      if (key === '0') ++reads;
      return Reflect.get(data, key, data);
    }
  });
  mixer.setSource(1, {...track, left});
  const configure = (dB, pan = 0) => {
    const gain = {values: [1, dB, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]};
    const items = [{id: 1, track, fx: [pitch, gain], pan}];
    mixer.configure(livePlan({items}, dry, rate, () => 1, {loop: true}));
  };
  configure(0);
  mixer.start(0, false);
  const first = play(mixer, 4096, [128, 1024, 2048]);
  const initial = first.left[0];
  assert(Math.abs(initial) > 1e-5);
  assert(first.left.every(v => v === initial));
  assert.equal(reads, 1);
  configure(-6);
  const changing = play(mixer, 99);
  assert.equal(changing.left[0], initial);
  assert.equal(reads, 2);
  configure(-12);
  const changed = play(mixer, 1024);
  assert(Math.abs(changed.left[0] - changing.left.at(-1)) < Math.abs(initial) / 300);
  assert(Math.abs(changed.left.at(-1) - initial * 10 ** (-12 / 20)) < 1e-7);
  assert.equal(reads, 3);
  configure(-12, 1);
  const panned = play(mixer, 1024);
  assert.equal(panned.left.at(-1), 0);
  assert.equal(panned.right.at(-1), changed.right.at(-1));
  assert.equal(reads, 3);
  mixer.dispose();
}

{
  const rate = 48000;
  const items = [{id: 1, track: media(44100, 71), offset: 13 / rate, fx: [echo]}];
  const expected = await offline(items, rate);
  const mixer = createLiveMixer(module, rate);
  mixer.setSource(1, items[0].track);
  mixer.configure(livePlan({items}, dry, rate, () => 1, {loop: true}));
  mixer.start(0, false);
  const looped = play(mixer, expected.left.length * 21, [1, 12, 127, 513]);
  for (const side of ['left', 'right'])
    assert(looped[side].every((v, i) => Math.abs(v - expected[side][i % expected.left.length]) < 1.2e-7));
  mixer.dispose();
}

{
  // The host must precompute and transfer each bank once, keeping the
  // project's original PCM intact. Run the serialized processor in a VM.
  const rate = 48000;
  const a = media(44100, 8500), b = media(96000, 18500, true);
  const items = [
    {id: 1, track: a, gainDb: -8}, {id: 2, track: a, offset: .004, gainDb: -10},
    {id: 3, track: b, gainDb: -10}
  ];
  const expected = await offline(items, rate);
  const output = {}, sent = [], notifications = [];
  let Monitor, processor;
  const context = {
    sampleRate: rate,
    audioWorklet: {
      async addModule(url) {
        const source = await resolveObjectURL(url).text();
        runInNewContext(source, {
          sampleRate: rate, currentTime: 0,
          AudioWorkletProcessor: class {
            port = {postMessage: event => notifications.push(event)};
          },
          registerProcessor(name, type) {
            assert.equal(name, 'eff-live');
            Monitor = type;
          }
        });
      }
    }
  };
  const previous = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = class {
    constructor(ctx, name, options) {
      assert.equal(ctx, context);
      processor = new Monitor(options);
      this.port = {
        postMessage(message, transfer) {
          sent.push(message.type);
          const data = structuredClone(message, {transfer});
          processor.port.onmessage({data});
        },
        close() {}
      };
    }
    connect(target) { assert.equal(target, output); }
    disconnect() {}
  };
  try {
    const host = await createLiveOutput(context, module, output, event => notifications.push(event));
    assert.equal(host.mode, 'worklet');
    host.configure({project: {items}, settings: dry});
    host.configure({project: {items}, settings: dry});
    assert.equal(sent.filter(type => type === 'filter').length, 2);
    assert.equal(sent.filter(type => type === 'pcm').length, 2);
    assert.equal(a.left.length, 8500);
    assert.equal(b.right.length, 18500);
    host.start(0, 1);
    const rendered = {left: new Float32Array(2048), right: new Float32Array(2048)};
    for (let i = 0; i < 2048; i += 128)
      processor.process([], [[rendered.left.subarray(i, i + 128), rendered.right.subarray(i, i + 128)]]);
    assert(!notifications.some(event => event.error));
    const afterFade = 1024;
    for (const side of ['left', 'right'])
      assert.deepEqual(rendered[side].subarray(afterFade), expected[side].subarray(afterFade, 2048));
    host.close();
  } finally {
    if (previous === undefined) delete globalThis.AudioWorkletNode;
    else globalThis.AudioWorkletNode = previous;
  }
}

console.log('Live FIR matched', checks, 'stereo renders and', converted, 'frames. Peak error',
  commonPeak, 'for common rates and', exoticPeak, 'for unusual rates. Short loops and worklet bank transfer passed.');
