-- DELETE /v1/me (RODO całego konta) ustawia tę flagę. Purge ostatniej subskrypcji
-- z deletion_reason=gdpr anonimizuje konto (e-mail, sesje) tylko wtedy.
-- Usunięcie jednej osoby (POST /v1/me/instance/remove) używa tego samego
-- scheduled_deletion, ale flagi nie ustawia: login zostaje, także przy ostatniej osobie.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS erase_on_last_purge boolean NOT NULL DEFAULT false;

-- Żądania RODO sprzed tej migracji dotyczyły całego konta (nie było usuwania jednej osoby).
UPDATE accounts a SET erase_on_last_purge = true
WHERE EXISTS (
  SELECT 1 FROM subscriptions s
  WHERE s.account_id = a.id AND s.deletion_reason = 'gdpr' AND s.status <> 'deleted'
);
