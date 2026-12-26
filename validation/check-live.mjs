// Streaming parity, memory, tail preservation and automation on synthetic PCM.
// node validation/check-live.mjs [--sanitizers]
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'effbandlab-live-'));
const binary = join(work, 'check');
const src = join(root, 'Sources/EffBandLabCore/src');
const rows = [
  [1, -4.5], [2, 2, -3, 3.5, 2300, 140, 7000, 1.2, -.3],
  [3, 4, -2.4, 1, 0, 5, 1.2, -3.5, 0, 1.4], [4, 4, 110, 0, 1.2],
  [5, -24.9, 4.2, .001, .074, 6.1, .9], [6, -31, .005, .2, 46, .025],
  [7, 5200, -36, 5, 1.4], [8, 2.3, 13.5, 4800, 1.4, 100, .8],
  [9, 12.3, 19.7, .8, .9, 105, 5100, 1.2, 1], [10, .57, 1.6, 250],
  [11, 13, 3, 10400, .23], [12, 1.4, 4, 12.3, .33, 115],
  [13, 6.85], [14, 3.2, .7, 128, 0], [15, 13, 4.5], [16, .81, .75, .2]
].map((fields, i) => row(fields, [7, 8, 11, 15].includes(i) ? .45 : 1,
                                  [7, 8, 11, 15].includes(i) ? .65 : 0));
function row(fields, wet = 1, dry = 0) {
  return [...fields, ...Array(10 - fields.length).fill(0), wet, dry];
}
function run(command, args, options = {}) {
  const proc = spawnSync(command, args, {cwd: root, maxBuffer: 96 * 1024 * 1024, ...options});
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(command + ' failed: ' + proc.stderr + '\n' + proc.signal);
  return proc.stdout;
}

function build(mode) {
  const flags = mode === 'release' ? ['-O3', '-DNDEBUG', '-DEBL_WATCH_LIVE'] :
      ['-O1', '-g', '-fno-omit-frame-pointer', '-fsanitize=' + mode, '-fno-sanitize-recover=all'];
  run(process.env.CXX || 'clang++', ['-std=c++20', ...flags, '-Wall', '-Wextra', '-Wpedantic',
    '-Werror', '-Wno-pass-failed', '-I' + src, 'validation/check-live.cpp',
    ...readdirSync(src).filter(f => f.endsWith('.cpp')).sort().map(f => join(src, f)),
    '-pthread', '-o', binary]);
  const threads = mode === 'thread';
  process.stdout.write(run(binary, threads ? ['--threads'] : [],
      {env: {...process.env, TSAN_OPTIONS: 'halt_on_error=1'}}));
}
function signal(sr, n) {
  let state = 137;
  const noise = () => ((state = Math.imul(state, 1664525) + 1013904223 | 0) / 2147483648);
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; ++i) {
    l[i] = .055 * noise() + .18 * Math.sin(2 * Math.PI * 737 * i / sr);
    r[i] = .042 * noise() - .13 * Math.sin(2 * Math.PI * 147 * i / sr);
    if (i % 11131 === 4) l[i] -= .64;
    if (i % 4371 === 7) r[i] += .45;
  }
  l[n - 1] = .7;
  return {n, sr, l, r};
}

const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const module = new WebAssembly.Module(readFileSync(join(root, 'Web/engine/effbandlab.wasm')));
let calls = 0;
const {exports: dsp} = new WebAssembly.Instance(module, {
  math: Math, host: {
    outOfMemory() { throw Error('unexpected memory failure'); },
    readFlac() { throw Error('unexpected external read'); },
    writePcm() { throw Error('unexpected external output'); },
    progress() { ++calls; }
  }
});
const memory = () => dsp.memory.buffer;
const params = () => new Float64Array(memory(), dsp.parameters(), 22);
function controls(fx, profile) {
  const data = new Float64Array(memory(), dsp.fxParameters(), 480);
  data.fill(NaN);
  data.set(fx.flat());
  params().set([profile,60,0,-4.5,1.1,0,-.7,0,0,-1.5,1,-.5,.85,0,1,0,0,0,0,0,0,0]);
}
function streams() {
  return [dsp.liveLeft(), dsp.liveRight()].map(p => new Float32Array(memory(), p, 2048));
}
function runStream(signal, irregular) {
  const delay = dsp.liveLatency();
  const result = [new Float32Array(signal.n), new Float32Array(signal.n)];
  const channels = streams();
  const mem = memory();
  const widths = irregular ? [3, 997, 29, 2048, 1, 31] : [128];
  let at = 0, block = 0;
  while (at < signal.n + delay) {
    const n = Math.min(widths[block++ % widths.length], signal.n + delay - at);
    for (let c = 0; c < 2; ++c) {
      channels[c].fill(0, 0, n);
      channels[c].set((c ? signal.r : signal.l).subarray(at, at+n));
    }
    assert.equal(dsp.liveProcess(n), 1);
    assert.equal(memory(), mem);
    for (let c = 0; c < 2; ++c) {
      const offset = Math.min(n, Math.max(delay-at,0));
      for (let i = 0; i < offset; ++i) assert.equal(channels[c][i], 0);
      result[c].set(channels[c].subarray(offset,n), Math.max(0,at-delay));
    }
    at += n;
  }
  return result;
}
function parity() {
  let tested = 0, max = 0, cases = 0;
  for (const rate of [8000, 44100, 48000, 96000, 384000]) {
    const input = signal(rate, Math.min(32000, Math.ceil(rate * .26)) + 3);
    const programs = [[], ...rows.map(a => [a]), [row([13,-5])], rows,
                      [...rows,...rows.slice(0,4)], [...rows, ...rows]];
    const requests = [...programs.map(p => [p, -1]),
                      ...Array.from({length:8}, (_,i) => [rows,i]),
                      ...Array.from({length:8}, (_,i) => [[],i])];
    const data = Buffer.concat(requests.flatMap(([fx,profile]) => [
      bytes(new Int32Array([input.n,rate,fx.length,profile])), bytes(new Float64Array(fx.flat())),
      bytes(input.l), bytes(input.r)
    ]));
    const out = run(binary, ['--pipe'], {input:data});
    assert.equal(out.length, requests.length * 8 * input.n);
    const expected = new Float32Array(out.buffer, out.byteOffset, out.length / 4);
    let pos = 0;
    for (const [fx, profile] of requests) {
      controls(fx,profile);
      const useMaster = Number(profile >= 0);
      const latency = dsp.liveEstimateLatency(fx.length,rate,useMaster);
      const samples = (useMaster ? Math.round(.002 * rate) + 63 : 0) + fx.reduce((n,r) =>
          n + (r[0] === 13 ? Math.round(.04 * rate) + Math.round(.008 * rate) + 3 :
               r[0] === 11 ? 48 : 0), 0);
      assert.equal(latency, samples);
      assert.equal(dsp.livePrepare(fx.length,rate,useMaster,-4.5),1);
      assert.equal(dsp.liveLatency(), samples);
      const result = runStream(input,false);
      dsp.liveReset();
      assert.deepEqual(runStream(input,true),result);
      for (const channel of result) {
        for (const v of channel) {
          const diff = Math.abs(v - expected[pos++]);
          if (!(diff <= 1e-5)) throw Error('PCM difference ' + diff + ' at ' + rate +
            ' Hz, opcodes ' + fx.map(a=>a[0]) + ', profile ' + profile + ', sample ' + pos);
          max = Math.max(max,diff);
          ++tested;
        }
      }
      ++cases;
    }
  }
  assert.equal(calls,0);
  console.log('PASS  Native/WASM live PCM', {tested, cases, max});
}

function controlsAndMemory() {
  const rate = 48000;
  assert.equal(dsp.liveCapacity(),2048);
  dsp.liveRelease();
  assert.equal(dsp.liveProcess(128),0);
  assert.equal(dsp.liveUpdate(0,0,0),0);
  controls([row([9, 10, 10, .5, 0, 0, 0, 1])],0);
  assert.equal(dsp.livePrepare(1,rate,0,0),1);
  const [l,r] = streams();
  l.fill(0);
  r.fill(0);
  l[0]=.75;
  r[0]=-.375;
  assert.equal(dsp.liveProcess(128),1);
  assert.equal(dsp.liveProcess(0),0);
  assert.equal(dsp.liveProcess(2049),0);
  for (const args of [[1,0,0,0],[1,rate,0,NaN],[41,rate,0,0],[-1,rate,1,0]]) {
    assert.equal(dsp.livePrepare(...args),0);
  }
  controls([row([1,0])],0);
  assert.equal(dsp.liveUpdate(1,0,0),0);
  controls([row([9,10,10,.75,0,0,0,1])],0);
  assert.equal(dsp.liveUpdate(1,0,0),1);
  assert.equal(dsp.liveProcess(1024),1);
  assert.equal(l[480-128],.75);
  assert.equal(r[480-128],-.375);
  // The feedback coefficient at the first echo is 353 frames into its
  // 384-frame ramp. The second echo carries that exact intermediate gain.
  const feedback = .5 + (.75-.5) * (480-128+1) / 384;
  assert.equal(l[960-128],Math.fround(.75*feedback));
  controls(rows,0);
  assert.equal(dsp.livePrepare(16,rate,1,-4.5),1);
  const initial = memory();
  const [a,b] = streams();
  const fx = new Float64Array(initial,dsp.fxParameters(),480);
  const p = params();
  const timings=[];
  for (let i=0;i<1200;++i) {
    const start=performance.now();
    if (!(i%20)) {
      fx[1] = (i%19)-9;
      fx[7*12+2] = i%499;
      fx[7*12+6] = .5+(i%120)/100;
      fx[8*12+1] = 1+i%3000;
      fx[12*12+1] = i%23-11;
      p[0]=(i>>6)%8;
      p[4]=(i%12)-6;
      assert.equal(dsp.liveUpdate(16,1,-4.5),1);
    }
    if (i === 750) dsp.liveReset();
    a.fill(.2,0,128);
    b.fill(-.4,0,128);
    assert.equal(dsp.liveProcess(128),1);
    timings.push(performance.now()-start);
    assert.equal(memory(),initial);
    for (let j=0;j<128;++j) assert(Math.abs(a[j])<=1 && Math.abs(b[j])<=1);
  }
  timings.sort((x,y)=>x-y);
  console.log('PASS  WASM 16 FX + master, 48 kHz, 128 frames, median/p99 µs',
      Math.round(timings[600]*1000),Math.round(timings[1188]*1000));
  for (let i=0;i<16;++i) {
    dsp.liveRelease();
    assert.equal(dsp.livePrepare(16,rate,1,-4.5),1);
    assert.equal(memory(),initial);
  }
  p[8]=1;
  assert.equal(dsp.liveEstimateLatency(0,rate,1),0);
  assert.equal(dsp.livePrepare(0,rate,1,0),1);
  a.fill(.7);
  b.fill(-.5);
  assert.equal(dsp.liveProcess(128),1);
  assert.equal(a[0],Math.fround(.7));
  assert.equal(b[127],-.5);
  assert.equal(calls,0);
  dsp.liveRelease();
  console.log('PASS  stable WASM memory on edits, rejection, reset, release and rebuild');
}
function headroom() {
  controls([row([1,6])],0);
  params()[8]=1;
  const expected=Math.fround(.75*10**(.3));
  for (const slot of [1,0]) {
    assert.equal(dsp.prepare(slot,8,48000),1);
    for (let c=0;c<2;++c) new Float32Array(memory(),dsp.channel(slot,c),8).fill(.75);
    if (slot) assert.equal(dsp.applyFxHeadroom(1),1);
    else { assert.equal(dsp.cacheSourceFxHeadroom(1),1); dsp.render(); }
    assert.equal(new Float32Array(memory(),dsp.channel(1,0),8)[0],expected);
    if (!slot) assert.equal(new Float32Array(memory(),dsp.channel(0,0),8)[0],.75);
    dsp.releaseScratch();
  }
  console.log('PASS  unclamped layer and cached master inserts, dry retained');
}

try {
  const args=process.argv.slice(2);
  if (args.length && (args.length!==1 || args[0]!=='--sanitizers'))
    throw Error('Usage: node validation/check-live.mjs [--sanitizers]');
  build('release');
  parity();
  controlsAndMemory();
  headroom();
  if (args.length) {
    build('address,undefined,float-cast-overflow');
    build('thread');
  }
} finally {
  rmSync(work, {recursive:true,force:true});
}
