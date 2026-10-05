/*
 * GlucareHub service worker: ONLY Web Push (the "install the app" step of Pierwsze kroki subscribes this browser to push).
 * No fetch handler on purpose: nothing is cached offline, the app always loads fresh from the server (live glucose data must not be stale).
 * Registered lazily, when the owner turns notifications on (src/features/account/onboarding/push.ts), never at app start.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'GlucareHub';
  const options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    data: { url: data.url || '/dashboard' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/dashboard', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url.startsWith(self.location.origin) && 'focus' in c);
      if (open) return open.navigate ? open.navigate(url).then((c) => (c || open).focus()) : open.focus();
      return self.clients.openWindow(url);
    }),
  );
});
