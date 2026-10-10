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
  sensorDay: number;
  sensorDays: number;
  siteDay: number;
  pumpBattery: number;
  phoneBattery: number;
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
  plan: { name: string; until: number };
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
}

export interface AlarmHistoryItem {
  id: string;
  at: number;
  personName: string;
  rule: RuleKey;
  outcome: string;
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
