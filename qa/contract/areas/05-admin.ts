import { check, show, call, ctrl, waitFor, isProblem, specRequired, ADMIN, S, jwts, idem, sub, PASSWORD } from '../common.ts';
export const name = 'admin: login TOTP, /me, uprawnienia';
export async function run() {
  const code = async (): Promise<string> => (await ctrl('/totp')).code;
  const c0 = await code();
  S.firstTotp = c0;
  check('admin', 'zły hasło → 401 invalid_credentials', isProblem(await call('admin login zły hasło', 'POST', '/v1/admin/login', { body: { email: ADMIN.email, password: 'wrong-password-xx', totp: c0 } }), 401, 'invalid_credentials'));
  const wrong = c0 === '123456' ? '654321' : '123456';
  check('admin', 'zły kod TOTP → 401 totp_required', isProblem(await call('admin login zły TOTP', 'POST', '/v1/admin/login', { body: { email: ADMIN.email, password: ADMIN.password, totp: wrong } }), 401, 'totp_required'));
  const l3 = await call('admin login bez totp', 'POST', '/v1/admin/login', { body: { email: ADMIN.email, password: ADMIN.password } });
  check('admin', 'brak pola totp → 422 validation_error, errors[0].field = totp', isProblem(l3, 422, 'validation_error') && l3.body?.errors?.[0]?.field === 'totp', show(l3.body?.errors));
  check('admin', 'totp "abcdef" → 422 validation_error', isProblem(await call('admin login totp nie-cyfry', 'POST', '/v1/admin/login', { body: { email: ADMIN.email, password: ADMIN.password, totp: 'abcdef' } }), 422, 'validation_error'));
  check('admin', 'konto klienta na /admin/login → 401 invalid_credentials', isProblem(await call('admin login konto klienta', 'POST', '/v1/admin/login', { body: { email: S.A.email, password: PASSWORD, totp: c0 } }), 401, 'invalid_credentials'));
  const ok = await call('admin login OK', 'POST', '/v1/admin/login', { body: { email: ADMIN.email, password: ADMIN.password, totp: c0 } });
  S.adminToken = ok.body?.session?.token; jwts.push(S.adminToken);
  check('admin', 'poprawne hasło + TOTP → 200 {session{Bearer, expiresAt}}', ok.status === 200 && ok.body?.session?.tokenType === 'Bearer', show(Object.keys(ok.body ?? {})));
  const exp = Date.parse(ok.body?.session?.expiresAt) - Date.now();
  check('admin', 'sesja admina ważna ≈2 h (115–125 min)', exp > 115 * 60_000 && exp < 125 * 60_000, `${Math.round(exp / 60000)} min`);
  check('admin', 'ten sam kod TOTP drugi raz → 401 totp_required (anty-replay)', isProblem(await call('admin login replay TOTP', 'POST', '/v1/admin/login', { body: { email: ADMIN.email, password: ADMIN.password, totp: c0 } }), 401, 'totp_required'));
  check('admin', 'admin na /auth/login → 401 invalid_credentials', isProblem(await call('admin /auth/login', 'POST', '/v1/auth/login', { body: { email: ADMIN.email, password: ADMIN.password } }), 401, 'invalid_credentials'));
  const am = await call('admin /me', 'GET', '/v1/me', { token: S.adminToken, role: 'admin' });
  check('me', 'admin /me → role admin; status/subscription/instance = null; wszystkie klucze Me.required obecne', am.status === 200 && am.body?.role === 'admin' && specRequired('Me').every((k) => k in am.body) && am.body.status === null && am.body.subscription === null && am.body.instance === null, show(am.body));
  check('admin', 'admin na /me/subscription → 403 forbidden', isProblem(await call('admin /me/subscription', 'GET', '/v1/me/subscription', { token: S.adminToken, role: 'admin' }), 403, 'forbidden'));
  check('admin', 'admin na POST /checkout → 403 forbidden', isProblem(await call('admin /checkout', 'POST', '/v1/checkout', { token: S.adminToken, role: 'admin', key: idem('co'), body: { planId: 'standard-month-pln', subdomain: sub('adm'), apiSecret: 'abcdefghijklmnop' } }), 403, 'forbidden'));
  check('admin', 'klient na /admin/accounts → 403 admin_2fa_required', isProblem(await call('klient /admin/accounts', 'GET', '/v1/admin/accounts', { token: S.A.token }), 403, 'admin_2fa_required'));
  check('admin', '/admin/accounts bez tokenu → 401 unauthorized', isProblem(await call('bez tokenu /admin/accounts', 'GET', '/v1/admin/accounts'), 401, 'unauthorized'));
  void waitFor;
}
