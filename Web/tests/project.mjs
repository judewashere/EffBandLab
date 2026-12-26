// Synthetic, in-memory PCM only. Node's zlib and LE Buffer methods are
// independent oracles for the cross-platform .eblproj wire format.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { createProjectCodec } from '../engine/project.js';

const controls = {profile:0, intensity:50, autoGain:true, inputGain:-4.5, low:0, mid:0, high:0,
  eqEnabled:true, ceiling:-1, matchAmount:70};
const gain = (db, bypass = false) => ({slug:'gain', bypass, values:[1,db,0,0,0,0,0,0,0,0,1,0]});
const inserts = [gain(-3), gain(1, true)];
function source(frames, sampleRate = 24000, channels = 2, title = 'Backing') {
  const left = new Float32Array(frames).fill(channels === 2 ? .125 : .0625);
  const right = channels === 2 ? new Float32Array(frames).fill(-.25) : left;
  return {left, right, sampleRate, channels, title};
}
const layer = track => ({track, name:track.title, offset:0, trimStart:0, trimEnd:0,
  gainDb:0, pan:0, muted:false, solo:false, fx:[], fxBypass:false});
const project = track => ({project:{name:'Untitled', rate:track.sampleRate, items:[layer(track)]},
  controls, active:0, dryGain:0, fxBypass:false});
function webFixture() {
  const track = source(1200), first = {...layer(track), fx:inserts, muted:true};
  const second = {...layer(track), name:'Backing copy', offset:120/24000, trimStart:60/24000, trimEnd:12/24000,
    gainDb:-6, pan:.3, solo:true, fx:inserts, fxBypass:true};
  return {project:{name:'Web fixture', rate:24000, items:[first, second]}, active:1, dryGain:-2.5,
    controls:{...controls, fx:[gain(-4)]}, fxBypass:false, reference:source(1600, 16000, 1, 'Reference')};
}

const codec = createProjectCodec(500000);
const bytes = async blob => Buffer.from(await blob.arrayBuffer());
const golden = await bytes(await codec.encode(webFixture()));
const grid = {bpm:137,beats:7,division:4,snap:false,countIn:2};
const withGrid = {...webFixture(),tempo:grid};
const v2 = await bytes(await codec.encode(withGrid));
const fixtures = process.env.EBL_PORTABLE_FIXTURES;
if (fixtures) {
  mkdirSync(fixtures, {recursive:true});
  writeFileSync(join(fixtures, 'web.eblproj'), golden);
  writeFileSync(join(fixtures, 'web-tempo.eblproj'), v2);
  const appleGrid = join(fixtures, 'apple-tempo.eblproj');
  if (existsSync(appleGrid)) {
    const result = await codec.decode(new Blob([readFileSync(appleGrid)]));
    assert.deepEqual(result.tempo, grid);
    assert.deepEqual((await codec.decode(await codec.encode(result))).tempo,grid);
    console.log('Read and round-tripped the Apple v2 tempo fixture.');
  }
  console.log('Wrote both web interoperability fixtures.');
}
assert.deepEqual(await codec.decode(new Blob([golden])), webFixture());
assert.deepEqual(await codec.decode(new Blob([v2])),withGrid);
assert.equal(inspect(v2).m.version,2);
const standard = {bpm:120,beats:4,division:1,snap:true,countIn:0};
assert.deepEqual(await bytes(await codec.encode({...webFixture(),tempo:standard})),golden);
for (const bad of [null,{},42,[],{bpm:0},{bpm:300.01},{beats:false},{beats:0},{division:3},{snap:1},
    {countIn:3},{extra:1}]) {
  const tempo = bad?.constructor === Object ? Object.keys(bad).length ? {...grid,...bad} : bad : bad;
  await assert.rejects(codec.encode({...withGrid,tempo}));
}

function inspect(file) {
  assert.equal(file.toString('ascii', 0, 8), 'EBLPROJ1');
  const size = file.readUInt32LE(8);
  assert.ok(size > 0 && size <= 524288);
  const table = file.subarray(16, 16 + size);
  assert.equal(crc32(table), file.readUInt32LE(12));
  const text = table.toString();
  const m = JSON.parse(text);
  let start = 16 + size;
  const pcm = m.sources.map(source => {
    const size = source.frames * source.channels * 4;
    const block = file.subarray(start, start + size);
    assert.equal(block.length, size);
    assert.equal(crc32(block), source.crc32);
    start += size;
    return block;
  });
  assert.equal(start, file.length);
  return {m, pcm, text};
}
const {m, pcm, text} = inspect(golden);
assert.equal(m.sources.length, 2);
assert.deepEqual(m.layers.map(x => [x.source, x.offset, x.trimStart, x.trimEnd]), [[0,0,0,0],[0,120,60,12]]);
assert.deepEqual(m.sources.map(x => x.crc32), [844635636, 3554457395]);
assert.equal(m.reference.source, 1);
assert.equal(m.controls.fx[0].values[1], -4);
for (let i = 0; i < 1200; i++) {
  assert.equal(pcm[0].readFloatLE(4 * i), .125);
  assert.equal(pcm[0].readFloatLE(4 * (1200 + i)), -.25);
}
for (let i = 0; i < 1600; i++) assert.equal(pcm[1].readFloatLE(4 * i), .0625);

// Additional independent fixture emitted by the native Swift test target.
if (fixtures && existsSync(join(fixtures, 'apple.eblproj'))) {
  const file = readFileSync(join(fixtures, 'apple.eblproj'));
  const {m, pcm} = inspect(file);
  const apple = await codec.decode(new Blob([file]));
  const [a, b] = apple.project.items;
  assert.equal(apple.project.name, 'Apple fixture');
  assert.equal(apple.project.rate, 24000);
  assert.equal(apple.dryGain, -2.5);
  assert.equal(apple.active, 1);
  assert.equal(a.track, b.track);
  assert.equal(a.track.left.length, 2400);
  assert.equal(a.track.sampleRate, 24000);
  assert.ok(a.track.left.every(x => x === .125));
  assert.ok(a.track.right.every(x => x === -.25));
  assert.equal(a.name, 'Backing');
  assert.equal(b.name, 'Backing copy');
  assert.equal(a.muted, true);
  assert.equal(b.solo, true);
  assert.equal(b.offset, 120/24000);
  assert.equal(b.gainDb, -6);
  assert.equal(b.pan, .3);
  assert.deepEqual(a.fx, inserts);
  assert.deepEqual(b.fx, inserts);
  assert.deepEqual(apple.controls.fx, [gain(-4)]);
  assert.equal(apple.reference.sampleRate, 16000);
  assert.equal(apple.reference.channels, 2);
  assert.equal(apple.reference.left.length, 1600);
  assert.ok(apple.reference.left.every(x => x === .0625));
  assert.ok(apple.reference.right.every(x => x === -.125));
  const again = inspect(await bytes(await codec.encode(apple)));
  assert.deepEqual(again.m, m);
  assert.deepEqual(again.pcm, pcm);
  console.log('Apple → Web → .eblproj preserves every manifest value and PCM byte.');
}

async function cacheAndSnapshot() {
  const input = webFixture();
  const source = input.project.items[0].track;
  const before = structuredClone(input);
  const parts = await codec.pack(input);
  assert.deepEqual(input, before);
  assert.equal(parts.audio.length, 2);
  assert.ok(parts.header instanceof Blob && parts.audio.every(x => x instanceof Blob));
  assert.deepEqual(await bytes(new Blob([parts.header,...parts.audio])), golden);
  const changed = input.project.items[1];
  changed.name = 'Chorus'; changed.gainDb = 5; input.fxBypass = true;
  changed.track = {...source, title:'Same samples'};
  const second = await codec.pack(input);
  assert.equal(parts.audio[0], second.audio[0]);
  assert.equal(parts.audio[1], second.audio[1]);
  assert.notDeepEqual(await bytes(parts.header), await bytes(second.header));
  // Replacing either channel must invalidate the cache without affecting
  // another layer or the immutable contents of an older recovery copy.
  changed.track = {...source, right:source.right.slice()};
  changed.track.right[0] = 1.5;
  const third = await codec.pack(input);
  assert.equal(third.audio.length, 3);
  assert.equal(third.audio[0], parts.audio[0]);
  assert.notEqual(third.audio[1], parts.audio[0]);
  assert.equal(third.audio[2], parts.audio[1]);
  const previous = await codec.decode(new Blob([parts.header, ...parts.audio]));
  assert.equal(previous.project.items[0].track, previous.project.items[1].track);
  assert.equal(previous.reference.left, previous.reference.right);
  assert.deepEqual(previous, before);
  const current = await codec.decode(new Blob([third.header, ...third.audio]));
  assert.equal(current.project.items[0].track.right[0], -.25);
  assert.equal(current.project.items[1].track.right[0], 1.5);
  assert.equal(current.fxBypass, true);
  // Metadata edits during a background save belong to the next snapshot.
  const pending = codec.encode(input);
  changed.muted = true;
  input.controls.intensity = 100;
  input.controls.fx[0].values[1] = -10;
  input.project.name = 'Later';
  assert.deepEqual(await codec.decode(await pending), current);
}
await cacheAndSnapshot();

// Full dry source retained, precise project-vs-source timing, float bits
// including minus zero, denormals, overload headroom and subarray offsets.
const full = new Float32Array([1234, -0, 2**-149, -100, 0, .125, 3.4028234663852886e38, 4567]);
const cut = source(6, 44100);
cut.left = full.subarray(1, 7);
cut.right = full.subarray(1, 7).slice().reverse();
const timing = project(cut);
timing.project.rate = 48000;
timing.project.name = 'Mix 🎛️  : "A"';
Object.assign(timing.project.items[0], {offset:3.51/48000, trimStart:2.49/44100, trimEnd:3.25/44100,
  gainDb:-60, pan:1, fxBypass:true});
timing.reference = {...cut, title:'Same PCM'};
const timed = await codec.encode(timing);
const timedData = inspect(await bytes(timed));
assert.equal(timedData.m.sources.length, 1);
assert.equal(timedData.m.layers[0].offset, 4);
assert.equal(timedData.m.layers[0].trimStart, 2);
assert.equal(timedData.m.layers[0].trimEnd, 3);
assert.equal(timedData.pcm[0].length, 48);
const restored = await codec.decode(timed);
const clip = restored.project.items[0];
assert.equal(restored.project.name, timing.project.name);
assert.equal(clip.offset, 4 / 48000);
assert.equal(clip.trimStart, 2 / 44100);
assert.equal(clip.trimEnd, 3 / 44100);
assert.deepEqual(clip.track.left, cut.left);
assert.deepEqual(clip.track.right, cut.right);
assert.equal(restored.reference.left, clip.track.left);
assert.equal(restored.reference.title, 'Same PCM');
assert.ok(Object.is(clip.track.left[0], -0));
assert.deepEqual(await bytes(await codec.encode(restored)), await bytes(timed));

const simple = project(source(1, 8000, 1));
simple.reference = null;
simple.project.items[0].track.right = new Float32Array([NaN]); // Mono uses left only.
for (const key of ['fx', 'fxBypass']) delete simple.project.items[0][key];
simple.project.name = '/private/session/' + '🐚'.repeat(257);
simple.project.items[0].name = 'C:\\recordings\\Input\n1';
simple.project.items[0].id = 987654;
simple.project.items[0].deviceId = 'never-export';
simple.project.items[0].track.seed = {path:'/private/immutable.wav'};
simple.project.demo = true;
simple.monitor = 'muted';
const minimal = inspect(await bytes(await codec.encode(simple)));
assert.equal(minimal.pcm[0].length, 4);
assert.equal(minimal.m.name, '🐚'.repeat(256));
assert.equal(minimal.m.layers[0].name, 'Input 1');
assert.deepEqual(minimal.m.layers[0].fx, []);
assert.equal(minimal.m.layers[0].fxBypass, false);
assert.equal(Object.hasOwn(minimal.m, 'reference'), false);
assert.doesNotMatch(minimal.text, /deviceId|never-export|immutable|private|recordings|demo|monitor|987654/);
for (const [label, expected] of [
  ['Lead / Chorus', 'Lead / Chorus'], ['  Room / B / C  ', 'Room / B / C'], ['A \\ B', 'A \\ B'],
  ['../recordings/Part 1.wav', 'Part 1.wav'], ['/private/Studio / Take 1', 'Take 1'],
  ['file:///session/Voice', 'Voice'], ['C:\\Music\\Take 4', 'Take 4']
]) {
  const item = webFixture();
  item.project.name = item.project.items[0].name = item.reference.title = label;
  const saved = await codec.decode(await codec.encode(item));
  assert.equal(saved.project.name, expected);
  assert.equal(saved.project.items[0].name, expected);
  assert.equal(saved.reference.title, expected);
}

const tiny = createProjectCodec(10);
const maxed = project(source(10));
maxed.project.items.push(layer(source(10)));
while (maxed.project.items.length < 8) maxed.project.items.push(layer(maxed.project.items[0].track));
maxed.reference = source(10);
maxed.active = 7;
const maximized = await tiny.encode(maxed);
assert.deepEqual(await tiny.decode(maximized), maxed);
// Nine unique inputs, mixed rates and all 180 effect slots, including
// bypassed stages, must fit without confusing source and timeline units.
const rack = Array.from({length:20}, (_, i) => gain(i - 10.125, i % 3 === 0));
const fullProject = project(source(8));
fullProject.project.rate = 48000;
fullProject.project.items = [8000, 16000, 22050, 44100.125, 48000, 96000, 192000, 384000]
  .map((rate, i) => ({...layer(source(i + 8, rate, 1 + (i % 2), 'Track ' + i)),
    offset:i / 48000, trimStart:1 / rate, trimEnd:2 / rate, fx:rack, fxBypass:i % 2 === 0}));
fullProject.reference = source(16, 24000, 2, 'Reference');
fullProject.controls = {...controls, fx:rack};
fullProject.fxBypass = true;
fullProject.active = 7;
const fullFile = await codec.encode(fullProject);
assert.equal(inspect(await bytes(fullFile)).m.sources.length, 9);
assert.deepEqual(await codec.decode(fullFile), fullProject);
const oneMore = structuredClone(maxed);
oneMore.project.items[6].track = source(1);
await assert.rejects(tiny.encode(oneMore), /limit/);
await assert.rejects(tiny.decode(await codec.encode(oneMore)), /limit/);
for (const n of [0, -1, .5, NaN, Infinity, 345600001]) assert.throws(() => createProjectCodec(n));
for (const bad of [
  x => x.project.items.push(layer(source(1))),
  x => x.project.items[0].offset = .5/24000,
  x => x.project.items[0].offset = -.1/24000,
  x => x.project.items[0].trimStart = 10/24000,
  x => x.project.items[0].track = source(11),
  x => x.project.items[0].track = source(0),
  x => x.project.items[0].track = source(10, 8000),
  x => x.project.items[0].track = source(1, 8000, 3),
  x => x.project.items[0].track.left = new Float64Array(10),
  x => x.project.items[0].track.right = new Float32Array(9),
  x => x.project.items[0].track.left[9] = NaN,
  x => x.project.items[1].track.right[0] = Infinity,
  x => x.reference.left[4] = -Infinity,
  x => x.reference = source(11),
  x => x.controls.fx = [],
  x => x.dryGain = Infinity
]) {
  const input = structuredClone(maxed);
  bad(input);
  await assert.rejects(tiny.pack(input));
}
console.log('Shared immutable PCM, snapshot isolation, trim/rate precision, privacy and device limits passed.');

// Recompute valid checksums after deliberately breaking the manifest so the
// schema is tested separately from byte corruption. No media callback may
// expose a partial recovery when a later reference is bad.
function rebuild(payload, planes = pcm) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(
    typeof payload === 'string' ? payload : JSON.stringify(payload));
  const head = Buffer.alloc(16);
  head.write('EBLPROJ1');
  head.writeUInt32LE(data.length, 8);
  head.writeUInt32LE(crc32(data), 12);
  return new Blob([head, data, ...planes]);
}
let failures = 0;
async function reject(blob) {
  let seen = 0;
  await assert.rejects(codec.decode(blob, {onSource:() => seen++}));
  assert.equal(seen, 0);
  failures++;
}
for (const at of [0, 7, 8, 11, 12, 15, 16, 22, golden.length - 1, golden.length - 6410]) {
  const damaged = Buffer.from(golden);
  damaged[at] ^= 1;
  await reject(new Blob([damaged]));
}
for (const n of [0, 1, 8, 15, 16, 17, 52, golden.length - 1])
  await reject(new Blob([golden.subarray(0, n)]));
await reject(new Blob([golden, new Uint8Array(1)]));
await reject(rebuild(text, pcm.slice().reverse()));
await reject(rebuild(text, [pcm[0], Buffer.alloc(pcm[1].length)]));
for (const payload of [
  '', '{}', 'null', '[[]]', '{', '\ufeff' + text, Buffer.concat([Buffer.from([0x80]), Buffer.from(text)]),
  text.padEnd(524289), text.replace('"low":0', '"low":0,"low":0'),
  text.replace('"controls":', '"controls":null,"controls":'),
  text.replace('"muted":true', '"muted":false,"m\\u0075ted":true'),
  text.replace('"source":0', '"source":0,"source":0'),
  text.replace('[1,-3,', '[1,-1e-400,'),
  text.replace('"low":0', '"low":1e-1000'),
  text.replace('"pan":0', '"pan":1e309'),
  text.replace('"version":1,', '"version":1,,'),
  text.replace('"format"', '"__proto__"'),
  text.slice(0, -1) + ',}'
]) await reject(rebuild(payload));
await codec.decode(rebuild(text.padEnd(524288)));
await codec.decode(rebuild(text.replace('"low":0', '"low":0e-1000')));
await codec.decode(rebuild(text.replace('"low":0', '"low":5e-324')));
for (const select of [x=>x, x=>x.reference, x=>x.controls, x=>x.layers[0],
  x=>x.layers[0].fx[1], x=>x.controls.fx[0], x=>x.sources[0]]) {
  for (const key of Object.keys(select(m))) {
    const wrong = structuredClone(m);
    select(wrong)[key] = null;
    await reject(rebuild(wrong));
    if (select(wrong) === wrong.controls && key === 'fx') continue; // Optional.
    delete select(wrong)[key];
    await reject(rebuild(wrong));
  }
  const extra = structuredClone(m);
  select(extra).unknown = 'unexpected';
  await reject(rebuild(extra));
}

for (const edit of [x=>delete x.tempo, x=>x.version=1, x=>x.version=3, x=>x.tempo.bpm=0,
  x=>x.tempo.bpm=33.3, x=>x.tempo.beats=13, x=>x.tempo.division=0, x=>x.tempo.snap='true',
  x=>x.tempo.countIn=8, x=>x.tempo.extra=false, x=>delete x.tempo.beats]) {
  const candidate = inspect(v2).m;
  edit(candidate);
  await reject(rebuild(candidate));
}
for (const edit of [
  x=>x.format = 'other.project', x=>x.version = 2, x=>x.active = 2, x=>x.active = -.5,
  x=>x.name = '', x=>x.name = '\u2028', x=>x.name = 'x'.repeat(1025), x=>x.name = '\ud801',
  x=>x.rate = 7999.9, x=>x.rate = 384000.1, x=>x.dryGain = 20.01, x=>x.fxBypass = 1,
  x=>x.layers = [], x=>x.layers = Array(9).fill(x.layers[0]),
  x=>x.sources = [], x=>x.sources.push({...x.sources[0]}), x=>x.sources[0].crc32 = 2**32,
  x=>x.sources[0].frames = 0, x=>x.sources[0].frames = 1.25, x=>x.sources[0].frames = 500001,
  x=>x.sources[0].channels = 3, x=>x.sources[0].sampleRate = '24000',
  x=>x.layers[0].name = 'Bad\x7fname', x=>x.layers[0].offset = .05, x=>x.layers[0].offset = 499000,
  x=>x.layers[0].source = -1, x=>x.layers[0].trimStart = 1200, x=>x.layers[1].trimEnd = 1140,
  x=>x.layers[0].gainDb = 12.1, x=>x.layers[0].pan = -1.01, x=>x.layers[0].muted = 'true',
  x=>x.layers[0].solo = 1, x=>x.layers[0].fxBypass = 0, x=>x.layers[0].fx = {},
  x=>x.layers[0].fx = Array(21).fill(gain(0)), x=>x.layers[1].fx[1].values[0] = 17,
  x=>x.layers[0].fx[0].slug = 'https://example.invalid/',
  x=>x.reference.source = 2, x=>x.reference.name = '\u2029',
  x=>x.controls.autoGain = 1, x=>x.controls.inputGain = -20.1,
  x=>x.controls.profile = 8, x=>x.controls.fx = [], x=>x.controls.fx[0].values = []
]) {
  const candidate = structuredClone(m);
  edit(candidate);
  await reject(rebuild(candidate));
}
for (const n of [Infinity, -Infinity, NaN]) {
  const candidate = structuredClone(m), changed = Buffer.from(pcm[1]);
  changed.writeFloatLE(n, changed.length - 4);
  candidate.sources[1].crc32 = crc32(changed);
  await reject(rebuild(candidate, [pcm[0], changed]));
}
console.log(failures + ' malformed, unsupported, corrupted or incomplete projects rejected before commit.');

// The order of an external source table is independent of first layer use.
// Recovery must receive exactly the corresponding source identity and index.
const reversed = structuredClone(m);
reversed.sources.reverse();
reversed.layers.forEach(row => row.source = 1);
reversed.reference.source = 0;
const identities = [];
const restore = await codec.decode(rebuild(reversed, pcm.slice().reverse()), {
  onSource(track, i) {
    assert.equal(i, identities.length);
    identities.push(codec.media(track));
  }
});
assert.equal(identities.length, 2);
assert.equal(identities[0], codec.media(restore.reference));
assert.equal(identities[1], codec.media(restore.project.items[1].track));
const recovered = await codec.pack(restore);
assert.equal(recovered.audio[0], identities[1]);
assert.equal(recovered.audio[1], identities[0]);
assert.deepEqual(await bytes(new Blob([recovered.header, ...recovered.audio])), golden);
const opened = await codec.decode(new File([golden], 'portable.eblproj'));
assert.equal(codec.media(opened.reference), undefined);
const independent = await codec.pack(opened);
assert.equal(codec.media(opened.reference), independent.audio[1]);
assert.deepEqual(await bytes(independent.audio[1]), pcm[1]);

// Exercise partial chunks of both channels and a nonzero byte offset.
// Reading a whole PCM file into one ArrayBuffer would fail this test.
const long = source(400003, 44100);
long.left = new Float32Array(400009).subarray(6);
for (let i = 0; i < long.left.length; ++i) {
  long.left[i] = ((i * 83) % 65521 - 32760) / 32768;
  long.right[i] = ((i * 991) % 42589 - 22000) / 16384;
}
const mix = project(long);
const progress = [];
const steps = {onProgress:p => progress.push(p)};
function assertProgress() {
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.length > 6);
  assert.ok(progress.every((p, i) => p >= 0 && p <= 1 && (!i || p >= progress[i-1])));
  progress.length = 0;
}
function stopMidway() {
  const control = new AbortController();
  return {signal:control.signal, onProgress(p) { if (p >= .25) control.abort(); }};
}
const aborted = {name:'AbortError'};
await assert.rejects(codec.pack(mix, stopMidway()), aborted);
assert.equal(codec.media(long), undefined);
const complete = await codec.encode(mix, steps);
assertProgress();
const info = inspect(await bytes(complete));
for (const i of [0, 131071, 131072, 262144, 393216, long.left.length - 1]) {
  assert.equal(info.pcm[0].readFloatLE(i * 4), long.left[i]);
  assert.equal(info.pcm[0].readFloatLE((i + long.left.length) * 4), long.right[i]);
}
const reads = [];
class LocalFile extends Blob {
  arrayBuffer() { throw new Error('Unbounded read'); }
  slice(start, end) {
    reads.push(end - start);
    return super.slice(start, end);
  }
}
const file = new LocalFile([complete]);
await assert.rejects(codec.decode(file, stopMidway()), aborted);
const partial = reads.length;
reads.length = 0;
const roundTrip = await codec.decode(file, steps);
assertProgress();
assert.ok(partial > 2 && partial < reads.length);
assert.ok(Math.max(...reads) <= 512 * 1024);
assert.equal(reads.reduce((a, b) => a + b), file.size);
assert.deepEqual(roundTrip, mix);
const stop = {signal:AbortSignal.abort()};
await assert.rejects(codec.decode(file, stop), aborted);
await assert.rejects(codec.encode(mix, stop), aborted);
await assert.rejects(codec.pack(mix, stopMidway()), aborted);
const fresh = createProjectCodec(500000);
const pair = await Promise.all([fresh.pack(mix), fresh.pack(mix)]);
assert.equal(pair[0].audio[0], pair[1].audio[0]);
assert.equal(pair[0].audio[0], fresh.media(long));
console.log('Verified asset reuse, cancellation, concurrent save identity and bounded PCM reads passed.');
