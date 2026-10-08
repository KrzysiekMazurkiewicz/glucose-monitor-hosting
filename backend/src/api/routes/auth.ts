import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import {
  consumeEmailVerification, consumeEmailVerificationCode, consumeMagicLink, createAccount, issueToken, loginWithPassword, logout, requestMagicLink, resendEmailVerification,
} from '../../services/auth.js';
import { registrationLocale } from '../../i18n/locale-prefs.js';
import { adminLoginBody, loginBody, magicLinkBody, magicVerifyBody, signupBody, verifyCodeBody } from '../schemas.js';
import { principalOf } from '../app.js';
import { clearSessionCookies, issueCsrf, peekSessionAccount, startSession } from '../session.js';
import { accountThrottle } from '../account-throttle.js';
import { ipKey } from '../rate-budgets.js';

export async function registerAuthRoutes(app: FastifyInstance, ctx: Ctx, requireValidSession: (r: FastifyRequest) => Promise<void>) {
  const rl = ctx.config.rateLimit;
  // ostre trasy PRZED uwierzytelnieniem (rejestracja, logowanie, magic link): RATE_LIMIT_AUTH_MAX w RATE_LIMIT_STRICT_WINDOW, klucz ZAWSZE per IP (ipKey):
  // domyślny klucz budżetów dawał każdemu żądaniu z wymyślonym cookie gh_session albo nagłówkiem Bearer własny licznik, więc limit prób nie działał
  const strict = { rateLimit: { max: rl.authMax, timeWindow: rl.strictWindow, keyGenerator: ipKey } };
  // logowanie klienta i admina mają wspólny licznik per e-mail
  const loginPerAccount = accountThrottle(app, { scope: 'login', max: rl.loginAccountMax, timeWindow: rl.accountWindow, count: 'failures' });
  const magicLinkPerAccount = accountThrottle(app, { scope: 'magic-link', max: rl.magicLinkAccountMax, timeWindow: rl.accountWindow, count: 'attempts' });

  // double-submit: GET ustawia cookie gh_csrf (nie httpOnly) i zwraca ten sam token; dalsze POST/PUT/PATCH/DELETE z cookie sesji niosą go w X-CSRF-Token
  app.get('/v1/auth/csrf', async (req, reply) => issueCsrf(ctx, req, reply));
  app.post('/v1/signup', { config: strict }, async (req, reply) => {
    const b = signupBody.parse(req.body);
    // the language of the account: what the client sent, else Accept-Language, else the country, else English; the country completes a bare language here and never later
    const locale = registrationLocale({ locale: b.locale, country: b.country, acceptLanguage: req.headers['accept-language'] });
    const acc = await createAccount(ctx, { email: b.email, password: b.password, locale, timezone: b.timezone, consents: b.consents, country: b.country });
    // adres niepotwierdzony: sesja wystarcza na kreator i ponowne wysłanie linku; płatność dopiero po kliknięciu linku z maila (AUD-001).
    // Ten sam kształt także, gdy rejestracja przejęła niepotwierdzone konto na ten adres (createAccount)
    return reply.status(201).send({ accountId: acc.id, emailVerified: false, session: startSession(ctx, reply, issueToken(ctx, acc, false, 'signup')) });
  });
  app.post('/v1/auth/login', { config: strict, ...loginPerAccount }, async (req, reply) => {
    const b = loginBody.parse(req.body);
    return { session: startSession(ctx, reply, await loginWithPassword(ctx, b.email, b.password)) };
  });
  app.post('/v1/auth/magic-link', { config: strict, ...magicLinkPerAccount }, async (req, reply) => {
    await requestMagicLink(ctx, magicLinkBody.parse(req.body).email);
    return reply.status(202).send({ accepted: true }); // zawsze to samo – brak enumeracji kont
  });
  app.post('/v1/auth/magic-link/verify', { config: strict }, async (req, reply) => ({ session: startSession(ctx, reply, await consumeMagicLink(ctx, magicVerifyBody.parse(req.body).token)) }));
  // link z maila „potwierdź adres”: potwierdza adres i loguje (nowa sesja; sesje sprzed potwierdzenia przestają działać). Sesja rejestracji tego konta
  // w tej przeglądarce (opcjonalna, bez CSRF) zachowuje hasło; bez niej `passwordReset` i front prosi o nowe hasło
  app.post('/v1/auth/verify-email', { config: strict }, async (req, reply) => {
    const r = await consumeEmailVerification(ctx, magicVerifyBody.parse(req.body).token, await peekSessionAccount(ctx, req));
    return { session: startSession(ctx, reply, r), passwordReset: r.passwordReset };
  });
  // kod z tego samego maila wpisany w kreatorze (sesja rejestracji): potwierdza adres bez utraty hasła
  app.post('/v1/auth/verify-email/code', { config: strict, preHandler: requireValidSession }, async (req, reply) => (
    { session: startSession(ctx, reply, await consumeEmailVerificationCode(ctx, principalOf(req).accountId, verifyCodeBody.parse(req.body).code)) }
  ));
  app.post('/v1/auth/verify-email/resend', { config: strict, preHandler: requireValidSession }, async (req, reply) => {
    await resendEmailVerification(ctx, principalOf(req).accountId);
    return reply.status(202).send({ accepted: true });
  });
  app.post('/v1/auth/logout', { preHandler: requireValidSession }, async (req, reply) => {
    await logout(ctx, principalOf(req).accountId); // token_version+1: wszystkie urządzenia
    clearSessionCookies(ctx, reply);
    return reply.status(204).send();
  });
  app.post('/v1/admin/login', { config: strict, ...loginPerAccount }, async (req, reply) => {
    const b = adminLoginBody.parse(req.body);
    return { session: startSession(ctx, reply, await loginWithPassword(ctx, b.email, b.password, b.totp, true)) };
  });
}
