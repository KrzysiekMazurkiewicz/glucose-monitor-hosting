/**
 * Prawdziwe zdarzenia Stripe z konta testowego (API konta 2026-08-26.dahlia; dla czytanych pól identyczne z 2026-09-30.endive),
 * nagrane 2026-10-03 (internal/stripe-real-events.md, §9). Przycięte do pól z raportu; id i czasy prawdziwe.
 * `gh` podmienia gh_subscription_id na subskrypcję z testu; `with` nadpisuje pola obiektu (zdarzenia zbudowane z tych samych kształtów).
 */
type Obj = Record<string, any>;
const API = '2026-08-26.dahlia';
const META = (gh: string, extra: Obj = {}) => ({ gh_kind: 'initial', gh_account_id: '00000000-0000-4000-8000-000000000000', gh_method: 'card', gh_subscription_id: gh, gh_billing_mode: 'recurring', ...extra });
const ev = (id: string, type: string, created: number, object: Obj, extra: Obj = {}) => ({ id, object: 'event', type, api_version: API, created, livemode: false, data: { object, ...extra } });

export const REAL = {
  cardSub: 'sub_1UMV62A0n6RjMTvvZe5WGdUa',
  cardInvoice: 'in_1UMV60A0n6RjMTvvTn72ToRk',
  cardPi: 'pi_3UMV60A0n6RjMTvv05FFu2Gz',
  blikPi: 'pi_3UMVC0A0n6RjMTvv0BMloqsY',
  disputePi: 'pi_3UMVDjA0n6RjMTvv1kDgkPSc',
};

export function cardCheckoutCompleted(gh: string, w: Obj = {}) {
  return ev('evt_1UMV64A0n6RjMTvvK81K9C25', 'checkout.session.completed', 1791042216, {
    id: 'cs_test_a1mUaHelfpP3V5swMwjk19JiTeutkEZ7Z59BuiLsh3MWdT7JifjyWGHdYu', object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid',
    subscription: REAL.cardSub, invoice: REAL.cardInvoice, payment_intent: null, currency: 'eur', amount_total: 349, metadata: META(gh),
    allowed_payment_method_types: ['card'], payment_method_types: ['card'], ...w,
  });
}

/** invoice.paid / invoice.payment_failed w kształcie z §9 (subscription i subscription_details nie istnieją; id subskrypcji w parent). */
export function invoice(type: 'invoice.paid' | 'invoice.payment_failed', gh: string, w: { eventId?: string; created?: number; id?: string; sub?: string; reason?: string; amount?: number; currency?: string; start?: number; end?: number; meta?: Obj } = {}) {
  const paid = type === 'invoice.paid';
  const sub = w.sub ?? REAL.cardSub;
  const amount = w.amount ?? 349;
  return ev(w.eventId ?? (paid ? 'evt_1UMV63A0n6RjMTvvS3up6Xu0' : 'evt_1UMV8xA0n6RjMTvvfCJ0N849'), type, w.created ?? 1791042215, {
    id: w.id ?? REAL.cardInvoice, object: 'invoice', status: paid ? 'paid' : 'open', billing_reason: w.reason ?? 'subscription_create', currency: w.currency ?? 'eur',
    amount_due: amount, amount_paid: paid ? amount : 0, total_excluding_tax: amount, attempt_count: paid ? 0 : 1,
    parent: { quote_details: null, subscription_details: { metadata: META(gh, w.meta), subscription: sub }, type: 'subscription_details' },
    metadata: {},
    lines: { data: [{ period: { end: w.end ?? 1793720607, start: w.start ?? 1791042207 }, parent: { subscription_item_details: { subscription: sub } } }] },
    next_payment_attempt: paid ? null : 1796476919,
  });
}

/** customer.subscription.updated / .deleted z §9: `current_period_end` tylko na pozycjach. */
export function subscription(type: 'customer.subscription.updated' | 'customer.subscription.deleted', gh: string, w: { eventId: string; created: number; id?: string; status: string; cancelAtPeriodEnd?: boolean; start?: number; end?: number; previous?: Obj; meta?: Obj }) {
  return ev(w.eventId, type, w.created, {
    id: w.id ?? REAL.cardSub, object: 'subscription', status: w.status, cancel_at_period_end: w.cancelAtPeriodEnd ?? false,
    items: { data: [{ current_period_start: w.start ?? 1796312607, current_period_end: w.end ?? 1798991007 }] },
    latest_invoice: 'in_1UMV8qA0n6RjMTvvV9PfAJDN', metadata: META(gh, w.meta),
  }, w.previous ? { previous_attributes: w.previous } : {});
}

/** PaymentIntent faktury subskrypcji: bez metadata gh_* i bez `invoice`. */
export const subscriptionPiSucceeded = () => ev('evt_3UMV60A0n6RjMTvv0nlrrCas', 'payment_intent.succeeded', 1791042214, {
  id: REAL.cardPi, object: 'payment_intent', status: 'succeeded', amount: 349, amount_received: 349, currency: 'eur', metadata: {}, payment_method_types: ['card'],
  last_payment_error: {}, payment_details: { customer_reference: null, order_reference: 'cs_test_a1mUaHelfpP3V5swMwjk19JiTeutkEZ7Z59BuiLsh3MWdT7JifjyWGHdYu' },
});

export const blikPiSucceeded = (gh: string) => ev('evt_3UMVC0A0n6RjMTvv0FfyIGYj', 'payment_intent.succeeded', 1791042603, {
  id: REAL.blikPi, object: 'payment_intent', status: 'succeeded', amount: 1499, amount_received: 1499, currency: 'pln',
  metadata: META(gh, { gh_method: 'blik', gh_billing_mode: 'manual_renewal' }), payment_method_types: ['blik'], last_payment_error: {},
  payment_details: { customer_reference: null, order_reference: 'cs_test_a1eXIBlodcSEUcGiK4vmeeKBtOxzjQwq2Et26YNBIQEgqNg8t4B9sa2yqA' },
});

export const blikCheckoutCompleted = (gh: string) => ev('evt_1UMVCKA0n6RjMTvv44VW0X4D', 'checkout.session.completed', 1791042603, {
  id: 'cs_test_a1eXIBlodcSEUcGiK4vmeeKBtOxzjQwq2Et26YNBIQEgqNg8t4B9sa2yqA', object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid',
  subscription: null, invoice: null, payment_intent: REAL.blikPi, currency: 'pln', amount_total: 1499,
  metadata: META(gh, { gh_method: 'blik', gh_billing_mode: 'manual_renewal' }), allowed_payment_method_types: ['blik'], payment_method_types: ['blik'],
});

export const blikPiFailed = (gh: string) => ev('evt_3UMVGyA0n6RjMTvv1nwMl5Ta', 'payment_intent.payment_failed', 1791042902, {
  id: 'pi_3UMVGyA0n6RjMTvv1tGyhXiF', object: 'payment_intent', status: 'requires_payment_method', amount: 1499, amount_received: 0, currency: 'pln',
  metadata: META(gh, { gh_method: 'blik', gh_billing_mode: 'manual_renewal' }), payment_method_types: ['blik'],
  last_payment_error: { code: 'payment_method_provider_decline', decline_code: 'generic_decline', type: 'card_error' },
});

export const sepaCheckoutCompleted = (gh: string, w: { eventId?: string; sessionId?: string; sub: string; invoiceId?: string; created?: number }) => ev(w.eventId ?? 'evt_1UMVJoA0n6RjMTvvNqJhpadL', 'checkout.session.completed', w.created ?? 1791043068, {
  id: w.sessionId ?? 'cs_test_a1ifRL9HlNuqFYPd2iiCcmL71SWtNmYVLXraDHZHujxXhXsm471Vr6o1FJ', object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'unpaid',
  subscription: w.sub, invoice: w.invoiceId ?? 'in_1UMVJkA0n6RjMTvvuQPEgqcv', payment_intent: null, currency: 'eur', amount_total: 349,
  metadata: META(gh, { gh_method: 'sepa_debit' }), allowed_payment_method_types: ['sepa_debit'], payment_method_types: ['sepa_debit'],
});

export const disputeCreated = () => ev('evt_1UMVDnA0n6RjMTvv1Qq9cZJe', 'charge.dispute.created', 1791042692, {
  id: 'du_1UMVDkA0n6RjMTvvX29Xl65r', object: 'dispute', charge: 'ch_3UMVDjA0n6RjMTvv1X1nxc4J', payment_intent: REAL.disputePi,
  amount: 349, currency: 'eur', reason: 'fraudulent', status: 'needs_response', metadata: {}, is_charge_refundable: false,
});

/** charge.refunded (karta, faktura subskrypcji): obciążenie wskazuje tylko PaymentIntent. */
export const cardChargeRefunded = () => ev('evt_3UMV60A0n6RjMTvv0ccHM6VH', 'charge.refunded', 1791042770, {
  id: 'ch_3UMV60A0n6RjMTvv0oDH0vaR', object: 'charge', status: 'succeeded', amount: 349, amount_refunded: 349, refunded: true, currency: 'eur',
  payment_intent: REAL.cardPi, metadata: {}, payment_method_details: { type: 'card' },
}, { previous_attributes: {} });

/** Zwrot BLIK: id `pyr_…`, obciążenie `py_…` (nie `ch_…`). `charge.refunded` BLIK ma ten sam kształt co karta, z `py_…`. */
export const blikRefund = (type: 'refund.created' | 'refund.updated' | 'refund.failed', status: string, eventId = 'evt_1UMVEaA0n6RjMTvvQlnK55rR', created = 1791042744) => ev(eventId, type, created, {
  id: 'pyr_1UMVEaA0n6RjMTvvNMARsIrk', object: 'refund', status, amount: 1499, currency: 'pln', charge: 'py_3UMVC0A0n6RjMTvv0Rc8VAd8', payment_intent: REAL.blikPi, metadata: { e2e: 'true' },
}, { previous_attributes: {} });
export const blikChargeRefunded = () => ev('evt_3UMVC0A0n6RjMTvv0blikRef', 'charge.refunded', 1791042745, {
  id: 'py_3UMVC0A0n6RjMTvv0Rc8VAd8', object: 'charge', status: 'succeeded', amount: 1499, amount_refunded: 1499, refunded: true, currency: 'pln',
  payment_intent: REAL.blikPi, metadata: {}, payment_method_details: { type: 'blik' },
}, { previous_attributes: {} });

/** Ceny na prod_VMtxCzSD3eggGm (stan konta testowego), lookup_key = stare id planów. */
export const SANDBOX_PRICES = [
  { id: 'price_1UMA9QA0n6RjMTvvzfgNf1iJ', currency: 'eur', unit_amount: 349, interval: 'month', lookup_key: 'standard-month-eur' },
  { id: 'price_1UMA9QA0n6RjMTvvbsRCFM6Y', currency: 'eur', unit_amount: 3490, interval: 'year', lookup_key: 'standard-year-eur' },
  { id: 'price_1UMA9RA0n6RjMTvvrZNCxevO', currency: 'pln', unit_amount: 1499, interval: 'month', lookup_key: 'standard-month-pln' },
].map((p) => ({
  id: p.id, object: 'price', active: true, livemode: false, currency: p.currency, unit_amount: p.unit_amount, type: 'recurring', billing_scheme: 'per_unit',
  lookup_key: p.lookup_key, product: 'prod_VMtxCzSD3eggGm', tax_behavior: 'unspecified', metadata: { gh_plan_id: p.lookup_key },
  recurring: { interval: p.interval, interval_count: 1, usage_type: 'licensed' },
}));
