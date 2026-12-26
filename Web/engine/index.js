import { writeWav } from './wav-writer.js';
import { channels, checkMemory, createRuntime, defaults, snapshotFx } from './runtime.js';
import { layerBlock, planLayers } from './layers.js';
import { createRecorder } from './recording.js';

const cancelled = () => new DOMException('A newer operation replaced this request.', 'AbortError');

function copyAudio(audio, buffers = 1) {
  const { left, right, sampleRate } = channels(audio);
  checkMemory(buffers * left.length);
  const L = new Float32Array(left);
  return { left: L, right: left === right ? L : new Float32Array(right), sampleRate };
}

function snapshot(settings) {
  return { ...settings, match_gains_db: Array.from(settings?.match_gains_db ?? []), fx: snapshotFx(settings?.fx) };
}

// Keep the newest waiting render and match when a control is scrubbed.
// A running operation finishes normally. File conversions remain independent.
export async function createMasteringEngine() {
  const response = await fetch(new URL('./effbandlab.wasm', import.meta.url));
  if (!response.ok) throw new Error('Could not load the local mastering engine.');
  const bytes = await response.arrayBuffer();
  const module = await WebAssembly.compile(bytes);
  const ui = createRuntime(module);
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    type: 'module', name: 'EffBandLab mastering'
  });
  let nextId = 1, active = null, queued = [], disposed = false;
  const recorders = new Set();

  function dispose(reason = new DOMException('The mastering engine was closed.', 'AbortError')) {
    if (disposed) return;
    disposed = true;
    for (const recorder of recorders) recorder.dispose();
    worker.terminate();
    if (active) active.reject(reason);
    for (const job of queued) job.reject(reason);
    active = null;
    queued = [];
  }
  function startNext() {
    if (active || disposed || !queued.length) return;
    active = queued.shift();
    const { message } = active;
    const transfer = message.audio
      ? [...new Set([message.audio.left.buffer, message.audio.right.buffer])]
      : message.bytes ? [message.bytes] : [];
    try {
      worker.postMessage(message, transfer);
    } catch (error) {
      active.reject(error);
      active = null;
      startNext();
    }
  }
  function request(message, progress, signal, sources) {
    if (disposed) return Promise.reject(new Error('The mastering engine is closed.'));
    if (signal?.aborted) return Promise.reject(cancelled());
    message.id = nextId++;
    function abort() {
      if (active?.message === message) {
        worker.postMessage({op: 'cancel', id: message.id});
        return;
      }
      const index = queued.findIndex(job => job.message === message);
      if (index >= 0) queued.splice(index, 1)[0].reject(cancelled());
    }
    signal?.addEventListener('abort', abort, {once: true});
    const job = new Promise((resolve, reject) => {
      queued = queued.filter(job => {
        if ((['load','unload'].includes(message.op) && ['load', 'match', 'render'].includes(job.message.op)) ||
            (['render', 'match'].includes(message.op) && job.message.op === message.op)) {
          job.reject(cancelled());
          return false;
        }
        return true;
      });
      queued.push({ message, progress, resolve, reject, sources, signal });
      startNext();
    });
    return signal ? job.finally(() => signal.removeEventListener('abort', abort)) : job;
  }
  worker.onerror = event => dispose(new Error(event.message || 'The audio worker could not start.'));
  worker.onmessageerror = () => dispose(new Error('Could not receive the audio worker response.'));
  worker.onmessage = ({ data }) => {
    if (!active || active.message.id !== data.id) return;
    if (data.read) {
      if (active.signal?.aborted) return; // A cancel message already releases the pending read.
      // Copy only the requested span. The UI retains the original track
      // buffers for subsequent edits, previews and retries.
      try {
        const {index, start, count} = data.read;
        const input = active.sources?.[index];
        if (!input || !Number.isSafeInteger(start) || !Number.isSafeInteger(count) ||
            start < 0 || count < 1 || count > layerBlock || start + count > input.left.length ||
            start + count > input.right.length) throw new RangeError('The layer audio is no longer available.');
        const left = new Float32Array(input.left.subarray(start, start + count));
        const right = input.left === input.right ? left : new Float32Array(input.right.subarray(start, start + count));
        worker.postMessage({id: data.id, op: 'samples', left, right},
          left === right ? [left.buffer] : [left.buffer, right.buffer]);
      } catch (error) {
        worker.postMessage({id: data.id, op: 'samples', error: error.message});
      }
      return;
    }
    if (data.progress !== undefined) {
      if (!active.signal?.aborted && typeof active.progress === 'function') active.progress(data.progress);
      return;
    }
    if (active.sources && active.signal?.aborted) {
      active.reject(cancelled());
    } else if (data.error) {
      const error = new Error(data.error);
      error.name = data.name || 'Error';
      active.reject(error);
    } else {
      active.resolve(data.result);
    }
    active = null;
    startNext();
  };
  try {
    await request({ op: 'init', bytes });
  } catch (error) {
    dispose(error);
    throw error;
  }
  function encode(message, audio, onProgress, {conversion, signal} = {}) {
    if (signal?.aborted) return Promise.reject(cancelled());
    if (conversion) {
      message.conversion = {
        rate: conversion.rate, frameLimit: conversion.frameLimit, settings: snapshot(conversion.settings)
      };
    } else message.audio = copyAudio(audio);
    return request(message, onProgress, signal);
  }
  function recorder(options) {
    if (disposed) throw new Error('The mastering engine is closed.');
    const capture = createRecorder(options, () => recorders.delete(capture));
    recorders.add(capture);
    return capture;
  }
  return {
    module, profiles: ui.profiles,
    defaults,
    curve: ui.curve,
    createRecorder: recorder,
    async load(audio) { return request({ op: 'load', audio: copyAudio(audio, 2) }); },
    unload() { return request({op:'unload'}); },
    async applyFx(audio, fx, onProgress) {
      return request({op: 'applyFx', fx: snapshotFx(fx), audio: copyAudio(audio)}, onProgress);
    },
    async mixLayers(layers, sampleRate, maxFrames = 50000000, onProgress, signal, insertHeadroom = false) {
      if (signal?.aborted) throw cancelled();
      const {plan, sources} = planLayers(layers, sampleRate, maxFrames);
      if (insertHeadroom) for (const clip of plan.active) clip.insertHeadroom = true;
      return request({op: 'mix', plan}, onProgress, signal, sources);
    },
    async render(settings = defaults, onProgress) {
      return request({ op: 'render', settings: snapshot(settings) }, onProgress);
    },
    async decodePcm(blob, maxFrames = 50000000, onProgress) {
      if (!(blob instanceof Blob) || !blob.size) throw new TypeError('Choose a nonempty WAV or AIFF file.');
      if (!Number.isSafeInteger(maxFrames) || maxFrames <= 0) throw new RangeError('Invalid PCM frame limit.');
      const limit = Math.min(345600000, maxFrames);
      if (blob.size > Math.min(3 * 1024 ** 3, 64 * 1024 ** 2 + 16 * limit))
        throw new RangeError('The PCM file exceeds the size limit.');
      const bytes = await blob.arrayBuffer();
      return request({op: 'decodePcm', bytes, limit}, onProgress);
    },
    async encodeWav(audio, bits = 24, onProgress, options) {
      if (![16, 24, 32].includes(bits)) throw new RangeError('Choose 16, 24 or 32 bits.');
      return encode({op: 'wav', bits}, audio, onProgress, options);
    },
    async decodeFlac(input, maxFrames = 50000000, onProgress) {
      if (!Number.isSafeInteger(maxFrames) || maxFrames <= 0) throw new RangeError('Invalid FLAC frame limit.');
      const limit = Math.min(345600000, maxFrames);
      const size = input instanceof Blob ? input.size : input?.byteLength;
      if (!size || size > 66 * 1024 * 1024 + 12 * limit)
        throw new RangeError('The FLAC file is empty or exceeds the size limit.');
      let bytes;
      if (input instanceof Blob) bytes = await input.arrayBuffer();
      else if (input instanceof ArrayBuffer) bytes = input.slice(0);
      else if (ArrayBuffer.isView(input))
        bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice().buffer;
      else throw new TypeError('Choose a FLAC file or buffer.');
      return request({ op: 'decodeFlac', bytes, limit }, onProgress);
    },
    async encodeFlac(audio, onProgress, options) { return encode({op: 'flac'}, audio, onProgress, options); },
    async decodeAlac(bytes, limit = 50000000, onProgress) {
      if (!(bytes instanceof ArrayBuffer) || !Number.isSafeInteger(limit) || limit < 1 ||
          bytes.byteLength > 64 * 1024 ** 2 + 16 * Math.min(limit, 345600000))
        throw new RangeError('Invalid Apple Lossless file or frame limit.');
      // Internal transfer takes ownership of this temporary input buffer.
      return request({op: 'decodeAlac', bytes, limit}, onProgress);
    },
    async encodeCompressed(audio, format, onProgress, options) {
      if (!['mp3', 'aac', 'alac'].includes(format)) throw new RangeError('Choose MP3, AAC or ALAC.');
      return encode({op: 'compressed', format}, audio, onProgress, options);
    },
    async match(audio, amount = 1, settings = defaults, onProgress) {
      return request({ op: 'match', audio: copyAudio(audio), amount, settings: snapshot(settings) }, onProgress);
    },
    dispose: () => dispose()
  };
}

// Synchronous entry point for small files and other programmatic consumers.
export function encodeWav(audio, bits = 24) {
  return writeWav(audio, bits);
}
