import { effectLabel } from './bandlab.js';
import { element } from './visuals.js';

const $ = element;
const effects = [
  ['threeBandEq',2,[0,0,0,1000,220,7000,1.2,0]],
  ['compressor',5,[-20,3,.01,.14,6,0]],
  ['expGate',6,[-48,.005,.2,55,.02]],
  ['deEsser',7,[7000,-24,6,1.4]],
  ['simpleStudioReverb',8,[1.55,18,7500,1,110,1],.18],
  ['delay',9,[275,0,.26,0,100,6000,1,0],.2],
  ['chorus',12,[.8,5,16,.08,110],.3],
  ['pitchShifter',13,[0]],
  ['tapeSimulator',11,[6,-2,14500,.04]],
  ['stereoSpreader',10,[1,1.18,300]],
  ['tremolo',14,[4,.3,0,0]],
  ['phaser',16,[.6,.78,.4],.5],
  ['lofi',15,[10,3],.55],
  ['gain',1,[0]],
  ['bossGE7',3,[0,0,0,0,0,0,0,0,Math.SQRT2]],
  ['filter',4,[1,1000,0,.707,0]]
];

const db = [ -18,18,.5,'dB' ], threshold = [-80,0,1,'dB'], hz = [20,20000,1,'Hz'];
const rate = [.1,12,.1,'Hz'], depth = [0,1,.01,'%'], time = [.001,1,.001,'ms'];
// Indexes refer to the validated, versioned FX row shared with the app.
// Editing a parameter never rounds other values from an imported preset.
const controls = {
  1:[[1,'Gain',...db]],
  2:[[1,'Low',...db],[2,'Mid',...db],[3,'High',...db],[4,'Mid frequency',...hz],
     [5,'Low frequency',...hz],[6,'High frequency',...hz],[7,'Mid Q',.1,12,.1,''],[8,'Level',...db]],
  3:[...[100,200,400,800,1600,3200,6400].map((n,i) => [i+1,n+' Hz',...db]),[8,'Level',...db],[9,'Q',.1,12,.1,'']],
  4:[[2,'Frequency',...hz],[3,'Gain',...db],[4,'Q',.1,30,.01,''],[5,'Level',...db]],
  5:[[1,'Threshold',...threshold],[2,'Ratio',1,20,.1,':1'],[3,'Attack',...time],
     [4,'Release',...time],[5,'Knee',0,36,.5,'dB'],[6,'Makeup gain',...db]],
  6:[[1,'Threshold',...threshold],[2,'Attack',...time],[3,'Release',...time],[4,'Range',0,100,1,'dB'],[5,'Hold',...time]],
  7:[[1,'Frequency',...hz],[2,'Threshold',...threshold],[3,'Ratio',1,30,.1,':1'],[4,'Q',.1,12,.1,'']],
  8:[[1,'Decay',.1,8,.05,'s'],[2,'Pre-delay',0,150,1,'ms'],[3,'Damping',...hz],
     [4,'Width',0,2,.01,'%'],[5,'Low cut',...hz],[6,'Room size',.5,2,.01,'%']],
  9:[[1,'Delay',1,1500,1,'ms'],[2,'Right delay',0,1500,1,'ms'],[3,'Feedback',-.9,.9,.01,'%'],
     [4,'Crossfeed',...depth],[5,'High-pass',...hz],[6,'Low-pass',...hz],[7,'Width',0,2,.01,'%'],[8,'Level',...db]],
  10:[[1,'Low width',0,2,.01,'%'],[2,'High width',0,2,.01,'%'],[3,'Crossover',...hz]],
  11:[[1,'Drive',0,36,.5,'dB'],[2,'Level',...db],[3,'Tone',...hz],[4,'Bias',-.5,.5,.01,'%']],
  12:[[1,'Speed',...rate],[2,'Depth',0,16,.1,'ms'],[3,'Delay',0,40,.1,'ms'],
      [4,'Feedback',-.9,.9,.01,'%'],[5,'Phase',-180,180,1,'°']],
  13:[[1,'Pitch',-12,12,.1,'st']],
  14:[[1,'Rate',...rate],[2,'Depth',...depth],[3,'Phase',0,360,1,'°']],
  15:[[1,'Bit depth',1,24,1,'bit'],[2,'Downsample',1,40,1,'×']],
  16:[[1,'Rate',...rate],[2,'Depth',...depth],[3,'Feedback',-.9,.9,.01,'%']]
};

function createButton(label, action, className = 'plain') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  b.onclick = action;
  return b;
}

function slider(values, config, change, endDrag) {
  const [index,label,min,max,step,unit,linked] = config;
  let value = values[index];
  // Imported zero sentinels select the same defaults as the DSP.
  if (!value && values[0] === 7 && index === 3) value = 6;
  if (!value && values[0] === 8 && index === 6) value = 1;
  const field = document.createElement('label'), input = document.createElement('input');
  const output = document.createElement('output');
  field.className = 'fader';
  input.type = 'range';
  input.min = String(Math.min(min,value));
  input.max = String(Math.max(max,value));
  input.step = step;
  input.value = value;
  input.setAttribute('aria-label',label);
  field.append(label,output,input);
  const position = n => 100*(n-Number(input.min))/(Number(input.max)-Number(input.min))+'%';
  const multiplier = unit === '%' ? 100 : unit === 'ms' && config[4] === .001 ? 1000 : 1;
  function update(n) {
    output.textContent = Number((n*multiplier).toFixed(2)) + (['%',':1','×',''].includes(unit) ? '' : ' ') + unit;
    input.style.setProperty('--pos',position(n));
    input.style.setProperty('--center',position(Math.max(0, Number(input.min))));
    input.setAttribute('aria-valuetext',output.textContent);
  }
  update(value);
  input.onchange = input.onpointercancel = endDrag;
  input.oninput = () => {
    const n = Number(input.value);
    update(n);
    change(index, n, linked);
  };
  return field;
}

function selector(label, items, value, update) {
  const box = document.createElement('label'), select = document.createElement('select');
  box.className = 'effectPicker';
  items.forEach((text,i) => {
    const option = document.createElement('option');
    option.textContent = text;
    option.value = i;
    select.append(option);
  });
  select.value = value;
  select.onchange = () => update(Number(select.value));
  box.append(label,select);
  return box;
}

export function bindRack({applyMaster, bypassMaster, presets, mixer, openFX, report}) {
  let current, focus = -1, track = false, locked = true, masterFx, masterOff, group, menuKey, targetKey;
  const target = $('fxTarget');
  const apply = (next, key) => track ? mixer.insert(next, undefined, key, true) : applyMaster(next);
  const layerTarget = () => {
    if (!track || !mixer.selected) return;
    const selected = mixer.selected;
    return {
      name:selected.name, fx:selected.fx,
      apply(item) {
        if (!item.controls.fx) return report(new Error('Choose a preset with insert effects.'));
        if (selected.id === mixer.selected?.id) mixer.insert(item.controls.fx, item.name);
      }
    };
  };
  const add = $('addEffect'), list = $('fxList'), empty = [];
  for (const [i,[slug]] of effects.entries()) {
    const option = document.createElement('option');
    option.value = String(i);
    option.textContent = effectLabel(slug);
    add.append(option);
  }
  function edit(i, stage, keep = false, key) {
    const next = current.slice();
    if (stage) next[i] = stage;
    else next.splice(i,1);
    if (keep) current = next;
    apply(next.length ? next : undefined,key);
  }
  function move(i,by) {
    const next = current.slice();
    [next[i],next[i+by]] = [next[i+by],next[i]];
    focus = i+by;
    apply(next);
  }
  function row(stage,i) {
    const field = document.createElement('div'), info = document.createElement('details');
    const summary = document.createElement('summary'), inputs = document.createElement('div');
    const name = effectLabel(stage.slug), {values} = stage;
    field.className = 'effect';
    summary.textContent = (i+1) + '  ' + name;
    info.append(summary,inputs);
    info.open = i === focus;
    inputs.className = 'fxControls';
    const power = createButton(stage.bypass ? 'Off' : 'On', () => {
      power.setAttribute('aria-pressed',String(current[i].bypass));
      power.textContent = current[i].bypass ? 'On' : 'Off';
      edit(i,{...current[i],bypass:!current[i].bypass},true);
    },'power');
    power.setAttribute('aria-pressed',String(!stage.bypass));
    power.setAttribute('aria-label',name+' enabled');
    const specs = [...controls[values[0]]];
    if (values[10]+values[11] === 1) specs.push([10,'Mix',...depth,true]);
    else specs.push([10,'Wet',0,2,.01,'%'],[11,'Dry',0,2,.01,'%']);
    function parameter(index,n,linked,drag = false) {
      const changed = current[i].values.slice();
      changed[index] = n;
      if (linked) changed[11] = 1-n;
      edit(i, {...current[i],values:changed},true,drag ? 'fx-'+i+'-'+index : undefined);
    }
    if (values[0] === 4) inputs.append(selector('Filter type',
      ['Bell','Low shelf','High shelf','High-pass','Low-pass','Band-pass','Notch'],
      values[1]-1,n => parameter(1,n+1)));
    if (values[0] === 14)
      inputs.append(selector('Mode',['Tremolo','Auto pan'],values[4],n => parameter(4,n)));
    for (const config of specs)
      inputs.append(slider(values,config,(index,n,linked) => parameter(index,n,linked,true),mixer.endDrag));
    const actions = document.createElement('div');
    actions.className = 'effectActions';
    if (i) actions.append(createButton('Move up',() => move(i,-1)));
    if (i < current.length-1) actions.append(createButton('Move down',() => move(i,1)));
    if (current.length < 20) actions.append(createButton('Duplicate',() => {
      const next = current.slice();
      next.splice(i+1,0,{...current[i],values:current[i].values.slice()});
      focus = i+1;
      apply(next);
    }));
    actions.append(createButton('Remove',() => edit(i,null)));
    info.append(actions);
    field.append(info,power);
    return field;
  }
  add.onchange = () => {
    if (!add.value || current.length >= 20) return;
    if (add.value.startsWith('append-')) {
      const chain = presets.effects[Number(add.value.slice(7))]?.controls.fx;
      add.value = '';
      if (!chain || current.length + chain.length > 20)
        return report(new Error('A chain can have up to 20 effects.'));
      focus = current.length;
      apply([...current,...chain]);
      return;
    }
    const [slug,op,args,mix=1] = effects[Number(add.value)];
    add.value = '';
    focus = current.length;
    apply([...current,{slug,bypass:false,values:[op,...args,...Array(9-args.length).fill(0),mix,1-mix]}]);
  };
  $('clearFx').onclick = () => apply(undefined);
  $('importBand').onclick = () => {
    const target = layerTarget();
    presets.openBandLab(target?.apply,target);
  };
  $('profileLibrary').onclick = () => presets.openBandLab();
  $('fxPresets').onclick = () => presets.open(layerTarget());
  function route(toTrack) {
    track = toTrack && !!mixer.selected;
    focus = -1;
    sync(masterFx,locked,masterOff);
  }
  $('routeMaster').onclick = () => route(false);
  $('routeTrack').onclick = () => route(true);
  $('editInserts').onclick = () => { route(true); openFX(); };
  $('showFx').addEventListener('click', () => sync(masterFx,locked,masterOff));
  target.onchange = () => { mixer.select(Number(target.value)); route(true); };
  $('bypassRack').onclick = () => {
    if (track) mixer.bypass(!mixer.selected.fxBypass);
    else bypassMaster(!masterOff);
  };

  function sync(fx,busy,bypassed) {
    masterFx = fx;
    masterOff = bypassed;
    locked = busy;
    const all = mixer.project?.items || [], clip = mixer.selected;
    if (!clip) track = false;
    const next = (track ? clip.fx : fx) || empty;
    const off = !!(track ? clip.fxBypass : bypassed);
    const key = JSON.stringify(all.map(c => [c.id,c.name]));
    if (targetKey !== key) {
      targetKey = key;
      target.replaceChildren(...all.map((c,i) => {
        const item = document.createElement('option');
        item.textContent = (i+1) + ' · ' + c.name;
        item.value = c.id;
        return item;
      }));
    }
    if (clip) target.value = String(clip.id);
    $('fxTargetBox').hidden = !track;
    $('fxPresets').textContent = track ? 'Track presets' : 'My presets';
    $('fx').classList.toggle('onTrack',track);
    $('routeMaster').setAttribute('aria-pressed', String(!track));
    $('routeTrack').setAttribute('aria-pressed', String(track));
    $('bypassRack').hidden = !next.length;
    $('bypassRack').setAttribute('aria-pressed', String(off));
    $('bypassRack').textContent = off ? 'Bypassed' : 'Bypass all';
    $('fxTitle').textContent = (track ? 'Track inserts' : 'Master FX') + (next.length ? ' · '+next.length : '');
    $('fxIntro').textContent = track ? 'Add effects to this track before volume and pan.' :
      'Add effects to the full mix. Switch to Track for a single layer.';
    $('fxIntro').hidden = !!next.length;
    $('clearFx').hidden = !next.length;
    $('showFx').classList.toggle('hasFx', !!fx?.length || all.some(x => x.fx?.length));
    $('fxList').classList.toggle('bypassed',off);
    if (next !== current) {
      current = next;
      list.replaceChildren(...current.map(row));
      if (focus >= 0) list.children[focus]?.querySelector('summary').focus({preventScroll:true});
      focus = -1;
    }
    const library = presets.effects;
    const available = JSON.stringify([current.length,library.map(x => [x.name,x.controls.fx.length])]);
    if (available !== menuKey) {
      menuKey = available;
      group?.remove();
      if (library.length) {
        group = document.createElement('optgroup');
        group.label = 'Append saved FX';
        library.forEach((preset,i) => {
          const option = document.createElement('option');
          option.value = 'append-'+i;
          option.disabled = current.length + preset.controls.fx.length > 20;
          option.textContent = preset.name + ' · ' + preset.controls.fx.length;
          group.append(option);
        });
        add.append(group);
      }
    }
    for (const el of $('fx').querySelectorAll('button,input,select')) el.disabled = busy;
    $('routeTrack').disabled = busy || !clip;
    $('profileLibrary').disabled = busy;
    add.disabled = busy || current.length === 20;
  }
  return sync;
}
