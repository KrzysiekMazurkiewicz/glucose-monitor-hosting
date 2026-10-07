/**
 * The e-mails sent by the backend link to the hash routes `/#/auth/verify?token=…`, `/#/auth/verify-email?token=…` (backend/openapi, services/auth.ts) and `/#/alerts/act?token=…`,
 * while this app uses path routes (react-router createBrowserRouter). Before the router is created the hash form is
 * rewritten IN PLACE (history.replaceState – no extra history entry) to the path form `/auth/verify?token=…`,
 * so both URLs reach the same screen. Only this explicit allow-list is rewritten; other hashes stay in-page anchors.
 *
 * The alarm token (`/alerts/act`, valid 48 h: it can acknowledge, snooze and undo an alarm without signing in) does NOT stay in the query: the address
 * becomes the Referer of every later request of the page (the lazy page chunk, the API call) and the web server's access log writes the Referer.
 * It moves to the URL fragment (`/alerts/act?action=ack#token=…`): a fragment is never sent to the server, never part of a Referer, and survives a reload.
 */
const ALERT_ACT = '/alerts/act';

/** the address of the alarm page with `token` taken out of `params` into the fragment */
function alertActUrl(params: URLSearchParams): string {
  const token = params.get('token');
  params.delete('token');
  const qs = params.toString();
  return `${ALERT_ACT}${qs ? `?${qs}` : ''}${token ? `#token=${encodeURIComponent(token)}` : ''}`;
}

export function normalizeHashRoute(w: Pick<Window, 'location' | 'history'> = window): boolean {
  // the alarm e-mail (P15) links to /#/alerts/act?token=…&action=ack the same way
  const m = /^#\/(auth\/verify|auth\/verify-email|alerts\/act)(?:\?(.*))?$/.exec(w.location.hash);
  if (m) {
    const params = new URLSearchParams(w.location.search);
    for (const [k, v] of new URLSearchParams(m[2] ?? '')) params.set(k, v);
    const qs = params.toString();
    w.history.replaceState(null, '', m[1] === 'alerts/act' ? alertActUrl(params) : `/${m[1]}${qs ? `?${qs}` : ''}`);
    return true;
  }
  // the path form of the alarm link (a pasted address, an old bookmark) with the token in the query: it moves to the fragment too, before the page loads anything else
  if (w.location.pathname === ALERT_ACT && !w.location.hash) {
    const params = new URLSearchParams(w.location.search);
    if (params.has('token')) {
      w.history.replaceState(null, '', alertActUrl(params));
      return true;
    }
  }
  return false;
}
