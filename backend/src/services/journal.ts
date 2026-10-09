import { z } from 'zod';
import { DEFAULT_BRAND, brandToken } from '../config.js';
import type { Ctx } from '../ctx.js';
import { toDisplay } from '../domain/glucose-units.js';
import { activityResponse, agp, dailyProfiles, dayPart, insights, localClock, mealCards, mealCurve, mealResponse, periodStats, CURVE_STEPS, type ActivityResponse, type DayPart, type MealResponse, type Pt } from './analysis.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import { ARCHIVE_DAYS } from './glucose.js';
import { hasEntitlement } from './plans.js';
import { dailyTherapy } from './therapy.js';

/*
 * Dziennik (wpisy klienta + wpisy z Nightscouta tylko do odczytu, z reakcją cukru na posiłki i ruch), raporty
 * (statystyki okresu, porównanie z poprzednim, AGP, profile dzienne, wnioski, dawki z dziennika, HbA1c) i pytania
 * do lekarza. Wszystko zawężone do account_id z sesji; instancję wybiera `subscriptionId` (jak inne /v1/me/*).
 * Odczyty pochodzą z archiwum `glucose_readings` (90 dni), które uzupełnia orchestrator.
 */

const DAY = 86_400_000;
export const JOURNAL_KINDS = ['meal', 'insulin', 'activity', 'note', 'hba1c'] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

const tag = z.string().trim().toLowerCase().regex(/^[\p{L}\p{N}_-]{1,24}$/u, 'letters, digits, - and _ (max 24)');
const fields = {
  at: z.string().datetime({ offset: true }),
  title: z.string().trim().max(80).nullable().optional(),
  carbs: z.number().min(0).max(500).nullable().optional(),
  insulin: z.number().min(0).max(100).nullable().optional(),
  minutes: z.number().int().min(0).max(1440).nullable().optional(),
  intensity: z.enum(['light', 'moderate', 'hard']).nullable().optional(),
  value: z.number().min(3).max(20).nullable().optional(),
  tags: z.array(tag).max(8).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  /** posiłek z pętli (czas wpisu Nightscouta), który ten wpis opisuje – tylko dla posiłku */
  attachTo: z.string().datetime({ offset: true }).nullable().optional(),
};

/** czego wymaga dany rodzaj wpisu (zod: 422 validation_error z polem) */
function requireForKind(v: { kind?: JournalKind; title?: string | null; carbs?: number | null; insulin?: number | null; minutes?: number | null; value?: number | null; note?: string | null; attachTo?: string | null }, c: z.RefinementCtx) {
  const need = (ok: boolean, path: string, message: string) => {
    if (!ok) c.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  };
  if (v.kind === 'meal') need(!!v.title || v.carbs != null || !!v.attachTo, 'carbs', 'a meal needs a name or carbohydrates');
  if (v.attachTo) need(v.kind === 'meal' || v.kind === undefined, 'attachTo', 'only a meal can describe a meal from the loop');
  if (v.kind === 'insulin') need(v.insulin != null, 'insulin', 'insulin needs a dose');
  if (v.kind === 'activity') need(v.minutes != null || !!v.title, 'minutes', 'activity needs a duration or a name');
  if (v.kind === 'note') need(!!v.note || !!v.title, 'note', 'a note needs text');
  if (v.kind === 'hba1c') need(v.value != null, 'value', 'HbA1c needs a value (%)');
}

export const journalBody = z.object({ kind: z.enum(JOURNAL_KINDS), ...fields }).strict().superRefine(requireForKind);
export const journalPatch = z.object(fields).partial().strict();
export const journalQuery = z.object({
  subscriptionId: z.string().uuid().optional(),
  days: z.coerce.number().int().min(1).max(ARCHIVE_DAYS).default(7),
  kind: z.enum(JOURNAL_KINDS).optional(),
}).strict();
export const mealCardsQuery = z.object({
  subscriptionId: z.string().uuid().optional(),
  days: z.coerce.number().int().min(7).max(ARCHIVE_DAYS).default(90),
}).strict();
export const reportQuery = z.object({
  subscriptionId: z.string().uuid().optional(),
  days: z.coerce.number().int().refine((d) => d === 14 || d === 30 || d === 90, 'days: 14, 30 or 90').default(14),
}).strict();
export const questionBody = z.object({ text: z.string().trim().min(1).max(200) }).strict();
export const questionPatch = z.object({ done: z.boolean() }).strict();

export interface Target {
  subscriptionId: string;
  instanceId: string | null;
  subdomain: string | null;
  units: 'mg/dl' | 'mmol';
  timeZone: string;
  /** zapis dziennika do Nightscouta włączony (domyślnie tak) */
  journalToNs: boolean;
}

/** wybrana instancja konta (brak = najnowsza); obca / nieistniejąca → 404. Używa też services/meds.ts (Leki i pomiary). */
export async function target(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<Target> {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const i = (await ctx.db.query(
    `SELECT i.id, i.subdomain, i.settings, a.timezone, COALESCE(p.journal_to_ns, true) AS journal_to_ns FROM accounts a
       LEFT JOIN instances i ON i.subscription_id=$1 AND i.status <> 'deleted'
       LEFT JOIN instance_prefs p ON p.instance_id = i.id WHERE a.id=$2`,
    [sub.id, accountId],
  )).rows[0];
  const settings = (i?.settings ?? {}) as Record<string, any>;
  const units = settings.instanceSettings?.units ?? settings.units;
  const tz = [settings.timezone, i?.timezone].find((x) => typeof x === 'string' && x && x !== 'UTC') ?? 'Europe/Warsaw';
  return { subscriptionId: sub.id, instanceId: i?.id ?? null, subdomain: i?.subdomain ?? null, units: units === 'mmol' ? 'mmol' : 'mg/dl', timeZone: tz, journalToNs: i?.journal_to_ns !== false };
}

async function readings(ctx: Ctx, instanceId: string | null, from: number, to: number): Promise<Pt[]> {
  if (!instanceId) return [];
  const r = await ctx.db.query(
    `SELECT (extract(epoch FROM at) * 1000)::bigint AS t, mgdl FROM glucose_readings
      WHERE instance_id=$1 AND at >= $2 AND at <= $3 ORDER BY at`,
    [instanceId, new Date(from), new Date(to)],
  );
  return r.rows.map((x) => [Number(x.t), Number(x.mgdl)]);
}

interface EntryRow {
  id: string; at: Date; kind: JournalKind; title: string | null; carbs: string | null; insulin: string | null; minutes: number | null;
  intensity: string | null; value: string | null; tags: string[]; note: string | null; created_at: Date; updated_at: Date;
  subscription_id: string; ns_id: string | null; ns_state: 'none' | 'pending' | 'synced'; ns_synced_at: Date | null; ns_error: string | null; attached_to: Date | null;
}
const num = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));

function entryOut(r: EntryRow) {
  return {
    id: r.id, source: 'own' as const, editable: true, at: r.at.toISOString(), kind: r.kind, title: r.title, carbs: num(r.carbs), insulin: num(r.insulin),
    minutes: r.minutes, intensity: r.intensity, value: num(r.value), tags: r.tags ?? [], note: r.note,
    attachedTo: r.attached_to ? r.attached_to.toISOString() : null,
    /** zapis w Nightscoucie: none (wyłączony), pending (w kolejce; `error` = ostatnia nieudana próba), synced */
    nightscout: { state: r.ns_state ?? 'none', syncedAt: r.ns_synced_at ? r.ns_synced_at.toISOString() : null, error: r.ns_state === 'pending' ? r.ns_error ?? null : null },
  };
}

export interface JournalItem {
  id: string;
  source: 'own' | 'nightscout';
  editable: boolean;
  at: string;
  kind: JournalKind;
  title: string | null;
  carbs: number | null;
  insulin: number | null;
  minutes: number | null;
  intensity: string | null;
  value: number | null;
  tags: string[];
  note: string | null;
  response?: { meal?: MealResponse | null; activity?: ActivityResponse | null };
  attachedTo?: string | null;
  /** posiłek z pętli opisany wpisem klienta: id tego wpisu (edycja opisu) */
  annotationId?: string;
  nightscout?: { state: 'none' | 'pending' | 'synced'; syncedAt: string | null; error: string | null };
}

/** `nightscout` = false: same własne wpisy (opis posiłku z pętli zostaje własnym wpisem posiłku) */
async function itemsFor(ctx: Ctx, t: Target, accountId: string, from: number, to: number, nightscout = true): Promise<JournalItem[]> {
  const own = (await ctx.db.query(
    `SELECT * FROM journal_entries WHERE account_id=$1 AND subscription_id=$2 AND at >= $3 AND at <= $4 ORDER BY at DESC`,
    [accountId, t.subscriptionId, new Date(from), new Date(to)],
  )).rows as EntryRow[];
  const ns = t.instanceId && nightscout
    ? (await ctx.db.query(`SELECT at, kind, carbs, insulin, minutes, text FROM ns_treatments WHERE instance_id=$1 AND at >= $2 AND at <= $3 ORDER BY at DESC`, [t.instanceId, new Date(from), new Date(to)])).rows
    : [];
  const nsItems: JournalItem[] = ns.map((r) => ({
      id: `ns:${r.kind}:${(r.at as Date).getTime()}`, source: 'nightscout' as const, editable: false, at: (r.at as Date).toISOString(), kind: r.kind as JournalKind,
      title: null, carbs: num(r.carbs), insulin: num(r.insulin), minutes: r.minutes as number | null, intensity: null, value: null, tags: [], note: (r.text as string | null) ?? null,
  }));
  // opis posiłku z pętli: nazwa, tagi i notatka przechodzą na wpis z Nightscouta (węglowodany liczą się raz – z pętli)
  const mine: JournalItem[] = [];
  for (const o of own.map(entryOut)) {
    const target = o.attachedTo ? nsItems.find((x) => x.kind === 'meal' && Math.abs(Date.parse(x.at) - Date.parse(o.attachedTo!)) < 1000) : undefined;
    if (target) Object.assign(target, { title: o.title, tags: o.tags, note: o.note ?? target.note, annotationId: o.id, nightscout: o.nightscout });
    else mine.push(o);
  }
  return [...mine, ...nsItems].sort((a, b) => b.at.localeCompare(a.at));
}

/** reakcja cukru na posiłki i ruch – liczona z archiwum odczytów */
function withResponses(items: JournalItem[], pts: Pt[], now: number): JournalItem[] {
  return items.map((it) => {
    const at = Date.parse(it.at);
    if (it.kind === 'meal') return { ...it, response: { meal: mealResponse(pts, at, now) } };
    if (it.kind === 'activity') return { ...it, response: { activity: activityResponse(pts, at, it.minutes ?? 30, now) } };
    return it;
  });
}

const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** podsumowanie dziennika w okresie: dawki na dzień, reakcja na posiłki (pory dnia, tagi), największe skoki */
function summarize(items: JournalItem[], days: number, timeZone: string) {
  const clock = localClock(timeZone);
  const meals = items.filter((i) => i.kind === 'meal');
  const done = meals.filter((m) => m.response?.meal?.complete);
  const rises = done.map((m) => m.response!.meal!.rise);
  const parts: Record<DayPart, number[]> = { breakfast: [], lunch: [], dinner: [], night: [] };
  for (const m of done) parts[dayPart(clock(Date.parse(m.at)).hour)].push(m.response!.meal!.rise);
  const tags = new Map<string, { count: number; rises: number[] }>();
  for (const it of items) {
    for (const tg of it.tags) {
      const e = tags.get(tg) ?? { count: 0, rises: [] };
      e.count += 1;
      if (it.response?.meal?.complete) e.rises.push(it.response.meal.rise);
      tags.set(tg, e);
    }
  }
  const acts = items.filter((i) => i.kind === 'activity');
  return {
    days,
    counts: Object.fromEntries(JOURNAL_KINDS.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<JournalKind, number>,
    carbsPerDay: round1(sum(meals.map((m) => m.carbs)) / days),
    insulinPerDay: round1(sum(items.filter((i) => i.kind === 'insulin').map((m) => m.insulin)) / days),
    activityMinutesPerDay: Math.round(sum(acts.map((a) => a.minutes)) / days),
    meals: {
      analysed: done.length,
      avgRise: avg(rises),
      avgPeakAfterMin: avg(done.map((m) => m.response!.meal!.peakAfterMin)),
      /** % posiłków ze szczytem > 180 mg/dL */
      highPeakPct: done.length ? Math.round((done.filter((m) => m.response!.meal!.peak > 180).length / done.length) * 100) : null,
      byPart: (Object.keys(parts) as DayPart[]).map((p) => ({ part: p, count: parts[p].length, avgRise: avg(parts[p]) })),
    },
    activity: {
      analysed: acts.filter((a) => a.response?.activity?.complete).length,
      avgDrop: avg(acts.filter((a) => a.response?.activity?.complete).map((a) => a.response!.activity!.drop)),
      wentLow: acts.filter((a) => a.response?.activity?.wentLow).length,
    },
    tags: [...tags].map(([t, e]) => ({ tag: t, count: e.count, avgRise: avg(e.rises) })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, 12),
    topRises: done
      .slice()
      .sort((a, b) => b.response!.meal!.rise - a.response!.meal!.rise)
      .slice(0, 3)
      .map((m) => ({ id: m.id, at: m.at, title: m.title, carbs: m.carbs, rise: m.response!.meal!.rise, peak: m.response!.meal!.peak })),
  };
}

// ------------------------------------------------------------------------------------------------ dziennik
/**
 * Osoba bez ekranu Dziennika (`screen_journal`) widzi swoje wpisy tylko do odczytu, żeby wybrać wpis do usunięcia (decyzja właściciela 9.10.2026):
 * same własne wpisy, bez wpisów z Nightscouta i bez reakcji cukru – to płatna część ekranu, którą pętla uzupełnia sama.
 */
export async function listJournal(ctx: Ctx, accountId: string, q: z.infer<typeof journalQuery>) {
  const t = await target(ctx, accountId, q.subscriptionId);
  const now = ctx.clock.now().getTime();
  const from = now - q.days * DAY;
  const full = await hasEntitlement(ctx.db, t.subscriptionId, 'screen_journal', ctx.clock.now());
  const all = await itemsFor(ctx, t, accountId, from, now + DAY, full);
  const analysed = full ? withResponses(all, await readings(ctx, t.instanceId, from - DAY, now), now) : all;
  const allTags = (await ctx.db.query(
    `SELECT tg, count(*)::int AS n FROM journal_entries, unnest(tags) AS tg WHERE account_id=$1 AND subscription_id=$2 GROUP BY tg ORDER BY n DESC, tg LIMIT 30`,
    [accountId, t.subscriptionId],
  )).rows.map((r) => r.tg as string);
  return {
    subscriptionId: t.subscriptionId, subdomain: t.subdomain, units: t.units, timeZone: t.timeZone,
    from: new Date(from).toISOString(), to: new Date(now).toISOString(),
    items: q.kind ? analysed.filter((i) => i.kind === q.kind) : analysed,
    summary: summarize(analysed, q.days, t.timeZone),
    tags: allTags,
  };
}

/** GET /v1/me/meal-cards – posiłki z dziennika zgrupowane po nazwie: średni wzrost, szczyt, powrót, krzywa (Karty posiłków) */
export async function listMealCards(ctx: Ctx, accountId: string, q: z.infer<typeof mealCardsQuery>) {
  const t = await target(ctx, accountId, q.subscriptionId);
  const now = ctx.clock.now().getTime();
  const from = now - q.days * DAY;
  const items = (await itemsFor(ctx, t, accountId, from, now)).filter((i) => i.kind === 'meal');
  const pts = await readings(ctx, t.instanceId, from - DAY, now);
  const clock = localClock(t.timeZone);
  const { cards, untitled } = mealCards(items.map((m) => {
    const at = Date.parse(m.at);
    const response = mealResponse(pts, at, now);
    return { id: m.id, at, title: m.title, carbs: m.carbs, part: dayPart(clock(at).hour), response, curve: response ? mealCurve(pts, at, response.before) : null };
  }));
  return {
    subscriptionId: t.subscriptionId, subdomain: t.subdomain, units: t.units, timeZone: t.timeZone,
    from: new Date(from).toISOString(), to: new Date(now).toISOString(), days: q.days,
    curveSteps: CURVE_STEPS, cards, untitled,
  };
}

function assertAtInRange(ctx: Ctx, at: string) {
  const t = Date.parse(at);
  const now = ctx.clock.now().getTime();
  if (t > now + DAY || t < now - 366 * DAY) throw new ProblemError(422, 'journal_at_out_of_range', 'The entry time must be within the last year and not more than a day ahead');
}

/** posiłek z pętli do opisania: musi być w archiwum tej instancji i nie mieć jeszcze opisu */
async function assertAttachTarget(ctx: Ctx, t: Target, accountId: string, at: string, exceptId?: string) {
  const hit = t.instanceId
    ? (await ctx.db.query(`SELECT 1 FROM ns_treatments WHERE instance_id=$1 AND kind='meal' AND at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`, [t.instanceId, at])).rowCount
    : 0;
  if (!hit) throw new ProblemError(422, 'attach_target_not_found', 'There is no meal from the loop at this time');
  const taken = (await ctx.db.query(
    `SELECT 1 FROM journal_entries WHERE account_id=$1 AND subscription_id=$2 AND attached_to BETWEEN $3::timestamptz - interval '1 second' AND $3::timestamptz + interval '1 second' AND id <> COALESCE($4::uuid, '00000000-0000-0000-0000-000000000000')`,
    [accountId, t.subscriptionId, at, exceptId ?? null],
  )).rowCount;
  if (taken) throw new ProblemError(409, 'meal_already_described', 'This meal from the loop already has a description');
}

export async function createEntry(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof journalBody>) {
  const t = await target(ctx, accountId, subscriptionId);
  assertAtInRange(ctx, b.at);
  if (b.attachTo) await assertAttachTarget(ctx, t, accountId, b.attachTo);
  const now = ctx.clock.now();
  const attached = b.attachTo ?? null;
  const r = await ctx.db.query(
    `INSERT INTO journal_entries(account_id, subscription_id, at, kind, title, carbs, insulin, minutes, intensity, value, tags, note, created_at, updated_at, attached_to, ns_state)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$15) RETURNING *`,
    [
      accountId, t.subscriptionId, attached ?? b.at, b.kind, b.title || null, attached ? null : b.carbs ?? null, b.insulin ?? null, b.minutes ?? null, b.intensity ?? null, b.value ?? null,
      dedupe(b.tags ?? []), b.note || null, now, attached, t.journalToNs && t.instanceId ? 'pending' : 'none',
    ],
  );
  return { status: 201, body: entryOut(r.rows[0] as EntryRow) };
}

const dedupe = (xs: string[]) => [...new Set(xs)];

async function ownEntry(ctx: Ctx, accountId: string, id: string): Promise<EntryRow> {
  if (!z.string().uuid().safeParse(id).success) throw new ProblemError(404, 'journal_entry_not_found', 'No such journal entry');
  const r = (await ctx.db.query('SELECT * FROM journal_entries WHERE id=$1 AND account_id=$2', [id, accountId])).rows[0] as EntryRow | undefined;
  if (!r) throw new ProblemError(404, 'journal_entry_not_found', 'No such journal entry');
  return r;
}

export async function updateEntry(ctx: Ctx, accountId: string, id: string, p: z.infer<typeof journalPatch>) {
  const row = await ownEntry(ctx, accountId, id);
  const cur = entryOut(row);
  const next = { ...cur, ...p, tags: p.tags ? dedupe(p.tags) : cur.tags };
  const attached = p.attachTo !== undefined ? p.attachTo : cur.attachedTo;
  const check = journalBody.safeParse({ kind: next.kind, at: next.at, title: next.title, carbs: next.carbs, insulin: next.insulin, minutes: next.minutes, intensity: next.intensity, value: next.value, tags: next.tags, note: next.note, attachTo: attached });
  if (!check.success) throw check.error;
  if (p.at) assertAtInRange(ctx, p.at);
  const t = await target(ctx, accountId, row.subscription_id);
  if (attached && attached !== cur.attachedTo) await assertAttachTarget(ctx, t, accountId, attached, id);
  const state = t.journalToNs || row.ns_id ? 'pending' : 'none';
  const r = await ctx.db.query(
    `UPDATE journal_entries SET at=$3, title=$4, carbs=$5, insulin=$6, minutes=$7, intensity=$8, value=$9, tags=$10, note=$11, updated_at=$12, attached_to=$13, ns_state=$14, ns_attempts=0
      WHERE id=$1 AND account_id=$2 RETURNING *`,
    [id, accountId, attached ?? next.at, next.title || null, attached ? null : next.carbs, next.insulin, next.minutes, next.intensity, next.value, next.tags, next.note || null, ctx.clock.now(), attached, state],
  );
  return entryOut(r.rows[0] as EntryRow);
}

export async function deleteEntry(ctx: Ctx, accountId: string, id: string) {
  const row = await ownEntry(ctx, accountId, id);
  // zapisany już w Nightscoucie – orchestrator go stamtąd usunie
  if (row.ns_id) {
    await ctx.db.query(
      `INSERT INTO ns_deletions(instance_id, ns_id, created_at)
       SELECT i.id, $2, $3 FROM instances i WHERE i.subscription_id=$1 AND i.status <> 'deleted' LIMIT 1`,
      [row.subscription_id, row.ns_id, ctx.clock.now()],
    );
  }
  await ctx.db.query('DELETE FROM journal_entries WHERE id=$1 AND account_id=$2', [id, accountId]);
}

// ------------------------------------------------------------------------------------------------ raporty
export async function getReport(ctx: Ctx, accountId: string, q: z.infer<typeof reportQuery>) {
  const t = await target(ctx, accountId, q.subscriptionId);
  const now = ctx.clock.now().getTime();
  const from = now - q.days * DAY;
  // poprzedni okres tej samej długości – w archiwum (90 dni) mieści się dla 14 i 30 dni
  const prevFrom = q.days * 2 <= ARCHIVE_DAYS ? from - q.days * DAY : null;
  const pts = await readings(ctx, t.instanceId, prevFrom ?? from, now);
  const cur = periodStats(pts, from, now, t.timeZone);
  const prevPts = prevFrom !== null ? pts.filter(([x]) => x < from) : [];
  const prev = prevFrom !== null && prevPts.length ? periodStats(prevPts, prevFrom, from, t.timeZone) : null;
  const curPts = pts.filter(([x]) => x >= from);
  const profile = agp(curPts, t.timeZone);
  const items = withResponses(await itemsFor(ctx, t, accountId, from, now), curPts, now);
  const clock = localClock(t.timeZone);
  const meals = items
    .filter((i) => i.kind === 'meal' && i.response?.meal?.complete)
    .map((m) => ({ part: dayPart(clock(Date.parse(m.at)).hour), rise: m.response!.meal!.rise }));
  const hba1c = (await ctx.db.query(
    `SELECT value, at FROM journal_entries WHERE account_id=$1 AND subscription_id=$2 AND kind='hba1c' ORDER BY at DESC LIMIT 1`,
    [accountId, t.subscriptionId],
  )).rows[0];
  const first = t.instanceId ? (await ctx.db.query('SELECT min(at) AS at FROM glucose_readings WHERE instance_id=$1', [t.instanceId])).rows[0]?.at as Date | null : null;
  // baza i dzienna dawka (TDD): z profilu i baz tymczasowych pętli, gdy osoba pobiera terapię
  const th = t.instanceId
    ? (await ctx.db.query(`SELECT g.profile, COALESCE(p.read_therapy, true) AS read_therapy FROM instances i LEFT JOIN glucose_snapshots g ON g.instance_id=i.id LEFT JOIN instance_prefs p ON p.instance_id=i.id WHERE i.id=$1`, [t.instanceId])).rows[0]
    : null;
  const basal = th?.read_therapy && th.profile
    ? (await dailyTherapy(ctx, { instanceId: t.instanceId!, subscriptionId: t.subscriptionId, accountId, profile: th.profile, from, to: now, timeZone: t.timeZone })).avg
    : null;
  return {
    subscriptionId: t.subscriptionId, subdomain: t.subdomain, units: t.units, timeZone: t.timeZone,
    days: q.days, from: new Date(from).toISOString(), to: new Date(now).toISOString(),
    dataSince: first ? first.toISOString() : null,
    stats: cur,
    previous: prev,
    agp: profile,
    daily: dailyProfiles(curPts, now, Math.min(q.days, 14), t.timeZone),
    therapy: {
      carbsPerDay: round1(sum(items.filter((i) => i.kind === 'meal').map((i) => i.carbs)) / q.days),
      insulinPerDay: round1(sum(items.filter((i) => i.kind === 'insulin').map((i) => i.insulin)) / q.days),
      activityMinutesPerDay: Math.round(sum(items.filter((i) => i.kind === 'activity').map((i) => i.minutes)) / q.days),
      /** baza z profilu i baz tymczasowych pętli; null bez profilu lub bez baz tymczasowych (np. peny) */
      basalPerDay: basal?.basal ?? null,
      tddPerDay: basal?.tdd ?? null,
      mealsAnalysed: meals.length,
      avgMealRise: avg(meals.map((m) => m.rise)),
    },
    hba1c: hba1c ? { value: Number(hba1c.value), at: (hba1c.at as Date).toISOString() } : null,
    insights: insights({ cur, prev, agp: profile, pts: curPts, timeZone: t.timeZone, meals }),
    questions: await listQuestions(ctx, accountId, t.subscriptionId),
  };
}

export const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // formuły arkusza (=, +, -, @) zaczynamy apostrofem – CSV otwierany w Excelu nie wykona treści wpisu
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV okresu: odczyty i wpisy dziennika (czas UTC i lokalny) */
export async function exportCsv(ctx: Ctx, accountId: string, q: z.infer<typeof reportQuery>): Promise<{ filename: string; body: string }> {
  const t = await target(ctx, accountId, q.subscriptionId);
  const now = ctx.clock.now().getTime();
  const from = now - q.days * DAY;
  const pts = await readings(ctx, t.instanceId, from, now);
  const items = await itemsFor(ctx, t, accountId, from, now);
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: t.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const rows: (string | number | null)[][] = [
    ...pts.map(([at, v]) => [new Date(at).toISOString(), local.format(at), 'glucose', v, toDisplay(v, 'mmol'), null, null, null, null, null, null, null]),
    ...items.map((i) => [i.at, local.format(Date.parse(i.at)), i.kind, null, null, i.carbs, i.insulin, i.minutes, i.value, i.title, i.tags.join(' '), i.source === 'nightscout' ? `[Nightscout] ${i.note ?? ''}`.trim() : i.note]),
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const head = ['time_utc', `time_local (${t.timeZone})`, 'type', 'glucose_mgdl', 'glucose_mmol', 'carbs_g', 'insulin_u', 'minutes', 'hba1c_pct', 'title', 'tags', 'note'];
  const body = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const day = new Date(now).toISOString().slice(0, 10);
  return { filename: `${brandToken(DEFAULT_BRAND)}-${t.subdomain ?? 'export'}-${q.days}d-${day}.csv`, body };
}

// ------------------------------------------------------------------------------------------------ pytania do lekarza
/**
 * GET /v1/me/visit-questions – same pytania osoby, bez reszty Raportów: osoba bez `screen_reports` widzi je tylko do odczytu i usuwa wybrane
 * (decyzja właściciela 9.10.2026). Ta sama lista co `questions` w GET /v1/me/reports.
 */
export async function listVisitQuestions(ctx: Ctx, accountId: string, subscriptionId?: string) {
  const t = await target(ctx, accountId, subscriptionId);
  return { subscriptionId: t.subscriptionId, items: await listQuestions(ctx, accountId, t.subscriptionId) };
}

async function listQuestions(ctx: Ctx, accountId: string, subscriptionId: string) {
  const r = await ctx.db.query(
    `SELECT id, text, done_at, created_at FROM visit_questions WHERE account_id=$1 AND subscription_id=$2
      ORDER BY (done_at IS NOT NULL), created_at LIMIT 50`,
    [accountId, subscriptionId],
  );
  return r.rows.map((x) => ({ id: x.id as string, text: x.text as string, done: !!x.done_at, createdAt: (x.created_at as Date).toISOString() }));
}

export async function addQuestion(ctx: Ctx, accountId: string, subscriptionId: string | undefined, text: string) {
  const t = await target(ctx, accountId, subscriptionId);
  const open = Number((await ctx.db.query('SELECT count(*)::int AS n FROM visit_questions WHERE subscription_id=$1 AND done_at IS NULL', [t.subscriptionId])).rows[0].n);
  if (open >= 30) throw new ProblemError(409, 'too_many_questions', 'At most 30 open questions per person');
  const r = await ctx.db.query(
    'INSERT INTO visit_questions(account_id, subscription_id, text, created_at) VALUES ($1,$2,$3,$4) RETURNING id, text, done_at, created_at',
    [accountId, t.subscriptionId, text, ctx.clock.now()],
  );
  const x = r.rows[0];
  return { id: x.id as string, text: x.text as string, done: false, createdAt: (x.created_at as Date).toISOString() };
}

async function ownQuestion(ctx: Ctx, accountId: string, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new ProblemError(404, 'question_not_found', 'No such question');
  const r = (await ctx.db.query('SELECT id FROM visit_questions WHERE id=$1 AND account_id=$2', [id, accountId])).rows[0];
  if (!r) throw new ProblemError(404, 'question_not_found', 'No such question');
}

export async function setQuestionDone(ctx: Ctx, accountId: string, id: string, done: boolean) {
  await ownQuestion(ctx, accountId, id);
  const r = await ctx.db.query('UPDATE visit_questions SET done_at=$3 WHERE id=$1 AND account_id=$2 RETURNING id, text, done_at, created_at', [id, accountId, done ? ctx.clock.now() : null]);
  const x = r.rows[0];
  return { id: x.id as string, text: x.text as string, done: !!x.done_at, createdAt: (x.created_at as Date).toISOString() };
}

export async function deleteQuestion(ctx: Ctx, accountId: string, id: string) {
  await ownQuestion(ctx, accountId, id);
  await ctx.db.query('DELETE FROM visit_questions WHERE id=$1 AND account_id=$2', [id, accountId]);
}
