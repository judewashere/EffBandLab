import { convertBandLab, effectLabel, validFxRow } from './bandlab.js';
import { bandLabLimit, fetchBandLab } from './bandlab-link.js';

// v1 carries ten mastering controls. v2 adds a small, fixed-format FX rack.
// Never persist a remote link, user ID, reference, filename or audio.
export const presetStorageKey = 'effbandlab.presets.v1';
const format = 'effbandlab.preset';
const version = 1;
const fileLimit = 16384;
const fields = {
  profile: [0, 7], intensity: [0, 100], autoGain: null, inputGain: [-20, 20],
  low: [-6, 6], mid: [-6, 6], high: [-6, 6], eqEnabled: null,
  ceiling: [-6, 0], matchAmount: [0, 100]
};
const keys = Object.keys(fields);
const headerKeys = ['format', 'version', 'name', 'controls'];
const presetMembers = item => headerKeys.length + keys.length +
  (item.controls.fx ? 1 + 3 * item.controls.fx.length : 0);
const archiveVersion = entries => entries.some(x => x.version === 2) ? 2 : version;
const segmenter = typeof globalThis.Intl?.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, {granularity: 'grapheme'}) : null;
const nameKey = name => name.toLowerCase().replaceAll('ς', 'σ');
const sameName = (a, b) => nameKey(a) === nameKey(b);
const same = (a, b) => keys.every(key => a[key] === b[key]) &&
  (a.fx === b.fx || (a.fx?.length === b.fx?.length && a.fx.every((stage,i) => {
    const other = b.fx[i];
    return stage.slug === other.slug && stage.bypass === other.bypass && stage.values.every((x,j) => x === other.values[j]);
  })));

function exact(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

// After exact schema validation, extra JSON member separators can only be
// duplicate keys. Native and web decoders otherwise keep different values.
function checkMembers(text, expected) {
  const number = /\s*(-?[\d.]+)(?:[Ee][+-]?\d+)?/y;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && ':,['.includes(text[i])) {
      if (text[i] === ':') expected--;
      // Match Swift's rejection of nonzero numbers rounded to zero by JSON.parse.
      number.lastIndex = i + 1;
      const token = number.exec(text);
      if (token && Number(token[0]) === 0 && /[1-9]/.test(token[1]))
        throw new Error('A preset value is too small to represent.');
    }
  }
  if (expected !== 0) throw new Error('This preset contains duplicate fields.');
}

function* characters(value) {
  if (!segmenter) yield* value;
  else for (const part of segmenter.segment(value)) yield part.segment;
}

function nameOf(input) {
  if (typeof input !== 'string') throw new Error('A preset needs a name.');
  const name = input.trim().normalize('NFC');
  // Like the Apple writer, reserve room for keys, escapes and decimal spelling.
  if (new TextEncoder().encode(name).length > fileLimit - 512)
    throw new Error('Use a shorter preset name so it can be shared.');
  if (/^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.test(name))
    throw new Error('Enter a visible preset name.');
  if (/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(name)) throw new Error('Use a single line of text for the name.');
  let count = 0;
  for (const _ of characters(name)) {
    if (++count > 40) throw new Error('Use 40 characters or fewer for the preset name.');
  }
  return name;
}

// Keep long grapheme clusters intact while leaving room for the extension.
// This matches the native app's 220-byte filename stem.
function filename(name) {
  const encoder = new TextEncoder();
  let stem = '', size = 0;
  for (const part of characters(name.replace(/[\\/:*?"<>|]/g, '_'))) {
    size += encoder.encode(part).length;
    if (size > 220) break;
    stem += part;
  }
  return (stem.replace(/^[.\s]+|[.\s]+$/g, '') || 'Preset') + '.effbandlab.json';
}

function validateControls(values) {
  const hasFX = !!values && Object.hasOwn(values,'fx');
  if (!exact(values, hasFX ? [...keys,'fx'] : keys)) throw new Error('This preset has missing or unexpected controls.');
  for (const key of keys) {
    const range = fields[key], n = values[key];
    if (range ? !Number.isFinite(n) || n < range[0] || n > range[1] ||
        (key === 'profile' && !Number.isInteger(n)) : typeof n !== 'boolean')
      throw new Error('Invalid preset value for “' + key + '”.');
  }
  if (!hasFX) return Object.freeze({...values});
  if (!Array.isArray(values.fx) || !values.fx.length || values.fx.length > 20)
    throw new Error('Choose an FX rack with 1 to 20 effects.');
  const fx = Array.from(values.fx, stage => {
    if (!exact(stage, ['slug','bypass','values']) || typeof stage.slug !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9]{0,47}$/.test(stage.slug) || typeof stage.bypass !== 'boolean' ||
        !validFxRow(stage.values)) throw new Error('Invalid effect in preset.');
    return Object.freeze({slug:stage.slug, bypass:stage.bypass, values:Object.freeze([...stage.values])});
  });
  return Object.freeze({...values, fx:Object.freeze(fx)});
}

export function presetControls(settings, amount) {
  return validateControls({
    profile: settings.profile, intensity: settings.intensity,
    autoGain: !!settings.auto_gain, inputGain: settings.input_gain_db,
    low: settings.low_db, mid: settings.mid_db, high: settings.high_db,
    eqEnabled: !settings.eq_bypass, ceiling: settings.ceiling_db, matchAmount: amount,
    ...(settings.fx?.length ? {fx:settings.fx} : {})
  });
}

export function restorePreset(controls) {
  const v = validateControls(controls);
  return {
    settings: {
      profile: v.profile, intensity: v.intensity, auto_gain: Number(v.autoGain),
      input_gain_db: v.inputGain, low_db: v.low, mid_db: v.mid, high_db: v.high,
      eq_bypass: Number(!v.eqEnabled), ceiling_db: v.ceiling,
      ...(v.fx ? {fx:v.fx} : {})
    },
    amount: v.matchAmount
  };
}

function record(name, controls) {
  controls = validateControls(controls);
  const entry = Object.freeze({format, version: controls.fx ? 2 : version, name: nameOf(name), controls});
  if (controls.fx && new TextEncoder().encode(entry.name).length > 7680)
    throw new Error('Use a shorter name for this FX preset.');
  if (new TextEncoder().encode(JSON.stringify(entry)).length > fileLimit)
    throw new Error('Use a shorter preset name to fit the 16 KiB file limit.');
  return entry;
}

function validatePreset(input) {
  if (!exact(input, headerKeys) ||
      input.format !== format || input.version !== (input.controls?.fx ? 2 : version))
    throw new Error('Choose an EffBandLab version 1 or 2 preset.');
  return record(input.name, input.controls);
}

export function presetJSON(item) {
  return JSON.stringify(validatePreset(item));
}

export function parsePreset(text) {
  if (typeof text !== 'string' || !text.length) throw new Error('This preset file is empty.');
  if (text.length > fileLimit || new TextEncoder().encode(text).length > fileLimit)
    throw new Error('Choose a preset file no larger than 16 KiB.');
  let input;
  try { input = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('This file does not contain valid preset JSON.'); }
  const preset = validatePreset(input);
  checkMembers(text, presetMembers(preset));
  return preset;
}

// Never replace a damaged library or a newer format. Session edits stay
// usable and exportable when localStorage is restricted or out of space.
export function createPresetLibrary(getStorage = () => window.localStorage) {
  let storage, snapshot, items = Object.freeze([]), warning = '';
  function session(reason) {
    storage = null;
    warning = reason + ' Changes last only in this tab. Export a preset to keep it.';
  }
  function refresh() {
    if (!storage) return;
    let raw;
    try { raw = storage.getItem(presetStorageKey); }
    catch { session('Browser storage is unavailable.'); return; }
    if (raw === snapshot) return;
    try {
      const data = raw === null ? {version, presets: []} : JSON.parse(raw);
      if (!exact(data, ['version', 'presets']) || !Array.isArray(data.presets))
        throw new Error();
      const entries = data.presets.map(validatePreset);
      if (data.version !== archiveVersion(entries)) throw new Error();
      if (raw !== null) checkMembers(raw, entries.reduce((n, x) => n + presetMembers(x), 2));
      if (new Set(entries.map(x => nameKey(x.name))).size !== entries.length) throw new Error();
      items = Object.freeze(entries);
      snapshot = raw;
    } catch { session('The saved library could not be read. It was left untouched.'); }
  }
  try {
    storage = getStorage();
    if (!storage) throw new Error();
    refresh();
  } catch { session('Browser storage is unavailable.'); }
  const find = name => items.find(item => sameName(item.name, name));
  function commit(next) {
    if (storage) {
      let raw;
      try { raw = storage.getItem(presetStorageKey); }
      catch { session('Browser storage is unavailable.'); }
      if (storage && raw !== snapshot)
        throw new Error('Presets changed in another tab. Close and reopen My presets to refresh.');
      if (storage) {
        try {
          const serialized = JSON.stringify({version: archiveVersion(next), presets: next});
          storage.setItem(presetStorageKey, serialized);
          snapshot = serialized;
        } catch { session('The browser couldn’t save the library.'); }
      }
    }
    items = Object.freeze(next);
  }
  function replace(previous, next) {
    if (previous && !items.includes(previous)) throw new Error('Select a saved preset.');
    const duplicate = next && find(next.name);
    if (duplicate && duplicate !== previous) throw new Error('That preset name is already in use. Choose another name.');
    if (!previous) commit([...items, next]);
    else if (!next) commit(items.filter(x => x !== previous));
    else commit(items.map(x => x === previous ? next : x));
    return next;
  }
  return {
    get items() { return items; },
    get warning() { return warning; },
    refresh, find,
    save(name, controls) { return replace(null, record(name, controls)); },
    rename(item, name) { return replace(item, record(name, item.controls)); },
    update(item, controls) { return replace(item, record(item.name, controls)); },
    remove(item) { replace(item, null); }
  };
}

function metric(value, signed = false) {
  const rounded = Number(value.toFixed(2));
  return ((signed && rounded > 0 ? '+' : '') + rounded).replace('-', '−');
}

export function bindPresets({profiles, current:master, apply, hasReference, pause}) {
  const $ = id => document.getElementById(id);
  const library = createPresetLibrary();
  const dialog = $('presetDialog'), menu = $('presetSelect'), name = $('presetName');
  const rename = $('presetRenameName');
  let active = null, action = null, locked = true, reading = false, ticket = 0, controller, layer;
  function current() {
    const values = master();
    if (!layer) return values;
    const {fx,...base} = values;
    return layer.fx?.length ? {...base,fx:layer.fx} : base;
  }
  const selected = () => library.find(menu.value);
  const base = v => profiles[v.profile].name + ' · ' + metric(v.intensity) + '%' +
    (v.fx ? ' · ' + v.fx.filter(x => !x.bypass).length + '/' + v.fx.length + ' FX on' : '');
  const gain = v => (v.autoGain ? 'Auto gain' : 'Input ' + metric(v.inputGain, true) + ' dB') +
    ' · Ceiling ' + metric(v.ceiling) + ' dBTP';

  function message(text = '', error = false, field) {
    for (const input of [name, rename, $('bandName'), $('bandLink')]) {
      if (field === input) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    $('presetError').hidden = !text || !error;
    $('presetError').textContent = error ? text : '';
    $('presetMessage').hidden = !text || error;
    $('presetMessage').textContent = error ? '' : text;
  }
  function controls() {
    const item = selected(), busy = locked || reading;
    const values = current();
    $('presetCurrent').textContent = layer ? layer.name + ' · ' +
      (values.fx?.length ? values.fx.length + ' inserts' : 'No inserts') : base(values) + ' · ' + gain(values);
    $('presetTitle').textContent = layer ? 'Track presets' : 'My presets';
    $('presetNew').querySelector('label').textContent = layer ? 'Save track inserts' : 'Save current settings';
    $('presetApply').textContent = layer ? 'Apply to track' : 'Apply';
    $('presetStorage').toggleAttribute('data-session', !!library.warning);
    $('presetStorage').textContent = library.warning || 'Saved locally in this browser.';
    for (const id of ['presetName', 'presetSave', 'presetImport', 'presetConfirm','presetBand','bandStore','bandUse','bandFetch'])
      $(id).disabled = busy;
    for (const id of ['presetApply', 'presetRename', 'presetDelete', 'presetExport', 'presetSelect'])
      $(id).disabled = busy || !item;
    if (layer) {
      $('presetApply').disabled = busy || !item?.controls.fx;
      $('presetSave').disabled = busy || !values.fx;
    }
    $('presetUpdate').disabled = busy || !item || (layer ?
      !values.fx || !item.controls.fx || same({fx:values.fx},{fx:item.controls.fx}) : same(values, item.controls));
    if (!item) return;
    const v = item.controls;
    const state = active !== item || layer ? '' : same(values, v) ? ' · Active' : ' · Modified';
    $('presetBase').textContent = layer ? (v.fx ? 'Apply inserts only to ' + layer.name : 'Master settings only') : base(v) + state;
    for (const id of ['presetTone','presetGain','presetMatch']) $(id).hidden = !!layer;
    $('presetChain').hidden = !v.fx;
    $('presetChain').textContent = v.fx ? v.fx.map(x => effectLabel(x.slug)+(x.bypass ? ' (off)' : '')).join(' · ') : '';
    $('presetTone').textContent = (v.eqEnabled ? '' : 'EQ off · ') + 'Low ' + metric(v.low, true) +
      ' · Mid ' + metric(v.mid, true) + ' · High ' + metric(v.high, true) + ' dB';
    $('presetGain').textContent = gain(v);
    $('presetMatch').textContent = v.matchAmount === 0 ? 'Reference matching off' :
      'Match ' + metric(v.matchAmount) + '%' + (hasReference() ? ' with the current reference' : ' when a reference is loaded');
  }
  function sync(busy) {
    locked = busy;
    $('presets').disabled = busy;
    $('presets').toggleAttribute('data-active', !!active);
    $('presetIndicator').hidden = !active;
    const label = active?.name ?? '';
    if ($('presetActive').textContent !== label) {
      $('presetActive').textContent = label;
      $('presetActive').title = label;
    }
    $('presetModified').hidden = !active || same(active.controls, master());
    if (dialog.open) controls();
  }
  function populate(pick) {
    menu.replaceChildren();
    for (const item of library.items) {
      const option = document.createElement('option');
      option.value = option.textContent = item.name;
      menu.append(option);
    }
    if (pick) menu.value = pick.name;
    $('presetCount').textContent = String(library.items.length);
    $('presetEmpty').hidden = !!library.items.length;
    $('presetSaved').hidden = !library.items.length;
    controls();
    sync(locked);
  }
  function back(focus) {
    endBand();
    action = null;
    $('bandForm').hidden = $('bandReview').hidden = true;
    $('presetMain').hidden = false;
    $('presetAction').hidden = true;
    message();
    if (focus) focus.focus();
  }
  function refresh() {
    library.refresh();
    if (active) active = library.find(active.name) || null;
  }
  // Keep the user's draft and show the new values before acting on a row
  // that another tab changed while the dialog was open.
  function checkedSelection() {
    if (locked || reading || action || !dialog.open) return;
    const previous = selected();
    if (!previous) return;
    refresh();
    const item = library.find(previous.name);
    if (item === previous) return item;
    populate(item);
    if (item?.name === previous.name && same(item.controls, previous.controls)) return item;
    message('This preset changed in another tab. Review your selection and try again.', true);
    (library.items.length ? menu : name).focus();
  }
  function open(target) {
    if (locked || document.querySelector('dialog[open]')) return;
    layer = target;
    pause();
    ++ticket;
    reading = false;
    refresh();
    back();
    name.value = '';
    populate(layer ? library.items.find(item => item.controls.fx) : active);
    dialog.showModal();
    // A software keyboard here covers import and library controls in Safari.
    if (!navigator.maxTouchPoints) (library.items.length ? menu : name).focus();
    return true;
  }
  function begin(kind, item) {
    if (locked || reading || !item) return;
    const naming = kind === 'rename' || kind === 'import';
    action = {kind, item};
    message();
    $('presetMain').hidden = true;
    $('presetAction').hidden = false;
    $('presetRenameLabel').hidden = !naming;
    $('presetConfirm').toggleAttribute('data-delete', kind === 'delete');
    const title = '“' + item.name + '”';
    const [heading, copy, label] = {
      rename: ['Rename preset', 'Choose a unique name of up to 40 characters.', 'Rename'],
      import: ['Name already in use', title + ' is already saved. Choose a new name to import a separate copy.', 'Import'],
      update: ['Update ' + title + '?', 'Replace the saved controls with your current settings. ' +
               base(current()) + ' · ' + gain(current()), 'Update'],
      delete: ['Delete ' + title + '?', 'This removes the saved preset. Your current controls will stay as they are.', 'Delete']
    }[kind];
    $('presetActionTitle').textContent = heading;
    $('presetActionCopy').textContent = copy;
    $('presetConfirm').textContent = label;
    if (layer && kind === 'update')
      $('presetActionCopy').textContent = 'Replace only the saved inserts with the chain on ' + layer.name + '.';
    rename.value = naming ? item.name : '';
    if (naming) { rename.focus(); rename.select(); }
    else $('presetCancel').focus();
  }
  function finishImport(item) {
    back();
    populate(item);
    message('Imported “' + item.name + '”. Choose Apply to use it.');
    menu.focus();
  }
  function endBand() {
    if (action?.kind !== 'band') return;
    ++ticket;
    controller?.abort();
    controller = null;
    reading = false;
    $('bandLink').value = $('bandName').value = '';
    $('bandLink').disabled = $('bandTempo').disabled = false;
    $('bandStages').replaceChildren();
    $('bandNotes').replaceChildren();
    controls();
  }
  function showBand(text = '', onLayer = layer?.apply) {
    action = {kind:'band', onLayer};
    $('bandUse').textContent = onLayer ? 'Save to layer' : 'Save & apply';
    message();
    $('presetMain').hidden = $('bandReview').hidden = true;
    $('bandForm').hidden = false;
    $('bandLink').value = text;
    $('bandTempo').value = '120';
    dialog.scrollTop = 0;
    $(navigator.maxTouchPoints ? 'bandFormTitle' : 'bandLink').focus();
  }
  function reviewBand(text) {
    const item = convertBandLab(text, Number($('bandTempo').value));
    action.item = item;
    action.text = text;
    message();
    $('bandForm').hidden = true;
    $('bandReview').hidden = false;
    $('bandSummary').textContent = base(item.controls);
    $('bandName').value = item.name;
    $('bandStages').replaceChildren(...(item.controls.fx || []).map(stage => {
      const li = document.createElement('li');
      li.textContent = effectLabel(stage.slug) + (stage.bypass ? ' · Off' : '');
      return li;
    }));
    $('bandNotes').replaceChildren(...item.notes.map(note => {
      const p = document.createElement('p');
      p.textContent = note;
      if (note.startsWith('Skipped')) p.className = 'warning';
      return p;
    }));
    $('bandHeading').tabIndex = -1;
    $('bandHeading').focus();
    dialog.scrollTop = 0;
  }
  $('presetBand').onclick = () => showBand();
  $('bandBack').onclick = () => back($('presetBand'));
  $('bandLink').oninput = () => { if (action) delete action.text; message(); };
  $('bandName').oninput = $('bandTempo').oninput = () => message();
  $('bandEdit').onclick = () => {
    message();
    $('bandReview').hidden = true;
    $('bandForm').hidden = false;
    $('bandLink').focus();
    dialog.scrollTop = 0;
  };
  $('bandForm').onsubmit = async event => {
    event.preventDefault();
    if (action?.kind !== 'band' || locked || reading || !dialog.open) return;
    const link = $('bandLink'), tempo = $('bandTempo'), value = link.value.trim();
    if (!value) { message('Paste a BandLab preset link or FX JSON.', true, link); link.focus(); return; }
    if (!tempo.value || !tempo.validity.valid) {
      message('Use a tempo between 20 and 300 BPM.', true); tempo.focus(); return;
    }
    const request = ++ticket, abort = controller = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 12000);
    reading = link.disabled = tempo.disabled = true;
    controls();
    message('Reading preset…');
    try {
      const text = action.text || (/^[{\[]/.test(value) ? value : await fetchBandLab(value, abort.signal));
      if (request === ticket && dialog.open) reviewBand(text);
    } catch (error) {
      if (request === ticket && dialog.open)
        message(abort.signal.aborted ? 'BandLab timed out. Try again or paste the FX JSON.' :
          error.message || 'Couldn’t read this preset.', true, link);
    } finally {
      clearTimeout(timeout);
      if (request === ticket) {
        controller = null;
        reading = link.disabled = tempo.disabled = false;
        controls();
      }
    }
  };
  $('bandReview').onsubmit = event => {
    event.preventDefault();
    if (action?.kind !== 'band' || !action.item || locked || reading || !dialog.open) return;
    try {
      const item = library.save($('bandName').value, action.item.controls);
      if (event.submitter !== $('bandUse')) return finishImport(item);
      const toLayer = action.onLayer;
      if (!toLayer) active = item;
      dialog.close();
      if (toLayer) toLayer(item);
      else apply(restorePreset(item.controls));
      sync(locked);
    } catch (error) { message(error.message, true, $('bandName')); $('bandName').focus(); }
  };
  $('presets').onclick = () => open();
  $('presetClose').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    ++ticket;
    reading = false;
    endBand();
    action = null;
    layer = null;
  });
  dialog.addEventListener('cancel', event => {
    if (action) { event.preventDefault(); back(action.kind === 'band' ? $('presetBand') : menu); }
  });
  menu.onchange = () => { message(); controls(); };
  name.oninput = rename.oninput = () => message();
  $('presetNew').onsubmit = event => {
    event.preventDefault();
    if (locked || reading || action) return;
    try {
      if (layer && !layer.fx?.length) throw new Error('Add an insert first.');
      const saved = library.save(name.value, current());
      if (!layer) active = saved;
      name.value = '';
      populate(saved);
      message('Saved “' + saved.name + '”.');
      menu.focus();
    } catch (error) { message(error.message, true, name); name.focus(); }
  };
  $('presetApply').onclick = () => {
    const item = checkedSelection();
    if (!item) return;
    if (layer) {
      const target = layer;
      dialog.close();
      target.apply(item);
      return;
    }
    active = item;
    dialog.close();
    apply(restorePreset(active.controls));
    sync(locked);
  };
  $('presetRename').onclick = () => begin('rename', selected());
  $('presetDelete').onclick = () => begin('delete', selected());
  $('presetUpdate').onclick = () => begin('update', selected());
  $('presetCancel').onclick = () => back(menu);
  $('presetAction').onsubmit = event => {
    event.preventDefault();
    if (!action || locked || reading) return;
    const {kind, item} = action;
    try {
      if (kind === 'import') return finishImport(library.save(rename.value, item.controls));
      let pick, result;
      if (kind === 'delete') {
        library.remove(item);
        if (active === item) active = null;
        pick = active;
        result = 'Deleted “' + item.name + '”.';
      } else if (kind === 'rename') {
        pick = library.rename(item, rename.value);
        if (active === item) active = pick;
        result = 'Renamed to “' + pick.name + '”.';
      } else {
        pick = library.update(item, layer ? {...item.controls, fx:layer.fx} : current());
        if (!layer || active === item) active = pick;
        result = 'Updated “' + pick.name + '”.';
      }
      back();
      populate(pick);
      message(result);
      (library.items.length ? menu : name).focus();
    } catch (error) {
      const field = $('presetRenameLabel').hidden ? null : rename;
      message(error.message, true, field);
      field?.focus();
    }
  };
  const fileInput = $('presetFile');
  $('presetImport').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file || action || locked || reading || !dialog.open) return;
    const request = ++ticket;
    reading = true;
    message();
    controls();
    try {
      if (!/\.json$/i.test(file.name)) throw new Error('Choose an EffBandLab preset JSON file.');
      if (file.size > bandLabLimit) throw new Error('Choose one FX preset under 256 KiB.');
      const bytes = await file.arrayBuffer();
      if (!dialog.open || request !== ticket) return;
      let text;
      try { text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
      catch { throw new Error('Choose a UTF-8 preset JSON file.'); }
      let decoded;
      try { decoded = JSON.parse(text.replace(/^\uFEFF/, '')); } catch {}
      if (decoded && typeof decoded === 'object' && !('format' in decoded) && !('controls' in decoded)) {
        reading = false;
        controls();
        showBand(text);
        reviewBand(text);
        return;
      }
      const item = parsePreset(text);
      reading = false;
      controls();
      if (library.find(item.name)) begin('import', item);
      else finishImport(library.save(item.name, item.controls));
    } catch (error) {
      if (request === ticket && dialog.open) message(error.message || 'Couldn’t import this preset.', true);
    } finally {
      if (request === ticket) { reading = false; controls(); }
    }
  };
  $('presetExport').onclick = () => {
    const item = checkedSelection();
    if (!item) return;
    let url;
    try {
      const blob = new Blob([presetJSON(item)], {type: 'application/json'});
      url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = filename(item.name);
      link.href = url;
      link.click();
      message('Exported “' + item.name + '”.');
    } catch { message('This browser couldn’t download the preset.', true); }
    finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 30000); }
  };
  return {
    sync,
    open,
    openBandLab(onLayer, target) { if (open(target)) showBand('',onLayer); },
    get active() { return !!active; },
    get effects() { return library.items.filter(x => x.controls.fx); },
    get selected() { return active; },
    restoreSelection(item) { active = item ? library.find(item.name) || null : null; },
    refresh,
    clear() { active = null; }
  };
}
