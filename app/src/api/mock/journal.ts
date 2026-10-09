import type {
  MealCardsDto,
  DayPart, FieldProblem, InstanceDto, JournalDto, JournalEntryDto, JournalEntryInput, JournalKind, ReportDto, SubscriptionDto, TherapyDto, TherapyProfileDto, VisitQuestionDto,
} from '../types';
import { activityResponse, agp, basalByDay, CURVE_STEPS, dailyProfiles, dayPart, insights, localClock, mealCards, mealCurve, mealResponse, periodStats, type Pt } from './analysis';
import { seedOf, sgvAt } from './glucose';
import { MGDL_PER_MMOL } from '../medsRules';

/*
 * Journal, reports and visit questions for the mock adapter – the same shapes and rules as the backend
 * (backend/src/services/journal.ts): the readings come from the synthetic glucose of the mock (90 days),
 * Nightscout entries are the synthetic meals, boluses and activity of the backend's fake Nightscout.
 */

const DAY = 86_400_000;
const MIN5 = 300_000;
export const JOURNAL_KINDS: JournalKind[] = ['meal', 'insulin', 'activity', 'note', 'hba1c'];
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;

type Slot = { subscription: SubscriptionDto; instance: InstanceDto | null };

export function tzOf(slot: Slot): string {
  const tz = slot.instance?.settings?.timezone;
  return typeof tz === 'string' && tz && tz !== 'UTC' ? tz : 'Europe/Warsaw';
}
export const unitsOf = (slot: Slot): 'mg/dl' | 'mmol' => ((slot.instance?.settings?.units as string | undefined) === 'mmol' ? 'mmol' : 'mg/dl');

/** synthetic archive: every 5 min since `from` (instances that do not run have none) */
export function readingsFor(slot: Slot, from: number, to: number): Pt[] {
  if (!slot.instance || slot.instance.state !== 'online') return [];
  const seed = seedOf(slot.instance.subdomain);
  const out: Pt[] = [];
  for (let t = Math.floor(from / MIN5) * MIN5 + MIN5; t <= to; t += MIN5) out.push([t, sgvAt(t, seed)]);
  return out;
}

/** read-only Nightscout entries: meals with boluses at 7:30 / 12:30 / 18:30 UTC, activity at 16:00 UTC */
function nsEntries(slot: Slot, from: number, to: number): JournalEntryDto[] {
  if (!slot.instance || slot.instance.state !== 'online') return [];
  const out: JournalEntryDto[] = [];
  const base = { source: 'nightscout' as const, editable: false, title: null, carbs: null, insulin: null, minutes: null, intensity: null, value: null, tags: [], note: null };
  for (let d = Math.floor(from / DAY) * DAY; d <= to; d += DAY) {
    for (const [h, carbs, insulin] of [[7.5, 35, 2.8], [12.5, 45, 3.2], [18.5, 40, 3]] as const) {
      const at = d + h * 3_600_000;
      if (at < from || at > to) continue;
      out.push({ ...base, id: `ns:meal:${at}`, at: new Date(at).toISOString(), kind: 'meal', carbs });
      out.push({ ...base, id: `ns:insulin:${at}`, at: new Date(at).toISOString(), kind: 'insulin', insulin });
    }
    const ex = d + 16 * 3_600_000;
    if (ex >= from && ex <= to) out.push({ ...base, id: `ns:activity:${ex}`, at: new Date(ex).toISOString(), kind: 'activity', minutes: 45 });
  }
  return out;
}

/** the backend's rules for a journal entry: fields per kind, tags, ranges; `range` = the time is out of range */
export function checkEntry(e: JournalEntryInput, now: number): FieldProblem[] | 'range' {
  const errors: FieldProblem[] = [];
  const add = (field: string, message: string) => errors.push({ field, code: 'custom', message });
  if (!JOURNAL_KINDS.includes(e.kind)) add('kind', 'invalid kind');
  if (!e.at || Number.isNaN(Date.parse(e.at))) add('at', 'invalid date');
  if (e.kind === 'meal' && !e.title && e.carbs == null && !e.attachTo) add('carbs', 'a meal needs a name or carbohydrates');
  if (e.attachTo && e.kind !== 'meal') add('attachTo', 'only a meal can describe a meal from the loop');
  if (e.kind === 'insulin' && e.insulin == null) add('insulin', 'insulin needs a dose');
  if (e.kind === 'activity' && e.minutes == null && !e.title) add('minutes', 'activity needs a duration or a name');
  if (e.kind === 'note' && !e.note && !e.title) add('note', 'a note needs text');
  if (e.kind === 'hba1c' && e.value == null) add('value', 'HbA1c needs a value (%)');
  if (e.carbs != null && (e.carbs < 0 || e.carbs > 500)) add('carbs', '0–500');
  if (e.insulin != null && (e.insulin < 0 || e.insulin > 100)) add('insulin', '0–100');
  if (e.minutes != null && (e.minutes < 0 || e.minutes > 1440 || !Number.isInteger(e.minutes))) add('minutes', '0–1440');
  if (e.value != null && (e.value < 3 || e.value > 20)) add('value', '3–20');
  if ((e.title ?? '').length > 80) add('title', 'max 80');
  if ((e.note ?? '').length > 500) add('note', 'max 500');
  if ((e.tags ?? []).length > 8 || (e.tags ?? []).some((t) => !TAG_RE.test(t))) add('tags', 'letters, digits, - and _ (max 24), at most 8');
  if (errors.length) return errors;
  const t = Date.parse(e.at);
  if (t > now + DAY || t < now - 366 * DAY) return 'range';
  return [];
}

export function normalizeTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

function withResponses(items: JournalEntryDto[], pts: Pt[], now: number): JournalEntryDto[] {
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

function summarize(items: JournalEntryDto[], days: number, timeZone: string): JournalDto['summary'] {
  const clock = localClock(timeZone);
  const meals = items.filter((i) => i.kind === 'meal');
  const done = meals.filter((m) => m.response?.meal?.complete);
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
  const actsDone = acts.filter((a) => a.response?.activity?.complete);
  return {
    days,
    counts: Object.fromEntries(JOURNAL_KINDS.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<JournalKind, number>,
    carbsPerDay: round1(sum(meals.map((m) => m.carbs)) / days),
    insulinPerDay: round1(sum(items.filter((i) => i.kind === 'insulin').map((m) => m.insulin)) / days),
    activityMinutesPerDay: Math.round(sum(acts.map((a) => a.minutes)) / days),
    meals: {
      analysed: done.length,
      avgRise: avg(done.map((m) => m.response!.meal!.rise)),
      avgPeakAfterMin: avg(done.map((m) => m.response!.meal!.peakAfterMin)),
      highPeakPct: done.length ? Math.round((done.filter((m) => m.response!.meal!.peak > 180).length / done.length) * 100) : null,
      byPart: (Object.keys(parts) as DayPart[]).map((p) => ({ part: p, count: parts[p].length, avgRise: avg(parts[p]) })),
    },
    activity: { analysed: actsDone.length, avgDrop: avg(actsDone.map((a) => a.response!.activity!.drop)), wentLow: acts.filter((a) => a.response?.activity?.wentLow).length },
    tags: [...tags].map(([t, e]) => ({ tag: t, count: e.count, avgRise: avg(e.rises) })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, 12),
    topRises: done
      .slice()
      .sort((a, b) => b.response!.meal!.rise - a.response!.meal!.rise)
      .slice(0, 3)
      .map((m) => ({ id: m.id, at: m.at, title: m.title, carbs: m.carbs, rise: m.response!.meal!.rise, peak: m.response!.meal!.peak })),
  };
}

function itemsFor(slot: Slot, own: JournalEntryDto[], from: number, to: number): JournalEntryDto[] {
  const ns = nsEntries(slot, from, to);
  const mine: JournalEntryDto[] = [];
  // a description of a loop meal moves onto that meal (carbs count once – from the loop)
  for (const o of own.filter((e) => Date.parse(e.at) >= from && Date.parse(e.at) <= to)) {
    const target = o.attachedTo ? ns.find((x) => x.kind === 'meal' && Math.abs(Date.parse(x.at) - Date.parse(o.attachedTo!)) < 1000) : undefined;
    if (target) Object.assign(target, { title: o.title, tags: o.tags, note: o.note ?? target.note, annotationId: o.id, nightscout: o.nightscout });
    else mine.push(o);
  }
  return [...mine, ...ns].sort((a, b) => b.at.localeCompare(a.at));
}

/** a loop meal at exactly this time (±1 s), for `attachTo` */
export function loopMealAt(slot: Slot, at: string): boolean {
  const t = Date.parse(at);
  return nsEntries(slot, t - 2000, t + 2000).some((x) => x.kind === 'meal' && Math.abs(Date.parse(x.at) - t) < 1000);
}

/** the Nightscout profile of the backend's fake Nightscout (blocks from the minute of the day; mg/dL) */
export const MOCK_PROFILE: TherapyProfileDto = {
  name: 'Dzień', units: 'mg/dl', timezone: 'Europe/Warsaw', dia: 5, startDate: null,
  basal: [{ min: 0, value: 0.6 }, { min: 360, value: 0.85 }, { min: 720, value: 0.7 }, { min: 1320, value: 0.55 }],
  carbRatio: [{ min: 0, value: 10 }, { min: 360, value: 8 }, { min: 660, value: 11 }],
  sens: [{ min: 0, value: 45 }, { min: 420, value: 40 }],
  targetLow: [{ min: 0, value: 100 }],
  targetHigh: [{ min: 0, value: 120 }],
};

/** temp basals of the loop: 0.3 U/h at 2:00, 1.1 U/h at 9:00, 0 U/h at 21:00 UTC, 2 h each */
function tempBasals(from: number, to: number) {
  const out: { at: number; rate: number; minutes: number }[] = [];
  for (let d = Math.floor(from / DAY) * DAY; d <= to; d += DAY) {
    for (const [h, rate] of [[2, 0.3], [9, 1.1], [21, 0]] as const) {
      const at = d + h * 3_600_000;
      if (at >= from - DAY && at <= to) out.push({ at, rate, minutes: 120 });
    }
  }
  return out;
}

export function buildTherapy(
  slot: Slot,
  own: JournalEntryDto[],
  o: { loop: boolean; readTherapy: boolean; days: number; loopState: TherapyDto['loop']; edited?: { profile: TherapyProfileDto; at: string } | null },
  now: number,
): TherapyDto {
  const tz = tzOf(slot);
  const base = {
    subscriptionId: slot.subscription.id, units: unitsOf(slot), timeZone: tz, readTherapy: o.readTherapy, loopSeenAt: o.loop ? new Date(now - 180_000).toISOString() : null,
    profileEditable: !o.loop,
    // the mock "orchestrator" writes the profile to Nightscout at once
    profileEdit: o.edited ? { state: 'synced' as const, error: null, requestedAt: o.edited.at, syncedAt: o.edited.at } : null,
  };
  if (!o.readTherapy || !slot.instance || slot.instance.state !== 'online') {
    return { ...base, profile: null, profileAt: null, loop: o.readTherapy ? o.loopState : null, days: [], avg: null, basalSource: null };
  }
  const from = now - o.days * DAY;
  const clock = localClock(tz);
  const items = itemsFor(slot, own, from, now);
  const days = new Map<string, { bolus: number; carbs: number }>();
  for (let t = from; t < now; t += DAY / 4) days.set(clock(t).day, days.get(clock(t).day) ?? { bolus: 0, carbs: 0 });
  for (const i of items) {
    const d = days.get(clock(Date.parse(i.at)).day);
    if (!d) continue;
    if (i.kind === 'insulin') d.bolus += i.insulin ?? 0;
    if (i.kind === 'meal') d.carbs += i.carbs ?? 0;
  }
  const profile = o.edited?.profile ?? MOCK_PROFILE;
  const basal = o.loop ? new Map(basalByDay(profile.basal, tempBasals(from, now), from, now, tz).map((b) => [b.date, b.units])) : null;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const list = [...days].map(([date, v]) => {
    const b = basal ? basal.get(date) ?? 0 : null;
    return { date, bolus: r2(v.bolus), carbs: Math.round(v.carbs), basal: b !== null ? r2(b) : null, tdd: b !== null ? r2(v.bolus + b) : null };
  });
  const n = Math.max(1, o.days);
  const s = (k: 'bolus' | 'carbs' | 'basal' | 'tdd') => list.reduce((a, x) => a + (x[k] ?? 0), 0);
  return {
    ...base,
    profile,
    profileAt: o.edited?.at ?? new Date(now - 10 * 60_000).toISOString(),
    loop: o.loopState,
    days: list,
    avg: { bolus: r2(s('bolus') / n), carbs: Math.round(s('carbs') / n), basal: basal ? r2(s('basal') / n) : null, tdd: basal ? r2(s('tdd') / n) : null },
    basalSource: basal ? 'loop' : null,
  };
}

/** `full` = false (the person has no Logbook screen): the own entries alone, read-only – no Nightscout entries, no glucose response (owner's decision 9.10.2026) */
export function buildJournal(slot: Slot, own: JournalEntryDto[], q: { days?: number; kind?: JournalKind }, now: number, full = true): JournalDto {
  const days = q.days ?? 7;
  const from = now - days * DAY;
  const tz = tzOf(slot);
  const analysed = full
    ? withResponses(itemsFor(slot, own, from, now + DAY), readingsFor(slot, from - DAY, now), now)
    : own.filter((e) => Date.parse(e.at) >= from && Date.parse(e.at) <= now + DAY).sort((a, b) => b.at.localeCompare(a.at));
  const counts = new Map<string, number>();
  for (const e of own) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return {
    subscriptionId: slot.subscription.id, subdomain: slot.instance?.subdomain ?? null, units: unitsOf(slot), timeZone: tz,
    from: new Date(from).toISOString(), to: new Date(now).toISOString(),
    items: q.kind ? analysed.filter((i) => i.kind === q.kind) : analysed,
    summary: summarize(analysed, days, tz),
    tags: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t).slice(0, 30),
  };
}

export function buildReport(slot: Slot, own: JournalEntryDto[], questions: VisitQuestionDto[], days: 14 | 30 | 90, now: number, therapy?: TherapyDto['avg']): ReportDto {
  const tz = tzOf(slot);
  const from = now - days * DAY;
  const prevFrom = days * 2 <= 90 ? from - days * DAY : null;
  const pts = readingsFor(slot, prevFrom ?? from, now);
  const cur = periodStats(pts, from, now, tz);
  const prevPts = prevFrom !== null ? pts.filter(([x]) => x < from) : [];
  const prev = prevFrom !== null && prevPts.length ? periodStats(prevPts, prevFrom, from, tz) : null;
  const curPts = pts.filter(([x]) => x >= from);
  const profile = agp(curPts, tz);
  const items = withResponses(itemsFor(slot, own, from, now), curPts, now);
  const clock = localClock(tz);
  const meals = items.filter((i) => i.kind === 'meal' && i.response?.meal?.complete).map((m) => ({ part: dayPart(clock(Date.parse(m.at)).hour), rise: m.response!.meal!.rise }));
  const hba1c = own.filter((e) => e.kind === 'hba1c').sort((a, b) => b.at.localeCompare(a.at))[0];
  return {
    subscriptionId: slot.subscription.id, subdomain: slot.instance?.subdomain ?? null, units: unitsOf(slot), timeZone: tz,
    days, from: new Date(from).toISOString(), to: new Date(now).toISOString(),
    dataSince: pts.length ? new Date(now - 90 * DAY).toISOString() : null,
    stats: cur,
    previous: prev,
    agp: profile,
    daily: dailyProfiles(curPts, now, Math.min(days, 14), tz),
    therapy: {
      carbsPerDay: round1(sum(items.filter((i) => i.kind === 'meal').map((i) => i.carbs)) / days),
      insulinPerDay: round1(sum(items.filter((i) => i.kind === 'insulin').map((i) => i.insulin)) / days),
      activityMinutesPerDay: Math.round(sum(items.filter((i) => i.kind === 'activity').map((i) => i.minutes)) / days),
      basalPerDay: therapy?.basal ?? null,
      tddPerDay: therapy?.tdd ?? null,
      mealsAnalysed: meals.length,
      avgMealRise: avg(meals.map((m) => m.rise)),
    },
    hba1c: hba1c?.value != null ? { value: hba1c.value, at: hba1c.at } : null,
    insights: insights({ cur, prev, agp: profile, pts: curPts, timeZone: tz, meals }),
    questions: [...questions].sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt.localeCompare(b.createdAt)),
  };
}

export function buildCsv(slot: Slot, own: JournalEntryDto[], days: number, now: number): string {
  const tz = tzOf(slot);
  const from = now - days * DAY;
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows: unknown[][] = [
    ...readingsFor(slot, from, now).map(([at, v]) => [new Date(at).toISOString(), local.format(at), 'glucose', v, Math.round((v / MGDL_PER_MMOL) * 10) / 10, null, null, null, null, null, null, null]),
    ...itemsFor(slot, own, from, now).map((i) => [i.at, local.format(Date.parse(i.at)), i.kind, null, null, i.carbs, i.insulin, i.minutes, i.value, i.title, i.tags.join(' '), i.source === 'nightscout' ? '[Nightscout]' : i.note]),
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const head = ['time_utc', `time_local (${tz})`, 'type', 'glucose_mgdl', 'glucose_mmol', 'carbs_g', 'insulin_u', 'minutes', 'hba1c_pct', 'title', 'tags', 'note'];
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** GET /v1/me/meal-cards – the backend's grouping (analysis.ts mealCards) over the demo archive */
export function buildMealCards(slot: Slot, own: JournalEntryDto[], days: number, now: number): MealCardsDto {
  const from = now - days * DAY;
  const tz = tzOf(slot);
  const clock = localClock(tz);
  const pts = readingsFor(slot, from - DAY, now);
  const meals = itemsFor(slot, own, from, now).filter((i) => i.kind === 'meal');
  const { cards, untitled } = mealCards(meals.map((m) => {
    const at = Date.parse(m.at);
    const response = mealResponse(pts, at, now);
    return { id: m.id, at, title: m.title, carbs: m.carbs, part: dayPart(clock(at).hour), response, curve: response ? mealCurve(pts, at, response.before) : null };
  }));
  return {
    subscriptionId: slot.subscription.id, subdomain: slot.instance?.subdomain ?? null, units: unitsOf(slot), timeZone: tz,
    from: new Date(from).toISOString(), to: new Date(now).toISOString(), days, curveSteps: CURVE_STEPS, cards, untitled,
  };
}
