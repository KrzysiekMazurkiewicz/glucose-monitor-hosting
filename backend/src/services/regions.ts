/** Region registry reads (tables `regions` and `region_countries`, migration 037). Each takes a pool or a transaction. */
import type { Queryable } from '../db.js';
import { resolveRegion, type RegionCountryRow, type RegionResolution, type RegionRow } from '../domain/regions.js';

/** All regions, the default one first. */
export async function listRegions(q: Queryable): Promise<RegionRow[]> {
  return (await q.query('SELECT * FROM regions ORDER BY is_default DESC, key')).rows as RegionRow[];
}

/** All country -> home region mappings. A country that is not listed has the default region. */
export async function listCountries(q: Queryable): Promise<RegionCountryRow[]> {
  return (await q.query('SELECT country, region_key FROM region_countries ORDER BY country')).rows as RegionCountryRow[];
}

export async function getRegion(q: Queryable, key: string): Promise<RegionRow | null> {
  return ((await q.query('SELECT * FROM regions WHERE key=$1', [key])).rows[0] as RegionRow | undefined) ?? null;
}

/** Home region of a country, read from the registry (see `resolveRegion` for the rules). */
export async function homeRegionOf(q: Queryable, country: string | null | undefined): Promise<RegionResolution> {
  const regions = await listRegions(q);
  const countries = await listCountries(q);
  return resolveRegion(regions, countries, country);
}
