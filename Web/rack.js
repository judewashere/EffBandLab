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
  ['gain',1,[0]]
];

const db = [ -18,18,.5,'dB' ], threshold = [-80,0,1,'dB'], hz = [20,20000,1,'Hz'];
const rate = [.1,12,.1,'Hz'], depth = [0,1,.01,'%'], time = [.001,1,.001,'ms'];
// Indexes refer to the validated, versioned FX row shared with the app.
// Editing a parameter never rounds other values from an imported preset.
const controls = {
  1:[[1,'Gain',...db]],
  2:[[1,'Low',...db],[2,'Mid',...db],[3,'High',...db],[4,'Mid frequency',...hz]],
  3:[100,200,400,800,1600,3200,6400].map((n,i) => [i+1,n+' Hz',...db]),
  4:[[2,'Frequency',...hz],[3,'Gain',...db],[4,'Q',.1,10,.1,'']],
  5:[[1,'Threshold',...threshold],[2,'Ratio',1,20,.1,':1'],[3,'Attack',...time],
     [4,'Release',...time],[6,'Makeup gain',...db]],
  6:[[1,'Threshold',...threshold],[2,'Attack',...time],[3,'Release',...time]],
  7:[[1,'Frequency',...hz],[2,'Threshold',...threshold]],
  8:[[1,'Decay',.1,8,.05,'s'],[2,'Pre-delay',0,150,1,'ms'],[3,'Damping',...hz]],
  9:[[1,'Delay',1,1500,1,'ms'],[3,'Feedback',-.9,.9,.01,'%'],[6,'Low-pass',...hz]],
  10:[[1,'Low width',0,2,.01,'%'],[2,'High width',0,2,.01,'%'],[3,'Crossover',...hz]],
  11:[[1,'Drive',0,36,.5,'dB'],[2,'Level',...db],[3,'Tone',...hz]],
  12:[[1,'Speed',...rate],[2,'Depth',0,16,.1,'ms'],[3,'Delay',0,40,.1,'ms']],
  13:[[1,'Pitch',-12,12,.1,'st']],
  14:[[1,'Rate',...rate],[2,'Depth',...depth]],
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

function slider(values, config, change) {
  const [index,label,min,max,step,unit,linked] = config, value = values[index];
  const field = document.createElement('label'), input = document.createElement('input');
  const output = document.createElement('output');
  field.className = 'fader';
  input.type = 'range';
  input.min = String(Math.min(min, Math.floor(value/step)*step));
  input.max = String(Math.max(max, Math.ceil(value/step)*step));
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
  input.oninput = () => {
    const n = Number(input.value);
    update(n);
    change(index, n, linked);
  };
  return field;
}

export function bindRack({apply, presets}) {
  let current, focus = -1;
  const add = $('addEffect'), list = $('fxList'), empty = [];
  for (const [i,[slug]] of effects.entries()) {
    const option = document.createElement('option');
    option.value = String(i);
    option.textContent = effectLabel(slug);
    add.append(option);
  }
  function edit(i, stage, keep = false) {
    const next = current.slice();
    if (stage) next[i] = stage;
    else next.splice(i,1);
    if (keep) current = next;
    apply(next.length ? next : undefined);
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
    for (const config of specs) inputs.append(slider(values,config,(index,n,linked) => {
      const changed = current[i].values.slice();
      changed[index] = n;
      if (linked) changed[11] = 1-n;
      edit(i, {...current[i],values:changed},true);
    }));
    const actions = document.createElement('div');
    actions.className = 'effectActions';
    if (i) actions.append(createButton('Move up',() => move(i,-1)));
    if (i < current.length-1) actions.append(createButton('Move down',() => move(i,1)));
    actions.append(createButton('Remove',() => edit(i,null)));
    info.append(actions);
    field.append(info,power);
    return field;
  }
  add.onchange = () => {
    if (!add.value || current.length >= 20) return;
    const [slug,op,args,mix=1] = effects[Number(add.value)];
    add.value = '';
    focus = current.length;
    apply([...current,{slug,bypass:false,values:[op,...args,...Array(9-args.length).fill(0),mix,1-mix]}]);
  };
  $('clearFx').onclick = () => apply(undefined);
  $('importBand').onclick = () => presets.openBandLab();
  $('profileLibrary').onclick = () => presets.openBandLab();
  $('fxPresets').onclick = () => presets.open();
  return (fx,busy) => {
    const next = fx || empty;
    if (next !== current) {
      current = next;
      list.replaceChildren(...current.map(row));
      $('fxTitle').textContent = 'Master FX' + (current.length ? ' · '+current.length : '');
      $('fxIntro').hidden = !!current.length;
      $('clearFx').hidden = !current.length;
      $('showFx').classList.toggle('hasFx', !!current.length);
      if (focus >= 0) list.children[focus]?.querySelector('summary').focus({preventScroll:true});
      focus = -1;
    }
    for (const el of $('fx').querySelectorAll('button,input,select')) el.disabled = busy;
    $('profileLibrary').disabled = busy;
    add.disabled = busy || current.length === 20;
  };
}
