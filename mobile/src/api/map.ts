import type { Direction, Reading } from '@/domain/glucose';
import type { ActiveAlarm, AlarmHistoryItem, CareEvent, Person, RuleKey, ShiftsView } from '@/domain/people';
import type { TimelineEvent } from '@/domain/timeline';
import type { AlertHistoryDto, AlertsDto, GlucoseItemDto, ShiftsDto } from './dto';

/* Backend responses → view models of the screens (A2). Pure functions, unit tested. */

const DAY = 86_400_000;

/** the web panel's person name: subdomain with a capital letter (persons have no names of their own yet) */
export const personName = (subdomain: string) => subdomain.charAt(0).toUpperCase() + subdomain.slice(1);

const fmt1 = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',');

function eventsOf(item: GlucoseItemDto): CareEvent[] {
  const out: CareEvent[] = [];
  for (const t of item.treatments) {
    if (t.kind === 'meal' && t.carbs != null) out.push({ at: t.at, kind: 'meal', label: `${t.carbs} g` });
    else if (t.kind === 'insulin' && t.insulin != null) out.push({ at: t.at, kind: 'insulin', label: `${fmt1(t.insulin)} j` });
  }
  return out;
}

/** GET /v1/me/glucose → items[] → one person card */
export function personFromGlucose(item: GlucoseItemDto, now: number): Person {
  const dayOf = (at: number | null) => (at == null ? null : Math.floor((now - at) / DAY) + 1);
  const d = item.device;
  const loop = item.loop;
  const bands = item.stats14?.bands;
  return {
    id: item.subscriptionId,
    name: personName(item.subdomain),
    units: item.units,
    readings: item.readings.map(([at, v, dir]): Reading => [at, v, (dir ?? null) as Direction | null]),
    loop: loop
      ? {
          app: loop.app,
          at: loop.at,
          iob: loop.iob ?? 0,
          cob: loop.cob ?? 0,
          basalRate: loop.basalRate ?? 0,
          // forecast: one value every 5 min from `at`; index 6 = +30 min
          forecast30: loop.forecast[6] ?? loop.forecast[loop.forecast.length - 1] ?? null,
        }
      : null,
    device: d
      ? {
          sensorDay: dayOf(d.sensorStartedAt),
          sensorDays: null,
          siteDay: dayOf(d.siteChangedAt),
          pumpBattery: d.pumpBattery,
          phoneBattery: d.uploaderBattery,
        }
      : null,
    stats14:
      bands && bands.length === 5 && item.stats14!.readings > 0
        ? { tir: Math.round(bands[2]!), gmi: item.stats14!.gmi ?? 0, below70: Math.round(bands[0]! + bands[1]!) }
        : null,
    events: eventsOf(item),
    plan: null,
    unreachable: item.unreachable,
  };
}

/** most urgent first: which running alarm the Today banner shows */
const SEVERITY: RuleKey[] = ['urgent_low', 'no_data', 'low', 'fast_drop', 'high', 'loop_stale', 'sensor_ending', 'phone_battery'];

/** the running alarm (condition holds now) of the account, the most urgent one; null when nothing is on */
export function activeAlarmFrom(alerts: AlertsDto, now: number, dutyName: string | null): ActiveAlarm | null {
  let best: { subscriptionId: string; rule: RuleKey; muted: boolean } | null = null;
  for (const p of alerts.items) {
    for (const r of p.rules) {
      if (!r.enabled || !r.active) continue;
      if (!best || SEVERITY.indexOf(r.rule) < SEVERITY.indexOf(best.rule)) best = { subscriptionId: p.subscriptionId, rule: r.rule, muted: !!r.muted };
    }
  }
  if (!best) return null;
  const start = alerts.history
    .filter((h) => h.subscriptionId === best.subscriptionId && h.rule === best.rule)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return {
    id: start?.id ?? `live-${best.subscriptionId}-${best.rule}`,
    personId: best.subscriptionId,
    rule: best.rule,
    since: start ? Date.parse(start.at) : now,
    dutyName: dutyName ?? '',
    alsoNotified: [],
    ackedBy: start && !start.undoneAt ? start.ackedBy : null,
    muted: best.muted,
  };
}

export const isRule = (r: AlertHistoryDto['rule']): r is RuleKey => r !== 'test' && r !== 'resolved';

/** GET /v1/me/alerts → history grouped into today and yesterday (the day of `now`, local time); tests and "alarm over" rows are left out */
export function historyFrom(alerts: AlertsDto, now: number): { today: AlarmHistoryItem[]; yesterday: AlarmHistoryItem[] } {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const todayStart = midnight.getTime();
  const yesterdayStart = todayStart - DAY;
  const rows = alerts.history
    .filter((h) => isRule(h.rule))
    .map((h): AlarmHistoryItem => ({
      id: h.id,
      at: Date.parse(h.at),
      personName: personName(h.subdomain),
      personId: h.subscriptionId,
      rule: h.rule as RuleKey,
      value: h.value,
      ackedBy: h.undoneAt ? null : h.ackedBy,
    }))
    .sort((a, b) => b.at - a.at);
  return {
    today: rows.filter((r) => r.at >= todayStart),
    yesterday: rows.filter((r) => r.at >= yesterdayStart && r.at < todayStart),
  };
}

/** one alarm of the history → timeline: start, every delivery (recipient × channel) and every click, oldest first */
export function timelineFrom(h: AlertHistoryDto): TimelineEvent[] {
  const events: TimelineEvent[] = [{ kind: 'start', at: Date.parse(h.at), value: h.value, arrow: '' }];
  for (const d of h.deliveries ?? []) {
    const state = d.status === 'delivered' || d.status === 'confirmed' ? 'delivered' : d.status;
    events.push({
      kind: 'delivery', at: Date.parse(d.at), who: d.recipient, channel: d.channel, state, error: d.error,
      ...(d.dueAt ? { fallback: { dueAt: Date.parse(d.dueAt) } } : {}),
    });
  }
  for (const e of h.events) {
    if (e.action === 'ack') events.push({ kind: 'ack', at: Date.parse(e.at), who: e.by, device: e.via ?? '' });
    else if (e.action === 'snooze') events.push({ kind: 'snooze', at: Date.parse(e.at), who: e.by, device: e.via ?? '' });
    else if (e.action === 'mute') events.push({ kind: 'mute', at: Date.parse(e.at), who: e.by, device: e.via ?? '' });
  }
  return events.sort((a, b) => a.at - b.at);
}

/** GET /v1/me/shifts → names on the grid, the running slot and the next one */
export function shiftsFrom(s: ShiftsDto): ShiftsView {
  const name = (id: string | null) => (id ? (s.recipients.find((r) => r.id === id)?.name ?? null) : null);
  // the night shift belongs to the day it starts: the running cell's `day` (YYYY-MM-DD) gives the grid row
  const dayIdx = (iso: string) => (new Date(`${iso}T12:00:00`).getDay() + 6) % 7;
  const nowUntil = Date.parse(s.now.until);
  return {
    enabled: s.enabled,
    dayStart: s.dayStart,
    nightStart: s.nightStart,
    nightReport: s.nightReport ?? false,
    week: s.week.map((w): [string | null, string | null] => [name(w.day), name(w.night)]),
    now: { who: name(s.now.recipientId), slot: s.now.slot, until: nowUntil, overridden: s.now.overridden },
    next: { who: name(s.next.recipientId), slot: s.next.slot, from: nowUntil, until: Date.parse(s.next.until) },
    nowDay: dayIdx(s.now.day),
    escalateMin: s.escalateMin,
    urgentAll: s.urgentAll,
  };
}
