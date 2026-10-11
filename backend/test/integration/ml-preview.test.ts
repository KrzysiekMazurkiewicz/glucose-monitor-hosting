import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pollGlucose } from '../../src/services/glucose.js';
import { ML_LATEST_EVENTS, ML_LATEST_SINCE, pollMlPreview } from '../../src/services/ml-preview.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Podgląd prognozy AI (eksperyment, services/ml-preview.ts): właściciel włącza go dla osoby, pętla utrzymania co ~5 min wysyła dokumenty Nightscouta
 * do serwisu modelu i zapisuje same liczby prognozy, GET /v1/me/ml-preview pokazuje wynik. Nightscout i serwis modelu są tu udawane (FakeNightscoutReader,
 * fetch z testu); na serwerze orchestrator używa prawdziwego czytnika i kontenera modelu.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const PASSWORD = 'correct horse battery';
const MIN = 60_000;
const URL_ML = 'http://ml.test';

async function owner(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `ml${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  return { ...u, subdomain, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string };
}

/** dostęp do podglądu: lista kont w admin_settings (na serwerze wpisuje ją administrator) */
const allow = (hh: Harness, ...accountIds: string[]) =>
  hh.ctx.db.query(
    `INSERT INTO admin_settings (key, value) VALUES ('ml_preview_accounts', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(accountIds)],
  );

const GOOD = {
  ok: true, t: 1_760_000_100_000, cgm: 104, noc: false, prog: 62, ponizej_progu: false, model: 'A-test',
  prognoza: { '30': { p10: 82.5, p50: 98.1, p90: 113.4 }, '60': { p10: 70.2, p50: 95, p90: 121.7 } },
};

/** udawany serwis modelu: zapamiętuje ciała żądań i odpowiada `reply` (albo rzuca) */
function fakeModel(reply: (n: number) => Response | Promise<Response>) {
  const bodies: { url: string; body: any }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    bodies.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return reply(bodies.length);
  }) as typeof fetch;
  return { bodies, fetchImpl };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

describe('podgląd prognozy AI (GET/PUT /v1/me/ml-preview)', () => {
  it('włączenie, przebieg pętli z dokumentami z okien serwisu, wynik tylko ze znanych pól, odświeżanie co 5 min, wyłączenie czyści wynik', async () => {
    h = await createHarness();
    const a = await owner(h);
    await allow(h, a.accountId);
    const start = await h.api('GET', '/v1/me/ml-preview', { token: a.token });
    expect(start.status).toBe(200);
    expect(start.json).toEqual({ available: true, serverTime: h.clock.now().toISOString(), items: [{ subscriptionId: a.subscriptionId, enabled: false, preview: null, at: null }] });
    const m = fakeModel(() => json({ ...GOOD, cudze: 'pole', prognoza: { ...GOOD.prognoza, '90': { p10: 1, p50: 2, p90: 3 } } }));
    expect(await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).toEqual({ due: 0, ok: 0, failed: 0 }); // wyłączony: nic nie idzie

    const on = await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: a.token, body: { enabled: true } });
    expect(on.status).toBe(200);
    expect(on.json).toEqual({ subscriptionId: a.subscriptionId, enabled: true, preview: null, at: null });

    h.nightscout.calls = [];
    h.nightscout.timeouts.length = 0; // pobranie odczytów przy zakładaniu osoby też ma własne limity czasu
    expect(await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).toEqual({ due: 1, ok: 1, failed: 0 });
    expect(m.bodies).toHaveLength(1);
    const { url, body } = m.bodies[0];
    expect(url).toBe(`${URL_ML}/prognoza`);
    const now = h.clock.now().getTime();
    expect(body.now).toBe(now);
    expect(body.entries.length).toBeGreaterThan(250); // odczyty co 5 min z 26 h
    expect(Math.min(...body.entries.map((d: { date: number }) => d.date))).toBeGreaterThanOrEqual(now - 26 * 60 * MIN);
    // ostatnie wpisy sprzętu i profilu bez limitu wieku (Sensor Start sprzed 8,5 doby), bez powtórek
    const events = body.treatments.map((d: { eventType: string }) => d.eventType);
    for (const ev of ['Sensor Start', 'Site Change', 'Insulin Change', 'Profile Switch']) expect(events.filter((e: string) => e === ev), ev).toHaveLength(1);
    expect(events).toContain('Meal Bolus');
    expect(body.devicestatus).toHaveLength(1);
    const calls = h.nightscout.calls.filter((c) => c.startsWith(`${a.subdomain} `)).map((c) => c.slice(a.subdomain.length + 1));
    for (const ev of ML_LATEST_EVENTS) expect(calls).toContain(`/api/v1/treatments.json?count=1&find[eventType]=${encodeURIComponent(ev)}&find[created_at][$gte]=${encodeURIComponent(ML_LATEST_SINCE)}`);
    expect(calls.filter((c) => c.includes('find[eventType]=Note&'))).toHaveLength(1);
    expect(h.nightscout.timeouts.filter((t) => t.subdomain === a.subdomain).map((t) => t.timeoutMs)).toEqual(Array(calls.length).fill(15_000));

    const got = await h.api('GET', '/v1/me/ml-preview', { token: a.token });
    expect(got.json.items).toEqual([{ subscriptionId: a.subscriptionId, enabled: true, preview: GOOD, at: h.clock.now().toISOString() }]);
    const row = (await h.ctx.db.query('SELECT ml_preview FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.ml_preview).toEqual(GOOD); // w bazie też bez obcych pól

    // świeży wynik: następny przebieg nic nie robi; po 5 min liczy od nowa
    h.clock.advance(2 * MIN);
    expect((await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).due).toBe(0);
    h.clock.advance(3 * MIN);
    expect((await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).due).toBe(1);
    expect(m.bodies).toHaveLength(2);

    const off = await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: a.token, body: { enabled: false } });
    expect(off.json).toEqual({ subscriptionId: a.subscriptionId, enabled: false, preview: null, at: null });
    const cleared = (await h.ctx.db.query('SELECT ml_preview, ml_preview_at FROM glucose_snapshots WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(cleared).toEqual({ ml_preview: null, ml_preview_at: null });
    h.clock.advance(10 * MIN);
    expect((await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).due).toBe(0);
  });

  it('błąd Nightscouta, serwisu albo zła odpowiedź: zapisany wynik „bez prognozy”, bez alarmów; adres „off” wyłącza pętlę', async () => {
    h = await createHarness();
    const a = await owner(h);
    await allow(h, a.accountId);
    expect((await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: a.token, body: { enabled: true } })).status).toBe(200);
    const alertsBefore = Number((await h.ctx.db.query('SELECT count(*) FROM alert_log')).rows[0].count);
    const preview = async () => (await h!.api('GET', '/v1/me/ml-preview', { token: a.token })).json.items[0].preview;
    const tick = async (fetchImpl: typeof fetch) => { const r = await pollMlPreview(h!.ctx, { fetchImpl, url: URL_ML }); h!.clock.advance(5 * MIN); return r; };

    // model ostrzegłby teraz: wynik zapisany, ale żadnego alarmu ani powiadomienia
    expect(await tick(fakeModel(() => json({ ...GOOD, ponizej_progu: true })).fetchImpl)).toEqual({ due: 1, ok: 1, failed: 0 });
    expect((await preview()).ponizej_progu).toBe(true);

    expect(await tick(fakeModel(() => json({ ok: false, t: GOOD.t, powod: 'brak świeżego odczytu CGM' })).fetchImpl)).toEqual({ due: 1, ok: 0, failed: 1 });
    expect(await preview()).toEqual({ ok: false, t: GOOD.t, powod: 'brak świeżego odczytu CGM' });

    await tick(fakeModel(() => json({ ok: false, powod: 'X' }, 422)).fetchImpl);
    expect(await preview()).toEqual({ ok: false, powod: 'serwis modelu: HTTP 422' });

    await tick(fakeModel(() => json({ ...GOOD, prognoza: { '30': GOOD.prognoza['30'] } })).fetchImpl);
    expect(await preview()).toEqual({ ok: false, powod: 'zła odpowiedź serwisu modelu' });

    await tick(fakeModel(() => { throw new TypeError('fetch failed'); }).fetchImpl);
    expect(await preview()).toEqual({ ok: false, powod: 'serwis modelu niedostępny' });

    h.nightscout.failing.add(a.subdomain);
    const m = fakeModel(() => json(GOOD));
    await tick(m.fetchImpl);
    expect(m.bodies).toHaveLength(0); // bez dokumentów nic nie idzie do serwisu
    expect(await preview()).toEqual({ ok: false, powod: 'Nightscout niedostępny' });
    h.nightscout.failing.delete(a.subdomain);

    expect(Number((await h.ctx.db.query('SELECT count(*) FROM alert_log')).rows[0].count)).toBe(alertsBefore);
    expect(await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: null })).toEqual({ due: 0, ok: 0, failed: 0 });
    expect(m.bodies).toHaveLength(0);
  });

  it('tylko właściciel konta: cudza osoba i nie-UUID 404, zła treść 422, telefon właściciela tak, telefon opiekuna 403 caregiver_scope', async () => {
    h = await createHarness();
    const a = await owner(h);
    const b = await owner(h);
    await allow(h, a.accountId, b.accountId);
    const other = await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: b.token, body: { enabled: true } });
    expect(other.status).toBe(404);
    expect(other.json.code).toBe('not_found');
    expect((await h.api('PUT', '/v1/me/ml-preview/nie-uuid', { token: a.token, body: { enabled: true } })).json.code).toBe('not_found');
    expect((await h.ctx.db.query(`SELECT settings->'mlPreview' AS v FROM instances WHERE id=$1`, [a.instanceId])).rows[0].v).toBeNull();
    for (const body of [{}, { enabled: 'tak' }, { enabled: true, extra: 1 }]) {
      const r = await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: a.token, body });
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
    expect((await h.api('GET', '/v1/me/ml-preview', { token: b.token })).json.items.map((x: { subscriptionId: string }) => x.subscriptionId)).toEqual([b.subscriptionId]);

    const phone = await h.api('POST', '/v1/app/auth/login', {
      body: { email: a.email, password: PASSWORD, device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app' } },
    });
    expect(phone.status).toBe(200);
    expect((await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: phone.json.accessToken, body: { enabled: true } })).status).toBe(200);
    expect((await h.api('GET', '/v1/me/ml-preview', { token: phone.json.accessToken })).json.items[0].enabled).toBe(true);

    const rec = await h.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name: 'Babcia' } });
    expect(rec.status).toBe(201);
    const code = await h.api('POST', `/v1/me/alerts/recipients/${rec.json.id}/app-pairing`, { token: a.token });
    expect(code.status).toBe(201);
    const care = await h.api('POST', '/v1/app/pair', { body: { code: code.json.code, device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app' } } });
    expect(care.status).toBe(201);
    for (const [m, url, body] of [['GET', '/v1/me/ml-preview', undefined], ['PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { enabled: false }]] as const) {
      const r = await h.api(m, url, { token: care.json.accessToken, body });
      expect(r.status, `${m} ${url}`).toBe(403);
      expect(r.json.code).toBe('caregiver_scope');
    }
  });
  it('tylko konta z listy administratora: inne nie widzą osób ani przełącznika, a pętla nie liczy im prognozy nawet z włączonym ustawieniem', async () => {
    h = await createHarness();
    const a = await owner(h);
    const b = await owner(h);
    const off = await h.api('GET', '/v1/me/ml-preview', { token: a.token });
    expect(off.json).toEqual({ available: false, serverTime: h.clock.now().toISOString(), items: [] }); // bez listy: nikt
    const put = await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: a.token, body: { enabled: true } });
    expect(put.status).toBe(403);
    expect(put.json.code).toBe('ml_preview_unavailable');

    await allow(h, 'nie-uuid', a.accountId.toUpperCase());
    expect((await h.api('GET', '/v1/me/ml-preview', { token: a.token })).json.available).toBe(true);
    expect((await h.api('GET', '/v1/me/ml-preview', { token: b.token })).json).toMatchObject({ available: false, items: [] });
    expect((await h.api('PUT', `/v1/me/ml-preview/${a.subscriptionId}`, { token: a.token, body: { enabled: true } })).status).toBe(200);
    // ustawienie wpisane z pominięciem trasy (albo konto zdjęte z listy później) nie wystarcza
    await h.ctx.db.query(`UPDATE instances SET settings = jsonb_set(settings, '{mlPreview}', 'true'::jsonb) WHERE id=$1`, [b.instanceId]);
    const m = fakeModel(() => json(GOOD));
    expect(await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).toEqual({ due: 1, ok: 1, failed: 0 });
    expect((await h.ctx.db.query('SELECT ml_preview FROM glucose_snapshots WHERE instance_id=$1', [b.instanceId])).rows[0].ml_preview).toBeNull();

    await allow(h);
    h.clock.advance(10 * MIN);
    expect(await pollMlPreview(h.ctx, { fetchImpl: m.fetchImpl, url: URL_ML })).toEqual({ due: 0, ok: 0, failed: 0 });
    expect(m.bodies).toHaveLength(1);
    expect((await h.api('GET', '/v1/me/ml-preview', { token: a.token })).json).toMatchObject({ available: false, items: [] });
  });
});
