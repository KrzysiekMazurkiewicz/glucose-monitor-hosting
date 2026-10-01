// Staging na fake'ach: symuluje udaną płatność subskrypcji. Użycie (w kontenerze api):
//   docker compose exec api node dist/scripts/staging-pay.js <subscriptionId>
// Wymaga DATABASE_URL (odczyt ceny planu) i prywatnego STRIPE_WEBHOOK_SECRET. API_URL domyślnie http://127.0.0.1:$PORT.
import { createPool } from '../src/db.js';
import { buildPaymentEvents, signWebhook } from '../src/dev-pay.js';

const subscriptionId = process.argv[2];
const secret = process.env.STRIPE_WEBHOOK_SECRET ?? '';
if (!subscriptionId) throw new Error('usage: staging-pay <subscriptionId>');
if (!secret || secret === 'whsec_fake_test_secret') throw new Error('STRIPE_WEBHOOK_SECRET must be set to the private value used by the running API');
const db = createPool(process.env.DATABASE_URL!, 1);
const row = (await db.query('SELECT p.price_minor, p.currency FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.id=$1', [subscriptionId])).rows[0];
await db.end();
if (!row) throw new Error(`subscription ${subscriptionId} not found`);
const url = `${process.env.API_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`}/v1/webhooks/stripe`;
for (const ev of buildPaymentEvents({ subscriptionId, amountMinor: Number(row.price_minor), currency: String(row.currency) })) {
  const body = JSON.stringify(ev);
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signWebhook(secret, body) }, body });
  console.log((ev as { type: string }).type, res.status);
  if (res.status >= 300) process.exitCode = 1;
}
