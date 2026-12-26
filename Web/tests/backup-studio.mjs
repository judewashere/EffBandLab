// Round-trip a real multi-layer sampler project through the shipped
// controls, a portable File and two IndexedDB revisions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProjectCodec } from '../engine/project.js';
import { createProjectStore } from '../engine/recovery.js';

export async function backupChecks({$,click,input,load,save,until,idle,downloads,storage}) {
  const codec = createProjectCodec(36000000), store = createProjectStore();
  const dialog = $('backupDialog');
  const first = selector => $('backupList').querySelector(selector);
  const review = async () => {
    await until(()=>!$('backupReview').hidden && !$('confirmReview').disabled || !$('backupError').hidden,'review backup');
    assert($('backupError').hidden,$('backupError').textContent);
  };
  const confirm = async () => {
    await review();
    click('confirmReview');
    await until(()=>!dialog.open || !$('backupError').hidden,'open project');
    assert($('backupError').hidden,$('backupError').textContent);
    await idle();
  };
  const download = async () => {
    const at = downloads.length;
    click('downloadBackup');
    await until(()=>downloads.length>at || !$('backupError').hidden,'backup download');
    assert($('backupError').hidden,$('backupError').textContent);
    assert(downloads[at].name.endsWith('.eblproj'));
    return downloads[at].blob;
  };
  assert.deepEqual(await store.list(),[],'the studio saved without permission');
  const expected = await (await save(32)).blob.arrayBuffer();
  click('backups');
  assert(dialog.open);
  assert(!$('backupAuto').checked);
  click('editProjectName');
  input('projectName','Night session');
  click('applyProjectName');
  assert.equal($('title').textContent,'Night session');
  const backup = await download();
  assert.equal(downloads.at(-1).name,'Night session.eblproj');
  const original = await codec.decode(backup);
  assert.equal(original.project.name,'Night session');
  assert.equal(original.project.items.length,2);
  assert.equal(original.project.items[0].fx.length,2);
  assert.equal(original.project.items[1].fx.length,4);
  assert.equal(original.controls.fx.length,2);
  assert.deepEqual(await store.list(),[],'file download created a local copy');
  click('backupAuto');
  await until(()=>$('backups').dataset.state==='saved' && first('.restoreLatest'),'autosave first');
  click('closeBackups');
  input('intensity',71);
  input('intensity',72);
  input('layerVolume',-7);
  await idle();
  await until(()=>$('backups').dataset.state==='saved' && first('.restorePrevious'),'autosave second');
  click('backups');
  first('.restorePrevious').click();
  await review();
  assert.equal(+$('intensity').value,72,'review replaced pending work');
  click('cancelReview');
  assert(dialog.open);
  first('.restorePrevious').click();
  await confirm();
  assert.deepEqual(await (await save(32)).blob.arrayBuffer(),expected);
  click('backups');
  first('.restoreLatest').click();
  await confirm();
  assert.equal(+$('intensity').value,72);
  assert.equal(+$('layerVolume').value,-7);
  assert.equal($('backupAuto').checked,false);
  assert.equal((await store.list()).length,1);
  click('backups');
  load('backupFile',new File([backup.slice(0,-1)],'incomplete.eblproj'));
  await until(()=>!$('backupError').hidden,'incomplete file');
  assert($('backupReview').hidden);
  assert.equal(+$('intensity').value,72);
  const file = new File([backup],'mix.eblproj');
  load('backupFile',file);
  await review();
  // A valid file can still fail to render on a low-memory device. An
  // aborted candidate worker must leave the current project exportable.
  const send = Worker.prototype.postMessage;
  try {
    Worker.prototype.postMessage = function(data,transfer) {
      if (data.op==='render') throw new Error('Simulated failure during project restore');
      return send.call(this,data,transfer);
    };
    click('confirmReview');
    await until(()=>!$('backupError').hidden,'failed candidate');
    assert.match($('backupError').textContent,/Simulated failure/);
    assert.equal(+$('intensity').value,72);
  } finally { Worker.prototype.postMessage = send; }
  click('cancelReview');
  click('closeBackups');
  await save(32);
  load('file',file);
  await confirm();
  assert.deepEqual(await (await save(32)).blob.arrayBuffer(),expected,'restored WAV differs');
  click('backups');
  first('.removeBackup').click();
  click('cancelReview');
  assert.equal((await store.list()).length,1);
  first('.removeBackup').click();
  click('confirmReview');
  await until(()=>!first('.recoveryRow') && !$('backupProgress').textContent,'remove');
  assert.deepEqual(await store.list(),[]);
  click('closeBackups');
  assert.deepEqual(await (await save(32)).blob.arrayBuffer(),expected);
  assert(!JSON.stringify([...storage.values()]).includes('Stereo test signal'));
  console.log('Two autosaves, corrupt and failed restore rollback, delete confirmation and byte-identical portable WAV re-export passed.');

  const left = new Float32Array(4800).fill(.05);
  const reference = {title:'Short reference',channels:1,sampleRate:48000,left,right:left};
  const invalidMatch = await codec.encode({...original,reference});
  load('file',new File([invalidMatch],'reference.eblproj'));
  await confirm();
  assert.equal($('refName').textContent,reference.title);
  assert.match($('referenceHint').textContent,/paused/);
  assert.deepEqual(await (await save(32)).blob.arrayBuffer(),expected);
  input('intensity',46);
  await idle();
  assert.match($('referenceHint').textContent,/paused/);
  const fixtures = process.env.EBL_PORTABLE_FIXTURES;
  if (fixtures) {
    const apple = new File([readFileSync(join(fixtures,'apple.eblproj'))],'Apple.eblproj');
    const fromMac = await codec.decode(apple);
    load('file',apple);
    await confirm();
    assert.equal($('title').textContent,fromMac.project.name);
    click('backups');
    assert.deepEqual(await codec.decode(await download()),fromMac);
    click('closeBackups');
    console.log('Native backup restored, mastered and re-saved in the web studio with exact dry PCM and settings.');
  }
  console.log('An inaudible or short reference pauses matching without blocking project recovery.');
}
