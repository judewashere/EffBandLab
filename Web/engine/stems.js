import { planLayers } from './layers.js';
import { wavHeader } from './wav-writer.js';
import { crc } from './checksum.js';

const utf8 = new TextEncoder();
const block = 65536;

export function stemTitle(value) {
  const safe = String(value ?? '').normalize('NFC')
    .replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\\/:*?"<>|]/gu,'_')
    .replace(/^\s*[.\s]+|[.\s]+$/g,'');
  let bytes = 0, result = '';
  for (const ch of safe) {
    bytes += utf8.encode(ch).length;
    if (bytes > 170) break;
    result += ch;
  }
  return result.replace(/[.\s]+$/g,'') || 'Untitled';
}

function check(signal) {
  if (signal?.aborted) throw new DOMException('Stem export canceled.', 'AbortError');
}

// Small classic ZIP with stored entries. Keeping PCM in local Blob parts
// avoids allocating the whole archive, or eight padded stereo buffers, at once.
function zip(entries) {
  const local = [], index = [];
  let offset = 0, indexBytes = 0;
  for (const {name, body, checksum} of entries) {
    const title = utf8.encode(name);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0,0x04034b50,true);
    header.setUint16(4,20,true);        // extract with ZIP 2.0
    header.setUint16(6,0x0800,true);    // UTF-8 file name
    header.setUint16(12,33,true);       // 1980-01-01, no local timestamp
    header.setUint32(14,checksum,true);
    header.setUint32(18,body.size,true);
    header.setUint32(22,body.size,true);
    header.setUint16(26,title.length,true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0,0x02014b50,true);
    central.setUint16(4,20,true);
    new Uint8Array(central.buffer,6,26).set(new Uint8Array(header.buffer,4));
    central.setUint32(42,offset,true);
    local.push(header,title,body);
    index.push(central,title);
    offset += header.byteLength + title.length + body.size;
    indexBytes += central.byteLength + title.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,entries.length,true);
  end.setUint16(10,entries.length,true);
  end.setUint32(12,indexBytes,true);
  end.setUint32(16,offset,true);
  const archive = new Blob([...local,...index,end],{type:'application/zip'});
  if (archive.size !== offset + indexBytes + 22) throw new Error('Couldn’t assemble the ZIP. Select fewer layers.');
  return archive;
}

async function floatWave(audio, clip, plan, silence, signal, progress) {
  const {left,right} = audio;
  if (left.length !== clip.length || right?.length !== clip.length || audio.sampleRate !== plan.sampleRate)
    throw new Error('A stem did not match the project clock.');
  const header = wavHeader(plan.frames,plan.sampleRate,32);
  const parts = [header];
  let checksum = crc(header), last = performance.now();
  const end = clip.start + clip.length;
  for (let frame = 0; frame < plan.frames;) {
    check(signal);
    const empty = frame < clip.start || frame >= end;
    const until = frame < clip.start ? clip.start : frame < end ? end : plan.frames;
    const n = Math.min(block,until - frame);
    let bytes;
    if (empty) {
      bytes = silence.bytes.subarray(0,n*8);
      parts.push(n === block ? silence.blob : silence.blob.slice(0,n*8));
    } else {
      bytes = new Uint8Array(n * 8);
      const data = new DataView(bytes.buffer);
      for (let i=0; i<n; i++) {
        const from = frame - clip.start + i;
        data.setFloat32(i*8,left[from],true);
        data.setFloat32(i*8+4,right[from],true);
      }
      parts.push(new Blob([bytes]));
    }
    checksum = crc(bytes,checksum);
    frame += n;
    if (performance.now() - last > 15) {
      progress(frame/plan.frames);
      await new Promise(resolve => setTimeout(resolve,0));
      last = performance.now();
    }
  }
  check(signal);
  const body = new Blob(parts,{type:'audio/wav'});
  if (body.size !== 44 + plan.frames*8) throw new Error('Not enough space for this stem. Try a shorter project.');
  return {body,checksum};
}

export function stemPlan(project, frameLimit) {
  const {plan,clips} = planLayers(project.items,project.rate,frameLimit);
  const audible = new Set(plan.active.map(clip => clip.index));
  return {plan,clips,bytes:44 + 8 * plan.frames,
    layers:project.items.map((item,i) => ({index:i, audible:audible.has(i), name:item.name,
      muted:!!item.muted, solo:!!item.solo, inserts:item.fxBypass ? 0 : item.fx?.length || 0}))};
}

// Rerender just the selected layer, not a soloed master. Selections are
// explicit, so muted alternates can be delivered without changing the mix.
export async function exportStems({project,frameLimit,mode,selected,mixLayers,signal,onProgress}) {
  check(signal);
  if (!['dry','processed','both'].includes(mode)) throw new TypeError('Choose dry or processed stems.');
  const {plan,clips,bytes,layers} = stemPlan(project,frameLimit);
  const indices = new Set(selected);
  if (!indices.size || ![...indices].every(i=>Number.isInteger(i) && i>=0 && i<clips.length))
    throw new RangeError('Choose at least one existing layer.');
  const modes = mode === 'both' ? ['dry','processed'] : [mode];
  if ((bytes + 512) * indices.size * modes.length + 22 > 0xffffffff)
    throw new RangeError('This ZIP is too large. Select fewer layers.');
  const entries = [], data = new Uint8Array(block * 8), silence = {bytes:data,blob:new Blob([data])};
  // Snapshot all controls and references before the first asynchronous render.
  const chosen = modes.flatMap(kind=>layers.filter(row=>indices.has(row.index)).map(({index,name}) => {
    const item = project.items[index];
    const layer = {...item,offset:0,muted:false,solo:false,
      fx:item.fx?.map(stage=>({...stage,values:stage.values && [...stage.values]}))};
    if (kind === 'dry') Object.assign(layer,{gainDb:0,pan:0,fx:undefined,fxBypass:true});
    const filename = String(index+1).padStart(2,'0') + ' - ' + stemTitle(name) +
      (kind === 'dry' ? ' - Dry.wav' : ' - Processed.wav');
    return {layer,filename,clip:clips[index]};
  }));
  for (const {layer,filename,clip} of chosen) {
    const notify = f => onProgress?.((entries.length + f) / chosen.length,filename);
    notify(0);
    check(signal);
    const audio = await mixLayers([layer],plan.sampleRate,frameLimit,p=>notify(p*.52),signal,true);
    check(signal);
    const wave = await floatWave(audio,clip,plan,silence,signal,p=>notify(.52+p*.48));
    notify(1);
    check(signal);
    entries.push({name:filename,...wave});
  }
  return zip(entries);
}
