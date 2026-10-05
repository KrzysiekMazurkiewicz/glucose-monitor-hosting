import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pollGlucose } from '../../src/services/glucose.js';
import { syncJournal } from '../../src/services/ns-sync.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const idem = () => ({ 'idempotency-key': randomUUID() });

/** okres próbny, instancja uruchomiona, 3 dni danych; `noLoop` = osoba bez pętli (peny / sam sensor) */
async function person(hh: Harness, o: { noLoop?: boolean } = {}) {
  const subdomain = `ns${Math.random().toString(36).slice(2, 8)}`;
  if (o.noLoop) hh.nightscout.noLoop.add(subdomain);
  const u = await hh.signup();
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: idem(),
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl', timezone: 'Europe/Warsaw' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  hh.clock.advanceDays(3);
  await pollGlucose(hh.ctx);
  // 3 dni > TTL sesji (12 h): token z rejestracji już wygasł
  return { ...u, token: await hh.tokenFor(u.accountId), subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}
const iso = (hh: Harness, minutesAgo: number) => new Date(hh.clock.now().getTime() - minutesAgo * 60_000).toISOString();
const written = (hh: Harness, sub: string) => hh.nightscout.written.get(sub) ?? [];

describe('dziennik → Nightscout (zadanie journalSync)', () => {
  it('domyślnie posiłek trafia jako notatka tekstowa (bez carbs); edycja = PUT, usunięcie = DELETE; archiwum nie importuje własnych wpisów', async () => {
    h = await createHarness();
    const a = await person(h);
    const c = await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'meal', at: iso(h, 30), title: 'Obiad', carbs: 45, tags: ['szkoła'] } });
    expect(c.status).toBe(201);
    expect(c.json.nightscout).toMatchObject({ state: 'pending' });
    expect(await syncJournal(h.ctx)).toMatchObject({ written: 1, failed: 0 });
    const docs = written(h, a.subdomain);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ eventType: 'Note', enteredBy: 'GlucareHub', glucohost_id: c.json.id, notes: 'Posiłek: Obiad · 45 g węglowodanów #szkoła' });
    expect(docs[0]).not.toHaveProperty('carbs');
    const j = await h.api('GET', '/v1/me/journal?days=1', { token: a.token });
    expect(j.json.items.find((x: any) => x.id === c.json.id).nightscout).toMatchObject({ state: 'synced' });
    // kolejne pobranie z Nightscouta nie robi z notatki GlucareHub wpisu „z Nightscouta”
    h.clock.advance(60_000);
    await pollGlucose(h.ctx);
    const j2 = await h.api('GET', '/v1/me/journal?days=1', { token: a.token });
    expect(j2.json.items.filter((x: any) => x.source === 'nightscout' && /Obiad/.test(x.note ?? ''))).toHaveLength(0);

    await h.api('PATCH', `/v1/me/journal/${c.json.id}`, { token: a.token, body: { title: 'Obiad w szkole' } });
    await syncJournal(h.ctx);
    expect(written(h, a.subdomain)).toHaveLength(1);
    expect(written(h, a.subdomain)[0]!.notes).toMatch(/Obiad w szkole/);
    expect(h.nightscout.calls.some((x) => x.includes('PUT /api/v1/treatments'))).toBe(true);

    expect((await h.api('DELETE', `/v1/me/journal/${c.json.id}`, { token: a.token })).status).toBe(204);
    expect(await syncJournal(h.ctx)).toMatchObject({ deleted: 1 });
    expect(written(h, a.subdomain)).toHaveLength(0);
  });

  it('zapis wyłączony: nowe wpisy zostają tylko w panelu; włączenie kolejkuje wpisy z 30 dni; nieosiągalny Nightscout = ponowienie', async () => {
    h = await createHarness();
    const a = await person(h);
    const off = await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { journalToNightscout: false } });
    expect(off.status).toBe(200);
    expect(off.json.journalToNightscout).toBe(false);
    const e = await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'note', at: iso(h, 10), note: 'katar' } });
    expect(e.json.nightscout.state).toBe('none');
    await syncJournal(h.ctx);
    expect(written(h, a.subdomain)).toHaveLength(0);

    h.nightscout.failing.add(a.subdomain);
    await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { journalToNightscout: true } });
    expect(await syncJournal(h.ctx)).toMatchObject({ written: 0, failed: 1 });
    const p = await h.api('GET', '/v1/me/instance/preferences', { token: a.token });
    expect(p.json.sync).toMatchObject({ pending: 1, failing: 1 });
    h.nightscout.failing.delete(a.subdomain);
    expect(await syncJournal(h.ctx)).toMatchObject({ written: 1 });
    expect(written(h, a.subdomain)[0]).toMatchObject({ eventType: 'Note', notes: 'Notatka – katar' });
  });
});

describe('ustawienia osoby: wartości węglowodanów / insuliny', () => {
  it('przy pętli: 422 bez potwierdzenia, 409 loop_detected z potwierdzeniem; posiłki zostają notatkami', async () => {
    h = await createHarness();
    const a = await person(h);
    const g = await h.api('GET', '/v1/me/instance/preferences', { token: a.token });
    expect(g.json).toMatchObject({ journalToNightscout: true, valuesToNightscout: false, valuesActive: false, readTherapy: true, loop: { detected: true, app: 'AAPS' } });
    expect((await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { valuesToNightscout: true } })).json.code).toBe('confirmation_required');
    const r = await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { valuesToNightscout: true, confirmValues: true } });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('loop_detected');
  });

  it('bez pętli: po potwierdzeniu węglowodany i insulina idą jako wartości; wyłączenie poprawia zapisane wpisy na notatki; zmiana w dzienniku zdarzeń', async () => {
    h = await createHarness();
    const a = await person(h, { noLoop: true });
    const on = await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { valuesToNightscout: true, confirmValues: true } });
    expect(on.status).toBe(200);
    expect(on.json).toMatchObject({ valuesToNightscout: true, valuesActive: true, loop: { detected: false } });
    expect(on.json.valuesConfirmedAt).not.toBeNull();
    await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'meal', at: iso(h, 20), title: 'Kanapka', carbs: 30 } });
    await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'insulin', at: iso(h, 20), insulin: 3 } });
    await syncJournal(h.ctx);
    const docs = written(h, a.subdomain);
    expect(docs.find((d) => d.eventType === 'Carb Correction')).toMatchObject({ carbs: 30 });
    expect(docs.find((d) => d.eventType === 'Correction Bolus')).toMatchObject({ insulin: 3 });
    const audit = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='instance.prefs_changed' AND entity_id=$1`, [a.instanceId])).rows;
    expect(audit[0].meta).toMatchObject({ valuesToNightscout: [false, true] });

    await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { valuesToNightscout: false } });
    await syncJournal(h.ctx);
    expect(written(h, a.subdomain).every((d) => d.eventType === 'Note' && d.carbs === undefined && d.insulin === undefined)).toBe(true);
  });
});

describe('terapia z Nightscouta i pętli /v1/me/therapy', () => {
  it('profil (bazy, przeliczniki, wrażliwość, cele), pętla, dawki dzienne z bazą i TDD; raport ma bazę; wyłączenie pobierania czyści widok', async () => {
    h = await createHarness();
    const a = await person(h);
    const t = await h.api('GET', '/v1/me/therapy?days=3', { token: a.token });
    expect(t.status).toBe(200);
    expect(t.json.profile).toMatchObject({ name: 'Dzień', dia: 5, units: 'mg/dl' });
    expect(t.json.profile.basal).toEqual([{ min: 0, value: 0.6 }, { min: 360, value: 0.85 }, { min: 720, value: 0.7 }, { min: 1320, value: 0.55 }]);
    expect(t.json.profile.carbRatio).toHaveLength(3);
    expect(t.json.loop).toMatchObject({ app: 'AAPS' });
    expect(t.json.basalSource).toBe('loop');
    expect(t.json.days.length).toBeGreaterThanOrEqual(3);
    expect(t.json.avg.basal).toBeGreaterThan(5);
    expect(t.json.avg.basal).toBeLessThan(25);
    expect(t.json.avg.tdd).toBeGreaterThan(t.json.avg.basal);
    expect(t.json.avg.carbs).toBeGreaterThan(0);
    const rep = await h.api('GET', '/v1/me/reports?days=14', { token: a.token });
    expect(rep.json.therapy.basalPerDay).toBeGreaterThan(0);
    expect(rep.json.therapy.tddPerDay).toBeGreaterThan(rep.json.therapy.basalPerDay);

    await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { readTherapy: false } });
    const off = await h.api('GET', '/v1/me/therapy', { token: a.token });
    expect(off.json).toMatchObject({ readTherapy: false, profile: null, days: [], avg: null });
    const other = await h.signup();
    expect((await h.api('GET', `/v1/me/therapy?subscriptionId=${a.subscriptionId}`, { token: other.token })).status).toBe(404);
  });

  it('widok glukozy ma bazę na wykres: plan z profilu i bazy tymczasowe pętli; bez pobierania terapii null', async () => {
    h = await createHarness();
    const a = await person(h);
    h.clock.advance(31 * 60_000);
    await pollGlucose(h.ctx);
    const g = await h.api('GET', '/v1/me/glucose', { token: a.token });
    const basal = g.json.items[0].basal;
    expect(basal.timeZone).toBe('Europe/Warsaw');
    expect(basal.schedule[0]).toEqual({ min: 0, value: 0.6 });
    expect(basal.temps.length).toBeGreaterThan(0);
    expect(basal.temps[0]).toMatchObject({ rate: expect.any(Number), minutes: 120 });
    await h.api('PUT', '/v1/me/instance/preferences', { token: a.token, body: { readTherapy: false } });
    const off = await h.api('GET', '/v1/me/glucose', { token: a.token });
    expect(off.json.items[0].basal).toBeNull();
  });

  it('bez pętli (peny): profil jest, ale bez baz tymczasowych baza i TDD = null', async () => {
    h = await createHarness();
    const a = await person(h, { noLoop: true });
    const t = await h.api('GET', '/v1/me/therapy', { token: a.token });
    expect(t.json).toMatchObject({ loop: null, basalSource: null });
    expect(t.json.avg).toMatchObject({ basal: null, tdd: null });
  });
});

describe('opis posiłku z pętli (attachTo)', () => {
  it('nazwa i tagi przechodzą na posiłek z Nightscouta, węglowodany liczą się raz; drugi opis 409, zły czas 422', async () => {
    h = await createHarness();
    const a = await person(h);
    const before = await h.api('GET', '/v1/me/journal?days=7', { token: a.token });
    const nsMeal = before.json.items.find((x: any) => x.source === 'nightscout' && x.kind === 'meal');
    expect(nsMeal).toBeDefined();
    const c = await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'meal', at: nsMeal.at, attachTo: nsMeal.at, title: 'Owsianka', carbs: 99, tags: ['śniadanie'] } });
    expect(c.status).toBe(201);
    expect(c.json).toMatchObject({ attachedTo: nsMeal.at, carbs: null });
    const after = await h.api('GET', '/v1/me/journal?days=7', { token: a.token });
    const merged = after.json.items.find((x: any) => x.id === nsMeal.id);
    expect(merged).toMatchObject({ title: 'Owsianka', tags: ['śniadanie'], annotationId: c.json.id, carbs: nsMeal.carbs });
    expect(after.json.items.some((x: any) => x.id === c.json.id)).toBe(false);
    expect(after.json.summary.carbsPerDay).toBe(before.json.summary.carbsPerDay);
    expect((await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'meal', at: nsMeal.at, attachTo: nsMeal.at, title: 'X' } })).json.code).toBe('meal_already_described');
    expect((await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'meal', at: iso(h, 1), attachTo: iso(h, 1), title: 'X' } })).json.code).toBe('attach_target_not_found');
    expect((await h.api('POST', '/v1/me/journal', { token: a.token, body: { kind: 'note', at: iso(h, 1), attachTo: nsMeal.at, note: 'x' } })).status).toBe(422);
    await syncJournal(h.ctx);
    expect(written(h, a.subdomain)[0]).toMatchObject({ eventType: 'Note', notes: 'Posiłek (opis posiłku): Owsianka #śniadanie' });
  });
});

describe('edycja profilu w panelu PUT /v1/me/therapy/profile', () => {
  const body = {
    name: 'Szkoła', dia: 4.5,
    basal: [{ min: 0, value: 0.5 }, { min: 420, value: 0.9 }],
    carbRatio: [{ min: 0, value: 12 }],
    sens: [{ min: 0, value: 50 }],
    targets: [{ min: 0, low: 90, high: 130 }],
  };
  it('bez pętli: profil od razu w podglądzie (pending), orchestrator zapisuje go w Nightscoucie, kolejne pobranie go potwierdza', async () => {
    h = await createHarness();
    const a = await person(h, { noLoop: true });
    const r = await h.api('PUT', '/v1/me/therapy/profile', { token: a.token, body });
    expect(r.status).toBe(200);
    expect(r.json.profile).toMatchObject({ name: 'Szkoła', dia: 4.5, basal: body.basal });
    expect(r.json.profileEdit).toMatchObject({ state: 'pending' });
    expect(r.json.profileEditable).toBe(true);
    expect(await syncJournal(h.ctx)).toMatchObject({ profiles: 1 });
    const prof = h.nightscout.profiles.get(a.subdomain)!;
    expect(prof).toHaveLength(1);
    expect(prof[0]).toMatchObject({ defaultProfile: 'Szkoła', enteredBy: 'GlucareHub' });
    const t = await h.api('GET', '/v1/me/therapy', { token: a.token });
    expect(t.json.profileEdit).toMatchObject({ state: 'synced' });
    expect(t.json.profile).toMatchObject({ name: 'Szkoła', basal: body.basal });
    h.clock.advance(31 * 60_000);
    await pollGlucose(h.ctx);
    const t2 = await h.api('GET', '/v1/me/therapy', { token: a.token });
    expect(t2.json.profile).toMatchObject({ name: 'Szkoła', basal: body.basal, carbRatio: body.carbRatio });
    // walidacja
    expect((await h.api('PUT', '/v1/me/therapy/profile', { token: a.token, body: { ...body, basal: [{ min: 60, value: 1 }] } })).status).toBe(422);
  });
  it('przy pętli: bez potwierdzenia 409 loop_detected i nic nie trafia do Nightscouta; z confirmLoop profil jest zapisany', async () => {
    h = await createHarness();
    const a = await person(h);
    const t = await h.api('GET', '/v1/me/therapy', { token: a.token });
    expect(t.json.profileEditable).toBe(false);
    const r = await h.api('PUT', '/v1/me/therapy/profile', { token: a.token, body });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('loop_detected');
    await syncJournal(h.ctx);
    expect(h.nightscout.profiles.get(a.subdomain)).toBeUndefined();
    const ok = await h.api('PUT', '/v1/me/therapy/profile', { token: a.token, body: { ...body, confirmLoop: true } });
    expect(ok.status).toBe(200);
    expect(ok.json.profileEdit).toMatchObject({ state: 'pending' });
    expect(await syncJournal(h.ctx)).toMatchObject({ profiles: 1 });
    expect(h.nightscout.profiles.get(a.subdomain)).toHaveLength(1);
  });
});
