import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { consumeMagicLink, createAccount, issueToken, loginWithPassword, logout, requestMagicLink } from '../../services/auth.js';
import { adminLoginBody, loginBody, magicLinkBody, magicVerifyBody, signupBody } from '../schemas.js';
import { principalOf } from '../app.js';

export async function registerAuthRoutes(app: FastifyInstance, ctx: Ctx, requireValidSession: (r: FastifyRequest) => Promise<void>) {
  const strict = { rateLimit: { max: ctx.config.rateLimit.authMax, timeWindow: ctx.config.rateLimit.window } };
  const session = (x: { token: string; expiresAt: Date }) => ({ token: x.token, tokenType: 'Bearer', expiresAt: x.expiresAt });

  app.post('/v1/signup', { config: strict }, async (req, reply) => {
    const b = signupBody.parse(req.body);
    const acc = await createAccount(ctx, { email: b.email, password: b.password, locale: b.locale, timezone: b.timezone, consents: b.consents });
    return reply.status(201).send({ accountId: acc.id, session: session(issueToken(ctx, acc, false)) });
  });
  app.post('/v1/auth/login', { config: strict }, async (req) => {
    const b = loginBody.parse(req.body);
    return { session: session(await loginWithPassword(ctx, b.email, b.password)) };
  });
  app.post('/v1/auth/magic-link', { config: strict }, async (req, reply) => {
    await requestMagicLink(ctx, magicLinkBody.parse(req.body).email);
    return reply.status(202).send({ accepted: true }); // zawsze to samo – brak enumeracji kont
  });
  app.post('/v1/auth/magic-link/verify', { config: strict }, async (req) => ({ session: session(await consumeMagicLink(ctx, magicVerifyBody.parse(req.body).token)) }));
  app.post('/v1/auth/logout', { preHandler: requireValidSession }, async (req, reply) => {
    await logout(ctx, principalOf(req).accountId);
    return reply.status(204).send();
  });
  app.post('/v1/admin/login', { config: strict }, async (req) => {
    const b = adminLoginBody.parse(req.body);
    return { session: session(await loginWithPassword(ctx, b.email, b.password, b.totp, true)) };
  });
}
