// The shipped UI with a real mastering worker, real WASM live block engine
// and a controllable Web Audio clock. All sound stays in test buffers.
import assert from 'node:assert/strict';
import { createLiveMixer } from '../engine/live.js';
import { decodeWav } from '../engine/wav-reader.js';

export async function productionChecks({$, click, input, idle, until, save, context, downloads, storage}) {
  const traffic = [], sources = [], nodes = [], monitors = [];
  let mixer, id, plan;
  const previous = globalThis.AudioWorkletNode, post = Worker.prototype.postMessage;
  const priorAudio = {createGain:context.createGain,createBuffer:context.createBuffer,
    createBufferSource:context.createBufferSource};
  Worker.prototype.postMessage = function(message, transfer) {
    traffic.push(message.op);
    return post.call(this,message,transfer);
  };
  globalThis.AudioWorkletNode = class {
    constructor(ctx,name,{processorOptions}) {
      assert.equal(name,'eff-live');
      const local = createLiveMixer(processorOptions.module,ctx.sampleRate);
      let monitor;
      if (processorOptions.input) {
        monitors.push(processorOptions.input);
        monitor = local.monitor(processorOptions.input);
      } else mixer = local;
      this.port = {close(){},postMessage(packet,transfer) {
        const message = structuredClone(packet,{transfer});
        switch (message.type) {
          case 'pcm':
            sources.push(message.audio);
            local.setSource(message.id,message.audio);
            break;
          case 'plan': plan = message.plan; local.configure(plan); break;
          case 'start': id = message.id; local.start(message.seconds); break;
          case 'stop': local.stop(); break;
          case 'close': monitor?.close(); local.dispose(); break;
          case 'filter': local.setResampler(message.table.inputRate,message.table); break;
          default: assert.fail('Unexpected live command '+message.type);
        }
      }};
    }
    connect() {}
    disconnect() {}
  };
  context.createGain = () => ({context,connect(){},disconnect(){},gain:{
    setValueAtTime(){},linearRampToValueAtTime(){},cancelScheduledValues(){}
  }});
  context.createBuffer = (n,frames,sampleRate) => {
    const channels = Array.from({length:n},()=>new Float32Array(frames));
    return {numberOfChannels:n,length:frames,sampleRate,
      getChannelData:i=>channels[i],copyToChannel:(x,i)=>channels[i].set(x)};
  };
  context.createBufferSource = () => {
    const node = {connect(){},disconnect(){},playbackRate:{value:1},
      start(){nodes.push(this);},stop(at){this.stopped = at ?? true;}};
    return node;
  };
  const fire = (el,event) => el.dispatchEvent(new window.Event(event,{bubbles:true}));
  const change = (key,value) => input(key,String(value),'change');
  const key = (type,code) => document.dispatchEvent(new window.KeyboardEvent(type,{code}));
  const action = name => $('sampleEditor').querySelector('[data-edit="'+name+'"]');
  const block = () => {
    const left = new Float32Array(128);
    mixer.process(left,new Float32Array(128));
    context.currentTime += 128/context.sampleRate;
    return left;
  };
  const level = n => { for (let i=0;i<n;++i) block(); return block(); };
  const list = () => [...$('fxList').children];
  const frames = () => [Number($('sampleIn').value),Number($('sampleOut').value)];
  try {
    if (!$('reset').disabled) { click('reset'); await idle(); }
    click('demo');
    if ($('replaceMix').open) {
      $('replaceMix').returnValue = 'replace';
      $('replaceMix').close();
    }
    await until(()=>$('title').textContent === 'Stereo test signal','new signal');
    await idle();
    if ($('level').checked) click('level');
    if ($('loop').getAttribute('aria-pressed') === 'true') click('loop');
    click('play');
    await until(()=>mixer?.playing,'live start');
    assert.equal($('liveMode').dataset.mode,'worklet');
    const sequence = id;
    const dry = sources[0].left.slice();
    assert.equal(sources.length,1);
    assert(level(10).some(v=>v !== 0));
    const initial = mixer.time;
    traffic.length = 0;
    click('showLayers');
    click('editInserts');
    change('addEffect',13); // gain
    change('addEffect',1); // compressor
    const slider = list()[0].querySelector('input');
    slider.value = '-7';
    fire(slider,'input');
    fire(slider,'change');
    assert.equal(list().length,2);
    click('routeMaster');
    assert.equal(list().length,0);
    change('addEffect',4); // reverb
    change('addEffect',5); // delay
    input('intensity',28);
    level(26);
    assert.equal(list().length,2);
    assert.deepEqual([plan.tracks[0].fx[0],plan.tracks[0].fx[1],plan.tracks[0].fx[12]],[1,-7,5]);
    assert.deepEqual([plan.master.fx[0],plan.master.fx[12]],[8,9]);
    assert.equal(plan.master.parameters[1],28);
    assert.equal(id,sequence);
    assert.equal(sources.length,1,'Repeated a PCM transfer on a fader edit');
    assert(mixer.time > initial);
    click('routeTrack');
    click('bypassRack');
    assert.equal(plan.tracks[0].fx.length,0);
    assert.equal(plan.master.fx.length,24);
    click('bypassRack');
    list()[0].querySelector('.power').click();
    assert.equal(plan.tracks[0].fx[0],5);
    list()[0].querySelector('.power').click();
    list()[0].querySelector('.effectActions button').click();
    assert.equal(plan.tracks[0].fx[0],5);
    click('original');
    assert(plan.original);
    click('master');
    assert(!plan.original);
    assert.equal($('measureNote').hidden,false);
    assert.deepEqual(traffic,[],'Listening triggered a file render');
    assert.equal(id,sequence,'A live edit restarted playback');

    // Export while a revision is live. Ensure the committed file represents
    // the new chain, including all changes made before pressing Export.
    click('export');
    await until(()=>$('save').open,'commit before export');
    assert(traffic.includes('mix') && traffic.includes('render'));
    const stats = $('summary').textContent;
    assert.match(stats,/28%/);
    change('format','32');
    const count = downloads.length;
    fire($('download'),'submit');
    await until(()=>downloads.length>count,'live export');
    const emitted = decodeWav(await downloads.at(-1).blob.arrayBuffer());
    click('encode');
    const again = decodeWav(await (await save(32)).blob.arrayBuffer());
    assert.deepEqual(emitted.left,again.left);
    assert.deepEqual(sources[0].left,dry);
    assert.equal($('measureNote').hidden,true);

    click('fxPresets');
    assert.equal($('presetTitle').textContent,'Track presets');
    input('presetName','Live channel');
    click('presetSave');
    assert($('presetError').hidden,$('presetError').textContent);
    click('presetClose');
    click('clearFx');
    await idle();
    click('fxPresets');
    change('presetSelect','Live channel');
    click('presetApply');
    await idle();
    assert.equal(list().length,2);
    click('routeMaster');
    assert.match(list()[0].textContent,/reverb/i);
    assert.equal($('intensity').value,'28');
    console.log('Immediate inserts, independent rack presets, no playback rerender and latest-revision export passed.');

    click('showSampler');
    await until(()=>$('sampler').open,'sampler');
    change('sampleIn',3200);
    change('sampleOut',12800);
    $('sampler').querySelector('[data-edge="in"][data-shift="1"]').click();
    assert.deepEqual(frames(),[3201,12800]);
    action('copy').click();
    action('insert').click();
    assert.deepEqual(frames(),[12800,22399]);
    click('sampleUndo');
    assert.deepEqual(frames(),[3201,12800]);
    action('reverse').click();
    action('fadeIn').click();
    click('sampleUndo');
    click('sampleRedo');
    click('sampleFit');
    assert(!$('samplePan').hidden);
    click('sampleListen');
    await until(()=>nodes.length===1,'sample audition');
    assert.equal(nodes[0].buffer.length,9599);
    assert.equal(nodes[0].buffer.getChannelData(0)[0],0);
    assert.equal(nodes[0].buffer.getChannelData(0).at(-1),dry[3201]);
    click('sampleListen');
    click('sampleClose');
    assert($('sampleConfirm').open);
    click('sampleKeep');
    assert($('sampler').open);
    click('instrumentTab');
    click('sampleLoop');
    change('sampleRelease',100);
    change('sampleTune',25);
    click('sampleRecord');
    await until(()=>!$('sampleStop').hidden,'record keys');
    const keys = ['KeyA','KeyD','KeyG','KeyK'];
    for (const note of keys) key('keydown',note);
    await until(()=>nodes.length === 5,'play four notes');
    assert.equal($('sampleKeys').querySelectorAll('[aria-pressed=true]').length,4);
    const rates = nodes.slice(1).map(n => n.playbackRate.value);
    assert(Math.abs(rates.at(-1)/rates[0]-2)<1e-12,'Keyboard octave ratio');
    assert(nodes.slice(1).every(n=>n.loop));
    context.currentTime += .28;
    for (const note of keys) key('keyup',note);
    assert.equal($('sampleKeys').querySelectorAll('[aria-pressed=true]').length,0);
    click('sampleStop');
    await until(()=>!$('performanceBar').hidden,'bounce keys');
    assert.match($('performanceInfo').textContent,/4 notes/);
    click('hearKeys');
    await until(()=>nodes.length===6,'audition keys');
    const printed = nodes.at(-1).buffer;
    assert.equal(printed.length,18240,'Retain the 100 ms release');
    assert(printed.getChannelData(0).some(v => Math.abs(v)>.001));
    click('addKeys');
    await idle();
    assert.equal($('layerList').children.length,2);
    click('editInserts');
    assert.equal(list().length,0);
    const append = [...$('addEffect').options].find(o=>o.textContent.startsWith('Live channel'));
    change('addEffect',append.value);
    await idle();
    assert.equal(list().length,2);
    change('addEffect',append.value);
    await idle();
    assert.equal(list().length,4);
    change('fxTarget',$('fxTarget').options[0].value);
    assert.equal(list().length,2);
    click('routeMaster');
    assert.equal(list().length,2);
    assert.match(list()[1].textContent,/Delay/i);
    click('showSampler');
    await until(()=>$('sampler').open,'sample original');
    change('sampleIn',1200); change('sampleOut',5500);
    action('crop').click();
    assert.deepEqual(frames(),[0,4300]);
    click('sampleReplace');
    await idle();
    assert.equal($('layerList').children.length,2);
    input('layerVolume',-5);
    fire($('layerVolume'),'change');
    await idle();
    click('undoLayer');
    await idle();
    click('undoLayer');
    await idle();
    click('redoLayer');
    await idle();
    click('editSample');
    await until(()=>$('sampler').open,'sample after redo');
    assert.deepEqual(frames(),[0,4300]);
    click('sampleClose');
    click('undoLayer');
    await idle();
    click('editSample');
    await until(()=>$('sampler').open,'sample after undo');
    assert.deepEqual(frames(),[0,dry.length]);
    click('sampleClose');
    click('editSample');
    await until(()=>$('sampler').open,'sampler monitor');
    change('sampleIn',6200);
    change('sampleOut',12400);
    click('instrumentTab');
    change('sampleMonitor','track');
    click('sampleRecord');
    await until(()=>!$('sampleStop').hidden,'monitored recording');
    assert.equal(monitors.length,1);
    assert.equal(monitors[0].track.fx.length,24);
    assert.equal(monitors[0].master.fx.length,24);
    const noteCount = nodes.length;
    key('keydown','KeyA');
    await until(()=>nodes.length>noteCount,'monitored note');
    context.currentTime += .25;
    click('sampleClose');
    assert($('sampleConfirm').open);
    context.currentTime += 5;
    click('sampleKeep');
    await until(()=>!$('performanceBar').hidden,'keep interrupted take');
    assert.match($('performanceInfo').textContent,/1 note/);
    assert($('sampleStop').hidden);
    click('hearKeys');
    await until(()=>nodes.length===noteCount+2,'hear saved note');
    assert(nodes.at(-1).buffer.length < context.sampleRate,'time in confirmation appended silence');
    click('addKeys');
    await idle();
    assert.equal($('layerList').children.length,3);
    click('editInserts');
    assert.equal(list().length,2,'monitor did not inherit inserts');
    click('showLayers');
    click('undoLayer');
    await idle();
    assert.equal($('layerList').children.length,2);
    console.log('Track + master monitoring, safe close during capture and independently routed key layers passed.');
    assert(!JSON.stringify([...storage.values()]).includes('Stereo test signal'),'Stored a track with a preset');
    console.log('Sampler frame edits, undo, dry audition, four-note recording, layer commit and restoration passed.');

    const beforeClear = await (await save(32)).blob.arrayBuffer();
    click('play');
    await until(()=>$('play').getAttribute('aria-label')==='Pause','live playback before emptying');
    assert.equal($('liveMode').dataset.mode,'worklet');
    traffic.length = 0;
    click('deleteLayer');
    assert(!$('measureNote').hidden);
    click('deleteLayer');
    await until(()=>!$('undoRemoval').disabled,'clear live draft');
    assert($('liveMode').hidden && $('measureNote').hidden && $('export').disabled);
    assert.equal($('play').getAttribute('aria-label'),'Play');
    assert(traffic.includes('unload') && !traffic.includes('render'));
    click('undoRemoval');
    await idle();
    assert.equal($('layerList').children.length,1);
    assert.equal($('play').getAttribute('aria-label'),'Play');
    click('undoLayer');
    await idle();
    assert.equal($('layerList').children.length,2);
    assert.deepEqual(await (await save(32)).blob.arrayBuffer(),beforeClear);
    console.log('Removed both layers during live processing and recovered both racks and the exact master.');
  } finally {
    window.dispatchEvent(new window.Event('pagehide'));
    Worker.prototype.postMessage = post;
    globalThis.AudioWorkletNode = previous;
    Object.assign(context,priorAudio);
  }
}
