import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { ensureCaregiverPushChannel, ensurePushChannel } from './alert-channels.js';
import { audit } from './audit.js';
import { checkCustomerPassword, type Principal } from './auth.js';
import { ProblemError } from './errors.js';
import { enqueueEmail } from './outbox.js';

/*
 * Sesje telefonów z aplikacją mobilną (plan-mobile.md, B3a). Telefon to wiersz `app_devices` z własną sesją, niezależną od sesji przeglądarki:
 *  - token dostępu `gha1.<JWT>` (HS256, 15 min) podpisany kluczem pochodnym od JWT_SECRET – panel go nie przyjmie, a aplikacja nie przyjmie JWT panelu;
 *  - token odświeżania `ghr1.<id telefonu>.<32 losowe bajty>` (90 dni, przesuwane przy każdym odświeżeniu), w bazie tylko SHA-256.
 * Każde odświeżenie wymienia token odświeżania. Poprzedni działa jeszcze 24 h (zgubiona odpowiedź albo dwa równoległe odświeżenia nie mogą odłączyć
 * telefonu, bo telefon bez sesji nie dostanie alarmu); starszy niż poprzedni = ponowne użycie wykradzionego tokenu → telefon odłączony.
 * Wylogowanie w przeglądarce (token_version) telefonów nie rusza; wylogowanie telefonu rusza tylko ten telefon.
 * Telefon opiekuna (B8, app-pairing.ts) to ten sam wiersz z rolą `caregiver` i odbiorcą alarmów (`recipient_id`): sesja bez hasła, z kodu od właściciela,
 * z dłuższym tokenem odświeżania (babcia nie musi otwierać aplikacji co kwartał, żeby alarmy dalej dzwoniły) i bez dostępu do /v1/me* (tylko /v1/app/*, /v1/care/*).
 */

export const APP_ACCESS_PREFIX = 'gha1.';
export const APP_REFRESH_PREFIX = 'ghr1.';
export const APP_ACCESS_TTL_SEC = 15 * 60;
export const APP_REFRESH_TTL_DAYS = 90;
/** telefon opiekuna: rok od ostatniego użycia (alarmy dzwonią tylko na telefonie z żywą sesją, a opiekun może latami nie otwierać aplikacji) */
export const APP_CAREGIVER_REFRESH_TTL_DAYS = 365;
export const APP_REFRESH_GRACE_HOURS = 24;
/** najwyżej tyle telefonów właściciela naraz; nadmiar to 409, nigdy ciche odłączenie (odłączony telefon nie dostałby alarmu) */
export const APP_OWNER_DEVICE_LIMIT = 10;
const LAST_SEEN_EVERY_MS = 5 * 60_000;
/** e-mail do właściciela tyle dni przed końcem sesji telefonu, który dzwoni przy alarmach (warnExpiringPhones) */
export const APP_EXPIRY_WARN_DAYS = 7;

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
  /** telefon opiekuna: odbiorca alarmów, którym jest (null u właściciela) */
  recipientId: string | null;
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
const refreshTtlMs = (role: 'owner' | 'caregiver') => (role === 'caregiver' ? APP_CAREGIVER_REFRESH_TTL_DAYS : APP_REFRESH_TTL_DAYS) * 86_400_000;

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
    await replaceInstall(tx, device.installId, now);
    const live = Number((await tx.query(`SELECT count(*)::int AS n FROM app_devices WHERE account_id=$1 AND role='owner' AND revoked_at IS NULL`, [a.id])).rows[0].n);
    if (live >= APP_OWNER_DEVICE_LIMIT) {
      throw new ProblemError(409, 'device_limit_reached', `At most ${APP_OWNER_DEVICE_LIMIT} phones per account: disconnect one in Settings first`);
    }
    const session = await insertDevice(ctx, tx, { accountId: a.id, role: 'owner', recipientId: null, authMethod: 'pwd', device, now });
    await audit(tx, now, { actorType: 'customer', actorId: a.id, action: 'customer.app_login', entityType: 'app_device', entityId: session.deviceId, meta: { platform: device.platform } });
    return session;
  });
}

/** ta sama instalacja aplikacji loguje się albo paruje od nowa: jej poprzedni telefon (inne konto, inna rola) zostaje odłączony, zanim powstanie nowy */
export async function replaceInstall(q: Queryable, installId: string, now: Date): Promise<void> {
  await q.query(`UPDATE app_devices SET revoked_at=$2, revoked_reason='replaced', push_token=NULL WHERE install_id=$1 AND revoked_at IS NULL`, [installId, now]);
}

/** nowy telefon z sesją (logowanie hasłem właściciela albo parowanie opiekuna kodem); wołać w transakcji, po replaceInstall i sprawdzeniu limitu */
export async function insertDevice(ctx: Ctx, q: Queryable, x: {
  accountId: string; role: 'owner' | 'caregiver'; recipientId: string | null; authMethod: 'pwd' | 'pairing'; device: AppDeviceInput; now: Date;
}): Promise<AppSession> {
  const { device, now } = x;
  const id = randomUUID();
  const refresh = newRefresh(id);
  const refreshExpiresAt = new Date(now.getTime() + refreshTtlMs(x.role));
  await q.query(
    `INSERT INTO app_devices(id, account_id, role, recipient_id, install_id, platform, app_id, label, app_version, os_version, locale, auth_method, authenticated_at,
                             refresh_hash, refresh_expires_at, created_at, last_seen_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$13,$13)`,
    [id, x.accountId, x.role, x.recipientId, device.installId, device.platform, device.appId, device.label ?? null, device.appVersion ?? null, device.osVersion ?? null,
      device.locale ?? null, x.authMethod, now, sha(refresh), refreshExpiresAt],
  );
  return sessionOf(ctx, { id, account_id: x.accountId, role: x.role }, refresh, refreshExpiresAt);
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
    const refreshExpiresAt = new Date(now.getTime() + refreshTtlMs(d.role));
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
 * Telefon opiekuna dostaje `caregiver` (odbiorca alarmów, którym jest): zakresy w app.ts wpuszczają go tylko do /v1/app/* i /v1/care/*.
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
    `SELECT d.id, d.account_id, d.revoked_at, d.last_seen_at, d.auth_method, d.authenticated_at, d.role AS device_role, d.recipient_id, a.role, a.deleted_at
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
    ...(d.device_role === 'caregiver' && d.recipient_id ? { caregiver: { recipientId: d.recipient_id as string } } : {}),
  };
}

function view(d: Record<string, any>): AppDeviceView {
  return {
    id: d.id, role: d.role, recipientId: d.recipient_id ?? null, platform: d.platform, appId: d.app_id, label: d.label, appVersion: d.app_version, osVersion: d.os_version, locale: d.locale,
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

/** PUT /v1/app/device: dane telefonu i zgoda na alarmy (B6: włączenie zakłada kanał push właściciela, B8: telefon opiekuna – kanał push jego odbiorcy); pola nieobecne zostają bez zmian */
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
    const r = await ctx.db.query(`UPDATE app_devices SET ${sets.join(', ')} WHERE id=$1 AND revoked_at IS NULL RETURNING id, account_id, role, recipient_id`, vals);
    const row = r.rows[0] as { id: string; account_id: string; role: 'owner' | 'caregiver'; recipient_id: string | null } | undefined;
    if (!row) throw new ProblemError(401, 'session_revoked', 'This phone is signed out: sign in again');
    // alarmy na telefonie właściciela idą kanałem push właściciela (B6): włączenie zakłada go albo włącza z powrotem, jak zapis przeglądarki z push;
    // telefon opiekuna – kanałem push swojego odbiorcy (B8)
    if (p.alarmsEnabled && row.role === 'owner') await withTx(ctx.db, (tx) => ensurePushChannel(tx, row.account_id, ctx.clock.now()));
    if (p.alarmsEnabled && row.role === 'caregiver' && row.recipient_id) await ensureCaregiverPushChannel(ctx.db, row.recipient_id, ctx.clock.now());
  }
  return getAppDevice(ctx, deviceId);
}

/** SQL: długość sesji telefonu wg roli wiersza app_devices (jak refreshTtlMs) – w godzinach, bo „dni” w Postgresie przesuwa zmiana czasu */
const TTL_SQL = `make_interval(hours => 24 * CASE WHEN role = 'caregiver' THEN ${APP_CAREGIVER_REFRESH_TTL_DAYS} ELSE ${APP_REFRESH_TTL_DAYS} END)`;

/**
 * Telefon, który właśnie odebrał alarm (POST /v1/app/receipt) albo pobrał podgląd na blokadę (GET /v1/app/live), żyje: jego sesja przesuwa się jak przy
 * odświeżeniu (90 dni, telefon opiekuna – rok). Telefon używany tylko jako budzik, na którym nikt nie otwiera aplikacji, nie przestaje więc dzwonić po cichu.
 * Najwyżej raz na dobę. Telefon odłączony albo z sesją po terminie – bez zmian (aplikacja już się dowiedziała, że jest wylogowana).
 */
export async function extendPhoneSession(q: Queryable, deviceId: string, now: Date): Promise<boolean> {
  const r = await q.query(
    `UPDATE app_devices SET refresh_expires_at = $2::timestamptz + ${TTL_SQL}, last_seen_at = $2
      WHERE id = $1 AND revoked_at IS NULL AND refresh_expires_at > $2 AND refresh_expires_at < $2::timestamptz + ${TTL_SQL} - interval '24 hours'`,
    [deviceId, now],
  );
  return r.rowCount === 1;
}

/**
 * Telefon z włączonymi alarmami, który od dawna się nie odzywa (nie odebrał alarmu, nie pobrał podglądu, nikt nie otworzył aplikacji): właściciel konta dostaje
 * e-mail APP_EXPIRY_WARN_DAYS dni przed końcem sesji, bo potem telefon przestaje dzwonić. Raz na termin: klucz w outboxie z końcem sesji, więc po jej
 * przesunięciu kolejne ostrzeżenie przyjdzie dopiero przed następnym terminem. Zadanie utrzymania (scheduler); zwraca liczbę nowych e-maili.
 */
export async function warnExpiringPhones(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const key = (deviceId: string, until: Date) => `app-expiring:${deviceId}:${until.getTime()}`;
  const rows = (await ctx.db.query(
    `SELECT d.id, d.label, d.role, d.refresh_expires_at, r.name AS recipient_name, a.email, a.locale
       FROM app_devices d JOIN accounts a ON a.id = d.account_id LEFT JOIN alert_recipients r ON r.id = d.recipient_id
      WHERE d.revoked_at IS NULL AND d.alarms_enabled AND d.push_token IS NOT NULL AND d.refresh_expires_at > $1 AND d.refresh_expires_at <= $2
        AND a.deleted_at IS NULL AND a.email_verified_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM email_outbox o WHERE o.dedupe_key = 'app-expiring:' || d.id || ':' || floor(extract(epoch FROM d.refresh_expires_at) * 1000)::bigint)
      ORDER BY d.refresh_expires_at, d.id LIMIT 100`,
    [now, new Date(now.getTime() + APP_EXPIRY_WARN_DAYS * 86_400_000)],
  )).rows as { id: string; label: string | null; role: 'owner' | 'caregiver'; refresh_expires_at: Date; recipient_name: string | null; email: string; locale: string }[];
  const link = `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts`;
  let n = 0;
  for (const d of rows) {
    const until = new Date(d.refresh_expires_at);
    const queued = await enqueueEmail(ctx.db, now, {
      to: d.email, template: 'app_phone_expiring',
      payload: { locale: d.locale, phone: d.label ?? '', recipient: d.role === 'caregiver' ? d.recipient_name ?? '' : '', until: until.toISOString(), link },
      dedupeKey: key(d.id, until),
    });
    if (queued) n++;
  }
  return n;
}
