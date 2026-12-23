/**
 * RECSY service worker: shows an offline page when a page load fails.
 *
 * Only page navigations are handled, always from the network first. Nothing else is cached, so a deploy is
 * never hidden by an old copy. To remove it, ship a version of this file that calls
 * `self.registration.unregister()`.
 */
const CACHE = 'recsy-offline-v1';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(OFFLINE_URL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      // Starts the page request while the worker boots, so it adds no wait to page loads.
      .then(() => self.registration.navigationPreload?.enable())
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    Promise.resolve(event.preloadResponse)
      .then((preloaded) => preloaded || fetch(event.request))
      .catch(() => caches.match(OFFLINE_URL)),
  );
});
