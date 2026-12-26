import { crc } from './checksum.js';

// Only the central directory and the selected track are read. No archive
// path ever becomes a filesystem path or a network resource.
const maxZip = 0xffffffff, MiB = 1024 ** 2, page = 256 * 1024;
const mime = {wav:'audio/wav',wave:'audio/wav',mp3:'audio/mpeg',m4a:'audio/mp4',
  aif:'audio/aiff',aiff:'audio/aiff',aifc:'audio/aiff',flac:'audio/flac'};
const utf8 = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
// ZIP's legacy encoding when a name has neither a Unicode field nor UTF-8.
const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const view = bytes => new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
const u16 = (d,i) => d.getUint16(i,true);
const u32 = (d,i) => d.getUint32(i,true);
const advice = 'Unzip the file on your device, then choose the audio tracks directly.';
function unsupported(reason) { throw new DOMException(reason+' '+advice,'NotSupportedError'); }
function valid(ok) {
  if (!ok) throw new Error('This ZIP is damaged or incomplete. Download another copy and try again.');
}
function limit(ok,reason) { if (!ok) throw new RangeError(reason+' '+advice); }
function check(signal) {
  if (signal?.aborted) throw new DOMException('ZIP import canceled.','AbortError');
}
async function bytesAt(file,offset,length,signal) {
  check(signal);
  valid(offset >= 0 && length >= 0 && offset+length <= file.size);
  const data = new Uint8Array(await file.slice(offset,offset+length).arrayBuffer());
  check(signal);
  valid(data.length === length);
  return data;
}
function u64(d,i) {
  valid(i+8 <= d.byteLength);
  limit(!u32(d,i+4),'This ZIP exceeds the 4 GB limit.');
  return u32(d,i);
}
function singleDisk(ok) {
  if (!ok) unsupported('Multi-part ZIP files need to be combined first.');
}

// Locate a complete end record, including its optional comment. Some
// streaming writers emit ZIP64 control records even for small archives.
async function directory(file,signal) {
  const from = Math.max(0,file.size-65557);
  const d = view(await bytesAt(file,from,file.size-from,signal));
  let i = d.byteLength-22;
  while (i >= 0 && (u32(d,i) !== 0x06054b50 || i+22+u16(d,i+20) !== d.byteLength)) --i;
  valid(i >= 0);
  singleDisk(!u16(d,i+4) && !u16(d,i+6) && u16(d,i+8) === u16(d,i+10));
  let end = from+i, count = u16(d,i+10), length = u32(d,i+12), at = u32(d,i+16);
  if (count === 65535 || at+length !== end) {
    const locator = view(await bytesAt(file,end-20,20,signal));
    valid(u32(locator,0) === 0x07064b50);
    singleDisk(!u32(locator,4) && u32(locator,16) === 1);
    const start = u64(locator,8);
    const record = view(await bytesAt(file,start,56,signal));
    valid(u32(record,0) === 0x06064b50 && u64(record,4) >= 44 && start+12+u64(record,4) === end-20);
    singleDisk(!u32(record,16) && !u32(record,20) && u64(record,24) === u64(record,32));
    valid((count === 65535 || count === u64(record,32)) &&
      (length === maxZip || length === u64(record,40)) && (at === maxZip || at === u64(record,48)));
    end = start;
    count = u64(record,32);
    length = u64(record,40);
    at = u64(record,48);
  }
  limit(count <= 1024 && length <= 8*MiB,'This ZIP has too many files or too much metadata.');
  valid(at+length === end && length >= count*46);
  return {at,count,bytes:await bytesAt(file,at,length,signal)};
}

function extraFields(bytes) {
  const d = view(bytes);
  let wide,unicode;
  for (let i=0; i<bytes.length;) {
    valid(i+4 <= bytes.length);
    const tag = u16(d,i), n = u16(d,i+2);
    i += 4;
    valid(i+n <= bytes.length);
    if (tag === 1) {
      valid(!wide);
      wide = view(bytes.subarray(i,i+n));
    }
    if (tag === 0x7075) {
      valid(!unicode);
      unicode = bytes.subarray(i,i+n);
    }
    i += n;
  }
  let p = 0;
  return {unicode, value(n) {
    if (n !== maxZip) return n;
    valid(wide);
    const x = u64(wide,p);
    p += 8;
    return x;
  }};
}

function pathOf(raw,flags,extra) {
  let value;
  try {
    if (!(flags & 0x800) && extra?.length > 5 && extra.length <= 4101 &&
        extra[0] === 1 && u32(view(extra),1) === crc(raw))
      value = utf8.decode(extra.subarray(5));
    else value = utf8.decode(raw);
  } catch {
    if (flags & 0x800) return;
    value = '';
    for (const b of raw) value += b < 128 ? String.fromCharCode(b) : cp437[b-128];
  }
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value)) return;
  const parts = value.replaceAll('\\','/').split('/').filter(s=>s !== '.');
  if (parts.some(s=>!s || s.startsWith('.') || /^__MACOSX$/i.test(s) || /^[a-z]:/i.test(s))) return;
  const name = parts.at(-1);
  const ext = /\.(wav|wave|aif|aiff|aifc|m4a|mp3|flac)$/i.exec(name)?.[1];
  if (ext) return {name,path:parts.join('/'),type:mime[ext.toLowerCase()]};
}

async function records({bytes,count,at},signal) {
  const d = view(bytes), rows = [];
  let p = 0, total = 0, last = performance.now();
  for (let index=0; index<count; ++index) {
    if (performance.now()-last > 8) {
      await new Promise(resolve=>setTimeout(resolve,0));
      last = performance.now();
    }
    check(signal);
    valid(p+46 <= bytes.length && u32(d,p) === 0x02014b50);
    const flags = u16(d,p+8), method = u16(d,p+10), checksum = u32(d,p+16);
    const n = u16(d,p+28), nameEnd = p+46+n, extraEnd = nameEnd+u16(d,p+30);
    const next = extraEnd+u16(d,p+32);
    valid(n && next <= bytes.length);
    singleDisk(!u16(d,p+34));
    const raw = bytes.subarray(p+46,nameEnd), extra = extraFields(bytes.subarray(nameEnd,extraEnd));
    const size = extra.value(u32(d,p+24)), packed = extra.value(u32(d,p+20));
    const offset = extra.value(u32(d,p+42));
    total += size;
    limit(total <= 8192*MiB,'This ZIP expands to more than 8 GB.');
    const attributes = u32(d,p+38), unixKind = attributes >>> 28;
    const regular = !(attributes & 16) && (!unixKind || unixKind === 8);
    const audio = regular && n <= 4096 && pathOf(raw,flags,extra.unicode);
    rows.push({index,raw,audio,offset,size,packed,flags,method,checksum});
    p = next;
  }
  valid(p === bytes.length);
  // Use the next local header as a hard bound, including entries omitted
  // from the picker. Overlapping offsets cannot alias another stem.
  let boundary = at;
  for (const row of [...rows].sort((a,b)=>b.offset-a.offset)) {
    row.end = boundary;
    valid(row.offset+30+row.raw.length+row.packed <= boundary);
    boundary = row.offset;
  }
  return rows;
}

// Verify the selected local record before handing any bytes to the
// decompressor. Streaming encoders may put the CRC and sizes in a trailer.
async function payload(file,row,signal) {
  const {offset,raw,size,packed,flags,method,checksum,end} = row;
  const d = view(await bytesAt(file,offset,30,signal));
  valid(u32(d,0) === 0x04034b50 && u16(d,6) === flags && u16(d,8) === method &&
    u16(d,26) === raw.length && packed && (method !== 0 || packed === size));
  const length = raw.length+u16(d,28), start = offset+30+length, after = start+packed;
  valid(after <= end);
  const metadata = await bytesAt(file,offset+30,length,signal);
  valid(raw.every((b,i)=>metadata[i] === b));
  const extra = extraFields(metadata.subarray(raw.length));
  const wide = u32(d,22) === maxZip || u32(d,18) === maxZip;
  const matches = (n,actual) => n === actual || (flags & 8 && n === 0);
  valid(matches(u32(d,14),checksum) && matches(extra.value(u32(d,22)),size) &&
    matches(extra.value(u32(d,18)),packed));
  if (flags & 8) {
    const n = wide ? 20 : 12;
    const trailer = view(await bytesAt(file,after,Math.min(end-after,n+4),signal));
    const match = at => trailer.byteLength >= at+n && u32(trailer,at) === checksum &&
      (wide ? u64(trailer,at+4) === packed && u64(trailer,at+12) === size :
        u32(trailer,at+4) === packed && u32(trailer,at+8) === size);
    valid((trailer.byteLength === n+4 && u32(trailer,0) === 0x08074b50 && match(4)) || match(0));
  }
  return file.slice(start,after);
}

function inflater() {
  try { return new DecompressionStream('deflate-raw'); }
  catch { unsupported('This browser can’t expand compressed ZIP files.'); }
}

// Feed raw DEFLATE in small slices even when Blob.stream() would deliver
// a large compressed buffer at once. Check the actual size on every read.
async function inflate(body,signal,consume) {
  const transform = inflater();
  let pos = 0, buffer, cursor = 0, last = performance.now();
  const input = new ReadableStream({
    async pull(controller) {
      check(signal);
      if (pos === body.size) { controller.close(); return; }
      if (!buffer || cursor === buffer.length) {
        // Even many consecutive empty DEFLATE blocks must leave time
        // for a cancel tap, independently of output progress.
        if (performance.now()-last > 16) {
          await new Promise(resolve=>setTimeout(resolve,0));
          last = performance.now();
        }
        buffer = await bytesAt(body,pos,Math.min(page,body.size-pos),signal);
        cursor = 0;
      }
      const data = buffer.subarray(cursor,cursor+8192);
      cursor += data.length;
      pos += data.length;
      controller.enqueue(data);
    }
  },{highWaterMark:0});
  const reader = input.pipeThrough(transform,{signal}).getReader();
  try {
    for (;;) {
      let next;
      try { next = await reader.read(); }
      catch { check(signal); valid(false); }
      check(signal);
      if (next.done) break;
      for (let i=0; i<next.value.length; i+=page)
        await consume(next.value.subarray(i,i+page));
    }
  } finally {
    try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
}

async function extract(file,row,signal,onProgress) {
  check(signal);
  const {name,type} = row.audio, parts = [];
  const body = await payload(file,row,signal);
  let count = 0, checksum = 0, last = performance.now();
  onProgress?.(0);
  check(signal);
  const consume = async data => {
    check(signal);
    valid(count+data.byteLength <= row.size);
    checksum = crc(data,checksum);
    count += data.byteLength;
    if (performance.now()-last >= 12) {
      if (count < row.size) onProgress?.(count/row.size);
      await new Promise(resolve => setTimeout(resolve,0));
      last = performance.now();
      check(signal);
    }
  };
  if (row.method === 0) {
    for (let at=0; at<body.size; at+=page)
      await consume(await bytesAt(body,at,Math.min(page,body.size-at),signal));
    parts.push(body);
  } else {
    const block = new Uint8Array(Math.min(page,row.size));
    let used = 0;
    await inflate(body,signal,async data => {
      await consume(data);
      for (let i=0; i<data.length;) {
        const n = Math.min(block.length-used,data.length-i);
        block.set(data.subarray(i,i+n),used);
        used += n;
        i += n;
        if (used === block.length) {
          parts.push(new Blob([block]));
          used = 0;
        }
      }
    });
    if (used) parts.push(new Blob([block.subarray(0,used)]));
  }
  check(signal);
  valid(count === row.size && checksum === row.checksum);
  const result = new File(parts,name,{type});
  valid(result.size === row.size);
  onProgress?.(1);
  check(signal);
  return result;
}

export async function readStemArchive(file,{signal,frameLimit = 36000000} = {}) {
  check(signal);
  if (!Number.isSafeInteger(frameLimit) || frameLimit < 1) throw new RangeError('Invalid stem frame limit.');
  valid(file && Number.isSafeInteger(file.size) && file.size >= 22 && typeof file.slice === 'function');
  limit(file.size <= maxZip,'This ZIP exceeds the 4 GB limit.');
  const rows = await records(await directory(file,signal),signal);
  const allowed = new Map(), entries = [];
  const cap = Math.min(3072*MiB,64*MiB+16*frameLimit);
  let tooLarge = false, unavailable = false, skippedAudio = 0;
  for (const row of rows) {
    if (!row.audio) continue;
    if (!row.size) { skippedAudio++; continue; }
    if (row.flags & ~0x080e || ![0,8].includes(row.method)) { unavailable = true; skippedAudio++; continue; }
    if (row.size > cap || row.packed > cap) { tooLarge = true; skippedAudio++; continue; }
    const entry = Object.freeze({index:row.index,name:row.audio.name,path:row.audio.path,size:row.size});
    allowed.set(entry,row);
    entries.push(entry);
  }
  limit(entries.length <= 256,'This ZIP has more than 256 audio files.');
  if (!entries.length) {
    limit(!tooLarge,'The audio files are too large for this device.');
    if (unavailable) unsupported('This ZIP uses encryption or an unsupported compression format.');
    if (skippedAudio) throw new Error('The audio files are empty. Export the tracks again.');
    throw new Error('No audio stems found. Choose a ZIP containing WAV, M4A, AIFF, FLAC or MP3 tracks.');
  }
  check(signal);
  // Keep one inflater active per archive, even if a consumer requests
  // several tracks at once. A failed or canceled track must not block retry.
  let ready = Promise.resolve();
  return Object.freeze({entries:Object.freeze(entries),skipped:rows.length-entries.length,skippedAudio,
    async read(entry,{signal:readSignal = signal,onProgress} = {}) {
      const row = allowed.get(entry);
      if (!row) throw new TypeError('Choose a track from this ZIP.');
      check(readSignal);
      const result = ready.then(()=>extract(file,row,readSignal,onProgress));
      ready = result.then(()=>{},()=>{});
      return result;
    }});
}
