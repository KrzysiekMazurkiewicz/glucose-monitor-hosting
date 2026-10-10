// Wzorzec maszyny epizodów (ml/PLAN.md 9, test 3): prawdziwe evaluateAlerts i flushAlerts backendu, tik co 60 s, migawka
// z odczytami znanymi w danej chwili. Uruchamia ml/tests/golden/generate.sh przez vitest backendu (--dir, --globals).
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../../../../backend/src/services/alerts.js';
import { pollGlucose } from '../../../../../backend/src/services/glucose.js';
import { createHarness } from '../../../../../backend/test/helpers/harness.js';

const MIN = 60_000;
const scen = JSON.parse(readFileSync(process.env.GOLDEN_SCENARIOS!, 'utf8'));

it('maszyna epizodów alarmów: wzorzec dla portu w Pythonie', async () => {
  const out: unknown[] = [];
  for (const c of scen.machine) {
    const h = await createHarness({ start: new Date(c.start).toISOString() });
    try {
      const u = await h.signup();
      const r = await h.api('POST', '/v1/checkout', {
        token: u.token, headers: { 'idempotency-key': randomUUID() },
        body: { planId: 'trial-14d', subdomain: `gl${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
      });
      expect(r.status).toBe(202);
      await h.queue.drain();
      await pollGlucose(h.ctx);
      const { subscriptionId, instanceId } = r.json as { subscriptionId: string; instanceId: string };
      const all = ['no_data', 'urgent_low', 'low', 'high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery'];
      const rules = all.map((rule) => (rule in c.rules
        ? { rule, enabled: true, threshold: c.rules[rule], telegram: true, email: false }
        : { rule, enabled: false, telegram: true, email: false }));
      const put = await h.api('PUT', `/v1/me/alerts?subscriptionId=${subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules } });
      expect(put.status).toBe(200);
      const code = new URL((await h.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
      h.telegram.push({ chatId: '111', name: 'Test', text: `/start ${code}` });
      expect((await pollTelegram(h.ctx)).linked).toBe(1);
      const t0 = h.clock.now().getTime();
      if (t0 > c.start) throw new Error('zegar harnessu poszedł do przodu przed scenariuszem');
      h.clock.advance(c.start - t0);
      for (let now = c.start; now <= c.end; now += MIN) {
        if (now > c.start) h.clock.advance(MIN);
        // migawka: odczyty znane do teraz, okno 24 h, ten sam czas raz (zostaje później wstawiony)
        const vis = (c.readings as [number, number, number][]).filter(([t, , k]) => k <= now && t >= now - 24 * 60 * MIN)
          .sort((x, y) => x[0] - y[0] || x[2] - y[2]);
        const byTime = new Map<number, [number, number, string]>();
        for (const [t, v] of vis) byTime.set(t, [t, Math.round(v), 'Flat']);
        await h.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify([...byTime.values()])]);
        await evaluateAlerts(h.ctx);
        await flushAlerts(h.ctx);
      }
      const log = (await h.ctx.db.query(`SELECT rule, of_rule, at, value FROM alert_log WHERE instance_id=$1 AND rule <> 'test' ORDER BY at, id`, [instanceId])).rows
        .map((x: { rule: string; of_rule: string | null; at: Date; value: number | null }) => [x.rule, x.of_rule, new Date(x.at).getTime(), x.value]);
      out.push({ name: c.name, log });
    } finally {
      await h.close();
    }
  }
  writeFileSync(process.env.GOLDEN_OUT!, JSON.stringify(out) + '\n');
}, 900_000);
