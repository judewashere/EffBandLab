export const element = id => document.getElementById(id);
export const rateLabel = n => n / 1000 + ' kHz';
export const stamp = (seconds, fractional = false) => {
  const n = Math.max(0, Math.floor(seconds * 10));
  return Math.floor(n / 600) + ':' + String(Math.floor(n / 10) % 60).padStart(2, '0') +
    (fractional ? '.' + n % 10 : '');
};

export function number(value, signed = false) {
  if (value == null) return '—';
  if (!Number.isFinite(value) || value <= -119) return '−∞';
  if (Math.abs(value) < .05) return '0.0';
  return (signed && value > 0 ? '+' : '') + value.toFixed(1).replace('-', '−');
}

function svg(kind, props) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', kind);
  for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
  return node;
}

const frequencies = (count, top) => Array.from({length: count}, (_, i) => 20 * (top / 20) ** (i / (count - 1)));

function miniature(values) {
  const scale = Math.max(2.5, ...values.map(Math.abs));
  const graphic = svg('svg', { viewBox: '0 0 42 22', 'aria-hidden': true, class: 'glyph' });
  let path = '';
  for (let i = 0; i < values.length; i += 4) {
    const top = 22 * (.48 - .39 * values[i] / scale);
    path += 'M' + (i + 2) * .75 + ' ' + top.toFixed(2) + 'V22';
  }
  graphic.append(svg('path', {d: path}));
  return graphic;
}

export function createProfiles(engine, choose) {
  element('profileCount').textContent = String(engine.profiles.length).padStart(2, '0');
  engine.profiles.forEach(({name}, profile) => {
    const button = document.createElement('button');
    const glyph = miniature(engine.curve({...engine.defaults, profile}, 48000, frequencies(56, 20000)));
    const check = svg('svg', { class: 'checked', 'aria-hidden': true });
    check.append(svg('use', { href: '#i-check' }));
    button.append(glyph, name, check);
    button.addEventListener('click', () => choose(profile));
    element('profiles').append(button);
    const option = document.createElement('option');
    option.value = profile;
    option.textContent = name;
    element('picker').append(option);
  });
  element('picker').addEventListener('change', e => choose(Number(e.target.value)));
}

export function fringe() {
  let path = '', state = 716;
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
  for (let x = 1; x <= 270; x += 3) {
    const gain = 108 * (1 - x / 276) ** 1.09 * (.37 + .63 * random()) * (.6 + .4 * Math.sin(x * .075 - 1.5) ** 2);
    path += 'M' + x + ' ' + (120 - gain).toFixed(1) + 'V' + (120 + gain * (.7 + .55 * random())).toFixed(1);
  }
  element('noise').setAttribute('d', path);
}

export function drawCurve(engine, settings, rate) {
  const top = Math.min(20000, rate * .49);
  const domain = frequencies(192, top);
  const db = engine.curve(settings, rate, domain);
  const scale = Math.max(6, 3 * Math.ceil(Math.max(...db.map(Math.abs)) / 3));
  const width = element('frequencies').clientWidth;
  const axis = element('frequencies');
  const ticks = width > 395 ? [20,50,100,200,500,1000,2000,5000,10000,20000] : [20,100,500,2000,10000];
  let grid = 'M0 0H1000M0 120H1000';
  axis.replaceChildren();
  for (const f of ticks) {
    if (f > top) break;
    const x = Math.log(f / 20) / Math.log(top / 20);
    grid += 'M' + (x * 1000).toFixed(2) + ' 0v120';
    const label = document.createElement('span');
    label.textContent = f >= 1000 ? f / 1000 + 'k' : String(f);
    label.style.left = x * 100 + '%';
    axis.append(label);
  }
  element('grid').setAttribute('d', grid);
  element('scale').firstElementChild.textContent = '+' + scale;
  element('scale').lastElementChild.textContent = '−' + scale;
  let d = '';
  for (let i = 0; i < db.length; ++i)
    d += (i ? 'L' : 'M') + (i * 1000 / (db.length - 1)).toFixed(2) + ' ' + (60 - 60 * db[i] / scale).toFixed(2);
  element('curve').setAttribute('d', d);
  element('fill').setAttribute('d', d + 'V120H0Z');
}

// The worker supplies both channels' extrema once per take. Keep the same
// full-scale axis for the original and master so changes in level stay visible.
export function drawWave(audio) {
  const {lo,hi} = audio.waveform;
  const width = element('seek').clientWidth || 780;
  const bars = Math.min(lo.length, Math.max(1, Math.floor(width / 2.45)));
  const scale = 49.65;
  let d = '', j = 0;
  for (let i = 0; i < bars; ++i) {
    let a = 0, b = 0;
    const last = Math.floor((i + 1) * lo.length / bars);
    for (; j < last; ++j) {
      a = Math.min(a, lo[j]);
      b = Math.max(b, hi[j]);
    }
    d += 'M' + ((i + .5) * 1000 / bars).toFixed(2) + ' ' +
         (49.65 - Math.min(1, b) * scale).toFixed(2) + 'V' + (50.35 - Math.max(-1, a) * scale).toFixed(2);
  }
  element('envelope').setAttribute('d', d);
  element('envelope').setAttribute('stroke-width', Math.min(3, 710 / bars));
  const segments = width > 530 ? 6 : 3;
  const duration = audio.left.length / audio.sampleRate;
  const ticks = element('ticks');
  ticks.replaceChildren();
  for (let i = 0; i <= segments; ++i) {
    const label = document.createElement('span');
    label.textContent = stamp(i * duration / segments, duration < segments);
    ticks.append(label);
  }
}

export function paintPreview(preview) {
  const elapsed = preview.time;
  const pos = preview.duration ? elapsed / preview.duration : 0;
  const readable = stamp(elapsed, true);
  const seek = element('seek');
  seek.value = pos;
  seek.setAttribute('aria-valuetext', readable);
  element('needle').style.left = (pos * 100) + '%';
  element('past').setAttribute('offset', pos);
  element('future').setAttribute('offset', pos);
  element('time').textContent = element('compactTime').textContent = readable;
  const action = preview.playing ? 'Pause' : 'Play';
  if (element('play').getAttribute('aria-label') !== action) {
    for (const id of ['play','compactPlay']) {
      element(id).setAttribute('aria-label', action);
      element(id).querySelector('use').setAttribute('href', '#i-' + action.toLowerCase());
    }
  }
  const peaks = preview.peaks();
  for (let i = 0; i < 2; ++i) element(i ? 'right' : 'left').style.width =
    100 * Math.max(0, Math.min(1, 1 + peaks[i] / 60)) + '%';
  element('live').textContent = preview.playing ? number(Math.max(...peaks)) : '—';
}
