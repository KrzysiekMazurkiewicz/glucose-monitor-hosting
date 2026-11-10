/**
 * DTOs exchanged with the backend. The wire shapes follow backend/openapi.yaml (all paths under /v1).
 * Types marked "MOCK-ONLY" describe features that have no backend endpoint yet ("brak w backendzie", see CONTRACT.md):
 * the mock adapter implements them, the http adapter rejects them locally with code `not_in_backend`.
 * Timestamps are ISO-8601 UTC strings, money is an integer in minor units (cents / grosze).
 */
import type { LangCode } from '@/config';

export type Iso = string;

/* ------------------------------------------------------------------ enums */

/** openapi Plan.tier / Subscription.plan.tier. */
export type PlanTier = 'trial' | 'standard' | 'plus';
export type BillingPeriod = 'month' | 'year';
/** openapi prices and `suggestedCurrency`: EUR, PLN, USD. */
export type Currency = 'EUR' | 'PLN' | 'USD';
/**
 * openapi `method` enum (CheckoutRequest, renew, PaymentMethodInfo). Which of them are on offer is decided by GET /v1/payment-methods
 * (`paypal` only with PAYPAL_ENABLED); the front never hard-codes the list.
 */
export type PaymentMethodType = 'card' | 'blik' | 'paypal' | 'p24' | 'sepa_debit';
export const PAYMENT_METHOD_TYPES: readonly PaymentMethodType[] = ['card', 'blik', 'paypal', 'p24', 'sepa_debit'];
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
  /** 422 when a value is outside a server limit. PUT /v1/admin/settings/seats: `errors[].field` is `total`, `code` is `min`, `max` or `type` (`max` = above the technical bound 1000; a total below the taken seats is allowed). PUT /v1/admin/settings/limits and POST …/limits/preview: `errors[].field` is a limit name, `code` is `min`, `max` or `type`. Preview `accounts` above 1_000_000: `errors[{ field: 'accounts', code: 'max' }]`. */
  | 'validation_failed'
  /** 409 PUT /v1/admin/settings/limits and PUT /v1/admin/settings/seats: the `version` in the body is not the current one. `version` on the problem is the current one. */
  | 'stale_version'
  | 'unauthorized'
  | 'forbidden'
  /** 403: THIS subscription does not include the account-menu screen as a plan feature (`feature` = `screen_<key>`); checked by the server on every read and write of the screen's data */
  | 'screen_not_entitled'
  | 'not_found'
  | 'capacity_full'
  /** 409 POST /v1/signup, POST /v1/checkout, PUT /v1/me/country: the region of the country does not take people yet (US and CA); `country` and `region` on the problem. The answer is the waiting list (POST /v1/waitlist with `country`). */
  | 'region_not_open'
  /** 409 PUT /v1/me/country: the account has a country and a person; support changes it */
  | 'country_locked'
  /** 403 on every /v1/me/aaps* route: the region that holds this person's data does not offer the feature (`feature`, `region` on the problem). Not a plan matter: there is nothing to upgrade to. */
  | 'feature_not_in_region'
  | 'subdomain_taken'
  | 'subdomain_invalid'
  | 'email_in_use'
  /** AUD-001: the account's address is not confirmed yet – 409 on POST /checkout and /me/upgrade, 403 on POST /auth/login (after the right password) */
  | 'email_not_verified'
  /** 429 POST /auth/verify-email/resend more often than every 60 s or over 5 an hour (`retryAfterSeconds`) */
  | 'verification_resend_throttled'
  /** 422 POST /auth/verify-email/code: a wrong or expired code, or one from an older e-mail (`triesLeft`) */
  | 'verification_code_invalid'
  /** 429 POST /auth/verify-email/code after 5 wrong codes: only the link from the e-mail confirms the address now */
  | 'verification_code_locked'
  /** 403 PUT /me/password: the current password is wrong */
  | 'invalid_current_password'
  /** 403 PUT /me/password without the current password: the session is not a sign-in with an e-mail link from the last 15 minutes */
  | 'reauth_required'
  | 'idempotency_key_required'
  | 'idempotency_key_reuse'
  | 'idempotency_in_progress'
  | 'idempotency_key_invalid'
  | 'rate_limited'
  | 'suspended_by_admin'
  | 'not_suspended_by_admin'
  | 'transition_not_allowed'
  | 'subscription_exists'
  | 'instance_limit_reached'
  | 'outstanding_payment'
  /** 409 POST /v1/checkout: the account has already had a free trial (also removed, purged or moved to a paid plan); nothing is created (AUD-058) */
  | 'trial_already_used'
  | 'not_manual_renewal'
  | 'not_recurring'
  | 'push_not_configured'
  | 'renewal_not_allowed'
  | 'free_plan'
  | 'already_paid_plan'
  | 'upgrade_pending'
  | 'upgrade_not_allowed'
  | 'journal_entry_not_found'
  | 'journal_at_out_of_range'
  | 'question_not_found'
  | 'too_many_questions'
  | 'confirmation_required'
  | 'loop_detected'
  | 'attach_target_not_found'
  | 'meal_already_described'
  /** 403: this subscription (person) does not have the account-menu screen as a plan feature (`feature: screen_<key>`) */
  | 'screen_not_entitled'
  /** Leki i pomiary */
  | 'medication_not_found'
  | 'intake_not_found'
  | 'measurement_not_found'
  | 'medication_archived'
  | 'medication_in_use'
  | 'too_many_medications'
  | 'intake_duplicate'
  | 'measurement_duplicate'
  | 'meds_at_out_of_range'
  | 'meds_range_too_long'
  | 'cancel_not_allowed'
  | 'plan_not_found'
  | 'subscription_not_found'
  | 'instance_not_running'
  | 'invalid_credentials'
  | 'invalid_token'
  | 'csrf_invalid'
  | 'token_expired'
  | 'token_used'
  | 'admin_2fa_required'
  | 'totp_required'
  | 'method_not_available'
  | 'currency_not_supported_for_method'
  /** Plus with `interval=month` (checkout, upgrade, admin price cell) */
  | 'plus_yearly_only'
  /** price cell exists but the payment provider cannot charge it (422 on checkout and upgrade) */
  | 'price_not_purchasable'
  | 'invalid_instance_settings'
  | 'grant_not_found'
  /** 409 POST /v1/admin/grants and …/extend: an unpaid order, failed provisioning or a deletion the customer asked for (GDPR); nothing is saved */
  | 'grant_not_allowed'
  /** 409 POST /v1/admin/grants and …/extend: the client pays by card with a subscription at the payment provider, which a grant does not pause; nothing is saved */
  | 'grant_recurring_not_supported'
  | 'data_source_rejected'
  | 'check_throttled'
  | 'test_throttled'
  /** 404 POST /v1/me/devices/:id/test and DELETE /v1/me/devices/:id: no such phone with the app on this account (or it was disconnected) */
  | 'device_not_found'
  /** 409 POST /v1/me/devices/:id/test: the phone has not registered for push (Firebase) yet – opening the app on it does that */
  | 'push_not_registered'
  /** 409 POST /v1/me/alerts/recipients/:id/app-pairing: a code for the account owner (the owner signs in to the app with the password) */
  | 'pairing_owner'
  /** 409 POST /v1/me/alerts/recipients/:id/app-pairing: the person already has 3 phones with the app – disconnect one first */
  | 'caregiver_phone_limit'
  | 'telegram_unavailable'
  | 'recipient_not_found'
  /** P15: 20 recipients per account / 6 channels per recipient / unknown channel / the alarm of an action token is gone */
  | 'recipient_limit_reached'
  | 'channel_limit_reached'
  | 'channel_not_found'
  | 'alert_not_found'
  /** AUD-006: more than ALERT_TEST_DAILY_LIMIT tests a day (retryAfterSeconds); wrong SMS code (attemptsLeft); 5 wrong codes; no valid code; SMS confirmation on a server without Twilio */
  | 'test_daily_limit'
  | 'invalid_code'
  | 'code_locked'
  | 'code_expired'
  | 'sms_unavailable'
  /** 403 on the account screens that need a plan feature (`screen_<key>`): this subscription does not include the screen */
  | 'screen_not_entitled'
  /** Opieka › Tryby: 404 unknown or foreign mode, 409 name taken (case-insensitive), 409 at most 12 modes per person, 409 another mode was activated at the same moment */
  | 'mode_not_found'
  | 'mode_name_taken'
  | 'mode_limit_reached'
  | 'mode_conflict'
  | 'share_not_found'
  | 'backup_not_configured'
  | 'backup_manifest_invalid'
  | 'backup_not_found'
  | 'last_ok_backup'
  | 'backup_run_too_soon'
  | 'share_limit_reached'
  | 'pin_required'
  | 'pin_invalid'
  | 'pin_locked'
  | 'promo_invalid'
  | 'promo_exists'
  | 'promo_not_found'
  | 'aaps_not_eligible'
  | 'aaps_limit_reached'
  | 'aaps_build_active'
  | 'aaps_key_invalid'
  | 'aaps_build_not_found'
  | 'aaps_key_not_found'
  | 'aaps_key_in_use'
  | 'aaps_storage_full'
  | 'aaps_key_limit_reached'
  | 'aaps_builder_busy'
  | 'version_not_allowed'
  | 'versions_unavailable'
  | 'refresh_throttled'
  | 'download_expired'
  | 'aaps_window_invalid'
  | 'aaps_window_forbidden'
  | 'builder_unavailable'
  | 'payment_not_found'
  | 'payment_not_received_on_admin_suspended'
  /** 422 POST /v1/admin/clients/{id}/delete-account: `confirmEmail` is not the e-mail of the account */
  | 'confirm_mismatch'
  /** 409 POST /v1/admin/clients/{id}/delete-account: an admin account or one already deleted (`reason`) */
  | 'account_not_deletable'
  | 'instance_not_found'
  | 'empty_body'
  | 'invalid_payload'
  | 'invalid_signature'
  | 'webhook_event_not_found'
  | 'not_in_review'
  /** 409 POST /v1/admin/webhooks/{id}/retry: the event is not `failed` (any more) – also for the second of two clicks */
  | 'not_failed'
  /** 502 POST /v1/admin/webhooks/{id}/retry: the event threw again; the error is on the event (`attempts`, `lastError`) and it stays `failed` */
  | 'webhook_retry_failed'
  /* generic Fastify errors (backend/src/api/problem.ts): 400 malformed request, 413, 415 */
  | 'bad_request'
  | 'payload_too_large'
  | 'unsupported_media_type'
  /* 500: details only in the server log under the requestId from the X-Request-Id response header (openapi Problem.code) */
  | 'internal_error'
  /* 502: Stripe rejected the request or was unreachable (checkout, renew, upgrade, cancel) */
  | 'payment_provider_error'
  /** 403: this subscription's plan does not include the screen (`screen_<key>` feature); `feature` on the problem names it */
  | 'screen_not_entitled'
  /* client-side codes (never sent by the backend) */
  | 'network_error'
  | 'server_error'
  /** a code from an older UI build that the backend never sent (kept so stored/legacy references still type-check) */
  | 'deletion_not_allowed'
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
  /** client-side: value of the `X-Request-Id` response header (set by the HTTP adapter) – what a customer quotes to support; only meaningful for 5xx */
  requestId?: string;
  errors?: FieldProblem[];
  /** 422 `validation_failed` on PUT /v1/admin/settings/limits and POST …/limits/preview: bounds of the limit fields that failed. Not set for `accounts`. */
  bounds?: Partial<Record<AdminLimitField, AdminLimitBound>>;
  /** 409 `stale_version`: the limits version currently stored. */
  version?: number;
  retryAfterSeconds?: number;
  /** 403 `screen_not_entitled`: the missing plan feature, e.g. `screen_alerts`; 403 `feature_not_in_region`: the feature the region does not offer, e.g. `aaps_build` */
  feature?: string;
  /** 401 `pin_invalid` (Udostępnianie): PIN attempts left before the link locks */
  triesLeft?: number;
  /** 401 `pin_required` / `pin_invalid` (Udostępnianie): how many digits the PIN of this link has (6 for new links, 4 for links made before AUD-078) */
  pinLength?: number;
  /** 429 `pin_locked` (Udostępnianie): the third lock – the link stays off until its owner unlocks it (no `retryAfterSeconds`) */
  blocked?: true;
  /** 422 `invalid_code` (SMS confirmation of a recipient, AUD-006): wrong codes left before the code locks */
  attemptsLeft?: number;
  /** `instance_limit_reached`: how many instances the account holds now */
  current?: number;
  /** only 422 `aaps_key_invalid`: why the keystore was refused */
  cause?: 'not_keystore' | 'bad_password' | 'unsupported' | 'no_key';
  /** only `aaps_limit_reached`: when the daily limit resets (ISO, end of the account's local day) */
  resetsAt?: string;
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
  /** `instance_limit_reached` (409 on /v1/checkout): how many Nightscout instances one account may hold; `aaps_limit_reached`: builds per day; `aaps_key_limit_reached`: keys per person */
  limit?: number;
  /** only `region_not_open`: the country the server refused (ISO 3166-1 alpha-2, normalized) */
  country?: string;
  /** `region_not_open`: the region of that country (e.g. `us-east`); `feature_not_in_region`: the region that holds the person's data */
  region?: string;
}

/* ----------------------------------------------------------------- plans */

/** openapi PlanFeature. The contract has no `labelDe`; German UI uses `FEATURE_LABEL_DE` in `features/plans/offer.ts` (DE-1). */
export interface PlanFeatureDto {
  key: string;
  labelPl: string;
  labelEn: string;
}

/**
 * Rows of the backend `features` table (migrations/018_plan_catalog.sql). The API lists features only per plan, so a key
 * removed from every plan would vanish from the admin editor without this list.
 */
export const KNOWN_FEATURES: readonly PlanFeatureDto[] = [
  { key: 'aaps_build', labelPl: 'Budowanie AAPS', labelEn: 'AAPS build' },
  { key: 'backups', labelPl: 'Kopie zapasowe', labelEn: 'Backups' },
  { key: 'export', labelPl: 'Eksport danych', labelEn: 'Data export' },
  { key: 'support', labelPl: 'Wsparcie', labelEn: 'Support' },
];

/** openapi PlanPrice. `purchasable` is required: false means the cell is listed but cannot be bought. */
export interface PlanPriceDto {
  priceMinor: number;
  purchasable: boolean;
}

/** openapi Plan.prices — `prices[interval][currency].priceMinor`. A missing cell means no price. */
export interface PlanPricesDto {
  month?: Partial<Record<Currency, PlanPriceDto>>;
  year?: Partial<Record<Currency, PlanPriceDto>>;
}

/**
 * GET /v1/plans → items[]. One module (trial, standard, plus), not one row per currency.
 * Wire names are camelCase, exactly as in backend/openapi.yaml (`suggestedCurrency`, `sortOrder`, `priceMinor`).
 */
export interface PlanDto {
  id: string;
  name: string;
  description: string;
  tier: PlanTier;
  intervals: BillingPeriod[];
  sortOrder: number;
  recommended: boolean;
  /** length of the trial in days; null outside the trial plan */
  trialDays: number | null;
  maxInstances?: number;
  features: PlanFeatureDto[];
  prices: PlanPricesDto;
}

/** GET /v1/plans. `suggestedCurrency` is a hint (country / Accept-Language), not a lock. */
export interface PlansCatalogDto {
  suggestedCurrency: Currency;
  items: PlanDto[];
}

/** openapi Entitlement. `source` is plan | grant | retained. No date on the object — the paid period is `currentPeriodEnd`. */
export interface EntitlementDto {
  key: string;
  source: 'plan' | 'grant' | 'retained';
}

/** where the access of one person comes from: a grant wins; `trial` = free plan without a grant; `paid` = a paid plan; `retained` = only kept features; `none` = nothing */
export type AccessSource = 'grant' | 'trial' | 'paid' | 'retained' | 'none';

/**
 * openapi Access – the single source of truth about the plan state of one person (Start, Plan & invoices, First steps and screen locks all read it).
 * `tier` is what the person really has (a Plus grant → plus, a Hosting grant → standard), `until` the end of the grant / trial / paid period.
 */
export interface AccessDto {
  source: AccessSource;
  tier: PlanTier;
  until: Iso | null;
  features: { key: string; enabled: boolean; reason: 'plan' | 'grant' | 'retained' | 'not_included' }[];
}

/**
 * GET /v1/status (capacity comes from here – there is no /capacity). Public, the same for everyone (cached 30 s).
 * `status` / `components` come from instance probes and orchestrator heartbeats; `alerts` and `background` are listed only
 * once the orchestrator has reported. `outage` = most instances down or the whole orchestrator stopped.
 */
export interface StatusDto {
  status: ComponentState;
  beta: boolean;
  capacity: { total: number; taken: number; free: number };
  instances: { online: number; offline: number };
  components: { code: ComponentCode; state: ComponentState }[];
  checkedAt: Iso;
}

/**
 * GET /v1/version (public, no session). `version` is semver from backend/package.json.
 * `builtAt` is ISO 8601 or `null` when APP_BUILT_AT is empty (not the string `unknown`).
 * `commit` is 7–12 lowercase hex characters or `unknown`. `env` is a short NODE_ENV label or `unknown`.
 */
export interface SystemVersionDto {
  version: string;
  commit: string;
  builtAt: string | null;
  env: string;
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

/**
 * GET /v1/payment-methods[?currency=EUR] → `{items}` (public, Cache-Control max-age=60). Exactly one of `recurring` / `manualRenewal` is true.
 * `currencies` = currencies of the active plans narrowed by the method (BLIK, P24: PLN; SEPA Direct Debit: EUR; card, PayPal: any). With `?currency=` the
 * list holds only methods that accept that currency and `recurring` is the mode for that currency (BLIK recurring only in PLN).
 */
export interface PaymentMethodInfoDto {
  method: PaymentMethodType;
  currencies: string[];
  /** the provider renews the subscription */
  recurring: boolean;
  /** one-off payment + e-mail reminders; the customer renews by hand (POST /v1/me/renew) */
  manualRenewal: boolean;
}

/* -------------------------------------------------------------- waitlist */

export interface JoinWaitlistRequest {
  email: string;
  planId?: string;
  locale: LangCode;
  consent: true;
  /** where the person lives (ISO 3166-1 alpha-2): the demand per country before a region opens */
  country?: string;
}

/** 202 `{position}`; the e-mail is echoed back by the UI, not by the API. */
export interface WaitlistResultDto {
  position: number;
}

/** PUT /v1/me/country → 200 `{ country }`: the saved country, normalized (`UK` is `GB`) */
export interface CountryResultDto {
  country: string;
}

/** GET /v1/country/hint – where the visitor probably is (`CF-IPCountry`, then the region of `Accept-Language`); only a suggestion for the form, nothing is stored */
export interface CountryHintDto {
  country: string | null;
  source: 'ip' | 'language' | null;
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
  /** the country the user declared (ISO 3166-1 alpha-2). A country whose region does not take people yet (US, CA) → 409 `region_not_open`, no account. */
  country?: string;
  consents: { terms: true; privacy: true; healthData: true; termsVersion: string };
}

/**
 * openapi Session as it comes over the wire. The session itself is the httpOnly cookie `gh_session`; `token` is present only while the backend runs
 * with SESSION_BEARER_ENABLED=true (transition period). With SESSION_BEARER_ENABLED=false the body is `{tokenType:'cookie', expiresAt}`.
 */
export interface SessionTokenDto {
  token?: string;
  tokenType: 'Bearer' | 'cookie';
  expiresAt: Iso;
}

/** what the HTTP adapter hands to the UI: the transitional Bearer token is dropped on purpose – the front never stores or forwards it */
export type SessionInfoDto = Omit<SessionTokenDto, 'token'>;

/** POST /v1/auth/verify-email: `passwordReset` = the link was opened outside the browser of the sign-up and the password set before it is gone (AUD-001). Older backends: missing */
export type VerifyEmailResultDto = SessionInfoDto & { passwordReset?: boolean };

/** PUT /v1/me/password: `currentPassword` may be left out right after a sign-in with a link from the e-mail (15 min) */
export interface PasswordChangeRequest {
  currentPassword?: string;
  newPassword: string;
}

export interface SignupResultDto {
  accountId: string;
  /** always false: the address is confirmed by the link in the e-mail (POST /v1/auth/verify-email); until then no payment (409 `email_not_verified`). Older backends: missing */
  emailVerified?: boolean;
  session: SessionInfoDto;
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
  /** catalog id (`trial`, `standard`, `plus`) or a legacy price id (`standard-month-eur`, …) */
  planId: string;
  /** required when `planId` is a paid catalog id. Plus + `month` → 422 `plus_yearly_only`. */
  interval?: BillingPeriod;
  currency?: Currency;
  subdomain: string;
  /** 12–64 printable ASCII, no spaces; never returned by the API */
  apiSecret: string;
  settings?: { units?: WireUnits; timezone?: string; language?: LangCode };
  /** must be on the GET /v1/payment-methods list – otherwise 422 `method_not_available`; its currencies must contain the plan currency – otherwise 422 `currency_not_supported_for_method` */
  method?: PaymentMethodType;
  /** optional whitelist (unknown keys → 422); thresholds are in `instanceSettings.units ?? settings.units ?? 'mg/dl'` */
  instanceSettings?: InstanceSettingsDto;
  /** promo code – a discount on the first payment (422 promo_invalid) */
  promoCode?: string;
  /** the country of an account that has none yet (the server saves it); an account with a country ignores it. 409 `region_not_open` for US / CA. */
  country?: string;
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
  /** the promo code of this payment – `amountMinor` is already after the discount */
  promo?: { code: string; priceMinor: number; discountMinor: number } | null;
}

export interface CheckoutResponseDto {
  subscriptionId: string;
  instanceId: string;
  status: 'pending';
  payment: PaymentInfoDto;
  instanceUrl: string;
}

/** openapi: enum [card, blik, paypal, p24, sepa_debit], default blik; availability = GET /v1/payment-methods (422 method_not_available), currency (422 currency_not_supported_for_method) */
export interface RenewRequest {
  method?: PaymentMethodType;
  promoCode?: string;
}

export interface RenewResponseDto {
  subscriptionId: string;
  payment: PaymentInfoDto;
}

/* ------------------------------------------------------ subscription etc. */

export interface SubscriptionPlanDto {
  /** legacy price id when the order used one, otherwise the catalog id */
  id: string;
  name: string;
  priceMinor: number;
  currency: string;
  interval: string;
  intervalCount: number;
  tier?: PlanTier;
}

/** GET /v1/me/subscription */
export interface SubscriptionDto {
  id: string;
  status: AccountStatus;
  plan: SubscriptionPlanDto;
  /** entitlements stored on the subscription (not the live plan table). `retained` stays across a normal renewal. */
  entitlements: EntitlementDto[];
  /** the plan state as the server sees it; missing only on older backends (then `deriveAccess` in api/access.ts fills it from the other fields) */
  access?: AccessDto;
  billingMode: BillingMode;
  paymentMethod: PaymentMethodType | 'none' | null;
  blikMode: BillingMode | null;
  currentPeriodEnd: Iso | null;
  nextBillingAt: Iso | null;
  cancelAtPeriodEnd: boolean;
  /** true when the customer has to pay by hand to extend (manual_renewal, price > 0) */
  renewalRequired: boolean;
  /**
   * The automatic renewal ended at the payment provider (Stripe ended the subscription after failed charges, or the period ran out after a cancelled
   * renewal) and the status is suspended: the provider's portal cannot restart it, so paying is POST /v1/me/renew (a new checkout of the same
   * subscription, a method that renews automatically). Missing (older backends) = false.
   */
  providerSubscriptionEnded?: boolean;
  /** only while past_due */
  graceUntil: Iso | null;
  suspendedAt: Iso | null;
  /** ALWAYS present; `payment` | `admin` only while status = suspended, otherwise null */
  suspensionReason: SuspensionReason | null;
  /** only while suspended: the data is not deleted before this moment */
  dataRetainedUntil: Iso | null;
  deletionScheduled: boolean;
  deletionRequestedByCustomer: boolean;
  /**
   * Access granted by GlucareHub (admin console › Special access): the plan without payment. While it lasts the period end
   * does not make the subscription past_due, there are no payment reminders and `renewalRequired` is false.
   * `until` null = no end date. null / missing (older backends) = no active grant.
   */
  grant?: SubscriptionGrantDto | null;
}

/** why GlucareHub gave the access (the same reasons as the admin console, shown to the customer with a friendly label) */
export type SubscriptionGrantReason = 'tester' | 'foundation' | 'family' | 'compensation' | 'other';

export interface SubscriptionGrantDto {
  plan: 'hosting' | 'plus';
  until: Iso | null;
  grantedAt: Iso;
  /** missing on older backends */
  reason?: SubscriptionGrantReason;
  /** null / missing = the whole subscription; a list = only these instances (the other people of the subscription show their normal billing) */
  instanceIds?: string[] | null;
}

export type InstanceState = 'online' | 'stopped' | 'waitlisted' | 'failed' | 'provisioning';
/**
 * Provisioning saga (backend instances.provision_step, openapi AdminInstance.provisionStep):
 * capacity → mongo → container → probe → done (success). Failure: rolling_back (cleaning up) → rolled_back (cleaned up, instance `failed`). `null` = not started yet.
 */
export type ProvisionStep = 'capacity' | 'mongo' | 'container' | 'probe' | 'done' | 'rolling_back' | 'rolled_back';

export interface InstanceDto {
  id: string;
  subdomain: string;
  url: string;
  /** previous hostname, served in parallel until `legacyUntil`; both null when there is no transition */
  legacyHost: string | null;
  legacyUntil: Iso | null;
  state: InstanceState;
  healthy: boolean | null;
  lastHealthAt: Iso | null;
  memLimitMb: number;
  settings: Record<string, unknown>;
  /** present while the subscription is pending/provisioning/failed; there is no provisioning endpoint. openapi types `step` as a plain string – the UI tolerates values it does not know */
  provisioning: { step: ProvisionStep | null; failed: boolean; waitlisted: boolean } | null;
  /**
   * What the region that holds THIS person's data offers (openapi `Instance.regionFeatures`; a flag per feature, today only `aaps_build`). Nothing to do with the plan:
   * a feature that is `false` here is not shown at all (no menu row, no screen, no "upgrade"), and its routes answer 403 `feature_not_in_region`.
   * Optional because an older backend does not send it and gates nothing: a missing field, or a missing flag, means "offered".
   */
  regionFeatures?: Partial<Record<string, boolean>>;
}

/**
 * GET /v1/me. openapi `required: [id,email,role,locale,timezone,createdAt,status,suspendedAt,dataDeletionAt,subscription,instance]` – every key is ALWAYS present;
 * `status`, `subscription` and `instance` can be null (no subscription / an admin with a 2FA session; the other /v1/me* answer an admin with 403).
 */
export interface MeDto {
  id: string;
  email: string;
  /** the account's e-mail address is confirmed (link after sign-up or a sign-in link); false: no payment, no password sign-in, no e-mails with data. Older backends: missing (= confirmed) */
  emailVerified?: boolean;
  /** the account has a password; false: it signs in with e-mail links (signed up without one, or the address was confirmed in another browser). Older backends: missing */
  passwordSet?: boolean;
  role: Role;
  locale: string;
  timezone: string;
  /** the country of the account (ISO 3166-1 alpha-2) or null while it has none (accounts from before the field); an admin: null. Older backends: missing */
  country?: string | null;
  createdAt: Iso;
  status: AccountStatus | null;
  /** when the account was suspended (non-payment OR admin – one clock); null unless status = suspended */
  suspendedAt: Iso | null;
  /** earliest moment the data is deleted (= subscription.dataRetainedUntil); null unless status = suspended. Also set for a suspension by an admin (not indefinite). */
  dataDeletionAt: Iso | null;
  subscription: SubscriptionDto | null;
  instance: InstanceDto | null;
  /** every Nightscout instance of the account, oldest first (`subscription`/`instance` above = the main one); [] for admins. Older backends: missing */
  instances?: MeInstanceDto[];
}

/** one Nightscout instance of the account = its own subscription (GET /v1/me/instances) */
export interface MeInstanceDto {
  subscription: SubscriptionDto;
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

/** POST /v1/me/instance/remove – one person scheduled for purge; the session is unchanged. */
export interface RemoveInstanceResultDto {
  accepted: boolean;
  subscriptionId: string;
  deleteAfter: Iso | null;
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
  /** the country of the account (GET /v1/me `country`): null = none yet. Undefined for a guest. */
  country?: string | null;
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

/* ------------------------------------------------- trial → paid, payments */

/**
 * POST /v1/me/upgrade. Trial → a paid plan, or Standard → Plus yearly (same subscription, after the payment webhook).
 * Plus + `month` → 422 `plus_yearly_only`. A paid plan that is not Plus yearly → 409 `already_paid_plan`.
 */
export interface UpgradeRequest {
  planId: string;
  interval?: BillingPeriod;
  currency?: Currency;
  method?: PaymentMethodType;
  promoCode?: string;
}

export interface UpgradeResponseDto {
  subscriptionId: string;
  planId: string;
  payment: PaymentInfoDto;
}

/** GET /v1/me/payments → items (newest first, provider payments only) */
export interface PaymentDto {
  id: string;
  subscriptionId: string | null;
  kind: string;
  method: string | null;
  amountMinor: number;
  currency: string;
  /** `pending` = being checked by support */
  status: 'succeeded' | 'failed' | 'refunded' | 'pending';
  periodStart: Iso | null;
  periodEnd: Iso | null;
  createdAt: Iso;
  /** Stripe-hosted invoice page (https). null / missing = no invoice for this payment (one-off BLIK / P24 payments, older payments). */
  invoiceUrl?: string | null;
  /** direct PDF of that invoice (https), when Stripe provides one */
  invoicePdfUrl?: string | null;
}

/* ------------------------------------------------------------- glucose */

export type GlucoseDirection = 'DoubleUp' | 'SingleUp' | 'FortyFiveUp' | 'Flat' | 'FortyFiveDown' | 'SingleDown' | 'DoubleDown' | null;
/** [epoch ms, mg/dL, direction] – oldest first */
export type GlucoseReading = [number, number, GlucoseDirection];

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
  from: number;
  to: number;
  readings: number;
  expected: number;
  /** % of readings <54, 54–69, 70–180, 181–250, >250 mg/dL */
  bands: number[];
  mean: number | null;
  gmi: number | null;
  cv: number | null;
  nights: { total: number; calm: number };
}

/**
 * A therapy event from Nightscout (GET /v1/me/glucose, 24 h, oldest first): `profile` – profile switch (`name`, `percent`, `minutes`;
 * 0 = until changed), `target` – temporary target (`low`/`high` mg/dL, `minutes`, `reason`; 0 minutes without a range = cancelled),
 * `loop_off` – the loop disabled or suspended (`minutes`, `reason`).
 */
export interface GlucoseEventDto { at: number; kind: 'profile' | 'target' | 'loop_off'; name?: string; percent?: number; minutes?: number; low?: number; high?: number; reason?: string }

/** one Nightscout instance in GET /v1/me/glucose (values always mg/dL; `units` = how the instance shows them) */
export interface GlucoseItemDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  unreachable: boolean;
  fetchedAt: Iso | null;
  readings: GlucoseReading[];
  treatments: GlucoseTreatmentDto[];
  loop: GlucoseLoopDto | null;
  device: GlucoseDeviceDto | null;
  stats14: GlucoseStatsDto | null;
  /** the Start tile: alarms of 14 days delivered (sent / partial) and acknowledged ("On it"); older backends: missing */
  alerts14?: { delivered: number; acknowledged: number };
  /** basal for the chart: the profile's plan (minutes of the day in `timeZone`) and the loop's temp basals from 24 h; null without either. Older backends: missing */
  basal?: { timeZone: string; schedule: ProfileBlockDto[]; temps: { at: number; rate: number; minutes: number }[] } | null;
  /** therapy events of 24 h (profile switch, temporary target, loop off), led by the profile switches from before the window still in force; empty when reading the therapy is off. Older backends: missing */
  events?: GlucoseEventDto[];
}

/* ------------------------------------------------------------- journal */

export type JournalKind = 'meal' | 'insulin' | 'activity' | 'note' | 'hba1c';
export type ActivityIntensity = 'light' | 'moderate' | 'hard';

/** POST /v1/me/journal – a note in the journal (never sent to the pump or the loop) */
export interface JournalEntryInput {
  kind: JournalKind;
  at: Iso;
  title?: string | null;
  carbs?: number | null;
  insulin?: number | null;
  minutes?: number | null;
  intensity?: ActivityIntensity | null;
  /** HbA1c in % */
  value?: number | null;
  tags?: string[];
  note?: string | null;
  /** meal only: the time of a meal from the loop (Nightscout) this entry describes – name, tags, note; carbs count from the loop */
  attachTo?: Iso | null;
}

export type JournalEntryPatch = Partial<Omit<JournalEntryInput, 'kind'>>;

export interface MealResponseDto {
  before: number;
  peak: number;
  peakAfterMin: number;
  after2h: number | null;
  rise: number;
  backAfterMin: number | null;
  complete: boolean;
}

export interface ActivityResponseDto {
  before: number;
  lowest: number;
  drop: number;
  lowestAfterMin: number;
  wentLow: boolean;
  complete: boolean;
}

export interface JournalEntryDto {
  /** uuid of an own entry, `ns:<kind>:<ms>` for a read-only Nightscout entry */
  id: string;
  source: 'own' | 'nightscout';
  editable: boolean;
  at: Iso;
  kind: JournalKind;
  title: string | null;
  carbs: number | null;
  insulin: number | null;
  minutes: number | null;
  intensity: ActivityIntensity | null;
  value: number | null;
  tags: string[];
  note: string | null;
  response?: { meal?: MealResponseDto | null; activity?: ActivityResponseDto | null };
  attachedTo?: Iso | null;
  /** a Nightscout meal described by an own entry: that entry's id (edit the description) */
  annotationId?: string;
  /** saving in Nightscout: none (off), pending (queued; `error` = the last failed attempt), synced */
  nightscout?: { state: 'none' | 'pending' | 'synced'; syncedAt: Iso | null; error: string | null };
}

export type DayPart = 'breakfast' | 'lunch' | 'dinner' | 'night';

export interface JournalSummaryDto {
  days: number;
  counts: Record<JournalKind, number>;
  carbsPerDay: number;
  insulinPerDay: number;
  activityMinutesPerDay: number;
  meals: { analysed: number; avgRise: number | null; avgPeakAfterMin: number | null; highPeakPct: number | null; byPart: { part: DayPart; count: number; avgRise: number | null }[] };
  activity: { analysed: number; avgDrop: number | null; wentLow: number };
  tags: { tag: string; count: number; avgRise: number | null }[];
  topRises: { id: string; at: Iso; title: string | null; carbs: number | null; rise: number; peak: number }[];
}

/** GET /v1/me/journal */
export interface JournalDto {
  subscriptionId: string;
  subdomain: string | null;
  units: 'mg/dl' | 'mmol';
  timeZone: string;
  from: Iso;
  to: Iso;
  items: JournalEntryDto[];
  summary: JournalSummaryDto;
  /** tags used on this instance (suggestions) */
  tags: string[];
}

/* ------------------------------------------------------------- meds and readings (Leki i pomiary) */

export type MedKind = 'insulin_rapid' | 'insulin_long' | 'oral' | 'other';
/** u = insulin units, mg, ml, tab = tablets */
export type MedUnit = 'u' | 'mg' | 'ml' | 'tab';
export type ReadingType = 'glucose' | 'weight' | 'blood_pressure' | 'ketones' | 'temperature';
export type GlucoseUnit = 'mg/dl' | 'mmol';
/** the unit a reading was entered in: glucose mg/dl | mmol, the other types have one fixed unit */
export type ReadingUnit = GlucoseUnit | 'kg' | 'mmhg' | 'mmol/l' | 'c';
/** the `kinds` filter of GET /v1/me/meds; HbA1c comes from the Journal (read-only here) */
export type MedsFilterKind = 'intake' | ReadingType | 'hba1c';

export interface MedicationDto {
  id: string;
  name: string;
  kind: MedKind;
  unit: MedUnit;
  defaultDose: number | null;
  archived: boolean;
  createdAt: Iso;
}
export interface MedicationInput {
  name: string;
  kind: MedKind;
  unit: MedUnit;
  defaultDose?: number | null;
}
export type MedicationPatch = Partial<MedicationInput> & { archived?: boolean };

/** POST /v1/me/meds/intakes – only `medicationId` = a quick save: now, with the default dose */
export interface IntakeInput {
  medicationId: string;
  at?: Iso;
  dose?: number;
  note?: string | null;
}
export interface IntakePatch {
  at?: Iso;
  dose?: number;
  note?: string | null;
}
export interface ReadingInput {
  type: ReadingType;
  at?: Iso;
  value: number;
  /** blood pressure only: the diastolic value */
  value2?: number | null;
  /** glucose only (default: the instance units) */
  unit?: GlucoseUnit;
  note?: string | null;
}
export interface ReadingPatch {
  at?: Iso;
  value?: number;
  value2?: number | null;
  unit?: ReadingUnit;
  note?: string | null;
}

export interface MedsIntakeItemDto {
  id: string;
  source: 'meds';
  kind: 'intake';
  at: Iso;
  medicationId: string;
  medication: { name: string; kind: MedKind; unit: MedUnit };
  dose: number;
  unit: MedUnit;
  note: string | null;
}
export interface MedsReadingItemDto {
  id: string;
  source: 'meds';
  kind: 'reading';
  type: ReadingType;
  at: Iso;
  /** blood pressure: systolic */
  value: number;
  value2: number | null;
  unit: ReadingUnit;
  /** glucose only: the value in mg/dL (converted once from mmol/L); the stored value is never rounded */
  valueMgdl: number | null;
  note: string | null;
}
/** HbA1c from the Journal (`source: 'journal'`): edit and delete go through /v1/me/journal */
export interface MedsHba1cItemDto {
  id: string;
  source: 'journal';
  kind: 'hba1c';
  at: Iso;
  /** HbA1c in % */
  value: number;
  note: string | null;
}
export type MedsItemDto = MedsIntakeItemDto | MedsReadingItemDto | MedsHba1cItemDto;

/** GET /v1/me/meds */
export interface MedsViewDto {
  subscriptionId: string;
  subdomain: string | null;
  units: GlucoseUnit;
  /** the person's time zone (IANA); every time in the API is UTC */
  timeZone: string;
  from: Iso;
  to: Iso;
  /** active first, archived last */
  medications: MedicationDto[];
  /** medication id → time of the last intake (the whole history) */
  lastIntakes: Record<string, Iso>;
  /** newest first, at most 1000 */
  items: MedsItemDto[];
  truncated: boolean;
}

/* ------------------------------------------------------------- reports */

export interface PeriodStatsDto extends GlucoseStatsDto {
  sd: number | null;
  activePct: number;
  hypos: { count: number; night: number; severe: number };
}

export type InsightCode = 'low_data' | 'tir_change' | 'hypo_change' | 'hypo_night' | 'low_time' | 'high_time' | 'breakfast_high' | 'meal_rise' | 'cv_high' | 'good';

export interface InsightDto {
  code: InsightCode;
  tone: 'good' | 'warn' | 'info';
  params: Record<string, number | string>;
}

export interface VisitQuestionDto {
  id: string;
  text: string;
  done: boolean;
  createdAt: Iso;
}

/** GET /v1/me/visit-questions – the questions alone, without the report (also for a person without the Reports screen: read-only, delete) */
export interface VisitQuestionsDto {
  subscriptionId: string;
  items: VisitQuestionDto[];
}

export interface DayProfileDto {
  date: string;
  mean: number | null;
  tir: number | null;
  min: number | null;
  max: number | null;
  hourly: (number | null)[];
}

/** GET /v1/me/reports */
export interface ReportDto {
  subscriptionId: string;
  subdomain: string | null;
  units: 'mg/dl' | 'mmol';
  timeZone: string;
  days: 14 | 30 | 90;
  from: Iso;
  to: Iso;
  dataSince: Iso | null;
  stats: PeriodStatsDto;
  previous: PeriodStatsDto | null;
  /** 48 half-hours of the local day: [p5, p25, p50, p75, p95] mg/dL or null */
  agp: ([number, number, number, number, number] | null)[];
  daily: DayProfileDto[];
  therapy: { carbsPerDay: number; insulinPerDay: number; activityMinutesPerDay: number; basalPerDay?: number | null; tddPerDay?: number | null; mealsAnalysed: number; avgMealRise: number | null };
  hba1c: { value: number; at: Iso } | null;
  insights: InsightDto[];
  questions: VisitQuestionDto[];
}

/* ------------------------------------------------- person settings, therapy */

/** GET/PUT /v1/me/instance/preferences */
export interface InstancePrefsDto {
  subscriptionId: string;
  /** journal entries are written to Nightscout (meals and insulin as text notes unless values are on) */
  journalToNightscout: boolean;
  /** carbs and insulin written as values (needs a confirmation; blocked while a loop is active) */
  valuesToNightscout: boolean;
  /** values really written (on, confirmed, no loop) */
  valuesActive: boolean;
  valuesConfirmedAt: Iso | null;
  /** read the Nightscout profile and the loop's temp basals */
  readTherapy: boolean;
  loop: { detected: boolean; app: string | null; lastSeenAt: Iso | null };
  sync: { pending: number; failing: number; lastSyncedAt: Iso | null };
}

export interface InstancePrefsUpdate {
  journalToNightscout?: boolean;
  valuesToNightscout?: boolean;
  confirmValues?: true;
  readTherapy?: boolean;
}

export interface ProfileBlockDto {
  /** minute of the day the block starts */
  min: number;
  value: number;
}

export interface TherapyProfileDto {
  name: string;
  units: 'mg/dl' | 'mmol';
  timezone: string | null;
  dia: number | null;
  basal: ProfileBlockDto[];
  /** g per 1 U */
  carbRatio: ProfileBlockDto[];
  /** mg/dL per 1 U */
  sens: ProfileBlockDto[];
  /** mg/dL */
  targetLow: ProfileBlockDto[];
  targetHigh: ProfileBlockDto[];
  startDate: number | null;
}

/** GET /v1/me/therapy */
export interface TherapyDto {
  subscriptionId: string;
  units: 'mg/dl' | 'mmol';
  timeZone: string;
  readTherapy: boolean;
  profile: TherapyProfileDto | null;
  profileAt: Iso | null;
  loop: GlucoseLoopDto | null;
  loopSeenAt: Iso | null;
  /** the profile can be edited in the panel (no loop – with a loop the profile belongs to AAPS / Loop) */
  profileEditable: boolean;
  /** the last change made in the panel and whether the orchestrator has written it to Nightscout yet */
  profileEdit: { state: 'pending' | 'synced'; error: string | null; requestedAt: Iso; syncedAt: Iso | null } | null;
  days: { date: string; bolus: number; carbs: number; basal: number | null; tdd: number | null }[];
  avg: { bolus: number; carbs: number; basal: number | null; tdd: number | null } | null;
  basalSource: 'loop' | null;
}

/** PUT /v1/me/therapy/profile – 30-minute blocks from 00:00; sensitivity and targets in mg/dL */
export interface ProfileInput {
  name?: string;
  /** required when the person uses a loop: the profile goes to Nightscout and the loop uses it only once activated there */
  confirmLoop?: true;
  dia: number;
  basal: ProfileBlockDto[];
  carbRatio: ProfileBlockDto[];
  sens: ProfileBlockDto[];
  targets: { min: number; low: number; high: number }[];
}

export interface ChangePlanRequest {
  planId: string;
  interval?: BillingPeriod;
  currency?: Currency;
  /** trial → paid upgrade needs a payment method */
  method?: PaymentMethodType;
}

export interface ChangePlanResultDto {
  subscription: SubscriptionDto;
  /** set when a payment is needed first (trial → paid): redirect to `payment.checkoutUrl` */
  payment: PaymentInfoDto | null;
}

export type ComponentCode = 'web' | 'instances' | 'alerts' | 'background';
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

/** status page details that /v1/status does not provide (30-day history, incidents) */
export interface StatusExtrasDto {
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
  /** the set-up of the service failed (AdminAccount `subscription.status` = `failed`): the customer waits for a Nightscout that does not exist. Missing on a backend that does not send the internal status */
  provisioningFailed?: boolean;
  /** the country of the account (AdminAccount `country`: ISO 3166-1 alpha-2, null = none yet) */
  country: string | null;
  /** the data region of the person of this subscription (AdminAccount `region`, e.g. `eu-central`; null = no person yet). Not the region of the country: a country never moves a person that exists */
  region: string | null;
  /** every person (live subscription) of the account, whatever the list is narrowed to (AdminAccount `peopleInAccount`): this many people "Delete account" removes */
  peopleInAccount: number;
  /** MOCK-ONLY columns (not in AdminAccount) */
  mrrMinorEur: number | null;
  instanceState: InstanceState | 'suspended' | null;
}

/**
 * The `status` of GET /v1/admin/accounts, counted by the server (AdminAccountsPage.counts has one sum per key). Each person has ONE of active / trial / granted / unpaid /
 * payment_failed / suspended / failed (or is still being set up); `past_due` = unpaid + payment_failed; `refund` overlaps the rest; `all` = every client with a subscription.
 */
export type AdminStatusFilter = 'all' | 'active' | 'trial' | 'granted' | 'past_due' | 'payment_failed' | 'unpaid' | 'suspended' | 'refund' | 'failed';

export interface AdminCustomersQuery {
  /** a piece of the account e-mail or of the subdomain of a person (the server searches; % _ \ mean themselves) */
  q?: string;
  status?: AdminStatusFilter;
  /** the data region of the person (`eu-central`); null/absent = every region */
  region?: string | null;
  /** only the row of this person (the client drawer) */
  subscriptionId?: string;
  /** listAdminCustomerPage only: `limit` ACCOUNTS from `offset` (max 200). listAdminCustomers reads every page */
  offset?: number;
  limit?: number;
}

/** GET /v1/admin/accounts (AdminAccountsPage): one page of accounts, the sums are counted by the server over all pages (count DISTINCT account_id) */
export interface AdminCustomersPageDto {
  /** every row (person) of the accounts on this page, newest account first */
  items: AdminCustomerDto[];
  /** accounts that match q, status and region: "shown X of N" */
  total: number;
  /** accounts per status, narrowed by q and region, not by status (the numbers on the status chips and the Overview tiles) */
  counts: Record<AdminStatusFilter, number>;
  /** accounts per region of the person, narrowed by q and status, not by region; `total` = in any region */
  regions: { total: number; items: { key: string; count: number }[] };
}

export interface AdminEventDto {
  id: string;
  type: string;
  subject: string;
  occurredAt: Iso;
}

/* ------------------------------------------------- AAPS app (build per person) – contract: src/api/AAPS-API.md */

export type AapsVariant = 'full' | 'client';
export type AapsAndroid = '12+' | '11' | '9-10' | '8' | '7' | 'unknown';
/** Status stored on the build and returned by the admin list. The customer payload adds `waiting_resources`. */
export type AapsStoredBuildStatus = 'queued' | 'building' | 'done' | 'error' | 'canceled';
/**
 * Customer build status. `waiting_resources` is computed by the API while the row stays `queued`
 * (`waitReason` says why). Older names stay: the API did not rename `building` / `done` / `error`.
 */
export type AapsBuildStatus = AapsStoredBuildStatus | 'waiting_resources';
export type AapsWaitReason = 'insufficient_memory' | 'outside_build_window';
/** where a running build is: in the queue → fetching the sources → compiling → signing → ready */
export type AapsBuildStage = 'queued' | 'fetch' | 'compile' | 'sign' | 'done';

export interface AapsVersionDto {
  version: string;
  /** stable = the newest stable, old = an older stable, test = a release candidate (shown only on request) */
  channel: 'stable' | 'old' | 'test';
  releasedAt: Iso | null;
  /** one line from the release notes */
  note: string;
  minAndroid: number;
  /**
   * Whether `AAPS_BUILDER_IMAGES` has a builder image for this version (a prefix such as `3.4` covers `3.4.2.0`).
   * Absent on an older backend: treat as available. `false` hides the version until the server flips the flag.
   */
  builderAvailable?: boolean;
  /** `null` when the version can be built. `no_builder_image` when it is listed but has no builder image. */
  unavailableReason?: 'no_builder_image' | null;
}

export interface AapsVersionsDto {
  /** when the list of tags was last fetched from the official repository */
  fetchedAt: Iso;
  versions: AapsVersionDto[];
}

export interface AapsKeyDto {
  id: string;
  name: string;
  origin: 'generated' | 'uploaded';
  createdAt: Iso;
  usedInBuilds: number;
  /** SHA-256 of the signing certificate, `AA:BB:…` */
  fingerprint: string;
  /** the key of the newest build */
  inUse: boolean;
}

export interface AapsFileDto {
  buildId: string;
  version: string;
  variant: AapsVariant;
  sizeMb: number;
  createdAt: Iso;
  expiresAt: Iso;
}

export interface AapsBuildDto {
  id: string;
  subscriptionId: string;
  version: string;
  variant: AapsVariant;
  keyId: string;
  keyName: string;
  status: AapsBuildStatus;
  /**
   * Why a `waiting_resources` build is not starting. `null` for every other status.
   * Absent on an older backend (then there is no wait to explain).
   */
  waitReason?: AapsWaitReason | null;
  /** Next start attempt, ISO 8601 UTC. `null` when the build is not waiting, or the next time is unknown. */
  nextAttemptAt?: Iso | null;
  /** How many times the host refused to start the build. `0` = no retry yet. Absent on an older backend. */
  attemptCount?: number;
  stage: AapsBuildStage;
  /** 0–100 while building */
  progress: number;
  createdAt: Iso;
  startedAt: Iso | null;
  finishedAt: Iso | null;
  /** while queued: own position (1 = next), builds running / waiting ahead, estimated start */
  queue: { position: number; running: number; waiting: number; etaStartAt: Iso } | null;
  etaFinishAt: Iso | null;
  /** minutes spent in the queue (after the start) */
  waitedMin: number | null;
  source: { repo: string; tag: string; commit: string; url: string } | null;
  file: { fileName: string; sizeMb: number; sha256: string; expiresAt: Iso } | null;
  /** countsToLimit = false when the failure was ours (does not use the daily limit) */
  error: { code: string; message: string; ref: string; countsToLimit: boolean } | null;
  /** sanitized log lines (no passwords, keys or tokens) */
  logs: { at: Iso; text: string; level: 'info' | 'ok' | 'error' }[];
}

export interface AapsStateDto {
  subscriptionId: string;
  /** AAPS makes sense only with a pump / loop; false → the screen explains why and links to People */
  eligible: boolean;
  /** therapy of the person as named in its settings (e.g. "Peny"), shown when not eligible */
  therapy: string | null;
  /** version reported by AAPS to Nightscout (devicestatus), null when unknown */
  installed: { version: string; seenAt: Iso } | null;
  latest: AapsVersionDto | null;
  /** queued or building, at most one per person */
  active: AapsBuildDto | null;
  /** the newest finished build (done, error or canceled) */
  last: AapsBuildDto | null;
  /** the newest successful build */
  lastDone: AapsBuildDto | null;
  /** daily build limit and storage are per account (all people together) */
  limits: { buildsToday: number; buildsPerDay: number; resetsAt: Iso; storageUsedMb: number; storageLimitMb: number; filesMax: number; fileDays: number };
  /** where the "file ready" notice goes (from the Notifications settings) */
  notify: ('email' | 'telegram')[];
  keys: AapsKeyDto[];
  files: AapsFileDto[];
  /** version of the consent text the build must confirm */
  consentVersion: string;
}

/**
 * Build window (night window of the APK builder) – admin sets it, customers only read it.
 * `enabled=false` = no window, builds start at once. `start`/`end` are "HH:MM" (24 h) in `timezone` (IANA); `end < start` = the window crosses midnight;
 * `days` = ISO weekdays 1 (Mon) … 7 (Sun) on which the window OPENS. Checked when a build starts; it never interrupts a running build.
 */
export interface AapsBuildWindowDto {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string;
  days: number[];
}

/** GET / PUT /v1/admin/aaps/build-window; `next_window_start` (ISO 8601 with offset) is computed by the backend – the UI never calculates it; null/absent = unknown */
export interface AapsBuildWindowAdminDto extends AapsBuildWindowDto {
  next_window_start?: Iso | null;
}

/** GET /v1/me/aaps/builder – read-only for customers */
export interface AapsBuilderDto {
  window: AapsBuildWindowDto;
  /** ISO 8601 with offset: when the nearest window opens (null when there is no window or it is unknown) */
  next_window_start: Iso | null;
  /** the builder is switched on at all (AAPS_BUILDER_ENABLED) */
  builderEnabled: boolean;
  /** switched on AND the runner / vault is ready; false → creating a key or a build answers 503 `builder_unavailable` */
  available: boolean;
  /** a window is open right now (a queued build can start); always true without a window */
  inWindow: boolean;
  queue: { running: number; waiting: number };
}

export interface AapsBuildRequest {
  subscriptionId: string;
  version: string;
  variant: AapsVariant;
  android: AapsAndroid;
  keyId: string;
  /** all three consents of `consentVersion` */
  consents: { version: string; accepted: [true, true, true] };
  /** notify by e-mail / Telegram when ready */
  notify: boolean;
}

/** a one-time link (10 min); qrPng = data:image/png;base64,… of the same link, or null */
export interface AapsDownloadDto {
  url: string;
  expiresAt: Iso;
  qrPng: string | null;
}

/* ------------------------------------------------- admin console (Panel admina) – contract: src/api/ADMIN-API.md */

/** GET /v1/admin/instances → items[] (+ live metrics where the backend has them; null = not measured) */
export interface AdminInstanceDto {
  id: string;
  /** owning account / subscription (to open the client) */
  accountId: string;
  subscriptionId: string | null;
  /** the e-mail of the owner of the account (null on a backend without the field) */
  email: string | null;
  subdomain: string;
  status: string;
  /** the label of the server (HOST_LABEL), else its id */
  hostId: string | null;
  /** the id of the server in the registry (HOST_ID); null on a backend without the field */
  serverId: string | null;
  /** the data region of this person; null on a backend without the field */
  region: string | null;
  memLimitMb: number | null;
  lastHealthAt: Iso | null;
  healthy: boolean | null;
  provisionStep: string | null;
  metrics: { cpuPct: number; ramMb: number; diskMb: number; reqPerMin: number; uptimePct: number } | null;
}

export interface AdminInstancesDto {
  capacity: { total: number; taken: number; waitlist: number };
  /** every live instance (not deleted), counted by the server: `items` has all of them too, read page after page */
  total: number;
  items: AdminInstanceDto[];
}

/** state of a server in the registry (`servers.status`) */
export type AdminRegistryStatus = 'pending' | 'active' | 'retired';

/** GET /v1/admin/servers → registry[]: the server registry, read-only (also servers with no instances) */
export interface AdminRegistryServerDto {
  /** the HOST_ID the instances of the server carry */
  id: string;
  region: string;
  status: AdminRegistryStatus;
  label: string | null;
  location: string | null;
  /** own limit of instances; null = none (only the global beta-seat limit applies) */
  maxInstances: number | null;
  /** instances that are not deleted */
  instances: number;
}

/** GET /v1/admin/servers */
export interface AdminNodeDto {
  /** HOST_ID of the server (what an instance carries in `serverId`); the fields from `id` to `maxInstances` are missing on a backend older than the regions */
  id?: string;
  /** the data region of the server in the registry */
  region?: string;
  /** null = the server is not in the registry */
  registryStatus?: AdminRegistryStatus | null;
  maxInstances?: number | null;
  name: string;
  spec: string;
  location: string;
  status: 'ok' | 'warn' | 'down';
  cpuPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  diskUsedGb: number;
  diskTotalGb: number;
  instances: number;
  reqPerMin: number;
  /** CPU % every 30 min over the last 24 h, oldest first */
  cpu24h: number[];
}

export interface AdminServersDto {
  nodes: AdminNodeDto[];
  /** the server registry, read-only; missing on a backend older than the regions */
  registry?: AdminRegistryServerDto[];
  /** average CPU of all nodes, every 30 min over 24 h */
  cpu24h: number[];
  /** what the disks hold (GB) */
  storage: { key: 'mongo' | 'backups' | 'apk' | 'system' | 'free'; gb: number }[];
}

/** GET /v1/admin/regions → items[]: counters of one data region (read-only) */
export interface AdminRegionDto {
  key: string;
  name: string;
  /** `preparing` = the region does not take people yet (waiting list) */
  status: 'active' | 'preparing';
  isDefault: boolean;
  servers: { active: number; total: number };
  /** instances that are not deleted, by status */
  people: { total: number; requested: number; waitlisted: number; provisioning: number; running: number; stopped: number; failed: number };
  /** accounts that have at least one person in the region */
  clients: number;
  /** `total` = the own limits of the active servers added up; 0 = no active server; null = a server without a limit of its own (the global beta-seat limit applies) */
  seats: { taken: number; total: number | null };
}

export interface AdminRegionsDto {
  items: AdminRegionDto[];
}

/** GET /v1/admin/activity */
export interface AdminActivityDto {
  activeToday: number;
  accounts: number;
  logins7d: number;
  linkOpens7d: number;
  alertsSent7d: number;
  /** active accounts per day, 30 days, oldest first */
  daily: { date: string; active: number }[];
  /** per subscription: last activity, logins in 7 days, logins per day for 14 days (oldest first) */
  perSubscription: Record<string, { lastSeenAt: Iso | null; logins7d: number; logins14: number[] }>;
}

export type AdminGrantPlan = 'hosting' | 'plus';
export type AdminGrantReason = 'tester' | 'foundation' | 'family' | 'compensation' | 'other';

/** GET /v1/admin/grants */
export interface AdminGrantDto {
  id: string;
  subscriptionId: string;
  email: string;
  name: string;
  plan: AdminGrantPlan;
  /** null = every person of the account, else the instance ids */
  instanceIds: string[] | null;
  people: number;
  reason: AdminGrantReason;
  note: string | null;
  grantedBy: string;
  grantedAt: Iso;
  /** null = without an end date */
  until: Iso | null;
  /** monthly value of the plan (what the customer would pay) */
  valueMinor: number;
  currency: Currency;
}

/** POST /v1/admin/grants */
export interface AdminGrantRequest {
  subscriptionId: string;
  plan: AdminGrantPlan;
  instanceIds: string[] | null;
  /** months; null = without an end date */
  months: 1 | 3 | 12 | null;
  reason: AdminGrantReason;
  note?: string;
  notify: boolean;
}

/** GET /v1/admin/revenue */
export interface AdminRevenueDto {
  currency: Currency;
  mrrMinor: number;
  mrrDeltaPct: number | null;
  paid30dMinor: number;
  paid30dCount: number;
  failed30d: number;
  failedOpen: number;
  refunded30dMinor: number;
  /** MRR per month, 6 months, oldest first; month = "2026-05" */
  mrr6: { month: string; minor: number }[];
}

/** GET /v1/admin/payments */
export interface AdminPaymentDto {
  id: string;
  at: Iso;
  subscriptionId: string;
  email: string;
  description: string;
  amountMinor: number;
  currency: Currency;
  status: 'paid' | 'failed' | 'refunded' | 'pending';
}

/** GET /v1/admin/webhooks */
export interface AdminWebhookDto {
  id: number;
  provider: string;
  eventId: string;
  type: string;
  status: string;
  receivedAt: Iso;
  processedAt: Iso | null;
  attempts: number;
  lastError: string | null;
  resolution: string | null;
}

/** the statuses of billing events that wait for a human (GET /v1/admin/webhooks?status=…) */
export type AdminWebhookQueueStatus = 'manual_review' | 'failed';

/** GET /v1/admin/webhooks?status=&limit=&offset=: one page, newest first, and how many events there are in all in that status (AUD-020) */
export interface AdminWebhookPageDto {
  items: AdminWebhookDto[];
  total: number;
}

/** POST /v1/admin/webhooks/{id}/retry → 200: the status after the event was processed again (`manual_review` = the amount still does not match) */
export interface AdminWebhookRetryDto {
  id: number;
  status: string;
}

/** GET /v1/admin/attention: the open cases the server counts from its own list of sources (PR-19); a client must cope with an unknown `key` */
export interface AdminAttentionDto {
  total: number;
  sources: { key: string; count: number }[];
}

/** GET /v1/admin/aaps/builds */
export interface AdminBuildsDto {
  runner: { name: string; state: 'working' | 'idle' | 'off'; current: { subdomain: string; version: string; stage: AapsBuildStage; progress: number; cpuPct: number; ramGb: number; ramTotalGb: number; etaMin: number } | null };
  queue: { position: number; subdomain: string; email: string; version: string; etaMin: number }[];
  stats: { queued: number; today: number; avgMin: number | null; errorsToday: number; lastError: string | null };
  recent: { id: string; at: Iso; subdomain: string; email: string; version: string; status: AapsStoredBuildStatus; durationMin: number | null; error?: { code: string | null; message: string | null; ref: string | null } | null }[];
}

/** GET /v1/admin/aaps/builds/{id} – what went wrong: error, stage log and the host build.log tail (masked) */
export interface AdminBuildDetailDto {
  id: string;
  at: Iso;
  subdomain: string;
  email: string;
  version: string;
  status: AapsStoredBuildStatus;
  stage: string | null;
  attempts: number;
  sourceCommit: string | null;
  startedAt: Iso | null;
  finishedAt: Iso | null;
  error: { code: string | null; message: string | null; ref: string | null; detail: string | null } | null;
  logs: { at: string; text: string; level: string }[];
  hostTail: string[];
}

export type AdminLogWho = 'admin' | 'customer' | 'system' | 'billing';

/** GET /v1/admin/logs?who= */
export interface AdminLogDto {
  id: string;
  at: Iso;
  who: AdminLogWho;
  text: string;
  target: string;
}

/** GET /v1/admin/rate-limits – 429 responses per route pattern over the last hour (`route` is the Fastify pattern, not a concrete URL). */
export interface AdminRateLimitsDto {
  windowMinutes: number;
  items: { method: string; route: string; count: number }[];
}

/** The five instance limits edited on Settings. Order is the order of the form. */
export const ADMIN_LIMIT_FIELDS = ['buildsPerDay', 'apkFiles', 'apkStorageMb', 'fileDays', 'dataAfterSuspendDays'] as const;
export type AdminLimitField = (typeof ADMIN_LIMIT_FIELDS)[number];
export type AdminLimitValues = Record<AdminLimitField, number>;
export interface AdminLimitBound {
  min: number;
  max: number;
}

/**
 * Effective limits plus the ranges, defaults and optimistic-lock version.
 * `bounds`, `defaults` and `version` are additive. Until the backend sends them the Settings screen stays read-only.
 */
export interface AdminLimitsDto extends AdminLimitValues {
  bounds?: Record<AdminLimitField, AdminLimitBound>;
  defaults?: AdminLimitValues;
  version?: number;
}

/** Limits object once bounds, defaults and version are present (what PUT returns and what the editor needs). */
export interface AdminLimitsState extends AdminLimitValues {
  bounds: Record<AdminLimitField, AdminLimitBound>;
  defaults: AdminLimitValues;
  version: number;
}

/** PUT /v1/admin/settings/limits – only the fields to change, plus the required version. */
export type AdminLimitsUpdate = Partial<AdminLimitValues> & { version: number };

/**
 * Integer ceiling for `accounts` on POST /v1/admin/settings/limits/preview (OpenAPI).
 * The UI does not clip to this. Above it the server answers 422 `validation_failed`.
 */
export const PREVIEW_ACCOUNTS_MAX = 1_000_000;

/**
 * 200 from PUT /v1/admin/settings/limits.
 * OpenAPI schema `AdminLimitsState`: `{ value, version }` — not `{ limits }` and not the GET settings object.
 */
export interface AdminLimitsUpdateResult {
  value: AdminLimitValues;
  version: number;
}

export type CapacityStatus = 'ok' | 'warn' | 'over' | 'unknown';
export type AssumptionSource = 'measured' | 'assumed';

export interface SourcedNumber {
  value: number;
  source: AssumptionSource;
}

/**
 * POST /v1/admin/settings/limits/preview – no side effects. Omit `accounts` for “today”.
 * `seats` (0..1000) is the number of beta seats the memory block is evaluated for; omitted = the current effective seat limit.
 */
export interface AdminLimitsPreviewRequest {
  limits?: Partial<AdminLimitValues>;
  accounts?: number;
  seats?: number;
}

/**
 * Capacity preview (OpenAPI `AdminLimitsPreview`, on `main` via PR #71). The server computes every figure.
 * `disk.currentUsedMb` and `disk.worstCaseMb` are always numbers. Null is only `diskTotalMb`,
 * `diskFreeMb` and `freeAfterWorstCaseMb`. `disk.status` is `unknown` when free space could not be read.
 * `impacted.byLimit` always has all five keys.
 */
export interface AdminLimitsPreviewDto {
  assumptions: {
    accounts: number;
    avgApkMb: SourcedNumber;
    avgBuildMinutes: SourcedNumber;
    builderConcurrency: number;
    /** Night window. The contract field is `tz` (IANA), not `timeZone`. */
    buildWindow: { start: string; end: string; tz: string; minutes: number };
    diskTotalMb: number | null;
    diskFreeMb: number | null;
  };
  disk: {
    currentUsedMb: number;
    worstCaseMb: number;
    freeAfterWorstCaseMb: number | null;
    status: CapacityStatus;
  };
  builders: {
    worstCaseBuildsPerDay: number;
    worstCaseMinutes: number;
    windowMinutes: number;
    status: Exclude<CapacityStatus, 'unknown'>;
  };
  dataAfterSuspend: { currentMb: number; worstCaseMb: number };
  /**
   * Node memory with every beta seat filled (container memory limits, not measured use). It never feeds the status that blocks saving APK limits.
   * Optional: a server older than this field does not send it and the panel simply hides the block.
   */
  memory?: {
    seats: number;
    instancesNow: number;
    perInstanceMb: number;
    usedMb: number;
    worstCaseMb: number;
    budgetMb: number;
    status: Exclude<CapacityStatus, 'unknown'>;
  };
  impacted: {
    accountsOverNewLimits: number;
    byLimit: Record<AdminLimitField, number>;
  };
}

/**
 * GET /v1/admin/settings.
 * `seats.max` is only the TECHNICAL bound of the field (1000, a guard against typos), not a hardware limit: the owner may set any number
 * up to it, even above the node's memory budget. `memoryBudget` (instances that fit the node memory) is a hint the panel warns with.
 * `frozen`: the server config has MAX_INSTANCES=0, so no new instance is created whatever the panel says. `version`: optimistic concurrency.
 * All of them are optional for a server older than this contract; a missing `max` is not guessed (the 422 is shown instead).
 */
export interface AdminSettingsDto {
  seats: { total: number; taken: number; waitlist: number; max?: number; memoryBudget?: number; frozen?: boolean; version?: number };
  prices: { plan: AdminGrantPlan; amountMinor: number; currency: Currency }[];
  trialDays: number;
  limits: AdminLimitsDto;
  admins: { email: string; name: string; role: 'owner' | 'support' | 'finance' }[];
}

/** GET /v1/admin/clients/{subscriptionId} – the client drawer */
/** POST /v1/admin/clients/{subscriptionId}/delete-account – 202. `erased` = an account without people, anonymised at once */
export interface AdminAccountDeletionDto { accountId: string; result: 'scheduled' | 'erased'; deleteAfter: string | null; people: number }

/** POST /v1/admin/clients/{subscriptionId}/delete-person – 202: one person of the account goes (the customer's own removal path), the rest of the account stays */
export interface AdminPersonDeletionDto { subscriptionId: string; accountId: string; deleteAfter: Iso | null; peopleLeft: number }

/** POST /v1/admin/subscriptions/{id}/suspend – `deleteAfter` is the earliest day the data can be deleted, as the server stored it (the date in the customer's e-mail) */
export interface AdminSuspendResultDto { id: string; status: string; deleteAfter: Iso | null }

/** the one status of a person in the words of the panel (the backend's `display` of the list of accounts) */
export type AdminPersonStatus = 'active' | 'trial' | 'granted' | 'unpaid' | 'payment_failed' | 'suspended' | 'failed' | 'pending';

/**
 * GET /v1/admin/clients/{subscriptionId}/impact – what the actions of the client drawer will do, counted by the server when the dialog opens (AUD-023, AUD-174):
 * every person of the account (not the rows a search left on the list), the date the data can be deleted after a suspension, the removal window of one person.
 */
export interface AdminClientImpactDto {
  subscriptionId: string;
  /** every live person (subscription) of the account, oldest first; `current` = the person of this drawer */
  people: { subscriptionId: string; subdomain: string | null; planId: string; tier: PlanTier; status: AdminPersonStatus; current: boolean }[];
  suspend: {
    dataAfterSuspendDays: number;
    warningDays: number;
    /** earliest day the data can be deleted if the person is suspended now */
    deleteAfter: Iso;
    /** a recurring subscription at the payment provider: the suspension pauses its charging (invoices of the suspension are voided; owner decision 9.10.2026) */
    billingPaused: boolean;
  };
  resume: {
    /** a hand-renewed (or cancelled) period that has ended and has no grant: resuming does not extend it and the scheduler suspends the person again */
    periodEnded: boolean;
    currentPeriodEnd: Iso | null;
    /** resuming starts charging at the payment provider again: the suspension by the admin paused it (a pause for another reason stays) */
    billingResumes: boolean;
  };
  removePerson: { windowHours: number; deleteAfter: Iso };
}

/** POST /v1/admin/webhooks/{id}/resolve – the stored event after the decision. `status: 'manual_review'` with `resolution: null` = an approval that changed nothing: the event still waits */
export interface AdminWebhookResolutionDto {
  id: number;
  status: string;
  resolution: 'approved' | 'rejected' | null;
  lastError: string | null;
}

/** GET /v1/admin/webhooks/{id}/review – what the "Approve" dialog shows, read from the stored event the way the handler reads it */
export interface AdminWebhookReviewDto {
  id: number;
  type: string;
  status: string;
  receivedAt: Iso;
  /** the code of the reason the event waits (`last_error`), e.g. amount_or_currency_mismatch */
  reason: string | null;
  customer: { subscriptionId: string; email: string; subdomain: string | null } | null;
  /** the amount the payment event carries; null for events that are not a payment (a dispute, a failed refund) */
  received: { amountMinor: number; currency: string } | null;
  /** the amounts the server would accept (the price of the order and, when different, the open amount of a promo code) */
  expected: { amountMinor: number; currency: string }[];
}

export interface AdminClientDto {
  subscriptionId: string;
  createdAt: Iso;
  /** the country of the account that owns the subscription (null = none yet) */
  country: string | null;
  people: { instanceId: string; name: string; subdomain: string; node: string | null; /** the data region of this person (missing on a backend older than the regions) */ region?: string; state: string; metrics: AdminInstanceDto['metrics'] }[];
  payments: { at: Iso; amountMinor: number; currency: Currency; status: AdminPaymentDto['status'] }[];
  note: string;
}

/* ===================================================== Źródła danych (Konfiguracja › Źródła danych) */

/** where the Nightscout of a person gets readings: the phone uploads (xDrip+, AAPS, Loop, Juggluco) or Nightscout pulls from a CGM cloud (`connect` plugin) */
export type DataSourceKind = 'uploader' | 'linkup' | 'dexcomshare';
export type DataSourceHealth = 'ok' | 'stale' | 'waiting' | 'error';
export type DataSourceError = 'bad_credentials' | 'terms' | 'privacy_policy' | 'verify_email' | 'wrong_region' | 'no_connection' | 'locked';

/** GET /v1/me/data-sources item; the password never comes back (`hasPassword`) */
export interface DataSourceDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  url: string;
  kind: DataSourceKind;
  /** false = never set in the panel (the phone by default) */
  configured: boolean;
  /** the choice from the order wizard while the source is not set yet */
  chosenAtSignup: DataSourceKind | null;
  region: string | null;
  username: string | null;
  hasPassword: boolean;
  health: DataSourceHealth;
  errorCode: DataSourceError | null;
  /** wrong_region: the region the vendor pointed to */
  errorRegion: string | null;
  lastReadingAt: Iso | null;
  checkedAt: Iso | null;
  changedAt: Iso | null;
  running: boolean;
  /** the vendor login is not checked yet (the orchestrator does it in the background) – the screen refreshes while true */
  verifying?: boolean;
}

export interface DataSourcesDto {
  items: DataSourceDto[];
  regions: { linkup: string[]; dexcomshare: string[] };
}

/** PUT /v1/me/data-source – `password` omitted = keep the saved one (same login) */
export type DataSourceUpdate =
  | { kind: 'uploader' }
  | { kind: 'linkup'; region: string; username: string; password?: string }
  | { kind: 'dexcomshare'; region: string; username: string; password?: string };

/** GET /v1/me/data-source/uploader – shown on demand (audited) */
export interface UploaderConfigDto {
  url: string;
  apiSecret: string;
  /** xDrip+ › Cloud upload › Nightscout › Base URL (the secret inside the address) */
  xdripUrl: string;
}

/* ===================================================== Karty posiłków (GET /v1/me/meal-cards) */

export type MealPart = 'breakfast' | 'lunch' | 'dinner' | 'night';

/** journal meals of the same name: how glucose reacted on average (mg/dL; measurements only, no advice) */
export interface MealCardDto {
  key: string;
  title: string;
  count: number;
  /** meals with a full response (3 h after, with readings) */
  analysed: number;
  avgRise: number | null;
  avgPeak: number | null;
  avgPeakAfterMin: number | null;
  /** only from meals after which glucose came back within 4 h */
  avgBackAfterMin: number | null;
  notBack: number;
  avgCarbs: number | null;
  part: MealPart;
  lastAt: Iso;
  /** average change vs the moment of the meal, at `curveSteps` minutes */
  curve: (number | null)[];
  items: { id: string; at: Iso; carbs: number | null; rise: number | null; peak: number | null; peakAfterMin: number | null; backAfterMin: number | null; complete: boolean }[];
}

export interface MealCardsDto {
  subscriptionId: string;
  subdomain?: string | null;
  units: 'mg/dl' | 'mmol';
  timeZone: string;
  from: Iso;
  to: Iso;
  days: number;
  curveSteps: number[];
  cards: MealCardDto[];
  /** meals without a name (e.g. from the loop) – not grouped */
  untitled: number;
}

/* ------------------------------------------------------------------ Konfiguracja › Sprzęt i zapasy */

export type SupplyItem = 'sensor' | 'site' | 'reservoir';

/** one supply of a person: stock at home (`count` null = not counted) and how long it lasts; times in epoch ms */
export interface SupplyDto {
  item: SupplyItem;
  count: number | null;
  lifeDays: number;
  model: string | null;
  /** the last change Nightscout recorded (Sensor Start / Site Change / Insulin Change) */
  changedAt: number | null;
  /** the end of the one in use */
  dueAt: number | null;
  /** the end of the stock: the one in use + count × lifeDays */
  runsOutAt: number | null;
  daysLeft: number | null;
}

export interface SupplyLogDto {
  at: string;
  item: SupplyItem;
  delta: number;
  countAfter: number;
  /** delivery = added by the customer, used = a change recorded in Nightscout, set = a correction */
  reason: 'delivery' | 'used' | 'set';
}

/** GET /v1/me/gear – one person */
export interface GearDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  running: boolean;
  device: GlucoseDeviceDto | null;
  fetchedAt: string | null;
  items: SupplyDto[];
  /** the e-mail before the stock runs out (`nextAt` null = off or nothing counted) */
  reminder: { enabled: boolean; daysBefore: number; nextAt: string | null; nextItem: SupplyItem | null };
  log: SupplyLogDto[];
}

export interface GearListDto {
  items: GearDto[];
}

/** PUT /v1/me/gear/item – stock now (null = stop counting), life of one, optional model */
export interface SupplyItemUpdate {
  item: SupplyItem;
  count: number | null;
  lifeDays: number;
  model?: string | null;
}

/** POST /v1/me/gear/delivery – pieces added (at least one) */
export type SupplyDelivery = Partial<Record<SupplyItem, number>>;

export interface SupplyReminderUpdate {
  enabled: boolean;
  daysBefore: number;
}

/* ------------------------------------------------------------------ Opieka › Powiadomienia */

export type AlertRule = 'no_data' | 'urgent_low' | 'low' | 'high' | 'fast_drop' | 'loop_stale' | 'sensor_ending' | 'phone_battery';

/** one rule of a person; thresholds always mg/dL (`rate` = mg/dL per minute × 10) */
export interface AlertRuleDto {
  rule: AlertRule;
  enabled: boolean;
  threshold: number;
  telegram: boolean;
  /** the account owner's e-mail and recipients with an e-mail channel */
  email: boolean;
  /** SMS costs: on by default only for the safety rules and low glucose */
  sms: boolean;
  push: boolean;
  free: boolean;
  /** comes through quiet hours: no_data and urgent_low always, low while `quiet.muteLow` is false */
  breaksQuiet: boolean;
  unit: 'min' | 'mgdl' | 'rate' | 'h' | 'pct';
  min: number;
  max: number;
  /** the condition holds right now (an episode is on) */
  active: boolean;
  /** "Mute this alarm" from the phone app: the running episode does not repeat or escalate until it ends (missing on servers before it) */
  muted?: boolean;
}

export interface AlertPersonDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  running: boolean;
  timeZone: string;
  units: 'mg/dl' | 'mmol';
  /** `muteLow`: quiet hours also silence the ordinary low (default false – low comes through) */
  quiet: { enabled: boolean; start: string; end: string; muteLow: boolean };
  rules: AlertRuleDto[];
}

export type AlertChannelKind = 'telegram' | 'sms' | 'push' | 'email';

/** one channel of a recipient (P15) */
export interface AlertChannelDto {
  id: string;
  kind: AlertChannelKind;
  /** SMS and e-mail partly masked; Telegram and push null */
  address: string | null;
  /** a free label of the channel (null for the usual ones; the push channel stands for the owner's devices, or for the phones with the app of another person) */
  label: string | null;
  priority: number;
  enabled: boolean;
  verified: boolean;
  /** a permanent failure (bot blocked, the last push device expired, bad number): skipped until enabled again */
  failed: boolean;
  /**
   * AUD-026: the push channel, and the account has no device with a push subscription (the last one signed out with "Turn off"): the channel keeps its
   * settings, but a push alarm reaches nobody – the history shows `skipped` with `no_devices`. Other kinds: false. Older backends: missing (= false)
   */
  noDevices?: boolean;
  createdAt: string;
  /** AUD-006: whether the address may get alarms – see AlertChannelVerifyStatus (Telegram and push: always `verified`) */
  verifyStatus: AlertChannelVerifyStatus;
  /** the last confirmation request (link or code) */
  verifySentAt: string | null;
  /** `grace`: the alarms stop on this date without a confirmation (null = the request has not gone out yet) */
  verifyDeadline: string | null;
}

/**
 * AUD-006: `verified` – alarms go; `pending` – waits for the link (e-mail) or the code (SMS), no alarms; `grace` – a channel from before confirmations, alarms go until
 * `verifyDeadline` (14 days after the one request); `lapsed` – 14 days passed without a confirmation, switched off; `unsubscribed` – the recipient unsubscribed from the e-mail
 */
export type AlertChannelVerifyStatus = 'verified' | 'pending' | 'grace' | 'lapsed' | 'unsubscribed';

/** a recipient = a person with a list of channels; every enabled channel gets every alarm whose rule has that kind of channel on */
export interface AlertRecipientDto {
  id: string;
  name: string;
  /** false = muted, or no channel works any more */
  enabled: boolean;
  createdAt: string;
  /** the language of this person's alarms; null = the account's */
  locale: string | null;
  /** the unit of this person's alarms; null = the person's (instance) */
  units: 'mg/dl' | 'mmol' | null;
  /** the account owner (their push devices; created with the first push subscription) */
  isOwner: boolean;
  channels: AlertChannelDto[];
}

/** `waiting` = backup SMS waiting until `dueAt` for the phone app to confirm the alarm (B11) */
export type AlertDeliveryStatus = 'sent' | 'delivered' | 'confirmed' | 'failed' | 'skipped' | 'waiting';

/** one delivery of an alarm: (recipient, channel) with its status */
export interface AlertDeliveryDto {
  recipientId: string | null;
  recipient: string;
  channel: AlertChannelKind;
  status: AlertDeliveryStatus;
  error: string | null;
  at: string;
  updatedAt: string;
  /** backup SMS: when it goes (waiting) or was due; null/missing = a normal delivery */
  dueAt?: string | null;
}

/** One step on an alarm’s timeline (`GET /v1/me/alerts` history[].events), oldest first. */
export interface AlertEventDto {
  action: 'ack' | 'undo' | 'snooze' | 'mute' | 'delivered';
  /** recipient (delivered) or the clicker’s name, same text as `ackedBy` */
  by: string;
  /** set only when `action` is `delivered` */
  channel?: AlertChannelKind;
  /** ack / snooze / undo: the channel the click came from (missing = Telegram, rows from before P15) */
  via?: AlertChannelKind | 'panel';
  at: string;
}

export interface AlertHistoryDto {
  id: string;
  subscriptionId: string;
  subdomain: string;
  /** `resolved` = the alarm `ofRule` is over (sent when the condition passed) */
  rule: AlertRule | 'test' | 'resolved';
  ofRule?: AlertRule | null;
  at: string;
  value: number | null;
  status: 'queued' | 'sent' | 'partial' | 'failed' | 'skipped';
  delivered: string | null;
  ackedAt: string | null;
  ackedBy: string | null;
  /** set when someone undid “On it”; the history line hides the acknowledgement once `ackedBy` is null */
  undoneAt: string | null;
  undoneBy: string | null;
  /** oldest first. Deliveries (`delivered`) and clicks. Rows from before the events table are filled from the ack/undo columns and, when it parses, the `delivered` text. */
  events: AlertEventDto[];
  /** per (recipient, channel): sent, delivered, confirmed, failed, skipped (SMS limit). Older backends: missing */
  deliveries?: AlertDeliveryDto[];
  telegram: boolean;
  email: boolean;
  sms?: boolean;
  push?: boolean;
}

/** GET /v1/me/alerts */
export interface AlertsDto {
  channels: {
    telegram: { available: boolean; bot: string | null };
    email: string | null;
    /** SMS this month against the plan's limit; `exhausted` = SMS skipped until `resetsAt`, the alarm goes by the free channels. "Very low" (`urgent_low`) always goes by SMS, outside the limit, and is not counted in `used` (PR-12) */
    sms: { available: boolean; /** the server's SMS variables (TWILIO_*, PUBLIC_API_URL) are incomplete or invalid: the channel is off, the server runs ("Channel SMS: incomplete server configuration") */ misconfigured: boolean; used: number; limit: number; exhausted: boolean; resetsAt: string | null; /** the SMS sender takes replies "1" / "2" (every sender is a phone number); false for a named sender (e.g. "GlucareHub") and without SMS – then the alarm SMS has no reply instruction and the panel does not promise one (PR-12) */ replies: boolean };
    /** Web Push: `available` = the server has both VAPID keys (an alarm really goes out); `misconfigured` = PUSH_VAPID_* are incomplete or invalid (channel off, server runs); `publicKey` = applicationServerKey for PushManager.subscribe; `devices` = devices of the account with a push subscription (PUT /v1/me/push-subscriptions) */
    push: {
      available: boolean; misconfigured: boolean; publicKey: string | null; devices: number;
      /** phones with the GlucareHub app that get alarms through the owner's push channel (alarms on, Firebase token, live session) – push works for them without Web Push on the server */
      phones: number;
    };
  };
  recipients: AlertRecipientDto[];
  /** phones with the GlucareHub app may change rules, thresholds and quiet hours (PUT /v1/me/alerts/app-edit, browser only); missing on servers before it = allowed */
  appEdit?: boolean;
  /** backup SMS: minutes the SMS waits for the phone app to confirm the alarm; 0 = at once; missing on servers before it */
  smsFallbackMin?: number;
  items: AlertPersonDto[];
  history: AlertHistoryDto[];
}

/** PUT /v1/me/alerts – rules left out stay as they are; `quiet.muteLow` left out stays as it is; `sms` / `push` left out stay as they are */
export interface AlertsUpdate {
  rules?: { rule: AlertRule; enabled: boolean; threshold?: number; telegram: boolean; email: boolean; sms?: boolean; push?: boolean }[];
  quiet?: { enabled: boolean; start: string; end: string; muteLow?: boolean };
}

/** POST /v1/me/alerts/recipients */
export interface AlertRecipientInput {
  name: string;
  locale?: string | null;
  units?: 'mg/dl' | 'mmol' | null;
  /** the first channel right away (SMS or e-mail); Telegram joins by link; push = the owner's devices (PUT /v1/me/push-subscriptions) or another person's phone paired with a code (POST …/app-pairing) */
  channel?: { kind: 'sms' | 'email'; address: string };
}

/** POST /v1/me/alerts/recipients/:id/channels */
export interface AlertChannelInput {
  kind: 'sms' | 'email';
  address: string;
  priority?: number;
}

/** POST /v1/alerts/act – the answer of "On it" / "Snooze" / "Undo" from a push button or an e-mail link */
export interface AlertActResult {
  ok: boolean;
  /** `over` = “On it” / snooze from an alarm that is already over (its episode ended or a new one started); `unverified` = the e-mail / number is not confirmed yet (AUD-006); nothing changed */
  reason: 'acked' | 'snoozed' | 'undone' | 'already' | 'cannot' | 'over' | 'unverified';
  message: string;
}

/** POST /v1/alerts/confirm – the recipient confirmed the e-mail address (AUD-006) */
export interface AlertChannelConfirmResult {
  ok: true;
  kind: 'email';
}

/* ------------------------------------------------------------------ Opieka › Tryby */

export type ModeKind = 'day' | 'illness' | 'activity';

/** POST/PUT /v1/me/modes – a mode changes only the low threshold, the high threshold and the snooze of those two alarms (mg/dL, minutes); null = no change */
export interface ModeInput {
  name: string;
  kind: ModeKind;
  lowThreshold: number | null;
  highThreshold: number | null;
  snoozeMin: number | null;
}

export interface ModeDto extends ModeInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

/** POST /v1/me/modes/:id/activate – `durationMin` (5–10080) or `endsAt`, not both; neither = the server gives 7 days (`openEnded`) */
export interface ModeActivateInput {
  durationMin?: number;
  endsAt?: string;
}

/** the mode in force now: values and name are a snapshot from the moment of activation; `effective` is what the alarm engine applies */
export interface ModeActivationDto extends ModeInput {
  id: string;
  modeId: string | null;
  startedAt: string;
  endsAt: string;
  openEnded: boolean;
  startedBy: string;
  effective: { low: number; high: number; snoozeMin: number };
}

export interface ModeHistoryDto extends ModeInput {
  id: string;
  startedAt: string;
  endsAt: string;
  openEnded: boolean;
  startedBy: string;
  endedAt: string;
  endedReason: 'manual' | 'expired' | 'replaced' | 'deleted' | 'entitlement';
}

export interface ModePresetDto extends Omit<ModeInput, 'name'> {
  key: 'sport' | 'illness' | 'night';
}

/** GET /v1/me/modes (also the answer of every write): the whole screen of one person */
export interface ModesDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  timeZone: string;
  units: 'mg/dl' | 'mmol';
  bounds: {
    low: { min: number; max: number };
    high: { min: number; max: number };
    snoozeMin: { min: number; max: number };
    nameMax: number;
    maxModes: number;
    minDurationMin: number;
    maxDurationMin: number;
    defaultSnoozeMin: number;
  };
  /** the person's own thresholds from Notifications; a mode only lays its thresholds over them, a switched-off alarm stays off */
  base: { low: { threshold: number; enabled: boolean }; high: { threshold: number; enabled: boolean } };
  presets: ModePresetDto[];
  modes: ModeDto[];
  active: ModeActivationDto | null;
  history: ModeHistoryDto[];
}

/* ------------------------------------------------------------------ price list and promo codes */

/** POST /v1/promo/check – the price with a code (once per account is checked at checkout) */
export interface PromoQuoteDto {
  code: string;
  percentOff: number | null;
  discountMinor: number;
  amountMinor: number;
  priceMinor: number;
  currency: string;
}

/** GET /v1/admin/plans → items[] and PUT /v1/admin/plans/{id}. Prices may include cells the public list hides (price 0). */
export interface AdminPlanDto {
  id: string;
  name: string;
  description: string;
  tier: PlanTier;
  active: boolean;
  recommended: boolean;
  sortOrder: number;
  intervals: string[];
  planVersion: number;
  trialDays: number | null;
  features: PlanFeatureDto[];
  prices: AdminPlanPricesDto;
  /** hint only: monthly × 12 × 0.8 per currency. Not written as the yearly price. */
  yearlyHintMinor: Partial<Record<Currency, number | null>>;
  subscribers: number;
  editedAt: string | null;
  /** 0 on the trial; null on paid plans (the provider minimum comes back as 422 `too_small`) */
  minPriceMinor: number | null;
}

/**
 * A `plan_prices` row as GET /v1/admin/plans returns it (no `purchasable` here). Price 0 rows are included.
 * `stripePriceId` is filled by `stripe-sync-prices` (lookup key `<plan>-<interval>-<currency>`) and cleared by a price change.
 */
export interface AdminPlanPriceDto {
  priceMinor: number;
  stripePriceId: string | null;
  editedAt: string | null;
  legacyId: string | null;
}

export interface AdminPlanPricesDto {
  month?: Partial<Record<Currency, AdminPlanPriceDto>>;
  year?: Partial<Record<Currency, AdminPlanPriceDto>>;
}

/** one cell of PUT /v1/admin/plans/{id} `prices[]` */
export interface AdminPlanPriceInput {
  interval: BillingPeriod;
  currency: Currency;
  priceMinor: number;
}

/** PUT /v1/admin/plans/{id} (openapi AdminPlanPatch). Plus + month → 422 `plus_yearly_only`. */
export interface AdminPlanUpdate {
  name?: string;
  description?: string;
  active?: boolean;
  recommended?: boolean;
  trialDays?: number;
  prices?: AdminPlanPriceInput[];
  features?: string[];
  featureRemoval?: 'retain' | 'end_of_period';
}

/** POST /v1/admin/plans/{id}/features/preview — count only, nothing is saved. */
export interface FeaturePreviewDto {
  affectedCustomers: number;
}

export interface PromoCodeDto {
  code: string;
  percentOff: number | null;
  amountOffMinor: number | null;
  currency: string | null;
  planIds: string[] | null;
  maxRedemptions: number | null;
  redemptions: number;
  validUntil: string | null;
  active: boolean;
  note: string | null;
  createdAt: string;
}

export interface PromoCodeCreate {
  code: string;
  percentOff?: number;
  amountOffMinor?: number;
  currency?: string;
  planIds?: string[];
  maxRedemptions?: number;
  validUntil?: string;
  note?: string;
}

/* ------------------------------------------------------------------ Opieka › Pakiet szkolny */

export interface SchoolCardInput {
  childName: string;
  className: string;
  condition: string;
  /** what to do when low – the parent's words (GlucareHub gives no medical advice) */
  lowText: string;
  highText: string;
  glucagon: string;
  contacts: { name: string; phone: string }[];
  /** mg/dL: below = low, above = high (high at least 40 above low) */
  lowThreshold: number;
  highThreshold: number;
  /** the teacher sees the number (true) or only the state with the trend arrow (false); left out = unchanged, a new card true */
  showValue?: boolean;
}

/** GET /v1/me/school – one person */
export interface SchoolCardDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  card: SchoolCardInput & { showValue: boolean };
  saved: boolean;
  /** the teacher link (no login); null = off. From `expiresAt` it answers 404 (SCHOOL_LINK_TTL_DAYS) – stays here so the parent can renew it */
  link: { url: string; createdAt: string | null; viewedAt: string | null; expiresAt: string } | null;
}

export type SchoolStatus = 'ok' | 'low' | 'high' | 'stale' | 'none';

/** GET /v1/school/:token – the teacher view (public) */
export interface TeacherViewDto {
  childName: string;
  className: string;
  units: 'mg/dl' | 'mmol';
  status: SchoolStatus;
  /** false = the parent hid the number: the server sends `value` and `delta5` as null, the state and `direction` stay */
  showValue: boolean;
  /** mg/dL */
  value: number | null;
  direction: GlucoseDirection;
  delta5: number | null;
  at: string | null;
  instruction: string;
  glucagon: string;
  contacts: { name: string; phone: string }[];
  lowThreshold: number;
  highThreshold: number;
}

/* ------------------------------------------------------------------ Opieka › Karta ICE */

export type IceDiabetesType = 'type1' | 'type2' | 'other' | 'unspecified';
export type IceLang = 'pl' | 'en';
/** a switch "show on the public card" per group of fields; `doctor` = the doctor's name and phone together */
export interface IcePublicFields {
  name: boolean; birthDate: boolean; diabetesType: boolean; helps: boolean; equipment: boolean;
  allergies: boolean; medications: boolean; doctor: boolean; contacts: boolean; notes: boolean;
}
export interface IceContact { name: string; relation: string; phone: string }

/** PUT /v1/me/ice – the whole card (phones are normalised by the server: digits and a leading +, 6 to 15 digits) */
export interface IceCardInput {
  fullName: string;
  /** YYYY-MM-DD, optional */
  birthDate: string | null;
  diabetesType: IceDiabetesType;
  /** what helps (low-sugar steps, where the glucagon is) – the owner's words, GlucareHub gives no medical advice */
  helps: string;
  equipment: string;
  allergies: string;
  medications: string;
  doctorName: string;
  doctorPhone: string;
  contacts: IceContact[];
  notes: string;
  lang: IceLang;
  /** left out = unchanged (a new card: name, diabetes type, helps, equipment, allergies, medications and contacts are public) */
  publicFields?: IcePublicFields;
}

/** what a stranger sees: ONLY the groups switched on; hidden or empty = null (`contacts`: []) */
export interface IcePublicCardDto {
  lang: IceLang;
  name: string | null;
  birthDate: string | null;
  diabetesType: Exclude<IceDiabetesType, 'unspecified'> | null;
  helps: string | null;
  equipment: string | null;
  allergies: string | null;
  medications: string | null;
  doctor: { name: string; phone: string } | null;
  contacts: IceContact[];
  notes: string | null;
  updatedAt: string;
}

/** GET /v1/me/ice – one person (`preview` is the very projection the public link serves; null before the first save) */
export interface IceCardDto {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  card: IceCardInput & { publicFields: IcePublicFields };
  saved: boolean;
  /** the emergency link (no login, /i/:token); null = off. It does not expire by itself. `active` false = the account waits for deletion, so the address shows nothing to a stranger (the owner can still turn it off) */
  link: { url: string; createdAt: string | null; lastViewedAt: string | null; viewCount: number; active: boolean } | null;
  preview: IcePublicCardDto | null;
}

/* ------------------------------------------------------------------ Opieka › Dyżury */

export type ShiftSlot = 'day' | 'night';
/** who is on call: `recipientId` null = nobody assigned (the alarm goes to everyone); `overridden` = a swap for that day */
export interface ShiftCellDto { slot: ShiftSlot; day: string; until: string; recipientId: string | null; overridden: boolean }

/** GET /v1/me/shifts */
export interface ShiftsDto {
  enabled: boolean;
  /** HH:MM in `timeZone`; the night shift belongs to the day it starts */
  dayStart: string;
  nightStart: string;
  /** minutes without “On it” before the alarm goes to everyone */
  escalateMin: number;
  /** very low glucose and missing data go to everyone straight away */
  urgentAll: boolean;
  nightReport: boolean;
  timeZone: string;
  telegramAvailable: boolean;
  /** recipients can be added (any channel; e-mail always) – on-call does not need Telegram. Older backends: missing */
  channelsAvailable?: boolean;
  channels?: { telegram: boolean; sms: boolean; push: boolean; email: boolean };
  recipients: { id: string; name: string; enabled: boolean }[];
  /** [0] = Monday */
  week: { day: string | null; night: string | null }[];
  overrides: { day: string; slot: ShiftSlot; recipientId: string }[];
  now: ShiftCellDto;
  next: ShiftCellDto;
  lastReport: { at: string; items: { person: string; lines: string[] }[] } | null;
}

/** PUT /v1/me/shifts – fields left out stay as they are */
export interface ShiftsInput {
  enabled?: boolean;
  dayStart?: string;
  nightStart?: string;
  escalateMin?: number;
  urgentAll?: boolean;
  nightReport?: boolean;
  week?: { day: string | null; night: string | null }[];
}

/* ------------------------------------------------------------------ Opieka › Udostępnianie */

export type ShareScope = 'now' | 'report';
export type ShareDays = 1 | 7 | 30 | 90 | 365 | null;

export interface ShareLinkDto {
  id: string;
  subscriptionId: string | null;
  subdomain: string;
  label: string;
  scope: ShareScope;
  url: string;
  hasPin: boolean;
  /** digits in the PIN: 6 for new links, 4 for links made before AUD-078 (the panel suggests a new one); null without a PIN */
  pinLength: 4 | 6 | null;
  /** wrong PINs in the last 24 hours (a good PIN does not clear them) */
  pinFailed: number;
  /** locks since the owner last unlocked the link (0–3) */
  pinLocks: number;
  /** the third lock: the link is off until `unlockShare` */
  pinBlocked: boolean;
  createdAt: string;
  /** null = no expiry */
  expiresAt: string | null;
  expired: boolean;
  viewedAt: string | null;
  views: number;
}

/** GET /v1/me/share */
export interface ShareListDto {
  people: { subscriptionId: string; instanceId: string; subdomain: string }[];
  links: ShareLinkDto[];
  /** who else can see the data: Telegram recipients (Powiadomienia) and live school links (Pakiet szkolny) */
  others: {
    telegram: { name: string; enabled: boolean }[];
    school: { subscriptionId: string; subdomain: string; expiresAt: string; viewedAt: string | null }[];
    /** live emergency links of the ICE card – status only, never the content of the card */
    ice: { subscriptionId: string; subdomain: string; createdAt: string | null; viewedAt: string | null }[];
  };
  maxLinks: number;
}

export interface ShareInput { label: string; scope: ShareScope; days: ShareDays; pin: boolean }
/** POST /v1/me/share – the PIN is only in this answer */
export interface ShareCreatedDto { link: ShareLinkDto; pin: string | null }

/** GET /v1/share/:token – the read-only view (public; PIN in the X-Share-Pin header) */
export interface SharedViewDto {
  person: string;
  label: string;
  scope: ShareScope;
  units: 'mg/dl' | 'mmol';
  expiresAt: string | null;
  current: { status: SchoolStatus; value: number | null; direction: GlucoseDirection; delta5: number | null; at: string | null };
  /** [ms, mg/dL] of the last 3 h (scope `now`) */
  chart: [number, number][] | null;
  report: {
    days: number; from: string; to: string; timeZone: string; readings: number; activePct: number;
    /** % below 54 / 54–69 / 70–180 / 181–250 / above 250 */
    bands: [number, number, number, number, number];
    mean: number | null; gmi: number | null; cv: number | null;
    hypos: { count: number; night: number; severe: number };
    agp: ([number, number, number, number, number] | null)[];
  } | null;
}

/* ------------------------------------------------------------------ admin: host backups (GET /v1/admin/backups) */

export type HostBackupTargetStatus = 'ok' | 'missing' | 'error' | 'unverified';
export interface HostBackupDto {
  id: string;
  created_at: string;
  kind: 'daily' | 'weekly' | 'monthly' | 'manual' | 'unknown';
  size_bytes: number | null;
  sha256: string;
  status: 'ok' | 'partial' | 'error';
  error: string | null;
  targets: { name: 'external_disk' | 'offsite'; status: HostBackupTargetStatus; error: string | null }[];
}
/** The six elements of the last backup, always in this order (openapi HostBackupPanel.components). `config` also covers the stack directory and the vault. */
export type HostBackupComponentCode = 'postgres' | 'mongo' | 'config' | 'local_disk' | 'offsite' | 'restore_test';
export type HostBackupComponentStatus = 'ok' | 'error' | 'disabled' | 'never_run' | 'unknown';
export interface HostBackupComponentDto {
  code: HostBackupComponentCode;
  status: HostBackupComponentStatus;
  /** when this element was last backed up (or tested) successfully; null = never */
  last_ok_utc: string | null;
  /** public detail of a failure, e.g. which .env keys are missing (never a secret); null when there is nothing to add */
  detail: string | null;
}
/**
 * One thing that stops a restore after losing the server (openapi HostBackupDisasterGap). `code` is one of a closed list (see backupReadinessText) but stays a
 * string so a code added by a newer server still shows; `message` is English and has no secrets – the panel translates by `code` and falls back to it.
 */
export interface HostBackupGapDto { code: string; message: string }
export interface HostBackupDisasterRecoveryDto {
  /** computed by the API: Postgres, Mongo and config ok, an off-device copy ok and younger than 26 h, a restore test ok and younger than 8 days */
  ready: boolean;
  missing: HostBackupGapDto[];
}
/** The result of a restore drill: the last CONCLUSIVE one (ok | failed); an inconclusive attempt shows only in `last_attempt`. */
export type HostBackupDrillOutcome = 'ok' | 'failed' | 'inconclusive';
/** `shared`: the drill used the backup's own password (no separate drill password file), so it does not prove the password-manager copy works. */
export type HostBackupPasswordSource = 'separate' | 'shared';
/** openapi HostBackupRestoreTest: the old at/ok/detail triple plus the drill fields (all null when the manifest has none). */
export interface HostBackupRestoreTestDto {
  at: string | null;
  /** null for an old entry without a verdict */
  ok: boolean | null;
  detail: string | null;
  outcome: HostBackupDrillOutcome | null;
  /** a closed word (^[a-z0-9_]{1,40}$); the panel translates the known ones and tolerates the rest */
  failure_class: string | null;
  duration_s: number | null;
  /** short snapshot id (8 hex) */
  snapshot: string | null;
  /** first 8 hex of a hash of the instance id: never a name or a subdomain */
  instance_ref: string | null;
  /** where the test read the backup from; only `offsite` counts for readiness */
  source: string | null;
  password_source: HostBackupPasswordSource | null;
  started_utc: string | null;
  finished_utc: string | null;
  /** the latest drill attempt of any outcome (may be inconclusive) */
  last_attempt: { finished_utc: string | null; outcome: HostBackupDrillOutcome; failure_class: string | null } | null;
}
/** openapi HostBackupPanelOffsite: details of the off-device copy; every field is null when the script did not report it. */
export interface HostBackupOffsiteDto {
  kind: 'rclone' | 's3' | null;
  /** short name of the store for the screen (the script's OFFSITE_LABEL), never an address or a bucket */
  label: string | null;
  snapshots: number | null;
  last_attempt_utc: string | null;
  last_duration_s: number | null;
  /** total minus free: what really fills the quota (trash and other services of the account count) */
  quota_used_bytes: number | null;
  quota_total_bytes: number | null;
  quota_trashed_bytes: number | null;
  repo_bytes: number | null;
  /** a closed word (^[a-z0-9_]{1,40}$) naming why the last copy failed */
  failure_class: string | null;
  retention: 'ok' | 'error' | null;
}
/** openapi HostBackupAlert: one "needs attention" item computed from the manifest; `params` hold numbers and closed words only. `code` stays a string so a code a newer server adds still shows. */
export interface HostBackupAlertDto {
  code: string;
  severity: 'critical' | 'warning';
  /** `host_backup.alert.<code>` */
  title_key: string;
  params: Record<string, number | string>;
  /** the admin screen to open, e.g. `/admin/backups` */
  href: string;
  since_utc: string;
}
/** The QNAP backup script's manifest as the panel sees it (snake_case, as in openapi HostBackupPanel). */
export interface HostBackupPanelDto {
  configured: true;
  /** when the script last wrote the manifest; null = never */
  updated_at: string | null;
  /** no successful copy within 26 h (or no manifest yet) */
  stale: boolean;
  last_restore_test: HostBackupRestoreTestDto;
  backups: HostBackupDto[];
  pending_requests: { type: 'run_now' | 'delete'; backup_id: string | null; requested_at: string }[];
  last_run: { kind: HostBackupDto['kind'] | null; started_utc: string | null; finished_utc: string | null; status: 'ok' | 'partial' | 'error' | 'running' | null; error: string | null } | null;
  last_request: { type: string | null; id: string | null; status: 'ok' | 'rejected' | 'error' | null; time_utc: string | null; message: string | null } | null;
  storage: { external_disk?: 'ok' | 'error'; offsite?: 'ok' | 'error' | 'not_configured' } | null;
  /** status of each element of the last backup (always six); a server older than this field omits it, so the panel treats it as optional at runtime */
  components: HostBackupComponentDto[];
  /** can the environment be rebuilt from this backup (computed by the API) */
  disasterRecovery: HostBackupDisasterRecoveryDto;
  /** details of the off-device copy; null when the script reports none. A server older than this field omits it, so the panel treats it as optional at runtime */
  offsite?: HostBackupOffsiteDto | null;
  /** items of the "needs attention" list that come from the manifest, critical first; a server older than this field omits it */
  alerts?: HostBackupAlertDto[];
}

/* ------------------------------------------------------------------ Pierwsze kroki (GET/PUT /v1/me/onboarding, POST /v1/me/onboarding/no-data-alarm) */

export type OnboardingStepKey = 'person' | 'source' | 'no_data_alarm' | 'second_caregiver' | 'app' | 'shifts';
/** steps the owner may skip (they never block "all done") */
export type OnboardingSkippable = 'second_caregiver' | 'app' | 'shifts';
export type OnboardingStepState = 'done' | 'todo' | 'skipped';

/**
 * One step of the list. Fields that do not belong to a step are null. The server computes the state from real data (P3):
 * person exists; a reading in the last 24 h; the "no data" alarm is on AND reaches a recipient; two recipients with any channel (P15);
 * a push subscription on one device (or, without VAPID keys on the server, the standalone mode); the on-call schedule is on.
 */
export interface OnboardingStepDto {
  key: OnboardingStepKey;
  optional: boolean;
  state: OnboardingStepState;
  /** `no_data_alarm`: the rule is on but nobody would receive it ("almost done – add a recipient"); false for the rest */
  almost: boolean;
  /** `source` and `no_data_alarm`: how many people of the account (with the screen in the plan) have this step */
  people: { done: number; total: number } | null;
  /** the first person who still lacks the step (deep link); for `source` also the state of that person's source and their last reading (older than 24 h, or null = never) */
  next: { subscriptionId: string; subdomain: string; source: { configured: boolean; health: 'ok' | 'stale' | 'waiting' | 'error'; errorCode: string | null; lastReadingAt: Iso | null } | null } | null;
  /** `no_data_alarm`: the channels the alarm will really reach (account e-mail; Telegram / SMS / push only with a recipient on that channel) */
  channels: { email: boolean; telegram: boolean; sms?: boolean; push?: boolean } | null;
  /** `no_data_alarm`: minutes without a reading before the alarm fires */
  thresholdMin: number | null;
  /** `second_caregiver` and `shifts`: enabled recipients of the account with any channel (Telegram, SMS, push, e-mail); `second_caregiver`: whether an unused Telegram invite is open */
  recipients: number | null;
  pendingInvite: boolean | null;
  /** `app`: the browser reported the standalone display mode (it decides the step only when the server has no VAPID keys) */
  installed: boolean | null;
  /** `app`: devices of the account with a push subscription; null when the server has no VAPID keys (then `installed` decides) */
  pushDevices: number | null;
}

export interface OnboardingDto {
  /** whether the progress pill belongs in the menu (false after the owner hid the list, and 3 days after the first "all done") */
  visible: boolean;
  dismissedAt: string | null;
  completedAt: string | null;
  /** the one-off "all done" message was confirmed */
  doneSeenAt: string | null;
  allDone: boolean;
  done: number;
  total: number;
  /** the server has a Telegram bot (invite by link); without it a second caregiver is added by SMS or e-mail (the on-call step stays: it is made of recipients of any channel) */
  telegramAvailable: boolean;
  /** VAPID public key (base64url) for the browser push subscription; null = the server has no keys, the app step counts the standalone mode */
  pushPublicKey: string | null;
  /** the channels this server offers (push: both VAPID keys, so an alarm really goes out); older backends: missing */
  channels?: { telegram: boolean; sms: boolean; push: boolean; email: boolean };
  steps: OnboardingStepDto[];
}

/** PUT /v1/me/push-subscriptions: what `PushSubscription.toJSON()` gives, plus a device label */
export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
  device?: string;
}
export interface PushSubscriptionsDto {
  /** devices of the account with a push subscription */
  devices: number;
}

/** a phone with the GlucareHub app on this account – what the server sees of it (GET /v1/me/devices, POST /v1/me/devices/:id/test) */
export interface AppDeviceStatusDto {
  id: string;
  /** the phone's model as the app reported it ("moto g86 5G") */
  label: string | null;
  platform: 'android' | 'ios';
  role: 'owner' | 'caregiver';
  /** a caregiver's phone (B8): the recipient it rings for and their name on the family list; null for the owner's phones; missing on servers before B8 */
  recipientId?: string | null;
  recipientName?: string | null;
  appVersion: string | null;
  osVersion: string | null;
  createdAt: string;
  /** the app's last call with its session (refreshed every few minutes while it is open) */
  lastSeenAt: string;
  /** glucose on the lock screen and the widget are on (the phone holds a live-view token) */
  liveView: boolean;
  /** alarms on this phone are on in the app (it rings for alarms when it also has a Firebase token) */
  alarms: boolean;
  /** the phone registered its Firebase token */
  push: boolean;
  /** the last push sent to it ("new data" or a test) */
  lastPushAt: string | null;
  /** the phone's last fetch of the lock-screen data (with the view on: at least every few minutes) */
  lastFetchAt: string | null;
  /** when a push last reached the phone, as the phone reported with a fetch (server time); null = not reported (app up to 0.2.1, view off, no push yet). A fetch alone proves nothing: without push the phone fetches by its own alarm */
  lastPushReceivedAt: string | null;
  /** reported by the phone with its last fetch; null = not reported yet */
  notifications: boolean | null;
  batteryUnrestricted: boolean | null;
  /** Android's "Pause app activity if unused" is on: after a few months without opening the app, Android pauses it; null = not reported or not checkable */
  pauseWhenUnused: boolean | null;
  /** GlucareHub widgets on the home screen */
  widgets: number | null;
  /** the panel's test push: asked for (POST …/test), sent by the server (within ~15 s) */
  test: { requestedAt: string | null; sentAt: string | null };
}
/** POST /v1/me/alerts/recipients/:id/app-pairing – a one-time code for a caregiver's phone (second parent, grandmother), valid an hour */
export interface AppPairingCodeDto {
  recipientId: string;
  /** XXXX-XXXX-XX, typed in the app under "I have a code from the family" */
  code: string;
  expiresAt: string;
}
export interface AppDevicesDto {
  /** the server's clock: the panel counts "how long ago" and the test's wait without the computer's clock error */
  serverTime: string;
  items: AppDeviceStatusDto[];
}

export interface OnboardingInput {
  dismissed?: boolean;
  skip?: { step: OnboardingSkippable; skipped: boolean };
  appInstalled?: true;
  doneSeen?: true;
}
