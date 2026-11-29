// THHO-App: App-Hülle zwischenspeichern, damit sie schnell startet. Daten kommen immer frisch vom Server.
const CACHE = 'thho-app-3f7146df67a1';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'gem.svg', 'icon-192.png', 'poppins-regular.woff', 'poppins-medium.woff', 'poppins-bold.woff'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('thho-config.json')) return;
  // Erst Netz (immer aktuell), bei Funkloch der Zwischenspeicher
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
