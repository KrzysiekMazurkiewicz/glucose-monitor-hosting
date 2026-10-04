import { z } from 'zod';
import { DEFAULT_BRAND } from '../config.js';
import type { Ctx } from '../ctx.js';
import { basalByDay, localClock } from './analysis.js';
import { audit } from './audit.js';
import { findLiveSub } from './customer.js';
import { ProblemError } from './errors.js';
import type { GlucoseSnapshot, TherapyProfile } from './glucose.js';
import { LOOP_BLOCK_MS, valuesAllowed } from './ns-sync.js';

/*
 * Ustawienia osoby (dziennik w Nightscoucie, wartości węglowodanów / insuliny, pobieranie terapii) i widok terapii:
 * profil z Nightscouta (bazy, przeliczniki, wrażliwość, cele, DIA), stan pętli oraz dawki dzienne – bolusy i
 * węglowodany z Nightscouta i dziennika, baza z profilu i baz tymczasowych pętli. Wszystko zawężone do konta z sesji.
 */

const DAY = 86_400_000;

export const prefsBody = z.object({
  journalToNightscout: z.boolean().optional(),
  valuesToNightscout: z.boolean().optional(),
  /** świadome potwierdzenie przy włączaniu zapisu wartości */
  confirmValues: z.literal(true).optional(),
  readTherapy: z.boolean().optional(),
}).strict();

export const therapyQuery = z.object({
  subscriptionId: z.string().uuid().optional(),
  days: z.coerce.number().int().min(1).max(30).default(14),
}).strict();

const block = (max: number, min = 0) => z.object({
  /** minuta doby, co 30 min */
  min: z.number().int().min(0).max(1410).refine((v) => v % 30 === 0, 'every 30 minutes'),
  value: z.number().min(min).max(max),
}).strict();

function timeline<T extends { min: number }>(list: T[], ctx: z.RefinementCtx, path: string) {
  if (list[0]?.min !== 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path, 0, 'min'], message: 'the first block starts at 00:00' });
  list.forEach((b, i) => {
    if (i && b.min <= list[i - 1]!.min) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path, i, 'min'], message: 'blocks in ascending order' });
  });
}

/** profil edytowany w panelu: bazy (j/h), przelicznik (g / 1 j), wrażliwość i cele w mg/dL, DIA (h) */
export const profileBody = z.object({
  name: z.string().trim().min(1).max(40).default(DEFAULT_BRAND),
  dia: z.number().min(2).max(10),
  basal: z.array(block(15)).min(1).max(48),
  carbRatio: z.array(block(150, 1)).min(1).max(48),
  sens: z.array(block(600, 5)).min(1).max(48),
  targets: z.array(z.object({ min: block(1).shape.min, low: z.number().min(60).max(270), high: z.number().min(60).max(270) }).strict()).min(1).max(48),
  /** świadome potwierdzenie przy pętli: profil trafia do Nightscouta, pętla używa go dopiero po aktywacji w swojej aplikacji */
  confirmLoop: z.literal(true).optional(),
}).strict().superRefine((b, ctx) => {
  timeline(b.basal, ctx, 'basal');
  timeline(b.carbRatio, ctx, 'carbRatio');
  timeline(b.sens, ctx, 'sens');
  timeline(b.targets, ctx, 'targets');
  b.targets.forEach((t, i) => {
    if (t.low > t.high) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['targets', i, 'high'], message: 'the upper target is below the lower one' });
  });
});

interface PersonRow {
  sub_id: string; instance_id: string; settings: Record<string, any>; account_tz: string | null;
  journal_to_ns: boolean; ns_values: boolean; ns_values_confirmed_at: Date | null; read_therapy: boolean;
  loop_seen_at: Date | null; profile: TherapyProfile | null; profile_at: Date | null; data: GlucoseSnapshot | null;
  w_profile: TherapyProfile | null; w_state: 'pending' | 'synced' | null; w_error: string | null; w_requested_at: Date | null; w_synced_at: Date | null;
}

async function person(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow> {
  const sub = await findLiveSub(ctx.db, accountId, subscriptionId);
  if (!sub) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
  const r = (await ctx.db.query(
    `SELECT $1::uuid AS sub_id, i.id AS instance_id, i.settings, a.timezone AS account_tz,
            COALESCE(p.journal_to_ns, true) AS journal_to_ns, COALESCE(p.ns_values, false) AS ns_values, p.ns_values_confirmed_at,
            COALESCE(p.read_therapy, true) AS read_therapy, g.loop_seen_at, g.profile, g.profile_at, g.data,
            w.profile AS w_profile, w.state AS w_state, w.error AS w_error, w.requested_at AS w_requested_at, w.synced_at AS w_synced_at
       FROM instances i JOIN accounts a ON a.id = $2
       LEFT JOIN instance_prefs p ON p.instance_id = i.id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
       LEFT JOIN ns_profile_writes w ON w.instance_id = i.id
      WHERE i.subscription_id = $1 AND i.status <> 'deleted' LIMIT 1`,
    [sub.id, accountId],
  )).rows[0] as PersonRow | undefined;
  if (!r) throw new ProblemError(404, 'instance_not_found', 'No Nightscout instance for this subscription');
  return r;
}

const tzOf = (p: PersonRow) => [p.settings?.timezone, p.account_tz].find((x) => typeof x === 'string' && x && x !== 'UTC') ?? 'Europe/Warsaw';
const unitsOf = (p: PersonRow): 'mg/dl' | 'mmol' => ((p.settings?.instanceSettings?.units ?? p.settings?.units) === 'mmol' ? 'mmol' : 'mg/dl');

async function prefsView(ctx: Ctx, p: PersonRow) {
  const now = ctx.clock.now().getTime();
  const loopRecent = !!p.loop_seen_at && now - p.loop_seen_at.getTime() < LOOP_BLOCK_MS;
  const sync = (await ctx.db.query(
    `SELECT count(*) FILTER (WHERE ns_state='pending')::int AS pending, count(*) FILTER (WHERE ns_state='pending' AND ns_error IS NOT NULL)::int AS failing,
            max(ns_synced_at) AS last FROM journal_entries WHERE subscription_id=$1`,
    [p.sub_id],
  )).rows[0];
  return {
    subscriptionId: p.sub_id,
    journalToNightscout: p.journal_to_ns,
    valuesToNightscout: p.ns_values,
    /** wartości faktycznie zapisywane (włączone, potwierdzone, bez pętli) */
    valuesActive: valuesAllowed(p, now),
    valuesConfirmedAt: p.ns_values_confirmed_at ? p.ns_values_confirmed_at.toISOString() : null,
    readTherapy: p.read_therapy,
    loop: { detected: loopRecent, app: loopRecent ? p.data?.loop?.app ?? null : null, lastSeenAt: p.loop_seen_at ? p.loop_seen_at.toISOString() : null },
    sync: { pending: Number(sync.pending), failing: Number(sync.failing), lastSyncedAt: sync.last ? (sync.last as Date).toISOString() : null },
  };
}

export async function getPrefs(ctx: Ctx, accountId: string, subscriptionId?: string) {
  return prefsView(ctx, await person(ctx, accountId, subscriptionId));
}

export async function updatePrefs(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof prefsBody>) {
  const p = await person(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  if (b.valuesToNightscout === true && !p.ns_values) {
    if (b.confirmValues !== true) throw new ProblemError(422, 'confirmation_required', 'Saving carbs and insulin as values needs an explicit confirmation');
    if (p.loop_seen_at && now.getTime() - p.loop_seen_at.getTime() < LOOP_BLOCK_MS) {
      throw new ProblemError(409, 'loop_detected', 'This person uses a closed loop – enter carbs and insulin in the loop app');
    }
  }
  const next = {
    journal_to_ns: b.journalToNightscout ?? p.journal_to_ns,
    ns_values: b.valuesToNightscout ?? p.ns_values,
    read_therapy: b.readTherapy ?? p.read_therapy,
  };
  const confirmedAt = next.ns_values ? (p.ns_values ? p.ns_values_confirmed_at : now) : null;
  await ctx.db.query(
    `INSERT INTO instance_prefs(instance_id, journal_to_ns, ns_values, ns_values_confirmed_at, read_therapy, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (instance_id) DO UPDATE SET journal_to_ns=EXCLUDED.journal_to_ns, ns_values=EXCLUDED.ns_values,
       ns_values_confirmed_at=EXCLUDED.ns_values_confirmed_at, read_therapy=EXCLUDED.read_therapy, updated_at=EXCLUDED.updated_at`,
    [p.instance_id, next.journal_to_ns, next.ns_values, confirmedAt, next.read_therapy, now],
  );
  // włączony zapis do Nightscouta: wpisy z ostatnich 30 dni trafiają do kolejki
  if (next.journal_to_ns && !p.journal_to_ns) {
    await ctx.db.query(`UPDATE journal_entries SET ns_state='pending', ns_attempts=0 WHERE subscription_id=$1 AND ns_state='none' AND at >= $2`, [p.sub_id, new Date(now.getTime() - 30 * DAY)]);
  }
  // zmiana trybu wartości: zapisane wpisy posiłków i insuliny poprawiane w Nightscoucie (notatka ↔ wartość)
  if (next.ns_values !== p.ns_values) {
    await ctx.db.query(`UPDATE journal_entries SET ns_state='pending', ns_attempts=0 WHERE subscription_id=$1 AND ns_id IS NOT NULL AND kind IN ('meal','insulin') AND attached_to IS NULL`, [p.sub_id]);
  }
  const changes = Object.fromEntries(Object.entries({ journalToNightscout: [p.journal_to_ns, next.journal_to_ns], valuesToNightscout: [p.ns_values, next.ns_values], readTherapy: [p.read_therapy, next.read_therapy] }).filter(([, [a, c]]) => a !== c));
  if (Object.keys(changes).length) {
    await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'instance.prefs_changed', entityType: 'instance', entityId: p.instance_id, meta: changes });
  }
  return prefsView(ctx, await person(ctx, accountId, p.sub_id));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** dawki z dni [from, to): bolusy i węglowodany (Nightscout + dziennik), baza (profil + bazy tymczasowe pętli, gdy są) */
export async function dailyTherapy(ctx: Ctx, o: { instanceId: string; subscriptionId: string; accountId: string; profile: TherapyProfile | null; from: number; to: number; timeZone: string }) {
  const clock = localClock(o.timeZone);
  const ns = (await ctx.db.query(
    `SELECT at, kind, carbs, insulin FROM ns_treatments WHERE instance_id=$1 AND at >= $2 AND at < $3 AND kind IN ('meal','insulin')`,
    [o.instanceId, new Date(o.from), new Date(o.to)],
  )).rows;
  const own = (await ctx.db.query(
    `SELECT at, kind, carbs, insulin FROM journal_entries WHERE account_id=$1 AND subscription_id=$2 AND at >= $3 AND at < $4 AND kind IN ('meal','insulin') AND attached_to IS NULL`,
    [o.accountId, o.subscriptionId, new Date(o.from), new Date(o.to)],
  )).rows;
  const temps = (await ctx.db.query(
    `SELECT (extract(epoch FROM at) * 1000)::bigint AS t, rate, duration_min FROM ns_temp_basals WHERE instance_id=$1 AND at >= $2 AND at < $3 ORDER BY at`,
    [o.instanceId, new Date(o.from - DAY), new Date(o.to)],
  )).rows.map((r) => ({ at: Number(r.t), rate: Number(r.rate), minutes: Number(r.duration_min) }));
  const days = new Map<string, { bolus: number; carbs: number }>();
  for (let t = o.from; t < o.to; t += DAY / 4) days.set(clock(t).day, days.get(clock(t).day) ?? { bolus: 0, carbs: 0 });
  for (const r of [...ns, ...own]) {
    const d = days.get(clock((r.at as Date).getTime()).day);
    if (!d) continue;
    if (r.kind === 'insulin' && r.insulin !== null) d.bolus += Number(r.insulin);
    if (r.kind === 'meal' && r.carbs !== null) d.carbs += Number(r.carbs);
  }
  // baza liczona tylko, gdy pętla / pompa wysyła bazy tymczasowe – sam profil (np. przy penach) nie mówi, co podano;
  // i tylko od pierwszej bazy tymczasowej w archiwum (wcześniej nie wiemy, co pompa robiła)
  const first = temps.find((x) => x.at >= o.from - DAY)?.at ?? null;
  const withBasal = !!o.profile && first !== null && temps.some((x) => x.at >= o.from);
  const basalFrom = withBasal ? Math.max(o.from, first!) : o.to;
  const basal = withBasal ? new Map(basalByDay(o.profile!.basal, temps, basalFrom, o.to, o.timeZone).map((b) => [b.date, b.units])) : null;
  const firstDay = clock(basalFrom).day;
  const list = [...days].map(([date, v]) => {
    const b = basal && date >= firstDay ? basal.get(date) ?? 0 : null;
    return { date, bolus: round2(v.bolus), carbs: Math.round(v.carbs), basal: b !== null ? round2(b) : null, tdd: b !== null ? round2(v.bolus + b) : null };
  });
  const n = Math.max(1, (o.to - o.from) / DAY);
  const covered = Math.max(1, (o.to - basalFrom) / DAY);
  const sum = (k: 'bolus' | 'carbs') => list.reduce((a, x) => a + x[k], 0);
  const basalSum = list.reduce((a, x) => a + (x.basal ?? 0), 0);
  const tddSum = list.reduce((a, x) => a + (x.tdd ?? 0), 0);
  return {
    days: list,
    avg: {
      bolus: round2(sum('bolus') / n),
      carbs: Math.round(sum('carbs') / n),
      /** średnio na dzień z okresu objętego bazami tymczasowymi */
      basal: basal ? round2(basalSum / covered) : null,
      tdd: basal ? round2(tddSum / covered) : null,
    },
    basalSource: basal ? ('loop' as const) : null,
  };
}

export async function getTherapy(ctx: Ctx, accountId: string, q: z.infer<typeof therapyQuery>) {
  const p = await person(ctx, accountId, q.subscriptionId);
  const tz = tzOf(p);
  const now = ctx.clock.now().getTime();
  // pełne dni lokalne: od północy (q.days dni temu) do teraz
  const from = now - q.days * DAY;
  const profile = p.read_therapy ? p.profile : null;
  const daily = p.read_therapy ? await dailyTherapy(ctx, { instanceId: p.instance_id, subscriptionId: p.sub_id, accountId, profile, from, to: now, timeZone: tz }) : null;
  const loopRecent = !!p.loop_seen_at && now - p.loop_seen_at.getTime() < LOOP_BLOCK_MS;
  // zmiana z panelu czekająca na zapis w Nightscoucie: pokazujemy ją od razu (z oznaczeniem stanu)
  const pending = p.read_therapy && p.w_state === 'pending' ? p.w_profile : null;
  return {
    subscriptionId: p.sub_id,
    units: unitsOf(p),
    timeZone: tz,
    readTherapy: p.read_therapy,
    profile: pending ?? profile,
    profileAt: p.read_therapy && p.profile_at ? p.profile_at.toISOString() : null,
    /** edycja bez dodatkowego potwierdzenia (bez pętli); przy pętli zapis wymaga `confirmLoop: true` */
    profileEditable: !loopRecent,
    profileEdit: p.w_state ? {
      state: p.w_state,
      error: p.w_error,
      requestedAt: p.w_requested_at!.toISOString(),
      syncedAt: p.w_synced_at ? p.w_synced_at.toISOString() : null,
    } : null,
    loop: loopRecent && p.data?.loop ? p.data.loop : null,
    loopSeenAt: p.loop_seen_at ? p.loop_seen_at.toISOString() : null,
    days: daily?.days ?? [],
    avg: daily?.avg ?? null,
    basalSource: daily?.basalSource ?? null,
  };
}

/** zapis profilu z panelu: trafia do kolejki orchestratora (Nightscout), od razu widoczny w podglądzie terapii */
export async function updateProfile(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof profileBody>) {
  const p = await person(ctx, accountId, subscriptionId);
  const now = ctx.clock.now();
  const loop = !!p.loop_seen_at && now.getTime() - p.loop_seen_at.getTime() < LOOP_BLOCK_MS;
  if (loop && b.confirmLoop !== true) {
    throw new ProblemError(409, 'loop_detected', 'This person uses a closed loop – confirm that the profile goes to Nightscout and is activated in the loop app');
  }
  const profile: TherapyProfile = {
    name: b.name,
    units: unitsOf(p),
    timezone: tzOf(p),
    dia: b.dia,
    basal: b.basal.map((x) => ({ min: x.min, value: Math.round(x.value * 1000) / 1000 })),
    carbRatio: b.carbRatio.map((x) => ({ min: x.min, value: Math.round(x.value * 10) / 10 })),
    sens: b.sens.map((x) => ({ min: x.min, value: Math.round(x.value * 10) / 10 })),
    targetLow: b.targets.map((x) => ({ min: x.min, value: Math.round(x.low) })),
    targetHigh: b.targets.map((x) => ({ min: x.min, value: Math.round(x.high) })),
    startDate: now.getTime(),
  };
  await ctx.db.query(
    `INSERT INTO ns_profile_writes(instance_id, profile, state, attempts, error, requested_by, requested_at, synced_at) VALUES ($1,$2,'pending',0,NULL,$3,$4,NULL)
     ON CONFLICT (instance_id) DO UPDATE SET profile=EXCLUDED.profile, state='pending', attempts=0, error=NULL, requested_by=EXCLUDED.requested_by, requested_at=EXCLUDED.requested_at, synced_at=NULL`,
    [p.instance_id, JSON.stringify(profile), accountId, now],
  );
  // edycja terapii = jej podgląd włączony
  if (!p.read_therapy) {
    await ctx.db.query(
      `INSERT INTO instance_prefs(instance_id, read_therapy, updated_at) VALUES ($1,true,$2) ON CONFLICT (instance_id) DO UPDATE SET read_therapy=true, updated_at=EXCLUDED.updated_at`,
      [p.instance_id, now],
    );
  }
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'instance.profile_changed', entityType: 'instance', entityId: p.instance_id, meta: { name: profile.name, basalBlocks: profile.basal.length, loop } });
  return getTherapy(ctx, accountId, { subscriptionId: p.sub_id, days: 14 });
}
