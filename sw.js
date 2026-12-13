// Wanderlust sin conexión: guarda la app en el dispositivo. Los viajes y los PDF los guarda drive-shim.js.
// Solo se ocupa de la app (./ e index.html) y sus ficheros; las demás páginas de este repositorio no pasan por aquí.
const CACHE = 'wl-app-v10';
const CORE = ['./', 'drive-shim.js?v=6', 'ia.js?v=2', 'correo.js?v=4', 'mezcla.js?v=2', 'lib/leaflet-1.9.4.js', 'lib/pdf-3.11.174.js', 'lib/pdf-worker-3.11.174.js', 'manifest.webmanifest', 'icon-192.png?v=5', 'portadas/blue-ridge-parkway-agosto.jpg', 'portadas/eclipse-malaga.jpg', 'portadas/bonito-abismo-anhumas.jpg', 'portadas/la-paz-tiburon-ballena.jpg', 'portadas/napoles-amalfi.jpg'];
const ROOT = new URL('./', self.location).href;
const FILES = /^(drive-shim\.js|ia\.js|correo\.js|mezcla\.js|lib\/.+|manifest\.webmanifest|icon-\d+\.png|portadas\/[\w-]+\.jpg|tg\/[\w-]+\.jpg)$/;
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
const FONTCSS = 'https://fonts.googleapis.com/css2?family=Figtree:wght@300;350;400;500;600;700&family=Fraunces:opsz,wght@9..144,400;9..144,500&display=swap';
const after = (ms, v) => new Promise(ok => setTimeout(() => ok(v), ms));

async function saveFonts(c){
  const r = await fetch(FONTCSS, { mode: 'cors', credentials: 'omit' }); if (!r.ok) return;
  const css = await r.clone().text(); await c.put(FONTCSS, r);
  // solo el alfabeto latino: basta para español
  const urls = css.split('/*').filter(b => /^ latin \*\//.test(b)).flatMap(b => b.match(/https:\/\/fonts\.gstatic\.com\/[^)]+/g) || []);
  await Promise.all([...new Set(urls)].map(u => c.add(new Request(u, { mode: 'cors', credentials: 'omit' })).catch(() => {})));
}
self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  await c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })));
  await Promise.race([saveFonts(c).catch(() => {}), after(8000)]);
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('wl-app-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url), clean = url.origin + url.pathname;
  if (req.mode === 'navigate'){
    if (clean !== ROOT && clean !== ROOT + 'index.html') return;
    // primero la red, para recibir cambios; sin red, o si tarda más de 4 segundos, la copia guardada
    const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async r => { if (r.ok && !r.redirected){ const k = r.clone(); await (await caches.open(CACHE)).put(ROOT, k); } return r; });
    e.waitUntil(net.catch(() => {}));
    e.respondWith((async () => {
      const saved = await (await caches.open(CACHE)).match(ROOT); if (!saved) return net;
      return Promise.race([net.then(r => r.ok ? r : saved, () => saved), after(4000, saved)]);
    })());
    return;
  }
  if (clean.startsWith(ROOT) && FILES.test(clean.slice(ROOT.length))){
    e.respondWith((async () => {
      const c = await caches.open(CACHE); const hit = await c.match(req); if (hit) return hit;
      try { const r = await fetch(req); if (r.ok) e.waitUntil(c.put(req, r.clone())); return r; }
      catch(err){ const old = await c.match(req, { ignoreSearch: true }); if (old) return old; throw err; }
    })());
    return;
  }
  if (FONTS.test(req.url)){
    e.respondWith((async () => {
      const c = await caches.open(CACHE); const hit = await c.match(req.url); if (hit) return hit;
      const empty = () => new Response('', { headers: { 'Content-Type': 'text/css' } });
      const net = fetch(req).catch(empty);
      return req.destination === 'style' ? Promise.race([net, after(3000).then(empty)]) : net;
    })());
  }
});
