import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from '../crypto/password.js';
import { verifyTotp } from '../crypto/totp.js';
import { assertCountryOpen } from './account-country.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { enqueueEmail } from './outbox.js';
import { erasePendingSetup } from './retention.js';
import { emailVerificationUrl, loginPageUrl, magicLinkUrl } from './urls.js';

/** jak powstała sesja (claim `am`): `pwd` hasło, `email` link albo kod z maila (świeży dowód skrzynki), `signup` rejestracja */
export type AuthMethod = 'pwd' | 'email' | 'signup';
const AUTH_METHODS: readonly AuthMethod[] = ['pwd', 'email', 'signup'];

export interface Principal {
  accountId: string;
  role: 'customer' | 'admin';
  otp: boolean;
  /** `am` i `auth_time` (jak w OIDC) z tokenu; brak (token sprzed tej zmiany) = null i epoka – hasło bez obecnego zmienia tylko świeża sesja `email` (REAUTH_MINUTES) */
  am: AuthMethod | null;
  authAt: Date;
  /** skąd sesja: przeglądarka (JWT w cookie albo Bearer) albo telefon z aplikacją (token `gha1.`, plan-mobile.md B3a); brak = przeglądarka */
  via?: 'web' | 'app';
  /** telefon (app_devices.id) przy `via: 'app'` */
  deviceId?: string;
  /** telefon opiekuna sparowany kodem (plan-mobile.md B8): odbiorca alarmów, którym jest; taka sesja ma tylko /v1/app/* i /v1/care/* (bez /v1/me*) */
  caregiver?: { recipientId: string };
}

const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm8'; // wyrównanie czasu przy nieistniejącym koncie

export function issueToken(ctx: Ctx, acc: { id: string; role: string; token_version: number }, otp: boolean, am?: AuthMethod): { token: string; expiresAt: Date } {
  const iat = Math.floor(ctx.clock.now().getTime() / 1000);
  const ttl = acc.role === 'admin' ? 2 * 3600 : ctx.config.sessionTtlHours * 3600;
  const exp = iat + ttl;
  // noTimestamp usuwa `iat` z tokenu, więc chwilę logowania niesie `auth_time`
  const token = jwt.sign({ sub: acc.id, tv: acc.token_version, role: acc.role, otp, ...(am ? { am, auth_time: iat } : {}), iat, exp }, ctx.config.jwtSecret, { algorithm: 'HS256', noTimestamp: true });
  return { token, expiresAt: new Date(exp * 1000) };
}

/** Nagłówek `Authorization: Bearer …` (okres przejściowy). Błędy: 401 `unauthorized`. */
export async function authenticate(ctx: Ctx, bearer: string | undefined): Promise<Principal> {
  if (!bearer?.startsWith('Bearer ')) throw new ProblemError(401, 'unauthorized', 'Missing bearer token');
  return authenticateSession(ctx, bearer.slice(7), 'unauthorized');
}

/** Weryfikacja JWT sesji (z nagłówka Bearer albo z cookie `gh_session`) + zgodność z kontem (token_version, rola, brak usunięcia). `failCode` = kod 401. */
export async function authenticateSession(ctx: Ctx, token: string, failCode: 'unauthorized' | 'invalid_token'): Promise<Principal> {
  let claims: any;
  try {
    claims = jwt.verify(token, ctx.config.jwtSecret, { algorithms: ['HS256'], clockTimestamp: Math.floor(ctx.clock.now().getTime() / 1000) });
  } catch {
    throw new ProblemError(401, failCode, 'Invalid or expired token');
  }
  const r = await ctx.db.query('SELECT id, role, token_version, deleted_at, totp_enabled FROM accounts WHERE id=$1', [claims.sub]);
  const a = r.rows[0];
  if (!a || a.deleted_at || a.token_version !== claims.tv || a.role !== claims.role) throw new ProblemError(401, failCode, 'Session is no longer valid');
  return {
    accountId: a.id, role: a.role, otp: claims.otp === true && a.totp_enabled === true,
    am: AUTH_METHODS.includes(claims.am) ? claims.am : null, authAt: new Date(Number.isFinite(claims.auth_time) ? claims.auth_time * 1000 : 0),
  };
}

/**
 * Sam podpis (HS256) i termin JWT sesji wg zegara domeny, bez bazy – te same opcje co w authenticateSession. Klucz limitu żądań per sesja
 * (src/api/rate-budgets.ts, AUD-011): token, którego ten serwer nie podpisał, nie dostaje własnego licznika. Wylogowania ani usunięcia konta nie sprawdza.
 */
export function sessionTokenSigned(ctx: { config: Pick<Ctx['config'], 'jwtSecret'>; clock: Ctx['clock'] }, token: string): boolean {
  try {
    jwt.verify(token, ctx.config.jwtSecret, { algorithms: ['HS256'], clockTimestamp: Math.floor(ctx.clock.now().getTime() / 1000) });
    return true;
  } catch {
    return false;
  }
}

/** konto z poprawnym hasłem (argon2 także dla nieistniejącego konta – ten sam czas odpowiedzi); bez sprawdzania roli */
async function passwordAccount(ctx: Ctx, email: string, password: string) {
  const a = (await ctx.db.query('SELECT * FROM accounts WHERE lower(email)=lower($1) AND deleted_at IS NULL', [email])).rows[0];
  const ok = await verifyPassword(a?.password_hash ?? DUMMY_HASH, password);
  if (!a || !a.password_hash || !ok) throw new ProblemError(401, 'invalid_credentials', 'Invalid email or password');
  return a;
}

/**
 * Hasło klienta z regułami POST /v1/auth/login: admin tylko przez /v1/admin/login (2FA), konto z niepotwierdzonym adresem nie dostaje sesji (AUD-001).
 * Wspólne dla logowania w przeglądarce i w aplikacji mobilnej (POST /v1/app/auth/login), żeby reguły się nie rozjechały. Zwraca wiersz konta.
 */
export async function checkCustomerPassword(ctx: Ctx, email: string, password: string) {
  const a = await passwordAccount(ctx, email, password);
  if (a.role === 'admin') throw new ProblemError(401, 'invalid_credentials', 'Invalid email or password'); // admin tylko przez /v1/admin/login (2FA)
  // hasło ustawione przed potwierdzeniem adresu nie daje sesji (AUD-001): ktoś mógł zarejestrować cudzy adres; dopiero poprawne hasło dostaje ten kod
  if (!a.email_verified_at) throw new ProblemError(403, 'email_not_verified', 'Confirm your e-mail address first – use the link we sent, or sign in with an e-mail link');
  return a;
}

export async function loginWithPassword(ctx: Ctx, email: string, password: string, totp?: string, asAdmin = false) {
  if (asAdmin) {
    const a = await passwordAccount(ctx, email, password);
    if (a.role !== 'admin' || !a.totp_enabled || !a.totp_secret_enc) throw new ProblemError(401, 'invalid_credentials', 'Invalid email or password');
    const secret = ctx.secretBox.decrypt(a.totp_secret_enc, `accounts.totp:${a.id}`);
    const step = totp ? verifyTotp(secret, totp, ctx.clock.now()) : null;
    if (step === null || step <= Number(a.totp_last_step)) throw new ProblemError(401, 'totp_required', 'A valid one-time code is required');
    // anty-replay: krok zużywany atomowo
    const upd = await ctx.db.query('UPDATE accounts SET totp_last_step=$2 WHERE id=$1 AND totp_last_step < $2', [a.id, step]);
    if (upd.rowCount !== 1) throw new ProblemError(401, 'totp_required', 'A valid one-time code is required');
    await audit(ctx.db, ctx.clock.now(), { actorType: 'admin', actorId: a.id, action: 'admin.login' });
    return { account: a, ...issueToken(ctx, a, true, 'pwd') };
  }
  const a = await checkCustomerPassword(ctx, email, password);
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: a.id, action: 'customer.login', entityType: 'account', entityId: a.id });
  return { account: a, ...issueToken(ctx, a, false, 'pwd') };
}

export async function requestMagicLink(ctx: Ctx, email: string): Promise<void> {
  const a = (await ctx.db.query(`SELECT id, email, locale FROM accounts WHERE lower(email)=lower($1) AND deleted_at IS NULL AND role='customer'`, [email])).rows[0];
  if (!a) return; // brak enumeracji: odpowiedź zawsze 202
  const token = randomToken(32);
  const now = ctx.clock.now();
  await ctx.db.query('INSERT INTO magic_links(token_hash, account_id, expires_at) VALUES ($1,$2,$3)', [
    sha256Hex(token), a.id, new Date(now.getTime() + ctx.config.magicLinkTtlMinutes * 60_000),
  ]);
  await enqueueEmail(ctx.db, now, {
    to: a.email, template: 'magic_link',
    payload: { link: magicLinkUrl(ctx.config.magicLinkUrlTemplate, token), expiresInMinutes: ctx.config.magicLinkTtlMinutes, locale: a.locale },
  });
}

/**
 * Jednorazowy token magic-linku. Atomowo: `UPDATE … WHERE used_at IS NULL AND expires_at > now RETURNING` – równoległe verify tego samego tokenu
 * => dokładnie jedno trafia w wiersz, reszta dostaje odmowę. Przyczynę odmowy ustalamy dopiero PO nieudanym UPDATE (tylko odczyt):
 * `token_used` (już zużyty), `token_expired` (istnieje, niezużyty, po TTL), `invalid_token` (nieznany/uszkodzony/konto niedostępne).
 * Odpowiedzi nie zależą od istnienia konta (tokeny powstają wyłącznie dla istniejących kont klienta; brak enumeracji po e-mailu).
 */
export async function consumeMagicLink(ctx: Ctx, token: string) {
  const now = ctx.clock.now();
  const hash = sha256Hex(token);
  const r = await ctx.db.query(
    `UPDATE magic_links SET used_at=$2 WHERE token_hash=$1 AND used_at IS NULL AND expires_at > $2 RETURNING account_id`,
    [hash, now],
  );
  if (!r.rows[0]) {
    const ex = (await ctx.db.query('SELECT used_at FROM magic_links WHERE token_hash=$1', [hash])).rows[0];
    if (ex?.used_at) throw new ProblemError(401, 'token_used', 'This link has already been used');
    if (ex) throw new ProblemError(401, 'token_expired', 'This link has expired');
    throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  }
  const found = (await ctx.db.query('SELECT * FROM accounts WHERE id=$1 AND deleted_at IS NULL', [r.rows[0].account_id])).rows[0];
  if (!found || found.role !== 'customer') throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  // link przyszedł na adres konta: to też potwierdzenie adresu (pierwsze unieważnia hasło i sesje sprzed niego – jak link z innej przeglądarki)
  const { account: a } = await withTx(ctx.db, (tx) => confirmEmail(tx, found, now, false, 'magic_link'));
  await audit(ctx.db, now, { actorType: 'customer', actorId: a.id, action: 'customer.login', entityType: 'account', entityId: a.id });
  return { account: a, ...issueToken(ctx, a, false, 'email') };
}

/** link „potwierdź adres” jest ważny tyle godzin (skrzynkę klient bywa sprawdza dopiero następnego dnia) */
export const EMAIL_VERIFICATION_TTL_HOURS = 48;
/** kod z tego samego maila (6 cyfr, do wpisania w kreatorze) – krócej niż link, jak link logowania (MAGIC_LINK_TTL_MINUTES) */
export const VERIFICATION_CODE_TTL_MINUTES = 15;
/** błędnych kodów na konto (wszystkie maile razem, także po ponownej rejestracji na ten adres) – potem zostaje link: 5 prób na 10^6 kodów (OWASP ASVS 5.0 6.6.3) */
export const VERIFICATION_CODE_MAX_FAILURES = 5;
/** hasło bez obecnego zmienia tylko sesja z linku albo kodu z maila sprzed najwyżej tylu minut (świeży dowód skrzynki – jak reset hasła) */
export const REAUTH_MINUTES = 15;
const RESEND_GAP_MS = 60_000;
const RESEND_PER_HOUR = 5;

/** HMAC kodu z kluczem wyprowadzonym z sekretu serwera i powiązany z mailem (token_hash): sam skrót z bazy nie zdradza 6 cyfr */
function codeHash(ctx: Ctx, tokenHash: string, code: string): string {
  const key = createHmac('sha256', ctx.config.jwtSecret).update('email-verification-code').digest();
  return createHmac('sha256', key).update(`${tokenHash}:${code}`).digest('hex');
}

/** jednorazowy token (w bazie SHA-256), 6-cyfrowy kod (w bazie HMAC) i mail „potwierdź adres” – w treści tylko link i kod, bez danych osoby */
async function sendEmailVerification(ctx: Ctx, q: Queryable, a: { id: string; email: string; locale: string }, now: Date): Promise<void> {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await q.query('INSERT INTO email_verifications(token_hash, account_id, created_at, expires_at, code_hash) VALUES ($1,$2,$3,$4,$5)', [
    tokenHash, a.id, now, new Date(now.getTime() + EMAIL_VERIFICATION_TTL_HOURS * 3_600_000), codeHash(ctx, tokenHash, code),
  ]);
  await enqueueEmail(q, now, {
    to: a.email, template: 'email_verification',
    payload: {
      link: emailVerificationUrl(ctx.config.appUrl, token), expiresInHours: EMAIL_VERIFICATION_TTL_HOURS,
      code, codeExpiresInMinutes: VERIFICATION_CODE_TTL_MINUTES, locale: a.locale,
    },
  });
}

/** ile ms do następnego maila „potwierdź adres” tego konta (0 = można): najwyżej co RESEND_GAP_MS i RESEND_PER_HOUR na godzinę */
async function verificationMailWait(q: Queryable, accountId: string, now: Date): Promise<number> {
  const recent = (await q.query(
    `SELECT max(created_at) AS last, count(*) FILTER (WHERE created_at > $2)::int AS n FROM email_verifications WHERE account_id=$1`,
    [accountId, new Date(now.getTime() - 3_600_000)],
  )).rows[0] as { last: Date | null; n: number };
  const wait = recent.last ? RESEND_GAP_MS - (now.getTime() - recent.last.getTime()) : 0;
  if (wait > 0) return wait;
  return recent.n >= RESEND_PER_HOUR ? 3_600_000 : 0;
}

/**
 * Pierwsze potwierdzenie adresu: `email_verified_at` i podbity token_version (sesje sprzed potwierdzenia → 401, potwierdzający dostaje nową – OWASP:
 * nowy token przy zmianie uprawnień). `keepPassword`: potwierdza osoba, która ma i skrzynkę, i sesję z rejestracji TEGO konta (link otwarty w tej samej
 * przeglądarce albo kod z maila wpisany w kreatorze) – hasło zostaje. Inaczej (link z innej przeglądarki, magic link) nie wiadomo, kto ustawił hasło
 * (AUD-001, „pre-account hijacking”: Sudhodanan i Paverd, USENIX Security 2022): hasło znika razem z tym, co sesja sprzed potwierdzenia podpięła do
 * konta (erasePendingSetup), a klient ustawia nowe (PUT /v1/me/password, świeża sesja z linku). Kolejne potwierdzenia niczego nie zmieniają.
 * Wołający trzyma transakcję.
 */
async function confirmEmail(q: Queryable, a: { id: string; email_verified_at: Date | null }, now: Date, keepPassword: boolean, via: 'link' | 'code' | 'magic_link') {
  if (a.email_verified_at) return { account: a, passwordReset: false };
  const before = (await q.query('SELECT password_hash IS NOT NULL AS had FROM accounts WHERE id=$1 AND email_verified_at IS NULL FOR UPDATE', [a.id])).rows[0] as { had: boolean } | undefined;
  // równoległe potwierdzenie było pierwsze
  if (!before) return { account: (await q.query('SELECT * FROM accounts WHERE id=$1', [a.id])).rows[0], passwordReset: false };
  const u = (await q.query(
    `UPDATE accounts SET email_verified_at=$2, password_hash=CASE WHEN $3::boolean THEN password_hash END, token_version=token_version+1 WHERE id=$1 RETURNING *`,
    [a.id, now, keepPassword],
  )).rows[0];
  if (!keepPassword) await erasePendingSetup(q, a.id);
  const passwordReset = !keepPassword && before.had;
  await audit(q, now, { actorType: 'customer', actorId: a.id, action: 'account.email_verified', entityType: 'account', entityId: a.id, meta: { via, passwordReset } });
  return { account: u, passwordReset };
}

/**
 * POST /v1/auth/verify-email – jednorazowy token z maila „potwierdź adres”; te same odmowy co magic link (`token_used`, `token_expired`, `invalid_token`).
 * `sessionAccountId`: konto ważnej sesji tej przeglądarki (cookie albo Bearer, bez wymagania jej). To samo konto co w linku = ta sama przeglądarka
 * co rejestracja: hasło zostaje; inaczej `passwordReset` (gdy było hasło) i klient od razu ustawia nowe.
 */
export async function consumeEmailVerification(ctx: Ctx, token: string, sessionAccountId: string | null = null) {
  const now = ctx.clock.now();
  const hash = sha256Hex(token);
  const r = await ctx.db.query(
    `UPDATE email_verifications SET used_at=$2 WHERE token_hash=$1 AND used_at IS NULL AND expires_at > $2 RETURNING account_id`,
    [hash, now],
  );
  if (!r.rows[0]) {
    const ex = (await ctx.db.query('SELECT used_at FROM email_verifications WHERE token_hash=$1', [hash])).rows[0];
    if (ex?.used_at) throw new ProblemError(401, 'token_used', 'This link has already been used');
    if (ex) throw new ProblemError(401, 'token_expired', 'This link has expired');
    throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  }
  const found = (await ctx.db.query('SELECT * FROM accounts WHERE id=$1 AND deleted_at IS NULL', [r.rows[0].account_id])).rows[0];
  if (!found || found.role !== 'customer') throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  const { account: a, passwordReset } = await withTx(ctx.db, (tx) => confirmEmail(tx, found, now, sessionAccountId === found.id, 'link'));
  await audit(ctx.db, now, { actorType: 'customer', actorId: a.id, action: 'customer.login', entityType: 'account', entityId: a.id });
  return { account: a, passwordReset, ...issueToken(ctx, a, false, 'email') };
}

/**
 * POST /v1/auth/verify-email/code – kod z maila wpisany w kreatorze, w sesji rejestracji tego konta (czytanie poczty na innym urządzeniu nie kosztuje
 * hasła): potwierdza adres, hasło zostaje, nowa sesja. Działa tylko kod z ostatniego maila, VERIFICATION_CODE_TTL_MINUTES od wysłania (OWASP ASVS 5.0
 * 6.5.1, 6.6.2); 422 `verification_code_invalid` z `triesLeft`, a po VERIFICATION_CODE_MAX_FAILURES złych kodach 429 `verification_code_locked`
 * (zostaje link). Konto już potwierdzone: nowa sesja bez zmian.
 */
export async function consumeEmailVerificationCode(ctx: Ctx, accountId: string, input: string) {
  const now = ctx.clock.now();
  const code = input.replace(/[\s-]/g, '');
  const out = await withTx(ctx.db, async (tx) => {
    // blokada konta: równoległe próby nie przeskoczą limitu złych kodów
    const a = (await tx.query('SELECT * FROM accounts WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [accountId])).rows[0];
    if (!a || a.role !== 'customer') throw new ProblemError(401, 'invalid_token', 'Session is no longer valid');
    if (a.email_verified_at) return { account: a, verified: false };
    const failures = (await tx.query('SELECT coalesce(sum(code_failures), 0)::int AS n FROM email_verifications WHERE account_id=$1', [accountId])).rows[0].n as number;
    if (failures >= VERIFICATION_CODE_MAX_FAILURES) return { locked: true as const };
    const row = (await tx.query(
      'SELECT token_hash, code_hash, created_at, expires_at FROM email_verifications WHERE account_id=$1 ORDER BY created_at DESC LIMIT 1', [accountId],
    )).rows[0] as { token_hash: string; code_hash: string | null; created_at: Date; expires_at: Date } | undefined;
    const live = row?.code_hash && row.expires_at > now && now.getTime() - row.created_at.getTime() < VERIFICATION_CODE_TTL_MINUTES * 60_000 ? row : null;
    const wellFormed = /^\d{6}$/.test(code);
    if (!live || !wellFormed || !timingSafeEqual(Buffer.from(codeHash(ctx, live.token_hash, code)), Buffer.from(live.code_hash!))) {
      // liczy się tylko zgadywanie ważnego kodu (wygasły albo nie-6-cyfrowy niczego nie zdradza)
      if (live && wellFormed) await tx.query('UPDATE email_verifications SET code_failures=code_failures+1 WHERE token_hash=$1', [live.token_hash]);
      return { attemptsLeft: VERIFICATION_CODE_MAX_FAILURES - failures - (live && wellFormed ? 1 : 0) };
    }
    // kod i link z tego samego maila są jednym jednorazowym sekretem
    await tx.query('UPDATE email_verifications SET used_at=$2 WHERE token_hash=$1 AND used_at IS NULL', [live.token_hash, now]);
    return { account: (await confirmEmail(tx, a, now, true, 'code')).account, verified: true };
  });
  if ('locked' in out) throw new ProblemError(429, 'verification_code_locked', 'Too many wrong codes – open the link from the e-mail instead');
  if ('attemptsLeft' in out) throw new ProblemError(422, 'verification_code_invalid', 'This code is not valid – check the latest e-mail or send a new one', { triesLeft: out.attemptsLeft });
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'customer.login', entityType: 'account', entityId: accountId });
  return { account: out.account, ...issueToken(ctx, out.account, false, out.verified ? 'email' : undefined) };
}

/**
 * POST /v1/auth/verify-email/resend – nowy link na adres konta (sesja z rejestracji): najwyżej co RESEND_GAP_MS i RESEND_PER_HOUR na godzinę
 * (429 `verification_resend_throttled`). Konto już potwierdzone – nic nie wychodzi.
 */
export async function resendEmailVerification(ctx: Ctx, accountId: string): Promise<void> {
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    const a = (await tx.query('SELECT id, email, locale, email_verified_at FROM accounts WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [accountId])).rows[0];
    if (!a || a.email_verified_at) return;
    const wait = await verificationMailWait(tx, accountId, now);
    if (wait > 0) {
      const retryAfterSeconds = Math.max(1, Math.ceil(wait / 1000));
      throw new ProblemError(429, 'verification_resend_throttled', 'A confirmation link was sent a moment ago – check the inbox or try again later', { retryAfterSeconds });
    }
    await sendEmailVerification(ctx, tx, a, now);
  });
}

/**
 * PUT /v1/me/password – ustawienie albo zmiana hasła konta klienta z potwierdzonym adresem (OWASP ASVS 5.0 6.2.2, 6.2.3, 7.4.3, 6.3.7): obecne hasło
 * albo sesja z linku/kodu z maila sprzed najwyżej REAUTH_MINUTES; potem token_version+1 (inne sesje 401), nowa sesja tego urządzenia i mail
 * „hasło zmienione” (bez danych, z linkiem do logowania). 409 `email_not_verified`, 403 `invalid_current_password` | `reauth_required`.
 */
export async function changePassword(ctx: Ctx, p: Principal, b: { currentPassword?: string | undefined; newPassword: string }) {
  const now = ctx.clock.now();
  const a = (await ctx.db.query('SELECT * FROM accounts WHERE id=$1 AND deleted_at IS NULL', [p.accountId])).rows[0];
  if (!a || a.role !== 'customer') throw new ProblemError(401, 'invalid_token', 'Session is no longer valid');
  if (!a.email_verified_at) throw new ProblemError(409, 'email_not_verified', 'Confirm your e-mail address first – open the link we sent');
  if (b.currentPassword !== undefined) {
    // konto bez hasła: każde „obecne” jest złe (porównanie z atrapą wyrównuje czas)
    const ok = await verifyPassword(a.password_hash ?? DUMMY_HASH, b.currentPassword);
    if (!a.password_hash || !ok) throw new ProblemError(403, 'invalid_current_password', 'The current password is not correct');
  } else if (p.am !== 'email' || now.getTime() - p.authAt.getTime() > REAUTH_MINUTES * 60_000) {
    throw new ProblemError(403, 'reauth_required', `Enter the current password, or sign in with an e-mail link and set the new one within ${REAUTH_MINUTES} minutes`);
  }
  const hash = await hashPassword(b.newPassword);
  const u = await withTx(ctx.db, async (tx) => {
    const row = (await tx.query('UPDATE accounts SET password_hash=$2, token_version=token_version+1 WHERE id=$1 RETURNING *', [a.id, hash])).rows[0];
    await audit(tx, now, { actorType: 'customer', actorId: a.id, action: a.password_hash ? 'account.password_changed' : 'account.password_set', entityType: 'account', entityId: a.id });
    await enqueueEmail(tx, now, { to: a.email, template: 'password_changed', payload: { loginUrl: loginPageUrl(ctx.config.appUrl), locale: a.locale } });
    return row;
  });
  return issueToken(ctx, u, false, 'pwd');
}

export async function logout(ctx: Ctx, accountId: string): Promise<void> {
  await ctx.db.query('UPDATE accounts SET token_version=token_version+1 WHERE id=$1', [accountId]);
}

/** `country` (znormalizowane, ISO alfa-2): deklaracja przy rejestracji; kraj z regionu, który jeszcze nie przyjmuje osób, to 409 `region_not_open` i żadne konto nie powstaje. */
export async function createAccount(
  ctx: Ctx,
  i: { email: string; password?: string; locale: string; timezone: string; consents: Record<string, unknown>; role?: 'customer' | 'admin'; country?: string },
) {
  await assertCountryOpen(ctx.db, i.country);
  const now = ctx.clock.now();
  const hash = i.password ? await hashPassword(i.password) : null;
  const consents = JSON.stringify({ ...i.consents, acceptedAt: now.toISOString() });
  try {
    const r = await ctx.db.query(
      `INSERT INTO accounts(email, password_hash, role, locale, timezone, consents, country, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [i.email, hash, i.role ?? 'customer', i.locale, i.timezone, consents, i.country ?? null, now],
    );
    await audit(ctx.db, now, { actorType: 'customer', actorId: r.rows[0].id, action: 'account.created', entityType: 'account', entityId: r.rows[0].id });
    // adres jeszcze niepotwierdzony (email_verified_at NULL): do kliknięcia linku konto nie płaci, nie loguje się hasłem i nie dostaje e-maili z danymi
    if ((i.role ?? 'customer') === 'customer') await sendEmailVerification(ctx, ctx.db, r.rows[0], now);
    return r.rows[0];
  } catch (e: any) {
    if (e.code !== '23505') throw e;
    const taken = (i.role ?? 'customer') === 'customer' ? await takeOverPendingAccount(ctx, { ...i, hash, consents }, now) : null;
    if (taken) return taken;
    throw new ProblemError(409, 'email_in_use', 'An account with this email already exists');
  }
}

/**
 * Ponowna rejestracja na adres konta, którego nikt nie potwierdził (AUD-001): odpowiedź jak przy nowym koncie (nie zdradza, że ktoś je zaczął). To samo
 * konto – zostają liczniki maili i złych kodów (limit wysyłek na adres, ochrona kodu przed zgadywaniem) – ale wszystko inne od nowa: hasło, zgody, język,
 * kraj, data rejestracji (od niej liczy się wygaśnięcie), token_version+1 (sesja poprzedniej rejestracji 401) i to, co tamta sesja podpięła do konta.
 * Mail „potwierdź adres” wychodzi w limicie wysyłek; linki z wcześniejszych maili dalej działają (trafiły na ten sam adres).
 * Konto potwierdzone, z osobą (subskrypcją) albo nie-klienta: null (409 `email_in_use` jak dotąd).
 */
async function takeOverPendingAccount(
  ctx: Ctx, i: { email: string; hash: string | null; locale: string; timezone: string; consents: string; country?: string }, now: Date,
) {
  return withTx(ctx.db, async (tx) => {
    const pending = (await tx.query(
      `SELECT a.id FROM accounts a WHERE lower(a.email)=lower($1) AND a.role='customer' AND a.deleted_at IS NULL AND a.email_verified_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_id = a.id) FOR UPDATE`,
      [i.email],
    )).rows[0] as { id: string } | undefined;
    if (!pending) return null;
    const u = (await tx.query(
      `UPDATE accounts SET email=$2, password_hash=$3, locale=$4, locale_format=DEFAULT, locale_source=DEFAULT, timezone=$5, consents=$6, country=$7, created_at=$8,
         token_version=token_version+1 WHERE id=$1 RETURNING *`,
      [pending.id, i.email, i.hash, i.locale, i.timezone, i.consents, i.country ?? null, now],
    )).rows[0];
    await erasePendingSetup(tx, pending.id);
    await audit(tx, now, { actorType: 'customer', actorId: pending.id, action: 'account.registration_replaced', entityType: 'account', entityId: pending.id });
    if ((await verificationMailWait(tx, pending.id, now)) === 0) await sendEmailVerification(ctx, tx, u, now);
    return u;
  });
}
