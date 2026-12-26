// End-to-end mixer tests with real WebAssembly, synthetic PCM and an
// independently rendered file pass. No microphone, speaker or network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLiveMixer, livePlan } from '../engine/live.js';
import { createRuntime, defaults } from '../engine/runtime.js';
import { mixLayers, planLayers } from '../engine/layers.js';
import { createLiveOutput } from '../live.js';

const wasm = await WebAssembly.compile(readFileSync(new URL('../engine/effbandlab.wasm',import.meta.url)));
const rate = 48000, unit = {...defaults,auto_gain:0,input_gain_db:0,insertHeadroom:true};
const bypass = {...unit,bypass:1};
function stage(op, args, wet = 1) {
  return {values:[op, ...args,...Array(9-args.length).fill(0),wet,1-wet]};
}
const gain = db => stage(1,[db]);
const boost = gain(20*Math.log10(2)), half = gain(-20*Math.log10(2));
const tremolo = stage(14,[3.7,.72,95,0]);
const pitch = stage(13,[0]);
const delay = stage(9,[9,13,.24,.1,100,9000,1,0],.35);
const saturation = stage(11,[4,-1,12500,.03],.32);
const eq = stage(4,[1,1350,2,.7,0]);
function signal(frames, amplitude) {
  return {sampleRate:rate,channels:2,
    left:Float32Array.from({length:frames},(_,i) => amplitude*Math.sin(i*.137)),
    right:Float32Array.from({length:frames},(_,i) => amplitude*Math.sin(i*.051+.7))};
}
function constant(frames, value) {
  const left = new Float32Array(frames).fill(value);
  return {sampleRate:rate,left,right:left,channels:1};
}
function setup(clips, settings = bypass, options = {}) {
  const mixer = createLiveMixer(wasm,rate);
  const media = new Map();
  function configure(items, cfg, opts = {}) {
    const plan = livePlan({items},cfg,rate,t => {
      if (!media.has(t)) {
        media.set(t,media.size+1);
        mixer.setSource(media.get(t),t);
      }
      return media.get(t);
    },opts);
    mixer.configure(plan);
    return plan;
  }
  const plan = configure(clips,settings,options);
  mixer.start(0,false);
  function run(n, sizes = [128]) {
    const left = new Float32Array(n), right = new Float32Array(n);
    for (let i = 0,j = 0; i < n; ++j) {
      const end = Math.min(n,i+sizes[j%sizes.length]);
      mixer.process(left.subarray(i,end),right.subarray(i,end));
      i = end;
    }
    return {left,right,sampleRate:rate};
  }
  return {mixer,run,plan,configure};
}
function match(actual, expected, tolerance = 0) {
  let peak = 0, index = 0;
  for (const side of ['left','right']) {
    const a = actual[side], b = expected[side];
    assert.equal(a.length,b.length);
    for (let j = 0; j < a.length; ++j) {
      const d = Math.abs(a[j]-b[j]);
      if (!Number.isFinite(d)) assert.fail('Nonfinite '+side+' at '+j);
      if (d > peak) { peak = d; index = j; }
    }
  }
  assert(peak <= tolerance,'Peak delta '+peak+' at '+index+' exceeds '+tolerance);
  return peak;
}
async function reference(items, settings) {
  const runtime = createRuntime(wasm);
  const {sources,plan} = planLayers(items,rate,1e6);
  for (const c of plan.active) c.insertHeadroom = true;
  const audio = await mixLayers(plan,runtime,(index,start,n) => {
    const a = sources[index];
    return {left:a.left.subarray(start,start+n),right:a.right.subarray(start,start+n)};
  },()=>{});
  runtime.load(audio);
  return {audio,master:runtime.render(settings)};
}

let high = 0;
const one = signal(19003,.015), two = signal(14910,.018);
const before = structuredClone({one,two});
const routes = [
  {id:1,track:one,trimStart:.003,offset:.007,gainDb:-4,pan:.19,fx:[eq,boost,pitch]},
  {id:2,track:two,trimEnd:.02,pan:-.2,fx:[saturation,delay,tremolo]},
  {id:3,track:one,trimStart:.02,gainDb:-3,fx:[{...boost,bypass:true},half]},
  {id:4,track:one,muted:true,fx:[boost,boost]}
];
for (let i = 0; i < 8; ++i) {
  const settings = {...unit,profile:i,match_enabled:1,match_trim_db:-1,match_width:1.1,
    match_gains_db:[1,0,-1,.5,.5,-1,0,.5,0],fx:[half,eq,saturation]};
  const {audio,master} = await reference(routes,settings);
  const output = setup(routes,settings), n = master.left.length;
  const chunks = output.run(n,[17,127,2,128,2048,501,1]);
  assert(!output.mixer.playing);
  assert.equal(output.mixer.time,n/rate);
  high = Math.max(high,match(chunks,master,1e-7));
  output.mixer.start(0,false);
  match(output.run(n),chunks);
  output.configure(routes,settings,{original:true});
  output.mixer.start(0,false);
  match(output.run(n),audio,1e-7);
  output.mixer.dispose();
}
assert.deepEqual({one,two},before,'Monitoring mutated a source');
console.log('Live and exported layers, latency, 8 profiles, match, bypass, read-only sources. Peak delta',high);

{
  // A peak above unity in a rack must not rescale this or any other sample.
  const hot = constant(6107,.75);
  const items = [{id:1,track:hot,fx:[boost]}];
  const output = setup(items,{...bypass,fx:[half]});
  match(output.run(6107),hot);
  const {audio,master} = await reference(items,{...bypass,fx:[half]});
  assert.equal(audio.left[1000],1.5);
  match(master,hot);
  output.mixer.dispose();
  const runtime = createRuntime(wasm);
  runtime.load(hot);
  const pass = {...bypass,fx:[boost]};
  assert.equal(runtime.render(pass).left[0],1.5);
  assert(runtime.render({...pass,insertHeadroom:false}).left[0] <= 1);
  assert.equal(runtime.render(pass).left[0],1.5);
}
{
  const clip = {id:1,track:constant(5000,.5)}, a = {...bypass,fx:[half]};
  const {configure,mixer,run} = setup([clip]);
  assert(run(600).left.every(v=>v === .5));
  configure([clip],bypass,{loop:true});
  assert(run(128).left.every(v=>v === .5),'Loop toggle caused a dip');
  configure([clip],a,{loop:true});
  const first = run(128);
  configure([clip],bypass,{loop:true});
  const next = run(1500);
  assert(Math.abs(first.left.at(-1)-next.left[0]) < .001,'Overlapping topology changes clicked');
  assert.equal(next.left.at(-1),.5);
  configure([{...clip,fx:[half]}],a,{loop:true});
  assert.equal(run(700).left.at(-1),.125);
  configure([{...clip,fx:[half]}],a,{loop:true,original:true});
  assert.equal(run(520).left.at(-1),.25);
  configure([{...clip,fx:[half],fxBypass:true}],a,{loop:true,original:true});
  assert.equal(run(550).left.at(-1),.5);
  mixer.start((5000-17)/rate,false);
  assert(run(5007).left.every(v=>v === .5));
  assert(Math.abs(mixer.time-4990/rate)<1e-12);
  configure([{...clip,fx:[half],fxBypass:true}],a,{original:true});
  assert.deepEqual(Array.from(run(13).left),[...Array(10).fill(.5),0,0,0]);
  mixer.dispose();
}
{
  const clip = {id:1,track:constant(64000,.1),fx:[tremolo,delay,stage(13,[2])]};
  const monitored = setup([clip]), continuous = setup([clip]);
  monitored.run(1000);
  monitored.configure([{...clip,muted:true}],bypass);
  assert(monitored.run(2600).left.subarray(500).every(x=>x === 0));
  monitored.configure([clip],bypass);
  monitored.run(512);
  continuous.run(4112);
  match(monitored.run(12000),continuous.run(12000));
  monitored.mixer.dispose();
  continuous.mixer.dispose();
}
{
  const frame = constant(1,.1);
  const out = setup([{id:1,track:frame,fx:[pitch]}],bypass,{loop:true});
  assert(out.run(15000).left.every(v=>Math.abs(v-.1)<1e-6));
  out.mixer.stop();
  const faded = out.run(512);
  assert.equal(faded.left.at(-1),0);
  assert(!out.mixer.playing);
  out.mixer.dispose();
}
{
  // Older hosts still run in blocks. Never silently play a baked master
  // just because a browser cannot clone WebAssembly.Module to an AudioWorklet.
  let node, disconnected = false;
  const context = {sampleRate:rate,createScriptProcessor(n,ins,outs) {
    assert.deepEqual([n,ins,outs],[1024,0,2]);
    return node = {connect(){},disconnect(){disconnected = true;}};
  }};
  const events = [];
  const player = await createLiveOutput(context,wasm,{},msg=>events.push(msg));
  const audio = constant(2000,.25), item = {id:5,track:audio};
  const data = [new Float32Array(1024),new Float32Array(1024)];
  const render = () => node.onaudioprocess({outputBuffer:{length:1024,getChannelData:c=>data[c]},playbackTime:0});
  assert.equal(player.mode,'buffered');
  player.configure({project:{items:[item]},settings:bypass});
  player.start(0,2);
  render();
  assert.equal(data[0][1000],.25);
  player.configure({project:{items:[item]},settings:{...bypass,fx:[half]}});
  render();
  assert.equal(data[0][900],.125);
  assert(events.some(e=>e.id === 2 && e.ended));
  player.close();
  assert(disconnected);
}
console.log('Interstage headroom, loop, A/B, continuous mute histories, rapid edits and fallback passed.');


{
  // An arbitrary real-time input has no read-ahead. It gets a separate
  // instance from the transport and must not be written to by the monitor.
  const cfg = {items:[{track:constant(256,.1),id:1,fx:[boost],pan:-.5}]};
  const plan = livePlan(cfg,{...bypass,fx:[half]},rate,()=>0);
  const kernel = createLiveMixer(wasm,rate);
  const path = kernel.monitor({track:plan.tracks[0],master:plan.master});
  const input = Float32Array.from({length:128},(_,i) => .005*i);
  const copy = input.slice(), left = new Float32Array(128), right = left.slice();
  path.process(input,null,left,right);
  assert.deepEqual(input,copy);
  assert.deepEqual(left,copy);
  assert.deepEqual(right,copy.map(v=>v*.5));
  path.process(undefined,undefined,left,right);
  assert(left.every(v=>v === 0) && right.every(v=>v === 0));
  path.close();
  kernel.dispose();
  console.log('Isolated sampler monitoring retained dry input, insert gain, pan and master gain.');
}
