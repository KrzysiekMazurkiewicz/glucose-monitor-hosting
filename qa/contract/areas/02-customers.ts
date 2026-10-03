import { check, eq, show, call, ctrl, specRequired, isProblem, iso, uuid, signup, checkoutC, sub, idem, me, msub, pollMe, pollSub, webhook, ev, piSucceeded, sign, WH_SECRET, db, S, RUN, PASSWORD, secretsApi } from '../common.ts';
export const name = 'rejestracja, checkout (karta PLN/EUR, BLIK PLN/EUR), webhooki, /me';
export async function run() {
  // ---------- A: karta PLN
  const A = S.A = await signup('A signup', 'a');
  check('signup', 'POST /v1/signup → 201 {accountId uuid, session{token,tokenType Bearer,expiresAt ISO}}', A.r.status === 201 && uuid(A.accountId) && A.r.body.session.tokenType === 'Bearer' && iso(A.r.body.session.expiresAt));
  const dup = await call('A signup dup', 'POST', '/v1/signup', { body: { email: A.email, password: PASSWORD, locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } } });
  check('signup', 'duplikat e-maila → 409 email_in_use', isProblem(dup, 409, 'email_in_use'), show(dup.body));
  const bad = await call('signup short password', 'POST', '/v1/signup', { body: { email: `qa-bad-${RUN}@example.test`, password: 'short', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } } });
  check('signup', 'hasło < 10 znaków → 422 validation_error, errors[0].field = password', isProblem(bad, 422, 'validation_error') && bad.body.errors?.[0]?.field === 'password', show(bad.body?.errors));
  const nc = await call('signup no healthData consent', 'POST', '/v1/signup', { body: { email: `qa-bad2-${RUN}@example.test`, password: PASSWORD, locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true } } });
  check('signup', 'brak zgody healthData → 422 validation_error', isProblem(nc, 422, 'validation_error'), show(nc.body?.errors));

  const m0 = await me('A /me przed checkout', A.token);
  check('me', '/me bez subskrypcji: wszystkie klucze Me.required obecne; status, subscription, instance === null; role customer', m0.status === 200 && specRequired('Me').every((k) => k in m0.body) && m0.body.status === null && m0.body.subscription === null && m0.body.instance === null && m0.body.role === 'customer', show(Object.keys(m0.body ?? {})));
  const s0 = await msub('A /me/subscription bez subskrypcji', A.token);
  check('me', '/me/subscription bez subskrypcji → 404 subscription_not_found', isProblem(s0, 404, 'subscription_not_found'), show(s0.body));
  check('me', '/me bez tokenu → 401 unauthorized', isProblem(await call('me bez tokenu', 'GET', '/v1/me'), 401, 'unauthorized'));
  check('me', '/me ze złym tokenem → 401 unauthorized', isProblem(await call('me zły token', 'GET', '/v1/me', { token: 'not.a.jwt' }), 401, 'unauthorized'));

  const nokey = await call('A checkout bez Idempotency-Key', 'POST', '/v1/checkout', { token: A.token, body: { planId: 'standard-month-pln', subdomain: sub('a'), apiSecret: `qa-api-secret-${RUN}-A1` } });
  check('checkout', 'bez Idempotency-Key → 400 idempotency_key_required', isProblem(nokey, 400, 'idempotency_key_required'), show(nokey.body));
  const badkey = await call('A checkout zły klucz', 'POST', '/v1/checkout', { token: A.token, key: 'short', body: { planId: 'standard-month-pln', subdomain: sub('a'), apiSecret: `qa-api-secret-${RUN}-A1` } });
  check('checkout', 'Idempotency-Key "short" → 400 idempotency_key_invalid', isProblem(badkey, 400, 'idempotency_key_invalid'), show(badkey.body));

  const IS_A = { units: 'mmol', bgLow: 3.3, bgTargetBottom: 4.7, bgTargetTop: 10.3, bgHigh: 14.7, alarmLow: false, alarmTimeagoWarn: 20, alarmTimeagoUrgent: 40, language: 'pl', dataSource: 'xdrip' };
  const key = idem('A-co');
  const co = await checkoutC('A checkout karta PLN', A.token, 'standard-month-pln', 'card', sub('a'), { apiSecret: `qa-api-secret-${RUN}-A1`, settings: { units: 'mmol', timezone: 'Europe/Warsaw', language: 'pl' }, instanceSettings: IS_A }, key);
  const b = co.body;
  check('checkout', 'karta PLN → 201 CheckoutResponse (pending, method card, recurring, blikMode null, 1499 PLN, checkoutUrl fake Stripe)',
    co.status === 201 && b.status === 'pending' && b.payment.method === 'card' && b.payment.billingMode === 'recurring' && b.payment.blikMode === null && b.payment.amountMinor === 1499 && b.payment.currency === 'PLN' && /^https:\/\/checkout\.fake\.invalid\/pay\/cs_fake_/.test(b.payment.checkoutUrl) && uuid(b.subscriptionId) && uuid(b.instanceId), show(b));
  A.sub = b?.subscriptionId;
  const rep = await call('A checkout replay', 'POST', '/v1/checkout', { token: A.token, key, body: co.reqBody });
  check('checkout', 'powtórka Idempotency-Key → 201, Idempotent-Replayed: true, ten sam subscriptionId', rep.status === 201 && rep.replayed && rep.body?.subscriptionId === b?.subscriptionId, `replayed=${rep.replayed}`);
  const reuse = await call('A checkout key reuse other body', 'POST', '/v1/checkout', { token: A.token, key, body: { ...(co.reqBody as any), subdomain: sub('a2') } });
  check('checkout', 'ten sam klucz, inna treść → 422 idempotency_key_reuse', isProblem(reuse, 422, 'idempotency_key_reuse'), show(reuse.body));
  const mine = ((await ctrl('/checkouts')) as any[]).find((c) => c.subscriptionId === b?.subscriptionId);
  check('checkout', 'fake Stripe dostał successUrl …/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID} i cancelUrl …&canceled=1', !!mine && /\/payment\/return\?ctx=order&session_id=\{CHECKOUT_SESSION_ID\}$/.test(mine.successUrl) && /\/payment\/return\?ctx=order&canceled=1$/.test(mine.cancelUrl), mine ? `${mine.successUrl} | ${mine.cancelUrl}` : 'brak sesji');
  const mp = await me('A /me pending', A.token);
  check('me', '/me po checkout: status pending, suspensionReason null, instance.provisioning ≠ null', mp.body?.status === 'pending' && mp.body?.subscription?.suspensionReason === null && mp.body?.instance?.provisioning !== null, show({ s: mp.body?.status, p: mp.body?.instance?.provisioning }));

  // ---------- webhooki
  const e0 = ev('invoice.paid', { id: 'in_x', object: 'invoice' });
  check('webhook', 'zły podpis → 400 invalid_signature', isProblem(await webhook('webhook zły podpis', e0, { sig: sign('whsec_wrong', JSON.stringify(e0)) }), 400, 'invalid_signature'));
  check('webhook', 'brak Stripe-Signature → 400 invalid_signature', isProblem(await webhook('webhook bez podpisu', e0, { sig: null }), 400, 'invalid_signature'));
  const w3 = await call('webhook puste ciało', 'POST', '/v1/webhooks/stripe', { raw: '', headers: { 'stripe-signature': 't=1,v1=00' } });
  check('webhook', 'puste ciało → 400 empty_body', isProblem(w3, 400, 'empty_body'), show(w3.body));
  const pay = await ctrl(`/pay?sub=${A.sub}`, 'POST');
  check('webhook', 'POST :3001/pay → checkout.session.completed 200 + invoice.paid 200', pay.checkout === 200 && pay.invoice === 200, show(pay));
  check('webhook', 'po płatności: /me → subscription.status active, instance.state online (≤25 s)', !!(await pollMe(A.token, (m) => m.subscription?.status === 'active' && m.instance?.state === 'online')));
  const dupE = ev('customer.subscription.updated', { id: `sub_fake_${A.sub.slice(0, 8)}`, object: 'subscription', status: 'active', cancel_at_period_end: false, metadata: { gh_subscription_id: A.sub } });
  const d1 = await webhook('webhook zdarzenie', dupE);
  const d2 = await webhook('webhook duplikat zdarzenia', dupE);
  check('webhook', 'duplikat event.id → 200 {received:true, duplicate:true}', d1.body?.duplicate === false && d2.status === 200 && d2.body?.duplicate === true, show([d1.body, d2.body]));

  // ---------- odczyty A
  const mb = (await me('A /me active', A.token)).body;
  const sb = (await msub('A /me/subscription active', A.token)).body;
  check('me', '/me (active): klucze Me.required, role customer, status == subscription.status', specRequired('Me').every((k) => k in mb) && mb.role === 'customer' && mb.status === 'active' && mb.status === mb.subscription.status);
  check('suspensionReason', 'suspensionReason ZAWSZE obecne; null przy active (także suspendedAt, dataRetainedUntil)', 'suspensionReason' in sb && sb.suspensionReason === null && sb.suspendedAt === null && sb.dataRetainedUntil === null, show({ r: sb.suspensionReason, a: sb.suspendedAt, d: sb.dataRetainedUntil }));
  check('me/subscription', 'karta: billingMode recurring, paymentMethod card, blikMode null, nextBillingAt ISO, currentPeriodEnd ISO, renewalRequired false', sb.billingMode === 'recurring' && sb.paymentMethod === 'card' && sb.blikMode === null && iso(sb.nextBillingAt) && iso(sb.currentPeriodEnd) && sb.renewalRequired === false, show(sb));
  check('me/subscription', 'booleany deletionScheduled, deletionRequestedByCustomer, cancelAtPeriodEnd = false', sb.deletionScheduled === false && sb.deletionRequestedByCustomer === false && sb.cancelAtPeriodEnd === false);
  check('me', 'instance: state online, healthy boolean, provisioning null, settings.instanceSettings zachowane', mb.instance.state === 'online' && typeof mb.instance.healthy === 'boolean' && mb.instance.provisioning === null && mb.instance.settings?.instanceSettings?.bgHigh === 14.7);
  const bk = await call('A backups', 'GET', '/v1/me/backups', { token: A.token });
  check('me', 'GET /v1/me/backups → 200 {retentionDays, lastBackupAt, items[]}', bk.status === 200 && Number.isInteger(bk.body?.retentionDays) && Array.isArray(bk.body?.items), show(bk.body));
  const rs = await call('A restart', 'POST', '/v1/me/instance/restart', { token: A.token, key: idem('restart') });
  check('me', 'POST /v1/me/instance/restart → 202 {instanceId uuid, accepted true}', rs.status === 202 && rs.body?.accepted === true && uuid(rs.body?.instanceId), show(rs.body));
  const cn = await call('A cancel', 'POST', '/v1/me/cancel', { token: A.token });
  check('me', 'POST /v1/me/cancel → 200 Subscription, cancelAtPeriodEnd true, nextBillingAt null', cn.status === 200 && cn.body?.cancelAtPeriodEnd === true && cn.body?.nextBillingAt === null, show(cn.body));
  const rsm = await call('A resume', 'POST', '/v1/me/resume', { token: A.token });
  check('me', 'POST /v1/me/resume → 200, cancelAtPeriodEnd false', rsm.status === 200 && rsm.body?.cancelAtPeriodEnd === false);
  const co2 = await checkoutC('A checkout kolejnej instancji', A.token, 'standard-month-pln', 'card', sub('a3'));
  check('checkout', 'checkout przy istniejącej subskrypcji → 201 KOLEJNA instancja (osobna subskrypcja, wiele instancji na konto)', co2.status === 201 && uuid(co2.body?.subscriptionId) && co2.body?.subscriptionId !== A.sub, show(co2.body));
  const ainst = await call('A /me/instances', 'GET', '/v1/me/instances', { token: A.token });
  const amain = (await me('A /me po zamówieniu kolejnej', A.token)).body;
  check('me', 'GET /v1/me/instances: obie subskrypcje; niedokończone zamówienie nie przejmuje /me (status active, ta sama subskrypcja)', ainst.status === 200 && ainst.body?.items?.length === 2 && amain?.status === 'active' && amain?.subscription?.id === A.sub && amain?.instances?.length === 2, show({ n: ainst.body?.items?.length, s: amain?.status }));
  const rn = await call('A renew (recurring)', 'POST', '/v1/me/renew', { token: A.token, key: idem('renew'), body: { method: 'card' } });
  check('renew', 'renew przy billingMode recurring → 409 not_manual_renewal', isProblem(rn, 409, 'not_manual_renewal'), show(rn.body));

  // audyt alarms_disabled dla A
  const inst = (await db.query('SELECT id FROM instances WHERE subscription_id=$1', [A.sub])).rows[0]?.id;
  const rows = (await db.query(`SELECT meta, actor_type FROM audit_log WHERE action='instance_settings.alarms_disabled' AND entity_id=$1`, [inst])).rows;
  check('audyt', 'alarmLow:false → dokładnie 1 wpis instance_settings.alarms_disabled (actor customer)', rows.length === 1 && rows[0].actor_type === 'customer', `wpisów: ${rows.length}`);
  check('audyt', 'meta wpisu alarms_disabled = {"keys":["alarmLow"]} – bez wartości progów', rows.length === 1 && eq(rows[0].meta, { keys: ['alarmLow'] }), show(rows[0]?.meta));

  // ---------- B: karta EUR
  const B = S.B = await signup('B signup', 'b');
  const cb2 = await checkoutC('B checkout karta EUR', B.token, 'standard-month-eur', 'card', sub('b'));
  check('checkout', 'karta EUR → 201, 349 EUR, method card, recurring, blikMode null', cb2.status === 201 && cb2.body.payment.currency === 'EUR' && cb2.body.payment.amountMinor === 349 && cb2.body.payment.method === 'card' && cb2.body.payment.billingMode === 'recurring' && cb2.body.payment.blikMode === null, show(cb2.body?.payment));
  B.sub = cb2.body?.subscriptionId;
  const B2 = await signup('B2 signup', 'b2');
  const dflt = await checkoutC('B2 checkout bez method', B2.token, 'standard-year-eur', undefined, sub('b2'));
  check('checkout', 'pominięte method → domyślnie card (rok EUR 3490)', dflt.status === 201 && dflt.body?.payment?.method === 'card' && dflt.body?.payment?.amountMinor === 3490, show(dflt.body?.payment));
  const payB = await ctrl(`/pay?sub=${B.sub}`, 'POST');
  check('webhook', 'B: /pay → 200/200', payB.checkout === 200 && payB.invoice === 200, show(payB));
  check('webhook', 'B po płatności EUR: status active', !!(await pollSub(B.token, (s) => s.status === 'active')));
  const pays = (await db.query('SELECT amount_minor, currency, status FROM payments WHERE subscription_id=$1', [B.sub])).rows;
  check('webhook', 'B: payments 349 EUR succeeded (bez manual_review)', pays.length >= 1 && pays.every((p: any) => p.status === 'succeeded' && p.currency === 'EUR' && Number(p.amount_minor) === 349), show(pays));

  // ---------- C: BLIK PLN
  const C = S.C = await signup('C signup', 'c');
  const cc = await checkoutC('C checkout BLIK PLN', C.token, 'standard-month-pln', 'blik', sub('c'));
  const p = cc.body?.payment;
  check('checkout', 'BLIK PLN → 201, method blik, blikMode manual_renewal, billingMode manual_renewal, 1499 PLN', cc.status === 201 && p.method === 'blik' && p.blikMode === 'manual_renewal' && p.billingMode === 'manual_renewal' && p.amountMinor === 1499 && p.currency === 'PLN', show(p));
  C.sub = cc.body?.subscriptionId;
  const pi = await webhook('C webhook payment_intent.succeeded (BLIK)', ev('payment_intent.succeeded', piSucceeded(`pi_qa_${RUN}_c1`, C.sub, 1499, 'PLN')));
  check('webhook', 'payment_intent.succeeded (BLIK) → 200 {received:true,duplicate:false}', pi.status === 200 && pi.body?.received === true && pi.body?.duplicate === false, show(pi.body));
  check('webhook', 'C po płatności BLIK: status active', !!(await pollSub(C.token, (s) => s.status === 'active')));
  const s = (await msub('C /me/subscription BLIK', C.token)).body;
  check('me/subscription', 'BLIK: billingMode manual_renewal, paymentMethod blik, blikMode manual_renewal, nextBillingAt null, renewalRequired true', s.billingMode === 'manual_renewal' && s.paymentMethod === 'blik' && s.blikMode === 'manual_renewal' && s.nextBillingAt === null && s.renewalRequired === true, show(s));
  const k = idem('C-renew');
  const r1 = await call('C renew blik', 'POST', '/v1/me/renew', { token: C.token, key: k, body: { method: 'blik' } });
  check('renew', 'renew BLIK PLN → 201 {subscriptionId, payment{blik, manual_renewal, checkoutUrl}}', r1.status === 201 && r1.body?.payment?.method === 'blik' && r1.body?.payment?.blikMode === 'manual_renewal' && typeof r1.body?.payment?.checkoutUrl === 'string', show(r1.body));
  const r1b = await call('C renew replay', 'POST', '/v1/me/renew', { token: C.token, key: k, body: { method: 'blik' } });
  check('renew', 'renew: powtórka klucza → Idempotent-Replayed: true', r1b.status === 201 && r1b.replayed);
  const r2 = await call('C renew card', 'POST', '/v1/me/renew', { token: C.token, key: idem('C-renew'), body: { method: 'card' } });
  check('renew', 'renew kartą (manual_renewal) → 201, blikMode null', r2.status === 201 && r2.body?.payment?.method === 'card' && r2.body?.payment?.blikMode === null, show(r2.body?.payment));
  const r3 = await call('C renew paypal', 'POST', '/v1/me/renew', { token: C.token, key: idem('C-renew'), body: { method: 'paypal' } });
  check('renew', 'renew method=paypal → 422 method_not_available (method:"paypal")', isProblem(r3, 422, 'method_not_available') && r3.body?.method === 'paypal', show(r3.body));
  check('renew', 'renew bez Idempotency-Key → 400 idempotency_key_required', isProblem(await call('C renew bez klucza', 'POST', '/v1/me/renew', { token: C.token, body: { method: 'blik' } }), 400, 'idempotency_key_required'));
  // renew + EUR wymaga planu EUR przy manual_renewal – nieosiągalne przez API (BLIK EUR jest odrzucany), więc tymczasowo zmieniamy plan w FAKE bazie launchera
  // Stare id ceny nie zmienia waluty snapshotu: trigger zostawia już zapisane price_currency (COALESCE).
  // Żeby odnowienie poszło w EUR, ustawiamy katalog standard i snapshot tej komórki (legacy standard-month-eur).
  await db.query(`UPDATE subscriptions SET plan_id='standard', legacy_plan_id='standard-month-eur', billing_interval='month', price_currency='EUR', locked_price_minor=349 WHERE id=$1`, [C.sub]);
  const r5 = await call('C renew blik, plan EUR (zmiana planu w bazie fake)', 'POST', '/v1/me/renew', { token: C.token, key: idem('C-renew'), body: { method: 'blik' } });
  await db.query(`UPDATE subscriptions SET plan_id='standard', legacy_plan_id='standard-month-pln', billing_interval='month', price_currency='PLN', locked_price_minor=1499 WHERE id=$1`, [C.sub]);
  check('renew', 'renew BLIK przy planie EUR → 422 currency_not_supported_for_method {blik, EUR, [PLN]} (wymagało zmiany planu w bazie fake)', isProblem(r5, 422, 'currency_not_supported_for_method') && r5.body?.method === 'blik' && r5.body?.currency === 'EUR' && eq(r5.body?.allowedCurrencies, ['PLN']), show(r5.body));

  // ---------- D: BLIK EUR i błędy checkout
  const D = S.D = await signup('D signup', 'd');
  const r = await checkoutC('D checkout BLIK EUR', D.token, 'standard-month-eur', 'blik', sub('d'));
  check('checkout', 'BLIK + plan EUR → 422 currency_not_supported_for_method {method:blik, currency:EUR, allowedCurrencies:[PLN]}', isProblem(r, 422, 'currency_not_supported_for_method') && r.body?.method === 'blik' && r.body?.currency === 'EUR' && eq(r.body?.allowedCurrencies, ['PLN']), show(r.body));
  const w = await me('D /me po 422', D.token);
  check('checkout', '422 currency nie tworzy subskrypcji ani instancji', w.body?.subscription === null && w.body?.instance === null);
  const r2b = await checkoutC('D checkout paypal', D.token, 'standard-month-pln', 'paypal', sub('d'));
  check('checkout', 'method=paypal (wyłączony) → 422 method_not_available (method:"paypal")', isProblem(r2b, 422, 'method_not_available') && r2b.body?.method === 'paypal', show(r2b.body));
  check('checkout', 'nieznany plan → 404 plan_not_found', isProblem(await checkoutC('D checkout nieznany plan', D.token, 'no-such-plan', 'card', sub('d')), 404, 'plan_not_found'));
  const r4 = await checkoutC('D checkout zła subdomena', D.token, 'standard-month-pln', 'card', 'Bad_Name');
  check('checkout', 'zła subdomena → 422 subdomain_invalid', isProblem(r4, 422, 'subdomain_invalid'), show(r4.body));
  check('checkout', 'zajęta subdomena → 409 subdomain_taken', isProblem(await checkoutC('D checkout subdomena zajęta', D.token, 'standard-month-pln', 'card', sub('a')), 409, 'subdomain_taken'));
  const r6 = await call('D checkout apiSecret za krótki', 'POST', '/v1/checkout', { token: D.token, key: idem('co'), body: { planId: 'standard-month-pln', subdomain: sub('d'), apiSecret: 'short' } });
  check('checkout', 'apiSecret < 12 znaków → 422 validation_error', isProblem(r6, 422, 'validation_error'), show(r6.body?.errors));
  const r7 = await call('D checkout nieznany klucz instanceSettings', 'POST', '/v1/checkout', { token: D.token, key: idem('co'), body: { planId: 'standard-month-pln', subdomain: sub('d'), apiSecret: 'abcdefghijklmnop', instanceSettings: { extra: 1 } } });
  check('instanceSettings', 'nieznany klucz w instanceSettings → 422 validation_error (nie invalid_instance_settings)', isProblem(r7, 422, 'validation_error'), show(r7.body));
  check('checkout', 'bez tokenu → 401 unauthorized', isProblem(await call('D checkout bez tokenu', 'POST', '/v1/checkout', { key: idem('co'), body: { planId: 'standard-month-pln', subdomain: sub('d'), apiSecret: 'abcdefghijklmnop' } }), 401, 'unauthorized'));
  void secretsApi;
}
