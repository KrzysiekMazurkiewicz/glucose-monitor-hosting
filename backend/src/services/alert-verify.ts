import { randomInt, timingSafeEqual } from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { randomToken, sha256Hex } from '../crypto/password.js';
import { alertLang, T } from '../i18n/alert-lang.js';
import { loadRecipients, parseUnsubscribeToken, smsAvailable, smsSenderFor, type RecipientView } from './alert-channels.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { enqueueEmail } from './outbox.js';

/*
 * Potwierdzanie kanałów e-mail i SMS odbiorców (AUD-006). Dopiero potwierdzony adres dostaje alarmy (alert-channels.ts verifiedChannelSql), a „Zajmuję się”
 * z linku i odpowiedź SMS działają tylko z potwierdzonego kanału (alerts.ts). Telegram potwierdza /start, push to urządzenie właściciela – bez zmian.
 *  - e-mail: link z jednorazowym tokenem (w bazie SHA-256, ważny 7 dni) → strona /alerts/confirm z jednym przyciskiem → POST /v1/alerts/confirm;
 *  - SMS: 6-cyfrowy kod (24 h, 5 błędnych prób = blokada tego kodu) → właściciel wpisuje go w panelu (POST …/channels/:id/verify). Kod losuje i wysyła
 *    proces z Twilio (orchestrator; testy i tryb jednoprocesowy od razu), więc API zapisuje tylko prośbę;
 *  - ponowne wysłanie (POST …/channels/:id/resend): najwyżej raz na minutę na kanał, 5 na dobę na adres (także z innych kont), 30 na dobę na konto;
 *  - adres potwierdzonego konta (AUD-001) dodany jako kanał jest potwierdzony od razu;
 *  - kanały sprzed migracji 056 (decyzja właściciela 8.10.2026): alarmy idą dalej, jedna prośba (pętla utrzymania), po 14 dniach od niej bez potwierdzenia
 *    kanał jest wyłączany z audytem.
 * W mailu i SMS-ie potwierdzającym tylko link / kod – bez imienia osoby, wartości glikemii i adresu konta. Logi bez adresów, tokenów i kodów.
 */

export const VERIFY_EMAIL_TTL_DAYS = 7;
const SMS_CODE_TTL_MS = 24 * 3_600_000;
export const CODE_ATTEMPTS = 5;
const RESEND_GAP_MS = 60_000;
const PER_ADDRESS_PER_DAY = 5;
const PER_ACCOUNT_PER_DAY = 30;
/** kanał sprzed migracji 056 dostaje alarmy jeszcze tyle dni od prośby o potwierdzenie */
export const GRACE_DAYS = 14;
const DAY = 86_400_000;
/** wiersze próśb starsze niż to (limity liczą tylko dobę) znikają przy kolejnej prośbie konta */
const KEEP_MS = 30 * DAY;

const addressHash = (kind: string, address: string) => sha256Hex(`${kind}:${address}`);
const codeHash = (channelId: string, code: string) => sha256Hex(`${channelId}:${code}`);
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sameMailbox = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** link z maila potwierdzającego: hash route jak link alarmu; front przenosi token do fragmentu adresu (lib/hashRoute) */
export const channelConfirmUrl = (appUrl: string, token: string) => `${appUrl.replace(/\/$/, '')}/#/alerts/confirm?token=${encodeURIComponent(token)}`;

interface ChannelCtx {
  id: string; recipient_id: string; account_id: string; kind: 'sms' | 'email' | 'telegram' | 'push'; address: string; verified_at: Date | null; verify_grace: boolean;
  /** język odbiorcy, inaczej konta (mail i SMS potwierdzający) */
  locale: string; account_email: string; account_verified: boolean;
}
const CHANNEL_CTX_SQL = `SELECT c.id, c.recipient_id, r.account_id, c.kind, c.address, c.verified_at, c.verify_grace, COALESCE(r.locale, a.locale) AS locale,
            a.email AS account_email, (a.email_verified_at IS NOT NULL) AS account_verified
       FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id JOIN accounts a ON a.id = r.account_id`;

/** kanał konta pod blokadą wiersza (prośby i kody jednego kanału po kolei); 404 jak przy innych trasach kanału */
async function lockedChannel(q: Queryable, accountId: string, recipientId: string, channelId: string): Promise<ChannelCtx> {
  if (!(await q.query('SELECT 1 FROM alert_recipients WHERE id=$1 AND account_id=$2', [recipientId, accountId])).rowCount) {
    throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  }
  const ch = (await q.query(`${CHANNEL_CTX_SQL} WHERE c.id=$1 AND c.recipient_id=$2 FOR UPDATE OF c`, [channelId, recipientId])).rows[0] as ChannelCtx | undefined;
  if (!ch) throw new ProblemError(404, 'channel_not_found', 'No such channel');
  return ch;
}

async function recipientView(q: Queryable, accountId: string, recipientId: string, now: Date): Promise<RecipientView> {
  const v = (await loadRecipients(q, accountId, now)).find((r) => r.id === recipientId);
  if (!v) throw new ProblemError(404, 'recipient_not_found', 'No such recipient');
  return v;
}

/**
 * Kanał potwierdzony: alarmy idą od następnej wysyłki. Kanał wyłączony przez system (okres przejściowy minął) albo po wypisie wraca, bo odbiorca właśnie się
 * zgodził; kanał wyłączony przez właściciela zostaje wyłączony. Pozostałe prośby tego kanału przestają działać.
 */
async function markVerified(q: Queryable, ch: { id: string; account_id: string; kind: string }, now: Date, via: 'link' | 'code' | 'account_email'): Promise<void> {
  const r = await q.query(
    `UPDATE alert_channels SET verified_at=$2, unsubscribed_at=NULL, verify_grace=false,
            enabled = CASE WHEN unsubscribed_at IS NOT NULL OR (verify_grace AND verify_deadline <= $2) THEN true ELSE enabled END
      WHERE id=$1 AND verified_at IS NULL RETURNING id`,
    [ch.id, now],
  );
  await q.query('UPDATE alert_channel_verifications SET used_at=$2 WHERE channel_id=$1 AND used_at IS NULL', [ch.id, now]);
  if (r.rowCount) await audit(q, now, { actorType: 'system', action: 'alerts.channel_verified', entityType: 'account', entityId: ch.account_id, meta: { channel: ch.kind, via } });
}

type RequestOutcome = 'requested' | 'verified' | 'throttled' | 'unavailable';

/**
 * Prośba o potwierdzenie kanału e-mail / SMS (wołający trzyma blokadę wiersza kanału). Limity: RESEND_GAP_MS na kanał, PER_ADDRESS_PER_DAY na adres (wszystkie
 * konta), PER_ACCOUNT_PER_DAY na konto. `manual` (przycisk w panelu) – przekroczenie = 429 `verification_resend_throttled`; `auto` (nowy kanał, kanał sprzed 056)
 * – `throttled` bez błędu (panel pokaże „czeka na potwierdzenie” i pozwoli wysłać ponownie). SMS czeka w tabeli na wysyłkę (`flushChannelCodes`).
 */
async function requestVerification(ctx: Ctx, q: Queryable, ch: ChannelCtx, now: Date, mode: 'manual' | 'auto'): Promise<RequestOutcome> {
  if (ch.verified_at || (ch.kind !== 'sms' && ch.kind !== 'email')) return 'verified';
  if (ch.kind === 'email' && ch.account_verified && sameMailbox(ch.address, ch.account_email)) {
    await markVerified(q, ch, now, 'account_email');
    return 'verified';
  }
  if (ch.kind === 'sms' && !smsAvailable(ctx.config)) {
    if (mode === 'manual') throw new ProblemError(503, 'sms_unavailable', 'SMS is not configured on this server');
    return 'unavailable';
  }
  const hash = addressHash(ch.kind, ch.address);
  const dayAgo = new Date(now.getTime() - DAY);
  await q.query('DELETE FROM alert_channel_verifications WHERE account_id=$1 AND created_at < $2', [ch.account_id, new Date(now.getTime() - KEEP_MS)]);
  const used = (await q.query(
    `SELECT (SELECT max(created_at) FROM alert_channel_verifications WHERE channel_id=$1) AS last,
            (SELECT count(*)::int FROM alert_channel_verifications WHERE address_hash=$2 AND created_at > $4) AS per_address,
            (SELECT min(created_at) FROM alert_channel_verifications WHERE address_hash=$2 AND created_at > $4) AS first_address,
            (SELECT count(*)::int FROM alert_channel_verifications WHERE account_id=$3 AND created_at > $4) AS per_account,
            (SELECT min(created_at) FROM alert_channel_verifications WHERE account_id=$3 AND created_at > $4) AS first_account`,
    [ch.id, hash, ch.account_id, dayAgo],
  )).rows[0] as { last: Date | null; per_address: number; first_address: Date | null; per_account: number; first_account: Date | null };
  const waits = [
    used.last ? RESEND_GAP_MS - (now.getTime() - new Date(used.last).getTime()) : 0,
    used.per_address >= PER_ADDRESS_PER_DAY && used.first_address ? new Date(used.first_address).getTime() + DAY - now.getTime() : 0,
    used.per_account >= PER_ACCOUNT_PER_DAY && used.first_account ? new Date(used.first_account).getTime() + DAY - now.getTime() : 0,
  ];
  const wait = Math.max(...waits);
  if (wait > 0) {
    if (mode === 'auto') return 'throttled';
    throw new ProblemError(429, 'verification_resend_throttled', 'A confirmation was sent a moment ago – check the inbox or the phone, or try again later', { retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)) });
  }
  if (ch.kind === 'email') {
    const token = randomToken(32);
    await q.query(
      `INSERT INTO alert_channel_verifications(account_id, channel_id, kind, address_hash, token_hash, created_at, sent_at, expires_at) VALUES ($1,$2,'email',$3,$4,$5,$5,$6)`,
      [ch.account_id, ch.id, hash, sha256Hex(token), now, new Date(now.getTime() + VERIFY_EMAIL_TTL_DAYS * DAY)],
    );
    await enqueueEmail(q, now, {
      to: ch.address, template: 'alert_channel_verification',
      payload: { link: channelConfirmUrl(ctx.config.appUrl, token), expiresInDays: VERIFY_EMAIL_TTL_DAYS, locale: ch.locale },
    });
    await startGrace(q, ch.id, now);
  } else {
    // kod losuje wysyłający (flushChannelCodes) – w bazie nigdy nie ma kodu jawnie
    await q.query(`INSERT INTO alert_channel_verifications(account_id, channel_id, kind, address_hash, created_at) VALUES ($1,$2,'sms',$3,$4)`, [ch.account_id, ch.id, hash, now]);
  }
  await q.query('UPDATE alert_channels SET verify_sent_at=$2 WHERE id=$1', [ch.id, now]);
  return 'requested';
}

/** kanał sprzed 056: 14 dni liczą się od prośby, która naprawdę wyszła (e-mail w outboxie, SMS przyjęty przez Twilio) */
async function startGrace(q: Queryable, channelId: string, now: Date): Promise<void> {
  await q.query(
    `UPDATE alert_channels SET verify_deadline=$2 WHERE id=$1 AND verify_grace AND verify_deadline IS NULL AND verified_at IS NULL`,
    [channelId, new Date(now.getTime() + GRACE_DAYS * DAY)],
  );
}

/** nowy kanał e-mail / SMS (panel): od razu prośba o potwierdzenie, o ile limity pozwalają (inaczej panel pozwoli wysłać ponownie) */
export async function requestNewChannelVerification(ctx: Ctx, channelId: string): Promise<void> {
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    const ch = (await tx.query(`${CHANNEL_CTX_SQL} WHERE c.id=$1 FOR UPDATE OF c`, [channelId])).rows[0] as ChannelCtx | undefined;
    if (ch) await requestVerification(ctx, tx, ch, now, 'auto');
  });
  await flushChannelCodes(ctx);
}

/** POST /v1/me/alerts/recipients/:id/channels/:channelId/resend – nowa prośba (link albo kod); kanał potwierdzony, Telegram i push – bez zmian */
export async function resendChannelVerification(ctx: Ctx, accountId: string, recipientId: string, channelId: string): Promise<RecipientView> {
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    const ch = await lockedChannel(tx, accountId, recipientId, channelId);
    await requestVerification(ctx, tx, ch, now, 'manual');
  });
  await flushChannelCodes(ctx);
  return recipientView(ctx.db, accountId, recipientId, now);
}

/**
 * POST /v1/me/alerts/recipients/:id/channels/:channelId/verify – kod z SMS-a (odbiorca podaje go właścicielowi). Błędny kod = 422 `invalid_code` z `attemptsLeft`;
 * piąty błędny i każdy kolejny = 409 `code_locked` (potrzebny nowy kod); brak ważnego kodu = 409 `code_expired`. Kanał potwierdzony i e-mail (potwierdza się
 * linkiem) – bez zmian.
 */
export async function verifyChannelCode(ctx: Ctx, accountId: string, recipientId: string, channelId: string, code: string): Promise<RecipientView> {
  const now = ctx.clock.now();
  // licznik błędnych prób musi przetrwać odmowę: wynik wraca z transakcji, a błąd rzucamy dopiero po commicie
  const out = await withTx(ctx.db, async (tx): Promise<'ok' | 'expired' | 'locked' | { left: number }> => {
    const ch = await lockedChannel(tx, accountId, recipientId, channelId);
    if (ch.verified_at || ch.kind !== 'sms') return 'ok';
    const v = (await tx.query(
      `SELECT id, token_hash, attempts, expires_at FROM alert_channel_verifications
        WHERE channel_id=$1 AND kind='sms' AND used_at IS NULL AND token_hash IS NOT NULL ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [channelId],
    )).rows[0] as { id: string; token_hash: string; attempts: number; expires_at: Date } | undefined;
    if (!v || new Date(v.expires_at).getTime() <= now.getTime()) return 'expired';
    if (v.attempts >= CODE_ATTEMPTS) return 'locked';
    if (!sameHash(v.token_hash, codeHash(channelId, code))) {
      const n = v.attempts + 1;
      await tx.query('UPDATE alert_channel_verifications SET attempts=$2 WHERE id=$1', [v.id, n]);
      return n >= CODE_ATTEMPTS ? 'locked' : { left: CODE_ATTEMPTS - n };
    }
    await markVerified(tx, ch, now, 'code');
    return 'ok';
  });
  if (out === 'expired') throw new ProblemError(409, 'code_expired', 'No valid code – send a new one');
  if (out === 'locked') throw new ProblemError(409, 'code_locked', 'Too many wrong codes – send a new one');
  if (out !== 'ok') throw new ProblemError(422, 'invalid_code', 'Wrong code', { attemptsLeft: out.left });
  return recipientView(ctx.db, accountId, recipientId, now);
}

/**
 * POST /v1/alerts/confirm – jednorazowy token z maila potwierdzającego (bez logowania: odbiorca nie ma konta). Odmowy jak przy potwierdzeniu adresu konta:
 * `token_used`, `token_expired`, `invalid_token` (401); kanał usunięty w międzyczasie = `invalid_token`.
 */
export async function confirmChannelEmail(ctx: Ctx, token: string): Promise<{ ok: true; kind: 'email' }> {
  const now = ctx.clock.now();
  const hash = sha256Hex(token);
  const r = (await ctx.db.query(
    `UPDATE alert_channel_verifications SET used_at=$2 WHERE token_hash=$1 AND kind='email' AND used_at IS NULL AND expires_at > $2 RETURNING channel_id, account_id`,
    [hash, now],
  )).rows[0] as { channel_id: string | null; account_id: string } | undefined;
  if (!r) {
    const ex = (await ctx.db.query(`SELECT used_at FROM alert_channel_verifications WHERE token_hash=$1 AND kind='email'`, [hash])).rows[0] as { used_at: Date | null } | undefined;
    if (ex?.used_at) throw new ProblemError(401, 'token_used', 'This link has already been used');
    if (ex) throw new ProblemError(401, 'token_expired', 'This link has expired');
    throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  }
  if (!r.channel_id) throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  await markVerified(ctx.db, { id: r.channel_id, account_id: r.account_id, kind: 'email' }, now, 'link');
  return { ok: true, kind: 'email' };
}

/**
 * POST /v1/alerts/unsubscribe – wypis z maila alarmu (link w treści i one-click z nagłówka List-Unsubscribe, RFC 8058): kanał e-mail wyłączony i znowu
 * niepotwierdzony (właściciel może go włączyć, ale alarmy pójdą dopiero po nowym potwierdzeniu), audyt. Powtórny wypis – bez zmian; zły token = 401 `invalid_token`.
 */
export async function unsubscribeChannel(ctx: Ctx, token: string): Promise<{ ok: true }> {
  const channelId = parseUnsubscribeToken(ctx.config.jwtSecret, token);
  if (!channelId) throw new ProblemError(401, 'invalid_token', 'Link is invalid');
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    const r = (await tx.query(
      `UPDATE alert_channels c SET enabled=false, verified_at=NULL, verify_grace=false, unsubscribed_at=$2 FROM alert_recipients r
        WHERE c.id=$1 AND r.id = c.recipient_id AND c.kind='email' AND c.unsubscribed_at IS NULL RETURNING r.account_id`,
      [channelId, now],
    )).rows[0] as { account_id: string } | undefined;
    if (!r) return;
    await tx.query('UPDATE alert_channel_verifications SET used_at=$2 WHERE channel_id=$1 AND used_at IS NULL', [channelId, now]);
    await audit(tx, now, { actorType: 'system', action: 'alerts.channel_unsubscribed', entityType: 'account', entityId: r.account_id, meta: { channel: 'email' } });
  });
  return { ok: true };
}

/** SMS z kodem: marka, kod i co z nim zrobić – bez imienia osoby i bez danych zdrowotnych */
export function smsCodeText(code: string, locale: string, brand: string): string {
  return T(alertLang(locale),
    `${brand}: kod potwierdzający ${code}. Podaj go osobie, która dodała ten numer do powiadomień. Jeśli nikt Cię o to nie prosił, zignoruj tę wiadomość.`,
    `${brand}: confirmation code ${code}. Give it to the person who added this number to notifications. If nobody asked you, ignore this message.`,
    `${brand}: Bestätigungscode ${code}. Gib ihn der Person, die diese Nummer für Benachrichtigungen eingetragen hat. Wenn dich niemand darum gebeten hat, ignoriere diese Nachricht.`);
}

/**
 * Wysyłka kodów SMS czekających w alert_channel_verifications (proces z Twilio: orchestrator w pętli utrzymania, testy i tryb jednoprocesowy od razu po prośbie).
 * Wiersz zajmowany atomowo (sent_at), kod losowany tuż przed wysyłką; nieudana wysyłka zamyka prośbę (właściciel wyśle ponownie). Prośby starsze niż ważność kodu
 * (proces bez Twilio przez dobę) wygasają bez wysyłki.
 */
export async function flushChannelCodes(ctx: Ctx, max = 50): Promise<number> {
  if (!ctx.sms || !smsAvailable(ctx.config)) return 0;
  const now = ctx.clock.now();
  await ctx.db.query(`UPDATE alert_channel_verifications SET used_at=$1 WHERE kind='sms' AND sent_at IS NULL AND used_at IS NULL AND created_at <= $2`, [now, new Date(now.getTime() - SMS_CODE_TTL_MS)]);
  let sent = 0;
  for (let n = 0; n < max; n++) {
    const v = (await ctx.db.query(
      `UPDATE alert_channel_verifications SET sent_at=$1
        WHERE id = (SELECT id FROM alert_channel_verifications WHERE kind='sms' AND sent_at IS NULL AND used_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, channel_id`,
      [now],
    )).rows[0] as { id: string; channel_id: string | null } | undefined;
    if (!v) break;
    const ch = v.channel_id ? (await ctx.db.query(`${CHANNEL_CTX_SQL} WHERE c.id=$1`, [v.channel_id])).rows[0] as ChannelCtx | undefined : undefined;
    const from = ch ? smsSenderFor(ctx.config, ch.address) : null;
    if (!ch || ch.verified_at || !from) {
      await ctx.db.query('UPDATE alert_channel_verifications SET used_at=$2 WHERE id=$1', [v.id, now]);
      continue;
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await ctx.db.query('UPDATE alert_channel_verifications SET token_hash=$2, expires_at=$3 WHERE id=$1', [v.id, codeHash(ch.id, code), new Date(now.getTime() + SMS_CODE_TTL_MS)]);
    const res = await ctx.sms.send(ch.address, smsCodeText(code, ch.locale, ctx.config.brand), { from });
    if (!res.ok) {
      await ctx.db.query('UPDATE alert_channel_verifications SET used_at=$2 WHERE id=$1', [v.id, now]);
      ctx.log.warn({ channel_id: ch.id, error: res.error }, 'alerts: confirmation code not sent');
      continue;
    }
    await startGrace(ctx.db, ch.id, now);
    sent++;
  }
  return sent;
}

/**
 * Pętla utrzymania: kanały e-mail / SMS sprzed migracji 056 dostają JEDNĄ prośbę o potwierdzenie (SMS dopiero, gdy serwer ma Twilio – do tego czasu SMS i tak
 * nie wychodzi, a 14 dni nie biegnie), a po 14 dniach od niej bez potwierdzenia są wyłączane z audytem (panel: „wyłączony – nie potwierdzono”). Potem kody SMS.
 */
export async function maintainChannelVerification(ctx: Ctx): Promise<{ requested: number; disabled: number; codes: number }> {
  const now = ctx.clock.now();
  let requested = 0;
  const legacy = (await ctx.db.query(
    `SELECT id FROM alert_channels WHERE verify_grace AND verified_at IS NULL AND verify_sent_at IS NULL AND enabled AND kind IN ('sms', 'email') ORDER BY created_at, id LIMIT 200`,
  )).rows as { id: string }[];
  for (const { id } of legacy) {
    const out = await withTx(ctx.db, async (tx) => {
      const ch = (await tx.query(`${CHANNEL_CTX_SQL} WHERE c.id=$1 AND c.verify_grace AND c.verify_sent_at IS NULL FOR UPDATE OF c`, [id])).rows[0] as ChannelCtx | undefined;
      return ch ? requestVerification(ctx, tx, ch, now, 'auto') : null;
    });
    if (out === 'requested') requested++;
  }
  const lapsed = (await ctx.db.query(
    `UPDATE alert_channels c SET enabled=false FROM alert_recipients r
      WHERE r.id = c.recipient_id AND c.verify_grace AND c.verified_at IS NULL AND c.verify_deadline <= $1 AND c.enabled
      RETURNING c.kind, r.account_id`,
    [now],
  )).rows as { kind: string; account_id: string }[];
  for (const x of lapsed) {
    await audit(ctx.db, now, { actorType: 'system', action: 'alerts.channel_unverified_disabled', entityType: 'account', entityId: x.account_id, meta: { channel: x.kind } });
  }
  return { requested, disabled: lapsed.length, codes: await flushChannelCodes(ctx) };
}
