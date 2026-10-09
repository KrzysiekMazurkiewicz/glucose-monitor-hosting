import { promoHoldMs, quotePromo, releasePromo, reservePromo, type PromoQuote } from './promo.js';
import { accessOf,
  assertOrderable, limitRetainedToPeriod, listEntitlements, materializePlanFeatures, offerFromSubscription, pendingFromOffer, publicPlanItems,
  replacePlanFeatures, resolveOffer, snapshotParams, suggestCurrency, unlimitRetained, type Currency, type PlanOffer,
} from './plans.js';
import { randomUUID } from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { withTx, type AfterCommit, type Tx } from '../db.js';
import { suspensionReasonOf, toClientStatus } from '../domain/client-status.js';
import { computeMaxInstances } from '../domain/capacity.js';
import { regionFeaturesOf } from '../domain/region-rules.js';
import { addInterval } from '../domain/time.js';
import { accountPrefsOf } from '../i18n/locale-prefs.js';
import { validateSubdomain } from '../domain/subdomain.js';
import { PaymentProviderError, type BillingMode, type PaymentMethod } from '../ports.js';
import { capacitySnapshot } from '../orchestrator/capacity.js';
import { countryForCheckout, regionForNewPerson, regionNotOpen } from './account-country.js';
import { audit } from './audit.js';
import { ProblemError, problemType } from './errors.js';
import { applyEvent, lockSub, providerSubEnded, type SubRow } from './subscriptions.js';
import { legacyView, publicInstanceUrl } from './instance-address.js';
import { instanceHost, instanceUrl } from './instance-spec.js';
import { checkoutReturnUrl } from './urls.js';
import { activePlanCurrencies, assertCurrencySupported, assertMethodAvailable, availableMethods, methodCurrencies, methodMode } from './payment-methods.js';
import { assertValidInstanceSettings, disabledAlarmKeys, disablesLowAlarm, type InstanceSettings } from './ns-settings.js';
import { activeGrantOf, activeGrantSql } from './grants.js';
import { eraseAccount } from './retention.js';
import { serviceState } from './system-status.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

export interface CheckoutInput {
  planId: string;
  /** Gdy planId to id katalogu (standard/plus), a nie stare id ceny. */
  interval?: 'month' | 'year';
  currency?: 'EUR' | 'PLN' | 'USD';
  subdomain: string;
  apiSecret: string;
  settings: { units?: 'mg/dl' | 'mmol'; timezone?: string; language?: string };
  method: PaymentMethod;
  /** Whitelista ustawień Nightscout (zwalidowana w API). Nadrzędna wobec `settings.units`. */
  instanceSettings?: InstanceSettings;
  idempotencyKey?: string;
  promoCode?: string;
  /** kraj konta (ISO alfa-2, znormalizowany): zapisuje się tylko na koncie, które jeszcze go nie ma; inaczej ignorowany */
  country?: string;
}

/** 409: konto zawieszone ręcznie przez admina – płatność go nie odblokuje (eksport danych i support pozostają dostępne). */
export const suspendedByAdminProblem = (errorTypeBaseUrl: string) =>
  new ProblemError(409, 'suspended_by_admin', 'This account was suspended by an administrator; a payment will not restore it. Contact support.', { suspensionReason: 'admin', type: problemType('suspended-by-admin', errorTypeBaseUrl) });

/** Tryb rozliczania wynika z metody i configu (patrz payment-methods.ts); cena 0 (trial) => bez dostawcy. */
const promoInfo = (q: PromoQuote | null) => (q ? { code: q.code, priceMinor: q.priceMinor, discountMinor: q.discountMinor } : null);
const promoPlan = (plan: PlanOffer) => ({
  id: plan.publicId, price_minor: plan.priceMinor, currency: plan.currency, catalogId: plan.catalogId, legacyId: plan.legacyId, publicId: plan.publicId, tier: plan.tier,
});
/** sesja u dostawcy nie powstała → nowa rezerwacja kodu nie trzyma miejsca w limicie użyć */
async function withPromoReleased<T>(ctx: Ctx, fresh: boolean, accountId: string, subscriptionId: string, quote: PromoQuote | null, open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (e) {
    if (fresh && quote) await releasePromo(ctx.db, accountId, subscriptionId, quote.code);
    throw e;
  }
}

export function billingModeFor(ctx: Ctx, method: PaymentMethod, currency: string, priceMinor: number): BillingMode {
  if (priceMinor === 0) return 'manual_renewal'; // trial/free: brak subskrypcji u dostawcy
  return methodMode(ctx, method, currency);
}

export interface PaymentInfo {
  method: PaymentMethod | 'none';
  provider: string | null;
  billingMode: BillingMode;
  /** Tylko dla BLIK: recurring | manual_renewal (jednorazowy z przypomnieniem). Dla innych metod: null. */
  blikMode: BillingMode | null;
  amountMinor: number;
  currency: string;
  checkoutUrl: string | null;
  /** kod promocyjny tej płatności: cena przed rabatem i rabat */
  promo?: { code: string; priceMinor: number; discountMinor: number } | null;
}

/**
 * Wyłączony alarm niskiego cukru to wybór klienta (nie blokujemy), ale zostawiamy ślad: `instance_settings.alarms_disabled`, meta = TYLKO nazwy kluczy alarmowych ustawionych na false.
 * Idempotentne per instancja i zestaw kluczy (ponowny checkout z tymi samymi ustawieniami nie dubluje wpisu; Idempotency-Key i tak odtwarza wynik bez ponownego zapisu).
 */
async function auditAlarmsDisabled(tx: Tx, now: Date, accountId: string, instanceId: string, s: InstanceSettings | undefined): Promise<void> {
  if (!disablesLowAlarm(s)) return;
  const meta = JSON.stringify({ keys: disabledAlarmKeys(s) });
  await tx.query(
    `INSERT INTO audit_log(at, actor_type, actor_id, action, entity_type, entity_id, meta)
     SELECT $1, 'customer', $2, 'instance_settings.alarms_disabled', 'instance', $3, $4::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE action='instance_settings.alarms_disabled' AND entity_type='instance' AND entity_id=$3 AND meta=$4::jsonb)`,
    [now, accountId, instanceId, meta],
  );
}

/** Publiczne możliwości płatności. `currencies`: dla każdej dostępnej metody waluty, w których backend ją przyjmie (waluty aktywnych planów zawężone ograniczeniem metody). Ceny/plany: GET /v1/plans, metody z trybem: GET /v1/payment-methods. */
export async function billingCapabilities(ctx: Ctx) {
  const planCurrencies = await activePlanCurrencies(ctx);
  const currencies: Record<string, string[]> = {};
  for (const m of availableMethods(ctx)) currencies[m] = methodCurrencies(m, planCurrencies);
  return {
    methods: availableMethods(ctx),
    currencies,
    blikMode: (ctx.config.blikRecurringEnabled ? 'recurring' : 'manual_renewal') as BillingMode,
    reminderDays: [...ctx.config.reminderDays],
  };
}

export async function publicPlans(ctx: Ctx, hint: { currency?: Currency; country?: string; acceptLanguage?: string } = {}) {
  const suggestedCurrency = hint.currency ?? suggestCurrency(hint.country, hint.acceptLanguage);
  const items = await publicPlanItems(ctx.db, ctx.config.freePlanOnlyTestMode, (id) => ctx.payments.purchasablePrice(id));
  return { suggestedCurrency, items };
}

export async function subdomainAvailability(ctx: Ctx, raw: string) {
  const v = validateSubdomain(raw, ctx.config.reservedSubdomainsExtra, ctx.config.instanceHostSuffix);
  if (!v.ok) return { name: raw.toLowerCase(), available: false as const, reason: v.reason };
  const r = await ctx.db.query('SELECT 1 FROM instances WHERE subdomain=$1', [v.name]);
  return r.rowCount ? { name: v.name, available: false as const, reason: 'taken' as const } : { name: v.name, available: true as const };
}

export async function publicStatus(ctx: Ctx) {
  const cap = await capacitySnapshot(ctx);
  const h = (await ctx.db.query(`SELECT count(*) FILTER (WHERE health_ok) AS online, count(*) FILTER (WHERE health_ok = false) AS offline FROM instances WHERE status='running'`)).rows[0];
  const instances = { online: Number(h.online), offline: Number(h.offline) };
  const s = await serviceState(ctx, instances);
  return {
    status: s.status,
    beta: true,
    capacity: { total: cap.total, taken: cap.used, free: cap.free },
    instances,
    components: s.components,
    checkedAt: ctx.clock.now().toISOString(),
  };
}

/** `country`: skąd chętny (popyt per kraj przed otwarciem regionu); wpis, który kraju jeszcze nie ma, dostaje go z ponownego zapisu tego samego e-maila. */
export async function joinWaitlist(ctx: Ctx, i: { email: string; planId?: string; locale: string; country?: string }) {
  const now = ctx.clock.now();
  await ctx.db.query(
    `INSERT INTO waitlist(email, plan_id, locale, source, consent_at, created_at, country) VALUES ($1,$2,$3,'web',$4,$4,$5)
     ON CONFLICT (lower(email)) DO UPDATE SET country = EXCLUDED.country WHERE waitlist.country IS NULL AND EXCLUDED.country IS NOT NULL`,
    [i.email, i.planId ?? null, i.locale, now, i.country ?? null],
  );
  const r = (await ctx.db.query(
    `SELECT (SELECT count(*) FROM waitlist w2 WHERE w2.id <= w.id AND w2.invited_at IS NULL)::int AS position FROM waitlist w WHERE lower(email)=lower($1)`,
    [i.email],
  )).rows[0];
  return { position: r.position as number }; // zawsze 200/202, bez ujawniania czy email już był (pozycja dotyczy tylko podanego emaila)
}

// ------------------------------------------------------------------------------------------------ wybór subskrypcji (wiele instancji na konto)
/**
 * Konto może mieć kilka instancji Nightscout – każda to osobna subskrypcja. `subscriptionId` (z `?subscriptionId=`) wybiera jedną z nich;
 * bez niego: „główna” = najnowsza poza porzuconym checkoutem (pending_payment wygrywa tylko, gdy nie ma innej) – rozpoczęte i niedokończone
 * zamówienie kolejnej instancji nie przejmuje panelu. Osoba usuwana przez klienta (scheduled_deletion + gdpr) nie jest „główna”:
 * znika z panelu od razu, wiersz zostaje do purge. Zawsze zawężone do account_id z sesji – cudze id => 404, nie IDOR.
 */
export async function findLiveSub(db: Pick<Ctx['db'], 'query'>, accountId: string, subscriptionId?: string, forUpdate = false): Promise<SubRow | undefined> {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const r = subscriptionId
    ? await db.query(`SELECT * FROM subscriptions WHERE id=$1 AND account_id=$2 AND status <> 'deleted'${lock}`, [subscriptionId, accountId])
    : await db.query(
        `SELECT * FROM subscriptions WHERE account_id=$1 AND ${liveSubscriptionSql('')} ORDER BY (status = 'pending_payment'), created_at DESC, id DESC LIMIT 1${lock}`,
        [accountId],
      );
  return r.rows[0] as SubRow | undefined;
}

// ------------------------------------------------------------------------------------------------ checkout
export async function checkout(ctx: Ctx, accountId: string, input: CheckoutInput) {
  if (!ctx.config.freePlanOnlyTestMode) assertMethodAvailable(ctx, input.method); // tryb testowy: tylko plan darmowy, metoda płatności bez znaczenia
  // jednostki progów: instanceSettings.units ?? settings.units ?? mg/dl; błąd semantyczny => 422 invalid_instance_settings (przed jakimkolwiek zapisem)
  assertValidInstanceSettings(input.instanceSettings, input.instanceSettings?.units ?? input.settings.units ?? 'mg/dl');
  // instanceSettings.units (jeśli podane) nadpisuje settings.units – jedno źródło prawdy o jednostkach
  const settings: Record<string, unknown> = { ...input.settings, ...(input.instanceSettings?.units ? { units: input.instanceSettings.units } : {}), ...(input.instanceSettings ? { instanceSettings: input.instanceSettings } : {}) };
  const existing = (await ctx.db.query(`SELECT status, suspended_by_admin FROM subscriptions WHERE account_id=$1 AND status <> 'deleted'`, [accountId])).rows;
  if (existing.some((x) => suspensionReasonOf(x) === 'admin')) throw suspendedByAdminProblem(ctx.config.errorTypeBaseUrl); // przed walidacją planu: płatność niczego nie odblokuje
  const plan = assertOrderable(await resolveOffer(ctx.db, { planId: input.planId, interval: input.interval, currency: input.currency }), ctx.config.freePlanOnlyTestMode);
  if (plan.tier !== 'trial' && !ctx.payments.purchasablePrice(plan.stripePriceId)) {
    throw new ProblemError(422, 'price_not_purchasable', 'This price cannot be purchased', { interval: plan.interval, currency: plan.currency });
  }
  if (plan.priceMinor > 0) assertCurrencySupported(input.method, plan.currency); // plan za 0 (trial) nie wymaga płatności – metoda bez znaczenia
  const quote = input.promoCode && plan.priceMinor > 0 ? await quotePromo(ctx.db, ctx.clock.now(), accountId, input.promoCode, promoPlan(plan), promoHoldMs(ctx)) : null;
  const sd = validateSubdomain(input.subdomain, ctx.config.reservedSubdomainsExtra, ctx.config.instanceHostSuffix);
  if (!sd.ok) throw new ProblemError(422, 'subdomain_invalid', `Subdomain is not allowed: ${sd.reason}`, { reason: sd.reason });
  const cap = await capacitySnapshot(ctx);
  const mode = billingModeFor(ctx, input.method, plan.currency, plan.priceMinor);
  const snap = snapshotParams(plan);
  const now = ctx.clock.now();

  const acc = (await ctx.db.query('SELECT id, email, provider_customer_id, email_verified_at FROM accounts WHERE id=$1', [accountId])).rows[0];
  if (!acc.email_verified_at) throw emailNotVerified();

  // 1) wiersze pending (subskrypcja + instancja) – pod FOR UPDATE na koncie (serializacja równoległych checkoutów tego samego konta);
  //    w tej samej transakcji rezerwacja kodu promocyjnego (limit użyć pod blokadą kodu, przed sesją u dostawcy)
  const { sub, instanceId, freshPromo } = await withTx(ctx.db, async (tx, after) => {
    await tx.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const all = (await tx.query(`SELECT * FROM subscriptions WHERE account_id=$1 AND status <> 'deleted' ORDER BY created_at FOR UPDATE`, [accountId])).rows as SubRow[];
    if (all.some((x) => suspensionReasonOf(x) === 'admin')) throw suspendedByAdminProblem(ctx.config.errorTypeBaseUrl);
    // kraj konta: konto bez kraju dostaje ten z zamówienia; kraj z regionu, który jeszcze nie przyjmuje osób, to 409 `region_not_open` (przed jakimkolwiek zapisem)
    const country = await countryForCheckout(ctx, tx, accountId, input.country);
    // niezapłacona instancja (zaległość / zawieszenie / retencja) – najpierw ją uregulować, dopiero potem kolejna
    if (all.some((x) => ['past_due', 'suspended'].includes(x.status) || (x.status === 'scheduled_deletion' && x.deletion_reason === 'retention')))
      throw new ProblemError(409, 'outstanding_payment', 'Settle the unpaid Nightscout instance first');
    // porzucony checkout (pending_payment) jest ponownie użyty – nie liczy się do limitu i nie zajmuje drugiego slotu
    const live = all.find((x) => x.status === 'pending_payment');
    const held = all.filter((x) => x.status !== 'pending_payment' && x.status !== 'failed' && x.status !== 'scheduled_deletion').length;
    if (!live && held >= ctx.config.maxInstancesPerAccount)
      throw new ProblemError(409, 'instance_limit_reached', `This account already has ${held} Nightscout instance(s) – the limit is ${ctx.config.maxInstancesPerAccount}`, { limit: ctx.config.maxInstancesPerAccount, current: held });
    if (!live && cap.free <= 0) throw new ProblemError(409, 'capacity_full', 'No free slots – join the waitlist', { waitlist: '/v1/waitlist' });
    // jeden okres próbny na konto (AUD-058); tryb testowy bez planów płatnych ma tylko plan darmowy, więc tam bez limitu (zostaje MAX_INSTANCES_PER_ACCOUNT).
    // Konto z aktywnym grantem zakłada okres próbny kolejnej osoby, np. drugiego dziecka (decyzja właściciela 9.10.2026).
    if (plan.tier === 'trial' && !ctx.config.freePlanOnlyTestMode && await trialUsed(tx, accountId) && !await grantedAccount(tx, accountId, now))
      throw new ProblemError(409, 'trial_already_used', 'This account has already used its free trial – choose a paid plan');
    // region danych nowej osoby: region kraju zamówienia, zapisany jawnie (nie DEFAULT kolumny); host tego procesu musi być serwerem tego regionu,
    // inaczej 409 `region_not_open` przed zapisem. Porzucony checkout (live) ma już swoją instancję i swój region.
    const region = live ? null : await regionForNewPerson(ctx, tx, country);
    try {
      if (live) {
        const inst = (await tx.query('SELECT id FROM instances WHERE subscription_id=$1', [live.id])).rows[0];
        // kwota, oferta i sesja poprzedniej próby nie przechodzą na nową (AUD-057): plan za 0 kończy się przed zapisem sesji niżej
        await tx.query(
          `UPDATE subscriptions SET plan_id=$2, legacy_plan_id=$3, billing_interval=$4, price_currency=$5, plan_version=$6,
             locked_price_minor=$7, locked_interval_count=$8, locked_feature_keys=$9, billing_mode=$10, payment_method=$11, updated_at=$12,
             expected_amount_minor=NULL, pending_offer=NULL, checkout_session_id=NULL
           WHERE id=$1`,
          [live.id, snap.planId, snap.legacyPlanId, snap.billingInterval, snap.priceCurrency, snap.planVersion, snap.lockedPriceMinor, snap.lockedIntervalCount, snap.lockedFeatureKeys, mode, plan.priceMinor === 0 ? 'none' : input.method, now],
        );
        const previous = live.checkout_session_id;
        if (previous) after(() => expireSupersededCheckout(ctx, live.id, previous));
        await replacePlanFeatures(tx, live.id, plan.featureKeys, now);
        await tx.query(`UPDATE instances SET subdomain=$2, canonical_host=$6, api_secret_enc=$3, settings=$4, updated_at=$5 WHERE id=$1`, [
          inst.id, sd.name, ctx.secretBox.encrypt(input.apiSecret, `instances.api_secret:${inst.id}`), JSON.stringify(settings), now, instanceHost(ctx.config, sd.name),
        ]);
        await auditAlarmsDisabled(tx, now, accountId, inst.id as string, input.instanceSettings);
        const freshPromo = quote ? await reservePromo(tx, now, accountId, live.id, quote, promoHoldMs(ctx)) : false;
        return { sub: { ...live, billing_mode: mode } as SubRow, instanceId: inst.id as string, freshPromo };
      }
      const s = (await tx.query(
        `INSERT INTO subscriptions(account_id, plan_id, legacy_plan_id, billing_interval, price_currency, plan_version, locked_price_minor, locked_interval_count, locked_feature_keys, status, provider, billing_mode, payment_method, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending_payment',$10,$11,$12,$13,$13) RETURNING *`,
        [accountId, snap.planId, snap.legacyPlanId, snap.billingInterval, snap.priceCurrency, snap.planVersion, snap.lockedPriceMinor, snap.lockedIntervalCount, snap.lockedFeatureKeys, ctx.payments.name, mode, plan.priceMinor === 0 ? 'none' : input.method, now],
      )).rows[0] as SubRow;
      await materializePlanFeatures(tx, s.id, plan.featureKeys, now);
      const iid = randomUUID();
      await tx.query(
        `INSERT INTO instances(id, account_id, subscription_id, subdomain, canonical_host, status, api_secret_enc, settings, mem_limit_mb, host_id, data_region, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'requested',$6,$7,$8,$9,$10,$11,$11)`,
        [iid, accountId, s.id, sd.name, instanceHost(ctx.config, sd.name), ctx.secretBox.encrypt(input.apiSecret, `instances.api_secret:${iid}`), JSON.stringify(settings), ctx.config.capacity.instanceMemLimitMb, ctx.config.hostId, region, now],
      );
      await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'checkout.created', entityType: 'subscription', entityId: s.id, meta: { planId: plan.publicId, catalogId: plan.catalogId, planVersion: plan.planVersion, method: input.method, billingMode: mode } });
      await auditAlarmsDisabled(tx, now, accountId, iid, input.instanceSettings);
      const freshPromo = quote ? await reservePromo(tx, now, accountId, s.id, quote, promoHoldMs(ctx)) : false;
      return { sub: s, instanceId: iid, freshPromo };
    } catch (e: any) {
      if (e.code === '23505' && String(e.constraint).includes('subdomain')) throw new ProblemError(409, 'subdomain_taken', 'Subdomain is already taken');
      // FK regionu instancji (host + region → servers, region → regions): druga linia obrony za blokadą w regionForNewPerson, 409 zamiast 500
      if (region && e.code === '23503' && /^instances_(host|data)_region_fk$/.test(String(e.constraint))) throw regionNotOpen(country, region);
      throw e;
    }
  });

  const base = { blikMode: input.method === 'blik' ? mode : null };
  // 2a) cena 0 => bez dostawcy: aktywacja okresu próbnego od razu
  if (plan.priceMinor === 0) {
    const end = addInterval(now, plan.interval, plan.intervalCount);
    await withTx(ctx.db, async (tx, after) => {
      const locked = (await lockSub(tx, sub.id))!;
      await tx.query(
        `INSERT INTO payments(account_id, subscription_id, provider, provider_payment_id, kind, method, amount_minor, currency, status, period_start, period_end, created_at)
         VALUES ($1,$2,'internal',$3,'initial','none',0,$4,'succeeded',$5,$6,$5) ON CONFLICT DO NOTHING`,
        [accountId, sub.id, `free:${sub.id}`, plan.currency, now, end],
      );
      await applyEvent(ctx, tx, after, locked, 'PAYMENT_SUCCEEDED', {
        set: { current_period_end: end, next_billing_at: end, anchor_day: now.getUTCDate() }, actor: { type: 'customer', id: accountId }, reason: 'free_plan',
      });
    });
    const payment: PaymentInfo = { method: 'none', provider: null, billingMode: mode, blikMode: null, amountMinor: 0, currency: plan.currency, checkoutUrl: null };
    return { status: 202, body: { subscriptionId: sub.id, instanceId, status: 'pending', payment, instanceUrl: instanceUrl(ctx.config, sd.name) } };
  }

  // 2b) płatna: sesja u dostawcy. Cena i plan_version są już snapshotem na subskrypcji (wyścig z zapisem w panelu ich nie rusza).
  const session = await withPromoReleased(ctx, freshPromo, accountId, sub.id, quote, async () => {
    const { customerId } = await ctx.payments.ensureCustomer({ accountId, email: acc.email, existingCustomerId: acc.provider_customer_id });
    if (customerId !== acc.provider_customer_id) await ctx.db.query('UPDATE accounts SET provider_customer_id=$2 WHERE id=$1', [accountId, customerId]);
    return ctx.payments.createCheckout({
      subscriptionId: sub.id, accountId, customerId, billingMode: mode, method: input.method, kind: 'initial',
      plan: { id: plan.publicId, priceMinor: plan.priceMinor, currency: plan.currency, interval: plan.interval, intervalCount: plan.intervalCount, providerPriceId: plan.stripePriceId },
      successUrl: checkoutReturnUrl(ctx.config.checkoutSuccessUrlTemplate, 'order'), cancelUrl: checkoutReturnUrl(ctx.config.checkoutCancelUrlTemplate, 'order'),
      idempotencyKey: `co:${sub.id}:${input.method}:${input.idempotencyKey ?? randomUUID()}`,
      ...(quote ? { discount: { code: quote.code, amountOffMinor: quote.discountMinor } } : {}),
      expiresAt: checkoutSessionExpiry(ctx, now),
    });
  });
  const charged = quote ? quote.amountMinor : plan.priceMinor;
  // TTL zamówienia (expireAbandonedCheckouts) liczy się od tej, ostatniej sesji – ponowione zamówienie nie wygasa w trakcie płacenia (AUD-037)
  await ctx.db.query('UPDATE subscriptions SET checkout_session_id=$2, locked_price_minor=$3, expected_amount_minor=$4, checkout_session_at=$5 WHERE id=$1', [sub.id, session.sessionId, plan.priceMinor, charged, now]);
  const payment: PaymentInfo = {
    method: input.method, provider: ctx.payments.name, billingMode: mode, blikMode: base.blikMode,
    amountMinor: charged, currency: plan.currency, checkoutUrl: session.url, promo: promoInfo(quote),
  };
  return { status: 201, body: { subscriptionId: sub.id, instanceId, status: 'pending', payment, instanceUrl: instanceUrl(ctx.config, sd.name) } };
}

/**
 * Koniec sesji Checkout zamówienia: godzinę przed TTL zamówienia (CHECKOUT_TTL_HOURS od tej sesji), więc sesji nie da się opłacić po wygaśnięciu
 * zamówienia. Stripe przyjmuje 30 min – 24 h od utworzenia sesji.
 */
function checkoutSessionExpiry(ctx: Ctx, now: Date): Date {
  const ms = Math.min(Math.max(ctx.config.checkoutTtlHours * 3_600_000 - 3_600_000, 31 * 60_000), 23 * 3_600_000);
  return new Date(now.getTime() + ms);
}

/**
 * Czy konto miało już okres próbny (AUD-058): aktywacja planu za 0 zostawia wpłatę wewnętrzną `free:<subskrypcja>`, a dane księgowe zostają po usunięciu
 * osoby, po purge i po przejściu okresu próbnego w płatny plan. Wiersz okresu próbnego z ustawionym okresem obejmuje dane bez takiej wpłaty.
 */
async function trialUsed(db: Pick<Ctx['db'], 'query'>, accountId: string): Promise<boolean> {
  const r = await db.query(
    `SELECT EXISTS (SELECT 1 FROM payments WHERE account_id=$1 AND provider='internal' AND provider_payment_id LIKE 'free:%')
         OR EXISTS (SELECT 1 FROM subscriptions WHERE account_id=$1 AND plan_id='trial' AND current_period_end IS NOT NULL) AS used`,
    [accountId],
  );
  return r.rows[0].used === true;
}

/** Konto ma aktywny grant (bez daty końca albo z końcem w przyszłości) na żywej osobie: poza usuniętą i zgłoszoną do usunięcia z RODO. */
async function grantedAccount(db: Pick<Ctx['db'], 'query'>, accountId: string, now: Date): Promise<boolean> {
  const r = await db.query(`SELECT 1 FROM subscriptions s WHERE s.account_id=$1 AND ${liveSubscriptionSql('s')} AND ${activeGrantSql('s', '$2')} LIMIT 1`, [accountId, now]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Nowa sesja Checkout zastępuje poprzednią tej subskrypcji (ponowione zamówienie, kolejne „Zapłać i wznów”): poprzednia przestaje przyjmować płatność
 * (AUD-057, AUD-013). Jak przy wygaśnięciu zamówienia: jedna próba po commicie, błąd = log i audyt `checkout.expire_failed`, bez wyjątku. Wpłatę z sesji,
 * której nie udało się zamknąć, zatrzymują webhooki (inny tryb rozliczeń albo druga subskrypcja u dostawcy → manual_review).
 */
async function expireSupersededCheckout(ctx: Ctx, subscriptionId: string, sessionId: string): Promise<void> {
  try {
    await ctx.payments.expireCheckout({ sessionId });
  } catch (e) {
    ctx.log.error({ err: (e as Error).message, subscriptionId }, 'superseded checkout session expire failed');
    await audit(ctx.db, ctx.clock.now(), { actorType: 'system', action: 'checkout.expire_failed', entityType: 'subscription', entityId: subscriptionId, meta: { sessionId, superseded: true } }).catch(() => {});
  }
}

/**
 * Ręczne odnowienie (manual_renewal, np. BLIK) – tworzy jednorazową płatność; okres przedłuży webhook payment_intent.succeeded.
 * Subskrypcja cykliczna zakończona u dostawcy (AUD-013, `providerSubEnded`): nowa sesja Checkout TEJ SAMEJ subskrypcji w trybie subskrypcji
 * (`kind=renewal`, ta sama zablokowana cena), metoda musi odnawiać automatycznie; wpłata przepina `provider_sub_id` (webhooks: `renewal_after_end`).
 */
export async function renew(ctx: Ctx, accountId: string, method: PaymentMethod, idemKey?: string, subscriptionId?: string, promoCode?: string) {
  assertMethodAvailable(ctx, method);
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  if (suspensionReasonOf(sub) === 'admin') throw suspendedByAdminProblem(ctx.config.errorTypeBaseUrl);
  const plan = await offerFromSubscription(ctx.db, sub);
  if (!plan) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  // Plus miesięczny: 422 zanim 409 za tryb rozliczeń — dotyczy zamówienia, zmiany planu i odnowienia.
  if (plan.plusMonthly) throw new ProblemError(422, 'plus_yearly_only', 'Plus is available only as a yearly plan', { interval: 'month' });
  const restart = await providerSubEnded(ctx.db, sub);
  if (sub.billing_mode !== 'manual_renewal' && !restart) throw new ProblemError(409, 'not_manual_renewal', 'This subscription renews automatically');
  if (!['active', 'past_due', 'suspended'].includes(sub.status) && !(sub.status === 'scheduled_deletion' && sub.deletion_reason === 'retention'))
    throw new ProblemError(409, 'renewal_not_allowed', 'Renewal is not possible in the current state');
  if (plan.priceMinor === 0) throw new ProblemError(409, 'free_plan', 'Free plan cannot be renewed with a payment – choose a paid plan');
  assertCurrencySupported(method, plan.currency);
  // wznowienie subskrypcji cyklicznej zostaje cykliczne: metoda płatna jednorazowo (BLIK bez odnawiania, P24) zmieniłaby tryb rozliczeń
  if (restart && methodMode(ctx, method, plan.currency) !== 'recurring')
    throw new ProblemError(422, 'method_not_available', `Payment method ${method} does not renew automatically – choose one that does`, { method });
  const mode: BillingMode = restart ? 'recurring' : 'manual_renewal';
  const now = ctx.clock.now();
  const quote = promoCode ? await quotePromo(ctx.db, now, accountId, promoCode, promoPlan(plan), promoHoldMs(ctx)) : null;
  const acc = (await ctx.db.query('SELECT email, provider_customer_id FROM accounts WHERE id=$1', [accountId])).rows[0];
  const freshPromo = quote ? await withTx(ctx.db, (tx) => reservePromo(tx, now, accountId, sub.id, quote, promoHoldMs(ctx))) : false;
  const session = await withPromoReleased(ctx, freshPromo, accountId, sub.id, quote, async () => {
    const { customerId } = await ctx.payments.ensureCustomer({ accountId, email: acc.email, existingCustomerId: acc.provider_customer_id });
    return ctx.payments.createCheckout({
      ...(quote ? { discount: { code: quote.code, amountOffMinor: quote.discountMinor } } : {}),
      subscriptionId: sub.id, accountId, customerId, billingMode: mode, method, kind: 'renewal',
      plan: { id: plan.publicId, priceMinor: plan.priceMinor, currency: plan.currency, interval: plan.interval, intervalCount: plan.intervalCount, providerPriceId: restart ? plan.stripePriceId : null },
      successUrl: checkoutReturnUrl(ctx.config.checkoutSuccessUrlTemplate, 'renewal'), cancelUrl: checkoutReturnUrl(ctx.config.checkoutCancelUrlTemplate, 'renewal'),
      idempotencyKey: `renew:${sub.id}:${idemKey ?? randomUUID()}`,
    });
  });
  const charged = quote ? quote.amountMinor : plan.priceMinor;
  if (restart) {
    // Opłacić da się tylko ostatnią sesję wznowienia (drugie kliknięcie, druga karta przeglądarki): poprzednią z tego zawieszenia (otwartą po
    // suspended_at) wygaszamy po commicie. Ten sam klucz idempotencji to ta sama sesja u dostawcy, a sesja zamówienia sprzed zawieszenia jest zamknięta.
    await withTx(ctx.db, async (tx, after) => {
      const cur = (await lockSub(tx, sub.id))!;
      const previous = cur.checkout_session_id && cur.checkout_session_id !== session.sessionId && cur.checkout_session_at && cur.suspended_at
        && cur.checkout_session_at.getTime() >= cur.suspended_at.getTime() ? cur.checkout_session_id : null;
      await tx.query('UPDATE subscriptions SET expected_amount_minor=$2, checkout_session_id=$3, checkout_session_at=$4 WHERE id=$1', [sub.id, charged, session.sessionId, now]);
      if (previous) after(() => expireSupersededCheckout(ctx, sub.id, previous));
    });
  } else {
    await ctx.db.query('UPDATE subscriptions SET expected_amount_minor=$2 WHERE id=$1', [sub.id, charged]);
  }
  const payment: PaymentInfo = {
    method, provider: ctx.payments.name, billingMode: mode, blikMode: method === 'blik' ? mode : null,
    amountMinor: charged, currency: plan.currency, checkoutUrl: session.url, promo: promoInfo(quote),
  };
  return { status: 201, body: { subscriptionId: sub.id, payment } };
}

/**
 * Klient z automatycznym odnawianiem (karta, BLIK cykliczny): zmiana metody płatności i dopłata zaległej przez portal płatności dostawcy.
 * Odpowiedź ma kształt jak `renew` (`payment.checkoutUrl` = adres portalu, ważny kilka minut), więc front używa jednego okna płatności. Adresu portalu
 * nie zapisujemy i nie powtarzamy z cache idempotencji (każde wywołanie to nowa sesja). Ręczne odnowienie (BLIK, Przelewy24 jednorazowo) ma własną
 * ścieżkę: `renew`. Wymaga skonfigurowanego portalu w Dashboardzie Stripe (inaczej 502 `payment_provider_error`).
 */
export async function updatePaymentMethod(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  if (suspensionReasonOf(sub) === 'admin') throw suspendedByAdminProblem(ctx.config.errorTypeBaseUrl);
  const plan = await offerFromSubscription(ctx.db, sub);
  if (!plan) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  if (plan.priceMinor === 0) throw new ProblemError(409, 'free_plan', 'A free plan has no payment method – choose a paid plan');
  if (!['active', 'past_due', 'suspended'].includes(sub.status) && !(sub.status === 'scheduled_deletion' && sub.deletion_reason === 'retention'))
    throw new ProblemError(409, 'renewal_not_allowed', 'Changing the payment method is not possible in the current state');
  if (sub.billing_mode !== 'recurring' || !sub.provider_sub_id) throw new ProblemError(409, 'not_recurring', 'This subscription is paid by hand: use renew');
  if (!ctx.payments.createPortalSession) throw new PaymentProviderError('the payment provider has no customer portal', {});
  const acc = (await ctx.db.query('SELECT email, provider_customer_id FROM accounts WHERE id=$1', [accountId])).rows[0];
  const { customerId } = await ctx.payments.ensureCustomer({ accountId, email: acc.email, existingCustomerId: acc.provider_customer_id });
  if (customerId !== acc.provider_customer_id) await ctx.db.query('UPDATE accounts SET provider_customer_id=$2 WHERE id=$1', [accountId, customerId]);
  const session = await ctx.payments.createPortalSession({ customerId, returnUrl: `${ctx.config.appUrl}/dashboard/billing` });
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'payment_method.portal_opened', entityType: 'subscription', entityId: sub.id });
  const method = (sub.payment_method ?? 'card') as PaymentMethod;
  const payment: PaymentInfo = {
    method, provider: ctx.payments.name, billingMode: 'recurring', blikMode: method === 'blik' ? 'recurring' : null,
    amountMinor: plan.priceMinor, currency: plan.currency, checkoutUrl: session.url,
  };
  return { status: 200, body: { subscriptionId: sub.id, payment } };
}

/**
 * Okres próbny → płatny plan TEJ SAMEJ instancji (adres, dane i ustawienia zostają). Otwiera płatność u dostawcy z metadata
 * gh_kind=upgrade + gh_plan_id; plan, tryb rozliczeń i okres zmienia dopiero webhook wpłaty (invoice.paid / payment_intent.succeeded).
 */
export async function upgrade(ctx: Ctx, accountId: string, planId: string, method: PaymentMethod, idemKey?: string, subscriptionId?: string, promoCode?: string, interval?: 'month' | 'year', currency?: 'EUR' | 'PLN' | 'USD') {
  if (ctx.config.freePlanOnlyTestMode) throw new ProblemError(404, 'plan_not_found', 'Unknown plan (paid plans are disabled in test mode)');
  assertMethodAvailable(ctx, method);
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  if (suspensionReasonOf(sub) === 'admin') throw suspendedByAdminProblem(ctx.config.errorTypeBaseUrl);
  const current = await offerFromSubscription(ctx.db, sub);
  if (!current) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  const plan = assertOrderable(await resolveOffer(ctx.db, { planId, interval, currency }));
  if (plan.tier === 'trial' || plan.priceMinor <= 0) throw new ProblemError(404, 'plan_not_found', 'Unknown plan');
  if (!ctx.payments.purchasablePrice(plan.stripePriceId)) {
    throw new ProblemError(422, 'price_not_purchasable', 'This price cannot be purchased', { interval: plan.interval, currency: plan.currency });
  }
  const plusSwitch = current.tier === 'standard' && plan.tier === 'plus' && plan.interval === 'year';
  if (current.priceMinor > 0 && !plusSwitch) throw new ProblemError(409, 'already_paid_plan', 'This Nightscout instance is already on a paid plan');
  // płatność za przejście już zaksięgowana u dostawcy (subskrypcja Stripe przypięta), a webhook wpłaty jeszcze nie dotarł – nie otwieramy drugiej.
  // Przejście Standard → Plus roczny idzie od razu na TEJ SAMEJ subskrypcji (stary abonament u dostawcy kasujemy po wpłacie).
  if (!plusSwitch && sub.provider_sub_id) throw new ProblemError(409, 'upgrade_pending', 'The payment for this plan change is being confirmed');
  if (!['active', 'past_due', 'suspended'].includes(sub.status) && !(sub.status === 'scheduled_deletion' && sub.deletion_reason === 'retention'))
    throw new ProblemError(409, 'upgrade_not_allowed', 'The plan cannot be changed in the current state');
  assertCurrencySupported(method, plan.currency);
  const mode = billingModeFor(ctx, method, plan.currency, plan.priceMinor);
  const quote = promoCode ? await quotePromo(ctx.db, ctx.clock.now(), accountId, promoCode, promoPlan(plan), promoHoldMs(ctx)) : null;
  const acc = (await ctx.db.query('SELECT email, provider_customer_id, email_verified_at FROM accounts WHERE id=$1', [accountId])).rows[0];
  if (!acc.email_verified_at) throw emailNotVerified();
  const freshPromo = quote ? await withTx(ctx.db, (tx) => reservePromo(tx, ctx.clock.now(), accountId, sub.id, quote, promoHoldMs(ctx))) : false;
  const session = await withPromoReleased(ctx, freshPromo, accountId, sub.id, quote, async () => {
    const { customerId } = await ctx.payments.ensureCustomer({ accountId, email: acc.email, existingCustomerId: acc.provider_customer_id });
    if (customerId !== acc.provider_customer_id) await ctx.db.query('UPDATE accounts SET provider_customer_id=$2 WHERE id=$1', [accountId, customerId]);
    return ctx.payments.createCheckout({
      subscriptionId: sub.id, accountId, customerId, billingMode: mode, method, kind: 'upgrade', targetPlanId: plan.publicId,
      plan: { id: plan.publicId, priceMinor: plan.priceMinor, currency: plan.currency, interval: plan.interval, intervalCount: plan.intervalCount, providerPriceId: mode === 'recurring' ? plan.stripePriceId : null },
      successUrl: checkoutReturnUrl(ctx.config.checkoutSuccessUrlTemplate, 'upgrade'), cancelUrl: checkoutReturnUrl(ctx.config.checkoutCancelUrlTemplate, 'upgrade'),
      idempotencyKey: `upgrade:${sub.id}:${plan.publicId}:${method}:${idemKey ?? randomUUID()}`,
      ...(quote ? { discount: { code: quote.code, amountOffMinor: quote.discountMinor } } : {}),
    });
  });
  const charged = quote ? quote.amountMinor : plan.priceMinor;
  const pending = pendingFromOffer(plusSwitch ? 'plus_switch' : 'upgrade', plan);
  // Snapshot celu. Nie ruszamy locked_price bieżącego okresu — webhook przełączy plan dopiero po wpłacie tej kwoty.
  await ctx.db.query('UPDATE subscriptions SET expected_amount_minor=$2, pending_offer=$3::jsonb WHERE id=$1', [sub.id, charged, JSON.stringify(pending)]);
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'subscription.upgrade_started', entityType: 'subscription', entityId: sub.id, meta: { from: current.publicId, to: plan.publicId, method, billingMode: mode, immediate: plusSwitch } });
  const payment: PaymentInfo = {
    method, provider: ctx.payments.name, billingMode: mode, blikMode: method === 'blik' ? mode : null,
    amountMinor: charged, currency: plan.currency, checkoutUrl: session.url, promo: promoInfo(quote),
  };
  return { status: 201, body: { subscriptionId: sub.id, planId: plan.publicId, payment } };
}

/** GET /v1/me/payments – wpłaty konta u dostawcy (bez wewnętrznych zapisów okresu próbnego), od najnowszej. */
export async function listPayments(ctx: Ctx, accountId: string) {
  const rows = (await ctx.db.query(
    `SELECT id, subscription_id, kind, method, amount_minor, currency, status, period_start, period_end, created_at, invoice_url, invoice_pdf_url
       FROM payments WHERE account_id=$1 AND provider <> 'internal' ORDER BY created_at DESC, id DESC LIMIT 100`,
    [accountId],
  )).rows;
  return {
    items: rows.map((r) => ({
      id: r.id as string,
      subscriptionId: (r.subscription_id as string | null) ?? null,
      kind: r.kind as string,
      method: (r.method as string | null) ?? null,
      amountMinor: r.amount_minor as number,
      currency: r.currency as string,
      // manual_review to sprawa wewnętrzna (sprawdzenie kwoty, spór) – klient widzi „w trakcie”
      status: r.status === 'manual_review' ? 'pending' : (r.status as 'succeeded' | 'failed' | 'refunded'),
      periodStart: r.period_start ?? null,
      periodEnd: r.period_end ?? null,
      createdAt: r.created_at,
      // faktura Stripe (https) tej płatności; null = brak (płatności jednorazowe BLIK i Przelewy24, płatności sprzed migracji 035)
      invoiceUrl: (r.invoice_url as string | null) ?? null,
      invoicePdfUrl: (r.invoice_pdf_url as string | null) ?? null,
    })),
  };
}

// ------------------------------------------------------------------------------------------------ odczyt (WSZYSTKO zawężone do account_id)
/** 409 przed płatnością na koncie z niepotwierdzonym adresem (AUD-001): literówka w adresie nie może prowadzić do usługi z danymi wysyłanymi obcej osobie */
const emailNotVerified = () => new ProblemError(409, 'email_not_verified', 'Confirm your e-mail address first – open the link we sent');

export async function getMe(ctx: Ctx, accountId: string) {
  const a = (await ctx.db.query('SELECT id, email, locale, locale_format, locale_source, timezone, role, country, created_at, email_verified_at, password_hash IS NOT NULL AS password_set FROM accounts WHERE id=$1', [accountId])).rows[0];
  const sub = await getSubscriptionView(ctx, accountId);
  const inst = await getInstanceView(ctx, accountId);
  const instances = await listInstances(ctx, accountId);
  // suspendedAt / dataDeletionAt: ISO albo null (null, gdy konto nie jest zawieszone). dataDeletionAt = delete_after (= subscription.dataRetainedUntil); po mailu ostrzegawczym ≥ now+DELETION_WARNING_DAYS.
  const suspended = sub?.status === 'suspended';
  // instancesUsed = instancje konta liczone do limitu (jak w checkoutcie); instancesLimit = ile ich konto może mieć TERAZ:
  // min(MAX_INSTANCES_PER_ACCOUNT, już zajęte + wolne sloty węzła) – nie mniej niż instancesUsed (konto nigdy nie „przekracza” limitu).
  const used = (await ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1 AND status NOT IN ('deleted','pending_payment','failed','scheduled_deletion')`, [accountId])).rows[0].n as number;
  const cap = await capacitySnapshot(ctx);
  const instancesLimit = Math.max(used, Math.min(ctx.config.maxInstancesPerAccount, used + cap.free));
  return {
    id: a.id, email: a.email, emailVerified: a.email_verified_at !== null, passwordSet: a.password_set === true, role: a.role as 'customer' | 'admin', locale: a.locale, localePrefs: accountPrefsOf(a), timezone: a.timezone, country: (a.country as string | null) ?? null, createdAt: a.created_at, status: sub?.status ?? null,
    suspendedAt: suspended ? ((sub!.suspendedAt as Date | null) ?? null) : null, dataDeletionAt: suspended ? ((sub!.dataRetainedUntil as Date | null) ?? null) : null,
    subscription: sub, instance: inst,
    instancesUsed: used, instancesLimit,
    instances, // wszystkie instancje konta (od najstarszej); `subscription`/`instance` = najnowsza (zgodność wstecz)
  };
}

/** Wszystkie żywe instancje konta, od najstarszej: para subskrypcja + instancja (to samo, co GET /v1/me/subscription?subscriptionId=…). Osoba w trakcie usuwania (klient) nie jest na liście. */
export async function listInstances(ctx: Ctx, accountId: string) {
  const subs = (await ctx.db.query(
    `SELECT id FROM subscriptions WHERE account_id=$1 AND ${liveSubscriptionSql('')} ORDER BY created_at, id`,
    [accountId],
  )).rows;
  const out = [];
  for (const { id } of subs) out.push({ subscription: await getSubscriptionView(ctx, accountId, id), instance: await getInstanceView(ctx, accountId, id) });
  return out;
}

export async function getInstanceView(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const subId = subscriptionId ?? (await findLiveSub(ctx.db, accountId))?.id; // bez wyboru: instancja „głównej” subskrypcji (jak /v1/me/subscription)
  const i = (subId
    ? await ctx.db.query(`SELECT * FROM instances WHERE subscription_id=$1 AND account_id=$2 AND status <> 'deleted' ORDER BY created_at DESC LIMIT 1`, [subId, accountId])
    : await ctx.db.query(`SELECT * FROM instances WHERE account_id=$1 AND status <> 'deleted' ORDER BY created_at DESC LIMIT 1`, [accountId])).rows[0];
  if (!i) return null;
  const s = (await ctx.db.query('SELECT status FROM subscriptions WHERE id=$1 AND account_id=$2', [i.subscription_id, accountId])).rows[0];
  const step = i.provision_step as string | null;
  const legacy = legacyView(i, ctx.clock.now());
  return {
    id: i.id, subdomain: i.subdomain, url: publicInstanceUrl(ctx.config, i),
    legacyHost: legacy.legacyHost, legacyUntil: legacy.legacyUntil,
    state: i.status === 'running' ? 'online' : i.status === 'stopped' ? 'stopped' : i.status === 'waitlisted' ? 'waitlisted' : i.status === 'failed' ? 'failed' : 'provisioning',
    healthy: i.health_ok, lastHealthAt: i.last_health_at, memLimitMb: i.mem_limit_mb,
    settings: i.settings, // bez sekretów
    provisioning: s && ['pending_payment', 'provisioning', 'failed'].includes(s.status) ? { step: step, failed: i.status === 'failed', waitlisted: i.status === 'waitlisted' } : null,
    regionFeatures: regionFeaturesOf(i.data_region as string), // czy region danych tej osoby oferuje funkcję (dziś tylko `aaps_build`); region bez wpisu w kodzie: wszystko false
  };
}

export async function getSubscriptionView(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const s = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!s) return null;
  const p = await offerFromSubscription(ctx.db, s);
  if (!p) return null;
  const status = toClientStatus(s.status);
  const grant = await activeGrantOf(ctx.db, s.id, ctx.clock.now());
  const entitlements = await listEntitlements(ctx.db, s.id, ctx.clock.now());
  // jedno źródło prawdy o stanie planu (P2.1): skąd dostęp, do kiedy, które funkcje i dlaczego
  const access = await accessOf(ctx.db, { status: s.status, currentPeriodEnd: s.current_period_end, offer: p, grant, entitlements });
  const view: Record<string, unknown> = {
    id: s.id, status,
    plan: { id: p.publicId, name: p.name, priceMinor: p.priceMinor, currency: p.currency, interval: p.interval, intervalCount: p.intervalCount, tier: p.tier },
    entitlements,
    access,
    billingMode: s.billing_mode, paymentMethod: s.payment_method,
    blikMode: s.payment_method === 'blik' ? s.billing_mode : null,
    currentPeriodEnd: s.current_period_end, nextBillingAt: s.billing_mode === 'recurring' && !s.cancel_at_period_end ? s.next_billing_at : null,
    cancelAtPeriodEnd: s.cancel_at_period_end,
    renewalRequired: s.billing_mode === 'manual_renewal' && p.priceMinor > 0 && ['active', 'past_due', 'suspended'].includes(s.status) && !s.suspended_by_admin && !grant,
    // odnawianie automatyczne skończyło się u dostawcy (AUD-013): zapłata to POST /v1/me/renew (nowa sesja Checkout), nie portal
    providerSubscriptionEnded: await providerSubEnded(ctx.db, s),
    graceUntil: status === 'past_due' ? s.grace_until : null,
    suspendedAt: status === 'suspended' ? s.suspended_at : null,
    suspensionReason: suspensionReasonOf(s), // 'payment' | 'admin' tylko przy status=suspended, inaczej null
    dataRetainedUntil: status === 'suspended' ? s.delete_after : null, // ustalone z UI: = delete_after
    deletionScheduled: s.status === 'scheduled_deletion',
    deletionRequestedByCustomer: s.deletion_reason === 'gdpr',
    // dostęp przyznany przez GlucareHub (admin): plan bez płatności, `until` null = bez daty końca; null = brak aktywnego grantu
    grant: grant ? { plan: grant.plan, until: grant.until, grantedAt: grant.grantedAt, reason: grant.reason, instanceIds: grant.instanceIds } : null,
  };
  return view;
}

export async function cancelSubscription(ctx: Ctx, accountId: string, cancel: boolean, subscriptionId?: string) {
  return withTx(ctx.db, async (tx) => {
    const s = await findLiveSub(tx, accountId, subscriptionId, true);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
    if (s.status !== 'active' && s.status !== 'past_due') throw new ProblemError(409, 'cancel_not_allowed', 'Only an active subscription can be changed');
    if (s.cancel_at_period_end === cancel) return s;
    // Zachowane funkcje (retained) działają do końca opłaconego okresu: anulowanie odnowienia nie zabiera niczego przed końcem umowy.
    // Wznowienie przywraca te, które jeszcze działają. Brak płatności (PAYMENT_OVERDUE) nadal je zdejmuje.
    if (cancel) await limitRetainedToPeriod(tx, s.id, s.current_period_end ?? null, ctx.clock.now());
    else await unlimitRetained(tx, s.id, ctx.clock.now());
    if (s.provider_sub_id) {
      // wywołanie dostawcy (idempotentne po stronie Stripe). Błąd => cała operacja się wycofa.
      if (cancel) await ctx.payments.cancelSubscription({ providerSubId: s.provider_sub_id, atPeriodEnd: true });
      else await ctx.payments.resumeSubscription({ providerSubId: s.provider_sub_id });
    }
    await tx.query('UPDATE subscriptions SET cancel_at_period_end=$2, version=version+1, updated_at=$3 WHERE id=$1', [s.id, cancel, ctx.clock.now()]);
    await audit(tx, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: cancel ? 'subscription.cancel_requested' : 'subscription.cancel_reverted', entityType: 'subscription', entityId: s.id });
    return { ...s, cancel_at_period_end: cancel };
  });
}

/** RODO: żądanie usunięcia. Z dowolnego stanu -> scheduled_deletion (okno GDPR_DELETE_DELAY_HOURS), potem purge. Nie kasuje natychmiast. */
export async function requestAccountDeletion(ctx: Ctx, accountId: string) {
  return withTx(ctx.db, async (tx, after) => {
    await tx.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const r = await scheduleAccountDeletion(ctx, tx, after, accountId, { actor: { type: 'customer', id: accountId }, reason: 'gdpr_request' });
    if (r.erased) {
      await audit(tx, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'account.deleted_no_subscription', entityType: 'account', entityId: accountId });
      return { deleted: true as const, deleteAfter: null };
    }
    return { deleted: false as const, deleteAfter: r.deleteAfter };
  });
}

/**
 * Rdzeń usunięcia całego konta (RODO), w transakcji wywołującego, który trzyma blokadę konta. Konto bez osób jest anonimizowane od razu
 * (`erased`). Inaczej każda subskrypcja dostaje GDPR_DELETE_REQUESTED (`scheduled_deletion`), konto `erase_on_last_purge` i nowe
 * `token_version` (sesje unieważnione); kasuje dopiero purge, a purge ostatniej subskrypcji anonimizuje konto. Jedno miejsce dla
 * `DELETE /v1/me` (klient) i usunięcia konta przez właściciela (panel admina, skrypt delete-accounts).
 * `mailKeys`: klucze deduplikacji maili `gdpr_deletion_scheduled` zakolejkowanych przez applyEvent (właściciel może je wycofać).
 */
export async function scheduleAccountDeletion(
  ctx: Ctx, tx: Tx, after: AfterCommit, accountId: string, o: { actor: { type: 'customer' | 'admin'; id: string | null }; reason: string },
): Promise<{ erased: boolean; deleteAfter: Date | null; mailKeys: string[] }> {
  const subs = (await tx.query(`SELECT * FROM subscriptions WHERE account_id=$1 AND status <> 'deleted' ORDER BY created_at, id FOR UPDATE`, [accountId])).rows as SubRow[];
  if (!subs.length) {
    await eraseAccount(tx, accountId, ctx.clock.now());
    return { erased: true, deleteAfter: null, mailKeys: [] };
  }
  // RODO dotyczy całego konta: każda instancja (subskrypcja) przechodzi do scheduled_deletion; konto anonimizuje purge ostatniej z nich
  let deleteAfter: Date | null = null;
  const mailKeys: string[] = [];
  for (const s of subs) {
    const r = await applyEvent(ctx, tx, after, s, 'GDPR_DELETE_REQUESTED', { actor: o.actor, reason: o.reason });
    // Niezmiennik: GDPR_DELETE_REQUESTED jest dozwolone z każdego stanu poza `deleted` (a tych tu nie ma) – patrz test qa-v3. Dlatego brak kodu 409 w API/openapi.
    if (!r.applied && !r.noop) throw new Error(`invariant violated: GDPR_DELETE_REQUESTED rejected in state ${s.status}`);
    const cur = r.applied ? r.sub : s;
    if (cur.delete_after && (!deleteAfter || cur.delete_after.getTime() > deleteAfter.getTime())) deleteAfter = cur.delete_after;
    if (r.applied) mailKeys.push(`gdpr:${s.id}:${s.version}`); // ten sam klucz co mail w applyEvent (set_gdpr_deadline)
  }
  // flaga: purge ostatniej subskrypcji RODO anonimizuje konto. Usunięcie jednej osoby jej nie ustawia.
  await tx.query('UPDATE accounts SET erase_on_last_purge=true, token_version=token_version+1 WHERE id=$1', [accountId]);
  return { erased: false, deleteAfter, mailKeys };
}

/**
 * Usunięcie JEDNEJ osoby (jednej subskrypcji / instancji). To samo zdarzenie co RODO konta
 * (`GDPR_DELETE_REQUESTED` → `scheduled_deletion` → purge), ale tylko ten wiersz:
 * sesja zostaje, e-mail konta zostaje (także gdy to ostatnia osoba), rodzeństwo nietknięte.
 * Okres próbny i plan za 0 nie wymagają subskrypcji u dostawcy.
 */
export async function requestInstanceRemoval(
  ctx: Ctx, accountId: string, subscriptionId: string,
  /** kto prosi o usunięcie: klient (domyślnie) albo admin panelu („Usuń tylko tę osobę”, ta sama ścieżka i ten sam skutek) */
  actor: { type: 'customer' | 'admin'; id: string } = { type: 'customer', id: accountId },
) {
  return withTx(ctx.db, async (tx, after) => {
    await tx.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const s = (await tx.query(`SELECT * FROM subscriptions WHERE id=$1 AND account_id=$2 AND status <> 'deleted' FOR UPDATE`, [subscriptionId, accountId])).rows[0] as SubRow | undefined;
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
    if (s.status === 'scheduled_deletion' && s.deletion_reason === 'gdpr') {
      return { status: 202 as const, body: { accepted: true, subscriptionId: s.id, deleteAfter: s.delete_after } };
    }
    const r = await applyEvent(ctx, tx, after, s, 'GDPR_DELETE_REQUESTED', { actor, reason: 'instance_remove' });
    if (!r.applied && !r.noop) throw new Error(`invariant violated: GDPR_DELETE_REQUESTED rejected in state ${s.status}`);
    const cur = r.applied ? r.sub : s;
    return { status: 202 as const, body: { accepted: true, subscriptionId: cur.id, deleteAfter: cur.delete_after } };
  });
}

export async function requestInstanceRestart(ctx: Ctx, accountId: string, requested?: string) {
  const subscriptionId = requested ?? (await findLiveSub(ctx.db, accountId))?.id;
  const i = (subscriptionId
    ? await ctx.db.query(`SELECT i.id, i.status, s.status AS sstatus FROM instances i JOIN subscriptions s ON s.id=i.subscription_id WHERE i.account_id=$1 AND i.subscription_id=$2 AND i.status <> 'deleted' ORDER BY i.created_at DESC LIMIT 1`, [accountId, subscriptionId])
    : await ctx.db.query(`SELECT i.id, i.status, s.status AS sstatus FROM instances i JOIN subscriptions s ON s.id=i.subscription_id WHERE i.account_id=$1 AND i.status <> 'deleted' ORDER BY i.created_at DESC LIMIT 1`, [accountId])).rows[0];
  if (!i) throw new ProblemError(404, 'instance_not_found', 'No instance');
  if (i.status !== 'running') throw new ProblemError(409, 'instance_not_running', 'Instance is not running');
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'instance.restart_requested', entityType: 'instance', entityId: i.id });
  await ctx.queue.enqueue('instance.restart', { instanceId: i.id }, { jobId: `restart-${i.id}-${Math.floor(ctx.clock.now().getTime() / 10_000)}` });
  return { status: 202, body: { instanceId: i.id, accepted: true } };
}

export async function listBackups(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const r = await ctx.db.query(
    `SELECT b.id, b.created_at, b.size_bytes FROM backups b JOIN instances i ON i.id=b.instance_id
      WHERE b.account_id=$1 AND i.account_id=$1 AND ($2::uuid IS NULL OR i.subscription_id=$2) ORDER BY b.created_at DESC LIMIT 100`,
    [accountId, subscriptionId ?? null],
  );
  return {
    retentionDays: ctx.config.backupRetentionDays,
    items: r.rows.map((b) => ({ id: b.id, createdAt: b.created_at, sizeBytes: Number(b.size_bytes) })),
    lastBackupAt: r.rows[0]?.created_at ?? null,
  };
}

export { computeMaxInstances };
