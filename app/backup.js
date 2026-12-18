// backup.js — export to / import from a zip. Uses storage but no DOM, so the
// browser tests can call it directly.
import * as db from './db.js';
import { makeZip, readZip } from './zip.js';
import { buildExportFiles, parseExportFiles, selectForExport, compareExport, backupCoverage, uncheckedEntries } from './logic.js';

// scope: { type: 'new' } (default: only what no backup has yet), { type: 'all' },
// or { type: 'range', from, to }. Returns blob: null when there is nothing to export.
// Everything exported is recorded as backed up, so the next 'new' export skips it.
export async function exportBackup({ scope = { type: 'new' }, now = new Date(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  const [all, exported, deletedAll] = await Promise.all([db.allEntries(), db.allExported(), db.allDeleted()]);
  const { entries, deleted } = selectForExport({ entries: all, exported, deleted: deletedAll, scope });
  if (!entries.length && !deleted.length) return { blob: null, entries: 0, photos: 0, deleted: 0 };
  const photos = [];
  for (const id of entries.flatMap((e) => e.photos)) {
    const p = await db.getPhoto(id);
    if (p) photos.push({ id: p.id, type: p.type, data: new Uint8Array(await p.blob.arrayBuffer()) });
  }
  const blob = makeZip(buildExportFiles({ entries, photos, deleted, scope, now, timezone }), now);
  // Read the zip back before trusting it: if it isn't exactly what was meant to go
  // in, say so loudly and don't count anything as backed up.
  let problems;
  try {
    problems = compareExport({ entries, photos }, parseExportFiles(readZip(await blob.arrayBuffer())));
  } catch (err) {
    problems = [err.message];
  }
  if (problems.length) throw new Error(`The export failed its self-check (${problems.join('; ')})`);
  await db.markExported(entries, deleted.map((d) => d.id));
  return { blob, entries: entries.length, photos: photos.length, deleted: deleted.length };
}

export async function pendingExport() {
  const [entries, exported, deleted] = await Promise.all([db.allEntries(), db.allExported(), db.allDeleted()]);
  return selectForExport({ entries, exported, deleted, scope: { type: 'new' } });
}

const sha256 = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

// files: [{ name, arrayBuffer }] — zips the user picked. Reads them one at a time
// (keeping only entries and photo hashes, not photos), checks the phone's data
// against them, and records every entry version they were found to hold.
// -> { entries, photos, covered, missing, differ, errors: [{ name, message }] }
export async function checkBackups(files) {
  const backups = [];
  const errors = [];
  for (const f of files) {
    try {
      const parsed = parseExportFiles(readZip(await f.arrayBuffer()));
      const photoHashes = new Map();
      for (const ph of parsed.photos) photoHashes.set(ph.id, await sha256(ph.data));
      backups.push({ exported_at: parsed.meta.exported_at, entries: parsed.entries, deleted: parsed.deleted, photoHashes });
    } catch (err) {
      errors.push({ name: f.name, message: err.message });
    }
  }
  const entries = await db.allEntries();
  const photoHashes = new Map();
  for (const id of entries.flatMap((e) => e.photos)) {
    const ph = await db.getPhoto(id);
    if (ph) photoHashes.set(id, await sha256(await ph.blob.arrayBuffer()));
  }
  const r = backupCoverage({ entries, photoHashes, backups });
  await db.markChecked(r.covered);
  return { entries: entries.length, photos: photoHashes.size, ...r, errors };
}

export async function unchecked() {
  const [entries, checked] = await Promise.all([db.allEntries(), db.allChecked()]);
  return uncheckedEntries({ entries, checked });
}

// Validates the whole zip before writing anything. Same ids overwrite, so
// importing the same backup twice is harmless.
export async function importBackup(arrayBuffer, { now = new Date() } = {}) {
  const { meta, entries, photos, deleted } = parseExportFiles(readZip(arrayBuffer));
  await db.importAll(entries, photos.map((p) => ({
    id: p.id, type: p.type, blob: new Blob([p.data], { type: p.type }), created_at: now.toISOString(),
  })), deleted);
  return meta;
}
