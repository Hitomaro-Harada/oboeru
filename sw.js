// アプリの画面ファイルを端末に保存して、すぐ起動できるようにする
const CACHE = 'oboeru-v1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'store.js', 'fsrs.js', 'config.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.50.0/dist/umd/supabase.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = u.origin === location.origin;
  const cdn = u.hostname === 'cdn.jsdelivr.net';
  if (!own && !cdn) return; // Supabase への通信はそのまま
  // 保存済みのものをすぐ返し、裏で新しい版を取ってくる
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: own });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
