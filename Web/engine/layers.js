import { channels, checkMemory, checkRate, snapshotFx } from './runtime.js';

// A transfer contains at most one MiB of stereo PCM. Clip metadata travels
// first, so silent layers don't need to cross the worker boundary at all.
export const layerBlock = 131072;

export function planLayers(layers, sampleRate, maxFrames) {
  if (!Array.isArray(layers) || !layers.length || layers.length > 8)
    throw new RangeError('Choose between one and eight layers.');
  checkRate(sampleRate);
  if (!Number.isSafeInteger(maxFrames) || maxFrames < 1)
    throw new RangeError('Invalid mix frame limit.');
  const limit = Math.min(345600000, maxFrames);
  const sources = [], clips = [];
  let frames = 0;

  for (const item of layers) {
    const {track, gainDb = 0, pan = 0, offset = 0, trimStart = 0, trimEnd = 0,
      muted = false, solo = false, fx} = item ?? {};
    const source = channels(track);
    const count = track.channels ?? track.numberOfChannels;
    if (count !== undefined && count !== 1 && count !== 2)
      throw new TypeError('Each layer must be mono or stereo.');
    if (count === 1) source.right = source.left;
    if (count === 2 && !track.right && !track.getChannelData)
      throw new TypeError('A stereo layer requires two channels.');
    if (!Number.isFinite(gainDb) || Math.abs(gainDb) > 60 || !Number.isFinite(pan) || Math.abs(pan) > 1)
      throw new RangeError('Use a layer gain between −60 and +60 dB and balance between −1 and +1.');
    if (![offset, trimStart, trimEnd].every(t => Number.isFinite(t) && t >= 0))
      throw new RangeError('Use nonnegative seconds for layer timing.');
    if (typeof muted !== 'boolean' || typeof solo !== 'boolean')
      throw new TypeError('Layer mute and solo must be switches.');

    const inputRate = source.sampleRate;
    const trim = Math.round(trimStart * inputRate);
    const inputFrames = source.left.length - trim - Math.round(trimEnd * inputRate);
    if (!(inputFrames > 0)) throw new RangeError('Trim must leave at least one frame in each layer.');
    const start = Math.round(offset * sampleRate);
    const length = Math.max(1, Math.round(inputFrames * (sampleRate / inputRate)));
    if (start + length > limit || inputFrames > 345600000)
      throw new RangeError('The layer timeline exceeds the frame limit.');
    // Center is unity on each side. Balance attenuates only the opposite side.
    const gain = 10 ** (gainDb / 20);
    const gainL = gain * (1 - Math.max(0, pan)), gainR = gain * (1 + Math.min(0, pan));
    clips.push({index: sources.length, start, length, trim, inputFrames, inputRate,
      gainL, gainR, muted, solo, fx: snapshotFx(item.fxBypass ? null : fx)});
    sources.push(source);
    frames = Math.max(frames, start + length);
  }
  const solo = clips.some(clip => clip.solo);
  const active = clips.filter(clip => !clip.muted && (!solo || clip.solo));
  checkMemory(frames * (active.length > 1 ? 3 : 1));
  return {sources, clips, plan: {sampleRate, frames, active}};
}

// Accumulate overlapping clips in double precision. Only pages awaiting a
// subsequent contribution need an accumulator. Disjoint clips and silence
// write directly to the final stereo buffer, even with large offsets.
function mixer({frames, active}) {
  const output = {left: new Float32Array(frames), right: new Float32Array(frames)};
  const pending = new Map();
  let spare;
  const last = new Uint8Array(Math.ceil(frames / layerBlock));
  active.forEach((clip, index) => {
    last.fill(index, Math.floor(clip.start / layerBlock), Math.ceil((clip.start + clip.length) / layerBlock));
  });
  function add(index, at, left, right, first, n) {
    const {gainL, gainR} = active[index];
    const page = Math.floor(at / layerBlock), base = page * layerBlock;
    const final = last[page] === index;
    let sum = pending.get(page);
    if (!sum && !final) {
      const count = Math.min(layerBlock, frames - base);
      if (spare && spare.left.length >= count) {
        sum = spare;
        spare = undefined;
        if (sum.left.length !== count) {
          sum.left = sum.left.subarray(0, count);
          sum.right = sum.right.subarray(0, count);
        }
        sum.left.fill(0);
        sum.right.fill(0);
      } else sum = {left: new Float64Array(count), right: new Float64Array(count)};
      pending.set(page, sum);
    }
    const target = sum || output;
    const dest = sum ? at - base : at;
    for (let j = 0; j < n; ++j) {
      const l = left[first + j], r = right[first + j];
      target.left[dest + j] += Number.isFinite(l) ? l * gainL : 0;
      target.right[dest + j] += Number.isFinite(r) ? r * gainR : 0;
    }
    if (final && sum) {
      output.left.set(sum.left, base);
      output.right.set(sum.right, base);
      pending.delete(page);
      spare = sum;
    }
    if (final) {
      const end = sum ? base + sum.left.length : at + n;
      for (let i = sum ? base : at; i < end; ++i) {
        if (!Number.isFinite(output.left[i]) || !Number.isFinite(output.right[i]))
          throw new RangeError('The mix exceeds the floating-point range. Reduce layer gain.');
      }
    }
  }
  return {output, add};
}

export async function mixLayers(plan, runtime, read, progress) {
  const {sampleRate, active} = plan;
  progress(0);
  const {output, add} = mixer(plan);
  const work = active.reduce((total, clip) => total + clip.inputFrames + clip.length, 0);
  let done = 0;
  const direct = clip => clip.inputRate === sampleRate && !clip.fx.length;
  for (let index = 0; index < active.length;) {
    if (direct(active[index])) {
      // Read adjacent dry layers by timeline page in their original order.
      // Even eight fully overlapping dry tracks need only one sum page.
      const first = index;
      while (index < active.length && direct(active[index])) ++index;
      for (let page = 0; page < plan.frames; page += layerBlock) {
        for (let i = first; i < index; ++i) {
          const clip = active[i];
          const at = Math.max(page, clip.start);
          const n = Math.min(page + layerBlock, clip.start + clip.length) - at;
          if (n <= 0) continue;
          const {left, right} = await read(clip.index, clip.trim + at - clip.start, n);
          add(i, at, left, right, 0, n);
          done += 2 * n;
          progress(done / work);
        }
      }
      continue;
    }
    const clip = active[index];
    const {inputFrames, start, length, trim} = clip;
    const units = inputFrames + length;
    const update = p => progress((done + units * p) / work);
    const pageSize = at => Math.min(length - at, layerBlock - (start + at) % layerBlock);
    // Run each stateful chain and the sinc resampler over a continuous clip.
    // Processing isolated transfer blocks would introduce audible seams.
    await runtime.processLayer(clip, sampleRate, async target => {
      for (let at = 0; at < inputFrames; at += layerBlock) {
        const n = Math.min(layerBlock, inputFrames - at);
        const {left, right} = await read(clip.index, trim + at, n);
        for (let j = 0; j < n; ++j) {
          target.left[at + j] = Number.isFinite(left[j]) ? left[j] : 0;
          target.right[at + j] = Number.isFinite(right[j]) ? right[j] : 0;
        }
        update(.1 * (at + n) / inputFrames);
      }
    }, (left, right) => {
      for (let at = 0; at < length;) {
        const n = pageSize(at);
        add(index, start + at, left, right, at, n);
        at += n;
        update(.9 + .1 * at / length);
      }
    }, p => update(.1 + .8 * p));
    ++index;
    done += units;
  }
  progress(1);
  return {...output, sampleRate, channels: 2};
}
