// Habits: definitions with active periods (retire / reinstate), one entry per
// logged occurrence, daily counts, and habits travelling with every backup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../app/logic.js';
import { makeZip, readZip } from '../../app/zip.js';

const t0 = new Date('2026-12-01T15:00:00.000Z');
const later = (min) => new Date(t0.getTime() + min * 60e3);
const mk = (short, day = '2026-12-01', extra = {}) => L.newHabit({ short, long: `${short} long`, description: '', day, now: t0, order: 0, ...extra });
const occ = (habit, day, extra = {}) => ({ id: `${habit}-${day}-${Math.random()}`, kind: 'habit', day, occurred_at: `${day}T18:00:00.000Z`,
  logged_at: `${day}T18:00:00.000Z`, updated_at: `${day}T18:00:00.000Z`, fields: { habit }, photos: [], ...extra });

test('a new habit is active from the day it was made, with a stable id', () => {
  const h = mk('Walk');
  assert.match(h.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(h.periods, [{ from: '2026-12-01', to: null }]);
  assert.ok(L.isActiveNow(h));
  assert.ok(L.isActiveOn(h, '2026-12-01'));
  assert.ok(L.isActiveOn(h, '2027-06-01'));
  assert.ok(!L.isActiveOn(h, '2026-11-30'));            // not before it existed
});

test('made a habit, logged nothing, retired it the same day: kept, inactive, its one day on record', () => {
  const h = L.retireHabit(mk('Walk'), '2026-12-01', later(1));
  assert.deepEqual(h.periods, [{ from: '2026-12-01', to: '2026-12-01' }]);
  assert.ok(!L.isActiveNow(h));
  assert.ok(L.isActiveOn(h, '2026-12-01'));
  assert.ok(!L.isActiveOn(h, '2026-12-02'));
  assert.deepEqual(L.activeHabits([h], '2026-12-01', '2026-12-01'), []);   // gone from today's home screen
  assert.deepEqual(L.habitCounts([], '2026-12-01'), new Map());
});

test('retire, reinstate, retire, reinstate on the same day leaves one unbroken period', () => {
  let h = mk('Walk');
  for (let i = 0; i < 2; i++) {
    h = L.retireHabit(h, '2026-12-05', later(10 * i + 1));
    assert.ok(!L.isActiveNow(h));
    h = L.reinstateHabit(h, '2026-12-05', later(10 * i + 2));
    assert.ok(L.isActiveNow(h));
  }
  assert.deepEqual(h.periods, [{ from: '2026-12-01', to: null }]);
});

test('retire and reinstate on different days records the gap; next-day reinstating has no gap', () => {
  let h = mk('Walk');
  h = L.retireHabit(h, '2026-12-07', later(1));          // Mon
  h = L.reinstateHabit(h, '2026-12-09', later(2));       // Wed
  h = L.retireHabit(h, '2026-12-11', later(3));          // Fri
  h = L.reinstateHabit(h, '2026-12-13', later(4));       // Sun
  assert.deepEqual(h.periods, [{ from: '2026-12-01', to: '2026-12-07' }, { from: '2026-12-09', to: '2026-12-11' }, { from: '2026-12-13', to: null }]);
  assert.ok(!L.isActiveOn(h, '2026-12-08'));
  assert.ok(L.isActiveOn(h, '2026-12-10'));
  assert.ok(!L.isActiveOn(h, '2026-12-12'));

  let g = L.retireHabit(mk('Read'), '2026-12-07', later(1));
  g = L.reinstateHabit(g, '2026-12-08', later(2));
  assert.deepEqual(g.periods, [{ from: '2026-12-01', to: null }]);
});

test('retiring a retired habit or reinstating an active one changes nothing', () => {
  const h = mk('Walk');
  assert.equal(L.reinstateHabit(h, '2026-12-03', later(1)), h);
  const r = L.retireHabit(h, '2026-12-03', later(1));
  assert.equal(L.retireHabit(r, '2026-12-04', later(2)), r);
});

test('a clock set backwards never makes a period end before it starts', () => {
  const h = L.retireHabit(mk('Walk', '2026-12-10'), '2026-12-08', later(1));
  assert.deepEqual(h.periods, [{ from: '2026-12-10', to: '2026-12-10' }]);
  const back = L.reinstateHabit(h, '2026-12-09', later(2));
  assert.deepEqual(back.periods, [{ from: '2026-12-10', to: null }]);
});

test('every change moves updated_at forward, even with a stuck clock', () => {
  let h = mk('Walk');
  const seen = [h.updated_at];
  for (const step of [(x) => L.editHabit(x, { short: 'Walks' }, t0), (x) => L.retireHabit(x, '2026-12-01', t0), (x) => L.reinstateHabit(x, '2026-12-01', t0)]) {
    h = step(h);
    assert.ok(h.updated_at > seen[seen.length - 1]);
    seen.push(h.updated_at);
  }
  assert.equal(h.created_at, t0.toISOString());
});

test('editing keeps the id and history; only the names change', () => {
  const h = L.retireHabit(mk('Walk'), '2026-12-03', later(1));
  const e = L.editHabit(h, { short: ' Stroll ', long: 'Evening stroll', description: 'after dinner' }, later(2));
  assert.equal(e.id, h.id);
  assert.deepEqual(e.periods, h.periods);
  assert.deepEqual([e.short, e.long, e.description], ['Stroll', 'Evening stroll', 'after dinner']);
});

test('activeHabits: today shows what is active now; a past day shows what was active then; in order', () => {
  const walk = mk('Walk', '2026-12-01', { order: 1 });
  const read = L.retireHabit(mk('Read', '2026-12-01', { order: 0 }), '2026-12-10', later(1));   // retired today
  const late = mk('Late', '2026-12-10', { order: 2 });                                         // made today
  const all = [walk, read, late];
  assert.deepEqual(L.activeHabits(all, '2026-12-10', '2026-12-10').map((h) => h.short), ['Walk', 'Late']);
  assert.deepEqual(L.activeHabits(all, '2026-12-09', '2026-12-10').map((h) => h.short), ['Read', 'Walk']);
  assert.deepEqual(L.activeHabits(all, '2026-11-30', '2026-12-10'), []);
});

test('validateHabit: short name required, at most 12 characters, unique ignoring case, retired ones included', () => {
  const walk = L.retireHabit(mk('Walk'), '2026-12-02', later(1));
  const read = mk('Read');
  const v = (values, id = null) => L.validateHabit({ values, habits: [walk, read], id });
  assert.deepEqual(v({ short: 'Stretch', long: '', description: '' }), []);
  assert.match(v({ short: '   ' }).join(), /short name/i);
  assert.match(v({ short: 'x'.repeat(13) }).join(), /12 characters/);
  assert.deepEqual(v({ short: 'x'.repeat(12) }), []);
  assert.match(v({ short: 'READ' }).join(), /already a habit called Read/);
  assert.match(v({ short: 'walk' }).join(), /Walk.*retired.*reinstate/i);
  assert.deepEqual(v({ short: 'Read' }, read.id), []);          // keeping its own name is fine
  assert.deepEqual(v({ short: 'read' }, read.id), []);          // and so is changing its case
});

test(`at most ${L.MAX_ACTIVE_HABITS} active habits: adding or reinstating past that is refused; retired don't count`, () => {
  const six = Array.from({ length: 6 }, (_, i) => mk(`H${i}`));
  const retired = L.retireHabit(mk('Old'), '2026-12-02', later(1));
  assert.match(L.validateHabit({ values: { short: 'Seventh' }, habits: [...six, retired], id: null }).join(), /6 active habits/);
  assert.match(L.reinstateError(retired, [...six, retired]), /6 active habits/);
  const five = six.slice(1);
  assert.deepEqual(L.validateHabit({ values: { short: 'Sixth' }, habits: [...five, retired], id: null }), []);
  assert.equal(L.reinstateError(retired, [...five, retired]), null);
  assert.deepEqual(L.validateHabit({ values: { short: 'H0 renamed' }, habits: six, id: six[0].id }), []);   // editing isn't adding
});

test('habitCounts: occurrences per habit on one logical day only', () => {
  const es = [occ('a', '2026-12-01'), occ('a', '2026-12-01'), occ('b', '2026-12-01'), occ('a', '2026-12-02'),
    { ...occ('a', '2026-12-01'), kind: 'note', fields: { text: 'a' } }];
  assert.deepEqual(L.habitCounts(es, '2026-12-01'), new Map([['a', 2], ['b', 1]]));
});

test('a habit entry needs a habit; it summarises with the habit name, retired or unknown', () => {
  const h = L.retireHabit(mk('Walk'), '2026-12-02', later(1));
  const habits = new Map([[h.id, h]]);
  const now = new Date('2026-12-01T19:00:00Z');
  assert.match(L.validate({ kind: 'habit', vals: { text: 'hi' }, occurred: now, now }).errors.join(), /Pick a habit/);
  assert.deepEqual(L.validate({ kind: 'habit', vals: { habit: h.id }, occurred: now, now }).errors, []);
  assert.equal(L.summary({ kind: 'habit', fields: { habit: h.id }, photos: [] }, { habits }), 'Walk');
  assert.equal(L.summary({ kind: 'habit', fields: { habit: h.id, text: 'with Sam' }, photos: [] }, { habits }), 'Walk — “with Sam”');
  assert.equal(L.summary({ kind: 'habit', fields: { habit: 'gone' }, photos: [] }, { habits }), 'habit');
  assert.equal(L.summary({ kind: 'habit', fields: { habit: h.id }, photos: [] }), 'habit');
});

test('every export carries every habit; import accepts old backups without them and rejects malformed ones', () => {
  const h = L.retireHabit(mk('Walk'), '2026-12-03', later(1));
  const files = L.buildExportFiles({ entries: [occ(h.id, '2026-12-01')], photos: [], habits: [h], now: t0, timezone: 'UTC' });
  const back = L.parseExportFiles(files);
  assert.deepEqual(back.habits, [h]);
  assert.match(L.exportReadme(), /habits/);
  const enc = new TextEncoder();
  const json = (o) => [{ name: 'entries.json', data: enc.encode(JSON.stringify({ app: 'sys-health', schema: 1, entries: [], ...o })) }];
  assert.deepEqual(L.parseExportFiles(json({})).habits, []);
  assert.throws(() => L.parseExportFiles(json({ habits: 'x' })), /habits/);
  assert.throws(() => L.parseExportFiles(json({ habits: [{ id: 'x', short: 'A' }] })), /habit 1/i);
});

test('habit changes count as something to back up; once exported they do not', () => {
  const h = mk('Walk');
  assert.deepEqual(L.changedHabits({ habits: [h], exported: [] }).map((x) => x.id), [h.id]);
  const exported = [{ id: L.habitKey(h.id), updated_at: h.updated_at }];
  assert.deepEqual(L.changedHabits({ habits: [h], exported }), []);
  const renamed = L.editHabit(h, { short: 'Walks' }, later(5));
  assert.equal(L.changedHabits({ habits: [renamed], exported }).length, 1);
  assert.equal(L.pendingExportCount({ entries: [], exported, deleted: [], habits: [renamed] }), 1);
  assert.equal(L.pendingExportCount({ entries: [], exported, deleted: [], habits: [h] }), 0);
});

test('checking backups covers habit definitions too: latest copy must match', () => {
  const h = mk('Walk');
  const renamed = L.editHabit(h, { short: 'Walks' }, later(5));
  const b = (exported_at, habits) => ({ exported_at, entries: [], deleted: [], habits, photoHashes: new Map() });
  const ok = L.backupCoverage({ entries: [], habits: [renamed], photoHashes: new Map(), backups: [b('2026-12-01', [h]), b('2026-12-02', [renamed])] });
  assert.deepEqual(ok.habits.covered, [{ id: L.habitKey(h.id), updated_at: renamed.updated_at }]);
  const stale = L.backupCoverage({ entries: [], habits: [renamed], photoHashes: new Map(), backups: [b('2026-12-01', [h])] });
  assert.deepEqual(stale.habits.differ.map((x) => x.id), [h.id]);
  const none = L.backupCoverage({ entries: [], habits: [h], photoHashes: new Map(), backups: [{ exported_at: '2026-12-01', entries: [], deleted: [], photoHashes: new Map() }] });
  assert.deepEqual(none.habits.missing.map((x) => x.id), [h.id]);
  assert.deepEqual(L.uncheckedHabits({ habits: [renamed], checked: ok.habits.covered }), []);
  assert.deepEqual(L.uncheckedHabits({ habits: [renamed], checked: [] }).map((x) => x.id), [h.id]);
});

test('the export self-check notices a habit that did not make it into the zip', async () => {
  const h = mk('Walk');
  const parse = async (files) => L.parseExportFiles(readZip(await makeZip(files).arrayBuffer()));
  const good = await parse(L.buildExportFiles({ entries: [], photos: [], habits: [h], now: t0, timezone: 'UTC' }));
  assert.deepEqual(L.compareExport({ entries: [], photos: [], habits: [h] }, good), []);
  const bad = await parse(L.buildExportFiles({ entries: [], photos: [], habits: [], now: t0, timezone: 'UTC' }));
  assert.match(L.compareExport({ entries: [], photos: [], habits: [h] }, bad).join(), /1 habit/);
});
