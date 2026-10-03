import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../ctx.js';
import { listHostBackups, requestHostBackupDelete, requestHostBackupRun } from '../../backup/host-requests.js';
import { principalOf } from '../app.js';

const confirmBody = z.object({ confirm: z.literal(true) }).strict();

/** Trasy panelu backupów hosta. Ta sama sesja admina z 2FA co reszta /v1/admin (CSRF przy cookie robi resolvePrincipal). */
export async function registerAdminBackupRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/v1/admin/backups', async () => listHostBackups(ctx));
  app.post('/v1/admin/backups/run', async (req, reply) => {
    const out = await requestHostBackupRun(ctx, principalOf(req).accountId);
    return reply.status(202).send(out);
  });
  app.delete('/v1/admin/backups/:id', async (req, reply) => {
    confirmBody.parse(req.body ?? {});
    const id = z.object({ id: z.string() }).parse(req.params).id;
    const out = await requestHostBackupDelete(ctx, principalOf(req).accountId, id);
    return reply.status(202).send(out);
  });
}
