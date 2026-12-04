/* Taaza Staff / Admin app — service worker.
 *
 * Registered by staff.html (scope /staff) and admin.html (scope /admin).
 *
 * 1. Network-first caching: when online, staff ALWAYS get the latest
 *    page, scripts and menu. The cache is only a fallback so the app
 *    still opens when Wi-Fi/data drops.
 * 2. Push: shows "new order" notifications sent by /api/notify, even
 *    when the app is closed.
 *
 * Supabase (orders, tables, sales) is never cached here: live data
 * always goes straight to the database.
 */
var CACHE = 'taaza-staff-v3';
var IS_STAFF = /\/staff$/.test(self.registration.scope.replace(/\/$/, ''));
var PRECACHE = IS_STAFF
  ? ['/staff', '/js/staff-config.js?v=1', '/js/supabase-config.js?v=2', '/js/supabase-sync.js?v=5',
     '/images/app/icon-192.png', '/images/logo-dark.png']
  : ['/admin', '/css/style.css', '/js/script.js?v=2', '/js/weather.js?v=2', '/js/staff-config.js?v=1',
     '/js/supabase-config.js?v=2', '/js/supabase-sync.js?v=5', '/images/logo-dark.png', '/images/app/icon-192.png'];
var HOME = IS_STAFF ? '/staff' : '/admin';

/* Cross-origin hosts whose files are safe to keep for offline use
   (the supabase-js library and Google Fonts). */
var CACHEABLE_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(PRECACHE); })
      .catch(function () {})            /* a missing file must not block install */
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return k.indexOf('taaza-staff-') === 0 && k !== CACHE;
      }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  var sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && CACHEABLE_HOSTS.indexOf(url.hostname) === -1) return;  /* Supabase etc. */
  if (sameOrigin && url.pathname.indexOf('/api/') === 0) return;

  event.respondWith(
    fetch(req).then(function (res) {
      if (res && (res.ok || res.type === 'opaque')) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match(HOME);
        return Response.error();
      });
    })
  );
});

/* ---------- Push notifications ---------- */
self.addEventListener('push', function (event) {
  var msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch (e) { msg = { body: event.data && event.data.text() }; }
  var title = msg.title || 'Taaza Resort';
  event.waitUntil(self.registration.showNotification(title, {
    body: msg.body || 'New order',
    tag: msg.tag || 'taaza-order',
    renotify: true,
    icon: '/images/app/icon-192.png',
    badge: '/images/app/icon-192.png',
    vibrate: [250, 120, 250, 120, 400],
    data: { url: msg.url || '/staff#live' }
  }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var target = (event.notification.data && event.notification.data.url) || '/staff#live';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (new URL(c.url).pathname.indexOf('/staff') === 0 && 'focus' in c) {
          c.postMessage({ type: 'open', url: target });
          return c.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
