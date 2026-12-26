import { element } from './visuals.js';

const $ = element;
const clamp = (x,low,high) => Math.min(high,Math.max(low,x));
const resolution = 128;

// A min/max pair per 128-frame block keeps transients visible on zoomed-out
// views. Pixel edges and magnified views always use the exact source samples.
function overview(data) {
  const count = Math.ceil(data.length/resolution);
  const low = new Float32Array(count), high = new Float32Array(count);
  for (let j = 0; j < count; ++j) {
    let min = Infinity, max = -Infinity;
    const stop = Math.min(data.length,(j+1)*resolution);
    for (let i = j*resolution; i < stop; ++i) {
      const v = data[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    low[j] = min;
    high[j] = max;
  }
  return {low,high};
}

export function sampleWave({change, blocked}) {
  const canvas = $('sampleWave'), pan = $('samplePan'), pointers = new Map();
  let editor, source, peaks, from = 0, length = 1, drag, redraw = 0, lastWidth, display = 1;
  const screen = n => (n-from)/length;
  const frame = x => Math.round(from+x*length);
  const enqueue = () => {
    if (editor && !redraw) redraw = requestAnimationFrame(() => { redraw = 0; draw(); });
  };
  function view(at, count) {
    length = clamp(Math.round(count),Math.min(8,editor.frames),editor.frames);
    from = clamp(Math.round(at),0,editor.frames-length);
    pan.hidden = length >= editor.frames;
    pan.max = editor.frames-length;
    pan.value = from;
    pan.setAttribute('aria-valuetext','Frames '+from+' to '+(from+length));
    $('sampleZoomOut').disabled = $('sampleFull').disabled = length === editor.frames;
    $('sampleZoomIn').disabled = length <= 8;
    enqueue();
  }
  function fit() {
    const n = editor.end-editor.start, span = Math.max(8,n*1.08);
    view((editor.start+editor.end-span)/2,span);
  }
  function zoom(direction, pivot) {
    if (pivot === undefined) {
      const start = screen(editor.start), end = screen(editor.end);
      pivot = end < 0 || start > 1 ? .5 : (Math.max(0,start) + Math.min(1,end)) / 2;
    }
    const size = direction > 0 ? length/2 : length*2;
    view(from+(length-size)*pivot,size);
  }

  function draw() {
    if (!editor || !canvas.clientWidth || !canvas.clientHeight) return;
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(3,window.devicePixelRatio || 1);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.width !== Math.round(w*dpr)) canvas.width = Math.round(w*dpr);
    if (canvas.height !== Math.round(h*dpr)) canvas.height = Math.round(h*dpr);
    lastWidth = w;
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    const {audio, start, end} = editor, top = 22, height = h-top;
    const x1 = screen(start)*w, x2 = screen(end)*w;
    const left = clamp(x1,0,w), right = clamp(x2,0,w);
    const rate = audio.sampleRate, detail = length <= w/2;
    if (source !== audio) {
      source = audio;
      peaks = [overview(audio.left)];
      if (audio.channels === 2) peaks.push(overview(audio.right));
      let peak = 0;
      for (const plane of peaks) for (let j=0; j<plane.low.length; ++j)
        peak = Math.max(peak,Math.abs(plane.low[j]),Math.abs(plane.high[j]));
      // Magnify the drawing of quiet recordings without touching sample
      // levels. A fixed scale across zoom levels keeps edits comparable.
      display = peak && peak < .46 ? Math.min(128,2**Math.floor(Math.log2(.92/peak))) : 1;
    }
    ctx.fillStyle = '#ff79481a';
    ctx.fillRect(left,top,right-left,height);
    ctx.fillStyle = '#ffffff08';
    ctx.fillRect(0,0,w,top);
    const step = length/(w/85);
    const power = 10**Math.floor(Math.log10(step));
    const spacing = Math.max(1,[1,2,5,10].find(v => v*power >= step)*power || power*10);
    ctx.font = '500 10px ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    for (let n = Math.ceil(from/spacing)*spacing; n <= from+length; n += spacing) {
      const x = screen(n)*w;
      ctx.fillStyle = '#ffffff14';
      ctx.fillRect(Math.round(x),top,1,height);
      ctx.fillStyle = '#acb1bb';
      const label = detail ? String(Math.round(n)) :
        (n/rate).toFixed(clamp(Math.ceil(Math.log10(rate/spacing)),1,5))+' s';
      if (x+ctx.measureText(label).width < w-(display > 1 ? 55 : 5)) ctx.fillText(label,x+5,11);
    }
    if (display > 1) {
      ctx.fillStyle = '#83d8c1';
      const gain = '↕ '+display+'×';
      ctx.fillText(gain,w-ctx.measureText(gain).width-7,11);
    }
    const band = height/audio.channels;
    for (let ch = 0; ch < audio.channels; ++ch) {
      const data = ch ? audio.right : audio.left, y = top + band*(ch+.5);
      const toY = sample => y - clamp(sample*display,-1,1)*(band*.46);
      ctx.fillStyle = '#ffffff25';
      ctx.fillRect(0,y,w,1);
      ctx.lineWidth = detail ? 1.4 : 1;
      ctx.beginPath();
      if (length <= w) {
        for (let i = from; i < from+length; ++i) {
          const x = screen(i+.5)*w, v = toY(data[i]);
          if (i === from) ctx.moveTo(x,v);
          else ctx.lineTo(x,v);
          if (length < w/6) {
            ctx.moveTo(x+1.6,v);
            ctx.arc(x,v,1.6,0,Math.PI*2);
            ctx.moveTo(x,v);
          }
        }
      } else {
        const peak = peaks?.[ch];
        for (let x = 0; x < w; ++x) {
          let i = Math.floor(from+x*length/w);
          const last = Math.floor(from+(x+1)*length/w);
          let lo = Infinity, hi = -Infinity;
          while (i < last) {
            if (peak && !(i%resolution) && i+resolution <= last) {
              const p = i/resolution;
              lo = Math.min(lo,peak.low[p]); hi = Math.max(hi,peak.high[p]);
              i += resolution;
            } else {
              const v = data[i++];
              lo = Math.min(lo,v); hi = Math.max(hi,v);
            }
          }
          ctx.moveTo(x+.5,toY(lo)+.55);
          ctx.lineTo(x+.5,toY(hi)-.55);
        }
      }
      // The path is identical on both sides of each marker.
      ctx.strokeStyle = '#818691';
      ctx.stroke();
      ctx.save();
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = '#ff996e';
      ctx.fillRect(left,top+ch*band,right-left,band);
      ctx.restore();
      if (ch) {
        ctx.fillStyle = '#ffffff18';
        ctx.fillRect(0,top+band,w,1);
      }
    }
    for (const [x,side] of [[x1,1],[x2,-1]]) {
      if (x < 0 || x > w) continue;
      ctx.fillStyle = '#ff9468';
      ctx.fillRect(x,top,side*2,height);
      ctx.beginPath();
      ctx.moveTo(x,top);
      ctx.lineTo(x+side*12,top);
      ctx.lineTo(x+side*12,top+11);
      ctx.lineTo(x,top+18);
      ctx.fill();
    }
  }

  function location(event) {
    const bounds = canvas.getBoundingClientRect();
    return clamp((event.clientX-bounds.left)/(bounds.width || 1),0,1);
  }
  function move(event, finish = false) {
    if (!pointers.has(event.pointerId) || !drag || blocked()) return;
    const x = location(event);
    pointers.set(event.pointerId,x);
    if (drag.pinch) {
      if (pointers.size !== 2) return;
      const [a,b] = pointers.values();
      const size = clamp(drag.count*drag.pinch/Math.max(.005,Math.abs(a-b)),8,editor.frames);
      view(drag.anchor-size*(a+b)/2,size);
      return;
    }
    const pos = frame(x);
    let lo, hi;
    if (drag.edge === 'in') {
      lo = Math.min(pos,editor.end-1); hi = editor.end;
    } else if (drag.edge === 'out') {
      lo = editor.start; hi = Math.max(pos,lo+1);
    } else {
      if (Math.abs(x-drag.x)*(lastWidth || 1) < 2 && !finish) return;
      lo = Math.min(pos,drag.anchor,editor.frames-1);
      hi = Math.max(pos,drag.anchor,lo+1);
    }
    if (lo !== editor.start || hi !== editor.end) {
      editor.select(lo,hi);
      change();
      enqueue();
    }
  }
  canvas.onpointerdown = e => {
    if (blocked() || e.button !== 0 || pointers.size >= 2) return;
    e.preventDefault();
    const x = location(e);
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId,x);
    if (pointers.size === 2) {
      const [a,b] = pointers.values();
      drag = {pinch:Math.max(.005,Math.abs(a-b)),count:length,anchor:frame((a+b)/2)};
      return;
    }
    const nearStart = Math.abs(screen(editor.start)-x), nearEnd = Math.abs(screen(editor.end)-x);
    const edge = e.shiftKey || Math.min(nearStart,nearEnd)*(lastWidth || 1) < (e.pointerType === 'touch' ? 22 : 12)
      ? nearStart < nearEnd ? 'in' : 'out' : null;
    drag = {edge,anchor:frame(x),x};
  };
  canvas.onpointermove = e => move(e);
  canvas.onpointerup = e => { move(e,true); pointers.delete(e.pointerId); drag = null; };
  canvas.onpointercancel = canvas.onlostpointercapture = e => {
    if (pointers.delete(e.pointerId)) drag = null;
  };
  canvas.addEventListener('wheel',e => {
    if (!editor || blocked()) return;
    if (e.altKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoom(e.deltaY < 0 ? 1 : -1,location(e));
    } else if (length !== editor.frames && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      e.preventDefault();
      view(from+(e.deltaX || e.deltaY)*length/Math.max(1,lastWidth),length);
    }
  },{passive:false});
  pan.oninput = () => view(Number(pan.value),length);
  $('sampleZoomIn').onclick = () => zoom(1);
  $('sampleZoomOut').onclick = () => zoom(-1);
  $('sampleFull').onclick = () => view(0,editor.frames);
  $('sampleFit').onclick = fit;
  if (window.ResizeObserver) new window.ResizeObserver(enqueue).observe(canvas);
  else window.addEventListener('resize',enqueue);

  return {
    set(next) {
      editor = next;
      pointers.clear();
      source = peaks = drag = null;
      if (editor) view(0,editor.frames);
    },
    refresh(edge) {
      if (edge !== undefined && (edge < from || edge > from+length)) view(edge-length/2,length);
      else view(from,length);
    },
    fit,
    playhead(at) {
      const x = screen(at);
      const head = $('sampleCursor');
      head.hidden = !Number.isFinite(x) || x < 0 || x > 1;
      if (!head.hidden) head.style.left = 100*x+'%';
    }
  };
}
