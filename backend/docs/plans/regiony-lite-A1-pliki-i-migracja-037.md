# Regiony lite, krok RL1 (A1): lista plików i migracja 037 do zatwierdzenia

**Status: ZATWIERDZONY przez właściciela 5.10.2026** (lista plików i migracja 037 w wersji lite) **z warunkiem (bramka przed wdrożeniem na stagingu):** przed wdrożeniem pokazać wynik `SELECT host_id, count(*) FROM instances GROUP BY 1` i porównać go z `HOST_ID` orkiestratora. Jeśli się różnią, wdrożenie się zatrzymuje i pytamy właściciela, zamiast tworzyć serwer „pending”. Stan na 5.10.2026; implementacja startuje po tym zatwierdzeniu. Kontekst: `zbiorczy-regiony.md` (zakres lite), migracje 038 i 039 są zarezerwowane (dziennik zgód, telemetria węzłów), 037 to jedyna migracja tego kroku. Schemat czytany z `origin/main` (6dc6de3, `docs/schema.sql`).

## 1. Zakres RL1 (co robi, czego nie)

RL1 to **sam fundament**: schemat, rejestr regionów i serwerów, rejestracja lokalnego serwera przy starcie. **Nie zmienia zachowania żadnego endpointu ani ekranu** (bez tras, bez frontu, bez zmian w kreatorze, bez zmian umieszczania osób). Dopiero RL2 (kraj konta), RL3 (flaga AAPS) i RL4 (panel, tylko odczyt) z niego korzystają. Istniejące 10 instancji: region `eu-central`, ten sam host, bez przenoszenia i bez zmiany adresów.

Świadomie NIE ma w 037 (odroczone): `requested_region` i zgoda przejściowa (otwarcie USA), tabela zgód (038), pola transportu i telemetrii serwera oraz `dns_zone`, `backup_target`, `allows_central_ingest` (przeprowadzka na hosting, 039), `fallback_region` (USA to lista oczekujących, nie ma regionu zastępczego), kolumny CRUD rejestru z panelu (`version`, `updated_by`, `kind`, `meta`, `memory_mb`, `reserve_mb`).

## 2. Lista plików

Nowe (kod i komentarze po angielsku):
- `backend/migrations/037_regions.sql`: migracja z sekcji 3.
- `backend/src/domain/regions.ts`: czyste typy (`RegionRow`, `ServerRow`), walidatory (klucz regionu, id serwera), `resolveRegion(regions, countries, country)` → `{ home, region, open }` (nieznany kraj = region domyślny; region `preparing` = `open: false`).
- `backend/src/services/regions.ts`: odczyt rejestrów (`listRegions`, `listCountries`, `getRegion`), `homeRegionOf(country)`.
- `backend/src/services/server-registry.ts`: `ensureLocalServer(ctx)`: rejestruje własny `HOST_ID`, gdy go brak (pierwszy serwer w rejestrze jako `active`, każdy następny jako `pending` z ostrzeżeniem w logu: na stagingu do tego nie dopuszcza bramka z sekcji 4), uzupełnia `label` i `location` z `HOST_LABEL`/`HOST_LOCATION` tylko gdy puste, jest idempotentne i nie nadpisuje zmian.
- `backend/test/unit/regions.test.ts`, `backend/test/integration/migration-037.test.ts`, `backend/test/integration/server-registry.test.ts`.

Zmieniane:
- `backend/src/orchestrator/main.ts`, `backend/src/api/main.ts`, `backend/src/dev-runtime.ts`: wywołanie `ensureLocalServer` przy starcie.
- `backend/test/helpers/harness.ts`: `ensureLocalServer` po `seedPlans`.
- Cztery testy z surowym `INSERT INTO instances`, które potrzebują zarejestrowanego hosta (złożony klucz obcy): `test/integration/schema.test.ts`, `orchestrator-loops.test.ts`, `public-status.test.ts`, `domain-cutover.test.ts`. Zmiana ma polegać wyłącznie na zarejestrowaniu hosta pomocnikiem, bez zmiany asercji. Kod produkcyjny `services/customer.ts` (INSERT instancji) się nie zmienia: `data_region` ma wartość domyślną, a `HOST_ID` jest w rejestrze.
- `backend/docs/schema.sql`: generowany poleceniem `npm run schema:dump` (nie ręcznie).

Bez zmian w: `openapi.yaml`, `CONTRACT-DIFF.md`, froncie, tłumaczeniach (RL1 nie dodaje tras ani kluczy tekstów).

## 3. Treść migracji 037 (wersja lite)

```sql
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
```

## 4. Zgodność z danymi, wdrożenie i rollback

- **Dane:** nic nie kasujemy ani nie przenosimy. Seed `servers` bierze hosty z istniejących instancji (dziś jeden), więc złożony klucz obcy jest spełniony od pierwszej chwili. Etykieta i lokalizacja serwera uzupełniają się przy starcie z `HOST_LABEL` i `HOST_LOCATION`, tylko gdy puste.
- **Zgodność wsteczna:** stare API i orkiestrator działają na nowym schemacie (INSERT instancji bez regionu bierze domyślny, host z env jest w rejestrze), więc rollback aplikacji nie wymaga rollbacku schematu. Rollback schematu: blok `-- down:` (przed usunięciem `accounts.country` eksport, to deklaracja użytkownika).
- **Bramka przed wdrożeniem na stagingu (warunek właściciela):** wykonać `SELECT host_id, count(*) FROM instances GROUP BY 1`, pokazać wynik właścicielowi i porównać z `HOST_ID` orkiestratora (wartość z działającego kontenera, bez czytania plików `.env`). Jeśli się różnią: **zatrzymać wdrożenie i zapytać**, zamiast pozwolić, by orkiestrator utworzył serwer „pending”. Po wdrożeniu: `SELECT id, data_region, status, max_instances FROM servers` (jeden wiersz `active`, eu-central) i `SELECT data_region, count(*) FROM instances GROUP BY 1` (wszystko eu-central).
- **Rejestr bez edycji z panelu:** nowy, nieznany `HOST_ID` zarejestruje się jako `pending` i do przeprowadzki na hosting aktywuje go się SQL-em (opisane w `REGIONS.md` w kroku RL5).

**Walidacja szkicu (5.10.2026):** treść z sekcji 3 uruchomiłem na jednorazowych Postgresach 16 (jak staging) i 18 (jak testy), po migracjach 001–036 i z minimalnymi danymi sprzed zmiany (host z żywą instancją i host z samą usuniętą): migracja stosuje się dwa razy bez błędu (idempotentna), seed daje serwery `active` i `retired` w `eu-central`, instancje dostają `eu-central`; złożony klucz obcy odrzuca instancję w innym regionie niż jej serwer i zmianę regionu serwera, który coś hostuje; unikalny region domyślny, format kraju na koncie i w liście oczekujących są wymuszone; blok `-- down:` usuwa wszystko, a ponowne zastosowanie działa. To dowodzi składni i podstawowych własności, nie zastępuje testów z sekcji 5.

## 5. Testy i uruchomienie

- Jednostkowe `regions.test.ts`: `resolveRegion` (PL, UA, NULL, nieznany kod, małe litery → eu-central; US i CA → us-east z `open: false`), walidatory klucza regionu i id serwera.
- Integracyjne `migration-037.test.ts`: baza z migracjami ≤036 i instancją z dowolnym `host_id` (oraz hostem z samymi usuniętymi instancjami) + 037: serwery zasiane (active / retired), instancje w `eu-central`, złożony klucz obcy odrzuca instancję na serwerze innego regionu i zmianę regionu serwera, który coś hostuje; `down` → dane starej postaci → `up` (wzorzec jak w istniejących testach migracji). `server-registry.test.ts`: `ensureLocalServer` (pierwszy `active`, następny `pending`, idempotentny, nie nadpisuje edycji, uzupełnia puste `label`/`location`).
- Uruchomienie: `cd backend && npm run typecheck`, testy z backendowego runnera (lokalnie `bash scratchpad/local-tests.sh regions-rl1 <worktree> test/unit/regions.test.ts test/integration/migration-037.test.ts test/integration/server-registry.test.ts`), potem cały zestaw (`npm test` w kontenerach, jak przy poprzednich wydaniach) i test `migrations-naming` (unikalny prefiks 037).

## 6. Co dalej

Po Twoim „ok” startuje agent RL1 na gałęzi od `origin/main` (bez pusha), potem RL2 (kraj konta). Zakres, kolejność i decyzje: `zbiorczy-regiony.md`. Scalanie RL1–RL2 przed P16 (handoff).
