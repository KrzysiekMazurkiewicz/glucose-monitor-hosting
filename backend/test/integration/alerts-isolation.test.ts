import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import type { Db } from '../../src/db.js';
import { runCareTick, type CareReport } from '../../src/orchestrator/scheduler.js';
import { DELIVERY_ATTEMPTS, evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-005 i AUD-014: usunięcie osoby na dyżurze w trakcie epizodu ani błąd przy jednej instancji (albo jednym wierszu kolejki) nie mogą zatrzymać
 * oceny i wysyłki alarmów pozostałych kont. Odczyty ustawia test (Nightscout „nieosiągalny”, więc tick ich nie nadpisuje).
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** konto z próbną instancją, bez godzin ciszy, tylko reguły cukru (bez „pętla stoi”, sensora i baterii), z odbiorcami Telegrama; `shifts` = dyżur dzienny pierwszej osoby */
async function family(hh: Harness, chats: [string, string][], o: { shifts?: boolean } = {}) {
  const u = await hh.signup();
  const subdomain = `iz${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  hh.nightscout.failing.add(subdomain);
  const subscriptionId = r.json.subscriptionId as string;
  const instanceId = r.json.instanceId as string;
  const off = ['loop_stale', 'sensor_ending', 'phone_battery'].map((rule) => ({ rule, enabled: false, telegram: true, email: false }));
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: off } })).status).toBe(200);
  for (const [chatId, name] of chats) {
    const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
    hh.telegram.push({ chatId, name, text: `/start ${code}` });
    expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  }
  const recipients = (await hh.ctx.db.query('SELECT id, chat_id FROM alert_recipients WHERE account_id=(SELECT account_id FROM instances WHERE id=$1)', [instanceId])).rows as { id: string; chat_id: string }[];
  const recipient = (chat: string) => recipients.find((x) => x.chat_id === chat)!.id;
  if (o.shifts) {
    const week = Array.from({ length: 7 }, () => ({ day: recipient(chats[0]![0]), night: recipient(chats[1]![0]) }));
    expect((await hh.api('PUT', '/v1/me/shifts', { token: u.token, body: { enabled: true, week } })).status).toBe(200);
  }
  return { ...u, instanceId, subscriptionId, subdomain, recipient };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const textsTo = (hh: Harness, chatId: string, part: string) => hh.telegram.sent.filter((m) => m.chatId === chatId && m.text.includes(part));
const ruleLog = async (hh: Harness, instanceId: string, rule: string) => (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id`, [instanceId, rule])).rows;
/** błędy zadań alarmowych ticku (pozostałe zadania, np. odczyty z „nieosiągalnego” Nightscouta, nie są przedmiotem testu) */
const alertErrors = (rep: CareReport) => rep.errors.filter((e) => e.startsWith('alerts'));

/** Ta sama baza, ale wybrane zapytanie rzuca – jak zerwane połączenie albo dane, na których zapytanie się wykłada. */
function failingDb(db: Db, fails: (sql: string, params: unknown[] | undefined) => boolean): Db {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'query') {
        return (sql: string, params?: unknown[]) => (fails(sql, params) ? Promise.reject(new Error('injected failure')) : target.query(sql, params));
      }
      const v: unknown = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
const withDb = (ctx: Ctx, db: Db): Ctx => ({ ...ctx, db });

describe('Alarmy: usunięta osoba na dyżurze (AUD-005)', () => {
  it('usunięcie w panelu w trakcie epizodu: następny tick wysyła alarm do reszty rodziny, ponowienie bez wyjątku; inne konto dostaje swój alarm', async () => {
    h = await createHarness(); // czwartek 11:00 w Warszawie – dyżur dzienny Kamila
    const a = await family(h, [['111', 'Kamil'], ['222', 'Ola']], { shifts: true });
    const b = await family(h, [['333', 'Basia']]);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await setReadings(h, b.instanceId, [110, 112, 115, 118]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '111', '65 mg/dL')).toHaveLength(1);
    expect(textsTo(h, '222', '65 mg/dL')).toHaveLength(0);

    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${a.recipient('111')}`, { token: a.token })).status).toBe(204);
    h.clock.advance(60_000);
    await setReadings(h, a.instanceId, [80, 72, 65, 64]);
    await setReadings(h, b.instanceId, [100, 90, 80, 66]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    // bez osoby na dyżurze nie ma na kogo czekać: alarm do wszystkich od razu, a inne konto dostaje swój w tym samym ticku
    expect(textsTo(h, '222', '64 mg/dL')).toHaveLength(1);
    expect(textsTo(h, '333', '66 mg/dL')).toHaveLength(1);
    expect((await ruleLog(h, a.instanceId, 'low')).at(-1)).toMatchObject({ only_recipient: null, escalated: false, status: 'sent' });

    // ponowienie po 30 min: dalej do wszystkich (wcześniej: INSERT z usuniętym odbiorcą łamał klucz obcy i zatrzymywał alarmy wszystkich kont)
    h.clock.advance(31 * 60_000);
    await setReadings(h, a.instanceId, [66, 65, 64, 63]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '222', '63 mg/dL')).toHaveLength(1);
    expect((await ruleLog(h, a.instanceId, 'low')).at(-1)).toMatchObject({ only_recipient: null, status: 'sent' });
  });

  it('/stop w bocie w trakcie epizodu: alarm do wszystkich w następnym ticku, a „koniec alarmu” tam, gdzie poszedł alarm', async () => {
    h = await createHarness();
    const a = await family(h, [['111', 'Kamil'], ['222', 'Ola']], { shifts: true });
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '111', '65 mg/dL')).toHaveLength(1);

    h.telegram.push({ chatId: '111', name: 'Kamil', text: '/stop' });
    await pollTelegram(h.ctx);
    expect((await h.ctx.db.query('SELECT 1 FROM alert_recipients WHERE id=$1', [a.recipient('111')])).rowCount).toBe(0);

    h.clock.advance(60_000);
    await setReadings(h, a.instanceId, [80, 72, 65, 64]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '222', '64 mg/dL')).toHaveLength(1);

    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '222', 'koniec alarmu: niski cukier')).toHaveLength(1);
    expect((await ruleLog(h, a.instanceId, 'resolved')).at(-1)).toMatchObject({ only_recipient: null, status: 'sent' });
  });

  it('/stop i cukier wraca w tym samym ticku: bez wyjątku i bez „koniec alarmu” dla osób, do których alarm nie doszedł', async () => {
    h = await createHarness();
    const a = await family(h, [['111', 'Kamil'], ['222', 'Ola']], { shifts: true });
    const b = await family(h, [['333', 'Basia']]);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    h.telegram.push({ chatId: '111', name: 'Kamil', text: '/stop' });
    await pollTelegram(h.ctx);

    h.clock.advance(60_000);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await setReadings(h, b.instanceId, [100, 90, 80, 66]);
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '333', '66 mg/dL')).toHaveLength(1);
    expect(textsTo(h, '222', 'koniec alarmu: niski cukier')).toHaveLength(0); // samo „koniec alarmu” jest też w powitaniu bota
    expect(await ruleLog(h, a.instanceId, 'resolved')).toEqual([]);
  });
});

describe('Alarmy: izolacja błędów (AUD-014)', () => {
  it('wyjątek przy ocenie jednej instancji: pozostałe ocenione i ich alarm wysłany w tym samym ticku; błąd w raporcie ticku', async () => {
    h = await createHarness();
    const a = await family(h, [['111', 'Kamil']]);
    const b = await family(h, [['333', 'Basia']]);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await setReadings(h, b.instanceId, [100, 90, 80, 66]);
    const broken = withDb(h.ctx, failingDb(h.ctx.db, (sql, p) => sql.includes('FROM alert_rules WHERE instance_id') && p?.[0] === a.instanceId));
    const rep = await runCareTick(broken);
    expect(textsTo(h, '333', '66 mg/dL')).toHaveLength(1);
    expect(textsTo(h, '111', '65 mg/dL')).toHaveLength(0);
    expect(alertErrors(rep)).toEqual([`alertsEvaluate: instance ${a.instanceId}: injected failure`]);
    expect(rep.alerts).toMatchObject({ queued: 1, sent: 1 });

    // następny tick bez awarii: instancja A dostaje swój alarm
    expect(alertErrors(await runCareTick(h.ctx))).toEqual([]);
    expect(textsTo(h, '111', '65 mg/dL')).toHaveLength(1);
  });

  it('ocena rzuca w całości: kolejka i tak jest wysyłana w tym ticku', async () => {
    h = await createHarness();
    const a = await family(h, [['111', 'Kamil']]);
    const id = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'test',$2,NULL,true,false,'queued') RETURNING id`,
      [a.instanceId, h.clock.now()],
    )).rows[0].id as string;
    const broken = withDb(h.ctx, failingDb(h.ctx.db, (sql) => sql.includes('AS sensor_life')));
    const rep = await runCareTick(broken);
    expect(alertErrors(rep)).toEqual(['alertsEvaluate: injected failure']);
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.buttons.some((x) => x.data === `a:${id}`))).toBe(true);
    expect(rep.alerts).toMatchObject({ queued: 0, sent: 1 });
  });

  it('wyjątek przy wysyłce jednego wiersza: reszta kolejki wysłana, ten wiersz ponawiany z backoffem, po ostatniej próbie „failed”', async () => {
    h = await createHarness();
    const a = await family(h, [['111', 'Kamil']]);
    const b = await family(h, [['333', 'Basia']]);
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await setReadings(h, b.instanceId, [100, 90, 80, 66]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(2);
    const broken = withDb(h.ctx, failingDb(h.ctx.db, (sql, p) => sql.includes('AS since') && p?.[0] === a.instanceId));
    const fl = await flushAlerts(broken);
    expect(fl).toMatchObject({ sent: 1, retrying: 1, failed: 0 });
    expect(fl.errors).toEqual([expect.stringMatching(/^alert \d+: injected failure$/)]);
    expect(textsTo(h, '333', '66 mg/dL')).toHaveLength(1);
    const [row] = await ruleLog(h, a.instanceId, 'low');
    expect(row).toMatchObject({ status: 'queued', attempts: 1, claimed_until: null, last_error: 'delivery_exception' });
    expect(new Date(row.next_attempt_at).getTime()).toBe(h.clock.now().getTime() + 30_000);

    for (let i = 1; i < DELIVERY_ATTEMPTS; i++) {
      h.clock.advance(10 * 60_000);
      expect((await flushAlerts(broken)).errors).toHaveLength(1);
    }
    expect((await ruleLog(h, a.instanceId, 'low'))[0]).toMatchObject({ status: 'failed', attempts: DELIVERY_ATTEMPTS, claimed_until: null, next_attempt_at: null });
    h.clock.advance(10 * 60_000);
    expect(await flushAlerts(broken)).toEqual({ sent: 0, failed: 0, retrying: 0, emails: 0 });
  });
});
