import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/domain/time.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { purgeDue, runSchedulerTick, sendGrantEndingReminders, sendRenewalReminders, suspendAfterGrace, warnBeforeDeletion } from '../../src/orchestrator/scheduler.js';
import { adminSuspend } from '../../src/services/admin.js';
import { adminCreateGrant, adminExtendGrant, adminListGrants, adminRevokeGrant } from '../../src/services/admin-console.js';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness } from '../helpers/harness.js';

/**
 * Konto z dostępem specjalnym (admin_grants) na darmowym planie próbnym (scenariusz konta „przyjaciela”: plan trial-14d + grant bez daty końca).
 * Koniec okresu próbnego NIE może zawiesić takiej instancji, a odebranie grantu nie może jej zawiesić bez karencji.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

async function trial() {
  const u = await h.signup();
  const subdomain = `gt${Math.random().toString(36).slice(2, 8)}`;
  const r = await h.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await h.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}
const grant = (subscriptionId: string, accountId: string, until: Date | null, reason = 'family', plan = 'plus', instanceIds: string[] | null = null) =>
  h.ctx.db.query(
    `INSERT INTO admin_grants(subscription_id, plan, instance_ids, reason, granted_by, granted_at, until) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [subscriptionId, plan, instanceIds, reason, accountId, h.clock.now(), until],
  );
const mails = async (t: string) => (await h.ctx.db.query(`SELECT * FROM email_outbox WHERE template=$1 ORDER BY id`, [t])).rows;

describe('okres próbny z grantem bez daty końca (konto „przyjaciela”)', () => {
  it('po końcu próby i wielu przebiegach schedulera subskrypcja zostaje active, instancja działa, brak przypomnień o płatności', async () => {
    const o = await trial();
    const s0 = await subRow(h, o.subscriptionId);
    expect(s0.status).toBe('active');
    expect(s0.billing_mode).toBe('manual_renewal');
    expect(s0.locked_price_minor).toBe(0);
    await grant(o.subscriptionId, o.accountId, null);

    h.clock.advanceDays(10); // trzy dni przed końcem próby: bez grantu poszłoby przypomnienie
    expect(await sendRenewalReminders(h.ctx)).toBe(0);
    h.clock.advanceDays(10); // 6 dni po końcu próby (14 dni)
    for (let i = 0; i < 3; i++) { await runSchedulerTick(h.ctx); await h.queue.drain(); }
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    h.clock.advanceDays(400);
    for (let i = 0; i < 2; i++) { await runSchedulerTick(h.ctx); await h.queue.drain(); }
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect(await mails('renewal_reminder')).toHaveLength(0);
    expect(await mails('payment_failed')).toHaveLength(0);
    expect(await mails('suspended')).toHaveLength(0);

    const view = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json; // sesja wygasła po 400 dniach: nowy token
    expect(view.status).toBe('active');
    expect(view.renewalRequired).toBe(false);
    expect(view.grant).toMatchObject({ plan: 'plus', until: null, reason: 'family', instanceIds: null });
  });

  it('anulowanie odnowienia przez klienta nie zawiesza instancji, dopóki trwa grant', async () => {
    const o = await trial();
    await grant(o.subscriptionId, o.accountId, null);
    const c = await h.api('POST', '/v1/me/cancel', { token: o.token, headers: { 'idempotency-key': randomUUID() } });
    expect(c.status).toBe(200);
    h.clock.advanceDays(30);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await instRow(h, o.instanceId)).status).toBe('running');
  });
});

describe('grant z datą końca na okresie próbnym', () => {
  it('dopóki grant trwa: active mimo końca próby; po jego końcu past_due z karencją liczoną od końca grantu, a potem zawieszenie', async () => {
    const o = await trial();
    const until = new Date(h.clock.now().getTime() + 30 * DAY_MS);
    await grant(o.subscriptionId, o.accountId, until);
    h.clock.advanceDays(20); // próba skończyła się 6 dni temu, grant jeszcze trwa
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    h.clock.advanceDays(11); // grant skończył się wczoraj
    await runSchedulerTick(h.ctx); await h.queue.drain();
    const pd = await subRow(h, o.subscriptionId);
    expect(pd.status).toBe('past_due');
    expect(pd.grace_until.toISOString()).toBe(new Date(until.getTime() + 7 * DAY_MS).toISOString());
    expect((await instRow(h, o.instanceId)).status).toBe('running'); // karencja: instancja działa
    h.clock.set(new Date(pd.grace_until.getTime() + 1000));
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
  });
});

describe('odebranie grantu bez daty końca (admin: „wraca do zwykłego rozliczenia”)', () => {
  it('po miesiącach działania na grancie klient dostaje zwykłą karencję liczoną od chwili odebrania, nie jest zawieszany od razu', async () => {
    const o = await trial();
    const g = (await grant(o.subscriptionId, o.accountId, null)).rows[0] as { id: string };
    h.clock.advanceDays(120); // koniec próby dawno minął, instancja działa dzięki grantowi
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');

    const revokedAt = h.clock.now();
    await adminRevokeGrant(h.ctx, o.accountId, g.id);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    const pd = await subRow(h, o.subscriptionId);
    expect(pd.status).toBe('past_due');
    expect(pd.grace_until.toISOString()).toBe(new Date(revokedAt.getTime() + 7 * DAY_MS).toISOString());
    expect((await instRow(h, o.instanceId)).status).toBe('running');

    h.clock.advanceDays(6);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due'); // wciąż w karencji
    h.clock.advanceDays(2);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
  });

  it('odebranie grantu przy nieskończonym jeszcze okresie próby nic nie zmienia w terminie (koniec próby jak był)', async () => {
    const o = await trial();
    const before = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    const g = (await grant(o.subscriptionId, o.accountId, null)).rows[0] as { id: string };
    h.clock.advanceDays(3);
    await adminRevokeGrant(h.ctx, o.accountId, g.id);
    expect(((await subRow(h, o.subscriptionId)).current_period_end as Date).toISOString()).toBe(before.toISOString());
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });
});

describe('grant w odpowiedziach dla klienta', () => {
  it('niesie powód i listę instancji (null = cała subskrypcja), a nigdy notatkę admina', async () => {
    const o = await trial();
    await h.ctx.db.query(
      `INSERT INTO admin_grants(subscription_id, plan, instance_ids, reason, note, granted_by, granted_at, until) VALUES ($1,'hosting',$2,'tester','tajna notatka admina',$3,$4,NULL)`,
      [o.subscriptionId, [o.instanceId], o.accountId, h.clock.now()],
    );
    const sub = (await h.api('GET', '/v1/me/subscription', { token: o.token })).json;
    expect(sub.grant).toEqual({ plan: 'hosting', until: null, grantedAt: expect.any(String), reason: 'tester', instanceIds: [o.instanceId] });
    expect(JSON.stringify(sub)).not.toContain('tajna notatka');
    const me = (await h.api('GET', '/v1/me', { token: o.token })).json;
    expect(JSON.stringify(me)).not.toContain('tajna notatka');
    const fromList = me.instances?.[0]?.subscription?.grant ?? me.subscription.grant;
    expect(fromList).toMatchObject({ reason: 'tester', instanceIds: [o.instanceId] });
  });

  it('bez grantu pole grant jest null', async () => {
    const o = await trial();
    expect((await h.api('GET', '/v1/me/subscription', { token: o.token })).json.grant).toBeNull();
  });
});

/** Obietnica z panelu admina i z ekranów klienta: „7 dni przed końcem dostaną przypomnienie”. */
describe('przypomnienie o końcu dostępu przyznanego (7 dni przed)', () => {
  const ending = async () => (await h.ctx.db.query(`SELECT to_email, payload, dedupe_key FROM email_outbox WHERE template='admin_access_ending' ORDER BY id`)).rows;

  it('jeden mail dokładnie 7 dni przed końcem: nie wcześniej, nie drugi raz, a po przedłużeniu grantu nowy na nowy termin', async () => {
    const o = await trial();
    const until = new Date(h.clock.now().getTime() + 10 * DAY_MS);
    const gid = ((await grant(o.subscriptionId, o.accountId, until)).rows[0] as { id: string }).id;
    expect(await sendGrantEndingReminders(h.ctx)).toBe(0); // 10 dni do końca: za wcześnie
    h.clock.advanceDays(3); // dokładnie 7 dni do końca
    expect(await sendGrantEndingReminders(h.ctx)).toBe(1);
    expect(await sendGrantEndingReminders(h.ctx)).toBe(0); // ten sam termin: raz
    h.clock.advanceDays(2);
    expect(await sendGrantEndingReminders(h.ctx)).toBe(0);
    const mails = await ending();
    expect(mails).toHaveLength(1);
    expect(mails[0].payload).toMatchObject({ plan: 'plus', until: until.toISOString() });
    expect(mails[0].payload.panelUrl).toMatch(/\/dashboard\/billing$/);

    const extended = await adminExtendGrant(h.ctx, o.accountId, gid, 1); // +1 miesiąc od dotychczasowego końca
    h.clock.set(new Date(Date.parse(extended.until!) - 7 * DAY_MS));
    expect(await sendGrantEndingReminders(h.ctx)).toBe(1); // nowy termin: nowe przypomnienie
    expect(await ending()).toHaveLength(2);
  });

  it('wychodzi z ticku schedulera i jest policzone w reminders; treść zawiera datę końca po polsku i angielsku', async () => {
    const o = await trial();
    const until = new Date(h.clock.now().getTime() + 5 * DAY_MS);
    await grant(o.subscriptionId, o.accountId, until);
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.reminders).toBe(1);
    const mail = (await ending())[0];
    for (const locale of ['pl', 'en'] as const) {
      const r = renderMail({ template: 'admin_access_ending', payload: { ...mail.payload, locale } });
      expect(r.subject).toMatch(/2026/);
      expect(r.text).toContain('/dashboard/billing');
    }
  });

  it('bez daty końca, po odebraniu grantu i przy zawieszeniu przez admina: bez maila', async () => {
    const a = await trial();
    await grant(a.subscriptionId, a.accountId, null); // bezterminowo
    const b = await trial();
    const gb = ((await grant(b.subscriptionId, b.accountId, new Date(h.clock.now().getTime() + 3 * DAY_MS))).rows[0] as { id: string }).id;
    await adminRevokeGrant(h.ctx, b.accountId, gb); // odebrany przed terminem
    const c = await trial();
    await grant(c.subscriptionId, c.accountId, new Date(h.clock.now().getTime() + 3 * DAY_MS));
    await h.ctx.db.query(`UPDATE subscriptions SET suspended_by_admin=true WHERE id=$1`, [c.subscriptionId]);
    expect(await sendGrantEndingReminders(h.ctx)).toBe(0);
    expect(await ending()).toHaveLength(0);
  });

  it('grant, który już się skończył, nie dostaje maila', async () => {
    const o = await trial();
    await grant(o.subscriptionId, o.accountId, new Date(h.clock.now().getTime() + 2 * DAY_MS));
    h.clock.advanceDays(3);
    expect(await sendGrantEndingReminders(h.ctx)).toBe(0);
  });
});

/**
 * Grant z panelu (POST /v1/admin/grants, …/extend) przywraca usługę zaległemu albo zawieszonemu klientowi i chroni subskrypcję przed
 * zawieszeniem i usunięciem; klientowi płacącemu kartą (subskrypcja cykliczna u dostawcy) nie da się go nadać (AUD-017, AUD-024, AUD-182).
 */
describe('grant z panelu przywraca usługę i chroni przed zawieszeniem i usunięciem', () => {
  const adminId = async (): Promise<string> =>
    (await h.ctx.db.query(`INSERT INTO accounts(email, role) VALUES ($1,'admin') RETURNING id`, [`admin-${randomUUID().slice(0, 6)}@example.test`])).rows[0].id;
  const tick = async () => { await runSchedulerTick(h.ctx); await h.queue.drain(); };
  const req = (subscriptionId: string, months: 1 | 3 | 12 | null) => ({ subscriptionId, plan: 'plus' as const, instanceIds: null, months, reason: 'compensation' as const, notify: true });
  const running = (subdomain: string) => h.runtime.containers.get(`ns-${subdomain}`)?.running;
  const count = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
  const grantRows = (subscriptionId: string) => count(`SELECT count(*)::int AS n FROM admin_grants WHERE subscription_id=$1`, [subscriptionId]);
  /** okres próbny się skończył, trwa karencja */
  async function pastDue() {
    const o = await trial();
    h.clock.advanceDays(15);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    return o;
  }
  /** po karencji: zawieszone, kontener zatrzymany, biegnie zegar retencji */
  async function suspended() {
    const o = await pastDue();
    h.clock.advanceDays(7);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(running(o.subdomain)).toBe(false);
    return o;
  }
  /** płatność kartą: subskrypcja cykliczna przypięta u dostawcy */
  async function card() {
    const o = await placeOrder(h);
    await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', billing_mode: 'recurring', provider_sub_id: `sub_${o.subdomain}` });
    return o;
  }

  it('past_due + grant bezterminowy → active, suspendAfterGrace nic nie robi', async () => {
    const o = await pastDue();
    const pays = () => count(`SELECT count(*)::int AS n FROM payments WHERE subscription_id=$1`, [o.subscriptionId]);
    const paysBefore = await pays();
    await adminCreateGrant(h.ctx, await adminId(), req(o.subscriptionId, null));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', grace_until: null });
    h.clock.advanceDays(30); // dawna karencja (7 dni) dawno minęła
    expect(await suspendAfterGrace(h.ctx)).toBe(0);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect(running(o.subdomain)).toBe(true);
    const ev = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED' AND actor_type='admin'`, [o.subscriptionId])).rows;
    expect(ev).toEqual([{ meta: expect.objectContaining({ from: 'past_due', to: 'active', reason: 'grant' }) }]);
    expect(await pays()).toBe(paysBefore); // przywrócenie to nie wpłata
  });

  it('suspended z retencją + grant → active i reconcile; terminy zawieszenia i retencji wyzerowane', async () => {
    const o = await suspended();
    expect((await subRow(h, o.subscriptionId)).warn_deletion_at).not.toBeNull();
    await adminCreateGrant(h.ctx, await adminId(), req(o.subscriptionId, 3));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({
      status: 'active', grace_until: null, suspended_at: null, warn_deletion_at: null, delete_after: null, deletion_warned_at: null, deletion_reason: null, suspended_by_admin: false,
    });
    await h.queue.drain(); // reconcile po commicie
    expect(running(o.subdomain)).toBe(true);
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='service_restored'`)).toBe(1);
    h.clock.advanceDays(70); // dawny termin ostrzeżenia o usunięciu (60 dni od zawieszenia) minął, grant trwa (90 dni)
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(running(o.subdomain)).toBe(true);
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='deletion_warning'`)).toBe(0);
  });

  it('grant wygasł → zwykły cykl od początku: karencja od końca grantu, potem zawieszenie z nowym terminem retencji', async () => {
    const o = await suspended();
    const g = await adminCreateGrant(h.ctx, await adminId(), req(o.subscriptionId, 1));
    await h.queue.drain();
    const until = new Date(g.until!);
    h.clock.set(new Date(until.getTime() + 60_000)); // grant skończył się minutę temu
    await tick();
    const pd = await subRow(h, o.subscriptionId);
    expect(pd.status).toBe('past_due');
    expect(pd.grace_until.toISOString()).toBe(new Date(until.getTime() + 7 * DAY_MS).toISOString());
    expect(running(o.subdomain)).toBe(true); // karencja: instancja działa
    h.clock.set(new Date(pd.grace_until.getTime() + 1000));
    await tick();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(s.warn_deletion_at.toISOString()).toBe(new Date(h.clock.now().getTime() + 60 * DAY_MS).toISOString());
    expect(s.deletion_warned_at).toBeNull();
  });

  it('grant na subskrypcji z kartą (cykliczna u dostawcy) → 409 grant_recurring_not_supported; nic się nie zapisało', async () => {
    const o = await card();
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_grant_card', subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    const before = await subRow(h, o.subscriptionId);
    expect(before.status).toBe('past_due');
    const mailsBefore = await count(`SELECT count(*)::int AS n FROM email_outbox`);
    await expect(adminCreateGrant(h.ctx, await adminId(), req(o.subscriptionId, null))).rejects.toMatchObject({ status: 409, code: 'grant_recurring_not_supported' });
    expect(await grantRows(o.subscriptionId)).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox`)).toBe(mailsBefore);
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE actor_type='admin'`)).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM subscription_entitlements WHERE subscription_id=$1 AND source='grant'`, [o.subscriptionId])).toBe(0);
    const after = await subRow(h, o.subscriptionId);
    expect(after.status).toBe('past_due');
    expect(after.version).toBe(before.version);
  });

  it('zamówienie bez wpłaty (pending_payment) i nieudane zakładanie (failed) → 409 grant_not_allowed, bez zapisu', async () => {
    const admin = await adminId();
    const pending = await placeOrder(h);
    await expect(adminCreateGrant(h.ctx, admin, req(pending.subscriptionId, 3))).rejects.toMatchObject({ status: 409, code: 'grant_not_allowed' });
    const failed = await placeOrder(h);
    h.mongo.failures.failOn('ensureTenant', 99);
    await payRecurring(h, failed);
    await h.queue.drain();
    expect((await subRow(h, failed.subscriptionId)).status).toBe('failed');
    await expect(adminCreateGrant(h.ctx, admin, req(failed.subscriptionId, null))).rejects.toMatchObject({ status: 409, code: 'grant_not_allowed' });
    expect(await count(`SELECT count(*)::int AS n FROM admin_grants`)).toBe(0);
    expect((await subRow(h, pending.subscriptionId)).status).toBe('pending_payment');
    expect((await subRow(h, failed.subscriptionId)).status).toBe('failed');
  });

  it('lista grantów (GET /v1/admin/grants) bez wygasłych; wiersz zostaje jako podstawa karencji', async () => {
    const a = await trial();
    const b = await trial();
    const admin = await adminId();
    await adminCreateGrant(h.ctx, admin, req(a.subscriptionId, 1));
    await adminCreateGrant(h.ctx, admin, req(b.subscriptionId, null));
    expect((await adminListGrants(h.ctx)).map((g) => g.subscriptionId).sort()).toEqual([a.subscriptionId, b.subscriptionId].sort());
    h.clock.advanceDays(31);
    expect((await adminListGrants(h.ctx)).map((g) => g.subscriptionId)).toEqual([b.subscriptionId]);
    expect(await grantRows(a.subscriptionId)).toBe(1);
  });

  it('przedłużenie działa jak nadanie: wygasły grant przedłużony w karencji przywraca active; na subskrypcji z kartą → 409, termin bez zmian', async () => {
    const o = await trial();
    const admin = await adminId();
    const g = await adminCreateGrant(h.ctx, admin, req(o.subscriptionId, 1));
    h.clock.set(new Date(Date.parse(g.until!) + DAY_MS));
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    const ext = await adminExtendGrant(h.ctx, admin, g.id, 3);
    expect(Date.parse(ext.until!)).toBe(h.clock.now().getTime() + 90 * DAY_MS);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', grace_until: null });
    h.clock.advanceDays(30);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');

    const c = await card();
    const until = new Date(h.clock.now().getTime() + 10 * DAY_MS);
    const legacyId: string = (await grant(c.subscriptionId, admin, until)).rows[0].id; // grant sprzed poprawki: zostaje, ale bez przedłużenia
    await expect(adminExtendGrant(h.ctx, admin, legacyId, 3)).rejects.toMatchObject({ status: 409, code: 'grant_recurring_not_supported' });
    const kept: Date = (await h.ctx.db.query(`SELECT until FROM admin_grants WHERE id=$1`, [legacyId])).rows[0].until;
    expect(kept.toISOString()).toBe(until.toISOString());
  });

  it('scheduler: past_due z aktywnym grantem nie jest zawieszany (grant zapisany przed poprawką, bez przywrócenia)', async () => {
    const o = await pastDue();
    await grant(o.subscriptionId, await adminId(), null);
    h.clock.advanceDays(10);
    expect(await suspendAfterGrace(h.ctx)).toBe(0);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    expect(running(o.subdomain)).toBe(true);
  });

  it('scheduler: zawieszone z aktywnym grantem nie dostaje ostrzeżenia o usunięciu', async () => {
    const o = await suspended();
    await grant(o.subscriptionId, await adminId(), null);
    h.clock.advanceDays(61);
    expect(await warnBeforeDeletion(h.ctx)).toBe(0);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='deletion_warning'`)).toBe(0);
  });

  it('scheduler: usunięcie z retencji czeka, dopóki trwa grant', async () => {
    const o = await suspended();
    h.clock.advanceDays(61);
    await tick();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'retention' });
    await grant(o.subscriptionId, await adminId(), null);
    h.clock.advanceDays(30); // delete_after (14 dni po ostrzeżeniu) minął
    expect(await purgeDue(h.ctx)).toBe(0);
    await tick();
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.mongo.dropped).toEqual([]);
  });

  it('grant nie zatrzymuje usunięcia na żądanie klienta (RODO): purge po 72 h mimo aktywnego grantu', async () => {
    const o = await trial();
    await adminCreateGrant(h.ctx, await adminId(), req(o.subscriptionId, null));
    expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'gdpr' });
    h.clock.advance(72 * 3600_000);
    expect(await purgeDue(h.ctx)).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted');
  });

  it('konto zawieszone przez admina + grant → active (ADMIN_RESUME zdejmuje ręczne zawieszenie), kontener wznowiony', async () => {
    const o = await trial();
    const admin = await adminId();
    await adminSuspend(h.ctx, admin, o.subscriptionId, 'test: zawieszenie przed grantem'); // od PR-21 powód jest wymagany i trafia do audytu
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'suspended', suspended_by_admin: true });
    expect(running(o.subdomain)).toBe(false);
    await adminCreateGrant(h.ctx, admin, req(o.subscriptionId, 12));
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', suspended_by_admin: false, warn_deletion_at: null, delete_after: null });
    expect(running(o.subdomain)).toBe(true);
    const ev = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE entity_id=$1 AND action='subscription.ADMIN_RESUME'`, [o.subscriptionId])).rows;
    expect(ev).toEqual([{ meta: expect.objectContaining({ from: 'suspended', to: 'active', reason: 'grant' }) }]);
  });

  it('po ostrzeżeniu o usunięciu (scheduled_deletion z retencji) grant przywraca active; usuwanie na żądanie klienta (RODO) → 409 grant_not_allowed', async () => {
    const o = await suspended();
    h.clock.advanceDays(61);
    await tick();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'retention' });
    const admin = await adminId();
    await adminCreateGrant(h.ctx, admin, req(o.subscriptionId, 3));
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', delete_after: null, deletion_warned_at: null, deletion_reason: null });
    expect(running(o.subdomain)).toBe(true);

    const gdpr = await trial();
    expect((await h.api('DELETE', '/v1/me', { token: gdpr.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    await expect(adminCreateGrant(h.ctx, admin, req(gdpr.subscriptionId, null))).rejects.toMatchObject({ status: 409, code: 'grant_not_allowed' });
    expect(await grantRows(gdpr.subscriptionId)).toBe(0);
    expect((await subRow(h, gdpr.subscriptionId)).status).toBe('scheduled_deletion');
  });
});
