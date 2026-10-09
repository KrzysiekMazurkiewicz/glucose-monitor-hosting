import Stripe from 'stripe';
import { DEFAULT_BRAND } from '../config.js';
import { PaymentProviderError, WebhookSignatureError, methodSupports, type CheckoutRequest, type CheckoutSession, type PaymentProvider, type ProviderEvent } from '../ports.js';

export const STRIPE_API_VERSION = '2026-09-30.endive' as const;

/**
 * Implementacja Stripe (Billing + Checkout). Sprawdzona typami SDK, testem podpisu (`constructEvent`) i wszystkimi żądaniami przeciw
 * stripe-mock, który waliduje je schematem OpenAPI przypiętej wersji (test/integration/stripe-mock.test.ts). Bez prawdziwego klucza w CI.
 * Klucze wyłącznie z env (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET).
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  /**
   * Recurring: linia `price`, gdy jest stripe_price_id, inaczej `price_data` z kwotą i okresem planu.
   * Jednorazowa płatność: zawsze `price_data`. Brak stripe_price_id nie odbiera możliwości zakupu.
   */
  purchasablePrice(_stripePriceId: string | null): boolean { return true; }
  private stripe: Stripe;
  /** `client`: tylko testy (stripe-mock: host/port/protocol). */
  constructor(secretKey: string, private webhookSecret: string, client: Pick<Stripe.StripeConfig, 'host' | 'port' | 'protocol' | 'maxNetworkRetries'> = {}, private brand = DEFAULT_BRAND) {
    // = wersja przypięta w SDK; podana jawnie, bo typ LatestApiVersion wymusza świadomą zmianę przy kolejnym majorze SDK
    this.stripe = new Stripe(secretKey || 'sk_test_not_configured', { apiVersion: STRIPE_API_VERSION, ...client });
  }

  /** Błąd Stripe → PaymentProviderError bez kodu HTTP Stripe'a; komunikat bez klucza (Stripe i tak go maskuje). */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof Stripe.errors.StripeError)) throw e;
      throw new PaymentProviderError(`Stripe ${e.type}${e.code ? ` ${e.code}` : ''}`, {
        type: e.type, ...(e.code ? { code: e.code } : {}), ...(e.statusCode ? { providerStatus: e.statusCode } : {}),
        ...(e.requestId ? { requestId: e.requestId } : {}), ...(e.param ? { param: e.param } : {}),
      });
    }
  }

  async ensureCustomer(i: { accountId: string; email: string; existingCustomerId?: string | null }) {
    if (i.existingCustomerId) return { customerId: i.existingCustomerId };
    const c = await this.call(() => this.stripe.customers.create({ email: i.email, metadata: { gh_account_id: i.accountId } }, { idempotencyKey: `cust:${i.accountId}` }));
    return { customerId: c.id };
  }

  async createCheckout(i: CheckoutRequest): Promise<CheckoutSession> {
    const meta = { ...(i.discount ? { gh_promo: i.discount.code } : {}), gh_subscription_id: i.subscriptionId, gh_account_id: i.accountId, gh_billing_mode: i.billingMode, gh_method: i.method, gh_kind: i.kind, ...(i.targetPlanId ? { gh_plan_id: i.targetPlanId } : {}) };
    const common: any = {
      customer: i.customerId, success_url: i.successUrl, cancel_url: i.cancelUrl, client_reference_id: i.subscriptionId, metadata: meta,
      ...(i.expiresAt ? { expires_at: Math.floor(i.expiresAt.getTime() / 1000) } : {}),
    };
    // allowed_payment_method_types (API endive usunęło payment_method_types): metoda wyłączona w Dashboardzie albo niezgodna z walutą lub trybem
    // daje 400 całej sesji, więc wysyłamy wyłącznie metodę zgodną z walutą i trybem (API odrzuca resztę wcześniej jako 422)
    type Allowed = Stripe.Checkout.SessionCreateParams.AllowedPaymentMethodType[];
    if (!methodSupports(i.method, i.plan.currency, i.billingMode)) throw new Error(`payment method ${i.method} cannot be used for ${i.plan.currency} ${i.billingMode}`);
    let params: Stripe.Checkout.SessionCreateParams;
    const off = i.discount && i.discount.amountOffMinor > 0 ? i.discount : null;
    if (i.billingMode === 'recurring') {
      // bez stripe_price_id (domyślnie, i po zmianie ceny w panelu admina): cena podana wprost, z cyklem planu
      const line = i.plan.providerPriceId
        ? { price: i.plan.providerPriceId, quantity: 1 }
        : {
            price_data: {
              currency: i.plan.currency.toLowerCase(), unit_amount: i.plan.priceMinor, product_data: { name: `${this.brand} ${i.plan.id}` },
              recurring: { interval: i.plan.interval as 'day' | 'week' | 'month' | 'year', interval_count: i.plan.intervalCount },
            },
            quantity: 1,
          };
      // rabat tylko od pierwszej faktury: kupon „once” na kwotę (idempotentny na sesję)
      const coupon = off
        ? await this.call(() => this.stripe.coupons.create({ amount_off: off.amountOffMinor, currency: i.plan.currency.toLowerCase(), duration: 'once', name: off.code, max_redemptions: 1 }, { idempotencyKey: `coupon:${i.idempotencyKey}` }))
        : null;
      params = {
        ...common, mode: 'subscription',
        line_items: [line],
        ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
        allowed_payment_method_types: [i.method] satisfies Allowed, // karta (w tym Apple Pay/Google Pay) = 'card'; BLIK cykliczny tylko przy BLIK_RECURRING_ENABLED
        // Dane do faktury (firma, NIP, adres) zbiera Stripe: pole „kupuję jako firma” w Checkout, zapis w kliencie Stripe i na fakturze, bez kopii u nas.
        // Klient jest już założony (ensureCustomer), więc Stripe wymaga customer_update.name = auto, żeby mieć gdzie zapisać nazwę firmy. Tylko karta:
        // BLIK i P24 to płatności konsumenckie (jednorazowe, bez pola NIP).
        ...(i.method === 'card' ? { tax_id_collection: { enabled: true }, customer_update: { name: 'auto', address: 'auto' } } : {}),
        subscription_data: { metadata: meta },
      } as Stripe.Checkout.SessionCreateParams;
    } else {
      // jednorazowa płatność (BLIK, P24) – odnowienie ręczne; okres przedłuża webhook payment_intent.succeeded
      params = {
        ...common, mode: 'payment',
        allowed_payment_method_types: [i.method] satisfies Allowed,
        line_items: [{ price_data: { currency: i.plan.currency.toLowerCase(), unit_amount: i.plan.priceMinor - (off?.amountOffMinor ?? 0), product_data: { name: `${this.brand} ${i.plan.id}${off ? ` (${off.code})` : ''}` } }, quantity: 1 }],
        payment_intent_data: { metadata: meta },
      } as Stripe.Checkout.SessionCreateParams;
    }
    const s = await this.call(() => this.stripe.checkout.sessions.create(params, { idempotencyKey: i.idempotencyKey }));
    if (!s.url) throw new Error('Stripe returned a session without url');
    return { sessionId: s.id, url: s.url };
  }

  async cancelSubscription(i: { providerSubId: string; atPeriodEnd: boolean }) {
    if (i.atPeriodEnd) await this.call(() => this.stripe.subscriptions.update(i.providerSubId, { cancel_at_period_end: true }));
    else await this.call(() => this.stripe.subscriptions.cancel(i.providerSubId).then(() => undefined, (e) => this.unlessEnded(i.providerSubId, e)));
  }
  async resumeSubscription(i: { providerSubId: string }) {
    await this.call(() => this.stripe.subscriptions.update(i.providerSubId, { cancel_at_period_end: false }));
  }
  async pauseCollection(i: { providerSubId: string }) {
    // „void”: faktury z czasu wstrzymania są unieważniane, więc za okres bez usługi klient nic nie płaci (Stripe: Pause payment collection)
    await this.call(() => this.stripe.subscriptions.update(i.providerSubId, { pause_collection: { behavior: 'void' } }).then(() => undefined, (e) => this.unlessEnded(i.providerSubId, e)));
  }
  async resumeCollection(i: { providerSubId: string }) {
    // pusta wartość zdejmuje pause_collection (Stripe: „unset pause_collection”); kolejne faktury są znowu pobierane
    await this.call(() => this.stripe.subscriptions.update(i.providerSubId, { pause_collection: '' }).then(() => undefined, (e) => this.unlessEnded(i.providerSubId, e)));
  }

  /**
   * Błąd zlecenia dla subskrypcji, której już nie ma albo która się skończyła (np. anulowana ręcznie w Dashboardzie): nie ma czego anulować,
   * wstrzymać ani wznowić, więc to sukces. Stripe nie opisuje odpowiedzi na anulowanie już anulowanej, dlatego decyduje stan subskrypcji, a nie
   * treść błędu. Każdy inny błąd (sieć, 5xx, limit) idzie dalej i kolejka zleceń ponowi próbę.
   */
  private async unlessEnded(providerSubId: string, e: unknown): Promise<void> {
    if (isMissing(e)) return;
    const s = await this.stripe.subscriptions.retrieve(providerSubId).catch((r: unknown) => (isMissing(r) ? null : undefined));
    if (s === null || s?.status === 'canceled' || s?.status === 'incomplete_expired') return;
    throw e;
  }
  async expireCheckout(i: { sessionId: string }) {
    // sesja już opłacona albo wygasła (400 „not in an expirable state”) albo nieznana (404): nic do zamknięcia
    await this.call(() => this.stripe.checkout.sessions.expire(i.sessionId).then(() => undefined).catch((e) => {
      if (e?.statusCode !== 404 && e?.code !== 'resource_missing' && !(e?.statusCode === 400 && /expirable|expired|complete/i.test(String(e?.message)))) throw e;
    }));
  }

  async createPortalSession(i: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    const s = await this.call(() => this.stripe.billingPortal.sessions.create({ customer: i.customerId, return_url: i.returnUrl }));
    if (!s.url) throw new Error('Stripe returned a portal session without url');
    return { url: s.url };
  }

  async invoiceIdForPaymentIntent(paymentIntentId: string): Promise<string | null> {
    const r = await this.call(() => this.stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: paymentIntentId }, limit: 1 }));
    const inv = r.data[0]?.invoice;
    return typeof inv === 'string' ? inv : inv?.id ?? null;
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

/** Stripe: obiektu nie ma (404 albo `resource_missing`). */
const isMissing = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (('statusCode' in e && e.statusCode === 404) || ('code' in e && e.code === 'resource_missing'));
