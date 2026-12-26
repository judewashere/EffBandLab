// Independent synthetic RIFF fixtures. Compare all samples with the native CLI reader.
import assert from 'node:assert/strict';
import { decodeWav } from '../engine/wav-reader.js';

function chunk(name, contents) {
  const bytes = Buffer.alloc(8 + contents.length + (contents.length & 1));
  bytes.write(name);
  bytes.writeUInt32LE(contents.length, 4);
  contents.copy(bytes, 8);
  return bytes;
}
function wave(...chunks) {
  const contents = Buffer.concat([Buffer.from('WAVE'), ...chunks]);
  return chunk('RIFF', contents);
}
function format(code, bits, channels, rate, extended, validBits = bits) {
  const fmt = Buffer.alloc(extended ? 40 : 16);
  const stride = channels * bits / 8;
  fmt.writeUInt16LE(extended ? 0xfffe : code);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * stride, 8);
  fmt.writeUInt16LE(stride, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extended) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(validBits, 18);
    fmt.writeUInt32LE(channels === 1 ? 4 : 3, 20);
    fmt.writeUInt32LE(code, 24);
    Buffer.from('00001000800000aa00389b71', 'hex').copy(fmt, 28);
  }
  return chunk('fmt ', fmt);
}
function samples(code, bits, channels, validBits) {
  const max = 2 ** (validBits - 1);
  const values = code === 1
    ? [-max, -max + 1, -1, 0, 1, max / 2, max - 1]
    : [-Infinity, -100, -1, -0, 0, Math.PI / 10, 1.25, 100, Infinity, NaN, Number.MAX_VALUE];
  const step = bits / 8;
  const pcm = Buffer.alloc(step * channels * values.length);
  let pos = 0;
  for (let i = 0; i < values.length; ++i) {
    for (let ch = 0; ch < channels; ++ch) {
      const value = values[ch ? values.length - 1 - i : i];
      if (code === 3 && bits === 64) pcm.writeDoubleLE(value, pos);
      else if (code === 3) pcm.writeFloatLE(value, pos);
      else if (bits === 8) pcm.writeUInt8(value + 128, pos);
      else pcm.writeIntLE(value * 2 ** (bits - validBits), pos, step);
      pos += step;
    }
  }
  return chunk('data', pcm);
}

export function verifyWav(nativeRead) {
  let passed = 0, rejected = 0;
  const junk = chunk('JUNK', Buffer.from('odd'));
  function check(buffer, channels, rate) {
    const expected = nativeRead(buffer);
    const container = Buffer.concat([Buffer.from('prefix'), buffer, Buffer.from('suffix')]);
    const view = container.subarray(6, 6 + buffer.length);
    const got = decodeWav(view, expected.left.length);
    assert.equal(got.channels, channels);
    assert.equal(got.sampleRate, rate);
    assert.equal(got.sampleRate, expected.sampleRate);
    assert.notEqual(got.left.buffer, got.right.buffer);
    for (const side of ['left', 'right']) assert.deepEqual(got[side], new Float32Array(expected[side]));
    assert.deepEqual(decodeWav(Uint8Array.from(buffer).buffer), got);
    ++passed;
  }
  for (const [code, bits] of [[1, 8], [1, 16], [1, 24], [1, 32], [3, 32], [3, 64]]) {
    for (const channels of [1, 2]) {
      for (const extended of [false, true]) {
        const rate = [8000, 11025, 44100, 48000, 88200, 96000, 192000, 384000][passed % 8];
        const fmt = format(code, bits, channels, rate, extended);
        const pcm = samples(code, bits, channels, bits);
        check(wave(junk, fmt, junk, pcm, junk), channels, rate);
      }
    }
  }
  for (const [bits, valid] of [[24, 20], [32, 24]]) {
    const fmt = format(1, bits, 2, 12345, true, valid);
    check(wave(fmt, samples(1, bits, 2, valid)), 2, 12345);
  }
  const fmt = format(1, 16, 2, 48000, true);
  const pcm = samples(1, 16, 2, 16);
  const valid = wave(fmt, pcm);
  const pipe = Buffer.from(valid);
  pipe.writeUInt32LE(0xffffffff, 4);
  pipe.writeUInt32LE(0xffffffff, 12 + fmt.length + 4);
  check(pipe, 2, 48000);
  check(Buffer.concat([valid, junk]), 2, 48000);
  const tiny = wave(format(1, 8, 1, 8000), chunk('data', Buffer.from([0])));
  check(tiny, 1, 8000);
  const unpadded = tiny.subarray(0, -1);
  unpadded.writeUInt32LE(unpadded.length - 8, 4);
  check(unpadded, 1, 8000);

  function reject(input, limit, error = /WAV|RIFF/) {
    assert.throws(() => decodeWav(input, limit), error);
    ++rejected;
  }
  for (let n = 0; n < valid.length; ++n) reject(valid.subarray(0, n));
  for (const [p, value] of [[0, 0], [8, 0], [22, 0], [22, 3], [24, 7999], [32, 1],
    [34, 12], [36, 21], [36, 23], [38, 17], [44, 6], [58, 0]]) {
    const malformed = Buffer.from(valid);
    malformed.writeUInt16LE(value, p);
    reject(malformed);
  }
  const fast = Buffer.from(valid);
  fast.writeUInt32LE(384001, 24);
  reject(fast);
  const truncated = Buffer.from(valid);
  truncated.writeUInt32LE(0xffffffff, 12 + fmt.length + 4);
  reject(truncated);
  for (const bad of [wave(fmt), wave(pcm), wave(fmt, pcm, pcm), wave(fmt, fmt, pcm),
    wave(fmt, chunk('data', Buffer.alloc(0))), wave(fmt, chunk('data', Buffer.alloc(3))),
    wave(format(3, 16, 2, 44100), pcm), wave(format(6, 16, 2, 44100), pcm),
    wave(chunk('fmt ', Buffer.alloc(10)), pcm), wave(fmt, pcm, Buffer.alloc(2))]) reject(bad);
  for (const limit of [0, 6, -1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])
    reject(valid, limit, /limit/);
  console.log('WAV imports matched native samples in ' + passed + ' fixtures. Rejected ' + rejected + ' invalid inputs and limits.');
}
