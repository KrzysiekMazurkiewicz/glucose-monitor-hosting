import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-002: odczyt z datą w przyszłości (zły zegar telefonu, błąd strefy w nightscout-connect) zostaje w migawce jako ostatni (glucose-incremental.test.ts),
 * ale alarmy liczą się bez niego: niski wychodzi z prawdziwą wartością, „brak danych” liczy wiek od ostatniego prawdziwego odczytu, a log mówi o tym raz na godzinę.
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const MIN = 60_000;
async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `fu${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const subscriptionId = r.json.subscriptionId as string;
  const instanceId = r.json.instanceId as string;
  const off = ['loop_stale', 'sensor_ending', 'phone_battery'].map((rule) => ({ rule, enabled: false, telegram: true, email: false }));
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: off } })).status).toBe(200);
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId: '111', name: 'Kamil', text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return { instanceId };
}
/** migawka: prawdziwe odczyty co 5 min kończące się `agoMin` temu + odczyty „z przyszłości” [za ile minut, wartość] */
const snapshot = (hh: Harness, instanceId: string, values: number[], agoMin: number, future: [number, number][]) => {
  const now = hh.clock.now().getTime();
  const readings = [
    ...values.map((v, i) => [now - agoMin * MIN - (values.length - 1 - i) * 5 * MIN, v, 'Flat']),
    ...future.map(([inMin, v]) => [now + inMin * MIN, v, 'Flat']),
  ];
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const ruleLog = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id`, [instanceId, rule])).rows;

describe('Alarmy: odczyty z przyszłości (AUD-002)', () => {
  it('odczyt 140 „za 2 h” na końcu migawki: niski alarm wychodzi z prawdziwą wartością; log raz na godzinę, bez wartości glikemii', async () => {
    h = await createHarness();
    const f = await family(h);
    const warn = vi.fn();
    h.ctx.log = { ...h.ctx.log, warn };
    await snapshot(h, f.instanceId, [72, 66, 60], 3, [[120, 140]]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(await ruleLog(h, f.instanceId, 'low')).toEqual([expect.objectContaining({ value: 60, status: 'sent' })]);
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('60 mg/dL'))).toBe(true);
    const futureWarns = () => warn.mock.calls.filter(([, msg]) => String(msg).includes('future'));
    expect(futureWarns()).toEqual([[{ instance_id: f.instanceId, future_readings: 1 }, 'alerts: readings dated in the future ignored']]);

    h.clock.advance(10 * MIN);
    await snapshot(h, f.instanceId, [66, 60, 58], 3, [[110, 140]]);
    await evaluateAlerts(h.ctx);
    expect(futureWarns()).toHaveLength(1);
    h.clock.advance(55 * MIN);
    await snapshot(h, f.instanceId, [66, 60, 58], 3, [[55, 140]]);
    await evaluateAlerts(h.ctx);
    expect(futureWarns()).toHaveLength(2);
  });

  it('w migawce tylko odczyt z przyszłości: „brak danych” liczony od ostatniego prawdziwego odczytu w archiwum', async () => {
    h = await createHarness();
    const f = await family(h);
    const now = h.clock.now().getTime();
    await snapshot(h, f.instanceId, [], 0, [[120, 140]]);
    // archiwum ma i prawdziwy odczyt sprzed 40 min, i ten „z przyszłości” (archiveReadings zapisuje go jak każdy inny)
    await h.ctx.db.query('DELETE FROM glucose_readings WHERE instance_id=$1', [f.instanceId]);
    await h.ctx.db.query(`INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1,$2,110),($1,$3,140)`, [f.instanceId, new Date(now - 40 * MIN), new Date(now + 120 * MIN)]);
    await evaluateAlerts(h.ctx);
    expect(await ruleLog(h, f.instanceId, 'no_data')).toEqual([expect.objectContaining({ value: 40, status: 'queued' })]);
  });
});
