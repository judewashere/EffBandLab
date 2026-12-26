// Supply the *decoder* part of Web Audio in a headless test using an
// independent, real codec implementation. No speakers or microphones used.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mediaInfo} from '../engine/media-info.js';

export function decoded(input, requestedRate) {
  const dir = mkdtempSync(join(tmpdir(), 'effbandlab-import-'));
  try {
    const path = join(dir, 'audio');
    writeFileSync(path, new Uint8Array(input));
    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_streams', '-select_streams', 'a:0', '-of', 'json', path
    ], {stdio: ['ignore', 'pipe', 'pipe']}));
    const stream = probe.streams[0];
    const sampleRate = requestedRate || +stream.sample_rate;
    const bytes = execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-xerror',
      '-threads', '1', '-i', path, '-map', '0:a:0', '-ar', String(sampleRate), '-c:a', 'pcm_f32le',
      '-f', 'f32le', 'pipe:1'], {maxBuffer: 64 * 1024 * 1024});
    const count = stream.channels;
    assert.equal(bytes.length % (4 * count), 0);
    const length = bytes.length / (4 * count);
    const channels = [];
    for (let c = 0; c < count; ++c) {
      const pcm = new Float32Array(length);
      for (let i = 0; i < length; ++i) pcm[i] = bytes.readFloatLE((i * count + c) * 4);
      channels.push(pcm);
    }
    return {stream, sampleRate, numberOfChannels: count, length, getChannelData: c => channels[c]};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

export class FFmpegContext {
  static calls = [];
  static padded = false;
  constructor(_, length, sampleRate) {
    assert.equal(length, 1);
    this.sampleRate = sampleRate;
  }
  async decodeAudioData(data) {
    const info = mediaInfo(new Uint8Array(data));
    FFmpegContext.calls.push({rate:this.sampleRate, codec:info?.codec});
    const source = decoded(data, this.sampleRate);
    if (!FFmpegContext.padded || !info?.raw || info.frames !== source.length) return source;
    // Model engines which leave the entire first and last packets. The
    // samples themselves still come from independently decoded file bytes.
    return {...source, length: info.raw, getChannelData(index) {
      const pcm = new Float32Array(info.raw);
      pcm.set(source.getChannelData(index), info.lead);
      return pcm;
    }};
  }
}
