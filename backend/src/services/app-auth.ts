import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { ensurePushChannel } from './alert-channels.js';
import { audit } from './audit.js';
import { checkCustomerPassword, type Principal } from './auth.js';
import { ProblemError } from './errors.js';

/*
 * Sesje telefonów z aplikacją mobilną (plan-mobile.md, B3a). Telefon to wiersz `app_devices` z własną sesją, niezależną od sesji przeglądarki:
 *  - token dostępu `gha1.<JWT>` (HS256, 15 min) podpisany kluczem pochodnym od JWT_SECRET – panel go nie przyjmie, a aplikacja nie przyjmie JWT panelu;
 *  - token odświeżania `ghr1.<id telefonu>.<32 losowe bajty>` (90 dni, przesuwane przy każdym odświeżeniu), w bazie tylko SHA-256.
 * Każde odświeżenie wymienia token odświeżania. Poprzedni działa jeszcze 24 h (zgubiona odpowiedź albo dwa równoległe odświeżenia nie mogą odłączyć
 * telefonu, bo telefon bez sesji nie dostanie alarmu); starszy niż poprzedni = ponowne użycie wykradzionego tokenu → telefon odłączony.
 * Wylogowanie w przeglądarce (token_version) telefonów nie rusza; wylogowanie telefonu rusza tylko ten telefon.
 */

export const APP_ACCESS_PREFIX = 'gha1.';
export const APP_REFRESH_PREFIX = 'ghr1.';
export const APP_ACCESS_TTL_SEC = 15 * 60;
export const APP_REFRESH_TTL_DAYS = 90;
export const APP_REFRESH_GRACE_HOURS = 24;
/** najwyżej tyle telefonów właściciela naraz; nadmiar to 409, nigdy ciche odłączenie (odłączony telefon nie dostałby alarmu) */
export const APP_OWNER_DEVICE_LIMIT = 10;
const LAST_SEEN_EVERY_MS = 5 * 60_000;

export interface AppDeviceInput {
  installId: string;
  platform: 'android' | 'ios';
  appId: string;
  appVersion?: string;
  osVersion?: string;
  label?: string;
  locale?: string;
}

export interface AppSession {
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
  deviceId: string;
  role: 'owner' | 'caregiver';
}

export interface AppDeviceView {
  id: string;
  role: 'owner' | 'caregiver';
  platform: 'android' | 'ios';
  appId: string;
  label: string | null;
  appVersion: string | null;
  osVersion: string | null;
  locale: string | null;
  alarmsEnabled: boolean;
  pushTokenSet: boolean;
  createdAt: string;
  lastSeenAt: string;
}

/** klucz podpisu tokenów dostępu aplikacji: pochodny od JWT_SECRET, inny niż klucz sesji przeglądarki */
const accessKey = (ctx: { config: Pick<Ctx['config'], 'jwtSecret'> }) => createHmac('sha256', ctx.config.jwtSecret).update('glucarehub:app-access:v1').digest();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sameHash = (a: string, b: string | null | undefined) => !!b && a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const REFRESH_RE = /^ghr1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;

function issueAccess(ctx: Ctx, accountId: string, deviceId: string, role: 'owner' | 'caregiver'): { token: string; expiresAt: Date } {
  const iat = Math.floor(ctx.clock.now().getTime() / 1000);
  const exp = iat + APP_ACCESS_TTL_SEC;
  const token = jwt.sign({ sub: accountId, sid: deviceId, dr: role, iat, exp }, accessKey(ctx), { algorithm: 'HS256', noTimestamp: true });
  return { token: APP_ACCESS_PREFIX + token, expiresAt: new Date(exp * 1000) };
}

const newRefresh = (deviceId: string) => `${APP_REFRESH_PREFIX}${deviceId}.${randomBytes(32).toString('base64url')}`;

function sessionOf(ctx: Ctx, row: { id: string; account_id: string; role: 'owner' | 'caregiver' }, refresh: string, refreshExpiresAt: Date): AppSession {
  const access = issueAccess(ctx, row.account_id, row.id, row.role);
  return {
    accessToken: access.token, accessExpiresAt: access.expiresAt.toISOString(),
    refreshToken: refresh, refreshExpiresAt: refreshExpiresAt.toISOString(),
    deviceId: row.id, role: row.role,
  };
}

/** POST /v1/app/auth/login: hasło jak w przeglądarce (checkCustomerPassword), nowy telefon; poprzednia sesja tej samej instalacji aplikacji zostaje odłączona */
export async function appLogin(ctx: Ctx, email: string, password: string, device: AppDeviceInput): Promise<AppSession> {
  const a = await checkCustomerPassword(ctx, email, password);
  const now = ctx.clock.now();
  return withTx(ctx.db, async (tx) => {
    await tx.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [a.id]); // liczenie telefonów i wstawienie bez wyścigu
    await tx.query(`UPDATE app_devices SET revoked_at=$2, revoked_reason='replaced', push_token=NULL WHERE install_id=$1 AND revoked_at IS NULL`, [device.installId, now]);
    const live = Number((await tx.query(`SELECT count(*)::int AS n FROM app_devices WHERE account_id=$1 AND role='owner' AND revoked_at IS NULL`, [a.id])).rows[0].n);
    if (live >= APP_OWNER_DEVICE_LIMIT) {
      throw new ProblemError(409, 'device_limit_reached', `At most ${APP_OWNER_DEVICE_LIMIT} phones per account: disconnect one in Settings first`);
    }
    const id = randomUUID();
    const refresh = newRefresh(id);
    const refreshExpiresAt = new Date(now.getTime() + APP_REFRESH_TTL_DAYS * 86_400_000);
    await tx.query(
      `INSERT INTO app_devices(id, account_id, role, install_id, platform, app_id, label, app_version, os_version, locale, auth_method, authenticated_at,
                               refresh_hash, refresh_expires_at, created_at, last_seen_at)
       VALUES ($1,$2,'owner',$3,$4,$5,$6,$7,$8,$9,'pwd',$10,$11,$12,$10,$10)`,
      [id, a.id, device.installId, device.platform, device.appId, device.label ?? null, device.appVersion ?? null, device.osVersion ?? null, device.locale ?? null,
        now, sha(refresh), refreshExpiresAt],
    );
    await audit(tx, now, { actorType: 'customer', actorId: a.id, action: 'customer.app_login', entityType: 'app_device', entityId: id, meta: { platform: device.platform } });
    return sessionOf(ctx, { id, account_id: a.id, role: 'owner' }, refresh, refreshExpiresAt);
  });
}

/**
 * POST /v1/app/auth/refresh: bieżący token albo poprzedni (do APP_REFRESH_GRACE_HOURS) → nowa para; każdy inny ważnie wyglądający token tego telefonu
 * to ponowne użycie → telefon odłączony (401 `session_revoked`). Odłączony telefon, usunięte konto albo token po terminie → 401.
 */
export async function appRefresh(ctx: Ctx, refreshToken: string): Promise<AppSession> {
  const m = REFRESH_RE.exec(refreshToken);
  if (!m) throw new ProblemError(401, 'invalid_token', 'Invalid refresh token');
  const deviceId = m[1]!;
  const now = ctx.clock.now();
  const result = await withTx(ctx.db, async (tx) => {
    const d = (await tx.query(
      `SELECT d.*, a.deleted_at AS account_deleted_at FROM app_devices d JOIN accounts a ON a.id=d.account_id WHERE d.id=$1 FOR UPDATE OF d`,
      [deviceId],
    )).rows[0];
    if (!d || d.revoked_at || d.account_deleted_at) return { error: new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again') };
    if (now.getTime() > new Date(d.refresh_expires_at).getTime()) {
      await revoke(tx, d.id, now, 'expired');
      return { error: new ProblemError(401, 'session_revoked', 'The session of this phone has expired: sign in again') };
    }
    const h = sha(refreshToken);
    const current = sameHash(h, d.refresh_hash);
    const previous = !current && sameHash(h, d.prev_refresh_hash) && d.prev_valid_until && now.getTime() <= new Date(d.prev_valid_until).getTime();
    if (!current && !previous) {
      await revoke(tx, d.id, now, 'refresh_reuse');
      await audit(tx, now, { actorType: 'customer', actorId: d.account_id, action: 'customer.app_refresh_reuse', entityType: 'app_device', entityId: d.id });
      return { error: new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again') };
    }
    const refresh = newRefresh(d.id);
    const refreshExpiresAt = new Date(now.getTime() + APP_REFRESH_TTL_DAYS * 86_400_000);
    // bieżący staje się poprzednim (także gdy przyszedł poprzedni: wtedy niewidziany przez telefon „bieżący” dostaje okres przejściowy)
    await tx.query(
      `UPDATE app_devices SET prev_refresh_hash=refresh_hash, prev_valid_until=$2, refresh_hash=$3, refresh_expires_at=$4, last_seen_at=$5 WHERE id=$1`,
      [d.id, new Date(now.getTime() + APP_REFRESH_GRACE_HOURS * 3_600_000), sha(refresh), refreshExpiresAt, now],
    );
    return { session: sessionOf(ctx, d, refresh, refreshExpiresAt) };
  });
  if ('error' in result) throw result.error; // odłączenie zapisane w transakcji, błąd dopiero po COMMIT
  return result.session;
}

async function revoke(q: Queryable, deviceId: string, now: Date, reason: string): Promise<void> {
  await q.query('UPDATE app_devices SET revoked_at=$2, revoked_reason=$3, push_token=NULL WHERE id=$1 AND revoked_at IS NULL', [deviceId, now, reason]);
}

/** POST /v1/app/auth/logout (i POST /v1/auth/logout wołane tokenem aplikacji): odłącza tylko ten telefon */
export async function appLogout(ctx: Ctx, deviceId: string): Promise<void> {
  const now = ctx.clock.now();
  const r = (await ctx.db.query(`UPDATE app_devices SET revoked_at=$2, revoked_reason='logout', push_token=NULL WHERE id=$1 AND revoked_at IS NULL RETURNING account_id`, [deviceId, now])).rows[0];
  if (r) await audit(ctx.db, now, { actorType: 'customer', actorId: r.account_id, action: 'customer.app_logout', entityType: 'app_device', entityId: deviceId });
}

/** podpis i termin tokenu dostępu bez bazy (klucz limitu żądań per sesja, rate-budgets.ts) */
export function appAccessSigned(ctx: { config: Pick<Ctx['config'], 'jwtSecret'>; clock: Ctx['clock'] }, token: string): boolean {
  if (!token.startsWith(APP_ACCESS_PREFIX)) return false;
  try {
    jwt.verify(token.slice(APP_ACCESS_PREFIX.length), accessKey(ctx), { algorithms: ['HS256'], clockTimestamp: Math.floor(ctx.clock.now().getTime() / 1000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Token dostępu aplikacji (`Authorization: Bearer gha1.…`) → Principal. Działa niezależnie od SESSION_BEARER_ENABLED i bez CSRF (przeglądarka sama nie
 * dołączy nagłówka Authorization). Telefon odłączony albo konto usunięte → 401 `session_revoked`; zły albo przeterminowany token → 401 `invalid_token`.
 */
export async function authenticateApp(ctx: Ctx, token: string): Promise<Principal> {
  let claims: { sub?: unknown; sid?: unknown };
  try {
    claims = jwt.verify(token.slice(APP_ACCESS_PREFIX.length), accessKey(ctx), { algorithms: ['HS256'], clockTimestamp: Math.floor(ctx.clock.now().getTime() / 1000) }) as typeof claims;
  } catch {
    throw new ProblemError(401, 'invalid_token', 'Invalid or expired token');
  }
  if (typeof claims.sid !== 'string' || typeof claims.sub !== 'string') throw new ProblemError(401, 'invalid_token', 'Invalid or expired token');
  const d = (await ctx.db.query(
    `SELECT d.id, d.account_id, d.revoked_at, d.last_seen_at, d.auth_method, d.authenticated_at, a.role, a.deleted_at
       FROM app_devices d JOIN accounts a ON a.id=d.account_id WHERE d.id=$1`,
    [claims.sid],
  )).rows[0];
  if (!d || d.revoked_at || d.deleted_at || d.account_id !== claims.sub || d.role !== 'customer') {
    throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
  }
  const now = ctx.clock.now();
  if (now.getTime() - new Date(d.last_seen_at).getTime() > LAST_SEEN_EVERY_MS) {
    await ctx.db.query('UPDATE app_devices SET last_seen_at=$2 WHERE id=$1', [d.id, now]);
  }
  return {
    accountId: d.account_id, role: 'customer', otp: false,
    am: d.auth_method === 'pwd' ? 'pwd' : d.auth_method === 'email' ? 'email' : null,
    authAt: new Date(d.authenticated_at), via: 'app', deviceId: d.id,
  };
}

function view(d: Record<string, any>): AppDeviceView {
  return {
    id: d.id, role: d.role, platform: d.platform, appId: d.app_id, label: d.label, appVersion: d.app_version, osVersion: d.os_version, locale: d.locale,
    alarmsEnabled: d.alarms_enabled, pushTokenSet: !!d.push_token,
    createdAt: new Date(d.created_at).toISOString(), lastSeenAt: new Date(d.last_seen_at).toISOString(),
  };
}

/** GET /v1/app/device: ten telefon */
export async function getAppDevice(ctx: Ctx, deviceId: string): Promise<AppDeviceView> {
  const d = (await ctx.db.query('SELECT * FROM app_devices WHERE id=$1 AND revoked_at IS NULL', [deviceId])).rows[0];
  if (!d) throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
  return view(d);
}

export interface AppDevicePatch {
  label?: string;
  appVersion?: string;
  osVersion?: string;
  locale?: string;
  /** token FCM/APNs; null = usuń (B5–B6 zaczną z niego korzystać) */
  pushToken?: string | null;
  alarmsEnabled?: boolean;
}

/** PUT /v1/app/device: dane telefonu i zgoda na alarmy (B6: włączenie zakłada kanał push właściciela); pola nieobecne zostają bez zmian */
export async function updateAppDevice(ctx: Ctx, deviceId: string, p: AppDevicePatch): Promise<AppDeviceView> {
  const sets: string[] = [];
  const vals: unknown[] = [deviceId];
  const put = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (p.label !== undefined) put('label', p.label);
  if (p.appVersion !== undefined) put('app_version', p.appVersion);
  if (p.osVersion !== undefined) put('os_version', p.osVersion);
  if (p.locale !== undefined) put('locale', p.locale);
  if (p.pushToken !== undefined) put('push_token', p.pushToken);
  if (p.alarmsEnabled !== undefined) put('alarms_enabled', p.alarmsEnabled);
  if (sets.length) {
    // token push przenosi się z odłączonego wiersza na nowy (ten sam telefon po ponownym zalogowaniu): stary wiersz go nie trzyma
    if (p.pushToken) await ctx.db.query('UPDATE app_devices SET push_token=NULL WHERE push_token=$1 AND id<>$2', [p.pushToken, deviceId]);
    const r = await ctx.db.query(`UPDATE app_devices SET ${sets.join(', ')} WHERE id=$1 AND revoked_at IS NULL RETURNING id, account_id, role`, vals);
    const row = r.rows[0] as { id: string; account_id: string; role: 'owner' | 'caregiver' } | undefined;
    if (!row) throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
    // alarmy na telefonie właściciela idą kanałem push właściciela (B6): włączenie zakłada go albo włącza z powrotem, jak zapis przeglądarki z push
    if (p.alarmsEnabled && row.role === 'owner') await withTx(ctx.db, (tx) => ensurePushChannel(tx, row.account_id, ctx.clock.now()));
  }
  return getAppDevice(ctx, deviceId);
}
