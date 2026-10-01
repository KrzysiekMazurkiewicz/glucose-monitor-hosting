import Stripe from 'stripe';
import { WebhookSignatureError, type CheckoutRequest, type CheckoutSession, type PaymentProvider, type ProviderEvent } from '../ports.js';

/**
 * Implementacja Stripe (Billing + Checkout). NIE jest używana w testach i nie była uruchamiana z prawdziwym kluczem –
 * sprawdzona tylko typami i przez test weryfikacji podpisu (Stripe SDK `constructEvent` z sekretem testowym).
 * Klucze wyłącznie z env (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET).
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  private stripe: Stripe;
  constructor(secretKey: string, private webhookSecret: string) {
    this.stripe = new Stripe(secretKey || 'sk_test_not_configured');
  }

  async ensureCustomer(i: { accountId: string; email: string; existingCustomerId?: string | null }) {
    if (i.existingCustomerId) return { customerId: i.existingCustomerId };
    const c = await this.stripe.customers.create({ email: i.email, metadata: { gh_account_id: i.accountId } }, { idempotencyKey: `cust:${i.accountId}` });
    return { customerId: c.id };
  }

  async createCheckout(i: CheckoutRequest): Promise<CheckoutSession> {
    const meta = { gh_subscription_id: i.subscriptionId, gh_account_id: i.accountId, gh_billing_mode: i.billingMode, gh_method: i.method, gh_kind: i.kind, ...(i.targetPlanId ? { gh_plan_id: i.targetPlanId } : {}) };
    const common: any = { customer: i.customerId, success_url: i.successUrl, cancel_url: i.cancelUrl, client_reference_id: i.subscriptionId, metadata: meta };
    let params: Stripe.Checkout.SessionCreateParams;
    if (i.billingMode === 'recurring') {
      if (!i.plan.providerPriceId) throw new Error(`plan ${i.plan.id} has no stripe_price_id`);
      params = {
        ...common, mode: 'subscription',
        line_items: [{ price: i.plan.providerPriceId, quantity: 1 }],
        payment_method_types: [i.method === 'blik' ? 'blik' : i.method === 'paypal' ? 'paypal' : i.method === 'sepa_debit' ? 'sepa_debit' : 'card'], // karta (w tym Apple Pay/Google Pay) = 'card'; paypal/sepa_debit recurring – NIEZWERYFIKOWANE na koncie Stripe (docs/PAYMENT-METHODS.md)
        subscription_data: { metadata: meta },
      } as Stripe.Checkout.SessionCreateParams;
    } else {
      // jednorazowa płatność (BLIK) – odnowienie ręczne; okres przedłuża webhook payment_intent.succeeded
      params = {
        ...common, mode: 'payment',
        payment_method_types: [i.method === 'card' ? 'card' : i.method], // blik | p24 | paypal | sepa_debit (jednorazowo)
        line_items: [{ price_data: { currency: i.plan.currency.toLowerCase(), unit_amount: i.plan.priceMinor, product_data: { name: `GlucoHost ${i.plan.id}` } }, quantity: 1 }],
        payment_intent_data: { metadata: meta },
      } as Stripe.Checkout.SessionCreateParams;
    }
    const s = await this.stripe.checkout.sessions.create(params, { idempotencyKey: i.idempotencyKey });
    if (!s.url) throw new Error('Stripe returned a session without url');
    return { sessionId: s.id, url: s.url };
  }

  async cancelSubscription(i: { providerSubId: string; atPeriodEnd: boolean }) {
    if (i.atPeriodEnd) await this.stripe.subscriptions.update(i.providerSubId, { cancel_at_period_end: true });
    else await this.stripe.subscriptions.cancel(i.providerSubId).catch((e) => { if (e?.statusCode !== 404 && e?.code !== 'resource_missing') throw e; });
  }
  async resumeSubscription(i: { providerSubId: string }) {
    await this.stripe.subscriptions.update(i.providerSubId, { cancel_at_period_end: false });
  }

  parseWebhook(rawBody: Buffer, signatureHeader: string | undefined): ProviderEvent {
    if (!signatureHeader) throw new WebhookSignatureError('missing signature');
    let ev: Stripe.Event;
    try {
      ev = this.stripe.webhooks.constructEvent(rawBody, signatureHeader, this.webhookSecret); // domyślna tolerancja czasu 5 min
    } catch (e) {
      throw new WebhookSignatureError((e as Error).message);
    }
    return { id: ev.id, type: ev.type, created: new Date(ev.created * 1000), raw: ev };
  }
}
