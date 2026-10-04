-- Adres kanoniczny instancji i stary host na czas przejścia domeny.
-- canonical_host: host pokazywany w API (https + ten host). NULL = złóż z BASE_DOMAIN (jak przed tą migracją).
-- legacy_host + legacy_until: poprzedni host serwowany RÓWNOLEGLE (ten sam kontener, nie przekierowanie) do tej chwili.
-- domain_notice_sent_at: mail o nowym adresie poszedł raz; puste = jeszcze nie kolejkowany.
ALTER TABLE instances ADD COLUMN IF NOT EXISTS canonical_host text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS legacy_host text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS legacy_until timestamptz;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS domain_notice_sent_at timestamptz;

ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_canonical_host_fmt;
ALTER TABLE instances ADD CONSTRAINT instances_canonical_host_fmt
  CHECK (canonical_host IS NULL OR canonical_host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$');
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_host_fmt;
ALTER TABLE instances ADD CONSTRAINT instances_legacy_host_fmt
  CHECK (legacy_host IS NULL OR legacy_host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$');
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_pair;
ALTER TABLE instances ADD CONSTRAINT instances_legacy_pair
  CHECK ((legacy_host IS NULL) = (legacy_until IS NULL));
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_differs;
ALTER TABLE instances ADD CONSTRAINT instances_legacy_differs
  CHECK (legacy_host IS NULL OR canonical_host IS NULL OR legacy_host <> canonical_host);

-- down:
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_differs;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_pair;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_host_fmt;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_canonical_host_fmt;
-- ALTER TABLE instances DROP COLUMN IF EXISTS domain_notice_sent_at;
-- ALTER TABLE instances DROP COLUMN IF EXISTS legacy_until;
-- ALTER TABLE instances DROP COLUMN IF EXISTS legacy_host;
-- ALTER TABLE instances DROP COLUMN IF EXISTS canonical_host;
