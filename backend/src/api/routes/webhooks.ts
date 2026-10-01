import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { ingestWebhook } from '../../services/webhooks.js';
import { ProblemError } from '../../services/errors.js';

export async function registerWebhookRoutes(app: FastifyInstance, ctx: Ctx) {
  // Jedyny endpoint webhooków. Odpowiada szybko: podpis -> zapis -> enqueue -> 200. Przetwarzanie w workerze.
  app.post('/v1/webhooks/stripe', { config: { rateLimit: false } }, async (req, reply) => {
    const raw: Buffer | undefined = (req as any).rawBody;
    if (!raw || raw.length === 0) throw new ProblemError(400, 'empty_body', 'Empty body');
    const sig = req.headers['stripe-signature'];
    const res = await ingestWebhook(ctx, raw, Array.isArray(sig) ? sig[0] : sig);
    if (res.kind === 'bad_signature') throw new ProblemError(400, 'invalid_signature', 'Webhook signature verification failed');
    if (res.kind === 'bad_payload') throw new ProblemError(400, 'invalid_payload', 'Malformed event');
    return reply.status(200).send({ received: true, duplicate: res.kind === 'duplicate' });
  });
}
