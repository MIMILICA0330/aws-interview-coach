// 通信できるときは常に最新のファイルを取りに行き、そのコピーを端末に保存します。
// 圏外のときだけ保存済みのコピーを使うので、内容を更新しても古いまま残りません。
const CACHE_NAME = "dc-english-coach-v10";
const ASSETS = ["./", "./index.html", "./styles.css", "./fixes.css", "./access.js", "./content.js", "./audio-files.js", "./audio-tracks.js", "./app.js", "./manifest.webmanifest", "./icon.svg"];
self.addEventListener("install", (event) => { self.skipWaiting(); event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))); });
self.addEventListener("activate", (event) => event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // 音声ファイルはアプリ側で端末に保存するので、ここでは扱いません（iPhoneの音声再生と相性が悪いため）。
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/audio/")) return;
  // ブラウザの一時保存（最大10分ほど古いことがある）を使わず、毎回サーバーに最新かを確かめます。
  const fresh = request.mode === "navigate" ? fetch(request) : fetch(request.url, { cache: "no-cache" });
  event.respondWith(fresh.then((response) => {
    if (response.ok) { const copy = response.clone(); caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)); }
    return response;
  }).catch(() => caches.match(request, { ignoreSearch: true })));
});
