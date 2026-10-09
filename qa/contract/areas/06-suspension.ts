import { ADMIN, check, eq, show, call, ctrl, waitFor, isProblem, iso, uuid, S, API, db, idem, sub, checkoutC, me, msub, pollSub, webhook, ev, piSucceeded, RUN } from '../common.ts';
export const name = 'zawieszenia: suspensionReason, 409 suspended_by_admin, płatność na zawieszonym, unsuspend, mark-refunded';
export async function run() {
  const { A, B, C, D, adminToken } = S;
  const adm = (label: string, method: string, path: string, body?: unknown) => call(label, method, path, { token: adminToken, role: 'admin', ...(body !== undefined ? { body } : {}) });
  const why = { reason: 'qa: powód testowy' }; // zawieszenie i wznowienie wymagają powodu (PR-21)
  const listAcc = async (label: string) => adm(label, 'GET', '/v1/admin/accounts?limit=200');

  // B: zawieszone z braku płatności
  const bsub = B.sub as string;
  const del = await webhook('B webhook subscription.deleted', ev('customer.subscription.deleted', { id: `sub_fake_${bsub.slice(0, 8)}`, object: 'subscription', status: 'canceled', metadata: { gh_subscription_id: bsub } }, new Date(Date.now() + 3000)));
  check('webhook', 'customer.subscription.deleted → 200', del.status === 200, show(del.body));
  const bs = await pollSub(B.token, (s) => s.status === 'suspended');
  check('suspensionReason', 'B (brak płatności): status suspended, suspensionReason "payment", suspendedAt i dataRetainedUntil ISO, renewalRequired false', !!bs && bs.suspensionReason === 'payment' && iso(bs.suspendedAt) && iso(bs.dataRetainedUntil) && bs.renewalRequired === false, show(bs));
  const bme = await me('B /me suspended', B.token);
  check('suspensionReason', 'B /me: status suspended zgodny z subscription.status, reason payment', bme.body?.status === 'suspended' && bme.body?.subscription?.suspensionReason === 'payment');
  const bco = await checkoutC('B checkout na zawieszonym (payment)', B.token, 'standard-month-eur', 'card', sub('b9'));
  check('checkout', 'checkout kolejnej instancji na koncie zawieszonym z braku płatności → 409 outstanding_payment, BEZ suspensionReason', isProblem(bco, 409, 'outstanding_payment') && bco.body?.suspensionReason === undefined, show(bco.body));
  const brn = await call('B renew (payment-suspended, recurring)', 'POST', '/v1/me/renew', { token: B.token, key: idem('B-renew'), body: { method: 'card' } });
  check('renew', 'renew na recurring zawieszonym z braku płatności → 409 not_manual_renewal, BEZ suspensionReason', isProblem(brn, 409, 'not_manual_renewal') && brn.body?.suspensionReason === undefined, show(brn.body));
  check('admin', 'suspend na koncie już zawieszonym → 409 transition_not_allowed', isProblem(await adm('admin suspend B (już suspended)', 'POST', `/v1/admin/subscriptions/${bsub}/suspend`, why), 409, 'transition_not_allowed'));
  check('admin', 'unsuspend konta niezawieszonego przez admina → 409 not_suspended_by_admin', isProblem(await adm('admin unsuspend B', 'POST', `/v1/admin/subscriptions/${bsub}/unsuspend`, why), 409, 'not_suspended_by_admin'));

  // C: suspend przez admina
  const csub = C.sub as string;
  const row0 = (await listAcc('admin /admin/accounts przed suspend')).body?.items?.find((x: any) => x.id === C.accountId);
  check('admin/accounts', 'C przed zawieszeniem: suspendedByAdmin false, paidWhileAdminSuspended false (boolean), unrefundedPayments []', row0?.subscription?.suspendedByAdmin === false && row0?.subscription?.paidWhileAdminSuspended === false && eq(row0?.subscription?.unrefundedPayments, []), show(row0?.subscription));
  check('admin', 'suspend nieistniejącej subskrypcji → 404 subscription_not_found', isProblem(await adm('admin suspend nieznane id', 'POST', '/v1/admin/subscriptions/00000000-0000-4000-8000-000000000000/suspend', why), 404, 'subscription_not_found'));
  const nu = await adm('admin suspend id nie-uuid', 'POST', '/v1/admin/subscriptions/not-a-uuid/suspend');
  check('admin', 'suspend z id nie-uuid → 422 validation_error', isProblem(nu, 422, 'validation_error'), `faktycznie ${nu.status} ${nu.body?.code}`);
  const sp = await adm('admin suspend C', 'POST', `/v1/admin/subscriptions/${csub}/suspend`, why);
  check('admin', 'suspend → 200 {id, status:"suspended"}', sp.status === 200 && sp.body?.id === csub && sp.body?.status === 'suspended', show(sp.body));
  const cs = (await msub('C /me/subscription (admin suspended)', C.token)).body;
  check('suspensionReason', 'C: status suspended, suspensionReason "admin", suspendedAt/dataRetainedUntil ISO, renewalRequired false', cs.status === 'suspended' && cs.suspensionReason === 'admin' && iso(cs.suspendedAt) && iso(cs.dataRetainedUntil) && cs.renewalRequired === false, show(cs));
  const cme = (await me('C /me (admin suspended)', C.token)).body;
  check('suspensionReason', 'C /me: status suspended zgodny z subscription (reason admin)', cme?.status === 'suspended' && cme?.subscription?.suspensionReason === 'admin', show({ s: cme?.status }));
  const stopped = await waitFor(async () => { const b: any = await (await fetch(`${API}/v1/me`, { headers: { authorization: `Bearer ${C.token}` } })).json(); return b.instance?.state === 'stopped' ? true : undefined; }, 20000, 500);
  check('suspensionReason', 'C /me: instance.state przechodzi na stopped po zawieszeniu (reconcile asynchroniczny, ≤20 s; natychmiast po 200 jeszcze online)', !!stopped, `/me tuż po suspend: instance.state=${cme?.instance?.state}`);
  const crn = await call('C renew (admin suspended)', 'POST', '/v1/me/renew', { token: C.token, key: idem('C-renew'), body: { method: 'blik' } });
  check('409 suspended_by_admin', 'POST /me/renew → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin', isProblem(crn, 409, 'suspended_by_admin') && crn.body?.suspensionReason === 'admin' && /\/problems\/suspended-by-admin$/.test(crn.body?.type), show(crn.body));
  const cco = await checkoutC('C checkout (admin suspended)', C.token, 'standard-month-pln', 'blik', sub('c2'));
  check('409 suspended_by_admin', 'POST /checkout → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin', isProblem(cco, 409, 'suspended_by_admin') && cco.body?.suspensionReason === 'admin' && /\/problems\/suspended-by-admin$/.test(cco.body?.type), show(cco.body));
  const cco2 = await checkoutC('C checkout (admin suspended) BLIK+EUR', C.token, 'standard-month-eur', 'blik', sub('c3'));
  check('409 suspended_by_admin', 'kolejność walidacji: BLIK+plan EUR na koncie zawieszonym przez admina → 409 suspended_by_admin (nie 422 currency), jak w CONTRACT.md §4', isProblem(cco2, 409, 'suspended_by_admin'), `faktycznie ${cco2.status} ${cco2.body?.code}`);

  // płatność na zawieszonym
  const pi = await webhook('C webhook płatność na koncie zawieszonym', ev('payment_intent.succeeded', piSucceeded(`pi_qa_${RUN}_c2`, csub, 1499, 'PLN', 'renewal')));
  check('webhook', 'payment_intent.succeeded na koncie zawieszonym przez admina → 200 {received:true}', pi.status === 200 && pi.body?.received === true, show(pi.body));
  const flag = await waitFor(async () => {
    const b: any = await (await fetch(`${API}/v1/admin/accounts?limit=200`, { headers: { authorization: `Bearer ${adminToken}` } })).json();
    return b.items.find((x: any) => x.id === C.accountId)?.subscription?.paidWhileAdminSuspended === true ? true : undefined;
  }, 20000, 500);
  check('paidWhileAdminSuspended', 'po płatności na zawieszonym: paidWhileAdminSuspended true (≤20 s)', !!flag);
  const cs2 = (await msub('C /me/subscription po płatności', C.token)).body;
  check('suspensionReason', 'po płatności status nadal suspended / reason admin (płatność nie odblokowuje)', cs2.status === 'suspended' && cs2.suspensionReason === 'admin', show({ s: cs2.status, r: cs2.suspensionReason }));
  const withRefund = await listAcc('admin /admin/accounts (z niezwróconą wpłatą)');
  S.accountsWithRefund = withRefund.body;
  const crow = withRefund.body.items.find((x: any) => x.id === C.accountId);
  const up = crow?.subscription?.unrefundedPayments?.[0];
  S.payId = up?.id;
  check('paidWhileAdminSuspended', 'C: paidWhileAdminSuspended === true (typeof boolean); unrefundedPayments = tablica z 1 pozycją {id uuid, amountMinor 1499, currency PLN, receivedAt ISO}', typeof crow?.subscription?.paidWhileAdminSuspended === 'boolean' && crow.subscription.paidWhileAdminSuspended === true && Array.isArray(crow.subscription.unrefundedPayments) && crow.subscription.unrefundedPayments.length === 1 && uuid(up?.id) && up.amountMinor === 1499 && up.currency === 'PLN' && iso(up.receivedAt), show(crow?.subscription));
  check('paidWhileAdminSuspended', 'dla KAŻDEGO konta: paidWhileAdminSuspended jest boolean, unrefundedPayments tablicą, flaga ⇔ tablica niepusta', withRefund.body.items.every((x: any) => !x.subscription || (typeof x.subscription.paidWhileAdminSuspended === 'boolean' && Array.isArray(x.subscription.unrefundedPayments) && x.subscription.paidWhileAdminSuspended === x.subscription.unrefundedPayments.length > 0)));
  check('paidWhileAdminSuspended', 'inne konta z subskrypcją (A, B, E, G…): paidWhileAdminSuspended false', withRefund.body.items.filter((x: any) => x.id !== C.accountId && x.subscription).every((x: any) => x.subscription.paidWhileAdminSuspended === false));
  const brow = withRefund.body.items.find((x: any) => x.id === B.accountId);
  check('admin/accounts', 'B: clientStatus suspended, suspendedByAdmin false', brow?.subscription?.clientStatus === 'suspended' && brow?.subscription?.suspendedByAdmin === false, show(brow?.subscription));
  const drow = withRefund.body.items.find((x: any) => x.id === D.accountId);
  check('admin/accounts', 'D (bez subskrypcji): subscription null, subdomain null', !!drow && drow.subscription === null && drow.subdomain === null, show(drow));
  check('admin/accounts', 'konto admina nie występuje na liście (role=customer)', !withRefund.body.items.some((x: any) => x.email === ADMIN.email));
  const li = await adm('admin /admin/instances', 'GET', '/v1/admin/instances');
  check('admin', 'GET /admin/instances → 200 {capacity, items[]}', li.status === 200 && Array.isArray(li.body?.items) && !!li.body?.capacity, show(li.body?.capacity));
  check('admin', 'GET /admin/webhooks → 200 {items[]}', (await adm('admin /admin/webhooks', 'GET', '/v1/admin/webhooks')).body?.items instanceof Array);
  const lw2 = await adm('admin /admin/webhooks?status=bogus', 'GET', '/v1/admin/webhooks?status=bogus');
  check('admin', 'GET /admin/webhooks?status=bogus → 422 validation_error (status ∈ enum w openapi; poprawione po v1)', lw2.status === 422 && lw2.body?.code === 'validation_error' && lw2.ctype.startsWith('application/problem+json') && lw2.body?.errors?.[0]?.field === 'status', `${lw2.status} ${show(lw2.body?.errors)}`);
  const lw3 = await adm('admin /admin/webhooks?status=manual_review', 'GET', '/v1/admin/webhooks?status=manual_review');
  check('admin', 'GET /admin/webhooks?status=manual_review (wartość z enum) → 200 {items[]}', lw3.status === 200 && Array.isArray(lw3.body?.items), `${lw3.status}`);

  // unsuspend
  const un = await adm('admin unsuspend C', 'POST', `/v1/admin/subscriptions/${csub}/unsuspend`, why);
  check('admin', 'unsuspend → 200 {id, status:"active"}', un.status === 200 && un.body?.status === 'active', show(un.body));
  const cs3 = await pollSub(C.token, (s) => s.status === 'active');
  check('suspensionReason', 'po unsuspend: status active, suspensionReason null, suspendedAt null, dataRetainedUntil null', !!cs3 && cs3.suspensionReason === null && cs3.suspendedAt === null && cs3.dataRetainedUntil === null, show(cs3));
  const still = (await listAcc('admin /admin/accounts po unsuspend')).body.items.find((x: any) => x.id === C.accountId);
  check('paidWhileAdminSuspended', 'po unsuspend flaga nadal true do oznaczenia zwrotu (WEBHOOKS.md)', still?.subscription?.paidWhileAdminSuspended === true, show(still?.subscription?.paidWhileAdminSuspended));
  check('admin', 'unsuspend ponownie → 409 not_suspended_by_admin', isProblem(await adm('admin unsuspend C ponownie', 'POST', `/v1/admin/subscriptions/${csub}/unsuspend`, why), 409, 'not_suspended_by_admin'));

  // mark-refunded
  check('mark-refunded', 'nieznane id → 404 payment_not_found', isProblem(await adm('mark-refunded nieznane id', 'POST', '/v1/admin/payments/00000000-0000-4000-8000-000000000000/mark-refunded'), 404, 'payment_not_found'));
  const aPay = (await db.query('SELECT id FROM payments WHERE subscription_id=$1 LIMIT 1', [A.sub])).rows[0]?.id;
  check('mark-refunded', 'płatność nieodebrana na koncie zawieszonym przez admina → 409 payment_not_received_on_admin_suspended', isProblem(await adm('mark-refunded płatność A', 'POST', `/v1/admin/payments/${aPay}/mark-refunded`), 409, 'payment_not_received_on_admin_suspended'));
  const mr422 = await adm('mark-refunded id nie-uuid', 'POST', '/v1/admin/payments/xyz/mark-refunded');
  check('mark-refunded', 'id nie-uuid → 422 validation_error', isProblem(mr422, 422, 'validation_error'), `faktycznie ${mr422.status} ${mr422.body?.code}`);
  const mr1 = await adm('mark-refunded C', 'POST', `/v1/admin/payments/${S.payId}/mark-refunded`);
  check('mark-refunded', '200 {id, refundHandledAt ISO, alreadyMarked:false}', mr1.status === 200 && mr1.body?.id === S.payId && iso(mr1.body?.refundHandledAt) && mr1.body?.alreadyMarked === false, show(mr1.body));
  const mr2 = await adm('mark-refunded C powtórka', 'POST', `/v1/admin/payments/${S.payId}/mark-refunded`);
  check('mark-refunded', 'powtórka → 200, alreadyMarked:true, ten sam refundHandledAt', mr2.status === 200 && mr2.body?.alreadyMarked === true && mr2.body?.refundHandledAt === mr1.body?.refundHandledAt, show(mr2.body));
  const after = (await listAcc('admin /admin/accounts po mark-refunded')).body.items.find((x: any) => x.id === C.accountId);
  check('paidWhileAdminSuspended', 'po mark-refunded: paidWhileAdminSuspended false, unrefundedPayments []', after?.subscription?.paidWhileAdminSuspended === false && eq(after?.subscription?.unrefundedPayments, []), show(after?.subscription));
  const cnt = Object.fromEntries((await db.query(`SELECT action, count(*)::int n FROM audit_log WHERE entity_id=$1 AND action IN ('payment.received_on_admin_suspended','payment.refund_marked') GROUP BY action`, [csub])).rows.map((r: any) => [r.action, r.n]));
  check('audyt', 'payment.received_on_admin_suspended ×1 i payment.refund_marked ×1 (powtórka nie dopisuje)', cnt['payment.received_on_admin_suspended'] === 1 && cnt['payment.refund_marked'] === 1, show(cnt));
}
