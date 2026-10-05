import type { AlertHistoryDto, AlertPersonDto, AlertRecipientDto, AlertRule, AlertRuleDto } from '../types';

/* The backend's alert rules (backend/src/services/alerts.ts RULE_DEFS) for the mock. */

type Def = Pick<AlertRuleDto, 'enabled' | 'threshold' | 'min' | 'max' | 'unit' | 'email' | 'free' | 'breaksQuiet'>;
export const RULE_DEFS: Record<AlertRule, Def> = {
  no_data: { free: true, breaksQuiet: true, enabled: true, threshold: 20, min: 10, max: 120, unit: 'min', email: true },
  urgent_low: { free: true, breaksQuiet: true, enabled: true, threshold: 54, min: 40, max: 65, unit: 'mgdl', email: false },
  low: { free: false, breaksQuiet: false, enabled: true, threshold: 70, min: 55, max: 100, unit: 'mgdl', email: false },
  high: { free: false, breaksQuiet: false, enabled: true, threshold: 250, min: 140, max: 400, unit: 'mgdl', email: false },
  fast_drop: { free: false, breaksQuiet: false, enabled: false, threshold: 30, min: 15, max: 60, unit: 'rate', email: false },
  loop_stale: { free: false, breaksQuiet: false, enabled: true, threshold: 30, min: 15, max: 180, unit: 'min', email: false },
  sensor_ending: { free: false, breaksQuiet: false, enabled: true, threshold: 24, min: 2, max: 72, unit: 'h', email: true },
  phone_battery: { free: false, breaksQuiet: false, enabled: true, threshold: 20, min: 5, max: 50, unit: 'pct', email: false },
};
export const ALERT_RULES = Object.keys(RULE_DEFS) as AlertRule[];

export interface MockAlerts {
  rules: Record<string, Partial<Record<AlertRule, { enabled: boolean; threshold: number; telegram: boolean; email: boolean }>>>;
  quiet: Record<string, Omit<AlertPersonDto['quiet'], 'muteLow'> & { muteLow?: boolean }>;
  recipients: AlertRecipientDto[];
  history: AlertHistoryDto[];
  /** rules with an episode on, per subscription (demo) */
  active?: Record<string, AlertRule[]>;
  /** a Telegram link was opened: the next read shows the new recipient (the demo "pressed Start") */
  pendingLink?: boolean;
  /** when the link was created (ms): the onboarding list "joins" the demo recipient a few seconds later, so the invite stays visible for a moment */
  pendingLinkAt?: number;
  telegram?: boolean;
}

export const emptyAlerts = (): MockAlerts => ({ rules: {}, quiet: {}, recipients: [], history: [] });

export function personAlerts(a: MockAlerts, base: Pick<AlertPersonDto, 'subscriptionId' | 'instanceId' | 'subdomain' | 'running' | 'units'>): AlertPersonDto {
  const own = a.rules[base.subscriptionId] ?? {};
  const active = new Set(a.active?.[base.subscriptionId] ?? []);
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
        enabled: r?.enabled ?? d.enabled, threshold: r?.threshold ?? d.threshold, telegram: r?.telegram ?? true, email: r?.email ?? d.email, active: active.has(rule),
      };
    }),
  };
}
