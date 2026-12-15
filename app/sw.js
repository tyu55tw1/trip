// 出遊規劃的離線快取：每次打開先抓網路上的新版（改完不用重裝），抓不到就用手機裡存的那一份。
// 只快取程式本身（同一個網址底下的檔案），金鑰、家的地址、行程存在 localStorage，Gemini 不經過這裡。
const CACHE = "tripapp-v0.5";
const SHELL = ["./", "index.html", "ui.css", "app.css", "app.js", "manifest.json", "icons/icon-192.png", "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith("tripapp-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 4000);   // 網路很慢時 4 秒就改用手機裡的
      const r = await fetch(e.request, {cache: "no-cache", signal: ctl.signal});
      clearTimeout(t);
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(e.request, {ignoreSearch: true});
      if (hit) return hit;
      throw err;
    }
  })());
});
