// Backstage phone app: shows notifications from Backstage (server/push.js), even with the app closed.
// It does nothing else: no caching, so the app always loads the current version.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Backstage', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Backstage', {
    body: d.body || '',
    tag: d.tag || undefined,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: d.url || '/phone/' },
  }));
});

// Tapping one opens the app on the right tab (Chat or Monitor).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/phone/', self.location.origin).href;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = open.find((c) => new URL(c.url).pathname.startsWith('/phone'));
    if (app) {
      app.postMessage({ type: 'open', url });
      return app.focus();
    }
    return self.clients.openWindow(url);
  })());
});
