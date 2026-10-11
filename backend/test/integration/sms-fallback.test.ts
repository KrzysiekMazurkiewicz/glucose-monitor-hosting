import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppPushResult, AppPushSender } from '../../src/ports.js';
import { evaluateAlerts, flushAlerts, flushSmsFallbacks } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * SMS zapasowy (plan-mobile.md B11; decyzje właściciela 10.10 i 11.10.2026: aplikacja zastępuje SMS, czas oczekiwania ustawia rodzina w panelu i w aplikacji).
 * Odbiorca, którego telefon z aplikacją przyjął alarm, dostaje SMS dopiero, gdy telefon nie potwierdzi odbioru w ustawionym czasie, a nikt nie zareaguje.
 * Bez telefonu, przy nieudanym pushu albo z ustawieniem „od razu” – SMS jak dotąd.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

class FakeAppPush implements AppPushSender {
  sent: { token: string; data: Record<string, string> }[] = [];
  next: AppPushResult[] = [];
  async send(token: string, data: Record<string, string>): Promise<AppPushResult> {
    this.sent.push({ token, data });
    return this.next.shift() ?? { ok: true };
  }
}

const MIN = 60_000;
const OWNER_NUMBER = '+48600100200';

async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `sf${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  return { ...u, instanceId: r.json.instanceId as string, q };
}

/** telefon właściciela z alarmami i SMS na numer właściciela (ten sam odbiorca – przypadek „aplikacja zamiast SMS-a”) */
async function ownerWithPhoneAndSms(hh: Harness, a: { email: string; token: string }) {
  const p = (await hh.api('POST', '/v1/app/auth/login', {
    body: { email: a.email, password: 'correct horse battery', device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.4.0', label: 'moto g86 5G' } },
  })).json as { accessToken: string; deviceId: string };
  expect((await hh.api('PUT', '/v1/app/device', { token: p.accessToken, body: { pushToken: 'fcm-1', alarmsEnabled: true } })).status).toBe(200);
  const owner = (await hh.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.isOwner).id as string;
  expect((await hh.api('POST', `/v1/me/alerts/recipients/${owner}/channels`, { token: a.token, body: { kind: 'sms', address: OWNER_NUMBER } })).status).toBe(201);
  await hh.confirmChannels();
  return { phone: p, owner };
}

const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const lowRow = async (hh: Harness, instanceId: string) => (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='low' ORDER BY id DESC LIMIT 1`, [instanceId])).rows[0];
const smsRows = async (hh: Harness, alertId: string) =>
  (await hh.ctx.db.query(`SELECT status, error, due_at FROM alert_deliveries WHERE alert_id=$1 AND kind='sms' ORDER BY id`, [alertId])).rows as { status: string; error: string | null; due_at: Date | null }[];
const alarmSms = (hh: Harness) => hh.sms.sent.filter((m) => m.to === OWNER_NUMBER);

/** niski cukier (62 mg/dL, sama reguła `low` z SMS-em w domyślnych): przy 50 doszedłby też osobny epizod „bardzo niskiego” z własnym SMS-em */
async function low(hh: Harness, a: { instanceId: string }) {
  await setReadings(hh, a.instanceId, [80, 66, 62]);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  return lowRow(hh, a.instanceId);
}

describe('SMS zapasowy: telefon z aplikacją przyjął alarm', () => {
  it('bez potwierdzenia odbioru i bez reakcji: SMS po ustawionych 3 min (domyślnie), nie wcześniej; w historii „czeka”, potem „wysłany”', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    h.ctx.appPush = new FakeAppPush();
    const a = await family(h);
    await ownerWithPhoneAndSms(h, a);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.smsFallbackMin).toBe(3);

    const row = await low(h, a);
    expect(alarmSms(h)).toEqual([]);
    const [waiting] = await smsRows(h, row.id);
    expect(waiting).toMatchObject({ status: 'waiting', error: null });
    expect(new Date(waiting!.due_at!).getTime() - h.clock.now().getTime()).toBe(3 * MIN);
    // alarm doszedł na telefon: wiersz nie jest „częściowy” przez czekający SMS
    expect((await lowRow(h, a.instanceId)).status).toBe('sent');
    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: any) => x.id === String(row.id));
    expect(hist.deliveries.find((d: any) => d.channel === 'sms')).toMatchObject({ status: 'waiting', dueAt: expect.any(String) });

    h.clock.advance(2 * MIN);
    await setReadings(h, a.instanceId, [64, 63, 62]);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 0, skipped: 0, errors: [] });
    h.clock.advance(MIN);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 1, skipped: 0, errors: [] });
    expect(alarmSms(h)).toHaveLength(1);
    expect(await smsRows(h, row.id)).toEqual([expect.objectContaining({ status: 'sent', error: null })]);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_events WHERE alert_id=$1 AND action='delivered' AND channel='sms'`, [row.id])).rows[0].n).toBe(1);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 0, skipped: 0, errors: [] });
  });

  it('telefon potwierdził odbiór: SMS nie wychodzi; ktoś kliknął „Zajmuję się”: też nie; epizod minął: też nie', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const { phone } = await ownerWithPhoneAndSms(h, a);

    const first = await low(h, a);
    const msg = push.sent.find((m) => m.data.id === String(first.id) && m.data.kind === 'alarm')!;
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: msg.data.token, device: phone.deviceId } })).status).toBe(204);
    h.clock.advance(3 * MIN);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 0, skipped: 1, errors: [] });
    expect(await smsRows(h, first.id)).toEqual([expect.objectContaining({ status: 'skipped', error: 'phone_confirmed' })]);

    // kolejny epizod: bez potwierdzenia, ale „Zajmuję się” z aplikacji przed upływem czasu
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [90, 110, 130]);
    await evaluateAlerts(h.ctx);
    h.clock.advance(5 * MIN);
    const second = await low(h, a);
    expect(second.id).not.toBe(first.id);
    expect((await h.api('POST', `/v1/app/alerts/${second.id}/act`, { token: phone.accessToken, body: { action: 'ack' } })).json.reason).toBe('acked');
    h.clock.advance(3 * MIN);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 0, skipped: 1, errors: [] });
    expect(await smsRows(h, second.id)).toEqual([expect.objectContaining({ status: 'skipped', error: 'handled' })]);

    // trzeci epizod kończy się, zanim minie czas: SMS już nie ma sensu
    h.clock.advance(31 * MIN);
    await setReadings(h, a.instanceId, [90, 110, 130]);
    await evaluateAlerts(h.ctx);
    h.clock.advance(5 * MIN);
    const third = await low(h, a);
    h.clock.advance(MIN);
    await setReadings(h, a.instanceId, [90, 110, 130]);
    await evaluateAlerts(h.ctx);
    h.clock.advance(2 * MIN);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 0, skipped: 1, errors: [] });
    expect(await smsRows(h, third.id)).toEqual([expect.objectContaining({ status: 'skipped', error: 'over' })]);
    expect(alarmSms(h)).toEqual([]);
  });
});

describe('SMS od razu, jak dotąd', () => {
  it('push na telefon się nie udał: SMS od razu; odbiorca bez telefonu (tylko SMS): od razu; ustawienie „od razu” (0): od razu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await ownerWithPhoneAndSms(h, a);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'sms', address: '+48600100300' } } })).status).toBe(201);
    await h.confirmChannels();

    push.next = [{ ok: false, error: 'failed' }];
    const row = await low(h, a);
    expect(h.sms.sent.map((m) => m.to).sort()).toEqual([OWNER_NUMBER, '+48600100300']);
    expect((await smsRows(h, row.id)).map((d) => d.status)).toEqual(['sent', 'sent']);

    // ustawienie „od razu”: telefon dostał alarm, a SMS i tak wychodzi od razu
    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: a.token, body: { minutes: 0 } })).json).toEqual({ smsFallbackMin: 0 });
    h.sms.sent.length = 0;
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [90, 110, 130]);
    await evaluateAlerts(h.ctx);
    h.clock.advance(5 * MIN);
    const next = await low(h, a);
    expect(h.sms.sent.map((m) => m.to).sort()).toEqual([OWNER_NUMBER, '+48600100300']);
    expect((await smsRows(h, next.id)).every((d) => d.status === 'sent' && d.due_at === null)).toBe(true);
  });
});

describe('ustawienie (panel i aplikacja)', () => {
  it('PUT /v1/me/alerts/sms-fallback: wybór z listy (0, 2, 3, 5, 10, 15), z telefonu tylko przy dozwolonej zmianie alarmów; audyt', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    const p = (await h.api('POST', '/v1/app/auth/login', {
      body: { email: a.email, password: 'correct horse battery', device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.4.0' } },
    })).json as { accessToken: string };
    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: a.token, body: { minutes: 7 } })).status).toBe(422);
    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: p.accessToken, body: { minutes: 10 } })).json).toEqual({ smsFallbackMin: 10 });
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.smsFallbackMin).toBe(10);
    await h.api('PUT', '/v1/me/alerts/app-edit', { token: a.token, body: { enabled: false } });
    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: p.accessToken, body: { minutes: 2 } })).json.code).toBe('app_edit_disabled');
    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: a.token, body: { minutes: 2 } })).json).toEqual({ smsFallbackMin: 2 });
    const aud = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='alerts.sms_fallback' AND entity_id=$1 ORDER BY id`, [a.accountId])).rows.map((r) => r.meta);
    expect(aud).toEqual([{ minutes: 10 }, { minutes: 2 }]);
  });
});
