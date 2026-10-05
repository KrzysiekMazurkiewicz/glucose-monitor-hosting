-- 037_regions.sql
-- Data regions, "lite" scope (owner decision, 5 Oct 2026): the model only.
-- No multi-node placement, no node agent, no consent journal (migration 038 is reserved),
-- no node telemetry (migration 039 is reserved).
-- Nothing is moved or deleted: every existing instance gets region 'eu-central' and keeps its host.

-- 1. Regions. A region is a row, not an enum: adding one later is data, not a schema change.
CREATE TABLE IF NOT EXISTS regions (
  key        text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9-]{1,30}[a-z0-9]$'),
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'preparing' CHECK (status IN ('active','preparing')),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS regions_one_default ON regions ((true)) WHERE is_default;

INSERT INTO regions (key, name, status, is_default) VALUES
  ('eu-central', 'EU Central', 'active',    true),
  ('us-east',    'US East',    'preparing', false)
ON CONFLICT (key) DO NOTHING;

-- 2. Country -> home region. A country that is not listed maps to the default region.
CREATE TABLE IF NOT EXISTS region_countries (
  country    text PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$'),
  region_key text NOT NULL REFERENCES regions(key)
);
INSERT INTO region_countries (country, region_key) VALUES ('US', 'us-east'), ('CA', 'us-east')
ON CONFLICT (country) DO NOTHING;

-- 3. Server registry (data plane hosts). id is the HOST_ID already written to instances.host_id.
--    max_instances NULL = only the global beta-seat limit applies (today's behaviour).
CREATE TABLE IF NOT EXISTS servers (
  id            text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  data_region   text NOT NULL REFERENCES regions(key),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','retired')),
  label         text,
  location      text,
  max_instances integer CHECK (max_instances IS NULL OR max_instances >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT servers_id_region_uq UNIQUE (id, data_region)  -- target of the composite FK below
);

-- Seed: one row per host already referenced by instances (a host with only deleted instances is retired).
INSERT INTO servers (id, data_region, status)
SELECT host_id, 'eu-central', CASE WHEN bool_or(status <> 'deleted') THEN 'active' ELSE 'retired' END
FROM instances GROUP BY host_id
ON CONFLICT (id) DO NOTHING;

-- 4. Instance data region + composite FK: the database rejects an instance on a server of another region.
ALTER TABLE instances ADD COLUMN IF NOT EXISTS data_region text NOT NULL DEFAULT 'eu-central';
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_data_region_fk;
ALTER TABLE instances ADD CONSTRAINT instances_data_region_fk FOREIGN KEY (data_region) REFERENCES regions(key);
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_host_region_fk;
ALTER TABLE instances ADD CONSTRAINT instances_host_region_fk
  FOREIGN KEY (host_id, data_region) REFERENCES servers(id, data_region);
CREATE INDEX IF NOT EXISTS instances_region_status_idx ON instances (data_region, status);

-- 5. Account country: declared by the user, ISO 3166-1 alpha-2, upper case. NULL = not declared yet (all existing accounts).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_country_fmt;
ALTER TABLE accounts ADD CONSTRAINT accounts_country_fmt CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');

-- 6. Waitlist country: demand per country before a region opens. NULL for existing rows.
ALTER TABLE waitlist ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE waitlist DROP CONSTRAINT IF EXISTS waitlist_country_fmt;
ALTER TABLE waitlist ADD CONSTRAINT waitlist_country_fmt CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');

-- down:
-- ALTER TABLE waitlist DROP CONSTRAINT IF EXISTS waitlist_country_fmt;
-- ALTER TABLE waitlist DROP COLUMN IF EXISTS country;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_country_fmt;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS country;   -- user declaration: export before dropping
-- DROP INDEX IF EXISTS instances_region_status_idx;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_host_region_fk;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_data_region_fk;
-- ALTER TABLE instances DROP COLUMN IF EXISTS data_region;
-- DROP TABLE IF EXISTS servers;
-- DROP TABLE IF EXISTS region_countries;
-- DROP TABLE IF EXISTS regions;
