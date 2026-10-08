import { markPromoUsed } from './promo.js';
import type { Ctx } from '../ctx.js';
import { withTx, type AfterCommit, type Tx } from '../db.js';
import { addInterval } from '../domain/time.js';
import type { SubEvent } from '../domain/state-machine.js';
import { WebhookSignatureError } from '../ports.js';
import { audit } from './audit.js';
import { offerFromSubscription, replacePlanFeatures, resolveOffer, type PendingOffer } from './plans.js';
import { applyEvent, lockSub, providerSubEnded, type SubRow } from './subscriptions.js';
import { enqueueEmail } from './outbox.js';
import { enqueueProviderAction } from './provider-cancellations.js';
import { minimizeStripeEvent } from './webhook-payload.js';

export type WebhookOutcome = 'processed' | 'ignored' | 'skipped_stale' | 'manual_review';

// ------------------------------------------------------------------------------------------------
// 1) Przyjęcie (ścieżka HTTP): podpis -> zapis -> kolejka. Bez przetwarzania.
// ------------------------------------------------------------------------------------------------
export type IngestResult =
  | { kind: 'accepted'; eventRowId: number }
  | { kind: 'duplicate'; eventRowId: number }
  | { kind: 'bad_signature' }
  | { kind: 'bad_payload' };

export async function ingestWebhook(ctx: Ctx, rawBody: Buffer, signature: string | undefined): Promise<IngestResult> {
  let ev;
  try {
    ev = ctx.payments.parseWebhook(rawBody, signature); // weryfikacja podpisu PRZED jakimkolwiek zapisem
  } catch (e) {
    if (e instanceof WebhookSignatureError) return { kind: 'bad_signature' };
    return { kind: 'bad_payload' };
  }
  if (!ev.id || !ev.type) return { kind: 'bad_payload' };
  const now = ctx.clock.now();
  const ins = await ctx.db.query(
    `INSERT INTO webhook_events(provider, event_id, type, payload, received_at) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`,
    [ctx.payments.name, ev.id, ev.type, JSON.stringify(minimizeStripeEvent(ev.raw, ev)), now],
  );
  if (ins.rowCount === 1) {
    const id = ins.rows[0].id as number;
    try {
      await ctx.queue.enqueue('webhook.process', { eventRowId: id }, { jobId: `wh-${id}` });
    } catch (e) {
      // Zdarzenie jest trwale zapisane (status received) – sweep w schedulerze ponowi enqueue. Stripe dostaje 200.
      ctx.log.error({ err: (e as Error).message, eventRowId: id }, 'enqueue failed, sweep will retry');
    }
    return { kind: 'accepted', eventRowId: id };
  }
  const ex = await ctx.db.query('SELECT id, status FROM webhook_events WHERE provider=$1 AND event_id=$2', [ctx.payments.name, ev.id]);
  const row = ex.rows[0];
  if (row.status === 'received') {
    // retry Stripe'a zdarzenia, które jeszcze nie zostało przetworzone – bezpieczne (jobId dedupuje, efekt i tak jest idempotentny)
    await ctx.queue.enqueue('webhook.process', { eventRowId: row.id }, { jobId: `wh-${row.id}-r` }).catch(() => {});
  }
  return { kind: 'duplicate', eventRowId: row.id };
}

/** Re-enqueue zdarzeń `received` starszych niż minuta (utrata Redisa / crash między INSERT a enqueue). */
export async function sweepUnprocessedWebhooks(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.clock.now().getTime() - 60_000);
  const r = await ctx.db.query(`SELECT id FROM webhook_events WHERE status='received' AND received_at < $1 ORDER BY id LIMIT 200`, [cutoff]);
  for (const row of r.rows) await ctx.queue.enqueue('webhook.process', { eventRowId: row.id }, { jobId: `wh-${row.id}-s${Math.floor(ctx.clock.now().getTime() / 60_000)}` });
  return r.rowCount ?? 0;
}

// ------------------------------------------------------------------------------------------------
// 2) Przetwarzanie (worker). Jedna transakcja: FOR UPDATE na wierszu zdarzenia, potem na subskrypcji.
//    Efekt zdarzenia + status zdarzenia commitują się razem => „dokładnie raz”.
// ------------------------------------------------------------------------------------------------
interface HandlerResult {
  status: WebhookOutcome;
  reason?: string;
  subVersionAfter?: number;
}

export async function processWebhookEvent(ctx: Ctx, eventRowId: number, opts: { force?: boolean } = {}): Promise<WebhookOutcome | 'already_done' | 'not_found'> {
  return withTx(ctx.db, async (tx, after) => {
    const er = await tx.query('SELECT * FROM webhook_events WHERE id=$1 FOR UPDATE', [eventRowId]);
    const row = er.rows[0];
    if (!row) return 'not_found';
    if (row.status !== 'received' && row.status !== 'failed' && !(opts.force && row.status === 'manual_review')) return 'already_done'; // kolejny konsument tego samego zdarzenia
    const now = ctx.clock.now();
    const created = new Date(Number(row.payload.created) * 1000);
    const res = await dispatch(ctx, tx, after, row.type, row.payload, created, !!opts.force, row.id);
    await tx.query(
      `UPDATE webhook_events SET status=$2, processed_at=$3, last_error=$4, sub_version_after=$5, attempts=attempts+1 WHERE id=$1`,
      [row.id, res.status, now, res.reason ?? null, res.subVersionAfter ?? null],
    );
    return res.status;
  });
}

/** Wywoływane przez worker po wyczerpaniu prób / przy każdym błędzie (poza transakcją, która się wycofała). */
export async function recordWebhookFailure(ctx: Ctx, eventRowId: number, err: Error, final: boolean): Promise<void> {
  await ctx.db.query(
    `UPDATE webhook_events SET attempts=attempts+1, last_error=$2, status = CASE WHEN $3 THEN 'failed' ELSE status END WHERE id=$1 AND status IN ('received','failed')`,
    [eventRowId, err.message.slice(0, 500), final],
  );
}

type Obj = Record<string, any>;

async function dispatch(ctx: Ctx, tx: Tx, after: AfterCommit, type: string, payload: Obj, created: Date, force: boolean, eventRowId: number): Promise<HandlerResult> {
  const obj: Obj = payload?.data?.object ?? {};
  switch (type) {
    case 'checkout.session.completed':
      return onCheckoutCompleted(ctx, tx, after, obj, created);
    case 'invoice.paid':
      return onInvoicePaid(ctx, tx, after, obj, created, force, eventRowId);
    case 'invoice.payment_failed':
      return onInvoiceFailed(ctx, tx, after, obj, created);
    case 'customer.subscription.updated':
      return onSubscriptionUpdated(ctx, tx, after, obj, created);
    case 'customer.subscription.deleted':
      return onSubscriptionDeleted(ctx, tx, after, obj, created);
    case 'payment_intent.succeeded':
      return onPaymentIntentSucceeded(ctx, tx, after, obj, created, force, eventRowId);
    case 'payment_intent.payment_failed':
      await audit(tx, ctx.clock.now(), { actorType: 'provider', action: 'payment_intent.payment_failed', entityType: 'payment_intent', entityId: String(obj.id), meta: { code: obj.last_payment_error?.code ?? null } });
      return { status: 'processed' };
    case 'charge.refunded':
      return onChargeRefunded(ctx, tx, obj, created);
    case 'refund.updated':
    case 'refund.failed':
      return onRefundFailed(ctx, tx, obj, created);
    case 'charge.dispute.created':
      return onDisputeCreated(ctx, tx, obj);
    case 'charge.dispute.closed':
      return onDisputeClosed(ctx, tx, obj);
    default:
      return { status: 'ignored', reason: 'unhandled_type' };
  }
}

const refId = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof (v as Obj | null)?.id === 'string' ? (v as Obj).id : null);

/** Subskrypcja u dostawcy, do której należy faktura / sesja: od API basil `parent.subscription_details.subscription`, wcześniej `subscription`. */
const providerSubIdOf = (obj: Obj): string | null => refId(obj.parent?.subscription_details?.subscription) ?? refId(obj.subscription);

async function findSub(tx: Tx, ctx: Ctx, obj: Obj, extraMetaPaths: Array<Obj | undefined> = []): Promise<SubRow | null> {
  const metas = [obj.metadata, obj.subscription_details?.metadata, obj.parent?.subscription_details?.metadata, ...extraMetaPaths];
  const ghId = metas.map((m) => m?.gh_subscription_id).find(Boolean);
  if (ghId && /^[0-9a-f-]{36}$/i.test(ghId)) {
    const s = await lockSub(tx, ghId);
    if (s) return s;
  }
  const providerSubId = obj.object === 'subscription' ? refId(obj.id) : providerSubIdOf(obj);
  if (providerSubId) {
    const r = await tx.query('SELECT id FROM subscriptions WHERE provider=$1 AND provider_sub_id=$2', [ctx.payments.name, providerSubId]);
    if (r.rows[0]) return lockSub(tx, r.rows[0].id);
  }
  return null;
}

const pendingOfferOf = (sub: SubRow) => (sub as SubRow & { pending_offer?: PendingOffer | null }).pending_offer ?? null;

/**
 * Anuluje subskrypcję u dostawcy, którą zastąpiła nowa (ponowione zamówienie, przejście Standard → Plus) albo wpłata jednorazowa
 * (`newId` null: Standard kartą → Plus BLIK/P24). Bez tego stara dalej obciąża klienta. Zlecenie trafia do trwałej kolejki w tej transakcji
 * (PR-14): pierwsza próba zaraz po commicie, potem ponowienia; po kilku nieudanych audyt `subscription.provider_cancel_failed`.
 */
async function replaceProviderSub(ctx: Ctx, tx: Tx, after: AfterCommit, sub: SubRow, oldId: string, newId: string | null, reason: string) {
  await audit(tx, ctx.clock.now(), { actorType: 'provider', action: 'subscription.provider_replaced', entityType: 'subscription', entityId: sub.id, meta: { old: oldId, new: newId, reason } });
  await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId: oldId, action: 'cancel', reason });
}

/** Zdarzenie o subskrypcji u dostawcy innej niż przypięta (`provider_sub_id`): stara po wymianie, nieudana próba zamówienia albo przejścia. */
const otherProviderSub = (sub: SubRow, providerSub: string | null) => !!(sub.provider_sub_id && providerSub && providerSub !== sub.provider_sub_id);
/**
 * Subskrypcja u dostawcy odpięta przejściem na płatność jednorazową (Standard kartą → Plus BLIK/P24, AUD-003): `provider_sub_id` jest wtedy
 * NULL, więc `otherProviderSub` jej nie rozpozna. Jej zdarzenia (odnowienie, nieudana płatność, sesja) nie dotyczą obecnej usługi.
 */
const replacedProviderSub = (sub: SubRow, providerSub: string | null) =>
  !!(providerSub && sub.previous_provider_sub_id && providerSub === sub.previous_provider_sub_id && providerSub !== sub.provider_sub_id);

/**
 * Czas Stripe (`event.created`, sekundy) ostatniego zdarzenia, które przypięło tę subskrypcję u dostawcy.
 * Brak śladu (np. `provider_sub_id` wpisane zanim sesja `unpaid` przestała przypinać) ⇒ `null`: przepięcie nadal dozwolone.
 */
async function providerSubPinnedAt(tx: Tx, subscriptionId: string, providerSubId: string): Promise<number | null> {
  const r = await tx.query(
    `SELECT MAX((payload->>'created')::numeric) AS created FROM webhook_events
      WHERE status IN ('processed', 'skipped_stale')
        AND payload->'data'->'object'->'metadata'->>'gh_subscription_id' = $1
        AND (
          (type = 'checkout.session.completed' AND payload->'data'->'object'->>'subscription' = $2)
          OR (type = 'invoice.paid' AND (
            payload->'data'->'object'->>'subscription' = $2
            OR payload->'data'->'object'->'parent'->'subscription_details'->>'subscription' = $2
          ))
        )`,
    [subscriptionId, providerSubId],
  );
  const n = r.rows[0]?.created;
  return n == null ? null : Number(n);
}

/** Nowsze zamówienie może zastąpić przypięcie; starsza sesja albo faktura nie odbiera go i nie anuluje nowszej subskrypcji u dostawcy. */
const replacesPinned = (pinnedAt: number | null, created: Date) => pinnedAt == null || created.getTime() / 1000 > pinnedAt;

const isStale = (sub: SubRow, created: Date) => !!sub.last_event_at && created.getTime() < sub.last_event_at.getTime();
const maxDate = (a: Date | null | undefined, b: Date | null | undefined) => (!a ? b ?? null : !b ? a : a.getTime() >= b.getTime() ? a : b);

/** metadata płatności niezależnie od miejsca (faktura: subscription_details / parent.subscription_details; PI i sesja: metadata) */
const metaOf = (obj: Obj): Obj => ({ ...(obj.parent?.subscription_details?.metadata ?? {}), ...(obj.subscription_details?.metadata ?? {}), ...(obj.metadata ?? {}) });

/**
 * Przejście z okresu próbnego na płatny plan (POST /v1/me/upgrade): wpłata z gh_kind=upgrade przełącza plan, tryb rozliczeń i metodę
 * PRZED zaksięgowaniem – kwota jest wtedy porównywana z nowym planem. Tylko darmowy → płatny; kolejne faktury tej samej subskrypcji
 * (te same metadata) niczego już nie zmieniają.
 */
async function applyUpgrade(ctx: Ctx, tx: Tx, sub: SubRow, meta: Obj, paid: { amount: number; currency: string }): Promise<SubRow> {
  const target = meta.gh_kind === 'upgrade' && typeof meta.gh_plan_id === 'string' ? meta.gh_plan_id : null;
  const pending = (sub as SubRow & { pending_offer?: PendingOffer | null }).pending_offer ?? null;
  const from = await offerFromSubscription(tx, sub);
  if (!target || !from) return sub;
  if (from.publicId === target || (from.catalogId === target && from.legacyId == null)) return sub;
  // Snapshot z chwili kliknięcia (pending_offer) wygrywa z żywym cennikiem — zmiana w panelu w trakcie płatności nie zmienia kwoty ani funkcji.
  const snap = pending && (pending.publicId === target || pending.catalogId === target) ? pending : null;
  const live = snap ? null : await resolveOffer(tx, { planId: target });
  const plan = snap ?? (live && !live.plusMonthly ? {
    catalogId: live.catalogId, legacyId: live.legacyId, publicId: live.publicId, interval: live.interval, currency: live.currency,
    priceMinor: live.priceMinor, intervalCount: live.intervalCount, planVersion: live.planVersion, featureKeys: live.featureKeys,
    tier: live.tier, stripePriceId: live.stripePriceId, kind: 'upgrade' as const,
  } : null);
  if (!plan || plan.priceMinor === 0) return sub;
  const plusSwitch = plan.tier === 'plus' && from.tier === 'standard';
  if (from.priceMinor > 0 && !plusSwitch) return sub;
  const expected = (sub as { expected_amount_minor?: number | null }).expected_amount_minor;
  const accepted = [plan.priceMinor, ...(typeof expected === 'number' ? [expected] : [])];
  if (!accepted.includes(paid.amount) || paid.currency.toUpperCase() !== plan.currency) return sub;
  const now = ctx.clock.now();
  const mode = meta.gh_billing_mode === 'recurring' ? 'recurring' : 'manual_renewal';
  await setCols(tx, sub.id, {
    plan_id: plan.catalogId, legacy_plan_id: plan.legacyId, billing_interval: plan.interval, price_currency: plan.currency,
    locked_price_minor: plan.priceMinor, locked_interval_count: plan.intervalCount, plan_version: plan.planVersion,
    locked_feature_keys: plan.featureKeys, pending_offer: null, billing_mode: mode,
    payment_method: typeof meta.gh_method === 'string' ? meta.gh_method : null, updated_at: now,
    // opłacony nowy plan to nie anulowane odnowienie starego: inaczej panel pokazuje „anulowano”, a markOverdue zawiesza na koniec okresu (AUD-035)
    cancel_at_period_end: false,
  }, true);
  await replacePlanFeatures(tx, sub.id, plan.featureKeys, now);
  await audit(tx, now, { actorType: 'provider', action: 'subscription.upgraded', entityType: 'subscription', entityId: sub.id, meta: { from: from.publicId, to: plan.publicId, billingMode: mode, immediate: plusSwitch } });
  return (await lockSub(tx, sub.id)) ?? sub;
}

// ---- checkout.session.completed: tylko wiązanie z subskrypcją u dostawcy (dowód płatności = invoice.paid / payment_intent.succeeded)
async function onCheckoutCompleted(ctx: Ctx, tx: Tx, after: AfterCommit, obj: Obj, created: Date): Promise<HandlerResult> {
  const sub = await findSub(tx, ctx, obj);
  if (!sub) return { status: 'ignored', reason: 'subscription_not_found' };
  const providerSub = refId(obj.subscription);
  if (obj.mode === 'payment') {
    // BLIK / P24 jednorazowo: dowód wpłaty i okres daje payment_intent.succeeded; tu tylko metoda płatności. Udana płatność nie może kończyć się „ignored” w panelu admina.
    const method = obj.metadata?.gh_method;
    if (method && !sub.payment_method) await setCols(tx, sub.id, { payment_method: method, updated_at: ctx.clock.now() });
    return { status: 'processed', reason: 'payment_mode_bound_by_payment_intent', subVersionAfter: sub.version };
  }
  if (obj.mode !== 'subscription' || !providerSub) return { status: 'ignored', reason: 'not_subscription_mode' };
  // SEPA (i inne metody rozliczane później): sesja kończy się przed obciążeniem; nieudana próba nie może zostać przypięta, więc wiąże dopiero invoice.paid
  if (obj.payment_status === 'unpaid') {
    // Zamówienie zapamiętuje tylko, że wpłata jest w drodze (nie wygasa po CHECKOUT_TTL_HOURS, najwyżej PENDING_PAYMENT_MAX_DAYS) i której subskrypcji
    // u dostawcy dotyczy – do anulowania, gdy wpłata nie dojdzie (AUD-004). Przypięcie (provider_sub_id) dalej robi dopiero wpłata.
    if (sub.status === 'pending_payment') await setCols(tx, sub.id, { payment_pending_at: created, pending_provider_sub_id: providerSub, updated_at: ctx.clock.now() });
    return { status: 'ignored', reason: 'payment_pending', subVersionAfter: sub.version };
  }
  // sesja subskrypcji odpiętej przejściem na płatność jednorazową (np. ponowione zdarzenie) nie przypina jej z powrotem
  if (replacedProviderSub(sub, providerSub)) return { status: 'ignored', reason: 'replaced_provider_subscription', subVersionAfter: sub.version };
  // sesja odnawiania automatycznego, a subskrypcja jest płacona ręcznie i to nie przejście na plan (np. opłacona stara sesja karty po wyborze okresu
  // próbnego albo BLIK, AUD-057): bez przypięcia, wpłatę z tej subskrypcji dostaje manual_review
  if (sub.billing_mode !== 'recurring' && metaOf(obj).gh_kind !== 'upgrade') return { status: 'ignored', reason: 'billing_mode_conflict', subVersionAfter: sub.version };
  let replaces: string | null = null;
  if (otherProviderSub(sub, providerSub)) {
    // Standard → Plus: nową subskrypcję przypina wpłata (invoice.paid), która też anuluje starą
    if (pendingOfferOf(sub)?.kind === 'plus_switch') return { status: 'ignored', reason: 'plus_switch_bound_by_invoice', subVersionAfter: sub.version };
    // wznowienie po końcu subskrypcji u dostawcy (AUD-013): tak samo – przypina wpłata, która też zastępuje zakończoną
    if (metaOf(obj).gh_kind === 'renewal' && await providerSubEnded(tx, sub)) return { status: 'ignored', reason: 'renewal_bound_by_invoice', subVersionAfter: sub.version };
    // ponowione, jeszcze nieopłacone zamówienie: wygrywa nowsza opłacona sesja, nie spóźniona starsza
    if (sub.status === 'pending_payment' && metaOf(obj).gh_kind !== 'upgrade') {
      const pinnedAt = await providerSubPinnedAt(tx, sub.id, sub.provider_sub_id!);
      if (replacesPinned(pinnedAt, created)) replaces = sub.provider_sub_id;
      else return { status: 'ignored', reason: 'stale_checkout_for_other_provider_subscription', subVersionAfter: sub.version };
    }
    // druga opłacona sesja tej samej instancji = druga subskrypcja u dostawcy: nie podpinamy, support ją anuluje i zwraca
    else return { status: 'manual_review', reason: 'duplicate_provider_subscription', subVersionAfter: sub.version };
  }
  if (isStale(sub, created) && sub.provider_sub_id && !replaces) return { status: 'skipped_stale' };
  const set: Record<string, unknown> = {};
  if (!sub.provider_sub_id || replaces) set.provider_sub_id = providerSub;
  if (replaces) await replaceProviderSub(ctx, tx, after, sub, replaces, providerSub, 'order_retried');
  const method = obj.metadata?.gh_method;
  if (method && !sub.payment_method) set.payment_method = method;
  if (Object.keys(set).length === 0) return { status: 'processed', subVersionAfter: sub.version };
  set.updated_at = ctx.clock.now();
  await setCols(tx, sub.id, set, true);
  return { status: 'processed', subVersionAfter: sub.version + 1 };
}

async function setCols(tx: Tx, id: string, set: Record<string, unknown>, bumpVersion = false) {
  const cols = Object.keys(set);
  await tx.query(`UPDATE subscriptions SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')}${bumpVersion ? ', version=version+1' : ''} WHERE id=$1`, [id, ...Object.values(set)]);
}

// ---- wpłata (wspólna dla invoice.paid i payment_intent.succeeded)
async function recordPaymentAndApply(
  ctx: Ctx, tx: Tx, after: AfterCommit, sub: SubRow,
  p: {
    paymentId: string; amount: number; currency: string; method: string | null; kind: 'initial' | 'renewal' | 'manual_renewal'; periodEnd: Date | null; paidAt: Date; eventRowId: number; providerSubId?: string | null;
    /** link do faktury (już zwalidowany przez stripeUrl) i do jej PDF; null = brak (płatność jednorazowa) */
    invoiceUrl?: string | null; invoicePdfUrl?: string | null;
    /** przypięta subskrypcja u dostawcy, którą ta wpłata zastępuje (anulowana dopiero po zaksięgowaniu wpłaty) */
    replaces?: { providerSubId: string; reason: string };
  },
  created: Date, force: boolean,
): Promise<HandlerResult> {
  const plan = await offerFromSubscription(tx, sub);
  if (!plan) return { status: 'manual_review', reason: 'plan_not_found' };
  const now = ctx.clock.now();
  // Kwota ze snapshotu zamówienia (locked) i z otwartej płatności (rabat). Żywa cena katalogu nie wchodzi — zmiana w panelu dotyczy tylko nowych zamówień.
  const accepted = [plan.priceMinor, (sub as { expected_amount_minor?: number | null }).expected_amount_minor].filter((x): x is number => typeof x === 'number');
  const mismatch = !accepted.includes(p.amount) || p.currency.toUpperCase() !== plan.currency;
  const insertPayment = (status: string, periodStart: Date | null, periodEnd: Date | null) =>
    tx.query(
      `INSERT INTO payments(account_id, subscription_id, provider, provider_payment_id, kind, method, amount_minor, currency, status, period_start, period_end, webhook_event_id, created_at, invoice_url, invoice_pdf_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (provider, provider_payment_id) DO NOTHING RETURNING id`,
      [sub.account_id, sub.id, ctx.payments.name, p.paymentId, p.kind, p.method, p.amount, p.currency.toUpperCase(), status, periodStart, periodEnd, p.eventRowId, now, p.invoiceUrl ?? null, p.invoicePdfUrl ?? null],
    );

  if (mismatch && !force) {
    await insertPayment('manual_review', null, null);
    await audit(tx, now, { actorType: 'provider', action: 'payment.amount_mismatch', entityType: 'subscription', entityId: sub.id, meta: { expectedMinor: plan.priceMinor, expectedCurrency: plan.currency, gotMinor: p.amount, gotCurrency: p.currency.toUpperCase() } });
    return { status: 'manual_review', reason: 'amount_or_currency_mismatch', subVersionAfter: sub.version };
  }
  if (sub.status === 'deleted' || sub.status === 'failed' || (sub.status === 'scheduled_deletion' && sub.deletion_reason === 'gdpr')) {
    await insertPayment('manual_review', null, null);
    return { status: 'manual_review', reason: `payment_for_${sub.status === 'scheduled_deletion' ? 'gdpr_deletion' : sub.status}_subscription`, subVersionAfter: sub.version };
  }

  // Okres: recurring -> z faktury dostawcy; manual_renewal -> baza = max(koniec bieżącego okresu, moment wpłaty) + okres planu
  let periodStart: Date;
  let periodEnd: Date;
  let anchor = sub.anchor_day;
  if (sub.billing_mode === 'manual_renewal') {
    const cpe = sub.current_period_end;
    const useCpe = cpe && cpe.getTime() > p.paidAt.getTime();
    periodStart = useCpe ? cpe! : p.paidAt;
    if (!useCpe || !anchor) anchor = periodStart.getUTCDate();
    periodEnd = addInterval(periodStart, plan.interval, plan.intervalCount, anchor);
  } else {
    periodEnd = p.periodEnd ?? addInterval(p.paidAt, plan.interval, plan.intervalCount);
    periodStart = p.paidAt;
  }

  if (force) await tx.query(`DELETE FROM payments WHERE provider=$1 AND provider_payment_id=$2 AND status='manual_review'`, [ctx.payments.name, p.paymentId]);
  const ins = await insertPayment('succeeded', periodStart, periodEnd);
  if (ins.rowCount === 0) return { status: 'ignored', reason: 'payment_already_recorded', subVersionAfter: sub.version }; // efekt już zastosowany przez inne zdarzenie
  // kod promocyjny tej płatności: użyty (licznik kodu +1); otwarta kwota rozliczona
  await markPromoUsed(tx, sub.id, now);
  await tx.query('UPDATE subscriptions SET expected_amount_minor=NULL WHERE id=$1', [sub.id]);

  const stale = isStale(sub, created);
  const newEnd = maxDate(sub.current_period_end, periodEnd)!;
  // Wpłata na koncie zawieszonym przez admina: jawny ślad do ręcznego zwrotu przez support (obie ścieżki: zwykła i spóźniona).
  // Dojście tu oznacza, że INSERT płatności się udał (duplikat wyszedł wyżej jako payment_already_recorded) => wpis powstaje raz.
  if (sub.suspended_by_admin) await auditPaymentOnAdminSuspended(tx, now, sub, p, periodEnd, stale);
  const set: Record<string, unknown> = { current_period_end: newEnd, next_billing_at: newEnd, anchor_day: anchor };
  // wpłata subskrypcji odpiętej przejściem na płatność jednorazową (także zatwierdzona ręcznie) nie przypina jej z powrotem
  if (p.providerSubId && p.providerSubId !== sub.previous_provider_sub_id && (!sub.provider_sub_id || p.replaces?.providerSubId === sub.provider_sub_id)) set.provider_sub_id = p.providerSubId;
  // wpłata jednorazowa zastępuje przypiętą subskrypcję (Standard kartą → Plus BLIK/P24): odpięta tym samym zapisem, anulowana po commicie (AUD-003)
  if (p.replaces && !p.providerSubId && p.replaces.providerSubId === sub.provider_sub_id) Object.assign(set, { provider_sub_id: null, previous_provider_sub_id: sub.provider_sub_id });
  // wznowienie nową sesją mogło zmienić metodę (np. karta → SEPA): obowiązuje metoda nowej subskrypcji u dostawcy
  if (p.method && (!sub.payment_method || p.replaces?.reason === 'renewal_after_end')) set.payment_method = p.method;
  const replaced = async () => { if (p.replaces) await replaceProviderSub(ctx, tx, after, sub, p.replaces.providerSubId, p.providerSubId ?? null, p.replaces.reason); };

  if (stale) {
    // Starsze zdarzenie: wpłatę i przedłużenie okresu zapisujemy zawsze (fakty). Status zmieniamy WYŁĄCZNIE w jednym przypadku:
    // konto jest past_due/suspended albo zamówienie czeka na wpłatę (pending_payment), a okres po tej wpłacie kończy się w przyszłości
    // (klient zapłacił, tylko zdarzenie dotarło spóźnione – np. po invoice.payment_failed albo po customer.subscription.updated zamówienia).
    // Wtedy zwykłe przejście PAYMENT_SUCCEEDED (active + wznowienie kontenera przez reconcile; zamówienie: zakładanie instancji, AUD-012).
    // scheduled_deletion/deleted/failed/RODO są tu nieosiągalne: odrzucone wyżej (manual_review) albo poza whitelistą statusów.
    // `last_event_at` NIE jest ruszany (zdarzenie starsze nie cofa ani nie przesuwa znacznika).
    // suspended_by_admin=true: ręczne zawieszenie jest odporne na płatności – tylko fakty (wpłata + okres), status i kontener bez zmian.
    const revive = (sub.status === 'past_due' || sub.status === 'suspended' || sub.status === 'pending_payment') && !sub.suspended_by_admin && newEnd.getTime() > now.getTime();
    if (revive) {
      const r = await applyEvent(ctx, tx, after, sub, 'PAYMENT_SUCCEEDED', { set, actor: { type: 'provider' }, reason: `payment:${p.paymentId}:late_event` });
      if (r.applied) {
        await replaced();
        await enqueueEmail(tx, now, { to: await emailOf(tx, sub.account_id), template: 'payment_received', payload: { periodEnd: newEnd }, dedupeKey: `paid:${ctx.payments.name}:${p.paymentId}` });
        return { status: 'processed', subVersionAfter: r.sub.version };
      }
      // przejście odmówione (nie powinno się zdarzyć dla past_due/suspended) – zachowawczo: tylko fakty, bez zmiany statusu
    }
    set.updated_at = now;
    await setCols(tx, sub.id, set, true);
    await replaced();
    await enqueueEmail(tx, now, { to: await emailOf(tx, sub.account_id), template: 'payment_received', payload: { periodEnd: newEnd }, dedupeKey: `paid:${ctx.payments.name}:${p.paymentId}` });
    return { status: 'skipped_stale', reason: 'older_than_last_applied_event', subVersionAfter: sub.version + 1 };
  }
  set.last_event_at = maxDate(sub.last_event_at, created);
  const r = await applyEvent(ctx, tx, after, sub, 'PAYMENT_SUCCEEDED', { set, actor: { type: 'provider' }, reason: `payment:${p.paymentId}` });
  if (!r.applied) {
    if (r.denied) return { status: 'manual_review', reason: `transition_denied:${r.denied}`, subVersionAfter: sub.version };
    return { status: 'processed', subVersionAfter: sub.version };
  }
  await replaced();
  if (sub.status === 'pending_payment') {
    await enqueueEmail(tx, now, { to: await emailOf(tx, sub.account_id), template: 'payment_received', payload: { periodEnd: newEnd }, dedupeKey: `paid:${ctx.payments.name}:${p.paymentId}` });
  } else {
    await enqueueEmail(tx, now, { to: await emailOf(tx, sub.account_id), template: 'payment_received', payload: { periodEnd: newEnd }, dedupeKey: `paid:${ctx.payments.name}:${p.paymentId}` });
  }
  return { status: 'processed', subVersionAfter: r.sub.version };
}

export const PAYMENT_ON_ADMIN_SUSPENDED_ACTION = 'payment.received_on_admin_suspended';

/** Audyt bez e-maila i bez danych zdrowotnych: tylko identyfikatory i kwoty płatności. Idempotentny także sam z siebie (NOT EXISTS po paymentId; wywołanie pod FOR UPDATE subskrypcji). */
async function auditPaymentOnAdminSuspended(
  tx: Tx, now: Date, sub: SubRow,
  p: { paymentId: string; amount: number; currency: string; eventRowId: number }, periodEnd: Date, late: boolean,
): Promise<void> {
  const ev = (await tx.query('SELECT event_id FROM webhook_events WHERE id=$1', [p.eventRowId])).rows[0];
  const meta = {
    paymentId: p.paymentId, amountMinor: p.amount, currency: p.currency.toUpperCase(),
    providerEventId: ev?.event_id ?? null, eventRowId: p.eventRowId, periodEnd: periodEnd.toISOString(), late,
  };
  await tx.query(
    `INSERT INTO audit_log(at, actor_type, actor_id, action, entity_type, entity_id, meta)
     SELECT $1, 'provider', NULL, $2, 'subscription', $3, $4::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE action=$2 AND entity_type='subscription' AND entity_id=$3 AND meta->>'paymentId'=$5)`,
    [now, PAYMENT_ON_ADMIN_SUSPENDED_ACTION, sub.id, JSON.stringify(meta), p.paymentId],
  );
}

async function emailOf(tx: Tx, accountId: string): Promise<string> {
  return (await tx.query('SELECT email FROM accounts WHERE id=$1', [accountId])).rows[0]?.email ?? 'unknown@invalid';
}

const epoch = (n: unknown) => (typeof n === 'number' ? new Date(n * 1000) : null);

/**
 * Link do faktury ze zdarzenia dostawcy, do zapisu w payments i pokazania klientowi: tylko https i tylko host stripe.com (albo jego subdomena),
 * bez danych logowania w adresie i do 2048 znaków. Cokolwiek innego (schemat `javascript:`, obcy host) → null, nic nie jest zapisywane.
 */
export function stripeUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return host === 'stripe.com' || host.endsWith('.stripe.com') ? u.toString() : null;
  } catch {
    return null;
  }
}

async function onInvoicePaid(ctx: Ctx, tx: Tx, after: AfterCommit, obj: Obj, created: Date, force: boolean, eventRowId: number): Promise<HandlerResult> {
  const found = await findSub(tx, ctx, obj);
  if (!found) return { status: 'ignored', reason: 'subscription_not_found' };
  const meta = metaOf(obj);
  const providerSub = providerSubIdOf(obj);
  const plusSwitch = pendingOfferOf(found)?.kind === 'plus_switch';
  const amount = Number(obj.total_excluding_tax ?? obj.amount_paid ?? 0);
  const currency = String(obj.currency ?? '');
  let replaces: { providerSubId: string; reason: string } | undefined;
  if (otherProviderSub(found, providerSub) || replacedProviderSub(found, providerSub)) {
    if (plusSwitch && found.provider_sub_id) replaces = { providerSubId: found.provider_sub_id, reason: 'plus_switch' };
    else if (meta.gh_kind === 'upgrade') return { status: 'manual_review', reason: 'upgrade_for_other_provider_subscription', subVersionAfter: found.version };
    else if (found.status === 'pending_payment' && found.provider_sub_id && replacesPinned(await providerSubPinnedAt(tx, found.id, found.provider_sub_id), created)) {
      replaces = { providerSubId: found.provider_sub_id!, reason: 'order_retried' };
    } else if (meta.gh_kind === 'renewal' && found.provider_sub_id && await providerSubEnded(tx, found)) {
      // wznowienie po końcu subskrypcji cyklicznej u dostawcy (AUD-013): subskrypcja z sesji `renew` zastępuje zakończoną przypiętą
      replaces = { providerSubId: found.provider_sub_id, reason: 'renewal_after_end' };
    } else if (!force) {
      // ta sama instancja opłacona drugą subskrypcją u dostawcy (np. spóźnione powodzenie nieudanej próby albo starsze zamówienie po nowszej sesji):
      // pieniądze zapisane do zwrotu, okres i przypięcie bez zmian
      await tx.query(
        `INSERT INTO payments(account_id, subscription_id, provider, provider_payment_id, kind, method, amount_minor, currency, status, webhook_event_id, created_at)
         VALUES ($1,$2,$3,$4,'renewal',$5,$6,$7,'manual_review',$8,$9) ON CONFLICT (provider, provider_payment_id) DO NOTHING`,
        [found.account_id, found.id, ctx.payments.name, String(obj.id), meta.gh_method ?? null, amount, currency.toUpperCase(), eventRowId, ctx.clock.now()],
      );
      return { status: 'manual_review', reason: 'invoice_for_other_provider_subscription', subVersionAfter: found.version };
    }
  }
  const sub = await applyUpgrade(ctx, tx, found, meta, { amount, currency });
  const line = obj.lines?.data?.[0];
  const periodEnd = epoch(line?.period?.end);
  const kind = sub.status === 'pending_payment' || obj.billing_reason === 'subscription_create' ? 'initial' : 'renewal';
  if (sub.billing_mode !== 'recurring' && !force) {
    // faktura odnawiania automatycznego na subskrypcji płaconej ręcznie (np. opłacona stara sesja karty po wyborze okresu próbnego albo BLIK, AUD-057):
    // wpłata do zwrotu, bez przypięcia i bez przedłużenia okresu. Przejście na plan płatny zmienia tryb wcześniej (applyUpgrade).
    await tx.query(
      `INSERT INTO payments(account_id, subscription_id, provider, provider_payment_id, kind, method, amount_minor, currency, status, webhook_event_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manual_review',$9,$10) ON CONFLICT (provider, provider_payment_id) DO NOTHING`,
      [sub.account_id, sub.id, ctx.payments.name, String(obj.id), kind, meta.gh_method ?? null, amount, currency.toUpperCase(), eventRowId, ctx.clock.now()],
    );
    return { status: 'manual_review', reason: 'billing_mode_conflict', subVersionAfter: sub.version };
  }
  return recordPaymentAndApply(ctx, tx, after, sub, {
    paymentId: String(obj.id), amount, currency, method: typeof meta.gh_method === 'string' ? meta.gh_method : null, kind, periodEnd, paidAt: created, eventRowId,
    providerSubId: providerSub, invoiceUrl: stripeUrl(obj.hosted_invoice_url), invoicePdfUrl: stripeUrl(obj.invoice_pdf), ...(replaces ? { replaces } : {}),
  }, created, force);
}

async function onPaymentIntentSucceeded(ctx: Ctx, tx: Tx, after: AfterCommit, obj: Obj, created: Date, force: boolean, eventRowId: number): Promise<HandlerResult> {
  // `invoice` istnieje tylko w API sprzed basil; później PaymentIntent faktury rozpoznajemy po braku naszych metadata manual_renewal (niżej)
  if (obj.invoice) return { status: 'ignored', reason: 'covered_by_invoice_paid' };
  if (obj.metadata?.gh_billing_mode !== 'manual_renewal') return { status: 'ignored', reason: 'not_manual_renewal_payment' };
  const found = await findSub(tx, ctx, obj);
  if (!found) return { status: 'ignored', reason: 'subscription_not_found' };
  const plusSwitch = pendingOfferOf(found)?.kind === 'plus_switch';
  const sub = await applyUpgrade(ctx, tx, found, metaOf(obj), { amount: Number(obj.amount_received ?? obj.amount ?? 0), currency: String(obj.currency ?? '') });
  if (sub.billing_mode !== 'manual_renewal') return { status: 'manual_review', reason: 'billing_mode_conflict', subVersionAfter: sub.version };
  // Standard kartą → Plus jednorazowo (BLIK/P24): przypięta subskrypcja karty jest zastąpiona tą wpłatą, inaczej dalej obciąża kartę,
  // a jej koniec albo nieudana płatność zawiesiłyby opłacony Plus (AUD-003)
  const replaces = plusSwitch && found.provider_sub_id && sub.plan_id !== found.plan_id ? { providerSubId: found.provider_sub_id, reason: 'plus_switch_manual' } : undefined;
  const kind = obj.metadata?.gh_kind === 'renewal' ? 'manual_renewal' : 'initial';
  return recordPaymentAndApply(ctx, tx, after, sub, {
    paymentId: String(obj.id), amount: Number(obj.amount_received ?? obj.amount ?? 0), currency: String(obj.currency ?? ''), method: obj.metadata?.gh_method ?? 'blik',
    kind: sub.status === 'pending_payment' ? 'initial' : kind === 'initial' ? 'manual_renewal' : kind, periodEnd: null, paidAt: created, eventRowId,
    ...(replaces ? { replaces } : {}),
  }, created, force);
}

async function onInvoiceFailed(ctx: Ctx, tx: Tx, after: AfterCommit, obj: Obj, created: Date): Promise<HandlerResult> {
  const sub = await findSub(tx, ctx, obj);
  if (!sub) return { status: 'ignored', reason: 'subscription_not_found' };
  const providerSub = providerSubIdOf(obj);
  if (otherProviderSub(sub, providerSub) || replacedProviderSub(sub, providerSub)) return { status: 'ignored', reason: 'other_provider_subscription', subVersionAfter: sub.version };
  // pierwsza faktura subskrypcji, która nie jest (jeszcze) przypięta: nieudane zamówienie albo przejście na plan, a nie zaległość obecnej instancji
  if (obj.billing_reason === 'subscription_create' && providerSub && providerSub !== sub.provider_sub_id) {
    await audit(tx, ctx.clock.now(), { actorType: 'provider', action: 'invoice.initial_payment_failed', entityType: 'subscription', entityId: sub.id, meta: { invoiceId: String(obj.id), providerSubId: providerSub } });
    // pierwsza wpłata zamówienia (SEPA) się nie udała: nie jest już w drodze, zamówienie wygasa zwykłym TTL (subskrypcję u dostawcy anuluje wygaśnięcie)
    if (sub.payment_pending_at && providerSub === sub.pending_provider_sub_id) await setCols(tx, sub.id, { payment_pending_at: null, updated_at: ctx.clock.now() });
    return { status: 'ignored', reason: 'initial_payment_failed', subVersionAfter: sub.version };
  }
  if (isStale(sub, created)) return { status: 'skipped_stale', subVersionAfter: sub.version };
  const r = await applyEvent(ctx, tx, after, sub, 'PAYMENT_OVERDUE', {
    set: { last_event_at: maxDate(sub.last_event_at, created) }, actor: { type: 'provider' }, reason: `invoice_failed:${obj.id}`,
  });
  if (!r.applied) return { status: 'ignored', reason: r.denied ? `transition_denied:${r.denied}` : 'already_in_state', subVersionAfter: sub.version };
  return { status: 'processed', subVersionAfter: r.sub.version };
}

async function onSubscriptionUpdated(ctx: Ctx, tx: Tx, after: AfterCommit, obj: Obj, created: Date): Promise<HandlerResult> {
  const sub = await findSub(tx, ctx, obj);
  if (!sub) return { status: 'ignored', reason: 'subscription_not_found' };
  if (otherProviderSub(sub, refId(obj.id))) return { status: 'ignored', reason: 'other_provider_subscription', subVersionAfter: sub.version };
  // Przypina wyłącznie opłacona sesja albo invoice.paid. `active`/`trialing` przed wpłatą (SEPA w drodze, przejście z triala)
  // nie może zająć provider_sub_id: invoice.payment_failed uznałby to za zaległość obecnej instancji i zablokował ponowienie.
  if (!sub.provider_sub_id) return { status: 'ignored', reason: 'unbound_provider_subscription', subVersionAfter: sub.version };
  if (isStale(sub, created)) return { status: 'skipped_stale', subVersionAfter: sub.version };
  // Zamówienie (pending_payment) nie dostaje znacznika z customer.subscription.updated: Stripe nie gwarantuje kolejności, a invoice.paid
  // z wcześniejszym `created` uznany za starszy zostawiłby opłacone zamówienie bez instancji (AUD-012).
  const set: Record<string, unknown> = sub.status === 'pending_payment' ? {} : { last_event_at: maxDate(sub.last_event_at, created) };
  if (typeof obj.cancel_at_period_end === 'boolean') set.cancel_at_period_end = obj.cancel_at_period_end;
  // Koniec opłaconego okresu ustawia wyłącznie wpłata (invoice.paid / payment_intent.succeeded).
  // Stripe przesuwa items.data[].current_period_end już przy otwarciu faktury odnowienia, także gdy status to past_due
  // i pieniądze nie weszły. Skopiowanie tego przedłużyłoby widoczny okres i anulowanie na jego koniec bez zapłaty.

  let event: SubEvent | null = null;
  if ((obj.status === 'past_due' || obj.status === 'unpaid') && sub.status === 'active') event = 'PAYMENT_OVERDUE';
  else if (obj.status === 'active' && sub.status === 'past_due') event = 'PAYMENT_SUCCEEDED';
  if (event) {
    const r = await applyEvent(ctx, tx, after, sub, event, { set, actor: { type: 'provider' }, reason: `subscription_updated:${obj.status}` });
    return { status: 'processed', subVersionAfter: r.applied ? r.sub.version : sub.version };
  }
  set.updated_at = ctx.clock.now();
  await setCols(tx, sub.id, set, true);
  return { status: 'processed', subVersionAfter: sub.version + 1 };
}

async function onSubscriptionDeleted(ctx: Ctx, tx: Tx, after: AfterCommit, obj: Obj, created: Date): Promise<HandlerResult> {
  const sub = await findSub(tx, ctx, obj);
  if (!sub) return { status: 'ignored', reason: 'subscription_not_found' };
  // koniec usługi tylko po końcu PRZYPIĘTEJ subskrypcji (nie starej po przejściu na Plus ani nieudanej próby zamówienia)
  if (!sub.provider_sub_id || refId(obj.id) !== sub.provider_sub_id) return { status: 'ignored', reason: 'other_provider_subscription', subVersionAfter: sub.version };
  if (isStale(sub, created)) return { status: 'skipped_stale', subVersionAfter: sub.version };
  const r = await applyEvent(ctx, tx, after, sub, 'SUBSCRIPTION_ENDED', {
    set: { last_event_at: maxDate(sub.last_event_at, created), cancel_at_period_end: false }, actor: { type: 'provider' }, reason: 'provider_subscription_deleted',
  });
  if (!r.applied) return { status: 'ignored', reason: r.denied ? `transition_denied:${r.denied}` : 'already_in_state', subVersionAfter: sub.version };
  return { status: 'processed', subVersionAfter: r.sub.version };
}

interface ChargedPayment { id: string; subscription_id: string | null; provider_payment_id: string; status: string }

/**
 * Wpłata, której dotyczy obciążenie (Charge albo Dispute): jednorazowa (BLIK/P24) jest zapisana pod id PaymentIntentu, a cykliczna pod id faktury.
 * Od API basil obciążenie nie wskazuje faktury, więc fakturę PaymentIntentu podaje dostawca.
 */
async function paymentOfCharge(ctx: Ctx, tx: Tx, obj: Obj): Promise<ChargedPayment | null> {
  const pi = refId(obj.payment_intent);
  const byIds = async (ids: string[]) => ids.length
    ? ((await tx.query(`SELECT id, subscription_id, provider_payment_id, status FROM payments WHERE provider=$1 AND provider_payment_id = ANY($2::text[]) ORDER BY created_at LIMIT 1 FOR UPDATE`, [ctx.payments.name, ids])).rows[0] as ChargedPayment | undefined) ?? null
    : null;
  const direct = await byIds([pi, refId(obj.invoice)].filter((x): x is string => !!x));
  if (direct || !pi || !ctx.payments.invoiceIdForPaymentIntent) return direct;
  const invoice = await ctx.payments.invoiceIdForPaymentIntent(pi);
  return invoice ? byIds([invoice]) : null;
}

/** Zwrot nie zmienia stanu subskrypcji (o końcu usługi decyduje support, np. anulując subskrypcję w Stripe); pełny zwrot oznacza wpłatę jako zwróconą. */
async function onChargeRefunded(ctx: Ctx, tx: Tx, obj: Obj, created: Date): Promise<HandlerResult> {
  const pay = await paymentOfCharge(ctx, tx, obj);
  if (!pay) return { status: 'ignored', reason: 'payment_not_found' };
  const now = ctx.clock.now();
  const refunded = Number(obj.amount_refunded ?? 0);
  const full = obj.refunded === true || (refunded > 0 && refunded >= Number(obj.amount ?? Number.POSITIVE_INFINITY));
  await audit(tx, now, {
    actorType: 'provider', action: full ? 'payment.refunded' : 'payment.partially_refunded', entityType: 'subscription', entityId: pay.subscription_id ?? pay.id,
    meta: { paymentId: pay.provider_payment_id, chargeId: refId(obj.id), amountRefundedMinor: refunded, currency: String(obj.currency ?? '').toUpperCase(), eventCreated: created.toISOString() },
  });
  if (full) await tx.query(`UPDATE payments SET status='refunded', refund_handled_at=COALESCE(refund_handled_at, $2) WHERE id=$1 AND status <> 'refunded'`, [pay.id, now]);
  return { status: 'processed' };
}

async function onDisputeCreated(ctx: Ctx, tx: Tx, obj: Obj): Promise<HandlerResult> {
  const pay = await paymentOfCharge(ctx, tx, obj);
  await audit(tx, ctx.clock.now(), {
    actorType: 'provider', action: 'charge.dispute.created',
    entityType: pay ? 'subscription' : 'charge', entityId: pay ? pay.subscription_id ?? pay.id : String(refId(obj.charge) ?? obj.id),
    meta: { disputeId: refId(obj.id), chargeId: refId(obj.charge), paymentId: pay?.provider_payment_id ?? null, amountMinor: obj.amount ?? null, currency: String(obj.currency ?? '').toUpperCase(), reason: obj.reason ?? null },
  });
  return { status: 'manual_review', reason: 'dispute_opened' };
}

/**
 * Zwrot, który nie doszedł do skutku (np. BLIK odrzucony przez bank): wpłata wraca do `succeeded`, a `refund_handled_at` znika,
 * żeby lista niezwróconych wpłat admina znowu ją widziała. Starsze `refund.failed` nie cofa nowszego udanego `charge.refunded`.
 */
async function onRefundFailed(ctx: Ctx, tx: Tx, obj: Obj, created: Date): Promise<HandlerResult> {
  if (obj.status !== 'failed' && obj.status !== 'canceled') return { status: 'ignored', reason: 'refund_not_failed' };
  const pay = await paymentOfCharge(ctx, tx, obj);
  if (!pay) return { status: 'ignored', reason: 'payment_not_found' };
  const entityId = pay.subscription_id ?? pay.id;
  let cleared = false;
  if (pay.status === 'refunded') {
    const newer = await tx.query(
      `SELECT 1 FROM audit_log WHERE action='payment.refunded' AND entity_type='subscription' AND entity_id=$1
         AND meta->>'paymentId'=$2 AND meta->>'eventCreated' IS NOT NULL AND (meta->>'eventCreated')::timestamptz > $3 LIMIT 1`,
      [entityId, pay.provider_payment_id, created],
    );
    if ((newer.rowCount ?? 0) === 0) {
      const upd = await tx.query(`UPDATE payments SET status='succeeded', refund_handled_at=NULL WHERE id=$1 AND status='refunded'`, [pay.id]);
      cleared = (upd.rowCount ?? 0) > 0;
    }
  }
  await audit(tx, ctx.clock.now(), {
    actorType: 'provider', action: 'payment.refund_failed', entityType: 'subscription', entityId,
    meta: {
      paymentId: pay.provider_payment_id, refundId: refId(obj.id), status: obj.status, amountMinor: obj.amount ?? null,
      currency: String(obj.currency ?? '').toUpperCase(), eventCreated: created.toISOString(), refundHandledAtCleared: cleared,
    },
  });
  return { status: 'manual_review', reason: cleared || pay.status !== 'refunded' ? 'refund_failed' : 'refund_failed_after_newer_refund' };
}

async function onDisputeClosed(ctx: Ctx, tx: Tx, obj: Obj): Promise<HandlerResult> {
  const pay = await paymentOfCharge(ctx, tx, obj);
  await audit(tx, ctx.clock.now(), {
    actorType: 'provider', action: 'charge.dispute.closed',
    entityType: pay ? 'subscription' : 'charge', entityId: pay ? pay.subscription_id ?? pay.id : String(refId(obj.charge) ?? obj.id),
    meta: { disputeId: refId(obj.id), paymentId: pay?.provider_payment_id ?? null, status: obj.status ?? null },
  });
  return { status: 'processed' };
}
