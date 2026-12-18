// v2 behaviour: the /sys/health name, open-ended logging (no study length),
// incremental backups, and photo filenames for the copy saved to Downloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../../app/logic.js';

const app = (f) => readFileSync(new URL(`../../app/${f}`, import.meta.url), 'utf8');
const e = (id, day, updated_at = `${day}T12:00:00.000Z`) => ({ id, kind: 'note', day, occurred_at: `${day}T12:00:00.000Z`,
  logged_at: updated_at, updated_at, fields: { text: id }, photos: [] });

test('the app is called /sys/health everywhere a person sees its name', () => {
  assert.equal(L.APP_NAME, '/sys/health');
  const manifest = JSON.parse(app('manifest.webmanifest'));
  assert.equal(manifest.name, '/sys/health');
  assert.equal(manifest.short_name, '/sys/health');
  assert.match(app('index.html'), /<title>\/sys\/health<\/title>/);
  assert.match(L.exportReadme(), /^\/sys\/health export/);
  for (const f of ['app.js', 'logic.js', 'index.html', 'manifest.webmanifest', 'db.js', 'backup.js', 'sw.js']) {
    assert.doesNotMatch(app(f), /turtle/i, `${f} still says Turtle`);
  }
});

test('no two-week / study framing is left in anything the user sees', () => {
  assert.equal(L.STUDY_DAYS, undefined);
  assert.equal(L.studyDayLabel, undefined);
  for (const text of [L.exportReadme(), app('app.js'), app('manifest.webmanifest'), app('index.html')]) {
    assert.doesNotMatch(text, /two[- ]week|\bof 14\b|\b14[- ]day|\bstudy\b/i);
  }
});

test('drink has a neutral cup/glass icon, and every kind has its own icon', () => {
  assert.notEqual(L.KINDS.drink.icon, '🍺');
  const icons = Object.values(L.KINDS).map((k) => k.icon);
  assert.equal(new Set(icons).size, icons.length);
});

test('no kind opens the camera on its own', () => {
  for (const [kind, K] of Object.entries(L.KINDS)) assert.ok(!K.cameraFirst, kind);
});

test('selectForExport "new": never-exported and edited-since-export entries, plus pending deletions', () => {
  const entries = [e('a', '2026-11-16'), e('b', '2026-11-17'), e('c', '2026-11-18', '2026-11-20T00:00:00.000Z')];
  const exported = [{ id: 'a', updated_at: entries[0].updated_at }, { id: 'c', updated_at: '2026-11-18T12:00:00.000Z' }];
  const deleted = [{ id: 'gone', deleted_at: '2026-11-19T00:00:00.000Z' }];
  const r = L.selectForExport({ entries, exported, deleted, scope: { type: 'new' } });
  assert.deepEqual(r.entries.map((x) => x.id), ['b', 'c']);   // a is unchanged since export; c was edited after it
  assert.deepEqual(r.deleted, deleted);
});

test('selectForExport "new" with nothing pending is empty', () => {
  const entries = [e('a', '2026-11-16')];
  const r = L.selectForExport({ entries, exported: [{ id: 'a', updated_at: entries[0].updated_at }], deleted: [], scope: { type: 'new' } });
  assert.deepEqual(r, { entries: [], deleted: [] });
  assert.equal(L.pendingExportCount({ entries, exported: [{ id: 'a', updated_at: entries[0].updated_at }], deleted: [] }), 0);
  assert.equal(L.pendingExportCount({ entries, exported: [], deleted: [{ id: 'x', deleted_at: 'z' }] }), 2);
});

test('selectForExport "range": logical days, both ends included, exported or not; no deletions', () => {
  const entries = ['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17'].map((d, i) => e(`e${i}`, d));
  const r = L.selectForExport({ entries, exported: [{ id: 'e1', updated_at: entries[1].updated_at }],
    deleted: [{ id: 'gone', deleted_at: 'x' }], scope: { type: 'range', from: '2026-11-15', to: '2026-11-16' } });
  assert.deepEqual(r.entries.map((x) => x.id), ['e1', 'e2']);
  assert.deepEqual(r.deleted, []);
});

test('selectForExport "all": every entry and pending deletion', () => {
  const entries = [e('a', '2026-11-16'), e('b', '2026-11-17')];
  const r = L.selectForExport({ entries, exported: entries.map(({ id, updated_at }) => ({ id, updated_at })),
    deleted: [{ id: 'gone', deleted_at: 'x' }], scope: { type: 'all' } });
  assert.deepEqual(r.entries.map((x) => x.id), ['a', 'b']);
  assert.equal(r.deleted.length, 1);
});

test('export filenames are filesystem-safe, say what they hold, and differ between exports on the same day', () => {
  const now = new Date(2026, 10, 16, 9, 5);
  const names = [
    L.exportFilename({ type: 'new' }, now),
    L.exportFilename({ type: 'all' }, now),
    L.exportFilename({ type: 'range', from: '2026-11-01', to: '2026-11-15' }, now),
  ];
  assert.deepEqual(names, ['sys-health-2026-11-16-0905-new.zip', 'sys-health-2026-11-16-0905-all.zip',
    'sys-health-2026-11-01-to-2026-11-15.zip']);
  assert.notEqual(L.exportFilename({ type: 'new' }, now), L.exportFilename({ type: 'new' }, new Date(2026, 10, 16, 21, 30)));
  for (const n of names) assert.match(n, /^[a-z0-9.-]+$/);
});

test('photo filenames for the Downloads copy are safe, time-stamped and keep the right extension', () => {
  const now = new Date(2026, 10, 16, 9, 5, 7);
  assert.equal(L.photoFilename(now, 'image/jpeg'), 'sys-health-photo-20261116-090507.jpg');
  assert.equal(L.photoFilename(now, 'image/png'), 'sys-health-photo-20261116-090507.png');
  assert.equal(L.photoFilename(now, 'image/heic'), 'sys-health-photo-20261116-090507.heic');
  assert.equal(L.photoFilename(now, ''), 'sys-health-photo-20261116-090507.jpg');
});

test('exports record their scope and deletions, and import validates them', () => {
  const files = L.buildExportFiles({ entries: [e('a', '2026-11-16')], photos: [], now: new Date(), timezone: 'UTC',
    scope: { type: 'new' }, deleted: [{ id: 'gone', deleted_at: '2026-11-16T00:00:00.000Z' }] });
  const back = L.parseExportFiles(files);
  assert.equal(back.meta.app, 'sys-health');
  assert.deepEqual(back.meta.scope, { type: 'new' });
  assert.deepEqual(back.deleted, [{ id: 'gone', deleted_at: '2026-11-16T00:00:00.000Z' }]);
  assert.equal(back.meta.study_start_day, undefined);

  const enc = new TextEncoder();
  const bad = (o) => [{ name: 'entries.json', data: enc.encode(JSON.stringify({ app: 'sys-health', schema: 1, entries: [], ...o })) }];
  assert.throws(() => L.parseExportFiles(bad({ deleted: 'nope' })), /deleted/);
  assert.throws(() => L.parseExportFiles(bad({ deleted: [{ deleted_at: 'x' }] })), /deleted/);
  assert.deepEqual(L.parseExportFiles(bad({})).deleted, []);   // older/full exports without the list are fine
});

test('an edit always changes updated_at, even if the clock hasn’t moved or went backwards', () => {
  const t = new Date('2026-11-16T15:00:00.000Z');
  const first = L.buildEntry({ kind: 'note', fields: { text: 'a' }, photoIds: [], occurred: t, now: t });
  const same = L.buildEntry({ existing: first, kind: 'note', fields: { text: 'b' }, photoIds: [], occurred: t, now: t });
  assert.ok(same.updated_at > first.updated_at);
  const back = L.buildEntry({ existing: same, kind: 'note', fields: { text: 'c' }, photoIds: [], occurred: t, now: new Date('2026-11-15T00:00:00.000Z') });
  assert.ok(back.updated_at > same.updated_at);
  assert.equal(L.pendingExportCount({ entries: [same], exported: [{ id: first.id, updated_at: first.updated_at }] }), 1);
});
