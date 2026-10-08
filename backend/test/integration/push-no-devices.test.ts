import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluateAlerts, flushAlerts } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { generateVapidKeys } from '../../src/infra/web-push.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * Kanał push bez urządzeń (AUD-026, PR-23): wyrejestrowanie ostatniego urządzenia (wylogowanie z „Wyłącz alarmy”, przeglądarka na innym koncie) nie kasuje
 * kanału push właściciela razem z jego ustawieniami. Kanał zostaje oznaczony „bez urządzeń” (`noDevices`), a alarm, który miał iść push-em, zapisuje w historii
 * doręczeń pominięcie z powodem `no_devices` – rodzina widzi w panelu, dlaczego telefon milczał. Kanał bez urządzeń nie jest kanałem, którym alarm dojdzie:
 * dyżurny z samym takim push nie przejmuje alarmu (idzie do wszystkich).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true });
ajv.addSchema({ $id: 'gh-spec', components: spec.components });
const validateAlerts = ajv.compile({ $ref: 'gh-spec#/components/schemas/Alerts' });

const FCM = 'https://fcm.googleapis.com/fcm/send';
const device = (name: string) => ({ endpoint: `${FCM}/${name}`, keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }, device: 'Android' });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain: `nd${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  return { ...u, instanceId: r.json.instanceId as string, q };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const alertsOf = async (hh: Harness, token: string) => (await hh.api('GET', '/v1/me/alerts', { token })).json;
const ownerOf = async (hh: Harness, token: string) => ((await alertsOf(hh, token)).recipients as any[]).find((r) => r.isOwner);
const pushChannelOf = async (hh: Harness, token: string) => ((await ownerOf(hh, token))?.channels as any[] | undefined)?.find((c) => c.kind === 'push');
const deliveriesOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query(
  `SELECT d.kind, d.status, d.error, d.recipient_name FROM alert_deliveries d JOIN alert_log l ON l.id = d.alert_id WHERE l.instance_id=$1 AND l.rule=$2 ORDER BY d.id`,
  [instanceId, rule],
)).rows as { kind: string; status: string; error: string | null; recipient_name: string }[];

describe('kanał push bez urządzeń (AUD-026)', () => {
  it('usunięcie ostatniego urządzenia zostawia kanał push z flagą: ustawienia kanału zostają, nowe urządzenie zdejmuje flagę; to samo przy przejściu przeglądarki na inne konto', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: device('phone') })).status).toBe(200);
    const owner = await ownerOf(h, a.token);
    const ch = await pushChannelOf(h, a.token);
    expect(ch).toMatchObject({ enabled: true, failed: false, noDevices: false });
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${owner.id}/channels/${ch.id}`, { token: a.token, body: { priority: 3 } })).status).toBe(200);

    // wylogowanie z „Wyłącz alarmy” na jedynym telefonie: urządzenie znika, kanał push i jego ustawienia zostają, z flagą „bez urządzeń”
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/phone` } })).status).toBe(204);
    const after = await alertsOf(h, a.token);
    expect(after.channels.push.devices).toBe(0);
    // kontrakt: `noDevices` jest wymagane w każdym kanale (openapi.yaml, AlertRecipient)
    expect(spec.components.schemas.AlertRecipient.properties.channels.items.required).toContain('noDevices');
    expect(validateAlerts(after), JSON.stringify(validateAlerts.errors)).toBe(true);
    expect(await pushChannelOf(h, a.token)).toMatchObject({ id: ch.id, kind: 'push', enabled: true, failed: false, priority: 3, verifyStatus: 'verified', noDevices: true });
    // inne kanały nie niosą flagi
    expect((await h.api('POST', `/v1/me/alerts/recipients/${owner.id}/channels`, { token: a.token, body: { kind: 'email', address: 'druga@example.test' } })).status).toBe(201);
    expect(((await ownerOf(h, a.token)).channels as any[]).find((c) => c.kind === 'email')).toMatchObject({ noDevices: false });

    // telefon włącza push znowu: ten sam kanał, bez flagi, z dawnym priorytetem
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: device('phone') })).status).toBe(200);
    expect(await pushChannelOf(h, a.token)).toMatchObject({ id: ch.id, priority: 3, noDevices: false });

    // ta sama przeglądarka przechodzi na konto B (te same klucze): A traci urządzenie, ale nie kanał
    const b = await h.signup();
    const same = (await h.ctx.db.query('SELECT p256dh, auth FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rows[0] as { p256dh: string; auth: string };
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: b.token, body: { endpoint: `${FCM}/phone`, keys: same, device: 'Android' } })).status).toBe(200);
    expect(await pushChannelOf(h, a.token)).toMatchObject({ id: ch.id, enabled: true, noDevices: true });
    expect(await pushChannelOf(h, b.token)).toMatchObject({ enabled: true, noDevices: false });
  });

  it('alarm przy kanale push bez urządzeń zapisuje w historii doręczeń pominięcie no_devices (raz na alarm, także po ponowieniu), a pozostałe kanały idą', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: device('phone') })).status).toBe(200);
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/phone` } })).status).toBe(204);
    const owner = await ownerOf(h, a.token);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48500100200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: false, email: false, sms: true, push: true }, { rule: 'low', enabled: false, telegram: false, email: false }] } })).status).toBe(200);
    h.sms.failing.add('+48500100200'); // pierwsza próba SMS-a pada chwilowo: alarm wraca do kolejki i jest wysyłany drugi raz
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    await flushAlerts(h.ctx);
    h.sms.failing.clear();
    h.clock.advance(31_000);
    await flushAlerts(h.ctx);

    expect(h.push.sent).toHaveLength(0);
    expect(h.sms.sent).toHaveLength(1);
    expect(await deliveriesOf(h, a.instanceId, 'urgent_low')).toEqual([
      { kind: 'push', status: 'skipped', error: 'no_devices', recipient_name: owner.name },
      { kind: 'sms', status: 'sent', error: null, recipient_name: 'Kamil' },
    ]);
    const hist = (await alertsOf(h, a.token)).history.find((x: any) => x.rule === 'urgent_low');
    expect(hist.deliveries.find((d: any) => d.channel === 'push')).toMatchObject({ recipientId: owner.id, status: 'skipped', error: 'no_devices' });

    // alarm testowy z panelu: to samo pominięcie
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    expect((await deliveriesOf(h, a.instanceId, 'test')).filter((d) => d.kind === 'push')).toEqual([{ kind: 'push', status: 'skipped', error: 'no_devices', recipient_name: owner.name }]);
  });

  it('dyżurny z samym push bez urządzeń nie przejmuje alarmu: alarm idzie do wszystkich, a jego push ma w historii pominięcie no_devices', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: device('phone') })).status).toBe(200);
    const ola = (await ownerOf(h, a.token)).id as string;
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${ola}`, { token: a.token, body: { name: 'Ola' } })).status).toBe(200);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48500100200' } } })).status).toBe(201);
    await h.confirmChannels();
    const week = Array.from({ length: 7 }, () => ({ day: ola, night: ola }));
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, urgentAll: false, escalateMin: 10, week } })).status).toBe(200);
    // Ola wylogowała się z „Wyłącz alarmy” na jedynym telefonie
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/phone` } })).status).toBe(204);
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: true, telegram: false, email: false, sms: true, push: true }] } })).status).toBe(200);
    await setReadings(h, a.instanceId, [120, 100, 80, 66]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = (await h.ctx.db.query(`SELECT only_recipient, status FROM alert_log WHERE instance_id=$1 AND rule='low'`, [a.instanceId])).rows;
    expect(row).toEqual({ only_recipient: null, status: 'sent' });
    expect(h.sms.sent.map((s) => s.to)).toEqual(['+48500100200']);
    expect(await deliveriesOf(h, a.instanceId, 'low')).toEqual([
      { kind: 'push', status: 'skipped', error: 'no_devices', recipient_name: 'Ola' },
      { kind: 'sms', status: 'sent', error: null, recipient_name: 'Kamil' },
    ]);
  });
});
