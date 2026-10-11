/*
 * GlucareHub service worker: ONLY Web Push. No `fetch` event handler on purpose and no offline storage: the app always loads fresh from the
 * server (live glucose data must not be stale). Registered lazily, when the owner turns notifications on (src/lib/push.ts), never at app start.
 * The push payload (JSON from the backend, services/alerts.ts pushPayload) carries the title and body in the recipient's language and unit,
 * the action buttons and a token for POST <act> ("On it" / "Snooze"): the buttons work without opening the app and without a signed-in
 * session (the recipient may have no account). A tap on the notification itself opens the app at `url` (a page of this origin only, otherwise /dashboard).
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/**
 * a tap opens a page of THIS app only: the URL comes from the payload, so anything off-origin (or unparsable) falls back to the dashboard.
 * Only http(s): `blob:https://<this origin>/…` and `filesystem:` URLs report this origin too, yet are not pages of the app.
 */
const ownUrl = (raw) => {
  const home = new URL('/dashboard', self.location.origin).href;
  try {
    const u = new URL(raw || '/dashboard', self.location.origin);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === self.location.origin ? u.href : home;
  } catch {
    return home;
  }
};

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
    // fallback texts in the language of the alarm (the server's own answer is already in the language of the person who pressed)
    const lang = String(data.locale || 'pl').slice(0, 2);
    const say = (pl, en, de) => (lang === 'pl' ? pl : lang === 'de' ? de : en);
    const done = (body) => self.registration.showNotification('GlucareHub', { body, tag: `${data.tag || 'glucarehub'}-done`, icon: '/icon-192.png', data: { url: ownUrl(data.url) } });
    event.waitUntil(
      fetch(data.act, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: data.token, action }) })
        // an HTTP error (expired link 401, rate limit 429, API restarting: nginx 502 HTML) is a failure, never "Saved": the alarm keeps repeating and nobody is told
        .then((r) => (r.ok ? r.json().catch(() => ({})) : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((j) => done(j.message || say('Zapisano.', 'Saved.', 'Gespeichert.')))
        .catch(() => done(say('Nie udało się zapisać – otwórz aplikację.', 'Could not save – open the app.', 'Speichern fehlgeschlagen – öffne die App.'))),
    );
    return;
  }
  // a tap on the notification: focus an open window of the app (navigating it to `url`), otherwise open a new one; a window that cannot be
  // navigated or focused (not controlled by this worker, closed meanwhile) is not a dead end: the app opens in a new window instead
  const url = ownUrl(data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url.startsWith(self.location.origin) && 'focus' in c);
      if (!open) return self.clients.openWindow(url);
      const go = open.navigate ? open.navigate(url).then((c) => (c || open).focus()) : open.focus();
      return go.catch(() => self.clients.openWindow(url));
    }),
  );
});
