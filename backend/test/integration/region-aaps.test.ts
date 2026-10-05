/*
 * RL3: the AAPS flag per region. A person whose data region does not offer `aaps_build` cannot use AAPS: 403 `feature_not_in_region` on every route
 * of `/v1/me/aaps*`, and `GET /v1/me` says so in `instance.regionFeatures` (the screen is not shown at all). Today every person lives in
 * eu-central, so the gate is passive; the tests move a person to a region without the flag.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { REGION_FEATURES } from '../../src/domain/region-rules.js';
import { PW, addUser, createKey, freeOrder, freshKeystore, refreshToken, setup, uploadKeyReq, type AapsFixture } from '../helpers/aaps.js';
import type { Harness } from '../helpers/harness.js';
import { registerHost } from '../helpers/servers.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

const GATED = 'feature_not_in_region';
type Res = { status: number; json: any; headers: Record<string, any> };
const gated = (r: Res) => r.status === 403 && r.json?.code === GATED;
/** routes that act for the default person (the newest one) when the request names nobody */
const DEFAULT_PERSON = ['GET /v1/me/aaps', 'GET /v1/me/aaps/builds', 'DELETE /v1/me/aaps/files'];

/** puts the instance of a person in `region`: the registry gets the region (when it has none) and a server there (the composite foreign key needs it) */
async function moveToRegion(h: Harness, subscriptionId: string, region: string) {
  await h.ctx.db.query(`INSERT INTO regions (key, name, status) VALUES ($1, $1, 'active') ON CONFLICT (key) DO NOTHING`, [region]);
  await registerHost(h.ctx.db, `host-${region}`, { region });
  await h.ctx.db.query('UPDATE instances SET host_id=$2, data_region=$3 WHERE subscription_id=$1', [subscriptionId, `host-${region}`, region]);
}

/** a fixture with two people on one account (the second is the newest, so it is the default person); `a` is the first */
async function twoPeople() {
  const a = await setup();
  await refreshToken(a);
  // the harness clock is frozen and `created_at` comes from it: without this step both subscriptions would have the same `created_at` and the default
  // person (the newest, `ORDER BY created_at DESC, id DESC`) would be decided by a random id, so the second person must be strictly newer
  a.h.clock.advance(60_000);
  const subB = await freeOrder(a.h, a.token);
  const keyB = await createKey(a.h, a.token, subB, 'Key of B');
  return { a, subA: a.subscriptionId, subB, keyB: keyB.id };
}

const routesOf = (h: Harness) => h.app.routeTable.filter((r) => r.url.startsWith('/v1/me/aaps'));
const filled = (url: string) => url.replace(/:[A-Za-z]+/g, () => randomUUID());

let keystore: Promise<{ p12: Buffer }> | undefined;
const p12 = () => (keystore ??= freshKeystore(PW));

/**
 * One request to a route of the group. `person` is named in the query of every route, and in the JSON body of the two POST routes that read it
 * there (`bodyOnly`: only there); the upload names it in its multipart fields, where only the service can read it.
 */
async function call(x: AapsFixture, route: { method: string; url: string }, person?: string, bodyOnly = false): Promise<Res> {
  if (route.url === '/v1/me/aaps/keys/upload') {
    return uploadKeyReq(x, { subscriptionId: person ?? randomUUID(), name: 'Uploaded', password: PW }, { name: 'a.p12', data: (await p12()).p12 });
  }
  const jsonRoute = route.method === 'POST' && (route.url === '/v1/me/aaps/builds' || route.url === '/v1/me/aaps/keys');
  const sub = person ? { subscriptionId: person } : {};
  const body = route.url === '/v1/me/aaps/builds'
    ? { ...sub, version: '3.4.2.0', variant: 'full', android: '12+', keyId: randomUUID(), consents: { version: '2026-10', accepted: [true, true, true] }, notify: false }
    : route.url === '/v1/me/aaps/keys' && jsonRoute ? { ...sub, name: 'Created', password: PW } : undefined;
  const query = person && !(bodyOnly && jsonRoute) ? `?subscriptionId=${person}` : '';
  return x.h.api(route.method, `${filled(route.url)}${query}`, { token: x.token, body, headers: route.url === '/v1/me/aaps/builds' ? { 'idempotency-key': randomUUID() } : {} });
}

const count = async (h: Harness, table: 'aaps_keys' | 'aaps_builds', subscriptionId: string) =>
  Number((await h.ctx.db.query(`SELECT count(*) AS n FROM ${table} WHERE subscription_id=$1`, [subscriptionId])).rows[0].n);

describe('the AAPS region gate', () => {
  it('walks the route table: the group has its 15 routes (a new route is gated too, it joins the loop below)', async () => {
    f = await setup();
    const routes = routesOf(f.h);
    expect(routes.length).toBeGreaterThanOrEqual(15);
    expect(routes.some((r) => r.url === '/v1/me/aaps/keys/upload'), 'the multipart route is part of the walk').toBe(true);
    expect(routes.some((r) => r.url === '/v1/me/aaps/builds' && r.method === 'POST')).toBe(true);
  });

  it('eu-central (today every person): no route is gated, and GET /v1/me says regionFeatures.aaps_build is true', async () => {
    f = await setup();
    for (const route of routesOf(f.h)) {
      for (const person of [undefined, f.subscriptionId]) {
        const r = await call(f, route, person);
        expect(gated(r), `${route.method} ${route.url} person=${person ?? '-'} -> ${r.status} ${r.json?.code}`).toBe(false);
      }
    }
    expect((await f.h.api('GET', '/v1/me/aaps', { token: f.token })).status).toBe(200);
    const me = await f.h.api('GET', '/v1/me', { token: f.token });
    expect(me.json.instance.regionFeatures).toEqual({ aaps_build: true });
    expect(me.json.instances.map((i: any) => i.instance.regionFeatures)).toEqual([{ aaps_build: true }]);
  });

  it('a person in a region without the flag gets 403 feature_not_in_region on every route of the group, whoever the request names; nothing is created', async () => {
    f = await setup();
    await moveToRegion(f.h, f.subscriptionId, 'us-east');
    const keysBefore = await count(f.h, 'aaps_keys', f.subscriptionId);
    const buildsBefore = await count(f.h, 'aaps_builds', f.subscriptionId);
    const routes = routesOf(f.h);
    expect(routes.length).toBeGreaterThanOrEqual(15);
    for (const route of routes) {
      for (const [label, person, bodyOnly] of [['nobody named', undefined, false], ['person in the query', f.subscriptionId, false], ['person in the body', f.subscriptionId, true]] as const) {
        const r = await call(f, route, person, bodyOnly);
        const at = `${route.method} ${route.url} (${label}) -> ${r.status} ${r.json?.code}`;
        expect(r.status, at).toBe(403);
        expect(r.json.code, at).toBe(GATED);
        expect(r.json, at).toMatchObject({ status: 403, feature: 'aaps_build', region: 'us-east' });
        expect(r.headers['content-type'], at).toContain('application/problem+json');
      }
    }
    expect(await count(f.h, 'aaps_keys', f.subscriptionId)).toBe(keysBefore);
    expect(await count(f.h, 'aaps_builds', f.subscriptionId)).toBe(buildsBefore);
    const me = await f.h.api('GET', '/v1/me', { token: f.token });
    expect(me.json.instance.regionFeatures).toEqual({ aaps_build: false });
  });

  it('fails closed: a region the code has no entry for has no AAPS either', async () => {
    f = await setup();
    expect(Object.keys(REGION_FEATURES)).not.toContain('test-region');
    await moveToRegion(f.h, f.subscriptionId, 'test-region');
    const r = await f.h.api('GET', '/v1/me/aaps', { token: f.token });
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ code: GATED, feature: 'aaps_build', region: 'test-region' });
    expect((await f.h.api('GET', '/v1/me', { token: f.token })).json.instance.regionFeatures).toEqual({ aaps_build: false });
  });

  it('an account with two people: the named person decides; without one the route gate needs a single person in a region with the flag', async () => {
    const t = await twoPeople();
    f = t.a;
    await moveToRegion(t.a.h, t.subB, 'us-east');
    for (const route of routesOf(t.a.h)) {
      const at = `${route.method} ${route.url}`;
      // person B (us-east): gated on every route, in the query and in the body
      for (const bodyOnly of [false, true]) {
        const r = await call(t.a, route, t.subB, bodyOnly);
        expect(gated(r), `B ${at} bodyOnly=${bodyOnly} -> ${r.status} ${r.json?.code}`).toBe(true);
        expect(r.json.region).toBe('us-east');
      }
      // person A (eu-central): open
      const own = await call(t.a, route, t.subA);
      expect(gated(own), `A ${at} -> ${own.status} ${own.json?.code}`).toBe(false);
      // nobody named: A has the flag, so the route gate lets the request in; the three routes that then act for the default person (the newest, B)
      // are closed by the service, the others never pick a person themselves
      const anon = await call(t.a, route);
      expect(gated(anon), `nobody ${at} -> ${anon.status} ${anon.json?.code}`).toBe(DEFAULT_PERSON.includes(at));
    }
    const me = await t.a.h.api('GET', '/v1/me', { token: t.a.token });
    expect(me.json.instances.map((i: any) => i.instance.regionFeatures)).toEqual([{ aaps_build: true }, { aaps_build: false }]);
    expect(me.json.instance.regionFeatures, 'the newest person is B').toEqual({ aaps_build: false });
  });

  it('the service closes what the route gate cannot see: the default person and the multipart fields', async () => {
    const t = await twoPeople();
    f = t.a;
    await moveToRegion(t.a.h, t.subB, 'us-east');
    // nobody named: GET /v1/me/aaps answers for the newest person, B, who is in us-east
    const state = await t.a.h.api('GET', '/v1/me/aaps', { token: t.a.token });
    expect(gated(state), `${state.status} ${state.json?.code}`).toBe(true);
    expect(state.json.region).toBe('us-east');
    // the upload names B in a multipart field: the route gate lets the account through (A has the flag), the service refuses before it stores anything
    const keysBefore = await count(t.a.h, 'aaps_keys', t.subB);
    const upload = await call(t.a, { method: 'POST', url: '/v1/me/aaps/keys/upload' }, t.subB);
    expect(gated(upload), `${upload.status} ${upload.json?.code}`).toBe(true);
    expect(await count(t.a.h, 'aaps_keys', t.subB)).toBe(keysBefore);
    // the same upload for A is accepted
    const own = await call(t.a, { method: 'POST', url: '/v1/me/aaps/keys/upload' }, t.subA);
    expect(own.status).toBe(201);
    // the other way round: A in us-east, B (the newest, the default person) in eu-central
    await moveToRegion(t.a.h, t.subB, 'eu-central');
    await moveToRegion(t.a.h, t.subA, 'us-east');
    expect((await t.a.h.api('GET', '/v1/me/aaps', { token: t.a.token })).status).toBe(200);
    expect(gated(await t.a.h.api('GET', `/v1/me/aaps?subscriptionId=${t.subA}`, { token: t.a.token }))).toBe(true);
  });

  it('a subscription that is not on the account decides nothing: 404 as ever, never 403', async () => {
    f = await setup();
    const other = await addUser(f.h);
    await moveToRegion(f.h, f.subscriptionId, 'us-east');
    const r = await f.h.api('GET', `/v1/me/aaps?subscriptionId=${other.subscriptionId}`, { token: f.token });
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('subscription_not_found');
    // and the other account, in eu-central, is not touched by the first one's region
    expect((await f.h.api('GET', '/v1/me/aaps', { token: other.token })).status).toBe(200);
  });

  it('an account without people has nothing to gate: the answers are the ones it always got', async () => {
    f = await setup();
    const u = await f.h.signup();
    const builder = await f.h.api('GET', '/v1/me/aaps/builder', { token: u.token });
    expect(builder.status).toBe(200);
    const state = await f.h.api('GET', '/v1/me/aaps', { token: u.token });
    expect(state.status).toBe(404);
    expect(state.json.code).toBe('subscription_not_found');
  });

  it('the one-time download link is not behind the gate (it has no session and no region)', async () => {
    f = await setup();
    await moveToRegion(f.h, f.subscriptionId, 'us-east');
    const r = await f.h.api('GET', `/v1/aaps/downloads/${randomUUID()}`);
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('download_expired');
  });

  it('every region of the registry has an explicit entry in the code (a region added to the database without one would have no AAPS)', async () => {
    f = await setup();
    const keys = (await f.h.ctx.db.query('SELECT key FROM regions ORDER BY key')).rows.map((r) => r.key as string);
    expect(keys).toEqual(expect.arrayContaining(['eu-central', 'us-east']));
    for (const key of keys) expect(Object.keys(REGION_FEATURES), `region ${key}`).toContain(key);
  });
});
