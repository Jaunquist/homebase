/* Homebase front end (app.js), Phase 2.5 (streamlined tabs, one-tap done, email, list ordering) */
'use strict';

/* ================= Config comes from config.js ================= */
const CONFIG = window.HB_CONFIG || {};

/* ================= Constants ================= */
const TYPES = {
  upkeep: { label: 'Upkeep', plural: 'Upkeep', hint: 'Aircon cleaning, grease trap, deep clean' },
  bill: { label: 'Bill', plural: 'Bills', hint: 'Condo dues, electricity, internet' },
  event: { label: 'Event', plural: 'Events', hint: 'Birthdays, anniversaries, family dates' },
  task: { label: 'Task', plural: 'Tasks', hint: 'Anything else with a date' },
};
const FREQ = { weekly: ['week', 'weeks'], monthly: ['month', 'months'], quarterly: ['quarter', 'quarters'], yearly: ['year', 'years'] };
const EVENT_HORIZON_DAYS = 30;   // events show in Upcoming only when this close
const REQUEST_TIMEOUT_MS = 45000;
const LOCAL_DATA_KEY = 'hb_data';
const QUEUE_KEY = 'hb_queue';
const SESSION_KEY = 'hb_session';
const BAD_REPLY_KEY = 'hb_bad_reply';
const UNKNOWN_OUTCOME = new Set(['NETWORK', 'TIMEOUT', 'BAD_REPLY']);
const ICON = {
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  dots: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" class="fill"/><circle cx="12" cy="12" r="1.6" class="fill"/><circle cx="19" cy="12" r="1.6" class="fill"/></svg>',
  grip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14M5 12h14M5 16h14"/></svg>',
  help: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.4"/><circle cx="12" cy="16.8" r="1" class="fill"/></svg>',
};

/* ================= State ================= */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage full or unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } },
};

const S = {
  token: null,
  claims: null,
  data: null,           // what the screen shows: server data plus changes still being saved
  server: null,         // the last data confirmed by the server
  queue: [],            // changes waiting to be saved, in order
  badReply: null,       // last reply the app couldn't read (diagnostics)
  fromLocal: false,     // true while showing the saved copy, before the server replies
  syncedAt: 0,          // when the server last confirmed the data
  timing: null,         // last request timing, shown in More > Account
  tab: 'home',
  homeView: store.get('hb_view') === 'month' ? 'month' : 'list',
  who: store.get('hb_who') === 'mine' ? 'mine' : 'all',
  typeFilter: 'all',
  cal: { cursor: null, selected: null },
  bills: { period: 'month', cursor: null, cats: [], billId: '', payer: '', sort: 'new' },
  older: [],            // payments older than the server sends by default, loaded on request
  olderFrom: '',        // how far back those go
  list: { id: store.get('hb_list') || '', store: '', sort: store.get('hb_list_sort') || 'store' },
  recentAll: false,
  busy: 0,
  hashOpened: false,
};

/* ================= Small helpers ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const clone = (o) => JSON.parse(JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function rid(prefix) {
  const hex = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()) + Date.now()).replace(/[^a-f0-9]/gi, '');
  return prefix + hex.slice(0, 16).padEnd(16, '0');
}
function nowIso() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${today()}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const toD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromD = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const addDays = (s, n) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return fromD(d); };
const diffDays = (a, b) => Math.round((toD(b) - toD(a)) / 864e5);
const monthStart = (s) => s.slice(0, 8) + '01';
const monthEnd = (s) => { const [y, m] = s.split('-').map(Number); return fromD(new Date(Date.UTC(y, m, 0))); };
const addMonths = (s, n) => { const [y, m] = s.split('-').map(Number); return fromD(new Date(Date.UTC(y, m - 1 + n, 1))); };
const weekStart = (s) => addDays(s, -toD(s).getUTCDay()); // Sunday

function clampMD(y, md) {
  const [m, d] = md.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(Math.min(d, last))}`;
}

function nextFixed(s, freq, interval, anchorDay) {
  const n = Math.max(1, Number(interval) || 1);
  if (freq === 'weekly') return addDays(s, 7 * n);
  const months = freq === 'quarterly' ? 3 * n : freq === 'yearly' ? 12 * n : n;
  const [y0, m0, d0] = s.split('-').map(Number);
  const total = (m0 - 1) + months;
  const y = y0 + Math.floor(total / 12);
  const m = total % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${pad(m + 1)}-${pad(Math.min(Number(anchorDay) || d0, last))}`;
}

const fmt = (s, o) => toD(s).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
const fmtShort = (s) => fmt(s, { month: 'short', day: 'numeric' });
const fmtLong = (s) => fmt(s, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}${m ? ':' + pad(m) : ''}${h >= 12 ? 'pm' : 'am'}`;
}
function fmtClock(ms) {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
function peso(n) {
  const v = Number(n) || 0;
  const dec = Math.round(v * 100) % 100 ? 2 : 0;
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: dec, maximumFractionDigits: dec }).format(v);
}
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
function rel(s) {
  const d = diffDays(today(), s);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d < 0) return `${-d} day${d === -1 ? '' : 's'} overdue`;
  if (d < 7) return fmt(s, { weekday: 'long' });
  return `In ${d} days`;
}

/* ================= Data accessors ================= */
const me = () => S.data.me.email;
const isAdmin = () => S.data.me.role === 'admin';
const itemById = (id) => S.data.items.find((i) => i.id === id);
const assignees = (i) => String(i.assignees || '').split(',').filter(Boolean);
const activeUsers = () => S.data.users.filter((u) => u.status !== 'removed')
  .sort((a, b) => displayName(a.email).localeCompare(displayName(b.email)));

function displayName(email) {
  if (email === 'calendar') return 'Google Calendar';
  const u = S.data.users.find((x) => x.email === email);
  return (u && u.name) || String(email).split('@')[0];
}
function initials(email) {
  const n = displayName(email).trim();
  const parts = n.split(/\s+/);
  return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
function avatar(email) {
  let h = 0;
  for (const c of email) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `<span class="av av-${h % 5}" title="${esc(displayName(email))}">${esc(initials(email))}</span>`;
}
function canComplete(i) {
  if (i.type === 'event' || i.status !== 'active') return false;
  const a = assignees(i);
  return isAdmin() || !a.length || a.includes(me());
}

/** Where an item currently sits on the timeline, and what to say about it. */
function view(i) {
  const t = today();
  if (i.type === 'event') {
    let date = clampMD(Number(t.slice(0, 4)), i.eventDate.slice(5));
    if (date < t) date = clampMD(Number(t.slice(0, 4)) + 1, i.eventDate.slice(5));
    return { date, time: '', stage: '', note: eventNote(i, date) };
  }
  if (i.flow === 'two' && i.stage === 'booked' && i.apptDate) {
    return { date: i.apptDate, time: i.apptTime, stage: 'booked', note: `Booked${i.vendorName ? ' with ' + i.vendorName : ''}` };
  }
  if (i.flow === 'two') {
    return { date: addDays(i.dueDate, -(Number(i.leadDays) || 0)), time: '', stage: 'to_book', note: `Book the vendor. Service due ${fmtShort(i.dueDate)}` };
  }
  return { date: i.dueDate, time: i.dueTime, stage: '', note: '' };
}

function eventNote(i, date) {
  if (i.showYears !== 'yes') return '';
  const n = Number(date.slice(0, 4)) - Number(i.eventDate.slice(0, 4));
  if (n <= 0) return '';
  if (i.eventKind === 'birthday') return `Turns ${n}`;
  if (i.eventKind === 'anniversary') return `${ordinal(n)} anniversary`;
  return `${n} year${n === 1 ? '' : 's'}`;
}

function describeRecur(i) {
  if (i.type === 'event') return 'Every year';
  if (i.recurMode === 'fixed') {
    const n = Number(i.interval) || 1;
    const unit = FREQ[i.freq] || FREQ.monthly;
    return `Every ${n > 1 ? n + ' ' + unit[1] : unit[0]}, counted from the due date`;
  }
  if (i.recurMode === 'after') return `${i.afterDays} days after it's done`;
  return "Doesn't repeat";
}

function filteredItems() {
  let items = S.data.items.filter((i) => i.status === 'active');
  if (S.who === 'mine') items = items.filter((i) => assignees(i).includes(me()));
  if (S.typeFilter !== 'all') items = items.filter((i) => i.type === S.typeFilter);
  return items;
}

/** Every date an item lands on within [start, end]. Later schedule dates are marked as projected. */
function occurrences(i, start, end) {
  const out = [];
  if (i.type === 'event') {
    for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
      const d = clampMD(y, i.eventDate.slice(5));
      if (d >= start && d <= end && d >= i.eventDate) out.push({ item: i, date: d, time: '', note: eventNote(i, d) });
    }
    return out;
  }
  const v = view(i);
  if (v.date >= start && v.date <= end) out.push({ item: i, ...v });
  if (i.recurMode === 'fixed' && i.flow !== 'two') {
    let d = i.dueDate;
    for (let k = 0; k < 500; k++) {
      d = nextFixed(d, i.freq, i.interval, i.anchorDay);
      if (d > end) break;
      if (d >= start) out.push({ item: i, date: d, time: i.dueTime, note: '', projected: true });
    }
  }
  return out;
}

function occMap(start, end, withDone) {
  const map = {};
  filteredItems().forEach((i) => occurrences(i, start, end).forEach((o) => { (map[o.date] = map[o.date] || []).push(o); }));
  if (withDone) doneOccurrences(start, end).forEach((o) => { (map[o.date] = map[o.date] || []).push(o); });
  Object.values(map).forEach((list) => list.sort((a, b) => (!!a.done - !!b.done) || sortOcc(a, b)));
  return map;
}

/** Done and paid records, shown on the date they were due (same as in Google Calendar). */
function doneOccurrences(start, end) {
  return allCompletions()
    .filter((c) => c.kind === 'done' && c.dueDate && c.dueDate >= start && c.dueDate <= end)
    .map((c) => {
      const live = itemById(c.itemId);
      const item = live || { id: '', type: c.type, title: c.itemTitle, assignees: '' };
      return { item, date: c.dueDate, time: '', note: '', done: c, gone: !live };
    })
    .filter((o) => (S.typeFilter === 'all' || o.item.type === S.typeFilter)
      && (S.who !== 'mine' || assignees(o.item).includes(me()) || o.done.by === me() || o.done.paidBy === me()));
}
/** Recent records from the server plus any older ones loaded on request. */
function allCompletions() {
  if (!S.older.length) return S.data.completions;
  const seen = new Set(S.data.completions.map((c) => c.id));
  return S.data.completions.concat(S.older.filter((c) => !seen.has(c.id)));
}

function sortOcc(a, b) {
  return a.date.localeCompare(b.date) || (a.time || '99').localeCompare(b.time || '99') || a.item.title.localeCompare(b.item.title);
}

/* ================= Saved copy on this device ================= */
function saveLocal(d) {
  store.set(LOCAL_DATA_KEY, JSON.stringify({ email: d.me.email, savedAt: Date.now(), data: d }));
}
function loadLocal(email) {
  try {
    const j = JSON.parse(store.get(LOCAL_DATA_KEY) || 'null');
    if (j && j.data && email && j.email === String(email).toLowerCase()) return j;
  } catch (e) { /* ignore a corrupt copy */ }
  return null;
}
function persistQueue() {
  if (S.queue.length) store.set(QUEUE_KEY, JSON.stringify({ email: S.claims ? String(S.claims.email).toLowerCase() : '', ops: S.queue }));
  else store.del(QUEUE_KEY);
}
function loadQueue(email) {
  try {
    const j = JSON.parse(store.get(QUEUE_KEY) || 'null');
    if (j && Array.isArray(j.ops) && email && j.email === String(email).toLowerCase()) return j.ops;
  } catch (e) { /* ignore */ }
  return [];
}

/* ================= API ================= */
/** A Homebase session ("hb1.<payload>.<sig>") carries its email and expiry in readable form. */
function readSession(tok) {
  try {
    const b = String(tok).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const p = JSON.parse(decodeURIComponent(escape(atob(b))));
    return p && p.e && p.x ? { email: String(p.e).toLowerCase(), exp: Number(p.x) } : null;
  } catch (e) { return null; }
}
function adoptSession(tok) {
  const c = readSession(tok);
  if (!c) return;
  S.token = tok;
  S.claims = c;
  store.set(SESSION_KEY, tok);
  store.del('hb_token'); // the Google sign-in is no longer needed
}

async function api(action, payload = {}, opts = {}) {
  await ensureFreshToken();
  setBusy(1);
  const t0 = performance.now();
  try {
    const attempts = opts.retry ? 2 : 1;
    let lastErr;
    for (let n = 0; n < attempts; n++) {
      try {
        const j = await postOnce(action, payload);
        S.timing = { action, totalMs: Math.round(performance.now() - t0), server: j.ms || null };
        console.info('[Homebase]', action, S.timing);
        if (j.session) adoptSession(j.session);
        if (!j.ok) throw Object.assign(new Error(j.error || 'Something went wrong.'), { code: j.code });
        return opts.raw ? j : j.data;
      } catch (e) {
        lastErr = e;
        if (!UNKNOWN_OUTCOME.has(e.code)) throw e;
        if (n < attempts - 1) await sleep(1200);
      }
    }
    throw lastErr;
  } finally {
    setBusy(-1);
  }
}

async function postOnce(action, payload) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(CONFIG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS preflight
      body: JSON.stringify({ action, payload, token: S.token }),
      signal: ctl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === 'AbortError') throw Object.assign(new Error('Homebase took too long to respond.'), { code: 'TIMEOUT' });
    throw Object.assign(new Error("Couldn't reach Homebase. Check your connection."), { code: 'NETWORK' });
  }
  let text = '';
  try {
    text = await res.text();
  } catch (e) {
    clearTimeout(timer);
    throw Object.assign(new Error('The reply from Homebase was cut off.'), { code: 'NETWORK' });
  }
  clearTimeout(timer);
  try {
    return JSON.parse(text);
  } catch (e) {
    // Record what actually came back, so we can see where it came from.
    let host = '';
    try { host = new URL(res.url).host; } catch (e2) { host = '(unknown)'; }
    S.badReply = {
      at: Date.now(), action, status: res.status, host, redirected: res.redirected,
      snippet: text.replace(/\s+/g, ' ').slice(0, 300),
    };
    store.set(BAD_REPLY_KEY, JSON.stringify(S.badReply));
    console.warn('[Homebase] unreadable reply', S.badReply);
    throw Object.assign(new Error('Homebase sent a reply the app could not read.'), { code: 'BAD_REPLY' });
  }
}

/* ================= Local copy of the server's rules (for instant changes) ================= */
// Each function changes the data the same way the server will. Re-applying one is harmless,
// because the server's newer data may already include it.

function normalizeItem(input) {
  const c = {};
  ['id', 'type', 'title', 'notes', 'assignees', 'category', 'amount', 'recurMode', 'freq', 'interval', 'afterDays',
    'dueDate', 'dueTime', 'flow', 'leadDays', 'vendorName', 'vendorPhone', 'eventKind', 'eventDate', 'showYears']
    .forEach((k) => { if (input[k] !== undefined && input[k] !== null) c[k] = String(input[k]).trim(); });
  c.assignees = String(c.assignees || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).join(',');
  if (c.type === 'event') {
    c.recurMode = 'yearly'; c.dueDate = ''; c.flow = '';
  } else {
    if (!['none', 'fixed', 'after'].includes(c.recurMode)) c.recurMode = 'none';
    if (c.recurMode === 'fixed') {
      if (!FREQ[c.freq]) c.freq = 'monthly';
      if (!(Number(c.interval) >= 1)) c.interval = '1';
    }
    if (c.type !== 'upkeep' || c.flow !== 'two') c.flow = c.type === 'upkeep' ? 'one' : '';
    if (c.amount && isNaN(Number(c.amount))) c.amount = '';
  }
  return c;
}

/** Bills default to their usual amount; upkeep and tasks log money only when an amount is entered. */
function paidAmount(it, p) {
  const given = p.amount !== undefined && p.amount !== null && String(p.amount).trim() !== '';
  if (given) return String(p.amount).trim();
  return it.type === 'bill' && p.useUsual !== false ? String(it.amount || '') : '';
}
const DEFAULT_SPEND_CAT = { upkeep: 'Household services', task: 'Other', bill: 'Other' };
function spendCategory(it) { return it.category || DEFAULT_SPEND_CAT[it.type] || 'Other'; }

function snapshot(it) {
  return JSON.stringify({ dueDate: it.dueDate, stage: it.stage, apptDate: it.apptDate, apptTime: it.apptTime, status: it.status });
}

function advanceLocal(it, fromDate, by) {
  if (it.recurMode === 'fixed') it.dueDate = nextFixed(it.dueDate, it.freq, it.interval, it.anchorDay);
  else if (it.recurMode === 'after') it.dueDate = addDays(fromDate, Number(it.afterDays) || 1);
  else it.status = 'done';
  if (it.flow === 'two') { it.stage = 'to_book'; it.apptDate = ''; it.apptTime = ''; }
  it.updatedBy = by; it.updatedAt = nowIso();
}

const APPLY = {
  saveItem(d, p, by) {
    const c = normalizeItem(p.item);
    const cur = d.items.find((i) => i.id === c.id);
    const now = nowIso();
    if (cur) {
      const oldDue = cur.dueDate;
      Object.assign(cur, c, { updatedBy: by, updatedAt: now });
      if (cur.recurMode === 'fixed' && (oldDue !== cur.dueDate || !cur.anchorDay)) cur.anchorDay = String(Number(cur.dueDate.slice(8, 10)));
      if (cur.flow !== 'two') { cur.stage = ''; cur.apptDate = ''; cur.apptTime = ''; }
      else if (!cur.stage) cur.stage = 'to_book';
    } else {
      d.items.push(Object.assign(c, {
        status: 'active', stage: c.flow === 'two' ? 'to_book' : '', apptDate: '', apptTime: '',
        anchorDay: c.recurMode === 'fixed' ? String(Number(c.dueDate.slice(8, 10))) : '',
        createdBy: by, createdAt: now, updatedBy: by, updatedAt: now,
      }));
    }
  },
  archiveItem(d, p, by) { const it = d.items.find((i) => i.id === p.id); if (it) Object.assign(it, { status: 'archived', updatedBy: by, updatedAt: nowIso() }); },
  restoreItem(d, p, by) { const it = d.items.find((i) => i.id === p.id); if (it) Object.assign(it, { status: 'active', updatedBy: by, updatedAt: nowIso() }); },
  deleteItem(d, p) { d.items = d.items.filter((i) => i.id !== p.id); },
  complete(d, p, by) {
    if (d.completions.some((c) => c.id === p.cid)) return;
    const it = d.items.find((i) => i.id === p.id);
    if (!it || it.status !== 'active' || it.type === 'event') return;
    const doneDate = p.doneDate || today();
    const amount = paidAmount(it, p);
    d.completions.push({
      id: p.cid, itemId: it.id, itemTitle: it.title, type: it.type, category: amount !== '' ? spendCategory(it) : '', kind: 'done',
      dueDate: it.stage === 'booked' && it.apptDate ? it.apptDate : it.dueDate, doneDate, amount,
      paidBy: amount !== '' ? String(p.paidBy || by).toLowerCase() : '', note: p.note || '', by, at: nowIso(), prev: snapshot(it),
    });
    advanceLocal(it, doneDate, by);
  },
  bulkComplete(d, p, by) { (p.items || []).forEach((x) => APPLY.complete(d, { id: x.id, cid: x.cid }, by)); },
  skip(d, p, by) {
    if (d.completions.some((c) => c.id === p.cid)) return;
    const it = d.items.find((i) => i.id === p.id);
    if (!it || it.status !== 'active' || it.recurMode === 'none') return;
    d.completions.push({
      id: p.cid, itemId: it.id, itemTitle: it.title, type: it.type, category: it.type === 'bill' ? it.category : '',
      kind: 'skipped', dueDate: it.dueDate, doneDate: today(), amount: '', paidBy: '', note: '', by, at: nowIso(), prev: snapshot(it),
    });
    advanceLocal(it, it.dueDate, by);
  },
  book(d, p, by) { const it = d.items.find((i) => i.id === p.id); if (it) Object.assign(it, { stage: 'booked', apptDate: p.apptDate, apptTime: p.apptTime || '', updatedBy: by, updatedAt: nowIso() }); },
  unbook(d, p, by) { const it = d.items.find((i) => i.id === p.id); if (it) Object.assign(it, { stage: 'to_book', apptDate: '', apptTime: '', updatedBy: by, updatedAt: nowIso() }); },
  deleteCompletion(d, p) { d.completions = d.completions.filter((c) => c.id !== p.id); },
  undoCompletion(d, p, by) {
    const c = d.completions.find((x) => x.id === p.id);
    if (!c) return;
    const it = d.items.find((i) => i.id === c.itemId);
    let prev = null;
    try { prev = c.prev ? JSON.parse(c.prev) : null; } catch (e) { prev = null; }
    if (it && prev) {
      ['dueDate', 'stage', 'apptDate', 'apptTime', 'status'].forEach((k) => { if (prev[k] !== undefined) it[k] = prev[k]; });
      it.updatedBy = by; it.updatedAt = nowIso();
    }
    d.completions = d.completions.filter((x) => x.id !== p.id);
  },
  saveCategories(d, p) { d.categories = p.categories.slice(); },
  saveList(d, p, by) {
    d.lists = d.lists || [];
    const l = d.lists.find((x) => x.id === p.id);
    if (l) l.name = p.name;
    else d.lists.push({ id: p.id, name: p.name, status: 'active', createdBy: by, createdAt: nowIso(), updatedAt: nowIso() });
  },
  deleteList(d, p) { d.lists = (d.lists || []).filter((x) => x.id !== p.id); },
  addListItems(d, p, by) {
    d.listItems = d.listItems || [];
    d.listMemory = d.listMemory || {};
    (p.items || []).forEach((x) => {
      if (d.listItems.some((y) => y.id === x.id)) return;
      const same = d.listItems.find((y) => y.listId === x.listId && y.name.toLowerCase() === x.name.toLowerCase());
      if (same) Object.assign(same, { checked: '', checkedBy: '', checkedAt: '', store: x.store || same.store, qty: x.qty || same.qty });
      else d.listItems.push({ id: x.id, listId: x.listId, name: x.name, store: x.store || '', qty: x.qty || '', checked: '', checkedBy: '', checkedAt: '', status: 'active', pos: String(x.pos || Date.now()), createdBy: by, createdAt: nowIso(), updatedAt: nowIso() });
      const mem = d.listMemory[x.listId] = d.listMemory[x.listId] || {};
      const k = x.name.toLowerCase();
      delete mem[k];
      mem[k] = { name: x.name, store: x.store || '' };
    });
  },
  updateListItem(d, p) {
    const x = (d.listItems || []).find((y) => y.id === p.id);
    if (x) Object.assign(x, { name: p.name, store: p.store, qty: p.qty });
  },
  toggleListItem(d, p, by) {
    const x = (d.listItems || []).find((y) => y.id === p.id);
    if (x) Object.assign(x, { checked: p.checked ? 'yes' : '', checkedBy: p.checked ? by : '', checkedAt: p.checked ? nowIso() : '' });
  },
  deleteListItem(d, p) { d.listItems = (d.listItems || []).filter((y) => y.id !== p.id); },
  moveListItem(d, p) {
    const x = (d.listItems || []).find((y) => y.id === p.id);
    if (!x) return;
    if (p.store !== undefined) x.store = p.store;
    if (p.pos !== undefined) x.pos = String(p.pos);
  },
  setPrefs(d, p) {
    const u = d.users.find((x) => x.email === d.me.email);
    if (u) u.digest = p.digest;
    d.me.digest = p.digest;
  },
  clearChecked(d, p) { d.listItems = (d.listItems || []).filter((y) => !(y.listId === p.listId && y.checked === 'yes')); },
  inviteUser(d, p) {
    const email = String(p.email).toLowerCase();
    const u = d.users.find((x) => x.email === email);
    if (u) Object.assign(u, { name: p.name || u.name, role: p.role || u.role, status: u.status === 'active' ? 'active' : 'invited' });
    else d.users.push({ email, name: p.name || '', role: p.role === 'admin' ? 'admin' : 'member', status: 'invited' });
  },
  updateUser(d, p) { const u = d.users.find((x) => x.email === p.email); if (u) u.role = p.role; },
  removeUser(d, p) { const u = d.users.find((x) => x.email === p.email); if (u) u.status = 'removed'; },
};

// After an unreadable reply: did the change reach the server anyway?
const LANDED = {
  saveItem: (d, p) => d.items.some((i) => i.id === p.item.id && i.title === String(p.item.title).trim()),
  complete: (d, p) => d.completions.some((c) => c.id === p.cid),
  skip: (d, p) => d.completions.some((c) => c.id === p.cid),
  bulkComplete: (d, p) => (p.items || []).every((x) => d.completions.some((c) => c.id === x.cid)),
  deleteItem: (d, p) => !d.items.some((i) => i.id === p.id),
  deleteCompletion: (d, p) => !d.completions.some((c) => c.id === p.id),
  undoCompletion: (d, p) => !d.completions.some((c) => c.id === p.id),
  saveList: (d, p) => (d.lists || []).some((l) => l.id === p.id && l.name === p.name),
  deleteList: (d, p) => !(d.lists || []).some((l) => l.id === p.id),
  addListItems: (d, p) => (p.items || []).every((x) => (d.listItems || []).some((y) => y.listId === x.listId && y.name.toLowerCase() === x.name.toLowerCase() && y.checked !== 'yes')),
  toggleListItem: (d, p) => (d.listItems || []).some((y) => y.id === p.id && (y.checked === 'yes') === !!p.checked),
  deleteListItem: (d, p) => !(d.listItems || []).some((y) => y.id === p.id),
  clearChecked: (d, p) => !(d.listItems || []).some((y) => y.listId === p.listId && y.checked === 'yes'),
  moveListItem: (d, p) => (d.listItems || []).some((y) => y.id === p.id && Number(y.pos) === Number(p.pos)),
  setPrefs: (d, p) => d.me.digest === p.digest,
  archiveItem: (d, p) => d.items.some((i) => i.id === p.id && i.status === 'archived'),
  restoreItem: (d, p) => d.items.some((i) => i.id === p.id && i.status === 'active'),
  book: (d, p) => d.items.some((i) => i.id === p.id && i.stage === 'booked' && i.apptDate === p.apptDate),
  unbook: (d, p) => d.items.some((i) => i.id === p.id && i.stage !== 'booked'),
  inviteUser: (d, p) => d.users.some((u) => u.email === String(p.email).toLowerCase()),
};

/* ================= Instant changes: show now, save in the background ================= */
function rebuild() {
  if (!S.server) return;
  const d = clone(S.server);
  const by = d.me.email;
  S.queue.forEach((op) => { try { APPLY[op.action](d, op.payload, by); } catch (e) { console.warn('apply failed', op, e); } });
  S.data = d;
  if (!S.cal.cursor) { S.cal.cursor = today(); S.cal.selected = today(); }
  if (!S.bills.cursor) S.bills.cursor = today();
  render();
}

function setServerData(d, fromLocal = false) {
  S.server = d;
  S.fromLocal = fromLocal;
  if (!fromLocal) { S.syncedAt = Date.now(); saveLocal(d); }
  rebuild();
}

/** Apply a change on screen immediately and queue it for the server. */
function enqueue(action, payload, doneMsg, undo) {
  S.queue.push({ qid: rid('q'), action, payload });
  persistQueue();
  rebuild();
  if (doneMsg) toast(doneMsg, false, undo ? { label: 'Undo', fn: undo } : null);
  pump();
}

let pumping = false;
async function pump() {
  if (pumping || !S.server) return;
  pumping = true;
  setBusy(1);
  try {
    while (S.queue.length) {
      const op = S.queue[0];
      const res = await sendOp(op);
      if (!res.ok && res.err.code === 'AUTH') { handleErr(res.err); return; } // keep the queue; resume after sign-in
      S.queue.shift();
      persistQueue();
      if (res.data) setServerData(res.data); else rebuild();
      if (!res.ok) toast(`Couldn't save that change: ${res.err.message}`, true);
    }
  } finally {
    pumping = false;
    setBusy(-1);
    if (S.tab === 'more') render();
  }
}

async function sendOp(op) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return { ok: true, data: await api(op.action, op.payload) };
    } catch (e) {
      lastErr = e;
      if (!UNKNOWN_OUTCOME.has(e.code)) return { ok: false, err: e };
      // The outcome is unknown. Check whether the change landed before trying again.
      try {
        const d = await api('bootstrap');
        if (LANDED[op.action] && LANDED[op.action](d, op.payload)) return { ok: true, data: d };
      } catch (e2) {
        if (e2.code === 'AUTH') return { ok: false, err: e2 };
      }
      await sleep(1500 * (attempt + 1));
    }
  }
  return { ok: false, err: lastErr };
}

window.addEventListener('beforeunload', (e) => {
  if (S.queue.length) { e.preventDefault(); e.returnValue = ''; }
});

function handleErr(e) {
  if (e.code === 'AUTH') { signOut(e.message, { keepLocal: true }); return; }
  if (e.code === 'NOT_INVITED') { signOut(e.message); return; }
  toast(e.message, true);
}

function setBusy(delta) {
  // Only the thin top bar: buttons stay usable because changes queue up and save in order.
  S.busy = Math.max(0, S.busy + delta);
  $('#busy').hidden = S.busy === 0;
}

let toastTimer;
let toastAction = null;
function toast(msg, isErr, action) {
  const el = $('#toast');
  toastAction = action || null;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="toast-btn" data-act="toast-action">${esc(action.label)}</button>` : ''}`;
  el.classList.toggle('err', !!isErr);
  el.classList.toggle('has-action', !!action);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); toastAction = null; }, isErr ? 5000 : action ? 6000 : 2600);
}

/* ================= Auth (Google Identity Services) ================= */
function decodeJwt(t) {
  try {
    const b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(atob(b).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')));
  } catch (e) { return null; }
}

let gsiReady = false;
let pendingToken = null;

function whenGsi(cb) {
  if (window.google && google.accounts && google.accounts.id) {
    if (!gsiReady) {
      google.accounts.id.initialize({
        client_id: CONFIG.CLIENT_ID,
        callback: onCredential,
        auto_select: true,
        itp_support: true,
        use_fedcm_for_prompt: true,
      });
      gsiReady = true;
    }
    cb();
  } else {
    setTimeout(() => whenGsi(cb), 150);
  }
}

function onCredential(resp) {
  const c = decodeJwt(resp.credential);
  if (!c) return;
  S.token = resp.credential;
  S.claims = c;
  store.set('hb_token', resp.credential);
  if (pendingToken) { pendingToken.resolve(); pendingToken = null; return; }
  load();
}

/** ID tokens last about an hour. Refresh quietly through One Tap before a call if needed. */
function ensureFreshToken() {
  if (S.claims && S.token && S.claims.exp * 1000 > Date.now() + 60000) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingToken = null;
      reject(Object.assign(new Error('Your sign-in expired. Sign in again.'), { code: 'AUTH' }));
    }, 10000);
    pendingToken = { resolve: () => { clearTimeout(timer); resolve(); } };
    whenGsi(() => google.accounts.id.prompt());
  });
}

function showSignIn(msg) {
  $('#app').hidden = true;
  $('#signin').hidden = false;
  $('#signin-msg').textContent = msg || '';
  whenGsi(() => {
    const dark = document.documentElement.dataset.theme === 'dark' ||
      (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    $('#gsi-btn').innerHTML = '';
    google.accounts.id.renderButton($('#gsi-btn'), {
      theme: dark ? 'filled_black' : 'outline', size: 'large', shape: 'pill', text: 'signin_with', width: 280,
    });
    if (!msg) google.accounts.id.prompt();
  });
}

/** keepLocal: an expired sign-in keeps the saved copy so the next sign-in opens instantly. */
function signOut(msg, opts = {}) {
  store.del('hb_token');
  store.del(SESSION_KEY);
  S.older = []; S.olderFrom = '';
  if (!opts.keepLocal) { store.del(LOCAL_DATA_KEY); store.del(QUEUE_KEY); S.queue = []; }
  S.token = null; S.claims = null; S.data = null; S.server = null; S.fromLocal = false;
  closeAllSheets();
  if (window.google && google.accounts && google.accounts.id && !opts.keepLocal) google.accounts.id.disableAutoSelect();
  showSignIn(msg);
}

/* ================= Boot ================= */
function boot() {
  if (!CONFIG.API_URL || !CONFIG.CLIENT_ID || CONFIG.API_URL.startsWith('PASTE') || CONFIG.CLIENT_ID.startsWith('PASTE')) {
    $('#signin').hidden = false;
    $('#signin-msg').textContent = 'Setup needed: add your API_URL and CLIENT_ID to config.js.';
    return;
  }
  applyTheme();
  // A Homebase session lasts 30 days, so most opens skip Google entirely.
  const sess = store.get(SESSION_KEY);
  const sc = sess && readSession(sess);
  if (sc && sc.exp * 1000 > Date.now() + 60000) {
    S.token = sess;
    S.claims = sc;
    load();
    return;
  }
  const saved = store.get('hb_token');
  const c = saved && decodeJwt(saved);
  if (!c) { showSignIn(); return; }

  const fresh = c.exp * 1000 > Date.now() + 60000;
  const local = loadLocal(c.email);
  if (fresh || local) {
    // With a saved copy, open instantly even if the sign-in needs a quiet refresh first.
    S.token = saved;
    S.claims = c;
    load();
  } else {
    showSignIn();
  }
}

async function load() {
  $('#signin').hidden = true;
  $('#app').hidden = false;
  if (!S.server) {
    const email = S.claims && S.claims.email;
    S.queue = loadQueue(email);
    const local = loadLocal(email);
    if (local) {
      setServerData(local.data, true);
      S.syncedAt = local.savedAt;
      openFromHashOnce();
    } else {
      $('#main').innerHTML = '<p class="empty">Loading your household…</p>';
    }
  }
  await refresh();
}

async function refresh() {
  // Changes waiting to save come back with fresh data anyway, so send those instead.
  if (S.queue.length && S.server) { pump(); return; }
  const hadData = !!S.server;
  try {
    setServerData(await api('bootstrap', {}, { retry: true }));
    openFromHashOnce();
    if (S.queue.length) pump();
  } catch (e) {
    if (e.code === 'AUTH' || e.code === 'NOT_INVITED') { handleErr(e); return; }
    if (hadData) {
      toast(`Showing saved data. ${e.message}`, true);
    } else {
      $('#main').innerHTML = `<div class="empty"><strong>Homebase didn't load</strong>${esc(e.message)}<p><button class="btn" data-act="reload">Try again</button></p></div>`;
    }
  }
}

function openFromHashOnce() {
  if (S.hashOpened) return;
  S.hashOpened = true;
  openFromHash();
}
function openFromHash() {
  const m = location.hash.match(/item=([\w-]+)/);
  if (m && itemById(m[1])) openDetail(m[1]);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.data && !document.body.classList.contains('sheet-open') && Date.now() - S.syncedAt > 60000) {
    refresh();
  }
});
window.addEventListener('hashchange', () => S.data && openFromHash());

/* ================= Theme ================= */
function applyTheme() {
  const t = store.get('hb_theme') || 'system';
  const root = document.documentElement;
  if (t === 'system') delete root.dataset.theme; else root.dataset.theme = t;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('meta[name="theme-color"]').setAttribute('content', dark ? '#12181A' : '#EDF0EE');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

/* ================= Install as an app ================= */
let installPrompt = null; // Chrome's install event, kept until the user taps Install

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // we show our own button instead of Chrome's mini bar
  installPrompt = e;
  render();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  toast('Homebase installed. Open it from your home screen.');
  render();
});

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canInstall = () => !isStandalone() && (installPrompt || isIOS());

function installBannerHTML() {
  if (!canInstall() || store.get('hb_install_hidden')) return '';
  const body = installPrompt
    ? `<div class="ib-text"><b>Install Homebase</b><span>Open it from your home screen like an app.</span></div>
       <button class="btn sm primary" data-act="install">Install</button>`
    : `<div class="ib-text"><b>Add Homebase to your Home Screen</b><span>In Safari, tap Share, then <b>Add to Home Screen</b>.</span></div>`;
  return `<div class="install-banner" role="region" aria-label="Install Homebase">${body}
    <button class="icon" data-act="install-hide" aria-label="Hide this">${ICON.x}</button></div>`;
}

function installRowHTML() {
  if (!canInstall()) return '';
  return `<div class="member"><div class="who-info">Install app<small>${installPrompt
    ? 'Add Homebase to this phone so it opens like an app.'
    : 'In Safari, tap Share, then Add to Home Screen.'}</small></div>
    ${installPrompt ? '<button class="btn sm" data-act="install">Install</button>' : ''}</div>`;
}

/* ================= Render ================= */
function render() {
  if (!S.data) return;
  $('#today-label').textContent = fmt(today(), { weekday: 'long', month: 'long', day: 'numeric' });
  const views = { home: renderHome, lists: renderLists, money: renderMoney, more: renderMore };
  $('#main').innerHTML = views[S.tab]();
  document.querySelectorAll('.tabbar [data-tab]').forEach((b) => {
    if (b.dataset.tab === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

function filtersHTML() {
  const types = [['all', 'All'], ['upkeep', 'Upkeep'], ['bill', 'Bills'], ['event', 'Events'], ['task', 'Tasks']];
  return `<div class="filters">
    <div class="seg" role="group" aria-label="Whose items">
      <button data-act="who" data-v="all" aria-pressed="${S.who === 'all'}">Everyone</button>
      <button data-act="who" data-v="mine" aria-pressed="${S.who === 'mine'}">Mine</button>
    </div>
    <div class="chips scroll" role="group" aria-label="Item type">
      ${types.map(([v, l]) => `<button class="chip" data-act="type" data-v="${v}" aria-pressed="${S.typeFilter === v}">${l}</button>`).join('')}
    </div>
  </div>`;
}

const stubHTML = (d) => `<span class="stub" aria-hidden="true"><small>${fmt(d, { weekday: 'short' })}</small><b>${toD(d).getUTCDate()}</b><small>${fmt(d, { month: 'short' })}</small></span>`;

function doneRowHTML(o) {
  const i = o.item;
  const c = o.done;
  const paid = c.amount !== '' ? `Paid ${peso(c.amount)}` : (i.type === 'bill' ? 'Paid' : 'Done');
  const by = displayName(c.paidBy || c.by);
  return `<div class="row t-${i.type} is-done">
    <button class="row-main" data-act="${o.gone ? 'noop' : 'open'}" data-id="${esc(i.id)}">
      ${stubHTML(o.date)}
      <span class="body">
        <span class="title"><span class="done-check" aria-hidden="true">✓</span> ${esc(i.title)}</span>
        <span class="meta"><span>${paid} ${c.doneDate !== c.dueDate ? 'on ' + fmtShort(c.doneDate) + ' ' : ''}by ${esc(by)}</span></span>
      </span>
    </button>
  </div>`;
}

/**
 * One item. The round tick on the left marks it done (or paid) in one tap; a "Book the vendor"
 * row opens the booking form instead, since that needs a date. Tapping the rest opens the item.
 */
function rowHTML(o) {
  if (o.done) return doneRowHTML(o);
  const i = o.item;
  const late = o.date < today() && i.type !== 'event';
  const note = o.note != null ? o.note : '';
  const meta = [`<span class="${late ? 'late' : ''}">${rel(o.date)}${o.time ? ', ' + fmtTime(o.time) : ''}</span>`];
  if (i.amount && i.type !== 'event') meta.push(`<span>${peso(i.amount)}</span>`);
  if (i.type === 'bill' && i.category) meta.push(`<span>${esc(i.category)}</span>`);
  const tickable = !o.projected && canComplete(i);
  const tickLabel = o.stage === 'to_book' ? `Mark ${i.title} booked` : `Mark ${i.title} ${i.type === 'bill' ? 'paid' : 'done'}`;
  const tick = tickable
    ? `<button class="row-tick" data-act="quick-done" data-id="${i.id}" aria-label="${esc(tickLabel)}"><span class="tick round${o.stage === 'to_book' ? ' book' : ''}" aria-hidden="true"></span></button>`
    : '<span class="row-tick-space" aria-hidden="true"></span>';
  return `<div class="row t-${i.type}${late ? ' is-late' : ''}${o.projected ? ' ghost' : ''}">
    ${tick}
    <button class="row-main" data-act="open" data-id="${i.id}">
      ${stubHTML(o.date)}
      <span class="body">
        <span class="title">${esc(i.title)}</span>
        ${note ? `<span class="sub">${esc(note)}</span>` : ''}
        <span class="meta">${meta.join('')}</span>
      </span>
      <span class="who">${assignees(i).slice(0, 3).map(avatar).join('')}</span>
    </button>
  </div>`;
}

/** "2 overdue · 3 due this week · ₱14,356 to pay", for whatever the filters show. */
function summaryHTML() {
  const t = today();
  const weekEnd = addDays(t, 6);
  const due = filteredItems().filter((i) => i.type !== 'event').map((i) => ({ item: i, ...view(i) }));
  const overdue = due.filter((o) => o.date < t);
  const week = due.filter((o) => o.date >= t && o.date <= weekEnd);
  // Money is counted when it's due to be paid, not at the "book the vendor" step.
  const money = overdue.concat(week).filter((o) => o.stage !== 'to_book').reduce((s, o) => s + (Number(o.item.amount) || 0), 0);
  const bits = [];
  if (overdue.length) bits.push(`<b class="late">${overdue.length} overdue</b>`);
  bits.push(`${week.length} due this week`);
  if (money) bits.push(`${peso(money)} to pay`);
  return `<p class="summary">${bits.join(' · ')}</p>`;
}

function homeHeadHTML() {
  return `${installBannerHTML()}<div class="head-row"><h2 class="h">Upcoming</h2>
      <div class="seg" role="group" aria-label="View">
        <button data-act="home-view" data-v="list" aria-pressed="${S.homeView === 'list'}">List</button>
        <button data-act="home-view" data-v="month" aria-pressed="${S.homeView === 'month'}">Month</button>
      </div></div>
    ${summaryHTML()}${filtersHTML()}`;
}

function renderHome() {
  return S.homeView === 'month' ? renderMonth() : renderList();
}

function renderList() {
  const t = today();
  const weekEnd = addDays(t, 6);
  const horizon = addDays(t, EVENT_HORIZON_DAYS);
  const rows = filteredItems().map((i) => ({ item: i, ...view(i) }))
    .filter((o) => o.item.type !== 'event' || S.typeFilter === 'event' || o.date <= horizon)
    .sort(sortOcc);
  const groups = [
    ['Overdue', rows.filter((o) => o.date < t), 'late'],
    ['Next 7 days', rows.filter((o) => o.date >= t && o.date <= weekEnd), ''],
    ['Later', rows.filter((o) => o.date > weekEnd), ''],
  ].filter((g) => g[1].length);
  const body = groups.length
    ? groups.map(([label, list, cls]) => `<h3 class="group-h ${cls}">${label} <span class="count">${list.length}</span></h3>
        <div class="list">${list.map(rowHTML).join('')}</div>`).join('')
    : `<div class="empty"><strong>${S.who === 'mine' || S.typeFilter !== 'all' ? 'Nothing matches these filters' : 'Nothing scheduled yet'}</strong>
        Tap + to add upkeep, a bill, a family date or a task.</div>`;
  return `${homeHeadHTML()}${body}${recentHTML()}`;
}

function renderMonth() {
  const c = S.cal;
  const start = weekStart(monthStart(c.cursor));
  const end = addDays(start, 41);
  const map = occMap(start, end, true);
  const t = today();
  const dows = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
  let cells = '';
  for (let k = 0; k < 42; k++) {
    const d = addDays(start, k);
    const list = map[d] || [];
    const out = d.slice(0, 7) !== c.cursor.slice(0, 7);
    const dots = list.slice(0, 3).map((o) => `<span class="dot t-${o.item.type}${o.done ? ' is-done' : o.date < t && o.item.type !== 'event' ? ' is-late' : ''}"></span>`).join('')
      + (list.length > 3 ? '<span class="more-dot">+</span>' : '');
    cells += `<button class="cal-cell${out ? ' out' : ''}${d === t ? ' today' : ''}${d === c.selected ? ' sel' : ''}" data-act="cal-day" data-d="${d}" aria-label="${fmtLong(d)}, ${list.length} item${list.length === 1 ? '' : 's'}">
      <span class="n">${toD(d).getUTCDate()}</span><span class="dots">${dots}</span></button>`;
  }
  const sel = map[c.selected] || [];
  return `${homeHeadHTML()}
    <div class="cal-bar">
      <button class="icon" data-act="cal-prev" aria-label="Previous month">${ICON.left}</button>
      <span class="label">${fmt(c.cursor, { month: 'long', year: 'numeric' })}</span>
      <button class="btn sm quiet" data-act="cal-today">Today</button>
      <button class="icon" data-act="cal-next" aria-label="Next month">${ICON.right}</button>
    </div>
    <div class="cal-grid">${dows}${cells}</div>
    <h3 class="day-h${c.selected === t ? ' today' : ''}">${fmt(c.selected, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
    ${sel.length ? `<div class="list">${sel.map(rowHTML).join('')}</div>` : '<p class="day-empty">Nothing on this day.</p>'}`;
}

/** What the family did lately: paid, done, skipped, added. Newest first. */
function recentHTML() {
  const since = Date.now() - 14 * 864e5;
  const when = (iso) => { const ms = Date.parse(iso); return isNaN(ms) ? 0 : ms; };
  const feed = [];
  S.data.completions.forEach((c) => {
    const at = when(c.at);
    if (at < since || c.by === 'calendar') return;
    const it = itemById(c.itemId);
    const title = (it && it.title) || c.itemTitle;
    const verb = c.kind === 'skipped' ? 'skipped' : c.amount !== '' ? 'paid' : 'finished';
    feed.push({ at, who: c.by, id: it ? it.id : '', text: `${verb} ${title}${c.amount !== '' ? ' · ' + peso(c.amount) : ''}` });
  });
  S.data.items.forEach((i) => {
    const at = when(i.createdAt);
    if (at < since || !i.createdBy || i.createdBy === 'calendar') return;
    feed.push({ at, who: i.createdBy, id: i.status === 'active' ? i.id : '', text: `added ${i.title}` });
  });
  if (!feed.length) return '';
  feed.sort((a, b) => b.at - a.at);
  const shown = S.recentAll ? feed.slice(0, 20) : feed.slice(0, 4);
  const ago = (ms) => {
    const mins = Math.round((Date.now() - ms) / 60000);
    if (mins < 60) return mins <= 1 ? 'just now' : `${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.round(hrs / 24);
    return days === 1 ? 'yesterday' : `${days} days ago`;
  };
  return `<h3 class="group-h">Recent activity</h3>
    <ul class="recent">${shown.map((f) => `<li>
      <button class="recent-row" data-act="${f.id ? 'open' : 'noop'}" data-id="${esc(f.id)}">
        ${avatar(f.who)}<span class="what"><b>${f.who === me() ? 'You' : esc(displayName(f.who).split(' ')[0])}</b> ${esc(f.text)}</span>
        <small>${ago(f.at)}</small></button></li>`).join('')}</ul>
    ${feed.length > 4 ? `<button class="btn sm quiet" data-act="recent-more">${S.recentAll ? 'Show less' : 'Show more'}</button>` : ''}`;
}

/* ----- Bills ----- */
function periodRange() {
  const b = S.bills;
  const [y, m] = b.cursor.split('-').map(Number);
  if (b.period === 'year') return { start: `${y}-01-01`, end: `${y}-12-31`, label: String(y) };
  if (b.period === 'quarter') {
    const q = Math.floor((m - 1) / 3);
    const start = `${y}-${pad(q * 3 + 1)}-01`;
    return { start, end: monthEnd(`${y}-${pad(q * 3 + 3)}-01`), label: `Q${q + 1} ${y}` };
  }
  return { start: monthStart(b.cursor), end: monthEnd(b.cursor), label: fmt(b.cursor, { month: 'long', year: 'numeric' }) };
}

/** Every logged payment: bills plus upkeep and tasks done with an amount. */
function billPayments() {
  const cats = S.bills.cats;
  return allCompletions().filter((c) => c.kind === 'done' && c.amount !== '' && !isNaN(Number(c.amount)))
    .filter((c) => !cats.length || cats.includes(c.category || 'Uncategorized'));
}

function paymentsHTML(inPeriod, r) {
  const b = S.bills;
  const opts = (pairs, cur) => pairs.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const billNames = [...new Map(inPeriod.map((c) => [c.itemId, (itemById(c.itemId) || {}).title || c.itemTitle])).entries()]
    .sort((a, z) => a[1].localeCompare(z[1]));
  const payers = [...new Set(inPeriod.map((c) => c.paidBy).filter(Boolean))].sort((a, z) => displayName(a).localeCompare(displayName(z)));
  if (b.billId && !billNames.some(([id]) => id === b.billId)) b.billId = '';
  if (b.payer && !payers.includes(b.payer)) b.payer = '';

  let rows = inPeriod.filter((c) => (!b.billId || c.itemId === b.billId) && (!b.payer || c.paidBy === b.payer));
  const sorters = {
    new: (x, y) => y.doneDate.localeCompare(x.doneDate) || String(y.at).localeCompare(String(x.at)),
    old: (x, y) => x.doneDate.localeCompare(y.doneDate) || String(x.at).localeCompare(String(y.at)),
    high: (x, y) => Number(y.amount) - Number(x.amount),
    low: (x, y) => Number(x.amount) - Number(y.amount),
  };
  rows = rows.slice().sort(sorters[b.sort] || sorters.new);
  const total = rows.reduce((t, c) => t + Number(c.amount), 0);

  const list = rows.length ? `<div class="list">${rows.map((c) => {
    const it = itemById(c.itemId);
    return `<button class="pay-row t-${esc(c.type)}" data-act="${it ? 'open' : 'noop'}" data-id="${esc(c.itemId)}">
      <span class="pay-date">${fmt(c.doneDate, { month: 'short', day: 'numeric' })}</span>
      <span class="body"><span class="title">${esc((it && it.title) || c.itemTitle)}</span>
        <span class="meta">${[c.paidBy ? 'Paid by ' + esc(displayName(c.paidBy)) : '', esc(c.category || 'Uncategorized')].filter(Boolean).join(' · ')}</span></span>
      <span class="amt">${peso(c.amount)}</span>
    </button>`;
  }).join('')}</div>
    <p class="pay-foot">${rows.length} payment${rows.length === 1 ? '' : 's'} · <b>${peso(total)}</b></p>`
    : '<p class="day-empty">No payments match these filters.</p>';

  return `<h3 class="group-h">Payments <span class="count">${r.label}</span></h3>
    <div class="pay-filters">
      <label><span>Item</span><select data-pay="billId">${opts([['', 'All']].concat(billNames), b.billId)}</select></label>
      <label><span>Paid by</span><select data-pay="payer">${opts([['', 'Anyone']].concat(payers.map((e) => [e, displayName(e)])), b.payer)}</select></label>
      <label><span>Sort</span><select data-pay="sort">${opts([['new', 'Newest'], ['old', 'Oldest'], ['high', 'Highest'], ['low', 'Lowest']], b.sort)}</select></label>
    </div>
    ${list}`;
}

/** Bills still to pay in the next 30 days, overdue ones included. */
function billsDueHTML() {
  const end = addDays(today(), 30);
  const due = S.data.items.filter((i) => i.type === 'bill' && i.status === 'active')
    .map((i) => ({ item: i, ...view(i) })).filter((o) => o.date <= end);
  if (!due.length) return '';
  const total = due.reduce((t, o) => t + (Number(o.item.amount) || 0), 0);
  return `<button class="due-line" data-act="go-bills">
      <span><b>${peso(total)}</b> in bills due in the next 30 days</span>
      <span class="due-n">${due.length} bill${due.length === 1 ? '' : 's'} ${ICON.right}</span>
    </button>`;
}

function olderButtonHTML(r) {
  const from = S.data.historyFrom;
  if (!from || r.start >= from || (S.olderFrom && S.olderFrom <= r.start)) return '';
  return `<button class="btn sm quiet older-btn" data-act="load-older" data-from="${r.start}">Load payments before ${fmt(from, { month: 'short', year: 'numeric' })}</button>`;
}

function openCategories() {
  const cats = S.data.categories.map((c) => `<button class="chip" data-act="cat-del" data-v="${esc(c)}" aria-label="Remove ${esc(c)}">${esc(c)}<span class="x">${ICON.x}</span></button>`).join('');
  openSheet(`${sheetHead('Spending categories')}
    <div class="sheet-body">
      <p class="hint" style="margin-top:0">Used for bills and for what upkeep and tasks cost. Tap one to remove it. Past payments keep theirs.</p>
      <div class="chips">${cats}</div>
      <form id="cat-form" class="inline" style="margin-top:14px" novalidate>
        <input name="cat" placeholder="New category" autocomplete="off" aria-label="New category">
        <button class="btn" type="submit">Add</button>
      </form>
    </div>`, { small: true });
}

function renderMoney() {
  const b = S.bills;
  const r = periodRange();
  const pays = billPayments();
  const inPeriod = pays.filter((c) => c.doneDate >= r.start && c.doneDate <= r.end);
  const total = inPeriod.reduce((s, c) => s + Number(c.amount), 0);

  const byCat = {};
  inPeriod.forEach((c) => { const k = c.category || 'Uncategorized'; byCat[k] = (byCat[k] || 0) + Number(c.amount); });
  const catRows = Object.entries(byCat).sort((a, z) => z[1] - a[1]);
  const maxCat = catRows.length ? catRows[0][1] : 0;

  // 12 months ending with the period's last month
  const months = [];
  let mm = addMonths(monthStart(r.end), -11);
  for (let k = 0; k < 12; k++) { months.push(mm); mm = addMonths(mm, 1); }
  const sums = months.map((m0) => pays.filter((c) => c.doneDate.slice(0, 7) === m0.slice(0, 7)).reduce((s, c) => s + Number(c.amount), 0));
  const maxSum = Math.max(1, ...sums);
  const W = 360, H = 120, gap = 6, bw = (W - gap * 11) / 12;
  const bars = months.map((m0, k) => {
    const h = Math.max(sums[k] ? 3 : 0, (sums[k] / maxSum) * (H - 22));
    const on = m0 >= monthStart(r.start) && m0 <= r.end;
    return `<rect class="bar${on ? ' on' : ''}" x="${(k * (bw + gap)).toFixed(1)}" y="${(H - 16 - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${fmt(m0, { month: 'short', year: 'numeric' })}: ${peso(sums[k])}</title></rect>
      <text x="${(k * (bw + gap) + bw / 2).toFixed(1)}" y="${H - 2}" text-anchor="middle">${fmt(m0, { month: 'narrow' })}</text>`;
  }).join('');

  const allCats = [...new Set([...S.data.categories, ...pays.map((c) => c.category || 'Uncategorized')])];
  const chips = [`<button class="chip" data-act="bill-cat" data-v="" aria-pressed="${!b.cats.length}">All</button>`]
    .concat(allCats.map((c) => `<button class="chip" data-act="bill-cat" data-v="${esc(c)}" aria-pressed="${b.cats.includes(c)}">${esc(c)}</button>`))
    .concat(['<button class="chip quiet-chip" data-act="cats-edit">Edit</button>']).join('');

  return `<div class="head-row"><h2 class="h">Money</h2></div>
    ${billsDueHTML()}
    <section class="panel" aria-label="Spending summary">
      <div class="seg full" role="group" aria-label="Period">
        ${['month', 'quarter', 'year'].map((p) => `<button data-act="bill-period" data-v="${p}" aria-pressed="${b.period === p}">${p[0].toUpperCase() + p.slice(1)}</button>`).join('')}
      </div>
      <div class="period-bar">
        <button class="icon" data-act="bill-prev" aria-label="Previous period">${ICON.left}</button>
        <span class="label">${r.label}</span>
        <button class="icon" data-act="bill-next" aria-label="Next period">${ICON.right}</button>
      </div>
      <p class="total">${peso(total)}</p>
      <p class="total-sub">${inPeriod.length} payment${inPeriod.length === 1 ? '' : 's'} logged${b.cats.length ? ' in selected categories' : ''}</p>
      <div class="chips scroll" role="group" aria-label="Categories">${chips}</div>
      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly spending for the last 12 months">${bars}</svg>
      ${catRows.length ? `<ul class="breakdown">${catRows.map(([k, v]) => `<li>
          <div class="top-line"><span>${esc(k)}</span><span class="amt">${peso(v)}</span></div>
          <div class="track"><div class="fillbar" style="width:${Math.max(2, (v / maxCat) * 100).toFixed(1)}%"></div></div></li>`).join('')}</ul>`
        : '<p class="day-empty">No payments logged in this period.</p>'}
      ${olderButtonHTML(r)}
    </section>
    ${paymentsHTML(inPeriod, r)}`;
}

/* ----- Shopping lists ----- */
const ANYWHERE = 'Anywhere';

function activeLists() {
  return (S.data.lists || []).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}
function currentList() {
  const lists = activeLists();
  return lists.find((l) => l.id === S.list.id) || lists[0] || null;
}
function listItemsOf(listId) { return (S.data.listItems || []).filter((x) => x.listId === listId); }
function memoryOf(listId) { return (S.data.listMemory && S.data.listMemory[listId]) || {}; }

/**
 * One line of the quick-add box: "Eggs, 2 dozen @S&R".
 * Text after "@" is the store; text after the first comma is the quantity or a note.
 * With no "@store", the store last used for that item on this list is filled in.
 */
function parseListLine(line, listId) {
  let text = String(line || '').replace(/^[\s\-*•·]+/, '').replace(/^\[[ xX]?\]\s*/, '').trim();
  if (!text) return null;
  let store = '';
  const at = text.lastIndexOf('@');
  if (at > 0) { store = text.slice(at + 1).trim(); text = text.slice(0, at).trim(); }
  let qty = '';
  const comma = text.indexOf(',');
  if (comma > 0) { qty = text.slice(comma + 1).trim(); text = text.slice(0, comma).trim(); }
  if (!text) return null;
  const known = memoryOf(listId)[text.toLowerCase()];
  if (known) { text = known.name; if (!store) store = known.store || ''; }
  return { name: text.slice(0, 80), store: store.slice(0, 40), qty: qty.slice(0, 40) };
}

const LIST_SORTS = [['store', 'Store'], ['custom', 'My order'], ['az', 'A–Z'], ['new', 'Newest']];
const posOf = (x) => { const n = Number(x.pos); return x.pos !== '' && x.pos != null && isFinite(n) ? n : (Date.parse(x.createdAt) || 0); };
const canDrag = () => S.list.sort === 'store' || S.list.sort === 'custom';

/** Unticked first, in the chosen order; ticked ones at the bottom, most recent first. */
function orderItems(items) {
  const open = items.filter((x) => x.checked !== 'yes');
  const done = items.filter((x) => x.checked === 'yes').sort((a, b) => String(b.checkedAt).localeCompare(String(a.checkedAt)));
  const by = {
    az: (a, b) => a.name.localeCompare(b.name),
    new: (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)),
  }[S.list.sort] || ((a, b) => posOf(a) - posOf(b));
  return open.sort(by).concat(done);
}

function storesOf(listId) {
  const set = new Set();
  listItemsOf(listId).forEach((x) => set.add(x.store || ANYWHERE));
  return [...set].sort((a, b) => (a === ANYWHERE) - (b === ANYWHERE) || a.localeCompare(b));
}

function renderLists() {
  const list = currentList();
  const lists = activeLists();
  const switcher = `<div class="chips scroll" role="group" aria-label="Lists">
    ${lists.map((l) => {
      const open = listItemsOf(l.id).filter((x) => x.checked !== 'yes').length;
      return `<button class="chip" data-act="list-pick" data-v="${l.id}" aria-pressed="${list && l.id === list.id}">${esc(l.name)}${open ? ` <span class="chip-n">${open}</span>` : ''}</button>`;
    }).join('')}
    <button class="chip" data-act="list-manage">Edit lists</button>
  </div>`;
  if (!list) {
    return `<div class="head-row"><h2 class="h">Lists</h2></div>${switcher}
      <div class="empty"><strong>No lists yet</strong>Tap Edit lists to make one.</div>`;
  }

  const items = listItemsOf(list.id);
  const stores = storesOf(list.id);
  if (S.list.store && !stores.includes(S.list.store)) S.list.store = '';
  const shown = S.list.store ? items.filter((x) => (x.store || ANYWHERE) === S.list.store) : items;
  const checkedCount = items.filter((x) => x.checked === 'yes').length;

  const storeChips = stores.length > 1 ? `<div class="chips scroll" role="group" aria-label="Stores">
    <button class="chip" data-act="list-store" data-v="" aria-pressed="${!S.list.store}">All stores</button>
    ${stores.map((st) => `<button class="chip" data-act="list-store" data-v="${esc(st)}" aria-pressed="${S.list.store === st}">${esc(st)}</button>`).join('')}
  </div>` : '';

  const onList = new Set(items.map((x) => x.name.toLowerCase()));

  let groups = '';
  if (S.list.sort === 'store') {
    groups = (S.list.store ? [S.list.store] : stores).map((st) => {
      const inStore = orderItems(shown.filter((x) => (x.store || ANYWHERE) === st));
      if (!inStore.length) return '';
      const open = inStore.filter((x) => x.checked !== 'yes').length;
      return `<h3 class="group-h">${esc(st)} <span class="count">${open}</span></h3>
        <div class="list" data-store="${esc(st === ANYWHERE ? '' : st)}">${inStore.map((x) => listItemHTML(x)).join('')}</div>`;
    }).join('');
  } else if (shown.length) {
    groups = `<div class="list list-flat">${orderItems(shown).map((x) => listItemHTML(x, true)).join('')}</div>`;
  }
  const tools = items.length ? `<div class="list-tools">
      <div class="seg" role="group" aria-label="Sort">
        ${LIST_SORTS.map(([v, l]) => `<button data-act="list-sort" data-v="${v}" aria-pressed="${S.list.sort === v}">${l}</button>`).join('')}
      </div></div>` : '';

  return `<div class="head-row"><h2 class="h">${esc(list.name)}</h2>
      ${checkedCount ? `<button class="btn sm quiet" data-act="list-clear">Clear bought (${checkedCount})</button>` : ''}</div>
    ${switcher}
    <form id="list-add" class="list-add" autocomplete="off" novalidate>
      <textarea name="text" rows="1" enterkeyhint="done" placeholder="Add item, e.g. Eggs @S&amp;R" aria-label="Add items"></textarea>
      <button class="btn primary" type="submit" aria-label="Add">${ICON.plus}</button>
    </form>
    ${suggestionChips(list.id, onList)}
    ${tools}
    ${storeChips}
    ${groups || `<div class="empty"><strong>Nothing on ${esc(list.name)}</strong>Add items above. Paste several lines to add them all at once.</div>`}`;
}

/** Quick re-add: items bought before that aren't on the list now, most recent first. */
function suggestionChips(listId, onList) {
  const recent = Object.values(memoryOf(listId)); // oldest first
  const picks = recent.filter((m) => !onList.has(m.name.toLowerCase())).slice(-8).reverse();
  if (!picks.length) return '';
  return `<div class="chips scroll again" role="group" aria-label="Add again">
    <span class="again-label">Again?</span>
    ${picks.map((m) => `<button class="chip" data-act="list-again" data-v="${esc(m.name)}">${esc(m.name)}</button>`).join('')}
  </div>`;
}

function listItemHTML(x, showStore) {
  const on = x.checked === 'yes';
  const drag = !on && canDrag();
  const meta = [x.qty, showStore && x.store ? x.store : ''].filter(Boolean).join(' · ');
  return `<div class="li-row${on ? ' done' : ''}" data-id="${x.id}"${drag ? ' data-drag="1"' : ''} data-store="${esc(x.store || '')}">
    ${drag ? `<span class="li-handle" data-handle aria-label="Drag to reorder ${esc(x.name)}" role="button" tabindex="-1">${ICON.grip}</span>` : '<span class="li-handle-space"></span>'}
    <button class="li-main" data-act="list-toggle" data-id="${x.id}" aria-pressed="${on}">
      <span class="tick${on ? ' on' : ''}" aria-hidden="true"></span>
      <span class="body"><span class="title">${esc(x.name)}</span>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</span>
      ${on && x.checkedBy ? `<span class="who">${avatar(x.checkedBy)}</span>` : ''}
    </button>
    <button class="icon li-edit" data-act="list-edit" data-id="${x.id}" aria-label="Edit ${esc(x.name)}">${ICON.dots}</button>
  </div>`;
}

/* ----- Drag and drop (touch and mouse), from the ≡ handle ----- */
let drag = null;

document.addEventListener('pointerdown', (ev) => {
  const handle = ev.target.closest('[data-handle]');
  if (!handle || ev.button > 0) return;
  const row = handle.closest('.li-row');
  if (!row) return;
  ev.preventDefault();
  drag = { row, id: row.dataset.id, startY: ev.clientY, target: null, after: false, pointerId: ev.pointerId };
  try { handle.setPointerCapture(ev.pointerId); } catch (e) { /* older browsers */ }
  row.classList.add('dragging');
  document.body.classList.add('is-dragging');
});

document.addEventListener('pointermove', (ev) => {
  if (!drag || ev.pointerId !== drag.pointerId) return;
  ev.preventDefault();
  drag.row.style.transform = `translateY(${ev.clientY - drag.startY}px)`;
  // Keep scrolling when the finger nears the top or bottom of the screen.
  if (ev.clientY < 90) { window.scrollBy(0, -14); drag.startY += 14; }
  else if (ev.clientY > window.innerHeight - 130) { window.scrollBy(0, 14); drag.startY -= 14; }
  const rows = [...document.querySelectorAll('.li-row[data-drag]')].filter((r) => r !== drag.row);
  let best = null;
  let bestDist = Infinity;
  rows.forEach((r) => {
    const b = r.getBoundingClientRect();
    const mid = b.top + b.height / 2;
    const dist = Math.abs(ev.clientY - mid);
    if (dist < bestDist) { bestDist = dist; best = { r, after: ev.clientY > mid }; }
  });
  document.querySelectorAll('.drop-before, .drop-after').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
  if (best) { best.r.classList.add(best.after ? 'drop-after' : 'drop-before'); drag.target = best.r; drag.after = best.after; }
});

function endDrag(ev) {
  if (!drag || (ev && ev.pointerId !== drag.pointerId)) return;
  const d = drag;
  drag = null;
  document.body.classList.remove('is-dragging');
  d.row.classList.remove('dragging');
  d.row.style.transform = '';
  document.querySelectorAll('.drop-before, .drop-after').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
  if (!d.target || ev.type === 'pointercancel') return;

  // Neighbours in the drop position decide the new place; in Store view the target's group decides the store.
  const sameGroup = S.list.sort === 'store'
    ? [...d.target.parentElement.querySelectorAll('.li-row[data-drag]')]
    : [...document.querySelectorAll('.li-row[data-drag]')];
  const order = sameGroup.filter((r) => r !== d.row);
  const at = order.indexOf(d.target) + (d.after ? 1 : 0);
  const items = S.data.listItems || [];
  const posAt = (r) => { const x = r && items.find((y) => y.id === r.dataset.id); return x ? posOf(x) : null; };
  const prev = posAt(order[at - 1]);
  const next = posAt(order[at]);
  const pos = prev != null && next != null ? (prev + next) / 2 : prev != null ? prev + 1000 : next != null ? next - 1000 : Date.now();
  const x = items.find((y) => y.id === d.id);
  if (!x) return;
  const payload = { id: x.id, pos };
  let msg = '';
  if (S.list.sort === 'store') {
    const newStore = d.target.parentElement.dataset.store || '';
    if (newStore !== (x.store || '')) { payload.store = newStore; msg = `Moved ${x.name} to ${newStore || ANYWHERE}`; }
  }
  const back = { id: x.id, pos: posOf(x), store: x.store || '' };
  enqueue('moveListItem', payload, msg, msg ? () => enqueue('moveListItem', back, 'Moved back') : null);
}
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

function addListLines(text) {
  const list = currentList();
  if (!list) return 0;
  const seen = new Set();
  const items = String(text || '').split(/\r?\n/).map((l) => parseListLine(l, list.id)).filter(Boolean)
    .filter((x) => { const k = x.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((x, k) => ({ id: rid('x'), listId: list.id, pos: Date.now() + k, ...x }));
  if (!items.length) return 0;
  enqueue('addListItems', { items }, items.length === 1 ? `Added ${items[0].name}` : `Added ${items.length} items`);
  return items.length;
}

function openListItemEdit(id) {
  const x = (S.data.listItems || []).find((y) => y.id === id);
  if (!x) return;
  const stores = storesOf(x.listId).filter((s) => s !== ANYWHERE);
  openSheet(`${sheetHead('Edit item')}
    <form id="list-item-form" class="sheet-body form" data-id="${x.id}" novalidate>
      <label class="field"><span>Item</span><input name="name" required value="${esc(x.name)}" autocomplete="off"></label>
      <label class="field"><span>Quantity or note</span><input name="qty" value="${esc(x.qty || '')}" autocomplete="off" placeholder="2 dozen"></label>
      <label class="field"><span>Store</span><input name="store" value="${esc(x.store || '')}" list="store-suggest" autocomplete="off" placeholder="${ANYWHERE}">
        <datalist id="store-suggest">${stores.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist></label>
      <button class="btn primary" type="submit">Save</button>
      <button class="btn quiet danger" type="button" data-act="list-item-del" data-id="${x.id}">Remove from list</button>
    </form>`, { small: true });
}

function openListManage() {
  const rows = activeLists().map((l) => `<div class="member">
      <div class="who-info">${esc(l.name)}<small>${listItemsOf(l.id).filter((x) => x.checked !== 'yes').length} to buy</small></div>
      <button class="btn sm" data-act="list-rename" data-id="${l.id}">Rename</button>
      ${isAdmin() ? `<button class="btn sm quiet danger" data-act="list-delete" data-id="${l.id}">Delete</button>` : ''}
    </div>`).join('');
  openSheet(`${sheetHead('Edit lists')}
    <div class="sheet-body">
      <div class="panel">${rows || '<p class="day-empty">No lists yet.</p>'}</div>
      <form id="list-new" class="inline" novalidate>
        <input name="name" placeholder="New list, e.g. Baby" autocomplete="off" aria-label="New list name">
        <button class="btn" type="submit">Add list</button>
      </form>
    </div>`, { small: true });
}

/* ----- More ----- */
function syncLine() {
  const parts = [];
  if (S.queue.length) parts.push(`${S.queue.length} change${S.queue.length === 1 ? '' : 's'} still saving`);
  if (S.syncedAt) parts.push(`${S.fromLocal ? 'Showing saved data from' : 'Last updated'} ${fmtClock(S.syncedAt)}`);
  parts.push(S.data && S.data.calendar ? 'Google Calendar sync is on' : 'Google Calendar sync is off');
  const t = S.timing;
  if (t && t.server) {
    parts.push(`Last request: ${(t.totalMs / 1000).toFixed(1)}s total, ${(t.server.total / 1000).toFixed(1)}s on the server, cache ${t.server.cache}`);
  }
  if (!S.badReply) { try { S.badReply = JSON.parse(store.get(BAD_REPLY_KEY) || 'null'); } catch (e) { S.badReply = null; } }
  const b = S.badReply;
  const bad = b ? `<small>Last unreadable reply (${esc(fmtClock(b.at))}, ${esc(b.action)}): HTTP ${esc(b.status)} from ${esc(b.host)}${b.redirected ? ' after a redirect' : ''}. Starts with: <code>${esc(b.snippet || '(empty)')}</code></small>` : '';
  return `${parts.length ? `<small>${esc(parts.join('. '))}.</small>` : ''}${bad}`;
}

function renderMore() {
  const theme = store.get('hb_theme') || 'system';
  const admin = isAdmin();
  const users = S.data.users.slice().sort((a, b) => (a.status === 'removed') - (b.status === 'removed') || displayName(a.email).localeCompare(displayName(b.email)));
  const members = users.map((u) => {
    const mine = u.email === me();
    const status = u.status === 'invited' ? '<span class="badge">Invited</span>' : u.status === 'removed' ? '<span class="badge">Removed</span>' : '';
    const controls = !admin ? `<small>${u.role === 'admin' ? 'Admin' : 'Member'}</small>`
      : u.status === 'removed'
        ? `<button class="btn sm" data-act="user-reinvite" data-email="${esc(u.email)}" data-busy>Invite again</button>`
        : `<select data-act="user-role" data-email="${esc(u.email)}" aria-label="Role for ${esc(displayName(u.email))}">
             <option value="member"${u.role !== 'admin' ? ' selected' : ''}>Member</option>
             <option value="admin"${u.role === 'admin' ? ' selected' : ''}>Admin</option></select>
           ${u.status === 'invited' ? `<button class="btn sm quiet" data-act="user-reinvite" data-email="${esc(u.email)}" data-busy>Resend</button>` : ''}
           ${mine ? '' : `<button class="btn sm quiet danger" data-act="user-remove" data-email="${esc(u.email)}" data-busy>Remove</button>`}`;
    return `<div class="member">${avatar(u.email)}<div class="who-info">${esc(displayName(u.email))}${mine ? ' (you)' : ''}${status}<small>${esc(u.email)}</small></div>${controls}</div>`;
  }).join('');

  const invite = admin ? `<form id="invite-form" class="form" style="margin-top:14px" novalidate>
      <div class="two-col">
        <label class="field"><span>Name</span><input name="name" autocomplete="off" placeholder="Mama"></label>
        <label class="field"><span>Role</span><select name="role"><option value="member">Member</option><option value="admin">Admin</option></select></label>
      </div>
      <label class="field"><span>Google account email</span><input name="email" type="email" inputmode="email" autocomplete="off" required placeholder="name@gmail.com"></label>
      <button class="btn primary" type="submit">Send invite</button>
    </form>` : '';

  const archived = S.data.items.filter((i) => i.status === 'archived' || i.status === 'done')
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const archiveList = archived.length ? archived.map((i) => `<div class="member t-${i.type}">
      <div class="who-info">${esc(i.title)}<small>${i.status === 'done' ? 'Finished' : 'Archived'} ${i.updatedAt ? fmtShort(i.updatedAt.slice(0, 10)) : ''}</small></div>
      <button class="btn sm" data-act="restore" data-id="${i.id}" data-busy>${i.status === 'done' ? 'Reopen' : 'Restore'}</button>
      ${admin ? `<button class="btn sm quiet danger" data-act="purge" data-id="${i.id}" data-busy>Delete</button>` : ''}
    </div>`).join('') : '<p class="day-empty">Archived and finished one-off items appear here.</p>';

  const digestOn = S.data.me.digest !== 'off';

  return `<div class="head-row"><h2 class="h">More</h2></div>
    <section class="panel">
      <h2>Email</h2>
      <label class="switch-row">
        <span>Daily summary<small>About 8am: what's overdue, due today and in the next 3 days. On Sundays, the week ahead and last week's spending. No email on days with nothing to report.</small></span>
        <input type="checkbox" class="switch" data-pref="digest"${digestOn ? ' checked' : ''}>
      </label>
    </section>
    <section class="panel">
      <h2>Family members</h2>
      ${members}
      ${invite}
    </section>
    <section class="panel">
      <h2>Appearance</h2>
      <div class="seg full" role="group" aria-label="Theme">
        ${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-act="theme" data-v="${v}" aria-pressed="${theme === v}">${l}</button>`).join('')}
      </div>
    </section>
    <section class="panel">
      <h2>Archive</h2>
      ${archiveList}
    </section>
    <section class="panel">
      <h2>Account</h2>
      <div class="member">${avatar(me())}<div class="who-info">${esc(S.data.me.name)}<small>${esc(me())}</small></div>
        <button class="btn sm" data-act="signout">Sign out</button></div>
      ${installRowHTML()}
      <div class="member"><div class="who-info">Sync<small>${esc(S.queue.length ? `${S.queue.length} change${S.queue.length === 1 ? '' : 's'} still saving` : S.syncedAt ? `Up to date as of ${fmtClock(S.syncedAt)}` : 'Not synced yet')}</small></div>
        <button class="btn sm" data-act="reload" data-busy>Refresh</button></div>
      <details class="diag"><summary>Details</summary>${syncLine()}</details>
    </section>`;
}

const HELP_HTML = `
<details><summary>The four kinds of items</summary><div class="answer">
  <p><b>Upkeep</b> is recurring home maintenance done by a vendor, like aircon cleaning or the grease trap.</p>
  <p><b>Bills</b> have a due date and an amount. When you mark one paid, you log what was paid and who paid it.</p>
  <p><b>Events</b> are birthdays, anniversaries and other yearly dates. They don't need ticking off. They appear in the list when they're ${EVENT_HORIZON_DAYS} days away, and always in the Month view.</p>
  <p><b>Tasks</b> are anything else with a date, one-off or repeating.</p>
</div></details>
<details><summary>Two ways to repeat</summary><div class="answer">
  <p><b>On a schedule</b> keeps the same rhythm: every month on the 15th, every quarter, every week. Paying late doesn't move the next due date. Use this for bills.</p>
  <p><b>After completion</b> counts from the day it's actually done. If the aircon is cleaned 10 days late, the next cleaning moves 10 days later too. Use this for upkeep.</p>
</div></details>
<details><summary>Upkeep that needs a vendor booking</summary><div class="answer">
  <p>Choose <b>Book a vendor first</b> when adding upkeep. Homebase reminds you to book a set number of days before the service is due.</p>
  <ol><li>When you've booked, tap <b>I've booked it</b> and enter the appointment date.</li>
  <li>After the job, tap <b>It's done</b>. The date you enter sets when the next one is due.</li></ol>
</div></details>
<details><summary>Ticking things off, and undoing</summary><div class="answer">
  <p>Tap the circle on the left of an item to mark it done, or paid at its usual amount. On a "Book the vendor" item, the circle opens the booking form instead. To log a different amount, a note or another date, open the item and tap <b>It's done</b> or <b>Mark paid</b>.</p>
  <p>Anyone assigned to an item can tick it off. If nobody is assigned, anyone can, and the admin can tick off anything.</p>
  <p>Marked something by mistake? Tap <b>Undo</b> in the message that appears, or open the item and tap <b>Undo</b> (or <b>Mark unpaid</b> for a bill) on the newest record in its history. The item goes back exactly as it was, including its due date and booking.</p>
</div></details>
<details><summary>Archiving and deleting</summary><div class="answer">
  <p>Archiving hides an item without losing its history. Restore it anytime from the Archive below. Only the admin can delete permanently.</p>
</div></details>
<details><summary>Why the list sometimes updates a moment after opening</summary><div class="answer">
  <p>Homebase shows the copy saved on this phone right away, then checks for changes from the rest of the family. Your own changes appear immediately and save in the background. The thin bar at the top means it's working. If you close the app before a change finishes saving, it continues the next time you open Homebase. Signing out removes the saved copy from this phone.</p>
</div></details>
<details><summary>Shopping lists</summary><div class="answer">
  <p>Open <b>Lists</b> and type an item. Add a store with <b>@</b> and a quantity or note after a comma: <b>Eggs, 2 dozen @S&amp;R</b>. Paste several lines to add them all at once.</p>
  <p>Homebase remembers where you bought each item, so next time "Eggs" goes under S&amp;R by itself. Items with no store go under <b>Anywhere</b>.</p>
  <p>Tap an item to tick it off. <b>Clear bought</b> removes ticked items, and the chips under <b>Again?</b> add recent items back with one tap. Ticks made without signal save once your phone is back online.</p>
  <p><b>Sorting:</b> choose Store, My order, A–Z or Newest. In Store and My order, drag an item by its ≡ handle to put it where you want; in Store view, dragging it into another store's group moves it to that store. The order is shared with the family.</p>
</div></details>
<details><summary>Payments and spending</summary><div class="answer">
  <p>Bills ask for the amount when you mark them paid. Upkeep and tasks can log an amount too: fill in <b>Amount paid</b> when you tap <b>It's done</b>, or leave it empty if nothing was paid. A usual cost on the item fills it in for you.</p>
  <p>The <b>Money</b> tab totals everything paid in the chosen month, quarter or year. Under <b>Payments</b>, filter by item, category or who paid, and sort by date or amount. The app keeps the last 13 months on your phone; going further back shows a button to load older payments. Every record is also in the <b>Completions</b> tab of the Google Sheet.</p>
</div></details>
<details><summary>Google Calendar</summary><div class="answer">
  <p>Every item appears on the shared family calendar as one event at its next date, with a link back here. People assigned to an item are added as guests, so it also shows on their own calendar.</p>
  <p><b>Colours:</b> each kind of item keeps its own colour. Anything past its date and not done turns red with <b>Overdue:</b> in front. When something is done or paid, its event stays on the date it was due, turns grey and gets a ✓, and the next one gets a fresh event. The Month view here shows the same.</p>
  <p><b>Changes in Calendar come back here:</b> drag an event to a new date to reschedule that one time, or edit its title or notes. Deleting an upcoming event skips that occurrence. Undo it from the item's history here. Grey done records can be moved or deleted in Calendar without changing anything here. Birthdays and other yearly dates can't be moved from Calendar.</p>
  <p><b>Adding from Calendar:</b> create an event with <b>#home</b> in the title, and it becomes a one-off task here, assigned to you.</p>
  <p><b>On the admin's calendar,</b> bills remind at 9am the day before they're due, and "Book vendor" events sit at 9am on the book-by day with a reminder then. Booked appointments, tasks and family dates use your calendar's usual reminders.</p>
  <p><b>Reminders are personal,</b> so everyone else turns them on once: on calendar.google.com, open the shared calendar's <b>Settings and sharing</b>, then add notifications under <b>Event notifications</b> and <b>All-day event notifications</b>.</p>
  <p><b>Not seeing events on your own calendar?</b> In Google Calendar settings, under <b>Events from Gmail</b> and <b>Add invitations to my calendar</b>, choose an option that includes invitations from people you know.</p>
</div></details>
<details><summary>Emails and reminders</summary><div class="answer">
  <p><b>Daily summary:</b> at about 8am, Homebase emails you what's overdue, due today and due in the next 3 days, plus family dates this week. On Sundays it covers the whole week ahead and what was spent last week. It skips days with nothing to report. Turn it off under <b>More</b>.</p>
  <p><b>Remind:</b> open an item assigned to someone else and tap <b>Remind</b> to email them about it. One reminder per item every 6 hours.</p>
  <p class="soon">Phone notifications come in a later update. On iPhone they'll only work when Homebase is on the Home Screen: in Safari, tap Share, then <b>Add to Home Screen</b>.</p>
</div></details>`;

function openHelp() {
  openSheet(`${sheetHead('How Homebase works')}<div class="sheet-body help">${HELP_HTML}</div>`);
}

/* ================= Sheets (full-screen on phones) ================= */
const sheets = [];

function openSheet(html, opts = {}) {
  const el = document.createElement('div');
  el.className = 'sheet' + (opts.small ? ' small' : '');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.innerHTML = `<div class="sheet-panel">${html}</div>`;
  $('#sheets').appendChild(el);
  sheets.push(el);
  document.body.classList.add('sheet-open');
  el.addEventListener('click', (ev) => { if (ev.target === el) closeSheet(); });
  requestAnimationFrame(() => el.classList.add('in'));
  if (opts.onMount) opts.onMount(el);
  return el;
}

function closeSheet() {
  const el = sheets.pop();
  if (!el) return;
  el.classList.remove('in');
  setTimeout(() => el.remove(), 200);
  if (!sheets.length) {
    document.body.classList.remove('sheet-open');
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }
}
function closeAllSheets() { while (sheets.length) closeSheet(); }

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheets.length) closeSheet(); });

function sheetHead(title, right = '') {
  return `<header class="sheet-head"><button class="icon" data-act="close" aria-label="Close">${ICON.x}</button><h2>${esc(title)}</h2>${right}</header>`;
}

/* ----- Detail ----- */

/** Plain-language status for the top of an item: what state it's in right now. */
function statusFor(i, v) {
  if (i.status === 'done') return { label: 'Finished', detail: 'This one-off item is done.', tone: 'ok' };
  if (i.status === 'archived') return { label: 'Archived', detail: 'Hidden from the schedule. Restore it to bring it back.', tone: '' };
  const late = v.date < today() && i.type !== 'event';
  const relText = (d) => { const r = rel(d); return /^(Today|Tomorrow|In |\d)/.test(r) ? r.toLowerCase() : r; };
  const when = (d, t) => `${fmtLong(d)}${t ? ', ' + fmtTime(t) : ''} (${relText(d)})`;
  if (i.type === 'event') return { label: rel(v.date), detail: `${fmtLong(v.date)}${v.note ? '. ' + v.note : ''}`, tone: '' };
  if (v.stage === 'to_book') {
    return { label: late ? 'Not booked yet, overdue' : 'Not booked yet', detail: `Book by ${when(v.date)}. Service due ${fmtLong(i.dueDate)}.`, tone: late ? 'late' : '' };
  }
  if (v.stage === 'booked') {
    return { label: 'Booked', detail: `${when(i.apptDate, i.apptTime)}${i.vendorName ? ' with ' + i.vendorName : ''}.`, tone: 'ok' };
  }
  if (i.type === 'bill') {
    const last = S.data.completions.filter((c) => c.itemId === i.id && c.kind === 'done')
      .sort((a, b) => b.doneDate.localeCompare(a.doneDate))[0];
    const lastText = last ? ` Last paid ${fmtShort(last.doneDate)}${last.amount !== '' ? ', ' + peso(last.amount) : ''}.` : '';
    return { label: late ? 'Not paid, overdue' : 'Not paid yet', detail: `Due ${when(i.dueDate)}.${lastText}`, tone: late ? 'late' : '' };
  }
  return { label: late ? 'Overdue' : 'To do', detail: `Due ${when(i.dueDate, i.dueTime)}.`, tone: late ? 'late' : '' };
}

/** The newest record for an item, which is the only one that can be undone. */
function latestCompletion(itemId) {
  // Newest by time; records saved in the same second fall back to the order they were saved.
  return S.data.completions.filter((c) => c.itemId === itemId)
    .reduce((best, x) => (!best || String(x.at) >= String(best.at) ? x : best), null);
}
function canUndo(c) {
  const i = itemById(c.itemId);
  const latest = latestCompletion(c.itemId);
  if (!latest || latest.id !== c.id || !c.prev) return false;
  return isAdmin() || c.by === me() || (!!i && (assignees(i).length === 0 || assignees(i).includes(me())));
}

function openDetail(id) {
  const i = itemById(id);
  if (!i) { toast('That item no longer exists.', true); return; }
  const v = view(i);
  const st = statusFor(i, v);
  const facts = [];

  if (i.type === 'event') facts.push(['Original date', fmtLong(i.eventDate)]);
  facts.push(['Repeats', describeRecur(i)]);
  facts.push(['Assigned to', assignees(i).length ? assignees(i).map(displayName).map(esc).join(', ') : 'Anyone']);
  if (i.type === 'bill') {
    if (i.category) facts.push(['Category', esc(i.category)]);
    if (i.amount) facts.push(['Usual amount', peso(i.amount)]);
  } else if (i.type !== 'event' && i.amount) {
    facts.push(['Usual cost', `${peso(i.amount)} · ${esc(spendCategory(i))}`]);
  }
  if (i.type === 'upkeep' && (i.vendorName || i.vendorPhone)) {
    const tel = i.vendorPhone ? `<a href="tel:${esc(i.vendorPhone.replace(/[^\d+]/g, ''))}">${esc(i.vendorPhone)}</a>` : '';
    facts.push(['Vendor', [esc(i.vendorName), tel].filter(Boolean).join('<br>')]);
  }

  // All actions share one neutral style; the status above says what state the item is in.
  const acts = [];
  if (canComplete(i)) {
    if (v.stage === 'to_book') {
      acts.push('<button class="btn" data-act="book">I\'ve booked it</button>');
      acts.push('<button class="btn" data-act="done">It\'s done</button>');
    } else if (v.stage === 'booked') {
      acts.push('<button class="btn" data-act="done">It\'s done</button>');
      acts.push('<button class="btn" data-act="book">Change booking</button>');
      acts.push('<button class="btn" data-act="unbook">Not booked after all</button>');
    } else {
      acts.push(`<button class="btn" data-act="done">${i.type === 'bill' ? 'Mark paid' : 'It\'s done'}</button>`);
    }
    if (i.recurMode !== 'none') acts.push('<button class="btn quiet" data-act="skip">Skip this one</button>');
  }

  const hist = allCompletions().filter((c) => c.itemId === id)
    .sort((a, b) => b.doneDate.localeCompare(a.doneDate) || String(b.at).localeCompare(String(a.at)));
  const paid = hist.filter((c) => c.kind === 'done' && c.amount !== '').slice(0, 12).reverse();
  let spark = '';
  if (i.type === 'bill' && paid.length >= 2) {
    const vals = paid.map((c) => Number(c.amount));
    const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
    const pts = vals.map((val, k) => [8 + (k * 304) / (vals.length - 1), 48 - ((val - lo) / span) * 40]);
    spark = `<svg class="spark" viewBox="0 0 320 56" role="img" aria-label="Amounts paid over time, from ${peso(lo)} to ${peso(hi)}">
      <polyline points="${pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ')}"/>
      ${pts.map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.5"/>`).join('')}</svg>`;
  }
  const histHTML = hist.length ? `<h3 class="section-h">History</h3>${spark}<ul class="hist">${hist.map((c) => {
    const paid = c.amount !== '' ? `Paid ${peso(c.amount)}${c.paidBy ? ' by ' + esc(displayName(c.paidBy)) : ''}` : '';
    const what = c.kind === 'skipped' ? 'Skipped' : i.type === 'bill' ? (paid || 'Paid') : paid ? `Done · ${paid.charAt(0).toLowerCase() + paid.slice(1)}` : 'Done';
    let btn = '';
    if (canUndo(c)) {
      const label = c.kind === 'done' && i.type === 'bill' ? 'Mark unpaid' : 'Undo';
      btn = `<button class="btn sm quiet" data-act="undo-comp" data-cid="${c.id}">${label}</button>`;
    } else if (isAdmin() || c.by === me()) {
      btn = `<button class="icon" data-act="del-comp" data-cid="${c.id}" aria-label="Remove this record">${ICON.x}</button>`;
    }
    return `<li><span class="what">${what}<small>${fmtLong(c.doneDate)}, logged by ${esc(displayName(c.by))}${c.note ? '. ' + esc(c.note) : ''}</small></span>${btn}</li>`;
  }).join('')}</ul>` : '';

  const others = assignees(i).filter((e) => e !== me())
    .filter((e) => { const u = S.data.users.find((x) => x.email === e); return u && u.status === 'active'; });
  const remind = i.status === 'active' && others.length
    ? `<button class="btn quiet" data-act="remind">Remind ${esc(others.map((e) => displayName(e).split(' ')[0]).join(' and '))}</button>` : '';
  const manage = i.status === 'active'
    ? `<div class="actions" style="margin-top:18px"><button class="btn" data-act="edit">Edit</button>${remind}<button class="btn quiet danger" data-act="archive">Archive</button></div>`
    : `<div class="actions" style="margin-top:18px"><button class="btn" data-act="restore" data-id="${i.id}">${i.status === 'done' ? 'Reopen' : 'Restore'}</button></div>`;

  openSheet(`${sheetHead(TYPES[i.type].label)}
    <div class="sheet-body t-${i.type}" data-item="${i.id}">
      <div class="detail-title"><div><h3>${esc(i.title)}</h3></div></div>
      <div class="status${st.tone ? ' ' + st.tone : ''}" role="status"><b>${esc(st.label)}</b><span>${esc(st.detail)}</span></div>
      ${acts.length ? `<div class="actions">${acts.join('')}</div>` : ''}
      <dl class="facts" style="margin-top:18px">${facts.map(([k, val]) => `<div><dt>${k}</dt><dd>${val}</dd></div>`).join('')}</dl>
      ${i.notes ? `<p class="notes">${esc(i.notes)}</p>` : ''}
      ${histHTML}
      ${manage}
    </div>`);
}

/* ----- Mark done / paid ----- */
function openComplete(i) {
  const isBill = i.type === 'bill';
  const users = activeUsers();
  const afterNote = i.recurMode === 'after' ? `<p class="hint">The next one will be due ${i.afterDays} days after this date.</p>` : '';
  const html = `${sheetHead(isBill ? 'Mark paid' : "It's done")}
    <form id="complete-form" class="sheet-body form" data-id="${i.id}" data-cid="${rid('c')}" novalidate>
      <p style="margin:0;font-weight:600">${esc(i.title)}</p>
      <div class="two-col">
        <label class="field"><span>${isBill ? 'Amount paid (₱)' : 'Amount paid (₱, optional)'}</span><input name="amount" type="number" inputmode="decimal" step="0.01" min="0" value="${esc(i.amount || '')}" placeholder="${isBill ? '' : 'Leave empty if nothing was paid'}"></label>
        <label class="field"><span>Paid by</span><select name="paidBy">${users.map((u) => `<option value="${esc(u.email)}"${u.email === me() ? ' selected' : ''}>${esc(displayName(u.email))}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>${isBill ? 'Date paid' : 'Date done'}</span><input name="doneDate" type="date" required value="${today()}">${afterNote}</label>
      <label class="field"><span>Note (optional)</span><input name="note" autocomplete="off"></label>
      <button class="btn primary" type="submit">${isBill ? 'Mark paid' : 'Save'}</button>
    </form>`;
  openSheet(html, { small: true });
}

/* ----- Book ----- */
function openBook(i) {
  const html = `${sheetHead(i.stage === 'booked' ? 'Change booking' : "I've booked it")}
    <form id="book-form" class="sheet-body form" data-id="${i.id}" novalidate>
      <p style="margin:0;font-weight:600">${esc(i.title)}</p>
      <div class="two-col">
        <label class="field"><span>Appointment date</span><input name="apptDate" type="date" required value="${esc(i.apptDate || i.dueDate)}"></label>
        <label class="field"><span>Time (optional)</span><input name="apptTime" type="time" value="${esc(i.apptTime || '')}"></label>
      </div>
      <button class="btn primary" type="submit">Save booking</button>
    </form>`;
  openSheet(html, { small: true });
}

/* ----- Add / edit ----- */
/** Starting points for common household items; everything can be changed before saving. */
const PRESETS = [
  { title: 'Aircon cleaning', type: 'upkeep', flow: 'two', leadDays: '14', recurMode: 'after', afterDays: '90', category: 'Household services' },
  { title: 'Grease trap cleaning', type: 'upkeep', flow: 'two', leadDays: '7', recurMode: 'after', afterDays: '90', category: 'Household services' },
  { title: 'Deep cleaning', type: 'upkeep', flow: 'two', leadDays: '14', recurMode: 'after', afterDays: '180', category: 'Household services' },
  { title: 'Meralco', type: 'bill', recurMode: 'fixed', freq: 'monthly', interval: '1', category: 'Utilities' },
  { title: 'Water', type: 'bill', recurMode: 'fixed', freq: 'monthly', interval: '1', category: 'Utilities' },
  { title: 'Internet', type: 'bill', recurMode: 'fixed', freq: 'monthly', interval: '1', category: 'Internet & phone' },
  { title: 'Condo dues', type: 'bill', recurMode: 'fixed', freq: 'monthly', interval: '1', category: 'Condo dues' },
  { title: 'Birthday', type: 'event', eventKind: 'birthday', showYears: 'yes' },
];

function openTypePicker() {
  const tiles = Object.entries(TYPES).map(([k, t]) => `<button class="type-tile t-${k}" data-act="add-type" data-v="${k}"><b>${t.label}</b><span>${t.hint}</span></button>`).join('');
  const quick = PRESETS.map((p, k) => `<button class="chip t-${p.type}" data-act="add-preset" data-v="${k}"><span class="dot"></span>${esc(p.title)}</button>`).join('');
  openSheet(`${sheetHead('Add')}<div class="sheet-body">
    <div class="type-grid">${tiles}</div>
    <h3 class="section-h">Quick start</h3>
    <div class="chips presets">${quick}</div>
    <p class="hint">Fills in a typical schedule you can change before saving.</p>
  </div>`, { small: true });
}

function openForm(type, it, preset) {
  const e = it || preset || {};
  type = it ? it.type : type;
  const assigned = new Set(it ? assignees(it) : [me()]);
  const recur = e.recurMode && e.recurMode !== 'yearly' ? e.recurMode : (type === 'bill' ? 'fixed' : type === 'upkeep' ? 'after' : 'none');
  const flow = e.flow || 'two';
  const placeholders = { upkeep: 'Aircon cleaning', bill: 'Meralco', event: "Mama's birthday", task: 'Renew car registration' };

  const dueLabel = type === 'upkeep' ? 'Service due' : 'Due date';
  const dueFields = type === 'event' ? '' : `<div class="two-col">
      <label class="field"><span>${dueLabel}</span><input name="dueDate" type="date" required value="${esc(e.dueDate || today())}"></label>
      ${type === 'task' ? `<label class="field"><span>Time (optional)</span><input name="dueTime" type="time" value="${esc(e.dueTime || '')}"></label>` : '<span></span>'}
    </div>`;

  const eventFields = type !== 'event' ? '' : `
    <label class="field"><span>Kind</span><select name="eventKind">
      ${[['birthday', 'Birthday'], ['anniversary', 'Anniversary'], ['other', 'Other yearly date']].map(([v, l]) => `<option value="${v}"${(e.eventKind || 'birthday') === v ? ' selected' : ''}>${l}</option>`).join('')}
    </select></label>
    <label class="field"><span>Date</span><input name="eventDate" type="date" required value="${esc(e.eventDate || '')}"><span class="hint">Use the original date, such as the birth year or wedding year.</span></label>
    <label class="check"><input type="checkbox" name="showYears" value="yes"${e.showYears !== 'no' ? ' checked' : ''}> Show age or years</label>`;
  const titleValue = preset && preset.title === 'Birthday' ? '' : (e.title || '');

  const catOptions = (cur) => S.data.categories.map((c) => `<option${cur === c ? ' selected' : ''}>${esc(c)}</option>`).join('')
    + (cur && !S.data.categories.includes(cur) ? `<option selected>${esc(cur)}</option>` : '');
  const costFields = type !== 'upkeep' && type !== 'task' ? '' : `<div class="two-col">
      <label class="field"><span>Usual cost (₱, optional)</span><input name="amount" type="number" inputmode="decimal" step="0.01" min="0" value="${esc(e.amount || '')}"></label>
      <label class="field"><span>Spending category</span><select name="category">${catOptions(e.category || DEFAULT_SPEND_CAT[type])}</select></label>
    </div>`;
  const billFields = type !== 'bill' ? '' : `<div class="two-col">
      <label class="field"><span>Usual amount (₱)</span><input name="amount" type="number" inputmode="decimal" step="0.01" min="0" value="${esc(e.amount || '')}"></label>
      <label class="field"><span>Category</span><select name="category">
        ${S.data.categories.map((c) => `<option${e.category === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}
        ${e.category && !S.data.categories.includes(e.category) ? `<option selected>${esc(e.category)}</option>` : ''}
      </select></label>
    </div>`;

  const flowFields = type !== 'upkeep' ? '' : `
    <fieldset class="field"><legend>How it works</legend>
      <div class="seg full">
        <label><input type="radio" name="flow" value="two"${flow === 'two' ? ' checked' : ''}>Book a vendor first</label>
        <label><input type="radio" name="flow" value="one"${flow === 'one' ? ' checked' : ''}>Just a reminder</label>
      </div>
    </fieldset>
    <label class="field" data-show="flow:two"><span>Remind me to book</span>
      <span class="inline"><input class="num" name="leadDays" type="number" inputmode="numeric" min="0" value="${esc(e.leadDays || '14')}"> days before it's due</span></label>`;

  const recurFields = type === 'event' ? '' : `
    <fieldset class="field"><legend>Repeats</legend>
      <div class="seg full">
        <label><input type="radio" name="recurMode" value="none"${recur === 'none' ? ' checked' : ''}>No</label>
        <label><input type="radio" name="recurMode" value="fixed"${recur === 'fixed' ? ' checked' : ''}>On a schedule</label>
        <label><input type="radio" name="recurMode" value="after"${recur === 'after' ? ' checked' : ''}>After done</label>
      </div>
    </fieldset>
    <div class="field" data-show="recurMode:fixed">
      <span class="inline">Every <input class="num" name="interval" type="number" inputmode="numeric" min="1" value="${esc(e.interval || '1')}" aria-label="Interval">
        <select name="freq" aria-label="Unit">${Object.entries(FREQ).map(([k, u]) => `<option value="${k}"${(e.freq || 'monthly') === k ? ' selected' : ''}>${u[1]}</option>`).join('')}</select></span>
      <span class="hint">Keeps the same day each time, even if it's done late.</span>
    </div>
    <div class="field" data-show="recurMode:after">
      <span class="inline"><input class="num" name="afterDays" type="number" inputmode="numeric" min="1" value="${esc(e.afterDays || '90')}" aria-label="Days"> days after it's done</span>
      <span class="hint">The next date counts from the day you mark it done.</span>
    </div>`;

  const vendorFields = type !== 'upkeep' ? '' : `<div class="two-col">
      <label class="field"><span>Vendor (optional)</span><input name="vendorName" autocomplete="off" value="${esc(e.vendorName || '')}"></label>
      <label class="field"><span>Vendor phone</span><input name="vendorPhone" type="tel" inputmode="tel" autocomplete="off" value="${esc(e.vendorPhone || '')}"></label>
    </div>`;

  const people = activeUsers().map((u) => `<label class="chip"><input type="checkbox" name="assignees" value="${esc(u.email)}"${assigned.has(u.email) ? ' checked' : ''}><span>${esc(displayName(u.email))}</span></label>`).join('');

  const html = `${sheetHead(`${it ? 'Edit' : 'New'} ${TYPES[type].label.toLowerCase()}`, '<button class="btn sm primary" type="submit" form="item-form">Save</button>')}
    <form id="item-form" class="sheet-body form t-${type}" data-type="${type}" data-id="${esc(e.id || '')}" data-new-id="${rid('i')}" novalidate>
      <label class="field"><span>Title</span><input name="title" required autocomplete="off" value="${esc(titleValue)}" placeholder="${esc(placeholders[type])}"></label>
      ${eventFields}${flowFields}${dueFields}${billFields}${recurFields}${costFields}
      <fieldset class="field"><legend>${type === 'event' ? 'Who gets reminded' : 'Assigned to'}</legend><div class="chips">${people}</div>
        <span class="hint">${type === 'event' ? 'Optional.' : 'Leave empty to let anyone tick it off.'}</span></fieldset>
      ${vendorFields}
      <label class="field"><span>Notes</span><textarea name="notes" rows="3">${esc(e.notes || '')}</textarea></label>
      <button class="btn primary" type="submit">Save</button>
    </form>`;
  openSheet(html, { onMount: (el) => { const f = $('#item-form', el); syncForm(f); f.addEventListener('change', () => syncForm(f)); } });
}

function syncForm(form) {
  form.querySelectorAll('[data-show]').forEach((el) => {
    const [name, vals] = el.dataset.show.split(':');
    const ctl = form.elements[name];
    el.hidden = !ctl || !vals.split('|').includes(ctl.value);
  });
}

/* ================= Event handling ================= */
document.addEventListener('click', async (ev) => {
  const a = ev.target.closest('[data-act]');
  if (!a || a.tagName === 'SELECT') return;
  const act = a.dataset.act;
  const v = a.dataset.v;
  const sheetItemId = a.closest('[data-item]') && a.closest('[data-item]').dataset.item;

  switch (act) {
    case 'close': closeSheet(); break;
    case 'toast-action': {
      const fn = toastAction && toastAction.fn;
      toastAction = null;
      $('#toast').classList.remove('show');
      if (fn) fn();
      break;
    }
    case 'undo-comp': {
      const c = S.data.completions.find((x) => x.id === a.dataset.cid);
      if (!c) break;
      const i = itemById(c.itemId);
      const label = c.kind === 'done' && i && i.type === 'bill' ? 'Marked unpaid' : 'Undone';
      enqueue('undoCompletion', { id: c.id }, label);
      closeAllSheets(); if (i) openDetail(i.id);
      break;
    }
    case 'install': {
      if (!installPrompt) break;
      const p = installPrompt;
      installPrompt = null;
      try {
        p.prompt(); // must run straight from the tap; each install event can only be used once
        const choice = await p.userChoice;
        if (choice.outcome !== 'accepted') toast('Not installed. Chrome will offer it again later.');
      } catch (e) {
        toast("Couldn't open the install dialog. Use Chrome's menu, then Install app.", true);
      }
      render();
      break;
    }
    case 'install-hide':
      store.set('hb_install_hidden', '1');
      toast('Hidden. You can still install from More.');
      render(); break;
    case 'reload': if (S.data) refresh(); else load(); break;
    case 'noop': break;
    case 'list-pick': S.list.id = v; S.list.store = ''; store.set('hb_list', v); render(); break;
    case 'list-store': S.list.store = v; render(); break;
    case 'list-manage': openListManage(); break;
    case 'list-toggle': {
      const x = (S.data.listItems || []).find((y) => y.id === a.dataset.id);
      if (x) enqueue('toggleListItem', { id: x.id, checked: x.checked !== 'yes' });
      break;
    }
    case 'list-edit': openListItemEdit(a.dataset.id); break;
    case 'list-item-del': {
      const x = (S.data.listItems || []).find((y) => y.id === a.dataset.id);
      if (!x) break;
      const back = { id: rid('x'), listId: x.listId, name: x.name, store: x.store, qty: x.qty };
      closeAllSheets();
      enqueue('deleteListItem', { id: x.id }, `Removed ${x.name}`, () => enqueue('addListItems', { items: [back] }, `Added ${x.name} back`));
      break;
    }
    case 'list-clear': {
      const list = currentList();
      if (!list) break;
      const gone = listItemsOf(list.id).filter((x) => x.checked === 'yes')
        .map((x) => ({ id: rid('x'), listId: x.listId, name: x.name, store: x.store, qty: x.qty }));
      enqueue('clearChecked', { listId: list.id }, `Cleared ${gone.length} bought`,
        () => enqueue('addListItems', { items: gone }, 'Restored as still to buy'));
      break;
    }
    case 'list-again': addListLines(v); break;
    case 'list-rename': {
      const l = activeLists().find((x) => x.id === a.dataset.id);
      const name = l && prompt('Rename list', l.name);
      if (name && name.trim() && name.trim() !== l.name) { enqueue('saveList', { id: l.id, name: name.trim().slice(0, 40) }, 'List renamed'); closeAllSheets(); openListManage(); }
      break;
    }
    case 'list-delete': {
      const l = activeLists().find((x) => x.id === a.dataset.id);
      if (!l || !confirm(`Delete the ${l.name} list and everything on it?`)) break;
      enqueue('deleteList', { id: l.id }, 'List deleted');
      closeAllSheets(); openListManage();
      break;
    }
    case 'tab':
      S.tab = a.dataset.tab;
      if (S.tab === 'lists') S.list.store = '';
      render(); window.scrollTo(0, 0); break;
    case 'help': openHelp(); break;
    case 'who': S.who = v; store.set('hb_who', v); render(); break;
    case 'type': S.typeFilter = v; render(); break;
    case 'open': openDetail(a.dataset.id); break;
    case 'home-view': S.homeView = v; store.set('hb_view', v); render(); break;
    case 'recent-more': S.recentAll = !S.recentAll; render(); break;
    case 'quick-done': {
      const i = itemById(a.dataset.id);
      if (!i || !canComplete(i)) break;
      if (view(i).stage === 'to_book') { openBook(i); break; } // booking needs a date
      const cid = rid('c');
      const isBill = i.type === 'bill';
      const amt = i.amount && !isNaN(Number(i.amount)) ? i.amount : '';
      enqueue('complete', { id: i.id, cid, doneDate: today(), amount: amt, paidBy: me(), useUsual: false },
        `${i.title} ${isBill ? 'paid' : 'done'}${amt ? ' · ' + peso(amt) : ''}`,
        () => enqueue('undoCompletion', { id: cid }, isBill ? 'Marked unpaid' : 'Undone'));
      break;
    }
    case 'go-bills': S.tab = 'home'; S.homeView = 'list'; S.typeFilter = 'bill'; render(); window.scrollTo(0, 0); break;
    case 'cats-edit': openCategories(); break;
    case 'load-older': {
      const from = a.dataset.from;
      a.disabled = true;
      try {
        const j = await api('history', { from }, { raw: true, retry: true });
        const seen = new Set(S.older.map((c) => c.id));
        S.older = S.older.concat((j.history || []).filter((c) => !seen.has(c.id)));
        S.olderFrom = from;
        render();
      } catch (e) { handleErr(e); a.disabled = false; }
      break;
    }
    case 'remind': {
      const i = itemById(sheetItemId);
      if (!i) break;
      a.disabled = true;
      try {
        const j = await api('remind', { id: i.id }, { raw: true });
        toast(`Reminder emailed to ${(j.sentTo || []).join(' and ')}`);
      } catch (e) { handleErr(e); }
      a.disabled = false;
      break;
    }
    case 'list-sort': S.list.sort = v; store.set('hb_list_sort', v); render(); break;
    case 'add-preset': {
      const pre = PRESETS[Number(v)];
      if (!pre) break;
      closeSheet();
      openForm(pre.type, null, pre);
      break;
    }

    case 'cal-prev':
    case 'cal-next':
      S.cal.cursor = addMonths(S.cal.cursor, act === 'cal-next' ? 1 : -1);
      S.cal.selected = S.cal.cursor;
      render(); break;
    case 'cal-today': S.cal.cursor = today(); S.cal.selected = today(); render(); break;
    case 'cal-day':
      S.cal.selected = a.dataset.d;
      if (a.dataset.d.slice(0, 7) !== S.cal.cursor.slice(0, 7)) S.cal.cursor = a.dataset.d;
      render(); break;

    case 'bill-period': S.bills.period = v; render(); break;
    case 'bill-prev':
    case 'bill-next': {
      const step = { month: 1, quarter: 3, year: 12 }[S.bills.period];
      S.bills.cursor = addMonths(S.bills.cursor, act === 'bill-next' ? step : -step);
      render(); break;
    }
    case 'bill-cat':
      if (!v) S.bills.cats = [];
      else S.bills.cats = S.bills.cats.includes(v) ? S.bills.cats.filter((c) => c !== v) : [...S.bills.cats, v];
      render(); break;

    case 'add':
      if (S.tab === 'lists' && $('#list-add textarea')) { window.scrollTo(0, 0); $('#list-add textarea').focus(); break; }
      openTypePicker(); break;
    case 'add-type': closeSheet(); openForm(v); break;
    case 'edit': openForm(null, itemById(sheetItemId)); break;
    case 'done': openComplete(itemById(sheetItemId)); break;
    case 'book': openBook(itemById(sheetItemId)); break;
    case 'unbook': {
      const it = itemById(sheetItemId);
      const prev = { id: it.id, apptDate: it.apptDate, apptTime: it.apptTime || '' };
      closeAllSheets();
      enqueue('unbook', { id: it.id }, 'Marked not booked', () => enqueue('book', prev, 'Booking restored'));
      break;
    }
    case 'skip': {
      if (!confirm('Skip this one? It moves to the next due date without logging it as done.')) break;
      const cid = rid('c');
      closeAllSheets();
      enqueue('skip', { id: sheetItemId, cid }, 'Skipped', () => enqueue('undoCompletion', { id: cid }, 'Undone'));
      break;
    }
    case 'archive': {
      const id = sheetItemId;
      closeAllSheets();
      enqueue('archiveItem', { id }, 'Archived', () => enqueue('restoreItem', { id }, 'Restored'));
      break;
    }
    case 'restore':
      closeAllSheets(); enqueue('restoreItem', { id: a.dataset.id }, 'Restored');
      break;
    case 'purge':
      if (!confirm('Delete this item permanently? Its history stays in the spreadsheet, but the item is gone.')) break;
      enqueue('deleteItem', { id: a.dataset.id }, 'Deleted');
      break;
    case 'del-comp':
      if (!confirm('Remove this record? The next due date will not change.')) break;
      enqueue('deleteCompletion', { id: a.dataset.cid }, 'Record removed');
      closeAllSheets(); if (sheetItemId) openDetail(sheetItemId);
      break;

    case 'theme': store.set('hb_theme', v); applyTheme(); render(); break;
    case 'signout':
      if (S.queue.length && !confirm(`${S.queue.length} change${S.queue.length === 1 ? " hasn't" : "s haven't"} saved yet and will be lost. Sign out anyway?`)) break;
      signOut(); break;
    case 'cat-del':
      if (!confirm(`Remove the "${v}" category? Past payments keep it.`)) break;
      enqueue('saveCategories', { categories: S.data.categories.filter((c) => c !== v) }, 'Category removed');
      closeAllSheets(); openCategories();
      break;
    case 'user-reinvite':
      enqueue('inviteUser', {
        email: a.dataset.email, resend: true,
        role: (S.data.users.find((u) => u.email === a.dataset.email) || {}).role,
      }, 'Sending invite');
      break;
    case 'user-remove':
      if (!confirm(`Remove ${displayName(a.dataset.email)}? They won't be able to sign in.`)) break;
      enqueue('removeUser', { email: a.dataset.email }, 'Member removed');
      break;
    default: break;
  }
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.matches('select[data-pay]')) { S.bills[t.dataset.pay] = t.value; render(); return; }
  if (t.matches('select[data-act="user-role"]')) { enqueue('updateUser', { email: t.dataset.email, role: t.value }, 'Role updated'); return; }
  if (t.matches('input[data-pref="digest"]')) {
    const on = t.checked;
    enqueue('setPrefs', { digest: on ? 'on' : 'off' }, on ? 'Daily email on' : 'Daily email off');
  }
});

// Lists quick-add: Enter adds, Shift+Enter makes a new line; the box grows with pasted lines.
document.addEventListener('keydown', (ev) => {
  if (ev.target.matches && ev.target.matches('#list-add textarea') && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    ev.target.form.requestSubmit();
  }
});
document.addEventListener('input', (ev) => {
  if (ev.target.matches && ev.target.matches('#list-add textarea')) {
    ev.target.style.height = 'auto';
    ev.target.style.height = Math.min(ev.target.scrollHeight, 180) + 'px';
  }
});

document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  ev.preventDefault();
  const fd = new FormData(f);

  if (f.id === 'item-form') {
    const type = f.dataset.type;
    const item = { type };
    for (const [k, val] of fd.entries()) if (k !== 'assignees') item[k] = String(val).trim();
    item.assignees = fd.getAll('assignees').join(',');
    item.id = f.dataset.id || f.dataset.newId;
    if (type === 'event') item.showYears = fd.get('showYears') ? 'yes' : 'no';
    if (!item.title) { toast('Give it a title.', true); f.elements.title.focus(); return; }
    if (type === 'event' ? !item.eventDate : !item.dueDate) { toast('Pick a date.', true); return; }
    if (item.recurMode === 'after' && !(Number(item.afterDays) >= 1)) { toast('Enter how many days after it is done.', true); return; }
    if (item.amount && isNaN(Number(item.amount))) { toast('The amount should be a number.', true); return; }
    closeAllSheets();
    enqueue('saveItem', { item }, f.dataset.id ? 'Changes saved' : `${TYPES[type].label} added`);
  }

  if (f.id === 'list-add') {
    const box = f.elements.text;
    if (addListLines(box.value)) {
      box.value = '';
      box.style.height = 'auto';
      const again = $('#list-add textarea');
      if (again) again.focus();
    }
    return;
  }

  if (f.id === 'list-item-form') {
    const name = String(fd.get('name') || '').trim();
    if (!name) { toast('Give the item a name.', true); return; }
    closeAllSheets();
    enqueue('updateListItem', { id: f.dataset.id, name, qty: String(fd.get('qty') || '').trim(), store: String(fd.get('store') || '').trim() }, 'Saved');
    return;
  }

  if (f.id === 'list-new') {
    const name = String(fd.get('name') || '').trim().slice(0, 40);
    if (!name) return;
    const id = rid('l');
    S.list.id = id; store.set('hb_list', id);
    closeAllSheets();
    enqueue('saveList', { id, name }, `${name} list added`);
    return;
  }

  if (f.id === 'complete-form') {
    const i = itemById(f.dataset.id);
    const payload = { id: f.dataset.id, cid: f.dataset.cid, doneDate: fd.get('doneDate') || today(), note: fd.get('note') || '' };
    payload.amount = String(fd.get('amount') || '').trim();
    payload.paidBy = fd.get('paidBy');
    payload.useUsual = false; // the form already shows the usual amount; an emptied box means nothing was paid
    if (payload.amount && isNaN(Number(payload.amount))) { toast('The amount should be a number.', true); return; }
    closeAllSheets();
    enqueue('complete', payload, i.type === 'bill' ? 'Marked paid' : 'Marked done',
      () => enqueue('undoCompletion', { id: payload.cid }, i.type === 'bill' ? 'Marked unpaid' : 'Undone'));
  }

  if (f.id === 'book-form') {
    if (!fd.get('apptDate')) { toast('Pick the appointment date.', true); return; }
    const it = itemById(f.dataset.id);
    const wasBooked = it.stage === 'booked' && it.apptDate;
    const prev = { id: it.id, apptDate: it.apptDate, apptTime: it.apptTime || '' };
    closeAllSheets();
    enqueue('book', { id: it.id, apptDate: fd.get('apptDate'), apptTime: fd.get('apptTime') || '' }, wasBooked ? 'Booking changed' : 'Marked booked',
      () => (wasBooked ? enqueue('book', prev, 'Booking restored') : enqueue('unbook', { id: it.id }, 'Marked not booked')));
  }

  if (f.id === 'invite-form') {
    const email = String(fd.get('email') || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('Enter a valid email address.', true); return; }
    enqueue('inviteUser', { email, name: String(fd.get('name') || '').trim(), role: fd.get('role') }, 'Sending invite');
    f.reset();
  }

  if (f.id === 'cat-form') {
    const cat = String(fd.get('cat') || '').trim();
    if (!cat) return;
    if (S.data.categories.some((c) => c.toLowerCase() === cat.toLowerCase())) { toast('That category already exists.', true); return; }
    enqueue('saveCategories', { categories: [...S.data.categories, cat] }, 'Category added');
    closeAllSheets(); openCategories();
  }
});

boot();
