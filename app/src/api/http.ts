import { config } from '@/config';
import { ApiError, networkProblem, notInBackend, problemFromResponse } from './problem';
import type { CallOptions, GlucoApi } from './ports';
import type {
  AdminCustomerDto,
  AdminLoginRequest,
  MarkRefundedResultDto,
  PaymentCapabilitiesDto,
  UnrefundedPaymentDto,
  AdminCustomersQuery,
  BackupsDto,
  CheckoutResponseDto,
  ExportDto,
  MeDto,
  PlanDto,
  RenewResponseDto,
  SessionTokenDto,
  SignupResultDto,
  StatusDto,
  SubdomainCheckDto,
  SubscriptionDto,
  WaitlistResultDto,
} from './types';

export type AuthMode = 'cookie' | 'bearer';

export interface HttpOptions {
  /** default: config.authMode (VITE_AUTH_MODE, 'bearer' unless set to 'cookie'). 'cookie': httpOnly session cookie + credentials:'include' + CSRF header. 'bearer': Authorization header. */
  authMode?: AuthMode;
  fetchImpl?: typeof fetch;
  /** where the Bearer token survives the Stripe redirect (default sessionStorage) */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  /** CSRF double-submit: cookie to read and header to send on unsafe methods (cookie mode only) */
  csrf?: { cookie: string; header: string };
  /** injectable for tests */
  readCookie?: (name: string) => string | undefined;
}

interface RequestInitEx extends CallOptions {
  body?: unknown;
  key?: string | undefined;
}

export const TOKEN_KEY = 'gh-session-token';
const PREFIX = '/v1';
/** a failed sign-in attempt (wrong password / TOTP, dead magic link) must not wipe a session that is still valid */
const SIGN_IN_PATHS = ['/auth/login', '/auth/magic-link/verify', '/admin/login'];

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

/**
 * fetch-based adapter for the real backend. Paths and DTO shapes follow backend/openapi.yaml; every path is under /v1.
 * Endpoints the backend does not have ("brak w backendzie", see CONTRACT.md) reject with code `not_in_backend`
 * or return null where the UI degrades gracefully – the mock adapter implements them.
 */
export function createHttpApi(baseUrl: string, opts: HttpOptions = {}): GlucoApi {
  const authMode: AuthMode = opts.authMode ?? config.authMode;
  const fetchImpl: typeof fetch = opts.fetchImpl ?? ((...a) => fetch(...a));
  const storage = 'storage' in opts ? opts.storage : safeStorage();
  const csrf = opts.csrf ?? { cookie: config.csrfCookie, header: config.csrfHeader };
  const readCookie = opts.readCookie ?? defaultReadCookie;

  const token = {
    get: () => {
      try {
        return storage?.getItem(TOKEN_KEY) ?? null;
      } catch {
        return null;
      }
    },
    set: (v: string) => {
      try {
        storage?.setItem(TOKEN_KEY, v);
      } catch {
        /* storage unavailable – the session just will not survive a reload */
      }
    },
    clear: () => {
      try {
        storage?.removeItem(TOKEN_KEY);
      } catch {
        /* ignore */
      }
    },
  };

  /** cookie mode: the backend sets the cookie itself; bearer mode: keep the token from the response */
  const remember = (s: SessionTokenDto): SessionTokenDto => {
    if (authMode === 'bearer') token.set(s.token);
    return s;
  };

  async function request<T>(method: string, path: string, init: RequestInitEx = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json, application/problem+json' };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.key) headers['Idempotency-Key'] = init.key;
    const req: RequestInit = { method, headers };
    if (authMode === 'cookie') {
      req.credentials = 'include';
      if (method !== 'GET' && method !== 'HEAD') {
        const t = readCookie(csrf.cookie);
        if (t) headers[csrf.header] = t;
      }
    } else {
      const t = token.get();
      if (t) headers['Authorization'] = `Bearer ${t}`;
    }
    if (init.body !== undefined) req.body = JSON.stringify(init.body);
    if (init.signal) req.signal = init.signal;
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${PREFIX}${path}`, req);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      throw new ApiError(networkProblem());
    }
    if (res.status === 204) return undefined as T;
    let parsed: unknown = undefined;
    const text = await res.text();
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (!res.ok) {
      // a failed sign-in attempt (wrong password, dead magic link) must not wipe a session that is still valid
      if (res.status === 401 && authMode === 'bearer' && !SIGN_IN_PATHS.includes(path)) token.clear();
      throw new ApiError(problemFromResponse(res.status, parsed));
    }
    return parsed as T;
  }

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
    subdomain: string | null;
    subscription: null | {
      id: string;
      clientStatus: SubscriptionDto['status'];
      billingMode: 'recurring' | 'manual_renewal';
      planId: string;
      suspendedByAdmin: boolean;
      unrefundedPayments?: UnrefundedPaymentDto[];
      paidWhileAdminSuspended?: boolean;
    };
  }

  return {
    getPlans: async (o) => (await get<{ items: PlanDto[] }>('/plans', o)).items,
    getStatus: (o) => get<StatusDto>('/status', o),
    getStatusExtras: () => Promise.resolve(null),
    getPaymentCapabilities: (o) => get<PaymentCapabilitiesDto>('/billing/capabilities', o),
    checkSubdomain: (name, o) => get<SubdomainCheckDto>(`/subdomain/${enc(name)}/available`, o),
    joinWaitlist: (req) => post<WaitlistResultDto>('/waitlist', req),

    signup: async (req) => {
      const r = await post<SignupResultDto>('/signup', req);
      remember(r.session);
      return r;
    },
    login: async (req) => remember((await post<{ session: SessionTokenDto }>('/auth/login', req)).session),
    adminLogin: async (req: AdminLoginRequest) => remember((await post<{ session: SessionTokenDto }>('/admin/login', req)).session),
    requestMagicLink: async (email) => {
      await post('/auth/magic-link', { email });
    },
    verifyMagicLink: async (t) => remember((await post<{ session: SessionTokenDto }>('/auth/magic-link/verify', { token: t })).session),
    logout: async () => {
      try {
        // customer AND admin (a 2FA-less admin session too): bumps accounts.token_version → every token of the account is revoked server-side
        await post('/auth/logout', undefined);
      } catch (e) {
        // 401 = the token was already dead (expired / revoked elsewhere): the goal of a logout is reached, nothing to report.
        // The local token is dropped either way; only real failures (5xx, network) are re-thrown.
        if (!(e instanceof ApiError && e.problem.status === 401)) throw e;
      } finally {
        token.clear();
      }
    },
    getSession: async (o) => {
      const me = await get<MeDto>('/me', o);
      return { authenticated: true, email: me.email, role: me.role };
    },

    getMe: (o) => get<MeDto>('/me', o),
    getSubscription: (o) => get<SubscriptionDto>('/me/subscription', o),
    checkout: (req, key) => post<CheckoutResponseDto>('/checkout', req, key),
    renew: (req, key) => post<RenewResponseDto>('/me/renew', req, key),
    cancelSubscription: () => post<SubscriptionDto>('/me/cancel', undefined),
    resumeSubscription: () => post<SubscriptionDto>('/me/resume', undefined),
    deleteAccount: () => request('DELETE', '/me', { body: { confirm: 'DELETE' } }),
    restartInstance: (key) => post('/me/instance/restart', undefined, key),
    getBackups: (o) => get<BackupsDto>('/me/backups', o),

    // ---- "brak w backendzie": only metadata from /me/backups is available, no downloadable file
    requestExport: async (): Promise<ExportDto> => {
      const b = await get<BackupsDto>('/me/backups');
      return { id: 'backups', status: 'ready', downloadUrl: null, expiresAt: null, createdAt: b.lastBackupAt ?? new Date().toISOString() };
    },
    getExport: () => Promise.reject(notInBackend('GET export')),
    listInvoices: () => Promise.reject(notInBackend('invoices')),
    changePlan: () => Promise.reject(notInBackend('plan change')),
    changeApiSecret: () => Promise.reject(notInBackend('API_SECRET change')),
    updatePaymentMethod: () => Promise.reject(notInBackend('payment method update for recurring billing')),
    getAdminMetrics: () => Promise.reject(notInBackend('admin metrics')),
    listAdminEvents: () => Promise.reject(notInBackend('admin events')),

    // ---- admin (needs an admin session from POST /v1/admin/login: 2 h, claim otp=true)
    listAdminCustomers: async (q: AdminCustomersQuery, o) => {
      const { items } = await get<{ items: AdminAccountWire[] }>('/admin/accounts?limit=200', o);
      const needle = (q.q ?? '').trim().toLowerCase();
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
          country: null,
          mrrMinorEur: null,
          instanceState: null,
        });
      }
      return rows.filter((r) => {
        if (needle && !r.email.toLowerCase().includes(needle) && !r.subdomain.includes(needle)) return false;
        switch (q.status ?? 'all') {
          case 'active':
            return r.accountStatus === 'active' && r.plan !== 'trial';
          case 'past_due':
          case 'suspended':
            return r.accountStatus === q.status;
          case 'trial':
            return r.plan === 'trial';
          case 'refund':
            return r.paidWhileAdminSuspended;
          default:
            return true;
        }
      });
    },
    markPaymentRefunded: (paymentId) => post<MarkRefundedResultDto>(`/admin/payments/${enc(paymentId)}/mark-refunded`, undefined),
    suspendCustomer: async (sid) => {
      await post(`/admin/subscriptions/${enc(sid)}/suspend`, undefined);
    },
    resumeCustomer: async (sid, byAdmin) => {
      await post(`/admin/subscriptions/${enc(sid)}/${byAdmin ? 'unsuspend' : 'resume'}`, undefined);
    },
  };
}
