// Service Worker：アプリのファイルを端末に保存し、通信がなくても全機能が動くようにする
//
// ★ アプリのファイル（index.html / styles.css / manifest.webmanifest / icons/ / src/）を変えたら、
//    VERSION を1つ上げること。上げないと、iPhone に入っている古い版が使われ続ける。
//    （pre-commit フック tools/hooks/pre-commit が、上げ忘れたコミットを止める）
const VERSION = 1;
const CACHE = `nomikai-v${VERSION}`;

// 保存するファイルの一覧。ファイルを増やしたらここにも足す（test/sw.test.js が漏れを検出する）
const FILES = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'src/app.js',
  'src/pwa.js',
  'src/ui.js',
  'src/db.js',
  'src/calc.js',
  'src/settle.js',
  'src/timeline.js',
  'src/screens/home.js',
  'src/screens/event.js',
  'src/screens/setup.js',
  'src/screens/live.js',
  'src/screens/cash.js',
  'src/screens/bill.js',
  'src/screens/result.js',
];

self.addEventListener('install', (e) => {
  // ブラウザの HTTP キャッシュを通さずに取り直す（古いファイルを新しい版として保存しないため）
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))),
  );
  // 新しい版は、画面の「更新」が押されるまで待機する（記録の途中で入れ替わらないように）
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('nomikai-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
  if (e.data === 'GET_VERSION') e.ports[0]?.postMessage(VERSION);
});

// 保存してあるファイルを先に使う（通信がなくても動く）。無いものだけ通信で取る
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const index = await cache.match('./');
      if (index) return index;
    }
    return fetch(req);
  })());
});
