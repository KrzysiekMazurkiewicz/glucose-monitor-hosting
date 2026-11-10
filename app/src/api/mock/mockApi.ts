import { withAccess } from '../access';
import { config, instanceUrl } from '@/config';
import { appVersionAtLeast, RECEIPTS_FROM } from '@/features/account/live/phones';
import { currencyForCountry } from '@/features/landing/market';
import { normalizeCountry } from '@/lib/countries';
import { addDaysIso, addMonthsIso } from '@/lib/format';
import { ApiError, makeProblem, networkProblem, sleep } from '../problem';
import type { AapsDemoStage, CallOptions, GlucoApi } from '../ports';
import type {
  AdminActivityDto,
  AdminBuildsDto,
  AdminAccountDeletionDto, AdminClientDto, AdminClientImpactDto, AdminPersonDeletionDto, AdminSuspendResultDto, AdminWebhookResolutionDto, AdminWebhookReviewDto,
  AdminCustomerDto,
  AdminGrantDto,
  AdminGrantRequest,
  AdminInstancesDto,
  AdminLogDto,
  AdminRateLimitsDto,
  AdminLogWho,
  AdminPaymentDto,
  AdminRevenueDto,
  AdminRegionsDto,
  AdminServersDto,
  AdminSettingsDto,
  AdminLimitsPreviewDto,
  AdminLimitsPreviewRequest,
  AdminLimitsUpdate,
  AdminLimitsUpdateResult,
  AdminAttentionDto,
  AdminWebhookDto,
  AdminWebhookPageDto,
  AdminWebhookQueueStatus,
  AdminWebhookRetryDto,
  InstanceDto,
  AdminCustomersPageDto,
  AdminCustomersQuery,
  AdminLoginRequest,
  InstanceSettingsDto,
  MarkRefundedResultDto,
  AdminEventDto,
  AdminMetricsDto,
  BackupsDto,
  ChangePlanRequest,
  ChangePlanResultDto,
  CheckoutRequest,
  CheckoutResponseDto,
  CountryHintDto,
  CountryResultDto,
  DeleteAccountResultDto,
  RemoveInstanceResultDto,
  ExportDto,
  FieldProblem,
  InvoiceDto,
  JoinWaitlistRequest,
  LoginRequest,
  MeDto,
  PaymentCapabilitiesDto,
  PaymentInfoDto,
  PaymentMethodInfoDto,
  PaymentMethodType,
  PlansCatalogDto,
  FeaturePreviewDto,
  ProblemCode,
  ProblemDetails,
  ProvisionStep,
  RenewRequest,
  RenewResponseDto,
  RestartResultDto,
  SessionDto,
  SessionInfoDto,
  VerifyEmailResultDto,
  PasswordChangeRequest,
  SignupRequest,
  SignupResultDto,
  StatusDto,
  StatusExtrasDto,
  SystemVersionDto,
  SubdomainCheckDto,
  SubscriptionDto,
  WaitlistResultDto,
  GlucoseItemDto,
  InstancePrefsDto,
  DataSourceDto,
  MealCardsDto,
  DataSourcesDto,
  DataSourceUpdate,
  UploaderConfigDto,
  InstancePrefsUpdate,
  ProfileInput,
  AapsBuildDto,
  AapsBuildRequest,
  AapsBuildWindowAdminDto,
  AapsBuildWindowDto,
  AapsBuilderDto,
  AapsDownloadDto,
  AapsKeyDto,
  AapsStateDto,
  AapsVersionsDto,
  TherapyDto,
  JournalDto,
  JournalEntryDto,
  JournalEntryInput,
  JournalEntryPatch,
  JournalKind,
  IntakeInput,
  IntakePatch,
  MedicationDto,
  MedicationInput,
  MedicationPatch,
  MedUnit,
  MedsFilterKind,
  MedsIntakeItemDto,
  MedsReadingItemDto,
  MedsViewDto,
  ReadingInput,
  ReadingPatch,
  PaymentDto,
  ReportDto,
  UpgradeRequest,
  UpgradeResponseDto,
  VisitQuestionDto,
  VisitQuestionsDto,
  AdminPlanDto,
  AdminPlanUpdate,
  AlertPersonDto,
  AlertRecipientDto,
  AlertHistoryDto,
  AlertRecipientInput,
  AlertChannelInput,
  AlertActResult,
  AlertChannelConfirmResult,
  AlertChannelDto,

  AlertsDto,
  OnboardingDto,
  OnboardingInput,
  PushSubscriptionInput,
  PushSubscriptionsDto,
  AppDeviceStatusDto,
  AppDevicesDto,
  AppPairingCodeDto,
  PromoCodeCreate,
  PromoCodeDto,
  PromoQuoteDto,
  SchoolCardDto,
  HostBackupPanelDto,
  AdminBuildDetailDto,
  ShareCreatedDto,
  SharedViewDto,
  ShareInput,
  ShareLinkDto,
  ShareListDto,
  ShiftsDto,
  ShiftsInput,
  ShiftSlot,
  SchoolCardInput,
  TeacherViewDto,
  IceCardDto,
  IceCardInput,
  IcePublicCardDto,
  AlertsUpdate,
  ModeActivateInput,
  ModeInput,
  ModesDto,
  GearDto,
  GearListDto,
  SupplyDelivery,
  SupplyItemUpdate,
  SupplyReminderUpdate,
} from '../types';
import { deliverable, emptyAlerts, normRecipient, personAlerts, reachable, RULE_DEFS, telegramChannel, type MockRecipient } from './alerts';
import { applyOnboardingInput, computeOnboarding, emptyOnboarding, noDataReaches, type Facts, type PersonFacts } from './onboarding';

/** the demo server's VAPID public key (a sample value, no private key anywhere): the browser can subscribe to push against the mock */
export const MOCK_VAPID_PUBLIC_KEY = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';

import { MODE_LIMITS, emptyModes, endOpen, modesView, resolveEnd, validateModeInput } from './modes';
import { DEFAULT_LIFE, gearView, SUPPLY_ITEMS, type MockSupplies } from './gear';
import { mockGlucose } from './glucose';
import { addDays, emptyShifts, sharedViewOf, shiftsView, todayLocal, type MockShareLink } from './care';
import { activityOf, approvalLeavesWaiting, buildsOf, clientOf, customerPage, grantFrom, impactOf, instancesOf, MOCK_INSTANCE_MEM_MB, MOCK_REMOVAL_WINDOW_HOURS, MOCK_SEAT_HARDWARE, MOCK_SEAT_MEMORY_BUDGET, paymentsOf, regionsOf, revenueOf, seedConsole, serversOf, settingsOf, webhookReviewsOf, webhooksOf, type MockConsole, type SeededConsole } from './adminConsole';
import { accountFieldError, countActiveAccounts, limitValues, limitWriteErrors, limitsState, mergeLimits, previewAdminLimits, seatsFieldError, type LimitsProbe } from './adminLimits';
import { AAPS_KEYS_MAX, AAPS_REFRESH_MIN_MS, adminWindowDto, mockNextWindowStart, mockWindowOpen, AAPS_CONSENT_VERSION, AAPS_VERSIONS, demoAaps, downloadDto, listBuilds, liveBuild, newBuild, newKey, seedAaps, stateOf, versionsDto, type MockAaps } from './aaps';
import { buildCsv, buildJournal, buildMealCards, buildReport, buildTherapy, checkEntry, loopMealAt, normalizeTags, tzOf, unitsOf } from './journal';
import { atOutOfRange, buildMedsCsv, buildMedsView, emptyMeds, parseKinds, toFieldProblems, type MockMeds } from './meds';
import { FIXED_UNIT, MAX_MEDICATIONS, MAX_NAME, MAX_NOTE, MED_KINDS, MED_UNITS, doseIssues, glucoseMgdl, readingIssues, type RuleIssue } from '../medsRules';
import { PAYMENT_METHOD_TYPES, canTransition } from '../types';
import { emitSessionExpired } from '@/lib/sessionEvents';
import { FEATURE_CATALOG, INCIDENTS, METHOD_CURRENCY_RESTRICTIONS, MIN_CHARGE, RESERVED_SUBDOMAINS, capabilities, cloneCatalog, enabledMethods, methodMode, paymentMethods, plansResponse, resolveOffer, yearlyHintMinor, type CatalogPlan, type ResolvedOffer } from './catalog';
import type { CheckoutKind, CheckoutRec, Db } from './db';
import { DEFAULT_CLOSED_COUNTRIES, nextId } from './db';
import { DEMO_EMAIL, RETENTION_DAYS, entitlementsOf, invoicePdfUrl, makeBackups, seedCustomer, subscriptionPlan } from './seed';
import { emailOk, subdomainProblem } from '@/lib/validation';
import { ICE_DEFAULT_PUBLIC, ICE_LIMITS, icePublicOf, normalizeIcePhone } from '@/lib/ice';
import { DEFAULT_BUILD_WINDOW, validateWindow } from '@/lib/buildWindow';
import { NS_LANGUAGES, type DataSourceType } from '../types';
import { TIMEAGO_MINUTES, disablesLowAlarm, validateInstanceSettings } from '@/lib/instanceSettings';
import { ADMIN_EMAIL } from './seed';

/** admin suspension: data is kept 60 + 14 days (backend config, shown from GET /v1/me → dataDeletionAt) */
const SUSPENSION_RETENTION_DAYS = RETENTION_DAYS;
/** the backend saga (openapi AdminInstance.provisionStep): capacity → mongo → container → probe → done; on failure rolling_back → rolled_back */
/** backend MAX_INSTANCES_PER_ACCOUNT default */
const MAX_INSTANCES = 5;
const STEPS: ProvisionStep[] = ['capacity', 'mongo', 'container', 'probe', 'done'];
const MAGIC_TOKEN_RE = /^[A-Za-z0-9._~-]{8,512}$|^(expired|used|invalid)$/;
const IDEM_KEY_RE = /^[A-Za-z0-9_\-:.]{8,128}$/;
/** backend SCHOOL_LINK_TTL_DAYS default */
const SCHOOL_LINK_TTL_DAYS = 180;
/** rows saved before links expired have no `expiresAt` – like migration 021: created + 180 days */
const schoolExpiry = (r: { tokenAt: string | null; expiresAt?: string | null }) =>
  r.expiresAt ?? new Date(Date.parse(r.tokenAt ?? new Date().toISOString()) + SCHOOL_LINK_TTL_DAYS * 86_400_000).toISOString();

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

function fail(code: ProblemCode, status: number, title: string, extra: Partial<ProblemDetails> = {}): never {
  throw new ApiError(makeProblem(code, status, title, extra));
}

/** GET /v1/me/devices item: the stored phone without the mock's own switch */
function phoneView(d: NonNullable<Db['appDevices']>[number]): AppDeviceStatusDto {
  const { mockSilent: _silent, ...view } = d;
  return structuredClone(view);
}

/** the person has one of the screens (`screen_<key>`) */
const hasScreen = (sub: SubscriptionDto, ...screens: string[]) => screens.some((k) => (sub.entitlements ?? []).some((e) => e.key === `screen_${k}`));

/** backend `api/screen-gate.ts` (AUD-027): 403 `screen_not_entitled` with the key of the first screen when the person has none of the screens of the call */
function screenOf(sub: SubscriptionDto, ...screens: [string, ...string[]]): void {
  if (hasScreen(sub, ...screens)) return;
  fail('screen_not_entitled', 403, `This subscription does not include the ${screens[0]} screen`, { feature: `screen_${screens[0]}` });
}

/** backend `alertsSwitchOff`: without Notifications only switching rules off, the free rules (no data, urgent low) and switching quiet hours off pass */
function alertsSwitchOff(b: AlertsUpdate): boolean {
  return (b.rules !== undefined || b.quiet !== undefined) && (b.rules ?? []).every((r) => !r.enabled || RULE_DEFS[r.rule]?.free === true) && (!b.quiet || !b.quiet.enabled);
}

/** backend `shiftsSwitchOff`: without On-call only switching the roster or the night report off passes */
function shiftsSwitchOff(b: ShiftsInput): boolean {
  const set = Object.entries(b).filter(([, v]) => v !== undefined);
  return set.length > 0 && set.every(([k, v]) => (k === 'enabled' || k === 'nightReport') && v === false);
}

function invalid(errors: FieldProblem[]): never {
  throw new ApiError(
    makeProblem('validation_error', 422, 'Validation failed', { detail: 'One or more fields are invalid.', errors }),
  );
}

export const isAdminEmail = (email: string): boolean => email.startsWith('owner@') || email.startsWith('admin@') || email === ADMIN_EMAIL;

/** the 6-digit code of a mock "confirm your address" e-mail */
function mockCode(): string {
  return String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
}

/** 409 `email_not_verified`: no payment before the link from the confirmation e-mail is clicked (AUD-001) */
function emailNotVerified(): never {
  fail('email_not_verified', 409, 'Confirm your e-mail address first – open the link we sent');
}

/** 409 application/problem+json, code `suspended_by_admin` – paying does not unlock the account */
function suspendedByAdmin(): never {
  fail('suspended_by_admin', 409, 'Account suspended by an administrator', {
    detail: 'Payment will not lift this suspension.',
    suspensionReason: 'admin',
  });
}

const SETTINGS_KEYS = ['units', 'bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh', 'alarmHigh', 'alarmLow', 'alarmUrgentHigh', 'alarmUrgentLow', 'alarmTimeagoWarn', 'alarmTimeagoUrgent', 'language', 'dataSource'];
const DATA_SOURCES: readonly DataSourceType[] = ['xdrip', 'dexcom_share', 'libre_link_up', 'other'];

/** zod `.strict()` part of the backend schema: unknown keys, wrong types / enums, timeago minutes outside 5–720 → 422 validation_error */
function structuralSettingsErrors(s: InstanceSettingsDto | undefined): FieldProblem[] {
  if (s === undefined) return [];
  const out: FieldProblem[] = [];
  const f = (k: string, code: string) => out.push({ field: `instanceSettings.${k}`, code });
  const rec = s as Record<string, unknown>;
  for (const k of Object.keys(rec)) if (!SETTINGS_KEYS.includes(k)) f(k, 'unrecognized_keys');
  if (rec['units'] !== undefined && rec['units'] !== 'mg/dl' && rec['units'] !== 'mmol') f('units', 'invalid_enum_value');
  for (const k of ['bgLow', 'bgTargetBottom', 'bgTargetTop', 'bgHigh']) if (rec[k] !== undefined && (typeof rec[k] !== 'number' || !Number.isFinite(rec[k]))) f(k, 'invalid_type');
  for (const k of ['alarmHigh', 'alarmLow', 'alarmUrgentHigh', 'alarmUrgentLow']) if (rec[k] !== undefined && typeof rec[k] !== 'boolean') f(k, 'invalid_type');
  for (const k of ['alarmTimeagoWarn', 'alarmTimeagoUrgent']) {
    const v = rec[k];
    if (v === undefined || typeof v === 'boolean') continue;
    if (typeof v !== 'number' || !Number.isInteger(v)) f(k, 'invalid_union');
    else if (v < TIMEAGO_MINUTES[0] || v > TIMEAGO_MINUTES[1]) f(k, 'invalid_union');
  }
  if (rec['language'] !== undefined && !(NS_LANGUAGES as readonly unknown[]).includes(rec['language'])) f('language', 'invalid_enum_value');
  if (rec['dataSource'] !== undefined && !(DATA_SOURCES as readonly unknown[]).includes(rec['dataSource'])) f('dataSource', 'invalid_enum_value');
  return out;
}

/**
 * In-memory backend with the same paths/shapes as backend/openapi.yaml (see GlucoApi).
 * Time-driven behaviour (Stripe "webhook" after payment, provisioning steps) is computed lazily on each read.
 */
/** Shape returned by the mock `GET /v1/version` (same contract as the backend). */
export const MOCK_SYSTEM_VERSION: SystemVersionDto = {
  version: '0.9.0-beta.1',
  commit: 'a1b2c3d4e5f6',
  builtAt: '2026-03-15T14:30:00.000Z',
  env: 'staging',
};

export class MockApi implements GlucoApi {
  constructor(
    private db: Db,
    private persist: (db: Db) => void,
  ) {}

  /* ------------------------------------------------------------ plumbing */

  replaceDb(db: Db): void {
    this.db = db;
    this.persist(db);
  }

  getDb(): Db {
    return this.db;
  }

  private async gate(o?: CallOptions): Promise<void> {
    await sleep(this.db.flags.latencyMs, o?.signal);
    if (this.db.flags.offline) throw new ApiError(networkProblem());
  }

  /** Idempotency-Key semantics (openapi): required, 8–128 chars; same key + same body → stored result; other body → 422. */
  private async idem<T>(key: string | undefined, scope: string, body: unknown, run: () => T | Promise<T>, required = true): Promise<T> {
    await this.gate();
    this.csrfCheck();
    if (!key) {
      if (required) fail('idempotency_key_required', 400, 'Idempotency-Key header is required');
      return run();
    }
    if (!IDEM_KEY_RE.test(key)) fail('idempotency_key_invalid', 400, 'Idempotency-Key must be 8–128 characters of [A-Za-z0-9_-:.]');
    const id = `${scope}:${key}`;
    const fp = hash(JSON.stringify(body ?? null));
    const hit = this.db.idem[id];
    if (hit) {
      if (hit.fingerprint !== fp) {
        fail('idempotency_key_reuse', 422, 'Idempotency-Key was already used with a different request');
      }
      return structuredClone(hit.result) as T;
    }
    const result = await run();
    this.db.idem[id] = { fingerprint: fp, result: structuredClone(result) };
    this.persist(this.db);
    return structuredClone(result);
  }

  /**
   * CSRF double-submit (openapi: POST/PUT/PATCH/DELETE in a cookie session need `X-CSRF-Token` == cookie `gh_csrf`, else 403 `csrf_invalid`).
   * The mock has no cookies: it simulates the two interesting outcomes of the real client's behaviour.
   *  - `?mock=csrf-stale`: the first mutation meets an outdated token → 403 → the client fetches a new token (GET /auth/csrf) and repeats ONCE → success.
   *  - `?mock=csrf-broken`: the server keeps rejecting even after the refresh → the client does NOT loop and the error reaches the UI.
   * Counters (`csrfFetches`, `csrfRejections`) let tests prove "one retry, no loop".
   */
  private csrfCheck(): void {
    const db = this.db;
    const c = db.counters;
    if (db.flags.csrfBroken) {
      c.csrfRejections = (c.csrfRejections ?? 0) + 2; // the original request and the single retry
      c.csrfFetches = (c.csrfFetches ?? 0) + 1;
      fail('csrf_invalid', 403, 'CSRF token missing or invalid');
    }
    if (db.flags.csrfStale) {
      db.flags.csrfStale = false;
      c.csrfRejections = (c.csrfRejections ?? 0) + 1;
      c.csrfFetches = (c.csrfFetches ?? 0) + 1;
      db.csrf = `mock-csrf-${Math.random().toString(36).slice(2)}`;
      this.persist(db);
    }
  }

  /** the mock of the one-off `GET /v1/auth/csrf` the real client does on start (and after a 401 / 403 csrf_invalid) */
  async initSession(): Promise<void> {
    await this.gate();
    this.db.counters.csrfFetches = (this.db.counters.csrfFetches ?? 0) + 1;
    this.db.csrf = this.db.csrf ?? `mock-csrf-${Math.random().toString(36).slice(2)}`;
    this.persist(this.db);
  }

  /** 422 `method_not_available`: the method is not enabled by the server config (PAYMENT_METHODS / PayPal without PAYPAL_ENABLED) */
  private assertMethodAvailable(method: PaymentMethodType): void {
    if (!enabledMethods(this.db.flags).includes(method)) fail('method_not_available', 422, `Payment method ${method} is not available`, { method });
  }

  /** 422 `currency_not_supported_for_method` (backend assertCurrencySupported): BLIK only PLN; a free plan is never checked */
  private assertCurrencySupported(method: PaymentMethodType, plan: ResolvedOffer): void {
    if (plan.priceMinor === 0) return;
    const allowed = METHOD_CURRENCY_RESTRICTIONS[method];
    if (allowed && !allowed.includes(plan.currency)) {
      this.db.counters.currencyRejections = (this.db.counters.currencyRejections ?? 0) + 1;
      fail('currency_not_supported_for_method', 422, 'Payment method does not support this currency', {
        detail: `Payment method ${method} does not support ${plan.currency} (allowed: ${allowed.join(', ')})`,
        method,
        currency: plan.currency,
        allowedCurrencies: [...allowed],
      });
    }
  }

  /** any valid session (GET /me). An admin session without TOTP is refused like the backend does (403 admin_2fa_required). */
  private requireAnySession(): { email: string; role: 'customer' | 'admin' } {
    const s = this.sessionOrExpire();
    if (s.role === 'admin' && s.otp === false) fail('admin_2fa_required', 403, 'Admin session with 2FA required');
    return s;
  }

  /**
   * The session cookie: missing or expired → 401 `invalid_token` (cookie sessions; Bearer would say `unauthorized`).
   * `?mock=session-expired`: the cookie dies right before the next authenticated call – once; the client then shows the sign-in screen.
   */
  private sessionOrExpire(): NonNullable<Db['session']> {
    const db = this.db;
    if (db.session && db.flags.expireSession) {
      db.flags.expireSession = false;
      db.session = null;
      db.counters.sessionRejections = (db.counters.sessionRejections ?? 0) + 1;
      this.persist(db);
      emitSessionExpired();
      fail('invalid_token', 401, 'Session expired');
    }
    if (!db.session) fail('invalid_token', 401, 'Sign in required');
    return db.session;
  }

  /** customer-only endpoints: every /v1/me* except GET /v1/me answers an admin with 403 */
  private requireSession(): { email: string; role: 'customer' | 'admin' } {
    const s = this.requireAnySession();
    if (s.role !== 'customer') fail('forbidden', 403, 'Customer session required');
    return s;
  }

  private requireAdmin(): void {
    const s = this.sessionOrExpire();
    if (s.role !== 'admin' || s.otp !== true) fail('admin_2fa_required', 403, 'Admin session with 2FA required');
  }

  /* ---------------------------------------------- lazy, time-driven state */

  /** The Stripe "webhook": a paid checkout is settled `confirmMs` after the customer paid (never while `confirmHold`). */
  private settleDue(): void {
    const db = this.db;
    const now = Date.now();
    let changed = false;
    for (const cs of Object.values(db.checkouts)) {
      if (cs.status !== 'paid' || db.flags.confirmHold) continue;
      if (cs.confirmAt === null) {
        cs.confirmAt = now + db.flags.confirmMs;
        changed = true;
      }
      if (now >= cs.confirmAt) {
        this.focus(cs.subscriptionId, true);
        this.settleCheckout(cs);
        changed = true;
      }
    }
    const pr = db.provisioning;
    const sub = db.subscription;
    const ins = db.instance;
    if (pr && sub && ins && sub.status === 'pending') {
      const idx = Math.floor((now - pr.startedAt) / Math.max(1, db.flags.stepMs));
      const cap = pr.hold ? 2 : pr.fail ? 3 : STEPS.length;
      if (idx >= STEPS.length && cap === STEPS.length) {
        sub.status = 'active';
        ins.state = 'online';
        ins.healthy = true;
        ins.lastHealthAt = new Date(now).toISOString();
        ins.provisioning = null;
        db.provisioning = null;
        changed = true;
      } else {
        if (pr.fail && idx >= 4) {
          // probe failed: the saga cleans up (rolling_back, still `provisioning`), then reports rolled_back and the instance turns `failed`
          const rolledBack = idx >= 5;
          ins.state = rolledBack ? 'failed' : 'provisioning';
          ins.provisioning = { step: rolledBack ? 'rolled_back' : 'rolling_back', failed: rolledBack, waitlisted: false };
        } else {
          const at = Math.min(idx, cap, STEPS.length - 1);
          ins.state = 'provisioning';
          ins.provisioning = { step: STEPS[at] ?? null, failed: false, waitlisted: false };
        }
      }
    }
    if (changed) this.persist(db);
  }

  private settleCheckout(cs: CheckoutRec): void {
    const db = this.db;
    const sub = db.subscription;
    const plan = this.lookup(cs.planId, cs.interval, cs.currency);
    cs.status = 'settled';
    if (!sub || !plan) return;
    sub.plan = subscriptionPlan(plan);
    sub.entitlements = entitlementsOf(plan);
    sub.paymentMethod = cs.method;
    sub.billingMode = cs.billingMode;
    sub.blikMode = cs.method === 'blik' ? cs.billingMode : null;
    const end = plan.interval === 'year' ? addMonthsIso(12) : addMonthsIso(1);
    if (cs.kind === 'initial') {
      // pending_payment → provisioning; the instance is built step by step (settleDue), then the subscription turns active
      sub.currentPeriodEnd = end;
      sub.nextBillingAt = cs.billingMode === 'recurring' ? end : null;
      sub.renewalRequired = cs.billingMode === 'manual_renewal';
      db.provisioning = { startedAt: Date.now(), hold: db.flags.provisionHold, fail: db.flags.provisionFail };
      if (db.instance) db.instance.provisioning = { step: STEPS[0] ?? null, failed: false, waitlisted: false };
    } else {
      // renewal / upgrade: suspended | past_due → active (payment-suspended only; admin suspension never gets here)
      if (sub.suspensionReason === 'admin') return;
      sub.status = 'active';
      sub.suspensionReason = null;
      sub.suspendedAt = null;
      sub.dataRetainedUntil = null;
      sub.graceUntil = null;
      sub.deletionScheduled = false;
      sub.cancelAtPeriodEnd = false;
      sub.providerSubscriptionEnded = false;
      sub.currentPeriodEnd = end;
      sub.nextBillingAt = cs.billingMode === 'recurring' ? end : null;
      sub.renewalRequired = cs.billingMode === 'manual_renewal';
      if (db.instance) {
        db.instance.state = 'online';
        db.instance.healthy = true;
        db.instance.lastHealthAt = new Date().toISOString();
      }
      const inv: InvoiceDto = {
        id: nextId(db, 'inv'),
        number: `GH-2026-${1043 + db.counters.checkouts}`,
        issuedAt: new Date().toISOString(),
        amountMinor: cs.amountMinor,
        currency: cs.currency,
        status: 'paid',
        method: cs.method,
        pdfUrl: invoicePdfUrl(`GH-2026-${1043 + db.counters.checkouts}`, cs.amountMinor, cs.currency),
      };
      db.invoices = db.invoices.filter((i) => i.status !== 'failed');
      db.invoices.unshift(inv);
    }
  }

  /* ------------------------------------------------------------ catalogue */

  private catalog(): CatalogPlan[] {
    return (this.db.planCatalog ??= cloneCatalog());
  }

  /** resolve a catalog id or a legacy price id; 422 plus_yearly_only, 404 when it is not for sale */
  private orderable(planId: string, interval?: string | null, currency?: string | null): ResolvedOffer {
    const r = resolveOffer(this.catalog(), { planId, interval, currency });
    if (r.kind === 'plus_monthly') fail('plus_yearly_only', 422, 'Plus is available only as a yearly plan');
    if (r.kind === 'ok' && r.offer.tier !== 'trial' && r.offer.priceMinor > 0 && !r.offer.purchasable) {
      fail('price_not_purchasable', 422, 'This price cannot be purchased');
    }
    if (r.kind !== 'ok' || !r.offer.active || (r.offer.tier !== 'trial' && r.offer.priceMinor <= 0)) fail('plan_not_found', 404, 'Unknown plan');
    return r.offer;
  }

  /** like orderable, but a missing cell returns undefined (renew of an unknown snapshot) */
  private lookup(planId: string, interval?: string | null, currency?: string | null): ResolvedOffer | undefined {
    const r = resolveOffer(this.catalog(), { planId, interval, currency });
    return r.kind === 'ok' ? r.offer : undefined;
  }

  /**
   * GET /v1/plans: `suggestedCurrency` by the backend's rule (`suggestCurrency`: PL → PLN, the EU → EUR, the rest → USD) from the country a scenario
   * places the visitor in (`flags.countryHint`, what CF-IPCountry is to the backend); no hint (null) is EUR. Unset keeps the demo's EUR, so the demo
   * and the scenarios written before the hint stay as they were.
   */
  async getPlans(o?: CallOptions): Promise<PlansCatalogDto> {
    await this.gate(o);
    const hint = this.db.flags.countryHint;
    return plansResponse(this.catalog(), hint ? currencyForCountry(hint) : 'EUR');
  }

  /** the backend's quotePromo (backend/src/services/promo.ts). A code may name the catalog id or a legacy price id. */
  private quotePromo(raw: string, plan: ResolvedOffer): PromoQuoteDto {
    const code = raw.trim().toUpperCase();
    const p = (this.db.promoCodes ?? []).find((x) => x.code === code);
    const reject = (reason: string, msg: string): never => fail('promo_invalid', 422, msg, { errors: [{ field: 'promoCode', code: reason, message: msg }] });
    if (!p || !p.active) return reject('not_found', 'This code does not exist or is no longer active');
    if (p.validUntil && Date.parse(p.validUntil) <= Date.now()) return reject('expired', 'This code has expired');
    if (p.maxRedemptions !== null && p.redemptions >= p.maxRedemptions) return reject('used_up', 'This code has been used up');
    const ids = [plan.publicId, plan.catalogId, plan.legacyId].filter((x): x is string => !!x);
    if (plan.priceMinor <= 0 || (p.planIds?.length && !p.planIds.some((id) => ids.includes(id)))) return reject('plan', 'This code is not valid for this plan');
    if (p.amountOffMinor !== null && p.currency !== plan.currency) return reject('currency', 'This code is for another currency');
    if (this.db.session && (this.db.promoUsed ?? []).includes(code)) return reject('already_used', 'You have already used this code');
    const discountMinor = p.percentOff !== null ? Math.round((plan.priceMinor * p.percentOff) / 100) : p.amountOffMinor!;
    const amountMinor = plan.priceMinor - discountMinor;
    if (amountMinor < MIN_CHARGE[plan.currency]) return reject('too_large', 'The discount is larger than this payment allows');
    return { code, percentOff: p.percentOff, discountMinor, amountMinor, priceMinor: plan.priceMinor, currency: plan.currency };
  }

  async checkPromo(body: { code: string; planId: string; interval?: string | null; currency?: string | null }): Promise<PromoQuoteDto> {
    await this.gate();
    const plan = this.lookup(body.planId, body.interval, body.currency);
    if (!plan || !plan.active || (plan.tier !== 'trial' && plan.priceMinor <= 0)) return fail('plan_not_found', 404, 'Unknown plan');
    return this.quotePromo(body.code, plan);
  }

  async getStatus(o?: CallOptions): Promise<StatusDto> {
    await this.gate(o);
    const c = this.db.capacity;
    return {
      status: 'degraded',
      beta: true,
      capacity: { total: c.total, taken: c.taken, free: Math.max(0, c.total - c.taken) },
      instances: { online: 83, offline: 1 },
      components: [
        { code: 'web', state: 'operational' },
        { code: 'instances', state: 'operational' },
        { code: 'alerts', state: 'degraded' },
        { code: 'background', state: 'operational' },
      ],
      checkedAt: new Date().toISOString(),
    };
  }

  async getSystemVersion(o?: CallOptions): Promise<SystemVersionDto> {
    await this.gate(o);
    return { ...MOCK_SYSTEM_VERSION };
  }

  async getStatusExtras(o?: CallOptions): Promise<StatusExtrasDto | null> {
    await this.gate(o);
    const now = Date.now();
    const days = Array.from({ length: 30 }, (_, i) => (i === 11 ? 'outage' : i === 4 || i === 17 ? 'degraded' : 'ok')) as StatusExtrasDto['days'];
    return structuredClone({
      days,
      measuredUptimePct: 99.6,
      incidents: INCIDENTS.map((i) => ({
        id: i.id,
        status: i.status,
        startedAt: new Date(now - i.daysAgo * 86_400_000).toISOString(),
        resolvedAt: i.status === 'resolved' ? new Date(now - i.daysAgo * 86_400_000 + 4 * 60_000).toISOString() : null,
        title: i.title,
        body: i.body,
      })),
    });
  }

  async getPaymentCapabilities(o?: CallOptions): Promise<PaymentCapabilitiesDto> {
    await this.gate(o);
    return capabilities(this.db.flags);
  }

  /** GET /v1/payment-methods[?currency=]: public, the list the order form and the pay dialog render (nothing hard-coded in the UI) */
  async getPaymentMethods(currency?: string, o?: CallOptions): Promise<PaymentMethodInfoDto[]> {
    await this.gate(o);
    return structuredClone(paymentMethods(this.db.flags, currency));
  }

  async checkSubdomain(name: string, o?: CallOptions): Promise<SubdomainCheckDto> {
    await this.gate(o);
    const n = name.trim().toLowerCase();
    const bad = subdomainProblem(n);
    if (bad) return { name: n, available: false, reason: bad };
    if (RESERVED_SUBDOMAINS.includes(n)) return { name: n, available: false, reason: 'reserved' };
    if (this.db.adminCustomers.some((c) => c.subdomain === n)) return { name: n, available: false, reason: 'taken' };
    return { name: n, available: true };
  }

  /** GET /v1/country/hint: the demo visitor is in Poland unless a scenario says otherwise (`flags.countryHint`) */
  async getCountryHint(o?: CallOptions): Promise<CountryHintDto> {
    await this.gate(o);
    const country = this.db.flags.countryHint === undefined ? 'PL' : this.db.flags.countryHint;
    return country ? { country, source: 'language' } : { country: null, source: null };
  }

  /** the backend's `countryCode` schema: a value that is not a country is 422 on the field `country`; undefined stays undefined */
  private countryInput(raw: string | undefined): string | undefined {
    if (raw === undefined) return undefined;
    const country = typeof raw === 'string' ? normalizeCountry(raw) : null;
    if (!country) invalid([{ field: 'country', code: 'custom' }]);
    return country as string;
  }

  /** the backend's `assertCountryOpen`: a country whose region does not take people yet is 409 `region_not_open` (with the region from the data); nothing is created */
  private assertCountryOpen(country: string | null | undefined): void {
    if (!country) return;
    const region = (this.db.flags.closedCountries ?? DEFAULT_CLOSED_COUNTRIES)[country];
    if (region !== undefined) fail('region_not_open', 409, 'GlucareHub does not serve this country yet: join the waiting list', { country, region });
  }

  async joinWaitlist(req: JoinWaitlistRequest): Promise<WaitlistResultDto> {
    await this.gate();
    if (!emailOk(req.email)) invalid([{ field: 'email', code: 'invalid_string' }]);
    if (!req.consent) invalid([{ field: 'consent', code: 'invalid_literal' }]);
    const country = this.countryInput(req.country);
    const email = req.email.trim().toLowerCase();
    let idx = this.db.waitlist.indexOf(email);
    if (idx < 0) {
      this.db.waitlist.push(email);
      this.db.counters.waitlist += 1;
      idx = this.db.waitlist.length - 1;
    }
    const countries = (this.db.waitlistCountry ??= {});
    if (country && !countries[email]) countries[email] = country;
    this.persist(this.db);
    return { position: this.db.capacity.waitlist + idx + 1 };
  }

  /* ----------------------------------------------------------------- auth */

  /** cookie session (SESSION_BEARER_ENABLED=false): `{tokenType:'cookie', expiresAt}` – no token in the body, the browser holds `gh_session` */
  private token(): SessionInfoDto {
    this.db.csrf = this.db.csrf ?? `mock-csrf-${Math.random().toString(36).slice(2)}`;
    return { tokenType: 'cookie', expiresAt: addDaysIso(7) };
  }

  async signup(req: SignupRequest): Promise<SignupResultDto> {
    await this.gate();
    const errors: FieldProblem[] = [];
    if (!emailOk(req.email)) errors.push({ field: 'email', code: 'invalid_string' });
    if (req.password !== undefined && req.password.length < 10) errors.push({ field: 'password', code: 'too_small' });
    if (!req.consents?.terms) errors.push({ field: 'consents.terms', code: 'invalid_literal' });
    if (!req.consents?.privacy) errors.push({ field: 'consents.privacy', code: 'invalid_literal' });
    if (!req.consents?.healthData) errors.push({ field: 'consents.healthData', code: 'invalid_literal' });
    if (errors.length) invalid(errors);
    const country = this.countryInput(req.country);
    this.assertCountryOpen(country);
    const email = req.email.trim().toLowerCase();
    if (this.db.adminCustomers.some((c) => c.email === email) || (this.db.account?.email === email && this.db.subscription)) {
      fail('email_in_use', 409, 'An account with this e-mail already exists');
    }
    this.db.counters.signups += 1;
    // like the backend: the address is not confirmed yet – a confirmation e-mail goes out (the demo mailbox is MockControl.confirmEmail)
    const now = Date.now();
    // a pending (unconfirmed) registration of the same address is taken over like on the backend: new password, new e-mail, same answer as a new account
    this.db.account = {
      id: nextId(this.db, 'acc'), email, locale: req.locale, timezone: req.timezone, country: country ?? null, createdAt: new Date(now).toISOString(),
      emailVerified: false, verifyMailAt: now, verifyMails: [now], verifyCode: mockCode(), codeFailures: 0, passwordSet: req.password !== undefined,
    };
    this.db.subscription = null;
    this.db.instance = null;
    this.db.invoices = [];
    this.db.backups = [];
    this.db.session = { email, role: 'customer' };
    this.persist(this.db);
    return { accountId: this.db.account.id, emailVerified: false, session: this.token() };
  }

  /**
   * Mock rules: any e-mail + non-empty password signs in as a customer (admin addresses are refused – see adminLogin).
   * When there is no matching customer the lifecycle demo customer (active Standard) is created for that e-mail.
   */
  async login(req: LoginRequest): Promise<SessionInfoDto> {
    await this.gate();
    if (!emailOk(req.email) || !req.password) {
      fail('invalid_credentials', 401, 'Invalid e-mail or password');
    }
    const email = req.email.trim().toLowerCase();
    // backend: POST /auth/login for an admin is ALWAYS 401 invalid_credentials (admins sign in only through /admin/login with a TOTP code)
    if (isAdminEmail(email)) fail('invalid_credentials', 401, 'Invalid e-mail or password');
    if (!this.db.account || this.db.account.email !== email) seedCustomer(this.db, { email });
    // backend: the right password of an account whose address is not confirmed yet gives no session
    if (this.db.account?.emailVerified === false) fail('email_not_verified', 403, 'Confirm your e-mail address first – use the link we sent, or sign in with an e-mail link');
    if (this.db.account) delete this.db.account.emailAuthAt;
    this.db.session = { email, role: 'customer' };
    this.persist(this.db);
    return this.token();
  }

  /**
   * POST /v1/admin/login – one step. Mock rules: the account must be an admin address (`admin@…` / `owner@…`), the password must be
   * non-empty and not `wrong` → otherwise 401 invalid_credentials (no hint which part was wrong). The code must be 6 digits (else 422
   * validation_error on `totp`); `000000` and any code that was already accepted → 401 totp_required (anti-replay). Session: 2 h.
   */
  async adminLogin(req: AdminLoginRequest): Promise<SessionInfoDto> {
    await this.gate();
    const errors: FieldProblem[] = [];
    if (!emailOk(req.email)) errors.push({ field: 'email', code: 'invalid_string' });
    if (typeof req.password !== 'string' || !req.password) errors.push({ field: 'password', code: 'too_small' });
    if (typeof req.totp !== 'string' || !/^\d{6}$/.test(req.totp)) errors.push({ field: 'totp', code: 'invalid_string' });
    if (errors.length) invalid(errors);
    const email = req.email.trim().toLowerCase();
    if (!isAdminEmail(email) || req.password === 'wrong') fail('invalid_credentials', 401, 'Invalid e-mail or password');
    if (req.totp === '000000' || this.db.usedTotp.includes(req.totp)) fail('totp_required', 401, 'A valid one-time code is required');
    this.db.usedTotp.push(req.totp);
    this.db.session = { email, role: 'admin', otp: true };
    this.persist(this.db);
    this.db.csrf = this.db.csrf ?? `mock-csrf-${Math.random().toString(36).slice(2)}`;
    return { tokenType: 'cookie', expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString() };
  }

  async requestMagicLink(email: string): Promise<void> {
    await this.gate();
    if (!emailOk(email)) invalid([{ field: 'email', code: 'invalid_string' }]);
  }

  /**
   * Mock rules for the token (what a tester types into /auth/verify?token=…):
   *  - `expired`  → 401 token_expired      - `used` → 401 token_used      - `invalid` or a malformed token → 401 invalid_token
   *  - any other well-formed token (≥ 8 chars of A-Za-z0-9._~-) signs in ONCE; redeeming it again → 401 token_used.
   * The real backend (today) answers all three failures with one 401 `invalid_token`.
   */
  async verifyMagicLink(token: string): Promise<SessionInfoDto> {
    await this.gate();
    const invalidToken = () => fail('invalid_token', 401, 'Link is invalid');
    // like the backend: an EMPTY token fails request validation (422, min length 1); any other bad/short token ("abc") is 401 invalid_token
    if (token === '') invalid([{ field: 'token', code: 'too_small', message: 'Too small: expected string to have >=1 characters' }]);
    if (typeof token !== 'string' || !MAGIC_TOKEN_RE.test(token) || token === 'invalid') invalidToken();
    if (token === 'expired') fail('token_expired', 401, 'Link has expired');
    const fp = hash(`magic:${token}`);
    const used = this.db.usedLinks ?? (this.db.usedLinks = []);
    if (token === 'used' || used.includes(fp)) fail('token_used', 401, 'Link was already used');
    used.push(fp);
    if (!this.db.account) seedCustomer(this.db);
    // the link came to the account's address: it confirms the address too (backend: and removes a password set before, like a link from another browser)
    if (this.db.account) {
      if (this.db.account.emailVerified === false) this.db.account.passwordSet = false;
      this.db.account.emailVerified = true;
      this.db.account.emailAuthAt = Date.now();
    }
    this.db.session = { email: this.db.account?.email ?? DEMO_EMAIL, role: 'customer' };
    this.persist(this.db);
    return this.token();
  }

  /**
   * Mock rules for the token like the sign-in link (`expired`, `used`, `invalid`, one-time); it confirms the address of the current account.
   * "The browser of the sign-up" = the mock session is this account's: the password stays; without it the password is removed (`passwordReset`).
   */
  async verifyEmail(token: string): Promise<VerifyEmailResultDto> {
    await this.gate();
    const invalidToken = () => fail('invalid_token', 401, 'Link is invalid');
    if (token === '') invalid([{ field: 'token', code: 'too_small', message: 'Too small: expected string to have >=1 characters' }]);
    if (typeof token !== 'string' || !MAGIC_TOKEN_RE.test(token) || token === 'invalid' || !this.db.account) invalidToken();
    if (token === 'expired') fail('token_expired', 401, 'This link has expired');
    const fp = hash(`verify:${token}`);
    const used = this.db.usedLinks ?? (this.db.usedLinks = []);
    if (token === 'used' || used.includes(fp)) fail('token_used', 401, 'This link has already been used');
    used.push(fp);
    const a = this.db.account!;
    const sameBrowser = this.db.session?.role === 'customer' && this.db.session.email === a.email;
    const passwordReset = a.emailVerified === false && !sameBrowser && a.passwordSet !== false;
    if (a.emailVerified === false && !sameBrowser) a.passwordSet = false;
    a.emailVerified = true;
    a.emailAuthAt = Date.now();
    this.db.session = { email: a.email, role: 'customer' };
    this.persist(this.db);
    return { ...this.token(), passwordReset };
  }

  /** POST /v1/auth/verify-email/code: the code of the latest e-mail (MockControl.verificationCode) confirms the address, the password stays; 5 wrong codes lock it */
  async verifyEmailCode(code: string): Promise<SessionInfoDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const a = this.db.account;
    if (!a || a.emailVerified !== false) return this.token();
    const failures = a.codeFailures ?? 0;
    if (failures >= 5) fail('verification_code_locked', 429, 'Too many wrong codes – open the link from the e-mail instead');
    const typed = code.replace(/[\s-]/g, '');
    if (!/^\d{6}$/.test(typed) || typed !== a.verifyCode) {
      if (/^\d{6}$/.test(typed) && a.verifyCode) a.codeFailures = failures + 1;
      this.persist(this.db);
      fail('verification_code_invalid', 422, 'This code is not valid – check the latest e-mail or send a new one', { triesLeft: 5 - (a.codeFailures ?? 0) });
    }
    a.emailVerified = true;
    a.emailAuthAt = Date.now();
    delete a.verifyCode;
    this.persist(this.db);
    return this.token();
  }

  /**
   * PUT /v1/me/password. Mock rules: the current password `wrong` is refused (any other is "right"); without it only within 15 min of a link or code
   * from the e-mail (`emailAuthAt`); 10–200 characters. Other devices are signed out on the backend; the mock has one session, it stays.
   */
  async setPassword(req: PasswordChangeRequest): Promise<SessionInfoDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const a = this.db.account;
    if (!a) fail('invalid_token', 401, 'Session is no longer valid');
    if (a.emailVerified === false) emailNotVerified();
    if (typeof req.newPassword !== 'string' || req.newPassword.length < 10 || req.newPassword.length > 200) invalid([{ field: 'newPassword', code: 'too_small' }]);
    if (req.currentPassword !== undefined) {
      if (a.passwordSet === false || req.currentPassword === 'wrong') fail('invalid_current_password', 403, 'The current password is not correct');
    } else if (!a.emailAuthAt || Date.now() - a.emailAuthAt > 15 * 60_000) {
      fail('reauth_required', 403, 'Enter the current password, or sign in with an e-mail link and set the new one within 15 minutes');
    }
    a.passwordSet = true;
    delete a.emailAuthAt;
    this.persist(this.db);
    return this.token();
  }

  /** POST /v1/auth/verify-email/resend: at most every 60 s and 5 an hour (429 verification_resend_throttled); a confirmed account sends nothing */
  async resendEmailVerification(): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const a = this.db.account;
    if (!a || a.emailVerified !== false) return;
    const now = Date.now();
    const lastHour = (a.verifyMails ?? []).filter((t) => now - t < 3_600_000);
    const wait = a.verifyMailAt ? 60_000 - (now - a.verifyMailAt) : 0;
    if (wait > 0 || lastHour.length >= 5) {
      fail('verification_resend_throttled', 429, 'A confirmation link was sent a moment ago – check the inbox or try again later', { retryAfterSeconds: Math.max(1, Math.ceil((wait > 0 ? wait : 3_600_000) / 1000)) });
    }
    a.verifyMailAt = now;
    a.verifyMails = [...lastHour, now];
    a.verifyCode = mockCode();
    this.persist(this.db);
  }

  /** demo mailbox (MockControl): the customer opened the link from the confirmation e-mail */
  confirmEmail(): void {
    if (this.db.account) this.db.account.emailVerified = true;
    this.persist(this.db);
  }

  /** demo mailbox (MockControl): the code in the latest confirmation e-mail */
  verificationCode(): string | null {
    const a = this.db.account;
    return a?.emailVerified === false ? (a.verifyCode ?? null) : null;
  }

  /** POST /v1/auth/logout – customer AND admin (also a session without 2FA); bumps token_version, so the session is gone everywhere */
  async logout(): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.sessionOrExpire();
    this.db.counters.logouts = (this.db.counters.logouts ?? 0) + 1;
    this.db.session = null;
    this.persist(this.db);
  }

  async getSession(o?: CallOptions): Promise<SessionDto> {
    await this.gate(o);
    // GET /auth/session never answers 401: no (or a dead) cookie → `{authenticated:false}`. The `session-expired` flag is consumed by the next data call instead.
    const s = this.db.session;
    if (s?.role === 'admin' && s.otp === false) return { authenticated: false };
    if (!s) return { authenticated: false };
    return s.role === 'customer' ? { authenticated: true, email: s.email, role: s.role, country: this.db.account?.country ?? null } : { authenticated: true, email: s.email, role: s.role };
  }

  /* -------------------------------------------------------------- customer */

  /** all instances of the account, oldest first */
  private slots(): { subscription: SubscriptionDto; instance: InstanceDto | null }[] {
    const db = this.db;
    const cur = db.subscription ? [{ subscription: db.subscription, instance: db.instance }] : [];
    const rank = (id: string) => (db.instanceOrder ?? []).indexOf(id); // seeded instances (not in the list) come first
    return [...(db.others ?? []), ...cur].sort((a, b) => rank(a.subscription.id) - rank(b.subscription.id));
  }

  /** brings the given instance into focus (`db.subscription` / `db.instance`); unknown id → 404 like the backend (no IDOR) */
  private focus(subscriptionId?: string, quiet = false): void {
    const db = this.db;
    if (!subscriptionId || db.subscription?.id === subscriptionId) return;
    const idx = (db.others ?? []).findIndex((o) => o.subscription.id === subscriptionId);
    if (idx < 0) {
      if (quiet) return;
      fail('subscription_not_found', 404, 'No subscription');
    }
    const others = db.others ?? [];
    const [next] = others.splice(idx, 1);
    if (db.subscription) others.push({ subscription: db.subscription, instance: db.instance, backups: db.backups, provisioning: db.provisioning });
    db.others = others;
    db.subscription = next!.subscription;
    db.instance = next!.instance;
    db.backups = next!.backups;
    db.provisioning = next!.provisioning;
    this.persist(db);
  }

  private sub(subscriptionId?: string): SubscriptionDto {
    this.requireSession();
    this.focus(subscriptionId);
    this.settleDue();
    if (!this.db.subscription) fail('subscription_not_found', 404, 'No subscription');
    return this.db.subscription;
  }

  async getMe(o?: CallOptions): Promise<MeDto> {
    await this.gate(o);
    const s = this.requireAnySession();
    if (s.role === 'admin') {
      // openapi Me: an admin (2FA session) has role=admin, subscription = instance = null
      return { id: 'acc_admin', email: s.email, emailVerified: true, passwordSet: true, role: 'admin', locale: 'en', timezone: 'UTC', country: null, createdAt: addDaysIso(-400), status: null, subscription: null, instance: null, instances: [], suspendedAt: null, dataDeletionAt: null };
    }
    this.settleDue();
    const a = this.db.account;
    const sub = this.db.subscription;
    return structuredClone({
      id: a?.id ?? 'acc_unknown',
      email: a?.email ?? s.email,
      role: s.role,
      locale: a?.locale ?? 'en',
      timezone: a?.timezone ?? 'UTC',
      country: a?.country ?? null,
      createdAt: a?.createdAt ?? new Date().toISOString(),
      emailVerified: a?.emailVerified !== false,
      passwordSet: a?.passwordSet !== false,
      status: sub?.status ?? null,
      // `access` like the backend: derived from the current grant / plan / status at read time, never stored
      subscription: sub ? withAccess(sub) : sub,
      instance: this.db.instance,
      instances: this.slots().map((x) => ({ ...x, subscription: withAccess(x.subscription) })),
      // backend GET /me: only while suspended; dataDeletionAt = subscription.dataRetainedUntil (also in scheduled_deletion, where `deletionScheduled` is set)
      suspendedAt: sub?.status === 'suspended' ? sub.suspendedAt : null,
      dataDeletionAt: sub?.status === 'suspended' ? sub.dataRetainedUntil : null,
    });
  }

  /**
   * PUT /v1/me/country (backend `setOwnCountry`): allowed while the account has no country (also with people: accounts from before the field) or no person yet;
   * then 409 `country_locked`. The same value again changes nothing. A country whose region is not open is 409 `region_not_open`, a non-country is 422.
   */
  async setCountry(country: string): Promise<CountryResultDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const next = this.countryInput(country) as string;
    const account = this.db.account;
    const from = account?.country ?? null;
    if (from === next) return { country: next };
    if (from !== null && this.slots().some((x) => x.subscription.status !== 'deleted')) {
      fail('country_locked', 409, 'The country can no longer be changed here: contact support');
    }
    this.assertCountryOpen(next);
    if (account) account.country = next;
    this.persist(this.db);
    return { country: next };
  }

  /**
   * GET /v1/me/subscription. `entitlements[]` is what the account menu reads.
   * `screen_*` keys are mocked here until the backend `features` table lists them;
   * `aaps_build` is the real AAPS key.
   */
  async getSubscription(o?: CallOptions & { subscriptionId?: string }): Promise<SubscriptionDto> {
    await this.gate(o);
    const sub = structuredClone(this.sub(o?.subscriptionId));
    sub.entitlements ??= [];
    return withAccess(sub);
  }

  private startCheckout(kind: CheckoutKind, method: PaymentMethodType, plan: ResolvedOffer, billingMode: CheckoutRec['billingMode'], promoCode?: string): PaymentInfoDto {
    const quote = promoCode ? this.quotePromo(promoCode, plan) : null;
    const amountMinor = quote ? quote.amountMinor : plan.priceMinor;
    const id = nextId(this.db, 'cs');
    const rec: CheckoutRec = { id, kind, method, planId: plan.publicId, interval: plan.interval, amountMinor, currency: plan.currency, billingMode, status: 'open', confirmAt: null, subscriptionId: this.db.subscription?.id };
    this.db.checkouts[id] = rec;
    this.db.counters.checkouts += 1;
    return {
      method,
      provider: 'stripe',
      billingMode,
      blikMode: method === 'blik' ? billingMode : null,
      amountMinor,
      currency: plan.currency,
      checkoutUrl: `/mock/checkout/${id}`,
      promo: quote ? { code: quote.code, priceMinor: quote.priceMinor, discountMinor: quote.discountMinor } : null,
    };
  }

  private billingModeFor(method: PaymentMethodType, plan: ResolvedOffer): CheckoutRec['billingMode'] {
    if (plan.priceMinor === 0) return 'manual_renewal';
    return methodMode(method, this.db.flags, plan.currency); // same source as GET /v1/payment-methods
  }

  async checkout(req: CheckoutRequest, key: string): Promise<CheckoutResponseDto> {
    return this.idem(key, 'checkout', req, () => {
      this.requireSession();
      const db = this.db;
      const all = this.slots().map((x) => x.subscription);
      if (all.some((x) => x.suspensionReason === 'admin')) suspendedByAdmin();
      // backend: no payment before the address is confirmed (AUD-001)
      if (db.account?.emailVerified === false) emailNotVerified();
      // an unpaid order of the account is reused (backend: pending_payment), never a second one
      const unpaid = [
        ...(db.subscription && !db.provisioning ? [db.subscription] : []),
        ...(db.others ?? []).filter((o) => !o.provisioning).map((o) => o.subscription),
      ];
      const pending = unpaid.find((x) => x.status === 'pending');
      if (pending) this.focus(pending.id);
      let live = pending ? db.subscription : null;
      const errors: FieldProblem[] = [];
      if (typeof req.apiSecret !== 'string' || req.apiSecret.length < 12 || req.apiSecret.length > 64 || /\s/.test(req.apiSecret)) {
        errors.push({ field: 'apiSecret', code: req.apiSecret && req.apiSecret.length > 64 ? 'too_big' : 'too_small' });
      }
      if (req.method && !(PAYMENT_METHOD_TYPES as readonly string[]).includes(req.method)) errors.push({ field: 'method', code: 'invalid_enum_value' });
      errors.push(...structuralSettingsErrors(req.instanceSettings));
      if (errors.length) invalid(errors);
      const orderCountry = this.countryInput(req.country);
      // backend order: method availability → semantic instanceSettings check → plan / subdomain / capacity
      if (req.method) this.assertMethodAvailable(req.method);
      if (req.instanceSettings) {
        const units = req.instanceSettings.units ?? req.settings?.units ?? 'mg/dl';
        const issues = validateInstanceSettings(req.instanceSettings, units);
        if (issues.length) {
          fail('invalid_instance_settings', 422, 'Instance settings are not valid', {
            detail: issues.map((i) => `${i.field.replace('instanceSettings.', '')}: ${i.message}`).join('; '),
            errors: issues.map((i) => ({ field: i.field, code: i.code, message: i.message })),
          });
        }
      }
      const plan = this.orderable(req.planId, req.interval, req.currency);
      this.assertCurrencySupported(req.method ?? 'card', plan);
      const bad = subdomainProblem(req.subdomain);
      if (bad) fail('subdomain_invalid', 422, `Subdomain is not allowed: ${bad}`, { detail: `Subdomain is not allowed: ${bad}`, reason: bad });
      const sd = req.subdomain.trim().toLowerCase();
      if (RESERVED_SUBDOMAINS.includes(sd)) fail('subdomain_invalid', 422, 'Subdomain is not allowed: reserved', { detail: 'Subdomain is not allowed: reserved', reason: 'reserved' });
      // the country of the account (backend countryForCheckout, before the checks that follow): its own wins, else the one in the order; a closed region refuses the order
      const country = db.account?.country ?? orderCountry ?? null;
      this.assertCountryOpen(country);
      if (db.adminCustomers.some((c) => c.subdomain === sd)) fail('subdomain_taken', 409, 'Subdomain is already taken');
      // backend: one free trial per account (AUD-058), refused after the instance limit and the capacity; here before the focus swap below, so a refused order changes nothing.
      // An account with an active grant on a live person orders a trial for the next person (owner decision 9.10.2026).
      const granted = all.some((x) => x.status !== 'deleted' && !x.deletionRequestedByCustomer && !!x.grant && (x.grant.until === null || Date.parse(x.grant.until) > Date.now()));
      const trialTaken = plan.priceMinor === 0 && db.trialUsed === true && !granted;
      const refuseTrial = () => fail('trial_already_used', 409, 'This account has already used its free trial – choose a paid plan');
      if (!live) {
        if (all.some((x) => x.status === 'past_due' || x.status === 'suspended' || x.deletionScheduled)) {
          fail('outstanding_payment', 409, 'Settle the unpaid instance first');
        }
        if (all.length >= MAX_INSTANCES) fail('instance_limit_reached', 409, 'Instance limit reached', { limit: MAX_INSTANCES });
        if (trialTaken) refuseTrial();
        if (db.subscription) {
          // the new instance takes the focus; the current one joins the others
          db.others = [...(db.others ?? []), { subscription: db.subscription, instance: db.instance, backups: db.backups, provisioning: db.provisioning }];
          db.subscription = null;
          db.instance = null;
          db.provisioning = null;
          live = null;
        }
      }
      if (!live && db.capacity.taken >= db.capacity.total) fail('capacity_full', 409, 'No free slots – join the waitlist');
      if (live && trialTaken) refuseTrial();
      // the order goes through: an account that had no country keeps the one it ordered with (a refused order saves nothing, as the backend rolls the transaction back)
      if (db.account && !db.account.country && country) db.account.country = country;
      const method: PaymentMethodType = req.method ?? 'card';
      const billingMode = this.billingModeFor(method, plan);
      const free = plan.priceMinor === 0;
      const effMethod: PaymentMethodType | 'none' = free ? 'none' : method;
      if (!live) db.capacity.taken += 1;
      const subId = live?.id ?? nextId(db, 'sub');
      if (!live) db.instanceOrder = [...(db.instanceOrder ?? []), subId];
      const instId = db.instance?.id ?? nextId(db, 'ins');
      db.subscription = {
        id: subId,
        status: 'pending',
        plan: subscriptionPlan(plan),
        entitlements: entitlementsOf(plan),
        billingMode,
        paymentMethod: effMethod,
        blikMode: effMethod === 'blik' ? billingMode : null,
        currentPeriodEnd: null,
        nextBillingAt: null,
        cancelAtPeriodEnd: false,
        renewalRequired: false,
        providerSubscriptionEnded: false,
        graceUntil: null,
        suspendedAt: null,
        suspensionReason: null,
        dataRetainedUntil: null,
        deletionScheduled: false,
        deletionRequestedByCustomer: false,
      };
      db.instance = {
        id: instId,
        subdomain: sd,
        url: instanceUrl(sd),
        legacyHost: null,
        legacyUntil: null,
        state: 'provisioning',
        healthy: null,
        lastHealthAt: null,
        memLimitMb: 256,
        settings: { ...req.settings, ...(req.instanceSettings?.units ? { units: req.instanceSettings.units } : {}), ...(req.instanceSettings ? { instanceSettings: req.instanceSettings } : {}) },
        provisioning: { step: null, failed: false, waitlisted: false },
        regionFeatures: { aaps_build: true },
      };
      db.provisioning = null;
      let payment: PaymentInfoDto;
      if (free) {
        // price 0 → no provider (202): the trial period is activated at once and the instance is built
        db.trialUsed = true;
        payment = { method: 'none', provider: null, billingMode, blikMode: null, amountMinor: 0, currency: plan.currency, checkoutUrl: null };
        const end = addDaysIso(plan.intervalCount);
        db.subscription.currentPeriodEnd = end;
        db.provisioning = { startedAt: Date.now(), hold: db.flags.provisionHold, fail: db.flags.provisionFail };
        db.instance.provisioning = { step: STEPS[0] ?? null, failed: false, waitlisted: false };
      } else {
        payment = this.startCheckout('initial', method, plan, billingMode, req.promoCode);
      }
      if (disablesLowAlarm(req.instanceSettings)) db.counters.alarmAudits += 1;
      db.backups = [];
      return { subscriptionId: subId, instanceId: instId, status: 'pending' as const, payment, instanceUrl: instanceUrl(sd) };
    });
  }

  async renew(req: RenewRequest, key: string, subscriptionId?: string): Promise<RenewResponseDto> {
    return this.idem(key, 'renew', { ...req, subscriptionId: subscriptionId ?? null }, () => {
      const sub = this.sub(subscriptionId);
      if (req.method) this.assertMethodAvailable(req.method);
      if (sub.suspensionReason === 'admin') suspendedByAdmin();
      // backend (AUD-013): a recurring subscription whose provider subscription ended gets a new checkout of the same subscription, renewing automatically
      const restart = sub.billingMode === 'recurring' && sub.providerSubscriptionEnded === true;
      if (sub.billingMode !== 'manual_renewal' && !restart) fail('not_manual_renewal', 409, 'This subscription renews automatically');
      if (sub.status !== 'active' && sub.status !== 'past_due' && sub.status !== 'suspended') fail('renewal_not_allowed', 409, 'Renewal is not possible in the current state');
      const plan = this.lookup(sub.plan.id, sub.plan.interval, sub.plan.currency);
      if (!plan || plan.priceMinor === 0) fail('free_plan', 409, 'Free plan cannot be renewed with a payment');
      const method: PaymentMethodType = req.method ?? 'blik';
      this.assertCurrencySupported(method, plan);
      if (restart && methodMode(method, this.db.flags, plan.currency) !== 'recurring') {
        fail('method_not_available', 422, `Payment method ${method} does not renew automatically – choose one that does`, { method });
      }
      this.db.counters.renewals += 1;
      return { subscriptionId: sub.id, payment: this.startCheckout('renewal', method, plan, restart ? 'recurring' : 'manual_renewal', req.promoCode) };
    });
  }

  async cancelSubscription(subscriptionId?: string): Promise<SubscriptionDto> {
    await this.gate();
    this.csrfCheck();
    const sub = this.sub(subscriptionId);
    if (sub.status !== 'active' && sub.status !== 'past_due') fail('cancel_not_allowed', 409, 'Only an active subscription can be changed');
    sub.cancelAtPeriodEnd = true;
    sub.nextBillingAt = null;
    this.persist(this.db);
    return structuredClone(sub);
  }

  async resumeSubscription(subscriptionId?: string): Promise<SubscriptionDto> {
    await this.gate();
    this.csrfCheck();
    const sub = this.sub(subscriptionId);
    if (sub.status !== 'active' && sub.status !== 'past_due') fail('cancel_not_allowed', 409, 'Only an active subscription can be changed');
    sub.cancelAtPeriodEnd = false;
    sub.nextBillingAt = sub.billingMode === 'recurring' ? sub.currentPeriodEnd : null;
    this.persist(this.db);
    return structuredClone(sub);
  }

  async removeInstance(subscriptionId: string, key: string): Promise<RemoveInstanceResultDto> {
    return this.idem(key, 'instance-remove', { confirm: 'DELETE', subscriptionId }, () => {
      this.requireSession();
      const db = this.db;
      const owns = db.subscription?.id === subscriptionId || (db.others ?? []).some((o) => o.subscription.id === subscriptionId);
      if (!owns) fail('subscription_not_found', 404, 'No subscription');
      if (db.subscription?.id === subscriptionId) {
        const others = db.others ?? [];
        const next = others.shift();
        db.others = others;
        if (next) {
          db.subscription = next.subscription;
          db.instance = next.instance;
          db.backups = next.backups;
          db.provisioning = next.provisioning;
        } else {
          db.subscription = null;
          db.instance = null;
          db.backups = [];
          db.provisioning = null;
        }
      } else {
        db.others = (db.others ?? []).filter((o) => o.subscription.id !== subscriptionId);
      }
      db.instanceOrder = (db.instanceOrder ?? []).filter((id) => id !== subscriptionId);
      this.persist(db);
      return { accepted: true, subscriptionId, deleteAfter: addDaysIso(3) };
    });
  }

  async deleteAccount(): Promise<DeleteAccountResultDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    let deleteAfter: string | null = null;
    for (const { subscription: sub } of this.slots()) {
      // GDPR request: scheduled deletion after a grace window (openapi: 72 h), not immediate; sessions are invalidated
      deleteAfter = addDaysIso(3);
      sub.deletionScheduled = true;
      sub.deletionRequestedByCustomer = true;
      if (sub.status === 'suspended') sub.dataRetainedUntil = deleteAfter;
    }
    this.db.session = null;
    this.persist(this.db);
    return { accepted: true, deleteAfter, note: 'Deletion is scheduled.' };
  }

  async restartInstance(key: string, subscriptionId?: string): Promise<RestartResultDto> {
    return this.idem(
      key,
      'restart',
      { subscriptionId: subscriptionId ?? null },
      () => {
        this.requireSession();
        this.focus(subscriptionId);
        this.settleDue();
        const ins = this.db.instance;
        if (!ins) fail('not_found', 404, 'Instance not found');
        if (ins.state !== 'online') fail('instance_not_running', 409, 'Instance is not running');
        this.db.counters.restarts += 1;
        return { instanceId: ins.id, accepted: true };
      },
      false,
    );
  }

  async getBackups(o?: CallOptions & { subscriptionId?: string }): Promise<BackupsDto> {
    await this.gate(o);
    this.requireSession();
    if (o?.subscriptionId && o.subscriptionId !== this.db.subscription?.id && !(this.db.others ?? []).some((x) => x.subscription.id === o.subscriptionId)) {
      return { retentionDays: 14, lastBackupAt: null, items: [] }; // backend: someone else's id → empty list
    }
    this.focus(o?.subscriptionId);
    const items = [...this.db.backups].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return structuredClone({ retentionDays: 14, lastBackupAt: items[0]?.createdAt ?? null, items });
  }

  async upgrade(req: UpgradeRequest, key: string, subscriptionId?: string): Promise<UpgradeResponseDto> {
    return this.idem(key, 'upgrade', { ...req, subscriptionId: subscriptionId ?? null }, () => {
      const sub = this.sub(subscriptionId);
      const method: PaymentMethodType = req.method ?? 'card';
      this.assertMethodAvailable(method);
      if (sub.suspensionReason === 'admin') suspendedByAdmin();
      if (this.db.account?.emailVerified === false) emailNotVerified();
      if (sub.status !== 'active' && sub.status !== 'past_due' && sub.status !== 'suspended') fail('upgrade_not_allowed', 409, 'The plan cannot be changed in the current state');
      const plan = this.orderable(req.planId, req.interval, req.currency);
      const toPlusYear = plan.catalogId === 'plus' && plan.interval === 'year';
      const onPlus = sub.plan.tier === 'plus' || sub.plan.id === 'plus';
      if (sub.plan.priceMinor > 0 && !(toPlusYear && !onPlus)) fail('already_paid_plan', 409, 'This Nightscout instance is already on a paid plan');
      this.assertCurrencySupported(method, plan);
      return { subscriptionId: sub.id, planId: plan.publicId, payment: this.startCheckout('upgrade', method, plan, this.billingModeFor(method, plan), req.promoCode) };
    });
  }

  async listPayments(o?: CallOptions): Promise<PaymentDto[]> {
    await this.gate(o);
    this.requireSession();
    const subId = this.db.subscription?.id ?? null;
    const yearly = this.db.subscription?.plan.interval === 'year';
    return this.db.invoices
      .filter((i) => i.status !== 'void')
      .map((i) => {
        const start = new Date(i.issuedAt);
        const end = new Date(start);
        if (yearly) end.setFullYear(end.getFullYear() + 1); else end.setMonth(end.getMonth() + 1);
        const paid = i.status === 'paid';
        return {
          id: i.id, subscriptionId: subId, kind: 'renewal', method: i.method, amountMinor: i.amountMinor, currency: i.currency,
          status: paid ? 'succeeded' : i.status === 'failed' ? 'failed' : 'pending',
          periodStart: paid ? start.toISOString() : null, periodEnd: paid ? end.toISOString() : null, createdAt: i.issuedAt,
          // demo only: the real backend returns the Stripe-hosted invoice page here (https), null for one-off BLIK / P24 payments
          invoiceUrl: paid ? `https://invoice.stripe.com/i/acct_demo/${i.number}` : null,
          invoicePdfUrl: null,
        };
      });
  }

  async getGlucose(o?: CallOptions): Promise<GlucoseItemDto[]> {
    await this.gate(o);
    this.requireSession();
    this.settleDue();
    return mockGlucose(this.slots());
  }

  /* ------------------------------------------------------- journal, reports */

  private slotOf(subscriptionId?: string): { subscription: SubscriptionDto; instance: InstanceDto | null } {
    this.sub(subscriptionId);
    return { subscription: this.db.subscription!, instance: this.db.instance };
  }

  /** backend `screen-gate.ts` on a route of the account (a list of every person, the on-call roster): one person with the screen is enough; no people – nothing to gate */
  private accountScreen(screen: string): void {
    const people = this.slots().filter((x) => x.instance && x.subscription.status !== 'deleted');
    if (people.length && !people.some((x) => (x.subscription.entitlements ?? []).some((e) => e.key === `screen_${screen}`))) {
      fail('screen_not_entitled', 403, `This subscription does not include the ${screen} screen`, { feature: `screen_${screen}` });
    }
  }

  /** the subscription of a person of the account (a record's owner) */
  private subById(id: string | null | undefined): SubscriptionDto | undefined {
    return this.slots().find((x) => x.subscription.id === id)?.subscription;
  }

  private ownEntries(subId: string): JournalEntryDto[] {
    this.db.journal ??= {};
    return (this.db.journal[subId] ??= []);
  }

  /** an own entry of the account (any instance); Nightscout ids and unknown ids → 404 like the backend */
  private findEntry(id: string): { list: JournalEntryDto[]; index: number } {
    for (const list of Object.values(this.db.journal ?? {})) {
      const index = list.findIndex((e) => e.id === id);
      if (index >= 0) return { list, index };
    }
    return fail('journal_entry_not_found', 404, 'No such journal entry');
  }

  private assertEntry(e: JournalEntryInput): void {
    const r = checkEntry(e, Date.now());
    if (r === 'range') fail('journal_at_out_of_range', 422, 'The entry time must be within the last year and not more than a day ahead');
    if (r.length) invalid(r);
  }

  async getJournal(q: { subscriptionId?: string; days?: number; kind?: JournalKind }, o?: CallOptions): Promise<JournalDto> {
    await this.gate(o);
    if (q.days !== undefined && (q.days < 1 || q.days > 90 || !Number.isInteger(q.days))) invalid([{ field: 'days', code: 'too_big' }]);
    const slot = this.slotOf(q.subscriptionId);
    // like the backend: without the Logbook screen the own entries alone, read-only (owner's decision 9.10.2026)
    return structuredClone(buildJournal(slot, this.ownEntries(slot.subscription.id), q, Date.now(), hasScreen(slot.subscription, 'journal')));
  }

  async listMealCards(q: { subscriptionId?: string; days?: number }, o?: CallOptions): Promise<MealCardsDto> {
    await this.gate(o);
    this.requireSession();
    if (q.days !== undefined && (q.days < 7 || q.days > 90 || !Number.isInteger(q.days))) invalid([{ field: 'days', code: 'too_small' }]);
    const slot = this.slotOf(q.subscriptionId);
    screenOf(slot.subscription, 'meals');
    return structuredClone(buildMealCards(slot, this.ownEntries(slot.subscription.id), q.days ?? 90, Date.now()));
  }

  async createJournalEntry(input: JournalEntryInput, key?: string, subscriptionId?: string): Promise<JournalEntryDto> {
    return this.idem(key, 'journal', { ...input, subscriptionId: subscriptionId ?? null }, () => {
      const slot = this.slotOf(subscriptionId);
      // an entry is added from Logbook, Today and Therapy
      screenOf(slot.subscription, 'journal', 'today', 'therapy');
      const e = { ...input, tags: normalizeTags(input.tags) };
      this.assertEntry(e);
      const own = this.ownEntries(slot.subscription.id);
      if (e.attachTo) {
        if (!loopMealAt(slot, e.attachTo)) fail('attach_target_not_found', 422, 'There is no meal from the loop at this time');
        if (own.some((x) => x.attachedTo && Math.abs(Date.parse(x.attachedTo) - Date.parse(e.attachTo!)) < 1000)) fail('meal_already_described', 409, 'This meal from the loop already has a description');
      }
      const attached = e.attachTo ? new Date(e.attachTo).toISOString() : null;
      const entry: JournalEntryDto = {
        id: crypto.randomUUID(), source: 'own', editable: true, at: attached ?? new Date(e.at).toISOString(), kind: e.kind, title: e.title || null, carbs: attached ? null : e.carbs ?? null,
        insulin: e.insulin ?? null, minutes: e.minutes ?? null, intensity: e.intensity ?? null, value: e.value ?? null, tags: e.tags, note: e.note || null,
        attachedTo: attached, nightscout: this.nsState(slot.subscription.id),
      };
      own.push(entry);
      this.persist(this.db);
      return structuredClone(entry);
    }, false);
  }

  async updateJournalEntry(id: string, patch: JournalEntryPatch): Promise<JournalEntryDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { list, index } = this.findEntry(id);
    const owner = this.subById(this.subOfEntry(id));
    if (owner) screenOf(owner, 'journal', 'today', 'therapy');
    const cur = list[index]!;
    const next: JournalEntryDto = { ...cur, ...patch, tags: patch.tags ? normalizeTags(patch.tags) : cur.tags } as JournalEntryDto;
    this.assertEntry({ ...next, kind: cur.kind });
    list[index] = { ...next, at: new Date(next.at).toISOString(), kind: cur.kind, nightscout: cur.nightscout?.state === 'synced' || this.nsState(this.subOfEntry(id)).state === 'synced' ? { state: 'synced', syncedAt: new Date().toISOString(), error: null } : cur.nightscout };
    this.persist(this.db);
    return structuredClone(list[index]!);
  }

  async deleteJournalEntry(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    // deleting one entry needs no screen (owner's decision 9.10.2026); an entry of another account is a 404, like the backend
    const { list, index } = this.findEntry(id);
    list.splice(index, 1);
    this.persist(this.db);
  }

  /* ------------------------------------------------------- Leki i pomiary */

  private medsOf(subId: string): MockMeds {
    this.db.meds ??= {};
    return (this.db.meds[subId] ??= emptyMeds());
  }

  /** the person, with the backend's check on EVERY addition and change: 403 `screen_not_entitled` without the `screen_meds` entitlement */
  private medsSlot(subscriptionId?: string): { subscription: SubscriptionDto; instance: InstanceDto | null } {
    const slot = this.slotOf(subscriptionId);
    // with `feature`, like the backend's 403 (assertScreenEntitled)
    screenOf(slot.subscription, 'meds');
    return slot;
  }

  /** a record of the account by id (any person of the account); unknown ids → 404 with the code of its kind. `change` = false: deleting, no screen needed */
  private medsFind(kind: 'medications' | 'intakes' | 'readings', id: string, change = true): { subId: string; state: MockMeds; index: number } {
    for (const [subId, state] of Object.entries(this.db.meds ?? {})) {
      const index = (state[kind] as { id: string }[]).findIndex((x) => x.id === id);
      if (index >= 0) {
        if (change) this.medsSlot(subId);
        else this.slotOf(subId);
        return { subId, state, index };
      }
    }
    return fail(kind === 'medications' ? 'medication_not_found' : kind === 'intakes' ? 'intake_not_found' : 'measurement_not_found', 404, 'Not found');
  }

  private medicationProblems(m: { name: string; kind: string; unit: string; defaultDose: number | null }): FieldProblem[] {
    const out: FieldProblem[] = [];
    const name = m.name.trim();
    if (!name || name.length > MAX_NAME) out.push({ field: 'name', code: 'custom', message: `name must be 1 to ${MAX_NAME} characters` });
    if (!(MED_KINDS as readonly string[]).includes(m.kind)) out.push({ field: 'kind', code: 'invalid_enum_value' });
    if (!(MED_UNITS as readonly string[]).includes(m.unit)) out.push({ field: 'unit', code: 'invalid_enum_value' });
    else if (m.defaultDose != null) out.push(...toFieldProblems(doseIssues(m.defaultDose, m.unit as MedUnit, 'defaultDose')));
    return out;
  }

  private noteProblems(note: string | null | undefined): FieldProblem[] {
    return note && note.trim().length > MAX_NOTE ? [{ field: 'note', code: 'too_big', message: `note can have at most ${MAX_NOTE} characters` }] : [];
  }

  private assertMedsAt(atMs: number): void {
    if (atOutOfRange(atMs, Date.now())) fail('meds_at_out_of_range', 422, 'The time must not be more than 5 minutes ahead nor older than 3 years');
  }

  async getMeds(q: { subscriptionId?: string; from?: string; to?: string; days?: number; kinds?: MedsFilterKind[] }, o?: CallOptions): Promise<MedsViewDto> {
    await this.gate(o);
    // like the backend: the view also without `screen_meds`, read-only (owner's decision 9.10.2026)
    const slot = this.slotOf(q.subscriptionId);
    if (q.days !== undefined && (!Number.isInteger(q.days) || q.days < 1 || q.days > 366)) invalid([{ field: 'days', code: 'custom', message: 'days must be 1 to 366' }]);
    const kinds = parseKinds(q.kinds);
    if (kinds.bad.length) invalid([{ field: 'kinds', code: 'custom', message: `unknown kind(s): ${kinds.bad.join(', ')}` }]);
    if (q.from || q.to) {
      const to = q.to ? Date.parse(q.to) : Date.now() + 5 * 60_000;
      const from = q.from ? Date.parse(q.from) : to - (q.days ?? 7) * 86_400_000;
      if (!(from < to)) invalid([{ field: 'from', code: 'custom', message: 'from must be earlier than to' }]);
      if (to - from > 366 * 86_400_000) fail('meds_range_too_long', 422, 'The range can be at most 366 days');
    }
    return structuredClone(buildMedsView(slot, this.medsOf(slot.subscription.id), this.ownEntries(slot.subscription.id), q, Date.now()));
  }

  async createMedication(input: MedicationInput, key?: string, subscriptionId?: string): Promise<MedicationDto> {
    return this.idem(key, 'meds-medication', { ...input, subscriptionId: subscriptionId ?? null }, () => {
      const slot = this.medsSlot(subscriptionId);
      const next = { name: input.name, kind: input.kind, unit: input.unit, defaultDose: input.defaultDose ?? null };
      const problems = this.medicationProblems(next);
      if (problems.length) invalid(problems);
      const state = this.medsOf(slot.subscription.id);
      if (state.medications.length >= MAX_MEDICATIONS) fail('too_many_medications', 409, `At most ${MAX_MEDICATIONS} medications per person`);
      const med: MedicationDto = { id: crypto.randomUUID(), name: next.name.trim(), kind: next.kind, unit: next.unit, defaultDose: next.defaultDose, archived: false, createdAt: new Date().toISOString() };
      state.medications.push(med);
      this.persist(this.db);
      return structuredClone(med);
    }, false);
  }

  async updateMedication(id: string, patch: MedicationPatch): Promise<MedicationDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { state, index } = this.medsFind('medications', id);
    const cur = state.medications[index]!;
    const next = {
      name: patch.name ?? cur.name, kind: patch.kind ?? cur.kind, unit: patch.unit ?? cur.unit,
      defaultDose: patch.defaultDose !== undefined ? patch.defaultDose : cur.defaultDose,
    };
    const problems = this.medicationProblems(next);
    if (problems.length) invalid(problems);
    state.medications[index] = { ...cur, name: next.name.trim(), kind: next.kind, unit: next.unit, defaultDose: next.defaultDose ?? null, archived: patch.archived ?? cur.archived };
    this.persist(this.db);
    return structuredClone(state.medications[index]!);
  }

  async deleteMedication(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { state, index } = this.medsFind('medications', id, false);
    if (state.intakes.some((i) => i.medicationId === id)) fail('medication_in_use', 409, 'This medication has recorded intakes: archive it instead of deleting');
    state.medications.splice(index, 1);
    this.persist(this.db);
  }

  async createIntake(input: IntakeInput, key?: string): Promise<MedsIntakeItemDto> {
    return this.idem(key, 'meds-intake', input, () => {
      const { subId, state, index } = this.medsFind('medications', input.medicationId);
      const med = state.medications[index]!;
      if (med.archived) fail('medication_archived', 409, 'This medication is archived: restore it to record an intake');
      const dose = input.dose ?? med.defaultDose;
      if (dose == null) invalid([{ field: 'dose', code: 'custom', message: 'a dose is required (this medication has no default dose)' }]);
      const problems = [...toFieldProblems(doseIssues(dose, med.unit)), ...this.noteProblems(input.note)];
      if (problems.length) invalid(problems);
      const atMs = input.at ? Date.parse(input.at) : Date.now();
      this.assertMedsAt(atMs);
      const at = new Date(atMs).toISOString();
      const mine = this.medsOf(subId);
      if (mine.intakes.some((i) => i.medicationId === med.id && i.at === at && i.dose === dose)) fail('intake_duplicate', 409, 'The same intake is already recorded');
      const item: MedsIntakeItemDto = { id: crypto.randomUUID(), source: 'meds', kind: 'intake', at, medicationId: med.id, medication: { name: med.name, kind: med.kind, unit: med.unit }, dose, unit: med.unit, note: input.note?.trim() || null };
      mine.intakes.push(item);
      this.persist(this.db);
      return structuredClone(item);
    }, false);
  }

  async updateIntake(id: string, patch: IntakePatch): Promise<MedsIntakeItemDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { state, index } = this.medsFind('intakes', id);
    const cur = state.intakes[index]!;
    const dose = patch.dose ?? cur.dose;
    const problems = [...toFieldProblems(doseIssues(dose, cur.unit)), ...this.noteProblems(patch.note)];
    if (problems.length) invalid(problems);
    const atMs = patch.at ? Date.parse(patch.at) : Date.parse(cur.at);
    if (patch.at) this.assertMedsAt(atMs);
    const at = new Date(atMs).toISOString();
    if (state.intakes.some((i) => i.id !== id && i.medicationId === cur.medicationId && i.at === at && i.dose === dose)) fail('intake_duplicate', 409, 'The same intake is already recorded');
    state.intakes[index] = { ...cur, at, dose, note: patch.note !== undefined ? patch.note?.trim() || null : cur.note };
    this.persist(this.db);
    return structuredClone(state.intakes[index]!);
  }

  async deleteIntake(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { state, index } = this.medsFind('intakes', id, false);
    state.intakes.splice(index, 1);
    this.persist(this.db);
  }

  private readingProblems(r: { type: ReadingInput['type']; value: number; value2: number | null; unit: string }): RuleIssue[] {
    return readingIssues(r);
  }

  async createReading(input: ReadingInput, key?: string, subscriptionId?: string): Promise<MedsReadingItemDto> {
    return this.idem(key, 'meds-reading', { ...input, subscriptionId: subscriptionId ?? null }, () => {
      const slot = this.medsSlot(subscriptionId);
      const unit = input.type === 'glucose' ? input.unit ?? unitsOf(slot) : input.unit ?? FIXED_UNIT[input.type];
      const problems = [...toFieldProblems(this.readingProblems({ type: input.type, value: input.value, value2: input.value2 ?? null, unit })), ...this.noteProblems(input.note)];
      if (problems.length) invalid(problems);
      const atMs = input.at ? Date.parse(input.at) : Date.now();
      this.assertMedsAt(atMs);
      const at = new Date(atMs).toISOString();
      const state = this.medsOf(slot.subscription.id);
      const value2 = input.value2 ?? null;
      if (state.readings.some((r) => r.type === input.type && r.at === at && r.value === input.value && (r.value2 ?? 0) === (value2 ?? 0))) fail('measurement_duplicate', 409, 'The same measurement is already recorded');
      const item: MedsReadingItemDto = {
        id: crypto.randomUUID(), source: 'meds', kind: 'reading', type: input.type, at, value: input.value, value2, unit: unit as MedsReadingItemDto['unit'],
        valueMgdl: input.type === 'glucose' ? glucoseMgdl(input.value, unit as 'mg/dl' | 'mmol') : null, note: input.note?.trim() || null,
      };
      state.readings.push(item);
      this.persist(this.db);
      return structuredClone(item);
    }, false);
  }

  async updateReading(id: string, patch: ReadingPatch): Promise<MedsReadingItemDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { state, index } = this.medsFind('readings', id);
    const cur = state.readings[index]!;
    const next = { type: cur.type, value: patch.value ?? cur.value, value2: patch.value2 !== undefined ? patch.value2 : cur.value2, unit: patch.unit ?? cur.unit };
    const problems = [...toFieldProblems(this.readingProblems(next)), ...this.noteProblems(patch.note)];
    if (problems.length) invalid(problems);
    const atMs = patch.at ? Date.parse(patch.at) : Date.parse(cur.at);
    if (patch.at) this.assertMedsAt(atMs);
    const at = new Date(atMs).toISOString();
    if (state.readings.some((r) => r.id !== id && r.type === cur.type && r.at === at && r.value === next.value && (r.value2 ?? 0) === (next.value2 ?? 0))) fail('measurement_duplicate', 409, 'The same measurement is already recorded');
    state.readings[index] = {
      ...cur, at, value: next.value, value2: next.value2 ?? null, unit: next.unit,
      valueMgdl: cur.type === 'glucose' ? glucoseMgdl(next.value, next.unit as 'mg/dl' | 'mmol') : null,
      note: patch.note !== undefined ? patch.note?.trim() || null : cur.note,
    };
    this.persist(this.db);
    return structuredClone(state.readings[index]!);
  }

  async deleteReading(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { state, index } = this.medsFind('readings', id, false);
    state.readings.splice(index, 1);
    this.persist(this.db);
  }

  async exportMedsCsv(q: { subscriptionId?: string; days?: number }): Promise<string> {
    await this.gate();
    // like the backend: the CSV of one's own data works without `screen_meds` (AUD-027)
    const slot = this.slotOf(q.subscriptionId);
    const days = q.days ?? 90;
    if (!Number.isInteger(days) || days < 1 || days > 1095) invalid([{ field: 'days', code: 'custom', message: 'days must be 1 to 1095' }]);
    return `\ufeff${buildMedsCsv(slot, this.medsOf(slot.subscription.id), this.ownEntries(slot.subscription.id), days, Date.now())}`;
  }

  async getReport(q: { subscriptionId?: string; days?: 14 | 30 | 90 }, o?: CallOptions): Promise<ReportDto> {
    await this.gate(o);
    const days = q.days ?? 14;
    if (![14, 30, 90].includes(days)) invalid([{ field: 'days', code: 'custom', message: 'days: 14, 30 or 90' }]);
    const slot = this.slotOf(q.subscriptionId);
    screenOf(slot.subscription, 'reports');
    const id = slot.subscription.id;
    const p = this.prefsOf(id);
    const therapy = p.readTherapy ? buildTherapy(slot, this.ownEntries(id), { loop: this.hasLoop(id), readTherapy: true, days, loopState: null }, Date.now()).avg : null;
    return structuredClone(buildReport(slot, this.ownEntries(id), this.db.questions?.[id] ?? [], days, Date.now(), therapy));
  }

  /* --------------------------------------------- person settings, therapy */

  private prefsOf(subId: string) {
    this.db.prefs ??= {};
    return (this.db.prefs[subId] ??= { journalToNs: true, nsValues: false, nsValuesConfirmedAt: null, readTherapy: true });
  }

  /** the first instance of the account runs a loop (AAPS) – the same one the synthetic glucose gives a loop */
  private hasLoop(subId: string): boolean {
    const first = this.slots().find((x) => x.instance && x.subscription.status !== 'deleted');
    return !!first && first.subscription.id === subId && first.instance!.state === 'online';
  }

  /** the mock "orchestrator" writes to Nightscout at once */
  private nsState(subId: string): NonNullable<JournalEntryDto['nightscout']> {
    return this.prefsOf(subId).journalToNs ? { state: 'synced', syncedAt: new Date().toISOString(), error: null } : { state: 'none', syncedAt: null, error: null };
  }

  private subOfEntry(id: string): string {
    for (const [sub, list] of Object.entries(this.db.journal ?? {})) if (list.some((e) => e.id === id)) return sub;
    return '';
  }

  private prefsView(subId: string): InstancePrefsDto {
    const p = this.prefsOf(subId);
    const loop = this.hasLoop(subId);
    const own = this.db.journal?.[subId] ?? [];
    const synced = own.map((e) => e.nightscout?.syncedAt).filter((x): x is string => !!x).sort();
    return {
      subscriptionId: subId,
      journalToNightscout: p.journalToNs,
      valuesToNightscout: p.nsValues,
      valuesActive: p.nsValues && !!p.nsValuesConfirmedAt && !loop,
      valuesConfirmedAt: p.nsValuesConfirmedAt,
      readTherapy: p.readTherapy,
      loop: { detected: loop, app: loop ? 'AAPS' : null, lastSeenAt: loop ? new Date(Date.now() - 180_000).toISOString() : null },
      sync: { pending: 0, failing: 0, lastSyncedAt: synced.at(-1) ?? null },
    };
  }

  // ---------------------------------------------------------------- Źródła danych (same rules as backend services/data-sources.ts)
  private static readonly LINKUP_REGIONS = ['AE', 'AP', 'AU', 'CA', 'DE', 'EU', 'EU2', 'FR', 'JP', 'US', 'LA'];
  private static readonly DEXCOM_REGIONS = ['us', 'ous'];

  private sourceView(slot: { subscription: SubscriptionDto; instance: InstanceDto | null }): DataSourceDto {
    const d = this.db.dataSources?.[slot.subscription.id];
    const running = slot.instance?.state === 'online';
    // the demo glucose feed: a reading 2 min ago while the instance runs; `staleMin` simulates a source that went quiet
    const last = running ? Date.now() - (d?.staleMin ?? 2) * 60_000 : null;
    const fresh = last !== null && Date.now() - last < 20 * 60_000;
    const health = d?.status === 'error' && !fresh ? 'error' : fresh ? 'ok' : last ? 'stale' : 'waiting';
    const signup = (slot.instance?.settings?.instanceSettings as { dataSource?: string } | undefined)?.dataSource;
    return {
      subscriptionId: slot.subscription.id,
      instanceId: slot.instance?.id ?? '',
      subdomain: slot.instance?.subdomain ?? '',
      url: slot.instance?.url ?? '',
      kind: d?.kind ?? 'uploader',
      configured: !!d,
      chosenAtSignup: d ? null : signup === 'libre_link_up' ? 'linkup' : signup === 'dexcom_share' ? 'dexcomshare' : signup === 'xdrip' ? 'uploader' : null,
      region: d?.region ?? null,
      username: d?.username ?? null,
      hasPassword: !!d?.hasPassword,
      health,
      errorCode: health === 'error' ? ((d?.errorCode ?? null) as DataSourceDto['errorCode']) : null,
      errorRegion: health === 'error' ? (d?.errorRegion ?? null) : null,
      lastReadingAt: last ? new Date(last).toISOString() : null,
      checkedAt: d?.checkedAt ?? null,
      changedAt: d?.changedAt ?? null,
      running,
      verifying: false,
    };
  }

  /** the demo vendor: password `wrong` = bad_credentials, a login with "terms" = new terms, "nobody" = nobody shares */
  private probeSource(username: string, password: string): { ok: true } | { ok: false; error: string; region?: string } {
    if (password === 'wrong') return { ok: false, error: 'bad_credentials' };
    if (username.includes('terms')) return { ok: false, error: 'terms' };
    if (username.includes('nobody')) return { ok: false, error: 'no_connection' };
    if (username.includes('de@')) return { ok: false, error: 'wrong_region', region: 'DE' };
    return { ok: true };
  }

  /** Data sources are outside the plan, like the no-data alarm (owner's decision 9.10.2026): no screen check on any of the four calls */
  async listDataSources(o?: CallOptions): Promise<DataSourcesDto> {
    await this.gate(o);
    this.requireSession();
    return { items: this.slots().filter((s) => s.instance).map((s) => this.sourceView(s)), regions: { linkup: MockApi.LINKUP_REGIONS, dexcomshare: MockApi.DEXCOM_REGIONS } };
  }

  async setDataSource(body: DataSourceUpdate, subscriptionId?: string): Promise<DataSourceDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    if (slot.instance.state !== 'online') fail('instance_not_running', 409, 'The Nightscout of this person is not running – resume it first');
    const id = slot.subscription.id;
    const map = (this.db.dataSources ??= {});
    const prev = map[id];
    const now = new Date().toISOString();
    if (body.kind === 'uploader') {
      map[id] = { kind: 'uploader', region: null, username: null, hasPassword: false, status: 'pending', errorCode: null, errorRegion: null, checkedAt: null, changedAt: now };
    } else {
      const regions = body.kind === 'linkup' ? MockApi.LINKUP_REGIONS : MockApi.DEXCOM_REGIONS;
      const errors: FieldProblem[] = [];
      if (!regions.includes(body.region)) errors.push({ field: 'region', code: 'invalid_enum_value', message: 'Unknown region' });
      if (!body.username.trim() || (body.kind === 'linkup' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.username.trim()))) errors.push({ field: 'username', code: 'invalid_string', message: 'Enter the login' });
      const same = prev?.kind === body.kind && prev.username === body.username.trim() && prev.hasPassword;
      if (!body.password && !same) errors.push({ field: 'password', code: 'required', message: 'Enter the password of this account' });
      if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
      const p = this.probeSource(body.username.trim(), body.password ?? 'kept');
      if (!p.ok) {
        const field = p.error === 'wrong_region' ? 'region' : p.error === 'bad_credentials' ? 'password' : 'username';
        fail('data_source_rejected', 422, 'The source rejected the login', { errors: [{ field, code: p.error, message: p.error }], ...(p.region ? { region: p.region } : {}) } as Partial<ProblemDetails>);
      }
      map[id] = { kind: body.kind, region: body.region, username: body.username.trim(), hasPassword: true, status: 'ok', errorCode: null, errorRegion: null, checkedAt: now, changedAt: now };
    }
    this.persist(this.db);
    return this.sourceView(slot);
  }

  async checkDataSource(subscriptionId?: string): Promise<DataSourceDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const d = this.db.dataSources?.[slot.subscription.id];
    if (d && d.kind !== 'uploader') {
      if (d.checkedAt && Date.now() - Date.parse(d.checkedAt) < 60_000) fail('check_throttled', 429, 'Checked a moment ago – try again in a minute', { retryAfterSeconds: 60 } as Partial<ProblemDetails>);
      // the demo: after the customer accepted the terms in the app, the next check passes and readings flow again
      Object.assign(d, { status: 'ok', errorCode: null, errorRegion: null, checkedAt: new Date().toISOString(), staleMin: 1 });
      this.persist(this.db);
    }
    return this.sourceView(slot);
  }

  async getUploaderConfig(subscriptionId?: string, o?: CallOptions): Promise<UploaderConfigDto> {
    await this.gate(o);
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const apiSecret = `demo-secret-${slot.instance.subdomain}`;
    const host = slot.instance.url.replace(/^https:\/\//, '');
    return { url: slot.instance.url, apiSecret, xdripUrl: `https://${encodeURIComponent(apiSecret)}@${host}/api/v1/` };
  }

  /* ------------------------------------------------------- Pakiet szkolny */

  private schoolView(subscriptionId: string): SchoolCardDto {
    const slot = this.slots().find((s) => s.subscription.id === subscriptionId)!;
    const ins = slot.instance!;
    const row = this.db.school?.[subscriptionId];
    // empty until the parent types a name — never the Nightscout subdomain (#44)
    const card = row?.card ?? { childName: '', className: '', condition: '', lowText: '', highText: '', glucagon: '', contacts: [], lowThreshold: 70, highThreshold: 250 };
    return {
      subscriptionId, instanceId: ins.id, subdomain: ins.subdomain, units: ins.settings?.units === 'mmol' ? 'mmol' : 'mg/dl',
      card: { ...card, showValue: card.showValue ?? true },
      saved: !!row,
      link: row?.token ? { url: `${window.location.origin}/s/${row.token}`, createdAt: row.tokenAt, viewedAt: row.viewedAt, expiresAt: schoolExpiry(row) } : null,
    };
  }

  async listSchool(o?: CallOptions): Promise<{ items: SchoolCardDto[] }> {
    await this.gate(o);
    this.requireSession();
    this.accountScreen('school');
    return { items: this.slots().filter((s) => s.instance).map((s) => this.schoolView(s.subscription.id)) };
  }

  async saveSchool(body: SchoolCardInput, subscriptionId?: string): Promise<SchoolCardDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    screenOf(slot.subscription, 'school');
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const errors: FieldProblem[] = [];
    if (body.lowThreshold < 55 || body.lowThreshold > 100) errors.push({ field: 'lowThreshold', code: 'too_small', message: '55–100' });
    if (body.highThreshold <= body.lowThreshold + 40) errors.push({ field: 'highThreshold', code: 'order', message: 'High must be at least 40 above low' });
    if (body.contacts.some((c) => !/^[0-9+()\s-]{3,30}$/.test(c.phone.trim()) || !c.name.trim())) errors.push({ field: 'contacts', code: 'invalid_string', message: 'Name and phone' });
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const id = slot.subscription.id;
    const map = (this.db.school ??= {});
    const showValue = body.showValue ?? map[id]?.card.showValue ?? true;
    map[id] = { token: null, tokenAt: null, viewedAt: null, ...map[id], card: { ...body, childName: body.childName.trim(), showValue, contacts: body.contacts.map((c) => ({ name: c.name.trim(), phone: c.phone.trim() })) } };
    this.persist(this.db);
    return this.schoolView(id);
  }

  async createSchoolLink(subscriptionId?: string): Promise<SchoolCardDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    screenOf(slot.subscription, 'school');
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    const map = (this.db.school ??= {});
    const cur = map[id] ?? { card: this.schoolView(id).card, token: null, tokenAt: null, viewedAt: null };
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b % 64]).join('');
    map[id] = { ...cur, token, tokenAt: new Date().toISOString(), viewedAt: null, expiresAt: new Date(Date.now() + SCHOOL_LINK_TTL_DAYS * 86_400_000).toISOString() };
    this.persist(this.db);
    return this.schoolView(id);
  }

  async revokeSchoolLink(subscriptionId?: string): Promise<SchoolCardDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const row = this.db.school?.[slot.subscription.id];
    if (row) Object.assign(row, { token: null, tokenAt: null, viewedAt: null, expiresAt: null });
    this.persist(this.db);
    return this.schoolView(slot.subscription.id);
  }

  async getTeacherView(token: string, o?: CallOptions): Promise<TeacherViewDto> {
    await this.gate(o);
    const entry = Object.entries(this.db.school ?? {}).find(([, r]) => r.token === token && Date.parse(schoolExpiry(r)) > Date.now());
    if (!entry) return fail('not_found', 404, 'This link does not work');
    const [subId, row] = entry;
    // like the backend: the person lost the School pack – the same 404 (AUD-027)
    if (!(this.subById(subId)?.entitlements ?? []).some((e) => e.key === 'screen_school')) return fail('not_found', 404, 'This link does not work');
    row.viewedAt = new Date().toISOString();
    this.persist(this.db);
    const g = mockGlucose(this.slots()).find((x) => x.subscriptionId === subId);
    const last = g?.readings.at(-1);
    const prev = g?.readings.at(-2);
    const now = Date.now();
    const c = row.card;
    const status: TeacherViewDto['status'] = !last ? 'none' : now - last[0] > 20 * 60_000 ? 'stale' : last[1] < c.lowThreshold ? 'low' : last[1] > c.highThreshold ? 'high' : 'ok';
    // like the backend: a hidden number is not in the response at all
    const showValue = c.showValue !== false;
    return {
      childName: c.childName.trim() || 'Dziecko', className: c.className, units: g?.units === 'mmol' ? 'mmol' : 'mg/dl', status, showValue,
      value: showValue && last ? last[1] : null, direction: last?.[2] ?? null, delta5: showValue && last && prev ? last[1] - prev[1] : null, at: last ? new Date(last[0]).toISOString() : null,
      instruction: status === 'low' ? c.lowText : status === 'high' ? c.highText : '', glucagon: c.glucagon, contacts: c.contacts, lowThreshold: c.lowThreshold, highThreshold: c.highThreshold,
    };
  }

  /* ------------------------------------------------------- Karta ICE */

  /** like the server: the screen is a plan feature (`screen_ice`), checked on every read and write of the card (not when the link is turned off) */
  private iceEntitled(subscriptionId: string): boolean {
    return !!this.slots().find((s) => s.subscription.id === subscriptionId)?.subscription.entitlements?.some((e) => e.key === 'screen_ice');
  }

  private iceView(subscriptionId: string): IceCardDto {
    const slot = this.slots().find((s) => s.subscription.id === subscriptionId)!;
    const ins = slot.instance!;
    const row = this.db.ice?.[subscriptionId];
    // empty until the owner types a name: never the Nightscout subdomain
    const card = row?.card ?? {
      fullName: '', birthDate: null, diabetesType: 'unspecified' as const, helps: '', equipment: '', allergies: '', medications: '', doctorName: '', doctorPhone: '',
      contacts: [], notes: '', lang: 'pl' as const, publicFields: { ...ICE_DEFAULT_PUBLIC },
    };
    return {
      subscriptionId, instanceId: ins.id, subdomain: ins.subdomain, card, saved: !!row,
      link: row?.token ? { url: `${window.location.origin}/i/${row.token}`, createdAt: row.linkCreatedAt, lastViewedAt: row.lastViewedAt, viewCount: row.viewCount, active: true } : null,
      preview: row ? icePublicOf(row.card, row.updatedAt) : null,
    };
  }

  async listIce(subscriptionId?: string, o?: CallOptions): Promise<{ items: IceCardDto[] }> {
    await this.gate(o);
    this.requireSession();
    if (subscriptionId) {
      const slot = this.slotOf(subscriptionId);
      if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
      if (!this.iceEntitled(slot.subscription.id)) fail('screen_not_entitled', 403, 'This subscription does not include the ice screen');
      return { items: [this.iceView(slot.subscription.id)] };
    }
    const people = this.slots().filter((s) => s.instance);
    const entitled = people.filter((s) => this.iceEntitled(s.subscription.id));
    if (people.length && !entitled.length) fail('screen_not_entitled', 403, 'This subscription does not include the ice screen');
    return { items: entitled.map((s) => this.iceView(s.subscription.id)) };
  }

  async saveIce(body: IceCardInput, subscriptionId?: string): Promise<IceCardDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    if (!this.iceEntitled(slot.subscription.id)) fail('screen_not_entitled', 403, 'This subscription does not include the ice screen');
    const L = ICE_LIMITS;
    const errors: FieldProblem[] = [];
    const tooLong = (field: string, v: string, max: number) => { if (v.trim().length > max) errors.push({ field, code: 'too_big', message: `max ${max}` }); };
    if (!body.fullName.trim()) errors.push({ field: 'fullName', code: 'too_small', message: 'required' });
    tooLong('fullName', body.fullName, L.fullName);
    tooLong('helps', body.helps, L.helps);
    tooLong('equipment', body.equipment, L.equipment);
    tooLong('allergies', body.allergies, L.allergies);
    tooLong('medications', body.medications, L.medications);
    tooLong('doctorName', body.doctorName, L.doctorName);
    tooLong('notes', body.notes, L.notes);
    const doctorPhone = body.doctorPhone.trim() ? normalizeIcePhone(body.doctorPhone) : '';
    if (doctorPhone === null) errors.push({ field: 'doctorPhone', code: 'custom', message: 'invalid_phone' });
    if (body.contacts.length > L.contacts) errors.push({ field: 'contacts', code: 'too_big', message: `max ${L.contacts}` });
    const contacts = body.contacts.map((c, i) => {
      const phone = normalizeIcePhone(c.phone);
      if (!c.name.trim()) errors.push({ field: `contacts.${i}.name`, code: 'too_small', message: 'required' });
      if (phone === null) errors.push({ field: `contacts.${i}.phone`, code: 'custom', message: 'invalid_phone' });
      tooLong(`contacts.${i}.name`, c.name, L.contactName);
      tooLong(`contacts.${i}.relation`, c.relation, L.relation);
      return { name: c.name.trim(), relation: c.relation.trim(), phone: phone ?? '' };
    });
    if (body.birthDate !== null) {
      const [y, m, d] = body.birthDate.split('-').map(Number);
      const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(body.birthDate) && dt.getUTCFullYear() === y && dt.getUTCMonth() === (m ?? 1) - 1 && dt.getUTCDate() === d;
      const maxDay = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      if (!valid || body.birthDate < '1900-01-01' || body.birthDate > maxDay) errors.push({ field: 'birthDate', code: 'custom', message: 'invalid_date' });
    }
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const id = slot.subscription.id;
    const map = (this.db.ice ??= {});
    const cur = map[id];
    map[id] = {
      token: null, linkCreatedAt: null, lastViewedAt: null, viewCount: 0, ...cur,
      card: {
        fullName: body.fullName.trim(), birthDate: body.birthDate, diabetesType: body.diabetesType, helps: body.helps.trim(), equipment: body.equipment.trim(),
        allergies: body.allergies.trim(), medications: body.medications.trim(), doctorName: body.doctorName.trim(), doctorPhone: doctorPhone ?? '', contacts,
        notes: body.notes.trim(), lang: body.lang, publicFields: body.publicFields ?? cur?.card.publicFields ?? { ...ICE_DEFAULT_PUBLIC },
      },
      updatedAt: new Date().toISOString(),
    };
    this.persist(this.db);
    return this.iceView(id);
  }

  async createIceLink(subscriptionId?: string): Promise<IceCardDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    if (!this.iceEntitled(id)) fail('screen_not_entitled', 403, 'This subscription does not include the ice screen');
    const row = this.db.ice?.[id];
    if (!row || !row.card.fullName.trim()) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'card', code: 'required', message: 'Save the card with a name before creating the link' }] });
    // 192 bits like the server (24 random bytes, base64url: 32 characters)
    row.token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b % 64]).join('');
    row.linkCreatedAt = new Date().toISOString();
    row.lastViewedAt = null;
    row.viewCount = 0;
    this.persist(this.db);
    return this.iceView(id);
  }

  /** always allowed (also without the screen): the owner must be able to turn a public link off */
  async revokeIceLink(subscriptionId?: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const row = this.db.ice?.[slot.subscription.id];
    if (row) Object.assign(row, { token: null, linkCreatedAt: null, lastViewedAt: null, viewCount: 0 });
    this.persist(this.db);
  }

  async getIcePublicCard(token: string, o?: CallOptions): Promise<IcePublicCardDto> {
    await this.gate(o);
    const row = Object.values(this.db.ice ?? {}).find((r) => r.token !== null && r.token === token);
    if (!row) return fail('not_found', 404, 'This link does not work');
    row.viewCount += 1;
    row.lastViewedAt = new Date().toISOString();
    this.persist(this.db);
    return icePublicOf(row.card, row.updatedAt);
  }

  /* ------------------------------------------------------- Dyżury */

  private shiftsNow(): ShiftsDto {
    const a = this.alertsDb();
    const view = shiftsView(this.db.shifts ?? emptyShifts(), a.recipients.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled })), a.telegram !== false);
    return { ...view, channelsAvailable: true, channels: { telegram: a.telegram !== false, sms: a.sms !== false, push: !this.db.pushOff, email: true } };
  }

  async getShifts(o?: CallOptions): Promise<ShiftsDto> {
    await this.gate(o);
    this.requireSession();
    this.accountScreen('shifts');
    return this.shiftsNow();
  }

  private checkRecipients(ids: { field: string; id: string | null }[]) {
    const known = new Set(this.alertsDb().recipients.map((r) => r.id));
    const errors: FieldProblem[] = ids.filter((x) => x.id && !known.has(x.id)).map((x) => ({ field: x.field, code: 'unknown_recipient', message: 'Not a Telegram recipient of this account' }));
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
  }

  async updateShifts(body: ShiftsInput): Promise<ShiftsDto> {
    await this.gate();
    this.csrfCheck();
    if (!shiftsSwitchOff(body)) this.accountScreen('shifts');
    const cur = this.db.shifts ?? emptyShifts();
    const next = { ...cur, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    if (next.dayStart >= next.nightStart) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'nightStart', code: 'order', message: 'The night shift must start after the day shift' }] });
    if (body.week) this.checkRecipients(body.week.flatMap((w, i) => [{ field: `week.${i}.day`, id: w.day }, { field: `week.${i}.night`, id: w.night }]));
    this.db.shifts = next;
    this.persist(this.db);
    return this.shiftsNow();
  }

  async setShiftOverride(body: { day: string; slot: ShiftSlot; recipientId: string | null }): Promise<ShiftsDto> {
    await this.gate();
    this.csrfCheck();
    this.accountScreen('shifts');
    const today = todayLocal();
    if (body.day < addDays(today, -1) || body.day > addDays(today, 14)) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'day', code: 'out_of_range', message: 'From yesterday to 14 days ahead' }] });
    if (body.recipientId) this.checkRecipients([{ field: 'recipientId', id: body.recipientId }]);
    const s = (this.db.shifts ??= emptyShifts());
    s.overrides = s.overrides.filter((o) => !(o.day === body.day && o.slot === body.slot));
    if (body.recipientId) s.overrides.push({ day: body.day, slot: body.slot, recipientId: body.recipientId });
    this.persist(this.db);
    return this.shiftsNow();
  }

  /* ------------------------------------------------------- Udostępnianie */

  private shareRow(l: MockShareLink): ShareListDto['links'][number] {
    const { token: _t, pin: _p, instanceId: _i, pinFails: _f, lockedUntil: _l, failSince: _s, ...dto } = l;
    // a row persisted by an older build has none of the PIN fields: defaults that mean "nothing happened"
    const inDay = !!l.failSince && l.failSince > Date.now() - 86_400_000;
    return {
      ...dto, expired: !!l.expiresAt && Date.parse(l.expiresAt) <= Date.now(),
      pinLength: l.pin ? (l.pin.length === 6 ? 6 : 4) : null, pinFailed: l.pin && inDay ? l.pinFails : 0, pinLocks: l.pinLocks ?? 0, pinBlocked: l.pinBlocked ?? false,
    };
  }

  async listShare(o?: CallOptions): Promise<ShareListDto> {
    await this.gate(o);
    this.requireSession();
    const people = this.slots().filter((s) => s.instance).map((s) => ({ subscriptionId: s.subscription.id, instanceId: s.instance!.id, subdomain: s.instance!.subdomain }));
    const school = Object.entries(this.db.school ?? {}).filter(([, r]) => r.token && Date.parse(schoolExpiry(r)) > Date.now()).map(([sub, r]) => ({
      subscriptionId: sub, subdomain: people.find((p) => p.subscriptionId === sub)?.subdomain ?? '', expiresAt: schoolExpiry(r), viewedAt: r.viewedAt,
    }));
    const ice = Object.entries(this.db.ice ?? {}).filter(([sub, r]) => r.token && people.some((p) => p.subscriptionId === sub)).map(([sub, r]) => ({
      subscriptionId: sub, subdomain: people.find((p) => p.subscriptionId === sub)?.subdomain ?? '', createdAt: r.linkCreatedAt, viewedAt: r.lastViewedAt,
    }));
    return {
      people,
      links: (this.db.share ?? []).filter((l) => people.some((p) => p.instanceId === l.instanceId)).map((l) => this.shareRow(l)),
      others: { telegram: this.alertsDb().recipients.map((r) => ({ name: r.name, enabled: r.enabled })), school, ice },
      maxLinks: 20,
    };
  }

  async createShare(body: ShareInput, subscriptionId?: string): Promise<ShareCreatedDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    screenOf(slot.subscription, 'share');
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const errors: FieldProblem[] = [];
    if (!body.label.trim() || body.label.trim().length > 40) errors.push({ field: 'label', code: 'too_small', message: '1–40 characters' });
    if (![1, 7, 30, 90, 365, null].includes(body.days)) errors.push({ field: 'days', code: 'invalid_union', message: '1, 7, 30, 90, 365 or null' });
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const list = (this.db.share ??= []);
    if (list.filter((l) => !l.expiresAt || Date.parse(l.expiresAt) > Date.now()).length >= 20) fail('share_limit_reached', 409, 'At most 20 active links – revoke one first');
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b % 64]).join('');
    const pin = body.pin ? String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0') : null;
    const row: MockShareLink = {
      id: crypto.randomUUID(), subscriptionId: slot.subscription.id, subdomain: slot.instance.subdomain, label: body.label.trim(), scope: body.scope,
      url: `${window.location.origin}/v/${token}`, hasPin: !!pin, pinLength: pin ? 6 : null, pinFailed: 0, pinLocks: 0, pinBlocked: false,
      createdAt: new Date().toISOString(), expiresAt: body.days ? new Date(Date.now() + body.days * 86_400_000).toISOString() : null,
      expired: false, viewedAt: null, views: 0, token, pin, instanceId: slot.instance.id, pinFails: 0, lockedUntil: null, failSince: null,
    };
    list.unshift(row);
    this.persist(this.db);
    return { link: this.shareRow(row), pin };
  }

  async revokeShare(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    const list = this.db.share ?? [];
    const i = list.findIndex((l) => l.id === id);
    if (i < 0) fail('share_not_found', 404, 'No such link');
    list.splice(i, 1);
    this.persist(this.db);
  }

  async unlockShare(id: string): Promise<ShareLinkDto> {
    await this.gate();
    this.csrfCheck();
    const l = (this.db.share ?? []).find((x) => x.id === id);
    if (!l) return fail('share_not_found', 404, 'No such link');
    const owner = this.subById(l.subscriptionId);
    if (owner) screenOf(owner, 'share');
    Object.assign(l, { pinFails: 0, failSince: null, lockedUntil: null, pinLocks: 0, pinBlocked: false });
    this.persist(this.db);
    return this.shareRow(l);
  }

  async getSharedView(token: string, pin: string | null, o?: CallOptions): Promise<SharedViewDto> {
    await this.gate(o);
    const l = (this.db.share ?? []).find((x) => x.token === token && (!x.expiresAt || Date.parse(x.expiresAt) > Date.now()));
    if (!l) return fail('not_found', 404, 'This link does not work');
    // like the backend: the person lost Sharing – the same 404, before the PIN is looked at (AUD-027)
    if (!(this.subById(l.subscriptionId)?.entitlements ?? []).some((e) => e.key === 'screen_share')) return fail('not_found', 404, 'This link does not work');
    if (l.pin) {
      const now = Date.now();
      const pinLength = l.pin.length;
      if (l.pinBlocked) fail('pin_locked', 429, 'Too many wrong PINs – the link stays blocked until its owner unlocks it', { blocked: true });
      if (l.lockedUntil && l.lockedUntil > now) fail('pin_locked', 429, 'Too many wrong PINs – try again later', { retryAfterSeconds: Math.ceil((l.lockedUntil - now) / 1000) });
      if (!pin) fail('pin_required', 401, 'This link needs a PIN', { pinLength });
      if (pin !== l.pin) {
        // the rules of share.ts: a day from the first wrong PIN, a lock at every 5th, the third lock switches the link off; nothing clears the count but the day
        if (!l.failSince || l.failSince <= now - 86_400_000) Object.assign(l, { pinFails: 0, failSince: now });
        l.pinFails += 1;
        const lock = l.pinFails % 5 === 0;
        if (lock) {
          l.lockedUntil = now + 15 * 60_000;
          l.pinLocks = (l.pinLocks ?? 0) + 1;
          if (l.pinLocks >= 3) l.pinBlocked = true;
        }
        this.persist(this.db);
        if (l.pinBlocked) fail('pin_locked', 429, 'Too many wrong PINs – the link stays blocked until its owner unlocks it', { blocked: true });
        if (lock) fail('pin_locked', 429, 'Too many wrong PINs – try again later', { retryAfterSeconds: 900 });
        fail('pin_invalid', 401, 'Wrong PIN', { triesLeft: 5 - (l.pinFails % 5), pinLength });
      }
    }
    if (!l.viewedAt || Date.now() - Date.parse(l.viewedAt) > 5 * 60_000) Object.assign(l, { viewedAt: new Date().toISOString(), views: l.views + 1 });
    this.persist(this.db);
    const g = mockGlucose(this.slots()).find((x) => x.instanceId === l.instanceId);
    const person = l.subdomain.charAt(0).toUpperCase() + l.subdomain.slice(1);
    return sharedViewOf(l, g, person);
  }

  /* ------------------------------------------------------- Powiadomienia */

  private alertsDb() {
    return (this.db.alerts ??= emptyAlerts());
  }

  /** the demo: the family member opened the link and pressed Start in Telegram (for an existing person: Telegram joins their channels) */
  private joinDemoRecipient(): void {
    const a = this.alertsDb();
    const target = a.pendingLinkFor ? a.recipients.find((r) => r.id === a.pendingLinkFor) : undefined;
    if (target) {
      const full = normRecipient(target);
      if (!full.channels.some((c) => c.kind === 'telegram')) target.channels = [...full.channels, telegramChannel({ id: target.id, enabled: true, createdAt: new Date().toISOString() })];
    } else {
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      a.recipients.push({ id, name: a.recipients.length ? 'Ola' : 'Kamil', enabled: true, createdAt, locale: null, units: null, isOwner: false, channels: [telegramChannel({ id, enabled: true, createdAt })] });
    }
    a.pendingLink = false;
    a.pendingLinkFor = undefined;
    this.persist(this.db);
  }

  private ownerRecipient() {
    const a = this.alertsDb();
    let o = a.recipients.find((r) => r.isOwner);
    if (!o) {
      const email = this.db.account?.email ?? 'owner@example.test';
      const first = (email.split('@')[0] ?? '').split(/[._+-]/).find(Boolean) ?? 'Owner';
      o = { id: crypto.randomUUID(), name: first.charAt(0).toUpperCase() + first.slice(1), enabled: true, createdAt: new Date().toISOString(), locale: null, units: null, isOwner: true, channels: [] };
      a.recipients.push(o);
    }
    return o;
  }

  private recipientOf(id: string) {
    const r = this.alertsDb().recipients.find((x) => x.id === id);
    if (!r) return fail('recipient_not_found', 404, 'No such recipient');
    r.channels = normRecipient(r).channels;
    return r as typeof r & { channels: AlertRecipientDto['channels'] };
  }

  private alertPerson(subscriptionId: string): AlertPersonDto {
    const slot = this.slots().find((s) => s.subscription.id === subscriptionId)!;
    const units = slot.instance!.settings?.units === 'mmol' ? 'mmol' : 'mg/dl';
    return personAlerts(this.alertsDb(), { subscriptionId, instanceId: slot.instance!.id, subdomain: slot.instance!.subdomain, running: slot.instance!.state === 'online', units });
  }

  async getAlerts(o?: CallOptions): Promise<AlertsDto> {
    await this.gate(o);
    this.requireSession();
    const a = this.alertsDb();
    if (a.pendingLink) this.joinDemoRecipient();
    const people = this.slots().filter((s) => s.instance);
    const used = a.smsUsed ?? 0;
    const now = new Date();
    return {
      channels: {
        telegram: { available: a.telegram !== false, bot: a.telegram !== false ? 'GlucoHostBot' : null },
        email: this.db.account?.email ?? null,
        sms: { available: a.sms !== false, misconfigured: !!a.smsMisconfigured, used, limit: a.sms !== false ? 100 : 0, exhausted: a.sms !== false && used >= 100, resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(), replies: a.sms !== false && a.smsReplies === true },
        push: {
          available: !this.db.pushOff, misconfigured: !!this.db.pushMisconfigured, publicKey: this.db.pushOff ? null : MOCK_VAPID_PUBLIC_KEY, devices: (this.db.push ?? []).length,
          phones: (this.db.appDevices ?? []).filter((d) => d.alarms && d.push).length,
        },
      },
      recipients: a.recipients.map(normRecipient),
      appEdit: a.appEdit !== false,
      smsFallbackMin: a.smsFallbackMin ?? 3,
      items: people.map((s) => this.alertPerson(s.subscription.id)),
      history: a.history.filter((h) => people.some((p) => p.subscription.id === h.subscriptionId)).slice(0, 40),
    };
  }

  async updateAlerts(body: AlertsUpdate, subscriptionId?: string): Promise<AlertPersonDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!alertsSwitchOff(body)) screenOf(slot.subscription, 'alerts');
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    const a = this.alertsDb();
    const errors: FieldProblem[] = [];
    (body.rules ?? []).forEach((r, i) => {
      const d = RULE_DEFS[r.rule];
      if (!d) errors.push({ field: `rules.${i}.rule`, code: 'invalid_enum_value', message: 'Unknown rule' });
      else if (r.threshold !== undefined && (!Number.isInteger(r.threshold) || r.threshold < d.min || r.threshold > d.max)) errors.push({ field: `rules.${i}.threshold`, code: 'out_of_range', message: `${d.min}–${d.max}` });
    });
    if (body.quiet && ![body.quiet.start, body.quiet.end].every((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x))) errors.push({ field: 'quiet.start', code: 'invalid_string', message: 'HH:MM' });
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const own = (a.rules[id] ??= {});
    for (const r of body.rules ?? []) {
      own[r.rule] = { enabled: r.enabled, threshold: r.threshold ?? own[r.rule]?.threshold ?? RULE_DEFS[r.rule].threshold, telegram: r.telegram, email: r.email, sms: r.sms ?? own[r.rule]?.sms ?? RULE_DEFS[r.rule].sms, push: r.push ?? own[r.rule]?.push ?? RULE_DEFS[r.rule].push };
      if (a.active?.[id]) a.active[id] = a.active[id]!.filter((x) => x !== r.rule);
    }
    if (body.quiet) a.quiet[id] = { ...body.quiet, muteLow: body.quiet.muteLow ?? a.quiet[id]?.muteLow ?? false };
    this.persist(this.db);
    return this.alertPerson(id);
  }

  async sendAlertTest(subscriptionId?: string): Promise<{ id: string; queued: boolean }> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const a = this.alertsDb();
    const id = slot.subscription.id;
    if (a.history.some((h) => h.subscriptionId === id && h.rule === 'test' && Date.now() - Date.parse(h.at) < 60_000)) {
      fail('test_throttled', 429, 'A test was sent a moment ago – try again in a minute', { retryAfterSeconds: 60 } as Partial<ProblemDetails>);
    }
    // like the server (AUD-006): at most 20 tests a day per account
    const today = a.history.filter((h) => h.rule === 'test' && Date.now() - Date.parse(h.at) < 86_400_000);
    if (today.length >= 20) {
      const first = Math.min(...today.map((h) => Date.parse(h.at)));
      fail('test_daily_limit', 429, 'At most 20 tests a day', { retryAfterSeconds: Math.max(1, Math.ceil((first + 86_400_000 - Date.now()) / 1000)) } as Partial<ProblemDetails>);
    }
    // every enabled recipient on every working channel (the demo has no limit on SMS until 100 this month); an unconfirmed e-mail / SMS is skipped (AUD-006),
    // and so is push without a single device of the account (AUD-026)
    const at = new Date().toISOString();
    const label: Record<string, string> = { telegram: 'Telegram', sms: 'SMS', push: 'push', email: 'e-mail' };
    const deliveries: AlertHistoryDto['deliveries'] = [];
    const parts: string[] = [];
    for (const r of a.recipients.map(normRecipient).filter((x) => x.enabled)) {
      for (const c of r.channels.filter((x) => x.enabled && !x.failed && !deliverable(x))) deliveries.push({ recipientId: r.id, recipient: r.name, channel: c.kind, status: 'skipped', error: c.noDevices ? 'no_devices' : 'unverified', at, updatedAt: at });
    }
    for (const r of reachable(a.recipients)) {
      const kinds = r.channels.filter(deliverable).map((c) => c.kind);
      for (const k of kinds) {
        const skipped = k === 'sms' && (a.smsUsed ?? 0) >= 100;
        if (k === 'sms' && !skipped) a.smsUsed = (a.smsUsed ?? 0) + 1;
        deliveries.push({ recipientId: r.id, recipient: r.name, channel: k, status: skipped ? 'skipped' : k === 'telegram' ? 'delivered' : 'sent', error: skipped ? 'sms_limit' : null, at, updatedAt: at });
      }
      const got = kinds.filter((k) => !(k === 'sms' && deliveries.some((d) => d.recipientId === r.id && d.channel === 'sms' && d.status === 'skipped')));
      if (got.length) parts.push(`${r.name} · ${got.map((k) => label[k]).join(', ')}`);
    }
    parts.push('e-mail');
    deliveries.push({ recipientId: null, recipient: this.db.account?.email ?? 'owner', channel: 'email', status: 'sent', error: null, at, updatedAt: at });
    const events: AlertHistoryDto['events'] = deliveries.filter((d) => d.status !== 'skipped').map((d) => ({ action: 'delivered' as const, by: d.recipient, channel: d.channel, at }));
    const row: AlertHistoryDto = { id: String(Date.now()), subscriptionId: id, subdomain: slot.instance.subdomain, rule: 'test', at, value: null, status: 'sent', delivered: parts.join('; '), ackedAt: null, ackedBy: null, undoneAt: null, undoneBy: null, events, deliveries, telegram: true, email: true, sms: true, push: true };
    a.history.unshift(row);
    this.persist(this.db);
    return { id: row.id, queued: true };
  }

  /* ------------------------------------------------------- Tryby */

  private modesDb() {
    return (this.db.modes ??= emptyModes());
  }

  /** the person of a Tryby call; the screen feature is checked on every read and write, like the backend (403 screen_not_entitled) */
  private modesPerson(subscriptionId?: string) {
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    if (!(slot.subscription.entitlements ?? []).some((e) => e.key === 'screen_modes')) {
      fail('screen_not_entitled', 403, 'This subscription does not include the modes screen', { feature: 'screen_modes' } as Partial<ProblemDetails>);
    }
    return { id: slot.subscription.id, instance: slot.instance };
  }

  private modesViewOf(id: string, instance: InstanceDto): ModesDto {
    const person = personAlerts(this.alertsDb(), { subscriptionId: id, instanceId: instance.id, subdomain: instance.subdomain, running: instance.state === 'online', units: instance.settings?.units === 'mmol' ? 'mmol' : 'mg/dl' });
    const rule = (r: 'low' | 'high') => {
      const x = person.rules.find((y) => y.rule === r)!;
      return { threshold: x.threshold, enabled: x.enabled };
    };
    const view = modesView(this.modesDb(), { subscriptionId: id, instanceId: instance.id, subdomain: instance.subdomain, units: person.units, timeZone: person.timeZone, low: rule('low'), high: rule('high') }, Date.now());
    return structuredClone(view);
  }

  async getModes(subscriptionId?: string, o?: CallOptions): Promise<ModesDto> {
    await this.gate(o);
    const { id, instance } = this.modesPerson(subscriptionId);
    const view = this.modesViewOf(id, instance);
    this.persist(this.db);
    return view;
  }

  async createMode(body: ModeInput, subscriptionId?: string): Promise<ModesDto> {
    await this.gate();
    this.csrfCheck();
    const { id, instance } = this.modesPerson(subscriptionId);
    const errors = validateModeInput(body);
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const list = (this.modesDb().modes[id] ??= []);
    if (list.length >= MODE_LIMITS.maxModes) fail('mode_limit_reached', 409, `At most ${MODE_LIMITS.maxModes} modes per person`);
    const name = body.name.trim();
    if (list.some((m) => m.name.toLocaleLowerCase() === name.toLocaleLowerCase())) fail('mode_name_taken', 409, 'A mode with this name already exists');
    const at = new Date().toISOString();
    list.push({ id: crypto.randomUUID(), name, kind: body.kind, lowThreshold: body.lowThreshold ?? null, highThreshold: body.highThreshold ?? null, snoozeMin: body.snoozeMin ?? null, createdAt: at, updatedAt: at });
    this.persist(this.db);
    return this.modesViewOf(id, instance);
  }

  async updateMode(modeId: string, body: ModeInput, subscriptionId?: string): Promise<ModesDto> {
    await this.gate();
    this.csrfCheck();
    const { id, instance } = this.modesPerson(subscriptionId);
    const errors = validateModeInput(body);
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const list = (this.modesDb().modes[id] ??= []);
    const mode = list.find((m) => m.id === modeId);
    if (!mode) fail('mode_not_found', 404, 'No such mode');
    const name = body.name.trim();
    if (list.some((m) => m.id !== modeId && m.name.toLocaleLowerCase() === name.toLocaleLowerCase())) fail('mode_name_taken', 409, 'A mode with this name already exists');
    // a mode in force keeps its own snapshot: only the saved mode changes
    Object.assign(mode, { name, kind: body.kind, lowThreshold: body.lowThreshold ?? null, highThreshold: body.highThreshold ?? null, snoozeMin: body.snoozeMin ?? null, updatedAt: new Date().toISOString() });
    this.persist(this.db);
    return this.modesViewOf(id, instance);
  }

  async deleteMode(modeId: string, subscriptionId?: string): Promise<ModesDto> {
    await this.gate();
    this.csrfCheck();
    const { id, instance } = this.modesPerson(subscriptionId);
    const m = this.modesDb();
    const list = (m.modes[id] ??= []);
    if (!list.some((x) => x.id === modeId)) fail('mode_not_found', 404, 'No such mode');
    endOpen(m, id, Date.now(), 'deleted', modeId);
    m.modes[id] = list.filter((x) => x.id !== modeId);
    this.persist(this.db);
    return this.modesViewOf(id, instance);
  }

  async activateMode(modeId: string, body: ModeActivateInput, subscriptionId?: string): Promise<ModesDto> {
    await this.gate();
    this.csrfCheck();
    const { id, instance } = this.modesPerson(subscriptionId);
    const now = Date.now();
    const end = resolveEnd(body ?? {}, now);
    if (Array.isArray(end)) fail('validation_error', 422, 'Request validation failed', { errors: end });
    const m = this.modesDb();
    const mode = (m.modes[id] ??= []).find((x) => x.id === modeId);
    if (!mode) fail('mode_not_found', 404, 'No such mode');
    endOpen(m, id, now, 'replaced');
    (m.activations[id] ??= []).push({
      id: crypto.randomUUID(), modeId: mode.id, name: mode.name, kind: mode.kind, lowThreshold: mode.lowThreshold, highThreshold: mode.highThreshold, snoozeMin: mode.snoozeMin,
      startedAt: new Date(now).toISOString(), endsAt: new Date(end.endsAt).toISOString(), openEnded: end.openEnded, startedBy: 'panel', endedAt: null, endedReason: null,
    });
    this.persist(this.db);
    return this.modesViewOf(id, instance);
  }

  async deactivateMode(subscriptionId?: string): Promise<ModesDto> {
    await this.gate();
    this.csrfCheck();
    const { id, instance } = this.modesPerson(subscriptionId);
    endOpen(this.modesDb(), id, Date.now(), 'manual');
    this.persist(this.db);
    return this.modesViewOf(id, instance);
  }

  async createTelegramLink(recipientId?: string): Promise<{ url: string; expiresAt: string }> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const a = this.alertsDb();
    if (a.telegram === false) fail('telegram_unavailable', 503, 'Telegram notifications are not configured on this server');
    if (recipientId) this.recipientOf(recipientId);
    a.pendingLink = true;
    a.pendingLinkFor = recipientId;
    a.pendingLinkAt = Date.now();
    this.persist(this.db);
    return { url: `https://t.me/GlucoHostBot?start=demo${Math.random().toString(36).slice(2, 10)}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  }

  async updateAlertRecipient(id: string, body: { enabled?: boolean; name?: string; locale?: string | null; units?: 'mg/dl' | 'mmol' | null }): Promise<AlertRecipientDto> {
    await this.gate();
    this.csrfCheck();
    const r = this.recipientOf(id);
    if (body.enabled !== undefined) r.enabled = body.enabled;
    if (body.name?.trim()) r.name = body.name.trim().slice(0, 60);
    if (body.locale !== undefined) r.locale = body.locale;
    if (body.units !== undefined) r.units = body.units;
    this.persist(this.db);
    return normRecipient(r);
  }

  private static normalizeAddress(kind: 'sms' | 'email', raw: string): string {
    if (kind === 'sms') {
      let s = raw.replace(/[\s().-]/g, '');
      if (s.startsWith('00')) s = `+${s.slice(2)}`;
      if (!/^\+[1-9]\d{6,14}$/.test(s)) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'address', code: 'invalid_phone', message: 'Use the international format, e.g. +48 500 100 200' }] });
      return s;
    }
    const e = raw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'address', code: 'invalid_email', message: 'Not an e-mail address' }] });
    return e;
  }

  private static mask(kind: 'sms' | 'email', address: string): string {
    if (kind === 'sms') return address.length > 6 ? `${address.slice(0, 3)}•••${address.slice(-3)}` : address;
    const [u = '', d = ''] = address.split('@');
    return `${u.slice(0, 2)}•••@${d}`;
  }

  async addAlertRecipient(body: AlertRecipientInput): Promise<AlertRecipientDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const a = this.alertsDb();
    if (!body.name?.trim()) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'name', code: 'too_small', message: 'Name required' }] });
    if (a.recipients.length >= 20) fail('recipient_limit_reached', 409, 'At most 20 recipients per account');
    const address = body.channel ? MockApi.normalizeAddress(body.channel.kind, body.channel.address) : null;
    const createdAt = new Date().toISOString();
    const r: MockRecipient = {
      id: crypto.randomUUID(), name: body.name.trim().slice(0, 60), enabled: true, createdAt, locale: body.locale ?? null, units: body.units ?? null, isOwner: false,
      channels: body.channel && address ? [this.newChannel(body.channel.kind, address, 10)] : [],
    };
    a.recipients.push(r);
    this.persist(this.db);
    return normRecipient(r);
  }

  /**
   * a new e-mail / SMS channel waits for the confirmation (AUD-006) – the request "goes out" at once (SMS: demo code 123456); the account's own address
   * (confirmed with the account) is confirmed right away, like on the server
   */
  private newChannel(kind: 'sms' | 'email', address: string, priority: number): AlertChannelDto {
    const now = new Date().toISOString();
    const own = kind === 'email' && address === (this.db.account?.email ?? '').trim().toLowerCase();
    const id = crypto.randomUUID();
    if (kind === 'sms') (this.alertsDb().codes ??= {})[id] = { attempts: 0, sentAt: Date.now() };
    return { id, kind, address: MockApi.mask(kind, address), label: null, priority, enabled: true, verified: own, failed: false, createdAt: now, verifyStatus: own ? 'verified' : 'pending', verifySentAt: own ? null : now, verifyDeadline: null };
  }

  private channelOf(recipientId: string, channelId: string) {
    const r = this.recipientOf(recipientId);
    const c = r.channels.find((x) => x.id === channelId);
    if (!c) return fail('channel_not_found', 404, 'No such channel');
    return { r, c };
  }

  private static confirmed(c: AlertChannelDto) {
    if (c.verifyStatus === 'lapsed' || c.verifyStatus === 'unsubscribed') c.enabled = true;
    Object.assign(c, { verified: true, verifyStatus: 'verified', verifyDeadline: null });
  }

  async verifyAlertChannel(recipientId: string, channelId: string, code: string): Promise<AlertRecipientDto> {
    await this.gate();
    this.csrfCheck();
    const { r, c } = this.channelOf(recipientId, channelId);
    if (!/^\d{6}$/.test(code.trim())) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'code', code: 'invalid_string', message: 'Six digits' }] });
    if (c.kind !== 'sms' || c.verified) return normRecipient(r);
    const st = this.alertsDb().codes?.[c.id];
    if (!st || Date.now() - st.sentAt > 86_400_000) fail('code_expired', 409, 'No valid code – send a new one');
    if (st.attempts >= 5) fail('code_locked', 409, 'Too many wrong codes – send a new one');
    if (code.trim() !== '123456') {
      st.attempts++;
      this.persist(this.db);
      if (st.attempts >= 5) fail('code_locked', 409, 'Too many wrong codes – send a new one');
      fail('invalid_code', 422, 'Wrong code', { attemptsLeft: 5 - st.attempts } as Partial<ProblemDetails>);
    }
    delete this.alertsDb().codes![c.id];
    MockApi.confirmed(c);
    this.persist(this.db);
    return normRecipient(r);
  }

  async resendAlertChannelVerification(recipientId: string, channelId: string): Promise<AlertRecipientDto> {
    await this.gate();
    this.csrfCheck();
    const { r, c } = this.channelOf(recipientId, channelId);
    if (c.verified || (c.kind !== 'sms' && c.kind !== 'email')) return normRecipient(r);
    if (c.kind === 'sms' && this.alertsDb().sms === false) fail('sms_unavailable', 503, 'SMS is not configured on this server');
    const last = c.verifySentAt ? Date.parse(c.verifySentAt) : 0;
    if (Date.now() - last < 60_000) fail('verification_resend_throttled', 429, 'A confirmation was sent a moment ago', { retryAfterSeconds: Math.ceil((last + 60_000 - Date.now()) / 1000) } as Partial<ProblemDetails>);
    c.verifySentAt = new Date().toISOString();
    if (c.kind === 'sms') (this.alertsDb().codes ??= {})[c.id] = { attempts: 0, sentAt: Date.now() };
    this.persist(this.db);
    return normRecipient(r);
  }

  /** the demo link token is `demo-confirm.<channelId>` (the mock sends no e-mail); anything else is a dead link */
  async confirmAlertChannel(body: { token: string }): Promise<AlertChannelConfirmResult> {
    await this.gate();
    const m = /^demo-confirm\.(.+)$/.exec(body.token);
    const c = m ? this.alertsDb().recipients.flatMap((r) => normRecipient(r).channels).find((x) => x.id === m[1] && x.kind === 'email') : undefined;
    if (!c) fail('invalid_token', 401, 'Link is invalid');
    if (c.verified) fail('token_used', 401, 'This link has already been used');
    const r = this.alertsDb().recipients.find((x) => x.channels?.some((y) => y.id === c.id))!;
    MockApi.confirmed(r.channels!.find((y) => y.id === c.id)!);
    this.persist(this.db);
    return { ok: true, kind: 'email' };
  }

  /** the demo unsubscribe token is `demo-unsub.<channelId>`: the e-mail channel goes off and is unconfirmed again */
  async unsubscribeAlertChannel(body: { token: string }): Promise<{ ok: true }> {
    await this.gate();
    const m = /^demo-unsub\.(.+)$/.exec(body.token);
    if (!m) fail('invalid_token', 401, 'Link is invalid');
    for (const r of this.alertsDb().recipients) {
      const c = r.channels?.find((x) => x.id === m[1] && x.kind === 'email');
      if (c && c.verifyStatus !== 'unsubscribed') Object.assign(c, { enabled: false, verified: false, verifyStatus: 'unsubscribed', verifyDeadline: null });
    }
    this.persist(this.db);
    return { ok: true };
  }

  async addAlertChannel(recipientId: string, body: AlertChannelInput): Promise<AlertRecipientDto> {
    await this.gate();
    this.csrfCheck();
    const r = this.recipientOf(recipientId);
    const address = MockApi.normalizeAddress(body.kind, body.address);
    const masked = MockApi.mask(body.kind, address);
    const have = r.channels.find((c) => c.kind === body.kind && c.address === masked);
    if (have) {
      have.enabled = true;
      have.failed = false;
    } else {
      if (r.channels.length >= 6) fail('channel_limit_reached', 409, 'At most 6 channels per recipient');
      r.channels.push(this.newChannel(body.kind, address, body.priority ?? 10));
    }
    this.persist(this.db);
    return normRecipient(r);
  }

  async updateAlertChannel(recipientId: string, channelId: string, body: { enabled?: boolean; priority?: number }): Promise<AlertRecipientDto> {
    await this.gate();
    this.csrfCheck();
    const r = this.recipientOf(recipientId);
    const c = r.channels.find((x) => x.id === channelId);
    if (!c) return fail('channel_not_found', 404, 'No such channel');
    if (body.enabled !== undefined) {
      c.enabled = body.enabled;
      if (body.enabled) c.failed = false;
      // switching on a channel whose transition period passed does not bring the alarms back: it waits for a confirmation like a new one (AUD-006)
      if (body.enabled && c.verifyStatus === 'lapsed') c.verifyStatus = 'pending';
    }
    if (body.priority !== undefined) c.priority = body.priority;
    this.persist(this.db);
    return normRecipient(r);
  }

  async deleteAlertChannel(recipientId: string, channelId: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    const r = this.recipientOf(recipientId);
    const i = r.channels.findIndex((x) => x.id === channelId);
    if (i < 0) fail('channel_not_found', 404, 'No such channel');
    if (r.channels[i]!.kind === 'push') this.db.push = []; // the push channel stands for the account's devices
    r.channels.splice(i, 1);
    this.persist(this.db);
  }

  async actOnAlert(body: { token: string; action: 'ack' | 'snooze' | 'undo' }): Promise<AlertActResult> {
    await this.gate();
    // the demo token is `demo.<historyId>` (the mock never sends push); anything else is a dead link
    const m = /^demo\.(.+)$/.exec(body.token);
    const h = m ? this.alertsDb().history.find((x) => x.id === m[1]) : undefined;
    if (!h) fail('invalid_token', 401, 'The link has expired or is invalid');
    const at = new Date().toISOString();
    const pl = (this.db.account?.locale ?? 'pl').startsWith('pl');
    // like the server: "On it" / snooze only for the current episode – a newer alarm of the rule or its "alarm over" means this one has passed
    const over = h.rule !== 'test' && h.rule !== 'resolved' && this.alertsDb().history.some((x) => x.subscriptionId === h.subscriptionId && x.at > h.at && (x.rule === h.rule || (x.rule === 'resolved' && x.ofRule === h.rule)));
    if (over && body.action !== 'undo') return { ok: false, reason: 'over', message: pl ? 'Ten alarm już minął.' : 'This alarm is already over.' };
    if (body.action === 'ack') {
      if (h.ackedAt) return { ok: false, reason: 'already', message: pl ? 'To już zapisane' : 'Already saved' };
      h.ackedAt = at;
      h.ackedBy = this.ownerRecipient().name;
      h.events.push({ action: 'ack', by: h.ackedBy, at, via: 'email' });
      this.persist(this.db);
      // validity of "On it" as on the server (RULE_DEFS.ackMin): very low and no data 30 min, the rest (and the test, a low-glucose example) 60 min
      const ackMin = h.rule === 'urgent_low' || h.rule === 'no_data' ? 30 : 60;
      return { ok: true, reason: 'acked', message: pl ? `Zapisano: zajmujesz się tym. Ponowienia wstrzymane na ${ackMin} min.` : `Saved: you are on it. Repeats paused for ${ackMin} min.` };
    }
    if (body.action === 'undo') {
      if (!h.ackedAt) return { ok: false, reason: 'already', message: pl ? 'To już zapisane' : 'Already saved' };
      h.undoneAt = at;
      h.undoneBy = h.ackedBy;
      h.ackedAt = null;
      h.ackedBy = null;
      h.events.push({ action: 'undo', by: h.undoneBy ?? '', at, via: 'email' });
      this.persist(this.db);
      return { ok: true, reason: 'undone', message: pl ? 'Cofnięto.' : 'Undone.' };
    }
    h.events.push({ action: 'snooze', by: this.ownerRecipient().name, at, via: 'email' });
    this.persist(this.db);
    return { ok: true, reason: 'snoozed', message: pl ? 'Drzemka 15 min.' : 'Snoozed for 15 min.' };
  }

  async deleteAlertRecipient(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    const a = this.alertsDb();
    const i = a.recipients.findIndex((x) => x.id === id);
    if (i < 0) fail('recipient_not_found', 404, 'No such recipient');
    if (a.recipients[i]!.isOwner) this.db.push = []; // the owner is the account's push devices: removing them unregisters the devices (as the server does)
    a.recipients.splice(i, 1);
    this.persist(this.db);
  }

  /* ------------------------------------------------------- Pierwsze kroki */

  private onboardingState() {
    return (this.db.onboarding ??= emptyOnboarding());
  }

  /** the facts the list is computed from, read from the mock database (the screens in the plan, readings, alert rules, recipients) */
  private onboardingFacts(): Facts {
    const a = this.alertsDb();
    const persons: PersonFacts[] = this.slots().filter((s) => s.instance).map((s) => {
      const keys = (s.subscription.entitlements ?? []).map((e) => e.key);
      // a catalogue that publishes no screen features gates nothing (like the menu); otherwise the subscription must have the feature
      const screen = (key: string) => (keys.some((k) => k.startsWith('screen_')) ? keys.includes(key) : true);
      const src = this.sourceView(s);
      const rule = this.alertPerson(s.subscription.id).rules.find((r) => r.rule === 'no_data')!;
      return {
        subscriptionId: s.subscription.id,
        subdomain: s.instance!.subdomain,
        screenShifts: screen('screen_shifts'),
        lastReadingAt: src.lastReadingAt,
        source: { configured: src.configured, health: src.health, errorCode: src.errorCode ?? null },
        noData: { enabled: rule.enabled, telegram: rule.telegram, email: rule.email, sms: rule.sms, push: rule.push, threshold: rule.threshold },
      };
    });
    const live = reachable(a.recipients);
    const by = (k: string) => live.filter((r) => r.channels.some((c) => c.kind === k && deliverable(c))).length;
    return {
      persons,
      recipients: live.length,
      reach: { any: live.length, telegram: by('telegram'), sms: by('sms'), push: by('push') },
      pendingInvite: !!a.pendingLink,
      telegramAvailable: a.telegram !== false,
      shiftsEnabled: !!this.db.shifts?.enabled,
      pushPublicKey: this.db.pushOff ? null : MOCK_VAPID_PUBLIC_KEY,
      pushDevices: (this.db.push ?? []).length,
      channels: { telegram: a.telegram !== false, sms: a.sms !== false, push: !this.db.pushOff, email: true },
      now: Date.now(),
    };
  }

  private onboardingView(): OnboardingDto {
    const a = this.alertsDb();
    // the demo recipient "presses Start" a few seconds after the invite was created
    if (a.pendingLink && Date.now() - (a.pendingLinkAt ?? 0) >= 6_000) this.joinDemoRecipient();
    const st = this.onboardingState();
    const { view, completedAt } = computeOnboarding(st, this.onboardingFacts());
    if (completedAt !== st.completedAt) {
      st.completedAt = completedAt;
      this.persist(this.db);
    }
    return view;
  }

  async getOnboarding(o?: CallOptions): Promise<OnboardingDto> {
    await this.gate(o);
    this.requireSession();
    return structuredClone(this.onboardingView());
  }

  async updateOnboarding(body: OnboardingInput): Promise<OnboardingDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const bad = applyOnboardingInput(this.onboardingState(), body, new Date().toISOString());
    if (bad) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'body', code: 'invalid', message: bad }] });
    this.persist(this.db);
    return structuredClone(this.onboardingView());
  }

  async enableNoDataAlarm(): Promise<OnboardingDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const facts = this.onboardingFacts();
    if (!facts.persons.length) fail('instance_not_found', 404, 'No Nightscout instance on this account');
    const a = this.alertsDb();
    for (const p of facts.persons) {
      if (noDataReaches(p.noData, facts.reach).ok) continue;
      const own = (a.rules[p.subscriptionId] ??= {});
      own.no_data = { enabled: true, threshold: p.noData.threshold, telegram: true, email: true, sms: true, push: true };
      if (a.active?.[p.subscriptionId]) a.active[p.subscriptionId] = a.active[p.subscriptionId]!.filter((x) => x !== 'no_data');
    }
    this.persist(this.db);
    return structuredClone(this.onboardingView());
  }

  /* ------------------------------------------------------- Powiadomienia push */

  async savePushSubscription(body: PushSubscriptionInput): Promise<PushSubscriptionsDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    if (this.db.pushOff) fail('push_not_configured', 409, 'Web Push is not configured on this server');
    if (!/^https:\/\//.test(body.endpoint) || !body.keys?.p256dh || !body.keys?.auth) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'endpoint', code: 'invalid', message: 'endpoint must be https and keys present' }] });
    const list = (this.db.push ??= []);
    const i = list.findIndex((x) => x.endpoint === body.endpoint);
    const row = { endpoint: body.endpoint, device: body.device ?? null, createdAt: i >= 0 ? list[i]!.createdAt : new Date().toISOString() };
    if (i >= 0) list[i] = row;
    else list.push(row);
    this.syncOwnerPush();
    this.persist(this.db);
    return { devices: list.length };
  }

  async deletePushSubscription(endpoint: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    this.db.push = (this.db.push ?? []).filter((x) => x.endpoint !== endpoint);
    this.syncOwnerPush();
    this.persist(this.db);
  }

  async listAppDevices(o?: CallOptions): Promise<AppDevicesDto> {
    await this.gate(o);
    this.requireSession();
    const now = Date.now();
    this.pairDemoPhone(now);
    for (const d of this.db.appDevices ?? []) this.phoneAnswers(d, now);
    this.persist(this.db);
    return { serverTime: new Date(now).toISOString(), items: (this.db.appDevices ?? []).map(phoneView) };
  }

  async testAppDevice(id: string): Promise<AppDeviceStatusDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const d = (this.db.appDevices ?? []).find((x) => x.id === id);
    if (!d) fail('device_not_found', 404, 'No such phone on this account');
    if (!d.push) fail('push_not_registered', 409, 'This phone has not registered for push yet: open the app on it once');
    const now = Date.now();
    const since = d.test.requestedAt ? now - Date.parse(d.test.requestedAt) : Infinity;
    if (since < 30_000) fail('test_throttled', 429, 'A test was requested a moment ago', { retryAfterSeconds: 30 - Math.floor(since / 1000) });
    d.test = { requestedAt: new Date(now).toISOString(), sentAt: d.test.sentAt };
    this.persist(this.db);
    return phoneView(d);
  }

  async setSmsFallback(minutes: number): Promise<{ smsFallbackMin: number }> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    if (![0, 2, 3, 5, 10, 15].includes(minutes)) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'minutes', code: 'invalid', message: '0, 2, 3, 5, 10, 15' }] });
    this.alertsDb().smsFallbackMin = minutes;
    this.persist(this.db);
    return { smsFallbackMin: minutes };
  }

  async setAlertsAppEdit(enabled: boolean): Promise<{ appEdit: boolean }> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const a = this.alertsDb();
    a.appEdit = enabled;
    this.persist(this.db);
    return { appEdit: enabled };
  }

  /** the demo: a code for a person; their phone "connects" ten seconds later (the next GET /v1/me/devices after that adds it) */
  async createAppPairing(recipientId: string): Promise<AppPairingCodeDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const r = this.alertsDb().recipients.find((x) => x.id === recipientId);
    if (!r) fail('recipient_not_found', 404, 'No such recipient');
    if (r.isOwner) fail('pairing_owner', 409, 'The account owner signs in to the app with the password, not with a code');
    if ((this.db.appDevices ?? []).filter((d) => d.recipientId === recipientId).length >= 3) fail('caregiver_phone_limit', 409, 'At most 3 phones per recipient');
    const abc = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const raw = Array.from({ length: 10 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
    const now = Date.now();
    this.mockPairing = { recipientId, name: r.name, at: now };
    return { recipientId, code: `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`, expiresAt: new Date(now + 60 * 60_000).toISOString() };
  }

  async cancelAppPairing(recipientId: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    if (!this.alertsDb().recipients.some((x) => x.id === recipientId)) fail('recipient_not_found', 404, 'No such recipient');
    if (this.mockPairing?.recipientId === recipientId) this.mockPairing = null;
  }

  private mockPairing: { recipientId: string; name: string; at: number } | null = null;

  /** the demo phone of the person with an open code connects ten seconds after the code */
  private pairDemoPhone(now: number): void {
    const p = this.mockPairing;
    if (!p || now - p.at < 10_000) return;
    this.mockPairing = null;
    const at = new Date(now).toISOString();
    (this.db.appDevices ??= []).push({
      id: `phone-${Math.random().toString(36).slice(2, 8)}`, label: 'Galaxy A15', platform: 'android', role: 'caregiver', recipientId: p.recipientId, recipientName: p.name,
      appVersion: '0.5.0', osVersion: '14', createdAt: at, lastSeenAt: at, liveView: false, alarms: true, push: true, lastPushAt: null, lastFetchAt: null,
      lastPushReceivedAt: null, notifications: true, batteryUnrestricted: null, pauseWhenUnused: null, widgets: null, test: { requestedAt: null, sentAt: null },
    });
  }

  async revokeAppDevice(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const list = this.db.appDevices ?? [];
    if (!list.some((x) => x.id === id)) fail('device_not_found', 404, 'No such phone on this account');
    this.db.appDevices = list.filter((x) => x.id !== id);
    this.persist(this.db);
  }

  /** the mock "phone": the server's push goes out a second after the request, a phone that can confirm reports it right away */
  private phoneAnswers(d: NonNullable<Db['appDevices']>[number], now: number): void {
    const asked = d.test.requestedAt ? Date.parse(d.test.requestedAt) : null;
    if (asked === null || !d.push || now - asked < 1000 || (d.test.sentAt && Date.parse(d.test.sentAt) >= asked)) return;
    const sent = new Date(asked + 1000).toISOString();
    d.test = { ...d.test, sentAt: sent };
    d.lastPushAt = sent;
    if (d.mockSilent || !d.liveView || !appVersionAtLeast(d.appVersion, RECEIPTS_FROM)) return;
    const got = new Date(Math.min(now, asked + 1500)).toISOString();
    d.lastPushReceivedAt = got;
    d.lastFetchAt = got;
  }

  /**
   * the owner's push channel stands for the account's devices (db.push): created with the first one; after the last one it stays with its settings, marked
   * `noDevices` (AUD-026) – like the server's ensurePushChannel / prunePushChannel
   */
  private syncOwnerPush(): void {
    const owner = this.alertsDb().recipients.find((r) => r.isOwner);
    if (!(this.db.push ?? []).length) {
      if (owner) owner.channels = normRecipient(owner).channels.map((c) => (c.kind === 'push' ? { ...c, noDevices: true } : c));
      return;
    }
    const o = this.ownerRecipient();
    o.channels = normRecipient(o).channels;
    const have = o.channels.find((c) => c.kind === 'push');
    if (have) {
      have.enabled = true;
      have.failed = false;
      have.noDevices = false;
    } else {
      o.channels.push({ id: crypto.randomUUID(), kind: 'push', address: null, label: null, priority: 5, enabled: true, verified: true, failed: false, noDevices: false, createdAt: new Date().toISOString(), verifyStatus: 'verified', verifySentAt: null, verifyDeadline: null });
    }
    if (!o.enabled && !o.channels.some((c) => c.kind !== 'push' && c.enabled && !c.failed)) o.enabled = true;
  }

  /* ------------------------------------------------------- Sprzęt i zapasy */

  private gearOf(subscriptionId: string): GearDto {
    const slot = this.slots().find((s) => s.subscription.id === subscriptionId)!;
    const g = mockGlucose(this.slots()).find((x) => x.subscriptionId === subscriptionId);
    const base = { subscriptionId, instanceId: slot.instance!.id, subdomain: slot.instance!.subdomain, running: slot.instance!.state === 'online', device: g?.device ?? null, fetchedAt: g?.fetchedAt ?? null };
    return gearView(base, this.db.supplies?.[subscriptionId], Date.now());
  }

  private suppliesOf(subscriptionId?: string): { id: string; s: MockSupplies } {
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    const map = (this.db.supplies ??= {});
    return { id, s: (map[id] ??= { items: {}, log: [] }) };
  }

  async listGear(o?: CallOptions): Promise<GearListDto> {
    await this.gate(o);
    this.requireSession();
    this.accountScreen('gear');
    return { items: this.slots().filter((s) => s.instance).map((s) => this.gearOf(s.subscription.id)) };
  }

  async setSupplyItem(body: SupplyItemUpdate, subscriptionId?: string): Promise<GearDto> {
    await this.gate();
    this.csrfCheck();
    screenOf(this.slotOf(subscriptionId).subscription, 'gear');
    if (!SUPPLY_ITEMS.includes(body.item)) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'item', code: 'invalid_enum_value', message: 'Unknown item' }] });
    const errors: FieldProblem[] = [];
    if (body.count !== null && (!Number.isInteger(body.count) || body.count < 0 || body.count > 999)) errors.push({ field: 'count', code: 'too_small', message: '0–999' });
    if (!Number.isInteger(body.lifeDays) || body.lifeDays < 1 || body.lifeDays > 365) errors.push({ field: 'lifeDays', code: 'too_small', message: '1–365' });
    if (errors.length) fail('validation_error', 422, 'Request validation failed', { errors });
    const { id, s } = this.suppliesOf(subscriptionId);
    const prev = s.items[body.item];
    if ((prev?.count ?? null) !== body.count && body.count !== null) s.log.unshift({ at: new Date().toISOString(), item: body.item, delta: body.count - (prev?.count ?? 0), countAfter: body.count, reason: 'set' });
    s.items[body.item] = { count: body.count, lifeDays: body.lifeDays, model: body.model !== undefined ? (body.model?.trim() || null) : prev?.model ?? null };
    this.persist(this.db);
    return this.gearOf(id);
  }

  async addSupplyDelivery(body: SupplyDelivery, key?: string, subscriptionId?: string): Promise<GearDto> {
    return this.idem(key, 'gear-delivery', { ...body, subscriptionId: subscriptionId ?? null }, () => {
      screenOf(this.slotOf(subscriptionId).subscription, 'gear');
      const items = SUPPLY_ITEMS.filter((k) => body[k] !== undefined);
      if (!items.length || items.some((k) => !Number.isInteger(body[k]) || body[k]! < 1 || body[k]! > 999)) {
        fail('validation_error', 422, 'Request validation failed', { errors: [{ field: items[0] ?? '(body)', code: 'too_small', message: '1–999' }] });
      }
      const { id, s } = this.suppliesOf(subscriptionId);
      const at = new Date().toISOString();
      for (const k of items) {
        const row = (s.items[k] ??= { count: null, lifeDays: DEFAULT_LIFE[k], model: null });
        row.count = (row.count ?? 0) + body[k]!;
        s.log.unshift({ at, item: k, delta: body[k]!, countAfter: row.count, reason: 'delivery' });
      }
      this.persist(this.db);
      return this.gearOf(id);
    }, false);
  }

  async setSupplyReminder(body: SupplyReminderUpdate, subscriptionId?: string): Promise<GearDto> {
    await this.gate();
    this.csrfCheck();
    // switching the reminder off never depends on the plan
    if (body.enabled !== false) screenOf(this.slotOf(subscriptionId).subscription, 'gear');
    if (!Number.isInteger(body.daysBefore) || body.daysBefore < 1 || body.daysBefore > 60) fail('validation_error', 422, 'Request validation failed', { errors: [{ field: 'daysBefore', code: 'too_small', message: '1–60' }] });
    const { id, s } = this.suppliesOf(subscriptionId);
    s.reminder = { enabled: body.enabled, daysBefore: body.daysBefore };
    this.persist(this.db);
    return this.gearOf(id);
  }

  async getInstancePrefs(subscriptionId?: string, o?: CallOptions): Promise<InstancePrefsDto> {
    await this.gate(o);
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    return this.prefsView(slot.subscription.id);
  }

  async updateInstancePrefs(body: InstancePrefsUpdate, subscriptionId?: string): Promise<InstancePrefsDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    const p = this.prefsOf(id);
    if (body.valuesToNightscout === true && !p.nsValues) {
      if (body.confirmValues !== true) fail('confirmation_required', 422, 'Saving carbs and insulin as values needs an explicit confirmation');
      if (this.hasLoop(id)) fail('loop_detected', 409, 'This person uses a closed loop – enter carbs and insulin in the loop app');
    }
    const wasOn = p.journalToNs;
    if (body.journalToNightscout !== undefined) p.journalToNs = body.journalToNightscout;
    if (body.valuesToNightscout !== undefined) {
      p.nsValuesConfirmedAt = body.valuesToNightscout ? (p.nsValues ? p.nsValuesConfirmedAt : new Date().toISOString()) : null;
      p.nsValues = body.valuesToNightscout;
    }
    if (body.readTherapy !== undefined) p.readTherapy = body.readTherapy;
    if (p.journalToNs && !wasOn) {
      const since = Date.now() - 30 * 86_400_000;
      for (const e of this.ownEntries(id)) if (Date.parse(e.at) >= since) e.nightscout = { state: 'synced', syncedAt: new Date().toISOString(), error: null };
    }
    this.persist(this.db);
    return this.prefsView(id);
  }

  async getTherapy(q: { subscriptionId?: string; days?: number }, o?: CallOptions): Promise<TherapyDto> {
    await this.gate(o);
    const slot = this.slotOf(q.subscriptionId);
    screenOf(slot.subscription, 'therapy');
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    const loop = this.hasLoop(id);
    const loopState = loop ? mockGlucose(this.slots()).find((g) => g.subscriptionId === id)?.loop ?? null : null;
    return structuredClone(buildTherapy(slot, this.ownEntries(id), { loop, readTherapy: this.prefsOf(id).readTherapy, days: q.days ?? 14, loopState, edited: this.db.profiles?.[id] ?? null }, Date.now()));
  }

  /** the backend rules of PUT /v1/me/therapy/profile: 30-minute blocks from 00:00, ascending, ranges, low ≤ high; 409 with a loop */
  async updateTherapyProfile(body: ProfileInput, subscriptionId?: string): Promise<TherapyDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    screenOf(slot.subscription, 'therapy');
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    if (this.hasLoop(id) && body.confirmLoop !== true) fail('loop_detected', 409, 'This person uses a closed loop – confirm that the profile goes to Nightscout and is activated in the loop app');
    const errors: FieldProblem[] = [];
    const check = <B extends { min: number }>(field: string, list: B[], ok: (b: B) => boolean) => {
      if (!list.length || list.length > 48) errors.push({ field, code: 'invalid', message: '1–48 blocks' });
      list.forEach((b, i) => {
        if (b.min % 30 !== 0 || b.min < 0 || b.min > 1410 || (i === 0 && b.min !== 0) || (i > 0 && b.min <= list[i - 1]!.min)) errors.push({ field: `${field}.${i}.min`, code: 'invalid', message: 'time' });
        if (!ok(b)) errors.push({ field: `${field}.${i}`, code: 'invalid', message: 'value out of range' });
      });
    };
    check('basal', body.basal, (b) => b.value >= 0 && b.value <= 15);
    check('carbRatio', body.carbRatio, (b) => b.value >= 1 && b.value <= 150);
    check('sens', body.sens, (b) => b.value >= 5 && b.value <= 600);
    check('targets', body.targets, (b) => b.low >= 60 && b.high <= 270 && b.low <= b.high);
    if (!(body.dia >= 2 && body.dia <= 10)) errors.push({ field: 'dia', code: 'invalid', message: '2–10 h' });
    if (errors.length) invalid(errors);
    const at = new Date().toISOString();
    this.db.profiles ??= {};
    this.db.profiles[id] = {
      at,
      profile: {
        name: (body.name ?? config.brand).trim().slice(0, 40) || config.brand,
        units: unitsOf(slot),
        timezone: tzOf(slot),
        dia: body.dia,
        basal: body.basal,
        carbRatio: body.carbRatio,
        sens: body.sens,
        targetLow: body.targets.map((t) => ({ min: t.min, value: t.low })),
        targetHigh: body.targets.map((t) => ({ min: t.min, value: t.high })),
        startDate: Date.parse(at),
      },
    };
    this.prefsOf(id).readTherapy = true;
    this.persist(this.db);
    return this.getTherapy({ subscriptionId: id });
  }

  /* ------------------------------------------------------------- AAPS app */

  private aapsOf(subId: string): MockAaps {
    this.db.aaps ??= {};
    const slot = this.slots().find((x) => x.subscription.id === subId);
    return (this.db.aaps[subId] ??= seedAaps(subId, slot?.instance?.subdomain ?? 'osoba', this.hasLoop(subId), Date.now()));
  }

  private aapsAll(): MockAaps[] {
    return this.slots().filter((x) => x.instance).map((x) => this.aapsOf(x.subscription.id));
  }

  /**
   * The backend's region gate over every /v1/me/aaps* route: 403 `feature_not_in_region` when the region of the named person does not offer `aaps_build`
   * (`instance.regionFeatures`; absent = offered). Without a person the account passes when one of its people is in a region that offers it; a
   * subscription that is not on the account decides nothing (the method answers 404 as before). Without a customer session the method's own check answers.
   */
  private aapsRegionGate(subscriptionId?: string): void {
    if (this.db.session?.role !== 'customer') return;
    const people = this.slots().filter((x) => x.instance && x.subscription.status !== 'deleted');
    const decides = subscriptionId ? people.filter((x) => x.subscription.id === subscriptionId) : people;
    if (decides.length > 0 && decides.every((x) => x.instance!.regionFeatures?.aaps_build === false)) {
      fail('feature_not_in_region', 403, 'This feature is not available in the region where the data of this person is stored', { feature: 'aaps_build' });
    }
  }

  /** like the backend: a resource of another person (subscription) of the same account is a 404 with the code of the resource, same as a missing one */
  private aapsBuild(id: string, subscriptionId: string): { a: MockAaps; index: number; subId: string } {
    const subId = this.slotOf(subscriptionId).subscription.id;
    const a = this.aapsOf(subId);
    const index = a.builds.findIndex((b) => b.id === id);
    if (index < 0) fail('aaps_build_not_found', 404, 'No such build');
    return { a, index, subId };
  }

  private aapsKey(id: string, subscriptionId: string): { a: MockAaps; index: number } {
    const a = this.aapsOf(this.slotOf(subscriptionId).subscription.id);
    const index = a.keys.findIndex((k) => k.id === id);
    if (index < 0) fail('aaps_key_not_found', 404, 'No such key');
    return { a, index };
  }

  async getAaps(subscriptionId: string, o?: CallOptions): Promise<AapsStateDto> {
    await this.gate(o);
    this.aapsRegionGate(subscriptionId);
    const slot = this.slotOf(subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const now = Date.now();
    // the backend sends notify = ['email'] only (openapi lists telegram too)
    const st = structuredClone(stateOf(this.aapsOf(slot.subscription.id), slot.subscription.id, this.aapsAll(), ['email'], now));
    // a queued build waits for the window to open (the backend's ETA is window-aware); inside the window it starts at once
    const w = this.windowOf();
    const next = mockNextWindowStart(w, now);
    if (st.active?.status === 'queued' && st.active.queue && w.enabled && next && !mockWindowOpen(w, now)) st.active.queue.etaStartAt = new Date(next).toISOString();
    return st;
  }

  async getAapsBuilder(o?: CallOptions): Promise<AapsBuilderDto> {
    await this.gate(o);
    this.requireSession();
    this.aapsRegionGate();
    const w = this.windowOf();
    const now = Date.now();
    const off = this.db.aapsBuilderOff === true;
    const all = this.aapsAll().flatMap((a) => a.builds.map((b) => liveBuild(b, now)));
    return {
      window: structuredClone(w),
      next_window_start: mockNextWindowStart(w, now),
      builderEnabled: !off,
      available: !off,
      inWindow: mockWindowOpen(w, now),
      queue: { running: all.filter((b) => b.status === 'building').length, waiting: all.filter((b) => b.status === 'queued').length },
    };
  }

  /** 503 `builder_unavailable` when the builder is off (creating a key or a build) */
  private requireBuilder(): void {
    if (this.db.aapsBuilderOff) fail('builder_unavailable', 503, 'The APK builder is switched off or not ready');
  }

  async refreshAapsVersions(): Promise<AapsVersionsDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    this.aapsRegionGate();
    const now = Date.now();
    const wait = (this.db.aapsRefreshedAt ?? 0) + AAPS_REFRESH_MIN_MS - now;
    if (wait > 0) fail('refresh_throttled', 429, 'The version list was refreshed a moment ago', { retryAfterSeconds: Math.ceil(wait / 1000) });
    this.db.aapsRefreshedAt = now;
    this.persist(this.db);
    return structuredClone(versionsDto(now, now, this.db.aapsNoBuilderImage === true));
  }

  private windowOf(): AapsBuildWindowDto {
    return (this.db.aapsWindow ??= structuredClone(DEFAULT_BUILD_WINDOW));
  }

  /** admin session with 2FA; a customer gets 403 `aaps_window_forbidden` (an admin without TOTP: 403 `admin_2fa_required`, like every /v1/admin/*) */
  private requireWindowAdmin(): void {
    const s = this.sessionOrExpire();
    if (s.role !== 'admin') fail('aaps_window_forbidden', 403, 'Only an administrator can change the build window');
    if (s.otp !== true) fail('admin_2fa_required', 403, 'Admin session with 2FA required');
  }

  async getAapsBuildWindow(o?: CallOptions): Promise<AapsBuildWindowAdminDto> {
    await this.gate(o);
    this.requireWindowAdmin();
    return adminWindowDto(this.windowOf(), Date.now());
  }

  async updateAapsBuildWindow(body: AapsBuildWindowDto): Promise<AapsBuildWindowAdminDto> {
    await this.gate();
    this.requireWindowAdmin();
    const e = validateWindow(body);
    if (typeof body.enabled !== 'boolean' || Object.keys(e).length) {
      const errors: FieldProblem[] = Object.entries(e).map(([field, code]) => ({ field, code }));
      if (typeof body.enabled !== 'boolean') errors.push({ field: 'enabled', code: 'invalid' });
      throw new ApiError(makeProblem('aaps_window_invalid', 422, 'The build window is not valid', { detail: 'One or more fields are invalid.', errors }));
    }
    // a build that is already running is never interrupted: the window is checked only when a build starts (nothing else to do in the mock)
    this.db.aapsWindow = { enabled: body.enabled, start: body.start, end: body.end, timezone: body.timezone, days: [...body.days].sort((a, b) => a - b) };
    this.persist(this.db);
    return adminWindowDto(this.db.aapsWindow, Date.now());
  }

  async getAapsVersions(o?: CallOptions): Promise<AapsVersionsDto> {
    await this.gate(o);
    this.aapsRegionGate();
    return structuredClone(versionsDto(Date.now(), this.db.aapsRefreshedAt, this.db.aapsNoBuilderImage === true));
  }

  async listAapsBuilds(subscriptionId: string, o?: CallOptions): Promise<AapsBuildDto[]> {
    await this.gate(o);
    this.aapsRegionGate(subscriptionId);
    const slot = this.slotOf(subscriptionId);
    return structuredClone(listBuilds(this.aapsOf(slot.subscription.id), Date.now()));
  }

  async getAapsBuild(id: string, subscriptionId: string, o?: CallOptions): Promise<AapsBuildDto> {
    await this.gate(o);
    this.aapsRegionGate(subscriptionId);
    const { a, index } = this.aapsBuild(id, subscriptionId);
    return structuredClone(listBuilds({ ...a, builds: [a.builds[index]!] }, Date.now())[0]!);
  }

  /** POST /v1/me/aaps/builds (201): Idempotency-Key required – the same key + body replays the stored build, another body is a 422 */
  async createAapsBuild(body: AapsBuildRequest, key: string): Promise<AapsBuildDto> {
    this.aapsRegionGate(body.subscriptionId); // before the idempotency record, like the backend's hook before the handler
    return this.idem(key, 'aaps-build', body, () => this.createAapsBuildNow(body));
  }

  private createAapsBuildNow(body: AapsBuildRequest): AapsBuildDto {
    const slot = this.slotOf(body.subscriptionId);
    if (!slot.instance) fail('instance_not_found', 404, 'No Nightscout instance for this subscription');
    const id = slot.subscription.id;
    const a = this.aapsOf(id);
    const now = Date.now();
    if (body.variant === 'client' && this.db.aapsClientOff) invalid([{ field: 'variant', code: 'invalid', message: 'The client-only variant is not available yet' }]);
    this.requireBuilder();
    if (!a.eligible) fail('aaps_not_eligible', 409, 'AAPS needs a pump or a loop in the person settings');
    // like the backend: a tag that is not on the list of allowed versions is a 400 (not a 422 field error)
    const offered = versionsDto(now, this.db.aapsRefreshedAt, this.db.aapsNoBuilderImage === true).versions;
    const row = offered.find((v) => v.version === body.version);
    if (!row) fail('version_not_allowed', 400, 'This version is not on the list of allowed versions');
    if (row.builderAvailable === false) {
      throw new ApiError({
        type: 'https://glucarehub.com/problems/aaps-version-unavailable',
        title: 'Conflict',
        status: 409,
        detail: `Dla wersji AAPS ${body.version} nie ma obrazu buildera. Zlecenie nie zostało dodane do kolejki.`,
      });
    }
    const st = stateOf(a, id, this.aapsAll(), [], now);
    if (st.active) fail('aaps_build_active', 409, 'A build for this person is already queued or running');
    if (st.limits.buildsToday >= st.limits.buildsPerDay) fail('aaps_limit_reached', 409, 'The daily build limit of the account is used up', { limit: st.limits.buildsPerDay, resetsAt: st.limits.resetsAt });
    const errors: FieldProblem[] = [];
    if (!a.keys.some((k) => k.id === body.keyId)) errors.push({ field: 'keyId', code: 'invalid', message: 'Unknown key' });
    if (body.consents?.version !== AAPS_CONSENT_VERSION || body.consents.accepted?.length !== 3 || !body.consents.accepted.every((x) => x === true)) errors.push({ field: 'consents', code: 'required', message: 'All three consents are required' });
    const phoneOk = body.android === '12+' || body.android === 'unknown'
      ? AAPS_VERSIONS.some((v) => v.version === body.version && v.minAndroid >= 12)
      : ({ '11': '3.3.2.1', '9-10': '3.2.0.4', '8': '2.8.2.1', '7': '2.6.2' } as Record<string, string>)[body.android] === body.version;
    if (!phoneOk) errors.push({ field: 'android', code: 'invalid', message: 'This AAPS version does not install on the selected Android' });
    if (errors.length) invalid(errors);
    const b = newBuild(a, { subscriptionId: id, version: body.version, variant: body.variant, keyId: body.keyId }, now);
    a.builds.unshift(b);
    this.persist(this.db);
    return structuredClone(listBuilds({ ...a, builds: [b] }, now)[0]!);
  }

  async cancelAapsBuild(id: string, subscriptionId: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(subscriptionId);
    const { a, index } = this.aapsBuild(id, subscriptionId);
    const b = liveBuild(a.builds[index]!, Date.now());
    if (b.status !== 'queued' && b.status !== 'building' && b.status !== 'waiting_resources') fail('transition_not_allowed', 409, 'Only a queued or running build can be canceled');
    a.builds[index] = { ...b, plan: undefined, status: 'canceled', queue: null, etaFinishAt: null, finishedAt: new Date().toISOString() };
    this.persist(this.db);
  }

  async aapsDownload(id: string, subscriptionId: string): Promise<AapsDownloadDto> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(subscriptionId);
    const { a, index } = this.aapsBuild(id, subscriptionId);
    const b = liveBuild(a.builds[index]!, Date.now());
    if (b.status !== 'done' || !b.file || b.fileDeleted || Date.parse(b.file.expiresAt) < Date.now()) fail('aaps_build_not_found', 404, 'The file is not available any more');
    return this.issueDownload('apk', b.file.fileName);
  }

  async createAapsKey(body: { subscriptionId: string; name: string; password: string }): Promise<AapsKeyDto> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(body.subscriptionId);
    const slot = this.slotOf(body.subscriptionId);
    this.requireBuilder();
    const errors: FieldProblem[] = [];
    if (!body.name.trim() || body.name.trim().length > 60) errors.push({ field: 'name', code: 'invalid', message: '1–60 characters' });
    if (body.password.length < 8) errors.push({ field: 'password', code: 'too_short', message: 'At least 8 characters' });
    if (errors.length) invalid(errors);
    if (this.aapsOf(slot.subscription.id).keys.length >= AAPS_KEYS_MAX) fail('aaps_key_limit_reached', 409, 'Too many signing keys for this person', { limit: AAPS_KEYS_MAX });
    const k = newKey(body.name.trim(), 'generated', Date.now());
    this.aapsOf(slot.subscription.id).keys.unshift(k);
    this.persist(this.db);
    return structuredClone(k);
  }

  async uploadAapsKey(body: { subscriptionId: string; name: string; password: string; file: File }): Promise<AapsKeyDto> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(body.subscriptionId);
    const slot = this.slotOf(body.subscriptionId);
    this.requireBuilder();
    if (body.file.size > 256 * 1024) fail('payload_too_large', 413, 'The file exceeds 256 KiB');
    if (!/\.(jks|keystore)$/i.test(body.file.name)) fail('aaps_key_invalid', 422, 'Not a Java keystore (.jks)');
    if (!body.password) invalid([{ field: 'password', code: 'required', message: 'The keystore password is required' }]);
    if (this.aapsOf(slot.subscription.id).keys.length >= AAPS_KEYS_MAX) fail('aaps_key_limit_reached', 409, 'Too many signing keys for this person', { limit: AAPS_KEYS_MAX });
    const k = newKey(body.name.trim() || body.file.name.replace(/\.[^.]+$/, ''), 'uploaded', Date.now());
    this.aapsOf(slot.subscription.id).keys.unshift(k);
    this.persist(this.db);
    return structuredClone(k);
  }

  private downloads = new Map<string, { expiresAt: number; used: boolean; fileName: string }>();

  private issueDownload(what: string, fileName: string): AapsDownloadDto {
    const dto = downloadDto(Date.now(), what);
    this.downloads.set(dto.url.split('/').pop()!, { expiresAt: Date.parse(dto.expiresAt), used: false, fileName });
    return dto;
  }

  /**
   * GET /v1/aaps/downloads/{token} (public, no session; the browser opens it, the APK is streamed). One use, ~10 min:
   * an unknown, used or expired token is 404 `download_expired`. Mock only – the UI never calls it (it would use the token up).
   */
  async redeemAapsDownload(token: string): Promise<{ fileName: string }> {
    await this.gate();
    const d = this.downloads.get(token);
    if (!d || d.used || d.expiresAt <= Date.now()) fail('download_expired', 404, 'This download link is invalid, expired or already used');
    d.used = true;
    return { fileName: d.fileName };
  }

  async aapsKeyBackup(id: string, subscriptionId: string, password?: string): Promise<AapsDownloadDto> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(subscriptionId);
    this.aapsKey(id, subscriptionId);
    if (this.db.aapsBackupRequirePassword && !password) invalid([{ field: 'password', code: 'required', message: 'The key password is required for the backup' }]);
    return this.issueDownload('key', 'aaps-key-backup.p12');
  }

  async deleteAapsKey(id: string, subscriptionId: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(subscriptionId);
    const { a, index } = this.aapsKey(id, subscriptionId);
    const k = a.keys[index]!;
    if (a.builds.some((b) => b.keyId === k.id && (b.status === 'queued' || b.status === 'building'))) fail('aaps_key_in_use', 409, 'The key is used by a queued or running build');
    a.keys.splice(index, 1);
    this.persist(this.db);
  }

  async deleteAapsFile(buildId: string, subscriptionId: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(subscriptionId);
    const { a, index } = this.aapsBuild(buildId, subscriptionId);
    a.builds[index] = { ...a.builds[index]!, fileDeleted: true };
    this.persist(this.db);
  }

  async deleteAllAapsFiles(subscriptionId: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.aapsRegionGate(subscriptionId);
    const slot = this.slotOf(subscriptionId);
    const a = this.aapsOf(slot.subscription.id);
    a.builds = a.builds.map((b) => (b.status === 'done' ? { ...b, fileDeleted: true } : b));
    this.persist(this.db);
  }

  /** demo control: the "state preview" bar */
  aapsDemo(subscriptionId: string, stage: AapsDemoStage): void {
    const slot = this.slots().find((x) => x.subscription.id === subscriptionId);
    if (!slot) return;
    this.db.aaps ??= {};
    this.db.aaps[subscriptionId] = demoAaps(this.aapsOf(subscriptionId), stage, subscriptionId, slot.instance?.subdomain ?? 'osoba', Date.now());
    this.persist(this.db);
  }

  async exportReportCsv(q: { subscriptionId?: string; days?: 14 | 30 | 90 }): Promise<string> {
    await this.gate();
    const slot = this.slotOf(q.subscriptionId);
    return buildCsv(slot, this.ownEntries(slot.subscription.id), q.days ?? 14, Date.now());
  }

  /** `change` = false: deleting, no Reports screen needed (owner's decision 9.10.2026) */
  private findQuestion(id: string, change = true): { list: VisitQuestionDto[]; index: number } {
    for (const [sub, list] of Object.entries(this.db.questions ?? {})) {
      const index = list.findIndex((x) => x.id === id);
      if (index < 0) continue;
      const owner = this.subById(sub);
      if (owner && change) screenOf(owner, 'reports');
      return { list, index };
    }
    return fail('question_not_found', 404, 'No such question');
  }

  /** like the backend: the questions alone (open first, at most 50), also without `screen_reports` – read-only, without the rest of the report */
  async listVisitQuestions(subscriptionId?: string, o?: CallOptions): Promise<VisitQuestionsDto> {
    await this.gate(o);
    const slot = this.slotOf(subscriptionId);
    const items = [...(this.db.questions?.[slot.subscription.id] ?? [])].sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt.localeCompare(b.createdAt));
    return structuredClone({ subscriptionId: slot.subscription.id, items: items.slice(0, 50) });
  }

  async addVisitQuestion(text: string, subscriptionId?: string): Promise<VisitQuestionDto> {
    await this.gate();
    this.csrfCheck();
    const slot = this.slotOf(subscriptionId);
    screenOf(slot.subscription, 'reports');
    const t = text.trim();
    if (!t || t.length > 200) invalid([{ field: 'text', code: t ? 'too_big' : 'too_small' }]);
    this.db.questions ??= {};
    const list = (this.db.questions[slot.subscription.id] ??= []);
    if (list.filter((x) => !x.done).length >= 30) fail('too_many_questions', 409, 'At most 30 open questions per person');
    const q: VisitQuestionDto = { id: crypto.randomUUID(), text: t, done: false, createdAt: new Date().toISOString() };
    list.push(q);
    this.persist(this.db);
    return structuredClone(q);
  }

  async setVisitQuestionDone(id: string, done: boolean): Promise<VisitQuestionDto> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { list, index } = this.findQuestion(id);
    list[index] = { ...list[index]!, done };
    this.persist(this.db);
    return structuredClone(list[index]!);
  }

  async deleteVisitQuestion(id: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.requireSession();
    const { list, index } = this.findQuestion(id, false);
    list.splice(index, 1);
    this.persist(this.db);
  }

  /* ------------------------------------------- MOCK-ONLY (brak w backendzie) */

  async requestExport(key: string, backupId?: string): Promise<ExportDto> {
    return this.idem(key, 'export', { backupId: backupId ?? null }, () => {
      this.requireSession();
      if (!this.db.instance) fail('not_found', 404, 'Instance not found');
      const id = nextId(this.db, 'exp');
      const now = Date.now();
      const rec = { id, status: 'queued' as const, downloadUrl: null, expiresAt: null, createdAt: new Date(now).toISOString(), readyAt: now + 900 };
      this.db.exports[id] = rec;
      this.db.counters.exports += 1;
      return { id, status: rec.status, downloadUrl: null, expiresAt: null, createdAt: rec.createdAt } satisfies ExportDto;
    });
  }

  async getExport(id: string, o?: CallOptions): Promise<ExportDto> {
    await this.gate(o);
    this.requireSession();
    const rec = this.db.exports[id];
    if (!rec) fail('not_found', 404, 'Export not found');
    if (rec.status === 'queued' && Date.now() >= rec.readyAt) {
      rec.status = 'ready';
      const payload = { exportedAt: new Date().toISOString(), note: 'mock export', instance: this.db.instance?.subdomain ?? null, entries: [] };
      rec.downloadUrl = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(payload, null, 2))}`;
      rec.expiresAt = addDaysIso(7);
      this.persist(this.db);
    }
    const { readyAt: _r, ...dto } = rec;
    return structuredClone(dto);
  }

  async listInvoices(o?: CallOptions): Promise<InvoiceDto[]> {
    await this.gate(o);
    this.requireSession();
    return structuredClone(this.db.invoices);
  }

  async changePlan(req: ChangePlanRequest, key: string): Promise<ChangePlanResultDto> {
    return this.idem(key, 'change-plan', req, () => {
      const sub = this.sub();
      if (sub.suspensionReason === 'admin') suspendedByAdmin();
      const plan = this.orderable(req.planId, req.interval, req.currency);
      if (plan.priceMinor === 0) fail('validation_error', 422, 'Cannot switch to the trial plan');
      if (sub.plan.priceMinor === 0) {
        // trial → paid needs a payment: one redirect to (mock) Stripe Checkout
        const method = req.method ?? 'card';
        const payment = this.startCheckout('upgrade', method, plan, this.billingModeFor(method, plan));
        return { subscription: structuredClone(sub), payment };
      }
      sub.plan = subscriptionPlan(plan);
      sub.entitlements = entitlementsOf(plan);
      return { subscription: structuredClone(sub), payment: null };
    });
  }

  async changeApiSecret(secret: string, key: string): Promise<void> {
    await this.idem(key, 'secret', { len: secret.length }, () => {
      this.requireSession();
      if (!this.db.instance) fail('not_found', 404, 'Instance not found');
      if (secret.length < 12 || secret.length > 64) invalid([{ field: 'apiSecret', code: 'too_small' }]);
      return true;
    });
  }

  /** recurring subscriptions: "pay / update card" → Stripe session (mock of a customer-portal / setup session) */
  async updatePaymentMethod(key: string, subscriptionId?: string): Promise<RenewResponseDto> {
    return this.idem(key, 'pm-update', { subscriptionId: subscriptionId ?? null }, () => {
      const sub = this.sub(subscriptionId);
      if (sub.suspensionReason === 'admin') suspendedByAdmin();
      if (sub.billingMode !== 'recurring') fail('not_recurring', 409, 'This subscription is paid by hand: use renew');
      const plan = this.lookup(sub.plan.id, sub.plan.interval, sub.plan.currency);
      if (!plan) fail('plan_not_found', 404, 'Unknown plan');
      if (plan.priceMinor === 0) fail('free_plan', 409, 'A free plan has no payment method – choose a paid plan');
      this.db.counters.renewals += 1;
      return { subscriptionId: sub.id, payment: this.startCheckout('renewal', 'card', plan, 'recurring') };
    });
  }

  /* ---------------------------------------------------------------- admin */

  async getAdminMetrics(o?: CallOptions): Promise<AdminMetricsDto> {
    await this.gate(o);
    this.requireAdmin();
    const rows = this.db.adminCustomers;
    return {
      mrrMinorEur: rows.reduce((a, r) => a + (r.mrrMinorEur ?? 0), 0),
      customers: rows.length,
      inTrial: rows.filter((r) => r.plan === 'trial').length,
      pastDue: rows.filter((r) => r.accountStatus === 'past_due').length,
      suspended: rows.filter((r) => r.accountStatus === 'suspended').length,
      capacity: { ...this.db.capacity, waitlist: this.db.capacity.waitlist + this.db.waitlist.length },
    };
  }

  /** the people the console shows as "Access granted" (a grant on their subscription) */
  private grantedSubs(): ReadonlySet<string> {
    return new Set(this.console().grants.map((g) => g.subscriptionId));
  }

  async listAdminCustomerPage(q: AdminCustomersQuery, o?: CallOptions): Promise<AdminCustomersPageDto> {
    await this.gate(o);
    this.requireAdmin();
    return customerPage(this.db.adminCustomers, q, this.grantedSubs());
  }

  async listAdminCustomers(q: AdminCustomersQuery, o?: CallOptions): Promise<AdminCustomerDto[]> {
    await this.gate(o);
    this.requireAdmin();
    return customerPage(this.db.adminCustomers, { ...q, offset: 0, limit: Number.MAX_SAFE_INTEGER }, this.grantedSubs()).items;
  }

  /**
   * POST /admin/payments/{id}/mark-refunded. 404 payment_not_found; 409 payment_not_received_on_admin_suspended for a payment that was not received on an
   * admin-suspended account; idempotent: a repeat returns the SAME timestamp with alreadyMarked=true and writes no second audit entry.
   */
  async markPaymentRefunded(paymentId: string): Promise<MarkRefundedResultDto> {
    await this.gate();
    this.csrfCheck();
    this.requireAdmin();
    const rec = this.db.payments[paymentId];
    if (!rec) fail('payment_not_found', 404, 'Payment not found');
    if (!rec.receivedOnAdminSuspended) fail('payment_not_received_on_admin_suspended', 409, 'The payment was not received on an account suspended by an admin');
    const already = rec.refundHandledAt !== null;
    if (!already) {
      rec.refundHandledAt = new Date().toISOString();
      this.db.counters.refundAudits += 1;
      for (const row of this.db.adminCustomers) {
        if (!row.unrefundedPayments.some((p) => p.id === paymentId)) continue;
        row.unrefundedPayments = row.unrefundedPayments.filter((p) => p.id !== paymentId);
        row.paidWhileAdminSuspended = row.unrefundedPayments.length > 0;
      }
      this.db.events.unshift({ id: nextId(this.db, 'evt'), type: 'payment.refund_marked', subject: rec.subscriptionId, occurredAt: rec.refundHandledAt });
      this.persist(this.db);
    }
    return { id: paymentId, refundHandledAt: rec.refundHandledAt ?? new Date().toISOString(), alreadyMarked: already };
  }

  private setCustomer(id: string, to: 'active' | 'suspended', byAdmin: boolean): void {
    this.requireAdmin();
    const row = this.db.adminCustomers.find((r) => r.id === id);
    if (!row) fail('not_found', 404, 'Subscription not found');
    if (to === 'active' && byAdmin && !row.suspendedByAdmin) fail('not_suspended_by_admin', 409, 'Subscription is not suspended by an admin');
    if (!canTransition(row.accountStatus, to)) fail('transition_not_allowed', 409, `Cannot go from ${row.accountStatus} to ${to}`);
    row.accountStatus = to;
    row.suspendedByAdmin = to === 'suspended';
    row.instanceState = to === 'suspended' ? 'stopped' : 'online';
    this.db.events.unshift({
      id: nextId(this.db, 'evt'),
      type: to === 'suspended' ? 'admin.subscription.suspended' : 'admin.subscription.unsuspended',
      subject: row.subdomain,
      occurredAt: new Date().toISOString(),
    });
    // the demo customer is also the signed-in one in some scenarios – keep both views consistent
    const sub = this.db.subscription;
    if (sub && sub.id === id) {
      sub.status = to;
      sub.suspensionReason = to === 'suspended' ? 'admin' : null;
      sub.suspendedAt = to === 'suspended' ? new Date().toISOString() : null;
      sub.dataRetainedUntil = to === 'suspended' ? addDaysIso(SUSPENSION_RETENTION_DAYS) : null; // backend: 60 days suspended + 14 days grace
      if (this.db.instance) this.db.instance.state = to === 'suspended' ? 'stopped' : 'online';
    }
    this.persist(this.db);
  }

  /** the reason of a suspension or a resumption, as the backend validates it: 3–500 characters after trimming (422 validation_error, field `reason`, otherwise) */
  private adminReason(reason: unknown): void {
    const t = typeof reason === 'string' ? reason.trim() : '';
    if (t.length < 3 || t.length > 500) invalid([{ field: 'reason', code: t.length < 3 ? 'too_small' : 'too_big', message: 'The reason must have 3 to 500 characters' }]);
  }

  async suspendCustomer(subscriptionId: string, reason: string): Promise<AdminSuspendResultDto> {
    await this.gate();
    this.csrfCheck();
    this.adminReason(reason);
    this.setCustomer(subscriptionId, 'suspended', true);
    return { id: subscriptionId, status: 'suspended', deleteAfter: addDaysIso(SUSPENSION_RETENTION_DAYS) };
  }

  async resumeCustomer(subscriptionId: string, byAdmin: boolean, reason: string): Promise<void> {
    await this.gate();
    this.csrfCheck();
    this.adminReason(reason);
    this.setCustomer(subscriptionId, 'active', byAdmin);
  }

  /** GET /v1/admin/clients/{id}/impact: the people of the whole account and the dates the actions of the drawer will set */
  async getAdminClientImpact(subscriptionId: string, o?: CallOptions): Promise<AdminClientImpactDto> {
    await this.gate(o);
    this.requireAdmin();
    return impactOf(this.db.adminCustomers, this.adminRow(subscriptionId), this.grantedSubs(), Date.now());
  }

  /** POST /v1/admin/clients/{id}/delete-person: ONE person of the account goes, the rest stays (the customer's own removal path: 72 h window) */
  async deleteCustomerPerson(subscriptionId: string, confirmEmail: string): Promise<AdminPersonDeletionDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const c = this.adminRow(subscriptionId);
    if (confirmEmail.trim().toLowerCase() !== c.email.toLowerCase()) fail('confirm_mismatch', 422, 'The e-mail does not match the account');
    this.db.adminCustomers = this.db.adminCustomers.filter((r) => r.id !== c.id);
    this.persist(this.db);
    const peopleLeft = this.db.adminCustomers.filter((r) => r.email.toLowerCase() === c.email.toLowerCase()).length;
    return { subscriptionId: c.id, accountId: `acc-${c.id}`, deleteAfter: new Date(Date.now() + MOCK_REMOVAL_WINDOW_HOURS * 3_600_000).toISOString(), peopleLeft };
  }

  /** POST /v1/admin/clients/{id}/delete-account: every row of the account (the same e-mail) leaves the console */
  async deleteCustomerAccount(subscriptionId: string, confirmEmail: string): Promise<AdminAccountDeletionDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const c = this.adminRow(subscriptionId);
    if (confirmEmail.trim().toLowerCase() !== c.email.toLowerCase()) fail('confirm_mismatch', 422, 'The e-mail does not match the account');
    const people = this.db.adminCustomers.filter((r) => r.email === c.email).length;
    this.db.adminCustomers = this.db.adminCustomers.filter((r) => r.email !== c.email);
    this.persist(this.db);
    return { accountId: `acc-${c.id}`, result: 'scheduled', deleteAfter: new Date().toISOString(), people };
  }

  /* ---------------------------------------------------- admin console */

  private console(): SeededConsole {
    const c: MockConsole = (this.db.adminConsole ??= seedConsole(this.db.adminCustomers, Date.now()));
    // a console saved before the billing events were kept in it gets them now
    const webhooks = (c.webhooks ??= webhooksOf(this.db.adminCustomers, Date.now()));
    const reviews = (c.reviews ??= webhookReviewsOf(this.db.adminCustomers, webhooks));
    return Object.assign(c, { webhooks, reviews });
  }

  private adminRow(subscriptionId: string): AdminCustomerDto {
    const c = this.db.adminCustomers.find((r) => r.id === subscriptionId);
    if (!c) fail('subscription_not_found', 404, 'No such subscription');
    return c;
  }

  private adminCapacity() {
    return { ...this.db.capacity, waitlist: this.db.capacity.waitlist + this.db.waitlist.length };
  }

  private adminLog(text: string, target: string): void {
    this.console().logs.unshift({ id: `l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString(), who: 'admin', text, target });
  }

  async listAdminInstances(o?: CallOptions): Promise<AdminInstancesDto> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(instancesOf(this.db.adminCustomers, this.adminCapacity()));
  }

  /** the billing events of the mock, newest first, with what the admin did to them in this session (approve / reject / retry take them out of manual_review and failed) */
  private webhookRows(): AdminWebhookDto[] {
    const done = new Map<string, string>();
    for (const l of [...this.console().logs].reverse()) if (l.text.startsWith('webhook:')) done.set(l.target, l.text.slice('webhook:'.length));
    const base = this.console().webhooks ?? webhooksOf(this.db.adminCustomers, Date.now());
    return [...base]
      .sort((a, b) => b.id - a.id)
      .map((w) => {
        const d = done.get(String(w.id));
        if (!d) return w;
        return d === 'reject' ? { ...w, status: 'rejected', resolution: 'rejected' } : { ...w, status: 'processed', lastError: null, resolution: d === 'approve' ? 'approved' : w.resolution };
      });
  }

  /** the preview: the 50 latest events of any status (what waits for a human is read by status) */
  async listAdminWebhooks(o?: CallOptions): Promise<AdminWebhookDto[]> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(this.webhookRows().slice(0, 50));
  }

  async listAdminWebhooksByStatus(q: { status: AdminWebhookQueueStatus; limit?: number; offset?: number }, o?: CallOptions): Promise<AdminWebhookPageDto> {
    await this.gate(o);
    this.requireAdmin();
    const all = this.webhookRows().filter((w) => w.status === q.status);
    const offset = q.offset ?? 0;
    return structuredClone({ items: all.slice(offset, offset + (q.limit ?? 50)), total: all.length });
  }

  /** GET /v1/admin/webhooks/{id}/review: the customer, the amount received and the amounts expected, and why the event waits */
  async getAdminWebhookReview(id: number, o?: CallOptions): Promise<AdminWebhookReviewDto> {
    await this.gate(o);
    this.requireAdmin();
    const w = this.console().webhooks.find((x) => x.id === id);
    if (!w) fail('webhook_event_not_found', 404, 'No such event');
    const r = this.console().reviews[id];
    return structuredClone({ id, type: w.type, receivedAt: w.receivedAt, customer: null, received: null, expected: [], ...r, status: w.status, reason: w.lastError });
  }

  /**
   * POST /v1/admin/webhooks/{id}/resolve: reject closes the event; approve applies it, except the events no approval can settle (a dispute, a refund that failed):
   * those answer 200 with status `manual_review` and `resolution: null` and stay on the list, like the backend. 409 not_in_review when it is no longer waiting.
   */
  async resolveAdminWebhook(id: number, resolution: 'approve' | 'reject', reason: string): Promise<AdminWebhookResolutionDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    this.adminReason(reason);
    const w = this.console().webhooks.find((x) => x.id === id);
    if (!w) fail('webhook_event_not_found', 404, 'No such event');
    if (w.status !== 'manual_review') fail('not_in_review', 409, 'Event is not awaiting manual review');
    if (resolution === 'approve' && approvalLeavesWaiting(w.type)) return { id, status: w.status, resolution: null, lastError: w.lastError };
    const settled: 'approved' | 'rejected' = resolution === 'approve' ? 'approved' : 'rejected';
    w.status = resolution === 'approve' ? 'processed' : 'rejected';
    w.resolution = settled;
    w.processedAt = new Date().toISOString();
    if (resolution === 'approve') w.lastError = null;
    this.console().logs.unshift({ id: `l_wh_${id}`, at: new Date().toISOString(), who: 'admin', text: `webhook:${resolution}`, target: String(id) });
    this.persist(this.db);
    return { id, status: w.status, resolution: settled, lastError: w.lastError };
  }

  /** POST /admin/webhooks/{id}/retry: owner of the panel only; 404 webhook_event_not_found; 409 not_failed (also for a repeat); the event ends processed */
  async retryAdminWebhook(id: number): Promise<AdminWebhookRetryDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    if ((this.db.adminStaffRole ?? 'owner') !== 'owner') fail('forbidden', 403, 'Only the owner of the panel can process a failed event again');
    const ev = this.webhookRows().find((w) => w.id === id);
    if (!ev) fail('webhook_event_not_found', 404, 'No such event');
    if (ev.status !== 'failed') fail('not_failed', 409, 'Only an event that failed can be processed again');
    this.console().logs.unshift({ id: `l_wh_${id}`, at: new Date().toISOString(), who: 'admin', text: 'webhook:retry', target: String(id) });
    this.persist(this.db);
    return { id, status: 'processed' };
  }

  /** POST /admin/subscriptions/{id}/retry-provisioning: only a failed set-up (409 transition_not_allowed otherwise); the customer goes back to "being created" */
  async retryAdminProvisioning(subscriptionId: string): Promise<void> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const row = this.adminRow(subscriptionId);
    if (!row.provisioningFailed) fail('transition_not_allowed', 409, 'Only failed provisioning can be retried');
    row.provisioningFailed = false;
    row.accountStatus = 'pending';
    row.instanceState = 'provisioning';
    this.db.events.unshift({ id: nextId(this.db, 'evt'), type: 'admin.subscription.provisioning_retried', subject: row.subdomain, occurredAt: new Date().toISOString() });
    this.persist(this.db);
  }

  /** GET /admin/attention: the same sources as the server (events to review, failed events, failed set-ups, failed provider orders, containers that could not be restored) */
  async getAdminAttention(o?: CallOptions): Promise<AdminAttentionDto> {
    await this.gate(o);
    this.requireAdmin();
    const events = this.webhookRows();
    const sources = [
      { key: 'manualReview', count: events.filter((w) => w.status === 'manual_review').length },
      { key: 'failedWebhooks', count: events.filter((w) => w.status === 'failed').length },
      { key: 'failedProvisioning', count: this.db.adminCustomers.filter((c) => c.provisioningFailed).length },
      { key: 'failedCancellations', count: this.console().failedCancellations ?? 0 },
      // the demo has no person whose container failed to come back (PR-17)
      { key: 'reconcileFailed', count: 0 },
    ];
    return { total: sources.reduce((a, s) => a + s.count, 0), sources };
  }

  async getAdminServers(o?: CallOptions): Promise<AdminServersDto> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(serversOf(instancesOf(this.db.adminCustomers, this.adminCapacity()).items, false));
  }

  async getAdminRegions(o?: CallOptions): Promise<AdminRegionsDto> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(regionsOf(this.db.adminCustomers, instancesOf(this.db.adminCustomers, this.adminCapacity()).items));
  }

  async getAdminActivity(o?: CallOptions): Promise<AdminActivityDto> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(activityOf(this.db.adminCustomers, Date.now()));
  }

  async listAdminGrants(o?: CallOptions): Promise<AdminGrantDto[]> {
    await this.gate(o);
    this.requireAdmin();
    // like the backend: a grant that has ended is not listed (it stays stored: grace counts from its end)
    const now = Date.now();
    return structuredClone(this.console().grants.filter((g) => g.until === null || Date.parse(g.until) > now));
  }

  /** backend `lockForGrant`: no grant for an unpaid order or for a card subscription at the payment provider (409, nothing saved) */
  private assertGrantable(c: AdminCustomerDto): void {
    if (c.accountStatus === 'pending') fail('grant_not_allowed', 409, 'Access cannot be granted from pending_payment');
    if (c.billingMode === 'recurring') fail('grant_recurring_not_supported', 409, 'A grant does not pause automatic payments at the payment provider');
  }

  /** backend `restoreForGrant`: an unpaid or suspended client is active again (PAYMENT_SUCCEEDED, or ADMIN_RESUME when an admin suspended it) */
  private restoreForGrant(c: AdminCustomerDto): void {
    if (c.accountStatus !== 'past_due' && c.accountStatus !== 'suspended') return;
    c.accountStatus = 'active';
    c.suspendedByAdmin = false;
    c.instanceState = 'online';
  }

  async createAdminGrant(body: AdminGrantRequest): Promise<AdminGrantDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const c = this.adminRow(body.subscriptionId);
    const errors: FieldProblem[] = [];
    if (body.plan !== 'hosting' && body.plan !== 'plus') errors.push({ field: 'plan', code: 'invalid', message: 'hosting | plus' });
    if (body.instanceIds !== null && !body.instanceIds.length) errors.push({ field: 'instanceIds', code: 'required', message: 'Pick at least one person' });
    if (errors.length) invalid(errors);
    this.assertGrantable(c);
    this.restoreForGrant(c);
    const c2 = this.console();
    c2.grants = c2.grants.filter((g) => g.subscriptionId !== c.id);
    const g = grantFrom(body, c, Date.now(), 'Krzysztof M.');
    c2.grants.unshift(g);
    this.adminLog(`Przyznano dostęp ${body.plan === 'plus' ? 'Plus' : 'Hosting'}`, c.email);
    this.persist(this.db);
    return structuredClone(g);
  }

  async extendAdminGrant(id: string, months: number): Promise<AdminGrantDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const g = this.console().grants.find((x) => x.id === id);
    if (!g) fail('grant_not_found', 404, 'No such grant');
    // like granting: the same 409s and the same restore; a grant that has ended counts from now
    const c = this.adminRow(g.subscriptionId);
    this.assertGrantable(c);
    this.restoreForGrant(c);
    if (g.until) g.until = new Date(Math.max(Date.parse(g.until), Date.now()) + months * 30 * 86_400_000).toISOString();
    this.adminLog(`Przedłużono dostęp o ${months} mies.`, g.email);
    this.persist(this.db);
    return structuredClone(g);
  }

  async revokeAdminGrant(id: string): Promise<void> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const c2 = this.console();
    const g = c2.grants.find((x) => x.id === id);
    if (!g) fail('grant_not_found', 404, 'No such grant');
    c2.grants = c2.grants.filter((x) => x.id !== id);
    this.adminLog('Odebrano dostęp specjalny', g.email);
    this.persist(this.db);
  }

  async getAdminRevenue(o?: CallOptions): Promise<AdminRevenueDto> {
    await this.gate(o);
    this.requireAdmin();
    const now = Date.now();
    return structuredClone(revenueOf(this.db.adminCustomers, paymentsOf(this.db.adminCustomers, now), now));
  }

  async listAdminPayments(o?: CallOptions): Promise<AdminPaymentDto[]> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(paymentsOf(this.db.adminCustomers, Date.now()).slice(0, 12));
  }

  async getAdminBuilds(o?: CallOptions): Promise<AdminBuildsDto> {
    await this.gate(o);
    this.requireAdmin();
    const dto = buildsOf(this.db.adminCustomers, Date.now());
    // Backend: runner.state is `off` only when AAPS_BUILDER_ENABLED is false and nothing is building.
    // The mock scenario has no in-flight build, so the flag alone is `off` (the plans screen reads this).
    if (this.db.aapsBuilderOff) dto.runner = { name: dto.runner.name, state: 'off', current: null };
    return structuredClone(dto);
  }

  async getAdminBuild(id: string, o?: CallOptions): Promise<AdminBuildDetailDto> {
    await this.gate(o);
    this.requireAdmin();
    const r = buildsOf(this.db.adminCustomers, Date.now()).recent.find((x) => x.id === id);
    if (!r) fail('aaps_build_not_found', 404, 'Build not found');
    const t = (m: number) => new Date(Date.parse(r.at) + m * 60_000).toISOString();
    const failed = r.status === 'error';
    return {
      id: r.id, at: r.at, subdomain: r.subdomain, email: r.email, version: r.version, status: r.status, stage: failed ? 'compile' : 'done', attempts: 1,
      sourceCommit: 'a1b2c3d', startedAt: t(1), finishedAt: r.durationMin != null ? t(1 + r.durationMin) : null,
      error: failed ? { ...(r.error ?? { code: 'aaps_build_failed', message: 'The build failed on our build server', ref: 'E-7F3A21' }), detail: 'host exit 1' } : null,
      logs: [
        { at: t(1), text: 'Fetching AAPS source', level: 'info' },
        { at: t(3), text: 'Compiling (gradle assembleFullRelease)', level: 'info' },
        ...(failed ? [{ at: t(19), text: 'Build failed: The build failed on our build server', level: 'error' }] : [{ at: t(18), text: 'Signing the APK with your key', level: 'info' }]),
      ],
      hostTail: failed ? [
        '> Task :app:mergeFullReleaseResources',
        '> Task :app:compileFullReleaseKotlin',
        'e: file:///work/app/src/main/kotlin/app/aaps/MainApp.kt:42:5 Unresolved reference: foo',
        '> Task :app:compileFullReleaseKotlin FAILED',
        'FAILURE: Build failed with an exception.',
        '* What went wrong:',
        "Execution failed for task ':app:compileFullReleaseKotlin'.",
        '> Compilation error. See log for more details',
        'BUILD FAILED in 17m 42s',
      ] : [],
    };
  }

  async getAdminRateLimits(o?: CallOptions): Promise<AdminRateLimitsDto> {
    await this.gate(o);
    this.requireAdmin();
    // demo: a handful of rejected reads from one busy session; the real API counts 429s per route over the last hour
    return { windowMinutes: 60, items: [{ method: 'GET', route: '/v1/me/glucose', count: 7 }, { method: 'POST', route: '/v1/auth/login', count: 3 }] };
  }

  async listAdminLogs(who: AdminLogWho | 'all', o?: CallOptions): Promise<AdminLogDto[]> {
    await this.gate(o);
    this.requireAdmin();
    const all = this.console().logs.filter((l) => !l.text.startsWith('webhook:'));
    return structuredClone(who === 'all' ? all : all.filter((l) => l.who === who));
  }

  private currentLimits() {
    const stored = this.db.adminLimits;
    return limitsState(stored?.values, stored?.version ?? 1);
  }

  private seatsExtra() {
    return { memoryBudget: this.db.seatMemoryBudget === undefined ? MOCK_SEAT_MEMORY_BUDGET : this.db.seatMemoryBudget, frozen: this.db.seatsFrozen ?? false, version: this.db.seatsVersion ?? 0 };
  }

  private settingsNow(): AdminSettingsDto {
    return settingsOf(this.adminCapacity(), this.db.seatMax, this.currentLimits(), this.db.adminStaffRole ?? 'owner', this.seatsExtra());
  }

  async getAdminSettings(o?: CallOptions): Promise<AdminSettingsDto> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(this.settingsNow());
  }

  async updateAdminSeats(total: number, version?: number): Promise<AdminSettingsDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    // same as the backend adminUpdateSeats: owner only; 0..bound (it may exceed the node memory budget and be below the taken seats);
    // 422 validation_failed errors[{ field: 'total', code: 'min' | 'max' | 'type' }]; a stale `version` is 409 stale_version
    if ((this.db.adminStaffRole ?? 'owner') !== 'owner') fail('forbidden', 403, 'Only an administrator can change these settings');
    const bound = this.db.seatMax ?? MOCK_SEAT_HARDWARE;
    if (!Number.isInteger(total) || total < 0 || total > bound) {
      const code = !Number.isInteger(total) ? 'type' : total < 0 ? 'min' : 'max';
      fail('validation_failed', 422, 'Seat limit is out of range', {
        errors: [{ field: 'total', code, message: code === 'type' ? 'Must be an integer' : code === 'min' ? 'Must be at least 0' : `Must be at most ${bound}` }],
      });
    }
    const current = this.db.seatsVersion ?? 0;
    if (version !== undefined && version !== current) fail('stale_version', 409, 'The seat limit was updated in another session', { version: current });
    this.db.capacity.total = total;
    this.db.seatsVersion = current + 1;
    this.adminLog(`Limit miejsc w becie: ${total}`, '');
    this.persist(this.db);
    return structuredClone(this.settingsNow());
  }

  async updateAdminLimits(body: AdminLimitsUpdate): Promise<AdminLimitsUpdateResult> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    if ((this.db.adminStaffRole ?? 'owner') !== 'owner') fail('forbidden', 403, 'Only the owner can change limits');
    const current = this.currentLimits();
    if (!Number.isInteger(body.version) || body.version !== current.version) {
      fail('stale_version', 409, 'Limits were changed', { version: current.version });
    }
    const { version: _version, ...patch } = body;
    const invalid = limitWriteErrors(patch);
    if (invalid) fail('validation_failed', 422, 'Limit is out of range', invalid);
    const values = limitValues(mergeLimits(current, patch));
    const next = limitsState(values, current.version + 1);
    this.db.adminLimits = { values, version: next.version };
    this.adminLog('Limity instancji zapisane', '');
    this.persist(this.db);
    return { value: structuredClone(values), version: next.version };
  }

  async previewAdminLimits(body: AdminLimitsPreviewRequest, o?: CallOptions): Promise<AdminLimitsPreviewDto> {
    await this.gate(o);
    this.requireAdmin();
    this.csrfCheck();
    if ((this.db.adminStaffRole ?? 'owner') !== 'owner') fail('forbidden', 403, 'Only an administrator can change these limits');
    const errors: FieldProblem[] = [];
    if (body.accounts !== undefined) {
      const err = accountFieldError(body.accounts);
      if (err) errors.push(err);
    }
    if (body.seats !== undefined) {
      const err = seatsFieldError(body.seats);
      if (err) errors.push(err);
    }
    const invalid = body.limits ? limitWriteErrors(body.limits) : null;
    if (invalid) errors.push(...invalid.errors);
    if (errors.length) {
      fail('validation_failed', 422, 'Limit value is out of range', {
        errors,
        ...(invalid?.bounds && Object.keys(invalid.bounds).length ? { bounds: invalid.bounds } : {}),
      });
    }
    const saved = this.currentLimits();
    const probe: LimitsProbe = this.db.limitsProbe ?? 'measured';
    const budgetInstances = this.db.seatMemoryBudget === undefined ? MOCK_SEAT_MEMORY_BUDGET : this.db.seatMemoryBudget;
    return previewAdminLimits({
      saved,
      requested: body.limits,
      accounts: body.accounts,
      activeAccounts: countActiveAccounts(this.db.adminCustomers),
      probe,
      memory: {
        seats: body.seats ?? (this.db.seatsFrozen ? 0 : this.db.capacity.total),
        instancesNow: this.db.capacity.taken,
        perInstanceMb: MOCK_INSTANCE_MEM_MB,
        budgetMb: (budgetInstances ?? 0) * MOCK_INSTANCE_MEM_MB,
      },
    });
  }

  async getAdminPlans(o?: CallOptions): Promise<{ items: AdminPlanDto[] }> {
    await this.gate(o);
    this.requireAdmin();
    return { items: this.catalog().map((p) => this.adminView(p)) };
  }

  private adminView(p: CatalogPlan): AdminPlanDto {
    const prices: AdminPlanDto['prices'] = {};
    const yearlyHint: AdminPlanDto['yearlyHintMinor'] = {};
    for (const currency of ['EUR', 'PLN', 'USD'] as const) {
      for (const interval of ['month', 'year'] as const) {
        const c = p.prices[interval]?.[currency];
        if (!c) continue;
        (prices[interval] ??= {})[currency] = { priceMinor: c.priceMinor, stripePriceId: c.stripePriceId ?? null, editedAt: c.editedAt ?? null, legacyId: c.legacyId };
      }
      const month = p.prices.month?.[currency]?.priceMinor;
      yearlyHint[currency] = month && month > 0 ? yearlyHintMinor(month) : null;
    }
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      tier: p.tier,
      active: p.active,
      recommended: p.recommended,
      sortOrder: p.sortOrder,
      intervals: [...p.intervals],
      planVersion: p.planVersion,
      trialDays: p.tier === 'trial' ? p.trialDays : null,
      features: p.features.map((f) => ({ ...f })),
      prices,
      yearlyHintMinor: yearlyHint,
      subscribers: p.subscribers,
      editedAt: p.editedAt,
      minPriceMinor: p.tier === 'trial' ? 0 : null,
    };
  }

  async updateAdminPlan(id: string, body: AdminPlanUpdate): Promise<AdminPlanDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const plans = this.catalog();
    const p = plans.find((x) => x.id === id);
    if (!p) return fail('plan_not_found', 404, 'Unknown plan');
    if (body.prices && p.tier === 'plus' && body.prices.some((c) => c.interval === 'month')) {
      fail('plus_yearly_only', 422, 'Plus has no monthly price');
    }
    const errors: FieldProblem[] = [];
    if (body.trialDays !== undefined && p.tier !== 'trial') errors.push({ field: 'trialDays', code: 'not_trial', message: 'Only the trial plan has a length in days' });
    if (body.prices && p.tier === 'trial') errors.push({ field: 'prices', code: 'trial_plan', message: 'The trial plan stays free' });
    if (body.prices && p.tier !== 'trial') {
      for (const cell of body.prices) {
        if (cell.priceMinor > 0 && cell.priceMinor < MIN_CHARGE[cell.currency]) {
          errors.push({ field: 'prices', code: 'too_small', message: `At least ${MIN_CHARGE[cell.currency]} (provider minimum) for ${cell.currency}` });
        }
      }
    }
    if (body.features) {
      const known = new Set(FEATURE_CATALOG.map((f) => f.key));
      for (const key of body.features) if (!known.has(key)) errors.push({ field: 'features', code: 'unknown_feature', message: key });
    }
    if (errors.length) invalid(errors);
    const now = new Date().toISOString();
    // backend adminUpdatePlan: the version moves only with a price, the trial length or the feature set
    let versionBump = false;
    if (body.name !== undefined) p.name = body.name.trim();
    if (body.description !== undefined) p.description = body.description.trim();
    if (body.active !== undefined) p.active = body.active;
    if (body.recommended !== undefined) p.recommended = body.recommended;
    if (body.trialDays !== undefined && body.trialDays !== p.trialDays) {
      p.trialDays = body.trialDays;
      versionBump = true;
    }
    if (body.prices && p.tier !== 'trial') {
      for (const cell of body.prices) {
        const row = (p.prices[cell.interval] ??= {});
        const prev = row[cell.currency];
        const same = prev?.priceMinor === cell.priceMinor;
        if (!same) versionBump = true;
        row[cell.currency] = { priceMinor: cell.priceMinor, legacyId: prev?.legacyId ?? null, purchasable: prev?.purchasable ?? true, stripePriceId: same ? prev?.stripePriceId ?? null : null, editedAt: now };
      }
      const intervals = new Set(p.intervals);
      for (const cell of body.prices) if (cell.priceMinor > 0) intervals.add(cell.interval);
      p.intervals = [...intervals];
    }
    if (body.features) {
      const before = p.features.map((f) => f.key).sort().join(',');
      this.applyFeatureSet(p, body.features, body.featureRemoval ?? 'retain');
      p.features = body.features.map((key) => FEATURE_CATALOG.find((f) => f.key === key)!);
      if (before !== [...body.features].sort().join(',')) versionBump = true;
    }
    if (versionBump) p.planVersion += 1;
    p.editedAt = now;
    this.adminLog(`Cennik: ${p.name}`, id);
    this.persist(this.db);
    return this.adminView(p);
  }

  async previewAdminPlanFeatures(id: string, body: { features: string[]; featureRemoval?: 'retain' | 'end_of_period' }): Promise<FeaturePreviewDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const p = this.catalog().find((x) => x.id === id);
    if (!p) return fail('plan_not_found', 404, 'Unknown plan');
    const known = new Set(FEATURE_CATALOG.map((f) => f.key));
    const errors: FieldProblem[] = [];
    for (const key of body.features) if (!known.has(key)) errors.push({ field: 'features', code: 'unknown_feature', message: key });
    if (errors.length) invalid(errors);
    const before = p.features.map((f) => f.key).sort().join(',');
    const after = [...body.features].sort().join(',');
    return { affectedCustomers: before === after ? 0 : p.subscribers };
  }

  /**
   * Backend applyFeatureSet for the account's own subscriptions on this plan: an added key becomes `plan` (an active grant stays a grant),
   * a removed `plan` key becomes `retained` (retain) or stays `plan` until the paid period ends (end_of_period; the mock never ends it).
   */
  private applyFeatureSet(p: CatalogPlan, nextKeys: string[], removal: 'retain' | 'end_of_period'): void {
    const current = new Set(p.features.map((f) => f.key));
    const next = new Set(nextKeys);
    const added = [...next].filter((k) => !current.has(k));
    const removed = [...current].filter((k) => !next.has(k));
    for (const { subscription: s } of this.slots()) {
      if (s.plan.tier !== p.tier || s.status === 'deleted') continue;
      const ents = (s.entitlements ??= []);
      for (const key of added) {
        const row = ents.find((e) => e.key === key);
        if (row?.source === 'grant' || row?.source === 'plan') continue;
        if (row) row.source = 'plan';
        else ents.push({ key, source: 'plan' });
      }
      for (const key of removed) {
        const row = ents.find((e) => e.key === key);
        if (row?.source === 'plan' && removal === 'retain') row.source = 'retained';
      }
      ents.sort((a, b) => a.key.localeCompare(b.key));
    }
  }

  /* ------------------------------------------------------- admin: host backups (the QNAP script's manifest) */

  private hostBackups(): HostBackupPanelDto {
    if (this.db.hostBackups === null) fail('backup_not_configured', 503, 'Host backup panel is not configured');
    if (!this.db.hostBackups) {
      const day = 86_400_000;
      const at = (d: number) => { const t = new Date(Date.now() - d * day); t.setUTCHours(1, 30, 0, 0); return t.toISOString(); };
      const hex = (n: number) => Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(n * 7 + i * 13) % 16]).join('');
      const both = [{ name: 'external_disk' as const, status: 'ok' as const, error: null }, { name: 'offsite' as const, status: 'ok' as const, error: null }];
      const backups = [0, 1, 2, 3, 4, 5, 6, 13, 20].map((d, i) => ({
        id: hex(i + 1).slice(0, 8), created_at: at(d), kind: (d >= 13 ? 'weekly' : 'daily') as 'weekly' | 'daily', size_bytes: 180_000_000 + i * 3_100_000, sha256: hex(i + 1),
        status: (i === 4 ? 'partial' : 'ok') as 'partial' | 'ok', error: i === 4 ? 'offsite: upload timed out' : null,
        targets: i === 4 ? [both[0]!, { name: 'offsite' as const, status: 'error' as const, error: 'upload timed out' }] : both,
      }));
      // the six elements in the order of the contract (HostBackupPanel.components); `detail` of config is what the backup script writes when all is well
      const part = (code: HostBackupPanelDto['components'][number]['code'], last: string, detail: string | null = null) => ({ code, status: 'ok' as const, last_ok_utc: last, detail });
      this.db.hostBackups = {
        configured: true, updated_at: backups[0]!.created_at, stale: false,
        // the last conclusive restore drill: it read from the off-device copy and took 14 min (the new fields of HostBackupRestoreTest)
        last_restore_test: {
          at: at(2), ok: true, detail: 'ok', outcome: 'ok', failure_class: null, duration_s: 840, snapshot: hex(1).slice(0, 8), instance_ref: '1f2e3d4c',
          source: 'offsite', password_source: 'separate', started_utc: new Date(Date.parse(at(2)) - 840_000).toISOString(), finished_utc: at(2),
          last_attempt: { finished_utc: at(2), outcome: 'ok', failure_class: null },
        },
        backups, pending_requests: [],
        last_run: { kind: 'daily', started_utc: at(0), finished_utc: new Date(Date.parse(at(0)) + 6 * 60_000).toISOString(), status: 'ok', error: null },
        last_request: null, storage: { external_disk: 'ok', offsite: 'ok' },
        components: [
          part('postgres', at(0)), part('mongo', at(0)), part('config', at(0), 'config, vault i katalog stosu w snapshotcie'),
          part('local_disk', at(0)), part('offsite', at(0)), part('restore_test', at(2)),
        ],
        disasterRecovery: { ready: true, missing: [] },
        offsite: {
          kind: 'rclone', label: 'Google Drive', snapshots: backups.length, last_attempt_utc: at(0), last_duration_s: 190,
          quota_used_bytes: 4_400_000_000, quota_total_bytes: 16_106_127_360, quota_trashed_bytes: 120_000_000, repo_bytes: 310_000_000, failure_class: null, retention: 'ok',
        },
        alerts: [],
      };
    }
    return this.db.hostBackups;
  }

  async getHostBackups(o?: CallOptions): Promise<HostBackupPanelDto> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(this.hostBackups());
  }

  async runHostBackup(): Promise<{ requested_at: string }> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const m = this.hostBackups();
    const pending = m.pending_requests.find((p) => p.type === 'run_now');
    if (pending) return { requested_at: pending.requested_at };
    if (m.last_run?.status === 'running') fail('backup_run_too_soon', 429, 'A backup run is already in progress', { retryAfterSeconds: 300 });
    const requested_at = new Date().toISOString();
    m.pending_requests.unshift({ type: 'run_now', backup_id: null, requested_at });
    this.persist(this.db);
    return { requested_at };
  }

  async deleteHostBackup(id: string): Promise<{ requested_at: string }> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const m = this.hostBackups();
    const b = m.backups.find((x) => x.id === id);
    if (!b) fail('backup_not_found', 404, 'Backup not found');
    const pending = m.pending_requests.find((p) => p.type === 'delete' && p.backup_id === id);
    if (pending) return { requested_at: pending.requested_at };
    const keeps = (x: typeof b) => x.status === 'ok' || (x.status === 'partial' && x.targets.some((t) => t.status === 'ok'));
    const kept = m.backups.filter((x) => keeps(x) && !m.pending_requests.some((p) => p.type === 'delete' && p.backup_id === x.id));
    if (keeps(b) && kept.length <= 1) fail('last_ok_backup', 409, 'Refusing to delete the only successful backup');
    const requested_at = new Date().toISOString();
    m.pending_requests.push({ type: 'delete', backup_id: id, requested_at });
    this.persist(this.db);
    return { requested_at };
  }

  async getPromoCodes(o?: CallOptions): Promise<{ items: PromoCodeDto[] }> {
    await this.gate(o);
    this.requireAdmin();
    return { items: structuredClone(this.db.promoCodes ?? []) };
  }

  async createPromoCode(body: PromoCodeCreate): Promise<PromoCodeDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const code = body.code.trim().toUpperCase();
    const errors: FieldProblem[] = [];
    if (!/^[A-Z0-9_-]{3,32}$/.test(code)) errors.push({ field: 'code', code: 'invalid_string', message: '3–32: A–Z 0–9 _ -' });
    if ((body.percentOff === undefined) === (body.amountOffMinor === undefined)) errors.push({ field: 'percentOff', code: 'custom', message: 'Give either percentOff or amountOffMinor' });
    if (body.percentOff !== undefined && (body.percentOff < 1 || body.percentOff > 90)) errors.push({ field: 'percentOff', code: 'too_big', message: '1–90' });
    if (body.amountOffMinor !== undefined && !body.currency) errors.push({ field: 'currency', code: 'custom', message: 'A fixed discount needs a currency' });
    if (body.validUntil && Date.parse(body.validUntil) <= Date.now()) errors.push({ field: 'validUntil', code: 'past', message: 'The end date is in the past' });
    if (errors.length) invalid(errors);
    const list = (this.db.promoCodes ??= []);
    if (list.some((x) => x.code === code)) fail('promo_exists', 409, 'A code with this name already exists');
    const row: PromoCodeDto = {
      code, percentOff: body.percentOff ?? null, amountOffMinor: body.amountOffMinor ?? null, currency: body.amountOffMinor !== undefined ? body.currency ?? null : null,
      planIds: body.planIds?.length ? body.planIds : null, maxRedemptions: body.maxRedemptions ?? null, redemptions: 0, validUntil: body.validUntil ?? null, active: true, note: body.note?.trim() || null, createdAt: new Date().toISOString(),
    };
    list.unshift(row);
    this.adminLog(`Kod promocyjny: ${code}`, code);
    this.persist(this.db);
    return structuredClone(row);
  }

  async updatePromoCode(code: string, body: { active: boolean }): Promise<PromoCodeDto> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const row = (this.db.promoCodes ?? []).find((x) => x.code === code.toUpperCase());
    if (!row) return fail('promo_not_found', 404, 'No such code');
    row.active = body.active;
    this.persist(this.db);
    return structuredClone(row);
  }

  async getAdminClient(subscriptionId: string, o?: CallOptions): Promise<AdminClientDto> {
    await this.gate(o);
    this.requireAdmin();
    const c = this.adminRow(subscriptionId);
    const now = Date.now();
    return structuredClone(clientOf(c, instancesOf(this.db.adminCustomers, this.adminCapacity()).items, paymentsOf(this.db.adminCustomers, now), this.console().notes[c.id] ?? '', now));
  }

  async setAdminNote(subscriptionId: string, note: string): Promise<void> {
    await this.gate();
    this.requireAdmin();
    this.csrfCheck();
    const c = this.adminRow(subscriptionId);
    this.console().notes[c.id] = note.slice(0, 2000);
    this.persist(this.db);
  }

  async listAdminEvents(o?: CallOptions): Promise<AdminEventDto[]> {
    await this.gate(o);
    this.requireAdmin();
    return structuredClone(this.db.events.slice(0, 8));
  }

  /* ------------------------------------------- mock "Stripe Checkout" page */

  /** The customer pays / declines / abandons; returns the URL Stripe would send the browser to. */
  completeCheckout(id: string, outcome: 'approve' | 'decline' | 'cancel'): string {
    const cs = this.db.checkouts[id];
    if (!cs) return '/';
    const back = cs.kind === 'initial' ? '/order/4' : '/dashboard';
    if (cs.status !== 'open') return outcome === 'approve' ? this.successUrl(cs) : back;
    if (outcome === 'approve') {
      cs.status = 'paid';
      cs.confirmAt = this.db.flags.confirmHold ? null : Date.now() + this.db.flags.confirmMs;
      this.persist(this.db);
      return this.successUrl(cs);
    }
    cs.status = outcome === 'decline' ? 'failed' : 'canceled';
    this.persist(this.db);
    // Stripe's cancel_url = CHECKOUT_CANCEL_URL_TEMPLATE → /payment/return?ctx=…&canceled=1 (a declined card stays on Stripe's page; the mock goes back)
    return outcome === 'cancel' ? this.returnUrl(cs, '&canceled=1') : back;
  }

  private successUrl(cs: CheckoutRec): string {
    return this.returnUrl(cs, `&session_id=${encodeURIComponent(cs.id)}`);
  }

  private returnUrl(cs: CheckoutRec, tail: string): string {
    return `/payment/return?ctx=${cs.kind === 'initial' ? 'order' : cs.kind === 'upgrade' ? 'upgrade' : 'renewal'}${tail}`;
  }
}

export { makeBackups };
