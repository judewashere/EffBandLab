// The setup UI can be tested without granting any permission to an OS or a browser.
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {bindRecorder} from '../recorder.js';

const {window} = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8'),
  {url: 'https://recorder.invalid/', pretendToBeVisual:true});
const {document, Event} = window;
Object.assign(globalThis, {document, window});
const $ = id => document.getElementById(id);
const dialog = $('capture'), field = $('micSource');
dialog.showModal = () => { dialog.open = true; };
dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
const settle = () => new Promise(done => setImmediate(done));
async function press(id) {
  const button = $(id);
  assert(!button.disabled && !button.hidden, id);
  button.click();
  await settle();
}
const route = device => {
  field.value = device;
  field.dispatchEvent(new Event('change'));
};
let list = [], needsPermission = true, supported = true;
const usb = {deviceId:'opaque-USB',label:'USB <Studio> & headphones'};
const line = {deviceId:'opaque-AUX',label:'Line in'};
const result = () => ({inputs:list, needsPermission, supported});
let notify, events, hooks, enableAction, authorize = 0, starts = [], keep, end, enumerate = result;
const recorder = {
  supported:true, state:'idle',
  onInputsChanged(handler) {
    assert(!notify, 'duplicate device subscription');
    notify = handler;
    return () => { notify = null; };
  },
  listInputs() { return enumerate(); },
  enableInputs() { ++authorize; return enableAction(); },
  start({deviceId,offset}) {
    starts.push(deviceId);
    const device = list.find(m => m.deviceId === deviceId);
    if (!device) throw new DOMException('Gone','OverconstrainedError');
    hooks.onStart({sampleRate:48000,limit:48000,mode:'worklet',deviceLabel:device.label});
    return new Promise(resolve => {
      end = () => resolve({sampleRate:48000,frames:4800,left:new Float32Array(4800),right:new Float32Array(4800),
        channels:1,offset,peak:.2,reason:'interrupted',deviceId,deviceLabel:device.label});
    });
  },
  stop() { end(); },
  cancel() { ++events; }
};
events = 0;
const ui = bindRecorder({
  engine:{createRecorder(options) { hooks = options; return recorder; }},
  mixer:{count:0, frames:0}, preview:{time:0,pause(){}}, frameLimit:48000,
  keep(clip) { keep = clip; return true; }
});
ui(false);
await press('recordHome');
assert.equal(authorize,0);
assert.equal(field.options[0].textContent,'System default');
assert.equal($('findMics').textContent,'Find microphones');
assert.equal($('recordStart').disabled,false);
assert.equal(starts.length,0);
enableAction = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
await press('findMics');
assert.match($('micHint').textContent,/access is off/);
assert(!$('recordStart').disabled);
let grant;
enableAction = () => new Promise(resolve => { grant = resolve; });
await press('findMics');
assert($('recordStart').disabled && $('findMics').disabled);
await press('cancelTake');
assert.equal(notify,null);
assert(events > 0);
await press('recordHome');
grant({inputs:[line],needsPermission:false,supported:true});
await settle();
assert.equal(field.options.length,1,'ignored late permission result after reopening');
enableAction = () => { list=[usb]; needsPermission=false; return result(); };
await press('findMics');
assert.equal(authorize,3);
assert.equal(field.options.length,2);
assert.equal(field.options[1].textContent,usb.label);
assert.equal(field.options[1].children.length,0);
assert.equal($('findMics').textContent,'Refresh');
route(usb.deviceId);
list = [line,usb]; notify(); await settle();
assert.equal(field.value,usb.deviceId);
assert.equal(field.options.length,3);
assert.match($('micHint').textContent,/Line in connected/);
list = [line]; notify(); await settle();
assert.equal(field.value,usb.deviceId);
assert.equal($('recordStart').disabled,true,'block a silent switch to a different mic');
assert.match($('micHint').textContent,/Reconnect/);
list = [usb,line]; notify(); await settle();
assert.equal($('recordStart').disabled,false);
await press('findMics');
assert.equal(authorize,3,'refresh does not request access');
await press('recordStart');
assert.deepEqual(starts,[usb.deviceId]);
assert.equal($('activeMic').textContent,usb.label);
assert.equal(notify,null);
await press('recordStop');
assert.match($('micStatus').textContent,/interrupted/);
await press('keepTake');
assert(keep && keep.frames === 4800);
assert(!('deviceId' in keep) && !('deviceLabel' in keep));
assert(!window.localStorage.length);
await press('recordHome');
assert.equal(field.value,usb.deviceId);
list = [];
await press('recordStart');
assert.match($('micStatus').textContent,/selected microphone is unavailable/i);
assert($('recordStart').disabled);
route('');
assert(!$('recordStart').disabled);
supported = false;
notify(); await settle();
assert($('findMics').hidden && field.disabled);
assert.match($('micHint').textContent,/settings/);
await press('cancelTake');
supported = true;
let later;
enumerate = () => new Promise(resolve => { later=resolve; });
await press('recordHome');
enumerate = result;
list = [line]; notify(); await settle();
later({inputs:[usb],needsPermission:false,supported:true}); await settle();
assert.equal(field.options[1].value,line.deviceId,'old enumeration cannot replace a newer list');
const other = {...line,deviceId:'opaque-AUX-2'};
list = [other,line]; notify(); await settle();
route(other.deviceId);
assert.deepEqual([...field.options].slice(1).map(o=>o.textContent),['Line in 2','Line in 1']);
list.reverse(); notify(); await settle();
assert.equal(field.selectedOptions[0].textContent,'Line in 2');
await press('cancelTake');
assert(!notify);
console.log('Microphone chooser passed permission, refresh, hot-plug, disconnect, reattach, privacy and stale-list checks.');
window.close();
