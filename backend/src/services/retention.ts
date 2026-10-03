import type { Queryable } from '../db.js';

/*
 * Retencja i usuwanie danych osobowych (RODO art. 5 ust. 1 lit. e, art. 17; dane zdrowotne – art. 9).
 * Dane księgowe (payments, zużyte kody promocyjne) zostają z mocy przepisów – bez PII poza identyfikatorami.
 */

/**
 * Anonimizacja konta po RODO (DELETE /v1/me): e-mail, hasło, 2FA, zgody, sesje oraz wszystko, co adresowano do tego
 * e-maila (outbox, lista oczekujących) i co trzymało odpowiedzi API (klucze idempotencji). Wywołujący trzyma transakcję.
 */
export async function eraseAccount(tx: Queryable, accountId: string, now: Date): Promise<void> {
  const email = (await tx.query('SELECT email FROM accounts WHERE id=$1', [accountId])).rows[0]?.email as string | undefined;
  await tx.query(
    `UPDATE accounts SET email=$2, password_hash=NULL, totp_secret_enc=NULL, totp_enabled=false, consents='{}'::jsonb,
       token_version=token_version+1, deleted_at=$3 WHERE id=$1`,
    [accountId, `deleted+${accountId}@invalid.local`, now],
  );
  await tx.query('DELETE FROM magic_links WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM alert_recipients WHERE account_id=$1', [accountId]); // czaty Telegrama rodziny
  await tx.query('DELETE FROM telegram_link_codes WHERE account_id=$1', [accountId]);
  await tx.query('DELETE FROM idempotency_keys WHERE account_id=$1', [accountId]);
  if (email) {
    await tx.query('DELETE FROM email_outbox WHERE lower(to_email) = lower($1)', [email]);
    await tx.query('DELETE FROM waitlist WHERE lower(email) = lower($1)', [email]);
  }
}
