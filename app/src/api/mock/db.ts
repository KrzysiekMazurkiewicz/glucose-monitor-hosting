import type {
  AapsBuildWindowDto,
  AdminCustomerDto,
  AdminLimitValues,
  AdminEventDto,
  BackupsDto,
  BillingMode,
  ExportDto,
  InstanceDto,
  InvoiceDto,
  PromoCodeDto,
  SchoolCardInput,
  AppDeviceStatusDto,
  IceCardInput,
  IcePublicFields,
  PaymentMethodType,
  Role,
  SubscriptionDto,
  JournalEntryDto,
  TherapyProfileDto,
  VisitQuestionDto,
} from '../types';
import type { MockAaps } from './aaps';
import type { MockMeds } from './meds';
import type { MockSupplies } from './gear';
import type { MockAlerts } from './alerts';
import type { MockOnboarding } from './onboarding';

import type { MockModes } from './modes';
import type { HostBackupPanelDto } from '../types';
import type { MockShareLink, MockShifts } from './care';
import type { MockConsole } from './adminConsole';
import type { CatalogPlan } from './catalog';
import { CLOSED_REGIONS, REGION_COUNTRIES } from '@/lib/countries';

export interface MockFlags {
  /** every call fails with a network error (TypeError-like) */
  offline: boolean;
  /** provisioning stays on the "container" step */
  provisionHold: boolean;
  /** provisioning fails on the "probe" step: rolling_back, then rolled_back (instance `failed`) */
  provisionFail: boolean;
  /** BLIK recurring available (backend BLIK_RECURRING_ENABLED) – otherwise manual_renewal */
  blikRecurring: boolean;
  /** capabilities report PayPal (off by default: the backend dropped PayPal) */
  paypal: boolean;
  /** capabilities still list BLIK for every currency (stale cache) – drives ?mock=blik-any-currency, the checkout/renew then answer 422 currency_not_supported_for_method */
  blikAnyCurrency: boolean;
  /** ?mock=no-methods: GET /v1/payment-methods answers an empty list (PAYMENT_METHODS empty) */
  noMethods: boolean;
  /** ?mock=csrf-stale: the next mutation meets an outdated CSRF token (403 csrf_invalid); like the real client, the mock refreshes the token and repeats ONCE → succeeds */
  csrfStale: boolean;
  /** ?mock=csrf-broken: the server keeps answering 403 csrf_invalid even after the refresh – the error reaches the UI (the client never loops) */
  csrfBroken: boolean;
  /** ?mock=session-expired: the session cookie dies before the next authenticated call → 401 invalid_token once, then the sign-in screen */
  expireSession: boolean;
  /** the "webhook" never arrives: a paid checkout stays unconfirmed (drives ?mock=confirming and the timeout message) */
  confirmHold: boolean;
  /** GET /v1/country/hint answers this country (`source: 'language'`); null = no hint. Undefined (a database saved by an older build) = PL. */
  countryHint?: string | null;
  /**
   * countries whose region does not take people yet, as country → region key (backend: `region_countries` rows of a `preparing` region): sign-up, checkout and
   * the correction of the country answer 409 `region_not_open` with that region. Undefined = DEFAULT_CLOSED_COUNTRIES.
   */
  closedCountries?: Record<string, string>;
  latencyMs: number;
  stepMs: number;
  /** delay between paying at the mock Stripe page and the "webhook" that confirms it */
  confirmMs: number;
}

export type CheckoutKind = 'initial' | 'renewal' | 'upgrade';

/** The mock "Stripe Checkout session". */
export interface CheckoutRec {
  id: string;
  kind: CheckoutKind;
  method: PaymentMethodType;
  planId: string;
  /** billing interval, so a catalog id (Plus) still resolves when the webhook lands */
  interval?: string;
  amountMinor: number;
  currency: string;
  billingMode: BillingMode;
  /** open → (customer pays) paid → (webhook after confirmMs) settled; or failed / canceled */
  status: 'open' | 'paid' | 'settled' | 'failed' | 'canceled';
  /** epoch ms at which the webhook lands; null while the session is open (or held forever by `confirmHold`) */
  confirmAt: number | null;
  /** subscription the session pays for (an account may hold several instances) */
  subscriptionId?: string;
}

/** a Nightscout instance of the account that is not the one in focus (`Db.subscription` / `Db.instance`) */
export interface InstanceSlot {
  subscription: SubscriptionDto;
  instance: InstanceDto | null;
  backups: BackupsDto['items'];
  provisioning: ProvisioningRec | null;
}

export interface MockAccount {
  id: string;
  email: string;
  locale: string;
  timezone: string;
  /** ISO 3166-1 alpha-2, null = none yet (undefined = a database saved by an older build) */
  country?: string | null;
  createdAt: string;
  /** false = signed up, the link from the confirmation e-mail not clicked yet (AUD-001); undefined = confirmed (seeded customers, older saved databases) */
  emailVerified?: boolean;
  /** when the last confirmation e-mail went out (ms) – the 60 s resend limit */
  verifyMailAt?: number;
  /** confirmation e-mails sent within the last hour (ms) – the 5 per hour limit */
  verifyMails?: number[];
  /** the 6-digit code in the latest confirmation e-mail (the demo "mailbox" shows it); wrong codes typed so far (5 = only the link works) */
  verifyCode?: string;
  codeFailures?: number;
  /** false = no password (signed up with links only, or confirmed in another browser); undefined = has one (seeded customers, older saved databases) */
  passwordSet?: boolean;
  /** when the current session came from a link or code from the e-mail (ms): for 15 min the password can be changed without the current one */
  emailAuthAt?: number;
}

export interface ProvisioningRec {
  startedAt: number;
  hold: boolean;
  fail: boolean;
}

export interface Db {
  version: 3;
  flags: MockFlags;
  /** `otp` = the session came from POST /admin/login (TOTP verified). An admin session without it gets 403 admin_2fa_required. */
  session: { email: string; role: Role; otp?: boolean } | null;
  account: MockAccount | null;
  subscription: SubscriptionDto | null;
  instance: InstanceDto | null;
  /** the account's other instances (backend: each is its own subscription); the mock keeps one "in focus" above and swaps on `subscriptionId` */
  others?: InstanceSlot[];
  /** subscription ids in order of creation (GET /me `instances` is oldest first) */
  instanceOrder?: string[];
  invoices: InvoiceDto[];
  /** journal entries per subscription (own entries only; Nightscout ones are synthetic) */
  journal?: Record<string, JournalEntryDto[]>;
  /** Leki i pomiary per subscription: medications, intakes and extra readings (src/api/mock/meds.ts); HbA1c stays in the journal */
  meds?: Record<string, MockMeds>;
  /** questions for the doctor per subscription */
  questions?: Record<string, VisitQuestionDto[]>;
  /** AAPS builds, keys and files per subscription (src/api/mock/aaps.ts) */
  aaps?: Record<string, MockAaps>;
  /** admin-set night window of the APK builder (GET/PUT /v1/admin/aaps/build-window); default = DEFAULT_BUILD_WINDOW */
  aapsWindow?: AapsBuildWindowDto;
  /** demo / tests: the builder is switched off or its runner is not ready (GET /me/aaps/builder: builderEnabled/available=false; keys and builds answer 503 builder_unavailable) */
  aapsBuilderOff?: boolean;
  /** demo: every AAPS version is listed with builderAvailable=false (no builder image) */
  aapsNoBuilderImage?: boolean;
  /** AAPS_BACKUP_REQUIRE_PASSWORD: the key backup needs the key's password (422 without it) */
  aapsBackupRequirePassword?: boolean;
  /** AAPS_ALLOW_CLIENT_VARIANT=false (the backend default): a build with variant `client` is a 422 on `variant` */
  aapsClientOff?: boolean;
  /** last manual refresh of the version list (ms): the shared throttle of POST /me/aaps/versions/refresh */
  aapsRefreshedAt?: number;
  /** profiles edited in the panel (PUT /v1/me/therapy/profile), per subscription */
  profiles?: Record<string, { profile: TherapyProfileDto; at: string }>;
  /** person settings per subscription (GET/PUT /v1/me/instance/preferences) */
  /** Źródła danych per subscription (the password is only "set", never kept in the mock) */
  dataSources?: Record<string, { kind: 'uploader' | 'linkup' | 'dexcomshare'; region: string | null; username: string | null; hasPassword: boolean; status: 'pending' | 'ok' | 'error'; errorCode: string | null; errorRegion: string | null; checkedAt: string | null; changedAt: string | null; staleMin?: number }>;
  /** Sprzęt i zapasy per subscription (stock at home, reminder, history) */
  supplies?: Record<string, MockSupplies>;
  /** Powiadomienia: rules per subscription, Telegram recipients of the account, history */
  alerts?: MockAlerts;
  /** Opieka › Tryby: modes and activations per subscription */
  modes?: MockModes;
  /** price list edits from the admin console (over the catalogue) — legacy shape, unused by the module editor */
  planEdits?: Record<string, { name?: string; priceMinor?: number; active?: boolean; intervalCount?: number; editedAt: string }>;
  /** live catalogue (GET /v1/plans and GET /v1/admin/plans). Missing = DEFAULT_CATALOG. */
  planCatalog?: CatalogPlan[];
  promoCodes?: PromoCodeDto[];
  /** Pakiet szkolny per subscription: the card and the teacher link token */
  school?: Record<string, { card: SchoolCardInput; token: string | null; tokenAt: string | null; viewedAt: string | null; expiresAt?: string | null }>;
  /** Karta ICE per subscription: the card, the emergency link token and its counters (no expiry: the card has to work from a printout years later) */
  ice?: Record<string, { card: IceCardInput & { publicFields: IcePublicFields }; token: string | null; linkCreatedAt: string | null; lastViewedAt: string | null; viewCount: number; updatedAt: string }>;
  /** admin: the QNAP backup manifest the mock serves (missing = a demo history); null = panel not configured */
  hostBackups?: HostBackupPanelDto | null;
  /** Dyżury of the account */
  shifts?: MockShifts;
  /** Udostępnianie: read-only links (token and PIN kept only in the mock) */
  share?: MockShareLink[];
  /** codes paid with, per account (once per account) */
  promoUsed?: string[];
  /** the account has had a free trial (backend: the internal free activation payment): another trial order is 409 trial_already_used (AUD-058) */
  trialUsed?: boolean;
  prefs?: Record<string, { journalToNs: boolean; nsValues: boolean; nsValuesConfirmedAt: string | null; readTherapy: boolean }>;
  backups: BackupsDto['items'];
  exports: Record<string, ExportDto & { readyAt: number }>;
  checkouts: Record<string, CheckoutRec>;
  provisioning: ProvisioningRec | null;
  idem: Record<string, { fingerprint: string; result: unknown }>;
  capacity: { total: number; taken: number; waitlist: number };
  /**
   * Technical bound of the field for PUT /v1/admin/settings/seats (the backend sends 1000; it is a guard against typos, not a hardware limit).
   * A number is returned as `seats.max` and enforced. `null` omits `max` (a server older than this contract)
   * and the write is still capped at MOCK_SEAT_HARDWARE.
   */
  seatMax: number | null;
  /** `seats.memoryBudget`: how many instances fit the node memory (a hint the panel warns with). Missing → MOCK_SEAT_MEMORY_BUDGET. */
  seatMemoryBudget?: number | null;
  /** `seats.frozen`: the server config has MAX_INSTANCES=0, so the effective total is 0 whatever the panel says. */
  seatsFrozen?: boolean;
  /** `seats.version`: bumped by every PUT (optimistic concurrency). Missing → 0. */
  seatsVersion?: number;
  waitlist: string[];
  /** country given with a waiting-list entry (POST /v1/waitlist `country`), by e-mail; the entry keeps the first one */
  waitlistCountry?: Record<string, string>;
  adminCustomers: AdminCustomerDto[];
  /** admin console state: special access grants, notes, logs (src/api/mock/adminConsole.ts) */
  adminConsole?: MockConsole;
  /** Saved instance limits (PUT /v1/admin/settings/limits). Missing → the defaults at version 1. */
  adminLimits?: { values: AdminLimitValues; version: number };
  /** Preview averages and whether free disk space can be measured. */
  limitsProbe?: 'measured' | 'assumed' | 'unknown';
  /** Role of the signed-in admin on the Settings screen. Support and Finance cannot write limits (403). */
  adminStaffRole?: 'owner' | 'support' | 'finance';
  events: AdminEventDto[];
  /** observable side-effect counters (used by tests to prove idempotency) */
  counters: {
    signups: number;
    checkouts: number;
    renewals: number;
    exports: number;
    restarts: number;
    waitlist: number;
    /** backend audit `instance_settings.alarms_disabled` (a low-glucose alarm was switched off in a checkout) */
    alarmAudits: number;
    /** backend audit `payment.refund_marked` */
    refundAudits: number;
    /** POST /v1/auth/logout calls (customer and admin) – the backend bumps token_version, every older token is dead */
    logouts?: number;
    /** 422 currency_not_supported_for_method answers (checkout + renew) */
    currencyRejections?: number;
    /** GET /v1/auth/csrf calls */
    csrfFetches?: number;
    /** mutations the mock rejected with 403 csrf_invalid (before the automatic single retry) */
    csrfRejections?: number;
    /** 401 invalid_token answers on authenticated calls */
    sessionRejections?: number;
  };
  /** mock payments registry for POST /admin/payments/{id}/mark-refunded: `refundHandledAt` null = not refunded yet */
  payments: Record<string, { subscriptionId: string; receivedOnAdminSuspended: boolean; refundHandledAt: string | null }>;
  /** TOTP codes already accepted by POST /admin/login (anti-replay, like the backend: a code works once) */
  usedTotp: string[];
  /** the (non-secret) CSRF double-submit token the mock "issued" with GET /v1/auth/csrf; null = no gh_csrf cookie yet */
  csrf?: string | null;
  seq: number;
  /** mock magic links: fingerprints (never the tokens themselves) of links that were already redeemed – they are one-time */
  usedLinks?: string[];
  /** Pierwsze kroki: hidden list, skipped steps, reported standalone mode, the one-off "all done" confirmation (src/api/mock/onboarding.ts) */
  onboarding?: MockOnboarding;
  /** Web Push: subscriptions of the account's devices (endpoint and label only; keys are not kept in the mock) */
  push?: { endpoint: string; device: string | null; createdAt: string }[];
  /** demo / tests: the server has no VAPID keys (GET /me/onboarding pushPublicKey=null; the app step counts the standalone mode) */
  pushOff?: boolean;
  /** demo / tests: PUSH_VAPID_* are incomplete or invalid (with `pushOff`): the panel says "Channel push: incomplete server configuration" */
  pushMisconfigured?: boolean;
  /**
   * phones with the GlucareHub app (GET /v1/me/devices). The mock "phone" answers a test: the push goes out a second after the request and a phone
   * that can confirm (lock-screen view on, app 0.2.2+) reports it at once – unless `mockSilent` (offline, put to sleep by Android)
   */
  appDevices?: (AppDeviceStatusDto & { mockSilent?: boolean })[];
}

/** every country of a region that is `preparing` (lib/countries: US and CA → `us-east`, migration 037), as country → region */
export const DEFAULT_CLOSED_COUNTRIES: Readonly<Record<string, string>> = Object.fromEntries(
  CLOSED_REGIONS.flatMap((region) => (REGION_COUNTRIES[region] ?? []).map((country) => [country, region])),
);

export const DEFAULT_FLAGS: MockFlags = {
  offline: false,
  provisionHold: false,
  provisionFail: false,
  blikRecurring: false,
  paypal: false,
  blikAnyCurrency: false,
  noMethods: false,
  csrfStale: false,
  csrfBroken: false,
  expireSession: false,
  confirmHold: false,
  latencyMs: 250,
  stepMs: 1400,
  confirmMs: 2500,
};

export function nextId(db: Db, prefix: string): string {
  db.seq += 1;
  return `${prefix}_${db.seq.toString(36).padStart(4, '0')}${Math.random().toString(36).slice(2, 6)}`;
}
