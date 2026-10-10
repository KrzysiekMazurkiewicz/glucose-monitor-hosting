import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { twilioSignature } from '../../src/infra/twilio.js';
import { generateVapidKeys, WebPushSender } from '../../src/infra/web-push.js';
import { ensurePushChannel, prunePushChannel } from '../../src/services/alert-channels.js';
import { withTx } from '../../src/db.js';
import { actWithToken, evaluateAlerts, flushAlerts, handleSmsInbound, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { flushOutbox } from '../../src/services/outbox.js';
import { eraseAccount } from '../../src/services/retention.js';
import { CHANNELS_ENV, createHarness, TEST_TWILIO_TOKEN, TEST_VAPID, type Harness } from '../helpers/harness.js';

/*
 * Kanały alarmów (P15), poprawki po niezależnym przeglądzie QA (qa-p15): ścieżki wielokanałowe, które zestaw integratora nie pokrywał. Każdy test opisuje
 * zachowanie POPRAWNE; numery Q to ustalenia przeglądu. Wzorce testów pochodzą z przeglądu (scenariusze QA-n), przepisane na konwencje repozytorium.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `qa${Math.random().toString(36).slice(2, 8)}`;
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
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;
const recipientsOf = async (hh: Harness, token: string) => (await hh.api('GET', '/v1/me/alerts', { token })).json.recipients as any[];
async function joinTelegram(hh: Harness, token: string, chatId: string, name: string, recipientId?: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token, ...(recipientId ? { body: { recipientId } } : {}) });
  expect(link.status).toBe(200);
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
}
/** wiadomości-alarmy do czatu (mają przyciski; powitanie po /start ich nie ma) */
const alarmsTo = (hh: Harness, chat: string) => hh.telegram.sent.filter((m) => m.chatId === chat && m.buttons.length > 0);
const rules = (hh: Harness, token: string, q: string, list: object[]) => hh.api('PUT', `/v1/me/alerts${q}`, { token, body: { rules: list } });
/** tylko „bardzo niski” (52 mg/dL to też „niski”: bez wyłączenia „niski” w jednym alarmie byłyby dwa wiersze) */
const onlyUrgentLow = (extra: Record<string, unknown> = {}) => [{ rule: 'urgent_low', enabled: true, telegram: true, email: false, ...extra }, { rule: 'low', enabled: false, telegram: true, email: false }];
/** tylko „niski” (64 mg/dL); „bardzo niski” wyłączony, żeby w jednym alarmie nie powstały dwa wiersze */
const onlyLow = (extra: Record<string, unknown> = {}) => [{ rule: 'low', enabled: true, telegram: true, email: false, sms: false, push: false, ...extra }, { rule: 'urgent_low', enabled: false, telegram: true, email: false }];
/** Dyżury: osoba `recipientId` ma dyżur przez cały tydzień (eskalacja po 10 min) */
const onDuty = async (hh: Harness, token: string, recipientId: string) => {
  const week = Array.from({ length: 7 }, () => ({ day: recipientId, night: recipientId }));
  expect((await hh.api('PUT', '/v1/me/shifts', { token, body: { enabled: true, urgentAll: false, escalateMin: 10, week } })).status).toBe(200);
};

describe('Q1: osoba z dwoma czatami Telegrama', () => {
  it('alarm dochodzi na OBA czaty tej samej osoby (drugi nie jest po cichu pomijany przez skrót delivery.tg)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    const kamil = (await recipientsOf(h, a.token))[0].id as string;
    await joinTelegram(h, a.token, '999', 'Kamil', kamil); // zmiana konta Telegram: drugi czat tej samej osoby
    expect((await recipientsOf(h, a.token))[0].channels.filter((c: any) => c.kind === 'telegram')).toHaveLength(2);
    expect((await rules(h, a.token, a.q, onlyUrgentLow())).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect({ stary: alarmsTo(h, '111').length, nowy: alarmsTo(h, '999').length }).toEqual({ stary: 1, nowy: 1 });
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'sent', delivered: 'Kamil · Telegram' });
  });

  it('wiersz sprzed kanałów (delivery tylko z `tg`) nadal pomija odbiorcę, który już dostał, a ponawia tylko tego, który nie dostał', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    await joinTelegram(h, a.token, '222', 'Ola');
    const [kamil, ola] = await recipientsOf(h, a.token);
    expect((await rules(h, a.token, a.q, onlyUrgentLow())).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    // jak po restarcie orchestratora ze starego kodu: Kamil dostał w pierwszej próbie, Ola padła chwilowo (ten wiersz nie ma `ch`)
    await h.ctx.db.query(
      `UPDATE alert_log SET attempts=1, next_attempt_at=$2, delivery=$3::jsonb WHERE instance_id=$1 AND rule='urgent_low'`,
      [a.instanceId, new Date(h.clock.now().getTime() - 1000), JSON.stringify({ tg: { [kamil.id]: 'ok', [ola.id]: 'failed' }, names: ['Kamil'], messages: { '1': 'x' }, chats: { '1': '111' } })],
    );
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '111')).toHaveLength(0); // Kamil już dostał
    expect(alarmsTo(h, '222')).toHaveLength(1);
  });
});

describe('Q2: kanał Telegram usunięty w panelu nie wraca', () => {
  it('po usunięciu kanału (DELETE …/channels/{id}) następny alarm nie odtwarza go z chat_id i nic nie idzie na stary czat', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    const rec = (await recipientsOf(h, a.token))[0];
    const tg = rec.channels.find((c: any) => c.kind === 'telegram');
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${rec.id}/channels/${tg.id}`, { token: a.token })).status).toBe(204);
    expect((await recipientsOf(h, a.token))[0].channels).toHaveLength(0);
    expect((await h.ctx.db.query('SELECT chat_id FROM alert_recipients WHERE id=$1', [rec.id])).rows[0].chat_id).toBeNull();
    expect((await rules(h, a.token, a.q, onlyUrgentLow())).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect({ odtworzoneKanaly: (await recipientsOf(h, a.token))[0].channels.filter((c: any) => c.kind === 'telegram').length, alarmyNaUsuniety: alarmsTo(h, '111').length }).toEqual({ odtworzoneKanaly: 0, alarmyNaUsuniety: 0 });
  });

  it('usunięcie jednego z dwóch czatów tej samej osoby zostawia drugi (chat_id zeruje się tylko dla usuniętego adresu)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    const kamil = (await recipientsOf(h, a.token))[0].id as string;
    await joinTelegram(h, a.token, '999', 'Kamil', kamil);
    const chans = (await recipientsOf(h, a.token))[0].channels.filter((c: any) => c.kind === 'telegram') as { id: string }[];
    const second = (await h.ctx.db.query(`SELECT id FROM alert_channels WHERE recipient_id=$1 AND address='999'`, [kamil])).rows[0].id as string;
    expect(chans).toHaveLength(2);
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${kamil}/channels/${second}`, { token: a.token })).status).toBe(204);
    expect((await h.ctx.db.query('SELECT chat_id FROM alert_recipients WHERE id=$1', [kamil])).rows[0].chat_id).toBe('111'); // pierwszy czat zostaje
    expect((await rules(h, a.token, a.q, onlyUrgentLow())).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect({ stary: alarmsTo(h, '111').length, usuniety: alarmsTo(h, '999').length }).toEqual({ stary: 1, usuniety: 0 });
  });
});

describe('Q5: link „do istniejącej osoby” otwarty z czatu, który ma już inna osoba konta', () => {
  it('pollTelegram nie rzuca: odmawia z wyjaśnieniem, nie zużywa kodu, reszta paczki idzie raz, a z innego czatu ten sam link działa', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil'); // osoba X, czat 111
    const y = await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } });
    await h.confirmChannels();
    expect(y.status).toBe(201);
    const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token, body: { recipientId: y.json.id } });
    const code = new URL(link.json.url).searchParams.get('start')!;
    h.telegram.push({ chatId: '111', name: 'Kamil', text: `/start ${code}` }); // link Oli otwarty z czatu Kamila
    h.telegram.push({ chatId: '555', name: 'Obcy', text: '/start' }); // reszta paczki
    const before = h.telegram.sent.length;
    expect(await pollTelegram(h.ctx)).toEqual({ updates: 2, linked: 0 });
    const answers = h.telegram.sent.slice(before);
    expect(answers.filter((m) => m.chatId === '111')).toHaveLength(1);
    expect(answers.find((m) => m.chatId === '111')!.text).toContain('Kamil'); // wskazuje, kto ma ten czat
    expect(answers.filter((m) => m.chatId === '555')).toHaveLength(1); // reszta paczki odpowiedziana RAZ
    expect((await pollTelegram(h.ctx)).updates).toBe(0); // offset się przesunął: nic nie idzie drugi raz
    expect((await h.ctx.db.query('SELECT 1 FROM alert_channels WHERE kind=$1 AND address=$2', ['telegram', '111'])).rowCount).toBe(1); // czat Kamila bez zmian

    h.telegram.push({ chatId: '333', name: 'Ola', text: `/start ${code}` }); // kod nie został zużyty
    expect((await pollTelegram(h.ctx)).linked).toBe(1);
    const ola = (await recipientsOf(h, a.token)).find((r) => r.name === 'Ola');
    expect(ola.channels.map((c: any) => c.kind).sort()).toEqual(['sms', 'telegram']);
  });

  it('wiadomość, której obsługa rzuca, nie zatrzymuje reszty paczki ani przesunięcia offsetu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const realSend = h.telegram.send.bind(h.telegram);
    // CONTRACT CHANGE (QA R2 / Q5): wiadomość, która rzuca BŁĘDEM TRWAŁYM (naruszenie ograniczenia, 23505), nie blokuje paczki; dawniej rzucał zwykły Error('network down'), który po
    // poprawce R2 jest rodzaju „nieznany” i wraca (zachowanie nieznanych i przejściowych błędów: osobne testy niżej)
    h.telegram.send = (async (chatId: string, ...rest: any[]) => { if (chatId === 'boom') throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }); return (realSend as any)(chatId, ...rest); }) as typeof h.telegram.send;
    const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token });
    h.telegram.push({ chatId: 'boom', name: 'Wadliwy', text: '/start' }); // obsługa rzuca przy odpowiedzi
    h.telegram.push({ chatId: '222', name: 'Ola', text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
    expect(await pollTelegram(h.ctx)).toEqual({ updates: 2, linked: 1 });
    expect((await pollTelegram(h.ctx)).updates).toBe(0);
  });
});

describe('R2 / Q5: błąd przejściowy przy obsłudze aktualizacji bota nie gubi potwierdzenia', () => {
  /** alarm „bardzo niski” z przyciskami w czacie 111; zwraca id alarmu i numer wiadomości z przyciskami */
  async function alarmWithButtons(hh: Harness) {
    const a = await trial(hh);
    await joinTelegram(hh, a.token, '111', 'Kamil');
    expect((await rules(hh, a.token, a.q, onlyUrgentLow())).status).toBe(200);
    await setReadings(hh, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(hh.ctx);
    await flushAlerts(hh.ctx);
    const logId = (await logOf(hh, a.instanceId, 'urgent_low'))[0].id as string;
    const messageId = hh.telegram.sent.findIndex((m) => m.chatId === '111' && m.buttons.length > 0) + 1;
    return { a, logId, messageId };
  }
  const press = (hh: Harness, logId: string, messageId: number, id = 'cb1') => hh.telegram.push({ chatId: '111', name: 'Kamil', callback: { id, data: `a:${logId}`, messageId } });
  const ackedBy = async (hh: Harness, instanceId: string) => (await hh.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='urgent_low'`, [instanceId])).rows[0].acked_by;
  const offsetOf = async (hh: Harness) => Number((await hh.ctx.db.query(`SELECT value FROM admin_settings WHERE key='telegram_offset'`)).rows[0]?.value?.offset ?? 0);

  it('chwilowy błąd dokładnie przy „Zajmuję się” (zwykły wyjątek raz): pierwsze odpytanie rzuca, aktualizacja zostaje, następne potwierdza alarm', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a, logId, messageId } = await alarmWithButtons(h);
    let boom = true;
    h.ctx.hooks = { afterAlertButtonLock: async () => { if (boom) { boom = false; throw new Error('transient db error'); } } };
    press(h, logId, messageId);
    const before = await offsetOf(h);
    await expect(pollTelegram(h.ctx)).rejects.toThrow('transient db error');
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    expect(await offsetOf(h)).toBe(before); // aktualizacja nie jest potwierdzona u Telegrama
    expect(await pollTelegram(h.ctx)).toMatchObject({ updates: 1 }); // kolejne odpytanie bota
    expect(await ackedBy(h, a.instanceId)).toBe('Kamil');
    expect((await pollTelegram(h.ctx)).updates).toBe(0);
  });

  it('błąd przejściowy (deadlock 40P01) wraca przy każdym odpytaniu, a wcześniejsze aktualizacje paczki nie są powtarzane; po ustaniu błędu potwierdzenie wchodzi', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a, logId, messageId } = await alarmWithButtons(h);
    let failures = 5;
    h.ctx.hooks = { afterAlertButtonLock: async () => { if (failures-- > 0) throw Object.assign(new Error('deadlock detected'), { code: '40P01' }); } };
    h.telegram.push({ chatId: '555', name: 'Obcy', text: '/start' }); // pierwsza w paczce: odpowiedź wychodzi raz
    press(h, logId, messageId);
    const welcomes = () => h!.telegram.sent.filter((m) => m.chatId === '555').length;
    for (let i = 0; i < 5; i++) await expect(pollTelegram(h.ctx)).rejects.toThrow('deadlock detected'); // więcej niż porzuca błąd nieznany (2)
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    expect(welcomes()).toBe(1); // offset przesunięty do aktualizacji z przyciskiem: pierwsza nie wraca
    expect(await pollTelegram(h.ctx)).toMatchObject({ updates: 1 });
    expect(await ackedBy(h, a.instanceId)).toBe('Kamil');
    expect(welcomes()).toBe(1);
  });

  it('błąd przejściowy nie blokuje bota na zawsze: po 30 nieudanych odpytaniach aktualizacja jest porzucana z błędem w logu i reszta paczki idzie dalej', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a, logId, messageId } = await alarmWithButtons(h);
    const errors: any[] = [];
    h.ctx.log.error = ((o: unknown) => { errors.push(o); }) as typeof h.ctx.log.error;
    h.ctx.hooks = { afterAlertButtonLock: async () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); } };
    press(h, logId, messageId);
    h.telegram.push({ chatId: '555', name: 'Obcy', text: '/start' }); // następna w paczce
    for (let i = 0; i < 30; i++) await expect(pollTelegram(h.ctx)).rejects.toThrow('statement timeout');
    expect(await pollTelegram(h.ctx)).toMatchObject({ updates: 2 });
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    expect(h.telegram.sent.filter((m) => m.chatId === '555')).toHaveLength(1);
    expect(errors).toEqual([expect.objectContaining({ kind: 'transient', attempt: 31 })]);
    expect((await pollTelegram(h.ctx)).updates).toBe(0);
  });

  it('błąd trwały (naruszenie ograniczenia 23505) nie wraca: aktualizacja jest porzucana od razu, reszta paczki i offset idą dalej', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a, logId, messageId } = await alarmWithButtons(h);
    h.ctx.hooks = { afterAlertButtonLock: async () => { throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }); } };
    press(h, logId, messageId);
    h.telegram.push({ chatId: '555', name: 'Obcy', text: '/start' });
    expect(await pollTelegram(h.ctx)).toMatchObject({ updates: 2 });
    expect(h.telegram.sent.filter((m) => m.chatId === '555')).toHaveLength(1);
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    expect((await pollTelegram(h.ctx)).updates).toBe(0);
  });

  it('błąd nieznanego rodzaju wraca dwa razy, za trzecim razem aktualizacja jest porzucana (zatruta wiadomość nie zatrzymuje bota)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a, logId, messageId } = await alarmWithButtons(h);
    h.ctx.hooks = { afterAlertButtonLock: async () => { throw new Error('something unexpected'); } };
    press(h, logId, messageId);
    await expect(pollTelegram(h.ctx)).rejects.toThrow('something unexpected');
    await expect(pollTelegram(h.ctx)).rejects.toThrow('something unexpected');
    expect(await pollTelegram(h.ctx)).toMatchObject({ updates: 1 }); // trzecia próba: porzucona
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    expect((await pollTelegram(h.ctx)).updates).toBe(0);
  });
});

describe('Q4: jednostka odbiorcy przy instancji z instanceSettings.units', () => {
  it('odbiorca z units=mmol dostaje „2.9 mmol/L”, także gdy instancja ma instanceSettings.units=mg/dl (zamówienie z sekcją „dostosuj”), a właściciel nadal mg/dL', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain: `qa${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' }, instanceSettings: { units: 'mg/dl' } },
    });
    expect(r.status).toBe(202);
    await h.queue.drain();
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${r.json.subscriptionId}`;
    expect((await h.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
    await joinTelegram(h, u.token, '111', 'Mama');
    const tata = (await h.api('POST', '/v1/me/alerts/recipients', { token: u.token, body: { name: 'Tata', locale: 'en', units: 'mmol', channel: { kind: 'email', address: 'tata@example.test' } } })).json.id as string;
    await h.confirmChannels();
    await joinTelegram(h, u.token, '222', 'Tata', tata);
    expect((await rules(h, u.token, q, onlyUrgentLow())).status).toBe(200);
    await setReadings(h, r.json.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '222')[0]!.text).toContain('2.9 mmol/L');
    expect(alarmsTo(h, '222')[0]!.text).not.toContain('mg/dL');
    expect(alarmsTo(h, '111')[0]!.text).toContain('52 mg/dL'); // osoba i właściciel zostają przy jednostce instancji
  });
});

describe('Q6: odpowiedź SMS „1” nie ginie po chwilowym błędzie obsługi', () => {
  const postSms = (hh: Harness, params: Record<string, string>) => hh.app.inject({
    method: 'POST', url: '/v1/webhooks/twilio/sms', payload: new URLSearchParams(params).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', params) },
  });
  /** alarm „bardzo niski” wysłany SMS-em do Oli (odpowiedź „1” jest dozwolona przez 12 h od doręczenia) */
  async function smsAlarm(hh: Harness) {
    const a = await trial(hh);
    expect((await hh.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await hh.confirmChannels();
    expect((await rules(hh, a.token, a.q, onlyUrgentLow({ sms: true, push: false }))).status).toBe(200);
    await setReadings(hh, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(hh.ctx);
    await flushAlerts(hh.ctx);
    return a;
  }
  const ackedBy = async (hh: Harness, instanceId: string) => (await hh.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='urgent_low'`, [instanceId])).rows[0].acked_by;
  const inbound = async (hh: Harness) => (await hh.ctx.db.query('SELECT provider_ref, handled FROM sms_inbound ORDER BY at')).rows as { provider_ref: string; handled: string }[];

  it('błąd w trakcie obsługi zwalnia MessageSid: ponowienie webhooka przez Twilio (ten sam MessageSid) potwierdza alarm', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await smsAlarm(h);
    let boom = true;
    h.ctx.hooks = { afterAlertButtonLock: async () => { if (boom) { boom = false; throw new Error('transient db error'); } } };
    const reply = { MessageSid: 'SMretry1', From: '+48600100200', Body: '1' };
    expect((await postSms(h, reply)).statusCode).toBe(500); // Twilio dostaje błąd i może ponowić
    expect(await inbound(h)).toEqual([]); // po błędzie nie zostaje „pending” zasłaniające MessageSid
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    expect((await postSms(h, reply)).statusCode).toBe(200); // ponowienie
    expect(await ackedBy(h, a.instanceId)).toBe('Ola');
    const rows = await inbound(h);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.handled.startsWith('ack:')).toBe(true);
  });

  it('zwykłe ponowienie już obsłużonej odpowiedzi nadal jest „duplicate” (jedno potwierdzenie)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await smsAlarm(h);
    const reply = { MessageSid: 'SMonce', From: '+48600100200', Body: '1' };
    expect((await handleSmsInbound(h.ctx, { sid: reply.MessageSid, from: reply.From, body: reply.Body })).handled.startsWith('ack:')).toBe(true);
    expect(await handleSmsInbound(h.ctx, { sid: reply.MessageSid, from: reply.From, body: reply.Body })).toEqual({ handled: 'duplicate' });
    expect(await ackedBy(h, a.instanceId)).toBe('Ola');
  });

  it('świeży „pending” (obsługa trwa w innym procesie) zostaje „duplicate”, a „pending” po awarii procesu (starszy niż minuta) jest przejmowany', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await smsAlarm(h);
    const seed = (sid: string, at: Date) => h!.ctx.db.query(`INSERT INTO sms_inbound(provider_ref, from_number, body, handled, at) VALUES ($1,'+48600100200','1','pending',$2)`, [sid, at]);
    await seed('SMfresh', new Date(h.clock.now().getTime() - 5_000));
    expect(await handleSmsInbound(h.ctx, { sid: 'SMfresh', from: '+48600100200', body: '1' })).toEqual({ handled: 'duplicate' });
    expect(await ackedBy(h, a.instanceId)).toBeNull();
    await seed('SMstuck', new Date(h.clock.now().getTime() - 5 * 60_000)); // proces padł w trakcie obsługi
    expect((await handleSmsInbound(h.ctx, { sid: 'SMstuck', from: '+48600100200', body: '1' })).handled.startsWith('ack:')).toBe(true);
    expect(await ackedBy(h, a.instanceId)).toBe('Ola');
    expect((await inbound(h)).find((r) => r.provider_ref === 'SMstuck')!.handled.startsWith('ack:')).toBe(true);
  });
});

describe('Q8: Dyżury a reguły bez kanału odbiorców i dyżurny bez kanału dla reguły', () => {
  it('reguła z samym e-mailem: „koniec alarmu” nie zostawia pustego wiersza „skipped” w historii (jak dotąd)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await rules(h, a.token, a.q, onlyLow({ telegram: false, email: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '111')).toHaveLength(0);
    await setReadings(h, a.instanceId, [80, 90, 100, 110]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'resolved')).toEqual([]);
  });

  it('reguła z samym e-mailem przy włączonych Dyżurach: alarm NIE jest kierowany do osoby, która i tak go nie dostanie', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    await onDuty(h, a.token, (await recipientsOf(h, a.token))[0].id);
    expect((await rules(h, a.token, a.q, onlyLow({ telegram: false, email: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.only_recipient)).toEqual([null]);
    expect((await h.ctx.db.query(`SELECT routed_to FROM alert_state WHERE instance_id=$1 AND rule='low'`, [a.instanceId])).rows[0].routed_to).toBeNull();
  });

  it('dyżurny z żywym kanałem dla reguły nadal dostaje alarm sam (rodzina czeka na eskalację)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    await joinTelegram(h, a.token, '222', 'Ola');
    const [kamil] = await recipientsOf(h, a.token);
    await onDuty(h, a.token, kamil.id);
    expect((await rules(h, a.token, a.q, onlyLow())).status).toBe(200);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect({ dyzurny: alarmsTo(h, '111').length, rodzina: alarmsTo(h, '222').length }).toEqual({ dyzurny: 1, rodzina: 0 });
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.only_recipient)).toEqual([kamil.id]);
  });

  it('dyżurny bez kanału dla reguły (ma tylko SMS, reguła jest tylko na Telegram) nie opóźnia rodziny: alarm idzie do wszystkich od razu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '222', 'Ola');
    const kamil = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48500100200' } } })).json.id as string;
    await h.confirmChannels();
    await onDuty(h, a.token, kamil);
    expect((await rules(h, a.token, a.q, onlyLow())).status).toBe(200); // Kamil ma tylko SMS, a „niski” jest tylko na Telegram
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '222')).toHaveLength(1); // w pierwszym ticku, bez czekania na eskalację
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.only_recipient)).toEqual([null]);
  });

  it('dyżurny tylko z e-mailem (reguła ma e-mail i Telegram): e-mail nie jest kanałem pilnym, więc alarm nie czeka na niego przez escalateMin, rodzina dostaje od razu (QA R2)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '222', 'Ola');
    const kamil = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'email', address: 'kamil@example.test' } } })).json.id as string;
    await h.confirmChannels();
    await onDuty(h, a.token, kamil);
    expect((await rules(h, a.token, a.q, onlyLow({ email: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '222')).toHaveLength(1); // w pierwszym ticku
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.only_recipient)).toEqual([null]);
    await flushOutbox(h.ctx);
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert' && m.to === 'kamil@example.test')).toHaveLength(1); // jego e-mail wychodzi jak każdemu odbiorcy
  });

  it('dyżurny z Telegramem i e-mailem nadal dostaje alarm sam (jego e-mail idzie razem z Telegramem), rodzina czeka na eskalację', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    await joinTelegram(h, a.token, '222', 'Ola');
    const [kamil] = await recipientsOf(h, a.token);
    expect((await h.api('POST', `/v1/me/alerts/recipients/${kamil.id}/channels`, { token: a.token, body: { kind: 'email', address: 'kamil@example.test' } })).status).toBe(201);
    await h.confirmChannels();
    await onDuty(h, a.token, kamil.id);
    expect((await rules(h, a.token, a.q, onlyLow({ email: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect({ kamil: alarmsTo(h, '111').length, ola: alarmsTo(h, '222').length }).toEqual({ kamil: 1, ola: 0 });
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.only_recipient)).toEqual([kamil.id]);
  });

  it('dyżurny, którego jedyny kanał (SMS) padł na stałe: kanał wyłączony, osoba wyciszona, rodzina dostaje przy następnym ticku (eskalacja)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '222', 'Ola');
    const kamil = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Kamil', channel: { kind: 'sms', address: '+48500100200' } } })).json.id as string;
    await h.confirmChannels();
    await onDuty(h, a.token, kamil);
    expect((await rules(h, a.token, a.q, onlyLow({ sms: true }))).status).toBe(200);
    h.sms.invalid.add('+48500100200');
    let ticks = 0;
    while (alarmsTo(h, '222').length === 0 && ticks < 15) {
      if (ticks > 0) h.clock.advance(60_000);
      await setReadings(h, a.instanceId, [100, 80, 66, 64]);
      await evaluateAlerts(h.ctx);
      await flushAlerts(h.ctx);
      ticks++;
    }
    expect(ticks).toBe(2); // pierwszy tick: SMS do dyżurnego odpada (zły numer), drugi: eskalacja do wszystkich
    const rec = (await recipientsOf(h, a.token)).find((r) => r.id === kamil);
    expect(rec.enabled).toBe(false);
    expect(rec.channels[0].failed).toBeTruthy();
  });
});

describe('Q9: ten sam adres e-mail u właściciela i u odbiorcy', () => {
  const mailsTo = (hh: Harness, address: string) => hh.mailer.sent.filter((m) => m.template === 'glucose_alert' && m.to.toLowerCase() === address.toLowerCase());

  it('alarm idzie na ten adres jednym listem: od odbiorcy, z linkiem „Zajmuję się” (wielkość liter w adresie nie ma znaczenia)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: a.email.toUpperCase() } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await rules(h, a.token, a.q, onlyLow({ telegram: false, email: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    await flushOutbox(h.ctx);
    const mails = mailsTo(h, a.email);
    expect(mails).toHaveLength(1);
    expect(String(mails[0]!.payload.ackUrl)).toContain('/alerts/act?token=');
    expect((await logOf(h, a.instanceId, 'low'))[0]).toMatchObject({ status: 'sent', delivered: 'Ja · e-mail' });
  });

  it('test z panelu: też jeden list na ten adres', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: a.email } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    await flushOutbox(h.ctx);
    expect(mailsTo(h, a.email)).toHaveLength(1);
  });

  it('kanał e-mail odbiorcy wyłączony: list właściciela nadal wychodzi (jeden), a odbiorca z innym adresem dostaje swój', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const me = (await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: a.email } } })).json;
    await h.confirmChannels();
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${me.id}/channels/${me.channels[0].id}`, { token: a.token, body: { enabled: false } })).status).toBe(200);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Tata', channel: { kind: 'email', address: 'tata@example.test' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    await flushOutbox(h.ctx);
    expect({ wlasciciel: mailsTo(h, a.email).length, tata: mailsTo(h, 'tata@example.test').length }).toEqual({ wlasciciel: 1, tata: 1 });
    expect(mailsTo(h, a.email)[0]!.payload.ackUrl).toBeUndefined(); // list właściciela jest bez linku, bo nie ma kanału odbiorcy
  });
});

describe('Q17: wyścig zapisu nowego urządzenia push z wyrejestrowaniem ostatniego (to samo konto)', () => {
  const KEYS = { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }; // prawdziwy punkt P-256 (zapis sprawdza krzywą; QA Q18)
  const FCM = 'https://fcm.googleapis.com/fcm/send';
  const pushChannels = async (hh: Harness, accountId: string) => (await hh.ctx.db.query(`SELECT c.enabled, c.failed_at FROM alert_channels c JOIN alert_recipients r ON r.id=c.recipient_id WHERE r.account_id=$1 AND c.kind='push'`, [accountId])).rows as { enabled: boolean; failed_at: Date | null }[];
  const endpointsOf = async (hh: Harness, accountId: string) => (await hh.ctx.db.query('SELECT endpoint FROM push_subscriptions WHERE account_id=$1', [accountId])).rows.map((r) => r.endpoint as string);
  const insertDevice = (c: { query: (sql: string, p?: unknown[]) => Promise<unknown> }, accountId: string, endpoint: string) =>
    c.query(`INSERT INTO push_subscriptions(account_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES ($1,$2,$3,$4,'qa',now(),now())`, [accountId, endpoint, KEYS.p256dh, KEYS.auth]);

  it('prune zaczyna po commicie zapisu i widzi nowe urządzenie: kanał push zostaje (przeplot na prawdziwych ensurePushChannel i prunePushChannel)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/inter-d1`, keys: KEYS, device: 'QA' } })).status).toBe(200);
    const c1 = await h.ctx.db.connect();
    const c2 = await h.ctx.db.connect();
    try {
      await c1.query('BEGIN');
      await c2.query('BEGIN');
      // transakcja 1 = PUT nowego urządzenia: wiersz subskrypcji i ensurePushChannel
      await insertDevice(c1, a.accountId, `${FCM}/inter-d2`);
      await ensurePushChannel(c1, a.accountId, h.clock.now());
      // transakcja 2 = DELETE ostatniego widocznego urządzenia: prunePushChannel czeka na blokadzie właściciela, aż transakcja 1 się zatwierdzi
      await c2.query('DELETE FROM push_subscriptions WHERE account_id=$1 AND endpoint=$2', [a.accountId, `${FCM}/inter-d1`]);
      const pruned = prunePushChannel(c2, a.accountId);
      await new Promise((r) => setTimeout(r, 300));
      await c1.query('COMMIT');
      await pruned;
      await c2.query('COMMIT');
    } finally {
      c1.release();
      c2.release();
    }
    expect(await endpointsOf(h, a.accountId)).toEqual([`${FCM}/inter-d2`]);
    expect(await pushChannels(h, a.accountId)).toEqual([{ enabled: true, failed_at: null }]);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.push.devices).toBe(1);
  });

  it('prune zatwierdzony przed zapisem: ensurePushChannel odtwarza kanał dla nowego urządzenia', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/inter-d1`, keys: KEYS, device: 'QA' } })).status).toBe(200);
    const c1 = await h.ctx.db.connect();
    const c2 = await h.ctx.db.connect();
    try {
      await c2.query('BEGIN');
      await c2.query('DELETE FROM push_subscriptions WHERE account_id=$1 AND endpoint=$2', [a.accountId, `${FCM}/inter-d1`]);
      await prunePushChannel(c2, a.accountId); // transakcja 2 trzyma blokadę właściciela
      await c1.query('BEGIN');
      await insertDevice(c1, a.accountId, `${FCM}/inter-d2`);
      const ensured = ensurePushChannel(c1, a.accountId, h.clock.now()); // czeka, aż transakcja 2 skończy
      await new Promise((r) => setTimeout(r, 300));
      await c2.query('COMMIT');
      await ensured;
      await c1.query('COMMIT');
    } finally {
      c1.release();
      c2.release();
    }
    expect(await endpointsOf(h, a.accountId)).toEqual([`${FCM}/inter-d2`]);
    expect(await pushChannels(h, a.accountId)).toEqual([{ enabled: true, failed_at: null }]);
  });

  it('zwykłe wyrejestrowanie ostatniego urządzenia zostawia kanał push z ustawieniami (AUD-026), a konto bez właściciela nie rzuca', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    await prunePushChannel(h.ctx.db, a.accountId); // jeszcze nie ma odbiorcy-właściciela
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/solo`, keys: KEYS, device: 'QA' } })).status).toBe(200);
    expect(await pushChannels(h, a.accountId)).toHaveLength(1);
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/solo` } })).status).toBe(204);
    // CONTRACT CHANGE (AUD-026): kanał zostaje („bez urządzeń” w GET /v1/me/alerts); dotąd znikał razem z ostatnim urządzeniem
    expect(await pushChannels(h, a.accountId)).toEqual([{ enabled: true, failed_at: null }]);
  });
});

describe('Q18: urządzenie push z kluczem, który nie jest punktem P-256', () => {
  it('wiersz sprzed sprawdzenia przy zapisie: wysyłka kończy się „gone” bez żadnego żądania HTTP, urządzenie znika, alarm nie czeka pięciu ponowień w kolejce', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const calls: string[] = [];
    h.ctx.push = new WebPushSender({ publicKey: TEST_VAPID.publicKey, privateKey: TEST_VAPID.privateKey, subject: 'mailto:ops@example.test' }, (async (url: string) => { calls.push(url); return new Response(null, { status: 201 }); }) as unknown as typeof fetch);
    // zapis przez API odrzuca taki klucz (422), więc wiersz powstaje „starym kodem”: wprost w bazie
    await h.ctx.db.query(`INSERT INTO push_subscriptions(account_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES ($1,$2,$3,$4,'stary',now(),now())`, [a.accountId, 'https://fcm.googleapis.com/fcm/send/bogus-key', 'B'.repeat(87), 'a'.repeat(22)]);
    await ensurePushChannel(h.ctx.db, a.accountId, h.clock.now());
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ push: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, a.instanceId, 'urgent_low');
    expect(row.status).not.toBe('queued'); // bez ponowień: błąd klucza to wyrok trwały
    expect(row.attempts).toBe(1);
    expect(calls).toEqual([]);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rows[0].n).toBe(0);
  });
});

describe('Q14: kanał opcjonalny z błędną konfiguracją nie zatrzymuje serwera', () => {
  const smsPost = (hh: Harness, params: Record<string, string>, sig: string) => hh.app.inject({ method: 'POST', url: '/v1/webhooks/twilio/sms', payload: new URLSearchParams(params).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig } });

  it('niepełne PUSH_VAPID_* i literówka w TWILIO_ACCOUNT_SID: serwer startuje, panel mówi „niepełna konfiguracja”, push i SMS są niedostępne, a alarm idzie Telegramem', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, PUSH_VAPID_PRIVATE_KEY: '', TWILIO_ACCOUNT_SID: 'AC123' } });
    expect(h.ctx.config.channelIssues).toEqual({
      push: { problem: 'incomplete', variables: ['PUSH_VAPID_PRIVATE_KEY'] },
      sms: { problem: 'invalid', variables: ['TWILIO_ACCOUNT_SID'] },
    });
    const a = await trial(h);
    const channels = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels;
    // CONTRACT CHANGE (plan-mobile.md B6, 10.10.2026): `phones` – telefony z aplikacją, które dostają alarmy kanałem push właściciela także bez Web Push
    expect(channels.push).toEqual({ available: false, misconfigured: true, publicKey: null, devices: 0, phones: 0 });
    expect(channels.sms).toMatchObject({ available: false, misconfigured: true });
    expect((await h.api('GET', '/v1/me/onboarding', { token: a.token })).json.channels).toMatchObject({ push: false, sms: false });
    // push: 409 (jak serwer bez kluczy), webhook Twilio: bez tokenu nie da się zweryfikować podpisu = 400
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) } } })).json.code).toBe('push_not_configured');
    const reply = { MessageSid: 'SMx', From: '+48600100200', Body: '1' };
    expect((await smsPost(h, reply, twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', reply))).statusCode).toBe(400);
    // reszta działa: Telegram dostaje alarm
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ sms: true, push: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '111')).toHaveLength(1);
    expect(h.sms.sent).toEqual([]);
    expect(h.push.sent).toEqual([]);
  });

  it('błędny PUBLIC_API_URL wyłącza SMS (podpis webhooków liczy się z tego adresu), a push zostaje; poprawna konfiguracja nie ma „misconfigured”', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, PUBLIC_API_URL: 'api.example.test' } });
    const a = await trial(h);
    const channels = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels;
    expect(channels.sms).toMatchObject({ available: false, misconfigured: true });
    expect(channels.push).toMatchObject({ available: true, misconfigured: false });
    await h.close();
    h = await createHarness({ env: CHANNELS_ENV });
    const b = await trial(h);
    const ok = (await h.api('GET', '/v1/me/alerts', { token: b.token })).json.channels;
    expect(ok.sms).toMatchObject({ available: true, misconfigured: false });
    expect(ok.push).toMatchObject({ available: true, misconfigured: false });
  });
});

describe('Dodatkowe scenariusze z przeglądu QA (od początku zielone, zostają jako ochrona przed regresją)', () => {
  const smsPost = (hh: Harness, params: Record<string, string>) => hh.app.inject({
    method: 'POST', url: '/v1/webhooks/twilio/sms', payload: new URLSearchParams(params).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', params) },
  });

  it('QA-5: trzy równoległe przebiegi flushAlerts na alarmie wielokanałowym wysyłają każdy kanał dokładnie raz', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ sms: true, push: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await Promise.all([flushAlerts(h.ctx), flushAlerts(h.ctx), flushAlerts(h.ctx)]);
    expect(alarmsTo(h, '111')).toHaveLength(1);
    expect(h.sms.sent).toHaveLength(1);
  });

  it('QA-6: chwilowy błąd SMS ponawia tylko SMS (Telegram bez dubla), a koszt SMS liczy się raz', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ sms: true }))).status).toBe(200);
    h.sms.failing.add('+48600100200');
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    expect(await flushAlerts(h.ctx)).toMatchObject({ retrying: 1 });
    h.sms.failing.clear();
    h.clock.advance(31_000);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '111')).toHaveLength(1);
    expect(h.sms.sent).toHaveLength(1);
    // ZMIANA (PR-12, decyzja właściciela 8.10.2026): koszt SMS zapisany raz (jeden wiersz doręczenia), ale bardzo niski idzie poza limitem planu,
    // więc licznik panelu go nie liczy (wcześniej: used = 1)
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_deliveries WHERE kind='sms' AND status IN ('sent','delivered','confirmed')`)).rows[0].n).toBe(1);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.sms.used).toBe(0);
  });

  it('QA-13: anonimizacja konta (eraseAccount) usuwa odbiorców, kanały i doręczenia', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ sms: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect((await smsPost(h, { MessageSid: 'SMx1', From: '+48600100200', Body: '1' })).statusCode).toBe(200);
    await withTx(h.ctx.db, (tx) => eraseAccount(tx, a.accountId, h!.clock.now()));
    const count = async (table: string) => (await h!.ctx.db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;
    expect({ recipients: await count('alert_recipients'), channels: await count('alert_channels'), deliveries: await count('alert_deliveries'), followups: await count('alert_followups') }).toEqual({ recipients: 0, channels: 0, deliveries: 0, followups: 0 });
  });

  it('QA-15: dwa potwierdzenia z różnych kanałów w tej samej chwili (token push i odpowiedź SMS) dają jedno „ack”', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await h.confirmChannels();
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/qa-race-device', keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }, device: 'iPhone' } })).status).toBe(200);
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ sms: true, push: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const token = h.push.sent.find((p) => p.payload.kind === 'alert')!.payload.token as string;
    const [viaPush, viaSms] = await Promise.all([actWithToken(h.ctx, { token, action: 'ack' }), smsPost(h, { MessageSid: 'SMrace1', From: '+48600100200', Body: '1' })]);
    expect(viaSms.statusCode).toBe(200);
    expect(viaPush).toBeTruthy();
    expect((await h.ctx.db.query(`SELECT via FROM alert_events WHERE action='ack'`)).rows).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].acked_by).toBeTruthy();
  });
});

describe('R2 (IB2 x P15): odbiorca-właściciel a „odbiorcy idą za językiem konta”', () => {
  const FCM = 'https://fcm.googleapis.com/fcm/send';
  const otherLanguage = async (hh: Harness, accountId: string) => ((await hh.ctx.db.query('SELECT locale FROM accounts WHERE id=$1', [accountId])).rows[0].locale as string).startsWith('pl') ? 'de' : 'pl';
  const putLocale = (hh: Harness, token: string, body: Record<string, unknown>) => hh.api('PUT', '/v1/me/locale', { token, body });
  const addDevice = (hh: Harness, token: string) => hh.api('PUT', '/v1/me/push-subscriptions', { token, body: { endpoint: `${FCM}/ib2-${randomUUID()}`, keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }, device: 'QA' } });

  it('konto z samym urządzeniem push (jedyny odbiorca = właściciel): zmiana języka konta nie pyta o „odbiorców, którzy idą za kontem”', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    expect((await addDevice(h, a.token)).status).toBe(200);
    expect((await recipientsOf(h, a.token)).map((r) => r.isOwner)).toEqual([true]);
    const language = await otherLanguage(h, a.accountId);
    const r = await putLocale(h, a.token, { localePrefs: { language } });
    expect(r.status).toBe(200);
    expect((await h.ctx.db.query('SELECT locale FROM accounts WHERE id=$1', [a.accountId])).rows[0].locale).toBe(language);
  });

  it('liczy się tylko ktoś inny: z właścicielem i jedną osobą pytanie dotyczy 1 osoby, a „keep” przypina język tej osoby, nie właściciela', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    expect((await addDevice(h, a.token)).status).toBe(200);
    await joinTelegram(h, a.token, '111', 'Kamil');
    const before = (await h.ctx.db.query('SELECT locale FROM accounts WHERE id=$1', [a.accountId])).rows[0].locale as string;
    const language = await otherLanguage(h, a.accountId);
    const asked = await putLocale(h, a.token, { localePrefs: { language } });
    expect(asked.status).toBe(409);
    expect(asked.json).toMatchObject({ code: 'recipients_follow_account', recipientsFollowing: 1 });
    expect((await putLocale(h, a.token, { localePrefs: { language }, followers: 'keep' })).status).toBe(200);
    const rows = (await h.ctx.db.query('SELECT name, is_owner, locale FROM alert_recipients WHERE account_id=$1 ORDER BY is_owner DESC', [a.accountId])).rows as { name: string; is_owner: boolean; locale: string | null }[];
    expect(rows.map((r) => [r.is_owner, r.locale])).toEqual([[true, null], [false, before]]); // właściciel idzie za kontem, Kamil zostaje przy dawnym języku
  });
});

describe('R2: scenariusze uzupełniające z drugiego przeglądu QA (Q4, Q6, Q9, Q14, Q17)', () => {
  const FCM = 'https://fcm.googleapis.com/fcm/send';
  const keys = () => ({ p256dh: generateVapidKeys().publicKey, auth: Buffer.from(randomUUID().replace(/-/g, ''), 'hex').subarray(0, 16).toString('base64url') });
  const put = (hh: Harness, token: string, endpoint: string) => hh.api('PUT', '/v1/me/push-subscriptions', { token, body: { endpoint, keys: keys(), device: 'QA' } });
  const del = (hh: Harness, token: string, endpoint: string) => hh.api('DELETE', '/v1/me/push-subscriptions', { token, body: { endpoint } });
  const pushChannels = async (hh: Harness, accountId: string) => (await hh.ctx.db.query(`SELECT c.enabled FROM alert_channels c JOIN alert_recipients r ON r.id=c.recipient_id WHERE r.account_id=$1 AND c.kind='push'`, [accountId])).rows;
  const deviceCount = async (hh: Harness, accountId: string) => (await hh.ctx.db.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE account_id=$1', [accountId])).rows[0].n as number;
  const smsPost = (hh: Harness, params: Record<string, string>) => hh.app.inject({
    method: 'POST', url: '/v1/webhooks/twilio/sms', payload: new URLSearchParams(params).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(TEST_TWILIO_TOKEN, 'https://api.example.test/v1/webhooks/twilio/sms', params) },
  });

  it('Q17: 30 równoległych zapisów i usunięć urządzeń na jednym koncie nie wiesza się i kończy z kanałem push zgodnym z urządzeniami', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await h.signup();
    const t0 = Date.now();
    const ops = Array.from({ length: 30 }, (_, i) => (i % 3 === 2 ? del(h!, a.token, `${FCM}/n-${i - 1}`) : put(h!, a.token, `${FCM}/n-${i}`)));
    const res = await Promise.all(ops);
    expect(res.every((r) => r.status === 200 || r.status === 204)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect((await pushChannels(h, a.accountId)).length).toBe((await deviceCount(h, a.accountId)) > 0 ? 1 : 0);
  });

  it('Q6: to samo żądanie SMS dwa razy NARAZ (Twilio ponawia szybko): jedna obsługa, jedno ack, drugie „duplicate”', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48600100200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ sms: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const reply = { MessageSid: 'SMconc1', From: '+48600100200', Body: '1' };
    const [r1, r2] = await Promise.all([smsPost(h, reply), smsPost(h, reply)]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect((await h.ctx.db.query(`SELECT via FROM alert_events WHERE action='ack'`)).rows).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT handled FROM sms_inbound WHERE provider_ref='SMconc1'`)).rows).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT acked_by FROM alert_state WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows[0].acked_by).toBe('Ola');
  });

  it('Q9: właściciel dodany jako odbiorca z innym zapisem adresu (wielkie litery, spacje) dostaje jeden list z linkiem; adres z plusem to INNY adres (osobny list)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    const [local, domain] = a.email.split('@');
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: `  ${a.email.toUpperCase()} ` } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Plus', channel: { kind: 'email', address: `${local}+alarmy@${domain}` } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', `/v1/me/alerts/test${a.q}`, { token: a.token })).status).toBe(202);
    await flushOutbox(h.ctx);
    const to = h.mailer.sent.filter((m) => m.template === 'glucose_alert').map((m) => m.to.toLowerCase());
    expect(to.filter((x) => x === a.email.toLowerCase())).toHaveLength(1);
    expect(to.filter((x) => x === `${local}+alarmy@${domain}`.toLowerCase())).toHaveLength(1);
    expect(String(h.mailer.sent.find((m) => m.template === 'glucose_alert' && m.to.toLowerCase() === a.email.toLowerCase())!.payload.ackUrl ?? '')).toMatch(/#\/alerts\/act\?token=/);
  });

  it('Q4: odbiorca z mg/dL przy instancji w mmol dostaje mg/dL, a właściciel z units=mmol przy instancji mg/dL dostaje mmol/L także w tytule push', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const mmol = await h.signup();
    const r = await h.api('POST', '/v1/checkout', {
      token: mmol.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain: `qa${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' }, instanceSettings: { units: 'mmol' } },
    });
    expect(r.status).toBe(202);
    await h.queue.drain();
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${r.json.subscriptionId}`;
    expect((await h.api('PUT', `/v1/me/alerts${q}`, { token: mmol.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
    const ola = (await h.api('POST', '/v1/me/alerts/recipients', { token: mmol.token, body: { name: 'Ola', units: 'mg/dl', channel: { kind: 'email', address: 'ola@example.test' } } })).json.id as string;
    await h.confirmChannels();
    await joinTelegram(h, mmol.token, '222', 'Ola', ola);
    expect((await rules(h, mmol.token, q, onlyUrgentLow())).status).toBe(200);
    await setReadings(h, r.json.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '222')[0]!.text).toContain('52 mg/dL');
    const b = await trial(h); // instancja w mg/dL
    expect((await put(h, b.token, `${FCM}/units`)).status).toBe(200);
    const owner = (await recipientsOf(h, b.token))[0].id as string;
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${owner}`, { token: b.token, body: { units: 'mmol' } })).status).toBe(200);
    expect((await rules(h, b.token, b.q, onlyUrgentLow({ sms: false, push: true }))).status).toBe(200);
    await setReadings(h, b.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(String(h.push.sent.find((p) => p.payload.kind === 'alert')!.payload.title)).toMatch(/2[.,]9 mmol\/L/);
  });

  it('Q14: błędny PUBLIC_API_URL przy poprawnym VAPID: push działa, a adres przycisków w powiadomieniu wraca do APP_URL', async () => {
    h = await createHarness({ env: { PUSH_VAPID_PUBLIC_KEY: TEST_VAPID.publicKey, PUSH_VAPID_PRIVATE_KEY: TEST_VAPID.privateKey, PUSH_VAPID_SUBJECT: 'mailto:ops@example.test', PUBLIC_API_URL: 'api.example.test' } });
    expect(h.config.publicApiUrl).toBe(h.config.appUrl.replace(/\/+$/, ''));
    const a = await trial(h);
    expect((await put(h, a.token, `${FCM}/cfg`)).status).toBe(200);
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ push: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(h.push.sent.find((p) => p.payload.kind === 'alert')!.payload.act).toBe(`${h.config.appUrl.replace(/\/+$/, '')}/v1/alerts/act`);
  });

  it('Q14: kanał push wyłączony błędną konfiguracją PO zarejestrowaniu urządzeń: alarm idzie Telegramem, panel mówi misconfigured, a push nie wychodzi', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    expect((await put(h, a.token, `${FCM}/cfg2`)).status).toBe(200);
    // „restart z błędnym env”: push niedostępny, w configu zapisany problem
    h.ctx.config.push = { publicKey: null, privateKey: null, subject: null };
    h.ctx.config.channelIssues = { push: { problem: 'incomplete', variables: ['PUSH_VAPID_SUBJECT'] } };
    const channels = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels;
    expect(channels.push).toMatchObject({ available: false, misconfigured: true, publicKey: null, devices: 1 });
    expect((await h.api('GET', '/v1/me/onboarding', { token: a.token })).json).toMatchObject({ pushPublicKey: null, channels: { push: false } });
    expect((await rules(h, a.token, a.q, onlyUrgentLow({ email: true, push: true }))).status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(alarmsTo(h, '111')).toHaveLength(1);
    expect(h.push.sent).toHaveLength(0);
  });
});

describe('Dyżury: eskalacja „do wszystkich” obejmuje też e-maile odbiorców (nie-właścicieli)', () => {
  const mailsTo = (hh: Harness, address: string) => hh.mailer.sent.filter((m) => m.template === 'glucose_alert' && m.to.toLowerCase() === address.toLowerCase());
  /** konto z dyżurnym Kamilem (Telegram) i Babcią tylko z e-mailem; reguła „niski” z Telegramem i e-mailem; alarm routowany do Kamila */
  async function family(hh: Harness, o: { owner?: boolean; ruleEmail?: boolean; ola?: boolean } = {}) {
    const a = await trial(hh);
    await joinTelegram(hh, a.token, '111', 'Kamil');
    const kamil = (await recipientsOf(hh, a.token))[0].id as string;
    if (o.ola) await joinTelegram(hh, a.token, '222', 'Ola');
    expect((await hh.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    await hh.confirmChannels();
    if (o.owner) expect((await hh.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: a.email } } })).status).toBe(201);
    await hh.confirmChannels();
    await onDuty(hh, a.token, kamil);
    expect((await rules(hh, a.token, a.q, onlyLow({ email: o.ruleEmail ?? true }))).status).toBe(200);
    return { a, kamil };
  }
  /** jeden tik orchestratora: odczyty „świeże” w bieżącej chwili zegara testu, ewaluacja, wysyłka, outbox */
  async function tick(hh: Harness, instanceId: string, advanceMs = 0) {
    hh.clock.advance(advanceMs);
    await setReadings(hh, instanceId, [100, 80, 66, 64]);
    await evaluateAlerts(hh.ctx);
    await flushAlerts(hh.ctx);
    await flushOutbox(hh.ctx);
  }
  const escRow = async (hh: Harness, instanceId: string) => (await logOf(hh, instanceId, 'low')).find((r) => r.escalated);

  it('początkowo tylko dyżurny (i e-mail konta); po escalateMin bez potwierdzenia e-mail Babci wychodzi dokładnie raz, z linkiem „Zajmuję się”, a e-mail właściciela się nie powtarza', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a, kamil } = await family(h);
    await tick(h, a.instanceId);
    expect((await logOf(h, a.instanceId, 'low')).map((r) => [r.only_recipient, r.escalated, r.email])).toEqual([[kamil, false, true]]);
    expect({ kamil: alarmsTo(h, '111').length, babcia: mailsTo(h, 'babcia@example.test').length, wlasciciel: mailsTo(h, a.email).length }).toEqual({ kamil: 1, babcia: 0, wlasciciel: 1 });

    await tick(h, a.instanceId, 11 * 60_000); // escalateMin = 10, nikt nie potwierdził
    const rows = await logOf(h, a.instanceId, 'low');
    expect(rows.map((r) => [r.only_recipient, r.escalated, r.email])).toEqual([[kamil, false, true], [null, true, true]]);
    const babcia = mailsTo(h, 'babcia@example.test');
    expect(babcia).toHaveLength(1);
    expect(String(babcia[0]!.payload.ackUrl)).toMatch(/#\/alerts\/act\?token=/);
    expect(mailsTo(h, a.email)).toHaveLength(1); // właściciel dostał e-mail konta z pierwszym alarmem i nie dostaje drugiego
    expect(alarmsTo(h, '111')).toHaveLength(2); // dyżurny dostaje ponowiony alarm jak dotąd
    expect(rows[1].delivered).toContain('Babcia');
    expect((await h.ctx.db.query(`SELECT kind, status FROM alert_deliveries WHERE alert_id=$1 AND recipient_name='Babcia'`, [rows[1].id])).rows).toEqual([{ kind: 'email', status: 'sent' }]);

    await tick(h, a.instanceId, 60_000); // powtórka tiku: ani drugiej eskalacji, ani drugiego e-maila
    expect((await logOf(h, a.instanceId, 'low'))).toHaveLength(2);
    expect({ babcia: mailsTo(h, 'babcia@example.test').length, wlasciciel: mailsTo(h, a.email).length }).toEqual({ babcia: 1, wlasciciel: 1 });
  });

  it('potwierdzenie dyżurnego przed eskalacją: nie ma eskalacji, więc Babcia nie dostaje nic', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a } = await family(h);
    await tick(h, a.instanceId);
    const logId = (await logOf(h, a.instanceId, 'low'))[0].id as string;
    const messageId = h.telegram.sent.findIndex((m) => m.chatId === '111' && m.buttons.length > 0) + 1;
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cbe1', data: `a:${logId}`, messageId } });
    await pollTelegram(h.ctx);
    await tick(h, a.instanceId, 11 * 60_000);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);
    expect(mailsTo(h, 'babcia@example.test')).toHaveLength(0);
  });

  it('właściciel dodany jako odbiorca z tym samym adresem (jak w Q9): jego skrzynka dostaje jeden list z pierwszym alarmem, eskalacja nie dubluje, Babcia dostaje swój', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a } = await family(h, { owner: true });
    await tick(h, a.instanceId);
    expect(mailsTo(h, a.email)).toHaveLength(1);
    await tick(h, a.instanceId, 11 * 60_000);
    expect({ babcia: mailsTo(h, 'babcia@example.test').length, wlasciciel: mailsTo(h, a.email).length }).toEqual({ babcia: 1, wlasciciel: 1 });
  });

  it('reguła bez e-maila: eskalacja nie wysyła żadnych listów (jak dotąd)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a } = await family(h, { ruleEmail: false });
    await tick(h, a.instanceId);
    await tick(h, a.instanceId, 11 * 60_000);
    expect((await logOf(h, a.instanceId, 'low')).map((r) => [r.escalated, r.email])).toEqual([[false, false], [true, false]]);
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert')).toHaveLength(0);
  });

  it('ponowienia wiersza eskalacji (Telegram jednej osoby „failing”) nie dublują listów: po 5 próbach `partial`, Babcia i właściciel po jednym liście, Telegram dyżurnego dwa razy', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a } = await family(h, { ola: true });
    await tick(h, a.instanceId);
    h.telegram.failing.add('222'); // Telegram Oli nie przyjmuje alarmu
    await tick(h, a.instanceId, 11 * 60_000);
    expect(await escRow(h, a.instanceId)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(mailsTo(h, 'babcia@example.test')).toHaveLength(1); // list wyszedł w pierwszej próbie
    for (let i = 0; i < 4; i++) {
      h.clock.advance(5 * 60_000);
      await flushAlerts(h.ctx);
      await flushOutbox(h.ctx);
    }
    expect(await escRow(h, a.instanceId)).toMatchObject({ status: 'partial', attempts: 5 });
    expect({ babcia: mailsTo(h, 'babcia@example.test').length, wlasciciel: mailsTo(h, a.email).length, kamilTg: alarmsTo(h, '111').length, olaTg: alarmsTo(h, '222').length })
      .toEqual({ babcia: 1, wlasciciel: 1, kamilTg: 2, olaTg: 0 });
  });

  it('ten sam wiersz, gdy Telegram Oli wraca przed końcem prób: `sent` w 4. próbie, Ola dostaje alarm raz, a Babcia nadal ma jeden list', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a } = await family(h, { ola: true });
    await tick(h, a.instanceId);
    h.telegram.failing.add('222');
    await tick(h, a.instanceId, 11 * 60_000);
    for (let i = 0; i < 2; i++) {
      h.clock.advance(5 * 60_000);
      await flushAlerts(h.ctx);
    }
    h.telegram.failing.delete('222');
    h.clock.advance(5 * 60_000);
    await flushAlerts(h.ctx);
    await flushOutbox(h.ctx);
    expect(await escRow(h, a.instanceId)).toMatchObject({ status: 'sent', attempts: 4 });
    expect({ babcia: mailsTo(h, 'babcia@example.test').length, kamilTg: alarmsTo(h, '111').length, olaTg: alarmsTo(h, '222').length }).toEqual({ babcia: 1, kamilTg: 2, olaTg: 1 });
  });

  it('jedynym celem wiersza eskalacji jest pominięty e-mail właściciela (dyżurny wyłączył Telegram): wiersz kończy się jako `skipped` (nie `queued`, nie `failed`), a kolejne tiki nie tworzą ani wierszy, ani listów', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    await joinTelegram(h, a.token, '111', 'Kamil');
    const kamil = (await recipientsOf(h, a.token))[0];
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ja', channel: { kind: 'email', address: a.email } } })).status).toBe(201);
    await h.confirmChannels();
    await onDuty(h, a.token, kamil.id);
    expect((await rules(h, a.token, a.q, onlyLow({ email: true }))).status).toBe(200);
    await tick(h, a.instanceId);
    expect(alarmsTo(h, '111')).toHaveLength(1);
    const telegram = kamil.channels.find((c: any) => c.kind === 'telegram');
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/${kamil.id}/channels/${telegram.id}`, { token: a.token, body: { enabled: false } })).status).toBe(200);
    await tick(h, a.instanceId, 11 * 60_000);
    expect(await escRow(h, a.instanceId)).toMatchObject({ status: 'skipped', escalated: true });
    expect(mailsTo(h, a.email)).toHaveLength(1);
    const rows = (await logOf(h, a.instanceId, 'low')).length;
    for (let i = 0; i < 5; i++) await tick(h, a.instanceId, 60_000);
    expect((await logOf(h, a.instanceId, 'low')).length).toBe(rows);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_log WHERE status='queued'`)).rows[0].n).toBe(0);
    expect(mailsTo(h, a.email)).toHaveLength(1);
  });

  it('właściciel (is_owner: urządzenie push i kanał e-mail z adresem konta) jako dyżurny: pierwszy alarm to push i jeden list przez kanał, eskalacja drugi push, list pominięty; do skrzynki łącznie jeden, Babcia jeden', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/own1', keys: { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) }, device: 'QA' } })).status).toBe(200);
    const owner = (await h.ctx.db.query('SELECT id FROM alert_recipients WHERE account_id=$1 AND is_owner', [a.accountId])).rows[0].id as string;
    expect((await h.api('POST', `/v1/me/alerts/recipients/${owner}/channels`, { token: a.token, body: { kind: 'email', address: a.email } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    await h.confirmChannels();
    await onDuty(h, a.token, owner);
    expect((await rules(h, a.token, a.q, onlyLow({ telegram: false, push: true, email: true }))).status).toBe(200);
    await tick(h, a.instanceId);
    expect((await logOf(h, a.instanceId, 'low')).map((r) => r.only_recipient)).toEqual([owner]);
    expect(h.push.sent).toHaveLength(1);
    expect(mailsTo(h, a.email)).toHaveLength(1); // list przez kanał odbiorcy-właściciela (z linkiem), e-mail konta o tym samym adresie się nie dubluje
    await tick(h, a.instanceId, 11 * 60_000);
    expect({ wlasciciel: mailsTo(h, a.email).length, babcia: mailsTo(h, 'babcia@example.test').length, push: h.push.sent.length }).toEqual({ wlasciciel: 1, babcia: 1, push: 2 });
  });

  it('po eskalacji jest dokładnie jedna zwykła powtórka (low: co 30 min), po jednym liście na adres na wiersz, bez drugiej eskalacji i lawiny; potwierdzenie z linku w liście Babci zatrzymuje powtórki', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const { a } = await family(h);
    await tick(h, a.instanceId);
    await tick(h, a.instanceId, 11 * 60_000); // eskalacja
    for (let i = 0; i < 35; i++) await tick(h, a.instanceId, 60_000); // powtórka 30 min po eskalacji
    const rows = await logOf(h, a.instanceId, 'low');
    expect(rows.map((r) => [!!r.only_recipient, r.escalated])).toEqual([[true, false], [false, true], [false, false]]);
    const perAlert = new Map<string, number>();
    for (const r of (await h.ctx.db.query(`SELECT to_email, dedupe_key FROM email_outbox WHERE template='glucose_alert'`)).rows) {
      const key = `${r.to_email}|${String(r.dedupe_key).split(':')[1]}`; // adres | id alarmu (klucz: alert:<id> albo alert:<id>:<kanał>)
      perAlert.set(key, (perAlert.get(key) ?? 0) + 1);
    }
    expect([...perAlert.values()].every((n) => n === 1)).toBe(true);
    // Babcia klika „Zajmuję się” w liście z eskalacji: powtórki ustają
    const mail = mailsTo(h, 'babcia@example.test')[0]!;
    const token = new URLSearchParams(new URL(String(mail.payload.ackUrl)).hash.split('?')[1]).get('token')!;
    expect((await h.api('POST', '/v1/alerts/act', { body: { token, action: 'ack' } })).status).toBe(200);
    const before = (await logOf(h, a.instanceId, 'low')).length;
    for (let i = 0; i < 40; i++) await tick(h, a.instanceId, 60_000);
    expect((await logOf(h, a.instanceId, 'low')).length).toBe(before);
  }, 120_000);
});
