/* Nursing Notebook service worker: network-first so updates appear immediately, cache fallback for offline. */
const CACHE = 'nnb-v4';
const SHELL = ['./','index.html','about.html','exam-system.html','style.css','app.js','data.js','pwa.js','track.js','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  /* delete only this site's old caches: other projects can share the origin (github.io) */
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('nnb-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request, url = new URL(r.url);
  if (r.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/admin' || url.pathname === '/admin.html' || url.pathname === '/firebase-applet-config.json') return;
  const net = fetch(r);
  e.waitUntil(net.then(res => {
    if (!res.ok || url.search) return;
    const copy = res.clone();
    return caches.open(CACHE).then(c => c.put(r, copy));
  }).catch(() => {}));
  const cached = () => caches.match(r, { ignoreSearch: true });
  const offline = () => cached().then(m => {
    if (m) return m;
    const home = new URL('index.html', self.registration.scope).href;
    if (r.mode !== 'navigate' || url.pathname === new URL(home).pathname) return Response.error();
    /* redirect, so relative CSS/JS paths resolve from the root, not from /subject/ */
    return caches.match(home).then(h => h ? Response.redirect(home) : Response.error());
  });
  e.respondWith(new Promise(done => {
    /* slow network: show the saved copy after 4 seconds */
    const t = setTimeout(() => cached().then(m => m && done(m)), 4000);
    net.then(res => { clearTimeout(t); done(res); }, () => { clearTimeout(t); done(offline()); });
  }));
});
