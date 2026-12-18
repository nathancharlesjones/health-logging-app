// v2: camera only on request, camera photos also saved to Downloads, no day
// counter, and backups that by default hold only what hasn't been exported yet.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, open, dump, field, pill, dialogOk, seedStudy, FIXTURES, MON_9AM } from './helpers.mjs';
import { readZip } from '../../app/zip.js';

const fileBytes = async (download) => Buffer.concat(await (await download.createReadStream()).toArray());
const zipMeta = async (download) => {
  const files = readZip(new Uint8Array(await fileBytes(download)).buffer);
  return { files, meta: JSON.parse(Buffer.from(files.find((f) => f.name === 'entries.json').data).toString()) };
};

async function addNote(page, text) {
  await page.getByTestId('quick-note').click();
  await field(page, 'text').locator('textarea').fill(text);
  await page.getByTestId('save').click();
  await expect(page.locator('.view-home')).toBeVisible();
}

// Clicks Export in Settings; returns the download, or null if none started.
async function exportNow(page) {
  const download = page.waitForEvent('download', { timeout: 1500 }).catch(() => null);
  await page.getByTestId('export').click();
  return download;
}

test.describe('camera', () => {
  test('opening a meal does not open the camera; the Camera button still does', async ({ page }) => {
    await open(page);
    let choosers = 0;
    page.on('filechooser', () => { choosers++; });
    await page.getByTestId('quick-meal').click();
    await expect(page.locator('.view-form')).toBeVisible();
    await page.waitForTimeout(500);
    expect(choosers).toBe(0);
    await page.getByText('📷 Camera').click();
    await expect.poll(() => choosers).toBe(1);                      // proves the check above can see a chooser
  });

  test('a photo taken with the camera is also saved, full size, to Downloads', async ({ page }) => {
    await open(page);
    await page.getByTestId('quick-meal').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('camera-input').setInputFiles(join(FIXTURES, 'big-landscape.jpg')),
    ]);
    expect(download.suggestedFilename()).toBe('sys-health-photo-20261116-090000.jpg');
    expect((await fileBytes(download)).equals(readFileSync(join(FIXTURES, 'big-landscape.jpg')))).toBe(true);
    await expect(page.locator('.thumb img')).toHaveCount(1);       // and it's attached to the entry as before
  });

  test('a photo picked from the gallery is not saved again', async ({ page }) => {
    await open(page);
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await page.getByTestId('quick-meal').click();
    await page.getByTestId('gallery-input').setInputFiles(join(FIXTURES, 'big-landscape.jpg'));
    await expect(page.locator('.thumb img')).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(downloads).toBe(0);
  });
});

test('the header shows the date with no day counter', async ({ page }) => {
  await open(page);
  await expect(page.locator('.dayhead .sub')).toHaveText('Mon, Nov 16');
  await page.getByTestId('prev-day').click();
  await expect(page.locator('.dayhead .sub')).toHaveText('tap for today');
  await page.getByTestId('settings').click();
  await expect(page.locator('.view-settings')).not.toContainText(/start day|study/i);
});

test.describe('incremental backups', () => {
  test('Export saves only what is new since the last export', async ({ page }) => {
    await open(page);
    await addNote(page, 'first');
    await addNote(page, 'second');
    await page.getByTestId('settings').click();
    await expect(page.getByTestId('export-scope-new')).toHaveAttribute('aria-pressed', 'true');   // the default
    await expect(page.getByTestId('pending')).toContainText('2 entries not exported yet');

    const first = await exportNow(page);
    expect(first.suggestedFilename()).toBe('sys-health-2026-11-16-0900-new.zip');
    expect((await zipMeta(first)).meta.entries.map((e) => e.fields.text).sort()).toEqual(['first', 'second']);
    await expect(page.getByTestId('pending')).toContainText('Everything is exported');

    expect(await exportNow(page)).toBeNull();                       // nothing new: no duplicate file
    await expect(page.locator('.toast')).toContainText('Nothing new to export');

    await page.getByTestId('back').click();
    await page.getByTestId('entry-note').first().click();           // edit one, add one
    await field(page, 'text').locator('textarea').fill('first, edited');
    await page.getByTestId('save').click();
    await addNote(page, 'third');
    await page.getByTestId('settings').click();
    const second = await exportNow(page);
    expect((await zipMeta(second)).meta.entries.map((e) => e.fields.text).sort()).toEqual(['first, edited', 'third']);
  });

  test('an incremental export carries the photos of the entries it includes, and only those', async ({ page }) => {
    await open(page);
    await page.getByTestId('quick-meal').click();
    await page.getByTestId('gallery-input').setInputFiles(join(FIXTURES, 'big-landscape.jpg'));
    await pill(page, 'meal', 'lunch').click();
    await page.getByTestId('save').click();
    await page.getByTestId('settings').click();
    await exportNow(page);
    await page.getByTestId('back').click();
    await addNote(page, 'no photo');
    await page.getByTestId('settings').click();
    const { files, meta } = await zipMeta(await exportNow(page));
    expect(meta.entries).toHaveLength(1);
    expect(files.filter((f) => f.name.startsWith('photos/'))).toHaveLength(0);
  });

  test('a date range exports those days whether or not they were exported before', async ({ page }) => {
    await open(page, { time: new Date('2026-11-21T20:00:00-06:00') });
    const study = await seedStudy(page, { seed: 2, days: 6 });     // Nov 16–21, already in a backup
    await page.getByTestId('settings').click();
    await expect(page.getByTestId('pending')).toContainText('Everything is exported');
    await page.getByTestId('export-scope-range').click();
    await page.getByTestId('export-from').fill('2026-11-17');
    await page.getByTestId('export-to').fill('2026-11-18');
    const download = await exportNow(page);
    expect(download.suggestedFilename()).toBe('sys-health-2026-11-17-to-2026-11-18.zip');
    const { files, meta } = await zipMeta(download);
    const want = study.entries.filter((e) => e.day >= '2026-11-17' && e.day <= '2026-11-18');
    expect(meta.entries.map((e) => e.id).sort()).toEqual(want.map((e) => e.id).sort());
    expect(files.filter((f) => f.name.startsWith('photos/'))).toHaveLength(want.flatMap((e) => e.photos).length);
  });

  test('a backwards date range is refused', async ({ page }) => {
    await open(page);
    await addNote(page, 'x');
    await page.getByTestId('settings').click();
    await page.getByTestId('export-scope-range').click();
    await page.getByTestId('export-from').fill('2026-11-16');
    await page.getByTestId('export-to').fill('2026-11-10');
    expect(await exportNow(page)).toBeNull();
    await expect(page.getByTestId('dialog')).toContainText('start date is after the end date');
  });

  test('Everything exports all data', async ({ page }) => {
    await open(page, { time: new Date('2026-11-18T20:00:00-06:00') });
    const study = await seedStudy(page, { seed: 3, days: 3 });
    await page.getByTestId('settings').click();
    await page.getByTestId('export-scope-all').click();
    const download = await exportNow(page);
    expect(download.suggestedFilename()).toBe('sys-health-2026-11-18-2000-all.zip');
    expect((await zipMeta(download)).meta.entries).toHaveLength(study.entries.length);
  });

  test('importing a series of incremental backups, in order, rebuilds the data, deletions included', async ({ page }) => {
    await open(page);
    await seedStudy(page, { seed: 5, days: 3 });
    const zips = await page.evaluate(async () => {
      const { exportBackup } = await import('/backup.js');
      const db = await import('/db.js');
      const b64 = async (blob) => btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      const out = [];
      out.push(await b64((await exportBackup({ scope: { type: 'all' } })).blob));
      const all = await db.allEntries();
      const note = { id: 'n1', kind: 'note', day: '2026-11-19', occurred_at: '2026-11-19T18:00:00.000Z', logged_at: '2026-11-19T18:00:00.000Z',
        updated_at: '2026-11-19T18:00:00.000Z', fields: { text: 'new' }, photos: [] };
      await db.saveEntry(note);
      const edited = { ...all[0], fields: { ...all[0].fields, text: 'edited later' }, updated_at: '2026-11-19T19:00:00.000Z' };
      await db.saveEntry(edited);
      await db.deleteEntry(all.find((e) => e.photos.length));      // deleted after it was backed up
      const r = await exportBackup({ scope: { type: 'new' } });
      out.push(await b64(r.blob));
      return { zips: out, second: { entries: r.entries, deleted: r.deleted } };
    });
    expect(zips.second).toEqual({ entries: 2, deleted: 1 });
    const final = await dump(page);

    await page.evaluate(async (list) => {
      const { importBackup } = await import('/backup.js');
      const db = await import('/db.js');
      await db.clearAll();
      for (const b64 of list) await importBackup(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    }, zips.zips);
    expect(await dump(page)).toEqual(final);
  });

  test('deleting an entry that was never exported leaves nothing to export', async ({ page }) => {
    await open(page);
    await addNote(page, 'oops');
    await page.getByTestId('entry-note').click();
    await page.getByTestId('delete').click();
    await dialogOk(page);
    await page.getByTestId('settings').click();
    await expect(page.getByTestId('pending')).toContainText('Everything is exported');
  });

  test('imported entries count as backed up; Delete all data forgets export history too', async ({ page }) => {
    await open(page);
    await seedStudy(page, { seed: 1, days: 2 });
    await page.getByTestId('settings').click();
    await expect(page.getByTestId('pending')).toContainText('Everything is exported');
    await page.getByTestId('delete-all').click();
    await dialogOk(page);
    await page.getByTestId('dialog-input').fill('DELETE');
    await dialogOk(page);
    await expect(page.getByTestId('counts')).toContainText('0 entries, 0 photos');
    const left = await page.evaluate(async () => {
      const db = await import('/db.js');
      return { exported: (await db.allExported()).length, deleted: (await db.allDeleted()).length };
    });
    expect(left).toEqual({ exported: 0, deleted: 0 });
  });

  test('the home-screen reminder counts what is not backed up, and goes away after exporting', async ({ page }) => {
    await open(page, { time: MON_9AM });
    await expect(page.getByTestId('backup-banner')).toHaveCount(0);   // nothing logged yet
    await addNote(page, 'a');
    await addNote(page, 'b');
    await expect(page.getByTestId('backup-banner')).toContainText('2 entries not backed up');
    const [download] = await Promise.all([page.waitForEvent('download'),
      page.getByTestId('backup-banner').getByRole('button', { name: 'Export now' }).click()]);
    expect(download.suggestedFilename()).toMatch(/-new\.zip$/);
    await expect(page.getByTestId('backup-banner')).toHaveCount(0);
  });
});
