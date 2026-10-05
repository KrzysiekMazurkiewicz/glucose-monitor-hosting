/**
 * The e-mails sent by the backend link to the hash routes `/#/auth/verify?token=…` (backend/openapi, services/auth.ts) and `/#/alerts/act?token=…`,
 * while this app uses path routes (react-router createBrowserRouter). Before the router is created the hash form is
 * rewritten IN PLACE (history.replaceState – no extra history entry) to the path form `/auth/verify?token=…`,
 * so both URLs reach the same screen. Only this explicit allow-list is rewritten; other hashes stay in-page anchors.
 */
export function normalizeHashRoute(w: Pick<Window, 'location' | 'history'> = window): boolean {
  // the alarm e-mail (P15) links to /#/alerts/act?token=…&action=ack the same way
  const m = /^#\/(auth\/verify|alerts\/act)(?:\?(.*))?$/.exec(w.location.hash);
  if (!m) return false;
  const params = new URLSearchParams(w.location.search);
  for (const [k, v] of new URLSearchParams(m[2] ?? '')) params.set(k, v);
  const qs = params.toString();
  w.history.replaceState(null, '', `/${m[1]}${qs ? `?${qs}` : ''}`);
  return true;
}
