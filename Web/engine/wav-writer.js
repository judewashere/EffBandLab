import { channels } from './runtime.js';

// Same deterministic xorshift64 and TPDF dither as ebl::Dither.
// Use two 32-bit lanes instead of allocating BigInts for every sample.
function ditherGenerator() {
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
  return () => uniform() - uniform();
}

// Shared RIFF prefix for normal exports and blockwise, aligned stems.
export function wavHeader(frames, sampleRate, bits) {
  if (![16, 24, 32].includes(bits)) throw new RangeError('Choose 16, 24 or 32 bits.');
  const rate = Math.round(sampleRate), block = bits / 4;
  const size = frames * block;
  if (!Number.isSafeInteger(frames) || frames < 1 || size > 0xffff0000)
    throw new RangeError('Invalid WAV length.');
  const data = new DataView(new ArrayBuffer(44));
  let at = 0;
  const u16 = value => { data.setUint16(at, value, true); at += 2; };
  const u32 = value => { data.setUint32(at, value, true); at += 4; };
  function tag(text) { for (const c of text) data.setUint8(at++, c.charCodeAt(0)); }
  tag('RIFF'); u32(36 + size); tag('WAVE'); tag('fmt '); u32(16);
  u16(bits === 32 ? 3 : 1); u16(2); u32(rate); u32(rate * block); u16(block); u16(bits);
  tag('data'); u32(size);
  return new Uint8Array(data.buffer);
}

// Stereo RIFF/WAVE, PCM16/24 or float32. No extra dither on float output.
export function writeWav(audio, bits = 24, progress) {
  const {left, right, sampleRate} = channels(audio);
  const header = wavHeader(left.length,sampleRate,bits);
  const data = new DataView(new ArrayBuffer(44 + left.length * bits / 4));
  new Uint8Array(data.buffer).set(header);
  let at = 44;
  const dither = ditherGenerator();
  const scale = bits === 16 ? 32768 : 8388608;
  function sample(x) {
    if (!Number.isFinite(x)) x = 0;
    if (bits === 32) { data.setFloat32(at, x, true); at += 4; return; }
    const q = Math.max(-scale, Math.min(scale - 1, Math.floor(x * scale + 0.5 + dither())));
    data.setUint16(at, q, true);
    at += 2;
    if (bits === 24) data.setUint8(at++, q >> 16);
  }
  for (let begin = 0; begin < left.length; begin += 65536) {
    if (progress) progress(begin / left.length);
    const end = Math.min(left.length, begin + 65536);
    for (let i = begin; i < end; ++i) { sample(left[i]); sample(right[i]); }
  }
  return new Blob([data.buffer], {type: 'audio/wav'});
}
