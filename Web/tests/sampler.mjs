// Synthetic PCM and a graph recorder. Never constructs an AudioContext,
// accesses a microphone or connects to a device.
import assert from 'node:assert/strict';
import { createSampleEditor, createSampler, samplerDefaults, pitchSample, bounceSampler } from '../engine/sampler.js';

const close = (value, expected, tolerance = 1e-6) =>
  assert(Math.abs(value - expected) <= tolerance, value + ' differs from ' + expected);
const mono = (values, sampleRate = 8000) => ({left: Float32Array.from(values), channels: 1, sampleRate});
const stereo = (left, right, sampleRate = 8000) =>
  ({left: Float32Array.from(left), right: Float32Array.from(right), channels: 2, sampleRate});
const filled = (n, value) => new Float32Array(n).fill(value);
const state = editor => ({audio: editor.audio, start: editor.start, end: editor.end});
const snapshot = editor => structuredClone(state(editor));

{
  const original = stereo([1, 2, 3, 4, 5], [-1, 0, 2, -3, 9]);
  const ed = createSampleEditor(original, {maxFrames: 8});
  assert.equal(ed.frames, 5);
  assert.equal(ed.canUndo || ed.canRedo || ed.canPaste, false);
  assert.throws(() => ed.edit('paste'));
  assert.throws(() => ed.edit('cut'));
  assert.throws(() => ed.edit('delete'));
  assert.equal(ed.edit('crop'), false);
  assert.equal(ed.revision, 0);
  const initial = snapshot(ed), borrowed = ed.audio;
  ed.select(1, 4);
  const selected = ed.selection();
  assert.deepEqual(selected, stereo([2, 3, 4], [0, 2, -3]));
  assert.equal(ed.selection(false).left.buffer, ed.audio.left.buffer);
  selected.left[0] = 0;
  assert.equal(ed.audio.left[1], 2);
  ed.edit('reverse');
  assert.deepEqual(ed.audio, stereo([1, 4, 3, 2, 5], [-1, -3, 2, 0, 9]));
  assert.deepEqual(original, initial.audio);
  assert.deepEqual(borrowed, initial.audio);
  assert.equal(ed.revision, 1);
  ed.select(4, 5);
  assert(ed.undo());
  assert.deepEqual(state(ed), {...initial, start: 1, end: 4});
  ed.select(0, 1);
  assert(ed.redo());
  assert.equal(ed.start, 1);
  assert.equal(ed.end, 4);
  assert(!ed.redo());
  ed.edit('crop');
  assert.deepEqual(ed.audio, stereo([4, 3, 2], [-3, 2, 0]));
  assert.deepEqual([ed.start, ed.end], [0, 3]);
  ed.undo();
  assert(ed.canRedo);
  ed.edit('copy');
  assert(ed.canPaste && ed.canRedo);
  ed.select(4, 5);
  ed.edit('paste');
  assert.deepEqual(ed.audio, stereo([1, 4, 3, 2, 4, 3, 2], [-1, -3, 2, 0, -3, 2, 0]));
  assert(!ed.canRedo);
  const before = snapshot(ed);
  assert.throws(() => ed.edit('insert'), /frame limit/);
  assert.deepEqual(state(ed), before);
  ed.edit('cut');
  assert.deepEqual(ed.audio, stereo([1, 4, 3, 2], [-1, -3, 2, 0]));
  assert(ed.end > ed.start && ed.end <= ed.frames);
  ed.edit('insert');
  assert.deepEqual(state(ed), before);
  ed.edit('delete');
  assert.deepEqual(ed.audio.left, Float32Array.of(1, 4, 3, 2));
  assert(ed.undo());
  assert.deepEqual(state(ed), before);
  assert(ed.redo());
  assert.equal(ed.frames, 4);
  for (const [a, b] of [[1, 1], [-1, 1], [2, 0], [1, 5], [NaN, 1], [0, .5]])
    assert.throws(() => ed.select(a, b), RangeError);
}

{
  const ed = createSampleEditor(mono([2, 1, 1, 1, 3]));
  assert.equal(ed.audio.channels, 1);
  assert.equal(ed.audio.left, ed.audio.right);
  ed.select(1, 4);
  ed.edit('fadeIn');
  assert.deepEqual(ed.audio.left, Float32Array.of(2, 0, .5, 1, 3));
  ed.undo();
  ed.edit('fadeOut');
  assert.deepEqual(ed.audio.left, Float32Array.of(2, 1, .5, 0, 3));
  ed.edit('gain', 20 * Math.log10(2));
  assert.deepEqual(ed.audio.left, Float32Array.of(2, 2, 1, 0, 3));
  ed.edit('silence');
  assert.deepEqual(ed.audio.left, Float32Array.of(2, 0, 0, 0, 3));
  assert(!ed.edit('normalize'));
  ed.select(1, 2);
  assert.throws(() => ed.edit('crossfade'));
  ed.edit('fadeIn');
  assert.equal(ed.audio.left[1], 0);

  const linked = createSampleEditor(stereo([1, 2, 3], [2, 4, 6]));
  linked.edit('normalize', -6);
  close(linked.audio.right[2], 10 ** (-6 / 20));
  close(linked.audio.left[2] * 2, linked.audio.right[2]);
  linked.undo();
  linked.edit('dc');
  assert.deepEqual(linked.audio, stereo([-1, 0, 1], [-2, 0, 2]));
  const original = linked.audio;
  linked.edit('crossfade', 500);
  assert.equal(linked.frames, original.left.length);
  for (const side of [linked.audio.left, linked.audio.right]) assert.equal(side[0], side.at(-1));
  assert.throws(() => linked.edit('gain', 61));
  assert.throws(() => linked.edit('normalize', 1));
  assert.throws(() => linked.edit('invented'));
  const bad = createSampleEditor(mono([NaN, Infinity, -Infinity, 1]));
  assert.deepEqual(bad.audio.left, Float32Array.of(0, 0, 0, 1));
  assert.throws(() => createSampleEditor(mono([])));
  assert.throws(() => createSampleEditor(stereo([1], [2, 3])));
  assert.throws(() => createSampleEditor({...mono([1]), channels: 2}));
  assert.throws(() => createSampleEditor(mono([1], 0)));
  assert.throws(() => createSampleEditor(mono([1, 2]), {maxFrames: 1}));
  const huge = createSampleEditor(mono([3e38]));
  assert.throws(() => huge.edit('gain', 60));
  assert.equal(huge.revision, 0);
}

{
  const ed = createSampleEditor(stereo([-2, -1, 0, 1, 2, 3, -4, -5], filled(8, .2)));
  ed.select(1, 5);
  assert.equal(ed.snap(0), 0);
  assert.equal(ed.snap(8), 8);
  assert.equal(ed.snap(5), 6);
  assert.equal(createSampleEditor(mono([0, 1, 1])).snap(1), 0);
  ed.snap();
  assert.deepEqual([ed.start, ed.end], [2, 6]);
  ed.select(1, 2, true);
  assert(ed.start < ed.end);
  assert.equal(ed.canUndo, false);
  assert.throws(() => ed.snap(-1));
  assert.equal(createSampleEditor(mono([...filled(100, .5), -1])).snap(10), 10);
}

{
  // Two stereo frames per edit, even though the waveform is much larger.
  const ed = createSampleEditor(stereo(filled(50000, 1), filled(50000, -1)), {historyBytes: 32});
  for (let i = 0; i < 10; i++) {
    ed.select(i * 2, i * 2 + 2);
    ed.edit('silence');
    assert(ed.historyBytes <= 32);
  }
  assert(ed.undo() && ed.undo() && !ed.undo());
  assert.equal(ed.audio.left[15], 0);
  assert.equal(ed.audio.left[16], 1);
  assert(ed.redo());
  ed.select(0, ed.frames);
  ed.edit('reverse');
  assert(!ed.canRedo && !ed.canUndo);
  assert.equal(ed.historyBytes, 0);
  const one = createSampleEditor(mono([1, 2, 3]), {historySteps: 1});
  one.edit('reverse');
  one.edit('silence');
  assert(one.undo() && !one.undo());
  const none = createSampleEditor(mono([1, 2, 3]), {historyBytes: 0});
  none.edit('reverse');
  assert(!none.canUndo);
}

{
  // A repeatable mixture of small and length-changing edits. Every snapshot
  // must survive subsequent edits, and undo/redo restore both in/out markers.
  let seed = 41;
  const random = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const make = () => Float32Array.from({length: 81}, () => random(200) / 100 - 1);
  const ed = createSampleEditor(stereo(make(), make()));
  const actions = ['reverse', 'silence', 'fadeOut', 'fadeIn', 'gain', 'dc', 'insert', 'cut', 'paste'];
  ed.select(0, 4);
  ed.edit('copy');
  for (let i = 0; i < 200; ++i) {
    const start = random(ed.frames);
    ed.select(start, start + 1 + random(Math.min(ed.frames - start, 13)));
    let action = actions[random(actions.length)];
    if (ed.frames < 12) action = 'insert';
    const a = snapshot(ed);
    assert(ed.edit(action, -3));
    const b = snapshot(ed);
    assert(ed.undo());
    assert.deepEqual(state(ed), a);
    assert(ed.redo());
    assert.deepEqual(state(ed), b);
  }
}
console.log('Sample editor passed exact stereo edits, selection, clipping bounds, 200 history round trips and memory limits.');

class NodeStub {
  constructor() { this.target = null; }
  connect(target) { assert(!this.target); this.target = target; }
  disconnect() { this.target = null; }
}
class SourceStub extends NodeStub {
  playbackRate = {value: 0};
  start(when) { this.started = when; }
  stop(when = 0) { this.stopped = when; }
}
class ParamStub {
  events = [];
  setValueAtTime(value, when) { this.events.push(['set', value, when]); }
  linearRampToValueAtTime(value, when) { this.events.push(['ramp', value, when]); }
  cancelScheduledValues(when) { this.events = this.events.filter(event => event[2] < when); }
}
class MockContext {
  currentTime = 0;
  sampleRate = 48000;
  state = 'running';
  sources = [];
  gains = [];
  buffers = [];
  get destination() { throw Error('Voices must use the supplied output only.'); }
  createBuffer(channels, n, sampleRate) {
    if (sampleRate > 96000) throw Error('Unsupported device rate');
    const planes = Array.from({length: channels}, () => new Float32Array(n));
    const buffer = {numberOfChannels: channels, length: n, sampleRate, getChannelData(i) { return planes[i]; }};
    this.buffers.push(buffer);
    return buffer;
  }
  createBufferSource() {
    const node = new SourceStub();
    this.sources.push(node);
    return node;
  }
  createGain() {
    const node = new NodeStub();
    node.gain = new ParamStub();
    this.gains.push(node);
    return node;
  }
}

{
  const ctx = new MockContext(), output = {context: ctx};
  assert.throws(() => createSampler(ctx));
  assert.throws(() => createSampler(ctx, {context: new MockContext()}));
  assert.throws(() => createSampler(ctx, output, {polyphony: 0}));
  const sampler = createSampler(ctx, output);
  assert.throws(() => sampler.noteOn(1, 60));
  assert.throws(() => sampler.startRecording());
  assert.throws(() => sampler.stopRecording());
  assert.deepEqual(sampler.options, samplerDefaults);
  const track = stereo([.1, .2, .3, .4], [0, 0, -.5, -.75], 192000);
  sampler.setSample(track, {loop: true, crossfade: 1, tune: 100, root: 61});
  sampler.setOptions({gainDb: -3});
  assert.equal(sampler.options.root, 61);
  assert.throws(() => sampler.setOptions({root: 61.5}));
  assert.throws(() => sampler.setOptions({sustain: 2}));
  assert.throws(() => sampler.setOptions({attack: -1}));
  assert.throws(() => sampler.setOptions({loop: 1}));
  assert.throws(() => sampler.noteOn('a', -1));
  assert.throws(() => sampler.noteOn('a', 60, Infinity));
  assert.throws(() => sampler.noteOn(null, 60));
  ctx.currentTime = 1;
  sampler.noteOn(5, 72, .625);
  const first = ctx.sources[0];
  assert.equal(first.buffer.sampleRate, 48000);
  assert.equal(first.playbackRate.value, 8);
  assert.equal(first.started, 1);
  assert(first.loop);
  assert.equal(first.target, ctx.gains[0]);
  assert.equal(first.target.target, output);
  close(first.target.gain.events[1][1], .625 * 10 ** (-3 / 20));
  for (let i = 0; i < 2; ++i) {
    const data = first.buffer.getChannelData(i);
    assert.equal(data[0], data.at(-1));
  }
  sampler.noteOn('KeyZ', 72);
  assert.equal(ctx.sources[1].buffer, first.buffer);
  sampler.noteOn('preview', 80, .2, {audition: true});
  const audition = ctx.sources[2];
  assert.equal(audition.playbackRate.value, 4);
  assert(!audition.loop);
  assert.deepEqual(audition.buffer.getChannelData(0), track.left);
  assert.deepEqual(audition.buffer.getChannelData(1), track.right);
  close(audition.target.gain.events[1][1], 1);
  assert.equal(sampler.activeCount, 3);
  ctx.currentTime = 1.015;
  assert.equal(sampler.activeCount, 2);
  assert.equal(audition.target, null);
  assert(sampler.noteOff(5));
  assert(!sampler.noteOff(5));
  close(first.stopped, 1.135);
  assert.equal(sampler.activeCount, 1);
  assert.equal(sampler.voiceCount, 2);
  first.onended();
  assert.equal(first.target, null);
  assert.equal(sampler.voiceCount, 1);
  sampler.allNotesOff();
  assert.equal(sampler.activeCount, 0);
  sampler.panic();
  assert.equal(sampler.voiceCount, 0);
  assert(ctx.sources[1].stopped <= ctx.currentTime + .002 + 1e-12);
  sampler.dispose();
  sampler.dispose();
  assert(ctx.sources.every(node => !node.target));
  assert(ctx.gains.every(node => !node.target));
  assert.throws(() => sampler.noteOn(1, 60));
}

{
  const ctx = new MockContext(), sampler = createSampler(ctx, {context: ctx}, {polyphony: 16});
  sampler.setSample(mono(filled(128, 1)), {loop: true});
  for (let i = 0; i < 16; i++) sampler.noteOn(i, 60);
  assert.equal(sampler.activeCount, 16);
  ctx.currentTime = .01;
  sampler.noteOff(13);
  sampler.noteOn(16, 60);
  assert.equal(sampler.activeCount, 16);
  assert(ctx.sources[13].stopped < .013);
  assert.equal(ctx.sources[0].stopped, undefined);
  sampler.noteOn(17, 60);
  assert(!sampler.noteOff(0)); // oldest held note was stolen
  sampler.noteOn(17, 61);
  const replaced = ctx.sources.at(-2);
  replaced.onended();
  assert(sampler.noteOff(17)); // old completion cannot steal new pointer
  for (let i = 0; i < 600; ++i) sampler.noteOn(i % 26, 60);
  assert.equal(sampler.activeCount, 16);
  assert(ctx.sources.filter(node => node.target).length <= 32);
  assert.equal(ctx.buffers.length, 2); // one dry and one loop buffer, shared
  ctx.currentTime = 1;
  sampler.panic();
  assert.equal(sampler.activeCount, 0);
  ctx.currentTime = 2;
  assert.equal(sampler.voiceCount, 0);
  assert(ctx.gains.every(node => !node.target));
  sampler.dispose();
}

{
  const ctx = new MockContext(), sampler = createSampler(ctx, {context: ctx});
  const track = stereo(filled(250, 1), filled(250, -.5));
  const options = {loop: true, attack: .01, decay: .02, sustain: .25, release: .03};
  sampler.setSample(track, options);
  ctx.currentTime = 11;
  sampler.startRecording();
  assert.throws(() => sampler.startRecording());
  sampler.noteOn('test', 60, 1, {audition: true});
  assert.equal(sampler.recordedNotes, 0);
  ctx.currentTime = 11.1;
  sampler.noteOn('pad1', 60, .8);
  ctx.currentTime = 11.105;
  sampler.noteOff('pad1');
  close(ctx.gains[1].gain.events.at(-2)[1], .4); // release halfway through attack
  ctx.currentTime = 11.2;
  sampler.noteOn('pad2', 60, .5);
  ctx.currentTime = 11.22;
  sampler.noteOff('pad2');
  close(ctx.gains[2].gain.events.at(-2)[1], .3125); // release during decay
  ctx.currentTime = 11.3;
  sampler.noteOn('pad3', 60, 1);
  ctx.currentTime = 11.4;
  assert(sampler.recording);
  assert.equal(sampler.recordedNotes, 3);
  close(sampler.recordDuration, .4);
  const take = sampler.stopRecording();
  assert.equal(take.notes.length, 3);
  assert(!sampler.recording && !sampler.activeCount);
  close(take.duration, .4);
  close(take.notes[2].duration, .1);
  const rendered = await bounceSampler(track, take.notes, options, {duration: take.duration});
  assert.equal(rendered.left.length, 3440); // trailing release included
  close(rendered.left[840], .4);
  close(rendered.left[960], .2);
  close(rendered.left[1760], .3125);
  close(rendered.left[2480], 1);
  close(rendered.left[2640], .25);
  close(rendered.left[3320], .125);
  assert(rendered.left.slice(0, 800).every(x => x === 0));
  assert(rendered.right.every((v, i) => v === -.5 * rendered.left[i]));
  const repeated = await bounceSampler(track, take.notes, options, {duration: take.duration});
  assert.deepEqual(rendered, repeated);
  sampler.dispose();
}

{
  const ctx = new MockContext(), sampler = createSampler(ctx, {context: ctx}, {polyphony: 1});
  const input = mono(filled(100, .5));
  sampler.setSample(input, {loop: true, release: 1});
  sampler.startRecording();
  sampler.noteOn(1, 60);
  ctx.currentTime = .1;
  sampler.noteOn(2, 60);
  ctx.currentTime = .2;
  sampler.panic();
  const take = sampler.stopRecording();
  assert.equal(take.notes[0].cut, .1);
  const file = await bounceSampler(input, take.notes, sampler.options);
  assert.equal(file.left.length, 1616); // both cut voices use 2 ms safety, not a 1 s tail
  assert.equal(file.left[900], .5);
  sampler.dispose();
}
{
  // A burst can reuse many IDs before the audio clock advances one block.
  // Discarded silent keys and hard-stopped tails must not inflate polyphony.
  for (const spacing of [0, .00001]) {
    const ctx = new MockContext(), sampler = createSampler(ctx, {context: ctx}, {polyphony: 16});
    const input = mono(filled(40, 1));
    sampler.setSample(input, {loop: true, release: .005});
    sampler.startRecording();
    for (let i = 0; i < 600; ++i) {
      ctx.currentTime = i * spacing;
      sampler.noteOn(i, 60, .0625);
    }
    ctx.currentTime = .1;
    const {notes} = sampler.stopRecording();
    const pcm = await bounceSampler(input, notes, sampler.options);
    assert.equal(pcm.left.length, 840);
    assert.equal(pcm.left[400], 1);
    sampler.dispose();
  }
}
console.log('Sampler graph passed 16 simultaneous pointers, 600 steals, audition, ADSR, capture, deterministic bounce and cleanup.');

{
  const left = Float32Array.from({length: 4000}, (_, i) => (i * 17 % 137 - 68) / 100);
  const track = stereo(left, left.map(value => -value), 48000);
  const original = structuredClone(track);
  const raw = await pitchSample(track, 60, {loop: true, attack: 1, sustain: 0});
  assert.deepEqual(raw, track);
  assert.notEqual(raw.left, track.left);
  const down = await pitchSample(track, 48, {gainDb: -6});
  const up = await pitchSample(track, 60, {tune: 1200});
  assert.equal(down.left.length, 8000);
  assert.equal(up.left.length, 2000);
  assert(down.right.every((v, i) => v === -down.left[i]));
  assert.deepEqual(up, await pitchSample(track, 72));
  assert.deepEqual(track, original);
  const converted = await pitchSample(track, 60, {}, {sampleRate: 44100});
  assert.equal(converted.sampleRate, 44100);
  assert.equal(converted.left.length, 3675);
  const event = {note: 60, start: .125, duration: .5};
  const rawOnce = await bounceSampler(track, [event], {release: .3});
  assert.equal(rawOnce.left.length, 10000);
  assert(rawOnce.left.slice(0, 6001).every(value => !value));
  assert.equal(rawOnce.left[7000], track.left[1000]);
  assert(Math.abs(rawOnce.left.at(-1)) < .01);
  const doubled = await bounceSampler(track, [event, event], {}, {duration: .625});
  assert.equal(doubled.left.length, 30000);
  assert.equal(doubled.left[7000], 2 * track.left[1000]);
  assert(doubled.left.some(value => Math.abs(value) > 1));
  assert(doubled.left.slice(10000).every(value => !value));
}

{
  const nyquist = mono(Float32Array.from({length: 9600}, (_, i) => i % 2 ? 1 : -1), 48000);
  for (const note of [72, 108]) {
    const result = await pitchSample(nyquist, note);
    assert(result.left.slice(64, -64).every(v => Math.abs(v) < .00001), 'stopband suppression');
  }
  const steady = mono(filled(9601, .375), 48000);
  for (const note of [2, 42, 65, 72, 120, 127]) {
    const rendered = await pitchSample(steady, note);
    assert.equal(rendered.left, rendered.right);
    assert(rendered.left.every(value => value === .375), 'DC preserved through transposition');
    assert.equal(rendered.left.length, Math.round(9601 * 2 ** ((60 - note) / 12)));
  }
  const loop = mono([1, .8, .3, 0, -.2, -.6, -.7, -1]);
  const note = {note: 60, duration: .1};
  const seam = await bounceSampler(loop, [note], {loop: true, crossfade: 1});
  const hard = await bounceSampler(loop, [note], {loop: true, crossfade: 0});
  assert.equal(seam.left[79], seam.left[80]);
  assert.equal(hard.left[79], -1);
  assert.equal(hard.left[80], 1);
  assert.deepEqual(loop.left, Float32Array.of(1, .8, .3, 0, -.2, -.6, -.7, -1));
  const one = await pitchSample(mono([.125]), 127, {root: 0, tune: 2400});
  assert.equal(one.left.length, 1);
  assert.equal(one.left[0], .125);
}

{
  const one = mono([.5, .25, -.25, -.5]);
  await assert.rejects(pitchSample(one, -1), RangeError);
  await assert.rejects(pitchSample(one, 61, {tune: 2401}), RangeError);
  await assert.rejects(pitchSample(one, 12, {}, {maxFrames: 3}), /frame limit/);
  await assert.rejects(pitchSample(one, 60, {}, {sampleRate: 0}));
  await assert.rejects(bounceSampler(one, []));
  await assert.rejects(bounceSampler(one, [{note: 60, duration: NaN}]));
  await assert.rejects(bounceSampler(one, [{note: 60, duration: .5, start: -1}]));
  await assert.rejects(bounceSampler(one, [{note: 60, duration: .5, velocity: Infinity}]));
  await assert.rejects(bounceSampler(one, Array(129).fill({note: 60, duration: .01})), /overlapping/);
  await assert.rejects(bounceSampler(one, [{note: 60, duration: .02}], {loop: true}, {maxFrames: 160}));
  await assert.rejects(pitchSample(mono([3e38]), 60, {gainDb: 24}), RangeError);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(bounceSampler(one, [], {}, {signal: cancel.signal}), {name: 'AbortError'});
  const mid = new AbortController();
  await assert.rejects(bounceSampler(one, [{note: 69, duration: .3}], {loop: true}, {
    signal: mid.signal, onProgress(p) { if (p > 0 && p < 1) mid.abort(); }
  }), {name: 'AbortError'});
}

{
  let seed = 753;
  const noise = () => Float32Array.from({length: 4093}, () => {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return seed / 2 ** 34;
  });
  const track = stereo(noise(), noise(), 44100);
  const inputs = Array.from({length: 24}, (_, i) =>
    ({note: 49 + i, duration: .128, start: i / 48000, velocity: .5}));
  const progress = [], play = {loop: true, tune: 13, release: .01};
  const result = await bounceSampler(track, inputs, play, {sampleRate: 48000, onProgress: p => progress.push(p)});
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert(progress.every((p, i) => !i || progress[i - 1] <= p));
  assert.equal(result.left.length, 6647);
  assert(result.left.every(Number.isFinite));
  assert(result.right.every(Number.isFinite));
  assert.notDeepEqual(result.left, result.right);
  assert.deepEqual(result, await bounceSampler(track, inputs, play, {sampleRate: 48000}));
}
console.log('Offline sampler passed pitch, rate, anti-alias, looping, release, cancellation and repeated 24-voice stereo checks.');
