import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { withTx } from '../../src/db.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { eraseAccount, runRetention } from '../../src/services/retention.js';
import { sendNightReports } from '../../src/services/shifts.js';
import { CHANNELS_ENV, checkoutPerson, createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `dy${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
async function join(hh: Harness, token: string, chatId: string, name: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token });
  hh.telegram.push({ chatId, name, text: `/start ${new URL(link.json.url).searchParams.get('start')}` });
  await pollTelegram(hh.ctx);
}
const lowLog = async (hh: Harness, instanceId: string) => (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='low' ORDER BY id`, [instanceId])).rows;
const textsTo = (hh: Harness, chatId: string, part: string) => hh.telegram.sent.filter((m) => m.chatId === chatId && m.text.includes(part));

describe('Dyżury (Opieka › Dyżury)', () => {
  it('grafik i zamiana; alarm najpierw do osoby na dyżurze, bez reakcji po 10 min do wszystkich; koniec alarmu tam, gdzie alarm', async () => {
    h = await createHarness(); // T0 = czwartek 11:00 czasu Warszawy – dyżur dzienny
    const a = await trial(h);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await h.api('PUT', `/v1/me/alerts?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } });

    const g0 = await h.api('GET', '/v1/me/shifts', { token: a.token });
    expect(g0.status).toBe(200);
    expect(g0.json).toMatchObject({ enabled: false, dayStart: '07:00', nightStart: '22:00', escalateMin: 10, urgentAll: true, timeZone: 'Europe/Warsaw', now: { slot: 'day', day: '2026-01-15', recipientId: null } });
    const [kamil, ola] = g0.json.recipients.map((r: any) => r.id);

    // walidacja: noc przed dniem, cudzy odbiorca
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { dayStart: '22:00', nightStart: '07:00' } })).status).toBe(422);
    const other = await h.signup();
    const week = Array.from({ length: 7 }, () => ({ day: kamil, night: ola }));
    expect((await h.api('PUT', '/v1/me/shifts', { token: other.token, body: { week } })).status).toBe(422);

    const put = await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, week } });
    expect(put.status).toBe(200);
    expect(put.json.now).toMatchObject({ slot: 'day', recipientId: kamil, overridden: false });
    expect(put.json.next).toMatchObject({ slot: 'night', day: '2026-01-15', recipientId: ola });

    // zamiana: dziś w dzień Ola
    const sw = await h.api('PUT', '/v1/me/shifts/override', { token: a.token, body: { day: '2026-01-15', slot: 'day', recipientId: ola } });
    expect(sw.json.now).toMatchObject({ recipientId: ola, overridden: true });
    expect((await h.api('PUT', '/v1/me/shifts/override', { token: a.token, body: { day: '2026-03-15', slot: 'day', recipientId: ola } })).status).toBe(422);
    const back = await h.api('PUT', '/v1/me/shifts/override', { token: a.token, body: { day: '2026-01-15', slot: 'day', recipientId: null } });
    expect(back.json.now).toMatchObject({ recipientId: kamil, overridden: false });

    // niski cukier → tylko Kamil (z dopiskiem o dyżurze)
    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    let log = await lowLog(h, a.instanceId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ status: 'sent', only_recipient: kamil, delivered: 'Kamil · Telegram' });
    expect(textsTo(h, '111', '65 mg/dL')[0]!.text).toContain('Masz dyżur');
    expect(textsTo(h, '222', '65 mg/dL')).toHaveLength(0);

    // 5 min – jeszcze nie; 11 min bez reakcji – alarm do wszystkich
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, [80, 72, 65, 64]);
    await evaluateAlerts(h.ctx);
    expect(await lowLog(h, a.instanceId)).toHaveLength(1);
    h.clock.advance(6 * 60_000);
    await setReadings(h, a.instanceId, [72, 65, 64, 63]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    log = await lowLog(h, a.instanceId);
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({ escalated: true, only_recipient: null, status: 'sent' });
    expect(textsTo(h, '222', 'Bez reakcji od Kamil')).toHaveLength(1);

    // cukier wraca – „koniec alarmu” do wszystkich (alarm poszedł do wszystkich)
    h.clock.advance(5 * 60_000);
    await setReadings(h, a.instanceId, [70, 80, 90, 100]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    // „koniec alarmu: niski cukier” – samo „koniec alarmu” jest też w powitaniu bota
    expect(textsTo(h, '222', 'koniec alarmu: niski cukier')).toHaveLength(1);
    expect(textsTo(h, '111', 'koniec alarmu: niski cukier')).toHaveLength(1);
  });

  it('„Zajmuję się” osoby na dyżurze zatrzymuje eskalację i nie powiadamia reszty; bardzo niski od razu do wszystkich', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await h.api('PUT', `/v1/me/alerts?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } });
    const rec = (await h.api('GET', '/v1/me/shifts', { token: a.token })).json.recipients.map((r: any) => r.id);
    await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, week: Array.from({ length: 7 }, () => ({ day: rec[0], night: rec[1] })) } });

    await setReadings(h, a.instanceId, [90, 80, 72, 65]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const first = (await lowLog(h, a.instanceId))[0];
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cb1', data: `a:${first.id}` } });
    await pollTelegram(h.ctx);
    expect(textsTo(h, '222', 'zajmuje się')).toHaveLength(0); // Ola nic nie wiedziała o alarmie
    h.clock.advance(15 * 60_000);
    await setReadings(h, a.instanceId, [72, 65, 64, 63]);
    await evaluateAlerts(h.ctx);
    expect((await lowLog(h, a.instanceId)).filter((r) => r.escalated)).toHaveLength(0);

    // bardzo niski: do wszystkich od razu (urgentAll)
    await setReadings(h, a.instanceId, [70, 60, 55, 50]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const urgent = (await h.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='urgent_low'`, [a.instanceId])).rows;
    expect(urgent[0]).toMatchObject({ only_recipient: null, status: 'sent' });
    expect(textsTo(h, '222', '50 mg/dL')).toHaveLength(1);
  });

  it('raport z nocy rano do dyżuru nocnego i dziennego; raz na dobę', async () => {
    h = await createHarness({ start: '2026-01-15T05:30:00.000Z' }); // 6:30 w Warszawie
    const a = await trial(h);
    await join(h, a.token, '111', 'Kamil');
    await join(h, a.token, '222', 'Ola');
    await join(h, a.token, '333', 'Babcia');
    const rec = (await h.api('GET', '/v1/me/shifts', { token: a.token })).json.recipients.map((r: any) => r.id);
    await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, nightReport: true, week: Array.from({ length: 7 }, () => ({ day: rec[0], night: rec[1] })) } });
    const base = Date.parse('2026-01-14T21:30:00Z'); // 22:30 w środę
    for (let i = 0; i < 12; i++) {
      await h.ctx.db.query('INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [a.instanceId, new Date(base + i * 30 * 60_000), i === 5 ? 66 : 120]);
    }
    expect((await sendNightReports(h.ctx)).reports).toBe(0); // przed 7:00
    h.clock.advance(40 * 60_000);
    expect((await sendNightReports(h.ctx)).reports).toBe(1);
    expect(textsTo(h, '111', 'Raport z nocy')).toHaveLength(1);
    expect(textsTo(h, '222', 'Raport z nocy')[0]!.text).toContain('Minimum 66 mg/dL');
    expect(textsTo(h, '333', 'Raport z nocy')).toHaveLength(0);
    expect((await sendNightReports(h.ctx)).reports).toBe(0);
    const g = await h.api('GET', '/v1/me/shifts', { token: a.token });
    expect(g.json.lastReport.items[0].lines[1]).toContain('66 mg/dL');
  });

  it('2026-02-31 to 422, a 2026-03-29 i 2026-10-25 Postgres przyjmuje', async () => {
    h = await createHarness({ start: '2026-02-20T10:00:00.000Z' });
    const a = await trial(h);
    const bad = await h.api('PUT', '/v1/me/shifts/override', { token: a.token, body: { day: '2026-02-31', slot: 'day', recipientId: null } });
    expect(bad.status).toBe(422);
    expect(bad.json.code).toBe('validation_error');
    expect(bad.json.errors[0]).toMatchObject({ field: 'day', code: 'invalid_date' });

    h.clock.set(new Date('2026-03-28T10:00:00.000Z'));
    const spring = await h.api('PUT', '/v1/me/shifts/override', { token: await h.tokenFor(a.accountId), body: { day: '2026-03-29', slot: 'night', recipientId: null } });
    expect(spring.status).toBe(200);

    h.clock.set(new Date('2026-10-24T09:00:00.000Z'));
    const fall = await h.api('PUT', '/v1/me/shifts/override', { token: await h.tokenFor(a.accountId), body: { day: '2026-10-25', slot: 'day', recipientId: null } });
    expect(fall.status).toBe(200);
  });
});

describe('Udostępnianie (Opieka › Udostępnianie)', () => {
  it('„kto jeszcze widzi dane”: others.telegram to odbiorcy alarmów DOWOLNEGO kanału (SMS, e-mail, push, Telegram), nie tylko Telegrama (P15; klucz historyczny)', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    const a = await trial(h);
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48 600 100 200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    await h.confirmChannels();
    const shared = (await h.api('GET', '/v1/me/share', { token: a.token })).json;
    expect(shared.others.telegram).toEqual([{ name: 'Ola', enabled: true }, { name: 'Babcia', enabled: true }]); // żadna z tych osób nie ma Telegrama
    expect(JSON.stringify(shared)).not.toContain('600 100 200'); // numer ani adres nie wychodzą w tym widoku
    expect(JSON.stringify(shared)).not.toContain('babcia@example.test');
  });

  it('link „aktualny cukier” bez PIN-u, link z PIN-em (blokada po 5 błędach), raport 14 dni, odwołanie, cudze konto', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    await setReadings(h, a.instanceId, [100, 110, 120]);

    const empty = await h.api('GET', '/v1/me/share', { token: a.token });
    expect(empty.json).toMatchObject({ links: [], maxLinks: 20, others: { telegram: [], school: [] } });
    expect(empty.json.people[0].subscriptionId).toBe(a.subscriptionId);
    expect((await h.api('POST', `/v1/me/share${q}`, { token: a.token, body: { label: 'Trener', scope: 'now', days: 3, pin: false } })).status).toBe(422);

    const c = await h.api('POST', `/v1/me/share${q}`, { token: a.token, body: { label: 'Trener', scope: 'now', days: 7, pin: false } });
    expect(c.status).toBe(201);
    expect(c.json.pin).toBeNull();
    expect(c.json.link).toMatchObject({ label: 'Trener', scope: 'now', hasPin: false, expired: false, views: 0 });
    const tok = (c.json.link.url as string).split('/v/')[1]!;
    expect(tok).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const v = await h.api('GET', `/v1/share/${tok}`);
    expect(v.status).toBe(200);
    expect(v.headers['cache-control']).toBe('no-store');
    expect(v.json).toMatchObject({ scope: 'now', label: 'Trener', current: { status: 'ok', value: 120, delta5: 10 }, report: null });
    expect(v.json.chart).toHaveLength(3);
    expect(JSON.stringify(v.json)).not.toContain(a.subdomain);
    expect((await h.api('GET', '/v1/me/share', { token: a.token })).json.links[0]).toMatchObject({ views: 1 });

    // PIN
    const p = await h.api('POST', `/v1/me/share${q}`, { token: a.token, body: { label: 'dr Nowak', scope: 'report', days: null, pin: true } });
    expect(p.json.pin).toMatch(/^\d{6}$/); // PR-24 (AUD-078): nowe linki mają PIN 6-cyfrowy (stare 4-cyfrowe: share-pin.test.ts)
    expect(p.json.link).toMatchObject({ hasPin: true, expiresAt: null });
    const ptok = (p.json.link.url as string).split('/v/')[1]!;
    expect((await h.api('GET', `/v1/share/${ptok}`)).json.code).toBe('pin_required');
    const wrong = p.json.pin === '0000' ? '1111' : '0000';
    const bad = await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': wrong } });
    expect(bad.status).toBe(401);
    expect(bad.json).toMatchObject({ code: 'pin_invalid', triesLeft: 4 });
    const ok = await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': p.json.pin } });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ scope: 'report', chart: null, report: { days: 14 } });
    expect(ok.json.report.agp).toHaveLength(48);
    for (let i = 0; i < 5; i++) await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': wrong } });
    const locked = await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': p.json.pin } });
    expect(locked.status).toBe(429);
    expect(locked.json.code).toBe('pin_locked');
    h.clock.advance(16 * 60_000);
    expect((await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': p.json.pin } })).status).toBe(200);
    // równoległe zgadywanie: najwyżej 5 porównań na okno blokady, reszta 429
    const burst = await Promise.all(Array.from({ length: 12 }, () => h!.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': wrong } })));
    expect(burst.filter((x) => x.status === 401).length).toBeLessThanOrEqual(4);
    expect(burst.filter((x) => x.status === 429).length).toBeGreaterThanOrEqual(8);
    expect((await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': p.json.pin } })).status).toBe(429);
    h.clock.advance(16 * 60_000);
    expect((await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': p.json.pin } })).status).toBe(200);

    // wygaśnięcie (ważność 7 dni), odwołanie, cudze konto. 8 dni > TTL sesji (12 h) – lista i odwołanie nowym tokenem
    h.clock.advance(8 * 86_400_000);
    expect((await h.api('GET', `/v1/share/${tok}`)).status).toBe(404);
    const owner = await h.tokenFor(a.accountId);
    const list = (await h.api('GET', '/v1/me/share', { token: owner })).json.links;
    expect(list.find((l: any) => l.label === 'Trener').expired).toBe(true);
    const other = await h.signup();
    expect((await h.api('DELETE', `/v1/me/share/${p.json.link.id}`, { token: other.token })).status).toBe(404);
    expect((await h.api('DELETE', `/v1/me/share/${p.json.link.id}`, { token: owner })).status).toBe(204);
    expect((await h.api('GET', `/v1/share/${ptok}`, { headers: { 'x-share-pin': p.json.pin } })).status).toBe(404);
    expect((await h.api('GET', '/v1/share/nope')).status).toBe(404);
    expect((await h.api('GET', '/v1/me/share', { token: other.token })).json.links).toEqual([]);
  });

  it('aktywne konto 200; zawieszone i po żądaniu usunięcia 404 (nie zdradza, że link istnieje)', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    await setReadings(h, a.instanceId, [100, 110, 120]);
    const c = await h.api('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { label: 'Babcia', scope: 'now', days: 7, pin: true } });
    const tok = (c.json.link.url as string).split('/v/')[1]!;
    expect((await h.api('GET', `/v1/share/${tok}`, { headers: { 'x-share-pin': c.json.pin } })).status).toBe(200);

    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended', suspended_at=$2 WHERE id=$1`, [a.subscriptionId, h.clock.now()]);
    const sus = await h.api('GET', `/v1/share/${tok}`, { headers: { 'x-share-pin': c.json.pin } });
    expect(sus.status).toBe(404);
    expect(sus.json.code).toBe('not_found');

    await h.ctx.db.query(`UPDATE subscriptions SET status='active', suspended_at=NULL WHERE id=$1`, [a.subscriptionId]);
    expect((await h.api('GET', `/v1/share/${tok}`, { headers: { 'x-share-pin': c.json.pin } })).status).toBe(200);

    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`,
      [a.subscriptionId, h.clock.now()],
    );
    expect((await h.api('GET', `/v1/share/${tok}`, { headers: { 'x-share-pin': c.json.pin } })).status).toBe(404);
  });

  it('GET /v1/me/share ma Cache-Control: no-store i nie kasuje wygasłych linków; robi to retencja', async () => {
    h = await createHarness();
    const a = await trial(h);
    const q = `?subscriptionId=${a.subscriptionId}`;
    expect((await h.api('POST', `/v1/me/share${q}`, { token: a.token, body: { label: 'Bez limitu', scope: 'now', days: null, pin: false } })).status).toBe(201);
    expect((await h.api('POST', `/v1/me/share${q}`, { token: a.token, body: { label: 'Krótki', scope: 'now', days: 1, pin: false } })).status).toBe(201);
    const links = async () => Number((await h!.ctx.db.query('SELECT count(*)::int AS n FROM share_links WHERE account_id=$1', [a.accountId])).rows[0].n);

    const first = await h.api('GET', '/v1/me/share', { token: a.token });
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json.links).toHaveLength(2);

    h.clock.advance(8 * 86_400_000);
    const mid = await h.api('GET', '/v1/me/share', { token: await h.tokenFor(a.accountId) });
    expect(mid.headers['cache-control']).toBe('no-store');
    expect(mid.json.links.find((l: { label: string }) => l.label === 'Krótki').expired).toBe(true);
    expect(await links()).toBe(2);

    h.clock.advance(24 * 86_400_000);
    const late = await h.api('GET', '/v1/me/share', { token: await h.tokenFor(a.accountId) });
    expect(late.json.links.map((l: { label: string }) => l.label).sort()).toEqual(['Bez limitu', 'Krótki']);
    expect(await links()).toBe(2);
    expect((await runRetention(h.ctx)).shareLinks).toBe(1);
    const after = await h.api('GET', '/v1/me/share', { token: await h.tokenFor(a.accountId) });
    expect(after.headers['cache-control']).toBe('no-store');
    expect(after.json.links.map((l: { label: string }) => l.label)).toEqual(['Bez limitu']);
    expect(await links()).toBe(1);
  });
});

const careRows = async (hh: Harness, accountId: string) => Number((await hh.ctx.db.query(
  `SELECT
     (SELECT count(*) FROM shift_settings WHERE account_id=$1) +
     (SELECT count(*) FROM shift_slots WHERE account_id=$1) +
     (SELECT count(*) FROM shift_overrides WHERE account_id=$1) +
     (SELECT count(*) FROM share_links WHERE account_id=$1) AS n`,
  [accountId],
)).rows[0].n);

/** grafik, zamiana, link i raport z nocy (imię + cukier w last_report) */
async function seedCare(hh: Harness, chatId: string) {
  const a = await trial(hh);
  await join(hh, a.token, chatId, 'Kamil');
  const rec = (await hh.api('GET', '/v1/me/shifts', { token: a.token })).json.recipients[0].id as string;
  expect((await hh.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, nightReport: true, week: Array.from({ length: 7 }, () => ({ day: rec, night: null })) } })).status).toBe(200);
  expect((await hh.api('PUT', '/v1/me/shifts/override', { token: a.token, body: { day: '2026-01-15', slot: 'day', recipientId: rec } })).status).toBe(200);
  expect((await hh.api('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { label: 'Babcia', scope: 'now', days: 7, pin: false } })).status).toBe(201);
  await hh.ctx.db.query('UPDATE shift_settings SET last_report=$2::jsonb WHERE account_id=$1', [a.accountId, JSON.stringify({ at: hh.clock.now().toISOString(), items: [{ person: 'Zosia', lines: ['Minimum 66 mg/dL'] }] })]);
  return a;
}

describe('RODO art. 9: dyżury i udostępnianie', () => {
  it('po eraseAccount i po purge retencji nie zostaje wiersz shift_* ani share_links tego konta (last_report też)', async () => {
    h = await createHarness();
    const hh = h;
    const a = await seedCare(hh, '911');
    const b = await seedCare(hh, '922');
    expect(await careRows(hh, a.accountId)).toBeGreaterThan(0);
    expect(JSON.stringify((await hh.ctx.db.query('SELECT last_report FROM shift_settings WHERE account_id=$1', [a.accountId])).rows[0].last_report)).toContain('66 mg/dL');

    await withTx(hh.ctx.db, (tx) => eraseAccount(tx, a.accountId, hh.clock.now()));
    expect(await careRows(h, a.accountId)).toBe(0);
    expect(JSON.stringify((await h.ctx.db.query('SELECT last_report FROM shift_settings WHERE account_id=$1', [b.accountId])).rows[0].last_report)).toContain('66 mg/dL');

    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='retention', delete_after=$2, deletion_warned_at=$2 WHERE id=$1`,
      [b.subscriptionId, h.clock.now()],
    );
    expect((await h.ctx.db.query('SELECT erase_on_last_purge FROM accounts WHERE id=$1', [b.accountId])).rows[0].erase_on_last_purge).toBe(false);
    expect(await purgeSubscription(h.ctx, b.subscriptionId)).toBe('deleted');
    expect(await careRows(h, b.accountId)).toBe(0);
    expect((await h.ctx.db.query('SELECT email FROM accounts WHERE id=$1', [b.accountId])).rows[0].email).toBe(b.email);
  });

  it('purge jednej z dwóch osób kasuje jej link i raport z nocy; grafik konta zostaje dla rodzeństwa', async () => {
    h = await createHarness();
    const u = await h.signup();
    const body = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } });
    const a = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': randomUUID() }, body: body(`p1${Math.random().toString(36).slice(2, 6)}`) });
    expect(a.status).toBe(202);
    await h.queue.drain();
    h.clock.advance(1000);
    // druga osoba tego samego konta: okres próbny jest jeden na konto (AUD-058), więc płatny Standard opłacony od razu
    const b = await checkoutPerson(h, u.token, body(`p2${Math.random().toString(36).slice(2, 6)}`));
    expect(b.status).toBe(201);
    await h.queue.drain();
    expect((await h.api('PUT', '/v1/me/shifts', { token: u.token, body: { enabled: true, week: Array.from({ length: 7 }, () => ({ day: null, night: null })) } })).status).toBe(200);
    for (const [sub, label] of [[a.json.subscriptionId, 'A'], [b.json.subscriptionId, 'B']] as const) {
      expect((await h.api('POST', `/v1/me/share?subscriptionId=${sub}`, { token: u.token, body: { label, scope: 'now', days: 7, pin: false } })).status).toBe(201);
    }
    await h.ctx.db.query('UPDATE shift_settings SET last_report=$2::jsonb WHERE account_id=$1', [u.accountId, JSON.stringify({ at: 'x', items: [{ person: 'Zosia', lines: ['Minimum 66 mg/dL'] }] })]);
    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='retention', delete_after=$2, deletion_warned_at=$2 WHERE id=$1`,
      [a.json.subscriptionId, h.clock.now()],
    );
    expect(await purgeSubscription(h.ctx, a.json.subscriptionId)).toBe('deleted');
    expect((await h.ctx.db.query('SELECT label FROM share_links WHERE account_id=$1 ORDER BY label', [u.accountId])).rows.map((r) => r.label)).toEqual(['B']);
    const settings = (await h.ctx.db.query('SELECT enabled, last_report FROM shift_settings WHERE account_id=$1', [u.accountId])).rows[0];
    expect(settings.enabled).toBe(true);
    expect(settings.last_report).toBeNull();
    expect(Number((await h.ctx.db.query('SELECT count(*)::int AS n FROM shift_slots WHERE account_id=$1', [u.accountId])).rows[0].n)).toBe(14);
  });
});

/** jeden nagłówek o tej wartości; tablica albo „a, a” = dubel z handlera i hooka */
function headerOnce(headers: Record<string, unknown>, name: string, value: string) {
  const v = headers[name];
  expect(Array.isArray(v), `${name}=${JSON.stringify(v)}`).toBe(false);
  expect(v).toBe(value);
}

describe('nagłówki także gdy odpowiedź schodzi przed handlerem', () => {
  it('GET /v1/me/share: Cache-Control no-store przy 401 (brak sesji) i 403 (sesja admina)', async () => {
    h = await createHarness();
    const anon = await h.api('GET', '/v1/me/share');
    expect(anon.status).toBe(401);
    headerOnce(anon.headers, 'cache-control', 'no-store');

    const u = await h.signup();
    await h.ctx.db.query(`UPDATE accounts SET role='admin' WHERE id=$1`, [u.accountId]);
    const admin = await h.api('GET', '/v1/me/share', { token: await h.tokenFor(u.accountId) });
    expect(admin.status).toBe(403);
    expect(admin.json.code).toBe('forbidden');
    headerOnce(admin.headers, 'cache-control', 'no-store');
  });

  it('GET /v1/share i /v1/school: 200 i 404 mają jeden Referrer-Policy, 429 z limitera też', async () => {
    h = await createHarness();
    const a = await trial(h);
    await pollGlucose(h.ctx);
    const q = `?subscriptionId=${a.subscriptionId}`;
    const share = await h.api('POST', `/v1/me/share${q}`, { token: a.token, body: { label: 'Babcia', scope: 'now', days: 7, pin: false } });
    const stok = (share.json.link.url as string).split('/v/')[1]!;
    const school = await h.api('POST', `/v1/me/school/link${q}`, { token: a.token });
    const ktok = (school.json.link.url as string).split('/s/')[1]!;

    const okShare = await h.api('GET', `/v1/share/${stok}`);
    expect(okShare.status).toBe(200);
    headerOnce(okShare.headers, 'referrer-policy', 'no-referrer');
    const okSchool = await h.api('GET', `/v1/school/${ktok}`);
    expect(okSchool.status).toBe(200);
    headerOnce(okSchool.headers, 'referrer-policy', 'no-referrer');

    const missShare = await h.api('GET', '/v1/share/nope');
    expect(missShare.status).toBe(404);
    headerOnce(missShare.headers, 'referrer-policy', 'no-referrer');
    const missSchool = await h.api('GET', '/v1/school/nope');
    expect(missSchool.status).toBe(404);
    headerOnce(missSchool.headers, 'referrer-policy', 'no-referrer');

    const burst = async (url: string) => {
      let last = await h!.api('GET', url);
      for (let i = 0; i < 40 && last.status !== 429; i++) last = await h!.api('GET', url);
      return last;
    };
    const limitedShare = await burst('/v1/share/nope');
    expect(limitedShare.status).toBe(429);
    expect(limitedShare.json.code).toBe('rate_limited');
    headerOnce(limitedShare.headers, 'referrer-policy', 'no-referrer');
    const limitedSchool = await burst('/v1/school/nope');
    expect(limitedSchool.status).toBe(429);
    expect(limitedSchool.json.code).toBe('rate_limited');
    headerOnce(limitedSchool.headers, 'referrer-policy', 'no-referrer');
  });
});
