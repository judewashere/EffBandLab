// Synchronous, chunked stereo exports for browser workers and JavaScriptCore.
import { aacEncoder, lameEncoder } from './wasm.js';
import { aacFile, alacFile } from './m4a.js';

function quantizer(scale) {
  // Identical channel order and TPDF dither to the shared WAV and FLAC writers.
  let hi = 0x9e3779b9, lo = 0x7f4a7c15;
  function uniform() {
    hi ^= (hi << 13) | (lo >>> 19);
    lo ^= lo << 13;
    lo ^= (lo >>> 7) | (hi << 25);
    hi ^= hi >>> 7;
    hi ^= (hi << 17) | (lo >>> 15);
    lo ^= lo << 17;
    return ((hi >>> 0) * 2097152 + (lo >>> 11)) / 9007199254740992;
  }
  return sample => {
    const dither = uniform() - uniform();
    const x = Number.isFinite(sample) ? sample : 0;
    return Math.max(-scale, Math.min(scale - 1, Math.floor(x * scale + .5 + dither)));
  };
}

function checksum(bytes) {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; ++i) {
    let crc = i;
    for (let j = 0; j < 8; ++j) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
    table[i] = crc;
  }
  let crc = 0;
  for (let i = 0; i < bytes.length; ++i) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 255];
  return crc;
}

function mp3Header(bytes, headerSize, frames, rate) {
  // The LAME bridge disables its normal VBR tag for streaming. Reserve one
  // silent MPEG-1 Layer III Xing frame and supply delay, padding, audio frame
  // count and both LAME checksums after flushing. Apple's CBR Info heuristic
  // rounds the packet count up for certain durations. With Xing and no
  // optional stream byte total, it reads the count and FFmpeg uses the exact
  // MPEG bitrate. The LAME extension still records the complete file size.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rateCode = [44100, 48000, 32000].indexOf(rate);
  const expected = 0xfffbe000 + (rateCode << 10);
  let count = 0, at = headerSize;
  while (at + 4 <= bytes.length) {
    const h = view.getUint32(at);
    if (((h & 0xfffffc00) >>> 0) !== expected || (h & 0xc0) === 0xc0)
      throw new Error('Unexpected MPEG audio frame format.');
    ++count;
    at += headerSize + ((h >>> 9) & 1);
  }
  const delay = 576;
  const padding = count * 1152 - delay - frames;
  if (!count || at !== bytes.length || padding < 0 || padding > 4095)
    throw new Error('Invalid MP3 encoder padding.');
  view.setUint32(0, expected);
  const info = 36; // four header bytes and 32 stereo side-information bytes
  bytes.set([88, 105, 110, 103], info);
  view.setUint32(info + 4, 13);
  view.setUint32(info + 8, count);
  for (let i = 1; i < 100; ++i) bytes[info + 12 + i] = Math.floor(256 * i / 100);
  const tag = info + 116;
  bytes.set(Uint8Array.from('LAME3.100', c => c.charCodeAt(0)), tag);
  bytes[tag + 9] = 1; // CBR
  bytes[tag + 20] = 255; // nominal bitrate exceeds the eight-bit field
  bytes[tag + 21] = delay >> 4;
  bytes[tag + 22] = (delay << 4) | (padding >> 8);
  bytes[tag + 23] = padding;
  view.setUint32(tag + 28, bytes.length);
  view.setUint16(tag + 32, checksum(bytes.subarray(headerSize)));
  view.setUint16(tag + 34, checksum(bytes.subarray(0, tag + 34)));
  return bytes;
}

function mp3(rate, frames) {
  const encoder = lameEncoder(rate), capacity = encoder.capacity;
  const quantize = quantizer(32768);
  const header = Math.floor(144 * 320000 / rate);
  // Reserve the Xing frame, encoded samples and the LAME flush allowance.
  const file = new Uint8Array(header + Math.ceil((frames + 3072) * 40000 / rate));
  let at = header;
  function append(part) {
    if (part.length > file.length - at) throw new Error('MP3 output exceeded its expected size.');
    file.set(part, at);
    at += part.length;
  }
  return {
    push(left, right) {
      for (let i = 0; i < left.length; i += capacity) {
        const n = Math.min(capacity, left.length - i), data = encoder.samples;
        for (let j = 0; j < n; ++j) {
          data[j] = quantize(left[i + j]);
          data[capacity + j] = quantize(right[i + j]);
        }
        append(encoder.encode(n));
      }
    },
    finish() {
      append(encoder.flush());
      return mp3Header(file.slice(0, at), header, frames, rate);
    },
    close: encoder.close
  };
}

function aac(rate, frames) {
  const encoder = aacEncoder(rate), capacity = encoder.capacity;
  const packets = [];
  let used = 0, sent = 0;
  function drain() {
    for (;;) {
      const packet = encoder.receive();
      if (!packet) break;
      if (packet.pts !== (packets.length - 1) * capacity || packet.duration !== capacity)
        throw new Error('Unexpected AAC packet timing.');
      packets.push(packet.bytes);
    }
  }
  function send() {
    if (used < capacity) encoder.samples.fill(0, 2 * used);
    encoder.encode(sent);
    sent += capacity;
    used = 0;
    drain();
  }
  function sample(x) { return Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0; }
  return {
    push(left, right) {
      let at = 0;
      while (at < left.length) {
        const n = Math.min(capacity - used, left.length - at), data = encoder.samples;
        for (let i = 0; i < n; ++i) {
          data[2 * used] = sample(left[at]);
          data[2 * used + 1] = sample(right[at]);
          ++used;
          ++at;
        }
        if (used === capacity) send();
      }
    },
    finish() {
      if (used) send();
      encoder.flush();
      drain();
      return aacFile(rate, frames, encoder.config, packets);
    },
    close: encoder.close
  };
}

function alac(rate, frames) {
  const file = alacFile(rate, frames);
  const quantize = quantizer(8388608);
  const pcm = new Int32Array(8192);
  let used = 0;
  return {
    push(left, right) {
      for (let i = 0; i < left.length; ++i) {
        pcm[used++] = quantize(left[i]);
        pcm[used++] = quantize(right[i]);
        if (used === pcm.length) {
          file.packet(pcm, 4096);
          used = 0;
        }
      }
    },
    finish() {
      if (used) file.packet(pcm, used / 2);
      return file.finish();
    }
  };
}

export function createEncoder(format, sampleRate, frames) {
  const rates = format === 'mp3' ? [32000, 44100, 48000] : [32000, 44100, 48000, 64000, 88200, 96000];
  if (!['mp3', 'aac', 'alac'].includes(format)) throw new RangeError('Choose MP3, AAC or ALAC.');
  if (!Number.isSafeInteger(sampleRate) || (format === 'alac'
    ? sampleRate < 8000 || sampleRate > 384000 : !rates.includes(sampleRate)))
    throw new RangeError('Unsupported ' + format.toUpperCase() + ' sample rate.');
  if (!Number.isSafeInteger(frames) || frames <= 0 || frames > 345600000)
    throw new RangeError('Invalid encoder frame count.');
  let stream = (format === 'mp3' ? mp3 : format === 'aac' ? aac : alac)(sampleRate, frames);
  let received = 0;
  function close() {
    const old = stream;
    stream = null;
    old?.close?.();
  }
  return {
    push(left, right = left) {
      if (!stream) throw new Error('The encoder is closed.');
      if (!(left instanceof Float32Array) || !(right instanceof Float32Array) ||
          !left.length || right.length !== left.length)
        throw new TypeError('Expected equal-length nonempty Float32Array channels.');
      if (left.length > frames - received) throw new RangeError('Too many audio frames.');
      try {
        stream.push(left, right);
        received += left.length;
      } catch (error) {
        close();
        throw error;
      }
    },
    finish() {
      if (!stream) throw new Error('The encoder is closed.');
      try {
        if (received !== frames) throw new Error('Incomplete audio input.');
        return stream.finish();
      } finally { close(); }
    }
  };
}
