import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const MIN = 60_000;

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `nd${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, instanceId: r.json.instanceId as string, subdomain };
}

describe('no_data after a day without readings', () => {
  it('the alarm keeps repeating with the true age and no "alarm over" is sent while the sensor is still silent', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token });
    h.telegram.push({ chatId: '111', name: 'Mama', text: `/start ${new URL(link.json.url).searchParams.get('start')!}` });
    expect((await pollTelegram(h.ctx)).linked).toBe(1);

    // the sensor stops: Nightscout keeps what it has, nothing newer arrives (after 24 h the 24-hour window of the snapshot is empty)
    const stoppedAt = h.clock.now().getTime() - MIN;
    const get = h.nightscout.get.bind(h.nightscout);
    h.nightscout.get = async (i, path) => {
      const out = await get(i, path);
      return path.startsWith('/api/v1/entries') && Array.isArray(out) ? out.filter((e: Record<string, unknown>) => Number(e.date) <= stoppedAt) : out;
    };
    for (let m = 60; m <= 26 * 60; m += 60) {
      h.clock.advance(60 * MIN);
      await pollGlucose(h.ctx);
      await evaluateAlerts(h.ctx);
      await flushAlerts(h.ctx);
    }
    const snap = (await h.ctx.db.query('SELECT data FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0].data;
    expect(snap.readings).toEqual([]); // the case: the snapshot no longer has any reading
    const log = (await h.ctx.db.query(`SELECT rule, of_rule, value, at FROM alert_log WHERE instance_id=$1 AND (rule='no_data' OR of_rule='no_data') ORDER BY id`, [a.instanceId])).rows as { rule: string; value: number | null; at: Date }[];
    expect(log.filter((x) => x.rule === 'resolved')).toEqual([]);
    const last = log.at(-1)!;
    expect(last.rule).toBe('no_data');
    expect(last.at.getTime() - stoppedAt).toBeGreaterThan(25 * 60 * MIN); // still repeating after the 24-hour window emptied
    expect(last.value).toBeGreaterThanOrEqual(25 * 60); // the age counts from the last reading, not from the window
    expect((await h.ctx.db.query(`SELECT 1 FROM alert_state WHERE instance_id=$1 AND rule='no_data'`, [a.instanceId])).rowCount).toBe(1);
  }, 120_000);
});
