import { readStemArchive } from './engine/stem-archive.js';
import { stemTitle } from './engine/stems.js';
import { element } from './visuals.js';

const $ = element;
const supported = /\.(wav|wave|aiff?|aifc|flac|mp3|m4a)$/i;
const pairSuffix = / - (Dry|Processed)\.wav$/i;

export function isStemZip(file) {
  return /\.zip$/i.test(file?.name || '') || /^(?:application\/(?:x-)?zip(?:-compressed)?)$/i.test(file?.type || '');
}

// Select only the dry side by default when a ZIP contains exact pairs
// exported by this studio. Never merge identically named user recordings.
function versions(entries) {
  const names = new Set(entries.map(row=>row.path));
  const paired = new Map();
  for (const row of entries) {
    const other = row.path.replace(/ - Dry\.wav$/,' - Processed.wav');
    if (row.path !== other && names.has(other)) {
      paired.set(row.path,'dry');
      paired.set(other,'processed');
    }
  }
  return paired;
}

export function bindStemImport({mixer,frameLimit,preview,commitLive,apply,report,confirmReplace}) {
  const dialog = $('stemImport'), browse = $('stemInput'), choose = $('chooseTracks');
  const submit = $('applyTracks'), cancel = $('cancelTracks'), close = $('closeTracks');
  const review = $('trackReview'), list = $('incomingTracks'), error = $('trackImportError');
  const note = $('trackImportNote'), summary = $('trackImportSummary'), progress = $('trackImportProgress');
  const destination = $('trackDestination'), grouping = $('trackVersion');
  let task, archive, rows = [], name, opening = false;
  const append = () => !!mixer.count && destination.value === 'add';
  const capacity = () => 8 - (append() ? mixer.count : 0);
  const checked = () => rows.filter(r=>r.box.checked);
  const canceled = () => new DOMException('Import canceled.','AbortError');

  function refresh() {
    const selected = checked();
    const room = capacity();
    const locked = !!task;
    const over = selected.length > room;
    const paths = new Set(selected.map(row=>row.entry.path));
    const doubled = selected.some(row=>row.version === 'dry' &&
      paths.has(row.entry.path.replace(pairSuffix,' - Processed.wav')));
    for (const row of rows) row.box.disabled = locked;
    $('pickTracks').textContent = room ? 'Select up to ' + room : 'Select tracks';
    $('pickTracks').disabled = $('clearTracks').disabled = grouping.disabled = destination.disabled = locked;
    choose.disabled = locked;
    close.disabled = false;
    submit.disabled = locked || !selected.length || over || !room;
    let hint = '';
    if (!room) hint = 'This mix is full. Choose New project or make room in Layers.';
    else if (over) hint = 'Uncheck ' + (selected.length - room) + ' to fit.';
    else if (!selected.length) hint = 'Choose at least one track.';
    else if (!append() && mixer.count) hint = 'This will close the current mix.';
    else if (append() && mixer.project.items.some(item=>item.solo)) hint = 'Solo stays on. Turn it off to hear all layers.';
    else if (rows.length > room) hint = 'Choose up to ' + room + ' tracks.';
    if (doubled && !over && room) hint = (hint ? hint + ' ' : '') + 'Dry and processed copies will play together.';
    summary.textContent = selected.length + ' selected · ' + room + ' slot' + (room===1?'':'s') +
      (hint ? ' · ' + hint : '');
    summary.classList.toggle('warning', over || !room || doubled);
    submit.textContent = 'Import ' + selected.length + (selected.length===1 ? ' track' : ' tracks');
    cancel.textContent = locked ? 'Cancel import' : 'Cancel';
    progress.hidden = !locked;
  }
  function pick() {
    let remaining = capacity();
    for (const row of rows) {
      const fits = !row.version || !grouping.value || row.version === grouping.value;
      row.box.checked = fits && remaining > 0;
      if (row.box.checked) --remaining;
    }
    refresh();
  }
  function status(message,fraction) {
    note.textContent = message;
    note.classList.remove('warning');
    if (fraction == null) progress.removeAttribute('value');
    else progress.value = fraction;
  }
  function clear() {
    task?.abort();
    task = undefined;
    archive = undefined;
    rows = [];
    name = '';
    list.replaceChildren();
    review.hidden = submit.hidden = error.hidden = true;
    $('bandInstructions').hidden = false;
    choose.textContent = 'Choose ZIP or tracks';
    status('');
    destination.value = mixer.count && mixer.count < 8 ? 'add' : 'new';
    $('trackDestinationBox').hidden = !mixer.count;
    destination.options[0].disabled = mixer.count === 8;
    refresh();
  }
  function entryRow(entry,paired) {
    const label = document.createElement('label'), box = document.createElement('input');
    box.type = 'checkbox';
    box.onchange = refresh;
    const title = document.createElement('span'), bytes = document.createElement('small');
    title.dir = 'auto';
    title.textContent = entry.path;
    bytes.textContent = entry.size >= 100000 ? (entry.size / 1e6).toFixed(1) + ' MB' :
      Math.ceil(entry.size / 1e3) + ' KB';
    label.className = 'sessionCheck';
    label.append(box,title,bytes);
    list.append(label);
    return {entry,box,version:paired.get(entry.path)};
  }
  function showError(e) {
    error.textContent = e?.message || 'Unable to import these tracks. Choose WAV files or another ZIP.';
    error.hidden = false;
    error.scrollIntoView?.({block:'nearest'});
  }
  async function select(files) {
    if (task || !files.length || !dialog.open) return;
    clear();
    const controller = task = new AbortController();
    status('Reading track list…');
    refresh();
    try {
      let entries, skipped = 0;
      if (files.some(isStemZip)) {
        if (files.length !== 1) throw new Error('Choose one stems ZIP or select several audio files together.');
        const source = files[0];
        const bundle = await readStemArchive(source,{signal:controller.signal,frameLimit});
        if (task !== controller || !dialog.open) return;
        archive = bundle;
        entries = archive.entries;
        skipped = archive.skipped;
        name = stemTitle(source.name.replace(/(?: - (?:Dry |Processed )?Stems)?\.zip$/i,''));
      } else {
        if (files.length > 256) throw new Error('Choose a smaller group of tracks.');
        entries = files.filter(file=>supported.test(file.name)).map(file=>({
          name:file.name,path:file.name,size:file.size,file
        }));
        skipped = files.length - entries.length;
      }
      if (!entries.length) throw new Error('Choose WAV, M4A, MP3, AIFF or FLAC tracks. Export instrument parts as audio first.');
      const paired = versions(entries);
      rows = entries.map(entry=>entryRow(entry,paired));
      grouping.value = paired.size ? 'dry' : '';
      $('trackVersionBox').hidden = !paired.size;
      $('bandInstructions').hidden = true;
      $('sourceTitle').textContent = archive ? files[0].name : 'Selected audio files';
      choose.textContent = 'Choose again';
      review.hidden = submit.hidden = false;
      pick();
      const omitted = archive?.skippedAudio || 0;
      const other = skipped - omitted;
      status(entries.length + (entries.length === 1 ? ' audio track' : ' audio tracks') +
        (other ? ' · ' + other + (other === 1 ? ' other file' : ' other files') + ' skipped' : '') +
        ' · All start at 0:00.' + (omitted ? ' Skipped ' + omitted +
          (omitted === 1 ? ' unavailable audio file.' : ' unavailable audio files.') +
          ' Extract or re-export missing tracks separately.' : ''));
      note.classList.toggle('warning',!!omitted);
    } catch (e) {
      if (task !== controller) return;
      status('');
      if (e.name !== 'AbortError') showError(e);
    } finally {
      if (task === controller) {
        task = undefined;
        refresh();
        if (!review.hidden) $('sourceTitle').focus({preventScroll:true});
        $('trackImportContent').scrollTop = 0;
      }
    }
  }
  async function open(files) {
    if (opening || document.querySelector('dialog[open]')) return;
    opening = true;
    try {
      if (!await commitLive()) return;
      preview.pause();
      clear();
      dialog.showModal();
      $('trackImportContent').scrollTop = 0;
      if (files?.length) await select(files);
    } catch (e) { report(e); }
    finally { opening = false; }
  }
  async function confirm() {
    if (task || submit.disabled || !dialog.open) return;
    const adding = append();
    if (!adding && mixer.count && !await confirmReplace()) return;
    if (task || !dialog.open) return;
    const controller = task = new AbortController();
    const signal = controller.signal;
    const selected = checked();
    error.hidden = true;
    refresh();
    status('Preparing selected audio…',0);
    cancel.focus();
    try {
      const batch = selected.map(({entry,version})=>({
        title:stemTitle(version ? entry.name.replace(pairSuffix,'') : entry.name.replace(supported,'')),
        async read(onProgress) {
          if (signal.aborted) throw canceled();
          return entry.file || archive.read(entry,{signal,onProgress});
        }
      }));
      await apply({batch,append:adding,name,signal,
        notify:(label,fraction)=>{ if (task === controller) status(label,fraction); }});
      if (task === controller && dialog.open) dialog.close();
    } catch (e) {
      if (task !== controller) return;
      status('The current project is unchanged.');
      if (e.name !== 'AbortError') showError(e);
    } finally {
      if (task === controller) { task = undefined; refresh(); }
    }
  }

  for (const id of ['importStemsHome','importStemsLayer']) $(id).onclick = ()=>open();
  choose.onclick = ()=>browse.click();
  browse.onchange = () => {
    const files = Array.from(browse.files);
    browse.value = '';
    select(files);
  };
  submit.onclick = confirm;
  $('pickTracks').onclick = grouping.onchange = destination.onchange = pick;
  $('clearTracks').onclick = () => { for (const row of rows) row.box.checked = false; refresh(); };
  cancel.onclick = close.onclick = () => { task?.abort(); dialog.close(); };
  dialog.addEventListener('cancel',()=>task?.abort());
  dialog.addEventListener('close',()=>{ if (!dialog.open) clear(); });
  function sync(busy) {
    $('importStemsHome').disabled = $('importStemsLayer').disabled = busy;
  }
  return {open,sync};
}
