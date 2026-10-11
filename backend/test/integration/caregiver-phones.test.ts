import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppPushResult, AppPushSender } from '../../src/ports.js';
import { evaluateAlerts, flushAlerts, flushSmsFallbacks } from '../../src/services/alerts.js';
import { normalizePairCode } from '../../src/services/app-pairing.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { runRetention } from '../../src/services/retention.js';
import { CHANNELS_ENV, createHarness, type Harness } from '../helpers/harness.js';

/*
 * Telefony opiekunów (plan-mobile.md B8; polecenie właściciela 11.10.2026: „telefony opiekunów – drugi rodzic, babcia z własnym telefonem”).
 * Właściciel daje odbiorcy alarmów kod; opiekun łączy nim telefon w aplikacji. Telefon opiekuna widzi cukier, alarmy i dyżury rodziny (/v1/care/*), nie ma
 * niczego z /v1/me*, a po włączeniu alarmów dzwoni przy alarmach kanału push swojego odbiorcy: dyżur, eskalacja, SMS zapasowy i „Zajmuję się” jak każdy kanał.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

class FakeAppPush implements AppPushSender {
  sent: { token: string; data: Record<string, string> }[] = [];
  async send(token: string, data: Record<string, string>): Promise<AppPushResult> {
    this.sent.push({ token, data });
    return { ok: true };
  }
}

const MIN = 60_000;
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{2}$/;
const device = (label = 'Galaxy A15 Babci', installId: string = randomUUID()) => ({ installId, platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.5.0', label });

async function family(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `cg${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const q = `?subscriptionId=${r.json.subscriptionId}`;
  expect((await hh.api('PUT', `/v1/me/alerts${q}`, { token: u.token, body: { quiet: { enabled: false, start: '22:00', end: '07:00' } } })).status).toBe(200);
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain, q };
}

/** telefon właściciela (hasło) z alarmami: zakłada odbiorcę-właściciela i jego kanał push */
async function ownerPhone(hh: Harness, a: { email: string }, pushToken = 'fcm-owner') {
  const p = (await hh.api('POST', '/v1/app/auth/login', { body: { email: a.email, password: 'correct horse battery', device: device('Pixel Anny') } })).json as { accessToken: string; deviceId: string };
  expect((await hh.api('PUT', '/v1/app/device', { token: p.accessToken, body: { pushToken, alarmsEnabled: true } })).status).toBe(200);
  return p;
}

async function recipient(hh: Harness, a: { token: string }, name = 'Babcia') {
  const r = await hh.api('POST', '/v1/me/alerts/recipients', { token: a.token, body: { name } });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

async function newCode(hh: Harness, a: { token: string }, recipientId: string) {
  const r = await hh.api('POST', `/v1/me/alerts/recipients/${recipientId}/app-pairing`, { token: a.token });
  expect(r.status).toBe(201);
  return r.json.code as string;
}

/** telefon opiekuna połączony kodem; `alarms` – włączone alarmy z tokenem Firebase */
async function caregiver(hh: Harness, a: { token: string }, recipientId: string, o: { alarms?: boolean; pushToken?: string; installId?: string } = {}) {
  const code = await newCode(hh, a, recipientId);
  const r = await hh.api('POST', '/v1/app/pair', { body: { code, device: device(undefined, o.installId) } });
  expect(r.status).toBe(201);
  const s = r.json as { accessToken: string; refreshToken: string; refreshExpiresAt: string; deviceId: string; role: string };
  if (o.alarms) expect((await hh.api('PUT', '/v1/app/device', { token: s.accessToken, body: { pushToken: o.pushToken ?? 'fcm-babcia', alarmsEnabled: true } })).status).toBe(200);
  return s;
}

const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
  const now = hh.clock.now().getTime();
  const readings = values.map((v, i) => [now - 60_000 - (values.length - 1 - i) * 300_000, v, 'FortyFiveDown']);
  return hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);
};
/** niski cukier 62 mg/dL: sama reguła `low` (przy 50 doszedłby osobny epizod „bardzo niskiego”) */
async function low(hh: Harness, a: { instanceId: string }) {
  await setReadings(hh, a.instanceId, [80, 66, 62]);
  await evaluateAlerts(hh.ctx);
  await flushAlerts(hh.ctx);
  return (await hh.ctx.db.query(`SELECT * FROM alert_log WHERE instance_id=$1 AND rule='low' ORDER BY id DESC LIMIT 1`, [a.instanceId])).rows[0];
}

describe('kod dla telefonu opiekuna', () => {
  it('tylko dla odbiorcy, który nie jest właścicielem; nowy kod zastępuje poprzedni; podgląd bez e-maila; odwołanie, cudzy odbiorca, godzina ważności', async () => {
    h = await createHarness();
    const a = await family(h);
    await ownerPhone(h, a);
    const owner = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.isOwner).id as string;
    expect((await h.api('POST', `/v1/me/alerts/recipients/${owner}/app-pairing`, { token: a.token })).json.code).toBe('pairing_owner');
    const babcia = await recipient(h, a);

    const first = await h.api('POST', `/v1/me/alerts/recipients/${babcia}/app-pairing`, { token: a.token });
    expect(first.status).toBe(201);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json).toEqual({ recipientId: babcia, code: expect.stringMatching(CODE_RE), expiresAt: new Date(h.clock.now().getTime() + 60 * MIN).toISOString() });
    const code = await newCode(h, a, babcia);
    expect(code).not.toBe(first.json.code);
    expect((await h.api('POST', '/v1/app/pair/check', { body: { code: first.json.code } })).json.code).toBe('pairing_code_invalid');
    // w bazie sam skrót kodu
    expect(JSON.stringify((await h.ctx.db.query('SELECT * FROM app_pairing_codes')).rows)).not.toContain(code.replace(/-/g, ''));

    // wpisany małymi literami, bez kresek, z O zamiast 0 i L zamiast 1 – jak go przepisze człowiek
    const typed = code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l');
    expect(normalizePairCode(typed)).toBe(code.replace(/-/g, ''));
    const preview = await h.api('POST', '/v1/app/pair/check', { body: { code: typed } });
    expect(preview.status).toBe(200);
    expect(preview.json).toEqual({ family: expect.any(String), recipientName: 'Babcia', people: [{ subdomain: a.subdomain }], expiresAt: expect.any(String) });
    expect(preview.json.family.length).toBeGreaterThan(0);
    expect(JSON.stringify(preview.json)).not.toContain(a.email);
    for (const bad of ['', 'ABCD-EFGH-JK', 'UUUU-UUUU-UU', 'x'.repeat(10)]) expect((await h.api('POST', '/v1/app/pair/check', { body: { code: bad } })).status, bad).toBe(bad ? 404 : 422);

    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${babcia}/app-pairing`, { token: a.token })).status).toBe(204);
    expect((await h.api('POST', '/v1/app/pair/check', { body: { code } })).status).toBe(404);
    const other = await family(h);
    expect((await h.api('POST', `/v1/me/alerts/recipients/${babcia}/app-pairing`, { token: other.token })).json.code).toBe('recipient_not_found');
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${babcia}/app-pairing`, { token: other.token })).json.code).toBe('recipient_not_found');

    const late = await newCode(h, a, babcia);
    h.clock.advance(60 * MIN + 1000);
    expect((await h.api('POST', '/v1/app/pair', { body: { code: late, device: device() } })).json.code).toBe('pairing_code_invalid');
    expect((await h.ctx.db.query(`SELECT action FROM audit_log WHERE action='alerts.pairing_code'`)).rowCount).toBe(3);
    // retencja: doba po terminie kod znika
    h.clock.advance(24 * 60 * MIN);
    await runRetention(h.ctx);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM app_pairing_codes')).rows[0].n).toBe(0);
  });
});

describe('połączenie telefonu opiekuna', () => {
  it('kod działa raz; sesja opiekuna na 365 dni; e-mail i audyt; telefon na liście konta z imieniem; najwyżej 3 telefony na odbiorcę', async () => {
    h = await createHarness();
    const a = await family(h);
    const babcia = await recipient(h, a);
    const code = await newCode(h, a, babcia);
    const install = randomUUID();
    const r = await h.api('POST', '/v1/app/pair', { body: { code, device: device('Galaxy A15 Babci', install) } });
    expect(r.status).toBe(201);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json).toMatchObject({ role: 'caregiver', accessToken: expect.stringMatching(/^gha1\./), refreshToken: expect.stringMatching(/^ghr1\./) });
    expect(Date.parse(r.json.refreshExpiresAt) - h.clock.now().getTime()).toBe(365 * 24 * 60 * MIN);
    expect((await h.api('POST', '/v1/app/pair', { body: { code, device: device() } })).json.code).toBe('pairing_code_invalid');

    const mail = (await h.ctx.db.query(`SELECT to_email, payload FROM email_outbox WHERE template='app_phone_paired'`)).rows;
    expect(mail).toEqual([{ to_email: a.email, payload: expect.objectContaining({ recipient: 'Babcia', phone: 'Galaxy A15 Babci', link: expect.stringMatching(/\/dashboard\/alerts$/) }) }]);
    expect((await h.ctx.db.query(`SELECT entity_id FROM audit_log WHERE action='customer.app_paired'`)).rows).toEqual([{ entity_id: r.json.deviceId }]);
    const list = (await h.api('GET', '/v1/me/devices', { token: a.token })).json.items;
    expect(list).toEqual([expect.objectContaining({ id: r.json.deviceId, role: 'caregiver', recipientId: babcia, recipientName: 'Babcia', label: 'Galaxy A15 Babci' })]);

    // odświeżenie przesuwa termin o kolejne 365 dni
    h.clock.advance(10 * 24 * 60 * MIN);
    const ref = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: r.json.refreshToken } });
    expect(ref.status).toBe(200);
    expect(Date.parse(ref.json.refreshExpiresAt) - h.clock.now().getTime()).toBe(365 * 24 * 60 * MIN);
    const o = { ...a, token: await h.tokenFor(a.accountId) }; // sesja przeglądarki właściciela po 10 dniach wygasła

    // ta sama instalacja połączona drugi raz: poprzednia sesja odłączona, telefon liczy się raz
    const again = await h.api('POST', '/v1/app/pair', { body: { code: await newCode(h, o, babcia), device: device('Galaxy A15 Babci', install) } });
    expect(again.status).toBe(201);
    expect((await h.api('GET', '/v1/care/me', { token: ref.json.accessToken })).json.code).toBe('session_revoked');
    await caregiver(h, o, babcia);
    // kod wydany przy dwóch telefonach, a w międzyczasie doszedł trzeci (np. równoległe połączenie): połączenie sprawdza limit jeszcze raz
    const pending = await newCode(h, o, babcia);
    await h.ctx.db.query(
      `INSERT INTO app_devices(account_id, role, recipient_id, install_id, platform, app_id, auth_method, authenticated_at, refresh_hash, refresh_expires_at, created_at, last_seen_at)
       VALUES ($1,'caregiver',$2,$3,'android','com.glucarehub.app','pairing',$4,$5,$4::timestamptz + interval '365 days',$4,$4)`,
      [o.accountId, babcia, randomUUID(), h.clock.now(), randomUUID()],
    );
    expect((await h.api('POST', '/v1/app/pair', { body: { code: pending, device: device() } })).json.code).toBe('caregiver_phone_limit');
    expect((await h.api('POST', `/v1/me/alerts/recipients/${babcia}/app-pairing`, { token: o.token })).json.code).toBe('caregiver_phone_limit');
    // inny odbiorca ma własny limit
    const dziadek = await recipient(h, o, 'Dziadek');
    expect((await h.api('POST', `/v1/me/alerts/recipients/${dziadek}/app-pairing`, { token: o.token })).status).toBe(201);
  });

  it('zakres sesji opiekuna: /v1/me* i trasy konta 403 caregiver_scope; /v1/care/* tylko dla opiekuna; wylogowanie tylko tego telefonu', async () => {
    h = await createHarness();
    const a = await family(h);
    const owner = await ownerPhone(h, a);
    const babcia = await recipient(h, a);
    const c = await caregiver(h, a, babcia);
    const as = (method: string, url: string, body?: unknown) => h!.api(method, url, { token: c.accessToken, body });

    for (const [m, url] of [['GET', '/v1/me'], ['GET', '/v1/me/glucose'], ['GET', '/v1/me/alerts'], ['GET', '/v1/me/devices'], ['DELETE', `/v1/me/devices/${owner.deviceId}`]] as const) {
      expect((await as(m, url)).json.code, `${m} ${url}`).toBe('caregiver_scope');
    }
    expect((await as('PUT', `/v1/me/alerts${a.q}`, { quiet: { enabled: false, start: '22:00', end: '07:00' } })).json.code).toBe('caregiver_scope');
    expect((await as('POST', '/v1/auth/verify-email/resend')).json.code).toBe('caregiver_scope');
    expect((await as('POST', `/v1/me/alerts/recipients/${babcia}/app-pairing`)).json.code).toBe('caregiver_scope');

    const me = await as('GET', '/v1/care/me');
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ recipient: { id: babcia, name: 'Babcia', locale: null, units: null, enabled: true }, family: expect.any(String), people: [{ subscriptionId: a.subscriptionId, subdomain: a.subdomain }] });
    const patched = await as('PATCH', '/v1/care/me', { locale: 'en', units: 'mmol' });
    expect(patched.json.recipient).toMatchObject({ locale: 'en', units: 'mmol' });
    expect((await as('PATCH', '/v1/care/me', {})).status).toBe(422);
    expect((await as('PATCH', '/v1/care/me', { name: 'Ktoś' })).status).toBe(422);
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.id === babcia)).toMatchObject({ name: 'Babcia', locale: 'en', units: 'mmol' });

    // cukier: te same odczyty co u właściciela, bez profilu terapii
    const mine = (await h.api('GET', '/v1/me/glucose', { token: a.token })).json.items[0];
    const care = (await as('GET', '/v1/care/glucose')).json.items[0];
    expect(care).toEqual({ ...mine, basal: null, events: [] });
    // alarmy: reguły i historia, bez odbiorców z kanałami i ustawień konta
    const alerts = (await as('GET', '/v1/care/alerts')).json;
    expect(Object.keys(alerts).sort()).toEqual(['history', 'items', 'recipients']);
    expect(alerts.recipients).toEqual([]);
    expect(alerts.items[0].subscriptionId).toBe(a.subscriptionId);
    expect(JSON.stringify(alerts)).not.toContain(a.email);
    expect((await as('GET', '/v1/care/shifts')).json).toEqual((await h.api('GET', '/v1/me/shifts', { token: a.token })).json);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE feature_key = 'screen_shifts'`);
    expect((await as('GET', '/v1/care/shifts')).json.code).toBe('screen_not_entitled');

    // /v1/care/* tylko dla telefonu opiekuna
    expect((await h.api('GET', '/v1/care/me', { token: owner.accessToken })).json.code).toBe('caregiver_session_required');
    expect((await h.api('GET', '/v1/care/glucose', { token: a.token })).json.code).toBe('caregiver_session_required');
    expect((await h.api('GET', '/v1/care/alerts')).status).toBe(401);

    // telefon opiekuna widzi „Ten telefon” i cukier na blokadzie jak telefon właściciela
    expect((await as('GET', '/v1/app/device')).json).toMatchObject({ id: c.deviceId, role: 'caregiver', recipientId: babcia, lastTest: null });
    expect((await as('POST', '/v1/app/device/live-token')).status).toBe(200);

    expect((await as('POST', '/v1/auth/logout')).status).toBe(204);
    expect((await as('GET', '/v1/care/me')).json.code).toBe('session_revoked');
    expect((await h.api('GET', '/v1/app/device', { token: owner.accessToken })).status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: a.token })).status).toBe(200);
  });
});

describe('alarmy na telefonie opiekuna', () => {
  it('włączenie alarmów zakłada kanał push odbiorcy; alarm dzwoni u opiekuna w jego języku; odbiór i „Zajmuję się” podpisane jego imieniem', async () => {
    h = await createHarness({ env: { PUBLIC_API_URL: 'https://api.example.test' } });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    await ownerPhone(h, a);
    const babcia = await recipient(h, a);
    const off = await caregiver(h, a, babcia);
    let view = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json;
    expect(view.recipients.find((r: any) => r.id === babcia).channels).toEqual([]);
    const c = await caregiver(h, a, babcia, { alarms: true });
    expect((await h.api('PATCH', '/v1/care/me', { token: c.accessToken, body: { locale: 'en' } })).status).toBe(200);
    view = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json;
    expect(view.recipients.find((r: any) => r.id === babcia).channels).toEqual([expect.objectContaining({ kind: 'push', enabled: true, noDevices: false })]);
    // telefon właściciela to dalej jeden telefon kanału push właściciela
    expect(view.channels.push.phones).toBe(1);

    const row = await low(h, a);
    const toBabcia = push.sent.filter((m) => m.token === 'fcm-babcia');
    expect(toBabcia.map((m) => [m.data.kind, m.data.rule, m.data.locale, m.data.dev])).toEqual([['alarm', 'low', 'en', c.deviceId]]);
    expect(push.sent.filter((m) => m.token === 'fcm-owner').map((m) => [m.data.kind, m.data.locale])).toEqual([['alarm', 'pl']]);
    // telefon bez włączonych alarmów nie dzwoni
    expect(push.sent.some((m) => m.data.dev === off.deviceId)).toBe(false);
    const ref = `app:${c.deviceId}`;
    expect((await h.ctx.db.query(`SELECT recipient_name, status FROM alert_deliveries WHERE alert_id=$1 AND provider_ref=$2`, [row.id, ref])).rows).toEqual([{ recipient_name: 'Babcia', status: 'sent' }]);
    expect((await h.api('POST', '/v1/app/receipt', { body: { token: toBabcia[0]!.data.token, device: c.deviceId } })).status).toBe(204);
    expect((await h.ctx.db.query(`SELECT status FROM alert_deliveries WHERE alert_id=$1 AND provider_ref=$2`, [row.id, ref])).rows[0].status).toBe('delivered');

    const ack = await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: c.accessToken, body: { action: 'ack' } });
    expect(ack.json).toMatchObject({ ok: true, reason: 'acked' });
    expect((await h.ctx.db.query('SELECT acked_by FROM alert_log WHERE id=$1', [row.id])).rows[0].acked_by).toBe('Babcia');
    // notka „Babcia zajmuje się” podmienia alarm na telefonie właściciela
    expect(push.sent.some((m) => m.token === 'fcm-owner' && m.data.kind === 'note' && m.data.title.includes('Babcia'))).toBe(true);
    const hist = (await h.api('GET', '/v1/care/alerts', { token: c.accessToken })).json.history.find((x: any) => x.id === String(row.id));
    expect(hist).toMatchObject({ ackedBy: 'Babcia' });
  });

  it('dyżur: opiekun z samym telefonem przejmuje alarm; test z telefonu dzwoni tylko u jego odbiorcy (bez „Masz dyżur”)', async () => {
    h = await createHarness({ env: { PUBLIC_API_URL: 'https://api.example.test' } });
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await family(h);
    const owner = await ownerPhone(h, a);
    const babcia = await recipient(h, a);
    const c = await caregiver(h, a, babcia, { alarms: true });
    expect((await h.api('PUT', '/v1/me/shifts', { token: a.token, body: { enabled: true, week: Array.from({ length: 7 }, () => ({ day: babcia, night: babcia })) } })).status).toBe(200);

    const row = await low(h, a);
    expect(row.only_recipient).toBe(babcia);
    expect(push.sent.map((m) => [m.token, m.data.kind])).toEqual([['fcm-babcia', 'alarm']]);
    expect(push.sent[0]!.data.body).toMatch(/Masz dyżur/);

    push.sent.length = 0;
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: c.accessToken })).status).toBe(202);
    await flushAlerts(h.ctx);
    expect(push.sent.map((m) => [m.token, m.data.kind])).toEqual([['fcm-babcia', 'test']]);
    expect(push.sent[0]!.data.body).not.toMatch(/dyżur/);
    expect((await h.api('GET', '/v1/app/device', { token: c.accessToken })).json.lastTest).toMatchObject({ status: 'sent' });
    // test babci nie jest „pominięty” u właściciela – nie był dla niego
    expect((await h.api('GET', '/v1/app/device', { token: owner.accessToken })).json.lastTest).toBeNull();

    push.sent.length = 0;
    h.clock.advance(MIN + 1000);
    expect((await h.api('POST', '/v1/app/device/test-alarm', { token: owner.accessToken })).status).toBe(202);
    await flushAlerts(h.ctx);
    expect(push.sent.map((m) => [m.token, m.data.kind])).toEqual([['fcm-owner', 'test']]);
    // test z panelu idzie do wszystkich (także do telefonu opiekuna) i jest ostatnim testem obu telefonów
    push.sent.length = 0;
    h.clock.advance(MIN + 1000);
    expect((await h.api('POST', '/v1/me/alerts/test', { token: a.token })).status).toBe(202);
    await flushAlerts(h.ctx);
    expect(push.sent.map((m) => m.token).sort()).toEqual(['fcm-babcia', 'fcm-owner']);
    const panelTest = (await h.ctx.db.query(`SELECT id FROM alert_log WHERE rule='test' ORDER BY id DESC LIMIT 1`)).rows[0].id;
    for (const t of [c.accessToken, owner.accessToken]) expect((await h.api('GET', '/v1/app/device', { token: t })).json.lastTest.id).toBe(String(panelTest));
  });

  it('SMS zapasowy działa dla opiekuna jak dla właściciela: SMS babci czeka na jej telefon', async () => {
    h = await createHarness({ env: CHANNELS_ENV });
    h.ctx.appPush = new FakeAppPush();
    const a = await family(h);
    const babcia = await recipient(h, a);
    expect((await h.api('POST', `/v1/me/alerts/recipients/${babcia}/channels`, { token: a.token, body: { kind: 'sms', address: '+48600300400' } })).status).toBe(201);
    await h.confirmChannels();
    await caregiver(h, a, babcia, { alarms: true });
    const row = await low(h, a);
    expect(h.sms.sent.filter((m) => m.to === '+48600300400')).toEqual([]);
    expect((await h.ctx.db.query(`SELECT status FROM alert_deliveries WHERE alert_id=$1 AND kind='sms'`, [row.id])).rows).toEqual([{ status: 'waiting' }]);
    h.clock.advance(3 * MIN);
    await setReadings(h, a.instanceId, [64, 63, 62]);
    expect(await flushSmsFallbacks(h.ctx)).toEqual({ sent: 1, skipped: 0, errors: [] });
  });

  it('usunięcie kanału push opiekuna wyłącza alarmy na jego telefonach, nie rusza przeglądarek właściciela; odłączenie w panelu i usunięcie odbiorcy kończą sesję', async () => {
    h = await createHarness({ env: { PUBLIC_API_URL: 'https://api.example.test' } });
    h.ctx.appPush = new FakeAppPush();
    const a = await family(h);
    await ownerPhone(h, a);
    await h.ctx.db.query(`INSERT INTO push_subscriptions(account_id, endpoint, p256dh, auth, created_at) VALUES ($1, 'https://push.example.test/1', 'k', 'a', now())`, [a.accountId]);
    const babcia = await recipient(h, a);
    const c = await caregiver(h, a, babcia, { alarms: true });
    const channel = (await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.id === babcia).channels[0].id as string;
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${babcia}/channels/${channel}`, { token: a.token })).status).toBe(204);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE account_id=$1', [a.accountId])).rows[0].n).toBe(1);
    expect((await h.api('GET', '/v1/app/device', { token: c.accessToken })).json).toMatchObject({ alarmsEnabled: false });
    // telefon dalej widzi cukier; „Zajmuję się” bez kanału push podpisuje wyłączony kanał (bez alarmów)
    expect((await h.api('GET', '/v1/care/glucose', { token: c.accessToken })).status).toBe(200);
    const row = await low(h, a);
    expect((await h.api('POST', `/v1/app/alerts/${row.id}/act`, { token: c.accessToken, body: { action: 'ack' } })).json.reason).toBe('acked');
    expect((await h.api('GET', '/v1/me/alerts', { token: a.token })).json.recipients.find((r: any) => r.id === babcia).channels).toEqual([expect.objectContaining({ kind: 'push', enabled: false })]);

    expect((await h.api('DELETE', `/v1/me/devices/${c.deviceId}`, { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/care/me', { token: c.accessToken })).json.code).toBe('session_revoked');
    const c2 = await caregiver(h, a, babcia);
    expect((await h.api('DELETE', `/v1/me/alerts/recipients/${babcia}`, { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/care/me', { token: c2.accessToken })).json.code).toBe('session_revoked');
    expect((await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: c2.refreshToken } })).json.code).toBe('session_revoked');
  });
});
