import { exportStems, stemPlan, stemTitle } from './engine/stems.js';
import { element, rateLabel } from './visuals.js';

const $ = element;
const fileSize = bytes => bytes < 100000 ? Math.ceil(bytes / 1000) + ' KB' :
  (bytes / 1000000).toFixed(1) + ' MB';

export function bindStems({mixer,preview,frameLimit,commitLive,mixLayers,report,recover}) {
  const dialog = $('stems'), mode = $('stemMode'), list = $('stemTracks');
  const save = $('downloadStems'), progress = $('stemProgress'), error = $('stemError');
  const result = $('stemResult'), options = $('stemOptions'), cancel = $('cancelStems');
  const size = $('stemSize'), warning = $('stemWarning');
  let plan, project, rows = [], task, url, opening = false;
  const selection = () => rows.filter(x => x.input.checked);
  const text = {
    dry:'Dry keeps the recorded audio without inserts, volume changes or panning.',
    processed:'Processed uses each layer’s active inserts, volume and pan.',
    both:'Get a dry WAV and a processed WAV with active inserts, volume and pan for each layer.'
  };
  function describe() {
    const chosen = selection();
    const n = chosen.length * (mode.value === 'both' ? 2 : 1);
    const bytes = n * plan.bytes;
    $('stemExplanation').textContent = text[mode.value];
    size.textContent = n + (n === 1 ? ' WAV · ' : ' WAVs · ') + rateLabel(project.rate) +
      ' · 32-bit float · Stereo · ≈ ' + fileSize(bytes);
    const notes = [];
    if (chosen.some(x=>!x.audible)) notes.push('Includes layers you can’t hear in the current mix.');
    if (bytes >= 512 * 1024 * 1024) notes.push('Large download. Select fewer layers if memory or space is limited.');
    warning.hidden = !notes.length;
    warning.textContent = notes.join(' ');
    save.disabled = n === 0 || (plan.bytes + 512)*n + 22 > 0xffffffff;
    error.hidden = !n || !save.disabled;
    if (!error.hidden) error.textContent = 'This ZIP is too large. Export fewer layers at a time.';
  }
  function select(value) {
    for (const row of rows) row.input.checked = value === 'audible' ? row.audible : value;
    describe();
  }
  function rowFor(row) {
    const label = document.createElement('label'), input = document.createElement('input');
    const name = document.createElement('span'), note = document.createElement('small');
    name.dir = 'auto';
    name.textContent = row.name;
    input.type = 'checkbox';
    input.onchange = describe;
    note.textContent = [row.muted ? 'Muted' : row.solo ? 'Solo' : !row.audible ? 'Outside solo' : '',
      row.inserts ? row.inserts + ' FX' : ''].filter(Boolean).join(' · ');
    label.className = 'sessionCheck';
    label.append(input,name,note);
    list.append(label);
    return {...row,input};
  }
  function reset() {
    task?.abort();
    task = undefined;
    if (url) {
      const previous = url;
      setTimeout(()=>URL.revokeObjectURL(previous),30000);
      url = undefined;
    }
    $('stemRetry').removeAttribute('href');
    $('stemRetry').hidden = true;
    options.hidden = cancel.hidden = false;
    result.hidden = progress.hidden = true;
    save.textContent = 'Download ZIP';
    cancel.textContent = 'Cancel';
    rows = [];
    list.replaceChildren();
    plan = project = null;
  }
  async function open() {
    if (opening || dialog.open || !mixer.count) return;
    opening = true;
    try {
      if (!await commitLive()) return;
      preview.pause();
      reset();
      project = mixer.project;
      plan = stemPlan(project,frameLimit);
      rows = plan.layers.map(rowFor);
      select('audible');
      if ($('save').open) $('save').close();
      dialog.showModal();
      dialog.scrollTop = 0;
    } catch (e) { report(e); }
    finally { opening = false; }
  }
  $('openStems').onclick = $('layerStems').onclick = open;
  $('stemsAll').onclick = () => select(true);
  $('stemsNone').onclick = () => select(false);
  $('stemsAudible').onclick = () => select('audible');
  mode.onchange = describe;
  $('closeStems').onclick = cancel.onclick = () => dialog.close();
  dialog.addEventListener('close',()=>{ if (!dialog.open) reset(); });
  save.onclick = async () => {
    if (task || save.disabled) return;
    if (url) { dialog.close(); return; }
    const controller = task = new AbortController();
    const active = () => task === controller && dialog.open;
    const selected = selection().map(row=>row.index);
    const name = stemTitle(project.name) + ' - ' +
      ({dry:'Dry stems',processed:'Processed stems',both:'Stems'})[mode.value] + '.zip';
    options.hidden = error.hidden = save.disabled = true;
    result.hidden = progress.hidden = false;
    progress.value = 0;
    cancel.textContent = 'Cancel export';
    save.textContent = 'Preparing…';
    cancel.focus();
    dialog.scrollTop = 0;
    try {
      const zip = await exportStems({project,frameLimit,mode:mode.value,selected,mixLayers,signal:controller.signal,
        onProgress(fraction,item) {
          if (!active()) return;
          progress.value = fraction;
          save.textContent = Math.round(100 * fraction) + '%';
          if (result.textContent !== item) result.textContent = item;
        }
      });
      if (!active()) return;
      url = URL.createObjectURL(zip);
      const link = document.createElement('a');
      link.id = 'stemRetry';
      link.href = url;
      link.download = name;
      link.textContent = 'Download ZIP again';
      $('stemRetry').replaceWith(link);
      result.textContent = name + ' · ' + fileSize(zip.size);
      progress.hidden = cancel.hidden = true;
      save.textContent = 'Done';
      save.disabled = false;
      save.focus();
      link.click();
    } catch (e) {
      if (!active()) return;
      await recover(e);
      if (!active()) return;
      describe();
      options.hidden = error.hidden = false;
      progress.hidden = result.hidden = true;
      error.textContent = e.message || 'Couldn’t create a ZIP. Try fewer layers.';
      cancel.textContent = 'Cancel';
      save.textContent = 'Download ZIP';
    } finally { if (task === controller) task = undefined; }
  };
}
