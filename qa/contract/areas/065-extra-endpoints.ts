import { check, show, call, isProblem, iso, signup, S, idem, ev, webhook, pollSub, API } from '../common.ts';
export const name = 'pozostałe odpowiedzi z openapi (401/403/404/409/422), DELETE /me, resolve webhooka, admin resume';
export async function run() {
  const { adminToken, G, B } = S;
  const adm = (l: string, m: string, p: string, body?: unknown) => call(l, m, p, { token: adminToken, role: 'admin', ...(body !== undefined ? { body } : {}) });
  const me401: Array<[string, string, string, unknown?]> = [
    ['GET', '/v1/me/subscription', ''], ['POST', '/v1/me/cancel', ''], ['POST', '/v1/me/resume', ''], ['POST', '/v1/me/instance/restart', ''], ['GET', '/v1/me/backups', ''], ['DELETE', '/v1/me', '', { confirm: 'DELETE' }],
    ['GET', '/v1/admin/instances', ''], ['GET', '/v1/admin/webhooks', ''], ['POST', '/v1/admin/subscriptions/00000000-0000-4000-8000-000000000000/suspend', ''], ['POST', '/v1/admin/subscriptions/00000000-0000-4000-8000-000000000000/unsuspend', ''],
    ['POST', '/v1/admin/payments/00000000-0000-4000-8000-000000000000/mark-refunded', ''],
  ];
  for (const [m, p, , b] of me401) {
    const r = await call(`bez tokenu ${m} ${p.replace(/[0-9a-f-]{36}/, '{id}')}`, m, p, b !== undefined ? { body: b } : {});
    check('401', `${m} ${p.replace(/[0-9a-f-]{36}/, '{id}')} bez tokenu → 401 unauthorized (problem+json zgodny z openapi)`, isProblem(r, 401, 'unauthorized'), `${r.status} ${r.body?.code}`);
  }
  const K = await signup('K signup (bez subskrypcji)', 'k');
  check('404', 'POST /me/cancel bez subskrypcji → 404 subscription_not_found', isProblem(await call('K cancel', 'POST', '/v1/me/cancel', { token: K.token }), 404, 'subscription_not_found'));
  check('404', 'POST /me/resume bez subskrypcji → 404 subscription_not_found', isProblem(await call('K resume', 'POST', '/v1/me/resume', { token: K.token }), 404, 'subscription_not_found'));
  const kr = await call('K renew', 'POST', '/v1/me/renew', { token: K.token, key: idem('K'), body: { method: 'blik' } });
  check('404', 'POST /me/renew bez subskrypcji → 404 subscription_not_found', isProblem(kr, 404, 'subscription_not_found'), show(kr.body));
  const kx = await call('K restart', 'POST', '/v1/me/instance/restart', { token: K.token });
  check('404', 'POST /me/instance/restart bez instancji → 404', kx.status === 404 && kx.ctype.startsWith('application/problem+json'), `${kx.status} ${kx.body?.code}`);
  // G ma subskrypcję pending
  const gc = await call('G cancel (pending)', 'POST', '/v1/me/cancel', { token: G.token });
  check('409', 'POST /me/cancel przy pending → 409 cancel_not_allowed', isProblem(gc, 409, 'cancel_not_allowed'), show(gc.body));
  const gr = await call('G resume (pending)', 'POST', '/v1/me/resume', { token: G.token });
  check('409', 'POST /me/resume przy pending → 409 cancel_not_allowed', isProblem(gr, 409, 'cancel_not_allowed'), show(gr.body));
  const gx = await call('G restart (pending)', 'POST', '/v1/me/instance/restart', { token: G.token });
  check('409', 'POST /me/instance/restart przy pending → 409 (instance_not_running)', gx.status === 409 && gx.ctype.startsWith('application/problem+json'), `${gx.status} ${gx.body?.code}`);
  // DELETE /me
  const d422 = await call('K DELETE /me zły confirm', 'DELETE', '/v1/me', { token: K.token, body: { confirm: 'yes' } });
  check('422', 'DELETE /me {confirm:"yes"} → 422 validation_error', isProblem(d422, 422, 'validation_error'), show(d422.body?.errors));
  const d202 = await call('K DELETE /me', 'DELETE', '/v1/me', { token: K.token, body: { confirm: 'DELETE' } });
  check('202', 'DELETE /me {confirm:"DELETE"} (konto testowe bez subskrypcji) → 202 {accepted:true, deleteAfter}', d202.status === 202 && d202.body?.accepted === true && 'deleteAfter' in d202.body, show(d202.body));
  const after = await call('K /me po DELETE', 'GET', '/v1/me', { token: K.token });
  check('202', 'po DELETE /me token konta jest nieważny (sesje unieważnione) → 401', isProblem(after, 401, 'unauthorized'), `${after.status}`);
  // login 422
  check('422', 'POST /auth/login bez hasła → 422 validation_error', isProblem(await call('login bez hasła', 'POST', '/v1/auth/login', { body: { email: 'x@example.test' } }), 422, 'validation_error'));
  // 403 klient na admin
  for (const [m, p] of [['GET', '/v1/admin/instances'], ['GET', '/v1/admin/webhooks'], ['POST', '/v1/admin/subscriptions/00000000-0000-4000-8000-000000000000/suspend'], ['POST', '/v1/admin/payments/00000000-0000-4000-8000-000000000000/mark-refunded']] as const) {
    const r = await call(`klient ${m} ${p.replace(/[0-9a-f-]{36}/, '{id}')}`, m, p, { token: G.token });
    check('403', `${m} ${p.replace(/[0-9a-f-]{36}/, '{id}')} sesją klienta → 403 admin_2fa_required`, isProblem(r, 403, 'admin_2fa_required'), `${r.status} ${r.body?.code}`);
  }
  // admin 404
  check('404', 'unsuspend nieistniejącej subskrypcji → 404 subscription_not_found', isProblem(await adm('admin unsuspend nieznane', 'POST', '/v1/admin/subscriptions/00000000-0000-4000-8000-000000000000/unsuspend', { reason: 'qa: powód testowy' }), 404, 'subscription_not_found'));
  check('404', 'resume nieistniejącej subskrypcji → 404 subscription_not_found', isProblem(await adm('admin resume nieznane', 'POST', '/v1/admin/subscriptions/00000000-0000-4000-8000-000000000000/resume', { reason: 'qa: powód testowy' }), 404, 'subscription_not_found'));
  // admin resume: B zawieszone z braku płatności → 200 active; potem 409
  const rs = await adm('admin resume B (suspended payment)', 'POST', `/v1/admin/subscriptions/${B.sub}/resume`, { reason: 'qa: powód testowy' });
  check('admin', 'resume konta zawieszonego z braku płatności → 200 {id, status:"active"}', rs.status === 200 && rs.body?.status === 'active', show(rs.body));
  const bs = await pollSub(B.token, (s) => s.status === 'active');
  check('suspensionReason', 'B po admin resume: status active, suspensionReason null', !!bs && bs.suspensionReason === null, show(bs?.suspensionReason));
  const rs2 = await adm('admin resume B ponownie', 'POST', `/v1/admin/subscriptions/${B.sub}/resume`, { reason: 'qa: powód testowy' });
  check('409', 'resume konta aktywnego → 409 transition_not_allowed', isProblem(rs2, 409, 'transition_not_allowed'), show(rs2.body));
  const rp = await adm('admin retry-provisioning B (active)', 'POST', `/v1/admin/subscriptions/${B.sub}/retry-provisioning`);
  check('409', 'retry-provisioning na koncie aktywnym → 409', rp.status === 409 && rp.ctype.startsWith('application/problem+json'), `${rp.status} ${rp.body?.code}`);
  // resolve webhooka
  const wl = await adm('admin /admin/webhooks (lista)', 'GET', '/v1/admin/webhooks?limit=5');
  const w = wl.body?.items?.[0];
  check('admin', 'GET /admin/webhooks: element ma pola id, provider, eventId, type, status, receivedAt, attempts', !!w && ['id', 'provider', 'eventId', 'type', 'status', 'receivedAt', 'attempts'].every((k) => k in w), show(w && Object.keys(w)));
  check('404', 'resolve nieistniejącego zdarzenia → 404 webhook_event_not_found', isProblem(await adm('admin resolve nieznane', 'POST', '/v1/admin/webhooks/99999999/resolve', { resolution: 'reject', reason: 'qa test' }), 404, 'webhook_event_not_found'));
  check('422', 'resolve z krótkim reason → 422 validation_error', isProblem(await adm('admin resolve krótki reason', 'POST', `/v1/admin/webhooks/${w?.id ?? 1}/resolve`, { resolution: 'reject', reason: 'x' }), 422, 'validation_error'));
  const rn = await adm('admin resolve zdarzenie przetworzone', 'POST', `/v1/admin/webhooks/${w?.id ?? 1}/resolve`, { resolution: 'reject', reason: 'qa test' });
  check('409', 'resolve zdarzenia niebędącego w manual_review → 409 not_in_review', isProblem(rn, 409, 'not_in_review'), show(rn.body));
  // manual_review: niezgodna kwota na pending subskrypcji G
  const gsub = (await (await fetch(`${API}/v1/me/subscription`, { headers: { authorization: `Bearer ${G.token}` } })).json() as any).id;
  const mm = await webhook('G webhook invoice.paid zła kwota', ev('invoice.paid', { id: `in_qa_mm_${gsub.slice(0, 6)}`, object: 'invoice', subscription: `sub_fake_${gsub.slice(0, 8)}`, amount_paid: 1, currency: 'pln', billing_reason: 'subscription_create', subscription_details: { metadata: { gh_subscription_id: gsub } }, lines: { data: [{ period: { start: Math.floor(Date.now() / 1000), end: Math.floor(Date.now() / 1000) + 86400 } }] } }));
  check('webhook', 'invoice.paid z niezgodną kwotą → 200 (przyjęty)', mm.status === 200, show(mm.body));
  let mr: any;
  for (let i = 0; i < 30 && !mr; i++) { const l = await fetch(`${API}/v1/admin/webhooks?status=manual_review&limit=20`, { headers: { authorization: `Bearer ${adminToken}` } }); mr = ((await l.json()) as any).items?.[0]; if (!mr) await new Promise((r) => setTimeout(r, 500)); }
  check('admin', 'GET /admin/webhooks?status=manual_review pokazuje zdarzenie z niezgodną kwotą', !!mr && mr.status === 'manual_review', show(mr && { id: mr.id, status: mr.status, lastError: mr.lastError }));
  if (mr) {
    const ok = await adm('admin resolve reject', 'POST', `/v1/admin/webhooks/${mr.id}/resolve`, { resolution: 'reject', reason: 'qa: niezgodna kwota' });
    check('admin', 'resolve reject → 200 {id, status:"rejected"}', ok.status === 200 && ok.body?.status === 'rejected', show(ok.body));
  }
}
