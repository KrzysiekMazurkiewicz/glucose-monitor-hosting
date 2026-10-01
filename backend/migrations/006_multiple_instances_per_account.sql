-- Wiele instancji Nightscout na konto: każda instancja = osobna subskrypcja. Limit na konto egzekwuje aplikacja (MAX_INSTANCES_PER_ACCOUNT).
DROP INDEX IF EXISTS subscriptions_one_live_per_account;
CREATE INDEX IF NOT EXISTS subscriptions_account_live_idx ON subscriptions (account_id, created_at) WHERE status <> 'deleted';
