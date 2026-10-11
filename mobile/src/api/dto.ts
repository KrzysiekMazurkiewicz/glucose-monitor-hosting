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

/** POST /v1/app/pair/check – whose family the code is from (B8) */
export interface PairingPreviewDto {
  /** the account owner's name on the family list (no e-mail) */
  family: string;
  /** this phone's name on the family list */
  recipientName: string;
  people: { subdomain: string }[];
  expiresAt: Iso;
}

/** GET /v1/care/me – a caregiver's phone: who it is on the family list and whose alarms it gets */
export interface CaregiverMeDto {
  recipient: { id: string; name: string; locale: string | null; units: 'mg/dl' | 'mmol' | null; enabled: boolean };
  family: string;
  people: { subscriptionId: string; subdomain: string }[];
}

/** POST /v1/me/alerts/recipients/{id}/app-pairing – a code for the own phone of a person on the list (B8) */
export interface PairingCodeDto {
  recipientId: string;
  /** XXXX-XXXX-XX */
  code: string;
  expiresAt: Iso;
}

/** GET /v1/me/devices → items[] (the fields the app reads): phones of the account, the caregivers' with their person */
export interface AccountPhoneDto {
  id: string;
  label: string | null;
  role: 'owner' | 'caregiver';
  recipientId?: string | null;
  recipientName?: string | null;
  alarms: boolean;
  lastSeenAt: Iso;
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
  /** GET only: the last test alarm of the account on this phone (servers before 0.4: missing) */
  lastTest?: LastTestDto | null;
}

/** queued → sent → delivered (the phone confirmed it) → confirmed ("On it"); failed / skipped / missed = it did not reach this phone */
export interface LastTestDto {
  id: string;
  at: Iso;
  status: 'queued' | 'sent' | 'delivered' | 'confirmed' | 'failed' | 'skipped' | 'missed';
  updatedAt: Iso;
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
  /** mg/dL for glucose rules, minutes, hours, % or mg/dL/min × 10 (`unit`) */
  threshold: number;
  telegram: boolean;
  email: boolean;
  sms: boolean;
  push: boolean;
  /** free in every plan (no_data, urgent_low) */
  free: boolean;
  /** comes through quiet hours */
  breaksQuiet: boolean;
  unit: 'min' | 'mgdl' | 'rate' | 'h' | 'pct';
  min: number;
  max: number;
  /** the condition holds right now (an episode is on) */
  active: boolean;
  /** "Mute this alarm": the running episode does not repeat until it ends (servers before 0.4: missing) */
  muted?: boolean;
}

export interface AlertQuietDto {
  enabled: boolean;
  /** HH:MM in the person's time zone */
  start: string;
  end: string;
  muteLow: boolean;
}

export interface AlertPersonDto {
  subscriptionId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  quiet: AlertQuietDto;
  rules: AlertRuleDto[];
}

/** PUT /v1/me/alerts?subscriptionId=… – rules left out stay as they are; `telegram` and `email` are required for every rule sent */
export interface AlertsUpdateDto {
  rules?: { rule: AlertRule; enabled: boolean; threshold?: number; telegram: boolean; email: boolean; sms?: boolean; push?: boolean }[];
  quiet?: { enabled: boolean; start: string; end: string; muteLow?: boolean };
}

export interface AlertEventDto {
  action: 'ack' | 'undo' | 'snooze' | 'mute' | 'delivered';
  by: string;
  channel?: AlertChannelKind;
  via?: AlertChannelKind | 'panel';
  at: Iso;
}

export interface AlertDeliveryDto {
  recipientId: string | null;
  recipient: string;
  channel: AlertChannelKind;
  /** `waiting` = backup SMS waiting until `dueAt` for a phone with the app to confirm the alarm (B11) */
  status: 'sent' | 'delivered' | 'confirmed' | 'failed' | 'skipped' | 'waiting';
  error: string | null;
  at: Iso;
  updatedAt: Iso;
  /** backup SMS: when it goes / went; null or missing = a normal delivery */
  dueAt?: Iso | null;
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
  /** phones may change rules and quiet hours (a switch in the web panel); missing on older servers = allowed */
  appEdit?: boolean;
  /** backup SMS: minutes the SMS waits for a phone with the app to confirm the alarm; 0 = at once; missing on older servers */
  smsFallbackMin?: number;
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

export type IceDiabetesType = 'type1' | 'type2' | 'other' | 'unspecified';

/** „pokazuj na karcie publicznej” dla każdej grupy pól (`doctor` = imię i telefon lekarza razem) */
export interface IcePublicFields {
  name: boolean;
  birthDate: boolean;
  diabetesType: boolean;
  helps: boolean;
  equipment: boolean;
  allergies: boolean;
  medications: boolean;
  doctor: boolean;
  contacts: boolean;
  notes: boolean;
}

export interface IceContact {
  name: string;
  relation: string;
  phone: string;
}

/** PUT /v1/me/ice: cała karta (serwer przycina teksty i normalizuje telefony) */
export interface IceCardInput {
  fullName: string;
  /** `YYYY-MM-DD` */
  birthDate: string | null;
  diabetesType: IceDiabetesType;
  helps: string;
  equipment: string;
  allergies: string;
  medications: string;
  doctorName: string;
  doctorPhone: string;
  contacts: IceContact[];
  notes: string;
  /** język karty w widoku publicznym */
  lang: 'pl' | 'en';
  publicFields: IcePublicFields;
}

/** to, co widzi obca osoba po linku (projekcja serwera: tylko grupy włączone, puste = null) */
export interface IcePublicCardDto {
  lang: 'pl' | 'en';
  name: string | null;
  birthDate: string | null;
  diabetesType: 'type1' | 'type2' | 'other' | null;
  helps: string | null;
  equipment: string | null;
  allergies: string | null;
  medications: string | null;
  doctor: { name: string; phone: string } | null;
  contacts: IceContact[];
  notes: string | null;
  updatedAt: Iso;
}

/** GET /v1/me/ice → items[] (Karta ICE) */
export interface IceCardDto {
  subscriptionId: string;
  subdomain: string;
  card: IceCardInput;
  saved: boolean;
  /** link for a stranger (paramedic); `active` false while the account waits for deletion */
  link: { url: string; createdAt: Iso | null; lastViewedAt: Iso | null; viewCount: number; active: boolean } | null;
  /** what a stranger sees on the link; null before the first save */
  preview: IcePublicCardDto | null;
}

/** PUT /v1/me/school: karta dla szkoły (progi w mg/dL) */
export interface SchoolCardInput {
  childName: string;
  className: string;
  condition: string;
  lowText: string;
  highText: string;
  glucagon: string;
  contacts: { name: string; phone: string }[];
  lowThreshold: number;
  highThreshold: number;
  showValue: boolean;
}

/** GET /v1/me/school → items[] (Pakiet szkolny) */
export interface SchoolCardDto {
  subscriptionId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  card: SchoolCardInput;
  saved: boolean;
  /** the teacher's link; after `expiresAt` it gives 404 and a new one is needed */
  link: { url: string; createdAt: Iso | null; viewedAt: Iso | null; expiresAt: Iso } | null;
}

export type JournalKind = 'meal' | 'insulin' | 'activity' | 'note' | 'hba1c';

/** GET /v1/me/journal → items[]: the family's own entries and (read-only) entries from Nightscout */
export interface JournalEntryDto {
  /** uuid of an own entry or `ns:<kind>:<epoch ms>` */
  id: string;
  source: 'own' | 'nightscout';
  editable: boolean;
  at: Iso;
  kind: JournalKind;
  title: string | null;
  carbs: number | null;
  insulin: number | null;
  minutes: number | null;
  value: number | null;
  note: string | null;
  tags: string[];
  response?: {
    meal?: { before: number; peak: number; peakAfterMin: number; rise: number; complete: boolean } | null;
    activity?: { before: number; lowest: number; drop: number; wentLow: boolean; complete: boolean } | null;
  };
}

/** GET /v1/me/journal?subscriptionId=…&days=… */
export interface JournalDto {
  subscriptionId: string;
  units: 'mg/dl' | 'mmol';
  items: JournalEntryDto[];
}

/** POST /v1/me/journal – required by kind: meal title or carbs, insulin, activity minutes or title, note note or title */
export interface JournalEntryInputDto {
  kind: JournalKind;
  at: Iso;
  title?: string | null;
  carbs?: number | null;
  insulin?: number | null;
  minutes?: number | null;
  note?: string | null;
}

export interface PeriodStatsDto {
  readings: number;
  expected: number;
  /** % of readings <54, 54–69, 70–180, 181–250, >250 mg/dL */
  bands: number[];
  mean: number | null;
  gmi: number | null;
  cv: number | null;
  activePct: number;
  hypos: { count: number; night: number; severe: number };
}

/** GET /v1/me/reports?subscriptionId=…&days=14|30|90 (the fields the app shows) */
export interface ReportDto {
  subscriptionId: string;
  units: 'mg/dl' | 'mmol';
  days: 14 | 30 | 90;
  stats: PeriodStatsDto;
  previous: PeriodStatsDto | null;
  /** 48 half-hours of the local day: percentiles [5, 25, 50, 75, 95] mg/dL or null */
  agp: (number[] | null)[];
  daily: { date: string; mean: number | null; tir: number | null; min: number | null; max: number | null }[];
  hba1c: { value: number; at: Iso } | null;
  insights: { code: string; tone: 'good' | 'warn' | 'info'; params: Record<string, string | number> }[];
}

/** forecast range of the AI preview in mg/dl: lower bound (P10), middle (P50), upper bound (P90) */
export interface MlPreviewRangeDto {
  p10: number;
  p50: number;
  p90: number;
}

/** one result of the AI forecast preview (experiment); `ok: false` = no forecast, with the server's reason */
export interface MlPreviewDto {
  ok: boolean;
  /** time of the forecast (ms, 5-min grid) */
  t?: number;
  /** the sensor reading the forecast starts from (mg/dl) */
  cgm?: number;
  noc?: boolean;
  prognoza?: { '30': MlPreviewRangeDto; '60': MlPreviewRangeDto };
  /** threshold of the rule (mg/dl) for the lower bound in 30 min */
  prog?: number;
  /** the model would warn now */
  ponizej_progu?: boolean;
  model?: string;
  powod?: string;
}

export interface MlPreviewItemDto {
  subscriptionId: string;
  enabled: boolean;
  preview: MlPreviewDto | null;
  at: string | null;
}

/** GET /v1/me/ml-preview: `available` = this account is on the server's list (otherwise no people, no card) */
export interface MlPreviewsDto {
  available: boolean;
  serverTime: string;
  items: MlPreviewItemDto[];
}
