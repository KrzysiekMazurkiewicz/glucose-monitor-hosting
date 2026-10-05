/**
 * Katalog planów (jeden wiersz = moduł) i uprawnienia subskrypcji.
 * Ceny są w plan_prices. Stare id (standard-month-eur, trial-14d, …) rozwiązuje plan_prices.legacy_id.
 * Płatność i zestaw funkcji zamówienia biorą się ze snapshotu zapisanego przy checkoutcie, nie z żywej tabeli.
 */
import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

export const CURRENCIES = ['EUR', 'PLN', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];
export type PlanInterval = 'day' | 'month' | 'year';
export type PlanTier = 'trial' | 'standard' | 'plus';
export type FeatureSource = 'plan' | 'grant' | 'retained';
export type FeatureRemoval = 'retain' | 'end_of_period';

const EUROZONE = new Set(['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK', 'AD', 'MC', 'SM', 'VA', 'ME', 'XK']);
const EU_NONEURO = new Set(['BG', 'CZ', 'DK', 'HU', 'RO', 'SE']);

/** Kraj z CF-IPCountry (XX i T1 jak brak), inaczej region z Accept-Language, inaczej EUR. PL → PLN, strefa euro i reszta UE → EUR, reszta świata → USD. Nic nie zapisujemy. */
export function suggestCurrency(countryHeader: string | undefined, acceptLanguage: string | undefined): Currency {
  const fromCountry = currencyForCountry(countryHeader);
  if (fromCountry) return fromCountry;
  const lang = acceptLanguage?.toLowerCase() ?? '';
  for (const m of lang.matchAll(/[a-z]{2}-([a-z]{2})/g)) {
    const hit = currencyForCountry(m[1]);
    if (hit) return hit;
  }
  if (/(^|[,;\s])pl\b/.test(lang)) return 'PLN';
  return 'EUR';
}

/**
 * Kraj odwiedzającego dla strony głównej (P1): ISO 3166-1 alpha-2 z CF-IPCountry (XX i T1 jak brak), inaczej pierwszy region
 * z Accept-Language (`pl-PL` → PL, `en-GB` → GB), inaczej null. Tylko podpowiedź do treści per rynek (jednostka w przykładach,
 * urządzenia, sekcja szkolna, zastrzeżenie); front może ją zmienić. Nic nie zapisujemy.
 */
export function suggestCountry(countryHeader: string | undefined, acceptLanguage: string | undefined): string | null {
  const cc = countryHeader?.trim().toUpperCase() ?? '';
  if (/^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1') return cc;
  const lang = acceptLanguage?.toLowerCase() ?? '';
  const m = /[a-z]{2}-([a-z]{2})\b/.exec(lang);
  return m ? m[1]!.toUpperCase() : null;
}

function currencyForCountry(raw: string | undefined): Currency | null {
  const cc = raw?.trim().toUpperCase() ?? '';
  // XX = nieznany kraj (Cloudflare), T1 = Tor. Jak brak nagłówka: Accept-Language, potem EUR.
  if (cc === 'XX' || cc === 'T1' || !/^[A-Z]{2}$/.test(cc)) return null;
  if (cc === 'PL') return 'PLN';
  if (EUROZONE.has(cc) || EU_NONEURO.has(cc)) return 'EUR';
  return 'USD';
}

export interface PlanOffer {
  /** id, którego użył klient (legacy albo id katalogu) */
  publicId: string;
  catalogId: string;
  legacyId: string | null;
  name: string;
  description: string;
  priceMinor: number;
  currency: string;
  interval: PlanInterval;
  intervalCount: number;
  stripePriceId: string | null;
  active: boolean;
  tier: PlanTier;
  planVersion: number;
  featureKeys: string[];
  maxInstances: number;
  /** Plus z okresem miesięcznym — zamówienie ma oddać 422, nie 404. */
  plusMonthly: boolean;
}

interface PlanRow {
  id: string; name: string; description: string; tier: PlanTier; is_active: boolean; active: boolean;
  recommended: boolean; sort_order: number; intervals: string[]; plan_version: number; max_instances: number; edited_at: Date | null;
}

const CUSTOMER_STATUSES = `('active','past_due','provisioning','suspended')`;

export async function trialDaysOf(db: Queryable): Promise<number> {
  const v = (await db.query(`SELECT value FROM admin_settings WHERE key='trial_days'`)).rows[0]?.value;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 14;
}

async function featureKeysOf(db: Queryable, planId: string): Promise<string[]> {
  const rows = (await db.query(`SELECT feature_key FROM plan_features WHERE plan_id=$1 ORDER BY feature_key`, [planId])).rows;
  return rows.map((r) => r.feature_key as string);
}

async function planById(db: Queryable, id: string): Promise<PlanRow | undefined> {
  return (await db.query('SELECT * FROM plans WHERE id=$1', [id])).rows[0] as PlanRow | undefined;
}

function offerFrom(plan: PlanRow, o: {
  publicId: string; legacyId: string | null; priceMinor: number; currency: string; interval: PlanInterval;
  intervalCount: number; stripePriceId: string | null; featureKeys: string[]; plusMonthly?: boolean;
}): PlanOffer {
  return {
    publicId: o.publicId, catalogId: plan.id, legacyId: o.legacyId, name: plan.name, description: plan.description ?? '',
    priceMinor: o.priceMinor, currency: o.currency, interval: o.interval, intervalCount: o.intervalCount,
    stripePriceId: o.stripePriceId, active: plan.is_active, tier: plan.tier, planVersion: plan.plan_version,
    featureKeys: o.featureKeys, maxInstances: plan.max_instances, plusMonthly: o.plusMonthly ?? false,
  };
}

/** Rozwiązuje id katalogu albo stare id ceny. Brak rekordu → null (nie rzuca). */
export async function resolveOffer(db: Queryable, input: { planId: string; interval?: string | null; currency?: string | null }): Promise<PlanOffer | null> {
  const id = input.planId;
  const legacy = (await db.query('SELECT * FROM plan_prices WHERE legacy_id=$1', [id])).rows[0] as
    | { plan_id: string; interval: PlanInterval; currency: string; price_minor: number; stripe_price_id: string | null; legacy_id: string } | undefined;
  if (legacy) {
    const plan = await planById(db, legacy.plan_id);
    if (!plan) return null;
    return offerFrom(plan, {
      publicId: id, legacyId: legacy.legacy_id, priceMinor: legacy.price_minor, currency: legacy.currency,
      interval: legacy.interval, intervalCount: 1, stripePriceId: legacy.stripe_price_id, featureKeys: await featureKeysOf(db, plan.id),
      plusMonthly: plan.tier === 'plus' && legacy.interval === 'month',
    });
  }
  if (id === 'trial-14d' || id === 'trial') {
    const plan = await planById(db, 'trial');
    if (!plan) return null;
    return offerFrom(plan, {
      publicId: id, legacyId: id === 'trial-14d' ? 'trial-14d' : null, priceMinor: 0, currency: 'EUR', interval: 'day',
      intervalCount: await trialDaysOf(db), stripePriceId: null, featureKeys: await featureKeysOf(db, 'trial'),
    });
  }
  const plan = await planById(db, id);
  if (!plan) return null;
  if (plan.tier === 'trial') {
    return offerFrom(plan, {
      publicId: plan.id, legacyId: null, priceMinor: 0, currency: 'EUR', interval: 'day',
      intervalCount: await trialDaysOf(db), stripePriceId: null, featureKeys: await featureKeysOf(db, plan.id),
    });
  }
  const interval = input.interval ?? null;
  const currency = input.currency ?? null;
  if (plan.tier === 'plus' && interval === 'month') {
    return offerFrom(plan, {
      publicId: plan.id, legacyId: null, priceMinor: 0, currency: currency ?? 'EUR', interval: 'month', intervalCount: 1,
      stripePriceId: null, featureKeys: await featureKeysOf(db, plan.id), plusMonthly: true,
    });
  }
  if (!interval || !currency) return null;
  const cell = (await db.query(
    'SELECT * FROM plan_prices WHERE plan_id=$1 AND interval=$2 AND currency=$3',
    [plan.id, interval, currency],
  )).rows[0] as { price_minor: number; stripe_price_id: string | null; legacy_id: string | null; interval: PlanInterval; currency: string } | undefined;
  if (!cell) return null;
  return offerFrom(plan, {
    publicId: cell.legacy_id ?? plan.id, legacyId: cell.legacy_id, priceMinor: cell.price_minor, currency: cell.currency,
    interval: cell.interval, intervalCount: 1, stripePriceId: cell.stripe_price_id, featureKeys: await featureKeysOf(db, plan.id),
  });
}

/** 422 plus_yearly_only zanim schowamy plan jako nieznany. Potem 404, gdy planu nie ma w sprzedaży albo cena nie jest ustawiona. */
export function assertOrderable(offer: PlanOffer | null, testModeFreeOnly = false): PlanOffer {
  if (offer?.plusMonthly) {
    throw new ProblemError(422, 'plus_yearly_only', 'Plus is available only as a yearly plan', { interval: 'month' });
  }
  if (!offer || !offer.active || (testModeFreeOnly && offer.priceMinor > 0)) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  if (offer.tier !== 'trial' && offer.priceMinor <= 0) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  return offer;
}

export interface SubSnap {
  plan_id: string;
  legacy_plan_id?: string | null;
  billing_interval?: string | null;
  price_currency?: string | null;
  locked_price_minor?: number | null;
  locked_interval_count?: number | null;
  plan_version?: number | null;
  locked_feature_keys?: string[] | null;
  pending_offer?: PendingOffer | null;
}

export interface PendingOffer {
  kind: 'upgrade' | 'plus_switch';
  publicId: string;
  catalogId: string;
  legacyId: string | null;
  interval: PlanInterval;
  currency: string;
  priceMinor: number;
  intervalCount: number;
  planVersion: number;
  featureKeys: string[];
  tier: PlanTier;
  stripePriceId: string | null;
}

export function pendingFromOffer(kind: PendingOffer['kind'], offer: PlanOffer): PendingOffer {
  return {
    kind, publicId: offer.publicId, catalogId: offer.catalogId, legacyId: offer.legacyId, interval: offer.interval,
    currency: offer.currency, priceMinor: offer.priceMinor, intervalCount: offer.intervalCount, planVersion: offer.planVersion,
    featureKeys: offer.featureKeys, tier: offer.tier, stripePriceId: offer.stripePriceId,
  };
}

/** Snapshot zapisany na subskrypcji (cena i długość okresu z chwili zamówienia). */
export async function offerFromSubscription(db: Queryable, sub: SubSnap): Promise<PlanOffer | null> {
  const plan = await planById(db, sub.plan_id);
  if (!plan) return resolveOffer(db, { planId: sub.plan_id });
  const interval = (sub.billing_interval ?? (plan.tier === 'trial' ? 'day' : 'month')) as PlanInterval;
  const count = sub.locked_interval_count ?? (plan.tier === 'trial' ? await trialDaysOf(db) : 1);
  const currency = sub.price_currency ?? 'EUR';
  let price = sub.locked_price_minor;
  let stripe: string | null = null;
  let legacy = sub.legacy_plan_id ?? null;
  if (price == null && plan.tier !== 'trial') {
    const cell = (await db.query(
      'SELECT price_minor, stripe_price_id, legacy_id FROM plan_prices WHERE plan_id=$1 AND interval=$2 AND currency=$3',
      [plan.id, interval, currency],
    )).rows[0];
    price = cell?.price_minor ?? 0;
    stripe = cell?.stripe_price_id ?? null;
    legacy = legacy ?? cell?.legacy_id ?? null;
  }
  return offerFrom(plan, {
    publicId: legacy ?? plan.id, legacyId: legacy, priceMinor: price ?? 0, currency, interval, intervalCount: count,
    stripePriceId: stripe, featureKeys: sub.locked_feature_keys ?? await featureKeysOf(db, plan.id),
    plusMonthly: plan.tier === 'plus' && interval === 'month',
  });
}

export function snapshotParams(offer: PlanOffer) {
  return {
    planId: offer.catalogId,
    legacyPlanId: offer.legacyId ?? (offer.publicId !== offer.catalogId ? offer.publicId : null),
    billingInterval: offer.interval,
    priceCurrency: offer.currency,
    planVersion: offer.planVersion,
    lockedPriceMinor: offer.priceMinor,
    lockedIntervalCount: offer.intervalCount,
    lockedFeatureKeys: offer.featureKeys,
  };
}

const MIN_CHARGE: Record<string, number> = { EUR: 50, PLN: 200, USD: 50 };
export const minCharge = (currency: string) => MIN_CHARGE[currency.toUpperCase()] ?? 50;
export const yearlyHintMinor = (monthMinor: number) => Math.round(monthMinor * 12 * 0.8);

// ------------------------------------------------------------------------------------------------ uprawnienia

export async function listEntitlements(db: Queryable, subscriptionId: string, now: Date) {
  const rows = (await db.query(
    `SELECT feature_key, source FROM subscription_entitlements
      WHERE subscription_id=$1 AND (valid_until IS NULL OR valid_until > $2)
      ORDER BY feature_key`,
    [subscriptionId, now],
  )).rows as { feature_key: string; source: FeatureSource }[];
  return rows.map((r) => ({ key: r.feature_key, source: r.source }));
}

/** Skąd osoba ma dostęp. `grant` wygrywa z resztą; `trial` = plan za 0 bez grantu; `paid` = opłacony plan; `retained` = tylko funkcje zachowane po zmianie planu; `none` = nic. */
export type AccessSource = 'grant' | 'trial' | 'paid' | 'retained' | 'none';

export interface AccessView {
  source: AccessSource;
  /** poziom, który klient faktycznie ma: grant plus → plus, grant hosting → standard, inaczej poziom planu */
  tier: PlanTier;
  /** do kiedy: koniec grantu (null = bezterminowo), koniec próby albo opłaconego okresu; null, gdy nie ma daty */
  until: Date | null;
  /** każda funkcja z katalogu `features` z flagą i powodem; `not_included` = plan jej nie daje */
  features: { key: string; enabled: boolean; reason: FeatureSource | 'not_included' }[];
}

/**
 * Jedno źródło prawdy o stanie planu osoby (P2.1). Start, „Plan i faktury”, Pierwsze kroki i blokady ekranów czytają to pole,
 * zamiast każdy osobno składać odpowiedź z `grant`, `plan.priceMinor` i `status` (stąd brało się „Plus w prezencie” obok „Okres próbny do …”).
 */
export async function accessOf(db: Queryable, o: {
  status: string; currentPeriodEnd: Date | null; offer: Pick<PlanOffer, 'tier' | 'priceMinor'>;
  grant: { plan: 'hosting' | 'plus'; until: Date | null } | null; entitlements: { key: string; source: FeatureSource }[];
}): Promise<AccessView> {
  const catalog = (await db.query('SELECT key FROM features ORDER BY key')).rows as { key: string }[];
  const have = new Map(o.entitlements.map((e) => [e.key, e.source] as const));
  const features = catalog.map(({ key }) => {
    const src = have.get(key);
    return { key, enabled: !!src, reason: src ?? ('not_included' as const) };
  });
  const live = o.status === 'active' || o.status === 'past_due' || o.status === 'provisioning';
  if (o.grant) return { source: 'grant', tier: o.grant.plan === 'plus' ? 'plus' : 'standard', until: o.grant.until, features };
  if (live && (o.offer.tier === 'trial' || o.offer.priceMinor === 0)) return { source: 'trial', tier: 'trial', until: o.currentPeriodEnd, features };
  if (live && o.offer.priceMinor > 0) return { source: 'paid', tier: o.offer.tier, until: o.currentPeriodEnd, features };
  if (o.entitlements.some((e) => e.source === 'retained') && !o.entitlements.some((e) => e.source === 'plan')) {
    return { source: 'retained', tier: o.offer.tier, until: o.currentPeriodEnd, features };
  }
  return { source: 'none', tier: o.offer.tier, until: null, features };
}

export async function hasEntitlement(db: Queryable, subscriptionId: string, featureKey: string, now: Date): Promise<boolean> {
  const n = (await db.query(
    `SELECT 1 FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key=$2 AND (valid_until IS NULL OR valid_until > $3)`,
    [subscriptionId, featureKey, now],
  )).rowCount;
  return !!n;
}

/** 403, gdy konkretna subskrypcja nie ma funkcji. Sprawdzenie przy przyjęciu zlecenia, nie przy dokańczaniu kolejki. */
export async function assertEntitled(db: Queryable, subscriptionId: string, featureKey: string, now: Date): Promise<void> {
  if (!(await hasEntitlement(db, subscriptionId, featureKey, now))) {
    throw new ProblemError(403, 'aaps_build_not_entitled', 'This subscription does not include AAPS builds', { feature: featureKey });
  }
}

/**
 * 403 `screen_not_entitled`, gdy TA subskrypcja nie ma ekranu menu konta jako funkcji planu (`screen_<klucz>`: z planu, z grantu albo zachowanej do końca
 * opłaconego okresu). Wspólne sprawdzenie dla tras API nowych ekranów (ICE, leki i pomiary, tryby): menu ukrywa ekran tylko w interfejsie, więc serwer
 * sprawdza sam przy KAŻDYM odczycie i zapisie danych ekranu.
 */
export async function assertScreenEntitled(db: Queryable, subscriptionId: string, screen: string, now: Date): Promise<void> {
  const key = `screen_${screen}`;
  if (!(await hasEntitlement(db, subscriptionId, key, now))) {
    throw new ProblemError(403, 'screen_not_entitled', `This subscription does not include the ${screen} screen`, { feature: key });
  }
}

/** Wstawia brakujące funkcje planu. Nie rusza retained ani grant. */
export async function materializePlanFeatures(db: Queryable, subscriptionId: string, keys: string[], now: Date): Promise<void> {
  for (const key of keys) {
    await db.query(
      `INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at)
       VALUES ($1,$2,'plan',NULL,$3)
       ON CONFLICT (subscription_id, feature_key) DO NOTHING`,
      [subscriptionId, key, now],
    );
  }
}

/** Zmiana planu: znika retained i stary zestaw planu. Zostaje grant, dochodzą funkcje nowego planu. */
export async function replacePlanFeatures(db: Queryable, subscriptionId: string, keys: string[], now: Date): Promise<void> {
  await db.query(
    `DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND source IN ('plan','retained') AND NOT (feature_key = ANY($2::text[]))`,
    [subscriptionId, keys],
  );
  for (const key of keys) {
    await db.query(
      `INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at)
       VALUES ($1,$2,'plan',NULL,$3)
       ON CONFLICT (subscription_id, feature_key) DO UPDATE SET source='plan', valid_until=NULL
       WHERE subscription_entitlements.source IN ('plan','retained')`,
      [subscriptionId, key, now],
    );
  }
}

export async function dropRetained(db: Queryable, subscriptionId: string): Promise<void> {
  await db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND source='retained'`, [subscriptionId]);
}

/**
 * Anulowanie odnowienia: zachowane funkcje (retained) działają do końca opłaconego okresu, nic nie znika przed końcem umowy.
 * Bez daty końca okresu termin = teraz (nie ma za co dłużej trzymać).
 */
export async function limitRetainedToPeriod(db: Queryable, subscriptionId: string, periodEnd: Date | null, now: Date): Promise<void> {
  await db.query(
    `UPDATE subscription_entitlements SET valid_until = COALESCE($2::timestamptz, $3::timestamptz) WHERE subscription_id=$1 AND source='retained'`,
    [subscriptionId, periodEnd, now],
  );
}

/** Wznowienie odnowienia: zachowane funkcje, które jeszcze działają, znów nie mają terminu. Wygasłych nie wskrzesza. */
export async function unlimitRetained(db: Queryable, subscriptionId: string, now: Date): Promise<void> {
  await db.query(
    `UPDATE subscription_entitlements SET valid_until=NULL WHERE subscription_id=$1 AND source='retained' AND valid_until > $2`,
    [subscriptionId, now],
  );
}

export async function syncGrantFeatures(db: Queryable, subscriptionId: string, grantPlan: 'hosting' | 'plus', now: Date): Promise<void> {
  if (grantPlan !== 'plus') return;
  const keys = await featureKeysOf(db, 'plus');
  for (const key of keys) {
    await db.query(
      `INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,$2,'grant',NULL,$3)
       ON CONFLICT (subscription_id, feature_key) DO NOTHING`,
      [subscriptionId, key, now],
    );
  }
}

export async function revokeGrantFeatures(db: Queryable, subscriptionId: string): Promise<void> {
  await db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND source='grant'`, [subscriptionId]);
}

interface CustomerRow { id: string; current_period_end: Date | null }

async function planCustomers(db: Queryable, planId: string): Promise<CustomerRow[]> {
  return (await db.query(
    `SELECT id, current_period_end FROM subscriptions WHERE plan_id=$1 AND status IN ${CUSTOMER_STATUSES}`,
    [planId],
  )).rows as CustomerRow[];
}

/**
 * Różnica zestawu funkcji. Zwraca liczbę subskrypcji, których wiersz uprawnień się zmieni.
 * dryRun=false wykonuje te same operacje.
 */
export async function applyFeatureSet(
  db: Queryable, planId: string, nextKeys: string[], removal: FeatureRemoval, now: Date, dryRun: boolean,
): Promise<number> {
  const known = new Set((await db.query('SELECT key FROM features')).rows.map((r) => r.key as string));
  for (const k of nextKeys) if (!known.has(k)) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'features', code: 'unknown_feature', message: `Unknown feature: ${k}` }] });
  const current = new Set(await featureKeysOf(db, planId));
  const next = new Set(nextKeys);
  const added = [...next].filter((k) => !current.has(k));
  const removed = [...current].filter((k) => !next.has(k));
  const customers = await planCustomers(db, planId);
  let affected = 0;
  for (const c of customers) {
    const rows = (await db.query(
      `SELECT feature_key, source, valid_until FROM subscription_entitlements WHERE subscription_id=$1`,
      [c.id],
    )).rows as { feature_key: string; source: FeatureSource; valid_until: Date | null }[];
    const byKey = new Map(rows.map((r) => [r.feature_key, r]));
    let touched = false;
    for (const key of added) {
      const row = byKey.get(key);
      const until = row?.valid_until ? new Date(row.valid_until).getTime() : null;
      // Aktywny grant zostaje grantem. Plan bez terminu już jest. Retained, brak wiersza i plan z terminem końca (także przyszłym) dostają source=plan od razu.
      const grantStillValid = row?.source === 'grant' && (until === null || until > now.getTime());
      const unlimitedPlan = row?.source === 'plan' && until === null;
      if (grantStillValid || unlimitedPlan) continue;
      touched = true;
      if (!dryRun) {
        await db.query(
          `INSERT INTO subscription_entitlements (subscription_id, feature_key, source, valid_until, created_at) VALUES ($1,$2,'plan',NULL,$3)
           ON CONFLICT (subscription_id, feature_key) DO UPDATE SET source='plan', valid_until=NULL
           WHERE subscription_entitlements.source <> 'grant' OR subscription_entitlements.valid_until <= $3`,
          [c.id, key, now],
        );
      }
    }
    for (const key of removed) {
      const row = byKey.get(key);
      if (!row || row.source !== 'plan') continue;
      touched = true;
      if (!dryRun) {
        if (removal === 'end_of_period') {
          const until = c.current_period_end ?? now;
          await db.query(
            `UPDATE subscription_entitlements SET valid_until=$3 WHERE subscription_id=$1 AND feature_key=$2 AND source='plan'`,
            [c.id, key, until],
          );
        } else {
          await db.query(
            `UPDATE subscription_entitlements SET source='retained', valid_until=NULL WHERE subscription_id=$1 AND feature_key=$2 AND source='plan'`,
            [c.id, key],
          );
        }
      }
    }
    if (touched) affected++;
  }
  if (!dryRun) {
    await db.query('DELETE FROM plan_features WHERE plan_id=$1 AND NOT (feature_key = ANY($2::text[]))', [planId, nextKeys]);
    for (const key of nextKeys) {
      await db.query(
        `INSERT INTO plan_features (plan_id, feature_key, edited_at, edited_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET edited_at=EXCLUDED.edited_at, edited_by=EXCLUDED.edited_by`,
        [planId, key, now, null],
      );
    }
  }
  return affected;
}

// ------------------------------------------------------------------------------------------------ odczyt publiczny

export interface FeatureView { key: string; labelPl: string; labelEn: string }

async function featuresByPlan(db: Queryable): Promise<Map<string, FeatureView[]>> {
  const rows = (await db.query(
    `SELECT pf.plan_id, f.key, f.label_pl, f.label_en FROM plan_features pf JOIN features f ON f.key=pf.feature_key ORDER BY f.key`,
  )).rows as { plan_id: string; key: string; label_pl: string; label_en: string }[];
  const map = new Map<string, FeatureView[]>();
  for (const r of rows) {
    const list = map.get(r.plan_id) ?? [];
    list.push({ key: r.key, labelPl: r.label_pl, labelEn: r.label_en });
    map.set(r.plan_id, list);
  }
  return map;
}

export async function publicPlanItems(db: Queryable, testModeFreeOnly: boolean, purchasable: (stripePriceId: string | null) => boolean) {
  const plans = (await db.query(`SELECT * FROM plans WHERE is_active ORDER BY sort_order, id`)).rows as PlanRow[];
  const prices = (await db.query(`SELECT * FROM plan_prices WHERE price_minor > 0`)).rows as { plan_id: string; interval: string; currency: string; price_minor: number; stripe_price_id: string | null }[];
  const feats = await featuresByPlan(db);
  const days = await trialDaysOf(db);
  const items = [];
  for (const p of plans) {
    const cells = prices.filter((c) => c.plan_id === p.id);
    if (testModeFreeOnly && p.tier !== 'trial') continue;
    if (p.tier !== 'trial' && cells.length === 0) continue;
    const nested: Record<string, Record<string, { priceMinor: number; purchasable: boolean }>> = {};
    for (const c of cells) {
      nested[c.interval] ??= {};
      nested[c.interval]![c.currency] = { priceMinor: c.price_minor, purchasable: purchasable(c.stripe_price_id) };
    }
    items.push({
      id: p.id,
      name: p.name,
      description: p.description ?? '',
      tier: p.tier,
      intervals: p.intervals ?? [],
      sortOrder: p.sort_order,
      recommended: p.recommended,
      trialDays: p.tier === 'trial' ? days : null,
      maxInstances: p.max_instances,
      features: feats.get(p.id) ?? [],
      prices: nested,
    });
  }
  return items;
}

// ------------------------------------------------------------------------------------------------ admin

const priceInput = z.object({
  interval: z.enum(['month', 'year']),
  currency: z.enum(CURRENCIES),
  priceMinor: z.number().int().min(0).max(1_000_000),
});

export const planPatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  active: z.boolean().optional(),
  recommended: z.boolean().optional(),
  trialDays: z.number().int().min(1).max(90).optional(),
  prices: z.array(priceInput).max(12).optional(),
  features: z.array(z.string().min(1).max(40)).max(40).optional(),
  featureRemoval: z.enum(['retain', 'end_of_period']).optional(),
}).strict();

export const featurePreviewBody = z.object({
  features: z.array(z.string().min(1).max(40)).max(40),
  featureRemoval: z.enum(['retain', 'end_of_period']).optional(),
}).strict();

async function priceTree(db: Queryable, planId: string) {
  const rows = (await db.query('SELECT * FROM plan_prices WHERE plan_id=$1 ORDER BY interval, currency', [planId])).rows as {
    interval: string; currency: string; price_minor: number; stripe_price_id: string | null; edited_at: Date | null; legacy_id: string | null;
  }[];
  const prices: Record<string, Record<string, { priceMinor: number; stripePriceId: string | null; editedAt: Date | null; legacyId: string | null }>> = {};
  for (const r of rows) {
    prices[r.interval] ??= {};
    prices[r.interval]![r.currency] = { priceMinor: r.price_minor, stripePriceId: r.stripe_price_id, editedAt: r.edited_at, legacyId: r.legacy_id };
  }
  const hint: Record<string, number | null> = {};
  for (const cur of CURRENCIES) {
    const month = prices.month?.[cur]?.priceMinor;
    hint[cur] = month && month > 0 ? yearlyHintMinor(month) : null;
  }
  return { prices, yearlyHintMinor: hint };
}

export async function adminPlanView(ctx: Ctx, id: string) {
  const p = await planById(ctx.db, id);
  if (!p) return undefined;
  const tree = await priceTree(ctx.db, id);
  const feats = (await featuresByPlan(ctx.db)).get(id) ?? [];
  const subscribers = Number((await ctx.db.query(
    `SELECT count(*)::int AS n FROM subscriptions WHERE plan_id=$1 AND status IN ('active','past_due','provisioning')`,
    [id],
  )).rows[0].n);
  return {
    id: p.id, name: p.name, description: p.description ?? '', tier: p.tier, active: p.is_active, recommended: p.recommended,
    sortOrder: p.sort_order, intervals: p.intervals ?? [], planVersion: p.plan_version,
    trialDays: p.tier === 'trial' ? await trialDaysOf(ctx.db) : null,
    features: feats, ...tree, subscribers, editedAt: p.edited_at,
    minPriceMinor: p.tier === 'trial' ? 0 : null,
  };
}

export async function adminPlans(ctx: Ctx) {
  const ids = (await ctx.db.query('SELECT id FROM plans ORDER BY sort_order, id')).rows.map((r) => r.id as string);
  const items = [];
  for (const id of ids) items.push(await adminPlanView(ctx, id));
  return { items };
}

export async function adminUpdatePlan(ctx: Ctx, adminId: string, id: string, b: z.infer<typeof planPatch>) {
  const p = await planById(ctx.db, id);
  if (!p) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  const errors: { field: string; code: string; message: string }[] = [];
  if (b.trialDays !== undefined && p.tier !== 'trial') errors.push({ field: 'trialDays', code: 'not_trial', message: 'Only the trial plan has a length in days' });
  if (b.prices && p.tier === 'trial') errors.push({ field: 'prices', code: 'trial_plan', message: 'The trial plan stays free' });
  if (b.prices && p.tier === 'plus' && b.prices.some((x) => x.interval === 'month')) {
    throw new ProblemError(422, 'plus_yearly_only', 'Plus has no monthly price', { interval: 'month' });
  }
  if (b.prices && p.tier !== 'trial') {
    for (const cell of b.prices) {
      if (cell.priceMinor > 0 && cell.priceMinor < minCharge(cell.currency)) {
        errors.push({ field: 'prices', code: 'too_small', message: `At least ${minCharge(cell.currency)} (provider minimum) for ${cell.currency}` });
      }
    }
  }
  if (errors.length) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors });

  const now = ctx.clock.now();
  let versionBump = false;
  if (b.prices && p.tier !== 'trial') {
    for (const cell of b.prices) {
      const prev = (await ctx.db.query(
        'SELECT price_minor FROM plan_prices WHERE plan_id=$1 AND interval=$2 AND currency=$3',
        [id, cell.interval, cell.currency],
      )).rows[0] as { price_minor: number } | undefined;
      const changed = !prev || prev.price_minor !== cell.priceMinor;
      await ctx.db.query(
        `INSERT INTO plan_prices (plan_id, interval, currency, price_minor, stripe_price_id, edited_at, edited_by)
         VALUES ($1,$2,$3,$4,NULL,$5,$6)
         ON CONFLICT (plan_id, interval, currency) DO UPDATE SET
           price_minor=EXCLUDED.price_minor,
           stripe_price_id = CASE WHEN plan_prices.price_minor IS DISTINCT FROM EXCLUDED.price_minor THEN NULL ELSE plan_prices.stripe_price_id END,
           edited_at=EXCLUDED.edited_at, edited_by=EXCLUDED.edited_by`,
        [id, cell.interval, cell.currency, cell.priceMinor, now, adminId],
      );
      if (changed) versionBump = true;
    }
  }
  if (b.trialDays !== undefined && b.trialDays !== await trialDaysOf(ctx.db)) {
    await ctx.db.query(
      `INSERT INTO admin_settings (key, value, updated_at, updated_by) VALUES ('trial_days', to_jsonb($1::int), $2, $3)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
      [b.trialDays, now, adminId],
    );
    versionBump = true;
  }
  if (b.features) {
    const before = (await featureKeysOf(ctx.db, id)).join(',');
    const removal = b.featureRemoval ?? 'retain';
    await applyFeatureSet(ctx.db, id, b.features, removal, now, false);
    await ctx.db.query('UPDATE plan_features SET edited_at=$2, edited_by=$3 WHERE plan_id=$1', [id, now, adminId]);
    if (before !== [...b.features].sort().join(',')) versionBump = true;
  }
  const intervals = b.prices && p.tier !== 'trial'
    ? [...new Set([...(p.intervals ?? []), ...b.prices.filter((c) => c.priceMinor > 0).map((c) => c.interval)])]
    : null;
  await ctx.db.query(
    `UPDATE plans SET
       name=COALESCE($2, name), description=COALESCE($3, description), is_active=COALESCE($4, is_active), active=COALESCE($4, active),
       recommended=COALESCE($5, recommended), intervals=COALESCE($6, intervals),
       plan_version = plan_version + $7, edited_at=$8, edited_by=$9
     WHERE id=$1`,
    [id, b.name ?? null, b.description ?? null, b.active ?? null, b.recommended ?? null, intervals, versionBump ? 1 : 0, now, adminId],
  );
  await audit(ctx.db, now, {
    actorType: 'admin', actorId: adminId, action: 'admin.plan.updated', entityType: 'plan', entityId: id,
    meta: {
      ...(b.name ? { name: b.name } : {}),
      ...(b.active !== undefined ? { active: b.active } : {}),
      ...(b.trialDays !== undefined ? { trialDays: b.trialDays } : {}),
      ...(b.prices ? { prices: b.prices } : {}),
      ...(b.features ? { features: b.features, featureRemoval: b.featureRemoval ?? 'retain' } : {}),
    },
  });
  return (await adminPlanView(ctx, id))!;
}

export async function adminPreviewFeatures(ctx: Ctx, id: string, features: string[], removal: FeatureRemoval) {
  const p = await planById(ctx.db, id);
  if (!p) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  const affectedCustomers = await applyFeatureSet(ctx.db, id, features, removal, ctx.clock.now(), true);
  return { affectedCustomers };
}

/** Czy kod promocyjny pasuje do tej oferty (stare id albo id katalogu). */
export function promoMatchesPlan(planIds: string[] | null, offer: PlanOffer): boolean {
  if (!planIds?.length) return true;
  return planIds.includes(offer.catalogId) || planIds.includes(offer.publicId) || (!!offer.legacyId && planIds.includes(offer.legacyId));
}
