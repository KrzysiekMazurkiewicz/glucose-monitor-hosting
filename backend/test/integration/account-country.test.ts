import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { ensureLocalServer } from '../../src/services/server-registry.js';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';

/**
 * Account country (RL2): declared at sign-up, at the first order of an account that has none, and with PUT /v1/me/country; entered by support with
 * PUT /v1/admin/clients/{subscriptionId}/country. US and CA are on the waiting list while their region is `preparing` (409 `region_not_open`).
 * Changing the country never moves a person that exists.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const signupBody = { password: 'correct horse battery', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } };
const newEmail = () => `cn-${randomUUID().slice(0, 8)}@example.test`;
const signupWith = async (extra: Record<string, unknown> = {}, email = newEmail()) => {
  const r = await h.api('POST', '/v1/signup', { body: { email, ...signupBody, ...extra } });
  if (r.status === 201) await h.confirmEmail(email); // płatność dopiero po potwierdzeniu adresu (AUD-001)
  return r;
};
const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
const countryOf = async (accountId: string) => (await h.ctx.db.query('SELECT country FROM accounts WHERE id=$1', [accountId])).rows[0].country as string | null;
const audits = async (accountId: string) => (await h.ctx.db.query(
  `SELECT actor_type, meta FROM audit_log WHERE action='account.country_changed' AND entity_id=$1 ORDER BY id`, [accountId],
)).rows as Array<{ actor_type: string; meta: Record<string, unknown> }>;
const orderBody = (extra: Record<string, unknown> = {}) => ({
  planId: 'standard-month-eur', subdomain: `cn${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' }, ...extra,
});
const order = (token: string, extra: Record<string, unknown> = {}) => h.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': randomUUID() }, body: orderBody(extra) });
const put = (token: string, country: unknown) => h.api('PUT', '/v1/me/country', { token, body: { country } });
const openUs = () => h.ctx.db.query(`UPDATE regions SET status='active' WHERE key='us-east'`);
/** the host of this deployment (HOST_ID, where checkout places people) becomes a server of `region`; only while no instance references it */
const hostIn = (region: string) => h.ctx.db.query('UPDATE servers SET data_region=$2 WHERE id=$1', [h.config.hostId, region]);
const placed = async (instanceId: string) => (await h.ctx.db.query('SELECT data_region, host_id FROM instances WHERE id=$1', [instanceId])).rows[0] as { data_region: string; host_id: string } | undefined;

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}

describe('GET /v1/country/hint', () => {
  const hint = (headers: Record<string, string>) => h.api('GET', '/v1/country/hint', { headers });

  it('answers from CF-IPCountry first, then from the region of Accept-Language, and says which one it was', async () => {
    const ip = await hint({ 'cf-ipcountry': 'pl', 'accept-language': 'de-DE' });
    expect(ip.status).toBe(200);
    expect(ip.json).toEqual({ country: 'PL', source: 'ip' });
    expect((await hint({ 'cf-ipcountry': 'XX', 'accept-language': 'de-AT,de;q=0.9' })).json).toEqual({ country: 'AT', source: 'language' });
    expect((await hint({ 'cf-ipcountry': 'T1', 'accept-language': 'en-UK' })).json).toEqual({ country: 'GB', source: 'language' });
  });

  it('has no hint without a country: Tor, unknown, a bare language, nothing at all', async () => {
    for (const headers of [{ 'cf-ipcountry': 'T1' }, { 'cf-ipcountry': 'XX', 'accept-language': 'pl' }, { 'accept-language': 'pl,en;q=0.5' }, {}] as Array<Record<string, string>>) {
      expect((await hint(headers)).json, JSON.stringify(headers)).toEqual({ country: null, source: null });
    }
  });

  it('is public, is never cached, and writes nothing', async () => {
    const before = [await n('SELECT count(*) AS n FROM accounts'), await n('SELECT count(*) AS n FROM audit_log'), await n('SELECT count(*) AS n FROM waitlist')];
    const r = await hint({ 'cf-ipcountry': 'PL' });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect([await n('SELECT count(*) AS n FROM accounts'), await n('SELECT count(*) AS n FROM audit_log'), await n('SELECT count(*) AS n FROM waitlist')]).toEqual(before);
  });

  it('does not put the address or the country in the access log, like GET /v1/plans', async () => {
    const lines: string[] = [];
    const stream = new Writable({ write(chunk, _e, cb) { lines.push(...String(chunk).split('\n').filter(Boolean)); cb(); } });
    const hl = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream: stream });
    try {
      await hl.api('GET', '/v1/country/hint', { headers: { 'cf-ipcountry': 'PL' } });
      const rec = lines.map((l) => JSON.parse(l)).find((r) => r.msg === 'request completed' && r.path === '/v1/country/hint');
      expect(rec).toBeTruthy();
      expect(rec).not.toHaveProperty('ip');
      expect(JSON.stringify(rec)).not.toMatch(/cf-ipcountry|"country"|"PL"/);
    } finally {
      await hl.close();
    }
  });
});

describe('POST /v1/signup with a country', () => {
  it('stores the declared country, normalized: pl -> PL, UK -> GB', async () => {
    for (const [sent, stored] of [['PL', 'PL'], ['pl', 'PL'], [' ua ', 'UA'], ['UK', 'GB'], ['xk', 'XK'], ['DE', 'DE']]) {
      const r = await signupWith({ country: sent });
      expect(r.status, sent).toBe(201);
      expect(await countryOf(r.json.accountId), sent).toBe(stored);
    }
  });

  it('without a country the account has none: the default region, as before', async () => {
    const r = await signupWith();
    expect(r.status).toBe(201);
    expect(await countryOf(r.json.accountId)).toBeNull();
    expect((await h.api('GET', '/v1/me', { token: r.json.session.token })).json.country).toBeNull();
  });

  it('GET /v1/me returns the country of the account, null for an administrator', async () => {
    const r = await signupWith({ country: 'CZ' });
    expect((await h.api('GET', '/v1/me', { token: r.json.session.token })).json).toMatchObject({ country: 'CZ' });
    const admin = await makeAdmin();
    const me = await h.api('GET', '/v1/me', { token: admin.token });
    expect(me.status).toBe(200);
    expect(me.json.country).toBeNull();
  });

  it('a value that is not a country is 422 validation_error on the field `country`, and no account is created', async () => {
    const before = await n('SELECT count(*) AS n FROM accounts');
    for (const country of ['ZZ', 'XX', 'T1', 'EU', 'UN', 'Poland', 'P', '', 'ß', 'ﬁ', 'uſ', 12, null, ['PL']]) {
      const r = await signupWith({ country });
      expect(r.status, String(country)).toBe(422);
      expect(r.json.code).toBe('validation_error');
      expect(r.json.errors[0]).toMatchObject({ field: 'country' });
    }
    expect(await n('SELECT count(*) AS n FROM accounts')).toBe(before);
  });

  it.each([['US', 'US'], ['CA', 'CA'], ['us', 'US'], [' ca ', 'CA']])('refuses %j while its region is preparing: 409 region_not_open, no account, no session', async (sent, country) => {
    const email = newEmail();
    const before = await n('SELECT count(*) AS n FROM accounts');
    const r = await signupWith({ country: sent }, email);
    expect(r.status).toBe(409);
    expect(r.headers['content-type']).toContain('application/problem+json');
    expect(r.json).toMatchObject({ code: 'region_not_open', status: 409, country, region: 'us-east' });
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(await n('SELECT count(*) AS n FROM accounts')).toBe(before);
    expect(await n('SELECT count(*) AS n FROM accounts WHERE lower(email)=$1', [email])).toBe(0);
    // nothing was left behind: the same e-mail signs up with a country that is open
    expect((await signupWith({ country: 'PL' }, email)).status).toBe(201);
  });

  it('the rule is the region registry: once us-east is active, a US account is created', async () => {
    await openUs();
    const r = await signupWith({ country: 'US' });
    expect(r.status).toBe(201);
    expect(await countryOf(r.json.accountId)).toBe('US');
  });

  it('a country that no region lists (Brazil, Japan) is the default region and is accepted', async () => {
    for (const country of ['BR', 'JP', 'UA']) expect((await signupWith({ country })).status, country).toBe(201);
  });
});

describe('PUT /v1/me/country: who may set the country, and when', () => {
  it('sets it on an account that has none, and audits who changed what', async () => {
    const u = await h.signup();
    const r = await put(u.token, 'pl');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ country: 'PL' });
    expect(await countryOf(u.accountId)).toBe('PL');
    expect(await audits(u.accountId)).toEqual([{ actor_type: 'customer', meta: { from: null, to: 'PL' } }]);
    expect((await h.api('GET', '/v1/me', { token: u.token })).json.country).toBe('PL');
  });

  it('the same value again is a 200 and not a change: no second audit entry', async () => {
    const u = await h.signup();
    await put(u.token, 'PL');
    expect((await put(u.token, 'pl')).json).toEqual({ country: 'PL' });
    expect(await audits(u.accountId)).toHaveLength(1);
  });

  it('a typo can be fixed before the first person exists', async () => {
    const u = await signupWith({ country: 'SK' });
    const r = await put(u.json.session.token, 'CZ');
    expect(r.status).toBe(200);
    expect(await countryOf(u.json.accountId)).toBe('CZ');
    expect(await audits(u.json.accountId)).toEqual([{ actor_type: 'customer', meta: { from: 'SK', to: 'CZ' } }]);
  });

  it('is locked once a person exists: 409 country_locked, and the country stays', async () => {
    const u = await signupWith({ country: 'PL' });
    const token = u.json.session.token as string;
    expect((await order(token)).status).toBe(201); // pending_payment already counts as a person
    const r = await put(token, 'DE');
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'country_locked', status: 409 });
    expect(r.headers['content-type']).toContain('application/problem+json');
    expect(await countryOf(u.json.accountId)).toBe('PL');
    expect((await put(token, 'PL')).status).toBe(200); // the value it already has is not a change
  });

  it('an account from before the field (no country) can set it even with people', async () => {
    const o = await placeOrder(h); // signed up without a country, then ordered
    expect(await countryOf(o.accountId)).toBeNull();
    const r = await put(o.token, 'PL');
    expect(r.status).toBe(200);
    expect(await countryOf(o.accountId)).toBe('PL');
    expect((await put(o.token, 'DE')).json.code).toBe('country_locked'); // now it has one, and a person
  });

  it.each(['failed', 'deleted'])('is open again when the only person is %s', async (status) => {
    const u = await signupWith({ country: 'PL' });
    const token = u.json.session.token as string;
    const sub = (await order(token)).json.subscriptionId as string;
    expect((await put(token, 'DE')).status).toBe(409);
    await h.ctx.db.query('UPDATE subscriptions SET status=$2 WHERE id=$1', [sub, status]);
    expect((await put(token, 'DE')).status).toBe(200);
    expect(await countryOf(u.json.accountId)).toBe('DE');
  });

  it('reads UK as GB; anything that is not a country, a missing body and an unknown field are 422', async () => {
    const u = await h.signup();
    expect((await put(u.token, 'uk')).json).toEqual({ country: 'GB' });
    for (const country of ['ZZ', 'XX', 'T1', 'EU', 'Poland', '', 'ß', 'uſ', 5, null]) {
      const r = await put(u.token, country);
      expect(r.status, String(country)).toBe(422);
      expect(r.json.errors[0]).toMatchObject({ field: 'country' });
    }
    expect((await h.api('PUT', '/v1/me/country', { token: u.token, body: {} })).status).toBe(422);
    expect((await h.api('PUT', '/v1/me/country', { token: u.token, body: { country: 'PL', region: 'us-east' } })).status).toBe(422);
    expect(await countryOf(u.accountId)).toBe('GB');
  });

  it('refuses a country whose region is not open, like sign-up does, and keeps the old one', async () => {
    const u = await signupWith({ country: 'PL' });
    const token = u.json.session.token as string;
    for (const country of ['US', 'ca']) {
      const r = await put(token, country);
      expect(r.status, country).toBe(409);
      expect(r.json).toMatchObject({ code: 'region_not_open', region: 'us-east' });
    }
    expect(await countryOf(u.json.accountId)).toBe('PL');
    expect(await audits(u.json.accountId)).toEqual([]);
    await openUs();
    expect((await put(token, 'US')).status).toBe(200);
  });

  it('needs a customer session: 401 without one, 403 for an administrator', async () => {
    expect((await h.api('PUT', '/v1/me/country', { body: { country: 'PL' } })).status).toBe(401);
    const admin = await makeAdmin();
    const r = await put(admin.token, 'PL');
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('forbidden');
  });
});

describe('POST /v1/checkout and the country of the account', () => {
  it('an account without a country gets the one in the order, with an audit entry', async () => {
    const u = await h.signup();
    const r = await order(u.token, { country: 'cz' });
    expect(r.status).toBe(201);
    expect(await countryOf(u.accountId)).toBe('CZ');
    expect(await audits(u.accountId)).toEqual([{ actor_type: 'customer', meta: { from: null, to: 'CZ', via: 'checkout' } }]);
    expect((await h.api('GET', '/v1/me', { token: u.token })).json.country).toBe('CZ');
  });

  it('an account that has a country ignores the one in the order, even one that would be refused', async () => {
    const u = await signupWith({ country: 'PL' });
    const token = u.json.session.token as string;
    expect((await order(token, { country: 'DE' })).status).toBe(201);
    expect(await countryOf(u.json.accountId)).toBe('PL');
    expect(await audits(u.json.accountId)).toEqual([]);
    // the order is judged by the country of the account, not by the one in its body
    const other = await signupWith({ country: 'CZ' });
    expect((await order(other.json.session.token as string, { country: 'US' })).status).toBe(201);
    expect(await countryOf(other.json.accountId)).toBe('CZ');
  });

  it('an order without a country leaves the account as it was: no country, the default region', async () => {
    const u = await h.signup();
    const r = await order(u.token);
    expect(r.status).toBe(201);
    expect(await countryOf(u.accountId)).toBeNull();
    expect((await h.ctx.db.query('SELECT data_region FROM instances WHERE id=$1', [r.json.instanceId])).rows[0].data_region).toBe('eu-central');
  });

  it('a country in the order that is not a country is 422 and creates nothing', async () => {
    const u = await h.signup();
    const r = await order(u.token, { country: 'ZZ' });
    expect(r.status).toBe(422);
    expect(r.json.errors[0]).toMatchObject({ field: 'country' });
    expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [u.accountId])).toBe(0);
  });

  it('US and CA in the order: 409 region_not_open before anything is written, the country is not saved, the key can be used again', async () => {
    const u = await h.signup();
    const key = randomUUID();
    const body = orderBody({ country: 'US' });
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'region_not_open', country: 'US', region: 'us-east' });
    expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [u.accountId])).toBe(0);
    expect(await n('SELECT count(*) AS n FROM instances WHERE account_id=$1', [u.accountId])).toBe(0);
    expect(await n('SELECT count(*) AS n FROM idempotency_keys WHERE account_id=$1', [u.accountId])).toBe(0);
    expect(await countryOf(u.accountId)).toBeNull();
    expect(await audits(u.accountId)).toEqual([]);
    // the region opens, but this deployment has no server in it (its host is in eu-central): still 409, still nothing written
    await openUs();
    const noServer = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body });
    expect(noServer.status).toBe(409);
    expect(noServer.json).toMatchObject({ code: 'region_not_open', country: 'US', region: 'us-east' });
    expect(await n('SELECT count(*) AS n FROM instances WHERE account_id=$1', [u.accountId])).toBe(0);
    expect(await countryOf(u.accountId)).toBeNull();
    // with a server of the region here the same request goes through, the country is saved and the person is in us-east
    await hostIn('us-east');
    const again = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body });
    expect(again.status).toBe(201);
    expect(await countryOf(u.accountId)).toBe('US');
    expect(await placed(again.json.instanceId)).toEqual({ data_region: 'us-east', host_id: h.config.hostId });
  });

  it('an account whose country is a closed region (entered by support) cannot order, and can once the region opens with a server here', async () => {
    const u = await h.signup();
    await h.ctx.db.query(`UPDATE accounts SET country='CA' WHERE id=$1`, [u.accountId]);
    const r = await order(u.token);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'region_not_open', country: 'CA' });
    expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [u.accountId])).toBe(0);
    await openUs();
    expect((await order(u.token)).json).toMatchObject({ code: 'region_not_open', country: 'CA', region: 'us-east' });
    await hostIn('us-east');
    const ok = await order(u.token);
    expect(ok.status).toBe(201);
    expect((await placed(ok.json.instanceId))?.data_region).toBe('us-east');
  });

  it('a refused order does not touch the people the account already has', async () => {
    const o = await placeOrder(h);
    const before = (await h.ctx.db.query('SELECT status, host_id, data_region, settings FROM instances WHERE id=$1', [o.instanceId])).rows[0];
    const r = await order(o.token, { country: 'US' });
    expect(r.status).toBe(409);
    expect((await h.ctx.db.query('SELECT status, host_id, data_region, settings FROM instances WHERE id=$1', [o.instanceId])).rows[0]).toEqual(before);
    expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [o.accountId])).toBe(1);
  });

  it('free plan: the country is handled the same way', async () => {
    const u = await h.signup();
    const r = await order(u.token, { planId: 'trial-14d', apiSecret: 'free-secret-1234567', country: 'SK' });
    expect(r.status).toBe(202);
    expect(await countryOf(u.accountId)).toBe('SK');
  });
});

describe('POST /v1/checkout: the data region of the new person', () => {
  it('is the home region of the country, written on the instance, on the host of this deployment', async () => {
    for (const country of ['PL', 'UA', undefined]) {
      const u = await signupWith(country ? { country } : {});
      const r = await order(u.json.session.token as string);
      expect(r.status, String(country)).toBe(201);
      expect(await placed(r.json.instanceId), String(country)).toEqual({ data_region: 'eu-central', host_id: h.config.hostId });
    }
  });

  it('a region without a server here is 409 region_not_open before anything is written (the country only when the account has one), with a warning in the log', async () => {
    const warn = vi.spyOn(h.ctx.log, 'warn');
    await openUs();
    await hostIn('us-east'); // this deployment now serves us-east only: nobody from eu-central can be placed here
    const us = await signupWith({ country: 'US' });
    expect((await order(us.json.session.token as string)).status).toBe(201);
    const pl = await signupWith({ country: 'PL' });
    const refused = await order(pl.json.session.token as string);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: 'region_not_open', country: 'PL', region: 'eu-central' });
    expect(warn).toHaveBeenCalledWith({ hostId: h.config.hostId, hostRegion: 'us-east', region: 'eu-central' }, expect.stringMatching(/not a server of the region/));
    const none = await h.signup();
    const noCountry = await order(none.token);
    expect(noCountry.status).toBe(409);
    expect(noCountry.json).toMatchObject({ code: 'region_not_open', region: 'eu-central' });
    expect(noCountry.json).not.toHaveProperty('country');
    for (const accountId of [pl.json.accountId, none.accountId]) {
      expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [accountId])).toBe(0);
      expect(await n('SELECT count(*) AS n FROM instances WHERE account_id=$1', [accountId])).toBe(0);
    }
    expect(await countryOf(none.accountId)).toBeNull();
  });

  it('a host missing from the registry (an API that could not register it) is 409, not 500; the same key goes through once the host is registered', async () => {
    await h.ctx.db.query('DELETE FROM servers');
    const u = await h.signup();
    const key = randomUUID();
    const body = orderBody();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'region_not_open', region: 'eu-central' });
    expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [u.accountId])).toBe(0);
    await ensureLocalServer(h.ctx);
    const again = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': key }, body });
    expect(again.status).toBe(201);
    expect(await placed(again.json.instanceId)).toEqual({ data_region: 'eu-central', host_id: h.config.hostId });
  });

  it('a change of the host region while an order is being written waits for the order: the order lands in eu-central, the change then fails on the foreign key', async () => {
    // hold the order between the region check and the instance row, then try to move the host to another region
    await h.ctx.db.query(`CREATE FUNCTION slow_instance_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.5); RETURN NEW; END $$`);
    await h.ctx.db.query('CREATE TRIGGER slow_instance_insert BEFORE INSERT ON instances FOR EACH ROW EXECUTE FUNCTION slow_instance_insert()');
    const u = await h.signup();
    const ordering = order(u.token);
    const sleeping = async () => Number((await h.ctx.db.query(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'`)).rows[0].n);
    for (let i = 0; i < 500 && (await sleeping()) === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(await sleeping()).toBe(1);
    const move = hostIn('us-east').then(() => 'moved', (e: { code?: string }) => e.code);
    const r = await ordering;
    expect(r.status).toBe(201);
    expect(await move).toBe('23503'); // the new instance holds the host in eu-central
    expect(await placed(r.json.instanceId)).toEqual({ data_region: 'eu-central', host_id: h.config.hostId });
  });

  it('a foreign-key error on the region of the instance is 409 region_not_open, not 500, and nothing is written', async () => {
    // the registry changing under the order in a way the lock cannot hold (here: the row points at a host that is not registered)
    await h.ctx.db.query(`CREATE FUNCTION ghost_host() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.host_id := 'ghost-host'; RETURN NEW; END $$`);
    await h.ctx.db.query('CREATE TRIGGER ghost_host BEFORE INSERT ON instances FOR EACH ROW EXECUTE FUNCTION ghost_host()');
    const u = await signupWith({ country: 'CZ' });
    const r = await order(u.json.session.token as string);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'region_not_open', country: 'CZ', region: 'eu-central' });
    expect(await n('SELECT count(*) AS n FROM subscriptions WHERE account_id=$1', [u.json.accountId])).toBe(0);
  });
});

describe('PUT /v1/admin/clients/{subscriptionId}/country', () => {
  it('support sets the country at any time, also when people exist and the owner is locked out', async () => {
    const u = await signupWith({ country: 'PL' });
    const token = u.json.session.token as string;
    const sub = (await order(token)).json.subscriptionId as string;
    expect((await put(token, 'DE')).json.code).toBe('country_locked');
    const admin = await makeAdmin();
    const r = await h.api('PUT', `/v1/admin/clients/${sub}/country`, { token: admin.token, body: { country: 'de' } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ country: 'DE' });
    expect(await countryOf(u.json.accountId)).toBe('DE');
    expect(await audits(u.json.accountId)).toEqual([{ actor_type: 'admin', meta: { from: 'PL', to: 'DE' } }]);
    expect((await h.ctx.db.query(`SELECT actor_id FROM audit_log WHERE action='account.country_changed' AND entity_id=$1`, [u.json.accountId])).rows[0].actor_id).toBe(admin.id);
    expect((await h.api('GET', '/v1/me', { token })).json.country).toBe('DE');
  });

  it('the change shows in the admin log, the account list and the client drawer', async () => {
    const o = await placeOrder(h);
    const admin = await makeAdmin();
    await h.api('PUT', `/v1/admin/clients/${o.subscriptionId}/country`, { token: admin.token, body: { country: 'CZ' } });
    const logs = (await h.api('GET', '/v1/admin/logs?who=admin', { token: admin.token })).json as Array<{ text: string }>;
    expect(logs.map((l) => l.text)).toContain('Changed the account country');
    const items = (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items as Array<{ id: string; country: string | null }>;
    expect(items.find((i) => i.id === o.accountId)?.country).toBe('CZ');
    expect(items.find((i) => i.id === admin.id)).toBeUndefined(); // customers only
    expect((await h.api('GET', `/v1/admin/clients/${o.subscriptionId}`, { token: admin.token })).json.country).toBe('CZ');
  });

  it('an account without a country shows null in the list and in the drawer', async () => {
    const o = await placeOrder(h);
    const admin = await makeAdmin();
    const items = (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items as Array<{ id: string; country: string | null }>;
    expect(items.find((i) => i.id === o.accountId)?.country).toBeNull();
    expect((await h.api('GET', `/v1/admin/clients/${o.subscriptionId}`, { token: admin.token })).json.country).toBeNull();
  });

  it('the same value again is a 200 without an audit entry; support may enter a closed-region country', async () => {
    const o = await placeOrder(h);
    const admin = await makeAdmin();
    const url = `/v1/admin/clients/${o.subscriptionId}/country`;
    expect((await h.api('PUT', url, { token: admin.token, body: { country: 'US' } })).json).toEqual({ country: 'US' });
    expect((await h.api('PUT', url, { token: admin.token, body: { country: 'us' } })).json).toEqual({ country: 'US' });
    expect(await audits(o.accountId)).toHaveLength(1);
    expect(await countryOf(o.accountId)).toBe('US');
  });

  it('404 for a subscription that does not exist, 422 for a bad id, a bad country or a missing body', async () => {
    const o = await placeOrder(h);
    const admin = await makeAdmin();
    const call = (path: string, body: unknown) => h.api('PUT', path, { token: admin.token, body });
    expect((await call(`/v1/admin/clients/${randomUUID()}/country`, { country: 'PL' })).json.code).toBe('subscription_not_found');
    expect((await call('/v1/admin/clients/not-a-uuid/country', { country: 'PL' })).status).toBe(422);
    for (const body of [{ country: 'ZZ' }, { country: '' }, {}, { country: 'PL', extra: 1 }]) {
      const r = await call(`/v1/admin/clients/${o.subscriptionId}/country`, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
    expect(await countryOf(o.accountId)).toBeNull();
  });

  it('only an administrator with 2FA: a customer gets 403 admin_2fa_required, an anonymous caller 401', async () => {
    const o = await placeOrder(h);
    const url = `/v1/admin/clients/${o.subscriptionId}/country`;
    const r = await h.api('PUT', url, { token: o.token, body: { country: 'PL' } });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('admin_2fa_required');
    expect((await h.api('PUT', url, { body: { country: 'PL' } })).status).toBe(401);
    expect(await countryOf(o.accountId)).toBeNull();
  });
});

describe('a new country never moves a person that exists', () => {
  it('region, host, settings and status stay the same when support changes the country, also to a closed region', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    const snapshot = async () => (await h.ctx.db.query('SELECT status, host_id, data_region, settings, container_id, subdomain FROM instances WHERE id=$1', [o.instanceId])).rows[0];
    const before = await snapshot();
    expect(before).toMatchObject({ status: 'running', data_region: 'eu-central' });
    const admin = await makeAdmin();
    for (const country of ['PL', 'DE', 'US', 'CA']) {
      expect((await h.api('PUT', `/v1/admin/clients/${o.subscriptionId}/country`, { token: admin.token, body: { country } })).status, country).toBe(200);
      expect(await snapshot(), country).toEqual(before);
    }
    const me = (await h.api('GET', '/v1/me', { token: o.token })).json;
    expect(me).toMatchObject({ country: 'CA', status: 'active', instance: { state: 'online' } });
  });

  it('a person ordered with a country keeps working when the owner later reaches support and the country changes', async () => {
    const u = await signupWith({ country: 'UA' });
    const token = u.json.session.token as string;
    const o = (await order(token)).json;
    const admin = await makeAdmin();
    await h.api('PUT', `/v1/admin/clients/${o.subscriptionId}/country`, { token: admin.token, body: { country: 'PL' } });
    expect((await h.ctx.db.query('SELECT data_region, host_id FROM instances WHERE id=$1', [o.instanceId])).rows[0]).toEqual({ data_region: 'eu-central', host_id: h.config.hostId });
  });
});

describe('POST /v1/waitlist with a country (demand per country before a region opens)', () => {
  const join = (extra: Record<string, unknown> = {}, email = newEmail()) => h.api('POST', '/v1/waitlist', { body: { email, locale: 'en', consent: true, ...extra } });
  const rowOf = async (email: string) => (await h.ctx.db.query('SELECT country FROM waitlist WHERE lower(email)=lower($1)', [email])).rows[0] as { country: string | null } | undefined;

  it('records the country, normalized', async () => {
    for (const [sent, stored] of [['US', 'US'], ['ca', 'CA'], ['UK', 'GB']]) {
      const email = newEmail();
      const r = await join({ country: sent }, email);
      expect(r.status, sent).toBe(202);
      expect(r.json.position).toBeGreaterThanOrEqual(1);
      expect((await rowOf(email))?.country, sent).toBe(stored);
    }
  });

  it('without a country the entry has none, as before', async () => {
    const email = newEmail();
    expect((await join({}, email)).status).toBe(202);
    expect((await rowOf(email))?.country).toBeNull();
  });

  it('an entry without a country gets one from a later request with the same e-mail; a country already there stays', async () => {
    const email = newEmail();
    const first = await join({}, email);
    const filled = await join({ country: 'us' }, email.toUpperCase());
    expect(filled.status).toBe(202);
    expect(filled.json.position).toBe(first.json.position);
    expect((await rowOf(email))?.country).toBe('US');
    await join({ country: 'CA' }, email);
    expect((await rowOf(email))?.country).toBe('US');
    expect(await n('SELECT count(*) AS n FROM waitlist WHERE lower(email)=$1', [email])).toBe(1);
  });

  it('a value that is not a country is 422 and nothing is recorded', async () => {
    const email = newEmail();
    for (const country of ['ZZ', 'XX', '', 3]) {
      const r = await join({ country }, email);
      expect(r.status, String(country)).toBe(422);
      expect(r.json.errors[0]).toMatchObject({ field: 'country' });
    }
    expect(await rowOf(email)).toBeUndefined();
  });

  it('the list takes people from a closed region and from a country that is open alike (the country is the demand signal, not a gate)', async () => {
    expect((await join({ country: 'US' })).status).toBe(202);
    expect((await join({ country: 'PL' })).status).toBe(202);
  });
});

describe('erasing the account clears the country', () => {
  it('an account without people is anonymised at once: country, e-mail and the waitlist entry are gone', async () => {
    const email = newEmail();
    const u = await signupWith({ country: 'PL' }, email);
    await h.api('POST', '/v1/waitlist', { body: { email, locale: 'en', consent: true, country: 'PL' } });
    expect(await n('SELECT count(*) AS n FROM waitlist WHERE lower(email)=$1', [email])).toBe(1);
    const r = await h.api('DELETE', '/v1/me', { token: u.json.session.token, body: { confirm: 'DELETE' } });
    expect(r.status).toBe(202);
    const acc = (await h.ctx.db.query('SELECT email, country, deleted_at FROM accounts WHERE id=$1', [u.json.accountId])).rows[0];
    expect(acc.country).toBeNull();
    expect(acc.email).toMatch(/^deleted\+/);
    expect(acc.deleted_at).not.toBeNull();
    expect(await n('SELECT count(*) AS n FROM waitlist WHERE lower(email)=$1', [email])).toBe(0);
  });

  it('an account with a person is anonymised when the last person is purged: the country goes with it', async () => {
    const u = await signupWith({ country: 'DE' });
    const token = u.json.session.token as string;
    await order(token);
    expect(await countryOf(u.json.accountId)).toBe('DE');
    expect((await h.api('DELETE', '/v1/me', { token, body: { confirm: 'DELETE' } })).status).toBe(202);
    await h.queue.drain();
    h.clock.advance(72 * 3600_000);
    expect((await runSchedulerTick(h.ctx)).purged).toBe(1);
    const acc = (await h.ctx.db.query('SELECT email, country FROM accounts WHERE id=$1', [u.json.accountId])).rows[0];
    expect(acc.email).toMatch(/^deleted\+/);
    expect(acc.country).toBeNull();
  });
});

describe('the contract documents it', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));

  it('declares the three routes, the codes and the field everywhere it appears', () => {
    expect(Object.keys(spec.paths['/v1/country/hint'])).toEqual(['get']);
    expect(Object.keys(spec.paths['/v1/me/country'])).toEqual(['put']);
    expect(Object.keys(spec.paths['/v1/admin/clients/{subscriptionId}/country'])).toEqual(['put']);
    const code: string = spec.components.schemas.Problem.properties.code.description;
    expect(code).toContain('region_not_open');
    expect(code).toContain('country_locked');
    expect(spec.components.schemas.Problem.properties.country).toBeDefined();
    expect(spec.components.schemas.Problem.properties.region).toBeDefined();
    expect(spec.components.schemas.Me.required).toContain('country');
    expect(spec.components.schemas.AdminClient.required).toContain('country');
    for (const s of ['SignupRequest', 'CheckoutRequest', 'WaitlistRequest']) expect(spec.components.schemas[s].properties.country, s).toBeDefined();
    expect(spec.components.schemas.AdminAccount.properties.country).toBeDefined();
  });

  it('no longer says that the country is not stored (the declared country of the account is)', () => {
    const plans: string = spec.paths['/v1/plans'].get.description;
    expect(plans).not.toMatch(/Kraj i adres IP nie są zapisywane/);
    expect(plans).toMatch(/CF-IPCountry/);
    expect(plans).toMatch(/deklaracji użytkownika/);
  });
});
