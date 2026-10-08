import { afterEach, describe, expect, it } from 'vitest';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { DAY_MS } from '../../src/domain/time.js';
import { runRetention } from '../../src/services/retention.js';
import { createHarness, placeOrder, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const q = (sql: string, p: unknown[] = []) => h!.ctx.db.query(sql, p);
const ids = async (sql: string, p: unknown[] = []) => (await q(sql, p)).rows.map((r) => r.k as string);

async function seedOld(hh: Harness) {
  const now = hh.clock.now();
  const o = await placeOrder(hh);
  await q(
    `INSERT INTO payments(account_id, subscription_id, provider, provider_payment_id, kind, amount_minor, currency, status, created_at) VALUES ($1,$2,'stripe','in_ret_old','initial',349,'EUR','succeeded',$3)`,
    [o.accountId, o.subscriptionId, now],
  );
  for (const s of ['sent', 'failed', 'pending']) {
    await q(`INSERT INTO email_outbox(dedupe_key, to_email, template, payload, status, created_at, send_after) VALUES ($1,'old@example.test','t','{}',$2,$3,$3)`, [`ret-${s}`, s, now]);
  }
  for (const s of ['processed', 'ignored', 'skipped_stale', 'manual_review', 'failed', 'received', 'rejected']) {
    await q(`INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe',$1,'t','{}',$2,$3)`, [`evt_ret_${s}`, now, s]);
  }
  for (const s of ['sent', 'failed', 'skipped', 'queued']) {
    await q(`INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,$2,$3,55,true,false,$4)`, [o.instanceId, `low`, now, s]);
  }
  await q(`INSERT INTO audit_log(at, actor_type, action) VALUES ($1,'system','ret.old')`, [now]);
  return o;
}

describe('retencja danych technicznych (RODO art. 5 ust. 1 lit. e)', () => {
  it('domyślnie: outbox sent/failed po 30 dniach, webhooki processed/ignored/skipped_stale i alarmy po 90, audyt po 365; reszta zostaje; płatności nietknięte', async () => {
    h = await createHarness();
    expect(h.ctx.config.retention).toEqual({ outboxDays: 30, webhookEventsDays: 90, alertLogDays: 90, auditLogDays: 365, unverifiedAccountDays: 7 });
    const t0 = h.clock.now().getTime();
    const o = await seedOld(h);
    const paymentsBefore = (await q('SELECT count(*)::int AS n FROM payments')).rows[0].n;
    expect(paymentsBefore).toBeGreaterThan(0);

    h.clock.set(new Date(t0 + 30 * DAY_MS)); // dokładnie na granicy – jeszcze nie
    expect((await runRetention(h.ctx)).outbox).toBe(0);
    h.clock.set(new Date(t0 + 30 * DAY_MS + 1));
    const r1 = await runRetention(h.ctx);
    expect(r1.outbox).toBeGreaterThanOrEqual(2);
    expect(await ids(`SELECT dedupe_key AS k FROM email_outbox WHERE dedupe_key LIKE 'ret-%' ORDER BY 1`)).toEqual(['ret-pending']);
    expect(r1.webhookEvents).toBe(0);
    expect(r1.alertLog).toBe(0);

    h.clock.set(new Date(t0 + 90 * DAY_MS + 1));
    const r2 = await runRetention(h.ctx);
    expect(r2.webhookEvents).toBe(3);
    expect(await ids(`SELECT status AS k FROM webhook_events WHERE event_id LIKE 'evt_ret_%' ORDER BY 1`)).toEqual(['failed', 'manual_review', 'received', 'rejected']);
    expect(r2.alertLog).toBe(3);
    expect(await ids(`SELECT status AS k FROM alert_log WHERE instance_id=$1`, [o.instanceId])).toEqual(['queued']);
    expect(r2.auditLog).toBe(0);

    h.clock.set(new Date(t0 + 365 * DAY_MS + 1));
    expect((await runRetention(h.ctx)).auditLog).toBeGreaterThanOrEqual(1);
    expect((await q(`SELECT 1 FROM audit_log WHERE at <= $1`, [new Date(t0)])).rowCount).toBe(0);
    expect((await q('SELECT count(*)::int AS n FROM payments')).rows[0].n).toBe(paymentsBefore);
  });

  it('wartości z env; 0 = nie kasuj', async () => {
    h = await createHarness({ env: { OUTBOX_RETENTION_DAYS: '0', WEBHOOK_EVENTS_RETENTION_DAYS: '5', ALERT_LOG_RETENTION_DAYS: '0', AUDIT_LOG_RETENTION_DAYS: '0' } });
    const t0 = h.clock.now().getTime();
    await seedOld(h);
    h.clock.set(new Date(t0 + 1000 * DAY_MS));
    expect(await runRetention(h.ctx)).toMatchObject({ outbox: 0, webhookEvents: 3, alertLog: 0, auditLog: 0 });
    expect((await q(`SELECT 1 FROM email_outbox WHERE dedupe_key LIKE 'ret-%'`)).rowCount).toBe(3);
  });

  it('kasuje partiami (więcej niż jedna partia w jednym przebiegu) i działa z ticku schedulera', async () => {
    h = await createHarness();
    const t0 = h.clock.now();
    await q(
      `INSERT INTO email_outbox(to_email, template, payload, status, created_at, send_after, sent_at)
       SELECT 'bulk@example.test', 't', '{}', 'sent', $1, $1, $1 FROM generate_series(1, 2500)`, [t0],
    );
    h.clock.set(new Date(t0.getTime() + 31 * DAY_MS));
    await runSchedulerTick(h.ctx);
    expect((await q(`SELECT 1 FROM email_outbox WHERE to_email='bulk@example.test'`)).rowCount).toBe(0);
  });

  it('zużyte i wygasłe linki logowania (po 30 dniach) i kody Telegrama (po dniu) znikają', async () => {
    h = await createHarness();
    const u = await h.signup();
    const now = h.clock.now();
    await q(`INSERT INTO magic_links(token_hash, account_id, expires_at) VALUES ('ret-old', $1, $2), ('ret-new', $1, $3)`, [u.accountId, now, new Date(now.getTime() + 40 * DAY_MS)]);
    await q(`INSERT INTO telegram_link_codes(code, account_id, expires_at) VALUES ('ret-tg', $1, $2)`, [u.accountId, now]);
    h.clock.set(new Date(now.getTime() + 31 * DAY_MS));
    expect(await runRetention(h.ctx)).toMatchObject({ magicLinks: 1, telegramCodes: 1 });
    expect(await ids(`SELECT token_hash AS k FROM magic_links WHERE token_hash LIKE 'ret-%'`)).toEqual(['ret-new']);
  });
});
