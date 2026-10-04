import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/domain/time.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const idem = () => ({ 'idempotency-key': randomUUID() });
const n = async (sql: string, p: unknown[]) => Number((await h!.ctx.db.query(sql, p)).rows[0].n);

/** konto z okresem próbnym i uruchomioną instancją; po 3 dniach orchestrator pobiera odczyty (archiwum od założenia instancji) */
async function withData(hh: Harness, subdomain = `jr${Math.random().toString(36).slice(2, 8)}`) {
  const u = await hh.signup();
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: idem(),
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl', timezone: 'Europe/Warsaw' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  hh.clock.advanceDays(3);
  expect(await pollGlucose(hh.ctx)).toMatchObject({ failed: 0 });
  // 3 dni > TTL sesji (12 h): token z rejestracji już wygasł
  return { ...u, token: await hh.tokenFor(u.accountId), subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const iso = (hh: Harness, minutesAgo: number) => new Date(hh.clock.now().getTime() - minutesAgo * 60_000).toISOString();

describe('archiwum odczytów (orchestrator → glucose_readings / ns_treatments)', () => {
  it('pierwsze pobranie uzupełnia archiwum od założenia instancji; kolejne dopisuje tylko nowe odczyty, bez duplikatów; purge kasuje archiwum, dziennik i pytania', async () => {
    h = await createHarness();
    const a = await withData(h);
    const first = await n('SELECT count(*)::int AS n FROM glucose_readings WHERE instance_id=$1', [a.instanceId]);
    expect(first).toBeGreaterThan(3 * 280);
    expect(first).toBeLessThanOrEqual(3 * 288 + 1);
    expect(await n(`SELECT count(*)::int AS n FROM ns_treatments WHERE instance_id=$1 AND kind='meal'`, [a.instanceId])).toBeGreaterThanOrEqual(8);
    expect((await h.ctx.db.query('SELECT backfilled_at FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0].backfilled_at).not.toBeNull();

    h.clock.advance(10 * 60_000);
    await pollGlucose(h.ctx);
    const second = await n('SELECT count(*)::int AS n FROM glucose_readings WHERE instance_id=$1', [a.instanceId]);
    expect(second - first).toBe(2); // 10 min = 2 nowe odczyty

    await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'note', at: iso(h, 5), note: 'test' } });
    await h.api('POST', '/v1/me/visit-questions', { token: a.token, body: { text: 'Pytanie?' } });
    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [a.subscriptionId, h.clock.now()]);
    expect(await purgeSubscription(h.ctx, a.subscriptionId)).toBe('deleted');
    for (const t of ['glucose_readings', 'ns_treatments']) expect(await n(`SELECT count(*)::int AS n FROM ${t} WHERE instance_id=$1`, [a.instanceId])).toBe(0);
    for (const t of ['journal_entries', 'visit_questions']) expect(await n(`SELECT count(*)::int AS n FROM ${t} WHERE subscription_id=$1`, [a.subscriptionId])).toBe(0);
  });
});

describe('dziennik /v1/me/journal', () => {
  it('zapis posiłku z tagami, lista z wpisami z Nightscouta (tylko do odczytu), reakcja cukru i podsumowanie', async () => {
    h = await createHarness();
    // znana krzywa zamiast sinusoid zależnych od subdomeny: 110 do posiłku, szczyt 190 po 60 min, znów 110 po 120 min
    const mealAt = h.clock.now().getTime() + 3 * DAY_MS - 4 * 3_600_000; // withData przesuwa zegar o 3 dni
    h.nightscout.curves.set('jrmeal01', (t) => {
      const m = (t - mealAt) / 60_000;
      return m <= 0 || m >= 120 ? 110 : 190 - (80 * Math.abs(m - 60)) / 60;
    });
    const a = await withData(h, 'jrmeal01');
    const c = await h.api('POST', '/v1/me/journal', { token: a.token, headers: idem(), body: { kind: 'meal', at: new Date(mealAt).toISOString(), title: 'Obiad', carbs: 45, tags: ['Szkoła', 'obiad', 'obiad'] } });
    expect(c.status).toBe(201);
    expect(c.json).toMatchObject({ source: 'own', editable: true, kind: 'meal', title: 'Obiad', carbs: 45, tags: ['szkoła', 'obiad'] });

    const j = await h.api('GET', '/v1/me/journal?days=7', { token: a.token });
    expect(j.status).toBe(200);
    expect(j.json).toMatchObject({ subscriptionId: a.subscriptionId, subdomain: a.subdomain, units: 'mg/dl', timeZone: 'Europe/Warsaw' });
    const own = j.json.items.find((x: any) => x.id === c.json.id);
    // powrót = pierwszy odczyt ≤ przed + 20 mg/dL
    expect(own.response.meal).toEqual({ before: 110, peak: 190, peakAfterMin: 60, after2h: 110, rise: 80, backAfterMin: 105, complete: true });
    const ns = j.json.items.filter((x: any) => x.source === 'nightscout');
    expect(ns.length).toBeGreaterThan(0);
    expect(ns.every((x: any) => x.editable === false && x.id.startsWith('ns:'))).toBe(true);
    expect(ns.some((x: any) => x.kind === 'activity' && x.response?.activity)).toBe(true);
    expect(j.json.summary.counts.meal).toBeGreaterThanOrEqual(1);
    expect(j.json.summary.carbsPerDay).toBeGreaterThan(0);
    expect(j.json.summary.meals.analysed).toBeGreaterThan(0);
    expect(j.json.summary.meals.byPart).toHaveLength(4);
    expect(j.json.summary.tags).toEqual(expect.arrayContaining([expect.objectContaining({ tag: 'szkoła', count: 1 })]));
    expect(j.json.tags).toEqual(expect.arrayContaining(['obiad', 'szkoła']));
    // filtr rodzaju: tylko insulina, podsumowanie dalej z całego okresu
    const ins = await h.api('GET', '/v1/me/journal?days=7&kind=insulin', { token: a.token });
    expect(ins.json.items.every((x: any) => x.kind === 'insulin')).toBe(true);
    expect(ins.json.summary.counts.meal).toBe(j.json.summary.counts.meal);
  });

  it('walidacja: wymagane pola rodzaju, zakres czasu, HbA1c, tagi; zmiana i usunięcie tylko własnych wpisów', async () => {
    h = await createHarness();
    const a = await withData(h);
    const other = await h.signup();
    const post = (body: Record<string, unknown>, token = a.token) => h!.api('POST', '/v1/me/journal', { token, body });
    expect((await post({ kind: 'meal', at: iso(h, 10) })).status).toBe(422);
    expect((await post({ kind: 'insulin', at: iso(h, 10) })).json.code).toBe('validation_error');
    expect((await post({ kind: 'hba1c', at: iso(h, 10), value: 25 })).status).toBe(422);
    expect((await post({ kind: 'note', at: iso(h, 10), note: 'x', tags: ['ma spację'] })).status).toBe(422);
    expect((await post({ kind: 'note', at: iso(h, 2 * 365 * 24 * 60), note: 'stare' })).json.code).toBe('journal_at_out_of_range');
    expect((await post({ kind: 'note', at: iso(h, 10), note: 'x', extra: 1 })).status).toBe(422);

    const e = await post({ kind: 'insulin', at: iso(h, 30), insulin: 3.2, note: 'pen' });
    expect(e.status).toBe(201);
    const p = await h.api('PATCH', `/v1/me/journal/${e.json.id}`, { token: a.token, body: { insulin: 4, tags: ['korekta'] } });
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ insulin: 4, tags: ['korekta'], kind: 'insulin', note: 'pen' });
    expect((await h.api('PATCH', `/v1/me/journal/${e.json.id}`, { token: a.token, body: { insulin: null } })).status).toBe(422);
    // cudzy wpis, wpis z Nightscouta, nie-UUID → 404 (bez IDOR)
    expect((await h.api('PATCH', `/v1/me/journal/${e.json.id}`, { token: other.token, body: { insulin: 1 } })).status).toBe(404);
    expect((await h.api('DELETE', `/v1/me/journal/${e.json.id}`, { token: other.token })).status).toBe(404);
    expect((await h.api('DELETE', '/v1/me/journal/ns:meal:123', { token: a.token })).json.code).toBe('journal_entry_not_found');
    expect((await h.api('GET', `/v1/me/journal?subscriptionId=${a.subscriptionId}`, { token: other.token })).status).toBe(404);
    expect((await h.api('DELETE', `/v1/me/journal/${e.json.id}`, { token: a.token })).status).toBe(204);
    const after = await h.api('GET', '/v1/me/journal?days=1', { token: a.token });
    expect(after.json.items.some((x: any) => x.id === e.json.id)).toBe(false);
    expect((await h.api('GET', '/v1/me/journal?days=91', { token: a.token })).status).toBe(422);
  });
});

describe('raporty /v1/me/reports, CSV i pytania do lekarza', () => {
  it('raport 14 dni: statystyki, AGP 48 przedziałów, 14 profili dziennych, wnioski, HbA1c z dziennika; 7 dni → 422', async () => {
    h = await createHarness();
    const a = await withData(h);
    await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'hba1c', at: iso(h, 60), value: 6.9 } });
    const r = await h.api('GET', '/v1/me/reports?days=14', { token: a.token });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ subscriptionId: a.subscriptionId, days: 14, units: 'mg/dl', hba1c: { value: 6.9 }, previous: null });
    expect(r.json.stats.readings).toBeGreaterThan(800);
    expect(r.json.stats.activePct).toBeGreaterThan(15);
    expect(r.json.stats.activePct).toBeLessThan(30); // 3 z 14 dni
    expect(r.json.stats.bands.reduce((s: number, x: number) => s + x, 0)).toBeCloseTo(100, 0);
    expect(r.json.agp).toHaveLength(48);
    expect(r.json.agp.filter(Boolean).length).toBe(48);
    expect(r.json.agp[0]).toHaveLength(5);
    expect(r.json.daily).toHaveLength(14);
    expect(r.json.daily.at(-1).mean).toBeGreaterThan(0);
    expect(r.json.therapy.carbsPerDay).toBeGreaterThan(0);
    expect(r.json.insights).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'low_data', tone: 'warn' })]));
    expect(r.json.dataSince).not.toBeNull();
    expect((await h.api('GET', '/v1/me/reports?days=7', { token: a.token })).status).toBe(422);
  });

  it('CSV: odczyty i wpisy, formuły arkusza zneutralizowane, nagłówki pliku', async () => {
    h = await createHarness();
    const a = await withData(h, 'jrcsv01');
    await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'meal', at: iso(h, 30), title: '=HYPERLINK("x")', carbs: 20 } });
    const res = await h.app.inject({ method: 'GET', url: '/v1/me/reports/export.csv?days=14', headers: { authorization: `Bearer ${a.token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="glucarehub-jrcsv01-14d-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('time_utc,time_local (Europe/Warsaw),type,glucose_mgdl,glucose_mmol,carbs_g,insulin_u,minutes,hba1c_pct,title,tags,note');
    expect(lines.filter((l) => l.includes(',glucose,')).length).toBeGreaterThan(800);
    expect(res.body).toContain(`"'=HYPERLINK(""x"")"`);
    expect(res.body).toContain('[Nightscout]');
  });

  it('pytania do lekarza: dodanie, odhaczenie, kolejność w raporcie, cudze → 404, usunięcie', async () => {
    h = await createHarness();
    const a = await withData(h);
    const other = await h.signup();
    const q1 = await h.api('POST', '/v1/me/visit-questions', { token: a.token, body: { text: 'Czy zmienić przelicznik na śniadanie?' } });
    const q2 = await h.api('POST', '/v1/me/visit-questions', { token: a.token, body: { text: 'Jak postępować przy WF?' } });
    expect(q1.status).toBe(201);
    expect(q1.json).toMatchObject({ done: false, text: 'Czy zmienić przelicznik na śniadanie?' });
    expect((await h.api('POST', '/v1/me/visit-questions', { token: a.token, body: { text: '' } })).status).toBe(422);
    const d = await h.api('PATCH', `/v1/me/visit-questions/${q1.json.id}`, { token: a.token, body: { done: true } });
    expect(d.json.done).toBe(true);
    const r = await h.api('GET', '/v1/me/reports', { token: a.token });
    expect(r.json.questions.map((q: any) => q.id)).toEqual([q2.json.id, q1.json.id]); // otwarte najpierw
    expect((await h.api('PATCH', `/v1/me/visit-questions/${q1.json.id}`, { token: other.token, body: { done: false } })).status).toBe(404);
    expect((await h.api('DELETE', `/v1/me/visit-questions/${q2.json.id}`, { token: other.token })).json.code).toBe('question_not_found');
    expect((await h.api('DELETE', `/v1/me/visit-questions/${q2.json.id}`, { token: a.token })).status).toBe(204);
  });
});

describe('Karty posiłków (GET /v1/me/meal-cards)', () => {
  it('own meals with the same name are one card with the averaged response from the archive; nightscout meals without a name are only counted; other accounts see nothing', async () => {
    h = await createHarness();
    const a = await withData(h);
    for (const [minutesAgo, title] of [[24 * 60, 'Owsianka z jabłkiem'], [48 * 60, 'owsianka z jabłkiem'], [30 * 60, 'Bułka z dżemem']] as const) {
      const r = await h.api('POST', `/v1/me/journal?subscriptionId=${a.subscriptionId}`, { token: a.token, headers: idem(), body: { at: iso(h, minutesAgo), kind: 'meal', title, carbs: 40 } });
      expect(r.status).toBe(201);
    }
    const res = await h.api('GET', `/v1/me/meal-cards?subscriptionId=${a.subscriptionId}&days=30`, { token: a.token });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ subscriptionId: a.subscriptionId, days: 30, units: 'mg/dl' });
    expect(res.json.curveSteps).toHaveLength(17);
    const titles = res.json.cards.map((c: { title: string; count: number }) => [c.title, c.count]);
    expect(titles).toEqual([['Owsianka z jabłkiem', 2], ['Bułka z dżemem', 1]]);
    const o = res.json.cards[0];
    expect(o.analysed).toBe(2); // the fake archive has readings around both meals
    expect(typeof o.avgRise).toBe('number');
    expect(o.curve).toHaveLength(17);
    expect(o.items).toHaveLength(2);
    expect(res.json.untitled).toBeGreaterThan(0); // meals from the (fake) loop have no name

    const other = await h.signup();
    expect((await h.api('GET', `/v1/me/meal-cards?subscriptionId=${a.subscriptionId}`, { token: other.token })).status).toBe(404);
    expect((await h.api('GET', '/v1/me/meal-cards?days=3', { token: a.token })).status).toBe(422);
  });
});
