/**
 * Menu screens as plan features.
 *
 * Contract (openapi `PlanFeature.key` / `Entitlement.key`, both plain strings): `screen_<nav key>`.
 * The nav key is the `k` of `NAV_GROUPS` in `features/dashboard/AccountNav.tsx`
 * (screen_reports, screen_aaps, …). There is no other mapping.
 *
 * The backend `features` table (migrations/018_plan_catalog.sql) only has
 * aaps_build, backups, export, support. PUT /v1/admin/plans rejects any other key
 * with 422 `unknown_feature`, and the array is capped at 20. Until those rows exist,
 * the mock catalogue carries `screen_*` in the same shape and `access.ts` does not
 * lock the menu when no plan publishes a `screen_*` key.
 *
 * Start, People and Plan & invoices (`start`, `people`, `billing`) are always on.
 * They are not entitlements and are not sent in the feature set (the cap is 20,
 * and a Plus plan that already holds the four module keys plus 16 screens is full).
 */

export const SCREEN_PREFIX = 'screen_';

const ALWAYS = new Set(['start', 'people', 'billing']);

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

export function isScreenFeatureKey(key: string): boolean {
  return key.startsWith(SCREEN_PREFIX);
}

export function navKeyFromFeature(key: string): string | null {
  return isScreenFeatureKey(key) ? key.slice(SCREEN_PREFIX.length) : null;
}

export function isAlwaysNav(navKey: string): boolean {
  return ALWAYS.has(navKey);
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
    featureKey: screenFeatureKey(it.k),
    to: it.to,
    soon: !!it.soon,
    beta: !!it.beta,
    locked: isAlwaysNav(it.k),
  })));
}
