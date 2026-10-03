import { createHmac, timingSafeEqual } from 'node:crypto';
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
// ---------------------------------------------------------------------------------------------
let evSeq = 0;
export function stripeEvent(type: string, object: Record<string, unknown>, o: { id?: string; created: Date }) {
  return { id: o.id ?? `evt_fake_${++evSeq}`, object: 'event', type, created: Math.floor(o.created.getTime() / 1000), data: { object } };
}

export const StripeFixtures = {
  checkoutSubscriptionCompleted(o: { sessionId: string; subscriptionId: string; providerSubId: string; method?: string }) {
    return {
      id: o.sessionId, object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: o.providerSubId,
      metadata: { gh_subscription_id: o.subscriptionId, gh_method: o.method ?? 'card', gh_billing_mode: 'recurring' },
    };
  },
  invoicePaid(o: { invoiceId: string; subscriptionId: string; providerSubId: string; amount: number; currency: string; periodStart: Date; periodEnd: Date; reason?: string }) {
    return {
      id: o.invoiceId, object: 'invoice', subscription: o.providerSubId, amount_paid: o.amount, currency: o.currency.toLowerCase(),
      billing_reason: o.reason ?? 'subscription_cycle',
      subscription_details: { metadata: { gh_subscription_id: o.subscriptionId } },
      lines: { data: [{ period: { start: Math.floor(o.periodStart.getTime() / 1000), end: Math.floor(o.periodEnd.getTime() / 1000) } }] },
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
      current_period_end: o.periodEnd ? Math.floor(o.periodEnd.getTime() / 1000) : undefined,
      metadata: { gh_subscription_id: o.subscriptionId },
    };
  },
  paymentIntentSucceeded(o: { piId: string; subscriptionId: string; amount: number; currency: string; kind?: 'initial' | 'renewal'; method?: string }) {
    return {
      id: o.piId, object: 'payment_intent', amount: o.amount, amount_received: o.amount, currency: o.currency.toLowerCase(), invoice: null,
      payment_method_types: [o.method ?? 'blik'],
      metadata: { gh_subscription_id: o.subscriptionId, gh_billing_mode: 'manual_renewal', gh_kind: o.kind ?? 'initial', gh_method: o.method ?? 'blik' },
    };
  },
};
