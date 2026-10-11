import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { careAlerts, careGlucose, careMePatch, careShifts, caregiverMe, updateCaregiverMe } from '../../services/care.js';
import { ProblemError } from '../../services/errors.js';
import { principalOf } from '../app.js';

/**
 * Trasy telefonu opiekuna (plan-mobile.md B8): zakres w app.ts wpuszcza tylko sesję telefonu sparowanego kodem (`caregiver`); ekran planu – careScreenGate.
 * Ekrany Dziś / Alarmy / Dyżury aplikacji czytają te same kształty co u właściciela, akcje na alarmach i telefon idą trasami /v1/app/*.
 */
export async function registerCareRoutes(app: FastifyInstance, ctx: Ctx) {
  const who = (req: Parameters<typeof principalOf>[0]) => {
    const p = principalOf(req);
    if (!p.caregiver) throw new ProblemError(403, 'caregiver_session_required', 'This route is for a caregiver phone');
    return { accountId: p.accountId, recipientId: p.caregiver.recipientId };
  };
  app.get('/v1/care/me', async (req) => {
    const w = who(req);
    return caregiverMe(ctx, w.accountId, w.recipientId);
  });
  app.patch('/v1/care/me', async (req) => {
    const w = who(req);
    return updateCaregiverMe(ctx, w.accountId, w.recipientId, careMePatch.parse(req.body ?? {}));
  });
  app.get('/v1/care/glucose', async (req) => careGlucose(ctx, who(req).accountId));
  app.get('/v1/care/alerts', async (req) => careAlerts(ctx, who(req).accountId));
  app.get('/v1/care/shifts', async (req) => careShifts(ctx, who(req).accountId));
}
