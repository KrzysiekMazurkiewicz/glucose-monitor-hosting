import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { withTx } from '../../src/db.js';
import { pollTelegram } from '../../src/services/alerts.js';
import { eraseAccount } from '../../src/services/retention.js';
import { CHANNELS_ENV, checkoutPerson, createHarness, PUSH_ENV, TEST_VAPID, type Harness } from '../helpers/harness.js';

/*
 * Pierwsze kroki (GET/PUT /v1/me/onboarding, POST /v1/me/onboarding/no-data-alarm): postęp wylicza serwer z prawdziwych danych (P3: odczyt z ostatnich 24 h,
 * alarm z odbiorcą albo „prawie gotowe”, subskrypcja push, dyżury rodziny), kroki per osoba liczą się „x z y”, ekran źródeł spoza planu ukrywa krok
 * (alarm i drugi opiekun nie zależą od planu), a lista ma cykl życia (ukryj, pomiń, ukończ, wróć).
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const DAY = 86_400_000;
const HOUR = 3_600_000;
const ALL_STEPS = ['person', 'source', 'no_data_alarm', 'second_caregiver', 'app', 'shifts'];
/** kroki opcjonalne pominięte: lista jest „gotowa”, gdy wymagane są ukończone */
const skipOptional = async (hh: Harness, token: string) => {
  await put(hh, token, { skip: { step: 'second_caregiver', skipped: true } });
  await put(hh, token, { skip: { step: 'shifts', skipped: true } });
  return put(hh, token, { skip: { step: 'app', skipped: true } });
};

/** odpowiedź zgodna ze schematem Onboarding z openapi.yaml (z wstawionym OnboardingStep) */
function conforms(json: unknown): void {
  const s = spec.components.schemas;
  const schema = { ...s.Onboarding, properties: { ...s.Onboarding.properties, steps: { type: 'array', items: s.OnboardingStep } } };
  const validate = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true }).compile(schema);
  expect(validate(json), JSON.stringify(validate.errors)).toBe(true);
}

const free = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } });

async function person(hh: Harness, token: string, subdomain: string) {
  // kolejna osoba tego samego konta: okres próbny jest jeden na konto (AUD-058), więc płatny Standard opłacony od razu (201)
  const r = await checkoutPerson(hh, token, free(subdomain));
  expect([202, 201]).toContain(r.status);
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
const reading = (hh: Harness, instanceId: string, agoMs = 0) =>
  hh.ctx.db.query('INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [instanceId, new Date(hh.clock.now().getTime() - agoMs), 110]);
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

/** klucz publiczny VAPID serwera testowego z PUSH_ENV (base64url, 65 bajtów P-256 = 87 znaków); służy też za klucz przeglądarki w subskrypcjach testu */
const VAPID_PUBLIC = TEST_VAPID.publicKey;
const pushSub = (endpoint: string) => ({ endpoint, keys: { p256dh: VAPID_PUBLIC, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' }, expirationTime: null, device: 'Chrome na Androidzie' });

describe('GET /v1/me/onboarding: stan wyliczony z prawdziwych danych', () => {
  it('wymaga logowania; konto bez osoby: osoba do zrobienia, kroki per osoba bez osób, pięć kroków widocznych (dyżury dopiero z osobą mającą ten ekran)', async () => {
    h = await createHarness();
    expect((await h.api('GET', '/v1/me/onboarding')).status).toBe(401);
    const u = await h.signup();
    const j = await get(h, u.token);
    expect(keysOf(j)).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']);
    expect(j).toMatchObject({ visible: true, dismissedAt: null, completedAt: null, allDone: false, done: 0, total: 5, telegramAvailable: true, pushPublicKey: null });
    expect(stepOf(j, 'person')).toMatchObject({ state: 'todo', optional: false, almost: false });
    expect(stepOf(j, 'source')).toMatchObject({ state: 'todo', people: { done: 0, total: 0 }, next: null });
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', people: { done: 0, total: 0 }, almost: false });
    expect(stepOf(j, 'second_caregiver')).toMatchObject({ state: 'todo', optional: true, recipients: 0, pendingInvite: false });
    expect(stepOf(j, 'app')).toMatchObject({ state: 'todo', optional: true, installed: false, pushDevices: null });
    // żaden krok nie jest „wkrótce”: każdy ma stan do zrobienia, gotowe albo pominięty
    for (const st of j.steps) expect(['todo', 'done', 'skipped']).toContain(st.state);
  });

  it('z osobą widać wszystkie sześć kroków (dyżury: osoba ma ekran Dyżurów w planie), w ustalonej kolejności', async () => {
    h = await createHarness();
    const u = await h.signup();
    await person(h, u.token, 'onb-six');
    const j = await get(h, u.token);
    expect(keysOf(j)).toEqual(ALL_STEPS);
    expect(j.total).toBe(6);
    expect(stepOf(j, 'shifts')).toMatchObject({ state: 'todo', optional: true, recipients: 0 });
  });

  it('z osobą: krok osoba gotowy, źródło czeka na pierwszy odczyt (sam zapis źródła niczego nie dowodzi), a po świeżym odczycie jest gotowe', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-one');
    let j = await get(h, u.token);
    expect(stepOf(j, 'person').state).toBe('done');
    expect(stepOf(j, 'source')).toMatchObject({
      state: 'todo', people: { done: 0, total: 1 },
      next: { subscriptionId: p.subscriptionId, subdomain: 'onb-one', source: { configured: false, health: 'waiting', errorCode: null, lastReadingAt: null } },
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

  it('źródło liczy się tylko z odczytem z ostatnich 24 h: starszy odczyt to krok do zrobienia z chwilą ostatniego odczytu („ostatni odczyt X temu”)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-stale');
    const at = new Date(h.clock.now().getTime() - 25 * HOUR);
    await reading(h, p.instanceId, 25 * HOUR);
    let j = await get(h, u.token);
    expect(stepOf(j, 'source')).toMatchObject({ state: 'todo', people: { done: 0, total: 1 }, next: { subdomain: 'onb-stale', source: { lastReadingAt: at.toISOString() } } });
    // dokładnie 24 h: jeszcze świeży; sekunda później już nie
    await reading(h, p.instanceId, 24 * HOUR);
    expect(stepOf(await get(h, u.token), 'source').state).toBe('done');
    h.clock.advance(1000);
    j = await get(h, u.token);
    expect(stepOf(j, 'source')).toMatchObject({ state: 'todo', next: { source: { lastReadingAt: new Date(h.clock.now().getTime() - 24 * HOUR - 1000).toISOString() } } });
    await reading(h, p.instanceId);
    expect(stepOf(await get(h, u.token), 'source')).toMatchObject({ state: 'done', next: null });
  });

  it('alarm „brak danych” jest domyślnie włączony z e-mailem konta, więc krok jest gotowy bez klikania, ale zna kanały', async () => {
    h = await createHarness();
    const u = await h.signup();
    await person(h, u.token, 'onb-def');
    const j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'done', people: { done: 1, total: 1 }, channels: { email: true, telegram: false }, next: null, thresholdMin: 20, almost: false });
  });

  it('bez bota Telegrama krok drugiego opiekuna zostaje (odbiorcę dodaje się SMS-em albo e-mailem), a telegramAvailable jest false', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, TELEGRAM_BOT_USERNAME: undefined } });
    const u = await h.signup();
    const j = await get(h, u.token);
    expect(j.telegramAvailable).toBe(false);
    expect(j.channels).toEqual({ telegram: false, sms: true, push: true, email: true });
    expect(keysOf(j)).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']);
    expect(j.total).toBe(5);
    expect(stepOf(j, 'second_caregiver')).toMatchObject({ state: 'todo', recipients: 0, pendingInvite: false });
    // odbiorca z e-mailem liczy się jak odbiorca z Telegrama
    const add = await h.api('POST', '/v1/me/alerts/recipients', { token: u.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } });
    await h.confirmChannels();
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
    // reguła włączona, ale nie ma komu wysłać: „prawie gotowe – dodaj odbiorcę”
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', almost: true, people: { done: 0, total: 1 }, channels: { email: false, telegram: false }, thresholdMin: 45, next: { subscriptionId: p.subscriptionId, subdomain: 'onb-alarm' } });

    const before = await auditCount(h, 'alerts.updated');
    const on = await h.api('POST', '/v1/me/onboarding/no-data-alarm', { token: u.token });
    expect(on.status).toBe(200);
    conforms(on.json);
    expect(stepOf(on.json, 'no_data_alarm')).toMatchObject({ state: 'done', almost: false, channels: { email: true, telegram: false } });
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
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'todo', almost: false }); // wyłączona reguła to nie „prawie gotowe”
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
    expect(stepOf(await get(h, u.token), 'no_data_alarm')).toMatchObject({ state: 'todo', almost: true });
    await join(h, u.token, '1001', 'Kamil');
    expect(await effective(1)).toBe(true);
    const j = await get(h, u.token);
    expect(stepOf(j, 'no_data_alarm')).toMatchObject({ state: 'done', channels: { email: false, telegram: true } });
    // odbiorca wyciszony: znów bez kanału
    const rec = (await h.api('GET', '/v1/me/alerts', { token: u.token })).json.recipients[0].id;
    await h.api('PATCH', `/v1/me/alerts/recipients/${rec}`, { token: u.token, body: { enabled: false } });
    expect(await effective(0)).toBe(false);
    expect(stepOf(await get(h, u.token), 'no_data_alarm')).toMatchObject({ state: 'todo', almost: true });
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
  it('krok źródło, alarm „brak danych” i drugi opiekun nie zależą od planu: bez screen_sources krok źródło zostaje, POST alarmu działa także bez screen_alerts (wygasła funkcja też)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-plan');
    expect(keysOf(await get(h, u.token))).toEqual(ALL_STEPS);

    // CONTRACT CHANGE (R2B-3, decyzja właściciela 9.10.2026): Źródła danych są poza planem, więc brak screen_sources nie ukrywa już kroku „źródło”
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_sources'`, [p.subscriptionId]);
    expect(keysOf(await get(h, u.token))).toEqual(ALL_STEPS);

    // CONTRACT CHANGE (decyzja właściciela 5.10.2026): wygasła funkcja alarmów (valid_until w przeszłości) kiedyś ukrywała alarm i drugiego opiekuna,
    // a POST alarmu dawał 403 screen_not_entitled. Alarm „brak danych” jest teraz zabezpieczeniem dla każdego klienta, niezależnie od planu.
    await h.ctx.db.query(`UPDATE subscription_entitlements SET valid_until=$2 WHERE subscription_id=$1 AND feature_key='screen_alerts'`, [p.subscriptionId, new Date(h.clock.now().getTime() - 1000)]);
    await noData(h, u.token, p.subscriptionId, { enabled: false, telegram: true, email: true });
    const j = await get(h, u.token);
    expect(keysOf(j)).toEqual(ALL_STEPS);
    expect(j.total).toBe(6);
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

    // Źródła danych są poza planem (R2B-3): osoba bez screen_sources też musi mieć odczyty, więc liczy się do „x z y”
    await h.ctx.db.query(`DELETE FROM glucose_readings WHERE instance_id=$1`, [a.instanceId]);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_sources'`, [a.subscriptionId]);
    expect(stepOf(await get(h, u.token), 'source')).toMatchObject({ state: 'todo', people: { done: 1, total: 2 }, next: { subscriptionId: a.subscriptionId, subdomain: 'onb-a' } });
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

    for (const body of [{ skip: { step: 'person', skipped: true } }, { skip: { step: 'source', skipped: true } }, { skip: { step: 'no_data_alarm', skipped: true } }, {}, { dismissed: true, extra: 1 }, { appInstalled: false }, { skip: { step: 'app' } }]) {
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
    const done = await skipOptional(h, u.token);
    expect(done.json).toMatchObject({ allDone: true, visible: true });
    const stamped = h.clock.now().toISOString();
    expect(done.json.completedAt).toBe(stamped);

    // sesja żyje 12 godzin, więc po przesunięciu zegara o dni bierzemy świeży token; odczyty nadal płyną (świeży odczyt po przesunięciu zegara)
    h.clock.advance(3 * DAY - 60_000);
    await reading(h, p.instanceId);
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

  it('komunikat „wszystko gotowe” jest jednorazowy: po potwierdzeniu lista od razu znika z menu (zapisane na koncie), powtórka nie przesuwa czasu, przywrócenie listy czyści', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-seen');
    await reading(h, p.instanceId);
    const done = await skipOptional(h, u.token);
    expect(done.json).toMatchObject({ allDone: true, doneSeenAt: null, visible: true });
    h.clock.advance(60_000);
    const seen = await put(h, u.token, { doneSeen: true });
    expect(seen.status).toBe(200);
    conforms(seen.json);
    const at = seen.json.doneSeenAt as string;
    expect(at).toBe(h.clock.now().toISOString());
    expect(seen.json.visible).toBe(false); // po ukończeniu i potwierdzeniu lista znika z menu (zostaje pod linkiem w Pomocy)
    h.clock.advance(60_000);
    expect((await put(h, u.token, { doneSeen: true })).json.doneSeenAt).toBe(at); // powtórka nic nie przesuwa
    const other = await get(h, await h.tokenFor(u.accountId));
    expect(other).toMatchObject({ doneSeenAt: at, visible: false }); // na koncie, nie na urządzeniu
    // przywrócenie listy (link „Pokaż pierwsze kroki”): komunikat wróci, a 3 dni liczą się od nowa
    h.clock.advance(3 * DAY);
    await reading(h, p.instanceId); // odczyty nadal płyną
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

  it('„doneSeen” przed pierwszym ukończeniem listy jest ignorowane (QA F8): lista nie znika przy ukończeniu bez komunikatu „wszystko gotowe”, także z wierszem sprzed reguły', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-early');
    const early = await put(h, u.token, { doneSeen: true }); // lista jeszcze nieukończona: nie ma czego potwierdzać
    expect(early.status).toBe(200);
    expect(early.json).toMatchObject({ allDone: false, completedAt: null, doneSeenAt: null });
    const seenAt = async () => (await h!.ctx.db.query('SELECT done_seen_at FROM onboarding_state WHERE account_id=$1', [u.accountId])).rows[0].done_seen_at;
    expect(await seenAt()).toBeNull();
    // wiersz zapisany przez wcześniejszą wersję (potwierdzenie bez ukończenia) też nie chowa listy przy pierwszym ukończeniu
    await h.ctx.db.query('UPDATE onboarding_state SET done_seen_at=$2 WHERE account_id=$1', [u.accountId, h.clock.now()]);
    h.clock.advance(60_000);
    await reading(h, p.instanceId);
    const done = await skipOptional(h, u.token);
    expect(done.json).toMatchObject({ allDone: true, visible: true, doneSeenAt: null, completedAt: h.clock.now().toISOString() });
    expect((await get(h, u.token))).toMatchObject({ visible: true, doneSeenAt: null }); // komunikat nadal czeka na potwierdzenie
    h.clock.advance(60_000);
    const seen = await put(h, u.token, { doneSeen: true });
    expect(seen.json).toMatchObject({ visible: false, doneSeenAt: h.clock.now().toISOString() });
  });

  it('pominięcie obu kroków opcjonalnych wystarcza do „gotowe”, a ukończenie opcjonalnego nie wymaga pominięcia', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-opt');
    await reading(h, p.instanceId);
    await put(h, u.token, { appInstalled: true });
    expect((await get(h, u.token)).allDone).toBe(false); // drugi opiekun i dyżury jeszcze nie ukończone ani pominięte
    await put(h, u.token, { skip: { step: 'second_caregiver', skipped: true } });
    expect((await get(h, u.token)).allDone).toBe(false);
    const r = await put(h, u.token, { skip: { step: 'shifts', skipped: true } });
    expect(r.json).toMatchObject({ allDone: true, done: 4, total: 6 });
  });
});

describe('dyżury (rodzina) i aplikacja (push)', () => {
  it('dyżury: krok widoczny tylko z ekranem Dyżurów w planie, gotowy po włączeniu grafiku, niesie liczbę odbiorców, można go pominąć', async () => {
    h = await createHarness();
    const u = await h.signup();
    const p = await person(h, u.token, 'onb-shifts');
    expect(stepOf(await get(h, u.token), 'shifts')).toMatchObject({ state: 'todo', optional: true, recipients: 0 });
    await join(h, u.token, '3001', 'Kamil');
    expect(stepOf(await get(h, u.token), 'shifts').recipients).toBe(1);
    // grafik włączony tą samą trasą co ekran Dyżury
    const on = await h.api('PUT', '/v1/me/shifts', { token: u.token, body: { enabled: true } });
    expect(on.status).toBe(200);
    expect(stepOf(await get(h, u.token), 'shifts').state).toBe('done');
    await h.api('PUT', '/v1/me/shifts', { token: u.token, body: { enabled: false } });
    expect(stepOf(await get(h, u.token), 'shifts').state).toBe('todo');
    await put(h, u.token, { skip: { step: 'shifts', skipped: true } });
    expect(stepOf(await get(h, u.token), 'shifts').state).toBe('skipped');
    // ekran Dyżurów poza planem: krok znika (nie „zablokowany”)
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='screen_shifts'`, [p.subscriptionId]);
    const j = await get(h, u.token);
    expect(keysOf(j)).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app']);
    expect(j.total).toBe(5);
  });

  it('bez bota Telegrama krok dyżurów zostaje, tak jak drugi opiekun: dyżur układa się z odbiorców dowolnego kanału (P15), liczą się SMS i e-mail, grafik da się włączyć', async () => {
    h = await createHarness({ env: { ...CHANNELS_ENV, TELEGRAM_BOT_USERNAME: undefined } });
    const u = await h.signup();
    await person(h, u.token, 'onb-shifts-tg');
    const j = await get(h, u.token);
    expect(j.telegramAvailable).toBe(false);
    expect(keysOf(j)).toEqual(['person', 'source', 'no_data_alarm', 'second_caregiver', 'app', 'shifts']);
    expect(stepOf(j, 'shifts')).toMatchObject({ state: 'todo', optional: true, recipients: 0 });
    // odbiorcy bez Telegrama (SMS, e-mail) są odbiorcami dyżuru: krok niesie ich liczbę, a grafik włącza ta sama trasa co ekran Dyżury
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: u.token, body: { name: 'Ola', channel: { kind: 'sms', address: '+48 600 100 200' } } })).status).toBe(201);
    await h.confirmChannels();
    expect((await h.api('POST', '/v1/me/alerts/recipients', { token: u.token, body: { name: 'Babcia', channel: { kind: 'email', address: 'babcia@example.test' } } })).status).toBe(201);
    await h.confirmChannels();
    expect(stepOf(await get(h, u.token), 'shifts')).toMatchObject({ state: 'todo', recipients: 2 });
    expect((await h.api('PUT', '/v1/me/shifts', { token: u.token, body: { enabled: true } })).status).toBe(200);
    expect(stepOf(await get(h, u.token), 'shifts').state).toBe('done');
  });

  it('z kluczem VAPID krok aplikacji liczy subskrypcje push: tryb standalone nie wystarcza, pierwsze urządzenie daje gotowe, usunięcie cofa', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    let j = await get(h, u.token);
    expect(j.pushPublicKey).toBe(VAPID_PUBLIC);
    expect(j.channels.push).toBe(true); // klucz dla przeglądarek i wysyłka alarmów idą w parze (komplet VAPID w configu)
    expect(stepOf(j, 'app')).toMatchObject({ state: 'todo', installed: false, pushDevices: 0 });
    await put(h, u.token, { appInstalled: true });
    expect(stepOf(await get(h, u.token), 'app')).toMatchObject({ state: 'todo', installed: true, pushDevices: 0 });
    const sub = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: pushSub('https://fcm.googleapis.com/fcm/send/one') });
    expect(sub.status).toBe(200);
    expect(sub.json).toEqual({ devices: 1 });
    j = await get(h, u.token);
    conforms(j);
    expect(stepOf(j, 'app')).toMatchObject({ state: 'done', pushDevices: 1 });
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: u.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/one' } })).status).toBe(204);
    expect(stepOf(await get(h, u.token), 'app')).toMatchObject({ state: 'todo', pushDevices: 0 });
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

  it('anonimizacja konta (RODO) kasuje też subskrypcje push; migracja 042 jest idempotentna, ma `down` i kaskadę po koncie', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const sql = readFileSync(new URL('../../migrations/042_push_subscriptions.sql', import.meta.url), 'utf8');
    await h.ctx.db.query(sql);
    expect(sql).toMatch(/-- down:\n-- DROP TABLE IF EXISTS push_subscriptions;/);
    expect((await h.ctx.db.query(`SELECT confdeltype FROM pg_constraint WHERE conrelid = 'push_subscriptions'::regclass AND contype = 'f'`)).rows).toEqual([{ confdeltype: 'c' }]);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain('CREATE TABLE IF NOT EXISTS push_subscriptions');
    const u = await h.signup();
    await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: pushSub('https://fcm.googleapis.com/fcm/send/erase') });
    expect((await h.ctx.db.query('SELECT 1 FROM push_subscriptions WHERE account_id=$1', [u.accountId])).rowCount).toBe(1);
    await withTx(h.ctx.db, async (tx) => { await eraseAccount(tx, u.accountId, h!.clock.now()); });
    expect((await h.ctx.db.query('SELECT 1 FROM push_subscriptions WHERE account_id=$1', [u.accountId])).rowCount).toBe(0);
  });
});
