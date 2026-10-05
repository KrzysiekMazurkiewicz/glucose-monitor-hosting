/*
 * GlucareHub service worker: ONLY Web Push. No `fetch` event handler on purpose and no offline storage: the app always loads fresh from the
 * server (live glucose data must not be stale). Registered lazily, when the owner turns notifications on (src/lib/push.ts), never at app start.
 * The push payload (JSON from the backend, services/alerts.ts pushPayload) carries the title and body in the recipient's language and unit,
 * the action buttons and a token for POST <act> ("On it" / "Snooze"): the buttons work without opening the app and without a signed-in
 * session (the recipient may have no account). A tap on the notification itself opens the app at `url`.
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
  // "On it" / "Snooze" buttons: answer the backend with the token from the payload, then tell the person what was saved
  if ((action === 'ack' || action === 'snooze') && data.act && data.token) {
    const pl = (data.locale || 'pl').startsWith('pl');
    const done = (body) => self.registration.showNotification('GlucareHub', { body, tag: `${data.tag || 'glucarehub'}-done`, icon: '/icon-192.png', data: { url: data.url } });
    event.waitUntil(
      fetch(data.act, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: data.token, action }) })
        .then((r) => r.json().catch(() => ({})))
        .then((j) => done(j.message || (pl ? 'Zapisano.' : 'Saved.')))
        .catch(() => done(pl ? 'Nie udało się zapisać – otwórz aplikację.' : 'Could not save – open the app.')),
    );
    return;
  }
  // a tap on the notification: focus an open window of the app (navigating it to `url`), otherwise open a new one
  const url = new URL(data.url || '/dashboard', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url.startsWith(self.location.origin) && 'focus' in c);
      if (open) return open.navigate ? open.navigate(url).then((c) => (c || open).focus(), () => open.focus()) : open.focus();
      return self.clients.openWindow(url);
    }),
  );
});
