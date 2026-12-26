// Verify the actual Apple resources and the chunk protocol independent of
// browser/device availability. On a device the same calls run in WKWebView.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createEncoder} from '../codecs/encoder.js';
import {mediaInfo, playbackRange} from '../engine/media-info.js';
import {decodeWav} from '../engine/wav-reader.js';

const directory = new URL('../../Sources/EffBandLabStudio/Resources/Codecs/', import.meta.url);
const script = ['EffBandLabCodecs.js', 'OfflineBridge.js'].map(name =>
  readFileSync(new URL(name, directory), 'utf8')).join('\n');
const realm = {atob, btoa};
runInNewContext(script, realm);
const bridge = realm.offlineCodec;
const base64 = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');

function check(codec, rate, frames) {
  const direct = createEncoder(codec, rate, frames);
  assert.equal(bridge.begin(codec, rate, frames), true);
  let state = 384;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 2147483648 - 1) * .75;
  }
  for (let i = 0; i < frames; i += 32768) {
    const length = Math.min(32768, frames - i);
    const left = Float32Array.from({length}, random), right = Float32Array.from({length}, random);
    direct.push(left, right);
    assert.equal(bridge.push(base64(left), base64(right)), true);
  }
  const size = bridge.finish(), expected = direct.finish();
  assert.equal(size, expected.byteLength);
  const output = [];
  for (let at = 0; at < size; at += 196608) {
    const part = Buffer.from(bridge.chunk(at), 'base64');
    assert.equal(part.length, Math.min(196608, size - at));
    output.push(part);
  }
  const joined = Buffer.concat(output);
  assert(joined.equals(expected), codec + ' bridge altered encoded bytes');
  assert.throws(() => bridge.chunk(size), /offset/);
  const info = mediaInfo(joined);
  assert.equal(info.codec, codec);
  assert.equal(info.frames, frames);
  assert.equal(info.sampleRate, rate);
  const whole = {start: 0, end: frames};
  assert.deepEqual(playbackRange(info, frames, rate), whole);
  if (codec !== 'alac') {
    const start = info.lead, raw = info.raw;
    assert.deepEqual(playbackRange(info, raw, rate), {start, end: start + frames});
    assert.deepEqual(playbackRange(info, raw - start, rate), whole);
    assert.deepEqual(playbackRange(info, raw, 12345), {start: 0, end: raw});
    if (codec === 'mp3') {
      const first = start + info.packet;
      assert.deepEqual(playbackRange(info, raw + info.packet, rate), {start: first, end: first + frames});
    }
  }
}
let tests = 0;
for (const [codec, rates] of [['mp3', [32000,44100,48000]], ['aac', [32000,44100,48000,64000,88200,96000]],
    ['alac', [8000,12345,44100,48000,96000,192000,384000]]]) {
  for (const rate of rates) {
    check(codec, rate, rate === 44100 ? 1 : rate === 48000 ? 301057 : 32769);
    ++tests;
  }
  assert.equal(bridge.begin(codec, 44100, 10), true);
  assert.throws(() => bridge.push('', ''), /Invalid/);
  assert.throws(() => bridge.finish(), /Incomplete/);
}
assert(readFileSync(new URL('ThirdPartyNotices.txt', directory)).equals(
  readFileSync(new URL('../codec-notices.txt', import.meta.url))));
console.log(tests + ' Apple resource transfers matched the independent worker encoder byte-for-byte with exact rate, length and gapless ranges.');

// The Swift test writes files through JavaScriptCore, using the Apple PCM
// reader and a 32,768-frame handoff. Read the same source with the web WAV
// reader and split at unrelated boundaries to catch platform or chunk drift.
const fixtures = process.env.EBL_CODEC_FIXTURES;
if (fixtures) {
  let files = 0, totalBytes = 0;
  for (const rate of [44100, 48000]) for (const channels of [1, 2]) {
    const name = rate + '-' + channels;
    const pcm = decodeWav(readFileSync(join(fixtures, name + '.wav')));
    assert.equal(pcm.sampleRate, rate);
    assert.equal(pcm.channels, channels);
    for (const codec of ['mp3', 'aac', 'alac']) {
      const filename = name + '-' + codec + (codec === 'mp3' ? '.mp3' : '.m4a');
      const swift = readFileSync(join(fixtures, 'exports', filename));
      const stream = createEncoder(codec, rate, pcm.left.length);
      for (let i = 0; i < pcm.left.length; i += 3571)
        stream.push(pcm.left.subarray(i, i + 3571), pcm.right.subarray(i, i + 3571));
      const web = Buffer.from(stream.finish());
      assert.equal(web.length, swift.length, filename + ' byte length differs between Apple and web');
      assert(web.equals(swift), filename + ' encoded bytes differ between Apple and web');
      totalBytes += web.length;
      ++files;
    }
  }
  console.log(files + ' Apple exports matched the browser codec byte-for-byte across ' + totalBytes +
    ' bytes, independent of PCM reader and block size.');
}
