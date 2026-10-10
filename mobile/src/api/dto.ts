/*
 * Shapes of the backend responses the app reads (subset of backend/openapi.yaml, same names as app/src/api/types.ts of the web panel).
 * Only the fields the screens use; the API client checks nothing else.
 */

export type Iso = string;
export type GlucoseDirection = 'DoubleUp' | 'SingleUp' | 'FortyFiveUp' | 'Flat' | 'FortyFiveDown' | 'SingleDown' | 'DoubleDown' | null;

/** POST /v1/app/auth/login | refresh */
export interface AppSessionDto {
  accessToken: string;
  accessExpiresAt: Iso;
  refreshToken: string;
  refreshExpiresAt: Iso;
  deviceId: string;
  role: 'owner' | 'caregiver';
}

/** GET /v1/app/device */
export interface AppDeviceDto {
  id: string;
  role: 'owner' | 'caregiver';
  platform: 'android' | 'ios';
  appId: string;
  label: string | null;
  appVersion: string | null;
  osVersion: string | null;
  locale: string | null;
  alarmsEnabled: boolean;
  pushTokenSet: boolean;
  createdAt: Iso;
  lastSeenAt: Iso;
}

export interface GlucoseTreatmentDto {
  at: number;
  kind: 'meal' | 'insulin' | 'activity' | 'note';
  carbs?: number;
  insulin?: number;
  minutes?: number;
  text?: string;
}

export interface GlucoseLoopDto {
  app: string;
  at: number;
  iob: number | null;
  cob: number | null;
  basalRate: number | null;
  basalMinutesLeft: number | null;
  /** mg/dL every 5 min from `at` (~30 min) */
  forecast: number[];
}

export interface GlucoseDeviceDto {
  uploaderBattery: number | null;
  pumpBattery: number | null;
  pumpReservoir: number | null;
  sensorStartedAt: number | null;
  siteChangedAt: number | null;
  insulinChangedAt: number | null;
}

export interface GlucoseStatsDto {
  readings: number;
  /** % of readings <54, 54–69, 70–180, 181–250, >250 mg/dL */
  bands: number[];
  mean: number | null;
  gmi: number | null;
}

/** GET /v1/me/glucose → items[] */
export interface GlucoseItemDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  unreachable: boolean;
  fetchedAt: Iso | null;
  readings: [number, number, GlucoseDirection][];
  treatments: GlucoseTreatmentDto[];
  loop: GlucoseLoopDto | null;
  device: GlucoseDeviceDto | null;
  stats14: GlucoseStatsDto | null;
}

export type AlertRule = 'no_data' | 'urgent_low' | 'low' | 'high' | 'fast_drop' | 'loop_stale' | 'sensor_ending' | 'phone_battery';
export type AlertChannelKind = 'telegram' | 'sms' | 'push' | 'email';

export interface AlertRuleDto {
  rule: AlertRule;
  enabled: boolean;
  threshold: number;
  /** the condition holds right now (an episode is on) */
  active: boolean;
}

export interface AlertPersonDto {
  subscriptionId: string;
  subdomain: string;
  rules: AlertRuleDto[];
}

export interface AlertEventDto {
  action: 'ack' | 'undo' | 'snooze' | 'delivered';
  by: string;
  channel?: AlertChannelKind;
  via?: AlertChannelKind | 'panel';
  at: Iso;
}

export interface AlertDeliveryDto {
  recipientId: string | null;
  recipient: string;
  channel: AlertChannelKind;
  status: 'sent' | 'delivered' | 'confirmed' | 'failed' | 'skipped';
  error: string | null;
  at: Iso;
  updatedAt: Iso;
}

export interface AlertHistoryDto {
  id: string;
  subscriptionId: string;
  subdomain: string;
  rule: AlertRule | 'test' | 'resolved';
  ofRule?: AlertRule | null;
  at: Iso;
  value: number | null;
  status: 'queued' | 'sent' | 'partial' | 'failed' | 'skipped';
  ackedAt: Iso | null;
  ackedBy: string | null;
  undoneAt: Iso | null;
  events: AlertEventDto[];
  deliveries?: AlertDeliveryDto[];
}

export interface AlertChannelDto {
  id: string;
  kind: AlertChannelKind;
  enabled: boolean;
}

export interface AlertRecipientDto {
  id: string;
  name: string;
  /** false = muted, or no channel works any more */
  enabled: boolean;
  isOwner: boolean;
  channels: AlertChannelDto[];
}

/** GET /v1/me/alerts */
export interface AlertsDto {
  recipients: AlertRecipientDto[];
  items: AlertPersonDto[];
  history: AlertHistoryDto[];
}

export interface ShiftCellDto {
  slot: 'day' | 'night';
  day: string;
  until: Iso;
  recipientId: string | null;
  overridden: boolean;
}

/** GET /v1/me/shifts */
export interface ShiftsDto {
  enabled: boolean;
  dayStart: string;
  nightStart: string;
  escalateMin: number;
  urgentAll: boolean;
  nightReport?: boolean;
  timeZone: string;
  recipients: { id: string; name: string; enabled: boolean }[];
  /** [0] = Monday; recipient ids */
  week: { day: string | null; night: string | null }[];
  now: ShiftCellDto;
  next: ShiftCellDto;
}

/** GET /v1/me (the fields the app reads) */
export interface MeDto {
  id: string;
  email: string;
  role: 'customer' | 'admin';
  locale: string | null;
}
