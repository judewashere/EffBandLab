import {strict as assert} from 'node:assert';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setTimeout as delay} from 'node:timers/promises';
import {bandLabToken, convertBandLab, effectLabel, validFxRow} from '../bandlab.js';
import {bandLabLimit, fetchBandLab} from '../bandlab-link.js';
import {bindPresets, createPresetLibrary, parsePreset, presetJSON, presetStorageKey} from '../presets.js';

const token = ['a','b','c'].map(c=>c.repeat(32)).join('-');
const link = 'https://www.bandlab.com/effect-presets/'+token;
const payload = {id:'not-saved',displayName:'Open Air',effects:[
  {slug:'expGate',params:{threshold:-56,attack:.001,release:.1}},
  {slug:'unknown',params:{level:.15}},
  {slug:'threeBandEq',params:{midFreq:615,lowGain:-11,highGain:14}},
  {slug:'ddelayPlus2',bypass:true,params:{delayUnitSelection:'delayTimeBeats',delayTimeBeats:'eighthNoteDotted',wet:.21,dry:.81}},
  {slug:'simpleStudioReverb',params:{mix:2.3,size:4.5,color:7},automation:{mix:[.25]}}
]};
const json = JSON.stringify(payload);
for(const site of ['https://www.bandlab.com/','https://bandlab.com/','HTTPS://BANDLAB.COM/api/v1.3/'])
  for (const suffix of ['','-user']) {
    const id=token+suffix;
    assert.equal(bandLabToken(' '+site+'effect-presets/'+id.toUpperCase()+'/?secret=suppress#other '),id);
  }
for(const value of [link+'.json','http://www.bandlab.com/effect-presets/'+token,link.slice(0,-1),
  link.replace('.com','a.com'),link.replace('.com','.com.evil.example'),link.replace('www.','user@'),
  link.replace('https:', 'javascript:'), '//www.bandlab.com/effect-presets/'+token,link+'/more',link+'-member',
  link+'%2f',link+'#a b', link+'?'+'.'.repeat(4100),token,{},42,null]) assert.equal(bandLabToken(value),null);
const item=convertBandLab(json,90);
assert.deepEqual(item.controls.fx.map(s=>s.values[0]),[6,2,9,8]);
assert.equal(item.name,'Open Air');
assert.equal(item.controls.fx[1].values[3],14);
assert.deepEqual(item.controls.fx.map(s=>s.bypass),[false,false,true,false]);
assert.deepEqual(item.controls.fx[2].values.slice(-2),[.21,.81]);
assert.equal(item.controls.fx[2].values[1],500);
assert.equal(convertBandLab(json,120).controls.fx[2].values[1],375);
assert(item.notes.some(x=>x.includes('Skipped unknown')));
assert(item.notes.some(x=>x.includes('Automation')));
assert(item.notes.some(x=>x.includes('90 BPM')));
assert(item.controls.fx.every(x=>validFxRow(x.values)));
for(const shape of [payload.effects,{data:payload},{effectPreset:payload}])
  assert.deepEqual(convertBandLab(JSON.stringify(shape),90).controls,item.controls);
assert.equal(effectLabel('threeBandEq'),'EQ3-M');
for(const [index,slug] of ['cdMaster','bassBoostMastering','enhanceClarity','tapeMaster',
  'naturalMastering','spatialMastering','cinematicMastering','punchMastering'].entries()) {
  const {controls}=convertBandLab(JSON.stringify({mastering:{preset:slug,intensity:'heavy',inputGain:-4.2}}));
  assert.equal(controls.profile,index);
  assert.equal(controls.intensity,100);
  assert.equal(controls.autoGain,false);
  assert.equal(controls.inputGain,-4.2);
}
for(const bad of ['', 'true','[]','{}','not json','null','{"effects":null}','{"effects":[{}]}',
  '{"preset":"unknown"}','{"preset":"Tape","preset":"Fire"}','{"preset":"Tape","intensity":1e-999}',
  '{"mastering":{"preset":"Tape","autoGain":"true"}}','{"effects":[{"slug":"gain","params":{"gain":1e500}}]}',
  JSON.stringify({effects:[{slug:'gain',params:{gain:'loud'}}]}),
  JSON.stringify({effects:[{slug:'gain',params:{gain:1},bypass:0}]}),
  JSON.stringify({effects:Array(21).fill(payload.effects[0])}),
  JSON.stringify({effects:payload.effects, name:'x'.repeat(bandLabLimit)}),
  JSON.stringify({preset:'Tape', label:'🙂'.repeat(65536)}),
  '['.repeat(28)+'0'+']'.repeat(28)]) assert.throws(()=>convertBandLab(bad));
for(const bpm of ['90',NaN,Infinity,19,301]) assert.throws(()=>convertBandLab(json,bpm));

// The exact browser converter is also packaged for JavaScriptCore.
const apple = {};
runInNewContext(readFileSync(new URL('../../Sources/EffBandLabStudio/Resources/Codecs/BandLabImport.js',
  import.meta.url),'utf8'),apple);
assert.deepEqual(JSON.parse(JSON.stringify(apple.convertBandLab(json,90))),item);
const disk={value:null,getItem(){return this.value;},setItem(key,value){assert.equal(key,presetStorageKey);this.value=value;}};
const library=createPresetLibrary(()=>disk), starter=convertBandLab('{"preset":"Tape"}');
library.save('Starter',starter.controls);
assert.equal(JSON.parse(disk.value).version,1);
const saved=library.save(item.name,item.controls);
assert(!disk.value.includes('not-saved'));
assert(!disk.value.includes('unknown'));
assert.equal(JSON.parse(disk.value).version,2);
assert.equal(saved.version,2);
assert.deepEqual(parsePreset(presetJSON(saved)),saved);
assert.deepEqual(createPresetLibrary(()=>disk).items,library.items);
for(const text of [presetJSON(saved).replace('"version":2','"version":1'),
    presetJSON(saved).replace('"values":[6','"values":[0'),
    presetJSON(saved).replace('"values":[6','"values":[1e-999'),
    presetJSON(saved).replace('0.001','1e-400'),
    presetJSON(saved).replace('"bypass":true','"bypass":0'),
    presetJSON(saved).replace('"bypass":true','"bypass":true,"bypass":false')]) {
  assert.notEqual(text,presetJSON(saved));
  assert.throws(()=>parsePreset(text));
}
library.remove(saved);
assert.equal(JSON.parse(disk.value).version,1);
console.log('BandLab format, all mastering profiles, tempo, bounds, app parity and v1/v2 transfers passed.');

const originalFetch=globalThis.fetch;
const calls=[];
let respond=()=>new Response(json,{headers:{'content-type':'application/json'}});
globalThis.fetch=(url,params)=>{calls.push({url,params});return respond(params);};
try {
  await assert.rejects(()=>fetchBandLab('https://example.org/not-bandlab'));
  assert.equal(calls.length,0);
  assert.equal(await fetchBandLab(link+'?private=do-not-send#value'),json);
  const {url,params}=calls[0];
  assert.equal(url,'https://www.bandlab.com/api/v1.3/effect-presets/'+token);
  assert.equal(params.credentials,'omit');
  assert.equal(params.redirect,'error');
  assert.equal(params.cache,'no-store');
  assert.equal(params.referrerPolicy,'no-referrer');
  assert.equal(params.method,'GET');
  assert.deepEqual(params.headers,{Accept:'application/json'});
  assert.equal(params.body,undefined);
  for(const status of [400,401,403,404,410,429,500]){
    respond=()=>new Response('{}',{status});
    await assert.rejects(()=>fetchBandLab(link));
  }
  for (const response of [
    new Response(json,{headers:{'content-length':String(bandLabLimit+1)}}),
    new Response('<html>Sign in</html>'),new Response(new Uint8Array([255])),
    new Response(json+' '.repeat(bandLabLimit)),new Response(null)
  ]) {
    respond=()=>response;
    await assert.rejects(()=>fetchBandLab(link));
  }
  const full=json.padEnd(bandLabLimit,' ');
  respond=()=>new Response(full);
  assert.equal(await fetchBandLab(link),full);

  const {JSDOM}=createRequire(import.meta.url)('jsdom');
  const dom=new JSDOM(readFileSync(new URL('../index.html',import.meta.url),'utf8'),{url:'https://studio.invalid/'});
  const {window}=dom;
  globalThis.window=window;
  globalThis.document=window.document;
  const $=id=>document.getElementById(id), click=id=>$(id).click(), dialog=$('presetDialog');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new window.Event('close'));};
  let used=0;
  const current = ()=>starter.controls;
  const ui=bindPresets({profiles:Array.from({length:8},(_,n)=>({name:'Style '+n})),
    current,hasReference:()=>false,pause:()=>{},apply:()=>used++});
  ui.sync(false);
  ui.openBandLab();
  $('bandLink').value=link;
  let signal;
  respond=opts=>new Promise((resolve,reject)=>{
    signal=opts.signal;
    signal.addEventListener('abort',()=>reject(signal.reason));
  });
  click('bandFetch');
  assert($('bandFetch').disabled);
  click('bandBack');
  await delay(1);
  assert(signal.aborted);
  assert(!$('presetBand').disabled);
  assert.equal($('bandLink').value,'');
  respond=()=>new Response(json);
  click('presetBand');
  $('bandLink').value=link+'?private=do-not-send';
  const count=calls.length;
  click('bandFetch');
  await delay(10);
  assert(!$('bandReview').hidden,$('presetError').textContent);
  assert.equal($('bandStages').children.length,4);
  click('bandEdit');
  $('bandTempo').value=90;
  click('bandFetch');
  assert(!$('bandReview').hidden);
  assert.equal(calls.length,count+1,'tempo changes use the cached preset');
  click('bandStore');
  assert.equal(used,0);
  assert.equal($('presetSelect').value,'Open Air');
  assert.equal($('bandLink').value,'');
  const stored=window.localStorage.getItem(presetStorageKey);
  assert(!stored.includes(token));
  assert(!stored.includes('not-saved'));
  assert.deepEqual(JSON.parse(stored).presets[0],saved);
  click('presetApply');
  assert.equal(used,1);
  ui.open();
  const file = new File([json],'FX.json');
  Object.defineProperty($('presetFile'),'files',{value:[file],configurable:true});
  await $('presetFile').onchange();
  assert(!$('bandReview').hidden);
  $('bandName').value='Offline FX';
  click('bandUse');
  assert.equal(used,2);
  assert.equal(ui.effects.length,2);
  assert.equal(calls.length,count+1);
  dom.window.close();
  console.log('Allowlisted links, privacy, stale requests, response limits, local JSON and review-before-saving passed.');
} finally {
  globalThis.fetch=originalFetch;
}
