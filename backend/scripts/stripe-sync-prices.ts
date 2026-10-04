// Płatne komórki cennika (plan_prices) → Produkty i Ceny Stripe w TRYBIE TESTOWYM, wynik do plan_prices.stripe_price_id. Idempotentne.
// W kontenerze api (env już jest: DATABASE_URL, STRIPE_SECRET_KEY; API musi mieć wyjście do api.stripe.com):
//   docker compose … exec api node dist/scripts/stripe-sync-prices.js --dry-run
//   docker compose … exec api node dist/scripts/stripe-sync-prices.js
// Istniejąca cena z Dashboardu zamiast nowej: --adopt standard-month-eur=price_… (można powtarzać). Klucze sk_live_/rk_live_ są odrzucane.
import Stripe from 'stripe';
import { DEFAULT_BRAND, brandToken } from '../src/config.js';
import { createPool } from '../src/db.js';
import { STRIPE_API_VERSION } from '../src/infra/stripe-provider.js';
import { PriceSyncError, assertTestModeKey, formatSyncReport, syncStripePrices } from '../src/services/stripe-price-sync.js';

const USAGE = 'usage: stripe-sync-prices [--dry-run] [--adopt <lookup_key>=<price_id>]...';
const args = process.argv.slice(2);
let dryRun = false;
const adopt: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--dry-run') dryRun = true;
  else if (a === '--adopt' || a.startsWith('--adopt=')) {
    const v = a === '--adopt' ? args[++i] : a.slice('--adopt='.length);
    const m = /^([a-z0-9-]+)=(price_[A-Za-z0-9]+)$/.exec(v ?? '');
    if (!m) { console.error(`--adopt expects <lookup_key>=price_…\n${USAGE}`); process.exit(2); }
    adopt[m[1]!] = m[2]!;
  } else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  else { console.error(`unknown argument: ${a}\n${USAGE}`); process.exit(2); }
}

try {
  assertTestModeKey(process.env.STRIPE_SECRET_KEY);
  if (!process.env.DATABASE_URL) throw new PriceSyncError('DATABASE_URL is required');
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}

const brandEnv = process.env.BRAND?.trim() ?? '';
const brand = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(brandEnv) ? brandEnv : DEFAULT_BRAND;
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2, appInfo: { name: `${brandToken(brand)}-stripe-sync-prices` } });
const db = createPool(process.env.DATABASE_URL!, 1);
try {
  const results = await syncStripePrices(db, stripe, { dryRun, adopt, brand });
  console.log(formatSyncReport(results, dryRun));
  if (results.some((r) => r.db === 'changed_meanwhile')) process.exitCode = 1;
} catch (e) {
  const err = e as { type?: string; code?: string; message?: string; statusCode?: number };
  const msg = err instanceof PriceSyncError ? err.message : `Stripe/DB error${err.statusCode ? ` ${err.statusCode}` : ''}${err.code ? ` ${err.code}` : ''}: ${err.message ?? String(e)}`;
  console.error(msg.replace(/\b(sk|rk)_(test|live)_[A-Za-z0-9*]+/g, '$1_$2_[REDACTED]').replace(/postgres(ql)?:\/\/[^\s]+/g, 'postgres://[REDACTED]'));
  process.exitCode = 1;
} finally {
  await db.end();
}
