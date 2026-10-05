# plan-region-model: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 17

---

## [1/17] 2026-10-05T08:20:16.018Z | Plan modelu regionu 1/6: stan repo i braki

Plan modelu regionu, część 1/6: co już jest w repo, czego brakuje i gdzie siedzą założenia „jeden serwer” (faza 1, niczego nie zmieniałem).

Osoba w kodzie to para subskrypcja + instancja (typy `PersonRow` w ice.ts, therapy.ts, share.ts, onboarding.ts). Osobnej tabeli osób nie ma, więc region osoby = `instances.region`; wszystkie tabele zdrowotne wiszą na `instance_id` / `subscription_id`.

Już jest (ścieżki względem `backend/`): `instances.host_id NOT NULL` + indeks `(host_id, status)` (migracja 001); `HOST_ID`, `HOST_LABEL`, `HOST_LOCATION` (src/config.ts:247-253); sloty liczone per host (`usedSlots`, src/orchestrator/capacity.ts:10) pod blokadą `capacity:<host>` (src/orchestrator/provisioning.ts:98); pętle orchestratora filtrują `host_id = HOST_ID` (src/orchestrator/scheduler.ts:316,337,372,383); `host_metric_samples` i `orchestrator_heartbeats` kluczowane hostem; `adminServers` już grupuje węzły po `host_id` (src/services/admin-console.ts:569). Jest też wzorzec edycji z panelu: `admin_settings` z `version`, audytem i `assertLimitsWriter` tylko dla roli owner (admin-limits.ts:174, admin-console.ts:511).

Brakuje: pojęcia regionu i rejestru serwerów (host_id to wolny tekst bez tabeli); `accounts.country` (kraj to tylko nagłówek CF-IPCountry do podpowiedzi waluty i celowo nie jest zapisywany: services/plans.ts:22); zapisu zgody per osoba; wyboru serwera (checkout wpisuje HOST_ID z env: services/customer.ts:232); rozdzielenia „10 miejsc w becie” (globalne `admin_settings.beta_seats`) od sufitu sprzętu (dziś jedna liczba na węzeł: capacity.ts:36).

Częściowo zrobione z zadania: adres instancji w bazie (`canonical_host`, `legacy_host`; migracja 028), lista węzłów w Zasobach, bramka funkcji planu `aaps_build` (plans.ts:258) gotowa na drugi warunek (region).

Założenia „jeden serwer”: customer.ts:183,204,232 i capacity.ts:44 (pojemność i host z procesu API); admin-console.ts:561-615 (CPU/RAM/dysk z hosta API, RAM innych węzłów z env NODE_MEMORY_MB); services/host-label.ts; services/system-status.ts:25 (`DISTINCT ON (loop)`: żywy węzeł zasłoni martwy); queue/bullmq.ts:4 + orchestrator/handlers.ts:19 (jedna kolejka: dowolny orchestrator wykona `instance.provision` na SWOIM Dockerze); scheduler.ts:235 → purge.ts:35 (`purgeDue` bez filtra hosta: przy dwóch orchestratorach skasowanie osoby z drugiego serwera nie usunęłoby jej danych, ryzyko RODO dla planu data plane); runtime.ts:46 (jeden Docker i Mongo); docs/ORCHESTRATOR.md:13 mówi wprost, że harmonogramowanie wielowęzłowe nie istnieje.

Inne założenia (poza moim zakresem): enum walut EUR/PLN/USD (api/schemas.ts:30,45), locale en/pl/de (schemas.ts:7), domyślna strefa Europe/Warsaw (therapy.ts:91, admin-limits.ts:66,297). Jednostka glikemii jest już cechą osoby (`settings.units`). Nazwa `qnap-test-1` nie występuje w kodzie, tylko w szablonach env i dokumentach: kod jest związany z jednym HOST_ID z env, nie z nazwą.

Najważniejsze znalezisko: dane zdrowotne osoby leżą także w Postgresie control plane (glucose_snapshots i glucose_readings, ns_treatments, journal_entries, medications, med_intakes, measurements, ice_cards, school_cards, alert_*, instance_prefs). Rozdzielenie Mongo i Nightscouta samo nie da „dane nie opuszczają regionu” dla us-east. Model tego nie blokuje (region na instancji to klucz do późniejszego rozdzielenia), ale to decyzja prawna: pytanie 2.

Uwaga proceduralna: rekursywny grep po `HOST_ID` zahaczył o 3 linie w szablonach `.env*.example` (same nazwy HOST_ID i HOST_LABEL, bez sekretów); tych plików nie otwierałem i nie cytuję, a próbę odczytu `.env.example` system odrzucił.

---

## [2/17] 2026-10-05T08:20:16.018Z | Plan modelu regionu 2/6: model, rejestr, pojemność, wybór serwera

Plan modelu regionu, część 2/6: decyzje projektowe i kształty danych (punkt styku z planami data plane i produktu).

1. Region to klucz tekstowy z rejestru `regions(key PK)` (`eu-central`, `us-east`), nie enum: nowy region = wiersze, nie migracja. Kolumny: `name`, `status` ('active' | 'preparing'), `fallback_region` (dokąd trafiają nowe osoby, gdy preparing; wymagane dla preparing), `is_default` (dokładnie jeden), `features text[]`, `legal jsonb` (zarezerwowane dla planu produktowego; backend tylko przechowuje i waliduje). Kraje: `region_countries(country PK, region)` (seed: US, CA → us-east); kraj spoza tabeli → region domyślny, więc UE/EOG/UK, Ukraina i reszta świata → eu-central bez listy. Odrzucone: enum/CHECK (migracja na region), region zaszyty w nazwie hosta (kruche), blob w `admin_settings` (brak FK i blokad na wiersz).

2. Region osoby: `instances.region text NOT NULL DEFAULT 'eu-central'` (faktyczne miejsce danych) + `instances.region_requested text NULL` (region domowy z kraju, gdy dane trafiły gdzie indziej: lista kandydatów do przeniesienia po otwarciu USA). Nie wyprowadzam regionu z serwera, bo osoba w kolejce lub po błędzie nie ma serwera, a zgoda i reguły prawne dotyczą osoby. Spójność pilnuje złożony FK `instances(host_id, region) → servers(id, region)`: baza odrzuci instancję na serwerze innego regionu i zmianę regionu serwera, który coś hostował.

3. Rejestr `servers`: `id text PK` (= HOST_ID = instances.host_id, niezmienny, tylko identyfikator), `region`, `status` ('pending' | 'active' | 'draining' | 'retired'; nowe osoby tylko na 'active'), `label`, `location` (dziś HOST_LABEL i HOST_LOCATION), `kind text` (bez CHECK; wartości ustala plan data plane, domyślnie 'local'), `max_instances int NULL` (sufit slotów serwera; NULL = tylko limit miejsc w becie, czyli dzisiejsze zachowanie), `memory_mb`, `reserve_mb` (podpowiedź budżetu pamięci jak dziś), `meta jsonb` (metadane transportu BEZ sekretów: adres agenta, nazwa kolejki, host wejściowy; zod odrzuca klucze typu token/secret/password), `version`, `updated_at`, `updated_by`. Bez DELETE: serwer się wycofuje ('retired'), bo instancje go referencują. Jeśli plan data plane woli kolumny zamiast `meta`, dopisujemy je do tej samej migracji.

4. Pojemność: „miejsca w becie” zostają GLOBALNE (`effectiveMaxInstances`, formuła bez zmian), sufit sprzętu jest per serwer. Osoba dostaje slot, gdy zajęte globalnie < miejsca i istnieje 'active' serwer jej regionu z `used < max_instances`. `capacitySnapshot.free` = min(wolne miejsca, suma wolnych na serwerach); przy jednym serwerze z NULL wynik jak dziś (testy zmieniające `config.capacity` w locie, np. provisioning.test.ts:193-225, przechodzą bez zmian).

5. Wybór serwera atomowo: `claimPlacement(ctx, tx, instanceId)` w kroku 1 sagi (zastępuje claim z provisioning.ts:97-108): jedna globalna blokada `pg_advisory_xact_lock('capacity')` (zamiast per-host: globalny limit i wybór między serwerami wymagają widoku całości, a claimy są rzadkie), `FOR UPDATE` na instancji, liczenie globalne i per serwer, wybór najmniej obciążonego (`used` rosnąco, remis po `id`), zapis `host_id` + 'provisioning' w jednej transakcji; brak miejsca = waitlist z powodem (`seats_full` | `region_full` | `region_unavailable`). Kolejność blokad: advisory, potem wiersze; edycje rejestru i zmiana regionu przez admina biorą tę samą blokadę. W checkout host jest tylko wskazówką (utrzymuje NOT NULL i filtry per host), ostateczny wybór zapada w sagi. Bezpiecznik: wybierane są tylko serwery, które proces umie obsłużyć (`ctx.canServe`, domyślnie tylko własny HOST_ID), więc aktywacja drugiego serwera przed krokiem data plane nie da cichego błędnego umieszczenia; plan data plane poszerza ten predykat.

---

## [3/17] 2026-10-05T08:20:16.018Z | Plan modelu regionu 3/6: kraj, zgoda, DTO, flagi, panel

Plan modelu regionu, część 3/6: kraj → region, zgoda, DTO, flagi i panel (kontrakt dla pozostałych dwóch planów).

6. Kraj konta: `accounts.country char(2) NULL`, zapis przy rejestracji (`POST /v1/signup`, pole opcjonalne dla zgodności; front wymusza wybór, CF-IPCountry tylko jako domyślna wartość w formularzu), dla starych kont przy pierwszym zamówieniu (checkout przyjmuje `country` tylko gdy NULL), dalej zmienia go wyłącznie admin (`PUT /v1/admin/accounts/{id}/country`). Brak kraju = region domyślny bez zgody (stan dzisiejszy). Odrzucone: IP (VPN, podróże; repo celowo go nie zapisuje) i adres ze Stripe (po płatności, brak przy BLIK/P24). `eraseAccount` zeruje `country` (retention.ts:26-33).

7. Rozstrzyganie (czysta funkcja, src/domain/regions.ts): `resolveRegion(regions: RegionRow[], country: string | null): { home, region, fallback }`. home = region z `region_countries` albo domyślny; home 'active' → region = home; home 'preparing' → region = `fallback_region`, fallback = true; nieaktywny fallback → 503 `region_unavailable` przed jakimkolwiek zapisem. Publicznie `GET /v1/regions/resolve?country=XX` (bez sesji i zapisu; bez parametru podpowiedź z CF-IPCountry): `{ country, home, region, preparing, consent: { required, kind: 'region_fallback', version } | null }`; z tego front pokazuje „region w przygotowaniu, dane trafią do UE”.

8. Zgoda: tabela `region_consents(id, account_id, instance_id ON DELETE CASCADE, kind, region, requested_region, text_version, accepted_at)`, append-only (kasowanie porzuconego checkoutu, scheduler.ts:304, nie może wywalić się na FK). Nie audit_log (ma retencję), nie `accounts.consents` (zgoda dotyczy osoby i pary regionów). `POST /v1/checkout` przyjmuje `regionConsent: { version }`; gdy wymagana, a brak jej lub wersja nieaktualna: 409 `region_consent_required` (`requestedRegion`, `servedRegion`, `consentVersion`) bez żadnego zapisu. Zgoda zapisuje się w tej samej transakcji co instancja; wersję tekstu ustala plan produktowy. Ponowne użycie porzuconego checkoutu liczy region od nowa (customer.ts:206-221).

9. DTO (pola addytywne; schematy odpowiedzi nie mają `additionalProperties:false`). Klient: `GET /v1/me` → `country`, `instance.region`, `instance.regionRequested`; odpowiedź checkout → `region`, `regionRequested`. Admin: `GET /v1/admin/accounts` → `region`, `country`; `GET /v1/admin/instances` → `region`, `regionRequested`, `serverId` (hostId zostaje etykietą jak dziś); `GET /v1/admin/clients/{id}` people[] → `region`; `GET /v1/admin/servers` węzły → `id`, `region`, `registryStatus`, `maxInstances`, `kind`, `memoryMb`, `reserveMb`, `lastSeenAt` (z heartbeatu), `version` + `regions[]`; nowe `GET /v1/admin/regions` (liczniki do Przeglądu: `servers{active,total}`, `capacity{total,taken,free}`, `instances{running,stopped,provisioning,waitlisted,failed}`) i `PATCH /v1/admin/regions/{key}` (status, fallbackRegion, countries, features, legal; 'active' wymaga serwera 'active' w regionie); filtr `?region=` na listach kont i instancji.

10. Flagi: stała `REGION_GATED_FEATURES = ['aaps_build']`; funkcja z tej listy jest dostępna osobie tylko, gdy klucz jest w `regions.features` jej regionu (fail-safe: nowy region nie dostaje AAPS, dopóki ktoś go nie włączy; seed: eu-central ma `aaps_build`, us-east nie). Kontrakt: `regionAllowsFeature(q, regionKey, featureKey): Promise<boolean>` w src/services/regions.ts; plan produktowy wpina go w `hasEntitlement` / `assertEntitled` (plans.ts:249-262) i w ukrywanie w UI.

11. Rejestr w panelu: `POST /v1/admin/servers` (id, region, label, location, kind, maxInstances wymagane, memoryMb, reserveMb, meta; start 'pending') i `PATCH /v1/admin/servers/{id}` (wymagane `version`, 409 `stale_version`). Tylko rola owner (jak limity). 'active' wymaga `maxInstances`; 'retired' tylko bez żywych instancji (409 `server_in_use`); region serwera zmienia się tylko, gdy nic nie hostował (409 `region_locked`, pilnuje też FK); obniżenie `maxInstances` poniżej zajętych dotyczy tylko nowych osób. Audyt `admin.server.created|updated` bez sekretów. Orchestrator z nieznanym HOST_ID rejestruje się sam (`ensureLocalServer`): pierwszy serwer, gdy w rejestrze nie ma 'active', jako 'active', każdy następny jako 'pending' do zatwierdzenia w panelu.

12. Zmiana regionu przez admina: `PUT /v1/admin/instances/{id}/region`, tylko dla instancji bez zasobów (requested | waitlisted | failed, `container_id` i `mongo_db` puste), inaczej 409 `region_locked` („bez przenoszenia istniejących”); pod globalną blokadą ustawia region i nową wskazówkę hosta; cel musi być regionem 'active'; audyt `admin.instance.region_changed`.

---

## [4/17] 2026-10-05T08:20:16.018Z | Plan modelu regionu 4/6: pliki i migracja 037

Plan modelu regionu, część 4/6: lista plików i migracja 037 z rollbackiem.

Nowe pliki (kod i komentarze po angielsku, także komentarze w SQL): `backend/migrations/037_regions.sql`; `backend/src/domain/regions.ts` (czyste: typy, `normalizeCountry`, `resolveRegion`, `pickServer`, `REGION_GATED_FEATURES`, walidatory klucza regionu, id serwera i `meta`); `backend/src/services/regions.ts` (odczyt rejestrów, `resolveForAccount`, `regionAllowsFeature`, `recordRegionConsent`); `backend/src/orchestrator/placement.ts` (`claimPlacement`, wskazówka hosta w checkout, liczniki globalne i per region); `backend/src/services/server-registry.ts` (CRUD serwerów i regionów dla panelu, `ensureLocalServer`); testy `test/unit/regions.test.ts` oraz `test/integration/{placement,regions,server-registry,migration-037}.test.ts`; `backend/docs/REGIONS.md` (zakładam `backend/docs/`, bo katalogu `docs/` w korzeniu repo nie ma; po angielsku zgodnie z kierunkiem właściciela, istniejące dokumenty są po polsku).

Zmieniane: `services/customer.ts` (checkout: region, wskazówka hosta, zgoda, pre-check regionu; `getInstanceView` i `getMe`: pola), `services/auth.ts`, `api/schemas.ts`, `api/routes/auth.ts` (signup `country`), `api/routes/public.ts` (resolve), `api/routes/admin.ts` (nowe trasy), `orchestrator/capacity.ts` (licznik globalny i per region), `orchestrator/provisioning.ts` (krok 1 → `claimPlacement`), `orchestrator/scheduler.ts` (`retryWaitlisted` po regionie), `orchestrator/main.ts`, `dev-runtime.ts` i `api/main.ts` (bootstrap rejestru w dev), `ctx.ts` (`canServe`), `services/admin.ts` i `admin-console.ts` (pola, węzły z rejestru, etykiety logu), `services/host-label.ts` (etykieta z rejestru), `services/retention.ts` (zerowanie `country`), opcjonalnie `services/system-status.ts` (heartbeat per aktywny serwer), `openapi.yaml`, `CONTRACT-DIFF.md`, `docs/schema.sql` (generowany przez `npm run schema:dump`), `docs/ORCHESTRATOR.md` (wiersz 13 i sekcja pojemności).

Numer migracji: 037. Ostatnia to 036_onboarding.sql, 034 nie istnieje; sprawdziłem wszystkie gałęzie lokalne i zdalne, worktree'e scratchpadu i `.claude/worktrees`: nikt nie ma migracji ≥037, P11 żadnej nie dodaje. Przed scaleniem sprawdzić ponownie (cudzych niezacommitowanych zmian nie widzę), a test `migrations-naming` wyłapie duplikat prefiksu. Jedna migracja dla trzech planów: kolumny prawne i transportowe dopisujemy do niej (albo do `regions.legal` / `servers.meta`), bez 038 na to samo.

Treść (addytywna): tabele `regions`, `region_countries`, `servers`, `region_consents`; kolumny `instances.region`, `instances.region_requested`, `accounts.country`; seed `eu-central` (active, default, features {aaps_build}) i `us-east` (preparing, fallback eu-central), kraje US i CA; `servers` z `SELECT host_id, bool_or(status <> 'deleted') FROM instances GROUP BY host_id` (active; host tylko z usuniętymi instancjami jako retired; region eu-central; etykieta i lokalizacja uzupełniają się przy starcie orchestratora z HOST_LABEL / HOST_LOCATION tylko, gdy puste); potem złożony FK i indeksy `(region, status)`. CHECK na `servers.id` tylko „niepusty, ≤128”, bo HOST_ID z env jest wolnym tekstem (ostrzejszy format waliduje zod przy tworzeniu).

Zgodność z danymi: nic nie kasujemy ani nie przenosimy; istniejące instancje dostają `eu-central` i swój dotychczasowy host z `max_instances = NULL` (zachowanie bez zmian). Migracja jest zgodna wstecz (stare API i orchestrator działają na nowym schemacie: INSERT bez regionu bierze domyślny, host z env jest w rejestrze), więc rollback aplikacji nie wymaga rollbacku schematu.

Rollback (konwencja repo: blok `-- down:` w komentarzach na końcu pliku, jak w 028 i 036): DROP CONSTRAINT `instances_host_region_fk`, DROP INDEX, DROP COLUMN `instances.region`, `instances.region_requested`, `accounts.country`, DROP TABLE `region_consents`, `servers`, `region_countries`, `regions`. Wymaga czegoś więcej: przed DROP `region_consents` eksport (to dowód prawny), a po rollbacku schematu trzeba wdrożyć kod sprzed zmiany.

---

## [5/17] 2026-10-05T08:20:16.018Z | Plan modelu regionu 5/6: testy, ryzyka, weryfikacja ręczna

Plan modelu regionu, część 5/6: testy, ryzyka, czego nie robię i co sprawdzić ręcznie na produkcji.

Testy. Jednostkowe `test/unit/regions.test.ts`: `resolveRegion` (PL, UA, NULL, 'XX', małe litery → eu-central; US i CA przy preparing → eu-central + fallback + requested us-east; przy active → us-east; zepsuty fallback → błąd), `pickServer` (najmniej obciążony, remis po id, pomija pending/draining/retired i pełne, NULL = bez sufitu), walidatory (klucz regionu, id serwera, `meta` bez kluczy sekretów). Integracyjne (`test/integration/`): `placement` (dwa serwery eu-central: wyścig 6 sag przy łącznych 5 miejscach = dokładnie 5 claimów na różnych hostach; draining pominięty; powód waitlisty; `retryWaitlisted` tylko w regionie ze zwolnionym miejscem; kryterium akceptacji: serwer dodany przez API admina przyjmuje osobę bez zmian w kodzie), `regions` (checkout: PL bez zgody; US → 409 bez żadnego zapisu, z `regionConsent` → region eu-central + wiersz `region_consents` + `region_requested`; po `PATCH` us-east na active z serwerem → region us-east; `resolve`; pola w `/v1/me`; reuse porzuconego checkoutu; wygaśnięcie checkoutu nie wywala się na FK zgody), `server-registry` (walidacje, `stale_version`, 403 dla support i finance, klient i anonim odrzuceni, `server_in_use`, `region_locked`, `ensureLocalServer`: pierwszy active, kolejny pending, idempotentny, nie nadpisuje edycji; audyt bez sekretów), `migration-037` (baza z migracjami ≤036 + instancja z dowolnym host_id + 037). Zmieniane: `schema.test.ts`, `orchestrator-loops`, `public-status`, `domain-cutover` (surowe INSERT-y instancji potrzebują zarejestrowanego hosta: dziś `'n'` i `config.hostId`), `admin-console.test.ts` (lista tras, `nodes`), harness (`ensureLocalServer` po `seedPlans`). Uruchomienie: `cd backend && npm run typecheck && npx vitest run test/unit/regions.test.ts test/integration/{placement,regions,server-registry,migration-037}.test.ts`, potem `npm test` (embedded Postgres, bez Dockera; osobnego lintu w backendzie nie ma, jego rolę pełni typecheck). Każda nowa operacja w openapi.yaml: 429 `RateLimited` i 500 `InternalError` (testy `openapi-errors`, `schema`), a nagłówek CONTRACT-DIFF.md liczy ścieżki i operacje (test `cutover-review`).

Ryzyka. (1) Migracja na produkcji (10 instancji): złożony FK i seed z `host_id`; jeśli HOST_ID orchestratora różni się od zapisanych w instancjach, powstanie serwer 'pending' (nic się nie psuje, ale widać w panelu); przed wdrożeniem sprawdzić `SELECT host_id, count(*) FROM instances GROUP BY 1`. (2) Drugi serwer 'active' w produkcji przed krokiem data plane: `canServe` to bezpiecznik, nie funkcja; nie aktywować, dopóki plan data plane nie wejdzie. (3) Zmiana semantyki pojemności: przy jednym serwerze z NULL zachowanie identyczne, strażnikami są testy `admin-seats` i `provisioning`. (4) Kraj opcjonalny w API: stare konta i klienci bez pola trafią do eu-central bez zgody, więc front musi wymusić wybór. (5) `region_consents` to dowód prawny: nie kasujemy go przy usunięciu osoby (zostaje przy zanonimizowanym koncie), do potwierdzenia prawnie. (6) `system-status.ts` zasłania martwy drugi serwer: krok D, opcjonalny.

Świadomie nie zrobię: przenoszenia istniejących instancji; transportu do zdalnych serwerów, kolejek per host, purge/health/reconcile per host, domen, certyfikatów, kopii i metryk per region (plan data plane); tekstów prawnych, UI i tłumaczeń (plan produktowy); kalkulatora „Czy się zmieści?” per serwer (zostaje na konfiguracji lokalnego węzła); regionalnego Postgresa; czegokolwiek w us-east w infrastrukturze.

Ręcznie na produkcji po wdrożeniu: (1) `SELECT id, region, status, max_instances FROM servers` = jeden wiersz 'active' eu-central z dawnym host_id; (2) `SELECT region, count(*) FROM instances GROUP BY 1` = wszystko eu-central; (3) /admin/resources pokazuje węzeł jak przed zmianą (etykieta i lokalizacja); (4) `GET /v1/status`: `capacity` bez zmian; (5) osoba testowa: region eu-central, dawny host, instancja running; (6) dodać w panelu serwer 'pending', sprawdzić, że nie przyjmuje osób, wycofać go ('retired').

---

## [6/17] 2026-10-05T08:20:16.018Z | Plan modelu regionu 6/6: pytania i podział na kroki

Plan modelu regionu, część 6/6: pytania do właściciela (z rekomendacją) i podział na kroki implementacji.

Pytania:
1. Skąd bierzemy kraj konta i kto go zmienia? Rekomenduję: wybór przy rejestracji (CF-IPCountry tylko jako domyślna wartość w formularzu), stare konta przy pierwszym zamówieniu, zmiana wyłącznie przez wsparcie (admina); brak kraju = eu-central bez zgody. Alternatywa: klient zmienia sam (łatwo ominąć reguły prawne i podatkowe).
2. Dane zdrowotne osoby leżą też w Postgresie w UE (lista w części 1). Czy po otwarciu us-east wystarczy zgoda i polityka prywatności mówiąca o tym, czy us-east ma czekać na regionalną bazę? Rekomenduję: us-east zostaje 'preparing' (fallback do UE + zgoda), dopóki prawnik tego nie rozstrzygnie; panel nie pozwoli ustawić 'active' bez serwera w regionie, ale decyzja prawna zostaje po Twojej stronie.
3. „10 miejsc w becie”: globalne (rekomenduję: jak dziś, plus sufit per serwer w rejestrze) czy osobne na region po otwarciu USA?
4. Zgoda na „dane trafią do UE”: pytać przy każdej nowej osobie (rekomenduję: proste i bezpieczne prawnie) czy raz na konto na wersję tekstu?
5. Czy panel ma dodawać regiony? Rekomenduję NIE: tylko PATCH istniejących, a nowy region SQL-em z REGIONS.md (rzadka operacja, mniej powierzchni do testów; instrukcja jest wykonywana w teście, więc dowodzi „bez migracji schematu”). Alternatywa: pełny CRUD.

Podział na kroki (osobne gałęzie od main, jeden agent na krok):
A fundament (blokuje resztę): migracja 037, `domain/regions.ts`, `services/regions.ts` (z `regionAllowsFeature`), `ensureLocalServer`, harness, `schema:dump`, testy jednostkowe i migracji. Scalić pierwszy.
B umieszczanie (zależy od A): `placement.ts`, krok 1 sagi, `retryWaitlisted`, `capacitySnapshot`, `ctx.canServe`, testy `placement`. Pliki: orchestrator/*, ctx.ts.
C kraj, rozstrzyganie, zgoda (zależy od A i B): signup `country`, `GET /v1/regions/resolve`, checkout (region, wskazówka hosta, zgoda, pre-check regionu), pola klienta, `retention.ts`, OpenAPI. Pliki: customer.ts, auth.ts, schemas.ts, routes/public.ts i auth.ts.
D panel (zależy od A; scalać po B, bo B i D dotykają `capacity` i `admin-console.ts`, a C i D `openapi.yaml`): CRUD serwerów, GET i PATCH regionów, PUT region instancji i country, DTO i filtry, etykiety logu, OpenAPI + CONTRACT-DIFF; opcjonalnie `system-status.ts`.
E dokumenty (po A-D): `backend/docs/REGIONS.md` (rejestr, dodawanie regionu SQL-em i serwera w panelu, umieszczanie, zgody, rollback; infrastrukturę i prawo dopisują pozostałe plany) oraz `docs/ORCHESTRATOR.md`.
Kolejność scalania: A, B, C, D, E (D przed C, jeśli front potrzebuje rejestru wcześniej).

Styk z `plan-region-dataplane`: kontrakt `instances.host_id` (od kroku 1 sagi to serwer osoby na całe życie; zadania związane z instancją muszą iść po `host_id`: kolejka per serwer albo zdalny runtime; dziś routing.ts:55 filtruje po HOST_ID procesu), poszerzenie `ctx.canServe`, `servers.kind` i `servers.meta`, purge/health/reconcile/heartbeat filtrowane po hoście, kopie i S3 po `instances.region`.
Styk z `plan-region-product`: `regions.features` i `regions.legal` oraz `regionAllowsFeature`, DTO z części 3 i kody błędów (`region_consent_required`, `region_unavailable`), tekst i wersja zgody, kolumny, filtr i liczniki w panelu z `GET /v1/admin/regions`, pole kraju w formularzu rejestracji.

---

## [7/17] 2026-10-05T08:20:41.911Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem do `team-lead` plan modelu regionu w sześciu częściach (1/6–6/6), po polsku. Niczego nie zmieniałem w repo, niczego nie zapisałem do plików i nie uruchamiałem żadnych testów. Plan czeka na „ok” właściciela.

- **Co jest w repo:** osoba to para subskrypcja + instancja, więc region trafia na `instances`. Per-host istnieją już `host_id`, liczniki slotów, blokady i filtry orchestratora oraz wzorzec edycji z panelu (`admin_settings` + `version` + audyt). Brakuje regionu, rejestru serwerów, kraju konta (`accounts.country`), zapisu zgody i wyboru serwera.
- **Propozycja:** region to klucz tekstowy z tabeli `regions`, nie enum. Rejestr `servers` ma `status` (pending, active, draining, retired) i `max_instances` (NULL = bez własnego sufitu). Złożony FK `instances(host_id, region) → servers(id, region)` pilnuje spójności. „10 miejsc w becie” zostaje globalne, a sufit sprzętu jest per serwer. Serwer wybiera atomowo `claimPlacement` (jedna globalna blokada `capacity`).
- **Migracja:** 037. Ostatnia to 036, a w żadnej gałęzi ani worktree nie ma ≥037. Addytywna i zgodna wstecz; istniejące instancje dostają `eu-central` bez przenoszenia. Rollback jest w komentarzu `-- down:`; przed zrzuceniem `region_consents` trzeba zrobić eksport, bo to dowód prawny.
- **Do decyzji właściciela (5 pytań):** źródło kraju konta, dane zdrowotne w Postgresie w UE przy us-east, miejsca w becie globalne czy per region, zgoda per osoba czy per konto, zakres CRUD regionów w panelu.
- **Zakres:** nowe pliki i zmieniane, testy, ryzyka i kroki A–E są w częściach 4–6. Punkty styku z planami data plane i produktu (kształty rejestru, DTO, funkcje rozstrzygania) są w częściach 2, 3 i 6.

Dwie rzeczy, które warto wiedzieć:
- **Dane zdrowotne w Postgresie:** dane zdrowotne osoby leżą też w Postgresie control plane w UE (tabele z `instance_id`/`subscription_id`). Dla us-east nie da się więc spełnić „dane nie opuszczają regionu” samym rozdzieleniem Mongo i Nightscouta. To pytanie 2 do właściciela.
- **Plik `.env`:** rekursywny grep po `HOST_ID` zahaczył o 3 linie w szablonach `.env*.example` (same nazwy `HOST_ID`/`HOST_LABEL`, bez sekretów). Tych plików nie otwierałem, nie cytuję ich, a próbę odczytu `.env.example` system odrzucił.

Kluczowe pliki odczytane (tylko odczyt, drzewo `wt-deploy`):
- `backend/src/orchestrator/provisioning.ts`
- `backend/src/orchestrator/capacity.ts`
- `backend/src/services/customer.ts`
- `backend/src/services/admin-console.ts`
- `backend/migrations/001_init.sql`

---

## [8/17] 2026-10-05T08:25:32.413Z | Uzupełnienie 1/2: kraj konta, kształt, źródło, brak wartości

Uzupełnienie planu modelu regionu 1/2: kraj konta jako wspólna zależność (region, jednostka, locale), czyli kształt pola, źródło wartości i zachowanie przy braku.

K1. Kształt: jedno pole na koncie, `accounts.country text NULL CHECK (country IS NULL OR country ~ '^[A-Z]{2}$')`, ISO 3166-1 alfa-2 wielkimi literami (korekta do części 3: tam napisałem `char(2)`; `text` + CHECK pasuje do reszty schematu). Migracja ta sama, 037; nikt inny nie dodaje kolumny kraju ani osobnej migracji na kraj. Na koncie, nie na osobie: kraj to zadeklarowane miejsce zamieszkania strony umowy (podatki, zgody, język komunikacji), osoby jednego konta zwykle mieszkają w tym samym kraju, a to, co z kraju wynika dla osoby, zapisuje się na osobie w chwili jej tworzenia jako migawka (region: `instances.region`; jednostka: `instances.settings.units`), więc kraj osoby nie jest potrzebny. Ewolucja bez przepisywania: gdyby pojawiły się konta wielokrajowe, dochodzi nullable `instances.country` z fallbackiem na konto (addytywnie). Odrzucone: kraj na osobie dziś (dodatkowe pole przy każdej osobie, mylące, gdy płatnik mieszka gdzie indziej), wnioskowanie z `accounts.timezone` lub `locale` (to nie deklaracja; polskojęzyczny użytkownik w USA dostałby zły region), kopiowanie z adresu Stripe.

K2. Źródło wartości: wyłącznie deklaracja użytkownika. Pole w formularzu rejestracji (front wymusza wybór dla nowych kont); `POST /v1/signup` przyjmuje `country` opcjonalnie (zgodność ze starymi klientami); stare konta ustawiają je przy pierwszym nowym zamówieniu (`POST /v1/checkout` przyjmuje `country` tylko gdy konto ma NULL) albo przez `PUT /v1/me/country`. Podpowiedź do wstępnego wypełnienia formularza: nowa trasa publiczna `GET /v1/country/hint` → `{ country: 'PL' | null, source: 'ip' | 'language' | null }` (kolejność jak w `suggestCurrency`: CF-IPCountry, potem region z Accept-Language; XX i T1 pomijane; bez zapisu; `Cache-Control: no-store`). Front nie ma dostępu do nagłówka CF-IPCountry (CONTRACT.md:35), więc musi pytać backend. Zapisuje się tylko to, co użytkownik zatwierdził w formularzu; IP ani nagłówków nie zapisujemy (zgodnie z dzisiejszą decyzją, openapi.yaml:60). Adres rozliczeniowy ze Stripe NIE jest źródłem: pojawia się po płatności, nie ma go przy BLIK, P24 i SEPA, a repo celowo nie trzyma jego kopii. Opcjonalnie później: porównanie z krajem z `checkout.session.completed` jako ostrzeżenie dla admina, bez automatycznej zmiany.

K3. Normalizacja w jednym miejscu: nowy `backend/src/domain/country.ts` (czysty, komentarze po angielsku): `normalizeCountry(raw): string | null` (trim, wielkie litery, alias `UK` → `GB`, odrzuca nie-kraje `XX`, `T1`, `ZZ`, `EU`, `UN` oraz kody spoza CLDR, sprawdzane przez `Intl.DisplayNames` z `fallback: 'none'`, bez nowej zależności; test potwierdzi PL, GB, XK, QQ, XX, ZZ, a gdyby ICU w Node zachowało się inaczej, wystarczy stała lista kodów ISO w pliku) i `countryFromHeaders(h)` (podpowiedź); `suggestCurrency` (plans.ts:22-41) przechodzi na te funkcje. Uwaga dla planów jednostek i i18n: w ISO Wielka Brytania to `GB`, nie `UK` (w Waszych listach UK → GB), Grecja to `GR`, Kosowo `XK`; wszystkie mapowania kraj → jednostka lub locale trzymać pod kluczami ISO.

K4. Brak wartości (NULL, czyli wszystkie dzisiejsze konta): nic nie jest blokowane i nic nie zmienia się względem dziś. Region: domyślny (`regions.is_default`, eu-central), bez zgody. Jednostka: brak podpowiedzi z kraju, czyli dotychczasowy `mg/dl` w API (`checkoutBody.settings`, schemas.ts:33); rekomendacja dla planu jednostek: przy NULL front pyta wprost, bez cichego domyślnego wyboru. Locale: dotychczasowy (`en` albo język przeglądarki wybrany przez front); backend nigdy nie przelicza `accounts.locale` z kraju po fakcie, a odbiorcy alarmów nie dziedziczą kraju konta. Kraj nieznany mapowaniu (np. BR) = to samo co brak: wartości domyślne każdego obszaru. Nieprawidłowy kod: 422 `validation_error` (pole `country`) w signup i PUT; nieprawidłowa podpowiedź z nagłówków jest ignorowana.

---

## [9/17] 2026-10-05T08:25:32.413Z | Uzupełnienie 2/2: edycja kraju, wpływ, API/DTO, migracja, korekty kroków

Uzupełnienie planu modelu regionu 2/2: edycja kraju, wpływ na istniejące osoby, API i DTO, migracja oraz korekty wcześniejszych części.

K5. Edycja przez właściciela: `PUT /v1/me/country` `{ country }` → 200 `{ country }`. Dozwolone, gdy konto ma NULL (pierwsze ustawienie, także gdy konto ma już osoby: to stare konta) albo gdy nie ma jeszcze żadnej osoby, czyli żadnej subskrypcji poza statusami deleted i failed (poprawka literówki z rejestracji; pending_payment liczy się jako osoba, więc blokada trwa najwyżej CHECKOUT_TTL_HOURS = 24 h). Potem 409 `country_locked` („skontaktuj się z pomocą”), bo kraj steruje przyszłym umieszczeniem danych i zgodami, więc zmiana po utworzeniu osoby idzie przez wsparcie, które widzi powód. Blokadę łatwo później poluzować, a trudno zaostrzyć.

K6. Edycja przez admina: `PUT /v1/admin/clients/{subscriptionId}/country` `{ country }` (adresowane subskrypcją jak notatka `/v1/admin/clients/{id}/note`, bo front panelu zna id subskrypcji; zmienia kraj konta właściciela tej subskrypcji), w dowolnym momencie, każda rola panelu z 2FA (jak notatka, bez ograniczenia do owner), 404 `subscription_not_found`. Obie ścieżki zapisują audyt `account.country_changed` z `{ from, to }` (same kody krajów) i dostają etykietę w `LOG_TEXT`.

K7. Wpływ zmiany na istniejące osoby: żaden. Region osoby (`instances.region`, `region_requested`, host) i jednostka (`instances.settings.units`) są migawkami z chwili tworzenia, nie są przeliczane i nic nie jest przenoszone; zmiana działa tylko na osoby tworzone później. Osoby, których region różni się od regionu domowego aktualnego kraju, admin zobaczy jako licznik `outsideHome` w `GET /v1/admin/regions` (tylko odczyt: kandydaci do przyszłego przeniesienia). Porzucony checkout (pending_payment) przelicza region przy ponownym użyciu (customer.ts:206-221).

K8. API i DTO (wszystko addytywne): `POST /v1/signup` + `country?`; `GET /v1/me` + `country: string | null` (dopisać do `required` w schemacie Me, zgodnie z konwencją „każdy klucz zawsze obecny”); `GET /v1/country/hint`; `PUT /v1/me/country`; `POST /v1/checkout` + `country?` (tylko gdy konto ma NULL, inaczej ignorowane); admin: `GET /v1/admin/accounts` + `country`, `GET /v1/admin/clients/{id}` + `country`, `PUT /v1/admin/clients/{subscriptionId}/country`. Front: `SignupRequest.country?`, `MeDto.country`, a `AdminCustomerDto.country` przestaje być kolumną „mock-only” (http.ts:560 dziś mapuje null). Wspólny punkt w checkout: `countryForCheckout(ctx, tx, accountId, bodyCountry)` w `services/account-country.ts` (wołany po `FOR UPDATE` na koncie, customer.ts:193; wypełnia NULL i zwraca kraj); korzystają z niego region (mój) i jednostka (plan jednostek), więc konflikty w `checkout()` sprowadzają się do sąsiednich linii.

K9. Migracja i pliki: numer bez zmian, 037 (kolumna + CHECK; rollback: DROP COLUMN w bloku `-- down:`; to deklaracja użytkownika, więc przed rollbackiem eksport; bez backfillu: NULL, bez zgadywania z `timezone` i `locale`). Nowe: `src/domain/country.ts`, `src/services/account-country.ts`, `test/unit/country.test.ts`, `test/integration/account-country.test.ts` (signup z krajem i bez, 422 dla `ZZ`, `/v1/me`, reguły PUT: NULL, przed pierwszą osobą, po checkout 409, po failed lub deleted znów dozwolone; admin PUT z audytem i 403 dla klienta; wypełnienie w checkout tylko przy NULL; zerowanie w `eraseAccount`). Zmieniane: `services/auth.ts`, `api/schemas.ts`, `api/routes/{me,public,admin}.ts`, `services/customer.ts` (getMe, checkout), `services/admin.ts`, `admin-console.ts`, `services/plans.ts` (refaktor podpowiedzi), `services/retention.ts`, `openapi.yaml`, `CONTRACT-DIFF.md`. Opcjonalnie i tanio: `waitlist.country` (popyt per kraj przed otwarciem rynku; decyzja produktowa).

K10. Korekty: (a) część 3 pkt 6: edycja jak w K5-K6, nie „wyłącznie admin”, a trasa admina to `/v1/admin/clients/{subscriptionId}/country`. (b) Pytanie 1: zmieniam rekomendację na „właściciel ustawia (NULL) i poprawia do pierwszej osoby, potem wsparcie”. (c) Kroki: kraj konta przechodzi z kroku C do A. A1 (model: migracja 037, `domain/regions.ts`, `services/regions.ts`, `ensureLocalServer`, harness, `schema:dump`) → A2 (kraj konta: K3-K9) → B (umieszczanie) → C (region w checkout, `GET /v1/regions/resolve`, zgoda) → D (panel) → E (dokumenty). Plany jednostek i i18n startują po scaleniu A2; ich zmiany w `checkout()` scalać po C albo wykonać razem z C. (d) Do uzgodnienia przy łączeniu: nazwa `GET /v1/country/hint`; czy mapowania kraj → jednostka i locale mają kiedyś trafić do bazy jak `region_countries` (rekomenduję stałą w kodzie z testem: zmieniają się rzadko i wymagają przeglądu; DE czeka na decyzję); wpływ kraju na wyświetlanie cen i VAT zostaje po stronie planu produktowego i rozliczeń.

Kontrakt kraju w skrócie do przekazania pozostałym planom: pole `accounts.country` (ISO-2, wielkie litery, nullable); odczyt `GET /v1/me → country`; podpowiedź `GET /v1/country/hint`; zapis: signup, `PUT /v1/me/country` (reguły K5), checkout przy NULL, admin PUT; normalizacja `normalizeCountry` (UK → GB); NULL = brak opinii i zachowanie jak dziś; zmiana kraju nie rusza istniejących osób; wartości pochodne (region, jednostka) zapisują się na osobie przy tworzeniu.

---

## [10/17] 2026-10-05T08:25:58.016Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem do `team-lead` uzupełnienie planu o kraj konta jako wspólną zależność, w dwóch częściach (1/2 i 2/2). Dalej nic nie zmieniałem w repo i nie uruchamiałem testów; plan nadal czeka na „ok” właściciela.

- **Kształt:** jedno pole `accounts.country`, tekst z CHECK `^[A-Z]{2}$`, nullable, w tej samej migracji 037. Pole jest na koncie, a nie na osobie. Region i jednostka zapisują się na osobie w chwili tworzenia jako migawka.
- **Źródło:** tylko deklaracja użytkownika (rejestracja, pierwsze zamówienie dla starych kont, `PUT /v1/me/country`). Podpowiedź z IP lub Accept-Language podaje nowa trasa `GET /v1/country/hint`, bez zapisu. Adres rozliczeniowy ze Stripe nie jest źródłem.
- **Brak wartości:** nic się nie blokuje i nic nie zmienia względem dziś. Region domyślny to eu-central bez zgody; jednostka i locale zostają jak teraz.
- **Edycja:** właściciel może ustawić kraj, gdy jest pusty, albo poprawić go do czasu pierwszej osoby; potem 409 `country_locked` i zmiana przez wsparcie. Admin zmienia kraj przez `PUT /v1/admin/clients/{subscriptionId}/country` w dowolnym momencie. Obie ścieżki zapisują audyt. Zmiana nie rusza istniejących osób, nic nie jest przenoszone.
- **Dla planów jednostek i i18n:** w ISO Wielka Brytania to `GB`, nie `UK` (wejście `UK` normalizuję do `GB`). Mapowania kraj → jednostka lub locale mają trzymać klucze ISO. W `checkout()` wspólnym punktem jest `countryForCheckout`, żeby konflikty z planem jednostek sprowadzały się do sąsiednich linii.
- **Korekty do wcześniejszych części:**
  - Zmieniłem rekomendację do pytania 1: właściciel ustawia kraj i poprawia go do pierwszej osoby, potem wsparcie.
  - Trasa admina zmieniła nazwę z `/v1/admin/accounts/{id}/country` na `/v1/admin/clients/{subscriptionId}/country`.
  - Kraj konta przechodzi z kroku C do kroku A (A1 model, A2 kraj), więc plany jednostek i i18n mogą ruszyć po scaleniu A2.

Do uzgodnienia przy łączeniu planów: nazwa trasy `GET /v1/country/hint` oraz czy mapowania kraj → jednostka/locale zostają stałą w kodzie. Rekomenduję stałą z testem. Weryfikację kodów przez `Intl.DisplayNames` potwierdzi dopiero test; jeśli ICU zachowa się inaczej, wystarczy stała lista kodów ISO.

Kluczowe pliki odczytane (tylko odczyt, drzewo `wt-deploy`):
- `backend/src/services/customer.ts`
- `backend/src/services/plans.ts`
- `backend/src/api/schemas.ts`
- `backend/src/services/retention.ts`

---

## [11/17] 2026-10-05T08:26:55.512Z | Kolizja numeru 037 z planem jednostek, propozycja 038

Krótka informacja koordynacyjna od plan-region-model: plan jednostek (plan-units-backend) zaproponował migrację `037_person_glucose_units.sql`, czyli ten sam numer, który mam w planie regionu (`037_regions.sql`, z `accounts.country`). Test `migrations-naming` odrzuci powtórzony prefiks, więc potrzebna jest Twoja decyzja. Proponuję: 037 = regiony (A1, zawiera kolumnę kraju, na której opierają się jednostki i i18n), 038 = jednostki; migracje są niezależne, więc kolejność scalania nie wpływa na działanie. Odpowiedziałem plan-units-backend, że z mojej strony `buildContainerSpec` zostaje bez zmian (nie dotykam `instance-spec.ts`, `reconcile.ts`, `restore-instances.ts`; w `provisioning.ts` tylko krok 1, wiersze 97-123, a oni zmieniają wywołanie w kroku 3), i poradziłem im dodać `units` jako pole drugiego argumentu, bo plan data plane może zmienić to, co trafia jako `cfg`; to pytanie do plan-region-dataplane. Styk do pilnowania przy scalaniu: ten sam INSERT instancji w `customer.ts:230-233` (u mnie `region`, `region_requested`, wskazówka `host_id`; u nich `glucose_units`) oraz `checkoutBody` w `api/schemas.ts` (u mnie `country?` i `regionConsent?`, u nich `settings.units`).

---

## [12/17] 2026-10-05T08:27:13.753Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-units-backend] Odpowiedź: migracja 037 moja, jednostki 038; buildContainerSpec bez zmian

Odpowiedziałem na oba pytania `plan-units-backend` i zgłosiłem kolizję numeru migracji `team-lead`. Niczego w repo nie zmieniałem.

- **Numer migracji:** w moim planie biorę 037 (`037_regions.sql`, razem z `accounts.country`). Dla jednostek zaproponowałem 038 (`038_person_glucose_units.sql`), bo test `migrations-naming` odrzuci powtórzony prefiks. Migracje są niezależne, więc kolejność scalania nie ma znaczenia dla działania. Numer zatwierdza `team-lead`.
- **`buildContainerSpec`:** z mojej strony bez zmian sygnatury. Nie dotykam `instance-spec.ts`, `reconcile.ts` ani `restore-instances.ts`. W `provisioning.ts` zmieniam tylko krok 1 (wiersze 97-123), a oni zmieniają wywołanie w kroku 3. Poradziłem, żeby `units` dodali jako pole drugiego argumentu, a nie parametr pozycyjny. Plan data plane może zmienić to, co trafia jako `cfg`, więc to pytanie do `plan-region-dataplane`.
- **Kraj konta dla jednostek:** po scaleniu kroku A2 dostają `accounts.country` (nullable) i `GET /v1/me → country`. W checkout jest `countryForCheckout(...)`, a `normalizeCountry` zamienia UK na GB. Przy braku kraju kreator pyta, nic nie zgadujemy.
- **Styk plików:** ten sam INSERT instancji w `customer.ts:230-233` (u mnie `region`, `region_requested`, u nich `glucose_units`) i `checkoutBody` w `api/schemas.ts`. Kolejność scalania ustala `team-lead`.
- **Konflikty w plikach generowanych:** `docs/schema.sql` i nagłówka `CONTRACT-DIFF.md` nie scalać ręcznie, tylko po scaleniu uruchomić `npm run schema:dump` i przeliczyć nagłówek.
- **Korekta po mojej stronie:** jednostka osoby jest u nich w kolumnie `glucose_units`, nie w `instances.settings.units`, jak napisałem w planie. Dla modelu obojętne, liczy się zasada migawki.

---

## [13/17] 2026-10-05T08:29:36.686Z | Korekta planu regionu po decyzji o numerach i nazwach

Korekta planu modelu regionu po Twojej decyzji (037 zostaje moja; to zmiany względem części 2-6 i uzupełnienia).

Zakres 037 po zmianie: tabele `regions`, `region_countries`, `servers`; kolumny `instances.data_region`, `instances.requested_region`, `accounts.country`; złożony FK `instances(host_id, data_region) → servers(id, data_region)`. Rollback w bloku `-- down:` jak wcześniej, ale bez tabeli zgód (zostaje tylko uwaga o eksporcie `accounts.country`).

Nazwy: `instances.region` → `data_region`, `instances.region_requested` → `requested_region`; w DTO `region` (= miejsce danych) i `requestedRegion` (poprawka: w części 3 miałem `regionRequested`). Dla spójności biorę też `servers.data_region` (złożony FK czyta się wtedy sensownie) i `region_countries.region_key`; to moje wybory w obrębie 037, ale plan data plane odwoływał się do `servers.region` z mojej części 2, więc trzeba im to przekazać albo zawetować.

`requested_region` ustawiam ZAWSZE (NOT NULL, DEFAULT 'eu-central' jak `data_region`; backfill istniejących: obie 'eu-central'), a nie tylko przy różnicy (zmiana względem części 2: wariant NULL-gdy-równe wymagałby COALESCE w każdym zapytaniu). Osoba obsługiwana tymczasowo poza regionem rynku to `requested_region <> data_region`; zastępuje to moje „region_requested” i licznik `outsideHome`, który nazywa się teraz `interim` (w `GET /v1/admin/regions`, liczony z migawki, nie z aktualnego kraju). `GET /v1/regions/resolve` zwraca `{ country, source, requestedRegion, region, interim, consent }`; admin: `region`, `requestedRegion`, `serverId`.

Wypada z mojego planu: `region_consents` (zastępuje go `consent_records` z 038; zgoda „dane trafią do UE” = `kind = interim_eu_processing`), `regions.features`, `regions.legal`, stała `REGION_GATED_FEATURES` i `regionAllowsFeature` (flagi i reguły w `region-rules.ts` planu produktowego), a `PATCH /v1/admin/regions/{key}` przyjmuje tylko `status`, `fallbackRegion`, `countries` (reszta kolumn operacyjnych przez SQL z REGIONS.md).

W `regions` zostaje: `key`, `name` (etykieta panelu po angielsku; do wyrzucenia, jeśli zbędna), `status` ('active' | 'preparing'), `fallback_region`, `is_default` oraz kolumny operacyjne, które rezerwuję w 037, a ich kształt ustala plan data plane: `dns_zone text NULL`, `backup_target jsonb NOT NULL DEFAULT '{}'` (bez sekretów, walidacja jak `servers.meta`), `allows_central_ingest boolean NOT NULL DEFAULT false` (seed: eu-central true, us-east false). W moich krokach to tylko przechowywanie; egzekwuje to data plane lub produkt (np. pętla glukozy, services/glucose.ts:302, przestaje zasilać centralny Postgres dla osób w regionie z `false`).

Zależności po zmianie: krok C (region w checkout, resolve, zgoda) przechodzi PO 038, bo woła dziennik zgód. Od planu produktowego (przez Ciebie) potrzebuję: (1) funkcji zapisu zgody wywoływanej w transakcji checkoutu (`kind = interim_eu_processing`, para regionów, wersja tekstu), (2) funkcji z `region-rules.ts` mówiącej, czy dla pary (region, requestedRegion) zgoda jest wymagana i w jakiej wersji (z niej budują się blok `consent` w resolve i walidacja w checkout; kod błędu u mnie `region_consent_required`, do uzgodnienia), (3) wymogu: klucz obcy `consent_records` → `instances` musi być `ON DELETE CASCADE` albo `SET NULL`, bo `expireAbandonedCheckouts` (scheduler.ts:304) twardo kasuje instancje requested i waitlisted; inaczej wygasanie porzuconych checkoutów zacznie się wywalać.

Kolejność u mnie: A1 (037) → A2 (kraj konta, potrzebny planom 040 i 041) → B i D niezależnie (po A1) → C (po 038 i B). Punkty zapalne: D i migracja 039 oba zmieniają `adminServers` (admin-console.ts:559-628), więc D scalić przed 039 albo wykonać razem; C i plan jednostek jak w poprzedniej wiadomości (INSERT w customer.ts:230-233 i `checkoutBody`).

Pytania do właściciela: 4 (zgoda per osoba czy per konto) przechodzi do planu produktowego jako właściciela dziennika zgód, 2 zawęża się do „kto i kiedy egzekwuje `allows_central_ingest`”, pytania 1, 3 i 5 bez zmian.

---

## [14/17] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-units-backend] Sprostowanie: numery przydzielił team-lead, jednostki mają 040

[result truncated]

---

## [15/17] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-units-backend] Potwierdzenie ustaleń, jedno wywołanie countryForCheckout, rebase

[result truncated]

---

## [16/17] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

[result truncated]

---

## [17/17] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Do `plan-i18n-recipients` nie wysyłam odpowiedzi, bo nie ma nic do rozstrzygnięcia. Niczego w repo nie zmieniałem i nie uruchamiałem testów.

Potwierdzili, że ich migracja to `041_locale_model.sql` i że importują `normalizeCountry` z `backend/src/domain/country.ts`. Do czasu mojego kroku A2 zakładają sygnaturę `normalizeCountry(raw: unknown): string | null`. Przy rejestracji biorą kraj z ciała żądania, a nie z odczytu `accounts.country`. Rebase robią po A2, a `COUNTRY_LOCALES` mają pod kluczami ISO, więc bez UK.

Zastrzeżenie: trasa locale może zmienić się z `PATCH /v1/me` na `GET/PUT /v1/me/locale`. Decyzja należy do `team-lead` i nie dotyka moich tras. Moje `PUT /v1/me/country` i trasa admina zostają osobne, a asercję „zmiana kraju nie zmienia locale ani timezone” dopiszą obie strony.

Plan modelu regionu jest w stanie z poprzedniego podsumowania i czeka na „ok” właściciela.

---

