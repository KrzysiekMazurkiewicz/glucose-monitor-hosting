# plan-units-backend: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 20

---

## [1/20] 2026-10-05T08:24:13.295Z | plan-units-backend 1/6: stan repo i audyt

Część 1/6 (plan-units-backend): magazyn jest już kanoniczny w mg/dL; brakuje pola jednostki osoby, jednego modułu konwersji i trasy zmiany.
Audyt tylko do odczytu na wt-deploy (6dc6de3), nic nie zapisałem; liczby z grepa i z obliczeń w pamięci.
1. Magazyn kanoniczny mg/dL: `glucose_readings.mgdl` (CHECK 20–600), snapshoty i profil NS (`glucose.ts` buildProfile przelicza wg `units` samego profilu), `alert_rules.threshold`, `alert_log.value`, `school_cards` (CHECK 55–100/140–400), `alert_modes*` (CHECK 60–120/140–350), `ns_profile_writes`.
2. Wyjątek: `measurements` (Leki i pomiary, mig. 032) trzyma wartość i `unit` w wierszu; `valueMgdl` liczone przy odczycie (`meds.ts:185`).
3. Jednostka osoby żyje tylko w JSON `instances.settings` (`settings.units`, nadrzędne `instanceSettings.units`), zapis wyłącznie w checkoucie (`customer.ts:172,215,230`). Po założeniu osoby nie ma trasy zmiany.
4. Regułę odczytu skopiowano 7 razy (`alerts.ts:286`, `school.ts:47`, `share.ts:47`, `shifts.ts:289`, `therapy.ts:92`, `journal.ts:88`, `glucose.ts:474`) i 2 razy dla ENV (`instance-spec.ts:39`, `ns-settings.ts:115-117`).
5. Trzy współczynniki w 10 miejscach: 18,01559 (`ns-settings.ts:10`), 18,016 (`meds.ts:24`, `ns-sync.ts:95`, `glucose.ts:148`, `journal.ts:412`), goły `/ 18` (`alerts.ts:133,142,147,206`, `shifts.ts:266`). `openapi.yaml:3093` już mówi „×18,0182", kod nie.
6. „mg/dL|mg/dl|mgdl" w `backend/src`: 92 linie w 16 plikach (ns-settings 20, alerts 15, glucose 11, shifts/meds/journal po 6, mode-rules/analysis po 5, ns-sync 4, share/customer/fake-nightscout po 3, therapy 2, school/instance-spec/schemas po 1); `openapi.yaml` 52; testy ok. 100 w 25 plikach.
7. To głównie komentarze i identyfikatory protokołu (enum 'mg/dl'|'mmol'); tekst dla użytkownika z jednostką jest w kilku miejscach: `alerts.ts:133-147,206`, `shifts.ts:266,278`.
8. Twarde progi kliniczne (zawsze mg/dL): `alerts.ts:36-45` (54/70/250; zakresy 40–65, 55–100, 140–400; szybki spadek 15–60 = mg/dL/min ×10), `mode-rules.ts:22,54` (60–120, 140–350, presety 90/80/200/80), `school.ts:31-32` (+odstęp ≥ 40), `therapy.ts:51-52` (ISF 5–600, cele 60–270), `meds.ts:45-52`, `ns-settings.ts:21`; pasma 54/70/180/250 w `glucose.ts:258`, `analysis.ts`, `share.ts:141`, `shifts.ts:256`, `journal.ts:206`.
9. Silnik alarmów już nie zna jednostki: `evaluateRule` (`alerts.ts:66`) nie ma takiego parametru, `evaluateAlerts` (`:524`) jej nie czyta, histereza w mg/dL (+5/−10). Jednostka wchodzi dopiero do treści: `messageBase` (`:874`) → `alertMessage`, `telegramAlert`, `alertMailPayload` (jedyne kanały dziś: Telegram i e-mail).
10. Nightscout dziś: `DISPLAY_UNITS` ustawia tylko `buildContainerSpec` przy tworzeniu kontenera (BG_* zawsze jako całkowite mg/dL, `ns-settings.ts:119`); `status.json` nie jest czytany (jest tylko sonda `/api/v1/status`).
11. Mechanizm zmiany ENV już istnieje: `instance.reconfigure` → `recreateInstance` (`reconcile.ts:49`, używa go `data-sources.ts`), ale tylko dla `running`; zatrzymany kontener trzyma stare ENV, bo `reconcileInstance` (`:11`) robi przy starcie samo `start`.
12. Błędy już dziś: raport z nocy (`shifts.ts:278`) pisze „W zakresie 70–180 / poniżej 70" bez jednostki także osobom w mmol/L; komunikaty z `/18` dają inną cyfrę dziesiątą niż Nightscout dla 85 z 581 wartości mg/dL.
13. Częściowo zrobione: widoki i komunikaty znają `units`; zakresy mmol/L z kodu (1,1–5,5 / 2,2–8,3 / 5,6–16,6 / 6,7–33,3 oraz 1,1–44,4 w `meds.ts`) dokładnie równają się regule generowania z mg/dL, którą proponuję (sprawdzone obliczeniem).
14. Dokumentacja Nightscouta (sprawdzona): `MMOL_TO_MGDL = 18.01559`, wyświetlanie `round(mgdl/18.01559·10)/10`; `DISPLAY_UNITS` to domyślne ustawienie serwera (przeglądarka nadpisuje je lokalnie); `status.json` zwraca `settings.units`; BG_* przeliczane z mmol tylko gdy `bgHigh < 50`.

---

## [2/20] 2026-10-05T08:24:13.295Z | plan-units-backend 2/6: moduł, pole jednostki, synchronizacja

Część 2/6 (plan-units-backend): propozycja (1) – moduł konwersji, pole jednostki osoby, synchronizacja z Nightscoutem. Nowe zależności: brak (Intl z Node 24 wystarcza).
D1. Jeden moduł `backend/src/domain/glucose-units.ts` (nowy, angielski, bez zależności): jedyna stała `MGDL_PER_MMOL = 18.0182`, `toDisplay`/`fromDisplay`, parsowanie, formatery (D7). Zaokrąglanie: mg/dL do całych, mmol/L do 0,1 (połówka od zera, arytmetyka całkowita; w 20–600 nie ma remisów), wejście mmol→mg: `round(m·f)`.
 Tabela 54/70/180/250 ↔ 3,0/3,9/10,0/13,9 nie jest osobnym źródłem, tylko wynikiem tej reguły przypiętym testem. Dla reszty: wyświetlanie = najbliższe 0,1, wprowadzanie tylko na siatce 0,1, wartość kanoniczna zawsze całkowita.
 Odrzucone: ręczna tabela „ładnych" wartości per próg (drugie źródło prawdy, rozjazd z silnikiem), stałe dzielenie przez 18 (85/581 rozbieżności z Nightscoutem, a z Twoim 18,0182 aż 102/581).
D2. Pole: nowa kolumna `instances.glucose_units` ('mg/dl'|'mmol', NOT NULL, CHECK). Osoba = instancja 1:1, a wszystkie tabele alertów kluczują po `instance_id`. Backfill z JSON (`instanceSettings.units ?? settings.units`) = dotychczasowe zachowanie, wartości bez zmian.
 JSON zostaje nietknięty i zamrożony: `instanceSettings.units` nadal interpretuje progi BG_* z kreatora. `personUnits(row)` zastępuje 7 kopii `unitsOf`.
 Odrzucone: nadpisywanie `settings.units` (przy zapisanym `bgHigh: 13.9` zmiana na mg/dL dałaby `BG_HIGH=14` i Nightscout alarmowałby bez przerwy); jednostka na koncie albo z kraju (wbrew zasadzie właściciela).
D3. Synchronizacja, panel = źródło prawdy: `PUT /v1/me/units?subscriptionId=` `{units}`. Transakcja z blokadą wiersza ustawia kolumnę i `glucose_units_changed_at`, audyt `instance.units_changed` {from,to}; po commicie zadanie `instance.reconfigure` (istniejące).
 `recreateInstance` usuwa i tworzy kontener z `DISPLAY_UNITS` z kolumny (Mongo, adres, API secret bez zmian). Nightscout czyta ENV tylko przy starcie procesu, a ENV kontenera Dockera jest niezmienny, więc odtworzenie jest konieczne: do ok. 30–90 s bez NS, telefon dosyła zaległe odczyty.
 `buildContainerSpec` dostaje jawne `units` (3 wywołania: `provisioning.ts:143`, `reconcile.ts:55`, `restore-instances.ts:94`; kompilator wskaże wszystkie), `nightscoutEnvFor` przestaje ustawiać DISPLAY_UNITS. Po odtworzeniu zapis `ns_units_applied`.
 Zatrzymana instancja: `reconcileInstance` przy starcie odtwarza kontener zamiast `start`, gdy applied ≠ desired. `sweepLostJobs` (`scheduler.ts:364`) dostaje trzecie zapytanie (running, applied ≠ desired) = odzysk zadania zgubionego po commicie i samonaprawa zleconej zmiany.
 To samo `units` = brak operacji (chyba że stan `mismatch`: wtedy naprawa); limit zmiany co 5 min (429 `units_change_throttled`, `retryAfterSeconds`).
 `GET /v1/me/units`: dla każdej osoby `units`, `changedAt`, `sync.state` (synced / applying / deferred / mismatch / unknown), `sync.nightscout`, `profileUnits`. `GET /v1/me/glucose` dostaje tylko `unitsSync.state` (baner bez dodatkowego żądania).

---

## [3/20] 2026-10-05T08:24:13.295Z | plan-units-backend 3/6: rozjazd, kontrakt API, definicje

Część 3/6 (plan-units-backend): propozycja (2) – rozjazd w drugą stronę, kontrakt API bez cichego dryfu, definicje progów.
D4. W drugą stronę: Nightscout nie ma ustawienia serwerowego (Settings zmienia tylko przeglądarkę), więc rozjazd może przyjść tylko z kontenera (ręczna zmiana ENV, nieudane odtworzenie, przywrócenie z kopii) albo z aplikacji źródłowej (AAPS/Loop zapisują profil z własnym `units`).
 Wykrywanie: `pollOne` (`glucose.ts`, co 30 min przy `statsDue`) czyta `/api/v1/status.json` → `settings.units` do `glucose_snapshots.ns_units` (błąd odczytu nie psuje odczytów); `units` profilu już jest w `glucose_snapshots.profile`.
 Efekt: stan `mismatch` albo podpowiedź „aplikacja źródłowa używa innej jednostki" z naprawą jednym kliknięciem (ten sam PUT). Jednostki osoby nie przełączamy automatycznie na podstawie sygnału z zewnątrz; samonaprawa dotyczy wyłącznie zmian zleconych w panelu.
D5. Kontrakt: żądania i odpowiedzi zostają w kanonicznym mg/dL (progi całkowite), `units` jest metadaną do wyświetlania, front konwertuje wejście modułem. Odrzucone: wartości w jednostce osoby w żądaniach (formularz otwarty przed zmianą jednostki mógłby wysłać ISF 5,5 jako 5,5 mg/dL/j i przeszedłby walidację 5–600).
 Dryf: mg→mmol→mg zmienia wartość dla 258 z 581 liczb całkowitych 20–600 (np. 55→3,1→56, 80→4,4→79, 100→5,5→99, 300→16,6→299); kotwice 54/70/180/250 są stabilne (stąd ich wybór). Zasada: wartość kanoniczna zmienia się tylko po jawnej zmianie pola; lista opcji = siatka ∪ bieżąca wartość; front odsyła oryginał dla pola nietkniętego.
 Bezpiecznik serwera tylko dla profilu terapii u osób w mmol/L: blok o tym samym `min` i tej samej wartości po zaokrągleniu do wyświetlanej precyzji zachowuje poprzednią wartość (ISF z jedną cyfrą ma błąd odwzorowania do ok. 2%, a profil trafia do Nightscouta i jego kalkulatora).
D6. Definicje: jedna tabela `backend/src/domain/glycemia-defs.ts` (klucz → wielkość, min/max/domyślna kanoniczne, krok per jednostka, kotwice, relacje typu „wysoki ≥ niski + 40", pasma raportów 54/70/180/250, tabela krajów).
 Z niej: walidacja API zamiast literałów (`alerts.ts`, `school.ts`, `therapy.ts`, `meds.ts`, `ns-settings.ts`, `mode-rules.ts`) oraz publiczne `GET /v1/glycemia/definitions` (statyczne, `Cache-Control: public`, bez danych osobowych; potrzebne też kreatorowi przed logowaniem).
 Siatka mmol/L: co 0,1 od najmniejszego m z `round(m·f) ≥ min` do największego z `round(m·f) ≤ max`; mg/dL wg kroku z definicji (dziś wpisane w froncie: `AlertsPage.tsx:41`, `modesModel.ts:60`). Wyliczone: niski alarm 3,1–5,5, bardzo niski 2,2–3,6, wysoki 7,8–22,2, tryb niski 3,4–6,6 / wysoki 7,8–19,4, cele 3,4–15,0.
 Backend serwuje definicje; front ma ten sam generator i wspólny plik wektorów testowych (konwersje, formaty, listy) czytany przez oba zestawy testów; mock frontu zwraca ten sam JSON. `rate` (szybki spadek, mg/dL/min ×10) to osobna wielkość z własnym krokiem (mmol/L/min, 2 miejsca; 15–60 = 0,08–0,33).

---

## [4/20] 2026-10-05T08:24:19.287Z | plan-units-backend 4/6: formater, kraj, silnik, lista plików

Część 4/6 (plan-units-backend): propozycja (3) – formater komunikatów, kraj konta, silnik alarmów; lista plików. Nowe pliki i komentarze: po angielsku.
D7. Formater (wysłałem go też do plan-i18n-recipients, czekam na uwagi): wejście zawsze kanoniczne mg/dL, jednostka = OSOBY, locale = ODBIORCY. `formatGlucose(mgdl, f)` → „3,9 mmol/L" / „70 mg/dL"; `formatDelta` (znak U+2212, „±0"); `formatRange(low, high, f)` → „3,9–10,0 mmol/L"; `formatRate`; `f = { units, locale, labels?, unit? }`.
 Separator i cyfry z `Intl.NumberFormat(locale)` ze stałą liczbą miejsc (wartość najpierw zaokrąglona do 0,1, żeby Intl nie zaokrąglał drugi raz); etykiety jednostek wstrzykiwane z katalogów i18n (domyślnie „mg/dL", „mmol/L"); moduł nie ma tekstów językowych. Zastępuje `fmtG` i `/18` (`alerts.ts:132-147,206`, `shifts.ts:266`) oraz stałe „70–180" (`shifts.ts:278`). Dziś locale = `accounts.locale`, po P16 odbiorcy.
D8. Kraj → domyślna jednostka: `defaultUnitsForCountry(cc)` w defs (mmol: GB, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU; DE → pytanie; reszta mg/dL). Od plan-region-model potrzebuję tylko `accounts.country` (ISO 3166-1 alfa-2, wielkie litery, NULL dozwolone) czytelnego w `checkout` i w odpowiedzi konta dla kreatora; źródło i edycja po ich stronie (wysłałem im tę prośbę).
 W checkoucie `settings.units` traci default w zod: pominięte → z kraju; DE → 422 `units_required`; brak kraju → dotychczasowe mg/dL (żeby nie złamać klientów i testów), a kreator przy braku kraju i tak pyta jawnie.
D9. Silnik alarmów: bez zmian logiki. Dowód: brak parametru jednostki w `evaluateRule`/`evaluateAlerts`, niezmienność wierszy `alert_rules` przy zmianie jednostki, test regresji (część 5).
Pliki NOWE: `backend/src/domain/glucose-units.ts` (konwersja, zaokrąglanie, format); `backend/src/domain/glycemia-defs.ts` (definicje, kraje); `backend/src/services/person-units.ts` (odczyt jednostki, widok i zmiana, stan synchronizacji); `backend/migrations/037_person_glucose_units.sql`; 6 plików testów (część 5).
Pliki ZMIENIANE (ok. 22 w `src`, 7 z nich to mechaniczna zamiana `unitsOf`): `alerts.ts` (progi z defs, treść przez formater, `glucose_units` w 4 zapytaniach), `shifts.ts` (raport z nocy, `formatRange`), `share.ts`, `school.ts`, `therapy.ts` (+bezpiecznik profilu), `journal.ts`, `glucose.ts` (+`status.json`).
 `meds.ts` (jeden współczynnik, zakresy z defs), `ns-sync.ts` (`profileDoc` z modułu), `ns-settings.ts` (`toMgdl`, zakresy; bez DISPLAY_UNITS), `instance-spec.ts` (`units` jawnie), `customer.ts` (kolumna przy checkoucie, kraj), `mode-rules.ts`/`modes.ts` (granice z defs), `api/schemas.ts`, `api/routes/me.ts` i `public.ts` (trasy), `orchestrator/provisioning.ts`, `reconcile.ts`, `scheduler.ts`, `services/restore-instances.ts`, `fakes/fake-nightscout.ts` (`status.json`).
 Dokumenty: `openapi.yaml`, `CONTRACT-DIFF.md`, `docs/WEBHOOKS.md:99-100`, `docs/schema.sql` (generowane `npm run schema:dump`). Istniejące testy do poprawy: `alerts.test.ts`, `shifts.test.ts`, `misc.test.ts` i `probe-status.test.ts` (podpis `buildContainerSpec`), `contract-backend.test.ts`, `pass4.test.ts`, `meds*.test.ts`.

---

## [5/20] 2026-10-05T08:24:43.306Z | plan-units-backend 5/6: schemat i testy

Część 5/6 (plan-units-backend): zmiany schematu i testy.
SCHEMAT: ostatnia migracja na main to 036 (034 nie istnieje, runner sortuje po nazwie, luka nie szkodzi); żadna gałąź (lokalna ani origin) nie ma 037+. Proponuję `037_person_glucose_units.sql`, ale region i i18n też będą chciały migracje: niech team-lead przydzieli numery z góry (np. region 037, jednostki 038, i18n 039); `migrations-naming.test.ts` wymusza unikalność.
 Zawartość (addytywna, idempotentna, wzorzec jak mig. 028): `instances.glucose_units` (ADD COLUMN IF NOT EXISTS, backfill z `COALESCE(settings#>>'{instanceSettings,units}', settings->>'units')` = 'mmol' albo 'mg/dl', potem DEFAULT 'mg/dl', NOT NULL, CHECK przez DROP IF EXISTS + ADD); `instances.glucose_units_changed_at timestamptz NULL`; `instances.ns_units_applied` (NULL + CHECK; backfill = `glucose_units` dla wierszy z `container_id`, bo kontener powstał z tej samej reguły); `glucose_snapshots.ns_units` + `ns_units_at`.
 Rollback: blok `-- down:` (DROP CONSTRAINT/COLUMN w odwrotnej kolejności). Nic nie kasujemy, JSON `settings` nietknięty, żadna wartość glikemii w bazie się nie zmienia; CHECK-i glikemii (mg/dL) bez zmian. Uwaga: po cofnięciu aplikacji osoba, która zmieniła jednostkę, widziałaby starą (stary kod czyta JSON); przed rollbackiem: `SELECT count(*) FROM instances WHERE glucose_units_changed_at IS NOT NULL`.
TESTY (backend: vitest + embedded Postgres, brak lintu w backendzie, jest `npm run typecheck`):
 `test/unit/glucose-units.test.ts`: kotwice w obie strony; golden dla 581 liczb 20–600 i przypięcie stałej 18,0182 (17 wartości różni się od Nightscouta, m.in. 100: 5,5 zamiast 5,6; 300: 16,6 zamiast 16,7); stabilność siatki 0,1 (434 punkty 1,1–44,4 bez dryfu); formaty pl/en/de/cs/uk (przecinek, U+2212), delta, zakres.
 `test/unit/glycemia-defs.test.ts`: zakresy mmol/L wygenerowane = `THRESHOLD_RANGES.mmol` i `meds` 1,1–44,4; CHECK-i w `docs/schema.sql` = definicje; tabela krajów. `test/unit/no-hardcoded-units.test.ts`: skan `src/**/*.ts` bez komentarzy: zakaz literałów „mg/dL", „mmol/L", liczb 18/18,0xx i kopii `unitsOf` poza allowlistą (moduł, defs, warstwa protokołu NS `ns-settings.ts`); allowlista kurczy się do końca = kryterium „0 wystąpień".
 `test/integration/person-units.test.ts` (harness + `FakeContainerRuntime`, fake NS ze `status.json`): PUT → kolumna + odtworzenie kontenera z `DISPLAY_UNITS` (asercja na `spec.env`), `BG_*` identyczne przed/po, brak odtworzenia przy tym samym units, limit 5 min, stan `deferred` i odtworzenie przy starcie, `sweepLostJobs`, `mismatch` ze `status.json`, 404 dla cudzej subskrypcji; migracja: down → dane starej postaci → up → backfill zgodny.
 REGRESJA pkt 6 `test/integration/units-alert-regression.test.ts`: dwie osoby, te same odczyty (`glucose_snapshots`), progi z list obu jednostek (mg/dL: 54/70/250; mmol/L: 3,0/3,9/13,9 → `fromDisplay`); scenariusze: przejście przez 70 i 54 z histerezą, wysoki 30 min, szybki spadek, odczyt nieświeży, cisza nocna, „Zajmuję się"/drzemka; asercja: identyczne `alert_log` (rule, at, value, status) i `alert_state`, różni się tylko tekst. Plus ta sama osoba mg→mmol→mg w środku scenariusza vs kontrolna: wszystkie kolumny z wartościami glikemii (rules, school, modes, profile writes) bajt w bajt, alarmy identyczne. Plus własność: wszystkie wartości 20–600 × wszystkie opcje list dla `evaluateRule`.
 Uruchomienie: `cd backend && npx vitest run test/unit`, `npx vitest run test/integration/person-units.test.ts test/integration/units-alert-regression.test.ts`, `npm test`, `npm run typecheck`; z prawdziwym NS (tylko staging): `NS_REAL_URL=… npx vitest run test/integration/nightscout-real.test.ts` rozszerzony o `status.json` `settings.units`.

---

## [6/20] 2026-10-05T08:25:16.346Z | plan-units-backend 6/7: ryzyka i kontrola ręczna

Część 6/7 (plan-units-backend; wyszły 7 części, nie 6): ryzyka (dane zdrowotne), czego świadomie nie robię, kontrola ręczna po wdrożeniu.
R1. Cichy dryf przy ponownym zapisie (D5): wartość kanoniczna zmienia się tylko po jawnej zmianie pola; testy: zapis niezmienionych wartości nic nie zmienia, bezpiecznik dla profilu terapii.
R2. Zamrożone progi z kreatora: zmiana jednostki nie może zmienić `BG_*` w ENV (test „przed/po"), inaczej Nightscout alarmowałby bez przerwy (13,9 odczytane jako 14 mg/dL).
R3. Współczynnik 18,0182: 29 punktów siatki 0,1 mmol/L daje kanoniczny próg o 1 mg/dL inny niż przy stałej Nightscouta (np. 5,8 → 105 zamiast 104); 17 odczytów wyświetla się o 0,1 inaczej niż strona Nightscouta (np. 100 mg/dL: 5,5 a tam 5,6); komunikaty osób w mmol/L zmienią się względem dzisiejszych `/18` dla 102 z 581 wartości. Kotwice 3,0/3,9/10,0/13,9 bez zmian.
R4. Wyświetlanie a wyzwolenie alarmu różnią się o ≤ 1 mg/dL (0,055 mmol/L): próg 4,1 mmol/L = 74 mg/dL, odczyt 73 (4,05, na ekranie „4,1") alarmuje; zgodne z wartością dokładną, do opisania w Pomocy. Delta liczona z różnic kanonicznych może różnić się o 0,1 od różnicy dwóch zaokrąglonych odczytów.
R5. Zmiana jednostki = restart Nightscouta (do ok. 90 s bez NS); zatrzymana instancja trzyma stare ENV do startu (5 z 10 instancji jest zatrzymanych); po rollbacku aplikacji osoba, która zmieniła jednostkę, zobaczy starą.
R6. Teksty wpisane przez rodzica (Pakiet szkolny, Karta ICE, notatki, nazwy trybów) i wydruki mają liczby w starej jednostce i nie da się ich przeliczyć. Karta ICE nie ma pól liczbowych glikemii (tylko tekst); QR szkolny to sam link bez liczb, widok nauczycielki przełącza się na żywo, wydruk nie.
R7. Konflikty scalania: `customer.ts`, `instance-spec.ts`, `provisioning.ts`, `restore-instances.ts` (region, kopie P11), `alerts.ts` (i18n); numeracja migracji.
NIE ROBIĘ: zmiany granic medycznych (ISF 5–600, progi, presety), automatycznego przełączania jednostki, przeliczania tekstów wolnych, zmiany semantyki BG_* w Nightscoucie, ruszania frontu, nowych zależności, kasowania czegokolwiek.
RĘCZNIE NA PRODUKCJI po wdrożeniu (kolejność):
 1. `SELECT glucose_units, count(*) FROM instances GROUP BY 1` = rozkład sprzed zmiany liczony z JSON (10 instancji, bez zmiany wartości).
 2. Konto testowe: zmiana jednostki w panelu → Nightscout wstaje, jego strona pokazuje nową jednostkę; „Test" alarmu przychodzi w nowej jednostce; progi w Powiadomieniach, Pakiecie szkolnym i Trybach te same w mg/dL (porównaj wiersze przed/po); zmiana z powrotem.
 3. Instancja zatrzymana: wznowienie → kontener ma nową jednostkę (stan `deferred` → `synced`).
 4. `status.json` instancji zgodny z panelem; link nauczycielki i link udostępniania pokazują nową jednostkę; po zmianie wydrukowana karta szkolna jest nieaktualna (ostrzeżenie w UI).
 5. Alarmy: zasymuluj niski odczyt na koncie testowym w obu jednostkach i porównaj moment oraz treść.

---

## [7/20] 2026-10-05T08:25:28.410Z | plan-units-backend 7/7: pytania do właściciela i kroki

Część 7/7 (plan-units-backend): pytania do właściciela (5, z rekomendacją) i podział na kroki implementacji.
PYTANIA:
1. Współczynnik: 18,0182 (Twoja specyfikacja, `openapi.yaml` już tak mówi) czy 18,01559 (Nightscout, jego własny ekran)? Różnica dotyczy 17 z 581 wartości mg/dL (m.in. 100 mg/dL: 5,5 u nas, 5,6 w Nightscoucie), kotwice 3,0/3,9/10,0/13,9 są identyczne. Rekomendacja: 18,0182 jak zlecono; to jedna stała z testem golden, więc późniejsza zmiana kosztuje minuty.
2. Tabela krajów nie zawiera Ukrainy, a UA używa mmol/L i jest w pierwszej fali rynków. Dodać UA do mmol/L (a później np. CH, HU, kraje bałtyckie, NZ, ZA)? Rekomendacja: dodać UA teraz, resztę jako dane przy wejściu na rynek; DE i brak kraju zostają „pytaniem".
3. Rozjazd w drugą stronę: czy wystarczy wykrywanie i podpowiedź (kontener ≠ panel: stan i naprawa na kliknięcie; aplikacja źródłowa ≠ panel: sama podpowiedź), bez automatycznego przełączania jednostki i bez restartów wywołanych samym wykryciem? Rekomendacja: tak.
4. Zmiana jednostki restartuje Nightscouta (do ok. 90 s) i jest limitowana do jednej na 5 min: akceptujesz, z potwierdzeniem w UI i ostrzeżeniem o wydrukach oraz własnych tekstach z liczbami? Rekomendacja: tak.
5. Teksty wpisane ręcznie z liczbami (Pakiet szkolny, Karta ICE): jednorazowy komunikat „sprawdź swoje teksty" po zmianie jednostki i miękkie ostrzeżenie, gdy tekst zawiera „mg/dl" albo „mmol" niezgodne z jednostką osoby (bez blokady)? Rekomendacja: tak (po stronie frontu).
KROKI (osobne gałęzie od `main`, angielskie komentarze):
 K0 team-lead: przydział numerów migracji, decyzje 1–5, uzgodnienie kolejności z i18n w `alerts.ts`.
 K1 `claude/units-core`: `glucose-units.ts`, `glycemia-defs.ts`, plik wektorów, testy jednostkowe, test statyczny z szeroką allowlistą, podmiana trzech współczynników na jedną stałą. Addytywne, może wejść pierwsze; plan-units-front startuje od wektorów.
 K2 `claude/units-person` (po K1; po modelu regionu, bo ten sam `customer.ts`/`provisioning.ts`/`instance-spec.ts`; po P11 w `restore-instances.ts`): migracja, `personUnits`, `buildContainerSpec(units)`, trasy `/v1/me/units`, reconcile, `sweepLostJobs`, `status.json`, openapi, testy person-units. Kontrakt z części 2–3 pozwala frontowi budować atrapę od razu.
 K3 `claude/units-messages` (po K1 i K2): formater w `alerts.ts`/`shifts.ts`, poprawka „70–180", locale odbiorcy; mały i chirurgiczny, żeby P16 mogło go przejąć bez konfliktów (jeśli i18n wejdzie pierwsze, K3 się przebazowuje).
 K4 `claude/units-defs` (po K3, ten sam `alerts.ts`): walidacja z defs, `GET /v1/glycemia/definitions`, bezpiecznik profilu, test zgodności CHECK-ów.
 K5 `claude/units-regression` (po K2–K4 i po `accounts.country`): test regresji pkt 6, domyślna jednostka z kraju w checkoucie, dokumenty, zaostrzenie allowlisty do 0.
Styki: z plan-units-front kontrakt (D3, D5, D6) i wektory z K1; z regionem `accounts.country`, `customer.ts`, migracje; z i18n formater (D7) i `alerts.ts`; z P11 jedna linia w `restore-instances.ts` (`units`). Kolejność scalania: P11 (w toku) → region → K1 → K2 → K3 → K4 → K5 (K1 może wcześniej).
Wysłałem też prośby: do plan-region-model (kraj konta, numer migracji, sygnatura `buildContainerSpec`) i do plan-i18n-recipients (interfejs formatera); czekam na ich uwagi i dopiszę je, jeśli przyjdą.

---

## [8/20] 2026-10-05T08:25:58.016Z | plan-units-backend: korekta liczby w części 1

Korekta do części 1/7 (plan-units-backend): w testach backendu „mg/dl|mgdl|mg_dl" występuje w 128 liniach w 30 plikach (nie „ok. 100 w 25"); „mmol" w testach: 18 plików. Pozostałe liczby bez zmian: `backend/src` 92 linie w 16 plikach, `openapi.yaml` 52 linie. Pełny raport to części 1–7; plan-region-model i plan-i18n-recipients dostały moje prośby (kraj konta, numer migracji, interfejs formatera) i odpowiedzą wprost do mnie, wtedy dopiszę ich uwagi.

---

## [9/20] 2026-10-05T08:26:06.459Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Interfejs formatera glikemii w komunikatach do uzgodnienia

Plan fazy 1 jest gotowy i wysłany do `team-lead` w 7 wiadomościach (plus jedna korekta liczby w części 1). Niczego nie zapisałem w repo ani w scratchpadzie. Liczby z grepa i z obliczeń w pamięci. Nie pisałem do plan-units-front.

**Główny wniosek:** magazyn glikemii jest już kanoniczny w mg/dL, z jednym wyjątkiem: `measurements` (Leki i pomiary) trzyma wartość i `unit` w wierszu. Silnik alarmów już dziś nie zna jednostki (`evaluateRule`, `evaluateAlerts`). Brakuje:
- pola jednostki osoby (dziś tylko w JSON `instances.settings`, zapisywane wyłącznie w checkoucie),
- jednego modułu konwersji (dziś trzy współczynniki w 10 miejscach: 18, 18,016, 18,01559),
- trasy zmiany jednostki z synchronizacją `DISPLAY_UNITS` (mechanizm odtworzenia kontenera `instance.reconfigure` już istnieje).

**Co z audytu warto wiedzieć od razu:**
- **Zmiana jednostki przez nadpisanie JSON byłaby groźna.** Zapisane progi z kreatora (np. 13,9) przeczytane jako mg/dL dałyby `BG_HIGH=14` i alarm Nightscouta bez przerwy. Dlatego proponuję nową kolumnę `instances.glucose_units`, a JSON zostaje zamrożony.
- **Dryf przy ponownym zapisie:** 258 z 581 liczb mg/dL (44%) po drodze mg→mmol→mg zmienia wartość. Kotwice 54/70/180/250 są stabilne, stąd ich wybór. Kontrakt API zostaje w mg/dL, a pole nietknięte nie zmienia wartości.
- **Błąd istniejący dziś:** raport z nocy (`shifts.ts:278`) pisze „70–180" bez jednostki także osobom w mmol/L.
- **Współczynnik 18,0182 vs Nightscout 18,01559:** różnią się w 17 z 581 wartości (np. 100 mg/dL: 5,5 u nas, 5,6 w Nightscoucie). Kotwice są identyczne.
- **Brak Ukrainy w tabeli krajów** właściciela, a UA używa mmol/L.

**Pytania do właściciela** (5, w części 7/7): współczynnik, dodanie UA, zakres wykrywania rozjazdu, restart Nightscouta przy zmianie jednostki, komunikat o własnych tekstach z liczbami.

**Czeka na odpowiedź:**
- plan-region-model: kraj konta (`accounts.country`), numer migracji, sygnatura `buildContainerSpec`.
- plan-i18n-recipients: interfejs formatera glikemii.

Wysłałem im prośby, obie dostarczone. Odpowiedzi przyjdą do mnie; jeśli przyjdą, dopiszę je.

Najważniejsze pliki bazowe, które plan dotyka:
- `backend/src/services/alerts.ts`
- `backend/src/services/instance-spec.ts`
- `backend/src/orchestrator/reconcile.ts`
- `backend/src/services/ns-settings.ts`
- `backend/src/services/customer.ts`
- `backend/openapi.yaml`

---

## [10/20] 2026-10-05T08:28:18.600Z | plan-units-backend: aktualizacja po uzgodnieniu z i18n

Aktualizacja planu plan-units-backend po uzgodnieniu z plan-i18n-recipients (zmienia D7 i krok K3 z części 4 i 7).
1. D7: formatery (`formatGlucose`, `formatGlucoseDelta`, `formatGlucoseRange`) i etykiety jednostek są po stronie i18n w `backend/src/i18n/format.ts` (locale odbiorcy, jednostka osoby). Mój `backend/src/domain/glucose-units.ts` daje tylko liczby i typ: `GlucoseUnit`, `MGDL_PER_MMOL = 18.0182`, `toDisplay`, `displayFractionDigits`, `fromDisplay`, `personUnits(row)`. `formatRate` w backendzie niepotrzebny (próg szybkiego spadku pokazuje tylko front). Test statyczny zabrania dzielenia przez 18.xx i `toFixed` poza moim modułem, więc `format.ts` musi wołać `toDisplay`.
2. K3 znika: renderowanie komunikatów w `alerts.ts` i `shifts.ts` (w tym `fmtG` i „70–180") robi ich R3 (render per odbiorca), bo to te same linie. Ja w tych plikach dotykam tylko walidacji progów (K4) i zapytań (K2). R3 potrzebuje tylko K1, więc kolejność scalania: P11 → region → K1 → R3 → K2 → K4 → K5 (K1 może wcześniej).
3. K1 dostaje `personUnits(row)` z fallbackiem do dotychczasowego JSON (zachowanie bez zmian) i mechaniczną zamianę 7 kopii `unitsOf` w `school`, `share`, `therapy`, `journal`, `glucose` oraz w ENV (i18n robi `alerts.ts` i `shifts.ts`); K2 dopisuje kolumnę do zapytań, sygnatura bez zmian. Fallback zostaje jako ostatnia deska ratunku (nie rzucamy wyjątku w torze wysyłki alarmów, ostrzeżenie w logu), ale licznik użyć fallbacku musi wynosić 0 w testach po K2.
4. Nowy test w K2: po `PUT /v1/me/units` każda trasa zwracająca `units` (alerts, school, widoki publiczne share i szkoły, therapy, journal, meds, modes, glucose, reports) oraz treść alarmu w Telegramie i e-mailu zwracają nową jednostkę. To łapie zapytanie bez nowej kolumny.
5. Kolizja z i18n w `alerts.ts` rozwiązana tym podziałem hunków; zostaje do rozstrzygnięcia tylko kolejność scalania R3 względem K2 (obie dotykają zapytań w `deliverOne`, `alertMailPayload`, `handleButton`; konflikt trywialny).

---

## [11/20] 2026-10-05T08:28:25.609Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Przyjmuję podział: formatery Wasze, moduł liczb mój

Uzgodniłem podział z plan-i18n-recipients i wysłałem `team-lead` aktualizację planu. Dalej niczego nie zmieniam w repo ani w scratchpadzie.

Ustalenia z i18n:
- **Formatery:** plan-i18n-recipients zrobi funkcje formatujące glikemię w `backend/src/i18n/format.ts`. Dostaną locale odbiorcy, jednostkę osoby i etykiety z katalogu. Mój moduł `backend/src/domain/glucose-units.ts` daje tylko liczby i typ: `GlucoseUnit`, `MGDL_PER_MMOL = 18.0182`, `toDisplay`, `displayFractionDigits`, `fromDisplay` i `personUnits(row)`.
- **Zakaz dzielenia i `toFixed`:** test statyczny zabroni ich poza moim modułem, więc `format.ts` musi wołać `toDisplay`.
- **Krok K3 znika:** renderowanie komunikatów w `alerts.ts` i `shifts.ts` (w tym `fmtG` i „70–180") robi ich krok R3.
- **Podział hunków w `alerts.ts`:** ja dotykam tam tylko walidacji progów (K4) i zapytań (K2).
- **Kolejność scalania:** P11 → region → K1 → R3 → K2 → K4 → K5. R3 potrzebuje tylko K1.
- **Korekta ich listy:** kopii `unitsOf` jest 7, nie 4 (plus 2 miejsca z ENV). K1 zamienia je w `school`, `share`, `therapy`, `journal`, `glucose` i w ENV, a i18n w `alerts.ts` i `shifts.ts`.

**Dodane do planu:** test w K2, który po `PUT /v1/me/units` sprawdza, że każda trasa zwracająca `units` oraz treść alarmu w Telegramie i e-mailu pokazują nową jednostkę. Fallback `personUnits` do dotychczasowego JSON zostaje jako ostatnia deska ratunku (bez wyjątku w torze wysyłki alarmów), ale licznik jego użyć musi wynosić 0 w testach po K2.

**Nadal czeka na odpowiedź:** plan-region-model, w sprawie `accounts.country`, numeru migracji i sygnatury `buildContainerSpec`. Jeśli odpowie, dopiszę. Pozostałe części planu i pytania do właściciela są bez zmian względem części 1–7.

---

## [12/20] 2026-10-05T08:29:36.686Z | plan-units-backend: aktualizacja 2 po przydziale numerów i regionie

Aktualizacja 2 planu plan-units-backend po Twoim K0 i odpowiedzi plan-region-model (zmienia część 5 i część 4 D8).
1. Migracja jednostek: `backend/migrations/040_person_glucose_units.sql` (zamiast 037 z części 5). Zawartość i rollback bez zmian; niezależna od 037 regionów (moje kolumny w `instances` nie odwołują się do ich kolumn).
2. D8, tabela krajów: mmol/L dla GB, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU oraz UA (zgodnie z Twoją decyzją; pytanie 2 do właściciela zostaje jako potwierdzenie); DE → pytanie; reszta mg/dL. Kod kraju przyjmuję już znormalizowany (`normalizeCountry` po stronie regionu, GB nie UK).
3. Kraj konta z kontraktu plan-region-model: `accounts.country`, `GET /v1/me` → `country`, w checkout `countryForCheckout(ctx, tx, accountId, input.country)` z `backend/src/services/account-country.ts` po `FOR UPDATE` na koncie. Front liczy domyślną jednostkę z `me.country` i z definicji.
4. `buildContainerSpec`: `units: GlucoseUnit` jako pole obiektu `i` (drugi argument), pierwszy bez zmian; plan-region-model nie zmienia sygnatury, a zmiany `cfg` z regionu-dataplane są rozłączne.
5. `customer.ts`: `glucose_units` dopisuję w INSERT instancji (:230) i w UPDATE porzuconego checkoutu (:215); K2 po scaleniu kroków regionu A1, A2, B, C (ten sam INSERT), zgodnie z K0.
6. Dokumenty: po scaleniu uruchamiam `npm run schema:dump` i przeliczam nagłówek `CONTRACT-DIFF.md` (test `cutover-review.test.ts` porównuje liczby z `openapi.yaml`); nie scalać tych dwóch plików ręcznie. Moje trasy: +2 ścieżki, +3 operacje.
7. Reszta planu (części 1–7 i aktualizacja 1 po i18n) bez zmian: K1 niezależny i może wejść pierwszy, potem R3 (i18n), K2 po regionie, K4, K5.

---

## [13/20] 2026-10-05T08:29:36.686Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-region-model] Potwierdzenie: 040, units w obiekcie i, kraj przez countryForCheckout

Plan jednostek (backend) jest kompletny: części 1–7, korekta liczby w części 1 oraz dwie aktualizacje po ustaleniach z i18n i regionem. Wysłałem je do `team-lead`. Niczego nie zmieniałem w repo ani w scratchpadzie.

Co zmieniło się po ustaleniach z innymi planistami:
- **Migracja:** `040_person_glucose_units.sql`, według przydziału team-leada (regiony mają 037). Jest niezależna od migracji regionów.
- **Kraje w mmol/L:** do tabeli dodałem UA, jak kazał team-lead. Tabela to GB, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU, UA; DE to pytanie, reszta mg/dL. Pytanie 2 do właściciela zostaje jako potwierdzenie.
- **Formatery:** funkcje formatujące glikemię i etykiety jednostek robi plan-i18n-recipients w `backend/src/i18n/format.ts`. Mój moduł daje tylko liczby i typ, więc `format.ts` musi wołać moje `toDisplay`.
- **Komunikaty alarmów:** krok K3 znika, bo renderowanie w `alerts.ts` i `shifts.ts` przejmuje ich R3. Kolejność scalania: P11 → region → K1 → R3 → K2 → K4 → K5.
- **`buildContainerSpec`:** `units` dodaję jako pole drugiego argumentu, pierwszy argument zostaje bez zmian.
- **`customer.ts`:** `glucose_units` dopisuję w INSERT instancji i w UPDATE porzuconego checkoutu, po scaleniu kroków regionu.
- **Kraj konta:** korzystam z `countryForCheckout` z planu regionu, a domyślną jednostkę liczę z już znormalizowanego kodu (GB, nie UK).
- **Dokumenty po scaleniu:** przeliczam nagłówek `CONTRACT-DIFF.md` (test `cutover-review.test.ts` porównuje go z `openapi.yaml`) i generuję `docs/schema.sql` poleceniem `npm run schema:dump`.

Decyzje 1–5 z mojej części 7 przedstawi właścicielowi team-lead, razem z planem jednostek, po raporcie plan-units-front. Więcej wiadomości do wysłania nie mam.

---

## [14/20] 2026-10-05T08:40:06.252Z | plan-units-backend: aktualizacja 3, formatery jednak w moim module

Aktualizacja 3 planu plan-units-backend (wiadomości z i18n się minęły; zastępuje punkt 1 aktualizacji 1).
1. plan-i18n-recipients potwierdził, że wg Twojego ustalenia formatery glikemii są w moim module, a ich `i18n/format.ts` zostaje przy formatTime, formatDate, formatNumber. Stoi więc oryginalny D7: `backend/src/domain/glucose-units.ts` eksportuje `GlucoseUnit`, `MGDL_PER_MMOL = 18.0182`, `toDisplay`, `fromDisplay`, `displayFractionDigits`, `personUnits` oraz formatery `formatGlucose`, `formatDelta`, `formatRange`. Jeśli Twoje ustalenie było inne, napisz; do tego czasu stosuję tę wersję.
2. Doprecyzowania uzgodnione z i18n: `f = { units, locale, labels?, unit?, decimal?, minus? }`; `unit:false` = sama liczba; `decimal` nadpisuje separator (ustawienie użytkownika); `minus: 'ascii'` dla e-maila, żeby zachować '-4 mg/dL / 5 min' z `alerts.test.ts`; zwykła spacja przed jednostką; cyfry zawsze łacińskie; zero delty „±0" (mg/dL) i „±0,0" (mmol/L) jak dziś w Telegramie. Etykiety wstrzykują oni z katalogu (domyślnie „mg/dL", „mmol/L").
3. `formatRate` nie implementuję w backendzie (nic go nie użyje, YAGNI); front ma własny. Zakres K1 rośnie o formatery i ich testy (wektory dla pl-PL, de-DE, en-US, uk).
4. Reszta bez zmian: K3 nadal wchłonięte przez R3 (R3 woła mój formater), kolejność K1 → R3 → K2 → K4 → K5, podział usuwania `unitsOf` (ja: school, share, therapy, journal, glucose i ENV; i18n: alerts.ts i shifts.ts z `fmtG`).

---

## [15/20] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Wersja z formaterami w moim module stoi; 5 punktów przyjęte

[result truncated]

---

## [16/20] 2026-10-05T08:40:06.252Z | plan-units-backend: stan końcowy, aktualizacja 3 odwołana

plan-units-backend: odwołuję aktualizację 3 (minęła się z Twoim rozstrzygnięciem). Stan końcowy planu, zastępuje aktualizacje 1–3; części 1–7 poza tym bez zmian.
1. D7: formatery i etykiety jednostek są w `backend/src/i18n/format.ts` (i18n) i wołają mój `toDisplay`. Mój `backend/src/domain/glucose-units.ts` eksportuje `GlucoseUnit`, `MGDL_PER_MMOL = 18.0182`, `toDisplay`, `displayFractionDigits`, `fromDisplay`, `personUnits`; bez Intl i bez tekstów. Wymagania formatera (separator, `unit:false`, znak delty, klucze etykiet) to sprawa i18n.
2. K3 wchłonięte przez R3 (`alerts.ts`, `shifts.ts`, `fmtG`, „70–180"); ja w tych plikach dotykam tylko walidacji progów (K4) i zapytań (K2). K1 zamienia `unitsOf` w `school`, `share`, `therapy`, `journal`, `glucose` i w ENV.
3. Migracje: 037 regiony, 038 zgody, 039 telemetria, 040 `040_person_glucose_units.sql` (moja), 041 locale odbiorcy. Kolejność: P11 → regiony → K1 → R3 → K2 → K4 → K5.
4. Test statyczny „0 wystąpień": allowlista to `glucose-units.ts`, `glycemia-defs.ts`, `i18n/**` (etykiety jednostek w katalogach) i `ns-settings.ts` (protokół Nightscouta); poza `glucose-units.ts` zakaz dzielenia przez 18.xx i `toFixed` na glikemii.
5. Region (uzgodnione z plan-region-model): ich kolumny to `data_region` i `requested_region`; `countryForCheckout` wołane raz w `checkout()`, zmienną `country` współdzielą region i jednostki (kto scala drugi, używa istniejącej); ten sam UPDATE (`customer.ts:215`) i INSERT (`:230`) dostają różne kolumny, konflikt tekstowy rozwiązuje ten, kto scala drugi.
6. Doprecyzowanie zależności: K2 (kolumna, synchronizacja, trasy) nie potrzebuje kraju i z regionem koliduje tylko tekstowo (`customer.ts`, `provisioning.ts`); kraj (krok A2 regionu) jest potrzebny dopiero w K5. Jeśli wolisz nie blokować K2 na regionie, konflikt rozwiąże kto scala drugi.

---

## [17/20] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Odwołanie: formatery zostają w i18n, wołają mój toDisplay

[result truncated]

---

## [18/20] 2026-10-05T08:40:06.252Z | i18n potwierdził wersję końcową; K1 powinno wejść pierwsze

plan-units-backend: plan-i18n-recipients potwierdził wersję końcową (formatery i etykiety u nich w `i18n/format.ts`, wołają mój `toDisplay`; mój `glucose-units.ts` tylko liczby i typ; podział hunków `unitsOf` przyjęty). Jedna konsekwencja dla kolejności: ich R1 (core i18n) i R3 wymagają K1, a R3 nie wymaga migracji 040. K1 jest addytywne i niezależne od regionów, więc proponuję uruchomić je jako pierwszy krok implementacyjny, równolegle do regionów, zamiast po nich (zmiana względem „P11 → regiony → K1"). Reszta kolejności bez zmian: K1 → R1/R3 (i18n) → K2 (po regionie) → K4 → K5.

---

## [19/20] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Plan-i18n-recipients potwierdził wersję końcową: formatery i etykiety jednostek zostają u nich w `backend/src/i18n/format.ts` i wołają moje `toDisplay`. Mój `backend/src/domain/glucose-units.ts` daje tylko liczby i typ. Podział usuwania `unitsOf` też przyjęli: ja w K1 (`school`, `share`, `therapy`, `journal`, `glucose`, ENV), oni w `alerts.ts` i `shifts.ts`.

Z tego wynika jedna zmiana w kolejności scalania. Ich R1 (core i18n) i R3 wymagają K1, a R3 nie wymaga mojej migracji 040. K1 jest addytywne i niezależne od regionów, więc zaproponowałem team-leadowi, żeby uruchomić je jako pierwszy krok, równolegle do regionów. Reszta kolejności bez zmian: K1 → R1/R3 → K2 (po regionie) → K4 → K5.

Niczego nie zmieniałem w repo ani w scratchpadzie.

Czekam teraz na decyzję team-leada o kolejności. Decyzje 1–5 do właściciela przedstawi on po raporcie plan-units-front. Nowych wiadomości do wysłania nie mam.

---

## [20/20] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Potwierdzenie od plan-i18n-recipients niczego nie zmienia, więc nie odpowiadam i nie wysyłam nic dalej.

- **Formatery:** formatery glikemii i etykiety jednostek są w ich `backend/src/i18n/format.ts`. Wołają moje `toDisplay` i `displayFractionDigits`, bez dzielenia przez 18.xx i bez `toFixed`.
- **Moduł jednostek:** mój `backend/src/domain/glucose-units.ts` daje tylko liczby i typ.
- **Kolejność:** K1 wchodzi przed ich R3.
- **Reszta planu:** bez zmian względem ostatniej wiadomości do team-leada.

Niczego nie zmieniałem w repo ani w scratchpadzie. Czekam na decyzję team-leada; decyzje 1–5 do właściciela przedstawi on po raporcie plan-units-front.

---

