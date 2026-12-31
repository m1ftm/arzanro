var CACHE='arzanro-ios-v20';
var SHELL=['./','index.html','app.js?v=20','core.js?v=20','tapsi-style.js','glyphs.js','fonts.css','manifest.webmanifest','maplibre/maplibre-gl.js','maplibre/maplibre-gl.css','maplibre/mapbox-gl-rtl-text.js'];
self.addEventListener('install',function(e){
  e.waitUntil(caches.open(CACHE).then(function(c){
    return c.addAll(SHELL.map(function(u){return new Request(u,{cache:'reload'});}));
  }).then(function(){return self.skipWaiting();}));
});
self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(ks){
    return Promise.all(ks.filter(function(k){return k!==CACHE;}).map(function(k){return caches.delete(k);}));
  }).then(function(){return self.clients.claim();}).then(function(){
    return self.clients.matchAll({type:'window'});
  }).then(function(clients){
    clients.forEach(function(client){
      try{ if(new URL(client.url).origin===location.origin) client.navigate(client.url); }catch(err){}
    });
  }));
});
self.addEventListener('fetch',function(e){
  if(e.request.method!=='GET')return;
  var u=new URL(e.request.url);
  if(u.origin!==location.origin)return; /* tiles/prices: network only */
  var isHtml=e.request.mode==='navigate'||/\.html$/.test(u.pathname)||u.pathname.endsWith('/');
  var isCode=/\.(js|css|webmanifest)$/.test(u.pathname);
  if(isHtml||isCode){
    /* Network-first, bypassing HTTP cache, so updates are never stale. */
    e.respondWith(fetch(e.request,{cache:'no-store'}).then(function(r){
      if(r.ok){var cp=r.clone();caches.open(CACHE).then(function(c){c.put(e.request,cp);});}
      return r;
    }).catch(function(){
      return caches.match(e.request,{ignoreSearch:true}).then(function(hit){
        return hit||caches.match('index.html');
      });
    }));
    return;
  }
  e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(function(hit){
    return hit||fetch(e.request).then(function(r){
      if(r.ok){var cp=r.clone();caches.open(CACHE).then(function(c){c.put(e.request,cp);});}
      return r;
    });
  }));
});
