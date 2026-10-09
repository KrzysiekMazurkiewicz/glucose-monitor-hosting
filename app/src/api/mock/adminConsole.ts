import type {
  AdminActivityDto,
  AdminBuildsDto,
  AdminClientDto,
  AdminClientImpactDto,
  AdminCustomerDto,
  AdminCustomersPageDto,
  AdminCustomersQuery,
  AdminGrantDto,
  AdminGrantPlan,
  AdminGrantRequest,
  AdminInstanceDto,
  AdminLimitsState,
  AdminLogDto,
  AdminNodeDto,
  AdminRegistryServerDto,
  AdminPaymentDto,
  AdminRegionDto,
  AdminRegionsDto,
  AdminRevenueDto,
  AdminServersDto,
  AdminSettingsDto,
  AdminStatusFilter,
  AdminWebhookDto,
  AdminWebhookReviewDto,
} from '../types';
import { limitsState } from './adminLimits';

/*
 * Data of the admin console for the mock API – mirrors the contract in src/api/ADMIN-API.md. Everything that is not
 * stored (metrics, activity, history) is derived deterministically from the customer rows, so the screens are stable.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const NODES = ['ns-1', 'ns-2'] as const;
export const PRICE_MINOR: Record<AdminGrantPlan, number> = { hosting: 2900, plus: 4200 };
/** Technical bound of the seats field, as the backend sends it (`seats.max`: 1000, not a hardware limit). */
export const MOCK_SEAT_MAX = 1000;
/** Write cap when `seatMax` is null — GET settings then omits `max` (a server older than the unlocked-seats contract). */
export const MOCK_SEAT_HARDWARE = 1000;
/** `seats.memoryBudget` of the demo node: above the seeded total (100), so the demo shows no memory warning until the owner goes past it. */
export const MOCK_SEAT_MEMORY_BUDGET = 120;
/** Memory limit of one instance container (backend INSTANCE_MEM_LIMIT_MB) and the node budget derived from the demo memory budget. */
export const MOCK_INSTANCE_MEM_MB = 192;

export interface MockConsole {
  grants: AdminGrantDto[];
  notes: Record<string, string>;
  logs: AdminLogDto[];
  /**
   * the billing events of the demo (GET /v1/admin/webhooks); an approval or a rejection changes the stored event, as on the server, and a scenario may
   * put more than the 50 the preview shows here. Missing in a console saved before: the API seeds them
   */
  webhooks?: AdminWebhookDto[];
  /** provider orders that failed after several attempts (GET /v1/admin/attention → failedCancellations); the demo has none */
  failedCancellations?: number;
  /** what GET /v1/admin/webhooks/{id}/review answers, by event id (an event without an entry has no customer and no amounts) */
  reviews?: Record<number, AdminWebhookReviewDto>;
}
/** a console with the billing events in it (what `MockApi` works on) */
export type SeededConsole = MockConsole & { webhooks: AdminWebhookDto[]; reviews: Record<number, AdminWebhookReviewDto> };

/** the retention the demo server is configured with (backend RETENTION_DAYS 60 + DELETION_WARNING_DAYS 14) and the removal window of one person (GDPR_DELETE_DELAY_HOURS) */
export const MOCK_RETENTION = { dataAfterSuspendDays: 60, warningDays: 14 } as const;
export const MOCK_REMOVAL_WINDOW_HOURS = 72;
/** the events an approval can never settle: the handler answers manual_review again (a dispute, a refund that failed), the real backend's `charge.dispute.created` and `refund.failed` */
const NO_EFFECT_TYPES: readonly string[] = ['charge.dispute.created', 'refund.failed'];
export const approvalLeavesWaiting = (type: string): boolean => NO_EFFECT_TYPES.includes(type);

/** a stable number 0..1 from a string */
function rnd(seed: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
}

const iso = (t: number) => new Date(t).toISOString();

/** people (instances) of a customer: the main one plus up to two more */
export function peopleOf(c: AdminCustomerDto): { instanceId: string; name: string; subdomain: string; node: string }[] {
  const n = 1 + Math.floor(rnd(c.subdomain, 7) * 2.6);
  const names = ['Osoba 1', 'Osoba 2', 'Osoba 3'];
  return Array.from({ length: n }, (_, i) => {
    const sd = i === 0 ? c.subdomain : `${c.subdomain}-${i + 1}`;
    return { instanceId: `ins_${sd}`, name: names[i]!, subdomain: sd, node: NODES[Math.floor(rnd(sd, 3) * 2)]! };
  });
}

function metricsOf(sd: string, running: boolean): NonNullable<AdminInstanceDto['metrics']> {
  if (!running) return { cpuPct: 0, ramMb: 0, diskMb: Math.round(120 + rnd(sd, 4) * 400), reqPerMin: 0, uptimePct: 0 };
  return {
    cpuPct: Math.round((0.6 + rnd(sd, 1) * 7.4) * 10) / 10,
    ramMb: Math.round(110 + rnd(sd, 2) * 120),
    diskMb: Math.round(180 + rnd(sd, 4) * 900),
    reqPerMin: Math.round(4 + rnd(sd, 5) * 60),
    uptimePct: Math.round((99 + rnd(sd, 6) * 0.99) * 100) / 100,
  };
}

export function instancesOf(rows: AdminCustomerDto[], capacity: { total: number; taken: number; waitlist: number }): { capacity: typeof capacity; total: number; items: AdminInstanceDto[] } {
  const items: AdminInstanceDto[] = [];
  for (const c of rows) {
    for (const p of peopleOf(c)) {
      const running = c.accountStatus !== 'suspended' && c.instanceState === 'online';
      items.push({
        id: p.instanceId,
        accountId: `acc_${c.subdomain}`,
        subscriptionId: c.id,
        email: c.email,
        subdomain: p.subdomain,
        status: c.accountStatus === 'suspended' ? 'stopped' : c.instanceState === 'online' ? 'running' : c.instanceState ?? 'running',
        hostId: p.node,
        serverId: p.node,
        region: c.region,
        memLimitMb: 256,
        lastHealthAt: running ? iso(Date.now() - 2 * MIN) : null,
        healthy: running ? true : null,
        provisionStep: null,
        metrics: metricsOf(p.subdomain, running),
      });
    }
  }
  return { capacity, total: items.length, items };
}

const SEAT_STATES = ['provisioning', 'running', 'stopped'];

/** the regions of the demo registry, as migration 037 seeds them (the default one first) */
const DEMO_REGIONS: Pick<AdminRegionDto, 'key' | 'name' | 'status' | 'isDefault'>[] = [
  { key: 'eu-central', name: 'EU Central', status: 'active', isDefault: true },
  { key: 'us-east', name: 'US East', status: 'preparing', isDefault: false },
];

/** GET /v1/admin/regions of the mock: counters per region from the customers and their instances (a region a customer is in but the registry lacks is listed as active) */
export function regionsOf(rows: AdminCustomerDto[], items: AdminInstanceDto[]): AdminRegionsDto {
  const known = DEMO_REGIONS.map((r) => ({ ...r }));
  for (const r of rows) if (r.region && !known.some((k) => k.key === r.region)) known.push({ key: r.region, name: r.region, status: 'active', isDefault: false });
  return {
    items: known.map((r): AdminRegionDto => {
      const own = items.filter((i) => i.region === r.key && i.status !== 'deleted');
      const n = (status: string) => own.filter((i) => i.status === status).length;
      // a client of the region has a person that holds a seat (backend SLOT_STATUSES): an abandoned checkout or a failed set-up is not a client yet
      const seated = own.filter((i) => SEAT_STATES.includes(i.status));
      const nodes = r.key === 'eu-central' ? NODES.length : 0;
      return {
        ...r,
        servers: { active: nodes, total: nodes },
        people: { total: own.length, requested: n('requested') + n('pending'), waitlisted: n('waitlisted'), provisioning: n('provisioning'), running: n('running'), stopped: n('stopped'), failed: n('failed') },
        clients: new Set(seated.map((i) => i.accountId)).size,
        seats: { taken: n('provisioning') + n('running') + n('stopped'), total: r.key === 'eu-central' ? null : 0 },
      };
    }),
  };
}

function series(seed: string, base: number, spread: number, n = 48): number[] {
  return Array.from({ length: n }, (_, i) => {
    const day = Math.sin((i / n) * Math.PI * 2 - 1.2) * spread * 0.5;
    return Math.max(2, Math.min(98, Math.round(base + day + (rnd(seed, i) - 0.5) * spread)));
  });
}

export function serversOf(items: AdminInstanceDto[], high: boolean): AdminServersDto {
  const nodes: AdminNodeDto[] = NODES.map((name, idx) => {
    const own = items.filter((i) => i.hostId === name);
    const cpu = Math.round(Math.min(96, (high ? 58 : 18) + own.reduce((a, i) => a + (i.metrics?.cpuPct ?? 0), 0)));
    return {
      id: name,
      region: 'eu-central',
      registryStatus: 'active',
      maxInstances: null,
      name,
      spec: idx === 0 ? '8 vCPU · 16 GB' : '4 vCPU · 8 GB',
      location: idx === 0 ? 'Frankfurt' : 'Helsinki',
      status: cpu > 85 ? 'warn' : 'ok',
      cpuPct: cpu,
      ramUsedGb: Math.round((own.reduce((a, i) => a + (i.metrics?.ramMb ?? 0), 0) / 1024 + (idx === 0 ? 3.1 : 1.6)) * 10) / 10,
      ramTotalGb: idx === 0 ? 16 : 8,
      diskUsedGb: idx === 0 ? 214 : 122,
      diskTotalGb: idx === 0 ? 320 : 160,
      instances: own.length,
      reqPerMin: own.reduce((a, i) => a + (i.metrics?.reqPerMin ?? 0), 0),
      cpu24h: series(name, high ? 62 : cpu, 22),
    };
  });
  const cpu24h = nodes[0]!.cpu24h.map((v, i) => Math.round((v + nodes[1]!.cpu24h[i]!) / 2));
  const registry: AdminRegistryServerDto[] = nodes.map((n) => ({ id: n.id!, region: n.region!, status: 'active', label: n.name, location: n.location, maxInstances: null, instances: n.instances }));
  return { nodes, registry, cpu24h, storage: [{ key: 'mongo', gb: 142 }, { key: 'backups', gb: 96 }, { key: 'apk', gb: 18 }, { key: 'system', gb: 80 }, { key: 'free', gb: 144 }] };
}

/** The one status of a person as the console shows it (the backend's `display`, the same rules as `statusOf` in console/shared.tsx). */
type Display = 'suspended' | 'unpaid' | 'payment_failed' | 'pending' | 'granted' | 'trial' | 'active';

export function displayOf(c: AdminCustomerDto, granted: ReadonlySet<string>): Display {
  if (c.accountStatus === 'suspended') return 'suspended';
  if (c.accountStatus === 'past_due') return c.billingMode === 'manual_renewal' ? 'unpaid' : 'payment_failed';
  if (c.accountStatus !== 'active') return 'pending';
  if (granted.has(c.id)) return 'granted';
  return c.plan === 'trial' ? 'trial' : 'active';
}

const STATUS_KEYS: AdminStatusFilter[] = ['all', 'active', 'trial', 'granted', 'past_due', 'payment_failed', 'unpaid', 'suspended', 'refund', 'failed'];

function matchesStatus(key: AdminStatusFilter, c: AdminCustomerDto, granted: ReadonlySet<string>): boolean {
  const d = displayOf(c, granted);
  switch (key) {
    case 'all': return true;
    case 'past_due': return d === 'payment_failed' || d === 'unpaid';
    case 'refund': return c.paidWhileAdminSuspended;
    case 'failed': return c.provisioningFailed === true; // a set-up that failed after a payment (PR-19: provisioningFailed)
    default: return d === key;
  }
}

/**
 * GET /v1/admin/accounts of the mock: what the backend does in SQL, over the demo customers. `q` is a piece of the e-mail or the subdomain, `status` and `region` filter the
 * rows, `limit` and `offset` count ACCOUNTS (an account is an e-mail; its people are rows next to each other), and the sums (`total`, `counts`, `regions`) count accounts
 * over every page: `counts` ignores the status filter, `regions` ignores the region filter.
 */
export function customerPage(rows: AdminCustomerDto[], q: AdminCustomersQuery, granted: ReadonlySet<string>): AdminCustomersPageDto {
  const accountOf = (c: AdminCustomerDto) => c.email.toLowerCase();
  const needle = (q.q ?? '').trim().toLowerCase();
  const people = new Map<string, number>();
  for (const c of rows) people.set(accountOf(c), (people.get(accountOf(c)) ?? 0) + 1);
  const searched = rows.filter((c) => (!needle || accountOf(c).includes(needle) || c.subdomain.includes(needle)) && (!q.subscriptionId || c.id === q.subscriptionId));
  const statusOk = (c: AdminCustomerDto) => q.status === undefined || matchesStatus(q.status, c, granted);
  const regionOk = (c: AdminCustomerDto) => !q.region || c.region === q.region;
  const accounts = (list: AdminCustomerDto[]) => new Set(list.map(accountOf)).size;
  const matching = searched.filter((c) => statusOk(c) && regionOk(c));
  const order = [...new Set(matching.map(accountOf))];
  const from = q.offset ?? 0;
  const onPage = new Set(order.slice(from, from + (q.limit ?? 50)));
  const regionKeys = [...new Set(searched.map((c) => c.region).filter((r): r is string => !!r))].sort();
  return {
    items: matching.filter((c) => onPage.has(accountOf(c))).map((c) => ({ ...structuredClone(c), peopleInAccount: people.get(accountOf(c)) ?? 1 })),
    total: order.length,
    // fromEntries loses the key type; the keys are exactly STATUS_KEYS
    counts: Object.fromEntries(STATUS_KEYS.map((k) => [k, accounts(searched.filter((c) => regionOk(c) && matchesStatus(k, c, granted)))])) as Record<AdminStatusFilter, number>,
    regions: { total: accounts(searched.filter(statusOk)), items: regionKeys.map((key) => ({ key, count: accounts(searched.filter((c) => c.region === key && statusOk(c))) })) },
  };
}

export function activityOf(rows: AdminCustomerDto[], now: number): AdminActivityDto {
  const per: AdminActivityDto['perSubscription'] = {};
  let active = 0;
  let logins7 = 0;
  for (const c of rows) {
    const asleep = c.accountStatus === 'suspended';
    const logins14 = Array.from({ length: 14 }, (_, i) => (asleep && i > 4 ? 0 : Math.floor(rnd(c.subdomain, 20 + i) * 5)));
    const l7 = logins14.slice(7).reduce((a, b) => a + b, 0);
    const lastAgo = asleep ? (10 + rnd(c.subdomain, 9) * 20) * DAY : rnd(c.subdomain, 8) * 30 * HOUR;
    per[c.id] = { lastSeenAt: iso(now - lastAgo), logins7d: l7, logins14 };
    if (lastAgo < DAY) active += 1;
    logins7 += l7;
  }
  const daily = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(now - (29 - i) * DAY);
    return { date: d.toISOString().slice(0, 10), active: Math.max(1, Math.round(rows.length * (0.45 + rnd('act', i) * 0.45))) };
  });
  daily[daily.length - 1]!.active = active;
  return { activeToday: active, accounts: rows.length, logins7d: logins7, linkOpens7d: logins7 * 2 + 4, alertsSent7d: Math.round(rows.length * 4.5), daily, perSubscription: per };
}

export function seedConsole(rows: AdminCustomerDto[], now: number): SeededConsole {
  const by = (sd: string) => rows.find((r) => r.subdomain.startsWith(sd));
  const grants: AdminGrantDto[] = [];
  const g = (c: AdminCustomerDto | undefined, plan: AdminGrantPlan, reason: AdminGrantDto['reason'], daysAgo: number, months: number | null, note: string | null) => {
    if (!c) return;
    const people = peopleOf(c).length;
    grants.push({
      id: `grant_${c.subdomain}`, subscriptionId: c.id, email: c.email, name: c.email.split('@')[0]!, plan, instanceIds: null, people, reason, note,
      grantedBy: 'Krzysztof M.', grantedAt: iso(now - daysAgo * DAY), until: months === null ? null : iso(now - daysAgo * DAY + months * 30 * DAY),
      valueMinor: PRICE_MINOR[plan] * people, currency: 'PLN',
    });
  };
  g(by('jan'), 'plus', 'tester', 12, 3, 'Testuje alarmy i buildy');
  g(by('sofia'), 'hosting', 'foundation', 40, null, null);
  const logs: AdminLogDto[] = [
    { id: 'l1', at: iso(now - 4 * MIN), who: 'system', text: 'Kopia zapasowa ukończona', target: 'ns-1 · 14 instancji' },
    { id: 'l2', at: iso(now - 22 * MIN), who: 'customer', text: 'Logowanie', target: rows[0]?.email ?? '' },
    { id: 'l3', at: iso(now - 47 * MIN), who: 'billing', text: 'invoice.payment_failed', target: rows.find((r) => r.accountStatus === 'past_due')?.email ?? '' },
    { id: 'l4', at: iso(now - 2 * HOUR), who: 'admin', text: 'Zawieszono konto', target: rows.find((r) => r.suspendedByAdmin)?.email ?? '' },
    { id: 'l5', at: iso(now - 3 * HOUR), who: 'customer', text: 'Zbudowano AAPS 3.4.2.6', target: rows[2]?.subdomain ?? '' },
    { id: 'l6', at: iso(now - 5 * HOUR), who: 'system', text: 'Instancja uruchomiona ponownie (brak odpowiedzi)', target: rows[1]?.subdomain ?? '' },
    { id: 'l7', at: iso(now - 9 * HOUR), who: 'admin', text: 'Przyznano dostęp Plus (tester)', target: by('jan')?.email ?? '' },
    { id: 'l8', at: iso(now - 26 * HOUR), who: 'billing', text: 'checkout.session.completed', target: rows[3]?.email ?? '' },
  ];
  const webhooks = webhooksOf(rows, now);
  return { grants, notes: {}, logs, webhooks, reviews: webhookReviewsOf(rows, webhooks) };
}

export function grantFrom(req: AdminGrantRequest, c: AdminCustomerDto, now: number, by: string): AdminGrantDto {
  const people = req.instanceIds?.length ?? peopleOf(c).length;
  return {
    id: `grant_${c.subdomain}_${now}`, subscriptionId: c.id, email: c.email, name: c.email.split('@')[0]!, plan: req.plan, instanceIds: req.instanceIds, people,
    reason: req.reason, note: req.note?.trim() || null, grantedBy: by, grantedAt: iso(now), until: req.months === null ? null : iso(now + req.months * 30 * DAY),
    valueMinor: PRICE_MINOR[req.plan] * people, currency: 'PLN',
  };
}

export function paymentsOf(rows: AdminCustomerDto[], now: number): AdminPaymentDto[] {
  const out: AdminPaymentDto[] = [];
  rows.forEach((c, i) => {
    if (c.plan === 'trial') return;
    const people = peopleOf(c).length;
    const amount = (c.mrrMinorEur ?? 2900) > 0 ? 2900 * people : 0;
    const status: AdminPaymentDto['status'] = c.accountStatus === 'past_due' ? 'failed' : c.accountStatus === 'suspended' && !c.suspendedByAdmin ? 'failed' : 'paid';
    out.push({ id: `pay_${c.subdomain}_1`, at: iso(now - (i * 7 + 3) * HOUR), subscriptionId: c.id, email: c.email, description: `Hosting · ${people} ${people === 1 ? 'osoba' : 'osoby'}`, amountMinor: amount, currency: 'PLN', status });
    out.push({ id: `pay_${c.subdomain}_0`, at: iso(now - (i * 7 + 3) * HOUR - 30 * DAY), subscriptionId: c.id, email: c.email, description: `Hosting · ${people} ${people === 1 ? 'osoba' : 'osoby'}`, amountMinor: amount, currency: 'PLN', status: 'paid' });
  });
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function revenueOf(rows: AdminCustomerDto[], payments: AdminPaymentDto[], now: number): AdminRevenueDto {
  const paying = rows.filter((r) => r.plan !== 'trial' && r.accountStatus !== 'suspended');
  const mrr = paying.reduce((a, c) => a + 2900 * peopleOf(c).length, 0);
  const recent = payments.filter((p) => now - Date.parse(p.at) < 30 * DAY);
  const mrr6 = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now);
    d.setMonth(d.getMonth() - (5 - i));
    return { month: d.toISOString().slice(0, 7), minor: Math.round(mrr * (0.35 + i * 0.13)) };
  });
  mrr6[5]!.minor = mrr;
  return {
    currency: 'PLN',
    mrrMinor: mrr,
    mrrDeltaPct: Math.round(((mrr - mrr6[4]!.minor) / Math.max(1, mrr6[4]!.minor)) * 100),
    paid30dMinor: recent.filter((p) => p.status === 'paid').reduce((a, p) => a + p.amountMinor, 0),
    paid30dCount: recent.filter((p) => p.status === 'paid').length,
    failed30d: recent.filter((p) => p.status === 'failed').length,
    failedOpen: rows.filter((r) => r.accountStatus === 'past_due').length,
    refunded30dMinor: 0,
    mrr6,
  };
}

export function webhooksOf(rows: AdminCustomerDto[], now: number): AdminWebhookDto[] {
  const w = (id: number, type: string, minutesAgo: number, status: string, error: string | null = null): AdminWebhookDto => ({
    id, provider: 'stripe', eventId: `evt_${id}`, type, status, receivedAt: iso(now - minutesAgo * MIN), processedAt: status === 'processed' ? iso(now - minutesAgo * MIN + 900) : null, attempts: status === 'failed' ? 3 : 1, lastError: error, resolution: null,
  });
  void rows;
  return [
    w(118, 'invoice.paid', 12, 'processed'),
    w(117, 'invoice.payment_failed', 47, 'processed'),
    w(116, 'customer.subscription.updated', 95, 'processed'),
    w(115, 'invoice.paid', 160, 'manual_review', 'amount_or_currency_mismatch'),
    w(114, 'checkout.session.completed', 380, 'processed'),
  ];
}

/** what the "Approve" dialog shows for the events of the demo that wait: a paying client paid 2.00 instead of the price of Hosting */
export function webhookReviewsOf(rows: AdminCustomerDto[], events: AdminWebhookDto[]): Record<number, AdminWebhookReviewDto> {
  const payer = rows.find((r) => r.plan !== 'trial' && r.accountStatus === 'active') ?? rows[0];
  const out: Record<number, AdminWebhookReviewDto> = {};
  for (const w of events) {
    if (w.status !== 'manual_review') continue;
    out[w.id] = {
      id: w.id, type: w.type, status: w.status, receivedAt: w.receivedAt, reason: w.lastError,
      customer: payer ? { subscriptionId: payer.id, email: payer.email, subdomain: payer.subdomain || null } : null,
      received: { amountMinor: 200, currency: 'PLN' },
      expected: [{ amountMinor: PRICE_MINOR.hosting, currency: 'PLN' }],
    };
  }
  return out;
}

/**
 * GET /v1/admin/clients/{id}/impact of the mock: the people of the account are the rows with the same e-mail (an account is an e-mail here), the dates are the demo
 * server's retention and removal window. `billingPaused` is a client who pays by card (recurring) and is not on trial, `billingResumes` such a client
 * suspended by the admin (the demo has no charging paused for another reason).
 */
export function impactOf(rows: AdminCustomerDto[], c: AdminCustomerDto, granted: ReadonlySet<string>, now: number): AdminClientImpactDto {
  const account = rows.filter((r) => r.email.toLowerCase() === c.email.toLowerCase());
  const suspendDays = MOCK_RETENTION.dataAfterSuspendDays + MOCK_RETENTION.warningDays;
  const card = c.billingMode === 'recurring' && c.plan !== 'trial';
  return {
    subscriptionId: c.id,
    people: account.map((r) => ({
      subscriptionId: r.id,
      subdomain: r.subdomain || null,
      planId: r.plan === 'trial' ? 'trial-14d' : 'standard-month-eur',
      tier: r.plan === 'trial' ? 'trial' : 'standard',
      status: displayOf(r, granted),
      current: r.id === c.id,
    })),
    suspend: {
      ...MOCK_RETENTION,
      deleteAfter: iso(now + suspendDays * DAY),
      billingPaused: card,
    },
    // the demo has no hand-renewed period that ended: a payment-suspended client in the seed has a period that ended a week ago, so say so for them
    resume: { periodEnded: c.accountStatus === 'suspended' && !c.suspendedByAdmin && c.billingMode === 'manual_renewal', currentPeriodEnd: c.accountStatus === 'suspended' ? iso(now - 7 * DAY) : null, billingResumes: card && c.accountStatus === 'suspended' && c.suspendedByAdmin },
    removePerson: { windowHours: MOCK_REMOVAL_WINDOW_HOURS, deleteAfter: iso(now + MOCK_REMOVAL_WINDOW_HOURS * HOUR) },
  };
}

export function buildsOf(rows: AdminCustomerDto[], now: number): AdminBuildsDto {
  const a = rows[0];
  const b = rows[1];
  const c = rows[2];
  const recent: AdminBuildsDto['recent'] = rows.slice(0, 6).map((r, i) => ({
    id: `b_${r.subdomain}`, at: iso(now - (i * 3 + 1) * HOUR), subdomain: r.subdomain, email: r.email, version: i === 4 ? '3.4.2.5' : '3.4.2.6',
    status: i === 1 ? 'error' : i === 5 ? 'canceled' : 'done', durationMin: i === 5 ? null : 17 + Math.round(rnd(r.subdomain, 11) * 6),
    error: i === 1 ? { code: 'aaps_build_failed', message: 'The build failed on our build server', ref: 'E-7F3A21' } : null,
  }));
  return {
    runner: { name: 'build-1', state: 'working', current: a ? { subdomain: a.subdomain, version: '3.4.2.6', stage: 'compile', progress: 62, cpuPct: 96, ramGb: 7.1, ramTotalGb: 8, etaMin: 8 } : null },
    queue: [b, c].filter(Boolean).map((r, i) => ({ position: i + 2, subdomain: r!.subdomain, email: r!.email, version: '3.4.2.6', etaMin: 8 + i * 20 })),
    stats: { queued: 2, today: 7, avgMin: 19, errorsToday: 1, lastError: 'brak pamięci' },
    recent,
  };
}

export interface MockSeatsExtra { memoryBudget?: number | null; frozen?: boolean; version?: number }

export function settingsOf(
  capacity: { total: number; taken: number; waitlist: number },
  seatMax?: number | null,
  limits?: AdminLimitsState,
  staffRole: 'owner' | 'support' | 'finance' = 'owner',
  extra: MockSeatsExtra = {},
): AdminSettingsDto {
  const frozen = extra.frozen ?? false;
  return {
    seats: {
      ...capacity,
      ...(frozen ? { total: 0 } : {}),
      ...(seatMax == null ? {} : { max: seatMax }),
      ...(extra.memoryBudget == null ? {} : { memoryBudget: extra.memoryBudget }),
      frozen,
      version: extra.version ?? 0,
    },
    prices: [{ plan: 'hosting', amountMinor: PRICE_MINOR.hosting, currency: 'PLN' }, { plan: 'plus', amountMinor: PRICE_MINOR.plus, currency: 'PLN' }],
    trialDays: 14,
    limits: limits ?? limitsState(),
    admins: [{ email: 'admin@glucohost.example', name: 'Krzysztof M.', role: staffRole }],
  };
}

export function clientOf(c: AdminCustomerDto, all: AdminInstanceDto[], payments: AdminPaymentDto[], note: string, now: number): AdminClientDto {
  return {
    subscriptionId: c.id,
    createdAt: iso(now - (20 + rnd(c.subdomain, 30) * 200) * DAY),
    country: c.country,
    people: peopleOf(c).map((p) => {
      const ins = all.find((i) => i.id === p.instanceId);
      return { instanceId: p.instanceId, name: p.name, subdomain: p.subdomain, node: p.node, region: c.region ?? 'eu-central', state: ins?.status ?? 'running', metrics: ins?.metrics ?? null };
    }),
    payments: payments.filter((p) => p.subscriptionId === c.id).map((p) => ({ at: p.at, amountMinor: p.amountMinor, currency: p.currency, status: p.status })),
    note,
  };
}
