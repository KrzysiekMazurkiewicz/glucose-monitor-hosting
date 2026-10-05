import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { alertMailPayload, evaluateAlerts, flushAlerts, pollTelegram } from '../../src/services/alerts.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { MODE_PRESETS, loadActiveMode } from '../../src/services/mode-rules.js';
import { runRetention } from '../../src/services/retention.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

// ------------------------------------------------------------------------------------------------ kontrakt

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true });
ajv.addSchema({ $id: 'gh-spec', components: spec.components });
const validateModes = ajv.compile({ $ref: 'gh-spec#/components/schemas/Modes' });
/** null, gdy odpowiedź zgadza się ze schematem `Modes` z openapi.yaml; inaczej opis błędów */
const conforms = (json: unknown) => (validateModes(json) ? null : JSON.stringify(validateModes.errors));

// ------------------------------------------------------------------------------------------------ pomocnicy

interface Person { accountId: string; token: string; subscriptionId: string; instanceId: string; subdomain: string; q: string }

/** konto z darmową osobą (instancja działa) i skrótem glukozy; godziny ciszy wyłączone, żeby pora testu nie miała znaczenia */
async function person(hh: Harness): Promise<Person> {
  const u = await hh.signup();
  const subdomain = `md${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  const quiet = await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } });
  expect(quiet.status).toBe(200);
  return { accountId: u.accountId, token: u.token, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain, q };
}

const addRecipient = (hh: Harness, accountId: string, chatId = '111', name = 'Kamil') =>
  hh.ctx.db.query('INSERT INTO alert_recipients(account_id, chat_id, name) VALUES ($1,$2,$3)', [accountId, chatId, name]);

/** odczyty co 5 min kończące się minutę temu (ostatni = values.at(-1)) */
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
/** jeden stary odczyt sprzed `minutesAgo` minut (brak danych) */
const setStale = (hh: Harness, instanceId: string, minutesAgo: number) => {
  const readings = [[hh.clock.now().getTime() - minutesAgo * 60_000, 100, 'Flat']];
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
const logOf = async (hh: Harness, instanceId: string, rule: string) =>
  (await hh.ctx.db.query('SELECT * FROM alert_log WHERE instance_id=$1 AND rule=$2 ORDER BY id', [instanceId, rule])).rows;

const view = (hh: Harness, a: Person) => hh.api('GET', `/v1/me/modes${a.q}`, { token: a.token });
const mk = (hh: Harness, a: Person, body: Record<string, unknown>) => hh.api('POST', `/v1/me/modes${a.q}`, { token: a.token, body });
const put = (hh: Harness, a: Person, id: string, body: Record<string, unknown>) => hh.api('PUT', `/v1/me/modes/${id}${a.q}`, { token: a.token, body });
const del = (hh: Harness, a: Person, id: string) => hh.api('DELETE', `/v1/me/modes/${id}${a.q}`, { token: a.token });
const act = (hh: Harness, a: Person, id: string, body: Record<string, unknown> = {}) => hh.api('POST', `/v1/me/modes/${id}/activate${a.q}`, { token: a.token, body });
const deact = (hh: Harness, a: Person) => hh.api('POST', `/v1/me/modes/deactivate${a.q}`, { token: a.token, body: {} });
const idOf = (json: any, name: string): string => json.modes.find((m: any) => m.name === name).id;
const hm = (d: Date, timeZone = 'Europe/Warsaw') => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d);
const setLowBase = (hh: Harness, a: Person, threshold: number) =>
  hh.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: true, threshold, telegram: true, email: false }] } });

// ------------------------------------------------------------------------------------------------ API

describe('Tryby: API (Opieka › Tryby)', () => {
  it('GET: stan początkowy zgodny z kontraktem, granice, ustawienia bazowe i szablony; bez logowania 401', async () => {
    h = await createHarness();
    const a = await person(h);
    expect((await h.api('GET', `/v1/me/modes${a.q}`)).status).toBe(401);
    const g = await view(h, a);
    expect(g.status).toBe(200);
    expect(conforms(g.json)).toBeNull();
    expect(g.json).toMatchObject({ subscriptionId: a.subscriptionId, instanceId: a.instanceId, units: 'mg/dl', timeZone: 'Europe/Warsaw', modes: [], active: null, history: [] });
    expect(g.json.bounds).toEqual({
      low: { min: 60, max: 120 }, high: { min: 140, max: 350 }, snoozeMin: { min: 5, max: 30 }, nameMax: 40, maxModes: 12, minDurationMin: 5, maxDurationMin: 10080, defaultSnoozeMin: 15,
    });
    expect(g.json.base).toEqual({ low: { threshold: 70, enabled: true }, high: { threshold: 250, enabled: true } });
    expect(g.json.presets).toEqual(MODE_PRESETS.map((p) => ({ ...p })));
  });

  it('szablony tworzą poprawne tryby, a granice trzymają się na brzegach (60/120, 140/350, 5/30)', async () => {
    h = await createHarness();
    const a = await person(h);
    const g = await view(h, a);
    for (const p of g.json.presets) {
      const r = await mk(h, a, { name: `Z szablonu ${p.key}`, kind: p.kind, lowThreshold: p.lowThreshold, highThreshold: p.highThreshold, snoozeMin: p.snoozeMin });
      expect(r.status, p.key).toBe(201);
      expect(conforms(r.json), p.key).toBeNull();
    }
    for (const [name, body] of [['min', { lowThreshold: 60, highThreshold: 140, snoozeMin: 5 }], ['max', { lowThreshold: 120, highThreshold: 350, snoozeMin: 30 }]] as const) {
      expect((await mk(h, a, { name: `Brzeg ${name}`, kind: 'day', ...body })).status, name).toBe(201);
    }
    expect((await view(h, a)).json.modes).toHaveLength(5);
  });

  it('walidacja: poza granicami, złe typy i nazwy to 422 (z polem i zakresem), nic nie powstaje', async () => {
    h = await createHarness();
    const a = await person(h);
    const range: [Record<string, unknown>, string, string][] = [
      [{ lowThreshold: 59 }, 'lowThreshold', '60–120'], [{ lowThreshold: 121 }, 'lowThreshold', '60–120'],
      [{ highThreshold: 139 }, 'highThreshold', '140–350'], [{ highThreshold: 351 }, 'highThreshold', '140–350'],
      [{ snoozeMin: 4 }, 'snoozeMin', '5–30'], [{ snoozeMin: 31 }, 'snoozeMin', '5–30'],
    ];
    for (const [extra, field, msg] of range) {
      const r = await mk(h, a, { name: 'Zły', kind: 'day', ...extra });
      expect(r.status, JSON.stringify(extra)).toBe(422);
      expect(r.json.code).toBe('validation_error');
      expect(r.json.errors).toEqual([{ field, code: 'out_of_range', message: msg }]);
    }
    const bad: Record<string, unknown>[] = [
      { name: '', kind: 'day' }, { name: 'x'.repeat(41), kind: 'day' }, { name: 'Sport', kind: 'nieznany' }, { kind: 'day' },
      { name: '<b>x</b>', kind: 'day' }, { name: 'a&b', kind: 'day' }, { name: 'x"y', kind: 'day' }, { name: 'x\ny', kind: 'day' },
      { name: 'Sport', kind: 'day', lowThreshold: 90.5 }, { name: 'Sport', kind: 'day', lowThreshold: '90' }, { name: 'Sport', kind: 'day', extra: 1 },
      { name: ' ', kind: 'day' },
    ];
    for (const body of bad) expect((await mk(h, a, body)).status, JSON.stringify(body)).toBe(422);
    expect((await view(h, a)).json.modes).toEqual([]);
    const ok = await mk(h, a, { name: '  Sport (2)  ', kind: 'activity', lowThreshold: 90 });
    expect(ok.status).toBe(201);
    expect(ok.json.modes[0].name).toBe('Sport (2)');
  });

  it('nazwa unikalna bez względu na wielkość liter (409), limit 12 trybów na osobę (409), edycja nie kolidująca sama ze sobą', async () => {
    h = await createHarness();
    const a = await person(h);
    expect((await mk(h, a, { name: 'Sport', kind: 'activity' })).status).toBe(201);
    const dup = await mk(h, a, { name: 'sPORT', kind: 'day' });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('mode_name_taken');
    for (let i = 2; i <= 12; i++) expect((await mk(h, a, { name: `Tryb ${i}`, kind: 'day' })).status).toBe(201);
    const over = await mk(h, a, { name: 'Trzynasty', kind: 'day' });
    expect(over.status).toBe(409);
    expect(over.json.code).toBe('mode_limit_reached');
    const g = await view(h, a);
    expect(g.json.modes).toHaveLength(12);
    const sport = idOf(g.json, 'Sport');
    expect((await put(h, a, sport, { name: 'SPORT', kind: 'activity', lowThreshold: 95 })).status).toBe(200); // zmiana wielkości liter własnej nazwy
    const taken = await put(h, a, sport, { name: 'tryb 2', kind: 'activity' });
    expect(taken.status).toBe(409);
    expect(taken.json.code).toBe('mode_name_taken');
  });

  it('edycja i usuwanie: zmiany widać po GET, nieistniejący i niepoprawny id to 404 mode_not_found', async () => {
    h = await createHarness();
    const a = await person(h);
    const made = await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 });
    const id = idOf(made.json, 'Sport');
    const upd = await put(h, a, id, { name: 'Bieg', kind: 'activity', lowThreshold: 100, highThreshold: 200, snoozeMin: 10 });
    expect(upd.status).toBe(200);
    expect(conforms(upd.json)).toBeNull();
    expect(upd.json.modes[0]).toMatchObject({ id, name: 'Bieg', kind: 'activity', lowThreshold: 100, highThreshold: 200, snoozeMin: 10 });
    for (const bad of [randomUUID(), 'nie-uuid', '123']) {
      for (const r of [await put(h, a, bad, { name: 'X', kind: 'day' }), await del(h, a, bad), await act(h, a, bad, { durationMin: 60 })]) {
        expect(r.status, bad).toBe(404);
        expect(r.json.code).toBe('mode_not_found');
      }
    }
    const gone = await del(h, a, id);
    expect(gone.status).toBe(200);
    expect(gone.json.modes).toEqual([]);
    expect((await del(h, a, id)).status).toBe(404);
  });

  it('izolacja kont: cudzy tryb to 404, cudza osoba to 404, nic nie przecieka', async () => {
    h = await createHarness();
    const a = await person(h);
    const b = await person(h);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    // b używa własnej osoby, ale id trybu należy do a
    for (const r of [await put(h, b, id, { name: 'Hak', kind: 'day' }), await del(h, b, id), await act(h, b, id, { durationMin: 60 })]) {
      expect(r.status).toBe(404);
      expect(r.json.code).toBe('mode_not_found');
    }
    // b podaje subscriptionId osoby a
    const spoof = await h.api('GET', `/v1/me/modes?subscriptionId=${a.subscriptionId}`, { token: b.token });
    expect(spoof.status).toBe(404);
    expect(spoof.json.code).toBe('subscription_not_found');
    expect((await h.api('POST', `/v1/me/modes?subscriptionId=${a.subscriptionId}`, { token: b.token, body: { name: 'Obcy', kind: 'day' } })).status).toBe(404);
    // widok b nie zawiera trybu a, a tryb a został nietknięty
    expect((await view(h, b)).json.modes).toEqual([]);
    const own = await view(h, a);
    expect(own.json.modes).toHaveLength(1);
    expect(own.json.modes[0].name).toBe('Sport');
    expect(own.json.active).toBeNull();
  });

  it('uprawnienie ekranu sprawdzane po stronie serwera: bez screen_modes każda trasa to 403 screen_not_entitled z polem feature', async () => {
    h = await createHarness();
    const a = await person(h);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    const had = (await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_modes'`, [a.subscriptionId])).rowCount;
    expect(had).toBe(1);
    const calls = [
      await view(h, a), await mk(h, a, { name: 'Nowy', kind: 'day' }), await put(h, a, id, { name: 'Sport', kind: 'activity' }), await del(h, a, id),
      await act(h, a, id, { durationMin: 60 }), await deact(h, a),
    ];
    for (const r of calls) {
      expect(r.status).toBe(403);
      expect(r.json.code).toBe('screen_not_entitled');
      expect(r.json.feature).toBe('screen_modes');
    }
    // nic się nie zmieniło: po przywróceniu funkcji tryb jest, a żadna aktywacja nie powstała
    await h.ctx.db.query(`INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,'screen_modes','plan',NULL,now())`, [a.subscriptionId]);
    const g = await view(h, a);
    expect(g.status).toBe(200);
    expect(g.json.modes).toHaveLength(1);
    expect(g.json.active).toBeNull();
    expect(g.json.history).toEqual([]);
  });

  it('aktywacja: czas końca, zamiana trybu (replaced), wyłączenie (manual), brak trybu przy deactivate, historia i audyt', async () => {
    h = await createHarness();
    const a = await person(h);
    const t0 = h.clock.now().getTime();
    const made = await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90, snoozeMin: 10 });
    const sport = idOf(made.json, 'Sport');
    const illness = idOf((await mk(h, a, { name: 'Choroba', kind: 'illness', lowThreshold: 80, highThreshold: 300 })).json, 'Choroba');

    expect(conforms((await deact(h, a)).json)).toBeNull(); // nic nie trwa: 200 i stan
    expect((await deact(h, a)).status).toBe(200);

    const on = await act(h, a, sport, { durationMin: 90 });
    expect(on.status).toBe(200);
    expect(conforms(on.json)).toBeNull();
    expect(on.json.active).toMatchObject({ modeId: sport, name: 'Sport', kind: 'activity', lowThreshold: 90, highThreshold: null, snoozeMin: 10, openEnded: false, startedBy: 'panel', effective: { low: 90, high: 250, snoozeMin: 10 } });
    expect(on.json.active.startedAt).toBe(new Date(t0).toISOString());
    expect(on.json.active.endsAt).toBe(new Date(t0 + 90 * 60_000).toISOString());

    h.clock.advance(60_000);
    const swap = await act(h, a, illness, { endsAt: new Date(t0 + 3 * 3_600_000).toISOString() });
    expect(swap.status).toBe(200);
    expect(swap.json.active).toMatchObject({ name: 'Choroba', lowThreshold: 80, highThreshold: 300, effective: { low: 80, high: 300, snoozeMin: 15 } });
    expect(swap.json.history).toHaveLength(1);
    expect(swap.json.history[0]).toMatchObject({ name: 'Sport', endedReason: 'replaced', endedAt: new Date(t0 + 60_000).toISOString() });

    h.clock.advance(60_000);
    const off = await deact(h, a);
    expect(off.json.active).toBeNull();
    expect(off.json.history.map((x: any) => [x.name, x.endedReason])).toEqual([['Choroba', 'manual'], ['Sport', 'replaced']]);
    expect(conforms(off.json)).toBeNull();

    // bez jawnego końca: serwer daje maksimum 7 dni, a tryb dalej wygasa
    h.clock.advance(60_000);
    const open = await act(h, a, sport, {});
    expect(open.json.active).toMatchObject({ openEnded: true });
    expect(open.json.active.endsAt).toBe(new Date(h.clock.now().getTime() + 7 * 86_400_000).toISOString());

    const actions = (await h.ctx.db.query(`SELECT action FROM audit_log WHERE entity_id=$1 AND action LIKE 'modes.%'`, [a.instanceId])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['modes.created', 'modes.activated', 'modes.deactivated']));
    const audit = JSON.stringify((await h.ctx.db.query(`SELECT meta FROM audit_log WHERE entity_id=$1 AND action LIKE 'modes.%'`, [a.instanceId])).rows);
    expect(audit).not.toContain('Choroba'); // nazwa trybu (dane zdrowotne) nie trafia do audytu
  });

  it('aktywacja: granice czasu (na granicy i tuż za nią), oba pola naraz i złe typy to 422', async () => {
    h = await createHarness();
    const a = await person(h);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    const now = h.clock.now().getTime();
    const iso = (ms: number) => new Date(now + ms).toISOString();
    const MIN = 60_000;
    const reject: [Record<string, unknown>, string][] = [
      [{ durationMin: 4 }, 'durationMin'], [{ durationMin: 10_081 }, 'durationMin'], [{ durationMin: 0 }, 'durationMin'], [{ durationMin: -5 }, 'durationMin'],
      [{ endsAt: iso(4 * MIN) }, 'endsAt'], [{ endsAt: iso(7 * 86_400_000 + 1000) }, 'endsAt'], [{ endsAt: iso(-MIN) }, 'endsAt'],
      [{ durationMin: 60, endsAt: iso(60 * MIN) }, 'endsAt'],
    ];
    for (const [body, field] of reject) {
      const r = await act(h, a, id, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.json.errors?.[0]?.field, JSON.stringify(body)).toBe(field);
    }
    for (const body of [{ endsAt: 'jutro' }, { durationMin: '60' }, { durationMin: 60.5 }, { foo: 1 }]) expect((await act(h, a, id, body)).status, JSON.stringify(body)).toBe(422);
    expect((await view(h, a)).json.active).toBeNull(); // żadna odrzucona próba niczego nie włączyła
    for (const body of [{ durationMin: 5 }, { durationMin: 10_080 }, { endsAt: iso(5 * MIN) }, { endsAt: iso(7 * 86_400_000) }]) {
      const r = await act(h, a, id, body);
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(r.json.active).not.toBeNull();
    }
  });

  it('współbieżna aktywacja dwóch trybów: dokładnie jeden trwa, drugi kończy się jako replaced', async () => {
    h = await createHarness();
    const a = await person(h);
    const x = idOf((await mk(h, a, { name: 'A', kind: 'day', lowThreshold: 80 })).json, 'A');
    const y = idOf((await mk(h, a, { name: 'B', kind: 'day', lowThreshold: 90 })).json, 'B');
    const [r1, r2] = await Promise.all([act(h, a, x, { durationMin: 60 }), act(h, a, y, { durationMin: 60 })]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const rows = (await h.ctx.db.query('SELECT name, ended_at, ended_reason FROM alert_mode_activations WHERE instance_id=$1 ORDER BY name', [a.instanceId])).rows;
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.ended_at === null)).toHaveLength(1);
    expect(rows.filter((r) => r.ended_reason === 'replaced')).toHaveLength(1);
    const g = await view(h, a);
    expect(g.json.active).not.toBeNull();
    expect(g.json.history).toHaveLength(1);
    // druga warstwa: baza sama nie dopuści dwóch trwających aktywacji
    await expect(h.ctx.db.query(
      `INSERT INTO alert_mode_activations(instance_id, name, kind, started_at, ends_at) VALUES ($1,'Dubel','day',now(),now() + interval '1 hour')`,
      [a.instanceId],
    )).rejects.toMatchObject({ code: '23505' });
  });

  it('baza ma własne granice (CHECK): wiersz poza zakresem nie wejdzie nawet z pominięciem API', async () => {
    h = await createHarness();
    const a = await person(h);
    const bad = (low: number | null, high: number | null, snooze: number | null) => h!.ctx.db.query(
      `INSERT INTO alert_modes(instance_id, name, kind, low_threshold, high_threshold, snooze_min) VALUES ($1,$2,'day',$3,$4,$5)`,
      [a.instanceId, `x${Math.random()}`, low, high, snooze],
    );
    for (const [l, hi, s] of [[59, null, null], [121, null, null], [null, 139, null], [null, 351, null], [null, null, 4], [null, null, 31]] as const) {
      await expect(bad(l, hi, s), `${l}/${hi}/${s}`).rejects.toMatchObject({ code: '23514' });
    }
    await expect(bad(60, 140, 5)).resolves.toBeDefined();
    await expect(bad(120, 350, 30)).resolves.toBeDefined();
  });
});

// ------------------------------------------------------------------------------------------------ silnik alarmów

describe('Tryby: silnik alarmów (progi efektywne, bezpieczeństwo)', () => {
  it('bez aktywnego trybu zachowanie bez zmian: zdefiniowany, ale niewłączony tryb nic nie zmienia', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    expect((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 120, highThreshold: 140, snoozeMin: 30 })).status).toBe(201);
    await setReadings(h, a.instanceId, [100, 95, 92, 85]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0);
    await setReadings(h, a.instanceId, [60, 62, 65, 66]);
    await evaluateAlerts(h.ctx);
    const low = await logOf(h, a.instanceId, 'low');
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({ value: 66, mode_name: null, mode_until: null, mode_snooze_min: null });
  });

  it('sport (próg niski 90): ten sam odczyt, który bez trybu milczy, daje alarm z nazwą trybu w Telegramie i w e-mailu', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    await setReadings(h, a.instanceId, [100, 95, 92, 85]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0); // bez trybu 85 >= 70
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    const on = await act(h, a, id, { durationMin: 120 });
    expect(on.json.active.effective).toEqual({ low: 90, high: 250, snoozeMin: 15 });
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const low = await logOf(h, a.instanceId, 'low');
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({ status: 'sent', value: 85, mode_name: 'Sport', mode_snooze_min: null });
    const until = new Date(on.json.active.endsAt);
    expect(new Date(low[0].mode_until).toISOString()).toBe(until.toISOString());
    const msg = h.telegram.sent.find((m) => m.chatId === '111' && m.text.includes('85 mg/dL'))!;
    expect(msg.text).toContain(`🏷 Tryb: Sport do ${hm(until)}`);
    expect(msg.buttons.map((b) => b.text)).toContain('😴 Drzemka 15 min');
    const mail = await alertMailPayload(h.ctx, { alertId: String(low[0].id) });
    expect(String(mail.detail)).toContain(`Tryb: Sport do ${hm(until)}`);
  });

  it('choroba (próg wysoki 300): 280 mg/dL przez 40 min nie alarmuje, a po wyłączeniu trybu alarm wraca', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    await setReadings(h, a.instanceId, Array(9).fill(280));
    const id = idOf((await mk(h, a, { name: 'Choroba', kind: 'illness', highThreshold: 300 })).json, 'Choroba');
    await act(h, a, id, { durationMin: 240 });
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'high')).toHaveLength(0);
    const off = await deact(h, a);
    expect(off.json.active).toBeNull();
    await evaluateAlerts(h.ctx);
    const high = await logOf(h, a.instanceId, 'high');
    expect(high).toHaveLength(1);
    expect(high[0]).toMatchObject({ value: 280, mode_name: null });
  });

  it('„bardzo niski” i „brak danych” niezmienne w KAŻDYM trybie: próg 54, drzemka 15 min, nie podnosi ich skrajny tryb', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    const id = idOf((await mk(h, a, { name: 'Skrajny', kind: 'activity', lowThreshold: 120, highThreshold: 140, snoozeMin: 30 })).json, 'Skrajny');
    await act(h, a, id, { durationMin: 120 });

    // 56 mg/dL: zwykły niski (próg 120) alarmuje, ale „bardzo niski” (54) NIE: tryb nie podnosi progu alarmu pilnego
    await setReadings(h, a.instanceId, [70, 65, 60, 56]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'urgent_low')).toHaveLength(0);
    const low = await logOf(h, a.instanceId, 'low');
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({ value: 56, mode_name: 'Skrajny', mode_snooze_min: 30 });

    // 50 mg/dL: „bardzo niski” alarmuje jak zawsze, z drzemką 15 min (migawka trybu bez drzemki)
    await setReadings(h, a.instanceId, [60, 55, 52, 50]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const urgent = await logOf(h, a.instanceId, 'urgent_low');
    expect(urgent).toHaveLength(1);
    expect(urgent[0]).toMatchObject({ value: 50, status: 'sent', mode_snooze_min: null });
    const lowMsg = h.telegram.sent.find((m) => m.text.includes('56 mg/dL'))!;
    const urgentMsg = h.telegram.sent.find((m) => m.text.includes('50 mg/dL'))!;
    expect(lowMsg.buttons.map((b) => b.text)).toContain('😴 Drzemka 30 min');
    expect(urgentMsg.buttons.map((b) => b.text)).toContain('😴 Drzemka 15 min');

    // przyciski: drzemka z migawki alarmu (30 min dla niskiego, 15 min dla pilnego)
    const t = h.clock.now().getTime();
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cb-low', data: `s:${low[0].id}`, messageId: h.telegram.sent.indexOf(lowMsg) + 1 } });
    h.telegram.push({ chatId: '111', name: 'Kamil', callback: { id: 'cb-urg', data: `s:${urgent[0].id}`, messageId: h.telegram.sent.indexOf(urgentMsg) + 1 } });
    await pollTelegram(h.ctx);
    const st = (await h.ctx.db.query('SELECT rule, snooze_until FROM alert_state WHERE instance_id=$1', [a.instanceId])).rows;
    const until = (rule: string) => new Date(st.find((r) => r.rule === rule)!.snooze_until).getTime();
    expect(until('low')).toBe(t + 30 * 60_000);
    expect(until('urgent_low')).toBe(t + 15 * 60_000);
    expect(h.telegram.answers.map((x) => x.text)).toEqual(expect.arrayContaining(['Drzemka 30 min.', 'Drzemka 15 min.']));
  });

  it('„brak danych” działa tak samo pod trybem (próg 20 min, bez migawki drzemki)', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    const id = idOf((await mk(h, a, { name: 'Skrajny', kind: 'day', lowThreshold: 120, highThreshold: 140, snoozeMin: 5 })).json, 'Skrajny');
    await act(h, a, id, { durationMin: 120 });
    await setStale(h, a.instanceId, 30);
    await evaluateAlerts(h.ctx);
    const nd = await logOf(h, a.instanceId, 'no_data');
    expect(nd).toHaveLength(1);
    expect(nd[0]).toMatchObject({ value: 30, mode_snooze_min: null });
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0); // brak świeżego odczytu: hold
  });

  it('tryb nie obniża progu niskiego poniżej ustawienia osoby, a zmiana ustawienia bazowego w trakcie trybu działa od razu', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    // tryb z progiem 60 (poniżej bazowego 70): efektywnie 70, więc 65 alarmuje
    const niski = idOf((await mk(h, a, { name: 'Niski', kind: 'day', lowThreshold: 60 })).json, 'Niski');
    const on = await act(h, a, niski, { durationMin: 120 });
    expect(on.json.active.effective.low).toBe(70);
    await setReadings(h, a.instanceId, [80, 75, 70, 65]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);

    // osoba podnosi próg bazowy do 100 w trakcie trybu sport (90): efektywnie 100, więc 95 alarmuje
    const sport = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    h.clock.advance(60_000);
    await act(h, a, sport, { durationMin: 120 });
    expect((await setLowBase(h, a, 100)).status).toBe(200);
    expect((await view(h, a)).json.active.effective.low).toBe(100);
    await setReadings(h, a.instanceId, [110, 105, 102, 95]);
    await evaluateAlerts(h.ctx);
    const low = await logOf(h, a.instanceId, 'low');
    expect(low).toHaveLength(2);
    expect(low[1]).toMatchObject({ value: 95, mode_name: 'Sport' });
  });

  it('tryb nie włącza wyłączonego alarmu: niski cukier wyłączony w Powiadomieniach zostaje wyłączony', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    const off = await h.api('PUT', `/v1/me/alerts${a.q}`, { token: a.token, body: { rules: [{ rule: 'low', enabled: false, telegram: true, email: false }] } });
    expect(off.status).toBe(200);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 120 })).json, 'Sport');
    const on = await act(h, a, id, { durationMin: 60 });
    expect(on.json.base.low.enabled).toBe(false);
    await setReadings(h, a.instanceId, [100, 95, 90, 85]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0);
  });

  it('wygaśnięcie dokładnie na granicy czasu: w chwili endsAt tryb już nie działa, a serwer sam zamyka aktywację (bez UI)', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    const on = await act(h, a, id, { durationMin: 10 });
    const endsAt = new Date(on.json.active.endsAt);
    h.clock.advance(10 * 60_000 - 1);
    expect(await loadActiveMode(h.ctx.db, a.instanceId, h.clock.now())).not.toBeNull(); // 1 ms przed końcem
    h.clock.advance(1);
    expect(h.clock.now().getTime()).toBe(endsAt.getTime());
    expect(await loadActiveMode(h.ctx.db, a.instanceId, h.clock.now())).toBeNull(); // dokładnie w chwili końca

    await setReadings(h, a.instanceId, [100, 95, 92, 85]); // pod trybem (90) alarmowałby, po wygaśnięciu (70) nie
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0);
    const row = (await h.ctx.db.query('SELECT ended_at, ended_reason, ends_at FROM alert_mode_activations WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.ended_reason).toBe('expired');
    expect(new Date(row.ended_at).toISOString()).toBe(endsAt.toISOString());
    const g = await view(h, a);
    expect(g.json.active).toBeNull();
    expect(g.json.history[0]).toMatchObject({ name: 'Sport', endedReason: 'expired', endedAt: endsAt.toISOString() });
  });

  it('aktywacja po terminie, której silnik jeszcze nie zamknął, jest w historii jako wygasła, a zamiana trybu liczy ją jako expired', async () => {
    h = await createHarness();
    const a = await person(h);
    const x = idOf((await mk(h, a, { name: 'A', kind: 'day', lowThreshold: 80 })).json, 'A');
    const y = idOf((await mk(h, a, { name: 'B', kind: 'day', lowThreshold: 90 })).json, 'B');
    await act(h, a, x, { durationMin: 5 });
    h.clock.advance(6 * 60_000); // minął koniec A, tick jeszcze nie biegł
    const g = await view(h, a);
    expect(g.json.active).toBeNull();
    expect(g.json.history[0]).toMatchObject({ name: 'A', endedReason: 'expired' });
    const swap = await act(h, a, y, { durationMin: 60 });
    expect(swap.json.active.name).toBe('B');
    expect(swap.json.history[0]).toMatchObject({ name: 'A', endedReason: 'expired' }); // nie „replaced”
  });

  it('usunięcie trybu w trakcie działania: progi wracają od razu (deleted), a trwający epizod kończy się koniecznym „koniec alarmu”', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    await act(h, a, id, { durationMin: 120 });
    await setReadings(h, a.instanceId, [100, 95, 92, 85]);
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(1);

    const gone = await del(h, a, id);
    expect(gone.json.active).toBeNull();
    expect(gone.json.modes).toEqual([]);
    expect(gone.json.history[0]).toMatchObject({ name: 'Sport', endedReason: 'deleted' });
    await evaluateAlerts(h.ctx); // 85 >= 70 + 5: epizod pod progiem bazowym się kończy
    expect((await h.ctx.db.query(`SELECT 1 FROM alert_state WHERE instance_id=$1 AND rule='low'`, [a.instanceId])).rowCount).toBe(0);
    const resolved = await logOf(h, a.instanceId, 'resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0].of_rule).toBe('low');
  });

  it('utrata funkcji screen_modes: tryb przestaje działać (progi bazowe), aktywacja zamknięta jako entitlement i nie wraca po przywróceniu funkcji', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    await act(h, a, id, { durationMin: 120 });
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_modes'`, [a.subscriptionId]);
    expect(await loadActiveMode(h.ctx.db, a.instanceId, h.clock.now())).toBeNull(); // silnik widzi to od razu, przed jakimkolwiek tickiem

    await setReadings(h, a.instanceId, [100, 95, 92, 85]);
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0); // progi bazowe (70), nie 90
    const row = (await h.ctx.db.query('SELECT ended_reason FROM alert_mode_activations WHERE instance_id=$1', [a.instanceId])).rows[0];
    expect(row.ended_reason).toBe('entitlement');

    await h.ctx.db.query(`INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,'screen_modes','plan',NULL,now())`, [a.subscriptionId]);
    const g = await view(h, a);
    expect(g.json.active).toBeNull();
    expect(g.json.history[0]).toMatchObject({ name: 'Sport', endedReason: 'entitlement' });
    await evaluateAlerts(h.ctx);
    expect(await logOf(h, a.instanceId, 'low')).toHaveLength(0);
  });

  it('funkcja wygasająca w czasie (valid_until) też kończy tryb: nie wystarczy, że wiersz funkcji istnieje', async () => {
    h = await createHarness();
    const a = await person(h);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    await act(h, a, id, { durationMin: 120 });
    await h.ctx.db.query(`UPDATE subscription_entitlements SET valid_until=$2 WHERE subscription_id=$1 AND feature_key='screen_modes'`, [a.subscriptionId, new Date(h.clock.now().getTime() + 30 * 60_000)]);
    expect(await loadActiveMode(h.ctx.db, a.instanceId, h.clock.now())).not.toBeNull();
    h.clock.advance(31 * 60_000);
    expect(await loadActiveMode(h.ctx.db, a.instanceId, h.clock.now())).toBeNull();
  });

  it('DST: koniec trybu to chwila UTC, a godzina w alarmie jest czasem lokalnym osoby także po zmianie czasu (2027-03-28, Europa/Warszawa)', async () => {
    h = await createHarness({ start: '2027-03-28T00:30:00.000Z' });
    const a = await person(h);
    await addRecipient(h, a.accountId);
    await setReadings(h, a.instanceId, [100, 95, 92, 85]);
    const id = idOf((await mk(h, a, { name: 'Sport', kind: 'activity', lowThreshold: 90 })).json, 'Sport');
    const on = await act(h, a, id, { durationMin: 60 });
    expect(on.json.active.endsAt).toBe('2027-03-28T01:30:00.000Z'); // dokładnie godzina później w UTC
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const msg = h.telegram.sent.find((m) => m.text.includes('85 mg/dL'))!;
    expect(msg.text).toContain('Tryb: Sport do 03:30'); // 01:30 UTC to 03:30 po przeskoku na czas letni
  });

  it('nazwa trybu trafia do wiadomości HTML w Telegramie, a koniec w innym dniu dostaje datę dd.mm', async () => {
    h = await createHarness();
    const a = await person(h);
    await addRecipient(h, a.accountId);
    await setReadings(h, a.instanceId, [100, 95, 92, 85]);
    const id = idOf((await mk(h, a, { name: 'Sport (2) + bieg', kind: 'activity', lowThreshold: 90 })).json, 'Sport (2) + bieg');
    const on = await act(h, a, id, { durationMin: 3 * 24 * 60 });
    await evaluateAlerts(h.ctx);
    await flushAlerts(h.ctx);
    const until = new Date(on.json.active.endsAt);
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(until); // RRRR-MM-DD
    const msg = h.telegram.sent.find((m) => m.text.includes('85 mg/dL'))!;
    expect(msg.text).toContain(`Tryb: Sport (2) + bieg do ${parts.slice(8, 10)}.${parts.slice(5, 7)} ${hm(until)}`);
    expect(msg.html).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ RODO

describe('Tryby: RODO (kasowanie i retencja)', () => {
  it('purge osoby kasuje tryby i historię aktywacji; tryby innej osoby zostają', async () => {
    h = await createHarness();
    const a = await person(h);
    const b = await person(h);
    for (const p of [a, b]) {
      const id = idOf((await mk(h, p, { name: 'Choroba', kind: 'illness', highThreshold: 300 })).json, 'Choroba');
      await act(h, p, id, { durationMin: 60 });
      h.clock.advance(60_000);
      await deact(h, p);
    }
    const count = async (table: string, inst: string) => (await h!.ctx.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE instance_id=$1`, [inst])).rows[0].n as number;
    expect(await count('alert_modes', a.instanceId)).toBe(1);
    expect(await count('alert_mode_activations', a.instanceId)).toBe(1);
    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='retention', delete_after=$2, deletion_warned_at=$2 WHERE id=$1`, [a.subscriptionId, h.clock.now()]);
    expect(await purgeSubscription(h.ctx, a.subscriptionId)).toBe('deleted');
    expect(await count('alert_modes', a.instanceId)).toBe(0);
    expect(await count('alert_mode_activations', a.instanceId)).toBe(0);
    expect(await count('alert_modes', b.instanceId)).toBe(1);
    expect(await count('alert_mode_activations', b.instanceId)).toBe(1);
  });

  it('retencja kasuje zakończone aktywacje starsze niż ALERT_LOG_RETENTION_DAYS (90), zostawia świeże i trwające', async () => {
    h = await createHarness();
    const a = await person(h);
    const day = 86_400_000;
    const now = h.clock.now().getTime();
    const ins = (name: string, startedAgo: number, endedAgo: number | null) => h!.ctx.db.query(
      `INSERT INTO alert_mode_activations(instance_id, name, kind, started_at, ends_at, ended_at, ended_reason)
       VALUES ($1,$2,'illness',$3,$4,$5,$6)`,
      [a.instanceId, name, new Date(now - startedAgo), new Date(now + (endedAgo === null ? day : -endedAgo + 3_600_000)), endedAgo === null ? null : new Date(now - endedAgo), endedAgo === null ? null : 'manual'],
    );
    await ins('Stary', 400 * day, 399 * day);
    await ins('Swiezy', 10 * day, 9 * day);
    await ins('Trwajacy', 60_000, null);
    expect((await runRetention(h.ctx)).modeHistory).toBe(1);
    const names = (await h.ctx.db.query('SELECT name FROM alert_mode_activations WHERE instance_id=$1 ORDER BY name', [a.instanceId])).rows.map((r) => r.name);
    expect(names).toEqual(['Swiezy', 'Trwajacy']);
  });
});
