import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createLoops } from '../../src/orchestrator/loops.js';
import { ALERTS_LOCK, TELEGRAM_LOCK, healthCheck, runCareTick, runSchedulerTick, runTelegramTick } from '../../src/orchestrator/scheduler.js';
import { pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** działające instancje tego hosta wprost w bazie (bez sagi) – do sond i statusu */
async function runningInstances(hh: Harness, n: number): Promise<{ id: string; subdomain: string }[]> {
  const tag = Math.random().toString(36).slice(2, 8);
  const acc = (await hh.ctx.db.query(`INSERT INTO accounts(email) VALUES ($1) RETURNING id`, [`loops-${tag}@example.test`])).rows[0].id;
  const out: { id: string; subdomain: string }[] = [];
  for (let i = 0; i < n; i++) {
    const sub = (await hh.ctx.db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [acc])).rows[0].id;
    const subdomain = `hc${tag}${i}`;
    const id = (await hh.ctx.db.query(
      `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,$3,'x',192,$4,'running') RETURNING id`,
      [acc, sub, subdomain, hh.config.hostId],
    )).rows[0].id;
    out.push({ id, subdomain });
  }
  return out;
}

describe('healthCheck: ograniczona współbieżność i budżet czasu', () => {
  it('kilka sond naraz; po budżecie przerywa, a niesprawdzone idą na początek następnego przebiegu', async () => {
    h = await createHarness();
    const inst = await runningInstances(h, 6);
    let inflight = 0;
    let peak = 0;
    const probed: string[] = [];
    h.runtime.probeStatus = async (name: string) => {
      inflight++;
      peak = Math.max(peak, inflight);
      probed.push(name);
      await sleep(150);
      inflight--;
      return name.endsWith(inst[0]!.subdomain) ? { ok: false, httpStatus: 503 } : { ok: true, httpStatus: 200 };
    };
    const r1 = await healthCheck(h.ctx, { concurrency: 2, budgetMs: 200 });
    expect(peak).toBe(2);
    expect(r1.checked).toBeGreaterThanOrEqual(2);
    expect(r1.checked).toBeLessThan(6);
    const unchecked = (await h.ctx.db.query(`SELECT subdomain FROM instances WHERE last_health_at IS NULL ORDER BY id`)).rows.map((r) => r.subdomain);
    expect(unchecked).toHaveLength(6 - r1.checked);

    probed.length = 0;
    h.clock.advance(60_000);
    const r2 = await healthCheck(h.ctx, { concurrency: 1, budgetMs: 10_000 });
    expect(r2.checked).toBe(6);
    expect(r2.unhealthy).toBe(1);
    // najpierw te, których poprzedni przebieg nie zdążył sprawdzić
    expect(probed.slice(0, unchecked.length).map((n) => n.replace(/^ns-/, '')).sort()).toEqual([...unchecked].sort());
    const bad = (await h.ctx.db.query(`SELECT health_ok FROM instances WHERE id=$1`, [inst[0]!.id])).rows[0];
    expect(bad.health_ok).toBe(false);
  });

  it('wisząca sonda nie trzyma pętli dłużej niż budżet + jedna sonda', async () => {
    h = await createHarness();
    await runningInstances(h, 5);
    h.runtime.probeStatus = async () => { await sleep(300); return { ok: false, error: 'timeout' }; };
    const t0 = Date.now();
    const r = await healthCheck(h.ctx, { concurrency: 5, budgetMs: 50 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r).toEqual({ checked: 5, unhealthy: 5 });
  });
});

/** druga „kopia orchestratora”: osobne połączenie trzymające blokadę doradczą */
async function holdLock(hh: Harness, key: string): Promise<() => Promise<void>> {
  const c: pg.PoolClient = await hh.ctx.db.connect();
  await c.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
  return async () => {
    await c.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]);
    c.release();
  };
}

/** próbna instancja ze skrótem glukozy, bez godzin ciszy, odbiorca Telegrama; dalsze odczyty tylko z testu (NS „nie odpowiada”) */
async function careFamily(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `lp${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  hh.nightscout.failing.add(subdomain);
  const instanceId = r.json.instanceId as string;
  await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, {
    token: u.token,
    body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: ['low', 'loop_stale', 'no_data'].map((rule) => ({ rule, enabled: false, telegram: true, email: false })) },
  });
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId: '111', name: 'Kamil', text: `/start ${code}` });
  await pollTelegram(hh.ctx);
  const now = hh.clock.now().getTime();
  const readings = [90, 75, 62, 52].map((v, i) => [now - 60_000 - (3 - i) * 300_000, v, 'FortyFiveDown']);
  await hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
  return { instanceId };
}

describe('Wiele orchestratorów: ocena alarmów i bot Telegrama tylko w jednym', () => {
  it('blokada orchestrator:alerts zajęta ⇒ ten tylko wysyła kolejkę (standby); po zwolnieniu ocenia sam', async () => {
    h = await createHarness();
    const f = await careFamily(h);
    const testId = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'test',$2,NULL,true,false,'queued') RETURNING id`,
      [f.instanceId, h.clock.now()],
    )).rows[0].id as string;
    const release = await holdLock(h, ALERTS_LOCK);
    const r1 = await runCareTick(h.ctx);
    expect(r1.alerts).toMatchObject({ standby: true, queued: 0, sent: 1 });
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.buttons.some((b) => b.data === `a:${testId}`))).toBe(true);
    expect((await h.ctx.db.query(`SELECT 1 FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [f.instanceId])).rowCount).toBe(0);
    await release();

    const r2 = await runCareTick(h.ctx);
    expect(r2.alerts).toMatchObject({ queued: 1, sent: 1, failed: 0, retrying: 0 });
    expect(r2.alerts!.standby).toBeUndefined();
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('52 mg/dL'))).toBe(true);
  });

  it('pętla Telegrama: long polling (timeout 25 s, sygnał przerwania); blokada zajęta ⇒ standby bez getUpdates', async () => {
    h = await createHarness();
    const ac = new AbortController();
    const r1 = await runTelegramTick(h.ctx, { timeoutSec: 25, signal: ac.signal });
    expect(r1).toEqual({ updates: 0, linked: 0, standby: false, errors: [] });
    expect(h.telegram.updateCalls).toEqual([{ offset: 0, timeoutSec: 25 }]);

    const release = await holdLock(h, TELEGRAM_LOCK);
    h.telegram.push({ chatId: '9', name: 'X', text: '/start' });
    const r2 = await runTelegramTick(h.ctx, { timeoutSec: 25 });
    expect(r2).toMatchObject({ standby: true, updates: 0 });
    expect(h.telegram.updateCalls).toHaveLength(1);
    await release();
    expect(await runTelegramTick(h.ctx, { timeoutSec: 25 })).toMatchObject({ standby: false, updates: 1 });
    // offset zapisany w bazie – następny orchestrator, który przejmie blokadę, nie przetworzy tych wiadomości drugi raz
    await runTelegramTick(h.ctx, { timeoutSec: 25 });
    expect(h.telegram.updateCalls.at(-1)).toEqual({ offset: 2, timeoutSec: 25 });
  });

  it('błąd bota nie zatrzymuje oceny alarmów w tym samym przebiegu; runSchedulerTick czyta bota bez czekania', async () => {
    h = await createHarness();
    const f = await careFamily(h);
    const calls = h.telegram.updateCalls.length;
    const orig = h.telegram.updates.bind(h.telegram);
    h.telegram.updates = async () => { throw new Error('telegram down'); };
    const r = await runSchedulerTick(h.ctx);
    expect(r.errors).toContain('telegram: telegram down');
    expect(r.alerts).toMatchObject({ queued: 1, sent: 1 });
    h.telegram.updates = orig;
    await runSchedulerTick(h.ctx);
    expect(h.telegram.updateCalls.length).toBe(calls + 1);
    expect(h.telegram.updateCalls.at(-1)!.timeoutSec).toBeUndefined();
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [f.instanceId])).rows[0].n).toBe(1);
  });
});

describe('Pętle orchestratora: heartbeat w bazie', () => {
  it('maintenance, care i telegram; każdy przebieg zapisuje heartbeat (czasy, nazwy zadań z błędem – bez treści błędu)', async () => {
    h = await createHarness();
    const loops = createLoops(h.ctx, { maintenanceMs: 60_000, careMs: 30_000, telegramTimeoutSec: 25, healthPort: 0, healthHost: '127.0.0.1' });
    expect(loops.map((l) => l.name)).toEqual(['maintenance', 'care', 'telegram']);
    for (const l of loops) await l.runOnce();
    const rows = (await h.ctx.db.query('SELECT * FROM orchestrator_heartbeats ORDER BY loop')).rows;
    expect(rows.map((r) => r.loop)).toEqual(['care', 'maintenance', 'telegram']);
    expect(rows[0]).toMatchObject({ host_id: h.config.hostId, interval_ms: 30_000, stale_after_ms: 90_000, failed_tasks: [] });
    expect(rows[0].finished_at.getTime()).toBe(h.clock.now().getTime());
    expect(rows[2].interval_ms).toBe(40_000);
    expect(h.telegram.updateCalls.at(-1)).toMatchObject({ timeoutSec: 25 });

    h.telegram.updates = async () => { throw new Error('bot123:secret-token unreachable'); };
    h.clock.advance(5_000);
    await loops[2]!.runOnce();
    const tg = (await h.ctx.db.query(`SELECT * FROM orchestrator_heartbeats WHERE loop='telegram'`)).rows;
    expect(tg).toHaveLength(1);
    expect(tg[0]).toMatchObject({ failed_tasks: ['telegram'] });
    expect(tg[0].finished_at.getTime()).toBe(h.clock.now().getTime());
    expect(JSON.stringify(tg)).not.toContain('secret');
  });

  it('bez tokenu bota nie ma pętli telegram', async () => {
    h = await createHarness();
    expect(createLoops({ ...h.ctx, telegram: undefined }, { maintenanceMs: 60_000, careMs: 60_000, telegramTimeoutSec: 25, healthPort: 0, healthHost: '127.0.0.1' }).map((l) => l.name)).toEqual(['maintenance', 'care']);
  });
});
