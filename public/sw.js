self.addEventListener('push', (event) => {
  const data = (() => {
    try { return event.data ? event.data.json() : {}; }
    catch { return { title: 'Daylight reminder', body: event.data?.text() || 'A task is due.' }; }
  })();
  event.waitUntil(self.registration.showNotification(data.title || 'Task due now', {
    body: data.body || 'A task is due.',
    icon: '/favicon.svg',
    badge: '/favicon.svg',
    tag: data.tag || 'daylight-due-task',
    data: { url: data.url || '/' },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) return existing.focus();
    return self.clients.openWindow(event.notification.data?.url || '/');
  }));
});
