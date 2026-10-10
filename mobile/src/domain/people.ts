import type { Reading, Units } from './glucose';

/* View models of the app screens. The API client (A2) maps GET /v1/me/glucose and /v1/care/* into these. */

export interface LoopInfo {
  app: string;
  at: number;
  iob: number;
  cob: number;
  basalRate: number;
  /** forecast in 30 min, mg/dL */
  forecast30: number | null;
}

export interface DeviceInfo {
  /** day of the current sensor (1 = first day); null when unknown */
  sensorDay: number | null;
  /** sensor life in days when known (sample data); the server does not say it */
  sensorDays: number | null;
  siteDay: number | null;
  pumpBattery: number | null;
  phoneBattery: number | null;
}

export interface CareEvent {
  at: number;
  kind: 'meal' | 'insulin';
  label: string;
}

export interface Person {
  id: string;
  name: string;
  units: Units;
  readings: Reading[];
  loop: LoopInfo | null;
  device: DeviceInfo | null;
  /** 14-day numbers: time in range %, GMI %, below 70 % */
  stats14: { tir: number; gmi: number; below70: number } | null;
  events: CareEvent[];
  /** plan of the person (sample data); null when the screen does not know it */
  plan: { name: string; until: number } | null;
  /** the server could not read this person's Nightscout lately */
  unreachable?: boolean;
}

export type RuleKey = 'no_data' | 'urgent_low' | 'low' | 'high' | 'fast_drop' | 'loop_stale' | 'sensor_ending' | 'phone_battery';

export interface ActiveAlarm {
  id: string;
  personId: string;
  rule: RuleKey;
  since: number;
  /** who is on call now */
  dutyName: string;
  /** others who got it too */
  alsoNotified: string[];
  /** who pressed "On it" for this episode (live data); null when nobody did or it was undone */
  ackedBy?: string | null;
  /** "Mute this alarm": no repeats until the episode ends (live data) */
  muted?: boolean;
}

export interface AlarmHistoryItem {
  id: string;
  at: number;
  personName: string;
  /** the person's id (live data): their unit for the value */
  personId?: string;
  rule: RuleKey;
  /** mg/dL at the start of the alarm, when the rule has one */
  value?: number | null;
  /** who pressed "On it" (live data) */
  ackedBy?: string | null;
  /** ready-made line (sample data) */
  outcome?: string;
}

/** on-call rota as the screens show it: names, Monday first */
export interface ShiftsView {
  enabled: boolean;
  /** HH:MM when the day and the night slot start */
  dayStart: string;
  nightStart: string;
  /** the on-call person gets a night report in the morning */
  nightReport: boolean;
  week: [string | null, string | null][];
  /** `overridden`: a one-off swap holds the running slot */
  now: { who: string | null; slot: 'day' | 'night'; until: number; overridden: boolean };
  next: { who: string | null; slot: 'day' | 'night'; from: number; until: number };
  /** grid row (Monday = 0) of the running slot */
  nowDay: number;
  escalateMin: number;
  urgentAll: boolean;
}

export interface Recipient {
  id: string;
  name: string;
  role: string;
  isOwner: boolean;
  appDevice: string | null;
  sms: boolean;
  email: boolean;
}

export interface PhoneDevice {
  id: string;
  name: string;
  owner: string;
  role: 'owner' | 'caregiver';
  lastSeen: number;
  thisPhone: boolean;
}
