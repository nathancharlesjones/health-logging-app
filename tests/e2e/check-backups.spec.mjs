// "Check backups": the user picks their saved zips, the app confirms everything
// on the phone is in them, and Delete all data warns about anything that isn't.
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test, expect, open, relaunch, dump, field, dialogOk, dialogCancel, MON_9AM, TUE_9AM, FIXTURES } from './helpers.mjs';
import { makeZip, readZip } from '../../app/zip.js';

async function addNote(page, text) {
  await page.getByTestId('quick-note').click();
  await field(page, 'text').locator('textarea').fill(text);
  await page.getByTestId('save').click();
  await expect(page.locator('.view-home')).toBeVisible();
}

async function addMeal(page) {
  await page.getByTestId('quick-meal').click();
  await page.getByTestId('gallery-input').setInputFiles(join(FIXTURES, 'big-landscape.jpg'));
  await expect(page.locator('.thumb img')).toHaveCount(1);
  await field(page, 'text').locator('textarea').fill('lunch');
  await page.getByTestId('save').click();
  await expect(page.locator('.view-home')).toBeVisible();
}

// From Settings: export with the current choice; returns the saved file's path.
async function exportToFile(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  const path = join(mkdtempSync(join(tmpdir(), 'sh-')), download.suggestedFilename());
  await download.saveAs(path);
  return path;
}

async function checkBackups(page, paths) {
  await page.getByTestId('check-input').setInputFiles(paths);
  await expect(page.getByTestId('dialog')).toBeVisible();
  const text = await page.getByTestId('dialog').innerText();
  await dialogOk(page);
  return text;
}

test('checking the zip just exported confirms everything, and the app remembers it', async ({ page }) => {
  await open(page);
  await addNote(page, 'one');
  await addMeal(page);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('checked')).toContainText('2 entries are not in a checked backup');
  const zip = await exportToFile(page);
  expect(await checkBackups(page, [zip])).toContain('All 2 entries and 1 photo are in these backups');
  await expect(page.getByTestId('checked')).toContainText('Every entry is in a checked backup');
  await page.reload();
  await expect(page.getByTestId('checked')).toContainText('Every entry is in a checked backup');
});

test('entries missing from the chosen zips are reported by day', async ({ page }) => {
  await open(page);
  await addNote(page, 'monday');
  await page.getByTestId('settings').click();
  const first = await exportToFile(page);
  await page.clock.setFixedTime(TUE_9AM);
  await relaunch(page);                                           // next morning
  await addNote(page, 'tuesday');
  await page.getByTestId('settings').click();
  const text = await checkBackups(page, [first]);
  expect(text).toContain('1 entry is not in these backups');
  expect(text).toContain('(Nov 17)');
  await expect(page.getByTestId('checked')).toContainText('1 entry is not in a checked backup');

  const second = await exportToFile(page);                        // the "new" export holds just Tuesday
  expect(await checkBackups(page, [second, first])).toContain('All 2 entries');   // any order
});

test('an entry edited after its backup no longer counts as checked', async ({ page }) => {
  await open(page);
  await addNote(page, 'original');
  await page.getByTestId('settings').click();
  const zip = await exportToFile(page);
  await checkBackups(page, [zip]);
  await page.getByTestId('back').click();
  await page.getByTestId('entry-note').click();
  await field(page, 'text').locator('textarea').fill('edited');
  await page.getByTestId('save').click();
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('checked')).toContainText('1 entry is not in a checked backup');
  expect(await checkBackups(page, [zip])).toContain('1 entry differs from the backup copy');
});

test('a zip with a damaged photo does not count as a backup of that entry', async ({ page }) => {
  await open(page);
  await addMeal(page);
  await page.getByTestId('settings').click();
  const zip = await exportToFile(page);
  const files = readZip(new Uint8Array(readFileSync(zip)).buffer).map((f) =>
    (f.name.startsWith('photos/') ? { ...f, data: f.data.slice(0, f.data.length - 100) } : f));
  const damaged = join(mkdtempSync(join(tmpdir(), 'sh-')), 'damaged.zip');
  writeFileSync(damaged, Buffer.from(await makeZip(files).arrayBuffer()));
  expect(await checkBackups(page, [damaged])).toContain('1 entry differs from the backup copy');
  await expect(page.getByTestId('checked')).toContainText('1 entry is not in a checked backup');
});

test('a file that is not a backup is reported and nothing is recorded', async ({ page }) => {
  await open(page);
  await addNote(page, 'x');
  await page.getByTestId('settings').click();
  const junk = join(mkdtempSync(join(tmpdir(), 'sh-')), 'photos.zip');
  writeFileSync(junk, Buffer.from(await makeZip([{ name: 'a.jpg', data: new Uint8Array([1]) }]).arrayBuffer()));
  expect(await checkBackups(page, [junk])).toMatch(/photos\.zip.*entries\.json/s);
  await expect(page.getByTestId('checked')).toContainText('1 entry is not in a checked backup');
});

test('Delete all data warns about entries not in a checked backup, and can still go ahead', async ({ page }) => {
  await open(page);
  await addNote(page, 'unprotected');
  await page.getByTestId('settings').click();
  await page.getByTestId('delete-all').click();
  await expect(page.getByTestId('dialog')).toContainText("1 entry (Nov 16) isn't in a checked backup");
  await expect(page.getByTestId('dialog-ok')).toHaveText('Delete anyway');
  await dialogCancel(page);
  expect((await dump(page)).entries).toHaveLength(1);

  await page.getByTestId('delete-all').click();                    // deliberate override
  await dialogOk(page);
  await page.getByTestId('dialog-input').fill('DELETE');
  await dialogOk(page);
  await expect(page.getByTestId('counts')).toContainText('0 entries');
});

test('Delete all data says so when everything is in a checked backup', async ({ page }) => {
  await open(page);
  await addNote(page, 'protected');
  await page.getByTestId('settings').click();
  await checkBackups(page, [await exportToFile(page)]);
  await page.getByTestId('delete-all').click();
  await expect(page.getByTestId('dialog')).toContainText('Every entry is in a checked backup');
  await expect(page.getByTestId('dialog-ok')).toHaveText('Continue');
});

test('an imported backup counts as checked', async ({ page }) => {
  await open(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('import-input').setInputFiles(join(FIXTURES, 'backup-v2-2026-12.zip'));
  await dialogOk(page);
  await expect(page.getByTestId('checked')).toContainText('Every entry is in a checked backup');
});

test('the home-screen backup reminder is a quiet line, not a banner', async ({ page }) => {
  await open(page, { time: MON_9AM });
  await expect(page.getByTestId('backup-reminder')).toHaveCount(0);
  await addNote(page, 'a');
  await expect(page.getByTestId('backup-reminder')).toHaveText('1 entry not backed up');
  await expect(page.locator('.banner')).toHaveCount(0);
  await addNote(page, 'b');
  await expect(page.getByTestId('backup-reminder')).toHaveText('2 entries not backed up');
  await page.getByTestId('backup-reminder').click();               // takes you to Settings to export
  await expect(page.locator('.view-settings')).toBeVisible();
  await exportToFile(page);
  await page.getByTestId('back').click();
  await expect(page.getByTestId('backup-reminder')).toHaveCount(0);
});

test('an export whose zip reads back wrong is reported, saved nowhere, and not counted as backed up', async ({ page }) => {
  await open(page);
  await addMeal(page);
  // Simulate a zip that comes out damaged: flip bytes near the end of the photo data when it's read back.
  await page.evaluate(() => {
    const real = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      const buf = await real.call(this);
      if (this.type === 'application/zip') { const b = new Uint8Array(buf); b[Math.floor(b.length / 2)] ^= 0xff; }
      return buf;
    };
  });
  await page.getByTestId('settings').click();
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await page.getByTestId('export').click();
  await expect(page.getByTestId('dialog')).toContainText('Export failed');
  await expect(page.getByTestId('dialog')).toContainText('nothing was marked as backed up');
  await dialogOk(page);
  expect(downloads).toBe(0);
  await expect(page.getByTestId('pending')).toContainText('1 entry not exported yet');
});
