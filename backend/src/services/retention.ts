import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { DAY_MS } from '../domain/time.js';
import { audit } from './audit.js';
import { sealLegacySchoolTokens } from './school.js';

/*
 * Retencja i usuwanie danych osobowych (RODO art. 5 ust. 1 lit. e, art. 17; dane zdrowotne – art. 9).
 * Dane księgowe (payments, zużyte kody promocyjne) zostają z mocy przepisów – bez PII poza identyfikatorami.
 */

/**
 * Dyżury i Udostępnianie trzymają dane art. 9: `shift_settings.last_report` (imiona i statystyki cukru) oraz linki.
 * Kasowane przy anonimizacji konta i przy purge ostatniej subskrypcji (retencja nie woła `eraseAccount`).
 */
export async function eraseShiftAndShare(tx: Queryable, accountId: string): Promise<void> {
  await tx.query('DELETE FROM share_links WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM shift_overrides WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM shift_slots WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM shift_settings WHERE account_id=$1', [accountId]);
}

/**
 * To, co sesja sprzed potwierdzenia adresu mogła podpiąć do konta bez osoby: odbiorcy alarmów z kanałami, kody Telegrama, urządzenia push, Dyżury,
 * linki, lista pierwszych kroków. Kasowane, gdy konto przejmuje ktoś, o kim nie wiadomo, czy zakładał konto (potwierdzenie linkiem z innej przeglądarki,
 * ponowna rejestracja na niepotwierdzony adres) – obca osoba nie zostawia sobie w cudzym koncie odbiorcy alarmów ani urządzenia (AUD-001;
 * „Trojan Identifier” u Sudhodanana i Paverda, USENIX Security 2022). Wywołujący trzyma transakcję.
 */
export async function erasePendingSetup(tx: Queryable, accountId: string): Promise<void> {
  await eraseShiftAndShare(tx, accountId);
  await tx.query('DELETE FROM alert_recipients WHERE account_id=$1', [accountId]); // kanały kaskadowo
  await tx.query('DELETE FROM telegram_link_codes WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM push_subscriptions WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM onboarding_state WHERE account_id=$1', [accountId]);
}

/**
 * Anonimizacja konta po RODO (DELETE /v1/me): e-mail, hasło, 2FA, zgody, kraj, sesje (także telefonów z aplikacją) oraz wszystko, co adresowano do tego
 * e-maila (outbox, lista oczekujących) i co trzymało odpowiedzi API (klucze idempotencji). Wywołujący trzyma transakcję.
 */
export async function eraseAccount(tx: Queryable, accountId: string, now: Date): Promise<void> {
  await eraseShiftAndShare(tx, accountId);
  const email = (await tx.query('SELECT email FROM accounts WHERE id=$1', [accountId])).rows[0]?.email as string | undefined;
  await tx.query(
    `UPDATE accounts SET email=$2, password_hash=NULL, totp_secret_enc=NULL, totp_enabled=false, consents='{}'::jsonb, country=NULL,
       token_version=token_version+1, deleted_at=$3 WHERE id=$1`,
    [accountId, `deleted+${accountId}@invalid.local`, now],
  );
  await tx.query('DELETE FROM magic_links WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM alert_recipients WHERE account_id=$1', [accountId]); // odbiorcy rodziny z kanałami (Telegram, SMS, push, e-mail – kaskadowo alert_channels)
  await tx.query('DELETE FROM alert_deliveries WHERE account_id=$1', [accountId]); // doręczenia alarmów: imiona odbiorców i koszt SMS (P15)
  await tx.query('DELETE FROM alert_channel_verifications WHERE account_id=$1', [accountId]); // prośby o potwierdzenie adresów odbiorców (skróty adresów, AUD-006)
  await tx.query('DELETE FROM telegram_link_codes WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM onboarding_state WHERE account_id=$1', [accountId]); // lista pierwszych kroków (stan interfejsu konta)
  await tx.query('DELETE FROM push_subscriptions WHERE account_id=$1', [accountId]); // subskrypcje push urządzeń
  await tx.query('DELETE FROM app_devices WHERE account_id=$1', [accountId]); // telefony z aplikacją: model, wersje, token Firebase, skróty tokenów sesji
  await tx.query('DELETE FROM idempotency_keys WHERE account_id=$1', [accountId]);
  if (email) {
    await tx.query('DELETE FROM email_outbox WHERE lower(to_email) = lower($1)', [email]);
    await tx.query('DELETE FROM waitlist WHERE lower(email) = lower($1)', [email]);
  }
}

export interface RetentionReport {
  outbox: number;
  webhookEvents: number;
  alertLog: number;
  /** zakończone aktywacje trybów starsze niż ALERT_LOG_RETENTION_DAYS (historia „Choroba”, „Sport” to dane zdrowotne) */
  modeHistory: number;
  auditLog: number;
  magicLinks: number;
  telegramCodes: number;
  schoolTokens: number;
  /** wygasłe linki Udostępniania (30 dni po expires_at) */
  shareLinks: number;
  /** konta z niepotwierdzonym adresem i bez osób starsze niż UNVERIFIED_ACCOUNT_TTL_DAYS (AUD-001) */
  unverifiedAccounts: number;
}

const BATCH = 1000;
/** partii na tabelę w jednym ticku – zaległość po wdrożeniu znika w kilka ticków, a tick nie trzyma bazy długo */
const MAX_BATCHES = 20;
/** wygasłe linki logowania zostają tyle dni (statystyki panelu admina liczą 7 dni wstecz) */
const LINK_KEEP_DAYS = 30;
/** odpowiedzi SMS od odbiorców alarmów (numer + treść) zostają tyle dni; potem znikają (alerts.ts handleSmsInbound czyści je też przy kolejnym SMS-ie) */
const SMS_INBOUND_KEEP_DAYS = 30;
/** wygasłe linki Udostępniania zostają tyle dni po expires_at; dawniej kasował je GET /v1/me/share */
const SHARE_LINK_KEEP_DAYS = 30;

/** `select` zwraca klucze do usunięcia (z LIMIT $2); każda partia to osobna, krótka instrukcja */
async function deleteBatched(ctx: Ctx, table: string, key: string, select: string, cutoff: Date): Promise<number> {
  let n = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const r = await ctx.db.query(`DELETE FROM ${table} WHERE ${key} IN (${select})`, [cutoff, BATCH]);
    n += r.rowCount ?? 0;
    if ((r.rowCount ?? 0) < BATCH) break;
  }
  return n;
}

const before = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

/** niepotwierdzonych kont najwyżej w jednym ticku (każde we własnej transakcji) */
const UNVERIFIED_BATCH = 200;
const PENDING_ACCOUNT_SQL = `a.role='customer' AND a.email_verified_at IS NULL AND a.deleted_at IS NULL AND a.created_at < $1
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_id = a.id)`;

/**
 * Konta z niepotwierdzonym adresem, bez osób (subskrypcji), starsze niż `cutoff` (rejestracja albo jej przejęcie): usuwane razem z mailami na ten
 * adres (linki „potwierdź adres”) – nie ma tu nic do zachowania, a adres wraca do puli (AUD-001; „unverified-account pruning” zaleca badanie
 * Sudhodanana i Paverda). Reszta (tokeny, odbiorcy, push…) znika kaskadowo. Konto, którego nie da się usunąć (np. płatność bez subskrypcji),
 * zostaje z ostrzeżeniem w logu – bez adresu.
 */
async function expireUnverifiedAccounts(ctx: Ctx, cutoff: Date, now: Date): Promise<number> {
  const ids = (await ctx.db.query(`SELECT a.id FROM accounts a WHERE ${PENDING_ACCOUNT_SQL} ORDER BY a.created_at LIMIT $2`, [cutoff, UNVERIFIED_BATCH])).rows.map((r) => r.id as string);
  let n = 0;
  for (const id of ids) {
    try {
      const gone = await withTx(ctx.db, async (tx) => {
        const r = (await tx.query(`DELETE FROM accounts a WHERE a.id=$2 AND ${PENDING_ACCOUNT_SQL} RETURNING email`, [cutoff, id])).rows[0] as { email: string } | undefined;
        if (!r) return false;
        await tx.query('DELETE FROM email_outbox WHERE lower(to_email) = lower($1)', [r.email]);
        await audit(tx, now, { actorType: 'system', action: 'account.unverified_expired', entityType: 'account', entityId: id });
        return true;
      });
      if (gone) n += 1;
    } catch (e) {
      ctx.log.warn({ task: 'retention', accountId: id, err: (e as Error).message }, 'retention: unverified account not removed');
    }
  }
  return n;
}

/**
 * Zadanie schedulera: kasuje dane, których już nie potrzebujemy. Liczba dni z env (0 = nie kasuj):
 *  - email_outbox `sent` / `failed` (adres i treść maila) starsze niż OUTBOX_RETENTION_DAYS,
 *  - webhook_events `processed` / `ignored` / `skipped_stale` starsze niż WEBHOOK_EVENTS_RETENTION_DAYS
 *    (`manual_review`, `failed`, `rejected` i nieprzetworzone zostają – to sprawy do wyjaśnienia),
 *  - alert_log (godzina i wartość alarmu – dane zdrowotne) starszy niż ALERT_LOG_RETENTION_DAYS, poza `queued`,
 *    i zakończone aktywacje trybów (alert_mode_activations) starsze niż ALERT_LOG_RETENTION_DAYS,
 *  - audit_log starszy niż AUDIT_LOG_RETENTION_DAYS (payments nie są ruszane),
 *  - zużyte / wygasłe linki logowania, kody Telegrama i kody parowania telefonów opiekunów (B8: doba po terminie),
 *  - odpowiedzi SMS (numer nadawcy i treść „1” / „2”) starsze niż 30 dni (dedupe webhooków Twilio potrzebuje godzin; P15),
 *  - wygasłe linki Udostępniania (30 dni po expires_at; GET /v1/me/share ich nie kasuje),
 *  - konta z niepotwierdzonym adresem i bez osób starsze niż UNVERIFIED_ACCOUNT_TTL_DAYS (z mailami na ten adres; AUD-001),
 *  - jawne tokeny linków szkolnych sprzed migracji 021 (szyfruje je, nie kasuje).
 */
export async function runRetention(ctx: Ctx): Promise<RetentionReport> {
  const now = ctx.clock.now();
  const r = ctx.config.retention;
  const rep: RetentionReport = { outbox: 0, webhookEvents: 0, alertLog: 0, modeHistory: 0, auditLog: 0, magicLinks: 0, telegramCodes: 0, schoolTokens: 0, shareLinks: 0, unverifiedAccounts: 0 };
  if (r.outboxDays > 0) {
    rep.outbox = await deleteBatched(ctx, 'email_outbox', 'id',
      `SELECT id FROM email_outbox WHERE created_at < $1 AND status IN ('sent','failed') LIMIT $2`, before(now, r.outboxDays));
  }
  if (r.webhookEventsDays > 0) {
    rep.webhookEvents = await deleteBatched(ctx, 'webhook_events', 'id',
      `SELECT id FROM webhook_events WHERE status IN ('processed','ignored','skipped_stale') AND received_at < $1 LIMIT $2`, before(now, r.webhookEventsDays));
  }
  if (r.alertLogDays > 0) {
    rep.alertLog = await deleteBatched(ctx, 'alert_log', 'id',
      `SELECT id FROM alert_log WHERE at < $1 AND status <> 'queued' LIMIT $2`, before(now, r.alertLogDays));
    rep.modeHistory = await deleteBatched(ctx, 'alert_mode_activations', 'id',
      `SELECT id FROM alert_mode_activations WHERE ended_at IS NOT NULL AND ended_at < $1 LIMIT $2`, before(now, r.alertLogDays));
  }
  if (r.auditLogDays > 0) {
    rep.auditLog = await deleteBatched(ctx, 'audit_log', 'id', `SELECT id FROM audit_log WHERE at < $1 LIMIT $2`, before(now, r.auditLogDays));
  }
  rep.magicLinks = await deleteBatched(ctx, 'magic_links', 'token_hash',
    `SELECT token_hash FROM magic_links WHERE expires_at < $1 LIMIT $2`, before(now, LINK_KEEP_DAYS));
  rep.telegramCodes = await deleteBatched(ctx, 'telegram_link_codes', 'code',
    `SELECT code FROM telegram_link_codes WHERE expires_at < $1 LIMIT $2`, before(now, 1));
  // kody parowania telefonów opiekunów (B8): ważne godzinę; po dobie od terminu (zużyte i niezużyte) nic już po nich nie trzeba (bez raportu – liczba nic nie mówi)
  await ctx.db.query('DELETE FROM app_pairing_codes WHERE expires_at < $1', [before(now, 1)]);
  // numery telefonów odbiorców alarmów: sms_inbound nie ma konta, więc nie znika razem z nim – tylko z wiekiem (bez raportu: to nie jest dana księgowa)
  await ctx.db.query('DELETE FROM sms_inbound WHERE at < $1', [before(now, SMS_INBOUND_KEEP_DAYS)]);
  // prośby o potwierdzenie adresów odbiorców (AUD-006): limity liczą dobę, skrót adresu nie zostaje dłużej (także po usuniętym kanale)
  await ctx.db.query('DELETE FROM alert_channel_verifications WHERE created_at < $1', [before(now, LINK_KEEP_DAYS)]);
  rep.shareLinks = await deleteBatched(ctx, 'share_links', 'id',
    `SELECT id FROM share_links WHERE expires_at IS NOT NULL AND expires_at < $1 LIMIT $2`, before(now, SHARE_LINK_KEEP_DAYS));
  rep.schoolTokens = await sealLegacySchoolTokens(ctx);
  if (r.unverifiedAccountDays > 0) rep.unverifiedAccounts = await expireUnverifiedAccounts(ctx, before(now, r.unverifiedAccountDays), now);
  if (Object.values(rep).some((x) => x > 0)) ctx.log.info({ task: 'retention', ...rep }, 'retention: old rows deleted');
  return rep;
}
