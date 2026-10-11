import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import {
  consumeEmailVerification, consumeEmailVerificationCode, consumeMagicLink, createAccount, issueToken, loginWithPassword, logout, requestMagicLink, resendEmailVerification,
} from '../../services/auth.js';
import { registrationLocale } from '../../i18n/locale-prefs.js';
import { appLogin, appLogout, appRefresh } from '../../services/app-auth.js';
import { pairCaregiver, previewPairing } from '../../services/app-pairing.js';
import { adminLoginBody, appLoginBody, appPairBody, appPairCheckBody, appRefreshBody, loginBody, magicLinkBody, magicVerifyBody, signupBody, verifyCodeBody } from '../schemas.js';
import { principalOf } from '../app.js';
import { clearSessionCookies, issueCsrf, peekSessionAccount, resolvePrincipal, startSession } from '../session.js';
import { accountLimiter, accountThrottle, bodyEmail } from '../account-throttle.js';
import { ipKey, keyAddress } from '../rate-budgets.js';
import { ProblemError } from '../../services/errors.js';

export async function registerAuthRoutes(app: FastifyInstance, ctx: Ctx, requireValidSession: (r: FastifyRequest) => Promise<void>) {
  const rl = ctx.config.rateLimit;
  // ostre trasy PRZED uwierzytelnieniem (rejestracja, logowanie, magic link): RATE_LIMIT_AUTH_MAX w RATE_LIMIT_STRICT_WINDOW, klucz ZAWSZE per IP (ipKey):
  // domyślny klucz budżetów dawał każdemu żądaniu z wymyślonym cookie gh_session albo nagłówkiem Bearer własny licznik, więc limit prób nie działał
  const strict = { rateLimit: { max: rl.authMax, timeWindow: rl.strictWindow, keyGenerator: ipKey } };
  // logowanie klienta i admina mają wspólny licznik porażek per e-mail; logowanie admina rozstrzyga blokadę samo (niżej)
  const loginPerAccount = accountLimiter(app, { scope: 'login', max: rl.loginAccountMax, timeWindow: rl.accountWindow, count: 'failures' });
  // złe kody TOTP przy poprawnym haśle admina, ten sam limit i okno: zgadywanie kodu przez kogoś, kto zna hasło
  const adminCodePerAccount = accountLimiter(app, { scope: 'admin-totp', max: rl.loginAccountMax, timeWindow: rl.accountWindow, count: 'failures' });
  // magic link per konto i adres (AUD-054): prośby z jednego adresu nie odcinają od linku właściciela skrzynki, który prosi z innego
  const magicLinkPerAccount = accountThrottle(app, {
    scope: 'magic-link', max: rl.magicLinkAccountMax, timeWindow: rl.accountWindow, count: 'attempts',
    key: (req) => { const email = bodyEmail(req); return email ? `${email} ${keyAddress(req.ip)}` : null; },
  });
  // magic link per adres e-mail (R2B-2): górny pułap maili na jedną skrzynkę, niezależny od IP i od tego, czy konto istnieje (klucz to sam znormalizowany e-mail,
  // 20 na godzinę). Idzie PO limicie per konto i adres: preHandlery wykonują się po kolei, a pierwszy 429 przerywa, więc prośba odrzucona tamtym limitem (i bez maila)
  // tego pułapu nie zużywa. 429 ma ten sam kształt co tamten, więc odpowiedź nie zdradza ani istnienia konta, ani tego, który limit zadziałał
  const magicLinkPerEmail = accountThrottle(app, { scope: 'magic-link-email', max: rl.magicLinkEmailMax, timeWindow: rl.magicLinkEmailWindow, count: 'attempts' });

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
  app.post('/v1/auth/login', { config: strict, ...loginPerAccount.hooks }, async (req, reply) => {
    const b = loginBody.parse(req.body);
    return { session: startSession(ctx, reply, await loginWithPassword(ctx, b.email, b.password)) };
  });
  app.post('/v1/auth/magic-link', {
    config: strict,
    preHandler: [magicLinkPerAccount.preHandler, magicLinkPerEmail.preHandler],
    onSend: [magicLinkPerAccount.onSend, magicLinkPerEmail.onSend],
  }, async (req, reply) => {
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
  // każda ważna sesja, także telefon opiekuna (B8: requireValidSession go nie wpuszcza, a wylogować się musi móc)
  const anySession = async (req: FastifyRequest) => { req.principal = await resolvePrincipal(ctx, req); };
  app.post('/v1/auth/logout', { preHandler: anySession }, async (req, reply) => {
    const p = principalOf(req);
    // token aplikacji mobilnej: tylko ten telefon (B3a); przeglądarka: token_version+1 = wszystkie sesje przeglądarek konta, telefony zostają
    if (p.via === 'app' && p.deviceId) await appLogout(ctx, p.deviceId);
    else await logout(ctx, p.accountId);
    clearSessionCookies(ctx, reply);
    return reply.status(204).send();
  });

  // aplikacja mobilna (plan-mobile.md, B3a): logowanie hasłem z tymi samymi regułami i limitami co POST /v1/auth/login (per IP i licznik porażek per e-mail)
  app.post('/v1/app/auth/login', { config: strict, ...loginPerAccount.hooks }, async (req, reply) => {
    const b = appLoginBody.parse(req.body);
    reply.header('cache-control', 'no-store');
    return appLogin(ctx, b.email, b.password, b.device);
  });
  // telefon opiekuna (plan-mobile.md B8): kod od właściciela zamiast hasła – podgląd (czyja rodzina, jako kto) i połączenie; ostry limit per IP jak logowanie
  // (kod ma 50 bitów i żyje godzinę: zgadywanie nie ma szans), błędny kod zawsze 404 `pairing_code_invalid`
  app.post('/v1/app/pair/check', { config: strict }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return previewPairing(ctx, appPairCheckBody.parse(req.body).code);
  });
  app.post('/v1/app/pair', { config: strict }, async (req, reply) => {
    const b = appPairBody.parse(req.body);
    reply.header('cache-control', 'no-store');
    return reply.status(201).send(await pairCaregiver(ctx, b.code, b.device));
  });
  // odświeżanie co ~15 min z każdego telefonu: osobny, wyższy limit per IP (rodzina za jednym NAT-em ma kilka telefonów)
  const refreshLimit = { rateLimit: { max: Math.max(60, rl.authMax), timeWindow: rl.strictWindow, keyGenerator: ipKey } };
  app.post('/v1/app/auth/refresh', { config: refreshLimit }, async (req, reply) => {
    const b = appRefreshBody.parse(req.body);
    reply.header('cache-control', 'no-store');
    return appRefresh(ctx, b.refreshToken);
  });
  // AUD-054: wyczerpany licznik porażek (wspólny z logowaniem klienta, więc wyczerpie go każdy, kto zna e-mail) nie zamyka właściciela panelu. Hasło i kod
  // są wtedy i tak sprawdzane, a przechodzi tylko komplet; każda porażka dostaje ten sam 429 co dotąd po tej samej pracy (argon2, te same operacje na
  // licznikach), więc blokada nie zdradza, czy hasło było dobre. Kod zgadywany przy poprawnym haśle liczy adminCodePerAccount; po jego wyczerpaniu kod
  // nie jest sprawdzany wcale
  app.post('/v1/admin/login', { config: strict, onSend: loginPerAccount.hooks.onSend }, async (req, reply) => {
    const locked = await loginPerAccount.exceeded(req);
    const b = adminLoginBody.parse(req.body);
    const codeLocked = await adminCodePerAccount.exceeded(req);
    try {
      return { session: startSession(ctx, reply, await loginWithPassword(ctx, b.email, b.password, codeLocked ? undefined : b.totp, true)) };
    } catch (e) {
      const badCode = e instanceof ProblemError && e.code === 'totp_required';
      // jedna operacja na liczniku kodów w każdej porażce; +1 tylko za kod naprawdę sprawdzony
      await (badCode && !codeLocked ? adminCodePerAccount.hit(req) : adminCodePerAccount.exceeded(req));
      if (!(e instanceof ProblemError) || e.status !== 401) throw e;
      throw locked ?? (badCode && codeLocked ? codeLocked : e);
    }
  });
}
