// Italiano: funciona sin conexión. Se pide primero a la red (para recibir actualizaciones); si no hay red o tarda más de 4 segundos, sale la copia guardada.
const CACHE = 'italiano-app-v2';
const CORE = ['italiano-app.html', 'italiano-app.webmanifest', 'italiano-app-180.png?v=2'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('italiano-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    const net = fetch(req).then(async r => {
      if (r.ok && !r.redirected) { const c = await caches.open(CACHE); await c.put('italiano-app.html', r.clone()); }
      return r;
    });
    e.waitUntil(net.catch(() => {}));
    e.respondWith((async () => {
      const saved = await caches.match('italiano-app.html');
      if (!saved) return net;
      const wait = new Promise(ok => setTimeout(() => ok(saved), 4000));
      return Promise.race([net.then(r => r.ok ? r : saved).catch(() => saved), wait]);
    })());
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(req, copy))); }
    return r;
  })));
});
