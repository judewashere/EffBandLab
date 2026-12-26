// Check multi-minute packet counts and timing without reusing any music.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEncoder} from '../codecs/encoder.js';
import {decodePlainAlac} from '../codecs/alac-reader.js';
import {mediaInfo} from '../engine/media-info.js';
import {writeWav} from '../engine/wav-writer.js';

const rate = 44100, frames = 180 * rate + 257;
const left = new Float32Array(frames), right = new Float32Array(frames);
let a = 0, b = 0, state = 9123;
function noise() {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return (state / 2147483648 - 1);
}
for (let i = 0; i < frames; ++i) {
  a += .16 * (noise() - a);
  b += .22 * (noise() - b);
  const scale = i > 85 * rate && i < 91 * rate ? 0 : .51;
  left[i] = scale * (a + b * .23);
  right[i] = scale * (a - b * .37);
}

const temp = mkdtempSync(join(tmpdir(), 'effbandlab-long-check-'));
const checks = [0, 1024, 32768 - 2000, 65536 - 2000, frames - 4096];
for (let i = 10; i < 180; i += 10) if (i !== 90) checks.push(i * rate - 2048);
function assess(actual, expected, offset, start, shift) {
  let energyA = 0, energyB = 0, dot = 0;
  for (let i = start; i < start + 4096; ++i) {
    const j = i + shift;
    const x = expected[i], y = (j < 0 || j >= frames) ? 0 : actual.readFloatLE(j * 8 + offset);
    energyA += x * x;
    energyB += y * y;
    dot += x * y;
  }
  return dot / Math.sqrt(energyA * energyB);
}
async function check(codec) {
  const stream = createEncoder(codec, rate, frames);
  for (let i = 0; i < frames; i += 32768)
    stream.push(left.subarray(i, i + 32768), right.subarray(i, i + 32768));
  const payload = stream.finish();
  const path = join(temp, codec === 'mp3' ? 'long.mp3' : 'long.m4a');
  writeFileSync(path, payload);
  const info = mediaInfo(payload);
  assert.equal(info.codec, codec);
  assert.equal(info.frames, frames);
  assert.equal(info.sampleRate, rate);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path]));
  assert.equal(probe.streams.length, 1);
  const s = probe.streams[0];
  assert.equal(s.codec_name, codec);
  assert.equal(s.channels, 2);
  assert.equal(+s.sample_rate, rate);
  const [numerator, denominator] = s.time_base.split('/').map(Number);
  assert.equal(s.duration_ts * numerator * rate, frames * denominator);
  if (existsSync('/usr/bin/afinfo')) {
    const table = execFileSync('/usr/bin/afinfo', [path], {encoding: 'utf8'});
    assert.match(table, new RegExp('audio ' + frames + ' valid frames\\b'));
  }
  const lossless = codec === 'alac';
  const raw = lossless ? 's24le' : 'f32le';
  const decoded = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', path,
    '-map', '0:a:0', '-c:a', 'pcm_' + raw, '-f', raw, 'pipe:1'], {maxBuffer: 64 * 1024 * 1024});
  assert.equal(decoded.length, frames * (lossless ? 6 : 8));
  let detail;
  if (lossless) {
    const wav = writeWav({left, right, sampleRate: rate}, 24);
    assert(Buffer.from(await wav.slice(44).arrayBuffer()).equals(decoded), 'ALAC differs from 24-bit WAV');
    const own = decodePlainAlac(payload, frames);
    assert.equal(own.left.length, frames);
    assert.equal(own.right.length, frames);
    for (let i = 0; i < frames; ++i) {
      if (own.left[i] * 8388608 !== decoded.readIntLE(i * 6, 3) ||
          own.right[i] * 8388608 !== decoded.readIntLE(i * 6 + 3, 3))
        assert.fail('Apple Lossless fallback differs at frame ' + i);
    }
    detail = 'all 24-bit samples matched WAV and the fallback decoder';
  } else {
    if (codec === 'mp3') assert.equal(+s.bit_rate, 320000);
    if (codec === 'aac') assert.equal(s.profile, 'LC');
    let lowest = 1;
    for (const [channel, input] of [left, right].entries()) for (const start of checks) {
      const score = assess(decoded, input, 4 * channel, start, 0);
      assert(score > .92, 'Poor agreement at ' + start);
      lowest = Math.min(lowest, score);
      for (const shift of [-1152, -1024, -529, -1, 1, 529, 1024, 1152])
        assert(score > assess(decoded, input, 4 * channel, start, shift), 'Time shift at ' + start);
    }
    detail = (2 * checks.length) + ' channel windows aligned, minimum correlation ' + lowest.toFixed(6);
  }
  console.log(codec + ' ' + frames + ' stereo frames, ' + payload.length + ' bytes, ' + detail);
}
try {
  for (const codec of ['mp3', 'aac', 'alac']) await check(codec);
} finally { rmSync(temp, {recursive: true, force: true}); }
