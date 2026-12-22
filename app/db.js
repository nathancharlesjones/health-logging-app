// db.js — IndexedDB storage. Object stores:
//   entries: { id, kind, day, occurred_at, logged_at, updated_at, fields, photos[] }
//   photos:  { id, blob, type, created_at }
//   drafts:  { key, kind, id, day, vals, when, photoIds, pending[{id, blob}], removed[], saved_at }
//   exported: { id, updated_at }  the version of each entry last written to a backup
//   deleted:  { id, deleted_at }  backed-up entries deleted since, not yet in a later backup
//   checked:  { id, updated_at }  entry versions confirmed in a backup zip the user showed the app
//   habits:   { id, short, long, description, order, periods[{from, to}], created_at, updated_at }
//   (exported and checked also hold habits, keyed 'habit:<id>')
// Nothing here touches the network.
//
// Changing the schema: bump DB_VERSION and add an `if (ev.oldVersion < N)` step
// below. Never rename DB_NAME or drop a step, or existing data stops loading.
import { APP_ID, habitKey } from './logic.js';

const DB_NAME = APP_ID;
const DB_VERSION = 3;
const STORES = ['entries', 'photos', 'drafts', 'exported', 'deleted', 'checked', 'habits'];
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = req.result;
        if (ev.oldVersion < 1) {
          db.createObjectStore('entries', { keyPath: 'id' }).createIndex('day', 'day');
          db.createObjectStore('photos', { keyPath: 'id' });
          db.createObjectStore('drafts', { keyPath: 'key' });
          db.createObjectStore('exported', { keyPath: 'id' });
          db.createObjectStore('deleted', { keyPath: 'id' });
        }
        if (ev.oldVersion < 2) db.createObjectStore('checked', { keyPath: 'id' });   // v2.1
        if (ev.oldVersion < 3) db.createObjectStore('habits', { keyPath: 'id' });    // v2.2
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const wait = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
});

async function read(name, fn) {
  const db = await open();
  return wait(fn(db.transaction(name).objectStore(name)));
}

async function write(names, fn) {
  const db = await open();
  const tx = db.transaction(names, 'readwrite');
  fn(tx);
  return done(tx);
}

// ---- entries ----
export const entriesForDay = (day) => read('entries', (s) => s.index('day').getAll(day));
export const allEntries = () => read('entries', (s) => s.getAll());
export const getEntry = (id) => read('entries', (s) => s.get(id));

// Saves an entry together with its new photos and deletes photos it no longer
// uses, all in one transaction: either everything is written or nothing is.
export const saveEntry = (entry, { newPhotos = [], removedPhotoIds = [] } = {}) =>
  write(['entries', 'photos'], (tx) => {
    for (const p of newPhotos) tx.objectStore('photos').put(p);
    tx.objectStore('entries').put(entry);
    for (const id of removedPhotoIds) tx.objectStore('photos').delete(id);
  });

// If the entry is in a backup, remember the deletion so the next backup records it.
export const deleteEntry = (entry, { now = new Date() } = {}) =>
  write(['entries', 'photos', 'exported', 'deleted', 'checked'], (tx) => {
    tx.objectStore('entries').delete(entry.id);
    tx.objectStore('checked').delete(entry.id);
    for (const pid of entry.photos || []) tx.objectStore('photos').delete(pid);
    const exported = tx.objectStore('exported');
    exported.get(entry.id).onsuccess = (ev) => {
      if (!ev.target.result) return;
      exported.delete(entry.id);
      tx.objectStore('deleted').put({ id: entry.id, deleted_at: now.toISOString() });
    };
  });

// ---- photos ----
export const getPhoto = (id) => read('photos', (s) => s.get(id));
export const allPhotos = () => read('photos', (s) => s.getAll());

// ---- drafts (unsaved form state) ----
export const getDraft = (key) => read('drafts', (s) => s.get(key));
export const allDrafts = () => read('drafts', (s) => s.getAll());
export const putDraft = (draft) => write(['drafts'], (tx) => tx.objectStore('drafts').put(draft));
export const deleteDraft = (key) => write(['drafts'], (tx) => tx.objectStore('drafts').delete(key));

// ---- habits ----
export const allHabits = () => read('habits', (s) => s.getAll());
export const putHabit = (habit) => write(['habits'], (tx) => tx.objectStore('habits').put(habit));

// ---- backup bookkeeping ----
export const allExported = () => read('exported', (s) => s.getAll());
export const allDeleted = () => read('deleted', (s) => s.getAll());

// After a backup is written: its entries are now backed up at this version, and
// the deletions it records no longer need recording.
export const markExported = (entries, deletedIds = [], habits = []) =>
  write(['exported', 'deleted'], (tx) => {
    for (const e of entries) tx.objectStore('exported').put({ id: e.id, updated_at: e.updated_at });
    for (const h of habits) tx.objectStore('exported').put({ id: habitKey(h.id), updated_at: h.updated_at });
    for (const id of deletedIds) tx.objectStore('deleted').delete(id);
  });

export const allChecked = () => read('checked', (s) => s.getAll());
export const markChecked = (versions) =>
  write(['checked'], (tx) => { for (const v of versions) tx.objectStore('checked').put(v); });

// ---- bulk ----
export async function counts() {
  const db = await open();
  const tx = db.transaction(['entries', 'photos']);
  const [entries, photos] = await Promise.all([
    wait(tx.objectStore('entries').count()),
    wait(tx.objectStore('photos').count()),
  ]);
  return { entries, photos };
}

// Atomic import: deletions, photos and entries land together or not at all.
// Imported entries came from a backup the user holds, so they count as exported
// and as checked (they are, byte for byte, what that zip contains).
// A habit is only replaced by a newer version, so an old backup can't undo a rename.
export const importAll = (entries, photos, deleted = [], habits = []) =>
  write(['entries', 'photos', 'exported', 'checked', 'habits'], (tx) => {
    for (const h of habits) {
      tx.objectStore('habits').get(h.id).onsuccess = (ev) => {
        const mine = ev.target.result;
        if (mine && mine.updated_at > h.updated_at) return;
        tx.objectStore('habits').put(h);
        tx.objectStore('exported').put({ id: habitKey(h.id), updated_at: h.updated_at });
        tx.objectStore('checked').put({ id: habitKey(h.id), updated_at: h.updated_at });
      };
    }
    const store = tx.objectStore('entries');
    for (const { id } of deleted) {
      store.get(id).onsuccess = (ev) => {
        const old = ev.target.result;
        if (!old) return;
        store.delete(id);
        tx.objectStore('exported').delete(id);
        tx.objectStore('checked').delete(id);
        for (const pid of old.photos || []) tx.objectStore('photos').delete(pid);
      };
    }
    // Queued after the deletions' reads, so a deleted id that the same backup
    // also contains ends up present.
    store.count().onsuccess = () => {
      for (const p of photos) tx.objectStore('photos').put(p);
      for (const e of entries) {
        store.put(e);
        tx.objectStore('exported').put({ id: e.id, updated_at: e.updated_at });
        tx.objectStore('checked').put({ id: e.id, updated_at: e.updated_at });
      }
    };
  });

export const clearAll = () =>
  write(STORES, (tx) => {
    for (const s of STORES) tx.objectStore(s).clear();
  });
