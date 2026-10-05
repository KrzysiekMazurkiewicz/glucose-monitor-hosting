# plan-region-product: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 8

---

## [1/8] 2026-10-05T08:21:33.100Z | plan-region-product 1/5: stan repo i luki

plan-region-product, część 1/5: stan repo i luki w moim zakresie (faza 1, tylko odczyt wt-deploy 6dc6de3, nic nie zmieniałem).

Wnioski na start: (a) w repo nie ma regionu, kraju konta ani dziennika zgód; (b) AAPS jest dziś bramkowane planem tylko przy tworzeniu builda, a nie na 15 trasach /v1/me/aaps*; (c) reguły prawne proponuję jako typowany moduł w kodzie, nie w bazie.

1. Co jest w repo i czego brakuje
- Kraj i region: `accounts` ma `locale`, `timezone`, `consents jsonb`, kraju brak. Kraj to tylko podpowiedź z `CF-IPCountry` (backend/src/services/plans.ts `suggestCurrency`; openapi.yaml: "kraj nie jest zapisywany"). Adres do faktury zbiera Stripe tylko przy karcie (stripe-provider.ts: `tax_id_collection`, `customer_update`), bez kopii u nas. `AdminCustomerDto.country` to kolumna MOCK-ONLY (http.ts daje null). Jedyny ślad wielu serwerów: `instances.host_id`.
- Zgody w kreatorze /order (StepAccount.tsx): 4 pola (terms, health, adult, marketing), ale do `POST /v1/signup` idzie `{terms, privacy, healthData, termsVersion}` (buildCheckout.ts). `adult` (to jest zastrzeżenie "to nie wyrób medyczny") i `marketing` istnieją tylko w UI (draft w sessionStorage), nie trafiają do API ani do bazy. `termsVersion` to stała frontu (`config.termsVersion` = '2026-09-draft-1'); serwer przyjmuje dowolny napis ≤32 znaków i kopiuje go do `accounts.consents` z `acceptedAt` (auth.ts `createAccount`). Zgoda jest jedna na konto, bez regionu; osoba dodana później (/order/1?new=1) pomija krok 2, więc nie dostaje żadnej. Wzorzec dowodu już istnieje przy AAPS: `aaps_builds.consent_version` + `consent_at` (`CONSENT_VERSION` '2026-10').
- Dokumenty: /terms i /privacy (LegalPage.tsx, klucze `terms_*`/`privacy_*`, baner "szkic do weryfikacji przez prawnika") to jeden tekst dla wszystkich i zakłada UE: "Servers in the EU", "GDPR Art. 9" (też `c_health`, `disc_body`, `ftr_gdpr`, `trust_eu`, `l2_tr1_*`, `faq_a7`, `act_delete_d`, `m_foot`, `privacy_p3`/`p5`).
- Zastrzeżenie "to nie wyrób medyczny": globalna stopka (Footer.tsx, `disc_body`) na każdej stronie w Layout, także /dashboard/*; własne stopki na publicznych /s, /v, /i (shareText, schoolText, iceText), krok 3 kreatora, AlertsPage, AAPS (`dangerP` o braku CE). `disc_body` miesza zastrzeżenie z "processed under GDPR"; stopka karty ICE mówi "call 112" (w USA i Kanadzie 911).
- Cena i podatek: `plan_prices(plan_id, interval, currency, price_minor, stripe_price_id)`; waluty EUR/PLN/USD zaszyte w 3 zod enum (schemas.ts), w CHECK (018_plan_catalog.sql), w `Currency` (types.ts), Cenniku, Grants (PLN) i MRR (EUR). VAT to wyłącznie tekst `pricing_foot`; Checkout dostaje `price_data` bez `tax_behavior` i `automatic_tax`, więc cena = kwota do zapłaty. Seed ma płatne komórki tylko EUR i PLN (USD bez ceny).
- AAPS w UI: wiersz `aaps` w `NAV_GROUPS` (AccountNav.tsx), trasa dashboard/aaps pod `ScreenGate` i skrót /aaps (router.tsx), AapsPage.tsx (woła `getAaps` dla WSZYSTKICH osób przez Promise.all, więc jeden 403 położyłby ekran), klucz planu `aaps_build` (tabela `features`, Plus, wiersz w PlanCards i porównaniu, `KNOWN_FEATURES`), admin: Builds, okno budowania, PlanEditor. "Integracje" to podgląd "wkrótce" bez AAPS; pozostałe wzmianki AAPS (źródło danych, pętla) zostają.
- AAPS w API: 15 tras `/v1/me/aaps*` (routes/aaps.ts), publiczny `/v1/aaps/downloads/:token`, trasy admina. Jedyna kontrola planu: `assertEntitled(...,'aaps_build')` w `createBuild` (service.ts:304); stan, listy, klucze i pliki nie sprawdzają ani planu, ani regionu. `person()` (service.ts:53) to wejście tylko 6 funkcji, reszta czyta po `account_id`. Wzorzec uprawnień: `subscription_entitlements`, `assertScreenEntitled` → 403 `screen_not_entitled`, front `useEntitlements`/`screenAllowed`; dla regionu zły, bo pokazuje szary wiersz "ulepsz plan".
- Admin: Clients.tsx (wiersz = osoba/subskrypcja, filtry po stronie klienta na ≤200 wierszach, CSV), Resources.tsx (karty `AdminNodeDto` bez regionu i ID, tabela instancji z `hostId`), Overview.tsx (KPI, "Serwery teraz", pojemność globalna), dane w `ConsoleData` (shared.tsx), teksty w `consoleText.ts` (typ z pl, en/de po nim), testy AdminConsole.test.tsx i Admin.test.tsx (makeApi + seedAdmin + renderApp), mock w api/mock/adminConsole.ts (węzły ns-1, ns-2).
- i18n: `i18n/locales/{en,pl,de}.json`, klucze płaskie; `locales.test.ts` wymusza te same klucze we WSZYSTKICH TRZECH językach (de też) i sortowanie alfabetyczne; obok `*Text.ts` per ekran. Nowy `ProblemCode` wymaga `problem_<kod>` w 3 językach.
- Inne założenia "jeden X" (poza regionem; opiszę w REGIONS.md, nie naprawiam): jednostka (domyślnie mg/dL w `defaultDraft` i zod, choć jednostka jest już per osoba w `instances.settings`), strefa (`Europe/Warsaw` jako zapas w ponad 10 miejscach backendu i w `buildWindow.ts`), język (UI en/pl/de; rynki CZ/SK/UA bez języka), wersja regulaminu zaszyta we froncie.
- Częściowo zrobione: uprawnienia per subskrypcja, dowód wersji zgody przy AAPS, tryb demo (mock + scenariusze MockMenu), `instances.host_id`. Brakuje: kraju konta, regionu, dziennika zgód, reguł per region, flag regionalnych, kolumn/filtrów/liczników regionu w adminie.

---

## [2/8] 2026-10-05T08:21:33.100Z | plan-region-product 2/5: reguły, flagi, zgody

plan-region-product, część 2/5: decyzje projektowe (reguły prawne, flagi funkcji, zgody).

2. Propozycja
- Reguły prawne jako dane w kodzie, nie w bazie i nie jako if-y. Nowy backend/src/domain/region-rules.ts (angielski): stała `REGION_RULES` po kodzie regionu, kształt `RegionRules = { region, legalApproved, legal:{terms:{version,effectiveFrom}, privacy:{...}}, consents:ConsentRule[], pricing:{taxDisplay:'tax_included'|'tax_excluded', currencies, defaultCurrency, stripe:{taxBehavior?, automaticTax}}, features:Record<GatedFeature,boolean>, interim?:{legalPack:'placed'|'requested', extraConsents}, emergencyNumber? }` oraz `ConsentRule = { kind, required, scope:'account'|'person', separate, version, doc? }` (`separate:false` = ten sam wiersz co regulamin, np. privacy). `ConsentKind`: terms, privacy, health_data, medical_disclaimer, interim_eu_processing, marketing (opcjonalna). Same czyste funkcje: `rulesFor(code)` (nieznany region = błąd, żadnych domyślnych), `legalRegionOf(placement)`, `requiredConsents(rules, scope)`, `featureEnabled(placement, key)`, `assertRegionReady(code)`. Rejestr w bazie (od M) trzyma tylko stan operacyjny (istnieje, status, serwery). Odrzucone: reguły w JSONB w bazie (migracja i seed, zmiana prawa z panelu bez przeglądu, wersje tekstów muszą jechać razem z frontem) oraz `if (region === 'us-east')` w kodzie.
- Bramka otwarcia: us-east dostaje `legalApproved:false`, a trasa admina aktywująca region woła `assertRegionReady` (409 `region_not_ready`), więc region bez tekstów od prawnika nie wyjdzie z "w przygotowaniu".
- Dwa regiony osoby: MIEJSCE DANYCH (`instances.region`, od M) i RYNEK (kraj konta po mapowaniu M, zapisany przy tworzeniu osoby jako `instances.requested_region`; NULL = miejsce danych). Zgody i dokumenty idą z miejsca danych (w stanie przejściowym pakiet UE + zgoda `interim_eu_processing`, przełącznik `interim.legalPack`), ceny, waluty, podatek i drugi człon flagi z rynku. To jest pytanie 1.
- Flagi funkcji: rejestr `GATED_FEATURES = ['aaps_build']` w kodzie; nowa flaga = nowy klucz + jawna wartość w KAŻDYM regionie (test to wymusza), zero migracji; brak wpisu = wyłączone (fail closed). Dostęp = uprawnienie z planu AND flaga miejsca danych AND flaga rynku, więc osoba z USA tymczasowo w eu-central też nie dostaje AAPS. Odrzucone: klucze w `subscription_entitlements` (UI pokazałby "ulepsz plan", zmiana regionu = przepisywanie wierszy) oraz przełącznik w bazie (decyzja prawna bez przeglądu; można dodać później jako nadpisanie bez migracji, jeśli M da `regions.settings jsonb`).
- AAPS na serwerze: services/region-features.ts `assertRegionFeature` → 403 `feature_not_in_region` {feature, region}. Wpinam jako preHandler całej grupy `/v1/me/aaps*` (z `subscriptionId` w query/body: ta osoba; bez niego wystarczy jedna osoba konta w regionie z flagą) plus obrona w `person()`. Test iteruje `app.routeTable` i sprawdza KAŻDĄ trasę `/v1/me/aaps*` dla osoby w us-east. Publiczny token pobierania zostaje (tokeny mają tylko buildy z UE). `GET /v1/plans?region=` zdejmuje `aaps_build` z `features` i waluty spoza regionu (odwiedzający z USA nie widzi obietnicy, której nie dostanie).
- AAPS we froncie: `InstanceDto.regionFeatures` liczy serwer (pole opcjonalne; brak = dozwolone, stary backend); `useEntitlements.screen('aaps')` zwraca `hiddenByRegion`; AccountNav w ogóle NIE renderuje wiersza (nie szary, bez plakietki planu); `ScreenGate` i skrót /aaps pokazują `RegionUnavailable` bez przycisku ulepszenia; AapsPage filtruje osoby przed `getAaps` i nie pokazuje ich w PersonPicker.
- Zgoda jako dziennik, nie JSON: tabela `consent_records` (kolumny w sekcji 4), zapis w tej samej transakcji co konto lub osoba. Dowód: konto, osoba (NULL = poziom konta), region reguł, kind, version, locale pokazanego tekstu, czas, źródło (`signup|checkout|admin|backfill|legacy_client`), `meta` ({placed}). Bez IP i UA (jak dziś). `accounts.consents` zostaje; backfill do dziennika. Opublikowana wersja dokumentu jest niezmienna (zmiana = nowa wersja `YYYY-MM[-n]`; opcjonalny test blokady hashy plików).
- Egzekwowanie na serwerze (dziś serwer ufa klientowi): signup zapisuje zgody poziomu konta; checkout (nowa osoba, także konto z pominiętym krokiem 2) wymaga zgód 'person' i brakujących kont: 422 `consent_required` {region, missing:[{kind,version}]}, 409 `consent_version_stale` {kind, expected} (front odświeża reguły i pyta ponownie). Ciało tylko additive: `country` i `consents.accepted:[{kind,version}]`; stary kształt (`termsVersion` + 3×true) działa dla eu-central jako `legacy_client`, więc qa/contract (288 przypadków) i e2e nie pękają. Zakres `health_data`: eu-central 'account' (bez zmian), us-east 'person' (pytanie 2). `marketing` dziś jest zbierany i gubiony; po zmianie zapisywany jako zgoda opcjonalna.

---

## [3/8] 2026-10-05T08:21:33.100Z | plan-region-product 3/5: cena, front, admin, teksty, styki

plan-region-product, część 3/5: cena i podatek, kreator, admin, teksty oraz kształty potrzebne od M i D.

- Cena i podatek: bez wymiaru regionu w `plan_prices` (odrzucone: `region` w kluczu głównym = migracja + przebudowa macierzy Cennika + `lookup_key` Stripe, a USD i tak rozdziela komórki). Region rynku mówi tylko, które waluty sprzedaje (`currencies`: eu-central EUR/PLN/USD jak dziś, us-east tylko USD; BLIK/P24/SEPA odpadają same przez `METHOD_CURRENCY_RESTRICTIONS`) i jak czytać kwotę (`taxDisplay`). Walidacja w checkout i upgrade: 422 `currency_not_available_in_region`. Stripe: `CheckoutRequest.tax?: {behavior, automatic}` → `price_data.tax_behavior` i `automatic_tax` (ports.ts, stripe-provider.ts, fake-payments.ts); eu-central bez zmian (undefined/false = dzisiejsze zachowanie), us-east `exclusive` i `automatic_tax:false` do decyzji księgowego (Stripe Tax wymaga rejestracji; stawek nie wymyślam, kod ich nie liczy). Komórki USD trzeba dodać w Cenniku. Front: `tax_note_*` w Summary i StepPayment oraz zamiast sztywnego `pricing_foot`.
- Kreator: pole "Kraj" w kroku 1 obok waluty (ceny, AAPS i podatek w kroku 1 zależą od kraju; krok 2 odrzucony), domyślnie z podpowiedzi `suggestedCountry` w `GET /v1/plans`; konto z krajem (z `GET /v1/me`) pola nie widzi, stare konto bez kraju dostaje je w kroku 3. Po wyborze kraju `GET /v1/regions/resolve?country=XX` (M: `{requested, placed, interim}` + moje `rules`) zasila: `ConsentFields` zamiast 4 sztywnych checkboxów (zachowuję id `c-terms/c-health/c-adult/c-marketing` i nazwy dostępne, więc istniejące testy i e2e działają; dla konta zalogowanego brakujące zgody w StepNightscout), `RegionNotice` ("region w przygotowaniu, dane trafią do UE" + wymagana zgoda `interim_eu_processing`, blokuje dalej jak `e_terms`), linię "Dane przechowujemy: UE" (Summary, StepNightscout, Dashboard), zawężenie walut. Klient NIE wybiera regionu (wynika z kraju; zmienia admin), bo pakiet prawny idzie za regionem. Draft w sessionStorage zostaje (nowe pola `country`, `consents.interim`); wersje z reguł serwera, `config.termsVersion` tylko zapas trybu mock.
- Dokumenty: /terms i /privacy bez zmian (= eu-central, dotychczasowe klucze i testy), nowe /terms/:region i /privacy/:region ładują moduł features/legal/docs/<region>/<doc>.<lang>.ts (`{version, effectiveFrom, sections[]}`, lazy `import()`, bez parsera markdown, czyli bez nowej zależności), fallback do EN z adnotacją, nagłówek "wersja X od Y". Test backendu (czyta app/src jak `no-staging-domain.test.ts`) pilnuje, że dla każdej (region, dokument, wersja) z reguł istnieje plik. Zastrzeżenie: jedno uniwersalne `disc_body` bez GDPR we wszystkich stopkach, zdanie o podstawie prawnej w kluczu `reg_privacy_line_<region>`.
- Admin: kolumna "Region" w Clients (Pill, `data-testid=client-region-<sub>`) i w tabeli instancji Resources; filtr: drugi rząd chipsów (wszystkie / region + licznik) w URL `?region=` (linki z Przeglądu), CSV z kolumną, filtr po stronie klienta jak status. Resources: karty węzłów grupowane po regionie (status, flagi, pojemność) i formularz serwera (Dialog: nazwa, region, host, pojemność, status; tylko owner, 403 = tryb tylko do odczytu jak w LimitsCard) wołający trasy rejestru M. Przegląd: karta "Regiony" (`admin-regions`): osoby (działa/razem), klienci (unikalne konta), serwery, miejsca (`capacityByRegion` albo z węzłów), region "w przygotowaniu" = 0 z etykietą. ClientDrawer: region osoby (+ "rynek: us-east", gdy inny), zmiana regionu konta dla NOWYCH osób (owner), sekcja "Zgody" z `AdminClientDto.consents`. Liczenie w czystym console/regionModel.ts; `ConsoleData.regions`.
- Teksty (EN baza, PL tłumaczenie, DE bo wymusza test; dokumenty prawne po DE od prawnika, bez DE pokazuję EN): `reg_name_<kod>`, `reg_prep_*`, `reg_country_*`, `reg_unavailable_*`, `cons_<kind>_<region>` (eu-central = dotychczasowe `c_*` przeniesione 1:1; us-east = szkic z `legal_draft`, treść od prawnika), `tax_note_tax_included|tax_note_tax_excluded`, `problem_consent_required|consent_version_stale|feature_not_in_region|currency_not_available_in_region|region_not_ready`; admin w consoleText.ts (`col.region`, `filters.regionAll`, `regionStatus.*`, `regionsH`). Klucze JSON dodawać skryptem sortującym.
- Od M potrzebuję: `RegionCode` (zwykły string po drucie), `RegionStatus` 'active'|'preparing'|'disabled', `PlacementDto {requested, placed, interim}`, `GET /v1/regions` (publiczny, cache 60 s) i `GET /v1/regions/resolve?country=XX` (trasę buduje M, do pozycji dokładam `rules: RegionRulesDto`), `accounts.country` (ISO 3166-1 alfa-2, NULL dla starych) i `MeDto.country`, `instances.region` + `instances.requested_region`, `InstanceDto.region`, `AdminAccountWire.region` → `AdminCustomerDto.region`, `AdminInstanceDto.region`, `AdminClientDto.people[].region` + `region` konta, resolver wołany w signup i checkout (checkout przyjmuje `country` dla konta bez kraju), trasa aktywacji regionu woła mój `assertRegionReady`. Od D: `AdminNodeDto {id, name, region, status, capacity:{total,taken}}` i `AdminInstancesDto.capacityByRegion`. Ode mnie dla nich: `rulesFor`, `RegionRulesDto`, klucze `reg_name_*`. "Dane nie opuszczają regionu", kopie, metryki i logi: nie dotykam.

---

## [4/8] 2026-10-05T08:21:33.100Z | plan-region-product 4/5: pliki, migracja, testy, REGIONS.md

plan-region-product, część 4/5: pliki, schemat, testy i treść części prawno-produktowej REGIONS.md.

3. Pliki (N = nowy; kod i komentarze w nowych plikach po angielsku). Nowych zależności: brak (parser markdown odrzucony, nazwy krajów z `Intl.DisplayNames`).
Backend
- N backend/src/domain/region-rules.ts: reguły per region, rejestr flag, funkcje czyste.
- N backend/src/services/consents.ts: dziennik zgód, brakujące zgody, 422/409.
- N backend/src/services/region-features.ts: `assertRegionFeature`, `regionFeatures` osoby.
- N backend/migrations/038_consent_records.sql: dziennik zgód.
- api/schemas.ts (`country`, `consents.accepted`, `plansQuery.region`); api/routes/auth.ts i services/auth.ts (zgody w transakcji z kontem).
- services/customer.ts: checkout (zgody, waluta, tax), upgrade (waluta), `getInstanceView` (`regionFeatures`); services/plans.ts: `publicPlanItems` filtruje funkcje i waluty wg regionu.
- ports.ts, infra/stripe-provider.ts, fakes/fake-payments.ts: `CheckoutRequest.tax`.
- services/aaps/service.ts i api/routes/aaps.ts: bramka regionu (podkontekst z preHandlerem).
- services/retention.ts: `eraseAccount` kasuje dziennik; services/admin.ts i admin-console.ts: region i zgody w DTO (region robi M); services/ice.ts: `emergencyNumber` (opcjonalnie).
- openapi.yaml (trasy, pola, kody), docs/schema.sql (`npm run schema:dump`), backend/docs/REGIONS.md (część B).
Front
- N features/regions/{useRegions.ts, ConsentFields.tsx, RegionNotice.tsx}; N features/entitlements/{regionAccess.ts, RegionUnavailable.tsx}; N features/legal/docs/* (loader + moduły, treść od prawnika); N lib/countries.ts; N features/admin/console/{regionModel.ts, RegionPill.tsx, ServerDialog.tsx}.
- api/{types,ports,http}.ts; api/mock/{mockApi,seed,bootstrap,adminConsole}.ts + scenariusze `region-us` i `region-us-prep` (MockMenu, klucze `mk_*`).
- wizard/{WizardContext,validate,buildCheckout,common}, steps/{StepPlan,StepAccount,StepNightscout,StepPayment}; plans/{usePlans,PlanCards}; pricing/PricingSection; entitlements/{useEntitlements,access,ScreenGate}; dashboard/{AccountNav,Dashboard}; account/live/AapsPage.tsx; legal/LegalPage.tsx; router.tsx; components/layout/Footer.tsx; i18n/locales/*.json; config.ts (zapas wersji).
- admin/{AdminPage,consoleText}, admin/console/{Clients,Resources,Overview,ClientDrawer,shared}; api/{ADMIN-API,CONTRACT,AAPS-API}.md, e2e/{wizard,a11y}.spec.ts, qa/contract/areas.

4. Schemat. Ostatnia migracja w wt-deploy to 036 (brak 034; w żadnej lokalnej ani zdalnej gałęzi nie ma 037+; `migrations-naming.test.ts` wymaga unikalnego prefiksu). Zakładam M = 037 (regions, `instances.region`/`requested_region`, `accounts.country`), P = 038. `038_consent_records.sql`: tabela `consent_records` (id bigserial, account_id → accounts, subscription_id NULL → subscriptions, region text, kind text, version text, locale text, source text z CHECK, meta jsonb, accepted_at, withdrawn_at NULL, created_at), dwa częściowe UNIQUE (poziom konta: subscription_id IS NULL; poziom osoby), żeby ponowny checkout nie dublował, indeks po account_id, backfill z `accounts.consents` (terms, privacy, health_data; region 'eu-central', source 'backfill', czas z `acceptedAt` albo `created_at`) oraz `-- down: DROP TABLE IF EXISTS consent_records;` (konwencja repo jak w 028/036). Rollback bez utraty danych: w istniejących tabelach nic nie jest zmieniane ani usuwane (`accounts.consents` zostaje źródłem), przepadają tylko zgody zapisane już po wdrożeniu. Reguły, flagi, ceny i podatek: zero migracji (kod). `region` w dzienniku to text bez FK (historia przeżyje wycofanie regionu). Istniejące konta i instancje: 'eu-central', kraj NULL, bez przenoszenia.

5. Testy (backend: `cd backend && npm run typecheck && npm test`, embedded-postgres; front: `cd app && npx tsc -b --noEmit && npm run lint && npx vitest run`; e2e `npm run e2e`; kontrakt `qa/contract/run.sh`)
- backend/test/unit/region-rules.test.ts: każdy region ma wszystkie `GATED_FEATURES`, wersje i `doc` zgód; `health_data` i `medical_disclaimer` wymagane wszędzie; us-east nie przechodzi `assertRegionReady`; fail closed dla nieznanego regionu i flagi; AND rynku i miejsca danych; `legalRegionOf`; pliki dokumentów istnieją dla każdej (region, doc, wersja).
- backend/test/integration/region-consents.test.ts (signup w nowym i starym kształcie → wiersze dziennika; brak zgody 422; stara wersja 409; zgoda 'person' dla us-east; interim; brak duplikatów; backfill; erase czyści dziennik), region-aaps.test.ts (403 `feature_not_in_region` na każdej trasie `/v1/me/aaps*` dla osoby w us-east, także z rynkiem us-east w eu-central, konto z dwiema osobami, eu-central bez zmian, `regionFeatures`, `GET /v1/plans?region=`), region-pricing.test.ts (waluta spoza regionu 422, `tax_behavior`/`automatic_tax` w żądaniu do Stripe; eu-central bez nowych pól); dopiski w schema.test.ts, data-retention.test.ts, openapi-errors.test.ts, stripe-checkout-params.test.ts.
- front: entitlements/regionAccess.test.ts, dashboard/regionMenu.test.tsx (AccountNav bez wiersza AAPS), account/live/aaps.region.test.tsx (zero `getAaps` dla osoby z USA, brak przycisku ulepszenia), wizard/Wizard.region.test.tsx (kraj, notka + zgoda blokuje, ładunek signup/checkout, `consent_version_stale`), legal/LegalRegion.test.tsx, admin/AdminRegions.test.tsx (kolumny, filtr w URL, liczniki, drawer), admin/console/regionModel.test.ts, api/mock/region.mock.test.ts, rozszerzenia locales.test.ts i http.test.ts.

REGIONS.md, część B (plik wspólny z D: A infrastruktura = D, B prawo i produkt = P; lokalizacja backend/docs/REGIONS.md obok ORCHESTRATOR.md, bo w korzeniu repo nie ma docs/; dosłowne docs/REGIONS.md wymaga założenia katalogu, do uzgodnienia). Treść B: (1) miejsce danych vs rynek, statusy; (2) plik reguł, pola, jak dodać wpis, testy spójności; (3) flagi: rejestr, fail closed, jak dodać flagę (klucz + wartość w każdym regionie + klucze `reg_*` + UI); (4) zgody i dokumenty: rodzaje, `scope`, wersjonowanie i niezmienność, publikacja nowej wersji, dziennik (kolumny, jak wyciągnąć dowód dla klienta: drawer i zapytanie), brak IP, erase RODO, wycofanie; (5) ceny i podatek: komórki per waluta, `currencies`, `taxDisplay`, przełączniki Stripe, co kod robi i czego NIE robi (nie liczy stawek), lista pytań do księgowego; (6) teksty: konwencja kluczy, EN baza, `legal_draft`; (7) zastrzeżenia: gdzie się pokazują, reguła "każdy ekran z glikemią lub insuliną"; (8) lista kontrolna otwarcia regionu po stronie produktu: `legalApproved`, ceny w walucie regionu, osoba testowa, AAPS niewidoczne, dziennik zgód, przegląd landing/FAQ/stopki/e-maili, /terms/<region>; (9) zmiana wersji dokumentu i wycofanie regionu.
Co ma dostarczyć prawnik (nie piszę treści prawnych i nie daję porady): dla każdego regionu i języka regulamin, politykę prywatności, osobną zgodę na dane zdrowotne (eu-central: art. 9 ust. 2 lit. a RODO; us-east: zakres wg ustaw stanowych, do ustalenia), zastrzeżenie "to nie wyrób medyczny" (CE/MDR vs FDA), zgodę `interim_eu_processing`, zgodę marketingową, zgodę AAPS (dziś tylko UE), warunki odstąpienia i zwrotów, zdania o cenie i podatku, listę podmiotów przetwarzających per region, okresy przechowywania; ponadto decyzje: czyje dane i kto zgadza się (rodzic dziecka), czy dziennik zgód zostaje po usunięciu konta, czy zapisywać IP/UA, numer alarmowy 112/911 na karcie ICE, język dokumentów dla rynków bez tłumaczenia UI (CZ, SK, UA), przegląd haseł "Servers in the EU" i "GDPR" przy otwarciu regionu.

---

## [5/8] 2026-10-05T08:21:33.100Z | plan-region-product 5/5: ryzyka, pytania, kroki

plan-region-product, część 5/5: ryzyka, pytania do właściciela i podział na kroki.

6. Ryzyka, czego nie zrobię, co sprawdzić ręcznie
- Konflikty scalania: `checkout()`, `getInstanceView`, schemas.ts, types.ts, 3 pliki locales (sortowane), consoleText.ts i REGIONS.md dotykają M, D i mnie, a w locie są inne gałęzie (modes, meds, onboarding, plans-admin, settings). Łagodzenie: M scala pierwszy, moje pola są opcjonalne i additive, klucze JSON dodawane skryptem sortującym.
- Dryf wersji zgód (stary bundle po podbiciu wersji) obsługuje 409 `consent_version_stale`; ścieżka `legacy_client` zostaje do wymiany klientów, potem do zaostrzenia.
- Podatek: tekst "bez podatku" musi odpowiadać temu, co Stripe naprawdę pobiera (`automatic_tax:false` = nic nie dolicza); treść i włączenie dopiero po księgowym; eu-central bez zmiany zachowania.
- AAPS: bramkowane jest tylko budowanie; sprawdzić `/aaps?download=expired` oraz Promise.all w AapsPage przy koncie mieszanym (EU + US).
- Marketing: nie ma historii zgód marketingowych sprzed zmiany; nie sugerować jej ani w UI, ani w dzienniku.
- Nie zrobię: treści prawnych, Stripe Tax i rejestracji podatkowych, nowych walut (CZK, GBP, UAH: osobne zadanie), przenoszenia instancji, UI wycofania zgody ani ponownej zgody po podbiciu wersji (dziennik to umożliwia), zapisu IP/UA, regionu w waitlist i na stronie statusu, kopii/metryk/logów per region (D, P11), wyboru regionu przez klienta, podpowiedzi jednostki z kraju.
- Ręcznie na produkcji po wdrożeniu: (1) istniejące 10 instancji bez zmian, /dashboard/aaps działa; (2) nowe konto PL: wiersze `consent_records` (eu-central, wersje, czas, locale); (3) konto z krajem US przy "w przygotowaniu": notka + zgoda, osoba w eu-central z `requested_region` = us-east, brak wiersza AAPS, curl na /v1/me/aaps daje 403 `feature_not_in_region`; (4) admin: kolumna, filtr, liczniki, drawer ze zgodami; (5) /terms bez zmian, /terms/us-east = 404 do czasu dokumentów; (6) testowa płatność w USD bez słowa o VAT; (7) tryb demo ?mock=region-us.

7. Pytania do właściciela (z rekomendacją)
1. Osoba z USA/Kanady do czasu otwarcia us-east (dane w UE): pakiet prawny UE + zgoda `interim_eu_processing`, czy od razu pakiet us-east od prawnika? Czy ma wtedy AAPS? Rekomendacja: pakiet UE + zgoda, AAPS wyłączone (wg rynku); us-east nie otwieram bez tekstów od prawnika (`legalApproved`).
2. Zgoda na dane zdrowotne w us-east: per osoba czy per konto? Rekomendacja: per osoba (ostrożnie), eu-central bez zmian (per konto); ostatnie słowo prawnika.
3. Podatek w us-east: włączać Stripe Tax od startu? Rekomendacja: nie; `automatic_tax:false`, ceny USD jako kwoty końcowe, tekst od księgowego; UE bez zmian (VAT/OSS poza kodem).
4. Waluty: w tym zadaniu zostają EUR/PLN/USD (us-east tylko USD), a CZK/GBP/UAH to osobne zadanie (waluta = cena Stripe + CHECK w bazie + macierz Cennika)? Rekomendacja: tak.
5. Kraj konta: jawne pole "Kraj" w kroku 1 z podpowiedzią z CF-IPCountry, zapisywane na koncie (zmiana `privacy_p2` i zdania w openapi "kraj nie jest zapisywany")? Rekomendacja: tak.
6. Czy region może być `active`, gdy dokumenty istnieją tylko po angielsku (rynki CZ, SK, UA bez tłumaczenia)? Rekomendacja: nie bez zgody prawnika; kod robi fallback do EN z adnotacją, ale decyzja jest prawna.

8. Kroki implementacji (osobne gałęzie od main, np. claude/region-p1-rules)
- M1 (plan-region-model): migracja 037, `instances.region`/`requested_region`, `accounts.country`, resolver, DTO z regionem. Warunek dla P2 do P6.
- P1 reguły: region-rules.ts, unit, `RegionRulesDto`, typy frontu. Bez zależności, nie dotyka wspólnych plików.
- P2 dziennik zgód i egzekwowanie: 038, consents.ts, signup/checkout, erase, backfill, openapi, testy. Po M1 i P1; konflikt w `checkout()` z M, więc po nim.
- P3 flagi i AAPS: region-features.ts, preHandler, `regionFeatures`, `GET /v1/plans?region=`. Po M1 i P1.
- P4 waluty i podatek (Stripe `tax`): po P2 (ten sam `checkout()`).
- P5 front kreatora, legal, AAPS, teksty, mock: po P1; mock najpierw, http po P2 do P4; e2e na końcu.
- P6 front admina (kolumny, filtry, liczniki, drawer, formularz serwera): po M1, D (`AdminNodeDto`) i P2 (zgody).
- P7 dokumentacja i kontrakt: REGIONS.md część B, ADMIN-API/CONTRACT/AAPS-API, qa/contract, e2e.
Kolejność scalania: M1, P1, P2, P3 i P4, D niezależnie, P5, P6, P7. Punkty styku z innymi planami: `checkout()` (M, P2, P4), `getInstanceView` (M: `region`, P3: `regionFeatures`), schemas.ts, types.ts, locales, consoleText.ts oraz jeden wspólny REGIONS.md (A = D, B = P).

---

## [6/8] 2026-10-05T08:22:18.937Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Plan regionu (punkty 5, 6, 7 i front) jest gotowy. Wysłałem go do `team-lead` w 5 wiadomościach (części 1/5 do 5/5). Niczego nie zapisałem ani nie zmieniłem; czytałem tylko `wt-deploy` (6dc6de3), bez `.env*`, `secrets/`, SSH i Dockera.

- **Luki:**
  - W repo nie ma regionu, kraju konta ani dziennika zgód.
  - `adult` i `marketing` istnieją tylko w UI i nie trafiają do API.
  - `termsVersion` jest stałą frontu, której serwer nie weryfikuje.
  - Dziś jest jeden tekst `/terms` i `/privacy` dla wszystkich, zakładający UE.
  - Podatek istnieje wyłącznie jako tekst `pricing_foot`, a Stripe nie dostaje `tax_behavior` ani `automatic_tax`.
- **AAPS:** plan jest sprawdzany tylko w `createBuild`, a nie na 15 trasach `/v1/me/aaps*`. Proponuję dodatkową flagę regionalną jako bramkę na całej grupie tras, z 403 `feature_not_in_region`. Na froncie wiersz AAPS nie jest renderowany w menu (nie szary, bez „ulepsz plan”).
- **Reguły prawne:** typowany moduł w kodzie (`backend/src/domain/region-rules.ts`), nie JSONB w bazie. Region nie wychodzi z „w przygotowaniu”, dopóki prawnik nie dostarczy tekstów (`legalApproved`).
- **Zgody:** nowa tabela `consent_records` jako migracja 038, z backfillem z `accounts.consents`. Serwer sam egzekwuje zgody (422 `consent_required`, 409 `consent_version_stale`), a stary kształt `signup` działa dalej dla eu-central.
- **Czego potrzebuję od innych planów:**
  - Od `plan-region-model` (kolejność scalania: ich krok pierwszy): `instances.region` i `instances.requested_region`, `accounts.country`, `GET /v1/regions` i `/regions/resolve`, `AdminCustomerDto`/`AdminInstanceDto`.region, migracja 037.
  - Od `plan-region-dataplane`: `AdminNodeDto {id, region, status, capacity}` i `capacityByRegion`.
- **Pytania do właściciela:** 6, z rekomendacjami (pakiet prawny w okresie przejściowym, zgoda zdrowotna per osoba czy per konto, Stripe Tax w us-east, waluty, jawne pole „Kraj”, język dokumentów).

Do uzgodnienia z pozostałymi planami: `REGIONS.md` proponuję w `backend/docs/`, bo w korzeniu repo nie ma `docs/`. Wymagane jest też DE, bo `locales.test.ts` wymusza te same klucze w en, pl i de.

---

## [7/8] 2026-10-05T08:40:06.252Z | Kontrakt zgód dla modelu i korekta schematu 038

plan-region-product: bez sprzeciwu wobec pkt 1, 4, 5; brakujące sygnatury (pkt 2) i korekta schematu 038 (pkt 3) poniżej, nazwy dopasowane do 037 (`data_region`, `requested_region`, DTO `region` + `requestedRegion`). Pytanie o zgodę per osoba/konto już jest moim pytaniem nr 2 z rekomendacją (per osoba w us-east).

Sygnatury (nowe pliki, angielski)
- backend/src/domain/region-rules.ts (czyste, bez I/O): `type RegionPair = { dataRegion: RegionCode; requestedRegion: RegionCode }`; `type ConsentKind = 'terms'|'privacy'|'health_data'|'medical_disclaimer'|'interim_eu_processing'|'marketing'`; `type ConsentScope = 'account'|'person'`; `interface ConsentRuleDto { kind; version: string; scope; required: boolean; separate: boolean; region: RegionCode; doc: 'terms'|'privacy'|null }`.
- `legalRegionOf(pair): RegionCode`; `consentsFor(pair): ConsentRuleDto[]` (kolejność wyświetlania; zawiera `interim_eu_processing` ze `scope:'person'`, gdy `dataRegion !== requestedRegion` i region rynku go wymienia) = blok `consent` w `GET /v1/regions/resolve`; `consentFor(pair, kind): ConsentRuleDto | null` (null = reguły o tę zgodę nie pytają; `required` + `version` do walidacji); `featureEnabled(pair, key): boolean`; `isRegionReady(code): boolean`.
- backend/src/services/consents.ts: `checkConsents(db: Queryable, a: { accountId: string; pair: RegionPair; phase: 'signup'|'checkout'; accepted: readonly { kind: ConsentKind; version: string }[] | undefined; legacy?: boolean }): Promise<ConsentToRecord[]>`, tylko odczyt, wołać przed jakimkolwiek zapisem; 422 `consent_required` {region, missing:[{kind, version}]}, 409 `consent_version_stale` {kind, expected}. Zgodę poziomu konta spełnia każda wersja już zapisana dla tego regionu (podbicie wersji nie wymusza ponownej zgody), zgoda poziomu osoby musi przyjść w bieżącej wersji.
- `recordConsent(tx: Queryable, c: ConsentToRecord & { accountId: string; instanceId: string | null; pair: RegionPair; locale: string; source: 'signup'|'checkout'|'admin'|'backfill'|'legacy_client'; at: Date }): Promise<boolean>`: idempotentny (ON CONFLICT DO NOTHING), wołany w transakcji tworzącej instancję, true = wstawiono. `ConsentToRecord = { kind; version; scope; region }` (to zwraca `checkConsents`). Do drawera: `listConsents(db, accountId): Promise<ConsentRecordDto[]>`. Do trasy aktywacji regionu (M): `assertRegionReady(code): void` w services/region-features.ts → 409 `region_not_ready`.

Schemat 038 po korekcie
- `instance_id uuid REFERENCES instances(id) ON DELETE SET NULL` (nullable) plus `scope text NOT NULL CHECK (scope IN ('account','person'))`: bez `scope` zgoda osoby po SET NULL wyglądałaby jak zgoda konta. Kolumny pary `data_region`, `requested_region` i `region` (zestaw reguł, który zdefiniował tekst); `account_id` bez kaskady; usuwam `subscription_id` i `meta`. UNIQUE: (account_id, region, kind, version) WHERE scope='account' oraz (instance_id, kind, version) WHERE scope='person' AND instance_id IS NOT NULL.

Ścieżki usuwania (opis, bez rozstrzygania)
- Jedyne twarde `DELETE FROM instances` w kodzie to `expireAbandonedCheckouts` (scheduler.ts:304) i test ice.test.ts:510, więc SET NULL wystarcza. `purgeSubscription` zostawia wiersz instancji ('deleted') i subskrypcji. `DELETE /v1/me` kończy się `eraseAccount` (retention.ts): anonimizuje wiersz `accounts` (e-mail, hasło, 2FA, `consents='{}'`), konta nie kasuje; `payments` zostają "z mocy przepisów".
- Wiersze dziennika po wniosku o usunięcie zostają przy zanonimizowanym koncie (bez e-maila, IP i treści zdrowotnych: id, rodzaj, wersja, regiony, język, czas). Zachować jako dowód (jak `payments`) czy skasować (jak dziś `consents`) to pytanie do prawnika; do decyzji kod nie dotyka `eraseAccount` ani cyklicznych czyszczeń retencji, a przełączenie to jedna linia `DELETE FROM consent_records WHERE account_id=$1` + test. Moje "eraseAccount kasuje dziennik" z części 4/5 wycofuję.

Kolejność po Twoich zmianach: M1 (037), moja 038 (region-rules.ts, consents.ts, dziennik, backfill, testy tych funkcji; bez dotykania `signup()` i `checkout()`), krok M "region w checkout" i signup z `country` (woła `checkConsents` + `recordConsent`), dopiero potem moje P3 (flagi, AAPS, `regionFeatures`) i P4 (waluta, podatek).

---

## [8/8] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem do `team-lead` jedną wiadomość z kontraktem zgód. Plik z zasadami zakładał „jedno zdanie lub nic”, ale pkt 2 prosił o dokładne sygnatury, więc doprecyzowałem je zamiast milczeć. Niczego nie zmieniałem w repo.

- **Sprzeciw:** brak wobec pkt 1, 4 i 5. Pytanie o zgodę per osoba czy per konto jest już moim pytaniem nr 2, z rekomendacją „per osoba w us-east”.
- **Sygnatury:** `consentsFor` i `consentFor` w `region-rules.ts`, a w `consents.ts` `checkConsents`, `recordConsent` i `listConsents`. Kody błędów bez zmian: 422 `consent_required` i 409 `consent_version_stale`.
- **Schemat 038:** `instance_id` ma `ON DELETE SET NULL`, dodałem kolumnę `scope`, żeby po wyzerowaniu `instance_id` zgoda osoby nie wyglądała jak zgoda konta. Kolumny pary `data_region` i `requested_region`, nazwy z 037.
- **Usuwanie konta:** jedyne twarde `DELETE FROM instances` to `expireAbandonedCheckouts` (scheduler.ts:304) i test `ice.test.ts:510`, więc `SET NULL` wystarcza. `eraseAccount` anonimizuje konto, ale go nie kasuje. Czy dziennik po usunięciu zostaje, to pytanie do prawnika. Do decyzji kod nie dotyka `eraseAccount`; moje „`eraseAccount` kasuje dziennik” z części 4/5 wycofałem.
- **Kolejność:** 037, potem moja 038 bez dotykania `signup()` i `checkout()`, potem krok „region w checkout” po stronie modelu, dopiero na końcu moje flagi, AAPS, waluta i podatek.

---

