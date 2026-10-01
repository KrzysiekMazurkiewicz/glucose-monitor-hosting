-- Sprzątanie kluczy Idempotency-Key po TTL (scheduler: purgeExpiredIdempotencyKeys).
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);
