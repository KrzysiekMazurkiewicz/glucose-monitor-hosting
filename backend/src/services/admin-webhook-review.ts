import type { Ctx } from '../ctx.js';
import { ProblemError } from './errors.js';
import { offerFromSubscription, type SubSnap } from './plans.js';

/*
 * Dane do okna „Zatwierdź” zdarzenia w `manual_review` (AUD-179): klient, kwota otrzymana i kwoty, które serwer by przyjął, oraz powód wstrzymania.
 * Tylko odczyt, z zapisanego (zminimalizowanego) payloadu zdarzenia, tymi samymi polami, które czyta handler w webhooks.ts (`onInvoicePaid`,
 * `onPaymentIntentSucceeded`, `findSub`, `recordPaymentAndApply`), więc okno pokazuje to, co zatwierdzenie `force` naprawdę porówna. Zgodność z audytem
 * `payment.amount_mismatch` pilnuje test admin-confirmations.test.ts. Reguł `manual_review` ta funkcja nie zna i nie zmienia.
 */

interface Meta { gh_subscription_id?: unknown }
/** pola obiektu zdarzenia (`data.object`), które czyta okno; reszta payloadu go nie obchodzi */
interface EventObject {
  id?: unknown;
  object?: unknown;
  currency?: unknown;
  amount?: unknown;
  amount_paid?: unknown;
  amount_received?: unknown;
  total_excluding_tax?: unknown;
  metadata?: Meta;
  subscription?: unknown;
  invoice?: unknown;
  payment_intent?: unknown;
  subscription_details?: { metadata?: Meta };
  parent?: { subscription_details?: { subscription?: unknown; metadata?: Meta } };
}

interface Money { amountMinor: number; currency: string }

const UUID = /^[0-9a-f-]{36}$/i;
const refId = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof (v as { id?: unknown } | null)?.id === 'string' ? (v as { id: string }).id : null);

/** kwota zapisana w zdarzeniu wpłaty (tak jak ją czyta handler); inne zdarzenia nie mają „kwoty otrzymanej” */
function receivedOf(type: string, obj: EventObject): Money | null {
  if (type === 'invoice.paid') return { amountMinor: Number(obj.total_excluding_tax ?? obj.amount_paid ?? 0), currency: String(obj.currency ?? '').toUpperCase() };
  if (type === 'payment_intent.succeeded') return { amountMinor: Number(obj.amount_received ?? obj.amount ?? 0), currency: String(obj.currency ?? '').toUpperCase() };
  return null;
}

/** subskrypcja, której dotyczy zdarzenie: wiersz wpłaty tego zdarzenia, metadata z naszym id, subskrypcja u dostawcy, wpłata obciążenia (spór, zwrot) */
async function subscriptionOf(ctx: Ctx, eventId: number, obj: EventObject): Promise<string | null> {
  const byPayment: { subscription_id: string } | undefined = (await ctx.db.query('SELECT subscription_id FROM payments WHERE webhook_event_id=$1 AND subscription_id IS NOT NULL ORDER BY created_at, id LIMIT 1', [eventId])).rows[0];
  if (byPayment) return byPayment.subscription_id;
  const ghId = [obj.metadata, obj.subscription_details?.metadata, obj.parent?.subscription_details?.metadata].map((m) => m?.gh_subscription_id).find(Boolean);
  if (typeof ghId === 'string' && UUID.test(ghId)) {
    const s: { id: string } | undefined = (await ctx.db.query('SELECT id FROM subscriptions WHERE id=$1', [ghId])).rows[0];
    if (s) return s.id;
  }
  const providerSub = obj.object === 'subscription' ? refId(obj.id) : refId(obj.parent?.subscription_details?.subscription) ?? refId(obj.subscription);
  if (providerSub) {
    const s: { id: string } | undefined = (await ctx.db.query('SELECT id FROM subscriptions WHERE provider=$1 AND provider_sub_id=$2', [ctx.payments.name, providerSub])).rows[0];
    if (s) return s.id;
  }
  const charged = [refId(obj.payment_intent), refId(obj.invoice)].filter((x): x is string => !!x);
  if (charged.length) {
    const p: { subscription_id: string } | undefined = (await ctx.db.query('SELECT subscription_id FROM payments WHERE provider=$1 AND provider_payment_id = ANY($2::text[]) AND subscription_id IS NOT NULL ORDER BY created_at LIMIT 1', [ctx.payments.name, charged])).rows[0];
    if (p) return p.subscription_id;
  }
  return null;
}

interface EventRow { id: number; type: string; status: string; received_at: Date; last_error: string | null; payload: { data?: { object?: EventObject } } | null }
type ReviewedSub = SubSnap & { id: string; email: string; expected_amount_minor?: number | null };

export async function adminWebhookReview(ctx: Ctx, id: number) {
  const ev: EventRow | undefined = (await ctx.db.query('SELECT id, type, status, received_at, last_error, payload FROM webhook_events WHERE id=$1', [id])).rows[0];
  if (!ev) throw new ProblemError(404, 'webhook_event_not_found', 'No such event');
  const obj: EventObject = ev.payload?.data?.object ?? {};
  const subId = await subscriptionOf(ctx, id, obj);
  const sub: ReviewedSub | undefined = subId
    ? (await ctx.db.query('SELECT s.*, a.email FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.id=$1', [subId])).rows[0]
    : undefined;
  const inst: { subdomain: string } | undefined = sub
    ? (await ctx.db.query(`SELECT subdomain FROM instances WHERE subscription_id=$1 AND status <> 'deleted' ORDER BY created_at, id LIMIT 1`, [sub.id])).rows[0]
    : undefined;
  const received = receivedOf(ev.type, obj);
  // kwoty, które handler uznaje za zgodne: cena z migawki zamówienia i kwota otwartej płatności (rabat), w walucie planu
  const expected: Money[] = [];
  if (received && sub) {
    const offer = await offerFromSubscription(ctx.db, sub);
    if (offer) {
      expected.push({ amountMinor: offer.priceMinor, currency: offer.currency });
      const open = sub.expected_amount_minor;
      if (typeof open === 'number' && open !== offer.priceMinor) expected.push({ amountMinor: open, currency: offer.currency });
    }
  }
  return {
    id: Number(ev.id),
    type: ev.type,
    status: ev.status,
    receivedAt: new Date(ev.received_at).toISOString(),
    reason: ev.last_error ?? null,
    customer: sub ? { subscriptionId: sub.id, email: sub.email, subdomain: inst?.subdomain ?? null } : null,
    received,
    expected,
  };
}
