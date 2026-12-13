// Daylight's service worker: reminder notifications, and an offline copy of the app itself.
// Only this site's own page and build files are cached. Task data comes from Supabase (another
// origin) and is never cached here; the app keeps its own offline copy of your tasks.
const SHELL_CACHE = 'daylight-shell-v1';
const MAX_CACHED_ASSETS = 80;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith('daylight-shell-') && name !== SHELL_CACHE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

async function trimAssets(cache) {
  const keys = await cache.keys();
  const assets = keys.filter((request) => new URL(request.url).pathname.startsWith('/assets/'));
  await Promise.all(assets.slice(0, Math.max(0, assets.length - MAX_CACHED_ASSETS)).map((request) => cache.delete(request)));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // The page: always the newest when online, the last copy when offline.
    event.respondWith(fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy)));
      }
      return response;
    }).catch(() => caches.match('/').then((cached) => cached || Response.error())));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    // Build files have a content hash in their name, so a cached copy is never out of date.
    event.respondWith(caches.open(SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(request, response.clone()).then(() => trimAssets(cache)));
      return response;
    }));
  }
});

self.addEventListener('push', (event) => {
  const data = (() => {
    try { return event.data ? event.data.json() : {}; }
    catch { return { title: 'Daylight reminder', body: event.data?.text() || 'A task is due.' }; }
  })();
  event.waitUntil(self.registration.showNotification(data.title || 'Task reminder', {
    body: data.body || 'A task is due.',
    icon: '/favicon.svg',
    badge: '/favicon.svg',
    tag: data.tag || 'daylight-due-task',
    data: { url: data.url || '/' },
  }));
});

// Clicking a reminder opens its task: in the open Daylight tab if there is one (without reloading
// it, so nothing typed there is lost), otherwise in a new tab.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      existing.postMessage({ type: 'daylight-open-link', url });
      return existing.focus();
    }
    return self.clients.openWindow(url);
  }));
});
