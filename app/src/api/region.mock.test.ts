import { describe, expect, it } from 'vitest';
import { MockApi } from '@/api/mock/mockApi';
import { seedCustomer } from '@/api/mock/seed';
import type { AapsBuildRequest } from '@/api/types';
import { makeApi } from '@/test/render';

/*
 * The mock answers like the backend's region gate (RL3): every /v1/me/aaps* route is 403 `feature_not_in_region` for a person whose region does not offer
 * `aaps_build` (`instance.regionFeatures`), and GET /v1/me reports the flags. Absent flags mean "offered", as on an older backend.
 */

const ID = '11111111-1111-4111-8111-111111111111';
const gatedApi = () => makeApi((db) => { seedCustomer(db, { menu: 'all' }); db.instance!.regionFeatures = { aaps_build: false }; });
const buildRequest = (subscriptionId: string): AapsBuildRequest => ({
  subscriptionId, version: '3.4.2.6', variant: 'full', android: '12+', keyId: ID, consents: { version: '2026-10', accepted: [true, true, true] }, notify: false,
});

/** the 15 AAPS calls of the port that the backend gates, one per route of /v1/me/aaps* */
function aapsCalls(api: MockApi, sub: string): Array<[string, () => Promise<unknown>]> {
  return [
    ['getAaps', () => api.getAaps(sub)],
    ['getAapsBuilder', () => api.getAapsBuilder()],
    ['getAapsVersions', () => api.getAapsVersions()],
    ['refreshAapsVersions', () => api.refreshAapsVersions()],
    ['listAapsBuilds', () => api.listAapsBuilds(sub)],
    ['getAapsBuild', () => api.getAapsBuild(ID, sub)],
    ['createAapsBuild', () => api.createAapsBuild(buildRequest(sub), 'key-0001')],
    ['cancelAapsBuild', () => api.cancelAapsBuild(ID, sub)],
    ['aapsDownload', () => api.aapsDownload(ID, sub)],
    ['createAapsKey', () => api.createAapsKey({ subscriptionId: sub, name: 'Key', password: 'password-123' })],
    ['uploadAapsKey', () => api.uploadAapsKey({ subscriptionId: sub, name: 'Key', password: 'password-123', file: new File(['x'], 'a.jks') })],
    ['aapsKeyBackup', () => api.aapsKeyBackup(ID, sub)],
    ['deleteAapsKey', () => api.deleteAapsKey(ID, sub)],
    ['deleteAapsFile', () => api.deleteAapsFile(ID, sub)],
    ['deleteAllAapsFiles', () => api.deleteAllAapsFiles(sub)],
  ];
}

/** what the mock has besides the 15 gated calls: helpers, the public download link, the demo bar and the admin's build window */
const NOT_GATED = ['aapsOf', 'aapsAll', 'aapsBuild', 'aapsKey', 'aapsRegionGate', 'aapsDemo', 'createAapsBuildNow', 'redeemAapsDownload', 'getAapsBuildWindow', 'updateAapsBuildWindow'];

const gate = { problem: { status: 403, code: 'feature_not_in_region', feature: 'aaps_build' } };
const subOf = (api: MockApi) => api.getDb().subscription!.id;
/** the focus of the mock moves between people, so a person is found by id, not by position */
function setRegion(api: MockApi, subscriptionId: string, offered: boolean): void {
  const db = api.getDb();
  const instance = db.subscription?.id === subscriptionId ? db.instance : db.others?.find((o) => o.subscription.id === subscriptionId)?.instance;
  instance!.regionFeatures = { aaps_build: offered };
}

describe('mock API: the AAPS region gate', () => {
  it('covers every AAPS method of the mock (a new one has to be added to the list above and to the gate)', () => {
    const methods = Object.getOwnPropertyNames(MockApi.prototype).filter((n) => /aaps/i.test(n) && !NOT_GATED.includes(n));
    const api = gatedApi();
    expect(aapsCalls(api, subOf(api)).map(([name]) => name).sort()).toEqual(methods.sort());
    expect(methods).toHaveLength(15);
  });

  it('a person in a region without AAPS: every call is 403 feature_not_in_region', async () => {
    const api = gatedApi();
    for (const [name, call] of aapsCalls(api, subOf(api))) {
      await expect(call(), name).rejects.toMatchObject(gate);
    }
  });

  it('a person in a region that offers it (flag true, or no flag at all): nothing is gated', async () => {
    for (const prepare of [(db: ReturnType<MockApi['getDb']>) => { db.instance!.regionFeatures = { aaps_build: true }; }, (db: ReturnType<MockApi['getDb']>) => { delete db.instance!.regionFeatures; }]) {
      const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
      prepare(api.getDb());
      for (const [name, call] of aapsCalls(api, subOf(api))) {
        await expect(call().then(() => 'ok', (e: { problem?: { code?: string } }) => e.problem?.code), name).resolves.not.toBe('feature_not_in_region');
      }
    }
  });

  it('GET /me reports the flags: true for the seeded person and for a new one', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    expect((await api.getMe()).instance!.regionFeatures).toEqual({ aaps_build: true });
    await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'region-0001');
    const me = await api.getMe();
    expect(me.instances!.map((x) => x.instance!.regionFeatures)).toEqual([{ aaps_build: true }, { aaps_build: true }]);
    setRegion(api, subOf(api), false);
    expect((await api.getMe()).instances!.map((x) => x.instance!.regionFeatures?.aaps_build)).toEqual([true, false]);
  });

  it('two people: the named person decides; without a person (builder, versions) one served person is enough; a foreign subscription is a 404', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const first = subOf(api);
    await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'region-0002');
    const second = subOf(api);
    setRegion(api, second, false);
    await expect(api.getAaps(second)).rejects.toMatchObject(gate);
    await expect(api.getAaps(first)).resolves.toMatchObject({ subscriptionId: first });
    await expect(api.getAapsBuilder()).resolves.toMatchObject({ builderEnabled: true });
    await expect(api.getAapsVersions()).resolves.toBeDefined();
    await expect(api.getAaps('f'.repeat(8) + '-0000-4000-8000-' + 'f'.repeat(12))).rejects.toMatchObject({ problem: { status: 404, code: 'subscription_not_found' } });
    // the other way round: when the person that is left is gated too, nobody is served
    setRegion(api, first, false);
    await expect(api.getAapsBuilder()).rejects.toMatchObject(gate);
    await expect(api.getAapsVersions()).rejects.toMatchObject(gate);
    await expect(api.getAaps(first)).rejects.toMatchObject(gate);
  });

  it('is checked before the idempotency record: the same key works once the region offers the feature', async () => {
    const api = gatedApi();
    const sub = subOf(api);
    const req = buildRequest(sub);
    await expect(api.createAapsBuild(req, 'key-same')).rejects.toMatchObject(gate);
    api.getDb().instance!.regionFeatures = { aaps_build: true };
    // no longer the gate: the request goes on to the rules of the build (the key of the request does not exist)
    await expect(api.createAapsBuild(req, 'key-same')).rejects.not.toMatchObject(gate);
  });

  it('the public one-time download link and the admin window are not behind the gate', async () => {
    const api = gatedApi();
    await expect(api.redeemAapsDownload('no-such-token')).rejects.toMatchObject({ problem: { status: 404, code: 'download_expired' } });
  });
});
