-- Ręczne zawieszenie przez admina (ADMIN_SUSPEND) odporne na płatności.
-- true => PAYMENT_SUCCEEDED zapisuje płatność i przedłuża okres, ale nie zmienia statusu ani nie wznawia kontenera;
-- scheduler nie przenosi konta do scheduled_deletion przed delete_after. Czyszczone przez ADMIN_RESUME (unsuspend).
ALTER TABLE subscriptions ADD COLUMN suspended_by_admin boolean NOT NULL DEFAULT false;
