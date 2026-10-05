import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import type { Ctx } from '../../ctx.js';
import { cancelBuild, builderInfo, createBuild, createKey, deleteAllFiles, deleteFile, deleteKey, getBuild, getState, getVersions, issueApkDownload, issueKeyBackup, listBuilds, peekDownload, redeemDownload, uploadKey } from '../../services/aaps/service.js';
import { parseMultipart } from '../../services/aaps/multipart.js';
import { refreshVersions } from '../../services/aaps/versions.js';
import { getBuildWindow, setBuildWindow, windowAdminView } from '../../services/aaps/settings.js';
import { ProblemError } from '../../services/errors.js';
import { withIdempotency } from '../../services/idempotency.js';
import { assertRegionFeature } from '../../services/region-features.js';
import { principalOf } from '../app.js';
import { aapsOf } from '../../services/aaps/service.js';

const idemHeader = (h: unknown) => (Array.isArray(h) ? h[0] : (h as string | undefined));

/** zod -> 422 validation_error z errors[].field = pierwszy segment ścieżki (version, keyId, consents, android, name, password…), jak w kontrakcie UI */
function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  try { return schema.parse(data); } catch (e) {
    if (e instanceof ZodError) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: e.issues.map((i) => ({ field: String(i.path[0] ?? '(body)'), code: i.code, message: i.message })) });
    throw e;
  }
}
const uuid = z.string().uuid();
const subQuery = z.object({ subscriptionId: uuid.optional() });
const keyName = z.string().trim().min(1).max(60);
const keyPassword = z.string().min(8).max(128);

const createKeyBody = z.object({ subscriptionId: uuid, name: keyName, password: keyPassword }).strict();
const createBuildBody = z.object({
  subscriptionId: uuid,
  version: z.string().min(1).max(40),
  variant: z.enum(['full', 'client']),
  android: z.enum(['12+', '11', '9-10', '8', '7', 'unknown']),
  keyId: uuid,
  consents: z.object({ version: z.string().min(1).max(32), accepted: z.array(z.literal(true)).length(3) }).strict(),
  notify: z.boolean(),
}).strict();
const backupBody = z.object({ password: z.string().max(128).optional() }).strict().optional();

/** niepoprawny UUID w ścieżce = ten sam 404 co nieistniejący zasób (bez błędu bazy i bez rozróżniania) */
function idOr404(v: unknown, code: string): string {
  const r = uuid.safeParse(v);
  if (!r.success) throw new ProblemError(404, code, 'Not found');
  return r.data;
}
const noContent = (reply: FastifyReply) => reply.status(204).send();

/** osoba wskazana w żądaniu: `?subscriptionId=` albo `subscriptionId` w ciele JSON (upload multipart wskazuje ją w polach formularza; sprawdza ją tam serwis) */
function namedPerson(req: FastifyRequest): string | undefined {
  const fromQuery = uuid.safeParse((req.query as { subscriptionId?: unknown } | undefined)?.subscriptionId);
  if (fromQuery.success) return fromQuery.data;
  const body = req.body;
  const fromBody = uuid.safeParse(body && typeof body === 'object' && !Buffer.isBuffer(body) ? (body as { subscriptionId?: unknown }).subscriptionId : undefined);
  return fromBody.success ? fromBody.data : undefined;
}

/**
 * Wszystkie trasy `/v1/me/aaps*` są za bramką regionu: osoba, której region danych nie ma funkcji `aaps_build`, dostaje 403 `feature_not_in_region`
 * (services/region-features.ts). Bramka to hook zakresu, w którym rejestrowane są trasy, więc trasa dopisana do `aapsRoutes` jej nie ominie;
 * `test/integration/region-aaps.test.ts` przechodzi po tablicy tras, żeby tak zostało.
 */
export async function registerAapsRoutes(app: FastifyInstance, ctx: Ctx) {
  await app.register(async (scope) => {
    scope.addHook('preHandler', async (req) => {
      await assertRegionFeature(ctx.db, principalOf(req).accountId, 'aaps_build', namedPerson(req));
    });
    await aapsRoutes(scope, ctx);
  });
}

async function aapsRoutes(app: FastifyInstance, ctx: Ctx) {
  const acc = (req: Parameters<typeof principalOf>[0]) => principalOf(req).accountId;
  /** kontekst osoby w trasach po ID: opcjonalne ?subscriptionId= (zasób innej osoby tego samego konta = 404) */
  const person = (req: { query?: unknown }) => parse(subQuery, req.query ?? {}).subscriptionId;
  // generowanie i wgrywanie kluczy to kosztowna KDF (CPU): limit NA KONTO (sesja jest już rozpoznana w hooku zakresu), nie na adres IP
  // Limit generowania/wgrywania kluczy na KONTO (KDF jest kosztowny). Liczony w procesie, po uwierzytelnieniu (plugin rate-limit działa przed nim, więc nie zna konta).
  const keyHits = new Map<string, number[]>();
  const KEY_WINDOW_MS = 10 * 60_000;
  const keyRate = (accountId: string) => {
    const now = ctx.clock.now().getTime();
    const hits = (keyHits.get(accountId) ?? []).filter((t) => t > now - KEY_WINDOW_MS);
    if (hits.length >= ctx.config.aaps.keyRateMax) {
      keyHits.set(accountId, hits);
      throw new ProblemError(429, 'rate_limited', 'Too many key operations – try again later', { retryAfterSeconds: Math.max(1, Math.ceil((hits[0]! + KEY_WINDOW_MS - now) / 1000)) });
    }
    hits.push(now);
    keyHits.set(accountId, hits);
    if (keyHits.size > 5000) for (const [k, v] of keyHits) if (!v.some((t) => t > now - KEY_WINDOW_MS)) keyHits.delete(k);
  };

  app.get('/v1/me/aaps', async (req) => getState(ctx, acc(req), parse(subQuery, req.query ?? {}).subscriptionId));
  app.get('/v1/me/aaps/builder', async () => builderInfo(ctx));
  app.get('/v1/me/aaps/versions', async () => getVersions(ctx));
  app.post('/v1/me/aaps/versions/refresh', async (_req, reply) => {
    try { return await refreshVersions(ctx, aapsOf(ctx).versions); } catch (e) {
      if (e instanceof ProblemError && e.code === 'refresh_throttled') reply.header('retry-after', String(e.extra.retryAfterSeconds ?? 60));
      throw e;
    }
  });

  app.get('/v1/me/aaps/builds', async (req) => listBuilds(ctx, acc(req), parse(subQuery, req.query ?? {}).subscriptionId));
  app.get('/v1/me/aaps/builds/:id', async (req) => getBuild(ctx, acc(req), idOr404((req.params as { id: string }).id, 'aaps_build_not_found'), person(req)));

  // zlecenie buildu: ostry limit per sesja (RATE_LIMIT_AUTH_MAX w RATE_LIMIT_STRICT_WINDOW); dzienny limit buildów konta jest osobno w serwisie
  app.post('/v1/me/aaps/builds', { config: { rateLimit: { max: ctx.config.rateLimit.authMax, timeWindow: ctx.config.rateLimit.strictWindow } } }, async (req, reply) => {
    const accountId = acc(req);
    const body = parse(createBuildBody, req.body);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/aaps/builds', key, body, required: true }, async () => ({ status: 201, body: await createBuild(ctx, accountId, body) }));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.delete('/v1/me/aaps/builds/:id', async (req, reply) => {
    await cancelBuild(ctx, acc(req), idOr404((req.params as { id: string }).id, 'aaps_build_not_found'), person(req));
    return noContent(reply);
  });

  app.post('/v1/me/aaps/builds/:id/download', async (req) => issueApkDownload(ctx, acc(req), idOr404((req.params as { id: string }).id, 'aaps_build_not_found'), person(req)));

  app.post('/v1/me/aaps/keys', async (req, reply) => {
    const accountId = acc(req);
    keyRate(accountId);
    const body = parse(createKeyBody, req.body);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/aaps/keys', key, body, required: false }, async () => ({ status: 201, body: await createKey(ctx, accountId, body) }));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.post('/v1/me/aaps/keys/upload', async (req, reply) => {
    const accountId = acc(req);
    keyRate(accountId);
    const mp = parseMultipart((req.body as Buffer | undefined) ?? Buffer.alloc(0), req.headers['content-type']);
    const fields = parse(createKeyBody, { subscriptionId: mp.fields.subscriptionId, name: mp.fields.name, password: mp.fields.password });
    const file = mp.files.file;
    if (!file || file.data.length === 0) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'file', code: 'required', message: 'A keystore file is required' }] });
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/aaps/keys/upload', key, body: { ...fields, fileSha256: createHash('sha256').update(file.data).digest('hex') }, required: false },
      async () => ({ status: 201, body: await uploadKey(ctx, accountId, fields, file.data) }));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.post('/v1/me/aaps/keys/:id/backup', async (req) => {
    const b = parse(backupBody, req.body === undefined || req.body === null ? undefined : req.body);
    return issueKeyBackup(ctx, acc(req), idOr404((req.params as { id: string }).id, 'aaps_key_not_found'), b?.password, person(req));
  });

  app.delete('/v1/me/aaps/keys/:id', async (req, reply) => {
    await deleteKey(ctx, acc(req), idOr404((req.params as { id: string }).id, 'aaps_key_not_found'), person(req));
    return noContent(reply);
  });

  app.delete('/v1/me/aaps/files/:buildId', async (req, reply) => {
    await deleteFile(ctx, acc(req), idOr404((req.params as { buildId: string }).buildId, 'aaps_build_not_found'), person(req));
    return noContent(reply);
  });
  app.delete('/v1/me/aaps/files', async (req, reply) => {
    await deleteAllFiles(ctx, acc(req), parse(subQuery, req.query ?? {}).subscriptionId);
    return noContent(reply);
  });
}

/** Pobranie po jednorazowym tokenie – bez sesji (kod QR otwiera link na telefonie). Token = autoryzacja; ważny ~10 min, użyty raz. */
export async function registerAapsPublicRoutes(app: FastifyInstance, ctx: Ctx) {
  // HEAD (skanery linków, komunikatory) nigdy nie zużywa tokenu: sprawdza tylko, czy link jest jeszcze ważny
  app.head('/v1/aaps/downloads/:token', async (req, reply) => {
    const ok = await peekDownload(ctx, String((req.params as { token: string }).token));
    reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
    return reply.status(ok ? 200 : 404).send();
  });
  app.get('/v1/aaps/downloads/:token', async (req, reply) => {
    let r;
    try { r = await redeemDownload(ctx, String((req.params as { token: string }).token)); } catch (e) {
      // przeglądarka (Accept: text/html) dostaje czytelną stronę we froncie zamiast surowego JSON-a; klient API nadal problem+json `download_expired`
      if (e instanceof ProblemError && e.code === 'download_expired' && /\btext\/html\b/i.test(String(req.headers.accept ?? ''))) {
        return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').redirect(`${ctx.config.appUrl.replace(/\/+$/, '')}/aaps?download=expired`, 303);
      }
      throw e;
    }
    reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
    const safeName = r.fileName.replace(/[^A-Za-z0-9._-]/g, '_');
    reply.header('content-disposition', `attachment; filename="${safeName}"`);
    if (r.kind === 'key') return reply.header('content-type', 'application/x-pkcs12').header('content-length', String(r.body.length)).send(r.body);
    if (/^[0-9a-f]{64}$/.test(r.sha256)) reply.header('digest', `sha-256=${Buffer.from(r.sha256, 'hex').toString('base64')}`);
    return reply.header('content-type', 'application/vnd.android.package-archive').header('content-length', String(r.size)).send(r.stream);
  });
}

export async function registerAapsAdminRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/v1/admin/aaps/build-window', async () => windowAdminView(await getBuildWindow(ctx), ctx.clock.now()));
  app.put('/v1/admin/aaps/build-window', async (req) => windowAdminView(await setBuildWindow(ctx, principalOf(req).accountId, req.body), ctx.clock.now()));
}
