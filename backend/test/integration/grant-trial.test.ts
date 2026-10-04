import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/domain/time.js';
import { runSchedulerTick, sendRenewalReminders } from '../../src/orchestrator/scheduler.js';
import { adminRevokeGrant } from '../../src/services/admin-console.js';
import { createHarness, instRow, subRow, type Harness } from '../helpers/harness.js';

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
