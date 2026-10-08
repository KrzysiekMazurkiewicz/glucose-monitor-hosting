import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { twilioSignature } from '../../src/infra/twilio.js';
import { generateVapidKeys, WebPushSender } from '../../src/infra/web-push.js';
import { withTx } from '../../src/db.js';
import { actWithToken, evaluateAlerts, flushAlerts, flushFollowups, handleSmsInbound, pollTelegram, sendTest } from '../../src/services/alerts.js';
import { eraseAccount, runRetention } from '../../src/services/retention.js';
import { flushOutbox } from '../../src/services/outbox.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { runCareTick } from '../../src/orchestrator/scheduler.js';
import { CHANNELS_ENV, createHarness, TEST_TWILIO_TOKEN, TEST_VAPID, type Harness } from '../helpers/harness.js';

/*
 * Kanały alarmów (P15): odbiorca = osoba z kanałami (Telegram, SMS, push, e-mail); alarm testowy i prawdziwy docierają na każdy kanał
 * jednej osoby; „1” przez SMS zatrzymuje ponowienia i wysyła „X zajmuje się” na pozostałe kanały; przycisk push i link w e-mailu
 * działają tokenem; limit SMS planu; Dyżury bez Telegrama; doręczenia w historii i na kafelku Start; locale i jednostka odbiorcy.
 * Push (po integracji z P3): urządzenia właściciela to push_subscriptions (PUT /v1/me/push-subscriptions), a kanał push odbiorcy-właściciela
 * w alert_channels je rozwija na osobne wysyłki; serwer testowy ma SMS i push tylko z `CHANNELS_ENV` (domyślny harness ich nie ma).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness, units: 'mg/dl' | 'mmol' = 'mg/dl') {
  const u = await hh.signup();
  const subdomain = `ch${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain, q };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;
const deliveriesOf = async (hh: Harness, alertId: string) => (await hh.ctx.db.query('SELECT kind, status, recipient_name, error FROM alert_deliveries WHERE alert_id=$1 ORDER BY id', [alertId])).rows as { kind: string; status: string; recipient_name: string; error: string | null }[];
// CONTRACT CHANGE (QA Q18): klucz klienta push to prawdziwy punkt P-256 (zapis sprawdza krzywą), a nie 'B'.repeat(87) / 'C'.repeat(87)
const PUSH = { endpoint: 'https://fcm.googleapis.com/fcm/send/kamil-phone', keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }, device: 'iPhone' };
const PUSH2 = { endpoint: 'https://fcm.googleapis.com/fcm/send/kamil-laptop', keys: { p256dh: generateVapidKeys().publicKey, auth: 'b'.repeat(22) }, device: 'Mac' };
const recipientsOf = async (hh: Harness, token: string) => (await hh.api('GET', '/v1/me/alerts', { token })).json.recipients as any[];
/** push to urządzenie właściciela: zapis przez PUT zakłada odbiorcę-właściciela z jednym kanałem push; test robi z niego osobę o danym imieniu */
async function ownerPush(hh: Harness, token: string, name: string, device: typeof PUSH = PUSH) {
  const put = await hh.api('PUT', '/v1/me/push-subscriptions', { token, body: device });
  expect(put.status).toBe(200);
  const owner = (await recipientsOf(hh, token)).find((r) => r.isOwner)!;
  if (owner.name !== name) expect((await hh.api('PATCH', `/v1/me/alerts/recipients/${owner.id}`, { token, body: { name } })).status).toBe(200);
  return owner.id as string;
}

async function joinTelegram(hh: Harness, token: string, chatId: string, name: string, recipientId?: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token, ...(recipientId ? { body: { recipientId } } : {}) });
  expect(link.status).toBe(200);
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
}

/** jedna osoba (Kamil) z czterema kanałami: push (urządzenie właściciela konta, więc to właściciel), SMS, e-mail i Telegram (link do istniejącej osoby) */
async function kamilEverywhere(hh: Harness, a: { token: string }) {
  const id = await ownerPush(hh, a.token, 'Kamil');
  expect((await hh.api('POST', `/v1/me/alerts/recipients/${id}/channels`, { token: a.token, body: { kind: 'sms', address: '+48 500 100 200' } })).status).toBe(201);
  expect((await hh.api('POST', `/v1/me/alerts/recipients/${id}/channels`, { token: a.token, body: { kind: 'email', address: 'Kamil@Example.test' } })).status).toBe(201);
  await joinTelegram(hh, a.token, '111', 'Kamil', id);
  await hh.confirmChannels(); // numer i adres potwierdzone (AUD-006; przepływ potwierdzenia: alert-channel-verify.test.ts)
  return id;
}

describe('Kanały alarmów: odbiorca z listą kanałów', () => {
  it('odbiorca z SMS, e-mailem, Telegramem (link do istniejącej osoby) i push; adresy zamaskowane; zły numer = 422; kanały włącz / usuń; locale i jednostka', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const g0 = await h.api('GET', '/v1/me/alerts', { token: a.token });
    expect(g0.json.channels).toMatchObject({ telegram: { available: true }, sms: { available: true, used: 0, limit: 100, exhausted: false }, push: { available: true, devices: 0 } });
    expect(g0.json.recipients).toEqual([]); // push zakłada właściciela dopiero przy pierwszym urządzeniu
    expect(g0.json.channels.push.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const id = await kamilEverywhere(h, a);
    const rec = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients;
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ id, name: 'Kamil', enabled: true, isOwner: true, locale: null, units: null });
    expect(rec[0].channels.map((c: any) => [c.kind, c.address, c.enabled])).toEqual([
      ['push', null, true], ['telegram', null, true], ['sms', '+48•••200', true], ['email', 'ka•••@example.test', true],
    ]);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.push.devices).toBe(1);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '500100200' } } })).json).toMatchObject({ status: 422, code: 'validation_error', errors: [{ field: 'address', code: 'invalid_phone' }] });
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'email', address: 'nope' } } })).json.errors[0].code).toBe('invalid_email');
    expect((await h.api('POST', `/v1/me/alerts/recipients/${id}/channels`, { token: a.token, body: { kind: 'sms', address: '+48500100200' } })).status).toBe(201);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients[0].channels).toHaveLength(4);
    const smsCh = rec[0].channels.find((c: any) => c.kind === 'sms');
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${id}/channels/${smsCh.id}`, { token: a.token, body: { enabled: false } })).json.channels.find((c: any) => c.kind === 'sms').enabled).toBe(false);
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${id}/channels/${randomUUID()}`, { token: a.token })).status).toBe(404);
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${id}/channels/${smsCh.id}`, { token: a.token })).status).toBe(204);
    const patched = await h.api('PATCH', `/v1/me/alerts/recipients/${id}`, { token: a.token, body: { locale: 'en', units: 'mmol' } });
    expect(patched.json).toMatchObject({ locale: 'en', units: 'mmol' });
    const other = await h.signup();
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${id}`, { token: other.token, body: { name: 'X' } })).status).toBe(404);
  });

  it('alarm testowy dociera na push, SMS, Telegram i e-mail do jednej osoby; doręczenia w historii; SMS bez wartości', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const id = await kamilEverywhere(h, a);
    const t = await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    expect(t.status).toBe(202);
    const [row] = await logOf(h, a.instanceId, 'test');
    expect(row).toMatchObject({ status: 'sent', sms: true, push: true, telegram: true, email: true });
    expect(row.delivered).toBe('Kamil · push, Telegram, SMS, e-mail; e-mail');
    expect(h.telegram.sent.filter((m) => m.chatId === '111' && m.text.includes('Test – tak wygląda alarm'))).toHaveLength(1);
    expect(h.sms.sent).toHaveLength(1);
    expect(h.sms.sent[0]).toMatchObject({ to: '+48500100200', from: '+48500100200' });
    expect(h.sms.sent[0]!.text).toMatch(/^GlucareHub TEST: /);
    expect(h.sms.sent[0]!.text).not.toMatch(/mg\/dL|64/);
    expect(h.push.sent).toHaveLength(1);
    expect(h.push.sent[0]!.payload).toMatchObject({ kind: 'alert', id: String(row.id), rule: 'test', actions: [{ action: 'ack' }, { action: 'snooze' }], act: 'https://api.example.test/v1/alerts/act' });
    expect(h.push.sent[0]!.payload.token).toMatch(/^v1\./);
    const mails = h.mailer.sent.filter((m) => m.template === 'glucose_alert');
    expect(mails.map((m) => m.to).sort()).toEqual([a.email, 'kamil@example.test'].sort());
    expect(String(mails.find((m) => m.to === 'kamil@example.test')!.payload.ackUrl)).toMatch(/\/#\/alerts\/act\?token=v1\./);
    expect(mails.find((m) => m.to === a.email)!.payload.ackUrl).toBeUndefined();
    const del = await deliveriesOf(h, row.id);
    expect(del.map((d) => [d.kind, d.status, d.recipient_name])).toEqual([
      ['push', 'sent', 'Kamil'], ['telegram', 'delivered', 'Kamil'], ['sms', 'sent', 'Kamil'], ['email', 'sent', 'Kamil'], ['email', 'sent', a.email],
    ]);
    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history[0];
    expect(hist.deliveries).toHaveLength(5);
    expect(hist.deliveries.find((d: any) => d.channel === 'telegram')).toMatchObject({ recipientId: id, recipient: 'Kamil', status: 'delivered' });
    expect(hist.events.filter((e: any) => e.action === 'delivered').map((e: any) => e.channel).sort()).toEqual(['email', 'email', 'push', 'sms', 'telegram']);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.sms).toMatchObject({ used: 1, limit: 100 });
  });

  it('„1” przez SMS zatrzymuje ponowienia, zapisuje ack z via=sms, wysyła „Kamil zajmuje się” na pozostałe kanały i potwierdza doręczenie; zły podpis 400; duplikat SID raz; status Twilio z ceną', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    const ola = await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } });
    await joinTelegram(h, a.token, '222', 'Ola', ola.json.id);
    await h.confirmChannels();
    // 52 mg/dL to też „niski cukier” – zostaje sam „bardzo niski”, żeby liczyć wiadomości jednego alarmu
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] } });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    expect(row.status).toBe('sent');
    expect(h.sms.sent.map((s) => s.to).sort()).toEqual(['+48500100200', '+48600100200']);
    expect(h.sms.sent[0]!.text).not.toMatch(/52/);
    const sidKamil = h.sms.sent.find((s) => s.to === '+48500100200')!.providerRef;

    const form = (p: Record<string, string>) => new URLSearchParams(p).toString();
    const post = async (params: Record<string, string>, sig?: string) => h!.app.inject({
      method: 'POST', url: '/v1/webhooks/twilio/sms', payload: form(params),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig ?? twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', params) },
    });
    const bad = await post({ MessageSid: 'SMin1', From: '+48500100200', Body: '1' }, 'bad');
    expect(bad.statusCode).toBe(400);
    expect(JSON.parse(bad.body).code).toBe('invalid_signature');
    const ok = await post({ MessageSid: 'SMin1', From: '+48500100200', Body: '1' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toContain('text/xml');
    expect((await h.ctx.db.query('SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'urgent_low'])).rows[0].acked_by).toBe('Kamil');
    expect((await logOf(h, a.instanceId, 'urgent_low'))[0]).toMatchObject({ acked_by: 'Kamil' });
    expect((await h.ctx.db.query('SELECT action, actor_name, via FROM alert_events WHERE alert_id=$1 AND action=$2', [row.id, 'ack'])).rows).toEqual([{ action: 'ack', actor_name: 'Kamil', via: 'sms' }]);
    expect((await deliveriesOf(h, row.id)).find((d) => d.kind === 'sms' && d.recipient_name === 'Kamil')!.status).toBe('confirmed');
    // kopie w Telegramie (Kamila i Oli) edytowane; Ola dostała alarm SMS-em → notka SMS-em; push Kamila dostaje notkę; nadawca nie dostaje jej SMS-em
    expect(h.telegram.edits.filter((e) => e.text.includes('Kamil zajmuje się'))).toHaveLength(2);
    expect(h.telegram.sent.filter((m) => m.text.startsWith('✋'))).toHaveLength(0); // notka na Telegramie tylko do czatów bez kopii (atrapa edytuje kopie w miejscu)
    expect(h.sms.sent.filter((s) => s.to === '+48600100200').map((s) => s.text)).toEqual([expect.not.stringContaining('zajmuje'), expect.stringContaining('Kamil zajmuje się')]);
    expect(h.sms.sent.filter((s) => s.to === '+48500100200')).toHaveLength(1);
    expect(h.push.sent.filter((p) => p.payload.kind === 'note').map((p) => p.payload.title)).toEqual([expect.stringContaining('Kamil zajmuje się')]);
    const dupe = await post({ MessageSid: 'SMin1', From: '+48500100200', Body: '1' });
    expect(dupe.statusCode).toBe(200);
    expect((await h.ctx.db.query('SELECT handled FROM sms_inbound WHERE provider_ref=$1', ['SMin1'])).rows[0].handled).toBe('ack:ok:acked');
    h.clock.advance(16 * 60_000);
    await setReadings(h, a.instanceId, [52, 51, 50, 49]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(1);
    const stParams = { MessageSid: sidKamil, MessageStatus: 'delivered', Price: '-0.0450', PriceUnit: 'USD' };
    const stRes = await h.app.inject({ method: 'POST', url: '/v1/webhooks/twilio/status', payload: form(stParams), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/status', stParams) } });
    expect(stRes.statusCode).toBe(204);
    const cost = (await h.ctx.db.query('SELECT status, cost_micros, cost_currency FROM alert_deliveries WHERE provider_ref=$1', [sidKamil])).rows[0];
    expect({ ...cost, cost_micros: Number(cost.cost_micros) }).toEqual({ status: 'confirmed', cost_micros: 45000, cost_currency: 'USD' }); // potwierdzone zostaje potwierdzone, cena dopisana
  });

  it('odpowiedzi SMS: „2” drzemka, „3” cofnij, „STOP” wyłącza numer; obcy numer, zwykły tekst i odpowiedź po 12 h nic nie zmieniają; zły albo brak podpisu statusu 400; token akcji wygasa po 48 h', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] } });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    const KAMIL = '+48500100200';
    expect(h.sms.sent.map((s) => s.to)).toEqual([KAMIL]);
    const token = h.push.sent.find((p) => p.payload.id === String(row.id))!.payload.token as string;
    const state = async () => (await h!.ctx.db.query('SELECT acked_by, snooze_until FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'urgent_low'])).rows[0] as { acked_by: string | null; snooze_until: Date | null };
    const sms = async (sid: string, from: string, body: string) => {
      const params = { MessageSid: sid, From: from, Body: body };
      const res = await h!.app.inject({
        method: 'POST', url: '/v1/webhooks/twilio/sms', payload: new URLSearchParams(params).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', params) },
      });
      expect(res.statusCode).toBe(200);
      return (await h!.ctx.db.query('SELECT handled FROM sms_inbound WHERE provider_ref=$1', [sid])).rows[0].handled as string;
    };

    expect(await sms('SM-two', KAMIL, ' 2 ')).toBe('snooze:ok:snoozed'); // spaces around the digit are fine
    expect((await state()).snooze_until).not.toBeNull();
    expect(await sms('SM-three', KAMIL, '3')).toBe('undo:ok:undone');
    expect((await state()).snooze_until).toBeNull();
    expect(await sms('SM-three-again', KAMIL, '3')).toBe('undo:rejected:already');
    expect(await sms('SM-text', KAMIL, 'dziękuję')).toBe('ignored');
    expect(await sms('SM-stranger', '+48999000111', '1')).toBe('unknown_number');
    expect((await state()).acked_by).toBeNull(); // neither free text nor a number that is nobody's recipient acknowledged anything
    expect((await h.ctx.db.query('SELECT action, via FROM alert_events WHERE alert_id=$1 AND action <> $2 ORDER BY id', [row.id, 'delivered'])).rows).toEqual([{ action: 'snooze', via: 'sms' }, { action: 'undo', via: 'sms' }]);

    expect(await sms('SM-stop', KAMIL, 'STOP')).toBe('stopped');
    expect((await h.ctx.db.query(`SELECT enabled FROM alert_channels WHERE kind='sms' AND address=$1`, [KAMIL])).rows).toEqual([{ enabled: false }]);
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    expect(h.sms.sent).toHaveLength(1); // the test alarm skips the number that said STOP

    h.clock.advance(13 * 3_600_000); // the reply window is 12 h from the last SMS alarm to that number (the login session is gone by now, the webhooks and tokens need none)
    expect(await sms('SM-late', KAMIL, '1')).toBe('no_recent_alert');
    expect((await state()).acked_by).toBeNull();

    const status = (headers: Record<string, string>) => h!.app.inject({ method: 'POST', url: '/v1/webhooks/twilio/status', payload: 'MessageSid=SMx&MessageStatus=failed', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });
    expect((await status({ 'x-twilio-signature': 'bad' })).statusCode).toBe(400);
    expect((await status({})).statusCode).toBe(400);

    // the action token carried by the push button and the e-mail link is valid 48 h from the alarm: 13 h in it still works, at 49 h it does not
    expect((await h.api('POST', '/v1/alerts/act', { body: { token, action: 'snooze' } })).json).toMatchObject({ ok: true, reason: 'snoozed' });
    h.clock.advance(36 * 3_600_000);
    expect((await h.api('POST', '/v1/alerts/act', { body: { token, action: 'ack' } })).json).toMatchObject({ status: 401, code: 'invalid_token' });
    expect((await state()).acked_by).toBeNull();
  });

  it('przycisk push i link w e-mailu: POST /v1/alerts/act z tokenem – drzemka i „Zajmuję się” z via=push, „Cofnij” z via=email; zły token 401; drugi raz „already”', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: true, telegram: true, email: true }] } });
    await setReadings(h, a.instanceId, [120, 100, 80, 66]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');
    const token = h.push.sent.find((p) => p.payload.id === String(row.id))!.payload.token as string;
    const act = (body: unknown) => h!.api('POST', '/v1/alerts/act', { body });
    expect((await act({ token: 'v1.1.x.1.yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy', action: 'ack' })).json).toMatchObject({ status: 401, code: 'invalid_token' });
    expect((await act({ token, action: 'snooze' })).json).toEqual({ ok: true, reason: 'snoozed', message: 'Drzemka 15 min.' });
    expect((await h.ctx.db.query('SELECT snooze_until FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'low'])).rows[0].snooze_until).not.toBeNull();
    expect((await act({ token, action: 'ack' })).json).toEqual({ ok: true, reason: 'acked', message: 'Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 60 min.' });
    expect((await act({ token, action: 'ack' })).json).toEqual({ ok: false, reason: 'already', message: 'To już zapisane' });
    expect((await h.ctx.db.query('SELECT action, via FROM alert_events WHERE alert_id=$1 AND action <> $2 ORDER BY id', [row.id, 'delivered'])).rows).toEqual([{ action: 'snooze', via: 'push' }, { action: 'ack', via: 'push' }]);
    expect((await deliveriesOf(h, row.id)).find((d) => d.kind === 'push')!.status).toBe('confirmed');
    const edit = h.telegram.edits.filter((e) => e.text.includes('Kamil zajmuje się od'));
    expect(edit).toHaveLength(1);
    expect(edit[0]!.buttons.every((b) => !b.data)).toBe(true);
    await flushOutbox(h.ctx);
    const mail = h.mailer.sent.find((m) => m.template === 'glucose_alert' && m.to === 'kamil@example.test')!;
    const emailToken = new URL(String(mail.payload.ackUrl).replace('/#/', '/')).searchParams.get('token')!;
    expect((await act({ token: emailToken, action: 'undo' })).json).toMatchObject({ ok: true, reason: 'undone' });
    expect((await h.ctx.db.query('SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'low'])).rows[0].acked_by).toBeNull();
    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: any) => x.id === String(row.id));
    expect(hist.events.filter((e: any) => e.action !== 'delivered').map((e: any) => [e.action, e.via])).toEqual([['snooze', 'push'], ['ack', 'push'], ['undo', 'email']]);
  });

  it('limit SMS planu: po wyczerpaniu SMS pominięty (skipped, sms_limit), alarm idzie kanałami bezpłatnymi; panel pokazuje exhausted', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, SMS_MONTHLY_LIMITS: 'trial=2,standard=30,plus=100' } });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    for (let i = 0; i < 3; i++) {
      await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
      h.clock.advance(61_000);
    }
    expect(h.sms.sent).toHaveLength(2);
    const rows = await logOf(h, a.instanceId, 'test');
    expect(rows.map((r) => r.status)).toEqual(['sent', 'sent', 'sent']);
    expect(rows[2].delivered).toBe('Kamil · push, Telegram, e-mail; e-mail');
    expect((await deliveriesOf(h, rows[2].id)).find((d) => d.kind === 'sms')).toMatchObject({ status: 'skipped', error: 'sms_limit' });
    const ch = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.sms;
    expect(ch).toMatchObject({ used: 2, limit: 2, exhausted: true });
    expect(new Date(ch.resetsAt).toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });

  it('Dyżury działają bez Telegrama: osoba na dyżurze z SMS dostaje alarm sama, bez reakcji po escalateMin reszta (push, e-mail); „koniec alarmu” kanałami bezpłatnymi', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, TELEGRAM_BOT_USERNAME: undefined } });
    const a = await trial(h);
    const kamil = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48500100200' } } })).json.id as string;
    const ola = await ownerPush(h, a.token, 'Ola'); // urządzenie właściciela = push Oli (jedyna osoba z kontem)
    expect((await h.api('POST', `/v1/me/alerts/recipients/${ola}/channels`, { token: a.token, body: { kind: 'email', address: 'ola@example.test' } })).status).toBe(201);
    await h.confirmChannels();
    const sh = await h.api('GET', '/v1/me/shifts', { token: a.token });
    expect(sh.json).toMatchObject({ telegramAvailable: false, channelsAvailable: true, channels: { telegram: false, sms: true, push: true, email: true } });
    expect(sh.json.recipients.map((r: any) => r.name)).toEqual(['Kamil', 'Ola']);
    const week = Array.from({ length: 7 }, () => ({ day: kamil, night: kamil }));
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, urgentAll: false, escalateMin: 10, week } })).status).toBe(200);
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: true, telegram: true, email: true, sms: true, push: true }] } });
    await setReadings(h, a.instanceId, [120, 100, 80, 66]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [first] = await logOf(h, a.instanceId, 'low');
    expect(first).toMatchObject({ only_recipient: kamil, status: 'sent', delivered: 'Kamil · SMS; e-mail' });
    expect(h.sms.sent).toHaveLength(1);
    expect(h.sms.sent[0]!.text).toContain('Masz dyżur');
    expect(h.push.sent).toHaveLength(0);
    h.clock.advance(11 * 60_000);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const rows = await logOf(h, a.instanceId, 'low');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ escalated: true, status: 'sent' });
    expect(h.push.sent).toHaveLength(1);
    expect(h.push.sent[0]!.payload.body).toContain('Bez reakcji dyżuru');
    expect(h.sms.sent).toHaveLength(2);
    expect(h.sms.sent[1]!.text).toContain('Bez reakcji dyżuru');
    await setReadings(h, a.instanceId, [80, 90, 100, 110]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [res] = await logOf(h, a.instanceId, 'resolved');
    expect(res).toMatchObject({ of_rule: 'low', sms: false, email: false, push: true });
    expect(h.push.sent).toHaveLength(2);
    expect(h.push.sent[1]!.payload.title).toContain('koniec alarmu');
    expect(h.sms.sent).toHaveLength(2);
  });

  it('treść w locale i jednostce ODBIORCY: babcia po polsku w mg/dL, tata po angielsku w mmol/L z tego samego alarmu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h, 'mg/dl');
    const babcia = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).json.id as string;
    await joinTelegram(h, a.token, '111', 'Babcia', babcia);
    const tata = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Tata', locale: 'en', units: 'mmol', channel: { kind: 'email', address: 'tata@example.test' } } })).json.id as string;
    await joinTelegram(h, a.token, '222', 'Tata', tata);
    await h.confirmChannels();
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: true }] } });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const pl = h.telegram.sent.find((m) => m.chatId === '111' && m.buttons.length)!;
    const en = h.telegram.sent.find((m) => m.chatId === '222' && m.buttons.length)!;
    expect(pl.text).toContain('52 mg/dL');
    expect(pl.text).toContain('bardzo niski cukier');
    expect(en.text).toContain('2.9 mmol/L');
    expect(en.text).toContain('very low glucose');
    expect(en.buttons[0]!.text).toBe('✋ On it (30 min)');
    expect(pl.buttons[0]!.text).toBe('✋ Zajmuję się (30 min)');
    await flushOutbox(h.ctx);
    const mails = h.mailer.sent.filter((m) => m.template === 'glucose_alert');
    expect(String(mails.find((m) => m.to === 'tata@example.test')!.payload.title)).toContain('2.9 mmol/L');
    expect(String(mails.find((m) => m.to === 'babcia@example.test')!.payload.title)).toContain('52 mg/dL');
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(1);
  });

  it('push właściciela: PUT /v1/me/push-subscriptions zakłada odbiorcę-właściciela z JEDNYM kanałem push (drugie urządzenie go nie dubluje), liczy się do drugiego opiekuna i kroku „aplikacja”', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: PUSH })).json).toEqual({ devices: 1 });
    const rec = await recipientsOf(h, a.token);
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ isOwner: true, enabled: true, channels: [{ kind: 'push', address: null, enabled: true, failed: false, verified: true }] });
    expect(rec[0].name).toBe(a.email.split('@')[0]!.split(/[._+-]/)[0]!.replace(/^./, (c: string) => c.toUpperCase()));
    // drugie urządzenie: ten sam kanał, dwa urządzenia
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: PUSH2 })).json).toEqual({ devices: 2 });
    expect((await recipientsOf(h, a.token))[0].channels).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_recipients WHERE account_id=$1 AND is_owner`, [a.accountId])).rows[0].n).toBe(1);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.push).toMatchObject({ available: true, devices: 2 });
    // jedyne miejsce zapisu urządzeń: kluczy nie ma w alert_channels
    expect((await h.ctx.db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='alert_channels' AND column_name='keys'`)).rowCount).toBe(0);
    const ob = (await h.api('GET', '/v1/me/onboarding', { token: a.token })).json;
    expect(ob.steps.find((s: any) => s.key === 'app')).toMatchObject({ state: 'done', installed: false, pushDevices: 2 }); // semantyka P3: krok = subskrypcja push
    expect(ob.steps.find((s: any) => s.key === 'second_caregiver')).toMatchObject({ recipients: 1 });
    expect(ob.steps.find((s: any) => s.key === 'no_data_alarm').channels).toEqual({ email: true, telegram: false, sms: false, push: true });
    expect(ob.channels).toEqual({ telegram: true, sms: true, push: true, email: true });
  });

  it('alarm idzie na KAŻDE urządzenie osobno: chwilowy błąd jednego ponawia tylko je (drugie nie dostaje dubla), wygasłe znika, ostatnie wyłącza kanał i wycisza właściciela, nowa subskrypcja go przywraca', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await ownerPush(h, a.token, 'Kamil', PUSH);
    await ownerPush(h, a.token, 'Kamil', PUSH2);
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: false, sms: false, push: true }, { rule: 'low', enabled: false, telegram: true, email: false }] } });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    h.push.failing.add(PUSH2.endpoint);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    expect(await flushAlerts(h.ctx)).toMatchObject({ retrying: 1 });
    expect(h.push.sent.map((p) => p.endpoint)).toEqual([PUSH.endpoint]); // laptop padł chwilowo, telefon dostał
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'queued', attempts: 1, last_error: 'push_send_failed' });
    expect(Object.keys(row.delivery.ch)).toHaveLength(2); // wynik per urządzenie: <kanał>:<urządzenie>
    h.push.failing.delete(PUSH2.endpoint);
    h.clock.advance(31_000);
    await flushAlerts(h.ctx);
    expect(h.push.sent.map((p) => p.endpoint).sort()).toEqual([PUSH.endpoint, PUSH2.endpoint].sort()); // telefon NIE dostał drugi raz
    expect((await logOf(h, a.instanceId, 'urgent_low'))[0]).toMatchObject({ status: 'sent', delivered: 'Kamil · push' });
    expect((await deliveriesOf(h, row.id)).map((d) => [d.kind, d.status, d.recipient_name])).toEqual([['push', 'sent', 'Kamil'], ['push', 'sent', 'Kamil']]);

    // jedno urządzenie wygasło (410): znika z push_subscriptions, kanał i właściciel zostają, drugie dalej dostaje
    h.clock.advance(61_000);
    h.push.gone.add(PUSH.endpoint);
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    expect((await h.ctx.db.query('SELECT endpoint FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rows).toEqual([{ endpoint: PUSH2.endpoint }]);
    expect((await recipientsOf(h, a.token))[0]).toMatchObject({ enabled: true, channels: [{ kind: 'push', enabled: true, failed: false }] });
    expect(h.push.sent.at(-1)!.endpoint).toBe(PUSH2.endpoint);
    // ostatnie też: kanał dostaje błąd trwały, właściciel bez innego kanału jest wyciszony, Pierwsze kroki nie liczą go jako odbiorcy
    h.clock.advance(61_000);
    h.push.gone.add(PUSH2.endpoint);
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    expect((await h.ctx.db.query('SELECT 1 FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rowCount).toBe(0);
    expect((await recipientsOf(h, a.token))[0]).toMatchObject({ enabled: false, channels: [{ kind: 'push', enabled: false, failed: true }] });
    const ob = (await h.api('GET', '/v1/me/onboarding', { token: a.token })).json;
    expect(ob.steps.find((s: any) => s.key === 'second_caregiver')).toMatchObject({ recipients: 0 });
    expect(ob.steps.find((s: any) => s.key === 'app')).toMatchObject({ state: 'todo', pushDevices: 0 });
    // nowa subskrypcja przywraca kanał i właściciela (wyciszonego tylko przez ten błąd)
    h.push.gone.clear();
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: PUSH })).json).toEqual({ devices: 1 });
    expect((await recipientsOf(h, a.token))[0]).toMatchObject({ enabled: true, channels: [{ kind: 'push', enabled: true, failed: false }] });
  });

  it('adres spoza usług push w bazie (wiersz sprzed reguły) nie dostaje żadnego żądania: prawdziwy nadawca VAPID z atrapą fetch, to urządzenie znika po pierwszej próbie, a poprawne dostaje alarm (QA F3)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const good = { endpoint: 'https://fcm.googleapis.com/fcm/send/kamil-good', keys: { p256dh: TEST_VAPID.publicKey, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' }, device: 'Pixel' };
    await ownerPush(h, a.token, 'Kamil', good);
    // wiersz zapisany, zanim obowiązywała reguła adresów (dziś API by go odrzuciło), wprost do tabeli
    const evil = 'https://169.254.169.254:8443/latest/meta-data';
    await h.ctx.db.query(`INSERT INTO push_subscriptions(account_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES ($1,$2,$3,$4,'stary',$5,$5)`, [a.accountId, evil, good.keys.p256dh, good.keys.auth, h.clock.now()]);
    const called: { url: string; redirect: unknown }[] = [];
    const fakeFetch = (async (url: string, init: { redirect?: unknown }) => { called.push({ url, redirect: init.redirect }); return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
    h.ctx.push = new WebPushSender({ publicKey: TEST_VAPID.publicKey, privateKey: TEST_VAPID.privateKey, subject: 'mailto:ops@example.test' }, fakeFetch);
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: false, sms: false, push: true }, { rule: 'low', enabled: false, telegram: true, email: false }] } });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    await flushAlerts(h.ctx);
    expect(called).toEqual([{ url: good.endpoint, redirect: 'manual' }]); // żadne żądanie na 169.254.169.254
    expect((await h.ctx.db.query('SELECT endpoint FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rows).toEqual([{ endpoint: good.endpoint }]);
    // „partial” jak przy zablokowanym czacie Telegrama: jedno urządzenie odpadło na stałe (bez ponowień), drugie dostało
    expect((await logOf(h, a.instanceId, 'urgent_low'))[0]).toMatchObject({ status: 'partial', delivered: 'Kamil · push', attempts: 1 });
    expect((await recipientsOf(h, a.token))[0]).toMatchObject({ enabled: true, channels: [{ kind: 'push', enabled: true, failed: false }] }); // kanał i właściciel zostają: poprawne urządzenie działa
  });

  it('wyrejestrowanie: po DELETE /v1/me/push-subscriptions ostatniego urządzenia kanał push zostaje „bez urządzeń” (AUD-026); usunięcie kanału push albo właściciela w panelu wyrejestrowuje urządzenia; endpoint przechodzi na inne konto, a stare zostaje z kanałem bez urządzeń', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await ownerPush(h, a.token, 'Kamil', PUSH);
    await ownerPush(h, a.token, 'Kamil', PUSH2);
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: PUSH.endpoint } })).status).toBe(204);
    expect((await recipientsOf(h, a.token))[0].channels).toHaveLength(1); // zostało drugie urządzenie
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: PUSH2.endpoint } })).status).toBe(204);
    // CONTRACT CHANGE (AUD-026): właściciel zostaje z kanałem push i jego ustawieniami, oznaczonym „bez urządzeń” (dotąd kanał znikał po cichu)
    expect((await recipientsOf(h, a.token))[0].channels).toMatchObject([{ kind: 'push', enabled: true, failed: false, noDevices: true }]);
    expect((await h.api('GET', '/v1/me/onboarding', { token: a.token })).json.steps.find((s: any) => s.key === 'app')).toMatchObject({ state: 'todo', pushDevices: 0 });

    // kosz przy kanale push w panelu = wszystkie urządzenia konta
    const id = await ownerPush(h, a.token, 'Kamil', PUSH);
    await ownerPush(h, a.token, 'Kamil', PUSH2);
    const ch = (await recipientsOf(h, a.token))[0].channels[0];
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${id}/channels/${ch.id}`, { token: a.token })).status).toBe(204);
    expect((await h.ctx.db.query('SELECT 1 FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rowCount).toBe(0);
    // usunięcie właściciela też
    await ownerPush(h, a.token, 'Kamil', PUSH);
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${id}`, { token: a.token })).status).toBe(204);
    expect((await h.ctx.db.query('SELECT 1 FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rowCount).toBe(0);
    expect((await recipientsOf(h, a.token))).toEqual([]);

    // ta sama przeglądarka loguje się na inne konto: stare traci urządzenie (kanał push zostaje „bez urządzeń”), nowe dostaje kanał
    await ownerPush(h, a.token, 'Kamil', PUSH);
    const b = await trial(h);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: b.token, body: PUSH })).json).toEqual({ devices: 1 });
    expect((await recipientsOf(h, a.token))[0].channels).toMatchObject([{ kind: 'push', enabled: true, noDevices: true }]);
    expect((await recipientsOf(h, b.token))[0]).toMatchObject({ isOwner: true, channels: [{ kind: 'push', enabled: true }] });
  });

  it('migracja 043: idempotentna, jeden właściciel na konto, doręczenia znikają przy anonimizacji konta (RODO), a odpowiedzi SMS starsze niż 30 dni przy kolejnym SMS-ie', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const sql = readFileSync(new URL('../../migrations/043_alert_channels.sql', import.meta.url), 'utf8');
    await h.ctx.db.query(sql); // drugie uruchomienie nie wywraca się
    expect(sql).toMatch(/-- down:\n/);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('CREATE TABLE IF NOT EXISTS alert_channels');
    const a = await trial(h);
    await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: PUSH });
    await expect(h.ctx.db.query(`INSERT INTO alert_recipients(account_id, name, is_owner) VALUES ($1,'Drugi',true)`, [a.accountId])).rejects.toThrow(/alert_recipients_one_owner_idx/);
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    const [row] = await logOf(h, a.instanceId, 'test');
    expect((await deliveriesOf(h, row.id)).length).toBeGreaterThan(0);
    await withTx(h.ctx.db, async (tx) => { await eraseAccount(tx, a.accountId, h!.clock.now()); });
    expect((await h.ctx.db.query('SELECT 1 FROM alert_deliveries WHERE account_id=$1', [a.accountId])).rowCount).toBe(0);
    expect((await h.ctx.db.query('SELECT 1 FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id WHERE r.account_id=$1', [a.accountId])).rowCount).toBe(0);
    // sms_inbound (numer nadawcy + treść) nie ma konta: znika z wiekiem (retencja) i przy kolejnym SMS-ie; dedupe po MessageSid wystarcza na godziny, nie tygodnie
    const old = new Date(h.clock.now().getTime() - 31 * 86_400_000);
    await h.ctx.db.query(`INSERT INTO sms_inbound(provider_ref, from_number, body, handled, at) VALUES ('SMold', '+48500100200', '1', 'ack:ok:acked', $1), ('SMold2', '+48500100201', '2', 'ignored', $1), ('SMfresh', '+48500100202', '1', 'ignored', $2)`, [old, h.clock.now()]);
    await runRetention(h.ctx);
    expect((await h.ctx.db.query(`SELECT provider_ref FROM sms_inbound ORDER BY provider_ref`)).rows).toEqual([{ provider_ref: 'SMfresh' }]);
    await h.ctx.db.query(`INSERT INTO sms_inbound(provider_ref, from_number, body, handled, at) VALUES ('SMold3', '+48500100203', '1', 'ignored', $1)`, [old]);
    await handleSmsInbound(h.ctx, { sid: 'SMnew', from: '+48600000000', body: '1' });
    expect((await h.ctx.db.query(`SELECT provider_ref FROM sms_inbound ORDER BY provider_ref`)).rows).toEqual([{ provider_ref: 'SMfresh' }, { provider_ref: 'SMnew' }]);
  });

  it('„Odcisz” po zablokowanym bocie daje kanałowi kolejną szansę (jak dotąd: odciszony odbiorca dostaje znów próby), a reguła bez Telegrama i e-maila nie ożywa domyślnym push / SMS', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    h.telegram.blocked.add('111');
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    const [r0] = await recipientsOf(h, a.token);
    expect(r0).toMatchObject({ enabled: false, channels: [{ kind: 'telegram', enabled: false, failed: true }] });
    h.telegram.blocked.clear();
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${r0.id}`, { token: a.token, body: { enabled: true } })).json).toMatchObject({ enabled: true, channels: [{ kind: 'telegram', enabled: true, failed: false }] });
    h.clock.advance(61_000);
    h.telegram.sent.length = 0;
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    expect(h.telegram.sent.filter((m) => m.chatId === '111')).toHaveLength(1);

    // reguła, którą klient zostawił bez żadnego kanału (Telegram i e-mail wyłączone), zostaje bez kanału także po migracji 043: nie produkuje wierszy „skipped”
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: false, email: false }] } });
    await h.ctx.db.query(`UPDATE alert_rules SET sms = NULL, push = NULL WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId]); // jak wiersz sprzed migracji
    await h.ctx.db.query(readFileSync(new URL('../../migrations/043_alert_channels.sql', import.meta.url), 'utf8'));
    expect((await h.ctx.db.query(`SELECT sms, push FROM alert_rules WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0]).toEqual({ sms: false, push: false });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx); // „niski” (domyślnie z Telegramem) może się zakolejkować; „bardzo niski” bez kanału – nie
    await flushAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(0);
  });

  it('test z panelu w procesie bez nadawców (API) zostaje w kolejce i wychodzi z orchestratora na wszystkie kanały, nie samym e-mailem właściciela', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    // API nie ma bota, Twilio ani klucza VAPID (runtime.ts: tylko orchestrator): ten sam kontekst bez atrap nadawców
    const apiCtx = { ...h.ctx, telegram: undefined, sms: undefined, push: undefined };
    expect(await sendTest(apiCtx, a.accountId, a.subscriptionId)).toMatchObject({ queued: true });
    const [queued] = await logOf(h, a.instanceId, 'test');
    expect(queued).toMatchObject({ status: 'queued', attempts: 0, delivered: null });
    expect(h.telegram.sent.filter((m) => m.text.includes('Test – tak wygląda alarm'))).toHaveLength(0);
    expect(h.sms.sent).toHaveLength(0);
    expect(h.push.sent).toHaveLength(0);
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert')).toHaveLength(0);
    // najbliższy tick orchestratora (z nadawcami) dostarcza go wszędzie
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'test');
    expect(row).toMatchObject({ status: 'sent', delivered: 'Kamil · push, Telegram, SMS, e-mail; e-mail' });
    expect(h.telegram.sent.filter((m) => m.chatId === '111' && m.text.includes('Test – tak wygląda alarm'))).toHaveLength(1);
    expect(h.sms.sent).toHaveLength(1);
    expect(h.push.sent).toHaveLength(1);
  });

  it('akcja przyjęta przez API (proces bez nadawców): zapis i koniec ponowień od razu, a edycje kopii w Telegramie i notki dla rodziny wychodzą z orchestratora; „Cofnij” przywraca kopie', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    const ola = await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } });
    await joinTelegram(h, a.token, '222', 'Ola', ola.json.id);
    await h.confirmChannels();
    await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] } });
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    const token = h.push.sent.find((p) => p.payload.id === String(row.id))!.payload.token as string;
    // API: webhook Twilio, przycisk push i link w e-mailu obsługuje proces bez bota, Twilio i klucza VAPID
    const apiCtx = { ...h.ctx, telegram: undefined, sms: undefined, push: undefined };
    const before = { edits: h.telegram.edits.length, sent: h.telegram.sent.length, sms: h.sms.sent.length, push: h.push.sent.length };
    expect(await actWithToken(apiCtx, { token, action: 'ack' })).toEqual({ ok: true, reason: 'acked', message: 'Zapisano: zajmujesz się tym. Ponowienia wstrzymane na 30 min.' });
    // zapis i zatrzymanie ponowień od razu; API niczego nie wysłało, następstwo czeka w kolejce
    expect((await h.ctx.db.query('SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'urgent_low'])).rows[0].acked_by).toBe('Kamil');
    expect(h.telegram.edits).toHaveLength(before.edits);
    expect([h.telegram.sent.length, h.sms.sent.length, h.push.sent.length]).toEqual([before.sent, before.sms, before.push]);
    expect((await h.ctx.db.query('SELECT action, actor_name, notify, done_at FROM alert_followups WHERE alert_id=$1', [row.id])).rows).toEqual([{ action: 'ack', actor_name: 'Kamil', notify: true, done_at: null }]);
    expect(await flushFollowups(apiCtx)).toEqual({ done: 0 }); // API ich nie rusza
    // tick orchestratora: kopie w Telegramie (Kamila i Oli) z linią „zajmuje się”, notka SMS-em do tych, którzy dostali alarm SMS-em (jak przy akcji z Telegrama),
    // a push Kamila – kanał, z którego przyszło kliknięcie – jej nie dostaje
    expect(await flushFollowups(h.ctx)).toEqual({ done: 1 });
    expect(h.telegram.edits.slice(before.edits).filter((e) => e.text.includes('Kamil zajmuje się od'))).toHaveLength(2);
    expect(h.sms.sent.slice(before.sms).map((m) => [m.to, m.text.includes('Kamil zajmuje się')]).sort()).toEqual([['+48500100200', true], ['+48600100200', true]]);
    expect(h.push.sent).toHaveLength(before.push);
    expect((await h.ctx.db.query('SELECT done_at FROM alert_followups WHERE alert_id=$1', [row.id])).rows[0].done_at).not.toBeNull();
    expect(await flushFollowups(h.ctx)).toEqual({ done: 0 }); // raz

    // „Cofnij” przez API
    const edits = h.telegram.edits.length;
    expect((await actWithToken(apiCtx, { token, action: 'undo' })).reason).toBe('undone');
    expect(await flushFollowups(h.ctx)).toEqual({ done: 1 });
    const restored = h.telegram.edits.slice(edits);
    expect(restored.length).toBe(2);
    expect(restored.every((e) => !e.text.includes('zajmuje się od') && e.buttons.some((b) => b.data?.startsWith('a:')))).toBe(true);
    expect(h.sms.sent.at(-1)!.text).toContain('Kamil cofa');
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_followups WHERE done_at IS NULL')).rows[0].n).toBe(0);

    // „Zajmuję się” i od razu „Cofnij”, zanim orchestrator zdążył: kopie nie dostają nieaktualnej linii
    expect((await actWithToken(apiCtx, { token, action: 'ack' })).reason).toBe('acked');
    expect((await actWithToken(apiCtx, { token, action: 'undo' })).reason).toBe('undone');
    const mark = h.telegram.edits.length;
    expect(await flushFollowups(h.ctx)).toEqual({ done: 2 });
    expect(h.telegram.edits.slice(mark).some((e) => e.text.includes('zajmuje się od'))).toBe(false);

    // zwykły tick opieki orchestratora też opróżnia kolejkę (alarm testowy nie zależy od epizodu reguły, który ten tick kończy świeżymi odczytami)
    h.clock.advance(61_000);
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    const [test] = await logOf(h, a.instanceId, 'test');
    const testToken = h.push.sent.find((p) => p.payload.id === String(test.id))!.payload.token as string;
    expect((await actWithToken(apiCtx, { token: testToken, action: 'snooze' })).reason).toBe('snoozed');
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_followups WHERE done_at IS NULL')).rows[0].n).toBe(1);
    const tick = h.telegram.edits.length;
    await runCareTick(h.ctx);
    expect(h.telegram.edits.slice(tick).filter((e) => e.text.includes('Drzemka do'))).toHaveLength(2);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM alert_followups WHERE done_at IS NULL')).rows[0].n).toBe(0);
  });

  it('kafelek Start: GET /v1/me/glucose liczy alarmy z 14 dni dostarczone i potwierdzone; pętla opieki wysyła raport z nocy kanałami bezpłatnymi', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await kamilEverywhere(h, a);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cb1', data: `a:${row.id}` } });
    await pollTelegram(h.ctx);
    const g = await h.api('GET', '/v1/me/glucose', { token: a.token });
    expect(g.json.items[0].alerts14).toEqual({ delivered: 2, acknowledged: 1 }); // 52 mg/dL = „bardzo niski” i „niski”; potwierdzony jeden
    expect((await deliveriesOf(h, row.id)).find((d) => d.kind === 'telegram')!.status).toBe('confirmed');
    await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { nightReport: true } });
    h.clock.advance(20 * 3_600_000);
    const before = h.push.sent.length;
    await runCareTick(h.ctx);
    expect(h.push.sent.length).toBeGreaterThan(before);
    expect(h.push.sent.at(-1)!.payload).toMatchObject({ kind: 'note', title: expect.stringContaining('Raport z nocy') });
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('Raport z nocy'))).toBe(true);
    expect(h.sms.sent.filter((s) => s.text.includes('Raport'))).toHaveLength(0);
  });
});
