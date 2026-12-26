// Synthetic headers exercise byte order, 80-bit sample rates and chunk bounds.
// When available, Apple and FFmpeg independently write temporary test files.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeAiff } from '../engine/aiff-reader.js';

function chunk(tag, value) {
  const bytes = Buffer.alloc(8 + value.length + (value.length & 1));
  bytes.write(tag);
  bytes.writeUInt32BE(value.length, 4);
  value.copy(bytes, 8);
  return bytes;
}
function form(type, ...chunks) {
  return chunk('FORM', Buffer.concat([Buffer.from(type), ...chunks]));
}
function common(bits, codec = '', channels = 1, frames = 2, rate = '400eac44000000000000') {
  const bytes = Buffer.alloc(codec ? 24 : 18);
  bytes.writeUInt16BE(channels);
  bytes.writeUInt32BE(frames, 2);
  bytes.writeUInt16BE(bits, 6);
  Buffer.from(rate, 'hex').copy(bytes, 8);
  if (codec) bytes.write(codec, 18);
  return chunk('COMM', bytes);
}
function sound(hex, offset = 0, alignment = 0, tail = 0) {
  const prefix = Buffer.alloc(8 + offset, 0x77);
  prefix.writeUInt32BE(offset);
  prefix.writeUInt32BE(alignment, 4);
  return chunk('SSND', Buffer.concat([prefix, Buffer.from(hex, 'hex'), Buffer.alloc(tail)]));
}

export function verifyAiff(scratch) {
  let passed = 0, rejected = 0;
  const version = chunk('FVER', Buffer.from('a2805140', 'hex'));
  const mark = chunk('NAME', Buffer.from('odd'));
  function check(bytes, rate, l, r) {
    const input = Buffer.concat([Buffer.from([1]), bytes, Buffer.from([2])]).subarray(1, bytes.length + 1);
    const got = decodeAiff(input, l.length);
    assert.equal(got.sampleRate, rate);
    assert.equal(got.channels, r ? 2 : 1);
    assert.notEqual(got.left.buffer, got.right.buffer);
    assert.deepEqual(got.left, new Float32Array(l));
    assert.deepEqual(got.right, new Float32Array(r ?? l));
    assert.deepEqual(decodeAiff(Uint8Array.from(bytes).buffer), got);
    ++passed;
  }

  for (const [bits, codec, payload] of [
    [1, '', '8000'], [8, '', '8040'], [12, '', '80004000'], [16, '', '80004000'],
    [20, '', '800000400000'], [24, '', '800000400000'], [32, '', '8000000040000000'],
    [8, 'NONE', '8040'], [8, 'raw ', '00c0'], [16, 'twos', '80004000'],
    [24, 'in24', '800000400000'], [32, 'in32', '8000000040000000'],
    [16, 'sowt', '00800040'], [24, 'sowt', '000080000040'], [32, 'sowt', '0000008000000040'],
    [32, 'fl32', 'bf8000003f000000'], [32, 'FL32', 'bf8000003f000000'],
    [64, 'fl64', 'bff00000000000003fe0000000000000'], [64, 'FL64', 'bff00000000000003fe0000000000000']
  ]) {
    const chunks = codec ? [version] : [];
    check(form(codec ? 'AIFC' : 'AIFF', ...chunks, mark, common(bits, codec), sound(payload, 3), mark),
          44100, [-1, bits === 1 ? 0 : 0.5]);
  }
  const stereo = sound('80ff407f', 2, 8, 4);
  for (const [rate, hex] of [[8000, '400bfa00000000000000'], [384000, '4011bb80000000000000'],
                             [44100.5, '400eac44800000000000']]) {
    check(form('AIFF', stereo, common(8, '', 2, 2, hex)), rate, [-1, 0.5], [-1 / 128, 127 / 128]);
  }
  check(form('AIFC', common(32, 'fl32', 2), sound('7f800000ff8000007fc0000043000000')),
        44100, [0, 0], [0, 64]);
  check(form('AIFC', common(64, 'fl64'), sound('7fefffffffffffffffefffffffffffff')), 44100, [64, -64]);
  check(form('AIFF', common(8, '', 1, 1), sound('80')), 44100, [-1]);
  const valid = form('AIFF', common(16), sound('abcd1234'));
  function reject(bytes, limit, error = /AIFF/) {
    assert.throws(() => decodeAiff(bytes, limit), error);
    ++rejected;
  }
  for (let i = 0; i < valid.length; ++i) reject(valid.subarray(0, i));
  for (const limit of [0, 1, -1, Infinity, NaN, 3.5, 2 ** 54]) reject(valid, limit, /limit/);
  for (const hex of ['00000000000000000000', '7fff8000000000000000', 'c00eac44000000000000',
                     '400e0000000000000000', '400bf9ffffffffffffff', '4011bb80000000000001'])
    reject(form('AIFF', common(8, '', 1, 2, hex), sound('0080')), 2, /rate/);
  for (const [bits, code] of [[8, 'ulaw'], [16, 'fl32'], [32, 'in24'], [16, 'raw '], [0, 'NONE'], [64, 'NONE']])
    reject(form('AIFC', common(bits, code), sound('0011')));
  const comm = common(8), ssnd = sound('12ab');
  const badDescription = common(8, 'NONE');
  badDescription[30] = 12;
  reject(form('AIFC', badDescription, ssnd));
  reject(form('AIFC', chunk('FVER', Buffer.alloc(4)), common(8, 'NONE'), ssnd));
  reject(form('AIFC', comm, ssnd));
  for (const c of [0, 3, 65535]) reject(form('AIFF', common(8, '', c), ssnd));
  for (const n of [0, 1, 3, 0xffffffff]) reject(form('AIFF', common(8, '', 1, n), ssnd));
  for (const chunks of [[ssnd], [comm], [comm, comm, ssnd], [comm, ssnd, ssnd],
    [comm, chunk('SSND', Buffer.alloc(4))], [chunk('COMM', Buffer.alloc(16)), ssnd],
    [comm, sound('1234', 0, 2, 2)], [comm, ssnd, Buffer.alloc(2)]]) reject(form('AIFF', ...chunks));
  for (const pos of [0, 4, 8, 16, 42, 46]) {
    const bytes = Buffer.from(valid);
    bytes.writeUInt32BE(0xffffffff, pos);
    reject(bytes);
  }
  console.log('AIFF imports passed ' + passed + ' fixtures. Rejected ' + rejected + ' invalid inputs and limits.');
  verifyExternal(scratch);
}

function verifyExternal(scratch) {
  const probe = spawnSync('ffmpeg', ['-version']);
  if (probe.error?.code === 'ENOENT') {
    console.log('FFmpeg unavailable. Skipped external AIFF fixtures.');
    return;
  }
  assert.equal(probe.status, 0, 'FFmpeg failed to start');
  const ffmpeg = (args, input) => execFileSync('ffmpeg', ['-v', 'error', ...args], {input});
  let apple = 0, ff = 0;
  for (const [channels, rate] of [[1, 11025], [2, 96000]]) {
    const count = 257;
    const raw = Buffer.alloc(count * channels * 2);
    for (let i = 0; i < count * channels; ++i) raw.writeUInt16LE((i * 2801 + 40503) & 65535, i * 2);
    const source = join(scratch, 'source-' + channels + '.wav');
    ffmpeg(['-f', 's16le', '-ar', String(rate), '-ac', String(channels), '-i', 'pipe:0', source], raw);
    function compare(path) {
      const result = decodeAiff(readFileSync(path), count);
      const expected = ffmpeg(['-i', path, '-f', 'f32le', 'pipe:1']);
      assert.equal(expected.length, count * channels * 4);
      assert.equal(result.sampleRate, rate);
      assert.equal(result.channels, channels);
      assert.equal(result.left.length, count);
      assert.equal(result.right.length, count);
      for (let i = 0; i < count; ++i) {
        assert.equal(result.left[i], expected.readFloatLE(i * channels * 4));
        assert.equal(result.right[i], expected.readFloatLE((i * channels + channels - 1) * 4));
      }
    }
    for (const type of ['s8', 'u8', 's16be', 's16le', 's24be', 's32be', 'f32be', 'f64be']) {
      const file = join(scratch, 'ff-' + channels + type + '.aif');
      ffmpeg(['-i', source, '-c:a', 'pcm_' + type, file]);
      compare(file);
      ++ff;
    }
    if (process.platform === 'darwin') {
      for (const format of ['AIFF', 'AIFC']) {
        const types = ['I8', 'BEI16', 'BEI24', 'BEI32'];
        if (format === 'AIFC') types.push('UI8', 'BEF32', 'BEF64');
        for (const type of types) {
          const file = join(scratch, 'apple-' + channels + format + type + '.aif');
          execFileSync('/usr/bin/afconvert', ['-f', format, '-d', type, source, file]);
          compare(file);
          ++apple;
        }
      }
    }
  }
  console.log('AIFF imports matched every FFmpeg-decoded sample in ' + ff + ' FFmpeg and ' + apple + ' Apple fixtures.');
}
