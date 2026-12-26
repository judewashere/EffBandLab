// Synthetic PCM only. The real studio resampler runs on an isolated
// worker thread and preview voices use a silent in-memory AudioContext.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { createArrangement, renderArrangement, arrangeSnap } from '../engine/arrange.js';
import { createMasteringEngine } from '../engine/index.js';
import { bindArrange } from '../arrange.js';

const rate = 48000;
function layer(n, value, sampleRate = rate) {
  const left = Float32Array.from({length:n},(_,i)=>value ?? (i%239-119)/128);
  const right = Float32Array.from(left,x => -.25*x);
  return {name:'Take '+n,offset:0,trimStart:0,trimEnd:0,muted:true,gainDb:-20,pan:-.8,
    track:{left,right,sampleRate,channels:2}};
}
const edit = (...items) => createArrangement({items,rate});
const channels = ['left','right'];
const pcm = (a,b) => {
  for (const side of channels) assert.deepEqual(a[side], b[side],side+' PCM differs');
};
{
  const item = {...layer(65577),trimStart:17/rate,trimEnd:9/rate,offset:7/rate};
  const original = structuredClone(item), e = edit(item);
  assert.equal(e.first,7);
  assert.equal(e.end,65558);
  const initial = await renderArrangement(e);
  assert.equal(initial.offset,7/rate);
  for (const ch of channels) assert.deepEqual(initial[ch],item.track[ch].slice(17,-9));
  assert.equal(e.dirty,false);
  e.edit({fadeIn:44009,fadeOut:31001,gainDb:-3.5});
  const faded = await renderArrangement(e);
  assert.equal(faded.left[0],-0);
  assert.equal(Math.abs(faded.right.at(-1)),0);
  for (const frame of [8,17,2219,32767,32768,43197,53234,65557]) e.split(frame);
  pcm(await renderArrangement(e),faded);
  assert(e.undo() && e.redo());
  pcm(await renderArrangement(e),faded);
  assert.deepEqual(item,original);
  assert(Object.isFrozen(e.clips) && e.clips.every(Object.isFrozen));
  assert.throws(()=>{e.selected.gainDb=2;},TypeError);
  while (e.undo()) {}
  assert(!e.dirty && e.canRedo);
  const saved = e.clips;
  for (const change of [{gainDb:NaN},{gainDb:13},{length:0},{start:-1},{from:1},
    {fadeOut:1.2},{fadeIn:65552},{start:36000000}]) assert.throws(()=>e.edit(change),RangeError);
  for (const action of [()=>e.remove(),()=>e.split(e.end),()=>e.split(e.first),()=>e.add(9,0,1,0),
    ()=>e.comp(1,0,1),()=>e.crossfade(e.selected.id)]) assert.throws(action,RangeError);
  assert(e.clips===saved && e.canRedo && !e.canUndo);
  const gesture = {};
  for (let start=8; start<300; ++start) e.edit({start},gesture);
  e.endEdit();
  assert(!e.canRedo);
  e.undo();
  assert.equal(e.first,7);
  assert(!e.canUndo);
  for (let i=1; i<=103; ++i) e.edit({start:i});
  let history = 0;
  while (e.undo()) ++history;
  assert.equal(history,96);
}
{
  const a = layer(100,.25), b = layer(120,.75);
  b.track.channels = 1;
  b.offset = 20/rate;
  const e = edit(a,b);
  e.comp(1,7,54,8);
  const result = await renderArrangement(e);
  assert.equal(result.frames,100);
  for (let i=0; i<100; ++i) {
    const at = Math.min(i-27,73-i);
    const w = at <= 0 ? 0 : at >= 7 ? 1 : .5-.5*Math.cos(Math.PI*at/7);
    assert.equal(result.left[i],Math.fround(.25*(1-w)+.75*w));
    assert.equal(result.right[i],Math.fround(-.0625*(1-w)+.75*w));
  }
  const solo = await renderArrangement(e,{audition:{source:1,from:8,to:19}});
  assert.equal(solo.frames,11);
  assert.equal(solo.offset,28/rate);
  assert(solo.left.every(v=>v===.75));
  assert.deepEqual(solo.left,solo.right);
  e.comp(1,79,120,0);
  assert.equal(e.end,140);
  assert.equal((await renderArrangement(e)).left.at(-1),.75);
  const cross = edit(a);
  const first = cross.selected;
  cross.duplicate(59);
  assert.deepEqual(cross.neighbors(),[first]);
  cross.crossfade(first.id);
  const sum = await renderArrangement(cross);
  assert.equal(sum.frames,159);
  assert(sum.left.every(v=>v===.25),'A complementary fade changed a constant signal');
  cross.undo();
  cross.edit({start:103,gainDb:12});
  const gap = await renderArrangement(cross);
  assert(gap.left.slice(100,103).every(v=>v===0));
  cross.add(0,2,40,105);
  assert((await renderArrangement(cross)).peak>1,'overlaps must retain headroom');
  cross.remove();
  pcm(await renderArrangement(cross),gap);
}
{
  // A punch cannot change samples outside its bounds even if its two
  // edges both cut existing split or overlapping fades.
  for (const [start,stop] of [[1,8],[11,87],[40,67],[80,90],[87,99],[99,100]]) {
    const e = edit(layer(100),layer(110,-.25));
    e.edit({fadeIn:47,fadeOut:13});
    e.split(19); e.split(91);
    const before = await renderArrangement(e);
    e.comp(1,start,stop,16);
    const after = await renderArrangement(e);
    for (const ch of channels) {
      assert.deepEqual(after[ch].slice(0,start),before[ch].slice(0,start));
      assert.deepEqual(after[ch].slice(stop),before[ch].slice(stop));
    }
  }
  const grid = {bpm:137,division:4,snap:true};
  for (let i=0; i<7000; ++i) {
    const target = Math.round(i*60*rate/(137*4));
    assert.equal(arrangeSnap(target+102,rate,grid),target);
  }
  assert.equal(arrangeSnap(1323000,44100,{snap:true,bpm:37,division:1}),1358757);
  assert.equal(arrangeSnap(1007.2,rate,{snap:false}),1007);
  assert.throws(()=>arrangeSnap(10,rate,{...grid,bpm:0}));
  const e = edit(layer(1000));
  e.edit({fadeIn:830,fadeOut:415});
  e.split(19);
  const before = e.clips, gesture = {};
  e.edit({length:7},gesture);
  e.edit({length:471},gesture);
  assert.equal(e.selected.fadeOut,415);
  e.edit({length:981},gesture);
  assert.equal(e.clips,before,'dragging a handle back to its origin changed a split fade');
}
{
  const full = edit(layer(1,.1));
  for (let i=1; i<128; ++i) full.duplicate();
  assert.throws(()=>full.duplicate(),/128/);
  assert.equal((await renderArrangement(full)).frames,128);
  const limited = createArrangement({items:[layer(10)],rate},0,10);
  for (let i=1; i<8; ++i) limited.duplicate(0);
  assert.throws(()=>limited.duplicate(0),/shorten/i);
  assert.throws(()=>edit(layer(0)),RangeError);
  assert.throws(()=>edit({...layer(10),offset:Infinity}),RangeError);
  const invalid = layer(200);
  invalid.track.right[7] = NaN;
  await assert.rejects(renderArrangement(edit(invalid)),/invalid audio/);
  const large = edit(layer(98767)), abort = new AbortController();
  await assert.rejects(renderArrangement(large,{signal:abort.signal,onProgress(p){if (p>0) abort.abort();}}),
    {name:'AbortError'});
  const run = renderArrangement(large);
  large.edit({gainDb:8});
  pcm(await run,large.sources[0].track);
}
{
  // Keep one continuous conversion per trimmed take. Splitting a 44.1 kHz
  // source at a nonintegral phase must not move a single output sample.
  const wasm = new URL('../engine/effbandlab.wasm', import.meta.url);
  globalThis.fetch = async url => {
    assert.equal(url.href,wasm.href);
    return new Response(readFileSync(wasm));
  };
  globalThis.Worker = class {
    constructor(url) {
      this.thread = new Worker(new URL('worker-host.mjs',import.meta.url),{workerData:url.href,execArgv:[]});
      this.thread.on('message',data=>this.onmessage({data}));
      this.thread.on('error',error=>this.onerror(error));
    }
    postMessage(data,transfer) { this.thread.postMessage(data,transfer); }
    terminate() { this.thread.terminate(); }
  };
  const engine = await createMasteringEngine();
  try {
    const item = {...layer(92171,undefined,44100),trimStart:157/44100,trimEnd:301/44100,offset:46/rate};
    const original = structuredClone(item), e = edit(item);
    const reference = await engine.mixLayers([{track:item.track,trimStart:item.trimStart,
      trimEnd:item.trimEnd}],rate,e.frameLimit);
    let calls = 0, progress = 0;
    const options = {mixLayers:(...args)=>{++calls;return engine.mixLayers(...args);},onProgress(p) {
      assert(p>=progress && p<=1);
      progress=p;
    }};
    for (const f of [316,332,32769,65539,99801]) e.split(f);
    const result = await renderArrangement(e,options);
    assert.equal(calls,1);
    assert.equal(progress,1);
    assert.equal(result.offset,item.offset);
    pcm(result,reference);
    assert.deepEqual(item,original);
    const second = {...layer(52000,.125,32000),offset:0};
    const multi = edit(item,second,layer(97,.25));
    multi.comp(1,7701,46001,0);
    multi.add(2,0,97,500);
    const converted = await renderArrangement(multi,{mixLayers:options.mixLayers});
    const next = await engine.mixLayers([{track:second.track}],rate,e.frameLimit);
    for (const ch of channels) assert.deepEqual(converted[ch].slice(7701-46,46001-46),next[ch].slice(7701,46001));
    assert.equal(calls,3);
    await assert.rejects(renderArrangement(e),/conversion/);
    await assert.rejects(renderArrangement(e,{mixLayers:async()=>({})}),/unexpected length/);
  } finally { engine.dispose(); }
}
console.log('Timeline PCM, overlap, fade continuity, history, cancellation and real mixed-rate resampling passed.');

// Drive the production dialog through the same handlers used on touch
// screens. No media devices or browser permissions are involved.
{
  const {window} = new JSDOM('<button id="showArrange"></button><dialog id="arrange"></dialog>');
  const {document,Event} = window;
  Object.assign(globalThis,{window,document,requestAnimationFrame:f=>setTimeout(f,7),
    cancelAnimationFrame:id=>clearTimeout(id)});
  const $ = id => document.getElementById(id);
  const dialog = $('arrange');
  dialog.showModal = () => {dialog.open = true;};
  dialog.close = () => {dialog.open = false;dialog.dispatchEvent(new Event('close'));};
  const change = (name,value) => {
    const input = $('arr'+name);
    assert(!input.disabled,name+' disabled');
    input.value = String(value);
    input.dispatchEvent(new Event('change'));
  };
  const click = name => {
    const button = $('arr'+name);
    assert(!button.disabled,name+' disabled');
    button.click();
  };
  const until = async test => {
    for (let i=0; i<500; ++i) {
      if (test()) return;
      await delay(1);
    }
    throw new Error('Timeline timed out / '+$('arrStatus').textContent);
  };
  const voices = [], bus = {}, saves = [], errors = [];
  const context = {
    currentTime:0,state:'running',sampleRate:rate,
    createGain() {
      return {connect(target){assert.equal(target,bus);},disconnect(){},
        gain:{value:1,cancelScheduledValues(){},setValueAtTime(v){this.value=v;},linearRampToValueAtTime(){}}};
    },
    createBuffer(count,n,sampleRate) {
      assert.equal(count,2);
      return {sampleRate,copyToChannel(src,i){assert.equal(src.length,n);this[i]=src.slice();}};
    },
    createBufferSource() {
      return {connect(){},disconnect(){},playbackRate:{},start(){voices.push(this);},
        stop(){this.stopped=true;this.onended?.();}};
    }
  };
  const preview = {pause(){},time:0,bus,async unlock(){return context;}};
  const items = [{...layer(10000),id:51,name:'<b>1</b>'},{...layer(10000,.25),id:52}];
  const mixer = {project:{rate,items},selected:items[0],count:2};
  let succeeds = false, keep = 0, deferred;
  const arrange = bindArrange({preview,mixer,frameLimit:200000,commitLive:async()=>true,
    getTempo:()=>({bpm:120,division:4,beats:4,snap:false}),
    async commit(payload){saves.push(payload);return succeeds;},
    keepScratch:()=>keep,report:e=>errors.push(e),
    mixLayers:()=>new Promise(resolve=>{deferred=resolve;})});
  arrange.sync(false);
  function checkGuard(pending) {
    const event = new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(event);
    assert.equal(arrange.hasDraft,pending);
    assert.equal(event.defaultPrevented,pending);
  }
  checkGuard(false);
  $('arrRuler').getBoundingClientRect = () => ({width:1040,left:0});
  const lanes = $('arrLanes');
  function drag(target,start,moves,cancel = false) {
    const event = x => ({pointerId:23,target,button:0,currentTarget:lanes,
      clientX:x,preventDefault(){}});
    lanes.onpointerdown(event(start));
    for (const x of moves) lanes.onpointermove(event(x));
    if (cancel) lanes.onpointercancel({...event(moves.at(-1)),type:'pointercancel'});
    else lanes.onpointerup({...event(moves.at(-1)),type:'pointerup'});
  }
  let completion = arrange.open();
  await until(()=>dialog.open);
  assert.equal(await arrange.open(),false);
  assert(!dialog.querySelector('b'),'a file name was rendered as HTML');
  change('Units','f');
  drag(lanes.querySelector('[data-clip]'),120,[135,147,150]);
  checkGuard(true);
  assert.equal($('arrAt').value,'300');
  click('Undo');
  assert.equal($('arrAt').value,'0');
  assert($('arrUndo').disabled,'drag created more than one history step');
  checkGuard(false);
  drag(lanes.querySelector('[data-edge=left]'),0,[5,10,18],true);
  assert.equal($('arrFrom').value,'0','touch scroll modified the trim');
  assert($('arrUndo').disabled);
  checkGuard(false);
  drag(lanes.querySelector('[data-edge=left]'),0,[70,90,100]);
  assert.equal($('arrFrom').value,'1000');
  assert.equal($('arrAt').value,'1000');
  drag(lanes.querySelector('[data-edge=right]'),1000,[990,945,930]);
  assert.equal($('arrTo').value,'9300');
  change('Gain',13);
  assert.equal($('arrGain').value,'0');
  assert($('arrStatus').classList.contains('warning'));
  assert.match($('arrInfo').textContent,/gain/);
  change('Cursor',3001);
  click('Snap');
  dialog.dispatchEvent(new window.KeyboardEvent('keydown',{code:'ArrowRight'}));
  assert.equal($('arrCursor').value,'6000');
  dialog.dispatchEvent(new window.KeyboardEvent('keydown',{code:'ArrowLeft'}));
  assert.equal($('arrCursor').value,'0');
  click('Snap');
  change('Cursor',3001);
  for (let i=0;i<11;++i) click('In');
  assert($('arrRuler').textContent.includes('f'),'deep zoom has no frame ruler');
  click('Fit');
  dialog.dispatchEvent(new window.KeyboardEvent('keydown',{code:'KeyS'}));
  assert.equal($('arrClip').options.length,2);
  click('Play');
  await until(()=>voices.length===1);
  assert.deepEqual(voices[0].buffer[0],items[0].track.left.slice(3001,9300));
  window.dispatchEvent(new Event('pagehide'));
  assert(voices[0].stopped);
  click('Comp');
  drag(lanes.querySelector('[data-source="1"]'),510,[449,403,371]);
  assert.equal($('arrA').value,'3710');
  assert.equal($('arrB').value,'5100');
  click('Solo');
  await until(()=>voices.length===2);
  assert.deepEqual(voices[1].buffer[0],items[1].track.left.slice(3710,5100));
  change('Join',0);
  click('Use');
  assert(voices[1].stopped);
  click('Close');
  assert.equal(await completion,false);
  checkGuard(true);
  completion = arrange.open();
  await until(()=>dialog.open);
  assert.match($('arrStatus').textContent,/draft/);
  click('Replace');click('Cancel');
  assert.equal(saves.length,0);
  click('Add');
  await until(()=>saves.length===1 && !$('arrAdd').disabled);
  assert(dialog.open && $('arrStatus').classList.contains('warning'));
  succeeds = true;
  click('Add');
  assert.equal(await completion,true);
  checkGuard(false);
  assert.deepEqual(saves[0],saves[1]);
  const saved = saves[1];
  assert.equal(saved.offset,1000/rate);
  assert.deepEqual(saved.sourceIds,[51,52]);
  assert.equal(saved.target,items[0]);
  assert.equal(saved.track.left.length,8300);
  assert.deepEqual(saved.track.left.slice(2710,4100),items[1].track.left.slice(3710,5100));

  completion = arrange.open();
  await until(()=>dialog.open);
  change('At',87);
  click('Close');
  assert.equal(await completion,false);
  checkGuard(true);
  // A batch append keeps an unfinished edit, its undo stack and the
  // original target. Newly imported stems can supply another phrase.
  const extended = [...items,{...layer(10000,.125),id:53,name:'New stem'}];
  mixer.project = {rate,items:extended};
  mixer.count = extended.length;
  mixer.selected = items[1];
  arrange.sync(false);
  checkGuard(true);
  completion = arrange.open();
  await until(()=>dialog.open);
  assert.equal($('arrAt').value,'87');
  assert.equal($('arrTake').options.length,3);
  assert.equal($('arrUndo').disabled,false);
  click('Close');
  assert.equal(await completion,false);
  const trimmed = extended.map((it,i)=>i ? it : {...it,trimStart:.01});
  mixer.project = {rate,items:trimmed};
  arrange.sync(false);
  checkGuard(false);
  mixer.project = {rate,items:extended};
  arrange.sync(false);
  checkGuard(true);
  completion = arrange.open();
  await until(()=>dialog.open);
  assert.equal($('arrAt').value,'87');
  click('Reset');click('Cancel');
  assert.equal($('arrAt').value,'87');
  checkGuard(true);
  click('Reset');click('Accept');
  checkGuard(false);
  assert.equal($('arrTake').value,'1');
  assert.equal($('arrAt').value,'0');
  change('Gain',-7);
  click('Close');
  assert.equal(await completion,false);
  checkGuard(true);

  // Opens over the recorder before there is a studio project. Negative
  // offset removes only pre-roll. A cancelled draft remains recoverable.
  Object.assign(mixer,{project:null,selected:undefined,count:0});
  arrange.sync(false);
  checkGuard(false);
  const capture = document.createElement('dialog');
  capture.id = 'capture';capture.open = true;
  document.body.append(capture);
  arrange.sync(false);
  checkGuard(false);
  assert($('showArrange').disabled);
  keep = 2;
  const recordings = [{left:items[0].track.left,sampleRate:rate,offset:-77/rate,title:'Chosen'},
    {...items[1].track,offset:82/rate,title:'Alternate'}];
  completion = arrange.open('comp',[],recordings);
  await until(()=>dialog.open);
  assert($('arrReplace').hidden);
  assert.match($('arrInfo').textContent,/2 muted/);
  assert.equal($('arrTo').value,'9923');
  change('Take',1);
  change('A',901);
  change('B',1801);
  change('Join',0);
  click('Use');
  click('Close');
  assert.equal(await completion,false);
  checkGuard(false);
  completion = arrange.open('comp',[],recordings);
  await until(()=>dialog.open);
  click('Add');
  assert.equal(await completion,true);
  assert.equal(saves.length,3);
  const comp = saves.at(-1);
  assert.deepEqual(comp.sourceIds,[]);
  assert(comp.scratch && !comp.target && !comp.replace && comp.offset===0);
  const expected = recordings[0].left.slice(77);
  expected.set(recordings[1].left.subarray(901-82,1801-82),901);
  assert.deepEqual(comp.track.left,expected);
  assert.deepEqual(comp.track.right.slice(0,901),expected.slice(0,901));
  capture.close = ()=>capture.remove();
  capture.close();

  // A late worker response after cancellation must not commit or stick
  // the dialog in its busy state.
  const converted = {...layer(441,undefined,44100),id:64};
  Object.assign(mixer,{project:{items:[converted],rate},selected:converted,count:1});
  arrange.sync(false);
  completion = arrange.open();
  await until(()=>dialog.open);
  click('Add');
  await until(()=>deferred);
  click('Abort');
  deferred(layer(480).track);
  await until(()=>!$('arrAdd').disabled);
  assert.equal(saves.length,3);
  assert(dialog.open);
  click('Close');
  assert.equal(await completion,false);
  assert.deepEqual(errors,[]);
  window.close();
}
console.log('Dialog drag, frame zoom, keyboard, muted preview, failed commit, scratch comp and cancellation passed.');
