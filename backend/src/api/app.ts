import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { registerProblemHandlers } from './problem.js';
import { authenticate, type Principal } from '../services/auth.js';
import { ProblemError } from '../services/errors.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerMeRoutes } from './routes/me.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { getMe } from '../services/customer.js';

declare module 'fastify' {
  interface FastifyInstance {
    routeTable: Array<{ method: string; url: string }>;
  }
  interface FastifyRequest {
    principal?: Principal;
  }
}

export async function buildApp(ctx: Ctx): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: 64 * 1024,
    // TRUST_PROXY (domyślnie false): X-Forwarded-For jest honorowany tylko od wskazanych proxy (lista IP/CIDR; liczba skoków nie działa w Fastify 5 i jest odrzucana w config), inaczej req.ip = adres gniazda i limit żądań nie daje się ominąć.
    trustProxy: ctx.config.trustProxy,
  });
  const routes: Array<{ method: string; url: string }> = [];
  app.addHook('onRoute', (r) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) if (m !== 'HEAD' && m !== 'OPTIONS') routes.push({ method: m, url: r.url });
  });
  app.decorate('routeTable', routes);
  registerProblemHandlers(app);
  await app.register(cors, { origin: ctx.config.corsOrigin.split(',').map((s) => s.trim()), methods: ['GET', 'POST', 'DELETE', 'OPTIONS'], allowedHeaders: ['content-type', 'authorization', 'idempotency-key'] });
  await app.register(rateLimit, {
    global: true, max: ctx.config.rateLimit.max, timeWindow: ctx.config.rateLimit.window,
    allowList: (req: FastifyRequest) => req.url.startsWith('/v1/webhooks/'), // Stripe nie może dostać 429 (i tak weryfikujemy podpis)
    errorResponseBuilder: (_req, context) => Object.assign(new Error('rate limited'), { statusCode: 429, retryAfterMs: context.ttl }),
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

  const requireUser = async (req: FastifyRequest) => {
    req.principal = await authenticate(ctx, req.headers.authorization);
    if (req.principal.role !== 'customer') throw new ProblemError(403, 'forbidden', 'Customer session required');
  };
  // GET /v1/me: klient LUB admin (z 2FA) – front z tego odczytuje `role`. Reszta /v1/me* nadal tylko dla klienta (requireUser).
  const requireAnySession = async (req: FastifyRequest) => {
    req.principal = await authenticate(ctx, req.headers.authorization);
    if (req.principal.role === 'admin' && !req.principal.otp) throw new ProblemError(403, 'admin_2fa_required', 'Admin session with 2FA required');
  };
  // POST /v1/auth/logout: dowolny ważny token (klient lub admin, także bez 2FA) – wylogowanie nie wymaga TOTP, unieważnia wszystkie tokeny konta (token_version).
  const requireValidSession = async (req: FastifyRequest) => {
    req.principal = await authenticate(ctx, req.headers.authorization);
  };
  const requireAdmin = async (req: FastifyRequest) => {
    req.principal = await authenticate(ctx, req.headers.authorization);
    if (req.principal.role !== 'admin' || !req.principal.otp) throw new ProblemError(403, 'admin_2fa_required', 'Admin session with 2FA required');
  };

  app.get('/healthz', async () => ({ ok: true }));
  await registerPublicRoutes(app, ctx);
  await registerAuthRoutes(app, ctx, requireValidSession);
  await registerWebhookRoutes(app, ctx);
  await app.register(async (s) => {
    s.addHook('preHandler', requireAnySession);
    s.get('/v1/me', async (req) => getMe(ctx, principalOf(req).accountId));
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireUser);
    await registerMeRoutes(s, ctx);
  });
  await app.register(async (s) => {
    s.addHook('preHandler', requireAdmin);
    await registerAdminRoutes(s, ctx);
  });
  return app;
}

export function principalOf(req: FastifyRequest): Principal {
  if (!req.principal) throw new ProblemError(401, 'unauthorized', 'Not authenticated');
  return req.principal;
}
