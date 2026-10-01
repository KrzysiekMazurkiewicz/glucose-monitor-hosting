import { check, call, isProblem, me, S, jwts, PASSWORD } from '../common.ts';
export const name = 'logout klienta i admina (unieważnienie tokenów)';
export async function run() {
  const { A, adminToken } = S;
  const ts = await me('A /me przed logout', A.token);
  const lo = await call('A logout', 'POST', '/v1/auth/logout', { token: A.token });
  check('logout', 'klient: POST /auth/logout → 204 bez ciała', lo.status === 204 && lo.bodyText === '', `status ${lo.status}`);
  const after = await me('A /me po logout', A.token);
  check('logout', 'klient: token po logout → 401 unauthorized', ts.status === 200 && isProblem(after, 401, 'unauthorized'), `${after.status}`);
  check('logout', 'klient: logout unieważnia WSZYSTKIE tokeny konta (także z magic-linku) → 401', isProblem(await me('A /me po logout (token z magic-linku)', A.magicSession), 401, 'unauthorized'));
  check('logout', 'klient: ponowny logout martwym tokenem → 401', isProblem(await call('A logout ponownie', 'POST', '/v1/auth/logout', { token: A.token }), 401, 'unauthorized'));
  check('logout', 'logout bez tokenu → 401', isProblem(await call('logout bez tokenu', 'POST', '/v1/auth/logout'), 401, 'unauthorized'));
  const rl = await call('A login hasłem po logout', 'POST', '/v1/auth/login', { body: { email: A.email, password: PASSWORD } });
  if (rl.body?.session?.token) jwts.push(rl.body.session.token);
  check('logout', 'klient: ponowne logowanie hasłem → 200 i nowy token działa', rl.status === 200 && (await me('A /me nowy token', rl.body.session.token)).status === 200);
  check('auth', 'złe hasło → 401 invalid_credentials', isProblem(await call('login złe hasło', 'POST', '/v1/auth/login', { body: { email: A.email, password: 'zle-haslo-123456' } }), 401, 'invalid_credentials'));

  const before = await call('admin /me przed logout', 'GET', '/v1/me', { token: adminToken, role: 'admin' });
  const alo = await call('admin logout', 'POST', '/v1/auth/logout', { token: adminToken, role: 'admin' });
  check('logout', 'admin: POST /auth/logout → 204 bez ciała', alo.status === 204 && alo.bodyText === '', `status ${alo.status}`);
  const aa = await call('admin /me po logout', 'GET', '/v1/me', { token: adminToken, role: 'admin' });
  const ab = await call('admin /admin/accounts po logout', 'GET', '/v1/admin/accounts', { token: adminToken, role: 'admin' });
  check('logout', 'admin: token po logout → 401 na /me i /admin/accounts (unieważniony)', before.status === 200 && isProblem(aa, 401, 'unauthorized') && isProblem(ab, 401, 'unauthorized'), `${aa.status}/${ab.status}`);
}
