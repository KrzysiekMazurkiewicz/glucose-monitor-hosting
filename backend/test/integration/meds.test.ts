import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/* Leki i pomiary (/v1/me/meds*, funkcja screen_meds): lista leków, przyjęcia, pomiary dodatkowe, widok z zakresem dat, eksport CSV. */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const DAY = 86_400_000;
const idem = () => ({ 'idempotency-key': randomUUID() });
const n = async (sql: string, p: unknown[]) => Number((await h!.ctx.db.query(sql, p)).rows[0].n);

interface Person { token: string; accountId: string; subscriptionId: string; subdomain: string }
/** konto z okresem próbnym, uruchomioną instancją i jednostkami glukozy instancji */
async function person(hh: Harness, units: 'mg/dl' | 'mmol' = 'mg/dl'): Promise<Person> {
  const u = await hh.signup();
  const subdomain = `md${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: idem(),
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units, timezone: 'Europe/Warsaw' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { token: u.token, accountId: u.accountId, subscriptionId: r.json.subscriptionId as string, subdomain };
}
const ago = (min: number) => new Date(h!.clock.now().getTime() - min * 60_000).toISOString();
const ahead = (min: number) => new Date(h!.clock.now().getTime() + min * 60_000).toISOString();
const call = (p: Person, method: string, url: string, body?: unknown, headers?: Record<string, string>) => h!.api(method, url, { token: p.token, body, headers });

async function addMed(p: Person, over: Record<string, unknown> = {}) {
  const r = await call(p, 'POST', '/v1/me/meds/medications', { name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4, ...over }, idem());
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json as { id: string; name: string; kind: string; unit: string; defaultDose: number | null; archived: boolean };
}
const view = async (p: Person, qs = '') => {
  const r = await call(p, 'GET', `/v1/me/meds${qs}`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as { subscriptionId: string; units: string; timeZone: string; from: string; to: string; medications: any[]; lastIntakes: Record<string, string>; items: any[]; truncated: boolean };
};
const errFields = (r: { json: any }) => (r.json.errors as { field: string }[]).map((e) => e.field);

describe('lista leków i przyjęcia', () => {
  it('lek, szybki zapis jednym kliknięciem z dawką domyślną, własna dawka i czas, zmiana oraz cofnięcie', async () => {
    h = await createHarness();
    const a = await person(h);
    expect(await n(`SELECT count(*)::int AS n FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_meds'`, [a.subscriptionId])).toBe(1);
    const nova = await addMed(a);
    expect(nova).toMatchObject({ name: 'Novorapid', kind: 'insulin_rapid', unit: 'u', defaultDose: 4, archived: false });
    const tab = await addMed(a, { name: 'Metformina', kind: 'oral', unit: 'tab', defaultDose: null });

    // szybki zapis: sam medicationId = teraz i dawka domyślna
    const q = await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: nova.id }, idem());
    expect(q.status).toBe(201);
    expect(q.json).toMatchObject({ source: 'meds', kind: 'intake', medicationId: nova.id, dose: 4, unit: 'u', at: h.clock.now().toISOString(), medication: { name: 'Novorapid', kind: 'insulin_rapid', unit: 'u' } });

    // lek bez dawki domyślnej wymaga dawki
    const noDose = await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: tab.id }, idem());
    expect(noDose.status).toBe(422);
    expect(noDose.json.code).toBe('validation_error');
    expect(errFields(noDose)).toEqual(['dose']);

    // własny czas i dawka
    const own = await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: tab.id, at: ago(90), dose: 1.5, note: 'po obiedzie' }, idem());
    expect(own.status).toBe(201);
    expect(own.json).toMatchObject({ dose: 1.5, unit: 'tab', note: 'po obiedzie', at: ago(90) });

    const v = await view(a);
    expect(v).toMatchObject({ subscriptionId: a.subscriptionId, units: 'mg/dl', timeZone: 'Europe/Warsaw' });
    expect(v.medications.map((m) => m.name)).toEqual(['Metformina', 'Novorapid']); // alfabetycznie, aktywne
    expect(v.items.map((i) => i.id)).toEqual([q.json.id, own.json.id]); // od najnowszego
    expect(v.lastIntakes).toEqual({ [nova.id]: h.clock.now().toISOString(), [tab.id]: ago(90) });

    // zmiana czasu, dawki i notatki; lek się nie zmienia
    const p = await call(a, 'PATCH', `/v1/me/meds/intakes/${own.json.id}`, { dose: 2, note: null, at: ago(120) });
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ dose: 2, note: null, at: ago(120), medicationId: tab.id });
    const bad = await call(a, 'PATCH', `/v1/me/meds/intakes/${own.json.id}`, { dose: 101 });
    expect(bad.status).toBe(422); // sufit tabletek
    expect(errFields(bad)).toEqual(['dose']);

    // cofnięcie ostatniego wpisu
    const del = await call(a, 'DELETE', `/v1/me/meds/intakes/${q.json.id}`);
    expect(del.status).toBe(204);
    const after = await view(a);
    expect(after.items.map((i) => i.id)).toEqual([own.json.id]);
    expect(after.lastIntakes).toEqual({ [tab.id]: ago(120) });
    expect((await call(a, 'DELETE', `/v1/me/meds/intakes/${q.json.id}`)).status).toBe(404);
  });

  it('zmiana leku, archiwizacja zamiast kasowania leku z historią, przywrócenie, limit leków na osobę', async () => {
    h = await createHarness();
    const a = await person(h);
    const m = await addMed(a, { defaultDose: 200 });
    const upd = await call(a, 'PATCH', `/v1/me/meds/medications/${m.id}`, { name: 'Novorapid FlexPen', defaultDose: 6 });
    expect(upd.json).toMatchObject({ name: 'Novorapid FlexPen', defaultDose: 6 });
    // zmiana jednostki wymaga dawki domyślnej zgodnej z nową jednostką
    const m2 = await addMed(a, { name: 'Lek 2', kind: 'other', unit: 'mg', defaultDose: 200 });
    const unit = await call(a, 'PATCH', `/v1/me/meds/medications/${m2.id}`, { unit: 'tab' });
    expect(unit.status).toBe(422);
    expect(errFields(unit)).toEqual(['defaultDose']);
    expect((await call(a, 'PATCH', `/v1/me/meds/medications/${m2.id}`, { unit: 'tab', defaultDose: 2 })).json).toMatchObject({ unit: 'tab', defaultDose: 2 });

    // lek z historią: usunięcie 409, archiwizacja zachowuje historię
    const intake = await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem());
    expect(intake.status).toBe(201);
    const used = await call(a, 'DELETE', `/v1/me/meds/medications/${m.id}`);
    expect(used.status).toBe(409);
    expect(used.json.code).toBe('medication_in_use');
    const arch = await call(a, 'PATCH', `/v1/me/meds/medications/${m.id}`, { archived: true });
    expect(arch.json.archived).toBe(true);
    h.clock.advance(60_000);
    const onArchived = await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem());
    expect(onArchived.status).toBe(409);
    expect(onArchived.json.code).toBe('medication_archived');
    const v = await view(a);
    expect(v.medications.map((x) => [x.name, x.archived])).toEqual([['Lek 2', false], ['Novorapid FlexPen', true]]); // aktywne pierwsze
    expect(v.items).toHaveLength(1); // historia zostaje
    const back = await call(a, 'PATCH', `/v1/me/meds/medications/${m.id}`, { archived: false });
    expect(back.json.archived).toBe(false);
    expect((await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem())).status).toBe(201);

    // lek bez historii można usunąć
    expect((await call(a, 'DELETE', `/v1/me/meds/medications/${m2.id}`)).status).toBe(204);
    expect((await call(a, 'DELETE', `/v1/me/meds/medications/${m2.id}`)).status).toBe(404);

    // limit 60 leków na osobę
    await h.ctx.db.query(
      `INSERT INTO medications(account_id, subscription_id, name, kind, unit, created_at, updated_at)
       SELECT $1, $2, 'Lek ' || g, 'other', 'mg', now(), now() FROM generate_series(1, 59) g`,
      [a.accountId, a.subscriptionId],
    );
    const full = await call(a, 'POST', '/v1/me/meds/medications', { name: 'Za dużo', kind: 'other', unit: 'mg' }, idem());
    expect(full.status).toBe(409);
    expect(full.json.code).toBe('too_many_medications');
  });

  it('walidacja leku: pusta nazwa, nieznany rodzaj i jednostka, dawka ponad sufit jednostki, nieznane pole', async () => {
    h = await createHarness();
    const a = await person(h);
    const post = (b: unknown) => call(a, 'POST', '/v1/me/meds/medications', b, idem());
    expect(errFields(await post({ name: '  ', kind: 'oral', unit: 'mg' }))).toEqual(['name']);
    expect(errFields(await post({ name: 'x', kind: 'syrop', unit: 'mg' }))).toEqual(['kind']);
    expect(errFields(await post({ name: 'x', kind: 'oral', unit: 'g' }))).toEqual(['unit']);
    expect(errFields(await post({ name: 'x', kind: 'insulin_rapid', unit: 'u', defaultDose: 301 }))).toEqual(['defaultDose']);
    expect(errFields(await post({ name: 'x', kind: 'oral', unit: 'mg', defaultDose: 0 }))).toEqual(['defaultDose']);
    expect((await post({ name: 'x', kind: 'oral', unit: 'mg', foo: 1 })).status).toBe(422);
  });
});

describe('pomiary dodatkowe', () => {
  it('glukoza w jednostkach instancji (mmol) bez dryfu przeliczenia, valueMgdl z jednej stałej', async () => {
    h = await createHarness();
    const mmol = await person(h, 'mmol');
    const r = await call(mmol, 'POST', '/v1/me/meds/readings', { type: 'glucose', value: 5.6, at: ago(10) }, idem());
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ source: 'meds', kind: 'reading', type: 'glucose', value: 5.6, unit: 'mmol', valueMgdl: 100.9 });
    const v = await view(mmol);
    expect(v.units).toBe('mmol');
    expect(v.items[0]).toMatchObject({ value: 5.6, unit: 'mmol' }); // zapisana wartość wraca bez zaokrąglenia
    // jawna jednostka mg/dL u osoby z mmol
    const mg = await call(mmol, 'POST', '/v1/me/meds/readings', { type: 'glucose', value: 100, unit: 'mg/dl', at: ago(20) }, idem());
    expect(mg.json).toMatchObject({ value: 100, unit: 'mg/dl', valueMgdl: 100 });

    const std = await person(h, 'mg/dl');
    const d = await call(std, 'POST', '/v1/me/meds/readings', { type: 'glucose', value: 142 }, idem());
    expect(d.json).toMatchObject({ unit: 'mg/dl', valueMgdl: 142 });
  });

  it('zakresy i jednostki per typ: za mało, za dużo, miejsca po przecinku, ciśnienie, zła jednostka', async () => {
    h = await createHarness();
    const a = await person(h, 'mg/dl');
    const post = (b: Record<string, unknown>) => call(a, 'POST', '/v1/me/meds/readings', b, idem());
    expect(errFields(await post({ type: 'glucose', value: 19 }))).toEqual(['value']);
    expect(errFields(await post({ type: 'glucose', value: 801 }))).toEqual(['value']);
    expect(errFields(await post({ type: 'glucose', value: 100.5 }))).toEqual(['value']);
    expect(errFields(await post({ type: 'glucose', value: 5.65, unit: 'mmol' }))).toEqual(['value']);
    expect(errFields(await post({ type: 'glucose', value: 100, unit: 'g' }))).toEqual(['unit']);
    expect(errFields(await post({ type: 'weight', value: 72.45 }))).toEqual(['value']);
    expect(errFields(await post({ type: 'weight', value: 72, unit: 'lb' }))).toEqual(['unit']);
    expect(errFields(await post({ type: 'ketones', value: 20.1 }))).toEqual(['value']);
    expect(errFields(await post({ type: 'temperature', value: 46 }))).toEqual(['value']);
    expect(errFields(await post({ type: 'blood_pressure', value: 120 }))).toEqual(['value2']);
    expect(errFields(await post({ type: 'blood_pressure', value: 80, value2: 120 }))).toEqual(['value2']);
    expect(errFields(await post({ type: 'weight', value: 70, value2: 5 }))).toEqual(['value2']);
    expect((await post({ type: 'hba1c', value: 7 })).status).toBe(422); // HbA1c idzie przez Dziennik
    expect((await post({ type: 'weight', value: 70, foo: 1 })).status).toBe(422);
    expect(await n('SELECT count(*)::int AS n FROM measurements WHERE subscription_id=$1', [a.subscriptionId])).toBe(0);

    const ok = [
      { type: 'weight', value: 72.4, unit: 'kg' },
      { type: 'blood_pressure', value: 120, value2: 80, unit: 'mmhg' },
      { type: 'ketones', value: 0, unit: 'mmol/l' },
      { type: 'temperature', value: 36.6, unit: 'c' },
    ];
    for (const [i, b] of ok.entries()) {
      const r = await post({ ...b, at: ago(5 + i) });
      expect(r.status, JSON.stringify(r.json)).toBe(201);
      expect(r.json).toMatchObject({ type: b.type, value: b.value, unit: b.unit, valueMgdl: null });
    }
    // ciśnienie: oba odczyty wracają, zmiana tylko skurczowego sprawdza całość
    const bp = (await view(a, '?kinds=blood_pressure')).items[0];
    expect(bp).toMatchObject({ value: 120, value2: 80 });
    expect((await call(a, 'PATCH', `/v1/me/meds/readings/${bp.id}`, { value: 70 })).status).toBe(422); // skurczowe niższe od rozkurczowego
    const fixed = await call(a, 'PATCH', `/v1/me/meds/readings/${bp.id}`, { value: 130, value2: 85, note: 'rano' });
    expect(fixed.json).toMatchObject({ value: 130, value2: 85, note: 'rano' });
    expect((await call(a, 'PATCH', `/v1/me/meds/readings/${bp.id}`, { value2: null })).status).toBe(422);
    expect((await call(a, 'DELETE', `/v1/me/meds/readings/${bp.id}`)).status).toBe(204);
    expect((await view(a, '?kinds=blood_pressure')).items).toEqual([]);
  });
});

describe('widok: zakres dat, filtr rodzajów, HbA1c z Dziennika', () => {
  it('domyślnie ostatnie 7 dni; from i to; filtr rodzajów; HbA1c z Dziennika tylko do odczytu; granice zakresu', async () => {
    h = await createHarness();
    const a = await person(h);
    const m = await addMed(a);
    const intake = (await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id, at: ago(60) }, idem())).json;
    const gl = (await call(a, 'POST', '/v1/me/meds/readings', { type: 'glucose', value: 120, at: ago(26 * 60) }, idem())).json;
    const wt = (await call(a, 'POST', '/v1/me/meds/readings', { type: 'weight', value: 70, at: ago(3 * 24 * 60) }, idem())).json;
    const old = (await call(a, 'POST', '/v1/me/meds/readings', { type: 'weight', value: 71, at: ago(10 * 24 * 60) }, idem())).json;
    const jr = await call(a, 'POST', '/v1/me/journal', { kind: 'hba1c', at: ago(2 * 24 * 60), value: 7.2 }, idem());
    expect(jr.status).toBe(201);

    const def = await view(a);
    expect(def.items.map((i) => i.id)).toEqual([intake.id, gl.id, jr.json.id, wt.id]); // bez wpisu sprzed 10 dni
    expect(def.items.find((i) => i.id === jr.json.id)).toEqual({ id: jr.json.id, source: 'journal', kind: 'hba1c', at: ago(2 * 24 * 60), value: 7.2, note: null });
    expect(def.truncated).toBe(false);

    const wide = await view(a, `?from=${encodeURIComponent(ago(12 * 24 * 60))}&to=${encodeURIComponent(ago(0))}`);
    expect(wide.items).toHaveLength(5);
    expect(wide.items[wide.items.length - 1].id).toBe(old.id);
    expect((await view(a, '?days=30')).items).toHaveLength(5);

    expect((await view(a, '?kinds=intake,weight')).items.map((i) => i.id)).toEqual([intake.id, wt.id]);
    expect((await view(a, '?kinds=hba1c')).items.map((i) => i.source)).toEqual(['journal']);
    expect((await view(a, '?kinds=glucose')).items.map((i) => i.id)).toEqual([gl.id]);

    const unknown = await call(a, 'GET', '/v1/me/meds?kinds=intake,bogus');
    expect(unknown.status).toBe(422);
    expect(errFields(unknown)).toEqual(['kinds']);
    const tooLong = await call(a, 'GET', `/v1/me/meds?from=${encodeURIComponent(ago(400 * 24 * 60))}&to=${encodeURIComponent(ago(0))}`);
    expect(tooLong.status).toBe(422);
    expect(tooLong.json.code).toBe('meds_range_too_long');
    const reversed = await call(a, 'GET', `/v1/me/meds?from=${encodeURIComponent(ago(0))}&to=${encodeURIComponent(ago(60))}`);
    expect(reversed.status).toBe(422);
    expect(errFields(reversed)).toEqual(['from']);
    expect((await call(a, 'GET', '/v1/me/meds?days=367')).status).toBe(422);
    expect((await call(a, 'GET', '/v1/me/meds?foo=1')).status).toBe(422);
  });

  it('czas wpisu: do 5 minut w przód i nie starszy niż 3 lata', async () => {
    h = await createHarness();
    const a = await person(h);
    const m = await addMed(a);
    const post = (at: string) => call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id, at }, idem());
    expect((await post(ahead(4))).status).toBe(201);
    const future = await post(ahead(6));
    expect(future.status).toBe(422);
    expect(future.json.code).toBe('meds_at_out_of_range');
    expect((await post(ago(1000 * 24 * 60))).status).toBe(201);
    expect((await post(ago(1100 * 24 * 60))).json.code).toBe('meds_at_out_of_range');
    const rd = await call(a, 'POST', '/v1/me/meds/readings', { type: 'weight', value: 70, at: ahead(6) }, idem());
    expect(rd.json.code).toBe('meds_at_out_of_range');
    // zmiana czasu istniejącego wpisu podlega tej samej regule
    const e = (await post(ago(30))).json;
    expect((await call(a, 'PATCH', `/v1/me/meds/intakes/${e.id}`, { at: ahead(10) })).json.code).toBe('meds_at_out_of_range');
  });
});

describe('duplikaty i idempotencja', () => {
  it('ten sam klucz zwraca ten sam wpis, bez klucza ta sama chwila i dawka to 409; podwójne kliknięcie nie robi dwóch wpisów', async () => {
    h = await createHarness();
    const a = await person(h);
    const m = await addMed(a);
    const key = { 'idempotency-key': randomUUID() };
    const body = { medicationId: m.id };
    const first = await call(a, 'POST', '/v1/me/meds/intakes', body, key);
    const second = await call(a, 'POST', '/v1/me/meds/intakes', body, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.json.id).toBe(first.json.id);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(await n('SELECT count(*)::int AS n FROM med_intakes WHERE subscription_id=$1', [a.subscriptionId])).toBe(1);

    // bez klucza: ten sam lek, ta sama chwila (zegar stoi) i ta sama dawka
    const dup = await call(a, 'POST', '/v1/me/meds/intakes', body, idem());
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('intake_duplicate');
    // inna dawka w tej samej chwili to osobne przyjęcie
    expect((await call(a, 'POST', '/v1/me/meds/intakes', { ...body, dose: 5 }, idem())).status).toBe(201);

    const rb = { type: 'weight', value: 70, at: ago(5) };
    const r1 = await call(a, 'POST', '/v1/me/meds/readings', rb, key);
    const r2 = await call(a, 'POST', '/v1/me/meds/readings', rb, key);
    expect(r2.json.id).toBe(r1.json.id);
    expect(await n('SELECT count(*)::int AS n FROM measurements WHERE subscription_id=$1', [a.subscriptionId])).toBe(1);
    const rd = await call(a, 'POST', '/v1/me/meds/readings', rb, idem());
    expect(rd.status).toBe(409);
    expect(rd.json.code).toBe('measurement_duplicate');
    // zmiana wpisu na istniejący duplikat też jest odrzucona
    const other = (await call(a, 'POST', '/v1/me/meds/readings', { ...rb, value: 71 }, idem())).json;
    expect((await call(a, 'PATCH', `/v1/me/meds/readings/${other.id}`, { value: 70 })).json.code).toBe('measurement_duplicate');
  });
});

describe('uprawnienie ekranu i izolacja kont', () => {
  it('bez screen_meds dodanie i zmiana to 403 screen_not_entitled, odczyt tylko do odczytu działa (R2B-3); zachowana funkcja działa, wygasła nie', async () => {
    h = await createHarness();
    const a = await person(h);
    const m = await addMed(a);
    const intake = (await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id, at: ago(5) }, idem())).json;
    const reading = (await call(a, 'POST', '/v1/me/meds/readings', { type: 'weight', value: 70, at: ago(6) }, idem())).json;

    const drop = () => h!.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_meds'`, [a.subscriptionId]);
    await drop();
    // usunięcie pojedynczego wpisu i odczyt bez ekranu: test/integration/screen-gate.test.ts (R2B-3, decyzja właściciela 9.10.2026)
    const denied: [string, string, unknown?][] = [
      ['POST', '/v1/me/meds/medications', { name: 'x', kind: 'oral', unit: 'mg' }],
      ['PATCH', `/v1/me/meds/medications/${m.id}`, { name: 'y' }],
      ['POST', '/v1/me/meds/intakes', { medicationId: m.id }],
      ['PATCH', `/v1/me/meds/intakes/${intake.id}`, { dose: 5 }],
      ['POST', '/v1/me/meds/readings', { type: 'weight', value: 71 }],
      ['PATCH', `/v1/me/meds/readings/${reading.id}`, { value: 72 }],
    ];
    for (const [method, url, body] of denied) {
      const r = await call(a, method, url, body, method === 'POST' ? idem() : undefined);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.json, `${method} ${url}`).toMatchObject({ code: 'screen_not_entitled', feature: 'screen_meds' });
    }
    expect(await n('SELECT count(*)::int AS n FROM med_intakes WHERE subscription_id=$1', [a.subscriptionId])).toBe(1); // nic nie skasowane ani dopisane
    expect((await view(a)).items.map((i) => i.id)).toEqual([intake.id, reading.id]);
    // eksport CSV bez ekranu działa: własne dane zabiera się zawsze (decyzja koordynatora 8.10.2026, AUD-027)
    const csv = await call(a, 'GET', '/v1/me/meds/export.csv?days=30');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');

    // zachowana do końca subskrypcji (retained) wystarcza
    const change = () => call(a, 'PATCH', `/v1/me/meds/intakes/${intake.id}`, { dose: 5 });
    await h.ctx.db.query(`INSERT INTO subscription_entitlements(subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,'screen_meds','retained',NULL,now())`, [a.subscriptionId]);
    expect((await change()).status).toBe(200);
    // wygasła nie
    await drop();
    await h.ctx.db.query(`INSERT INTO subscription_entitlements(subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,'screen_meds','plan',$2,now())`, [a.subscriptionId, new Date(h.clock.now().getTime() - 60_000)]);
    expect((await change()).status).toBe(403);
    // a przyszły termin tak
    await drop();
    await h.ctx.db.query(`INSERT INTO subscription_entitlements(subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,'screen_meds','plan',$2,now())`, [a.subscriptionId, new Date(h.clock.now().getTime() + DAY)]);
    expect((await change()).status).toBe(200);
  });

  it('uprawnienie dotyczy TEJ osoby (subskrypcji): druga osoba konta bez screen_meds ma tylko odczyt, pierwsza działa', async () => {
    h = await createHarness();
    const a = await person(h);
    const m = await addMed(a);
    // druga osoba na tym samym koncie, bez ekranu w uprawnieniach
    const second = (await h.ctx.db.query(
      `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1, 'standard', 'active', 'manual_renewal') RETURNING id`,
      [a.accountId],
    )).rows[0].id as string;
    // odczyt bez ekranu (R2B-3): tylko dane drugiej osoby, nie leki pierwszej
    const readOnly = await call(a, 'GET', `/v1/me/meds?subscriptionId=${second}`);
    expect(readOnly.status).toBe(200);
    expect([readOnly.json.subscriptionId, readOnly.json.medications, readOnly.json.items]).toEqual([second, [], []]);
    const closed = await call(a, 'POST', `/v1/me/meds/medications?subscriptionId=${second}`, { name: 'x', kind: 'oral', unit: 'mg' }, idem());
    expect(closed.status).toBe(403);
    expect(closed.json).toMatchObject({ code: 'screen_not_entitled', feature: 'screen_meds' });
    // pierwsza osoba i jej lek działają mimo zamkniętej drugiej
    expect((await call(a, 'GET', `/v1/me/meds?subscriptionId=${a.subscriptionId}`)).status).toBe(200);
    expect((await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem())).status).toBe(201);
    // po zabraniu ekranu pierwszej osobie jej lek też jest zamknięty (sprawdzana jest subskrypcja leku)
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_meds'`, [a.subscriptionId]);
    h.clock.advance(60_000);
    expect((await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem())).status).toBe(403);
  });

  it('izolacja kont: cudze id to 404, cudza subskrypcja to 404, brak wycieku w widoku', async () => {
    h = await createHarness();
    const a = await person(h);
    const b = await person(h);
    const m = await addMed(a);
    const intake = (await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id, at: ago(5) }, idem())).json;
    const reading = (await call(a, 'POST', '/v1/me/meds/readings', { type: 'weight', value: 70, at: ago(6) }, idem())).json;

    expect((await call(b, 'PATCH', `/v1/me/meds/medications/${m.id}`, { name: 'x' })).status).toBe(404);
    expect((await call(b, 'DELETE', `/v1/me/meds/medications/${m.id}`)).status).toBe(404);
    expect((await call(b, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem())).json.code).toBe('medication_not_found');
    expect((await call(b, 'PATCH', `/v1/me/meds/intakes/${intake.id}`, { dose: 9 })).status).toBe(404);
    expect((await call(b, 'DELETE', `/v1/me/meds/intakes/${intake.id}`)).status).toBe(404);
    expect((await call(b, 'PATCH', `/v1/me/meds/readings/${reading.id}`, { value: 99 })).status).toBe(404);
    expect((await call(b, 'DELETE', `/v1/me/meds/readings/${reading.id}`)).status).toBe(404);
    expect((await call(b, 'GET', `/v1/me/meds?subscriptionId=${a.subscriptionId}`)).json.code).toBe('subscription_not_found');
    expect((await call(b, 'GET', `/v1/me/meds/export.csv?subscriptionId=${a.subscriptionId}`)).json.code).toBe('subscription_not_found');
    expect((await call(b, 'POST', `/v1/me/meds/readings?subscriptionId=${a.subscriptionId}`, { type: 'weight', value: 70 }, idem())).json.code).toBe('subscription_not_found');
    expect((await call(b, 'GET', '/v1/me/meds/medications/nie-uuid')).status).toBe(404);
    expect((await call(b, 'PATCH', '/v1/me/meds/intakes/nie-uuid', { dose: 1 })).status).toBe(404);

    const vb = await view(b);
    expect(vb.medications).toEqual([]);
    expect(vb.items).toEqual([]);
    // dane A nietknięte
    const va = await view(a);
    expect(va.items.map((i) => i.id)).toEqual([intake.id, reading.id]);
    expect(va.medications[0].name).toBe('Novorapid');
  });
});

describe('eksport CSV, czas lokalny przy zmianie czasu, kasowanie danych', () => {
  const csv = async (p: Person, qs = '') => {
    const res = await h!.app.inject({ method: 'GET', url: `/v1/me/meds/export.csv${qs}`, headers: { authorization: `Bearer ${p.token}` } });
    return res;
  };

  it('CSV z BOM, nagłówkiem, lekami, pomiarami i HbA1c; komórki z formułami arkusza dostają apostrof', async () => {
    h = await createHarness();
    const a = await person(h, 'mmol');
    const m = await addMed(a, { name: '=HYPERLINK("http://zlosliwy.example","kliknij")' });
    await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id, at: ago(30), dose: 4, note: '+cmd|calc' }, idem());
    await call(a, 'POST', '/v1/me/meds/readings', { type: 'glucose', value: 5.6, at: ago(20) }, idem());
    await call(a, 'POST', '/v1/me/meds/readings', { type: 'blood_pressure', value: 120, value2: 80, at: ago(10) }, idem());
    await call(a, 'POST', '/v1/me/journal', { kind: 'hba1c', at: ago(40), value: 7.2 }, idem());
    const res = await csv(a, '?days=30');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toMatch(new RegExp(`attachment; filename="glucarehub-meds-${a.subdomain}-30d-\\d{4}-\\d{2}-\\d{2}\\.csv"`));
    expect(res.payload.charCodeAt(0)).toBe(0xfeff);
    const lines = res.payload.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe('time_utc,time_local (Europe/Warsaw),kind,medication,value,value2,unit,note');
    expect(lines).toHaveLength(5);
    const body = lines.slice(1).join('\n');
    expect(body).toContain(',hba1c,,7.2,,%,');
    expect(body).toContain(',glucose,,5.6,,mmol,');
    expect(body).toContain(',blood_pressure,,120,80,mmhg,');
    expect(body).toContain(`"'=HYPERLINK(""http://zlosliwy.example"",""kliknij"")"`); // apostrof blokuje formułę, cudzysłowy zdublowane
    expect(body).toContain(",'+cmd|calc"); // notatka z plusem
    expect(body).not.toMatch(/,=HYPERLINK/);
    expect((await csv(a, '?days=0')).statusCode).toBe(422);
    expect((await csv(a, '?days=1096')).statusCode).toBe(422);
  });

  it('eksport ma własny, niski limit: jedenaste żądanie w minucie to 429 z Retry-After, a inne trasy ekranu nie są nim objęte', async () => {
    h = await createHarness();
    const a = await person(h);
    for (let i = 0; i < 10; i++) expect((await csv(a, '?days=1')).statusCode, `żądanie ${i + 1}`).toBe(200);
    const limited = await csv(a, '?days=1');
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited', status: 429 });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect((await call(a, 'GET', '/v1/me/meds')).status).toBe(200); // widok ma tylko limit globalny
  });

  it('czas lokalny w eksporcie przy zmianie czasu (Europe/Warsaw): wiosną przeskok 02:00→03:00, jesienią dwa razy 02:30 różne w UTC', async () => {
    h = await createHarness();
    const a0 = await person(h);
    h.clock.advanceDays(77); // 2026-04-02: obie zmiany czasu są w przeszłości (sesja wygasła, nowy token)
    const a = { ...a0, token: await h.tokenFor(a0.accountId) };
    const w = async (at: string, value: number) => expect((await call(a, 'POST', '/v1/me/meds/readings', { type: 'weight', value, at }, idem())).status).toBe(201);
    await w('2026-03-29T00:30:00Z', 70.1); // 01:30 CET
    await w('2026-03-29T01:30:00Z', 70.2); // 03:30 CEST (godziny 02:xx nie było)
    await w('2025-10-26T00:30:00Z', 70.3); // 02:30 CEST
    await w('2025-10-26T01:30:00Z', 70.4); // 02:30 CET (druga godzina 02:xx)
    const res = await csv(a, '?days=200');
    expect(res.statusCode).toBe(200);
    const rows = res.payload.slice(1).trimEnd().split('\r\n').slice(1).map((l) => l.split(','));
    expect(rows.map((r) => [r[0], r[1]])).toEqual([
      ['2025-10-26T00:30:00.000Z', '2025-10-26 02:30'],
      ['2025-10-26T01:30:00.000Z', '2025-10-26 02:30'],
      ['2026-03-29T00:30:00.000Z', '2026-03-29 01:30'],
      ['2026-03-29T01:30:00.000Z', '2026-03-29 03:30'],
    ]);
    // widok przechowuje i zwraca UTC, strefę osoby podaje osobno
    const v = await view(a, `?from=${encodeURIComponent('2025-10-25T00:00:00Z')}&to=${encodeURIComponent('2026-03-31T00:00:00Z')}`);
    expect(v.timeZone).toBe('Europe/Warsaw');
    expect(v.items.map((i) => i.at)).toEqual(['2026-03-29T01:30:00.000Z', '2026-03-29T00:30:00.000Z', '2025-10-26T01:30:00.000Z', '2025-10-26T00:30:00.000Z']);
  });

  it('nic z tego ekranu nie trafia do Dziennika ani Nightscouta; purge kasuje dane; migracja jest opisana w schema.sql', async () => {
    h = await createHarness();
    const a = await person(h);
    const inst = (await h.ctx.db.query('SELECT id FROM instances WHERE subscription_id=$1', [a.subscriptionId])).rows[0].id as string;
    const m = await addMed(a);
    await call(a, 'POST', '/v1/me/meds/intakes', { medicationId: m.id }, idem());
    await call(a, 'POST', '/v1/me/meds/readings', { type: 'glucose', value: 110, at: ago(5) }, idem());
    expect(await n('SELECT count(*)::int AS n FROM journal_entries WHERE subscription_id=$1', [a.subscriptionId])).toBe(0);
    expect(await n('SELECT count(*)::int AS n FROM ns_treatments WHERE instance_id=$1', [inst])).toBe(0);
    expect(await n('SELECT count(*)::int AS n FROM ns_deletions WHERE instance_id=$1', [inst])).toBe(0);

    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [a.subscriptionId, h.clock.now()]);
    expect(await purgeSubscription(h.ctx, a.subscriptionId)).toBe('deleted');
    for (const t of ['medications', 'med_intakes', 'measurements']) expect(await n(`SELECT count(*)::int AS n FROM ${t} WHERE subscription_id=$1`, [a.subscriptionId]), t).toBe(0);

    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('032_meds_readings.sql');
  });
});
