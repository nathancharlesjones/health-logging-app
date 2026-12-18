// Backups made by earlier versions must keep importing. Each fixture here is a
// real zip written by that version and committed unchanged: never regenerate
// one. When the export format changes, add a new fixture beside the old ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseExportFiles, validate, fieldsToForm } from '../../app/logic.js';
import { readZip } from '../../app/zip.js';

const fixture = (name) => { const b = readFileSync(new URL(`../fixtures/${name}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

test('v2 (Dec 2026) incremental backup still parses, with its entries, photos and deletions', () => {
  const { meta, entries, photos, deleted } = parseExportFiles(readZip(fixture('backup-v2-2026-12.zip')));
  assert.equal(meta.app, 'sys-health');
  assert.deepEqual(meta.scope, { type: 'new' });
  assert.equal(entries.length, 16);
  assert.equal(photos.length, 13);
  assert.deepEqual(deleted, [{ id: 'sim-9-gone', deleted_at: '2026-12-15T12:00:00.000Z' }]);
  assert.deepEqual(entries.filter((e) => e.kind === 'morning').map((e) => [e.id, e.day, e.fields.weight]),
    [['sim-9-m-0005', '2026-12-14', 201.6], ['sim-9-m-0019', '2026-12-15', 201.8]]);
  for (const e of entries) {   // and today's app still accepts every entry in it
    const r = validate({ kind: e.kind, vals: fieldsToForm(e.kind, e.fields), photoIds: e.photos, occurred: new Date(e.occurred_at), now: new Date('2030-01-01') });
    assert.deepEqual(r.errors, [], e.id);
  }
});
