// Network first (so a push shows up on the next load), cache when offline or slow.
// kai4avaya.github.io is shared by other projects: only touch caches with our prefix.
const PREFIX = 'whiteboard-';
const CACHE = PREFIX + 'v3';
const SHELL = [
  './', 'tailwind.css', 'mobile.css', 'pwa.js', 'collab.js', 'convert.js', 'manifest.webmanifest',
  'fonts/inter.woff2', 'fonts/jetbrains-mono.woff2',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;

  const key = request.mode === 'navigate' ? './' : request;
  const network = (async () => {
    const response = await fetch(request.url, { cache: 'no-cache' });
    if (response.ok) await (await caches.open(CACHE)).put(key, response.clone());
    return response;
  })();
  event.waitUntil(network.catch(() => {}));

  event.respondWith((async () => {
    const cached = await (await caches.open(CACHE)).match(key, { ignoreSearch: true });
    if (!cached) return network;
    const timeout = new Promise(resolve => setTimeout(resolve, 2500, cached));
    return Promise.race([network.catch(() => cached), timeout]);
  })());
});
