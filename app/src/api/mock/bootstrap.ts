import { readJson, session, writeJson } from '@/lib/storage';
import type { MockControl } from '../ports';
import type { Db, MockFlags } from './db';
import { DEFAULT_FLAGS } from './db';
import { MockApi } from './mockApi';
import { emptyDb, seedAdmin, seedCustomer } from './seed';

const KEY = 'gh-mock-db-v3';

export const SCENARIOS = [
  'reset',
  'active',
  'trial',
  'canceled',
  'pastdue',
  'suspended',
  'suspended-admin',
  'confirming',
  'confirm-hold',
  'empty',
  'admin',
  'admin-no-2fa',
  'full',
  'offline',
  'paypal',
  'blik-any-currency',
  'suspended-eur-blik',
  'blik-recurring',
  'provision-hold',
  'provision-fail',
  'slow',
] as const;

function envFlags(): Partial<MockFlags> {
  const n = (v: string | undefined) => {
    const x = v === undefined ? NaN : Number.parseInt(v, 10);
    return Number.isFinite(x) && x >= 0 ? x : undefined;
  };
  const f: Partial<MockFlags> = {};
  const lat = n(import.meta.env.VITE_MOCK_LATENCY_MS);
  const step = n(import.meta.env.VITE_MOCK_STEP_MS);
  const conf = n(import.meta.env.VITE_MOCK_CONFIRM_MS);
  if (lat !== undefined) f.latencyMs = lat;
  if (step !== undefined) f.stepMs = step;
  if (conf !== undefined) f.confirmMs = conf;
  if (import.meta.env.VITE_MOCK_BLIK_RECURRING === 'true') f.blikRecurring = true;
  return f;
}

/**
 * Scenarios are applied in two passes: flag scenarios first (so `?mock=suspended,blik-recurring` does not depend on order),
 * then the account scenarios.
 */
export function applyScenario(db: Db, names: string[]): Db {
  for (const name of names) {
    switch (name) {
      case 'full':
        db.capacity.taken = db.capacity.total;
        break;
      case 'offline':
        db.flags.offline = true;
        break;
      case 'paypal':
        db.flags.paypal = true;
        break;
      case 'blik-recurring':
        db.flags.blikRecurring = true;
        break;
      case 'blik-any-currency':
        db.flags.blikAnyCurrency = true;
        break;
      case 'provision-hold':
        db.flags.provisionHold = true;
        break;
      case 'provision-fail':
        db.flags.provisionFail = true;
        break;
      case 'confirm-hold':
        db.flags.confirmHold = true;
        break;
      case 'slow':
        db.flags.latencyMs = 4000;
        break;
      default:
        break;
    }
  }
  for (const name of names) {
    switch (name) {
      case 'active':
        seedCustomer(db);
        break;
      case 'trial':
        seedCustomer(db, { planId: 'trial-14d' });
        break;
      case 'canceled':
        seedCustomer(db, { canceled: true });
        break;
      case 'pastdue':
        seedCustomer(db, { status: 'past_due' });
        break;
      case 'suspended':
        // suspended for non-payment, BLIK manual_renewal (the only kind the backend lets the customer pay to resume)
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' });
        break;
      case 'suspended-eur-blik':
        // manual_renewal BLIK subscription whose plan is in EUR (the backend refuses to renew it with BLIK: 422 currency_not_supported_for_method)
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', planId: 'standard-month-eur', method: 'blik', billingMode: 'manual_renewal' });
        break;
      case 'suspended-admin':
        seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' });
        break;
      case 'confirming':
        // the customer is back from Stripe, the webhook has not landed yet: still suspended + a paid checkout session
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', confirming: true });
        break;
      case 'empty':
        seedCustomer(db, {});
        db.subscription = null;
        db.instance = null;
        db.invoices = [];
        db.backups = [];
        break;
      case 'admin':
        seedAdmin(db);
        break;
      case 'admin-no-2fa':
        seedAdmin(db, { otp: false });
        break;
      default:
        break;
    }
  }
  return db;
}

/**
 * Builds the in-memory backend. State lives in sessionStorage (no secrets – passwords, API secrets and
 * source credentials are never stored) so redirect round-trips and reloads keep working; a new tab is a fresh start.
 * `?mock=a,b` (comma separated names from SCENARIOS) resets the database and applies the scenarios.
 */
export function createMockBundle(): { api: MockApi; control: MockControl } {
  const store = session();
  const stored = readJson<Db>(store, KEY);
  const db: Db =
    stored && stored.version === 3
      ? { ...stored, flags: { ...DEFAULT_FLAGS, ...stored.flags, ...envFlags() } }
      : emptyDb(envFlags());

  const api = new MockApi(db, (d) => writeJson(store, KEY, d));

  const control: MockControl = {
    scenarios: SCENARIOS,
    apply(params) {
      const raw = params.get('mock');
      if (!raw) return;
      const names = raw.split(',').map((s) => s.trim()).filter(Boolean);
      api.replaceDb(applyScenario(emptyDb(envFlags()), names));
    },
    completePayment(id, outcome) {
      return api.completeCheckout(id, outcome);
    },
    checkoutInfo(id) {
      const rec = api.getDb().checkouts[id];
      if (!rec) return null;
      return { amountMinor: rec.amountMinor, currency: rec.currency, method: rec.method, provider: rec.method === 'paypal' ? 'paypal' : 'stripe_checkout' };
    },
    setFlags(flags) {
      api.getDb().flags = { ...api.getDb().flags, ...flags };
      api.replaceDb(api.getDb());
    },
  };
  return { api, control };
}
