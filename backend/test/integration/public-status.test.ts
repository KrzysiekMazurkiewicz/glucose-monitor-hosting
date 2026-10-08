import { afterEach, describe, expect, it } from 'vitest';
import { createLoops } from '../../src/orchestrator/loops.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** heartbeat pętli: skończona `agoMs` temu (zegar harnessu), świeża przez `staleMs` */
const beat = (hh: Harness, loop: string, agoMs: number, failed: string[] = [], staleMs = 180_000) => {
  const at = new Date(hh.clock.now().getTime() - agoMs);
  return hh.ctx.db.query(
    `INSERT INTO orchestrator_heartbeats(host_id, loop, interval_ms, stale_after_ms, started_at, finished_at, duration_ms, failed_tasks, updated_at)
     VALUES ($1,$2,60000,$3,$4,$4,120,$5,$4)
     ON CONFLICT (host_id, loop) DO UPDATE SET finished_at=EXCLUDED.finished_at, stale_after_ms=EXCLUDED.stale_after_ms, failed_tasks=EXCLUDED.failed_tasks, updated_at=EXCLUDED.updated_at`,
    [hh.config.hostId, loop, staleMs, at, failed],
  );
};

async function instances(hh: Harness, healthy: number, broken: number) {
  const acc = (await hh.ctx.db.query(`INSERT INTO accounts(email) VALUES ('status-${Math.random().toString(36).slice(2)}@example.test') RETURNING id`)).rows[0].id;
  for (let i = 0; i < healthy + broken; i++) {
    const sub = (await hh.ctx.db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [acc])).rows[0].id;
    await hh.ctx.db.query(
      `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status, health_ok) VALUES ($1,$2,$3,'x',192,$4,'running',$5)`,
      [acc, sub, `st${Math.random().toString(36).slice(2, 8)}${i}`, hh.config.hostId, i >= healthy ? false : true],
    );
  }
}

const status = async (hh: Harness) => {
  const r = await hh.api('GET', '/v1/status');
  expect(r.status).toBe(200);
  return r.json;
};
const comp = (s: any) => Object.fromEntries((s.components as { code: string; state: string }[]).map((c) => [c.code, c.state]));

describe('GET /v1/status: stan z heartbeatów orchestratora i sond instancji', () => {
  it('bez orchestratora (brak heartbeatów): działa, tylko web i instancje; publiczny cache 30 s, bez danych klientów', async () => {
    h = await createHarness();
    await instances(h, 1, 0);
    const r = await h.api('GET', '/v1/status');
    expect(r.headers['cache-control']).toBe('public, max-age=30');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.json).toMatchObject({ status: 'operational', beta: true, instances: { online: 1, offline: 0 }, components: [{ code: 'web', state: 'operational' }, { code: 'instances', state: 'operational' }] });
    expect(r.json.checkedAt).toBe(h.clock.now().toISOString());
    expect(Object.keys(r.json).sort()).toEqual(['beta', 'capacity', 'checkedAt', 'components', 'instances', 'status']);
    expect(JSON.stringify(r.json)).not.toMatch(/@|example\.test|st[a-z0-9]{6}\d/);
  });

  it('pętle orchestratora świeże ⇒ alarmy i tło działają; heartbeat z prawdziwych pętli', async () => {
    h = await createHarness();
    for (const l of createLoops(h.ctx, { maintenanceMs: 60_000, careMs: 60_000, telegramTimeoutSec: 25, healthPort: 0, healthHost: '127.0.0.1' })) await l.runOnce();
    const s = await status(h);
    expect(s.status).toBe('operational');
    expect(comp(s)).toEqual({ web: 'operational', instances: 'operational', alerts: 'operational', background: 'operational' });
  });

  it('pętla opieki stoi ⇒ alarmy: awaria, całość: pogorszenie; stoi cały orchestrator ⇒ awaria', async () => {
    h = await createHarness();
    await beat(h, 'maintenance', 10_000);
    await beat(h, 'care', 181_000);
    let s = await status(h);
    expect(comp(s)).toMatchObject({ alerts: 'outage', background: 'operational' });
    expect(s.status).toBe('degraded');
    await beat(h, 'maintenance', 200_000);
    s = await status(h);
    expect(comp(s)).toMatchObject({ alerts: 'outage', background: 'outage' });
    expect(s.status).toBe('outage');
    // orchestrator wrócił
    await beat(h, 'maintenance', 0);
    await beat(h, 'care', 0);
    expect((await status(h)).status).toBe('operational');
  });

  it('zadanie z błędem ⇒ pogorszenie (dla opieki tylko glukoza i alarmy)', async () => {
    h = await createHarness();
    await beat(h, 'maintenance', 0, ['outbox']);
    await beat(h, 'care', 0, ['journalSync']);
    const s = await status(h);
    expect(comp(s)).toMatchObject({ alerts: 'operational', background: 'degraded' });
    expect(s.status).toBe('degraded');
    await beat(h, 'maintenance', 0);
    await beat(h, 'care', 0, ['alerts']);
    expect(comp(await status(h))).toMatchObject({ alerts: 'degraded', background: 'operational' });
  });

  it('ocena i wysyłka alarmów jako osobne zadania (AUD-014): błąd każdego z nich ⇒ alarmy pogorszone', async () => {
    h = await createHarness();
    await beat(h, 'maintenance', 0);
    for (const task of ['alertsEvaluate', 'alertsFlush']) {
      await beat(h, 'care', 0, [task]);
      expect(comp(await status(h))).toMatchObject({ alerts: 'degraded', background: 'operational' });
    }
  });

  it('proces API (klient bota tylko w orchestratorze), TELEGRAM_BOT_TOKEN ustawiony: bot stoi albo z błędem ⇒ alarmy pogorszone', async () => {
    h = await createHarness({ env: { TELEGRAM_BOT_TOKEN: `123456789:${'A'.repeat(35)}` } });
    h.ctx.telegram = undefined;
    await beat(h, 'maintenance', 0);
    await beat(h, 'care', 0);
    await beat(h, 'telegram', 500_000, [], 120_000);
    const s = await status(h);
    expect(comp(s)).toMatchObject({ alerts: 'degraded', background: 'operational' });
    expect(s.status).toBe('degraded');
    await beat(h, 'telegram', 0, ['telegram'], 120_000);
    expect(comp(await status(h))).toMatchObject({ alerts: 'degraded' });
    await beat(h, 'telegram', 0, [], 120_000);
    expect((await status(h)).status).toBe('operational');
  });

  it('bez TELEGRAM_BOT_TOKEN stary heartbeat Telegrama nie psuje statusu', async () => {
    h = await createHarness();
    await beat(h, 'maintenance', 0);
    await beat(h, 'care', 0);
    await beat(h, 'telegram', 500_000, [], 120_000);
    const s = await status(h);
    expect(comp(s)).toMatchObject({ alerts: 'operational' });
    expect(s.status).toBe('operational');
  });

  it('instancje: jedna niedziałająca nie psuje statusu; od 20% (min. 2) pogorszenie, od 50% awaria', async () => {
    h = await createHarness();
    await instances(h, 0, 1);
    expect(comp(await status(h)).instances).toBe('operational');
    await instances(h, 7, 1); // 2 z 9
    let s = await status(h);
    expect(s.instances).toEqual({ online: 7, offline: 2 });
    expect(comp(s).instances).toBe('degraded');
    expect(s.status).toBe('degraded');
    await instances(h, 0, 8); // 10 z 17
    s = await status(h);
    expect(comp(s).instances).toBe('outage');
    expect(s.status).toBe('outage');
  });
});
