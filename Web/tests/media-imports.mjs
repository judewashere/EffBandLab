// Test header interpretation and the readTrack path with independent audio
// files. FFmpeg supplies Web Audio decoding in this non-browser harness.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readTrack, rateOptions} from '../audio.js';
import {mediaInfo, playbackRange} from '../engine/media-info.js';
import {m4aEditRange} from '../codecs/m4a-edit.js';
import {decodePlainAlac} from '../codecs/alac-reader.js';
import {FFmpegContext} from './decoded.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'eff-media-'));
const engine = {
  async decodeAlac(input, maxFrames) { return decodePlainAlac(new Uint8Array(input), maxFrames); }
};
globalThis.OfflineAudioContext = FFmpegContext;
let frames = 0, variants = 0, trims = 0, corrupt = 0;
try {
  const directory = process.env.EBL_CODEC_FIXTURES || join(scratch, 'inputs');
  if (!process.env.EBL_CODEC_FIXTURES)
    execFileSync('python3', [fileURLToPath(new URL('../../Tests/codecs/generate-fixtures.py', import.meta.url)), directory]);
  for (const rate of [44100, 48000]) for (const channels of [1, 2]) for (const codec of ['mp3','aac','alac']) {
    const base = rate + '-' + channels + '-' + codec, ext = codec === 'mp3' ? '.mp3' : '.m4a';
    const data = readFileSync(join(directory, base + ext)), file = new File([data], base + ext);
    const original = readFileSync(join(directory, base + '.f32'));
    const n = original.length / (channels * 4), metadata = mediaInfo(data);
    assert.equal(metadata.sampleRate, rate);
    assert.equal(metadata.frames, n);
    assert.equal(metadata.codec, codec);
    if (codec === 'mp3') {
      assert.equal(metadata.channels, channels);
      const corrupted = Buffer.from(data);
      const at = Math.max(data.indexOf('Xing'), data.indexOf('Info'));
      assert(at >= 0);
      corrupted[at + 10] ^= 1;
      assert.equal(mediaInfo(corrupted).frames, undefined, 'Invalid metadata checksum must not trim PCM');
      const extended = Buffer.concat([data, data]);
      assert.equal(mediaInfo(extended).frames, undefined, 'Concatenated files do not have one reliable duration');
    }
    for (const length of [1,1024,8192]) {
      const partial = new File([data.subarray(0,-length)], base + ext);
      await assert.rejects(readTrack(partial, engine, n), /incomplete/);
      ++corrupt;
    }
    await assert.rejects(readTrack(file, engine, n - 1), /too long/);
    for (const padded of codec === 'alac' ? [false] : [true,false]) {
      FFmpegContext.padded = padded;
      const track = await readTrack(file, engine, n);
      assert.equal(track.sampleRate, rate);
      assert.equal(track.channels, channels);
      assert.equal(track.codec, codec);
      assert.equal(track.left.length, n);
      assert.equal(track.right.length, n);
      assert(!track.converted);
      for (const [channel, pcm] of [track.left,track.right].entries()) {
        for (let i = 0; i < n; ++i)
          assert.equal(pcm[i], original.readFloatLE((i * channels + channel % channels) * 4));
      }
      ++variants;
      if (padded) ++trims;
      frames += n;
    }
  }
  assert.equal(FFmpegContext.calls.length, 16, 'ALAC must work even with no installed decoder');
  const edits = readdirSync(join(directory, 'edits')).filter(s => s.endsWith('.m4a'));
  assert.equal(edits.length, 8);
  for (const file of edits) {
    const [codec, start, tail] = file.slice(0, -4).split('-');
    const expected = readFileSync(join(directory, '48000-2-' + codec + '.f32')).subarray(+start * 8, -tail * 8);
    const input = readFileSync(join(directory, 'edits', file));
    const info = mediaInfo(input), count = expected.length / 8;
    assert.equal(info.frames, count, file);
    assert.deepEqual(playbackRange(info, count, 48000), {start:0, end:count});
    assert.deepEqual(playbackRange(info, info.raw, 48000), {start:info.lead, end:info.lead + count});
    assert.deepEqual(playbackRange(info, info.mediaFrames, 48000), {start:info.lead, end:info.lead + count});
    for (const padded of codec === 'alac' ? [false] : [false, true]) {
      FFmpegContext.padded = padded;
      const audio = await readTrack(new File([input], file), engine, count);
      for (const [side, samples] of [audio.left, audio.right].entries()) {
        assert.equal(samples.length, count);
        for (let i = 0; i < samples.length; ++i)
          assert.equal(samples[i], expected.readFloatLE(i * 8 + 4 * side), file);
      }
    }
  }
  assert.deepEqual(m4aEditRange(44111, 44100, 1000, 0, 1000), {lead:0, frames:44111});
  assert.deepEqual(m4aEditRange(44111, 44100, 44100, 0, 44110), {lead:0, frames:44110});
  assert.deepEqual(m4aEditRange(44111, 44100, 1000, 0, 900), {lead:0, frames:39690});
  assert.equal(m4aEditRange(44111, 44100, 0, 0, 900), null);
  assert.equal(m4aEditRange(44111, 44100, 1000, -1, 900), null);
  const cancellable = readFileSync(join(directory, '48000-2-alac.m4a'));
  assert.throws(() => decodePlainAlac(cancellable, 100000, progress => progress < .2),
    e => e.name === 'AbortError');
  assert.equal(decodePlainAlac(cancellable, 100000).left.length, 96159);
  console.log('8 M4A edits matched exact original sample ranges. Clock rounding, cancellation and retry passed.');
  for (const kind of ['mp3', 'aac']) {
    assert.equal(rateOptions(kind, 8000, 16000000, 100000000).selected, 48000);
    assert.equal(rateOptions(kind, 8000, 18000000, 100000000).selected, 44100);
    assert.equal(rateOptions(kind, 8000, 20000000, 100000000).selected, 32000);
    assert.deepEqual(rateOptions(kind, 8000, 25000000, 100000000).available, [32000]);
    assert.deepEqual(rateOptions(kind, 8000, 25000001, 100000000).available, []);
  }
  assert.equal(rateOptions('alac', 8000, 20000000, 100000000).selected, 8000);
  for (const sampleRate of [8000,11025,12000,16000,22050,24000,32000]) {
    const extension = join(scratch, sampleRate + '.mp3');
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-threads', '1', '-i', join(directory, '44100-1.wav'),
      '-c:a','libmp3lame', '-ar', String(sampleRate), '-b:a', '48k', extension]);
    const input = readFileSync(extension), info = mediaInfo(input);
    assert.equal(info.sampleRate, sampleRate);
    FFmpegContext.padded = false;
    const track = await readTrack(new File([input], 'low.mp3'), engine, 100000);
    assert.equal(track.sampleRate, sampleRate);
    assert.equal(track.channels, 1);
    assert(track.left.length >= sampleRate * 2);
  }
  const previous = globalThis.OfflineAudioContext;
  delete globalThis.OfflineAudioContext;
  const compressed = readFileSync(join(directory,'44100-2-alac.m4a'));
  const alac = await readTrack(new File([compressed],'no-host.m4a'), engine, 100000);
  assert.equal(alac.sampleRate, 44100);
  for (const name of ['44100-2-aac.m4a','48000-1-mp3.mp3']) {
    await assert.rejects(readTrack(new File([readFileSync(join(directory,name))],name),engine,100000), /decode/);
  }
  globalThis.OfflineAudioContext = previous;
  await assert.rejects(readTrack(new File([], 'empty.m4a'), engine, 100), /empty/);
  await assert.rejects(readTrack(new File(['random'], 'junk.mp3'), engine, 0), /limit/);
  // No metadata or hostile length should control allocations from a tiny file.
  for (let n = 0; n < 100; ++n) {
    const bytes = Buffer.alloc(n, 255);
    bytes.write('ID3');
    assert.equal(mediaInfo(bytes), null);
    if (n >= 8) {
      bytes.writeUInt32BE(0xfffffffe, 0);
      bytes.write('ftyp',4);
      assert.throws(() => mediaInfo(bytes), /incomplete/);
    }
  }
  console.log(variants + ' file imports, ' + frames + ' frames matched FFmpeg exactly, ' + trims +
    ' padded decoder cases, ' + corrupt + ' truncated files rejected, 7 lower MP3 sample rates preserved.');
} finally { rmSync(scratch, {recursive: true, force: true}); }
