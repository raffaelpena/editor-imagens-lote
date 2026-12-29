// Incrementar a versão sempre que um arquivo do editor mudar.
const scope = self.registration.scope;
const prefix = 'editor-imagens-lote:' + scope + ':';
const cacheName = prefix + 'v59';
const shell = [
  'index.html', 'manifest.webmanifest', 'icons/192.png', 'icons/512.png',
  'src/styles.css', 'src/app.js', 'src/storage/idb.js',
  'src/catalog/model.js', 'src/catalog/storage.js', 'src/catalog/ui.js',
  'src/ficha/categories.js', 'src/ficha/wms-rules.js', 'src/ficha/query-expander.js', 'src/ficha/ssrf-guard.js', 'src/ficha/model.js', 'src/ficha/storage.js', 'src/ficha/service.js', 'src/ficha/ui.js',
  'src/cloud/sync-model.js', 'src/cloud/sync-transport.js', 'src/cloud/sync-queue.js', 'src/cloud/sync-records.js', 'src/cloud/sync-executor.js',
  'src/cloud/media.js', 'src/cloud/media-queue.js', 'src/cloud/config.js', 'src/cloud/auth.js', 'src/cloud/account.js',
  'src/core/sku.js', 'src/core/rules.js', 'src/core/image-processor.js', 'src/core/image-fetcher.js', 'src/core/background-removal.js', 'src/core/gemini-photo.js', 'src/core/projects.js',
  'src/core/zip-builder.js', 'src/core/csv-exporter.js',
].map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  // Sem skipWaiting: a versão anterior permanece nas abas em uso.
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(shell.map(url => new Request(url, { cache: 'reload' })))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') url.search = '';
  const key = url.href === scope ? shell[0] : url.href;
  if (!shell.includes(key)) return;
  event.respondWith(caches.match(key, { cacheName })
    .catch(() => undefined)
    .then(response => response || fetch(request)));
});
