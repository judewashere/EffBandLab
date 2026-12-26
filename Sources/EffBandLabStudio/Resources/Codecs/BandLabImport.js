'use strict';
// bandlab.js
const mod0 = (() => {
// This converter is shared by the browser and JavaScriptCore. It takes data
// only. Fetching the public link is a separate, explicit action in each UI.
const maximumBytes = 256 * 1024;
const link = /^https:\/\/(?:www\.)?bandlab\.com\/(?:api\/v1\.3\/)?effect-presets\/([a-f0-9]{32}(?:-[a-f0-9]{32}){2}(?:-user)?)\/?(?:[?#][^\s]*)?$/i;
function bandLabToken(input) {
  if (typeof input !== 'string' || input.length > 4096) return null;
  const match = link.exec(input.trim());
  return match ? match[1].toLowerCase() : null;
}

const labels = Object.freeze({
  expGate:'Noise gate', compressor:'Compressor', backCompr:'Parallel compressor',
  la2aCompr:'Optical compressor', compr1176:'FET compressor', rossCompr:'Level compressor',
  deEsser:'De-esser', threeBandEq:'EQ3-M', bossGE7:'Graphic EQ', filter:'Filter', visualEq:'Visual EQ',
  gain:'Gain', gain2:'Gain', cleanLimiter:'Clean limiter', masteringLimiter:'Mastering limiter',
  simpleStudioReverb:'Studio reverb', reverbHybrid:'Hybrid reverb', springReverb2:'Spring reverb',
  univerb:'Universal reverb', oneKnobRoom:'Room', ddelay:'Digital delay', ddelayPlus:'D-Delay+',
  ddelayPlus2:'D-Delay+ 2', delay:'Delay', beatSyncDelay:'Beat delay', beatSyncDelay2:'Beat delay',
  pingpongDelay:'Ping-pong delay', stereoSpreader:'Stereo spread', pitchShifter:'Pitch shifter',
  overdrive:'Overdrive', tapeSimulator:'Tape saturation', tubeScreamer:'Tube drive',
  tubeScreamer2:'Tube drive 2', bossBD2:'Blues drive', dimensionD:'Dimension',
  chorus:'Chorus', bossCE5:'Stereo chorus', bossVB2:'Vibrato', autoPan:'Auto pan',
  tremolo:'Tremolo', lofi:'Lo-fi', phaser:'Phaser', ehSmallStone:'Small phaser'
});
function effectLabel(slug) {
  if (Object.hasOwn(labels, slug)) return labels[slug];
  return String(slug).replace(/([a-z])([A-Z])/g, '$1 $2').slice(0, 48);
}

// v2 stages use a fixed, bounded row [op, 9 parameters, processed, direct].
// Ranges mirror ebl_fx_valid. Each transfer is validated before storage too.
const hz = [0,96000], center = [5,96000], trim = [-60,36], eq = [-36,36];
const q = [0,30], th = [-120,24], time = [0,10], ratio = [1,100], unit = [0,1];
const width = [0,2], rate = [0,20], mod = [-.95,.95];
const ranges = [
  [], [[-96,36]], [eq,eq,eq,hz,hz,hz,q,trim], [eq,eq,eq,eq,eq,eq,eq,trim,q],
  [[1,7],center,eq,q,trim], [th,ratio,time,time,[0,48],trim], [th,time,time,[0,120],[0,2]],
  [center,th,[0,100],q], [[.05,30],[0,500],hz,width,hz,width],
  [[.1,4000],[0,4000],[-.98,.98],unit,hz,hz,width,trim], [[0,4],[0,4],hz],
  [[-24,48],trim,hz,[-.5,.5]], [rate,[0,40],[0,100],mod,[-360,360]], [[-12,12]],
  [rate,unit,[0,360],unit], [[1,24],[1,256]], [rate,unit,mod]
];

function validFxRow(row) {
  if (!Array.isArray(row) || row.length !== 12) return false;
  const op = row[0];
  if (!Number.isInteger(op) || op < 1 || op >= ranges.length) return false;
  for (let i = 1; i < 12; i++) {
    const value = row[i], range = i > 9 ? width : ranges[op][i - 1];
    if (!Number.isFinite(value) || (range ? value < range[0] || value > range[1] : value !== 0)) return false;
  }
  if ((op === 4 || op === 15) && !Number.isInteger(row[1])) return false;
  if (op === 14 && !Number.isInteger(row[4])) return false;
  if (op === 7 && row[3] > 0 && row[3] < 1) return false;
  if (op === 8 && row[6] > 0 && row[6] < .5) return false;
  if (op === 9 && row[2] > 0 && row[2] < .1) return false;
  return true;
}

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const permitted = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
const masterNames = ['Universal', 'Fire', 'Clarity', 'Tape', 'Natural', 'Spatial', 'Cinematic', 'Punch'];
const masterSlugs = ['cdMaster','bassBoostMastering','enhanceClarity','tapeMaster','naturalMastering',
                     'spatialMastering','cinematicMastering','punchMastering'];
const divisions = {whole:4, half:2, quarter:1, eighth:.5, sixteenth:.25, thirtySecond:.125, sixtyFourth:.0625};

function beats(note) {
  if (permitted(note, 1 / 32, 16)) return note;
  if (typeof note === 'string') {
    const found = /^(whole|half|quarter|eighth|sixteenth|thirtySecond|sixtyFourth)Note(Triplet|Dotted)?$/.exec(note);
    if (found) return divisions[found[1]] * (found[2] === 'Dotted' ? 1.5 : found[2] === 'Triplet' ? 2/3 : 1);
  }
  throw new Error('unrecognized beat division');
}

function parseData(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Paste a BandLab preset link or its FX JSON.');
  let bytes = 0;
  for (const character of text) {
    const c = character.codePointAt(0);
    bytes += c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
    if (bytes > maximumBytes) throw new Error('Choose one BandLab preset up to 256 KiB.');
  }
  let data;
  try { data = JSON.parse(text.trim()); }
  catch { throw new Error('Use a full BandLab FX share link or valid JSON.'); }
  // Reject ambiguous duplicate members, including escaped keys. Limit
  // nesting separately from the byte cap before visiting any field.
  const numeric = /\s*(-?[\d.]+)(?:[Ee][+-]?\d+)?/y;
  let count = 0, quoted = false;
  for (let i = 0; i < text.length; ++i) {
    if (quoted && text[i] === '\\') ++i;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && ':,['.includes(text[i])) {
      if (text[i] === ':') ++count;
      numeric.lastIndex = i + 1;
      const token = numeric.exec(text);
      if (token && Number(token[0]) === 0 && /[1-9]/.test(token[1]))
        throw new Error('A preset value is too small to represent.');
    }
  }
  function visit(x, depth) {
    if (depth > 24) throw new Error('Choose a single FX preset, not a whole project.');
    if (Array.isArray(x)) {
      for (const v of x) visit(v, depth + 1);
    } else if (object(x)) {
      for (const k of Object.keys(x)) { --count; visit(x[k], depth + 1); }
    } else if (typeof x === 'number' && !Number.isFinite(x)) throw new Error('Invalid number in the preset.');
  }
  visit(data, 0);
  if (count) throw new Error('This preset has duplicate fields.');
  if (Array.isArray(data)) data = {effects:data};
  if (!object(data) || 'format' in data || 'controls' in data)
    throw new Error('Use a BandLab effects preset. For EffBandLab presets choose Import JSON.');
  if (object(data.data) && !data.effects && !data.mastering) data = data.data;
  if (object(data.effectPreset) && !data.effects) data = data.effectPreset;
  if ('format' in data || 'controls' in data) throw new Error('Choose a BandLab FX preset.');
  return data;
}

function safeName(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const s = value.normalize('NFC').replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u202a-\u202e\u2066-\u2069]/gu,' ').trim();
  if (!s || /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.test(s)) return fallback;
  return Array.from(s).slice(0,40).join('').trim() || fallback;
}

function mapMastering(info, controls, warn) {
  if (!object(info) || typeof info.preset !== 'string') throw new Error('Missing mastering preset name.');
  const key = info.preset.toLowerCase();
  controls.profile = masterSlugs.findIndex((s,i) => key === s.toLowerCase() || key === masterNames[i].toLowerCase());
  if (controls.profile === -1) throw new Error('Unknown BandLab mastering profile.');
  const levels = {light:0, normal:50, heavy:100};
  let amount = info.intensity ?? 50;
  if (typeof amount === 'string' && Object.hasOwn(levels,amount.toLowerCase())) amount = levels[amount.toLowerCase()];
  if (!permitted(amount,0,100)) throw new Error('Mastering intensity must be between 0 and 100.');
  controls.intensity = amount;
  if (info.inputGain != null) {
    if (!permitted(info.inputGain,-20,20)) throw new Error('Input gain must be between −20 and +20 dB.');
    controls.inputGain = info.inputGain;
    controls.autoGain = false;
  }
  if (info.autoGain != null) {
    if (typeof info.autoGain !== 'boolean') throw new Error('Invalid automatic gain setting.');
    controls.autoGain = info.autoGain;
  }
  if (info.bypass === true) warn('The original mastering profile was off. Applying this preset enables it.');
}

function translate(item, tempo, warn) {
  const {slug,params:p} = item, label = effectLabel(slug);
  if (!object(p)) throw new Error('missing parameters');
  if (item.bypass != null && typeof item.bypass !== 'boolean') throw new Error('invalid bypass');
  const bypass = item.bypass === true;
  const stages = [];
  let used = 0;
  function num(name, fallback) {
    if (!Object.hasOwn(p,name)) {
      if (fallback === undefined) throw new Error('missing ' + name);
      return fallback;
    }
    if (!permitted(p[name],-1e6,1e6)) throw new Error('invalid ' + name);
    used++;
    return p[name];
  }
  function stage(op,args,wet=1,dry=0) {
    const supplied = [op,...args,...Array(9-args.length).fill(0),wet,dry];
    const values = supplied.map((v,i) => {
      if (i === 0) return v;
      const range = i > 9 ? width : ranges[op][i-1];
      return range ? clamp(v,range[0],range[1]) : v;
    });
    if (!validFxRow(values)) throw new Error('invalid settings');
    if (values.some((v,i) => v !== supplied[i])) warn(label + ' uses the nearest supported setting for out-of-range values.');
    stages.push({slug,bypass,values});
  }
  function blend(op,args,amount) {
    const mix = clamp(amount,0,1);
    if (mix !== amount) warn(label + ' mix was limited to 0–100%.');
    stage(op,args,mix,1-mix);
  }
  function synced(value) {
    const ms = beats(value) * 60000 / tempo;
    warn('Beat-synced times use ' + tempo + ' BPM.');
    ++used;
    return ms;
  }
  function type(name) {
    const keys = {peaking:1,peak:1,lowshelf:2,highshelf:3,highpass:4,hpf:4,lowpass:5,lpf:5,
                  bandpass:6,bpf:6,notch:7};
    const key = String(name).toLowerCase().replace(/[-_ ]/g,'');
    if (!Object.hasOwn(keys,key)) throw new Error('unknown filter type');
    return keys[key];
  }
  if (object(item.automation) && Object.keys(item.automation).length)
    warn('Automation is omitted. The import uses static settings.');
  switch (slug) {
    case 'gain': case 'gain2': stage(1,[num('gain')]); break;
    case 'threeBandEq':
      stage(2,[num('lowGain',0),num('midGain',0),num('highGain',0),num('midFreq',1000),
        num('lowFreq',220),num('highFreq',7000),num('midQ',1.2),0]); break;
    case 'bossGE7':
      stage(3,[...[100,200,400,800,1600,3200,6400].map(f => num('gainAt'+f+'Hz',0)),num('level',0),Math.SQRT2]); break;
    case 'filter':
      stage(4,[type(p.filterType),num('frequency'),num('gain',0),num('q',.707),0]); break;
    case 'visualEq': {
      for (let i=0; i<8; i++) {
        const k='filter'+i;
        if (p[k+'Active'] === false || p[k+'Active'] === 'false' || !(k+'Freq' in p)) continue;
        const f = num(k+'Freq'), bw = num(k+'Bandwidth',1);
        stage(4,[type(p[k+'Type'] ?? 'peaking'), f, num(k+'Gain',0), 1/(2*Math.sinh(.34657359*clamp(bw,.05,10))), 0]);
      }
      if (!stages.length) throw new Error('no active bands');
      break;
    }
    case 'compressor':
      stage(5,[num('threshold'),num('ratio',4),num('attack',.01),num('release',.12),num('knee',6),num('makeupGain',0)]); break;
    case 'backCompr':
      blend(5,[num('threshold')-20,num('ratio',4),num('attack',.01),num('release',.16),6,num('makeupGain',0)],.5); break;
    case 'la2aCompr':
      stage(5,[-5-num('threshold')*.45,p.mode === 'limit' ? 12 : 3,.01,.28,8,num('makeupGain',0)*.5]); break;
    case 'compr1176': {
      const r = typeof p.ratio === 'string' && /^(4|8|12|20)$/.test(p.ratio) ? Number(p.ratio) : num('ratio',4);
      stage(5,[-12-num('gain',0)*.65,r,.0008-.00009*clamp(num('attack',4),0,8),
        .05+1.05*(1-clamp(num('release',4)/8,0,1)),3,num('makeup',0)]); break;
    }
    case 'rossCompr': stage(5,[-8-num('sustain')*.32,4,.012,.2,8,num('level',0)]); break;
    case 'cleanLimiter':
      stage(5,[num('threshold')-num('input',0),50,p.attack === 'slow' ? .01 : .001, p.release === 'slow' ? .25 : .06,0,num('input',0)]); break;
    case 'masteringLimiter':
      stage(5,[num('masterLevel',0)-num('gain',0),60,num('attack',.001),num('release',.12),
        Math.abs(num('softKnee',-2)),num('gain',0)]); break;
    case 'expGate': stage(6,[num('threshold'),num('attack',.005),num('release',.2),60,.02]); break;
    case 'deEsser': stage(7,[num('frequency',7000),num('threshold'),6,1.4]); break;
    case 'simpleStudioReverb': {
      const size=clamp(num('size',4)/10,0,1), color=clamp(num('color',5)/10,0,1);
      blend(8,[.3+4.7*size,9+20*size,1800+12000*color,1,110,.6+1.1*size],num('mix')/10); break;
    }
    case 'univerb': case 'reverbHybrid': {
      const small = /room|booth|short|class/i.test(String(p.irType));
      const size=clamp(num('roomSize',small?3:6)/10,0,1);
      blend(8,[.28+size*(small?2.1:4.2),10+22*size,num('dampening',7500),num('spread',5)/5,100,
        .6+size],num('dryWetMix')); break;
    }
    case 'springReverb2': case 'oneKnobRoom':
      blend(8,[p.mode==='long'?3.1:p.mode==='medium'?1.65:.85,8,6200,.85,150,1],num('intensity')/100); break;
    case 'ddelay':
      stage(9,[1000*num('time'),0,num('regen',0)/100,p.stereo ? .4 : 0,num('hpf',0),num('lpf',0),1,
        num('level',0)],num('wet',25)/100,num('dry',100)/100); break;
    case 'ddelayPlus': case 'ddelayPlus2': {
      // Despite the field name, typical BandLab revisions store fractional seconds here.
      const value = p.delayUnitSelection === 'delayTimeBeats' ? synced(p.delayTimeBeats) :
        (p.delayTimeMsec <= 4 ? 1000 : 1)*num('delayTimeMsec');
      stage(9,[value,0,num('feedback',.2),0,num('hpf',0),num('lpf',0),num('spread',1),num('level',0)],
        num('wet',.25),num('dry',1)); break;
    }
    case 'pingpongDelay': {
      const t = p.delayUnitSelection === 'delayTimeBeats' ? synced(p.delayTimeBeats) : 1000*num('delayTimeSec');
      const second = p.delayOffsetUnitSelection === 'delayOffsetBeats' ? synced(p.delayOffsetBeats) : 1000*num('delayOffsetSec',0);
      blend(9,[t,second,num('feedback',.2),1,0,num('cutoff',6000),num('spread',1),0],num('dryWetMix',.25)); break;
    }
    case 'delay': case 'beatSyncDelay': case 'beatSyncDelay2': {
      const t = p.delayUnitSelection === 'syncDelay' ? synced(p.syncDelay) : 1000*num('delayTime');
      blend(9,[t,0,num('feedback',.2),0,0,num('cutoff',6000),1,0],num('dryWetMix',.25)); break;
    }
    case 'stereoSpreader':
      stage(10,[num('lowerIntensity',1),num('upperIntensity',1),num('upperFrequency',0)]); break;
    case 'overdrive':
      stage(11,[num('amount')*4.8,num('outputGain',0),num('tone',12000),.04]); break;
    case 'tubeScreamer': case 'tubeScreamer2': case 'bossBD2':
      stage(11,[num('drive')*2.4,2*(num('level',5)-5),1700+700*num('tone',num('mid',5)),.09]); break;
    case 'tapeSimulator':
      stage(11,[num('drive')*3,num('level',0),6000+300*num('speed',15),(num('bias',50)-50)*.006]); break;
    case 'bossCE5':
      blend(12,[num('speed'),num('depth',5)*1.1,16,.05,90],num('wet',4)/10); break;
    case 'bossVB2': stage(12,[num('speed'),num('amount')*.065,8,0,0]); break;
    case 'dimensionD': {
      const i = ['01','02','03','04'].indexOf(p.preset);
      if (i < 0) throw new Error('unknown chorus mode');
      ++used;
      blend(12,[.18+.08*i,2+i*1.1,13,.04,120],.35+i*.06); break;
    }
    case 'chorus': blend(12,[num('rate',.8),num('depth',.5)*9,16,.08,110],.5); break;
    case 'pitchShifter': blend(13,[num('shift')],num('mix',1)); break;
    case 'tremolo': stage(14,[num('rate'),num('depth'),num('spread',0),0]); break;
    case 'autoPan':
      stage(14,[p.rateUnitSelection === 'rateBeats' ? 1000/synced(p.rateBeats) : num('rateHz'),num('spread',1),180,1]); break;
    case 'lofi': blend(15,[Math.round(num('bitDepth')),num('downsample',1)],num('dryWetMix',1)); break;
    case 'phaser': case 'ehSmallStone': blend(16,[num(slug==='phaser'?'rate':'speed'),.78,.4],.5); break;
    default: throw new Error('unsupported effect');
  }
  if (!used) throw new Error('no recognized parameters');
  return stages;
}

function convertBandLab(text, tempo = 120) {
  if (!permitted(tempo,20,300)) throw new Error('Use a tempo between 20 and 300 BPM.');
  const data = parseData(text), notes = [];
  const warn = s => { if (!notes.includes(s)) notes.push(s); };
  const controls = {profile:0, intensity:0, autoGain:true, inputGain:-4.5, low:0, mid:0, high:0,
    eqEnabled:true, ceiling:-1, matchAmount:70};
  const mastering = data.mastering ?? (typeof data.preset === 'string' ? data : null);
  if (mastering) mapMastering(mastering, controls, warn);
  if (data.effects != null) {
    if (!Array.isArray(data.effects) || !data.effects.length || data.effects.length > 20)
      throw new Error('Choose a single BandLab chain with 1 to 20 effects.');
    const fx = [];
    for (const [index, item] of data.effects.entries()) {
      if (!object(item) || typeof item.slug !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,47}$/.test(item.slug))
        throw new Error('Effect ' + (index + 1) + ' has no valid BandLab effect name.');
      try {
        const parts = translate(item,tempo,warn);
        if (fx.length + parts.length > 20) throw new Error('20-stage limit');
        fx.push(...parts);
      } catch (error) { warn('Skipped ' + effectLabel(item.slug) + ' (' + error.message + ').'); }
    }
    if (!fx.length) throw new Error('No usable BandLab effects. ' + notes.slice(0,2).join(' '));
    if (fx.every(x => x.bypass)) warn('All effects are bypassed. Switch one on to hear it.');
    controls.fx = fx;
    notes.unshift('Local effects approximate the BandLab sound. The order and bypass switches are preserved.');
  } else if (!mastering) throw new Error('No BandLab FX found. Choose a shared FX preset or a single track with effects.');
  const fallback = mastering ? masterNames[controls.profile] : 'BandLab FX';
  const name = safeName(data.displayName ?? data.effectsData?.displayName ?? data.name ?? data.title, fallback);
  return {name,controls,notes};
}

return { bandLabToken, effectLabel, validFxRow, convertBandLab };
})();

Object.assign(globalThis, mod0);