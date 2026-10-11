import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Ctx } from '../ctx.js';
import { registerProblemHandlers } from './problem.js';
import { createApiLogger, genReqId, pathOnly, registerAccessLog } from './logging.js';
import { registerClientIpHeader } from './client-ip.js';
import { sessionTokenSigned, type Principal } from '../services/auth.js';
import { APP_ACCESS_PREFIX, appAccessSigned } from '../services/app-auth.js';
import { resolvePrincipal } from './session.js';
import { ProblemError } from '../services/errors.js';
import { runReadyChecks, type ReadyCheck } from './readiness.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerMeRoutes } from './routes/me.js';
import { registerAapsAdminRoutes, registerAapsPublicRoutes, registerAapsRoutes } from './routes/aaps.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAdminBackupRoutes } from './routes/admin-backups.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerAppLiveRoutes, registerAppRoutes } from './routes/app.js';
import { registerCareRoutes } from './routes/care.js';
import { careScreenGate, screenGate } from './screen-gate.js';
import { getMe } from '../services/customer.js';
import { budgetKey, budgetMax, budgetWindow, RateLimitMetrics, type RateBudgets, type SessionCheck } from './rate-budgets.js';

declare module 'fastify' {
  interface FastifyInstance {
    routeTable: Array<{ method: string; url: string }>;
    /** odpowiedzi 429 per trasa z ostatniej godziny (GET /v1/admin/rate-limits) */
    rateLimitMetrics: RateLimitMetrics;
  }
  interface FastifyRequest {
    principal?: Principal;
  }
}

/** one-click wypis z nagłówka List-Unsubscribe maila alarmu (RFC 8058, AUD-006): jedyna trasa poza webhookami przyjmująca formularz */
const ONE_CLICK_UNSUBSCRIBE = '/v1/alerts/unsubscribe';

export interface BuildAppOptions {
  /** Strumień logów pino (domyślnie stdout). Testy podają strumień w pamięci. */
  logStream?: NodeJS.WritableStream;
  /** Nadpisanie poziomu logów (domyślnie config.logLevel = LOG_LEVEL). */
  logLevel?: string;
  /** Redis prawdziwego runtime'u: liczniki limitów żądań wspólne dla wszystkich replik API. Brak = liczniki w pamięci procesu (dev-fakes, testy). */
  rateLimitRedis?: Redis;
  /** Zależności sprawdzane przez GET /readyz oprócz Postgresa (sprawdzanego zawsze); prawdziwy runtime: `redis`. */
  readyChecks?: Record<string, ReadyCheck>;
}

export async function buildApp(ctx: Ctx, opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    // pino z redakcją (src/api/logging.ts); własny access-log zamiast domyślnego (domyślny loguje URL z query).
    loggerInstance: createApiLogger({ level: opts.logLevel ?? ctx.config.logLevel, stream: opts.logStream }),
    // domyślne linie Fastify (z pełnym URL) wyłączone; zamiast nich registerAccessLog. Id żądania w logu pod kluczem `requestId`.
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: 'requestId' }),
    genReqId,
    bodyLimit: 64 * 1024,
    // TRUST_PROXY (domyślnie false): X-Forwarded-For jest honorowany tylko od wskazanych proxy (lista IP/CIDR; liczba skoków nie działa w Fastify 5 i jest odrzucana w config), inaczej req.ip = adres gniazda i limit żądań nie daje się ominąć.
    trustProxy: ctx.config.trustProxy,
  });
  // CLIENT_IP_HEADER (np. cf-connecting-ip za Traefikiem): req.ip z nagłówka krawędzi, zanim policzą go limit żądań i access-log; domyślnie wyłączone.
  registerClientIpHeader(app, ctx.config.clientIpHeader);
  registerAccessLog(app);
  const routes: Array<{ method: string; url: string }> = [];
  app.addHook('onRoute', (r) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) if (m !== 'HEAD' && m !== 'OPTIONS') routes.push({ method: m, url: r.url });
  });
  app.decorate('routeTable', routes);
  registerProblemHandlers(app, ctx.config.errorTypeBaseUrl);
  // Cookie sesji wymaga credentials:true, a to wyklucza '*' – config odrzuca CORS_ORIGIN inny niż lista konkretnych originów.
  await app.register(cors, {
    origin: ctx.config.corsOrigin.split(',').map((s) => s.trim()), credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-csrf-token'],
  });
  // Budżety limitu (src/api/rate-budgets.ts): klucz = klasa + sesja albo IP; max i okno zależą od klasy. Trasy z własnym config.rateLimit
  // (ostre: logowanie, checkout, build AAPS; publiczne tokeny) dziedziczą klucz, a liczbę i okno podają same.
  const rl = ctx.config.rateLimit;
  const budgets: RateBudgets = {
    anonMax: rl.max, anonWindow: rl.window, readMax: rl.readMax, writeMax: rl.writeMax, publicIpMax: rl.publicIpMax, budgetWindow: rl.budgetWindow,
  };
  // klucz sesji tylko dla tokenu z tego samego źródła co resolvePrincipal i z podpisem tego serwera (AUD-011); każdy inny liczy się per IP
  const sessions: SessionCheck = {
    bearerEnabled: ctx.config.sessionBearerEnabled,
    signed: (token) => (token.startsWith(APP_ACCESS_PREFIX) ? appAccessSigned(ctx, token) : sessionTokenSigned(ctx, token)),
  };
  await app.register(rateLimit, {
    global: true,
    keyGenerator: (req: FastifyRequest) => budgetKey(req, sessions),
    max: (_req: FastifyRequest, key: string) => budgetMax(budgets, key),
    timeWindow: (_req: FastifyRequest, key: string) => budgetWindow(budgets, key),
    // błąd Redisa nie zatrzymuje API: żądanie przechodzi bez limitu (fail-open)
    ...(opts.rateLimitRedis ? { redis: opts.rateLimitRedis, nameSpace: 'gh-rl:', skipOnError: true } : {}),
    allowList: (req: FastifyRequest) => req.url.startsWith('/v1/webhooks/'), // Stripe nie może dostać 429 (i tak weryfikujemy podpis)
    errorResponseBuilder: (_req, context) => Object.assign(new Error('rate limited'), { statusCode: 429, retryAfterMs: context.ttl }),
  });
  // metryka 429 per trasa (ostatnia godzina) dla panelu admina; `routeOptions.url` to wzorzec trasy, nie konkretny URL
  const metrics = new RateLimitMetrics({ ...(opts.rateLimitRedis ? { redis: opts.rateLimitRedis } : {}) });
  app.decorate('rateLimitMetrics', metrics);
  app.addHook('onResponse', async (req, reply) => {
    if (reply.statusCode === 429) metrics.record(req.method, req.routeOptions?.url ?? pathOnly(req.url));
  });

  // surowe ciało dla webhooka (podpis liczony na bajtach), JSON dla reszty
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as any).rawBody = body;
    if ((body as Buffer).length === 0) return done(null, undefined);
    try {
      done(null, JSON.parse((body as Buffer).toString('utf8')));
    } catch {
      const e: any = new Error('invalid json');
      e.statusCode = 400;
      done(e, undefined);
    }
  });

  // webhooki Twilio (SMS): ciało formularza jako surowy tekst (podpis liczony z parametrów); one-click wypis z maila alarmu (RFC 8058, AUD-006) – ciało
  // `List-Unsubscribe=One-Click` bez znaczenia, token w zapytaniu; na innych trasach formularz to 415
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (req, body, done) => {
    const path = req.url.split('?')[0]!;
    if (req.method !== 'POST' || !(path.startsWith('/v1/webhooks/twilio/') || path === ONE_CLICK_UNSUBSCRIBE)) {
      const e: any = new Error('unsupported media type');
      e.statusCode = 415;
      return done(e, undefined);
    }
    (req as any).rawBody = body;
    done(null, body);
  });

  // upload klucza AAPS (multipart): ciało jako Buffer, własny limit tylko dla tej trasy (i one-click wypisu – RFC 8058 dopuszcza też multipart); na innych trasach multipart to 415
  app.addContentTypeParser(/^multipart\/form-data/i, { parseAs: 'buffer', bodyLimit: 320 * 1024 }, (req, body, done) => {
    const path = req.url.split('?')[0];
    if (req.method !== 'POST' || (path !== '/v1/me/aaps/keys/upload' && path !== ONE_CLICK_UNSUBSCRIBE)) {
      const e: any = new Error('unsupported media type');
      e.statusCode = 415;
      return done(e, undefined);
    }
    done(null, body);
  });

  // telefon opiekuna (plan-mobile.md B8) nie jest właścicielem konta: nic z /v1/me* ani z tras konta w /v1/auth/*, tylko /v1/app/* i /v1/care/*
  const notCaregiver = (req: FastifyRequest) => {
    if (req.principal?.caregiver) throw new ProblemError(403, 'caregiver_scope', 'A caregiver phone sees only the caregiver screens of the app');
  };
  const requireUser = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    if (req.principal.role !== 'customer') throw new ProblemError(403, 'forbidden', 'Customer session required');
    notCaregiver(req);
  };
  // GET /v1/me: klient LUB admin (z 2FA) – front z tego odczytuje `role`. Reszta /v1/me* nadal tylko dla klienta (requireUser).
  const requireAnySession = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    if (req.principal.role === 'admin' && !req.principal.otp) throw new ProblemError(403, 'admin_2fa_required', 'Admin session with 2FA required');
    notCaregiver(req);
  };
  // trasy konta w /v1/auth/* (kod potwierdzenia e-maila, ponowny mail): dowolna ważna sesja (cookie wymaga CSRF jak każde POST) (klient lub admin, także bez 2FA),
  // ale nie telefon opiekuna; POST /v1/auth/logout przyjmuje każdą sesję sam (routes/auth.ts) – telefon opiekuna wylogowuje tam tylko siebie
  const requireValidSession = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    notCaregiver(req);
  };
  // trasy telefonu z aplikacją mobilną (plan-mobile.md, B3a): tylko token `gha1.`; sesja przeglądarki dostaje 403
  const requireApp = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    if (req.principal.via !== 'app') throw new ProblemError(403, 'app_session_required', 'This route is for the mobile app');
  };
  // trasy telefonu opiekuna (B8): tylko token `gha1.` telefonu sparowanego kodem; właściciel i przeglądarka dostają 403
  const requireCaregiver = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    if (req.principal.via !== 'app' || !req.principal.caregiver) throw new ProblemError(403, 'caregiver_session_required', 'This route is for a caregiver phone');
  };
  const requireAdmin = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    if (req.principal.role !== 'admin' || !req.principal.otp) throw new ProblemError(403, 'admin_2fa_required', 'Admin session with 2FA required');
  };

  // okno budowania APK: klient dostaje 403 aaps_window_forbidden (kod dla UI), admin bez 2FA – admin_2fa_required jak wszędzie w /v1/admin/*
  const requireWindowAdmin = async (req: FastifyRequest) => {
    req.principal = await resolvePrincipal(ctx, req);
    if (req.principal.role !== 'admin') throw new ProblemError(403, 'aaps_window_forbidden', 'Only an administrator can change the build window');
    if (!req.principal.otp) throw new ProblemError(403, 'admin_2fa_required', 'Admin session with 2FA required');
  };

  app.get('/healthz', async () => ({ ok: true }));
  const readyChecks: Record<string, ReadyCheck> = { postgres: () => ctx.db.query('SELECT 1'), ...opts.readyChecks };
  app.get('/readyz', async (req) => {
    const r = await runReadyChecks(readyChecks);
    if (r.ok) return { ok: true, checks: r.status };
    req.log.warn({ checks: r.status, errors: r.errors }, 'readiness check failed');
    throw new ProblemError(503, 'not_ready', 'A dependency is not available', { checks: r.status });
  });
  await registerPublicRoutes(app, ctx);
  await registerAuthRoutes(app, ctx, requireValidSession);
  await registerAppLiveRoutes(app, ctx);
  await registerWebhookRoutes(app, ctx);
  await registerAapsPublicRoutes(app, ctx);
  await app.register(async (s) => {
    s.addHook('preHandler', requireAnySession);
    s.get('/v1/me', async (req) => getMe(ctx, principalOf(req).accountId));
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireUser);
    // ekran planu osoby, której dotyczy żądanie (AUD-027): jedna tabela trasa → ekran w screen-gate.ts, test wymaga wpisu dla każdej trasy
    s.addHook('preHandler', screenGate(ctx));
    await registerMeRoutes(s, ctx);
    await registerAapsRoutes(s, ctx);
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireApp);
    await registerAppRoutes(s, ctx);
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireCaregiver);
    s.addHook('preHandler', careScreenGate(ctx));
    await registerCareRoutes(s, ctx);
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireAdmin);
    await registerAdminRoutes(s, ctx);
    await registerAdminBackupRoutes(s, ctx);
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireWindowAdmin);
    await registerAapsAdminRoutes(s, ctx);
  });
  return app;
}

export function principalOf(req: FastifyRequest): Principal {
  if (!req.principal) throw new ProblemError(401, 'unauthorized', 'Not authenticated');
  return req.principal;
}

