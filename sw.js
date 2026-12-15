// Bump VERSION on every change (and version.json + APP_VERSION in app.js).
const VERSION = 'baby-v58';
const FILES = ['./', 'index.html', 'styles.css?v=2.49', 'app.js?v=2.49', 'play.js?v=2.49', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// App files: always ask GitHub for the newest copy first (bypassing the phone's web cache),
// fall back to the saved copy when offline. Other sites (GitHub API sync) pass straight through.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('version.json')) return;
  // Page loads give the network 4s, then use the saved copy so the app never sits on a white screen.
  const net = fetch(e.request.url, { cache: 'no-cache' });
  const timed = e.request.mode === 'navigate' ? Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]) : net;
  e.respondWith(
    timed.then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match(e.request, { ignoreSearch: true })).then(r => r || caches.match('index.html')))
  );
});
