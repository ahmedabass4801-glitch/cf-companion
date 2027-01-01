'use strict';
/* Codeforces Companion - one page, no build step, no libraries, no backend. */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const canFile = 'showSaveFilePicker' in window;
const types = [{ description: 'Data file', accept: { 'application/json': ['.json'] } }];
const blank = () => ({ app: 'cf-companion', me: '', friends: [], users: {}, general: [] });
const RATING_TTL = 30 * 60e3; // refresh the rating history at most twice an hour
let data = null, file = null, error = '', filter = {}, filtersOpen = false, busy = false, writing = Promise.resolve();

/* ---------- storage: the file handle (or, without file support, the data) lives in IndexedDB ---------- */
function idb(mode, fn) {
  return new Promise((ok, no) => {
    const open = indexedDB.open('cf-companion', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => no(open.error);
    open.onsuccess = () => {
      const t = open.result.transaction('kv', mode), r = fn(t.objectStore('kv'));
      t.oncomplete = () => ok(r.result); t.onerror = () => no(t.error);
    };
  });
}
const get = k => idb('readonly', s => s.get(k));
const put = (k, v) => idb('readwrite', s => s.put(v, k));

function parse(text) {
  if (!text.trim()) return blank();
  const d = JSON.parse(text);
  if (d.app !== 'cf-companion') throw new Error('This is not a Codeforces Companion data file.');
  return d;
}
function save() {
  const text = JSON.stringify(data);
  writing = writing.then(async () => {
    if (!canFile) return put('data', text);
    const w = await file.createWritable(); await w.write(text); await w.close();
  }).catch(e => { error = 'Could not save: ' + e.message; render(); });
  return writing;
}
async function useFile(handle) {
  const d = parse(await (await handle.getFile()).text()); // a wrong file is never overwritten
  file = handle; data = d;
  await put('file', handle);
  await save(); start();
}
function start() { error = ''; render(true); checkGeneralSolves(); maybeSync(); }
/* keeps the "synced ... ago" line current without touching the network */
setInterval(() => { if (data && data.me && !busy) fillHeader(); }, 60000);

/* ---------- Codeforces ---------- */
let lastCall = 0;
/* Every way a call can fail is named here, so the page can say what actually happened
   instead of showing the browser's bare "Failed to fetch". */
class ApiError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }
async function api(method, params) {
  await new Promise(r => setTimeout(r, Math.max(0, lastCall + 2100 - Date.now())));
  lastCall = Date.now();
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
  let res;
  try {
    res = await fetch(`https://codeforces.com/api/${method}?${new URLSearchParams(params)}`, { signal: stop.signal, cache: 'no-store' });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new ApiError('timeout', 'Codeforces did not answer within 15 seconds.');
    if (navigator.onLine === false) throw new ApiError('offline', 'This device is offline.');
    throw new ApiError('network', 'The request never reached Codeforces.');
  } finally { clearTimeout(timer); }
  if (res.status === 429) throw new ApiError('throttle', 'Codeforces is limiting how often this connection may ask.');
  if (res.status >= 500) throw new ApiError('http', `Codeforces answered with a server error (${res.status}).`);
  let json;
  try { json = await res.json(); } catch (e) { throw new ApiError('http', `Codeforces sent something that is not an API answer (${res.status}).`); }
  if (json.status !== 'OK') {
    const msg = String(json.comment || 'Codeforces refused the request.');
    throw new ApiError(/call limit|too many requests|rate limit/i.test(msg) ? 'throttle' : 'api', msg);
  }
  return json.result;
}
/* File one batch of submissions into solved / failed, and remember when each problem was first solved.
   The dates are new and optional: a data file saved by the old app simply has none yet. */
function absorb(u, subs) {
  let max = u.last, testing = Infinity;
  for (const x of subs) {
    if (!x.verdict || x.verdict === 'TESTING') { testing = Math.min(testing, x.id); continue; }
    max = Math.max(max, x.id);
    const p = x.problem;
    if (!p.contestId) continue; // problemset-only submissions have no problem link to show
    const k = `${p.contestId}/${p.index}`, rec = [p.name, p.rating || 0, p.tags || []];
    if (x.verdict === 'OK') {
      u.s[k] = rec;
      u.t ||= {};
      const ts = x.creationTimeSeconds || 0;
      if (ts && (!u.t[k] || ts < u.t[k])) u.t[k] = ts;
      if (ts) { u.lt ||= {}; if (ts > (u.lt[k] || 0)) u.lt[k] = ts; } // the latest pass, for "solved again"
      keepPass(u, k, x, ts);                                          // every pass, so a solution link can be shown
    } else if (!u.s[k]) u.f[k] = rec;
  }
  u.last = Math.min(max, testing - 1);
}
/* Every accepted submission, oldest first: the first one is the pass that solved the problem,
   the others are later attempts with their language and date. Kept in the data file, nothing else. */
function keepPass(u, k, x, ts) {
  u.a ||= {};
  const list = u.a[k] || (u.a[k] = []);
  if (list.some(p => p[0] === x.id)) return;
  list.push([x.id, x.programmingLanguage || '', ts]);
  list.sort((a, b) => a[2] - b[2] || a[0] - b[0]);
}
/* One full pull, once per handle, to date the problems an older data file already holds.
   It only reads dates: solved / failed are never rewritten here. */
async function backfill(u, handle) {
  if (u.bt && u.ba) return; // dates and pass lists both filled
  if (u.btf && Date.now() - u.btf < 6 * 3600e3) return; // a failed pull is retried after six hours
  try {
    const subs = await api('user.status', { handle });
    u.t ||= {};
    for (const x of subs) {
      if (x.verdict !== 'OK' || !x.problem.contestId) continue;
      const k = `${x.problem.contestId}/${x.problem.index}`, ts = x.creationTimeSeconds || 0;
      if (u.s[k] && ts && (!u.t[k] || ts < u.t[k])) u.t[k] = ts;
      if (u.s[k] && ts) { u.lt ||= {}; if (ts > (u.lt[k] || 0)) u.lt[k] = ts; }
      if (u.s[k]) keepPass(u, k, x, ts);
    }
    u.bt = 1; u.ba = 1; delete u.btf;
  } catch (e) { u.btf = Date.now(); }
}
/* Contest history, for the rating, its last change and the sparkline. */
async function rating(u, handle) {
  u.rt = Date.now();
  try {
    u.r = (await api('user.rating', { handle })).map(x => [x.ratingUpdateTimeSeconds, x.newRating]);
  } catch (e) { u.r ||= []; }
}
async function update(handle) {
  const fresh = !data.users[handle] || !data.users[handle].last;
  let u = data.users[handle] ||= { last: 0, s: {}, f: {} };
  let subs = await api('user.status', u.last ? { handle, from: 1, count: 100 } : { handle });
  if (u.last && subs.length === 100 && subs[99].id > u.last) subs = await api('user.status', { handle });
  absorb(u, subs);
  if (fresh) { u.bt = 1; u.ba = 1; } // that call was the full history
  else await backfill(u, handle);
  if (!u.r || Date.now() - (u.rt || 0) > RATING_TTL) await rating(u, handle);
}
/* a renamed handle 404s on user.status, but user.info still resolves it */
async function rename(h) {
  const [u] = await api('user.info', { handles: h });
  if (!u || !u.handle || u.handle === h) return h;
  if (data.users[h]) { data.users[u.handle] = data.users[h]; delete data.users[h]; }
  if (data.me === h) data.me = u.handle;
  data.friends = data.friends.map(f => f === h ? u.handle : f);
  await save();
  return u.handle;
}
/* ---------- how often the page talks to Codeforces ----------
   The page always draws from the data saved on this device. It only calls the API when that data has
   gone stale (ten minutes by default), so opening the page again and again costs nothing. After a
   failure it waits longer each time instead of retrying, and it never retries while it is waiting. */
const STALE = 10 * 60e3;      // a fresh sync at most once every ten minutes
const FAIL_WAIT = 20 * 60e3;  // the wait after the first failed sync
const FAIL_MAX = 6 * 3600e3;  // the wait never grows past six hours
let syncTimer = null;
const isLimit = e => !!e && (e.kind === 'throttle' || /call limit|too many requests|rate limit/i.test(String(e.message || '')));
const syncedAt = () => (data && data.synced) || 0;
function nextTryAt() {
  const f = data && data.failed;
  if (!f || !f.n) return 0;
  return (f.at || 0) + Math.min(FAIL_WAIT * 2 ** (f.n - 1), FAIL_MAX);
}
const dueAt = () => Math.max(syncedAt() + STALE, nextTryAt());
function planSync() {
  clearTimeout(syncTimer);
  if (!data || !data.me) return;
  syncTimer = setTimeout(maybeSync, Math.max(30000, dueAt() - Date.now()));
}
function maybeSync() {
  if (!data || !data.me) return planSync();
  if (busy) return planSync();
  if (document.hidden) return planSync();                 // nothing is fetched while the tab is in the background
  if (Date.now() < nextTryAt()) return planSync();        // still waiting out a failure
  if (Date.now() - syncedAt() < STALE) return planSync(); // the saved data is fresh enough
  sync();
}
/* coming back to the tab is the one moment worth checking, and only if the data has gone stale */
document.addEventListener('visibilitychange', () => { if (!document.hidden) maybeSync(); });
const waitText = ms => {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? '' : 's'}`;
};
const FAIL_TEXT = {
  offline: 'This device is offline, so the page did not ask Codeforces for anything.',
  network: 'The request never reached Codeforces. That is usually the network blocking codeforces.com, or Codeforces throttling this connection.',
  throttle: 'Codeforces is limiting how often this connection may ask. It allows about one call every two seconds.',
  timeout: 'Codeforces did not answer within 15 seconds.',
  http: 'Codeforces answered with an error on its side.',
};
function describeFailure(errors) {
  const e = errors[0].e, kind = e && e.kind;
  const base = (kind && FAIL_TEXT[kind]) || `${errors[0].h}: ${(e && e.message) || 'the sync failed'}`;
  const wait = nextTryAt() - Date.now();
  const tail = kind === 'api' ? '' : ' Nothing saved here was changed.';
  return base + tail + (wait > 0 ? ` Next try in about ${waitText(wait)}.` : '');
}
async function sync() {
  if (busy || !data || !data.me) return;
  busy = true; fillHeader();
  const errors = [];
  for (let h of [data.me, ...data.friends]) {
    try { await update(h); render(); }
    catch (e) {
      /* a renamed handle is the only case worth a second call: a network or limit failure is not */
      if (isLimit(e) || (e && e.kind && e.kind !== 'api')) { errors.push({ h, e }); break; }
      let n = h, stop = false;
      try { n = await rename(h); } catch (e2) { e = e2; stop = true; }
      if (stop) { errors.push({ h, e }); break; }
      if (n !== h) {
        try { await update(n); render(); continue; }
        catch (e2) { errors.push({ h: n, e: e2 }); if (isLimit(e2)) break; }
      } else errors.push({ h, e });
    }
  }
  busy = false;
  if (errors.length) {
    data.failed = { at: Date.now(), n: ((data.failed && data.failed.n) || 0) + 1 };
    error = describeFailure(errors);
  } else {
    data.synced = Date.now();
    delete data.failed;
    error = '';
  }
  await save();
  planSync();
  checkGeneralSolves();
  render();
}
/* the "synced ..." line in the header, kept honest without asking anyone anything */
function syncedText() {
  if (!data || !data.me) return '';
  if (busy) return 'syncing now';
  const t = syncedAt();
  if (!t) return 'not synced yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 90) return 'synced just now';
  if (s < 5400) return `synced ${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `synced ${Math.round(s / 3600)} h ago`;
  return 'synced ' + new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/* ---------- reading the stored data ---------- */
const user = h => data.users[h] || { s: {}, f: {} };
const problems = (who, unsolved) => {
  const mine = user(data.me), u = user(who === 'me' ? data.me : who);
  const source = who === 'me' || unsolved ? u.f : u.s;
  const skip = unsolved ? u.s : mine.s;
  return Object.entries(source).filter(([k]) => !skip[k])
    .map(([k, [name, rating, tags]]) => ({ k, name, rating, tags, mine: unsolved && !!mine.s[k], date: (u.t || {})[k] || 0, sol: (u.a || {})[k] || null }))
    .sort((a, b) => (a.rating || 1e9) - (b.rating || 1e9));
};
const ratingOf = h => { const r = user(h).r; return r && r.length ? r[r.length - 1][1] : 0; };
const maxRatingOf = h => { const r = user(h).r; return r && r.length ? Math.max(...r.map(x => x[1])) : 0; };
const band = r => !r ? 'none' : r < 1200 ? 'gray' : r < 1400 ? 'green' : r < 1600 ? 'cyan' : r < 1900 ? 'blue' : r < 2100 ? 'violet' : r < 2400 ? 'orange' : 'red';
const color = r => 'rc-' + band(r);
const tint = r => 'c' + band(r);
const RANKS = [[3000, 'legendary grandmaster'], [2600, 'international grandmaster'], [2400, 'grandmaster'],
  [2300, 'international master'], [2100, 'master'], [1900, 'candidate master'], [1600, 'expert'],
  [1400, 'specialist'], [1200, 'pupil'], [0, 'newbie']];
const rankOf = r => { if (!r) return 'unrated'; const hit = RANKS.find(([min]) => r >= min); return hit ? hit[1] : 'unrated'; };
const url = p => {
  const [c, i] = p.k.split('/');
  return `https://codeforces.com/${+c >= 100000 ? 'gym' : 'contest'}/${c}/problem/${encodeURIComponent(i)}`;
};

/* days are the reader's own days, so a solve at 1am counts for the day he was awake in */
const dateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayKey = ts => dateKey(new Date(ts * 1000));
function daily(h) {
  const out = {};
  for (const k in (user(h).t || {})) { const d = dayKey(user(h).t[k]); out[d] = (out[d] || 0) + 1; }
  return out;
}
function streakOf(days) {
  const d = new Date(), key = dateKey(d);
  let n = 0;
  if (!days[key]) d.setDate(d.getDate() - 1); // today is not over yet
  while (days[dateKey(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
const monthKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const countMonth = (days, d) => Object.entries(days).filter(([k]) => k.startsWith(monthKey(d))).reduce((n, [, v]) => n + v, 0);
const countDay = (days, d) => days[dateKey(d)] || 0;
const when = ts => {
  const a = new Date(ts * 1000), b = new Date();
  const days = Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / 864e5);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return days + ' days ago';
  return a.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/* ---------- try again: the pool and the card ---------- */
function nextUp() {
  const u = mine();
  return Object.entries(u.f).filter(([k]) => !u.s[k])
    .map(([k, [name, rating, tags]]) => ({ k, name, rating, tags, tried: true }));
}
function bandProgress(rating) {
  const u = mine(), b = Math.floor(rating / 100) * 100, keys = new Set([...Object.keys(u.s), ...Object.keys(u.f)]);
  let solved = 0, touched = 0;
  for (const k of keys) {
    const rr = (u.s[k] || u.f[k])[1];
    if (rr && Math.floor(rr / 100) * 100 === b) { touched++; if (u.s[k]) solved++; }
  }
  return { b, solved, touched };
}
function missed() {
  const meS = mine().s, meF = mine().f, r = ratingOf(data.me), seen = new Map();
  for (const h of data.friends) {
    for (const [k, [name, rating, tags]] of Object.entries(user(h).f)) {
      if (meS[k] || meF[k]) continue;                       // you solved it or already tried it
      if (!rating) continue;                                // no rating to compare against
      if (r && Math.abs(rating - r) > 200) continue;         // at your level
      const e = seen.get(k) || { k, name, rating, tags, by: [] };
      e.by.push(h); seen.set(k, e);
    }
  }
  return [...seen.values()].sort((a, b) => (a.rating || 1e9) - (b.rating || 1e9) || b.by.length - a.by.length);
}
const mine = () => user(data.me);

/* ---------- small pieces of markup ---------- */
const bar = (label, n, max, cls, wide) => `<div class="brow${wide ? ' tagrow' : ''}"><span class="blab${wide ? ' tag' : ''}">${esc(label)}</span>`
  + `<span class="btrack"><i class="bfill ${cls}" style="width:${max ? (n / max * 100).toFixed(1) : 0}%"></i></span><span class="bnum">${n}</span></div>`;

/* ---------- the dashboard ---------- */
/* try again rotates: a random one of the problems he tried and has not passed, a fresh one every few seconds. */
const NEXTUP_EVERY = 7000;
let nextUpTimer = null, nextUpKey = '';
function nextUpPicks() {
  const list = nextUp();
  if (!list.length) return { lead: null, alts: [], total: 0 };
  const fresh = list.filter(p => p.k !== nextUpKey), from = fresh.length ? fresh : list;
  const lead = from[Math.floor(Math.random() * from.length)];
  nextUpKey = lead.k;
  const rest = list.filter(p => p.k !== lead.k);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = rest[i]; rest[i] = rest[j]; rest[j] = t; }
  return { lead, alts: rest.slice(0, 2), total: list.length };
}
function nextUpBody() {
  const { lead: p, alts: rest } = nextUpPicks();
  if (!p) {
    return `<p class="eyebrow">try again</p><p class="ptitle">Nothing waiting</p>
      <p class="why">You have solved every problem you failed. Follow someone, or keep your own list going.</p>
      <a class="go" href="#todo/me">Open TODO lists</a>`;
  }
  const alts = rest.map(a => `<a class="alt" data-k="${esc(a.k)}" href="${url(a)}" target="_blank" rel="noopener"><i class="rating ${tint(a.rating)}">${a.rating || '—'}</i>${esc(a.k.replace('/', '') + ' ' + a.name)}</a>`).join('');
  return `<p class="eyebrow">try again</p>
    <p class="ptitle"><i class="${tint(p.rating)}">${p.rating || '—'}</i> <span>${esc(p.k.replace('/', '') + ' ' + p.name)}</span></p>
    <a class="go" data-k="${esc(p.k)}" href="${url(p)}" target="_blank" rel="noopener">Open problem</a>
    ${alts}`;
}
const nextUpCard = () => `<div class="card lead" id="nextup">${nextUpBody()}</div>`;
function stopNextUp() { if (nextUpTimer) { clearInterval(nextUpTimer); nextUpTimer = null; } }
function startNextUp() {
  stopNextUp();
  nextUpTimer = setInterval(() => {
    const box = $('nextup');
    if (!box) { stopNextUp(); return; }
    if (document.hidden) return;
    box.innerHTML = nextUpBody();
  }, NEXTUP_EVERY);
}
function solvedTile() {
  const u = mine(), total = Object.keys(u.s).length, days = daily(data.me), now = new Date();
  const week = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(now); d.setDate(d.getDate() - i); week.push({ d, n: countDay(days, d) }); }
  const top = Math.max(1, ...week.map(w => w.n));
  const month = countMonth(days, now), today = countDay(days, now);
  const dated = Object.keys(u.t || {}).length > 0;
  const sub = dated || !total ? `${month} this month · ${today} today` : 'dating your history…';
  return `<div class="card tile">
    <p class="eyebrow">Solved</p>
    <p class="big num">${total}</p>
    <p class="sub">${sub}</p>
    <div class="weeklab">last 7 days</div>
    <div class="week">${week.map(w => `<span class="wbar${w.n ? ' up' : ''}" title="${dateKey(w.d)}: ${w.n} solved"><b>${w.n || ''}</b><i style="height:${Math.round(4 + (w.n / top) * 22)}px"></i><em>${'SMTWTFS'[w.d.getDay()]}</em></span>`).join('')}</div>
  </div>`;
}
function ratingTile() {
  const hist = user(data.me).r || [], cur = hist.length ? hist[hist.length - 1][1] : 0;
  const prev = hist.length > 1 ? hist[hist.length - 2][1] : null;
  const delta = prev == null ? null : cur - prev;
  const next = RANKS.map(([min]) => min).filter(min => min > cur).sort((a, b) => a - b)[0];
  const toNext = next ? `${next - cur} to ${rankOf(next)}` : 'top rank';
  let spark = '<p class="sub" style="margin-top:auto">No rated contests yet.</p>';
  if (hist.length > 1) {
    const vals = hist.map(x => x[1]), lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
    const pt = i => [i / (vals.length - 1) * 240, 60 - (vals[i] - lo) / span * 56];
    const pts = vals.map((v, i) => pt(i).map(n => n.toFixed(1)).join(','));
    spark = `<svg class="spark" viewBox="0 0 240 64" preserveAspectRatio="none" role="img" aria-label="rating history">
      <polygon points="0,64 ${pts.join(' ')} 240,64" fill="rgba(91,140,255,.16)"></polygon>
      <polyline points="${pts.join(' ')}" fill="none" stroke="#5b8cff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></polyline>
    </svg>
    <div class="target"><span>${lo}</span><span>${hist.length} contest${hist.length === 1 ? '' : 's'}</span></div>`;
  }
  return `<div class="card tile">
    <p class="eyebrow">Rating</p>
    <p class="big num ${tint(cur)}">${cur || '—'}</p>
    <p class="sub">${delta == null ? rankOf(cur) : `${delta >= 0 ? '+' : ''}${delta} last round · ${toNext}`}</p>
    ${spark}
  </div>`;
}
function byDifficulty() {
  const u = mine(), counts = new Map();
  for (const k in u.s) { const r = u.s[k][1] || 0, b = r ? Math.floor(r / 100) * 100 : 0; counts.set(b, (counts.get(b) || 0) + 1); }
  const keys = [...counts.keys()].sort((a, b) => a - b), max = Math.max(1, ...counts.values());
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (!keys.length) return `<section class="panel"><h2>Solved by difficulty</h2><div class="body"><p class="empty">Nothing solved yet.</p></div></section>`;
  return `<section class="panel"><h2>Solved by difficulty <span>${total} total</span></h2><div class="body">
    ${keys.map(b => bar(b ? String(b) : 'unrated', counts.get(b), max, 'bfill ' + tint(b))).join('')}</div></section>`;
}
function activityPanel() {
  const days = daily(data.me), now = new Date();
  const dow = (now.getDay() + 6) % 7;                     // 0 = Monday
  const end = new Date(now); end.setDate(end.getDate() + (6 - dow));
  const start = new Date(end); start.setDate(start.getDate() - 7 * 16 + 1);
  const cols = [];
  const d = new Date(start);
  while (d <= end) {
    const cells = [];
    for (let i = 0; i < 7; i++) {
      const k = dateKey(d), n = days[k] || 0, future = d > now;
      const lvl = future ? ' future' : n >= 6 ? ' l3' : n >= 3 ? ' l2' : n >= 1 ? ' l1' : '';
      cells.push(`<i class="cell${lvl}" title="${k}: ${n} solved"></i>`);
      d.setDate(d.getDate() + 1);
    }
    cols.push(`<div class="hcol">${cells.join('')}</div>`);
  }
  const active = Object.values(days).filter(n => n > 0).length;
  const best = Math.max(0, ...Object.values(days));
  return `<section class="panel"><h2>Activity <span>last 16 weeks</span></h2><div class="body">
    <div class="heat">${cols.join('')}</div>
    <div class="actstats">
      <div><b class="num">${streakOf(days)}</b><span>day streak</span></div>
      <div><b class="num">${best}</b><span>best day</span></div>
      <div><b class="num">${active}</b><span>active days</span></div>
      <div><b class="num">${Object.keys(mine().s).length}</b><span>solved</span></div>
    </div>
    <div class="heat-foot"><span>${countMonth(days, now)} solved this month</span>
      <span class="legend">less <i style="background:#232a33"></i><i style="background:#26406e"></i><i style="background:#3a63b8"></i><i style="background:#5b8cff"></i> more</span></div>
  </div></section>`;
}
/* every tag he solved on, highest count first; when the list outgrows the panel it becomes the wheel */
const TAG_LIST_MAX = 8, FOLLOW_LIST_MAX = 10;
function tagPanel() {
  const u = mine(), counts = new Map();
  for (const k in u.s) for (const t of (u.s[k][2] || [])) counts.set(t, (counts.get(t) || 0) + 1);
  const all = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!all.length) return `<section class="panel"><h2>Your tags</h2><div class="body"><p class="empty">Nothing tagged yet.</p></div></section>`;
  const max = all[0][1];
  const common = all.filter(([, n]) => n >= 3);
  const weak = (common.length ? common : all).slice().sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0];
  const wheeled = all.length > TAG_LIST_MAX;
  const body = wheeled
    ? wheelHTML('tags', all.map(([t, n]) => ({ label: t, num: n, share: max ? n / max : 0 })))
    : all.map(([t, n]) => bar(t, n, max, 'bfill acc', true)).join('');
  return `<section class="panel${wheeled ? ' wheelpanel' : ''}"><h2>Your tags <span>weakest: ${esc(weak[0])} · ${weak[1]}</span></h2><div class="body">${body}</div></section>`;
}
function followedPanel() {
  if (!data.friends.length) return `<section class="panel"><h2>Followed</h2><div class="body"><p class="empty">Nobody yet. <a href="#followed">Follow a handle</a> to compare.</p></div></section>`;
  const head = `<h2>Followed <span>${data.friends.length} account${data.friends.length === 1 ? '' : 's'}</span></h2>`;
  if (data.friends.length > FOLLOW_LIST_MAX) {
    return `<section class="panel wheelpanel">${head}<div class="body">${wheelHTML('followed', data.friends.map(h => ({
      handle: h, rating: ratingOf(h), max: maxRatingOf(h), solved: problems(h, false).length, failed: problems(h, true).length,
    })))}</div></section>`;
  }
  return `<section class="panel">${head}<div class="body">
    ${data.friends.map(h => {
      const r = ratingOf(h), mx = maxRatingOf(h);
      return `<a class="frow" href="#todo/${esc(h)}">
        <span class="fwho"><b>${esc(h)}</b><em class="${tint(r)}">${rankOf(r)}${r ? ' ' + r : ''}${mx ? ' · max ' + mx : ''}</em></span>
        <span class="fstats">
          <span class="fnum" title="Problems in their Solved list"><b>${problems(h, false).length}</b><em>solved</em></span>
          <span class="fnum" title="Problems in their Failed list"><b>${problems(h, true).length}</b><em>failed</em></span>
        </span></a>`;
    }).join('')}</div></section>`;
}
/* ---------- the wheel ---------- */
/* A list that outgrows its panel is laid out around a ring instead of scrolling. The items sit on
   one or more concentric rings, stay upright, and the wheel turns slowly on its own. Nothing is
   dragged: touching it stops the turn, and it starts again a moment after you let go. */
function wheelHTML(kind, items) {
  const slots = items.map(it => {
    const pill = kind === 'tags'
      ? `<span class="wpill wtag" title="${esc(it.label)}: ${it.num} solved">`
        + `<span class="wname">${esc(it.label)}</span><i class="wnum">${it.num}</i></span>`
      : `<a class="wpill wwho" href="#todo/${esc(it.handle)}" title="${esc(it.handle)} · ${esc(rankOf(it.rating))}${it.max ? ' · max ' + it.max : ''}">`
        + `<span class="wtop"><b>${esc(it.handle)}</b><i class="${tint(it.rating)}">${it.rating ? it.rating : 'unrated'}</i></span>`
        + `<span class="wcounts"><span><i>${it.solved}</i> solved</span><u>·</u><span><i>${it.failed}</i> failed</span></span></a>`;
    return `<div class="wslot"><div class="wup">${pill}</div></div>`;
  }).join('');
  const label = kind === 'tags' ? 'tags' : 'people';
  return `<div class="wheel" data-wheel="${kind}" data-label="${label}" style="--dur:${kind === 'tags' ? 95 : 80}s">`
    + `<div class="whub" hidden><b>${items.length}</b><span>${label}</span></div><div class="wring">${slots}</div></div>`;
}
/* the ring is an ellipse, so it uses the whole panel width and still reads as a circle */
function ellipseTable(A, B) {
  const N = 480, pts = [], cum = [0];
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * Math.PI * 2;
    pts.push([A * Math.sin(t), -B * Math.cos(t)]);
    if (i) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return { pts, cum, total: cum[N] };
}
function pointAt(tab, s) {
  const { pts, cum, total } = tab;
  s = Math.max(0, Math.min(total - 0.001, s));
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const f = (s - cum[lo]) / Math.max(1e-6, cum[lo + 1] - cum[lo]);
  return [pts[lo][0] + (pts[lo + 1][0] - pts[lo][0]) * f, pts[lo][1] + (pts[lo + 1][1] - pts[lo][1]) * f];
}
/* one ring, its items spread evenly: the widest count that still leaves every pill clear */
function ringFit(tab, sizes, from, want, done, ring) {
  const phases = ring ? [0.5, 0, 0.25, 0.75, 0.125, 0.375, 0.625, 0.875]
    : [0, 0.5, 0.25, 0.75, 0.125, 0.375, 0.625, 0.875];
  for (let n = want; n >= 1; n--) {
    for (const ph of phases) {
      const slots = [];
      let ok = true;
      for (let i = 0; i < n && ok; i++) {
        const p = pointAt(tab, ((i + ph) * tab.total) / n), it = sizes[from + i];
        for (const d of done) {
          if (Math.abs(p[0] - d.p[0]) < (it.w + d.it.w) / 2 + 4 && Math.abs(p[1] - d.p[1]) < (it.h + d.it.h) / 2 + 4) { ok = false; break; }
        }
        for (let j = 0; j < slots.length && ok; j++) {
          const q = slots[j], o = sizes[from + j];
          if (Math.abs(p[0] - q[0]) < (it.w + o.w) / 2 + 4 && Math.abs(p[1] - q[1]) < (it.h + o.h) / 2 + 4) ok = false;
        }
        if (ok) slots.push(p);
      }
      if (ok) return { n, slots };
    }
  }
  return { n: 0, slots: [] };
}
/* ring after ring, keeping the order: the biggest tags land on the outer ring, first from the top */
function ringPlace(sizes, W, H, maxRings) {
  const n = sizes.length;
  const maxW = Math.max(...sizes.map(s => s.w)), maxH = Math.max(...sizes.map(s => s.h));
  const A0 = W / 2 - maxW / 2 - 3, B0 = H / 2 - maxH / 2 - 3;
  const gapA = Math.min(maxW + 8, Math.max(46, A0 * 0.5)), gapB = Math.min(maxH + 8, Math.max(30, B0 * 0.28));
  const pos = sizes.map(() => null), done = [];
  let k = 0, rings = 0;
  for (let r = 0; r < maxRings && k < n; r++) {
    const A = A0 - r * gapA, B = B0 - r * gapB;
    if (A < 58 || B < 46) break;
    const fit = ringFit(ellipseTable(A, B), sizes, k, n - k, done, r);
    if (!fit.n) break;
    fit.slots.forEach((p, i) => { pos[k + i] = p; done.push({ p, it: sizes[k + i] }); });
    k += fit.n; rings = r + 1;
  }
  return { pos, placed: k, rings };
}
/* the count stays on the pill unless keeping it would clip the tag's own name */
function fitCounts(el) {
  for (const pill of el.querySelectorAll('.wtag')) {
    const name = pill.querySelector('.wname'), num = pill.querySelector('.wnum');
    if (!name || !num) continue;
    num.style.display = '';
    if (name.scrollWidth > name.clientWidth + 1) num.style.display = 'none';
  }
}
function planWheel(el, forceH) {
  fitCounts(el);
  const pills = [...el.querySelectorAll('.wpill')];
  if (!pills.length) return null;
  const W = Math.max(200, el.clientWidth || 300);
  const steps = [[300, 1], [330, 2], [360, 2], [390, 2], [420, 2], [450, 3], [480, 3], [520, 3], [560, 3], [620, 3], [680, 3]];
  for (const scale of [1, 0.93, 0.86, 0.79, 0.72]) {
    el.style.setProperty('--pscale', scale);
    const sizes = pills.map(p => { const r = p.getBoundingClientRect(); return { w: r.width || 60, h: r.height || 24 }; });
    for (const [H, rings] of steps) {
      if (forceH && H !== forceH) continue;
      const plan = ringPlace(sizes, W, H, rings);
      if (plan.placed === sizes.length) return { H, pos: plan.pos, rings: plan.rings, sizes };
    }
    if (forceH) break;
  }
  return null;
}
function applyWheel(el, plan) {
  if (!plan) { el.classList.add('flat'); el.style.height = 'auto'; return; }
  el.classList.remove('flat');
  el.style.height = plan.H + 'px';
  [...el.querySelectorAll('.wslot')].forEach((slot, i) => {
    slot.style.setProperty('--x', plan.pos[i][0].toFixed(1) + 'px');
    slot.style.setProperty('--y', plan.pos[i][1].toFixed(1) + 'px');
  });
  const W = Math.max(200, el.clientWidth || 300);
  const maxW = Math.max(...plan.sizes.map(s => s.w)), maxH = Math.max(...plan.sizes.map(s => s.h));
  const A0 = W / 2 - maxW / 2 - 3, B0 = plan.H / 2 - maxH / 2 - 3;
  const gapA = Math.min(maxW + 8, Math.max(46, A0 * 0.5)), gapB = Math.min(maxH + 8, Math.max(30, B0 * 0.28));
  for (const g of el.querySelectorAll('.wguide')) g.remove();
  let inner = null;
  for (let r = 0; r < plan.rings; r++) {
    const g = document.createElement('i');
    g.className = 'wguide';
    g.style.width = (2 * (A0 - r * gapA)) + 'px';
    g.style.height = (2 * (B0 - r * gapB)) + 'px';
    el.insertBefore(g, el.firstChild);
    inner = [A0 - r * gapA, B0 - r * gapB];
  }
  const hub = el.querySelector('.whub');
  if (hub) {
    const size = inner ? Math.min(2 * Math.min(inner[0] - maxW / 2, inner[1] - maxH / 2) - 12, 116) : 0;
    hub.hidden = size < 44;
    if (size >= 44) hub.style.width = hub.style.height = size.toFixed(0) + 'px';
  }
}
/* both wheels in the row end up the same size, so the pair looks deliberate */
function startWheels() {
  const els = [...document.querySelectorAll('.wheel')];
  const plans = els.map(el => planWheel(el));
  const tall = Math.max(0, ...plans.filter(Boolean).map(p => p.H));
  els.forEach((el, i) => {
    let plan = plans[i];
    if (plan && tall > plan.H) plan = planWheel(el, tall) || plan;
    applyWheel(el, plan);
    wireWheel(el);
  });
}
/* both wheels in the row end up the same size, so the pair looks deliberate */
function startWheels() {
  for (const el of document.querySelectorAll('.wheel')) { applyWheel(el, planWheel(el)); wireWheel(el); }
}
/* it stops while you are on it, and picks the turn up again a moment after you leave */
function wireWheel(el) {
  let idle = 0;
  const stop = () => { clearTimeout(idle); el.classList.add('paused'); };
  const go = () => { clearTimeout(idle); idle = setTimeout(() => el.classList.remove('paused'), 1400); };
  el.addEventListener('pointerenter', stop);
  el.addEventListener('pointerleave', go);
  el.addEventListener('pointerdown', stop);
  el.addEventListener('pointerup', go);
  el.addEventListener('pointercancel', go);
  el.addEventListener('focusin', stop);
  el.addEventListener('focusout', go);
}
let wheelResize = 0;
addEventListener('resize', () => {
  clearTimeout(wheelResize);
  wheelResize = setTimeout(startWheels, 150);
});
function missedPanel() {
  const list = missed(), show = list.slice(0, 8), r = ratingOf(data.me);
  const head = `<section class="panel"><h2>They failed, you haven't tried <span>${r ? 'at your level' : 'all ratings'}</span></h2><div class="body">`;
  if (!list.length) return head + `<p class="empty">Nothing here yet: every problem your friends failed is one you have tried.</p></div></section>`;
  return head + show.map(p => `<a class="prow" data-k="${esc(p.k)}" href="${url(p)}" target="_blank" rel="noopener"><i class="rating ${tint(p.rating)}">${p.rating || '—'}</i>
    <span class="pname">${esc(p.k.replace('/', '') + ' ' + p.name)}</span>
    <span class="pwho">failed by ${esc(p.by.join(', '))}</span></a>`).join('')
    + (list.length > show.length ? `<p class="empty">${list.length - show.length} more in the same range.</p>` : '')
    + `</div></section>`;
}
function recentPanel() {
  const u = mine();
  const rows = Object.entries(u.t || {}).filter(([k]) => u.s[k])
    .map(([k, ts]) => ({ k, ts, name: u.s[k][0], rating: u.s[k][1], tags: u.s[k][2] }))
    .sort((a, b) => b.ts - a.ts).slice(0, 6);
  if (!rows.length) return `<section class="panel"><h2>Recent solves</h2><div class="body"><p class="empty">No dated solves yet. The first sync dates your history.</p></div></section>`;
  return `<section class="panel"><h2>Recent solves <span>${rows.length ? when(rows[0].ts) : ''}</span></h2><div class="body">
    <ul class="timeline">${rows.map(p => `<li class="ev-solved"><time>${when(p.ts)}</time><a class="rrow" data-k="${esc(p.k)}" href="${url(p)}" target="_blank" rel="noopener">
      <i class="rating ${tint(p.rating)}">${p.rating || '—'}</i><span class="rname">${esc(p.k.replace('/', '') + ' ' + p.name)}</span></a></li>`).join('')}</ul>
  </div></section>`;
}
function dashboard() {
  return `<section class="hero">${nextUpCard()}${solvedTile()}${ratingTile()}</section>
    <div class="grid">${byDifficulty()}${activityPanel()}${tagPanel()}${followedPanel()}${missedPanel()}${recentPanel()}</div>`;
}

/* ---------- TODO lists + solved history ---------- */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthKeyOf = ts => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const monthLabel = ts => { const d = new Date(ts * 1000); return `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`; };
const shortDate = ts => new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const longDate = ts => new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const bandOf = p => p.rating ? Math.floor(p.rating / 100) * 100 : 0;
const ROWS_PER_MONTH = 5, MONTHS_SHOWN = 3;
let todo = null, openMonths = new Set(), monthsOpen = false;

const mySolves = () => Object.entries(mine().s)
  .map(([k, [name, rating, tags]]) => ({ k, name, rating, tags, date: (mine().t || {})[k] || 0, sol: (mine().a || {})[k] || null }));

function personChips(who) {
  const items = [['me', 'My TODO'], ...data.friends.map(h => [h, h]), ['general', 'General list']];
  return `<div class="people">${items.map(([k, label]) => {
    /* the chip counts the two lists he can open for that person: Solved plus Failed */
    const n = k === 'general' ? data.general.length
      : k === 'me' ? problems('me', false).length
        : problems(k, false).length + problems(k, true).length;
    return `<a class="${who === k ? 'on' : ''}" href="#todo/${esc(k)}">${esc(label)}<b class="n">${n}</b></a>`;
  }).join('')}</div>`;
}
function bandChips(rows) {
  const counts = new Map();
  for (const p of rows) counts.set(bandOf(p), (counts.get(bandOf(p)) || 0) + 1);
  const keys = [...counts.keys()].sort((a, b) => a - b);
  return `<div class="fchips">
    <button type="button" class="fchip${filter.band ? '' : ' on'}" data-band="">All <b>${rows.length}</b></button>
    ${keys.map(b => `<button type="button" class="fchip${filter.band === String(b) ? ' on' : ''}" data-band="${b}"><i class="dot ${b ? color(b) : 'rc-none'}"></i>${b ? b + 's' : 'unrated'} <b>${counts.get(b)}</b></button>`).join('')}
  </div>`;
}
function todoToolbar(rows, withTag = true) {
  const tags = [...new Set(rows.flatMap(p => p.tags || []))].sort();
  const active = ['find', 'tag'].filter(k => filter[k]).length;
  return `<button type="button" class="filter-toggle" data-act="filters">Filters${active ? ' · ' + active : ''}</button>
    <form id="filter" class="filters${filtersOpen ? ' open' : ''}"><input name="find" placeholder="Name or ID" value="${esc(filter.find)}">
    ${withTag ? `<select name="tag"><option value="">All tags</option>${tags.map(t => `<option ${t === filter.tag ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}</form>`;
}
const todoTags = p => {
  const out = p.tags.slice(0, 2).map(t => `<em>${esc(t)}</em>`);
  if (p.tags.length > 2) out.push(`<em class="more" title="${esc(p.tags.join(', '))}">+${p.tags.length - 2}</em>`);
  return out.join('');
};
/* a followed person's accepted submission: the first pass is the link, later passes sit behind the count */
const solUrl = (k, id) => { const c = k.split('/')[0]; return `https://codeforces.com/${+c >= 100000 ? 'gym' : 'contest'}/${c}/submission/${id}`; };
let solOpen = new Set();
const solCell = p => `<span class="solcell"><i class="solsep" aria-hidden="true">|</i>`
  + `<button type="button" class="solbtn${solOpen.has(p.k) ? ' on' : ''}" data-sol="${esc(p.k)}" aria-expanded="${solOpen.has(p.k)}" title="Open the accepted submissions">solution</button></span>`;
/* every accepted pass, newest first; the one that passed the problem first is marked */
const solPanel = p => {
  const byTime = (a, b) => (b[2] || 0) - (a[2] || 0) || Number(b[0]) - Number(a[0]);
  const list = p.sol.slice().sort(byTime), firstId = p.sol.slice().sort(byTime)[p.sol.length - 1][0];
  return `<div class="solist">${list.map(([id, lang, ts]) => `<a href="${esc(solUrl(p.k, id))}" target="_blank" rel="noopener">
  <em class="${id === firstId ? 'first' : 'again'}">${id === firstId ? 'first' : 'again'}</em><span>${esc(lang || 'unknown language')}</span><time>${ts ? esc(longDate(ts)) : ''}</time></a>`).join('')}</div>`;
};
const todoRow = (p, dated) => `<a class="pitem${dated ? '' : ' plain'} ${color(p.rating)}" data-k="${esc(p.k)}" href="${esc(p.href || url(p))}" target="_blank" rel="noopener">
  <i class="rate">${p.rating || '—'}</i>
  <span class="pname"><i>${esc(p.k.replace('/', ''))}</i><span>${esc(p.name)}</span>${p.mine ? '<b class="mine">you solved</b>' : ''}</span>
  <span class="ptags">${todoTags(p)}</span>
  ${dated ? (p.date ? `<time class="meta" title="${esc(longDate(p.date))}">${esc(shortDate(p.date))}</time>` : '<span class="meta dim">—</span>') : ''}
</a>`;
const listRow = p => todo.sols && p.sol && p.sol.length
  ? `<div class="rowline">${todoRow(p, todo.dated)}${solCell(p)}${solOpen.has(p.k) ? solPanel(p) : ''}</div>`
  : todoRow(p, todo.dated);

/* the list body: band chips on top, then the rows. Re-rendered on every filter change. */
function renderTodoList() {
  const el = $('todolist');
  if (!el || !todo) return;
  const q = (filter.find || '').trim().toLowerCase();
  const base = todo.rows.filter(p => (!q || (p.k.replace('/', '') + ' ' + p.name).toLowerCase().includes(q))
    && (!filter.tag || p.tags.includes(filter.tag)));
  const shown = base.filter(p => !filter.band || String(bandOf(p)) === filter.band);
  let html = bandChips(base);
  if (!shown.length) {
    const clearBtn = '<button type="button" data-clear="1">Clear filters</button>';
    const empty = !todo.rows.length
      ? [todo.emptyTitle, todo.emptyText, todo.emptyAction || '']
      : base.length
        ? ['Nothing in this band', 'Pick another band, or All.', clearBtn]
        : ['Nothing matches these filters', 'Clear the search or the tag and try again.', clearBtn];
    el.innerHTML = html + `<div class="emptybox"><b>${empty[0]}</b><p>${empty[1]}</p>${empty[2]}</div>`;
    return;
  }
  if (todo.months) {
    const sorted = shown.slice().sort((a, b) => b.date - a.date);
    const groups = new Map();
    for (const p of sorted) {
      const k = p.date ? monthKeyOf(p.date) : 'none';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p);
    }
    const keys = [...groups.keys()].sort((a, b) => a === 'none' ? 1 : b === 'none' ? -1 : b.localeCompare(a));
    const hidden = !monthsOpen && keys.length > MONTHS_SHOWN ? keys.length - MONTHS_SHOWN : 0;
    html += keys.slice(0, keys.length - hidden).map(k => {
      const g = groups.get(k), open = openMonths.has(k), show = open ? g : g.slice(0, ROWS_PER_MONTH);
      return `<section class="panel mlist">
        <div class="mhead"><span>${k === 'none' ? 'Undated' : esc(monthLabel(g[0].date))}</span><span>${g.length} solved</span></div>
        <div class="rows">${show.map(listRow).join('')}</div>
        ${g.length > ROWS_PER_MONTH ? `<button type="button" class="more-btn" data-more="${k}">${open ? 'Show less' : 'Show all ' + g.length}</button>` : ''}
      </section>`;
    }).join('');
    if (hidden) html += `<button type="button" class="months-more" data-months="1">Show the other ${hidden} months</button>`;
    else if (monthsOpen && keys.length > MONTHS_SHOWN) html += `<button type="button" class="months-more" data-months="1">Show only the latest ${MONTHS_SHOWN} months</button>`;
  } else {
    const sorted = shown.slice().sort((a, b) => (a.rating || 1e9) - (b.rating || 1e9));
    html += `<section class="panel mlist">
      <div class="mhead"><span>${esc(todo.listTitle)}</span><span>${sorted.length} ${sorted.length === 1 ? 'problem' : 'problems'}</span></div>
      <div class="rows">${sorted.map(listRow).join('')}</div>
    </section>`;
  }
  el.innerHTML = html;
}

/* the two lists share one refresh: the TODO list and the General list never exist on the same page */
function refreshList() { renderTodoList(); renderGeneralList(); }

/* ---------- the General list: one tab per site, Codeforces rows look like every other problem row ---------- */
const SITES = [[/(^|\.)codeforces\.com$/i, 'Codeforces'], [/(^|\.)atcoder\.jp$/i, 'AtCoder'], [/(^|\.)leetcode\.(com|cn)$/i, 'LeetCode'],
  [/(^|\.)cses\.fi$/i, 'CSES'], [/(^|\.)codechef\.com$/i, 'CodeChef'], [/(^|\.)hackerrank\.com$/i, 'HackerRank'],
  [/(^|\.)onlinejudge\.org$/i, 'UVa'], [/(^|\.)spoj\.com$/i, 'SPOJ'], [/(^|\.)kattis\.com$/i, 'Kattis'],
  [/(^|\.)timus\.onlinejudge\.ru$/i, 'Timus'], [/(^|\.)eolymp\.com$/i, 'Eolymp']];
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./i, ''); } catch { return ''; } };
const siteOf = g => {
  const h = hostOf(g.url);
  if (!h) return 'Other';
  const hit = SITES.find(([re]) => re.test(h));
  return hit ? hit[1] : h; // an unknown site is clearest under its own domain
};
/* a Codeforces link carries the contest and the index, which is the whole key the API needs */
const CF_LINK = /codeforces\.com\/(?:problemset\/problem|gym|contest|group\/[^/]+\/contest)\/(\d+)(?:\/problem)?\/([A-Za-z0-9]+)/i;
const cfKeyOf = u => { const m = String(u || '').match(CF_LINK); return m ? `${m[1]}/${m[2]}` : ''; };
/* the rating, name and tags of a problem: free when someone already has it, else the problemset dump, once */
let cfDump = null, cfTried = new Set();
const DUMP_TTL = 7 * 864e5;
async function loadDump() {
  if (cfDump) return cfDump;
  const saved = await get('pdump').catch(() => null);
  if (saved && saved.list && Date.now() - (saved.at || 0) < DUMP_TTL) cfDump = new Map(saved.list);
  return cfDump;
}
function knownProblem(k) {
  for (const h of [data.me, ...data.friends]) {
    const u = user(h), hit = u.s[k] || u.f[k];
    if (hit) return { name: hit[0], rating: hit[1] || 0, tags: hit[2] || [] };
  }
  return null;
}
async function cfMeta(k) {
  const free = knownProblem(k);
  if (free) return free;
  let dump = await loadDump();
  if (!dump) {
    try {
      const r = await api('problemset.problems', {});
      dump = new Map();
      for (const p of r.problems) if (p.contestId) dump.set(`${p.contestId}/${p.index}`, { name: p.name, rating: p.rating || 0, tags: p.tags || [] });
      cfDump = dump;
      put('pdump', { at: Date.now(), list: [...dump] }).catch(() => {});
    } catch (e) { cfDump = new Map(); return null; }
  }
  cfDump = dump;
  return dump.get(k) || null;
}
async function addGeneral(v) {
  const url = String(v.url || '').trim(), title = String(v.title || '').trim();
  const g = { title: title || url, url, added: Math.floor(Date.now() / 1000) };
  if (siteOf(g) === 'Codeforces') {
    const k = cfKeyOf(url);
    if (k) {
      g.k = k;
      const m = await cfMeta(k);
      if (m) { g.name = m.name; g.rating = m.rating; g.tags = m.tags; }
    }
  }
  data.general.push(g);
  await save();
  genSite = siteOf(g); // land on the tab the new entry went to
  render(true);
}
/* an entry saved before this change has only a title and a link: fill in its Codeforces row here */
async function fillGeneral() {
  let changed = false;
  for (const g of data.general) {
    if (siteOf(g) !== 'Codeforces' || g.name) continue;
    const k = g.k || cfKeyOf(g.url);
    if (!k || cfTried.has(k)) continue;
    cfTried.add(k);
    if (!g.k) { g.k = k; changed = true; }
    const m = await cfMeta(k);
    if (m) { g.name = m.name; g.rating = m.rating; g.tags = m.tags; changed = true; }
    renderGeneralList();
  }
  if (changed) { await save(); renderGeneralList(); }
}
/* ---------- notifications: a General list problem he has just passed again ---------- */
function checkGeneralSolves() {
  if (!data || !data.me) return;
  const lt = user(data.me).lt || {};
  data.notes ||= [];
  const now = Math.floor(Date.now() / 1000);
  let changed = false;
  for (const g of data.general) {
    if (siteOf(g) !== 'Codeforces') continue;
    const k = g.k || cfKeyOf(g.url);
    if (!k) continue;
    /* a link saved before this version has no added date: start its clock now, so nothing old fires */
    if (!g.added) { g.added = now; changed = true; continue; }
    const t = lt[k] || 0;
    if (t > g.added && t > (g.solved || 0) && !data.notes.some(n => n.url === g.url)) {
      data.notes.push({ url: g.url, k, name: g.name || g.title || k, rating: g.rating || 0, tags: g.tags || [], ts: t });
      g.solved = t;
      changed = true;
    }
  }
  const kept = data.notes.filter(n => data.general.some(g => g.url === n.url));
  if (kept.length !== data.notes.length) { data.notes = kept; changed = true; }
  if (changed) { save(); fillNav(); render(); }
}
function fillNav() {
  const a = $('nav-notes');
  if (!a) return;
  const n = (data && data.notes ? data.notes.length : 0);
  a.hidden = !n;
  $('nav-notes-n').textContent = n > 1 ? n : '';
}
function notesPage() {
  const notes = data.notes || [];
  if (!notes.length) return `<h1>Notifications</h1><div class="emptybox"><b>Nothing to show</b><p>This tab appears when you pass a problem that is in your General list.</p></div>`;
  return `<h1>Notifications</h1>
    <div class="listhead"><span>Problems you passed again after adding them to the General list</span><span>${notes.length} ${notes.length === 1 ? 'notification' : 'notifications'}</span></div>
    <section class="panel mlist">${notes.map(n => `<div class="note ${color(n.rating)}">
      <p class="notehead"><i>${n.rating || '—'}</i><b>${esc((n.k || '').replace('/', '') + ' ' + n.name)}</b><em>${esc(when(n.ts))}</em></p>
      <p class="notetext">You solved this one. It is still in your General list, do you want to delete it?</p>
      <div class="noteacts"><button type="button" class="primary" data-notedel="${esc(n.url)}">Delete from General list</button><button type="button" data-notedismiss="${esc(n.url)}">Dismiss</button></div>
    </div>`).join('')}</section>`;
}

let genSite = '';
function generalSites() {
  const out = [];
  for (const g of data.general) { const s = siteOf(g); if (!out.includes(s)) out.push(s); }
  return out;
}
function generalRows(site) {
  const cf = site === 'Codeforces';
  const rows = data.general.map((g, i) => ({ g, gi: i })).filter(({ g }) => siteOf(g) === site).map(({ g, gi }) => {
    const href = /^https?:/i.test(g.url) ? g.url : '';
    const k = g.k || cfKeyOf(g.url);
    return cf
      ? { k, name: g.name || g.title || g.url, rating: g.rating || 0, tags: g.tags || [], href, gi, sol: (mine().a || {})[k] || null }
      : { name: g.title || g.url, href, gi };
  });
  /* Codeforces problems are sorted by rating, the way every other list in the app is; links keep the order he added them */
  return cf ? rows.sort((a, b) => (a.rating || 1e9) - (b.rating || 1e9)) : rows;
}
function renderGeneralList() {
  const el = $('genlist');
  if (!el) return;
  const sites = generalSites();
  if (!sites.length) { el.innerHTML = ''; return; }
  if (!sites.includes(genSite)) genSite = sites[0];
  const cf = genSite === 'Codeforces', q = (filter.find || '').trim().toLowerCase();
  const base = generalRows(genSite).filter(p => (!q || ((p.k || '') + ' ' + p.name).toLowerCase().includes(q))
    && (!cf || !filter.tag || (p.tags || []).includes(filter.tag)));
  const shown = cf ? base.filter(p => !filter.band || String(bandOf(p)) === filter.band) : base;
  let html = cf ? bandChips(base) : '';
  if (!shown.length) {
    el.innerHTML = html + `<div class="emptybox"><b>Nothing matches these filters</b><p>Clear the search or the tag and try again.</p><button type="button" data-clear="1">Clear filters</button></div>`;
    return;
  }
  const unit = cf ? (shown.length === 1 ? 'problem' : 'problems') : (shown.length === 1 ? 'entry' : 'entries');
  html += `<section class="panel mlist"><div class="mhead"><span>${esc(genSite)}</span><span>${shown.length} ${unit}</span></div>
    <div class="rows">${shown.map(p => `<div class="gline">${cf
      ? todoRow(p, false)
      : `<a class="gname" href="${esc(p.href || '#')}" target="_blank" rel="noopener">${esc(p.name)}</a>`}${p.sol && p.sol.length ? solCell(p) : ''}<button type="button" class="gdel" data-del="${p.gi}">Delete</button>${p.sol && p.sol.length && solOpen.has(p.k) ? solPanel(p) : ''}</div>`).join('')}</div></section>`;
  el.innerHTML = html;
}
function generalPage() {
  const head = `<div class="listhead"><span><b>${data.general.length}</b> ${data.general.length === 1 ? 'link' : 'links'} you keep by hand · only you see this list</span></div>
    <form id="add" class="filters"><input name="title" placeholder="Title (optional)"><input name="url" type="url" placeholder="Link" required><button class="primary">Add</button></form>`;
  if (!data.general.length) return head + '<div class="emptybox"><b>Nothing here yet</b><p>Add a problem or any link you want to keep.</p></div>';
  const sites = generalSites();
  if (!sites.includes(genSite)) genSite = sites[0];
  const tabs = sites.length > 1
    ? `<div class="seg">${sites.map(s => `<button type="button" class="${s === genSite ? 'on' : ''}" data-site="${esc(s)}">${esc(s)} <span class="n">${generalRows(s).length}</span></button>`).join('')}</div>`
    : '';
  const rows = generalRows(genSite);
  return head + tabs + todoToolbar(rows, genSite === 'Codeforces') + '<div id="genlist"></div>';
}

function todoPage(who, unsolved) {
  const head = '<h1>TODO lists</h1>' + personChips(who);
  if (who === 'general') { todo = null; return head + generalPage(); }
  if (who === 'me') {
    const rows = problems('me', false);
    todo = {
      rows, months: false, dated: false, listTitle: 'To retry',
      emptyTitle: 'Nothing left to retry',
      emptyText: 'You have passed every problem you ever failed. Your solved problems are in Solved history.',
      emptyAction: '<a href="#solved">Open Solved history →</a>'
    };
    return head + `<div class="listhead"><span><b>${rows.length}</b> problems you tried and have not passed · easiest first</span>
      <a href="#solved">${Object.keys(mine().s).length} solved in Solved history →</a></div>`
      + todoToolbar(rows) + '<div id="todolist"></div>';
  }
  const r = ratingOf(who), solvedRows = problems(who, false), failedRows = problems(who, true);
  const rows = unsolved ? failedRows : solvedRows;
  todo = unsolved
    ? { rows, months: false, dated: false, listTitle: 'Failed', emptyTitle: who + ' has nothing failed', emptyText: 'Every problem they failed is solved now.', emptyAction: '' }
    : { rows, months: false, dated: true, listTitle: 'Solved', sols: true, emptyTitle: 'Nothing new here', emptyText: 'You have solved every problem on their solved list.', emptyAction: '' };
  return head + `<div class="listhead"><span><b>${esc(who)}</b> · <em class="${tint(r)}">${esc(rankOf(r))}${r ? ' ' + r : ''}</em></span></div>
    <div class="seg">
      <a class="${unsolved ? '' : 'on'}" href="#todo/${esc(who)}">Solved <span class="n">${solvedRows.length}</span></a>
      <a class="${unsolved ? 'on' : ''}" href="#todo/${esc(who)}/unsolved">Failed <span class="n">${failedRows.length}</span></a>
    </div>
    <p class="hint">${unsolved ? 'Problems they tried and have not passed, easiest first. Yours are the ones marked you solved.'
      : 'Problems they solved that you have not, sorted by rating. The date is when they solved it; solution opens their accepted submission.'}</p>`
    + todoToolbar(rows) + '<div id="todolist"></div>';
}

function solvedPage() {
  const rows = mySolves();
  todo = {
    rows, months: true, dated: true, sols: true, listTitle: 'Solved',
    emptyTitle: 'No dated solves yet', emptyText: 'The first sync dates your history.', emptyAction: ''
  };
  const nowKey = monthKeyOf(Math.floor(Date.now() / 1000));
  const thisMonth = rows.filter(p => p.date && monthKeyOf(p.date) === nowKey).length;
  return `<h1>Solved history</h1>
    <div class="listhead"><span>Every problem you have passed on Codeforces · newest first</span>
    <span><b>${rows.length}</b> solved${thisMonth ? ` · ${thisMonth} this month` : ''}</span></div>`
    + todoToolbar(rows) + '<div id="todolist"></div>';
}
/* ---------- followed accounts ---------- */
function followedPage() {
  const total = data.friends.reduce((n, h) => n + problems(h, false).length + problems(h, true).length, 0);
  const table = data.friends.map(h => {
    const r = ratingOf(h), mx = maxRatingOf(h);
    return `<div class="frow wide">
      <a class="fwho" href="#todo/${esc(h)}"><b>${esc(h)}</b><em class="${tint(r)}">${rankOf(r)}${r ? ' ' + r : ''}${mx ? ' · max ' + mx : ''}</em></a>
      <span class="fstats">
        <span class="fnum" title="Problems in their Solved list"><b>${problems(h, false).length}</b><em>solved</em></span>
        <span class="fnum" title="Problems in their Failed list"><b>${problems(h, true).length}</b><em>failed</em></span>
      </span>
      <button class="ghost danger" data-unfollow="${esc(h)}">Unfollow</button>
    </div>`;
  }).join('');
  return `<h1>Followed accounts</h1>
    <form id="follow" class="filters"><input name="handle" placeholder="Codeforces handle" required><button class="primary">Follow</button></form>
    <section class="panel"><h2>Total <span>${total}</span></h2><div class="body">
      ${table || '<p class="empty">Nobody followed yet.</p>'}</div></section>`;
}

/* ---------- the shell ---------- */
function fillHeader() {
  const me = data.me;
  const hist = me ? (user(me).r || []) : [], r = hist.length ? hist[hist.length - 1][1] : 0;
  $('avatar').textContent = me ? me.slice(0, 2) : 'CF';
  $('who-handle').textContent = me || 'Codeforces Companion';
  const chip = $('who-chip');
  if (me) {
    chip.hidden = false;
    chip.textContent = `${rankOf(r)}${r ? ' ' + r : ''}`;
    chip.className = 'chip ' + tint(r);
    const meta = `${hist.length} rated contest${hist.length === 1 ? '' : 's'}${maxRatingOf(me) ? ' · max ' + maxRatingOf(me) : ''}`;
    const st = syncedText();
    $('who-meta').textContent = st ? `${meta} · ${st}` : meta;
  } else {
    chip.hidden = true;
    $('who-meta').textContent = 'Your problems, your TODO, your friends’ progress.';
  }
  fillNav();
  const days = me ? daily(me) : {}, s = me ? streakOf(days) : 0;
  $('who-streak').hidden = !s;
  $('streak-num').textContent = s;
}
function setNav(page) {
  const key = page === 'todo' ? 'todo' : page === 'solved' ? 'solved' : page === 'followed' ? 'followed' : page === 'notes' ? 'notes' : 'dashboard';
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('on', a.dataset.nav === key);
}
function render(force) {
  if (!data || (!force && /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName))) return;
  const [page, who = 'me', sub] = location.hash.slice(1).split('/');
  fillHeader(); setNav(page);
  const body = !data.me
    ? '<h1>Welcome</h1><form id="me" class="filters"><input name="handle" placeholder="Your Codeforces handle" required><button class="primary">Start</button></form>'
    : page === 'todo' ? todoPage(who, sub === 'unsolved')
      : page === 'solved' ? solvedPage()
        : page === 'followed' ? followedPage() : page === 'notes' ? notesPage() : dashboard();
  $('view').innerHTML = (error ? `<div class="banner">${esc(error)}</div>` : '') + body;
  $('nextup') ? startNextUp() : stopNextUp();
  startWheels();
  renderTodoList();
  renderGeneralList();
  if (todo === null && $('genlist')) fillGeneral();
}
function gate(title, text, buttons) {
  $('view').innerHTML = `<h1>${title}</h1><p>${esc(text)}</p>` + buttons;
}
const chooser = text => gate('Where should your data be saved?', text, '<button class="primary" data-act="create">Create a data file</button> <button data-act="open">Open my existing file</button>');

/* ---------- actions ---------- */
function afterNote() {
  if (!(data.notes || []).length && location.hash === '#notes') location.hash = '#todo/general';
  else render(true);
}
const actions = {
  create: async () => useFile(await showSaveFilePicker({ suggestedName: 'cf-companion.json', types })),
  open: async () => useFile(await showOpenFilePicker({ types, mode: 'readwrite' }).then(a => a[0])),
  resume: async () => {
    const h = await get('file');
    if (await h.requestPermission({ mode: 'readwrite' }) === 'granted') await useFile(h);
  },
  filters: () => { filtersOpen = !filtersOpen; render(true); },
};
document.addEventListener('click', async e => {
  const chip = e.target.closest('[data-band]');
  if (chip) { filter.band = chip.getAttribute('data-band'); refreshList(); return; }
  const sol = e.target.closest('[data-sol]');
  if (sol) { const k = sol.getAttribute('data-sol'); solOpen.has(k) ? solOpen.delete(k) : solOpen.add(k); refreshList(); return; }
  const tab = e.target.closest('[data-site]');
  if (tab) { genSite = tab.getAttribute('data-site'); filter = {}; render(true); return; }
  const more = e.target.closest('[data-more]');
  if (more) { const k = more.getAttribute('data-more'); openMonths.has(k) ? openMonths.delete(k) : openMonths.add(k); refreshList(); return; }
  const months = e.target.closest('[data-months]');
  if (months) { monthsOpen = !monthsOpen; refreshList(); return; }
  const clear = e.target.closest('[data-clear]');
  if (clear) {
    filter = {}; const f = $('filter');
    if (f) { f.find.value = ''; f.tag.value = ''; }
    refreshList(); return;
  }
  const noteDel = e.target.closest('[data-notedel]');
  if (noteDel) {
    const u = noteDel.getAttribute('data-notedel');
    data.general = data.general.filter(g => g.url !== u);
    data.notes = (data.notes || []).filter(n => n.url !== u);
    await save(); afterNote(); return;
  }
  const noteOff = e.target.closest('[data-notedismiss]');
  if (noteOff) {
    const u = noteOff.getAttribute('data-notedismiss');
    data.notes = (data.notes || []).filter(n => n.url !== u);
    await save(); afterNote(); return;
  }
  const del = e.target.closest('[data-del]');
  if (del) {
    if (confirm('Delete this link?')) {
      const gone = data.general[+del.getAttribute('data-del')];
      data.general.splice(+del.getAttribute('data-del'), 1);
      if (gone) data.notes = (data.notes || []).filter(n => n.url !== gone.url);
      await save(); render(true);
    }
    return;
  }
  const { act, unfollow } = e.target.dataset;
  if (unfollow && confirm(`Unfollow ${unfollow}?`)) {
    data.friends = data.friends.filter(h => h !== unfollow); delete data.users[unfollow]; await save(); render(true);
  }
  if (act) try { await actions[act](); } catch (err) {
    if (err.name === 'AbortError') return;
    if (data) { error = err.message; render(true); } else chooser(err.message);
  }
});
document.addEventListener('input', e => { if (e.target.name === 'find') { filter.find = e.target.value; refreshList(); } });
document.addEventListener('change', e => { if (e.target.name === 'tag') { filter.tag = e.target.value; refreshList(); } });
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, v = Object.fromEntries(new FormData(form));
  try {
    if (form.id === 'filter') filter = { ...filter, find: v.find, tag: v.tag };
    else if (form.id === 'add') await addGeneral(v);
    else {
      const [{ handle }] = await api('user.info', { handles: v.handle.trim() });
      if (form.id === 'me') data.me = handle;
      else if (handle !== data.me && !data.friends.includes(handle)) data.friends.push(handle);
      await save(); sync();
    }
    error = '';
  } catch (err) { error = err.message; }
  render(true);
});
addEventListener('hashchange', () => { filter = {}; filtersOpen = false; openMonths = new Set(); monthsOpen = false; genSite = ''; solOpen = new Set(); render(true); });

(async () => {
  if (!canFile) { data = parse(await get('data') || ''); return start(); }
  const h = await get('file');
  if (!h) return chooser('Pick a place once. The app remembers it and saves there.');
  if (await h.queryPermission({ mode: 'readwrite' }) !== 'granted') {
    return gate('Welcome back', `Allow access to ${h.name} to continue.`, '<button class="primary" data-act="resume">Continue</button> <button data-act="open">Choose another file</button>');
  }
  try { await useFile(h); } catch (e) { chooser(e.message); }
})();
