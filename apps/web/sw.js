/*
 * Keeps the app itself on the device, so it opens without a connection.
 * It never stores or answers anything under /api: wallets, passes and admin data always come from the server,
 * and nothing is saved up here to be sent later. The build fills in the two values below.
 */
const VERSION = '__VERSION__';
const FILES = ['__FILES__'];
const CACHE = `atmos-app-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))));
});
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((name) => name.startsWith('atmos-app-') && name !== CACHE);
    await Promise.all(old.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});
// A new version waits until the person chooses to update, so a scan or form is never interrupted.
self.addEventListener('message', (event) => { if (event.data === 'update') void self.skipWaiting(); });

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== 'GET' || origin !== self.location.origin || /^\/(api|socket\.io|health)(\/|$)/.test(pathname)) return;
  const file = request.mode === 'navigate' ? '/index.html' : pathname;
  if (!FILES.includes(file)) return;
  event.respondWith(caches.open(CACHE).then(async (cache) => await cache.match(file) ?? fetch(request)));
});
