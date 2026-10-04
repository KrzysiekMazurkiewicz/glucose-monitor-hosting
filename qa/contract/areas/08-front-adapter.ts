import { check, eq, show, call, ctrl, isProblem, spec, S, jwts, emails, secretsApi, idem, sub, newMagicToken, recs, RUN, ADMIN, PASSWORD, API } from '../common.ts';
import { recordingFetch } from '../lib.ts';
export const name = 'prawdziwy adapter HTTP frontu (app/src/api/http.ts) na żywym backendzie';
function memStorage() { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), _m: m }; }
/** Token z ciała odpowiedzi (SESSION_BEARER włączony). Adapter go wyrzuca — sesja idzie cookie `gh_session`. */
function wireToken(path: string): string | undefined {
  const hit = [...recs].reverse().find((r) => r.path === path && typeof r.body?.session?.token === 'string');
  const token = hit?.body?.session?.token as string | undefined;
  if (token) jwts.push(token);
  return token;
}
export async function run() {
  const adapter: any = await import('../dist/adapter.mjs');
  let label = '';
  const st = memStorage();
  const api = adapter.createHttpApi(API, { storage: st, fetchImpl: recordingFetch(() => label) });
  const L = (s: string) => { label = s; };
  L('getPlans'); const catalog = await api.getPlans();
  const plans = catalog?.items;
  const pln = Array.isArray(plans) ? plans.find((p: any) => p.id === 'standard')?.prices?.month?.PLN : undefined;
  check('adapter frontu', 'getPlans() → {suggestedCurrency, items}: trial i standard (Plus nieaktywny schowany), maxInstances number, prices.month.PLN.priceMinor i purchasable', ['EUR', 'PLN', 'USD'].includes(catalog?.suggestedCurrency) && Array.isArray(plans) && eq(plans.map((p: any) => p.id).sort(), ['standard', 'trial']) && plans.every((p: any) => typeof p.maxInstances === 'number') && pln?.priceMinor === 1499 && pln?.purchasable === true, show({ suggestedCurrency: catalog?.suggestedCurrency, ids: Array.isArray(plans) ? plans.map((p: any) => p.id).sort() : plans, pln }));
  L('getPaymentCapabilities'); const caps = await api.getPaymentCapabilities();
  check('adapter frontu', 'getPaymentCapabilities(): card/blik/p24/sepa_debit, waluty EUR+PLN, blikMode manual_renewal, reminderDays [7,3,1]', eq(caps.currencies, { card: ['EUR', 'PLN'], blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] }) && caps.blikMode === 'manual_renewal' && eq(caps.reminderDays, [7, 3, 1]));
  L('getStatus'); check('adapter frontu', 'getStatus() → capacity.{total,taken,free}', typeof (await api.getStatus()).capacity.free === 'number');
  const email = `qa-h-${RUN}@example.test`; emails.push(email);
  L('signup'); const su = await api.signup({ email, password: PASSWORD, locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'beta-1' } });
  const signupJwt = wireToken('/v1/signup');
  check('adapter frontu', 'signup() zwraca SignupResultDto bez tokenu w JS (tokenType Bearer, expiresAt ISO, gh-session-token niezapisywany; surowy JWT jest w ciele)', typeof su.accountId === 'string' && su.session?.token === undefined && su.session?.tokenType === 'Bearer' && typeof su.session?.expiresAt === 'string' && !st._m.has('gh-session-token') && typeof signupJwt === 'string');
  L('getMe'); const m = await api.getMe();
  check('adapter frontu', 'getMe() bez subskrypcji: status/subscription/instance === null (nie undefined), role customer', m.status === null && m.subscription === null && m.instance === null && m.role === 'customer');
  L('getSession'); const ses = await api.getSession();
  check('adapter frontu', 'getSession() → {authenticated:true, email, role:customer}', ses.authenticated === true && ses.email === email && ses.role === 'customer');
  let err: any; L('getSubscription (404)');
  try { await api.getSubscription(); } catch (e) { err = e; }
  check('adapter frontu', 'getSubscription() bez subskrypcji → ApiError{code subscription_not_found, status 404}', err?.name === 'ApiError' && err.problem.code === 'subscription_not_found' && err.problem.status === 404, show(err?.problem));
  const sec = `qa-api-secret-${RUN}-H1`; secretsApi.push(sec);
  err = undefined; L('checkout wrong_units');
  try { await api.checkout({ planId: 'standard-month-pln', subdomain: sub('h'), apiSecret: sec, settings: { units: 'mmol' }, method: 'card', instanceSettings: { units: 'mmol', bgTargetTop: 180 } }, idem('h')); } catch (e) { err = e; }
  check('adapter frontu', 'checkout() 422 → ApiError{code invalid_instance_settings, errors[0]={field instanceSettings.bgTargetTop, code wrong_units}}', err?.problem?.code === 'invalid_instance_settings' && err.problem.errors?.[0]?.field === 'instanceSettings.bgTargetTop' && err.problem.errors?.[0]?.code === 'wrong_units', show(err?.problem));
  err = undefined; L('checkout currency');
  try { await api.checkout({ planId: 'standard-month-eur', subdomain: sub('h'), apiSecret: sec, method: 'blik' }, idem('h')); } catch (e) { err = e; }
  check('adapter frontu', 'checkout() BLIK+EUR → ApiError{currency_not_supported_for_method, method blik, currency EUR, allowedCurrencies [PLN]} przepisane przez problem.ts', err?.problem?.code === 'currency_not_supported_for_method' && err.problem.method === 'blik' && err.problem.currency === 'EUR' && eq(err.problem.allowedCurrencies, ['PLN']), show(err?.problem));
  L('checkout OK');
  const co = await api.checkout({ planId: 'standard-month-pln', subdomain: sub('h'), apiSecret: sec, settings: { units: 'mg/dl' }, method: 'blik', instanceSettings: { units: 'mg/dl', alarmLow: false, bgLow: 62 } }, idem('h'));
  check('adapter frontu', 'checkout() BLIK PLN → CheckoutResponseDto (pending, payment.blikMode manual_renewal)', co.status === 'pending' && co.payment.blikMode === 'manual_renewal');
  L('getSubscription pending'); const hs = await api.getSubscription();
  const entOk = Array.isArray(hs.entitlements) && eq([...hs.entitlements].filter((e: any) => !String(e.key).startsWith('screen_')).map((e: any) => ({ key: e.key, source: e.source })).sort((a: any, b: any) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0), [{ key: 'backups', source: 'plan' }, { key: 'export', source: 'plan' }, { key: 'support', source: 'plan' }]);
  check('adapter frontu', 'getSubscription() pending: suspensionReason null oraz entitlements[] (backups, export, support, source plan)', hs.status === 'pending' && 'suspensionReason' in hs && hs.suspensionReason === null && entOk, show({ status: hs.status, suspensionReason: hs.suspensionReason, entitlements: hs.entitlements }));
  L('requestMagicLink'); await api.requestMagicLink(email);
  const th = await newMagicToken(email, new Set());
  L('verifyMagicLink'); const vs = await api.verifyMagicLink(th); wireToken('/v1/auth/magic-link/verify');
  check('adapter frontu', 'verifyMagicLink() → SessionInfoDto (tokenType Bearer, expiresAt) i nie zapisuje gh-session-token', vs?.token === undefined && vs?.tokenType === 'Bearer' && typeof vs?.expiresAt === 'string' && !st._m.has('gh-session-token'));
  err = undefined; L('verifyMagicLink powtórka');
  try { await api.verifyMagicLink(th); } catch (e) { err = e; }
  const still = await api.getMe();
  check('adapter frontu', 'verifyMagicLink() powtórka → ApiError token_used; cookie sesji zostaje (getMe 200, rola customer)', err?.problem?.code === 'token_used' && still?.role === 'customer' && !st._m.has('gh-session-token'), show(err?.problem));
  L('logout'); await api.logout();
  err = undefined; L('getMe po logout');
  try { await api.getMe(); } catch (e) { err = e; }
  check('adapter frontu', 'logout() klienta: 204 obsłużone, cookie gh_session wygaszone (getMe → 401 unauthorized), gh-session-token nigdy nie zapisany', err?.problem?.code === 'unauthorized' && !st._m.has('gh-session-token'), show(err?.problem));
  err = undefined; L('logout bez sesji');
  try { await api.logout(); } catch (e) { err = e; }
  check('adapter frontu', 'logout() bez sesji: 401 połknięty', err === undefined && !st._m.has('gh-session-token'));
  err = undefined; L('getMe bez sesji');
  try { await api.getMe(); } catch (e) { err = e; }
  check('adapter frontu', 'getMe() bez sesji → ApiError unauthorized (SESSION_BEARER włączony, brak cookie); adapter nie trzyma tokenu', err?.problem?.code === 'unauthorized' && !st._m.has('gh-session-token'), show(err?.problem));

  // admin (po wylogowaniu surowym admina potrzebny NOWY kod TOTP)
  const first = S.firstTotp as string;
  let c = (await ctrl('/totp')).code as string;
  const t0 = Date.now();
  while (c === first && Date.now() - t0 < 65000) { await new Promise((r) => setTimeout(r, 1500)); c = (await ctrl('/totp')).code; }
  const st2 = memStorage();
  const api2 = adapter.createHttpApi(API, { storage: st2, fetchImpl: recordingFetch(() => label) });
  L('adminLogin'); const asess = await api2.adminLogin({ email: ADMIN.email, password: ADMIN.password, totp: c });
  const adminJwt = wireToken('/v1/admin/login');
  check('adapter frontu', 'adminLogin() (nowy kod po wylogowaniu) → SessionInfoDto bez tokenu w JS (tokenType Bearer), gh-session-token niezapisywany', asess?.token === undefined && asess?.tokenType === 'Bearer' && typeof asess?.expiresAt === 'string' && !st2._m.has('gh-session-token') && typeof adminJwt === 'string');
  L('getSession admin'); const asn = await api2.getSession();
  check('adapter frontu', 'admin getSession() → role admin', asn.role === 'admin' && asn.authenticated === true);
  L('listAdminCustomers'); const rows = await api2.listAdminCustomers({});
  check('adapter frontu', 'listAdminCustomers(): paidWhileAdminSuspended boolean, unrefundedPayments tablica, plan trial|standard, accountStatus ∈ AccountStatus', rows.length >= 4 && rows.every((r: any) => typeof r.paidWhileAdminSuspended === 'boolean' && Array.isArray(r.unrefundedPayments) && ['trial', 'standard'].includes(r.plan) && ['pending', 'active', 'past_due', 'suspended', 'deleted'].includes(r.accountStatus)), show(rows.slice(0, 1).map((r: any) => ({ ...r, email: '<email>' }))));
  check('adapter frontu', 'listAdminCustomers() pomija konta bez subskrypcji (D)', !rows.some((r: any) => r.email === S.D.email));
  const replay = adapter.createHttpApi(API, { storage: memStorage(), fetchImpl: (async () => new Response(JSON.stringify(S.accountsWithRefund), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch });
  const rr = await replay.listAdminCustomers({});
  const rc = rr.find((r: any) => r.email === S.C.email);
  check('adapter frontu', 'adapter na NAGRANEJ odpowiedzi /admin/accounts (niezwrócona wpłata): C.paidWhileAdminSuspended true, suspendedByAdmin true, unrefundedPayments[0].amountMinor 1499', rc?.paidWhileAdminSuspended === true && rc?.suspendedByAdmin === true && rc.unrefundedPayments?.length === 1 && rc.unrefundedPayments[0].amountMinor === 1499, show({ ...rc, email: '<email>' }));
  const rf = await replay.listAdminCustomers({ status: 'refund' });
  check('adapter frontu', 'filtr „refund” zwraca tylko konta z paidWhileAdminSuspended (1 konto: C)', rf.length === 1 && rf[0].email === S.C.email, show(rf.length));
  L('admin logout'); await api2.logout();
  check('logout', 'admin: logout przez adapter frontu → surowy JWT z logowania unieważniony (401)', isProblem(await call('admin /me po logout adaptera', 'GET', '/v1/me', { token: adminJwt, role: 'admin' }), 401, 'unauthorized'));
  const specLang = spec.components.schemas.InstanceSettings.properties.language.enum as string[];
  check('typy frontu', 'NS_LANGUAGES (types.ts) == enum InstanceSettings.language (openapi), 24 kody', eq([...adapter.NS_LANGUAGES].sort(), [...specLang].sort()), show({ front: adapter.NS_LANGUAGES.length, spec: specLang.length }));
  check('typy frontu', 'AccountStatus (ACCOUNT_TRANSITIONS) == enum Subscription.status (openapi)', eq(Object.keys(adapter.ACCOUNT_TRANSITIONS).sort(), [...(spec.components.schemas.Subscription.properties.status.enum as string[])].sort()));
  void recs;
}
