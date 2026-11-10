import { hostLabelOf } from './host-label.js';
import type { Ctx } from '../ctx.js';
import { withTx, type AfterCommit, type Tx } from '../db.js';
import { SEATS_TECHNICAL_MAX, memoryBudgetInstances } from '../domain/capacity.js';
import { BETA_SEATS_KEY, capacitySnapshot, readSeatsSetting, seatsFrozen } from '../orchestrator/capacity.js';
import { audit } from './audit.js';
import { revokeGrantFeatures, syncGrantFeatures, trialDaysOf } from './plans.js';
import { ProblemError } from './errors.js';
import { applyEvent, lockSub, type SubRow } from './subscriptions.js';
import { enqueueEmail } from './outbox.js';
import { readHostMetrics } from './host-metrics.js';
import { loadQueueModel, medianBuildMs } from './aaps/queue-model.js';
import { projectBuild } from './aaps/service.js';
import { adminRegistry } from './admin-regions.js';
import { LIMIT_BOUNDS, assertLimitsWriter, effectiveAdminLimits, panelRoles, readAdminLimits } from './admin-limits.js';

const DAY = 24 * 60 * 60 * 1000;
const MONTH = 30 * DAY;
const PLANS = ['hosting', 'plus'] as const;
const REASONS = ['tester', 'foundation', 'family', 'compensation', 'other'] as const;
type GrantPlan = (typeof PLANS)[number];
type GrantReason = (typeof REASONS)[number];

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);
const isPlan = (v: unknown): v is GrantPlan => v === 'hosting' || v === 'plus';
const isReason = (v: unknown): v is GrantReason => (REASONS as readonly string[]).includes(String(v));

/** Miesięczny ekwiwalent ceny planu (drobne). Trial (0) zostaje 0. */
export function monthlyMinor(price: number, interval: string, count: number): number {
  const c = Math.max(1, count || 1);
  if (interval === 'month') return Math.round(price / c);
  if (interval === 'year') return Math.round(price / (12 * c));
  if (interval === 'week') return Math.round((price * 52) / (12 * c));
  if (interval === 'day') return Math.round((price * 30) / c);
  return 0;
}

interface PlanRow { id: string; name: string; price_minor: number; currency: string; interval: string; interval_count: number }

async function plansOf(ctx: Ctx): Promise<PlanRow[]> {
  return (await ctx.db.query(
    `SELECT COALESCE(pp.legacy_id, p.id) AS id, p.name, pp.price_minor, pp.currency, pp.interval, 1 AS interval_count
       FROM plan_prices pp JOIN plans p ON p.id = pp.plan_id
      WHERE p.is_active AND pp.price_minor > 0`,
  )).rows as PlanRow[];
}

/** Cena „hosting” / „plus” do karty ustawień i wartości grantu. Plus = plan z id zawierającym „plus”, inaczej ta sama cena co hosting. */
function tierPrices(plans: PlanRow[]): { plan: GrantPlan; amountMinor: number; currency: string }[] {
  const monthly = plans.filter((p) => p.interval === 'month' && p.price_minor > 0);
  const pln = monthly.find((p) => p.currency === 'PLN') ?? monthly[0];
  const plus = monthly.find((p) => /plus/i.test(p.id));
  const hosting = pln ?? { price_minor: 0, currency: 'PLN' };
  const plusRow = plus ?? hosting;
  return [
    { plan: 'hosting', amountMinor: hosting.price_minor, currency: hosting.currency },
    { plan: 'plus', amountMinor: plusRow.price_minor, currency: plusRow.currency },
  ];
}

function priceOf(plans: PlanRow[], plan: GrantPlan): { amountMinor: number; currency: string } {
  const row = tierPrices(plans).find((p) => p.plan === plan)!;
  return { amountMinor: row.amountMinor, currency: row.currency };
}

async function liveSub(ctx: Ctx, id: string) {
  const s = (await ctx.db.query(
    `SELECT s.*, a.email, a.locale, a.country FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.id=$1 AND s.status <> 'deleted'`,
    [id],
  )).rows[0] as { id: string; account_id: string; email: string; locale: string; country: string | null; plan_id: string; created_at: Date; admin_note: string } | undefined;
  return s;
}

async function peopleCount(ctx: Ctx, subscriptionId: string, instanceIds: string[] | null): Promise<number> {
  if (instanceIds) return instanceIds.length;
  return Number((await ctx.db.query(`SELECT count(*)::int AS n FROM instances WHERE subscription_id=$1 AND status <> 'deleted'`, [subscriptionId])).rows[0].n);
}

interface GrantRow {
  id: string; subscription_id: string; plan: GrantPlan; instance_ids: string[] | null; reason: GrantReason;
  note: string | null; notify: boolean; granted_by: string; granted_at: Date; until: Date | null;
  email: string; by_email: string;
}

const grantSelect = `SELECT g.*, a.email, b.email AS by_email
  FROM admin_grants g JOIN subscriptions s ON s.id=g.subscription_id JOIN accounts a ON a.id=s.account_id
  JOIN accounts b ON b.id=g.granted_by`;

async function grantDto(ctx: Ctx, g: GrantRow, plans: PlanRow[]) {
  const people = await peopleCount(ctx, g.subscription_id, g.instance_ids);
  const price = priceOf(plans, g.plan);
  const local = g.email.split('@')[0] || g.email;
  return {
    id: g.id,
    subscriptionId: g.subscription_id,
    email: g.email,
    name: local,
    plan: g.plan,
    instanceIds: g.instance_ids,
    people,
    reason: g.reason,
    note: g.note,
    grantedBy: g.by_email,
    grantedAt: new Date(g.granted_at).toISOString(),
    until: iso(g.until),
    valueMinor: price.amountMinor * people,
    currency: price.currency,
  };
}

export async function adminListGrants(ctx: Ctx) {
  const plans = await plansOf(ctx);
  // wygasły grant zostaje w bazie (podstawa karencji po jego końcu, endedGrantUntil), ale nie jest już aktywnym dostępem (AUD-182)
  const rows = (await ctx.db.query(
    `${grantSelect} WHERE s.status <> 'deleted' AND (g.until IS NULL OR g.until > $1) ORDER BY g.granted_at DESC, g.id`,
    [ctx.clock.now()],
  )).rows as GrantRow[];
  const out = [];
  for (const g of rows) out.push(await grantDto(ctx, g, plans));
  return out;
}

async function assertInstances(ctx: Ctx, subscriptionId: string, instanceIds: string[] | null) {
  if (instanceIds === null) return;
  if (instanceIds.length === 0) {
    throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'instanceIds', code: 'required', message: 'Pick at least one person' }] });
  }
  const owned = (await ctx.db.query(
    `SELECT id FROM instances WHERE subscription_id=$1 AND status <> 'deleted' AND id = ANY($2::uuid[])`,
    [subscriptionId, instanceIds],
  )).rows.map((r) => r.id as string);
  if (owned.length !== new Set(instanceIds).size) {
    throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'instanceIds', code: 'invalid', message: 'Instance does not belong to this subscription' }] });
  }
}

/**
 * Subskrypcja pod FOR UPDATE (kolejność blokad jak w schedulerze: subskrypcja, potem grant), której można nadać albo przedłużyć grant.
 * Zamówienie bez wpłaty i nieudane zakładanie: nie ma czego chronić ani przywracać. Karta (subskrypcja cykliczna u dostawcy): grant nie
 * wstrzymuje pobierania, więc klient płaciłby mimo „dostępu bez płatności” (AUD-024; wstrzymanie u dostawcy to osobne zadanie po PR-14).
 */
async function lockForGrant(tx: Tx, subscriptionId: string): Promise<SubRow> {
  const sub = await lockSub(tx, subscriptionId);
  if (!sub || sub.status === 'deleted') throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  if (sub.status === 'pending_payment' || sub.status === 'failed') throw new ProblemError(409, 'grant_not_allowed', `Access cannot be granted from ${sub.status}`);
  if (sub.billing_mode === 'recurring' && sub.provider_sub_id) {
    throw new ProblemError(409, 'grant_recurring_not_supported', 'A grant does not pause automatic payments at the payment provider');
  }
  return sub;
}

/**
 * Grant przywraca usługę klientowi zaległemu albo zawieszonemu z retencją (także po ostrzeżeniu o usunięciu) w tej samej transakcji (AUD-017):
 * zdarzenie maszyny stanów czyści karencję i terminy retencji (clear_dunning) i wznawia kontener (reconcile_instance), więc po końcu grantu
 * klient przechodzi zwykły cykl od początku. Zawieszenie przez admina zdejmuje ADMIN_RESUME (PAYMENT_SUCCEEDED je trzyma). Usuwania na
 * żądanie klienta (RODO) maszyna stanów nie cofa: 409 i nic się nie zapisuje.
 */
async function restoreForGrant(ctx: Ctx, tx: Tx, after: AfterCommit, sub: SubRow, adminId: string): Promise<void> {
  if (sub.status !== 'past_due' && sub.status !== 'suspended' && sub.status !== 'scheduled_deletion') return;
  const r = await applyEvent(ctx, tx, after, sub, sub.suspended_by_admin ? 'ADMIN_RESUME' : 'PAYMENT_SUCCEEDED', { actor: { type: 'admin', id: adminId }, reason: 'grant' });
  if (!r.applied) throw new ProblemError(409, 'grant_not_allowed', `Access cannot be granted from ${sub.status}`);
}

export async function adminCreateGrant(ctx: Ctx, adminId: string, body: {
  subscriptionId: string; plan: GrantPlan; instanceIds: string[] | null; months: 1 | 3 | 12 | null; reason: GrantReason; note?: string; notify: boolean;
}) {
  if (!isPlan(body.plan) || !isReason(body.reason)) throw new ProblemError(422, 'validation_error', 'Request validation failed');
  const sub = await liveSub(ctx, body.subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  await assertInstances(ctx, sub.id, body.instanceIds);
  const now = ctx.clock.now();
  const until = body.months == null ? null : new Date(now.getTime() + body.months * MONTH);
  const note = body.note?.trim() ? body.note.trim() : null;
  const plans = await plansOf(ctx);
  const row = await withTx(ctx.db, async (tx, after) => {
    await restoreForGrant(ctx, tx, after, await lockForGrant(tx, sub.id), adminId);
    await tx.query(`DELETE FROM admin_grants WHERE subscription_id=$1`, [sub.id]);
    await revokeGrantFeatures(tx, sub.id);
    await syncGrantFeatures(tx, sub.id, body.plan, now);
    const ins = (await tx.query(
      `INSERT INTO admin_grants(subscription_id, plan, instance_ids, reason, note, notify, granted_by, granted_at, until)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [sub.id, body.plan, body.instanceIds, body.reason, note, body.notify, adminId, now, until],
    )).rows[0];
    await audit(tx, now, {
      actorType: 'admin', actorId: adminId, action: 'admin.grant.created', entityType: 'subscription', entityId: sub.id,
      meta: { plan: body.plan, reason: body.reason, months: body.months, grantId: ins.id },
    });
    if (body.notify) {
      await enqueueEmail(tx, now, {
        to: sub.email, template: 'admin_access_granted',
        payload: { locale: sub.locale, plan: body.plan, until: until ? until.toISOString() : '', panelUrl: ctx.config.appUrl },
        dedupeKey: `grant:${ins.id}`,
      });
    }
    return ins.id as string;
  });
  const g = (await ctx.db.query(`${grantSelect} WHERE g.id=$1`, [row])).rows[0] as GrantRow;
  return grantDto(ctx, g, plans);
}

export async function adminExtendGrant(ctx: Ctx, adminId: string, id: string, months: number) {
  if (!Number.isInteger(months) || months < 1 || months > 36) {
    throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'months', code: 'invalid', message: '1–36' }] });
  }
  const now = ctx.clock.now();
  const plans = await plansOf(ctx);
  const gid = await withTx(ctx.db, async (tx, after) => {
    const ref: { subscription_id: string } | undefined = (await tx.query(`SELECT subscription_id FROM admin_grants WHERE id=$1`, [id])).rows[0];
    if (!ref) throw new ProblemError(404, 'grant_not_found', 'No such grant');
    // przedłużenie jak nadanie: te same odmowy i to samo przywrócenie usługi (AUD-017)
    const sub = await lockForGrant(tx, ref.subscription_id);
    const g = (await tx.query(`SELECT * FROM admin_grants WHERE id=$1 FOR UPDATE`, [id])).rows[0] as { id: string; subscription_id: string; until: Date | null } | undefined;
    if (!g) throw new ProblemError(404, 'grant_not_found', 'No such grant');
    await restoreForGrant(ctx, tx, after, sub, adminId);
    if (g.until) {
      const base = new Date(g.until).getTime() > now.getTime() ? new Date(g.until) : now;
      const until = new Date(base.getTime() + months * MONTH);
      await tx.query(`UPDATE admin_grants SET until=$2, updated_at=$3 WHERE id=$1`, [g.id, until, now]);
      await audit(tx, now, { actorType: 'admin', actorId: adminId, action: 'admin.grant.extended', entityType: 'subscription', entityId: g.subscription_id, meta: { months, grantId: g.id } });
    }
    return g.id;
  });
  const g = (await ctx.db.query(`${grantSelect} WHERE g.id=$1`, [gid])).rows[0] as GrantRow;
  return grantDto(ctx, g, plans);
}

export async function adminRevokeGrant(ctx: Ctx, adminId: string, id: string) {
  const now = ctx.clock.now();
  const n = await withTx(ctx.db, async (tx) => {
    const g = (await tx.query(`DELETE FROM admin_grants WHERE id=$1 RETURNING subscription_id`, [id])).rows[0];
    if (!g) throw new ProblemError(404, 'grant_not_found', 'No such grant');
    await revokeGrantFeatures(tx, g.subscription_id);
    // „Wraca do zwykłego rozliczenia”: okres próby albo ręcznego odnowienia mógł skończyć się w trakcie grantu (instancja działała tylko dzięki niemu).
    // Karencja ma wtedy biec od odebrania dostępu, nie od dawno minionego końca okresu (inaczej scheduler zawiesiłby instancję w ciągu minuty).
    await tx.query(
      `UPDATE subscriptions SET current_period_end=$2, updated_at=$2
        WHERE id=$1 AND status='active' AND billing_mode='manual_renewal' AND current_period_end IS NOT NULL AND current_period_end < $2`,
      [g.subscription_id, now],
    );
    await audit(tx, now, { actorType: 'admin', actorId: adminId, action: 'admin.grant.revoked', entityType: 'subscription', entityId: g.subscription_id, meta: { grantId: id } });
    return 1;
  });
  return n;
}

export async function adminSetNote(ctx: Ctx, adminId: string, subscriptionId: string, note: string) {
  const now = ctx.clock.now();
  const r = await ctx.db.query(`UPDATE subscriptions SET admin_note=$2, updated_at=$3 WHERE id=$1 AND status <> 'deleted' RETURNING id`, [subscriptionId, note, now]);
  if (r.rowCount !== 1) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  await audit(ctx.db, now, { actorType: 'admin', actorId: adminId, action: 'admin.note.updated', entityType: 'subscription', entityId: subscriptionId });
}

function payStatus(s: string): 'paid' | 'failed' | 'refunded' | 'pending' {
  if (s === 'succeeded') return 'paid';
  if (s === 'failed') return 'failed';
  if (s === 'refunded') return 'refunded';
  return 'pending';
}

export async function adminGetClient(ctx: Ctx, subscriptionId: string) {
  const sub = await liveSub(ctx, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  const people = (await ctx.db.query(
    `SELECT id, subdomain, status, host_id, data_region FROM instances WHERE subscription_id=$1 AND status <> 'deleted' ORDER BY created_at, id`,
    [sub.id],
  )).rows;
  const pays = (await ctx.db.query(
    `SELECT p.created_at, p.amount_minor, p.currency, p.status FROM payments p WHERE p.subscription_id=$1 ORDER BY p.created_at DESC, p.id LIMIT 50`,
    [sub.id],
  )).rows;
  return {
    subscriptionId: sub.id,
    createdAt: new Date(sub.created_at).toISOString(),
    country: sub.country ?? null,
    people: people.map((i) => ({
      instanceId: i.id as string,
      name: i.subdomain as string,
      subdomain: i.subdomain as string,
      node: hostLabelOf(ctx.config, (i.host_id as string) ?? null),
      region: i.data_region as string,
      state: i.status as string,
      metrics: null,
    })),
    payments: pays.map((p) => ({ at: new Date(p.created_at).toISOString(), amountMinor: p.amount_minor as number, currency: p.currency as string, status: payStatus(p.status) })),
    note: sub.admin_note ?? '',
  };
}

export async function adminListPayments(ctx: Ctx) {
  const rows = (await ctx.db.query(
    `SELECT p.id, p.created_at, p.subscription_id, p.amount_minor, p.currency, p.status, p.kind, a.email, pl.name AS plan_name
       FROM payments p
       JOIN accounts a ON a.id=p.account_id
       LEFT JOIN subscriptions s ON s.id=p.subscription_id
       LEFT JOIN plans pl ON pl.id=s.plan_id
      ORDER BY p.created_at DESC, p.id DESC LIMIT 100`,
  )).rows;
  return rows.map((p) => ({
    id: p.id as string,
    at: new Date(p.created_at).toISOString(),
    subscriptionId: (p.subscription_id as string | null) ?? '',
    email: p.email as string,
    description: `${(p.plan_name as string | null) ?? 'Plan'} · ${p.kind as string}`,
    amountMinor: p.amount_minor as number,
    currency: p.currency as string,
    status: payStatus(p.status),
  }));
}

interface SubRev { id: string; status: string; plan_id: string; created_at: Date; updated_at: Date; locked_price_minor: number | null; billing_interval: string | null; locked_interval_count: number | null; price_currency: string | null }

function covered(grants: { subscription_id: string; granted_at: Date; until: Date | null }[], subId: string, start: Date, end: Date) {
  return grants.some((g) => g.subscription_id === subId && new Date(g.granted_at) < end && (g.until == null || new Date(g.until) > start));
}

export async function adminRevenue(ctx: Ctx) {
  const now = ctx.clock.now();
  const subs = (await ctx.db.query(
    `SELECT id, status, plan_id, created_at, updated_at, locked_price_minor, billing_interval, locked_interval_count, price_currency
       FROM subscriptions WHERE status <> 'pending_payment'`,
  )).rows as SubRev[];
  const grants = (await ctx.db.query(`SELECT subscription_id, granted_at, until FROM admin_grants`)).rows as { subscription_id: string; granted_at: Date; until: Date | null }[];

  const live = (s: SubRev, start: Date, end: Date, current: boolean) => {
    if (new Date(s.created_at) >= end) return false;
    if (!s.locked_price_minor || s.locked_price_minor <= 0) return false;
    if (covered(grants, s.id, start, end)) return false;
    if (current) return s.status === 'active' || s.status === 'past_due';
    if (s.status === 'deleted' || s.status === 'failed') return new Date(s.updated_at) >= start;
    return true;
  };

  const sumCurrency = (start: Date, end: Date, current: boolean) => {
    const by = new Map<string, number>();
    for (const s of subs) {
      if (!live(s, start, end, current)) continue;
      const currency = s.price_currency ?? 'EUR';
      by.set(currency, (by.get(currency) ?? 0) + monthlyMinor(s.locked_price_minor ?? 0, s.billing_interval ?? 'month', s.locked_interval_count ?? 1));
    }
    return by;
  };

  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const currentBy = sumCurrency(monthStart, monthEnd, true);
  let currency = 'EUR';
  let mrrMinor = 0;
  for (const [c, v] of currentBy) if (v > mrrMinor) { currency = c; mrrMinor = v; }
  if (mrrMinor === 0 && currentBy.size === 0) {
    const recent = (await ctx.db.query(`SELECT currency FROM payments WHERE status='succeeded' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    if (recent) currency = recent.currency;
  } else if (currentBy.size) {
    mrrMinor = currentBy.get(currency) ?? 0;
  }

  const mrr6: { month: string; minor: number }[] = [];
  for (let back = 5; back >= 0; back--) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back + 1, 1));
    const current = back === 0;
    const by = sumCurrency(start, end, current);
    mrr6.push({ month: start.toISOString().slice(0, 7), minor: current ? mrrMinor : (by.get(currency) ?? 0) });
  }
  const prev = mrr6[4]?.minor ?? 0;
  const mrrDeltaPct = prev > 0 ? Math.round(((mrrMinor - prev) / prev) * 100) : null;

  const since = new Date(now.getTime() - 30 * DAY);
  const paid = (await ctx.db.query(
    `SELECT count(*)::int AS n, COALESCE(sum(amount_minor),0)::int AS s FROM payments WHERE status='succeeded' AND currency=$1 AND created_at >= $2`,
    [currency, since],
  )).rows[0];
  const failed = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM payments WHERE status='failed' AND created_at >= $1`, [since])).rows[0].n);
  const failedOpen = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE status='past_due'`)).rows[0].n);
  const refunded = Number((await ctx.db.query(
    `SELECT COALESCE(sum(amount_minor),0)::int AS s FROM payments WHERE currency=$1 AND (
        (status='refunded' AND created_at >= $2) OR (refund_handled_at IS NOT NULL AND refund_handled_at >= $2))`,
    [currency, since],
  )).rows[0].s);

  return {
    currency,
    mrrMinor,
    mrrDeltaPct,
    paid30dMinor: Number(paid.s),
    paid30dCount: Number(paid.n),
    failed30d: failed,
    failedOpen,
    refunded30dMinor: refunded,
    mrr6,
  };
}

/**
 * Aktywność klientów: wszystkie żywe subskrypcje (bez limitu, AUD-253), sumy liczy baza. `accounts`, `activeToday` (logowanie w ciągu doby) i `logins7d` to jedno zapytanie
 * zagregowane, a logowania z 30 dni wracają pogrupowane po koncie i dniu UTC (z tego `daily` i `perSubscription`), nie jako wiersze audytu.
 */
export async function adminActivity(ctx: Ctx) {
  const now = ctx.clock.now();
  const from30 = new Date(now.getTime() - 30 * DAY);
  const from7 = new Date(now.getTime() - 7 * DAY);
  const from1 = new Date(now.getTime() - DAY);
  const live = `live AS (SELECT DISTINCT account_id::text AS id FROM subscriptions WHERE status <> 'deleted')`;
  const subs: { id: string; account_id: string }[] = (await ctx.db.query(`SELECT id, account_id FROM subscriptions WHERE status <> 'deleted'`)).rows;
  const totals: { accounts: number; active_today: number; logins7d: number } = (await ctx.db.query(
    `WITH ${live}
     SELECT (SELECT count(*)::int FROM live) AS accounts,
            count(DISTINCT l.actor_id) FILTER (WHERE l.at >= $1)::int AS active_today,
            count(*) FILTER (WHERE l.at >= $2)::int AS logins7d
       FROM audit_log l JOIN live ON live.id = l.actor_id
      WHERE l.action = 'customer.login' AND l.actor_type = 'customer' AND l.at >= $3`,
    [from1, from7, from30],
  )).rows[0];
  const perDay: { actor_id: string; day: string; n: number; last_at: Date }[] = (await ctx.db.query(
    `WITH ${live}
     SELECT l.actor_id, ((l.at AT TIME ZONE 'UTC')::date)::text AS day, count(*)::int AS n, max(l.at) AS last_at
       FROM audit_log l JOIN live ON live.id = l.actor_id
      WHERE l.action = 'customer.login' AND l.actor_type = 'customer' AND l.at >= $1
      GROUP BY l.actor_id, (l.at AT TIME ZONE 'UTC')::date`,
    [from30],
  )).rows;
  const byAccount = new Map<string, { last: Date; days: Map<string, number> }>();
  const activeOnDay = new Map<string, number>(); // konta z logowaniem danego dnia: wiersz grupy to jedno konto w jednym dniu
  for (const r of perDay) {
    const a = byAccount.get(r.actor_id) ?? { last: r.last_at, days: new Map<string, number>() };
    a.days.set(r.day, r.n);
    if (r.last_at > a.last) a.last = r.last_at;
    byAccount.set(r.actor_id, a);
    activeOnDay.set(r.day, (activeOnDay.get(r.day) ?? 0) + 1);
  }
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const keys14: string[] = [];
  for (let i = 13; i >= 0; i--) keys14.push(dayKey(new Date(now.getTime() - i * DAY)));
  const perSubscription: Record<string, { lastSeenAt: string | null; logins7d: number; logins14: number[] }> = {};
  for (const s of subs) {
    const a = byAccount.get(s.account_id);
    const logins14 = keys14.map((k) => a?.days.get(k) ?? 0);
    perSubscription[s.id] = { lastSeenAt: a ? new Date(a.last).toISOString() : null, logins7d: logins14.slice(7).reduce((x, y) => x + y, 0), logins14 };
  }
  const daily: { date: string; active: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const date = dayKey(new Date(now.getTime() - i * DAY));
    daily.push({ date, active: activeOnDay.get(date) ?? 0 });
  }
  const linkOpens7d = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM magic_links WHERE used_at >= $1`, [from7])).rows[0].n);
  const alertsSent7d = Number((await ctx.db.query(
    `SELECT count(*)::int AS n FROM email_outbox WHERE status='sent' AND sent_at >= $1 AND template <> 'magic_link'`,
    [from7],
  )).rows[0].n);
  return { activeToday: totals.active_today, accounts: totals.accounts, logins7d: totals.logins7d, linkOpens7d, alertsSent7d, daily, perSubscription };
}

const LOG_TEXT: Record<string, string> = {
  'customer.login': 'Signed in',
  'admin.login': 'Admin signed in',
  'admin.grant.created': 'Granted access',
  'admin.grant.extended': 'Extended access',
  'admin.grant.revoked': 'Revoked access',
  'admin.seats.updated': 'Changed the beta seat limit',
  'admin.note.updated': 'Updated an admin note',
  'account.country_changed': 'Changed the account country',
  'account.locale_changed': 'Changed the account language and formats',
  'webhook.review_approved': 'Approved a webhook',
  'webhook.review_rejected': 'Rejected a webhook',
  'webhook.retried': 'Processed a failed webhook again',
  'webhook.retry_failed': 'Tried to process a failed webhook again, it failed again',
  'subscription.provider_cancel_failed': 'The payment provider did not take an order (cancel, pause or resume): check it in Stripe',
  'attention_digest.sent': 'Sent the daily mail about payment cases',
  'webhook.review_approve_no_effect': 'Tried to approve a webhook; it still waits for review',
  'payment.refund_marked': 'Marked a payment refunded',
  'subscription.ADMIN_SUSPEND': 'Suspended an account',
  'subscription.ADMIN_RESUME': 'Resumed an account',
  'subscription.GDPR_DELETE_REQUESTED': 'Requested the deletion of a person (GDPR)',
  'admin.plan.updated': 'Changed a plan in the price list',
  'admin.promo.created': 'Created a promo code',
  'admin.promo.enabled': 'Enabled a promo code',
  'admin.promo.disabled': 'Disabled a promo code',
  'instance.api_secret_viewed': 'Viewed the API secret (phone setup)',
  'instance.data_source_changed': 'Changed the data source',
  'alerts.updated': 'Changed notification rules',
  'alerts.telegram_linked': 'Connected Telegram for notifications',
  'alerts.app_edit': 'Allowed or blocked changing alarms in the phone app',
  'alerts.sms_fallback': 'Changed how long the backup SMS waits for the phone',
  'alerts.pairing_code': 'Created a code for a caregiver phone',
  'alerts.caregiver_prefs': 'A caregiver phone changed the language or units of its alarms',
  'customer.app_paired': 'Connected a caregiver phone with a code',
  'school.link_created': 'Created a school (teacher) link',
  'school.link_revoked': 'Turned off the school (teacher) link',
  'share.link_created': 'Created a read-only share link',
  'share.link_revoked': 'Revoked a read-only share link',
  'share.pin_locked': 'A read-only share link was locked after wrong PINs',
  'share.pin_unlocked': 'Unlocked a read-only share link after wrong PINs',
  'shifts.updated': 'Changed the on-call schedule',
};
const SAFE_ACTION = /^[a-z0-9._]{1,80}$/i;

function logText(action: string): string {
  return LOG_TEXT[action] ?? (SAFE_ACTION.test(action) ? action : 'Event');
}

const WHO: Record<string, 'admin' | 'customer' | 'system' | 'billing'> = {
  admin: 'admin', customer: 'customer', system: 'system', provider: 'billing',
};

export async function adminLogs(ctx: Ctx, who: 'all' | 'admin' | 'customer' | 'system' | 'billing') {
  const actor = who === 'all' ? null : who === 'billing' ? 'provider' : who;
  const rows = (await ctx.db.query(
    `SELECT l.id, l.at, l.actor_type, l.action, l.entity_type, l.entity_id,
            ae.email AS account_email, se.email AS sub_email, i.subdomain
       FROM audit_log l
       LEFT JOIN accounts ae ON l.entity_type='account' AND ae.id::text = l.entity_id
       LEFT JOIN subscriptions s ON l.entity_type='subscription' AND s.id::text = l.entity_id
       LEFT JOIN accounts se ON se.id = s.account_id
       LEFT JOIN instances i ON l.entity_type='instance' AND i.id::text = l.entity_id
      WHERE ($1::text IS NULL OR l.actor_type=$1)
      ORDER BY l.at DESC, l.id DESC LIMIT 200`,
    [actor],
  )).rows;
  return rows.map((r) => ({
    id: String(r.id),
    at: new Date(r.at).toISOString(),
    who: WHO[r.actor_type as string] ?? 'system',
    text: logText(r.action as string),
    target: (r.sub_email as string | null) || (r.account_email as string | null) || (r.subdomain as string | null) || (r.entity_id as string | null) || '—',
  }));
}

export async function adminSettings(ctx: Ctx) {
  const limitView = await readAdminLimits(ctx);
  const effective = await effectiveAdminLimits(ctx);
  const roles = await panelRoles(ctx);
  const cap = await capacitySnapshot(ctx);
  const seatSetting = await readSeatsSetting(ctx.db);
  const plans = await plansOf(ctx);
  const trialDays = await trialDaysOf(ctx.db);
  const admins = (await ctx.db.query(`SELECT email FROM accounts WHERE role='admin' AND deleted_at IS NULL ORDER BY created_at, id`)).rows as { email: string }[];
  const a = ctx.config.aaps;
  return {
    // max to techniczna górna granica pola (nie limit sprzętu); memoryBudget to podpowiedź, ile instancji mieści budżet pamięci węzła;
    // frozen = MAX_INSTANCES=0 w konfiguracji (zamrożenie nowych instancji, panel go nie obchodzi); version do kontroli współbieżnej edycji.
    seats: {
      total: cap.total, taken: cap.taken, waitlist: cap.waitlist,
      max: SEATS_TECHNICAL_MAX,
      memoryBudget: memoryBudgetInstances(ctx.config.capacity),
      frozen: seatsFrozen(ctx),
      version: seatSetting.version,
    },
    prices: tierPrices(plans),
    trialDays,
    limits: {
      buildsPerDay: effective.buildsPerDay,
      apkFiles: effective.apkFiles,
      apkStorageMb: effective.apkStorageMb,
      fileDays: effective.fileDays,
      dataAfterSuspendDays: effective.dataAfterSuspendDays,
      bounds: LIMIT_BOUNDS,
      defaults: {
        buildsPerDay: a.buildsPerDay,
        apkFiles: a.filesMax,
        apkStorageMb: a.storageLimitMb,
        fileDays: a.fileDays,
        dataAfterSuspendDays: ctx.config.retentionDays,
      },
      version: limitView.version,
    },
    admins: admins.map((x) => ({ email: x.email, name: x.email.split('@')[0] || x.email, role: roles.get(x.email) ?? 'owner' })),
  };
}

/**
 * Limit miejsc w becie z panelu (`admin_settings.beta_seats`). Tylko właściciel. Wartość 0..SEATS_TECHNICAL_MAX; może przekroczyć wartość startową
 * z konfiguracji (MAX_INSTANCES, budżet pamięci) i może być niższa niż liczba zajętych miejsc: wtedy to sufit tylko dla NOWYCH rejestracji,
 * istniejące instancje nie są ruszane. `version` (opcjonalna) chroni przed nadpisaniem cudzej zmiany: niezgodna = 409 stale_version.
 */
export async function adminUpdateSeats(ctx: Ctx, adminId: string, total: number, version?: number) {
  await assertLimitsWriter(ctx, adminId);
  if (!Number.isInteger(total) || total < 0 || total > SEATS_TECHNICAL_MAX) {
    const code = !Number.isInteger(total) ? 'type' : total < 0 ? 'min' : 'max';
    throw new ProblemError(422, 'validation_failed', 'Seat limit is out of range', {
      ...(code === 'max' ? { max: SEATS_TECHNICAL_MAX } : {}),
      errors: [{ field: 'total', code, message: code === 'type' ? 'Must be an integer' : code === 'min' ? 'Must be at least 0' : `Must be at most ${SEATS_TECHNICAL_MAX}` }],
    });
  }
  const now = ctx.clock.now();
  const before = (await capacitySnapshot(ctx)).total;
  await withTx(ctx.db, async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('admin_settings:beta_seats')::bigint)`);
    const stored = await readSeatsSetting(tx);
    if (version !== undefined && version !== stored.version) {
      throw new ProblemError(409, 'stale_version', 'The seat limit was updated in another session', { version: stored.version });
    }
    const next = stored.version + 1;
    await tx.query(
      `INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
      [BETA_SEATS_KEY, JSON.stringify({ total, version: next }), now, adminId],
    );
    await audit(tx, now, {
      actorType: 'admin', actorId: adminId, action: 'admin.seats.updated', entityType: 'admin_settings', entityId: BETA_SEATS_KEY,
      meta: { from: before, to: total, total, version: next },
    });
  });
  return adminSettings(ctx);
}

const BUCKETS = 48;
const BUCKET_MS = 30 * 60 * 1000;

function seriesOf(samples: { at: Date; cpu_pct: number }[], now: Date): number[] {
  const out: number[] = [];
  for (let i = BUCKETS - 1; i >= 0; i--) {
    const start = now.getTime() - (i + 1) * BUCKET_MS;
    const end = start + BUCKET_MS;
    const xs = samples.filter((s) => {
      const t = new Date(s.at).getTime();
      return t >= start && (i === 0 ? t <= now.getTime() : t < end);
    });
    out.push(xs.length ? Math.round((xs.reduce((a, s) => a + Number(s.cpu_pct), 0) / xs.length) * 10) / 10 : 0);
  }
  return out;
}

export async function adminServers(ctx: Ctx) {
  const now = ctx.clock.now();
  const reading = await readHostMetrics();
  if (reading.cpuPct != null) {
    await ctx.db.query(
      `INSERT INTO host_metric_samples(host_id, at, cpu_pct) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [ctx.config.hostId, now, reading.cpuPct],
    );
    await ctx.db.query(`DELETE FROM host_metric_samples WHERE at < $1`, [new Date(now.getTime() - 2 * DAY)]);
  }
  const hosts = (await ctx.db.query(
    `SELECT host_id, count(*) FILTER (WHERE status <> 'deleted')::int AS instances,
            COALESCE(sum(mem_limit_mb) FILTER (WHERE status IN ('provisioning','running','stopped')),0)::int AS reserved_mb,
            count(*) FILTER (WHERE status='running' AND health_ok = false)::int AS unhealthy
       FROM instances GROUP BY host_id`,
  )).rows as { host_id: string; instances: number; reserved_mb: number; unhealthy: number }[];
  const known = new Map(hosts.map((h) => [h.host_id, h]));
  if (!known.has(ctx.config.hostId)) known.set(ctx.config.hostId, { host_id: ctx.config.hostId, instances: 0, reserved_mb: 0, unhealthy: 0 });

  const from = new Date(now.getTime() - DAY);
  const samples = (await ctx.db.query(
    `SELECT host_id, at, cpu_pct FROM host_metric_samples WHERE at >= $1 ORDER BY at`,
    [from],
  )).rows as { host_id: string; at: Date; cpu_pct: number }[];

  const cfgRam = Math.round((ctx.config.capacity.nodeMemoryMb / 1024) * 10) / 10;
  const diskUsed = reading.diskUsedGb ?? 0;
  const diskTotal = reading.diskTotalGb && reading.diskTotalGb > 0 ? reading.diskTotalGb : Math.max(diskUsed, 0.1);
  const backupBytes = Number((await ctx.db.query(`SELECT COALESCE(sum(size_bytes),0)::bigint AS n FROM backups`)).rows[0].n);
  const apkBytes = Number((await ctx.db.query(`SELECT COALESCE(sum(file_size_bytes),0)::bigint AS n FROM aaps_builds WHERE file_deleted_at IS NULL AND file_size_bytes IS NOT NULL`)).rows[0].n);
  const backupsGb = Math.round((backupBytes / 1024 ** 3) * 10) / 10;
  const apkGb = Math.round((apkBytes / 1024 ** 3) * 10) / 10;
  const freeGb = Math.max(0, Math.round((diskTotal - diskUsed) * 10) / 10);
  const systemGb = Math.max(0, Math.round((diskUsed - backupsGb - apkGb) * 10) / 10);

  // rejestr serwerów (tylko do odczytu): region, status i limit każdego węzła; host spoza rejestru (nie powinno się zdarzyć) dostaje region domyślny
  const registry = await adminRegistry(ctx.db);
  const registered = new Map(registry.map((r) => [r.id, r]));
  const defaultRegion = ((await ctx.db.query('SELECT key FROM regions WHERE is_default')).rows[0]?.key as string | undefined) ?? 'eu-central';

  const nodes = [...known.values()].map((h) => {
    const mine = h.host_id === ctx.config.hostId;
    const entry = registered.get(h.host_id);
    const cpuSeries = seriesOf(samples.filter((s) => s.host_id === h.host_id), now);
    const cpuPct = mine && reading.cpuPct != null ? reading.cpuPct : (cpuSeries[cpuSeries.length - 1] ?? 0);
    const ramTotalGb = mine && reading.ramTotalGb ? reading.ramTotalGb : cfgRam || 0.1;
    const ramUsedGb = mine && reading.ramUsedGb != null ? reading.ramUsedGb : Math.round((h.reserved_mb / 1024) * 10) / 10;
    const hot = cpuPct >= 85 || ramUsedGb / ramTotalGb >= 0.9 || h.unhealthy > 0;
    return {
      id: h.host_id,
      name: hostLabelOf(ctx.config, h.host_id) ?? h.host_id,
      region: entry?.region ?? defaultRegion,
      registryStatus: entry?.status ?? null,
      maxInstances: entry?.maxInstances ?? null,
      spec: `${ramTotalGb} GB RAM`,
      location: (mine && ctx.config.hostLocation) || '—',
      status: (hot ? 'warn' : 'ok') as 'ok' | 'warn' | 'down',
      cpuPct,
      ramUsedGb,
      ramTotalGb,
      diskUsedGb: mine ? diskUsed : 0,
      diskTotalGb: mine ? diskTotal : diskTotal,
      instances: h.instances,
      reqPerMin: 0,
      cpu24h: cpuSeries,
    };
  });
  const cpu24h = nodes[0]!.cpu24h.map((_, i) => Math.round((nodes.reduce((a, n) => a + (n.cpu24h[i] ?? 0), 0) / nodes.length) * 10) / 10);
  return {
    nodes,
    registry,
    cpu24h,
    storage: [
      { key: 'mongo' as const, gb: 0 },
      { key: 'backups' as const, gb: backupsGb },
      { key: 'apk' as const, gb: apkGb },
      { key: 'system' as const, gb: systemGb },
      { key: 'free' as const, gb: freeGb },
    ],
  };
}

function buildProgress(status: string, stage: string, started: Date | null, now: Date, medianMs: number): number {
  if (status === 'done') return 100;
  if (status !== 'building') return 0;
  if (stage === 'sign') return 95;
  if (stage === 'fetch') return 8;
  const el = started ? now.getTime() - new Date(started).getTime() : 0;
  return Math.max(10, Math.min(90, Math.round(10 + (el / Math.max(1, medianMs)) * 80)));
}

export async function adminBuilds(ctx: Ctx) {
  const now = ctx.clock.now();
  const model = await loadQueueModel(ctx);
  const median = await medianBuildMs(ctx, ctx.db);
  const building = model.building;
  let current: {
    subdomain: string; version: string; stage: string; progress: number; cpuPct: number; ramGb: number; ramTotalGb: number; etaMin: number;
  } | null = null;
  if (building) {
    const sub = (await ctx.db.query(`SELECT subdomain FROM instances WHERE subscription_id=$1 AND status <> 'deleted' ORDER BY created_at LIMIT 1`, [building.subscription_id])).rows[0];
    const eta = building.started_at ? Math.max(1, Math.round((new Date(building.started_at).getTime() + median - now.getTime()) / 60_000)) : Math.round(median / 60_000);
    current = {
      subdomain: sub?.subdomain ?? '—',
      version: building.version,
      stage: building.stage,
      progress: buildProgress(building.status, building.stage, building.started_at, now, median),
      cpuPct: 0,
      ramGb: 0,
      ramTotalGb: 0,
      etaMin: Math.max(0, eta),
    };
  }
  const queue = [];
  let pos = building ? 2 : 1;
  for (const b of model.queued) {
    const sub = (await ctx.db.query(
      `SELECT i.subdomain, a.email FROM subscriptions s JOIN accounts a ON a.id=s.account_id
        LEFT JOIN instances i ON i.subscription_id=s.id AND i.status <> 'deleted'
       WHERE s.id=$1 ORDER BY i.created_at LIMIT 1`,
      [b.subscription_id],
    )).rows[0];
    const start = model.etaStart.get(b.id) ?? now;
    queue.push({
      position: pos++,
      subdomain: (sub?.subdomain as string | null) ?? '—',
      email: (sub?.email as string | null) ?? '—',
      version: b.version,
      etaMin: Math.max(0, Math.round((start.getTime() + median - now.getTime()) / 60_000)),
    });
  }
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const statsRow = (await ctx.db.query(
    `SELECT count(*) FILTER (WHERE status='queued')::int AS queued,
            count(*) FILTER (WHERE created_at >= $1 AND status IN ('done','error','building','canceled'))::int AS today,
            count(*) FILTER (WHERE status='error' AND finished_at >= $1)::int AS errors_today
       FROM aaps_builds`,
    [startOfDay],
  )).rows[0];
  const lastErr = (await ctx.db.query(
    `SELECT error_code FROM aaps_builds WHERE status='error' AND error_code IS NOT NULL ORDER BY finished_at DESC NULLS LAST LIMIT 1`,
  )).rows[0];
  const recent = (await ctx.db.query(
    `SELECT b.id, b.created_at, b.version, b.status, b.wait_reason, b.not_before, b.attempts, b.started_at, b.finished_at, b.error_code, b.error_message, b.error_ref, a.email, i.subdomain
       FROM aaps_builds b
       JOIN accounts a ON a.id=b.account_id
       LEFT JOIN LATERAL (
         SELECT subdomain FROM instances WHERE subscription_id=b.subscription_id AND status <> 'deleted' ORDER BY created_at LIMIT 1
       ) i ON true
      ORDER BY b.created_at DESC LIMIT 20`,
  )).rows;
  const done = (await ctx.db.query(
    `SELECT EXTRACT(EPOCH FROM (finished_at - started_at)) AS sec FROM aaps_builds
      WHERE status='done' AND started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 10`,
  )).rows as { sec: string }[];
  const secs = done.map((d) => Number(d.sec)).filter((n) => n > 0).sort((a, b) => a - b);
  const avgMin = secs.length ? Math.round(secs[Math.floor(secs.length / 2)]! / 60) : null;
  const state = !ctx.config.aaps.enabled && !building ? 'off' : building ? 'working' : 'idle';
  return {
    runner: { name: 'aaps-runner', state, current },
    queue,
    stats: {
      queued: Number(statsRow.queued),
      today: Number(statsRow.today),
      avgMin,
      errorsToday: Number(statsRow.errors_today),
      lastError: (lastErr?.error_code as string | undefined) ?? null,
    },
    recent: recent.map((r) => {
      const view = projectBuild(ctx, {
        status: r.status,
        wait_reason: r.wait_reason,
        not_before: new Date(r.not_before),
        attempts: Number(r.attempts ?? 0),
        error_code: r.error_code,
      }, model);
      return {
        id: r.id as string,
        at: new Date(r.created_at).toISOString(),
        subdomain: (r.subdomain as string | null) ?? '—',
        email: r.email as string,
        version: r.version as string,
        ...view,
        durationMin: r.started_at && r.finished_at ? Math.max(0, Math.round((new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 60_000)) : null,
        error: r.status === 'error' ? { code: (r.error_code as string | null) ?? null, message: (r.error_message as string | null) ?? null, ref: (r.error_ref as string | null) ?? null } : null,
      };
    }),
  };
}

/**
 * GET /v1/admin/aaps/builds/:id – szczegóły buildu dla admina: błąd (kod, komunikat, ref, powód techniczny),
 * dziennik etapów (ten sam co klient) i ogon logu hosta (do 60 linii, zamaskowany). Bez klucza i bez plików.
 */
export async function adminBuildDetail(ctx: Ctx, id: string) {
  const r = (await ctx.db.query(
    `SELECT b.id, b.created_at, b.version, b.status, b.stage, b.started_at, b.finished_at, b.attempts, b.source_commit,
            b.error_code, b.error_message, b.error_ref, b.logs, b.admin_diag, a.email, i.subdomain
       FROM aaps_builds b JOIN accounts a ON a.id = b.account_id
       LEFT JOIN LATERAL (SELECT subdomain FROM instances WHERE subscription_id = b.subscription_id AND status <> 'deleted' ORDER BY created_at LIMIT 1) i ON true
      WHERE b.id = $1`,
    [id],
  )).rows[0];
  if (!r) throw new ProblemError(404, 'aaps_build_not_found', 'Build not found');
  const diag = (r.admin_diag ?? null) as { detail?: string; hostTail?: string[] } | null;
  return {
    id: r.id as string,
    at: new Date(r.created_at).toISOString(),
    subdomain: (r.subdomain as string | null) ?? '—',
    email: r.email as string,
    version: r.version as string,
    status: r.status as string,
    stage: (r.stage as string | null) ?? null,
    attempts: Number(r.attempts ?? 0),
    sourceCommit: (r.source_commit as string | null) ?? null,
    startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    error: r.status === 'error' ? { code: (r.error_code as string | null) ?? null, message: (r.error_message as string | null) ?? null, ref: (r.error_ref as string | null) ?? null, detail: diag?.detail ?? null } : null,
    logs: (Array.isArray(r.logs) ? r.logs : []) as { at: string; text: string; level: string }[],
    hostTail: Array.isArray(diag?.hostTail) ? diag!.hostTail! : [],
  };
}
