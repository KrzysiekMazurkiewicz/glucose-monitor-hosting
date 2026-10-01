import { FakePaymentProvider, StripeFixtures, stripeEvent } from './fakes/fake-payments.js';

/**
 * Symulacja płatności dla stagingu na fake'ach (nie ma prawdziwego Stripe): zdarzenia jak po udanej płatności za subskrypcję `recurring`
 * (checkout.session.completed + invoice.paid). Podpisywane sekretem STRIPE_WEBHOOK_SECRET i wysyłane zwykłą trasą /v1/webhooks/stripe.
 * To NIE jest Stripe – tylko wzorzec zdarzeń odtworzony z fixtures (patrz docs/PAYMENT-METHODS.md).
 */
export function buildPaymentEvents(o: { subscriptionId: string; amountMinor: number; currency: string; now?: Date }): object[] {
  const now = o.now ?? new Date();
  const providerSubId = `sub_fake_${o.subscriptionId.slice(0, 8)}`;
  return [
    stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: `cs_fake_${o.subscriptionId.slice(0, 6)}`, subscriptionId: o.subscriptionId, providerSubId }), { created: now }),
    stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
      invoiceId: `in_fake_${o.subscriptionId.slice(0, 8)}_${now.getTime()}`, subscriptionId: o.subscriptionId, providerSubId,
      amount: o.amountMinor, currency: o.currency, periodStart: now, periodEnd: new Date(now.getTime() + 31 * 86400000),
    }), { created: now }),
  ];
}

/** Nagłówek `Stripe-Signature` dla treści `body` (ten sam algorytm co Stripe: t=<ts>,v1=HMAC_SHA256(secret, "<ts>.<body>")). */
export const signWebhook = (secret: string, body: string, ts = Math.floor(Date.now() / 1000)) => new FakePaymentProvider(secret).sign(body, ts);
