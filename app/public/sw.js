/*
 * GlucareHub service worker: Web Push only (no caching – the app is always fresh). The payload (JSON from the backend) carries the
 * title and body in the recipient's language and unit, the action buttons and a token for POST <act> ("On it" / "Snooze") – the
 * buttons work without opening the app and without a signed-in session (the recipient may have no account).
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: event.data ? event.data.text() : 'GlucareHub' }; }
  const title = data.title || 'GlucareHub';
  const options = {
    body: data.body || '',
    tag: data.tag || 'glucarehub',
    renotify: !!data.renotify,
    requireInteraction: data.kind === 'alert',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    lang: data.locale || 'pl',
    data,
    actions: Array.isArray(data.actions) ? data.actions.slice(0, 2).map((a) => ({ action: a.action, title: a.title })) : [],
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {};
  const action = event.action;
  event.notification.close();
  if ((action === 'ack' || action === 'snooze') && data.act && data.token) {
    const pl = (data.locale || 'pl').startsWith('pl');
    event.waitUntil(
      fetch(data.act, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: data.token, action }) })
        .then((r) => r.json().catch(() => ({})))
        .then((j) => self.registration.showNotification('GlucareHub', { body: j.message || (pl ? 'Zapisano.' : 'Saved.'), tag: `${data.tag || 'glucarehub'}-done`, icon: '/icon-192.png', data: { url: data.url } }))
        .catch(() => self.registration.showNotification('GlucareHub', { body: pl ? 'Nie udało się zapisać – otwórz aplikację.' : 'Could not save – open the app.', tag: `${data.tag || 'glucarehub'}-done`, icon: '/icon-192.png', data: { url: data.url } })),
    );
    return;
  }
  const url = data.url || '/dashboard';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          c.navigate && c.navigate(url).catch(() => {});
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
