'use strict';
/* Sprout (formerly Baby Tracker) — offline-first, syncs through a private GitHub repo when set up.
   Data model: every record is one JSON object { id, t, updated, deleted, ... }
   t = 'kid' | 'event' | 'food'. Events have { kid, type, start, end?, ...fields }.
   To add a new kind of log later: add it to TYPES, give it a sheet in SHEETS,
   and (optionally) a line in describe() and dayTotals(). No database change needed. */

const APP_VERSION = '2.68'; // keep in sync with version.json
const M = 60e3, H = 3600e3, D = 864e5;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round1 = n => Math.round(n * 10) / 10;
const sod = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
const fmtTime = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDay = ms => { const d0 = sod(Date.now()); if (ms === d0) return 'Today'; if (ms === addDays(d0, -1)) return 'Yesterday'; return new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); };
const fmtDur = ms => { ms = Math.max(0, ms); const h = Math.floor(ms / H), m = Math.floor((ms % H) / M); if (h) return `${h}h ${String(m).padStart(2, '0')}m`; if (m) return `${m}m`; return `${Math.floor(ms / 1000)}s`; };
const fmtClock = ms => { ms = Math.max(0, ms); const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0'); };
const ago = ms => { const d = Date.now() - ms; if (d < M) return 'just now'; return fmtDur(d) + ' ago'; };
const toInput = ms => { const d = new Date(ms); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const fromInput = s => s ? new Date(s).getTime() : NaN;
const minsOfDay = ms => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
const clockFromMins = m => { const d = new Date(); d.setHours(0, 0, 0, 0); return fmtTime(d.getTime() + m * M); };

/* ---------------- local storage ---------------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('bt_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bt_' + k, JSON.stringify(v)); } catch { } }
};

// Safari fix (same as idb-keyval's): poke indexedDB.databases() until IndexedDB answers.
function idbWake() {
  if (!indexedDB.databases || !/Safari/.test(navigator.userAgent) || /Chrome|Android/.test(navigator.userAgent)) return Promise.resolve();
  let iv; return Promise.race([new Promise(res => { const poke = () => indexedDB.databases().finally(res); iv = setInterval(poke, 100); poke(); }), new Promise(res => setTimeout(res, 1500))]).finally(() => clearInterval(iv));
}
const Store = {
  recs: new Map(), idb: null,
  async init() {
    try {
      // iOS Safari bug: right after the app reloads (e.g. an update), indexedDB.open can hang forever,
      // which left a blank screen. Wake IndexedDB up first, and give each open attempt a time limit.
      await idbWake();
      const open = () => new Promise((res, rej) => {
        const r = indexedDB.open('baby-tracker', 1), to = setTimeout(() => rej(new Error('idb timeout')), 3000);
        r.onupgradeneeded = () => r.result.createObjectStore('recs', { keyPath: 'id' });
        r.onsuccess = () => { clearTimeout(to); res(r.result); }; r.onerror = () => { clearTimeout(to); rej(r.error); };
        r.onblocked = () => { clearTimeout(to); rej(new Error('idb blocked')); };
      });
      try { this.idb = await open(); } catch { await idbWake(); this.idb = await open(); }
      const all = await new Promise((res, rej) => { const q = this.idb.transaction('recs').objectStore('recs').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      all.forEach(r => this.recs.set(r.id, r));
    } catch (e) {
      this.idb = null; LS.get('recs', []).forEach(r => this.recs.set(r.id, r));
    }
  },
  persist(list) {
    if (this.idb) { try { const tx = this.idb.transaction('recs', 'readwrite'); const os = tx.objectStore('recs'); list.forEach(r => os.put(r)); return; } catch (e) { this.idb = null; } }
    LS.set('recs', [...this.recs.values()]);
  },
  // user-made change: stamp, keep, queue for sync
  save(rec) {
    rec.updated = Date.now();
    if (Sync.cfg.by && !rec.by) rec.by = Sync.cfg.by;
    this.recs.set(rec.id, rec); this.persist([rec]);
    Sync.queue.add(rec.id); Sync.saveQ(); invalidate(); Sync.soon(); render();
    return rec;
  },
  remove(rec) { rec.deleted = true; this.save(rec); },
  // change from the other phone
  merge(list) { const out = []; for (const r of list) { this.recs.set(r.id, r); out.push(r); } if (out.length) { this.persist(out); invalidate(); } }
};

/* ---------------- sync (private GitHub repo, see GHS below) ---------------- */
const Sync = {
  cfg: LS.get('sync', {}), queue: new Set(LS.get('queue', [])), busy: false, err: '', timer: null,
  get gh() { return true; },
  get ready() { return !!(this.cfg.ghRepo && this.cfg.ghToken); },
  saveCfg() { LS.set('sync', this.cfg); }, saveQ() { LS.set('queue', [...this.queue]); },
  signOut() { delete this.cfg.ghToken; this.saveCfg(); render(); },
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 600); },
  async run() {
    if (!this.ready || this.busy || !navigator.onLine) { renderSyncDot(); return; }
    this.busy = true; renderSyncDot();
    try {
      const got = await GHS.pull(); await GHS.push();
      this.cfg.lastSync = Date.now(); this.err = ''; this.saveCfg(); this.saveQ();
      if (got) render();
    } catch (e) { this.err = e.message || String(e); }
    finally { this.busy = false; renderSyncDot(); if (S.tab === 'settings' && !sheetOpen()) render(); }
  }
};

/* ---------------- sync through a private GitHub repo ----------------
   Layout of the data repo:  meta.json (kids, saved foods)  +  events/YYYY-MM.json (one file per month).
   Each phone: checks the repo's file list (cheap, cached with ETag), downloads only files that changed,
   merges record-by-record (newest edit wins), then uploads the month files it changed.
   If both phones save the same file at once, GitHub rejects the second one; that phone re-reads, merges and retries. */
const b64enc = str => { const b = new TextEncoder().encode(str); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(bin); };
const b64dec = str => new TextDecoder().decode(Uint8Array.from(atob(String(str).replace(/\s/g, '')), c => c.charCodeAt(0)));
function mergeRemote(list) {
  const incoming = [];
  for (const remote of list) {
    if (!remote || !remote.id) continue;
    const local = Store.recs.get(remote.id);
    if (!local || (remote.updated || 0) > (local.updated || 0)) { incoming.push(remote); Sync.queue.delete(remote.id); }
  }
  if (incoming.length) Store.merge(incoming);
  return incoming.length > 0;
}
// Family codes: blank (older phones) means the Hinton family, which is also the default
const HOME_FAMILY = 'hinton';
function famCode(f) { return String(f || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || HOME_FAMILY; }
const GHS = {
  get c() { return Sync.cfg; },
  // Each family gets its own folder (families/<code>/). The Hinton family (Tyler & Lauren) keeps the original files at the top of the repo.
  pre() { const f = famCode(this.c.ghFamily); return f === HOME_FAMILY ? '' : `families/${f}/`; },
  async api(path, opts = {}) {
    return fetch('https://api.github.com' + path, { cache: 'no-store', ...opts, headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + this.c.ghToken.trim(), 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) } });
  },
  async fail(r) {
    const t = await r.text().catch(() => ''); let m = ''; try { m = JSON.parse(t).message; } catch { }
    if (r.status === 401) return new Error('GitHub token is wrong or expired. Make a new one and paste it in Sync settings.');
    if (r.status === 403 || r.status === 404) return new Error(`GitHub says no access (${r.status}). Check the repo name and that the token has Contents: Read and write on it.`);
    return new Error(`GitHub error ${r.status}${m ? ': ' + m : ''}`);
  },
  async connect(repo, token, family = '') {
    this.c.ghFamily = famCode(family);
    this.c.ghRepo = repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, ''); this.c.ghToken = token;
    const r = await this.api(`/repos/${this.c.ghRepo}`); if (!r.ok) throw await this.fail(r);
    const j = await r.json();
    if (!j.private) throw new Error('That repo is public, so anyone could see your baby\'s data. Make it private first.');
    if (j.permissions && !j.permissions.push) throw new Error('The token can read but not save. Give it Contents: Read and write.');
    this.c.mode = 'github'; this.c.ghBranch = j.default_branch || 'main'; this.c.ghShas = {}; this.c.ghEtag = null;
    Sync.saveCfg(); Sync.queue = new Set(Store.recs.keys()); Sync.saveQ();
  },
  shardOf(r) { const p = this.pre(); if (r.t !== 'event') return p + 'meta.json'; const d = new Date(r.start || 0); return `${p}events/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.json`; },
  shardText(recs) { return '{"records":[\n' + recs.sort((a, b) => (a.start || 0) - (b.start || 0) || (a.id < b.id ? -1 : 1)).map(r => JSON.stringify(r)).join(',\n') + '\n]}\n'; },
  parse(text) { try { return JSON.parse(text).records || []; } catch { return []; } },
  async pull() {
    const c = this.c, shas = c.ghShas || (c.ghShas = {});
    const r = await this.api(`/repos/${c.ghRepo}/git/trees/${encodeURIComponent(c.ghBranch || 'main')}?recursive=1`, { headers: c.ghEtag ? { 'If-None-Match': c.ghEtag } : {} });
    if (r.status === 304) return false;
    if (r.status === 409 || r.status === 404) return false; // empty repo: nothing saved yet
    if (!r.ok) throw await this.fail(r);
    const j = await r.json(); let got = false; const p = this.pre();
    for (const f of j.tree || []) {
      const rel = f.path.startsWith(p) ? f.path.slice(p.length) : null;
      if (f.type !== 'blob' || rel == null || !(rel === 'meta.json' || /^events\/\d{4}-\d{2}\.json$/.test(rel)) || shas[f.path] === f.sha) continue;
      const b = await this.api(`/repos/${c.ghRepo}/git/blobs/${f.sha}`); if (!b.ok) throw await this.fail(b);
      if (mergeRemote(this.parse(b64dec((await b.json()).content)))) got = true;
      shas[f.path] = f.sha;
    }
    c.ghEtag = r.headers.get('ETag'); Sync.saveCfg();
    return got;
  },
  async refetch(path) { // someone else saved this file first: read theirs and merge before retrying
    const c = this.c, r = await this.api(`/repos/${c.ghRepo}/contents/${path}?ref=${encodeURIComponent(c.ghBranch || 'main')}`);
    if (r.status === 404) { delete c.ghShas[path]; return; }
    if (!r.ok) throw await this.fail(r);
    const j = await r.json(); let text = j.content ? b64dec(j.content) : '';
    if (!text && j.sha) { const b = await this.api(`/repos/${c.ghRepo}/git/blobs/${j.sha}`); text = b64dec((await b.json()).content); }
    mergeRemote(this.parse(text)); c.ghShas[path] = j.sha;
  },
  async push() {
    const c = this.c, paths = new Set();
    for (const id of [...Sync.queue]) { const r = Store.recs.get(id); if (r) paths.add(this.shardOf(r)); else Sync.queue.delete(id); }
    for (const path of paths) {
      for (let attempt = 0; ; attempt++) {
        const recs = [...Store.recs.values()].filter(r => this.shardOf(r) === path);
        const snap = new Map(recs.map(r => [r.id, r.updated]));
        const body = { message: `${Sync.cfg.by || 'phone'}: update ${path}`, content: b64enc(this.shardText(recs)), branch: c.ghBranch || 'main' };
        if (c.ghShas[path]) body.sha = c.ghShas[path];
        const r = await this.api(`/repos/${c.ghRepo}/contents/${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (r.ok) {
          c.ghShas[path] = (await r.json()).content.sha;
          for (const [id, up] of snap) { const cur = Store.recs.get(id); if (cur && cur.updated === up && this.shardOf(cur) === path) Sync.queue.delete(id); }
          Sync.saveQ(); Sync.saveCfg(); break;
        }
        if ((r.status === 409 || r.status === 422) && attempt < 4) { await this.refetch(path); continue; }
        throw await this.fail(r);
      }
    }
  }
};

/* ---------------- app state ---------------- */
const S = { tab: ({ sleep: 'insights', trends: 'insights' })[LS.get('tab', 'today')] || LS.get('tab', 'today'), ins: 'trends', kid: LS.get('kid', null), histDay: sod(Date.now()), trend: 7 };
const sheetOpen = () => !$('#sheetWrap').hidden;

const TYPES = {
  nurse: { icon: '🤱', label: 'Nurse', color: 'var(--c-nurse)' },
  bottle: { icon: '🍼', label: 'Bottle', color: 'var(--c-bottle)' },
  food: { icon: '🥣', label: 'Food', color: 'var(--c-food)' },
  diaper: { icon: '🧷', label: 'Diaper', color: 'var(--c-diaper)' },
  sleep: { icon: '😴', label: 'Sleep', color: 'var(--c-sleep)' },
  pump: { icon: '💧', label: 'Pump', color: 'var(--c-pump)' },
  bath: { icon: '🛁', label: 'Bath', color: 'var(--c-bath)' },
  wake: { icon: '☀️', label: 'Woke up', color: 'var(--c-wake)' },
  growth: { icon: '📏', label: 'Growth', color: 'var(--c-growth)' },
};

/* ---------------- icons (drawn in code, recolorable via CSS color) ----------------
   Log icons are solid shapes (no cutouts); tab icons are rounded outlines. */
const IC = {
  bottle: [['f', 'M10.5 5.6V3.7c0-1 .7-1.7 1.5-1.7s1.5.7 1.5 1.7v1.9z'], ['f', 'M8 6.3h8v2.1H8z'], ['f', 'M8.6 9.1h6.8l.9 2.2-.5 1.5.5 1.5v6.2a1.9 1.9 0 0 1-1.9 1.9H9.6a1.9 1.9 0 0 1-1.9-1.9v-6.2l.5-1.5-.5-1.5z']],
  nurse: [['f', 'M12 20.5s-7.5-4.6-7.5-10.4A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.7c0 5.8-7.5 10.4-7.5 10.4z']],
  food: [['f', 'M3 11.5h18a9 8 0 0 1-18 0z'], ['s', 'M9 21h6'], ['s', 'M13.5 11.5 18.5 4']],
  diaper: [['f', 'M3 5.5h18v4.2c-2.6.2-4.4 2.1-4.9 4.7l-.6 3.4a1.4 1.4 0 0 1-1.4 1.2H9.9a1.4 1.4 0 0 1-1.4-1.2l-.6-3.4C7.4 11.8 5.6 9.9 3 9.7z']],
  sleep: [['f', 'M19.5 14.8A7.8 7.8 0 1 1 9.2 4.5a6.2 6.2 0 0 0 10.3 10.3z'], ['s', 'M15 3h4l-4 4h4']],
  pump: [['f', 'M12 3c3.5 4.4 6 7.9 6 11a6 6 0 0 1-12 0c0-3.1 2.5-6.6 6-11z']],
  growth: [['f', 'M3.5 14h4.5v7H3.5z'], ['f', 'M9.75 9h4.5v12h-4.5z'], ['f', 'M16 4h4.5v17H16z']],
  bath: [['f', 'M3 11.5h18v1.5a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6z'], ['s', 'M7 19l-1 2M17 19l1 2'], ['s', 'M6 11.5V6.5a2 2 0 0 1 4 0'], ['s', 'M14 7.5h.01M17 5.5h.01M16.5 9h.01']],
  wake: [['f', 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8z'], ['s', 'M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4']],
  sync: [['s', 'M4.5 12a7.5 7.5 0 0 1 13.2-4.9M19.5 12a7.5 7.5 0 0 1-13.2 4.9'], ['s', 'M18 3.5v4h-4M6 20.5v-4h4']],
  phone: [['f', 'M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2z']],
  cloud: [['f', 'M7 18.5a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.5 1.7 3.9 3.9 0 0 1-.5 7.3z']],
  kids: [['f', 'M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8z'], ['f', 'M4.5 20.5c0-4 3.4-7 7.5-7s7.5 3 7.5 7z']],
  pouch: [['f', 'M9.5 2.5h5v3h-5z'], ['f', 'M10.5 6h3v1.5h-3z'], ['f', 'M7 8.5h10l1 3v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-8z']],
  dwet: [['f', 'M12 3.5c3.2 4 5.5 7.2 5.5 10a5.5 5.5 0 0 1-11 0c0-2.8 2.3-6 5.5-10z']],
  dpoo: [['f', 'M8.5 9.5c0-2 1.6-3.5 3.5-5 .3 1.4 1.5 2 2.6 2.6A2.6 2.6 0 0 1 15.5 9.5z'], ['f', 'M6.5 10.5h11a2.5 2.5 0 0 1 0 5h-11a2.5 2.5 0 0 1 0-5z'], ['f', 'M4.5 16.5h15a2.5 2.5 0 0 1 0 5h-15a2.5 2.5 0 0 1 0-5z']],
  ddry: [['f', 'M12 2.5l2.2 6.3 6.3 2.2-6.3 2.2L12 19.5l-2.2-6.3L3.5 11l6.3-2.2z'], ['f', 'M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9z']],
  today: [['f', 'M4 11 12 4l8 7v8.5A1.5 1.5 0 0 1 18.5 21H15v-5.5H9V21H5.5A1.5 1.5 0 0 1 4 19.5z']],
  history: [['f', 'M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18.5z'], ['s', 'M4 10h16'], ['s', 'M8.5 3v4M15.5 3v4']],
  insights: [['s', 'M6 20v-6M12 20V8M18 20V4']],
  settings: [['s', 'M4 7h9M19 7h1M4 17h3M13 17h7'], ['f', 'M16 4.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4zM10 14.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z']],
};
// solid: filled shapes; line: everything as a rounded outline (tab bar)
function svgI(name, line) {
  const parts = IC[name] || IC.wake;
  return `<svg class="svi" viewBox="0 0 24 24" aria-hidden="true">${parts.map(([k, d]) => line || k === 's'
    ? `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${line ? 2 : 2.4}" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="${d}" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>`).join('')}</svg>`;
}
// card header: colored icon tile + title
const hd = (ic, c, t, extra = '') => `<h3 class="ch"><span class="ti2 pop" style="--tc:${c}">${svgI(ic)}</span><span class="cht">${t}</span>${extra}</h3>`;
const iconName = t => t === 'feed' ? 'bottle' : t;
// "ink" = deep tile with colored icon (lists); "pop" = solid color tile with white icon (things you tap to log)
const tileI = (t, kind = 'ink', color) => `<span class="ti2 ${kind}" style="--tc:${color || (TYPES[t] || TYPES.bottle).color}">${svgI(iconName(t))}</span>`;
const QUICK = ['nurse', 'bottle', 'food', 'pump', 'diaper', 'sleep', 'bath'];
const FEEDS = ['bottle', 'food', 'nurse'];
// Row of feed types at the top of a new feed, so you can switch between them.
const feedSwitch = cur => `<div class="fsw">${FEEDS.map(t => `<button class="${t === cur ? 'on' : ''}" style="--tc:${TYPES[t].color}" data-act="feed-switch" data-type="${t}">${tileI(t, 'pop')}${TYPES[t].label}</button>`).join('')}</div>`;
const icon = type => tileI(type, 'pop');
const tile = (type, sub, extra = '') => `<button class="qa" style="--tc:${TYPES[type].color}" data-act="add" data-type="${type}" ${extra}><span class="oval"><span>${TYPES[type].icon}</span></span>${TYPES[type].label}<small>${sub || '&nbsp;'}</small></button>`;

let _ev = null, _nm = null;
function invalidate() { _ev = null; _nm = null; }
function evs(kidId) {
  if (!_ev) {
    _ev = new Map();
    for (const r of Store.recs.values()) { if (r.t !== 'event' || r.deleted) continue; if (!_ev.has(r.kid)) _ev.set(r.kid, []); _ev.get(r.kid).push(r); }
    for (const a of _ev.values()) a.sort((x, y) => x.start - y.start);
  }
  return _ev.get(kidId) || [];
}
const kids = () => [...Store.recs.values()].filter(r => r.t === 'kid' && !r.deleted).sort((a, b) => (a.created || 0) - (b.created || 0));
// Built-in pouches: Happy Baby Clearly Crafted Stage 2, 4 oz. Calories from each pouch's nutrition label.
// Fixed ids so both phones share the same records; seeded with updated:1 so any real edit always wins a sync.
const POUCHES = [
  ['hb-apl-blu-oat', 'Apples, Blueberries & Oats', 80, '#2f5fd0', 'Apple Blueberry Oat'],
  ['hb-pear-sqsh-blk', 'Pears, Squash & Blackberries', 70, '#6f3aa8', 'Pear Squash Blackberry'],
  ['hb-apl-guava-beet', 'Apples, Guavas & Beets', 80, '#9b1f3d', 'Apple Guava Beet'],
  ['hb-ban-rasp-oat', 'Bananas, Raspberries & Oats', 90, '#d8343f', 'Banana Raspberry Oat'],
  ['hb-apl-pump-carr', 'Apples, Pumpkin & Carrots', 60, '#ea6a1f', 'Apple Pumpkin Carrot'],
  ['hb-swpot-mango-carr', 'Sweet Potatoes, Mangos & Carrots', 70, '#f39a15', 'Sweet Potato Mango Carrot'],
  ['hb-gbean-pear-spin', 'Green Beans, Pears & Spinach', 50, '#2e8f45', 'Green Bean Pear Spinach'],
  ['hb-apl-kale-avo', 'Apples, Kale & Avocado', 80, '#4aa63a', 'Apple Kale Avocado'],
  ['hb-ban-pine-avo-gran', 'Bananas, Pineapple, Avocado & Granola', 100, '#86b828', 'Pineapple Avocado Granola'],
  ['hb-pear-kale-spin', 'Pears, Kale & Spinach', 60, '#1d7a4a', 'Pear Kale Spinach'],
  ['hb-ban-swpot-papaya', 'Bananas, Sweet Potatoes & Papayas', 90, '#e8862a', 'Banana Sweet Potato Papaya'],
  ['hb-pear-zuc-pea', 'Pears, Zucchini & Peas', 60, '#5f9e2f', 'Pear Zucchini Pea'],
  ['hb-carr-straw-chick', 'Carrots, Strawberries & Chickpeas', 70, '#e0503a', 'Carrot Strawberry Chickpea'],
  ['hb-sqsh-mango-papaya', 'Squash, Mangos & Papayas', 60, '#f0b020', 'Squash Mango Papaya'],
  ['hb-sqsh-pear-apri', 'Squash, Pears & Apricots', 60, '#e39b3a', 'Squash Pear Apricot'],
  ['hb-pear-pump-peach-gran', 'Pears, Pumpkin, Peaches & Granola', 70, '#c9772b', 'Pear Pumpkin Peach Granola'],
  ['hb-ban-plum-gran', 'Bananas, Plums & Granola', 90, '#8a3f7a', 'Banana Plum Granola'],
];
function seedPouches() {
  const add = [];
  for (const [id, name, cal, color] of POUCHES) if (!Store.recs.has(id)) add.push({ id, t: 'food', name, cal, color, pouch: 1, uses: 0, updated: 1 });
  if (add.length) Store.merge(add);
}
// pouches, most-eaten lately first (last 14 days), then most recent, then catalog order
function pouchOrder(kid) {
  const since = Date.now() - 14 * D, st = new Map();
  for (const e of evs(kid.id)) if (e.type === 'food' && e.items) for (const i of e.items) if (i.food) {
    const v = st.get(i.food) || { n: 0, last: 0 }; if (e.start >= since) v.n += i.qty || 1; v.last = Math.max(v.last, e.start); st.set(i.food, v);
  }
  const ps = POUCHES.map(([id, , , , short], ix) => ({ f: Store.recs.get(id), short, ix, ...(st.get(id) || { n: 0, last: 0 }) })).filter(x => x.f && !x.f.deleted);
  return ps.sort((a, b) => b.n - a.n || b.last - a.last || a.ix - b.ix);
}
// every food (pouches + saved foods), most-eaten in the last 14 days first, then most recent, then pouch catalog, then name
function foodOrder(kid) {
  const since = Date.now() - 14 * D, st = new Map(), pix = new Map(POUCHES.map(([id], ix) => [id, ix]));
  for (const e of evs(kid.id)) if (e.type === 'food' && e.items) for (const i of e.items) if (i.food) {
    const v = st.get(i.food) || { n: 0, last: 0 }; if (e.start >= since) v.n += i.qty || 1; v.last = Math.max(v.last, e.start); st.set(i.food, v);
  }
  const short = new Map(POUCHES.map(p => [p[0], p[4]]));
  return foods().map(f => ({ f, short: short.get(f.id), ix: pix.has(f.id) ? pix.get(f.id) : 999, ...(st.get(f.id) || { n: 0, last: 0 }) }))
    .sort((a, b) => b.n - a.n || b.last - a.last || a.ix - b.ix || a.f.name.localeCompare(b.f.name));
}
const foods = () => [...Store.recs.values()].filter(r => r.t === 'food' && !r.deleted).sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.name.localeCompare(b.name));
function curKid() { const ks = kids(); let k = ks.find(k => k.id === S.kid); if (!k && ks.length) { k = ks[ks.length - 1]; S.kid = k.id; LS.set('kid', k.id); } return k; }
const ageMonths = (kid, at = Date.now()) => (at - new Date(kid.birth + 'T00:00').getTime()) / (30.4375 * D);
function ageText(kid) {
  const b = new Date(kid.birth + 'T00:00'), n = new Date();
  let mo = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth(); if (n.getDate() < b.getDate()) mo--;
  if (mo < 1) { const w = Math.floor((n - b) / (7 * D)); return w < 1 ? Math.floor((n - b) / D) + ' days' : w + ' wk'; }
  if (mo < 24) { const anchor = new Date(b); anchor.setMonth(b.getMonth() + mo); const w = Math.floor((n - anchor) / (7 * D)); return `${mo} mo${w ? ' ' + w + ' wk' : ''}`; }
  return `${Math.floor(mo / 12)} yr ${mo % 12} mo`;
}

/* ---------------- feeding math ---------------- */
const calPer = (kid, milk) => { const c = kid.cal || {}; const b = +c.breast || 20, f = +c.formula || 20; return milk === 'breast' ? b : milk === 'formula' ? f : (b + f) / 2; };
function calOf(e, kid) {
  if (e.type === 'bottle') return (+e.oz || 0) * calPer(kid, e.milk);
  if (e.type === 'food') return (e.items || []).reduce((s, i) => s + (+i.cal || 0) * (+i.qty || 1), 0);
  return 0;
}
const ozEq = (cal, kid) => cal / calPer(kid, 'breast');
// Pouch/food amounts can be partial: 0.5 -> ½, 1.25 -> 1¼, 0.3 -> 0.3
const FRAC = { 0.25: '¼', 0.5: '½', 0.75: '¾' };
const rq = q => Math.round(q * 100) / 100;
function fmtQty(q) { q = rq(+q || 1); const w = Math.floor(q), f = FRAC[rq(q - w)]; return f ? (w ? String(w) : '') + f : String(q); }
const qtyTag = q => q === 1 ? '' : (q % 1 ? ' ' + fmtQty(q) : ' ×' + q);
// Volumes are stored in oz; each kid can display/enter in oz or ml.
const ML = 29.5735;
const useMl = kid => !!kid && kid.unit === 'ml';
const unitName = kid => useMl(kid) ? 'ml' : 'oz';
const toUnit = (oz, kid) => useMl(kid) ? Math.round(oz * ML / 5) * 5 : round1(oz);
const vol = (oz, kid) => `${toUnit(oz, kid)} ${unitName(kid)}`;
const fromUnit = (v, kid) => useMl(kid) ? v / ML : v;
const nurseMs = (e, side) => (e.segs || []).filter(s => !side || s.side === side).reduce((t, s) => t + ((s.end || Date.now()) - s.start), 0);

function dayTotals(kid, d0) {
  const d1 = addDays(d0, 1), now = Date.now();
  const t = { milkOz: 0, milkCal: 0, foodCal: 0, nurseN: 0, nurseMs: 0, bottles: 0, pumpOz: 0, pumps: 0, wet: 0, dirty: 0, diapers: 0, napMs: 0, nightMs: 0, naps: 0, baths: 0 };
  for (const e of evs(kid.id)) {
    if (e.type === 'sleep') {
      const s = Math.max(e.start, d0), en = Math.min(e.end || now, d1);
      const nt = isNight(e);
      if (en > s) nt ? t.nightMs += en - s : t.napMs += en - s;
      if (!nt && e.start >= d0 && e.start < d1) t.naps++;
      continue;
    }
    if (e.start < d0 || e.start >= d1) continue;
    if (e.type === 'bottle') { t.milkOz += +e.oz || 0; t.milkCal += calOf(e, kid); t.bottles++; }
    else if (e.type === 'food') t.foodCal += calOf(e, kid);
    else if (e.type === 'nurse') { t.nurseN++; t.nurseMs += nurseMs(e); }
    else if (e.type === 'diaper') { t.diapers++; if (e.kind === 'wet' || e.kind === 'both') t.wet++; if (e.kind === 'dirty' || e.kind === 'both') t.dirty++; }
    else if (e.type === 'bath') t.baths++;
    else if (e.type === 'pump') { t.pumpOz += +e.oz || 0; t.pumps++; }
  }
  t.totalCal = t.milkCal + t.foodCal; t.eqOz = t.milkOz + ozEq(t.foodCal, kid);
  return t;
}

/* ---------------- sleep model ----------------
   Starts from typical wake windows for the nap plan + age, then blends in
   this kid's own last 14 days (the more days logged, the more it trusts them). */
const PLAN = {
  4: { ww: [1.25, 1.5, 1.5, 1.5, 1.75], nap: [0.75, 0.75, 0.75, 0.5], ref: 3 },
  3: { ww: [2, 2.25, 2.5, 2.75], nap: [1, 1.25, 0.5], ref: 6.5 },
  2: { ww: [2.75, 3.25, 3.75], nap: [1.25, 1.25], ref: 11 },
  1: { ww: [5, 5.5], nap: [2], ref: 18 },
};
const TRANS = { 4: [3, 5], 3: [7, 9], 2: [13, 18] };
const WW_AGE = [[0, .75], [1, 1.1], [2, 1.3], [3, 1.5], [4, 1.8], [5, 2.05], [6, 2.3], [7, 2.55], [8, 2.75], [9, 3], [10, 3.25], [12, 3.5], [14, 4], [15, 4.75], [18, 5.5], [24, 6], [36, 6.5]];
function wwMid(m) { for (let i = 1; i < WW_AGE.length; i++) { const [a, va] = WW_AGE[i - 1], [b, vb] = WW_AGE[i]; if (m <= b) return va + (vb - va) * clamp((m - a) / (b - a), 0, 1); } return WW_AGE[WW_AGE.length - 1][1]; }
const typicalNaps = m => m < 3.5 ? 4 : m < 8 ? 3 : m < 15 ? 2 : 1;
const sleepsOf = kid => evs(kid.id).filter(e => e.type === 'sleep');

function morningWake(kid, d0) {
  let best = null;
  for (const e of evs(kid.id)) {
    if (e.type === 'sleep' && isNight(e) && e.end && e.end >= d0 + 4 * H && e.end <= d0 + 12 * H) best = Math.max(best || 0, e.end);
    if (e.type === 'wake' && e.start >= d0 + 3 * H && e.start <= d0 + 13 * H) best = Math.max(best || 0, e.start);
  }
  return best;
}
// Early-morning wake that's really part of the night: he woke from night sleep and is going
// back down within an hour, before late morning. Returns the night stretch it continues, or null.
const NIGHT_GAP = 60 * M, NIGHT_CUTOFF_H = 11;
function nightContinues(kid, t) {
  if (new Date(t).getHours() >= NIGHT_CUTOFF_H) return null;
  const prev = sleepsOf(kid).filter(e => e.end && e.end <= t + M).sort((a, b) => b.end - a.end)[0];
  return prev && isNight(prev) && t - prev.end <= NIGHT_GAP ? prev : null;
}
// Night or nap, as the app should count it. Older entries saved as a "nap" that really
// continued the night (back down within an hour of a night wake, before 11 AM) count as night,
// unless a parent picked Nap on purpose (napForced). Chains, so 5:00 and 6:30 wakes both merge.
function isNight(e) {
  if (e.night) return true;
  if (e.napForced) return false;
  if (!_nm) {
    _nm = new Set(); evs(''); // make sure the event cache is built
    for (const list of _ev.values()) {
      let nightEnd = null;
      for (const x of list) {
        if (x.type !== 'sleep') continue;
        const cont = !x.night && !x.napForced && nightEnd != null && x.start >= nightEnd - M && x.start - nightEnd <= NIGHT_GAP && new Date(x.start).getHours() < NIGHT_CUTOFF_H;
        if (cont) _nm.add(x.id);
        nightEnd = (x.night || cont) && x.end ? x.end : null;
      }
    }
  }
  return _nm.has(e.id);
}
const bedtimeOf = (kid, d0) => sleepsOf(kid).find(e => isNight(e) && e.start >= d0 + 15 * H && e.start < d0 + 28 * H) || null;
const napsBetween = (kid, a, b) => sleepsOf(kid).filter(e => !isNight(e) && e.start >= a && e.start < b);

function dayRecord(kid, d0) {
  const w = morningWake(kid, d0); if (!w) return null;
  const bed = bedtimeOf(kid, d0);
  const naps = napsBetween(kid, w, bed ? bed.start : d0 + 28 * H);
  if (!bed || naps.some(n => !n.end)) return { d0, w, naps, bed: null };
  const ww = []; let c = w; for (const n of naps) { ww.push(n.start - c); c = n.end; } ww.push(bed.start - c);
  return { d0, w, naps, bed, ww, n: naps.length };
}
// Sleep goal: steady wake-up, last nap done by, and bedtime (minutes after midnight). Off unless a parent turns it on.
const GOAL_DEF = { on: false, up: 420, nap: 960, bed: 1260 };
const goalOf = kid => ({ ...GOAL_DEF, ...(kid.goal || {}) });
const GOAL_GRACE = 30 * M;
const BAD_NAP = 6 * H; // a "nap" longer than this is a logging slip: leave it in the log, skip that day when learning
function sleepHistory(kid, days, offset = 0) {
  const out = [], t0 = sod(Date.now());
  for (let i = 1 + offset; i <= days + offset; i++) { const r = dayRecord(kid, addDays(t0, -i)); if (r && r.bed && !r.naps.some(n => n.end - n.start > BAD_NAP)) out.push(r); }
  return out;
}
function resolvePlan(kid) {
  if (kid.napPlan && kid.napPlan !== 'auto') return { n: +kid.napPlan, how: 'manual' };
  const hist = sleepHistory(kid, 7);
  if (hist.length >= 3) {
    const c = {}; hist.forEach(d => { const k = clamp(d.n, 1, 4); c[k] = (c[k] || 0) + 1; });
    let best = null; for (const k in c) if (best == null || c[k] > c[best] || (c[k] === c[best] && +k > +best)) best = k;
    return { n: +best, how: 'learned' };
  }
  return { n: typicalNaps(ageMonths(kid)), how: 'age' };
}
function windowsFor(kid, n) {
  const p = PLAN[n], m = ageMonths(kid);
  const sc = clamp(wwMid(m) / wwMid(p.ref), 0.55, 1.15);
  const hist = sleepHistory(kid, 14).filter(d => d.n === n);
  const blend = (def, samples) => { const med = median(samples); const w = samples.length / (samples.length + 3); return med == null ? def : def * (1 - w) + med * w; };
  const ww = p.ww.map((h, i) => blend(h * sc * H, hist.map(d => d.ww[i]).filter(x => x > 20 * M && x < 9 * H)));
  const nap = p.nap.map((h, i) => blend(h * H, hist.map(d => d.naps[i] && d.naps[i].end - d.naps[i].start).filter(x => x > 5 * M && x < 5 * H)));
  return { ww, nap, def: p.ww.map(h => h * sc * H), samples: hist.length };
}
function predict(kid) {
  const now = Date.now(), d0 = sod(now);
  const plan = resolvePlan(kid), W = windowsFor(kid, plan.n);
  const running = sleepsOf(kid).find(e => !e.end);
  if (running && isNight(running)) return { state: 'night', running, plan, W };
  const bed = bedtimeOf(kid, d0);
  if (bed) return { state: 'done', bed, plan, W };
  let wake = morningWake(kid, d0), estWake = false;
  if (!wake) { // no wake-up logged: use the first thing logged today after 4 AM, once it's later in the day
    const first = evs(kid.id).find(e => e.start >= d0 + 4 * H && e.start < now);
    if (first && now > d0 + 10 * H) { wake = Math.min(first.start, d0 + 9 * H); estWake = true; }
  }
  if (!wake) return { state: 'nowake', plan, W, running };
  const naps = napsBetween(kid, wake, now + 1);
  const wwAt = i => W.ww[Math.min(i, W.ww.length - 1)], napAt = i => W.nap[Math.min(i, W.nap.length - 1)];
  // Latest sensible bedtime: a bit after this kid's usual, never past 9:30 PM.
  const usual = median(sleepHistory(kid, 7).map(d => d.bed.start - sod(d.bed.start)).filter(x => x > 15 * H && x < 23 * H));
  const cap = d0 + Math.min(21.5 * H, usual ? usual + 45 * M : 20.5 * H);
  // Earliest sensible bedtime: not much before this kid's usual, never before 6 PM.
  // If the day runs early, add a short catnap to bridge to it; if that still isn't enough, hold bedtime at 6 PM.
  const floor = d0 + Math.max(18 * H, usual ? usual - 75 * M : 19 * H), hardFloor = d0 + 18 * H;
  const CATNAP = 25 * M;
  // After a short nap (under 40 min), sleep pressure builds faster, so the next window is ~12% shorter.
  const shortF = a => a && a.end && a.end - a.start < 40 * M ? 0.88 : 1;
  const g = goalOf(kid), goal = g.on ? { up: d0 + g.up * M, nap: d0 + g.nap * M, bed: d0 + g.bed * M } : null;
  // With a goal on, naps wrap up by the goal time (a late one gets at least 20 minutes).
  const napCap = (st, en) => goal ? Math.min(en, Math.max(goal.nap, st + 20 * M)) : en;
  let items, next, total = Math.max(plan.n, naps.length), dropped = 0, catnap = 0, held = false;
  while (true) {
    items = [{ kind: 'wake', start: wake, actual: true }]; next = null; let cur = wake, prev = null;
    for (let i = 0; i < total; i++) {
      const a = naps[i];
      if (a) { const est = a.start + napAt(i), end = a.end || Math.max(now, napCap(a.start, est)); items.push({ kind: 'nap', i, start: a.start, end, actual: true, running: !a.end, wakeBy: !a.end && goal && est > goal.nap ? napCap(a.start, est) : undefined }); cur = end; prev = a; continue; }
      const isCat = catnap && i === total - 1;
      let s = cur + (isCat ? wwAt(Math.max(0, i - 1)) : wwAt(i)) * shortF(prev); const it = { kind: 'nap', i, start: s, actual: false, catnap: isCat || undefined };
      if (!next) { next = it; if (s < now) { it.overdue = true; s = now; } }
      it.end = napCap(s, s + (isCat ? CATNAP : napAt(i))); items.push(it); cur = it.end; prev = null;
    }
    const bedIt = { kind: 'bed', start: cur + wwAt(Math.max(total, plan.n)) * shortF(prev), actual: false };
    if (goal) {
      // Too late in the day for another nap: skip it and go to bedtime.
      if (!catnap && total > naps.length && total > 1 && Math.max(items[items.length - 1].start, next && next.overdue ? now : 0) > goal.nap + 90 * M) { total--; dropped++; next = null; continue; }
      // Early day with room for it: a short catnap bridges to bedtime.
      if (!catnap && !held && bedIt.start < goal.bed - 90 * M && Math.max(now, cur + wwAt(Math.max(0, total - 1))) < goal.nap + 75 * M) { catnap = 1; total++; continue; }
      // Aim for the goal, up to 30 minutes early. Earlier still if he'd be up far past his usual window
      // (a missed nap), and never too soon after a late nap.
      const lastWW = wwAt(Math.max(total, plan.n)), lo = Math.min(goal.bed - 30 * M, Math.max(hardFloor, cur + lastWW * 1.4));
      bedIt.start = Math.max(clamp(bedIt.start, lo, goal.bed), cur + Math.min(lastWW, 4 * H) * 0.6);
      if (!next) { next = bedIt; if (bedIt.start < now) bedIt.overdue = true; }
      items.push(bedIt); break;
    }
    if (held || bedIt.start < hardFloor && catnap) { bedIt.start = Math.max(bedIt.start, hardFloor); held = true; }
    if (!next) { next = bedIt; if (bedIt.start < now) { bedIt.overdue = true; } }
    items.push(bedIt);
    if (bedIt.start > cap && total > naps.length && total > 1 && !catnap) { total--; dropped++; continue; }
    if (bedIt.start < floor && !catnap && !held) {
      // Only add a catnap if it hasn't been missed and there's room before bedtime for it.
      if (Math.max(now, cur + wwAt(Math.max(0, total - 1))) < d0 + 17 * H) { catnap = 1; total++; continue; }
      held = bedIt.start < hardFloor; if (held) continue;
    }
    if (catnap && bedIt.start > cap) { catnap = 0; total--; held = true; continue; } // catnap would push bed too late: skip it, hold bedtime
    break;
  }
  let tip = '';
  if (dropped && catnap) tip = `Running behind, so a short catnap (~${Math.round(CATNAP / M)} min) instead of a full nap keeps bedtime reasonable.`;
  else if (dropped && held) tip = 'Running behind and it\'s too late for a nap, so go for an early bedtime.';
  else if (dropped) tip = `Running late today, so the schedule skips ${dropped > 1 ? dropped + ' naps' : 'the last nap'} to keep bedtime reasonable.`;
  else if (catnap) tip = `Early day, so the schedule adds a short catnap (~${Math.round(CATNAP / M)} min) to bridge to a normal bedtime.`;
  else if (held) tip = 'Off day. Bedtime is held at an early-but-reasonable time; a short catnap can help him get there.';
  else if (next && next.kind === 'nap' && plan.n >= 3 && next.i === plan.n - 1 && next.start >= d0 + 17.5 * H)
    tip = 'This last nap is landing late. Option: skip it and do an earlier bedtime instead.';
  const runNap = running && !isNight(running) ? running : null;
  if (estWake && !tip) tip = `No wake-up logged today, so this guesses ${fmtTime(wake)}. Log it for better predictions.`;
  return { state: runNap ? 'napping' : 'awake', items, next, plan, W, running: runNap, wake, tip, total, goal };
}

function transition(kid, n) {
  if (!TRANS[n]) return null;
  const m = ageMonths(kid), [a, b] = TRANS[n];
  const last = sleepHistory(kid, 7), prev = sleepHistory(kid, 7, 7), W = windowsFor(kid, n);
  const sig = [];
  const skipped = last.filter(d => d.n < n).length;
  sig.push({ met: skipped >= 2, label: `Skipping or refusing nap ${n}`, detail: last.length ? `${skipped} of ${last.length} logged days` : '' });
  const lastNap = last.filter(d => d.n >= n).map(d => d.naps[n - 1].end - d.naps[n - 1].start);
  const lnMed = median(lastNap);
  sig.push({ met: lastNap.length >= 3 && lnMed < 35 * M, label: `Nap ${n} getting short`, detail: lnMed != null ? `typical ${fmtDur(lnMed)}` : '' });
  const firstNap = last.filter(d => d.n >= 1).map(d => d.naps[0].end - d.naps[0].start); const fnMed = median(firstNap);
  sig.push({ met: firstNap.length >= 3 && fnMed < 40 * M, label: 'Short first nap', detail: fnMed != null ? `typical ${fmtDur(fnMed)}` : '' });
  const bedM = d => { let x = minsOfDay(d.bed.start); if (x < 12 * 60) x += 1440; return x; };
  const bl = median(last.map(bedM)), bp = median(prev.map(bedM));
  const late = last.length >= 3 && (bl > 20 * 60 + 15 || (prev.length >= 3 && bl - bp >= 20));
  sig.push({ met: late, label: 'Bedtime drifting later', detail: bl != null ? `typical ${clockFromMins(bl % 1440)}` + (bp != null && prev.length >= 3 ? ` (was ${clockFromMins(bp % 1440)})` : '') : '' });
  const same = last.filter(d => d.n === n);
  const ratios = W.def.map((def, i) => { const md = median(same.map(d => d.ww[i]).filter(Boolean)); return md ? md / def : null; }).filter(Boolean);
  const avgR = ratios.length ? ratios.reduce((s, x) => s + x, 0) / ratios.length : null;
  sig.push({ met: same.length >= 3 && avgR >= 1.12, label: 'Happily staying awake longer', detail: avgR ? (Math.abs(avgR - 1) < 0.05 ? 'about typical for age' : `${Math.round(Math.abs(avgR - 1) * 100)}% ${avgR > 1 ? 'longer' : 'shorter'} than typical`) : '' });
  const fought = sleepsOf(kid).filter(e => e.fought && e.start > Date.now() - 7 * D).length;
  sig.push({ met: fought >= 3, label: 'Fighting naps / taking long to fall asleep', detail: `${fought} times this week` });
  const score = sig.filter(s => s.met).length;
  let status;
  if (m < a - 0.75) status = 'early'; else if (last.length < 3) status = 'needdata'; else if (score >= 3) status = 'ready'; else if (score === 2) status = 'close'; else status = 'notyet';
  return { from: n, to: n - 1, range: [a, b], m, sig, score, status, days: last.length };
}

/* ---------------- describe events ---------------- */
function describe(e, kid) {
  switch (e.type) {
    case 'nurse': { const l = nurseMs(e, 'L'), r = nurseMs(e, 'R'); return (!e.end ? 'In progress · ' : '') + [l ? 'L ' + fmtDur(l) : '', r ? 'R ' + fmtDur(r) : ''].filter(Boolean).join(' · ') || 'Nursing'; }
    case 'bottle': return `${vol(+e.oz || 0, kid)} ${e.milk === 'breast' ? 'breast milk' : e.milk === 'mixed' ? 'mixed' : 'formula'} · ${Math.round(calOf(e, kid))} cal`;
    case 'food': { const c = calOf(e, kid); return `${(e.items || []).map(i => i.name + qtyTag(+i.qty || 1)).join(', ') || 'Food'} · ${Math.round(c)} cal (≈${vol(ozEq(c, kid), kid)})`; }
    case 'diaper': { const k = { wet: 'Wet', dirty: 'Dirty', both: 'Wet + dirty', dry: 'Dry' }[e.kind] || 'Diaper'; return [k, e.color, e.consistency, e.blowout ? 'blowout' : '', e.rash ? 'rash' : ''].filter(Boolean).join(' · '); }
    case 'sleep': return (isNight(e) ? 'Night sleep' : 'Nap') + (e.end ? ' · ' + fmtDur(e.end - e.start) : ' · sleeping now') + (e.fought ? ' · fought it' : '');
    case 'pump': return `${vol(+e.oz || 0, kid)} pumped${e.mins ? ' · ' + e.mins + ' min' : ''}${e.side ? ' · ' + { L: 'left', R: 'right', B: 'both sides' }[e.side] : ''}`;
    case 'bath': return 'Bath';
    case 'wake': return 'Up for the day';
    case 'growth': return growthTxt(e) || 'Checkup';
  }
  return e.type;
}
const evTime = e => e.type === 'sleep' && e.end ? `${fmtTime(e.start)}–${fmtTime(e.end)}` : fmtTime(e.start);
function itemHtml(e, kid) {
  return `<button class="item" data-act="edit" data-id="${e.id}">${icon(e.type)}<div class="tx"><b>${TYPES[e.type].label}</b><span>${esc(describe(e, kid))}${e.note ? ' · ' + esc(e.note) : ''}</span></div><div class="tm">${evTime(e)}${e.by ? `<span class="by" title="${esc(e.by)}">${esc(e.by.trim()[0] || '').toUpperCase()}</span>` : ''}</div></button>`;
}

/* ---------------- views ---------------- */
function render() {
  applyTheme();
  const kid = curKid();
  $('#tabs').style.display = kid ? '' : 'none';
  $('#top').style.visibility = kid ? '' : 'hidden';
  if (!kid) { $('#view').innerHTML = welcomeView(); renderSyncDot(); return; }
  $('#kidChip').innerHTML = `<span class="av">${esc(kid.emoji || '👶')}</span><span>${esc(kid.name)}<small>${ageText(kid)}${kids().length > 1 ? ' · switch ▾' : ''}</small></span>`;
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  const v = { today: todayView, history: historyView, insights: insightsView, settings: settingsView }[S.tab] || todayView;
  $('#view').innerHTML = v(kid);
  renderSyncDot(); tick();
}

function welcomeView() {
  return `<div class="welcome"><div class="hero"><img src="icon-192.png" alt=""></div><h1>Sprout</h1><p class="muted">Feeds, diapers, sleep and more — shared between both your phones.</p></div>
  <div class="card"><h3>Add your baby</h3>
    <div class="field"><label>Name</label><input id="wName" value="Caleb" autocomplete="off"></div>
    <div class="field"><label>Birthday</label><input id="wBirth" type="date" value="2026-03-28"></div>
    <button class="btn block" data-act="welcome-add">Start tracking</button></div>
  <div class="card"><h3>Already set up on the other phone?</h3><p class="small muted">Sign in to sync and everything comes over.</p><button class="btn ghost block" data-act="sync-sheet">Set up sync</button></div>`;
}

// Top-left widget: awake timer + next nap while up; turns into a sleep counter while he's asleep.
function sleepWidget(kid, p) {
  const sl = sleepsOf(kid), running = sl.find(e => !e.end), list = evs(kid.id);
  if (running) {
    return `<div class="w w-sleep asleep" data-act="add" data-type="sleep"><div class="k">${isNight(running) ? 'Asleep' : 'Napping'}</div>
      <div class="v"><span data-since="${running.start}"></span></div><div class="s">since ${fmtTime(running.start)}</div>
      <button class="wbtn" data-act="end-sleep" data-id="${running.id}" style="--tc:var(--c-wake)"><span class="sun">${svgI('wake')}</span> Wake up</button></div>`;
  }
  const done = sl.filter(e => e.end).sort((a, b) => a.end - b.end), lastSleep = done[done.length - 1];
  const lastWake = [...list].reverse().find(e => e.type === 'wake');
  let awake = lastSleep ? lastSleep.end : null; if (lastWake && (!awake || lastWake.start > awake)) awake = lastWake.start;
  let sub = '';
  if (p.state === 'nowake') sub = `<span class="lnk" data-act="add" data-type="wake">Log wake-up ›</span>`;
  else if (p.state === 'done') sub = `bedtime was ${fmtTime(p.bed.start)}`;
  else if (lastSleep && awake === lastSleep.end) sub = `woke ${fmtTime(awake)} · ${isNight(lastSleep) ? 'night' : 'nap'} was ${fmtDur(lastSleep.end - lastSleep.start)}`;
  return `<div class="w w-sleep" data-act="add" data-type="sleep"><span class="deco">${svgI('wake')}</span><div class="k">Awake for</div>
    <div class="v">${awake ? `<span data-since="${awake}"></span>` : '—'}</div><div class="s">${sub || (awake ? 'since ' + fmtTime(awake) : 'log a sleep to start')}</div>
    <span class="wbtn solid" style="--tc:var(--c-sleep)">${svgI('sleep')} Start sleep</span></div>`;
}

function fedWidget(kid) {
  const lf = [...evs(kid.id)].reverse().find(e => ['nurse', 'bottle', 'food'].includes(e.type));
  if (!lf) return `<div class="w w-fed" data-act="dock" data-k="feed"><div class="k">Last fed</div><div class="v">—</div><div class="s">nothing yet</div><span class="wbtn solid" style="--tc:var(--c-bottle)">${svgI('bottle')} Log feed</span></div>`;
  const at = lf.type === 'nurse' && lf.end ? lf.end : lf.start, cal = calOf(lf, kid);
  const what = lf.type === 'bottle' ? `${vol(+lf.oz || 0, kid)} ${lf.milk === 'breast' ? 'breast milk' : lf.milk === 'mixed' ? 'mixed' : 'formula'}`
    : lf.type === 'food' ? `${esc((lf.items || []).map(i => i.name).join(', '))} · ${Math.round(cal)} cal`
      : lf.end ? `nursed ${fmtDur(nurseMs(lf))}` : 'nursing now';
  return `<div class="w w-fed" data-act="dock" data-k="feed"><div class="k">Last fed</div>
    <div class="v">${lf.type === 'nurse' && !lf.end ? 'Now' : `<span data-since="${at}"></span>`}</div><div class="s">${lf.type === 'nurse' && !lf.end ? what : `${fmtTime(at)} · ${what}`}</div>
    <span class="wbtn solid" style="--tc:var(--c-bottle)">${svgI('bottle')} Log feed</span></div>`;
}

// Compact "today" strip: food and naps only.
// Intake (oz-equivalent) and nap time from midnight up to the same clock time, for "vs usual".
function soFar(kid, d0, upto) {
  const end = d0 + upto, now = Date.now(); let oz = 0, nap = 0;
  for (const e of evs(kid.id)) {
    if (e.type === 'sleep' && !isNight(e)) { const a = Math.max(e.start, d0), b2 = Math.min(e.end || now, end); if (b2 > a) nap += b2 - a; continue; }
    if (e.start < d0 || e.start >= end) continue;
    if (e.type === 'bottle') oz += +e.oz || 0; else if (e.type === 'food') oz += ozEq(calOf(e, kid), kid);
  }
  return { oz, nap };
}
function vsUsual(kid) {
  const now = Date.now(), d0 = sod(now), upto = now - d0, past = [];
  for (let i = 1; i <= 7; i++) { const d = addDays(d0, -i); if (evs(kid.id).some(e => e.start >= d && e.start < addDays(d, 1) && (e.type === 'bottle' || e.type === 'food'))) past.push(soFar(kid, d, upto)); }
  if (past.length < 3) return null;
  const cur = soFar(kid, d0, upto), avg = k => past.reduce((x, p) => x + p[k], 0) / past.length;
  return { oz: cur.oz - avg('oz'), nap: cur.nap - avg('nap') };
}
const delta = (v, txt, small) => Math.abs(v) < small ? `<span class="dl eq">≈ usual</span>` : `<span class="dl ${v > 0 ? 'up' : 'down'}">${v > 0 ? '↑' : '↓'} ${txt} vs usual</span>`;
function todayStrip(kid, t) {
  const nurse = t.nurseN ? ` · ${t.nurseN} nurse` : '', vu = vsUsual(kid);
  const dOz = vu ? delta(vu.oz, vol(Math.abs(vu.oz), kid), 0.5) : '', dNap = vu ? delta(vu.nap, fmtDur(Math.abs(vu.nap)), 10 * M) : '';
  return `<div class="w w-today" data-act="tab" data-tab="insights" data-ins="trends"><div class="k">Today's summary</div><div class="tg">
    <div class="tc">${tileI('bottle', 'pop')}<div><b>${vol(t.eqOz, kid)}</b><small>${Math.round(t.totalCal)} cal${nurse}</small>${dOz}</div></div>
    <div class="tc">${tileI('sleep', 'pop')}<div><b>${t.naps} nap${t.naps === 1 ? '' : 's'}</b><small>${t.napMs ? fmtDur(t.napMs) + ' total' : 'none yet'}</small>${dNap}</div></div>
  </div></div>`;
}

// "Lauren logged a diaper 5m ago" — the latest thing the other parent logged in the last hour.
function otherNote(kid) {
  const me = (Sync.cfg.by || '').trim().toLowerCase(), now = Date.now();
  if (!me) return '';
  const e = [...evs(kid.id)].reverse().find(x => x.by && x.by.trim().toLowerCase() !== me && (x.updated || x.start) > now - H);
  if (!e) return '';
  const what = { bottle: 'a bottle', nurse: 'a nursing feed', food: 'food', diaper: 'a diaper', sleep: e.end ? 'a sleep' : 'a sleep start', pump: 'a pump', bath: 'a bath', wake: 'the wake-up' }[e.type] || 'something';
  return `<button class="other" data-act="edit" data-id="${e.id}"><span class="by">${esc(e.by.trim()[0].toUpperCase())}</span><span><b>${esc(e.by.trim())}</b> logged ${what} · ${ago(e.updated || e.start)}</span></button>`;
}

// "Next up" widget: when the next nap / wake / feed is likely, in plain words.
function feedGuess(kid) {
  const now = Date.now(), feeds = evs(kid.id).filter(e => e.type === 'bottle' || e.type === 'nurse');
  const times = []; for (const e of feeds) { const t = e.start; if (!times.length || t - times[times.length - 1] > 45 * M) times.push(t); else times[times.length - 1] = t; }
  const nights = sleepsOf(kid).filter(isNight);
  const gaps = [];
  for (let i = 1; i < times.length; i++) {
    const a = times[i - 1], b = times[i]; if (b < now - 4 * D) continue;
    if (b - a < 45 * M || b - a > 6 * H || nights.some(n => n.start < b && (n.end || now) > a)) continue;
    gaps.push(b - a);
  }
  const m = ageMonths(kid), def = (m < 1 ? 2.5 : m < 3 ? 3 : m < 6 ? 3.5 : 4) * H;
  const med = median(gaps), w = gaps.length / (gaps.length + 3), gap = med == null ? def : def * (1 - w) + med * w;
  const lf = [...evs(kid.id)].reverse().find(e => ['nurse', 'bottle', 'food'].includes(e.type));
  if (!lf) return null;
  const at = lf.type === 'nurse' && lf.end ? lf.end : lf.start;
  return { at: at + gap, gap };
}
// icon with a ring that fills as the moment gets closer
function ring(t, fr) {
  const C = 2 * Math.PI * 21, on = fr == null ? '' : `<circle cx="24" cy="24" r="21" fill="none" stroke="var(--tc)" stroke-width="3" stroke-linecap="round" stroke-dasharray="${(C * fr).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 24 24)"/>`;
  return `<span class="rg" style="--tc:${TYPES[t].color}"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="21" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="3"/>${on}</svg><span class="dot">${svgI(t)}</span></span>`;
}
// Next up: ONE line — whatever matters most right now.
function nextUpWidget(kid, p) {
  const now = Date.now(), name = esc(kid.name), d0 = sod(now);
  const hist = sleepHistory(kid, 7);
  const bedOff = median(hist.map(d => d.bed.start - sod(d.bed.start)).filter(x => x > 15 * H && x < 24 * H)) || 19.75 * H;
  const wakeOff = median(hist.map(d => d.w - sod(d.w)).filter(x => x > 4 * H && x < 11 * H)) || 7 * H;
  const morning = (now < d0 + wakeOff ? d0 : addDays(d0, 1)) + wakeOff;
  const nightNow = now >= d0 + bedOff + H || now < d0 + wakeOff - H;
  const inT = t => t - now < 2 * M ? 'now' : 'in ' + fmtDur(t - now);
  const g = goalOf(kid), gUp = d0 + g.up * M, hr = new Date(now).getHours();
  const lastNight = sleepsOf(kid).filter(e => e.end && isNight(e)).pop();
  let L = null; // [icon, ringFraction, headline, detail]
  if (g.on && p.state === 'night' && now >= gUp + GOAL_GRACE && hr < 12) L = ['wake', 1, `Time to get ${name} up`, `goal is ${fmtTime(gUp)}–${fmtTime(gUp + GOAL_GRACE)} · keeps the day on track`];
  else if (g.on && (p.state === 'awake' || p.state === 'nowake') && hr >= 3 && now < gUp && lastNight && now - lastNight.end < NIGHT_GAP) L = ['sleep', null, `Early wake: keep it dark till ${fmtTime(gUp)}`, 'give him a chance to go back down'.replace('him', name)];
  else if (p.state === 'night') { const st = p.running.start; L = ['wake', clamp((now - st) / Math.max(1, morning - st), 0, 1), `Likely sleeping till ~${fmtTime(morning)}`, `asleep ${fmtDur(now - st)} so far · first feed after he wakes`]; }
  else if (p.state === 'napping') { const it = (p.items || []).find(i => i.running); if (it && it.wakeBy) L = ['wake', clamp((now - it.start) / Math.max(1, it.wakeBy - it.start), 0, 1), now >= it.wakeBy ? `Time to wake ${name}` : `Wake ${name} by ${fmtTime(it.wakeBy)}`, `napping ${fmtDur(now - it.start)} · keeps bedtime near ${fmtTime(p.goal.bed)}`]; else if (it) L = ['wake', clamp((now - it.start) / Math.max(1, it.end - it.start), 0, 1), `Likely wakes up ${it.end - now < 2 * M ? 'any minute' : inT(it.end)}`, `around ${fmtTime(it.end)} · napping ${fmtDur(now - it.start)}`]; }
  else if (p.state === 'done') L = ['wake', null, `In bed · likely up around ${fmtTime(morning)}`, `bedtime was ${fmtTime(p.bed.start)}`];
  else if (p.state === 'nowake') L = nightNow ? ['wake', null, `Likely up around ${fmtTime(morning)}`, 'log night sleep to track it'] : ['wake', null, 'Log when he woke up', 'starts today\'s nap predictions'];
  else if (p.state === 'awake') {
    let nap = null, feed = null;
    if (p.next) {
      const from = (() => { const done = (p.items || []).filter(i => i.actual && i.end && i.end <= now); const l = done[done.length - 1]; return l ? l.end : p.wake; })();
      nap = { at: p.next.overdue ? now : p.next.start, fr: clamp((now - from) / Math.max(1, p.next.start - from), 0, 1), what: p.next.kind === 'bed' ? 'bedtime' : p.next.catnap ? 'a catnap' : 'a nap', opened: p.next.overdue ? p.next.start : null };
    }
    const f = feedGuess(kid);
    if (f && !(nightNow || (nap && nap.what === 'bedtime' && f.at > nap.at + 30 * M))) feed = { at: Math.max(now, f.at), fr: clamp(1 - (f.at - now) / f.gap, 0, 1), late: f.at < now };
    if (nap && feed && feed.at <= nap.at && nap.at - feed.at < 60 * M)
      L = ['bottle', feed.fr, `Feed, then ${nap.what === 'bedtime' ? 'bed' : 'nap'}`, `hungry ${feed.late ? 'now' : '~' + fmtTime(feed.at)} · ${nap.what} ~${fmtTime(nap.at)}`];
    else if (nap && (!feed || nap.at <= feed.at))
      L = ['sleep', nap.fr, nap.opened ? `${name} is ready for ${nap.what} now` : `${name} is due for ${nap.what} ${inT(nap.at)}`, nap.opened ? `window opened ${fmtTime(nap.opened)}` : `around ${fmtTime(nap.at)}${feed ? ' · feed after, ~' + fmtTime(feed.at) : ''}`];
    else if (feed)
      L = ['bottle', feed.fr, feed.late || feed.at - now <= 15 * M ? `${name} may be hungry ${feed.late ? 'now' : 'soon'}` : `${name} will likely eat ${inT(feed.at)}`, `around ${fmtTime(feed.at)}${nap ? ' · then ' + nap.what + ' ~' + fmtTime(nap.at) : ''}`];
  }
  if (!L) return '';
  const [ic, fr, a, b] = L;
  return `<div class="w w-next" data-act="tab" data-tab="insights" data-ins="sleep"><div class="k">Next up</div><div class="nx">${ring(ic, fr)}<div><b>${a}</b><small>${b}</small></div></div></div>`;
}

function todayView(kid) {
  const now = Date.now(), t = dayTotals(kid, sod(now)), p = predict(kid), list = evs(kid.id);
  const runNurse = list.find(e => e.type === 'nurse' && !e.end);
  let html = nextUpWidget(kid, p) + `<div class="wrow">${sleepWidget(kid, p)}${fedWidget(kid)}</div>`;
  html += todayStrip(kid, t);
  if (runNurse) {
    const side = (runNurse.segs.find(s => !s.end) || {}).side;
    html += `<div class="card active"><div class="row between"><div><h3 style="margin:0 0 4px">Nursing ${side ? '· ' + (side === 'L' ? 'Left' : 'Right') : '· paused'}</h3><div class="big timer" data-nurse="${runNurse.id}"></div></div><button class="btn" data-act="add" data-type="nurse">Open</button></div></div>`;
  }
  const todays = list.filter(e => e.start >= sod(now) || (e.type === 'sleep' && (!e.end || e.end >= sod(now)))).slice(-8).reverse();
  const topId = todays[0] && todays[0].id, fresh = S.lastTop && topId !== S.lastTop; S.lastTop = topId;
  html += `<section class="recent w-recent"><div class="sec-h"><h3>Recent</h3><button class="lnkbtn" data-act="tab" data-tab="history">See all ›</button></div>${otherNote(kid)}<div class="tl ${fresh ? 'fresh' : ''}" data-swipe="1">${todays.length ? todays.map(e => itemHtml(e, kid)).join('') : '<p class="muted small">Nothing logged yet today. Tap the <b>+ Add</b> button below to add something.</p>'}</div>${todays.length ? '<p class="swipehint">Swipe right to log again · left to delete</p>' : ''}</section>`;
  html += `<div class="playrow"><button class="playsq" data-act="play"><span class="pq-dots"><i></i><i></i><i></i><i></i></span><span class="pq-t"><b>Play mode</b><small>Colors for ${esc(kid.name)} to touch</small></span></button></div>`;
  return html;
}

function calendarCard(kid) {
  const today = sod(Date.now());
  const m0 = new Date(S.calMonth || S.histDay); m0.setDate(1); m0.setHours(0, 0, 0, 0);
  const first = m0.getTime(), next = new Date(m0); next.setMonth(m0.getMonth() + 1);
  const marks = new Map();
  for (const e of evs(kid.id)) {
    if (e.start < first || e.start >= next.getTime()) continue;
    const k = sod(e.start), v = marks.get(k) || {};
    if (['bottle', 'nurse', 'food'].includes(e.type)) v.f = 1; else if (e.type === 'sleep' || e.type === 'wake') v.s = 1; else if (e.type === 'diaper') v.d = 1; else if (e.type === 'bath') v.b = 1;
    marks.set(k, v);
  }
  let cells = '';
  for (let i = 0; i < m0.getDay(); i++) cells += '<span></span>';
  for (let d = new Date(m0); d < next; d.setDate(d.getDate() + 1)) {
    const k = d.getTime(), v = marks.get(k) || {}, fut = k > today;
    const dots = [v.f && 'var(--c-bottle)', v.s && 'var(--c-sleep)', v.d && 'var(--c-diaper)', v.b && 'var(--c-bath)'].filter(Boolean).map(c => `<i style="--tc:${c}"></i>`).join('');
    cells += `<button class="d ${k === S.histDay ? 'sel' : ''} ${k === today ? 'today' : ''} ${fut ? 'out' : ''}" data-act="cal-day" data-d="${k}">${d.getDate()}<span class="dots">${dots}</span></button>`;
  }
  const canNext = next.getTime() <= today;
  return `<div class="card"><div class="cal-head"><button data-act="cal" data-d="-1">‹</button><b>${m0.toLocaleDateString([], { month: 'long', year: 'numeric' })}</b><button data-act="cal" data-d="1" ${canNext ? '' : 'disabled style="opacity:.25"'}>›</button></div>
    <div class="cal">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => `<span class="dow">${x}</span>`).join('')}${cells}</div>
    <div class="legend" style="justify-content:center;margin-top:10px"><span><i style="background:var(--c-bottle)"></i>Feeding</span><span><i style="background:var(--c-sleep)"></i>Sleep</span><span><i style="background:var(--c-diaper)"></i>Diaper</span><span><i style="background:var(--c-bath)"></i>Bath</span></div></div>`;
}
// Log tab: a compact day switcher on top, the day's entries front and center.
function historyView(kid) {
  const d0 = S.histDay, d1 = addDays(d0, 1), t = dayTotals(kid, d0), today = sod(Date.now());
  const list = evs(kid.id).filter(e => (e.start >= d0 && e.start < d1) || (e.type === 'sleep' && e.start < d0 && (e.end || Date.now()) > d0)).reverse();
  const long = new Date(d0).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `<div class="dpick"><button class="dp-ar" data-act="day" data-d="-1" aria-label="Previous day">‹</button>
    <button class="dp-mid" data-act="open-cal"><b>${d0 === today ? 'Today' : d0 === addDays(today, -1) ? 'Yesterday' : long}</b><span>${d0 >= addDays(today, -1) ? long : 'tap for calendar'}</span></button>
    <button class="dp-ar" data-act="day" data-d="1" ${d0 >= today ? 'disabled' : ''} aria-label="Next day">›</button>
    <button class="dp-cal" data-act="open-cal" aria-label="Calendar">${svgI('history', true)}</button></div>
  <div class="dstats">
    <div><b>≈ ${vol(t.eqOz, kid)}</b><span>${Math.round(t.totalCal)} cal</span></div>
    <div><b>${t.diapers}</b><span>${t.wet}W · ${t.dirty}D</span></div>
    <div><b>${t.naps}</b><span>naps · ${fmtDur(t.napMs)}</span></div>
    <div><b>${fmtDur(t.nightMs)}</b><span>night</span></div>
  </div>
  <section class="recent w-recent daylog"><div class="sec-h"><h3>${list.length} ${list.length === 1 ? 'entry' : 'entries'}</h3><button class="addday" data-act="add-past">+ Add</button></div>
    <div class="tl" data-swipe="1">${list.length ? list.map(e => itemHtml(e, kid)).join('') : '<p class="muted small">Nothing logged this day. Tap + Add.</p>'}</div>
    ${list.length ? '<p class="swipehint">Tap to edit · swipe right to log again · left to delete</p>' : ''}</section>
  ${d0 !== today ? '<button class="btn ghost block sm" data-act="day-today" style="margin-top:4px">Jump to today</button>' : ''}`;
}

function goalCard(kid, p) {
  const g = goalOf(kid), nm = esc(kid.name), T = clockFromMins;
  const seg = `<div class="seg">${[[0, 'Off'], [1, 'On']].map(([v, l]) => `<button class="${!!v === !!g.on ? 'on' : ''}" data-act="goal-on" data-v="${v}">${l}</button>`).join('')}</div>`;
  if (!g.on) return `<div class="card">${hd('wake', '#7c5cf0', 'Sleep goal')}${seg}<p class="small muted" style="margin:8px 0 0">Steers suggestions toward a steady day: up around ${T(g.up)}, last nap done by ${T(g.nap)}, bed around ${T(g.bed)}.</p></div>`;
  const row = (k, ic, l, sub) => `<div class="goalr"><span class="sic ${ic}">${svgI(ic)}</span><div class="gl"><b>${l}</b><small>${sub}</small></div><button data-act="goal-step" data-k="${k}" data-d="-15" aria-label="${l} 15 minutes earlier">−</button><span class="gt">${T(g[k])}</span><button data-act="goal-step" data-k="${k}" data-d="15" aria-label="${l} 15 minutes later">+</button></div>`;
  const days = g.since ? sleepHistory(kid, 7).filter(d => d.d0 >= g.since) : [];
  const hit = f => days.filter(f).length, n = days.length;
  const score = n ? `<div class="stats" style="margin-top:12px">${[
    ['Up on time', hit(d => Math.abs(d.w - d.d0 - (g.up * M + GOAL_GRACE / 2)) <= 45 * M)],
    ['Nap done on time', hit(d => !d.naps.length || d.naps[d.naps.length - 1].end - d.d0 <= g.nap * M + 15 * M)],
    ['Bed on time', hit(d => Math.abs(d.bed.start - d.d0 - g.bed * M) <= GOAL_GRACE)],
  ].map(([l, x]) => `<div class="stat"><b>${x}/${n}</b><span>${l}</span></div>`).join('')}</div>` : '<p class="small muted" style="margin:10px 0 0">Your score shows up here after the first full day.</p>';
  return `<div class="card">${hd('wake', '#7c5cf0', 'Sleep goal')}${seg}<div class="goals">${row('up', 'wake', 'Up for the day', 'up to 30 min later is fine')}${row('nap', 'sleep', 'Last nap done by', `wake ${nm} if needed`)}${row('bed', 'sleep', 'Bedtime', 'within 30 min is fine')}</div>${score}
    <p class="note" style="margin:10px 0 0">If ${nm} is melting down early, go to bed early or do a 15-minute catnap. Up before 6 several days in a row? Move bedtime 30 minutes later.</p></div>`;
}

function sleepView(kid) {
  const p = predict(kid), plan = p.plan, W = p.W, m = ageMonths(kid);
  const autoN = resolvePlan({ ...kid, napPlan: 'auto' }).n;
  const opts = ['auto', 4, 3, 2, 1].map(o => `<button class="${String(kid.napPlan || 'auto') === String(o) ? 'on' : ''}" data-act="plan" data-plan="${o}">${o === 'auto' ? 'Auto (' + autoN + ')' : o}</button>`).join('');
  let sched = '';
  if (p.items) {
    sched = `<ul class="sched">${p.items.map(it => {
      const cls = it.actual && !it.running ? 'done' : (it === p.next || it.running) ? 'now' : '';
      const lbl = it.kind === 'wake' ? 'Woke up' : it.kind === 'bed' ? 'Bedtime' : it.catnap ? 'Catnap' : `Nap ${it.i + 1}`;
      const tm = it.kind === 'wake' ? fmtTime(it.start) : it.kind === 'bed' ? (it.actual ? '' : '~') + fmtTime(it.start) : it.actual ? `${fmtTime(it.start)}–${it.running ? 'now' : fmtTime(it.end)}` : `~${fmtTime(it.start)}–${fmtTime(it.end)}`;
      return `<li class="${cls}"><span class="sic ${it.kind}">${svgI(it.kind === 'wake' ? 'wake' : 'sleep')}</span><span class="lbl">${lbl}${it.overdue ? ' <span class="pill warn">ready now</span>' : it.wakeBy ? ` <span class="pill warn">wake by ${fmtTime(it.wakeBy)}</span>` : ''}</span><span class="t">${tm}</span></li>`;
    }).join('')}</ul>`;
  } else if (p.state === 'nowake') sched = `<p class="muted small">Log this morning's wake-up to see today's schedule.</p><button class="btn block" data-act="add" data-type="wake">Log wake-up time</button>`;
  else if (p.state === 'night') sched = `<p class="mid">Asleep for the night 🌙</p>`;
  else if (p.state === 'done') sched = `<p class="mid">Bedtime was ${fmtTime(p.bed.start)} 🌙</p>`;
  const how = { manual: 'You picked this plan.', learned: `Matches what ${esc(kid.name)} has actually done over the last week.`, age: 'Based on age until there are a few days logged.' }[plan.how];
  const wwTxt = W.ww.map(fmtDur).join(' → ');
  const tr = transition(kid, plan.n);
  let trHtml = '';
  if (tr) {
    const pill = { ready: '<span class="pill warn">Likely ready</span>', close: '<span class="pill info">Getting close</span>', notyet: '<span class="pill good">Not yet</span>', early: '<span class="pill">Too early</span>', needdata: '<span class="pill">Need more days</span>' }[tr.status];
    const msg = {
      ready: `Signs point to ${tr.to} naps. Try ${tr.to}-nap days for 3–5 days before you decide, since it takes a few days to settle.`,
      close: `A couple of signs are showing. Keep logging. This usually shows up for a week or two before the switch.`,
      notyet: `${tr.from} naps still looks right for now.`,
      early: `Most babies make this switch between ${tr.range[0]}–${tr.range[1]} months.`,
      needdata: `Log wake-ups, naps and bedtimes for at least 3 full days to see readiness.`
    }[tr.status];
    trHtml = `<div class="card"><div class="row between"><h3 style="margin:0">${tr.from} → ${tr.to} naps</h3>${pill}</div>
      <div class="meter">${tr.sig.map((s, i) => `<i class="${i < tr.score ? 'on' : ''}"></i>`).join('')}</div>
      <p class="small" style="margin:8px 0">${msg}</p>
      <p class="small muted" style="margin:0 0 6px">Usual age: ${tr.range[0]}–${tr.range[1]} months · ${esc(kid.name)} is ${ageText(kid)}</p>
      ${tr.sig.map(s => `<div class="sig ${s.met ? 'met' : ''}"><span class="m">${s.met ? '!' : '·'}</span><div><div class="small" style="font-weight:600">${s.label}</div>${s.detail ? `<div class="tiny muted">${s.detail}</div>` : ''}</div></div>`).join('')}
      ${tr.status === 'ready' ? `<button class="btn block" style="margin-top:10px" data-act="plan" data-plan="${tr.to}">Switch to ${tr.to} naps</button>` : ''}
    </div>`;
  }
  const h7 = sleepHistory(kid, 7);
  const avg = f => { const a = h7.map(f).filter(x => x != null); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; };
  const napT = avg(d => d.naps.reduce((s, n) => s + n.end - n.start, 0)), napsN = avg(d => d.n);
  const nightT = avg(d => d.bed.end ? d.bed.end - d.bed.start : null);
  const bedM = median(h7.map(d => { let x = minsOfDay(d.bed.start); return x < 720 ? x + 1440 : x; }));
  const wakeM = median(h7.map(d => minsOfDay(d.w)));
  return `<div class="card">${hd('sleep', 'var(--c-sleep)', 'Nap plan')}<div class="seg">${opts}</div><p class="small muted" style="margin:8px 0 0">${plan.n} naps · ${how}</p></div>
  ${goalCard(kid, p)}
  <div class="card navyc">${hd('wake', '#f3b815', "Today's schedule")}${sched}
    <p class="note" style="margin-top:10px">Wake windows: ${wwTxt}${W.samples ? ` · tuned from ${W.samples} day${W.samples > 1 ? 's' : ''} of ${esc(kid.name)}'s sleep` : ' · typical for age (gets smarter as you log)'}</p></div>
  <div class="card">${hd('insights', 'var(--c-bottle)', 'Last 7 days')}${h7.length ? `<div class="stats">
    <div class="stat"><b>${napsN != null ? round1(napsN) : '—'}</b><span>naps / day</span></div>
    <div class="stat"><b>${napT != null ? fmtDur(napT) : '—'}</b><span>daytime sleep</span></div>
    <div class="stat"><b>${wakeM != null ? clockFromMins(wakeM) : '—'}</b><span>typical wake-up</span></div>
    <div class="stat"><b>${bedM != null ? clockFromMins(bedM % 1440) : '—'}</b><span>typical bedtime</span></div>
    <div class="stat"><b>${nightT != null ? fmtDur(nightT) : '—'}</b><span>night stretch</span></div>
    <div class="stat"><b>${h7.length}</b><span>full days logged</span></div></div>` : '<p class="small muted">Full days show up here once wake-up, naps and bedtime are logged.</p>'}</div>
  ${trHtml}
  <p class="note">Predictions are a guide based on typical ranges and your own logs, not medical advice. Ask your pediatrician about sleep concerns.</p>`;
}

const fmtShort = ms => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
function rangeCal() {
  const today = sod(Date.now()), R = SH || {};
  const m0 = new Date(R.m || today); m0.setDate(1); m0.setHours(0, 0, 0, 0);
  const next = new Date(m0); next.setMonth(m0.getMonth() + 1);
  const a = R.a, b = R.b || R.a;
  let cells = '';
  for (let i = 0; i < m0.getDay(); i++) cells += '<span></span>';
  for (let d = new Date(m0); d < next; d.setDate(d.getDate() + 1)) {
    const k = d.getTime(), end = k === a || k === b, inr = a && k > a && k < b;
    cells += `<button class="d ${end ? 'sel' : ''} ${inr ? 'inr' : ''} ${k === today ? 'today' : ''} ${k > today ? 'out' : ''}" data-act="rcal-day" data-d="${k}">${d.getDate()}</button>`;
  }
  const canNext = next.getTime() <= today;
  const hint = !a ? 'Tap the first day' : !R.b ? `${fmtShort(a)} → tap the last day` : `${fmtShort(a)} – ${fmtShort(b)} · ${Math.round((b - a) / 864e5) + 1} days`;
  return `<h2>Custom range</h2><p class="small muted" style="margin:-6px 0 10px">${hint}</p>
  <div class="card"><div class="cal-head"><button data-act="rcal" data-d="-1">‹</button><b>${m0.toLocaleDateString([], { month: 'long', year: 'numeric' })}</b><button data-act="rcal" data-d="1" ${canNext ? '' : 'disabled style="opacity:.25"'}>›</button></div>
  <div class="cal">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => `<span class="dow">${x}</span>`).join('')}${cells}</div></div>
  <button class="btn block" data-act="rcal-go" ${a ? '' : 'disabled style="opacity:.4"'}>Show ${a ? (R.b ? 'these days' : fmtShort(a)) : 'range'}</button>`;
}
function bars(days, series, unit, fmt = v => round1(v)) {
  const W = 340, Hh = 150, pad = 22, n = days.length, bw = (W - 10) / n;
  const step = n <= 7 ? 1 : Math.ceil(n / 7); // ~7 date labels max, counted back from the last day
  const max = Math.max(1, ...days.map(d => series.reduce((s, se) => s + (d[se.k] || 0), 0)));
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${Hh + pad}">`;
  days.forEach((d, i) => {
    let y = Hh; const x = 5 + i * bw + bw * 0.15, w = bw * 0.7;
    // stacked segments meet flush; only the top of the whole bar gets rounded corners
    const segs = series.map(se => ({ c: se.c, h: (d[se.k] || 0) / max * (Hh - 16) })).filter(g => g.h > 0);
    segs.forEach((g, j) => {
      y -= g.h;
      if (j < segs.length - 1) svg += `<rect x="${x}" y="${y}" width="${w}" height="${g.h + 0.5}" fill="${g.c}"/>`;
      else { const r = Math.min(3, g.h, w / 2); svg += `<path d="M${x} ${y + g.h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + g.h}Z" fill="${g.c}"/>`; }
    });
    const tot = series.reduce((s, se) => s + (d[se.k] || 0), 0);
    if (n <= 14 && tot) svg += `<text x="${x + w / 2}" y="${y - 3}" font-size="9" text-anchor="middle" fill="var(--sub)">${fmt(tot)}</text>`;
    if ((n - 1 - i) % step === 0) svg += `<text x="${x + w / 2}" y="${Hh + 14}" font-size="9" text-anchor="middle" fill="var(--sub)">${d.lbl}</text>`;
  });
  svg += '</svg>';
  return svg + `<div class="legend">${series.map(se => `<span><i style="background:${se.c}"></i>${se.n}</span>`).join('')}${unit ? `<span>${unit}</span>` : ''}</div>`;
}
/* ---------------- growth ---------------- */
const growthOf = kid => evs(kid.id).filter(e => e.type === 'growth');
function splitLb(lbs) { let lb = Math.floor(lbs), oz = round1((lbs - lb) * 16); if (oz >= 16) { lb++; oz = 0; } return { lb, oz }; }
const fmtLb = lbs => { const { lb, oz } = splitLb(lbs); return `${lb} lb ${oz} oz`; };
const fmtIn = v => `${round1(v)} in`;
function growthTxt(e) {
  return [e.lbs != null && fmtLb(e.lbs) + (e.wp != null ? ` (${e.wp}%)` : ''), e.inch != null && fmtIn(e.inch) + (e.lp != null ? ` (${e.lp}%)` : ''), e.head != null && 'head ' + fmtIn(e.head)].filter(Boolean).join(' · ');
}
// small line chart over real dates
function lineChart(pts, c, fmt) {
  const W = 320, Hh = 110, L = 8, R = 8, T = 18, B = 20;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, span = Math.max(t1 - t0, D);
  const vs = pts.map(p => p.v), lo = Math.min(...vs), hi = Math.max(...vs), pad = Math.max((hi - lo) * 0.25, hi * 0.03, 0.5);
  const x = t => L + (pts.length === 1 ? (W - L - R) / 2 : (t - t0) / span * (W - L - R)), y = v => T + (1 - (v - (lo - pad)) / ((hi + pad) - (lo - pad))) * (Hh - T - B);
  let svg = `<svg class="gchart" viewBox="0 0 ${W} ${Hh}" style="width:100%;height:auto;display:block">`;
  if (pts.length > 1) svg += `<polyline points="${pts.map(p => x(p.t) + ',' + y(p.v)).join(' ')}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
  const show = new Set(pts.length <= 5 ? pts.map((_, i) => i) : [0, pts.length - 1]);
  pts.forEach((p, i) => {
    svg += `<circle cx="${x(p.t)}" cy="${y(p.v)}" r="4" fill="${c}"/>`;
    if (show.has(i)) { const a = i === 0 && pts.length > 1 ? 'start' : i === pts.length - 1 && pts.length > 1 ? 'end' : 'middle';
      svg += `<text x="${x(p.t)}" y="${y(p.v) - 8}" font-size="10" font-weight="800" text-anchor="${a}" fill="var(--txt, currentColor)">${fmt(p.v)}</text><text x="${x(p.t)}" y="${Hh - 5}" font-size="9" text-anchor="${a}" fill="var(--sub)">${fmtShort(p.t)}</text>`; }
  });
  return svg + '</svg>';
}
function growthCard(kid) {
  const g = growthOf(kid), add = `<button class="btn ghost block sm" data-act="add" data-type="growth" style="margin-top:10px">+ Log weight & length</button>`;
  const head = hd('growth', 'var(--c-growth)', 'Growth');
  if (!g.length) return `<div class="card">${head}<p class="small muted" style="margin:0">Log his weight and length after checkups (or a home weigh-in) to see his growth curve here.</p>${add}</div>`;
  const W = g.filter(e => e.lbs != null).map(e => ({ t: e.start, v: e.lbs, p: e.wp })), Ln = g.filter(e => e.inch != null).map(e => ({ t: e.start, v: e.inch, p: e.lp }));
  const change = (a, f, unit, per = 'week') => { if (a.length < 2) return ''; const p = a[a.length - 2], q = a[a.length - 1], d = q.v - p.v, wk = (q.t - p.t) / (7 * D);
    return `<p class="small muted" style="margin:4px 0 0">${d >= 0 ? '+' : '−'}${f(Math.abs(d))} since ${fmtShort(p.t)}${wk >= 1 ? ` · ${unit(d / wk)} / ${per}` : ''}</p>`; };
  const latest = g[g.length - 1];
  return `<div class="card">${head}<p class="small" style="margin:0 0 6px"><b>Latest (${fmtShort(latest.start)}):</b> ${esc(growthTxt(latest))}</p>
    ${W.length ? `<div class="gsec"><div class="gk">Weight</div>${lineChart(W, 'var(--c-growth)', fmtLb)}${change(W, d => d < 1 ? round1(d * 16) + ' oz' : fmtLb(d), v => round1(v * 16) + ' oz')}</div>` : ''}
    ${Ln.length ? `<div class="gsec"><div class="gk">Length</div>${lineChart(Ln, 'var(--c-bottle)', v => round1(v) + '″')}${change(Ln, d => round1(d) + ' in', v => (Math.round(v * 4.345 * 10) / 10) + ' in', 'month')}</div>` : ''}
    ${add}</div>`;
}
function trendsView(kid) {
  const today = sod(Date.now()), custom = S.trend === 'custom' && S.tFrom && S.tTo;
  const from = custom ? S.tFrom : addDays(today, -(S.trend - 1)), to = custom ? Math.min(S.tTo, today) : today;
  const n = Math.round((to - from) / 864e5) + 1, days = [];
  for (let i = 0; i < n; i++) {
    const d0 = addDays(from, i), t = dayTotals(kid, d0), dt = new Date(d0);
    days.push({ d0, lbl: n <= 7 ? dt.toLocaleDateString([], { weekday: 'narrow' }) : (dt.getMonth() + 1) + '/' + dt.getDate(), milk: toUnit(t.milkOz, kid), food: toUnit(ozEq(t.foodCal, kid), kid), cal: t.totalCal, nap: t.napMs / H, night: t.nightMs / H, wet: t.wet, dirty: t.dirty, nurse: t.nurseN, baths: t.baths });
  }
  // average only finished days since logging began (skip today and empty days before the first entry)
  const firstE = evs(kid.id)[0], firstDay = firstE ? sod(firstE.start) : today;
  const past = days.filter(d => d.d0 < today && d.d0 >= firstDay); const av = k => past.length ? past.reduce((s, d) => s + d[k], 0) / past.length : 0;
  const rangeTxt = `${fmtShort(from)} – ${fmtShort(to)}`;
  const lb = [...evs(kid.id)].reverse().find(e => e.type === 'bath');
  return `<div class="seg" style="margin-bottom:${custom ? 8 : 12}px">${[7, 14, 30].map(x => `<button class="${!custom && x === S.trend ? 'on' : ''}" data-act="trend" data-n="${x}">${x}d</button>`).join('')}<button class="${custom ? 'on' : ''}" data-act="trend-custom">${svgI('history')} Custom</button></div>
  ${custom ? `<button class="trange" data-act="trend-custom"><span>${rangeTxt} · ${n} day${n > 1 ? 's' : ''}</span><b>Change</b></button>` : ''}
  <div class="card">${hd('bottle', 'var(--c-bottle)', `Intake (${unitName(kid)})`)}${bars(days, [{ k: 'milk', c: 'var(--c-bottle)', n: 'Bottles' }, { k: 'food', c: 'var(--c-food)', n: 'Food (as milk)' }], '', v => useMl(kid) ? Math.round(v) : round1(v))}
    <p class="small muted" style="margin:8px 0 0">Average (full days): ≈ ${useMl(kid) ? Math.round(av('milk') + av('food')) : round1(av('milk') + av('food'))} ${unitName(kid)} · ${Math.round(av('cal'))} cal / day${av('nurse') ? ` · ${round1(av('nurse'))} nursing sessions` : ''}</p></div>
  <div class="card">${hd('sleep', 'var(--c-sleep)', 'Sleep (hours)')}${bars(days, [{ k: 'night', c: 'var(--c-sleep)', n: 'Night' }, { k: 'nap', c: 'color-mix(in srgb,var(--c-sleep) 45%,transparent)', n: 'Naps' }])}
    <p class="small muted" style="margin:8px 0 0">Average: ${round1(av('night') + av('nap'))} h / day (${round1(av('nap'))} h naps)</p></div>
  <div class="card">${hd('diaper', 'var(--c-diaper)', 'Diapers')}${bars(days, [{ k: 'wet', c: 'var(--c-bottle)', n: 'Wet' }, { k: 'dirty', c: 'var(--c-diaper)', n: 'Dirty' }], '', v => Math.round(v))}
    <p class="small muted" style="margin:8px 0 0">Average: ${round1(av('wet'))} wet · ${round1(av('dirty'))} dirty / day</p></div>
  <div class="card">${hd('bath', 'var(--c-bath)', 'Baths')}<p class="small" style="margin:0">${lb ? `Last bath ${fmtDay(sod(lb.start))} at ${fmtTime(lb.start)}` : 'No baths logged yet'} · ${days.reduce((s, d) => s + d.baths, 0)} ${custom ? `from ${rangeTxt}` : `in the last ${n} days`}</p></div>
  ${growthCard(kid)}`;
}

// Sleep plan + trends share one tab.
function insightsView(kid) {
  const seg = `<div class="seg" style="margin-bottom:12px">${[['trends', svgI('insights', true) + ' Trends'], ['sleep', svgI('sleep') + ' Sleep plan']].map(([k, l]) => `<button class="${S.ins === k ? 'on' : ''}" data-act="ins" data-v="${k}">${l}</button>`).join('')}</div>`;
  return seg + (S.ins === 'trends' ? trendsView(kid) : sleepView(kid));
}

function settingsView(kid) {
  const c = Sync.cfg, ks = kids(), fs = foods();
  const status = `<p class="small muted" style="margin:0 0 10px">${Sync.err ? `<span style="color:var(--bad)">${esc(Sync.err)}</span>` : c.lastSync ? 'Last synced ' + ago(c.lastSync) : 'Not synced yet'}${Sync.queue.size ? ` · ${Sync.queue.size} waiting to upload` : ''}</p>`;
  const syncBody = Sync.ready
    ? `<p class="small" style="margin:0 0 4px">${`Saving to GitHub repo <b>${esc(c.ghRepo)}</b> · family <b>${esc(famCode(c.ghFamily))}</b>`}</p>${status}
       <div class="row"><button class="btn sm" data-act="sync-now">Sync now</button><button class="btn ghost sm" data-act="sync-sheet">Edit</button><button class="btn ghost sm" data-act="sign-out">Disconnect</button></div>`
    : `<p class="small muted">Not set up. Your data is only on this phone right now.</p><button class="btn block" data-act="sync-sheet">Set up sync</button>`;
  return `<div class="card">${hd('kids', '#f3b815', 'Kids')}<div class="list">${ks.map(k => `<button class="item" data-act="kid-edit" data-id="${k.id}"><span class="ic" style="background:var(--soft)">${esc(k.emoji || '👶')}</span><div class="tx"><b>${esc(k.name)}</b><span>${ageText(k)} · born ${new Date(k.birth + 'T00:00').toLocaleDateString()}</span></div><div class="tm">Edit ›</div></button>`).join('')}</div>
    <button class="btn block" style="margin-top:8px" data-act="kid-edit">+ Add a child</button></div>
  <div class="card">${hd('sync', 'var(--c-bottle)', 'Sync between phones')}${syncBody}</div>
  <div class="card">${hd('phone', '#5f7394', 'This phone')}
    <div class="field"><label>Your name (shows who logged what)</label><input id="setBy" value="${esc(c.by || '')}" placeholder="Tyler or Lauren" data-change="set-by"></div>
    <div class="field"><label>Look <span class="lh">Auto = 3am mode from 11 PM to 5 AM</span></label><div class="seg">${[['auto', '🌗 Auto'], ['day', '☀️ Day'], ['night', '🌙 3am']].map(([x, l]) => `<button class="${themePref() === x ? 'on' : ''}" data-act="theme" data-v="${x}">${l}</button>`).join('')}</div></div>
    <div class="field"><label>Talk back <span class="lh">when you dictate a chat command · softer in 3am mode</span></label><div class="seg">${[['off', 'Off'], ['answers', 'Answers'], ['all', 'Everything']].map(([x, l]) => `<button class="${vqTalk() === x ? 'on' : ''}" data-act="talk" data-v="${x}">${l}</button>`).join('')}</div></div></div>
  <div class="card">${hd('food', 'var(--c-food)', 'Foods', `<button class="hbtn" data-act="food-edit">+ Add food</button>`)}<p class="small muted" style="margin:-4px 0 10px">These show up when you log Food. Tap one to change it.</p>
    ${fs.length ? `<div class="flist">${fs.map(f => `<button class="frow" data-act="food-edit" data-id="${f.id}">${f.pouch ? `<span class="fic" style="color:${f.color}">${svgI('pouch')}</span>` : `<span class="fic food">${svgI('food')}</span>`}<span class="fn">${esc(f.name)}</span><span class="fc">${f.cal} cal</span><span class="chev">›</span></button>`).join('')}</div>` : '<p class="small muted">No foods yet.</p>'}</div>
  <div class="card">${hd('kids', '#d65bd1', 'Play mode')}<p class="small muted" style="margin:-4px 0 10px">A full-screen color toy for ${esc(kid.name)}: every touch, swipe and scrunch makes colors, bursts and shapes. Silent, so your music keeps playing. Hold the 🔒 in the corner for 3 seconds to leave. Want soft chimes? Hold 🔇 for a second. Hold the button at the bottom until its ring fills to pick a scene: Sparkles, Bouncy ball, Sunny, Bubbles or Jellyfish.</p>
    <button class="btn block" data-act="play">Open Play mode</button>
    <p class="note" style="margin:10px 2px 0"><b>Lock it in:</b> turn on Settings → Accessibility → Guided Access once. Then in Play mode, triple-click the side button and tap Start. He can't swipe out, pull down menus or press buttons until you triple-click again and use your passcode or Face ID.</p></div>
  <div class="card">${hd('cloud', 'var(--c-bath)', 'Backup')}<p class="small muted">Download everything as a file, or restore from one.</p>
    <div class="row"><button class="btn ghost sm" data-act="export">Export</button><label class="btn ghost sm">Import<input type="file" accept=".json,application/json" hidden data-change="import"></label></div></div>
  <div class="card">${hd('history', '#e43b2f', 'Start fresh')}<p class="small muted" style="margin:-4px 0 10px">Deletes every logged feed, diaper, sleep, pump and bath for all kids, on both phones once synced. Kids and foods stay.</p><button class="btn danger block" data-act="wipe-logs">Clear all logs</button></div>
  <div class="card">${hd('settings', '#2c4a9e', 'App version')}<div class="row between"><span class="small">Sprout <b>v${APP_VERSION}</b></span><button class="btn sm" data-act="check-update">Check for updates</button></div></div>`;
}

/* ---------------- sheets ---------------- */
let SH = null; // current sheet state
// state.menu = the picker sheet this one was opened from ('more' or 'pick'), so it gets a Back button.
function openSheet(html, state) {
  vqStopAll(); SH = state || {}; const sh = $('.sheet'); sh.scrollTop = 0; sh.style.transform = '';
  $('#sheetBody').innerHTML = html; $('#sheetBack').hidden = !SH.from; sh.classList.toggle('navy', !SH.light); $('#sheetWrap').hidden = false; document.body.style.overflow = 'hidden'; tick();
}
function closeSheet() { vqStopAll(); const a = document.activeElement; if (a && a.blur && a !== document.body) a.blur(); $('#sheetWrap').hidden = true; SH = null; S.addBase = null; document.body.style.overflow = ''; render(); }
let UNDO = null;
function toast(msg, undo) {
  const t = $('#toast'); UNDO = undo || null;
  t.innerHTML = esc(msg) + (undo ? ' <button class="undo" data-act="undo">Undo</button>' : ''); t.hidden = false;
  clearTimeout(t._t); t._t = setTimeout(() => { t.hidden = true; UNDO = null; }, undo ? 5000 : 2200);
}
// Time: a row of day chips (Today, Yesterday, …) + an iOS time wheel. The hidden input holds the value.
const hhmm = ms => toInput(ms).slice(11, 16);
function tpickInner(id, ms) {
  const d0 = sod(Date.now()), rd = sod(ms);
  const lbl = d => d === d0 ? 'Today' : d === addDays(d0, -1) ? 'Yesterday' : d > d0 ? 'Tomorrow' : new Date(d).toLocaleDateString([], { weekday: 'long' });
  const sub = new Date(rd).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `<div class="tnav"><button type="button" class="tn-ar" data-act="tstep" data-d="-1" aria-label="Earlier day">‹</button><button type="button" class="tday" data-act="tcal" data-d="${rd}"><b>${lbl(rd)}</b><span>${sub} ▾</span></button><button type="button" class="tn-ar" data-act="tstep" data-d="1" ${rd >= d0 ? 'disabled' : ''} aria-label="Later day">›</button></div><input type="time" class="ttime" data-change="ttime" value="${hhmm(ms)}" aria-label="Time">`;
}
const timeField = (id, ms, label = 'Time') => `<div class="field"><label>${label}</label><div class="tpick" data-for="${id}">${tpickInner(id, ms)}</div><div class="tcal" data-for="${id}" hidden></div><input type="hidden" id="${id}" value="${toInput(ms)}"></div>`;
// little month calendar that drops down under the time row
function miniCal(id, sel, month) {
  const today = sod(Date.now()), m0 = new Date(month); m0.setDate(1); m0.setHours(0, 0, 0, 0);
  const next = new Date(m0); next.setMonth(m0.getMonth() + 1);
  let cells = '';
  for (let i = 0; i < m0.getDay(); i++) cells += '<span></span>';
  for (let d = new Date(m0); d < next; d.setDate(d.getDate() + 1)) {
    const k = d.getTime(), fut = k > today;
    cells += `<button type="button" class="${k === sel ? 'sel' : ''} ${k === today ? 'today' : ''}" ${fut ? 'disabled' : `data-act="tcalpick" data-d="${k}"`}>${d.getDate()}</button>`;
  }
  return `<div class="tc-head"><button type="button" data-act="tcalm" data-d="-1">‹</button><b>${m0.toLocaleDateString([], { month: 'long', year: 'numeric' })}</b><button type="button" data-act="tcalm" data-d="1" ${next.getTime() > today ? 'disabled' : ''}>›</button></div>
    <div class="tc-grid">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => `<span class="dow">${x}</span>`).join('')}${cells}</div>`;
}
const nightHint = prev => `Woke ${fmtTime(prev.end)} and going back down within an hour, so this counts as more night sleep. Tap Nap if it's really a nap.`;
// New sleep sheet: re-pick Nap / Night sleep from the fall-asleep time, unless a parent already tapped one.
function sleepAutoNight() {
  if (!SH || SH.type !== 'sleep' || SH.mode === 'edit' || SH.running || SH.nightTouched || !$('#fNight')) return;
  const t = fromInput($('#fTime').value); if (isNaN(t)) return;
  const cont = nightContinues(curKid(), t), h = new Date(t).getHours(), night = !!cont || h >= 18 || h < 5;
  $$('#fNight button').forEach(b => b.classList.toggle('on', (b.dataset.v === 'night') === night));
  const hint = $('#fNightHint'); if (hint) { hint.hidden = !cont; hint.textContent = cont ? nightHint(cont) : ''; }
}
function tpickSync(box) {
  const day = +$('.tday', box).dataset.d, [h, m] = ($('.ttime', box).value || '00:00').split(':').map(Number);
  const d = new Date(day); d.setHours(h || 0, m || 0, 0, 0); $('#' + box.dataset.for).value = toInput(d.getTime());
  if (box.dataset.for === 'fTime') sleepAutoNight();
}
function setTime(id, ms) { const box = $(`.tpick[data-for="${id}"]`); $('#' + id).value = toInput(ms); if (box) box.innerHTML = tpickInner(id, ms); }
const noteField = v => `<button type="button" class="addnote" data-act="show-note" ${v ? 'hidden' : ''}>+ Add a note</button><div class="field" id="noteWrap" ${v ? '' : 'hidden'}><label>Note</label><textarea id="fNote" placeholder="Optional">${esc(v || '')}</textarea></div>`;
const actions = (rec, saveLabel = 'Save') => `<div class="actions">${rec && rec.updated ? `<button class="btn danger" data-act="del-rec">Delete</button>` : `<button class="btn ghost" data-act="close-sheet">Cancel</button>`}<button class="btn" data-act="save-sheet">${saveLabel}</button></div>`;
const title = (type, editing) => `<h2>${icon(type)} ${editing ? 'Edit ' : ''}${TYPES[type].label}</h2>`;
const baseNow = () => S.addBase ? Math.min(S.addBase + (Date.now() - sod(Date.now())), addDays(S.addBase, 1) - M) : Date.now();
const newEvent = (type, extra = {}) => ({ id: uid(), t: 'event', kid: curKid().id, type, start: baseNow(), ...extra });

/* ---------------- quick picks (most-used entries) ---------------- */
function topBottles(kid) {
  // his usual formula bottles (oz); ml kids still get their most-used amounts
  if (!useMl(kid)) return [[4.4, 'formula'], [5.5, 'formula'], [2, 'formula']].map(([oz, milk]) => ({ oz, amt: oz, milk }));
  const c = new Map();
  for (const e of evs(kid.id)) if (e.type === 'bottle' && +e.oz > 0) {
    const amt = toUnit(+e.oz, kid), milk = e.milk || 'formula', k = amt + '|' + milk;
    const v = c.get(k) || { oz: +e.oz, amt, milk, n: 0, last: 0 }; v.n++; v.last = Math.max(v.last, e.start); c.set(k, v);
  }
  const out = [...c.values()].sort((a, b) => b.n - a.n || b.last - a.last).slice(0, 3);
  const defs = useMl(kid) ? [[120, 'formula'], [90, 'formula'], [60, 'breast'], [30, 'breast']] : [[6, 'formula'], [4, 'formula'], [4, 'breast'], [2, 'breast']];
  for (const [amt, milk] of defs)
    if (out.length < 3 && !out.find(o => o.amt === amt && o.milk === milk)) out.push({ oz: fromUnit(amt, kid), amt, milk });
  return out;
}
function topMeals(kid) {
  const c = new Map();
  for (const e of evs(kid.id)) if (e.type === 'food' && e.items && e.items.length) {
    const items = e.items.map(i => ({ food: i.food || null, name: i.name, cal: +i.cal || 0, qty: +i.qty || 1 }));
    const k = items.map(i => i.name.toLowerCase() + '×' + i.qty).sort().join('+');
    const v = c.get(k) || { items, n: 0, last: 0 }; v.n++; if (e.start >= v.last) { v.last = e.start; v.items = items; } c.set(k, v);
  }
  const out = [...c.values()].sort((a, b) => b.n - a.n || b.last - a.last).slice(0, 3);
  for (const f of foods()) {
    if (out.length >= 3) break;
    if (!out.find(m => m.items.length === 1 && m.items[0].name.toLowerCase() === f.name.toLowerCase() && m.items[0].qty === 1)) out.push({ items: [{ food: f.id, name: f.name, cal: f.cal, qty: 1 }] });
  }
  return out;
}
// Amount: ± buttons in tenths of an oz (5 ml steps for ml), plus whole-number jumps.
function amountField(oz) {
  const kid = curKid(), st = useMl(kid) ? 5 : 0.1;
  return `<div class="field"><label>Amount (${unitName(kid)})</label><div class="stepper"><button data-act="oz" data-d="-${st}" aria-label="Less">−</button><input id="fOz" type="text" inputmode="numeric" pattern="[0-9]*" value="${fmtAmt(toUnit(oz, kid))}"><button data-act="oz" data-d="${st}" aria-label="More">+</button></div></div>`;
}
// oz always shows one decimal (4.0); ml stays whole
const fmtAmt = v => useMl(curKid()) ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1);
// Typing oz works like a register: the last digit is always tenths. 5 -> 0.5, 55 -> 5.5, 125 -> 12.5.
function ozAutoDecimal(i) {
  if (useMl(curKid())) { i.value = i.value.replace(/\D/g, ''); return; }
  const d = i.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 3);
  i.value = d ? (parseInt(d, 10) / 10).toFixed(1) : '';
  try { i.setSelectionRange(i.value.length, i.value.length); } catch (_) {}
}
// Search looks through every food; with no search, show just the picked group (Pouches / Soft foods).
function foodSearch(q) {
  q = (q || '').trim().toLowerCase(); let n = 0;
  const cat = ($('#fCat .on') || {}).dataset?.v || 'pouch';
  $$('#fAll .frow2').forEach(b => { const hit = q ? q.split(/\s+/).every(w => b.dataset.name.includes(w)) : b.dataset.cat === cat; b.hidden = !hit; if (hit) n++; });
  $('#fCat').classList.toggle('dim', !!q);
  const none = $('#fNone'); none.hidden = n > 0; none.textContent = q ? 'No match. Add it below.' : 'No soft foods saved yet. Add one below.';
  $('#fNewWrap').hidden = !(cat === 'other' || (q && !n));
  if (!n && q) $('#fNewName').value = q.replace(/^./, c => c.toUpperCase());
}
const milkName = m => m === 'breast' ? 'Breast milk' : m === 'mixed' ? 'Mixed' : 'Formula';

// Vertical list of everything you can log, each row with a hint about the last one.
function logMenu(past) {
  const kid = curKid(), list = evs(kid.id), now = Date.now();
  const last = ts => [...list].reverse().find(e => ts.includes(e.type));
  const lf = last(['nurse', 'bottle', 'food']), ld = last(['diaper']), lp = last(['pump']), lfo = last(['food']), lb = last(['bath']);
  const run = sleepsOf(kid).find(e => !e.end), wk = morningWake(kid, sod(now));
  const rows = past ? [['bottle', 'Feed'], ['diaper', 'Diaper'], ['nurse', 'Nursing (minutes)'], ['sleep', 'Sleep or wake-up'], ['bath', 'Bath'], ['growth', 'Weight & length']]
    : [['feed', 'Feed'], ['diaper', 'Diaper'], ['sleep', run ? 'Sleep · wake him up' : 'Sleep & wake-up'], ['pump', 'Pump'], ['bath', 'Bath'], ['growth', 'Weight & length']];
  return `<div class="lmenu">${rows.map(([t, l]) => {
    const ty = TYPES[t === 'feed' ? 'bottle' : t], act = t === 'feed' ? 'data-act="dock" data-k="feed"' : `data-act="add" data-type="${t}"${past ? ' data-past="1"' : ''}`;
    return `<button class="lrow" style="--tc:${ty.color}" ${act}>${tileI(t, 'pop', ty.color)}<span class="lt2"><b>${l}</b></span><span class="chev">›</span></button>`;
  }).join('')}</div>`;
}

const SHEETS = {
  bottle(rec, keep) {
    const last = [...evs(curKid().id)].reverse().find(e => e.type === 'bottle');
    const r = rec || newEvent('bottle', keep || { oz: last ? last.oz : 4, milk: last ? last.milk : 'formula' });
    const qp = rec ? '' : `<div class="field"><label>One tap to log</label><div class="quick">${topBottles(curKid()).map(b => `<button class="qp" style="--tc:${b.milk === 'breast' ? 'var(--c-nurse)' : b.milk === 'mixed' ? 'var(--c-sleep)' : 'var(--c-bottle)'}" data-act="quick-bottle" data-oz="${b.oz}" data-milk="${b.milk}"><b>${b.amt} ${unitName(curKid())}</b><span>${milkName(b.milk)}</span></button>`).join('')}</div></div>`;
    openSheet(`${rec ? title('bottle', true) : feedSwitch('bottle')}${timeField('fTime', r.start)}${qp}
      <div class="wcard"><div class="wc-row"><div class="wc-h">${rec ? 'Amount' : 'Or enter it'}</div><div class="useg" id="fUnit">${['oz', 'ml'].map(u => `<button class="${unitName(curKid()) === u ? 'on' : ''}" data-act="unit" data-v="${u}">${u}</button>`).join('')}</div></div>${amountField(r.oz)}
      <div class="seg" id="fMilk">${[['breast', 'Breast milk'], ['formula', 'Formula'], ['mixed', 'Mixed']].map(([k, l]) => `<button class="${r.milk === k ? 'on' : ''}" data-act="seg" data-v="${k}">${l}</button>`).join('')}</div>
      <p class="small muted" id="fCalTxt"></p></div>${noteField(r.note)}${actions(rec)}`, { rec: r, type: 'bottle' });
    updBottle();
  },
  food(rec) {
    const r = rec || newEvent('food', { items: [] });
    const meals = [], fo = foodOrder(curKid());
    const OTHER_C = '#5b6b8f';
    const usual = fo.filter(x => x.n || x.last).slice(0, 6);
    const quick = usual.length >= 4 ? usual : [...usual, ...fo.filter(x => !usual.includes(x) && x.f.pouch)].slice(0, 6);
    const tile = x => `<button class="pch" style="--pc:${x.f.color || OTHER_C}" data-act="food-tap" data-id="${x.f.id}">${svgI(x.f.pouch ? 'pouch' : 'food')}<span class="pn">${esc(x.short || x.f.name)}</span><span class="pc">${x.f.cal} cal${x.last && Date.now() - x.last < 2 * D ? ' · <i>last</i>' : ''}</span><b class="q"></b></button>`;
    const row = x => `<button class="frow2" style="--pc:${x.f.color || OTHER_C}" data-act="food-tap" data-id="${x.f.id}" data-cat="${x.f.pouch ? 'pouch' : 'other'}" data-name="${esc((x.f.name + ' ' + (x.short || '')).toLowerCase())}">${svgI(x.f.pouch ? 'pouch' : 'food')}<span class="fn">${esc(x.short || x.f.name)}</span><span class="fc">${x.f.cal} cal</span><b class="q"></b></button>`;
    const grid = `<div class="field"><label>${usual.length ? 'His usuals' : 'Pouches'} <span class="lh">tap again for 2</span></label><div class="pgrid" id="fPouch">${quick.map(tile).join('')}</div></div>`;
    openSheet(`${rec ? title('food', true) : feedSwitch('food')}${timeField('fTime', r.start)}${grid}
      <button type="button" class="addother" data-act="show-other">${tileI('food', 'pop')}<span><b>All foods</b><small>Pouches, soft foods · search or add new</small></span><span class="chev">▾</span></button>
      <div id="otherWrap" hidden>
      <div class="seg fcat" id="fCat"><button class="on" data-act="fcat" data-v="pouch">${svgI('pouch')} Pouches</button><button data-act="fcat" data-v="other">${svgI('food')} Soft foods</button></div>
      <input id="fSearch" type="search" placeholder="Search all foods…" autocomplete="off">
      <div class="flist2" id="fAll">${fo.map(row).join('')}</div>
      <p class="small muted" id="fNone" hidden>No match. Add it below.</p>
      <div class="field" id="fNewWrap" hidden><label>Something new</label><div class="row"><input id="fNewName" placeholder="e.g. Scrambled egg" style="flex:2"><input id="fNewCal" type="number" inputmode="numeric" placeholder="cal" style="flex:1"></div>
        <label class="toggle small"><span>Save to my foods</span><input type="checkbox" id="fNewSave" checked></label>
        <button class="btn ghost block sm" data-act="food-new">Add</button></div></div>
      <div id="fItems"></div>${noteField(r.note)}${actions(rec)}`, { rec: r, type: 'food', items: JSON.parse(JSON.stringify(r.items || [])), meals });
    updFood();
  },
  diaper(rec) {
    const r = rec || newEvent('diaper', { kind: 'wet' });
    const colors = ['yellow', 'green', 'brown', 'orange', 'black', 'red', 'white/gray'];
    const cons = ['runny', 'seedy', 'soft', 'formed', 'hard'];
    openSheet(`${title('diaper', !!rec)}${timeField('fTime', r.start)}
      <div class="field"><div class="bigbtns dk4" id="fKind">${[['wet', ['dwet'], '#1f74dc', 'Wet'], ['dirty', ['dpoo'], '#a0662b', 'Dirty'], ['both', ['dwet', 'dpoo'], '#2f9e48', 'Both'], ['dry', ['ddry'], '#8a93a8', 'Dry']].map(([k, ics, c, l]) => `<button class="bigbtn ${r.kind === k ? 'on' : ''}" style="--tc:${c}" data-act="kind" data-v="${k}"><span class="ti2 pop" style="--tc:${c}">${ics.map(i => svgI(i)).join('')}</span>${l}</button>`).join('')}</div></div>
      <div id="fPoo" ${r.kind === 'dirty' || r.kind === 'both' ? '' : 'hidden'}>
        <div class="field"><label>Color</label><div class="chips" id="fColor">${colors.map(c => `<button class="chip ${r.color === c ? 'on' : ''}" data-act="pick" data-v="${c}">${c}</button>`).join('')}</div>
          <p class="note" style="margin:6px 0 0">Red, black (after the newborn days) or white/gray poop is worth a call to your pediatrician.</p></div>
        <div class="field"><label>Texture</label><div class="chips" id="fCons">${cons.map(c => `<button class="chip ${r.consistency === c ? 'on' : ''}" data-act="pick" data-v="${c}">${c}</button>`).join('')}</div></div>
        <label class="toggle"><span>Blowout</span><input type="checkbox" id="fBlow" ${r.blowout ? 'checked' : ''}></label></div>
      <label class="toggle"><span>Diaper rash</span><input type="checkbox" id="fRash" ${r.rash ? 'checked' : ''}></label>
      ${noteField(r.note)}${actions(rec)}`, { rec: r, type: 'diaper' });
  },
  sleep(rec, past) {
    const kid = curKid();
    const running = sleepsOf(kid).find(e => !e.end);
    if (!rec && running && !past) return SHEETS.sleep(running);
    const pastOnly = !rec && !!running; // he's asleep now, so a new entry can only be a past sleep
    let r = rec || newEvent('sleep', { end: null });
    const h = new Date(r.start).getHours(), cont = !rec && nightContinues(kid, r.start);
    if (r.night == null) r.night = !!cont || h >= 18 || h < 5;
    else if (rec && !r.night && isNight(r)) r = { ...r, night: true }; // older entry the night rule now counts as night
    const isRunning = r.updated && !r.end;
    openSheet(`${title('sleep', !!rec && !isRunning)}
      ${!rec ? `<div class="seg" id="fMode" style="margin-bottom:14px">${pastOnly ? '' : `<button class="on" data-act="sleep-mode" data-v="now">Start now</button>`}<button ${pastOnly ? 'class="on"' : ''} data-act="sleep-mode" data-v="past">Log a past sleep</button></div>${pastOnly ? `<p class="small muted" style="margin:-6px 2px 12px">${esc(kid.name || 'Baby')} is asleep now (since ${fmtTime(running.start)}). This adds an earlier sleep.</p>` : ''}` : ''}
      ${isRunning ? `<div class="slpcard"><span class="sc-ic">${svgI('sleep')}</span><div><div class="sc-k">${r.night ? 'Asleep' : 'Napping'} since ${fmtTime(r.start)}</div><div class="sc-t timer" data-since="${r.start}"></div></div><span class="sc-stars">✦ · ✧</span></div>` : ''}
      <div id="fStartWrap">${timeField('fTime', r.start, 'Fell asleep')}</div>
      <div id="fEndWrap" ${!rec ? 'hidden' : ''}>${timeField('fEnd', r.end || Date.now(), isRunning ? 'Woke up (leave as now)' : 'Woke up')}</div>
      <div class="field"><div class="seg" id="fNight"><button class="${!r.night ? 'on' : ''}" data-act="seg" data-v="nap"><span class="sun">${svgI('wake')}</span> Nap</button><button class="${r.night ? 'on' : ''}" data-act="seg" data-v="night"><span class="moon">${svgI('sleep')}</span> Night sleep</button></div>
        <p class="note" id="fNightHint" style="margin:6px 2px 0" ${cont ? '' : 'hidden'}>${cont ? nightHint(cont) : ''}</p></div>
      <label class="toggle"><span>Fought it / took a long time to fall asleep</span><input type="checkbox" id="fFought" ${r.fought ? 'checked' : ''}></label>
      ${noteField(r.note)}
      ${isRunning ? `<button class="lrow wkrow" style="--tc:var(--c-sleep)" data-act="add" data-type="sleep" data-past="1">${tileI('sleep', 'pop')}<span class="lt2"><b>Log a past nap</b><small>add an earlier sleep</small></span><span class="chev">›</span></button>` : ''}
      ${!rec && !pastOnly ? `<button class="lrow wkrow" style="--tc:var(--c-wake)" data-act="add" data-type="wake">${tileI('wake', 'pop')}<span class="lt2"><b>Woke up for the day</b><small>log his morning wake-up instead</small></span><span class="chev">›</span></button>` : ''}
      <div class="actions">${rec ? `<button class="btn danger" data-act="del-rec">Delete</button>` : `<button class="btn ghost" data-act="close-sheet">Cancel</button>`}<button class="btn" data-act="save-sheet" id="fSleepSave">${isRunning ? 'Wake up' : rec ? 'Save' : 'Start sleep'}</button></div>`,
      { rec: r, type: 'sleep', mode: rec ? 'edit' : 'now', running: isRunning, t0: toInput(r.start) });
  },
  pump(rec) {
    const last = [...evs(curKid().id)].reverse().find(e => e.type === 'pump');
    const r = rec || newEvent('pump', { oz: last ? last.oz : 4, side: last ? last.side : 'B' });
    const kid = curKid(), d0 = sod(Date.now()), today = evs(kid.id).filter(e => e.type === 'pump' && e.start >= d0 && e.id !== r.id);
    const tOz = today.reduce((a, e) => a + (+e.oz || 0), 0);
    const sum = rec ? '' : `<div class="psum"><div><b>${vol(tOz, kid)}</b><small>pumped today</small></div><div><b>${today.length}</b><small>session${today.length === 1 ? '' : 's'}</small></div><div><b>${last ? ago(last.start).replace(' ago', '') : '—'}</b><small>${last ? 'since last' : 'no pumps yet'}</small></div></div>`;
    openSheet(`${title('pump', !!rec)}<p class="small muted" style="margin:-8px 0 12px">Tracked on its own. Pumping doesn't count as a feed.</p>${sum}${timeField('fTime', r.start)}<div class="wcard pcard"><div class="wc-h">Amount pumped (${unitName(kid)})</div>${amountField(r.oz)}
      <div class="row pmrow"><div class="pml">Minutes <small>optional</small></div><input id="fMin" type="number" inputmode="numeric" placeholder="—" value="${r.mins || ''}"></div>
      <div class="field"><label>Side</label><div class="seg" id="fSide">${[['L', 'Left'], ['R', 'Right'], ['B', 'Both']].map(([k, l]) => `<button class="${(r.side || 'B') === k ? 'on' : ''}" data-act="seg" data-v="${k}">${l}</button>`).join('')}</div></div></div>
      ${noteField(r.note)}${actions(rec)}`, { rec: r, type: 'pump' });
  },
  more() { openSheet(`<h2>What are you logging?</h2>${vqRow()}${logMenu(false)}`, { menu: 'more', dark: 1 }); },
  growth(rec) {
    const prev = growthOf(curKid()).filter(e => !rec || e.id !== rec.id).pop();
    const r = rec || newEvent('growth', {});
    const w = r.lbs != null ? splitLb(r.lbs) : null, pw = prev && prev.lbs != null ? splitLb(prev.lbs) : null;
    const ph = (v, alt) => v != null ? `value="${v}"` : alt != null ? `placeholder="${alt}"` : '';
    openSheet(`${title('growth', !!rec)}${timeField('fTime', r.start, 'Date')}
      <div class="wcard"><div class="wc-h">Weight</div><div class="row gin"><label><input id="gLb" type="text" inputmode="numeric" pattern="[0-9]*" ${ph(w && w.lb, pw && pw.lb)}><span>lb</span></label><label><input id="gOz" type="text" inputmode="decimal" ${ph(w && w.oz, pw && pw.oz)}><span>oz</span></label></div>
      <div class="wc-h" style="margin-top:12px">Length</div><div class="row gin"><label><input id="gIn" type="text" inputmode="decimal" ${ph(r.inch, prev && prev.inch)}><span>in</span></label><span></span></div>
      ${prev ? `<p class="small muted" style="margin:8px 0 0">Last time (${fmtShort(prev.start)}): ${esc(growthTxt(prev))}</p>` : ''}</div>
      <button type="button" class="addnote" data-act="show-gmore" ${r.head || r.wp || r.lp ? 'hidden' : ''}>+ Head size & percentiles from the doctor</button>
      <div class="wcard" id="gMore" ${r.head || r.wp || r.lp ? '' : 'hidden'}><div class="wc-h">Head</div><div class="row gin"><label><input id="gHead" type="text" inputmode="decimal" ${ph(r.head, prev && prev.head)}><span>in</span></label><span></span></div>
      <div class="wc-h" style="margin-top:12px">Percentiles <span class="lh">from the doctor, optional</span></div><div class="row gin"><label><input id="gWp" type="text" inputmode="numeric" pattern="[0-9]*" ${ph(r.wp)}><span>% wt</span></label><label><input id="gLp" type="text" inputmode="numeric" pattern="[0-9]*" ${ph(r.lp)}><span>% len</span></label></div></div>
      ${noteField(r.note)}${actions(rec)}`, { rec: r, type: 'growth' });
  },
  bath(rec) {
    const r = rec || newEvent('bath');
    openSheet(`${title('bath', !!rec)}${timeField('fTime', r.start)}${noteField(r.note)}${actions(rec)}`, { rec: r, type: 'bath' });
  },
  wake(rec) {
    const now = Date.now(), d0 = sod(now);
    const r = rec || newEvent('wake', { start: S.addBase ? S.addBase + 7 * H : now < d0 + 11 * H ? now : d0 + 7 * H });
    openSheet(`${title('wake', !!rec)}<p class="small muted">The time ${esc(curKid().name)} got up for the day. (If you log night sleep and tap “Wake up” in the morning, this happens automatically.)</p>${timeField('fTime', r.start, 'Woke up at')}${actions(rec)}`, { rec: r, type: 'wake' });
  },
  nurse(rec) {
    const kid = curKid();
    const running = evs(kid.id).find(e => e.type === 'nurse' && !e.end);
    if (!rec && running) rec = running;
    const editing = rec && rec.end;
    if (editing) {
      openSheet(`${title('nurse', true)}${timeField('fTime', rec.start, 'Started')}
        <div class="row"><div class="field" style="flex:1"><label>Left (min)</label><input id="fL" type="number" inputmode="numeric" value="${Math.round(nurseMs(rec, 'L') / M)}"></div><div class="field" style="flex:1"><label>Right (min)</label><input id="fR" type="number" inputmode="numeric" value="${Math.round(nurseMs(rec, 'R') / M)}"></div></div>
        ${noteField(rec.note)}${actions(rec)}`, { rec, type: 'nurse', manual: true });
      return;
    }
    const lastDone = [...evs(kid.id)].reverse().find(e => e.type === 'nurse' && e.end && e.segs && e.segs.length);
    const lastSide = lastDone ? lastDone.segs[lastDone.segs.length - 1].side : null;
    openSheet(`${rec ? title('nurse') : feedSwitch('nurse')}<p class="small muted" style="margin-top:-6px">${lastSide ? `Last feed ended on the <b>${lastSide === 'L' ? 'left' : 'right'}</b>.` : ''} Tap a side to start; tap again to pause, or tap the other side to switch.</p>
      <div class="bigbtns" id="nurseSides"></div>
      <p class="small muted" style="text-align:center;margin:12px 0 0" id="nurseTotal"></p>
      <div class="actions"><button class="btn ghost" data-act="nurse-discard">Discard</button><button class="btn" data-act="nurse-finish">Done</button></div>
      <hr><button class="btn ghost block sm" data-act="nurse-manual">Enter a past feed instead</button>`, { type: 'nurse', live: true, rec: running || null });
    updNurse();
  },
  nurseManual() {
    const r = newEvent('nurse', { start: baseNow() - 20 * M });
    openSheet(`${title('nurse')}${timeField('fTime', r.start, 'Started')}
      <div class="row"><div class="field" style="flex:1"><label>Left (min)</label><input id="fL" type="number" inputmode="numeric" value="10"></div><div class="field" style="flex:1"><label>Right (min)</label><input id="fR" type="number" inputmode="numeric" value="10"></div></div>
      ${noteField('')}${actions(null)}`, { rec: r, type: 'nurse', manual: true });
  },
  pick() {
    openSheet(`<h2>Add to ${S.addBase ? fmtDay(S.addBase) : 'today'}</h2>${logMenu(true)}`, { menu: 'pick', dark: 1 });
  }
};

function updBottle() {
  if (!$('#fMilk')) return;
  const kid = curKid(), oz = fromUnit(parseFloat($('#fOz').value) || 0, kid), milk = $('#fMilk .on').dataset.v;
  const cal = oz * calPer(kid, milk);
  $('#fCalTxt').textContent = `≈ ${Math.round(cal)} calories`;
}
const foodTot = (cal, kid) => `${Math.round(cal)} cal ≈ ${vol(ozEq(cal, kid), kid)} milk`;
// Typing in an amount box: update totals/badges only, so the box keeps focus.
function updFoodLive() {
  const kid = curKid(), items = SH.items, cal = items.reduce((s, i) => s + i.cal * i.qty, 0);
  $$('#sheetBody [data-act=food-tap]').forEach(b => { const it = items.find(i => i.food === b.dataset.id); if (it) $('.q', b).textContent = it.qty % 1 ? fmtQty(it.qty) : '×' + it.qty; });
  const sv = $('[data-act=save-sheet]'); if (sv && !SH.rec.updated) sv.textContent = `Log · ${Math.round(cal)} cal`;
  const t = $('#fTot'); if (t) t.textContent = foodTot(cal, kid);
}
function updFood() {
  const kid = curKid(), items = SH.items;
  $$('#sheetBody [data-act=food-tap]').forEach(b => { const it = items.find(i => i.food === b.dataset.id); b.classList.toggle('on', !!it); $('.q', b).textContent = it ? (it.qty % 1 ? fmtQty(it.qty) : '×' + it.qty) : ''; });
  const sv = $('[data-act=save-sheet]'); if (sv && !SH.rec.updated) { const c = items.reduce((s, i) => s + i.cal * i.qty, 0); sv.textContent = items.length ? `Log · ${Math.round(c)} cal` : 'Save'; }
  const cal = items.reduce((s, i) => s + i.cal * i.qty, 0);
  $('#fItems').innerHTML = items.length ? `<div class="card" style="background:var(--soft)">${items.map((it, ix) => `<div class="row between" style="padding:4px 0"><span><b>${esc(it.name)}</b> <span class="small muted">${it.cal} cal</span></span><span class="row fqctl"><button class="btn ghost sm" data-act="food-q" data-ix="${ix}" data-d="-1" aria-label="Less">−</button><input class="fqin" data-ix="${ix}" type="text" inputmode="decimal" value="${rq(it.qty)}" aria-label="How many"><button class="btn ghost sm" data-act="food-q" data-ix="${ix}" data-d="1" aria-label="More">+</button></span></div>`).join('')}
    <hr style="margin:8px 0"><div class="row between"><b>Total</b><b id="fTot">${foodTot(cal, kid)}</b></div></div>` : '';
}
function updNurse() {
  const r = SH && SH.rec, now = Date.now();
  const act = r && (r.segs.find(s => !s.end) || {}).side;
  const box = $('#nurseSides'); if (!box) return;
  box.innerHTML = ['L', 'R'].map(s => `<button class="side ${act === s ? 'on' : ''}" data-act="nurse-side" data-v="${s}"><b>${s}</b><span class="timer" data-nside="${s}">${fmtClock(r ? nurseMs(r, s) : 0)}</span><small>${act === s ? 'tap to pause' : r ? 'tap to switch' : 'tap to start'}</small></button>`).join('');
  $('#nurseTotal').innerHTML = r ? `Started ${fmtTime(r.start)} · total <span class="timer" data-nside="T">${fmtClock(nurseMs(r))}</span>` : '';
}

function saveSheet() {
  const st = SH; if (!st) return; const r = st.rec;
  const t = fromInput(($('#fTime') || {}).value); if ($('#fTime') && isNaN(t)) return toast('Pick a time');
  if ($('#fTime')) r.start = t;
  if ($('#fNote')) { const n = $('#fNote').value.trim(); if (n) r.note = n; else delete r.note; }
  switch (st.type) {
    case 'bottle': r.oz = fromUnit(parseFloat($('#fOz').value) || 0, curKid()); r.milk = $('#fMilk .on').dataset.v; break;
    case 'pump': r.oz = fromUnit(parseFloat($('#fOz').value) || 0, curKid()); r.side = $('#fSide .on').dataset.v; { const mn = parseInt($('#fMin').value); mn > 0 ? r.mins = mn : delete r.mins; } break;
    case 'food': {
      const nn = $('#fNewName'), nc = $('#fNewCal');
      if (nn && nn.value.trim()) { if (isNaN(parseFloat(nc.value))) return toast('Enter calories for ' + nn.value.trim()); ACT['food-new'](); }
    }
      if (!st.items.length) return toast('Add at least one food'); r.items = st.items;
      st.items.forEach(i => { const f = Store.recs.get(i.food); if (f && !r.updated) { f.uses = (f.uses || 0) + 1; Store.save(f); } }); break;
    case 'diaper': r.kind = $('#fKind .on').dataset.v;
      if (r.kind === 'dirty' || r.kind === 'both') { const c = $('#fColor .on'), k = $('#fCons .on'); c ? r.color = c.dataset.v : delete r.color; k ? r.consistency = k.dataset.v : delete r.consistency; r.blowout = $('#fBlow').checked; }
      else { delete r.color; delete r.consistency; delete r.blowout; }
      r.rash = $('#fRash').checked; break;
    case 'sleep': {
      r.night = $('#fNight .on').dataset.v === 'night'; r.fought = $('#fFought').checked;
      if (r.night) delete r.napForced; else if (st.nightTouched) r.napForced = true;
      if (st.mode === 'now') { const now = Date.now(); r.start = isNaN(t) || $('#fTime').value === st.t0 ? now : Math.min(t, now); r.end = null; }
      else if (st.running) { const e = fromInput($('#fEnd').value); r.end = isNaN(e) ? Date.now() : Math.min(e, Date.now()); }
      else { const e = fromInput($('#fEnd').value); if (isNaN(e) || e <= r.start) return toast('Wake-up time must be after fall-asleep time'); r.end = e;
        const run = !r.updated && sleepsOf(curKid()).find(x => !x.end && x.id !== r.id);
        if (run && r.end > run.start) return toast(`He's been asleep since ${fmtTime(run.start)}. Wake-up time must be before that`); }
      if (r.end && r.end <= r.start) return toast('Wake-up time must be after fall-asleep time');
      break;
    }
    case 'growth': {
      const num = id => { const v = parseFloat(($(id) || {}).value); return isNaN(v) ? null : v; };
      const lb = num('#gLb'), oz = num('#gOz'), inch = num('#gIn'), head = num('#gHead'), wp = num('#gWp'), lp = num('#gLp');
      if (lb == null && oz == null && inch == null && head == null) return toast('Enter a weight or length');
      const set = (k, v) => v == null ? delete r[k] : r[k] = v;
      set('lbs', lb == null && oz == null ? null : Math.round(((lb || 0) + (oz || 0) / 16) * 1000) / 1000);
      set('inch', inch); set('head', head); set('wp', wp); set('lp', lp);
      break;
    }
    case 'nurse': if (st.manual) {
      const l = (parseFloat($('#fL').value) || 0) * M, rr = (parseFloat($('#fR').value) || 0) * M;
      if (!l && !rr) return toast('Enter minutes for at least one side');
      r.segs = []; let c = r.start; if (l) { r.segs.push({ side: 'L', start: c, end: c + l }); c += l; } if (rr) r.segs.push({ side: 'R', start: c, end: c + rr }); r.end = r.start + l + rr;
    } break;
  }
  Store.save(r); closeSheet();
  if (st.type === 'sleep' && st.running) toast(`Slept ${fmtDur(r.end - r.start)}`); else toast('Saved');
}

/* ---------------- quick add: say it or type it ----------------
   "messy diaper at 8:30", "4.4 oz formula", "nap 2:10 to 3:05", "woke up", "two pear kale pouches".
   Sure of what was said → save right away and show "OK, adding…" with Undo/Edit.
   Missing a piece (no amount, no diaper kind) → open that normal log screen with what it did catch. */
const VQ = { rec: null, text: '', timer: null, last: null };
const VQ_IC = {
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  kb: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  ok: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4h0A2.5 2.5 0 0 1 4 13.5z" fill="currentColor"/></svg>',
  del: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5h16M9.5 6.5V4.5h5v2M6.5 6.5l1 13a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-13z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
};
const VQ_EX = ['messy diaper at 8:30', '4.4 oz formula', 'nap 2:10 to 3:05', 'woke up', 'change the last bottle to 5 oz', 'delete the last diaper', 'when did he eat last?', 'how many diapers today?'];
/* ---- talking back (the phone's built-in voice) ----
   Settings › This phone › Talk back: Off / Answers (default) / Everything. Only speaks when you used your voice. */
const vqTalk = () => LS.get('talk', 'answers');
function vqSpoken(s) {
  const pl = (n, w) => `${n} ${w}${+n === 1 ? '' : 's'}`;
  return String(s).replace(/Wet \+ dirty/g, 'wet and dirty')
    .replace(/(\d+)h (\d+)m\b/g, (m, h, mm) => pl(h, 'hour') + (+mm ? ' ' + pl(+mm, 'minute') : ''))
    .replace(/\b(\d+)h\b/g, (m, h) => pl(h, 'hour')).replace(/\b(\d+)m\b/g, (m, x) => pl(x, 'minute')).replace(/\b(\d+)s\b/g, (m, x) => pl(x, 'second'))
    .replace(/(\d)\s?oz\b/g, '$1 ounces').replace(/(\d)\s?ml\b/g, '$1 milliliters').replace(/(\d)\s?cal\b/g, '$1 calories')
    .replace(/≈/g, 'about ').replace(/×/g, ' times ').replace(/(\d)\s?–\s?(\d)/g, '$1 to $2').replace(/–/g, ' to ')
    .replace(/\s·\s/g, ', ').replace(/\s\+\s/g, ' and ').replace(/[()“”"]/g, '').replace(/\s+/g, ' ').trim();
}
function vqSay(text, force) {
  if (!text || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
  if (!force && (!VQ.byVoice || vqTalk() === 'off')) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(vqSpoken(text)), lang = navigator.language || 'en-US';
    const vs = speechSynthesis.getVoices().filter(v => v.lang && v.lang.startsWith(lang.slice(0, 2)));
    u.voice = vs.find(v => /enhanced|premium/i.test(v.name)) || vs.find(v => /samantha|ava|allison|siri/i.test(v.name)) || vs[0] || null;
    u.lang = lang; u.rate = 1.02;
    u.volume = document.documentElement.dataset.look === 'night' ? 0.45 : 1; // softer in 3am mode
    speechSynthesis.speak(u);
  } catch (e) { }
}
function vqStopAll() {
  try { if (window.speechSynthesis && speechSynthesis.speaking) speechSynthesis.cancel(); } catch (e) { }
  clearTimeout(VQ.timer); clearTimeout(VQ.sil); clearTimeout(VQ.dog); VQ.timer = VQ.sil = VQ.dog = null;
  if (VQ.rec) { const r = VQ.rec; VQ.rec = null; r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch (e) { } }
}
const vqRow = () => `<div class="vqrow"><button class="vqmic" data-act="vq-voice"><span class="vqm-ic">${VQ_IC.chat}</span><span class="vqm-t"><b>Chat commands</b><small>type or 🎤 talk · log, fix or ask</small></span></button></div>`;

/* ---- understanding what was said ---- */
const VQ_NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, hundred: 100 };
function vqNorm(s) {
  s = ' ' + String(s).toLowerCase().replace(/[’‘]/g, "'").replace(/[,!?;"“”]/g, ' ') + ' ';
  s = s.replace(/\b(a|p)\.\s?m\.?/g, '$1m').replace(/(\d)\s*(a|p)\s?m\b/g, '$1 $2m').replace(/\.(?=\s)/g, ' ')
    .replace(/\b(dialers?|dyers?|diapers|diaper's|diaber|dipers?|dippers?|diapered|die per|dye per)\b/g, 'diaper')
    .replace(/\b(missy|messie|massy)\b/g, 'messy').replace(/\bpoopy\b|\bpooped\b|\bpoo\b/g, 'poop').replace(/\bpeed\b|\bpee pee\b/g, 'pee')
    .replace(/\b(formulas|former la|for mula)\b/g, 'formula').replace(/\bbreastmilk\b/g, 'breast milk')
    .replace(/\b(ounces?|oz\.|owns)\b/g, 'oz').replace(/\b(millilit(er|re)s?|mls?\.?|mils)\b/g, 'ml')
    .replace(/\bo'?clock\b/g, ':00').replace(/\bhalf (an|a) hour\b/g, '30 minutes').replace(/\ban hour\b/g, '1 hour')
    .replace(/\b(twenty|thirty|forty|fifty)[ -](one|two|three|four|five|six|seven|eight|nine)\b/g, (m, a, b) => VQ_NUM[a] + VQ_NUM[b])
    .replace(new RegExp('\\b(' + Object.keys(VQ_NUM).join('|') + ')\\b', 'g'), m => VQ_NUM[m])
    .replace(/(\d+) point (\d+)/g, '$1.$2').replace(/(\d+) and a half\b/g, (m, a) => String(+a + .5))
    .replace(/(\d)\s+:00/g, '$1:00').replace(/\s+/g, ' ');
  return s;
}
// Most recent past time with this clock reading (8:30 → 8:30 PM if it's evening, 8:30 AM if it's morning).
function vqClock(h, m, ap, before, dayBack) {
  let hs = ap ? [h % 12 + (ap === 'pm' ? 12 : 0)] : h > 12 || h === 0 ? [h] : [h % 12, h % 12 + 12];
  let best = null;
  for (const hh of hs) for (let back = dayBack; back < dayBack + 2; back++) {
    const d = new Date(before); d.setDate(d.getDate() - back); d.setHours(hh, m, 0, 0);
    const t = d.getTime(); if (t <= before + 5 * M && (best == null || t > best)) best = t;
  }
  return best;
}
function vqTimes(s) {
  const found = [], now = Date.now(), cut = (m, i) => { s = s.slice(0, i) + ' '.repeat(m.length) + s.slice(i + m.length); };
  const take = (re, fn) => { let m; re.lastIndex = 0; while ((m = re.exec(s))) { const v = fn(m); if (v) { found.push({ i: m.index, ...v }); cut(m[0], m.index); re.lastIndex = 0; } } };
  take(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?)\s+ago\b/g, m => ({ abs: now - +m[1] * (/^h/.test(m[2]) ? H : M) }));
  take(/\b(just now|right now)\b/g, () => ({ abs: now }));
  take(/\b(?:at|around|about)?\s*(noon|midnight)\b/g, m => ({ h: m[1] === 'noon' ? 12 : 0, mi: 0, ap: m[1] === 'noon' ? 'pm' : 'am' }));
  take(/(?:\bfrom\s+|^\s*|\b(?:nap|naps|napped|slept|sleep)\s+)(\d{1,2})(?:\s+(\d{2}))?\b(?=\s+(?:to|until|till|-|–)\s+\d)/g, m => +m[1] <= 23 && { h: +m[1], mi: +(m[2] || 0) });
  take(/\b(?:at|around|about|from|@)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?\b/g, m => +m[1] < 24 && +m[2] < 60 && { h: +m[1], mi: +m[2], ap: m[3] });
  take(/\b(?:at|around|about|from|@)?\s*(\d{1,2})(\d{2})\s*(am|pm)\b/g, m => +m[1] <= 12 && +m[2] < 60 && { h: +m[1], mi: +m[2], ap: m[3] });
  take(/\b(?:at|around|about|from|@)?\s*(\d{1,2})\s*(am|pm)\b/g, m => +m[1] <= 12 && { h: +m[1], mi: 0, ap: m[2] });
  take(/\b(?:at|around|about|@)\s+(\d{1,2})(\d{2})\b(?!\s*(?:oz|ml))/g, m => +m[1] <= 23 && +m[2] < 60 && { h: +m[1], mi: +m[2] });
  take(/\b(?:at|around|about|@)\s+(\d{1,2})(?:\s+(\d{2}))?\b(?!\s*(?:oz|ml|\.\d|minutes?|mins?|hours?))/g, m => +m[1] <= 23 && { h: +m[1], mi: +(m[2] || 0) });
  take(/\b(?:to|until|till|-|–)\s+(\d{1,2})(?:\s+(\d{2}))?\b(?!\s*(?:oz|ml|\.\d|minutes?|mins?))/g, m => found.length && +m[1] <= 23 && { h: +m[1], mi: +(m[2] || 0) });
  const yest = /\b(yesterday|last night)\b/.test(s);
  found.sort((a, b) => a.i - b.i);
  // resolve: the last time is the most recent past one; anything before it lands just before it
  let ref = now; const out = [];
  for (let k = found.length - 1; k >= 0; k--) {
    const f = found[k];
    const ln = /\b(last night|night|bedtime|bed)\b/.test(s), mo = /\bmorning\b/.test(s), pmw = /\b(afternoon|evening|tonight)\b/.test(s);
    const ap = f.ap || (f.h > 12 ? null : mo ? 'am' : pmw ? 'pm' : ln ? (f.h >= 6 && f.h < 12 ? 'pm' : 'am') : null);
    const t = f.abs != null ? f.abs : vqClock(f.h, f.mi, ap, k === found.length - 1 ? now : ref, k === found.length - 1 && yest && !/last night/.test(s) ? 1 : 0);
    out.unshift(t); ref = t;
  }
  return { times: out, rest: s };
}
function vqFood(s, kid) {
  const words = s.split(' ').map(w => w.replace(/(es|s)$/, '')).filter(Boolean);
  let best = null;
  for (const x of pouchOrder(kid)) {
    const ws = x.short.toLowerCase().split(' ').map(w => w.replace(/(es|s)$/, ''));
    const hit = ws.filter(w => words.includes(w)).length;
    if (hit >= Math.min(2, ws.length) && (!best || hit > best.hit)) best = { f: x.f, hit };
  }
  if (!best) for (const f of foods()) if (!f.pouch && f.name.length > 2 && s.includes(' ' + f.name.toLowerCase())) { best = { f, hit: 9 }; break; }
  return best && best.f;
}
// One thing, or a few joined by "and"/"then"/commas ("wet diaper and 4 oz formula").
function vqParse(text, kid, tDef) {
  const q = vqAsk(text, kid); if (q) return q;
  const cmd = vqCommand(text, kid); if (cmd) return cmd;
  const whole = vqParse1(text, kid, tDef);
  const bits = String(text).split(/\s*(?:,|;|\band then\b|\bthen\b|\balso\b|\bplus\b|\band\b)\s*/i).filter(x => x && x.trim());
  if (bits.length < 2) return whole;
  let ps = bits.map(b => vqParse1(b, kid, tDef));
  if (ps.some(p => !p || !p.sure)) return whole;
  const timed = ps.find(p => p.timed);
  if (timed) ps = bits.map((b, i) => ps[i].timed ? ps[i] : vqParse1(b, kid, timed.t));
  if (ps.some(p => !p || !p.sure) || new Set(ps.map(p => p.type)).size < ps.length) return whole;
  return { sure: 1, multi: 1, type: 'multi', timed: !!timed, say: ps.map(p => p.say).join(' + '), t: ps[0].t,
    apply: () => { const rs = ps.map(p => p.apply()); return { rec: rs[0].rec, multi: 1, undo: () => rs.forEach(r => r.undo()) }; } };
}
function vqParse1(text, kid, tDef) {
  VQ._ty = null; VQ._timed = false;
  const p = vqParse0(text, kid, tDef);
  if (p) { p.type = p.type || VQ._ty || p.open; p.timed = VQ._timed; }
  return p;
}
function vqParse0(text, kid, tDef) {
  const raw = vqNorm(text), { times, rest } = vqTimes(raw), now = Date.now(), has = re => re.test(raw);
  const t = times.length ? times[0] : tDef || now, running = sleepsOf(kid).find(e => !e.end);
  const name = kid.name || 'Baby'; VQ._timed = times.length > 0;
  const numM = rest.match(/(\d+(?:\.\d+)?)\s*(oz|ml)?/), unit = numM && numM[2] ? numM[2] : unitName(kid);
  let amt = numM ? +numM[1] : null; if (amt != null && unit === 'ml') amt = amt / ML;
  if (amt != null && !(amt > 0 && amt <= 20)) amt = null;
  const newRec = (type, f, start = t) => { VQ._ty = type; const r = newEvent(type, f); r.start = start; return r; };
  const saveNew = r => () => { Store.save(r); return { rec: r, undo: () => { const x = Store.recs.get(r.id); if (x) Store.remove(x); } }; };
  // waking up
  if (has(/\b(woke up for the day|up for the day|morning wake)\b/)) return { sure: 1, say: 'Woke up for the day', t, apply: saveNew(newRec('wake', {})) };
  if (has(/\b(woke|awake|wake up|waking|got up|up from (his |her |the )?nap|nap (is )?over|done napping)\b/)) {
    if (!running) return new Date(t).getHours() < 11 && !has(/\bnap/) ? { sure: 1, type: 'wake', say: 'Woke up for the day', t, apply: saveNew(newRec('wake', {})) } : { open: 'sleep', ask: 'No sleep is running. Log the sleep here.', t };
    const end = Math.max(t, running.start + M);
    return { sure: 1, type: 'sleep', say: `Woke up · slept ${fmtDur(end - running.start)}`, t: end, apply: () => { running.end = end; Store.save(running); return { rec: running, undo: () => { const x = Store.recs.get(running.id); if (x) { x.end = null; Store.save(x); } } }; } };
  }
  // sleep
  if (has(/\b(nap|naps|napped|napping|sleep|slept|sleeping|asleep|went down|go down|going down|down for|bed|bedtime)\b/)) {
    const night0 = has(/\b(night|bedtime|bed)\b/) ? true : has(/\bnap/) ? false : null;
    const nightAt = st => night0 != null ? night0 : !!nightContinues(kid, st) || new Date(st).getHours() >= 18 || new Date(st).getHours() < 5;
    if (times.length >= 2 && times[1] > times[0]) {
      const [a, b] = times, night = nightAt(a);
      if (b - a > 14 * H) return { open: 'sleep', ask: `That would be a ${fmtDur(b - a)} sleep. Check the times`, t: a };
      return { sure: 1, say: `${night ? 'Night sleep' : 'Nap'} ${fmtTime(a)}–${fmtTime(b)}`, t: a, apply: saveNew(newRec('sleep', { end: b, night })) };
    }
    if (running) return { open: 'sleep', ask: `${name} is already asleep (since ${fmtTime(running.start)})`, t: null };
    const night = nightAt(t);
    if (now - t > 12 * H) return { open: 'sleep', ask: `That start time is ${fmtDur(now - t)} ago. Check the time`, t };
    return { sure: 1, say: `${night ? 'Night sleep' : 'Nap'} started`, t, apply: saveNew(newRec('sleep', { end: null, night })) };
  }
  if (has(/\bpump/)) {
    if (amt == null) return { open: 'pump', ask: 'How much was pumped?', t };
    const side = has(/\bleft\b/) ? 'L' : has(/\bright\b/) ? 'R' : 'B';
    return { sure: 1, say: `Pumped ${vol(amt, kid)}${side === 'B' ? '' : side === 'L' ? ' · left' : ' · right'}`, t, apply: saveNew(newRec('pump', { oz: amt, side })) };
  }
  if (has(/\b(nurs\w*|breast ?fe\w*|breastfe\w*)\b/)) {
    // "left 10 right 8" (side first) or "10 minutes on the left" (number first)
    const sideFirst = /\b(left|right)(?:\s+side)?\s+(?:for\s+)?\d/.test(rest);
    const mins = side => { const m = rest.match(new RegExp(sideFirst ? `${side}(?:\\s+side)?\\s+(?:for\\s+)?(\\d+)` : `(\\d+)\\s*(?:min\\w*)?\\s*(?:on\\s+)?(?:the\\s+)?${side}`)); return m ? +m[1] : 0; };
    let l = mins('left'), r = mins('right');
    const tot = (rest.match(/(\d+)\s*(?:min\w*)/) || [])[1];
    if (!l && !r && tot && has(/\bleft\b/)) l = +tot; else if (!l && !r && tot && has(/\bright\b/)) r = +tot;
    if (!l && !r) return tot ? { open: 'nurseManual', ask: 'Which side? Fill in the minutes', t: null } : { open: 'nurse', ask: 'Tap a side to time the feed', t: null };
    if (l > 90 || r > 90) return { open: 'nurseManual', ask: 'That seems long. Check the minutes', t: null };
    const st = times.length ? t : now - (l + r) * M, segs = []; let c = st;
    if (l) { segs.push({ side: 'L', start: c, end: c + l * M }); c += l * M; } if (r) segs.push({ side: 'R', start: c, end: c + r * M });
    return { sure: 1, type: 'nurse', say: `Nursed ${[l && l + 'm left', r && r + 'm right'].filter(Boolean).join(', ')}`, t: st, apply: saveNew(newRec('nurse', { segs, end: c + (r ? r * M : 0) }, st)) };
  }
  if (has(/\b(diaper|nappy|poop|pee|wet|dirty|messy|blowout|dry)\b|^\s*both\s*$/)) {
    const dirty = has(/\b(poop|dirty|messy|blowout|bm|stinky)\b/), wet = has(/\b(wet|pee)\b/);
    const kind = has(/\bboth\b/) || (dirty && wet) ? 'both' : dirty ? 'dirty' : wet ? 'wet' : has(/\bdry\b/) ? 'dry' : null;
    if (!kind) return { open: 'diaper', ask: 'Wet, dirty or both?', t };
    const blowout = has(/\bblowout\b/);
    const label = (has(/\bmessy\b/) && kind === 'dirty' ? 'Messy' : { wet: 'Wet', dirty: 'Dirty', both: 'Wet + dirty', dry: 'Dry' }[kind]) + ' diaper' + (blowout ? ' · blowout' : '');
    return { sure: 1, say: label, t, apply: saveNew(newRec('diaper', blowout ? { kind, blowout: true } : { kind })) };
  }
  if (has(/\bbath/)) return { sure: 1, say: 'Bath', t, apply: saveNew(newRec('bath', {})) };
  const food = vqFood(rest, kid);
  if (food || (has(/\b(pouch|pouches|food|ate|solids|puree|cereal|snack)\b/) && !(numM && numM[2]))) {
    if (!food) return { open: 'food', ask: 'Which food?', t };
    const qty = has(/\bhalf\b/) ? 0.5 : numM && !numM[2] && +numM[1] > 0 && +numM[1] <= 6 ? +numM[1] : 1;
    const items = [{ food: food.id, name: food.name, cal: food.cal, qty }];
    return { sure: 1, type: 'food', say: `${qty !== 1 ? fmtQty(qty) + ' × ' : ''}${food.name} · ${Math.round(food.cal * qty)} cal`, t, apply: () => { const r = newRec('food', { items }); food.uses = (food.uses || 0) + 1; Store.save(food); return saveNew(r)(); } };
  }
  if (has(/\b(formula|bottle|milk|fed|feed|drank|had|oz|ml)\b/)) {
    const last = [...evs(kid.id)].reverse().find(e => e.type === 'bottle');
    const milk = has(/\bbreast milk\b|\bbreast\b/) ? 'breast' : has(/\bmix(ed)?\b/) ? 'mixed' : has(/\bformula\b/) ? 'formula' : last ? last.milk || 'formula' : 'formula';
    if (amt == null) return { open: 'bottle', ask: 'How much? Tap an amount', t, milk };
    return { sure: 1, say: `${vol(amt, kid)} ${milkName(milk).toLowerCase()}`, t, apply: saveNew(newRec('bottle', { oz: amt, milk })) };
  }
  return null;
}

/* ---- fixing what's logged: delete / change / replace / "actually…" ----
   "delete the last diaper", "remove the 8:30 bottle", "change the last bottle to 5 oz",
   "make the last diaper dirty", "move the nap to 2:10 to 3:05", "the last nap ended at 3:10",
   "replace the last diaper with a bath", "actually it was 5 oz", "undo that". */
const VQ_TW = [['diaper', /\b(diapers?|nappy|poop|pee)\b/], ['bottle', /\b(bottles?|formula|milk)\b/], ['feed', /\b(feeds?|feeding)\b/], ['sleep', /\b(naps?|sleeps?|night sleep)\b/],
  ['pump', /\bpump\w*/], ['bath', /\bbaths?\b/], ['food', /\b(pouch(es)?|food|meal|solids)\b/], ['nurse', /\bnurs\w*/], ['wake', /\b(wake ?up|woke)\b/]];
const vqName = (e, kid) => e.type === 'diaper' ? describe(e, kid).split(' · ')[0] + ' diaper' : e.type === 'bath' || e.type === 'wake' ? describe(e, kid) : `${TYPES[e.type].label} · ${describe(e, kid).split(' · ').slice(0, 2).join(' · ')}`;
const vqWhenOf = e => (sod(e.start) === sod(Date.now()) ? '' : fmtDay(sod(e.start)) + ' ') + evTime(e);
const vqFresh = () => VQ.last && VQ.last.rec && Date.now() - VQ.last.at < 30 * M && Store.recs.get(VQ.last.rec.id) && !Store.recs.get(VQ.last.rec.id).deleted ? Store.recs.get(VQ.last.rec.id) : null;
function vqTarget(txt, kid, prefType) {
  const raw = vqNorm(txt), { times } = vqTimes(raw), now = Date.now();
  let types = VQ_TW.filter(([, re]) => re.test(raw)).map(([ty]) => ty);
  if (types.includes('feed')) types = [...types.filter(x => x !== 'feed'), 'bottle', 'food', 'nurse'];
  if (!types.length && prefType) types = [prefType];
  const all = evs(kid.id).filter(e => !e.deleted && e.start <= now + 5 * M), list = types.length ? all.filter(e => types.includes(e.type)) : all;
  if (!list.length) return null;
  if (times.length) {
    let best = null, bd = 61 * M;
    for (const e of list) { const d = Math.min(Math.abs(e.start - times[0]), e.end ? Math.abs(e.end - times[0]) : Infinity); if (d < bd) { bd = d; best = e; } }
    return best;
  }
  if (!types.length) { const f = vqFresh(); if (f) return f; return list.reduce((a, b) => (b.updated || 0) > (a.updated || 0) ? b : a); }
  const f = vqFresh(); if (f && types.includes(f.type) && /\b(that|it|this)\b/.test(raw)) return f;
  return list.reduce((a, b) => b.start > a.start ? b : a);
}
// Apply the changes described in `txt` to a copy of entry e. Returns { rec, was } or null when nothing in txt changes it.
function vqChange(e, txt, kid) {
  const raw = vqNorm(txt), { times, rest } = vqTimes(raw), has = re => re.test(raw), now = Date.now();
  const c = JSON.parse(JSON.stringify(e)); let n = 0;
  const numM = rest.match(/(\d+(?:\.\d+)?)\s*(oz|ml)?/);
  if ((c.type === 'bottle' || c.type === 'pump') && numM) {
    let a = +numM[1]; if ((numM[2] || unitName(kid)) === 'ml') a /= ML;
    if (a > 0 && a <= 20) { c.oz = a; n++; }
  }
  if (c.type === 'bottle') { const m = has(/\bbreast\b/) ? 'breast' : has(/\bmix(ed)?\b/) ? 'mixed' : has(/\bformula\b/) ? 'formula' : null; if (m) { c.milk = m; n++; } }
  if (c.type === 'pump') { const s = has(/\bleft\b/) ? 'L' : has(/\bright\b/) ? 'R' : has(/\bboth\b/) ? 'B' : null; if (s) { c.side = s; n++; } }
  if (c.type === 'diaper') {
    const dirty = has(/\b(poop|dirty|messy|stinky|blowout)\b/), wet = has(/\b(wet|pee)\b/);
    const k = has(/\bboth\b/) || (dirty && wet) ? 'both' : dirty ? 'dirty' : wet ? 'wet' : has(/\bdry\b/) ? 'dry' : null;
    if (k) { c.kind = k; n++; if (k === 'wet' || k === 'dry') { delete c.color; delete c.consistency; delete c.blowout; } }
    if (has(/\bblowout\b/)) { c.blowout = true; n++; }
  }
  if (c.type === 'food') {
    const f = vqFood(rest, kid);
    if (f) { c.items = [{ food: f.id, name: f.name, cal: f.cal, qty: has(/\bhalf\b/) ? .5 : 1 }]; n++; }
    else if (c.items && c.items.length === 1 && (has(/\bhalf\b/) || (numM && !numM[2] && +numM[1] <= 6))) { c.items[0].qty = has(/\bhalf\b/) ? .5 : +numM[1]; n++; }
  }
  if (c.type === 'sleep') {
    if (has(/\bnap\b/) && !has(/\bnight\b/)) { c.night = false; c.napForced = true; n++; } else if (has(/\b(night|bedtime)\b/)) { c.night = true; delete c.napForced; n++; }
  }
  if (times.length) {
    const endWord = has(/\b(end|ended|ending|woke|wake|awake|until|stopped|up at)\b/);
    if (c.type === 'sleep' && times.length >= 2) { c.start = times[0]; c.end = times[1]; }
    else if (c.type === 'sleep' && endWord) c.end = times[0];
    else {
      const d = times[0] - c.start; c.start = times[0];
      if (c.type === 'nurse' && c.segs) { c.segs.forEach(s => { s.start += d; if (s.end) s.end += d; }); if (c.end) c.end += d; }
    }
    n++;
  }
  if (!n) return null;
  if (c.type === 'sleep' && c.end && c.end <= c.start) return { bad: 'The wake-up has to be after the start' };
  if (c.type === 'sleep' && c.end && !c.night && c.end - c.start > 6 * H) return { bad: `That would be a ${fmtDur(c.end - c.start)} nap. Check the times` };
  if (c.type === 'sleep' && c.end && c.end - c.start > 14 * H) return { bad: `That would be a ${fmtDur(c.end - c.start)} sleep. Check the times` };
  if (c.start > now + 5 * M || (c.end && c.end > now + 5 * M)) return { bad: 'That time is in the future' };
  return { rec: c };
}
function vqRestore(old) { return () => { Store.save(JSON.parse(JSON.stringify(old))); }; }
function vqCommand(text, kid) {
  const s = vqNorm(text).trim(), what = t => t.replace(/^(the|my|that|this|his|her|a)\s+/, '').trim() || 'that';
  // undo the last quick add
  if (/^(undo|undo that|undo it|undo the last one|never ?mind|cancel that|scratch that)$/.test(s)) {
    const l = VQ.last && Date.now() - VQ.last.at < 30 * M && VQ.last.undo ? VQ.last : null;
    if (!l) return { msg: 'Nothing to undo. Try “delete the last diaper”.' };
    return { sure: 1, verb: 'undoing', say: l.say, t: null, apply: () => { l.undo(); VQ.last = null; return { rec: null, undo: null }; } };
  }
  let m = s.match(/^(?:please\s+)?(?:delete|remove|erase|scratch|cancel|get rid of|take out|take off|undo)\s+(.+)$/);
  if (m) {
    const e = vqTarget(m[1], kid);
    if (!e) return { msg: `Couldn’t find ${what(m[1])} to delete.` };
    return { sure: 1, verb: 'deleting', del: 1, say: vqName(e, kid), t: e.start, when: vqWhenOf(e),
      apply: () => { const old = JSON.parse(JSON.stringify(e)); Store.remove(e); return { rec: null, undo: vqRestore(old) }; } };
  }
  m = s.match(/^replace\s+(.+?)\s+with\s+(.+)$/);
  if (m) {
    const e = vqTarget(m[1], kid);
    if (!e) return { msg: `Couldn’t find ${what(m[1])} to replace.` };
    const p = vqParse1(m[2], kid, e.start);
    if (!p || !p.sure) return { msg: `Not sure what to replace it with. Try “replace the last diaper with a wet diaper”.` };
    return vqSwap(e, p, kid);
  }
  m = s.match(/^(?:actually|oops|wait|correction|sorry|no)\b[\s,]*(?:no\s+)?(?:it was|that was|it's|it is|that's|make it|make that|i meant|change it to|should be|should have been)?\s*(.+)$/);
  if (m) {
    const np = vqParse1(m[1], kid), fresh = vqFresh();
    if (!fresh) { // no quick add just now: fix the newest entry this change fits ("actually 5 oz" → newest bottle/pump)
      const recent = evs(kid.id).filter(x => !x.deleted).sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 8);
      const fit = recent.find(x => { const c = vqChange(x, m[1], kid); return c && c.rec; });
      if (fit) return vqEdit(fit, m[1], kid);
      return { msg: 'Not sure which entry to fix. Try “change the last diaper to dirty”.' };
    }
    const e = fresh;
    if (np && np.sure && np.type && np.type !== e.type && np.type !== 'multi' && !vqChange(e, m[1], kid)) return vqSwap(e, vqParse1(m[1], kid, e.start), kid);
    return vqEdit(e, m[1], kid);
  }
  m = s.match(/^(?:change|edit|update|fix|set|move|switch)\s+(.+?)\s+(?:to|into|as)\s+(.+)$/) || s.match(/^make\s+(.+?)\s+(?:to|into|as)\s+(.+)$/)
    || s.match(/^make\s+(.*?\b(?:diapers?|bottles?|naps?|sleeps?|pumps?|baths?|pouch(?:es)?|feeds?|that|it|this|one)\b)\s+(?:a\s+|an\s+)?(.+)$/)
    || s.match(/^((?:the\s+)?(?:last\s+|latest\s+)?(?:naps?|sleeps?|night sleep))\s+((?:ended|end|stopped)\b.*)$/);
  if (m) {
    const e = vqTarget(m[1], kid);
    if (!e) return { msg: `Couldn’t find ${what(m[1])} to change.` };
    const np = vqParse1(m[2], kid, e.start);
    if (np && np.sure && np.type && np.type !== e.type && np.type !== 'multi' && !vqChange(e, m[2], kid)) return vqSwap(e, np, kid);
    return vqEdit(e, m[2], kid);
  }
  m = s.match(/^(?:edit|fix|open)\s+(.+)$/);
  if (m) { const e = vqTarget(m[1], kid); if (e) return { openEdit: e, ask: 'Make your changes here' }; return { msg: `Couldn’t find ${what(m[1])}.` }; }
  if (/^(change|edit|fix|delete|remove|replace)\b/.test(s)) return { msg: 'Try “change the last bottle to 5 oz” or “delete the 8:30 diaper”.' };
  return null;
}
function vqEdit(e, txt, kid) {
  const ch = vqChange(e, txt, kid);
  if (!ch) return { openEdit: e, ask: 'What should change? Edit it here' };
  if (ch.bad) return { msg: ch.bad + '.' };
  const before = vqName(e, kid) + ' · ' + vqWhenOf(e), nr = ch.rec;
  return { sure: 1, verb: 'changing', say: vqName(nr, kid), was: before, t: nr.start, when: vqWhenOf(nr),
    apply: () => { const old = JSON.parse(JSON.stringify(e)); Store.save(nr); return { rec: nr, undo: vqRestore(old) }; } };
}
function vqSwap(e, p, kid) {
  return { sure: 1, verb: 'replacing', say: p.say, was: vqName(e, kid) + ' · ' + vqWhenOf(e), t: p.t,
    apply: () => { const old = JSON.parse(JSON.stringify(e)); Store.remove(e); const r = p.apply(); return { rec: r.rec, multi: r.multi, undo: () => { r.undo(); vqRestore(old)(); } }; } };
}

/* ---- questions: "when did he eat last?", "last bath?", "how much has he eaten today?",
   "how many diapers today?", "how long has he been awake?", "when's his next nap?" ---- */
const VQ_Q = /^(when|whens|what|whats|how|hows|has|have|did|does|is|was|were|any|last|since|time since)\b/;
function vqAsk(text, kid) {
  const orig = String(text).trim(), s = vqNorm(text).trim(), has = re => re.test(s);
  if (!/\?\s*$/.test(orig) && !VQ_Q.test(s)) return null;
  if (/^(last|any)\b/.test(s) && !/\?\s*$/.test(orig) && !/\b(when|how)\b/.test(s)) return null; // "last diaper 8:30" is a log, not a question
  const now = Date.now(), list = evs(kid.id), name = kid.name || 'Baby';
  const yday = has(/\byesterday\b/), d0 = yday ? addDays(sod(now), -1) : sod(now), dayWord = yday ? 'yesterday' : 'today';
  const whenOf = t => (sod(t) === sod(now) ? '' : sod(t) === addDays(sod(now), -1) ? 'Yesterday ' : fmtDay(sod(t)) + ' ') + fmtTime(t);
  const A = (k, big, sub) => ({ answer: { k, big, sub } });
  const running = sleepsOf(kid).find(e => !e.end);
  // next nap / bedtime
  if (has(/\bnext (nap|sleep)\b|\bnap next\b|\bwhen should (he|she|\w+) (nap|sleep|go down|go to bed)\b|\b(when|what time)\b.*\bbed ?time\b|\bbed ?time\b.*\b(when|tonight)\b/)) {
    const p = predict(kid);
    if (p.state === 'night') return A('Sleep', 'Asleep for the night', `since ${whenOf(p.running.start)}`);
    if (p.state === 'napping') { const r = (p.items || []).find(i => i.running); return A('Napping now', fmtDur(now - p.running.start), `since ${fmtTime(p.running.start)}${r && r.wakeBy ? ` · wake by ${fmtTime(r.wakeBy)}` : ''}`); }
    if (p.state === 'done') return A('Bedtime', 'Already in bed', `bedtime was ${fmtTime(p.bed.start)}`);
    if (p.state === 'nowake' || !p.next) return A('Next sleep', 'Not sure yet', 'Log his wake-up this morning and I can guess');
    const n = p.next, what = n.kind === 'bed' ? 'Bedtime' : 'Next nap';
    return A(what, `around ${fmtTime(n.start)}`, n.overdue ? `due now (${fmtDur(now - (n.start || now))} past the window)` : `in ${fmtDur(n.start - now)}`);
  }
  // awake / asleep for how long
  if (has(/\bhow long\b.*\b(awake|up|asleep|sleeping|napping|been down|out)\b|\bawake for\b|^(is|has) (he|she|\w+) (been )?(awake|asleep|napping|sleeping)\b/)) {
    if (running) return A(isNight(running) ? 'Asleep' : 'Napping', fmtDur(now - running.start), `since ${whenOf(running.start)}`);
    const done = sleepsOf(kid).filter(e => e.end).sort((a, b) => a.end - b.end), ls = done[done.length - 1];
    const lw = [...list].reverse().find(e => e.type === 'wake'); let aw = ls ? ls.end : null; if (lw && (!aw || lw.start > aw)) aw = lw.start;
    return aw ? A('Awake', fmtDur(now - aw), `since ${whenOf(aw)}`) : A('Awake', 'Not sure', 'No sleep or wake-up logged yet');
  }
  // last night's sleep
  if (has(/\b(how (much|long)|total)\b.*\b(sleep|slept)\b.*\blast night\b|\blast night\b.*\b(sleep|slept)\b/)) {
    const a = addDays(sod(now), -1) + 18 * H, b = sod(now) + 12 * H;
    const ns = sleepsOf(kid).filter(e => isNight(e) && (e.end || now) > a && e.start < b);
    if (!ns.length) return A('Last night', 'No night sleep logged', '');
    const ms = ns.reduce((x, e) => x + Math.min(e.end || now, b) - Math.max(e.start, a), 0);
    return A('Last night', fmtDur(ms), `${fmtTime(ns[0].start)} to ${ns[ns.length - 1].end ? fmtTime(ns[ns.length - 1].end) : 'now'}${ns.length > 1 ? ` · woke ${ns.length - 1}×` : ''}`);
  }
  // totals for the day
  if (has(/\bhow (much|many)\b|\btotal\b|\bso far\b|\bcount\b/)) {
    const T = dayTotals(kid, d0);
    if (has(/\bdiapers?\b|\bpoop|\bpee|\bwet\b|\bdirty\b|\bchanges?\b/)) {
      if (has(/\bpoop|\bdirty\b|\bmessy\b/) && !has(/\bwet\b|\bpee/)) return A(`Poops ${dayWord}`, String(T.dirty), `${T.diapers} diaper${T.diapers === 1 ? '' : 's'} total`);
      if (has(/\bpee|\bwet\b/) && !has(/\bpoop|\bdirty\b/)) return A(`Wet ${dayWord}`, String(T.wet), `${T.diapers} diaper${T.diapers === 1 ? '' : 's'} total`);
      return A(`Diapers ${dayWord}`, String(T.diapers), `${T.wet} wet · ${T.dirty} dirty`);
    }
    if (has(/\bnaps?\b/)) return A(`Naps ${dayWord}`, String(T.naps), T.napMs ? `${fmtDur(T.napMs)} of nap sleep` : '');
    if (has(/\b(sleep|slept)\b/)) return A(`Sleep ${dayWord}`, fmtDur(T.napMs + T.nightMs), `${fmtDur(T.napMs)} naps · ${fmtDur(T.nightMs)} night`);
    if (has(/\bpump/)) return A(`Pumped ${dayWord}`, vol(T.pumpOz, kid), `${T.pumps} session${T.pumps === 1 ? '' : 's'}`);
    if (has(/\bbaths?\b/)) return A(`Baths ${dayWord}`, String(T.baths), '');
    if (has(/\bbottles?\b/) && has(/\bhow many\b/)) return A(`Bottles ${dayWord}`, String(T.bottles), `${vol(T.milkOz, kid)} total`);
    if (has(/\bcal(orie)?s?\b/)) return A(`Calories ${dayWord}`, `${Math.round(T.totalCal)} cal`, `${Math.round(T.milkCal)} from milk · ${Math.round(T.foodCal)} from food`);
    if (has(/\b(eat|eaten|ate|drink|drank|drunk|oz|ml|formula|milk|bottles?|food|fed|feeds?|feedings?)\b/)) {
      const feeds = T.bottles + T.nurseN + list.filter(e => e.type === 'food' && e.start >= d0 && e.start < addDays(d0, 1)).length;
      if (has(/\bhow many\b/) && has(/\b(feeds?|feedings?|times)\b/)) return A(`Feeds ${dayWord}`, String(feeds), `${vol(T.milkOz, kid)} milk · ${Math.round(T.totalCal)} cal`);
      return A(`Eaten ${dayWord}`, vol(T.milkOz, kid), `${T.bottles} bottle${T.bottles === 1 ? '' : 's'}${T.foodCal ? ` + ${Math.round(T.foodCal)} cal food (≈${vol(T.eqOz, kid)} total)` : ''} · ${Math.round(T.totalCal)} cal`);
    }
  }
  // when was the last …
  const pick = [
    [/\b(poop|poops|pooped|dirty|bm)\b/, e => e.type === 'diaper' && (e.kind === 'dirty' || e.kind === 'both'), 'Last poop'],
    [/\b(pee|peed|wet)\b/, e => e.type === 'diaper' && (e.kind === 'wet' || e.kind === 'both'), 'Last wet diaper'],
    [/\b(diapers?|changed?|changes)\b/, e => e.type === 'diaper', 'Last diaper'],
    [/\b(bottles?|formula|milk|drink|drank)\b/, e => e.type === 'bottle', 'Last bottle'],
    [/\b(pouch|pouches|food|solids)\b/, e => e.type === 'food', 'Last food'],
    [/\b(nurse|nursed|nursing|breastfe\w*)\b/, e => e.type === 'nurse', 'Last nursing'],
    [/\b(eat|ate|eaten|fed|feed|feeding|meal|hungry)\b/, e => ['bottle', 'food', 'nurse'].includes(e.type), 'Last fed'],
    [/\b(pump|pumped|pumping)\b/, e => e.type === 'pump', 'Last pump'],
    [/\b(baths?|bathed)\b/, e => e.type === 'bath', 'Last bath'],
    [/\b(weigh|weighs|weight|length|growth)\b/, e => e.type === 'growth', 'Last weigh-in'],
    [/\bnaps?\b|\bnapped\b/, e => e.type === 'sleep' && !isNight(e), 'Last nap'],
    [/\b(sleep|slept|asleep)\b/, e => e.type === 'sleep', 'Last sleep'],
    [/\b(woke|wake|awake|get up|got up)\b/, null, 'Woke up'],
  ];
  for (const [re, fn, k] of pick) {
    if (!has(re)) continue;
    if (!fn) { // last wake-up
      if (running) return A('Sleeping now', fmtDur(now - running.start), `since ${whenOf(running.start)}`);
      const done = sleepsOf(kid).filter(e => e.end).sort((a, b) => a.end - b.end), ls = done[done.length - 1];
      const lw = [...list].reverse().find(e => e.type === 'wake'); let aw = ls ? ls.end : null; if (lw && (!aw || lw.start > aw)) aw = lw.start;
      return aw ? A(k, ago(aw), whenOf(aw)) : A(k, 'Not logged yet', '');
    }
    const e = [...list].reverse().find(x => fn(x) && x.start <= now + 5 * M);
    if (!e) return A(k, 'None logged yet', '');
    if (e.type === 'sleep' && !e.end) return A(isNight(e) ? 'Asleep now' : 'Napping now', fmtDur(now - e.start), `since ${whenOf(e.start)}`);
    if (e.type === 'nurse' && !e.end) return A('Nursing now', fmtDur(now - e.start), `started ${fmtTime(e.start)}`);
    const at = e.type === 'nurse' && e.end ? e.end : e.start;
    const detail = e.type === 'bath' || e.type === 'wake' ? '' : ' · ' + describe(e, kid);
    if (has(/\btoday\b/)) { // "has he pooped today?" → yes/no + how many
      const nT = list.filter(x => fn(x) && x.start >= sod(now) && x.start <= now + 5 * M).length;
      if (!nT) return A(k.replace('Last', 'No') + ' today', 'Not yet today', `last one ${whenOf(at)} (${ago(at)})`);
      return A(k, ago(at), `${whenOf(at)}${detail} · ${nT} today`);
    }
    return A(k, ago(at), `${whenOf(at)}${e.type === 'sleep' ? '–' + fmtTime(e.end) : ''}${detail}`);
  }
  return { msg: `I can answer things like “when did he eat last?”, “last bath?”, “how many diapers today?” or “when's his next nap?”` };
}

/* ---- screens ---- */
function vqChips(p) {
  if (!p) return '';
  if (p.msg) return `<span class="vqc warn">${esc(p.msg)}</span>`;
  if (p.answer) return `<span class="vqc vb">${esc(p.answer.k)}</span><span class="vqc">${esc(p.answer.big)}</span>`;
  const verb = { deleting: 'Delete', changing: 'Change', replacing: 'Replace', undoing: 'Undo' }[p.verb];
  const lbl = p.sure ? p.say : p.openEdit ? 'Edit ' + vqName(p.openEdit, curKid()) : (p.open === 'bottle' ? 'Bottle' : (TYPES[p.open] || {}).label || '');
  return `${verb ? `<span class="vqc vb${p.del ? ' del' : ''}">${verb}</span>` : ''}<span class="vqc">${esc(lbl)}</span>${p.t ? `<span class="vqc tm">${esc((sod(p.t) === sod(Date.now()) ? '' : fmtDay(sod(p.t)) + ' ') + fmtTime(p.t))}</span>` : ''}`;
}
function vqLive(text) {
  const said = $('#vqSaid'), ch = $('#vqChips'); if (!ch) return;
  if (said) said.innerHTML = esc(text);
  const kid = curKid(); let p = null; try { p = text ? vqParse(text, kid) : null; } catch (e) { }
  ch.innerHTML = vqChips(p);
}
// Chat commands: one box for typing or iPhone keyboard dictation (the Siri engine).
// Return/Go sends typing. Dictation drops in whole phrases at once, so when that happens
// it sends by itself ~1.8s after the words stop (a pause while typing never sends).
function vqType(msg, prefill) {
  openSheet(`<h2>Chat command</h2>
    ${msg ? `<p class="vq-msg">${esc(msg)}</p>` : ''}
    <div class="vq-in"><input id="vqIn" type="text" placeholder="Type, or tap 🎤 on the keyboard" autocomplete="off" autocapitalize="off" enterkeyhint="send" value="${esc(prefill || '')}"><button class="btn" data-act="vq-go">Send</button></div>
    <div class="vq-auto" id="vqAuto" hidden><i></i>Sending…</div>
    <div class="vq-chips" id="vqChips"></div>
    <div class="vq-ex">${VQ_EX.map(x => `<button class="chip" data-act="vq-ex" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div>`, { type: 'vq', from: 'more' });
  VQ.dict = false; VQ.prev = prefill || '';
  const i = $('#vqIn'); if (i) { i.focus(); if (prefill) vqLive(prefill); }
}
function vqVoice() {
  // this tap also lets the app talk back later (iPhone needs a tap before a page can speak)
  try { if (window.speechSynthesis && vqTalk() !== 'off') { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } } catch (e) { }
  vqType('', '');
}
// spot dictation (several words arriving at once), then send once it goes quiet
function vqAutoSend(v) {
  clearTimeout(VQ.sil); const a = $('#vqAuto'), prev = VQ.prev || ''; VQ.prev = v;
  if (v.length - prev.length >= 4 && /\S\s+\S/.test(v.slice(prev.length > 0 && v.startsWith(prev) ? prev.length : 0))) VQ.dict = true;
  if (!v.trim()) VQ.dict = false;
  if (!VQ.dict || !v.trim()) { if (a) a.hidden = true; return; }
  if (a) { a.hidden = false; a.classList.remove('go'); void a.offsetWidth; a.classList.add('go'); }
  VQ.sil = setTimeout(() => { const i = $('#vqIn'); if (i && SH && SH.type === 'vq' && !SH.done && i.value === v) { i.blur(); vqRun(v, true); } }, 1800);
}
function vqRun(text, byVoice) {
  text = String(text || '').trim(); if (!text) return; VQ.byVoice = !!byVoice;
  const kid = curKid(); let p = null; try { p = vqParse(text, kid); } catch (e) { console.error(e); }
  if (!p) { vqType(`Not sure what “${text}” was. Try “4.4 oz formula” or “wet diaper at 8:30”.`, text); return vqSay('Sorry, I didn’t get that.'); }
  if (p.msg) { vqType(p.msg, text); return vqSay(p.msg); }
  if (p.answer) {
    const a = p.answer;
    return openSheet(`<div class="vq vq-ok vq-ans">
      <div class="vq-k">${esc(a.k)}</div>
      <div class="vq-big">${esc(a.big)}</div>
      ${a.sub ? `<div class="vq-when">${esc(a.sub)}</div>` : ''}
      <div class="vq-heard">asked: “${esc(text)}”</div>
      <div class="actions"><button class="btn ghost" data-act="vq-voice">${VQ_IC.chat} Ask another</button><button class="btn" data-act="close-sheet">Done</button></div></div>`, { type: 'vq', done: 1, ans: 1 });
    return vqSay(a.speak || `${a.k}: ${a.big}. ${a.sub || ''}`);
  }
  if (p.openEdit) { ACT.edit({ dataset: { id: p.openEdit.id } }); vqSay(p.ask); return toast(p.ask); }
  if (!p.sure) {
    SHEETS[p.open](null);
    if (SH) { SH.from = 'more'; $('#sheetBack').hidden = false; }
    if (p.open === 'sleep' && p.t && $('#fMode')) ACT['sleep-mode']({ dataset: { v: 'past' } });
    if (p.t && $('#fTime')) setTime('fTime', p.t);
    if (p.milk && $('#fMilk')) { $$('#fMilk button').forEach(b => b.classList.toggle('on', b.dataset.v === p.milk)); updBottle(); }
    vqSay(p.ask); return toast(p.ask);
  }
  const res = p.apply(); VQ.last = res.undo ? { ...res, say: p.say, at: Date.now() } : null;
  const when = p.when ? p.when : p.t ? (sod(p.t) === sod(Date.now()) ? 'Today' : fmtDay(sod(p.t))) + ' at ' + fmtTime(p.t) : '';
  const verb = p.verb || 'adding', ms = p.del ? 5000 : 3200;
  const btns = [res.undo ? `<button class="btn ghost" data-act="vq-undo">${res.multi ? 'Undo all' : 'Undo'}</button>` : '', res.rec && !res.multi ? '<button class="btn ghost" data-act="vq-edit">Edit</button>' : ''].join('');
  openSheet(`<div class="vq vq-ok${p.del ? ' vq-del' : ''}">
    <div class="vq-check">${p.del ? VQ_IC.del : VQ_IC.ok}</div>
    <div class="vq-k">OK, ${verb}</div>
    <div class="vq-what${p.del ? ' strike' : ''}">${esc(p.say)}</div>
    ${when ? `<div class="vq-when">${esc(when)}</div>` : ''}
    ${p.was ? `<div class="vq-was">was: ${esc(p.was)}</div>` : ''}
    <div class="vq-heard">heard: “${esc(text)}”</div>
    <div class="vq-bar"><i style="animation-duration:${ms}ms"></i></div>
    ${btns ? `<div class="actions">${btns}</div>` : ''}</div>`, { type: 'vq', done: 1 });
  if (vqTalk() === 'all') vqSay(`${verb[0].toUpperCase() + verb.slice(1)} ${p.say}${when ? ', ' + when : ''}`);
  // auto-close, but let the voice finish its sentence first
  const close = () => { if (!SH || !SH.done) return; if (window.speechSynthesis && speechSynthesis.speaking) VQ.timer = setTimeout(close, 400); else closeSheet(); };
  VQ.timer = setTimeout(close, ms);
}

/* ---------------- actions ---------------- */
const ACT = {
  ins(el) { S.ins = el.dataset.v; LS.set('ins', S.ins); render(); },
  tab(el) { if (el.dataset.ins) { S.ins = el.dataset.ins; LS.set('ins', S.ins); } S.tab = el.dataset.tab; LS.set('tab', S.tab); if (S.tab === 'insights' && !el.dataset.ins) S.ins = 'trends'; if (S.tab === 'history') { S.histDay = sod(Date.now()); S.calMonth = null; } render(); window.scrollTo(0, 0); },
  dock(el) {
    const k = el.dataset.k, from = SH && SH.menu;
    if (k === 'more') return SHEETS.more();
    ACT._feed(k);
    if (from && SH) { SH.from = from; $('#sheetBack').hidden = false; }
  },
  _feed(k) {
    const kid = curKid(), list = evs(kid.id);
    if (k !== 'feed') return SHEETS[k](null);
    // Feed opens whichever kind of feed was used last (a running nurse feed wins).
    if (list.find(e => e.type === 'nurse' && !e.end)) return SHEETS.nurse(null);
    const lf = [...list].reverse().find(e => ['nurse', 'bottle', 'food'].includes(e.type));
    SHEETS[lf ? lf.type : 'bottle'](null);
  },
  'feed-switch'(el) { const t = el.dataset.type; if (SH && SH.type === t) return; if (SH && SH.live && SH.rec && !SH.rec.end) return toast('Finish or discard the nursing feed first'); const from = SH && SH.from; SHEETS[t](null); if (from && SH) { SH.from = from; $('#sheetBack').hidden = false; } },
  play() { if (window.SproutPlay) SproutPlay.open(); else toast('Play mode is still loading, try again'); },
  'go-settings'() { S.tab = 'settings'; LS.set('tab', S.tab); render(); },
  add(el) {
    const ty = el.dataset.type, from = SH && (SH.menu || SH.from);
    if (el.dataset.past && ty === 'nurse') SHEETS.nurseManual();
    else if (el.dataset.past && ty === 'sleep') { SHEETS.sleep(null, true); ACT['sleep-mode']({ dataset: { v: 'past' } }); }
    else SHEETS[ty](null);
    if (from && SH) { SH.from = from; $('#sheetBack').hidden = false; }
  },
  'sheet-back'() { const f = SH && SH.from; if (f && SH.live && SH.rec && !SH.rec.end) return toast('Finish or discard the nursing feed first'); f ? SHEETS[f]() : closeSheet(); },
  'add-past'() { S.addBase = S.histDay < sod(Date.now()) ? S.histDay : null; SHEETS.pick(); },
  'quick-bottle'(el) {
    const r = SH.rec, t = fromInput($('#fTime').value); r.start = isNaN(t) ? baseNow() : t;
    r.oz = +el.dataset.oz; r.milk = el.dataset.milk; Store.save(r); closeSheet(); toast(`🍼 Logged ${vol(r.oz, curKid())} ${milkName(r.milk).toLowerCase()}`);
  },
  'quick-meal'(el) {
    const m = SH.meals[+el.dataset.i], r = SH.rec, t = fromInput($('#fTime').value); r.start = isNaN(t) ? baseNow() : t;
    r.items = m.items.map(x => ({ ...x }));
    r.items.forEach(i => { const f = i.food && Store.recs.get(i.food); if (f) { f.uses = (f.uses || 0) + 1; Store.save(f); } });
    Store.save(r); closeSheet(); toast(`🥣 Logged ${Math.round(calOf(r, curKid()))} cal`);
  },
  cal(el) { const d = new Date(S.calMonth || sod(Date.now())); d.setDate(1); d.setMonth(d.getMonth() + +el.dataset.d); S.calMonth = d.getTime(); if (SH && SH.cal) $('#sheetBody').innerHTML = `<h2>Pick a day</h2>${calendarCard(curKid())}`; else render(); },
  'cal-day'(el) { S.histDay = +el.dataset.d; S.calMonth = null; if (sheetOpen()) closeSheet(); else render(); },
  'open-cal'() { S.calMonth = null; openSheet(`<h2>Pick a day</h2>${calendarCard(curKid())}`, { light: 1, cal: 1 }); },
  'day-today'() { S.histDay = sod(Date.now()); render(); },
  edit(el) { const r = Store.recs.get(el.dataset.id); if (r) SHEETS[r.type]({ ...r, segs: r.segs ? r.segs.map(s => ({ ...s })) : undefined, items: r.items ? r.items.map(i => ({ ...i })) : undefined }); },
  'close-sheet'() { closeSheet(); },
  'vq-voice'() { vqVoice(); },
  'vq-type'() { vqType('', ''); },
  'vq-go'() { const i = $('#vqIn'); if (i) { clearTimeout(VQ.sil); i.blur(); vqRun(i.value, !!VQ.dict); } },
  'vq-ex'(el) { const i = $('#vqIn'); if (i) { clearTimeout(VQ.sil); VQ.dict = false; i.value = VQ.prev = el.dataset.v; vqLive(i.value); const a = $('#vqAuto'); if (a) a.hidden = true; i.focus(); } },
  'vq-undo'() { const l = VQ.last; VQ.last = null; closeSheet(); if (l && l.undo) { l.undo(); toast('Undone'); } },
  'vq-edit'() { const l = VQ.last; if (!l || !l.rec) return closeSheet(); ACT.edit({ dataset: { id: l.rec.id } }); },
  undo() { const f = UNDO; UNDO = null; $('#toast').hidden = true; if (f) f(); },
  'save-sheet'() { saveSheet(); },
  'del-rec'() { if (!confirm('Delete this entry?')) return; const r = Store.recs.get(SH.rec.id); if (r) Store.remove(r); closeSheet(); toast('Deleted'); },
  'end-sleep'(el) { const r = Store.recs.get(el.dataset.id); if (!r) return; r.end = Date.now(); Store.save(r); toast(`Slept ${fmtDur(r.end - r.start)}`); },
  oz(el) { const i = $('#fOz'); i.value = fmtAmt(Math.max(0, round1((parseFloat(i.value) || 0) + parseFloat(el.dataset.d)))); updBottle(); },
  'oz-set'(el) { $('#fOz').value = el.dataset.v; updBottle(); },
  'show-gmore'(el) { el.hidden = true; $('#gMore').hidden = false; },
  'show-other'(el) { const w = $('#otherWrap'), open = w.hidden; w.hidden = !open; el.classList.toggle('open', open); if (open) foodSearch($('#fSearch').value); },
  fcat(el) { $$('#fCat button').forEach(b => b.classList.toggle('on', b === el)); const sr = $('#fSearch'); sr.value = ''; foodSearch(''); },
  'show-note'(el) { el.hidden = true; $('#noteWrap').hidden = false; $('#fNote').focus(); },
  unit(el) {
    const kid = curKid(), u = el.dataset.v; if (unitName(kid) === u || !SH || SH.type !== 'bottle') return;
    const oz = fromUnit(parseFloat($('#fOz').value) || 0, kid), start = fromInput($('#fTime').value), milk = $('#fMilk .on').dataset.v, note = ($('#fNote') || {}).value, rec = SH.rec, from = SH.from;
    kid.unit = u; Store.save(kid);
    if (rec.updated) { SHEETS.bottle({ ...rec, oz, start, milk }); } else SHEETS.bottle(null, { oz, milk, start });
    if (note) { $('#fNote').value = note; $('.addnote').hidden = true; $('#noteWrap').hidden = false; }
    if (from) { SH.from = from; $('#sheetBack').hidden = false; }
  },
  tcal(el) {
    const id = el.closest('.tpick').dataset.for, cal = $(`.tcal[data-for="${id}"]`);
    if (!cal.hidden) { cal.hidden = true; return; }
    const sel = sod(fromInput($('#' + id).value)); cal.dataset.m = sel; cal.innerHTML = miniCal(id, sel, sel); cal.hidden = false;
  },
  tcalm(el) {
    const cal = el.closest('.tcal'), d = new Date(+cal.dataset.m); d.setDate(1); d.setMonth(d.getMonth() + +el.dataset.d);
    cal.dataset.m = d.getTime(); cal.innerHTML = miniCal(cal.dataset.for, sod(fromInput($('#' + cal.dataset.for).value)), d.getTime());
  },
  tcalpick(el) {
    const cal = el.closest('.tcal'), id = cal.dataset.for, cur = new Date(fromInput($('#' + id).value)), d = new Date(+el.dataset.d);
    d.setHours(cur.getHours(), cur.getMinutes(), 0, 0); setTime(id, d.getTime()); cal.hidden = true;
  },
  tstep(el) {
    const box = el.closest('.tpick'), id = box.dataset.for, cur = fromInput($('#' + id).value);
    const nd = Math.min(addDays(sod(cur), +el.dataset.d), sod(Date.now())), d = new Date(nd), c = new Date(cur);
    d.setHours(c.getHours(), c.getMinutes(), 0, 0); setTime(id, d.getTime());
  },
  tday(el) { $$('button', el.parentNode).forEach(b => b.classList.toggle('on', b === el)); tpickSync(el.closest('.tpick')); },
  seg(el) { $$('button', el.parentNode).forEach(b => b.classList.toggle('on', b === el)); if (SH && SH.type === 'bottle') updBottle();
    if (SH && SH.type === 'sleep' && el.parentNode.id === 'fNight') { SH.nightTouched = true; const hint = $('#fNightHint'); if (hint) hint.hidden = true; } },
  kind(el) { $$('#fKind .bigbtn').forEach(b => b.classList.toggle('on', b === el)); $('#fPoo').hidden = !['dirty', 'both'].includes(el.dataset.v); },
  pick(el) { const on = el.classList.contains('on'); $$('.chip', el.parentNode).forEach(b => b.classList.remove('on')); if (!on) el.classList.add('on'); },
  'sleep-mode'(el) {
    if (!$('#fMode')) return;
    SH.mode = el.dataset.v; $$('#fMode button').forEach(b => b.classList.toggle('on', b.dataset.v === el.dataset.v));
    const past = el.dataset.v === 'past'; $('#fEndWrap').hidden = !past;
    if (!past) { setTime('fTime', Date.now()); SH.t0 = $('#fTime').value; }
    if (past) { const run = sleepsOf(curKid()).find(e => !e.end), b = run ? Math.min(baseNow(), run.start) : baseNow(); setTime('fTime', b - H); setTime('fEnd', b); }
    sleepAutoNight();
    $('#fSleepSave').textContent = past ? 'Save' : 'Start sleep';
  },
  'food-tap'(el) { const f = Store.recs.get(el.dataset.id); const it = SH.items.find(i => i.food === f.id); if (it) it.qty++; else SH.items.push({ food: f.id, name: f.name, cal: f.cal, qty: 1 }); updFood(); },
  'food-q'(el) { const it = SH.items[+el.dataset.ix]; it.qty = rq(it.qty + +el.dataset.d); if (it.qty <= 0) SH.items.splice(+el.dataset.ix, 1); updFood(); },
  'food-new'() {
    const name = $('#fNewName').value.trim(), cal = parseFloat($('#fNewCal').value);
    if (!name || isNaN(cal)) return toast('Enter a name and calories');
    let fid = null;
    if ($('#fNewSave').checked) { const f = { id: uid(), t: 'food', name, cal, uses: 0 }; Store.save(f); fid = f.id; }
    SH.items.push({ food: fid, name, cal, qty: 1 }); $('#fNewName').value = ''; $('#fNewCal').value = ''; updFood();
  },
  'food-edit'(el) {
    const f = el.dataset.id ? Store.recs.get(el.dataset.id) : { id: uid(), t: 'food', name: '', cal: '', uses: 0 };
    openSheet(`<h2>${tileI('food', 'pop')} ${el.dataset.id ? 'Edit food' : 'Add a food'}</h2>
      <div class="wcard"><div class="wc-h">Name</div><input id="feName" value="${esc(f.name)}" placeholder="e.g. Apple mango pouch" style="margin-bottom:12px">
      <div class="wc-h">Calories per serving</div><input id="feCal" type="number" inputmode="numeric" value="${f.cal}" placeholder="e.g. 80" style="margin-bottom:14px"></div>
      <div class="actions">${el.dataset.id ? `<button class="btn danger" data-act="food-del" data-id="${f.id}">Remove</button>` : `<button class="btn ghost" data-act="close-sheet">Cancel</button>`}<button class="btn" data-act="food-save">Save</button></div>`, { food: f });
  },
  'wipe-logs'() {
    const ev = [...Store.recs.values()].filter(r => r.t === 'event' && !r.deleted);
    if (!ev.length) return toast('No logs to clear');
    if (!confirm(`Delete all ${ev.length} logged entries? This can't be undone.`)) return;
    if (!confirm('Are you sure? Everything logged will be gone on both phones.')) return;
    const now = Date.now(); ev.forEach(r => { r.deleted = true; r.updated = now; Sync.queue.add(r.id); });
    Store.persist(ev); Sync.saveQ(); invalidate(); Sync.soon(); render(); toast(`Cleared ${ev.length} entries`);
  },
  'food-save'() {
    const f = SH.food, name = $('#feName').value.trim(), cal = parseFloat($('#feCal').value);
    if (!name || isNaN(cal)) return toast('Enter a name and calories');
    f.name = name; f.cal = cal; Store.save(f); closeSheet(); toast('Saved ✓');
  },
  'food-del'(el) { const f = Store.recs.get(el.dataset.id); if (f && confirm(`Remove ${f.name} from your foods?`)) { Store.remove(f); if (sheetOpen()) closeSheet(); } },
  'nurse-side'(el) {
    const side = el.dataset.v, now = Date.now(); let r = SH.rec;
    if (!r) { r = newEvent('nurse', { start: now, end: null, segs: [] }); SH.rec = r; }
    const open = r.segs.find(s => !s.end);
    if (open) open.end = now;
    if (!open || open.side !== side) r.segs.push({ side, start: now, end: null });
    Store.save(r); updNurse();
  },
  'nurse-finish'() {
    const r = SH.rec; if (!r) return closeSheet();
    const now = Date.now(); r.segs.forEach(s => { if (!s.end) s.end = now; }); r.end = now;
    Store.save(r); closeSheet(); toast(`Nursed ${fmtDur(nurseMs(r))}`);
  },
  'nurse-discard'() { const r = SH.rec; if (r && r.updated) { if (!confirm('Discard this feed?')) return; Store.remove(Store.recs.get(r.id)); } closeSheet(); },
  'nurse-manual'() { SHEETS.nurseManual(); },
  day(el) { S.histDay = addDays(S.histDay, +el.dataset.d); if (S.histDay > sod(Date.now())) S.histDay = sod(Date.now()); render(); },
  trend(el) { S.trend = +el.dataset.n; render(); },
  'trend-custom'() { const t = sod(Date.now()); openSheet('', { light: 1, rcal: 1, a: S.tFrom || null, b: S.tTo || null, m: S.tTo || t }); $('#sheetBody').innerHTML = rangeCal(); },
  rcal(el) { const d = new Date(SH.m); d.setDate(1); d.setMonth(d.getMonth() + +el.dataset.d); SH.m = d.getTime(); $('#sheetBody').innerHTML = rangeCal(); },
  'rcal-day'(el) {
    const k = +el.dataset.d;
    if (!SH.a || SH.b) { SH.a = k; SH.b = null; }
    else if (k < SH.a) { SH.b = SH.a; SH.a = k; } else SH.b = k;
    $('#sheetBody').innerHTML = rangeCal();
  },
  'rcal-go'() { if (!SH.a) return; S.tFrom = SH.a; S.tTo = SH.b || SH.a; S.trend = 'custom'; closeSheet(); window.scrollTo(0, 0); },
  plan(el) { const k = curKid(); k.napPlan = el.dataset.plan === 'auto' ? 'auto' : +el.dataset.plan; Store.save(k); },
  'goal-on'(el) { const k = curKid(), on = el.dataset.v === '1', g = goalOf(k); if (g.on === on) return; k.goal = { ...g, on, since: on ? addDays(sod(Date.now()), 1) : g.since }; Store.save(k); },
  'goal-step'(el) {
    const k = curKid(), g = goalOf(k), f = el.dataset.k, [lo, hi] = { up: [300, 600], nap: [780, 1110], bed: [1080, 1380] }[f];
    k.goal = { ...g, [f]: clamp(g[f] + +el.dataset.d, lo, hi) }; Store.save(k);
  },
  theme(el) { LS.set('look', el.dataset.v); render(); },
  talk(el) { const v = el.dataset.v; LS.set('talk', v); render(); if (v !== 'off') vqSay(v === 'all' ? 'Okay. I’ll answer questions and confirm what you log.' : 'Okay. I’ll read answers out loud.', true); else try { speechSynthesis.cancel(); } catch (e) { } },
  'kid-menu'() {
    const ks = kids(); if (ks.length < 2) return;
    openSheet(`<h2>Switch child</h2><div class="list">${ks.map(k => `<button class="item" data-act="kid-pick" data-id="${k.id}"><span class="ic" style="background:var(--soft)">${esc(k.emoji || '👶')}</span><div class="tx"><b>${esc(k.name)}</b><span>${ageText(k)}</span></div>${k.id === S.kid ? '<div class="tm">✓</div>' : ''}</button>`).join('')}</div>`, { light: 1 });
  },
  'kid-pick'(el) { S.kid = el.dataset.id; LS.set('kid', S.kid); closeSheet(); },
  'kid-edit'(el) {
    const k = el.dataset.id ? { ...Store.recs.get(el.dataset.id) } : { id: uid(), t: 'kid', name: '', birth: toInput(Date.now()).slice(0, 10), emoji: '👶', created: Date.now(), cal: { breast: 20, formula: 20 }, napPlan: 'auto' };
    const emojis = ['👶', '🧒', '👧', '👦', '🐻', '🦊', '🐣', '🌟'];
    openSheet(`<h2>${el.dataset.id ? 'Edit' : 'Add'} child</h2>
      <div class="field"><label>Name</label><input id="kName" value="${esc(k.name)}"></div>
      <div class="field"><label>Birthday</label><input id="kBirth" type="date" value="${k.birth}"></div>
      <div class="field"><label>Icon</label><div class="chips" id="kEmoji">${emojis.map(e => `<button class="chip ${k.emoji === e ? 'on' : ''}" data-act="pick" data-v="${e}">${e}</button>`).join('')}</div></div>
      <div class="field"><label>Bottle amounts in</label><div class="seg" id="kUnit"><button class="${k.unit !== 'ml' ? 'on' : ''}" data-act="seg" data-v="oz">Ounces (oz)</button><button class="${k.unit === 'ml' ? 'on' : ''}" data-act="seg" data-v="ml">Milliliters (ml)</button></div></div>
      <div class="row"><div class="field" style="flex:1"><label>Breast milk cal/oz</label><input id="kCalB" type="number" inputmode="decimal" value="${(k.cal || {}).breast || 20}"></div><div class="field" style="flex:1"><label>Formula cal/oz</label><input id="kCalF" type="number" inputmode="decimal" value="${(k.cal || {}).formula || 20}"></div></div>
      <p class="note">Standard formula and breast milk are about 20 cal/oz. Check your formula can; some are 22–24. Food converts to a milk amount using the breast milk number. (1 oz ≈ 30 ml)</p>
      <div class="actions"><button class="btn ghost" data-act="close-sheet">Cancel</button><button class="btn" data-act="kid-save">Save</button></div>`, { kid: k, light: 1 });
  },
  'kid-save'() {
    const k = SH.kid; k.name = $('#kName').value.trim(); k.birth = $('#kBirth').value;
    if (!k.name || !k.birth) return toast('Name and birthday please');
    const e = $('#kEmoji .on'); k.emoji = e ? e.dataset.v : '👶';
    k.unit = $('#kUnit .on').dataset.v; k.cal = { breast: parseFloat($('#kCalB').value) || 20, formula: parseFloat($('#kCalF').value) || 20 };
    Store.save(k); S.kid = k.id; LS.set('kid', k.id); closeSheet();
  },
  'welcome-add'() {
    const name = $('#wName').value.trim(), birth = $('#wBirth').value; if (!name || !birth) return toast('Name and birthday please');
    const k = { id: uid(), t: 'kid', name, birth, emoji: '👶', created: Date.now(), cal: { breast: 20, formula: 20 }, napPlan: 'auto' };
    Store.save(k); S.kid = k.id; LS.set('kid', k.id);
    if (!foods().length) Store.save({ id: uid(), t: 'food', name: 'Pouch', cal: 100, uses: 1 });
    S.tab = 'today'; render();
  },
  'sync-sheet'() {
    const c = Sync.cfg;
    openSheet(`<h2>🔄 Sync between phones</h2>
      <p class="small muted">Use the same private repo and token on every phone. SETUP.md in the app's repo shows how to make them.</p>
      <div class="field"><label>Private data repo</label><input id="sRepo" value="${esc(c.ghRepo || 'tylerhinton65-source/baby-data')}" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
      <div class="field"><label>Family code</label><input id="sFam" value="${esc(famCode(c.ghFamily))}" placeholder="${HOME_FAMILY}" autocapitalize="off" autocorrect="off" spellcheck="false"><p class="small muted" style="margin:6px 0 0">Each family gets its own code (usually your last name) so their kids stay separate. <b>${HOME_FAMILY}</b> is Tyler &amp; Lauren — other families, change it to yours.</p></div>
      <div class="field"><label>Access token</label><input id="sTok" type="password" value="${esc(c.ghToken || '')}" placeholder="github_pat_…" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn sm ghost" type="button" style="margin-top:8px" onclick="var t=document.getElementById('sTok').value;if(!t)return;navigator.clipboard.writeText(t).then(function(){toast('Token copied')},function(){toast('Couldn\\'t copy')})">Copy token</button></div>
      <div class="actions"><button class="btn ghost" data-act="close-sheet">Cancel</button><button class="btn" data-act="sync-connect">Connect</button></div>`, { light: 1 });
  },
  async 'sync-connect'(el) {
    el.textContent = 'Connecting…'; el.disabled = true;
    try {
      const repo = $('#sRepo').value.trim(), tok = $('#sTok').value.trim(), fam = $('#sFam').value.trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '')) || !tok) throw new Error('Enter the repo as owner/name, plus the token');
      await GHS.connect(repo, tok, fam);
      closeSheet(); toast('Connected! Syncing…'); await Sync.run(); toast(Sync.err || 'Synced ✓'); render();
    } catch (e) { el.textContent = 'Connect'; el.disabled = false; toast(e.message); }
  },
  async 'check-update'(el) {
    el.textContent = 'Checking…'; el.disabled = true;
    const latest = await latestVersion();
    if (latest && latest === APP_VERSION) { toast(`You're up to date (v${APP_VERSION})`); el.textContent = 'Check for updates'; el.disabled = false; return; }
    toast(latest ? `Updating to v${latest}…` : 'Reloading…'); await forceUpdate();
  },
  'do-update'() { toast('Updating…'); forceUpdate(); },
  async 'sync-now'() { await Sync.run(); toast(Sync.err || 'Synced ✓'); },
  'sign-out'() { if (confirm('Disconnect sync on this phone? Your data stays on the phone.')) Sync.signOut(); },
  async export() {
    const data = JSON.stringify({ app: 'baby-tracker', version: APP_VERSION, exported: new Date().toISOString(), records: [...Store.recs.values()] });
    const name = `baby-tracker-${toInput(Date.now()).slice(0, 10)}.json`;
    try { const f = new File([data], name, { type: 'application/json' }); if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f] }); return; } } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = name; a.click();
  },
};
const CHANGE = {
  ttime(el) { tpickSync(el.closest('.tpick')); },
  'set-by'(el) { Sync.cfg.by = el.value.trim(); Sync.saveCfg(); },
  import(el) {
    const f = el.files[0]; if (!f) return;
    f.text().then(txt => {
      const j = JSON.parse(txt); if (!j.records) throw new Error('Not a Sprout backup');
      if (!confirm(`Import ${j.records.length} records? Newer versions of the same entries win.`)) return;
      const inc = j.records.filter(r => { const l = Store.recs.get(r.id); return !l || (r.updated || 0) > (l.updated || 0); });
      Store.merge(inc); inc.forEach(r => Sync.queue.add(r.id)); Sync.saveQ(); Sync.soon(); render(); toast(`Imported ${inc.length}`);
    }).catch(e => toast(e.message));
  }
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled || el._noclick) return;
  const fn = ACT[el.dataset.act]; if (fn) { e.preventDefault(); fn(el, e); }
});
document.addEventListener('change', e => { if (e.target.classList.contains('fqin') && SH) { const ix = +e.target.dataset.ix, v = parseFloat(e.target.value); if (v > 0) e.target.value = rq(v); else { SH.items.splice(ix, 1); updFood(); } return; }
 const el = e.target.closest('[data-change]'); if (el && CHANGE[el.dataset.change]) CHANGE[el.dataset.change](el); });
// Tapping the amount box selects it, so typing starts a fresh number instead of adding to 4.0
document.addEventListener('focusin', e => { if (e.target.id === 'fOz') { const i = e.target; setTimeout(() => { try { i.setSelectionRange(0, i.value.length); } catch (_) {} }, 0); } });
document.addEventListener('input', e => { if (e.target.classList.contains('fqin')) { const it = SH && SH.items[+e.target.dataset.ix], v = parseFloat(e.target.value); if (it && v > 0) { it.qty = rq(v); updFoodLive(); } return; }
  if (e.target.id === 'vqIn') { vqLive(e.target.value); vqAutoSend(e.target.value); }
  if (e.target.id === 'fOz') { ozAutoDecimal(e.target); updBottle(); }
  if (e.target.id === 'fSearch') foodSearch(e.target.value); if (e.target.classList.contains('ttime')) tpickSync(e.target.closest('.tpick')); });

document.addEventListener('keydown', e => { if (e.target.id === 'vqIn' && e.key === 'Enter') { e.preventDefault(); ACT['vq-go'](); } });

// Drag the sheet down (from its top, or anywhere when scrolled to the top) to close it.
(function sheetSwipe() {
  const sh = $('.sheet'); let y0 = null, dy = 0, drag = false;
  sh.addEventListener('touchstart', e => { if (e.touches.length !== 1 || e.target.closest('input,textarea,select')) { y0 = null; return; } y0 = e.touches[0].clientY; dy = 0; drag = false; }, { passive: true });
  sh.addEventListener('touchmove', e => {
    if (y0 == null) return; dy = e.touches[0].clientY - y0;
    if (!drag) { if (dy > 8 && (sh.scrollTop <= 0 || e.target.closest('.sheet-head'))) drag = true; else if (dy < -4 || sh.scrollTop > 0) { y0 = null; return; } }
    if (drag) { e.preventDefault(); sh.style.transition = 'none'; sh.style.transform = `translateY(${Math.max(0, dy)}px)`; }
  }, { passive: false });
  const end = () => {
    if (y0 == null) return; y0 = null; if (!drag) return; drag = false;
    sh.style.transition = 'transform .2s ease-out';
    if (dy > 90) { sh.style.transform = 'translateY(100%)'; setTimeout(() => { closeSheet(); sh.style.transition = ''; sh.style.transform = ''; }, 180); }
    else { sh.style.transform = ''; setTimeout(() => sh.style.transition = '', 200); }
  };
  sh.addEventListener('touchend', end); sh.addEventListener('touchcancel', end);
})();

// Recent list: swipe left = delete (with Undo), swipe right = log the same thing again now.
const REPEATABLE = ['bottle', 'food', 'diaper', 'pump', 'bath'];
function repeatRec(id) {
  const r = Store.recs.get(id); if (!r) return;
  if (!REPEATABLE.includes(r.type)) return toast('Use + Add for ' + TYPES[r.type].label.toLowerCase());
  const c = JSON.parse(JSON.stringify(r)); c.id = uid(); c.start = Date.now(); delete c.updated; delete c.by; delete c.note; delete c.end;
  Store.save(c); toast(`Logged ${TYPES[r.type].label.toLowerCase()} again`, () => Store.remove(Store.recs.get(c.id)));
}
function deleteRec(id) {
  const r = Store.recs.get(id); if (!r) return;
  Store.remove(r); toast(`Deleted ${TYPES[r.type].label.toLowerCase()}`, () => { const x = Store.recs.get(id); if (x) { x.deleted = false; Store.save(x); } });
}
(function listSwipe() {
  let it = null, lab = null, x0 = 0, y0 = 0, dx = 0, mode = null;
  const cleanup = () => { if (lab) { lab.remove(); lab = null; } };
  document.addEventListener('touchstart', e => {
    const el = e.target.closest('[data-swipe] .item'); if (!el || e.touches.length !== 1) { it = null; return; }
    it = el; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; mode = null;
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!it) return; const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
    if (!mode) {
      if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.4) {
        mode = 'x'; cleanup(); lab = document.createElement('div'); lab.className = 'swl';
        lab.style.top = it.offsetTop + 'px'; lab.style.height = it.offsetHeight + 'px';
        lab.innerHTML = '<span class="l">↻ Log again</span><span class="r">Delete 🗑</span>';
        it.parentNode.insertBefore(lab, it); it.classList.add('swiping');
      } else if (Math.abs(my) > 10) { it = null; return; }
    }
    if (mode !== 'x') return; e.preventDefault(); dx = mx;
    it.style.transition = 'none'; it.style.transform = `translateX(${dx}px)`;
    lab.dataset.side = dx > 0 ? 'repeat' : 'delete'; lab.classList.toggle('armed', Math.abs(dx) > 90);
  }, { passive: false });
  document.addEventListener('touchend', () => {
    if (!it || mode !== 'x') { it = null; return; }
    const el = it, id = el.dataset.id, go = Math.abs(dx) > 90, d = dx; it = null;
    el.style.transition = 'transform .2s ease-out'; el.style.transform = go && d < 0 ? 'translateX(-110%)' : '';
    el._noclick = true; setTimeout(() => { el._noclick = false; }, 300);
    setTimeout(() => { cleanup(); el.classList.remove('swiping'); if (go) d > 0 ? repeatRec(id) : deleteRec(id); }, 200);
  });
})();

// Pull down on the home screen to refresh (sync + redraw).
(function pullRefresh() {
  const sp = document.createElement('div'); sp.id = 'ptr'; sp.innerHTML = '<i></i>'; document.body.appendChild(sp);
  let y0 = null, dy = 0, busy = false;
  document.addEventListener('touchstart', e => { y0 = (!busy && S.tab === 'today' && !sheetOpen() && window.scrollY <= 0 && !e.target.closest('[data-swipe] .item.swiping')) ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (y0 == null) return; dy = e.touches[0].clientY - y0;
    if (dy <= 0 || window.scrollY > 0) { sp.style.transform = ''; sp.classList.remove('show'); return; }
    const p = Math.min(dy, 120); sp.classList.add('show'); sp.style.transform = `translate(-50%, ${p * .7}px) rotate(${p * 3}deg)`; sp.classList.toggle('ready', dy > 75);
  }, { passive: true });
  document.addEventListener('touchend', async () => {
    if (y0 == null) return; y0 = null;
    if (dy > 75) {
      busy = true; sp.classList.add('spin'); sp.style.transform = 'translate(-50%, 56px)';
      const t0 = Date.now(); try { await Sync.run(); } catch { } render();
      await new Promise(r => setTimeout(r, Math.max(0, 700 - (Date.now() - t0))));
      sp.classList.remove('spin', 'ready', 'show'); sp.style.transform = ''; busy = false;
    } else { sp.classList.remove('show', 'ready'); sp.style.transform = ''; }
  });
})();

/* ---------------- ticking, theme, sync dot ---------------- */
function tick() {
  const now = Date.now();
  $$('[data-since]').forEach(el => el.textContent = fmtDur(now - +el.dataset.since));
  $$('[data-until]').forEach(el => el.textContent = fmtDur(+el.dataset.until - now));
  $$('[data-nurse]').forEach(el => { const r = Store.recs.get(el.dataset.nurse); if (r) el.textContent = fmtClock(nurseMs(r)); });
  if (SH && SH.live && SH.rec) $$('[data-nside]').forEach(el => el.textContent = fmtClock(el.dataset.nside === 'T' ? nurseMs(SH.rec) : nurseMs(SH.rec, el.dataset.nside)));
}
// "simple" follows the phone's light/dark setting; "fun" is the UNO look.
// "day" = light lavender with the purple tab bar (default from v2.2).
function themePref() {
  if (!LS.get('lookV22')) { LS.set('lookV22', 1); LS.set('look', 'day'); }
  if (!LS.get('lookV216')) { LS.set('lookV216', 1); if (LS.get('look', 'day') === 'day') LS.set('look', 'auto'); }
  const l = LS.get('look', 'auto'); return ['day', 'night', 'auto'].includes(l) ? l : 'auto';
}
// Auto: 3am mode from 11 PM until 5 AM, Day the rest of the time
const isNightHours = () => { const h = new Date().getHours(); return h >= 23 || h < 5; };
function applyTheme() {
  const p = themePref(), t = p === 'auto' ? (isNightHours() ? 'night' : 'day') : p;
  const th = t === 'night' ? 'dark' : 'light';
  document.documentElement.dataset.theme = th; document.documentElement.dataset.look = t;
  $$('meta[name=theme-color]').forEach(m => m.setAttribute('content', (t === 'night' ? '#0e0a08' : '#1c1446')));
}
function renderSyncDot() {
  const el = $('#syncDot'); if (!el) return;
  el.className = 'sync-dot ' + (!Sync.ready ? '' : Sync.err ? 'err' : Sync.queue.size ? 'pending' : 'ok') + (Sync.busy ? ' busy' : '');
  el.innerHTML = svgI('settings', true) + '<i></i>';
}

/* ---------------- updates ---------------- */
async function latestVersion() { try { const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' }); return r.ok ? (await r.json()).version : null; } catch { return null; } }
// Let the new service worker finish installing BEFORE reloading (reloading mid-swap could hang on a white page).
async function forceUpdate() {
  try {
    const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.update();
      const sw = reg.installing || reg.waiting;
      if (sw) await Promise.race([new Promise(res => { if (sw.state === 'activated') return res(); sw.addEventListener('statechange', () => sw.state === 'activated' && res()); }), new Promise(res => setTimeout(res, 5000))]);
    }
  } catch { }
  location.replace(location.pathname + '?u=' + Date.now());
}
async function autoUpdateCheck() {
  const latest = await latestVersion();
  const bar = $('#updBar');
  if (latest && latest !== APP_VERSION && bar) { bar.innerHTML = `New version ready (v${esc(latest)}) <button class="btn sm" data-act="do-update">Update</button>`; bar.hidden = false; }
}

// iOS home-screen bug: closing the keyboard can leave the page shifted up, so the
// fixed bottom bar gets stuck mid-screen. Once no field is focused, nudge the page so
// iOS re-measures, then check where the bar really sits and pin it to the true bottom.
let tabShift = 0;
function fieldFocused() { const a = document.activeElement; return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)); }
function pinTabs() {
  const t = $('#tabs'); if (!t) return;
  if (fieldFocused()) return;
  const pm = document.getElementById('playMode'); if (pm && !pm.hidden) return; // games cover the bar; measure after exit
  // Rubber-band bounce past the top/bottom reports fake positions; don't "fix" the bar then.
  const maxY = document.documentElement.scrollHeight - innerHeight;
  if (window.scrollY < 0 || window.scrollY > maxY + 1) return;
  const vv = window.visualViewport, visBottom = vv ? vv.offsetTop + vv.height : innerHeight;
  const base = t.getBoundingClientRect().bottom - tabShift; // where the bar would be with no correction
  const gap = Math.round(visBottom - base);
  const want = Math.abs(gap) > 2 ? gap : 0;
  if (want !== tabShift) { tabShift = want; t.style.transform = want ? `translateY(${want}px)` : ''; }
}
function fixViewport() {
  if (fieldFocused()) return;
  const y = window.scrollY;
  window.scrollTo(window.scrollX, y + 1); window.scrollTo(window.scrollX, y);
  requestAnimationFrame(pinTabs); setTimeout(pinTabs, 250);
}
document.addEventListener('focusout', () => { setTimeout(fixViewport, 60); setTimeout(fixViewport, 350); setTimeout(fixViewport, 800); });
if (window.visualViewport) { visualViewport.addEventListener('resize', () => setTimeout(fixViewport, 60)); visualViewport.addEventListener('scroll', () => requestAnimationFrame(pinTabs)); }
addEventListener('scroll', () => { if (tabShift) requestAnimationFrame(pinTabs); }, { passive: true });
document.addEventListener('touchend', () => { setTimeout(pinTabs, 450); }, { passive: true });
let pinT = 0; document.addEventListener('touchstart', () => { const n = Date.now(); if (n - pinT > 500) { pinT = n; requestAnimationFrame(pinTabs); } }, { passive: true });
addEventListener('pageshow', fixViewport);
// Leaving Caleb's games: forget any shift measured while they were up and re-pin the bar.
window.afterPlay = () => { tabShift = 0; const t = $('#tabs'); if (t) t.style.transform = ''; [60, 300, 800].forEach(ms => setTimeout(fixViewport, ms)); };
setInterval(() => { if (themePref() === 'auto') applyTheme(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) applyTheme(); });
(async function start() {
  await Store.init(); seedPouches();
  $$('.tic').forEach(el => el.innerHTML = svgI(el.dataset.ic, true));
  render(); window.__booted = true;
  setInterval(tick, 1000);
  setInterval(() => { if (!sheetOpen() && document.visibilityState === 'visible') render(); }, 30000);
  setInterval(() => { if (document.visibilityState === 'visible') Sync.run(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { fixViewport(); Sync.run(); autoUpdateCheck(); if (!sheetOpen()) render(); } });
  addEventListener('online', () => Sync.run());
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => render());
  Sync.run(); autoUpdateCheck();
  if (location.search.includes('u=')) history.replaceState(null, '', location.pathname);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
