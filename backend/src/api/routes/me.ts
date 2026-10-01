import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import {
  cancelSubscription, checkout, getSubscriptionView, listBackups, renew, requestAccountDeletion, requestInstanceRestart,
} from '../../services/customer.js';
import { withIdempotency } from '../../services/idempotency.js';
import { ProblemError } from '../../services/errors.js';
import { checkoutBody, deleteMeBody, renewBody } from '../schemas.js';
import { principalOf } from '../app.js';

const idemHeader = (h: unknown) => (Array.isArray(h) ? h[0] : (h as string | undefined));

/** Wszystkie trasy: account_id pochodzi WYŁĄCZNIE z sesji (nigdy z URL/body) – brak IDOR. */
export async function registerMeRoutes(app: FastifyInstance, ctx: Ctx) {
  // GET /v1/me jest zarejestrowane w app.ts (dostępne także dla admina z 2FA)
  app.get('/v1/me/subscription', async (req) => {
    const s = await getSubscriptionView(ctx, principalOf(req).accountId);
    if (!s) throw new ProblemError(404, 'subscription_not_found', 'No subscription');
    return s;
  });

  app.post('/v1/checkout', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = checkoutBody.parse(req.body);
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/checkout', key, body, required: true }, () => checkout(ctx, accountId, { ...body, idempotencyKey: key }));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.post('/v1/me/renew', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const body = renewBody.parse(req.body ?? {});
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/renew', key, body, required: true }, () => renew(ctx, accountId, body.method, key));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.post('/v1/me/cancel', async (req) => {
    const accountId = principalOf(req).accountId;
    await cancelSubscription(ctx, accountId, true);
    return getSubscriptionView(ctx, accountId);
  });
  app.post('/v1/me/resume', async (req) => {
    const accountId = principalOf(req).accountId;
    await cancelSubscription(ctx, accountId, false);
    return getSubscriptionView(ctx, accountId);
  });

  app.delete('/v1/me', async (req, reply) => {
    deleteMeBody.parse(req.body);
    const r = await requestAccountDeletion(ctx, principalOf(req).accountId);
    return reply.status(202).send({ accepted: true, deleteAfter: r.deleteAfter, note: 'Data will be erased after deleteAfter. Sessions have been revoked.' });
  });

  app.post('/v1/me/instance/restart', async (req, reply) => {
    const accountId = principalOf(req).accountId;
    const key = idemHeader(req.headers['idempotency-key']);
    const r = await withIdempotency(ctx, { scope: accountId, endpoint: 'POST /v1/me/instance/restart', key, body: {} }, () => requestInstanceRestart(ctx, accountId));
    if (r.replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(r.status).send(r.body);
  });

  app.get('/v1/me/backups', async (req) => listBackups(ctx, principalOf(req).accountId));
}
