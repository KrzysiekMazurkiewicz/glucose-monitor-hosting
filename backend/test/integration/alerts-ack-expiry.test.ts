import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { twilioSignature } from '../../src/infra/twilio.js';
import { actionToken } from '../../src/services/alert-channels.js';
import { actWithToken, evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { CHANNELS_ENV, createHarness, TEST_TWILIO_TOKEN, type Harness } from '../helpers/harness.js';

/*
 * AUD-007 („Zajmuję się” wygasa, gdy warunek trwa), AUD-065 (klik pod alarmem poprzedniego epizodu nie wycisza bieżącego),
 * AUD-066 (zmiana kanału reguły nie kasuje trwającego epizodu; zmiana progu – tak).
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const MIN = 60_000;
async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `ak${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  for (const [chatId, name] of [['111', 'Kamil'], ['222', 'Ola']]) {
    const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token });
    hh.telegram.push({ chatId: chatId!, name: name!, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    await pollTelegram(hh.ctx);
  }
  return { ...u, instanceId: r.json.instanceId as string, q };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;
const stateOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_state WHERE instance_id=$1 AND rule=$2', [instanceId, rule])).rows[0];
const press = async (hh: Harness, chatId: string, name: string, data: string) => {
  const id = `cb${randomUUID().slice(0, 6)}`;
  hh.telegram.push({ chatId, name, callback: { id, data } });
  await pollTelegram(hh.ctx);
  return hh.telegram.answers.find((x) => x.id === id)?.text;
};
const tick = async (hh: Harness) => { await evaluateAlerts(hh.ctx); await flushAlerts(hh.ctx); };
/** tylko „bardzo niski” (52 mg/dL to też „niski”), żeby liczyć wiadomości jednego alarmu */
const onlyUrgent = (hh: Harness, a: { token: string; q: string }) => hh.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] } });

describe('„Zajmuję się” z terminem ważności (AUD-007)', () => {
  it('urgent_low potwierdzony, 31 min później warunek trwa → ponowienie do wszystkich; przycisk i potwierdzenie mówią o 30 min', async () => {
    h = await createHarness();
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    let log = await logOf(h, a.instanceId, 'urgent_low');
    expect(log).toHaveLength(1);
    const msg = h.telegram.sent.find((m) => m.chatId === '111' && m.buttons.some((b) => b.data === `a:${log[0].id}`))!;
    expect(msg.buttons[0]!.text).toBe('✋ Zajmuję się (30 min)');
    expect(await press(h, '111', 'Kamil', `a:${log[0].id}`)).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.');
    // 29 min: potwierdzenie ważne – bez ponowienia (rytm 15 min minął)
    h.clock.advance(29 * MIN);
    await setReadings(h, a.instanceId, [52, 51, 50, 49]);
    await tick(h);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(1);
    // 31 min: ważność minęła, cukier dalej bardzo niski → ponowienie do wszystkich
    h.clock.advance(2 * MIN);
    await setReadings(h, a.instanceId, [52, 51, 50, 49]);
    await tick(h);
    log = await logOf(h, a.instanceId, 'urgent_low');
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ only_recipient: null, status: 'sent' });
    expect(h.telegram.sent.filter((m) => m.chatId === '222' && m.text.includes('bardzo niski'))).toHaveLength(2);
    // potwierdzenie zostaje w historii; po wygaśnięciu można potwierdzić znowu
    expect(log[0]).toMatchObject({ acked_by: 'Kamil' });
    expect(await press(h, '222', 'Ola', `a:${log[1].id}`)).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.');
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: 'Ola', acked_at: h.clock.now() });
  });

  it('potwierdzenie dyżurnej, po ważności → eskalacja do wszystkich', async () => {
    h = await createHarness(); // czwartek 11:00 w Warszawie – dyżur dzienny
    const a = await family(h);
    const rec = (await h.api('GET', '/v1/me/shifts', { token: a.token })).json.recipients.map((r: { id: string }) => r.id);
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, week: Array.from({ length: 7 }, () => ({ day: rec[0], night: rec[1] })) } })).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await tick(h);
    const first = (await logOf(h, a.instanceId, 'low'))[0];
    expect(first).toMatchObject({ only_recipient: rec[0] });
    expect(await press(h, '111', 'Kamil', `a:${first.id}`)).toBe('Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 60 min.');
    h.clock.advance(59 * MIN);
    await setReadings(h, a.instanceId, [72, 65, 64, 63]);
    await tick(h);
    expect((await logOf(h, a.instanceId, 'low')).filter((r) => r.escalated)).toHaveLength(0);
    h.clock.advance(2 * MIN);
    await setReadings(h, a.instanceId, [72, 65, 64, 63]);
    await tick(h);
    const esc = (await logOf(h, a.instanceId, 'low')).filter((r) => r.escalated);
    expect(esc).toHaveLength(1);
    expect(esc[0]).toMatchObject({ only_recipient: null, status: 'sent' });
    expect(h.telegram.sent.filter((m) => m.chatId === '222' && m.text.includes('63 mg/dL'))).toHaveLength(1);
  });
});

describe('Akcje tylko dla bieżącego epizodu (AUD-065)', () => {
  it('ack pod alarmem z poprzedniego epizodu → „Ten alarm już minął”, bieżący dalej się ponawia; drzemka i link z e-maila / push tak samo', async () => {
    h = await createHarness();
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const old = (await logOf(h, a.instanceId, 'urgent_low'))[0];
    // epizod A mija sam, po godzinie nowy epizod B
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    h.clock.advance(60 * MIN);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const current = (await logOf(h, a.instanceId, 'urgent_low')).at(-1);
    expect(current.id).not.toBe(old.id);
    expect(await press(h, '111', 'Kamil', `a:${old.id}`)).toBe('Ten alarm już minął.');
    expect(await press(h, '111', 'Kamil', `s:${old.id}`)).toBe('Ten alarm już minął.');
    const ch = (await h.ctx.db.query(`SELECT c.id FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE r.name='Ola' AND c.kind='telegram'`)).rows[0].id as string;
    expect(await actWithToken(h.ctx, { token: actionToken(h.config.jwtSecret, old.id, ch, h.clock.now()), action: 'ack' })).toEqual({ ok: false, reason: 'over', message: 'Ten alarm już minął.' });
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null, snooze_until: null });
    // B nikt nie potwierdził: ponowienie po 15 min
    h.clock.advance(16 * MIN);
    await setReadings(h, a.instanceId, [52, 51, 50, 49]);
    await tick(h);
    expect((await logOf(h, a.instanceId, 'urgent_low')).filter((r) => r.id !== old.id)).toHaveLength(2);
  });

  it('SMS „1” do alarmu z poprzedniego epizodu: odpowiedź „Ten alarm już minął” w treści odpowiedzi webhooka', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    await onlyUrgent(h, a);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await h.confirmChannels();
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    expect(h.sms.sent.map((s) => s.to)).toEqual(['+48600100200']);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await tick(h);
    // nowy epizod bez SMS (kanał wyłączony w regule) – ostatni SMS-owy alarm Babci to ten z poprzedniego epizodu
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: false, sms: false }] } });
    h.clock.advance(30 * MIN);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const params = { MessageSid: 'SM-old-1', From: '+48600100200', Body: '1' };
    const res = await h.app.inject({
      method: 'POST', url: '/v1/webhooks/twilio/sms', payload: new URLSearchParams(params).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', params) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response><Message>GlucareHub: Ten alarm już minął.</Message></Response>');
    expect((await h.ctx.db.query('SELECT handled FROM sms_inbound WHERE provider_ref=$1', ['SM-old-1'])).rows[0].handled).toBe('ack:rejected:over');
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null });
  });
});

describe('Zmiana reguły w trakcie epizodu (AUD-066)', () => {
  it('zmiana kanału reguły w trakcie epizodu → acked_by zostaje, brak nowego alarmu do wszystkich', async () => {
    h = await createHarness();
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const first = (await logOf(h, a.instanceId, 'urgent_low'))[0];
    await press(h, '111', 'Kamil', `a:${first.id}`);
    const since = (await stateOf(h, a.instanceId, 'urgent_low')).since;
    // mama wyłącza e-mail dla bardzo niskiego (sam kanał, próg bez zmian)
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: false, sms: false }] } })).status).toBe(200);
    h.clock.advance(MIN);
    await setReadings(h, a.instanceId, [55, 52, 51, 50]);
    await tick(h);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(1);
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: 'Kamil', since });
  });

  it('zmiana progu → epizod od nowa', async () => {
    h = await createHarness();
    const a = await family(h);
    await onlyUrgent(h, a);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await tick(h);
    const first = (await logOf(h, a.instanceId, 'urgent_low'))[0];
    await press(h, '111', 'Kamil', `a:${first.id}`);
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, threshold: 60, telegram: true, email: false }] } })).status).toBe(200);
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toBeUndefined();
    h.clock.advance(MIN);
    await setReadings(h, a.instanceId, [55, 52, 51, 50]);
    await tick(h);
    const log = await logOf(h, a.instanceId, 'urgent_low');
    expect(log).toHaveLength(2);
    expect(await stateOf(h, a.instanceId, 'urgent_low')).toMatchObject({ acked_by: null });
  });
});
