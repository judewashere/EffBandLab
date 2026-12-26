// Use the real layer worker. The only audio sources here are deterministic
// test arrays. Node zlib, Python zipfile and independent RIFF reads verify output.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { crc32 } from 'node:zlib';
import { createMasteringEngine } from '../engine/index.js';
import { readStemArchive } from '../engine/stem-archive.js';
import { exportStems, stemPlan, stemTitle } from '../engine/stems.js';
import { checkedTempo, defaultTempo, countInSeconds, tapTempo, nearestGrid, clickClock } from '../engine/tempo.js';

assert.equal(checkedTempo({...defaultTempo}),defaultTempo);
assert.equal(countInSeconds({...defaultTempo,countIn:1}),2);
assert.equal(countInSeconds(checkedTempo({...defaultTempo,bpm:30,countIn:4,beats:12})),96);
assert.equal(nearestGrid(.318,{bpm:120,division:4}),.375);
const tap = tapTempo();
assert.equal(tap(1),null);
assert.equal(tap(44),null);
for (const now of [501,1001,1501,2001,3001,3501]) assert.equal(tap(now),120);
assert.equal(tap(6501),null);
assert.equal(tap(6751),240);

// A deterministic audio clock samples the production scheduler at a rate
// deliberately unrelated to BPM. No real timer, speaker or microphone is used.
function schedule(options, until, step = .023) {
  const original = [globalThis.setInterval,globalThis.clearInterval];
  const pulses = [], visuals = [];
  let callback, auto = 0;
  globalThis.setInterval = fn => { callback = fn; return 1; };
  globalThis.clearInterval = () => { callback = null; };
  const context = {
    sampleRate:48000, currentTime:0, destination:{},
    createBuffer(n,size,rate) {
      assert.equal(n,1); assert.equal(rate,48000);
      return {copyToChannel(data) { assert.equal(size,data.length); this.samples = data; }};
    },
    createBufferSource() {
      return {
        connect(where) { assert.equal(where,context.destination); },
        start(when) { pulses.push({when,buffer:this.buffer,node:this}); },
        stop() { this.stopped = true; },
        disconnect() { this.disconnected = true; }
      };
    }
  };
  try {
    const clock = clickClock(context,{tempo:{...defaultTempo,countIn:1},level:.35,start:0,...options,
      onBeat:event=>visuals.push(event),finish:error=>{ assert(!error); auto++; }});
    for (let i=0;i<Math.ceil(until/step) && callback;i++) {
      context.currentTime += step;
      callback();
    }
    clock.stop();
    assert(!callback);
    assert(pulses.every(({node})=>node.stopped && node.disconnected));
    return {pulses,visuals,auto};
  } finally { [globalThis.setInterval,globalThis.clearInterval] = original; }
}
const beats = schedule({start:2.12,count:true,click:false},3);
assert.deepEqual(beats.pulses.map(p=>+p.when.toFixed(5)),[.12,.62,1.12,1.62]);
assert.deepEqual(beats.visuals.map(p=>p.remaining),[4,3,2,1]);
assert.equal(beats.auto,1);
assert.notEqual(beats.pulses[0].buffer,beats.pulses[1].buffer);
assert.equal(beats.pulses[1].buffer,beats.pulses[2].buffer);
const offset = schedule({start:2.12,offset:.375,count:true},3.21);
assert.deepEqual(offset.pulses.map(p=>+p.when.toFixed(5)),[.12,.62,1.12,1.62,2.245,2.745,3.245]);
const long = schedule({tempo:{...defaultTempo,bpm:137,beats:7},duration:300},302);
assert.equal(long.pulses.length,685);
for (const [i,event] of long.pulses.entries()) {
  assert(Math.abs(event.when - i*60/137) < 1e-10);
  assert.equal(long.visuals[i].beat,i%7 + 1);
}
const looping = schedule({duration:.83,offset:.33,loop:true},2.02);
assert.deepEqual(looping.pulses.map(p=>+p.when.toFixed(3)),[.17,.5,1,1.33,1.83,2.16].slice(0,looping.pulses.length));
assert(looping.pulses.length >= 5);
const tiny = schedule({duration:1/48000,loop:true},1);
assert(tiny.pulses.length > 0 && tiny.pulses.length < 18);
const resumed = schedule({duration:30},20,4.3);
assert(resumed.pulses.length < 7);
console.log('Tempo, tap filtering, bar accents, recording count-in, loop boundaries and five-minute clock precision passed.');

function unpack(zip) {
  const paths = execFileSync('python3',['-c',[
    'from io import BytesIO', 'from zipfile import ZipFile', 'import json, sys',
    'z = ZipFile(BytesIO(sys.stdin.buffer.read()))', 'assert z.testzip() is None',
    'assert len(z.namelist()) == len(set(z.namelist()))', 'print(json.dumps(z.namelist()))'
  ].join('\n')],{input:zip,encoding:'utf8'});
  const names = JSON.parse(paths);
  const result = [];
  let p = 0;
  for (const name of names) {
    assert(!/[\\/:*?"<>|\p{Cc}\u202e]/u.test(name));
    assert(Buffer.byteLength(name) <= 210);
    assert.equal(zip.readUInt32LE(p),0x04034b50);
    assert.equal(zip.readUInt16LE(p+6),0x0800);
    assert.equal(zip.readUInt16LE(p+8),0);
    const bytes = zip.readUInt32LE(p+18);
    const end = p+30+zip.readUInt16LE(p+26);
    assert.equal(zip.toString('utf8',p+30,end),name);
    const data = zip.subarray(end,end+bytes);
    assert.equal(crc32(data),zip.readUInt32LE(p+14));
    assert.equal(data.toString('ascii',0,4),'RIFF');
    assert.equal(data.readUInt32LE(4),bytes-8);
    assert.equal(data.readUInt16LE(20),3);
    assert.equal(data.readUInt16LE(22),2);
    assert.equal(data.readUInt16LE(34),32);
    assert.equal(data.readUInt32LE(40),bytes-44);
    const read = side => Float32Array.from({length:(bytes-44)/8},(_,i)=>data.readFloatLE(44+i*8+side*4));
    result.push({name,rate:data.readUInt32LE(24),left:read(0),right:read(1)});
    p = end + bytes;
  }
  return result;
}

const wasm = new URL('../engine/effbandlab.wasm',import.meta.url);
globalThis.fetch = async url => {
  assert.equal(url.href,wasm.href);
  return new Response(readFileSync(wasm));
};
globalThis.Worker = class {
  constructor(url) {
    this.thread = new Worker(new URL('worker-host.mjs',import.meta.url),{workerData:url.href});
    this.thread.on('message',data=>this.onmessage({data}));
    this.thread.on('error',error=>this.onerror(error));
  }
  postMessage(data,transfer) { this.thread.postMessage(data,transfer); }
  terminate() { this.thread.terminate(); }
};
const rate = 48000;
const fx = [{slug:'gain',bypass:false,values:[1,6,0,0,0,0,0,0,0,0,1,0]}];
const mono = Float32Array.from({length:95023},(_,i)=>.6+(i%109)*.0002);
const stereo = {left:mono,right:mono.map(x=>-x),channels:2,sampleRate:rate};
const items = [
  {track:stereo, name:'Lead /<>*.? 🎙', pan:.5,gainDb:6,offset:.5,trimStart:73/rate,trimEnd:121/rate,fx},
  {track:{left:mono,sampleRate:44100,channels:1},name:'Lead /<>*.? 🎙',muted:true,offset:0,fx},
  {track:stereo, name:'../.hidden\u202e\\danger', solo:true,offset:2.125,fx,fxBypass:true},
  {track:stereo, name:'長'.repeat(200), muted:true,offset:3.625,trimEnd:90123/rate}
];
const project = {items,rate}, frameLimit = 1000000;
const reference = structuredClone(project);
const engine = await createMasteringEngine();
try {
  const {plan,layers} = stemPlan(project,frameLimit);
  assert.deepEqual(layers.map(row=>row.audible),[false,false,true,false]);
  const selected = [0,1,2,3], progress = [];
  const make = (options={})=>exportStems({project,frameLimit,mixLayers:engine.mixLayers,mode:'both',selected,...options});
  const data = await make({onProgress:p=>progress.push(p)});
  assert(progress.every((p,i)=>p>=0 && p<=1 && (!i || p>=progress[i-1])));
  assert.equal(progress[0],0);
  assert.equal(progress.at(-1),1);
  assert.equal(data.type,'application/zip');
  const zip = Buffer.from(await data.arrayBuffer());
  const unpacked = unpack(zip);
  if (process.env.EBL_STEM_FIXTURES) {
    const dir = process.env.EBL_STEM_FIXTURES;
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'web-stems.zip'),zip);
    const apple = join(dir,'apple-stems.zip');
    if (existsSync(apple)) {
      const native = await readStemArchive(new File([readFileSync(apple)],'apple-stems.zip'));
      assert.equal(native.entries.length,6);
      const shapes = new Set();
      for (const entry of native.entries) {
        const part = await engine.decodePcm(await native.read(entry));
        shapes.add([part.channels,part.sampleRate,part.left.length].join(':'));
        assert.equal(part.channels,2);
        assert(part.left.length>0);
      }
      assert.equal(shapes.size,1);
      console.log('Imported all six Apple ZIP entries with equal channel counts, rates and frame counts.');
    }
  }
  assert.equal(unpacked.length,8);
  for (const [n,entry] of unpacked.entries()) {
    assert.equal(entry.rate,rate);
    assert.equal(entry.left.length,plan.frames);
    const i = n%4, layer = {...items[i],muted:false,solo:false};
    if (n<4) Object.assign(layer,{pan:0,gainDb:0,fx:null});
    const rendered = await engine.mixLayers([layer],rate,frameLimit,undefined,undefined,true);
    for (const side of ['left','right']) {
      assert.deepEqual(entry[side].subarray(0,rendered.left.length),rendered[side]);
      assert(entry[side].subarray(rendered.left.length).every(x=>x===0));
    }
  }
  assert.equal(unpacked[0].left[24000],mono[73]);
  assert.equal(unpacked[0].left[23999],0);
  assert(unpacked[4].right[24000]<-2);
  assert(Math.abs(unpacked[4].left[24000] * 2 + unpacked[4].right[24000]) < 1e-6);
  assert.deepEqual(unpacked[2].left,unpacked[6].left);
  assert.deepEqual(unpacked[1].left,unpacked[1].right);
  assert.deepEqual(project,reference);
  const a = await make({mode:'dry',selected:[2,2]});
  const b = await make({mode:'dry',selected:[2]});
  assert.deepEqual(await a.arrayBuffer(),await b.arrayBuffer());
  assert.equal(unpack(Buffer.from(await a.arrayBuffer())).length,1);
  for (const pick of [[],[4],[-1],[0.5],['1']]) await assert.rejects(make({selected:pick}));
  await assert.rejects(make({mode:'master'}));
  await assert.rejects(make({frameLimit:2000}));
  for (const at of [0,.05,.5,.9,1]) {
    const control = new AbortController();
    await assert.rejects(make({signal:control.signal,onProgress:p=>{if(p>=at)control.abort();}}),{name:'AbortError'});
  }
  assert.equal(stemTitle('..   .'),'Untitled');
  assert.equal(stemTitle('\u0000hello\\world/'), '_hello_world_');
  console.log('Python ZIP + independent RIFF/CRC checks, 8 dry/processed stems, mixed rates, >0 dBFS headroom, bypass, trims, mute/solo, cancellation and safe names passed.');
} finally { engine.dispose(); }
