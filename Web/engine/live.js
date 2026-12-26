import { controlValues, snapshotFx } from './runtime.js';
import { planLayers } from './layers.js';
import { liveResampler } from './live-resample.js';

// Host-side preparation. PCM stays separate from these small, replaceable
// control messages. Two clips of the same recording share one read-only source.
export function livePlan(project, settings, rate, sourceId, {original, level, loop} = {}) {
  const {clips, plan} = planLayers(project.items, rate, 345600000);
  const active = new Set(plan.active);
  const tracks = clips.map(clip => {
    const item = project.items[clip.index];
    return {id:item.id, media:sourceId(item.track), start:clip.start, length:clip.length,
      inputRate:clip.inputRate, inputFrames:clip.inputFrames, trim:clip.trim,
      gainL:active.has(clip) ? clip.gainL : 0, gainR:active.has(clip) ? clip.gainR : 0,
      fx:clip.fx.flatMap(row => row.values)};
  });
  return {tracks, frames:plan.frames, loop:!!loop, original:!!original, level:level ?? 1,
    master:{parameters:controlValues(settings), gain:settings.input_gain_db,
      fx:snapshotFx(settings.fx).flatMap(row => row.values)}};
}

// Optional unit-scale lookup for direct mixer callers. Web/live.js prepares
// complete per-rate banks on the host, never in a render callback.
export function liveFilter() { return liveResampler(); }

// Self-contained so that the same kernel runs in an AudioWorklet, on older
// Web Audio hosts and in the offline verification suite. All offsets are
// integer frames. No whole-track renders or buffer swaps on the listening path.
export function createLiveMixer(module, rate) {
  const block = 2048, quantum = 128, ramp = Math.max(2, Math.round(.008 * rate));
  const media = new Map();
  const imports = {math:Math, host:{
    readFlac:() => 0, writePcm:() => 0, progress:() => {},
    outOfMemory() { throw new RangeError('Live effects need more memory. Try fewer effects.'); }
  }};
  const resamplers = new Map();
  let filter;
  const equal = (a,b) => a === b || (!!a && !!b && a.length === b.length && a.every((v,i) => v === b[i]));
  function alloc(n = block) { return new Float32Array(n); }
  function invalid() { throw new Error('Unable to run this effects chain live.'); }

  // Each insert bank is an isolated instance with its own filters, lookahead
  // and delay lines. liveUpdate keeps those histories across parameter changes.
  class Bank {
    constructor(config, sampleRate) {
      this.dsp = new WebAssembly.Instance(module, imports).exports;
      this.write(config);
      if (!this.dsp.livePrepare(config.fx.length / 12, sampleRate, +!!config.parameters, config.gain ?? 0))
        invalid();
      this.config = config;
      this.latency = this.dsp.liveLatency();
      this.left = new Float32Array(this.dsp.memory.buffer, this.dsp.liveLeft(), block);
      this.right = new Float32Array(this.dsp.memory.buffer, this.dsp.liveRight(), block);
    }
    write(config) {
      const dsp = this.dsp, params = config.parameters;
      if (params) new Float64Array(dsp.memory.buffer, dsp.parameters(), params.length).set(params);
      if (config.fx.length)
        new Float64Array(dsp.memory.buffer, dsp.fxParameters(), config.fx.length).set(config.fx);
    }
    update(config) {
      const old = this.config;
      if (old.gain === config.gain && equal(old.fx, config.fx) && equal(old.parameters, config.parameters))
        return true;
      this.write(config);
      if (!this.dsp.liveUpdate(config.fx.length / 12, +!!config.parameters, config.gain ?? 0))
        return false;
      this.config = config;
      return true;
    }
    run(n, remaining) {
      const ok = remaining === undefined || remaining >= n
        ? this.dsp.liveProcess(n) : this.dsp.liveProcessFinite(n,remaining);
      if (!ok) invalid();
    }
    reset() { this.dsp.liveReset(); }
    close() { this.dsp.liveRelease(); }
  }

  // Process each trimmed clip at its own sample rate, just like file export.
  // Feed a bank its lookahead before using its first output sample. This keeps
  // offsets sample-accurate even when only one of two tracks has pitch FX.
  class Clip {
    constructor(config) {
      const {inputRate, fx} = config;
      this.source = media.get(config.media);
      if (!this.source) throw new Error('A live layer is missing.');
      this.config = config;
      this.bank = fx.length ? new Bank(config, inputRate) : null;
      this.ratio = rate / inputRate;
      this.left = alloc();
      this.right = alloc();
      if (this.ratio !== 1) {
        if (!resamplers.has(inputRate)) resamplers.set(inputRate, liveResampler(inputRate, rate, filter));
        this.resampler = resamplers.get(inputRate);
        this.half = this.resampler.half;
        // Only a small moving window of *processed* samples is retained.
        this.mask = 2 ** Math.ceil(Math.log2(2*this.half + 2*block)) - 1;
        this.ringL = alloc(this.mask+1);
        this.ringR = alloc(this.mask+1);
        this.inL = alloc();
        this.inR = alloc();
      }
      this.reset();
    }
    reset() {
      this.next = -1;
      this.loopReady = false;
      this.loopFade = 0;
      this.gainL = this.config.gainL;
      this.gainR = this.config.gainR;
      this.remaining = 0;
    }
    update(c) {
      const old = this.config;
      if (old.media !== c.media || old.trim !== c.trim || old.inputFrames !== c.inputFrames ||
          old.start !== c.start || (this.bank ? !this.bank.update(c) : c.fx.length)) return false;
      if (this.loopReady && !equal(old.fx, c.fx)) {
        // Save the currently audible blend in the unused part of the block.
        // A second edit mid-fade must start from that blend, not an endpoint.
        const w = this.loopFade / ramp;
        for (let i = 0; i < old.length; ++i) {
          const k = quantum + i;
          this.left[k] = this.left[i] + w * (this.left[k] - this.left[i]);
          this.right[k] = this.right[i] + w * (this.right[k] - this.right[i]);
        }
        this.loopReady = false;
        this.loopFade = ramp;
      }
      if (old.gainL !== c.gainL || old.gainR !== c.gainR) this.remaining = ramp;
      this.config = c;
      return true;
    }
    // The source is never written to, even for an in-place WASM chain.
    feed(at, n, left, right) {
      const {trim, inputFrames} = this.config;
      const src = this.source, bank = this.bank;
      const l = bank ? bank.left : left, r = bank ? bank.right : right;
      const valid = Math.min(n, Math.max(0, inputFrames - at));
      for (let i = 0; i < valid; ++i) {
        const a = src.left[trim+at+i], b = src.right[trim+at+i];
        l[i] = Number.isFinite(a) ? a : 0;
        r[i] = Number.isFinite(b) ? b : 0;
      }
      if (valid < n) {
        if (this.circular) {
          // A tiny loop must not reset and prime a pitch shifter once per
          // sample. Keep the insert running across successive loop passes.
          for (let i = valid; i < n; ++i) {
            const k = trim + (at+i) % inputFrames;
            const a = src.left[k], b = src.right[k];
            l[i] = Number.isFinite(a) ? a : 0;
            r[i] = Number.isFinite(b) ? b : 0;
          }
        } else { l.fill(0, valid, n); r.fill(0, valid, n); }
      }
      if (bank) {
        bank.run(n,this.circular ? undefined : inputFrames-at);
        if (left) for (let i = 0; i < n; ++i) { left[i] = l[i]; right[i] = r[i]; }
      }
    }
    seek(at) {
      this.native = this.ratio === 1 ? at : Math.max(0, Math.floor(at / this.ratio) - this.half + 1);
      if (!this.bank) return;
      this.bank.reset();
      for (let p = 0; p < this.bank.latency; p += block)
        this.feed(this.native+p, Math.min(block, this.bank.latency-p));
    }
    convert(at, n) {
      const {half, phases, interpolate, weights} = this.resampler;
      const mask = this.mask, width = half * 2, ringL = this.ringL, ringR = this.ringR;
      const last = this.config.inputFrames - 1;
      const delay = this.bank?.latency || 0;
      for (let j = 0; j < n; ++j) {
        const t = (at+j) / this.ratio, center = Math.floor(t);
        const end = Math.min(last, center + half);
        while (this.native <= end) {
          const count = Math.min(128, last + 1 - this.native);
          this.feed(this.native + delay, count, this.inL, this.inR);
          for (let i = 0; i < count; ++i) {
            const k = (this.native+i) & mask;
            this.ringL[k] = this.inL[i];
            this.ringR[k] = this.inR[i];
          }
          this.native += count;
        }
        const first = Math.max(0, center - half + 1);
        const phase = (t - center) * phases;
        const row = interpolate ? Math.floor(phase) : Math.round(phase);
        let h = row * width + first - center + half - 1;
        let l = 0, r = 0;
        if (interpolate) {
          const f = phase - row;
          for (let i = first; i <= end; ++i, ++h) {
            const a = weights[h], value = a + (weights[h + width] - a) * f;
            l += value * ringL[i & mask];
            r += value * ringR[i & mask];
          }
        } else {
          for (let i = first; i <= end; ++i, ++h) {
            const value = weights[h];
            l += value * ringL[i & mask];
            r += value * ringR[i & mask];
          }
        }
        this.left[j] = l;
        this.right[j] = r;
      }
    }
    add(position, frames, left, right, fade = 0, sign = 0) {
      const cfg = this.config;
      const from = Math.max(0, cfg.start - position);
      const at = position + from - cfg.start;
      const n = this.circular ? frames : Math.min(frames - from, cfg.length - at);
      if (n <= 0) return;
      // Mute is post-insert. Time-based effects must keep their phase.
      if (!this.bank && !this.remaining && !this.gainL && !this.gainR) {
        this.next = -1;
        return;
      }
      let offset = 0;
      if (this.ratio !== 1 && plan.loop && plan.frames < quantum && cfg.length < quantum) {
        // A mixed-rate loop shorter than one worklet block repeats identical
        // frames. Prime the inserts and resample once, even for one-frame loops.
        if (!this.loopReady) {
          this.seek(0);
          this.convert(0, cfg.length);
          this.loopReady = true;
        }
        offset = at;
        this.next = -1;
      } else {
        this.loopReady = false;
        this.loopFade = 0;
        if (at !== this.next) this.seek(at);
        if (this.ratio === 1) this.feed(at + (this.bank?.latency || 0), n, this.left, this.right);
        else this.convert(at, n);
        this.next = this.circular ? (at+n) % cfg.length : at+n;
      }
      for (let j = 0; j < n; ++j) {
        if (this.remaining) {
          this.gainL += (cfg.gainL - this.gainL) / this.remaining;
          this.gainR += (cfg.gainR - this.gainR) / this.remaining--;
        }
        const i = j+from;
        const x = Math.max(0, fade-i) / ramp;
        const gain = !sign ? 1 : sign > 0 ? 1-x : x;
        const k = offset + j;
        let l = this.left[k], r = this.right[k];
        if (this.loopFade) {
          const w = this.loopFade-- / ramp;
          l += w * (this.left[quantum+k] - l);
          r += w * (this.right[quantum+k] - r);
        }
        left[i] += gain * this.gainL * l;
        right[i] += gain * this.gainR * r;
      }
    }
    close() { this.bank?.close(); }
  }

  // The shared dry bus is a short ring. A new master can prime its lookahead
  // from the same frames as the old one without restarting any track insert.
  let cursor = 0, origin = 0, written = 0, mask = 0, busL, busR, plan, queued;
  let circular = false;
  const position = at => plan?.loop ? (at-origin) % plan.frames : at-origin;
  let master, previous, blend = 0, routes = [];
  let wet, level, smoothing = 0, playing = false, fadeIn = 0, fadeOut = 0;
  const sumL = new Float64Array(block), sumR = new Float64Array(block);

  function reserve(delay) {
    if (mask >= delay+block) return;
    const size = 2 ** Math.ceil(Math.log2(delay+block+1));
    const l = alloc(size), r = alloc(size);
    for (let i = cursor; i < written; ++i) {
      l[i & (size-1)] = busL[i & mask];
      r[i & (size-1)] = busR[i & mask];
    }
    busL = l;
    busR = r;
    mask = size-1;
  }
  function ensure(end) {
    while (written < end) {
      const t = position(written);
      const n = Math.min(block, end-written, !circular && t < plan.frames ? plan.frames-t : block);
      sumL.fill(0, 0, n);
      sumR.fill(0, 0, n);
      if (t < plan.frames) for (let i = 0; i < routes.length; ++i) {
        const route = routes[i];
        if (route.old) route.old.add(t, n, sumL, sumR, route.fade, -1);
        route.clip?.add(t, n, sumL, sumR, route.fade, 1);
        if (route.fade && !(route.fade = Math.max(0,route.fade-n))) {
          route.old?.close();
          route.old = null;
        }
      }
      for (let j = 0; j < n; ++j) {
        busL[(written+j) & mask] = sumL[j];
        busR[(written+j) & mask] = sumR[j];
      }
      written += n;
    }
  }
  function feedMaster(unit, at, n) {
    for (let i = 0; i < n; ++i) {
      unit.left[i] = busL[(at+i) & mask];
      unit.right[i] = busR[(at+i) & mask];
    }
    unit.run(n,plan.loop ? undefined : plan.frames-position(at));
  }
  function runMaster(unit, n) {
    if (!unit.primed) {
      for (let p = 0; p < unit.latency; p += block)
        feedMaster(unit, cursor+p, Math.min(block,unit.latency-p));
      unit.primed = true;
    }
    feedMaster(unit, cursor+unit.latency, n);
  }
  function reset(frame, fade) {
    origin = 0;
    cursor = written = frame;
    for (const route of routes) {
      route.clip?.reset();
      route.old?.close();
      route.old = null;
      route.fade = 0;
    }
    master.reset();
    master.primed = false;
    previous?.close();
    previous = null;
    blend = smoothing = fadeOut = 0;
    wet = plan.original ? 0 : 1;
    level = plan.level;
    fadeIn = fade ? ramp : 0;
  }

  function configure(next) {
    if (!Number.isSafeInteger(next.frames) || next.frames < 1 ||
        !Number.isFinite(next.level) || next.level < 0) invalid();
    // Don't throw away a partially audible branch on fast bypass/reorder
    // gestures. Keep the latest snapshot until the short crossfade completes.
    if (playing && (blend || routes.some(route => route.fade))) {
      queued = next;
      return;
    }
    queued = null;
    const at = position(cursor);
    const retime = playing && (next.frames !== plan.frames || plan.loop !== next.loop);
    const keep = playing && !(retime && at + written - cursor > Math.min(next.frames,plan.frames));
    const existing = new Map(routes.filter(r => r.clip).map(r => [r.clip.config.id, r]));
    const nextRoutes = [];
    for (const route of routes) if (!route.clip) route.old?.close();
    for (const track of next.tracks) {
      const route = existing.get(track.id);
      existing.delete(track.id);
      if (route?.clip.update(track)) {
        nextRoutes.push(route);
        continue;
      }
      route?.old?.close();
      if (!keep) route?.clip.close();
      nextRoutes.push({clip:new Clip(track), old:keep ? route?.clip : null, fade:keep ? ramp : 0});
    }
    for (const route of existing.values()) {
      route.old?.close();
      if (keep) nextRoutes.push({old:route.clip, fade:ramp});
      else route.clip.close();
    }
    routes = nextRoutes;
    circular = next.loop && next.tracks.every(c => !c.start && c.length === next.frames && c.inputRate === rate) &&
      !routes.some(r => r.old && !r.old.circular);
    for (const route of routes) if (route.clip)
      route.clip.circular = next.loop && !route.clip.config.start &&
        route.clip.config.length === next.frames && route.clip.ratio === 1;
    if (!master?.update(next.master)) {
      previous?.close();
      previous = keep ? master : null;
      if (!keep) master?.close();
      master = new Bank(next.master, rate);
      blend = keep ? ramp : 0;
      reserve(master.latency);
    }
    if (plan && (plan.original !== next.original || plan.level !== next.level)) smoothing = ramp;
    plan = next;
    if (retime) {
      if (keep) origin = cursor - at;
      else reset(next.loop ? at % next.frames : Math.min(at, next.frames), false);
    }
    const used = new Set(next.tracks.map(c => c.media));
    for (const id of media.keys()) if (!used.has(id)) media.delete(id);
    for (const sr of resamplers.keys()) if (!next.tracks.some(c => c.inputRate === sr)) resamplers.delete(sr);
  }
  function start(seconds = 0, fade = true) {
    if (!plan || !Number.isFinite(seconds)) invalid();
    if (queued) { playing = false; configure(queued); }
    reset(Math.max(0, Math.min(plan.frames - 1, Math.round(seconds*rate))), fade);
    playing = true;
  }
  function process(left, right) {
    const size = left.length;
    if (size > block || size !== right.length || !size) invalid();
    if (queued && !blend) {
      let fading = false;
      for (let i = 0; i < routes.length; ++i) if (routes[i].fade) fading = true;
      if (!fading) configure(queued);
    }
    const n = playing ? (plan.loop ? size : Math.min(size, plan.frames-position(cursor))) : 0;
    if (n < size) { left.fill(0, n); right.fill(0, n); }
    if (!n) return playing = false;
    ensure(cursor+n+Math.max(master.latency, previous?.latency || 0));
    runMaster(master, n);
    if (previous) runMaster(previous, n);
    for (let i = 0; i < n; ++i) {
      let l = master.left[i], r = master.right[i];
      if (blend) {
        const amount = blend-- / ramp;
        l += (previous.left[i]-l)*amount;
        r += (previous.right[i]-r)*amount;
      }
      if (smoothing) {
        wet += ((plan.original ? 0 : 1)-wet)/smoothing;
        level += (plan.level-level)/smoothing--;
      }
      const k = (cursor+i) & mask;
      const inGain = fadeIn ? 1 - fadeIn-- / ramp : 1;
      const gain = inGain * (fadeOut ? Math.max(0, fadeOut-i)/ramp : 1);
      l = (l * wet * level + busL[k] * (1-wet)) * gain;
      r = (r * wet * level + busR[k] * (1-wet)) * gain;
      left[i] = Number.isFinite(l) ? l : 0;
      right[i] = Number.isFinite(r) ? r : 0;
    }
    if (previous && !blend) { previous.close(); previous = null; }
    cursor += n;
    if (!plan.loop && position(cursor) >= plan.frames) playing = false;
    if (fadeOut) {
      fadeOut = Math.max(0, fadeOut-n);
      if (!fadeOut) playing = false;
    }
    return playing;
  }
  function dispose() {
    playing = false;
    media.clear();
    resamplers.clear();
    for (const route of routes) { route.old?.close(); route.clip?.close(); }
    master?.close();
    previous?.close();
    master = previous = filter = busL = busR = plan = queued = null;
    mask = cursor = written = 0;
    routes = [];
  }

  // Live input, unlike a file, cannot be read ahead. Let the insert chain
  // contribute its real latency and keep processing silence for release tails.
  function monitor({track, master}) {
    const insert = track?.fx.length ? new Bank(track,rate) : null;
    const bus = new Bank(master,rate);
    const first = insert || bus, gainL = track?.gainL ?? 1, gainR = track?.gainR ?? 1;
    return {
      process(inputL,inputR,left,right) {
        const n = left.length;
        if (!n || n > block || right.length !== n) invalid();
        if (inputL?.length) {
          first.left.set(inputL);
          first.right.set(inputR || inputL);
        } else {
          first.left.fill(0,0,n);
          first.right.fill(0,0,n);
        }
        insert?.run(n);
        for (let i=0; i<n; ++i) {
          bus.left[i] = first.left[i]*gainL;
          bus.right[i] = first.right[i]*gainR;
        }
        bus.run(n);
        for (let i=0; i<n; ++i) { left[i] = bus.left[i]; right[i] = bus.right[i]; }
      },
      close() { insert?.close(); bus.close(); }
    };
  }
  return {
    setSource(id, audio) { media.set(id, audio); },
    setFilter(table) { filter = table; },
    setResampler(inputRate, table) {
      if (table.inputRate !== inputRate || table.rate !== rate ||
          table.weights.length !== 2 * table.half * (table.phases + 1)) invalid();
      resamplers.set(inputRate, table);
    },
    configure, start, process, dispose, monitor,
    stop() { if (playing) fadeOut = ramp; },
    get playing() { return playing; },
    get time() { return position(cursor) / rate; }
  };
}
