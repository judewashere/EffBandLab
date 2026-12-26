// Bounded metadata inspection to preserve the source rate in Web Audio.
// Decoders vary in whether they apply a gapless edit. Only trim when the
// returned buffer has a known, unambiguous packet-aligned length.
import { m4aEditRange } from '../codecs/m4a-edit.js';

const fourCC = (bytes, i) => String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]);
const validRate = rate => Number.isInteger(rate) && rate >= 8000 && rate <= 384000;

function validMp3Tag(bytes, offset, tag) {
  // Some Lavc writers pad the shorter mono side information to the stereo
  // tag width for this CRC. The covered input never exceeds one header.
  const end = tag + 34, expected = bytes[end] * 256 + bytes[end + 1];
  let crc = 0;
  for (let i = offset; i < Math.max(end, offset + 190); ++i) {
    if (i === end && (crc === expected || fourCC(bytes, tag) !== 'Lavc')) return crc === expected;
    if (i < end) crc ^= bytes[i];
    for (let bit = 0; bit < 8; ++bit) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
  }
  return crc === expected;
}

function mp3Info(bytes, view) {
  let start = 0;
  for (let tag = 0; tag < 8 && start + 10 <= bytes.length && fourCC(bytes, start).startsWith('ID3'); ++tag) {
    const flags = bytes[start + 5], version = bytes[start + 3];
    let length = 0;
    for (let j = 6; j <= 9; ++j) {
      const b = bytes[start + j];
      if (b >= 128) return null;
      length = length * 128 + b;
    }
    start += 10 + length + (version === 4 && flags & 0x10 ? 10 : 0);
  }
  for (let i = start; i + 4 <= Math.min(bytes.length, start + 65536); ++i) {
    if (bytes[i] !== 255 || (bytes[i + 1] & 0xe6) !== 0xe2) continue;
    const version = (bytes[i + 1] >> 3) & 3;
    const index = (bytes[i + 2] >> 2) & 3, bitrate = bytes[i + 2] >> 4;
    if (version === 1 || index === 3 || bitrate === 15 || bitrate === 0) continue;
    const mpeg1 = version === 3;
    const sampleRate = [44100, 48000, 32000][index] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const channels = (bytes[i + 3] & 0xc0) === 0xc0 ? 1 : 2;
    const speeds = mpeg1 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
      [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
    const packet = mpeg1 ? 1152 : 576;
    const nextFrame = p => p + Math.floor(packet * 125 * speeds[bytes[p + 2] >> 4] / sampleRate) +
      ((bytes[p + 2] >> 1) & 1);
    const end = nextFrame(i);
    if (end > bytes.length) continue;
    if (end + 4 <= bytes.length && (bytes[end] !== 255 || (bytes[end + 1] & 0xfe) !== (bytes[i + 1] & 0xfe) ||
        ((bytes[end + 2] >> 2) & 3) !== index) && !fourCC(bytes, end).startsWith('TAG')) continue;
    const info = {codec: 'mp3', sampleRate, channels, packet};
    const side = mpeg1 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
    let at = i + 4 + side;
    const hasTag = pos => ['Xing', 'Info'].includes(fourCC(bytes, pos));
    if (!hasTag(at) && !(bytes[i + 1] & 1)) at += 2;
    if (at + 12 > end || !hasTag(at)) return info;
    const flags = view.getUint32(at + 4);
    if (!(flags & 1) || flags > 15) return info;
    const blocks = view.getUint32(at + 8);
    const declared = flags & 2 && at + 16 <= end ? view.getUint32(at + 12) : 0;
    at += 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    if (at + 36 > end || !['LAME', 'Lavc', 'Lavf'].includes(fourCC(bytes, at)) ||
        !validMp3Tag(bytes, i, at)) return info;
    const byteCount = view.getUint32(at + 28);
    if (byteCount <= end - i || (declared && byteCount !== declared)) return info;
    const trailing = bytes.length - i - byteCount;
    if (trailing > 0 && (trailing !== 128 || !fourCC(bytes, i + byteCount).startsWith('TAG'))) return info;
    if (byteCount > bytes.length - i && blocks) {
      // Some decoders silently accept a truncated MP3 prefix. Reject a
      // shortfall only when the byte and packet counts both confirm it.
      let p = end, count = 0;
      while (p + 4 <= bytes.length && count < blocks && bytes[p] === 255 &&
             (bytes[p + 1] & 0xfe) === (bytes[i + 1] & 0xfe) &&
             ((bytes[p + 2] >> 2) & 3) === index && speeds[bytes[p + 2] >> 4]) {
        p = nextFrame(p);
        if (p > bytes.length) break;
        ++count;
      }
      if (count < blocks && p + 4 > bytes.length)
        throw new Error('This MP3 is incomplete. Choose a complete local copy.');
      return info;
    }
    const delay = (bytes[at + 21] << 4) | (bytes[at + 22] >> 4);
    const padding = ((bytes[at + 22] & 15) << 8) | bytes[at + 23];
    const raw = blocks * packet;
    if (raw <= delay + padding || (!delay && !padding) || delay === 4095 || padding === 4095) return info;
    // 529 synthesis samples are included in normal MPEG decoder output.
    return {...info, raw, frames: raw - delay - padding, lead: delay + Math.min(529, padding)};
  }
  return null;
}

function movieInfo(bytes, view) {
  const u32 = at => view.getUint32(at);
  const u64 = at => u32(at) * 4294967296 + u32(at + 4);
  // Skip mdat and artwork by their byte extents. No allocation follows a box
  // count or length from the file. Traverse only known, fixed-depth parents.
  let budget = 16384;
  function* boxes(start, end) {
    for (let at = start; at + 8 <= end && --budget >= 0;) {
      let size = u32(at), header = 8;
      const type = fourCC(bytes, at + 4);
      if (size === 1) {
        if (at + 16 > end) return;
        size = u64(at + 8);
        header = 16;
      } else if (!size) size = end - at;
      if (!Number.isSafeInteger(size) || size < header || size > end - at) {
        if (start === 0 && ['moov', 'mdat', 'ftyp'].includes(type))
          throw new Error('This M4A is incomplete. Choose a complete local copy.');
        return;
      }
      yield {type, start: at + header, end: at + size};
      at += size;
    }
  }
  function child(parent, type, skip = 0) {
    if (parent) for (const b of boxes(parent.start + skip, parent.end)) if (b.type === type) return b;
  }
  function timing(box) {
    if (!box) return;
    const version = bytes[box.start];
    const at = box.start + (version === 1 ? 20 : 12);
    if (version > 1 || at + (version ? 12 : 8) > box.end) return;
    return {scale: u32(at), duration: version ? u64(at + 4) : u32(at + 4)};
  }
  let movie, audioData = false;
  for (const box of boxes(0, bytes.length)) {
    if (box.type === 'moov') movie = box;
    if (box.type === 'mdat' && box.end > box.start) audioData = true;
  }
  if (fourCC(bytes, 4) === 'ftyp' && (!movie || !audioData) && budget > 0)
    throw new Error('This M4A is incomplete. Choose a complete local copy.');
  if (!movie) return null;
  const header = timing(child(movie, 'mvhd'));
  for (const track of boxes(movie.start, movie.end)) {
    if (track.type !== 'trak') continue;
    const media = child(track, 'mdia'), handler = child(media, 'hdlr');
    if (!handler || handler.start + 12 > handler.end || fourCC(bytes, handler.start + 8) !== 'soun') continue;
    const stamp = timing(child(media, 'mdhd'));
    const table = child(child(media, 'minf'), 'stbl'), desc = child(table, 'stsd');
    const entry = child(desc, 'mp4a', 8) || child(desc, 'alac', 8);
    if (!entry || entry.start + 28 > entry.end) continue;
    const codec = entry.type === 'alac' ? 'alac' : 'aac';
    const legacyRate = u32(entry.start + 24) / 65536;
    const sampleRate = validRate(stamp?.scale) && (stamp.scale === legacyRate || !validRate(legacyRate) ||
      [2, 4, 8].includes(stamp.scale / legacyRate)) ? stamp.scale : legacyRate;
    if (!validRate(sampleRate)) continue;
    const info = {codec, sampleRate};
    if (!stamp || stamp.scale !== sampleRate || !Number.isSafeInteger(stamp.duration) || !stamp.duration ||
        stamp.duration >= 0xffffffff) return info;
    let frames = stamp.duration, lead = 0;
    const edit = child(child(track, 'edts'), 'elst');
    if (edit) {
      const p = edit.start, v = bytes[p];
      if (!header?.scale || v > 1 || p + (v ? 28 : 20) > edit.end || u32(p + 4) !== 1) return info;
      const duration = v ? u64(p + 8) : u32(p + 8);
      lead = v ? u64(p + 16) : u32(p + 12);
      if (u32(p + (v ? 24 : 16)) !== 65536) return info;
      const range = m4aEditRange(stamp.duration, sampleRate, header.scale, lead, duration);
      if (!range) return info;
      frames = range.frames;
    }
    if (codec === 'alac') return {...info, frames, lead, raw: stamp.duration, mediaFrames: stamp.duration};
    const sizes = child(table, 'stsz');
    const raw = sizes && sizes.start + 12 <= sizes.end ? u32(sizes.start + 8) * 1024 : 0;
    if (raw < stamp.duration || raw - stamp.duration >= 1024) return info;
    return {...info, frames, lead, raw, mediaFrames: stamp.duration, packet: 1024};
  }
  return null;
}

export function mediaInfo(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(fourCC(bytes, 4)))
    return movieInfo(bytes, view);
  return mp3Info(bytes, view);
}

export function playbackRange(info, length, rate) {
  const whole = {start: 0, end: length};
  if (!info?.frames || rate !== info.sampleRate || length <= info.frames) return whole;
  const {codec, frames, raw, packet, lead, mediaFrames} = info;
  let start;
  if (length === raw) start = lead;
  else if (codec === 'mp3' && length === raw + packet) start = packet + lead;
  else if (length === raw - lead) start = 0;
  else if (length === mediaFrames) start = lead;
  else if (mediaFrames && length === mediaFrames - lead) start = 0;
  else if (length === frames + lead) start = lead;
  else return whole;
  return {start, end: start + frames};
}
