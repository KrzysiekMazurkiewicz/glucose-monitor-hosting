import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { appLogout, getAppDevice, updateAppDevice } from '../../services/app-auth.js';
import { ProblemError } from '../../services/errors.js';
import { appDevicePatch } from '../schemas.js';
import { principalOf } from '../app.js';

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
  app.get('/v1/app/device', async (req) => getAppDevice(ctx, deviceOf(req)));
  app.put('/v1/app/device', async (req) => updateAppDevice(ctx, deviceOf(req), appDevicePatch.parse(req.body ?? {})));
}
