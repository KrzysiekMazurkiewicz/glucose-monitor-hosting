import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { pino, type LoggerOptions } from 'pino';

/**
 * Strukturalny log API (pino) z redakcją sekretów.
 * Zasady: (1) ciała żądań/odpowiedzi nigdy nie są logowane, (2) access-log ma ścieżkę BEZ query (tokeny w query), (3) wartości pod kluczami wrażliwymi (także e-mail)
 * są zastępowane `[REDACTED]` na dowolnej głębokości, (4) wzorce sekretów w tekście (Bearer, JWT, klucze Stripe, PAN) są maskowane.
 */
export const REDACTED = '[REDACTED]';

/** Klucze (bez względu na wielkość liter) zawsze redagowane. `token`, `password`, `secret`, `card`... łapiemy po fragmencie nazwy. */
const SENSITIVE_KEY = /authorization|cookie|password|passwd|passphrase|secret|token|card|cvc|cvv|csrf|signature|jwt|iban|credential|private[-_]?key|api[-_]?key|^pan$|email|share-pin/i;

const TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED], // JWT
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, REDACTED], // klucze Stripe
  [/\bwhsec_[A-Za-z0-9_]{6,}/g, REDACTED],
  [/\bre_[A-Za-z0-9_]{16,}/g, REDACTED], // klucze Resend
  [/\b(gh_session|gh_csrf)=[^;\s]+/g, `$1=${REDACTED}`],
  [/(\/v1\/aaps\/downloads\/)[A-Za-z0-9_%.~-]+/g, `$1${REDACTED}`], // jednorazowy token pobrania w ścieżce
  [/(\/v1\/school\/)[A-Za-z0-9_%.~-]+/g, `$1${REDACTED}`], // token linku szkolnego w ścieżce
  [/(\/v1\/share\/)[A-Za-z0-9_%.~-]+/g, `$1${REDACTED}`], // token linku z Udostępniania
  [/(\/v1\/ice\/)[A-Za-z0-9_%.~-]+/g, `$1${REDACTED}`], // token linku awaryjnego (Karta ICE)
];

/** Numer karty (PAN): 13–19 cyfr (ew. rozdzielonych pojedynczą spacją/myślnikiem), NIE wewnątrz dłuższego tokenu (UUID, hex, id) i tylko gdy suma kontrolna Luhna się zgadza. */
const PAN_CANDIDATE = /(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g;
const luhn = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
};
const maskPan = (s: string) => s.replace(PAN_CANDIDATE, (m) => (luhn(m.replace(/\D/g, '')) ? REDACTED : m));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const scrubText = (s: string): string => (UUID.test(s) ? s : maskPan(TEXT_PATTERNS.reduce((acc, [re, to]) => acc.replace(re, to), s)));

export function redactDeep(v: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof v === 'string') return scrubText(v);
  if (v === null || typeof v !== 'object') return v;
  if (depth > 8) return '[Truncated]';
  if (seen.has(v)) return '[Circular]';
  seen.add(v);
  if (v instanceof Error) {
    return { type: v.constructor?.name ?? 'Error', message: scrubText(v.message), stack: v.stack ? scrubText(v.stack) : undefined };
  }
  if (Buffer.isBuffer(v)) return `[Buffer ${v.length}B]`;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redactDeep(val, depth + 1, seen);
  return out;
}

/** Ścieżka bez query i fragmentu; jeden segment sekretu (token pobrania AAPS, link `/v1/school/<token>`, `/v1/share/<token>` albo `/v1/ice/<token>`) jest redagowany, więc nie trafia do access-loga ani do `instance`. */
export const pathOnly = (url: string): string => url.split('?')[0]!.split('#')[0]!.replace(/^(\/v1\/(?:aaps\/downloads|school|share|ice)\/)[^/]+/, `$1${REDACTED}`);

export interface LogOptions { level?: string; stream?: NodeJS.WritableStream }

export function createApiLogger(o: LogOptions = {}): FastifyBaseLogger {
  const opts: LoggerOptions = {
    level: o.level ?? 'info',
    base: { service: 'glucohost-api' },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Druga linia obrony (ścieżki jawne), główna to formatters.log (dowolna głębokość).
    redact: {
      paths: [
        'req.headers.authorization', 'RESEND_API_KEY', 'resendApiKey', '*.RESEND_API_KEY', '*.resendApiKey', 'req.headers.cookie', 'req.headers["x-csrf-token"]', 'req.headers["stripe-signature"]', 'req.headers["x-share-pin"]',
        'res.headers["set-cookie"]', 'headers.authorization', 'headers.cookie', 'headers["set-cookie"]', 'headers["x-csrf-token"]', 'headers["x-share-pin"]',
        'password', 'API_SECRET', 'token', '*.password', '*.API_SECRET', '*.token',
      ],
      censor: REDACTED,
    },
    formatters: { log: (obj) => redactDeep(obj) as Record<string, unknown> },
    hooks: { logMethod(args, method) { if (typeof args[args.length - 1] === 'string') args[args.length - 1] = scrubText(args[args.length - 1] as string); return method.apply(this, args as any); } },
  };
  return (o.stream ? pino(opts, o.stream as any) : pino(opts)) as FastifyBaseLogger;
}

/** Podpina access-log (jedna linia na odpowiedź) i identyfikator żądania (`requestId` dodaje child logger Fastify – jeden raz na linię). Fastify nie loguje sam (disableRequestLogging). */
export function registerAccessLog(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => { reply.header('x-request-id', req.id); });
  app.addHook('onResponse', async (req, reply) => {
    const status = reply.statusCode;
    const path = pathOnly(req.url);
    // GET /v1/plans (waluta) i GET /v1/country/hint (kraj) podpowiadają z kraju połączenia, ale access-log tych tras nie zapisuje adresu IP ani kraju.
    const entry = {
      method: req.method, path, route: req.routeOptions?.url, status,
      responseTimeMs: Math.round(reply.elapsedTime * 10) / 10, ...(path === '/v1/plans' || path === '/v1/country/hint' ? {} : { ip: req.ip }),
    };
    // sondy (liveness/readiness) co kilka sekund – tylko na debug; awarię /readyz zapisuje sama trasa (warn)
    if (req.url === '/healthz' || req.url === '/readyz') req.log.debug(entry, 'request completed');
    else if (status >= 500) req.log.error(entry, 'request completed');
    else if (status >= 400) req.log.warn(entry, 'request completed');
    else req.log.info(entry, 'request completed');
  });
}

export const genReqId = () => randomUUID();

/**
 * Logger aplikacji (`ctx.log`) dla runtime'ów (API/orchestrator/dev): JSON na stdout, ale z tą samą redakcją co pino
 * (klucze wrażliwe, Bearer/JWT, klucze Stripe `sk_live_`/`sk_test_`, `whsec_`, klucze Resend `re_`, PAN) – także w komunikatach wyjątków (`err`).
 */
export function createConsoleLogger(write: (line: string) => void = (l) => console.log(l)) {
  const log = (level: string) => (obj: unknown, msg?: string) => {
    const fields = (typeof obj === 'object' && obj !== null ? redactDeep(obj) : { obj: redactDeep(obj) }) as Record<string, unknown>;
    write(JSON.stringify({ level, msg: msg === undefined ? undefined : scrubText(msg), ...fields }));
  };
  return { info: log('info'), warn: log('warn'), error: log('error') };
}
