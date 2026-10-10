import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppPushResult, AppPushSender } from '../../src/ports.js';
import { evaluateAlerts, flushAlerts, flushFollowups, flushQueuedTests, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Alarmy na telefonie z aplikacją (plan-mobile.md B6/B7, A4; polecenie właściciela 10.10.2026): telefon właściciela z włączonymi alarmami jest urządzeniem
 * jego kanału push. Alarm idzie przez Firebase z wartością cukru, przyciskami (token akcji jak w Web Push) i adresem potwierdzenia odbioru; „X zajmuje się”
 * i koniec alarmu podmieniają powiadomienie (ten sam klucz epizodu); akcja z ekranu alarmu w aplikacji i alarm testowy tylko na push właściciela.
 * Serwer jak produkcja: bez Web Push (VAPID), z Firebase (ctx.appPush).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

class FakeAppPush implements AppPushSender {
  sent: { token: string; data: Record<string, string>; opts: { ttlSec: number; collapseKey?: string; priority: 'high' | 'normal' } }[] = [];
  next: AppPushResult[] = [];
  async send(token: string, data: Record<string, string>, opts: { ttlSec: number; collapseKey?: string; priority: 'high' | 'normal' }): Promise<AppPushResult> {
    this.sent.push({ token, data, opts });
    return this.next.shift() ?? { ok: true };
  }
}

const ENV = { PUBLIC_API_URL: 'https://api.example.test' };

async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `al${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain, q };
}

async function phone(hh: Harness, a: { email: string }, o: { pushToken?: string; alarms?: boolean } = {}) {
  const p = (await hh.api('POST', '/v1/app/auth/login', {
    body: { email: a.email, password: 'correct horse battery', device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.3.0', label: 'moto g86 5G' } },
  })).json as { accessToken: string; deviceId: string };
  const put = await hh.api('PUT', '/v1/app/device', { token: p.accessToken, body: { pushToken: o.pushToken ?? 'fcm-1', alarmsEnabled: o.alarms ?? true } });
  expect(put.status).toBe(200);
  return p;
}

const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const deliveries = async (hh: Harness, alertId: string) =>
  (await hh.ctx.db.query('SELECT kind, status, error, provider_ref FROM alert_deliveries WHERE alert_id=$1 ORDER BY id', [alertId])).rows as { kind: string; status: string; error: string | null; provider_ref: string | null }[];
const logOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;

describe('alarm na telefon z aplikacją', () => {
  it('bardzo niski cukier: Firebase z wartością, przyciskami i potwierdzeniem; odbiór → delivered; przycisk z powiadomienia → confirmed i koniec dzwonienia', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    // telefon z alarmami = urządzenie kanału push właściciela; serwer bez Web Push i tak go ma
    const view = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json;
    expect(view.channels.push).toMatchObject({ available: false, devices: 0, phones: 1 });
    expect(view.recipients.find((r: any) => r.isOwner).channels).toEqual([expect.objectContaining({ kind: 'push', enabled: true, noDevices: false })]);

    await setReadings(h, a.instanceId, [70, 60, 50]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    // 50 mg/dL to też „niski cukier” (osobny epizod, jak w Telegramie): telefon dostaje oba, każdy pod własnym kluczem
    expect(push.sent.map((m) => [m.data.rule, m.data.level]).sort()).toEqual([['low', 'alarm'], ['urgent_low', 'critical']]);
    const msg = push.sent.find((m) => m.data.rule === 'urgent_low')!;
    expect(msg.token).toBe('fcm-1');
    expect(msg.opts).toEqual({ ttlSec: 3600, priority: 'high' }); // bez klucza zwijania: FCM trzyma każdy alarm dla telefonu offline
    expect(msg.data).toMatchObject({
      t: 'alarm', v: '1', kind: 'alarm', level: 'critical', rule: 'urgent_low', id: String(row.id), key: `a-${a.instanceId}-urgent_low`, locale: 'pl',
      act: 'https://api.example.test/v1/alerts/act', receipt: 'https://api.example.test/v1/app/receipt', dev: p.deviceId,
    });
    expect(msg.data.title).toContain('50'); // aplikacja zastępuje SMS: wartość cukru w treści (decyzja właściciela 10.10.2026)
    expect(msg.data.ack).toMatch(/Zajmuję się \(30 min\)/);
    expect(msg.data.snooze).toMatch(/Drzemka/);
    expect(msg.data.token).toMatch(/^v1\./);
    expect(Object.values(msg.data).every((v) => typeof v === 'string')).toBe(true);
    expect(await deliveries(h, row.id)).toEqual([{ kind: 'push', status: 'sent', error: null, provider_ref: `app:${p.deviceId}` }]);

    // potwierdzenie odbioru z usługi telefonu (bez sesji): zły token 401, cudzy telefon bez zmian, powtórka bez błędu
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: 'v1.x.y.z.zzzzzzzzzzzzzzzzzzzzzzzzzz', device: p.deviceId } })).status).toBe(401);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: msg.data.token, device: randomUUID() } })).status).toBe(204);
    expect((await deliveries(h, row.id))[0]!.status).toBe('sent');
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: msg.data.token, device: p.deviceId } })).status).toBe(204);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: msg.data.token, device: p.deviceId } })).status).toBe(204);
    expect((await deliveries(h, row.id))[0]!.status).toBe('delivered');

    // „Zajmuję się” z powiadomienia: ten sam POST /v1/alerts/act co przycisk Web Push
    const act = await h.api('POST', '/v1/alerts/act', { body: { token: msg.data.token, action: 'ack' } });
    expect(act.json).toMatchObject({ ok: true, reason: 'acked' });
    expect((await deliveries(h, row.id))[0]!.status).toBe('confirmed');
    expect((await h.ctx.db.query('SELECT via FROM alert_events WHERE alert_id=$1 AND action=$2', [row.id, 'ack'])).rows).toEqual([{ via: 'push' }]);
  });

  it('ktoś inny zajmuje się alarmem (Telegram): telefon dostaje cichą notkę z kluczem epizodu; koniec alarmu podmienia powiadomienie', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await phone(h, a);
    const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token });
    h.telegram.push({ chatId: '222', name: 'Tomek', text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    expect((await pollTelegram(h.ctx)).linked).toBe(1);

    await setReadings(h, a.instanceId, [80, 66, 62]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');
    expect(push.sent.map((m) => [m.data.kind, m.data.level])).toEqual([['alarm', 'alarm']]);
    const key = push.sent[0]!.data.key;
    const messageId = h.telegram.sent.findIndex((m) => m.chatId === '222') + 1;
    h.telegram.push({ chatId: '222', name: 'Tomek', callback: { id: 'cb1', data: `a:${row.id}`, messageId } });
    await pollTelegram(h.ctx);
    await flushFollowups(h.ctx);
    const note = push.sent.find((m) => m.data.kind === 'note')!;
    expect(note.data).toMatchObject({ t: 'alarm', kind: 'note', level: 'update', key, id: String(row.id) });
    expect(note.data.title).toContain('Tomek zajmuje się');

    // koniec epizodu: „resolved” z tym samym kluczem i poziomem `update` (cicho)
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, [95, 110, 120]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const resolved = push.sent.find((m) => m.data.kind === 'resolved');
    expect(resolved?.data).toMatchObject({ level: 'update', key, rule: 'low' });
  });

  it('bez telefonu z alarmami: kanał push „bez urządzeń”; token odrzucony przez Firebase czyszczony; wylogowany telefon nie dzwoni', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    push.next = [{ ok: false, error: 'gone' }];
    await setReadings(h, a.instanceId, [70, 60, 50]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    expect(await deliveries(h, row.id)).toEqual([{ kind: 'push', status: 'failed', error: 'gone', provider_ref: null }]);
    expect((await h.ctx.db.query('SELECT push_token FROM app_devices WHERE id=$1', [p.deviceId])).rows[0].push_token).toBeNull();
    const owner = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.isOwner);
    expect(owner.channels[0]).toMatchObject({ kind: 'push', noDevices: true });

    // nowy token (aplikacja przy starcie), potem wylogowanie: telefon znika z celów, alarm zapisuje „bez urządzeń”
    await h.api('PUT', '/v1/app/device', { token: p.accessToken, body: { pushToken: 'fcm-2' } });
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.push.phones).toBe(1);
    expect((await h.api('POST', '/v1/app/auth/logout', { token: p.accessToken })).status).toBe(204);
    h.clock.advance(20 * 60_000);
    await setReadings(h, a.instanceId, [55, 52, 50]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const rows = await logOf(h, a.instanceId, 'urgent_low');
    const last = rows.at(-1)!;
    expect(push.sent.filter((m) => m.data.id === String(last.id))).toEqual([]);
    expect(await deliveries(h, last.id)).toEqual([{ kind: 'push', status: 'skipped', error: 'no_devices', provider_ref: null }]);
  });
});

describe('dyżury z telefonem', () => {
  it('właściciel na dyżurze z samym telefonem przejmuje alarm (telefon to pilny kanał); bez telefonu dyżur go nie bierze', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await phone(h, a);
    const owner = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.isOwner).id as string;
    const week = Array.from({ length: 7 }, () => ({ day: owner, night: owner }));
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, urgentAll: false, escalateMin: 10, week } })).status).toBe(200);
    await setReadings(h, a.instanceId, [120, 100, 80, 66]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');
    expect(row.only_recipient).toBe(owner);
    expect(push.sent.map((m) => [m.data.rule, m.data.body.includes('Masz dyżur')])).toEqual([['low', true]]);

    // bez Firebase na serwerze (telefon nie ma nadawcy) właściciel bez innego pilnego kanału nie przejmuje dyżuru: alarm idzie od razu do wszystkich
    h.ctx.appPush = undefined;
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, [55, 53, 52, 50]);
    await evaluateAlerts(h.ctx);
    const [urgent] = await logOf(h, a.instanceId, 'urgent_low');
    expect(urgent.only_recipient).toBeNull();
  });
});

describe('alarm testowy i akcje z aplikacji', () => {
  it('POST /v1/app/device/test-alarm: tylko push właściciela (bez Telegrama i e-maili); bez włączonych alarmów 409; przeglądarka 403', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const off = await phone(h, a, { pushToken: 'fcm-off', alarms: false });
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: off.accessToken })).json.code).toBe('phone_alarms_off');
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: a.token })).json.code).toBe('app_session_required');
    const p = await phone(h, a);
    const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token });
    h.telegram.push({ chatId: '333', name: 'Babcia', text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    await pollTelegram(h.ctx);
    const before = h.telegram.sent.length;

    const t = await h.api('POST', '/v1/app/device/test-alarm', { token: p.accessToken });
    expect(t.status).toBe(202);
    const [row] = await logOf(h, a.instanceId, 'test');
    expect(row).toMatchObject({ telegram: false, email: false, sms: false, push: true });
    await flushAlerts(h.ctx);
    expect(push.sent.map((m) => [m.token, m.data.kind, m.data.level, m.data.key])).toEqual([['fcm-1', 'test', 'alarm', `test-${row.id}`]]);
    expect(h.telegram.sent.length).toBe(before);
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert')).toEqual([]);
    // raz na minutę jak test z panelu
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: p.accessToken })).json.code).toBe('test_throttled');
  });

  it('POST /v1/app/alerts/{id}/act z ekranu alarmu: Zajmuję się i Cofnij jako właściciel (via push); cudzy alarm i zły id 404; przeglądarka 403', async () => {
    h = await createHarness({ env: ENV });
    h.ctx.appPush = new FakeAppPush();
    const a = await family(h);
    const p = await phone(h, a);
    await setReadings(h, a.instanceId, [80, 66, 62]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');

    const ack = await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: p.accessToken, body: { action: 'ack' } });
    expect(ack.status).toBe(200);
    expect(ack.json).toMatchObject({ ok: true, reason: 'acked' });
    expect((await h.ctx.db.query('SELECT acked_by FROM alert_log WHERE id=$1', [row.id])).rows[0].acked_by).toBeTruthy();
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: p.accessToken, body: { action: 'undo' } })).json).toMatchObject({ ok: true, reason: 'undone' });
    expect((await h.ctx.db.query('SELECT action, via FROM alert_events WHERE alert_id=$1 AND action <> $2 ORDER BY id', [row.id, 'delivered'])).rows)
      .toEqual([{ action: 'ack', via: 'push' }, { action: 'undo', via: 'push' }]);

    const other = await family(h);
    const otherPhone = await phone(h, other, { pushToken: 'fcm-other' });
    for (const id of [String(row.id), 'abc', '999999']) {
      expect((await h.api('POST', `/v1/app/alerts/${id}/act`, { token: otherPhone.accessToken, body: { action: 'ack' } })).json.code, id).toBe('alert_not_found');
    }
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: a.token, body: { action: 'ack' } })).json.code).toBe('app_session_required');
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: p.accessToken, body: { action: 'call' } })).status).toBe(422);
  });

  it('panel: lista telefonów mówi, czy telefon ma włączone alarmy', async () => {
    h = await createHarness({ env: ENV });
    const a = await family(h);
    await phone(h, a);
    h.clock.advance(1_000); // kolejność listy = kolejność logowania
    await phone(h, a, { pushToken: 'fcm-2', alarms: false });
    const items = (await h.api('GET', '/v1/me/devices', { token: a.token })).json.items as { alarms: boolean; push: boolean }[];
    expect(items.map((d) => [d.alarms, d.push])).toEqual([[true, true], [false, true]]);
  });
});

describe('„Wycisz ten alarm” (polecenie właściciela 10.10.2026)', () => {
  /** odbiorca Telegram „Tomek” (czat 222): widzi notkę o wyciszeniu i dopisek pod swoją kopią alarmu */
  async function tomek(hh: Harness, a: { token: string }) {
    const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token: a.token });
    hh.telegram.push({ chatId: '222', name: 'Tomek', text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  }
  const lowRule = async (hh: Harness, a: { token: string }) =>
    ((await hh.api('GET', '/v1/me/alerts', { token: a.token })).json.items[0].rules as { rule: string; active: boolean; muted: boolean }[]).find((r) => r.rule === 'low')!;

  it('niski: wyciszony z aplikacji nie ponawia się do końca epizodu, rodzina dostaje notkę; po powrocie do normy kolejny spadek znowu dzwoni', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    await tomek(h, a);

    await setReadings(h, a.instanceId, [80, 66, 62]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');
    expect(push.sent.find((m) => m.data.id === String(row.id))!.data.mute).toBe('🔕 Wycisz ten alarm');
    const tomekCopy = h.telegram.sent.findIndex((m) => m.chatId === '222' && m.text.includes('62')) + 1;
    expect(tomekCopy).toBeGreaterThan(0);

    const toTomek = h.telegram.sent.filter((m) => m.chatId === '222').length;
    const mute = await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: p.accessToken, body: { action: 'mute' } });
    expect(mute.json).toEqual({ ok: true, reason: 'muted', message: 'Wyciszono do końca tego alarmu. Gdy minie i wróci, znowu zadzwoni.' });
    await flushFollowups(h.ctx);
    // Tomek dostał kopię alarmu: dopisek pod nią (bez przycisków akcji) zamiast osobnej wiadomości, jak przy „X zajmuje się”
    const edit = h.telegram.edits.filter((e) => e.chatId === '222' && e.messageId === tomekCopy).at(-1)!;
    expect(edit.text).toMatch(/\n🔕 .+ wycisza alarm do końca \(od \d\d:\d\d\)$/);
    expect(edit.buttons.filter((b) => !b.url)).toEqual([]);
    expect(h.telegram.sent.filter((m) => m.chatId === '222').length).toBe(toTomek);
    expect(await lowRule(h, a)).toMatchObject({ active: true, muted: true });
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: p.accessToken, body: { action: 'mute' } })).json).toMatchObject({ ok: false, reason: 'already' });
    const history = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history as { id: string; events: { action: string; via?: string }[] }[];
    expect(history.find((x) => x.id === String(row.id))!.events.filter((e) => e.action !== 'delivered')).toEqual([expect.objectContaining({ action: 'mute', via: 'push' })]);

    // 3 h niskiego cukru: zwykle ponowienie co 30 min, po wyciszeniu żadnego (i żadnej notki „brak danych”)
    for (let i = 0; i < 6; i++) {
      h.clock.advance(31 * 60_000);
      await setReadings(h, a.instanceId, [64, 63, 62]);
      await evaluateAlerts(h.ctx);
      await flushAlerts(h.ctx);
    }
    expect((await logOf(h, a.instanceId, 'low')).length).toBe(1);

    // powrót do normy kończy epizod (i wyciszenie); nowy spadek = nowy epizod, który dzwoni
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, [95, 110, 120]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(await lowRule(h, a)).toMatchObject({ active: false, muted: false });
    h.clock.advance(30 * 60_000);
    await setReadings(h, a.instanceId, [90, 75, 66]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const rows = await logOf(h, a.instanceId, 'low');
    expect(rows.length).toBe(2);
    expect(push.sent.find((m) => m.data.id === String(rows[1].id))?.data).toMatchObject({ kind: 'alarm', level: 'alarm', mute: '🔕 Wycisz ten alarm' });
  });

  it('bardzo niski cukier i brak danych nie mają „Wycisz” (AUD-007): w alarmie bez przycisku, akcja odrzucona; wyciszony niski nie ucisza bardzo niskiego', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    await setReadings(h, a.instanceId, [70, 60, 50]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [urgent] = await logOf(h, a.instanceId, 'urgent_low');
    const [low] = await logOf(h, a.instanceId, 'low');
    expect(push.sent.map((m) => [m.data.rule, m.data.mute]).sort()).toEqual([['low', '🔕 Wycisz ten alarm'], ['urgent_low', '']]);

    const no = await h.api('POST', `/v1/app/alerts/${urgent.id}/act`, { token: p.accessToken, body: { action: 'mute' } });
    expect(no.json).toEqual({ ok: false, reason: 'not_mutable', message: 'Tego alarmu nie da się wyciszyć do końca. „Zajmuję się” wstrzymuje go na 30 min.' });
    expect((await h.ctx.db.query('SELECT snooze_until FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'urgent_low'])).rows[0].snooze_until).toBeNull();
    expect((await h.api('POST', `/v1/app/alerts/${low.id}/act`, { token: p.accessToken, body: { action: 'mute' } })).json.reason).toBe('muted');

    h.clock.advance(16 * 60_000);
    await setReadings(h, a.instanceId, [52, 51, 50]);
    await evaluateAlerts(h.ctx);
    expect((await logOf(h, a.instanceId, 'urgent_low')).length).toBe(2);
    expect((await logOf(h, a.instanceId, 'low')).length).toBe(1);
  });

  it('przycisk w powiadomieniu (POST /v1/alerts/act z tokenem): Wycisz, potem Cofnij – ponowienia wracają; alarm testowy też da się wyciszyć', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    await setReadings(h, a.instanceId, [80, 66, 62]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');
    const token = push.sent.find((m) => m.data.id === String(row.id))!.data.token;

    // alarm testowy (sesja telefonu ważna 15 min – przed przesunięciem zegara)
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: p.accessToken })).status).toBe(202);
    const [test] = await logOf(h, a.instanceId, 'test');
    await flushAlerts(h.ctx);
    expect(push.sent.find((m) => m.data.id === String(test.id))!.data).toMatchObject({ kind: 'test', mute: '🔕 Wycisz ten alarm' });
    expect((await h.api('POST', `/v1/app/alerts/${test.id}/act`, { token: p.accessToken, body: { action: 'mute' } })).json.reason).toBe('muted');
    expect((await h.ctx.db.query('SELECT snooze_until FROM alert_log WHERE id=$1', [test.id])).rows[0].snooze_until.toISOString()).toBe('9999-12-31T00:00:00.000Z');

    expect((await h.api('POST', '/v1/alerts/act', { body: { token, action: 'mute' } })).json).toMatchObject({ ok: true, reason: 'muted' });
    expect((await h.api('POST', '/v1/alerts/act', { body: { token, action: 'undo' } })).json).toMatchObject({ ok: true, reason: 'undone' });
    expect((await h.ctx.db.query('SELECT snooze_until FROM alert_state WHERE instance_id=$1 AND rule=$2', [a.instanceId, 'low'])).rows[0].snooze_until).toBeNull();
    expect((await h.ctx.db.query('SELECT action, via FROM alert_events WHERE alert_id=$1 AND action <> $2 ORDER BY id', [row.id, 'delivered'])).rows)
      .toEqual([{ action: 'mute', via: 'push' }, { action: 'undo', via: 'push' }]);
    h.clock.advance(31 * 60_000);
    await setReadings(h, a.instanceId, [64, 63, 62]);
    await evaluateAlerts(h.ctx);
    expect((await logOf(h, a.instanceId, 'low')).length).toBe(2);
  });

  it('dyżur: wyciszony alarm nie eskaluje do reszty rodziny', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    await tomek(h, a);
    const owner = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.isOwner).id as string;
    const week = Array.from({ length: 7 }, () => ({ day: owner, night: owner }));
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, urgentAll: false, escalateMin: 10, week } })).status).toBe(200);
    await setReadings(h, a.instanceId, [120, 100, 80, 66]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'low');
    expect(row.only_recipient).toBe(owner);
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: p.accessToken, body: { action: 'mute' } })).json.reason).toBe('muted');
    for (let i = 0; i < 3; i++) {
      h.clock.advance(11 * 60_000);
      await setReadings(h, a.instanceId, [68, 67, 66]);
      await evaluateAlerts(h.ctx);
      await flushAlerts(h.ctx);
    }
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.escalated)).toEqual([false]);
    expect(h.telegram.sent.filter((m) => m.chatId === '222' && m.text.includes('66'))).toEqual([]);
  });
});

describe('zmiana alarmów z aplikacji (przełącznik w panelu)', () => {
  it('domyślnie telefon zmienia reguły; panel blokuje (tylko przeglądarka) → PUT /v1/me/alerts z telefonu 403, akcje i test działają dalej', async () => {
    h = await createHarness({ env: ENV });
    h.ctx.appPush = new FakeAppPush();
    const a = await family(h);
    const p = await phone(h, a);
    const lowOf = async () => ((await h!.api('GET', '/v1/me/alerts', { token: p.accessToken })).json.items[0].rules as { rule: string; threshold: number }[]).find((r) => r.rule === 'low')!;
    expect((await h.api('GET', '/v1/me/alerts', { token: p.accessToken })).json.appEdit).toBe(true);
    const rule = (threshold: number) => ({ rules: [{ rule: 'low', enabled: true, threshold, telegram: true, email: false }] });
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: p.accessToken, body: rule(75) })).status).toBe(200);
    expect((await lowOf()).threshold).toBe(75);

    // telefon nie odblokuje sam siebie; zła treść 422
    expect((await h.api('PUT', '/v1/me/alerts/app-edit', { token: p.accessToken, body: { enabled: true } })).json.code).toBe('panel_session_required');
    expect((await h.api('PUT', '/v1/me/alerts/app-edit', { token: a.token, body: { enabled: 'no' } })).status).toBe(422);
    const off = await h.api('PUT', '/v1/me/alerts/app-edit', { token: a.token, body: { enabled: false } });
    expect(off.status).toBe(200);
    expect(off.json).toEqual({ appEdit: false });
    expect((await h.api('GET', '/v1/me/alerts', { token: p.accessToken })).json.appEdit).toBe(false);
    const blocked = await h.api('PUT', `/v1/me/alerts${a.q}`, { token: p.accessToken, body: rule(80) });
    expect(blocked.status).toBe(403);
    expect(blocked.json.code).toBe('app_edit_disabled');
    expect((await lowOf()).threshold).toBe(75);
    // panel zmienia dalej; telefon dalej wysyła test i działa na alarmach
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: rule(72) })).status).toBe(200);
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: p.accessToken })).status).toBe(202);
    const [test] = await logOf(h, a.instanceId, 'test');
    expect((await h.api('POST', `/v1/app/alerts/${test.id}/act`, { token: p.accessToken, body: { action: 'ack' } })).json.reason).toBe('acked');

    expect((await h.api('PUT', '/v1/me/alerts/app-edit', { token: a.token, body: { enabled: true } })).json).toEqual({ appEdit: true });
    expect((await h.api('PUT', `/v1/me/alerts${a.q}`, { token: p.accessToken, body: rule(70) })).status).toBe(200);
    const aud = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='alerts.app_edit' AND entity_id=$1 ORDER BY id`, [a.accountId])).rows.map((r) => r.meta);
    expect(aud).toEqual([{ enabled: false }, { enabled: true }]);
  });
});

describe('wynik alarmu testowego na tym telefonie (ekran „Ten telefon”)', () => {
  it('GET /v1/app/device → lastTest: null, queued, sent, delivered po potwierdzeniu odbioru, confirmed po „Zajmuję się”; test z kolejki wychodzi w pętli co 15 s', async () => {
    h = await createHarness({ env: ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const p = await phone(h, a);
    const other = await phone(h, a, { pushToken: 'fcm-2' });
    const lastTest = async (token = p.accessToken) => (await h!.api('GET', '/v1/app/device', { token })).json.lastTest;
    expect(await lastTest()).toBeNull();

    // API bez nadawców (jak produkcja): test czeka w kolejce, a pętla `live` (flushQueuedTests) wysyła go bez czekania na tick opieki
    const senders = { telegram: h.ctx.telegram, sms: h.ctx.sms, push: h.ctx.push };
    Object.assign(h.ctx, { telegram: undefined, sms: undefined, push: undefined, appPush: undefined });
    const t = await h.api('POST', '/v1/app/device/test-alarm', { token: p.accessToken });
    expect(t.status).toBe(202);
    expect(await lastTest()).toMatchObject({ id: t.json.id, status: 'queued' });
    Object.assign(h.ctx, senders, { appPush: push });
    h.clock.advance(5_000);
    expect(await flushQueuedTests(h.ctx)).toEqual({ sent: 1, errors: [] });
    expect(await flushQueuedTests(h.ctx)).toEqual({ sent: 0, errors: [] });
    const msg = push.sent.find((m) => m.token === 'fcm-1' && m.data.kind === 'test')!;
    expect(await lastTest()).toMatchObject({ status: 'sent' });
    expect(push.sent.filter((m) => m.data.kind === 'test').map((m) => m.token).sort()).toEqual(['fcm-1', 'fcm-2']);

    h.clock.advance(2_000);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: msg.data.token, device: p.deviceId } })).status).toBe(204);
    const got = await lastTest();
    expect(got).toMatchObject({ status: 'delivered' });
    expect(Date.parse(got.updatedAt) - Date.parse(got.at)).toBe(7_000);
    // drugi telefon nie potwierdził odbioru: jego wynik to dalej `sent`
    expect(await lastTest(other.accessToken)).toMatchObject({ status: 'sent' });
    expect((await h.api('POST', `/v1/app/alerts/${t.json.id}/act`, { token: p.accessToken, body: { action: 'ack' } })).json.reason).toBe('acked');
    expect(await lastTest()).toMatchObject({ status: 'confirmed' });

    // telefon z wyłączonymi alarmami nie dostaje kolejnego testu z panelu: `missed`
    await h.api('PUT', '/v1/app/device', { token: other.accessToken, body: { alarmsEnabled: false } });
    h.clock.advance(61_000);
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    await flushAlerts(h.ctx);
    expect(await lastTest(other.accessToken)).toMatchObject({ status: 'missed' });
    expect(await lastTest()).toMatchObject({ status: 'sent' });
  });
});
