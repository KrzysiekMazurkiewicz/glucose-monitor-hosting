# Plan zbiorczy modelu regionu (P14): zakres „lite”

**Status: zakres „lite” z handoffu właściciela (decyzja 5, 5.10.2026), potwierdzony przez lidera; plan do przeglądu (trzeci w kolejności), czeka na „ok”. Nic z tego nie jest zaimplementowane.** Stan na 5.10.2026. Pełny zakres jest odroczony (Załącznik A na końcu pliku).

Połączenie trzech planów: `plan-region-model.md`, `plan-region-dataplane.md`, `plan-region-product.md`, zawężone do tego, co potrzebne **przy jednym serwerze i bez USA**. Kolejność scalania wg handoffu: kopie P11 (K1a pierwszy) → **faza A regionów (lite)** → P16 → P13. Szczegóły kształtów, numery linii i listy plików są w planach agentów; tu jest zakres, kroki i decyzje.

## 1. Co teraz, a co później

**Teraz (lite):**
- kraj konta (`accounts.country`) z regułami edycji;
- pole regionu na instancji (`instances.data_region`);
- rejestr serwerów z jednym wierszem (z istniejącego `host_id`), tylko do odczytu w panelu;
- flaga AAPS per region (AAPS niewidoczne i niedostępne w regionie bez flagi);
- kolumna regionu w adminie (Klienci, Zasoby), filtr i liczniki per region w Przeglądzie;
- inwentarz tabel z danymi zdrowotnymi (dokument i test pilnujący nowych tabel);
- **USA i Kanada: lista oczekujących, bez instancji** (rejestracja i checkout z takim krajem są odrzucane z 409 `region_not_open`, front pokazuje formularz listy oczekujących z krajem).

**Odroczone do przeprowadzki na hosting:** orkiestrator wielowęzłowy (umieszczanie, kolejki i transport per serwer, health/reconcile/heartbeat per host), **naprawa usuwania osoby** (`purge` nie filtruje po hoście: przy drugim serwerze nie skasowałoby danych, ryzyko RODO), agent węzła, domeny `{slug}.ns.glucarehub.com` i certyfikat wildcard, kopie/metryki/logi per region, telemetria węzłów (**migracja 039**), edycja rejestru z panelu (tworzenie i zmiana serwerów, status regionu, zmiana regionu osoby), drugi serwer testowy, lokalizacja control plane, sekrety DNS-01.

**Odroczone do otwarcia USA:** dziennik zgód (**migracja 038**: `consent_records`, kody 422 `consent_required` i 409 `consent_version_stale`), `requested_region` i zgoda przejściowa „dane trafią do UE” (o ile w ogóle potrzebna wobec listy oczekujących), dokumenty prawne per region, ceny i podatek per region (USD, Stripe Tax), bramki `legalApproved` i `allows_central_ingest`, regionalny magazyn danych zdrowotnych (pochodne dane zdrowotne leżą dziś w centralnym Postgresie w UE).

**Numeracja migracji (decyzja właściciela):** 037 regiony (teraz), **038 zarezerwowana** (dziennik zgód), **039 zarezerwowana** (telemetria węzłów), 040 jednostki, 041 locale. Luki w numeracji są dopuszczalne (brakuje też 034). Zapis „037/038/039” w handoffie jest nieaktualny.

## 2. Kroki (lite; osobne gałęzie od `origin/main`)

- **RL1 model (037):** migracja `037_regions.sql` (zawartość w sekcji 3), `domain/regions.ts` (typy, `resolveRegion`, normalizatory), `services/regions.ts` (odczyt rejestrów, `regionAllowsFeature`), `ensureLocalServer` (lokalny serwer w rejestrze przy starcie orkiestratora), harness testów, `docs/schema.sql` przez `npm run schema:dump`, testy (`regions.test.ts`, `migration-037.test.ts`; istniejące testy z surowymi INSERT-ami instancji potrzebują zarejestrowanego hosta). Scalić pierwszy.
- **RL2 kraj konta:** `domain/country.ts` (`normalizeCountry`: UK→GB, odrzuca XX, T1, ZZ…), `services/account-country.ts` (`countryForCheckout` wołany raz w `checkout()`, wspólny z jednostkami), `POST /v1/signup` z `country?`, `GET /v1/me → country`, `GET /v1/country/hint` (bez zapisu; IP i `Accept-Language`), `PUT /v1/me/country` (gdy pusty albo przed pierwszą osobą, potem 409 `country_locked`), `PUT /v1/admin/clients/{subscriptionId}/country` (w dowolnym momencie, audyt `account.country_changed`), `eraseAccount` zeruje kraj, `suggestCurrency` na wspólnych funkcjach, openapi; `waitlist.country` (popyt per kraj); front: pole „Kraj” w kroku 1 kreatora z podpowiedzią, `MeDto.country`, formularz listy oczekujących dla US/CA, `AdminCustomerDto.country` przestaje być kolumną „mock-only”.
- **RL3 flaga AAPS per region:** `domain/region-rules.ts` w wersji lite (rejestr flag `GATED_FEATURES = ['aaps_build']`, fail closed, `featureEnabled`), `services/region-features.ts` (`assertRegionFeature` → 403 `feature_not_in_region` jako preHandler całej grupy 15 tras `/v1/me/aaps*`, test iteruje tablicę tras), `InstanceDto.regionFeatures`; front: wiersz AAPS w ogóle nie renderowany (nie szary), `RegionUnavailable` w `ScreenGate` i skrócie `/aaps`, `AapsPage` nie woła `getAaps` dla osób bez flagi (inaczej jeden 403 położy ekran). Dziś wszystkie osoby są w eu-central, więc bramka jest bierna; testy z regionem testowym bez flagi.
- **RL4 admin (odczyt):** kolumna „Region” w Klientach i w tabeli instancji Zasobów (karty węzłów z regionem i ID), filtr regionu (chipsy z licznikiem, `?region=` w URL, CSV z kolumną), karta „Regiony” w Przeglądzie (osoby, klienci, serwery, miejsca per region; `GET /v1/admin/regions` tylko liczniki), rejestr serwerów w Zasobach tylko do odczytu. Bez tworzenia i edycji serwerów, bez `PATCH` regionów.
- **RL5 inwentarz i dokumentacja:** `backend/docs/HEALTH-DATA-INVENTORY.md` (tabele i kolumny z danymi zdrowotnymi w Postgresie control plane: odczyty i migawki glukozy, leczenie, dziennik, leki i pomiary, ICE, karty szkolne, alarmy, preferencje instancji; plus Mongo i Nightscout; klasyfikacja i uwagi dla przyszłego regionalnego magazynu) z testem, który oblewa nową tabelę z `instance_id`/`subscription_id` spoza inwentarza; `backend/docs/REGIONS.md` w wersji lite (model, jak działają wiersze regionu i serwera, co odroczone i przy jakim zdarzeniu wraca).
- **Kolejność:** RL1 → RL2 → (RL3 ‖ RL4) → RL5. Zależności: jednostki (UB5, UF5) i i18n (IB2) potrzebują kroku RL2 (kraj konta).
- **Pliki:** nowe i zmieniane z planów agentów w zakresie powyższych kroków (m.in. `customer.ts`, `auth.ts`, `schemas.ts`, `routes/{me,public,admin,aaps}.ts`, `admin-console.ts`, `retention.ts`, `plans.ts`, `openapi.yaml`, `CONTRACT-DIFF.md`; front: kreator, `AccountNav`, `AapsPage`, `ScreenGate`, panel admina, `locales/*.json` z kluczami EN i PL oraz DE, bo test tego wymaga). Kod i komentarze w nowych plikach po angielsku.

## 3. Migracja 037 (lite)

Pełna treść SQL, lista plików kroku RL1 i testy: `regiony-lite-A1-pliki-i-migracja-037.md` (do zatwierdzenia przez właściciela przed startem A1). Skrót: addytywna, zgodna wstecz, rollback w komentarzu `-- down:`, nic nie kasujemy ani nie przenosimy:
- `regions` (`key`, `name`, `status` active|preparing, `is_default`; seed: `eu-central` active i domyślny, `us-east` preparing), `region_countries` (seed US i CA → us-east; kraj spoza tabeli = region domyślny);
- `servers` (`id` = dotychczasowy `host_id`, `data_region`, `status` pending|active|retired, `label`, `location`, `max_instances` NULL = tylko limit miejsc w becie jak dziś); jeden wiersz zasiany z istniejących instancji; etykieta i lokalizacja uzupełniają się przy starcie z `HOST_LABEL`/`HOST_LOCATION`;
- `instances.data_region` (NOT NULL DEFAULT 'eu-central') i złożony klucz obcy `instances(host_id, data_region)` → `servers(id, data_region)`; `accounts.country` (text NULL z CHECK `^[A-Z]{2}$`); `waitlist.country` (NULL);
- bez `fallback_region`, `requested_region`, pól transportu i telemetrii serwera, `dns_zone`, `backup_target`, `allows_central_ingest`, kolumn CRUD rejestru i bez tabeli zgód (odroczone, patrz sekcja 1).
Bramka przed wdrożeniem na stagingu (warunek właściciela): wynik `SELECT host_id, count(*) FROM instances GROUP BY 1` pokazać właścicielowi i porównać z `HOST_ID` orkiestratora; jeśli się różnią, wdrożenie się zatrzymuje i pytamy, zamiast tworzyć serwer „pending”. **RL1 (migracja 037 lite i lista plików) zatwierdzony 5.10.2026.**

## 4. Decyzje do właściciela (lite)

1. **Kraj konta:** jawne pole „Kraj” przy rejestracji z podpowiedzią (`CF-IPCountry`, `Accept-Language`); właściciel ustawia kraj, gdy jest pusty, i może go poprawić do czasu pierwszej osoby; potem 409 `country_locked` i zmiana przez wsparcie; admin w dowolnym momencie z audytem; brak kraju = eu-central bez zmian; zmiana kraju nie rusza istniejących osób. Wymaga zmiany `privacy_p2` i zdania w openapi „kraj nie jest zapisywany”. Rek.: tak.
2. **Miejsca w becie:** zostają globalne (jak dziś), `servers.max_instances` = NULL, czyli zachowanie bez zmian; sufit per serwer jest gotowy w schemacie na przeprowadzkę. Rek.: tak.
3. **Rejestr serwerów w panelu tylko do odczytu** (jeden wiersz), edycja dopiero przy przeprowadzce na hosting. Rek.: tak.
4. **USA i Kanada:** lista oczekujących z krajem (`waitlist.country`), rejestracja i checkout z takim krajem odrzucane z 409 `region_not_open`, bez zgody przejściowej i bez instancji (zgodnie z handoffem). Rek.: tak.

Decyzje z poprzedniej prezentacji dotyczące zgody per osoba, Stripe Tax i walut, domen `*.ns`, drugiego serwera testowego, lokalizacji control plane i sekretu DNS-01 oraz „dokumenty prawne tylko po angielsku” **wracają przy przeprowadzce na hosting albo otwarciu USA** (opisane w Załączniku A).

## 5. Testy i kryteria akceptacji (lite)

- Nowa osoba dostaje `data_region` i serwer z rejestru; istniejące 10 instancji bez zmian (`SELECT data_region, count(*) FROM instances GROUP BY 1` = wszystko eu-central, `SELECT id, data_region, status FROM servers` = jeden wiersz).
- Admin widzi region (kolumna, filtr, liczniki); rejestr w Zasobach pokazuje węzeł jak przed zmianą.
- AAPS niewidoczne i niedostępne (403 `feature_not_in_region` na każdej z 15 tras) dla osoby w regionie bez flagi (test z regionem testowym).
- Kraj US/CA: signup i checkout 409 `region_not_open`, formularz listy oczekujących zapisuje kraj; kraj PL, UA, brak kraju: bez zmian względem dziś.
- Inwentarz: test oblewa nową tabelę z `instance_id`/`subscription_id` spoza dokumentu.
- Nie wchodzi do kryteriów teraz: „provisioning na drugim serwerze testowym bez zmian w kodzie” (przeprowadzka na hosting).
- Uruchomienie: `cd backend && npm run typecheck && npm test` (embedded Postgres), `cd app && npx tsc -b --noEmit && npm run lint && npx vitest run`, e2e lokalnie, kontrakt `qa/contract/run.sh`.

## 6. Ryzyka

Migracja ma złożony klucz obcy i seed z `host_id` (sprawdzić dane przed wdrożeniem); kraj opcjonalny w API (stare klienty bez pola trafiają do eu-central, więc front wymusza wybór); bramka AAPS na 15 trasach (`AapsPage` woła `getAaps` dla wszystkich osób przez `Promise.all`, jeden 403 położyłby ekran); konflikty scalania w `checkout()`, `getInstanceView`, `schemas.ts`, `types.ts`, `locales/*.json` (sortowane), `consoleText.ts`, `customer.ts` (wspólny INSERT z jednostkami) i w e2e helperze `fillWizardToPayment`; istniejące testy z surowymi INSERT-ami instancji.

## 7. Odchylenia od zlecenia P14 (`PROMPTY-CLAUDE-CODE-v3.md`)

Zakres „lite” jest decyzją właściciela z handoffu i zawęża P14: bez przełączania na drugi serwer (kryterium „provisioning na drugim serwerze testowym”), bez domen `*.ns` i certyfikatu per region, bez kopii/metryk/logów per region, bez zgody i polityk per region, bez cen i podatku per region; zostaje model, kraj, flaga AAPS, widoczność w adminie i inwentarz. „Edytowany w /admin/resources” (P14.1) wraca przy przeprowadzce na hosting (teraz tylko odczyt). Dokumentacja `REGIONS.md` trafia do `backend/docs/` (katalogu `docs/` w korzeniu repo nie ma).


## Załącznik A: pełny plan zbiorczy sprzed zawężenia do „lite” (ODROCZONY)

Poniżej niezmieniony tekst planu pełnego zakresu (wielowęzłowy orkiestrator, agent węzła, domeny, dziennik zgód, otwarcie USA) wraz z aktualizacją po uzgodnieniach planistów. **Nie jest to zakres bieżący:** wraca przy przeprowadzce na hosting (kroki B, agent, domeny, migracja 039) i przy otwarciu USA (dziennik zgód, migracja 038, dokumenty prawne, ceny i podatek). Osiem decyzji z tej prezentacji przesuwa się odpowiednio na te momenty (patrz sekcja 4 nad załącznikiem).

Polaczenie trzech planow: `plan-region-model.md`, `plan-region-dataplane.md`, `plan-region-product.md`. Najpierw tekst przedstawiony wlascicielowi (8 decyzji), potem rozstrzygniecia, ktore wyslalem planistom po prezentacji (numeracja migracji, nazwy kolumn, dziennik zgod, kontrakt kraju konta). Rozstrzygniecia pozniejsze maja pierwszenstwo przed wczesniejszym tekstem.

**Plik prowadzony ręcznie w repo. Ostatnia sekcja („Aktualizacja po uzgodnieniach planistów”) zmienia i uzupełnia tekst przedstawiony Ci wcześniej (decyzje 1–3, kontrakt zgód, egzekwowanie `allows_central_ingest`, schemat 037–039, kolejność kroków) i ma pierwszeństwo.**

---

### Start zadania region (faza 1) (2026-10-05T07:58:49.325Z, wiadomosc team-leada do wlasciciela)

Zadanie „model regionu” ruszyło w osobnych agentach. Na razie w fazie 1: trzech agentów tylko czyta repo i planuje. Nic nie zmieniają, nie łączą się z NAS-em ani z produkcją.

Pracują równolegle, każdy nad swoim zakresem:
- **`plan-region-model`:** model danych (region na instancji i osobie, rejestr serwerów data plane z hostem, pojemnością i statusem), wybór regionu z kraju konta (w tym „region w przygotowaniu, dane trafią do UE” ze zgodą), wybór serwera z wolną pojemnością, migracja z rollbackiem.
- **`plan-region-dataplane`:**
  - jak control plane tworzy instancję na drugim, zdalnym serwerze „bez zmian w kodzie”: wołanie zdalnego Dockera czy agent na każdym serwerze (porówna oba i zarekomenduje);
  - domeny `{slug}.ns.glucarehub.com` z routingiem po rekordzie w bazie;
  - certyfikat wildcard per region i stare adresy;
  - zasada „dane nie opuszczają regionu” dla kopii, metryk i logów (z kopiami (P11) łączy się tylko punktem styku, bo nad nimi pracują inni agenci);
  - infrastrukturalna część `docs/REGIONS.md`.
- **`plan-region-product`:** reguły prawne per region (zgoda na dane o zdrowiu w us-east, osobne polityki, ceny z VAT i bez), flaga funkcji per region (AAPS tylko eu-central, po stronie UI i serwera), kolumna „region” z filtrem w Klientach i Zasobach, liczniki w Przeglądzie, front tworzenia osoby, teksty EN i PL oraz prawna część `docs/REGIONS.md`.

Zgodnie z Twoją regułą nr 1 po ich raportach zbiorę jeden plan z pytaniami i listą plików, a Ty odpowiesz „ok”. Implementacja pójdzie na osobnej gałęzi od `main` (`claude/region-*`, osobne worktree, bez pusha), z pełnymi testami. Gotowy produkt dostaniesz do „scal i wdróż”, tak jak przy kopiach zapasowych. Przy planowaniu mają trzymać się Twojego kierunku produktu: rynki od PL/CZ/SK/UA, angielski jako baza tekstów i komentarzy, nic nie wiązać z „qnap-test-1”.

Kopie zapasowe idą równolegle bez zmian: czterech agentów `plan-offsite` na gałęziach `claude/p11-gd-*`, najpierw hotfix H0. Hotfix trzeba wdrożyć najpóźniej w sobotę 10.10.

---

### Plan zbiorczy regionow przedstawiony wlascicielowi (2026-10-05T08:24:13.248Z, wiadomosc team-leada do wlasciciela)

Mam komplet trzech planów regionów (model, data plane, produkt i prawo) i połączyłem je w jeden. Niczego nie zmieniałem w repo.

**Co już jest w repo**
- Osoba to para subskrypcja + instancja, a `host_id` jest już na instancji. Pojemność i pętle orkiestratora są liczone per host.
- Brakuje regionu, rejestru serwerów, kraju konta, zapisu zgód, wyboru serwera i transportu do zdalnych serwerów.
- Wiele kodu zakłada jeden serwer. Najgroźniejsze: usuwanie osoby (`purge`) nie filtruje po hoście, więc przy drugim serwerze nie skasowałoby jej danych (ryzyko RODO). Zadanie z kolejki mógłby też wykonać orkiestrator nie tego serwera, co trzeba.

**Moje rozstrzygnięcia przy łączeniu planów**
- **Baza (migracja 037):** tabele `regions`, `region_countries` i `servers` (host, region, pojemność, status, transport), kolumny `instances.data_region` i `requested_region` oraz `accounts.country`. Istniejące 10 instancji dostaje `eu-central` i serwer qnap-test-1, bez przenoszenia i bez zmiany adresów.
- **Reguły w kodzie, nie w bazie:** prawo, flagi funkcji i ceny leżą w `region-rules.ts`. Wersje tekstów prawnych muszą jechać razem z frontem i przechodzić przegląd. Nowy region to wiersze w bazie plus wpis w kodzie, bez migracji schematu.
- **Jeden dziennik zgód:** `consent_records` (migracja 038) zamiast dwóch tabel z planów. Serwer sam egzekwuje zgody (dziś ufa klientowi).
- **Wybór serwera:** serwer wybierany atomowo w sadze z pojemnością per serwer. „10 miejsc w becie” zostaje globalne.
- **AAPS:** dostępne, gdy plan ∧ region danych ∧ region rynku na to pozwalają. Na wszystkich 15 trasach `/v1/me/aaps*` daje to 403 `feature_not_in_region`, a menu w ogóle nie pokazuje wiersza AAPS.
- **Zdalny serwer:** lekki agent węzła w trybie push (mTLS, bez roota i `docker.sock`, bez bazy i klucza szyfrującego na węźle). QNAP działa jak dziś dzięki lokalnemu fallbackowi.
- **Domeny:** nowy krok sagi tworzy rekord DNS `{slug}.ns.glucarehub.com` wskazujący serwer osoby (wildcard zostaje siatką bezpieczeństwa). TLS na węźle (Traefik, DNS-01), bez proxy Cloudflare dla hostów `ns.`, stare adresy zostają.
- **Dane w regionie:** logi nie opuszczają węzła, a kopie, metryki i cele kopii są per region. Kopii zapasowych (P11) dotyka tylko punkt styku, ich plików nie ruszam.
- **Migracje:** 037, 038, 039 (telemetria). i18n i jednostki dostaną numery od 040.

**Najważniejsze ostrzeżenie**
Pochodne dane zdrowotne osoby (glukoza, leczenie, alerty, dziennik, leki, ICE) leżą też w centralnym Postgresie w UE. Dlatego us-east nie może wystartować, dopóki nie powstanie regionalny magazyn danych (osobny projekt). Do tego czasu osoba z USA lub Kanady dostaje „region w przygotowaniu, dane trafią do UE” z wymaganą zgodą. Region ma też bramki `legalApproved` i `allows_central_ingest`.

**Kroki** (osobne gałęzie od `main`, każdy z testami, scalanie po kolei)
- **Faza A** (osoba dostaje region i serwer z rejestru, admin widzi region, AAPS niewidoczne w us-east):
  1. fundament (baza, reguły, rozstrzyganie kraj → region);
  2. orkiestrator wielowęzłowy (umieszczanie, filtry po hoście, naprawa `purge`);
  3. kraj, zgody i checkout;
  4. flagi AAPS oraz ceny i podatek per region;
  5. panel admina i front (kolumna, filtr, liczniki, formularz serwera, kreator, dokumenty per region, teksty EN/PL/DE).
- **Faza B** (provisioning na drugim serwerze testowym w eu-central bez zmian w kodzie):
  6. agent węzła;
  7. DNS i domeny;
  8. paczka węzła, telemetria i kopie per region;
  9. dokumentacja (`REGIONS.md`, `NODE-AGENT.md`; dokumentacja trafi do `backend/docs/`, bo katalogu `docs/` w korzeniu repo nie ma).

Nie robimy: infrastruktury us-east, przenoszenia istniejących instancji, regionalnego Postgresa ani treści prawnych.

**Ryzyka**
- Zmiany dotykają orkiestratora (kolejka, `purge`, sonda), więc regresję na jednym węźle łapią testy z dwoma węzłami.
- Migracja 037 ma złożony klucz obcy i trzeba sprawdzić `host_id` przed wdrożeniem.
- Agent to nowa powierzchnia bezpieczeństwa i wymaga przeglądu.
- Certyfikat wildcard z file providerem Traefika trzeba potwierdzić próbą.
- Cloudflare Free ma limit 200 rekordów DNS.

**Decyzje, moje rekomendacje do jednego „ok”**
1. Kraj konta wybierany przy rejestracji (z podpowiedzią z kraju połączenia), zmiana tylko przez admina. Brak kraju = eu-central bez zgody.
2. US i Kanada: us-east zostaje „w przygotowaniu”. Osoba dostaje pakiet prawny UE i zgodę „dane trafią do UE”, bez AAPS. Region nie wystartuje bez tekstów od prawnika i magazynu regionalnego.
3. Zgoda per osoba (przejściowa i zdrowotna us-east), a eu-central bez zmian (per konto).
4. Miejsca w becie globalne plus sufit per serwer.
5. Panel edytuje istniejące regiony i serwery, a nowy region dodaje SQL z `REGIONS.md` (rzadka operacja).
6. Podatek w us-east: bez Stripe Tax na starcie, ceny USD jako kwoty końcowe do decyzji księgowego. Waluty zostają EUR/PLN/USD (CZK/GBP/UAH to osobne zadanie).
7. Domeny: cutover P5 wygląda na niewykonany (w kopii bazy 0 instancji ma `canonical_host`). Przejść od razu na `*.ns.glucarehub.com`, hosty `ns.` bez proxy Cloudflare (widoczny IP węzła, brak płatnego ACM), a QNAP zostaje węzłem „legacy” z 10 instancjami. Nowe osoby trafiają tylko na serwery zewnętrzne.
8. Do fazy B potrzebny jest drugi serwer testowy: dostawca, lokalizacja i publiczny IP. Dalej: gdzie stanie control plane po wyprowadzce z QNAP-a (rekomendacja: VM w UE) i jak zapewnić certyfikat wildcard (rekomendacja: mała pomocnicza domena z tokenem DNS tylko do wyzwań, kilka euro rocznie).

Napisz „ok” albo zmień wybrane punkty, to uruchomię fazę A. Fazę B zaczynam dopiero, gdy będzie drugi serwer testowy. Plany i18n oraz jednostek przyjdą osobno, kiedy agenci skończą.

---

### Rozstrzygniecie team-leada do plan-region-model (2026-10-05T08:02:55.164Z)

Informacja koordynacyjna do Twojego planu: ruszyły dwa kolejne zadania właściciela, które korzystają z tego samego pola, więc proszę, żebyś w planie zaprojektował je jako wspólną zależność. Chodzi o KRAJ KONTA. Z niego wyprowadzane są: region danych (Twoje zadanie), DOMYŚLNA JEDNOSTKA glikemii osoby (zadanie jednostek: UK, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU → mmol/L; DE → pytanie; reszta → mg/dL) oraz domyślny locale (zadanie i18n). Opisz więc w planie wprost: (1) kształt pola (kod ISO 3166-1 alfa-2, nullable, na koncie czy na osobie; wartość z rejestracji, z adresu rozliczeniowego, z Accept-Language/IP jako podpowiedź? rekomendacja z uzasadnieniem), (2) co się dzieje przy braku wartości (domyślne zachowanie), (3) edycję (właściciel, admin) i wpływ zmiany na istniejące osoby (nie przenosimy istniejących instancji), (4) miejsce w API i DTO oraz migrację. Agenci `plan-units-backend`, `plan-units-front`, `plan-i18n-recipients` mają zakaz projektowania własnego pola kraju i opiszą tylko, czego potrzebują; ja uzgodnię kształty na etapie łączenia planów. Nic poza tym nie zmienia się w Twoim zakresie.

---

### Rozstrzygniecie team-leada do plan-region-model (2026-10-05T08:27:05.171Z)

Decyzja koordynacyjna: numery migracji przydzielam tak: 037 = regiony (Twoja, z `accounts.country`, `regions`, `region_countries`, `servers`, `instances.data_region`/`requested_region`), 038 = dziennik zgód (`consent_records`, plan region-product), 039 = telemetria węzłów (plan region-dataplane), 040 = jednostki osoby (`instances.glucose_units`, plan units), 041 = locale odbiorcy (plan i18n-recipients). Migracje są niezależne od siebie poza zależnością od kolumny kraju z 037; kolejność scalania: 037, 038, 039, potem 040 i 041. Nazwę kolumny miejsca danych ustalam jako `instances.data_region` (plan data plane: „region” w kodzie to już region chmury CGM i S3_REGION), a wskazówkę rynku jako `instances.requested_region`; w API/DTO pole zostaje `region` (= miejsce danych) i `requestedRegion`. Dziennik zgód jest JEDEN (`consent_records`, 038): Twoja tabela `region_consents` odpada, a zgoda „dane trafią do UE” to `kind = interim_eu_processing` w tym dzienniku. Reguły prawne, flagi funkcji i ceny trzymamy w kodzie (`region-rules.ts`), więc `regions.features` i `regions.legal` odpadają z Twojej migracji; w `regions` zostaje stan operacyjny (status, fallback, domyślny, strefa DNS, cel kopii bez sekretów, `allows_central_ingest`).

---

### Rozstrzygniecie team-leada do plan-region-product (2026-10-05T08:31:58.699Z)

Wymagania planu modelu regionu wobec dziennika zgód (038) i `region-rules.ts`: odpowiedz tylko, jeśli masz sprzeciw lub brakuje Ci danych (jedno zdanie), niczego więcej nie pisz.

Rozstrzygnięcia (moje, jako team-lead):
1. `region_consents` wypada z planu modelu. Zgoda „dane trafią do UE” to wpis w Twoim `consent_records` (038) z `kind = interim_eu_processing`. Kod błędu bez osobnego: zostaje 422 `consent_required` (z `kind` w szczegółach) i 409 `consent_version_stale`; model NIE wprowadza `region_consent_required`.
2. Plan modelu potrzebuje od Ciebie kontraktu: (a) funkcja zapisu zgody wywoływana w transakcji checkoutu (kind, para regionów, wersja tekstu, konto, instancja); (b) funkcja z `region-rules.ts`, która dla pary (dataRegion, requestedRegion) mówi, czy zgoda jest wymagana i w jakiej wersji; z niej model buduje blok `consent` w `GET /v1/regions/resolve` i walidację w checkout. Podaj dokładne sygnatury i nazwy w swoim planie.
3. Wymóg schematu 038: klucz obcy `consent_records.instance_id` → `instances` nie może blokować twardego kasowania instancji `requested`/`waitlisted` w `expireAbandonedCheckouts` (scheduler.ts:304). Wymagam `ON DELETE SET NULL` (kolumna nullable; dowód zgody zostaje przy koncie), nie CASCADE. Sprawdź też ścieżkę usuwania konta i opisz, co dzieje się z dziennikiem (retencja dowodu a wniosek o usunięcie to pytanie do prawnika: opisz, nie rozstrzygaj).
4. Pytanie do właściciela „zgoda per osoba czy per konto” jest teraz Twoje (właściciel dziennika zgód): musi być na Twojej liście pytań z rekomendacją.
5. Flagi i reguły zostają u Ciebie: `regions.features` i `regions.legal` wypadły z modelu, `PATCH /v1/admin/regions/{key}` przyjmuje tylko `status`, `fallbackRegion`, `countries`.

Informacyjnie, nazwy z migracji 037 (model): `instances.data_region` i `instances.requested_region` (obie NOT NULL DEFAULT 'eu-central'), DTO `region` (= miejsce danych) i `requestedRegion`, licznik `interim` (osoby z requested_region <> data_region), `accounts.country` (ISO-2 wielkie litery, nullable). Krok „region w checkout” wchodzi PO Twojej 038.

---

### Rozstrzygniecie team-leada do plan-region-dataplane (2026-10-05T08:32:03.336Z)

Nazwy z migracji 037 (plan modelu) i trzy zarezerwowane kolumny `regions`, które muszą się zgadzać z Twoim planem: odpowiedz tylko, jeśli masz sprzeciw lub inny kształt (jedno zdanie), niczego więcej nie pisz.

1. Nazwy: `servers.data_region` (NIE `servers.region`), `regions.key`, `region_countries.region_key`, `instances.data_region`, `instances.requested_region`; złożony FK `instances(host_id, data_region)` → `servers(id, data_region)`. W DTO: `region` (= miejsce danych) i `requestedRegion`. Popraw odwołania do `servers.region` w swoim planie.
2. 037 rezerwuje w `regions` trzy kolumny operacyjne, których kształt ustala Twój plan: `dns_zone text NULL`, `backup_target jsonb NOT NULL DEFAULT '{}'` (bez sekretów, walidacja jak `servers.meta`), `allows_central_ingest boolean NOT NULL DEFAULT false` (seed: eu-central true, us-east false). Potwierdź nazwy i typy albo podaj korektę. Model tylko je przechowuje; egzekwowanie `allows_central_ingest` (pętla glukozy, services/glucose.ts:302, przestaje zasilać centralny Postgres dla osób w regionie z false) opisz w swoim planie: kto, gdzie, kiedy (to zawężone pytanie 2 do właściciela).
3. Punkt zapalny: krok „admin: rejestr serwerów” (model, D) i Twoja migracja 039 (telemetria węzłów) oba zmieniają `adminServers` (admin-console.ts:559-628). Ustalenie: D scalany przed 039 albo oba razem, nie równolegle bez uzgodnienia.
4. Numery migracji (bez zmian): 037 regiony, 038 dziennik zgód (produkt), 039 telemetria węzłów (Ty), 040 jednostki, 041 locale.

---

### Rozstrzygniecie team-leada do plan-region-model (2026-10-05T08:32:09.357Z)

Korekta planu modelu regionu przyjęta; odpowiadać nie trzeba, chyba że masz sprzeciw (jedno zdanie).

Przyjęte: zakres 037 (regions, region_countries, servers, instances.data_region/requested_region, accounts.country, złożony FK), nazwy `data_region`/`requested_region`/`servers.data_region`/`region_countries.region_key`, `requested_region` zawsze ustawiane (NOT NULL DEFAULT 'eu-central'), DTO `region`/`requestedRegion`/`interim`, `regions.features` i `regions.legal` wypadają, PATCH admina tylko `status`/`fallbackRegion`/`countries`, zarezerwowane `dns_zone`/`backup_target`/`allows_central_ingest`.

Moje rozstrzygnięcia: (1) Kod błędu zgody: bez `region_consent_required`; używamy kodów dziennika zgód: 422 `consent_required` (kind `interim_eu_processing` w szczegółach) i 409 `consent_version_stale`. (2) Do planu produktu poszły Twoje trzy wymagania: funkcja zapisu zgody w transakcji checkoutu, funkcja reguły „czy zgoda wymagana i w jakiej wersji” z `region-rules.ts`, oraz FK `consent_records` → `instances` z `ON DELETE SET NULL` (nie CASCADE), bo `expireAbandonedCheckouts` kasuje instancje. (3) Planowi data plane przekazałem nazwy (`servers.data_region`) i zarezerwowane kolumny `regions` do potwierdzenia, plus punkt zapalny: D (admin) przed 039 albo razem, bo oba zmieniają `adminServers`. (4) Kolejność u Ciebie: A1 (037) → A2 (kraj konta; potrzebują go 040 i 041) → B i D niezależnie po A1 → C po 038 i B. (5) Pytanie 4 (zgoda per osoba/konto) przechodzi do produktu; pytanie 2 zawężone do „kto i kiedy egzekwuje `allows_central_ingest`”; 1, 3, 5 bez zmian. Plan jednostek (040) dopisuje `glucose_units` w INSERT instancji (customer.ts:230) po Twoim kroku C, `countryForCheckout` bierze z Twojego `account-country.ts`.

---

### Aktualizacja po uzgodnieniach planistów (5.10.2026, ok. 10:45)

Źródło: późniejsze wiadomości `plan-region-model.md`, `plan-region-product.md`, `plan-region-dataplane.md` oraz moje rozstrzygnięcia (`zbiorczy-dziennik-wiadomosci-team-leada.md`). **Osiem decyzji z prezentacji zostaje, z poniższymi zmianami.**

#### A. Zmiany w decyzjach do Twojego „ok”

1. **Decyzja 1 (kraj konta), doprecyzowana:** źródłem jest wyłącznie deklaracja użytkownika (jawne pole „Kraj” w kroku 1 kreatora i przy rejestracji, z podpowiedzią z `CF-IPCountry`/`Accept-Language` przez `GET /v1/country/hint`, bez zapisu; adres rozliczeniowy ze Stripe nie jest źródłem). **Właściciel ustawia kraj, gdy jest pusty, i może go poprawić do czasu pierwszej osoby; potem 409 `country_locked` i zmiana przez wsparcie** (`PUT /v1/admin/clients/{subscriptionId}/country`, w dowolnym momencie, z audytem). Stare konta (NULL) ustawiają kraj przy pierwszym nowym zamówieniu (`POST /v1/checkout` przyjmuje `country`). Zmiana kraju nie rusza istniejących osób ani ich języka, strefy i jednostki. Wymaga zmiany `privacy_p2` i zdania w openapi „kraj nie jest zapisywany”. To zastępuje „zmiana tylko przez admina” z prezentacji.
2. **Decyzja 2 (us-east „w przygotowaniu”)** zostaje; egzekwowanie `allows_central_ingest` ma właściciela (krok **I1** planu data plane, działa od następnego ticku bez restartu): (a) filtr SQL w trzech miejscach zasilających centralny Postgres z węzła (`glucose.ts:302` `pollGlucose`, `ns-sync.ts:140/177/224` `syncJournal`) po `instances.data_region` (nie `requested_region`, więc osoba z `requested_region = us-east` trzymana w eu-central za zgodą dalej jest obsługiwana); (b) druga linia: `NodeDirectory` dla regionu z `false` zwraca czytnik NS rzucający `CentralIngestDisabled` bez wywołania sieci (fail closed); (c) trasy admina rejestru odrzucają 409 ustawienie `regions.status = 'active'` albo `servers.accepts_new = true` przy `false`, a `pickServer` pomija takie regiony; wspólny helper `src/nodes/guards.ts`. Test: przy `false` zero wywołań czytnika i zero zapisów do `glucose_*` i `ns_*`.
3. **Decyzja 3 (zgoda per osoba czy per konto)** jest teraz pytaniem planu produktu z rekomendacją: **per osoba w us-east** (eu-central bez zmian, per konto), ostatnie słowo prawnika.
4. **Nowa decyzja 9 (z planu produktu):** czy region/rynek może startować z dokumentami prawnymi tylko po angielsku (CZ, SK, UA bez tłumaczenia)? Kod robi fallback do EN z adnotacją, ale to decyzja prawna. Rek.: nie bez zgody prawnika.
5. Bez zmian: decyzje 4–8 (miejsca w becie globalne + sufit per serwer; panel edytuje istniejące regiony i serwery, nowy region przez SQL z `REGIONS.md`; bez Stripe Tax na starcie, ceny USD jako kwoty końcowe, waluty EUR/PLN/USD, CZK/GBP/UAH osobnym zadaniem; domeny od razu `*.ns.glucarehub.com`, hosty `ns.` bez proxy Cloudflare, QNAP jako węzeł „legacy” z `accepts_new = false`; drugi serwer testowy do fazy B, lokalizacja control plane po QNAP, sekret DNS-01 z pomocniczą domeną).

#### B. Schemat (numery i nazwy ostateczne)

- **037 (model):** tabele `regions` (`key`, `name`, `status` active|preparing, `fallback_region`, `is_default`, `dns_zone` NULL, `backup_target` jsonb `{kind: gdrive|s3|disk, location, path}` bez sekretów, `allows_central_ingest` NOT NULL DEFAULT false; seed: eu-central true, us-east false), `region_countries` (`region_key`), `servers` (z `data_region`); kolumny `instances.data_region` i `instances.requested_region` (obie NOT NULL DEFAULT `'eu-central'`, backfill obu), `accounts.country` (ISO-2 wielkie litery, nullable); złożony klucz obcy `instances(host_id, data_region)` → `servers(id, data_region)`. `regions.features` i `regions.legal` wypadły (reguły, flagi i ceny w `region-rules.ts`).
- **038 (produkt): dziennik zgód `consent_records`:** `instance_id uuid REFERENCES instances(id) ON DELETE SET NULL` (nullable; `expireAbandonedCheckouts` kasuje instancje twardo) plus `scope` (`account` | `person`), kolumny pary `data_region`, `requested_region` i `region` (zestaw reguł, który zdefiniował tekst), `account_id` bez kaskady; bez `subscription_id` i `meta`; UNIQUE (`account_id`, `region`, `kind`, `version`) dla `scope = account` oraz (`instance_id`, `kind`, `version`) dla `scope = person`.
- **039 (data plane):** telemetria węzłów; jeśli 037 nie ma pól łączności i zdrowia serwera jako kolumn, dodaje je jako nullable (`transport`, `agent_url`, `agent_cert_sha256`, `public_hostname`, `dns_mode`, `profile`, `agent_version`, `protocol`, `last_seen_at`, `unreachable_since`, `last_status`) plus CHECK dla `transport = agent`.
- 040 jednostki i 041 locale: patrz `zbiorczy-jednostki.md` i `zbiorczy-i18n.md`.

#### C. Kontrakt zgód (nowe pliki, EN)

- `backend/src/domain/region-rules.ts` (czyste): `RegionPair { dataRegion, requestedRegion }`, `ConsentKind` (`terms`, `privacy`, `health_data`, `medical_disclaimer`, `interim_eu_processing`, `marketing`), `ConsentScope`, `ConsentRuleDto`; funkcje `legalRegionOf`, `consentsFor(pair)` (blok `consent` w `GET /v1/regions/resolve`), `consentFor(pair, kind)`, `featureEnabled(pair, key)`, `isRegionReady(code)`.
- `backend/src/services/consents.ts`: `checkConsents(db, {accountId, pair, phase, accepted, legacy?})` (tylko odczyt, przed jakimkolwiek zapisem; 422 `consent_required` `{region, missing:[{kind, version}]}`, 409 `consent_version_stale` `{kind, expected}`), `recordConsent(tx, …)` (idempotentny, w transakcji tworzącej instancję), `listConsents(db, accountId)`. Zgodę poziomu konta spełnia każda wersja już zapisana dla tego regionu (podbicie wersji nie wymusza ponownej zgody), zgoda poziomu osoby musi przyjść w bieżącej wersji. Aktywacja regionu: `assertRegionReady(code)` → 409 `region_not_ready`.
- **Usuwanie konta i dziennik zgód (do prawnika, kod nie rozstrzyga):** jedyne twarde `DELETE FROM instances` to `expireAbandonedCheckouts` (`scheduler.ts:304`) i test `ice.test.ts:510`, więc `SET NULL` wystarcza; `eraseAccount` anonimizuje konto, ale go nie kasuje, a wiersze dziennika zostają przy zanonimizowanym koncie (bez e-maila, IP i treści zdrowotnych). Zachować jako dowód (jak `payments`) czy skasować (jak dziś `consents`)? Przełączenie to jedna linia `DELETE FROM consent_records WHERE account_id = $1` plus test.

#### D. Kolejność kroków i punkty zapalne

- Model (A1 = 037, A2 = kraj konta: `normalizeCountry`, `accounts.country`, `PUT /v1/me/country`, `GET /v1/country/hint`, signup; B = orchestrator wielowęzłowy; D = rejestr serwerów w panelu admina; C = region w checkout i zgoda): A1 → A2 → (B ‖ D po A1) → C po 038 i B. Produkt: P1 reguły → 038 (dziennik zgód, bez dotykania `signup()` i `checkout()`) → krok „region w checkout” z modelu → P3 (flagi, AAPS) → P4 (waluta, podatek) → P5/P6 (front kreatora, legal, admin) → P7 (dokumentacja). Data plane: I1 (ochrona zasilania centralnego), I5 (039, scalany po D, bo oba zmieniają `adminServers`, `admin-console.ts:559-628`).
- Zależności z innymi zadaniami: `accounts.country` (A2) potrzebują jednostki (UB5, UF5) i i18n (IB2: podpowiedź przy rejestracji); jeden `countryForCheckout` w `checkout()` współdzielą region i jednostki; ten sam INSERT (`customer.ts:230`) i UPDATE (`:215`) dostają kolumny regionu i jednostki (kto scala drugi, robi rebase); helper e2e `fillWizardToPayment` zmieniają region-product i jednostki. Kolejność globalna: `zbiorczy-i18n.md`, sekcja 6.

#### E. Odchylenia od zlecenia P14 (`PROMPTY-CLAUDE-CODE-v3.md`)

Przy sprzeczności planu z promptem obowiązuje prompt, dopóki właściciel nie zdecyduje. Świadome odchylenia i dopowiedzenia: (1) P14.2 zakłada, że osoba z USA/Kanady dostaje komunikat „region w przygotowaniu, dane trafią do UE” ze zgodą; audyt dodał ograniczenie, którego zlecenie nie opisuje: **pochodne dane zdrowotne (glukoza, leczenie, alarmy, dziennik, leki, ICE) leżą też w centralnym Postgresie w UE**, więc us-east nie może wystartować, dopóki nie powstanie regionalny magazyn danych (osobny projekt); stąd bramki `legalApproved` i `allows_central_ingest` (decyzja 2); (2) kryterium „provisioning na drugim serwerze testowym w eu-central bez zmian w kodzie” wymaga **drugiego serwera testowego** (decyzja 8), do tego czasu faza B nie startuje; (3) P14.3 mówi o wildcard cert per region: plan wybiera certyfikat na węźle (DNS-01) i pomocniczą domenę z tokenem tylko do wyzwań (decyzja 8); (4) „edytowany w /admin/resources”: panel edytuje serwery i istniejące regiony, nowy region przez SQL z `REGIONS.md` (decyzja 5); (5) dokumentacja `REGIONS.md` trafia do `backend/docs/` (katalogu `docs/` w korzeniu repo nie ma).
