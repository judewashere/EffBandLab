import { defaultTempo, checkedTempo, tapTempo, clickClock, countInSeconds } from './engine/tempo.js';
import { element } from './visuals.js';

const $ = element;

export function bindTempo({preview, report, changed}) {
  const dialog = $('tempoDialog'), clickButton = $('toggleClick'), label = $('tempoValue');
  const clickField = $('tempoClick'), levelField = $('clickLevel'), ruler = $('beatRuler');
  const bpm = $('tempoBpm'), beats = $('tempoBeats'), count = $('tempoCount');
  const division = $('tempoDivision'), snap = $('tempoSnap'), grid = $('tempoRuler');
  let settings = defaultTempo, click = false, level = .42, showGrid = true;
  let listening, pulse, tap, lastWidth, lastLength, lastGrid, busy = false;

  function draw() {
    const length = preview.duration;
    ruler.hidden = !showGrid || !length;
    if (ruler.hidden) return;
    const width = ruler.clientWidth || 500;
    if (width === lastWidth && lastLength === length && settings === lastGrid) return;
    lastWidth = width;
    lastLength = length;
    lastGrid = settings;
    // Thin the ruler as whole projects get longer. The editor retains
    // the full grid for zoomed selections, irrespective of this view.
    const beat = (60 / settings.bpm) / length;
    const bar = beat * settings.beats;
    const minor = beat / settings.division;
    const track = [];
    function line(fraction, color) {
      track.push('linear-gradient(to right,' + color + ' 0 1px,transparent 1px) left top / ' +
        (100 * fraction) + '% 100% repeat-x');
    }
    line(bar * 2 ** Math.max(0,Math.ceil(Math.log2(12 / (bar * width)))), '#ffffff42');
    if (settings.beats > 1 && beat*width >= 7) line(beat,'#ffffff21');
    if (settings.division > 1 && minor*width >= 7) line(minor,'#ffffff14');
    ruler.style.background = track.join(',');
  }

  function flash() {
    clearTimeout(pulse);
    clickButton.classList.add('onBeat');
    pulse = setTimeout(() => clickButton.classList.remove('onBeat'), 90);
  }
  function stop() {
    listening?.clock.stop();
    listening = null;
    clearTimeout(pulse);
    clickButton.classList.remove('onBeat');
  }
  function failed(error) {
    stop();
    click = false;
    refresh();
    report(new Error('Metronome stopped. ' + (error.message || 'Reopen the studio to try again.')));
  }
  function transport() {
    const {active, duration, loop, context} = preview;
    if (!click || !active || !duration || !context) { if (listening) stop(); return; }
    if (listening?.active === active && listening.duration === duration && listening.loop === loop) return;
    stop();
    const at = Math.max(context.currentTime,active.start || 0);
    const elapsed = Math.max(0,at - active.begin);
    const offset = loop ? elapsed % duration : elapsed;
    try {
      const clock = clickClock(context,{tempo:settings,level,start:at,offset,duration,loop,
        onBeat:flash,finish:failed});
      listening = {active,duration,loop,clock};
    } catch (error) { failed(error); }
  }
  function refresh() {
    label.textContent = settings.bpm + ' BPM';
    const countLabel = settings.countIn ? settings.countIn + (settings.countIn === 1 ? ' bar' : ' bars') : 'off';
    $('meterLabel').textContent = settings.beats + '/4' + (settings.countIn ? ' · ' + countLabel + ' in' : '');
    $('captureTempoText').textContent = label.textContent + ' · Click ' + (click ? 'on' : 'off') +
      ' · Count-in ' + countLabel;
    clickButton.setAttribute('aria-pressed',String(click));
    draw();
    transport();
  }
  function setFields(t,enabled,volume,visible) {
    tap = tapTempo();
    bpm.value = t.bpm;
    beats.value = t.beats;
    division.value = t.division;
    count.value = t.countIn;
    snap.checked = t.snap;
    grid.checked = visible;
    clickField.checked = enabled;
    levelField.value = Math.round(volume*100);
    levelField.oninput();
    $('tempoError').hidden = true;
  }
  function open() {
    if (busy || dialog.open) return;
    setFields(settings,click,level,showGrid);
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  $('openTempo').onclick = $('captureTempo').onclick = open;
  $('cancelTempo').onclick = () => dialog.close();
  $('resetTempo').onclick = () => setFields(defaultTempo,false,.42,true);
  $('tapTempo').onclick = () => {
    const value = tap(performance.now());
    $('tapTempo').textContent = value ? 'Tap tempo' : 'Tap again';
    if (value) bpm.value = value;
  };
  dialog.addEventListener('close', () => { $('tapTempo').textContent = 'Tap tempo'; });
  levelField.oninput = () => {
    levelField.nextElementSibling.textContent = levelField.value + '%';
    levelField.style.setProperty('--pos',levelField.value + '%');
  };
  $('tempoForm').onsubmit = e => {
    e.preventDefault();
    try {
      const next = checkedTempo({bpm:bpm.valueAsNumber,beats:beats.valueAsNumber,
        division:Number(division.value),countIn:Number(count.value),snap:snap.checked});
      if (Object.keys(next).some(key=>next[key] !== settings[key])) settings = next;
      click = clickField.checked;
      level = Number(levelField.value) / 100;
      showGrid = grid.checked;
      stop();
      refresh();
      changed();
      dialog.close();
    } catch (error) {
      $('tempoError').textContent = error.message;
      $('tempoError').hidden = false;
    }
  };
  clickButton.onclick = () => { click = !click; refresh(); };

  function monitorCapture({context,startFrame,sampleRate,offset}, onBeat, onStart, onError) {
    const start = startFrame / sampleRate;
    const count = !!settings.countIn;
    if (!count && !click) { onStart(); return () => {}; }
    let timer, clock, started = false;
    function clear() {
      clearInterval(timer);
      clock?.stop();
    }
    const begun = () => {
      if (started) return;
      started = true;
      clearInterval(timer);
      onStart();
    };
    if (count) {
      onBeat({remaining:settings.countIn * settings.beats,beat:0});
      timer = setInterval(() => { if (context.currentTime >= start) begun(); },20);
    } else begun();
    try {
      clock = clickClock(context,{tempo:settings,level,start,offset,count,click,
        // A busy main thread can deliver an earlier visual cue after the
        // recording gate opens. Never return the Stop button to count-in.
        onBeat:data => {
          if (context.currentTime >= start) begun();
          else if (!started && data.remaining) onBeat(data);
        },
        finish:error => { if (error) { clear(); onError(error); } }});
    } catch (error) { clear(); throw error; }
    return clear;
  }

  refresh();
  return {
    transport, draw, monitorCapture,
    get settings() { return settings; },
    get leadIn() { return countInSeconds(settings); },
    get session() { return {settings,click,level,showGrid}; },
    set session(value) {
      stop();
      ({settings = defaultTempo, click = false, level = .42, showGrid = true} = value || {});
      refresh();
    },
    restore(value = defaultTempo) { stop(); settings = checkedTempo(value); refresh(); },
    sync(locked) {
      busy = locked;
      clickButton.disabled = $('openTempo').disabled = locked;
      refresh();
    }
  };
}
