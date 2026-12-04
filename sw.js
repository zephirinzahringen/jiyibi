/**
 * Service Worker：只缓存「代码外壳」，绝不碰账本数据。
 * 账本在 IndexedDB，由 IndexedDbAdapter 管理，与 Cache Storage 完全隔离。
 *
 * ⚠️ 维护规则：改动下面 SHELL 清单或任何被缓存的文件后，
 *    必须把 CACHE_NAME 的版本号 +1（v7 → v8 …），否则老缓存不会刷新。
 *    同时把 app.js 里的 APP_VERSION +1，方便在设置页确认手机上的版本。
 *    见 docs/04-更新手机App-操作指南.md。
 *
 * v1.4.0 新增 core/amount-expr.js 与 ui/date-picker.js，两个都要进 SHELL。
 * v1.5.0 / v1.5.1 均为同名覆盖，SHELL 无增减，只 bump 缓存版本。
 */
const CACHE_NAME = 'jiyibi-shell-v7';

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles.css',
  './app.js',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
  './core/models.js',
  './core/schema.js',
  './core/repository.js',
  './core/statistics.js',
  './core/backup.js',
  './core/recurring.js',
  './core/amount-expr.js',
  './storage/adapter.js',
  './storage/indexeddb-adapter.js',
  './ui/tabs.js',
  './ui/format.js',
  './ui/charts.js',
  './ui/backup-ui.js',
  './ui/date-picker.js'
];

const PREFIX = 'jiyibi-shell-';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// cache-first + 后台回源更新：断网可开，联网时下次打开拿到新版本
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
