-- Konsola admina: notatka przy subskrypcji, przyznany dostęp (jeden aktywny grant na subskrypcję),
-- limit miejsc w becie (nadpisuje budżet pamięci w dół) i próbki CPU hosta do wykresu 24 h.
-- audit_log / activity NIE zapisują danych zdrowotnych ani sekretów (treść notatki też nie trafia do audytu).

ALTER TABLE subscriptions ADD COLUMN admin_note text NOT NULL DEFAULT '';
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_admin_note_len CHECK (char_length(admin_note) <= 2000);

CREATE TABLE admin_grants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  plan            text NOT NULL CHECK (plan IN ('hosting', 'plus')),
  instance_ids    uuid[],                                          -- NULL = całe konto (wszystkie instancje subskrypcji)
  reason          text NOT NULL CHECK (reason IN ('tester', 'foundation', 'family', 'compensation', 'other')),
  note            text CHECK (note IS NULL OR char_length(note) <= 2000),
  notify          boolean NOT NULL DEFAULT false,
  granted_by      uuid NOT NULL REFERENCES accounts(id),
  granted_at      timestamptz NOT NULL,
  until           timestamptz,                                     -- NULL = bez daty końca
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_grants_one_per_sub ON admin_grants (subscription_id);

CREATE TABLE admin_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

CREATE TABLE host_metric_samples (
  host_id text NOT NULL,
  at      timestamptz NOT NULL,
  cpu_pct real NOT NULL CHECK (cpu_pct >= 0 AND cpu_pct <= 100),
  PRIMARY KEY (host_id, at)
);
CREATE INDEX host_metric_samples_at_idx ON host_metric_samples (at);
