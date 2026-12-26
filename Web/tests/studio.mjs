// Test the file actually shipped to users. A DOM emulates dialogs, the audio
// output and downloads. The bundled processor, Blob worker and encoders are real.
import 'fake-indexeddb/auto';
import {sessionChecks} from './session-studio.mjs';
import {arrangeChecks} from './arrange-studio.mjs';
import {mixerChecks} from './mixer-studio.mjs';
import {backupChecks} from './backup-studio.mjs';
import {productionChecks} from './production-studio.mjs';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {Worker as Thread} from 'node:worker_threads';
import {runInThisContext} from 'node:vm';
import {setTimeout as delay} from 'node:timers/promises';
import {decodeWav} from '../engine/wav-reader.js';
import {encodeWav} from '../engine/index.js';
import {decoded, FFmpegContext} from './decoded.mjs';
import {mediaInfo} from '../engine/media-info.js';

const {JSDOM} = createRequire(import.meta.url)('jsdom');
const page = new URL('../../dist/EffBandLab.html', import.meta.url);
const html = readFileSync(page, 'utf8');
const {window} = new JSDOM(html, {url: page.href, pretendToBeVisual: true});
const {document, location, Event} = window;
const storage = new Map();
Object.defineProperty(window, 'localStorage', {value: {
  getItem(key) { return storage.get(key) ?? null; },
  setItem(key, value) { storage.set(key, value); }
}});
Object.assign(globalThis, {window, document, location});
const failures = [];
window.addEventListener('error', e => failures.push(e.error));
globalThis.fetch = () => { throw new Error('Unexpected network request in offline studio.'); };
const $ = id => document.getElementById(id);
const urls = new Map();
let count = 0;
URL.createObjectURL = blob => {
  const url = 'blob:studio/' + ++count;
  urls.set(url, blob);
  return url;
};
URL.revokeObjectURL = url => urls.delete(url);
const threads = [];
class WebWorker {
  constructor(url) {
    this.thread = urls.get(url).text().then(js => {
      const data = 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
      const worker = new Thread(new URL('worker-host.mjs', import.meta.url), {workerData: data});
      threads.push(worker);
      worker.on('message', data => this.onmessage({data}));
      worker.on('error', error => { failures.push(error); this.onerror(error); });
      return worker;
    });
  }
  postMessage(data, transfer) { this.thread.then(worker => worker.postMessage(data, transfer)); }
  terminate() { this.thread.then(worker => worker.terminate()); }
}
globalThis.Worker = WebWorker;
globalThis.OfflineAudioContext = FFmpegContext;
const downloads = [];
window.HTMLAnchorElement.prototype.click = function () {
  downloads.push({name: this.download, blob: urls.get(this.href)});
};
for (const dialog of document.querySelectorAll('dialog')) {
  const id = dialog.id;
  $(id).showModal = () => { $(id).open = true; };
  $(id).close = value => {
    if (value !== undefined) $(id).returnValue = value;
    $(id).open = false;
    $(id).dispatchEvent(new Event('close'));
  };
}
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...args) => {
  const t = realTimeout(f, ms, ...args);
  if (ms === 30000) t.unref();
  return t;
};
let frame;
globalThis.requestAnimationFrame = f => { frame = f; return 42; };
globalThis.cancelAnimationFrame = () => { frame = null; };
let context;
const takes = [];
const node = () => ({connect() {}, disconnect() {}});
// A virtual mono stream exercises the shipped layer flow. No permission or
// physical input is used. browser-audio.html covers the real audio thread.
let micTrack, port, micConfig, micRequests = 0;
const micAudio = Float32Array.from({length:36000},(_,i)=>.1*Math.sin(i*.03));
Object.defineProperty(navigator,'mediaDevices',{value:{
  async getUserMedia() {
    ++micRequests;
    micTrack = {readyState:'live',stop(){this.readyState='ended';},addEventListener(){}};
    return {getTracks:()=>[micTrack],getAudioTracks:()=>[micTrack]};
  }
},configurable:true});
globalThis.AudioWorkletNode = class {
  constructor(ctx,name,options) {
    assert.equal(name,'eff-microphone');
    micConfig = options.processorOptions;
    this.port = port = {close(){},postMessage(data){
      if(data.stop)queueMicrotask(()=>this.onmessage?.({data:'end'}));
    }};
  }
  connect() {}
  disconnect() {}
};
globalThis.AudioContext = class {
  sampleRate = 48000;
  audioWorklet = {async addModule(url){assert(urls.has(url));}};
  createMediaStreamSource() {return node();}
  constructor() { context = this; this.currentTime = 0; this.destination = {}; this.state = 'suspended'; }
  async resume() { this.state = 'running'; }
  createChannelSplitter() { return node(); }
  createGain() {
    return {...node(), gain: {setValueAtTime() {}, cancelScheduledValues() {}, linearRampToValueAtTime(g) { this.target = g; }}};
  }
  createAnalyser() { return {...node(), getFloatTimeDomainData(buffer) { buffer.fill(.25); }}; }
  createBuffer(n, frames, rate) {
    assert(n===2 || n===1);
    return {frames, rate, copyToChannel(x, i) { assert.equal(x.length, frames); this[i] = x; }};
  }
  createBufferSource() {
    return {
      ...node(), connect(envelope) { this.gain = envelope.gain; },
      start(time, offset) { this.offset = offset; takes.push(this); },
      stop(time) { this.stopTime = time; }
    };
  }
};
function input(id, value, event = 'input') {
  const el = $(id);
  assert.equal(el.disabled, false, id + ' disabled');
  el.value = value;
  el.dispatchEvent(new Event(event, {bubbles: true}));
}
function click(id) {
  assert.equal($(id).disabled, false, id + ' disabled');
  $(id).click();
}
function load(id, file) {
  Object.defineProperty($(id), 'files', {value: [file], configurable: true});
  $(id).dispatchEvent(new Event('change'));
}
async function until(check, name) {
  const start = Date.now();
  while (!check()) {
    if (failures.length) throw failures[0];
    if (Date.now() - start > 25000)
      throw new Error('Timed out at ' + name + ' / ' + $('alerts').textContent.trim());
    await delay(15);
  }
}
const idle = () => until(() => !$('export').disabled && !$('activity').textContent, 'finished render');
async function save(format, file = null, rate = null) {
  click('export');
  assert.ok($('save').open);
  assert.equal($('download').noValidate, false, 'Validate each new export');
  if (file) input('filename', file);
  input('format', String(format), 'change');
  if (rate) {
    input('outputRate', String(rate), 'change');
    assert.equal(+$('outputRate').value, rate);
  }
  const n = downloads.length;
  $('download').dispatchEvent(new Event('submit', {cancelable: true}));
  await until(() => downloads.length > n || !$('exportError').hidden, 'download');
  assert.ok($('exportError').hidden, $('exportError').textContent);
  const data = downloads[n];
  assert.ok(data.blob instanceof Blob);
  assert.equal($('encode').textContent, 'Done');
  assert.equal($('filename').defaultValue, $('filename').value, 'Keep the name through iOS preview resets');
  $('filename').value = ''; // Simulate a browser silently clearing the field.
  click('encode');
  assert.ok(!$('save').open, 'Done should close the dialog without asking for a new name');
  assert.equal(downloads.length, n + 1, 'Done must not encode a second file');
  return data;
}

try {
  assert.equal(document.querySelectorAll('script').length, 1);
  assert.equal(document.querySelectorAll('link[href^="./"]').length, 0);
  assert.equal(new Set([...document.querySelectorAll('[id]')].map(e => e.id)).size, document.querySelectorAll('[id]').length);
  for (const label of document.querySelectorAll('output[for]')) assert.ok($(label.getAttribute('for')));
  for (const use of document.querySelectorAll('use')) assert.ok($(use.getAttribute('href').slice(1)));
  runInThisContext($('offline').textContent, {filename: 'EffBandLab.html'});
  await until(() => !$('demo').disabled || !$('message').hidden, 'boot');
  assert.ok($('message').hidden, $('message').textContent);
  assert.equal(document.querySelector('link[rel="canonical"]').href, 'https://effbandlab.lol/');
  assert.equal(document.querySelector('meta[property="og:url"]').content, 'https://effbandlab.lol/');
  assert.equal($('originHelp').hidden, true, 'An offline file has no production origin');
  for (const area of ['drop', 'save', 'backupReady', 'stems']) {
    const links = $(area).querySelector('.studioLinks');
    const source = links.querySelector('a.sourceNote');
    assert.equal(source.textContent.trim(), 'Open source');
    assert.equal(source.href, 'https://github.com/judewashere/EffBandLab');
    assert.equal(source.getAttribute('aria-label'), 'Open source on GitHub');
    assert.equal(source.target, '_blank');
    assert.ok(source.relList.contains('noreferrer') && source.relList.contains('noopener'));
    assert.equal(source.hasAttribute('download'), false);
    assert.equal(source.nextElementSibling, links.querySelector('a.coffee'));
    assert.equal(links.querySelector('.sourceNote svg').getAttribute('aria-label'), 'GitHub');
    assert.equal(links.querySelector('.sourceNote use').getAttribute('href'), '#i-github');
    const coffee = links.querySelector('a.coffee');
    assert.equal(coffee.textContent.trim(), 'Buy me a coffee');
    assert.equal(coffee.href, 'https://buymeacoffee.com/judealxnder');
    assert.equal(coffee.target, '_blank');
    assert.ok(coffee.relList.contains('noreferrer') && coffee.relList.contains('noopener'));
    assert.equal(coffee.hasAttribute('download'), false);
  }
  assert.equal(downloads.length, 0, 'Support and license links never start downloads on load');
  click('showGuide');
  assert($('guideDialog').open);
  const topics = [...$('guideTopics').querySelectorAll('button')];
  assert(topics.length >= 17);
  for (const button of topics) {
    button.click();
    assert.equal($('guideTopicTitle').textContent,button.textContent);
    assert($('guideSteps').children.length >= 2);
    assert($('guideNote').textContent.length > 20);
    click('guideBack');
  }
  input('guideSearch','crossfade');
  assert($('guide-timeline'));
  input('guideSearch','unknown guide query 111');
  assert(!$('guideEmpty').hidden);
  input('guideSearch','metronome');
  click('guide-tempo');
  click('guideAction');
  assert($('tempoDialog').open && !$('guideDialog').open);
  click('cancelTempo');
  document.dispatchEvent(new window.KeyboardEvent('keydown',{key:'?'}));
  assert($('guideDialog').open);
  click('closeGuide');
  assert.equal(micRequests,0);
  console.log('Offline guide search, all topic steps, keyboard opening and tempo shortcut passed.');
  assert.equal($('profiles').children.length, 8);
  assert.equal($('picker').options.length, 8);
  assert.equal($('export').disabled, true);
  assert.equal($('reset').disabled, true);
  assert.equal($('save').querySelector('[autofocus]'), $('saveTitle'), 'Keep the software keyboard closed on export');
  assert.equal($('saveTitle').tabIndex, -1);
  assert.ok($('curve').getAttribute('d').length > 1000);
  function verifyRecordControl(id, hasAudio) {
    const opener = $(id);
    assert.equal(opener.textContent.trim(),'Record');
    assert.equal(opener.closest('[hidden]'), null);
    assert.equal(opener.getAttribute('aria-haspopup'), 'dialog');
    click(id);
    assert($('capture').open && !$('recordStart').hidden);
    assert.equal($('recordOptions').hidden, !hasAudio);
    assert.equal(micRequests, 0, 'Opening a setup dialog requested microphone access');
    click('cancelTake');
    assert(!$('capture').open);
    assert.equal(micRequests, 0);
  }
  verifyRecordControl('recordHome',false);
  click('presets');
  input('presetName', 'My original');
  click('presetSave');
  click('presetClose');
  assert.equal($('presetActive').textContent, 'My original');
  assert.equal($('reset').disabled, false);
  click('reset');
  assert.ok($('presetIndicator').hidden);
  click('vocal');
  await idle();
  assert.equal($('title').textContent, 'A Dream Within a Dream');
  assert.match($('metadata').textContent, /VOCAL DEMO · 44.1 kHz · Stereo · 0:24\.0/);
  assert.equal($('lufs').textContent, '−13.0');
  assert.equal(takes.length, 0, 'Demos must not autoplay');
  verifyRecordControl('recordPlayer',true);
  assert.equal($('export').disabled, false);
  click('original');
  assert.equal($('lufs').textContent, '−18.7');
  assert.equal($('peak').textContent, '−3.6');
  input('seek', .375);
  click('play');
  await until(() => takes.length > 0, 'demo playback');
  const voice = decoded(readFileSync(new URL('../demo/dream.flac', import.meta.url)));
  assert.equal(takes.at(-1).offset, 9);
  for (const side of [0, 1]) assert.deepEqual(takes.at(-1).buffer[side], voice.getChannelData(side));
  click('presets');
  assert.equal($('play').getAttribute('aria-label'), 'Play');
  const fixture = process.env.EBL_CODEC_FIXTURES;
  const starter = readFileSync(new URL('../../docs/Shoreline-Voice.effbandlab.json', import.meta.url));
  const payload = fixture ? readFileSync(join(fixture, 'voice/preset.json')) : starter;
  assert.deepEqual(JSON.parse(payload), JSON.parse(starter));
  load('presetFile', new File([payload], 'Shoreline.effbandlab.json'));
  await until(() => !$('presetImport').disabled, 'preset import');
  assert.equal($('presetSelect').value, 'Shoreline Voice');
  assert.equal($('intensity').value, '50', 'Import should not recall until requested');
  click('presetApply');
  await idle();
  assert.equal($('original').getAttribute('aria-pressed'), 'true');
  assert.equal($('time').textContent, '0:09.0');
  assert.equal($('input_gain_db').value, '-6');
  assert.equal($('auto_gain').checked, false);
  assert.equal($('picker').value, '5');
  const processed = await save(32);
  const rendered = decodeWav(await processed.blob.arrayBuffer());
  assert.equal(rendered.left.length, 24 * 44100);
  if (fixture) {
    const reference = decodeWav(Uint8Array.from(readFileSync(join(fixture, 'voice/reference-float.wav'))).buffer);
    let error = 0;
    for (const side of ['left', 'right']) {
      assert.equal(rendered[side].length, reference[side].length);
      for (let i = 0; i < rendered[side].length; ++i)
        error = Math.max(error, Math.abs(rendered[side][i] - reference[side][i]));
    }
    assert.ok(error < 0.0001, 'Native and web preset renders differ by ' + error);
    console.log('Apple preset → offline render verified, largest absolute sample difference ' + error);
  }
  click('master');
  assert.equal($('lufs').textContent, '−15.7');
  input('mid_db', -2.3);
  assert.equal($('presetModified').hidden, false);
  click('presets');
  click('presetApply');
  await idle();
  assert.equal($('mid_db').value, '1.3');
  assert.equal($('presetModified').hidden, true);
  assert.deepEqual(await (await save(32)).blob.arrayBuffer(), await processed.blob.arrayBuffer());
  const copies = JSON.parse(storage.get('effbandlab.presets.v1')).presets;
  assert.equal(copies.length, 2);
  assert.deepEqual(copies[1], JSON.parse(starter));
  click('reset');
  await idle();
  input('trackChoice', 'signal', 'change');
  await idle();
  assert.equal($('trackChoice').value, '');
  assert.equal($('time').textContent, '0:00.0');
  console.log('Offline voice, starter import, save, modified state, A/B, exact recall and track switching passed');
  assert.equal($('title').textContent, 'Stereo test signal');
  assert.match($('metadata').textContent, /48 kHz · Stereo · 0:12\.0/);
  assert.equal($('lufs').textContent, '−13.4');
  assert.equal($('peak').textContent, '−1.0');
  assert.equal($('lra').textContent, '1.4');
  assert.equal($('rms').textContent, '−16.9');
  assert.ok($('envelope').getAttribute('d').length > 2000);
  console.log('Boot, 8 profiles, source analysis and default output match Apple UI');

  const wav = await save(24);
  assert.equal(wav.name, 'Stereo test signal - Universal Master.wav');
  const stereo = decodeWav(await wav.blob.arrayBuffer());
  assert.equal(stereo.left.length, 576000);
  assert.equal(stereo.sampleRate, 48000);
  assert.equal(stereo.channels, 2);
  const flac = await save('flac', 'test:/master.wav');
  assert.equal(flac.name, 'test__master.flac');
  assert.equal(await flac.blob.slice(0,4).text(), 'fLaC');
  for (const bits of [16,32]) {
    const {blob} = await save(bits);
    assert.equal(blob.size, 44 + 576000 * bits / 4);
    const decoded = decodeWav(await blob.arrayBuffer());
    let worst = 0;
    for (let i = 0; i < stereo.left.length; ++i)
      worst = Math.max(worst, Math.abs(decoded.left[i] - stereo.left[i]), Math.abs(decoded.right[i] - stereo.right[i]));
    assert.ok(worst < (bits === 16 ? 1.6 / 32768 : 1.6 / 8388608));
  }
  console.log('24-bit WAV, FLAC, 16-bit WAV and 32-bit float WAV download and bounds verified');

  click('play');
  await until(() => $('play').getAttribute('aria-label') === 'Pause', 'playback');
  context.currentTime = 2.4;
  frame();
  assert.equal($('time').textContent, '0:02.4');
  assert.equal($('live').textContent, '−12.0');
  click('original');
  assert.equal(takes.at(-1).offset, 2.4);
  const dry = $('lufs').textContent;
  assert.notEqual(dry, '−13.4');
  click('level');
  click('master');
  assert.ok(takes.at(-1).gain.target < 1);
  click('loop');
  context.currentTime += 12;
  frame();
  assert.ok(Math.abs(Number($('seek').value) - .2) < 1e-8);
  input('seek', .5);
  assert.ok(Math.abs(takes.at(-1).offset - 6) < 1e-8);
  click('loop');
  click('play');
  assert.equal($('play').getAttribute('aria-label'), 'Play');
  click('rewind');
  assert.equal($('time').textContent, '0:00.0');
  console.log('Transport, A/B phase, gain, seek, looping, pause and meter state verified with a simulated audio device');

  $('profiles').children[3].click();
  input('intensity', 24);
  await delay(147);
  input('picker', 5, 'change');
  input('intensity', 93);
  click('auto_gain');
  input('input_gain_db', -3);
  input('mid_db', 4);
  click('eq');
  assert.equal($('low_db').disabled, true);
  click('eq');
  input('ceiling_db', -3);
  assert.equal($('export').disabled, true);
  await idle();
  assert.equal($('profiles').children[5].getAttribute('aria-pressed'), 'true');
  assert.equal($('intensity').value, '93');
  assert.ok(parseFloat($('peak').textContent.replace('−','-')) <= -3);
  assert.match((await save(24)).name, /Spatial Master/);
  click('reset');
  await idle();
  assert.equal($('lufs').textContent, '−13.4');
  assert.equal($('input_gain_db').disabled, true);
  load('reference', new File([flac.blob], 'Reference.flac'));
  await idle();
  assert.equal($('refName').textContent, 'Reference');
  assert.ok(!$('remove').hidden);
  input('amount', 32);
  await idle();
  const beforeFailure = $('lufs').textContent;
  const short = encodeWav({left: new Float32Array(100), sampleRate: 44100});
  load('reference', new File([short], 'Too short.wav'));
  await until(() => !$('message').hidden, 'bad reference rejected');
  await idle();
  assert.equal($('refName').textContent, 'Reference');
  assert.ok(!$('remove').hidden);
  assert.equal($('lufs').textContent, beforeFailure);
  click('dismiss');
  click('remove');
  await idle();
  assert.equal($('lufs').textContent, '−13.4');
  console.log('Rapid edits, EQ, profile picker, ceiling, reset, match and invalid reference rollback verified');

  load('file', new File(['RIFFbad'], 'bad.wav'));
  await until(() => !$('message').hidden, 'bad source rejected');
  await idle();
  assert.equal($('lufs').textContent, '−13.4');
  assert.equal($('title').textContent, 'Stereo test signal');
  click('dismiss');
  load('file', new File([flac.blob], 'My.mix.rev.2.flac'));
  await idle();
  assert.equal($('title').textContent, 'My.mix.rev.2');
  click('original');
  assert.equal($('lufs').textContent, '−13.4');
  const roundTrip = await save(32);
  assert.equal(roundTrip.name, 'My.mix.rev.2 - Universal Master.wav');
  load('file', new File([short], '<test>&.wav'));
  await idle();
  assert.equal($('title').textContent, '<test>&');
  assert.equal($('title').children.length, 0);
  assert.match($('metadata').textContent, /44\.1 kHz/);
  assert.equal((await save(24)).blob.size, 44 + 100 * 6);
  assert.deepEqual(failures, []);
  console.log('Bad source rollback, FLAC reload, file name escaping and short 44.1 kHz track verified');

  assert.equal($('format').options.length, 7);
  assert.match($('notices').href, /^data:text\/plain/);
  const credits = Buffer.from($('notices').href.split(',')[1], 'base64').toString();
  for (const keyword of ['LAME', 'FFmpeg', 'Mediabunny', 'Mozilla Public License']) assert(credits.includes(keyword));
  // A lossless export and a lossy pair must encode the current master even
  // while the player is in Original mode with playback loudness matching.
  load('file', new File([wav.blob], 'Compare.mix.wav'));
  await idle();
  click('original');
  const pcm = decodeWav(await (await save(24)).blob.arrayBuffer());
  click('export');
  input('format', 'aac', 'change');
  assert.equal($('filename').value, 'Compare.mix - Universal Master (AAC)');
  input('format', 'alac', 'change');
  assert.equal($('filename').value, 'Compare.mix - Universal Master (ALAC)');
  input('filename', 'Custom.mix');
  input('format', 'mp3', 'change');
  assert.equal($('filename').value, 'Custom.mix');
  click('cancel');
  const longName = await save('alac', '🎚️'.repeat(46) + '.aac');
  assert.ok(Buffer.byteLength(longName.name) <= 240);
  assert.match(longName.name, /^(?:🎚️)+\.m4a$/u);
  const formats = ['mp3', 'aac', 'alac'], exports = [];
  for (const kind of formats) {
    const ext = kind === 'mp3' ? '.mp3' : '.m4a';
    const result = await save(kind, 'Mix.v2 / master' + (kind === 'mp3' ? '.M4A' : '.MP3'));
    assert.equal(result.name, 'Mix.v2 _ master' + ext);
    assert.equal(result.blob.type, kind === 'mp3' ? 'audio/mpeg' : 'audio/mp4');
    assert.match($('fileInfo').textContent, kind === 'mp3' ? /\.mp3/ : /\.m4a/);
    assert.equal($('lossy').hidden, kind === 'alac');
    const binary = await result.blob.arrayBuffer();
    const metadata = mediaInfo(new Uint8Array(binary));
    assert.equal(metadata.frames, pcm.left.length);
    assert.equal(metadata.sampleRate, 48000);
    const output = decoded(binary);
    assert.equal(output.stream.codec_name, kind);
    assert.equal(output.numberOfChannels, 2);
    assert.equal(output.sampleRate, 48000);
    assert.equal(output.length, pcm.left.length);
    if (kind === 'mp3') assert.equal(+output.stream.bit_rate, 320000);
    if (kind === 'aac') assert.equal(output.stream.profile, 'LC');
    for (const [i, samples] of [pcm.left, pcm.right].entries()) {
      const actual = output.getChannelData(i);
      if (kind === 'alac') assert.deepEqual(actual, samples);
      let power = 0, residual = 0;
      for (let j = 0; j < samples.length; ++j) {
        power += samples[j] ** 2;
        residual += (samples[j] - actual[j]) ** 2;
      }
      assert(power > 0 && residual / power < .08, 'Mismatched ' + kind + ' master or timing');
    }
    for (const tail of [1, 1024, 8192])
      assert.throws(() => mediaInfo(new Uint8Array(binary, 0, binary.byteLength - tail)), /incomplete/);
    exports.push(result);
  }
  console.log('Packaged MP3, M4A AAC and 24-bit ALAC exports passed independent FFmpeg playback checks.');
  FFmpegContext.padded = true;
  for (const [i, result] of exports.entries()) {
    load('file', new File([result.blob], result.name));
    await idle();
    assert.equal($('title').textContent, 'Mix.v2 _ master');
    assert.ok($('message').hidden, $('message').textContent);
    assert.match($('metadata').textContent, new RegExp(formats[i].toUpperCase() + ' · 48 kHz · Stereo · 0:12'));
    assert.equal((await save(32)).blob.size, 44 + 8 * pcm.left.length);
  }
  assert.deepEqual(FFmpegContext.calls.map(x => x.codec), ['mp3','aac']);
  load('reference', new File([exports[0].blob], 'Ref.v1.mp3'));
  await idle();
  assert.equal($('refName').textContent, 'Ref.v1');
  const beforeBad = $('lufs').textContent;
  for (const {blob, name} of exports) {
    load('file', new File([blob.slice(0,-1024)], name));
    await until(() => !$('message').hidden, 'refused incomplete ' + name);
    await idle();
    assert.match($('message').textContent, /incomplete/);
    assert.equal($('lufs').textContent, beforeBad);
    assert.equal($('refName').textContent, 'Ref.v1');
    click('dismiss');
  }
  click('remove');
  await idle();
  console.log('MP3 and AAC reimports with FFmpeg-backed Web Audio, built-in ALAC reimport, matching and truncation rollback passed.');
  click('export');
  input('format', 'aac', 'change');
  const countBeforeCancel = downloads.length;
  $('download').dispatchEvent(new Event('submit', {cancelable: true}));
  click('cancel');
  assert.equal($('save').open, false);
  const recovered = await save('mp3');
  assert.equal(downloads.length, countBeforeCancel + 1);
  assert.equal(recovered.blob.type, 'audio/mpeg');
  const high = encodeWav({left: pcm.left.subarray(0, 147457), right: pcm.right.subarray(0, 147457), sampleRate: 96000}, 32);
  load('file', new File([high], 'High Rate.wav'));
  await idle();
  click('export');
  input('format', 'mp3', 'change');
  assert.match($('fileInfo').textContent, /Convert to 48 kHz/);
  assert.deepEqual([...$('outputRate').options].map(o => +o.value), [32000,44100,48000]);
  input('format','aac','change');
  assert.deepEqual([...$('outputRate').options].map(o => +o.value), [32000,44100,48000,64000,88200,96000]);
  assert.equal(+$('outputRate').value, 96000);
  click('cancel');
  for (const format of ['mp3', 'aac', 'alac']) {
    const result = await save(format);
    const suffix = {mp3: '.mp3', aac: ' (AAC).m4a', alac: ' (ALAC).m4a'}[format];
    assert.equal(result.name, 'High Rate - Universal Master' + suffix);
    const output = decoded(await result.blob.arrayBuffer());
    assert.equal(output.sampleRate, format === 'mp3' ? 48000 : 96000);
    assert.equal(output.length, format === 'mp3' ? 73729 : 147457);
  }
  assert.match($('metadata').textContent, /96 kHz/);
  for (const format of ['mp3', 'aac', 'alac', 'flac', '24']) {
    const result = await save(format, null, 44100);
    const output = decoded(await result.blob.arrayBuffer());
    assert.equal(output.sampleRate, 44100);
    assert.equal(output.length, Math.round(147457 * 44100 / 96000));
  }
  assert.equal((await save(32)).blob.size, 44 + 147457 * 8);
  assert.deepEqual(failures, []);
  console.log('Cancelled AAC export, MP3 recovery and 96 kHz conversion preserve the active master.');
  await mixerChecks({$,click,idle,input,load,save,takes,until,storage,failures,context});
  input('seek',.5);
  click('recordLayer');
  assert($('capture').open);
  assert.equal(micRequests,0);
  assert.equal($('recordPosition').value,'now');
  $('listenAlong').checked = false;
  click('recordStart');
  await until(()=>!$('recordStop').hidden,'arming recorder');
  port.onmessage({data:micAudio});
  click('recordStop');
  await until(()=>!$('keepTake').hidden,'finishing take');
  assert.equal(micRequests,1);
  assert.equal(micTrack.readyState,'ended');
  click('keepTake');
  await idle();
  assert.equal($('layerList').children.length,3);
  assert.equal($('layerList').lastElementChild.querySelector('strong').textContent,'Vocal take 1');
  assert.equal($('offset').value,'1');
  $('layerList').lastElementChild.querySelector('button.solo').click();
  await idle();
  click('original');
  click('play');
  await until(()=>$('play').getAttribute('aria-label')==='Pause','recording audition');
  const signal=takes.at(-1).buffer[0];
  assert(signal.subarray(0,44100).every(x=>x===0));
  assert(signal.subarray(44100).some(x=>Math.abs(x)>.05));
  assert(signal.subarray(77175).every(x=>x===0));
  assert(!JSON.stringify([...storage.values()]).includes('Vocal take'));
  click('play');
  assert.deepEqual(failures,[]);
  console.log('Synthetic microphone take entered a live mix at the exact playhead and soloed with silent padding.');
  await productionChecks({$, click, input, idle, until, save, context, downloads, storage});
  await backupChecks({$,click,input,load,save,until,idle,downloads,storage});
  await arrangeChecks({$,click,input,load,until,idle,downloads});
  assert.equal(micRequests,1,'The sampler, timeline or backup requested a microphone');
  await sessionChecks({$,click,input,load,until,idle,downloads,takes,context,
    mic:()=>({port,config:micConfig,track:micTrack})});
  assert.deepEqual(failures,[]);
} finally {
  for (const thread of threads) await thread.terminate();
  window.close();
}
