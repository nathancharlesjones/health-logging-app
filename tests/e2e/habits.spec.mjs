// Habits: set up in Settings, one tap on the home screen logs an occurrence,
// the evening check-in shows the day's counts to catch forgotten ones, and
// retiring keeps the history.
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test, expect, open, relaunch, dump, field, pill, dialogOk, dialogCancel, MON_9AM, TUE_9AM } from './helpers.mjs';
import { readZip } from '../../app/zip.js';

async function addHabit(page, short, long = '', desc = '') {
  await page.getByTestId('add-habit').click();
  await page.getByTestId('habit-short').fill(short);
  if (long) await page.getByTestId('habit-long').fill(long);
  if (desc) await page.getByTestId('habit-desc').fill(desc);
  await page.getByTestId('save').click();
  await expect(page.locator('.view-settings')).toBeVisible();
}

async function setUp(page, ...shorts) {
  await page.getByTestId('settings').click();
  for (const s of shorts) await addHabit(page, s);
  await page.getByTestId('back').click();
  await expect(page.locator('.view-home')).toBeVisible();
}

const habitBtn = (page, short) => page.getByTestId('habit-btn').filter({ has: page.locator('.hname', { hasText: new RegExp(`^${short}$`) }) });
const activeRow = (page, short) => page.getByTestId('habit-row').filter({ hasText: short });
const retiredRow = (page, short) => page.getByTestId('retired-row').filter({ hasText: short });
const habitsInDb = async (page) => (await dump(page)).habits;

async function exportAll(page) {
  await page.getByTestId('export-scope-all').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  const path = join(mkdtempSync(join(tmpdir(), 'sh-')), download.suggestedFilename());
  await download.saveAs(path);
  return path;
}
const metaOf = (bytes) => JSON.parse(Buffer.from(readZip(new Uint8Array(bytes).buffer).find((f) => f.name === 'entries.json').data).toString());

test('a habit set up in Settings appears on the home screen; each tap logs one more, and it never greys out', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('habit-btn')).toHaveCount(0);       // none yet: no empty row either
  await setUp(page, 'Walk');
  await expect(habitBtn(page, 'Walk')).toContainText('0');
  for (const n of [1, 2, 3]) {
    await habitBtn(page, 'Walk').click();
    await expect(habitBtn(page, 'Walk')).toContainText(String(n));
    await expect(habitBtn(page, 'Walk')).toBeEnabled();
  }
  await expect(page.locator('.toast')).toContainText('Logged Walk');
  await expect(page.getByTestId('entry-habit')).toHaveCount(3);
  await expect(page.getByTestId('entry-habit').first()).toContainText('Walk');
  const { entries, habits } = await dump(page);
  expect(entries.every((e) => e.kind === 'habit' && e.fields.habit === habits[0].id && e.day === '2026-11-16')).toBe(true);
});

test('a logged habit opens like any entry: add a note, fix the time, or delete it', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await habitBtn(page, 'Walk').click();
  await page.getByTestId('entry-habit').click();
  await expect(pill(page, 'habit', 'Walk')).toHaveClass(/on/);
  await field(page, 'text').locator('textarea').fill('with Sam');
  await page.getByTestId('when').fill('2026-11-16T08:00');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('entry-habit')).toContainText('Walk — “with Sam”');
  await expect(page.getByTestId('entry-habit')).toContainText('8:00 AM');
  await page.getByTestId('entry-habit').click();
  await page.getByTestId('delete').click();
  await dialogOk(page);
  await expect(page.getByTestId('entry-habit')).toHaveCount(0);
  await expect(habitBtn(page, 'Walk')).toContainText('0');
});

test('tapping a habit while viewing a past day logs it on that day', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.clock.setFixedTime(TUE_9AM);
  await relaunch(page);
  await page.getByTestId('prev-day').click();                       // Monday, when Walk existed
  await habitBtn(page, 'Walk').click();
  await expect(page.locator('h1')).toHaveText('Mon, Nov 16');
  await expect(habitBtn(page, 'Walk')).toContainText('1');
  expect((await dump(page)).entries[0].day).toBe('2026-11-16');
});

test('a habit made today is not shown on earlier days', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.getByTestId('prev-day').click();
  await expect(page.getByTestId('habit-btn')).toHaveCount(0);
});

test('retiring takes a habit off the home screen but keeps it and its history; reinstating brings it back', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk', 'Read');
  await habitBtn(page, 'Walk').click();
  await page.getByTestId('settings').click();
  await activeRow(page, 'Walk').getByTestId('habit-retire').click();
  await expect(page.getByTestId('dialog')).toContainText('history is kept');
  await dialogOk(page);
  await expect(retiredRow(page, 'Walk')).toBeVisible();
  await expect(activeRow(page, 'Walk')).toHaveCount(0);
  await page.getByTestId('back').click();
  await expect(habitBtn(page, 'Walk')).toHaveCount(0);
  await expect(habitBtn(page, 'Read')).toBeVisible();
  await expect(page.getByTestId('entry-habit')).toContainText('Walk');   // the old log still names it

  const id = (await habitsInDb(page)).find((h) => h.short === 'Walk').id;
  await page.getByTestId('settings').click();
  await retiredRow(page, 'Walk').getByTestId('habit-reinstate').click();
  await page.getByTestId('back').click();
  await expect(habitBtn(page, 'Walk')).toContainText('1');          // same habit: today's log still counts
  expect((await habitsInDb(page)).filter((h) => h.short === 'Walk').map((h) => h.id)).toEqual([id]);
});

test('retiring asks first; Cancel keeps it active', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.getByTestId('settings').click();
  await activeRow(page, 'Walk').getByTestId('habit-retire').click();
  await dialogCancel(page);
  await expect(activeRow(page, 'Walk')).toBeVisible();
});

test('made a habit, logged nothing, retired it: no home button, still listed, still backed up', async ({ page }) => {
  await open(page);
  await setUp(page, 'Typo habit');
  await page.getByTestId('settings').click();
  await activeRow(page, 'Typo habit').getByTestId('habit-retire').click();
  await dialogOk(page);
  await expect(retiredRow(page, 'Typo habit')).toBeVisible();
  await expect(page.getByTestId('pending')).toContainText('1 habit');                 // never exported yet
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);   // "new" export
  const meta = metaOf(Buffer.concat(await (await download.createReadStream()).toArray()));
  expect(meta.entries).toEqual([]);
  expect(meta.habits.map((h) => [h.short, h.periods])).toEqual([['Typo habit', [{ from: '2026-11-16', to: '2026-11-16' }]]]);
  await page.getByTestId('back').click();
  await expect(page.getByTestId('habit-btn')).toHaveCount(0);
  await expect(page.getByTestId('backup-reminder')).toHaveCount(0);
});

test('retire, reinstate, retire, reinstate in one day: one habit, one unbroken period, on the home screen', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.getByTestId('settings').click();
  for (let i = 0; i < 2; i++) {
    await activeRow(page, 'Walk').getByTestId('habit-retire').click();
    await dialogOk(page);
    await retiredRow(page, 'Walk').getByTestId('habit-reinstate').click();
    await expect(activeRow(page, 'Walk')).toBeVisible();
  }
  const habits = await habitsInDb(page);
  expect(habits).toHaveLength(1);
  expect(habits[0].periods).toEqual([{ from: '2026-11-16', to: null }]);
  await page.getByTestId('back').click();
  await expect(habitBtn(page, 'Walk')).toBeVisible();
});

test('retired on Monday, reinstated on Wednesday: Tuesday shows no button, Monday and Wednesday do', async ({ page }) => {
  await open(page, { time: new Date('2026-11-15T09:00:00-06:00') });   // made Sunday
  await setUp(page, 'Walk');
  await page.clock.setFixedTime(MON_9AM);
  await relaunch(page);
  await page.getByTestId('settings').click();
  await activeRow(page, 'Walk').getByTestId('habit-retire').click();
  await dialogOk(page);
  await expect(retiredRow(page, 'Walk')).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-11-18T09:00:00-06:00'));
  await relaunch(page);
  await page.getByTestId('settings').click();
  await retiredRow(page, 'Walk').getByTestId('habit-reinstate').click();
  await page.getByTestId('back').click();
  await expect(habitBtn(page, 'Walk')).toBeVisible();                  // Wed
  await page.getByTestId('prev-day').click();
  await expect(page.getByTestId('habit-btn')).toHaveCount(0);          // Tue
  await page.getByTestId('prev-day').click();
  await expect(habitBtn(page, 'Walk')).toBeVisible();                  // Mon (retired that day, so it was still on)
  expect((await habitsInDb(page))[0].periods).toEqual([{ from: '2026-11-15', to: '2026-11-16' }, { from: '2026-11-18', to: null }]);
});

test('renaming a habit renames its past logs too (same id)', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await habitBtn(page, 'Walk').click();
  await page.getByTestId('settings').click();
  await activeRow(page, 'Walk').getByTestId('habit-edit').click();
  await expect(page.getByTestId('habit-short')).toHaveValue('Walk');
  await page.getByTestId('habit-short').fill('Stroll');
  await page.getByTestId('habit-long').fill('Evening stroll');
  await page.getByTestId('save').click();
  await expect(activeRow(page, 'Stroll')).toContainText('Evening stroll');
  await page.getByTestId('back').click();
  await expect(page.getByTestId('entry-habit')).toContainText('Stroll');
  await expect(habitBtn(page, 'Stroll')).toContainText('1');
});

test('names: required, at most 12 characters, and no two habits share one (retired ones included)', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.getByTestId('settings').click();
  await activeRow(page, 'Walk').getByTestId('habit-retire').click();
  await dialogOk(page);

  await page.getByTestId('add-habit').click();
  await page.getByTestId('save').click();
  await expect(page.getByTestId('dialog')).toContainText('short name');
  await dialogOk(page);
  await page.getByTestId('habit-short').fill('walk');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('dialog')).toContainText('reinstate');
  await dialogOk(page);
  await page.getByTestId('habit-short').fill('Thirteen chars');
  await expect(page.getByTestId('habit-short')).toHaveValue('Thirteen cha');   // the box stops at 12
  await page.getByTestId('save').click();
  await expect(page.locator('.view-settings')).toBeVisible();
  expect((await habitsInDb(page)).map((h) => h.short).sort()).toEqual(['Thirteen cha', 'Walk']);
});

test('Cancel on a habit form with changes asks first; an untouched one just closes', async ({ page }) => {
  await open(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('add-habit').click();
  await page.getByTestId('cancel').click();
  await expect(page.locator('.view-settings')).toBeVisible();
  await page.getByTestId('add-habit').click();
  await page.getByTestId('habit-short').fill('Half');
  await page.getByTestId('cancel').click();
  await dialogCancel(page);                                           // keep editing
  await expect(page.getByTestId('habit-short')).toHaveValue('Half');
  await page.getByTestId('cancel').click();
  await dialogOk(page);
  await expect(page.locator('.view-settings')).toBeVisible();
  expect(await habitsInDb(page)).toEqual([]);
});

test('at most 6 active habits: Add is unavailable at 6, and reinstating a 7th is refused', async ({ page }) => {
  await open(page);
  await setUp(page, 'One', 'Two', 'Three', 'Four', 'Five', 'Six');
  await expect(page.getByTestId('habit-btn')).toHaveCount(6);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('add-habit')).toBeDisabled();
  await expect(page.locator('.view-settings')).toContainText('Retire one to add another');
  await activeRow(page, 'Six').getByTestId('habit-retire').click();
  await dialogOk(page);
  await addHabit(page, 'Seven');
  await retiredRow(page, 'Six').getByTestId('habit-reinstate').click();
  await expect(page.getByTestId('dialog')).toContainText('6 active habits');
  await dialogOk(page);
  await expect(retiredRow(page, 'Six')).toBeVisible();
});

test('the evening check-in shows today’s counts, and + logs a forgotten one without losing the form', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk', 'Stretch');
  await habitBtn(page, 'Walk').click();
  await page.getByTestId('checkin-evening').click();
  const row = (short) => page.getByTestId('evening-habit').filter({ hasText: short });
  await expect(row('Walk')).toContainText('1');
  await expect(row('Stretch')).toContainText('0');
  await pill(page, 'stress', '2').click();
  await row('Stretch').getByTestId('habit-plus').click();
  await expect(row('Stretch')).toContainText('1');
  await expect(pill(page, 'stress', '2')).toHaveClass(/on/);         // the evening form is untouched
  await page.getByTestId('cancel').click();                          // even if the evening entry is abandoned…
  await dialogOk(page);
  await expect(habitBtn(page, 'Stretch')).toContainText('1');        // …the habit log stays
  const { entries } = await dump(page);
  expect(entries.filter((e) => e.kind === 'evening')).toEqual([]);
  expect(entries.filter((e) => e.kind === 'habit')).toHaveLength(2);
});

test('the evening check-in of a past day logs forgotten habits on that day', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.clock.setFixedTime(TUE_9AM);
  await relaunch(page);
  await page.getByTestId('prev-day').click();
  await page.getByTestId('checkin-evening').click();
  await page.getByTestId('evening-habit').filter({ hasText: 'Walk' }).getByTestId('habit-plus').click();
  await expect(page.getByTestId('evening-habit')).toContainText('1');
  expect((await dump(page)).entries.map((e) => e.day)).toEqual(['2026-11-16']);
});

test('the evening check-in has no habits section when there are no habits', async ({ page }) => {
  await open(page);
  await page.getByTestId('checkin-evening').click();
  await expect(field(page, 'habits')).toHaveCount(0);
});

test('a log of a retired habit still opens, shows its habit, and saves', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk', 'Read');
  await habitBtn(page, 'Walk').click();
  await page.getByTestId('settings').click();
  await activeRow(page, 'Walk').getByTestId('habit-retire').click();
  await dialogOk(page);
  await page.getByTestId('back').click();
  await page.getByTestId('entry-habit').click();
  await expect(pill(page, 'habit', 'Walk')).toHaveClass(/on/);
  await expect(pill(page, 'habit', 'Read')).toBeVisible();           // can be moved to an active habit
  await field(page, 'text').locator('textarea').fill('note on a retired habit');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('entry-habit')).toContainText('Walk — “note on a retired habit”');
});

test('habits survive export -> wipe -> import, and an older backup never overwrites a newer habit', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await habitBtn(page, 'Walk').click();
  await page.getByTestId('settings').click();
  const zip = await exportAll(page);
  const before = await dump(page);
  await activeRow(page, 'Walk').getByTestId('habit-edit').click();
  await page.getByTestId('habit-short').fill('Stroll');
  await page.getByTestId('save').click();
  await page.getByTestId('import-input').setInputFiles(zip);        // the older zip says "Walk"
  await dialogOk(page);
  await expect(activeRow(page, 'Stroll')).toBeVisible();

  await page.evaluate(async () => { const db = await import('/db.js'); await db.clearAll(); });
  await page.reload();
  await page.getByTestId('import-input').setInputFiles(zip);
  await dialogOk(page);
  expect(await dump(page)).toEqual(before);
});

test('Delete all data warns about habits not in a checked backup, and erases them', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('checked')).toContainText('1 habit');
  await page.getByTestId('delete-all').click();
  await expect(page.getByTestId('dialog')).toContainText("1 habit (Walk) isn't in a checked backup");
  await dialogOk(page);
  await page.getByTestId('dialog-input').fill('DELETE');
  await dialogOk(page);
  expect(await habitsInDb(page)).toEqual([]);
});

test('checking a backup confirms habit definitions too', async ({ page }) => {
  await open(page);
  await setUp(page, 'Walk');
  await page.getByTestId('settings').click();
  const zip = await exportAll(page);
  await page.getByTestId('check-input').setInputFiles([zip]);
  await expect(page.getByTestId('dialog')).toContainText('1 habit');
  await dialogOk(page);
  await expect(page.getByTestId('checked')).toContainText('Everything is in a checked backup');
  await activeRow(page, 'Walk').getByTestId('habit-edit').click();
  await page.getByTestId('habit-desc').fill('changed since the backup');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('checked')).toContainText('1 habit is not in a checked backup');
});
