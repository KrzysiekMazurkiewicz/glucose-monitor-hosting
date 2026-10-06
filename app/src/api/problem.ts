import { ADMIN_LIMIT_FIELDS, type AdminLimitBound, type AdminLimitField, type FieldProblem, type ProblemCode, type ProblemDetails } from './types';

const BASE = 'https://glucarehub.com/problems/';

export function problemType(code: ProblemCode): string {
  // the backend uses hyphens in the type URI and underscores in `code` (…/suspended-by-admin ↔ suspended_by_admin)
  return `${BASE}${code.replace(/_/g, '-')}`;
}

/** Error carrying a normalised RFC 7807 body. */
export class ApiError extends Error {
  readonly problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiError';
    this.problem = problem;
  }
}

export function makeProblem(
  code: ProblemCode,
  status: number,
  title: string,
  extra: Partial<Omit<ProblemDetails, 'type' | 'title' | 'status' | 'code'>> = {},
): ProblemDetails {
  return { type: problemType(code), title, status, code, ...extra };
}

const STATUS_CODES: Record<number, ProblemCode> = {
  400: 'validation_error',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'transition_not_allowed',
  422: 'validation_error',
  429: 'rate_limited',
};

/** the id is shown to the customer and may be pasted into an e-mail: keep it short and printable */
function cleanRequestId(id: string): string {
  return id.replace(/[^\w.:-]/g, '').slice(0, 64);
}

function parseLimitBounds(v: unknown): Partial<Record<AdminLimitField, AdminLimitBound>> | undefined {
  if (!isRecord(v)) return undefined;
  const out: Partial<Record<AdminLimitField, AdminLimitBound>> = {};
  for (const field of ADMIN_LIMIT_FIELDS) {
    const b = v[field];
    if (!isRecord(b) || typeof b['min'] !== 'number' || typeof b['max'] !== 'number') continue;
    out[field] = { min: b['min'], max: b['max'] };
  }
  return Object.keys(out).length ? out : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function codeFromType(type: string): ProblemCode | undefined {
  const m = /^https:\/\/[^/]+\/problems\/([a-z0-9_-]+)$/.exec(type);
  return m ? (m[1]!.replace(/-/g, '_') as ProblemCode) : undefined;
}

function parseFieldErrors(v: unknown): FieldProblem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: FieldProblem[] = [];
  for (const item of v) {
    if (isRecord(item) && typeof item['field'] === 'string' && typeof item['code'] === 'string') {
      const fp: FieldProblem = { field: item['field'], code: item['code'] };
      if (typeof item['message'] === 'string') fp.message = item['message'];
      out.push(fp);
    }
  }
  return out.length ? out : undefined;
}

/**
 * Turns whatever the server answered (proper problem+json, a plain JSON body, HTML from a proxy,
 * or nothing) into a ProblemDetails object. Never throws. `code` wins over the type URI, the type URI over the status.
 */
export function problemFromResponse(status: number, body: unknown, requestId?: string | null, retryAfter?: string | null): ProblemDetails {
  if (isRecord(body) && typeof body['title'] === 'string') {
    const type = typeof body['type'] === 'string' ? body['type'] : 'about:blank';
    const explicit = typeof body['code'] === 'string' ? (body['code'] as ProblemCode) : undefined;
    const p: ProblemDetails = {
      type,
      title: body['title'],
      status: typeof body['status'] === 'number' ? body['status'] : status,
    };
    p.code = explicit ?? codeFromType(type) ?? STATUS_CODES[status] ?? (status >= 500 ? 'server_error' : 'unknown');
    if (typeof body['detail'] === 'string') p.detail = body['detail'];
    if (typeof body['instance'] === 'string') p.instance = body['instance'];
    if (typeof body['retryAfterSeconds'] === 'number') p.retryAfterSeconds = body['retryAfterSeconds'];
    if (typeof body['limit'] === 'number') p.limit = body['limit'];
    if (typeof body['current'] === 'number') p.current = body['current'];
    if (typeof body['triesLeft'] === 'number') p.triesLeft = body['triesLeft'];
    const cause = body['cause'];
    if (cause === 'not_keystore' || cause === 'bad_password' || cause === 'unsupported' || cause === 'no_key') p.cause = cause;
    if (typeof body['resetsAt'] === 'string') p.resetsAt = body['resetsAt'];
    if (body['suspensionReason'] === 'admin') p.suspensionReason = 'admin';
    if (typeof body['reason'] === 'string') p.reason = body['reason'];
    if (typeof body['method'] === 'string') p.method = body['method'];
    if (typeof body['currency'] === 'string') p.currency = body['currency'];
    if (typeof body['country'] === 'string') p.country = body['country'];
    if (typeof body['region'] === 'string') p.region = body['region'];
    if (typeof body['feature'] === 'string') p.feature = body['feature']; // 403 `screen_not_entitled` and `feature_not_in_region`
    const allowed = body['allowedCurrencies'];
    if (Array.isArray(allowed)) p.allowedCurrencies = allowed.filter((c): c is string => typeof c === 'string');
    const errors = parseFieldErrors(body['errors']);
    if (errors) p.errors = errors;
    if (typeof body['version'] === 'number' && Number.isInteger(body['version'])) p.version = body['version'];
    const bounds = parseLimitBounds(body['bounds']);
    if (bounds) p.bounds = bounds;
    if (requestId && status >= 500) p.requestId = cleanRequestId(requestId);
    // 429 `refresh_throttled` / `rate_limited`: the Retry-After header (whole seconds) when the body has no retryAfterSeconds
    if (p.retryAfterSeconds === undefined && status === 429 && retryAfter && /^\d{1,6}$/.test(retryAfter.trim())) p.retryAfterSeconds = Number(retryAfter.trim());
    return p;
  }
  const code: ProblemCode = STATUS_CODES[status] ?? (status >= 500 ? 'server_error' : 'unknown');
  return makeProblem(code, status, `HTTP ${status}`, requestId && status >= 500 ? { requestId: cleanRequestId(requestId) } : {});
}

export function networkProblem(): ProblemDetails {
  return makeProblem('network_error', 0, 'Network error', { detail: 'The server could not be reached.' });
}

/** Local rejection for features the backend does not implement yet (`brak w backendzie`, see CONTRACT.md). */
export function notInBackend(what: string): ApiError {
  return new ApiError(makeProblem('not_in_backend', 501, 'Not available in the backend yet', { detail: what }));
}

/** Normalises any thrown value to a ProblemDetails. */
export function toProblem(e: unknown): ProblemDetails {
  if (e instanceof ApiError) return e.problem;
  if (e instanceof DOMException && e.name === 'AbortError') {
    return makeProblem('unknown', 0, 'Request aborted');
  }
  if (e instanceof TypeError) return networkProblem();
  return makeProblem('unknown', 0, e instanceof Error ? e.message : 'Unknown error');
}

export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}

/**
 * A pause of `ms` that ends at once with the AbortError `isAbort` recognises when `signal` aborts (nobody waits for an answer the caller gave up
 * on): the pause before the HTTP adapter's retry after 429 and the latency of the mock. It lives here, not in a module of its own, because this
 * module is already shared by the HTTP adapter, the mock and lib/async: a new shared module changed how the build splits the mock build into
 * chunks (38 files preloaded instead of 23), and lib/async would bring React into the adapter that qa/contract bundles. The abort listener is
 * removed when the pause ends, so a long-lived signal does not collect one per pause.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function fieldProblem(p: ProblemDetails, field: string): FieldProblem | undefined {
  return p.errors?.find((e) => e.field === field);
}

export type ValidationFailedText =
  | { key: 'problem_validation_failed_total_max'; values: { max: number } }
  | { key: 'problem_validation_failed_total_min'; values: { taken: number } }
  | { key: 'problem_validation_failed' };

/** Last non-negative integer in a server field message (`Must be at most 10`). The English sentence itself is never shown. */
function boundOf(message: string | undefined): number | undefined {
  const matches = message?.match(/\d+/g);
  if (!matches?.length) return undefined;
  const n = Number(matches[matches.length - 1]);
  return Number.isInteger(n) ? n : undefined;
}

/**
 * 422 `validation_failed`: turn `errors[]` into a translation key.
 * Seats (`field: total`, `code: min | max`) carry the bound from the message; anything else stays the generic sentence.
 */
export function validationFailedText(p: ProblemDetails): ValidationFailedText | null {
  if (p.code !== 'validation_failed') return null;
  const err = p.errors?.find((e) => e.field === 'total');
  const bound = boundOf(err?.message);
  if (err?.code === 'max' && bound !== undefined) return { key: 'problem_validation_failed_total_max', values: { max: bound } };
  if (err?.code === 'min' && bound !== undefined) return { key: 'problem_validation_failed_total_min', values: { taken: bound } };
  return { key: 'problem_validation_failed' };
}

/** true when the suspension cannot be lifted by paying (409 suspended_by_admin). */
export function isSuspendedByAdmin(p: ProblemDetails): boolean {
  return p.code === 'suspended_by_admin' || p.suspensionReason === 'admin';
}

/**
 * 401 on an authenticated call = the session is gone: `invalid_token` (cookie session missing / expired / revoked) or `unauthorized` (Bearer, or no credentials at all).
 * The UI answers with the sign-in screen; the HTTP adapter has already asked for a fresh CSRF token.
 */
export function isSessionLost(p: ProblemDetails): boolean {
  return p.status === 401 && (p.code === 'invalid_token' || p.code === 'unauthorized');
}

/** 403 csrf_invalid that survived the single automatic retry (the adapter refreshed the token once already) */
export function isCsrfFailure(p: ProblemDetails): boolean {
  return p.status === 403 && p.code === 'csrf_invalid';
}

/** 5xx the customer cannot fix: our own `internal_error` (500) or an error from a proxy/gateway in front of the API (`server_error`). Retrying with the SAME Idempotency-Key is safe. */
export function isServerFault(p: ProblemDetails): boolean {
  return p.code === 'internal_error' || p.code === 'server_error';
}
