import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { appLogout, getAppDevice, updateAppDevice } from '../../services/app-auth.js';
import { authenticateLive, getLiveView, issueLiveToken, liveBearerToken, revokeLiveToken } from '../../services/app-live.js';
import { touchLiveFetch } from '../../services/app-devices.js';
import { actFromApp, lastPhoneTest, sendPhoneTestAlarm } from '../../services/alerts.js';
import { ProblemError } from '../../services/errors.js';
import { appAlertAct, appDevicePatch } from '../schemas.js';
import { principalOf } from '../app.js';
import { ipKey } from '../rate-budgets.js';
import { resolvePrincipal } from '../session.js';

/**
 * Trasy telefonu z aplikacją mobilną z ważną sesją telefonu (plan-mobile.md, B3a); logowanie i odświeżanie są w routes/auth.ts (bez sesji).
 * Zakres w app.ts wymaga tokenu `gha1.` (requireApp): sesja przeglądarki dostaje 403 `app_session_required`.
 */
export async function registerAppRoutes(app: FastifyInstance, ctx: Ctx) {
  const deviceOf = (req: Parameters<typeof principalOf>[0]) => {
    const p = principalOf(req);
    if (!p.deviceId) throw new ProblemError(403, 'app_session_required', 'This route is for the mobile app');
    return p.deviceId;
  };
  app.post('/v1/app/auth/logout', async (req, reply) => {
    await appLogout(ctx, deviceOf(req));
    return reply.status(204).send();
  });
  // ten telefon i wynik ostatniego alarmu testowego na nim (ekran „Ten telefon”)
  app.get('/v1/app/device', async (req) => {
    const deviceId = deviceOf(req);
    const d = await getAppDevice(ctx, deviceId);
    return { ...d, lastTest: await lastPhoneTest(ctx, principalOf(req).accountId, deviceId) };
  });
  app.put('/v1/app/device', async (req) => updateAppDevice(ctx, deviceOf(req), appDevicePatch.parse(req.body ?? {})));
  // token podglądu na blokadzie i w widżecie (A9): wydaje go tylko sesja telefonu; trafia do usługi telefonu, nie do aplikacji
  app.post('/v1/app/device/live-token', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return issueLiveToken(ctx, deviceOf(req));
  });
  app.delete('/v1/app/device/live-token', async (req, reply) => {
    await revokeLiveToken(ctx, deviceOf(req));
    return reply.status(204).send();
  });
  // alarmy na telefonie (B6/B7): alarm testowy tylko na push odbiorcy tego telefonu i „Zajmuję się” / „Drzemka” / „Cofnij” z ekranu alarmu w aplikacji
  app.post('/v1/app/device/test-alarm', async (req, reply) => {
    const deviceId = deviceOf(req);
    return reply.status(202).send(await sendPhoneTestAlarm(ctx, principalOf(req).accountId, deviceId));
  });
  // telefon opiekuna (B8): kliknięcie podpisane jego odbiorcą, nie właścicielem
  app.post<{ Params: { id: string } }>('/v1/app/alerts/:id/act', async (req, reply) => {
    deviceOf(req);
    reply.header('cache-control', 'no-store');
    const p = principalOf(req);
    return actFromApp(ctx, p.accountId, req.params.id, appAlertAct.parse(req.body ?? {}).action, p.caregiver?.recipientId ?? null);
  });
}

/**
 * GET /v1/app/live (A9): lekki skrót cukru wszystkich osób konta dla stałego powiadomienia i widżetu. Przyjmuje token podglądu `ghl1.` (usługa telefonu)
 * albo sesję telefonu `gha1.`; sesja przeglądarki dostaje 403 `app_session_required`. Bez bramki ekranu planu, jak GET /v1/me/glucose (ekran Start).
 * Rejestrowana poza zakresem tras klienta: token podglądu nie jest sesją i nie wpuszcza nigdzie indziej.
 */
export async function registerAppLiveRoutes(app: FastifyInstance, ctx: Ctx) {
  // usługa pyta co ok. minutę; limit per token (skrót, nie sam token) z zapasem na ponowienia, bez tokenu per IP
  const liveKey = (req: FastifyRequest) => {
    const t = liveBearerToken(req.headers.authorization);
    return t ? `live:${createHash('sha256').update(t).digest('hex').slice(0, 24)}` : ipKey(req);
  };
  const liveLimit = { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: liveKey } };
  app.get('/v1/app/live', { config: liveLimit }, async (req, reply) => {
    const token = liveBearerToken(req.headers.authorization);
    let accountId: string;
    let deviceId: string | undefined;
    if (token) {
      ({ accountId, deviceId } = await authenticateLive(ctx, token));
    } else {
      const p = await resolvePrincipal(ctx, req);
      if (p.via !== 'app') throw new ProblemError(403, 'app_session_required', 'This route is for the mobile app');
      accountId = p.accountId;
      deviceId = p.deviceId;
    }
    // panel WWW pokazuje, kiedy telefon ostatnio pobrał dane, kiedy dotarł do niego push i jego zgody (nagłówek X-GH-Phone)
    if (deviceId) await touchLiveFetch(ctx, deviceId, req.headers['x-gh-phone']);
    const view = await getLiveView(ctx, accountId);
    reply.header('cache-control', 'private, no-store').header('etag', view.etag);
    if (req.headers['if-none-match'] === view.etag) return reply.status(304).send();
    return { serverTime: ctx.clock.now().toISOString(), items: view.items };
  });
}
