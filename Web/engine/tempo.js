// Tempo describes the project clock. Monitoring preferences belong to the
// listening device and deliberately never enter a project, mix or export.
export const defaultTempo = Object.freeze({bpm:120, beats:4, division:1, snap:true, countIn:0});

export function checkedTempo(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 5 || !Object.keys(defaultTempo).every(key => Object.hasOwn(value, key)) ||
      !Number.isInteger(value.bpm) || value.bpm < 30 || value.bpm > 300 ||
      !Number.isInteger(value.beats) || value.beats < 1 || value.beats > 12 ||
      ![1,2,4].includes(value.division) || typeof value.snap !== 'boolean' ||
      ![0,1,2,4].includes(value.countIn)) throw new RangeError('Invalid project tempo or grid.');
  return Object.keys(defaultTempo).every(key => value[key] === defaultTempo[key]) ?
    defaultTempo : Object.freeze({...value});
}

// Always calculate from the origin. Rounding every interval to frames and
// adding the results would walk off the grid at tempos such as 137 BPM.
export function countInSeconds(tempo) {
  return tempo.countIn * tempo.beats * 60 / tempo.bpm;
}

export function nearestGrid(seconds, tempo) {
  const steps = tempo.bpm * tempo.division;
  const position = seconds * steps / 60;
  return Math.round(position + Number.EPSILON * Math.abs(position) * 2) * 60 / steps;
}

export function tapTempo() {
  let taps = [];
  return function tap(now) {
    const delta = now - taps.at(-1);
    if (!Number.isFinite(now)) return null;
    if (delta > 2100 || delta <= 0) taps = [];
    else if (delta < 160) return null;
    taps.push(now);
    if (taps.length < 2) return null;
    if (taps.length > 9) taps.shift();
    const gaps = taps.slice(1).map((time, i) => time - taps[i]).sort((a,b) => a-b);
    // Reject a missed beat or an accidental double tap in a longer run.
    const chosen = gaps.length >= 5 ? gaps.slice(1,-1) : gaps;
    return Math.min(300, Math.max(30, Math.round(60000 * chosen.length /
      chosen.reduce((sum, ms) => sum + ms, 0))));
  };
}

// One short decaying pulse per beat. These buffers go directly to the local
// monitor and never connect to a recording node, meter or processing graph.
export function clickClock(context, {tempo, level, start, offset = 0, duration = Infinity,
    loop = false, count = false, click = true, onBeat, finish}) {
  const {bpm, beats, countIn} = checkedTempo(tempo);
  if (!(duration > 0) || !Number.isFinite(start) || !Number.isFinite(offset) || offset < 0 ||
      !Number.isFinite(level) || level < 0 || level > 1) throw new RangeError('Invalid metronome timing.');
  const span = 60 / bpm, pre = count ? beats * countIn : 0;
  const rate = context.sampleRate;
  const sounds = [1090, 1650].map(hz => {
    const data = new Float32Array(Math.ceil(rate * .04));
    for (let i = 0; i < data.length; i++) {
      const t = i / rate;
      data[i] = Math.sin(t * 2 * Math.PI * hz) * Math.min(1, t * 2400) *
        Math.exp(-t * 155) * level * (hz > 1200 ? .60 : .42);
    }
    const pulse = context.createBuffer(1, data.length, rate);
    pulse.copyToChannel(data,0);
    return pulse;
  });
  const nodes = new Set(), visuals = [];
  let next = -pre, cycle = 0, origin = start - offset, stopped = false, timer;
  const looping = loop && Number.isFinite(duration);
  // A loop shorter than a beat still has one onset. Never schedule a
  // pathological train of clicks for a loop just a few samples long.
  const stride = looping ? Math.max(1, Math.ceil(.08 / duration)) : 1;
  let played = -Infinity;
  const firstAfter = time => Math.max(0, Math.ceil((time - origin) / span - 1e-7));
  function position(time) {
    if (looping) {
      cycle = Math.max(0, Math.floor((time - start + offset) / duration / stride)) * stride;
      origin = start - offset + cycle * duration;
    }
    next = firstAfter(time);
  }
  if (!pre) position(start - .5 / rate);
  function nextBeat() {
    if (next < 0) return start + next * span;
    if (!click) return Infinity;
    if (next * span >= duration - 1e-8) {
      if (!looping) return Infinity;
      cycle += stride;
      origin = start - offset + cycle * duration;
      next = 0;
    }
    return origin + next * span;
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const source of nodes) {
      source.onended = null;
      try { source.stop(); } catch { /* Its pulse already ended. */ }
      source.disconnect();
    }
    nodes.clear();
    visuals.length = 0;
  }
  function tick() {
    if (stopped) return;
    const now = context.currentTime;
    // On resume, skip any beats already missed. Leave enough slack to
    // sound the first downbeat when the transport begins on this quantum.
    if (next >= 0 && click && now - .04 > origin + next * span) position(now - .04);
    let when;
    while ((when = nextBeat()) <= now + .14) {
      const beat = next < 0 ? (pre + next) % beats : next % beats;
      const remaining = next < 0 ? -next : 0;
      if (++next === 0) position(start - .5 / rate);
      if (when < now - .04 || when < played + .002) continue;
      played = when;
      const source = context.createBufferSource();
      source.buffer = sounds[beat === 0 ? 1 : 0];
      source.connect(context.destination);
      nodes.add(source);
      source.onended = () => { source.disconnect(); nodes.delete(source); };
      source.start(Math.max(now, when));
      if (onBeat) visuals.push({when, beat:beat+1, remaining});
    }
    while (visuals.length && visuals[0].when <= now) onBeat(visuals.shift());
    if (!click && next >= 0 && now >= start && !visuals.length) {
      stop();
      finish?.();
    }
  }
  try { tick(); }
  catch (error) { stop(); throw error; }
  if (!stopped) timer = setInterval(() => {
    try { tick(); }
    catch (error) { stop(); finish?.(error); }
  }, 25);
  return {stop};
}
