// logic.js — pure functions and configuration. No DOM, no storage, no clock:
// anything that depends on "now" takes it as a parameter. Imported by the app,
// by backup.js, by the simulator, and directly by the Node unit tests.

// ---------- configuration ----------
export const APP_NAME = '/sys/health';
export const APP_ID = 'sys-health';     // database name, export marker and file-name prefix: keep stable
export const DAY_START_HOUR = 4;        // a "day" runs 04:00 -> 04:00 local wall-clock time
export const WAIST_DAYS = [1, 3, 5];    // Mon, Wed, Fri (JS: 0 = Sunday)
export const PHOTO_MAX_PX = 1280;
export const FUTURE_SLACK_MIN = 10;     // entries more than this far in the future get a warning
export const ACTIVITIES = ['climb', 'yoga', 'lift', 'run', 'walk', 'hike', 'sport', 'other'];

export const KINDS = {
  morning:  { label: 'Morning',  icon: '☀️', checkin: true },
  evening:  { label: 'Evening',  icon: '🌙', checkin: true },
  meal:     { label: 'Meal',     icon: '🍽️' },
  drink:    { label: 'Drink',    icon: '🥤' },
  activity: { label: 'Activity', icon: '🏃' },
  measure:  { label: 'Measure',  icon: '📏' },
  note:     { label: 'Note',     icon: '📝' },
  habit:    { label: 'Habit',    icon: '✅' },   // logged from the home screen's habit buttons
};
export const QUICK = ['meal', 'drink', 'activity', 'measure', 'note'];

export const MAX_ACTIVE_HABITS = 6;
export const HABIT_SHORT_MAX = 12;

export const TEXT_HINT = 'Type, or tap 🎤 on the keyboard to talk';

// Field types: number | time | text | scale | chips | stepper | photos | habit (pick one of the habits)
// number fields: min/max are "plausible" bounds; outside them = warning, not error.
const weight = (label) => ({ k: 'weight', t: 'number', unit: 'lb', min: 80, max: 450, label });
const inches = (k, label, min, max) => ({ k, t: 'number', unit: 'in', min, max, label });

export const SCHEMA = {
  morning: [
    weight('Weight (lb) — after bathroom, before eating'),
    { ...inches('waist', 'Waist at navel (in) — relaxed, after normal exhale', 20, 70), show: (c) => c.isWaistDay },
    { k: 'bed_time', t: 'time', label: 'Went to bed' },
    { k: 'wake_time', t: 'time', label: 'Woke up' },
    { k: 'sleep_quality', t: 'scale', n: 5, label: 'Sleep quality', lo: 'awful', hi: 'great' },
    { k: 'wakeups', t: 'stepper', label: 'Times woke in the night', max: 20 },
    { k: 'energy', t: 'scale', n: 5, label: 'Energy on waking', lo: 'drained', hi: 'ready' },
    { k: 'plan', t: 'chips', multi: true, opts: [...ACTIVITIES, 'rest'], label: "Today's planned activity" },
    { k: 'text', t: 'text', label: 'Anything else?' },
  ],
  evening: [
    { k: 'plan_done', t: 'chips', opts: ['yes', 'partly', 'no'],
      label: (c) => `Did the plan happen? (${c.morningPlan.join(', ')})`, show: (c) => c.morningPlan.length > 0 },
    { k: 'barrier', t: 'text', label: 'If not, what got in the way?', show: (c) => c.morningPlan.length > 0 },
    { k: 'stress', t: 'scale', n: 5, label: 'Stress today', lo: 'calm', hi: 'maxed' },
    { k: 'energy', t: 'scale', n: 5, label: 'Energy today', lo: 'drained', hi: 'great' },
    { k: 'caffeine', t: 'stepper', label: 'Caffeinated drinks today', max: 20 },
    { k: 'text', t: 'text', label: 'How was the day?' },
  ],
  meal: [
    { k: 'photos', t: 'photos', label: 'Photo' },
    { k: 'meal', t: 'chips', opts: ['breakfast', 'lunch', 'dinner', 'snack'], label: 'Which' },
    { k: 'text', t: 'text', label: 'What was it? (optional — the photo may be enough)' },
  ],
  drink: [
    { k: 'drink', t: 'chips', opts: ['beer', 'wine', 'liquor', 'cocktail', 'coffee', 'soda', 'other'], label: 'What' },
    { k: 'count', t: 'stepper', label: 'How many', def: 1, max: 20 },
    { k: 'photos', t: 'photos', label: 'Photo (optional)' },
    { k: 'text', t: 'text', label: 'Notes' },
  ],
  activity: [
    { k: 'activity', t: 'chips', opts: ACTIVITIES, label: 'What' },
    { k: 'minutes', t: 'number', unit: 'min', min: 1, max: 600, label: 'Minutes' },
    { k: 'effort', t: 'scale', n: 10, label: 'Effort', lo: 'easy', hi: 'max' },
    { k: 'photos', t: 'photos', label: 'Photo (optional)' },
    { k: 'text', t: 'text', label: 'Notes' },
  ],
  measure: [
    { k: 'photos', t: 'photos', label: 'Body photos — front, side, back; same spot & lighting each time' },
    inches('waist', 'Waist at navel (in)', 20, 70),
    inches('hips', 'Hips, widest point (in)', 20, 80),
    inches('neck', 'Neck (in)', 10, 30),
    weight('Weight (lb)'),
    { k: 'text', t: 'text', label: 'Notes' },
  ],
  note: [
    { k: 'text', t: 'text', label: 'Note' },
    { k: 'photos', t: 'photos', label: 'Photo (optional)' },
  ],
  habit: [
    { k: 'habit', t: 'habit', label: 'Habit' },
    { k: 'text', t: 'text', label: 'Notes' },
  ],
};

// ---------- dates (local wall-clock time) ----------
export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Which study day a moment belongs to. Uses the wall-clock hour rather than
// subtracting elapsed time, so DST changes can't shift entries between days.
export function logicalDay(date) {
  const d = new Date(date.getTime());
  if (d.getHours() < DAY_START_HOUR) d.setDate(d.getDate() - 1);
  return ymd(d);
}
export const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); };
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400e3);
export const toLocalInput = (d) => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const fmtDay = (s) => parseDay(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const isWaistDay = (day) => WAIST_DAYS.includes(parseDay(day).getDay());

// Default "when" for a new entry viewed on `day`.
export function defaultTime(kind, day, now) {
  if (day === logicalDay(now)) return new Date(now.getTime());
  const d = parseDay(day);
  const [hh, mm] = kind === 'morning' ? [7, 30] : kind === 'evening' ? [21, 0] : [12, 0];
  d.setHours(hh, mm, 0, 0);
  return d;
}

export function exportAgeDays(lastExportIso, now) {
  if (!lastExportIso) return null;
  return Math.floor((now - new Date(lastExportIso)) / 86400e3);
}

// ---------- form values <-> stored fields ----------
// The form keeps number fields as the raw text typed/dictated, so nothing the
// user entered is silently dropped. Conversion happens here, at save time.
export function parseNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const s = String(raw).trim().replace(',', '.');
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
}

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

// Stored fields -> form values (numbers become strings for the text inputs).
export function fieldsToForm(kind, fields = {}) {
  const vals = structuredClone(fields);
  for (const f of SCHEMA[kind]) if (f.t === 'number' && typeof vals[f.k] === 'number') vals[f.k] = String(vals[f.k]);
  return vals;
}

// Form values -> { fields, errors }. Errors block saving; nothing is discarded quietly.
export function formToFields(kind, vals) {
  const fields = {};
  const errors = [];
  const schemaByKey = Object.fromEntries(SCHEMA[kind].map((f) => [f.k, f]));
  for (const [k, v] of Object.entries(vals)) {
    if (isEmpty(v)) continue;
    const f = schemaByKey[k];
    if (f?.t === 'number') {
      const n = parseNumber(v);
      if (Number.isNaN(n)) errors.push(`${shortLabel(f)}: “${v}” isn't a number`);
      else fields[k] = n;
    } else {
      fields[k] = v;
    }
  }
  return { fields, errors };
}

export const shortLabel = (f) => (typeof f.label === 'string' ? f.label : f.k).split(/ [—(]/)[0];

// Warnings the user can override ("save anyway"); errors they can't.
export function validate({ kind, vals, photoIds = [], occurred, now, sameDayEntries = [], id = null }) {
  const errors = [];
  const warnings = [];
  if (!(occurred instanceof Date) || Number.isNaN(occurred.getTime())) errors.push('Pick a valid date and time');
  const { fields, errors: parseErrors } = formToFields(kind, vals);
  errors.push(...parseErrors);
  if (!Object.keys(fields).length && !photoIds.length && !parseErrors.length) errors.push('Nothing to save yet');
  else if (kind === 'habit' && typeof fields.habit !== 'string') errors.push('Pick a habit');
  if (errors.length) return { fields, errors, warnings };

  for (const f of SCHEMA[kind]) {
    const v = fields[f.k];
    if (f.t === 'number' && v !== undefined && (v < f.min || v > f.max)) {
      warnings.push(`${shortLabel(f)} ${v} ${f.unit} is outside the usual ${f.min}–${f.max}`);
    }
  }
  if (occurred.getTime() - now.getTime() > FUTURE_SLACK_MIN * 60e3) warnings.push('The time is in the future');
  if (KINDS[kind].checkin && sameDayEntries.some((e) => e.kind === kind && e.id !== id)) {
    warnings.push(`There's already a ${KINDS[kind].label.toLowerCase()} check-in for ${fmtDay(logicalDay(occurred))}`);
  }
  return { fields, errors, warnings };
}

export function buildEntry({ existing, kind, fields, photoIds, occurred, now }) {
  const nowIso = now.toISOString();
  // Backups decide what changed by comparing updated_at, so an edit must always
  // move it forward, even if the phone's clock hasn't ticked or was set back.
  const updated = existing ? nextUpdated(existing.updated_at, now) : nowIso;
  return {
    id: existing?.id ?? newId(),
    kind,
    day: logicalDay(occurred),
    occurred_at: occurred.toISOString(),
    logged_at: existing?.logged_at ?? nowIso,
    updated_at: updated,
    fields,
    photos: [...photoIds],
  };
}

export const newId = () => crypto.randomUUID();

// A new updated_at that is always later than the previous one.
export function nextUpdated(prevIso, now) {
  const prev = Date.parse(prevIso);
  return prev >= now.getTime() ? new Date(prev + 1).toISOString() : now.toISOString();
}

// ---------- habits ----------
// { id, short, long, description, order, created_at, updated_at,
//   periods: [{ from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' | null }] }  — days it was active, inclusive;
// the last period is open (to: null) while the habit is active. Habits are retired, never
// deleted, so their logs keep a name. Each logged occurrence is an entry of kind 'habit'.
export function newHabit({ short, long = '', description = '', day, now, order = 0 }) {
  const at = now.toISOString();
  return { id: newId(), short: short.trim(), long: long.trim(), description: description.trim(), order,
    periods: [{ from: day, to: null }], created_at: at, updated_at: at };
}

export function editHabit(h, values, now) {
  const pick = (k) => (values[k] === undefined ? h[k] : String(values[k]).trim());
  return { ...h, short: pick('short'), long: pick('long'), description: pick('description'), updated_at: nextUpdated(h.updated_at, now) };
}

export const isActiveNow = (h) => h.periods.length > 0 && h.periods[h.periods.length - 1].to === null;
export const isActiveOn = (h, day) => h.periods.some((p) => p.from <= day && (p.to === null || day <= p.to));

// Retired on `day`: it was still active that day.
export function retireHabit(h, day, now) {
  if (!isActiveNow(h)) return h;
  const periods = h.periods.map((p) => ({ ...p }));
  const last = periods[periods.length - 1];
  last.to = day < last.from ? last.from : day;
  return { ...h, periods, updated_at: nextUpdated(h.updated_at, now) };
}

// Reinstated on `day`: if that's the day it was retired or the next one, the old
// period simply continues; otherwise a new period starts.
export function reinstateHabit(h, day, now) {
  if (isActiveNow(h)) return h;
  const periods = h.periods.map((p) => ({ ...p }));
  const last = periods[periods.length - 1];
  if (!last || day > addDays(last.to, 1)) periods.push({ from: day, to: null });
  else last.to = null;
  return { ...h, periods, updated_at: nextUpdated(h.updated_at, now) };
}

const byOrder = (a, b) => a.order - b.order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

// Habits to show for `day`: today, those active now; a past day, those active then.
export function activeHabits(habits, day, today) {
  return habits.filter((h) => (day === today ? isActiveNow(h) : isActiveOn(h, day))).sort(byOrder);
}

export function validateHabit({ values, habits, id = null }) {
  const errors = [];
  const short = String(values.short ?? '').trim();
  if (!short) errors.push('Give the habit a short name (it goes on the button)');
  else if (short.length > HABIT_SHORT_MAX) errors.push(`Keep the short name to ${HABIT_SHORT_MAX} characters, so it fits on the button`);
  const clash = habits.find((h) => h.id !== id && h.short.toLowerCase() === short.toLowerCase());
  if (short && clash) {
    errors.push(isActiveNow(clash) ? `There's already a habit called ${clash.short}`
      : `There's already a habit called ${clash.short} (retired): reinstate it instead`);
  }
  if (!id && habits.filter(isActiveNow).length >= MAX_ACTIVE_HABITS) {
    errors.push(`You already have ${MAX_ACTIVE_HABITS} active habits: retire one first`);
  }
  return errors;
}

export function reinstateError(h, habits) {
  return habits.filter((x) => x.id !== h.id && isActiveNow(x)).length >= MAX_ACTIVE_HABITS
    ? `You already have ${MAX_ACTIVE_HABITS} active habits: retire one before reinstating ${h.short}` : null;
}

export function habitCounts(entries, day) {
  const counts = new Map();
  for (const e of entries) if (e.kind === 'habit' && e.day === day) counts.set(e.fields.habit, (counts.get(e.fields.habit) || 0) + 1);
  return counts;
}

// Habits share the exported/checked bookkeeping with entries, under their own keys.
export const habitKey = (id) => `habit:${id}`;

// A stable snapshot of form state, used to decide whether there are unsaved changes.
export const snapshot = ({ vals, when, photoIds }) =>
  JSON.stringify({ vals: Object.fromEntries(Object.entries(vals).filter(([, v]) => !isEmpty(v)).sort(([a], [b]) => (a < b ? -1 : 1))), when, photoIds });

// Timeline order: when it happened, then when it was entered, then id, so
// entries with identical times never shuffle between renders.
export const byTime = (a, b) =>
  a.occurred_at.localeCompare(b.occurred_at) || a.logged_at.localeCompare(b.logged_at) || a.id.localeCompare(b.id);

// ---------- summaries ----------
export function summary(e, { habits = new Map() } = {}) {
  const f = e.fields || {};
  const nPhotos = (e.photos || []).length;
  const snip = f.text ? `“${f.text.length > 70 ? f.text.slice(0, 70) + '…' : f.text}”` : '';
  const join = (parts, sep = ' · ') => parts.filter(Boolean).join(sep);
  switch (e.kind) {
    case 'morning':
      return join([f.weight != null && `${f.weight} lb`, f.waist != null && `waist ${f.waist}″`,
        f.sleep_quality && `sleep ${f.sleep_quality}/5`, f.plan?.length && `plan: ${f.plan.join(', ')}`]) || 'done';
    case 'evening':
      return join([f.plan_done && `plan: ${f.plan_done}`, f.stress && `stress ${f.stress}/5`,
        f.energy && `energy ${f.energy}/5`]) || 'done';
    case 'meal': return join([f.meal || 'meal', snip || (nPhotos ? '' : '(no details)')], ' — ');
    case 'drink': return join([`${f.count ?? 1}× ${f.drink || 'drink'}`, snip], ' — ');
    case 'activity':
      return join([f.activity || 'activity', f.minutes != null && `${f.minutes} min`, f.effort && `effort ${f.effort}/10`, snip]);
    case 'measure':
      return join([f.waist != null && `waist ${f.waist}″`, f.hips != null && `hips ${f.hips}″`, f.neck != null && `neck ${f.neck}″`,
        f.weight != null && `${f.weight} lb`, nPhotos && `${nPhotos} photo${nPhotos > 1 ? 's' : ''}`]) || 'measurement';
    case 'habit': return join([habits.get(f.habit)?.short || 'habit', snip], ' — ');
    default: return snip || (nPhotos ? 'photo' : 'note');
  }
}

// ---------- what goes into a backup ----------
// exported: [{ id, updated_at }] — the version of each entry last written to a backup.
// deleted:  [{ id, deleted_at }] — entries deleted after they were backed up, not yet
//           recorded in a later backup (so restoring a series of backups doesn't revive them).
// scope: { type: 'new' } | { type: 'all' } | { type: 'range', from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }
export function selectForExport({ entries, exported = [], deleted = [], scope = { type: 'new' } }) {
  if (scope.type === 'range') {
    return { entries: entries.filter((e) => e.day >= scope.from && e.day <= scope.to), deleted: [] };
  }
  if (scope.type === 'all') return { entries: [...entries], deleted: [...deleted] };
  const seen = new Map(exported.map((x) => [x.id, x.updated_at]));
  return { entries: entries.filter((e) => seen.get(e.id) !== e.updated_at), deleted: [...deleted] };
}

export const changedHabits = ({ habits = [], exported = [] }) => {
  const seen = new Map(exported.map((x) => [x.id, x.updated_at]));
  return habits.filter((h) => seen.get(habitKey(h.id)) !== h.updated_at);
};

export const pendingExportCount = (args) => {
  const r = selectForExport({ ...args, scope: { type: 'new' } });
  return r.entries.length + r.deleted.length + changedHabits(args).length;
};

const stamp = (d) => `${ymd(d)}-${pad(d.getHours())}${pad(d.getMinutes())}`;
export function exportFilename(scope, now) {
  if (scope.type === 'range') return `${APP_ID}-${scope.from}-to-${scope.to}.zip`;
  return `${APP_ID}-${stamp(now)}-${scope.type === 'all' ? 'all' : 'new'}.zip`;
}

// Name for the full-size copy of a camera photo saved to Downloads.
export function photoFilename(now, type) {
  const ext = (/^image\/([a-z0-9]+)/.exec(type || '')?.[1] || 'jpg').replace('jpeg', 'jpg');
  return `${APP_ID}-photo-${ymd(now).replaceAll('-', '')}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${ext}`;
}

// ---------- checking backups ----------
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// JSON with object keys sorted, so equal entries compare equal however they were built.
export const stableJson = (v) => JSON.stringify(v, (_, x) =>
  (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Right after writing an export: does the zip, read back, hold exactly what was
// meant to go in? Returns a list of problems (empty = good).
export function compareExport(source, parsed) {
  const problems = [];
  const got = new Map(parsed.entries.map((e) => [e.id, e]));
  const missing = source.entries.filter((e) => !got.has(e.id)).length;
  const differ = source.entries.filter((e) => got.has(e.id) && stableJson(got.get(e.id)) !== stableJson(e)).length;
  const gotPhotos = new Map(parsed.photos.map((p) => [p.id, p.data]));
  const badPhotos = source.photos.filter((p) => !gotPhotos.has(p.id) || !sameBytes(gotPhotos.get(p.id), p.data)).length;
  if (parsed.entries.length !== source.entries.length - missing) problems.push('unexpected extra entries');
  if (missing) problems.push(`${count(missing, 'entry', 'entries')} missing`);
  if (differ) problems.push(`${count(differ, 'entry', 'entries')} ${differ === 1 ? 'differs' : 'differ'}`);
  if (badPhotos) problems.push(`${count(badPhotos, 'photo')} missing or damaged`);
  const gotHabits = new Map((parsed.habits || []).map((h) => [h.id, h]));
  const badHabits = (source.habits || []).filter((h) => stableJson(gotHabits.get(h.id) ?? null) !== stableJson(h)).length;
  if (badHabits) problems.push(`${count(badHabits, 'habit')} missing or different`);
  return problems;
}

// Does a set of backups hold everything on the phone? For each entry, the copy
// that counts is the one in the most recent backup that mentions it (as
// importing the backups in order would leave it); it must match exactly, and so
// must its photos (compared by hash).
//   entries: phone entries; photoHashes: Map photo id -> hash of the phone's copy
//   backups: [{ exported_at, entries, deleted, photoHashes: Map }]
// -> { covered: [{ id, updated_at }], missing: [entry], differ: [entry] }
export function backupCoverage({ entries, habits = [], photoHashes, backups }) {
  const latest = new Map();   // id -> { entry, hashes } | null (deleted)
  const latestHabit = new Map();
  for (const b of [...backups].sort((x, y) => String(x.exported_at).localeCompare(String(y.exported_at)))) {
    for (const d of b.deleted || []) latest.set(d.id, null);
    for (const e of b.entries) latest.set(e.id, { entry: e, hashes: b.photoHashes });
    for (const h of b.habits || []) latestHabit.set(h.id, h);
  }
  const hab = { covered: [], missing: [], differ: [] };
  for (const h of habits) {
    if (!latestHabit.has(h.id)) hab.missing.push(h);
    else if (stableJson(latestHabit.get(h.id)) === stableJson(h)) hab.covered.push({ id: habitKey(h.id), updated_at: h.updated_at });
    else hab.differ.push(h);
  }
  const covered = [];
  const missing = [];
  const differ = [];
  for (const e of entries) {
    if (!latest.has(e.id)) { missing.push(e); continue; }
    const copy = latest.get(e.id);
    const ok = copy && stableJson(copy.entry) === stableJson(e)
      && e.photos.every((pid) => photoHashes.has(pid) && copy.hashes.get(pid) === photoHashes.get(pid));
    if (ok) covered.push({ id: e.id, updated_at: e.updated_at });
    else differ.push(e);
  }
  return { covered, missing, differ, habits: hab };
}

// checked: [{ id, updated_at }] — entry versions confirmed present in a backup the user showed the app.
export function uncheckedHabits({ habits, checked }) {
  const ok = new Map(checked.map((c) => [c.id, c.updated_at]));
  return habits.filter((h) => ok.get(habitKey(h.id)) !== h.updated_at);
}

export function uncheckedEntries({ entries, checked }) {
  const ok = new Map(checked.map((c) => [c.id, c.updated_at]));
  return entries.filter((e) => ok.get(e.id) !== e.updated_at);
}

// ['2026-11-03', '2026-11-04', '2026-11-09'] -> 'Nov 3–4, Nov 9'
export function dayRanges(days, max = 5) {
  const sorted = [...new Set(days)].sort();
  const runs = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && addDays(last[1], 1) === d) last[1] = d;
    else runs.push([d, d]);
  }
  const fmt = (d) => parseDay(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const span = ([a, b]) => (a === b ? fmt(a) : `${fmt(a)}–${a.slice(0, 7) === b.slice(0, 7) ? Number(b.slice(8)) : fmt(b)}`);
  const shown = runs.slice(0, max).map(span).join(', ');
  return runs.length > max ? `${shown} and ${runs.length - max} more` : shown;
}

// ---------- export / import format ----------
export const EXPORT_SCHEMA_VERSION = 1;

export function exportReadme() {
  const fieldList = Object.entries(SCHEMA).map(([kind, fs]) =>
    `  ${kind.padEnd(9)} ${fs.map((f) => f.k + (f.unit ? ` (${f.unit})` : f.t === 'scale' ? ` (1-${f.n})` : '')).join(', ')}`).join('\n');
  return `${APP_NAME} export
${'='.repeat(APP_NAME.length + 7)}
entries.json   the entries in this backup (schema below), plus:
                 scope    what was exported: "new" (only entries added or edited since the
                          previous backup), "all", or a "range" of days (from/to, inclusive)
                 deleted  [{ id, deleted_at }] entries deleted since an earlier backup held them
photos/        photos, named <photo id>.<jpg|png> (referenced from entries[].photos)

A "new" backup holds only changes: to rebuild everything, import the backups in order
(an entry with the same id replaces the older copy).

Entry fields
  id            unique id
  kind          ${Object.keys(KINDS).join(' | ')}
  day           logical day YYYY-MM-DD; a day runs ${pad(DAY_START_HOUR)}:00 to ${pad(DAY_START_HOUR)}:00 local time
  occurred_at   when it happened (ISO 8601, UTC)
  logged_at     when it was first entered (ISO 8601, UTC); differs from occurred_at for after-the-fact entries
  updated_at    last edit
  fields        kind-specific values; anything not entered is omitted
  photos        list of photo ids

fields by kind
${fieldList}
Notes
  morning.waist is only asked on Mon/Wed/Fri. bed_time/wake_time are HH:MM local.
  morning.plan lists planned activities; evening.plan_done says whether they happened
  and evening.barrier says what got in the way.
  Scales: higher = more of the named thing (stress 5 = very stressed; sleep_quality 5 = great).
  "text" fields are often voice-dictated, so expect speech-to-text quirks.

Habits
  entries.json "habits" lists every habit (all of them, in every backup):
    id            referenced by habit entries' fields.habit
    short, long   button label and full name; description says what counts
    periods       [{ from, to }] days the habit was active (inclusive; to = null: still active).
                  A habit can be retired and reinstated, so there may be gaps.
  Each tap of a habit button is one "habit" entry, so a day can have several. There are no
  "not done" records: on a day the habit was active, no habit entry means it wasn't logged.
  The evening check-in shows the day's counts so forgotten ones can be added. Some habits
  overlap with other data (e.g. a "fewer drinks" habit and the drink entries).
`;
}

// photos: [{ id, type, data: Uint8Array }]  ->  [{ name, data }] for makeZip
export function buildExportFiles({ entries, photos, deleted = [], habits = [], scope = { type: 'all' }, now, timezone }) {
  const enc = new TextEncoder();
  const meta = {
    app: APP_ID, schema: EXPORT_SCHEMA_VERSION, exported_at: now.toISOString(), timezone,
    day_start_hour: DAY_START_HOUR, scope,
    habits: [...habits].sort(byOrder),
    entries: [...entries].sort(byTime),
    deleted,
  };
  return [
    { name: 'README.txt', data: enc.encode(exportReadme()) },
    { name: 'entries.json', data: enc.encode(JSON.stringify(meta, null, 2)) },
    ...photos.map((p) => ({ name: `photos/${p.id}.${(p.type || '').includes('png') ? 'png' : 'jpg'}`, data: p.data })),
  ];
}

// [{ name, data }] -> { meta, entries, photos, deleted }. Throws a readable Error for
// anything that isn't a valid export, before anything is written.
export function parseExportFiles(files) {
  const json = files.find((f) => f.name === 'entries.json');
  if (!json) throw new Error(`This zip has no entries.json — is it a ${APP_NAME} export?`);
  let meta;
  try { meta = JSON.parse(new TextDecoder().decode(json.data)); } catch { throw new Error('entries.json is not valid JSON'); }
  if (meta.app !== APP_ID) throw new Error(`This zip is not a ${APP_NAME} export`);
  if (meta.schema > EXPORT_SCHEMA_VERSION) throw new Error('This export is from a newer version of the app');
  if (!Array.isArray(meta.entries)) throw new Error('entries.json has no entries list');
  meta.entries.forEach((e, i) => {
    const ok = e && typeof e.id === 'string' && KINDS[e.kind] && !Number.isNaN(Date.parse(e.occurred_at))
      && typeof e.fields === 'object' && Array.isArray(e.photos);
    if (!ok) throw new Error(`Entry ${i + 1} in entries.json is malformed`);
  });
  const deleted = meta.deleted ?? [];
  if (!Array.isArray(deleted) || !deleted.every((d) => d && typeof d.id === 'string')) {
    throw new Error('entries.json has a malformed deleted list');
  }
  const habits = meta.habits ?? [];
  if (!Array.isArray(habits)) throw new Error('entries.json has a malformed habits list');
  habits.forEach((h, i) => {
    const ok = h && typeof h.id === 'string' && typeof h.short === 'string' && Array.isArray(h.periods)
      && h.periods.every((p) => p && typeof p.from === 'string');
    if (!ok) throw new Error(`Habit ${i + 1} in entries.json is malformed`);
  });
  const photos = files.filter((f) => f.name.startsWith('photos/') && f.name.length > 'photos/'.length).map((f) => ({
    id: f.name.slice('photos/'.length).replace(/\.[^.]+$/, ''),
    type: f.name.endsWith('.png') ? 'image/png' : 'image/jpeg',
    data: f.data,
  }));
  const have = new Set(photos.map((p) => p.id));
  const missing = meta.entries.flatMap((e) => e.photos).filter((id) => !have.has(id));
  if (missing.length) throw new Error(`${missing.length} photo(s) referenced by entries are missing from the zip`);
  return { meta, entries: meta.entries, photos, deleted, habits };
}
