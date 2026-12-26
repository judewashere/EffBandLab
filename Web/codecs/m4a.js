// Single-track ISO base media audio. All presentation times are sample counts,
// including the edit which removes the AAC priming packet. One contiguous
// mdat keeps the chunk offset table constant in size regardless of track length.
const u16 = x => Uint8Array.of(x >>> 8, x);
const u32 = x => Uint8Array.of(x >>> 24, x >>> 16, x >>> 8, x);
const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0));
const zeros = n => new Uint8Array(n);
function join(...parts) {
  const out = zeros(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
function box(name, ...parts) {
  const size = parts.reduce((n, part) => n + part.length, 8);
  return join(u32(size), ascii(name), ...parts);
}
const full = (name, ...parts) => box(name, u32(0), ...parts);
const matrix = join(u32(65536), zeros(12), u32(65536), zeros(12), u32(0x40000000));
const ftyp = box('ftyp', ascii('M4A '), u32(512), ascii('M4A isomiso2'));

function description(rate, config, average) {
  let extension;
  if (config) {
    // MPEG-4 ES_Descriptor, DecoderConfigDescriptor with AudioSpecificConfig,
    // then SLConfigDescriptor. Each descriptor fits a single size byte.
    const descriptor = (tag, bytes) => join(Uint8Array.of(tag, bytes.length), bytes);
    const decoder = descriptor(4, join(Uint8Array.of(0x40, 0x15), zeros(3),
      u32(Math.max(256000, average)), u32(average), descriptor(5, config)));
    extension = full('esds', descriptor(3, join(u16(1), zeros(1), decoder, descriptor(6, Uint8Array.of(2)))));
  } else {
    // ALACSpecificConfig. Packets reconstruct signed 24-bit stereo PCM.
    extension = full('alac', u32(4096), Uint8Array.of(0, 24, 40, 10, 14, 2),
                     u16(0), u32(4096 * 6 + 4), u32(average), u32(rate));
  }
  // The actual rate is present in mdhd and the codec configuration. High
  // rates use a power-of-two submultiple in the legacy 16.16 entry field.
  let entryRate = rate;
  while (entryRate > 65535) entryRate /= 2;
  const entry = box(config ? 'mp4a' : 'alac', zeros(6), u16(1), zeros(8),
                    u16(2), u16(config ? 16 : 24), zeros(4), u32(entryRate * 65536), extension);
  return full('stsd', u32(1), entry);
}

function tables(rate, frames, config, lengths, size) {
  const count = lengths.length, packet = config ? 1024 : 4096;
  const tail = frames % packet;
  // Use the fixed-size representation for uniform packets. In particular a
  // one-sample ALAC file with a zero default size is misread by some demuxers.
  const fixed = lengths.every(n => n === lengths[0]) ? lengths[0] : 0;
  const sizes = zeros(fixed ? 0 : 4 * count), view = new DataView(sizes.buffer);
  if (!fixed) for (let i = 0; i < count; ++i) view.setUint32(4 * i, lengths[i]);
  const timeToSample = tail
    ? join(u32(2), u32(count - 1), u32(packet), u32(1), u32(tail))
    : join(u32(1), u32(count), u32(packet));
  // A single partial ALAC packet has no preceding whole packets.
  const stts = full('stts', count === 1 && tail ? join(u32(1), u32(1), u32(tail)) : timeToSample);
  const roll = config ? join(
    box('sgpd', u32(0x01000000), ascii('roll'), u32(2), u32(1), u16(-1)),
    full('sbgp', ascii('roll'), u32(1), u32(count), u32(1))) : zeros(0);
  const average = Math.round(size * 8 * rate / (frames + (config ? 1024 : 0)));
  return box('stbl', description(rate, config, average), stts,
             full('stsc', u32(1), u32(1), u32(count), u32(1)),
             full('stsz', u32(fixed), u32(count), sizes),
             full('stco', u32(1), u32(ftyp.length + 8)), roll);
}

function movie(rate, frames, config, lengths, size) {
  const delay = config ? 1024 : 0;
  const mvhd = full('mvhd', zeros(8), u32(rate), u32(frames), u32(65536), u16(256),
                    zeros(10), matrix, zeros(24), u32(2));
  const tkhd = box('tkhd', u32(3), zeros(8), u32(1), u32(0), u32(frames), zeros(12),
                   u16(256), u16(0), matrix, zeros(8));
  const edits = box('edts', full('elst', u32(1), u32(frames), u32(delay), u32(65536)));
  const mdhd = full('mdhd', zeros(8), u32(rate), u32(frames + delay), u16(0x55c4), u16(0));
  const hdlr = full('hdlr', u32(0), ascii('soun'), zeros(12), ascii('Audio\0'));
  const dinf = box('dinf', full('dref', u32(1), box('url ', u32(1))));
  const minf = box('minf', full('smhd', u32(0)), dinf, tables(rate, frames, config, lengths, size));
  return box('moov', mvhd, box('trak', tkhd, edits, box('mdia', mdhd, hdlr, minf)));
}

function container(rate, frames, config, lengths, size) {
  const moov = movie(rate, frames, config, lengths, size);
  const prefix = join(ftyp, u32(8 + size), ascii('mdat'));
  const bytes = zeros(prefix.length + size + moov.length);
  bytes.set(prefix);
  bytes.set(moov, prefix.length + size);
  return {bytes, payload: bytes.subarray(prefix.length, prefix.length + size)};
}

export function aacFile(rate, frames, config, packets) {
  if (packets.length !== 1 + Math.ceil(frames / 1024)) throw new Error('Incomplete AAC stream.');
  const lengths = packets.map(p => p.length);
  const size = lengths.reduce((total, n) => total + n, 0);
  const {bytes, payload} = container(rate, frames, config, lengths, size);
  let at = 0;
  for (const packet of packets) { payload.set(packet, at); at += packet.length; }
  return bytes;
}

// Estimate the residual widths of independent stereo versus reversible
// mid/side, each with direct or first-difference samples. The estimate only
// picks a candidate. The final packet must actually beat its escape size.
function chooseCoding(pcm, n) {
  const cost = new Int32Array(8), observations = Math.ceil(n / 8);
  function measure(slot, value, previous) {
    cost[slot] += 32 - Math.clz32(Math.abs(value));
    cost[slot + 1] += 32 - Math.clz32(Math.abs(value - previous));
  }
  for (let i = 0; i < n * 2; i += 16) {
    const l = pcm[i], r = pcm[i + 1], a = i ? pcm[i - 2] : 0, b = i ? pcm[i - 1] : 0;
    measure(0, l, a);
    measure(2, r, b);
    measure(4, (l + r) >> 1, (a + b) >> 1);
    measure(6, l - r, a - b);
  }
  const best = i => Math.min(cost[i], cost[i + 1]);
  const midSide = best(4) + best(6) < best(0) + best(2);
  const k = midSide ? 4 : 0;
  // Store low bytes separately when high-amplitude residuals would cause
  // frequent Golomb escapes. Quiet blocks benefit from coding all 24 bits.
  const low = best(k) + best(k + 2) > 19 * observations &&
              Math.min(best(k), best(k + 2)) > 4 * observations ? 8 : 0;
  return {midSide, low, delta: [cost[k + 1] < cost[k], cost[k + 3] < cost[k + 2]]};
}

function compressAlac(pcm, n, scratch, scratchPcm, budget) {
  if (n < 16) return 0;
  const {midSide, low, delta} = chooseCoding(pcm, n);
  const width = 25 - low;
  let accumulator = 0, pending = 0, at = 0;
  // A call appends at most 25 bits to at most 7 outstanding bits.
  function put(length, value) {
    accumulator = (accumulator << length) | value;
    pending += length;
    while (pending >= 8) {
      pending -= 8;
      scratch[at++] = accumulator >>> pending;
    }
  }
  function scalar(value, k, escapeWidth) {
    const span = (1 << k) - 1, prefix = Math.floor(value / span);
    if (prefix >= 9) {
      put(9, 511);
      put(escapeWidth, value);
      return;
    }
    put(prefix + 1, (2 << prefix) - 2);
    if (k !== 1) {
      const rest = value - prefix * span;
      if (rest) put(k, rest + 1);
      else put(k - 1, 0);
    }
  }
  put(23, 0x100000 | (n === 4096 ? 0 : 8) | (low ? 2 : 0));
  if (n !== 4096) { put(16, 0); put(16, n); }
  put(16, midSide ? 257 : 0);
  // Predictor mode 15 integrates first differences before the zero-order
  // filter. Both modes use history multiplier 4 and quantization shift 9.
  for (let c = 0; c < 2; ++c) put(16, (delta[c] ? 0xf000 : 0) | 0x980);
  for (let i = 0; i < n; ++i) {
    const l = pcm[i * 2], r = pcm[i * 2 + 1], a = l >> low, b = r >> low;
    if (low) put(16, ((l & 255) << 8) | (r & 255));
    scratchPcm[i] = midSide ? (a + b) >> 1 : a;
    scratchPcm[n + i] = midSide ? a - b : b;
  }
  for (let c = 0; c < 2; ++c) {
    const begin = c * n, end = begin + n;
    const shift = 32 - width;
    if (delta[c]) {
      for (let j = end - 1; j > begin; --j)
        scratchPcm[j] = ((scratchPcm[j] - scratchPcm[j - 1]) << shift) >> shift;
    }
    let history = 10, correction = 0, i = begin;
    while (i < end) {
      if (at >= budget - 1) return 0;
      const sample = scratchPcm[i++];
      const folded = (sample << 1) ^ (sample >> 31);
      // Older and newer ALAC decoders disagree on this clamp boundary.
      if (correction && folded === 65536) return 0;
      const k = Math.min(14, 31 - Math.clz32(3 + (history >>> 9)));
      scalar(folded - correction, k, width);
      correction = 0;
      history = folded > 65535 ? 65535 : history + 40 * folded - ((40 * history) >>> 9);
      if (history < 128 && i < end) {
        const start = i;
        while (i < end && !scratchPcm[i]) ++i;
        const runWidth = Math.clz32(history || 1) - 24 + ((history + 16) >>> 6);
        scalar(i - start, runWidth, 16);
        history = 0;
        correction = 1;
      }
    }
  }
  put(3, 7);
  if (pending) put(8 - pending, 0);
  return at < budget ? at : 0;
}

export function alacFile(rate, frames) {
  const count = Math.ceil(frames / 4096), lengths = new Uint32Array(count);
  const maxPayload = 6 * frames + 4 * count + (frames % 4096 ? 4 : 0);
  const prefix = ftyp.length + 8;
  // Bounded scratch plus one worst-case output buffer. The final sample table
  // has at most four bytes per packet in addition to the constant metadata.
  const bytes = zeros(prefix + maxPayload + 1024 + count * 4);
  const payload = bytes.subarray(prefix, prefix + maxPayload);
  const scratch = zeros(4096 * 6 + 24), scratchPcm = new Int32Array(8192);
  let at = 0, index = 0;
  return {
    packet(pcm, n) {
      const budget = n * 6 + (n === 4096 ? 4 : 8);
      const compressed = compressAlac(pcm, n, scratch, scratchPcm, budget);
      lengths[index++] = compressed || budget;
      if (compressed) {
        payload.set(scratch.subarray(0, compressed), at);
        at += compressed;
        return;
      }
      // CPE, tag 0, 12 reserved zero bits, explicit length for the short
      // terminal block, zero shifted bytes and the uncompressed escape bit.
      payload[at++] = 0x20;
      payload[at++] = 0;
      payload[at] = n === 4096 ? 2 : 0x12;
      if (n !== 4096) {
        payload.set(u32(n * 2), at + 1);
        at += 4;
      }
      // The first sample starts at bit 23 (55 when length is present).
      for (let i = 0; i < n * 2; ++i) {
        const q = pcm[i];
        payload[at] |= (q >>> 23) & 1;
        payload[++at] = q >>> 15;
        payload[++at] = q >>> 7;
        payload[++at] = q << 1;
      }
      payload[at++] |= 1;
      payload[at++] = 0xc0; // ID_END and zero alignment bits
    },
    finish() {
      if (index !== count || at > maxPayload) throw new Error('Incomplete ALAC stream.');
      const moov = movie(rate, frames, null, lengths, at);
      bytes.set(ftyp);
      bytes.set(u32(at + 8), ftyp.length);
      bytes.set(ascii('mdat'), ftyp.length + 4);
      bytes.set(moov, prefix + at);
      const size = prefix + at + moov.length;
      if (bytes.buffer.transferToFixedLength)
        return new Uint8Array(bytes.buffer.transferToFixedLength(size));
      return bytes.slice(0, size);
    }
  };
}
