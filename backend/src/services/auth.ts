import jwt from 'jsonwebtoken';
import type { Ctx } from '../ctx.js';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from '../crypto/password.js';
import { verifyTotp } from '../crypto/totp.js';
import { assertCountryOpen } from './account-country.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { enqueueEmail } from './outbox.js';
import { magicLinkUrl } from './urls.js';

export interface Principal {
  accountId: string;
  role: 'customer' | 'admin';
  otp: boolean;
}

const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm8'; // wyrównanie czasu przy nieistniejącym koncie

export function issueToken(ctx: Ctx, acc: { id: string; role: string; token_version: number }, otp: boolean): { token: string; expiresAt: Date } {
  const iat = Math.floor(ctx.clock.now().getTime() / 1000);
  const ttl = acc.role === 'admin' ? 2 * 3600 : ctx.config.sessionTtlHours * 3600;
  const exp = iat + ttl;
  const token = jwt.sign({ sub: acc.id, tv: acc.token_version, role: acc.role, otp, iat, exp }, ctx.config.jwtSecret, { algorithm: 'HS256', noTimestamp: true });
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
  return { accountId: a.id, role: a.role, otp: claims.otp === true && a.totp_enabled === true };
}

export async function loginWithPassword(ctx: Ctx, email: string, password: string, totp?: string, asAdmin = false) {
  const a = (await ctx.db.query('SELECT * FROM accounts WHERE lower(email)=lower($1) AND deleted_at IS NULL', [email])).rows[0];
  const ok = await verifyPassword(a?.password_hash ?? DUMMY_HASH, password);
  if (!a || !a.password_hash || !ok) throw new ProblemError(401, 'invalid_credentials', 'Invalid email or password');
  if (asAdmin) {
    if (a.role !== 'admin' || !a.totp_enabled || !a.totp_secret_enc) throw new ProblemError(401, 'invalid_credentials', 'Invalid email or password');
    const secret = ctx.secretBox.decrypt(a.totp_secret_enc, `accounts.totp:${a.id}`);
    const step = totp ? verifyTotp(secret, totp, ctx.clock.now()) : null;
    if (step === null || step <= Number(a.totp_last_step)) throw new ProblemError(401, 'totp_required', 'A valid one-time code is required');
    // anty-replay: krok zużywany atomowo
    const upd = await ctx.db.query('UPDATE accounts SET totp_last_step=$2 WHERE id=$1 AND totp_last_step < $2', [a.id, step]);
    if (upd.rowCount !== 1) throw new ProblemError(401, 'totp_required', 'A valid one-time code is required');
    await audit(ctx.db, ctx.clock.now(), { actorType: 'admin', actorId: a.id, action: 'admin.login' });
    return { account: a, ...issueToken(ctx, a, true) };
  }
  if (a.role === 'admin') throw new ProblemError(401, 'invalid_credentials', 'Invalid email or password'); // admin tylko przez /v1/admin/login (2FA)
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: a.id, action: 'customer.login', entityType: 'account', entityId: a.id });
  return { account: a, ...issueToken(ctx, a, false) };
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
  const a = (await ctx.db.query('SELECT * FROM accounts WHERE id=$1 AND deleted_at IS NULL', [r.rows[0].account_id])).rows[0];
  if (!a || a.role !== 'customer') throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  await audit(ctx.db, now, { actorType: 'customer', actorId: a.id, action: 'customer.login', entityType: 'account', entityId: a.id });
  return { account: a, ...issueToken(ctx, a, false) };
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
  try {
    const r = await ctx.db.query(
      `INSERT INTO accounts(email, password_hash, role, locale, timezone, consents, country, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [i.email, hash, i.role ?? 'customer', i.locale, i.timezone, JSON.stringify({ ...i.consents, acceptedAt: now.toISOString() }), i.country ?? null, now],
    );
    await audit(ctx.db, now, { actorType: 'customer', actorId: r.rows[0].id, action: 'account.created', entityType: 'account', entityId: r.rows[0].id });
    return r.rows[0];
  } catch (e: any) {
    if (e.code === '23505') throw new ProblemError(409, 'email_in_use', 'An account with this email already exists');
    throw e;
  }
}
