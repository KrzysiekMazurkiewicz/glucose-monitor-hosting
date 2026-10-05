import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { withTx } from '../../src/db.js';
import { pollTelegram } from '../../src/services/alerts.js';
import { eraseAccount } from '../../src/services/retention.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Pierwsze kroki (GET/PUT /v1/me/onboarding, POST /v1/me/onboarding/no-data-alarm): postęp wylicza serwer z prawdziwych danych,
 * kroki per osoba liczą się „x z y”, ekran źródeł spoza planu ukrywa krok (alarm i drugi opiekun nie zależą od planu), a lista ma cykl życia (ukryj, pomiń, ukończ, wróć).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const DAY = 86_400_000;

/** odpowiedź zgodna ze schematem Onboarding z openapi.yaml (z wstawionym OnboardingStep) */
function conforms(json: unknown): void {
  const s = spec.components.schemas;
  const schema = { ...s.Onboarding, properties: { ...s.Onboarding.properties, steps: { type: 'array', items: s.OnboardingStep } } };
  const validate = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true }).compile(schema);
  expect(validate(json), JSON.stringify(validate.errors)).toBe(true);
}

const free = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } });

async function person(hh: Harness, token: string, subdomain: string) {
  const r = await hh.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': randomUUID() }, body: free(subdomain) });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  hh.clock.advance(1000); // ten sam created_at rozstrzygałby kolejność osób losowym UUID
  return { subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const get = async (hh: Harness, token: string) => {
  const r = await hh.api('GET', '/v1/me/onboarding', { token });
  expect(r.status).toBe(200);
  conforms(r.json);
  return r.json;
};
const put = async (hh: Harness, token: string, body: unknown) => hh.api('PUT', '/v1/me/onboarding', { token, body });
const stepOf = (json: any, key: string) => json.steps.find((s: any) => s.key === key);
const keysOf = (json: any) => json.steps.map((s: any) => s.key);
const reading = (hh: Harness, instanceId: string) =>
  hh.ctx.db.query('INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [instanceId, hh.clock.now(), 110]);
const noData = (hh: Harness, token: string, subscriptionId: string, rule: { enabled: boolean; telegram: boolean; email: boolean; threshold?: number }) =>
  hh.api('PUT', `/v1/me/alerts?subscriptionId=${subscriptionId}`, { token, body: { rules: [{ rule: 'no_data', ...rule }] } });
const auditCount = async (hh: Harness, action: string) => (await hh.ctx.db.query('SELECT count(*)::int AS n FROM audit_log WHERE action=$1', [action])).rows[0].n as number;

async function invite(hh: Harness, token: string) {
  const link = await hh.api('POST', '/v1/me/alerts/telegram/link', { token });
  expect(link.status).toBe(200);
  return new URL(link.json.url).searchParams.get('start')!;
}
async function join(hh: Harness, token: string, chatId: string, name: string) {
  const code = await invite(hh, token);
  hh.telegram.push({ chatId, name, text: `/start ${code}` });
  expect((await pollTelegram(hh.ctx)).linked).toBe(1);
}

describe('GET /v1/me/onboarding: stan wyliczony z prawdziwych danych', () => {
  it('wymaga logowania; konto bez osoby: osoba do zrobienia, kroki per osoba bez osób, wszystkie pięć kroków widoczne', async () => {
    h = await createHarness();
    expect((await h.api('GET', '/v1/me/onboarding')).status).toBe(401);
    const u = await h.signup();
    const j = await get(h, u.token);
    expect(keysOf(j)).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']);
    expect(j).toMatchObject({ visible: true, dismissedAt: null, completedAt: null, allDone: false, done: 0, total: 5, telegramAvailable: true });
    expect(stepOf(j, 'person')).toMatchObject({ state: 'todo', optional: false });
    expect(stepOf(j, 'source')).toMatchObject({ state: 'todo', people: { done: 0, total: 0 }, next: null });
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', people: { done: 0, total: 0 } });
    expect(stepOf(j, 'second_caregiver')).toMatchObject({ state: 'todo', optional: true, recipients: 0, pendingInvite: false });
    expect(stepOf(j, 'app')).toMatchObject({ state: 'todo', optional: true, installed: false });
  });

  it('z osobą: krok osoba gotowy, źródło czeka na pierwszy odczyt (sam zapis źródła niczego nie dowodzi), a po odczycie jest gotowe', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-one');
    let j = await get(h, u.token);
    expect(stepOf(j, 'person').state).toBe('done');
    expect(stepOf(j, 'source')).toMatchObject({
      state: 'todo', people: { done: 0, total: 1 },
      next: { subscriptionId: p.subscriptionId, subdomain: 'onb-one', source: { configured: false, health: 'waiting', errorCode: null } },
    });
    // zapis źródła (uploader) bez odczytu: dalej czekamy
    const set = await h.api('PUT', `/v1/me/data-source?subscriptionId=${p.subscriptionId}`, { token: u.token, body: { kind: 'uploader' } });
    expect(set.status).toBe(200);
    j = await get(h, u.token);
    expect(stepOf(j, 'source')).toMatchObject({ state: 'todo', next: { source: { configured: true, health: 'waiting' } } });
    await reading(h, p.instanceId);
    j = await get(h, u.token);
    expect(stepOf(j, 'source')).toMatchObject({ state: 'done', people: { done: 1, total: 1 }, next: null });
    expect(j.done).toBe(3); // osoba, źródło, alarm (domyślnie włączony)
  });

  it('alarm „brak danych” jest domyślnie włączony z e-mailem konta, więc krok jest gotowy bez klikania, ale zna kanały', async () => {
    h = await createHarness();
    const u = await h.signup();
    await person(h, u.token, 'onb-def');
    const j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'done', people: { done: 1, total: 1 }, channels: { email: true, telegram: false }, next: null, thresholdMin: 20 });
  });

  it('bez bota Telegrama krok drugiego opiekuna zostaje (odbiorcę dodaje się SMS-em albo e-mailem), a telegramAvailable jest false', async () => {
    h = await createHarness({ env: { TELEGRAM_BOT_USERNAME: undefined } });
    const u = await h.signup();
    const j = await get(h, u.token);
    expect(j.telegramAvailable).toBe(false);
    expect(j.channels).toEqual({ telegram: false, sms: true, push: true, email: true });
    expect(keysOf(j)).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']);
    expect(j.total).toBe(5);
    expect(stepOf(j, 'second_caregiver')).toMatchObject({ state: 'todo', recipients: 0, pendingInvite: false });
    // odbiorca z e-mailem liczy się jak odbiorca z Telegrama
    const add = await h.api('POST', '/v1/me/alerts/recipients', { token: u.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } });
    expect(add.status).toBe(201);
    expect(stepOf(await get(h, u.token), 'second_caregiver')).toMatchObject({ state: 'todo', recipients: 1 });
  });
});

describe('alarm „brak danych”: włączony i z kanałem, którym dotrze', () => {
  it('wyłączona reguła albo reguła bez kanału to krok do zrobienia; POST włącza jednym kliknięciem, zostawia próg, a powtórka niczego nie zmienia', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-alarm');
    // reguła włączona, ale tylko Telegram i nikt go nie połączył: alarm nie dotrze
    expect((await noData(h, u.token, p.subscriptionId, { enabled: true, telegram: true, email: false, threshold: 45 })).status).toBe(200);
    let j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', people: { done: 0, total: 1 }, channels: { email: false, telegram: false }, thresholdMin: 45, next: { subscriptionId: p.subscriptionId, subdomain: 'onb-alarm' } });

    const before = await auditCount(h, 'alerts.updated');
    const on = await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(on.status).toBe(200);
    conforms(on.json);
    expect(stepOf(on.json, 'no_data_alarm')).toMatchObject({ state: 'done', channels: { email: true, telegram: false } });
    const row = (await h.ctx.db.query(`SELECT enabled, telegram, email, threshold FROM alert_rules WHERE instance_id=$1 AND rule='no_data'`, [p.instanceId])).rows[0];
    expect(row).toEqual({ enabled: true, telegram: true, email: true, threshold: 45 }); // próg użytkownika zostaje
    expect(await auditCount(h, 'alerts.updated')).toBe(before + 1);

    // podwójne kliknięcie: nic się nie zmienia (ani wiersz, ani audyt zmiany reguł)
    const again = await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(again.status).toBe(200);
    expect(await auditCount(h, 'alerts.updated')).toBe(before + 1);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM alert_rules WHERE instance_id=$1 AND rule='no_data'`, [p.instanceId])).rows[0].n).toBe(1);
    expect(await auditCount(h, 'onboarding.no_data_alarm')).toBe(2);

    // wyłączona całkiem: znów do zrobienia, POST włącza
    await noData(h, u.token, p.subscriptionId, { enabled: false, telegram: true, email: true });
    j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm').state).toBe('todo');
    await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(stepOf(await get(h, u.token), 'no_data_alarm').state).toBe('done');
  });

  it('kanał Telegram liczy się dopiero z odbiorcą; stan zgadza się z tym, co mówi GET /v1/me/alerts (efektywna reguła)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-eff');
    await noData(h, u.token, p.subscriptionId, { enabled: true, telegram: true, email: false });

    const effective = async (recipients: number) => {
      const alerts = await h!.api('GET', '/v1/me/alerts', { token: u.token });
      const rule = alerts.json.items[0].rules.find((r: any) => r.rule === 'no_data');
      expect(alerts.json.recipients.filter((r: any) => r.enabled)).toHaveLength(recipients);
      return rule.enabled && (rule.email || (rule.telegram && recipients > 0));
    };
    expect(await effective(0)).toBe(false);
    expect(stepOf(await get(h, u.token), 'no_data_alarm').state).toBe('todo');
    await join(h, u.token, '1001', 'Kamil');
    expect(await effective(1)).toBe(true);
    const j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'done', channels: { email: false, telegram: true } });
    // odbiorca wyciszony: znów bez kanału
    const rec = (await h.api('GET', '/v1/me/alerts', { token: u.token })).json.recipients[0].id;
    await h.api('PATCH', `/v1/me/alerts/recipients/${rec}`, { token: u.token, body: { enabled: false } });
    expect(await effective(0)).toBe(false);
    expect(stepOf(await get(h, u.token), 'no_data_alarm').state).toBe('todo');
  });
});

describe('drugi opiekun: co najmniej dwóch odbiorców na Telegramie', () => {
  it('zaproszenie czeka, po dołączeniu jednej osoby to jeszcze za mało, dwie dają gotowe, wyciszony odbiorca się nie liczy', async () => {
    h = await createHarness();
    const u = await h.signup();
    await person(h, u.token, 'onb-care');
    expect(stepOf(await get(h, u.token), 'second_caregiver')).toMatchObject({ state: 'todo', recipients: 0, pendingInvite: false });

    const code = await invite(h, u.token);
    expect(stepOf(await get(h, u.token), 'second_caregiver')).toMatchObject({ pendingInvite: true, recipients: 0 });
    h.telegram.push({ chatId: '2001', name: 'Kamil', text: `/start ${code}` });
    expect((await pollTelegram(h.ctx)).linked).toBe(1);
    expect(stepOf(await get(h, u.token), 'second_caregiver')).toMatchObject({ state: 'todo', recipients: 1, pendingInvite: false });

    await join(h, u.token, '2002', 'Ola');
    expect(stepOf(await get(h, u.token), 'second_caregiver')).toMatchObject({ state: 'done', recipients: 2 });

    const rec = (await h.api('GET', '/v1/me/alerts', { token: u.token })).json.recipients[0].id;
    await h.api('PATCH', `/v1/me/alerts/recipients/${rec}`, { token: u.token, body: { enabled: false } });
    expect(stepOf(await get(h, u.token), 'second_caregiver')).toMatchObject({ state: 'todo', recipients: 1 });
  });

  it('wygasłe albo użyte zaproszenie nie jest „oczekujące”', async () => {
    h = await createHarness();
    const u = await h.signup();
    await invite(h, u.token);
    expect(stepOf(await get(h, u.token), 'second_caregiver').pendingInvite).toBe(true);
    h.clock.advance(61 * 60_000); // link jest ważny 1 godzinę
    expect(stepOf(await get(h, u.token), 'second_caregiver').pendingInvite).toBe(false);
  });
});

describe('ekrany z planu i wiele osób', () => {
  it('bez screen_sources znika krok źródło, a alarm „brak danych” i drugi opiekun nie zależą od planu: POST alarmu działa także bez screen_alerts (wygasła funkcja też)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-plan');
    expect(keysOf(await get(h, u.token))).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']);

    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_sources'`, [p.subscriptionId]);
    expect(keysOf(await get(h, u.token))).toEqual(['person', 'no_data_alarm', 'second_caregiver', 'app']);

    // CONTRACT CHANGE (decyzja właściciela 5.10.2026): wygasła funkcja alarmów (valid_until w przeszłości) kiedyś ukrywała alarm i drugiego opiekuna,
    // a POST alarmu dawał 403 screen_not_entitled. Alarm „brak danych” jest teraz zabezpieczeniem dla każdego klienta, niezależnie od planu.
    await h.ctx.db.query(`UPDATE subscription_entitlements SET valid_until=$2 WHERE subscription_id=$1 AND feature_key='screen_alerts'`, [p.subscriptionId, new Date(h.clock.now().getTime() - 1000)]);
    await noData(h, u.token, p.subscriptionId, { enabled: false, telegram: true, email: true });
    const j = await get(h, u.token);
    expect(keysOf(j)).toEqual(['person', 'no_data_alarm', 'second_caregiver', 'app']);
    expect(j.total).toBe(4);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', people: { done: 0, total: 1 } });
    const on = await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(on.status).toBe(200);
    expect(stepOf(on.json, 'no_data_alarm')).toMatchObject({ state: 'done', people: { done: 1, total: 1 } });
    expect((await h.ctx.db.query(`SELECT enabled FROM alert_rules WHERE instance_id=$1 AND rule='no_data'`, [p.instanceId])).rows[0]).toEqual({ enabled: true });
  });

  it('bez żadnej osoby POST alarmu daje 404 instance_not_found', async () => {
    h = await createHarness();
    const u = await h.signup();
    const r = await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('instance_not_found');
  });

  it('dwie osoby: krok jest gotowy dopiero, gdy ma go każda osoba (x z y), next wskazuje pierwszą, której brakuje; POST naprawia tylko brakujące', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = await person(h, u.token, 'onb-a');
    const b = await person(h, u.token, 'onb-b');
    await reading(h, b.instanceId);
    let j = await get(h, u.token);
    expect(stepOf(j, 'source')).toMatchObject({ state: 'todo', people: { done: 1, total: 2 }, next: { subscriptionId: a.subscriptionId, subdomain: 'onb-a' } });
    await reading(h, a.instanceId);
    expect(stepOf(await get(h, u.token), 'source')).toMatchObject({ state: 'done', people: { done: 2, total: 2 }, next: null });

    await noData(h, u.token, b.subscriptionId, { enabled: false, telegram: true, email: true });
    j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', people: { done: 1, total: 2 }, next: { subscriptionId: b.subscriptionId, subdomain: 'onb-b' } });
    const before = await auditCount(h, 'alerts.updated');
    await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(await auditCount(h, 'alerts.updated')).toBe(before + 1); // tylko osoba B
    expect(stepOf(await get(h, u.token), 'no_data_alarm')).toMatchObject({ state: 'done', people: { done: 2, total: 2 } });

    // osoba bez ekranu Źródła danych nie zaniża wyniku: liczą się tylko osoby z tym ekranem
    await h.ctx.db.query(`DELETE FROM glucose_readings WHERE instance_id=$1`, [a.instanceId]);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_sources'`, [a.subscriptionId]);
    expect(stepOf(await get(h, u.token), 'source')).toMatchObject({ state: 'done', people: { done: 1, total: 1 } });
  });
});

describe('PUT /v1/me/onboarding: pominięcie, ukrycie, instalacja aplikacji', () => {
  it('można pominąć tylko kroki opcjonalne; pominięty krok nie blokuje „gotowe”, przywrócenie go cofa; zły krok, pusty obiekt i nieznane pole to 422', async () => {
    h = await createHarness();
    const u = await h.signup();
    await put(h, u.token, { skip: { step: 'second_caregiver', skipped: true } });
    let j = await get(h, u.token);
    expect(stepOf(j, 'second_caregiver').state).toBe('skipped');
    expect(j.done).toBe(0); // postęp liczy tylko ukończone
    await put(h, u.token, { skip: { step: 'second_caregiver', skipped: false } });
    expect(stepOf(await get(h, u.token), 'second_caregiver').state).toBe('todo');

    for (const body of [{ skip: { step: 'person', skipped: true } }, { skip: { step: 'source', skipped: true } }, {}, { dismissed: true, extra: 1 }, { appInstalled: false }, { skip: { step: 'app' } }]) {
      const r = await put(h, u.token, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
    // pominięcie dwa razy to to samo pominięcie (tablica bez duplikatów)
    await put(h, u.token, { skip: { step: 'app', skipped: true } });
    await put(h, u.token, { skip: { step: 'app', skipped: true } });
    expect((await h.ctx.db.query('SELECT skipped FROM onboarding_state WHERE account_id=$1', [u.accountId])).rows[0].skipped).toEqual(['app']);
  });

  it('ukrycie i przywrócenie listy zapisane na koncie; zmiana jest w audycie bez danych zdrowotnych', async () => {
    h = await createHarness();
    const u = await h.signup();
    expect((await get(h, u.token)).visible).toBe(true);
    const hidden = await put(h, u.token, { dismissed: true });
    expect(hidden.status).toBe(200);
    conforms(hidden.json);
    expect(hidden.json).toMatchObject({ visible: false, dismissedAt: h.clock.now().toISOString() });
    // stan jest na koncie: nowa sesja widzi to samo
    const other = await h.tokenFor(u.accountId);
    expect((await get(h, other)).visible).toBe(false);
    h.clock.advance(1000);
    const back = await put(h, u.token, { dismissed: false });
    expect(back.json).toMatchObject({ visible: true, dismissedAt: null });
    const rows = (await h.ctx.db.query(`SELECT actor_type, actor_id, entity_type, entity_id, meta FROM audit_log WHERE action='onboarding.updated' ORDER BY id`)).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor_type: 'customer', actor_id: u.accountId, entity_type: 'account', entity_id: u.accountId, meta: { dismissed: true } });
    expect(JSON.stringify(rows)).not.toMatch(/mg|glucose|mgdl|@/i);
  });

  it('zgłoszenie instalacji aplikacji jest jednorazowe: krok gotowy, powtórka nie przesuwa czasu', async () => {
    h = await createHarness();
    const u = await h.signup();
    const first = await put(h, u.token, { appInstalled: true });
    expect(first.status).toBe(200);
    expect(stepOf(first.json, 'app')).toMatchObject({ state: 'done', installed: true });
    const at = (await h.ctx.db.query('SELECT app_installed_at FROM onboarding_state WHERE account_id=$1', [u.accountId])).rows[0].app_installed_at as Date;
    h.clock.advance(5 * 60_000);
    await put(h, u.token, { appInstalled: true });
    expect((await h.ctx.db.query('SELECT app_installed_at FROM onboarding_state WHERE account_id=$1', [u.accountId])).rows[0].app_installed_at).toEqual(at);
  });
});

describe('cykl życia: ukończenie, znikanie pigułki po 3 dniach, przywrócenie', () => {
  it('„wszystko gotowe” zapisuje chwilę ukończenia raz; po 3 dniach pigułka znika i nie wraca; przywrócenie liczy 3 dni od nowa', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-life');
    await reading(h, p.instanceId);
    await put(h, u.token, { skip: { step: 'second_caregiver', skipped: true } });
    const done = await put(h, u.token, { skip: { step: 'app', skipped: true } });
    expect(done.json).toMatchObject({ allDone: true, visible: true });
    const stamped = h.clock.now().toISOString();
    expect(done.json.completedAt).toBe(stamped);

    // sesja żyje 12 godzin, więc po przesunięciu zegara o dni bierzemy świeży token
    h.clock.advance(3 * DAY - 60_000);
    let tok = await h.tokenFor(u.accountId);
    let j = await get(h, tok);
    expect(j).toMatchObject({ allDone: true, visible: true, completedAt: stamped }); // chwila ukończenia się nie przesuwa
    h.clock.advance(60_000);
    tok = await h.tokenFor(u.accountId);
    j = await get(h, tok);
    expect(j.visible).toBe(false); // dokładnie po 3 dniach
    expect(j.dismissedAt).toBeNull();

    // regres (źródło przestało działać) nie przywraca pigułki: nie nękamy
    await h.ctx.db.query('DELETE FROM glucose_readings WHERE instance_id=$1', [p.instanceId]);
    j = await get(h, tok);
    expect(j).toMatchObject({ allDone: false, visible: false });

    // przywrócenie (link „Pokaż pierwsze kroki”): lista wraca, 3 dni liczą się od nowa
    const back = await put(h, tok, { dismissed: false });
    expect(back.json).toMatchObject({ visible: true, completedAt: null });
    await reading(h, p.instanceId);
    j = await get(h, tok);
    expect(j).toMatchObject({ allDone: true, visible: true, completedAt: h.clock.now().toISOString() });
    h.clock.advance(3 * DAY);
    tok = await h.tokenFor(u.accountId);
    expect((await get(h, tok)).visible).toBe(false);
  });

  it('komunikat „wszystko gotowe” jest jednorazowy: potwierdzenie zapisane na koncie, powtórka nie przesuwa czasu, przywrócenie listy czyści', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-seen');
    await reading(h, p.instanceId);
    await put(h, u.token, { skip: { step: 'second_caregiver', skipped: true } });
    const done = await put(h, u.token, { skip: { step: 'app', skipped: true } });
    expect(done.json).toMatchObject({ allDone: true, doneSeenAt: null });
    h.clock.advance(60_000);
    const seen = await put(h, u.token, { doneSeen: true });
    expect(seen.status).toBe(200);
    conforms(seen.json);
    const at = seen.json.doneSeenAt as string;
    expect(at).toBe(h.clock.now().toISOString());
    h.clock.advance(60_000);
    expect((await put(h, u.token, { doneSeen: true })).json.doneSeenAt).toBe(at); // powtórka nic nie przesuwa
    expect((await get(h, await h.tokenFor(u.accountId))).doneSeenAt).toBe(at); // na koncie, nie na urządzeniu
    // przywrócenie listy (link „Pokaż pierwsze kroki”): komunikat wróci, a 3 dni liczą się od nowa
    h.clock.advance(3 * DAY);
    let tok = await h.tokenFor(u.accountId);
    expect((await get(h, tok)).visible).toBe(false);
    const back = await put(h, tok, { dismissed: false });
    expect(back.json).toMatchObject({ visible: true, allDone: true, doneSeenAt: null, completedAt: h.clock.now().toISOString() });
    h.clock.advance(3 * DAY - 1000);
    tok = await h.tokenFor(u.accountId);
    expect((await get(h, tok)).visible).toBe(true);
    h.clock.advance(1000);
    tok = await h.tokenFor(u.accountId);
    expect((await get(h, tok)).visible).toBe(false);
  });

  it('pominięcie obu kroków opcjonalnych wystarcza do „gotowe”, a ukończenie opcjonalnego nie wymaga pominięcia', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-opt');
    await reading(h, p.instanceId);
    await put(h, u.token, { appInstalled: true });
    expect((await get(h, u.token)).allDone).toBe(false); // drugi opiekun jeszcze nie ukończony ani pominięty
    const r = await put(h, u.token, { skip: { step: 'second_caregiver', skipped: true } });
    expect(r.json).toMatchObject({ allDone: true, done: 4, total: 5 });
  });
});

describe('izolacja kont, RODO i migracja', () => {
  it('stan, pominięcia i osoby jednego konta nie są widoczne dla drugiego', async () => {
    h = await createHarness();
    const a = await h.signup();
    const b = await h.signup();
    await person(h, a.token, 'onb-iso');
    await put(h, a.token, { dismissed: true });
    await put(h, a.token, { skip: { step: 'app', skipped: true } });
    const jb = await get(h, b.token);
    expect(jb).toMatchObject({ visible: true, dismissedAt: null, done: 0 });
    expect(stepOf(jb, 'person').state).toBe('todo');
    expect(stepOf(jb, 'app').state).toBe('todo');
    expect(stepOf(jb, 'source').people).toEqual({ done: 0, total: 0 });
    expect((await get(h, a.token)).visible).toBe(false);
  });

  it('anonimizacja konta (RODO) kasuje stan listy', async () => {
    h = await createHarness();
    const u = await h.signup();
    await put(h, u.token, { dismissed: true });
    expect((await h.ctx.db.query('SELECT 1 FROM onboarding_state WHERE account_id=$1', [u.accountId])).rowCount).toBe(1);
    await withTx(h.ctx.db, async (tx) => { await eraseAccount(tx, u.accountId, h!.clock.now()); });
    expect((await h.ctx.db.query('SELECT 1 FROM onboarding_state WHERE account_id=$1', [u.accountId])).rowCount).toBe(0);
  });

  it('migracja 036: idempotentna, ma `down`, skipped musi być tablicą, wiersz znika razem z kontem', async () => {
    h = await createHarness();
    const sql = readFileSync(new URL('../../migrations/036_onboarding.sql', import.meta.url), 'utf8');
    await h.ctx.db.query(sql); // drugie uruchomienie nie wywraca się
    expect(sql).toMatch(/-- down:\n-- DROP TABLE IF EXISTS onboarding_state;/);
    const u = await h.signup();
    await expect(h.ctx.db.query(`INSERT INTO onboarding_state(account_id, skipped) VALUES ($1, '{"a":1}'::jsonb)`, [u.accountId])).rejects.toThrow(/onboarding_skipped_is_array/);
    await h.ctx.db.query(`INSERT INTO onboarding_state(account_id) VALUES ($1)`, [u.accountId]);
    // klucz obcy do kont kasuje kaskadowo (confdeltype 'c')
    expect((await h.ctx.db.query(`SELECT confdeltype FROM pg_constraint WHERE conrelid = 'onboarding_state'::regclass AND contype = 'f'`)).rows).toEqual([{ confdeltype: 'c' }]);
    // docs/schema.sql dokumentuje tabelę (generowany z migracji)
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('CREATE TABLE IF NOT EXISTS onboarding_state');
  });
});
