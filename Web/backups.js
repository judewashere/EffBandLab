import { createProjectCodec } from './engine/project.js';
import { createProjectStore, projectRecovery } from './engine/recovery.js';
import { element } from './visuals.js';

const $ = element;
const fileSize = n => n < 1e6 ? Math.ceil(n/1000)+' KB' : (n/1e6).toFixed(1)+' MB';
const layerCount = n => n===1 ? '1 layer' : n+' layers';
const timestamp = date => new Date(date).toLocaleString(undefined,{dateStyle:'short',timeStyle:'medium'});
function details({project,reference}) {
  return layerCount(project.items.length)+' · '+project.rate/1000+' kHz'+(reference ? ' · Reference included' : '');
}
function explain(error) {
  if (error?.name==='QuotaExceededError')
    return 'Storage is full. Download a backup file before removing any saved projects.';
  return error?.message || 'Could not save this project here. Download a backup file instead.';
}
function action(label,run,className='') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.className = className;
  button.onclick = run;
  return button;
}

export function bindBackups({frameLimit,boundedName,snapshot,restore,pause,report,rename}) {
  const dialog = $('backupDialog'), toolbar = $('backups');
  const codec = createProjectCodec(frameLimit), store = createProjectStore();
  const recovery = projectRecovery(codec,store,stateChanged);
  let last, job, review, url, file, saveError, listRequest=0, locked=true, visibleKey, restoring=false, suspended;

  function error(problem) {
    $('backupError').textContent = problem ? explain(problem) : '';
    $('backupError').hidden = !problem;
  }
  function releaseDownload() {
    if (url) {
      const address = url;
      setTimeout(()=>URL.revokeObjectURL(address),30000);
      url = null;
    }
    file = null;
    $('backupReady').hidden = true;
    $('backupLink').removeAttribute('href');
  }
  function refresh() {
    const {current,autosave,dirty,writing,error:failure} = recovery.state();
    const busy = !!job || restoring || !$('projectRename').hidden, saving = busy || writing;
    toolbar.disabled = $('backupHome').disabled = locked || busy;
    toolbar.title = 'Project backups';
    toolbar.removeAttribute('data-state');
    $('backupLabel').textContent = 'Backups';
    let status = '';
    if (last && (current || autosave || writing || failure)) {
      const tag = failure ? 'error' : writing || dirty ? 'dirty' : 'saved';
      toolbar.dataset.state = tag;
      status = failure ? explain(failure) : writing ? 'Saving on this device…' :
        dirty ? autosave ? 'Autosave pending…' : 'Changes since the last save.' :
        'Saved here · '+timestamp(current.latest.date);
      toolbar.title = 'Project backups · '+status;
      $('backupLabel').textContent = failure ? 'Save failed' : writing ? 'Saving…' :
        !dirty && autosave ? 'Saved' : 'Backups';
    }
    if (!dialog.open) return;
    $('backupState').textContent = status;
    $('backupState').classList.toggle('warning',!!failure);
    $('backupCurrent').hidden = $('downloadBackup').hidden = $('autoBox').hidden = $('saveHere').hidden = !last;
    if (last) {
      $('backupName').textContent = last.project.name;
      $('backupDetails').textContent = details(last);
    }
    $('backupIncludes').textContent = last ?
      'Includes full audio, even trimmed sections and reference tracks. Layers, timing and effects stay editable.' :
      'Open an EffBandLab project file (.eblproj) or restore a copy saved on this device.';
    $('openBackup').classList.toggle('primary',!last);
    $('backupMain').hidden = !!review;
    $('backupReview').hidden = !review;
    $('backupAuto').checked = autosave;
    $('backupAuto').disabled = busy || !!saveError || writing;
    $('saveHere').disabled = saving || !!saveError || !dirty;
    $('downloadBackup').disabled = $('shareBackup').disabled = busy;
    $('openBackup').disabled = saving;
    $('editProjectName').disabled = busy;
    $('confirmReview').disabled = $('cancelReview').disabled = saving;
    $('closeBackups').disabled = restoring;
    for (const button of $('backupList').querySelectorAll('button')) button.disabled = saving;
  }
  function stateChanged(state) {
    refresh();
    if (!state.writing && state.error && !dialog.open) report(new Error('Project backup. '+explain(state.error)));
    if (state.current && state.current.latest.key!==visibleKey) {
      visibleKey = state.current.latest.key;
      updateList();
    }
  }
  function begin(current) {
    suspended = null;
    releaseDownload();
    last = snapshot();
    recovery.begin(last,current);
  }
  // Keep the association with a saved project only while its final layer
  // can be restored. Never write an empty revision or autosave a new song
  // into the previous slot.
  function suspend() {
    const state = recovery.state();
    begin();
    suspended = state;
  }
  function resume() {
    const state = suspended;
    begin(state?.current);
    if (state?.current && state.dirty) recovery.changed(last);
    if (state?.autosave) recovery.enable(true);
  }
  function sync(busy) {
    locked = busy;
    if (!busy && !restoring) {
      const next = snapshot();
      if (!next && last) begin();
      else if (next && next !== last) {
        last = next;
        releaseDownload();
        recovery.changed(next);
      }
    }
    refresh();
  }
  async function flush() {
    if (!await recovery.flush()) {
      const message = explain(recovery.state().error)+' Turn off autosave in Backups to continue without a local save.';
      throw new Error(message);
    }
  }
  function ask(question,name,info,notice,label,perform,danger=false) {
    review = perform;
    $('reviewTitle').textContent = question;
    $('reviewName').textContent = name;
    $('reviewDetails').textContent = info;
    $('reviewWarning').textContent = notice;
    $('confirmReview').textContent = label;
    $('confirmReview').classList.toggle('danger',danger);
    refresh();
    dialog.scrollTop = 0;
    $('backupTitle').focus();
  }
  function cancel() {
    review = null;
    error();
    refresh();
  }
  function remove(entry) {
    const {latest,previous} = entry;
    ask('Delete from this device?',latest.name,layerCount(latest.layers)+' · '+timestamp(latest.date),
      'This removes '+(previous ? 'both local saves' : 'the local save')+' for this project. Your open mix and downloaded files will stay intact.',
      'Delete local copy',async () => {
        await store.remove(entry);
        if (suspended?.current?.id === entry.id) suspended = null;
        if (recovery.state().current?.id === entry.id) begin();
        cancel();
        await updateList();
      },true);
  }
  async function updateList() {
    const request = ++listRequest;
    try {
      const entries = await store.list();
      if (request !== listRequest) return;
      saveError = null;
      $('backupHome').querySelector('span').textContent = entries.length ?
        'Restore project · '+entries.length+' saved here' : 'Open a project backup';
      $('backupPrivacy').textContent = 'This app keeps the last two saves for each project here. Clearing site data can erase them. Download a file for safekeeping.';
      const fragment = document.createDocumentFragment();
      for (const entry of entries) {
        const {latest,previous} = entry;
        const row = document.createElement('div'), name = document.createElement('strong');
        const info = document.createElement('span'), actions = document.createElement('div');
        row.className = 'recoveryRow';
        name.dir = 'auto';
        name.textContent = latest.name;
        info.textContent = timestamp(latest.date)+' · '+layerCount(latest.layers)+' · '+fileSize(latest.size);
        actions.className = 'recoveryActions';
        actions.append(action('Restore',()=>openCopy(entry,false),'restoreLatest'));
        if (previous) {
          const before = action('Previous',()=>openCopy(entry,true),'restorePrevious');
          before.title = 'Saved '+timestamp(previous.date);
          actions.append(before);
        }
        actions.append(action('Delete',()=>remove(entry),'plain removeBackup'));
        row.append(name,info,actions);
        fragment.append(row);
      }
      $('backupList').replaceChildren(fragment);
    } catch (err) {
      if (request !== listRequest) return;
      saveError = err;
      $('backupPrivacy').textContent = 'This browser could not open local project storage. File backups are still available.';
      $('backupList').replaceChildren();
    }
    refresh();
  }
  async function task(label,run) {
    if (job || !dialog.open) return;
    const current = job = new AbortController();
    const progress = value => {
      if (job===current) $('backupProgress').textContent = label+(value==null ? '…' : ' · '+Math.round(100*value)+'%');
    };
    error();
    refresh();
    progress();
    try { await run({signal:current.signal,onProgress:progress}); }
    catch (err) {
      if (job===current && err.name!=='AbortError') error(err);
    } finally {
      if (job===current) {
        $('backupProgress').textContent = '';
        job = null;
        refresh();
      }
    }
  }
  async function inspect(blob,options,entry,previous) {
    const saved = await codec.decode(blob,{...options,
      onSource:(track,index)=>store.verified(blob,index,codec.media(track))});
    if (options.signal.aborted) return;
    const origin = previous ? entry.previous : entry?.latest;
    const info = details(saved)+(origin ? ' · '+timestamp(origin.date) : ' · '+fileSize(blob.size));
    const caution = last ? 'This will replace your open mix. Download a backup first if you want to keep any unsaved changes.' :
      'The audio and effects will open together in the studio.';
    ask(previous ? 'Restore the previous save?' : 'Restore this project?',saved.project.name,info,caution,
      'Restore project',async ({onProgress}) => {
        restoring = true;
        refresh();
        try {
          await flush();
          await restore(saved,onProgress);
          begin(previous ? null : entry);
          dialog.close();
        } finally { restoring = false; refresh(); }
      });
  }
  function openCopy(entry,previous) {
    task('Checking backup',async options => inspect(await store.load(entry,previous),options,entry,previous));
  }
  function open(blob) {
    if (locked || document.querySelector('dialog[open]')) return;
    pause();
    dialog.showModal();
    cancel();
    dialog.scrollTop = 0;
    updateList();
    if (blob) task('Checking backup',options=>inspect(blob,options));
  }
  function download() {
    const current = last;
    if (!current) return;
    task('Preparing backup',async options => {
      const blob = await codec.encode(current,options);
      if (options.signal.aborted || current!==last) return;
      releaseDownload();
      const stem = boundedName(current.project.name.replace(/[\p{Cc}\/\\:*?"<>|]/gu,'_').replace(/^[.\s]+|[.\s]+$/g,''),190);
      const name = (stem || 'Studio')+'.eblproj';
      const link = document.createElement('a');
      link.id = 'backupLink';
      link.download = name;
      link.href = url = URL.createObjectURL(blob);
      link.textContent = 'Download '+name+' again';
      $('backupLink').replaceWith(link);
      $('backupBytes').textContent = fileSize(blob.size);
      $('backupReady').hidden = false;
      $('shareBackup').hidden = true;
      try {
        file = new File([blob],name,{type:blob.type});
        if (navigator.share && navigator.canShare?.({files:[file]})) $('shareBackup').hidden = false;
      } catch { file = null; }
      link.click();
    });
  }
  function editing(value) {
    $('projectRename').hidden = !value;
    $('backupName').parentElement.hidden = value;
    error();
    refresh();
    if (value) {
      $('projectName').value = last.project.name;
      $('projectName').focus();
      $('projectName').select();
    }
  }
  $('editProjectName').onclick = () => editing(true);
  $('cancelProjectName').onclick = () => editing(false);
  $('projectRename').onsubmit = event => {
    event.preventDefault();
    const name = $('projectName').value.trim();
    if (!name || /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\/\\\u202a-\u202e\u2066-\u2069]/u.test(name) ||
        /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]*$/u.test(name)) {
      error(new Error('Enter a project name without slashes or control characters.'));
      return;
    }
    rename(name);
    editing(false);
  };
  $('shareBackup').onclick = async () => {
    try { await navigator.share({files:[file]}); }
    catch (err) { if (err.name!=='AbortError') error(err); }
  };
  $('backups').onclick = $('backupHome').onclick = () => open();
  $('downloadBackup').onclick = download;
  $('openBackup').onclick = () => $('backupFile').click();
  $('backupFile').onchange = e => {
    const chosen = e.target.files[0];
    e.target.value = '';
    if (chosen) task('Checking backup',options=>inspect(chosen,options));
  };
  $('backupAuto').onchange = e => {
    error();
    recovery.enable(e.target.checked);
  };
  $('saveHere').onclick = () => { error(); recovery.flush(true); };
  $('cancelReview').onclick = cancel;
  $('confirmReview').onclick = () => {
    if (review) task($('confirmReview').classList.contains('danger') ? 'Deleting local copy' : 'Opening project',review);
  };
  $('closeBackups').onclick = () => dialog.close();
  dialog.addEventListener('cancel',e => {
    if (restoring) e.preventDefault();
    else if (!$('projectRename').hidden) { e.preventDefault(); editing(false); }
    else if (review) { e.preventDefault(); cancel(); }
  });
  dialog.addEventListener('close',() => {
    job?.abort();
    job = review = null;
    editing(false);
    releaseDownload();
    $('backupProgress').textContent = '';
    refresh();
  });
  document.addEventListener('keydown',event => {
    if ((event.ctrlKey || event.metaKey) && event.code==='KeyS' && !event.altKey && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      if (!event.repeat) open();
    }
  });
  document.addEventListener('visibilitychange',() => { if (document.hidden) recovery.flush(); });
  window.addEventListener('pagehide',() => recovery.flush());
  updateList();
  return {sync,begin,open,flush,suspend,resume};
}
