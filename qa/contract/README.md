# Testy kontraktowe front ↔ backend (qa/contract)

Sprawdzają prawdziwe API (Fastify z `backend/src`, na fake'ach Stripe/Docker/Mailer i embedded-postgres) względem `backend/openapi.yaml` (Ajv 2020-12), typów frontu (`app/src/api/types.ts`, przez `tsc`) i prawdziwego adaptera `app/src/api/http.ts` (bundle esbuild). Wynik: `REPORT.md` (+ zapisy częściowe `REPORT.partial.md`, `partial/*.json`).

## Układ repo
```
<root>/app  <root>/backend  <root>/smoke  <root>/qa/contract
```
Ścieżki wyliczane są względem plików. `REPO_ROOT=/inna/ścieżka` nadpisuje `<root>`; `SPEC_PATH` nadpisuje plik openapi; `SMOKE_STATE` – plik `state.json` launchera.

## Wymagania
- Linux x64, Node ≥ 20 (testowane na 20.19), npm, bash, `setsid`.
- Dostęp do sieci przy pierwszej instalacji: `embedded-postgres` pobiera binarki PostgreSQL (pakiet `@embedded-postgres/<platforma>` z npm).
- Wolne porty: **3000** (API), **3001** (endpointy kontrolne launchera), **54777** (PostgreSQL). Zmiana: `SMOKE_API_PORT`, `SMOKE_CTRL_PORT`, `SMOKE_PG_PORT`.
- Port 4173 nie jest używany przez te testy (CORS launchera dopuszcza origin `http://localhost:4173`).
- PostgreSQL nie startuje jako root — uruchamiaj jako zwykły użytkownik.

## Uruchomienie
```bash
(cd backend      && npm ci)   # launcher bierze stąd pg i embedded-postgres oraz kod src/
(cd smoke        && npm ci)   # tsx dla launchera
(cd qa/contract  && npm ci)   # ajv, yaml, tsx, typescript, esbuild
qa/contract/run.sh            # świeża baza → launcher → testy → zatrzymanie launchera
```
`run.sh` startuje launcher (nowy katalog bazy w `/tmp/smoke-pg-*`, stateless), buduje adapter frontu (`node build-adapter.mjs` → `dist/adapter.mjs`), uruchamia `tsx run.ts` (obszary `areas/*.ts` po kolei; po każdym zapis częściowy) i na końcu zatrzymuje launcher. Kod wyjścia ≠ 0 przy awarii launchera lub buildu. Pojedyncze obszary: `./run.sh 01 06` (prefiksy plików). Czas ≈ 40–60 s. Oczekiwany wynik: `== 288/288 przypadków`.

Sprawdzenie typów frontu na zapisanych odpowiedziach (po `run.sh`): `npm run typecheck` (generuje `fixtures.generated.ts` i uruchamia `tsc`; 0 błędów).

## Uwagi
- Launcher ustawia limity zapytań na 100000 (brak testów 429) i, przez `SMOKE_ENV` w `run.sh`, dużą pojemność węzła (inaczej `capacity_full`).
- Dwa przypadki zmieniają stan w bazie fake (przeterminowanie magic-linka, plan EUR przy renew BLIK) — oznaczone w nazwach.
- Testy nie modyfikują `backend/` ani `app/`, nie dotykają produkcji i nie zatrzymują żadnego procesu poza własnym launcherem (grupa procesów z `launcher.pid`).
- Smoke przeglądarkowy (`smoke/front-smoke*.mjs`, Playwright + Chrome) i `smoke/serve.mjs` – patrz `smoke/SMOKE.md`; wymaga `app/node_modules` (playwright) i builda frontu w `smoke/front-dist`.
