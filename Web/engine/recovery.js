// IndexedDB holds only projects explicitly saved in this app. Each transaction
// publishes a complete revision and retires unused PCM atomically. No samples
// or project titles go to localStorage, the service worker or a server.
const database = 'effbandlab.projects.v1';
const unique = () => Array.from(crypto.getRandomValues(new Uint32Array(4)),v=>v.toString(16).padStart(8,'0')).join('');
const unavailable = () => new Error('Local storage is unavailable. You can still download and open backup files.');
const conflict = () => new Error('This project changed in another window. Reopen Backups to see its latest save.');
const missing = () => new Error('This copy is incomplete. Try its previous save or open a backup file.');
const summary = ({key,name,date,layers,size}) => ({key,name,date,layers,size});
const info = record => ({
  id:record.id, latest:summary(record.latest), previous:record.previous && summary(record.previous)
});
function collect(records) {
  const keys = new Set();
  for (const {latest, previous} of records) {
    for (const key of latest.audio) keys.add(key);
    if (previous) for (const key of previous.audio) keys.add(key);
  }
  return keys;
}

export function createProjectStore(factory = () => globalThis.indexedDB) {
  const media = new WeakMap(), pending = new WeakMap();

  async function open() {
    return new Promise((resolve,reject) => {
      let request, blocked = false;
      try { request = factory().open(database,1); }
      catch { reject(unavailable()); return; }
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('projects',{keyPath:'id'});
        db.createObjectStore('audio');
      };
      request.onblocked = () => { blocked = true; reject(unavailable()); };
      request.onerror = () => reject(request.error || unavailable());
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
    });
  }

  // Chain requests inside IDB events. Awaiting unrelated promises between
  // requests would let WebKit close the transaction before the next write.
  async function access(mode, body) {
    const db = await open();
    try {
      return await new Promise((resolve,reject) => {
        const transaction = db.transaction(['projects','audio'],mode);
        const projects = transaction.objectStore('projects'), audio = transaction.objectStore('audio');
        let result, failure;
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(failure || transaction.error || unavailable());
        function read(request, action) {
          request.onerror = () => { failure = request.error; };
          request.onsuccess = () => {
            try { action(request.result); }
            catch (error) {
              failure = error;
              transaction.abort();
            }
          };
        }
        body({projects,audio,read,finish:value => { result = value; }});
      });
    } finally { db.close(); }
  }

  function list() {
    return access('readonly',({projects,read,finish}) => {
      read(projects.getAll(), rows => finish(rows.map(info).sort((a,b)=>b.latest.date-a.latest.date)));
    });
  }

  function save({header, audio:parts}, {name,layers}, current) {
    const chunks = new Map();
    const keys = parts.map(blob => {
      if (!media.has(blob)) media.set(blob,unique());
      const key = media.get(blob);
      chunks.set(key,blob);
      return key;
    });
    const revision = {key:unique(),name,layers,date:Date.now(),header,audio:keys,
      size:parts.reduce((sum,blob)=>sum+blob.size,header.size)};
    return access('readwrite',({projects,audio,read,finish}) => {
      read(projects.getAll(),rows => {
        const old = current && rows.find(entry=>entry.id===current.id);
        // Two tabs can edit one restore. Fork on conflict so neither
        // performance can overwrite the other or revive a deleted slot.
        const update = old && old.latest.key === current.latest.key;
        const record = {id:update ? old.id : unique(),latest:revision,previous:update ? old.latest : null};
        const before = collect(rows);
        const after = collect([...rows.filter(r=>r.id!==record.id),record]);
        for (const [key,blob] of chunks) {
          if (!before.has(key)) audio.add(blob,key);
        }
        projects.put(record);
        for (const key of before) if (!after.has(key)) audio.delete(key);
        finish(info(record));
      });
    });
  }

  function load(entry, previous = false) {
    const which = previous ? 'previous' : 'latest';
    return access('readonly',({projects,audio,read,finish}) => {
      read(projects.get(entry.id),record => {
        const value = record?.[which];
        if (!value || value.key !== entry[which]?.key) throw conflict();
        if (!value.audio.length || value.audio.length>9) throw missing();
        const parts = [value.header];
        let left = value.audio.length;
        value.audio.forEach((key,i) => read(audio.get(key),blob => {
          if (!blob?.size) throw missing();
          parts[i+1] = blob;
          if (--left) return;
          const file = new Blob(parts,{type:'application/octet-stream'});
          if (file.size!==value.size) throw missing();
          pending.set(file,value.audio);
          finish(file);
        }));
      });
    });
  }

  function remove(entry) {
    return access('readwrite',({projects,audio,read}) => {
      read(projects.getAll(),rows => {
        const old = rows.find(row=>row.id===entry.id);
        if (!old || old.latest.key !== entry.latest.key) throw conflict();
        const keep = collect(rows.filter(row=>row!==old));
        for (const key of collect([old])) if (!keep.has(key)) audio.delete(key);
        projects.delete(entry.id);
      });
    });
  }
  // Called after checksums and every layer have passed validation. Reuse
  // the stored PCM across a reload or another browser window.
  function verified(file,index,blob) {
    const key = pending.get(file)?.[index];
    if (key && blob) media.set(blob,key);
  }
  return {list, save, load, remove, verified};
}

// Each editing session chooses its own autosave setting. Opening another
// recording never opts it in. Only one snapshot can be in flight at once.
// A later change is queued and never gets a "Saved" label for an older write.
export function projectRecovery(codec, store, notify, wait = 900) {
  let session = {}, timer;
  function state() {
    const {current,autosave,revision,saved,pending,error} = session;
    return {current,autosave:!!autosave,dirty:revision!==saved,writing:!!pending,error};
  }
  function publish() { notify(state()); }
  function schedule() {
    clearTimeout(timer);
    if (session.autosave && session.snapshot && !session.error && !session.pending && session.saved!==session.revision)
      timer = setTimeout(()=>flush(),wait);
  }
  function begin(snapshot,current = null) {
    clearTimeout(timer);
    session = {current,snapshot,revision:snapshot ? 1 : 0,saved:current ? 1 : 0,autosave:false};
    publish();
  }
  function changed(snapshot) {
    if (!snapshot) return;
    session.snapshot = snapshot;
    ++session.revision;
    schedule();
    publish();
  }
  async function flush(force = false) {
    clearTimeout(timer);
    const target = session;
    if (target.pending && !await target.pending) return false;
    if (target !== session || !target.snapshot || (!target.autosave && !force)) return true;
    if (target.pending) return target.pending;
    if (target.saved === target.revision) return true;
    const {snapshot,revision} = target;
    target.error = null;
    const write = async () => {
      try {
        const parts = await codec.pack(snapshot);
        const {name,items} = snapshot.project;
        target.current = await store.save(parts,{name,layers:items.length},target.current);
        target.saved = revision;
        return true;
      } catch (error) {
        target.error = error;
        return false;
      }
    };
    target.pending = write().finally(()=>{
      target.pending = null;
      if (target === session) { schedule(); publish(); }
    });
    publish();
    return target.pending;
  }
  function enable(value) {
    session.autosave = value;
    session.error = null;
    schedule();
    publish();
    if (value) return flush();
  }
  return {state,begin,changed,flush,enable};
}
