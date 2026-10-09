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

    for (const url of ['/v1/me/journal', '/v1/me/reports', '/v1/me/meal-cards', '/v1/me/therapy']) {
      expect(at(await call('GET', `${url}?subscriptionId=${a.subscriptionId}`)), `A ${url}`).toMatch(/^200/);
      const rb = await call('GET', `${url}?subscriptionId=${b.subscriptionId}`);
      expect(denied(rb), `B ${url} -> ${at(rb)}`).toBe(true);
      expect(denied(await call('GET', url)), `bez osoby (domyślna = B) ${url}`).toBe(true);
    }
    expect((await call('GET', `/v1/me/journal?subscriptionId=${b.subscriptionId}`)).json.feature).toBe('screen_journal');
    // HEAD idzie tą samą bramką co GET
    expect((await h.api('HEAD', `/v1/me/journal?subscriptionId=${b.subscriptionId}`, { token: a.token })).status).toBe(403);
    // osoba zasobu: wpis i pytanie B zamknięte, A otwarte
    expect(denied(await call('PATCH', `/v1/me/journal/${resB.journal_entries}`, { note: 'x' }))).toBe(true);
    expect((await call('PATCH', `/v1/me/journal/${resA.journal_entries}`, { note: 'x' })).status).toBe(200);
    expect(denied(await call('PATCH', `/v1/me/visit-questions/${resB.visit_questions}`, { done: true }))).toBe(true);
    expect((await call('PATCH', `/v1/me/visit-questions/${resA.visit_questions}`, { done: true })).status).toBe(200);
    // zapis: B zamknięta, A otwarta
    expect(denied(await call('POST', `/v1/me/share?subscriptionId=${b.subscriptionId}`, { label: 'x', scope: 'now', days: 1, pin: false }))).toBe(true);
    expect((await call('POST', `/v1/me/share?subscriptionId=${a.subscriptionId}`, { label: 'x', scope: 'now', days: 1, pin: false })).status).toBe(201);
    // trasa konta (lista wszystkich osób, grafik dyżurów): wystarczy, że ekran ma A
    for (const url of ['/v1/me/gear', '/v1/me/school', '/v1/me/data-sources', '/v1/me/shifts']) expect(at(await call('GET', url)), url).toMatch(/^200/);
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
