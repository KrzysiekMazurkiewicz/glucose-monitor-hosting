import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { runCareTick } from '../../src/orchestrator/scheduler.js';
import { pollTelegram } from '../../src/services/alerts.js';
import { checkStaleSources } from '../../src/services/data-sources.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { enqueueEmail } from '../../src/services/outbox.js';
import { sendNightReports } from '../../src/services/shifts.js';
import { createHarness, payRecurring, placeOrder, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * AUD-016, AUD-071, AUD-046: ocena i wysyłka alarmów w ticku opieki nie czekają na sondy chmur CGM, wysyłkę zwykłych maili ani raporty z nocy.
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const MIN = 60_000;
/** konto z próbną instancją i odbiorcą na Telegramie; odczyty ustawia test (Nightscout „nieosiągalny”, tick ich nie nadpisuje) */
async function family(hh: Harness, chatId: string) {
  const u = await hh.signup();
  const subdomain = `ct${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  hh.nightscout.failing.add(subdomain);
  const subscriptionId = r.json.subscriptionId as string;
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId, name: 'Kamil', text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return { ...u, subscriptionId, instanceId: r.json.instanceId as string, subdomain };
}
const setReadings = (hh: Harness, instanceId: string, values: number[], agoMin = 1) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - agoMin * MIN - (values.length - 1 - i) * 5 * MIN, v, 'Flat']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
/** osoba z LibreLinkUp, z której od dawna nic nie przyszło (kandydat do sondy chmury) */
async function silentLinkup(hh: Harness, username: string): Promise<OrderResult> {
  const o = await placeOrder(hh);
  await payRecurring(hh, o);
  await hh.queue.drain();
  const put = await hh.api('PUT', `/v1/me/data-source?subscriptionId=${o.subscriptionId}`, { token: o.token, body: { kind: 'linkup', region: 'EU', username, password: 'good-password' } });
  expect(put.status).toBe(200);
  await hh.queue.drain();
  hh.nightscout.failing.add(o.subdomain); // chmura milczy: Nightscout tej osoby nie dostaje odczytów
  return o;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Pętla opieki: alarmy przed resztą (AUD-016, AUD-071)', () => {
  it('wolna sonda chmury CGM nie opóźnia wysyłki alarmu w tym samym ticku', async () => {
    h = await createHarness();
    const hh = h;
    await silentLinkup(hh, 'slow-cloud@example.com');
    hh.clock.advance(40 * MIN); // źródło ucichło > 20 min, sprawdzone > 30 min temu
    const a = await family(hh, '111');
    await setReadings(hh, a.instanceId, [90, 80, 72, 65]);
    const order: string[] = [];
    const probe = hh.cgmCloud.probe.bind(hh.cgmCloud);
    hh.cgmCloud.probe = async (kind, c) => { order.push('probe'); await sleep(300); return probe(kind, c); };
    hh.telegram.onSent = (chat) => { if (chat === '111') order.push('alarm'); };
    const rep = await runCareTick(hh.ctx);
    expect(rep.alerts).toMatchObject({ queued: 1, sent: 1 });
    expect(order[0]).toBe('alarm');
    expect(order).toContain('probe');
  });

  it('w ticku opieki wychodzą tylko maile alarmów; zwykłe (np. potwierdzenie wpłaty) zostają dla pętli utrzymania', async () => {
    h = await createHarness();
    const a = await family(h, '111');
    await enqueueEmail(h.ctx.db, h.clock.now(), { to: a.email, template: 'payment_received', payload: { periodEnd: h.clock.now() }, dedupeKey: 'paid:test:1' });
    // brak danych od 40 min: alarm idzie też e-mailem na adres konta
    await setReadings(h, a.instanceId, [120], 40);
    const rep = await runCareTick(h.ctx);
    expect(rep.alerts).toMatchObject({ queued: 1 });
    const outbox = Object.fromEntries((await h.ctx.db.query(`SELECT template, status FROM email_outbox WHERE to_email=$1 AND template IN ('glucose_alert','payment_received')`, [a.email])).rows.map((r) => [r.template, r.status]));
    expect(outbox).toEqual({ glucose_alert: 'sent', payment_received: 'pending' });
  });
});

describe('Sondy chmur CGM: równolegle, z budżetem czasu, tylko instancje tego hosta (AUD-016)', () => {
  it('trzy wolne sondy idą równolegle; instancja innego hosta nie jest sondowana', async () => {
    h = await createHarness();
    const hh = h;
    for (const u of ['a', 'b', 'c']) await silentLinkup(hh, `${u}@example.com`);
    const other = await silentLinkup(hh, 'other-host@example.com');
    await hh.ctx.db.query(`INSERT INTO servers(id, data_region, status) SELECT 'host-other', data_region, 'active' FROM servers WHERE id=$1 ON CONFLICT DO NOTHING`, [hh.config.hostId]);
    await hh.ctx.db.query(`UPDATE instances SET host_id='host-other' WHERE subscription_id=$1`, [other.subscriptionId]);
    hh.clock.advance(40 * MIN);
    const probe = hh.cgmCloud.probe.bind(hh.cgmCloud);
    hh.cgmCloud.probe = async (kind, c) => { await sleep(250); return probe(kind, c); };
    hh.cgmCloud.calls.length = 0;
    const started = Date.now();
    expect(await checkStaleSources(hh.ctx)).toEqual({ checked: 3, errors: 0 });
    expect(Date.now() - started).toBeLessThan(700); // po kolei byłoby ≥ 750 ms
    expect(hh.cgmCloud.calls.map((c) => c.username).sort()).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
  });

  it('budżet czasu: po jego upływie nowe sondy nie startują (reszta w kolejnym ticku)', async () => {
    h = await createHarness();
    const hh = h;
    for (const u of ['a', 'b', 'c', 'd']) await silentLinkup(hh, `${u}@example.com`);
    hh.clock.advance(40 * MIN);
    const probe = hh.cgmCloud.probe.bind(hh.cgmCloud);
    hh.cgmCloud.probe = async (kind, c) => { await sleep(200); return probe(kind, c); };
    const r = await checkStaleSources(hh.ctx, { budgetMs: 100, concurrency: 2 });
    expect(r.checked).toBe(2);
    hh.clock.advance(MIN);
    expect((await checkStaleSources(hh.ctx, { budgetMs: 100, concurrency: 2 })).checked).toBe(2);
  });
});

describe('Raporty z nocy: limit kont i budżet czasu na tick (AUD-046)', () => {
  it('5 kont z raportem: po 2 na tick, reszta w kolejnych tickach okna; budżet 0 = jedno konto na tick', async () => {
    h = await createHarness();
    for (let i = 0; i < 5; i++) {
      const a = await family(h, `9${i}`);
      expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { nightReport: true } })).status).toBe(200);
    }
    h.clock.set(new Date('2026-01-16T06:30:00Z')); // 07:30 w Warszawie: okno raportu (dzień od 07:00)
    expect((await sendNightReports(h.ctx, { maxAccounts: 2 })).reports).toBe(2);
    expect((await sendNightReports(h.ctx, { maxAccounts: 2, budgetMs: 0 })).reports).toBe(1);
    expect((await sendNightReports(h.ctx, { maxAccounts: 2 })).reports).toBe(2);
    expect((await sendNightReports(h.ctx, { maxAccounts: 2 })).reports).toBe(0);
  });
});
