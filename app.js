'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const canFile = 'showSaveFilePicker' in window;
const types = [{ description: 'Data file', accept: { 'application/json': ['.json'] } }];
const blank = () => ({ app: 'cf-companion', me: '', friends: [], users: {}, general: [] });
let data = null, file = null, error = '', filter = {}, busy = false, writing = Promise.resolve();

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
function start() { error = ''; render(true); sync(); setInterval(sync, 300000); }

/* ---------- Codeforces ---------- */
let lastCall = 0;
async function api(method, params) {
  await new Promise(r => setTimeout(r, Math.max(0, lastCall + 2100 - Date.now())));
  lastCall = Date.now();
  const res = await fetch(`https://codeforces.com/api/${method}?${new URLSearchParams(params)}`);
  const json = await res.json();
  if (json.status !== 'OK') throw new Error(json.comment);
  return json.result;
}
async function update(handle) {
  let u = data.users[handle] ||= { last: 0, s: {}, f: {} };
  let subs = await api('user.status', u.last ? { handle, from: 1, count: 100 } : { handle });
  if (u.last && subs.length === 100 && subs[99].id > u.last) subs = await api('user.status', { handle });
  let max = u.last, testing = Infinity;
  for (const x of subs) {
    if (!x.verdict || x.verdict === 'TESTING') { testing = Math.min(testing, x.id); continue; }
    max = Math.max(max, x.id);
    const p = x.problem;
    if (p.contestId) u[x.verdict === 'OK' ? 's' : 'f'][`${p.contestId}/${p.index}`] = [p.name, p.rating || 0, p.tags || []];
  }
  u.last = Math.min(max, testing - 1);
}
async function sync() {
  if (busy || !data.me) return;
  busy = true; const errors = [];
  for (const h of [data.me, ...data.friends]) {
    try { await update(h); render(); } catch (e) { errors.push(`${h}: ${e.message}`); }
  }
  await save(); busy = false;
  error = errors.length ? 'Sync failed. ' + errors.join(' · ') : '';
  render();
}

/* ---------- lists are worked out from the submissions ---------- */
const user = h => data.users[h] || { s: {}, f: {} };
function problems(who, unsolved) {
  const mine = user(data.me), u = user(who === 'me' ? data.me : who);
  const source = who === 'me' || unsolved ? u.f : u.s;
  const skip = unsolved ? u.s : mine.s;
  return Object.entries(source).filter(([k]) => !skip[k])
    .map(([k, [name, rating, tags]]) => ({ k, name, rating, tags, mine: unsolved && !!mine.s[k] }))
    .sort((a, b) => (a.rating || 1e9) - (b.rating || 1e9));
}

/* ---------- pages ---------- */
const color = r => 'rc-' + (!r ? 'none' : r < 1200 ? 'gray' : r < 1400 ? 'green' : r < 1600 ? 'cyan' : r < 1900 ? 'blue' : r < 2100 ? 'violet' : r < 2400 ? 'orange' : 'red');
function row(p) {
  const [c, i] = p.k.split('/');
  const url = `https://codeforces.com/${c >= 100000 ? 'gym' : 'contest'}/${c}/problem/${encodeURIComponent(i)}`;
  return `<div class="row"><div><a class="prob ${color(p.rating)}" href="${url}" target="_blank" rel="noopener"><i>${p.rating || '—'}</i><span>${esc(c + i + '  ' + p.name)}</span></a>`
    + (p.mine ? '<span class="mine">Solved by you</span>' : '')
    + `<span class="tags">${p.tags.map(t => `<em>${esc(t)}</em>`).join('')}</span></div></div>`;
}
const tab = (href, on, label) => `<a class="${on ? 'on' : ''}" href="${href}">${esc(label)}</a>`;

function todoPage(who, unsolved) {
  let html = '<h1>TODO lists</h1><div class="tabs">' + tab('#todo/me', who === 'me', 'My TODO')
    + data.friends.map(h => tab('#todo/' + h, who === h, h)).join('') + tab('#todo/general', who === 'general', 'General list') + '</div>';
  if (who === 'general') {
    return html + `<form id="add" class="filters"><input name="title" placeholder="Title" required><input name="url" type="url" placeholder="Link" required><button>Add</button></form>`
      + data.general.map(g => `<div class="row"><a class="linkitem" href="${/^https?:/i.test(g.url) ? esc(g.url) : '#'}" target="_blank" rel="noopener">${esc(g.title)}</a></div>`).join('');
  }
  if (who !== 'me') {
    html += `<h2>${esc(who)}</h2><div class="tabs">` + tab('#todo/' + who, !unsolved, 'Solved ' + problems(who, false).length)
      + tab(`#todo/${who}/unsolved`, unsolved, 'Unsolved ' + problems(who, true).length) + '</div>';
  }
  const all = problems(who, unsolved), f = filter;
  const tags = [...new Set(all.flatMap(p => p.tags))].sort();
  const list = all.filter(p => (!f.find || (p.k.replace('/', '') + ' ' + p.name).toLowerCase().includes(f.find.toLowerCase()))
    && (!f.min || p.rating >= +f.min) && (!f.max || (p.rating && p.rating <= +f.max)) && (!f.tag || p.tags.includes(f.tag)));
  return html + `<form id="filter" class="filters"><input name="find" placeholder="Name or ID" value="${esc(f.find)}">
    <input name="min" type="number" step="100" placeholder="Min rating" value="${esc(f.min)}"><input name="max" type="number" step="100" placeholder="Max rating" value="${esc(f.max)}">
    <select name="tag"><option value="">All tags</option>${tags.map(t => `<option ${t === f.tag ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select><button>Filter</button></form>`
    + (list.map(row).join('') || '<p class="empty">No problems here.</p>');
}
function followedPage() {
  return '<h1>Followed accounts</h1><form id="follow" class="filters"><input name="handle" placeholder="Codeforces handle" required><button class="primary">Follow</button></form>'
    + data.friends.map(h => `<section class="card"><div class="row"><a href="#todo/${esc(h)}">${esc(h)}</a><button class="ghost danger" data-unfollow="${esc(h)}">Unfollow</button></div></section>`).join('');
}
function dashboard() {
  const tile = (n, label) => `<div class="tile"><b>${n}</b><span>${esc(label)}</span></div>`;
  return '<h1>Dashboard</h1><div class="tiles">' + tile(Object.keys(user(data.me).s).length, 'Solved by you')
    + tile(problems('me').length, 'In My TODO') + tile(data.friends.length, 'Followed') + '</div>'
    + (canFile ? `<small>Saved in ${esc(file.name)} on your device.</small>`
      : '<p><button data-act="export">Export data</button> <button data-act="import">Import data</button></p><small>Saved inside this browser. Clearing browser data deletes it, so export a copy.</small>');
}

function render(force) {
  if (!data || (!force && /INPUT|SELECT/.test(document.activeElement?.tagName))) return;
  const [page, who = 'me', sub] = location.hash.slice(1).split('/');
  const body = !data.me ? '<h1>Welcome</h1><form id="me" class="filters"><input name="handle" placeholder="Your Codeforces handle" required><button class="primary">Start</button></form>'
    : page === 'todo' ? todoPage(who, sub === 'unsolved') : page === 'followed' ? followedPage() : dashboard();
  $('view').innerHTML = (error ? `<div class="banner">${esc(error)}</div>` : '') + body;
}
function gate(title, text, buttons) {
  $('view').innerHTML = `<h1>${title}</h1><p>${esc(text)}</p>` + buttons;
}
const chooser = text => gate('Where should your data be saved?', text, '<button class="primary" data-act="create">Create a data file</button> <button data-act="open">Open my existing file</button>');

/* ---------- actions ---------- */
const actions = {
  create: async () => useFile(await showSaveFilePicker({ suggestedName: 'cf-companion.json', types })),
  open: async () => useFile(await showOpenFilePicker({ types, mode: 'readwrite' }).then(a => a[0])),
  resume: async () => {
    const h = await get('file');
    if (await h.requestPermission({ mode: 'readwrite' }) === 'granted') await useFile(h);
  },
  export: () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = 'cf-companion.json'; a.click();
  },
  import: () => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.json';
    i.onchange = async () => {
      try { data = parse(await i.files[0].text()); await save(); render(true); sync(); }
      catch (e) { error = e.message; render(true); }
    };
    i.click();
  },
};
document.addEventListener('click', async e => {
  const { act, unfollow } = e.target.dataset;
  if (unfollow && confirm(`Unfollow ${unfollow}?`)) {
    data.friends = data.friends.filter(h => h !== unfollow); delete data.users[unfollow]; await save(); render(true);
  }
  if (act) try { await actions[act](); } catch (err) {
    if (err.name === 'AbortError') return;
    if (data) { error = err.message; render(true); } else chooser(err.message);
  }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, v = Object.fromEntries(new FormData(form));
  try {
    if (form.id === 'filter') filter = v;
    else if (form.id === 'add') { data.general.push(v); await save(); }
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
addEventListener('hashchange', () => { filter = {}; render(true); });

(async () => {
  if (!canFile) { data = parse(await get('data') || ''); return start(); }
  const h = await get('file');
  if (!h) return chooser('Pick a place once. The app remembers it and saves there.');
  if (await h.queryPermission({ mode: 'readwrite' }) !== 'granted') {
    return gate('Welcome back', `Allow access to ${h.name} to continue.`, '<button class="primary" data-act="resume">Continue</button> <button data-act="open">Choose another file</button>');
  }
  try { await useFile(h); } catch (e) { chooser(e.message); }
})();
