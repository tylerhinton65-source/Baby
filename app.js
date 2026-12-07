'use strict';
/* Baby Tracker — offline-first, syncs through Supabase when set up.
   Data model: every record is one JSON object { id, t, updated, deleted, ... }
   t = 'kid' | 'event' | 'food'. Events have { kid, type, start, end?, ...fields }.
   To add a new kind of log later: add it to TYPES, give it a sheet in SHEETS,
   and (optionally) a line in describe() and dayTotals(). No database change needed. */

const APP_VERSION = '2.34.0'; // keep in sync with version.json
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

/* ---------------- sync (Supabase REST) ---------------- */
const Sync = {
  cfg: LS.get('sync', {}), queue: new Set(LS.get('queue', [])), busy: false, err: '', timer: null,
  get gh() { return this.cfg.mode === 'github'; },
  get ready() { return this.gh ? !!(this.cfg.ghRepo && this.cfg.ghToken) : !!(this.cfg.url && this.cfg.key && this.cfg.session); },
  saveCfg() { LS.set('sync', this.cfg); }, saveQ() { LS.set('queue', [...this.queue]); },
  base() { return this.cfg.url.trim().replace(/\/+$/, ''); },
  async auth(body, grant) {
    const r = await fetch(`${this.base()}/auth/v1/token?grant_type=${grant}`, { method: 'POST', headers: { apikey: this.cfg.key.trim(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.msg || j.message || `Sign-in failed (${r.status})`);
    this.cfg.session = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, email: j.user && j.user.email };
    this.saveCfg();
  },
  async signIn(email, pw) { await this.auth({ email, password: pw }, 'password'); this.cfg.lastPull = null; this.saveCfg(); this.queue = new Set([...Store.recs.keys()]); this.saveQ(); },
  signOut() { if (this.gh) delete this.cfg.ghToken; else delete this.cfg.session; this.saveCfg(); render(); },
  async token(force) {
    const s = this.cfg.session; if (!s) throw new Error('Not signed in');
    if (force || Date.now() > s.exp) {
      try { await this.auth({ refresh_token: s.refresh }, 'refresh_token'); }
      catch (e) { delete this.cfg.session; this.saveCfg(); throw new Error('Signed out — please sign in again'); }
    }
    return this.cfg.session.access;
  },
  async req(path, opts = {}, retry = true) {
    const tok = await this.token();
    const r = await fetch(`${this.base()}/rest/v1/${path}`, { ...opts, headers: { apikey: this.cfg.key.trim(), Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (r.status === 401 && retry) { await this.token(true); return this.req(path, opts, false); }
    if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(`Sync error ${r.status}: ${t.slice(0, 160)}`); }
    const txt = await r.text(); return txt ? JSON.parse(txt) : null;
  },
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 600); },
  async run() {
    if (!this.ready || this.busy || !navigator.onLine) { renderSyncDot(); return; }
    this.busy = true; renderSyncDot();
    try {
      if (this.gh) { const got = await GHS.pull(); await GHS.push(); this.cfg.lastSync = Date.now(); this.err = ''; this.saveCfg(); this.saveQ(); if (got) render(); return; }
      if (this.queue.size) {
        const ids = [...this.queue];
        const rows = ids.map(id => Store.recs.get(id)).filter(Boolean).map(r => ({ id: r.id, doc: r, updated_at: new Date(r.updated || 0).toISOString(), deleted: !!r.deleted }));
        for (let i = 0; i < rows.length; i += 200)
          await this.req('records?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows.slice(i, i + 200)) });
        ids.forEach(id => { const r = Store.recs.get(id); if (!r || rows.find(x => x.id === id)) this.queue.delete(id); });
        this.saveQ();
      }
      let since = this.cfg.lastPull || '1970-01-01T00:00:00Z', got = false;
      for (let page = 0; page < 40; page++) {
        const from = new Date(new Date(since).getTime() - 5000).toISOString();
        const rows = await this.req(`records?select=id,doc,synced_at&synced_at=gt.${encodeURIComponent(page ? since : from)}&order=synced_at.asc&limit=1000`);
        const incoming = [];
        for (const row of rows || []) {
          const remote = row.doc; if (!remote || !remote.id) continue;
          const local = Store.recs.get(remote.id);
          if (!local || (remote.updated || 0) >= (local.updated || 0)) {
            if (!local || JSON.stringify(local) !== JSON.stringify(remote)) incoming.push(remote);
            this.queue.delete(remote.id);
          }
          if (row.synced_at > since) since = row.synced_at;
        }
        if (incoming.length) { Store.merge(incoming); got = true; }
        if (!rows || rows.length < 1000) break;
      }
      this.cfg.lastPull = since; this.cfg.lastSync = Date.now(); this.err = ''; this.saveCfg(); this.saveQ();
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
const GHS = {
  get c() { return Sync.cfg; },
  async api(path, opts = {}) {
    return fetch('https://api.github.com' + path, { cache: 'no-store', ...opts, headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + this.c.ghToken.trim(), 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) } });
  },
  async fail(r) {
    const t = await r.text().catch(() => ''); let m = ''; try { m = JSON.parse(t).message; } catch { }
    if (r.status === 401) return new Error('GitHub token is wrong or expired. Make a new one and paste it in Sync settings.');
    if (r.status === 403 || r.status === 404) return new Error(`GitHub says no access (${r.status}). Check the repo name and that the token has Contents: Read and write on it.`);
    return new Error(`GitHub error ${r.status}${m ? ': ' + m : ''}`);
  },
  async connect(repo, token) {
    this.c.ghRepo = repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, ''); this.c.ghToken = token;
    const r = await this.api(`/repos/${this.c.ghRepo}`); if (!r.ok) throw await this.fail(r);
    const j = await r.json();
    if (!j.private) throw new Error('That repo is public, so anyone could see Caleb\'s data. Make it private first.');
    if (j.permissions && !j.permissions.push) throw new Error('The token can read but not save. Give it Contents: Read and write.');
    this.c.mode = 'github'; this.c.ghBranch = j.default_branch || 'main'; this.c.ghShas = {}; this.c.ghEtag = null;
    Sync.saveCfg(); Sync.queue = new Set(Store.recs.keys()); Sync.saveQ();
  },
  shardOf(r) { if (r.t !== 'event') return 'meta.json'; const d = new Date(r.start || 0); return `events/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.json`; },
  shardText(recs) { return '{"records":[\n' + recs.sort((a, b) => (a.start || 0) - (b.start || 0) || (a.id < b.id ? -1 : 1)).map(r => JSON.stringify(r)).join(',\n') + '\n]}\n'; },
  parse(text) { try { return JSON.parse(text).records || []; } catch { return []; } },
  async pull() {
    const c = this.c, shas = c.ghShas || (c.ghShas = {});
    const r = await this.api(`/repos/${c.ghRepo}/git/trees/${encodeURIComponent(c.ghBranch || 'main')}?recursive=1`, { headers: c.ghEtag ? { 'If-None-Match': c.ghEtag } : {} });
    if (r.status === 304) return false;
    if (r.status === 409 || r.status === 404) return false; // empty repo: nothing saved yet
    if (!r.ok) throw await this.fail(r);
    const j = await r.json(); let got = false;
    for (const f of j.tree || []) {
      if (f.type !== 'blob' || !(f.path === 'meta.json' || /^events\/\d{4}-\d{2}\.json$/.test(f.path)) || shas[f.path] === f.sha) continue;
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
function sleepHistory(kid, days, offset = 0) {
  const out = [], t0 = sod(Date.now());
  for (let i = 1 + offset; i <= days + offset; i++) { const r = dayRecord(kid, addDays(t0, -i)); if (r && r.bed) out.push(r); }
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
  let items, next, total = Math.max(plan.n, naps.length), dropped = 0;
  while (true) {
    items = [{ kind: 'wake', start: wake, actual: true }]; next = null; let cur = wake;
    for (let i = 0; i < total; i++) {
      const a = naps[i];
      if (a) { const end = a.end || Math.max(now, a.start + napAt(i)); items.push({ kind: 'nap', i, start: a.start, end, actual: true, running: !a.end }); cur = end; continue; }
      let s = cur + wwAt(i); const it = { kind: 'nap', i, start: s, actual: false };
      if (!next) { next = it; if (s < now) { it.overdue = true; s = now; } }
      it.end = s + napAt(i); items.push(it); cur = it.end;
    }
    const bedIt = { kind: 'bed', start: Math.max(cur + wwAt(total), next ? 0 : 0), actual: false };
    if (!next) { next = bedIt; if (bedIt.start < now) { bedIt.overdue = true; } }
    items.push(bedIt);
    if (bedIt.start > cap && total > naps.length && total > 1) { total--; dropped++; continue; }
    break;
  }
  let tip = '';
  if (dropped) tip = `Running late today, so the schedule skips ${dropped > 1 ? dropped + ' naps' : 'the last nap'} to keep bedtime reasonable.`;
  else if (next && next.kind === 'nap' && plan.n >= 3 && next.i === plan.n - 1 && next.start >= d0 + 17.5 * H)
    tip = 'This last nap is landing late. Option: skip it and do an earlier bedtime instead.';
  const runNap = running && !isNight(running) ? running : null;
  if (estWake && !tip) tip = `No wake-up logged today, so this guesses ${fmtTime(wake)}. Log it for better predictions.`;
  return { state: runNap ? 'napping' : 'awake', items, next, plan, W, running: runNap, wake, tip, total };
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
  return `<div class="welcome"><div class="hero">👶</div><h1>Baby Tracker</h1><p class="muted">Feeds, diapers, sleep and more — shared between both your phones.</p></div>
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
  let L = null; // [icon, ringFraction, headline, detail]
  if (p.state === 'night') { const st = p.running.start; L = ['wake', clamp((now - st) / Math.max(1, morning - st), 0, 1), `Likely sleeping till ~${fmtTime(morning)}`, `asleep ${fmtDur(now - st)} so far · first feed after he wakes`]; }
  else if (p.state === 'napping') { const it = (p.items || []).find(i => i.running); if (it) L = ['wake', clamp((now - it.start) / Math.max(1, it.end - it.start), 0, 1), `Likely wakes up ${it.end - now < 2 * M ? 'any minute' : inT(it.end)}`, `around ${fmtTime(it.end)} · napping ${fmtDur(now - it.start)}`]; }
  else if (p.state === 'done') L = ['wake', null, `In bed · likely up around ${fmtTime(morning)}`, `bedtime was ${fmtTime(p.bed.start)}`];
  else if (p.state === 'nowake') L = nightNow ? ['wake', null, `Likely up around ${fmtTime(morning)}`, 'log night sleep to track it'] : ['wake', null, 'Log when he woke up', 'starts today\'s nap predictions'];
  else if (p.state === 'awake') {
    let nap = null, feed = null;
    if (p.next) {
      const from = (() => { const done = (p.items || []).filter(i => i.actual && i.end && i.end <= now); const l = done[done.length - 1]; return l ? l.end : p.wake; })();
      nap = { at: p.next.overdue ? now : p.next.start, fr: clamp((now - from) / Math.max(1, p.next.start - from), 0, 1), what: p.next.kind === 'bed' ? 'bedtime' : 'a nap', opened: p.next.overdue ? p.next.start : null };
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

function sleepView(kid) {
  const p = predict(kid), plan = p.plan, W = p.W, m = ageMonths(kid);
  const autoN = resolvePlan({ ...kid, napPlan: 'auto' }).n;
  const opts = ['auto', 4, 3, 2, 1].map(o => `<button class="${String(kid.napPlan || 'auto') === String(o) ? 'on' : ''}" data-act="plan" data-plan="${o}">${o === 'auto' ? 'Auto (' + autoN + ')' : o}</button>`).join('');
  let sched = '';
  if (p.items) {
    sched = `<ul class="sched">${p.items.map(it => {
      const cls = it.actual && !it.running ? 'done' : (it === p.next || it.running) ? 'now' : '';
      const lbl = it.kind === 'wake' ? 'Woke up' : it.kind === 'bed' ? 'Bedtime' : `Nap ${it.i + 1}`;
      const tm = it.kind === 'wake' ? fmtTime(it.start) : it.kind === 'bed' ? (it.actual ? '' : '~') + fmtTime(it.start) : it.actual ? `${fmtTime(it.start)}–${it.running ? 'now' : fmtTime(it.end)}` : `~${fmtTime(it.start)}–${fmtTime(it.end)}`;
      return `<li class="${cls}"><span class="sic ${it.kind}">${svgI(it.kind === 'wake' ? 'wake' : 'sleep')}</span><span class="lbl">${lbl}${it.overdue ? ' <span class="pill warn">ready now</span>' : ''}</span><span class="t">${tm}</span></li>`;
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
  <div class="card">${hd('bath', 'var(--c-bath)', 'Baths')}<p class="small" style="margin:0">${lb ? `Last bath ${fmtDay(sod(lb.start))} at ${fmtTime(lb.start)}` : 'No baths logged yet'} · ${days.reduce((s, d) => s + d.baths, 0)} ${custom ? `from ${rangeTxt}` : `in the last ${n} days`}</p></div>`;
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
    ? `<p class="small" style="margin:0 0 4px">${Sync.gh ? `Saving to GitHub repo <b>${esc(c.ghRepo)}</b>` : `Signed in as <b>${esc((c.session && c.session.email) || '')}</b>`}</p>${status}
       <div class="row"><button class="btn sm" data-act="sync-now">Sync now</button><button class="btn ghost sm" data-act="sync-sheet">Edit</button><button class="btn ghost sm" data-act="sign-out">Disconnect</button></div>`
    : `<p class="small muted">Not set up. Your data is only on this phone right now.</p><button class="btn block" data-act="sync-sheet">Set up sync</button>`;
  return `<div class="card">${hd('kids', '#f3b815', 'Kids')}<div class="list">${ks.map(k => `<button class="item" data-act="kid-edit" data-id="${k.id}"><span class="ic" style="background:var(--soft)">${esc(k.emoji || '👶')}</span><div class="tx"><b>${esc(k.name)}</b><span>${ageText(k)} · born ${new Date(k.birth + 'T00:00').toLocaleDateString()}</span></div><div class="tm">Edit ›</div></button>`).join('')}</div>
    <button class="btn block" style="margin-top:8px" data-act="kid-edit">+ Add a child</button></div>
  <div class="card">${hd('sync', 'var(--c-bottle)', 'Sync between phones')}${syncBody}</div>
  <div class="card">${hd('phone', '#5f7394', 'This phone')}
    <div class="field"><label>Your name (shows who logged what)</label><input id="setBy" value="${esc(c.by || '')}" placeholder="Tyler or Lauren" data-change="set-by"></div>
    <div class="field"><label>Look <span class="lh">Auto = 3am mode from 11 PM to 5 AM</span></label><div class="seg">${[['auto', '🌗 Auto'], ['day', '☀️ Day'], ['night', '🌙 3am']].map(([x, l]) => `<button class="${themePref() === x ? 'on' : ''}" data-act="theme" data-v="${x}">${l}</button>`).join('')}</div></div>
    <div class="field"><label>Voice key <span class="lh">${vqKey() ? 'using OpenAI voice · reliable' : 'optional · makes Voice commands reliable'}</span></label><input id="setStt" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="OpenAI key (sk-…)" value="${esc(vqKey())}" data-change="stt-key"><p class="small muted" style="margin:6px 2px 0">Stays on this phone only. About $0.003 per minute of talking. Leave empty to use iPhone’s free (less reliable) voice.</p></div>
    <div class="field"><label>Talk back <span class="lh">when you use Voice commands · softer in 3am mode</span></label><div class="seg">${[['off', 'Off'], ['answers', 'Answers'], ['all', 'Everything']].map(([x, l]) => `<button class="${vqTalk() === x ? 'on' : ''}" data-act="talk" data-v="${x}">${l}</button>`).join('')}</div></div></div>
  <div class="card">${hd('food', 'var(--c-food)', 'Foods', `<button class="hbtn" data-act="food-edit">+ Add food</button>`)}<p class="small muted" style="margin:-4px 0 10px">These show up when you log Food. Tap one to change it.</p>
    ${fs.length ? `<div class="flist">${fs.map(f => `<button class="frow" data-act="food-edit" data-id="${f.id}">${f.pouch ? `<span class="fic" style="color:${f.color}">${svgI('pouch')}</span>` : `<span class="fic food">${svgI('food')}</span>`}<span class="fn">${esc(f.name)}</span><span class="fc">${f.cal} cal</span><span class="chev">›</span></button>`).join('')}</div>` : '<p class="small muted">No foods yet.</p>'}</div>
  <div class="card">${hd('cloud', 'var(--c-bath)', 'Backup')}<p class="small muted">Download everything as a file, or restore from one.</p>
    <div class="row"><button class="btn ghost sm" data-act="export">Export</button><label class="btn ghost sm">Import<input type="file" accept=".json,application/json" hidden data-change="import"></label></div></div>
  <div class="card">${hd('history', '#e43b2f', 'Start fresh')}<p class="small muted" style="margin:-4px 0 10px">Deletes every logged feed, diaper, sleep, pump and bath for all kids, on both phones once synced. Kids and foods stay.</p><button class="btn danger block" data-act="wipe-logs">Clear all logs</button></div>
  <div class="card">${hd('settings', '#2c4a9e', 'App version')}<div class="row between"><span class="small">Baby Tracker <b>v${APP_VERSION}</b></span><button class="btn sm" data-act="check-update">Check for updates</button></div></div>`;
}

/* ---------------- sheets ---------------- */
let SH = null; // current sheet state
// state.menu = the picker sheet this one was opened from ('more' or 'pick'), so it gets a Back button.
function openSheet(html, state) {
  vqStopAll(); SH = state || {}; const sh = $('.sheet'); sh.scrollTop = 0; sh.style.transform = '';
  $('#sheetBody').innerHTML = html; $('#sheetBack').hidden = !SH.from; sh.classList.toggle('navy', !SH.light); $('#sheetWrap').hidden = false; document.body.style.overflow = 'hidden'; tick();
}
function closeSheet() { vqStopAll(); if (VQA.stream) vqMicLater(); const a = document.activeElement; if (a && a.blur && a !== document.body) a.blur(); $('#sheetWrap').hidden = true; SH = null; S.addBase = null; document.body.style.overflow = ''; render(); }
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
  return `<div class="field"><label>Amount (${unitName(kid)})</label><div class="stepper"><button data-act="oz" data-d="-${st}" aria-label="Less">−</button><input id="fOz" type="text" inputmode="decimal" value="${fmtAmt(toUnit(oz, kid))}"><button data-act="oz" data-d="${st}" aria-label="More">+</button></div></div>`;
}
// oz always shows one decimal (4.0); ml stays whole
const fmtAmt = v => useMl(curKid()) ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1);
const milkName = m => m === 'breast' ? 'Breast milk' : m === 'mixed' ? 'Mixed' : 'Formula';

// Vertical list of everything you can log, each row with a hint about the last one.
function logMenu(past) {
  const kid = curKid(), list = evs(kid.id), now = Date.now();
  const last = ts => [...list].reverse().find(e => ts.includes(e.type));
  const lf = last(['nurse', 'bottle', 'food']), ld = last(['diaper']), lp = last(['pump']), lfo = last(['food']), lb = last(['bath']);
  const run = sleepsOf(kid).find(e => !e.end), wk = morningWake(kid, sod(now));
  const rows = past ? [['bottle', 'Feed'], ['diaper', 'Diaper'], ['nurse', 'Nursing (minutes)'], ['sleep', 'Sleep or wake-up'], ['bath', 'Bath']]
    : [['feed', 'Feed'], ['diaper', 'Diaper'], ['sleep', run ? 'Sleep · wake him up' : 'Sleep & wake-up'], ['pump', 'Pump'], ['bath', 'Bath']];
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
    const meals = [], hasOther = (r.items || []).some(i => !(Store.recs.get(i.food) || {}).pouch);
    const pg = pouchOrder(curKid());
    const grid = `<div class="field"><label>Pouches <span class="lh">tap again for 2</span></label><div class="pgrid" id="fPouch">${pg.map((x, k) => `<button class="pch" style="--pc:${x.f.color}" data-act="food-tap" data-id="${x.f.id}">${svgI('pouch')}<span class="pn">${esc(x.short || x.f.name)}</span><span class="pc">${x.f.cal} cal${k < 3 && x.n ? ' · <i>recent</i>' : ''}</span><b class="q"></b></button>`).join('')}</div></div>`;
    openSheet(`${rec ? title('food', true) : feedSwitch('food')}${timeField('fTime', r.start)}${grid}
      <button type="button" class="addother" data-act="show-other" ${hasOther ? 'hidden' : ''}>${tileI('food', 'pop')}<span><b>Other food</b><small>Not a pouch? Pick a saved food or add a new one</small></span><span class="chev">›</span></button>
      <div id="otherWrap" ${hasOther ? '' : 'hidden'}>
      <div class="field"><label>Other foods (tap again for 2, 3…)</label><div class="chips" id="fFoods"></div></div>
      <div class="field"><label>Something new</label><div class="row"><input id="fNewName" placeholder="e.g. Apple mango pouch" style="flex:2"><input id="fNewCal" type="number" inputmode="numeric" placeholder="cal" style="flex:1"></div>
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
  sleep(rec) {
    const kid = curKid();
    const running = sleepsOf(kid).find(e => !e.end);
    if (!rec && running) return SHEETS.sleep(running);
    let r = rec || newEvent('sleep', { end: null });
    const h = new Date(r.start).getHours(), cont = !rec && nightContinues(kid, r.start);
    if (r.night == null) r.night = !!cont || h >= 18 || h < 5;
    else if (rec && !r.night && isNight(r)) r = { ...r, night: true }; // older entry the night rule now counts as night
    const isRunning = r.updated && !r.end;
    openSheet(`${title('sleep', !!rec && !isRunning)}
      ${!rec ? `<div class="seg" id="fMode" style="margin-bottom:14px"><button class="on" data-act="sleep-mode" data-v="now">Start now</button><button data-act="sleep-mode" data-v="past">Log a past sleep</button></div>` : ''}
      ${isRunning ? `<div class="slpcard"><span class="sc-ic">${svgI('sleep')}</span><div><div class="sc-k">${r.night ? 'Asleep' : 'Napping'} since ${fmtTime(r.start)}</div><div class="sc-t timer" data-since="${r.start}"></div></div><span class="sc-stars">✦ · ✧</span></div>` : ''}
      <div id="fStartWrap">${timeField('fTime', r.start, 'Fell asleep')}</div>
      <div id="fEndWrap" ${!rec ? 'hidden' : ''}>${timeField('fEnd', r.end || Date.now(), isRunning ? 'Woke up (leave as now)' : 'Woke up')}</div>
      <div class="field"><div class="seg" id="fNight"><button class="${!r.night ? 'on' : ''}" data-act="seg" data-v="nap"><span class="sun">${svgI('wake')}</span> Nap</button><button class="${r.night ? 'on' : ''}" data-act="seg" data-v="night"><span class="moon">${svgI('sleep')}</span> Night sleep</button></div>
        <p class="note" id="fNightHint" style="margin:6px 2px 0" ${cont ? '' : 'hidden'}>${cont ? nightHint(cont) : ''}</p></div>
      <label class="toggle"><span>Fought it / took a long time to fall asleep</span><input type="checkbox" id="fFought" ${r.fought ? 'checked' : ''}></label>
      ${noteField(r.note)}
      ${!rec ? `<button class="lrow wkrow" style="--tc:var(--c-wake)" data-act="add" data-type="wake">${tileI('wake', 'pop')}<span class="lt2"><b>Woke up for the day</b><small>log his morning wake-up instead</small></span><span class="chev">›</span></button>` : ''}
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
  $$('#fPouch .pch').forEach(b => { const it = items.find(i => i.food === b.dataset.id); if (it) $('.q', b).textContent = it.qty % 1 ? fmtQty(it.qty) : '×' + it.qty; });
  const sv = $('[data-act=save-sheet]'); if (sv && !SH.rec.updated) sv.textContent = `Log · ${Math.round(cal)} cal`;
  const t = $('#fTot'); if (t) t.textContent = foodTot(cal, kid);
}
function updFood() {
  const kid = curKid(), items = SH.items;
  const fs = foods().filter(f => !f.pouch);
  $$('#fPouch .pch').forEach(b => { const it = items.find(i => i.food === b.dataset.id); b.classList.toggle('on', !!it); $('.q', b).textContent = it ? (it.qty % 1 ? fmtQty(it.qty) : '×' + it.qty) : ''; });
  const sv = $('[data-act=save-sheet]'); if (sv && !SH.rec.updated) { const c = items.reduce((s, i) => s + i.cal * i.qty, 0); sv.textContent = items.length ? `Log · ${Math.round(c)} cal` : 'Save'; }
  if (!fs.length) $('#fFoods').innerHTML = '<span class="small muted">No other saved foods yet. Add one below.</span>';
  else $('#fFoods').innerHTML = fs.map(f => { const it = items.find(i => i.food === f.id); return `<button class="chip ${it ? 'on' : ''}" data-act="food-tap" data-id="${f.id}">${esc(f.name)}${it ? `<span class="q">${it.qty % 1 ? fmtQty(it.qty) : '×' + it.qty}</span>` : ''}</button>`; }).join('');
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
      else { const e = fromInput($('#fEnd').value); if (isNaN(e) || e <= r.start) return toast('Wake-up time must be after fall-asleep time'); r.end = e; }
      if (r.end && r.end <= r.start) return toast('Wake-up time must be after fall-asleep time');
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
  VQ.tok = null; if (VQ.aiStop) { const f = VQ.aiStop; VQ.aiStop = null; f(false); }
  try { if (window.speechSynthesis && speechSynthesis.speaking) speechSynthesis.cancel(); } catch (e) { }
  clearTimeout(VQ.timer); clearTimeout(VQ.sil); clearTimeout(VQ.dog); VQ.timer = VQ.sil = VQ.dog = null;
  if (VQ.rec) { const r = VQ.rec; VQ.rec = null; r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch (e) { } }
}
const vqRow = () => `<div class="vqrow"><button class="vqmic" data-act="vq-voice"><span class="vqm-ic">${VQ_IC.mic}</span><span class="vqm-t"><b>Voice commands</b><small>log, fix or ask anything</small></span></button><button class="vqtype" data-act="vq-type" aria-label="Type a command">${VQ_IC.kb}<span>Type</span></button></div>`;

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
    if (p.state === 'napping') return A('Napping now', fmtDur(now - p.running.start), `since ${fmtTime(p.running.start)}`);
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
function vqType(msg, prefill) {
  openSheet(`<h2>Type a command</h2>
    ${msg ? `<p class="vq-msg">${esc(msg)}</p>` : ''}
    <div class="vq-in"><input id="vqIn" type="text" placeholder="e.g. 4.4 oz formula · last bath?" autocomplete="off" autocapitalize="off" enterkeyhint="done" value="${esc(prefill || '')}"><button class="btn" data-act="vq-go">Go</button></div>
    <div class="vq-chips" id="vqChips"></div>
    <p class="small muted vq-tip">Tip: the mic on your keyboard lets you talk instead of type.</p>
    <div class="vq-ex">${VQ_EX.map(x => `<button class="chip" data-act="vq-ex" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div>`, { type: 'vq', from: 'more' });
  const i = $('#vqIn'); if (i) { i.focus(); if (prefill) vqLive(prefill); }
}
/* ---- reliable voice: record on the phone, transcribe with OpenAI ----
   Used when an OpenAI key is saved in Settings › This phone (kept only on this phone, never in the code).
   Safari's own recognizer (below) stays as the free fallback. Timing values from the SDR pitch tool. */
const VQA = { stream: null, ctx: null, idle: null, MODEL: 'gpt-4o-mini-transcribe', SILENCE: 1700, NOSPEECH: 8000, MAX: 60000, LOUD: 0.015 };
const vqKey = () => String(LS.get('sttKey', '') || '').trim();
// Must start inside the tap itself (no await before it): iPhone needs the tap for the mic and audio.
function vqOpenMic() {
  if (!VQA.ctx) VQA.ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (VQA.ctx.state === 'suspended') VQA.ctx.resume();
  clearTimeout(VQA.idle);
  const live = VQA.stream && VQA.stream.getAudioTracks().some(t => t.readyState === 'live');
  if (live) return Promise.resolve(VQA.stream);
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(s => (VQA.stream = s));
}
function vqCloseMic() { if (VQA.stream) VQA.stream.getTracks().forEach(t => t.stop()); VQA.stream = null; }
// keep the mic open a little between commands (iPhone can re-ask permission if it's reopened every time), then let it go
const vqMicLater = () => { clearTimeout(VQA.idle); VQA.idle = setTimeout(vqCloseMic, 30000); };
document.addEventListener('visibilitychange', () => { if (document.hidden) vqCloseMic(); });
function vqPickMime() { return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/mp4;codecs=mp4a.40.2'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || ''; }
// Record one phrase; resolves with the audio when you pause, or null if nothing was said.
function vqRecord(micP, { onLevel, onSpeak, onStop } = {}) {
  return micP.then(s => new Promise(resolve => {
    try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { }
    const mime = vqPickMime(), rec = new MediaRecorder(s, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined), chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    const src = VQA.ctx.createMediaStreamSource(s), an = VQA.ctx.createAnalyser(); an.fftSize = 2048; src.connect(an);
    const buf = new Float32Array(an.fftSize), t0 = performance.now();
    let heard = false, lastLoud = t0, raf = 0, done = false;
    const finish = keep => {
      if (done) return; done = true; cancelAnimationFrame(raf); try { src.disconnect(); } catch (e) { }
      rec.onstop = () => resolve(keep && heard && chunks.length ? new Blob(chunks, { type: rec.mimeType || mime || 'audio/mp4' }) : null);
      if (rec.state !== 'inactive') rec.stop(); else rec.onstop();
    };
    onStop && onStop(finish);
    const tick = () => {
      if (done) return;
      an.getFloatTimeDomainData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length), now = performance.now();
      onLevel && onLevel(rms);
      if (rms > VQA.LOUD) { if (!heard) onSpeak && onSpeak(); heard = true; lastLoud = now; }
      if (heard && now - lastLoud > VQA.SILENCE) return finish(true);
      if (!heard && now - t0 > VQA.NOSPEECH) return finish(false);
      if (now - t0 > VQA.MAX) return finish(true);
      raf = requestAnimationFrame(tick);
    };
    rec.start(250); tick();
  }));
}
async function vqTranscribe(blob, kid) {
  const mime = blob.type || 'audio/mp4', form = new FormData();
  form.append('file', new File([blob], 'speech.' + (mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'), { type: mime.split(';')[0] }));
  form.append('model', VQA.MODEL); form.append('language', 'en'); form.append('response_format', 'json');
  // words to spell right: his name, baby-log words, pouch names
  form.append('prompt', `Baby log for ${kid.name || 'the baby'}. Diaper, wet, dirty, messy, blowout, formula, breast milk, bottle, oz, pouch, nap, bedtime, woke up, pump, bath, nursed. ${POUCHES.map(p => p[4]).join(', ')}.`);
  const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + vqKey() }, body: form });
  if (r.status === 401) throw Object.assign(new Error('key'), { kind: 'key' });
  if (r.status === 429) throw Object.assign(new Error('limit'), { kind: 'limit' });
  if (!r.ok) throw new Error('Transcription failed (' + r.status + ')');
  return ((await r.json()).text || '').trim();
}
function vqVoiceAI() {
  VQ.text = ''; VQ.finishing = false; const tok = VQ.tok = {};
  let micP; try { micP = vqOpenMic(); } catch (e) { micP = Promise.reject(e); } // right inside the tap
  openSheet(`<div class="vq">
    <div class="vq-stat wait" id="vqStat"><i></i>Starting mic…</div>
    <div class="vq-orb idle lvl"><span class="r"></span><span class="r r2"></span><div class="core"><b></b><b></b><b></b><b></b><b></b></div></div>
    <div class="vq-said" id="vqSaid"><span class="muted">Try “messy diaper at 8:30”<br>or “when did he eat last?”</span></div>
    <div class="vq-chips" id="vqChips"></div>
    <div class="actions"><button class="btn ghost" data-act="vq-type">Type instead</button><button class="btn" data-act="vq-stop" id="vqDone">Done</button></div>
    <div class="vq-dbg" id="vqDbg">OpenAI voice</div></div>`, { type: 'vq', from: 'more' });
  VQ.tok = tok; // openSheet clears it
  const ok = () => VQ.tok === tok && SH && SH.type === 'vq' && !SH.done;
  const stat = (h, wait) => { const s = $('#vqStat'); if (s) { s.classList.toggle('wait', !!wait); s.innerHTML = '<i></i>' + h; } };
  const bars = $$('.vq-orb .core b'), orb = $('.vq-orb');
  micP.then(() => { if (ok()) { stat('Listening · go ahead'); orb && orb.classList.remove('idle'); } }).catch(() => { });
  vqRecord(micP, {
    onStop: f => { VQ.aiStop = f; },
    onLevel: v => { const k = Math.min(1, v * 22); bars.forEach((b, i) => { b.style.transform = `scaleY(${(0.25 + k * (0.55 + 0.45 * Math.sin(i * 1.7 + performance.now() / 120) ** 2)).toFixed(2)})`; }); },
  }).then(async blob => {
    VQ.aiStop = null;
    if (!ok()) return;
    if (!blob) { stat('Didn’t hear anything', true); orb && orb.classList.add('idle'); const d = $('#vqDone'); if (d) { d.textContent = 'Try again'; d.dataset.act = 'vq-voice'; } vqMicLater(); return; }
    stat('Got it · thinking…', true); orb && orb.classList.add('idle');
    let text = '';
    try { text = await vqTranscribe(blob, curKid()); } catch (e) {
      if (!ok()) return;
      if (e.kind === 'key') return vqType('OpenAI didn’t accept the voice key. Check it in Settings › This phone, or type for now.');
      if (e.kind === 'limit') return vqType('OpenAI says the voice key is out of credit or over its limit. Type for now.');
      return vqType(navigator.onLine === false ? 'No internet, so voice can’t work right now. Type it instead.' : 'Couldn’t reach the voice service. Type it, or try again.');
    }
    vqMicLater();
    if (!ok()) return;
    if (!text) { stat('Didn’t catch any words', true); const d = $('#vqDone'); if (d) { d.textContent = 'Try again'; d.dataset.act = 'vq-voice'; } return; }
    VQ.text = text; vqRun(text, true);
  }).catch(e => {
    if (!ok()) return; vqCloseMic();
    vqType(e && e.name === 'NotAllowedError' ? 'The app isn’t allowed to use the mic. Turn it on in iPhone Settings › Safari › Microphone (or Settings › Apps › Safari), then try again.' : 'Couldn’t start the mic. If a call or another app is using it, close that and try again.');
  });
}

// iPhone Safari often never says "they stopped talking", so we finish ourselves:
// ~1.6s after the last words (0.6s after a final result), or when Done is tapped.
function vqFinish() {
  if (VQ.finishing || !SH || SH.type !== 'vq' || SH.done) return;
  VQ.finishing = true; const text = VQ.text;
  vqStopAll();
  if (text) return vqRun(text, true);
  VQ.finishing = false;
  const s = $('#vqStat'); if (s) { s.classList.add('off'); s.innerHTML = '<i></i>Didn’t hear anything'; }
  const o = $('.vq-orb'); if (o) o.classList.add('idle');
  const d = $('#vqDone'); if (d) { d.textContent = 'Try again'; d.dataset.act = 'vq-voice'; }
}
function vqVoice() {
  if (vqKey() && window.MediaRecorder && navigator.mediaDevices) return vqVoiceAI();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return vqType('Voice isn’t available on this phone, so tap the mic on your keyboard to talk.');
  VQ.text = ''; VQ.finishing = false; VQ.t0 = Date.now(); VQ.tries = 0;
  openSheet(`<div class="vq">
    <div class="vq-stat wait" id="vqStat"><i></i>Starting mic…</div>
    <div class="vq-orb idle"><span class="r"></span><span class="r r2"></span><div class="core"><b></b><b></b><b></b><b></b><b></b></div></div>
    <div class="vq-said" id="vqSaid"><span class="muted">Try “messy diaper at 8:30”<br>or “when did he eat last?”</span></div>
    <div class="vq-chips" id="vqChips"></div>
    <div class="actions"><button class="btn ghost" data-act="vq-type">Type instead</button><button class="btn" data-act="vq-stop" id="vqDone">Done</button></div>
    <div class="vq-dbg" id="vqDbg"></div></div>`, { type: 'vq', from: 'more' });
  VQ.log = []; vqDbg('tap');
  VQ.dog = setTimeout(vqFinish, 12000); // nothing heard at all after 12s
  vqListen(SR);
}
function vqDbg(x) { VQ.log = (VQ.log || []).concat(x).slice(-12); const d = $('#vqDbg'); if (d) d.textContent = 'mic: ' + VQ.log.join(' › '); }
const vqLive2 = () => SH && SH.type === 'vq' && !SH.done && !VQ.finishing;
// One listening session. iPhone often ends a session on its own after a short quiet spell,
// so if nothing was heard yet we quietly start another one (until the 12s limit).
function vqListen(SR) {
  try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { }
  let r; try { r = new SR(); } catch (e) { return vqType('Voice isn’t available here, so tap the mic on your keyboard to talk.'); }
  r.lang = navigator.language || 'en-US'; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
  const ready = () => { if (!vqLive2()) return; const s = $('#vqStat'); if (s && s.classList.contains('wait')) { s.classList.remove('wait'); s.innerHTML = '<i></i>Listening · go ahead'; } const o = $('.vq-orb'); if (o) o.classList.remove('idle'); };
  r.onstart = () => { vqDbg('start'); ready(); }; r.onaudiostart = () => { vqDbg('audio'); ready(); };
  r.onspeechstart = () => vqDbg('speech'); r.onnomatch = () => vqDbg('nomatch');
  r.onresult = e => {
    // join the pieces; iPhone sometimes repeats the whole phrase in each piece, so keep the longest version
    let t = '', fin = false;
    for (const res of e.results) { const p = (res[0] && res[0].transcript || '').trim(); if (!p) continue; if (!t || p.toLowerCase().startsWith(t.toLowerCase())) t = p; else if (!t.toLowerCase().includes(p.toLowerCase())) t += ' ' + p; fin = res.isFinal; }
    if (!t) return;
    if (!VQ.text) vqDbg('words'); ready(); VQ.text = t;
    try { vqLive(t); } catch (er) { }
    clearTimeout(VQ.sil); VQ.sil = setTimeout(vqFinish, fin ? 900 : 2000);
  };
  const again = () => {
    if (!vqLive2()) return;
    if (VQ.text) return vqFinish();
    if (Date.now() - VQ.t0 < 11000 && VQ.tries++ < 3) { VQ.rec = null; vqDbg('retry'); setTimeout(() => { if (vqLive2() && !VQ.rec) vqListen(SR); }, 700); }
    else vqFinish();
  };
  r.onerror = e => {
    vqDbg('err:' + e.error);
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { VQ.rec = null; return vqType('The app isn’t allowed to use the mic right now, so tap the mic on your keyboard to talk. (iPhone Settings › Safari › Microphone can turn it on.)'); }
    if (e.error === 'audio-capture') { if (VQ.tries < 3) return; VQ.rec = null; return vqType('Couldn’t reach the mic. If another app is using it, close that and try again.'); }
    // no-speech / aborted / network: handled when the session ends
  };
  r.onend = () => { vqDbg('end'); if (VQ.rec === r) VQ.rec = null; again(); };
  VQ.rec = r;
  try { r.start(); } catch (e) { vqDbg('fail:' + (e.name || e.message)); VQ.rec = null; again(); }
}
function vqRun(text, byVoice) {
  text = String(text || '').trim(); if (!text) return; VQ.byVoice = !!byVoice;
  const kid = curKid(); let p = null; try { p = vqParse(text, kid); } catch (e) { console.error(e); }
  if (!p) { vqType(`Not sure what “${text}” was. Try “4.4 oz formula” or “wet diaper at 8:30”.`, text); return vqSay('Sorry, I didn’t get that. Try again or type it.'); }
  if (p.msg) { vqType(p.msg, text); return vqSay(p.msg); }
  if (p.answer) {
    const a = p.answer;
    return openSheet(`<div class="vq vq-ok vq-ans">
      <div class="vq-k">${esc(a.k)}</div>
      <div class="vq-big">${esc(a.big)}</div>
      ${a.sub ? `<div class="vq-when">${esc(a.sub)}</div>` : ''}
      <div class="vq-heard">asked: “${esc(text)}”</div>
      <div class="actions"><button class="btn ghost" data-act="vq-voice">${VQ_IC.mic} Ask another</button><button class="btn" data-act="close-sheet">Done</button></div></div>`, { type: 'vq', done: 1, ans: 1 });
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
  'go-settings'() { S.tab = 'settings'; LS.set('tab', S.tab); render(); },
  add(el) {
    const ty = el.dataset.type, from = SH && (SH.menu || SH.from);
    if (el.dataset.past && ty === 'nurse') SHEETS.nurseManual();
    else if (el.dataset.past && ty === 'sleep') { SHEETS.sleep(null); ACT['sleep-mode']({ dataset: { v: 'past' } }); }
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
  'vq-type'() { vqType('', SH && SH.type === 'vq' && !SH.done ? VQ.text : ''); },
  'vq-stop'() { if (VQ.aiStop) { const f = VQ.aiStop; VQ.aiStop = null; f(true); } else vqFinish(); },
  'vq-go'() { const i = $('#vqIn'); if (i) { i.blur(); vqRun(i.value); } },
  'vq-ex'(el) { const i = $('#vqIn'); if (i) { i.value = el.dataset.v; vqLive(i.value); i.focus(); } },
  'vq-undo'() { const l = VQ.last; VQ.last = null; closeSheet(); if (l && l.undo) { l.undo(); toast('Undone'); } },
  'vq-edit'() { const l = VQ.last; if (!l || !l.rec) return closeSheet(); ACT.edit({ dataset: { id: l.rec.id } }); },
  undo() { const f = UNDO; UNDO = null; $('#toast').hidden = true; if (f) f(); },
  'save-sheet'() { saveSheet(); },
  'del-rec'() { if (!confirm('Delete this entry?')) return; const r = Store.recs.get(SH.rec.id); if (r) Store.remove(r); closeSheet(); toast('Deleted'); },
  'end-sleep'(el) { const r = Store.recs.get(el.dataset.id); if (!r) return; r.end = Date.now(); Store.save(r); toast(`Slept ${fmtDur(r.end - r.start)}`); },
  oz(el) { const i = $('#fOz'); i.value = fmtAmt(Math.max(0, round1((parseFloat(i.value) || 0) + parseFloat(el.dataset.d)))); updBottle(); },
  'oz-set'(el) { $('#fOz').value = el.dataset.v; updBottle(); },
  'show-other'(el) { el.hidden = true; $('#otherWrap').hidden = false; },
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
    if (past) { const b = baseNow(); setTime('fTime', b - H); setTime('fEnd', b); }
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
    const c = Sync.cfg, gh = c.mode !== 'supabase';
    openSheet(`<h2>🔄 Sync between phones</h2>
      <div class="seg" id="sMode" style="margin-bottom:14px"><button class="${gh ? 'on' : ''}" data-act="sync-mode" data-v="github">GitHub</button><button class="${gh ? '' : 'on'}" data-act="sync-mode" data-v="supabase">Supabase</button></div>
      <div id="sGh" ${gh ? '' : 'hidden'}>
        <p class="small muted">Use the same private repo and token on both phones. SETUP.md in the app's repo shows how to make them.</p>
        <div class="field"><label>Private data repo</label><input id="sRepo" value="${esc(c.ghRepo || 'tylerhinton65-source/baby-data')}" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
        <div class="field"><label>Access token</label><input id="sTok" type="password" value="${esc(c.ghToken || '')}" placeholder="github_pat_…" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
      </div>
      <div id="sSb" ${gh ? 'hidden' : ''}>
        <div class="field"><label>Project URL</label><input id="sUrl" value="${esc(c.url || '')}" placeholder="https://xxxx.supabase.co" autocapitalize="off" autocorrect="off"></div>
        <div class="field"><label>Publishable (anon) key</label><input id="sKey" value="${esc(c.key || '')}" placeholder="sb_publishable_… or eyJ…" autocapitalize="off" autocorrect="off"></div>
        <div class="field"><label>Family email</label><input id="sEmail" type="email" value="${esc((c.session && c.session.email) || c.email || '')}" autocapitalize="off"></div>
        <div class="field"><label>Family password</label><input id="sPw" type="password"></div>
      </div>
      <div class="actions"><button class="btn ghost" data-act="close-sheet">Cancel</button><button class="btn" data-act="sync-connect">Connect</button></div>`, { light: 1 });
  },
  'sync-mode'(el) { $$('#sMode button').forEach(b => b.classList.toggle('on', b === el)); $('#sGh').hidden = el.dataset.v !== 'github'; $('#sSb').hidden = el.dataset.v === 'github'; },
  async 'sync-connect'(el) {
    const gh = $('#sMode .on').dataset.v === 'github';
    el.textContent = 'Connecting…'; el.disabled = true;
    try {
      if (gh) {
        const repo = $('#sRepo').value.trim(), tok = $('#sTok').value.trim();
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '')) || !tok) throw new Error('Enter the repo as owner/name, plus the token');
        await GHS.connect(repo, tok);
      } else {
        const url = $('#sUrl').value.trim(), key = $('#sKey').value.trim(), email = $('#sEmail').value.trim(), pw = $('#sPw').value;
        if (!/^https:\/\//.test(url) || !key || !email || !pw) throw new Error('Fill in all four');
        Sync.cfg.url = url; Sync.cfg.key = key; Sync.cfg.email = email; Sync.cfg.mode = 'supabase'; Sync.saveCfg();
        await Sync.signIn(email, pw);
      }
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
  'stt-key'(el) { const v = el.value.trim(); LS.set('sttKey', v); toast(v ? 'Voice key saved on this phone' : 'Voice key removed'); render(); },
  import(el) {
    const f = el.files[0]; if (!f) return;
    f.text().then(txt => {
      const j = JSON.parse(txt); if (!j.records) throw new Error('Not a Baby Tracker backup');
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
document.addEventListener('input', e => { if (e.target.classList.contains('fqin')) { const it = SH && SH.items[+e.target.dataset.ix], v = parseFloat(e.target.value); if (it && v > 0) { it.qty = rq(v); updFoodLive(); } return; }
  if (e.target.id === 'vqIn') vqLive(e.target.value);
  if (e.target.id === 'fOz') updBottle(); if (e.target.classList.contains('ttime')) tpickSync(e.target.closest('.tpick')); });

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
// fixed bottom bar gets stuck mid-screen. Once no field is focused, snap it back.
function fixViewport() {
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
  window.scrollTo(window.scrollX, window.scrollY);
  const t = $('#tabs'); if (!t) return;
  t.style.transform = 'translateZ(0)'; requestAnimationFrame(() => { t.style.transform = ''; });
}
document.addEventListener('focusout', () => { setTimeout(fixViewport, 60); setTimeout(fixViewport, 350); });
if (window.visualViewport) visualViewport.addEventListener('resize', () => { if (visualViewport.height > innerHeight * 0.85) setTimeout(fixViewport, 60); });
addEventListener('pageshow', fixViewport);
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
