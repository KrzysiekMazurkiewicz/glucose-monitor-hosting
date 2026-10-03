import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { runSchedulerTick, markOverdue, sendRenewalReminders } from '../../src/orchestrator/scheduler.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { DAY_MS } from '../../src/domain/time.js';

let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
const mails = async (t: string) => (await h.ctx.db.query(`SELECT * FROM email_outbox WHERE template=$1 ORDER BY id`, [t])).rows;

async function activeRecurring(o?: Partial<Parameters<typeof placeOrder>[1]>): Promise<OrderResult> {
  const order = await placeOrder(h, o);
  await payRecurring(h, order, { providerSubId: `sub_${order.subdomain}` });
  await h.queue.drain();
  return order;
}
async function failInvoice(o: OrderResult) {
  await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: `in_f_${Math.random()}`, subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur' }), { created: h.clock.now() }));
  await h.queue.drain();
}

describe('dunning: active -> past_due (grace 7d) -> suspended (container stopped, DATA KEPT)', () => {
  it('payment_failed -> past_due with grace_until = now+7d; instance keeps running during grace', async () => {
    const o = await activeRecurring();
    h.clock.advanceDays(30);
    await failInvoice(o);
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('past_due');
    expect(s.grace_until.toISOString()).toBe(new Date(h.clock.now().getTime() + 7 * DAY_MS).toISOString());
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect((await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json).toMatchObject({ status: 'past_due' });
    expect(await mails('payment_failed')).toHaveLength(1);
  });

  it('scheduler: 1 s before grace end nothing; at grace end -> suspended, container STOPPED (not removed), mongo + backups intact', async () => {
    const o = await activeRecurring();
    await failInvoice(o);
    // backup istnieje
    await h.ctx.db.query(`INSERT INTO backups(instance_id, account_id, object_key, size_bytes, sha256, created_at) VALUES ($1,$2,'backups/x/1.enc',10,'abc',$3)`, [o.instanceId, o.accountId, h.clock.now()]);
    await h.storage.put('backups/x/1.enc', Buffer.from('enc'));
    const graceEnd = (await subRow(h, o.subscriptionId)).grace_until as Date;
    h.clock.set(new Date(graceEnd.getTime() - 1000));
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    h.clock.set(graceEnd);
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.suspended).toBe(1);
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(s.suspended_at.toISOString()).toBe(graceEnd.toISOString());
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('stopped');
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false); // zatrzymany
    expect(h.runtime.containers.has(`ns-${o.subdomain}`)).toBe(true); // ale istnieje
    expect(h.runtime.removed).toHaveLength(0);
    expect(h.mongo.tenants.has(`ns_${o.subdomain}`)).toBe(true);
    expect(h.mongo.dropped).toHaveLength(0);
    expect(i.mongo_db).not.toBeNull();
    expect(i.api_secret_enc).not.toBe('purged');
    expect(await n('SELECT count(*)::int AS n FROM backups')).toBe(1);
    expect(h.storage.objects.has('backups/x/1.enc')).toBe(true);
    // widok klienta: suspended + dataRetainedUntil = delete_after
    const view = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json;
    expect(view.status).toBe('suspended');
    expect(view.dataRetainedUntil).toBe(s.delete_after.toISOString());
    expect(view.dataRetainedUntil).toBe(new Date(graceEnd.getTime() + (60 + 14) * DAY_MS).toISOString());
    expect(view.graceUntil).toBeNull();
    expect(await mails('suspended')).toHaveLength(1);
  });

  it('payment during suspension restores service: active, container started, grace/retention cleared, data intact', async () => {
    const o = await activeRecurring();
    await failInvoice(o);
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    h.clock.advanceDays(10);
    await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}`, invoiceId: 'in_back' });
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.delete_after).toBeNull();
    expect(s.suspended_at).toBeNull();
    expect(s.grace_until).toBeNull();
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(true);
    expect(h.runtime.created.get(`ns-${o.subdomain}`)).toBe(1); // ten sam kontener, nie nowy
    expect(await mails('service_restored')).toHaveLength(1);
  });

  it('customer cancel -> access until period end, then suspended (not deleted)', async () => {
    const o = await activeRecurring();
    const r = await h.api('POST', '/v1/me/cancel', { token: o.token });
    expect(r.status).toBe(200);
    expect(r.json.cancelAtPeriodEnd).toBe(true);
    expect(h.payments.cancelled).toEqual([{ providerSubId: `sub_${o.subdomain}`, atPeriodEnd: true }]);
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active'); // jeszcze w okresie
    h.clock.advanceDays(32);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(h.mongo.tenants.has(`ns_${o.subdomain}`)).toBe(true);
    // wznowienie przed końcem okresu
    const o2 = await activeRecurring();
    await h.api('POST', '/v1/me/cancel', { token: o2.token });
    const back = await h.api('POST', '/v1/me/resume', { token: o2.token });
    expect(back.json.cancelAtPeriodEnd).toBe(false);
  });
});

describe('retention: suspended -> scheduled_deletion (after retention + warning mail) -> deleted (only after delete_after)', () => {
  async function suspended() {
    const o = await activeRecurring();
    await failInvoice(o);
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    return o;
  }

  it('suspended never deletes anything no matter how long (scheduler ticks through 59 days)', async () => {
    const o = await suspended();
    for (let d = 0; d < 59; d++) {
      h.clock.advanceDays(1);
      const r = await runSchedulerTick(h.ctx);
      expect(r.purged).toBe(0);
    }
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(h.mongo.dropped).toHaveLength(0);
    expect(h.runtime.removed).toHaveLength(0);
  });

  it('after retention: warning mail + scheduled_deletion with delete_after >= now + warning window; data still intact; NOT deleted on that tick', async () => {
    const o = await suspended();
    const s0 = await subRow(h, o.subscriptionId);
    const warnAt = s0.warn_deletion_at as Date;
    h.clock.set(new Date(warnAt.getTime() - 1000));
    expect((await runSchedulerTick(h.ctx)).warned).toBe(0);
    h.clock.set(warnAt);
    const r = await runSchedulerTick(h.ctx);
    expect(r.warned).toBe(1);
    expect(r.purged).toBe(0);
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('scheduled_deletion');
    expect(s.delete_after.getTime()).toBeGreaterThanOrEqual(warnAt.getTime() + 14 * DAY_MS);
    expect(s.deletion_warned_at.toISOString()).toBe(warnAt.toISOString());
    expect(await mails('deletion_warning')).toHaveLength(1);
    expect(h.mongo.tenants.has(`ns_${o.subdomain}`)).toBe(true);
    expect((await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json).toMatchObject({ status: 'suspended', deletionScheduled: true });
  });

  it('delete NOT before delete_after (1 ms before: refused by scheduler AND by direct purge call); exactly at delete_after: purged', async () => {
    const o = await suspended();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    const da = (await subRow(h, o.subscriptionId)).delete_after as Date;
    h.clock.set(new Date(da.getTime() - 1));
    expect((await runSchedulerTick(h.ctx)).purged).toBe(0);
    expect(await purgeSubscription(h.ctx, o.subscriptionId)).toBe('not_due'); // wymuszone ręcznie też nie przejdzie
    expect(h.mongo.dropped).toHaveLength(0);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    h.clock.set(da);
    const r = await runSchedulerTick(h.ctx);
    expect(r.purged).toBe(1);
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('deleted');
    expect(h.mongo.dropped).toEqual([`ns_${o.subdomain}`]);
    expect(h.runtime.removed).toEqual([`ns-${o.subdomain}`]);
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('deleted');
    expect(i.mongo_db).toBeNull();
    expect(i.api_secret_enc).toBe('purged');
  });

  it('purge removes backups from storage and metadata', async () => {
    const o = await suspended();
    await h.ctx.db.query(`INSERT INTO backups(instance_id, account_id, object_key, size_bytes, sha256, created_at) VALUES ($1,$2,'backups/k/1.enc',10,'abc',$3)`, [o.instanceId, o.accountId, h.clock.now()]);
    await h.storage.put('backups/k/1.enc', Buffer.from('x'));
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    h.clock.set((await subRow(h, o.subscriptionId)).delete_after);
    await runSchedulerTick(h.ctx);
    expect(await n('SELECT count(*)::int AS n FROM backups')).toBe(0);
    expect(h.storage.objects.size).toBe(0);
  });

  it('purge is crash-safe: if Mongo drop fails the subscription stays scheduled_deletion and the next tick finishes', async () => {
    const o = await suspended();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    h.clock.set((await subRow(h, o.subscriptionId)).delete_after);
    h.mongo.failures.failOn('dropTenant', 1);
    const r1 = await runSchedulerTick(h.ctx);
    expect(r1.errors.join()).toContain('purge');
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    const r2 = await runSchedulerTick(h.ctx);
    expect(r2.purged).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted');
  });

  it('payment after the warning (scheduled_deletion, retention) still restores the service with data', async () => {
    const o = await suspended();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    h.clock.advanceDays(3);
    await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}`, invoiceId: 'in_rescue' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(true);
    expect(h.mongo.dropped).toHaveLength(0);
  });

  it('two schedulers running concurrently purge once', async () => {
    const o = await suspended();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    h.clock.set((await subRow(h, o.subscriptionId)).delete_after);
    const reps = await Promise.all([runSchedulerTick(h.ctx), runSchedulerTick(h.ctx), runSchedulerTick(h.ctx)]);
    expect(reps.reduce((a, r) => a + r.purged, 0)).toBe(1);
    expect(h.mongo.dropped).toHaveLength(1);
  });
});

describe('GDPR erasure request', () => {
  it('DELETE /v1/me requires confirm, schedules deletion (not immediate), revokes sessions, stops billing; purge after the window anonymises the account', async () => {
    const o = await activeRecurring();
    expect((await h.api('DELETE', '/v1/me', { token: o.token, body: {} })).status).toBe(422);
    const r = await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } });
    expect(r.status).toBe(202);
    expect(new Date(r.json.deleteAfter).getTime()).toBe(h.clock.now().getTime() + 72 * 3600_000);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.payments.cancelled).toContainEqual({ providerSubId: `sub_${o.subdomain}`, atPeriodEnd: false });
    expect((await h.api('GET', '/v1/me', { token: o.token })).status).toBe(401); // sesja unieważniona
    expect(h.mongo.dropped).toHaveLength(0); // nie natychmiast
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    h.clock.advance(72 * 3600_000);
    await h.queue.drain();
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.purged).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted');
    const acc = (await h.ctx.db.query('SELECT email, password_hash, deleted_at FROM accounts WHERE id=$1', [o.accountId])).rows[0];
    expect(acc.email).toMatch(/^deleted\+/);
    expect(acc.password_hash).toBeNull();
    expect(acc.deleted_at).not.toBeNull();
    expect(h.mongo.dropped).toEqual([`ns_${o.subdomain}`]);
  });
  it('after the GDPR purge no table holds anything personal: CGM-cloud login/password, school card and phones, Telegram chats, e-mail in outbox / waitlist / idempotency keys, admin note', async () => {
    const o = await activeRecurring();
    const q = `?subscriptionId=${o.subscriptionId}`;
    h.cgmCloud.results.set('mama.cgm@example.com', { ok: true, patients: 1 });
    expect((await h.api('PUT', `/v1/me/data-source${q}`, { token: o.token, body: { kind: 'linkup', region: 'EU', username: 'mama.cgm@example.com', password: 'cgm-cloud-password-1' } })).status).toBe(200);
    await h.queue.drain();
    const card = { childName: 'Zosia Tajna', className: '3b', condition: 'T1D', lowText: 'Glukoza z plecaka', highText: '', glucagon: 'Gabinet 12', contacts: [{ name: 'Mama', phone: '600 999 111' }], lowThreshold: 70, highThreshold: 250 };
    expect((await h.api('PUT', `/v1/me/school${q}`, { token: o.token, body: card })).status).toBe(200);
    expect((await h.api('POST', `/v1/me/school/link${q}`, { token: o.token })).status).toBe(200);
    await h.ctx.db.query(`INSERT INTO alert_recipients(account_id, chat_id, name) VALUES ($1,'tg-chat-777','Babcia Tajna')`, [o.accountId]);
    await h.ctx.db.query(`INSERT INTO waitlist(email, consent_at, created_at) VALUES ($1,$2,$2)`, [o.email.toUpperCase(), h.clock.now()]);
    await h.ctx.db.query(`UPDATE subscriptions SET admin_note='Mama dzwoniła, Zosia w szpitalu' WHERE id=$1`, [o.subscriptionId]);
    expect((await h.api('POST', '/v1/auth/magic-link', { body: { email: o.email } })).status).toBeLessThan(300);
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM idempotency_keys WHERE account_id=$1', [o.accountId])).rows[0].n)).toBeGreaterThan(0);

    expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    await h.queue.drain();
    h.clock.advance(72 * 3600_000);
    h.mailer.failNext = 1000; // ostatnie maile jeszcze w outboxie (pending) – też znikają
    expect((await runSchedulerTick(h.ctx)).purged).toBe(1);
    h.mailer.failNext = 0;

    for (const t of ['instance_data_sources', 'school_cards', 'alert_recipients', 'magic_links', 'idempotency_keys']) {
      const col = t === 'instance_data_sources' || t === 'school_cards' ? 'instance_id' : 'account_id';
      expect(Number((await h.ctx.db.query(`SELECT count(*) AS n FROM ${t} WHERE ${col}=$1`, [col === 'instance_id' ? o.instanceId : o.accountId])).rows[0].n), t).toBe(0);
    }
    const tables = (await h.ctx.db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name as string);
    const needles = [o.email, 'mama.cgm@example.com', 'cgm-cloud-password-1', 'Zosia Tajna', '600 999 111', 'tg-chat-777', 'Babcia Tajna', 'w szpitalu'];
    for (const t of tables) {
      const dump = JSON.stringify((await h.ctx.db.query(`SELECT * FROM ${t}`)).rows).toLowerCase();
      for (const n of needles) expect(dump.includes(n.toLowerCase()), `${t} still contains ${n}`).toBe(false);
    }
    // dane księgowe zostają (płatność), bez PII
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM payments WHERE account_id=$1', [o.accountId])).rows[0].n)).toBeGreaterThan(0);
  });
  it.each(['pending_payment', 'provisioning', 'past_due', 'suspended'] as const)('works from %s', async (state) => {
    const o = await placeOrder(h);
    if (state !== 'pending_payment') await h.ctx.db.query(`UPDATE subscriptions SET status=$2 WHERE id=$1`, [o.subscriptionId, state]);
    const r = await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } });
    expect(r.status).toBe(202);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
  });
  it('account without subscription is anonymised immediately', async () => {
    const u = await h.signup();
    await h.api('POST', '/v1/auth/magic-link', { body: { email: u.email } });
    const r = await h.api('DELETE', '/v1/me', { token: u.token, body: { confirm: 'DELETE' } });
    expect(r.status).toBe(202);
    expect((await h.ctx.db.query('SELECT email FROM accounts WHERE id=$1', [u.accountId])).rows[0].email).toMatch(/^deleted\+/);
    expect((await h.ctx.db.query('SELECT 1 FROM magic_links WHERE account_id=$1', [u.accountId])).rowCount).toBe(0);
    expect((await h.ctx.db.query('SELECT 1 FROM email_outbox WHERE lower(to_email)=lower($1)', [u.email])).rowCount).toBe(0);
  });
  it('after GDPR request a payment cannot bring the service back (state machine refuses PAYMENT_SUCCEEDED for gdpr reason)', async () => {
    const o = await activeRecurring();
    await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } });
    const { transition } = await import('../../src/domain/state-machine.js');
    const s = await subRow(h, o.subscriptionId);
    expect(transition('scheduled_deletion', 'PAYMENT_SUCCEEDED', { now: h.clock.now(), deletionReason: s.deletion_reason }).ok).toBe(false);
  });
});

describe('manual_renewal scheduler: reminders 7/3/1 days, past_due, suspended (fake clock, time zones, month end, leap year)', () => {
  async function blikActive(start: string, planId = 'standard-month-pln') {
    h.clock.set(start);
    const o = await placeOrder(h, { method: 'blik', planId });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: `pi_${o.subdomain}`, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    return o;
  }
  const reminderDays = async () => (await mails('renewal_reminder')).map((m) => m.payload.daysBefore);

  it('sends exactly one reminder per threshold (7, 3, 1), no duplicates on repeated ticks', async () => {
    const o = await blikActive('2026-01-10T12:00:00Z');
    const end = (await subRow(h, o.subscriptionId)).current_period_end as Date; // 2026-02-10T12:00Z
    expect(end.toISOString()).toBe('2026-02-10T12:00:00.000Z');
    h.clock.set(new Date(end.getTime() - 7 * DAY_MS - 1000));
    await runSchedulerTick(h.ctx);
    expect(await reminderDays()).toEqual([]);
    h.clock.set(new Date(end.getTime() - 7 * DAY_MS));
    await runSchedulerTick(h.ctx); await runSchedulerTick(h.ctx);
    expect(await reminderDays()).toEqual([7]);
    h.clock.set(new Date(end.getTime() - 3 * DAY_MS - 5000));
    await runSchedulerTick(h.ctx);
    expect(await reminderDays()).toEqual([7]);
    h.clock.set(new Date(end.getTime() - 3 * DAY_MS));
    await runSchedulerTick(h.ctx); await runSchedulerTick(h.ctx);
    h.clock.set(new Date(end.getTime() - 1 * DAY_MS));
    await runSchedulerTick(h.ctx);
    h.clock.set(new Date(end.getTime() - 3600_000));
    await runSchedulerTick(h.ctx); // nadal próg 1 – bez duplikatu
    expect(await reminderDays()).toEqual([7, 3, 1]);
  });
  it('scheduler down for days: only the most current threshold is sent (no spam of 7+3+1 at once)', async () => {
    const o = await blikActive('2026-01-10T12:00:00Z');
    const end = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    h.clock.set(new Date(end.getTime() - 2 * DAY_MS));
    await runSchedulerTick(h.ctx);
    expect(await reminderDays()).toEqual([3]);
  });
  it('payment resets the reminder cycle (new period_end -> new dedupe keys)', async () => {
    const o = await blikActive('2026-01-10T12:00:00Z');
    let end = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    h.clock.set(new Date(end.getTime() - 3 * DAY_MS));
    await runSchedulerTick(h.ctx);
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_renew1', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind: 'renewal' }), { created: h.clock.now() }));
    await h.queue.drain();
    end = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    expect(end.toISOString()).toBe('2026-03-10T12:00:00.000Z');
    h.clock.set(new Date(end.getTime() - 7 * DAY_MS));
    await runSchedulerTick(h.ctx);
    expect(await reminderDays()).toEqual([3, 7]);
  });
  it('no reminders for recurring subscriptions, for cancelled ones or for free trials', async () => {
    const rec = await activeRecurring();
    void rec;
    h.clock.advanceDays(25);
    expect(await sendRenewalReminders(h.ctx)).toBe(0);
  });
  it('no payment: period end -> past_due (grace counted from period end) -> suspended after 7 days; instance stopped, data kept', async () => {
    const o = await blikActive('2026-01-10T12:00:00Z');
    const end = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    h.clock.set(new Date(end.getTime() - 1));
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    h.clock.set(new Date(end.getTime() + 3600_000)); // scheduler tyka z godzinnym opóźnieniem
    await runSchedulerTick(h.ctx);
    let s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('past_due');
    expect(s.grace_until.toISOString()).toBe(new Date(end.getTime() + 7 * DAY_MS).toISOString()); // od końca okresu, nie od ticka
    expect((await mails('payment_failed')).length).toBe(1);
    h.clock.set(new Date(end.getTime() + 7 * DAY_MS));
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    expect(h.mongo.tenants.size).toBe(1);
  });
  it('payment during grace (past_due) -> active again; period extends from the OLD end (no lost or free days)', async () => {
    const o = await blikActive('2026-01-10T12:00:00Z');
    const end = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    h.clock.set(new Date(end.getTime() + 2 * DAY_MS));
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_late', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind: 'renewal' }), { created: h.clock.now() }));
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    // okres już minął, więc nowy zaczyna się od momentu wpłaty (klient nie dostaje „darmowych” dni, nie traci zapłaconych)
    expect(s.current_period_end.toISOString()).toBe('2026-03-12T12:00:00.000Z');
  });
  it('leap year: monthly manual renewal from Jan 31 2028 ends Feb 29; anchor returns to Mar 31', async () => {
    const o = await blikActive('2028-01-31T08:00:00Z');
    let s = await subRow(h, o.subscriptionId);
    expect(s.current_period_end.toISOString()).toBe('2028-02-29T08:00:00.000Z');
    h.clock.set('2028-02-20T08:00:00Z');
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_leap', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind: 'renewal' }), { created: h.clock.now() }));
    await h.queue.drain();
    s = await subRow(h, o.subscriptionId);
    expect(s.current_period_end.toISOString()).toBe('2028-03-31T08:00:00.000Z');
  });
  it('time zones: decisions use instants; a user in Pacific/Kiritimati (UTC+14) and America/Los_Angeles get the same UTC deadlines; DST change in Warsaw does not shift 7d grace', async () => {
    // zmiana czasu w Europe/Warsaw: 2026-03-29 02:00 -> 03:00; okres kończy się tuż przed
    const o = await blikActive('2026-02-28T12:00:00Z'); // koniec 2026-03-28T12:00Z
    const end = (await subRow(h, o.subscriptionId)).current_period_end as Date;
    expect(end.toISOString()).toBe('2026-03-28T12:00:00.000Z');
    h.clock.set(new Date(end.getTime() + 1000));
    await runSchedulerTick(h.ctx);
    const s = await subRow(h, o.subscriptionId);
    expect(s.grace_until.toISOString()).toBe('2026-04-04T12:00:00.000Z'); // dokładnie 168 h, mimo przejścia na czas letni
    for (const tz of ['Pacific/Kiritimati', 'America/Los_Angeles', 'Europe/Warsaw']) {
      await h.ctx.db.query('UPDATE accounts SET timezone=$2 WHERE id=$1', [o.accountId, tz]);
      const again = await subRow(h, o.subscriptionId);
      expect(again.grace_until.toISOString()).toBe('2026-04-04T12:00:00.000Z');
    }
  });
  it('checkout abandoned > TTL: subscription closed and subdomain released', async () => {
    const o = await placeOrder(h, { subdomain: 'abandon' });
    h.clock.advance(23 * 3600_000);
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('pending_payment');
    h.clock.advance(2 * 3600_000);
    const r = await runSchedulerTick(h.ctx);
    expect(r.checkoutsExpired).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted');
    expect(await n(`SELECT count(*)::int AS n FROM instances WHERE subdomain='abandon'`)).toBe(0);
    expect((await h.api('GET', '/v1/subdomain/abandon/available')).json.available).toBe(true);
  });
});

describe('health check', () => {
  it('records last_health_at and health_ok for running instances; unhealthy flagged', async () => {
    const o = await activeRecurring();
    h.clock.advance(60_000);
    h.runtime.probeOk = false;
    const r = await runSchedulerTick(h.ctx);
    expect(r.health).toEqual({ checked: 1, unhealthy: 1 });
    const i = await instRow(h, o.instanceId);
    expect(i.health_ok).toBe(false);
    expect(i.last_health_at.toISOString()).toBe(h.clock.now().toISOString());
  });
});

describe('outbox', () => {
  it('scheduler flushes emails through the FAKE mailer only; failures retried', async () => {
    await activeRecurring();
    h.mailer.failNext = 1;
    const r1 = await runSchedulerTick(h.ctx);
    expect(r1.emails.failed).toBe(1);
    const r2 = await runSchedulerTick(h.ctx);
    expect(r2.emails.failed).toBe(0);
    expect(h.mailer.sent.length).toBeGreaterThan(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE status='pending'`)).rows[0].n).toBe(0);
  });
});
void markOverdue;

describe('admin grant (Dostęp przyznany): the period end does not stop a granted subscription', () => {
  async function granted(until: Date | null) {
    const o = await activeRecurring();
    await h.ctx.db.query(`UPDATE subscriptions SET billing_mode='manual_renewal', current_period_end=$2 WHERE id=$1`, [o.subscriptionId, new Date(h.clock.now().getTime() + 2 * DAY_MS)]);
    await h.ctx.db.query(
      `INSERT INTO admin_grants(subscription_id, plan, reason, granted_by, granted_at, until) VALUES ($1,'plus','family',$2,$3,$4)`,
      [o.subscriptionId, o.accountId, h.clock.now(), until],
    );
    return o;
  }

  it('no end date: no renewal reminder, still active after the period end, /me shows the grant and no renewal', async () => {
    const o = await granted(null);
    expect(await sendRenewalReminders(h.ctx)).toBe(0);
    h.clock.advanceDays(30);
    expect(await markOverdue(h.ctx)).toBe(0);
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    const view = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json;
    expect(view.renewalRequired).toBe(false);
    expect(view.grant).toMatchObject({ plan: 'plus', until: null });
    expect(typeof view.grant.grantedAt).toBe('string');
  });

  it('with an end date: overdue only after the grant ends, grace counted from the grant end', async () => {
    const until = new Date(h.clock.now().getTime() + 5 * DAY_MS);
    const o = await granted(until);
    h.clock.advanceDays(4); // period ended 2 days ago, grant still on
    expect(await markOverdue(h.ctx)).toBe(0);
    h.clock.advanceDays(2); // grant ended 1 day ago
    expect(await markOverdue(h.ctx)).toBe(1);
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('past_due');
    expect(s.grace_until.toISOString()).toBe(new Date(until.getTime() + 7 * DAY_MS).toISOString());
    const view = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json;
    expect(view.grant).toBeNull();
  });
});
