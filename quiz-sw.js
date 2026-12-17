const CORE='quiz-rincones-v14',MEDIA='quiz-media-v11';
const base=file=>new URL(file,self.location.href).href;
const main=base('quiz.html');
const essential=['quiz.html','quiz.webmanifest?v=11','quiz-180.png?v=11','quiz-192.png?v=11','quiz-512.png?v=11'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const c=await caches.open(CORE);
 await c.addAll(essential.map(f=>new Request(base(f),{cache:'reload'})));
 await self.skipWaiting()
})()));
self.addEventListener('activate',ev=>ev.waitUntil((async()=>{
 for(const k of await caches.keys())if(k.startsWith('quiz-rincones-')&&k!==CORE)await caches.delete(k);
 await self.clients.claim()
})()));
async function media(req){
 const cache=await caches.open(MEDIA);
 let res=await cache.match(req.url);
 if(!res){
  res=await fetch(req.url);
  if(!res.ok)return res;
  if(res.status===200)try{await cache.put(req.url,res.clone())}catch{}
 }
 const rg=req.headers.get('range');
 if(!rg||!req.url.endsWith('.mp3'))return res;
 const m=/^bytes=(\d+)-(\d*)$/i.exec(rg);
 if(!m)return res;
 const b=await res.arrayBuffer(),n=b.byteLength,start=+m[1],end=m[2]?Math.min(+m[2],n-1):n-1;
 if(start>end)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+n}});
 return new Response(b.slice(start,end+1),{status:206,headers:{'Accept-Ranges':'bytes','Content-Type':'audio/mpeg','Content-Length':String(end-start+1),'Content-Range':'bytes '+start+'-'+end+'/'+n}})
}
self.addEventListener('fetch',ev=>{
 const req=ev.request;if(req.method!=='GET')return;
 if(req.url.startsWith(base('quiz-media-v11/'))){ev.respondWith(media(req));return}
 if(req.mode==='navigate'&&req.url.split('?')[0]===main){
  const net=fetch(req).then(async r=>{if(!r.ok||r.redirected)throw Error();try{await(await caches.open(CORE)).put(main,r.clone())}catch{}return r});
  ev.waitUntil(net.catch(()=>{}));
  ev.respondWith((async()=>{const hit=await caches.match(main,{cacheName:CORE});return hit?Promise.race([net.catch(()=>hit),new Promise(resolve=>setTimeout(()=>resolve(hit),2500))]):net})());return
 }
 if(essential.slice(1).some(f=>req.url===base(f)))ev.respondWith(caches.match(req,{cacheName:CORE}).then(r=>r||fetch(req)))
});
