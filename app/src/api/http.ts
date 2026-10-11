import { config } from '@/config';
import { emitSessionExpired } from '@/lib/sessionEvents';
import { ApiError, isSessionLost, makeProblem, networkProblem, notInBackend, problemFromResponse, sleep as pause } from './problem';
import { parseSystemVersion } from './systemVersion';
import type { CallOptions, GlucoApi } from './ports';
import type {
  AdminActivityDto,
  AdminBuildsDto,
  AdminAccountDeletionDto, AdminClientDto, AdminClientImpactDto, AdminPersonDeletionDto, AdminSuspendResultDto, AdminWebhookResolutionDto, AdminWebhookReviewDto,
  AdminGrantDto,
  AdminGrantRequest,
  AdminInstanceDto,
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
  AdminWebhookRetryDto,
  AapsBuildDto,
  AapsBuildWindowAdminDto,
  AapsBuilderDto,
  AapsDownloadDto,
  AapsKeyDto,
  AapsStateDto,
  AapsVersionsDto,
  AdminCustomerDto,
  AdminLoginRequest,
  MarkRefundedResultDto,
  PaymentCapabilitiesDto,
  PaymentMethodInfoDto,
  UnrefundedPaymentDto,
  AdminCustomersPageDto,
  AdminCustomersQuery,
  AdminStatusFilter,
  BackupsDto,
  CheckoutResponseDto,
  CountryHintDto,
  CountryResultDto,
  ExportDto,
  MeDto,
  PlansCatalogDto,
  RenewResponseDto,
  SessionInfoDto,
  SessionTokenDto,
  VerifyEmailResultDto,
  StatusDto,
  SubdomainCheckDto,
  RemoveInstanceResultDto,
  SubscriptionDto,
  WaitlistResultDto,
  GlucoseItemDto,
  AdminPlanDto,
  FeaturePreviewDto,
  AlertPersonDto,
  AlertRecipientDto,
  AlertActResult,
  AlertChannelConfirmResult,
  AlertsDto,
  ModesDto,
  GearDto,
  PromoCodeDto,
  SchoolCardDto,
  HostBackupPanelDto,
  AdminBuildDetailDto,
  ShareCreatedDto,
  SharedViewDto,
  ShareLinkDto,
  ShareListDto,
  ShiftsDto,
  TeacherViewDto,
  OnboardingDto,
  PushSubscriptionInput,
  PushSubscriptionsDto,
  AppDeviceStatusDto,
  AppDevicesDto,
  AppPairingCodeDto,

  IceCardDto,
  IcePublicCardDto,
  PromoQuoteDto,
  GearListDto,
  InstancePrefsDto,
  DataSourceDto,
  MealCardsDto,
  DataSourcesDto,
  UploaderConfigDto,
  TherapyDto,
  JournalDto,
  JournalEntryDto,
  MedicationDto,
  MedsIntakeItemDto,
  MedsReadingItemDto,
  MedsViewDto,
  PaymentDto,
  ReportDto,
  UpgradeResponseDto,
  VisitQuestionDto,
  VisitQuestionsDto,
} from './types';

export interface HttpOptions {
  fetchImpl?: typeof fetch;
  /** injectable for tests: the pause before the single retry of a GET answered with 429 (ends early when the request is aborted) */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** CSRF double-submit: name of the (JS-readable) cookie and of the request header. Defaults: `gh_csrf` / `X-CSRF-Token` (openapi). */
  csrf?: { cookie: string; header: string };
  /** injectable for tests */
  readCookie?: (name: string) => string | undefined;
  /** only used to drop the Bearer token that earlier versions kept in sessionStorage (the front stores no token any more) */
  storage?: Pick<Storage, 'removeItem'> | undefined;
}

interface RequestInitEx extends CallOptions {
  body?: unknown;
  key?: string | undefined;
  /** return the response text as it is (file downloads) */
  raw?: boolean;
  /** multipart body (file uploads); the browser sets the Content-Type with the boundary */
  form?: FormData;
  /** extra request headers (e.g. X-Share-Pin) */
  headers?: Record<string, string>;
  /** set on the one retry of a GET after 429 */
  retried?: boolean;
  /** how many times this GET was already repeated after a passing outage (gateway 5xx, network error) */
  outageRetries?: number;
}

/** sessionStorage key of the old Bearer-in-JS session – removed on start, never written again */
export const LEGACY_TOKEN_KEY = 'gh-session-token';
const PREFIX = '/v1';
/** endpoints that work without a session: no CSRF token is needed (and none is fetched just for them) */
const PUBLIC_POST = ['/signup', '/auth/login', '/auth/magic-link', '/auth/magic-link/verify', '/auth/verify-email', '/admin/login', '/waitlist', '/alerts/act', '/alerts/confirm', '/alerts/unsubscribe'];
/** a failed sign-in attempt (wrong password / TOTP, dead magic link), a logout or a dead alarm link (401 invalid_token of a signed-in owner) is not "your session expired" */
const NOT_A_SESSION_LOSS = ['/auth/login', '/auth/magic-link/verify', '/admin/login', '/auth/logout', '/alerts/act', '/alerts/confirm', '/alerts/unsubscribe'];
const AUTHENTICATED_PATH = /^\/(me|admin)(\/|$|\?)/;

function defaultReadCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  for (const part of document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

function safeStorage(): HttpOptions['storage'] {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** the transitional Bearer `token` (SESSION_BEARER_ENABLED=true) is dropped on purpose: the httpOnly cookie is the session, JS never keeps a token */
function sessionInfo(s: SessionTokenDto): SessionInfoDto {
  return { tokenType: s.tokenType, expiresAt: s.expiresAt };
}

/**
 * fetch-based adapter for the real backend. Paths and DTO shapes follow backend/openapi.yaml; every path is under /v1.
 *
 * Session = httpOnly cookie `gh_session` (every request goes out with `credentials: 'include'`). CSRF = double submit: `GET /v1/auth/csrf`
 * returns `{csrfToken}` and sets the cookie `gh_csrf`; every POST/PUT/PATCH/DELETE that is not a public sign-in call carries it in `X-CSRF-Token`.
 *  - the token is fetched at start (`initSession`), after every sign-in and lazily before the first mutation if it is missing;
 *  - 403 `csrf_invalid` → refresh the token once and repeat the request ONCE (same Idempotency-Key); a second 403 is returned as an error – no loop;
 *  - 401 on an authenticated call (`invalid_token`, or `unauthorized` while Bearer is still enabled) → "session expired" event + a fresh CSRF token for the next sign-in.
 * Endpoints the backend does not have ("brak w backendzie", see CONTRACT.md) reject with code `not_in_backend` or return null where the UI degrades gracefully.
 */
/** ?subscriptionId= – which of the account's Nightscout instances an /me/* call is about (several instances per account) */
const subQ = (id?: string) => (id ? `?subscriptionId=${encodeURIComponent(id)}` : '');
/** query string from the defined values (subscriptionId, days, kind …) */
const query = (q: Record<string, string | number | undefined>) => {
  const p = Object.entries(q).filter(([, v]) => v !== undefined && v !== '');
  return p.length ? `?${p.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')}` : '';
};

export function createHttpApi(baseUrl: string, opts: HttpOptions = {}): GlucoApi {
  const fetchImpl: typeof fetch = opts.fetchImpl ?? ((...a) => fetch(...a));
  const csrf = opts.csrf ?? { cookie: config.csrfCookie, header: config.csrfHeader };
  const readCookie = opts.readCookie ?? defaultReadCookie;
  const storage = 'storage' in opts ? opts.storage : safeStorage();
  const sleep = opts.sleep ?? pause;

  let csrfToken: string | null = null;
  let csrfInflight: Promise<string> | null = null;
  /** true once this page knows a session exists (signed in here, or an authenticated call succeeded): only then a 401 means "your session expired" (not "you were never signed in") */
  let signedIn = false;

  /** longest pause before the single GET retry after 429 (the server's Retry-After is honoured up to this) */
  const RETRY_AFTER_CAP_MS = 3000;
  /**
   * Pauses before repeating a GET that hit a passing outage: an API restart during a deployment (the edge proxy answers 502 for a few
   * seconds), Cloudflare's 52x while the origin is unreachable, a dropped connection. Without them a screen that loads during those
   * seconds stays on its skeleton until the page is reloaded. Only reads: a write is never repeated on its own.
   */
  const OUTAGE_RETRY_MS = [1500, 4000];
  /** gateway answers, not ours: our own 5xx carry problem+json with a `code` (e.g. 503 backup_not_configured is a state, not an outage) */
  const GATEWAY_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);

  /**
   * one network call. Retries only reads: a GET answered with 429 once after Retry-After, and a GET that met a passing outage (gateway
   * 5xx without our problem body, network error) up to OUTAGE_RETRY_MS.length times. Resolves to the parsed body or throws ApiError (RFC 7807) / network_error
   */
  async function send(method: string, path: string, headers: Record<string, string>, init: RequestInitEx): Promise<{ status: number; body: unknown }> {
    const req: RequestInit = { method, headers, credentials: 'include' };
    if (init.form) req.body = init.form;
    else if (init.body !== undefined) req.body = JSON.stringify(init.body);
    if (init.signal) req.signal = init.signal;
    const attempt = init.outageRetries ?? 0;
    const outageRetry = method === 'GET' && attempt < OUTAGE_RETRY_MS.length
      ? async () => {
          await sleep(OUTAGE_RETRY_MS[attempt]!, init.signal);
          return send(method, path, headers, { ...init, outageRetries: attempt + 1 });
        }
      : null;
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${PREFIX}${path}`, req);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      if (outageRetry) return outageRetry();
      throw new ApiError(networkProblem());
    }
    if (res.status === 204) return { status: 204, body: undefined };
    if (res.status === 429 && method === 'GET' && !init.retried) {
      // a read bumped into the request budget: wait what the server asks (capped) and try exactly once more; a second 429 is an error like any other.
      // A caller that aborts meanwhile gets its AbortError at once, as from fetch, instead of after the pause.
      const secs = Number(res.headers?.get?.('retry-after') ?? '');
      await sleep(Math.min(Number.isFinite(secs) && secs > 0 ? secs * 1000 : 1000, RETRY_AFTER_CAP_MS), init.signal);
      return send(method, path, headers, { ...init, retried: true });
    }
    const text = await res.text();
    // a file download (CSV): the text as it is; errors are problem+json like everywhere else
    const body = init.raw && res.ok ? text : parseBody(text);
    if (outageRetry && GATEWAY_STATUSES.has(res.status) && !(typeof body === 'object' && body !== null && typeof (body as { code?: unknown }).code === 'string')) return outageRetry();
    if (!res.ok) throw new ApiError(problemFromResponse(res.status, body, res.headers?.get?.('x-request-id') ?? null, res.headers?.get?.('retry-after') ?? null));
    return { status: res.status, body };
  }

  /** GET /v1/auth/csrf – concurrent callers share one request; the server reuses a still-valid gh_csrf cookie, so several tabs agree on one token */
  function fetchCsrf(): Promise<string> {
    csrfInflight ??= (async () => {
      try {
        const { body } = await send('GET', '/auth/csrf', { Accept: 'application/json' }, {});
        const t = typeof body === 'object' && body !== null ? (body as { csrfToken?: unknown }).csrfToken : undefined;
        if (typeof t !== 'string' || !t) throw new ApiError(makeProblem('server_error', 502, 'Invalid CSRF response'));
        csrfToken = t;
        return t;
      } finally {
        csrfInflight = null;
      }
    })();
    return csrfInflight;
  }

  /** value for X-CSRF-Token: the readable cookie wins (it is what the browser sends), else the token from the last GET /auth/csrf (cross-origin API) */
  function currentCsrf(): string | null {
    const c = readCookie(csrf.cookie);
    if (c) {
      csrfToken = c;
      return c;
    }
    return csrfToken;
  }

  async function request<T>(method: string, path: string, init: RequestInitEx = {}): Promise<T> {
    const unsafe = method !== 'GET' && method !== 'HEAD';
    const needsCsrf = unsafe && !PUBLIC_POST.includes(path);
    const build = (token: string | null): Record<string, string> => {
      const headers: Record<string, string> = { Accept: 'application/json, application/problem+json', ...init.headers };
      if (init.body !== undefined) headers['Content-Type'] = 'application/json';
      if (init.key) headers['Idempotency-Key'] = init.key;
      if (unsafe && token) headers[csrf.header] = token;
      return headers;
    };
    let token = unsafe ? currentCsrf() : null;
    if (needsCsrf && !token) token = await fetchCsrf();
    try {
      let out: { status: number; body: unknown };
      try {
        out = await send(method, path, build(token), init);
      } catch (e) {
        if (!(needsCsrf && e instanceof ApiError && e.problem.status === 403 && e.problem.code === 'csrf_invalid')) throw e;
        // the token is stale or the cookie is gone: refresh it and repeat the request exactly once (same Idempotency-Key); a second 403 propagates
        token = await fetchCsrf();
        out = await send(method, path, build(token), init);
      }
      if (AUTHENTICATED_PATH.test(path)) signedIn = true;
      return out.body as T;
    } catch (e) {
      if (e instanceof ApiError && isSessionLost(e.problem) && !NOT_A_SESSION_LOSS.includes(path)) {
        // the session is gone (expired / revoked): tell the UI (only if we had one) and have a fresh CSRF token ready for the next sign-in
        csrfToken = null;
        if (signedIn) emitSessionExpired();
        signedIn = false;
        void fetchCsrf().catch(() => undefined);
      }
      throw e;
    }
  }

  /** after every sign-in the CSRF token is (re)fetched: the new session must be able to mutate straight away. Never fails the sign-in itself. */
  const afterSignIn = async (s: SessionTokenDto): Promise<SessionInfoDto> => {
    signedIn = true;
    await fetchCsrf().catch(() => undefined);
    return sessionInfo(s);
  };

  const get = <T>(path: string, o?: CallOptions) => request<T>('GET', path, o ?? {});
  const post = <T>(path: string, body: unknown, key?: string, o?: CallOptions) => {
    const init: RequestInitEx = { body, ...(o ?? {}) };
    if (key) init.key = key;
    return request<T>('POST', path, init);
  };
  const enc = encodeURIComponent;

  interface AdminAccountWire {
    id: string;
    email: string;
    country?: string | null;
    region?: string | null;
    subdomain: string | null;
    peopleInAccount?: number;
    subscription: null | {
      id: string;
      /** the internal state (`failed` = the set-up failed); the console only reads it for that */
      status?: string;
      clientStatus: SubscriptionDto['status'];
      billingMode: 'recurring' | 'manual_renewal';
      planId: string;
      suspendedByAdmin: boolean;
      unrefundedPayments?: UnrefundedPaymentDto[];
      paidWhileAdminSuspended?: boolean;
    };
  }
  interface AdminAccountsPageWire {
    items: AdminAccountWire[];
    total?: number;
    counts?: Partial<Record<AdminStatusFilter, number>>;
    regions?: { total: number; items: { key: string; count: number }[] };
  }
  type AdminInstanceWire = Omit<AdminInstanceDto, 'metrics' | 'subscriptionId' | 'serverId' | 'region' | 'email'> & { subscriptionId?: string | null; serverId?: string | null; region?: string | null; email?: string | null; metrics?: AdminInstanceDto['metrics'] };
  interface AdminInstancesWire { capacity: { total: number; taken?: number; used?: number; waitlist?: number }; total?: number; items: AdminInstanceWire[] }

  /** the most /admin/accounts and /admin/instances give per page; a list read "to the end" stops after MAX_PAGES pages even if the server never says it is done */
  const PAGE_MAX = 200;
  const MAX_PAGES = 100;
  /** the rows of one page of accounts; an account without a subscription is not a client (there is nothing to open for it) */
  const customerRows = (items: AdminAccountWire[]): AdminCustomerDto[] => {
    const rows: AdminCustomerDto[] = [];
    for (const a of items) {
      const s = a.subscription;
      if (!s) continue;
      rows.push({
        id: s.id,
        email: a.email,
        subdomain: a.subdomain ?? '',
        plan: s.planId.startsWith('trial') ? 'trial' : 'standard',
        accountStatus: s.clientStatus,
        suspendedByAdmin: s.suspendedByAdmin,
        billingMode: s.billingMode,
        unrefundedPayments: s.unrefundedPayments ?? [],
        paidWhileAdminSuspended: s.paidWhileAdminSuspended ?? (s.unrefundedPayments?.length ?? 0) > 0,
        provisioningFailed: s.status === 'failed',
        country: a.country ?? null,
        region: a.region ?? null,
        peopleInAccount: a.peopleInAccount ?? 1,
        mrrMinorEur: null,
        instanceState: null,
      });
    }
    return rows;
  };
  /** GET /admin/accounts: the query goes to the server as it is (search, status, region); no status means the clients (`all`) */
  const accountsPath = (q: AdminCustomersQuery, limit: number, offset: number): string => {
    const p = new URLSearchParams();
    p.set('status', q.status ?? 'all');
    const needle = (q.q ?? '').trim().slice(0, 200); // the server takes up to 200 characters; a longer paste is cut, not a 422
    if (needle) p.set('q', needle);
    if (q.region) p.set('region', q.region);
    if (q.subscriptionId) p.set('subscriptionId', q.subscriptionId);
    p.set('limit', String(limit));
    p.set('offset', String(offset));
    return `/admin/accounts?${p.toString()}`;
  };

  return {
    getPlans: (o) => get<PlansCatalogDto>('/plans', o),
    getStatus: (o) => get<StatusDto>('/status', o),
    getSystemVersion: async (o) => parseSystemVersion(await get<unknown>('/version', o)),
    getStatusExtras: () => Promise.resolve(null),
    getPaymentCapabilities: (o) => get<PaymentCapabilitiesDto>('/billing/capabilities', o),
    getPaymentMethods: async (currency, o) =>
      (await get<{ items: PaymentMethodInfoDto[] }>(`/payment-methods${currency ? `?currency=${enc(currency)}` : ''}`, o)).items,
    getCountryHint: (o) => get<CountryHintDto>('/country/hint', o),
    checkSubdomain: (name, o) => get<SubdomainCheckDto>(`/subdomain/${enc(name)}/available`, o),
    joinWaitlist: (req) => post<WaitlistResultDto>('/waitlist', req),

    signup: async (req) => {
      const r = await post<{ accountId: string; emailVerified?: boolean; session: SessionTokenDto }>('/signup', req);
      return { accountId: r.accountId, ...(r.emailVerified !== undefined ? { emailVerified: r.emailVerified } : {}), session: await afterSignIn(r.session) };
    },
    login: async (req) => afterSignIn((await post<{ session: SessionTokenDto }>('/auth/login', req)).session),
    adminLogin: async (req: AdminLoginRequest) => afterSignIn((await post<{ session: SessionTokenDto }>('/admin/login', req)).session),
    requestMagicLink: async (email) => {
      await post('/auth/magic-link', { email });
    },
    verifyMagicLink: async (t) => afterSignIn((await post<{ session: SessionTokenDto }>('/auth/magic-link/verify', { token: t })).session),
    verifyEmail: async (t): Promise<VerifyEmailResultDto> => {
      const r = await post<{ session: SessionTokenDto; passwordReset?: boolean }>('/auth/verify-email', { token: t });
      return { ...(await afterSignIn(r.session)), ...(r.passwordReset !== undefined ? { passwordReset: r.passwordReset } : {}) };
    },
    verifyEmailCode: async (code) => afterSignIn((await post<{ session: SessionTokenDto }>('/auth/verify-email/code', { code })).session),
    resendEmailVerification: async () => {
      await post('/auth/verify-email/resend', {});
    },
    setPassword: async (req) => afterSignIn((await request<{ session: SessionTokenDto }>('PUT', '/me/password', { body: req })).session),
    logout: async () => {
      try {
        // customer AND admin (a 2FA-less admin session too): bumps accounts.token_version → every token of the account is revoked server-side;
        // the response clears gh_session and gh_csrf. With the cookie session this POST needs X-CSRF-Token like any other mutation.
        await post('/auth/logout', undefined);
      } catch (e) {
        // 401 = the session was already dead (expired / revoked elsewhere): the goal of a logout is reached, nothing to report.
        // Only real failures (5xx, network, a second csrf_invalid) are re-thrown.
        if (!(e instanceof ApiError && e.problem.status === 401)) throw e;
      } finally {
        csrfToken = null;
        signedIn = false;
        // gh_csrf was cleared by the server: have a fresh one ready (the next sign-in does not need it, a later mutation would)
        void fetchCsrf().catch(() => undefined);
      }
    },
    initSession: async () => {
      try {
        storage?.removeItem(LEGACY_TOKEN_KEY);
      } catch {
        /* storage unavailable – nothing to clean */
      }
      await fetchCsrf().catch(() => undefined);
    },
    getSession: async (o) => {
      const me = await get<MeDto>('/me', o);
      return { authenticated: true, email: me.email, role: me.role, ...(me.country !== undefined ? { country: me.country } : {}) };
    },

    getMe: (o) => get<MeDto>('/me', o),
    setCountry: (country) => request<CountryResultDto>('PUT', '/me/country', { body: { country } }),
    getSubscription: (o) => get<SubscriptionDto>(`/me/subscription${subQ(o?.subscriptionId)}`, o),
    checkout: (req, key) => post<CheckoutResponseDto>('/checkout', req, key),
    renew: (req, key, subscriptionId) => post<RenewResponseDto>(`/me/renew${subQ(subscriptionId)}`, req, key),
    cancelSubscription: (subscriptionId) => post<SubscriptionDto>(`/me/cancel${subQ(subscriptionId)}`, undefined),
    resumeSubscription: (subscriptionId) => post<SubscriptionDto>(`/me/resume${subQ(subscriptionId)}`, undefined),
    deleteAccount: () => request('DELETE', '/me', { body: { confirm: 'DELETE' } }),
    removeInstance: (subscriptionId, key) => post<RemoveInstanceResultDto>(`/me/instance/remove${subQ(subscriptionId)}`, { confirm: 'DELETE' }, key),
    restartInstance: (key, subscriptionId) => post(`/me/instance/restart${subQ(subscriptionId)}`, undefined, key),
    getBackups: (o) => get<BackupsDto>(`/me/backups${subQ(o?.subscriptionId)}`, o),
    upgrade: (req, key, subscriptionId) => post<UpgradeResponseDto>(`/me/upgrade${subQ(subscriptionId)}`, req, key),
    listPayments: async (o) => (await get<{ items: PaymentDto[] }>('/me/payments', o)).items,
    getGlucose: async (o) => (await get<{ items: GlucoseItemDto[] }>('/me/glucose', o)).items,
    getJournal: (q, o) => get<JournalDto>(`/me/journal${query(q)}`, o),
    createJournalEntry: (input, key, subscriptionId) => post<JournalEntryDto>(`/me/journal${subQ(subscriptionId)}`, input, key),
    updateJournalEntry: (id, patch) => request<JournalEntryDto>('PATCH', `/me/journal/${encodeURIComponent(id)}`, { body: patch }),
    deleteJournalEntry: async (id) => {
      await request('DELETE', `/me/journal/${encodeURIComponent(id)}`);
    },
    getMeds: (q, o) => {
      const p = new URLSearchParams();
      if (q.subscriptionId) p.set('subscriptionId', q.subscriptionId);
      if (q.from) p.set('from', q.from);
      if (q.to) p.set('to', q.to);
      if (q.days) p.set('days', String(q.days));
      if (q.kinds?.length) p.set('kinds', q.kinds.join(','));
      const qs = p.toString();
      return get<MedsViewDto>(`/me/meds${qs ? `?${qs}` : ''}`, o);
    },
    createMedication: (input, key, subscriptionId) => post<MedicationDto>(`/me/meds/medications${subQ(subscriptionId)}`, input, key),
    updateMedication: (id, patch) => request<MedicationDto>('PATCH', `/me/meds/medications/${encodeURIComponent(id)}`, { body: patch }),
    deleteMedication: async (id) => {
      await request('DELETE', `/me/meds/medications/${encodeURIComponent(id)}`);
    },
    createIntake: (input, key) => post<MedsIntakeItemDto>('/me/meds/intakes', input, key),
    updateIntake: (id, patch) => request<MedsIntakeItemDto>('PATCH', `/me/meds/intakes/${encodeURIComponent(id)}`, { body: patch }),
    deleteIntake: async (id) => {
      await request('DELETE', `/me/meds/intakes/${encodeURIComponent(id)}`);
    },
    createReading: (input, key, subscriptionId) => post<MedsReadingItemDto>(`/me/meds/readings${subQ(subscriptionId)}`, input, key),
    updateReading: (id, patch) => request<MedsReadingItemDto>('PATCH', `/me/meds/readings/${encodeURIComponent(id)}`, { body: patch }),
    deleteReading: async (id) => {
      await request('DELETE', `/me/meds/readings/${encodeURIComponent(id)}`);
    },
    exportMedsCsv: async (q) => {
      const body = await request<unknown>('GET', `/me/meds/export.csv${query(q)}`, { raw: true });
      return typeof body === 'string' ? body : '';
    },
    getReport: (q, o) => get<ReportDto>(`/me/reports${query(q)}`, o),
    exportReportCsv: async (q) => {
      const body = await request<unknown>('GET', `/me/reports/export.csv${query(q)}`, { raw: true });
      return typeof body === 'string' ? body : '';
    },
    listMealCards: (q, o) => {
      const p = new URLSearchParams();
      if (q.subscriptionId) p.set('subscriptionId', q.subscriptionId);
      if (q.days) p.set('days', String(q.days));
      const qs = p.toString();
      return get<MealCardsDto>(`/me/meal-cards${qs ? `?${qs}` : ''}`, o);
    },
    listDataSources: (o) => get<DataSourcesDto>('/me/data-sources', o),
    setDataSource: (body, subscriptionId) => request<DataSourceDto>('PUT', `/me/data-source${subQ(subscriptionId)}`, { body }),
    checkDataSource: (subscriptionId) => request<DataSourceDto>('POST', `/me/data-source/check${subQ(subscriptionId)}`, {}),
    getUploaderConfig: (subscriptionId, o) => get<UploaderConfigDto>(`/me/data-source/uploader${subQ(subscriptionId)}`, o),
    listSchool: (o) => get<{ items: SchoolCardDto[] }>('/me/school', o),
    saveSchool: (body, subscriptionId) => request<SchoolCardDto>('PUT', `/me/school${subQ(subscriptionId)}`, { body }),
    createSchoolLink: (subscriptionId) => request<SchoolCardDto>('POST', `/me/school/link${subQ(subscriptionId)}`, {}),
    revokeSchoolLink: (subscriptionId) => request<SchoolCardDto>('DELETE', `/me/school/link${subQ(subscriptionId)}`),
    getTeacherView: (token, o) => get<TeacherViewDto>(`/school/${encodeURIComponent(token)}`, o),
    listIce: (subscriptionId, o) => get<{ items: IceCardDto[] }>(`/me/ice${subQ(subscriptionId)}`, o),
    saveIce: (body, subscriptionId) => request<IceCardDto>('PUT', `/me/ice${subQ(subscriptionId)}`, { body }),
    // the UI collects the owner's consent before it calls this; the server insists on it (`consent: true`)
    createIceLink: (subscriptionId) => request<IceCardDto>('POST', `/me/ice/link${subQ(subscriptionId)}`, { body: { consent: true } }),
    revokeIceLink: (subscriptionId) => request<void>('DELETE', `/me/ice/link${subQ(subscriptionId)}`),
    getIcePublicCard: (token, o) => get<IcePublicCardDto>(`/ice/${encodeURIComponent(token)}`, o),
    getShifts: (o) => get<ShiftsDto>('/me/shifts', o),
    updateShifts: (body) => request<ShiftsDto>('PUT', '/me/shifts', { body }),
    setShiftOverride: (body) => request<ShiftsDto>('PUT', '/me/shifts/override', { body }),
    listShare: (o) => get<ShareListDto>('/me/share', o),
    createShare: (body, subscriptionId) => request<ShareCreatedDto>('POST', `/me/share${subQ(subscriptionId)}`, { body }),
    revokeShare: (id) => request<void>('DELETE', `/me/share/${encodeURIComponent(id)}`),
    unlockShare: (id) => request<ShareLinkDto>('POST', `/me/share/${encodeURIComponent(id)}/unlock`),
    // the PIN travels in a header, never in the URL (access logs, history)
    getSharedView: (token, pin, o) => request<SharedViewDto>('GET', `/share/${encodeURIComponent(token)}`, { ...(o ?? {}), ...(pin ? { headers: { 'X-Share-Pin': pin } } : {}) }),
    checkPromo: (body) => request<PromoQuoteDto>('POST', '/promo/check', { body }),
    getAlerts: (o) => get<AlertsDto>('/me/alerts', o),
    updateAlerts: (body, subscriptionId) => request<AlertPersonDto>('PUT', `/me/alerts${subQ(subscriptionId)}`, { body }),
    sendAlertTest: (subscriptionId) => request<{ id: string; queued: boolean }>('POST', `/me/alerts/test${subQ(subscriptionId)}`, {}),
    createTelegramLink: (recipientId) => request<{ url: string; expiresAt: string }>('POST', '/me/alerts/telegram/link', { body: recipientId ? { recipientId } : {} }),
    addAlertRecipient: (body) => request<AlertRecipientDto>('POST', '/me/alerts/recipients', { body }),
    addAlertChannel: (recipientId, body) => request<AlertRecipientDto>('POST', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/channels`, { body }),
    updateAlertChannel: (recipientId, channelId, body) => request<AlertRecipientDto>('PATCH', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/channels/${encodeURIComponent(channelId)}`, { body }),
    deleteAlertChannel: async (recipientId, channelId) => {
      await request<void>('DELETE', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/channels/${encodeURIComponent(channelId)}`);
    },
    actOnAlert: (body) => request<AlertActResult>('POST', '/alerts/act', { body }),
    verifyAlertChannel: (recipientId, channelId, code) => request<AlertRecipientDto>('POST', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/channels/${encodeURIComponent(channelId)}/verify`, { body: { code } }),
    resendAlertChannelVerification: (recipientId, channelId) => request<AlertRecipientDto>('POST', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/channels/${encodeURIComponent(channelId)}/resend`, {}),
    confirmAlertChannel: (body) => request<AlertChannelConfirmResult>('POST', '/alerts/confirm', { body }),
    unsubscribeAlertChannel: (body) => request<{ ok: true }>('POST', '/alerts/unsubscribe', { body }),
    getModes: (subscriptionId, o) => get<ModesDto>(`/me/modes${subQ(subscriptionId)}`, o),
    createMode: (body, subscriptionId) => request<ModesDto>('POST', `/me/modes${subQ(subscriptionId)}`, { body }),
    updateMode: (id, body, subscriptionId) => request<ModesDto>('PUT', `/me/modes/${encodeURIComponent(id)}${subQ(subscriptionId)}`, { body }),
    deleteMode: (id, subscriptionId) => request<ModesDto>('DELETE', `/me/modes/${encodeURIComponent(id)}${subQ(subscriptionId)}`),
    activateMode: (id, body, subscriptionId) => request<ModesDto>('POST', `/me/modes/${encodeURIComponent(id)}/activate${subQ(subscriptionId)}`, { body }),
    deactivateMode: (subscriptionId) => request<ModesDto>('POST', `/me/modes/deactivate${subQ(subscriptionId)}`, {}),
    updateAlertRecipient: (id, body) => request<AlertRecipientDto>('PATCH', `/me/alerts/recipients/${encodeURIComponent(id)}`, { body }),
    deleteAlertRecipient: async (id) => {
      await request<void>('DELETE', `/me/alerts/recipients/${encodeURIComponent(id)}`);
    },
    getOnboarding: (o) => get<OnboardingDto>('/me/onboarding', o),
    updateOnboarding: (body) => request<OnboardingDto>('PUT', '/me/onboarding', { body }),
    enableNoDataAlarm: () => request<OnboardingDto>('POST', '/me/onboarding/no-data-alarm', {}),
    savePushSubscription: (body: PushSubscriptionInput) => request<PushSubscriptionsDto>('PUT', '/me/push-subscriptions', { body }),
    deletePushSubscription: async (endpoint: string) => { await request<void>('DELETE', '/me/push-subscriptions', { body: { endpoint } }); },
    listAppDevices: (o) => get<AppDevicesDto>('/me/devices', o),
    testAppDevice: (id: string) => request<AppDeviceStatusDto>('POST', `/me/devices/${encodeURIComponent(id)}/test`, {}),
    revokeAppDevice: async (id: string) => { await request<void>('DELETE', `/me/devices/${encodeURIComponent(id)}`); },
    createAppPairing: (recipientId: string) => request<AppPairingCodeDto>('POST', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/app-pairing`, {}),
    cancelAppPairing: async (recipientId: string) => { await request<void>('DELETE', `/me/alerts/recipients/${encodeURIComponent(recipientId)}/app-pairing`); },
    setAlertsAppEdit: (enabled: boolean) => request<{ appEdit: boolean }>('PUT', '/me/alerts/app-edit', { body: { enabled } }),
    setSmsFallback: (minutes: number) => request<{ smsFallbackMin: number }>('PUT', '/me/alerts/sms-fallback', { body: { minutes } }),
    listGear: (o) => get<GearListDto>('/me/gear', o),
    setSupplyItem: (body, subscriptionId) => request<GearDto>('PUT', `/me/gear/item${subQ(subscriptionId)}`, { body }),
    addSupplyDelivery: (body, key, subscriptionId) => post<GearDto>(`/me/gear/delivery${subQ(subscriptionId)}`, body, key),
    setSupplyReminder: (body, subscriptionId) => request<GearDto>('PUT', `/me/gear/reminder${subQ(subscriptionId)}`, { body }),
    getInstancePrefs: (subscriptionId, o) => get<InstancePrefsDto>(`/me/instance/preferences${subQ(subscriptionId)}`, o),
    updateInstancePrefs: (body, subscriptionId) => request<InstancePrefsDto>('PUT', `/me/instance/preferences${subQ(subscriptionId)}`, { body }),
    getTherapy: (q, o) => get<TherapyDto>(`/me/therapy${query(q)}`, o),
    updateTherapyProfile: (body, subscriptionId) => request<TherapyDto>('PUT', `/me/therapy/profile${subQ(subscriptionId)}`, { body }),
    getAaps: (subscriptionId, o) => get<AapsStateDto>(`/me/aaps${subQ(subscriptionId)}`, o),
    getAapsVersions: (o) => get<AapsVersionsDto>('/me/aaps/versions', o),
    listAapsBuilds: (subscriptionId, o) => get<AapsBuildDto[]>(`/me/aaps/builds${subQ(subscriptionId)}`, o),
    getAapsBuild: (id, subscriptionId, o) => get<AapsBuildDto>(`/me/aaps/builds/${encodeURIComponent(id)}${subQ(subscriptionId)}`, o),
    createAapsBuild: (body, key) => request<AapsBuildDto>('POST', '/me/aaps/builds', { body, key }),
    cancelAapsBuild: async (id, subscriptionId) => {
      await request<void>('DELETE', `/me/aaps/builds/${encodeURIComponent(id)}${subQ(subscriptionId)}`);
    },
    aapsDownload: (id, subscriptionId) => request<AapsDownloadDto>('POST', `/me/aaps/builds/${encodeURIComponent(id)}/download${subQ(subscriptionId)}`),
    createAapsKey: (body) => request<AapsKeyDto>('POST', '/me/aaps/keys', { body }),
    uploadAapsKey: ({ subscriptionId, name, password, file }) => {
      const form = new FormData();
      form.append('subscriptionId', subscriptionId);
      form.append('name', name);
      form.append('password', password);
      form.append('file', file, file.name);
      return request<AapsKeyDto>('POST', '/me/aaps/keys/upload', { form });
    },
    aapsKeyBackup: (id, subscriptionId, password) => request<AapsDownloadDto>('POST', `/me/aaps/keys/${encodeURIComponent(id)}/backup${subQ(subscriptionId)}`, password ? { body: { password } } : {}),
    deleteAapsKey: async (id, subscriptionId) => {
      await request<void>('DELETE', `/me/aaps/keys/${encodeURIComponent(id)}${subQ(subscriptionId)}`);
    },
    deleteAapsFile: async (buildId, subscriptionId) => {
      await request<void>('DELETE', `/me/aaps/files/${encodeURIComponent(buildId)}${subQ(subscriptionId)}`);
    },
    refreshAapsVersions: () => request<AapsVersionsDto>('POST', '/me/aaps/versions/refresh'),
    getAapsBuilder: (o) => get<AapsBuilderDto>('/me/aaps/builder', o),
    deleteAllAapsFiles: async (subscriptionId) => {
      await request<void>('DELETE', `/me/aaps/files${subQ(subscriptionId)}`);
    },
    listVisitQuestions: (subscriptionId, o) => get<VisitQuestionsDto>(`/me/visit-questions${subQ(subscriptionId)}`, o),
    addVisitQuestion: (text, subscriptionId) => post<VisitQuestionDto>(`/me/visit-questions${subQ(subscriptionId)}`, { text }),
    setVisitQuestionDone: (id, done) => request<VisitQuestionDto>('PATCH', `/me/visit-questions/${encodeURIComponent(id)}`, { body: { done } }),
    deleteVisitQuestion: async (id) => {
      await request('DELETE', `/me/visit-questions/${encodeURIComponent(id)}`);
    },

    // ---- "brak w backendzie": only metadata from /me/backups is available, no downloadable file
    requestExport: async (): Promise<ExportDto> => {
      const b = await get<BackupsDto>('/me/backups');
      return { id: 'backups', status: 'ready', downloadUrl: null, expiresAt: null, createdAt: b.lastBackupAt ?? new Date().toISOString() };
    },
    getExport: () => Promise.reject(notInBackend('GET export')),
    listInvoices: () => Promise.reject(notInBackend('invoices')),
    changePlan: () => Promise.reject(notInBackend('plan change')),
    changeApiSecret: () => Promise.reject(notInBackend('API_SECRET change')),
    updatePaymentMethod: (key, subscriptionId) => post<RenewResponseDto>(`/me/payment-method${subQ(subscriptionId)}`, {}, key),
    getAdminMetrics: () => Promise.reject(notInBackend('admin metrics')),
    listAdminEvents: () => Promise.reject(notInBackend('admin events')),

    // ---- admin (needs an admin session from POST /v1/admin/login: 2 h, claim otp=true)
    getAapsBuildWindow: (o) => get<AapsBuildWindowAdminDto>('/admin/aaps/build-window', o),
    listAdminInstances: async (o) => {
      const read = (page: number) => get<AdminInstancesWire>(`/admin/instances?limit=${PAGE_MAX}${page ? `&offset=${page * PAGE_MAX}` : ''}`, o);
      const first = await read(0);
      const wire = [...first.items];
      for (let page = 1; page < MAX_PAGES && page * PAGE_MAX < (first.total ?? 0); page += 1) wire.push(...(await read(page)).items);
      return {
        capacity: { total: first.capacity.total, taken: first.capacity.taken ?? first.capacity.used ?? 0, waitlist: first.capacity.waitlist ?? 0 },
        total: first.total ?? wire.length,
        items: wire.map((i) => ({ ...i, subscriptionId: i.subscriptionId ?? null, serverId: i.serverId ?? null, region: i.region ?? null, email: i.email ?? null, metrics: i.metrics ?? null })),
      };
    },
    listAdminWebhooks: async (o) => (await get<{ items: AdminWebhookDto[] }>('/admin/webhooks?limit=50', o)).items,
    listAdminWebhooksByStatus: async (q, o) => {
      const r = await get<{ items: AdminWebhookDto[]; total?: number }>(`/admin/webhooks?status=${enc(q.status)}&limit=${q.limit ?? 50}&offset=${q.offset ?? 0}`, o);
      return { items: r.items, total: r.total ?? r.items.length } satisfies AdminWebhookPageDto;
    },
    resolveAdminWebhook: (id, resolution, reason) => post<AdminWebhookResolutionDto>(`/admin/webhooks/${id}/resolve`, { resolution, reason }),
    getAdminWebhookReview: (id, o) => get<AdminWebhookReviewDto>(`/admin/webhooks/${id}/review`, o),
    retryAdminWebhook: (id) => post<AdminWebhookRetryDto>(`/admin/webhooks/${id}/retry`, undefined),
    retryAdminProvisioning: async (sid) => {
      await post(`/admin/subscriptions/${enc(sid)}/retry-provisioning`, undefined);
    },
    getAdminAttention: (o) => get<AdminAttentionDto>('/admin/attention', o),
    getAdminServers: (o) => get<AdminServersDto>('/admin/servers', o),
    getAdminRegions: (o) => get<AdminRegionsDto>('/admin/regions', o),
    getAdminActivity: (o) => get<AdminActivityDto>('/admin/activity', o),
    listAdminGrants: (o) => get<AdminGrantDto[]>('/admin/grants', o),
    createAdminGrant: (body: AdminGrantRequest) => post<AdminGrantDto>('/admin/grants', body),
    extendAdminGrant: (id, months) => request<AdminGrantDto>('POST', `/admin/grants/${enc(id)}/extend`, { body: { months } }),
    revokeAdminGrant: async (id) => { await request<void>('DELETE', `/admin/grants/${enc(id)}`); },
    getAdminRevenue: (o) => get<AdminRevenueDto>('/admin/revenue', o),
    listAdminPayments: (o) => get<AdminPaymentDto[]>('/admin/payments', o),
    getAdminBuilds: (o) => get<AdminBuildsDto>('/admin/aaps/builds', o),
    getAdminBuild: (id, o) => get<AdminBuildDetailDto>(`/admin/aaps/builds/${encodeURIComponent(id)}`, o),
    listAdminLogs: (who: AdminLogWho | 'all', o) => get<AdminLogDto[]>(`/admin/logs?who=${enc(who)}`, o),
    getAdminRateLimits: (o) => get<AdminRateLimitsDto>('/admin/rate-limits', o),
    getAdminSettings: (o) => get<AdminSettingsDto>('/admin/settings', o),
    getAdminPlans: (o) => get<{ items: AdminPlanDto[] }>('/admin/plans', o),
    updateAdminPlan: (id, body) => request<AdminPlanDto>('PUT', `/admin/plans/${encodeURIComponent(id)}`, { body }),
    previewAdminPlanFeatures: (id, body) => post<FeaturePreviewDto>(`/admin/plans/${encodeURIComponent(id)}/features/preview`, body),
    getPromoCodes: (o) => get<{ items: PromoCodeDto[] }>('/admin/promo-codes', o),
    getHostBackups: (o) => get<HostBackupPanelDto>('/admin/backups', o),
    runHostBackup: () => request<{ requested_at: string }>('POST', '/admin/backups/run', {}),
    deleteHostBackup: (id) => request<{ requested_at: string }>('DELETE', `/admin/backups/${encodeURIComponent(id)}`, { body: { confirm: true } }),
    createPromoCode: (body) => request<PromoCodeDto>('POST', '/admin/promo-codes', { body }),
    updatePromoCode: (code, body) => request<PromoCodeDto>('PATCH', `/admin/promo-codes/${encodeURIComponent(code)}`, { body }),
    updateAdminSeats: (total, version) => request<AdminSettingsDto>('PUT', '/admin/settings/seats', { body: version === undefined ? { total } : { total, version } }),
    updateAdminLimits: (body: AdminLimitsUpdate) => request<AdminLimitsUpdateResult>('PUT', '/admin/settings/limits', { body }),
    previewAdminLimits: (body: AdminLimitsPreviewRequest, o) => request<AdminLimitsPreviewDto>('POST', '/admin/settings/limits/preview', { body, signal: o?.signal }),
    getAdminClient: (subscriptionId, o) => get<AdminClientDto>(`/admin/clients/${enc(subscriptionId)}`, o),
    setAdminNote: async (subscriptionId, note) => { await request<void>('PUT', `/admin/clients/${enc(subscriptionId)}/note`, { body: { note } }); },
    updateAapsBuildWindow: (body) => request<AapsBuildWindowAdminDto>('PUT', '/admin/aaps/build-window', { body }),
    listAdminCustomerPage: async (q: AdminCustomersQuery, o): Promise<AdminCustomersPageDto> => {
      const r = await get<AdminAccountsPageWire>(accountsPath(q, q.limit ?? 50, q.offset ?? 0), o);
      const items = customerRows(r.items);
      const total = r.total ?? items.length;
      const none = { all: total, active: 0, trial: 0, granted: 0, past_due: 0, payment_failed: 0, unpaid: 0, suspended: 0, refund: 0, failed: 0 };
      return { items, total, counts: { ...none, ...r.counts }, regions: r.regions ?? { total, items: [] } };
    },
    listAdminCustomers: async (q: AdminCustomersQuery, o) => {
      const read = (page: number) => get<AdminAccountsPageWire>(accountsPath(q, PAGE_MAX, page * PAGE_MAX), o);
      const first = await read(0);
      const rows = customerRows(first.items);
      for (let page = 1; page < MAX_PAGES && page * PAGE_MAX < (first.total ?? 0); page += 1) rows.push(...customerRows((await read(page)).items));
      return rows;
    },
    markPaymentRefunded: (paymentId) => post<MarkRefundedResultDto>(`/admin/payments/${enc(paymentId)}/mark-refunded`, undefined),
    suspendCustomer: (sid, reason) => post<AdminSuspendResultDto>(`/admin/subscriptions/${enc(sid)}/suspend`, { reason }),
    deleteCustomerAccount: (sid, confirmEmail) => post<AdminAccountDeletionDto>(`/admin/clients/${enc(sid)}/delete-account`, { confirmEmail }),
    deleteCustomerPerson: (sid, confirmEmail) => post<AdminPersonDeletionDto>(`/admin/clients/${enc(sid)}/delete-person`, { confirmEmail }),
    getAdminClientImpact: (sid, o) => get<AdminClientImpactDto>(`/admin/clients/${enc(sid)}/impact`, o),
    resumeCustomer: async (sid, byAdmin, reason) => {
      await post(`/admin/subscriptions/${enc(sid)}/${byAdmin ? 'unsuspend' : 'resume'}`, { reason });
    },
  };
}
