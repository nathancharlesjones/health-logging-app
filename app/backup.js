// backup.js — export to / import from a zip. Uses storage but no DOM, so the
// browser tests can call it directly.
import * as db from './db.js';
import { makeZip, readZip } from './zip.js';
import { buildExportFiles, parseExportFiles, selectForExport } from './logic.js';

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
  await db.markExported(entries, deleted.map((d) => d.id));
  return { blob, entries: entries.length, photos: photos.length, deleted: deleted.length };
}

export async function pendingExport() {
  const [entries, exported, deleted] = await Promise.all([db.allEntries(), db.allExported(), db.allDeleted()]);
  return selectForExport({ entries, exported, deleted, scope: { type: 'new' } });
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
