// Check the actual offline studio, including project recovery and the real
// mastering worker. The tests generate synthetic PCM and use no audio device.
import assert from 'node:assert/strict';
import { createProjectCodec } from '../engine/project.js';

export async function arrangeChecks({$,click,input,load,until,idle,downloads}) {
  const codec = createProjectCodec(36000000);
  const rate = 48000;
  function layer(name, level) {
    const left = Float32Array.from({length:36000},(_,i) => level * (i % 59 - 29) / 30);
    const right = Float32Array.from(left,x => -.5 * x);
    return {track:{title:name,left,right,sampleRate:rate,channels:2},name,gainDb:-1,pan:.15,
      muted:false,solo:true,offset:0,trimStart:0,trimEnd:0,fx:[],fxBypass:false};
  }
  const items = [layer('First take',.125),layer('Second take',.25)];
  const original = {project:{name:'Comp session',rate,items},active:0,dryGain:0,fxBypass:false,
    controls:{profile:0,intensity:50,autoGain:true,inputGain:-4.5,low:0,mid:0,high:0,
      eqEnabled:true,ceiling:-1,matchAmount:70}};
  const open = async () => {
    click('showArrange');
    await until(()=>$('arrange').open,'open timeline');
  };
  const finish = async () => {
    await until(()=>!$('arrange').open || $('arrStatus').classList.contains('warning'),'apply timeline');
    assert(!$('arrange').open,$('arrStatus').textContent);
    await idle();
  };
  const inspect = async () => {
    const n = downloads.length;
    click('backups');
    click('downloadBackup');
    await until(()=>downloads.length>n || !$('backupError').hidden,'download timeline');
    assert($('backupError').hidden,$('backupError').textContent);
    click('closeBackups');
    return codec.decode(downloads[n].blob);
  };
  const set = (id,value) => input('arr'+id,String(value),'change');
  load('file',new File([await codec.encode(original)],'Takes.eblproj'));
  await until(()=>!$('backupReview').hidden && !$('confirmReview').disabled || !$('backupError').hidden,'review takes');
  assert($('backupError').hidden,$('backupError').textContent);
  click('confirmReview');
  await until(()=>!$('backupDialog').open || !$('backupError').hidden,'load takes');
  assert($('backupError').hidden,$('backupError').textContent);
  await idle();
  await open();
  set('Units','f');
  set('Cursor',15001);
  click('arrSplit');
  assert.equal($('arrClip').options.length,2);
  set('At',14001);
  click('arrFade');
  assert.equal(Math.round(+$('arrFadeIn').value*rate/1000),1000);
  click('arrUndo');
  click('arrRedo');
  click('arrClose');
  await open();
  assert.equal($('arrAt').value,'14001','closed dialog lost pending draft');
  click('arrUndo');
  click('arrUndo');
  click('arrUndo');
  click('arrComp');
  set('Take',1);
  set('A',1101);
  set('B',19007);
  set('Join',0);
  click('arrUse');
  assert.equal($('arrClip').options.length,3);
  click('arrAdd');
  await finish();
  const added = await inspect();
  assert.equal(added.active,2);
  assert.equal(added.project.items.length,3);
  for (const [i,source] of items.entries()) {
    const saved = added.project.items[i];
    assert(saved.muted && !saved.solo);
    assert.deepEqual(saved.track,source.track);
  }
  const result = added.project.items[2];
  assert(!result.muted && !result.solo);
  assert.equal(result.gainDb,0);
  for (const channel of ['left','right']) {
    const expected = items[0].track[channel].slice();
    expected.set(items[1].track[channel].subarray(1101,19007),1101);
    assert.deepEqual(result.track[channel],expected,'comp contains a shifted or processed take');
  }
  click('undoLayer');
  await idle();
  assert.deepEqual((await inspect()).project.items,items);
  await open();
  set('Units','f');
  set('At',306);
  set('Gain',-6);
  click('arrReplace');
  click('arrCancel');
  assert($('arrange').open);
  click('arrReplace');
  click('arrAccept');
  await finish();
  const replaced = await inspect(), changed = replaced.project.items[0];
  assert.equal(replaced.project.items.length,2);
  assert.equal(Math.round(changed.offset*rate),306);
  assert.equal(changed.gainDb,-1);
  assert.equal(changed.pan,.15);
  assert.deepEqual(changed.track.left,items[0].track.left.map(v=>v*10**(-6/20)));
  assert.deepEqual(replaced.project.items[1],items[1]);
  click('undoLayer');
  await idle();
  assert.deepEqual((await inspect()).project.items,items);
  console.log('Timeline drafts, crossfades, comp, replacement, undo and exact saved dry PCM passed.');
}
