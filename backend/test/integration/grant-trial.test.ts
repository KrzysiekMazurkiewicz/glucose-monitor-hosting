import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/domain/time.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { runSchedulerTick, sendGrantEndingReminders, sendRenewalReminders } from '../../src/orchestrator/scheduler.js';
import { adminExtendGrant, adminRevokeGrant } from '../../src/services/admin-console.js';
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
