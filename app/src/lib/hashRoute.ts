/**
 * The e-mails sent by the backend link to the hash routes `/#/auth/verify?token=…`, `/#/auth/verify-email?token=…` (backend/openapi, services/auth.ts), `/#/alerts/act?token=…`
 * and – for a recipient of alarms (AUD-006) – `/#/alerts/confirm?token=…` (confirm the address) and `/#/alerts/unsubscribe?token=…` (the unsubscribe link of an alarm e-mail),
 * while this app uses path routes (react-router createBrowserRouter). Before the router is created the hash form is
 * rewritten IN PLACE (history.replaceState – no extra history entry) to the path form `/auth/verify?token=…`,
 * so both URLs reach the same screen. Only this explicit allow-list is rewritten; other hashes stay in-page anchors.
 *
 * The alarm token (`/alerts/act`, valid 48 h: it can acknowledge, snooze and undo an alarm without signing in) does NOT stay in the query: the address
 * becomes the Referer of every later request of the page (the lazy page chunk, the API call) and the web server's access log writes the Referer.
 * It moves to the URL fragment (`/alerts/act?action=ack#token=…`): a fragment is never sent to the server, never part of a Referer, and survives a reload.
 * The confirmation and unsubscribe tokens of a recipient (`/alerts/confirm`, `/alerts/unsubscribe`) move the same way.
 */
const TOKEN_PAGES = new Set(['/alerts/act', '/alerts/confirm', '/alerts/unsubscribe']);

/** the address of a token page with `token` taken out of `params` into the fragment */
function tokenPageUrl(path: string, params: URLSearchParams): string {
  const token = params.get('token');
  params.delete('token');
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}${token ? `#token=${encodeURIComponent(token)}` : ''}`;
}

export function normalizeHashRoute(w: Pick<Window, 'location' | 'history'> = window): boolean {
  // the alarm e-mail (P15) links to /#/alerts/act?token=…&action=ack the same way; the recipient's confirmation and unsubscribe links (AUD-006) too
  const m = /^#\/(auth\/verify|auth\/verify-email|alerts\/act|alerts\/confirm|alerts\/unsubscribe)(?:\?(.*))?$/.exec(w.location.hash);
  if (m) {
    const params = new URLSearchParams(w.location.search);
    for (const [k, v] of new URLSearchParams(m[2] ?? '')) params.set(k, v);
    const qs = params.toString();
    const path = `/${m[1]}`;
    w.history.replaceState(null, '', TOKEN_PAGES.has(path) ? tokenPageUrl(path, params) : `${path}${qs ? `?${qs}` : ''}`);
    return true;
  }
  // the path form of a token link (a pasted address, an old bookmark) with the token in the query: it moves to the fragment too, before the page loads anything else
  if (TOKEN_PAGES.has(w.location.pathname) && !w.location.hash) {
    const params = new URLSearchParams(w.location.search);
    if (params.has('token')) {
      w.history.replaceState(null, '', tokenPageUrl(w.location.pathname, params));
      return true;
    }
  }
  return false;
}
