import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `fm${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, instanceId: r.json.instanceId as string, subdomain };
}

describe('an entry whose `date` has a fraction of a millisecond does not stop the glucose snapshot (and the alarms behind it)', () => {
  it('the readings are archived, the snapshot is written and urgent_low is evaluated', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    // an uploader that sends `date` with a fraction (Nightscout stores it as sent); the archive INSERT casts the times to bigint
    const get = h.nightscout.get.bind(h.nightscout);
    h.nightscout.get = async (i, path) => {
      const out = await get(i, path);
      return path.startsWith('/api/v1/entries') && Array.isArray(out) ? out.map((e: Record<string, unknown>) => ({ ...e, date: Number(e.date) + 0.5 })) : out;
    };
    h.nightscout.curves.set(a.subdomain, () => 50);
    h.clock.advance(5 * 60_000);

    const r = await pollGlucose(h.ctx);
    expect(r).toEqual({ polled: 1, failed: 0 });
    const snap = (await h.ctx.db.query('SELECT data, error FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(snap.error).toBeNull();
    expect(snap.data.readings.at(-1)[1]).toBe(50);
    expect(Number.isInteger(snap.data.readings.at(-1)[0])).toBe(true);
    const archived = (await h.ctx.db.query('SELECT count(*)::int AS n FROM glucose_readings WHERE instance_id=$1 AND mgdl=50', [a.instanceId])).rows[0].n;
    expect(archived).toBeGreaterThan(0);

    await evaluateAlerts(h.ctx);
    const rules = (await h.ctx.db.query('SELECT rule FROM alert_log WHERE instance_id=$1', [a.instanceId])).rows.map((x: { rule: string }) => x.rule);
    expect(rules).toContain('urgent_low');
    expect(rules).not.toContain('no_data');
  });
});
