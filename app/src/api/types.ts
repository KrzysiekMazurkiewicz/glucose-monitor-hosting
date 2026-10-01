/**
 * DTOs exchanged with the backend. The wire shapes follow backend/openapi.yaml (all paths under /v1).
 * Types marked "MOCK-ONLY" describe features that have no backend endpoint yet ("brak w backendzie", see CONTRACT.md):
 * the mock adapter implements them, the http adapter rejects them locally with code `not_in_backend`.
 * Timestamps are ISO-8601 UTC strings, money is an integer in minor units (cents / grosze).
 */
import type { LangCode } from '@/config';

export type Iso = string;

/* ------------------------------------------------------------------ enums */

/** UI tier derived from the backend plan id (`trial-14d`, `standard-month-eur`, …). */
export type PlanTier = 'trial' | 'standard';
export type BillingPeriod = 'month' | 'year';
export type Currency = 'EUR' | 'PLN';
/** `paypal` is offered only when the capabilities report it (the openapi enum is card|blik – see CONTRACT.md). */
export type PaymentMethodType = 'card' | 'blik' | 'paypal';
/** openapi Subscription.billingMode / PaymentInfo.blikMode (renamed from automatic|manual_reminder). */
export type BillingMode = 'recurring' | 'manual_renewal';
/** UI-side units; the wire value is `mg/dl` | `mmol` (see units.ts helpers in buildCheckout). */
export type GlucoseUnits = 'mgdl' | 'mmol';
/** openapi InstanceSettings.dataSource – metadata only (never credentials, never an ENV of the container) */
export type DataSourceType = 'xdrip' | 'dexcom_share' | 'libre_link_up' | 'other';
/** openapi InstanceSettings.language (Nightscout LANGUAGE codes) */
export const NS_LANGUAGES = ['bg', 'cs', 'de', 'dk', 'el', 'en', 'es', 'fi', 'fr', 'he', 'hr', 'it', 'ko', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sv', 'tr', 'zh_cn', 'zh_tw'] as const;
export type NsLanguage = (typeof NS_LANGUAGES)[number];
export type Role = 'customer' | 'admin';

/* ----------------------------------------------- account state machine */

/** pending → active → past_due → suspended → deleted. The UI has no action that leads to `deleted`. */
export type AccountStatus = 'pending' | 'active' | 'past_due' | 'suspended' | 'deleted';

export const ACCOUNT_TRANSITIONS: Readonly<Record<AccountStatus, readonly AccountStatus[]>> = {
  pending: ['active', 'deleted'],
  active: ['past_due', 'suspended', 'deleted'],
  past_due: ['active', 'suspended', 'deleted'],
  suspended: ['active', 'deleted'],
  deleted: [],
};

export function canTransition(from: AccountStatus, to: AccountStatus): boolean {
  return ACCOUNT_TRANSITIONS[from].includes(to);
}

/** Why the account is suspended. Always present on the subscription; null unless status = suspended. */
export type SuspensionReason = 'payment' | 'admin';

/* ------------------------------------------------------ RFC 7807 problems */

export type ProblemCode =
  | 'validation_error'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'capacity_full'
  | 'subdomain_taken'
  | 'subdomain_invalid'
  | 'email_in_use'
  | 'idempotency_key_required'
  | 'idempotency_key_reuse'
  | 'idempotency_in_progress'
  | 'idempotency_key_invalid'
  | 'rate_limited'
  | 'suspended_by_admin'
  | 'not_suspended_by_admin'
  | 'transition_not_allowed'
  | 'subscription_exists'
  | 'not_manual_renewal'
  | 'renewal_not_allowed'
  | 'free_plan'
  | 'cancel_not_allowed'
  | 'plan_not_found'
  | 'subscription_not_found'
  | 'instance_not_running'
  | 'invalid_credentials'
  | 'invalid_token'
  | 'token_expired'
  | 'token_used'
  | 'admin_2fa_required'
  | 'totp_required'
  | 'method_not_available'
  | 'currency_not_supported_for_method'
  | 'invalid_instance_settings'
  | 'payment_not_found'
  | 'payment_not_received_on_admin_suspended'
  | 'instance_not_found'
  | 'deletion_not_allowed'
  | 'empty_body'
  | 'invalid_payload'
  | 'invalid_signature'
  | 'webhook_event_not_found'
  | 'not_in_review'
  /* client-side codes (never sent by the backend) */
  | 'network_error'
  | 'server_error'
  | 'not_in_backend'
  | 'unknown';

export interface FieldProblem {
  /** dotted path of the offending request field, e.g. "consents.terms" */
  field: string;
  code: string;
  message?: string;
}

/** application/problem+json (RFC 7807) with the extension members `code`, `errors`, `retryAfterSeconds`, `suspensionReason`, `reason`, `method`, `currency`, `allowedCurrencies`. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  code?: ProblemCode;
  errors?: FieldProblem[];
  retryAfterSeconds?: number;
  /** only on `suspended_by_admin` (409 on /v1/checkout and /v1/me/renew) */
  suspensionReason?: 'admin';
  /**
   * `subdomain_invalid` (422): why the subdomain was rejected – one of `SubdomainReason` minus `taken` (`too_short | too_long | invalid_chars | invalid_edges | reserved`).
   * Kept a plain string so a value added by the backend later still passes through (the UI falls back to the generic message).
   */
  reason?: string;
  /** `method_not_available` and `currency_not_supported_for_method` (422): the payment method the request asked for */
  method?: string;
  /** only `currency_not_supported_for_method`: the currency of the plan that the method does not support */
  currency?: string;
  /** only `currency_not_supported_for_method`: currencies the method accepts (BLIK → ["PLN"]) */
  allowedCurrencies?: string[];
}

/* ----------------------------------------------------------------- plans */

/** GET /v1/plans → items[]. One plan per tier × period × currency. */
export interface PlanDto {
  id: string;
  name: string;
  priceMinor: number;
  currency: string;
  interval: 'day' | 'week' | 'month' | 'year';
  intervalCount: number;
  maxInstances: number;
}

/** GET /v1/status (capacity comes from here – there is no /capacity). */
export interface StatusDto {
  status: 'operational';
  beta: boolean;
  capacity: { total: number; taken: number; free: number };
  instances: { online: number; offline: number };
}

/**
 * GET /v1/billing/capabilities (public, Cache-Control max-age=60). `paypal` is listed only when the server has PAYPAL_ENABLED=true;
 * `blikMode` is `recurring` only with BLIK_RECURRING_ENABLED (PLN). Prices and plans come from GET /v1/plans.
 */
export interface PaymentCapabilitiesDto {
  methods: PaymentMethodType[];
  /**
   * per method in `methods`: currencies (ISO 4217, alphabetical) the backend accepts it in = currencies of the active plans, BLIK only PLN,
   * e.g. `{card:[EUR,PLN], blik:[PLN]}`. May be empty. A method outside its list → 422 `currency_not_supported_for_method` (free plans are not checked).
   */
  currencies: Partial<Record<PaymentMethodType, string[]>>;
  blikMode: BillingMode;
  /** days before the end of the period on which reminder e-mails go out (manual_renewal), descending, default [7,3,1] */
  reminderDays: number[];
}

/* -------------------------------------------------------------- waitlist */

export interface JoinWaitlistRequest {
  email: string;
  planId?: string;
  locale: LangCode;
  consent: true;
}

/** 202 `{position}`; the e-mail is echoed back by the UI, not by the API. */
export interface WaitlistResultDto {
  position: number;
}

/* ------------------------------------------------------------ subdomains */

export type SubdomainReason = 'taken' | 'reserved' | 'too_short' | 'too_long' | 'invalid_chars' | 'invalid_edges';

/** GET /v1/subdomain/{name}/available */
export interface SubdomainCheckDto {
  name: string;
  available: boolean;
  reason?: SubdomainReason;
}

/* ------------------------------------------------------- auth / signup */

export interface SignupRequest {
  email: string;
  /** omitted = the account signs in with magic links only */
  password?: string;
  locale: LangCode;
  timezone: string;
  consents: { terms: true; privacy: true; healthData: true; termsVersion: string };
}

/** openapi Session: a Bearer token. In cookie mode the adapter ignores `token` (the backend would set the cookie). */
export interface SessionTokenDto {
  token: string;
  tokenType: 'Bearer';
  expiresAt: Iso;
}

export interface SignupResultDto {
  accountId: string;
  session: SessionTokenDto;
}

export interface LoginRequest {
  email: string;
  password: string;
}

/** POST /v1/admin/login – one step: e-mail + password + 6-digit TOTP (a code works only once, anti-replay) */
export interface AdminLoginRequest {
  email: string;
  password: string;
  totp: string;
}

/* ---------------------------------------------------------- checkout */

export type WireUnits = 'mg/dl' | 'mmol';

export interface CheckoutRequest {
  planId: string;
  subdomain: string;
  /** 12–64 printable ASCII, no spaces; never returned by the API */
  apiSecret: string;
  settings?: { units?: WireUnits; timezone?: string; language?: LangCode };
  /** `paypal` only when GET /v1/billing/capabilities lists it – otherwise 422 `method_not_available` */
  method?: PaymentMethodType;
  /** optional whitelist (unknown keys → 422); thresholds are in `instanceSettings.units ?? settings.units ?? 'mg/dl'` */
  instanceSettings?: InstanceSettingsDto;
}

/**
 * openapi InstanceSettings. Thresholds are ALWAYS interpreted in `units` (no silent conversion on the server): mg/dl 20–100 / 40–150 / 100–300 / 120–600,
 * mmol 1.1–5.5 / 2.2–8.3 / 5.6–16.6 / 6.7–33.3; order bgLow < bgTargetBottom < bgTargetTop < bgHigh (missing ones = Nightscout defaults 55/80/180/260 mg/dL).
 * alarmTimeagoWarn/Urgent: boolean | integer minutes 5–720; missing/true = Nightscout default (warn 15, urgent 30); warn < urgent required.
 */
export interface InstanceSettingsDto {
  units?: WireUnits;
  bgLow?: number;
  bgTargetBottom?: number;
  bgTargetTop?: number;
  bgHigh?: number;
  alarmHigh?: boolean;
  alarmLow?: boolean;
  alarmUrgentHigh?: boolean;
  alarmUrgentLow?: boolean;
  alarmTimeagoWarn?: boolean | number;
  alarmTimeagoUrgent?: boolean | number;
  language?: NsLanguage;
  dataSource?: DataSourceType;
}

export interface PaymentInfoDto {
  method: PaymentMethodType | 'none';
  provider: string | null;
  billingMode: BillingMode;
  /** BLIK only (recurring | manual_renewal), null for other methods */
  blikMode: BillingMode | null;
  amountMinor: number;
  currency: string;
  /** single redirect target (Stripe Checkout); null for a free plan */
  checkoutUrl: string | null;
}

export interface CheckoutResponseDto {
  subscriptionId: string;
  instanceId: string;
  status: 'pending';
  payment: PaymentInfoDto;
  instanceUrl: string;
}

/** openapi: enum [card, blik, paypal], default blik; availability = capabilities.methods (422 method_not_available), currency = capabilities.currencies[method] (422 currency_not_supported_for_method) */
export interface RenewRequest {
  method?: PaymentMethodType;
}

export interface RenewResponseDto {
  subscriptionId: string;
  payment: PaymentInfoDto;
}

/* ------------------------------------------------------ subscription etc. */

export interface SubscriptionPlanDto {
  id: string;
  name: string;
  priceMinor: number;
  currency: string;
  interval: string;
  intervalCount: number;
}

/** GET /v1/me/subscription */
export interface SubscriptionDto {
  id: string;
  status: AccountStatus;
  plan: SubscriptionPlanDto;
  billingMode: BillingMode;
  paymentMethod: 'card' | 'blik' | 'none' | 'paypal' | null;
  blikMode: BillingMode | null;
  currentPeriodEnd: Iso | null;
  nextBillingAt: Iso | null;
  cancelAtPeriodEnd: boolean;
  /** true when the customer has to pay by hand to extend (manual_renewal, price > 0) */
  renewalRequired: boolean;
  /** only while past_due */
  graceUntil: Iso | null;
  suspendedAt: Iso | null;
  /** ALWAYS present; `payment` | `admin` only while status = suspended, otherwise null */
  suspensionReason: SuspensionReason | null;
  /** only while suspended: the data is not deleted before this moment */
  dataRetainedUntil: Iso | null;
  deletionScheduled: boolean;
  deletionRequestedByCustomer: boolean;
}

export type InstanceState = 'online' | 'stopped' | 'waitlisted' | 'failed' | 'provisioning';
export type ProvisionStep = 'capacity' | 'mongo' | 'container' | 'probe' | 'finalize';

export interface InstanceDto {
  id: string;
  subdomain: string;
  url: string;
  state: InstanceState;
  healthy: boolean | null;
  lastHealthAt: Iso | null;
  memLimitMb: number;
  settings: Record<string, unknown>;
  /** present while the subscription is pending/provisioning/failed; there is no provisioning endpoint */
  provisioning: { step: ProvisionStep | null; failed: boolean; waitlisted: boolean } | null;
}

/**
 * GET /v1/me. openapi `required: [id,email,role,locale,timezone,createdAt,status,subscription,instance]` – every key is ALWAYS present;
 * `status`, `subscription` and `instance` can be null (no subscription / an admin with a 2FA session; the other /v1/me* answer an admin with 403).
 */
export interface MeDto {
  id: string;
  email: string;
  role: Role;
  locale: string;
  timezone: string;
  createdAt: Iso;
  status: AccountStatus | null;
  subscription: SubscriptionDto | null;
  instance: InstanceDto | null;
}

/** GET /v1/me/backups (no `type`, no `healthy`, no download link). */
export interface BackupsDto {
  retentionDays: number;
  lastBackupAt: Iso | null;
  items: { id: string; createdAt: Iso; sizeBytes: number }[];
}

export interface DeleteAccountResultDto {
  accepted: boolean;
  deleteAfter: Iso | null;
  note?: string;
}

export interface RestartResultDto {
  instanceId: string;
  accepted: boolean;
}

/** UI session view derived from GET /v1/me (AuthContext). */
export interface SessionDto {
  authenticated: boolean;
  email?: string;
  role?: Role;
}

/* ===================================================== MOCK-ONLY ("brak w backendzie") */

export interface ExportDto {
  id: string;
  status: 'queued' | 'ready' | 'failed';
  downloadUrl: string | null;
  expiresAt: Iso | null;
  createdAt: Iso;
}

export type InvoiceStatus = 'paid' | 'failed' | 'open' | 'void';

export interface InvoiceDto {
  id: string;
  number: string;
  issuedAt: Iso;
  amountMinor: number;
  currency: string;
  status: InvoiceStatus;
  method: PaymentMethodType | null;
  pdfUrl: string | null;
}

export interface ChangePlanRequest {
  planId: string;
  /** trial → paid upgrade needs a payment method */
  method?: PaymentMethodType;
}

export interface ChangePlanResultDto {
  subscription: SubscriptionDto;
  /** set when a payment is needed first (trial → paid): redirect to `payment.checkoutUrl` */
  payment: PaymentInfoDto | null;
}

export type ComponentCode = 'web' | 'instances' | 'payments' | 'mail' | 'backups';
export type ComponentState = 'operational' | 'degraded' | 'outage';
export type DayState = 'ok' | 'degraded' | 'outage';
export type LocalizedText = Partial<Record<LangCode, string>> & { en: string };

export interface IncidentDto {
  id: string;
  status: 'investigating' | 'monitoring' | 'resolved';
  startedAt: Iso;
  resolvedAt: Iso | null;
  title: LocalizedText;
  body: LocalizedText;
}

/** status page details that /v1/status does not provide (components, 30-day history, incidents) */
export interface StatusExtrasDto {
  overall: 'operational' | 'partial' | 'major';
  components: { code: ComponentCode; state: ComponentState }[];
  days: DayState[];
  measuredUptimePct: number;
  incidents: IncidentDto[];
}

export interface AdminMetricsDto {
  mrrMinorEur: number;
  customers: number;
  inTrial: number;
  pastDue: number;
  suspended: number;
  capacity: { total: number; taken: number; waitlist: number };
}

/** openapi AdminAccount.subscription.unrefundedPayments[] – `id` = payments.id (target of POST /v1/admin/payments/{id}/mark-refunded) */
export interface UnrefundedPaymentDto {
  id: string;
  amountMinor: number;
  currency: string;
  receivedAt: Iso;
}

/** POST /v1/admin/payments/{id}/mark-refunded → 200; idempotent (a repeat answers alreadyMarked=true with the same timestamp) */
export interface MarkRefundedResultDto {
  id: string;
  refundHandledAt: Iso;
  alreadyMarked: boolean;
}

/** UI row. Real source: GET /v1/admin/accounts (AdminAccount) mapped by the http adapter. */
export interface AdminCustomerDto {
  /** subscription id (target of /suspend and /unsuspend) */
  id: string;
  email: string;
  subdomain: string;
  plan: PlanTier;
  accountStatus: AccountStatus;
  suspendedByAdmin: boolean;
  billingMode: BillingMode | null;
  /** payments received while the account was suspended by an admin and not yet marked as refunded (oldest first) */
  unrefundedPayments: UnrefundedPaymentDto[];
  /** true ⇔ unrefundedPayments is not empty (openapi: a boolean, not an array) */
  paidWhileAdminSuspended: boolean;
  /** MOCK-ONLY columns (not in AdminAccount) */
  country: string | null;
  mrrMinorEur: number | null;
  instanceState: InstanceState | 'suspended' | null;
}

export type AdminStatusFilter = 'all' | 'active' | 'past_due' | 'suspended' | 'trial' | 'refund';

export interface AdminCustomersQuery {
  q?: string;
  status?: AdminStatusFilter;
}

export interface AdminEventDto {
  id: string;
  type: string;
  subject: string;
  occurredAt: Iso;
}
