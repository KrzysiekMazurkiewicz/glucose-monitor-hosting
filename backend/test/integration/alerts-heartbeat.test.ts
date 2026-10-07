import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import type { Db } from '../../src/db.js';
import { heartbeatStartupWarning, pingAlertsHeartbeat } from '../../src/orchestrator/heartbeat-ping.js';
import { HEALTH_SERVER_LIMITS, Loop, startHealthServer } from '../../src/orchestrator/loops.js';
import { latestQueueHealth } from '../../src/orchestrator/queue-health.js';
import { runCareTick, runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import { evaluateAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-018 (zewnętrzny strażnik silnika alarmów), AUD-119 (zdrowie kolejki zadań), AUD-032 (ślad decyzji silnika).
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.restoreAllMocks(); });

const HB = 'https://hc.example.test/ping/0b6d6f6e-0000-4000-8000-000000000001';
const ok = () => new Response('OK', { status: 200 });
async function family(hh: Harness, quiet = { enabled: false, start: '22:00', end: '07:00' } as { enabled: boolean; start: string; end: string; muteLow?: boolean }) {
  const u = await hh.signup();
  const subdomain = `hb${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  hh.nightscout.failing.add(subdomain);
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, { token: u.token, body: { quiet } })).status).toBe(200);
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId: '111', name: 'Kamil', text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return { instanceId: r.json.instanceId as string };
}
const setLow = (hh: Harness, instanceId: string) => {
  const now = hh.clock.now().getTime();
  const readings = [90, 80, 72, 65].map((v, i) => [now - 60_000 - (3 - i) * 300_000, v, 'Flat']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
function failingDb(db: Db, fails: (sql: string) => boolean): Db {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'query') return (sql: string, params?: unknown[]) => (fails(sql) ? Promise.reject(new Error('injected failure')) : target.query(sql, params));
      const v: unknown = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

describe('Zewnętrzny strażnik silnika alarmów: ping po udanym ticku (AUD-018)', () => {
  it('tick opieki bez błędu oceny i wysyłki: dokładnie jeden ping na adres strażnika, bez treści', async () => {
    h = await createHarness({ env: { ALERTS_HEARTBEAT_URL: HB } });
    const a = await family(h);
    await setLow(h, a.instanceId);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    const rep = await runCareTick(h.ctx);
    expect(rep.alerts).toMatchObject({ queued: 1, sent: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe(HB);
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'GET' });
    expect((fetch.mock.calls[0]![1] as RequestInit).body).toBeUndefined();
  });

  it('błąd kroku wysyłki alarmów: ping na /fail', async () => {
    h = await createHarness({ env: { ALERTS_HEARTBEAT_URL: HB } });
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    const broken: Ctx = { ...h.ctx, db: failingDb(h.ctx.db, (sql) => sql.includes('FOR UPDATE SKIP LOCKED')) };
    const rep = await runCareTick(broken);
    expect(rep.errors.some((e) => e.startsWith('alertsFlush'))).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe(`${HB}/fail`);
  });

  it('ping wisi albo sieć leży: kończy się po limicie czasu, bez wyjątku; tick opieki idzie dalej', async () => {
    h = await createHarness({ env: { ALERTS_HEARTBEAT_URL: HB } });
    vi.spyOn(globalThis, 'fetch').mockImplementation((_u, init) => new Promise((_r, reject) => {
      (init as RequestInit).signal!.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));
    }));
    const warn = vi.fn();
    h.ctx.log = { ...h.ctx.log, warn };
    const t0 = Date.now();
    expect(await pingAlertsHeartbeat(h.ctx, true, 100)).toBe('failed');
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(warn).toHaveBeenCalledWith({ err: 'timeout', ok: true }, 'alerts heartbeat ping failed');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('0b6d6f6e'); // adres strażnika (sekret) nie trafia do logu
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(runCareTick(h.ctx)).resolves.toMatchObject({ errors: [] });
  });

  it('bez ALERTS_HEARTBEAT_URL nic nie jest wysyłane; orchestrator w produkcji ostrzega przy starcie', async () => {
    h = await createHarness();
    const fetch = vi.spyOn(globalThis, 'fetch');
    await runCareTick(h.ctx);
    expect(fetch).not.toHaveBeenCalled();
    expect(heartbeatStartupWarning({ env: 'production', alertsHeartbeatUrl: null })).toMatch(/^ALERTS_HEARTBEAT_URL is empty/);
    expect(heartbeatStartupWarning({ env: 'production', alertsHeartbeatUrl: HB })).toBeNull();
    expect(heartbeatStartupWarning({ env: 'development', alertsHeartbeatUrl: null })).toBeNull();
  });
});

describe('Zdrowie kolejki zadań w /healthz i heartbeat (AUD-119)', () => {
  it('webhook „received” starszy niż próg: zadanie queueHealth z błędem w ticku utrzymania i /healthz 503 z powodem', async () => {
    h = await createHarness({ env: { QUEUE_WEBHOOK_MAX_AGE_MINUTES: '10' } });
    expect((await runMaintenanceTick(h.ctx)).errors.filter((e) => e.startsWith('queueHealth'))).toEqual([]);
    await h.ctx.db.query(
      `INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status) VALUES ('stripe', 'evt_stuck', 'invoice.paid', '{}'::jsonb, $1, 'received')`,
      [new Date(h.clock.now().getTime() - 15 * 60_000)],
    );
    const rep = await runMaintenanceTick(h.ctx);
    expect(rep.errors.filter((e) => e.startsWith('queueHealth'))).toEqual([expect.stringContaining('stalled: webhooks')]);
    expect(latestQueueHealth()).toMatchObject({ problems: ['webhooks'] });

    const now = () => Date.now();
    const care = new Loop({ name: 'care', intervalMs: 60_000, now, run: async () => ({ errors: [] }) });
    const server = await startHealthServer(0, [care], now, '127.0.0.1', HEALTH_SERVER_LIMITS, latestQueueHealth);
    try {
      const res = await globalThis.fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/healthz`);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: 'stale', stale: [], queue: ['webhooks'] });
    } finally {
      server.close();
    }
  });
});

describe('Ślad decyzji silnika alarmów (AUD-032)', () => {
  it('niski cukier w godzinach ciszy (z wyciszeniem niskiego): powód „quiet” w logu raz, nie w każdym ticku, bez wartości glikemii', async () => {
    h = await createHarness();
    const a = await family(h, { enabled: true, start: '00:00', end: '23:59', muteLow: true });
    await setLow(h, a.instanceId);
    const info = vi.fn();
    h.ctx.log = { ...h.ctx.log, info };
    await evaluateAlerts(h.ctx, { tickId: 't1' });
    h.clock.advance(60_000);
    await setLow(h, a.instanceId);
    await evaluateAlerts(h.ctx, { tickId: 't2' });
    const held = info.mock.calls.filter(([, msg]) => msg === 'alerts: alarm held back');
    expect(held).toEqual([[{ tick: 't1', instance_id: a.instanceId, rule: 'low', reason: 'quiet' }, 'alerts: alarm held back']]);
    expect(info.mock.calls.filter(([, msg]) => msg === 'alerts: episode started')).toHaveLength(1);
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/\b65\b|\b72\b/);
  });
});
