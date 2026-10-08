/**
 * Menu screens as plan features.
 *
 * Contract (openapi `PlanFeature.key` / `Entitlement.key`, both plain strings).
 * Fifteen screens use `screen_<nav key>` from `NAV_GROUPS` in AccountNav.tsx.
 * The AAPS menu row uses the existing key `aaps_build`, not `screen_aaps`.
 * Start, People and Plan & invoices have no feature key.
 *
 * The features table in the repo today only has aaps_build, backups, export and support,
 * so `screen_*` is still rejected as 422 `unknown_feature` until the backend PR.
 * The array cap on the architect's contract is 40. This menu set is 19 keys at most
 * (15 screens + backups, export, support, aaps_build). The mock serves them on
 * GET /v1/me/subscription `entitlements[]` until that PR lands.
 */

export const SCREEN_PREFIX = 'screen_';
/** The AAPS menu item. Already a row of the backend `features` table. */
export const AAPS_FEATURE_KEY = 'aaps_build';

const ALWAYS = new Set(['start', 'people', 'billing']);
/**
 * Screens with a part every person keeps whatever the plan: Notifications (the "no data" and urgent-low alarms, recipients and channels – owner's
 * decision 5.10.2026; switching any alarm off too). Such a screen lists every person; the server refuses only the paid settings of a person without it.
 */
const FREE_PART = new Set(['alerts']);

export interface ScreenNavItem {
  k: string;
  to: string;
  soon?: boolean;
  beta?: boolean;
}

export interface ScreenNavGroup {
  g: string;
  items: readonly ScreenNavItem[];
}

export interface ScreenRow {
  group: string;
  navKey: string;
  featureKey: string;
  to: string;
  soon: boolean;
  beta: boolean;
  locked: boolean;
}

/** Labels stored on the mock `PlanFeature` (the contract has labelPl and labelEn, no labelDe). */
export const SCREEN_CONTRACT_LABELS: Record<string, { labelPl: string; labelEn: string }> = {
  start: { labelPl: 'Start', labelEn: 'Start' },
  today: { labelPl: 'Dziś', labelEn: 'Today' },
  journal: { labelPl: 'Dziennik', labelEn: 'Logbook' },
  reports: { labelPl: 'Raporty', labelEn: 'Reports' },
  meals: { labelPl: 'Karty posiłków', labelEn: 'Meal cards' },
  alerts: { labelPl: 'Powiadomienia', labelEn: 'Notifications' },
  shifts: { labelPl: 'Dyżury', labelEn: 'On-call' },
  share: { labelPl: 'Udostępnianie', labelEn: 'Sharing' },
  school: { labelPl: 'Pakiet szkolny', labelEn: 'School pack' },
  ice: { labelPl: 'Karta ICE', labelEn: 'ICE card' },
  therapy: { labelPl: 'Terapia', labelEn: 'Therapy' },
  meds: { labelPl: 'Leki i pomiary', labelEn: 'Medication & readings' },
  modes: { labelPl: 'Tryby', labelEn: 'Modes' },
  people: { labelPl: 'Osoby', labelEn: 'People' },
  sources: { labelPl: 'Źródła danych', labelEn: 'Data sources' },
  aaps: { labelPl: 'Aplikacja AAPS', labelEn: 'AAPS app' },
  gear: { labelPl: 'Sprzęt i zapasy', labelEn: 'Devices & supplies' },
  integrations: { labelPl: 'Integracje', labelEn: 'Integrations' },
  billing: { labelPl: 'Plan i faktury', labelEn: 'Plan & invoices' },
};

export function screenFeatureKey(navKey: string): string {
  return `${SCREEN_PREFIX}${navKey}`;
}

/** Feature key for a menu row. Always-on rows have none. AAPS is `aaps_build`. */
export function featureKeyForNav(navKey: string): string | null {
  if (isAlwaysNav(navKey)) return null;
  if (navKey === 'aaps') return AAPS_FEATURE_KEY;
  return screenFeatureKey(navKey);
}

export function isScreenFeatureKey(key: string): boolean {
  return key.startsWith(SCREEN_PREFIX);
}

export function navKeyFromFeature(key: string): string | null {
  return isScreenFeatureKey(key) ? key.slice(SCREEN_PREFIX.length) : null;
}

export function isAlwaysNav(navKey: string): boolean {
  return ALWAYS.has(navKey);
}

export function hasFreePart(navKey: string): boolean {
  return FREE_PART.has(navKey);
}

export function screenFeatureDto(navKey: string): { key: string; labelPl: string; labelEn: string } {
  const labels = SCREEN_CONTRACT_LABELS[navKey] ?? { labelPl: navKey, labelEn: navKey };
  return { key: screenFeatureKey(navKey), labelPl: labels.labelPl, labelEn: labels.labelEn };
}

/** Every account-menu row, in menu order. `locked` rows cannot be turned off. */
export function screenRows(groups: readonly ScreenNavGroup[]): ScreenRow[] {
  return groups.flatMap((g) => g.items.map((it) => ({
    group: g.g,
    navKey: it.k,
    featureKey: featureKeyForNav(it.k) ?? '',
    to: it.to,
    soon: !!it.soon,
    beta: !!it.beta,
    locked: isAlwaysNav(it.k),
  })));
}
