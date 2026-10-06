import type { GlucoseDirection, GlucoseEventDto, GlucoseItemDto } from '@/api/types';
import { MGDL_PER_MMOL } from '@/api/medsRules';
import { fill, type LiveText } from './text';

/*
 * GET /v1/me/glucose → what the Today screen draws. Pure functions (unit tested): status, change per 5 min, trend,
 * chart paths in the mock-up's 600×200 viewBox (40–300 mg/dL), markers, forecast, loop, devices and 14-day numbers.
 * Values stay in mg/dL for the maths; `fmtValue` shows them in the instance's units.
 */

export type GlucoseStatus = 'ok' | 'high' | 'low' | 'stale' | 'none';

/** no reading for this long = "no data" (the mock-up's stale state, and the "no data" alarm threshold) */
export const STALE_MS = 20 * 60_000;
const MIN5 = 300_000;
const DAY = 86_400_000;
/** a gap longer than this breaks the line instead of joining across it */
const GAP_MS = 15 * 60_000;

export const ARROW: Record<NonNullable<GlucoseDirection>, string> = {
  DoubleUp: '⇈',
  SingleUp: '↑',
  FortyFiveUp: '↗',
  Flat: '→',
  FortyFiveDown: '↘',
  SingleDown: '↓',
  DoubleDown: '⇊',
};

/** mg/dL per mmol/L of these screens (api/medsRules says why it is not the Nightscout constant yet) */
export const MMOL = MGDL_PER_MMOL;

/** mg/dL → y in the 600×200 viewBox */
export const yOf = (v: number) => 200 - ((Math.max(40, Math.min(300, v)) - 40) / 260) * 200;

export function fmtValue(mgdl: number, units: 'mg/dl' | 'mmol', lang: string): string {
  if (units === 'mmol') return new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mgdl / MMOL);
  return String(Math.round(mgdl));
}

/** change per 5 min, signed, in the instance's units (+3 / −0,4) */
export function fmtDelta(d: number, units: 'mg/dl' | 'mmol', lang: string): string {
  const v = units === 'mmol' ? d / MMOL : Math.round(d);
  const abs = new Intl.NumberFormat(lang, units === 'mmol' ? { minimumFractionDigits: 1, maximumFractionDigits: 1 } : { maximumFractionDigits: 0 }).format(Math.abs(v));
  const zero = units === 'mmol' ? Math.abs(v) < 0.05 : v === 0;
  return zero ? abs : `${v > 0 ? '+' : '−'}${abs}`;
}

export function statusOf(g: Pick<GlucoseItemDto, 'readings'>, now: number): GlucoseStatus {
  const last = g.readings[g.readings.length - 1];
  if (!last) return 'none';
  if (now - last[0] > STALE_MS) return 'stale';
  if (last[1] < 70) return 'low';
  if (last[1] > 180) return 'high';
  return 'ok';
}

/** change of the last reading against the one ~5 min before, scaled to 5 min; null when there is no recent pair */
export function deltaPer5(g: Pick<GlucoseItemDto, 'readings'>): number | null {
  const r = g.readings;
  const last = r[r.length - 1];
  if (!last) return null;
  for (let i = r.length - 2; i >= 0; i -= 1) {
    const dt = last[0] - r[i]![0];
    if (dt < 4 * 60_000) continue;
    if (dt > 11 * 60_000) return null;
    return ((last[1] - r[i]![1]) * MIN5) / dt;
  }
  return null;
}

/**
 * "X ago" of the last reading in a screen's own words (`{n}` = whole minutes, hours under 48 h, then days; "just now" under a minute; '' without
 * a time): Źródła danych and Pierwsze kroki say it the same way. Not `ago()` below, whose Intl wording differs ("this minute", "3 hr. ago").
 */
export function agoText(iso: string | null, now: number, words: { now: string; min: string; h: string; d: string }): string {
  if (!iso) return '';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return words.now;
  if (m < 60) return fill(words.min, { n: m });
  if (m < 48 * 60) return fill(words.h, { n: Math.round(m / 60) });
  return fill(words.d, { n: Math.round(m / 1440) });
}

/** relative time ("2 min ago", "3 hours ago") */
export function ago(at: number, now: number, lang: string): string {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' });
  const s = Math.round((at - now) / 1000);
  if (s > -60) return rtf.format(0, 'minute');
  const m = Math.round(s / 60);
  if (m > -60) return rtf.format(m, 'minute');
  const h = Math.round(m / 60);
  if (h > -48) return rtf.format(h, 'hour');
  return rtf.format(Math.round(h / 24), 'day');
}

/** Catmull-Rom through the points, as cubic Béziers */
function smoothPath(P: [number, number][]): string {
  const f = (n: number) => n.toFixed(1);
  if (P.length === 1) return `M${f(P[0]![0])},${f(P[0]![1])} L${f(P[0]![0] + 0.1)},${f(P[0]![1])}`;
  let d = `M${f(P[0]![0])},${f(P[0]![1])}`;
  for (let i = 0; i < P.length - 1; i += 1) {
    const p0 = P[i - 1] ?? P[i]!;
    const p1 = P[i]!;
    const p2 = P[i + 1]!;
    const p3 = P[i + 2] ?? p2;
    d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}

export interface ChartModel {
  line: string;
  area: string;
  /** dashed AAPS / Loop forecast from the last reading to +30 min; null without a fresh loop */
  forecast: string | null;
  /** last reading in viewBox units; null without readings in the window */
  last: { x: number; y: number } | null;
  markers: { x: number; y: number; kind: 0 | 1 | 2; title: string }[];
  /** the x where "now" is (520 with a forecast, 600 without) */
  W: number;
}

/**
 * Chart of the last `hours` hours. "Now" sits at x=W; a reading's x follows its real time (so stale data ends before
 * "now", gaps break the line). At most ~90 points are drawn per window (every n-th reading).
 */
export function chartModel(g: GlucoseItemDto, now: number, hours: number, t: LiveText): ChartModel {
  const loopFresh = !!g.loop && now - g.loop.at < STALE_MS && g.loop.forecast.length > 1 && statusOf(g, now) !== 'stale';
  const W = loopFresh ? 520 : 600;
  const span = hours * 3_600_000;
  const from = now - span;
  const x = (at: number) => Math.max(0, Math.min(W, ((at - from) / span) * W));
  const inWin = g.readings.filter(([at]) => at >= from - MIN5 && at <= now);
  const step = Math.max(1, Math.ceil(inWin.length / 90));
  const segs: [number, number][][] = [];
  let cur: [number, number][] = [];
  let prevAt = -Infinity;
  inWin.forEach(([at, v], i) => {
    if (at - prevAt > GAP_MS && cur.length) {
      segs.push(cur);
      cur = [];
    }
    // keep every step-th reading, the first after a gap and the very last one
    if (i % step === 0 || !cur.length || i === inWin.length - 1) cur.push([x(at), yOf(v)]);
    prevAt = at;
  });
  if (cur.length) segs.push(cur);
  const line = segs.map(smoothPath).join(' ');
  const area = segs
    .filter((s) => s.length > 1)
    .map((s) => `${smoothPath(s)} L${s[s.length - 1]![0].toFixed(1)},200 L${s[0]![0].toFixed(1)},200 Z`)
    .join(' ');
  const lastR = inWin[inWin.length - 1];
  const last = lastR ? { x: x(lastR[0]), y: yOf(lastR[1]) } : null;
  let forecast: string | null = null;
  if (loopFresh && last && g.loop) {
    const fx = (at: number) => W + Math.max(0, Math.min(1, (at - now) / (30 * 60_000))) * (600 - W);
    const pts: [number, number][] = [[last.x, last.y]];
    g.loop.forecast.forEach((v, i) => {
      const at = g.loop!.at + i * MIN5;
      if (at > now) pts.push([fx(at), yOf(v)]);
    });
    if (pts.length > 1) forecast = smoothPath(pts);
  }
  const valueAt = (at: number) => {
    let best: number | null = null;
    let bestDt = Infinity;
    for (const [rt, v] of inWin) {
      const dt = Math.abs(rt - at);
      if (dt < bestDt) {
        bestDt = dt;
        best = v;
      }
    }
    return best ?? 140;
  };
  const markers = g.treatments
    .filter((m) => m.at >= from && m.at <= now && m.kind !== 'note')
    .map((m) => {
      const kind = m.kind === 'meal' ? 0 : m.kind === 'insulin' ? 1 : 2;
      const title =
        m.kind === 'meal' ? fill(t.today.mark.meal, { g: m.carbs ?? 0 })
        : m.kind === 'insulin' ? fill(t.today.mark.insulin, { u: m.insulin ?? 0 })
        : m.minutes ? fill(t.today.mark.activity, { m: m.minutes }) : t.today.mark.activityPlain;
      return { x: x(m.at), y: yOf(valueAt(m.at)), kind: kind as 0 | 1 | 2, title };
    });
  return { line, area, forecast, last, markers, W };
}

export interface GearRow {
  key: string;
  label: string;
  value: string;
  note: string | null;
  fill: number;
  warn: boolean;
}

/** devices from the snapshot: only rows Nightscout really reported */
export function gearRows(g: GlucoseItemDto, now: number, lang: string, t: LiveText): GearRow[] {
  const d = g.device;
  if (!d) return [];
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  const s = t.today.gear;
  const rows: GearRow[] = [];
  const dayN = (at: number) => Math.floor((now - at) / DAY) + 1;
  if (d.sensorStartedAt) {
    const n = dayN(d.sensorStartedAt);
    rows.push({ key: 'sensor', label: s.sensor, value: fill(s.day, { n }), note: fill(s.since, { date: date.format(d.sensorStartedAt) }), fill: Math.min(100, ((now - d.sensorStartedAt) / (14 * DAY)) * 100), warn: false });
  }
  if (d.siteChangedAt) {
    const age = now - d.siteChangedAt;
    const warn = age >= 3 * DAY;
    rows.push({ key: 'site', label: s.site, value: fill(s.day, { n: dayN(d.siteChangedAt) }), note: warn ? s.siteDue : fill(s.since, { date: date.format(d.siteChangedAt) }), fill: Math.min(100, (age / (3 * DAY)) * 100), warn });
  }
  if (d.pumpReservoir !== null) {
    const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(d.pumpReservoir);
    rows.push({ key: 'reservoir', label: s.reservoir, value: fill(s.units, { n: num }), note: d.insulinChangedAt ? fill(s.changed, { date: date.format(d.insulinChangedAt) }) : null, fill: Math.min(100, (d.pumpReservoir / 200) * 100), warn: d.pumpReservoir < 20 });
  }
  if (d.pumpBattery !== null) rows.push({ key: 'pump', label: s.pump, value: `${d.pumpBattery}%`, note: null, fill: d.pumpBattery, warn: d.pumpBattery < 20 });
  if (d.uploaderBattery !== null) rows.push({ key: 'phone', label: s.phone, value: `${d.uploaderBattery}%`, note: d.uploaderBattery < 20 ? s.charge : null, fill: d.uploaderBattery, warn: d.uploaderBattery < 20 });
  return rows;
}

/** the person's name on the account screens: there are no person names yet, so the instance's subdomain */
export function personName(subdomain: string): string {
  return subdomain.charAt(0).toUpperCase() + subdomain.slice(1);
}

const MIN = 60_000;
/** a loop-off or target end further away than this is shown as "no end time" (AAPS disables the loop for a year) */
const OPEN_MS = 24 * 3_600_000;

/** what the therapy events of 24 h say now: the profile in use (with its %), an active temporary target, the loop being off */
export interface TherapyState {
  profile: { name: string; percent: number; until: number | null } | null;
  target: { low: number; high: number; until: number | null; reason: string | null } | null;
  loopOff: { until: number | null; reason: string | null } | null;
}

/** the events drawn on the chart: target and loop-off stretches (cut at `now`) and the profile switches */
export interface TherapySpans {
  targets: { from: number; to: number; low: number; high: number; reason: string | null }[];
  loopOff: { from: number; to: number; reason: string | null }[];
  profiles: { at: number; name: string; percent: number }[];
}

/**
 * Walks the events up to `now` (oldest first). A target lasts its minutes or until the next target (0 minutes = cancel).
 * The loop is off for its minutes (0 = switched back on); without minutes until the loop reports again (`loopAt`), else
 * open-ended. `target` / `off` are the stretches nothing later ended, with their uncut end.
 */
function walkTherapy(events: GlucoseEventDto[] | undefined, loopAt: number | null, now: number) {
  const spans: TherapySpans = { targets: [], loopOff: [], profiles: [] };
  let target: TherapySpans['targets'][number] | null = null;
  let off: TherapySpans['loopOff'][number] | null = null;
  for (const e of events ?? []) {
    if (e.at > now) break;
    if (e.kind === 'profile' && e.name) spans.profiles.push({ at: e.at, name: e.name, percent: e.percent ?? 100 });
    else if (e.kind === 'target') {
      if (target) target.to = Math.min(target.to, e.at);
      target = e.minutes && e.low !== undefined && e.high !== undefined ? { from: e.at, to: e.at + e.minutes * MIN, low: e.low, high: e.high, reason: e.reason ?? null } : null;
      if (target) spans.targets.push(target);
    } else if (e.kind === 'loop_off') {
      if (off) off.to = Math.min(off.to, e.at);
      const to = e.minutes === undefined ? (loopAt !== null && loopAt > e.at + MIN ? loopAt : Infinity) : e.at + e.minutes * MIN;
      off = e.minutes === 0 ? null : { from: e.at, to, reason: e.reason ?? null };
      if (off) spans.loopOff.push(off);
    }
  }
  return { spans, target, off };
}

/** the stretches cut at `now`, for the chart */
export function therapySpans(events: GlucoseEventDto[] | undefined, loopAt: number | null, now: number): TherapySpans {
  const { spans } = walkTherapy(events, loopAt, now);
  const cut = <T extends { from: number; to: number }>(list: T[]) => list.map((x) => ({ ...x, to: Math.min(x.to, now) })).filter((x) => x.to > x.from);
  return { targets: cut(spans.targets), loopOff: cut(spans.loopOff), profiles: spans.profiles };
}

/**
 * The state now. A profile switch with minutes is temporary: when it ends the last permanent one is back. A target or a
 * loop-off counts while its stretch runs; an end more than a day away (AAPS disables the loop for a year) shows as none.
 */
export function therapyState(events: GlucoseEventDto[] | undefined, loopAt: number | null, now: number): TherapyState {
  let permanent: TherapyState['profile'] = null;
  let temporary: TherapyState['profile'] = null;
  for (const e of events ?? []) {
    if (e.at > now) break;
    if (e.kind !== 'profile' || !e.name) continue;
    const p = { name: e.name, percent: e.percent ?? 100, until: e.minutes ? e.at + e.minutes * MIN : null };
    if (p.until === null) {
      permanent = p;
      temporary = null;
    } else temporary = p;
  }
  const { target, off } = walkTherapy(events, loopAt, now);
  const until = (to: number) => (to - now > OPEN_MS ? null : to);
  return {
    profile: temporary && temporary.until! > now ? temporary : permanent,
    target: target && target.to > now ? { low: target.low, high: target.high, until: until(target.to), reason: target.reason } : null,
    loopOff: off && off.to > now ? { until: until(off.to), reason: off.reason } : null,
  };
}

export interface TherapyRow { key: 'loopOff' | 'target'; label: string; value: string; note: string | null; warn: boolean }

const untilText = (at: number | null, lang: string, t: LiveText) =>
  at === null ? t.today.therapy.open : fill(t.today.therapy.until, { time: new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(at) });

/** the profile in use, always shown under the value: "Dzień · 120%" (a temporary one with its end); null when Nightscout has none */
export function profileNow(st: TherapyState, lang: string, t: LiveText): { value: string; note: string | null } | null {
  if (!st.profile) return null;
  const value = st.profile.percent === 100 ? st.profile.name : fill(t.today.therapy.profilePct, { name: st.profile.name, p: st.profile.percent });
  return { value, note: st.profile.until !== null ? untilText(st.profile.until, lang, t) : null };
}

/** the rest of the therapy state as card rows: the loop being off first (a warning), then the temporary target */
export function therapyRows(st: TherapyState, units: 'mg/dl' | 'mmol', lang: string, t: LiveText): TherapyRow[] {
  const T = t.today.therapy;
  const until = (at: number | null) => untilText(at, lang, t);
  const rows: TherapyRow[] = [];
  if (st.loopOff) rows.push({ key: 'loopOff', label: T.loopOff, value: until(st.loopOff.until), note: st.loopOff.reason, warn: true });
  if (st.target) {
    const value = fill(T.range, { low: fmtValue(st.target.low, units, lang), high: fmtValue(st.target.high, units, lang), u: units === 'mmol' ? t.today.units.mmol : t.today.units.mgdl });
    rows.push({ key: 'target', label: T.target, value, note: [until(st.target.until), st.target.reason].filter(Boolean).join(' · '), warn: false });
  }
  return rows;
}
