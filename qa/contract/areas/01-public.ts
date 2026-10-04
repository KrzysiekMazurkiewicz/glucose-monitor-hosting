import { check, eq, show, call, specRequired, isProblem, RUN, emails, db } from '../common.ts';
export const name = 'publiczne i capabilities';

const featureKeys = (plan: any) => (plan?.features ?? []).map((f: { key: string }) => f.key).sort();
const priceCells = (prices: any) => Object.entries(prices ?? {}).flatMap(([interval, byCur]) =>
  Object.entries(byCur as Record<string, { priceMinor?: number; purchasable?: boolean }>).map(([currency, cell]) => ({
    interval, currency, priceMinor: cell?.priceMinor, purchasable: cell?.purchasable,
  })),
).sort((a, b) => `${a.interval}:${a.currency}`.localeCompare(`${b.interval}:${b.currency}`));

export async function run() {
  const h = await call('healthz', 'GET', '/healthz');
  check('public', 'GET /healthz → 200 {ok:true}', h.status === 200 && h.body?.ok === true);

  // Plus jest w katalogu, ale publiczna lista pokazuje go dopiero, gdy jest w sprzedaży i ma cenę > 0.
  await db.query(`UPDATE plans SET is_active=true, active=true WHERE id='plus'`);
  await db.query(`UPDATE plan_prices SET price_minor=9900 WHERE plan_id='plus' AND interval='year' AND currency='EUR'`);
  const plans = await call('plans', 'GET', '/v1/plans');
  const items = plans.body?.items ?? [];
  const byId = Object.fromEntries(items.map((p: any) => [p.id, p]));
  const trial = byId.trial;
  const standard = byId.standard;
  const plus = byId.plus;
  check('public', 'GET /v1/plans → 200 i dokładnie trzy moduły: plus, standard, trial', plans.status === 200 && eq(items.map((p: any) => p.id).sort(), ['plus', 'standard', 'trial']), show(items.map((p: any) => p.id)));
  check('public', 'Trial: tier trial, trialDays 14, funkcje backups/export/support, bez aaps_build, prices puste',
    trial?.tier === 'trial' && trial.trialDays === 14 && eq(featureKeys(trial), ['backups', 'export', 'support']) && eq(priceCells(trial?.prices), []), show(priceCells(trial?.prices)));
  check('public', 'Standard: dokładnie trzy komórki month/EUR 349, month/PLN 1499, year/EUR 3490, każda purchasable true, bez USD i bez aaps_build',
    eq(priceCells(standard?.prices), [
      { interval: 'month', currency: 'EUR', priceMinor: 349, purchasable: true },
      { interval: 'month', currency: 'PLN', priceMinor: 1499, purchasable: true },
      { interval: 'year', currency: 'EUR', priceMinor: 3490, purchasable: true },
    ]) && eq(standard?.intervals, ['month', 'year']) && eq(featureKeys(standard), ['backups', 'export', 'support']), show(priceCells(standard?.prices)));
  check('public', 'Plus: tylko year/EUR 9900 purchasable false (AAPS_BUILDER_ENABLED wyłączone, plan ma aaps_build), brak month i innych walut, intervals [year], funkcje aaps_build/backups/export/support',
    plus?.tier === 'plus' && eq(plus?.intervals, ['year'])
    && eq(priceCells(plus?.prices), [{ interval: 'year', currency: 'EUR', priceMinor: 9900, purchasable: false }])
    && eq(featureKeys(plus), ['aaps_build', 'backups', 'export', 'support']), show({ intervals: plus?.intervals, cells: priceCells(plus?.prices), features: featureKeys(plus) }));
  check('public', 'GET /v1/plans Cache-Control = "public, max-age=60" i Vary = "Accept-Language, CF-IPCountry"',
    (plans as any).headers['cache-control'] === 'public, max-age=60' && (plans as any).headers['vary'] === 'Accept-Language, CF-IPCountry',
    `cache=${String((plans as any).headers['cache-control'])} vary=${String((plans as any).headers['vary'])}`);
  await db.query(`UPDATE plan_prices SET price_minor=0 WHERE plan_id='plus' AND interval='year' AND currency='EUR'`);
  await db.query(`UPDATE plans SET is_active=false, active=false WHERE id='plus'`);

  const currencyOf = async (label: string, headers: Record<string, string>) => (await call(label, 'GET', '/v1/plans', { headers })).body?.suggestedCurrency;
  check('public', 'suggestedCurrency: CF-IPCountry PL → PLN', await currencyOf('plans PL', { 'cf-ipcountry': 'PL' }) === 'PLN');
  check('public', 'suggestedCurrency: CF-IPCountry DE → EUR', await currencyOf('plans DE', { 'cf-ipcountry': 'DE' }) === 'EUR');
  check('public', 'suggestedCurrency: CF-IPCountry US → USD', await currencyOf('plans US', { 'cf-ipcountry': 'US' }) === 'USD');
  check('public', 'suggestedCurrency: CF-IPCountry XX + Accept-Language pl-PL → PLN', await currencyOf('plans XX pl', { 'cf-ipcountry': 'XX', 'accept-language': 'pl-PL' }) === 'PLN');
  check('public', 'suggestedCurrency: CF-IPCountry T1 + Accept-Language en-US → USD', await currencyOf('plans T1 en-US', { 'cf-ipcountry': 'T1', 'accept-language': 'en-US' }) === 'USD');

  const cap = await call('capabilities', 'GET', '/v1/billing/capabilities');
  const cb = cap.body;
  check('capabilities', 'GET /v1/billing/capabilities → 200, wszystkie pola required (methods, currencies, blikMode, reminderDays)', cap.status === 200 && specRequired('BillingCapabilities').every((k) => k in cb), show(Object.keys(cb ?? {})));
  check('capabilities', 'nagłówek Cache-Control = "public, max-age=60"', (cap as any).headers['cache-control'] === 'public, max-age=60', String((cap as any).headers['cache-control']));
  check('capabilities', 'methods = [card, blik, p24, sepa_debit] (PAYMENT_METHODS, PAYPAL_ENABLED=false)', eq(cb?.methods, ['card', 'blik', 'p24', 'sepa_debit']), show(cb?.methods));
  check('capabilities', 'waluty aktywnych planów to EUR i PLN (Plus USD = 0 i nieaktywny): card [EUR,PLN], blik [PLN], p24 [PLN], sepa_debit [EUR]',
    eq(cb?.currencies, { card: ['EUR', 'PLN'], blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] }), show(cb?.currencies));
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
