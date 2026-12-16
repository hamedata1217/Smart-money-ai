const CACHE='smart-money-ai-v5';
const FILES=['./','./index.html','./smart-money.html','./portfolio.html','./manifest.webmanifest','./icon.svg'];
self.addEventListener('install',event=>{
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES)));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET') return;
  const url=new URL(event.request.url);
  // Never serve a cached market scan: stale quotes/flows must not look current.
  if(url.pathname.endsWith('/data/daily-scan.json')){
    event.respondWith(fetch(event.request,{cache:'no-store'}).catch(()=>new Response(JSON.stringify({
      status:'error',
      error:'اتصال گزارش بازار برقرار نیست؛ داده قدیمی نمایش داده نمی‌شود.',
      candidates:[]
    }),{status:503,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}})));
    return;
  }
  event.respondWith(fetch(event.request).then(response=>{
    if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy));}
    return response;
  }).catch(()=>caches.match(event.request).then(response=>response||caches.match('./index.html'))));
});
