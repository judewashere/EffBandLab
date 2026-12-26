import { createRuntime } from './runtime.js';
import { mixLayers } from './layers.js';
import { decodeWav } from './wav-reader.js';
import { decodeAiff } from './aiff-reader.js';
import { writeWav } from './wav-writer.js';
import { createEncoder } from '../codecs/encoder.js';
import { decodePlainAlac } from '../codecs/alac-reader.js';

let module, runtime, currentId, lastPercent, sourceLost = false;
let cancelled = false, progressShare = 1, progressBase = 0;
let receiveSamples;

function checkMix() {
  if (cancelled) throw new DOMException('Mix cancelled.', 'AbortError');
}

function readLayer(index, start, count) {
  checkMix();
  return new Promise((resolve, reject) => {
    receiveSamples = data => {
      receiveSamples = null;
      if (cancelled) reject(new DOMException('Mix cancelled.', 'AbortError'));
      else if (data.error) reject(new Error(data.error));
      else if (data.left?.length !== count || data.right?.length !== count)
        reject(new Error('Incomplete layer audio.'));
      else resolve(data);
    };
    self.postMessage({id: currentId, read: {index, start, count}});
  });
}

// Aggregate extrema where the samples already live, before posting the take
// back. A/B, resize and seek now operate only on these small arrays.
function waveform({left, right}) {
  const n = Math.min(2400, left.length);
  const lo = new Float32Array(n), hi = new Float32Array(n);
  let j = 0;
  for (let i = 0; i < n; ++i) {
    const end = Math.floor((i + 1) * left.length / n);
    let a = 0, b = 0;
    for (; j < end; ++j) {
      const l = Number.isFinite(left[j]) ? left[j] : 0;
      const r = Number.isFinite(right[j]) ? right[j] : 0;
      a = Math.min(a, l, r);
      b = Math.max(b, l, r);
    }
    lo[i] = Math.max(-64, a);
    hi[i] = Math.min(64, b);
  }
  return {lo, hi};
}
function progress(fraction) {
  // The C++ callback ends before final analysis and channel transfer.
  const percent = Math.floor((progressBase + fraction * progressShare) * 90);
  if (percent > lastPercent) {
    lastPercent = percent;
    self.postMessage({ id: currentId, progress: percent / 100 });
  }
}

async function compressed(take, format) {
  progress(0);
  const {left, right, sampleRate} = take;
  const encoder = createEncoder(format, sampleRate, left.length);
  const block = 32768;
  let nextYield = 0;
  for (let i = 0; i < left.length; i += block) {
    // Let a Cancel message interrupt a long export without discarding the
    // loaded source or leaving any partial file available for download.
    if (Date.now() >= nextYield) {
      await new Promise(resolve => setTimeout(resolve, 0));
      nextYield = Date.now() + 40;
      if (cancelled) throw new DOMException('Export cancelled.', 'AbortError');
    }
    const end = Math.min(left.length, i + block);
    encoder.push(left.subarray(i, end), right.subarray(i, end));
    progress(end / left.length);
  }
  return new Blob([encoder.finish()], {type: format === 'mp3' ? 'audio/mpeg' : 'audio/mp4'});
}

self.onmessage = async ({ data }) => {
  const { id, op, settings, amount, conversion } = data;
  let audio = data.audio, encodingCodec = false;
  if (op === 'samples') {
    if (currentId === id) receiveSamples?.(data);
    return;
  }
  if (op === 'cancel') {
    if (currentId === id) {
      cancelled = true;
      receiveSamples?.();
    }
    return;
  }
  currentId = id;
  cancelled = false;
  progressShare = 1;
  progressBase = 0;
  lastPercent = -1;
  try {
    let result;
    if (sourceLost && (op === 'render' || op === 'match' || data.conversion)) {
      const error = new Error('The worker needs to reload this track after a memory error.');
      error.name = 'SourceLostError';
      throw error;
    }
    if (op !== 'init' && op !== 'unload' && !runtime) runtime = createRuntime(module, progress);
    if (conversion) {
      progressShare = op === 'compressed' ? .65 : .9;
      audio = runtime.renderConverted(conversion.settings, conversion.rate, conversion.frameLimit);
      progressBase = progressShare;
      progressShare = 1 - progressBase;
      await new Promise(resolve => setTimeout(resolve, 0));
      if (cancelled) throw new DOMException('Export cancelled.', 'AbortError');
    }
    switch (op) {
      case 'init':
        module = new WebAssembly.Module(data.bytes);
        runtime = createRuntime(module, progress);
        break;
      case 'unload':
        // Release the source, wet samples and the WebAssembly heap. Keep
        // the compiled module ready for the first track of the next mix.
        runtime = null;
        sourceLost = false;
        break;
      case 'load':
        result = runtime.load(audio);
        sourceLost = false;
        result.waveform = waveform(audio);
        break;
      case 'applyFx':
        result = runtime.applyFx(audio, data.fx, true);
        break;
      case 'mix':
        result = await mixLayers(data.plan, runtime, readLayer, progress);
        // Let cancellation sent during a final synchronous FX pass settle.
        await new Promise(resolve => setTimeout(resolve, 0));
        checkMix();
        break;
      case 'render':
        result = runtime.render(settings);
        result.waveform = waveform(result);
        break;
      case 'decodePcm': {
        progress(0);
        const kind = new DataView(data.bytes).getUint32(0);
        if (kind === 0x52494646) result = decodeWav(data.bytes, data.limit);
        else if (kind === 0x464f524d) result = decodeAiff(data.bytes, data.limit);
        else throw new Error('Choose a WAV or AIFF file.');
        break;
      }
      case 'wav':
        result = writeWav(audio, data.bits, progress);
        break;
      case 'decodeFlac':
        result = runtime.decodeFlac(data.bytes, data.limit);
        break;
      case 'decodeAlac':
        progress(0);
        result = decodePlainAlac(new Uint8Array(data.bytes), data.limit, progress);
        break;
      case 'flac':
        result = runtime.encodeFlac(audio);
        break;
      case 'compressed':
        encodingCodec = true;
        result = await compressed(audio, data.format);
        break;
      case 'match':
        result = runtime.match(audio, amount, settings);
        break;
      default:
        throw new Error('Unknown mastering command.');
    }
    if (lastPercent >= 0) self.postMessage({ id, progress: 1 });
    const transfer = result?.left ? [...new Set([result.left.buffer, result.right.buffer])] : [];
    if (result?.waveform) transfer.push(result.waveform.lo.buffer, result.waveform.hi.buffer);
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    // A trap can interrupt a C++ scope before destructors execute. Recreate
    // the instance before the next operation instead of reusing that heap.
    if (!encodingCodec &&
        (error instanceof WebAssembly.RuntimeError || error.name === 'WasmMemoryError')) {
      runtime = null;
      sourceLost = true;
    }
    self.postMessage({ id, error: error.message, name: error.name });
  }
};
