// AIFF and uncompressed AIFF-C. Chunk headers always use big-endian byte
// order, including when "sowt" selects little-endian PCM in the sound data.
function sourceRate(data, p) {
  // The 80-bit extended format has a sign, a biased exponent and an explicit
  // integer bit. Validate before converting the significand to a JS Number.
  const exponent = data.getUint16(p) - 16383;
  const hi = data.getUint32(p + 2), lo = data.getUint32(p + 6);
  if (exponent < 12 || exponent > 18 || hi < 0x80000000)
    throw new Error('Invalid or unsupported AIFF sample rate.');
  // Compare both halves before rounding to a double at either boundary.
  const scale = 2 ** (31 - exponent);
  if (hi < 8000 * scale || hi > 384000 * scale || (hi === 384000 * scale && lo !== 0))
    throw new Error('Unsupported AIFF sample rate.');
  return (hi + lo / 4294967296) / scale;
}

function sampleReader(data, code, bits) {
  if (code === 'fl32' || code === 'FL32' || code === 'fl64' || code === 'FL64') {
    if (bits !== Number(code.slice(2))) throw new Error('Invalid AIFF-C floating-point width.');
    return p => {
      const x = bits === 32 ? data.getFloat32(p) : data.getFloat64(p);
      return Number.isFinite(x) ? Math.max(-64, Math.min(64, x)) : 0;
    };
  }
  if (code === 'raw ' && bits === 8) return p => (data.getUint8(p) - 128) / 128;
  if (!['NONE', 'twos', 'sowt', 'in24', 'in32'].includes(code))
    throw new Error('Unsupported AIFF-C encoding. Choose uncompressed PCM or IEEE float.');
  if (bits < 1 || bits > 32 || (code === 'in24' && bits !== 24) || (code === 'in32' && bits !== 32))
    throw new Error('Invalid AIFF sample width.');

  // Integer samples are signed and left-aligned in a whole number of bytes.
  const little = code === 'sowt';
  if (bits <= 8) return p => data.getInt8(p) / 128;
  if (bits <= 16) return p => data.getInt16(p, little) / 32768;
  if (bits <= 24) {
    if (little) return p => (data.getInt8(p + 2) * 65536 + data.getUint16(p, true)) / 8388608;
    return p => (data.getInt8(p) * 65536 + data.getUint16(p + 1)) / 8388608;
  }
  return p => data.getInt32(p, little) / 2147483648;
}

export function decodeAiff(arrayBuffer, maxFrames = 50000000) {
  if (!Number.isSafeInteger(maxFrames) || maxFrames <= 0) throw new RangeError('Invalid AIFF frame limit.');
  const limit = Math.min(345600000, maxFrames);
  const data = ArrayBuffer.isView(arrayBuffer)
    ? new DataView(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength)
    : new DataView(arrayBuffer);
  if (data.byteLength > 3 * 1024 ** 3) throw new RangeError('AIFF file exceeds the 3 GiB input limit.');
  const tag = p => String.fromCharCode(data.getUint8(p), data.getUint8(p + 1),
                                      data.getUint8(p + 2), data.getUint8(p + 3));
  if (data.byteLength < 12 || tag(0) !== 'FORM' || !['AIFF', 'AIFC'].includes(tag(8)))
    throw new Error('Expected an AIFF or AIFF-C file.');
  const aifc = tag(8) === 'AIFC';
  const end = data.getUint32(4) + 8;
  if (end < 12 || end > data.byteLength) throw new Error('Invalid or incomplete AIFF file.');

  let read, sampleRate, channels, frames, width, offset, size, blockSize;
  for (let at = 12; at < end;) {
    if (end - at < 8) throw new Error('Incomplete AIFF chunk header.');
    const kind = tag(at);
    const length = data.getUint32(at + 4);
    at += 8;
    if (length > end - at) throw new Error('Incomplete AIFF chunk.');
    if (kind === 'COMM') {
      if (read || length < (aifc ? 22 : 18)) throw new Error('Invalid AIFF common chunk.');
      channels = data.getUint16(at);
      frames = data.getUint32(at + 2);
      const bits = data.getUint16(at + 6);
      sampleRate = sourceRate(data, at + 8);
      if (channels !== 1 && channels !== 2) throw new Error('Choose a mono or stereo AIFF file.');
      if (!frames) throw new Error('The AIFF file contains no samples.');
      if (frames > limit) throw new RangeError('The AIFF file exceeds the frame limit.');
      // Some tools omit the optional description after the four-byte codec ID.
      if (aifc && length > 22 && data.getUint8(at + 22) > length - 23)
        throw new Error('Incomplete AIFF-C encoding description.');
      read = sampleReader(data, aifc ? tag(at + 18) : 'NONE', bits);
      width = Math.ceil(bits / 8);
    } else if (kind === 'SSND') {
      if (offset !== undefined || length < 8) throw new Error('Invalid AIFF sound data chunk.');
      const skip = data.getUint32(at);
      blockSize = data.getUint32(at + 4);
      if (skip > length - 8) throw new Error('Invalid AIFF sound data offset.');
      offset = at + 8 + skip;
      size = length - 8 - skip;
    } else if (aifc && kind === 'FVER' && (length !== 4 || data.getUint32(at) !== 0xa2805140)) {
      throw new Error('Unsupported AIFF-C version.');
    }
    at += length;
    if ((length & 1) && at < end) ++at;
  }
  if (!read || !size) throw new Error('The AIFF file has no audio data.');
  const stride = channels * width;
  // An aligned SSND can end with unused bytes in its final disk block.
  const extra = size - frames * stride;
  if (extra < 0 || extra >= Math.max(1, blockSize))
    throw new Error('AIFF sound data does not match the declared frame count.');

  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (let i = 0, p = offset; i < frames; ++i, p += stride) {
    left[i] = read(p);
    right[i] = channels === 1 ? left[i] : read(p + width);
  }
  return {left, right, sampleRate, channels};
}
