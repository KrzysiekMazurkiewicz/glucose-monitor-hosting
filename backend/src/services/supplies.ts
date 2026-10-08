import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { DeviceState } from './glucose.js';
import { enqueueEmail } from './outbox.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Sprzęt i zapasy (Konfiguracja › Sprzęt i zapasy).
 * - Stan sprzętu: wiek sensora / wkłucia / zbiornika i baterie – ze skrótu Nightscouta (glucose_snapshots.data.device),
 *   z czasem życia ustawionym przez klienta (np. Dexcom G7 = 10 dni, Libre 3 = 14).
 * - Zapasy w domu: klient podaje stan i dopisuje dostawy; każda nowa wymiana zapisana w Nightscoucie odejmuje sztukę.
 *   „Wystarczy na ok. N dni” = do końca bieżącej sztuki + stan × czas życia.
 * - Przypomnienie: e-mail do właściciela konta N dni przed końcem zapasu (raz – do następnej dostawy lub korekty).
 * Bez porad: liczymy tylko to, co wpisał klient i co zapisał Nightscout.
 */

export const SUPPLY_ITEMS = ['sensor', 'site', 'reservoir'] as const;
export type SupplyItem = (typeof SUPPLY_ITEMS)[number];
const DAY = 86_400_000;
const DEFAULT_LIFE: Record<SupplyItem, number> = { sensor: 10, site: 3, reservoir: 3 };
/** wymiana w Nightscoucie, która zużywa sztukę danej pozycji */
const DEVICE_FIELD: Record<SupplyItem, keyof DeviceState> = { sensor: 'sensorStartedAt', site: 'siteChangedAt', reservoir: 'insulinChangedAt' };
const DEFAULT_REMINDER = { enabled: true, daysBefore: 10 };
const LOG_LIMIT = 12;

export const supplyItemBody = z.object({
  item: z.enum(SUPPLY_ITEMS),
  count: z.number().int().min(0).max(999).nullable(),
  lifeDays: z.number().int().min(1).max(365),
  model: z.string().trim().max(60).nullable().optional(),
}).strict();
export const deliveryBody = z.object({
  sensor: z.number().int().min(1).max(999).optional(),
  site: z.number().int().min(1).max(999).optional(),
  reservoir: z.number().int().min(1).max(999).optional(),
}).strict().refine((b) => SUPPLY_ITEMS.some((k) => b[k] !== undefined), { message: 'At least one item' });
export const reminderBody = z.object({
  enabled: z.boolean(),
  daysBefore: z.number().int().min(1).max(60),
}).strict();

interface InstRow { sub_id: string; instance_id: string; subdomain: string; istatus: string; device: DeviceState | null; fetched_at: Date | null; reminder_on: boolean | null; reminder_days: number | null }
interface SupplyRow { instance_id: string; item: SupplyItem; count: number | null; life_days: number; model: string | null; last_used_at: Date | null; reminded_at: Date | null }
interface LogRow { instance_id: string; item: SupplyItem; delta: number; count_after: number; reason: 'delivery' | 'used' | 'set'; at: Date }

const SELECT = `SELECT s.id AS sub_id, i.id AS instance_id, i.subdomain, i.status AS istatus, g.data->'device' AS device, g.fetched_at,
       st.reminder_on, st.reminder_days
  FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
  LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
  LEFT JOIN instance_supply_settings st ON st.instance_id = i.id`;

const ms = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** pozycja zapasu: kiedy kończy się bieżąca sztuka i na ile wystarczy stan (czysta funkcja – testy jednostkowe) */
export function supplyOutlook(item: SupplyItem, row: Pick<SupplyRow, 'count' | 'life_days' | 'model'> | undefined, device: DeviceState | null, now: number) {
  const lifeDays = row?.life_days ?? DEFAULT_LIFE[item];
  const count = row?.count ?? null;
  const changedAt = device ? ms(device[DEVICE_FIELD[item]]) : null;
  const dueAt = changedAt !== null ? changedAt + lifeDays * DAY : null;
  // bieżąca sztuka po terminie – zapas liczymy od teraz
  const base = dueAt !== null && dueAt > now ? dueAt : now;
  const runsOutAt = count === null ? null : base + count * lifeDays * DAY;
  return {
    item,
    count,
    lifeDays,
    model: row?.model ?? null,
    changedAt,
    dueAt,
    runsOutAt,
    daysLeft: runsOutAt === null ? null : Math.max(0, Math.floor((runsOutAt - now) / DAY)),
  };
}
export type SupplyOutlook = ReturnType<typeof supplyOutlook>;

/** kiedy wyjdzie przypomnienie: najwcześniejszy koniec zapasu minus N dni (null = wyłączone lub nic nie liczymy) */
export function nextReminder(items: SupplyOutlook[], reminder: { enabled: boolean; daysBefore: number }): { at: number; item: SupplyItem } | null {
  if (!reminder.enabled) return null;
  const counted = items.filter((x) => x.runsOutAt !== null).sort((a, b) => a.runsOutAt! - b.runsOutAt!);
  const first = counted[0];
  return first ? { at: first.runsOutAt! - reminder.daysBefore * DAY, item: first.item } : null;
}

function view(r: InstRow, supplies: SupplyRow[], log: LogRow[], now: number) {
  const device = r.device && typeof r.device === 'object' ? r.device : null;
  const items = SUPPLY_ITEMS.map((k) => supplyOutlook(k, supplies.find((s) => s.item === k), device, now));
  const reminder = { enabled: r.reminder_on ?? DEFAULT_REMINDER.enabled, daysBefore: r.reminder_days ?? DEFAULT_REMINDER.daysBefore };
  const next = nextReminder(items, reminder);
  return {
    subscriptionId: r.sub_id,
    instanceId: r.instance_id,
    subdomain: r.subdomain,
    running: r.istatus === 'running',
    device,
    fetchedAt: r.fetched_at,
    items,
    reminder: { ...reminder, nextAt: next ? new Date(next.at) : null, nextItem: next?.item ?? null },
    log: log.map((l) => ({ at: l.at, item: l.item, delta: l.delta, countAfter: l.count_after, reason: l.reason })),
  };
}
export type GearView = ReturnType<typeof view>;

async function instRows(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<InstRow[]> {
  return (await ctx.db.query(
    `${SELECT} WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
       AND ($2::uuid IS NULL OR s.id = $2) ORDER BY s.created_at, s.id`,
    [accountId, subscriptionId ?? null],
  )).rows as InstRow[];
}

async function views(ctx: Ctx, rows: InstRow[]): Promise<GearView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.instance_id);
  const supplies = (await ctx.db.query('SELECT * FROM instance_supplies WHERE instance_id = ANY($1::uuid[])', [ids])).rows as SupplyRow[];
  const log = (await ctx.db.query(
    `SELECT * FROM (SELECT l.*, row_number() OVER (PARTITION BY instance_id ORDER BY at DESC, id DESC) AS n FROM supply_log l WHERE instance_id = ANY($1::uuid[])) x
      WHERE n <= ${LOG_LIMIT} ORDER BY at DESC, id DESC`,
    [ids],
  )).rows as LogRow[];
  const now = ctx.clock.now().getTime();
  return rows.map((r) => view(r, supplies.filter((s) => s.instance_id === r.instance_id), log.filter((l) => l.instance_id === r.instance_id), now));
}

async function one(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<InstRow> {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const r = (await instRows(ctx, accountId, sub.id))[0];
  if (!r) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  return r;
}

async function viewOf(ctx: Ctx, accountId: string, subscriptionId: string) {
  return (await views(ctx, await instRows(ctx, accountId, subscriptionId)))[0]!;
}

/** GET /v1/me/gear – wszystkie osoby konta */
export async function listGear(ctx: Ctx, accountId: string) {
  return { items: await views(ctx, await instRows(ctx, accountId)) };
}

async function writeLog(q: Queryable, instanceId: string, item: SupplyItem, delta: number, countAfter: number, reason: LogRow['reason'], at: Date) {
  await q.query('INSERT INTO supply_log(instance_id, item, delta, count_after, reason, at) VALUES ($1,$2,$3,$4,$5,$6)', [instanceId, item, delta, countAfter, reason, at]);
}

/** PUT /v1/me/gear/item – stan (korekta) i czas życia pozycji; od tej chwili odejmujemy tylko nowsze wymiany */
export async function setSupplyItem(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof supplyItemBody>) {
  const r = await one(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const changedAt = r.device ? ms(r.device[DEVICE_FIELD[b.item]]) : null;
  await withTx(ctx.db, async (tx) => {
    const prev = (await tx.query('SELECT count FROM instance_supplies WHERE instance_id=$1 AND item=$2 FOR UPDATE', [r.instance_id, b.item])).rows[0] as { count: number | null } | undefined;
    const countChanged = (prev?.count ?? null) !== b.count;
    await tx.query(
      `INSERT INTO instance_supplies(instance_id, item, count, life_days, model, last_used_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (instance_id, item) DO UPDATE SET count=EXCLUDED.count, life_days=EXCLUDED.life_days,
         model = CASE WHEN $8 THEN EXCLUDED.model ELSE instance_supplies.model END,
         last_used_at = CASE WHEN $9 THEN EXCLUDED.last_used_at ELSE instance_supplies.last_used_at END,
         reminded_at = CASE WHEN $9 THEN NULL ELSE instance_supplies.reminded_at END,
         updated_at=EXCLUDED.updated_at`,
      [r.instance_id, b.item, b.count, b.lifeDays, b.model ?? null, new Date(Math.max(changedAt ?? 0, now.getTime())), now, b.model !== undefined, countChanged],
    );
    if (countChanged && b.count !== null) await writeLog(tx, r.instance_id, b.item, b.count - (prev?.count ?? 0), b.count, 'set', now);
  });
  return viewOf(ctx, accountId, r.sub_id);
}

/** POST /v1/me/gear/delivery – dostawa dopisana do stanu (pozycja dotąd nieliczona startuje od zera) */
export async function addDelivery(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof deliveryBody>) {
  const r = await one(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    for (const item of SUPPLY_ITEMS) {
      const n = b[item];
      if (!n) continue;
      const changedAt = r.device ? ms(r.device[DEVICE_FIELD[item]]) : null;
      const row = (await tx.query(
        `INSERT INTO instance_supplies(instance_id, item, count, life_days, last_used_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (instance_id, item) DO UPDATE SET count = COALESCE(instance_supplies.count, 0) + $3,
           last_used_at = COALESCE(instance_supplies.last_used_at, EXCLUDED.last_used_at), reminded_at = NULL, updated_at = EXCLUDED.updated_at
         RETURNING count`,
        [r.instance_id, item, n, DEFAULT_LIFE[item], new Date(Math.max(changedAt ?? 0, now.getTime())), now],
      )).rows[0] as { count: number };
      await writeLog(tx, r.instance_id, item, n, row.count, 'delivery', now);
    }
  });
  return viewOf(ctx, accountId, r.sub_id);
}

/** PUT /v1/me/gear/reminder – przypomnienie o końcu zapasu (e-mail do właściciela konta) */
export async function setSupplyReminder(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof reminderBody>) {
  const r = await one(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  await ctx.db.query(
    `INSERT INTO instance_supply_settings(instance_id, reminder_on, reminder_days, updated_at) VALUES ($1,$2,$3,$4)
     ON CONFLICT (instance_id) DO UPDATE SET reminder_on=EXCLUDED.reminder_on, reminder_days=EXCLUDED.reminder_days, updated_at=EXCLUDED.updated_at`,
    [r.instance_id, b.enabled, b.daysBefore, now],
  );
  // inny próg = przypomnienie może wyjść ponownie
  await ctx.db.query('UPDATE instance_supplies SET reminded_at = NULL WHERE instance_id=$1', [r.instance_id]);
  return viewOf(ctx, accountId, r.sub_id);
}

/**
 * Scheduler: (1) nowa wymiana w Nightscoucie (nowszy Sensor Start / Site Change / Insulin Change niż ostatnio odjęty)
 * odejmuje sztukę ze stanu; (2) zapas, który skończy się w ciągu N dni, wysyła jedno przypomnienie e-mailem.
 */
export async function syncSupplies(ctx: Ctx): Promise<{ used: number; reminded: number }> {
  const now = ctx.clock.now();
  const rows = (await ctx.db.query(
    `SELECT s.*, g.data->'device' AS device, i.subdomain, i.account_id, COALESCE(st.reminder_on, true) AS reminder_on, COALESCE(st.reminder_days, $1) AS reminder_days
       FROM instance_supplies s JOIN instances i ON i.id = s.instance_id AND i.status = 'running'
       LEFT JOIN glucose_snapshots g ON g.instance_id = s.instance_id
       LEFT JOIN instance_supply_settings st ON st.instance_id = s.instance_id
      WHERE s.count IS NOT NULL`,
    [DEFAULT_REMINDER.daysBefore],
  )).rows as (SupplyRow & { device: DeviceState | null; subdomain: string; account_id: string; reminder_on: boolean; reminder_days: number })[];
  let used = 0;
  const due = new Map<string, { subdomain: string; accountId: string; items: { item: SupplyItem; count: number; runsOutAt: number }[] }>();
  for (const r of rows) {
    let count = r.count!;
    const changedAt = r.device ? ms(r.device[DEVICE_FIELD[r.item]]) : null;
    if (changedAt !== null && (!r.last_used_at || changedAt > new Date(r.last_used_at).getTime())) {
      const fresh = !!r.last_used_at; // bez punktu odniesienia tylko go zapisujemy
      const next = fresh ? Math.max(0, count - 1) : count;
      const upd = await ctx.db.query(
        `UPDATE instance_supplies SET count=$4, last_used_at=$3, updated_at=$5 WHERE instance_id=$1 AND item=$2 AND last_used_at IS NOT DISTINCT FROM $6 RETURNING count`,
        [r.instance_id, r.item, new Date(changedAt), next, now, r.last_used_at],
      );
      if (upd.rowCount && fresh) {
        used++;
        await writeLog(ctx.db, r.instance_id, r.item, next - count, next, 'used', new Date(changedAt));
        count = next;
      }
    }
    if (!r.reminder_on || r.reminded_at) continue;
    const o = supplyOutlook(r.item, { ...r, count }, r.device, now.getTime());
    if (o.runsOutAt !== null && o.runsOutAt - r.reminder_days * DAY <= now.getTime()) {
      const d = due.get(r.instance_id) ?? { subdomain: r.subdomain, accountId: r.account_id, items: [] };
      d.items.push({ item: r.item, count, runsOutAt: o.runsOutAt });
      due.set(r.instance_id, d);
    }
  }
  let reminded = 0;
  for (const [instanceId, d] of due) {
    const acc = (await ctx.db.query('SELECT email, locale, email_verified_at FROM accounts WHERE id=$1', [d.accountId])).rows[0];
    // niepotwierdzony adres nie dostaje maila z imieniem osoby (AUD-001); przypomnienie zostaje do wysłania po potwierdzeniu
    if (!acc?.email_verified_at) continue;
    const marked = await ctx.db.query('UPDATE instance_supplies SET reminded_at=$3 WHERE instance_id=$1 AND item = ANY($2::text[]) AND reminded_at IS NULL', [instanceId, d.items.map((x) => x.item), now]);
    if (!acc || !marked.rowCount) continue;
    d.items.sort((a, b) => a.runsOutAt - b.runsOutAt);
    await enqueueEmail(ctx.db, now, {
      to: acc.email, template: 'supplies_low',
      payload: { locale: acc.locale, person: d.subdomain, items: d.items.map((x) => ({ item: x.item, count: x.count, runsOutAt: new Date(x.runsOutAt).toISOString() })), link: `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/gear` },
      dedupeKey: `supplies:${instanceId}:${d.items.map((x) => x.item).join(',')}:${now.toISOString().slice(0, 10)}`,
    });
    reminded++;
  }
  return { used, reminded };
}
