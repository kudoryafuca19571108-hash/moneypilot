// Service Worker: アプリ本体（同一オリジンの静的ファイル）だけをキャッシュし、オフラインで起動できるようにする。
// 家計データは IndexedDB にあり、ここでは一切扱わない。外部オリジンへのリクエストは処理しない。
// リリース時は CACHE のバージョンを js/version.js の APP_VERSION と揃えて更新する。

// Service Worker 内にも SecurityGuard を入れる（同一オリジン以外への通信を止める）
importScripts('./js/security/guard.js');

const CACHE = 'moneypilot-v0.15.0';
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png',
  './js/security/guard.js', './js/security/pdf-worker.mjs',
  './js/app.js', './js/version.js', './js/platform.js', './js/services.js',
  './js/core/backup.js', './js/core/budget.js', './js/core/csv.js', './js/core/dates.js', './js/core/db.js', './js/core/forecast.js',
  './js/core/divcal.js', './js/core/books.js',
  './js/core/split.js', './js/core/insurance.js', './js/core/ids.js', './js/core/importer.js', './js/core/ledger.js', './js/core/money.js', './js/core/payslip.js', './js/core/recurring.js', './js/core/schema.js',
  './js/core/store.js', './js/core/suggest.js',
  './js/ui/charts.js', './js/ui/components.js', './js/ui/dom.js', './js/ui/icons.js', './js/ui/pdf.js',
  './js/views/accounts.js', './js/views/assets.js', './js/views/bonus.js', './js/views/budget.js', './js/views/categories.js',
  './js/views/dashboard.js', './js/views/dividends.js', './js/views/entry.js', './js/views/forecast.js', './js/views/import.js',
  './js/views/more.js', './js/views/payslips.js', './js/views/allowance.js', './js/views/insurance.js', './js/views/recurring.js', './js/views/reports.js', './js/views/rules.js', './js/views/settings.js',
  './js/views/templates.js', './js/views/transactions.js',
  // 給与明細 PDF の読み取り（pdf.js）。文字コード表 cmaps/ は使ったときにキャッシュする
  './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('moneypilot-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // キャッシュ優先（アプリ本体はバージョン単位で更新）。ナビゲーションは index.html を返す。
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      return (await cache.match('./index.html')) ?? fetch(req);
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && url.pathname.includes('/vendor/pdfjs/cmaps/')) await cache.put(req, res.clone());
    return res;
  })());
});
