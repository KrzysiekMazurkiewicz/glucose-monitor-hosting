import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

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
interface PlanLike { id: string; price_minor: number; currency: string }

const normCode = (c: string) => c.trim().toUpperCase();
const reject = (reason: string, msg: string): never => {
  throw new ProblemError(422, 'promo_invalid', msg, { errors: [{ field: 'promoCode', code: reason, message: msg }] });
};

/** rabat kodu dla planu (bez zapisu); odrzucony → 422 promo_invalid z powodem w errors[0].code */
export async function quotePromo(q: Queryable, now: Date, accountId: string | null, rawCode: string, plan: PlanLike) {
  const code = normCode(rawCode);
  const p = (await q.query('SELECT * FROM promo_codes WHERE code=$1', [code])).rows[0] as PromoRow | undefined;
  if (!p || !p.active) return reject('not_found', 'This code does not exist or is no longer active');
  if (p.valid_until && new Date(p.valid_until).getTime() <= now.getTime()) return reject('expired', 'This code has expired');
  if (p.max_redemptions !== null && p.redemptions >= p.max_redemptions) return reject('used_up', 'This code has been used up');
  if (plan.price_minor <= 0) return reject('plan', 'This code is not valid for this plan');
  if (p.plan_ids?.length && !p.plan_ids.includes(plan.id)) return reject('plan', 'This code is not valid for this plan');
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

/** płatność z kodem otwarta: rezerwacja (pending) na konto i subskrypcję; ponowna próba nadpisuje rezerwację */
export async function reservePromo(q: Queryable, now: Date, accountId: string, subscriptionId: string, quote: PromoQuote) {
  await q.query(
    `INSERT INTO promo_redemptions(code, account_id, subscription_id, discount_minor, currency, status, created_at) VALUES ($1,$2,$3,$4,$5,'pending',$6)
     ON CONFLICT (code, account_id) DO UPDATE SET subscription_id=EXCLUDED.subscription_id, discount_minor=EXCLUDED.discount_minor,
       currency=EXCLUDED.currency, created_at=EXCLUDED.created_at WHERE promo_redemptions.status = 'pending'`,
    [quote.code, accountId, subscriptionId, quote.discountMinor, quote.currency, now],
  );
}

/** webhook wpłaty: rezerwacja tej subskrypcji → użyta, licznik kodu +1 */
export async function markPromoUsed(q: Queryable, subscriptionId: string, now: Date) {
  const used = (await q.query(
    `UPDATE promo_redemptions SET status='used', used_at=$2 WHERE subscription_id=$1 AND status='pending' RETURNING code`,
    [subscriptionId, now],
  )).rows as { code: string }[];
  for (const u of used) await q.query('UPDATE promo_codes SET redemptions = redemptions + 1 WHERE code=$1', [u.code]);
}

// ------------------------------------------------------------------------------------------------ klient

export const promoCheckBody = z.object({ code: z.string().trim().min(1).max(40), planId: z.string().min(1).max(64) }).strict();

/** POST /v1/promo/check – podgląd ceny z kodem przed płatnością (publiczne: zamówienie zaczyna się przed rejestracją) */
export async function checkPromo(ctx: Ctx, accountId: string | null, b: z.infer<typeof promoCheckBody>) {
  const plan = (await ctx.db.query('SELECT id, price_minor, currency FROM plans WHERE id=$1 AND active', [b.planId])).rows[0] as PlanLike | undefined;
  if (!plan) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  return quotePromo(ctx.db, ctx.clock.now(), accountId, b.code, plan);
}

// ------------------------------------------------------------------------------------------------ admin: cennik

export const planPatch = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  priceMinor: z.number().int().min(0).max(1_000_000).optional(),
  active: z.boolean().optional(),
  /** tylko plan za 0 rozliczany w dniach (okres próbny): długość w dniach */
  trialDays: z.number().int().min(1).max(90).optional(),
}).strict();

export async function adminPlans(ctx: Ctx) {
  const rows = (await ctx.db.query(
    `SELECT p.*, (SELECT count(*)::int FROM subscriptions s WHERE s.plan_id = p.id AND s.status IN ('active','past_due','provisioning')) AS subscribers
       FROM plans p ORDER BY p.sort_order, p.id`,
  )).rows;
  return {
    items: rows.map((p) => ({
      id: p.id, name: p.name, priceMinor: p.price_minor, currency: p.currency, interval: p.interval, intervalCount: p.interval_count,
      active: p.active, trial: p.price_minor === 0, subscribers: p.subscribers, editedAt: p.edited_at, minPriceMinor: p.price_minor === 0 ? 0 : minCharge(p.currency),
    })),
  };
}

/** PUT /v1/admin/plans/:id – cena / nazwa / aktywność / długość okresu próbnego */
export async function adminUpdatePlan(ctx: Ctx, adminId: string, id: string, b: z.infer<typeof planPatch>) {
  const p = (await ctx.db.query('SELECT * FROM plans WHERE id=$1', [id])).rows[0];
  if (!p) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  const trial = p.price_minor === 0;
  const errors: { field: string; code: string; message: string }[] = [];
  if (b.priceMinor !== undefined) {
    if (trial && b.priceMinor !== 0) errors.push({ field: 'priceMinor', code: 'trial_plan', message: 'The trial plan stays free – create a paid plan instead' });
    if (!trial && b.priceMinor < minCharge(p.currency)) errors.push({ field: 'priceMinor', code: 'too_small', message: `At least ${minCharge(p.currency)} (provider minimum)` });
  }
  if (b.trialDays !== undefined && !(trial && p.interval === 'day')) errors.push({ field: 'trialDays', code: 'not_trial', message: 'Only the trial plan has a length in days' });
  if (errors.length) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors });
  const now = ctx.clock.now();
  const priceChanged = b.priceMinor !== undefined && b.priceMinor !== p.price_minor;
  await ctx.db.query(
    `UPDATE plans SET name=COALESCE($2, name), price_minor=COALESCE($3, price_minor), active=COALESCE($4, active), interval_count=COALESCE($5, interval_count),
       stripe_price_id = CASE WHEN $6 THEN NULL ELSE stripe_price_id END, edited_at=$7, edited_by=$8 WHERE id=$1`,
    [id, b.name ?? null, b.priceMinor ?? null, b.active ?? null, b.trialDays ?? null, priceChanged, now, adminId],
  );
  await audit(ctx.db, now, {
    actorType: 'admin', actorId: adminId, action: 'admin.plan.updated', entityType: 'plan', entityId: id,
    meta: { ...(priceChanged ? { fromMinor: p.price_minor, toMinor: b.priceMinor, currency: p.currency } : {}), ...(b.active !== undefined ? { active: b.active } : {}), ...(b.trialDays !== undefined ? { trialDays: b.trialDays } : {}), ...(b.name ? { name: b.name } : {}) },
  });
  return (await adminPlans(ctx)).items.find((x) => x.id === id)!;
}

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
    const known = (await ctx.db.query('SELECT id FROM plans WHERE id = ANY($1::text[]) AND price_minor > 0', [b.planIds])).rows.map((r) => r.id as string);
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
