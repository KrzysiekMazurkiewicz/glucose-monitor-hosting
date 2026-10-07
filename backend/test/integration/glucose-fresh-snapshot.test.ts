import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCareTick } from '../../src/orchestrator/scheduler.js';
import { pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-015 (świeża migawka przed statystykami, profilem, archiwum i backfillem), AUD-080 (błąd pobrania w logu z etapem),
 * AUD-030 („brak danych” przy awarii pobierania to nie cisza sensora).
 */
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.restoreAllMocks(); });

const MIN = 60_000;
/** konto z próbną instancją (przed pierwszym pobraniem) i odbiorcą na Telegramie */
async function family(hh: Harness, chatId = '111') {
  const u = await hh.signup();
  const subdomain = `fs${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  expect((await hh.api('PUT', `/v1/me/alerts?subscriptionId=${r.json.subscriptionId}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  const code = new URL((await hh.api('POST', '/v1/me/alerts/telegram/link', { token: u.token })).json.url).searchParams.get('start')!;
  hh.telegram.push({ chatId, name: 'Kamil', text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
  return { instanceId: r.json.instanceId as string, subdomain };
}
const snapshot = async (hh: Harness, instanceId: string) => (await hh.ctx.db.query('SELECT * FROM glucose_snapshots WHERE instance_id=$1', [instanceId])).rows[0];
const calls = (hh: Harness, part: string) => hh.nightscout.calls.filter((c) => c.includes(part)).length;

describe('Świeża migawka 24 h przed resztą pobrania (AUD-015)', () => {
  it('timeout statystyk 14 dni – migawka z nowym niskim zapisana, alarm low zakolejkowany w tym ticku', async () => {
    h = await createHarness();
    const a = await family(h);
    await pollGlucose(h.ctx);
    const warn = vi.fn();
    h.ctx.log = { ...h.ctx.log, warn };
    h.nightscout.curves.set(a.subdomain, () => 63); // nowy niski cukier
    h.nightscout.slowPaths.set(a.subdomain, /count=4500/); // statystyki 14 dni nie mieszczą się w limicie czasu
    h.clock.advance(31 * MIN); // statystyki znów do przeliczenia (co 30 min)
    const rep = await runCareTick(h.ctx);
    expect(rep.errors).toEqual([]);
    const s = await snapshot(h, a.instanceId);
    expect(s.fetched_at).toEqual(h.clock.now());
    expect(s.error_at).toBeNull();
    expect(s.stats_error_at).toEqual(h.clock.now());
    expect(s.data.readings.at(-1)[1]).toBe(63);
    expect(s.data.stats14).not.toBeNull(); // poprzednie statystyki zostają
    const rules = (await h.ctx.db.query('SELECT rule FROM alert_log WHERE instance_id=$1', [a.instanceId])).rows.map((r) => r.rule);
    expect(rules).toContain('low');
    expect(h.telegram.sent.some((m) => m.chatId === '111' && m.text.includes('niski cukier'))).toBe(true);
    // log: instancja, etap, czas i komunikat – bez wartości glikemii i sekretu
    expect(warn).toHaveBeenCalledWith(
      { task: 'glucose', instance_id: a.instanceId, stage: 'stats', ms: expect.any(Number), err: 'nightscout /api/v1/entries/sgv.json: timeout after 5000 ms' },
      'glucose poll: stage failed',
    );
    // następny tick nie powtarza ciężkiego żądania; po 10 min – nowa próba
    const before = calls(h, 'count=4500');
    h.clock.advance(MIN);
    await pollGlucose(h.ctx);
    expect(calls(h, 'count=4500')).toBe(before);
    expect((await snapshot(h, a.instanceId)).fetched_at).toEqual(h.clock.now());
    h.nightscout.slowPaths.delete(a.subdomain);
    h.clock.advance(10 * MIN);
    await pollGlucose(h.ctx);
    const after = await snapshot(h, a.instanceId);
    expect(calls(h, 'count=4500')).toBe(before + 1);
    expect(after).toMatchObject({ stats_at: h.clock.now(), stats_error_at: null });
  });

  it('backfill pada 3 ticki z rzędu – fetched_at rośnie co tick', async () => {
    h = await createHarness();
    const a = await family(h);
    h.nightscout.slowPaths.set(a.subdomain, /count=27000/);
    const t0 = h.clock.now().getTime();
    const fetched: number[] = [];
    for (let i = 0; i < 3; i++) {
      expect(await pollGlucose(h.ctx)).toEqual({ polled: 1, failed: 0 });
      const s = await snapshot(h, a.instanceId);
      expect(s).toMatchObject({ error: null, error_at: null, backfilled_at: null, backfill_error_at: new Date(t0) });
      expect(s.data.readings.length).toBeGreaterThan(0);
      fetched.push(s.fetched_at.getTime());
      h.clock.advance(MIN);
    }
    expect(fetched).toEqual([t0, t0 + MIN, t0 + 2 * MIN]);
    // 90 dni wstecz: jedna próba na 3 ticki, z dłuższym limitem czasu niż zwykłe żądanie
    expect(calls(h, 'count=27000')).toBe(1);
    expect(h.nightscout.timeouts.filter((x) => x.path.includes('count=27000')).map((x) => x.timeoutMs)).toEqual([20_000]);
    // Nightscout znów szybki: kolejna próba po godzinie się udaje
    h.nightscout.slowPaths.delete(a.subdomain);
    h.clock.advance(60 * MIN);
    await pollGlucose(h.ctx);
    expect(await snapshot(h, a.instanceId)).toMatchObject({ backfilled_at: h.clock.now(), backfill_error_at: null });
    expect(calls(h, 'count=27000')).toBe(2);
  });
});

describe('Błąd pobrania w logu z etapem (AUD-080)', () => {
  it('błąd okna 24 h – log zawiera instance_id i etap', async () => {
    h = await createHarness();
    const a = await family(h);
    await pollGlucose(h.ctx);
    const warn = vi.fn();
    h.ctx.log = { ...h.ctx.log, warn };
    h.nightscout.slowPaths.set(a.subdomain, /devicestatus/);
    h.clock.advance(MIN);
    expect(await pollGlucose(h.ctx)).toEqual({ polled: 0, failed: 1 });
    expect(warn).toHaveBeenCalledWith(
      { task: 'glucose', instance_id: a.instanceId, stage: 'devicestatus', ms: expect.any(Number), err: 'nightscout /api/v1/devicestatus.json: timeout after 5000 ms' },
      'glucose poll: fetch failed',
    );
    expect(await snapshot(h, a.instanceId)).toMatchObject({ error: 'nightscout /api/v1/devicestatus.json: timeout after 5000 ms', error_at: h.clock.now() });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('free-secret-1234567');
  });
});

describe('„Brak danych” przy awarii pobierania (AUD-030)', () => {
  it('error_at > fetched_at i 25 min bez odczytów – no_data w wariancie awarii usługi', async () => {
    h = await createHarness();
    const a = await family(h);
    await pollGlucose(h.ctx);
    h.nightscout.failing.add(a.subdomain); // GlucareHub nie dostaje danych z Nightscouta tej osoby
    h.clock.advance(25 * MIN);
    const rep = await runCareTick(h.ctx);
    expect(rep.alerts).toMatchObject({ queued: 1, sent: 1 });
    const s = await snapshot(h, a.instanceId);
    expect(s.error_at.getTime()).toBeGreaterThan(s.fetched_at.getTime());
    const msg = h.telegram.sent.filter((m) => m.chatId === '111').at(-1)!.text;
    expect(msg).toMatch(/brak odczytów od \d+ min/);
    expect(msg).toContain('Nie możemy pobrać danych z Nightscouta');
    expect(msg).not.toMatch(/sensor \(|telefon i sensor/);
  });

  it('Nightscout odpowiada, ale sensor milczy – zwykły wariant „sprawdź telefon i sensor”', async () => {
    h = await createHarness();
    const a = await family(h);
    await pollGlucose(h.ctx);
    h.nightscout.empty.add(a.subdomain); // Nightscout działa, nowych odczytów brak
    h.clock.advance(25 * MIN);
    await runCareTick(h.ctx);
    expect((await snapshot(h, a.instanceId)).error_at).toBeNull();
    const msg = h.telegram.sent.filter((m) => m.chatId === '111').at(-1)!.text;
    expect(msg).toContain('Sprawdź telefon i sensor');
    expect(msg).not.toContain('Nightscouta');
  });
});
