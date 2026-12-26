import { createArrangement, renderArrangement, arrangeSnap, clipEnvelope } from './engine/arrange.js';
import { element, rateLabel } from './visuals.js';

const $ = element;
const clamp = (n,a,b) => Math.max(a,Math.min(n,b));
const end = c => c.start+c.length;
const colors = ['#83d8c1','#86bef9','#f1c275','#fa987b','#bcde8b','#86dce7','#ecada3','#c7cad2'];
const color = i => colors[i % colors.length];
const time = s => {
  const ms = Math.round(s*1000);
  return Math.floor(ms/60000)+':'+(ms%60000/1000).toFixed(3).padStart(6,'0');
};
const number = (x, digits = 6) => String(+x.toFixed(digits));
const icon = id => '<svg aria-hidden="true"><use href="#i-'+id+'"></use></svg>';
const hint = 'Tap the ruler to place the playhead. Drag a clip or either edge to edit.';
const compHint = 'Drag across a take, then use that section to replace the same time in the edit.';
const ns = 'http://www.w3.org/2000/svg';

function layout(dialog) {
  // Only static labels and internal symbol names enter this template.
  // Recording titles and all file metadata are assigned as text nodes.
  const field = (id,label,suffix = '',step = 'any') => '<label>'+label+' <small>'+suffix+
    '</small><input type="number" inputmode="decimal" id="arr'+id+'" step="'+step+'"></label>';
  dialog.innerHTML = `
    <header class="arrHeader">
      <h1 id="arrangeTitle" tabindex="-1" autofocus>${icon('arrange')}Timeline</h1>
      <span id="arrRate"></span>
      <div class="arrHistory">
        <button type="button" id="arrReset" class="plain" title="Start over" aria-label="Start over">${icon('reset')}</button>
        <button type="button" id="arrUndo" title="Undo" aria-label="Undo timeline edit">${icon('undo')}</button>
        <button type="button" id="arrRedo" title="Redo" aria-label="Redo timeline edit">${icon('undo')}</button>
        <button type="button" class="plain" id="arrClose" aria-label="Close timeline">${icon('close')}</button>
      </div>
    </header>
    <div class="arrBody">
      <div class="arrTransport">
        <button type="button" id="arrStart" aria-label="Return to start">${icon('start')}</button>
        <button type="button" id="arrPlay">${icon('play')}<span>Play</span></button>
        <output id="arrClock" aria-label="Playhead" aria-live="off"></output>
        <span id="arrTempo"></span>
        <button type="button" id="arrSnap" aria-pressed="false">Snap</button>
        <div class="arrZoom">
          <button type="button" id="arrOut" aria-label="Zoom out">−</button>
          <button type="button" id="arrFit" aria-label="Fit full timeline">Fit</button>
          <button type="button" id="arrIn" aria-label="Zoom in">+</button>
        </div>
      </div>
      <div class="arrBoard">
        <div class="arrStrip arrScale"><span>Time</span><div id="arrRuler"></div></div>
        <div id="arrLanes"></div>
        <div class="arrOverlay"><div id="arrLines"></div><div id="arrHead"></div></div>
      </div>
      <input type="range" id="arrScroll" min="0" step="1" hidden aria-label="Pan the timeline">
      <div class="arrTools">
        <div class="segment">
          <button type="button" id="arrEdit">Clips</button>
          <button type="button" id="arrComp">Comp takes</button>
        </div>
        <label class="arrPosition">Playhead<input type="number" step="any" min="0" id="arrCursor" inputmode="decimal"></label>
        <select id="arrUnits" aria-label="Time units">
          <option value="s">Seconds</option><option value="f">Frames</option>
        </select>
      </div>
      <section id="arrClips" aria-label="Edit clip">
        <div class="arrActions">
          <select id="arrClip" aria-label="Selected clip"></select>
          <button type="button" id="arrSplit" title="Split at the playhead (S)">Split</button>
          <button type="button" id="arrCopy">Duplicate</button>
          <button type="button" id="arrFade">Crossfade</button>
          <button type="button" id="arrDelete">Delete</button>
        </div>
        <div id="arrPair" hidden>
          <select id="arrOther" aria-label="Choose the overlapping clip"></select>
          <button type="button" id="arrApplyFade">Apply crossfade</button>
        </div>
        <div class="arrFields">
          ${field('At','Position')}${field('From','Take in')}${field('To','Take out')}
          ${field('Gain','Gain','dB')}${field('FadeIn','Fade in','ms')}${field('FadeOut','Fade out','ms')}
        </div>
      </section>
      <section id="arrTakes" aria-label="Build a comp" hidden>
        <div class="arrRange">
          <label>Source take<select id="arrTake"></select></label>
          ${field('A','Start')}${field('B','End')}${field('Join','Blend','ms')}
        </div>
        <div class="arrPunch">
          <button type="button" id="arrWhole">Full take</button>
          <button type="button" id="arrSolo">Listen</button>
          <button type="button" id="arrInsert">Add at playhead</button>
          <button type="button" id="arrUse">Use section</button>
        </div>
      </section>
      <p id="arrStatus" role="status"></p>
    </div>
    <footer class="arrFooter">
      <p id="arrInfo"></p>
      <div id="arrFinish">
        <button type="button" id="arrReplace">Replace…</button>
        <button type="button" id="arrAdd" class="primary">${icon('add')}Add layer</button>
      </div>
      <div id="arrConfirm" hidden>
        <button type="button" id="arrCancel">Cancel</button>
        <button type="button" id="arrAccept">Replace layer</button>
      </div>
      <button type="button" id="arrAbort" hidden>Cancel render</button>
    </footer>`;
}

// Cache the sample peak of each 128-frame block. Long sources are scanned
// incrementally. A sparse first pass makes the editor usable immediately.
const overviews = new WeakMap(), paths = new WeakMap(), stride = 128;
async function buildOverview(track, signal) {
  if (overviews.has(track)) return;
  const a = track.left, b = track.channels === 1 ? a : track.right;
  const peaks = new Float32Array(Math.ceil(a.length / stride));
  let mark = performance.now();
  for (let i = 0; i < peaks.length; ++i) {
    let peak = 0;
    const stop = Math.min((i+1)*stride,a.length);
    for (let j = i*stride; j < stop; ++j) peak = Math.max(peak,Math.abs(a[j]),Math.abs(b[j]));
    peaks[i] = peak;
    if (!(i%1024) && performance.now()-mark >= 6) {
      await new Promise(resolve => setTimeout(resolve,0));
      if (signal.aborted) return;
      mark = performance.now();
    }
  }
  overviews.set(track,peaks);
}
function waveform(take, clip, lo, hi, pixels) {
  const svg = document.createElementNS(ns,'svg');
  const path = document.createElementNS(ns,'path');
  const width = clamp(Math.ceil(pixels),2,1600);
  svg.setAttribute('viewBox','0 0 '+width+' 64');
  svg.setAttribute('preserveAspectRatio','none');
  svg.setAttribute('aria-hidden','true');
  const {track,from,frames,length} = take;
  const a = track.left, b = track.channels === 1 ? a : track.right;
  const peaks = overviews.get(track);
  const gain = clip ? 10**(clip.gainDb/20) : 1;
  // While dragging, stationary takes and unchanged envelopes can reuse
  // their paths. Bound this cache even when zooming through a long file.
  const key = [lo,hi,width,gain,clip?.fadeIn,clip?.fadeOut,clip?.lead,clip?.tail,
    clip?.from,clip?.length].join('/');
  let cache = paths.get(take);
  if (cache?.has(key)) return cache.get(key).cloneNode(true);
  const step = (hi-lo)/width;
  let shape = '', line = '';
  for (let x = 0; x < width; ++x) {
    const pos = lo + x*step;
    const first = from + Math.min(length-1,Math.floor(pos*length/frames));
    const last = from + Math.min(length,Math.ceil((pos+step)*length/frames));
    const skip = peaks ? 1 : Math.max(1,Math.floor((last-first)/32));
    let peak = 0;
    for (let i = first; i < last;) {
      if (peaks && i%stride === 0 && i+stride <= last) {
        peak = Math.max(peak,peaks[i/stride]);
        i += stride;
      } else {
        peak = Math.max(peak, Math.abs(a[i]), Math.abs(b[i]));
        i += skip;
      }
    }
    const env = clip ? clipEnvelope(clip, Math.round(pos-clip.from)) : 1;
    const amp = Math.min(31, Math.round(31*Math.sqrt(peak*gain)*env));
    shape += 'M'+x+' '+(32-amp)+'v'+Math.max(1,amp*2);
    if (clip && (clip.fadeIn || clip.fadeOut) && (x%2 === 0 || x === width-1))
      line += (x ? 'L':'M')+x+' '+number(61-58*env,2);
  }
  path.setAttribute('d',shape);
  svg.append(path);
  if (line) {
    const curve = document.createElementNS(ns,'path');
    curve.setAttribute('d',line);
    curve.setAttribute('class','arrEnvelope');
    svg.append(curve);
  }
  if (peaks) {
    if (!cache) paths.set(take, cache = new Map());
    if (cache.size === 6) cache.delete(cache.keys().next().value);
    cache.set(key,svg.cloneNode(true));
  }
  return svg;
}

export function bindArrange({preview,mixer,frameLimit,commitLive,showLayers,report,getTempo,
  mixLayers,getEngine,keepScratch,commit}) {
  const dialog = $('arrange'), trigger = $('showArrange');
  layout(dialog);
  const lanes = $('arrLanes'), ruler = $('arrRuler'), pan = $('arrScroll');
  let draft, session, editor, tempo, range, view, cursor, comp, drag, job, building;
  let active, rendered, confirming = false, committing = false, busy = true, launching = false;
  let tick = 0, paint = 0, issue = '', guidance = '';
  const scratch = new WeakMap(), suspended = new WeakMap();
  const hasDraft = () => !!(session && !session.scratch ? !session.applied && editor?.dirty : draft?.editor.dirty);
  let guarding;
  function leave(event) { event.preventDefault(); event.returnValue = true; }
  function trackDraft() {
    const pending = hasDraft();
    if (pending === guarding) return;
    guarding = pending;
    if (pending) window.addEventListener('beforeunload',leave);
    else window.removeEventListener('beforeunload',leave);
    trigger.toggleAttribute('data-draft',pending);
    trigger.title = pending ? 'Continue the timeline draft' : 'Arrange clips and combine takes';
  }
  const buttons = [...dialog.querySelectorAll('button,input,select')];
  const source = () => editor.sources[range.source];
  const unit = () => $('arrUnits').value === 'f' ? 1 : editor.rate;
  const screen = frame => (frame-view.start)/view.length;
  const unitText = frame => number(frame/unit());
  const grid = frame => clamp(arrangeSnap(frame,editor.rate,tempo),0,frameLimit);
  const content = () => Math.max(editor.end,...editor.sources.map(t => t.start + t.frames));
  const extent = () => Math.min(frameLimit,Math.max(content(),cursor) + Math.ceil(content()*.04));
  const blocked = () => !editor || !!job || confirming || committing;
  const set = (id,value) => { $(id).value = String(value); };
  function footer() {
    if (job) return;
    // The editor body scrolls independently on small screens. Keep
    // validation and commit failures visible next to the action buttons.
    const warning = issue && !confirming;
    $('arrInfo').textContent = warning ? issue : guidance;
    $('arrInfo').classList.toggle('warning',!!warning);
  }
  const message = (text, error = false) => {
    issue = error ? text : '';
    $('arrStatus').textContent = text;
    $('arrStatus').classList.toggle('warning',error);
    footer();
  };
  const problem = error => {
    if (error?.name !== 'AbortError') message(error?.message || 'Could not finish this edit.',true);
  };
  function menu(id, rows, selected) {
    const list = $(id), options = list.options;
    if (options.length !== rows.length || rows.some(([value,label],i) =>
      options[i].value !== String(value) || options[i].textContent !== label)) {
      list.replaceChildren(...rows.map(([value,label]) => {
        const option = document.createElement('option');
        option.textContent = label;
        option.value = String(value);
        return option;
      }));
    }
    set(id,selected);
  }
  const takeName = i => session.items[i].name || editor.sources[i].name;
  const name = c => takeName(c.source);
  const description = c => (editor.clips.indexOf(c)+1)+' · '+name(c);
  function rows() {
    const stack = [];
    for (const c of [...editor.clips].sort((a,b)=>a.start-b.start)) {
      let lane = stack.find(r => end(r.at(-1)) <= c.start);
      if (!lane) stack.push(lane = []);
      lane.push(c);
    }
    return stack;
  }
  function place(el, left, right) {
    el.style.left = 100*clamp(left,0,1)+'%';
    el.style.width = 100*(clamp(right,0,1)-clamp(left,0,1))+'%';
  }
  function drawTicks() {
    const width = ruler.clientWidth || 700;
    const beat = 60 * editor.rate / tempo.bpm;
    const division = beat/tempo.division;
    const spacing = view.length/Math.max(1,width/18);
    const count = Math.ceil(spacing/division);
    const stride = count <= 1 ? 1 : count <= tempo.division ? tempo.division :
      tempo.beats*tempo.division * Math.ceil(count/(tempo.beats*tempo.division));
    // On a deep zoom there may be no beats in view. Fall back to evenly
    // spaced time or frame ticks, while keeping snap and typed times exact.
    const rhythmic = tempo.snap && view.length >= division*2;
    const frames = unit() === 1 || view.length < editor.rate*.08;
    const scale = frames ? 1 : editor.rate;
    const base = 10**Math.floor(Math.log10(spacing/scale));
    const step = rhythmic ? division*stride : Math.max(1,base*scale*
      [1,2,5,10].find(x => x*base >= spacing/scale));
    const ticks = document.createDocumentFragment(), grid = document.createDocumentFragment();
    let last = -90;
    for (let i = Math.ceil(view.start/step); i*step < view.start+view.length; ++i) {
      const frame = Math.round(i*step), x = screen(frame);
      const beatIndex = Math.floor(i*stride/tempo.division);
      const sub = i*stride % tempo.division;
      const bar = rhythmic ? !sub && beatIndex % tempo.beats === 0 : i%5 === 0;
      const line = document.createElement('i');
      line.style.left = 100*x+'%';
      if (bar) line.className = 'arrBar';
      grid.append(line);
      const text = rhythmic ? (Math.floor(beatIndex/tempo.beats)+1)+'.'+(beatIndex%tempo.beats+1)+
        (sub ? '.'+(sub+1) : '') : frames ? frame+'f' : number(frame/editor.rate,5)+'s';
      if (x*width-last < 80 || x*width > width-8-text.length*7) continue;
      const label = document.createElement('span');
      label.style.left = 100*x+'%';
      label.textContent = text;
      ticks.append(label);
      last = x*width;
    }
    ruler.replaceChildren(ticks);
    $('arrLines').replaceChildren(grid);
  }
  function strip(label, sourceIndex) {
    const el = document.createElement('div');
    el.className = 'arrStrip';
    const heading = document.createElement(sourceIndex === undefined ? 'span' : 'button');
    heading.textContent = label;
    heading.title = label;
    if (sourceIndex !== undefined) {
      heading.type = 'button';
      heading.dataset.take = sourceIndex;
      heading.style.setProperty('--take',color(sourceIndex));
      heading.setAttribute('aria-pressed',String(sourceIndex === range.source));
      heading.disabled = blocked();
    }
    const lane = document.createElement('div');
    lane.className = 'arrLane';
    el.append(heading,lane);
    return {el,lane};
  }
  function draw() {
    if (!editor || !dialog.open) return;
    const width = ruler.clientWidth || 700, fragment = document.createDocumentFragment();
    const left = view.start, right = left + view.length;
    const visible = (start,stop) => start < right && stop > left;
    drawTicks();
    for (const [i,clips] of rows().entries()) {
      const {el,lane} = strip(i ? 'Overlap '+i : 'Edit');
      for (const c of clips) {
        if (!visible(c.start,end(c))) continue;
        const button = document.createElement('button'), take = editor.sources[c.source];
        button.type = 'button';
        button.dataset.clip = c.id;
        button.disabled = blocked();
        button.className = 'arrRegion';
        button.style.setProperty('--take',color(c.source));
        button.setAttribute('aria-pressed',String(c === editor.selected));
        button.title = description(c)+' · '+time(c.start/editor.rate)+' – '+time(end(c)/editor.rate);
        button.setAttribute('aria-label',button.title);
        const lo = Math.max(0,left-c.start), hi = Math.min(c.length,right-c.start);
        place(button,screen(c.start),screen(end(c)));
        const label = document.createElement('span');
        label.textContent = name(c)+(c.gainDb ? ' · '+(c.gainDb>0?'+':'')+c.gainDb+' dB' : '');
        const pixels = (hi-lo)/view.length*width;
        button.append(label,waveform(take,c,c.from+lo,c.from+hi,pixels));
        if (pixels > 54 && c === editor.selected) {
          for (const edge of ['left','right']) {
            if (edge === 'left' ? lo : hi !== c.length) continue;
            const handle = document.createElement('i');
            handle.dataset.edge = edge;
            button.append(handle);
          }
        }
        lane.append(button);
      }
      fragment.append(el);
    }
    if (comp) for (const take of editor.sources) {
      const {el,lane} = strip((take.index+1)+' · '+takeName(take.index),take.index);
      if (visible(take.start,take.start+take.frames)) {
        const region = document.createElement('div');
        region.className = 'arrRegion arrSource';
        region.dataset.source = take.index;
        region.style.setProperty('--take',color(take.index));
        const lo = Math.max(0,left-take.start), hi = Math.min(take.frames,right-take.start);
        place(region,screen(take.start),screen(take.start+take.frames));
        region.append(waveform(take,null,lo,hi,(hi-lo)/view.length*width));
        lane.append(region);
        if (take === source() && visible(range.start,range.end)) {
          const band = document.createElement('div');
          band.className = 'arrSelection';
          place(band,screen(range.start),screen(range.end));
          lane.append(band);
        }
      }
      fragment.append(el);
    }
    const focus = lanes.contains(document.activeElement) ? document.activeElement.dataset : null;
    lanes.replaceChildren(fragment);
    if (!drag && focus) {
      if (focus?.clip) lanes.querySelector('[data-clip="'+focus.clip+'"]')?.focus({preventScroll:true});
      if (focus?.take) lanes.querySelector('[data-take="'+focus.take+'"]')?.focus({preventScroll:true});
    }
    pan.hidden = view.length >= extent();
    pan.max = Math.max(0,extent()-view.length);
    pan.value = view.start;
    $('arrIn').disabled = blocked() || view.length <= 8;
    $('arrOut').disabled = blocked() || pan.hidden;
    playhead();
  }
  function repaint() {
    if (editor && !paint) paint = requestAnimationFrame(() => { paint = 0; draw(); });
  }
  function playhead(at = cursor) {
    const x = screen(at);
    $('arrHead').style.left = x*100+'%';
    $('arrHead').hidden = x < 0 || x > 1;
    $('arrClock').textContent = time(at/editor.rate);
  }
  function viewport(from, length) {
    const max = extent();
    length = clamp(Math.round(length),Math.min(8,max),max);
    view = {length,start:clamp(Math.round(from),0,max-length)};
    draw();
  }
  function focusFrame(frame) {
    if (frame < view.start || frame > view.start+view.length)
      viewport(frame-view.length/2,view.length);
    else playhead();
  }
  function fit() { viewport(0,extent()); }
  function zoom(factor) {
    const pivot = clamp(screen(cursor),.1,.9);
    const length = Math.max(8,view.length*factor);
    viewport(view.start+pivot*(view.length-length),length);
  }
  function refresh() {
    if (!editor) return;
    trackDraft();
    const c = editor.selected, locked = blocked();
    for (const field of buttons) field.disabled = locked;
    $('arrAbort').hidden = !job || committing;
    $('arrAbort').disabled = committing;
    $('arrClose').disabled = committing;
    $('arrCancel').disabled = $('arrAccept').disabled = !!job;
    $('arrUndo').disabled = locked || !editor.canUndo;
    $('arrRedo').disabled = locked || !editor.canRedo;
    $('arrReset').disabled = locked || (!editor.dirty && editor.sourceIndex === session.baseline);
    $('arrPlay').querySelector('span').textContent = active && !active.solo ? 'Pause' : 'Play';
    $('arrPlay').querySelector('use').setAttribute('href',active && !active.solo ? '#i-pause' : '#i-play');
    $('arrSolo').textContent = active?.solo ? 'Stop' : 'Listen';
    $('arrEdit').setAttribute('aria-pressed',String(!comp));
    $('arrComp').setAttribute('aria-pressed',String(comp));
    $('arrSnap').setAttribute('aria-pressed',String(tempo.snap));
    $('arrTempo').textContent = tempo.bpm+' BPM · '+tempo.beats+'/4';
    $('arrSnap').title = 'Snap to '+(tempo.division===1?'each beat':tempo.division===2?'half beats':'quarter beats');
    $('arrRate').textContent = rateLabel(editor.rate);
    $('arrTakes').hidden = !comp;
    $('arrClips').hidden = comp;
    $('arrSplit').disabled = locked || cursor <= c.start || cursor >= end(c);
    $('arrDelete').disabled = locked || editor.clips.length === 1;
    const other = editor.neighbors();
    $('arrFade').disabled = locked || !other.length;
    $('arrFade').title = other.length ? 'Blend overlapping ends' : 'Overlap two clip ends first';
    $('arrPair').hidden = true;
    const alternates = session.scratch ? (keepScratch?.() || 0) : 0;
    const full = mixer.count+alternates >= 8;
    $('arrAdd').disabled = locked || full;
    $('arrReplace').hidden = !session.target;
    $('arrReplace').disabled = locked || !editor.dirty;
    $('arrFinish').hidden = confirming || !!job;
    $('arrConfirm').hidden = !confirming || !!job;
    $('arrAccept').textContent = confirming === 'reset' ? 'Start over' : 'Replace layer';
    if (!job) {
      guidance = confirming === 'reset' ? 'Discard this draft and start from “'+takeName(session.baseline)+'”?' :
        confirming ? 'Replace “'+session.target.name+'”? Use Undo in Layers to restore it.' :
        full ? 'No room for this edit. Replace a layer or make space first.' :
        session.scratch ? (alternates ? 'Adds the comp and '+alternates+' muted '+(alternates === 1 ? 'take.' : 'takes.') :
          'Adds just the comp. Unused takes will not be included in the layer.') :
        'Add keeps the sources muted. Apply edits before backing up or changing sources.';
      footer();
    }
    menu('arrClip',editor.clips.map(row => [row.id,description(row)]),c.id);
    set('arrTake',range.source);
    for (const [id,frame] of [['arrCursor',cursor],['arrAt',c.start],['arrFrom',c.from],
      ['arrTo',c.from+c.length],['arrA',range.start],['arrB',range.end]]) {
      set(id,unitText(frame));
      $(id).step = unit() === 1 ? '1' : 'any';
      $(id).min = 0;
    }
    set('arrGain',c.gainDb);
    set('arrFadeIn',number(Math.min(c.length,c.fadeIn-c.lead)*1000/editor.rate));
    set('arrFadeOut',number(Math.min(c.length,c.fadeOut-c.tail)*1000/editor.rate));
    playhead();
  }
  function update(note, redraw = true) {
    refresh();
    if (redraw) draw();
    if (note) message(note);
  }
  function change(action, note, focus = true) {
    if (blocked()) return;
    silence();
    try {
      const old = editor.revision;
      action();
      if (old !== editor.revision) rendered = null;
      if (focus) {
        const c = editor.selected;
        cursor = c.start;
        if (end(c) > view.start + view.length || c.start < view.start)
          viewport(c.start-view.length*.08,Math.max(view.length,c.length*1.15));
      }
      update(note || (comp ? compHint : hint));
    } catch (error) { update(); problem(error); }
  }
  function changeMode(mode) {
    if (blocked()) return;
    silence();
    comp = mode;
    update(comp ? compHint : hint);
  }
  function chooseTake(index, whole = false) {
    const take = editor.sources[index];
    let a = Math.max(range.start,take.start), b = Math.min(range.end,take.start+take.frames);
    if (whole || b <= a) { a = take.start; b = a+take.frames; }
    range = {source:index,start:a,end:b};
  }
  function takeBounds() {
    return {source:range.source,from:range.start-source().start,to:range.end-source().start};
  }
  function setCursor(frame) {
    if (blocked()) return;
    silence();
    cursor = clamp(frame,0,frameLimit);
    refresh();
    focusFrame(cursor);
  }
  function readNumber(id) {
    const n = $(id).valueAsNumber;
    if (!Number.isFinite(n)) throw new RangeError('Enter a number.');
    return n;
  }
  function readFrame(id) {
    const n = readNumber(id);
    if (n < 0 || n > frameLimit/unit() || (unit() === 1 && !Number.isInteger(n)))
      throw new RangeError('Choose a position within the timeline.');
    return Math.round(n*unit());
  }
  function milliseconds(id) {
    const n = readNumber(id);
    if (n < 0) throw new RangeError('Choose a nonnegative fade time.');
    return Math.round(n*editor.rate/1000);
  }

  function stopPlayback(pause = false) {
    if (!active) return;
    const voice = active;
    active = null;
    cancelAnimationFrame(tick);
    if (pause && !voice.solo) cursor = voice.position();
    voice.node.onended = null;
    const now = voice.context.currentTime, gain = voice.volume.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value,now);
    gain.linearRampToValueAtTime(0,now+.006);
    voice.node.onended = () => { voice.node.disconnect(); voice.volume.disconnect(); };
    try { voice.node.stop(now+.007); } catch { voice.node.onended(); }
    if (editor) refresh();
  }
  function silence() { stopPlayback(); }
  async function renderTask(action) {
    if (!editor || job) return;
    if (issue) message(comp ? compHint : hint);
    const task = job = new AbortController();
    let percent = -1;
    $('arrInfo').textContent = 'Preparing audio…';
    update();
    try {
      await action({signal:task.signal, mixLayers:mixLayers || getEngine?.().mixLayers,
        onProgress:p => {
          const n = Math.floor(p*100);
          if (task !== job || percent === n) return;
          percent = n;
          $('arrInfo').textContent = 'Preparing audio · '+n+'%';
        }});
    } catch (error) {
      if (job === task && error?.name !== 'AbortError') problem(error);
    } finally {
      if (job === task) {
        job = null;
        committing = false;
        update();
      }
    }
  }
  async function output(options) {
    if (rendered) return rendered;
    const result = await renderArrangement(editor,options);
    if (!options.signal.aborted) rendered = result;
    return result;
  }
  async function play(solo = false) {
    if (blocked()) return;
    if (active) {
      const same = active.solo === solo;
      stopPlayback(same);
      if (same) return;
    }
    await renderTask(async options => {
      // Unlock in the originating gesture before any conversion awaits.
      const context = await preview.unlock();
      if (options.signal.aborted) return;
      const audio = solo ? await renderArrangement(editor,{...options,audition:takeBounds()}) : await output(options);
      if (options.signal.aborted || !dialog.open) return;
      const first = Math.round(audio.offset*editor.rate), last = first+audio.frames;
      const at = solo || cursor >= last ? first : Math.max(first,cursor);
      let buffer;
      try { buffer = context.createBuffer(2,last-at,editor.rate); }
      catch { buffer = context.createBuffer(2,last-at,context.sampleRate); }
      buffer.copyToChannel(audio.left.subarray(at-first),0);
      buffer.copyToChannel(audio.right.subarray(at-first),1);
      const node = context.createBufferSource(), volume = context.createGain();
      node.buffer = buffer;
      node.playbackRate.value = editor.rate / buffer.sampleRate;
      node.connect(volume);
      volume.connect(preview.bus);
      const start = context.currentTime, duration = (last-at)/editor.rate;
      const gain = Math.min(1,.94/Math.max(audio.peak,1e-6));
      const ramp = Math.min(.005,duration/3);
      volume.gain.setValueAtTime(0,start);
      volume.gain.linearRampToValueAtTime(gain,start+ramp);
      volume.gain.setValueAtTime(gain,start+duration-ramp);
      volume.gain.linearRampToValueAtTime(0,start+duration);
      const voice = {solo,node,volume,context,position:() =>
        clamp(at+Math.round((context.currentTime-start)*audio.sampleRate),at,last)};
      node.onended = () => {
        node.disconnect();
        volume.disconnect();
        if (active !== voice) return;
        active = null;
        cancelAnimationFrame(tick);
        refresh();
      };
      const animate = () => {
        if (active !== voice) return;
        if (context.state !== 'running') { stopPlayback(true); return; }
        playhead(voice.position());
        tick = requestAnimationFrame(animate);
      };
      try { node.start(); }
      catch (error) { node.disconnect(); volume.disconnect(); throw error; }
      active = voice;
      tick = requestAnimationFrame(animate);
      if (audio.peak > 1) message('Preview level reduced. The layer keeps its original gain.');
    });
  }
  async function apply(replace) {
    if (!editor || job || committing || (replace && !confirming)) return;
    silence();
    confirming = false;
    await renderTask(async options => {
      const audio = await output(options);
      if (options.signal.aborted || !dialog.open) return;
      const {left,right,sampleRate,offset} = audio;
      const isComp = comp || new Set(editor.clips.map(c => c.source)).size > 1;
      const name = Array.from(session.target?.name || editor.sources[0].name).slice(0,54).join('')+
        (isComp?' · Comp':' · Edit');
      const track = {left,right,sampleRate,channels:2,title:name};
      const indices = new Set([editor.sourceIndex,...editor.clips.map(c => c.source)]);
      const ids = session.explicit ? session.ids : [...indices].map(i => session.items[i].id);
      committing = true;
      refresh();
      $('arrInfo').textContent = 'Applying to the studio…';
      const ok = await commit({track,offset,replace,target:session.target,sourceIds:ids,name,scratch:session.scratch});
      if (ok === false) { message('Could not apply the edit. Your draft is still here.',true); return; }
      session.applied = true;
      dialog.close();
      showLayers?.();
    });
  }

  function pointerFrame(event) {
    const box = ruler.getBoundingClientRect();
    return Math.round(view.start+(event.clientX-box.left)/Math.max(1,box.width)*view.length);
  }
  function startDrag(event) {
    if (blocked() || drag || event.button !== 0 || event.target.closest('[data-take]')) return;
    event.preventDefault();
    silence();
    const frame = pointerFrame(event);
    const clip = event.target.closest('[data-clip]'), take = event.target.closest('[data-source]');
    const d = {id:event.pointerId,x:event.clientX,frame,cursor,comp,range:{...range},
      selected:editor.selected.id};
    if (clip) {
      d.clip = editor.select(Number(clip.dataset.clip));
      d.edge = event.target.dataset.edge;
      cursor = clamp(grid(frame),d.clip.start,end(d.clip));
      comp = false;
    } else if (take) {
      chooseTake(Number(take.dataset.source));
      d.source = source();
      d.anchor = clamp(grid(frame),source().start,source().start+source().frames);
    } else {
      d.scrub = true;
      cursor = grid(frame);
    }
    drag = d;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    update(comp ? compHint : hint);
  }
  function moveDrag(event) {
    const d = drag;
    if (!d || event.pointerId !== d.id || blocked()) return;
    if (!d.moved && !d.scrub && Math.abs(event.clientX-d.x) < 3) return;
    d.moved = true;
    const frame = pointerFrame(event);
    if (d.scrub) cursor = grid(frame);
    else if (d.source) {
      const take = d.source;
      const pos = clamp(grid(frame),take.start,take.start+take.frames);
      range.start = Math.min(take.start+take.frames-1,d.anchor,pos);
      range.end = Math.max(range.start+1,d.anchor,pos);
    } else {
      const c = d.clip, shift = frame-d.frame;
      let changes;
      if (d.edge === 'left') {
        const at = clamp(grid(c.start+shift),Math.max(0,c.start-c.from),end(c)-1);
        changes = {start:at, from:c.from+at-c.start, length:end(c)-at};
        cursor = at;
      } else if (d.edge === 'right') {
        const last = Math.min(frameLimit,c.start+editor.sources[c.source].frames-c.from);
        const at = clamp(grid(end(c)+shift),c.start+1,last);
        changes = {length:at-c.start};
        cursor = at;
      } else {
        cursor = clamp(grid(c.start+shift),0,frameLimit-c.length);
        changes = {start:cursor};
      }
      try {
        editor.edit(changes,d);
        rendered = null;
        message('Position '+time(editor.selected.start/editor.rate)+' · '+editor.selected.length.toLocaleString()+' frames');
      } catch (error) { problem(error); }
    }
    refresh();
    repaint();
  }
  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.id || !editor) return;
    const d = drag;
    if (event.type === 'pointerup') moveDrag(event);
    else if (!blocked()) {
      // A vertical swipe may briefly move the clip before the browser
      // takes over scrolling. Restore the pointer-down state in that case.
      if (d.moved && d.clip && d.clip.id === editor.selected.id) {
        const {start,from,length} = d.clip;
        editor.edit({start,from,length},d);
        rendered = null;
      }
      if (editor.clips.some(c=>c.id === d.selected)) editor.select(d.selected);
      ({range,cursor,comp} = d);
    }
    drag = null;
    editor.endEdit();
    if (d.moved && d.clip && event.type === 'pointerup') focusFrame(cursor);
    update();
  }
  for (const area of [ruler,lanes]) {
    area.onpointerdown = startDrag;
    area.onpointermove = moveDrag;
    area.onpointerup = area.onpointercancel = area.onlostpointercapture = finishDrag;
  }
  lanes.onclick = event => {
    if (blocked()) return;
    const take = event.target.closest('[data-take]'), clip = event.target.closest('[data-clip]');
    if (take) change(() => chooseTake(Number(take.dataset.take)),compHint,false);
    if (clip && !event.detail) change(() => { comp = false; editor.select(Number(clip.dataset.clip)); });
  };
  function swap(direction) {
    change(() => editor[direction](),direction === 'undo' ? 'Undid the last edit.' : 'Restored the edit.');
  }
  $('arrUndo').onclick = () => swap('undo');
  $('arrRedo').onclick = () => swap('redo');
  $('arrEdit').onclick = () => changeMode(false);
  $('arrComp').onclick = () => changeMode(true);
  $('arrStart').onclick = () => setCursor(editor.first);
  $('arrPlay').onclick = () => play();
  $('arrSolo').onclick = () => play(true);
  $('arrSnap').onclick = () => {
    tempo.snap = !tempo.snap;
    update(tempo.snap ? 'Drag to the beat grid. Enter exact positions to bypass snap.' : 'Grid snap off.');
  };
  $('arrIn').onclick = () => zoom(.5);
  $('arrOut').onclick = () => zoom(2);
  $('arrFit').onclick = fit;
  pan.oninput = () => viewport(Number(pan.value),view.length);
  $('arrUnits').onchange = () => update();
  $('arrCursor').onchange = () => {
    try { setCursor(readFrame('arrCursor')); }
    catch (error) { problem(error); refresh(); }
  };
  $('arrClip').onchange = event => change(() => editor.select(Number(event.target.value)));
  $('arrSplit').onclick = () => change(() => editor.split(cursor),'Split at the playhead. Drag either clip to move it.');
  $('arrCopy').onclick = () => change(() => editor.duplicate(),'Placed the copy after the selected clip.');
  $('arrDelete').onclick = () => change(() => editor.remove(),'Removed the clip. Its source is unchanged.');
  function fade(id) {
    change(() => editor.crossfade(id),'Crossfaded the full overlap.',false);
  }
  $('arrFade').onclick = () => {
    const other = editor.neighbors();
    if (other.length === 1) return fade(other[0].id);
    menu('arrOther',other.map(c => [c.id,description(c)]),other[0].id);
    $('arrPair').hidden = false;
    $('arrOther').focus();
  };
  $('arrApplyFade').onclick = () => fade(Number($('arrOther').value));
  for (const key of ['At','From','To','Gain','FadeIn','FadeOut']) {
    const id = 'arr'+key;
    $(id).onchange = () => change(() => {
      const c = editor.selected;
      if (key === 'At') editor.edit({start:readFrame(id)});
      else if (key === 'From') {
        const from = readFrame(id);
        editor.edit({from,length:c.from+c.length-from});
      } else if (key === 'To') editor.edit({length:readFrame(id)-c.from});
      else if (key === 'Gain') editor.edit({gainDb:readNumber(id)});
      else editor.edit({[key === 'FadeIn'?'fadeIn':'fadeOut']:milliseconds(id)});
    },null,key==='At');
  }
  $('arrTake').onchange = event => change(() => chooseTake(Number(event.target.value)),compHint,false);
  $('arrWhole').onclick = () => change(() => { chooseTake(range.source,true); fit(); },compHint,false);
  for (const id of ['arrA','arrB']) $(id).onchange = () => change(() => {
    const a = readFrame('arrA'), b = readFrame('arrB'), take = source();
    if (a < take.start || b > take.start+take.frames || b <= a)
      throw new RangeError('Select at least one frame inside the take.');
    range = {source:range.source,start:a,end:b};
  },compHint,false);
  $('arrJoin').onchange = () => {
    const input = $('arrJoin');
    if (!(input.valueAsNumber >= 0 && input.valueAsNumber <= 1000)) {
      set('arrJoin',8);
      message('Choose a blend from 0 to 1,000 ms.',true);
    }
  };
  $('arrInsert').onclick = () => change(() => {
    const {source,from,to} = takeBounds();
    editor.add(source,from,to,cursor);
    comp = false;
  },'Added the selected audio at the playhead. Overlapping clips play together.');
  $('arrUse').onclick = () => change(() => {
    const {source,from,to} = takeBounds();
    editor.comp(source,from,to,Math.min(frameLimit,milliseconds('arrJoin')));
  },'Replaced that section in the edit. Choose another take or play the result.');
  $('arrAdd').onclick = () => apply(false);
  function confirm(action) {
    silence();
    confirming = action;
    update();
    $('arrCancel').focus();
  }
  $('arrReplace').onclick = () => confirm('replace');
  $('arrReset').onclick = () => confirm('reset');
  $('arrAccept').onclick = () => {
    if (confirming !== 'reset') return apply(true);
    const {items,baseline} = session;
    editor = createArrangement({items,rate:editor.rate},baseline,frameLimit);
    session.target = items[baseline]?.id === undefined ? undefined : items[baseline];
    rendered = null;
    confirming = false;
    cursor = editor.first;
    chooseTake(baseline,true);
    set('arrJoin',8);
    fit();
    update(comp ? compHint : hint);
    $('arrangeTitle').focus({preventScroll:true});
  };
  function back() {
    if (committing) return;
    if (confirming) {
      const button = confirming === 'reset' ? 'arrReset' : 'arrReplace';
      confirming = false;
      update();
      $(button).focus();
    } else if (job) {
      job.abort();
      message('Cancelled. Your clips are unchanged.');
    } else dialog.close();
  }
  $('arrCancel').onclick = $('arrClose').onclick = $('arrAbort').onclick = back;
  dialog.addEventListener('cancel',event => { event.preventDefault(); back(); });
  dialog.addEventListener('keydown',event => {
    if (blocked() || drag || event.altKey || event.isComposing) return;
    if (event.target.matches('input,select')) {
      if (event.key === 'Enter') event.target.blur();
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.code === 'KeyZ') {
      event.preventDefault();
      swap(event.shiftKey?'redo':'undo');
    } else if (!mod && event.code === 'Space' && !event.target.closest('button')) {
      event.preventDefault();
      if (!event.repeat) play();
    } else if (!mod && event.code === 'KeyS' && !$('arrSplit').disabled) {
      event.preventDefault();
      if (!event.repeat) $('arrSplit').click();
    } else if (!mod && ['ArrowLeft','ArrowRight'].includes(event.code)) {
      event.preventDefault();
      const dir = event.code==='ArrowLeft' ? -1 : 1;
      if (tempo.snap) {
        // A typed playhead can sit between grid points. Go to the next
        // point in the chosen direction, allowing half a frame of rounding.
        const step = editor.rate*60/(tempo.bpm*tempo.division);
        const i = dir > 0 ? Math.floor((cursor+.5)/step)+1 : Math.ceil((cursor-.5)/step)-1;
        setCursor(Math.round(i*step));
      } else setCursor(cursor+dir*(event.shiftKey ? Math.round(editor.rate*.01) : 1));
    }
  });

  function sameSources(old, items, rate, allowAppend = false) {
    return old && old.editor.rate === rate &&
      (allowAppend ? old.items.length <= items.length : old.items.length === items.length) &&
      old.items.every((a,i) => {
        const b = items[i];
        return b && a.id === b.id && a.track.left === b.track.left && a.track.right === b.track.right &&
          a.track.sampleRate === b.track.sampleRate && a.offset === b.offset &&
          a.trimStart === b.trimStart && a.trimEnd === b.trimEnd;
      });
  }
  function closeSession() {
    if (!session || dialog.open) return;
    const s = session;
    if (editor.dirty && !s.applied) {
      const state = {editor,items:s.items,range,view,cursor,comp,join:$('arrJoin').value};
      if (s.scratch) scratch.set(s.key,state);
      else draft = {...state, key:mixer.project?.items};
    } else if (s.scratch) scratch.delete(s.key);
    else draft = null;
    building?.abort();
    job?.abort();
    silence();
    cancelAnimationFrame(paint);
    paint = 0;
    job = building = session = editor = rendered = drag = null;
    confirming = committing = false;
    lanes.replaceChildren();
    trackDraft();
    s.resolve(s.applied);
  }
  dialog.addEventListener('close',closeSession);

  function scratchLayer(take,index) {
    const {offset = 0,left,right = left,title,channels,sampleRate} = take;
    const track = {left,right,sampleRate,title,channels:channels ?? (left === right ? 1 : 2)};
    return {track, name:title || 'Take '+(index+1), offset:Math.max(0,offset),
      trimStart:Math.max(0,-offset),trimEnd:0};
  }
  async function open(mode, ids, recordings = []) {
    if (session || launching || (!recordings.length && busy)) return false;
    const other = document.querySelector('dialog[open]');
    if (other && !(recordings.length && other.id === 'capture')) return false;
    launching = true;
    try {
      if (await commitLive?.() === false) return false;
      preview.pause();
      const project = mixer.project;
      const local = !!recordings.length, explicit = Array.isArray(ids) || local;
      const chosen = explicit ? [...new Set(ids || [])] : [];
      const layers = explicit ? chosen.map(id => project?.items.find(x => x.id === id)) : project?.items || [];
      if (layers.includes(undefined)) throw new Error('A take has changed. Reopen the timeline to refresh it.');
      const items = [...layers,...recordings.map(scratchLayer)];
      if (!items.length) throw new Error('Open a track or record a take first.');
      const rate = project?.rate ?? items[0].track.sampleRate;
      const key = recordings[0]?.left;
      const stored = local ? scratch.get(key) : draft;
      const state = sameSources(stored,items,rate,!explicit) ? stored : null;
      if (state && items.length > state.items.length) {
        state.editor.appendSources(items.slice(state.items.length));
        state.items = items;
      }
      const baseline = explicit ? 0 : Math.max(0,items.indexOf(mixer.selected));
      editor = state?.editor || createArrangement({items,rate},baseline,frameLimit);
      const index = editor.sourceIndex;
      const target = layers[index];
      tempo = {bpm:120,beats:4,division:1,snap:false,...getTempo?.()};
      const first = editor.sources[index];
      range = state?.range || {source:index,start:first.start,end:first.start+first.frames};
      comp = mode === 'comp' || !!state?.comp;
      cursor = state?.cursor ?? (explicit ? first.start :
        clamp(Math.round((preview.time || 0)*rate),editor.first,editor.end));
      view = state?.view || {start:0,length:extent()};
      const s = session = {items,key,target,baseline,scratch:local,ids:chosen,explicit,applied:false};
      const completion = new Promise(resolve => { s.resolve = resolve; });
      menu('arrTake',editor.sources.map(t => [t.index,(t.index+1)+' · '+takeName(t.index)]),range.source);
      set('arrJoin',state?.join ?? 8);
      dialog.showModal();
      dialog.querySelector('.arrBody').scrollTop = 0;
      $('arrangeTitle').focus({preventScroll:true});
      update(state && index !== baseline ? 'Continuing “'+items[index].name+'”. Start over to edit “'+items[baseline].name+'”.' :
        state ? 'Reopened your draft. Apply it to include it in a backup.' : comp ? compHint : hint);
      const guard = building = new AbortController();
      (async () => {
        for (const {track} of editor.sources) {
          if (guard.signal.aborted) return;
          await buildOverview(track,guard.signal);
          if (guard.signal.aborted) return;
          repaint();
        }
      })().catch(error => { if (!guard.signal.aborted) problem(error); });
      return completion;
    } catch (error) {
      if (dialog.open) dialog.close();
      closeSession();
      report(error);
      return false;
    } finally { launching = false; }
  }
  function interrupt() {
    if (!editor) return;
    if (active) stopPlayback(true);
    if (job && !committing) job.abort();
  }
  window.addEventListener('pagehide',interrupt);
  document.addEventListener('visibilitychange',() => { if (document.hidden) interrupt(); });
  if (window.ResizeObserver) new window.ResizeObserver(repaint).observe(ruler);
  else window.addEventListener('resize',repaint);
  trigger.onclick = () => open();
  function sync(locked) {
    busy = locked;
    trigger.disabled = busy || !mixer.count;
    if (!busy && !session) {
      const items = mixer.project?.items, rate = mixer.project?.rate;
      if (draft && !sameSources(draft,items || [],rate,true)) {
        // A mixer undo restores the original items array. Keep the draft
        // reachable only for as long as the mixer still owns that history.
        if (draft.key) suspended.set(draft.key,draft);
        draft = null;
      }
      if (!draft && items && sameSources(suspended.get(items),items,rate,true)) {
        draft = suspended.get(items);
        suspended.delete(items);
      }
      if (draft) draft.key = items;
    }
    trackDraft();
  }
  return {sync,open,get hasDraft() { return hasDraft(); }};
}
