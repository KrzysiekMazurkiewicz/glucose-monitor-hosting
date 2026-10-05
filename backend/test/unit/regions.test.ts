import { describe, expect, it } from 'vitest';
import {
  SERVER_ID_MAX_LENGTH, isRegionKey, isServerId, resolveRegion,
  type RegionCountryRow, type RegionRow,
} from '../../src/domain/regions.js';

const at = new Date('2026-10-05T00:00:00.000Z');
const region = (key: string, status: RegionRow['status'], isDefault = false): RegionRow =>
  ({ key, name: key, status, is_default: isDefault, created_at: at, updated_at: at });

// the registry as migration 037 seeds it
const REGIONS = [region('eu-central', 'active', true), region('us-east', 'preparing')];
const COUNTRIES: RegionCountryRow[] = [{ country: 'US', region_key: 'us-east' }, { country: 'CA', region_key: 'us-east' }];

const EU = { home: 'eu-central', region: 'eu-central', open: true };
const US_WAITING = { home: 'us-east', region: 'us-east', open: false };

describe('resolveRegion', () => {
  it('a listed European country, Ukraine and every unlisted country resolve to the default region', () => {
    for (const country of ['PL', 'UA', 'DE', 'GB', 'BR', 'JP']) expect(resolveRegion(REGIONS, COUNTRIES, country), country).toEqual(EU);
  });

  it('no country (NULL, undefined, empty, blank) resolves to the default region', () => {
    for (const country of [null, undefined, '', '   ']) expect(resolveRegion(REGIONS, COUNTRIES, country), String(country)).toEqual(EU);
  });

  it('an unknown or malformed code resolves to the default region', () => {
    for (const country of ['XX', 'ZZ', 'USA', 'Poland', 'U', '12', 'U S']) expect(resolveRegion(REGIONS, COUNTRIES, country), country).toEqual(EU);
  });

  it('the lookup ignores case and surrounding spaces: "pl" is eu-central, "us" is not silently sent to the default region', () => {
    expect(resolveRegion(REGIONS, COUNTRIES, 'pl')).toEqual(EU);
    expect(resolveRegion(REGIONS, COUNTRIES, ' ua ')).toEqual(EU);
    expect(resolveRegion(REGIONS, COUNTRIES, 'us')).toEqual(US_WAITING);
    expect(resolveRegion(REGIONS, COUNTRIES, ' Ca ')).toEqual(US_WAITING);
  });

  it('a look-alike is no country: "uſ" (upper-cases to US) and "ß" resolve to the default region, not to us-east', () => {
    for (const country of ['uſ', 'ſs', 'ß', 'ﬁ', 'çà']) expect(resolveRegion(REGIONS, COUNTRIES, country), country).toEqual(EU);
  });

  it('US and CA resolve to us-east, which is not open while it is preparing', () => {
    expect(resolveRegion(REGIONS, COUNTRIES, 'US')).toEqual(US_WAITING);
    expect(resolveRegion(REGIONS, COUNTRIES, 'CA')).toEqual(US_WAITING);
  });

  it('a region that becomes active is open', () => {
    const live = [region('eu-central', 'active', true), region('us-east', 'active')];
    expect(resolveRegion(live, COUNTRIES, 'US')).toEqual({ home: 'us-east', region: 'us-east', open: true });
    expect(resolveRegion(live, COUNTRIES, 'PL')).toEqual(EU);
  });

  it('a default region that is preparing is not open either', () => {
    const closed = [region('eu-central', 'preparing', true), region('us-east', 'preparing')];
    expect(resolveRegion(closed, COUNTRIES, null)).toEqual({ home: 'eu-central', region: 'eu-central', open: false });
  });

  it('is independent of the order of the registry rows', () => {
    expect(resolveRegion([...REGIONS].reverse(), [...COUNTRIES].reverse(), 'US')).toEqual(US_WAITING);
    expect(resolveRegion([...REGIONS].reverse(), [...COUNTRIES].reverse(), 'PL')).toEqual(EU);
  });

  it('a broken registry throws instead of guessing: no default region, or a country mapped to a region that is not there', () => {
    expect(() => resolveRegion([region('eu-central', 'active'), region('us-east', 'preparing')], COUNTRIES, 'PL')).toThrow(/no default region/);
    expect(() => resolveRegion([], [], null)).toThrow(/no default region/);
    expect(() => resolveRegion([region('eu-central', 'active', true)], COUNTRIES, 'US')).toThrow(/US maps to unknown region us-east/);
    expect(resolveRegion([region('eu-central', 'active', true)], COUNTRIES, 'PL')).toEqual(EU); // the unused mapping is not touched
  });
});

describe('isRegionKey (mirrors the regions.key CHECK)', () => {
  it('accepts lower case keys of 3-32 characters', () => {
    for (const key of ['eu-central', 'us-east', 'abc', 'a-b', 'eu-central-2', 'ap-south-1', `a${'b'.repeat(30)}c`]) expect(isRegionKey(key), key).toBe(true);
    expect(`a${'b'.repeat(30)}c`).toHaveLength(32);
  });

  it('rejects everything else', () => {
    const tooLong = `a${'b'.repeat(31)}c`;
    expect(tooLong).toHaveLength(33);
    for (const key of ['', 'ab', 'Eu-central', 'EU', '1abc', '-abc', 'abc-', 'eu_central', 'eu central', 'eu.central', 'eu-central\n', ' eu-central', 'zażółć', tooLong]) expect(isRegionKey(key), JSON.stringify(key)).toBe(false);
    for (const key of [null, undefined, 5, {}, ['eu-central']]) expect(isRegionKey(key)).toBe(false);
  });
});

describe('isServerId (mirrors the servers.id CHECK: HOST_ID is free text, 1-128 characters)', () => {
  it('accepts real host ids and any free text up to the limit', () => {
    for (const id of ['node-1', 'qnap-test-1', 'a', 'Host/ü 1', 'x'.repeat(SERVER_ID_MAX_LENGTH)]) expect(isServerId(id), id).toBe(true);
  });

  it('rejects empty, too long and non-strings', () => {
    expect(isServerId('')).toBe(false);
    expect(isServerId('x'.repeat(SERVER_ID_MAX_LENGTH + 1))).toBe(false);
    for (const id of [null, undefined, 1, {}, ['node-1']]) expect(isServerId(id)).toBe(false);
  });

  it('counts characters like Postgres length(), not UTF-16 units', () => {
    expect(isServerId('😀'.repeat(SERVER_ID_MAX_LENGTH))).toBe(true); // 128 characters, 256 UTF-16 units
    expect(isServerId('😀'.repeat(SERVER_ID_MAX_LENGTH + 1))).toBe(false);
  });
});
