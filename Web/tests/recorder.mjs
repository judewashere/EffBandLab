import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {Worker as Thread} from 'node:worker_threads';
import { bindRecorder } from '../recorder.js';
import { createMasteringEngine } from '../engine/index.js';
import { createRecorder, recordingLimit, microphoneWorklet, prepareMicrophone } from '../engine/recording.js';

// Only local Wasm and a synthetic, explicitly installed MediaStream mock.
const wasm = new URL('../engine/effbandlab.wasm', import.meta.url);
const threads = new Set();
globalThis.fetch = async url => {
  assert.equal(url.href, wasm.href);
  return new Response(readFileSync(wasm));
};
globalThis.Worker = class {
  constructor(url) {
    this.thread = new Thread(new URL('worker-host.mjs', import.meta.url), {workerData: url.href});
    threads.add(this.thread);
    this.thread.once('exit', () => threads.delete(this.thread));
    this.thread.on('message', data => this.onmessage({data}));
    this.thread.on('error', error => this.onerror(error));
  }
  postMessage(data, transfer) { this.thread.postMessage(data, transfer); }
  terminate() { this.thread.terminate(); }
};

let Processor, limit;
const blocks=[];
globalThis.AudioWorkletProcessor=class {
  constructor(){this.port={postMessage:(data,transfer)=>blocks.push(structuredClone(data,{transfer}))};}
};
globalThis.registerProcessor=(id,c)=>{assert.equal(id,'eff-microphone');Processor=c;};
microphoneWorklet();
for(const block of [64,128,256,511,8192]) {
  blocks.length=0;
  const frames=18115;
  const input=Float32Array.from({length:frames},(_,i)=>Math.sin(i*.2)*.05);
  const start=73;
  limit=11913;
  const node=new Processor({processorOptions:{frame:start,limit}});
  for(let i=0; i<frames; i+=block) {
    globalThis.currentFrame=i;
    const output=new Float32Array(block).fill(1);
    const more=node.process([[input.subarray(i,i+block)]],[[output]]);
    assert.ok(output.every(x=>x===0),'microphone must never reach speakers');
    if(!more)break;
  }
  assert.equal(blocks.pop(),'end');
  const flat=Float32Array.from(blocks.flatMap(x=>[...x]));
  assert.deepEqual(flat,input.slice(start,start+limit));
}
blocks.length=0;
const manual=new Processor({processorOptions:{frame:73,limit:9999}});
globalThis.currentFrame=0;
manual.process([[new Float32Array(128).fill(.5)]],[[new Float32Array(128)]]);
manual.port.onmessage({data:{stop:true}});
manual.port.onmessage({data:{stop:true}});
assert.deepEqual(blocks,[new Float32Array(55).fill(.5),'end']);
assert.equal(manual.process([],[[new Float32Array(128)]]),false);
assert.equal(recordingLimit(48000,44100,44100,0,.5),24000);
assert.equal(recordingLimit(48000,44100,44100,82000,0),6200);
assert.equal(recordingLimit(44100,44100,44100,0,2),0);
for (const rates of [[7999,44100], [44100,Infinity], [48000,384001]])
  assert.throws(()=>recordingLimit(...rates,50000));
for (const values of [[0], [1.5], [345600001], [20,-1], [20,10,-1], [20,10,NaN]])
  assert.throws(()=>recordingLimit(48000,44100,...values));
for (const rate of [8000,44100,48000,96000,384000]) {
  for (const project of [8000,44100,48000,96000,384000]) {
    const n=recordingLimit(rate,project,100000,159321,.15);
    assert(n>0 && n<=40679 && Math.round(n*(project/rate))+Math.round(.15*project)<=100000);
  }
}
console.log('Recorder starts on the scheduled frame and captures through the final partial block with silent monitoring.');

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function testWindow() {
  const {window} = new JSDOM(html, {url: 'https://local.invalid', pretendToBeVisual: true});
  Object.assign(globalThis, {window, document: window.document, location: window.location});
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = value => {
      if (value !== undefined) dialog.returnValue = value;
      dialog.open = false;
      dialog.dispatchEvent(new window.Event('close'));
    };
  }
  return window;
}
const window=testWindow();
const $=id=>document.getElementById(id);
const dialog=$('capture');
const click=id=>{assert(!$(id).disabled && !$(id).hidden,id+' unavailable');$(id).click();};
let microphone=0, opened=0, phase='allow', streams=[], held, guides=[], worklet, loads=0, guideStops=0;
const mic={
  async getUserMedia(options) {
    ++microphone;
    assert.equal(options.video,false);
    assert.deepEqual(options.audio,{channelCount:1,echoCancellation:false,noiseSuppression:false,autoGainControl:false});
    if(phase==='deny')throw new DOMException('Denied','NotAllowedError');
    if(phase==='slow')await new Promise(done=>{held=done;});
    const track={readyState:'live',addEventListener(n,f){this.interrupt=f;},stop(){this.readyState='ended';}};
    streams.push(track);
    return {getTracks:()=>[track],getAudioTracks:()=>[track]};
  }
};
Object.defineProperty(navigator,'mediaDevices',{value:mic,configurable:true});
const graph=()=>({connect(){},disconnect(){}});
const ctx={
  state:'running',sampleRate:48000,currentTime:10,destination:{},
  audioWorklet:{async addModule(url){assert.match(url,/^blob:/);++loads;}},
  createBuffer:()=>({copyToChannel(){}}),
  createMediaStreamSource:graph,
  createBufferSource:()=>({...graph(),start(...args){guides.push(args);},stop(){++guideStops;}}),
  createGain:()=>({...graph(),gain:{}})
};
globalThis.AudioWorkletNode=class {
  constructor(ctx,name,options) {
    worklet=this;
    this.config=options.processorOptions;
    assert.equal(name,'eff-microphone');
    assert.equal(options.channelCount,1);
    this.port={postMessage:data=>{
      if(data.stop)queueMicrotask(()=>this.port.onmessage?.({data:'end'}));
      else this.config=data;
    },close(){}};
  }
  send(samples) { this.port.onmessage({data:samples}); }
  connect(){}
  disconnect(){}
};
const preview={time:.5,duration:1,selected:{left:new Float32Array(44100),right:new Float32Array(44100),sampleRate:44100},
  pause(){},async unlock(){++opened;return ctx;}};
const mixer={project:{rate:44100},frames:44100,count:1};
const takes=[];
let accept=true;
const engine=await createMasteringEngine();
try {
  const sync=bindRecorder({engine,preview,mixer,frameLimit:88200,keep:async (track,t)=>{if(accept)takes.push({track,t});return accept;}});
  sync(false);
  globalThis.isSecureContext=false;
  for(const id of ['recordHome','recordPlayer','recordLayer']) {
    click(id);
    assert(dialog.open && $('recordStart').hidden);
    assert.match($('micStatus').textContent,/HTTPS.*Safari.*microphone/);
    click('cancelTake');
  }
  globalThis.isSecureContext=true;
  click('recordHome');
  click('cancelTake');
  click('recordPlayer');
  click('cancelTake');
  click('recordLayer');
  assert.equal(microphone,0);
  assert.equal(opened,0);
  phase='deny';
  click('recordStart');
  await delay(1);
  assert.match($('micStatus').textContent,/access is off/);
  assert.equal(streams.length,0);
  phase='slow';
  click('recordStart');
  await delay(1);
  click('cancelTake');
  held();
  await delay(1);
  assert.equal(streams.at(-1).readyState,'ended');
  assert.equal(takes.length,0);
  phase='allow';
  click('recordLayer');
  click('recordStart');
  await delay(1);
  assert.equal(streams.at(-1).readyState,'live');
  assert.equal(worklet.config.limit,72000);
  assert.deepEqual(guides.at(-1),[worklet.config.frame/48000,.5]);
  const test=new Float32Array(25568).fill(.43);
  worklet.send(test);
  click('recordStop');
  await delay(1);
  assert.equal(streams.at(-1).readyState,'ended');
  assert.equal(guideStops,1);
  click('hearTake');
  await delay(1);
  assert.equal($('hearTake').textContent,'Stop');
  accept=false;
  click('keepTake');
  await delay(1);
  assert(dialog.open);
  assert.match($('micStatus').textContent,/mix this take/);
  accept=true;
  click('keepTake');
  await delay(1);
  assert.equal(takes.length,1);
  assert.equal(takes[0].t,.5);
  assert.equal(takes[0].track.sampleRate,48000);
  assert.deepEqual(takes[0].track.left,test);
  assert.equal(takes[0].track.right,takes[0].track.left);
  click('recordLayer');
  $('listenAlong').checked=false;
  click('recordStart');
  await delay(1);
  worklet.send(test);
  streams.at(-1).interrupt();
  await delay(1);
  assert.equal($('keepTake').hidden,false);
  click('cancelTake');
  assert($('takeConfirm').open);
  click('takeContinue');
  await delay(1);
  click('recordLayer');
  click('recordStart');
  await delay(1);
  window.dispatchEvent(new window.Event('pagehide'));
  await delay(1);
  assert(streams.every(s=>s.readyState==='ended'));
  assert.equal(takes.length,1);
  assert.equal(loads,1);
  click('cancelTake');
  assert.equal(dialog.open,false);
  mixer.count=8;
  sync(false);
  assert.equal($('recordLayer').disabled,true);
  console.log('Explicit opt-in, denied and cancelled permission, playhead alignment, listen, retry, interruption, limit and stream release passed. No hardware microphone was used.');
  await deviceChecks(engine);
  await engineChecks(engine);
  await appChecks();
} finally {
  engine.dispose();
  await Promise.all([...threads].map(thread => thread.terminate()));
  window.close();
}

// Run the actual app module against a clean page. Exercise first capture
// and two overdubs, sharing the virtual stream and real worker host above.
async function appChecks() {
  const app = testWindow(), errors = [];
  let expectedRequests = microphone, named = false;
  const media = new app.EventTarget();
  const internal = {kind: 'audioinput', deviceId: 'built-in', label: 'Built-in mic'};
  const usb = {kind: 'audioinput', deviceId: 'stage-usb', label: 'USB mic'};
  const twin = {...usb, deviceId: 'other-usb'};
  let attached = [internal];
  function setDevices(...rows) {
    attached = rows;
    media.dispatchEvent(new app.Event('devicechange'));
  }
  media.enumerateDevices = async () => named ? attached : [{kind: 'audioinput', deviceId: '', label: ''}];
  media.getUserMedia = async options => {
    const {deviceId, ...audio} = options.audio;
    const source = deviceId ? attached.find(row => row.deviceId === deviceId.exact) : internal;
    assert(source, 'UI must not request a missing microphone');
    const stream = await mic.getUserMedia({audio, video: options.video});
    const track = stream.getAudioTracks()[0];
    track.label = source.label;
    track.getSettings = () => ({deviceId: source.deviceId});
    named = true;
    return stream;
  };
  Object.defineProperty(navigator, 'mediaDevices', {value: media, configurable: true});
  const signal = Float32Array.from({length: 36000}, (_, i) => ((i * 31) % 128 - 64) * .001);
  app.addEventListener('error', event => errors.push(event.error));
  globalThis.AudioContext = class {
    constructor() {
      return {...ctx, resume: async () => {}, createChannelSplitter: graph,
        createAnalyser: () => ({...graph(), getFloatTimeDomainData: data => data.fill(0)})};
    }
  };
  async function until(ready, operation) {
    for (let i = 0; i < 500; ++i) {
      if (errors.length) throw errors[0];
      assert($('message').hidden, $('message').textContent);
      if (ready()) return;
      await delay(10);
    }
    throw new Error('Timed out during ' + operation + ' / ' + $('micStatus').textContent);
  }
  try {
    await import('../app.js');
    await until(() => !$('recordHome').disabled, 'studio startup');
    const picker = $('micSource');
    const select = id => {
      picker.value = id;
      assert.equal(picker.value, id);
      picker.dispatchEvent(new app.Event('change'));
    };
    for (const [i, id] of ['recordHome', 'recordPlayer', 'recordLayer'].entries()) {
      click(id);
      assert.equal(microphone, expectedRequests);
      assert($('capture').open && !$('recordStart').hidden);
      assert.equal($('recordOptions').hidden, i === 0);
      if (i === 0) {
        await until(() => !$('findMics').hidden, 'microphone discovery');
        click('findMics');
        await until(() => picker.options.length === 2, 'temporary grant');
        assert.equal(microphone, ++expectedRequests);
        assert.equal(streams.at(-1).readyState, 'ended');
        setDevices(internal, usb, twin);
        await until(() => picker.options.length === 4, 'USB arrival');
        select(usb.deviceId);
        const display = picker.selectedOptions[0].textContent;
        assert.notEqual(display, picker.options[3].textContent);
        setDevices(internal, twin, usb);
        await until(() => picker.options[3].value === usb.deviceId, 'USB reorder');
        assert.equal(picker.selectedOptions[0].textContent, display);
        setDevices(internal, twin);
        await until(() => $('recordStart').disabled, 'missing input guard');
        setDevices(internal, twin, usb);
        await until(() => !$('recordStart').disabled, 'USB reconnection');
        assert.equal(picker.value, usb.deviceId);
      } else if (i === 2) {
        await until(() => $('recordStart').disabled, 'missing input on next take');
        select('');
      }
      if (i === 1) assert.equal($('recordPosition').value, 'now');
      assert.equal(microphone, expectedRequests);
      click('recordStart');
      await until(() => !$('recordStop').hidden, 'recording start');
      assert.equal(microphone, ++expectedRequests);
      assert.match($('activeMic').textContent, i === 2 ? /Built-in/ : /USB mic/);
      if (i === 1) assert.deepEqual(guides.at(-1), [worklet.config.frame / 48000, .375]);
      worklet.send(signal.slice());
      if (i === 1) setDevices(internal, twin);
      else click('recordStop');
      await until(() => !$('keepTake').hidden, 'take finalization');
      if (i === 1) assert.match($('micStatus').textContent, /interrupted/i);
      assert.equal(streams.at(-1).readyState, 'ended');
      click('keepTake');
      await until(() => !$('export').disabled && !$('activity').textContent, 'mix render');
      assert.equal($('layerList').children.length, i + 1);
      assert.equal($('layerList').lastElementChild.querySelector('strong').textContent, 'Vocal take ' + (i + 1));
      if (i === 0) {
        click('demo');
        assert($('replaceMix').open, 'A single recording must not be replaced silently');
        $('replaceMix').close('keep');
        await delay(1);
        assert.equal($('layerList').firstElementChild.querySelector('strong').textContent,'Vocal take 1');
        $('seek').value = .5;
        $('seek').dispatchEvent(new app.Event('input'));
      }
      if (i === 1) assert.equal($('offset').value, '0.375');
    }
    assert.deepEqual(errors, []);
    assert.equal(guideStops, guides.length);
    assert(streams.every(track => track.readyState === 'ended'));
    assert(!JSON.stringify(app.localStorage).includes(usb.deviceId));
    console.log('Full app selected USB from Home, recovered an interrupted overdub at 0.375 s, and added a third take via System default.');
  } finally {
    Object.defineProperty(navigator, 'mediaDevices', {value: mic, configurable: true});
    delete globalThis.AudioContext;
    app.close();
  }
}

async function deviceChecks(engine) {
  const media = new window.EventTarget();
  const studio = {kind: 'audioinput', deviceId: 'usb-1', label: 'USB studio mic'};
  const builtIn = {kind: 'audioinput', deviceId: 'internal', label: 'Built-in mic'};
  const extra = {kind: 'audioinput', deviceId: 'usb-2', label: 'USB studio mic'};
  const cameras = [{kind: 'videoinput', deviceId: 'video', label: 'Camera'},
    {kind: 'audiooutput', deviceId: 'out', label: 'Speakers'}];
  const aliases = ['default', 'communications'].map(deviceId => ({...builtIn, deviceId}));
  const requests = [], virtual = [], starts = [];
  const abort = {name: 'AbortError'};
  let list = [builtIn, studio], behavior, release, enabled = false, contexts = 0, current;
  const notify = () => media.dispatchEvent(new window.Event('devicechange'));
  const hold = () => new Promise(resolve => { release = resolve; });
  const isOpen = () => virtual.some(track => track.readyState === 'live');
  media.getSupportedConstraints = () => ({deviceId: behavior !== 'unsupported'});
  media.enumerateDevices = async () => {
    if (behavior === 'list error') throw new DOMException('Denied', 'SecurityError');
    if (behavior === 'listing') await hold();
    if (!enabled && !isOpen()) return [...cameras, {...studio, deviceId: '', label: ''}];
    return [...aliases, ...cameras, ...list, ...list];
  };
  media.getUserMedia = async ({audio, video}) => {
    const id = audio.deviceId?.exact;
    assert.equal(video, false);
    if (id) assert.deepEqual(audio.deviceId, {exact: id});
    else assert(!Object.hasOwn(audio, 'deviceId'));
    requests.push(id);
    if (behavior === 'denied') throw new DOMException('Denied', 'NotAllowedError');
    if (behavior === 'prompt') await hold();
    const target = id ? list.find(device => device.deviceId === id) : builtIn;
    if (!target) throw new DOMException('Missing', 'OverconstrainedError');
    const actual = behavior === 'ignored' ? builtIn : target;
    const track = current = new window.EventTarget();
    track.readyState = 'live';
    track.id = actual.deviceId;
    track.label = actual.label;
    if (behavior !== 'unverified') track.getSettings = () => ({deviceId: track.id});
    track.stop = () => { track.readyState = 'ended'; };
    virtual.push(track);
    return {getTracks: () => [track], getAudioTracks: () => [track]};
  };
  const install = value => Object.defineProperty(navigator, 'mediaDevices', {value, configurable: true});
  install(media);
  const recorder = engine.createRecorder({
    unlock: () => { ++contexts; return ctx; }, frameLimit: 48000, onStart: data => starts.push(data)
  });
  try {
    const masked = await recorder.listInputs();
    assert.deepEqual(masked, {inputs: [], supported: true, needsPermission: true});
    assert.equal(requests.length, 0);
    let changes = 0;
    const off = recorder.onInputsChanged(() => ++changes);
    notify();
    assert.equal(changes, 1);
    const names = await recorder.enableInputs();
    assert.deepEqual(names.inputs, [builtIn, studio].map(({deviceId, label}) => ({deviceId, label})));
    assert(!names.needsPermission && !isOpen());
    assert.equal(contexts, 0, 'Identifying inputs must not create an audio context');
    assert.equal(requests.length, 1);
    behavior = 'prompt';
    const pending = recorder.enableInputs();
    assert.equal(recorder.state, 'identifying');
    await assert.rejects(recorder.start(), {name: 'InvalidStateError'});
    recorder.cancel();
    await assert.rejects(pending, abort);
    release();
    await delay(1);
    assert(!isOpen(), 'Late microphone access must be released');
    behavior = 'listing';
    const listing = recorder.enableInputs();
    await delay(1);
    assert(isOpen());
    window.dispatchEvent(new window.Event('pagehide'));
    assert(!isOpen());
    await assert.rejects(listing, abort);
    release();
    await delay(1);
    behavior = 'list error';
    await assert.rejects(recorder.enableInputs(), {name: 'SecurityError'});
    assert(!isOpen());
    behavior = 'denied';
    await assert.rejects(recorder.enableInputs(), {name: 'NotAllowedError'});
    await assert.rejects(recorder.start({deviceId: 'usb-1'}), {name: 'NotAllowedError'});
    enabled = true;
    behavior = 'unsupported';
    const before = requests.length;
    await assert.rejects(recorder.start({deviceId: 'usb-1'}), {name: 'NotSupportedError'});
    assert.equal(requests.length, before);
    behavior = 'unverified';
    await assert.rejects(recorder.start({deviceId: 'usb-1'}), {name: 'NotSupportedError'});
    assert(!isOpen());
    behavior = 'ignored';
    await assert.rejects(recorder.start({deviceId: 'usb-1'}), {name: 'OverconstrainedError'});
    assert(!isOpen() && !starts.length);
    behavior = '';
    await assert.rejects(recorder.start({deviceId: 'unplugged'}), {name: 'OverconstrainedError'});
    await assert.rejects(recorder.start({deviceId: 123}), /identifier/);
    assert.equal(requests.length, before + 3, 'A failed selection must never retry the system microphone');

    const record = recorder.start({deviceId: 'usb-1', minimumSeconds: .1});
    await delay(1);
    assert.equal(starts.at(-1).deviceId, 'usb-1');
    assert.equal(starts.at(-1).deviceLabel, studio.label);
    const samples = new Float32Array(4096).fill(.137);
    worklet.send(samples.slice());
    list.push(extra);
    notify();
    await delay(1);
    assert.equal(recorder.state, 'recording');
    assert.equal((await recorder.listInputs()).inputs.length, 3, 'Equal names can have distinct device IDs');
    list = [builtIn, extra];
    notify();
    const interrupted = await record;
    assert.equal(interrupted.reason, 'interrupted');
    assert.equal(interrupted.deviceId, 'usb-1');
    assert.equal(interrupted.deviceLabel, studio.label);
    assert.deepEqual(interrupted.left, samples);
    assert(!isOpen(), 'Unplugged microphone must be stopped even without an ended event');
    const count = changes;
    off();
    notify();
    assert.equal(changes, count);

    // Simulate an OS-level route switch with no devicechange event.
    const switched = recorder.start({deviceId: 'usb-2'});
    await delay(1);
    worklet.send(samples.slice());
    current.id = 'internal';
    worklet.send(new Float32Array(4096).fill(-.9));
    const original = await switched;
    assert.equal(original.reason, 'interrupted');
    assert.deepEqual(original.left, samples, 'No samples from the substituted microphone should be retained');
    assert.equal(original.deviceId, 'usb-2');
    assert(!isOpen());

    // System default remains available when enumeration itself is missing.
    delete media.enumerateDevices;
    assert.equal((await recorder.listInputs()).supported, false);
    await assert.rejects(recorder.enableInputs(), {name: 'NotSupportedError'});
    const system = recorder.start({deviceId: ''});
    await delay(1);
    assert.equal(requests.at(-1), undefined);
    worklet.send(samples.slice());
    recorder.stop();
    const take = await system;
    assert.equal(take.deviceId, builtIn.deviceId);
    assert.equal(take.deviceLabel, builtIn.label);
    assert(!isOpen());
    recorder.onInputsChanged(() => ++changes);
    recorder.dispose();
    notify();
    assert.equal(changes, count, 'Dispose must release device watchers');
    console.log('Virtual microphone discovery, exact routing, hotplug, permission races, interruption and cleanup passed.');
  } finally {
    recorder.dispose();
    install(mic);
  }
}

async function engineChecks(engine) {
  const abort = {name: 'AbortError'};
  const starts = [], meters = [];
  const recorder = engine.createRecorder({
    frameLimit: 6001, unlock: () => ctx,
    onStart: details => starts.push(details), onLevel: details => meters.push(details)
  });
  assert.equal(recorder.state, 'idle');
  const oldRequests = microphone;
  await assert.rejects(recorder.start({projectRate: 48000, offset: 1}), /No space/);
  await assert.rejects(recorder.start({offset: -1}), /Invalid/);
  assert.equal(microphone, oldRequests);
  phase = 'slow';
  const waiting = recorder.start();
  assert.equal(recorder.state, 'requesting');
  assert.equal(microphone, oldRequests + 1, 'Access starts during the user gesture');
  await assert.rejects(recorder.start(), {name: 'InvalidStateError'});
  window.dispatchEvent(new window.Event('pagehide'));
  await assert.rejects(waiting, abort);
  assert.equal(recorder.state, 'idle');
  // A late permission grant for the old capture must not stop its successor.
  phase = 'allow';
  const capturing = recorder.start({projectRate: 44100});
  await delay(1);
  const current = streams.at(-1);
  held();
  await delay(1);
  assert.equal(streams.at(-1).readyState, 'ended');
  assert.equal(current.readyState, 'live');
  assert.equal(recorder.state, 'recording');
  assert.equal(starts[0].mode, 'worklet');
  assert.equal(starts[0].startFrame, Math.ceil((ctx.currentTime + .12) * 48000));
  worklet.send(new Float32Array(4096).fill(.5));
  const last = new Float32Array(4096).fill(-.25);
  last[10] = NaN;
  last[11] = Infinity;
  worklet.send(last);
  const take = await capturing;
  assert.equal(take.reason, 'limit');
  assert.equal(take.frames, 6001);
  assert.equal(take.left.length, 6001);
  assert.equal(take.left[4096 + 10], 0);
  assert.equal(take.left[4096 + 11], 0);
  assert.equal(take.left.at(-1), -.25);
  assert.equal(take.left, take.right);
  assert.equal(take.peak, .5);
  assert.deepEqual(meters.map(x => x.frames), [4096,6001]);
  assert.equal(current.readyState, 'ended');
  const project = await engine.mixLayers([{track: take, offset: .125}], 48000, 13000);
  assert.equal(project.left.length, 6000 + take.frames);
  assert.deepEqual(project.left.subarray(6000), take.left);
  await engine.load(project);
  assert.deepEqual((await engine.render({bypass: 1})).left, project.left);

  const failed = recorder.start({guide: preview.selected});
  await delay(1);
  const guideCount = guideStops;
  worklet.onprocessorerror();
  await assert.rejects(failed, /processor stopped/);
  assert.equal(guideStops, guideCount + 1);
  assert.equal(streams.at(-1).readyState, 'ended');
  assert.equal(worklet.port.onmessage, null);
  for (const stopFirst of [true, false]) {
    for (const event of ['onprocessorerror','onmessageerror']) {
      const interrupted = recorder.start({guide:preview.selected,leadIn:1.75,offset:.025});
      await delay(1);
      const frame = Math.ceil((ctx.currentTime + .12 + 1.75) * ctx.sampleRate);
      assert.equal(worklet.config.frame, frame);
      assert.deepEqual(guides.at(-1),[frame / ctx.sampleRate,.025]);
      const block = new Float32Array(4096).fill(.375);
      worklet.send(block);
      if (stopFirst) recorder.stop();
      if (event === 'onprocessorerror') worklet.onprocessorerror();
      else worklet.port.onmessageerror();
      const recovered = await interrupted;
      assert.equal(recovered.reason,'interrupted');
      assert.deepEqual(recovered.left,block);
      assert.equal(streams.at(-1).readyState,'ended');
      assert.equal(worklet.port.onmessage,null);
    }
  }
  for (const leadIn of [-1,NaN,Infinity,97]) await assert.rejects(recorder.start({leadIn}),/count-in/);
  const originalTimer = globalThis.setTimeout;
  const stalled = createRecorder({unlock:() => new Promise(()=>{})});
  try {
    globalThis.setTimeout = (fn,ms,...rest) => originalTimer(fn, ms === 10000 ? 5 : ms, ...rest);
    await assert.rejects(stalled.start(), {name:'TimeoutError'});
    assert.equal(streams.at(-1).readyState,'ended');
    assert.equal(stalled.state,'idle');
  } finally { globalThis.setTimeout = originalTimer; stalled.dispose(); }
  console.log('Mic setup timeout, partial packet recovery and count-in/guide clock alignment passed.');
  const badData = recorder.start();
  await delay(1);
  worklet.send('corrupt');
  await assert.rejects(badData, /Invalid microphone audio/);
  assert.equal(streams.at(-1).readyState, 'ended');

  // Simulate a phone suspending before its audio thread flushes the tail.
  const lost = recorder.start({guide: preview.selected});
  await delay(1);
  worklet.send(new Float32Array(305).fill(.2));
  worklet.port.postMessage = () => {};
  const priorStops = guideStops;
  window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(guideStops, priorStops + 1);
  assert.equal(streams.at(-1).readyState, 'ended');
  assert.equal(recorder.state, 'stopping');
  const partial = await lost;
  assert.equal(partial.frames, 305);
  assert.equal(partial.reason, 'interrupted');
  const short = recorder.start({minimumSeconds: .1});
  await delay(1);
  worklet.send(new Float32Array(300));
  assert.equal(recorder.stop(), short);
  await assert.rejects(short, /at least/);
  assert.equal(recorder.state, 'idle');
  const again = recorder.start();
  await delay(1);
  worklet.send(Float32Array.of(.25));
  recorder.stop();
  assert.equal((await again).frames, 1);
  recorder.dispose();
  assert.equal(recorder.state, 'disposed');
  await assert.rejects(recorder.start(), {name: 'InvalidStateError'});

  let attempts = 0;
  const retry = {audioWorklet: {addModule() {
    if (!attempts++) throw new Error('Failed to install');
    return Promise.resolve();
  }}};
  await assert.rejects(prepareMicrophone(retry), /Failed/);
  await Promise.all([prepareMicrophone(retry), prepareMicrophone(retry)]);
  assert.equal(attempts, 2, 'A failed module is retryable. Successful installation is shared.');

  let lateModule;
  const pendingContext = {...ctx, audioWorklet: {addModule: () => new Promise(resolve => { lateModule = resolve; })}};
  const pending = createRecorder({unlock: () => pendingContext});
  const arming = pending.start();
  await delay(1);
  window.dispatchEvent(new window.Event('pagehide'));
  await assert.rejects(arming, abort);
  lateModule();
  await delay(1);
  assert.equal(streams.at(-1).readyState, 'ended');
  assert.equal(pending.state, 'idle');
  pending.dispose();

  await fallbackChecks();
  const tied = engine.createRecorder({unlock: () => ctx});
  const result = tied.start();
  await delay(1);
  engine.dispose();
  await assert.rejects(result, abort);
  assert.equal(tied.state, 'disposed');
  assert.throws(() => engine.createRecorder(), /closed/);
  assert(streams.every(track => track.readyState === 'ended'));
  console.log('Engine capture, permission and setup races, exact bounds, recovery, PCM mix, and disposal passed.');
}

async function fallbackChecks() {
  const rate = 48000, n = 4103, block = 2048;
  const fixture = Float32Array.from({length: block * 6}, (_, i) => (i % 751 - 375) / 500);
  let processor, closed = 0;
  const context = {
    ...ctx, currentTime: 0, audioWorklet: null, resume: async () => {}, close() { ++closed; },
    createScriptProcessor(size, inputs, outputs) {
      assert.deepEqual([size, inputs, outputs], [block, 1, 1]);
      return processor = graph();
    }
  };
  globalThis.AudioContext = class { constructor() { return context; } };
  try {
    for (const blocked of [false, true]) {
      context.audioWorklet = blocked ? {addModule: async () => { throw new Error('Blocked'); }} : null;
      const capture = createRecorder({frameLimit: n});
      const result = capture.start({guide: preview.selected});
      await delay(1);
      assert.equal(capture.state, 'recording');
      for (let i = 0; i < fixture.length && processor.onaudioprocess; i += block) {
        const input = fixture.slice(i, i + block);
        const output = new Float32Array(block).fill(1);
        processor.onaudioprocess({
          playbackTime: (i + block) / rate,
          inputBuffer: {getChannelData: () => input},
          outputBuffer: {getChannelData: () => output}
        });
        assert(output.every(x => x === 0));
        input.fill(0); // Legacy host reuses its input buffer after the callback.
      }
      const take = await result;
      assert.equal(take.mode, 'script');
      assert.deepEqual(take.left, fixture.slice(take.startFrame, take.startFrame + n));
      assert.equal(guideStops, guides.length);
      assert.equal(processor.onaudioprocess, null);
      assert.equal(streams.at(-1).readyState, 'ended');
      capture.dispose();
    }
    assert.equal(closed, 2, 'Only private capture contexts are closed.');
  } finally { delete globalThis.AudioContext; }
  console.log('Older-phone PCM fallback passed with absent and blocked AudioWorklet, including silent output.');
}
