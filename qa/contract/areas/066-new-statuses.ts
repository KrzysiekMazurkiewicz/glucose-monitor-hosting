import { check, show, call, isProblem, S } from '../common.ts';
export const name = 'statusy dopisane do openapi po v1: 403 (admin na trasach klienta), 422 (limit, nie-UUID), 403 (klient na trasach admina)';
export async function run() {
  const { adminToken, G } = S;
  const adm = (l: string, m: string, p: string, body?: unknown) => call(l, m, p, { token: adminToken, role: 'admin', ...(body !== undefined ? { body } : {}) });
  // admin na trasach klienta → 403 forbidden (bezpieczne: żadna nie zmienia danych, bo odmowa następuje przed logiką; DELETE /me z adminem sprawdza, że nic nie usuwa)
  const cust: Array<[string, string, unknown?]> = [['POST', '/v1/me/renew', { method: 'blik' }], ['POST', '/v1/me/cancel'], ['POST', '/v1/me/resume'], ['POST', '/v1/me/instance/restart'], ['GET', '/v1/me/backups'], ['DELETE', '/v1/me', { confirm: 'DELETE' }]];
  for (const [m, p, b] of cust) {
    const r = await call(`admin ${m} ${p}`, m, p, { token: adminToken, role: 'admin', key: m === 'POST' && p.endsWith('renew') ? `adm-renew-${Date.now()}` : undefined, ...(b !== undefined ? { body: b } : {}) });
    check('403', `sesja admina na ${m} ${p} → 403 forbidden (problem+json, zadeklarowane w openapi)`, isProblem(r, 403, 'forbidden'), `${r.status} ${r.body?.code}`);
  }
  // klient na trasach admina → 403 admin_2fa_required
  const zero = '00000000-0000-4000-8000-000000000000';
  for (const p of [`/v1/admin/subscriptions/${zero}/resume`, `/v1/admin/subscriptions/${zero}/unsuspend`, `/v1/admin/subscriptions/${zero}/retry-provisioning`, '/v1/admin/webhooks/1/resolve']) {
    const r = await call(`klient POST ${p.replace(zero, '{id}')}`, 'POST', p, { token: G.token, ...(p.endsWith('resolve') ? { body: { resolution: 'reject', reason: 'qa' } } : {}) });
    check('403', `sesja klienta na POST ${p.replace(zero, '{id}')} → 403 admin_2fa_required`, isProblem(r, 403, 'admin_2fa_required'), `${r.status} ${r.body?.code}`);
  }
  // 422: nie-UUID w {id}
  for (const a of ['resume', 'unsuspend', 'retry-provisioning']) {
    const r = await adm(`admin ${a} id nie-uuid`, 'POST', `/v1/admin/subscriptions/not-a-uuid/${a}`);
    check('422', `POST /admin/subscriptions/not-a-uuid/${a} → 422 validation_error (errors[0].field=id)`, isProblem(r, 422, 'validation_error') && r.body?.errors?.[0]?.field === 'id', `${r.status} ${show(r.body?.errors)}`);
  }
  // 422: limit poza zakresem (openapi: 1..200)
  for (const p of ['/v1/admin/accounts?limit=0', '/v1/admin/accounts?limit=201', '/v1/admin/instances?limit=0', '/v1/admin/instances?limit=abc']) {
    const r = await adm(`admin GET ${p}`, 'GET', p);
    check('422', `GET ${p} → 422 validation_error (limit 1..200 wg openapi)`, isProblem(r, 422, 'validation_error'), `${r.status} ${r.body?.code} ${show(r.body?.errors)}`);
  }
  // kontrola: poprawny limit nadal działa
  const ok = await adm('admin accounts limit=200', 'GET', '/v1/admin/accounts?limit=200');
  check('422', 'GET /admin/accounts?limit=200 → 200', ok.status === 200, `${ok.status}`);
}
