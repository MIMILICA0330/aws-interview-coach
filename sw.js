// 通信できるときは常に最新のファイルを取りに行き、そのコピーを端末に保存します。
// 圏外のときだけ保存済みのコピーを使うので、内容を更新しても古いまま残りません。
const CACHE_NAME = "dc-english-coach-v1";
const ASSETS = ["./", "./index.html", "./styles.css", "./fixes.css", "./access.js", "./content.js", "./app.js", "./manifest.webmanifest", "./icon.svg"];
self.addEventListener("install", (event) => { self.skipWaiting(); event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))); });
self.addEventListener("activate", (event) => event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(fetch(request).then((response) => {
    if (response.ok) { const copy = response.clone(); caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)); }
    return response;
  }).catch(() => caches.match(request, { ignoreSearch: true })));
});
