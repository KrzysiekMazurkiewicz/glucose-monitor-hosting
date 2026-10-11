import type { ActiveAlarm, AlarmHistoryItem } from './people';

/*
 * Delivery timeline of one alarm episode. A1 builds it from the sample data; A6 will read alert_deliveries and
 * alert_events from GET /v1/me/alerts. "Emergency SMS" follows the owner's decision of 10.10.2026: an SMS goes only
 * when the phone has not confirmed the push within 3 minutes.
 */

export const SMS_FALLBACK_MS = 3 * 60_000;

export type TimelineEvent =
  | { kind: 'start'; at: number; value: number | null; arrow: string }
  | { kind: 'push'; at: number; who: string; device: string; duty: boolean; delivered: boolean }
  | { kind: 'smsPlanned'; at: number; who: string }
  | { kind: 'sms'; at: number; who: string; phone: string }
  | { kind: 'ack'; at: number; who: string; device: string }
  | { kind: 'snooze'; at: number; who: string; device: string }
  /** "Mute this alarm": no repeats until the episode ends */
  | { kind: 'mute'; at: number; who: string; device: string }
  | { kind: 'end'; at: number; value: number; arrow: string }
  /**
   * live data: one delivery of the alarm (recipient × channel) with what the server knows about it (`error`: why it failed or was skipped, e.g.
   * notifications_off – the phone got the alarm with its notifications off); `fallback` = backup after the phone with the app (B11: Telegram, SMS): waits
   * until `dueAt` for the phone to confirm, then goes or is skipped (`error`: phone_confirmed, handled, over, channel_off …)
   */
  | { kind: 'delivery'; at: number; who: string; channel: 'push' | 'sms' | 'email' | 'telegram'; state: 'delivered' | 'sent' | 'failed' | 'skipped' | 'waiting'; fallback?: { dueAt: number }; error?: string | null };

/** the running alarm as of `now`: pushes, the emergency SMS (planned or sent) and this phone's action */
export function activeTimeline(
  alarm: ActiveAlarm,
  value: number,
  arrow: string,
  now: number,
  me: { name: string; device: string },
  action: { kind: 'ack' | 'snooze'; at: number } | null,
  devices: Record<string, string> = {},
  unconfirmed = 'Babcia Ela',
): TimelineEvent[] {
  const s = alarm.since;
  const events: TimelineEvent[] = [{ kind: 'start', at: s, value, arrow }];
  // the on-call person first, then the viewer and everybody else; the sample's unconfirmed phone is the one that gets the emergency SMS
  const order = [alarm.dutyName, me.name, ...alarm.alsoNotified].filter((n, i, a) => a.indexOf(n) === i);
  for (const who of order) {
    events.push({ kind: 'push', at: s, who, device: devices[who] ?? who, duty: who === alarm.dutyName, delivered: who !== unconfirmed });
  }
  const smsAt = s + SMS_FALLBACK_MS;
  const handledBefore = action && action.kind === 'ack' && action.at < smsAt;
  if (!handledBefore && order.includes(unconfirmed)) {
    events.push(now >= smsAt ? { kind: 'sms', at: smsAt, who: unconfirmed, phone: '+48 ••• ••• 214' } : { kind: 'smsPlanned', at: smsAt, who: unconfirmed });
  }
  if (action) events.push({ kind: action.kind, at: action.at, who: me.name, device: me.device });
  return events.sort((a, b) => a.at - b.at);
}

/** a finished episode from the history list */
export function pastTimeline(item: AlarmHistoryItem): TimelineEvent[] {
  return [
    { kind: 'start', at: item.at, value: 64, arrow: '↘' },
    { kind: 'push', at: item.at, who: 'Tomek', device: 'Pixel Tomka', duty: true, delivered: true },
    { kind: 'ack', at: item.at + 2 * 60_000, who: 'Tomek', device: 'Pixel Tomka' },
    { kind: 'end', at: item.at + 24 * 60_000, value: 86, arrow: '↗' },
  ];
}
