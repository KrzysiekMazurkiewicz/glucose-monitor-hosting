import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pollGlucose } from '../../src/services/glucose.js';
import { checkoutPerson, createHarness, type Harness } from '../helpers/harness.js';

/*
 * AUD-025 / AUD-027 (PR-22): funkcję ekranu planu (`screen_<klucz>`) sprawdza serwer, nie tylko menu. Każda trasa /v1/me* ma w SCREEN_ROUTES
 * (src/api/screen-gate.ts) ekran z osobą albo jawny wyjątek z powodem, a widok publiczny osoby bez funkcji (/v/, /s/) to 404.
 * Wyjątki (decyzja koordynatora 8.10.2026): plan nie blokuje wyłączania alarmów, kanałów i odbiorców, odwołania linku, pobrania własnych danych (CSV),
 * usuwania danych i konta, płatności i ustawień konta.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

type Res = Awaited<ReturnType<Harness['api']>>;
const denied = (r: Res) => r.status === 403 && r.json?.code === 'screen_not_entitled';
const at = (r: Res) => `${r.status} ${r.json?.code ?? ''}`;

/**
 * osoba z instancją: nowe konto (trial) albo kolejna osoba konta `token`. Okres próbny jest jeden na konto (AUD-058, PR-16), więc kolejna
 * osoba idzie płatnym Standardem opłaconym od razu (checkoutPerson, 201); ekrany i tak ustawiają dropScreens/giveScreen.
 */
async function person(hh: Harness, owner?: { token: string; accountId: string }) {
  const u = owner ?? await hh.signup();
  const subdomain = `sg${Math.random().toString(36).slice(2, 8)}`;
  const r = await checkoutPerson(hh, u.token, { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } });
  expect([201, 202], JSON.stringify(r.json)).toContain(r.status);
  await hh.queue.drain();
  // `json` z h.api to ciało odpowiedzi (any); `as` nazywa typ z kontraktu trasy
  return { token: u.token, accountId: u.accountId, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string };
}

/** osoba traci wszystkie ekrany planu (np. admin zabrał je planowi, a okres opłacony minął) */
const dropScreens = (hh: Harness, subscriptionId: string) =>
  hh.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key LIKE 'screen\\_%'`, [subscriptionId]);
const giveScreen = (hh: Harness, subscriptionId: string, screen: string) =>
  hh.ctx.db.query(
    `INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at) VALUES ($1,$2,'plan',$3) ON CONFLICT DO NOTHING`,
    [subscriptionId, `screen_${screen}`, hh.clock.now()],
  );

const iso = (hh: Harness, minAgo: number) => new Date(hh.clock.now().getTime() - minAgo * 60_000).toISOString();
const idem = () => ({ 'idempotency-key': randomUUID() });

/** zasoby osoby: wpis Dziennika, pytanie do lekarza, link „Udostępnianie” z PIN-em, link nauczycielki */
async function resources(hh: Harness, p: { token: string; subscriptionId: string }) {
  const q = `?subscriptionId=${p.subscriptionId}`;
  const entry = await hh.api('POST', `/v1/me/journal${q}`, { token: p.token, headers: idem(), body: { kind: 'note', at: iso(hh, 5), note: 'test' } });
  expect(entry.status, JSON.stringify(entry.json)).toBe(201);
  const question = await hh.api('POST', `/v1/me/visit-questions${q}`, { token: p.token, body: { text: 'Czy zmienić bazę?' } });
  expect(question.status).toBe(201);
  const share = await hh.api('POST', `/v1/me/share${q}`, { token: p.token, body: { label: 'Babcia', scope: 'now', days: null, pin: true } });
  expect(share.status).toBe(201);
  const school = await hh.api('POST', `/v1/me/school/link${q}`, { token: p.token });
  expect(school.status).toBe(200);
  // ciała odpowiedzi (any) z typami z kontraktu tras
  return {
    journal_entries: entry.json.id as string,
    visit_questions: question.json.id as string,
    share_links: share.json.link.id as string,
    shareToken: (share.json.link.url as string).split('/v/')[1]!,
    sharePin: share.json.pin as string,
    schoolToken: (school.json.link.url as string).split('/s/')[1]!,
  };
}

describe('AUD-027: ekrany planu sprawdza serwer', () => {
  it('POST /v1/me/share dla osoby bez screen_share → 403 screen_not_entitled; nic nie powstaje', async () => {
    h = await createHarness();
    const a = await person(h);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_share'`, [a.subscriptionId]);
    const r = await h.api('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { token: a.token, body: { label: 'Lekarz', scope: 'report', days: 30, pin: false } });
    expect(r.status, at(r)).toBe(403);
    expect(r.json).toMatchObject({ code: 'screen_not_entitled', feature: 'screen_share' });
    expect(r.headers['content-type']).toContain('application/problem+json');
    // bez wskazania osoby trasa działa dla osoby domyślnej – ta sama odpowiedź
    expect(at(await h.api('POST', '/v1/me/share', { token: a.token, body: { label: 'Lekarz', scope: 'report', days: 30, pin: false } }))).toBe('403 screen_not_entitled');
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM share_links WHERE account_id=$1', [a.accountId])).rows[0].n)).toBe(0);
    // ekran wraca: link powstaje
    await giveScreen(h, a.subscriptionId, 'share');
    expect((await h.api('POST', '/v1/me/share', { token: a.token, body: { label: 'Lekarz', scope: 'report', days: 30, pin: false } })).status).toBe(201);
  });

  it('istniejący link /v/ po odebraniu funkcji → 404, także z PIN-em: PIN nie jest sprawdzany ani liczony; po przywróceniu działa', async () => {
    h = await createHarness();
    const a = await person(h);
    await pollGlucose(h.ctx);
    const res = await resources(h, a);
    const view = (pin?: string) => h!.api('GET', `/v1/share/${res.shareToken}`, pin === undefined ? {} : { headers: { 'x-share-pin': pin } });
    expect((await view(res.sharePin)).status).toBe(200);
    const wrong = res.sharePin === '000000' ? '111111' : '000000';

    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_share'`, [a.subscriptionId]);
    for (const pin of [undefined, wrong, res.sharePin]) {
      const r = await view(pin);
      expect(r.status, `PIN ${pin ?? '-'} -> ${at(r)}`).toBe(404);
      expect(r.json.code).toBe('not_found'); // ten sam 404 co nieznany, odwołany i wygasły link
    }
    const row = (await h.ctx.db.query('SELECT pin_fails, locked_until FROM share_links WHERE id=$1', [res.share_links])).rows[0];
    expect(row).toMatchObject({ pin_fails: 0, locked_until: null }); // zły PIN bez funkcji nie liczy się do blokady

    await giveScreen(h, a.subscriptionId, 'share');
    expect((await view(res.sharePin)).status).toBe(200);
  });

  it('link nauczycielki /s/ po odebraniu screen_school → 404; po przywróceniu działa', async () => {
    h = await createHarness();
    const a = await person(h);
    const res = await resources(h, a);
    expect((await h.api('GET', `/v1/school/${res.schoolToken}`)).status).toBe(200);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_school'`, [a.subscriptionId]);
    const r = await h.api('GET', `/v1/school/${res.schoolToken}`);
    expect(r.status, at(r)).toBe(404);
    expect(r.json.code).toBe('not_found');
    await giveScreen(h, a.subscriptionId, 'school');
    expect((await h.api('GET', `/v1/school/${res.schoolToken}`)).status).toBe(200);
  });

  it('dwie osoby (A z ekranami, nowsza B bez): decyduje osoba wskazana, osoba zasobu, a bez wskazania osoba domyślna; trasa konta wystarcza A', async () => {
    h = await createHarness();
    const a = await person(h);
    h.clock.advance(60_000); // B jest nowsza, więc to ona jest osobą domyślną (findLiveSub)
    const b = await person(h, a);
    const resA = await resources(h, a);
    const resB = await resources(h, b);
    await dropScreens(h, b.subscriptionId);
    const call = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: a.token, headers: method === 'POST' ? idem() : {}, ...(body === undefined ? {} : { body }) });

    for (const url of ['/v1/me/reports', '/v1/me/meal-cards', '/v1/me/therapy']) {
      expect(at(await call('GET', `${url}?subscriptionId=${a.subscriptionId}`)), `A ${url}`).toMatch(/^200/);
      const rb = await call('GET', `${url}?subscriptionId=${b.subscriptionId}`);
      expect(denied(rb), `B ${url} -> ${at(rb)}`).toBe(true);
      expect(denied(await call('GET', url)), `bez osoby (domyślna = B) ${url}`).toBe(true);
    }
    expect((await call('GET', `/v1/me/reports?subscriptionId=${b.subscriptionId}`)).json.feature).toBe('screen_reports');
    // HEAD idzie tą samą bramką co GET
    expect((await h.api('HEAD', `/v1/me/reports?subscriptionId=${b.subscriptionId}`, { token: a.token })).status).toBe(403);
    // Dziennik B bez ekranu: same własne wpisy tylko do odczytu (R2B-3), A pełny
    expect((await call('GET', `/v1/me/journal?subscriptionId=${b.subscriptionId}`)).json.items.map((x: { id: string }) => x.id)).toEqual([resB.journal_entries]);
    expect(at(await call('GET', `/v1/me/journal?subscriptionId=${a.subscriptionId}`))).toMatch(/^200/);
    // osoba zasobu: wpis i pytanie B zamknięte, A otwarte
    expect(denied(await call('PATCH', `/v1/me/journal/${resB.journal_entries}`, { note: 'x' }))).toBe(true);
    expect((await call('PATCH', `/v1/me/journal/${resA.journal_entries}`, { note: 'x' })).status).toBe(200);
    expect(denied(await call('PATCH', `/v1/me/visit-questions/${resB.visit_questions}`, { done: true }))).toBe(true);
    expect((await call('PATCH', `/v1/me/visit-questions/${resA.visit_questions}`, { done: true })).status).toBe(200);
    // zapis: B zamknięta, A otwarta
    expect(denied(await call('POST', `/v1/me/share?subscriptionId=${b.subscriptionId}`, { label: 'x', scope: 'now', days: 1, pin: false }))).toBe(true);
    expect((await call('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { label: 'x', scope: 'now', days: 1, pin: false })).status).toBe(201);
    // trasa konta (lista wszystkich osób, grafik dyżurów): wystarczy, że ekran ma A
    for (const url of ['/v1/me/gear', '/v1/me/school', '/v1/me/shifts']) expect(at(await call('GET', url)), url).toMatch(/^200/);
    // nikt nie ma ekranu: trasa konta też zamknięta
    await dropScreens(h, a.subscriptionId);
    const gear = await call('GET', '/v1/me/gear');
    expect(denied(gear), at(gear)).toBe(true);
    expect(gear.json.feature).toBe('screen_gear');
  });

  it('plan nie blokuje wyłączeń, reguł bezpłatnych, odwołania linków, CSV, odbiorców i kanałów (decyzje koordynatora 8.10 i właściciela 5.10)', async () => {
    h = await createHarness();
    const b = await person(h);
    const res = await resources(h, b);
    await dropScreens(h, b.subscriptionId);
    const q = `?subscriptionId=${b.subscriptionId}`;
    const call = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: b.token, ...(body === undefined ? {} : { body }) });
    const rule = (r: string, enabled: boolean, extra: Record<string, unknown> = {}) => ({ rules: [{ rule: r, enabled, telegram: true, email: false, ...extra }] });

    // Powiadomienia: wyłączenie płatnej reguły tak, włączenie nie; reguły bezpłatne (brak danych, bardzo niski) w całości; cisza nocna tylko wyłączana
    expect((await call('PUT', `/v1/me/alerts${q}`, rule('low', false))).status).toBe(200);
    expect(denied(await call('PUT', `/v1/me/alerts${q}`, rule('low', true)))).toBe(true);
    expect(denied(await call('PUT', `/v1/me/alerts${q}`, { rules: [...rule('high', false).rules, ...rule('low', true).rules] }))).toBe(true);
    expect((await call('PUT', `/v1/me/alerts${q}`, rule('no_data', true, { threshold: 30 }))).status).toBe(200);
    expect((await call('PUT', `/v1/me/alerts${q}`, rule('urgent_low', true, { threshold: 50, sms: true }))).status).toBe(200);
    expect((await call('PUT', `/v1/me/alerts${q}`, { quiet: { enabled: false, start: '22:00', end: '07:00' } })).status).toBe(200);
    expect(denied(await call('PUT', `/v1/me/alerts${q}`, { quiet: { enabled: true, start: '22:00', end: '07:00' } }))).toBe(true);
    expect((await call('GET', '/v1/me/alerts')).status).toBe(200);
    // Dyżury: wyłączenie grafiku i raportu z nocy tak, zmiana grafiku nie
    expect((await call('PUT', '/v1/me/shifts', { enabled: false })).status).toBe(200);
    expect((await call('PUT', '/v1/me/shifts', { nightReport: false })).status).toBe(200);
    expect(denied(await call('PUT', '/v1/me/shifts', { enabled: true }))).toBe(true);
    expect(denied(await call('PUT', '/v1/me/shifts', { enabled: false, escalateMin: 5 }))).toBe(true);
    // Sprzęt: wyłączenie przypomnienia o zapasach tak, włączenie nie
    expect((await call('PUT', `/v1/me/gear/reminder${q}`, { enabled: false, daysBefore: 5 })).status).toBe(200);
    expect(denied(await call('PUT', `/v1/me/gear/reminder${q}`, { enabled: true, daysBefore: 5 }))).toBe(true);
    // odbiorcy i kanały (drugi opiekun bez planu): dodanie, zmiana, usunięcie
    const rec = await call('POST', '/v1/me/alerts/recipients', { name: 'Babcia' });
    expect(rec.status).toBe(201);
    expect((await call('PATCH', `/v1/me/alerts/recipients/${rec.json.id}`, { enabled: false })).status).toBe(200);
    expect((await call('DELETE', `/v1/me/alerts/recipients/${rec.json.id}`)).status).toBe(204);
    // pobranie własnych danych
    const csv = await call('GET', `/v1/me/reports/export.csv${q}`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const meds = await call('GET', `/v1/me/meds/export.csv${q}`);
    expect(meds.status, at(meds)).toBe(200);
    expect(meds.headers['content-type']).toContain('text/csv');
    // lista linków i odwołanie linków (Udostępnianie, Pakiet szkolny, ICE)
    expect((await call('GET', '/v1/me/share')).json.links.map((l: { id: string }) => l.id)).toEqual([res.share_links]);
    expect((await call('DELETE', `/v1/me/share/${res.share_links}`)).status).toBe(204);
    expect((await call('DELETE', `/v1/me/school/link${q}`)).status).toBe(200);
    expect((await h.ctx.db.query('SELECT token_hash FROM school_cards WHERE instance_id=$1', [b.instanceId])).rows[0].token_hash).toBeNull();
    expect((await call('DELETE', `/v1/me/ice/link${q}`)).status).toBe(204);
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM share_links WHERE id=$1', [res.share_links])).rows[0].n)).toBe(0);
  });
});

describe('SCREEN_ROUTES: jedno miejsce mapowania tras /v1/me* na ekrany planu', () => {
  const load = async () => import('../../src/api/screen-gate.js');
  const own = (url: string) => url === '/v1/me' || url.startsWith('/v1/me/') || url === '/v1/checkout';

  it('każda trasa /v1/me* (i POST /v1/checkout) ma wpis: ekran z osobą, sprawdzenie w serwisie albo jawny wyjątek z powodem; nic ponad zarejestrowane trasy', async () => {
    const { SCREEN_ROUTES, SCREENS } = await load();
    h = await createHarness();
    const routes = h.app.routeTable.filter((r) => own(r.url)).map((r) => `${r.method} ${r.url}`);
    expect(routes.length).toBeGreaterThan(80);
    const missing = routes.filter((k) => !Object.hasOwn(SCREEN_ROUTES, k));
    expect(missing, `Trasy bez wpisu w SCREEN_ROUTES (backend/src/api/screen-gate.ts) – dopisz { screens, person } albo jawny wyjątek { open: '<powód>' }: ${missing.join(', ')}`).toEqual([]);
    const stale = Object.keys(SCREEN_ROUTES).filter((k) => !routes.includes(k));
    expect(stale, `Wpisy SCREEN_ROUTES bez zarejestrowanej trasy (usunięta albo zmieniona ścieżka): ${stale.join(', ')}`).toEqual([]);
    const catalog = (await h.ctx.db.query<{ key: string }>(`SELECT key FROM features WHERE key LIKE 'screen\\_%'`)).rows.map((r) => r.key.slice('screen_'.length));
    expect([...SCREENS].sort()).toEqual(catalog.sort());
    for (const [k, g] of Object.entries(SCREEN_ROUTES)) {
      if ('open' in g) expect(g.open.trim().length, `${k}: wyjątek bez powodu`).toBeGreaterThan(15);
      if ('service' in g) expect(g.service.trim().length, `${k}: bez wskazania serwisu`).toBeGreaterThan(15);
      for (const s of ('screens' in g ? g.screens ?? [] : [])) expect(catalog, `${k}: nieznany ekran ${s}`).toContain(s);
    }
  });

  it('osoba bez ekranów: każda trasa z bramką → 403 screen_not_entitled z kluczem ekranu (osoba w zapytaniu, domyślna, zasobu, trasa konta)', async () => {
    const { SCREEN_ROUTES } = await load();
    h = await createHarness();
    const b = await person(h);
    const res = await resources(h, b);
    await dropScreens(h, b.subscriptionId);
    let n = 0;
    for (const [key, g] of Object.entries(SCREEN_ROUTES)) {
      if (!('person' in g)) continue;
      const [method = '', url = ''] = key.split(' ');
      const path = typeof g.person === 'object' ? url.replace(':id', res[g.person.owner]) : url;
      for (const q of g.person === 'query' ? [`?subscriptionId=${b.subscriptionId}`, ''] : ['']) {
        const r = await h.api(method, `${path}${q}`, { token: b.token, headers: method === 'POST' ? idem() : {} });
        expect(r.status, `${key}${q} -> ${at(r)}`).toBe(403);
        expect(r.json, `${key}${q}`).toMatchObject({ code: 'screen_not_entitled', feature: `screen_${g.screens[0]}` });
        n += 1;
      }
    }
    expect(n).toBeGreaterThan(30);
    // ekran sprawdzany w serwisie (ICE, leki, tryby): odczyt też 403
    for (const [key, g] of Object.entries(SCREEN_ROUTES)) {
      const screens = 'service' in g ? g.screens : undefined;
      if (!screens || !key.startsWith('GET ')) continue;
      const r = await h.api('GET', `${key.slice(4)}?subscriptionId=${b.subscriptionId}`, { token: b.token });
      expect(r.json, `${key} -> ${at(r)}`).toMatchObject({ code: 'screen_not_entitled', feature: `screen_${screens[0]}` });
    }
  });

  it('żadna trasa z jawnym wyjątkiem nie odpowiada 403 screen_not_entitled osobie bez ekranów', async () => {
    const { SCREEN_ROUTES } = await load();
    h = await createHarness();
    const b = await person(h);
    await resources(h, b);
    await dropScreens(h, b.subscriptionId);
    const open = Object.entries(SCREEN_ROUTES).filter(([, g]) => 'open' in g);
    expect(open.length).toBeGreaterThan(30);
    for (const [key] of open) {
      const [method = '', url = ''] = key.split(' ');
      // bez ciała: zapis odpada na walidacji (422), a nie na planie; DELETE /v1/me bez potwierdzenia niczego nie usuwa
      const r = await h.api(method, `${url.replace(/:[A-Za-z]+/g, () => randomUUID())}?subscriptionId=${b.subscriptionId}`, { token: b.token });
      expect(denied(r), `${key} -> ${at(r)}`).toBe(false);
      expect(r.status, `${key} -> ${at(r)}`).not.toBe(401); // sesja dalej ważna (nic po drodze jej nie unieważniło)
    }
  });

  it('wyłączenia rozpoznaje tylko po treści: inne kształty ciała nie omijają bramki', async () => {
    const { alertsSwitchOff, shiftsSwitchOff, reminderSwitchOff } = await load();
    for (const body of [undefined, null, 'x', [], {}, { rules: 'low' }, { rules: [null] }, { rules: [{ rule: '__proto__', enabled: true }] },
      { rules: [{ rule: 'constructor', enabled: true }] }, { rules: [{ rule: 'low' }] }, { quiet: { enabled: true } }, { quiet: null }]) {
      expect(alertsSwitchOff(body), JSON.stringify(body)).toBe(false);
    }
    expect(alertsSwitchOff({ rules: [{ rule: 'low', enabled: false }] })).toBe(true);
    expect(alertsSwitchOff({ rules: [{ rule: 'no_data', enabled: true }, { rule: 'urgent_low', enabled: true }] })).toBe(true);
    expect(alertsSwitchOff({ quiet: { enabled: false } })).toBe(true);
    for (const body of [undefined, {}, { enabled: true }, { enabled: false, week: [] }, { nightReport: true }, { enabled: 'false' }]) expect(shiftsSwitchOff(body), JSON.stringify(body)).toBe(false);
    expect(shiftsSwitchOff({ enabled: false, nightReport: false })).toBe(true);
    for (const body of [undefined, {}, { enabled: true, daysBefore: 3 }, { daysBefore: 3 }]) expect(reminderSwitchOff(body), JSON.stringify(body)).toBe(false);
    expect(reminderSwitchOff({ enabled: false, daysBefore: 3 })).toBe(true);
  });
});

/*
 * R2B-3 (decyzje właściciela 9.10.2026): usuwanie pojedynczych wpisów jest zawsze dozwolone, a osoba bez ekranu widzi swoje wpisy tylko do odczytu
 * (Dziennik, pytania do lekarza, Leki); dodawanie i zmiana nadal wymagają ekranu. Źródła danych są poza planem, jak alarm „brak danych”.
 */
describe('R2B-3: wpisy bez ekranu tylko do odczytu z usuwaniem, Źródła danych poza planem', () => {
  const rows = async (hh: Harness, table: string, id: string) => Number((await hh.ctx.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE id=$1`, [id])).rows[0].n);

  /** wpisy Leków osoby: lek z przyjęciem, lek bez historii, pomiar (zapisane, póki osoba ma ekran) */
  async function medsOf(hh: Harness, p: { token: string; subscriptionId: string }) {
    const q = `?subscriptionId=${p.subscriptionId}`;
    const post = (url: string, body: unknown) => hh.api('POST', url, { token: p.token, headers: idem(), body });
    const med = await post(`/v1/me/meds/medications${q}`, { name: 'Lek A', kind: 'oral', unit: 'mg', defaultDose: 5 });
    expect(med.status, JSON.stringify(med.json)).toBe(201);
    const spare = await post(`/v1/me/meds/medications${q}`, { name: 'Lek B', kind: 'oral', unit: 'mg' });
    const intake = await post('/v1/me/meds/intakes', { medicationId: med.json.id, at: iso(hh, 5) });
    const reading = await post(`/v1/me/meds/readings${q}`, { type: 'weight', value: 70, at: iso(hh, 6) });
    expect([spare.status, intake.status, reading.status]).toEqual([201, 201, 201]);
    // ciała odpowiedzi (any) z typami z kontraktu tras
    return { medication: med.json.id as string, spare: spare.json.id as string, intake: intake.json.id as string, reading: reading.json.id as string };
  }

  it('Źródła danych poza planem: 4 trasy osoby bez ekranów nie odpowiadają 403 (osoba wskazana i domyślna)', async () => {
    h = await createHarness();
    const b = await person(h);
    await dropScreens(h, b.subscriptionId);
    const call = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: b.token, ...(body === undefined ? {} : { body }) });
    for (const q of [`?subscriptionId=${b.subscriptionId}`, '']) {
      const list = await call('GET', '/v1/me/data-sources');
      expect(at(list)).toMatch(/^200/);
      expect(list.json.items.map((s: { subscriptionId: string }) => s.subscriptionId)).toEqual([b.subscriptionId]);
      const put = await call('PUT', `/v1/me/data-source${q}`, { kind: 'uploader' });
      expect(at(put), `PUT /v1/me/data-source${q}`).toMatch(/^200/);
      const check = await call('POST', `/v1/me/data-source/check${q}`);
      expect(at(check), `POST /v1/me/data-source/check${q}`).toMatch(/^200/);
      const uploader = await call('GET', `/v1/me/data-source/uploader${q}`);
      expect(at(uploader), `GET /v1/me/data-source/uploader${q}`).toMatch(/^200/);
      expect(uploader.json.apiSecret).toBeTruthy();
    }
  });

  it('Dziennik bez screen_journal: tylko własne wpisy osoby (bez Nightscouta i reakcji cukru) i usunięcie wybranego; dodanie i zmiana dalej 403; cudzy wpis 404', async () => {
    h = await createHarness();
    const b = await person(h);
    h.clock.advanceDays(1);
    await pollGlucose(h.ctx);
    b.token = await h.tokenFor(b.accountId); // doba > TTL sesji (12 h)
    const q = `?subscriptionId=${b.subscriptionId}`;
    const call = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: b.token, headers: method === 'POST' ? idem() : {}, ...(body === undefined ? {} : { body }) });
    const meal = await call('POST', `/v1/me/journal${q}`, { kind: 'meal', at: iso(h, 90), title: 'Obiad', carbs: 40 });
    const note = await call('POST', `/v1/me/journal${q}`, { kind: 'note', at: iso(h, 30), note: 'spacer' });
    expect([meal.status, note.status]).toEqual([201, 201]);
    const full = await call('GET', `/v1/me/journal${q}&days=2`);
    expect(full.json.items.some((x: { source: string }) => x.source === 'nightscout'), 'z ekranem: wpisy z Nightscouta są').toBe(true);

    await dropScreens(h, b.subscriptionId);
    for (const url of [`/v1/me/journal${q}&days=2`, '/v1/me/journal?days=2']) {
      const r = await call('GET', url);
      expect(at(r), url).toMatch(/^200/);
      expect(r.json.subscriptionId).toBe(b.subscriptionId);
      expect(r.json.items.map((x: { id: string }) => x.id).sort()).toEqual([meal.json.id, note.json.id].sort());
      expect(r.json.items.every((x: { source: string; response?: unknown }) => x.source === 'own' && x.response === undefined), url).toBe(true);
      expect(r.json.summary.meals.analysed).toBe(0);
    }
    // dodanie i zmiana dalej wymagają ekranu
    const add = await call('POST', `/v1/me/journal${q}`, { kind: 'note', at: iso(h, 5), note: 'nowy' });
    expect(add.json, at(add)).toMatchObject({ code: 'screen_not_entitled', feature: 'screen_journal' });
    expect(denied(await call('PATCH', `/v1/me/journal/${note.json.id}`, { note: 'zmiana' }))).toBe(true);
    // cudzy wpis: 404 jak dotąd, nic nie znika
    const other = await h.signup();
    const foreign = await h.api('DELETE', `/v1/me/journal/${note.json.id}`, { token: other.token });
    expect(at(foreign)).toBe('404 journal_entry_not_found');
    expect(await rows(h, 'journal_entries', note.json.id)).toBe(1);
    // usunięcie wybranego wpisu bez ekranu
    expect((await call('DELETE', `/v1/me/journal/${note.json.id}`)).status).toBe(204);
    expect(await rows(h, 'journal_entries', note.json.id)).toBe(0);
    expect((await call('GET', `/v1/me/journal${q}&days=2`)).json.items.map((x: { id: string }) => x.id)).toEqual([meal.json.id]);
  });

  it('pytania do lekarza bez screen_reports: wąski odczyt samych pytań i usunięcie; dodanie, oznaczenie i reszta Raportów dalej 403; cudze 404', async () => {
    h = await createHarness();
    const b = await person(h);
    const res = await resources(h, b);
    await dropScreens(h, b.subscriptionId);
    const q = `?subscriptionId=${b.subscriptionId}`;
    const call = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: b.token, ...(body === undefined ? {} : { body }) });
    for (const url of [`/v1/me/visit-questions${q}`, '/v1/me/visit-questions']) {
      const r = await call('GET', url);
      expect(at(r), url).toMatch(/^200/);
      expect(r.json).toMatchObject({ subscriptionId: b.subscriptionId, items: [{ id: res.visit_questions, text: 'Czy zmienić bazę?', done: false }] });
    }
    expect(denied(await call('GET', `/v1/me/reports${q}`)), 'reszta Raportów zostaje płatna').toBe(true);
    expect(denied(await call('POST', `/v1/me/visit-questions${q}`, { text: 'Nowe pytanie' }))).toBe(true);
    expect(denied(await call('PATCH', `/v1/me/visit-questions/${res.visit_questions}`, { done: true }))).toBe(true);
    const other = await h.signup();
    expect(at(await h.api('DELETE', `/v1/me/visit-questions/${res.visit_questions}`, { token: other.token }))).toBe('404 question_not_found');
    expect(at(await h.api('GET', `/v1/me/visit-questions${q}`, { token: other.token }))).toBe('404 subscription_not_found');
    expect(await rows(h, 'visit_questions', res.visit_questions)).toBe(1);
    expect((await call('DELETE', `/v1/me/visit-questions/${res.visit_questions}`)).status).toBe(204);
    expect(await rows(h, 'visit_questions', res.visit_questions)).toBe(0);
    expect((await call('GET', `/v1/me/visit-questions${q}`)).json.items).toEqual([]);
  });

  it('Leki bez screen_meds: odczyt widoku i usunięcie przyjęcia, pomiaru i leku; dodanie i zmiana dalej 403; cudze 404', async () => {
    h = await createHarness();
    const b = await person(h);
    const m = await medsOf(h, b);
    await dropScreens(h, b.subscriptionId);
    const q = `?subscriptionId=${b.subscriptionId}`;
    const call = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: b.token, headers: method === 'POST' ? idem() : {}, ...(body === undefined ? {} : { body }) });
    const view = await call('GET', `/v1/me/meds${q}`);
    expect(at(view)).toMatch(/^200/);
    expect(view.json.medications.map((x: { id: string }) => x.id).sort()).toEqual([m.medication, m.spare].sort());
    expect(view.json.items.map((x: { id: string }) => x.id)).toEqual([m.intake, m.reading]);
    expect(at(await call('GET', '/v1/me/meds'))).toMatch(/^200/);
    // dodanie i zmiana dalej wymagają ekranu
    const writes: [string, string, unknown][] = [
      ['POST', `/v1/me/meds/medications${q}`, { name: 'x', kind: 'oral', unit: 'mg' }],
      ['PATCH', `/v1/me/meds/medications/${m.medication}`, { name: 'y' }],
      ['POST', '/v1/me/meds/intakes', { medicationId: m.medication }],
      ['PATCH', `/v1/me/meds/intakes/${m.intake}`, { dose: 6 }],
      ['POST', `/v1/me/meds/readings${q}`, { type: 'weight', value: 71 }],
      ['PATCH', `/v1/me/meds/readings/${m.reading}`, { value: 72 }],
    ];
    for (const [method, url, body] of writes) {
      const r = await call(method, url, body);
      expect(r.json, `${method} ${url} -> ${at(r)}`).toMatchObject({ code: 'screen_not_entitled', feature: 'screen_meds' });
    }
    // cudze: 404 jak dotąd, nic nie znika
    const other = await h.signup();
    for (const url of [`/v1/me/meds/medications/${m.spare}`, `/v1/me/meds/intakes/${m.intake}`, `/v1/me/meds/readings/${m.reading}`]) {
      expect((await h.api('DELETE', url, { token: other.token })).status, url).toBe(404);
    }
    expect(await rows(h, 'medications', m.spare) + await rows(h, 'med_intakes', m.intake) + await rows(h, 'measurements', m.reading)).toBe(3);
    // usunięcie bez ekranu; lek z historią przyjęć dalej 409 (archiwizacja to zmiana), więc najpierw przyjęcie
    expect((await call('DELETE', `/v1/me/meds/medications/${m.spare}`)).status).toBe(204);
    expect(at(await call('DELETE', `/v1/me/meds/medications/${m.medication}`))).toBe('409 medication_in_use');
    expect((await call('DELETE', `/v1/me/meds/intakes/${m.intake}`)).status).toBe(204);
    expect((await call('DELETE', `/v1/me/meds/medications/${m.medication}`)).status).toBe(204);
    expect((await call('DELETE', `/v1/me/meds/readings/${m.reading}`)).status).toBe(204);
    const after = await call('GET', `/v1/me/meds${q}`);
    expect([after.json.medications, after.json.items]).toEqual([[], []]);
  });
});
