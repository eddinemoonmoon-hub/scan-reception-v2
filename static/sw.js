// PMD Reception — Service Worker v16 (Ultra-Fast 0ms App Shell & Offline-First)
var CACHE_NAME = 'pmd-reception-v16';
var STATIC_ASSETS = [
  '/static/css/app.css',
  '/static/js/app.js',
  '/static/js/queue.js',
  '/static/js/scanner.js',
  '/static/js/scanner-inv.js',
  '/static/js/scanner-eco.js',
  '/static/manifest.json',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png'
];
var HTML_PAGES = [
  '/',
  '/scan',
  '/log',
  '/verify',
  '/verify/scan',
  '/verify/log',
  '/economat',
  '/economat/scan',
  '/economat/log'
];

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      cache.addAll(STATIC_ASSETS);
      return cache.addAll(HTML_PAGES);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(k) { return k !== CACHE_NAME; })
            .map(function(k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function(event) {
  var url = event.request.url;

  // Never cache API calls - return standard offline JSON on failure
  if (url.includes('/api/')) {
    event.respondWith(
      fetch(event.request).catch(function() {
        return new Response(
          JSON.stringify({ success: false, message: 'Hors ligne', active: false, is_offline: true }),
          { headers: { 'Content-Type': 'application/json' } }
        );
      })
    );
    return;
  }

  // Never cache admin routes
  if (url.includes('/admin')) {
    event.respondWith(fetch(event.request));
    return;
  }

  // HTML Navigation Pages — Instant Cache First with Background Update (0ms opening)
  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.match(event.request).then(function(cached) {
        var networkFetch = fetch(event.request).then(function(response) {
          if (response && response.status === 200) {
            var clone = response.clone();
            caches.open(CACHE_NAME).then(function(cache) {
              cache.put(event.request, clone);
            });
          }
          return response;
        }).catch(function() {
          return cached || caches.match('/');
        });

        // Return cached page immediately (0 ms); otherwise wait for network
        return cached || networkFetch;
      })
    );
    return;
  }

  // Static assets — Stale-While-Revalidate
  event.respondWith(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.match(event.request).then(function(cached) {
        var fetchPromise = fetch(event.request).then(function(response) {
          if (response && response.status === 200) {
            cache.put(event.request, response.clone());
          }
          return response;
        }).catch(function() {
          return cached;
        });
        return cached || fetchPromise;
      });
    })
  );
});