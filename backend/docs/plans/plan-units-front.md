# plan-units-front: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 12

---

## [1/12] 2026-10-05T08:40:06.252Z | plan-units-front część 1/9: stan w repo

Część 1/9 – plan-units-front: stan w repo (zakres frontowy; wt-deploy 6dc6de3; tylko odczyt, grep i arytmetyka awkiem, nic nie zapisano)
1. „mg/dL|mg/dl|mgdl” w app/src+e2e: 374 wystąpienia w 58 plikach. Produkcja 184 w 25 (api/types.ts 37, głównie literał wire; StepNightscout 20; lib/instanceSettings 20; WizardContext 17; instanceErrors 12; medsModel 12; model.ts 8; modesModel 7; medsRules 7; reszta po 1–6), atrapa API 34 w 9 (mockApi.ts 13), locale JSON 27 + CONTRACT.md 9, testy 120 w 20 plikach. Wystąpień „mmol” w produkcji bez atrapy: 158 w 19 plikach (rozgałęzienia, etykiety, mmol/mol).
2. Grep „mg/dL” nie widzi progów wpisanych bez jednostki: shareText.ts („<54”, „70–180”, „poniżej 54”), journalText.ts (9 napisów „poniżej 70”, „> 180”), previews/text.ts (3 tablice pasm), mealsText.ts („+20 mg/dL”), locale JSON (is_err_threshold_order, th_bar_alt, l2_vis_alarm_p, units_*), Landing.tsx:63,116. Razem ok. 40 napisów, z czego ok. 18 bez żadnej jednostki.
3. Przeliczenie: ok. 14 niezależnych implementacji i 3 stałe. 18,016 (model.ts:29, medsRules.ts:8, mock/journal.ts:287), 18,01559 (instanceSettings.ts:12, backend ns-settings.ts:10; to stała Nightscouta, potwierdzona w jego lib/constants.json) i goły „/ 18” (modesModel.ts:24, TeacherPage.tsx:30, AlertsPage.tsx:57, backend alerts.ts:133). 18,0182 nie ma nigdzie, a CONTRACT.md:219 pisze „ujednolicone”. Dwie różne funkcje fmtValue: model.ts:34 (bez jednostki) i TeacherPage.tsx:29 (z jednostką, mg/dL bez zaokrąglenia).
4. Kanon na sztywno, rozsiany: skala 40–300 i kolor 70/180 (model.ts:32,51), osie i pasma (TodayChart:84-190, ReportsPage:190-249, SharedViewPage:152-246), listy (AlertsPage:41 krok 5/10, SchoolPage:33-34, modesModel:60-62), zakresy (TherapyPage:151-173, medsRules:27-28, instanceSettings:18-26).
5. Częściowo zrobione: kontrakt kanoniczny (wartości mg/dL + units w 14 DTO), większość ekranów pokazuje mmol/L z przecinkiem języka. Listy powstają z zakresów serwera, ale w kroku mg/dL, więc w mmol/L są „ogony” (dziś 3,1 3,3 3,6 3,9 4,2 4,4 4,7 5,0 5,3 5,5). Brak: zmiany jednostki po utworzeniu osoby (jedyne miejsce to kreator), domyślnej z kraju (kreator ma 'mgdl' na sztywno, MeDto nie ma kraju), generatora list, wspólnej warstwy, testu statycznego.
6. Dyżury, Pierwsze kroki, Karta ICE: 0 wartości glikemii w kodzie frontu (Dyżury: lastReport.lines to tekst z serwera). QR koduje tylko URL z tokenem (Qr w SourcesPage), więc bez zmian; wydruk karty szkolnej to PrintCard w SchoolPage.tsx.

---

## [2/12] 2026-10-05T08:40:06.252Z | plan-units-front część 2/9: błędy i decyzje D1-D3

Część 2/9 – plan-units-front: błędy w istniejącym kodzie i decyzje (1)
Błędy niezależne od nowej pracy: (a) TherapyPage.tsx:127-177: edytor profilu w mmol/L przelicza nietknięte wartości przez tekst z jedną cyfrą (cel 100 mg/dL → „5,6” → zapis 101; ISF 50 → „2,8” → 50,4), a w mg/dL zaokrągla ISF z ułamkiem (45,5 → 46); profil trafia do Nightscouta, więc zapis bez dotykania tych pól cicho zmienia terapię – proponuję osobny mały hotfix. (b) AlertsPage.tsx:414: historia alarmów zawsze „mg/dL”. (c) SharedViewPage.tsx:164-165: osie „180/70” bez przeliczenia, plus pasma w shareText. (d) SchoolPage.tsx:90,247: separator na sztywno z 'pl' (karta i wydruk). (e) ReportsPage.tsx:185-190: w mmol/L pasmo „Wysoko” wychodzi 10,0–13,9 (181 → 10,0) i nachodzi na „W zakresie” 3,9–10,0; konsensus daje 10,1–13,9. (f) mealsText.ts:32,70 i mock raportu nocnego (bootstrap.ts:224): mg/dL niezależnie od jednostki. (g) Backend zaokrągla mean i sd do całych mg/dL (analysis.ts:171,229): podwójne zaokrąglenie.
D1. Jedna warstwa app/src/lib/glucose/ (czysty TS, 0 zależności, kod i komentarze po angielsku), jedyna stała MGDL_PER_MMOL tylko tam. Odrzucone: dopisek w lib/format.ts (miesza pieniądze i daty), sam hook React (nie działa w modelach, atrapie i testach), wspólny pakiet z backendem (ciężkie; zamiast tego wspólny plik złoty qa/golden/units.json czytany przez testy obu stron).
D2. Kształt API (do zgrania z plan-units-backend i i18n). Wejście: mgdl: number (kanon, może mieć ułamek), unit: 'mg/dl' | 'mmol' (wartości openapi; jeden typ GlucoseUnit zamiast dzisiejszych trzech: GlucoseUnits, WireUnits, GlucoseUnit), locale: string (BCP-47 odbiorcy; warstwa nie czyta globali). Wyjście formatGlucose(mgdl, unit, locale) → { text, value, unit, unitLabel, withUnit, spoken }: text = liczba z separatorem odbiorcy bez jednostki („3,9”), value = liczba po zaokrągleniu (3.9; testy, aria-valuenow), withUnit = „3,9 mmol/L” (NBSP), spoken = wersja dla czytnika ekranu. Obok formatGlucoseDelta (U+2212, zero bez znaku), toMgdl(value, unit), parseGlucoseInput(text, unit) (przyjmuje „,” i „.”).
D3. Zaokrąglanie jak w Nightscoucie: mg/dL Math.round; mmol/L Math.round(x*10)/10, zawsze jedna cyfra; mmol→mg/dL Math.round(x*K). Zaokrąglamy w kodzie, a Intl formatuje już gotową liczbę (Intl i toFixed różnie rozstrzygają remisy binarne – front i backend mogłyby się rozjechać o 0,1); cyfry łacińskie (-u-nu-latn).

---

## [3/12] 2026-10-05T08:40:06.252Z | plan-units-front część 3/9: decyzje D4-D7

Część 3/9 – plan-units-front: decyzje (2)
D4. Kanon nigdy nie jest odtwarzany z tekstu na ekranie. Z obliczeń: mg/dL → mmol/L (0,1) → mg/dL wraca do tej samej liczby tylko dla 201 z 361 wartości 40–400 (reszta ±1). Stąd „szkic pola” { tekst, origin = dokładny mg/dL }: bez edycji do API idzie origin (naprawia błąd (a), zastępuje thOrigin w kreatorze). Logika porównuje kanon, nie etykiety (66 i 67 mg/dL mają tę samą etykietę „3,7”).
D5. Generator list glucoseOptions(def, unit, locale, currentMgdl); def = { id, min, max (kanon, zwykle z serwera: AlertRuleDto.min/max, ModesDto.bounds), step: { 'mg/dl': 5|10, mmol: 0.1|0.5 }, anchors: [54,70,180,250] }. Siatka liczona natywnie w jednostce osoby na całkowitych dziesiątych; kandydat wchodzi, gdy toMgdl(x) mieści się w [min,max]; wynik = siatka + kotwice + bieżąca; <option value> zawsze kanoniczny mg/dL (testy i ciała żądań bez zmian); etykiety unikalne. Sprawdzone: 0 błędów round-trip siatki 0,1 w 3,0–50,0; zakresy wyprowadzone z kanonu odtwarzają tabelę openapi 1,1–5,5 / 2,2–8,3 / 5,6–16,6 / 6,7–33,3 przy 18, 18,016 i 18,0182. Opcji: urgent_low 2,2–3,6 → 15, low 3,1–5,5 → 25 (krok 0,1), high 7,8–22,2 → 29 (krok 0,5 + kotwice 10,0 i 13,9); fast_drop (mg/dL/min×10) w mmol/L krok 0,05 (0,10…0,30). Kotwice 54/70/180/250 ↔ 3,0/3,9/10,0/13,9 wychodzą ze zwykłego zaokrąglenia przy każdej stałej, więc wystarczy test, osobna tabela niepotrzebna.
D6. Pasma konsensusu to tabela, nie przeliczenie: <54 | 54–69 | 70–180 | 181–250 | >250 ↔ <3,0 | 3,0–3,8 | 3,9–10,0 | 10,1–13,9 | >13,9. Skala wykresów i kolor 70/180 zostają kanoniczne w mg/dL (ranges.ts); zmieniają się tylko etykiety osi i siatki oraz opisy a11y, geometria nie.
D7. Wprowadzanie: rejestr definicji pól (alarmy, tryby, szkoła, kreator bgLow…bgHigh, cele i ISF w Terapii, pomiar w Lekach), walidacja zawsze w kanonie ([20,800] w Lekach zamiast dwóch tablic), komunikaty z zakresem wyprowadzonym, heurystyka złej jednostki (mmol ≥ 50, mg/dL < 20) zostaje. Zasada „nie zaokrąglamy po cichu”: mmol/L z więcej niż jednym miejscem po przecinku to błąd (jak dziś w Lekach; nowość w kreatorze, pytanie 5).

---

## [4/12] 2026-10-05T08:40:06.252Z | plan-units-front część 4/9: decyzje D8-D11

Część 4/9 – plan-units-front: decyzje (3)
D8. a11y: hook useGlucoseFormat(unit) (nie „useGlucose” – ta nazwa jest zajęta w hooks.ts) wiąże localeOf(i18n.language); komponent <GlucoseValue>: liczba + skrócona jednostka (aria-hidden) + wersja słowna sr-only (wzorzec PersonCard.valueSr); w dużych kartach (nauczycielka, /v/) jednostka mniejszym fontem. Nazwy słowne per język z Intl.PluralRules (Intl style:'unit' nie zna mg/dL ani mmol/L); gdzie je trzymać – do ustalenia z plan-i18n-mechanism, do P16 w lib/glucose/labels.ts. Skróty „mg/dL” i „mmol/L” zostają we wszystkich językach.
D9. Wybór jednostki: wspólny UnitPicker (RadioGroup; id #units-mgdl i #units-mmol zostają, bo trzyma je e2e) w kreatorze (krok 3) i w ustawieniach osoby (nowy wiersz w NightscoutPrefs.tsx, karta „Osoby”, GET/PUT /v1/me/instance/preferences). Kreator: domyślna z defaultUnitFor(country) wg tabeli z zadania; DE → bez preselekcji i wymagany wybór; brak kraju → mg/dL. Istniejąca osoba: dialog potwierdzenia (progi i moment alarmu bez zmian; restart Nightscouta wg planu backendowego; własne teksty z liczbami w Pakiecie szkolnym i Karcie ICE NIE są przeliczane), stan unitsSync (applying/synced/drift/failed) i baner przy rozjeździe z Nightscoutem. „Pomoc”: strony nie ma (an_help to mailto:), więc wpis FAQ + link z wiersza; odrzucona nowa strona Pomocy. Backend bez pola → wiersz ukryty (wzorzec „Older backends: missing”).
D10. Atrapa: updateInstancePrefs({units}) zmienia instance.settings.units i przechodzi applying → synced (jak provisioning); progi w bazie atrapy zostają w mg/dL, więc „moment alarmu bez zmian” wynika z konstrukcji; scenariusze ?mock=…,mmol i mixed-units; teksty atrapy (bootstrap.ts:224, CSV journal.ts:287-290) i stałe przez warstwę.
D11. Test statyczny: test grepujący jako bramka (lib/glucose/noHardcodedUnits.test.ts; w CI już biega npx vitest run), reguła ESLint (no-restricted-syntax, bez nowych zależności) dopiero na końcu, dla edytora. Powód: ESLint nie widzi JSON-ów ani liczb w prozie, a przy migracji równoległej trzeba „ratchetu” (baseline per plik; liczby tylko maleją, test pada też gdy spadły bez aktualizacji; na końcu 0). Reguły: R1 napisy mg/dL i mmol/L (bez komentarzy; także JSON i JSX), R2 stałe 18/18,016/18,0182/18,01559 jako mnożnik lub dzielnik, R3 liczby 54/69/70/180/181/250 w plikach tekstów (poza „%”), R4 na końcu literały 'mmol'/'mg/dl' poza warstwą i types.ts. Zakres app/src/** (ts, tsx, json); wyjątki z uzasadnieniem w danych testu: warstwa, api/types.ts (enum wire), ketony („mmol/L”) i HbA1c („mmol/mol”) w medsRules.ts, testy i e2e. Autotest: podrzucone naruszenia muszą zostać wykryte.

---

## [5/12] 2026-10-05T08:40:06.252Z | plan-units-front część 5/9: pliki i schemat

Część 5/9 – plan-units-front: pliki i schemat (3, 4)
3. NOWE (19; kod i komentarze po angielsku): lib/glucose/{convert,units,format,ranges,fields,options,labels,index}.ts (stała i zaokrąglanie; typ, etykiety, defaultUnitFor; formatowanie; pasma i skala wykresów; rejestr definicji, walidacja, szkic z origin; generator; nazwy słowne; eksporty), lib/glucose/useGlucoseFormat.tsx (hook i <GlucoseValue>), features/account/live/UnitPicker.tsx (wybór jednostki), UnitChangeDialog.tsx (potwierdzenie i stan synchronizacji), testy (convert, format, options, fields, units, noHardcodedUnits, unitsEquivalence) i e2e/units.spec.ts.
ZMIENIANE (ok. 50). Konwersja masowa nie codemodem (kontrakty różne: z jednostką lub bez, 'pl' na sztywno), tylko „shim-first”: najpierw implementacje fmtValue, fmtDelta, fmtGlucose, glucoseMgdl, toMgdl, mgdlToDisplay zamieniamy na wywołania warstwy bez zmiany sygnatur (stała i zaokrąglenia zmieniają się w jednym miejscu), potem migracja wywołań ekran po ekranie i usunięcie shimów.
- API i atrapa (11): api/types.ts (jeden GlucoseUnit; units i unitsSync w prefs), medsRules.ts (reguły z kanonu), CONTRACT.md (sekcja jednostek, korekta wiersza 12), mock/{mockApi, bootstrap, seed, glucose, journal, analysis, alerts, modes, care}.ts.
- Modele (6): lib/instanceSettings.ts (delegacja, zakresy wyprowadzane), live/model.ts, modesModel.ts, medsModel.ts, medsForms.ts, TeacherPage.tsx (fmtValue).
- Ekrany (ok. 20): Today, TodayChart, PersonCard, Journal, Meals, Reports (pasma), Therapy (podgląd i edytor z origin), Alerts (opcje, historia), Modes, School (opcje, locale, wydruk), Teacher, SharedView (osie, kropki), Meds (MedsDialogs, MedsPage), NightscoutPrefs (wiersz jednostki), kreator (WizardContext, StepNightscout, instanceErrors, buildCheckout).
- Teksty (ok. 12, ręcznie, placeholdery {low}, {high}, {v}): text, alertsText, mealsText, shareText, journalText, previews/text, nsText (+dialog), schoolText i iceText (notka o własnych tekstach), locales/{en,pl,de}.json (klucze EN+PL+DE, posortowane – wymaga tego locales.test.ts), Landing.tsx (+ wpis FAQ). Istniejące testy: 20 plików (120 trafień), większość asercji mg/dL zostaje.
4. Schemat: front bez migracji. Ostatnia w backend/migrations to 036_onboarding.sql (034 nie istnieje – luka); w 94 sprawdzonych refach (lokalne i origin, git ls-tree) nie ma 034 ani 037+. Migracje z rollbackiem (komentarz down) i istniejące dane (nic nie usuwamy, wartości zostają w mg/dL) należą do planu backendowego; front czeka na pola z S2–S3 (część 9).

---

## [6/12] 2026-10-05T08:40:06.252Z | plan-units-front część 6/9: testy i kryteria

Część 6/9 – plan-units-front: testy i kryteria akceptacji (5)
Uruchomienie: cd app && npx tsc -b --noEmit && npm run lint && npx vitest run && npm run e2e (CI robi pierwsze trzy; e2e tylko lokalnie).
- convert.test: kotwice 54/70/180/250 ↔ 3,0/3,9/10,0/13,9 w obie strony; własność po 20–600 mg/dL (wynik zawsze ^\d+[.,]\d$, bez „ogonów” typu 3,8000000000000003, monotoniczność); snapshot całej tabeli 20–600 w pl i en (581 wierszy: każda zmiana stałej lub zaokrąglenia robi czerwony diff).
- format, options, fields, units: oba układy × pl/en/de (minus, zero, NBSP, spoken); dla każdej definicji zakres, kotwice, unikalne etykiety, kanoniczne wartości całkowite, round-trip siatki, bieżąca 66 mg/dL → „3,7” bez zmiany po zapisie, zakresy wyprowadzone = tabela openapi; parse („,” i „.”, 2 miejsca → błąd, zła jednostka); szkic bez edycji = ten sam mg/dL; defaultUnitFor (UK, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU → mmol; DE → pytanie; reszta i brak → mg/dL).
- unitsEquivalence.test.tsx (frontowy odpowiednik pkt 6): Powiadomienia, Tryby, Szkoła, Terapia, Leki w obu jednostkach – ten sam wybór kanoniczny daje identyczne ciało żądania (spy), zapis bez edycji nic nie zmienia, zastrzeżenia nadal renderowane. Sam moment alarmu rozstrzyga backend (plan backendowy).
- e2e/units.spec.ts na ?mock=active,mmol: trasy osoby (Dziś … Terapia, Leki, /v/, /s/, wydruk) bez /mg\/dL/i w tekście strony (i odwrotnie bez /mmol/ dla mg/dL), wybór „3,9” zapisuje 70 w bazie atrapy (helper mockDb), zmiana jednostki w Osobach (potwierdzenie → applying → synced, progi bez zmian), kreator z domyślną z kraju i DE; a11y.spec.ts i scripts/audit.mjs (390/1440 px) z trasami mmol.
- Kryteria: „0 mg/dL na sztywno” = baseline testu statycznego 0 (krok K7); „osoba w mmol/L widzi wszystkie ekrany” = e2e + reguły R1–R3; „przełączenie nie zmienia momentu alarmu” = unitsEquivalence + atrapa z progami kanonicznymi po stronie frontu, silnik po stronie backendu.

---

## [7/12] 2026-10-05T08:40:06.252Z | plan-units-front część 7/9: ryzyka i czego nie zrobię

Część 7/9 – plan-units-front: ryzyka i czego świadomie nie zrobię (6)
R1 zły próg po przeliczeniu (dane zdrowotne): jedna warstwa, kanon nigdy z tekstu, snapshot tabeli, unitsEquivalence; każdy PR „listy i pola” czyta druga osoba.
R2 stała: przy 18,0182 osiem z 361 wartości 40–400 mg/dL (2,2%) wyświetla się o 0,1 inaczej niż w Nightscoucie osoby (100 → 5,5 u nas, 5,6 w Nightscoucie; 109 → 6,0 / 6,1; 300 → 16,6 / 16,7); 54/70/180/250 są identyczne przy każdej stałej; przy 18,016 różni się 1 wartość, przy 18 – 38 (10,5%). Zauważą to osoby porównujące obie aplikacje (pytanie 1).
R3 dryf nietkniętych wartości (Terapia, kreator): szkic z origin i test „zapis bez edycji”.
R4 podwójne zaokrąglenie mean i sd (backend: całe mg/dL): ±0,1 mmol/L w ok. 14% wartości (prośba S4).
R5 regresje wizualne: napisy w mmol/L są dłuższe (karty osób, oś AGP w kolumnie 32 px, duża karta nauczycielki i /v/ – „250 mg/dL ↗” przy 3,5 rem na 390 px już się zawija); wykryjemy w audit.mjs 390 px z mmol i noHorizontalOverflow w e2e.
R6 konflikty z równoległą pracą: api/types.ts, CONTRACT.md, mock/* (mockApi.ts ma 3424 linie), locales/*.json (sortowane klucze), *Text.ts (P16 je przebuduje), e2e/helpers.ts – małe PR-y, klucze JSON w ostatnim commicie, teksty po uzgodnieniu z plan-i18n-mechanism.
R7 zmiana jednostki przy aktywnych alarmach (restart Nightscouta): decyzja backendu, front mówi o tym w dialogu. R8 liczby w tekstach własnych (szkoła, ICE) w starej jednostce: notka i ostrzeżenie w dialogu, bez konwersji.
R9 test statyczny – fałszywe trafienia i przeoczenia: baseline, autotest, wyjątki z uzasadnieniem. R10 sessionStorage kreatora (gh-wizard-v2) trzyma 'mgdl': normalizacja przy odczycie, id #units-mgdl zostają.
Nie zrobię: konwersji tekstu wolnego; zmian silnika alarmów, CSV i komunikatów backendu; nadpisania jednostki per widz (każda osoba w swojej, także na jednym koncie); drugiej jednostki na widokach publicznych (pytanie 6); zmian GMI (zostaje %), HbA1c w mmol/mol i ketonów; Pierwszych kroków i Dyżurów (0 glikemii); nowej strony Pomocy; nowych zależności (Intl wystarcza).
Zastrzeżenie „to nie wyrób medyczny”: konwersje go nie ruszają, unitsEquivalence pilnuje istniejących (Powiadomienia, notka Terapii, stopki widoków publicznych, stopka serwisu). Do wiadomości: Dziś, Leki, Tryby i Dyżury nie mają własnego zastrzeżenia ekranu, tylko stopkę serwisu.

---

## [8/12] 2026-10-05T08:40:06.252Z | plan-units-front część 8/9: kontrola ręczna i pytania

Część 8/9 – plan-units-front: kontrola ręczna (6, c.d.) i pytania do właściciela (7)
Ręcznie na produkcji, osoba testowa w mmol/L: 1) Dziś, Dziennik, Raporty (pasma 3,0 / 3,8 / 3,9 / 10,0 / 10,1 / 13,9), Posiłki, Powiadomienia (progi, historia), Tryby, Pakiet szkolny (karta, /s/, wydruk), Udostępnianie (/v/), Terapia, Leki: nigdzie „mg/dL”. 2) Porównaj 3–5 odczytów z Nightscoutem tej osoby (w tym 100 mg/dL). 3) Terapia: edytor, zapis bez zmian – profil w Nightscoucie identyczny. 4) Wybierz próg „3,9”: alarm ma mieć 70 mg/dL. 5) Test alarmu na Telegram i e-mail w mmol/L. 6) Zmiana jednostki tam i z powrotem: progi bez zmian, stan „zsynchronizowane”. 7) PL i EN (przecinek i kropka), czytnik ekranu czyta jednostkę. 8) Szerokość 390 px: karta nauczycielki, /v/, AGP.
Pytania (z rekomendacją):
1) Stała: 18,0182 (z zadania) czy 18,01559 (Nightscout i dzisiejszy backend)? Różnica jest widoczna w 8 z 361 wartości (100 mg/dL: 5,5 u nas, 5,6 w Nightscoucie); progi 54/70/180/250 bez różnicy. Rekomendacja: 18,01559, jedna stała w froncie i backendzie (zgodność z tym, co osoba widzi w Nightscoucie).
2) Domyślne progi nowej osoby: dziś kreator zostawia domyślne Nightscouta 55/80/180/260 (w mmol/L 3,1/4,4/10,0/14,4 – „ogony”). Czy nowe instancje mają dostać jawnie 54/70/180/250 (3,0/3,9/10,0/13,9)? Rekomendacja: tak, w obu jednostkach, jedna tabela domyślnych (wymaga zmiany provisioningu po stronie backendu).
3) Tabela krajów z zadania nie ma Ukrainy (rynek startowy; kraje b. ZSRR używają mmol/L), Węgier, Szwajcarii ani Nowej Zelandii. Dopisać UA, HU, CH, NZ, IS i kraje bałtyckie? DE: bez domyślnej i wymagany wybór; kraj nieznany: mg/dL. Rekomendacja: dopisać.
4) Zmiana jednostki istniejącej osoby: dialog z potwierdzeniem (progi i alarmy bez zmian; Nightscout zostanie krótko zrestartowany; liczby w tekstach własnych nie są przeliczane)? Rekomendacja: tak, plus stała notka przy polach tekstowych Pakietu szkolnego i Karty ICE.
5) mmol/L z więcej niż jedną cyfrą po przecinku (3,85) w kreatorze: odrzucać z komunikatem czy zaokrąglać do 3,9? Dziś kreator wysyła, co wpisano, a backend zaokrągla do całych mg/dL (3,85 → 69). Rekomendacja: odrzucać (nigdy po cichu).
6) Widoki publiczne (nauczycielka, link dla lekarza, ICE): tylko jednostka osoby czy też druga drobnym drukiem („5,5 mmol/L · 99 mg/dL”)? Rekomendacja: tylko jednostka osoby (jak w zadaniu), druga jako opcja raportu dla lekarza później.

---

## [9/12] 2026-10-05T08:40:06.252Z | plan-units-front część 9/9: kroki i punkty styku

Część 9/9 – plan-units-front: kroki implementacji (8) i punkty styku
Kroki (każdy na osobnej gałęzi od main, np. claude/units-front-k1):
K0 (opcjonalnie, od razu, niezależnie): hotfix błędu (a) – edytor Terapii ze szkicem z origin + test; mały PR bez warstwy.
K1 warstwa i bramka: lib/glucose/*, testy, snapshot, test statyczny z baseline (przechodzi dziś), scenariusze atrapy mmol i mixed-units; bez zmian UI. Można zacząć przed odpowiedzią na pytanie 1 (stała w jednym miejscu, snapshot odświeżamy po decyzji). Scalić pierwszy.
K2 podmiana pod spodem (shim-first): jedna stała i zaokrąglenia, instanceSettings i medsRules delegują do warstwy, poprawka 20 testów; baseline spada.
K3 ekrany tylko do odczytu i publiczne: Dziś, wykres, karta, Dziennik, Posiłki, Raporty (pasma), Terapia (podgląd), /v/, /s/, wydruk, historia alarmów. Dwóch agentów równolegle (monitoring | opieka i widoki publiczne).
K4 listy i pola (ryzykowne, osobne PR-y z drugą osobą przy recenzji): Powiadomienia, Tryby, Szkoła, Terapia-edytor (jeśli nie K0), Leki; rejestr definicji; unitsEquivalence.
K5 wybór jednostki: UnitPicker, wiersz w Osobach z dialogiem i unitsSync, kreator (domyślna z kraju, DE, progi przez warstwę), atrapa updateInstancePrefs. Zależy od planu backendowego (S2, S3) i plan-region-model (S6); do czasu pola z backendu wiersz ukryty.
K6 teksty: placeholdery w plikach tekstów i JSON, Landing i FAQ, klucze EN/PL/DE; równolegle z K3/K4, po uzgodnieniu z plan-i18n-mechanism.
K7 zamknięcie: macierz e2e, audit/shots, baseline do 0 (kryterium akceptacji), CONTRACT.md, usunięcie shimów, opcjonalnie reguła ESLint.
Kolejność scalania: K0 (kiedykolwiek) → K1 → K2 → (K3 ∥ K4 ∥ K6) → K5 → K7.
Punkty styku:
S1 stała, nazwy i zaokrąglanie (D2, D3) + wspólny plik złoty qa/golden/units.json czytany przez testy obu stron.
S2 InstancePrefsDto: units i unitsSync { state: synced | applying | drift | failed, since, error }; InstancePrefsUpdate.units (idempotentne, 409 przy trwającej zmianie).
S3 progi po sieci zawsze w mg/dL, także checkout.instanceSettings (units tylko do wyświetlania) – znosi dwie tablice zakresów i wrong_units po stronie serwera; albo stary kontrakt przez jeden adapter buildInstanceSettings (front przygotowany na oba).
S4 stats.mean i sd z jednym miejscem po przecinku. S5 podgląd alarmu: pole preview z backendu (jedno źródło tekstu; rekomendacja) albo lokalny szablon + test złoty.
S6 teksty z serwera (shifts.lastReport.lines, CSV, e-maile, Telegram): jednostka osoby + locale odbiorcy tą samą funkcją; od plan-region-model potrzebuję MeDto.country (ISO 3166-1 alfa-2 lub null; domyślna jednostka tylko przy tworzeniu osoby); fast_drop: rate = mg/dL/min×10, w mmol/L krok 0,05 – do potwierdzenia.
S7 i18n: locale = BCP-47 odbiorcy (wystarczy separator dziesiętny), nazwy słowne jednostek i liczba mnoga (plan-i18n-mechanism), cyfry łacińskie.
Źródła (tylko dokumentacja): [Nightscout lib/constants.json](https://raw.githubusercontent.com/nightscout/cgm-remote-monitor/master/lib/constants.json) i [lib/units.js](https://raw.githubusercontent.com/nightscout/cgm-remote-monitor/master/lib/units.js) (MMOL_TO_MGDL 18.01559; round(x*10)/10), [konsensus TIR, Battelino 2019](https://diabetesjournals.org/care/article/42/8/1593/36184/Clinical-Targets-for-Continuous-Glucose-Monitoring), [GMI](https://diabetesjournals.org/care/article/42/4/e60/36083/Glucose-Management-Indicator-GMI-Insights-and), jednostki wg krajów: [Wikipedia](https://en.wikipedia.org/wiki/Blood_sugar_level), [keto-mojo](https://keto-mojo.com/help-docs/glucose-variants-by-european-country/).

---

## [10/12] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

[result truncated]

---

## [11/12] 2026-10-05T08:40:06.252Z | plan-units-front część 10/10: korekta po kontrakcie kraju

Część 10/10 – plan-units-front: korekta po kontrakcie kraju konta (accounts.country, GET /v1/me, GET /v1/country/hint). Zmieniają się punkty poniżej, reszta części 1–9 bez zmian.
1. Tablica kraj → jednostka (stała w lib/glucose/units.ts, klucze ISO wielkimi literami): mmol/L = GB (nie UK), IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU oraz UA (dopisane); 'ask' = DE oraz null, pusty i niepoprawny kod; reszta mg/dL bez pytania (PL, US, XK…). defaultUnitFor(country) zwraca 'mg/dl' | 'mmol' | 'ask'. Tę samą tablicę dopisuję do wspólnego pliku złotego qa/golden/units.json (sekcja defaultUnitByCountry), żeby tabela z planu backendowego (pkt 5 zadania) nie rozjechała się z frontową.
2. Zmiana D9: brak kraju = pytanie bez preselekcji (w części 4 pisałem „brak kraju → mg/dL”). W kreatorze: Draft.units: GlucoseUnit | null plus unitTouched (wzorzec currencyTouched, który już tam jest); validateInstance zgłasza „Wybierz jednostkę” na #units-mgdl niezależnie od panelu „Ustawienia instancji” (dziś tej walidacji nie ma, bo jednostka ma domyślne 'mgdl'); firstIncompleteStep traktuje brak jednostki jako niekompletny krok 3; progi w panelu puste i wyłączone do czasu wyboru (nie ma czego przeliczać). Nowe teksty EN/PL/DE: błąd wyboru i podpowiedź „Wybrane na podstawie kraju: …; zmień, jeśli Twój czujnik pokazuje inaczej” (zastępuje dzisiejsze „Common in …”).
3. Skąd kraj: me.country przy dodawaniu kolejnej osoby (zalogowany), inaczej draft.country z pola „Kraj” w kroku 1. Nazwę pola i walidację ustala plan-region-product (zakładam Draft.country: string | null); ja je tylko czytam i niczego nie wołam, podpowiedź /v1/country/hint to ich krok 1. Jednostka podąża za krajem, dopóki użytkownik jej nie wybierze (unitTouched), potem kraj jej już nie zmienia; zmiana kraju nie rusza istniejących osób (jednostka zapisuje się na osobie przy tworzeniu, zgodnie z kontraktem).
4. Wpływ na testy (hotspot wspólny z region-product): wymóg wyboru zmienia przejście kroku 3. Dotyka e2e helpera fillWizardToPayment (23 użycia w 4 specyfikacjach: wizard, session-contract, instance-host-suffix, provision-saga; plus własne przejścia w instance-settings.spec) i 5 plików testów jednostkowych (Wizard, InstanceSettings, StaleSession, MultiInstance, PaymentReturn). Propozycja: jedna zmiana helpera (opcjonalny parametr unit, domyślnie klika #units-mgdl; id zostają) i country: 'PL' w seedCustomer atrapy (mg/dL bez pytania). Kto scala pierwszy zmienia helper, drugi robi rebase.
5. Pytanie 3 zawężone: UA jest już w tablicy, do decyzji właściciela zostają HU, CH, NZ, IS, EE, LV, LT (rekomendacja: dopisać) i potwierdzenie, że kraj spoza listy dostaje mg/dL bez pytania. S6 zamknięte kontraktem (MeDto.country przyjęte). K5 zależy od MeDto.country i pola „Kraj”, ale nie musi na nie czekać: bez kraju kreator po prostu pyta (docelowe zachowanie dla null), tylko wtedy helper e2e musi kliknąć jednostkę. Nowe ryzyko R11: nowe konta bez kraju mają jedno kliknięcie więcej w kroku 3 (świadomie, bez cichego domyślnego wyboru).
6. Do kryteriów testów (z notatek projektu, do weryfikacji na main): e2e mają punkt odniesienia 34 czerwonych na kandydacie wydania (m.in. a11y: school, teacher view, reports, meals), więc bramką dla e2e jest brak nowych czerwonych względem tej listy, nie zero; units.spec.ts ma być zielony, a nowe trasy mmol w a11y.spec porównuję z tą listą.

---

## [12/12] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem do `team-lead` część 10/10, korektę planu jednostek po kontrakcie kraju konta. Nic w repozytorium nie zostało zmienione.

Co się zmienia względem części 1–9:
- **Tablica kraj → jednostka:** klucze ISO wielkimi literami. mmol/L dla GB (nie UK), IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU i UA; DE i brak kraju oznaczają pytanie; reszta to mg/dL bez pytania. Ta sama tablica trafia do wspólnego pliku złotego `qa/golden/units.json`, żeby frontowa i backendowa nie rozjechały się.
- **Brak kraju = pytanie, nie mg/dL:** w części 4 pisałem „brak kraju → mg/dL”, to jest poprawione. Kreator dostaje wymagany wybór jednostki (`Draft.units` może być `null`, plus `unitTouched`; brak jednostki to niekompletny krok 3).
- **Skąd kraj:** `me.country` przy dodawaniu kolejnej osoby, inaczej pole „Kraj” z kroku 1. Zakładam nazwę `Draft.country`, którą ma potwierdzić `plan-region-product`; podpowiedzi `/v1/country/hint` nie wołam, to ich krok 1. Jednostka podąża za krajem, dopóki użytkownik jej nie wybierze.
- **Skutek dla testów:** zmienia się przejście kroku 3, co dotyka helpera `fillWizardToPayment` (23 użycia w 4 specyfikacjach e2e) i 5 plików testów jednostkowych. Helper edytują oba plany (mój i region-product), więc ten, kto scala drugi, robi rebase.
- **Pytanie 3:** UA jest już w tablicy, więc do decyzji właściciela zostają HU, CH, NZ, IS, EE, LV, LT i potwierdzenie, że kraj spoza listy dostaje mg/dL bez pytania.
- **Brama dla e2e:** według notatek projektu (do sprawdzenia na `main`) e2e mają punkt odniesienia 34 czerwonych na kandydacie wydania. Bramką jest więc brak nowych czerwonych względem tej listy, nie zero.

Kontrakt kraju zamyka punkt styku S6 i dodaje ryzyko R11 (jedno kliknięcie więcej dla nowych kont bez kraju). Pozostałe części planu działają bez zmian. Czekam na „ok” właściciela przed implementacją.

---

