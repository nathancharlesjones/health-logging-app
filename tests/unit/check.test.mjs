// Checking backups: an export verifies its own zip, and the user can show the
// app their saved zips to confirm everything on the phone is in them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../app/logic.js';
import { makeZip, readZip } from '../../app/zip.js';

const entry = (id, day, extra = {}) => ({ id, kind: 'note', day, occurred_at: `${day}T18:00:00.000Z`, logged_at: `${day}T18:00:00.000Z`,
  updated_at: `${day}T18:00:00.000Z`, fields: { text: id }, photos: [], ...extra });
const backup = (exported_at, entries, photoHashes = {}, deleted = []) => ({ exported_at, entries, deleted, photoHashes: new Map(Object.entries(photoHashes)) });

test('backupCoverage: an entry is covered when the latest backup copy matches exactly, photos included', () => {
  const a = entry('a', '2026-12-01', { photos: ['p1'] });
  const b = entry('b', '2026-12-02');
  const r = L.backupCoverage({
    entries: [a, b], photoHashes: new Map([['p1', 'h1']]),
    backups: [backup('2026-12-03T00:00:00Z', [a, b], { p1: 'h1' })],
  });
  assert.deepEqual(r.covered, [{ id: 'a', updated_at: a.updated_at }, { id: 'b', updated_at: b.updated_at }]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.differ, []);
});

test('backupCoverage: missing entries, edited-since-backup entries and bad photos are not covered', () => {
  const a = entry('a', '2026-12-01');
  const b = entry('b', '2026-12-02', { photos: ['p1'] });
  const c = entry('c', '2026-12-03');
  const edited = { ...a, fields: { text: 'changed' }, updated_at: '2026-12-05T00:00:00.000Z' };
  const r = L.backupCoverage({
    entries: [edited, b, c], photoHashes: new Map([['p1', 'h1']]),
    backups: [backup('2026-12-04T00:00:00Z', [a, b], { p1: 'CORRUPT' })],
  });
  assert.deepEqual(r.covered, []);
  assert.deepEqual(r.missing.map((e) => e.id), ['c']);
  assert.deepEqual(r.differ.map((e) => e.id).sort(), ['a', 'b']);
});

test('backupCoverage: extra data in the backups is fine; zips may be chosen in any order', () => {
  const old = entry('a', '2026-12-01');
  const cur = { ...old, fields: { text: 'edited' }, updated_at: '2026-12-02T00:00:00.000Z' };
  const r = L.backupCoverage({
    entries: [cur], photoHashes: new Map(),
    backups: [
      backup('2026-12-03T00:00:00Z', [cur, entry('gone', '2026-11-01')]),   // newer backup, listed first
      backup('2026-12-01T20:00:00Z', [old]),
    ],
  });
  assert.deepEqual(r.covered.map((x) => x.id), ['a']);
});

test('backupCoverage: the latest backup wins, like importing in order would', () => {
  const a = entry('a', '2026-12-01');
  const stale = { ...a, fields: { text: 'older copy' } };
  const r1 = L.backupCoverage({ entries: [a], photoHashes: new Map(),
    backups: [backup('2026-12-01T00:00:00Z', [a]), backup('2026-12-02T00:00:00Z', [stale])] });
  assert.deepEqual(r1.differ.map((e) => e.id), ['a']);
  const r2 = L.backupCoverage({ entries: [a], photoHashes: new Map(),
    backups: [backup('2026-12-01T00:00:00Z', [a]), backup('2026-12-02T00:00:00Z', [], {}, [{ id: 'a', deleted_at: 'x' }])] });
  assert.deepEqual(r2.differ.map((e) => e.id), ['a']);   // a restore would delete it
});

test('backupCoverage ignores key order in stored entries', () => {
  const a = entry('a', '2026-12-01');
  const shuffled = Object.fromEntries(Object.entries(a).reverse());
  const r = L.backupCoverage({ entries: [a], photoHashes: new Map(), backups: [backup('2026-12-02T00:00:00Z', [shuffled])] });
  assert.equal(r.covered.length, 1);
});

test('uncheckedEntries: entries whose current version has not been confirmed in a backup', () => {
  const a = entry('a', '2026-12-01');
  const b = entry('b', '2026-12-02');
  const checked = [{ id: 'a', updated_at: a.updated_at }, { id: 'b', updated_at: 'older' }];
  assert.deepEqual(L.uncheckedEntries({ entries: [a, b], checked }).map((e) => e.id), ['b']);
});

test('dayRanges: readable runs of days', () => {
  assert.equal(L.dayRanges([]), '');
  assert.equal(L.dayRanges(['2026-11-03']), 'Nov 3');
  assert.equal(L.dayRanges(['2026-11-05', '2026-11-03', '2026-11-04', '2026-11-04', '2026-11-09']), 'Nov 3–5, Nov 9');
  assert.equal(L.dayRanges(['2026-12-31', '2027-01-01']), 'Dec 31–Jan 1');
  const many = Array.from({ length: 10 }, (_, i) => L.addDays('2026-01-01', i * 3));
  assert.equal(L.dayRanges(many), 'Jan 1, Jan 4, Jan 7, Jan 10, Jan 13 and 5 more');
});

test('compareExport: a faithful zip passes; a dropped entry, changed field or corrupted photo is reported', async () => {
  const a = entry('a', '2026-12-01', { photos: ['p1'] });
  const b = entry('b', '2026-12-02');
  const photos = [{ id: 'p1', type: 'image/jpeg', data: new Uint8Array([1, 2, 3]) }];
  const parse = async (files) => L.parseExportFiles(readZip(await makeZip(files).arrayBuffer()));
  const build = (es, ps) => L.buildExportFiles({ entries: es, photos: ps, now: new Date(), timezone: 'UTC' });

  assert.deepEqual(L.compareExport({ entries: [a, b], photos }, await parse(build([a, b], photos))), []);
  assert.match(L.compareExport({ entries: [a, b], photos }, await parse(build([a], photos))).join(), /1 entry missing/);
  assert.match(L.compareExport({ entries: [a, b], photos }, await parse(build([a, { ...b, fields: {} }], photos))).join(), /1 entry differs/);
  const bad = [{ ...photos[0], data: new Uint8Array([1, 2, 4]) }];
  assert.match(L.compareExport({ entries: [a, b], photos }, await parse(build([a, b], bad))).join(), /1 photo/);
});
