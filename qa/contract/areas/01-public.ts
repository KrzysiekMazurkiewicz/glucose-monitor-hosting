import { check, eq, show, call, specRequired, isProblem, RUN, emails } from '../common.ts';
export const name = 'publiczne i capabilities';
export async function run() {
  const h = await call('healthz', 'GET', '/healthz');
  check('public', 'GET /healthz → 200 {ok:true}', h.status === 200 && h.body?.ok === true);
  const plans = await call('plans', 'GET', '/v1/plans');
  const ids = (plans.body?.items ?? []).map((p: any) => p.id).sort();
  check('public', 'GET /v1/plans → 200, 4 plany (trial-14d, standard-month-eur, standard-month-pln, standard-year-eur)', plans.status === 200 && eq(ids, ['standard-month-eur', 'standard-month-pln', 'standard-year-eur', 'trial-14d']), show(ids));
  check('public', '/v1/plans: priceMinor integer ≥ 0 (0 = zwykła wartość), currency ^[A-Z]{3}$', (plans.body?.items ?? []).every((p: any) => Number.isInteger(p.priceMinor) && p.priceMinor >= 0 && /^[A-Z]{3}$/.test(p.currency)));
  const cap = await call('capabilities', 'GET', '/v1/billing/capabilities');
  const cb = cap.body;
  check('capabilities', 'GET /v1/billing/capabilities → 200, wszystkie pola required (methods, currencies, blikMode, reminderDays)', cap.status === 200 && specRequired('BillingCapabilities').every((k) => k in cb), show(Object.keys(cb ?? {})));
  check('capabilities', 'nagłówek Cache-Control = "public, max-age=60"', (cap as any).headers['cache-control'] === 'public, max-age=60', String((cap as any).headers['cache-control']));
  check('capabilities', 'methods = [card, blik] (PAYPAL_ENABLED=false)', eq(cb?.methods, ['card', 'blik']), show(cb?.methods));
  check('capabilities', 'currencies = {card:[EUR,PLN], blik:[PLN]}', eq(cb?.currencies, { card: ['EUR', 'PLN'], blik: ['PLN'] }), show(cb?.currencies));
  check('capabilities', 'klucze currencies == elementy methods', eq(Object.keys(cb?.currencies ?? {}).sort(), [...(cb?.methods ?? [])].sort()));
  check('capabilities', 'blikMode = manual_renewal, reminderDays = [7,3,1]', cb?.blikMode === 'manual_renewal' && eq(cb?.reminderDays, [7, 3, 1]), `${cb?.blikMode} ${show(cb?.reminderDays)}`);
  const st = await call('status', 'GET', '/v1/status');
  check('public', 'GET /v1/status → 200, capacity.{total,taken,free} integer', st.status === 200 && ['total', 'taken', 'free'].every((k) => Number.isInteger(st.body?.capacity?.[k])), show(st.body));
  const sd = await call('subdomain free', 'GET', `/v1/subdomain/qa-free-${RUN}/available`);
  check('public', 'GET /v1/subdomain/{name}/available → available:true', sd.status === 200 && sd.body?.available === true);
  const sd2 = await call('subdomain too short', 'GET', `/v1/subdomain/ab/available`);
  check('public', 'subdomena "ab" → available:false, reason too_short', sd2.status === 200 && sd2.body?.available === false && sd2.body?.reason === 'too_short', show(sd2.body));
  const wlEmail = `qa-wl-${RUN}@example.test`; emails.push(wlEmail);
  const wl = await call('waitlist', 'POST', '/v1/waitlist', { body: { email: wlEmail, locale: 'pl', consent: true } });
  check('public', 'POST /v1/waitlist → 202 {position ≥ 1}', wl.status === 202 && wl.body?.position >= 1, show(wl.body));
  const wl2 = await call('waitlist bad email', 'POST', '/v1/waitlist', { body: { email: 'not-an-email', consent: true } });
  check('public', 'POST /v1/waitlist zły e-mail → 422 validation_error', isProblem(wl2, 422, 'validation_error'), show(wl2.body));
}
