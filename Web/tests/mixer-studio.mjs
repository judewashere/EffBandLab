// Exercise the distributed single-file interface and the actual Blob worker.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeWav} from '../engine/wav-reader.js';
import {encodeWav} from '../engine/index.js';
import {decoded} from './decoded.mjs';

export async function mixerChecks({$, click, idle, input, load, save, takes, until, storage, failures, context}) {
  const fire = (el,t) => el.dispatchEvent(new window.Event(t,{bubbles:true}));
  const rows = () => [...$('layerList').children];
  const button = (i,name) => rows()[i].querySelector('.'+name).click();
  const playing = () => $('play').getAttribute('aria-label') === 'Pause';
  async function inspect() {
    if (!playing()) {
      const count = takes.length;
      click('play');
      await until(()=>takes.length > count,'play edited mix');
    }
    return takes.at(-1).buffer;
  }
  const path = file => new URL('../'+file,import.meta.url);
  click('reset');
  await idle();
  input('trackChoice','vocal','change');
  await idle();
  assert.equal($('studio').dataset.tool,'Layers');
  assert.equal(rows().length,2);
  assert.equal(rows()[0].querySelector('strong').textContent,'Spoken vocal');
  assert.equal($('layerVolume').value,'0');
  click('original');
  input('seek',.25);
  const rendered = await inspect();
  const surf = decoded(readFileSync(path('mixer/surf.flac')));
  const total = decoded(readFileSync(path('demo/dream.flac')));
  const voice = [0,1].map(i=>total.getChannelData(i).map((x,j)=>x-surf.getChannelData(i)[j]));
  for(const i of [0,1]) assert.deepEqual(rendered[i],total.getChannelData(i));
  button(0,'solo');
  assert.equal($('export').disabled,true);
  await idle();
  assert.equal(playing(),true);
  assert.equal(takes.at(-1).offset,6);
  for (const i of [0,1]) assert.deepEqual((await inspect())[i],voice[i]);
  button(0,'mute');
  await idle();
  assert.equal($('silentMix').hidden,false);
  assert((await inspect())[0].every(x=>x===0));
  button(0,'mute');
  button(0,'solo');
  await idle();
  assert.equal($('silentMix').hidden,true);
  for(const i of [0,1]) assert.deepEqual((await inspect())[i],total.getChannelData(i));
  console.log('Two vocal demo stems re-sum exactly over all 2,116,800 samples. Solo, mute, silence and playhead retention passed.');
  click('play');

  // Make a live series of fast edits and undo just the final control.
  button(1,'layerSelect');
  for(const n of [-15,-10,-20,2,6,-3])input('layerVolume',n);
  fire($('layerVolume'),'change');
  input('layerPan',100);
  fire($('layerPan'),'change');
  await idle();
  const balanced = await inspect();
  assert.deepEqual(balanced[0],voice[0]);
  for (let j=0;j<balanced.frames;j+=13) {
    const expected = voice[1][j]+surf.getChannelData(1)[j]*10**(-3/20);
    assert(Math.abs(balanced[1][j]-expected)<1e-7);
  }
  click('undoLayer');
  await idle();
  assert.equal($('layerPan').value,'0');
  assert.equal($('layerVolume').value,'-3');
  click('resetLayer');
  await idle();
  for (const i of [0,1]) assert.deepEqual((await inspect())[i],total.getChannelData(i));
  input('trimStart',4,'change');
  input('trimEnd',.25,'change');
  input('offset',.5,'change');
  await idle();
  const trimmed = await inspect();
  for (let j=0;j<trimmed.frames;j+=13) {
    const index=j+3.5*44100;
    const expected=voice[0][j]+(j>=22050 && j<20.25*44100 ? surf.getChannelData(0)[index] : 0);
    assert(Math.abs(trimmed[0][j]-expected)<1e-7);
  }
  input('trimStart',24,'change');
  assert(!$('message').hidden);
  assert.equal($('trimStart').value,'4');
  click('dismiss');
  input('seek',.125);
  click('align');
  await idle();
  assert.equal($('offset').value,'3');
  click('resetLayer');
  await idle();
  click('play');
  input('layerName','<b>Backing</b>','change');
  assert.equal(rows()[1].querySelector('strong').textContent,'<b>Backing</b>');
  assert(!rows()[1].querySelector('b'));
  assert.equal($('export').disabled,false);
  click('undoLayer');
  assert.equal(rows()[1].querySelector('strong').textContent,'Ocean surf');
  click('duplicateLayer');
  await idle();
  assert.equal(rows().length,3);
  click('deleteLayer');
  await idle();
  assert.equal(rows().length,2);
  click('undoLayer');
  await idle();
  assert.equal(rows().length,3);
  click('deleteLayer');
  await idle();
  assert.equal(rows().length,2);
  console.log('Rapid volume, pan, trim, invalid trim, align, duplicate, remove and undo passed.');

  const preset = JSON.stringify({displayName:'Lead test',effects:[
    {slug:'gain',params:{gain:-6}},{slug:'unknownEffect',params:{}},
    {slug:'threeBandEq',bypass:true,params:{lowGain:-2,highGain:4}}
  ]});
  button(0,'layerSelect');
  input('layerFx','import','change');
  assert.equal($('bandForm').hidden,false);
  input('bandLink',preset);
  click('bandFetch');
  await until(()=>!$('bandReview').hidden,'layer review');
  assert.match($('bandNotes').textContent,/Skipped/);
  assert.equal($('bandUse').textContent,'Save to layer');
  click('bandUse');
  await idle();
  assert.equal($('presetDialog').open,false);
  assert.equal($('layerFx').selectedOptions[0].textContent,'Lead test');
  assert.equal($('fxList').children.length,0);
  const lead = await inspect();
  for(let i=0;i<lead.frames;i+=13) {
    const expected=voice[0][i]*10**(-6/20)+surf.getChannelData(0)[i];
    assert(Math.abs(lead[0][i]-expected)<2e-7);
  }
  button(1,'layerSelect');
  assert.equal($('layerFx').value,'');
  button(0,'layerSelect');
  input('layerFx','','change');
  await idle();
  click('play');
  click('showFx');
  click('importBand');
  input('bandLink',preset);
  click('bandFetch');
  await until(()=>!$('bandReview').hidden,'master review');
  click('bandUse');
  assert.match($('presetError').textContent,/already|different|unique/i);
  input('bandName','All voices');
  click('bandUse');
  await idle();
  assert.equal($('fxList').children.length,2);
  assert.equal($('fxList').children[1].querySelector('button.power').textContent,'Off');
  assert.equal($('presetActive').textContent,'All voices');
  assert.equal($('intensity').value,'0');
  assert(!JSON.stringify([...storage.values()]).includes('unknownEffect'));
  const controls = () => $('fxList').querySelectorAll('input');
  controls()[0].value = '-2.5';
  fire(controls()[0],'input');
  assert.equal($('presetModified').hidden,false);
  $('fxList').querySelectorAll('.power')[0].click();
  assert.equal($('fxList').querySelectorAll('.power')[0].textContent,'Off');
  $('fxList').querySelector('.effectActions button').click();
  assert.match($('fxList').querySelector('summary').textContent,/EQ3-M/);
  click('clearFx');
  assert.equal($('fxList').children.length,0);
  input('addEffect','4','change');
  await idle();
  assert.equal($('fxList').children.length,1);
  assert.match($('fxList').querySelector('summary').textContent,/reverb/i);
  click('master');
  const wet = await inspect();
  const preview = wet[1];
  const wav = decodeWav(await (await save(32)).blob.arrayBuffer());
  assert.deepEqual(wav.right, preview);
  click('original');
  for(const i of [0,1]) assert.deepEqual((await inspect())[i],total.getChannelData(i));
  click('play');
  console.log('Layer-only preset routing, duplicate-name review, per-effect controls, reordering, dry mix and exact WAV master passed.');

  click('reset');
  await idle();
  click('showLayers');
  click('deleteLayer');
  await idle();
  const a = Float32Array.from({length:88200},(_,i)=>.1*Math.sin(i*.02));
  const b = Float32Array.from({length:48000},(_,i)=>.02*Math.cos(i*.055));
  const files = [new File([encodeWav({left:a,right:a,sampleRate:44100},32)],'<Lead>.wav'),
    new File([encodeWav({left:b,right:b,sampleRate:48000},32)],'Doubles.wav')];
  const choose = (id,data) => {
    Object.defineProperty($(id),'files',{value:data,configurable:true});
    fire($(id),'change');
  };
  choose('file',files);
  assert($('replaceMix').open, 'Removing a layer still leaves an edited project');
  $('replaceMix').close('replace');
  await until(()=>rows().length === 2, 'replace last edited layer');
  await idle();
  assert.equal(rows().length,2);
  assert.equal($('title').textContent,'<Lead>');
  assert.match($('metadata').textContent,/2 LAYERS · 44.1 kHz/);
  assert(!document.querySelector('lead'));
  input('offset',1.5,'change');
  await idle();
  assert.equal((await inspect()).frames,Math.round(3.5*44100));
  click('play');
  const before = $('lufs').textContent;
  choose('layerFiles',[files[1],new File(['RIFFbad'],'bad.wav')]);
  await until(()=>!$('message').hidden,'reject partial addition');
  await idle();
  assert.equal(rows().length,2);
  assert.equal($('lufs').textContent,before);
  click('dismiss');
  load('layerFiles',files[1]);
  await idle();
  assert.equal(rows().length,3);
  click('showFx');
  input('addEffect','1','change');
  await idle();
  for(const name of ['mp3','aac','alac']) {
    const output = decoded(await (await save(name,null,48000)).blob.arrayBuffer());
    assert.equal(output.length,168000);
    assert.equal(output.sampleRate,48000);
    assert.ok(output.getChannelData(0).some(x=>Math.abs(x)>.001));
  }
  choose('file',files);
  assert.equal($('replaceMix').open,true);
  $('replaceMix').returnValue = 'keep';
  $('replaceMix').close();
  await idle();
  assert.equal(rows().length,3);
  choose('file',files);
  $('replaceMix').returnValue = 'replace';
  $('replaceMix').close();
  await until(()=>rows().length===2,'confirmed replace');
  await idle();
  assert.equal(rows().length,2);
  click('showSound');
  click('gainTab');
  assert($('tone').classList.contains('showGain'));
  click('toneTab');
  assert(!$('tone').classList.contains('showGain'));
  assert.deepEqual(failures,[]);
  console.log('Mixed sample rates, transactional additions, layer replacement choices and three converted compressed downloads passed.');
}
