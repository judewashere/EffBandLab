// All fixtures are generated in memory. Node's zlib, Python's zipfile and
// the studio stem exporter supply independent compressed and stored ZIPs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { crc32, deflateRawSync } from 'node:zlib';
import { readStemArchive } from '../engine/stem-archive.js';
import { exportStems } from '../engine/stems.js';
import { decodeWav } from '../engine/wav-reader.js';
import { writeWav } from '../engine/wav-writer.js';

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const cat = (...args) => Buffer.concat(args);
const bytes = async blob => Buffer.from(await blob.arrayBuffer());
const file = data => new File([data],'Old session.zip',{type:'application/zip'});
const unpack = data => readStemArchive(file(data));
const first = async data => {
  const a = await unpack(data);
  return a.read(a.entries[0]);
};

// A deliberately controllable fixture for edge cases that a normal ZIP
// writer would refuse, such as disagreement between the two directories.
function zip(rows,{comment = '',zip64 = false} = {}) {
  const local = [], central = [];
  let offset = 0;
  for (const {path,body = Buffer.from('data'),method = 8,size = body.length,
    descriptor = 0, flags = 0x800, attr = 0, extra = Buffer.alloc(0),
    checksum = crc32(body),packed = method ? deflateRawSync(body) : body} of rows) {
    const title = Buffer.from(path), flag = flags | (descriptor ? 8 : 0);
    const start = cat(u16(20),u16(flag),u16(method),u32(0));
    const sizes = cat(u32(checksum),u32(packed.length),u32(size));
    const common = cat(u16(title.length),u16(extra.length));
    const part = cat(u32(0x04034b50),start,descriptor ? Buffer.alloc(12) : sizes,common,title,extra,packed,
      ...(descriptor ? descriptor === 1 ? [sizes] : [u32(0x08074b50),sizes] : []));
    local.push(part);
    central.push(cat(u32(0x02014b50),u16(0x0314),start,sizes,common,Buffer.alloc(6),u32(attr),
      u32(offset),title,extra));
    offset += part.length;
  }
  const index = Buffer.concat(central), n = rows.length;
  const wide = !zip64 ? Buffer.alloc(0) : cat(
    u32(0x06064b50),u64(44),u16(45),u16(45),u32(0),u32(0),u64(n),u64(n),u64(index.length),u64(offset),
    u32(0x07064b50),u32(0),u64(offset+index.length),u32(1));
  const count = zip64 ? 65535 : n;
  return cat(...local,index,wide,u32(0x06054b50),u32(0),u16(count),u16(count),
    u32(zip64 ? 0xffffffff : index.length),u32(zip64 ? 0xffffffff : offset),
    u16(Buffer.byteLength(comment)),Buffer.from(comment));
}

const rate = 44100;
let seed = 102;
const channel = () => Float32Array.from({length:155901},() => {
  seed = Math.imul(seed,1664525)+1013904223 | 0;
  return seed/2**33;
});
const track = {left:channel(),right:channel(),sampleRate:rate,channels:2};
const wave = await bytes(writeWav(track,32));
const synthetic = {path:'Audio tracks/Lead.wav',body:wave};
const small = {path:'vox.wav'};

{
  const items = Array.from({length:8},(_,i) => ({name:'Layer '+(i+1),track}));
  const own = await exportStems({project:{rate,items},frameLimit:track.left.length,
    mode:'both',selected:items.map((_,i)=>i),mixLayers:async () => track});
  const archive = await readStemArchive(own,{frameLimit:track.left.length});
  assert.equal(archive.entries.length,16);
  assert.equal(archive.skipped,0);
  assert.equal(archive.entries[8].name,'01 - Layer 1 - Processed.wav');
  for (const index of [0,15]) {
    const result = await archive.read(archive.entries[index]);
    assert(result instanceof File);
    assert.equal(result.type,'audio/wav');
    assert.equal(result.name,archive.entries[index].name);
    assert((await bytes(result)).equals(wave));
  }
}
{
  const ignored = ['__MACOSX/._Lead.wav','Tracks/._01.wav','Session.mid','Text/Description.txt',
    'Paths/../unsafe.wav','/absolute.flac','C:\\folder\\bad.aiff','.hidden/Mic.wav','folder/',
    'x\u202ey.wav','A\u0000B.wav','README','Other.zip'];
  const compression = [
    {...synthetic,descriptor:2},
    {path:'Folder\\2\\Lead.wav',descriptor:1},
    {path:'./Session/Guitár 🎤.M4A'},
    {path:'AIFF.AIFC'},{path:'a.aiff'},{path:'folder/a.AIF'},{path:'Take.flac'},
    {path:'Drum.MP3',method:0,descriptor:2},{path:'Other.WAVE'},
    {path:Buffer.from([0x82,46,119,97,118]),flags:0}
  ];
  const alt = Buffer.from('Other/声.wav'), legacy = 'old.wav';
  compression.push({path:legacy,flags:0,extra:cat(u16(0x7075),u16(5+alt.length),
    Buffer.from([1]),u32(crc32(Buffer.from(legacy))),alt)});
  const rows = [...ignored.map(path=>({path})),{path:'link.wav',attr:0xa1ff0000},
    {path:'directory.wav',attr:16},{path:'empty.wav',body:Buffer.alloc(0)},...compression];
  const data = zip(rows,{comment:'Exported tracks · session'});
  const reads = [];
  class Probe extends Blob {
    slice(start,end) { reads.push([start,end]);return super.slice(start,end); }
    arrayBuffer() { throw new Error('Read the complete archive'); }
  }
  const archive = await readStemArchive(new Probe([data]));
  assert(reads.length === 2 && reads.every(([start,end])=>end-start <= 65557));
  assert.equal(archive.entries.length,compression.length);
  assert.equal(archive.skipped,rows.length-compression.length);
  assert.equal(archive.skippedAudio,1);
  assert.deepEqual(archive.entries[0],{index:archive.skipped,name:'Lead.wav',size:wave.length,path:synthetic.path});
  assert.equal(archive.entries[1].path,'Folder/2/Lead.wav');
  assert.equal(archive.entries[2].name,'Guitár 🎤.M4A');
  assert.equal(archive.entries.at(-2).name,'é.wav');
  assert.equal(archive.entries.at(-1).path,'Other/声.wav');
  for (const [i,entry] of archive.entries.entries()) {
    const progress = [];
    const stem = await archive.read(entry,{onProgress:p=>progress.push(p)});
    assert.equal(stem.name,entry.name);
    assert(!/[\\/]/.test(stem.name));
    assert.equal(progress[0],0);
    assert.equal(progress.at(-1),1);
    assert(progress.every((p,n)=>p>=0 && p<=1 && (!n || progress[n-1]<=p)));
    assert((await bytes(stem)).equals(compression[i].body ?? Buffer.from('data')));
    if (i===0) {
      const decoded = decodeWav(await stem.arrayBuffer(),track.left.length);
      assert.deepEqual(decoded.left,track.left);
      assert.deepEqual(decoded.right,track.right);
      assert.equal(decoded.sampleRate,rate);
    }
  }
  assert.throws(()=>{archive.entries[0].name='changed';},TypeError);
  await assert.rejects(archive.read({...archive.entries[0]}),TypeError);
  await assert.rejects(archive.read((await unpack(data)).entries[0]),TypeError);
}
{
  // Python streams a descriptor and uses the 64-bit local form even
  // though the audio and central directory fit the traditional fields.
  const generated = execFileSync('python3',['-B','-c',[
    'import io,sys,zipfile',
    'class Stream(io.BytesIO):',
    '  def seek(self,*args): raise io.UnsupportedOperation()',
    'out=Stream()',
    'with zipfile.ZipFile(out,"w",compression=zipfile.ZIP_DEFLATED) as archive:',
    '  archive.writestr("MIDI/keys.mid",b"midi")',
    '  with archive.open("旧作/Vocals.wav","w",force_zip64=True) as entry:',
    '    entry.write(sys.stdin.buffer.read())',
    'sys.stdout.buffer.write(out.getvalue())'
  ].join('\n')],{input:wave,maxBuffer:wave.length*2});
  assert((await bytes(await first(generated))).equals(wave));
  assert((await bytes(await first(zip([synthetic],{zip64:true})))).equals(wave));
  assert.equal((await first(zip([small],{comment:'x'.repeat(65535)}))).name,small.path);
}
console.log('Stored and streamed ZIP, 16 dry/processed stems, Unicode, path filtering, ZIP64 and exact WAV import passed.');

{
  const good = zip([small]);
  for (const invalid of [Buffer.alloc(0),Buffer.alloc(25),good.subarray(0,-1),good.subarray(7),
    zip([{...small,extra:Buffer.from([0,1,2])}])])
    await assert.rejects(unpack(invalid),/damaged/);
  await assert.rejects(unpack(zip([{path:'notes.mid'}])),/No audio/);
  await assert.rejects(unpack(zip([{path:'Lost.wav',body:Buffer.alloc(0)}])),/empty/);
  const mixed = await unpack(zip([synthetic,{path:'Secret.wav',flags:1},{path:'Old.aiff',method:12},{path:'Notes.mid'}]));
  assert.equal(mixed.entries.length,1);
  assert.equal(mixed.skippedAudio,2);
  assert.equal(mixed.skipped,3);
  assert((await bytes(await mixed.read(mixed.entries[0]))).equals(wave));
  for (const row of [{...small,method:12},{...small,flags:1}])
    await assert.rejects(unpack(zip([row])),{name:'NotSupportedError'});
  const blind = zip([small,{path:'b.m4a'}]);
  const at = blind.readUInt32LE(blind.length-6);
  blind.writeUInt32LE(0,at+46+small.path.length+42);
  await assert.rejects(unpack(blind),/damaged/);
  for (const [i,b] of [[0,3],[6,1],[8,0],[14,101],[18,99],[22,9],[26,3],[28,80],[30,0],[38,1]]) {
    const changed = Buffer.from(good);
    changed[i] = b;
    await assert.rejects(first(changed),/damaged/);
  }
  const split = Buffer.from(good);
  split.writeUInt16LE(1,split.length-18);
  await assert.rejects(unpack(split),{name:'NotSupportedError'});
  const descriptor = zip([{...small,descriptor:2}]);
  descriptor[descriptor.readUInt32LE(descriptor.length-6)-1] ^= 1;
  await assert.rejects(first(descriptor),/damaged/);
  for (const row of [{...small,checksum:42},{...small,method:0,checksum:42},
    {...small,packed:Buffer.from([0xff,0xff])},
    {...small,body:Buffer.alloc(2**21),size:1},{...small,size:99}])
    await assert.rejects(first(zip([row])),/damaged/);
  const ds = globalThis.DecompressionStream;
  try {
    globalThis.DecompressionStream = undefined;
    await assert.rejects(first(good),e=>e.name==='NotSupportedError' && /Unzip/.test(e.message));
    assert.equal((await first(zip([{...small,method:0}]))).size,4);
  } finally { globalThis.DecompressionStream = ds; }
}
{
  await assert.rejects(unpack(zip(Array(257).fill(small))),/256 audio/);
  await assert.rejects(unpack(zip(Array(1025).fill({path:'notes.mid'}))),/too many/);
  await assert.rejects(unpack(zip(Array(3).fill({...small,size:3*1024**3}))),/8 GB/);
  await assert.rejects(readStemArchive(file(zip([{...small,size:64*1024**2+17}])),{frameLimit:1}),RangeError);
  await assert.rejects(readStemArchive({size:2**32,slice(){assert.fail();}}),RangeError);
  await assert.rejects(readStemArchive(file(zip([small])),{frameLimit:0}),RangeError);
  const bytes = zip([synthetic]), cancelled = {name:'AbortError'};
  const first = new AbortController();
  first.abort();
  await assert.rejects(readStemArchive(file(bytes),{signal:first.signal}),cancelled);
  for (const method of [0,8]) {
    const a = await unpack(zip([{...synthetic,method}]));
    await assert.rejects(a.read(a.entries[0],{signal:first.signal}),cancelled);
    const halfway = new AbortController();
    await assert.rejects(a.read(a.entries[0],{signal:halfway.signal,onProgress(p) {
      if (!p) halfway.abort();
    }}),cancelled);
    const after = new AbortController();
    await assert.rejects(a.read(a.entries[0],{signal:after.signal,onProgress(p) {
      if (p===1) after.abort();
    }}),cancelled);
    assert.equal((await a.read(a.entries[0])).size,wave.length,'cancellation poisoned a subsequent import');

    // Cancel during an actual slice read, independently of timer granularity.
    // A second requested entry must stay usable after the first is aborted.
    const pending = new AbortController();
    class Interrupted extends Blob {
      slice(start,stop) {
        const part = super.slice(start,stop);
        if (start === 30+Buffer.byteLength(synthetic.path)) {
          part.slice = (from,to) => {
            const chunk = Blob.prototype.slice.call(part,from,to);
            if (from > 0) pending.abort();
            return chunk;
          };
        }
        return part;
      }
    }
    const batch = await readStemArchive(new Interrupted([zip([{...synthetic,method},small])]));
    const reading = batch.read(batch.entries[0],{signal:pending.signal});
    const queued = batch.read(batch.entries[1]);
    await assert.rejects(reading,cancelled);
    assert.equal(await (await queued).text(),'data');
  }
}
console.log('ZIP integrity, unsupported compression advice, size and count caps, cancellation and retry passed.');
