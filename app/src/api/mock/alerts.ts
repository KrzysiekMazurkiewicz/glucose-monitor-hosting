import type { AlertChannelDto, AlertHistoryDto, AlertPersonDto, AlertRecipientDto, AlertRule, AlertRuleDto } from '../types';

/* The backend's alert rules (backend/src/services/alerts.ts RULE_DEFS) for the mock. */

type Def = Pick<AlertRuleDto, 'enabled' | 'threshold' | 'min' | 'max' | 'unit' | 'email' | 'sms' | 'push' | 'free' | 'breaksQuiet'>;
export const RULE_DEFS: Record<AlertRule, Def> = {
  no_data: { free: true, breaksQuiet: true, enabled: true, threshold: 20, min: 10, max: 120, unit: 'min', email: true, sms: true, push: true },
  urgent_low: { free: true, breaksQuiet: true, enabled: true, threshold: 54, min: 40, max: 65, unit: 'mgdl', email: false, sms: true, push: true },
  low: { free: false, breaksQuiet: false, enabled: true, threshold: 70, min: 55, max: 100, unit: 'mgdl', email: false, sms: true, push: true },
  high: { free: false, breaksQuiet: false, enabled: true, threshold: 250, min: 140, max: 400, unit: 'mgdl', email: false, sms: false, push: true },
  fast_drop: { free: false, breaksQuiet: false, enabled: false, threshold: 30, min: 15, max: 60, unit: 'rate', email: false, sms: false, push: true },
  loop_stale: { free: false, breaksQuiet: false, enabled: true, threshold: 30, min: 15, max: 180, unit: 'min', email: false, sms: false, push: true },
  sensor_ending: { free: false, breaksQuiet: false, enabled: true, threshold: 24, min: 2, max: 72, unit: 'h', email: true, sms: false, push: true },
  phone_battery: { free: false, breaksQuiet: false, enabled: true, threshold: 20, min: 5, max: 50, unit: 'pct', email: false, sms: false, push: true },
};

/** a recipient as the demo seeds write it: the channel fields (P15) may be missing – a Telegram recipient of the old kind */
export type MockRecipient = Pick<AlertRecipientDto, 'id' | 'name' | 'enabled' | 'createdAt'> & Partial<Pick<AlertRecipientDto, 'locale' | 'units' | 'isOwner' | 'channels'>>;

export const telegramChannel = (r: Pick<MockRecipient, 'id' | 'enabled' | 'createdAt'>): AlertChannelDto =>
  ({ id: `${r.id}-tg`, kind: 'telegram', address: null, label: null, priority: 10, enabled: r.enabled, verified: true, failed: false, createdAt: r.createdAt, verifyStatus: 'verified', verifySentAt: null, verifyDeadline: null });

/**
 * a channel as the demo stored it: demo data saved before the confirmations (AUD-006) has no `verifyStatus` – an unconfirmed e-mail / SMS of then gets the
 * transition period like the server's migration 056, the rest is confirmed; `noDevices` (AUD-026) is always there, like on the server (false unless set)
 */
function normChannel(c: AlertChannelDto): AlertChannelDto {
  const out = { ...c, noDevices: c.noDevices ?? false };
  if (out.verifyStatus) return out;
  const confirmed = out.verified || (out.kind !== 'sms' && out.kind !== 'email');
  return { ...out, verified: confirmed || out.verified, verifyStatus: confirmed ? 'verified' : 'grace', verifySentAt: null, verifyDeadline: null };
}
/** full DTO: a seed without channels is a person who joined on Telegram */
export function normRecipient(r: MockRecipient): AlertRecipientDto {
  return { locale: null, units: null, isOwner: false, ...r, channels: (r.channels ?? [telegramChannel(r)]).map(normChannel) } as AlertRecipientDto;
}
/** the channel may get alarms: a confirmed address, or a channel from before the confirmations in its transition period (AUD-006); push needs a device (AUD-026) */
export const deliverable = (c: AlertChannelDto) => c.enabled && !c.failed && !c.noDevices && (c.verifyStatus === 'verified' || c.verifyStatus === 'grace');
/** enabled recipients with at least one working channel */
export const reachable = (rs: MockRecipient[]) => rs.map(normRecipient).filter((r) => r.enabled && r.channels.some(deliverable));
export const ALERT_RULES = Object.keys(RULE_DEFS) as AlertRule[];

export interface MockAlerts {
  rules: Record<string, Partial<Record<AlertRule, { enabled: boolean; threshold: number; telegram: boolean; email: boolean; sms?: boolean; push?: boolean }>>>;
  quiet: Record<string, Omit<AlertPersonDto['quiet'], 'muteLow'> & { muteLow?: boolean }>;
  recipients: MockRecipient[];
  history: AlertHistoryDto[];
  /** rules with an episode on, per subscription (demo) */
  active?: Record<string, AlertRule[]>;
  /** a Telegram link was opened: the next read shows the new recipient (the demo "pressed Start") */
  pendingLink?: boolean;
  /** the link was made for an existing person (Telegram joins their channels) */
  pendingLinkFor?: string;
  /** when the link was created (ms): the onboarding list "joins" the demo recipient a few seconds later, so the invite stays visible for a moment */
  pendingLinkAt?: number;
  telegram?: boolean;
  /** the server has SMS (Twilio); missing = yes (Web Push: `db.pushOff`) */
  sms?: boolean;
  /** demo / tests: the server's Twilio variables are incomplete or invalid (together with `sms: false`; Web Push: `db.pushMisconfigured`) */
  smsMisconfigured?: boolean;
  /** SMS sent this month (the plan limit in the demo is 100) */
  smsUsed?: number;
  /**
   * confirmation codes of SMS channels (AUD-006), per channel id: wrong attempts and when the code went out. The demo code is always `123456` (the mock sends no SMS);
   * an e-mail channel is confirmed with the link token `demo-confirm.<channelId>` and unsubscribed with `demo-unsub.<channelId>`
   */
  codes?: Record<string, { attempts: number; sentAt: number }>;
  /** the SMS sender takes replies "1" / "2" (a phone number); missing / false = a named sender "GlucareHub", like production (PR-12) */
  smsReplies?: boolean;
  /** phones may change alarms (PUT /v1/me/alerts/app-edit); missing = yes */
  appEdit?: boolean;
  /** backup SMS wait in minutes (PUT /v1/me/alerts/sms-fallback); missing = 3 like the server */
  smsFallbackMin?: number;
  /** rules muted until the episode ends ("Mute this alarm" in the app), per subscription (demo) */
  muted?: Record<string, AlertRule[]>;
}

export const emptyAlerts = (): MockAlerts => ({ rules: {}, quiet: {}, recipients: [], history: [] });

export function personAlerts(a: MockAlerts, base: Pick<AlertPersonDto, 'subscriptionId' | 'instanceId' | 'subdomain' | 'running' | 'units'>): AlertPersonDto {
  const own = a.rules[base.subscriptionId] ?? {};
  const active = new Set(a.active?.[base.subscriptionId] ?? []);
  const muted = new Set(a.muted?.[base.subscriptionId] ?? []);
  // demo data saved before `muteLow` existed reads as "do not mute", like the backend migration 022
  const quiet = { muteLow: false, ...(a.quiet[base.subscriptionId] ?? { enabled: true, start: '22:00', end: '07:00' }) };
  return {
    ...base,
    timeZone: 'Europe/Warsaw',
    quiet,
    rules: ALERT_RULES.map((rule) => {
      const d = RULE_DEFS[rule];
      const r = own[rule];
      return {
        rule, ...d, breaksQuiet: d.breaksQuiet || (rule === 'low' && !quiet.muteLow),
        enabled: r?.enabled ?? d.enabled, threshold: r?.threshold ?? d.threshold, telegram: r?.telegram ?? true, email: r?.email ?? d.email, sms: r?.sms ?? d.sms, push: r?.push ?? d.push, active: active.has(rule),
        muted: active.has(rule) && muted.has(rule),
      };
    }),
  };
}
