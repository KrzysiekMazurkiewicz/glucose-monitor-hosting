import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `al${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

/** odczyty co 5 min kończące się minutę temu (ostatni = values.at(-1)) */
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) =>
  (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;

describe('Powiadomienia (Opieka › Powiadomienia)', () => {
  it('Telegram: link → odbiorca; bardzo niski cukier → alarm z przyciskami, ponowienie po 15 min, „Zajmuję się” zatrzymuje ponowienia; test i historia', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;

    const g0 = await h.api('GET', '/v1/me/alerts', { token: a.token });
    expect(g0.status).toBe(200);
    expect(g0.json.channels.telegram).toEqual({ available: true, bot: 'GlucoHostTestBot' });
    expect(g0.json.recipients).toEqual([]);
    const rules = g0.json.items[0].rules;
    expect(rules.find((r: any) => r.rule === 'urgent_low')).toMatchObject({ enabled: true, threshold: 54, free: true, breaksQuiet: true, telegram: true });
    expect(rules.find((r: any) => r.rule === 'fast_drop')).toMatchObject({ enabled: false });
    expect(g0.json.items[0].quiet).toEqual({ enabled: true, start: '22:00', end: '07:00', muteLow: false });

    // połączenie Telegrama: link z panelu, /start <kod> w bocie
    const link = await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token });
    expect(link.status).toBe(200);
    const code = new URL(link.json.url).searchParams.get('start')!;
    expect(link.json.url).toContain('https://t.me/GlucoHostTestBot?start=');
    h.telegram.push({ chatId: '111', name: 'Kamil', text: `/start ${code}` });
    expect((await pollTelegram(h.ctx)).linked).toBe(1);
    h.telegram.push({ chatId: '222', name: 'Obcy', text: `/start ${code}` }); // ten sam kod drugi raz – nie działa
    await pollTelegram(h.ctx);
    const rec = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients;
    expect(rec.map((r: any) => r.name)).toEqual(['Kamil']);

    // bez godzin ciszy (test nie zależy od pory); bardzo niski cukier
    const put = await h.api('PUT', `/v1/me/alerts${q}`, { token: a.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } });
    expect(put.status).toBe(200);
    await setReadings(h, a.instanceId, [90, 75, 62, 52]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const urgent = await logOf(h, a.instanceId, 'urgent_low');
    expect(urgent).toHaveLength(1);
    expect(urgent[0]).toMatchObject({ status: 'sent', value: 52, delivered: 'Kamil · Telegram' });
    const msg = h.telegram.sent.find((m) => m.chatId === '111' && m.text.includes('52 mg/dL'))!;
    expect(msg.buttons.map((b) => b.data)).toEqual([`a:${urgent[0].id}`, `s:${urgent[0].id}`]);
    expect(h.telegram.sent.some((m) => m.chatId === '222' && m.text.includes('mg/dL'))).toBe(false);

    // ta sama minuta – bez duplikatu; po 16 min – ponowienie
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(1);
    h.clock.advance(16 * 60_000);
    await setReadings(h, a.instanceId, [60, 55, 52, 50]);
    await evaluateAlerts(h.ctx);
    const again = await logOf(h, a.instanceId, 'urgent_low');
    expect(again).toHaveLength(2);

    // „Zajmuję się” z Telegrama → ponowienia tego epizodu wstrzymane na 30 min (ważność potwierdzenia bardzo niskiego, AUD-007)
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cb1', data: `a:${again[1].id}` } });
    await pollTelegram(h.ctx);
    expect(h.telegram.answers.at(-1)?.id).toBe('cb1');
    h.clock.advance(16 * 60_000);
    await setReadings(h, a.instanceId, [52, 51, 50, 49]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(2);
    // ZMIANA (AUD-007): dawniej potwierdzenie wyciszało epizod do końca; po 30 min, gdy cukier dalej bardzo niski, ponowienie wraca
    await flushAlerts(h.ctx); // potwierdzony wiersz z kolejki kończy się (inaczej blokuje następny jako „poprzedni jeszcze w kolejce”)
    h.clock.advance(15 * 60_000);
    await setReadings(h, a.instanceId, [52, 51, 50, 49]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(3);
    // cukier wrócił → epizod się kończy; nowy spadek = nowy alarm
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await evaluateAlerts(h.ctx);
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(4);

    // test do wszystkich kanałów: raz na minutę, wysyła orchestrator (Telegram + e-mail)
    // po powrocie cukru rodzina dostała „koniec alarmu”
    await flushAlerts(h.ctx);
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('koniec alarmu') && m.text.includes('bardzo niski cukier'))).toBe(true);
    const t1 = await h.api('POST', `/v1/me/alerts/test${q}`, { token: a.token });
    expect(t1.status).toBe(202);
    expect((await h.api('POST', `/v1/me/alerts/test${q}`, { token: a.token })).status).toBe(429);
    await flushAlerts(h.ctx);
    const test = (await logOf(h, a.instanceId, 'test'))[0];
    expect(test).toMatchObject({ status: 'sent', delivered: 'Kamil · Telegram; e-mail' });
    // test wygląda jak alarm z podglądu: wartość i przyciski; „Zajmuję się” na teście zapisuje się w historii
    const tmsg = h.telegram.sent.at(-1)!;
    expect(tmsg.text).toContain('Test');
    expect(tmsg.html).toBe(true);
    expect(tmsg.text).toContain('64 mg/dL');
    expect(tmsg.buttons.map((b) => b.data)).toEqual([`a:${test.id}`, `s:${test.id}`]);
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cbt', data: `a:${test.id}` } });
    await pollTelegram(h.ctx);
    expect(h.telegram.answers.at(-1)).toMatchObject({ id: 'cbt' });
    expect((await logOf(h, a.instanceId, 'test'))[0].acked_by).toBe('Kamil');
    expect((await h.ctx.db.query(`SELECT 1 FROM email_outbox WHERE template='glucose_alert'`)).rowCount).toBeGreaterThan(0);

    const hist = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.history;
    expect(hist[0]).toMatchObject({ rule: 'test', status: 'sent', subscriptionId: a.subscriptionId });
    expect(hist.find((x: any) => x.rule === 'urgent_low' && x.ackedBy === 'Kamil')).toBeTruthy();
  });

  it('godziny ciszy: niski cukier w nocy domyślnie dochodzi; „wyciszaj w nocy” go wycisza, bardzo niski przebija zawsze; po 07:00 niski znowu wychodzi', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    // 02:00 czasu osoby (Europe/Warsaw, zimą UTC+1) – w domyślnych godzinach ciszy 22:00–07:00
    h.clock.set('2026-01-16T01:00:00Z');
    const token = await h.tokenFor(a.accountId);
    const rule = (p: any, r: string) => p.rules.find((x: any) => x.rule === r);

    const g = (await h.api('GET', '/v1/me/alerts', { token })).json.items[0];
    expect(g.quiet).toEqual({ enabled: true, start: '22:00', end: '07:00', muteLow: false });
    expect(rule(g, 'low')).toMatchObject({ breaksQuiet: true, free: false });
    expect(rule(g, 'high')).toMatchObject({ breaksQuiet: false });
    await setReadings(h, a.instanceId, [90, 80, 72, 66]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toMatchObject([{ status: 'queued', value: 66 }]);
    // wysyłka zamyka wiersz kolejki – inaczej kolejne ponowienie i tak by poczekało na niego
    await flushAlerts(h.ctx);

    // rodzic włącza wyciszenie niskiego w nocy: ponowienie trwającego epizodu (co 30 min) i nowy epizod nie wychodzą
    const put = await h.api('PUT', `/v1/me/alerts${q}`, { token, body: { quiet: { enabled: true, start: '22:00', end: '07:00', muteLow: true } } });
    expect(put.status).toBe(200);
    expect(put.json.quiet).toEqual({ enabled: true, start: '22:00', end: '07:00', muteLow: true });
    expect(rule(put.json, 'low').breaksQuiet).toBe(false);
    expect(rule(put.json, 'urgent_low').breaksQuiet).toBe(true);
    expect(rule(put.json, 'no_data').breaksQuiet).toBe(true);
    h.clock.advance(31 * 60_000);
    await setReadings(h, a.instanceId, [72, 68, 66, 64]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);
    await h.ctx.db.query('DELETE FROM alert_state WHERE instance_id=$1', [a.instanceId]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);
    await setReadings(h, a.instanceId, [64, 58, 54, 50]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toMatchObject([{ status: 'queued', value: 50 }]);

    // starszy klient bez muteLow: opcja zostaje; zapis w audycie
    const keep = await h.api('PUT', `/v1/me/alerts${q}`, { token, body: { quiet: { enabled: true, start: '22:30', end: '07:00' } } });
    expect(keep.json.quiet).toEqual({ enabled: true, start: '22:30', end: '07:00', muteLow: true });
    const aud = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='alerts.updated' AND entity_id=$1 ORDER BY id`, [a.instanceId])).rows.map((r) => r.meta);
    expect(aud).toEqual([{ rules: [], quiet: true, muteLow: true }, { rules: [], quiet: true }]);

    // 07:30 – koniec godzin ciszy: trwający niski wychodzi mimo opcji
    h.clock.set('2026-01-16T06:30:00Z');
    await setReadings(h, a.instanceId, [72, 68, 66, 64]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(2);
    await flushAlerts(h.ctx);

    // opcja wyłączona: następnej nocy niski znowu dochodzi
    h.clock.set('2026-01-17T01:00:00Z');
    const t2 = await h.tokenFor(a.accountId);
    const off = await h.api('PUT', `/v1/me/alerts${q}`, { token: t2, body: { quiet: { enabled: true, start: '22:00', end: '07:00', muteLow: false } } });
    expect(rule(off.json, 'low').breaksQuiet).toBe(true);
    await setReadings(h, a.instanceId, [72, 68, 66, 64]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(3);
  });

  it('godziny ciszy zapisane przed migracją 022: migracja ustawia „nie wyciszaj”, niski w nocy dochodzi, wysoki dalej wyciszony', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    // baza sprzed 022 z godzinami ciszy zapisanymi przez dotychczasowy PUT
    await h.ctx.db.query('ALTER TABLE alert_settings DROP COLUMN quiet_mute_low');
    await h.ctx.db.query('INSERT INTO alert_settings(instance_id, quiet_on, quiet_start, quiet_end) VALUES ($1, true, 1320, 420)', [a.instanceId]);
    await h.ctx.db.query(readFileSync(new URL('../../migrations/022_quiet_low_school_value.sql', import.meta.url), 'utf8'));
    expect((await h.ctx.db.query('SELECT quiet_mute_low FROM alert_settings WHERE instance_id=$1', [a.instanceId])).rows[0].quiet_mute_low).toBe(false);
    h.clock.set('2026-01-16T01:00:00Z');
    const token = await h.tokenFor(a.accountId);
    expect((await h.api('GET', '/v1/me/alerts', { token })).json.items[0].quiet).toEqual({ enabled: true, start: '22:00', end: '07:00', muteLow: false });
    await setReadings(h, a.instanceId, [90, 80, 72, 66]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);
    await setReadings(h, a.instanceId, [300, 300, 300, 300, 300, 300, 300, 300]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'high')).toHaveLength(0);
  });

  it('ustawienia: próg spoza zakresu 422, wyłączona reguła nie alarmuje, odbiorca tylko z własnego konta; zablokowany bot wyłącza odbiorcę', async () => {
    h = await createHarness();
    const a = await trial(h);
    const other = await h.signup();
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const bad = await h.api('PUT', `/v1/me/alerts${q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: true, threshold: 20, telegram: true, email: false }] } });
    expect(bad.status).toBe(422);
    expect(bad.json.errors[0].field).toBe('rules.0.threshold');
    const off = await h.api('PUT', `/v1/me/alerts${q}`, { token: a.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' }, rules: [{ rule: 'low', enabled: false, telegram: true, email: false }, { rule: 'urgent_low', enabled: false, telegram: true, email: false }] } });
    expect(off.json.rules.find((r: any) => r.rule === 'low').enabled).toBe(false);
    await setReadings(h, a.instanceId, [70, 60, 50, 45]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(0);

    const code = new URL((await h.api('POST', '/v1/me/alerts/telegram/link', { token: a.token })).json.url).searchParams.get('start')!;
    h.telegram.push({ chatId: '333', name: 'Ola', text: `/start ${code}` });
    await pollTelegram(h.ctx);
    const r0 = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients[0];
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${r0.id}`, { token: other.token })).status).toBe(404);
    expect((await h.api('PATCH', `/v1/me/alerts/recipients/not-a-uuid`, { token: a.token, body: { enabled: false } })).status).toBe(404);
    h.telegram.blocked.add('333');
    await h.api('POST', `/v1/me/alerts/test${q}`, { token: a.token });
    await flushAlerts(h.ctx);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients[0].enabled).toBe(false);
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${r0.id}`, { token: a.token })).status).toBe(204);
  });
});
