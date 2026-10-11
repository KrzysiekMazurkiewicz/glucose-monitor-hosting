import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppPushResult, AppPushSender } from '../../src/ports.js';
import { evaluateAlerts, flushAlerts, flushBackups, flushFollowups, notifyRecipients, pollTelegram } from '../../src/services/alerts.js';
import { APP_EXPIRY_WARN_DAYS, extendPhoneSession, warnExpiringPhones } from '../../src/services/app-auth.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * Najpierw telefon z aplikacją (polecenie właściciela 11.10.2026: „jak ktoś ma aplikację i Telegram, to idzie tylko do aplikacji, a jak w ciągu 3 minut nie
 * dojdzie – Telegram, a jak nie dojdzie – SMS; po co wysyłać wszędzie naraz”). Telegram nie potwierdza doręczenia i potrzebuje tego samego internetu co
 * aplikacja, więc po czasie z ustawień Telegram i SMS idą razem. Telefon z wyłączonymi powiadomieniami mówi, że alarmu nie pokazał – zapas idzie od razu.
 * Telefon, który odbiera alarmy albo podgląd, nie traci sesji; milczący – e-mail do właściciela przed końcem sesji (potem przestaje dzwonić).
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
const DAY = 86_400_000;
const ANNA_CHAT = '7001';
const ELA_CHAT = '7002';
const ANNA_NUMBER = '+48600100200';

async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `pf${Math.random().toString(36).slice(2, 8)}`;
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

async function linkChat(hh: Harness, token: string, chatId: string, name: string, recipientId?: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token, body: recipientId ? { recipientId } : {} });
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
}

/** Anna (właścicielka): telefon z alarmami, jej Telegram i – na życzenie – SMS; ta sama osoba ma kilka kanałów */
async function anna(hh: Harness, a: { email: string; token: string }, o: { sms?: boolean } = {}) {
  const phone = (await hh.api('POST', '/v1/app/auth/login', {
    body: { email: a.email, password: 'correct horse battery', device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.5.1', label: 'Pixel Anny' } },
  })).json as { accessToken: string; deviceId: string };
  expect((await hh.api('PUT', '/v1/app/device', { token: phone.accessToken, body: { pushToken: 'fcm-anna', alarmsEnabled: true } })).status).toBe(200);
  const owner = (await hh.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.isOwner).id as string;
  await linkChat(hh, a.token, ANNA_CHAT, 'Anna', owner);
  if (o.sms) {
    expect((await hh.api('POST', `/v1/me/alerts/recipients/${owner}/channels`, { token: a.token, body: { kind: 'sms', address: ANNA_NUMBER } })).status).toBe(201);
    await hh.confirmChannels();
  }
  return { phone, owner };
}

const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
/** niski cukier 62 mg/dL: sama reguła `low` (Telegram, SMS i push w domyślnych) */
async function low(hh: Harness, a: { instanceId: string }) {
  await setReadings(hh, a.instanceId, [80, 66, 62]);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  return (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='low' ORDER BY id DESC LIMIT 1`, [a.instanceId])).rows[0] as { id: string };
}
/** doręczenia alarmu tym kanałem; `recipientId` – tylko tej osoby */
const rowsOf = async (hh: Harness, alertId: string, kind: string, recipientId?: string) =>
  (await hh.ctx.db.query(`SELECT status, error, due_at, provider_ref FROM alert_deliveries WHERE alert_id=$1 AND kind=$2 AND ($3::uuid IS NULL OR recipient_id=$3) ORDER BY id`, [alertId, kind, recipientId ?? null])).rows as { status: string; error: string | null; due_at: Date | null; provider_ref: string | null }[];
const toChat = (hh: Harness, chatId: string, from: number) => hh.telegram.sent.slice(from).filter((m) => m.chatId === chatId);
const alarmFor = (push: FakeAppPush, alertId: string) => push.sent.find((m) => m.data.id === String(alertId) && m.data.kind === 'alarm')!;

describe('najpierw telefon z aplikacją, Telegram i SMS jako zapas', () => {
  it('telefon przyjął alarm: Telegram i SMS czekają; bez potwierdzenia po 3 min idą razem, a kopia w Telegramie dostaje „zajmuje się” po kliknięciu w aplikacji', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const { phone } = await anna(h, a, { sms: true });
    const from = h.telegram.sent.length;

    const row = await low(h, a);
    expect(alarmFor(push, row.id).token).toBe('fcm-anna');
    expect(toChat(h, ANNA_CHAT, from)).toEqual([]);
    expect(h.sms.sent.filter((m) => m.to === ANNA_NUMBER)).toEqual([]);
    for (const kind of ['telegram', 'sms']) {
      const [w] = await rowsOf(h, row.id, kind);
      expect(w).toMatchObject({ status: 'waiting', error: null });
      expect(new Date(w!.due_at!).getTime() - h.clock.now().getTime()).toBe(3 * MIN);
    }
    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: any) => x.id === String(row.id));
    expect(hist.deliveries.find((d: any) => d.channel === 'telegram')).toMatchObject({ status: 'waiting', dueAt: expect.any(String) });

    h.clock.advance(2 * MIN);
    expect(await flushBackups(h.ctx)).toEqual({ sent: 0, skipped: 0, errors: [] });
    h.clock.advance(MIN);
    expect(await flushBackups(h.ctx)).toEqual({ sent: 2, skipped: 0, errors: [] });
    const [copy] = toChat(h, ANNA_CHAT, from);
    expect(copy!.text).toContain('62');
    expect(copy!.buttons.map((b) => b.data).filter(Boolean)).toEqual([`a:${row.id}`, `s:${row.id}`]);
    expect(h.sms.sent.filter((m) => m.to === ANNA_NUMBER)).toHaveLength(1);
    const messageId = h.telegram.sent.indexOf(copy!) + 1;
    expect(await rowsOf(h, row.id, 'telegram')).toEqual([expect.objectContaining({ status: 'delivered', error: null, provider_ref: String(messageId) })]);
    expect((await h.ctx.db.query('SELECT delivery FROM alert_log WHERE id=$1', [row.id])).rows[0].delivery.chats).toEqual({ [String(messageId)]: ANNA_CHAT });
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_events WHERE alert_id=$1 AND action='delivered' AND channel='telegram'`, [row.id])).rows[0].n).toBe(1);

    // „Zajmuję się” w aplikacji: kopia zapasowa w Telegramie traci przyciski i dostaje dopisek, jak każda inna kopia
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: phone.accessToken, body: { action: 'ack' } })).json.reason).toBe('acked');
    await flushFollowups(h.ctx);
    const edit = h.telegram.edits.find((e) => e.chatId === ANNA_CHAT && e.messageId === messageId);
    expect(edit?.text).toContain('zajmuje się');
    expect(edit?.buttons.filter((b) => b.data)).toEqual([]);
    expect(await flushBackups(h.ctx)).toEqual({ sent: 0, skipped: 0, errors: [] });
  });

  it('telefon potwierdził odbiór: zapas nie wychodzi; „Zajmuję się” babci z Telegrama – Anna ma notkę na telefonie, nie w Telegramie; „koniec alarmu” tylko na telefon', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const { phone, owner } = await anna(h, a, { sms: true });
    await linkChat(h, a.token, ELA_CHAT, 'Babcia Ela');
    const from = h.telegram.sent.length;

    const row = await low(h, a);
    const [ela] = toChat(h, ELA_CHAT, from);
    expect(ela!.text).toContain('62');
    expect(toChat(h, ANNA_CHAT, from)).toEqual([]);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: alarmFor(push, row.id).data.token, device: phone.deviceId, shown: true } })).status).toBe(204);
    expect((await rowsOf(h, row.id, 'push'))[0]).toMatchObject({ status: 'delivered' });

    h.telegram.push({ chatId: ELA_CHAT, name: 'Babcia Ela', callback: { id: 'cb-1', data: `a:${row.id}`, messageId: h.telegram.sent.indexOf(ela!) + 1 } });
    await pollTelegram(h.ctx);
    await flushFollowups(h.ctx);
    expect(toChat(h, ANNA_CHAT, from)).toEqual([]);
    const note = push.sent.find((m) => m.data.kind === 'note' && m.data.id === String(row.id));
    expect(note?.data.title).toContain('Babcia Ela');

    h.clock.advance(3 * MIN);
    expect(await flushBackups(h.ctx)).toEqual({ sent: 0, skipped: 2, errors: [] });
    expect(await rowsOf(h, row.id, 'telegram', owner)).toEqual([expect.objectContaining({ status: 'skipped', error: 'handled' })]);
    expect(h.sms.sent.filter((m) => m.to === ANNA_NUMBER)).toEqual([]);

    // koniec epizodu: babcia (alarm w Telegramie) dostaje „koniec alarmu” w Telegramie, Anna – tylko na telefonie
    const beforeEnd = h.telegram.sent.length;
    h.clock.advance(5 * MIN);
    await setReadings(h, a.instanceId, [90, 110, 130]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(toChat(h, ELA_CHAT, beforeEnd)).toHaveLength(1);
    expect(toChat(h, ANNA_CHAT, beforeEnd)).toEqual([]);
    expect(push.sent.some((m) => m.data.kind === 'resolved' && m.token === 'fcm-anna')).toBe(true);
  });

  it('telefon opiekuna (babcia z aplikacją i Telegramem): alarm tylko na jej telefon, Telegram czeka; Anna bez telefonu dostaje Telegram od razu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await linkChat(h, a.token, ANNA_CHAT, 'Anna');
    await linkChat(h, a.token, ELA_CHAT, 'Babcia Ela');
    const ela = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.name === 'Babcia Ela').id as string;
    const code = (await h.api('POST', `/v1/me/alerts/recipients/${ela}/app-pairing`, { token: a.token })).json.code as string;
    const paired = (await h.api('POST', '/v1/app/pair', { body: { code, device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.5.1', label: 'Galaxy A15 Babci' } } })).json as { accessToken: string };
    expect((await h.api('PUT', '/v1/app/device', { token: paired.accessToken, body: { pushToken: 'fcm-babcia', alarmsEnabled: true } })).status).toBe(200);
    const from = h.telegram.sent.length;

    const row = await low(h, a);
    expect(alarmFor(push, row.id).token).toBe('fcm-babcia');
    expect(toChat(h, ELA_CHAT, from)).toEqual([]);
    expect(toChat(h, ANNA_CHAT, from)).toHaveLength(1);
    expect(await rowsOf(h, row.id, 'telegram', ela)).toEqual([expect.objectContaining({ status: 'waiting' })]);
    h.clock.advance(3 * MIN);
    expect(await flushBackups(h.ctx)).toEqual({ sent: 1, skipped: 0, errors: [] });
    expect(toChat(h, ELA_CHAT, from)).toHaveLength(1);
  });

  it('telefon nie przyjął alarmu (błąd Firebase): Telegram i SMS od razu, jak dotąd', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await anna(h, a, { sms: true });
    const from = h.telegram.sent.length;
    push.next = [{ ok: false, error: 'failed' }];

    const row = await low(h, a);
    expect(toChat(h, ANNA_CHAT, from)).toHaveLength(1);
    expect(h.sms.sent.filter((m) => m.to === ANNA_NUMBER)).toHaveLength(1);
    expect(await rowsOf(h, row.id, 'telegram')).toEqual([expect.objectContaining({ status: 'delivered' })]);
  });

  it('telefon z wyłączonymi powiadomieniami: odbiór z `shown: false` to doręczenie nieudane, a zapas idzie od razu, bez czekania', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const { phone } = await anna(h, a, { sms: true });
    const from = h.telegram.sent.length;

    const row = await low(h, a);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: alarmFor(push, row.id).data.token, device: phone.deviceId, shown: false } })).status).toBe(204);
    expect(await rowsOf(h, row.id, 'push')).toEqual([expect.objectContaining({ status: 'failed', error: 'notifications_off' })]);
    expect(await flushBackups(h.ctx)).toEqual({ sent: 2, skipped: 0, errors: [] });
    expect(toChat(h, ANNA_CHAT, from)).toHaveLength(1);
    expect(h.sms.sent.filter((m) => m.to === ANNA_NUMBER)).toHaveLength(1);
    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history.find((x: any) => x.id === String(row.id));
    expect(hist.deliveries.find((d: any) => d.channel === 'push')).toMatchObject({ status: 'failed', error: 'notifications_off' });
  });

  it('ustawienie „od razu” (0 min): telefon, Telegram i SMS naraz, jak przed zmianą', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await anna(h, a, { sms: true });
    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: a.token, body: { minutes: 0 } })).status).toBe(200);
    const from = h.telegram.sent.length;

    const row = await low(h, a);
    expect(alarmFor(push, row.id)).toBeDefined();
    expect(toChat(h, ANNA_CHAT, from)).toHaveLength(1);
    expect(h.sms.sent.filter((m) => m.to === ANNA_NUMBER)).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_deliveries WHERE alert_id=$1 AND status='waiting'`, [row.id])).rows[0].n).toBe(0);
  });

  it('notki rodziny (dyżury, limit SMS): osoba z telefonem dostaje je tylko na telefon; przy „od razu” – także w Telegramie', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await anna(h, a);
    await linkChat(h, a.token, ELA_CHAT, 'Babcia Ela');
    const accountId = (await h.ctx.db.query('SELECT id FROM accounts WHERE email=$1', [a.email])).rows[0].id as string;
    const from = h.telegram.sent.length;

    expect(await notifyRecipients(h.ctx, accountId, null, { build: () => ({ html: '<b>Dyżur</b>\nTomek od 19:00', title: 'Dyżur' }) })).toBe(2);
    expect(toChat(h, ANNA_CHAT, from)).toEqual([]);
    expect(toChat(h, ELA_CHAT, from)).toHaveLength(1);
    expect(push.sent.filter((m) => m.data.kind === 'note' && m.token === 'fcm-anna')).toHaveLength(1);

    expect((await h.api('PUT', '/v1/me/alerts/sms-fallback', { token: a.token, body: { minutes: 0 } })).status).toBe(200);
    expect(await notifyRecipients(h.ctx, accountId, null, { build: () => ({ html: '<b>Dyżur</b>\nAnna od 7:00', title: 'Dyżur' }) })).toBe(3);
    expect(toChat(h, ANNA_CHAT, from)).toHaveLength(1);
  });
});

describe('telefon, który odbiera alarmy, nie traci sesji; milczący – e-mail przed końcem', () => {
  const expiresOf = async (hh: Harness, deviceId: string) => new Date((await hh.ctx.db.query('SELECT refresh_expires_at FROM app_devices WHERE id=$1', [deviceId])).rows[0].refresh_expires_at).getTime();

  it('odbiór alarmu i pobranie podglądu przesuwają sesję (raz na dobę); sesja po terminie się nie wskrzesza', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const { phone } = await anna(h, a);
    await h.ctx.db.query('UPDATE app_devices SET refresh_expires_at=$2 WHERE id=$1', [phone.deviceId, new Date(h.clock.now().getTime() + 10 * DAY)]);

    const row = await low(h, a);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: alarmFor(push, row.id).data.token, device: phone.deviceId } })).status).toBe(204);
    const extended = await expiresOf(h, phone.deviceId);
    expect(extended).toBe(h.clock.now().getTime() + 90 * DAY);

    // podgląd na blokadzie: ten sam dzień – bez zapisu; po dwóch dniach – znowu 90 dni od teraz
    const live = (await h.api('POST', '/v1/app/device/live-token', { token: phone.accessToken })).json.token as string;
    h.clock.advance(60 * MIN);
    expect((await h.api('GET', '/v1/app/live', { token: live })).status).toBe(200);
    expect(await expiresOf(h, phone.deviceId)).toBe(extended);
    h.clock.advance(2 * DAY);
    expect((await h.api('GET', '/v1/app/live', { token: live })).status).toBe(200);
    expect(await expiresOf(h, phone.deviceId)).toBe(h.clock.now().getTime() + 90 * DAY);

    // sesja już po terminie (telefon dowiedział się, że jest wylogowany) albo telefon odłączony: nic się nie wskrzesza
    const past = new Date(h.clock.now().getTime() - MIN);
    await h.ctx.db.query('UPDATE app_devices SET refresh_expires_at=$2 WHERE id=$1', [phone.deviceId, past]);
    expect(await extendPhoneSession(h.ctx.db, phone.deviceId, h.clock.now())).toBe(false);
    expect(await expiresOf(h, phone.deviceId)).toBe(past.getTime());
    const soon = new Date(h.clock.now().getTime() + DAY);
    await h.ctx.db.query('UPDATE app_devices SET refresh_expires_at=$2, revoked_at=$3 WHERE id=$1', [phone.deviceId, soon, h.clock.now()]);
    expect(await extendPhoneSession(h.ctx.db, phone.deviceId, h.clock.now())).toBe(false);
    expect(await expiresOf(h, phone.deviceId)).toBe(soon.getTime());
  });

  it(`telefon z alarmami, który milczy: e-mail do właściciela ${APP_EXPIRY_WARN_DAYS} dni przed końcem sesji, raz na termin; bez alarmów albo odłączony – bez e-maila`, async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const { phone } = await anna(h, a);
    const mails = async () => (await h!.ctx.db.query(`SELECT to_email, payload FROM email_outbox WHERE template='app_phone_expiring' ORDER BY id`)).rows as { to_email: string; payload: any }[];
    expect(await warnExpiringPhones(h.ctx)).toBe(0);

    const until = new Date(h.clock.now().getTime() + 6 * DAY);
    await h.ctx.db.query('UPDATE app_devices SET refresh_expires_at=$2 WHERE id=$1', [phone.deviceId, until]);
    expect(await warnExpiringPhones(h.ctx)).toBe(1);
    expect(await warnExpiringPhones(h.ctx)).toBe(0);
    expect(await mails()).toEqual([{ to_email: a.email, payload: expect.objectContaining({ phone: 'Pixel Anny', recipient: '', until: until.toISOString(), locale: 'pl' }) }]);

    // telefon znowu się odezwał (sesja przesunięta), a potem znowu zamilkł: nowy termin – nowe ostrzeżenie
    const later = new Date(h.clock.now().getTime() + 5 * DAY);
    await h.ctx.db.query('UPDATE app_devices SET refresh_expires_at=$2 WHERE id=$1', [phone.deviceId, later]);
    expect(await warnExpiringPhones(h.ctx)).toBe(1);

    // alarmy wyłączone albo telefon odłączony: nic nie przestanie dzwonić, więc bez e-maila
    await h.ctx.db.query('UPDATE app_devices SET refresh_expires_at=$2, alarms_enabled=false WHERE id=$1', [phone.deviceId, new Date(h.clock.now().getTime() + 4 * DAY)]);
    expect(await warnExpiringPhones(h.ctx)).toBe(0);
    await h.ctx.db.query('UPDATE app_devices SET alarms_enabled=true, revoked_at=$2 WHERE id=$1', [phone.deviceId, h.clock.now()]);
    expect(await warnExpiringPhones(h.ctx)).toBe(0);
    expect(await mails()).toHaveLength(2);
  });
});
