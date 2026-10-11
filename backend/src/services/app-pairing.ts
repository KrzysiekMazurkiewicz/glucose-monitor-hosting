import { createHash, randomBytes } from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { ownerNameFromEmail } from './alert-channels.js';
import { insertDevice, replaceInstall, type AppDeviceInput, type AppSession } from './app-auth.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { liveSubscriptionSql } from './live-subscriptions.js';
import { enqueueEmail } from './outbox.js';

/*
 * Telefony opiekunów (plan-mobile.md B8; polecenie właściciela 11.10.2026: „telefony opiekunów – drugi rodzic, babcia z własnym telefonem”).
 * Właściciel (panel WWW albo jego telefon) daje odbiorcy alarmów – nie sobie – kod z 10 znaków Crockford base32 (bez I, L, O, U; 50 bitów), ważny 1 h,
 * jednorazowy, jeden naraz na odbiorcę (nowy zastępuje poprzedni). Opiekun wpisuje go w aplikacji („Mam kod od rodziny”): najpierw podgląd (czyja rodzina,
 * jako kto, czyje alarmy), potem połączenie. Telefon staje się urządzeniem tego odbiorcy (app_devices, rola `caregiver`) z własną sesją bez hasła:
 *  - po włączeniu alarmów w aplikacji dzwoni przy alarmach kanału push tego odbiorcy (dyżury, SMS zapasowy, „Zajmuję się” – jak każdy kanał odbiorcy);
 *  - widzi cukier, alarmy i dyżury wszystkich osób konta (/v1/care/*: odbiorcy są dziś na całe konto), bez ustawień, płatności i danych rodziny z /v1/me*.
 * Właściciel dostaje e-mail o każdym nowym telefonie opiekuna; odłącza go w panelu (Telefony z aplikacją) albo usuwając odbiorcę (telefon znika kaskadowo).
 * W bazie tylko SHA-256 kodu. Zgadywanie: 2^50 kombinacji, kod żyje godzinę, a POST /v1/app/pair* ma ostry limit per IP (routes/auth.ts).
 */

export const PAIR_CODE_TTL_MS = 60 * 60_000;
/** najwyżej tyle telefonów opiekuna na jednego odbiorcę (telefon i tablet babci); nadmiar to 409, nigdy ciche odłączenie */
export const CAREGIVER_PHONE_LIMIT = 3;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** 10 znaków z 32: bajt & 31 (256 dzieli się przez 32, więc rozkład równy) */
export function newPairCode(): string {
  return [...randomBytes(10)].map((b) => ALPHABET[b & 31]).join('');
}

/** kod wpisany przez człowieka → postać kanoniczna albo null: wielkie litery, bez spacji i kresek; O → 0, I i L → 1 (jak dekodowanie Crockforda) */
export function normalizePairCode(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return CODE_RE.test(s) ? s : null;
}

/** kod do pokazania: XXXX-XXXX-XX (jak pole w aplikacji) */
export const formatPairCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;

const invalidCode = () => new ProblemError(404, 'pairing_code_invalid', 'This code does not work: it is mistyped, already used or older than an hour. Ask for a new one.');
const phoneLimit = () => new ProblemError(409, 'caregiver_phone_limit', `At most ${CAREGIVER_PHONE_LIMIT} phones per recipient: disconnect one in the panel first`);

/** żywe telefony opiekuna jednego odbiorcy (limit CAREGIVER_PHONE_LIMIT) */
async function livePhonesOf(q: Queryable, recipientId: string): Promise<number> {
  return (await q.query(`SELECT count(*)::int AS n FROM app_devices WHERE recipient_id=$1 AND role='caregiver' AND revoked_at IS NULL`, [recipientId])).rows[0]!.n as number;
}

/** imię rodziny do pokazania opiekunowi: imię właściciela z listy odbiorców (zmienialne w panelu), bez adresu e-mail */
export async function familyName(q: Queryable, accountId: string): Promise<string> {
  const owner = (await q.query('SELECT name FROM alert_recipients WHERE account_id=$1 AND is_owner ORDER BY created_at LIMIT 1', [accountId])).rows[0] as { name: string } | undefined;
  if (owner) return owner.name;
  const acc = (await q.query('SELECT email FROM accounts WHERE id=$1', [accountId])).rows[0] as { email: string } | undefined;
  return ownerNameFromEmail(acc?.email ?? '');
}

/** osoby konta (jak ekran Start: żywa subskrypcja z instancją), od najstarszej; aplikacja robi z subdomeny imię */
export async function peopleOf(q: Queryable, accountId: string): Promise<{ subscriptionId: string; subdomain: string }[]> {
  return (await q.query(
    `SELECT s.id AS "subscriptionId", i.subdomain FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
      WHERE s.account_id = $1 AND ${liveSubscriptionSql()} ORDER BY s.created_at, s.id`,
    [accountId],
  )).rows as { subscriptionId: string; subdomain: string }[];
}

/**
 * POST /v1/me/alerts/recipients/:id/app-pairing: nowy kod dla odbiorcy (poprzedni niewykorzystany przestaje działać). Odbiorca-właściciel → 409 `pairing_owner`
 * (właściciel loguje się w aplikacji hasłem); odbiorca z kompletem telefonów → 409 `caregiver_phone_limit`. Kod wraca tylko w tej odpowiedzi.
 */
export async function issuePairingCode(ctx: Ctx, accountId: string, recipientId: string): Promise<{ recipientId: string; code: string; expiresAt: string }> {
  const now = ctx.clock.now();
  const code = newPairCode();
  const expiresAt = new Date(now.getTime() + PAIR_CODE_TTL_MS);
  await withTx(ctx.db, async (tx) => {
    const r = (await tx.query('SELECT is_owner FROM alert_recipients WHERE id=$1 AND account_id=$2 FOR UPDATE', [recipientId, accountId])).rows[0] as { is_owner: boolean } | undefined;
    if (!r) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
    if (r.is_owner) throw new ProblemError(409, 'pairing_owner', 'The account owner signs in to the app with the password, not with a code');
    if ((await livePhonesOf(tx, recipientId)) >= CAREGIVER_PHONE_LIMIT) throw phoneLimit();
    await tx.query('DELETE FROM app_pairing_codes WHERE recipient_id=$1 AND used_at IS NULL', [recipientId]);
    await tx.query(
      'INSERT INTO app_pairing_codes(account_id, recipient_id, code_hash, created_at, expires_at) VALUES ($1,$2,$3,$4,$5)',
      [accountId, recipientId, sha(code), now, expiresAt],
    );
    await audit(tx, now, { actorType: 'customer', actorId: accountId, action: 'alerts.pairing_code', entityType: 'account', entityId: accountId });
  });
  return { recipientId, code: formatPairCode(code), expiresAt: expiresAt.toISOString() };
}

/** DELETE /v1/me/alerts/recipients/:id/app-pairing: niewykorzystany kod odbiorcy przestaje działać (już sparowanych telefonów nie rusza) */
export async function cancelPairingCode(ctx: Ctx, accountId: string, recipientId: string): Promise<void> {
  const r = await ctx.db.query('SELECT 1 FROM alert_recipients WHERE id=$1 AND account_id=$2', [recipientId, accountId]);
  if (!r.rowCount) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  await ctx.db.query('DELETE FROM app_pairing_codes WHERE recipient_id=$1 AND used_at IS NULL', [recipientId]);
}

interface OpenCode { id: string; account_id: string; recipient_id: string; name: string; expires_at: Date }

/** ważny kod (niewykorzystany, nieprzeterminowany, konto żyje, odbiorca nie jest właścicielem) albo null; `lock` = FOR UPDATE do połączenia */
async function openCode(q: Queryable, code: string, now: Date, lock: boolean): Promise<OpenCode | null> {
  return ((await q.query(
    `SELECT c.id, c.account_id, c.recipient_id, c.expires_at, r.name
       FROM app_pairing_codes c JOIN alert_recipients r ON r.id = c.recipient_id JOIN accounts a ON a.id = c.account_id
      WHERE c.code_hash = $1 AND c.used_at IS NULL AND c.expires_at > $2 AND a.deleted_at IS NULL AND NOT r.is_owner${lock ? ' FOR UPDATE OF c' : ''}`,
    [sha(code), now],
  )).rows[0] as OpenCode | undefined) ?? null;
}

export interface PairingPreview {
  /** imię właściciela konta (lista odbiorców), bez e-maila */
  family: string;
  /** jako kto ten telefon będzie na liście odbiorców */
  recipientName: string;
  /** osoby, których alarmy i cukier telefon dostanie */
  people: { subdomain: string }[];
  expiresAt: string;
}

/** POST /v1/app/pair/check: podgląd przed połączeniem; zły, zużyty albo stary kod → 404 `pairing_code_invalid` (zawsze ten sam, bez wskazówki, co nie pasuje) */
export async function previewPairing(ctx: Ctx, raw: string): Promise<PairingPreview> {
  const code = normalizePairCode(raw);
  const row = code ? await openCode(ctx.db, code, ctx.clock.now(), false) : null;
  if (!row) throw invalidCode();
  return {
    family: await familyName(ctx.db, row.account_id),
    recipientName: row.name,
    people: (await peopleOf(ctx.db, row.account_id)).map((p) => ({ subdomain: p.subdomain })),
    expiresAt: new Date(row.expires_at).toISOString(),
  };
}

/**
 * POST /v1/app/pair: połączenie telefonu opiekuna. Kod zużyty w tej samej transakcji co nowy telefon (dwa równoległe połączenia tym samym kodem: drugie dostaje
 * 404). Poprzednia sesja tej instalacji aplikacji zostaje odłączona (jak przy logowaniu). E-mail do właściciela (potwierdzony adres) w tej samej transakcji.
 */
export async function pairCaregiver(ctx: Ctx, raw: string, device: AppDeviceInput): Promise<AppSession> {
  const code = normalizePairCode(raw);
  if (!code) throw invalidCode();
  const now = ctx.clock.now();
  return withTx(ctx.db, async (tx) => {
    const row = await openCode(tx, code, now, true);
    if (!row) throw invalidCode();
    await tx.query('SELECT 1 FROM alert_recipients WHERE id=$1 FOR UPDATE', [row.recipient_id]); // limit telefonów odbiorcy bez wyścigu
    await replaceInstall(tx, device.installId, now);
    if ((await livePhonesOf(tx, row.recipient_id)) >= CAREGIVER_PHONE_LIMIT) throw phoneLimit();
    const session = await insertDevice(ctx, tx, { accountId: row.account_id, role: 'caregiver', recipientId: row.recipient_id, authMethod: 'pairing', device, now });
    await tx.query('UPDATE app_pairing_codes SET used_at=$2, device_id=$3 WHERE id=$1', [row.id, now, session.deviceId]);
    await audit(tx, now, {
      actorType: 'customer', actorId: row.account_id, action: 'customer.app_paired', entityType: 'app_device', entityId: session.deviceId, meta: { platform: device.platform },
    });
    const acc = (await tx.query('SELECT email, locale, email_verified_at FROM accounts WHERE id=$1', [row.account_id])).rows[0] as { email: string; locale: string | null; email_verified_at: Date | null };
    if (acc.email_verified_at) {
      await enqueueEmail(tx, now, {
        to: acc.email, template: 'app_phone_paired',
        payload: { locale: acc.locale, recipient: row.name, phone: device.label ?? null, link: `${ctx.config.appUrl.replace(/\/$/, '')}/dashboard/alerts` },
        dedupeKey: `app-paired:${session.deviceId}`,
      });
    }
    return session;
  });
}
