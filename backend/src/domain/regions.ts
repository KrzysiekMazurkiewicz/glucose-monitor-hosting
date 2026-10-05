/**
 * Data regions and the server registry (migration 037): row types, validators and the country -> region rule.
 * Pure: no database, no clock. The database enforces the same formats with CHECK constraints; the validators give
 * readable errors before a write and keep both definitions side by side.
 */

import { normalizeCountry } from './country.js';

export type RegionStatus = 'active' | 'preparing';
export type ServerStatus = 'pending' | 'active' | 'retired';

export interface RegionRow {
  key: string;
  name: string;
  status: RegionStatus;
  is_default: boolean;
  created_at: Date;
  updated_at: Date;
}

/** One row of `region_countries`: a country (ISO 3166-1 alpha-2, upper case) and its home region. */
export interface RegionCountryRow {
  country: string;
  region_key: string;
}

export interface ServerRow {
  /** The HOST_ID that instances carry in `instances.host_id`. */
  id: string;
  data_region: string;
  status: ServerStatus;
  label: string | null;
  location: string | null;
  /** NULL = no limit of its own: only the global beta-seat limit applies. */
  max_instances: number | null;
  created_at: Date;
  updated_at: Date;
}

/** `regions.key`: lower case letters, digits and hyphens, 3-32 characters, starts with a letter, does not end with a hyphen. */
export const REGION_KEY_PATTERN = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;

export function isRegionKey(value: unknown): value is string {
  return typeof value === 'string' && REGION_KEY_PATTERN.test(value);
}

/** `servers.id` is the HOST_ID: free text (existing hosts keep their ids), so only the length is bounded. */
export const SERVER_ID_MAX_LENGTH = 128;

/** 1-128 characters, counted as Postgres `length()` counts them (code points, not UTF-16 units). */
export function isServerId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const length = Array.from(value).length;
  return length >= 1 && length <= SERVER_ID_MAX_LENGTH;
}

export interface RegionResolution {
  /** Home region of the country: its `region_countries` row, or the default region when the country is missing or not listed. */
  home: string;
  /** Region the person is placed in. Equal to `home` for now: there is no fallback region, a region that is not open takes a waitlist entry instead. */
  region: string;
  /** Whether `region` takes new people now (`status = 'active'`). A `preparing` region does not. */
  open: boolean;
}

/**
 * Country -> region. A missing, malformed or unlisted country resolves to the default region; the code is read with `normalizeCountry`
 * (case and surrounding spaces do not matter, so a country written as "us" is not silently sent to the default region, while a look-alike
 * such as "uſ" is no country at all). A registry without a default region, or a country mapped to a region that is not in `regions`,
 * is a broken registry: throws instead of guessing where health data would go.
 */
export function resolveRegion(
  regions: readonly RegionRow[],
  countries: readonly RegionCountryRow[],
  country: string | null | undefined,
): RegionResolution {
  const code = normalizeCountry(country) ?? '';
  const mapped = code ? countries.find((c) => c.country === code)?.region_key : undefined;
  const home = mapped === undefined ? regions.find((r) => r.is_default) : regions.find((r) => r.key === mapped);
  if (!home) throw new Error(mapped === undefined ? 'no default region in the registry' : `country ${code} maps to unknown region ${mapped}`);
  return { home: home.key, region: home.key, open: home.status === 'active' };
}
