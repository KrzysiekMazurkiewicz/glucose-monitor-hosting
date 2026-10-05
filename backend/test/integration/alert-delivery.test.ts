import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../src/db.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { runCareTick } from '../../src/orchestrator/scheduler.js';
import { DELIVERY_ATTEMPTS, evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { enqueueEmail, flushOutbox } from '../../src/services/outbox.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** konto z próbną instancją, bez godzin ciszy, bez „niski cukier” i „pętla stoi” (zostaje „bardzo niski”), podłączeni odbiorcy */
async function family(hh: Harness, chats: [string, string][]) {
  const u = await hh.signup();
  const subdomain = `dl${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const subscriptionId = r.json.subscriptionId as string;
  const instanceId = r.json.instanceId as string;
  const put = await hh.api('PUT', `/v1/me/alerts?subscriptionId=${subscriptionId}`, {
    token: u.token,
    body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: [{ rule: 'low', enabled: false, telegram: true, email: false }, { rule: 'loop_stale', enabled: false, telegram: true, email: false }] },
  });
  expect(put.status).toBe(200);
  for (const [chatId, name] of chats) {
    const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
    hh.telegram.push({ chatId, name, text: `/start ${code}` });
    expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  }
  const recipients = (await hh.ctx.db.query('SELECT id, chat_id, enabled FROM alert_recipients WHERE account_id=(SELECT account_id FROM instances WHERE id=$1)', [instanceId])).rows as { id: string; chat_id: string; enabled: boolean }[];
  return { ...u, instanceId, subscriptionId, subdomain, recipient: (chat: string) => recipients.find((x) => x.chat_id === chat)! };
}

const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) =>
  (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;
const stateOf = async (hh: Harness, instanceId: string, rule: string) =>
  (await hh.ctx.db.query('SELECT * FROM alert_state WHERE instance_id=$1 AND rule=$2', [instanceId, rule])).rows[0];
/** wiadomości z przyciskiem danego alarmu = ile razy ten alarm dotarł do czatu */
const deliveriesOf = (hh: Harness, chatId: string, logId: string) =>
  hh.telegram.sent.filter((m) => m.chatId === chatId && m.buttons.some((b) => b.data === `a:${logId}`)).length;

describe('Powiadomienia: niezawodna wysyłka (ponowienia, zajmowanie kolejki)', () => {
  it('chwilowy błąd Telegrama: ponowienie po 30 s tylko do odbiorcy, który nie dostał; potem „sent”', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil'], ['222', 'Ola']]);
    h.telegram.failing.add('111');
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    expect(await flushAlerts(h.ctx)).toEqual({ sent: 0, failed: 0, retrying: 1, emails: 0 });
    let [row] = await logOf(h, f.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'queued', attempts: 1, last_error: 'telegram_send_failed', delivered: 'Ola · Telegram', claimed_until: null });
    expect(row.next_attempt_at.getTime() - h.clock.now().getTime()).toBe(30_000);
    expect(row.delivery.tg).toEqual({ [f.recipient('111').id]: 'failed', [f.recipient('222').id]: 'ok' });
    // Ola dostała → epizod „dostarczony” (przyjdzie też „koniec alarmu”)
    expect((await stateOf(h, f.instanceId, 'urgent_low')).last_sent_at).not.toBeNull();

    // przed czasem ponowienia nic się nie dzieje
    h.telegram.failing.delete('111');
    h.clock.advance(29_000);
    expect(await flushAlerts(h.ctx)).toEqual({ sent: 0, failed: 0, retrying: 0, emails: 0 });
    h.clock.advance(1_000);
    expect(await flushAlerts(h.ctx)).toEqual({ sent: 1, failed: 0, retrying: 0, emails: 0 });
    [row] = await logOf(h, f.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'sent', attempts: 2, delivered: 'Ola, Kamil · Telegram', last_error: null, next_attempt_at: null });
    expect(deliveriesOf(h, '111', row.id)).toBe(1);
    expect(deliveriesOf(h, '222', row.id)).toBe(1);
  });

  it('chwilowy błąd Telegrama: e-mail alarmu wychodzi w tym samym przebiegu pętli opieki, nie czeka na pętlę utrzymania', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    await h.api('PUT', `/v1/me/alerts?subscriptionId=${f.subscriptionId}`, { token: f.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: true }] } });
    h.telegram.failing.add('111');
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    h.ctx.nightscout = undefined; // odczyty ustawione wyżej; pollGlucose w przebiegu ich nie nadpisze
    await flushOutbox(h.ctx); // poczta z rejestracji i zakupu
    const rep = await runCareTick(h.ctx);
    expect(rep.errors).toEqual([]);
    expect(rep.alerts).toMatchObject({ queued: 1, sent: 0, failed: 0, retrying: 1 });
    expect(rep.emails).toEqual({ sent: 1, failed: 0 });
    expect(h.mailer.sent.filter((m) => m.template === 'glucose_alert')).toHaveLength(1);
    const [row] = await logOf(h, f.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'queued', attempts: 1, delivered: 'e-mail', last_error: 'telegram_send_failed' });
    expect((await h.ctx.db.query(`SELECT status FROM email_outbox WHERE dedupe_key=$1`, [`alert:${row.id}`])).rows).toEqual([{ status: 'sent' }]);
  });

  it(`trwały błąd: przerwy 30 s, 1, 2, 4 min, „failed” po ${DELIVERY_ATTEMPTS} próbach; niedostarczony alarm nie daje „koniec alarmu”, spóźniony nie wychodzi`, async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    h.telegram.failing.add('111');
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    for (const [attempt, wait] of [[1, 30], [2, 60], [3, 120], [4, 240]] as const) {
      const [row] = await logOf(h, f.instanceId, 'urgent_low');
      expect(row).toMatchObject({ status: 'queued', attempts: attempt });
      h.clock.advance(wait * 1000 - 1000);
      await flushAlerts(h.ctx);
      expect((await logOf(h, f.instanceId, 'urgent_low'))[0].attempts).toBe(attempt);
      h.clock.advance(1000);
      await flushAlerts(h.ctx);
    }
    let rows = await logOf(h, f.instanceId, 'urgent_low');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'failed', attempts: DELIVERY_ATTEMPTS, last_error: 'telegram_send_failed', next_attempt_at: null, delivered: null });
    expect(rows[0].sent_at).not.toBeNull();
    expect((await stateOf(h, f.instanceId, 'urgent_low')).last_sent_at).toBeNull();
    expect(h.telegram.sent.filter((m) => m.chatId === '111' && m.text.includes('mg/dL'))).toHaveLength(0);

    // alarm się powtarza mimo porażki (rytm od zakolejkowania, nie od dostarczenia)
    h.clock.advance(8 * 60_000);
    await setReadings(h, f.instanceId, [60, 55, 52, 50]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    // cukier wraca, zanim ponowienie wyszło: bez „koniec alarmu” (nic nie dotarło) i bez spóźnionego alarmu
    h.telegram.failing.delete('111');
    await setReadings(h, f.instanceId, [70, 80, 90, 100]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(0);
    await flushAlerts(h.ctx);
    rows = await logOf(h, f.instanceId, 'urgent_low');
    expect(rows[1]).toMatchObject({ status: 'skipped', last_error: 'episode_over', delivered: null });
    expect(await logOf(h, f.instanceId, 'resolved')).toHaveLength(0);
    expect(h.telegram.sent.filter((m) => m.chatId === '111' && m.text.includes('mg/dL'))).toHaveLength(0);
  });

  it('kolejne ponowienie alarmu czeka, aż poprzednie wyjdzie, i liczy przerwę od dostarczenia', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    h.telegram.failing.add('111');
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    h.clock.advance(16 * 60_000);
    await setReadings(h, f.instanceId, [60, 55, 52, 50]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(0);
    expect(await logOf(h, f.instanceId, 'urgent_low')).toHaveLength(1);

    h.telegram.failing.delete('111');
    expect((await flushAlerts(h.ctx)).sent).toBe(1);
    h.clock.advance(60_000);
    await setReadings(h, f.instanceId, [55, 52, 50, 48]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(0);
    h.clock.advance(15 * 60_000);
    await setReadings(h, f.instanceId, [55, 52, 50, 48]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    await flushAlerts(h.ctx);
    const rows = await logOf(h, f.instanceId, 'urgent_low');
    expect(rows.map((r) => r.status)).toEqual(['sent', 'sent']);
    // epizod dostarczony → po powrocie cukru „koniec alarmu”
    await setReadings(h, f.instanceId, [70, 80, 90, 100]);
    expect((await evaluateAlerts(h.ctx)).queued).toBe(1);
    await flushAlerts(h.ctx);
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('koniec alarmu'))).toBe(true);
  });

  it('zablokowany czat wyłączony bez ponowień, chwilowo niedostępny ponawiany; wynik „partial”', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil'], ['222', 'Ola'], ['333', 'Ala']]);
    h.telegram.blocked.add('111');
    h.telegram.failing.add('222');
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    for (let i = 0; i < DELIVERY_ATTEMPTS; i++) {
      await flushAlerts(h.ctx);
      h.clock.advance(5 * 60_000);
    }
    const [row] = await logOf(h, f.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'partial', attempts: DELIVERY_ATTEMPTS, delivered: 'Ala · Telegram' });
    expect(row.delivery.tg).toEqual({ [f.recipient('111').id]: 'blocked', [f.recipient('222').id]: 'failed', [f.recipient('333').id]: 'ok' });
    expect(deliveriesOf(h, '333', row.id)).toBe(1);
    const rec = (await h.api('GET', '/v1/me/alerts', { token: f.token })).json.recipients as { id: string; enabled: boolean }[];
    expect(rec.find((r) => r.id === f.recipient('111').id)?.enabled).toBe(false);
    expect(rec.find((r) => r.id === f.recipient('222').id)?.enabled).toBe(true);
  });

  it('„Zajmuję się” przed ponowieniem: reszta nie dostaje już spóźnionego alarmu', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil'], ['222', 'Ola']]);
    h.telegram.failing.add('111');
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, f.instanceId, 'urgent_low');
    h.telegram.failing.delete('111');
    h.telegram.push({ chatId: '222', name: 'Ola', callback: { id: 'cb1', data: `a:${row.id}` } });
    await pollTelegram(h.ctx);
    // Kamil dostał „Ola zajmuje się”, ale nie sam alarm
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('Ola') && m.text.includes('zajmuje się'))).toBe(true);
    h.clock.advance(30_000);
    await flushAlerts(h.ctx);
    const [done] = await logOf(h, f.instanceId, 'urgent_low');
    expect(done).toMatchObject({ status: 'partial', last_error: 'episode_over', delivered: 'Ola · Telegram', acked_by: 'Ola' });
    expect(deliveriesOf(h, '111', row.id)).toBe(0);
  });

  it('„Zajmuję się” w trakcie wysyłki (pętla Telegrama działa równolegle): kolejny odbiorca i e-mail już bez alarmu, bez ponowień', async () => {
    h = await createHarness();
    const hh = h;
    const f = await family(hh, [['111', 'Kamil'], ['222', 'Ola']]);
    await hh.api('PUT', `/v1/me/alerts?subscriptionId=${f.subscriptionId}`, { token: f.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: true }] } });
    await setReadings(hh, f.instanceId, [90, 75, 62, 52]);
    expect((await evaluateAlerts(hh.ctx)).queued).toBe(1);
    const [queued] = await logOf(hh, f.instanceId, 'urgent_low');
    hh.telegram.onSent = async (chatId) => {
      if (chatId !== '111') return;
      hh.telegram.onSent = undefined;
      hh.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cb1', data: `a:${queued.id}` } });
      await pollTelegram(hh.ctx);
    };
    expect(await flushAlerts(hh.ctx)).toEqual({ sent: 1, failed: 0, retrying: 0, emails: 0 });
    const [row] = await logOf(hh, f.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'sent', attempts: 1, delivered: 'Kamil · Telegram', last_error: 'episode_over', acked_by: 'Kamil', next_attempt_at: null });
    const { messages, chats, ch, kinds, ...rest } = row.delivery;
    expect(rest).toEqual({ tg: { [f.recipient('111').id]: 'ok' }, names: ['Kamil'] });
    expect(Object.values(ch as Record<string, string>)).toEqual(['ok']); // jeden kanał (Telegram Kamila)
    expect(kinds).toEqual({ [f.recipient('111').id]: ['telegram'] });
    expect(Object.values(messages as Record<string, string>).some((t) => t.includes('mg/dL'))).toBe(true);
    expect(chats).toEqual({ [Object.keys(messages as Record<string, string>)[0]!]: '111' });
    expect(deliveriesOf(hh, '111', row.id)).toBe(1);
    expect(deliveriesOf(hh, '222', row.id)).toBe(0);
    expect(hh.telegram.sent.filter((m) => m.chatId === '222' && m.text.includes('zajmuje się'))).toHaveLength(1);
    expect((await hh.ctx.db.query(`SELECT 1 FROM email_outbox WHERE template='glucose_alert'`)).rowCount).toBe(0);
    // epizod dotarł do Kamila → „koniec alarmu” później normalnie
    expect((await stateOf(hh, f.instanceId, 'urgent_low')).last_sent_at).not.toBeNull();
  });

  it('równoległe przebiegi (dwa orchestratory) zajmują wiersze atomowo – każdy alarm wychodzi dokładnie raz', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push((await h.ctx.db.query(
        `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'test',$2,NULL,true,false,'queued') RETURNING id`,
        [f.instanceId, h.clock.now()],
      )).rows[0].id);
    }
    h.telegram.sendDelayMs = 15;
    const runs = await Promise.all([flushAlerts(h.ctx), flushAlerts(h.ctx), flushAlerts(h.ctx)]);
    expect(runs.reduce((s, r) => s + r.sent, 0)).toBe(6);
    expect(runs.filter((r) => r.sent > 0).length).toBeGreaterThan(1);
    for (const id of ids) expect(deliveriesOf(h, '111', id)).toBe(1);
    const st = (await h.ctx.db.query(`SELECT status, attempts FROM alert_log WHERE id = ANY($1::bigint[])`, [ids])).rows;
    expect(st.every((r) => r.status === 'sent' && r.attempts === 1)).toBe(true);
  });

  it('wiersz zajęty przez proces, który padł, wraca do kolejki po wygaśnięciu dzierżawy (2 min)', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    const id = (await h.ctx.db.query(
      `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, claimed_until) VALUES ($1,'test',$2,NULL,true,false,'queued',$3) RETURNING id`,
      [f.instanceId, h.clock.now(), new Date(h.clock.now().getTime() + 2 * 60_000)],
    )).rows[0].id as string;
    expect((await flushAlerts(h.ctx)).sent).toBe(0);
    h.clock.advance(60_000);
    expect((await flushAlerts(h.ctx)).sent).toBe(0);
    h.clock.advance(60_000);
    expect((await flushAlerts(h.ctx)).sent).toBe(1);
    expect(deliveriesOf(h, '111', id)).toBe(1);
  });

  it('budżet czasu przebiegu: reszta kolejki czeka na następny', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    for (let i = 0; i < 5; i++) {
      await h.ctx.db.query(`INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'test',$2,NULL,true,false,'queued')`, [f.instanceId, h.clock.now()]);
    }
    h.telegram.sendDelayMs = 40;
    const first = await flushAlerts(h.ctx, { budgetMs: 60 });
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect(first.sent).toBeLessThan(5);
    h.telegram.sendDelayMs = 0;
    expect((await flushAlerts(h.ctx)).sent).toBe(5 - first.sent);
  });
});

describe('E-mail alarmu bez danych zdrowotnych w outboxie', () => {
  it('outbox trzyma tylko id alarmu; osoba i wartość dopiero w wysłanej wiadomości', async () => {
    h = await createHarness();
    const f = await family(h, [['111', 'Kamil']]);
    const person = f.subdomain.charAt(0).toUpperCase() + f.subdomain.slice(1);
    await h.api('PUT', `/v1/me/alerts?subscriptionId=${f.subscriptionId}`, { token: f.token, body: { rules: [{ rule: 'urgent_low', enabled: true, telegram: true, email: true }] } });
    await setReadings(h, f.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const [row] = await logOf(h, f.instanceId, 'urgent_low');
    expect(row).toMatchObject({ status: 'sent', delivered: 'Kamil · Telegram; e-mail' });

    const ob = (await h.ctx.db.query(`SELECT payload, dedupe_key FROM email_outbox WHERE template='glucose_alert'`)).rows;
    expect(ob).toHaveLength(1);
    expect(Object.keys(ob[0].payload).sort()).toEqual(['alertId', 'link', 'locale']);
    expect(ob[0]).toMatchObject({ dedupe_key: `alert:${row.id}`, payload: { alertId: String(row.id), link: expect.stringContaining('/dashboard/alerts') } });
    expect(JSON.stringify(ob)).not.toMatch(new RegExp(`${person}|mg/dL|mmol|cukier|glucose`, 'i'));

    await flushOutbox(h.ctx);
    const mail = h.mailer.sent.find((m) => m.template === 'glucose_alert')!;
    expect(mail.payload).toMatchObject({ title: expect.stringContaining(`${person}: 52 mg/dL`), link: expect.stringContaining('/dashboard/alerts') });
    expect(mail.payload).not.toHaveProperty('alertId');
    const out = renderMail(mail);
    expect(out.subject).toContain('bardzo niski cukier');
    expect(out.text).toContain('52 mg/dL');
    // treść nie wraca do bazy po wysyłce
    const after = JSON.stringify((await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='glucose_alert'`)).rows);
    expect(after).not.toContain('mg/dL');
  });

  it('alarm już usunięty → ogólna wiadomość bez treści; migracja 020 czyści stare wiersze outboxu (i jest powtarzalna)', async () => {
    h = await createHarness();
    const now = h.clock.now();
    await enqueueEmail(h.ctx.db, now, { to: 'a@example.com', template: 'glucose_alert', payload: { locale: 'pl', alertId: '999999', link: 'https://app.example/dashboard/alerts' }, dedupeKey: 'alert:999999' });
    await enqueueEmail(h.ctx.db, now, { to: 'b@example.com', template: 'glucose_alert', payload: { locale: 'pl', title: '🔴 Zosia: 48 mg/dL – bardzo niski cukier', detail: '-6 mg/dL / 5 min', link: 'https://app.example/dashboard/alerts' }, dedupeKey: 'alert:42' });
    await enqueueEmail(h.ctx.db, now, { to: 'c@example.com', template: 'glucose_alert', payload: { locale: 'en', title: 'Zosia: 48 mg/dL', link: 'https://app.example/dashboard/alerts' } });
    await h.ctx.db.query(readFileSync(join(MIGRATIONS_DIR, '020_alert_delivery.sql'), 'utf8'));
    const rows = (await h.ctx.db.query(`SELECT to_email, payload FROM email_outbox WHERE template='glucose_alert' ORDER BY id`)).rows;
    expect(rows.map((r) => r.payload)).toEqual([
      { locale: 'pl', alertId: '999999', link: 'https://app.example/dashboard/alerts' },
      { locale: 'pl', alertId: '42', link: 'https://app.example/dashboard/alerts' },
      { locale: 'en', link: 'https://app.example/dashboard/alerts' },
    ]);

    await flushOutbox(h.ctx);
    const mails = h.mailer.sent.filter((m) => m.template === 'glucose_alert');
    expect(mails).toHaveLength(3);
    for (const m of mails) {
      const out = renderMail(m);
      expect(out.text).not.toMatch(/Zosia|mg\/dL/);
      expect(out.text).toMatch(/Nowe powiadomienie – szczegóły w panelu GlucareHub|New notification – details in the GlucareHub panel/);
    }
  });
});
