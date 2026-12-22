// app.js — /sys/health UI. All decisions about data live in logic.js; this file
// only renders, collects input, and routes. No frameworks, no network calls.
import * as db from './db.js';
import * as L from './logic.js';
import { exportBackup, importBackup, pendingExport, checkBackups, unchecked } from './backup.js';

const now = () => new Date();

// ---------- settings (tiny, so localStorage is fine) ----------
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
const settings = {
  get lastExport() { return ls.get('lastExport'); },
  set lastExport(v) { ls.set('lastExport', v); },
};

// ---------- DOM helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && !k.includes('-')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : String(kid));
  }
  return el;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Saves a blob to the phone's Downloads folder.
function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
}

function toast(msg) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2800);
}

// In-app confirmation dialog. Resolves true (OK) or false (Cancel, Escape,
// tap outside, or the Android back gesture — see popstate below).
let activeDialog = null;
function dialog({ title, message, ok = 'OK', cancel = 'Cancel', danger = false, requireText = null }) {
  activeDialog?.cancel();
  return new Promise((resolve) => {
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      activeDialog = null;
      resolve(result);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    const okBtn = h('button', { class: `btn ${danger ? 'danger-fill' : 'primary'}`, 'data-testid': 'dialog-ok',
      disabled: !!requireText, onclick: () => close(true) }, ok);
    const input = requireText ? h('input', { type: 'text', autocomplete: 'off', 'data-testid': 'dialog-input',
      'aria-label': `Type ${requireText} to confirm`, placeholder: `Type ${requireText}`,
      oninput: () => { okBtn.disabled = input.value.trim().toUpperCase() !== requireText; } }) : null;
    const lines = Array.isArray(message) ? message : message ? [message] : [];
    const body = lines.length > 1 ? h('ul', {}, lines.map((m) => h('li', {}, m))) : lines.length ? h('p', {}, lines[0]) : null;
    const box = h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-title' },
      h('h2', { id: 'dlg-title' }, title), body, input,
      h('div', { class: 'dialog-actions' },
        cancel ? h('button', { class: 'btn ghost', 'data-testid': 'dialog-cancel', onclick: () => close(false) }, cancel) : null,
        okBtn));
    const overlay = h('div', { class: 'overlay', 'data-testid': 'dialog', onclick: (e) => { if (e.target === overlay) close(false); } }, box);
    document.addEventListener('keydown', onKey);
    document.body.append(overlay);
    activeDialog = { cancel: () => close(false) };
    (input || box.querySelector('[data-testid=dialog-cancel]') || okBtn).focus();
  });
}

// Object URLs for photo thumbnails; revoked on every screen change.
let objectUrls = [];
const mkUrl = (blob) => { const u = URL.createObjectURL(blob); objectUrls.push(u); return u; };
async function photoUrl(id) {
  const p = await db.getPhoto(id);
  return p ? mkUrl(p.blob) : null;
}

// ---------- routing ----------
// Every screen is a history entry whose state fully describes it, so the
// Android back gesture, a reload, or the OS killing the app all land back on
// a screen that can be rebuilt (forms restore their draft).
const $app = document.getElementById('app');
const state = { day: L.logicalDay(now()), followToday: true };
let current = { st: { view: 'home' }, ctl: {} };
let renderSeq = 0;

function go(view, params = {}) {
  const st = { view, day: state.day, ...params };
  history.pushState(st, '');
  show(st);
}

async function show(st) {
  const seq = ++renderSeq;
  const leaving = current.ctl;
  current = { st, ctl: {} };
  await leaving.leave?.();
  objectUrls.forEach((u) => URL.revokeObjectURL(u));
  objectUrls = [];
  const root = h('div', { class: `view view-${st.view}` });
  let ctl = {};
  if (st.view === 'form') ctl = (await renderForm(root, st)) || {};
  else if (st.view === 'settings') await renderSettings(root);
  else if (st.view === 'habit') ctl = (await renderHabitForm(root, st)) || {};
  else await renderHome(root);
  if (seq !== renderSeq) { await ctl.leave?.(); return; }   // a newer navigation won
  current.ctl = ctl;
  $app.replaceChildren(root);
  window.scrollTo(0, 0);
  root.dispatchEvent(new Event('shown'));
}

window.addEventListener('popstate', (e) => {
  if (activeDialog) {                      // back gesture closes the dialog, not the screen
    activeDialog.cancel();
    history.pushState(current.st, '');
    return;
  }
  show(e.state || { view: 'home' });
});

// When the app is reopened on a later day, jump to the new "today".
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || current.st.view !== 'home') return;
  const t = L.logicalDay(now());
  if (state.followToday && state.day !== t) { state.day = t; show(current.st); }
});

function setDay(day) {
  state.day = day;
  state.followToday = day === L.logicalDay(now());
  show({ view: 'home' });
}

// ---------- habits ----------
const habitMap = (habits) => new Map(habits.map((x) => [x.id, x]));

// One tap = one occurrence, logged on the day being viewed (now if that's today).
async function logHabit(habit, day) {
  const t = now();
  const entry = L.buildEntry({ kind: 'habit', fields: { habit: habit.id }, photoIds: [], occurred: L.defaultTime('habit', day, t), now: t });
  await db.saveEntry(entry);
  toast(`Logged ${habit.short}`);
  return entry;
}

// "2 entries and 1 habit change" — the parts of a backup still to do.
const pendingParts = ({ entries, deleted = [], habits }) => [
  entries.length ? plural(entries.length, 'entry', 'entries') : '',
  deleted.length ? plural(deleted.length, 'deletion') : '',
  habits.length ? plural(habits.length, 'habit change') : '',
].filter(Boolean);
const andJoin = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

// ---------- HOME ----------
async function renderHome(root) {
  const day = state.day;
  const today = L.logicalDay(now());
  const isToday = day === today;
  const entries = (await db.entriesForDay(day)).sort(L.byTime);
  const morning = entries.find((e) => e.kind === 'morning');
  const evening = entries.find((e) => e.kind === 'evening');
  const timeline = entries.filter((e) => !L.KINDS[e.kind].checkin);
  const habits = await db.allHabits();
  const habitsById = habitMap(habits);

  root.append(h('header', { class: 'dayhead' },
    h('button', { class: 'nav', 'aria-label': 'Previous day', 'data-testid': 'prev-day', onclick: () => setDay(L.addDays(day, -1)) }, '‹'),
    h('button', { class: 'daytitle', 'data-testid': 'day-title', onclick: () => setDay(today) },
      h('h1', {}, isToday ? 'Today' : L.fmtDay(day)),
      h('div', { class: 'sub' }, isToday ? L.fmtDay(day) : 'tap for today')),
    h('button', { class: 'nav', 'aria-label': 'Next day', 'data-testid': 'next-day', disabled: isToday, onclick: () => setDay(L.addDays(day, 1)) }, '›'),
  ));

  // Unsaved drafts first: they're the thing most likely to be forgotten.
  for (const d of await db.allDrafts()) {
    const K = L.KINDS[d.kind];
    root.append(h('div', { class: 'banner draft', 'data-testid': `draft-${d.key}` },
      h('span', {}, `Unsaved ${K.label.toLowerCase()}${d.id ? ' edit' : ''} · ${L.fmtDay(d.day)}`),
      h('span', { class: 'banner-actions' },
        h('button', { class: 'btn small ghost', 'data-testid': 'draft-discard', onclick: async () => {
          if (!(await dialog({ title: 'Discard unsaved changes?', message: `Your unsaved ${K.label.toLowerCase()} will be lost.`, ok: 'Discard', cancel: 'Keep', danger: true }))) return;
          await db.deleteDraft(d.key);
          show(current.st);
        } }, 'Discard'),
        h('button', { class: 'btn small', 'data-testid': 'draft-resume', onclick: () => go('form', { kind: d.kind, id: d.id, day: d.day }) }, 'Resume'))));
  }

  const pendingNow = await pendingExport();
  const pending = pendingParts({ entries: pendingNow.entries, habits: pendingNow.habits });

  const card = (kind, entry, hint) => h('button', {
    class: `card checkin${entry ? ' done' : ''}`, 'data-testid': `checkin-${kind}`,
    onclick: () => go('form', { kind, id: entry?.id, day }),
  },
    h('div', { class: 'cardtop' }, h('span', { class: 'emoji' }, L.KINDS[kind].icon),
      h('span', { class: 'cardlabel' }, L.KINDS[kind].label), entry ? h('span', { class: 'check' }, '✓') : null),
    h('div', { class: 'cardsub' }, entry ? L.summary(entry, { habits: habitsById }) : hint));

  root.append(h('section', { class: 'checkins' },
    card('morning', morning, L.isWaistDay(day) ? 'Check in — waist day' : 'Check in'),
    card('evening', evening, 'Check in')));

  root.append(h('div', { class: 'quick-wrap' }, h('section', { class: 'quick' },
    L.QUICK.map((k) => h('button', { class: 'qbtn', 'data-testid': `quick-${k}`, onclick: () => go('form', { kind: k, day }) },
      h('span', { class: 'emoji' }, L.KINDS[k].icon), h('span', { class: 'qlabel' }, L.KINDS[k].label))))));

  // Habits: each tap logs one more. Never disabled: there's always room for another.
  const shown = L.activeHabits(habits, day, today);
  if (shown.length) {
    const counts = L.habitCounts(entries, day);
    root.append(h('section', { class: 'habits', 'aria-label': 'Habits' }, shown.map((hb) => {
      const n = counts.get(hb.id) || 0;
      return h('button', { class: 'hbtn', 'data-testid': 'habit-btn', title: hb.long || hb.short,
        'aria-label': `${hb.short}, logged ${n} ${n === 1 ? 'time' : 'times'}; tap to log one more`,
        onclick: async () => { await logHabit(hb, day); show(current.st); } },
        h('span', { class: 'hname' }, hb.short), h('span', { class: `hcount${n ? '' : ' zero'}` }, n));
    })));
  }

  const list = h('section', { class: 'timeline' });
  if (!timeline.length) list.append(h('p', { class: 'empty' }, 'Nothing logged yet for this day.'));
  for (const e of timeline) {
    const thumb = h('div', { class: 'tthumb' }, L.KINDS[e.kind].icon);
    if (e.photos?.length) photoUrl(e.photos[0]).then((u) => u && thumb.replaceChildren(h('img', { src: u, alt: '' })));
    list.append(h('button', { class: 'trow', 'data-testid': `entry-${e.kind}`, onclick: () => go('form', { kind: e.kind, id: e.id, day }) },
      thumb,
      h('div', { class: 'tbody' },
        h('div', { class: 'tmeta' }, `${L.fmtTime(e.occurred_at)} · ${L.KINDS[e.kind].label}`),
        h('div', { class: 'ttext' }, L.summary(e, { habits: habitsById })))));
  }
  root.append(h('h2', {}, 'Log'), list);
  // A quiet count of what isn't backed up yet: there when you look, never in the way.
  root.append(h('footer', {}, h('button', { class: 'btn ghost', 'data-testid': 'settings', onclick: () => go('settings') }, '⚙ Settings & export'),
    pending.length ? h('button', { class: 'reminder', 'data-testid': 'backup-reminder', onclick: () => go('settings') },
      `${andJoin(pending)} not backed up`) : null));
}

// ---------- FORM ----------
async function lastMorningBefore(day) {
  for (let i = 1; i <= 7; i++) {
    const m = (await db.entriesForDay(L.addDays(day, -i))).find((e) => e.kind === 'morning');
    if (m) return m;
  }
  return null;
}

async function downscale(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, L.PHOTO_MAX_PX / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85))) || file;
  } catch {
    return file;   // keep the original rather than lose the photo
  }
}

async function renderForm(root, st) {
  const kind = st.kind;
  const K = L.KINDS[kind];
  const existing = st.id ? await db.getEntry(st.id) : null;
  if (st.id && !existing) {
    root.append(h('header', { class: 'formhead' }, h('button', { class: 'nav', 'aria-label': 'Back', 'data-testid': 'back', onclick: () => history.back() }, '‹'), h('h1', {}, K.label)),
      h('p', { class: 'empty' }, 'This entry no longer exists.'));
    await db.deleteDraft(`edit:${st.id}`);
    return {};
  }
  const key = existing ? `edit:${existing.id}` : `new:${kind}`;
  const draft = await db.getDraft(key);
  const day = draft?.day ?? existing?.day ?? st.day ?? state.day;

  // Baseline = the form as it would open with no unsaved changes.
  let baseVals = existing ? L.fieldsToForm(kind, existing.fields) : {};
  if (!existing) {
    for (const f of L.SCHEMA[kind]) if (f.def !== undefined) baseVals[f.k] = f.def;
    if (kind === 'morning') {
      const prev = await lastMorningBefore(day);
      if (prev) for (const k of ['bed_time', 'wake_time']) if (prev.fields[k]) baseVals[k] = prev.fields[k];
    }
  }
  const baseWhen = L.toLocalInput(existing ? new Date(existing.occurred_at) : L.defaultTime(kind, day, now()));
  const basePhotos = existing ? [...existing.photos] : [];
  const baseline = L.snapshot({ vals: baseVals, when: baseWhen, photoIds: basePhotos });

  // Working state (restored from a draft if there is one).
  let vals = draft ? draft.vals : structuredClone(baseVals);
  let photoIds = draft ? [...draft.photoIds] : [...basePhotos];
  const pending = new Map((draft?.pending || []).map((p) => [p.id, p.blob]));  // new, unsaved photos
  const removed = new Set(draft?.removed || []);                               // saved photos to delete on save
  let finished = false;    // set once saved/discarded/deleted, so leaving doesn't re-save a draft

  const sameDay = await db.entriesForDay(day);
  const allHabits = await db.allHabits();
  const today = L.logicalDay(now());
  const ctx = {
    isWaistDay: L.isWaistDay(day) || vals.waist != null,
    morningPlan: kind === 'evening'
      ? (sameDay.find((e) => e.kind === 'morning')?.fields.plan || []).filter((p) => p !== 'rest') : [],
  };

  // --- drafts: saved shortly after every change, and immediately when the app is hidden ---
  const whenInput = h('input', { type: 'datetime-local', 'data-testid': 'when', 'aria-label': 'When',
    value: draft?.when ?? baseWhen, oninput: () => changed() });
  const isDirty = () => L.snapshot({ vals, when: whenInput.value, photoIds }) !== baseline;
  let timer = null;
  async function persistDraft() {
    clearTimeout(timer);
    if (finished) return;
    if (!isDirty()) return db.deleteDraft(key);
    return db.putDraft({ key, kind, id: existing?.id ?? null, day, vals, when: whenInput.value, photoIds,
      pending: [...pending].map(([id, blob]) => ({ id, blob })), removed: [...removed], saved_at: now().toISOString() });
  }
  function changed() { clearTimeout(timer); timer = setTimeout(persistDraft, 300); }
  const onHide = () => { if (document.visibilityState === 'hidden') persistDraft(); };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', persistDraft);

  // --- field widgets ---
  function photosField() {
    const grid = h('div', { class: 'photos' });
    let drawSeq = 0;
    async function draw() {
      const my = ++drawSeq;
      const items = [];
      for (const pid of photoIds) {
        const src = pending.has(pid) ? mkUrl(pending.get(pid)) : await photoUrl(pid);
        items.push(h('div', { class: 'thumb' }, h('img', { src: src || '', alt: '' }),
          h('button', { type: 'button', class: 'x', 'aria-label': 'Remove photo', 'data-testid': 'remove-photo', onclick: async () => {
            if (!(await dialog({ title: 'Remove this photo?', ok: 'Remove', cancel: 'Keep', danger: true }))) return;
            photoIds = photoIds.filter((x) => x !== pid);
            if (pending.has(pid)) pending.delete(pid); else removed.add(pid);
            draw();
            changed();
          } }, '✕')));
      }
      if (my === drawSeq) grid.replaceChildren(...items);
    }
    const picker = (useCamera) => {
      const input = h('input', {
        type: 'file', accept: 'image/*', hidden: true, multiple: !useCamera, 'data-testid': useCamera ? 'camera-input' : 'gallery-input',
        onchange: async (e) => {
          if (useCamera) {
            // A photo taken here exists nowhere else: keep the full-size original in Downloads too.
            for (const file of e.target.files) {
              try { download(file, L.photoFilename(now(), file.type)); } catch { /* the entry still gets the photo */ }
            }
          }
          for (const file of e.target.files) {
            const pid = L.newId();
            pending.set(pid, await downscale(file));
            photoIds.push(pid);
          }
          e.target.value = '';
          draw();
          changed();
        },
      });
      if (useCamera) input.setAttribute('capture', 'environment');
      return h('label', { class: 'btn' }, useCamera ? '📷 Camera' : '🖼 Gallery', input);
    };
    draw();
    return [grid, h('div', { class: 'row' }, picker(true), picker(false))];
  }

  function widget(f) {
    switch (f.t) {
      case 'number':   // kept as text so dictated or mistyped input is never silently dropped
        return h('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', 'aria-label': L.shortLabel(f),
          value: vals[f.k] ?? '', oninput: (e) => { vals[f.k] = e.target.value; changed(); } });
      case 'time':
        return h('input', { type: 'time', 'aria-label': L.shortLabel(f), value: vals[f.k] ?? '',
          oninput: (e) => { vals[f.k] = e.target.value || undefined; changed(); } });
      case 'text': {
        const ta = h('textarea', { rows: 3, placeholder: L.TEXT_HINT, 'aria-label': L.shortLabel(f), value: vals[f.k] ?? '',
          oninput: (e) => { vals[f.k] = e.target.value; grow(); changed(); } });
        const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
        root.addEventListener('shown', grow);
        return ta;
      }
      case 'scale': {
        const btns = [];
        const paint = () => btns.forEach((b, i) => { b.classList.toggle('on', vals[f.k] === i + 1); b.setAttribute('aria-pressed', vals[f.k] === i + 1); });
        for (let i = 1; i <= f.n; i++) {
          btns.push(h('button', { type: 'button', class: 'pill', onclick: () => {
            vals[f.k] = vals[f.k] === i ? undefined : i;   // tap again to clear
            paint(); changed();
          } }, i));
        }
        paint();
        return h('div', {}, h('div', { class: `scale n${f.n}` }, btns),
          f.lo ? h('div', { class: 'scalelabels' }, h('span', {}, `1 = ${f.lo}`), h('span', {}, `${f.n} = ${f.hi}`)) : null);
      }
      case 'chips': {
        const isOn = (o) => (f.multi ? (vals[f.k] || []).includes(o) : vals[f.k] === o);
        const btns = f.opts.map((o) => h('button', { type: 'button', class: 'pill', onclick: () => {
          if (f.multi) {
            const cur = new Set(vals[f.k] || []);
            cur.has(o) ? cur.delete(o) : cur.add(o);
            vals[f.k] = f.opts.filter((x) => cur.has(x));   // keep a stable order
          } else {
            vals[f.k] = vals[f.k] === o ? undefined : o;
          }
          paint(); changed();
        } }, o));
        const paint = () => btns.forEach((b, i) => { b.classList.toggle('on', isOn(f.opts[i])); b.setAttribute('aria-pressed', isOn(f.opts[i])); });
        paint();
        return h('div', { class: 'chips' }, btns);
      }
      case 'stepper': {
        const out = h('span', { class: 'stepval', 'aria-live': 'polite' });
        const paint = () => { out.textContent = vals[f.k] ?? 0; };
        const bump = (d) => { vals[f.k] = Math.min(f.max ?? 99, Math.max(0, (vals[f.k] ?? 0) + d)); paint(); changed(); };
        paint();
        return h('div', { class: 'stepper' },
          h('button', { type: 'button', class: 'pill', 'aria-label': `Decrease ${L.shortLabel(f)}`, onclick: () => bump(-1) }, '−'), out,
          h('button', { type: 'button', class: 'pill', 'aria-label': `Increase ${L.shortLabel(f)}`, onclick: () => bump(1) }, '+'));
      }
      case 'photos':
        return photosField();
      case 'habit': {   // the active habits, plus this entry's own even if it has been retired
        const opts = L.activeHabits(allHabits, day, today);
        const own = allHabits.find((x) => x.id === vals[f.k]);
        if (own && !opts.includes(own)) opts.unshift(own);
        const btns = opts.map((o) => h('button', { type: 'button', class: 'pill', onclick: () => {
          vals[f.k] = o.id; paint(); changed();
        } }, o.short));
        const paint = () => btns.forEach((b, i) => { b.classList.toggle('on', vals[f.k] === opts[i].id); b.setAttribute('aria-pressed', vals[f.k] === opts[i].id); });
        paint();
        return h('div', { class: 'chips' }, btns);
      }
    }
  }

  // --- actions ---
  let saving = false;
  async function save() {
    if (saving) return;                 // double-tap guard
    saving = true;
    saveBtn.disabled = true;
    try {
      const occurred = new Date(whenInput.value);
      const sameDayEntries = Number.isNaN(occurred.getTime()) ? [] : await db.entriesForDay(L.logicalDay(occurred));
      const { fields, errors, warnings } = L.validate({ kind, vals, photoIds, occurred, now: now(), sameDayEntries, id: existing?.id });
      if (errors.length) { await dialog({ title: "Can't save yet", message: errors, ok: 'OK', cancel: null }); return; }
      if (warnings.length && !(await dialog({ title: 'Double-check', message: warnings, ok: 'Save anyway', cancel: 'Go back' }))) return;
      const entry = L.buildEntry({ existing, kind, fields, photoIds, occurred, now: now() });
      const newPhotos = [...pending].filter(([id]) => photoIds.includes(id))
        .map(([id, blob]) => ({ id, blob, type: blob.type || 'image/jpeg', created_at: now().toISOString() }));
      await db.saveEntry(entry, { newPhotos, removedPhotoIds: [...removed] });
      finished = true;
      await db.deleteDraft(key);
      state.day = entry.day;
      state.followToday = entry.day === L.logicalDay(now());
      toast('Saved');
      history.back();
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  }

  async function cancel() {
    if (isDirty() && !(await dialog({ title: 'Discard changes?', message: 'What you entered on this screen will be lost.',
      ok: 'Discard', cancel: 'Keep editing', danger: true }))) return;
    finished = true;
    await db.deleteDraft(key);
    history.back();
  }

  async function remove() {
    if (!(await dialog({ title: `Delete this ${K.label.toLowerCase()} entry?`,
      message: existing.photos.length ? 'Its photos will be deleted too. This can’t be undone.' : 'This can’t be undone.',
      ok: 'Delete', cancel: 'Keep', danger: true }))) return;
    await db.deleteEntry(existing);
    finished = true;
    await db.deleteDraft(key);
    toast('Deleted');
    history.back();
  }

  // --- layout ---
  root.append(h('header', { class: 'formhead' },
    h('button', { class: 'nav', 'aria-label': 'Back (keeps your changes)', 'data-testid': 'back', onclick: () => history.back() }, '‹'),
    h('h1', {}, `${K.icon} ${K.label}${existing ? ' (edit)' : ''}`)));

  if (draft) {
    root.append(h('div', { class: 'banner draft', 'data-testid': 'draft-restored' },
      h('span', {}, `Restored unsaved changes from ${L.fmtTime(draft.saved_at)}`),
      h('button', { class: 'btn small ghost', 'data-testid': 'draft-discard-here', onclick: async () => {
        if (!(await dialog({ title: 'Discard unsaved changes?', ok: 'Discard', cancel: 'Keep', danger: true }))) return;
        finished = true;
        await db.deleteDraft(key);
        show(current.st);           // reopen the same form, fresh
      } }, 'Discard')));
  }

  const form = h('div', { class: 'form' });
  for (const f of L.SCHEMA[kind]) {
    if (f.show && !f.show(ctx)) continue;
    const label = typeof f.label === 'function' ? f.label(ctx) : f.label;
    form.append(h('div', { class: 'field', 'data-testid': `field-${f.k}` }, h('div', { class: 'flabel' }, label), widget(f)));
  }
  // Evening: the day's habit counts, so a forgotten one can be logged with one tap.
  // Each + is its own entry, saved at once; the evening form itself is untouched.
  const eveningHabits = kind === 'evening' ? L.activeHabits(allHabits, day, today) : [];
  if (eveningHabits.length) {
    const counts = L.habitCounts(sameDay, day);
    form.append(h('div', { class: 'field', 'data-testid': 'field-habits' },
      h('div', { class: 'flabel' }, 'Habits today — tap + for any you forgot to log'),
      h('div', { class: 'hlist' }, eveningHabits.map((hb) => {
        let n = counts.get(hb.id) || 0;
        const out = h('span', { class: `hcount${n ? '' : ' zero'}`, 'aria-live': 'polite' }, n);
        return h('div', { class: 'hrow', 'data-testid': 'evening-habit' },
          h('span', { class: 'hname' }, hb.short), out,
          h('button', { type: 'button', class: 'pill', 'data-testid': 'habit-plus', 'aria-label': `Log another ${hb.short}`, onclick: async () => {
            await logHabit(hb, day);
            n++;
            out.textContent = n;
            out.classList.remove('zero');
          } }, '+'));
      }))));
  }
  const shortcuts = !existing && day === L.logicalDay(now())
    ? h('div', { class: 'chips' }, [['Now', 0], ['30m ago', 30], ['1h ago', 60], ['2h ago', 120], ['4h ago', 240]]
      .map(([lbl, m]) => h('button', { type: 'button', class: 'pill', onclick: () => {
        whenInput.value = L.toLocalInput(new Date(now().getTime() - m * 60e3));
        changed();
      } }, lbl)))
    : null;
  form.append(h('div', { class: 'field', 'data-testid': 'field-when' }, h('div', { class: 'flabel' }, 'When'), shortcuts, whenInput));
  root.append(form);

  const saveBtn = h('button', { class: 'btn primary', 'data-testid': 'save', onclick: save }, 'Save');
  root.append(h('div', { class: 'actions' },
    existing ? h('button', { class: 'btn danger', 'data-testid': 'delete', 'aria-label': 'Delete', onclick: remove },
      '🗑', h('span', { class: 'btn-label' }, 'Delete')) : null,
    h('button', { class: 'btn ghost', 'data-testid': 'cancel', onclick: cancel }, 'Cancel'),
    saveBtn));

  return {
    async leave() {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', persistDraft);
      if (finished) return;
      const dirty = isDirty();
      await persistDraft();
      if (dirty) toast('Unsaved changes kept — resume from the home screen');
    },
  };
}

// ---------- SETTINGS / EXPORT ----------
// Returns false if there was nothing to export (no file is written).
async function doExport(scope) {
  let r;
  try {
    r = await exportBackup({ scope, now: now() });
  } catch (err) {
    await dialog({ title: 'Export failed', message: [`${err.message}.`, 'No file was saved and nothing was marked as backed up.'], ok: 'OK', cancel: null });
    return false;
  }
  if (!r.blob) {
    toast(scope.type === 'range' ? 'Nothing logged in those days' : 'Nothing new to export');
    return false;
  }
  download(r.blob, L.exportFilename(scope, now()));
  settings.lastExport = now().toISOString();
  toast(`Exported ${plural(r.entries, 'entry', 'entries')}, ${plural(r.photos, 'photo')}`
    + (r.deleted ? `, ${plural(r.deleted, 'deletion')}` : '') + (r.habits ? `, ${plural(r.habits, 'habit change')}` : ''));
  return true;
}

// The export choice survives re-rendering Settings (e.g. after an export).
const exportChoice = { type: 'new', from: null, to: null };

async function renderSettings(root) {
  const { entries, photos } = await db.counts();
  const pending = await pendingExport();
  const notChecked = await unchecked();
  const habits = (await db.allHabits()).sort((a, b) => a.order - b.order || a.created_at.localeCompare(b.created_at));
  const persisted = await navigator.storage?.persisted?.();
  const est = await navigator.storage?.estimate?.();
  const mb = est ? (est.usage / 1e6).toFixed(1) : '?';
  const last = settings.lastExport;
  const today = L.logicalDay(now());
  exportChoice.to ??= today;
  exportChoice.from ??= L.addDays(today, -6);

  root.append(h('header', { class: 'formhead' },
    h('button', { class: 'nav', 'aria-label': 'Back', 'data-testid': 'back', onclick: () => history.back() }, '‹'),
    h('h1', {}, '⚙ Settings')));

  const fromInput = h('input', { type: 'date', 'aria-label': 'From day', 'data-testid': 'export-from', value: exportChoice.from,
    onchange: (e) => { exportChoice.from = e.target.value || null; } });
  const toInput = h('input', { type: 'date', 'aria-label': 'To day', 'data-testid': 'export-to', value: exportChoice.to,
    onchange: (e) => { exportChoice.to = e.target.value || null; } });
  const range = h('div', { class: 'row range', hidden: exportChoice.type !== 'range' },
    h('label', { class: 'datefield' }, h('span', {}, 'From'), fromInput),
    h('label', { class: 'datefield' }, h('span', {}, 'To'), toInput));
  const scopeHelp = h('p', { class: 'note' });
  const scopes = [['new', 'New'], ['range', 'Date range'], ['all', 'Everything']];
  const help = {
    new: 'Only entries added or changed since your last export.',
    range: 'Every entry logged on these days (4 am to 4 am), exported before or not.',
    all: 'All of your data, in one file.',
  };
  const scopeBtns = scopes.map(([type, label]) => h('button', { type: 'button', class: 'pill', 'data-testid': `export-scope-${type}`,
    onclick: () => { exportChoice.type = type; paintScope(); } }, label));
  const paintScope = () => {
    scopeBtns.forEach((b, i) => { b.classList.toggle('on', scopes[i][0] === exportChoice.type); b.setAttribute('aria-pressed', scopes[i][0] === exportChoice.type); });
    range.hidden = exportChoice.type !== 'range';
    scopeHelp.textContent = help[exportChoice.type];
  };
  paintScope();

  async function onExport() {
    if (exportChoice.type === 'range') {
      // Read the inputs directly: typed values may not have fired 'change' yet.
      exportChoice.from = fromInput.value || null;
      exportChoice.to = toInput.value || null;
      if (!exportChoice.from || !exportChoice.to) {
        await dialog({ title: 'Pick both dates', message: 'Choose the first and last day to export.', ok: 'OK', cancel: null });
        return;
      }
      if (exportChoice.from > exportChoice.to) {
        await dialog({ title: 'Check the dates', message: 'The start date is after the end date.', ok: 'OK', cancel: null });
        return;
      }
    }
    const scope = exportChoice.type === 'range'
      ? { type: 'range', from: exportChoice.from, to: exportChoice.to } : { type: exportChoice.type };
    if (await doExport(scope)) show(current.st);
  }

  const pendingList = pendingParts(pending);
  const pendingText = pendingList.length ? `${andJoin(pendingList)} not exported yet.` : 'Everything is exported.';

  const checkInput = h('input', { type: 'file', accept: '.zip,application/zip', multiple: true, hidden: true, 'data-testid': 'check-input',
    onchange: async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      if (!files.length) return;
      toast(`Checking ${plural(files.length, 'file')}…`);
      const r = await checkBackups(files);
      const lines = [];
      const hb = r.habits;
      const names = (hs) => hs.map((x) => x.short).join(', ');
      const allGood = !r.missing.length && !r.differ.length && !hb.missing.length && !hb.differ.length;
      if (!r.entries && !r.habitCount) lines.push('There are no entries on this phone to check.');
      else if (allGood) {
        const what = andJoin([r.entries ? plural(r.entries, 'entry', 'entries') : '', r.photos ? plural(r.photos, 'photo') : '',
          r.habitCount ? plural(r.habitCount, 'habit') : ''].filter(Boolean));
        lines.push(`All ${what} ${r.entries + r.photos + r.habitCount === 1 ? 'is' : 'are'} in these backups.`);
      } else {
        const days = (es) => L.dayRanges(es.map((x) => x.day));
        if (r.missing.length) lines.push(`${plural(r.missing.length, 'entry', 'entries')} ${r.missing.length === 1 ? 'is' : 'are'} not in these backups (${days(r.missing)}).`);
        if (r.differ.length) lines.push(`${plural(r.differ.length, 'entry', 'entries')} ${r.differ.length === 1 ? 'differs' : 'differ'} from the backup copy (${days(r.differ)}): edited since, or a photo doesn't match.`);
        if (hb.missing.length) lines.push(`${plural(hb.missing.length, 'habit')} ${hb.missing.length === 1 ? 'is' : 'are'} not in these backups (${names(hb.missing)}).`);
        if (hb.differ.length) lines.push(`${plural(hb.differ.length, 'habit')} ${hb.differ.length === 1 ? 'differs' : 'differ'} from the backup copy (${names(hb.differ)}): changed since.`);
        if (r.covered.length) lines.push(`${plural(r.covered.length, 'entry', 'entries')} ${r.covered.length === 1 ? 'is' : 'are'} safely backed up.`);
      }
      for (const err of r.errors) lines.push(`${err.name}: ${err.message}`);
      const ok = (r.entries || r.habitCount) && allGood && !r.errors.length;
      await dialog({ title: ok ? 'Backups check out' : 'Backups checked', message: lines, ok: 'OK', cancel: null });
      show(current.st);
    } });
  const nE = notChecked.entries.length;
  const nH = notChecked.habits.length;
  const checkedText = nE || nH
    ? `${andJoin([nE ? plural(nE, 'entry', 'entries') : '', nH ? plural(nH, 'habit') : ''].filter(Boolean))} ${nE + nH === 1 ? 'is' : 'are'} not in a checked backup.`
    : entries || habits.length ? 'Everything is in a checked backup.' : '';

  // --- habits ---
  const activeCount = habits.filter(L.isActiveNow).length;
  const habitRow = (hb, retired) => h('div', { class: 'habitrow', 'data-testid': retired ? 'retired-row' : 'habit-row' },
    h('div', { class: 'hinfo' }, h('strong', {}, hb.short), hb.long ? h('span', {}, hb.long) : null,
      hb.description ? h('span', { class: 'note' }, hb.description) : null),
    h('div', { class: 'hactions' },
      h('button', { class: 'btn small ghost', 'data-testid': 'habit-edit', onclick: () => go('habit', { id: hb.id }) }, 'Edit'),
      retired
        ? h('button', { class: 'btn small', 'data-testid': 'habit-reinstate', onclick: async () => {
          const err = L.reinstateError(hb, habits);
          if (err) { await dialog({ title: `Can't reinstate ${hb.short} yet`, message: err, ok: 'OK', cancel: null }); return; }
          await db.putHabit(L.reinstateHabit(hb, L.logicalDay(now()), now()));
          toast(`${hb.short} is back on the home screen`);
          show(current.st);
        } }, 'Reinstate')
        : h('button', { class: 'btn small ghost', 'data-testid': 'habit-retire', onclick: async () => {
          if (!(await dialog({ title: `Retire ${hb.short}?`, message: 'It leaves the home screen. Its history is kept, and you can reinstate it any time.',
            ok: 'Retire', cancel: 'Cancel' }))) return;
          await db.putHabit(L.retireHabit(hb, L.logicalDay(now()), now()));
          show(current.st);
        } }, 'Retire')));
  const retired = habits.filter((x) => !L.isActiveNow(x));
  const habitsField = h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Habits'),
    habits.length ? null : h('p', { class: 'note' }, 'Habits you’re working on get a button on the home screen: one tap logs one time.'),
    habits.filter(L.isActiveNow).map((x) => habitRow(x, false)),
    activeCount >= L.MAX_ACTIVE_HABITS ? h('p', { class: 'note' }, `You have ${L.MAX_ACTIVE_HABITS} active habits. Retire one to add another.`) : null,
    h('button', { class: 'btn', 'data-testid': 'add-habit', disabled: activeCount >= L.MAX_ACTIVE_HABITS, onclick: () => go('habit', {}) }, '+ Add habit'),
    retired.length ? h('div', { class: 'flabel' }, 'Retired') : null,
    retired.map((x) => habitRow(x, true)));

  const importInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, 'data-testid': 'import-input',
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (!(await dialog({ title: 'Import this backup?', message: 'Entries already on this phone with the same id will be replaced by the backup’s version, and entries the backup records as deleted are removed. Other entries are kept.',
        ok: 'Import', cancel: 'Cancel' }))) return;
      try {
        const meta = await importBackup(await file.arrayBuffer());
        toast(`Imported ${plural(meta.entries.length, 'entry', 'entries')}`);
        show(current.st);
      } catch (err) {
        await dialog({ title: 'Import failed', message: `${err.message}. Nothing was changed.`, ok: 'OK', cancel: null });
      }
    } });

  root.append(h('div', { class: 'form' },
    habitsField,

    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Backup / export'),
      h('p', { class: 'note', 'data-testid': 'counts' }, `${plural(entries, 'entry', 'entries')}, ${plural(photos, 'photo')}, ~${mb} MB. `,
        last ? `Last export ${new Date(last).toLocaleString('en-US')}.` : 'Never exported.'),
      h('p', { class: 'note', 'data-testid': 'pending' }, pendingText),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'What to export' }, scopeBtns),
      scopeHelp,
      range,
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', 'data-testid': 'export', onclick: onExport }, '⬇ Export zip'),
        h('label', { class: 'btn', 'data-testid': 'import' }, '⬆ Import zip', importInput))),

    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Check backups'),
      h('p', { class: 'note' }, 'Pick your saved export zips to confirm everything on this phone is in them, photos included. Nothing is imported.'),
      checkedText ? h('p', { class: 'note', 'data-testid': 'checked' }, checkedText) : null,
      h('label', { class: 'btn', 'data-testid': 'check' }, '✓ Check backups', checkInput)),

    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Storage'),
      h('p', { class: 'note' }, persisted
        ? '✓ Chrome has agreed to keep this data. (Clearing site data for this app would still erase it — export regularly.)'
        : 'Chrome may clear this data if the phone runs low on space. Installing the app to your home screen usually lets it be kept.'),
      persisted ? null : h('button', { class: 'btn', onclick: async () => {
        const ok = await navigator.storage?.persist?.();
        toast(ok ? 'Storage will be kept' : 'Chrome declined — install to home screen and try again');
        show(current.st);
      } }, 'Ask Chrome to keep data')),

    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Danger zone'),
      h('button', { class: 'btn danger', 'data-testid': 'delete-all', onclick: async () => {
        const message = [`${andJoin([plural(entries, 'entry', 'entries'), plural(photos, 'photo'), habits.length ? plural(habits.length, 'habit') : ''].filter(Boolean))} will be erased from this phone.`];
        if (nE) {
          message.push(`${plural(nE, 'entry', 'entries')} (${L.dayRanges(notChecked.entries.map((x) => x.day))}) ${nE === 1 ? "isn't" : "aren't"} in a checked backup and would be gone for good.`);
        }
        if (nH) {
          message.push(`${plural(nH, 'habit')} (${notChecked.habits.map((x) => x.short).join(', ')}) ${nH === 1 ? "isn't" : "aren't"} in a checked backup and would be gone for good.`);
        }
        if (nE || nH) message.push('Use Check backups first to confirm your zips have everything.');
        else if (entries || habits.length) message.push('Everything is in a checked backup.');
        if (!(await dialog({ title: 'Delete ALL data?', message, ok: nE || nH ? 'Delete anyway' : 'Continue', cancel: 'Cancel', danger: true }))) return;
        if (!(await dialog({ title: 'Are you sure?', message: 'This cannot be undone. Export first if unsure.',
          ok: 'Delete everything', cancel: 'Cancel', danger: true, requireText: 'DELETE' }))) return;
        await db.clearAll();
        toast('All data deleted');
        show(current.st);
      } }, 'Delete all data')),

    h('p', { class: 'note' }, `${L.APP_NAME} makes no network requests. Data lives only on this phone until you export it.`),
  ));
}

// ---------- HABIT (add / edit) ----------
async function renderHabitForm(root, st) {
  const habits = await db.allHabits();
  const existing = st.id ? habits.find((x) => x.id === st.id) : null;
  root.append(h('header', { class: 'formhead' },
    h('button', { class: 'nav', 'aria-label': 'Back', 'data-testid': 'back', onclick: () => history.back() }, '‹'),
    h('h1', {}, existing ? `Edit ${existing.short}` : 'New habit')));
  if (st.id && !existing) { root.append(h('p', { class: 'empty' }, 'This habit no longer exists.')); return {}; }

  const base = { short: existing?.short ?? '', long: existing?.long ?? '', description: existing?.description ?? '' };
  const short = h('input', { type: 'text', maxLength: L.HABIT_SHORT_MAX, autocomplete: 'off', 'data-testid': 'habit-short',
    'aria-label': 'Short name', value: base.short });
  const long = h('input', { type: 'text', autocomplete: 'off', 'data-testid': 'habit-long', 'aria-label': 'Long name', value: base.long });
  const desc = h('textarea', { rows: 3, 'data-testid': 'habit-desc', 'aria-label': 'Description', placeholder: 'What counts as doing it?', value: base.description });
  const vals = () => ({ short: short.value, long: long.value, description: desc.value });
  const dirty = () => JSON.stringify(vals()) !== JSON.stringify(base);

  root.append(h('div', { class: 'form' },
    h('div', { class: 'field' }, h('div', { class: 'flabel' }, `Short name — on the button (up to ${L.HABIT_SHORT_MAX} characters)`), short),
    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Long name (optional)'), long),
    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Description (optional)'), desc)));

  let saving = false;
  const saveBtn = h('button', { class: 'btn primary', 'data-testid': 'save', onclick: async () => {
    if (saving) return;
    saving = true;
    try {
      const errors = L.validateHabit({ values: vals(), habits, id: existing?.id ?? null });
      if (errors.length) { await dialog({ title: "Can't save yet", message: errors, ok: 'OK', cancel: null }); return; }
      const order = Math.max(-1, ...habits.map((x) => x.order)) + 1;
      await db.putHabit(existing ? L.editHabit(existing, vals(), now())
        : L.newHabit({ ...vals(), day: L.logicalDay(now()), now: now(), order }));
      toast('Habit saved');
      history.back();
    } finally { saving = false; }
  } }, 'Save');
  root.append(h('div', { class: 'actions' },
    h('button', { class: 'btn ghost', 'data-testid': 'cancel', onclick: async () => {
      if (dirty() && !(await dialog({ title: 'Discard changes?', message: 'What you entered on this screen will be lost.',
        ok: 'Discard', cancel: 'Keep editing', danger: true }))) return;
      history.back();
    } }, 'Cancel'),
    saveBtn));
  root.addEventListener('shown', () => { if (!existing) short.focus(); });
  return {};
}

// ---------- boot ----------
// If the page was reloaded (or the OS killed and restored it) mid-form,
// history.state still describes that form, and its draft is restored.
const initial = history.state?.view ? history.state : { view: 'home' };
if (!history.state?.view) history.replaceState(initial, '');
if (initial.day) state.day = initial.day;
show(initial);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
navigator.storage?.persisted?.().then((p) => { if (!p) navigator.storage.persist?.(); });
