import { describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { MeDto } from '@/api/types';
import { makeApi } from '@/test/render';
import { featureHiddenByRegion, regionOffers } from './regionAccess';

/** a real MeDto with one person per entry of `flags`; `flags[i]` is the `regionFeatures` of person i (undefined = the field is missing, like on an older backend) */
async function meWith(flags: Array<Record<string, boolean> | undefined>): Promise<MeDto> {
  const api = makeApi((db) => seedCustomer(db));
  const me = structuredClone(await api.getMe());
  const first = me.instances![0]!;
  me.instances = flags.map((f, i) => {
    const copy = structuredClone(first);
    copy.subscription.id = `sub-${i}`;
    copy.instance = { ...copy.instance!, id: `ins-${i}`, subdomain: `person-${i}` };
    if (f) copy.instance.regionFeatures = f;
    else delete copy.instance.regionFeatures;
    return copy;
  });
  me.subscription = me.instances[0]?.subscription ?? null;
  me.instance = me.instances[0]?.instance ?? null;
  return me;
}

describe('regionOffers', () => {
  it('says "offered" unless the region of the person says false (an older backend sends nothing and gates nothing)', () => {
    expect(regionOffers(null, 'aaps_build')).toBe(true);
    expect(regionOffers(undefined, 'aaps_build')).toBe(true);
    expect(regionOffers({}, 'aaps_build')).toBe(true);
    expect(regionOffers({ regionFeatures: {} }, 'aaps_build')).toBe(true);
    expect(regionOffers({ regionFeatures: { aaps_build: true } }, 'aaps_build')).toBe(true);
    expect(regionOffers({ regionFeatures: { aaps_build: false } }, 'aaps_build')).toBe(false);
    expect(regionOffers({ regionFeatures: { aaps_build: false } }, 'screen_today')).toBe(true);
  });
});

describe('featureHiddenByRegion', () => {
  it('is false while nothing is known: no account data, no people', async () => {
    expect(featureHiddenByRegion(null, 'aaps_build')).toBe(false);
    expect(featureHiddenByRegion(undefined, 'aaps_build')).toBe(false);
    expect(featureHiddenByRegion(await meWith([]), 'aaps_build')).toBe(false);
  });

  it('is true only when every person is in a region that does not offer the feature', async () => {
    expect(featureHiddenByRegion(await meWith([{ aaps_build: false }]), 'aaps_build')).toBe(true);
    expect(featureHiddenByRegion(await meWith([{ aaps_build: false }, { aaps_build: false }]), 'aaps_build')).toBe(true);
    expect(featureHiddenByRegion(await meWith([{ aaps_build: true }]), 'aaps_build')).toBe(false);
    expect(featureHiddenByRegion(await meWith([undefined]), 'aaps_build')).toBe(false);
    expect(featureHiddenByRegion(await meWith([{ aaps_build: false }, { aaps_build: true }]), 'aaps_build')).toBe(false);
    expect(featureHiddenByRegion(await meWith([{ aaps_build: false }, undefined]), 'aaps_build')).toBe(false);
  });

  it('only the feature the region switched off is hidden', async () => {
    const me = await meWith([{ aaps_build: false }]);
    expect(featureHiddenByRegion(me, 'screen_today')).toBe(false);
    expect(featureHiddenByRegion(me, 'backups')).toBe(false);
  });
});
