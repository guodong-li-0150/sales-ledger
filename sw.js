// 卖出记录 · 离线缓存（v3）
// 策略：始终以网络为准（cache: 'no-store' 绕过 HTTP 缓存），断网或超时才用缓存兜底；
// 每次发布新版本（CACHE 常量变化）会自动清掉旧缓存并重新拉取最新文件。
const CACHE = 'sales-ledger-v10';
const ASSETS = ['./', './index.html', './app.js', './api-shim.js', './manifest.webmanifest', './icon.svg', './version.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(ASSETS.map((u) => fetch(u, { cache: 'reload' }).then((r) => r.ok ? c.put(u, r) : null).catch(() => null))))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return; // 接口不缓存
  // 页面与静态资源：网络优先（强制绕过 HTTP 缓存），失败回退缓存
  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then((res) => {
        if (res.ok && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match('./index.html', { ignoreSearch: true })))
  );
});
