import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { promoMatchesPlan, resolveOffer, type PlanOffer } from './plans.js';

/*
 * Cennik (panel admina) i kody promocyjne.
 * - Admin zmienia cenę / nazwę / aktywność planu i długość okresu próbnego. Nowa cena obowiązuje od nowych płatności;
 *   subskrypcje cykliczne zostają na cenie z chwili zakupu (subscriptions.locked_price_minor – webhook ją przyjmuje).
 *   Zmiana ceny czyści stripe_price_id: Checkout dostaje cenę wprost (price_data), więc nie trzeba ręcznie tworzyć cen w Stripe.
 * - Kod promocyjny: procent (1–90%) albo kwota w walucie, opcjonalnie tylko dla wybranych planów, limit użyć i data
 *   ważności. Działa raz na konto i tylko na PIERWSZĄ płatność (zakup, przejście z okresu próbnego, ręczne odnowienie);
 *   kolejne odnowienia cykliczne są w pełnej cenie. Po rabacie płatność nie może spaść poniżej minimum dostawcy.
 */

/** najmniejsza kwota płatności u Stripe (jednostki minor) */
const MIN_CHARGE: Record<string, number> = { EUR: 50, PLN: 200, USD: 50, GBP: 30, CHF: 50, CZK: 1500 };
export const minCharge = (currency: string) => MIN_CHARGE[currency.toUpperCase()] ?? 50;

interface PromoRow {
  code: string; percent_off: number | null; amount_off_minor: number | null; currency: string | null; plan_ids: string[] | null;
  max_redemptions: number | null; redemptions: number; valid_until: Date | null; active: boolean; note: string | null; created_at: Date;
}
interface PlanLike { id: string; price_minor: number; currency: string; catalogId?: string; legacyId?: string | null; publicId?: string; tier?: string }

const normCode = (c: string) => c.trim().toUpperCase();
/** jak długo otwarta płatność z kodem trzyma miejsce w limicie użyć – tyle, ile żyje sesja Checkout */
export const promoHoldMs = (ctx: Ctx) => ctx.config.checkoutTtlHours * 3_600_000;
const reject = (reason: string, msg: string): never => {
  throw new ProblemError(422, 'promo_invalid', msg, { errors: [{ field: 'promoCode', code: reason, message: msg }] });
};

/**
 * Otwarte płatności z kodem innych kont – trzymają miejsce w limicie użyć, dopóki żyje ich sesja Checkout
 * (`holdMs` = CHECKOUT_TTL_HOURS). Starsza rezerwacja już nie blokuje; gdyby mimo to została zapłacona – markPromoUsed.
 */
async function heldByOthers(q: Queryable, code: string, accountId: string | null, now: Date, holdMs: number): Promise<number> {
  return (await q.query(
    `SELECT count(*)::int AS n FROM promo_redemptions WHERE code=$1 AND status='pending' AND created_at > $2 AND ($3::uuid IS NULL OR account_id <> $3)`,
    [code, new Date(now.getTime() - holdMs), accountId],
  )).rows[0].n as number;
}
const usedUp = async (q: Queryable, p: PromoRow, accountId: string | null, now: Date, holdMs: number) =>
  p.max_redemptions !== null && p.redemptions + (await heldByOthers(q, p.code, accountId, now, holdMs)) >= p.max_redemptions;

/** rabat kodu dla planu (bez zapisu); odrzucony → 422 promo_invalid z powodem w errors[0].code */
export async function quotePromo(q: Queryable, now: Date, accountId: string | null, rawCode: string, plan: PlanLike, holdMs: number) {
  const code = normCode(rawCode);
  const p = (await q.query('SELECT * FROM promo_codes WHERE code=$1', [code])).rows[0] as PromoRow | undefined;
  if (!p || !p.active) return reject('not_found', 'This code does not exist or is no longer active');
  if (p.valid_until && new Date(p.valid_until).getTime() <= now.getTime()) return reject('expired', 'This code has expired');
  if (await usedUp(q, p, accountId, now, holdMs)) return reject('used_up', 'This code has been used up');
  if (plan.price_minor <= 0) return reject('plan', 'This code is not valid for this plan');
  const offerLike = {
    catalogId: plan.catalogId ?? plan.id, publicId: plan.publicId ?? plan.id, legacyId: plan.legacyId ?? null,
    priceMinor: plan.price_minor, currency: plan.currency, tier: plan.tier ?? 'standard',
  } as PlanOffer;
  if (!promoMatchesPlan(p.plan_ids, offerLike)) return reject('plan', 'This code is not valid for this plan');
  if (p.amount_off_minor !== null && p.currency !== plan.currency) return reject('currency', 'This code is for another currency');
  // bez konta (zamówienie przed rejestracją) ten warunek sprawdza dopiero checkout
  const used = accountId ? (await q.query(`SELECT 1 FROM promo_redemptions WHERE code=$1 AND account_id=$2 AND status='used'`, [code, accountId])).rowCount : 0;
  if (used) return reject('already_used', 'You have already used this code');
  const discount = p.percent_off !== null ? Math.round((plan.price_minor * p.percent_off) / 100) : p.amount_off_minor!;
  const amount = plan.price_minor - discount;
  if (amount < minCharge(plan.currency)) return reject('too_large', 'The discount is larger than this payment allows');
  return { code, percentOff: p.percent_off, discountMinor: discount, amountMinor: amount, priceMinor: plan.price_minor, currency: plan.currency };
}
export type PromoQuote = Awaited<ReturnType<typeof quotePromo>>;

/**
 * Płatność z kodem otwierana: rezerwacja (pending) na konto i subskrypcję – PRZED sesją u dostawcy; ponowna próba
 * nadpisuje rezerwację. Wywołujący trzyma transakcję: wiersz kodu pod FOR UPDATE szereguje równoległe checkouty, więc
 * ostatnie miejsce w limicie (zużyte + otwarte rezerwacje innych kont) dostaje tylko jeden. Kolejność blokad jak
 * w markPromoUsed (kod → rezerwacja). Zwraca true, gdy rezerwacja jest nowa (do zwolnienia, jeśli sesja się nie uda).
 */
export async function reservePromo(tx: Queryable, now: Date, accountId: string, subscriptionId: string, quote: PromoQuote, holdMs: number): Promise<boolean> {
  const p = (await tx.query('SELECT * FROM promo_codes WHERE code=$1 FOR UPDATE', [quote.code])).rows[0] as PromoRow | undefined;
  if (!p || !p.active) return reject('not_found', 'This code does not exist or is no longer active');
  if (p.valid_until && new Date(p.valid_until).getTime() <= now.getTime()) return reject('expired', 'This code has expired');
  if (await usedUp(tx, p, accountId, now, holdMs)) return reject('used_up', 'This code has been used up');
  const r = await tx.query(
    `INSERT INTO promo_redemptions(code, account_id, subscription_id, discount_minor, currency, status, created_at) VALUES ($1,$2,$3,$4,$5,'pending',$6)
     ON CONFLICT (code, account_id) DO UPDATE SET subscription_id=EXCLUDED.subscription_id, discount_minor=EXCLUDED.discount_minor,
       currency=EXCLUDED.currency, created_at=EXCLUDED.created_at WHERE promo_redemptions.status = 'pending'
     RETURNING (xmax = 0) AS inserted`,
    [quote.code, accountId, subscriptionId, quote.discountMinor, quote.currency, now],
  );
  if (!r.rowCount) return reject('already_used', 'You have already used this code');
  return r.rows[0].inserted as boolean;
}

/** sesja u dostawcy nie powstała – nowa rezerwacja nie trzyma miejsca w limicie */
export async function releasePromo(q: Queryable, accountId: string, subscriptionId: string, code: string) {
  await q.query(`DELETE FROM promo_redemptions WHERE code=$1 AND account_id=$2 AND subscription_id=$3 AND status='pending'`, [code, accountId, subscriptionId]);
}

/**
 * Webhook wpłaty: rezerwacja tej subskrypcji → użyta, licznik kodu +1 – warunkowo, nigdy ponad max_redemptions.
 * Wpłata po wyczerpaniu limitu (np. stara sesja zapłacona po CHECKOUT_TTL_HOURS) jest przyjęta – klient zapłacił
 * cenę z rabatem, a kod zostaje zużyty na tym koncie – ale trafia do audytu `promo.over_limit`.
 */
export async function markPromoUsed(q: Queryable, subscriptionId: string, now: Date) {
  const codes = (await q.query(`SELECT code FROM promo_redemptions WHERE subscription_id=$1 AND status='pending' ORDER BY code`, [subscriptionId])).rows as { code: string }[];
  for (const { code } of codes) {
    const p = (await q.query('SELECT max_redemptions FROM promo_codes WHERE code=$1 FOR UPDATE', [code])).rows[0] as { max_redemptions: number | null } | undefined;
    const used = await q.query(
      `UPDATE promo_redemptions SET status='used', used_at=$3 WHERE subscription_id=$1 AND code=$2 AND status='pending' RETURNING account_id`,
      [subscriptionId, code, now],
    );
    if (!used.rowCount || !p) continue;
    const inc = await q.query('UPDATE promo_codes SET redemptions = redemptions + 1 WHERE code=$1 AND (max_redemptions IS NULL OR redemptions < max_redemptions)', [code]);
    if (!inc.rowCount) {
      await audit(q, now, {
        actorType: 'provider', action: 'promo.over_limit', entityType: 'promo_code', entityId: code,
        meta: { subscriptionId, accountId: used.rows[0].account_id, maxRedemptions: p.max_redemptions },
      });
    }
  }
}

// ------------------------------------------------------------------------------------------------ klient

export const promoCheckBody = z.object({
  code: z.string().trim().min(1).max(40),
  planId: z.string().min(1).max(64),
  interval: z.enum(['month', 'year']).optional(),
  currency: z.enum(['EUR', 'PLN', 'USD']).optional(),
}).strict();

/** POST /v1/promo/check – podgląd ceny z kodem przed płatnością (publiczne: zamówienie zaczyna się przed rejestracją) */
export async function checkPromo(ctx: Ctx, accountId: string | null, b: z.infer<typeof promoCheckBody>) {
  const offer = await resolveOffer(ctx.db, { planId: b.planId, interval: b.interval, currency: b.currency });
  if (!offer || !offer.active) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  return quotePromo(ctx.db, ctx.clock.now(), accountId, b.code, {
    id: offer.publicId, price_minor: offer.priceMinor, currency: offer.currency, catalogId: offer.catalogId, legacyId: offer.legacyId, publicId: offer.publicId, tier: offer.tier,
  }, promoHoldMs(ctx));
}

// Cennik w panelu: jeden plan = jeden moduł (src/services/plans.ts).
export { adminPlans, adminPreviewFeatures, adminUpdatePlan, featurePreviewBody, planPatch } from './plans.js';

// ------------------------------------------------------------------------------------------------ admin: kody promocyjne

export const promoCreateBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,32}$/),
  percentOff: z.number().int().min(1).max(90).optional(),
  amountOffMinor: z.number().int().min(1).max(1_000_000).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  planIds: z.array(z.string().min(1).max(64)).max(20).optional(),
  maxRedemptions: z.number().int().min(1).max(100_000).optional(),
  validUntil: z.string().datetime().optional(),
  note: z.string().trim().max(200).optional(),
}).strict().refine((b) => (b.percentOff === undefined) !== (b.amountOffMinor === undefined), { message: 'Give either percentOff or amountOffMinor', path: ['percentOff'] })
  .refine((b) => b.amountOffMinor === undefined || !!b.currency, { message: 'A fixed discount needs a currency', path: ['currency'] });
export const promoPatch = z.object({ active: z.boolean() }).strict();

const promoView = (p: PromoRow) => ({
  code: p.code, percentOff: p.percent_off, amountOffMinor: p.amount_off_minor, currency: p.currency, planIds: p.plan_ids,
  maxRedemptions: p.max_redemptions, redemptions: p.redemptions, validUntil: p.valid_until, active: p.active, note: p.note, createdAt: p.created_at,
});

export async function adminPromoCodes(ctx: Ctx) {
  const rows = (await ctx.db.query('SELECT * FROM promo_codes ORDER BY active DESC, created_at DESC LIMIT 200')).rows as PromoRow[];
  return { items: rows.map(promoView) };
}

/** POST /v1/admin/promo-codes */
export async function adminCreatePromo(ctx: Ctx, adminId: string, b: z.infer<typeof promoCreateBody>) {
  const now = ctx.clock.now();
  if (b.validUntil && Date.parse(b.validUntil) <= now.getTime()) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'validUntil', code: 'past', message: 'The end date is in the past' }] });
  if (b.planIds?.length) {
    const known = (await ctx.db.query(
      `SELECT id FROM (
         SELECT legacy_id AS id FROM plan_prices WHERE legacy_id IS NOT NULL AND price_minor > 0
         UNION SELECT plan_id FROM plan_prices WHERE price_minor > 0
       ) t WHERE id = ANY($1::text[])`,
      [b.planIds],
    )).rows.map((r) => r.id as string);
    const unknown = b.planIds.filter((x) => !known.includes(x));
    if (unknown.length) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'planIds', code: 'unknown_plan', message: `Unknown paid plan: ${unknown.join(', ')}` }] });
  }
  try {
    const r = (await ctx.db.query(
      `INSERT INTO promo_codes(code, percent_off, amount_off_minor, currency, plan_ids, max_redemptions, valid_until, note, created_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [b.code, b.percentOff ?? null, b.amountOffMinor ?? null, b.amountOffMinor !== undefined ? b.currency : null, b.planIds?.length ? b.planIds : null, b.maxRedemptions ?? null, b.validUntil ?? null, b.note || null, now, adminId],
    )).rows[0] as PromoRow;
    await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'admin.promo.created', entityType: 'promo_code', entityId: b.code, meta: { percentOff: b.percentOff ?? null, amountOffMinor: b.amountOffMinor ?? null } });
    return promoView(r);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new ProblemError(409, 'promo_exists', 'A code with this name already exists');
    throw e;
  }
}

/** PATCH /v1/admin/promo-codes/:code – włącz / wyłącz */
export async function adminUpdatePromo(ctx: Ctx, adminId: string, code: string, b: z.infer<typeof promoPatch>) {
  const r = (await ctx.db.query('UPDATE promo_codes SET active=$2 WHERE code=$1 RETURNING *', [normCode(code), b.active])).rows[0] as PromoRow | undefined;
  if (!r) throw new ProblemError(404, 'promo_not_found', 'No such code');
  await audit(ctx.db, ctx.clock.now(), { actorType: 'admin', actorId: adminId, action: b.active ? 'admin.promo.enabled' : 'admin.promo.disabled', entityType: 'promo_code', entityId: r.code });
  return promoView(r);
}
