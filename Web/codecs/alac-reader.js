// Bounded ALAC fallback for single-track M4A files. Unsupported packet types
// or edits are left to a system decoder. No host audio APIs are needed.
import { m4aEditRange } from './m4a-edit.js';

const unsupported = Symbol('unsupported');

function require(ok) {
  if (!ok) throw new Error('Invalid or incomplete ALAC file.');
}
function support(ok) {
  if (!ok) throw unsupported;
}

// Decode one channel in place. Predictor warm-up samples use first differences.
// The remaining samples use an adaptive filter on a moving, DC-free window.
function reconstruct(x, n, width, predictor) {
  const {mode, shift, coeff} = predictor;
  const order = coeff.length, sign = 32 - width;
  function integrate(stop) {
    for (let i = 1; i < stop; ++i) x[i] = ((x[i] + x[i - 1]) << sign) >> sign;
  }
  if (mode === 15) integrate(n);
  if (!order) return;
  if (order === 31) return integrate(n);
  integrate(Math.min(n, order + 1));
  const scale = 1 << shift;
  for (let i = order + 1; i < n; ++i) {
    const base = x[i - order - 1];
    let sum = 0, residual = x[i];
    for (let j = 0; j < order; ++j) sum += Math.imul(x[i - j - 1] - base, coeff[j]);
    const prediction = Math.floor(((sum | 0) + scale / 2) / scale);
    x[i] = ((base + prediction + residual) << sign) >> sign;
    // Adjust the oldest term first, stopping once the quantized correction
    // consumes the error. Coefficients have signed 16-bit wraparound.
    const direction = Math.sign(residual);
    for (let j = order - 1; j >= 0 && direction * residual > 0; --j) {
      const delta = x[i - j - 1] - base;
      const step = direction * Math.sign(delta);
      coeff[j] += step;
      residual -= (order - j) * ((delta * step) >> shift);
    }
  }
}

function compressedPacket(bytes, offset, end, n, lowBits, spec, scratch) {
  const {channels, depth, initial, multiplier, riceLimit} = spec;
  const width = depth - lowBits + channels - 1;
  support(lowBits <= 16 && width > 0 && width <= 32 && riceLimit > 0 && riceLimit <= 24);
  // The packet header occupies 23 or 55 bits. One bit is already buffered.
  let buffered = bytes[offset] & 1, available = 1, at = offset + 1;
  function read(k) {
    if (k > 24) return read(k - 16) * 65536 + read(16);
    while (available < k) {
      require(at < end);
      buffered = (buffered << 8) | bytes[at++];
      available += 8;
    }
    available -= k;
    return (buffered >>> available) & ((1 << k) - 1);
  }
  // This Golomb variant has divisor 2^k - 1. A zero high suffix is one bit
  // shorter. Nine consecutive ones introduce a fixed-width escape code.
  function scalar(k, escapeWidth) {
    let prefix = 0;
    while (prefix < 9 && read(1)) ++prefix;
    if (prefix === 9) return read(escapeWidth);
    if (k === 1) return prefix;
    const upper = read(k - 1);
    return prefix * ((1 << k) - 1) + (upper ? 2 * upper + read(1) - 1 : 0);
  }
  const shift = read(8), weight = read(8);
  support(!weight || shift <= 31);
  const predictors = [];
  for (let ch = 0; ch < channels; ++ch) {
    const mode = read(4), shift = read(4), factor = Math.floor(read(3) * multiplier / 4);
    support((mode === 0 || mode === 15) && shift > 0);
    const coeff = new Int16Array(read(5));
    for (let i = 0; i < coeff.length; ++i) coeff[i] = read(16);
    predictors.push({mode, shift, factor, coeff});
  }
  if (lowBits) for (let i = 0; i < channels * n; ++i) scratch.low[i] = read(lowBits);
  for (let ch = 0; ch < channels; ++ch) {
    const predictor = predictors[ch], x = scratch.pcm[ch];
    let history = initial, adjust = 0, i = 0;
    while (i < n) {
      const k = Math.min(riceLimit, 31 - Math.clz32(3 + (history >>> 9)));
      const code = scalar(k, width), folded = code + adjust;
      x[i++] = (folded >>> 1) ^ -(folded & 1);
      adjust = 0;
      history = code > 65535 ? 65535 :
        history + folded * predictor.factor - Math.floor(history * predictor.factor / 512);
      if (history < 128 && i < n) {
        const runWidth = Math.clz32(history || 1) - 24 + ((history + 16) >>> 6);
        const zeros = scalar(Math.min(riceLimit, runWidth), 16);
        require(zeros <= n - i);
        x.fill(0, i, i + zeros);
        i += zeros;
        adjust = zeros <= 65535 ? 1 : 0;
        history = 0;
      }
    }
    reconstruct(x, n, width, predictor);
  }
  require(read(3) === 7 && at === end && read(available) === 0);
  const [first, second] = scratch.pcm;
  const factor = 2 ** lowBits, divisor = 2 ** shift, limit = 2 ** (depth - 1);
  for (let i = 0; i < n; ++i) {
    let a = first[i], b = channels === 1 ? a : second[i];
    if (channels === 2 && weight) {
      const side = b;
      b = a - Math.floor(side * weight / divisor);
      a = b + side;
    }
    if (lowBits) {
      a = a * factor + scratch.low[i * channels];
      b = b * factor + scratch.low[i * channels + channels - 1];
    }
    require(a >= -limit && a < limit && b >= -limit && b < limit);
    first[i] = a;
    second[i] = b;
  }
}

export function decodePlainAlac(bytes, maxFrames = 50000000, checkpoint) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected M4A bytes.');
  if (!Number.isSafeInteger(maxFrames) || maxFrames <= 0) throw new RangeError('Invalid ALAC frame limit.');
  const limit = Math.min(345600000, maxFrames);
  if (bytes.length < 8) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = p => data.getUint16(p);
  const u32 = p => data.getUint32(p);
  const tag = p => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
  if (tag(4) !== 'ftyp') return null;
  let identified = false, inspected = 0;
  function bounded64(p) {
    support(u32(p) === 0);
    return u32(p + 4);
  }
  function children(parent, skip = 0) {
    const found = new Map();
    let at = parent.start + skip;
    require(at <= parent.end);
    while (at < parent.end) {
      support(++inspected <= 4096);
      require(parent.end - at >= 8);
      const name = tag(at + 4);
      let length = u32(at), header = 8;
      if (length === 1) {
        require(parent.end - at >= 16);
        length = bounded64(at + 8);
        header = 16;
      } else if (!length) length = parent.end - at;
      require(length >= header && length <= parent.end - at);
      if (found.has(name)) {
        if (['trak', 'mdat'].includes(name)) throw unsupported;
        require(!['moov', 'mdia', 'minf', 'stbl', 'stsd', 'alac', 'stts', 'stsz', 'stsc',
                   'stco', 'co64', 'mdhd', 'elst', 'edts'].includes(name));
      }
      found.set(name, {start: at + header, end: at + length});
      at += length;
    }
    return found;
  }
  function box(group, name, minimum = 0) {
    const item = group.get(name);
    require(item && item.end - item.start >= minimum);
    return item;
  }
  function table(group, name, stride) {
    const {start, end} = box(group, name, 8);
    support(u32(start) === 0);
    const n = u32(start + 4);
    require(n && n * stride === end - start - 8);
    return {at: start + 8, n};
  }
  try {
    const root = children({start: 0, end: bytes.length});
    support(!root.has('moof') && root.has('moov'));
    const movie = children(root.get('moov'));
    support(movie.has('trak'));
    const track = children(movie.get('trak'));
    const media = children(box(track, 'mdia'));
    const info = children(box(media, 'minf'));
    const tables = children(box(info, 'stbl'));
    const descriptions = box(tables, 'stsd', 8);
    support(u32(descriptions.start + 4) === 1);
    const entries = children(descriptions, 8);
    support(entries.size === 1 && entries.has('alac'));
    identified = true;
    const entry = box(entries, 'alac', 28);
    support(u16(entry.start + 8) === 0);
    const config = box(children(entry, 28), 'alac', 28).start;
    const block = u32(config + 4), depth = bytes[config + 9];
    const channels = bytes[config + 13], sampleRate = u32(config + 24);
    const spec = {channels, depth, multiplier: bytes[config + 10],
                  initial: bytes[config + 11], riceLimit: bytes[config + 12]};
    support(bytes[config + 8] === 0 && [16, 24, 32].includes(depth));
    support(channels === 1 || channels === 2);
    require(block > 0 && block <= 65536 && sampleRate >= 8000 && sampleRate <= 384000);
    require(u16(entry.start + 16) === channels);
    const mdhd = box(media, 'mdhd', 20).start;
    support(bytes[mdhd] === 0 && u32(mdhd + 12) === sampleRate);
    const mediaFrames = u32(mdhd + 16);
    let lead = 0, frames = mediaFrames;
    if (track.has('edts')) {
      const edits = box(children(track.get('edts')), 'elst', 8);
      const p = edits.start, version = bytes[p];
      support(version <= 1 && u32(p + 4) === 1);
      require(edits.end - p === (version ? 28 : 20));
      support(u32(p + (version ? 24 : 16)) === 65536);
      const mvhd = box(movie, 'mvhd', 16);
      support(bytes[mvhd.start] <= 1);
      const clock = mvhd.start + (bytes[mvhd.start] ? 20 : 12);
      require(clock + 4 <= mvhd.end);
      const range = m4aEditRange(mediaFrames, sampleRate, u32(clock),
        version ? bounded64(p + 16) : u32(p + 12), version ? bounded64(p + 8) : u32(p + 8));
      support(range);
      ({lead, frames} = range);
    }
    if (frames > limit) throw new RangeError('The ALAC file exceeds the frame limit.');
    const mdat = box(root, 'mdat');
    const sizes = box(tables, 'stsz', 12);
    const fixed = u32(sizes.start + 4), count = u32(sizes.start + 8);
    require(count > 0 && count <= (mdat.end - mdat.start) / 4);
    require(sizes.end - sizes.start === 12 + (fixed ? 0 : count * 4));
    const timing = table(tables, 'stts', 8);
    const runs = table(tables, 'stsc', 12);
    const wide = tables.has('co64');
    require(!(wide && tables.has('stco')));
    const chunks = table(tables, wide ? 'co64' : 'stco', wide ? 8 : 4);
    require(runs.n <= chunks.n && chunks.n <= count && timing.n <= count);
    require(u32(runs.at) === 1);
    let timedFrames = 0, packets = 0;
    for (let i = 0; i < timing.n; ++i) {
      const n = u32(timing.at + 8 * i), duration = u32(timing.at + 8 * i + 4);
      require(n && n <= count - packets && duration > 0 && duration <= block);
      packets += n;
      timedFrames += n * duration;
      require(timedFrames <= mediaFrames);
    }
    require(packets === count && timedFrames === mediaFrames);

    const width = depth / 8;
    function sample(p) {
      // PCM starts in the last bit of the current byte. Align the sign bit
      // with bit 31 and scale the resulting left-justified integer to float.
      const value = u32(p) << 7;
      if (depth === 24) return (value >> 8) / 8388608;
      if (depth === 16) return (value >> 16) / 32768;
      return (value | (bytes[p + 4] >>> 1)) / 2147483648;
    }
    let compressed = false, scratch, left, right;
    const scale = 2 ** (depth - 1);
    // For compressed packets, grow only with verified data. A forged duration
    // cannot allocate a whole track from a small, invalid first packet.
    function reserve(required) {
      if (left && left.length >= required) return;
      const capacity = compressed ? Math.min(frames, Math.max(required, 65536, 2 * (left?.length || 0))) : frames;
      const l = new Float32Array(capacity), r = new Float32Array(capacity);
      if (left) { l.set(left); r.set(right); }
      left = l;
      right = r;
    }
    // Validate tables and actual packet lengths before decoding. A second
    // pass unpacks the samples without building a per-packet offset array.
    function walk(decode) {
      let run = 0, time = 0, remaining = 0, expected = 0;
      let packet = 0, frame = 0, end = mdat.start;
      for (let i = 0; i < chunks.n; ++i) {
        if (run + 1 < runs.n && u32(runs.at + (run + 1) * 12) === i + 1) ++run;
        const perChunk = u32(runs.at + run * 12 + 4);
        require(perChunk && perChunk <= count - packet && u32(runs.at + run * 12 + 8) === 1);
        let start = wide ? bounded64(chunks.at + i * 8) : u32(chunks.at + i * 4);
        require(start >= end && start < mdat.end);
        for (let j = 0; j < perChunk; ++j, ++packet) {
          if (checkpoint && !(packet % 16) &&
              checkpoint((decode ? .1 : 0) + (decode ? .9 : .1) * packet / count) === false) {
            const error = new Error('Apple Lossless import cancelled.');
            error.name = 'AbortError';
            throw error;
          }
          const size = fixed || u32(sizes.start + 12 + packet * 4);
          require(size >= 4 && size <= mdat.end - start && size <= 1024 * 1024);
          end = start + size;
          const flags = bytes[start + 2];
          support((bytes[start] >>> 5) === channels - 1);
          require(!(bytes[start] & 1) && !bytes[start + 1] && !(flags & 0xe0));
          const partial = !!(flags & 16);
          require(!partial || size >= 8);
          const n = partial ? (flags & 1) * 2147483648 + (u32(start + 3) >>> 1) : block;
          if (!remaining) {
            require(time < timing.n);
            remaining = u32(timing.at + 8 * time);
            expected = u32(timing.at + 8 * time + 4);
            ++time;
          }
          --remaining;
          require(n === expected);
          // Keep the packet-local predictor intact. Only publish samples
          // inside the selected presentation interval, even at a block edge.
          const out = frame - lead;
          const first = Math.max(0, -out), last = Math.min(n, frames - out);
          let p = start + (partial ? 6 : 2);
          if (flags & 2) {
            support(!(flags & 12));
            require(size === (partial ? 8 : 4) + n * channels * width);
            require((bytes[end - 2] & 1) && bytes[end - 1] === 0xc0);
            if (decode && first < last) {
              reserve(out + last);
              p += first * width * channels;
              for (let k = first; k < last; ++k) {
                left[out + k] = sample(p);
                right[out + k] = channels === 1 ? left[out + k] : sample(p + width);
                p += width * channels;
              }
            }
          } else {
            compressed = true;
            if (decode && first < last) {
              compressedPacket(bytes, p, end, n, (flags & 12) * 2, spec, scratch);
              reserve(out + last);
              for (let k = first; k < last; ++k) {
                left[out + k] = scratch.pcm[0][k] / scale;
                right[out + k] = scratch.pcm[1][k] / scale;
              }
            }
          }
          frame += n;
          start = end;
        }
      }
      require(run + 1 === runs.n && packet === count && frame === mediaFrames);
    }
    walk(false);
    if (compressed) scratch = {
      pcm: [new Int32Array(block), new Int32Array(block)], low: new Uint16Array(block * channels)
    };
    walk(true);
    return {left, right, sampleRate, channels};
  } catch (error) {
    if (error === unsupported || !identified) return null;
    throw error;
  }
}
