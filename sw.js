// Fast start on a slow e-ink browser: serve the app shell from cache, refresh it in the background.
// Playing with computers works offline; playing with friends needs the network.
// Every GitHub Pages project on this account shares one origin, and so one set of caches:
// only ever delete our own old versions, never another app's.
const PREFIX = 'eink-doudizhu-';
const CACHE = PREFIX + 'v3';
const ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/ai.js',
  './js/app.js',
  './js/cards.js',
  './js/game.js',
  './js/mqtt.js',
  './js/net.js',
  './js/room.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.indexOf(PREFIX) === 0 && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: true });
      const fresh = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => cached);
      event.waitUntil(fresh.catch(() => {}));
      return cached || fresh;
    }),
  );
});
