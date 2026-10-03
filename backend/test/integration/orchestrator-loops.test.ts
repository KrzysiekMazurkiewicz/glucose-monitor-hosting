import { afterEach, describe, expect, it } from 'vitest';
import { healthCheck } from '../../src/orchestrator/scheduler.js';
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
