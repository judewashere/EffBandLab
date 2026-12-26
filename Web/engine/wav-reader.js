// Decode RIFF/WAVE at its source rate, without an AudioContext or resampling.
// PCM in an extensible container is left-aligned, even when fewer bits are valid.
const subtypeSuffix = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
const unknown = 0xffffffff;

function sampleReader(data, format, bits) {
  if (format === 1) {
    switch (bits) {
      case 8: return p => (data.getUint8(p) - 128) / 128;
      case 16: return p => data.getInt16(p, true) / 32768;
      case 24: return p => (data.getUint16(p, true) + data.getInt8(p + 2) * 65536) / 8388608;
      case 32: return p => data.getInt32(p, true) / 2147483648;
    }
  }
  if (format === 3 && (bits === 32 || bits === 64)) {
    return p => {
      const x = bits === 32 ? data.getFloat32(p, true) : data.getFloat64(p, true);
      return Number.isFinite(x) ? Math.max(-64, Math.min(64, x)) : 0;
    };
  }
  throw new Error('Unsupported WAV encoding. Choose PCM or IEEE float.');
}

export function decodeWav(arrayBuffer, maxFrames = 50000000) {
  if (!Number.isSafeInteger(maxFrames) || maxFrames <= 0) throw new RangeError('Invalid WAV frame limit.');
  const limit = Math.min(345600000, maxFrames);
  const data = ArrayBuffer.isView(arrayBuffer)
    ? new DataView(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength)
    : new DataView(arrayBuffer);
  if (data.byteLength > 3 * 1024 ** 3) throw new RangeError('WAV file exceeds the 3 GiB input limit.');
  const u16 = p => data.getUint16(p, true);
  const u32 = p => data.getUint32(p, true);
  const tag = p => String.fromCharCode(data.getUint8(p), data.getUint8(p + 1),
                                      data.getUint8(p + 2), data.getUint8(p + 3));
  if (data.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new Error('Expected a RIFF/WAVE file.');
  const riff = u32(4);
  const end = riff === unknown ? data.byteLength : riff + 8;
  if (end < 12 || end > data.byteLength) throw new Error('Invalid or incomplete WAV file.');

  let read, sampleRate, channels, stride, bytesPerSample, offset, size;
  for (let at = 12; at < end;) {
    if (end - at < 8) throw new Error('Incomplete WAV chunk header.');
    const kind = tag(at);
    let length = u32(at + 4);
    at += 8;
    // Streaming writers can mark both lengths unknown when writing to a pipe.
    if (kind === 'data' && length === unknown && riff === unknown) length = end - at;
    if (length > end - at) throw new Error('Incomplete WAV chunk.');
    if (kind === 'fmt ') {
      if (read || length < 16) throw new Error('Invalid WAV format chunk.');
      let format = u16(at);
      channels = u16(at + 2);
      sampleRate = u32(at + 4);
      stride = u16(at + 12);
      const bits = u16(at + 14);
      if (format === 0xfffe) {
        if (length < 40 || u16(at + 16) < 22 || u16(at + 16) > length - 18 ||
            u16(at + 18) > bits || !subtypeSuffix.every((x, i) => data.getUint8(at + 26 + i) === x))
          throw new Error('Invalid or unsupported extended WAV format.');
        format = u16(at + 24);
      }
      if (channels !== 1 && channels !== 2) throw new Error('Choose a mono or stereo WAV file.');
      if (sampleRate < 8000 || sampleRate > 384000) throw new Error('Unsupported WAV sample rate.');
      read = sampleReader(data, format, bits);
      bytesPerSample = bits / 8;
      if (stride !== bytesPerSample * channels) throw new Error('Invalid WAV block alignment.');
    } else if (kind === 'data') {
      if (offset !== undefined) throw new Error('Multiple WAV data chunks are unsupported.');
      offset = at;
      size = length;
    }
    at += length;
    if ((length & 1) && at < end) ++at;
  }
  if (!read || !size) throw new Error('The WAV file has no audio data.');
  const frames = size / stride;
  if (!Number.isInteger(frames)) throw new Error('Incomplete WAV sample frame.');
  if (frames > limit) throw new RangeError('The WAV file exceeds the frame limit.');

  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (let i = 0, p = offset; i < frames; ++i, p += stride) {
    left[i] = read(p);
    right[i] = channels === 1 ? left[i] : read(p + bytesPerSample);
  }
  return {left, right, sampleRate, channels};
}
