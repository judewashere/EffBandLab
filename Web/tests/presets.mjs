// Local preset validation and DOM tests. No files are imported from disk apart
// from the app's own markup. JSON transfers use in-memory File and Blob objects.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defaults } from '../engine/runtime.js';
import { bindPresets, createPresetLibrary, parsePreset, presetControls, presetJSON, presetStorageKey, restorePreset } from '../presets.js';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const baseline = presetControls(defaults, 70);
const sample = {
  format: 'effbandlab.preset', version: 1, name: 'Late Night',
  controls: {
    profile: 0, intensity: 50, autoGain: true, inputGain: -4.5,
    low: 0, mid: 0, high: 0, eqEnabled: true, ceiling: -1, matchAmount: 70
  }
};
const changed = {
  profile: 7, intensity: 69.1234567890123, autoGain: false, inputGain: -17.6523456789,
  low: -5.7, mid: .020125, high: 4.055, eqEnabled: false, ceiling: -1.23556789, matchAmount: 13.171329
};
const json = value => JSON.stringify(value);
const duplicate = json(sample).replace('"low":0', '"low":0,"low":5');
assert.deepEqual(baseline, sample.controls);
assert.deepEqual(parsePreset(json(sample)), sample);
assert.deepEqual(parsePreset('\uFEFF' + json(sample)), sample);
const restored = restorePreset(changed);
assert.deepEqual(presetControls(restored.settings, restored.amount), changed);
assert.deepEqual(presetControls({...defaults, match_enabled: 1, match_gains_db: [6],
  bypass: 1, file: 'private.wav', monitor: 'original', loop: true}, 70), baseline);
assert.deepEqual(JSON.parse(presetJSON({...sample, controls: changed})).controls, changed);

function validation() {
  const greek = createPresetLibrary(() => null);
  greek.save('ΟΣ', baseline);
  for (const variant of ['ος', 'οσ']) assert.throws(() => greek.save(variant, baseline));
  const bad = [null, 42, {}, [], {...sample, version: 2}, {...sample, name: null},
    {...sample, format: 'other'}, {...sample, controls: []}, {...sample, file: 'never.wav'},
    {...sample, controls: {...baseline, bypass: true}}];
  for (const key of Object.keys(baseline)) {
    const controls = {...baseline};
    delete controls[key];
    bad.push({...sample, controls});
    for (const value of [null, '1', [], {}, typeof baseline[key] === 'boolean' ? 1 : true])
      bad.push({...sample, controls: {...baseline, [key]: value}});
  }
  for (const [key, range] of Object.entries({
    profile: [-1, .5, 8], intensity: [-.1, 100.1], inputGain: [-20.1, 20.1], low: [-6.1, 6.1],
    mid: [-6.1, 6.1], high: [-6.1, 6.1], ceiling: [-6.1, .1], matchAmount: [-.1, 100.1]
  })) {
    for (const value of range) bad.push({...sample, controls: {...baseline, [key]: value}});
    for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => restorePreset({...baseline, [key]: value}));
  }
  for (const name of ['', '   ', '\u200B', '\uFEFF', ' \u200B \u200D ', 'a\nb', 'a\u0000b', 'a\u0081b', 'a\u2028b', 'a\u2029b',
                      '\udfff', '\ufe0f', '\u034f', 'x'.repeat(41), '🎚️'.repeat(41),
                      'x' + '\u0301'.repeat(8075)]) bad.push({...sample, name});
  for (const item of bad) assert.throws(() => parsePreset(json(item)));
  for (const raw of ['', 'null', '{', json(sample).replace('50,', '1e999,'), json(sample).padEnd(16385)])
    assert.throws(() => parsePreset(raw));
  assert.deepEqual(parsePreset(json(sample).padEnd(16384)), sample);
  const large = {...sample, name: 'xx' + '\u0301'.repeat(7935)};
  assert.equal(parsePreset(json(large)).name, large.name);
  assert.throws(() => parsePreset(json({...large, name: large.name + 'x'})));
  for (const raw of [duplicate, duplicate.replace('"low":0', '"l\\u006fw":0'),
    json(sample).replace('"name":', '"name":"Before","name":'),
    json(sample).replace('"controls":', '"controls":{},"controls":')])
    assert.throws(() => parsePreset(raw), /duplicate/);
  const withLow = value => json(sample).replace('"low":0', '"low":  ' + value);
  for (const value of ['1e-400', '-1.0E-400', '0.' + '0'.repeat(400) + '1'])
    assert.throws(() => parsePreset(withLow(value)), /too small/);
  assert.equal(parsePreset(withLow('5e-324')).controls.low, Number.MIN_VALUE);
  assert.equal(parsePreset(withLow('0.0e-400')).controls.low, 0);
  for (const name of ['A: "B" \\: C', 'A \\" : "low":0', '\u200BCafé\u200B', '🎛️: 🔊', 'A: 1e-400']) {
    const item = {...sample, name};
    assert.deepEqual(parsePreset(JSON.stringify(item, null, 2)), item);
  }
  assert.equal(parsePreset(json({...sample, name: '\uFEFFTest\uFEFF'})).name, 'Test');
  assert.equal(parsePreset(json({...sample, name: '  Cafe\u0301  '})).name, 'Café');
  assert.equal(parsePreset(json({...sample, name: '🎚️'.repeat(40)})).name, '🎚️'.repeat(40));
  console.log('Preset schema and UTF-8 limits passed, including ' + bad.length + ' invalid objects.');
}

function memoryStorage(initial = null) {
  return {
    value: initial,
    getItem(key) { assert.equal(key, presetStorageKey); return this.value; },
    setItem(key, value) { assert.equal(key, presetStorageKey); this.value = value; }
  };
}

function storageChecks() {
  const store = memoryStorage();
  const library = createPresetLibrary(() => store);
  assert.equal(library.warning, '');
  const first = library.save('  Café  ', baseline);
  assert.throws(() => library.save('CAFE\u0301', changed), /already/);
  const second = library.save('Two', changed);
  assert.throws(() => library.rename(second, 'café'), /already/);
  const renamed = library.rename(first, 'CAFÉ');
  assert.deepEqual(renamed.controls, baseline);
  const latest = library.update(renamed, changed);
  assert.deepEqual(latest.controls, changed);
  assert.throws(() => library.update(renamed, baseline), /Select/);
  assert.throws(() => { latest.controls.low = 1; }, TypeError);
  const reopened = createPresetLibrary(() => store);
  assert.deepEqual(reopened.items, library.items);
  reopened.remove(reopened.items[0]);
  assert.throws(() => library.save('New', changed), /another tab/);
  library.refresh();
  assert.deepEqual(library.items, [second]);
  assert.equal(library.save('New', changed).name, 'New');
  const broken = () => { throw Error('storage unavailable'); };
  for (const provider of [broken, () => ({getItem: broken}), () => ({...memoryStorage(), setItem: broken})]) {
    const fallback = createPresetLibrary(provider);
    const item = fallback.save('Temporary', changed);
    assert.match(fallback.warning, /tab/);
    assert.deepEqual(parsePreset(presetJSON(item)).controls, changed);
    fallback.refresh();
    assert.deepEqual(fallback.items, [item]);
  }
  for (const raw of ['garbage', '{"version":1,"presets":[' + duplicate + ']}',
                     json({version: 4, presets: []}), json({version: 1, presets: [sample, sample]}),
                     json({version: 1, presets: [{...sample, controls: {}}]})]) {
    const disk = memoryStorage(raw);
    const fallback = createPresetLibrary(() => disk);
    assert.match(fallback.warning, /untouched/);
    fallback.save('Temporary', changed);
    assert.equal(disk.value, raw);
  }
  console.log('Save, update, rename, deletion, reopening, concurrent changes and restricted storage passed.');
}

async function dialogChecks() {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, {url: 'https://studio.invalid/'});
  const { window } = dom;
  const { document, Event } = window;
  Object.assign(globalThis, {window, document});
  const $ = id => document.getElementById(id);
  const dialog = $('presetDialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
  const files = [];
  window.HTMLAnchorElement.prototype.click = function () {
    files.push({name: this.download, blob: objectURLs.get(this.href)});
  };
  const objectURLs = new Map(), oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  URL.createObjectURL = blob => {
    const url = 'blob:local-test/' + objectURLs.size;
    objectURLs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = url => objectURLs.delete(url);
  const timeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms, ...args) => {
    const t = timeout(callback, ms, ...args);
    if (ms === 30000) t.unref();
    return t;
  };
  const click = id => { assert.equal($(id).disabled, false, id + ' disabled'); $(id).click(); };
  const input = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event('input')); };
  async function upload(data, name = 'Studio.effbandlab.json') {
    const file = new File([data], name, {type: 'application/json'});
    const el = $('presetFile');
    Object.defineProperty(el, 'files', {value: [file], configurable: true});
    await el.onchange();
  }
  let controls = baseline, applied = 0, paused = 0, reference = false;
  const setup = () => bindPresets({
    profiles: Array.from({length: 8}, (_, i) => ({name: 'Profile ' + i})),
    current: () => controls, hasReference: () => reference, pause: () => ++paused,
    apply: saved => { controls = presetControls(saved.settings, saved.amount); ++applied; }
  });
  try {
    let ui = setup();
    ui.sync(true);
    assert($('presets').disabled);
    ui.sync(false);
    $('save').open = true;
    click('presets');
    assert(!dialog.open && paused === 0);
    $('save').open = false;
    click('presets');
    assert.equal(paused, 1);
    assert(dialog.open && !$('presetEmpty').hidden);
    assert.equal(document.activeElement, $('presetName'));
    input('presetName', '  Late Night  ');
    click('presetSave');
    assert.equal($('presetSelect').value, 'Late Night');
    assert.equal($('presetActive').textContent, 'Late Night');
    assert($('presetUpdate').disabled && $('presetModified').hidden);
    input('presetName', 'late night');
    click('presetSave');
    assert.match($('presetError').textContent, /already/);
    assert.equal($('presetName').getAttribute('aria-invalid'), 'true');
    assert.equal($('presetSelect').options.length, 1);
    click('presetClose');
    controls = changed;
    ui.sync(false);
    assert(!$('presetModified').hidden);
    click('presets');
    click('presetUpdate');
    click('presetCancel');
    click('presetExport');
    assert.equal(files[0].name, 'Late Night.effbandlab.json');
    assert.deepEqual(JSON.parse(await files[0].blob.text()), sample);
    click('presetUpdate');
    click('presetConfirm');
    assert($('presetModified').hidden);
    click('presetRename');
    input('presetRenameName', 'Studio / bright');
    click('presetConfirm');
    assert.equal($('presetActive').textContent, 'Studio / bright');
    click('presetExport');
    assert.equal(files[1].name, 'Studio _ bright.effbandlab.json');
    assert.deepEqual(JSON.parse(await files[1].blob.text()).controls, changed);
    click('presetClose');
    controls = baseline;
    reference = true;
    ui = setup();
    ui.sync(false);
    click('presets');
    assert.equal($('presetSelect').value, 'Studio / bright');
    assert.match($('presetMatch').textContent, /current reference/);
    click('presetApply');
    assert(!dialog.open && applied === 1);
    assert.deepEqual(controls, changed);
    assert(ui.active);
    click('presets');
    await upload(json(sample));
    assert.equal($('presetSelect').value, 'Late Night');
    assert.deepEqual(controls, changed, 'Import must not replace current controls');
    await upload(json(sample));
    assert.match($('presetActionTitle').textContent, /already/);
    click('presetConfirm');
    assert.match($('presetError').textContent, /already/);
    assert.equal($('presetRenameName').getAttribute('aria-invalid'), 'true');
    input('presetRenameName', 'Second copy');
    assert(!$('presetRenameName').hasAttribute('aria-invalid'));
    click('presetConfirm');
    assert.equal($('presetSelect').value, 'Second copy');
    assert.equal($('presetSelect').options.length, 3);
    click('presetDelete');
    dialog.dispatchEvent(new Event('cancel', {cancelable: true}));
    assert.equal($('presetSelect').options.length, 3);
    click('presetDelete');
    click('presetConfirm');
    assert.equal($('presetSelect').options.length, 2);
    for (const [blob, name] of [['{', 'bad.json'], [duplicate, 'duplicate.json'], [json(sample), 'wrong.wav'],
      ['\uFEFF\uFEFF' + json(sample), 'double-bom.json'],
      [new Uint8Array([255, 254]), 'binary.json'], ['a'.repeat(16385), 'big.json']]) {
      await upload(blob, name);
      assert(!$('presetError').hidden);
      assert.equal($('presetSelect').options.length, 2);
      assert.deepEqual(controls, changed);
    }
    await upload(json({...sample, name: '<input id="unexpected">'}));
    assert.equal($('unexpected'), null);
    const family = '👨‍👩‍👧‍👧';
    await upload(json({...sample, name: family.repeat(40)}));
    click('presetExport');
    assert.equal(files.at(-1).name, family.repeat(8) + '.effbandlab.json');
    assert.equal(JSON.parse(await files.at(-1).blob.text()).name, family.repeat(40));
    let resolve;
    const waiting = new Promise(done => { resolve = done; });
    const slow = {name: 'slow.json', size: 300, arrayBuffer: () => waiting};
    Object.defineProperty($('presetFile'), 'files', {value: [slow], configurable: true});
    const pending = $('presetFile').onchange();
    assert($('presetImport').disabled);
    click('presetClose');
    click('presets');
    resolve(new TextEncoder().encode(json({...sample, name: 'Late import'})).buffer);
    await pending;
    assert.equal($('presetSelect').options.length, 4);
    assert.equal($('presetSelect').value, 'Studio / bright');
    assert(!$('presetImport').disabled);
    const otherTab = createPresetLibrary(() => window.localStorage);
    const updated = otherTab.update(otherTab.find('Studio / bright'), baseline);
    input('presetName', 'Keep this draft');
    click('presetApply');
    assert(dialog.open && !$('presetModified').hidden);
    assert.match($('presetError').textContent, /another tab/);
    assert.equal($('presetName').value, 'Keep this draft');
    assert.deepEqual(controls, changed);
    const count = files.length;
    click('presetExport');
    assert.deepEqual(JSON.parse(await files.at(-1).blob.text()).controls, baseline);
    otherTab.remove(updated);
    click('presetExport');
    assert.equal(files.length, count + 1);
    assert.match($('presetError').textContent, /another tab/);
    assert.equal($('presetSelect').options.length, 3);
    assert(!ui.active);
    assert.equal(applied, 1);
    click('presetClose');
    ui.clear();
    ui.sync(false);
    assert($('presetIndicator').hidden);
    Object.defineProperty(window, 'localStorage', {configurable: true, get() { throw Error('Denied'); }});
    ui = setup();
    ui.sync(false);
    click('presets');
    assert.match($('presetStorage').textContent, /only in this tab/);
    input('presetName', 'Session');
    click('presetSave');
    click('presetClose');
    click('presets');
    assert.equal($('presetSelect').value, 'Session');
    click('presetDelete');
    click('presetConfirm');
    assert(!ui.active && !$('presetEmpty').hidden);
    assert.deepEqual(controls, changed);
    console.log('Dialog save, explicit update, active state, JSON round trip, rename, confirmation and session fallback passed.');
  } finally {
    URL.createObjectURL = oldCreate;
    URL.revokeObjectURL = oldRevoke;
    globalThis.setTimeout = timeout;
    dom.window.close();
  }
}

validation();
storageChecks();
await dialogChecks();
