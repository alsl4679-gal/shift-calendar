// 앱 화면 파일만 캐시 (Supabase 데이터는 앱이 따로 저장본 관리)
// 저장된 파일을 먼저 쓰고 뒤에서 새 파일을 받습니다. 배포할 때 VERSION을 올리면 새 버전이 설치돼요.
const VERSION = 'v31';
const CACHE = `shift-calendar-${VERSION}`;
const ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './js/shift.js',
  './js/config.js',
  './js/holidays.js',
  './vendor/supabase.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase 요청은 그대로 통과
  // 저장된 파일 먼저 → 신호가 약해도 화면이 바로 뜸. 뒤에서 새 파일을 받아 저장 (다음 실행부터 반영)
  const key = e.request.mode === 'navigate' ? './index.html' : e.request;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key, { ignoreSearch: e.request.mode === 'navigate' });
    const net = fetch(e.request).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { e.waitUntil(net); return cached; }
    return (await net) || (await cache.match('./index.html')) || Response.error();
  })());
});
