import { createHmac, timingSafeEqual } from 'node:crypto';
import type Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../infra/stripe-provider.js';
import {
  WebhookSignatureError,
  type CheckoutRequest,
  type CheckoutSession,
  type PaymentProvider,
  type ProviderEvent,
} from '../ports.js';

/**
 * Fake Stripe: ten sam schemat podpisu co Stripe (`t=<ts>,v1=HMAC_SHA256(secret, "<ts>.<body>")`),
 * więc test webhooka przechodzi przez identyczną ścieżkę HTTP jak produkcja.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  /** Atrapa nie rozmawia ze Stripe, więc brak stripe_price_id nie blokuje zakupu. Test może nadpisać metodę. */
  purchasablePrice(_stripePriceId: string | null): boolean { return true; }
  checkouts: Array<CheckoutRequest & CheckoutSession> = [];
  cancelled: Array<{ providerSubId: string; atPeriodEnd: boolean }> = [];
  resumed: string[] = [];
  /** wstrzymane i wznowione pobieranie (pauseCollection / resumeCollection: nieudane i udane zakładanie po wpłacie) */
  pausedCollection: string[] = [];
  resumedCollection: string[] = [];
  /** sesje Checkout zamknięte przez expireCheckout (wygaśnięcie zamówienia) */
  expiredSessions: string[] = [];
  private seq = 0;
  private byIdem = new Map<string, CheckoutSession>();

  constructor(public readonly webhookSecret = 'whsec_fake_test_secret') {}

  async ensureCustomer(i: { accountId: string; email: string; existingCustomerId?: string | null }) {
    return { customerId: i.existingCustomerId ?? `cus_fake_${i.accountId.slice(0, 8)}` };
  }
  async createCheckout(i: CheckoutRequest): Promise<CheckoutSession> {
    const ex = this.byIdem.get(i.idempotencyKey);
    if (ex) return ex; // jak Stripe: ten sam Idempotency-Key = ta sama sesja
    const n = ++this.seq;
    const s = { sessionId: `cs_fake_${n}`, url: `https://checkout.fake.invalid/pay/cs_fake_${n}` };
    this.byIdem.set(i.idempotencyKey, s);
    this.checkouts.push({ ...i, ...s });
    return s;
  }
  async cancelSubscription(i: { providerSubId: string; atPeriodEnd: boolean }) {
    this.cancelled.push(i);
  }
  async resumeSubscription(i: { providerSubId: string }) {
    this.resumed.push(i.providerSubId);
  }
  async pauseCollection(i: { providerSubId: string }) {
    this.pausedCollection.push(i.providerSubId);
  }
  async resumeCollection(i: { providerSubId: string }) {
    this.resumedCollection.push(i.providerSubId);
  }
  async expireCheckout(i: { sessionId: string }) {
    this.expiredSessions.push(i.sessionId);
  }
  /** Sesje portalu płatności (Stripe: billingPortal.sessions.create): test sprawdza klienta i adres powrotu. */
  portals: Array<{ customerId: string; returnUrl: string; url: string }> = [];
  async createPortalSession(i: { customerId: string; returnUrl: string }) {
    const s = { ...i, url: `https://billing.fake.invalid/portal/${i.customerId}/${this.portals.length + 1}` };
    this.portals.push(s);
    return { url: s.url };
  }
  /** PaymentIntent → faktura (Stripe: invoicePayments.list); test wpisuje powiązanie sam. */
  invoiceByPaymentIntent = new Map<string, string>();
  async invoiceIdForPaymentIntent(paymentIntentId: string) {
    return this.invoiceByPaymentIntent.get(paymentIntentId) ?? null;
  }

  sign(body: string | Buffer, ts = Math.floor(Date.now() / 1000), secret = this.webhookSecret): string {
    const v1 = createHmac('sha256', secret).update(`${ts}.${body.toString()}`).digest('hex');
    return `t=${ts},v1=${v1}`;
  }

  parseWebhook(rawBody: Buffer, header: string | undefined): ProviderEvent {
    if (!header) throw new WebhookSignatureError('missing signature');
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
    const ts = parts['t'], v1 = parts['v1'];
    if (!ts || !v1) throw new WebhookSignatureError('malformed signature');
    const expected = createHmac('sha256', this.webhookSecret).update(`${ts}.${rawBody.toString()}`).digest();
    let given: Buffer;
    try {
      given = Buffer.from(v1, 'hex');
    } catch {
      throw new WebhookSignatureError();
    }
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookSignatureError();
    const raw = JSON.parse(rawBody.toString('utf8'));
    return { id: raw.id, type: raw.type, created: new Date(raw.created * 1000), raw };
  }
}

// ---------------------------------------------------------------------------------------------
// Budowniczowie zdarzeń w kształcie Stripe (podzbiór pól, z których korzysta handler).
// StripeFixtures = kształt API przypiętego w SDK (STRIPE_API_VERSION); `satisfies Fixture<…>` sprawdza nazwy pól typami SDK,
// więc pole, którego w tej wersji API nie ma (np. `invoice.subscription`), nie skompiluje się.
// LegacyStripeFixtures = kształt sprzed 2025-03-31.basil: endpoint webhooka w Dashboardzie może mieć starszą wersję API niż SDK.
// ---------------------------------------------------------------------------------------------
type Fixture<T> = T extends readonly (infer U)[] ? Fixture<U>[] : T extends object ? { [K in keyof T]?: Fixture<T[K]> } : T;
type Meta = Record<string, string>;
const ts = (d: Date) => Math.floor(d.getTime() / 1000);

let evSeq = 0;
export function stripeEvent(type: string, object: Record<string, unknown>, o: { id?: string; created: Date; apiVersion?: string }) {
  return {
    id: o.id ?? `evt_fake_${++evSeq}`, object: 'event', api_version: o.apiVersion ?? STRIPE_API_VERSION, type, created: ts(o.created), livemode: false,
    pending_webhooks: 1, request: { id: null, idempotency_key: null }, data: { object },
  };
}

const subscriptionMeta = (subscriptionId: string, method: string, extra: Meta = {}): Meta => ({
  gh_subscription_id: subscriptionId, gh_billing_mode: 'recurring', gh_method: method, gh_kind: 'initial', ...extra,
});

export const StripeFixtures = {
  checkoutSubscriptionCompleted(o: { sessionId: string; subscriptionId: string; providerSubId: string; method?: string; meta?: Meta; invoiceId?: string; customerId?: string }) {
    return {
      id: o.sessionId, object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid', livemode: false,
      customer: o.customerId ?? 'cus_fake', subscription: o.providerSubId, invoice: o.invoiceId ?? null, payment_intent: null, client_reference_id: o.subscriptionId,
      metadata: subscriptionMeta(o.subscriptionId, o.method ?? 'card', o.meta),
    } satisfies Fixture<Stripe.Checkout.Session>;
  },
  /** Checkout jednorazowy (mode=payment, BLIK/P24): wiązanie i wpłata przychodzą w payment_intent.succeeded. */
  checkoutPaymentCompleted(o: { sessionId: string; subscriptionId: string; piId: string; amount: number; currency: string; method?: string; kind?: 'initial' | 'renewal' | 'upgrade' }) {
    return {
      id: o.sessionId, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', livemode: false,
      customer: 'cus_fake', subscription: null, invoice: null, payment_intent: o.piId, client_reference_id: o.subscriptionId,
      amount_total: o.amount, currency: o.currency.toLowerCase(),
      metadata: { gh_subscription_id: o.subscriptionId, gh_billing_mode: 'manual_renewal', gh_method: o.method ?? 'blik', gh_kind: o.kind ?? 'initial' },
    } satisfies Fixture<Stripe.Checkout.Session>;
  },
  invoicePaid(o: { invoiceId: string; subscriptionId: string; providerSubId: string; amount: number; currency: string; periodStart: Date; periodEnd: Date; reason?: string; meta?: Meta; hostedInvoiceUrl?: string; invoicePdf?: string }) {
    return {
      ...(o.hostedInvoiceUrl ? { hosted_invoice_url: o.hostedInvoiceUrl } : {}),
      ...(o.invoicePdf ? { invoice_pdf: o.invoicePdf } : {}),
      id: o.invoiceId, object: 'invoice', status: 'paid', livemode: false, customer: 'cus_fake', currency: o.currency.toLowerCase(),
      billing_reason: (o.reason ?? 'subscription_cycle') as Stripe.Invoice.BillingReason,
      amount_due: o.amount, amount_paid: o.amount, amount_remaining: 0, subtotal: o.amount, total: o.amount, total_excluding_tax: o.amount,
      period_start: ts(o.periodStart), period_end: ts(o.periodStart),
      parent: {
        type: 'subscription_details', quote_details: null,
        subscription_details: { subscription: o.providerSubId, metadata: subscriptionMeta(o.subscriptionId, 'card', o.meta) },
      },
      lines: {
        object: 'list', has_more: false,
        data: [{
          id: `il_${o.invoiceId}`, object: 'line_item', amount: o.amount, currency: o.currency.toLowerCase(), subscription: o.providerSubId,
          period: { start: ts(o.periodStart), end: ts(o.periodEnd) },
          parent: { type: 'subscription_item_details', invoice_item_details: null, subscription_item_details: { subscription: o.providerSubId, subscription_item: `si_${o.providerSubId}`, invoice_item: null, proration: false, proration_details: null } },
        }],
      },
      metadata: {},
    } satisfies Fixture<Stripe.Invoice>;
  },
  invoiceFailed(o: { invoiceId: string; subscriptionId: string; providerSubId: string; amount: number; currency: string; reason?: string }) {
    return {
      id: o.invoiceId, object: 'invoice', status: 'open', livemode: false, customer: 'cus_fake', currency: o.currency.toLowerCase(),
      billing_reason: (o.reason ?? 'subscription_cycle') as Stripe.Invoice.BillingReason,
      amount_due: o.amount, amount_paid: 0, amount_remaining: o.amount, attempt_count: 1, attempted: true,
      parent: {
        type: 'subscription_details', quote_details: null,
        subscription_details: { subscription: o.providerSubId, metadata: subscriptionMeta(o.subscriptionId, 'card') },
      },
      metadata: {},
    } satisfies Fixture<Stripe.Invoice>;
  },
  subscriptionUpdated(o: { providerSubId: string; subscriptionId: string; status: Stripe.Subscription.Status; cancelAtPeriodEnd?: boolean; periodEnd?: Date; periodStart?: Date }) {
    return {
      id: o.providerSubId, object: 'subscription', status: o.status, livemode: false, customer: 'cus_fake', cancel_at_period_end: o.cancelAtPeriodEnd ?? false,
      items: {
        object: 'list', has_more: false,
        data: o.periodEnd ? [{
          id: `si_${o.providerSubId}`, object: 'subscription_item', subscription: o.providerSubId, quantity: 1,
          current_period_start: ts(o.periodStart ?? new Date(o.periodEnd.getTime() - 31 * 86400000)), current_period_end: ts(o.periodEnd),
        }] : [],
      },
      metadata: subscriptionMeta(o.subscriptionId, 'card'),
    } satisfies Fixture<Stripe.Subscription>;
  },
  subscriptionDeleted(o: { providerSubId: string; subscriptionId: string }) {
    return {
      id: o.providerSubId, object: 'subscription', status: 'canceled', livemode: false, customer: 'cus_fake', cancel_at_period_end: false,
      metadata: subscriptionMeta(o.subscriptionId, 'card'),
    } satisfies Fixture<Stripe.Subscription>;
  },
  paymentIntentSucceeded(o: { piId: string; subscriptionId: string; amount: number; currency: string; kind?: 'initial' | 'renewal'; method?: string }) {
    return {
      id: o.piId, object: 'payment_intent', status: 'succeeded', livemode: false, customer: 'cus_fake',
      amount: o.amount, amount_received: o.amount, currency: o.currency.toLowerCase(), latest_charge: `ch_${o.piId}`,
      payment_method_types: [o.method ?? 'blik'],
      metadata: { gh_subscription_id: o.subscriptionId, gh_billing_mode: 'manual_renewal', gh_kind: o.kind ?? 'initial', gh_method: o.method ?? 'blik' },
    } satisfies Fixture<Stripe.PaymentIntent>;
  },
  /** PaymentIntent faktury subskrypcji: bez naszych metadata i (od basil) bez pola `invoice`. */
  invoicePaymentIntentSucceeded(o: { piId: string; amount: number; currency: string }) {
    return {
      id: o.piId, object: 'payment_intent', status: 'succeeded', livemode: false, customer: 'cus_fake',
      amount: o.amount, amount_received: o.amount, currency: o.currency.toLowerCase(), latest_charge: `ch_${o.piId}`, payment_method_types: ['card'], metadata: {},
    } satisfies Fixture<Stripe.PaymentIntent>;
  },
  paymentIntentFailed(o: { piId: string; subscriptionId: string; amount: number; currency: string; code?: string; method?: string }) {
    return {
      id: o.piId, object: 'payment_intent', status: 'requires_payment_method', livemode: false, amount: o.amount, amount_received: 0, currency: o.currency.toLowerCase(),
      last_payment_error: { type: 'card_error', code: o.code ?? 'payment_intent_payment_attempt_failed' },
      metadata: { gh_subscription_id: o.subscriptionId, gh_billing_mode: 'manual_renewal', gh_kind: 'initial', gh_method: o.method ?? 'blik' },
    } satisfies Fixture<Stripe.PaymentIntent>;
  },
  chargeRefunded(o: { chargeId: string; piId: string; amount: number; amountRefunded?: number; currency: string }) {
    const refunded = o.amountRefunded ?? o.amount;
    return {
      id: o.chargeId, object: 'charge', status: 'succeeded', livemode: false, paid: true, captured: true, payment_intent: o.piId,
      amount: o.amount, amount_captured: o.amount, amount_refunded: refunded, refunded: refunded >= o.amount, currency: o.currency.toLowerCase(), metadata: {},
    } satisfies Fixture<Stripe.Charge>;
  },
  disputeCreated(o: { disputeId: string; chargeId: string; piId: string; amount: number; currency: string; reason?: string }) {
    return {
      id: o.disputeId, object: 'dispute', status: 'needs_response', livemode: false, charge: o.chargeId, payment_intent: o.piId,
      amount: o.amount, currency: o.currency.toLowerCase(), reason: o.reason ?? 'fraudulent', metadata: {},
    } satisfies Fixture<Stripe.Dispute>;
  },
};

/** Kształt sprzed API 2025-03-31.basil (`invoice.subscription`, `invoice.subscription_details`, `subscription.current_period_end`, `payment_intent.invoice`). */
export const LegacyStripeFixtures = {
  apiVersion: '2024-06-20',
  invoicePaid(o: { invoiceId: string; subscriptionId: string; providerSubId: string; amount: number; currency: string; periodStart: Date; periodEnd: Date; reason?: string; meta?: Meta }) {
    return {
      id: o.invoiceId, object: 'invoice', subscription: o.providerSubId, amount_paid: o.amount, currency: o.currency.toLowerCase(),
      billing_reason: o.reason ?? 'subscription_cycle',
      subscription_details: { metadata: { gh_subscription_id: o.subscriptionId, ...o.meta } },
      lines: { data: [{ period: { start: ts(o.periodStart), end: ts(o.periodEnd) } }] },
    };
  },
  invoiceFailed(o: { invoiceId: string; subscriptionId: string; providerSubId: string; amount: number; currency: string }) {
    return {
      id: o.invoiceId, object: 'invoice', subscription: o.providerSubId, amount_due: o.amount, currency: o.currency.toLowerCase(),
      subscription_details: { metadata: { gh_subscription_id: o.subscriptionId } },
    };
  },
  subscriptionUpdated(o: { providerSubId: string; subscriptionId: string; status: string; cancelAtPeriodEnd?: boolean; periodEnd?: Date }) {
    return {
      id: o.providerSubId, object: 'subscription', status: o.status, cancel_at_period_end: o.cancelAtPeriodEnd ?? false,
      current_period_end: o.periodEnd ? ts(o.periodEnd) : undefined,
      metadata: { gh_subscription_id: o.subscriptionId },
    };
  },
  invoicePaymentIntentSucceeded(o: { piId: string; invoiceId: string; amount: number; currency: string }) {
    return { id: o.piId, object: 'payment_intent', amount: o.amount, amount_received: o.amount, currency: o.currency.toLowerCase(), invoice: o.invoiceId, metadata: {} };
  },
  chargeRefunded(o: { chargeId: string; piId: string; invoiceId?: string; amount: number; currency: string }) {
    return { id: o.chargeId, object: 'charge', payment_intent: o.piId, invoice: o.invoiceId ?? null, amount: o.amount, amount_refunded: o.amount, refunded: true, currency: o.currency.toLowerCase() };
  },
};
