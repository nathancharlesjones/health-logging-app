// Integration: the real storage + backup modules running in real Chrome/IndexedDB.
import { join } from 'node:path';
import { test, expect, open, dump, seedStudy, field, dialogOk, FIXTURES } from './helpers.mjs';

const entry = (id, photos = [], day = '2026-11-16') => ({ id, kind: 'meal', day, occurred_at: '2026-11-16T18:00:00Z',
  logged_at: '2026-11-16T18:00:00Z', updated_at: '2026-11-16T18:00:00Z', fields: { meal: 'lunch' }, photos });

test('saveEntry stores entry + photos together; deleteEntry removes both', async ({ page }) => {
  await open(page);
  const after = await page.evaluate(async (e) => {
    const db = await import('/db.js');
    const blob = new Blob(['x'], { type: 'image/jpeg' });
    await db.saveEntry(e, { newPhotos: [{ id: 'p1', blob, type: 'image/jpeg' }, { id: 'p2', blob, type: 'image/jpeg' }] });
    const saved = { day: (await db.entriesForDay('2026-11-16')).length, photos: (await db.allPhotos()).length };
    await db.deleteEntry(e);
    return { saved, deleted: await db.counts() };
  }, entry('e1', ['p1', 'p2']));
  expect(after.saved).toEqual({ day: 1, photos: 2 });
  expect(after.deleted).toEqual({ entries: 0, photos: 0 });
});

test('removing a photo while editing leaves no orphaned photos', async ({ page }) => {
  await open(page);
  await page.getByTestId('quick-meal').click();
  await page.getByTestId('gallery-input').setInputFiles([join(FIXTURES, 'big-landscape.jpg'), join(FIXTURES, 'exif-rotated.jpg')]);
  await expect(page.locator('.thumb')).toHaveCount(2);
  await page.getByTestId('save').click();
  await page.getByTestId('entry-meal').click();
  await page.getByTestId('remove-photo').first().click();
  await dialogOk(page);
  await expect(page.locator('.thumb')).toHaveCount(1);
  await page.getByTestId('save').click();
  await expect(page.locator('.view-home')).toBeVisible();
  const { entries, photos } = await dump(page);
  expect(entries[0].photos).toHaveLength(1);
  expect(photos.map((p) => p.id)).toEqual(entries[0].photos);
});

test('export -> wipe -> import restores identical data, byte for byte', async ({ page }) => {
  await open(page);
  await seedStudy(page, { seed: 2 });
  const before = await dump(page);
  expect(before.entries.length).toBeGreaterThan(80);
  await page.evaluate(async () => {
    const { exportBackup, importBackup } = await import('/backup.js');
    const db = await import('/db.js');
    const { blob } = await exportBackup({ scope: { type: 'all' } });
    await db.clearAll();
    if ((await db.counts()).entries !== 0) throw new Error('wipe failed');
    await importBackup(await blob.arrayBuffer());
  });
  expect(await dump(page)).toEqual(before);
});

test('importing the same backup twice creates no duplicates', async ({ page }) => {
  await open(page);
  await seedStudy(page, { seed: 3, days: 3 });
  const once = await dump(page);
  await page.evaluate(async () => {
    const { exportBackup, importBackup } = await import('/backup.js');
    const { blob } = await exportBackup({ scope: { type: 'all' } });
    await importBackup(await blob.arrayBuffer());
    await importBackup(await blob.arrayBuffer());
  });
  expect(await dump(page)).toEqual(once);
});

test('a bad backup is rejected and changes nothing', async ({ page }) => {
  await open(page);
  await seedStudy(page, { seed: 5, days: 2 });
  const before = await dump(page);
  const err = await page.evaluate(async () => {
    const { makeZip } = await import('/zip.js');
    const { importBackup } = await import('/backup.js');
    const enc = new TextEncoder();
    const meta = { app: 'sys-health', schema: 1, entries: [{ id: 'new', kind: 'meal', day: '2026-11-20', occurred_at: '2026-11-20T18:00:00Z',
      logged_at: '2026-11-20T18:00:00Z', updated_at: '2026-11-20T18:00:00Z', fields: {}, photos: ['missing-photo'] }] };
    const zip = makeZip([{ name: 'entries.json', data: enc.encode(JSON.stringify(meta)) }]);
    try { await importBackup(await zip.arrayBuffer()); return null; } catch (e) { return e.message; }
  });
  expect(err).toMatch(/missing/);
  expect(await dump(page)).toEqual(before);
});

test('a backup from v2 (Dec 2026) imports through the UI and applies its deletions', async ({ page }) => {
  await open(page, { time: new Date('2026-12-16T21:00:00-06:00') });
  await page.evaluate(async () => {   // an entry the old backup says was deleted
    const db = await import('/db.js');
    await db.saveEntry({ id: 'sim-9-gone', kind: 'note', day: '2026-12-14', occurred_at: '2026-12-14T18:00:00.000Z',
      logged_at: '2026-12-14T18:00:00.000Z', updated_at: '2026-12-14T18:00:00.000Z', fields: { text: 'deleted later' }, photos: [] });
  });
  await page.getByTestId('settings').click();
  await page.getByTestId('import-input').setInputFiles(join(FIXTURES, 'backup-v2-2026-12.zip'));
  await dialogOk(page);
  await expect(page.getByTestId('counts')).toContainText('16 entries, 13 photos');
  const { entries } = await dump(page);
  expect(entries.find((e) => e.id === 'sim-9-gone')).toBeUndefined();
});

test('upgrading from the v2.0 database (Dec 2026) keeps entries, photos, drafts and backup history', async ({ page }) => {
  // Build the database exactly as v2.0 shipped it, before the app ever loads.
  await page.clock.setFixedTime(new Date('2026-11-16T09:00:00-06:00'));
  await page.route('**/favicon.ico', (r) => r.fulfill({ status: 204 }));   // plain-text page has no icon link
  await page.goto('/fonts/OFL-LICENSE.txt');
  await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('sys-health', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('entries', { keyPath: 'id' }).createIndex('day', 'day');
      db.createObjectStore('photos', { keyPath: 'id' });
      db.createObjectStore('drafts', { keyPath: 'key' });
      db.createObjectStore('exported', { keyPath: 'id' });
      db.createObjectStore('deleted', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const tx = req.result.transaction(['entries', 'photos', 'drafts', 'exported'], 'readwrite');
      const at = '2026-11-16T14:00:00.000Z';
      tx.objectStore('entries').put({ id: 'old', kind: 'note', day: '2026-11-16', occurred_at: at, logged_at: at, updated_at: at,
        fields: { text: 'from v2.0' }, photos: ['p1'] });
      tx.objectStore('photos').put({ id: 'p1', blob: new Blob(['x'], { type: 'image/jpeg' }), type: 'image/jpeg', created_at: at });
      tx.objectStore('exported').put({ id: 'old', updated_at: at });
      tx.objectStore('drafts').put({ key: 'new:note', kind: 'note', id: null, day: '2026-11-16', vals: { text: 'half-written' },
        when: '2026-11-16T09:00', photoIds: [], pending: [], removed: [], saved_at: at });
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.goto('/');
  await expect(page.getByTestId('entry-note')).toContainText('from v2.0');
  await expect(page.getByTestId('draft-new:note')).toBeVisible();
  await expect(page.getByTestId('backup-reminder')).toHaveCount(0);       // still known to be exported
  const { photos } = await dump(page);
  expect(photos.map((p) => p.id)).toEqual(['p1']);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('checked')).toContainText('1 entry is not in a checked backup');   // new store works
});

test('upgrading from the v2.1 database (Dec 2026) keeps everything and adds habits', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-16T09:00:00-06:00'));
  await page.route('**/favicon.ico', (r) => r.fulfill({ status: 204 }));
  await page.goto('/fonts/OFL-LICENSE.txt');
  await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('sys-health', 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('entries', { keyPath: 'id' }).createIndex('day', 'day');
      for (const s of ['photos', 'exported', 'deleted', 'checked']) db.createObjectStore(s, { keyPath: 'id' });
      db.createObjectStore('drafts', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const tx = req.result.transaction(['entries', 'exported', 'checked'], 'readwrite');
      const at = '2026-11-16T14:00:00.000Z';
      tx.objectStore('entries').put({ id: 'old', kind: 'note', day: '2026-11-16', occurred_at: at, logged_at: at, updated_at: at,
        fields: { text: 'from v2.1' }, photos: [] });
      tx.objectStore('exported').put({ id: 'old', updated_at: at });
      tx.objectStore('checked').put({ id: 'old', updated_at: at });
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.goto('/');
  await expect(page.getByTestId('entry-note')).toContainText('from v2.1');
  await expect(page.getByTestId('backup-reminder')).toHaveCount(0);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('checked')).toContainText('Everything is in a checked backup');
  await page.getByTestId('add-habit').click();
  await page.getByTestId('habit-short').fill('Walk');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('habit-row')).toContainText('Walk');
});
