import { instanceUrl } from '@/config';
import { NAV_GROUPS } from '@/features/dashboard/AccountNav';
import { screenRows } from '@/features/entitlements/screenCatalog';
import { MOCK_SEAT_MAX } from './adminConsole';
import { addDaysIso } from '@/lib/format';
import { methodMode, planById } from './catalog';
import type { CheckoutRec, Db, MockFlags } from './db';
import { DEFAULT_FLAGS } from './db';
import type { AdminCustomerDto, AccountStatus, BillingMode, EntitlementDto, InstanceDto, InvoiceDto, PaymentMethodType, SubscriptionDto, SuspensionReason } from '../types';
import type { ResolvedOffer } from './catalog';

export const DEMO_EMAIL = 'krzysztof@example.com';
export const DEMO_SUBDOMAIN = 'kasia-cgm';
export const DEMO_SUB_ID = 'sub_demo';
/** retention of the data after a suspension: 60 days + 14 days grace (backend config) */
export const RETENTION_DAYS = 74;
export const ADMIN_EMAIL = 'admin@glucohost.example';

export function emptyDb(flags: Partial<MockFlags> = {}): Db {
  return {
    version: 3,
    flags: { ...DEFAULT_FLAGS, ...flags },
    session: null,
    account: null,
    subscription: null,
    instance: null,
    invoices: [],
    backups: [],
    exports: {},
    checkouts: {},
    provisioning: null,
    idem: {},
    capacity: { total: 100, taken: 83, waitlist: 14 },
    seatMax: null,
    waitlist: [],
    adminCustomers: seedCustomers(),
    events: seedEvents(),
    counters: { signups: 0, checkouts: 0, renewals: 0, exports: 0, restarts: 0, waitlist: 0, alarmAudits: 0, refundAudits: 0 },
    payments: seedPayments(),
    usedTotp: [],
    seq: 0,
  };
}

const C = (
  id: string,
  email: string,
  subdomain: string,
  planId: string,
  accountStatus: AccountStatus,
  suspendedByAdmin: boolean,
  instanceState: AdminCustomerDto['instanceState'],
  country: string,
  billingMode: BillingMode = 'recurring',
): AdminCustomerDto => {
  const plan = planById(planId);
  const trial = (plan?.priceMinor ?? 0) === 0;
  const eur = plan ? (plan.interval === 'year' ? Math.round(plan.priceMinor / 12) : plan.priceMinor) : 0;
  return {
    id,
    email,
    subdomain,
    plan: trial ? 'trial' : 'standard',
    accountStatus,
    suspendedByAdmin,
    billingMode,
    unrefundedPayments: [],
    paidWhileAdminSuspended: false,
    country,
    region: 'eu-central',
    mrrMinorEur: trial || (accountStatus !== 'active' && accountStatus !== 'past_due') ? 0 : plan?.currency === 'PLN' ? Math.round(eur / 4.3) : eur,
    instanceState,
  };
};

/** payments received while the subscription was suspended by an admin (backend: audit payment.received_on_admin_suspended) */
const UNREFUNDED: { id: string; subscriptionId: string; amountMinor: number; currency: string; daysAgo: number }[] = [
  { id: '7b1f0c52-0000-4000-8000-000000000001', subscriptionId: 'sub_lena', amountMinor: 349, currency: 'EUR', daysAgo: 12 },
  { id: '7b1f0c52-0000-4000-8000-000000000002', subscriptionId: 'sub_lena', amountMinor: 349, currency: 'EUR', daysAgo: 2 },
  { id: '7b1f0c52-0000-4000-8000-000000000003', subscriptionId: 'sub_marek', amountMinor: 1499, currency: 'PLN', daysAgo: 5 },
];
/** a regular payment (NOT received on an admin-suspended account) – mark-refunded answers 409 for it */
export const REGULAR_PAYMENT_ID = '7b1f0c52-0000-4000-8000-0000000000aa';
export const UNKNOWN_PAYMENT_ID = '7b1f0c52-0000-4000-8000-0000000000ff';

function seedPayments(): Db['payments'] {
  const out: Db['payments'] = { [REGULAR_PAYMENT_ID]: { subscriptionId: 'sub_anna', receivedOnAdminSuspended: false, refundHandledAt: null } };
  for (const p of UNREFUNDED) out[p.id] = { subscriptionId: p.subscriptionId, receivedOnAdminSuspended: true, refundHandledAt: null };
  return out;
}

export function seedCustomers(): AdminCustomerDto[] {
  const now = Date.now();
  const rows = seedCustomerRows();
  for (const r of rows) {
    const list = UNREFUNDED.filter((p) => p.subscriptionId === r.id).map((p) => ({
      id: p.id,
      amountMinor: p.amountMinor,
      currency: p.currency,
      receivedAt: new Date(now - p.daysAgo * 86_400_000).toISOString(),
    }));
    r.unrefundedPayments = list;
    r.paidWhileAdminSuspended = list.length > 0;
  }
  return rows;
}

function seedCustomerRows(): AdminCustomerDto[] {
  return [
    C('sub_anna', 'anna.k@example.de', 'anna', 'standard-year-eur', 'active', false, 'online', 'DE'),
    C('sub_piotr', 'piotr@example.pl', 'piotr-t1d', 'standard-month-pln', 'active', false, 'online', 'PL', 'manual_renewal'),
    C('sub_mikej', 'mike.jones@example.co.uk', 'mikej', 'standard-month-eur', 'active', false, 'online', 'GB'),
    C('sub_ola', 'ola.m@example.pl', 'ola-cgm', 'standard-month-pln', 'past_due', false, 'online', 'PL', 'manual_renewal'),
    C('sub_jan', 'jan.de@example.nl', 'jan-nl', 'trial-14d', 'active', false, 'online', 'NL'),
    C('sub_sofia', 'sofia@example.es', 'sofia-ns', 'standard-year-eur', 'active', false, 'stopped', 'ES'),
    C('sub_hans', 'hans.b@example.de', 'hans-b', 'standard-month-eur', 'suspended', false, 'stopped', 'DE'),
    C('sub_lena', 'lena.s@example.de', 'lena-s', 'standard-month-eur', 'suspended', true, 'stopped', 'DE'),
    C('sub_marek', 'marek.w@example.pl', 'marek-w', 'standard-month-pln', 'suspended', true, 'stopped', 'PL', 'manual_renewal'),
    C(DEMO_SUB_ID, 'kasia@example.com', DEMO_SUBDOMAIN, 'standard-month-eur', 'active', false, 'online', 'IE'),
  ];
}

function seedEvents() {
  const now = Date.now();
  const ev = (type: string, subject: string, hoursAgo: number) => ({
    id: `evt_${type}_${hoursAgo}`,
    type,
    subject,
    occurredAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
  });
  return [
    ev('invoice.payment_failed', 'ola.m@…', 2),
    ev('admin.subscription.suspended', 'lena-s', 20),
    ev('customer.subscription.deleted', 'hans-b', 26),
    ev('payment_intent.succeeded', DEMO_SUBDOMAIN, 74),
    ev('checkout.session.completed', 'mikej', 98),
  ];
}

export function makeBackups(): Db['backups'] {
  const now = Date.now();
  return [3.2, 27.2, 51.2].map((h, i) => ({
    id: `bkp_${i + 1}`,
    createdAt: new Date(now - h * 3_600_000).toISOString(),
    sizeBytes: Math.round((48.2 - h / 50) * 1024 * 1024),
  }));
}

/** Backend plan id for a tier / period / currency (trial is always `trial-14d`). */
export function planIdFor(tier: 'trial' | 'standard' | 'plus', period: 'month' | 'year', currency: 'EUR' | 'PLN' | 'USD'): string {
  if (tier === 'trial') return 'trial-14d';
  if (tier === 'plus') return 'plus';
  return `standard-${period}-${currency.toLowerCase()}`;
}

export function subscriptionPlan(p: ResolvedOffer): SubscriptionDto['plan'] {
  return { id: p.publicId, name: p.name, priceMinor: p.priceMinor, currency: p.currency, interval: p.interval, intervalCount: p.intervalCount, tier: p.tier };
}

/**
 * Features of the offer, source `plan`. A grant copies the features of that catalogue plan
 * (`plus` or standard for `hosting`) that this subscription does not already have.
 * The grant API still names the plan `hosting` | `plus`; which keys that adds is the catalogue.
 */
export function entitlementsOf(p: ResolvedOffer, grant?: { plan: 'hosting' | 'plus' } | null): EntitlementDto[] {
  const items: EntitlementDto[] = p.features.map((f) => ({ key: f.key, source: 'plan' }));
  if (grant) {
    const from = planById(grant.plan === 'plus' ? 'plus' : 'standard-month-eur');
    for (const f of from?.features ?? []) {
      if (!items.some((e) => e.key === f.key)) items.push({ key: f.key, source: 'grant' });
    }
  }
  return items.sort((a, b) => a.key.localeCompare(b.key));
}

/** Test and scenario helper: keep every toggleable screen on the subscription, whatever the plan says. */
function withMenu(items: EntitlementDto[], menu: 'plan' | 'all' | undefined): EntitlementDto[] {
  if (menu !== 'all') return items;
  const next = [...items];
  for (const row of screenRows(NAV_GROUPS)) {
    if (row.locked || next.some((e) => e.key === row.featureKey)) continue;
    next.push({ key: row.featureKey, source: 'plan' });
  }
  return next.sort((a, b) => a.key.localeCompare(b.key));
}

export interface CustomerSeed {
  email?: string;
  subdomain?: string;
  planId?: string;
  status?: AccountStatus;
  suspensionReason?: SuspensionReason;
  canceled?: boolean;
  billingMode?: BillingMode;
  method?: PaymentMethodType | 'none';
  /** suspended + "already paid, webhook pending" (drives ?mock=confirming) */
  confirming?: boolean;
  /** suspended: how many days ago the account was suspended (default 5) */
  suspendedDaysAgo?: number;
  /** suspended: days until the data is deleted (default: the rest of the 60 + 14 days retention) */
  deletionInDays?: number;
  /** `scheduled_deletion`: the deletion is scheduled (GDPR request or retention over) → `deletionScheduled` */
  deletionScheduled?: boolean;
  /** access granted by GlucareHub (admin): `until` in days from now, null = no end date */
  grant?: { plan: 'hosting' | 'plus'; untilDays: number | null; reason?: 'tester' | 'foundation' | 'family' | 'compensation' | 'other'; instanceIds?: string[] | null };
  /**
   * `all` snapshots every toggleable menu screen onto this subscription (a buyer who already had them).
   * Default `plan` copies only the features of the plan they are on.
   */
  menu?: 'plan' | 'all';
}

/** Creates the signed-in demo customer in the requested lifecycle state (shapes = openapi Subscription / Instance). */
export function seedCustomer(db: Db, o: CustomerSeed = {}): void {
  const now = Date.now();
  const email = o.email ?? DEMO_EMAIL;
  const subdomain = o.subdomain ?? DEMO_SUBDOMAIN;
  const status = o.status ?? 'active';
  // currency follows from the plan, the method from the currency: PLN ⇒ BLIK (manual renewal) when suspended, otherwise card; EUR ⇒ card. Never EUR+BLIK unless a scenario asks for it.
  const plan = planById(o.planId ?? (o.method === 'blik' || (status === 'suspended' && !o.method) ? 'standard-month-pln' : 'standard-month-eur')) ?? planById('standard-month-eur')!;
  const trial = plan.priceMinor === 0;
  const pln = plan.currency === 'PLN';
  const method: PaymentMethodType | 'none' = o.method ?? (trial ? 'none' : pln && status === 'suspended' ? 'blik' : 'card');
  const billingMode: BillingMode = o.billingMode ?? (method === 'none' ? 'recurring' : methodMode(method, db.flags, plan.currency));
  const pastDue = status === 'past_due';
  const suspended = status === 'suspended';
  const reason: SuspensionReason | null = suspended ? (o.suspensionReason ?? 'payment') : null;
  const manual = billingMode === 'manual_renewal' && !trial;
  // backend: suspended → data kept 60 + 14 days from `suspendedAt`; GET /me.dataDeletionAt = subscription.dataRetainedUntil
  const suspendedAgo = o.suspendedDaysAgo ?? 5;
  const deletionIn = o.deletionInDays ?? RETENTION_DAYS - suspendedAgo;

  const subscription: SubscriptionDto = {
    id: DEMO_SUB_ID,
    status,
    plan: subscriptionPlan(plan),
    entitlements: withMenu(entitlementsOf(plan, o.grant), o.menu),
    billingMode,
    paymentMethod: method,
    blikMode: method === 'blik' ? billingMode : null,
    currentPeriodEnd: addDaysIso(pastDue || suspended ? -7 : o.canceled ? 19 : trial ? 9 : 23, now),
    nextBillingAt: pastDue || suspended || o.canceled || trial || manual ? null : addDaysIso(23, now),
    cancelAtPeriodEnd: !!o.canceled,
    renewalRequired: manual && reason !== 'admin' && status !== 'pending',
    graceUntil: pastDue ? addDaysIso(5, now) : null,
    suspendedAt: suspended ? addDaysIso(-suspendedAgo, now) : null,
    suspensionReason: reason,
    dataRetainedUntil: suspended ? addDaysIso(deletionIn, now) : null,
    deletionScheduled: suspended && !!o.deletionScheduled,
    deletionRequestedByCustomer: suspended && !!o.deletionScheduled && reason === 'payment',
    grant: o.grant ? { plan: o.grant.plan, until: o.grant.untilDays === null ? null : addDaysIso(o.grant.untilDays, now), grantedAt: addDaysIso(-1, now), reason: o.grant.reason ?? 'family', instanceIds: o.grant.instanceIds ?? null } : null,
  };
  const instance: InstanceDto = {
    id: 'ins_demo',
    subdomain,
    url: instanceUrl(subdomain),
    legacyHost: null,
    legacyUntil: null,
    state: suspended ? 'stopped' : 'online',
    healthy: suspended ? null : true,
    lastHealthAt: suspended ? null : new Date(now - 2 * 60_000).toISOString(),
    memLimitMb: 256,
    settings: { units: 'mg/dl', timezone: 'Europe/Warsaw', language: 'en' },
    provisioning: null,
    regionFeatures: { aaps_build: true },
  };
  db.session = { email, role: 'customer' };
  db.account = { id: 'acc_demo', email, locale: 'en', timezone: 'Europe/Warsaw', country: 'PL', createdAt: addDaysIso(-70, now) };
  db.subscription = subscription;
  db.instance = instance;
  db.invoices = makeInvoices(plan, method, pastDue);
  db.backups = makeBackups();
  if (o.confirming) {
    const id = 'cs_confirming';
    const rec: CheckoutRec = {
      id,
      kind: 'renewal',
      method: method === 'none' ? 'card' : method,
      planId: plan.publicId,
      amountMinor: plan.priceMinor,
      currency: plan.currency,
      billingMode,
      status: 'paid',
      confirmAt: null, // the webhook has not arrived (and will not until the demo says so)
    };
    db.checkouts[id] = rec;
  }
}

export function seedAdmin(db: Db, o: { otp?: boolean } = {}): void {
  db.session = { email: ADMIN_EMAIL, role: 'admin', otp: o.otp ?? true };
  db.seatMax = MOCK_SEAT_MAX;
}

/** tiny but valid one-page PDF as a data URL, so "PDF" downloads really open */
export function invoicePdfUrl(number: string, amountMinor: number, currency: string): string {
  const text = `Invoice ${number} - ${(amountMinor / 100).toFixed(2)} ${currency} (mock)`;
  const stream = `BT /F1 14 Tf 40 780 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${off.toString().padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return `data:application/pdf;base64,${btoa(pdf)}`;
}

/** MOCK-ONLY invoices ("brak w backendzie") */
export function makeInvoices(plan: ResolvedOffer, method: PaymentMethodType | 'none', failedFirst: boolean): InvoiceDto[] {
  const mk = (i: number, status: InvoiceDto['status'], monthsAgo: number): InvoiceDto => {
    const d = new Date();
    d.setMonth(d.getMonth() - monthsAgo);
    if (status === 'failed') d.setDate(d.getDate() - 2);
    const number = `GH-2026-${1042 - i}`;
    return {
      id: `inv_${1042 - i}`,
      number,
      issuedAt: d.toISOString(),
      amountMinor: plan.priceMinor,
      currency: plan.currency,
      status,
      method: method === 'none' ? null : method,
      pdfUrl: status === 'paid' ? invoicePdfUrl(number, plan.priceMinor, plan.currency) : null,
    };
  };
  const list: InvoiceDto[] = [];
  let i = 0;
  if (failedFirst) list.push(mk(i++, 'failed', 0));
  if (plan.priceMinor === 0) return list;
  list.push(mk(i++, 'paid', 1), mk(i++, 'paid', 2), mk(i, 'paid', 3));
  return list;
}
