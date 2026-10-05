import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { twilioSignature } from '../../src/infra/twilio.js';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { flushOutbox } from '../../src/services/outbox.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { runCareTick } from '../../src/orchestrator/scheduler.js';
import { createHarness, TEST_TWILIO_TOKEN, type Harness } from '../helpers/harness.js';

/*
 * Kanały alarmów (P15): odbiorca = osoba z kanałami (Telegram, SMS, push, e-mail); alarm testowy i prawdziwy docierają na każdy kanał
 * jednej osoby; „1” przez SMS zatrzymuje ponowienia i wysyła „X zajmuje się” na pozostałe kanały; przycisk push i link w e-mailu
 * działają tokenem; limit SMS planu; Dyżury bez Telegrama; doręczenia w historii i na kafelku Start; locale i jednostka odbiorcy.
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
const PUSH = { endpoint: 'https://push.example.test/send/kamil-phone', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };

async function joinTelegram(hh: Harness, token: string, chatId: string, name: string, recipientId?: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token, ...(recipientId ? { body: { recipientId } } : {}) });
  expect(link.status).toBe(200);
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
}

/** jedna osoba (Kamil) z czterema kanałami: SMS, e-mail, Telegram (link do istniejącej osoby) i push (w teście dopisany wprost w bazie) */
async function kamilEverywhere(hh: Harness, a: { token: string }) {
  const add = await hh.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48 500 100 200' } } });
  expect(add.status).toBe(201);
  const id = add.json.id as string;
  expect((await hh.api('POST', `/v1/me/alerts/recipients/${id}/channels`, { token: a.token, body: { kind: 'email', address: 'Kamil@Example.test' } })).status).toBe(201);
  await joinTelegram(hh, a.token, '111', 'Kamil', id);
  await hh.ctx.db.query(`INSERT INTO alert_channels(recipient_id, kind, address, keys, priority, verified_at, created_at) VALUES ($1,'push',$2,$3::jsonb,5,$4,$4)`, [id, PUSH.endpoint, JSON.stringify(PUSH.keys), hh.clock.now()]);
  return id;
}

describe('Kanały alarmów: odbiorca z listą kanałów', () => {
  it('odbiorca z SMS, e-mailem, Telegramem (link do istniejącej osoby) i push; adresy zamaskowane; zły numer = 422; kanały włącz / usuń; locale i jednostka', async () => {
    h = await createHarness();
    const a = await trial(h);
    const g0 = await h.api('GET', '/v1/me/alerts', { token: a.token });
    expect(g0.json.channels).toMatchObject({ telegram: { available: true }, sms: { available: true, used: 0, limit: 100, exhausted: false }, push: { available: true, devices: 0 } });
    expect(g0.json.channels.push.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const id = await kamilEverywhere(h, a);
    const rec = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients;
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ id, name: 'Kamil', enabled: true, isOwner: false, locale: null, units: null });
    expect(rec[0].channels.map((c: any) => [c.kind, c.address, c.enabled])).toEqual([
      ['push', null, true], ['telegram', null, true], ['sms', '+48•••200', true], ['email', 'ka•••@example.test', true],
    ]);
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
    h = await createHarness();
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
    h = await createHarness();
    const a = await trial(h);
    await kamilEverywhere(h, a);
    const ola = await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } });
    await joinTelegram(h, a.token, '222', 'Ola', ola.json.id);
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

  it('przycisk push i link w e-mailu: POST /v1/alerts/act z tokenem – drzemka i „Zajmuję się” z via=push, „Cofnij” z via=email; zły token 401; drugi raz „already”', async () => {
    h = await createHarness();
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
    expect((await act({ token, action: 'ack' })).json).toEqual({ ok: true, reason: 'acked', message: 'Zapisano: zajmujesz się tym.' });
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
    h = await createHarness({ env: { SMS_MONTHLY_LIMITS: 'trial=2,standard=30,plus=100' } });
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
    h = await createHarness({ env: { TELEGRAM_BOT_USERNAME: undefined } });
    const a = await trial(h);
    const kamil = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48500100200' } } })).json.id as string;
    const ola = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'email', address: 'ola@example.test' } } })).json.id as string;
    await h.ctx.db.query(`INSERT INTO alert_channels(recipient_id, kind, address, keys, priority, verified_at, created_at) VALUES ($1,'push',$2,$3::jsonb,5,$4,$4)`, [ola, PUSH.endpoint, JSON.stringify(PUSH.keys), h.clock.now()]);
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
    h = await createHarness();
    const a = await trial(h, 'mg/dl');
    const babcia = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).json.id as string;
    await joinTelegram(h, a.token, '111', 'Babcia', babcia);
    const tata = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Tata', locale: 'en', units: 'mmol', channel: { kind: 'email', address: 'tata@example.test' } } })).json.id as string;
    await joinTelegram(h, a.token, '222', 'Tata', tata);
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
    expect(en.buttons[0]!.text).toBe('✋ On it');
    expect(pl.buttons[0]!.text).toBe('✋ Zajmuję się');
    await flushOutbox(h.ctx);
    const mails = h.mailer.sent.filter((m) => m.template === 'glucose_alert');
    expect(String(mails.find((m) => m.to === 'tata@example.test')!.payload.title)).toContain('2.9 mmol/L');
    expect(String(mails.find((m) => m.to === 'babcia@example.test')!.payload.title)).toContain('52 mg/dL');
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(1);
  });

  it('push właściciela: POST /v1/me/alerts/push tworzy odbiorcę-właściciela, liczy się do drugiego opiekuna i kroku „aplikacja”; wygasła subskrypcja wyłącza kanał; DELETE zdejmuje', async () => {
    h = await createHarness();
    const a = await trial(h);
    const sub = await h.api('POST', '/v1/me/alerts/push', { token: a.token, body: { ...PUSH, label: 'iPhone' } });
    expect(sub.status).toBe(201);
    expect(sub.json).toMatchObject({ isOwner: true, channels: [{ kind: 'push', label: 'iPhone', enabled: true }] });
    expect(sub.json.name).toBe(a.email.split('@')[0]!.split(/[._+-]/)[0]!.replace(/^./, (c: string) => c.toUpperCase()));
    const ob = (await h.api('GET', '/v1/me/onboarding', { token: a.token })).json;
    expect(ob.steps.find((s: any) => s.key === 'app')).toMatchObject({ state: 'done', installed: true, pushDevices: 1 });
    expect(ob.steps.find((s: any) => s.key === 'second_caregiver')).toMatchObject({ recipients: 1 });
    expect(ob.steps.find((s: any) => s.key === 'no_data_alarm').channels).toEqual({ email: true, telegram: false, sms: false, push: true });
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.push.devices).toBe(1);
    h.push.gone.add(PUSH.endpoint);
    await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token });
    const rec = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients[0];
    expect(rec).toMatchObject({ enabled: false, channels: [{ kind: 'push', enabled: false, failed: true }] });
    h.push.gone.delete(PUSH.endpoint);
    expect((await h.api('POST', '/v1/me/alerts/push', { token: a.token, body: PUSH })).json.channels[0]).toMatchObject({ enabled: true, failed: false });
    expect((await h.api('DELETE', '/v1/me/alerts/push', { token: a.token, body: { endpoint: PUSH.endpoint } })).status).toBe(204);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients[0].channels).toEqual([]);
    expect((await h.api('GET', '/v1/me/onboarding', { token: a.token })).json.steps.find((s: any) => s.key === 'app')).toMatchObject({ installed: false, pushDevices: 0 });
  });

  it('kafelek Start: GET /v1/me/glucose liczy alarmy z 14 dni dostarczone i potwierdzone; pętla opieki wysyła raport z nocy kanałami bezpłatnymi', async () => {
    h = await createHarness();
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
