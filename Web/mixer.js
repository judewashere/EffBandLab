import { element, stamp, number } from './visuals.js';
import { nearestGrid } from './engine/tempo.js';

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
  return {row,select,label,info,wave,path,mute,solo};
}

function setSlider(id, value, text) {
  const input = $(id), min = Number(input.min), range = Number(input.max) - min;
  input.value = String(value);
  input.style.setProperty('--center', (-min / range * 100) + '%');
  input.style.setProperty('--pos', ((value - min) / range * 100) + '%');
  input.setAttribute('aria-valuetext', text);
  input.previousElementSibling.textContent = text;
}

// History shares immutable PCM. Cap both the number of control snapshots
// and extra sample storage, always retaining the immediately previous edit.
export function bindMixer({schedule, report, currentTime, presets, frameLimit, getTempo, metadata:notifyMetadata,
  removeLast, restoreLast}) {
  let nextID = 0, active, project, saved, drag, locked = true, fxKey, listening = false;
  const past = [], future = [];
  const rows = new Map();
  const items = () => project?.items || [];
  const selected = () => items().find(c => c.id === active) || items()[0];
  const count = () => items().length;
  const layer = track => ({...defaultClip, id:++nextID, track, name:track.title});
  const menu = $('layerFx');
  const show = id => { active = id; drag = null; sync(locked); notifyMetadata?.(); };
  const size = list => [...new Set(list.map(x => x.track))].reduce((sum,t) => sum+t.left.length,0);
  function remember(next, metadata = false) {
    future.length = 0;
    past.push({project,active,metadata});
    if (past.length > 32) past.shift();
    const seen = new Set(next.map(x => x.track));
    let spare = Math.min(8388608,frameLimit/2);
    for (let i = past.length-1; i >= 0; --i) {
      for (const item of past[i].project.items) if (!seen.has(item.track)) {
        spare -= item.track.left.length;
        seen.add(item.track);
      }
      if (spare < 0) {
        past.splice(0,Math.min(i+1,past.length-1));
        break;
      }
    }
  }

  function plan(tracks, append, name, demo = false) {
    const old = append ? items() : [];
    if (old.length + tracks.length > maximum) throw new Error('A mix can hold up to eight layers.');
    const all = [...old, ...tracks.map(layer)];
    const rate = append && project ? project.rate : tracks[0].sampleRate;
    return {items:all, rate, name:append && project ? project.name : name || tracks[0].title, demo,
      protect:!demo && (all.length > 1 || !!(append && project?.protect))};
  }
  // Build complete candidates before changing history or playback. A failed
  // render must leave every take available in the recorder or editor.
  function planTakes(takes, selectedIndex = 0) {
    if (locked || !takes.length || !takes[selectedIndex]) throw new Error('Choose a take first.');
    const next = plan(takes, true);
    next.protect = true;
    const solo = items().some(item => item.solo);
    for (const [index,take] of takes.entries()) {
      Object.assign(next.items[count() + index], {
        offset:take.offset || 0, muted:index !== selectedIndex, solo:solo && index === selectedIndex
      });
    }
    if (size(next.items) > frameLimit * 2) throw new Error('These takes exceed the audio limit. Keep fewer takes.');
    return {next,index:count() + selectedIndex};
  }
  function planArrangement({track,offset = 0,replace,target,sourceIds = [],name}) {
    if (locked) throw new Error('Wait for the studio to finish processing.');
    const current = items().findIndex(item => item.id === target?.id);
    if (replace && current === -1) throw new Error('Select the layer to replace.');
    if (target && items()[current]?.track !== target.track)
      throw new Error('The layer changed. Open Timeline again.');
    const title = name || track.title || 'Arrangement';
    const audio = {...track,title,offset,channels:track.channels ?? (track.right ? 2 : 1)};
    const next = replace ? {...project,items:[...items()],demo:false,protect:true} : planTakes([audio]).next;
    const index = replace ? current : count();
    const origins = new Set(sourceIds);
    // Keep the result audible even in a project with other soloed tracks.
    const solo = next.items.some((x,i) => i !== index && !origins.has(x.id) && x.solo);
    const chosen = next.items[index];
    next.items = next.items.map((x,i) => i === index ?
      {...chosen,track:audio,name:title,offset,trimStart:0,trimEnd:0,muted:false,
        solo:solo || !!(replace && chosen.solo)} :
      origins.has(x.id) ? {...x,muted:true,solo:false} : x);
    if (size(next.items) > frameLimit * 2) throw new Error('This edit exceeds the audio limit. Try a shorter clip.');
    return {next,index};
  }
  function fromBackup({items,name,rate}) {
    return {name,rate,protect:true,items:items.map(item=>({...item,id:++nextID,
      fx:item.fx?.length ? item.fx : undefined,fxName:item.fx?.length ? 'Custom chain' : undefined}))};
  }
  function commit(next, append = false, selectedIndex = append ? count() : 0) {
    if (next !== project) {
      if (append) remember(next.items);
      else past.length = future.length = 0;
      active = next ? next.items[selectedIndex].id : undefined;
      drag = null;
      $('timing').open = false;
    }
    saved = project = next;
  }
  // An empty studio has no project. Keep the actual layer objects for
  // undo, including the items array used to identify a timeline draft.
  function detach(state) {
    remember([]);
    past.at(-1).state = state;
    saved = project = active = drag = null;
    $('timing').open = false;
  }
  function reattach() {
    const last = past.pop();
    saved = project = last.project;
    active = last.active;
    future.push({empty:true});
  }
  function rollback() {
    project = saved;
    past.length = future.length = 0;
    drag = null;
    if (project) active = selected().id;
  }
  function edit(next, id = active, key) {
    if (locked) return;
    if (!key || key !== drag) remember(next);
    drag = key;
    active = id;
    project = {...project, items:next, demo:false, protect:true};
    schedule(!key);
  }
  function change(values,key) {
    const c = selected();
    if (locked || !c || Object.keys(values).every(k => c[k] === values[k])) return;
    edit(items().map(item => item === c ? {...c,...values} : item), c.id, key);
  }
  function insert(fx, fxName, key, keep = false) {
    change({fx,fxName:fx ? fxName || 'Custom chain' : undefined,
      fxBypass:!!(fx && keep && selected()?.fxBypass)}, key);
  }
  function rename(name) {
    if (!project || project.name===name || locked) return;
    // A mixer undo should not roll back a file name.
    if (saved === project) saved = project = {...project,name};
    else {
      saved = {...saved,name};
      project = {...project,name};
    }
    for (const entry of [...past,...future]) if (entry.project) entry.project = {...entry.project,name};
    notifyMetadata?.();
  }
  function useSample(track, replace, offset = 0, inherit = false) {
    const c = selected();
    if (!c || locked) throw new Error('Choose a layer to edit.');
    if (!replace && count() >= maximum) throw new Error('Remove a layer or replace the current layer.');
    const item = replace ? {...c,track,trimStart:0,trimEnd:0} : {...layer(track),offset};
    if (!replace && inherit) {
      for (const key of ['gainDb','pan','fx','fxName','fxBypass']) item[key] = c[key];
    }
    const next = replace ? items().map(x => x === c ? item : x) : [...items(),item];
    if (size(next) > frameLimit*2 ||
        Math.round(item.offset * project.rate) + Math.max(1,Math.round(samples(track) * project.rate)) > frameLimit)
      throw new Error('This sample would exceed the mix length. Select a shorter region.');
    edit(next,item.id);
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
            insert(item.controls.fx, item.name);
          else if (!item.controls.fx) report(new Error('Saved in My presets. Mastering presets apply to the whole mix.'));
        });
      } else if (!id) insert();
      else if (id !== 'current') {
        const item = fx[Number(id)];
        if (item) insert(item.controls.fx,item.name);
      }
    };
  }
  function sync(busy, live = listening) {
    listening = live;
    locked = busy;
    const all = items(), c = selected(), n = all.length;
    $('layerCount').hidden = !n;
    $('layerCount').textContent = String(n);
    $('layersTitle').textContent = n ? n+' / '+maximum : 'Layers';
    $('layersTitle').setAttribute('aria-label', n+' of '+maximum+' layers');
    $('addLayer').disabled = locked || n >= maximum || (!live && project !== saved);
    $('undoLayer').disabled = locked || !past.length;
    $('undoLayer').hidden = !past.length;
    $('undoRemoval').hidden = !!n || !past.length;
    $('undoRemoval').disabled = locked || !!n || !past.length;
    $('redoLayer').disabled = locked || !future.length;
    $('redoLayer').hidden = !future.length;
    $('layersEmpty').hidden = !!n;
    $('layerEditor').hidden = !n;
    const soloed = all.some(x => x.solo);
    $('silentMix').hidden = !n || all.some(x => !x.muted && (!soloed || x.solo));
    for (const [id,row] of rows) if (!all.some(x => x.id === id)) {
      row.row.remove();
      rows.delete(id);
    }
    if (!n) {
      $('deleteLayer').disabled = true;
      $('layerName').value = '';
      $('layerEditor').removeAttribute('aria-label');
      menu.replaceChildren();
      menu.onchange = fxKey = null;
      return;
    }
    const end = Math.max(...all.map(x => x.offset + duration(x)));
    const list = $('layerList');
    for (const [i,x] of all.entries()) {
      if (!rows.has(x.id)) rows.set(x.id,clipRow(x,show,toggle));
      const {row,select,label,info,mute,solo,wave,path} = rows.get(x.id);
      const peaks = drawClip(x.track);
      if (path.getAttribute('d') !== peaks) path.setAttribute('d',peaks);
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null);
      row.style.setProperty('--clip',colors[i]);
      row.classList.toggle('selected', x === c);
      row.classList.toggle('quiet', x.muted || (soloed && !x.solo));
      select.disabled = mute.disabled = solo.disabled = busy;
      select.setAttribute('aria-pressed',String(x === c));
      label.textContent = x.name;
      info.textContent = stamp(duration(x),true) + ' · ' + number(x.gainDb,true) + ' dB' +
        (x.fx ? x.fxBypass ? ' · FX off' : ' · '+x.fx.length+' FX' : '');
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
    $('resetLayer').disabled = busy || (!c.fx && Object.keys(defaultClip).every(k => c[k] === defaultClip[k]));
    setSlider('layerVolume', c.gainDb, number(c.gainDb,true) + ' dB');
    setSlider('layerPan', c.pan * 100, c.pan ? (c.pan<0?'L ':'R ')+Math.round(100*Math.abs(c.pan)) : 'Center');
    for (const key of timing) if ($(key) !== document.activeElement || $(key).dataset.clip !== String(c.id)) {
      $(key).value = c[key];
      $(key).dataset.clip = c.id;
    }
    $('clipLength').textContent = stamp(duration(c),true)+' long';
    $('editInserts').textContent = 'Edit inserts' + (c.fx?.length ? ' · '+c.fx.length : '');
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
    remember(items(),true);
    project = saved = {...project,demo:false,protect:true,items:items().map(x=>x===c?{...x,name}:x)};
    drag = null;
    sync(locked);
    notifyMetadata?.();
  };
  $('align').onclick = () => modifyTime('offset',Math.round(currentTime()*project.rate)/project.rate);
  $('alignGrid').onclick = () => modifyTime('offset',nearestGrid(selected().offset,getTempo()));
  $('resetLayer').onclick = () => change({...defaultClip,fx:undefined,fxName:undefined,fxBypass:false});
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
    if (locked || !count()) return;
    if (count() === 1) return removeLast();
    const next = items().filter(x => x !== selected());
    edit(next,next[0].id);
  };
  function travel(from,to) {
    if (!from.length || locked) return;
    if (!project) return restoreLast(from.at(-1));
    if (from.at(-1).empty) return removeLast();
    const next = from.pop();
    const metadata = next.metadata && project === saved;
    to.push({project,active,metadata});
    project = {...next.project};
    active = next.active;
    drag = null;
    if (metadata) { saved = project; sync(locked); notifyMetadata?.(); }
    else schedule(true);
  }
  $('undoLayer').onclick = $('undoRemoval').onclick = () => travel(past,future);
  $('redoLayer').onclick = () => travel(future,past);
  return {
    plan, planTakes, planArrangement, fromBackup, commit, detach, reattach, rollback, sync, select:show, insert, useSample, rename,
    bypass(value) { change({fxBypass:value}); },
    endDrag() { drag = null; },
    get selected() { return selected(); },
    get project() { return project; },
    get pending() { return project !== saved; },
    get count() { return count(); },
    get frames() { return size(items()); }
  };
}
