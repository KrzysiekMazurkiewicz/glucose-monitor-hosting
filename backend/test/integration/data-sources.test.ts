import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, payRecurring, placeOrder, type Harness, type OrderResult } from '../helpers/harness.js';
import { checkStaleSources } from '../../src/services/data-sources.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

async function running(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o);
  await h.queue.drain();
  return o;
}
const env = (o: OrderResult) => h.runtime.containers.get(`ns-${o.subdomain}`)!.spec.env;
const put = (o: OrderResult, body: unknown) => h.api('PUT', `/v1/me/data-source?subscriptionId=${o.subscriptionId}`, { token: o.token, body });
const linkup = { kind: 'linkup', region: 'EU', username: 'dziadek@example.com', password: 'good-password' };

describe('Data sources (Konfiguracja › Źródła danych)', () => {
  it('a new person: phone (uploader) by default, waiting for the first reading; the uploader config gives the URL and API secret', async () => {
    const o = await running();
    const list = await h.api('GET', '/v1/me/data-sources', { token: o.token });
    expect(list.status).toBe(200);
    expect(list.json.items).toHaveLength(1);
    expect(list.json.items[0]).toMatchObject({ subscriptionId: o.subscriptionId, kind: 'uploader', configured: false, health: 'waiting', hasPassword: false, running: true });
    expect(list.json.regions.linkup).toContain('EU');
    expect(list.json.regions.dexcomshare).toEqual(['us', 'ous']);
    expect(env(o).CONNECT_SOURCE).toBeUndefined();
    expect(env(o).ENABLE).not.toContain('connect');

    const up = await h.api('GET', `/v1/me/data-source/uploader?subscriptionId=${o.subscriptionId}`, { token: o.token });
    expect(up.json).toMatchObject({ url: `https://${o.subdomain}.ns.example.test`, apiSecret: 'my-very-secret-api-123' });
    expect(up.json.xdripUrl).toBe(`https://my-very-secret-api-123@${o.subdomain}.ns.example.test/api/v1/`);
    expect(up.headers['cache-control']).toBe('no-store');
    const audits = await h.ctx.db.query(`SELECT action, meta FROM audit_log WHERE action='instance.api_secret_viewed'`);
    expect(audits.rowCount).toBe(1);
    expect(JSON.stringify(audits.rows[0].meta)).not.toContain('my-very-secret');
  });

  it('LibreLinkUp: credentials checked before saving (wrong password, new terms → 422 with a code), then the container is recreated with CONNECT_* and the connect plugin', async () => {
    const o = await running();
    const bad = await put(o, { ...linkup, password: 'nope' });
    expect(bad.status).toBe(422);
    expect(bad.json.code).toBe('data_source_rejected');
    expect(bad.json.errors[0]).toMatchObject({ field: 'password', code: 'bad_credentials' });
    h.cgmCloud.results.set('terms@example.com', { ok: false, error: 'terms' });
    expect((await put(o, { ...linkup, username: 'terms@example.com' })).json.errors[0].code).toBe('terms');
    h.cgmCloud.results.set('de@example.com', { ok: false, error: 'wrong_region', region: 'DE' });
    const region = await put(o, { ...linkup, username: 'de@example.com' });
    expect(region.json).toMatchObject({ code: 'data_source_rejected', region: 'DE' });
    expect(region.json.errors[0].field).toBe('region');

    const ok = await put(o, linkup);
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ kind: 'linkup', configured: true, region: 'EU', username: linkup.username, hasPassword: true });
    expect(JSON.stringify(ok.json)).not.toContain('good-password');
    await h.queue.drain();
    expect(h.runtime.removed).toContain(`ns-${o.subdomain}.old`); // stary kontener (tymczasowa nazwa) usunięty dopiero po sondzie nowego (AUD-010)
    expect(env(o)).toMatchObject({ CONNECT_SOURCE: 'linkup', CONNECT_LINK_UP_USERNAME: linkup.username, CONNECT_LINK_UP_PASSWORD: 'good-password', CONNECT_LINK_UP_REGION: 'EU' });
    expect(env(o).ENABLE).toContain('connect');
    expect(env(o).API_SECRET).toBe('my-very-secret-api-123'); // the rest of the spec is unchanged

    const stored = (await h.ctx.db.query('SELECT password_enc FROM instance_data_sources')).rows[0].password_enc as string;
    expect(stored).not.toContain('good-password');
    const audit = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='instance.data_source_changed' ORDER BY id DESC LIMIT 1`)).rows[0].meta;
    expect(audit).toEqual({ kind: 'linkup', region: 'EU' });

    // same login, region change without retyping the password
    expect((await put(o, { kind: 'linkup', region: 'DE', username: linkup.username })).status).toBe(200);
    await h.queue.drain();
    expect(env(o).CONNECT_LINK_UP_REGION).toBe('DE');
    // another login needs the password
    expect((await put(o, { kind: 'linkup', region: 'EU', username: 'other@example.com' })).json.errors[0]).toMatchObject({ field: 'password', code: 'required' });
  });

  it('Dexcom Share and back to the phone: CONNECT_SHARE_* then no connect env at all', async () => {
    const o = await running();
    expect((await put(o, { kind: 'dexcomshare', region: 'ous', username: 'mama', password: 'good-password' })).status).toBe(200);
    await h.queue.drain();
    expect(env(o)).toMatchObject({ CONNECT_SOURCE: 'dexcomshare', CONNECT_SHARE_ACCOUNT_NAME: 'mama', CONNECT_SHARE_REGION: 'ous' });
    expect((await put(o, { kind: 'uploader' })).json).toMatchObject({ kind: 'uploader', hasPassword: false, username: null });
    await h.queue.drain();
    expect(env(o).CONNECT_SOURCE).toBeUndefined();
    expect(env(o).CONNECT_SHARE_PASSWORD).toBeUndefined();
  });

  it('"Check again": throttled to once a minute; a new Abbott terms error shows up with its code; the scheduler checks a silent source and e-mails the owner once', async () => {
    const o = await running();
    await put(o, linkup);
    await h.queue.drain();
    const check = () => h.api('POST', `/v1/me/data-source/check?subscriptionId=${o.subscriptionId}`, { token: o.token });
    expect((await check()).json.code).toBe('check_throttled');
    h.clock.advance(2 * 60_000);
    h.cgmCloud.results.set(linkup.username, { ok: false, error: 'terms' });
    const r = await check();
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ health: 'error', errorCode: 'terms' });

    // the scheduler: no reading for 20+ min, last check 30+ min ago → checked again, owner e-mailed (once per code and day)
    h.clock.set(new Date(h.clock.now().getTime() + 40 * 60_000));
    expect(await checkStaleSources(h.ctx)).toEqual({ checked: 1, errors: 1 });
    h.clock.set(new Date(h.clock.now().getTime() + 40 * 60_000));
    await checkStaleSources(h.ctx);
    const mails = await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='data_source_error'`);
    expect(mails.rowCount).toBe(1);
    expect(mails.rows[0].payload).toMatchObject({ error: 'terms', source: 'linkup', person: o.subdomain });
    expect(JSON.stringify(mails.rows[0].payload)).not.toContain('good-password');

    // accepted in the app → check again → ok, the instance restarts to pull at once
    h.cgmCloud.results.delete(linkup.username);
    h.clock.set(new Date(h.clock.now().getTime() + 2 * 60_000));
    const back = await check();
    expect(back.json.errorCode).toBeNull();
    expect(back.json.health).not.toBe('error');
  });

  it('API without internet (CGM_CHECK_FROM_API=false on QNAP): saved as "verifying", the orchestrator checks in the background (reconfigure / source.check)', async () => {
    const o = await running();
    const cloud = h.ctx.cgmCloud;
    h.ctx.cgmCloud = undefined; // the API process has no CgmCloud
    const saved = await put(o, { ...linkup, username: 'terms@example.com' });
    expect(saved.status).toBe(200); // not rejected: nobody could check yet
    expect(saved.json).toMatchObject({ kind: 'linkup', verifying: true, errorCode: null });
    h.cgmCloud.results.set('terms@example.com', { ok: false, error: 'terms' });
    h.ctx.cgmCloud = cloud; // the orchestrator does
    await h.queue.drain();
    const after = (await h.api('GET', '/v1/me/data-sources', { token: o.token })).json.items[0];
    expect(after).toMatchObject({ verifying: false, health: 'error', errorCode: 'terms' });
    expect(env(o).CONNECT_SOURCE).toBe('linkup'); // recreated anyway: the customer fixes the terms in the app, then "Check again"

    h.cgmCloud.results.delete('terms@example.com');
    h.clock.advance(2 * 60_000);
    h.ctx.cgmCloud = undefined;
    const check = await h.api('POST', `/v1/me/data-source/check?subscriptionId=${o.subscriptionId}`, { token: o.token });
    expect(check.json).toMatchObject({ verifying: true });
    expect((await h.api('POST', `/v1/me/data-source/check?subscriptionId=${o.subscriptionId}`, { token: o.token })).json.code).toBe('check_throttled');
    h.ctx.cgmCloud = cloud;
    await h.queue.drain();
    expect((await h.api('GET', '/v1/me/data-sources', { token: o.token })).json.items[0]).toMatchObject({ verifying: false, errorCode: null });
  });

  it('only the owner and only a running Nightscout; another account sees nothing', async () => {
    const o = await running();
    const other = await h.signup();
    expect((await h.api('GET', '/v1/me/data-sources', { token: other.token })).json.items).toEqual([]);
    expect((await h.api('PUT', `/v1/me/data-source?subscriptionId=${o.subscriptionId}`, { token: other.token, body: linkup })).status).toBe(404);
    expect((await h.api('GET', `/v1/me/data-source/uploader?subscriptionId=${o.subscriptionId}`, { token: other.token })).status).toBe(404);
    expect((await h.api('GET', '/v1/me/data-sources')).status).toBe(401);
  });
});
