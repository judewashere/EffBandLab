// Clip positions, lengths and take ranges are integer PROJECT frames. All
// ranges exclude the right edge. A source's frame 0 is its first untrimmed
// sample, converted at the same phase as the studio's continuous layer mix.
const maxClips = 128;
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const validRate = n => Number.isFinite(n) && n >= 8000 && n <= 384000;
const endOf = c => c.start + c.length;
const sameClip = (a,b) => a === b || Object.keys(a).every(k => a[k] === b[k]);
const stop = (ok, message) => { if (!ok) throw new RangeError(message); };

function takeOf(item, index, rate, limit) {
  const {track, trimStart = 0, trimEnd = 0, offset = 0} = item;
  stop(validRate(track?.sampleRate) && track.left instanceof Float32Array &&
    (track.channels === 1 || (track.channels === 2 && track.right instanceof Float32Array &&
    track.right.length === track.left.length)), 'Choose a mono or stereo source.');
  stop([offset, trimStart, trimEnd].every(x => Number.isFinite(x) && x >= 0), 'Invalid layer timing.');
  const from = Math.round(trimStart * track.sampleRate);
  const length = track.left.length - from - Math.round(trimEnd * track.sampleRate);
  const start = Math.round(offset * rate);
  const frames = Math.max(1, Math.round(length * (rate / track.sampleRate)));
  stop(length > 0 && start + frames <= limit, 'This source is outside the timeline.');
  return Object.freeze({index, track, from, length, start, frames,
    name:item.name || track.title || 'Layer ' + (index + 1)});
}

// Raise and lower a smooth complementary pair. Two identical overlapping
// takes keep the same amplitude, even with a very short transition.
function edge(at, width) {
  if (width < 2 || at >= width - 1) return 1;
  return .5 - .5 * Math.cos(Math.PI * at / (width - 1));
}

export function clipEnvelope(clip, frame) {
  return edge(clip.lead + frame, clip.fadeIn) * edge(clip.tail + clip.length - 1 - frame, clip.fadeOut);
}

// Keep the original envelope phase on both sides of a split. Splitting
// during either fade, or splitting a fragment again, must sound identical.
function part(clip, start, end, id = clip.id) {
  const left = start - clip.start, right = endOf(clip) - end;
  const lead = clip.lead + left, tail = clip.tail + right;
  const fadeIn = lead >= clip.fadeIn ? 0 : clip.fadeIn;
  const fadeOut = tail >= clip.fadeOut ? 0 : clip.fadeOut;
  return {...clip, id, start, length:end - start, from:clip.from + left, fadeIn, fadeOut,
    lead:fadeIn ? lead : 0, tail:fadeOut ? tail : 0};
}

function pair(a, b) {
  if (a.start > b.start) [a,b] = [b,a];
  const overlap = endOf(a) - b.start;
  return a.start < b.start && endOf(a) < endOf(b) && overlap >= 2 ? {a,b,overlap} : null;
}

export function createArrangement(project, selected = 0, frameLimit = 36000000) {
  stop(validRate(project?.rate) && Array.isArray(project.items) && integer(project.items.length, 1, 16),
    'Choose between one and sixteen source takes.');
  stop(integer(frameLimit, 1, 345600000), 'Invalid timeline length.');
  const rate = project.rate;
  let sources = Object.freeze(project.items.map((x,i) => takeOf(x,i,rate,frameLimit)));
  // Extending the end of the list leaves every existing clip and history
  // entry tied to its original source index. Validate the whole batch first.
  function appendSources(items) {
    stop(Array.isArray(items) && items.length + sources.length <= 16,'Too many source takes.');
    const added = items.map((item,i) => takeOf(item,sources.length+i,rate,frameLimit));
    sources = Object.freeze([...sources,...added]);
  }
  const sourceIndex = typeof selected === 'number' ? selected : project.items.indexOf(selected);
  stop(integer(sourceIndex, 0, sources.length - 1), 'Select a layer to edit.');
  const initial = sources[sourceIndex], past = [], future = [];
  let next = 0, revision = 0, group = null;
  function clip(source, from, to, start) {
    stop(integer(source, 0, sources.length - 1) && integer(from, 0, sources[source].frames - 1) &&
      integer(to, from + 1, sources[source].frames), 'Choose a section inside the take.');
    return {id:++next, source, from, start, length:to - from, gainDb:0, fadeIn:0, fadeOut:0, lead:0, tail:0};
  }
  const original = Object.freeze([Object.freeze(clip(sourceIndex, 0, initial.frames, initial.start))]);
  let clips = original, active = clips[0].id;
  const current = () => clips.find(c => c.id === active);
  function commit(rows, id, key = null) {
    stop(rows.length <= maxClips, 'Use up to 128 clips in one arrangement.');
    let work = 0;
    for (const row of rows) {
      stop(integer(row.start, 0, frameLimit - 1) && integer(row.length, 1, frameLimit - row.start),
        'Move the clip earlier or shorten it to fit the timeline.');
      stop(integer(row.from, 0, sources[row.source].frames - row.length), 'The clip extends beyond its take.');
      stop(Number.isFinite(row.gainDb) && row.gainDb >= -60 && row.gainDb <= 12,
        'Set clip gain between −60 and +12 dB.');
      work += row.length;
    }
    stop(work <= frameLimit * 8, 'Shorten the arrangement or remove some overlapping clips.');
    if (!key || group !== key) {
      past.push({clips,active});
      if (past.length > 96) past.shift();
    }
    group = key;
    future.length = 0;
    clips = Object.freeze(rows.map(Object.freeze));
    active = id;
    ++revision;
    return current();
  }
  function travel(before, after) {
    if (!before.length) return false;
    after.push({clips,active});
    ({clips,active} = before.pop());
    group = null;
    ++revision;
    return true;
  }
  function select(id) {
    stop(clips.some(c => c.id === id), 'Select a clip.');
    group = null;
    active = id;
    return current();
  }
  function edit(changes, key) {
    const c = current();
    // During a trim drag use the envelope from pointer-down. A temporary
    // very short selection must not erase the rest of a long fade.
    const gesture = key && key === group ? past.at(-1) : null;
    const originalClip = gesture ? gesture.clips.find(row => row.id === c.id) : c;
    const {start = c.start, from = c.from, length = c.length, gainDb = c.gainDb} = changes;
    const after = {...c, start, from, length, gainDb};
    for (const [field,phase] of [['fadeIn','lead'], ['fadeOut','tail']]) {
      if (changes[field] !== undefined) {
        stop(integer(changes[field], 0, length), 'A fade must fit inside the clip.');
        after[field] = changes[field];
        after[phase] = 0;
      } else if (length !== originalClip.length || from !== originalClip.from) {
        after[field] = Math.min(length, originalClip[field] - originalClip[phase]);
        after[phase] = 0;
      } else if (gesture) {
        after[field] = originalClip[field];
        after[phase] = originalClip[phase];
      }
    }
    if (sameClip(c,after)) return c;
    if (gesture && sameClip(originalClip,after)) {
      clips = past.pop().clips;
      group = null;
      ++revision;
      return current();
    }
    return commit(clips.map(row => row === c ? after : row), c.id, key);
  }
  function split(frame) {
    const c = current();
    stop(integer(frame, c.start + 1, endOf(c) - 1), 'Place the playhead inside the selected clip.');
    const first = part(c, c.start, frame), second = part(c, frame, endOf(c), ++next);
    return commit(clips.flatMap(row => row === c ? [first,second] : [row]), second.id);
  }
  function remove() {
    stop(clips.length > 1, 'Keep at least one clip.');
    const i = clips.indexOf(current());
    const rows = clips.filter(c => c.id !== active);
    return commit(rows, rows[Math.min(rows.length - 1, i)].id);
  }
  function duplicate(start = endOf(current())) {
    const copy = {...current(), start, id:++next};
    return commit([...clips,copy], copy.id);
  }
  function add(source, from, to, start) {
    const row = clip(source, from, to, start);
    return commit([...clips,row], row.id);
  }
  function neighbors() {
    const c = current();
    return clips.filter(other => pair(c,other)).sort((x,y) => x.start - y.start);
  }
  function crossfade(id) {
    const c = current(), other = clips.find(x => x.id === id);
    const match = other && pair(c,other);
    stop(match, 'Overlap the end of one clip with the start of another.');
    const {a,b,overlap} = match;
    return commit(clips.map(row => row === a ? {...a,fadeOut:overlap,tail:0} :
      row === b ? {...b,fadeIn:overlap,lead:0} : row), c.id);
  }
  // Punch a time-aligned section into the output. Only material inside the
  // chosen interval changes. Both transition handles use available original
  // samples, so no edit slips the remaining performance earlier or later.
  function comp(source, from, to, smooth = 0) {
    stop(integer(smooth, 0, frameLimit), 'Choose a shorter crossfade.');
    const row = clip(source, from, to, sources[source]?.start + from);
    const start = row.start, end = endOf(row), rows = [];
    const width = Math.min(smooth, Math.floor(row.length / 2));
    const crossing = at => clips.filter(c => c.start < at && endOf(c) > at);
    const left = crossing(start), right = crossing(end);
    // Don't replace an existing fade that reaches beyond the punch.
    if (left.length === 1 && endOf(left[0]) - start + left[0].tail >= left[0].fadeOut)
      row.fadeIn = Math.min(width, endOf(left[0]) - start);
    if (right.length === 1 && end - right[0].start + right[0].lead >= right[0].fadeIn)
      row.fadeOut = Math.min(width, end - right[0].start);
    if (row.fadeIn < 2) row.fadeIn = 0;
    if (row.fadeOut < 2) row.fadeOut = 0;
    for (const c of clips) {
      if (endOf(c) <= start || c.start >= end) { rows.push(c); continue; }
      if (c.start < start) {
        const before = part(c, c.start, start + row.fadeIn);
        if (row.fadeIn) { before.fadeOut = row.fadeIn; before.tail = 0; }
        rows.push(before);
      }
      if (endOf(c) > end) {
        const after = part(c, end - row.fadeOut, endOf(c), c.start < start ? ++next : c.id);
        if (row.fadeOut) { after.fadeIn = row.fadeOut; after.lead = 0; }
        rows.push(after);
      }
    }
    return commit([...rows,row], row.id);
  }

  return Object.freeze({
    rate, get sources() { return sources; }, appendSources, frameLimit, sourceIndex,
    get clips() { return clips; }, get selected() { return current(); },
    get dirty() { return clips !== original; }, get revision() { return revision; },
    get canUndo() { return !!past.length; }, get canRedo() { return !!future.length; },
    get first() { return Math.min(...clips.map(c => c.start)); },
    get end() { return Math.max(...clips.map(endOf)); },
    select, edit, split, remove, duplicate, add, neighbors, crossfade, comp,
    undo:() => travel(past,future), redo:() => travel(future,past), endEdit() { group = null; }
  });
}

// Quantize against the origin, avoiding cumulative error for fractional
// frame counts per beat. Typing an exact time bypasses this magnetic grid.
export function arrangeSnap(frame, rate, {snap, bpm, division}) {
  if (!snap) return Math.round(frame);
  stop(validRate(rate) && integer(bpm, 30, 300) && [1,2,4].includes(division), 'Invalid tempo grid.');
  const scale = rate * 60, steps = bpm * division;
  return Math.round(Math.round(frame * steps / scale) * scale / steps);
}

// A take audition is independent of all clip edits. Export and output
// preview call this same function, before any studio effects or mastering.
export async function renderArrangement(editor, {mixLayers, signal, onProgress, audition} = {}) {
  const {sources,rate,frameLimit} = editor;
  let clips = editor.clips;
  if (audition) {
    const {source,from,to} = audition, take = sources[source];
    stop(take && integer(from, 0, take.frames - 1) && integer(to, from + 1, take.frames), 'Choose a take range.');
    clips = [{source, from, start:take.start + from, length:to - from, gainDb:0,
      fadeIn:0, fadeOut:0, lead:0, tail:0}];
  }
  const check = () => {
    if (signal?.aborted) throw new DOMException('Timeline render cancelled.', 'AbortError');
  };
  const start = Math.min(...clips.map(c => c.start)), frames = Math.max(...clips.map(endOf)) - start;
  const direct = [], converted = new Map();
  let units = frames;
  for (const c of clips) {
    const take = sources[c.source];
    const row = {...c, gain:10 ** (c.gainDb / 20)};
    units += c.length;
    if (take.track.sampleRate === rate) direct.push({...row, data:take.track, at:take.from + c.from});
    else {
      if (!converted.has(take)) {
        converted.set(take, []);
        units += take.frames;
      }
      converted.get(take).push(row);
    }
  }
  let done = 0, stamp = performance.now();
  const progress = extra => { check(); onProgress?.((done + extra) / units); check(); };
  async function advance(n) {
    done += n;
    progress(0);
    if (done < units && performance.now() - stamp >= 8) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
      stamp = performance.now();
      check();
    }
  }
  progress(0);
  const left = new Float32Array(frames), right = new Float32Array(frames);
  const block = Math.min(frames, 32768);
  const l = new Float64Array(block), r = new Float64Array(block);
  let peak = 0;
  let hasPriorTakes = false;
  async function write(rows, final) {
    // Keep high precision through overlapping voices while reusing one
    // stereo page. Silence between sparse clips needs no extra buffers.
    rows.sort((a,b) => a.start-b.start);
    for (let page = 0; page < frames; page += block) {
      const n = Math.min(block,frames - page), at = page + start;
      const active = rows.filter(c => c.start < at + n && endOf(c) > at);
      if (!final && !active.length) continue;
      l.set(left.subarray(page,page+n));
      r.set(right.subarray(page,page+n));
      let occupied = hasPriorTakes ? at+n : at;
      for (const c of active) {
        const a = c.data.left, b = c.data.channels === 1 ? a : c.data.right;
        const first = Math.max(at,c.start), after = Math.min(at+n,endOf(c));
        let pos = first - c.start, j = first - at;
        // Unity clips can be copied verbatim, including signed zeroes.
        if (first >= occupied && c.gain === 1 && !c.fadeIn && !c.fadeOut) {
          const lo = c.at+pos, hi = lo+after-first;
          l.set(a.subarray(lo,hi),j);
          r.set(b.subarray(lo,hi),j);
        } else for (let i = first; i < after; ++i, ++pos, ++j) {
          const g = c.gain * clipEnvelope(c, pos);
          if (i >= occupied) {
            l[j] = a[c.at + pos] * g;
            r[j] = b[c.at + pos] * g;
          } else {
            l[j] += a[c.at + pos] * g;
            r[j] += b[c.at + pos] * g;
          }
        }
        occupied = Math.max(occupied,after);
        await advance(after - first);
      }
      for (let i = 0; i < n; ++i) {
        const x = Math.fround(l[i]), y = Math.fround(r[i]);
        if (!Number.isFinite(x) || !Number.isFinite(y))
          throw new RangeError('The arrangement contains invalid audio. Check the sources and gain.');
        left[page+i] = x;
        right[page+i] = y;
        if (final) peak = Math.max(peak, Math.abs(x), Math.abs(y));
      }
      if (final) await advance(n);
    }
    hasPriorTakes = true;
  }
  // Convert a continuous, trimmed source once per render. Converting each
  // split independently would reset the sinc filter and shift positions.
  // Only one converted take must be resident alongside the output at once.
  let remaining = converted.size;
  if (!remaining) await write(direct, true);
  for (const [take, rows] of converted) {
    check();
    stop(typeof mixLayers === 'function', 'Sample rate conversion is unavailable.');
    const track = take.track;
    const data = await mixLayers([{track, trimStart:take.from / track.sampleRate,
      trimEnd:(track.left.length - take.from - take.length) / track.sampleRate}],
      rate, frameLimit, p => progress(p * take.frames), signal, true);
    check();
    stop(data?.sampleRate === rate && data.left?.length === take.frames && data.right?.length === take.frames,
      'The converted take has an unexpected length.');
    await advance(take.frames);
    const prepared = rows.map(row => ({...row, data, at:row.from}));
    const final = --remaining === 0;
    await write(final ? [...prepared,...direct] : prepared, final);
  }
  check();
  return {left, right, sampleRate:rate, channels:2, offset:start / rate, frames, peak};
}
