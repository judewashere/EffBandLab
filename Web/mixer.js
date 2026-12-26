import { element, stamp, number } from './visuals.js';

const $ = element;
const maximum = 8;
const timing = ['offset', 'trimStart', 'trimEnd'];
const samples = track => track.left.length / track.sampleRate;
const defaultClip = {gainDb:0, pan:0, offset:0, trimStart:0, trimEnd:0, muted:false, solo:false};
const duration = clip => samples(clip.track) - clip.trimStart - clip.trimEnd;
const colors = ['#78cfb9','#f3bc71','#90bbfd','#d8a2e7','#d3d580','#f5938a','#8fcfdb','#c6b0ff'];

export function bindTools(redraw) {
  const items = ['Layers','Sound','Fx','Match'];
  function select(label) {
    $('studio').dataset.tool = label;
    for (const [index,name] of items.entries()) {
      $('show'+name).setAttribute('aria-pressed', String(label === name));
      $(['layers','tone','fx','match'][index]).hidden = name !== label;
    }
    redraw();
  }
  items.forEach(name => { $('show'+name).onclick = () => select(name); });
  return select;
}

function button(label, className) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  return b;
}

const waves = new WeakMap();
// Cache the real peak envelope by PCM identity. Timing changes crop the
// viewport without sampling the full track again while a fader is moving.
function drawClip(track) {
  if (waves.has(track)) return waves.get(track);
  const peaks = [], size = 256, scale = track.left.length / size;
  for (let i=0; i<size; i++) {
    let peak = 0;
    const start = Math.floor(i*scale), stop = Math.max(start+1, Math.floor((i+1)*scale));
    for (let j=start; j<stop; j++)
      peak = Math.max(peak, Math.abs(track.left[j]), Math.abs((track.right || track.left)[j]));
    peaks.push(peak);
  }
  const max = Math.max(.001,...peaks);
  const path = peaks.map((value,i) => {
    const h = Math.max(.45,17*Math.sqrt(value/max));
    return 'M'+(2*i+1)+' '+(18-h).toFixed(1)+'V'+(18+h).toFixed(1);
  }).join('');
  waves.set(track,path);
  return path;
}

function clipRow(clip, activate, change) {
  const row = document.createElement('div'), name = document.createElement('span');
  const label = document.createElement('strong'), info = document.createElement('small');
  const select = button('', 'layerSelect'), lane = document.createElement('span');
  const mute = button('Mute','mute'), solo = button('Solo','solo');
  const wave = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path = document.createElementNS(wave.namespaceURI,'path');
  path.setAttribute('d', drawClip(clip.track));
  wave.setAttribute('preserveAspectRatio', 'none');
  wave.setAttribute('aria-hidden','true');
  wave.append(path);
  lane.className = 'lane';
  lane.append(wave);
  name.className = 'clipName';
  label.dir = 'auto';
  name.append(label,info);
  select.append(name,lane);
  row.className = 'clipRow';
  row.append(select,mute,solo);
  select.onclick = () => activate(clip.id);
  mute.onclick = () => change(clip.id, 'muted');
  solo.onclick = () => change(clip.id, 'solo');
  return {row,select,label,info,wave,mute,solo};
}

function setSlider(id, value, text) {
  const input = $(id), min = Number(input.min), range = Number(input.max) - min;
  input.value = String(value);
  input.style.setProperty('--center', (-min / range * 100) + '%');
  input.style.setProperty('--pos', ((value - min) / range * 100) + '%');
  input.setAttribute('aria-valuetext', text);
  input.previousElementSibling.textContent = text;
}

// The editor keeps an immutable draft until the worker has produced both
// a new mix and a valid master. Undo only retains one previous arrangement.
export function bindMixer({schedule, report, currentTime, presets, frameLimit}) {
  let nextID = 0, active, undo, project, saved, drag, locked = true, fxKey;
  const rows = new Map();
  const items = () => project?.items || [];
  const selected = () => items().find(c => c.id === active) || items()[0];
  const count = () => items().length;
  const layer = track => ({...defaultClip, id:++nextID, track, name:track.title});
  const menu = $('layerFx');
  const show = id => { active = id; drag = null; sync(locked); };

  function plan(tracks, append, name, demo = false) {
    const old = append ? items() : [];
    if (old.length + tracks.length > maximum) throw new Error('A mix can hold up to eight layers.');
    const all = [...old, ...tracks.map(layer)];
    const rate = append && project ? project.rate : tracks[0].sampleRate;
    return {items:all, rate, name:append && project ? project.name : name || tracks[0].title, demo};
  }
  function commit(next, append = false) {
    if (next !== project) {
      undo = append ? {project:saved, active} : null;
      active = next ? next.items[append ? count() : 0].id : undefined;
      drag = null;
      $('timing').open = false;
    }
    saved = project = next;
  }
  function rollback() {
    project = saved;
    undo = drag = null;
    if (project) active = selected().id;
  }
  function edit(next, id = active, key) {
    if (locked) return;
    if (!key || key !== drag) undo = {project, active};
    drag = key;
    active = id;
    project = {...project, items:next, demo:false};
    schedule(!key);
  }
  function change(values,key) {
    const c = selected();
    if (locked || !c || Object.keys(values).every(k => c[k] === values[k])) return;
    edit(items().map(item => item === c ? {...c,...values} : item), c.id, key);
  }
  function toggle(id, name) {
    edit(items().map(item => item.id === id ? {...item,[name]:!item[name]} : item), id);
  }
  function modifyTime(key, value) {
    const c = selected();
    if (!c || locked || !Number.isFinite(value) || value < 0) {
      report(new Error('Use a positive time in seconds or zero.'));
      if (c) $(key).value = c[key];
      sync(locked);
      return;
    }
    const next = {...c,[key]:value};
    const frames = c.track.left.length - Math.round(next.trimStart*c.track.sampleRate) -
      Math.round(next.trimEnd*c.track.sampleRate);
    if (frames < 1) report(new Error('Trim less to leave some audio on this layer.'));
    else if (Math.round(next.offset*project.rate) + Math.max(1,Math.round(frames*(project.rate/c.track.sampleRate))) > frameLimit)
      report(new Error('This start time makes the mix too long. Try an earlier position.'));
    else change({[key]:value});
    $(key).value = selected()[key];
  }
  function setEffects(c) {
    const fx = presets.effects;
    const key = JSON.stringify([c.name,c.fxName,c.fx,fx.map(x => [x.name,x.controls.fx])]);
    if (key === fxKey) return;
    fxKey = key;
    menu.replaceChildren();
    function option(label, value) {
      const node = document.createElement('option');
      node.value = value;
      node.textContent = label;
      menu.append(node);
    }
    option('No effects', '');
    if (c.fx) option(c.fxName, 'current');
    fx.forEach((item,i) => {
      if (item.name !== c.fxName || JSON.stringify(item.controls.fx) !== JSON.stringify(c.fx))
        option(item.name, String(i));
    });
    option('Import from BandLab…', 'import');
    menu.value = c.fx ? 'current' : '';
    menu.onchange = () => {
      const id = menu.value;
      if (id === 'import') {
        // Only the local FX snapshot is routed here. The master is unchanged.
        menu.value = selected().fx ? 'current' : '';
        const target = selected().id;
        presets.openBandLab(item => {
          if (target === selected()?.id && item.controls.fx)
            change({fx:item.controls.fx, fxName:item.name});
          else if (!item.controls.fx) report(new Error('Saved in My presets. Mastering presets apply to the whole mix.'));
        });
      } else if (!id) change({fx:undefined,fxName:undefined});
      else if (id !== 'current') {
        const item = fx[Number(id)];
        if (item) change({fx:item.controls.fx,fxName:item.name});
      }
    };
  }
  function sync(busy) {
    locked = busy;
    const all = items(), c = selected(), n = all.length;
    $('layerCount').hidden = !n;
    $('layerCount').textContent = String(n);
    $('layersTitle').textContent = n ? n+' / '+maximum : 'Layers';
    $('layersTitle').setAttribute('aria-label', n+' of '+maximum+' layers');
    $('addLayer').disabled = locked || n >= maximum || project !== saved;
    $('undoLayer').disabled = locked || !undo;
    $('undoLayer').hidden = !undo;
    $('layersEmpty').hidden = !!n;
    $('layerEditor').hidden = !n;
    const soloed = all.some(x => x.solo);
    $('silentMix').hidden = !n || all.some(x => !x.muted && (!soloed || x.solo));
    for (const [id,row] of rows) if (!all.some(x => x.id === id)) {
      row.row.remove();
      rows.delete(id);
    }
    if (!n) return;
    const end = Math.max(...all.map(x => x.offset + duration(x)));
    const list = $('layerList');
    for (const [i,x] of all.entries()) {
      if (!rows.has(x.id)) rows.set(x.id,clipRow(x,show,toggle));
      const {row,select,label,info,mute,solo,wave} = rows.get(x.id);
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null);
      row.style.setProperty('--clip',colors[i]);
      row.classList.toggle('selected', x === c);
      row.classList.toggle('quiet', x.muted || (soloed && !x.solo));
      select.disabled = mute.disabled = solo.disabled = busy;
      select.setAttribute('aria-pressed',String(x === c));
      label.textContent = x.name;
      info.textContent = stamp(duration(x),true) + ' · ' + number(x.gainDb,true) + ' dB' + (x.fx ? ' · FX' : '');
      select.title = x.name;
      for (const [btn,action,flag] of [[mute,'Mute',x.muted],[solo,'Solo',x.solo]]) {
        btn.setAttribute('aria-pressed',String(flag));
        btn.title = action+' '+x.name;
        btn.setAttribute('aria-label',btn.title);
      }
      wave.style.left = 100*x.offset/end + '%';
      wave.style.width = 100*duration(x)/end + '%';
      wave.setAttribute('viewBox', [512*x.trimStart/samples(x.track),0,512*duration(x)/samples(x.track),36].join(' '));
    }
    $('layerEditor').setAttribute('aria-label','Edit ' + c.name);
    if ($('layerName') !== document.activeElement || $('layerName').dataset.clip !== String(c.id)) {
      $('layerName').value = c.name;
      $('layerName').dataset.clip = c.id;
    }
    for (const el of $('layerEditor').querySelectorAll('input, button, select')) el.disabled = busy;
    $('duplicateLayer').disabled = busy || n === maximum;
    $('deleteLayer').disabled = busy || n <= 1;
    $('resetLayer').disabled = busy || (!c.fx && Object.keys(defaultClip).every(k => c[k] === defaultClip[k]));
    setSlider('layerVolume', c.gainDb, number(c.gainDb,true) + ' dB');
    setSlider('layerPan', c.pan * 100, c.pan ? (c.pan<0?'L ':'R ')+Math.round(100*Math.abs(c.pan)) : 'Center');
    for (const key of timing) if ($(key) !== document.activeElement || $(key).dataset.clip !== String(c.id)) {
      $(key).value = c[key];
      $(key).dataset.clip = c.id;
    }
    $('clipLength').textContent = stamp(duration(c),true)+' long';
    setEffects(c);
  }
  for (const [id,key,scale] of [['layerVolume','gainDb',1],['layerPan','pan',100]]) {
    $(id).oninput = () => change({[key]:Number($(id).value)/scale},id);
    $(id).onchange = $(id).onpointercancel = () => { drag = null; };
    $(id).ondblclick = () => change({[key]:0});
  }
  for (const key of timing) {
    $(key).onchange = () => modifyTime(key, $(key).valueAsNumber);
    $(key).onkeydown = event => { if (event.key === 'Enter') $(key).blur(); };
  }
  $('layerName').onkeydown = e => { if (e.key === 'Enter') $('layerName').blur(); };
  $('layerName').onchange = e => {
    const c = selected();
    if (!c || locked) return;
    const name = e.target.value.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u202a-\u202e\u2066-\u2069]/gu,' ').trim();
    if (!name || /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.test(name)) {
      e.target.value = c.name;
      report(new Error('Enter a visible layer name.'));
      return;
    }
    e.target.value = name;
    if (c.name === name) return;
    if (project !== saved) return change({name});
    // Renaming a rendered clip needs no new audio buffers.
    undo = {project,active,metadata:true};
    project = saved = {...project,demo:false,items:items().map(x=>x===c?{...x,name}:x)};
    drag = null;
    sync(locked);
  };
  $('align').onclick = () => modifyTime('offset',Math.round(currentTime()*1000)/1000);
  $('resetLayer').onclick = () => change({...defaultClip,fx:undefined,fxName:undefined});
  $('duplicateLayer').onclick = () => {
    const clip = selected();
    if (!clip || count() >= maximum) return;
    const stem = clip.name.replace(/^Copy \d+ · /,'');
    let n = 1, name;
    do { name = 'Copy '+(n++)+' · '+stem; } while (items().some(c => c.name === name));
    const copy = {...clip,id:++nextID,name};
    edit([...items(),copy],copy.id);
  };
  $('deleteLayer').onclick = () => {
    if (count() <= 1) return;
    const next = items().filter(x => x !== selected());
    edit(next,next[0].id);
  };
  $('undoLayer').onclick = () => {
    if (!undo || locked) return;
    const metadata = undo.metadata && project === saved;
    project = {...undo.project};
    active = undo.active;
    undo = drag = null;
    if (metadata) { saved = project; sync(locked); }
    else schedule(true);
  };
  return {
    plan, commit, rollback, sync,
    get project() { return project; },
    get pending() { return project !== saved; },
    get count() { return count(); },
    get frames() {
      return [...new Set(items().map(x => x.track))].reduce((sum,t) => sum+t.left.length,0);
    }
  };
}
