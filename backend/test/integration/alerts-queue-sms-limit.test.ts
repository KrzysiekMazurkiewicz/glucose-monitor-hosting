import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db.js';
import { flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * PR-12 (AUD-029, AUD-064, AUD-073): bardzo niski cukier nie czeka w kolejce za falą „brak danych”, nie przegrywa z limitem SMS planu
 * (decyzja właściciela 8.10.2026: zawsze SMS-em, poza limitem), właściciel dostaje jedno powiadomienie o wyczerpanym limicie, a wynik
 * każdego kanału jest zapisany zaraz po wysyłce – kanał usunięty w trakcie nie rzuca, a ponowienie nie dubluje alarmu.
 * Wiersze kolejki i epizody wstawia test (jak evaluateAlerts), żeby sterować kolejnością i liczbą wierszy.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const BABCIA_SMS = '+48500100300';

/** próbna osoba bez godzin ciszy; Kamil = właściciel konta na Telegramie (czat 111) */
async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `pq${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  const kamil = await joinTelegram(hh, u.token, '111', 'Kamil');
  await hh.ctx.db.query('UPDATE alert_recipients SET is_owner=true WHERE id=$1', [kamil]);
  return { ...u, instanceId: r.json.instanceId as string, kamil };
}

async function joinTelegram(hh: Harness, token: string, chatId: string, name: string): Promise<string> {
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId, name, text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return (await hh.ctx.db.query('SELECT recipient_id FROM alert_channels WHERE kind=$1 AND address=$2', ['telegram', chatId])).rows[0].recipient_id as string;
}

/** Babcia ma tylko SMS */
async function babcia(hh: Harness, token: string) {
  const r = await hh.api('POST', '/v1/me/alerts/recipients', { token, body: { name: 'Babcia', channel: { kind: 'sms', address: BABCIA_SMS } } });
  expect(r.status).toBe(201);
  await hh.confirmChannels(); // numer potwierdzony kodem (AUD-006, PR-13)
  return { id: r.json.id as string, smsChannel: r.json.channels[0].id as string };
}

/** epizod reguły (jeśli go nie ma) i wiersz kolejki tak, jak zapisuje je evaluateAlerts */
async function queue(hh: Harness, instanceId: string, rule: string, o: { sms?: boolean; telegram?: boolean } = {}): Promise<string> {
  if (rule !== 'test') {
    await hh.ctx.db.query(`INSERT INTO alert_state(instance_id, rule, since) VALUES ($1,$2,$3) ON CONFLICT (instance_id, rule) DO NOTHING`, [instanceId, rule, hh.clock.now()]);
  }
  return (await hh.ctx.db.query(
    `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, sms, push, status) VALUES ($1,$2,$3,$4,$5,false,$6,false,'queued') RETURNING id`,
    [instanceId, rule, hh.clock.now(), rule === 'no_data' ? 25 : 50, o.telegram ?? true, o.sms ?? false],
  )).rows[0].id as string;
}

const row = async (hh: Harness, id: string) => (await hh.ctx.db.query('SELECT status, attempts, delivery, last_error FROM alert_log WHERE id=$1', [id])).rows[0];
const deliveries = async (hh: Harness, id: string) =>
  (await hh.ctx.db.query('SELECT kind, status, error, recipient_id, channel_id FROM alert_deliveries WHERE alert_id=$1 ORDER BY id', [id])).rows as { kind: string; status: string; error: string | null; recipient_id: string | null; channel_id: string | null }[];
const smsTo = (hh: Harness, to: string) => hh.sms.sent.filter((m) => m.to === to);
/** ta sama baza, ale wybrane zapytanie rzuca – jak zerwane połączenie */
function failingDb(db: Db, fails: (sql: string) => boolean): Db {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'query') return (sql: string, params?: unknown[]) => (fails(sql) ? Promise.reject(new Error('injected failure')) : target.query(sql, params));
      const v: unknown = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
/** kopie alarmu `id` w czacie (bez powitań bota i innych wiadomości) */
const alarmsTo = (hh: Harness, chatId: string, id: string) => hh.telegram.sent.filter((m) => m.chatId === chatId && m.buttons.some((x) => x.data === `a:${id}`));
const limitNotices = (hh: Harness, chatId: string) => hh.telegram.sent.filter((m) => m.chatId === chatId && m.text.includes('Limit SMS'));

describe('Kolejka alarmów: priorytet reguły (AUD-029)', () => {
  it('100 wierszy „brak danych” w kolejce + bardzo niski dodany później → bardzo niski wysłany w pierwszym przebiegu, jako pierwszy', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    for (let i = 0; i < 100; i++) await queue(h, a.instanceId, 'no_data');
    const urgent = await queue(h, a.instanceId, 'urgent_low');
    const before = h.telegram.sent.length;
    await flushAlerts(h.ctx);
    expect((await row(h, urgent)).status).toBe('sent');
    expect(h.telegram.sent[before]!.buttons.some((b) => b.data === `a:${urgent}`)).toBe(true);
  }, 60_000);

  it('kolejność: bardzo niski, brak danych, pętla, niski, wysoki, reszta, test na końcu; w obrębie reguły – kolejność zakolejkowania', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    const ids: Record<string, string> = {};
    for (const rule of ['test', 'phone_battery', 'high', 'low', 'loop_stale', 'no_data', 'urgent_low']) ids[rule] = await queue(h, a.instanceId, rule);
    const second = await queue(h, a.instanceId, 'urgent_low');
    await flushAlerts(h.ctx);
    const order = (await h.ctx.db.query(
      `SELECT d.alert_id AS id FROM alert_deliveries d JOIN alert_log l ON l.id = d.alert_id WHERE l.instance_id=$1 ORDER BY d.id`,
      [a.instanceId],
    )).rows.map((x) => x.id as string);
    expect(order).toEqual([ids.urgent_low, second, ids.no_data, ids.loop_stale, ids.low, ids.high, ids.phone_battery, ids.test]);
  });
});

describe('Limit SMS planu (AUD-073)', () => {
  it('limit wyczerpany przez „brak danych” → bardzo niski i tak wychodzi SMS-em, z kosztem w doręczeniach i poza licznikiem panelu', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, SMS_MONTHLY_LIMITS: 'trial=2,standard=30,plus=100' } });
    const a = await family(h);
    await babcia(h, a.token);
    for (let i = 0; i < 3; i++) {
      await queue(h, a.instanceId, 'no_data', { sms: true });
      await flushAlerts(h.ctx);
      h.clock.advance(60 * 60_000);
    }
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(2);
    const urgent = await queue(h, a.instanceId, 'urgent_low', { sms: true });
    await flushAlerts(h.ctx);
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(3);
    expect(smsTo(h, BABCIA_SMS)[2]!.text).toContain('bardzo niski');
    expect((await deliveries(h, urgent)).find((d) => d.kind === 'sms')).toMatchObject({ status: 'sent', error: null });
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.sms).toMatchObject({ used: 2, limit: 2, exhausted: true });
    // drugi bardzo niski w tym miesiącu też wychodzi; zwykły niski dalej czeka na nowy miesiąc
    h.clock.advance(15 * 60_000);
    await queue(h, a.instanceId, 'urgent_low', { sms: true });
    const low = await queue(h, a.instanceId, 'low', { sms: true });
    await flushAlerts(h.ctx);
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(4);
    expect((await deliveries(h, low)).find((d) => d.kind === 'sms')).toMatchObject({ status: 'skipped', error: 'sms_limit' });
  });

  it('po wyczerpaniu limitu właściciel dostaje jedno powiadomienie (nie dwa) Telegramem; w następnym miesiącu znowu jedno', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, SMS_MONTHLY_LIMITS: 'trial=1,standard=30,plus=100' } });
    const a = await family(h);
    await babcia(h, a.token);
    for (let i = 0; i < 3; i++) {
      await queue(h, a.instanceId, 'no_data', { sms: true, telegram: false });
      await flushAlerts(h.ctx);
      h.clock.advance(60 * 60_000);
    }
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(1);
    const notices = limitNotices(h, '111');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain('bardzo niski cukier nadal idzie SMS-em');
    expect(notices[0]!.text).not.toMatch(/Babcia|\+48/);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='sms_limit_reached'`)).rows[0].n).toBe(0);

    // nowy miesiąc limitu: limit od zera, po ponownym wyczerpaniu jedno nowe powiadomienie
    h.clock.set(new Date('2026-02-01T08:00:00Z'));
    for (let i = 0; i < 3; i++) {
      await queue(h, a.instanceId, 'no_data', { sms: true, telegram: false });
      await flushAlerts(h.ctx);
      h.clock.advance(60 * 60_000);
    }
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(2);
    expect(limitNotices(h, '111')).toHaveLength(2);
  });

  it('właściciel bez Telegrama i push: jedno powiadomienie e-mailem na adres konta', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, SMS_MONTHLY_LIMITS: 'trial=1,standard=30,plus=100' } });
    const a = await family(h);
    await h.ctx.db.query('UPDATE alert_recipients SET is_owner=false WHERE id=$1', [a.kamil]);
    await babcia(h, a.token);
    for (let i = 0; i < 3; i++) {
      await queue(h, a.instanceId, 'no_data', { sms: true, telegram: false });
      await flushAlerts(h.ctx);
      h.clock.advance(60 * 60_000);
    }
    expect(limitNotices(h, '111')).toHaveLength(0);
    const mails = (await h.ctx.db.query(`SELECT to_email, payload FROM email_outbox WHERE template='sms_limit_reached'`)).rows;
    expect(mails).toHaveLength(1);
    expect(mails[0].to_email).toBe(a.email);
    expect(mails[0].payload).toMatchObject({ locale: 'pl', limit: 1 });
  });
});

describe('Zapis wyniku po każdym kanale (AUD-064)', () => {
  it('kanał SMS usunięty w trakcie wysyłki → brak wyjątku, a przy ponowieniu nikt nie dostaje duplikatu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    const b = await babcia(h, a.token);
    await joinTelegram(h, a.token, '222', 'Ola');
    h.telegram.failing.add('222'); // Ola chwilowo nieosiągalna: wiersz idzie do ponowienia
    const send = h.sms.send.bind(h.sms);
    h.sms.send = async (to, text, opts) => {
      const out = await send(to, text, opts);
      // babcia (albo rodzic w panelu) usuwa kanał, zanim wynik SMS-a trafi do bazy
      expect((await h!.api('DELETE', `/v1/me/alerts/recipients/${b.id}/channels/${b.smsChannel}`, { token: a.token })).status).toBe(204);
      return out;
    };
    const id = await queue(h, a.instanceId, 'low', { sms: true });
    const first = await flushAlerts(h.ctx);
    expect(first.errors).toBeUndefined();
    expect(first).toMatchObject({ retrying: 1 });
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(1);
    const sms = (await deliveries(h, id)).find((d) => d.kind === 'sms');
    expect(sms).toMatchObject({ status: 'sent', recipient_id: b.id, channel_id: null });

    h.telegram.failing.delete('222');
    h.clock.advance(31_000);
    expect((await flushAlerts(h.ctx)).errors).toBeUndefined();
    expect(alarmsTo(h, '111', id)).toHaveLength(1);
    expect(alarmsTo(h, '222', id)).toHaveLength(1);
    expect(smsTo(h, BABCIA_SMS)).toHaveLength(1);
    expect(await row(h, id)).toMatchObject({ status: 'sent', attempts: 2 });
    expect((await deliveries(h, id)).map((d) => [d.kind, d.status])).toEqual([['telegram', 'delivered'], ['sms', 'sent'], ['telegram', 'delivered']]);
  });

  it('wyjątek po wysyłce do pierwszej osoby: ponowienie pomija tych, którzy już dostali', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    await joinTelegram(h, a.token, '222', 'Ola');
    // zerwane połączenie z bazą po wysyłce do Kamila, zanim alarm dojdzie do Oli (odczyt stanu epizodu przed drugim kanałem)
    let broken = true;
    const db = failingDb(h.ctx.db, (sql) => {
      if (!broken || !sql.includes('SELECT l.acked_at, s.since FROM alert_log l')) return false;
      broken = false;
      return true;
    });
    const id = await queue(h, a.instanceId, 'low');
    expect((await flushAlerts({ ...h.ctx, db })).errors).toHaveLength(1);
    expect(alarmsTo(h, '222', id)).toHaveLength(0);
    h.clock.advance(31_000);
    expect((await flushAlerts(h.ctx)).errors).toBeUndefined();
    expect(alarmsTo(h, '111', id)).toHaveLength(1);
    expect(alarmsTo(h, '222', id)).toHaveLength(1);
    expect(await row(h, id)).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('attempts rośnie przy zajęciu wiersza (widać w trakcie wysyłki), ponowienie podbija go znowu', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await family(h);
    await joinTelegram(h, a.token, '222', 'Ola');
    h.telegram.failing.add('222');
    const id = await queue(h, a.instanceId, 'low');
    const seen: number[] = [];
    h.telegram.onSent = async () => { seen.push((await row(h!, id)).attempts as number); };
    await flushAlerts(h.ctx);
    expect(seen).toEqual([1]);
    expect(await row(h, id)).toMatchObject({ status: 'queued', attempts: 1, last_error: 'telegram_send_failed' });
    h.telegram.failing.delete('222');
    h.clock.advance(31_000);
    await flushAlerts(h.ctx);
    expect(seen).toEqual([1, 2]);
    expect(await row(h, id)).toMatchObject({ status: 'sent', attempts: 2 });
  });
});

describe('Treść SMS-a a nadawca (decyzja właściciela 8.10.2026: na produkcji nadawca alfanumeryczny „GlucareHub”)', () => {
  for (const [sender, replies] of [['+48500100200', true], ['GlucareHub', false]] as const) {
    it(`nadawca ${sender}: instrukcja „Odpowiedz 1 / 2” ${replies ? 'jest' : 'nie ma jej'}, link do panelu zostaje`, async () => {
      h = await createHarness({ env: { ...CHANNELS_ENV, TWILIO_FROM: sender, APP_URL: 'https://app.example.test' } });
      const a = await family(h);
      await babcia(h, a.token);
      await queue(h, a.instanceId, 'urgent_low', { sms: true });
      await flushAlerts(h.ctx);
      // panel wie, czy obiecywać odpowiedź „1” / „2” (podpowiedź przy numerze)
      expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.channels.sms).toMatchObject({ available: true, replies });
      const [sms] = smsTo(h, BABCIA_SMS);
      expect(sms!.from).toBe(sender);
      expect(sms!.text).toContain('bardzo niski cukier');
      expect(sms!.text).toContain('https://app.example.test/dashboard/today');
      if (replies) expect(sms!.text).toContain('Odpowiedz 1 = zajmuję się, 2 = drzemka.');
      else expect(sms!.text).not.toMatch(/Odpowiedz|Reply|1 = /);
    });
  }

  it('serwer bez SMS: channels.sms.replies = false; nadawca-numer tylko dla części regionów też false (podpowiedź nie obiecuje odpowiedzi)', async () => {
    h = await createHarness();
    const u = await h.signup();
    expect((await h.api('GET', '/v1/me/alerts', { token: u.token })).json.channels.sms).toMatchObject({ available: false, replies: false });
    await h.close();
    h = await createHarness({ env: { ...CHANNELS_ENV, TWILIO_SENDERS: 'us-east=GlucareHub' } });
    const v = await h.signup();
    expect((await h.api('GET', '/v1/me/alerts', { token: v.token })).json.channels.sms).toMatchObject({ available: true, replies: false });
  });
});
