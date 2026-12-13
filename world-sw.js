// World: funciona sin conexión. Se pide primero a la red (para recibir actualizaciones); si no hay red o tarda más de 4 segundos, sale la copia guardada.
const CACHE = 'world-v1';
const CORE = ['world.html', 'world.webmanifest', 'world-icon.png?v=2', 'world-180.png', 'world-192.png'];
const LIBS = ['https://cdnjs.cloudflare.com/ajax/libs/d3/7.8.5/d3.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/topojson/3.0.2/topojson.min.js'];
const FONTS = 'https://fonts.googleapis.com/css2?family=Figtree:wght@300;400;500;600;700;800&family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,700;9..144,800&display=swap';
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE);
    await c.addAll(LIBS);
    try {
      const r = await fetch(FONTS); await c.put(FONTS, r.clone());
      const css = await r.text();
      const urls = [...css.matchAll(/url\((https:[^)]+)\)/g)].map(m => m[1]);
      await Promise.all(urls.map(u => fetch(u).then(f => f.ok && c.put(u, f)).catch(() => {})));
    } catch (err) {}
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('world-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    const net = fetch(req).then(async r => {
      if (r.ok && !r.redirected) { const c = await caches.open(CACHE); await c.put('world.html', r.clone()); }
      return r;
    });
    e.waitUntil(net.catch(() => {}));
    e.respondWith((async () => {
      const saved = await caches.match('world.html');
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
