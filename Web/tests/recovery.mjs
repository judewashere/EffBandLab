import assert from 'node:assert/strict';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { setTimeout as delay } from 'node:timers/promises';
import { createProjectStore, projectRecovery } from '../engine/recovery.js';
import { createProjectCodec } from '../engine/project.js';

const factory = new IDBFactory();
const codec = createProjectCodec(50000);
const store = createProjectStore(()=>factory);
const controls = {profile:5,intensity:41,autoGain:true,inputGain:-4.5,low:0,mid:0,high:0,
  eqEnabled:true,ceiling:-1,matchAmount:55};
const sample = {left:new Float32Array(12200).fill(.1875),channels:1,sampleRate:24000,title:'Take'};
const other = {...sample,left:new Float32Array(7300).fill(.0625),title:'Reference'};
const clip = {track:sample,name:'Vocal',offset:0,trimStart:0,trimEnd:.01,gainDb:-3,pan:0,muted:false,solo:false};
const session = {project:{name:'Studio',rate:24000,items:[clip,{...clip,offset:.2}]},
  active:0,dryGain:-4,fxBypass:false,controls,reference:other};
const edit = (intensity,source=session) => ({...source,controls:{...source.controls,intensity}});
const meta = {name:'Studio',layers:2};
const save = async (state,current) => store.save(await codec.pack(state),meta,current);
const read = async (entry,previous=false) => codec.decode(await store.load(entry,previous));
async function assets() {
  const [{name}] = await factory.databases();
  return new Promise((resolve,reject)=>{
    const opening = factory.open(name);
    opening.onsuccess = () => {
      const request = opening.result.transaction('audio').objectStore('audio').count();
      request.onsuccess = () => { resolve(request.result); opening.result.close(); };
      request.onerror = () => reject(request.error);
    };
  });
}

await assert.rejects(createProjectStore(()=>undefined).list(),/unavailable/);
assert.equal((await store.list()).length,0);
const first = await save(session);
assert.equal(await assets(),2,'duplicate layers must share their source');
assert.deepEqual((await read(first)).controls, controls);
assert.equal(first.previous,null);
const second = await save(edit(84),first);
assert.equal(second.previous.key,first.latest.key);
const latest = await save(edit(90),second);
assert.equal((await read(latest,true)).controls.intensity,84);
assert.equal((await read(latest)).controls.intensity,90);
assert.equal(await assets(),2);
await assert.rejects(store.remove(second),/changed/);
await assert.rejects(store.load(first),/changed/);

// A new execution context must be able to reuse PCM after checksum validation.
const tab = createProjectStore(()=>factory), otherCodec = createProjectCodec(50000);
const file = await tab.load(latest);
const restored = await otherCodec.decode(file,{onSource:(track,i)=>tab.verified(file,i,otherCodec.media(track))});
const fresh = await tab.save(await otherCodec.pack(edit(25,restored)),meta,latest);
assert.equal(await assets(),2);
const fork = await save(edit(9),latest);
assert.notEqual(fork.id,fresh.id);
assert.equal((await store.list()).length,2);
assert.equal((await read(fork)).controls.intensity,9);
assert.equal((await read(fresh)).controls.intensity,25);
await store.remove(fork);
assert.equal(await assets(),2);

// Simulate a quota error after queuing the PCM but before publishing
// the new index. Neither the old version nor its audio should be lost.
const put = IDBObjectStore.prototype.put;
try {
  IDBObjectStore.prototype.put = function() { throw new DOMException('No space','QuotaExceededError'); };
  const larger = {...session,reference:{...other,left:new Float32Array(32000)}};
  await assert.rejects(save(larger,fresh),{name:'QuotaExceededError'});
} finally { IDBObjectStore.prototype.put = put; }
assert.equal((await read(fresh)).controls.intensity,25);
assert.equal((await read(fresh,true)).controls.intensity,90);
assert.equal(await assets(),2,'failed transaction leaked PCM');
await store.remove(fresh);
assert.equal(await assets(),0);
console.log('Local backup retention, PCM reuse, tab conflicts, quota rollback and deletion passed.');

// No writes without opt-in. Fast edits during an existing save coalesce
// to the most recent revision. A save label must describe that revision.
const writes = [], changes = [], gate = Promise.withResolvers();
let fail = false;
const testStore = {async save(parts,options,current) {
  writes.push(parts);
  if (fail) throw new DOMException('Full','QuotaExceededError');
  if (writes.length===1) await gate.promise;
  return store.save(parts,options,current);
}};
const auto = projectRecovery(codec,testStore,s=>changes.push(s),15);
auto.begin(session);
auto.changed(edit(21));
await delay(50);
assert.equal(writes.length,0);
const pending = auto.enable(true);
while (!writes.length) await delay(1);
assert(auto.state().writing);
auto.changed(edit(22));
auto.changed(edit(23));
gate.resolve();
assert(await pending);
assert(auto.state().dirty);
assert(await auto.flush());
assert(!auto.state().dirty);
assert.equal(writes.length,2);
assert.equal((await read(auto.state().current)).controls.intensity,23);
assert.equal((await read(auto.state().current,true)).controls.intensity,21);
fail = true;
auto.changed(edit(24));
assert(!await auto.flush());
assert.equal(auto.state().error.name,'QuotaExceededError');
assert(auto.state().dirty);
await delay(60);
assert.equal(writes.length,3,'automatic retry loop on exhausted quota');
fail = false;
assert(await auto.flush(true));
assert(!auto.state().dirty && !auto.state().error);
auto.begin(session);
assert(!auto.state().autosave,'different sources require a new opt-in');
auto.changed(edit(34));
await auto.flush();
await delay(45);
assert.equal(writes.length,4);
assert(changes.some(s=>s.writing && s.dirty));
console.log('Opt-in, queued autosave, latest-only status, failure recovery and session isolation passed.');
