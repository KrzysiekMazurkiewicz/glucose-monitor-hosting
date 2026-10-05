import { describe, expect, it } from 'vitest';
import { createHttpApi as createRaw, type HttpOptions } from './http';
import { toProblem } from './problem';

/* The HTTP adapter and the region flags (backend/openapi.yaml: `Instance.regionFeatures` in GET /v1/me, 403 `feature_not_in_region` on /v1/me/aaps*). */

const createHttpApi = (o: HttpOptions = {}) => createRaw('', { readCookie: (n) => (n === 'gh_csrf' ? 'csrf-test' : undefined), storage: { removeItem: () => undefined }, ...o });
const json = (body: unknown, status = 200, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });

const instance = (id: string, regionFeatures?: Record<string, boolean>) => ({
  id, subdomain: `p-${id}`, url: `https://p-${id}.example.test`, legacyHost: null, legacyUntil: null, state: 'online', healthy: true, lastHealthAt: null, memLimitMb: 256, settings: {}, provisioning: null,
  ...(regionFeatures ? { regionFeatures } : {}),
});

describe('GET /v1/me', () => {
  it('hands regionFeatures to the screens exactly as the server sent it, per person', async () => {
    const me = {
      id: 'a', email: 'a@x.test', role: 'customer', locale: 'en', timezone: 'UTC', country: 'PL', createdAt: '2026-10-05T00:00:00Z', status: 'active', suspendedAt: null, dataDeletionAt: null,
      subscription: null, instance: instance('i2', { aaps_build: false }), instances: [{ subscription: { id: 's1' }, instance: instance('i1', { aaps_build: true }) }, { subscription: { id: 's2' }, instance: instance('i2', { aaps_build: false }) }],
      instancesUsed: 2, instancesLimit: 3,
    };
    const got = await createHttpApi({ fetchImpl: async () => json(me) }).getMe();
    expect(got.instance?.regionFeatures).toEqual({ aaps_build: false });
    expect(got.instances?.map((x) => x.instance?.regionFeatures)).toEqual([{ aaps_build: true }, { aaps_build: false }]);
  });

  it('an older backend sends no regionFeatures: the field stays absent (the screens read that as "offered")', async () => {
    const me = { id: 'a', email: 'a@x.test', role: 'customer', locale: 'en', timezone: 'UTC', country: null, createdAt: '2026-10-05T00:00:00Z', status: 'active', suspendedAt: null, dataDeletionAt: null, subscription: null, instance: instance('i1'), instances: [] };
    const got = await createHttpApi({ fetchImpl: async () => json(me) }).getMe();
    expect(got.instance?.regionFeatures).toBeUndefined();
  });
});

describe('403 feature_not_in_region', () => {
  it('reads as a problem with the code, the feature and the region (GET /v1/me/aaps names the person in the query)', async () => {
    const urls: string[] = [];
    const api = createHttpApi({
      fetchImpl: async (input) => {
        urls.push(String(input));
        return json({ type: 'https://glucarehub.com/problems/feature_not_in_region', title: 'Forbidden', status: 403, code: 'feature_not_in_region', detail: 'x', feature: 'aaps_build', region: 'us-east' }, 403, 'application/problem+json');
      },
    });
    const err = await api.getAaps('sub-1').then(() => null, (e: unknown) => e);
    expect(urls).toEqual(['/v1/me/aaps?subscriptionId=sub-1']);
    expect(toProblem(err)).toMatchObject({ status: 403, code: 'feature_not_in_region', feature: 'aaps_build', region: 'us-east' });
  });
});
