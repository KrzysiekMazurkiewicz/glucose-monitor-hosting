import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { DAY_MS } from '../../src/domain/time.js';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * PR-21 (AUD-023, AUD-174, AUD-179): akcje panelu admina, których skutki trzeba znać przed kliknięciem.
 *  - AUD-023: okno „Usuń konto” bierze osoby konta z serwera (`GET /v1/admin/clients/{id}/impact`), a „Usuń tylko tę osobę” idzie ścieżką klienta
 *    (`requestInstanceRemoval`), więc pozostałe osoby konta zostają.
 *  - AUD-174: zawieszenie i wznowienie wymagają powodu, który trafia do audytu; termin usunięcia danych podaje serwer.
 *  - AUD-179: zatwierdzenie zdarzenia, które dalej czeka (`manual_review`), nie jest „approved”.
 * Dane wymyślone (`@example.test`, subdomeny `*-pr21`).
 */

let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

async function makeAdmin(panelRole: 'owner' | 'support' | 'finance' | null = null) {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled, panel_role) VALUES ($1,$2,'admin',true,$3) RETURNING id`, [email, await hashPassword('admin-password-123'), panelRole])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}

const post = (token: string, url: string, body?: unknown) => h.api('POST', url, { token, ...(body === undefined ? {} : { body }) });
const get = (token: string, url: string) => h.api('GET', url, { token });
const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
const DAY = DAY_MS;

/** osoba konta z okresu próbnego (jak w admin-account-deletion.test.ts); na koncie jest najwyżej jedna taka */
async function person(token: string, subdomain: string) {
  const r = await h.api('POST', '/v1/checkout', {
    token, headers: { 'idempotency-key': `pr21-${subdomain}-0001` },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' },
  });
  expect(r.status).toBe(202);
  await h.queue.drain();
  return r.json as { subscriptionId: string; instanceId: string };
}

/** kolejna osoba tego samego konta, płatna kartą (cykliczna u dostawcy), po wpłacie aktywna */
async function paidPerson(u: { accountId: string; token: string; email: string }, subdomain: string): Promise<OrderResult> {
  const r = await h.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'standard-month-eur', subdomain, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' } },
  });
  expect(r.status).toBeLessThan(300);
  const o: OrderResult = { subscriptionId: r.json.subscriptionId, instanceId: r.json.instanceId, token: u.token, accountId: u.accountId, subdomain, email: u.email };
  await payRecurring(h, o, { providerSubId: `sub_pr21_${subdomain}` });
  await h.queue.drain();
  expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  return o;
}

/** konto z trzema osobami (scenariusz AUD-023: rodzic prosi o wyłączenie jednego dziecka): okres próbny i dwie płatne */
async function family() {
  const u = await h.signup('rodzina-pr21@example.test');
  const a = await person(u.token, 'kasia-pr21');
  h.clock.advance(1000);
  const b = await paidPerson(u, 'ola-pr21');
  h.clock.advance(1000);
  const c = await paidPerson(u, 'jan-pr21');
  return { u, a, b, c };
}

describe('AUD-174: zawieszenie i wznowienie wymagają powodu, który trafia do audytu', () => {
  it('powód zawieszenia w audycie (przycięty, z id admina); termin usunięcia w odpowiedzi to ten z maila dla klienta', async () => {
    const { u, a } = await family();
    const admin = await makeAdmin();
    const r = await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/suspend`, { reason: '  Prośba rodziny na czas wyjazdu  ' });
    expect(r.status).toBe(200);
    const s = await subRow(h, a.subscriptionId);
    expect(s.status).toBe('suspended');
    const rows = (await h.ctx.db.query(`SELECT actor_type, actor_id, meta FROM audit_log WHERE action='subscription.ADMIN_SUSPEND' AND entity_id=$1`, [a.subscriptionId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_type: 'admin', actor_id: admin.id });
    expect(rows[0].meta).toMatchObject({ from: 'active', to: 'suspended', adminReason: 'Prośba rodziny na czas wyjazdu' });
    // retencja liczona przez serwer: teraz + RETENTION_DAYS (60) + DELETION_WARNING_DAYS (14)
    expect(s.delete_after.getTime()).toBe(h.clock.now().getTime() + 74 * DAY);
    expect(r.json).toMatchObject({ id: a.subscriptionId, status: 'suspended', deleteAfter: s.delete_after.toISOString() });
    const mail = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='suspended' AND lower(to_email)=lower($1)`, [u.email])).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].payload.dataRetainedUntil).toBe(r.json.deleteAfter);
  });

  it('powód wznowienia w audycie: unsuspend (zawieszenie przez admina) i resume; kod maszynowy `reason: unsuspend` zostaje', async () => {
    const { a } = await family();
    const admin = await makeAdmin();
    await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/suspend`, { reason: 'Sprawdzenie konta' });
    const un = await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/unsuspend`, { reason: ' Wyjazd się skończył ' });
    expect(un.status).toBe(200);
    expect(un.json.status).toBe('active');
    expect((await subRow(h, a.subscriptionId)).delete_after).toBeNull(); // zegar retencji wyzerowany
    await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/suspend`, { reason: 'Drugi raz' });
    const re = await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/resume`, { reason: 'Klient poprosił o wznowienie' });
    expect(re.status).toBe(200);
    const rows = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='subscription.ADMIN_RESUME' AND entity_id=$1 ORDER BY id`, [a.subscriptionId])).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].meta).toMatchObject({ reason: 'unsuspend', adminReason: 'Wyjazd się skończył' });
    expect(rows[1].meta).toMatchObject({ adminReason: 'Klient poprosił o wznowienie' });
    expect(rows[1].meta.reason).toBeUndefined();
  });

  const BAD: Array<[string, unknown]> = [
    ['bez ciała', undefined],
    ['pusty obiekt', {}],
    ['pusty powód', { reason: '' }],
    ['same spacje', { reason: '       ' }],
    ['za krótki po przycięciu', { reason: ' ab ' }],
    ['za długi (501 znaków)', { reason: 'x'.repeat(501) }],
    ['powód nie jest tekstem', { reason: 5 }],
    ['obce pole', { reason: 'Prośba rodziny', extra: true }],
  ];
  for (const route of ['suspend', 'resume', 'unsuspend'] as const) {
    it.each(BAD)(`${route} – %s: 422 validation_error, nic się nie zmienia`, async (_name, body) => {
      const { a } = await family();
      const admin = await makeAdmin();
      // resume i unsuspend działają na koncie zawieszonym: stan wyjściowy to zawieszone przez admina (z poprawnym powodem)
      if (route !== 'suspend') expect((await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/suspend`, { reason: 'Stan wyjściowy' })).status).toBe(200);
      const status = (await subRow(h, a.subscriptionId)).status;
      const before = await n(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1`, [a.subscriptionId]);
      const r = await post(admin.token, `/v1/admin/subscriptions/${a.subscriptionId}/${route}`, body);
      expect(r.status).toBe(422);
      expect(r.json.code).toBe('validation_error');
      if (body !== undefined) expect(r.json.errors[0].field).toBe(typeof body === 'object' && body && 'extra' in body ? '(body)' : 'reason');
      expect((await subRow(h, a.subscriptionId)).status).toBe(status);
      expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1`, [a.subscriptionId])).toBe(before);
    });
  }
});

describe('GET /v1/admin/clients/{id}/impact: skutki akcji liczy serwer', () => {
  it('osoby całego konta (subdomena, plan, stan) – niezależnie od tego, od której subskrypcji pytamy; cudze konto nie wchodzi', async () => {
    const { a, b, c } = await family();
    const stranger = await placeOrder(h);
    const admin = await makeAdmin();
    expect((await post(admin.token, `/v1/admin/subscriptions/${b.subscriptionId}/suspend`, { reason: 'Test okna usuwania' })).status).toBe(200);
    expect((await post(admin.token, '/v1/admin/grants', { subscriptionId: a.subscriptionId, plan: 'plus', instanceIds: null, months: 3, reason: 'tester', notify: false })).status).toBe(200);

    const view = async (id: string) => {
      const r = await get(admin.token, `/v1/admin/clients/${id}/impact`);
      expect(r.status).toBe(200);
      return r.json as { subscriptionId: string; people: Array<{ subscriptionId: string; subdomain: string | null; planId: string; tier: string; status: string; current: boolean }> };
    };
    const fromA = await view(a.subscriptionId);
    expect(fromA.subscriptionId).toBe(a.subscriptionId);
    expect(fromA.people.map((p) => [p.subscriptionId, p.subdomain, p.tier, p.status, p.current])).toEqual([
      [a.subscriptionId, 'kasia-pr21', 'trial', 'granted', true],
      [b.subscriptionId, 'ola-pr21', 'standard', 'suspended', false],
      [c.subscriptionId, 'jan-pr21', 'standard', 'active', false],
    ]);
    expect(fromA.people.every((p) => typeof p.planId === 'string' && p.planId.length > 0)).toBe(true);
    const fromB = await view(b.subscriptionId);
    expect(fromB.people.map((p) => [p.subscriptionId, p.current])).toEqual([[a.subscriptionId, false], [b.subscriptionId, true], [c.subscriptionId, false]]);
    expect((await view(stranger.subscriptionId)).people.map((p) => p.subscriptionId)).toEqual([stranger.subscriptionId]);
  });

  it('osoba bez instancji ma subdomain null, usunięta nie jest w ogóle wymieniona; 404, 422 i brak dostępu', async () => {
    const { u, a, b, c } = await family();
    const admin = await makeAdmin();
    await h.ctx.db.query(`UPDATE subscriptions SET status='deleted' WHERE id=$1`, [b.subscriptionId]);
    await h.ctx.db.query(`UPDATE instances SET status='deleted' WHERE subscription_id = ANY($1::uuid[])`, [[a.subscriptionId, b.subscriptionId]]);
    const r = await get(admin.token, `/v1/admin/clients/${a.subscriptionId}/impact`);
    expect(r.status).toBe(200);
    expect(r.json.people.map((p: { subscriptionId: string; subdomain: string | null }) => [p.subscriptionId, p.subdomain])).toEqual([[a.subscriptionId, null], [c.subscriptionId, 'jan-pr21']]);
    expect((await get(admin.token, `/v1/admin/clients/${randomUUID()}/impact`)).status).toBe(404);
    expect((await get(admin.token, '/v1/admin/clients/nie-uuid/impact')).status).toBe(422);
    expect((await get(u.token, `/v1/admin/clients/${a.subscriptionId}/impact`)).status).toBe(403); // klient
    expect((await h.api('GET', `/v1/admin/clients/${a.subscriptionId}/impact`)).status).toBe(401); // bez sesji
  });

  it('zawieszenie: termin = teraz + RETENTION_DAYS + DELETION_WARNING_DAYS, taki jak zapisze „suspend”; pobieranie wstrzymane tylko przy subskrypcji u dostawcy', async () => {
    const admin = await makeAdmin();
    const paid = await placeOrder(h);
    await payRecurring(h, paid, { providerSubId: 'sub_pr21_card' });
    await h.queue.drain();
    const trial = await person((await h.signup()).token, 'proba-pr21');

    const imp = (await get(admin.token, `/v1/admin/clients/${paid.subscriptionId}/impact`)).json;
    expect(imp.suspend).toMatchObject({ dataAfterSuspendDays: 60, warningDays: 14, billingPaused: true });
    expect(imp.suspend.deleteAfter).toBe(new Date(h.clock.now().getTime() + 74 * DAY).toISOString());
    const real = await post(admin.token, `/v1/admin/subscriptions/${paid.subscriptionId}/suspend`, { reason: 'Spór o płatność' });
    expect(real.json.deleteAfter).toBe(imp.suspend.deleteAfter);

    const t = (await get(admin.token, `/v1/admin/clients/${trial.subscriptionId}/impact`)).json;
    expect(t.suspend.billingPaused).toBe(false); // okres próbny: nic nie jest pobierane, nie ma czego wstrzymać
  });

  it('wznowienie: periodEnded tylko dla odnowienia ręcznego po końcu okresu bez aktywnego grantu (scheduler zawiesiłby konto znowu)', async () => {
    const admin = await makeAdmin();
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_pr21_first', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    const read = async () => (await get(admin.token, `/v1/admin/clients/${o.subscriptionId}/impact`)).json.resume as { periodEnded: boolean; currentPeriodEnd: string | null; billingResumes: boolean };
    expect((await read()).periodEnded).toBe(false); // okres opłacony
    const ended = new Date(h.clock.now().getTime() - DAY);
    await h.ctx.db.query('UPDATE subscriptions SET current_period_end=$2 WHERE id=$1', [o.subscriptionId, ended]);
    expect(await read()).toEqual({ periodEnded: true, currentPeriodEnd: ended.toISOString(), billingResumes: false }); // BLIK: pobierania nie było co wstrzymać
    expect((await post(admin.token, '/v1/admin/grants', { subscriptionId: o.subscriptionId, plan: 'plus', instanceIds: null, months: 1, reason: 'family', notify: false })).status).toBe(200);
    expect((await read()).periodEnded).toBe(false); // grant trzyma subskrypcję (markOverdue go pomija)
  });

  it('usunięcie jednej osoby: okno RODO i termin jak u klienta', async () => {
    const { a } = await family();
    const admin = await makeAdmin();
    const imp = (await get(admin.token, `/v1/admin/clients/${a.subscriptionId}/impact`)).json;
    expect(imp.removePerson).toEqual({ windowHours: 72, deleteAfter: new Date(h.clock.now().getTime() + 72 * 3_600_000).toISOString() });
  });
});

describe('AUD-023: „Usuń tylko tę osobę” – ta sama ścieżka co u klienta, pozostałe osoby zostają', () => {
  const del = (token: string, sub: string, confirmEmail: unknown) => post(token, `/v1/admin/clients/${sub}/delete-person`, { confirmEmail });

  it('Usuń tylko tę osobę – pozostałe osoby zostają, konto i sesja klienta też; kasuje dopiero purge po oknie RODO', async () => {
    const { u, a, b, c } = await family();
    const owner = await makeAdmin();
    const r = await del(owner.token, b.subscriptionId, ' Rodzina-PR21@Example.test ');
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ subscriptionId: b.subscriptionId, accountId: u.accountId, peopleLeft: 2 });
    const removeAt = h.clock.now().getTime() + h.config.gdprDeleteDelayHours * 3_600_000;
    expect(new Date(r.json.deleteAfter).getTime()).toBe(removeAt);
    await h.queue.drain();

    expect(await subRow(h, b.subscriptionId)).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'gdpr' });
    expect((await subRow(h, a.subscriptionId)).status).toBe('active');
    expect((await subRow(h, c.subscriptionId)).status).toBe('active');
    expect(h.runtime.containers.get('ns-ola-pr21')!.running).toBe(false); // zatrzymana od razu, nieskasowana
    expect(h.runtime.containers.get('ns-kasia-pr21')!.running).toBe(true);
    expect(h.runtime.containers.get('ns-jan-pr21')!.running).toBe(true);
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(200); // sesja klienta zostaje (RODO całego konta ją unieważnia)
    // audyt: aktor to admin, powód jak u klienta; klient dostaje mail o usunięciu tej osoby
    const aud = (await h.ctx.db.query(`SELECT actor_type, actor_id, meta FROM audit_log WHERE action='subscription.GDPR_DELETE_REQUESTED' AND entity_id=$1`, [b.subscriptionId])).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ actor_type: 'admin', actor_id: owner.id });
    expect(aud[0].meta).toMatchObject({ reason: 'instance_remove' });
    expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='instance_removal_scheduled' AND lower(to_email)=lower($1)`, [u.email])).toBe(1);
    // w dzienniku panelu widać, kto i kogo zgłosił do usunięcia
    const log = (await get(owner.token, '/v1/admin/logs?who=admin')).json as Array<{ text: string; target: string }>;
    expect(log.find((l) => l.text === 'Requested the deletion of a person (GDPR)')).toMatchObject({ target: u.email });
    expect(h.mongo.dropped).toEqual([]); // samo zlecenie niczego nie kasuje

    h.clock.advance(73 * 3_600_000);
    await h.queue.drain();
    expect((await runSchedulerTick(h.ctx)).purged).toBe(1);
    expect((await subRow(h, b.subscriptionId)).status).toBe('deleted');
    expect(h.mongo.dropped).toEqual(['ns_ola_pr21']);
    expect((await subRow(h, a.subscriptionId)).status).toBe('active');
    expect((await subRow(h, c.subscriptionId)).status).toBe('active');
    expect((await h.ctx.db.query('SELECT email, deleted_at FROM accounts WHERE id=$1', [u.accountId])).rows[0]).toMatchObject({ email: u.email, deleted_at: null }); // konto nieanonimizowane
  });

  it('to ta sama ścieżka co „Usuń” u klienta: ten sam stan, termin, mail i powód w audycie; anulowanie u dostawcy tylko przez zdarzenie maszyny stanów', async () => {
    const { u, a, b, c } = await family();
    const owner = await makeAdmin();
    expect((await del(owner.token, a.subscriptionId, u.email)).status).toBe(202);
    const mine = await h.api('POST', `/v1/me/instance/remove?subscriptionId=${b.subscriptionId}`, { token: u.token, headers: { 'idempotency-key': 'remove-pr21-0001' }, body: { confirm: 'DELETE' } });
    expect(mine.status).toBe(202);
    const rowOf = async (id: string) => {
      const s = await subRow(h, id);
      return { status: s.status, reason: s.deletion_reason, afterMs: s.delete_after.getTime() - h.clock.now().getTime(), warned: s.deletion_warned_at !== null };
    };
    expect(await rowOf(a.subscriptionId)).toEqual(await rowOf(b.subscriptionId));
    const audits = (await h.ctx.db.query(`SELECT entity_id, actor_type, meta->>'reason' AS reason FROM audit_log WHERE action='subscription.GDPR_DELETE_REQUESTED' ORDER BY id`)).rows;
    expect(audits).toEqual([
      { entity_id: a.subscriptionId, actor_type: 'admin', reason: 'instance_remove' },
      { entity_id: b.subscriptionId, actor_type: 'customer', reason: 'instance_remove' },
    ]);
    expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='instance_removal_scheduled'`)).toBe(2);
    expect((await subRow(h, c.subscriptionId)).status).toBe('active');
  });

  it('osoba płacąca u dostawcy: anulowanie subskrypcji u dostawcy dokładnie raz, tą samą drogą co u klienta', async () => {
    const owner = await makeAdmin();
    const o = await placeOrder(h);
    await payRecurring(h, o, { providerSubId: 'sub_pr21_remove' });
    await h.queue.drain();
    expect((await del(owner.token, o.subscriptionId, o.email)).status).toBe(202);
    await h.queue.drain();
    await runSchedulerTick(h.ctx); // po PR-14 anulowanie wykonuje kolejka zleceń dostawcy w ticku; tu (przed PR-14) już poszło po commicie
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_pr21_remove', atPeriodEnd: false }]);
    expect((await del(owner.token, o.subscriptionId, o.email)).status).toBe(202); // powtórka
    await runSchedulerTick(h.ctx);
    expect(h.payments.cancelled).toHaveLength(1);
  });

  it('tylko właściciel panelu (support i finance: 403, klient: 403), e-mail konta musi się zgadzać (422), powtórka jest idempotentna', async () => {
    const { u, a, b } = await family();
    const owner = await makeAdmin();
    const support = await makeAdmin('support');
    const finance = await makeAdmin('finance');
    expect((await del(u.token, a.subscriptionId, u.email)).status).toBe(403);
    for (const staff of [support, finance]) {
      const r = await del(staff.token, a.subscriptionId, u.email);
      expect(r.status).toBe(403);
      expect(r.json.code).toBe('forbidden');
    }
    const other = await h.signup('inny-pr21@example.test');
    const wrong = await del(owner.token, a.subscriptionId, other.email);
    expect(wrong.status).toBe(422);
    expect(wrong.json.code).toBe('confirm_mismatch');
    expect((await del(owner.token, randomUUID(), u.email)).status).toBe(404);
    expect((await del(owner.token, a.subscriptionId, '')).status).toBe(422);
    expect((await post(owner.token, `/v1/admin/clients/${a.subscriptionId}/delete-person`)).status).toBe(422); // bez ciała
    expect((await subRow(h, a.subscriptionId)).status).toBe('active'); // nic się nie zmieniło
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='subscription.GDPR_DELETE_REQUESTED'`)).toBe(0);

    const first = await del(owner.token, a.subscriptionId, u.email);
    const again = await del(owner.token, a.subscriptionId, u.email);
    expect(first.status).toBe(202);
    expect(again.status).toBe(202);
    expect(again.json.deleteAfter).toBe(first.json.deleteAfter);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='subscription.GDPR_DELETE_REQUESTED'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='instance_removal_scheduled'`)).toBe(1);
    expect((await subRow(h, b.subscriptionId)).status).toBe('active');
  });
});

/** Webhook z wpłatą niezgodną z planem (przy 349 EUR za plan): `manual_review` z powodem `amount_or_currency_mismatch` */
async function mismatchedPayment(amount = 100) {
  const o = await placeOrder(h);
  await payRecurring(h, o, { amount, providerSubId: `sub_pr21_${o.subdomain}` });
  await h.queue.drain();
  const ev = (await h.ctx.db.query(`SELECT id, status, last_error FROM webhook_events ORDER BY id DESC LIMIT 1`)).rows[0];
  expect(ev).toMatchObject({ status: 'manual_review', last_error: 'amount_or_currency_mismatch' });
  return { o, id: ev.id as number };
}

/** Spór (`charge.dispute.created`): handler zawsze odpowiada `manual_review`, także przy `force` */
async function disputedPayment() {
  const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
  const piId = 'pi_pr21_dispute';
  for (const ev of [
    stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }),
    stripeEvent('charge.dispute.created', StripeFixtures.disputeCreated({ disputeId: 'dp_pr21', chargeId: `ch_${piId}`, piId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }),
  ]) {
    await h.postWebhook(ev);
    await h.queue.drain();
  }
  const ev = (await h.ctx.db.query(`SELECT id, status, last_error FROM webhook_events WHERE type='charge.dispute.created'`)).rows[0];
  expect(ev).toMatchObject({ status: 'manual_review', last_error: 'dispute_opened' });
  return { o, id: ev.id as number };
}

const evRow = async (id: number) => (await h.ctx.db.query(`SELECT status, last_error, review_resolution, reviewed_by, reviewed_at, review_reason FROM webhook_events WHERE id=$1`, [id])).rows[0];
const resolve = (token: string, id: number, resolution: 'approve' | 'reject', reason: string) => post(token, `/v1/admin/webhooks/${id}/resolve`, { resolution, reason });

describe('AUD-179: zatwierdzenie zdarzenia, które dalej czeka, nie jest „approved”', () => {
  it('approve z wynikiem manual_review → status nie approved: bez review_*, audyt „bez skutku”, odpowiedź mówi, że zdarzenie czeka', async () => {
    const { id } = await disputedPayment();
    const admin = await makeAdmin();
    const r = await resolve(admin.token, id, 'approve', 'Sprawdzone ręcznie w panelu operatora');
    expect(r.status).toBe(200);
    // zdarzenie dalej czeka, więc nie może być oznaczone jako zatwierdzone (dotąd: review_resolution='approved' przy status='manual_review')
    expect(await evRow(id)).toMatchObject({ status: 'manual_review', last_error: 'dispute_opened', review_resolution: null, reviewed_by: null, reviewed_at: null, review_reason: null });
    expect(r.json).toEqual({ id, status: 'manual_review', resolution: null, lastError: 'dispute_opened' });
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='webhook.review_approved'`)).toBe(0);
    const aud = (await h.ctx.db.query(`SELECT actor_id, entity_id, meta FROM audit_log WHERE action='webhook.review_approve_no_effect'`)).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ actor_id: admin.id, entity_id: String(id) });
    expect(aud[0].meta).toMatchObject({ reason: 'Sprawdzone ręcznie w panelu operatora', lastError: 'dispute_opened' });
    // zdarzenie dalej czeka na decyzję i da się je odrzucić
    const rej = await resolve(admin.token, id, 'reject', 'Spór załatwiony w panelu operatora');
    expect(rej.status).toBe(200);
    expect(rej.json).toMatchObject({ id, status: 'rejected', resolution: 'rejected' });
    expect(await evRow(id)).toMatchObject({ status: 'rejected', review_resolution: 'rejected', reviewed_by: admin.id });
  });

  it('wpłata za subskrypcję zgłoszoną do usunięcia (RODO): force nie pomaga, zdarzenie zostaje w manual_review z nowym powodem, wpłata nie jest zaksięgowana', async () => {
    const { o, id } = await mismatchedPayment();
    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [o.subscriptionId, new Date(h.clock.now().getTime() + DAY)]);
    const admin = await makeAdmin();
    const r = await resolve(admin.token, id, 'approve', 'Klient zapłacił, sprawdzam');
    expect(r.status).toBe(200);
    expect(await evRow(id)).toMatchObject({ status: 'manual_review', review_resolution: null, reviewed_by: null });
    expect(r.json).toEqual({ id, status: 'manual_review', resolution: null, lastError: 'payment_for_gdpr_deletion_subscription' });
    expect(await n(`SELECT count(*)::int AS n FROM payments WHERE status='succeeded'`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='webhook.review_approved'`)).toBe(0);
  });

  it('approve, który zadziałał: wpłata zaksięgowana, review_* zapisane z powodem admina, odpowiedź niesie wynik', async () => {
    const { o, id } = await mismatchedPayment();
    const admin = await makeAdmin();
    const r = await resolve(admin.token, id, 'approve', 'Klient zapłacił po rabacie, potwierdzone mailem');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id, status: 'processed', resolution: 'approved' });
    expect(await evRow(id)).toMatchObject({ status: 'processed', review_resolution: 'approved', reviewed_by: admin.id, review_reason: 'Klient zapłacił po rabacie, potwierdzone mailem' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await n(`SELECT count(*)::int AS n FROM payments WHERE status='succeeded'`)).toBe(1);
    const aud = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='webhook.review_approved'`)).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0].meta).toMatchObject({ reason: 'Klient zapłacił po rabacie, potwierdzone mailem', outcome: 'processed' });
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='webhook.review_approve_no_effect'`)).toBe(0);
  });

  it('dwie osoby zatwierdzają to samo zdarzenie naraz: jedno 200, drugie 409 not_in_review, jedna wpłata i jeden wpis „approved”', async () => {
    const { id } = await mismatchedPayment();
    const a1 = await makeAdmin();
    const a2 = await makeAdmin();
    // blokada wiersza zdarzenia: oba żądania przechodzą wstępne sprawdzenie statusu i czekają na tę samą blokadę w przetwarzaniu
    const holder = await h.ctx.db.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM webhook_events WHERE id=$1 FOR UPDATE', [id]);
    const p1 = resolve(a1.token, id, 'approve', 'Pierwsza decyzja admina');
    const p2 = resolve(a2.token, id, 'approve', 'Druga decyzja admina');
    await new Promise((res) => setTimeout(res, 400));
    await holder.query('COMMIT');
    holder.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const lost = r1.status === 409 ? r1 : r2;
    expect(lost.json.code).toBe('not_in_review');
    await h.queue.drain();
    expect(await n(`SELECT count(*)::int AS n FROM payments WHERE status='succeeded'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='webhook.review_approved'`)).toBe(1);
    const row = await evRow(id);
    expect(row.review_resolution).toBe('approved');
    expect([a1.id, a2.id]).toContain(row.reviewed_by);
  });

  it('powód z samych spacji, zdarzenie nie w manual_review i nieznane zdarzenie: 422, 409 not_in_review, 404', async () => {
    const { id } = await mismatchedPayment();
    const admin = await makeAdmin();
    const blank = await resolve(admin.token, id, 'approve', '     ');
    expect(blank.status).toBe(422);
    expect(blank.json.errors[0].field).toBe('reason');
    expect((await evRow(id)).status).toBe('manual_review');
    expect((await resolve(admin.token, id, 'approve', 'Zatwierdzone po sprawdzeniu')).status).toBe(200);
    const done = await resolve(admin.token, id, 'approve', 'Jeszcze raz');
    expect(done.status).toBe(409);
    expect(done.json.code).toBe('not_in_review');
    expect((await resolve(admin.token, 999999, 'approve', 'Nieznane zdarzenie')).status).toBe(404);
  });
});

/** Zdarzenie wpisane wprost do bazy (kształt po `minimizeStripeEvent`): do sprawdzenia, skąd okno bierze klienta i kwotę, gdy nie ma wiersza wpłaty */
async function syntheticEvent(type: string, object: Record<string, unknown>, o: { status?: string; lastError?: string | null } = {}) {
  const eventId = `evt_pr21_${randomUUID().slice(0, 8)}`;
  const r = await h.ctx.db.query(
    `INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status, last_error) VALUES ('stripe',$1,$2,$3,$4,$5,$6) RETURNING id`,
    [eventId, type, JSON.stringify({ id: eventId, object: 'event', type, created: Math.floor(h.clock.now().getTime() / 1000), data: { object } }), h.clock.now(), o.status ?? 'manual_review', o.lastError ?? null],
  );
  return r.rows[0].id as number;
}

describe('GET /v1/admin/webhooks/{id}/review: dane do okna zatwierdzenia', () => {
  it('klient, kwota otrzymana i oczekiwane, powód: zgodne z tym, co handler zapisał w audycie `payment.amount_mismatch`', async () => {
    const { o, id } = await mismatchedPayment(100);
    const admin = await makeAdmin();
    const r = await get(admin.token, `/v1/admin/webhooks/${id}/review`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      id, type: 'invoice.paid', status: 'manual_review', reason: 'amount_or_currency_mismatch',
      customer: { subscriptionId: o.subscriptionId, email: o.email, subdomain: o.subdomain },
      received: { amountMinor: 100, currency: 'EUR' },
      expected: [{ amountMinor: 349, currency: 'EUR' }],
    });
    expect(typeof r.json.receivedAt).toBe('string');
    const mismatch = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='payment.amount_mismatch' AND entity_id=$1`, [o.subscriptionId])).rows[0].meta;
    expect(mismatch).toEqual({ expectedMinor: 349, expectedCurrency: 'EUR', gotMinor: 100, gotCurrency: 'EUR' });
    expect(r.json.expected[0]).toEqual({ amountMinor: mismatch.expectedMinor, currency: mismatch.expectedCurrency });
    expect(r.json.received).toEqual({ amountMinor: mismatch.gotMinor, currency: mismatch.gotCurrency });
  });

  it('kwota z kodem rabatowym (expected_amount_minor) jest drugą akceptowaną kwotą', async () => {
    const { o, id } = await mismatchedPayment(100);
    await h.ctx.db.query('UPDATE subscriptions SET expected_amount_minor=299 WHERE id=$1', [o.subscriptionId]);
    const admin = await makeAdmin();
    expect((await get(admin.token, `/v1/admin/webhooks/${id}/review`)).json.expected).toEqual([{ amountMinor: 349, currency: 'EUR' }, { amountMinor: 299, currency: 'EUR' }]);
  });

  it('spór: klient z wpłaty, bez kwot (to nie jest wpłata do zatwierdzenia), powód dispute_opened', async () => {
    const { o, id } = await disputedPayment();
    const admin = await makeAdmin();
    const r = await get(admin.token, `/v1/admin/webhooks/${id}/review`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id, type: 'charge.dispute.created', status: 'manual_review', reason: 'dispute_opened', customer: { subscriptionId: o.subscriptionId, email: o.email }, received: null, expected: [] });
  });

  it('bez wiersza wpłaty klient i kwota idą z payloadu tak jak czyta je handler: metadata faktury, id subskrypcji u dostawcy, kwota PaymentIntentu w walucie zdarzenia', async () => {
    const o = await placeOrder(h);
    await h.ctx.db.query(`UPDATE subscriptions SET provider_sub_id='sub_pr21_known' WHERE id=$1`, [o.subscriptionId]);
    const admin = await makeAdmin();
    const byMeta = await syntheticEvent('invoice.paid', { id: 'in_pr21_meta', object: 'invoice', amount_paid: 100, total_excluding_tax: 90, currency: 'eur', parent: { subscription_details: { subscription: 'sub_other', metadata: { gh_subscription_id: o.subscriptionId } } } }, { lastError: 'amount_or_currency_mismatch' });
    const viaMeta = (await get(admin.token, `/v1/admin/webhooks/${byMeta}/review`)).json;
    expect(viaMeta).toMatchObject({ customer: { subscriptionId: o.subscriptionId, email: o.email }, received: { amountMinor: 90, currency: 'EUR' }, expected: [{ amountMinor: 349, currency: 'EUR' }] }); // total_excluding_tax przed amount_paid, jak w handlerze
    const byProviderSub = await syntheticEvent('invoice.paid', { id: 'in_pr21_sub', object: 'invoice', amount_paid: 100, currency: 'eur', parent: { subscription_details: { subscription: 'sub_pr21_known' } } });
    expect((await get(admin.token, `/v1/admin/webhooks/${byProviderSub}/review`)).json.customer).toMatchObject({ subscriptionId: o.subscriptionId });
    const pi = await syntheticEvent('payment_intent.succeeded', { id: 'pi_pr21_x', object: 'payment_intent', amount: 1500, amount_received: 1499, currency: 'pln', metadata: {} });
    expect((await get(admin.token, `/v1/admin/webhooks/${pi}/review`)).json).toMatchObject({ customer: null, received: { amountMinor: 1499, currency: 'PLN' }, expected: [] });
  });

  it('zdarzenie bez klienta ani kwoty: customer null; zdarzenie już rozpatrzone mówi o tym w status; 404, 422 i brak dostępu bez sesji admina', async () => {
    const admin = await makeAdmin();
    const odd = await syntheticEvent('customer.subscription.updated', { id: 'sub_pr21_nobody', object: 'subscription', status: 'active' }, { status: 'processed' });
    const r = await get(admin.token, `/v1/admin/webhooks/${odd}/review`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: odd, status: 'processed', reason: null, customer: null, received: null, expected: [] });
    expect((await get(admin.token, '/v1/admin/webhooks/999999/review')).status).toBe(404);
    expect((await get(admin.token, '/v1/admin/webhooks/abc/review')).status).toBe(422);
    const u = await h.signup();
    expect((await get(u.token, `/v1/admin/webhooks/${odd}/review`)).status).toBe(403);
    expect((await h.api('GET', `/v1/admin/webhooks/${odd}/review`)).status).toBe(401);
  });
});
