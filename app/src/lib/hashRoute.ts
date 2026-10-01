/**
 * The e-mail sent by the backend links to the hash route `/#/auth/verify?token=…` (backend/openapi, services/auth.ts),
 * while this app uses path routes (react-router createBrowserRouter). Before the router is created the hash form is
 * rewritten IN PLACE (history.replaceState – no extra history entry) to the path form `/auth/verify?token=…`,
 * so both URLs reach the same screen. Only this explicit allow-list is rewritten; other hashes stay in-page anchors.
 */
export function normalizeHashRoute(w: Pick<Window, 'location' | 'history'> = window): boolean {
  const m = /^#\/auth\/verify(?:\?(.*))?$/.exec(w.location.hash);
  if (!m) return false;
  const params = new URLSearchParams(w.location.search);
  for (const [k, v] of new URLSearchParams(m[1] ?? '')) params.set(k, v);
  const qs = params.toString();
  w.history.replaceState(null, '', `/auth/verify${qs ? `?${qs}` : ''}`);
  return true;
}
