// THHO-App: App-Hülle zwischenspeichern, damit sie schnell startet (Cache-Name bekommt beim Website-Bau die Version). Daten kommen immer frisch vom Server.
const CACHE = 'thho-app-5a1ebdf4f46e', AUTH = 'thho-auth';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'figuren.js', 'gem.svg', 'icon-192.png', 'poppins-regular.woff', 'poppins-medium.woff', 'poppins-bold.woff'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== AUTH).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('thho-config.json') || u.pathname.endsWith('auth-data')) return;
  // Erst Netz (immer aktuell), bei Funkloch der Zwischenspeicher
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
// Benachrichtigungen: Der Server stupst nur an, die Nachricht holen wir mit dem App-Token ab.
const auth = () => caches.open(AUTH).then(c => c.match(new URL('auth-data', self.location).href)).then(r => r ? r.json() : null).catch(() => null);
self.addEventListener('push', e => {
  e.waitUntil(auth().then(a => a && a.token ? fetch(a.base + '/push/pull', { method: 'POST', headers: { Authorization: 'Bearer ' + a.token, 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()) : { items: [] })
    .catch(() => ({ items: [] }))
    .then(d => {
      const items = (d.items || []).slice(-3);
      if (!items.length) return self.registration.showNotification('THHO', { body: 'Es gibt Neuigkeiten.', icon: 'icon-192.png', tag: 'thho' });
      return Promise.all(items.map(n => self.registration.showNotification(n.title, { body: n.body, icon: 'icon-192.png', badge: 'icon-192.png', tag: n.kind + ':' + n.title, data: { kind: n.kind } })));
    }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const go = e.notification.data && e.notification.data.kind === 'event' ? 'shop' : 'friends';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) if ('focus' in c) { c.postMessage({ go }); return c.focus(); }
    return self.clients.openWindow('./?go=' + go);
  }));
});
