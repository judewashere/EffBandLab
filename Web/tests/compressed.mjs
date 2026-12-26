// Run with node Web/tests/compressed.mjs. Only synthetic, non-musical data.
// FFmpeg independently demuxes and decodes files from our synchronous encoder.
// FFprobe reports the declared duration. macOS afinfo checks priming separately.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEncoder } from '../codecs/encoder.js';
import { decodePlainAlac } from '../codecs/alac-reader.js';
import { decodeWav } from '../engine/wav-reader.js';
import { encodeWav } from '../engine/index.js';
import { mediaInfo, playbackRange } from '../engine/media-info.js';

const rates = {
  mp3: [32000, 44100, 48000],
  aac: [32000, 44100, 48000, 64000, 88200, 96000],
  alac: [8000, 12345, 32000, 44100, 48000, 96000, 192000, 384000]
};

function signal(sampleRate, n, mono) {
  const left = new Float32Array(n), right = mono ? left : new Float32Array(n);
  let seed = 3167;
  function noise() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed / 2147483648;
  }
  // Two independent noise bursts right up to both boundaries reveal silent
  // padding, shifted audio and tail loss. Interior noise exercises bitrate.
  let l = 0, r = 0;
  for (let i = 0; i < n; ++i) {
    l = .45 * l + .55 * noise();
    r = .62 * r + .38 * noise();
    const scale = (i < 1024 || i >= n - 1024) ? .88 : .18;
    left[i] = scale * l;
    if (!mono) right[i] = scale * r;
  }
  return {left, right, sampleRate};
}

function encode(codec, audio, sizes = [32768]) {
  const {left, right, sampleRate} = audio;
  const encoder = createEncoder(codec, sampleRate, left.length);
  for (let at = 0, j = 0; at < left.length; ++j) {
    const end = Math.min(left.length, at + sizes[j % sizes.length]);
    encoder.push(left.subarray(at, end), right === left ? undefined : right.subarray(at, end));
    at = end;
  }
  const data = encoder.finish();
  assert(data instanceof Uint8Array && data.byteLength > 0);
  assert.equal(data.byteLength, data.buffer.byteLength);
  return data;
}

function readFile(file) {
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json',
    '-show_streams', '-show_format', file]));
  assert.equal(probe.streams.length, 1);
  const stream = probe.streams[0];
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-map', '0:a:0',
    '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'], {maxBuffer: 16 * 1024 * 1024});
  const frames = bytes.length / (4 * stream.channels);
  assert(Number.isInteger(frames));
  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (let i = 0; i < frames; ++i) {
    left[i] = bytes.readFloatLE(i * stream.channels * 4);
    right[i] = bytes.readFloatLE((i * stream.channels + stream.channels - 1) * 4);
    assert(Number.isFinite(left[i]) && Number.isFinite(right[i]));
  }
  return {stream, format: probe.format, frames, left, right};
}

let worstStart = 1, worstEnd = 1;
function correlation(reference, decoded, start, stop, shift = 0) {
  let power1 = 0, power2 = 0, product = 0;
  for (let i = start; i < stop; ++i) {
    const x = reference[i], y = decoded[i + shift] || 0;
    power1 += x * x;
    power2 += y * y;
    product += x * y;
  }
  return power1 && power2 ? product / Math.sqrt(power1 * power2) : 0;
}
function checkTiming(input, output) {
  const n = input.left.length;
  for (const ch of ['left', 'right']) {
    const src = input[ch], dst = output[ch];
    const start = correlation(src, dst, 0, 1024), end = correlation(src, dst, n - 1024, n);
    worstStart = Math.min(worstStart, start);
    worstEnd = Math.min(worstEnd, end);
    assert(start > .55 && end > .55, 'Missing first or last burst: ' + start + ', ' + end);
    for (const shift of [-1024, -576, -529, -32, -1, 1, 32, 529, 576, 1024]) {
      assert(start > correlation(src, dst, 0, 1024, shift), 'Leading burst shifted');
      assert(end > correlation(src, dst, n - 1024, n, shift), 'Trailing burst shifted');
    }
  }
}

let count = 0, frames = 0, apple = 0;
async function compare(folder, codec, rate, n, mono = false, repeat = false) {
  const audio = signal(rate, n, mono);
  const bytes = encode(codec, audio);
  if (repeat) assert.deepEqual(encode(codec, audio, [1, 911, 4097, 32768]), bytes,
    'Irregular input chunks changed the encoded stream');
  const file = join(folder, codec === 'mp3' ? 'out.mp3' : 'out.m4a');
  writeFileSync(file, bytes);
  const decoded = readFile(file);
  const s = decoded.stream;
  const label = codec + ' ' + rate + ' Hz, ' + n + ' frames';
  const info = mediaInfo(bytes);
  assert.equal(info?.codec, codec, label);
  assert.equal(info.sampleRate, rate, label);
  assert.equal(info.frames, n, label);
  assert.deepEqual(playbackRange(info, n, rate), {start: 0, end: n});
  if (codec !== 'alac') {
    assert.deepEqual(playbackRange(info, info.raw, rate), {start: info.lead, end: info.lead + n});
  }
  assert.equal(s.codec_name, codec, label);
  assert.equal(Number(s.sample_rate), rate, label);
  assert.equal(s.channels, 2, label);
  const [num, den] = s.time_base.split('/').map(Number);
  assert.equal(s.duration_ts * num * rate, n * den, 'Declared duration ' + label);
  assert.equal(decoded.frames, n, 'Decoded duration ' + label);
  if (codec === 'mp3') {
    assert.equal(Number(s.bit_rate), 320000);
    assert.equal(decoded.format.format_name, 'mp3');
  } else {
    assert(decoded.format.format_name.split(',').includes('m4a'));
    assert.equal(decoded.format.tags.major_brand, 'M4A ');
    if (codec === 'aac') {
      assert.equal(s.profile, 'LC');
      if (n > rate * 2 && !mono) assert(Math.abs(Number(s.bit_rate) - 256000) < 24000);
    } else {
      assert.equal(Number(s.bits_per_raw_sample), 24);
      const pcm = decodeWav(await encodeWav(audio, 24).arrayBuffer());
      assert.deepEqual(decoded.left, pcm.left);
      assert.deepEqual(decoded.right, pcm.right);
      const fallback = decodePlainAlac(bytes, n);
      assert.equal(fallback.channels, 2);
      assert.equal(fallback.sampleRate, rate);
      assert.deepEqual(fallback.left, pcm.left);
      assert.deepEqual(fallback.right, pcm.right);
    }
  }
  if (codec !== 'alac') assert.equal(decodePlainAlac(bytes, n), null);
  if (n >= 4096 && rate <= 48000) checkTiming(audio, decoded);
  if (process.platform === 'darwin' && (rate === 44100 || rate === 48000)) {
    verifyAppleLength(file, n, label);
    ++apple;
  }
  ++count;
  frames += n;
}

function verifyAppleLength(file, n, label) {
  const output = execFileSync('/usr/bin/afinfo', [file], {encoding: 'utf8'});
  const valid = /audio (\d+) valid frames/.exec(output);
  // afinfo omits a trim table for full ALAC packets with no priming.
  const samples = valid ? Number(valid[1]) :
    Number(/audio packets: +(\d+)/.exec(output)?.[1]) * Number(/(\d+) frames\/packet/.exec(output)?.[1]);
  assert.equal(samples, n, 'Apple valid frame count ' + label);
}

async function compressionChecks(folder) {
  const kinds = ['silence', 'quiet', 'correlated', 'ramp', 'random', 'mixed'];
  const ratios = {};
  let files = 0, verified = 0, packed = 0, raw = 0;
  const cases = [1, 2, 15, 16, 17, 47, 1023, 1024, 4095, 4096, 4097, 8193]
    .map(n => ['silence', n]).concat(kinds.map(kind => [kind, 65553]));
  for (const [kind, n] of cases) {
    const rate = files % 2 ? 44100 : 48000;
    const left = new Float32Array(n), right = new Float32Array(n);
    let seed = 4528;
    function random() {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed / 2147483648;
    }
    for (let i = 0; i < n; ++i) {
      const pattern = kind === 'mixed' ? kinds[Math.floor(i / 4096) % 5] : kind;
      const x = random(), y = random();
      if (pattern === 'quiet') { left[i] = .00015 * x; right[i] = .0002 * y; }
      if (pattern === 'correlated') { left[i] = .7 * x; right[i] = .7 * x + y * .000005; }
      if (pattern === 'ramp') { left[i] = (i % 3121) / 1561 - 1; right[i] = -left[i]; }
      if (pattern === 'random') { left[i] = x; right[i] = y; }
    }
    const audio = {left, right, sampleRate: rate};
    const file = join(folder, 'lossless.m4a');
    const bytes = Buffer.from(encode('alac', audio, [1, 61, 4096, 32768]));
    assert(bytes.equals(encode('alac', audio)), 'ALAC chunk boundaries changed samples or packetization');
    const start = bytes.indexOf('mdat') + 4, table = bytes.indexOf('stsz');
    const total = bytes.readUInt32BE(start - 8) - 8;
    const fixed = bytes.readUInt32BE(table + 8), packets = bytes.readUInt32BE(table + 12);
    assert.equal(packets, Math.ceil(n / 4096));
    let at = start, compressed = 0;
    for (let i = 0; i < packets; ++i) {
      const length = fixed || bytes.readUInt32BE(table + 16 + i * 4);
      const duration = Math.min(4096, n - i * 4096);
      const budget = duration * 6 + (duration === 4096 ? 4 : 8);
      if (bytes[at + 2] & 2) {
        assert.equal(length, budget);
        ++raw;
      } else {
        assert(length < budget);
        ++packed;
        ++compressed;
      }
      at += length;
    }
    assert.equal(at, start + total);
    if (n === 65553) {
      ratios[kind] = +(total / (n * 6)).toFixed(4);
      if (kind === 'mixed') assert(compressed > 0 && compressed < packets);
      else if (kind === 'random') assert.equal(compressed, 0);
      else assert(total < n * 6);
    }
    writeFileSync(file, bytes);
    const output = readFile(file);
    const fallback = decodePlainAlac(bytes, n);
    const wav = decodeWav(await encodeWav(audio, 24).arrayBuffer());
    assert.equal(output.frames, n);
    assert.equal(output.stream.duration_ts, n);
    assert.equal(fallback.sampleRate, rate);
    for (const ch of ['left', 'right']) {
      assert.deepEqual(output[ch], wav[ch]);
      assert.deepEqual(fallback[ch], wav[ch]);
    }
    if (process.platform === 'darwin') verifyAppleLength(file, n, kind);
    ++files;
    verified += n;
  }
  console.log(files + ' additional ALAC compression checks matched WAV, FFmpeg and the local decoder for ' +
              verified + ' frames. Packets compressed / plain: ' + packed + ' / ' + raw + '.');
  console.log('ALAC payload as a fraction of 24-bit PCM:', ratios);
}

function invalidInputs() {
  assert.throws(() => createEncoder('pcm', 44100, 10), /MP3/);
  for (const codec of Object.keys(rates)) {
    for (const n of [0, -1, 1.5, NaN, Infinity, 345600001])
      assert.throws(() => createEncoder(codec, 44100, n), /count/);
    for (const r of [0, 7999, 44100.1, 384001, Infinity, NaN])
      assert.throws(() => createEncoder(codec, r, 10), /rate/);
    const encoder = createEncoder(codec, 48000, 12);
    assert.throws(() => encoder.push(new Float32Array(13)), /many/);
    assert.throws(() => encoder.push(new Float32Array(2), new Float32Array(1)), /equal/);
    assert.throws(() => encoder.push(new Int16Array(8)), /Float32/);
    assert.throws(() => encoder.push(new Float32Array()), /nonempty/);
    encoder.push(new Float32Array(10));
    assert.throws(() => encoder.finish(), /Incomplete/);
    assert.throws(() => encoder.finish(), /closed/);
    const ok = createEncoder(codec, 44100, 5);
    ok.push(new Float32Array([NaN, Infinity, -Infinity, -2, 2]));
    assert(ok.finish().length > 0);
    assert.throws(() => ok.push(new Float32Array(5)), /closed/);
  }
  assert.throws(() => createEncoder('mp3', 96000, 1), /rate/);
  assert.throws(() => createEncoder('aac', 192000, 1), /rate/);
}

// The encoder above deliberately uses ALAC escape packets. Exercise the other
// decoder path with independent files containing adaptive prediction, low-byte
// side data, runs of zeros and decorrelated stereo, as well as escape packets.
function independentAlac(folder) {
  const patterns = ['silence', 'dc', 'spikes', 'noise', 'pink', 'correlated', 'ramp', 'stair', 'fade', 'transients'];
  let seed = 4527, files = 0, total = 0, compressed = 0, plain = 0;
  function random() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed / 2147483648;
  }
  for (const depth of [16, 24]) for (const channels of [1, 2]) for (const kind of patterns) {
    const n = kind === 'noise' ? 4097 : kind === 'pink' ? 70041 : 13729;
    const rate = [44100, 48000, 96000, 8000, 192000][files % 5];
    const width = depth / 8, scale = 2 ** (depth - 1);
    const raw = Buffer.alloc(n * channels * width);
    let l = 0, r = 0;
    for (let i = 0; i < n; ++i) {
      l = .91 * l + .09 * random();
      r = .82 * r + .18 * random();
      for (let c = 0; c < channels; ++c) {
        const noise = c ? r : l;
        let x = 0;
        if (kind === 'dc') x = -.5;
        if (kind === 'spikes') x = i % 479 === 9 ? -.9 : 0;
        if (kind === 'pink') x = noise;
        if (kind === 'correlated') x = l + (c ? .011 * r : 0);
        if (kind === 'noise') x = random();
        if (kind === 'ramp') x = (i % 149) / 75 - 1;
        if (kind === 'stair') x = Math.floor(i / 1024) / 9 - .9;
        if (kind === 'fade') x = (i / n) ** 3 * noise * .0004;
        if (kind === 'transients') x = i % 701 < 512 ? 0 : noise * .5;
        raw.writeIntLE(Math.round(x * (scale - 1)), (i * channels + c) * width, width);
      }
    }
    const path = join(folder, 'reference.m4a');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 's' + depth + 'le',
      '-ac', String(channels), '-ar', String(rate), '-i', 'pipe:0', '-c:a', 'alac', path], {input: raw});
    const buffer = readFileSync(path);
    if (buffer[buffer.indexOf('mdat') + 6] & 2) ++plain;
    else ++compressed;
    const reference = readFile(path);
    const info = mediaInfo(buffer);
    assert.equal(info?.codec, 'alac');
    assert.equal(info.sampleRate, rate);
    assert.equal(info.frames, n);
    const wrapper = Buffer.concat([Buffer.from('header'), buffer, Buffer.from('end')]);
    const result = decodePlainAlac(wrapper.subarray(6, buffer.length + 6), n);
    assert(result, 'ALAC profile unsupported: ' + kind);
    assert.equal(result.channels, channels);
    assert.equal(result.sampleRate, rate);
    assert.equal(result.left.length, n);
    assert.deepEqual(result.left, reference.left);
    assert.deepEqual(result.right, reference.right);
    for (let i = 0; i < n; ++i) {
      assert.equal(result.left[i], raw.readIntLE(i * channels * width, width) / scale);
      assert.equal(result.right[i], raw.readIntLE((i * channels + channels - 1) * width, width) / scale);
    }
    assert.throws(() => decodePlainAlac(buffer, n - 1), /limit/);
    ++files;
    total += n;
  }
  assert(plain && compressed);
  console.log(files + ' independent ALAC imports matched all ' + total +
    ' frames against original PCM and FFmpeg (' + compressed + ' compressed starts, ' + plain + ' plain).');
}

function invalidAlac() {
  const valid = Buffer.from(encode('alac', signal(44100, 4117, false)));
  const pos = type => valid.indexOf(type);
  assert.throws(() => decodePlainAlac(valid, 0), /limit/);
  assert.throws(() => decodePlainAlac(valid, 4116), /limit/);
  assert.equal(decodePlainAlac(Buffer.alloc(64)), null);
  let rejected = 0;
  function invalid(input) {
    let result;
    try { result = decodePlainAlac(input); }
    catch (error) { assert.match(error.message, /ALAC/); }
    assert(!result, 'A corrupt ALAC file returned samples.');
    ++rejected;
  }
  for (const length of [0, 4, 11, 32, 48, pos('moov') - 2, pos('stsd'), pos('stco'), valid.length - 1])
    invalid(valid.subarray(0, length));
  for (const at of [4, pos('mdat') - 4, pos('moov') - 4, pos('stsz') + 12,
    pos('stsz') + 16, pos('stts') + 12, pos('stts') + 16, pos('stsc') + 12,
    pos('stsc') + 16, pos('stsc') + 20, pos('stco') + 12, pos('mdhd') + 20]) {
    const bad = Buffer.from(valid);
    bad.writeUInt32BE(0xffffffff, at);
    invalid(bad);
  }
  for (const at of [pos('mdat') + 5, pos('moov') - 5, pos('moov') - 7 - 6 * 21]) {
    const bad = Buffer.from(valid);
    bad[at] ^= 64;
    invalid(bad);
  }
  console.log('ALAC fallback rejected ' + rejected + ' malformed containers and packet layouts.');
}

const folder = mkdtempSync(join(tmpdir(), 'effbandlab-codecs-'));
try {
  invalidInputs();
  invalidAlac();
  await compressionChecks(folder);
  independentAlac(folder);
  for (const codec of Object.keys(rates)) {
    for (const rate of [44100, 48000]) {
      for (const n of [1, 47, 1024, 1152, 4096, 4097, 32769]) await compare(folder, codec, rate, n);
      await compare(folder, codec, rate, 2 * rate + 257, false, true);
      await compare(folder, codec, rate, rate + 103, true);
    }
    for (const rate of rates[codec].filter(r => r !== 44100 && r !== 48000))
      await compare(folder, codec, rate, 10007);
  }
  console.log(count + ' MP3, AAC and ALAC fixtures passed exact FFprobe and FFmpeg lengths for ' +
              frames + ' stereo frames. Apple packet-table checks: ' + apple + '.');
  console.log('Lowest first / last noise-burst correlation: ' + worstStart.toFixed(5) +
              ' / ' + worstEnd.toFixed(5) + '. All 24-bit ALAC samples match WAV.');
} finally {
  rmSync(folder, {recursive: true, force: true});
}
