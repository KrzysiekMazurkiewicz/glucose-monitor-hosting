import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { adminListAccounts, adminListInstances, adminListWebhooks, adminMarkPaymentRefunded, adminResolveWebhook, adminResume, adminRetryProvisioning, adminSuspend, adminUnsuspend } from '../../services/admin.js';
import { pageQuery, resolveBody, webhookListQuery } from '../schemas.js';
import { principalOf } from '../app.js';
import { z } from 'zod';

const idParam = z.object({ id: z.string().uuid() });
const numId = z.object({ id: z.coerce.number().int().positive() });

export async function registerAdminRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/v1/admin/accounts', async (req) => ({ items: await adminListAccounts(ctx, pageQuery.parse(req.query)) }));
  app.get('/v1/admin/instances', async (req) => adminListInstances(ctx, pageQuery.parse(req.query)));
  app.get('/v1/admin/webhooks', async (req) => {
    const q = webhookListQuery.parse(req.query);
    return { items: await adminListWebhooks(ctx, { status: q.status, limit: q.limit }) };
  });
  app.post('/v1/admin/webhooks/:id/resolve', async (req) => {
    const { id } = numId.parse(req.params);
    const b = resolveBody.parse(req.body);
    return adminResolveWebhook(ctx, principalOf(req).accountId, id, b.resolution, b.reason);
  });
  app.post('/v1/admin/subscriptions/:id/suspend', async (req) => adminSuspend(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
  app.post('/v1/admin/subscriptions/:id/resume', async (req) => adminResume(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
  app.post('/v1/admin/subscriptions/:id/unsuspend', async (req) => adminUnsuspend(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
  app.post('/v1/admin/payments/:id/mark-refunded', async (req) => adminMarkPaymentRefunded(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
  app.post('/v1/admin/subscriptions/:id/retry-provisioning', async (req) => adminRetryProvisioning(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
}
