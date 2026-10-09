import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { withTx } from '../../src/db.js';
import { retryFailedProvisioning } from '../../src/orchestrator/provisioning.js';
import { runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import { PROVIDER_ACTION_LEASE_MS, runProviderCancellations } from '../../src/services/provider-cancellations.js';
import { applyEvent, lockSub } from '../../src/services/subscriptions.js';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * Decyzja właściciela z 9.10.2026 (R2B-1, A): zawieszenie przez admina wstrzymuje pobieranie opłat u dostawcy płatności (Stripe `pause_collection`
 * z unieważnianiem faktur, jak po nieudanym zakładaniu), a wznowienie przez admina je przywraca – tylko to wstrzymanie, które zrobiło zawieszenie.
 * Zlecenia idą trwałą kolejką `provider_cancellations` (PR-14), zapisane w transakcji przejścia. Dane wymyślone.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id: string = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  const token: string = res.json.session.token;
  return { id, token };
}
type Admin = Awaited<ReturnType<typeof makeAdmin>>;

const post = (token: string, url: string, body: unknown) => h.api('POST', url, { token, body });
const suspend = (admin: Admin, o: OrderResult) => post(admin.token, `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { reason: 'Prośba rodziny na czas wyjazdu' });
const release = (admin: Admin, o: OrderResult, route: 'unsuspend' | 'resume' = 'unsuspend') =>
  post(admin.token, `/v1/admin/subscriptions/${o.subscriptionId}/${route}`, { reason: 'Wyjazd się skończył' });
const impact = async (admin: Admin, o: OrderResult) => (await h.api('GET', `/v1/admin/clients/${o.subscriptionId}/impact`, { token: admin.token })).json;
const rows = async (subscriptionId: string) =>
  (await h.ctx.db.query(`SELECT provider_sub_id, action, reason, status FROM provider_cancellations WHERE subscription_id=$1 ORDER BY id`, [subscriptionId])).rows;
const audits = async (subscriptionId: string, action: string) =>
  (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [action, subscriptionId])).rows.map((r) => r.meta);
const deleteAccount = async (o: OrderResult) =>
  expect((await h.api('DELETE', '/v1/me', { token: await h.tokenFor(o.accountId), body: { confirm: 'DELETE' } })).status).toBe(202);

/** Standard kartą, opłacony: subskrypcja cykliczna u dostawcy (`provider_sub_id`), instancja działa */
async function activeCard(providerSubId: string): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId });
  await h.queue.drain();
  expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  return o;
}

/** Standard opłacony jednorazowo w PLN (BLIK albo P24): odnowienie ręczne, bez subskrypcji u dostawcy */
async function activeOneOff(method: 'blik' | 'p24'): Promise<OrderResult> {
  const o = await placeOrder(h, { planId: 'standard-month-pln', method });
  await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: `pi_r2b1_${method}`, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', method }), { created: h.clock.now() }));
  await h.queue.drain();
  expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', billing_mode: 'manual_renewal', provider_sub_id: null });
  return o;
}

/** okres próbny (plan za 0): bez dostawcy */
async function trialPerson(): Promise<OrderResult> {
  const u = await h.signup();
  const subdomain = `r2b1t${Math.random().toString(36).slice(2, 8)}`;
  const r = await h.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await h.queue.drain();
  return { subscriptionId: r.json.subscriptionId, instanceId: r.json.instanceId, token: u.token, accountId: u.accountId, subdomain, email: u.email };
}

describe('Zawieszenie przez admina wstrzymuje pobieranie u dostawcy, a wznowienie je przywraca (decyzja właściciela 9.10.2026)', () => {
  it('karta: zawieszenie wstrzymuje pobieranie, zdjęcie zawieszenia je wznawia, tak samo starszą trasą „resume”; nic nie jest anulowane', async () => {
    const admin = await makeAdmin();
    const o = await activeCard('sub_r2b1_card');
    expect((await impact(admin, o)).suspend.billingPaused).toBe(true);
    expect((await suspend(admin, o)).status).toBe(200);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_card']); // próba zaraz po commicie
    expect(await rows(o.subscriptionId)).toEqual([{ provider_sub_id: 'sub_r2b1_card', action: 'pause', reason: 'admin_suspend', status: 'done' }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_paused')).toEqual([{ providerSubId: 'sub_r2b1_card', reason: 'admin_suspend', attempts: 1 }]);
    expect((await impact(admin, o)).resume.billingResumes).toBe(true);
    expect(h.payments.resumedCollection).toEqual([]);

    expect((await release(admin, o)).status).toBe(200);
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_card']);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.reason}:${r.status}`)).toEqual(['pause:admin_suspend:done', 'resume:admin_resume:done']);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_resumed')).toEqual([{ providerSubId: 'sub_r2b1_card', reason: 'admin_resume', attempts: 1 }]);
    expect((await impact(admin, o)).resume.billingResumes).toBe(false); // nic już nie jest wstrzymane

    // drugie zawieszenie i wznowienie starszą trasą `resume` (to samo zdarzenie ADMIN_RESUME)
    expect((await suspend(admin, o)).status).toBe(200);
    expect((await release(admin, o, 'resume')).status).toBe(200);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_card', 'sub_r2b1_card']);
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_card', 'sub_r2b1_card']);
    expect(h.payments.cancelled).toEqual([]);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });

  it('wpłata z faktury, która była już w drodze: zapisana i „Do zwrotu”, bez wznowienia konta i bez wznowienia pobierania', async () => {
    const admin = await makeAdmin();
    const o = await activeCard('sub_r2b1_inflight');
    await suspend(admin, o);
    await h.queue.drain();
    h.clock.advance(DAY);
    const at = h.clock.now();
    await h.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
      invoiceId: 'in_r2b1_inflight', subscriptionId: o.subscriptionId, providerSubId: 'sub_r2b1_inflight', amount: 349, currency: 'eur', periodStart: at, periodEnd: new Date(at.getTime() + 31 * DAY),
    }), { created: at }));
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'suspended', suspended_by_admin: true });
    expect(await audits(o.subscriptionId, 'payment.received_on_admin_suspended')).toHaveLength(1);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_inflight']);
    expect(h.payments.resumedCollection).toEqual([]);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.reason}`)).toEqual(['pause:admin_suspend']);
  });

  it('zawieszenie, a potem RODO: anulowanie u dostawcy wygrywa i wznowienia nie ma, także gdy wstrzymanie jeszcze czeka na Stripe', async () => {
    const admin = await makeAdmin();
    // A: wstrzymanie wykonane, potem klient żąda usunięcia
    const a = await activeCard('sub_r2b1_gdpr');
    await suspend(admin, a);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_gdpr']);
    await deleteAccount(a);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_r2b1_gdpr', atPeriodEnd: false }]);
    expect((await release(admin, a)).status).toBe(409); // żądania usunięcia admin nie cofa
    expect((await impact(admin, a)).resume.billingResumes).toBe(false);

    // B: wstrzymanie czeka (Stripe niedostępny), a klient żąda usunięcia
    const pause = h.payments.pauseCollection.bind(h.payments);
    const calls: string[] = [];
    let down = true;
    h.payments.pauseCollection = async (i) => { calls.push(i.providerSubId); if (down) throw new Error('stripe down'); return pause(i); };
    const b = await activeCard('sub_r2b1_gdpr_wait');
    await suspend(admin, b);
    expect(calls).toEqual(['sub_r2b1_gdpr_wait']); // pierwsza próba nieudana
    await deleteAccount(b);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_r2b1_gdpr', atPeriodEnd: false }, { providerSubId: 'sub_r2b1_gdpr_wait', atPeriodEnd: false }]); // anulowanie nie czeka
    down = false;
    h.clock.advance(MIN);
    await runProviderCancellations(h.ctx);
    expect(calls).toEqual(['sub_r2b1_gdpr_wait']); // wstrzymanie po anulowaniu kończy się bez wywołania
    expect((await rows(b.subscriptionId)).map((r) => `${r.action}:${r.status}`)).toEqual(['pause:done', 'cancel:done']);

    h.clock.advance(72 * HOUR);
    expect((await runMaintenanceTick(h.ctx)).purged).toBe(2);
    expect(h.payments.cancelled).toHaveLength(2); // purge nie dubluje anulowania
    expect(h.payments.resumedCollection).toEqual([]);
    expect((await rows(a.subscriptionId)).map((r) => `${r.action}:${r.reason}`)).toEqual(['pause:admin_suspend', 'cancel:gdpr_request']);
  });

  it('pobieranie wstrzymane przez nieudane zakładanie: admin nie zawiesza i nie wznawia takiej subskrypcji (409), pobieranie zostaje wstrzymane; po udanym ponowieniu zawieszenie wstrzymuje własnym zleceniem', async () => {
    const admin = await makeAdmin();
    const o = await placeOrder(h);
    h.runtime.probeOk = false;
    await payRecurring(h, o, { providerSubId: 'sub_r2b1_prov' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_prov']);
    expect((await suspend(admin, o)).status).toBe(409);
    expect((await release(admin, o)).status).toBe(409);
    expect((await release(admin, o, 'resume')).status).toBe(409);
    expect(h.payments.resumedCollection).toEqual([]);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.reason}`)).toEqual(['pause:provision_failed']);

    h.runtime.probeOk = true;
    expect(await retryFailedProvisioning(h.ctx, o.subscriptionId, admin.id)).toBe(true);
    await h.queue.drain();
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_prov']); // udane ponowienie wznawia (PR-14)
    expect((await suspend(admin, o)).status).toBe(200);
    expect((await release(admin, o)).status).toBe(200);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.reason}`)).toEqual(['pause:provision_failed', 'resume:provision_ok', 'pause:admin_suspend', 'resume:admin_resume']);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_prov', 'sub_r2b1_prov']);
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_prov', 'sub_r2b1_prov']);
  });

  it('pobieranie wstrzymane z innego powodu (stan sprzed kolejki albo z czasu cofnięcia wdrożenia): zawieszenie go nie przejmuje, zdjęcie zawieszenia go nie wznawia, a okno wznowienia tego nie obiecuje', async () => {
    const admin = await makeAdmin();
    const o = await activeCard('sub_r2b1_other');
    // pobieranie wstrzymało nieudane zakładanie, a wznowienia nie zapisano (np. zakładanie dokończył kod sprzed kolejki)
    await h.ctx.db.query(
      `INSERT INTO provider_cancellations(subscription_id, provider_sub_id, action, reason, status, next_attempt_at, created_at, done_at) VALUES ($1,$2,'pause','provision_failed','done',$3,$3,$3)`,
      [o.subscriptionId, 'sub_r2b1_other', h.clock.now()],
    );
    expect((await suspend(admin, o)).status).toBe(200);
    expect(h.payments.pausedCollection).toEqual([]); // już wstrzymane: bez drugiego zlecenia
    expect((await impact(admin, o)).resume.billingResumes).toBe(false);
    expect((await release(admin, o)).status).toBe(200);
    expect(h.payments.resumedCollection).toEqual([]);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.reason}`)).toEqual(['pause:provision_failed']);
  });

  it('BLIK jednorazowo, odnowienie ręczne P24 i okres próbny: zawieszenie i wznowienie bez zleceń u dostawcy (karta obok – ze zleceniami)', async () => {
    const admin = await makeAdmin();
    const blik = await activeOneOff('blik');
    const p24 = await activeOneOff('p24');
    const trial = await trialPerson();
    const card = await activeCard('sub_r2b1_control');
    for (const o of [blik, p24, trial, card]) {
      expect((await impact(admin, o)).suspend.billingPaused, o.subdomain).toBe(o === card);
      expect((await suspend(admin, o)).status).toBe(200);
      expect((await impact(admin, o)).resume.billingResumes, o.subdomain).toBe(o === card);
      expect((await release(admin, o)).status).toBe(200);
    }
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_control']);
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_control']);
    for (const o of [blik, p24, trial]) expect(await rows(o.subscriptionId)).toEqual([]);
  });
});

/*
 * Krok ręczny po wdrożeniu i po powrocie z cofnięcia (te same zapytania są w opisie PR-u, sekcja „Wdrożenie”): zawieszenie przez admina sprzed tej zmiany
 * (albo zrobione przez stary kod w czasie cofnięcia) nie ma wstrzymania, więc karta dalej jest obciążana. Zapytanie dopisuje wstrzymanie z powodem
 * `admin_suspend`, więc późniejsze zdjęcie zawieszenia je wznowi; ponowne wykonanie niczego nie dubluje.
 */
const ADMIN_PAUSE_PREVIEW = `SELECT s.id, s.status, s.provider_sub_id FROM subscriptions s WHERE s.suspended_by_admin AND s.billing_mode = 'recurring' AND s.provider_sub_id IS NOT NULL AND s.status IN ('suspended', 'scheduled_deletion') AND COALESCE((SELECT c.action FROM provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY (c.action = 'cancel') DESC, c.id DESC LIMIT 1), 'resume') = 'resume' ORDER BY s.id;`;
const ADMIN_PAUSE_INSERT = `INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at, created_at) SELECT s.id, s.provider_sub_id, 'pause', 'admin_suspend', now(), now() FROM subscriptions s WHERE s.suspended_by_admin AND s.billing_mode = 'recurring' AND s.provider_sub_id IS NOT NULL AND s.status IN ('suspended', 'scheduled_deletion') AND COALESCE((SELECT c.action FROM provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY (c.action = 'cancel') DESC, c.id DESC LIMIT 1), 'resume') = 'resume';`;

describe('Krok ręczny: zawieszenia przez admina bez wstrzymania (sprzed wdrożenia albo z czasu cofnięcia)', () => {
  it('podgląd wskazuje tylko zawieszenie przez admina z kartą bez wstrzymania; INSERT je wstrzymuje, powtórka niczego nie dubluje, a zdjęcie zawieszenia wznawia', async () => {
    await h.close();
    // zegar testu od teraz: zlecenie z `now()` bazy jest wtedy do wykonania po minucie zegara testu
    h = await createHarness({ start: new Date().toISOString(), env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } });
    const admin = await makeAdmin();
    const old = await activeCard('sub_r2b1_old');
    await suspend(admin, old);
    await h.ctx.db.query(`DELETE FROM provider_cancellations WHERE subscription_id=$1`, [old.subscriptionId]); // zawieszenie zrobione kodem bez tej zmiany
    h.payments.pausedCollection.length = 0;
    const paused = await activeCard('sub_r2b1_paused'); // zawieszone już nowym kodem: ma wstrzymanie
    await suspend(admin, paused);
    const gdpr = await activeCard('sub_r2b1_gone'); // zawieszone, potem RODO: anulowane
    await suspend(admin, gdpr);
    await deleteAccount(gdpr);
    const unpaid = await activeCard('sub_r2b1_unpaid'); // zawieszone za brak płatności: nie przez admina
    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended' WHERE id=$1`, [unpaid.subscriptionId]);
    const blik = await activeOneOff('blik');
    await suspend(admin, blik);

    expect((await h.ctx.db.query(ADMIN_PAUSE_PREVIEW)).rows.map((r) => r.provider_sub_id)).toEqual(['sub_r2b1_old']);
    await h.ctx.db.query(ADMIN_PAUSE_INSERT);
    await h.ctx.db.query(ADMIN_PAUSE_INSERT);
    expect((await h.ctx.db.query(ADMIN_PAUSE_PREVIEW)).rows).toEqual([]);
    expect((await rows(old.subscriptionId)).map((r) => `${r.action}:${r.reason}:${r.status}`)).toEqual(['pause:admin_suspend:pending']);
    expect((await rows(paused.subscriptionId)).map((r) => r.action)).toEqual(['pause']);

    h.clock.advance(MIN);
    await runMaintenanceTick(h.ctx);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_paused', 'sub_r2b1_gone', 'sub_r2b1_old']);
    expect((await release(admin, old)).status).toBe(200);
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_old']);
  });
});

describe('Zlecenia zawieszenia w kolejce: współbieżność i restart', () => {
  /** zdarzenie admina zapisane jak przez trasę, ale proces pada zaraz po commicie: próba po commicie przepada, zlecenie czeka na pętlę maintenance */
  async function eventThenCrash(subscriptionId: string, event: 'ADMIN_SUSPEND' | 'ADMIN_RESUME', adminId: string) {
    await withTx(h.ctx.db, async (tx) => {
      const s = await lockSub(tx, subscriptionId);
      expect((await applyEvent(h.ctx, tx, () => {}, s!, event, { actor: { type: 'admin', id: adminId } })).applied).toBe(true);
    });
  }
  /** wolny Stripe: przebiegi nakładają się */
  const slow = (f: (i: { providerSubId: string }) => Promise<void>) => async (i: { providerSubId: string }) => { await new Promise((r) => setTimeout(r, 30)); return f(i); };

  it('restart zaraz po commicie i dwa ticki naraz: jedno wywołanie u dostawcy na wstrzymanie i jedno na wznowienie, audyt raz', async () => {
    const admin = await makeAdmin();
    const o = await activeCard('sub_r2b1_ticks');
    h.payments.pauseCollection = slow(h.payments.pauseCollection.bind(h.payments));
    h.payments.resumeCollection = slow(h.payments.resumeCollection.bind(h.payments));
    await eventThenCrash(o.subscriptionId, 'ADMIN_SUSPEND', admin.id);
    expect(h.payments.pausedCollection).toEqual([]);
    expect(await rows(o.subscriptionId)).toMatchObject([{ action: 'pause', reason: 'admin_suspend', status: 'pending' }]);
    await Promise.all([runMaintenanceTick(h.ctx), runMaintenanceTick(h.ctx), runProviderCancellations(h.ctx), runProviderCancellations(h.ctx)]);
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_ticks']);

    await eventThenCrash(o.subscriptionId, 'ADMIN_RESUME', admin.id);
    expect(h.payments.resumedCollection).toEqual([]);
    await Promise.all([runMaintenanceTick(h.ctx), runMaintenanceTick(h.ctx), runProviderCancellations(h.ctx), runProviderCancellations(h.ctx)]);
    expect(h.payments.resumedCollection).toEqual(['sub_r2b1_ticks']);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.status}`)).toEqual(['pause:done', 'resume:done']);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_paused')).toHaveLength(1);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_resumed')).toHaveLength(1);
  });

  it('restart w połowie wywołania wstrzymania: w czasie dzierżawy nikt inny nie woła Stripe’a, po niej jedna powtórka (to samo ustawienie), spóźniony wynik martwego przebiegu niczego nie nadpisuje', async () => {
    const admin = await makeAdmin();
    const o = await activeCard('sub_r2b1_crash');
    const ok = h.payments.pauseCollection.bind(h.payments);
    let entered!: () => void;
    const inCall = new Promise<void>((r) => { entered = r; });
    let unblock!: () => void;
    const hang = new Promise<void>((r) => { unblock = r; });
    // przebieg, który „pada” w trakcie wywołania: Stripe przyjął wstrzymanie, ale wynik nie wraca
    h.payments.pauseCollection = async (i) => { h.payments.pausedCollection.push(i.providerSubId); entered(); await hang; };
    const req = suspend(admin, o); // próba zaraz po commicie wisi
    expect(await Promise.race([inCall.then(() => 'in_call'), req.then(() => 'answered')])).toBe('in_call');
    h.payments.pauseCollection = ok;
    await Promise.all([runMaintenanceTick(h.ctx), runProviderCancellations(h.ctx)]); // dzierżawa trwa: nikt inny nie bierze zlecenia
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_crash']);
    expect(await rows(o.subscriptionId)).toMatchObject([{ action: 'pause', status: 'pending' }]);
    h.clock.advance(PROVIDER_ACTION_LEASE_MS);
    await runProviderCancellations(h.ctx); // po dzierżawie: powtórka (Stripe dostaje to samo ustawienie)
    expect(h.payments.pausedCollection).toEqual(['sub_r2b1_crash', 'sub_r2b1_crash']);
    unblock();
    expect((await req).status).toBe(200);
    await runProviderCancellations(h.ctx);
    expect(h.payments.pausedCollection).toHaveLength(2);
    expect(await rows(o.subscriptionId)).toMatchObject([{ action: 'pause', status: 'done' }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_paused')).toEqual([{ providerSubId: 'sub_r2b1_crash', reason: 'admin_suspend', attempts: 2 }]);
  });
});
