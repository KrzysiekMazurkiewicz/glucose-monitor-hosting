# Przepis na szkolenie: model ostrzegający o niskim dla jednej osoby

Stan na 10.10.2026, wersja 2 (po recenzji trzech niezależnych recenzentów: metodyka uczenia, zgodność z kodem, wykonalność przez obcego agenta). Ten dokument uzupełnia `PLAN.md` (protokół eksperymentu: dane, ocena, reguła decyzji) o **konkretny przepis treningowy**: jakie modele, jakie etykiety, jakie ustawienia, w jakiej kolejności i co ma wyjść na końcu. Gdzie `PLAN.md` i ten plik się różnią, obowiązuje sekcja 1 poniżej (poprawki do wpisania jako `PLAN.md` v4); resztę rozstrzyga `PLAN.md`.

Osoba: `osoba-testowa-1` (dorosła, AAPS z SMB i Dynamic ISF, Dexcom G6 do stycznia 2026, G7 od marca 2026; dane 6.08.2025–9.10.2026 z przerwą 4.01–13.03.2026; 123,6 tys. kroków co 5 min, z czego 101 tys. z odczytem CGM; 424 epizody poziomu 1). Dane leżą tylko w `ml/data/` i nigdy nie trafiają do gita.

---

## 0. Co już wiemy (etapy 0–2 i eksperymenty poboczne)

| Źródło | Wynik | Wniosek |
|---|---|---|
| Karta v0 (fałdy XI, XII, III, IV; 130 epizodów) | TCN z insuliną i posiłkami: +4,4 min wyprzedzenia na epizod wobec B3-ULS [2,2; 6,8]; LightGBM: +3,7 min [0,7; 7,0]. **Oba mierzone przy koszcie 1,6–2,0 fałszywych na dobę, czyli powyżej budżetu.** | wynik przy różnym koszcie, **nieporównywalny** według `PLAN.md` 9 pkt 4; mówi tylko, że próg na prawdopodobieństwie nie przenosi się między miesiącami |
| Karta v0, krzywe przy **tym samym** budżecie (dzień, 1 na dobę) | alarm z prognozy 45%, TCN 38%, B3-ULS 35%, LightGBM-klasyfikator 32% epizodów ostrzeżonych ≥ 15 min wcześniej; różnica alarmu z prognozy wobec B3-ULS +10 pp [−4; +22] | **żaden przedział nie wyklucza zera**; krzywa alarmu z prognozy wygląda najlepiej, ale to nie jest dowód przewagi |
| **Karta v0 na Split v4, fałdy czyste III, V, VII, VIII (131 epizodów)** | alarm z prognozy przy budżecie: **+0,5 min [−2,2; 3,2]** wobec B3-ULS, czyli „brak istotnej przewagi”; TCN v2: +5,2 min [2,7; 8,2] i LightGBM-klasyfikator: +4,8 min [2,4; 7,4], ale przy koszcie 2,04 i 1,50 na dobę (budżet 1) | **stan uczciwy: przy tym samym koszcie żadna polityka modelowa nie pokazała jeszcze przewagi nad B3-ULS.** Hipoteza do sprawdzenia w etapach B–F: czy wspólna skala wyników, próg na 0,75 budżetu i histereza zachowają część z +5 min TCN w budżecie |
| Karta v0 | najlepsza darmowa reguła: B3-ULS (40,8% ostrzeżonych ≥ 15 min, 11,2 min mediana wyprzedzenia, koszt 1,22 na dobę i 2,10 na tydzień przy progu z reguły); prognoza AAPS (B5) 23% w dzień | przeciwnikiem modelu jest prosta reguła z samego CGM, nie AAPS; **sama ta reguła to funkcja, której GlucareHub dziś nie ma** (alarm przy 70 ostrzega przed 0% epizodów ≥ 15 min wcześniej) |
| Karta v0 | ryzyko nocy o 21:30: AUC 0,54 na 4 fałdach; na 10 fałdach AUC 0,56 [0,48; 0,64], BSS 0,10 [0,00; 0,19] wobec reguły odniesienia | na granicy; w wersji 1 zamknięte, do przeglądu po etapie G |
| **Etap C** (fałdy czyste, 131 epizodów, histereza, próg na 0,75 budżetu) | P_darmowa = B0 ∪ B3-ULS: 45% ostrzeżonych ≥ 15 min (51% dzień / 32% noc), 12,5 min wyprzedzenia, koszt 0,76 na dobę / 1,67 na tydzień; prognoza AAPS (B5) 15%, `carbsReq` (B6) 37%, trend liniowy (B3) 46%; sama histereza dała B3-ULS +1,2 min przy tym samym koszcie | poprzeczka dla modeli; alarmy GlucareHub mogą już dziś ostrzegać lepiej niż prognoza AAPS, bez ML |
| **Etap D** (fałdy czyste, ustawienia startowe, 5 ziaren, Platt, próg wariantu 1; przed poprawką kosztu) | **K (klasyfikator LightGBM): 62% / 48% ostrzeżonych, +5,3 min [1,8; 8,8] w dzień i +4,9 [−0,1; 11,0] w nocy wobec B3-ULS, koszt 0,70 / 0,90, w budżecie;** na fałdach strojenia +3,7 [1,5; 5,9]. B (TCN): najlepsze PR-AUC (0,140 wobec 0,058 B3-ULS) i najmniej migotania, ale próg z wcześniejszych miesięcy za ostrożny na fałdach czystych (koszt 0,55, −0,5 / −3,8 min); na fałdach strojenia +5,8 [2,5; 9,4]. A: nieocenialne do poprawki kosztu (próg 200 mg/dL). E* = 4 epoki (sieć szybko się przeucza) | **pierwszy model, który przy tym samym koszcie wygrywa z B3-ULS z przedziałem poza zerem,** to klasyfikator LightGBM, uznany w planie za odniesienie; wspólna skala, 0,75 budżetu i histereza zadziałały. Wynik rozwojowy na 131 epizodach, do potwierdzenia prospektywnie i u osoby 2 |
| Eksperymenty poboczne właściciela (uczenie do VII 2026, walidacja VIII–18.IX, test 19.IX–10.X; 29 epizodów) | TCN v2: 90–93% „wykrytych” przy 0,5–0,8 FA/dobę, mediana wyprzedzenia 10 min; na walidacji 75–77%; LightGBM najlepsze MAE (16,9 / 25,6) | „wykryte” = alarm w dowolnej chwili przed spadkiem, więc większość wykryć to 5–15 min; **miesiące V–X 2026 są zużyte**, a fałdy VIII i IX wpłynęły na wybór architektury TCN v2 |
| Literatura (`research/ml-podpowiedzi.md`, sekcja 7) | ML dodaje do prostych reguł kilka procent, insulina i węglowodany ~2,5%; wygrywają małe modele; zwycięzca BrisT1D: LightGBM na CPU | nie oczekujemy cudu; celem jest kilka **prawdziwych i powtarzalnych** minut wyprzedzenia |

**Uczciwe oczekiwanie:** dobrze wyszkolony model da rodzinie kilka minut więcej na epizod i kilkanaście punktów procentowych więcej epizodów ostrzeżonych ≥ 15 min wcześniej, przy tym samym koszcie alarmów. Jeśli ktoś pokazuje 93% przy 10 min wyprzedzenia, to miara robi wrażenie, nie model.

## 1. Poprawki do `PLAN.md` v3 (do wpisania jako v4 w etapie A)

1. **Potwierdzenie prospektywne.** Miesiące maj–październik 2026 przechodzą do rozwojowych. Potwierdzenie liczymy na danych od 10.10.2026 według protokołu z `PLAN.md` 2.6 (co miesiąc dotrenowanie od zera z zamrożoną konfiguracją i zamrożoną regułą progu). **Test sekwencyjny zarejestrowany z góry:** główna miara jak w 3.3 (różnica wyprzedzenia P_model − P_darmowa na epizod), najwyżej 201 epizodów poziomu 1, spojrzenia po 25, 50, …, 200 epizodach (8 spojrzeń), granice O'Brien–Fleming z funkcją wydatkowania alfa Lan–DeMets, dwustronny 5%; decyzja tylko po przekroczeniu granicy albo po 201 epizodach. Każdy raport podaje numer spojrzenia, granicę i statystykę.
2. **Trzy poziomy fałdów rozwojowych.**
   - **Strojenia** (Optuna, wybór liczby epok i drzew, wybór konfiguracji): 2025-12, 2026-04, 2026-06, 2026-09.
   - **Czyste** (wynik główny karty, przyjmowanie zmian z 6.5): 2026-03, 2026-05, 2026-07, 2026-08.
   - **Opisowe:** 2025-11 (tylko ~9 tygodni uczenia; punkt krzywej uczenia T10) i 2026-10 do 9.10 (niepełny).
   - Fałdy 2026-08 i 2026-09 wpłynęły na wybór architektury TCN v2 (eksperymenty poboczne); karta oznacza je jako „częściowo widziane”. Wynik na wszystkich fałdach raportujemy osobno, z adnotacją; różnica między fałdami strojenia a czystymi to miara optymizmu strojenia.
   - Zmiana wobec `PLAN.md` 2.6: strojenie na miesiącach oceny wybranych fałdów zamiast zagnieżdżonego; w zamian wynik główny tylko na fałdach czystych.
3. **Walidacja wewnętrzna tylko do wyboru długości uczenia, potem douczanie na całym oknie.** Ostatnie 21 dni z danymi przed fałdem (z 1 dniem przerwy po obu stronach) służą wyłącznie do wyboru liczby epok E* (TCN) i liczby drzew (LightGBM) na fałdach strojenia (mediana po fałdach i ziarnach, na gęstej stracie, nie na PR-AUC). Każdy model końcowy jest potem uczony na **całym** oknie uczenia (z ostatnimi 21 dniami) przez dokładnie E* epok / tyle drzew, bez wczesnego zatrzymania. Miesiąc oceny nigdy nie wpływa na uczenie.
4. **Wersja 1 to jeden kandydat główny i jeden pretendent,** nie trzy składniki: A = alarm z prognozy LightGBM (próg w mg/dL), B = detektor TCN. Każdy oceniany jako P_model = B0-rodzina ∪ model, przeciwnik P_darmowa = B0-rodzina ∪ B3-ULS. Złożenie modeli i unia z B3-ULS to eksperymenty 6.5 nr 10 i 11 (budżet fałszywych alarmów liczony dla całej polityki).
5. **Etykiety wielohoryzontowe** (sekcja 3) z przedrostkiem `y_`; głowica klasyfikacyjna jako softmax nad wykluczającymi się przedziałami.
6. **Reguła progu:** cztery warianty (sekcja 5.4), wybrane w etapie F na wynikach poza próbą; wyniki klasyfikatorów przed regułą progu sprowadzane do wspólnej skali; próg kalibrowany na 0,75 budżetu, żeby koszt zrealizowany mieścił się w 1,3 × budżet (`PLAN.md` 3.3). Stan alarmu z histerezą, identyczną dla modeli i reguł.
7. **Ryzyko nocy (Z5):** w wersji 1 zamknięte (AUC 0,54 na 4 fałdach; na 10 fałdach AUC 0,56 [0,48; 0,64] i BSS 0,10 [0,00; 0,19] wobec reguły odniesienia, czyli na granicy). Do przeglądu po etapie G, nie wcześniej.
8. **Obliczenia wyłącznie lokalnie.** W etapach A–I nie używamy Colaba ani żadnej usługi zdalnej; wszystko pochodne z danych osoby (zbiory, OOF, wagi, skalery, wykresy) zostaje w `ml/data/`. Wstępne uczenie na danych publicznych (sekcja 8) jest poza zakresem etapów A–I.
9. **Eksperymenty poboczne** (Gluformer, GlucoFM, TCN v1/v2) dopisane jako nowa podsekcja `PLAN.md` 6.1 „Eksperymenty poboczne (eksploracyjne)”, z adnotacją o licencjach niekomercyjnych Gluformera i GlucoFM (nie do produktu) i o zużyciu miesięcy V–X 2026.
11. **Druga osoba (`osoba-testowa-2`) i potwierdzenie wsteczne uogólnienia.** Sekcja 11 tego pliku: jej dane od 1.04.2026 do 9.10.2026 (182 epizody poziomu 1, nietknięte poza liczbami inwentaryzacji) są **zamrożonym potwierdzeniem wstecznym** dla modeli osoby 1 zastosowanych u nowej osoby; otwierane raz, po etapie H. Miesiące 2025-08..2026-03 osoby 2 służą tylko do kalibracji progu, uczenia wspólnego i dostrojenia. Do `PLAN.md` jako 13.17.
12. **Granica dzienna w konfiguracji:** `podzial.rozwojowe: ["2025-08", "2026-10"]`, `podzial.rozwojowe_do_dnia: "2026-10-09"` (koniec dnia Europe/Warsaw), `podzial.potwierdzenie: {tryb: prospektywne, od_dnia: "2026-10-10"}`, `podzial.faldy_strojenia`, `podzial.faldy_czyste`, `podzial.faldy_opisowe`. `Split` i `build.py` honorują granicę dzienną (koniec siatki i `data_end_ms`); cięcie po **czasie zdarzenia**, nigdy przez modyfikację plików w `ml/data/`.

## 2. Jaki model: decyzja i uzasadnienie

| Składnik | Co robi | Dlaczego |
|---|---|---|
| **A. Alarm z prognozy (kandydat główny)** | LightGBM przewiduje zmianę cukru za 30 i 60 min jako kwantyle P10/P50/P90; alarm, gdy `cgm_t + 50·P10_30 < θ` (θ w mg/dL z reguły progu) | najlepsze MAE ze wszystkiego, co testowano; próg w mg/dL przenosi się między miesiącami (koszt trzyma budżet); CPU. **Ale:** na fałdach czystych v4 bez przewagi nad B3-ULS (+0,5 min [−2,2; 3,2]); kandydat główny, bo jest tani i bezpieczny, nie dlatego, że już wygrał |
| **B. Detektor TCN (pretendent)** | szansa początku epizodu w oknach 0–15, 15–30, 30–45, 45–60 min (softmax); wynik do progu `s = p(h1)+p(h2)` | 40–100 tys. parametrów, 0,5 MB, licencja bez ograniczeń, poniżej 1 ms na CPU; na fałdach czystych v4 najdłuższe wyprzedzenie (+5,2 min), ale przy koszcie 2,0 na dobę; **musi utrzymać to w budżecie** po wspólnej skali i histerezie (etapy D–F) |
| **K. Klasyfikator LightGBM (kandydat dodany po etapie D)** | prawdopodobieństwo `y_z1` (a w E także `y_h1 ∨ y_h2`), Platt, próg z reguły; `scale_pos_weight 3`, `min_data_in_leaf 300`, monotoniczność `cgm −1`, `slope15 −1` | w etapie D jedyny model z przewagą nad B3-ULS przy tym samym koszcie na fałdach czystych (+5,3 min); był zaplanowany jako odniesienie, więc nie wybrano go spośród wielu, ale **dodanie go do kandydatów nastąpiło po obejrzeniu fałdów czystych** i karta ma to oznaczyć; zgodne z literaturą (GBM wygrywa na małych zbiorach) |
| **C. B3-ULS (przeciwnik)** | `cgm_t + 20·slope15 ≤ θ`, gdzie `slope15` = regresja liniowa z odczytów z ostatnich 15 min (co najmniej 3 odczyty); odczyt starszy niż 10 min = brak alarmu; θ nominalnie 55, w porównaniach z reguły progu (jak w kodzie etapu 2) | działa z samego CGM u każdego klienta; najlepsza darmowa reguła w karcie v0; **zawsze** w P_darmowa |
| Złożenie (eksperyment 6.5 nr 10) | regresja logistyczna na OOF A, B, C | tylko jeśli A albo B już wygrywa; porównywane wyłącznie na fałdach, gdzie wszystkie polityki mają wynik |
| Unia z B3-ULS (eksperyment 6.5 nr 11) | P = B0 ∪ B3-ULS ∪ model, próg modelu kalibrowany na budżet **całej** unii | sprawdza, czy model dokłada coś ponad regułę w jednej polityce |

**Czego nie używamy i dlaczego:**
- Gluformer, GlucoFM: licencje niekomercyjne; ~135M parametrów bez sensu dla jednej osoby.
- Duże transformery: ~124 tys. kroków (101 tys. z CGM) i ~1,3 tys. dodatnich kroków na głowicę to za mało.
- Chronos-2: tylko opcjonalne porównanie badawcze (T9), nie kandydat do produktu.
- Klasyfikator LightGBM na `y_z1`: punkt odniesienia, w karcie v0 najsłabszy z modeli.

## 3. Etykiety

Z surowego `entries.sgv` po deduplikacji (nigdy z wygładzonego `suggested.bg`), epizody według `PLAN.md` 2.5 (`ghml/labels.py`). **Kolumny etykiet mają przedrostek `y_`;** `d5`, `d15`, `d30` bez przedrostka to cechy CGM z `features.py` (zmiana cukru w ostatnich 5/15/30 min).

| Etykieta | Definicja | Horyzont maski „wynik nieznany” |
|---|---|---|
| `y_z1` (= dzisiejsza `z1`) | początek epizodu poziomu 1 w (t, t+30] | 45 min |
| `y_h0`, `y_h1`, `y_h2`, `y_h3`, `y_brak` | początek epizodu w (t, t+15], (t+15, t+30], (t+30, t+45], (t+45, t+60], żaden; **dokładnie jedna klasa = 1** (dwa początki epizodów nie mogą być bliżej niż 30 min przy definicji 2.5) | 75 min |
| `y_d30`, `y_d60` | `(cgm(t+30) − cgm_t) / 50`, `(cgm(t+60) − cgm_t) / 50` (zmiana łatwiejsza niż wartość) | 45 / 75 min |
| `y_z4_30`, `y_z4_60` (= dzisiejsze `z4_*`) | cukier za 30 i 60 min | 45 / 75 min |

**Wynik detektora:** do progu `s = p(h1) + p(h2)` („epizod zacznie się 15–45 min od teraz”); do utrzymania stanu alarmu `s_on = p(h0) + p(h1) + p(h2)` (żeby alarm nie gasł w ostatnich 15 minutach przed spadkiem).

**Maska „wynik nieznany” osobno na horyzont:** `wynik_nieznany_45` (jak dziś, `unknown_outcome(horizon_ms=30 min)`) dla `y_z1`, `y_h0`, `y_h1`, `y_d30`; `wynik_nieznany_75` (`horizon_ms=60 min`) dla `y_h2`, `y_h3`, `y_d60`, `y_z4_60`.

**Wiersz treningowy głowicy** = `training_mask` (poza epizodem i jego 15-minutowym potwierdzeniem końca) ∧ ¬nieznany dla jej horyzontu ∧ odczyt CGM nie starszy niż 10 min ∧ `cgm_t ≥ 70`. Dwa ostatnie warunki trzeba dodać (dziś `build.py` dodaje tylko `cgm.notna()`). Wiersze z `cgm_t < 70` poza potwierdzonym epizodem nie uczą, ale są oceniane w symulacji alarmów (trafią zwykle do klasy „prawie”); to zamierzone.

**Dyskretny hazard** (opcjonalny wariant etykiety w 6.5 nr 2): ten sam softmax, ale uczony jako rozkład czasu do początku epizodu; `ttl` tylko opisowo.

## 4. Cechy

Każda cecha w chwili t pochodzi tylko z dokumentów z `known_at ≤ t` (`asof.py`).

**Istnieją w `ghml/features.py`:**
- CGM (`CGM_KEYS`): `cgm`, `cgm_age_min`, `d5`, `d15`, `d30`, `slope15`, `slope30`, `accel`, `min60`, `max60`, `std60`, `mean120`, `n60`, `below70_now`, `share_below70_24h`, `min_since_low_start`, `in_low_run`;
- czas: `hour_sin`, `hour_cos`, `dow`, `weekend`, `holiday`, `night`;
- pętla (`LOOP_KEYS`): `ds_age_min`, `iob`, `basaliob`, `iob_activity`, `cob`, `eventual_bg`, `target_bg`, `sens_ratio`, `variable_sens`, `insulin_req`, `carbs_req`, `carbs_req_within`, `enacted_rate`, `bg_offset`, `pred_{iob,cob,uam,zt}_{min30,min60,at30,at60}`;
- wpisy (`TR_KEYS`): `carbs_3h`, `bolus_normal_3h`, `smb_30m`, `min_since_carbs`, `tt_active`, `tt_target`, `tt_activity`, `tt_hypo`, `tt_eating_soon`;
- w kodzie etapu 2 (`track1.py`; do przeniesienia do `features.py` w etapie B, przez `known_at`): `ins_1h`, `carb_2h` oraz profil z `Note`/`profileJson`: `p_sens`, `p_carbratio`, `p_basal`;
- `sensor` (G6/G7/inne): **tylko do stratyfikacji wyników, nie jako cecha** (dla fałdu 2026-03 sensor oceny nie występuje w uczeniu). Cecha `sensor_g7` z kodu etapu 2 (regresja logistyczna, LightGBM, alarm z prognozy, kanał G7 w TCN) jest **usuwana w etapie B**; jej wpływ można zmierzyć jako eksperyment 6.5.

**Rodzaj insuliny** (uwaga właściciela 10.10.2026): szybkość insuliny zmienia kształt działania (Fiasp i Lyumjev szczyt około 45–55 min, NovoRapid i Humalog około 75 min; w AAPS to ustawienie „model insuliny”: Rapid-Acting Oref szczyt 75, Ultra-Rapid Oref 55, Lyumjev 45, Free-Peak dowolny, plus DIA). Dla osoby z pętlą AAPS uwzględnia to już w `iob` i `iob_activity`, ale **w modelu wspólnym dla kilku osób i dla osób bez pętli trzeba to podać wprost.** Dlatego: cechy `insulin_peak_min` i `insulin_dia_min` z `devicestatus.configuration` (3.x, co godzinę; od AAPS 4.0 także `icfg` przy bolusie), z ostatniej znanej wartości w chwili t; zmiana modelu insuliny = zmiana reżimu; inwentaryzacja każdej osoby zapisuje model insuliny i jego zmiany w czasie; własna aktywna insulina (dla osób bez pętli) liczona krzywą z tymi parametrami, a gdy brak informacji, z domyślnymi 75 min / 5 h i flagą „nieznana insulina”.

**Do dodania w etapie B** (z przypadkami w `tests/synth_ns.py` i testami 1–2): `insulin_peak_min`, `insulin_dia_min` (z `configuration`, ostatnia znana wartość), `bolus_normal_30m/60m/120m`, `carbs_30m/60m/120m`, `smb_60m`, `zero_basal_min_30` (minuty zerowej bazy w 30 min), `basal_rel` (baza tymczasowa względem profilu z dokumentów `Note`/`profileJson`), `site_age_h`, `sensor_age_h`, `sensor_first2h`, `b3_uls_min_to_55` (minuty do 55 z prognozy liniowej, obcięte na 60; 60 = nie osiąga), `b5_pred_min30` (minimum krzywych IOB/COB/UAM w oknie (teraz, teraz+30 min] z kotwicą w czasie decyzji pętli, po korekcie `bg_offset`, decyzja nie starsza niż 10 min; jak w kodzie etapu 2). Własna aktywna insulina i własne COB z profilu (krzywa dwufazowa AAPS, DIA i szczyt z `configuration` albo domyślne 5 h / 75 min) **tylko jeśli zmieścimy się w czasie**; inaczej T5 (b) ogranicza się do okien bolusów i węglowodanów.

**Lista wykluczeń (test jednostkowy sprawdza macierz cech):** do modeli trafiają wyłącznie kolumny z `CGM_KEYS`, `LOOP_KEYS`, `TR_KEYS`, cech czasu i cech „do dodania”. **Nigdy:** `y_*`, `z1`, `z1_poziom2`, `z4_*`, `wynik_nieznany_*`, `w_epizodzie`, `po_zmianie_rezimu` (liczone z całego dnia, czyli z przyszłości), `wiersz_treningowy`, `fald`, `poziom_faldu`, `czesc`, `sensor`, `sensor_g7`, `t`.

**Zestawy do porównania (T5):** (a) CGM + czas; (b) + wpisy terapii (bolusy `NORMAL`, węglowodany, cele tymczasowe; **bez** SMB, baz tymczasowych i IOB z AAPS); (c) + pętla (`LOOP_KEYS`, `smb_*`, `zero_basal_min_30`, `basal_rel`); (d) + sprzęt (`site_age_h`, `sensor_age_h`, `sensor_first2h`).

**Okno TCN (L = 48 kroków = 4 h):** liczone w całości w chwili t funkcją `window_at(t)` w `asof.py`: kanał w kroku s używa dokumentów o czasie zdarzenia ≤ s i **`known_at ≤ t` dla całego okna** (semantyka produkcji: węglowodany wpisane o 12:40 z datą 12:00 są w oknie liczonym o 13:00 widoczne od kroku 12:00). Stosowanie wierszy siatki jest niedozwolone (każdy wiersz ma własne `known_at`). Kanały: `cgm`, `d5`, `iob`, `cob`, `iob_activity`, `basal_rel`, SMB w kroku, węglowodany w kroku, `target_bg`, `hour_sin`, `hour_cos`, plus flaga braku dla CGM, pętli i wpisów. **Skalowanie stałymi fizjologicznymi wpisanymi w `config/osoba-testowa-1.yaml`** (np. `cgm: (140, 50)`, `d5: (0, 5)`, `iob: (0, 3)`, `cob: (0, 40)`, `iob_activity: (0, 0.02)`), nie liczonymi z danych.

## 5. Fałdy, długość uczenia, wspólna skala, próg

```
 ... | uczenie ..................................... | 1 d | walidacja wewn. 21 d | 1 d | MIESIĄC OCENY |
       ^ model końcowy: całe okno (uczenie + walidacja wewn.) przez E* epok / N* drzew, bez wczesnego zatrzymania
       walidacja wewnętrzna: (1) wybór E*/N* na fałdach strojenia, (2) mapa skali wyników tego modelu (Platt)
       wyniki poza próbą (OOF) z WCZEŚNIEJSZYCH miesięcy oceny -> reguła progu dla tego miesiąca
```

### 5.1 Fałdy

Fałd = miesiąc oceny; uczenie na wszystkim wcześniejszym z pominięciem miesięcy bez danych (2026-01, 2026-02). Poziomy fałdów z sekcji 1.2. Dla fałdu 2025-11 (opisowego) wyniki OOF do reguły progu pochodzą z fałdu wewnętrznego: uczenie na sierpniu–wrześniu, prognoza na październiku 2025.

### 5.2 Długość uczenia (E*, N*)

Na fałdach strojenia, z walidacją wewnętrzną 21 dni: TCN uczony do 40 epok, zapis epoki o najniższej stracie walidacyjnej (Huber + w·BCE, gęsta, nie PR-AUC); LightGBM z `early_stopping_rounds 200` na stracie walidacyjnej. **E* = mediana najlepszej epoki po fałdach strojenia i ziarnach; N* analogicznie.** Harmonogram cosinusowy TCN ma długość E* (nie 40). Potem każdy model (wszystkie fałdy, wszystkie ziarna) uczony na całym oknie przez E* epok / N* drzew. W etapie D raportujemy obie wersje (zatrzymaną i douczoną), potem tylko douczoną.

### 5.3 Wspólna skala wyników klasyfikatorów

Próg dla miesiąca k powstaje z OOF modeli z wcześniejszych miesięcy, czyli **innych** modeli (uczonych na mniejszej liczbie danych). Ich skala logitów różni się od skali modelu k; to główna przyczyna, dla której próg na prawdopodobieństwie nie przenosił się w karcie v0. Dlatego: dla każdego modelu fałdu dopasowujemy Platt (2 parametry) na jego własnej walidacji wewnętrznej (poza próbą dla tego modelu) i **zapisujemy OOF już po tej mapie**. Reguła progu działa na tak skalibrowanych prawdopodobieństwach. Alarm z prognozy (mg/dL) i reguły mapy nie potrzebują. **Wersja douczona** (uczona na całym oknie, razem z walidacją wewnętrzną) nie ma własnej walidacji, więc jej mapę Platta dopasowujemy na modelu pomocniczym z tym samym przepisem, uczonym bez tych 21 dni (ustalenie etapu D).

### 5.4 Reguła progu i stan alarmu

- **Budżety** (`PLAN.md` 3.2): dzień ≤ 1 wyraźnie fałszywy na dobę, noc ≤ 2 na tydzień; osobne progi dzień/noc. **Próg kalibrujemy na 0,75 budżetu.**
- **Koszt do budżetu to wyraźnie fałszywe POWIADOMIENIA, nie same włączenia** (poprawka po etapie D, 11.10.2026). Powiadomienie = włączenie alarmu plus każde ponowienie co 30 min, dopóki alarm trwa; do kosztu liczą się powiadomienia alarmów zaklasyfikowanych jako wyraźnie fałszywe (klasy „trafny”, „prawie”, „zapobieżony”, „nieznany” i „w epizodzie” poza kosztem jak dotąd). Powód: przy koszcie liczonym z samych włączeń reguła wybrała dla A próg 200 mg/dL, czyli alarm włączony prawie bez przerwy (mało włączeń = pozornie mało fałszywych), co dawało pozorne 99% ostrzeżonych i 30,7 powiadomienia na dobę. Dodatkowo: (a) reguła szuka progu **od strony ostrożnej** i bierze najczulszy próg przed pierwszym przekroczeniem budżetu, zamiast najczulszego spełniającego budżet gdziekolwiek; (b) polityka, której alarm jest włączony przez więcej niż 25% czasu w fałdzie, jest **zdegenerowana** i raportowana jako nieważna. Obowiązuje wszystkie polityki; etapy C i D przeliczone po zmianie (bez ponownego uczenia).
- **Warianty** (wybór w etapie F, tylko na fałdach, gdzie wszystkie warianty są określone, czyli od 2026-03): (1) OOF z ostatnich 90 dni z danymi; (2) 30 dni; (3) codziennie z ostatnich 14 dni, **tylko dla dnia**; (3b) codziennie z ostatnich 30 dni, dzień i noc (istnieje w kodzie etapu 2); (4) próg z 21-dniowej walidacji wewnętrznej **tego samego** modelu (dzień) i z 90 dni OOF (noc); (5) wyższy z progów dwóch poprzednich okresów oceny (reguła właściciela z TCN v2, istnieje). Każdy wariant wymaga ≥ 30 dni OOF (noc: ≥ 60 dni); raportuje też rozrzut progu między miesiącami. **Wybrany w etapie F (właściciel, 11.10.2026): wariant 3** (`PLAN.md` 13.20, `regula_progu.wariant` w konfiguracji).
- **Gdzie w kodzie:** reguła progu leży w `ghml/thresholds.py` i `ghml/evaluate.py` (warianty 1, 2, 3b, 5 są). Do dodania w etapie C: kalibracja na 0,75 budżetu, minimum 30/60 dni OOF, warianty 3 i 4, histereza i znak wyniku w `alerts_sim.py`. Poprawka po etapie D: `ev.COST` (koszt z powiadomień, `ev.false_counts`), `ev.SCAN` (kierunek szukania, `ev.scan_pick`), `ev.DEGENERATE_SHARE` (25%); domyślne argumenty funkcji zostają przy etapie 2, żeby karta v0 i bramka etapu C odtwarzały etap 2.
- **Histereza, ta sama dla modeli i reguł, ustalona przed porównaniami:** włączenie przy `s ≥ θ`; wyłączenie, gdy `s_on < 0,8·θ` przez 2 kolejne kroki (dla A i reguł: prognoza powyżej `θ + 5 mg/dL` przez 2 kroki). Powiadomienie przy włączeniu, ponowienie co 30 min, jak `repeatMin` reguły `low`. `alerts_sim.alarms_from_scores` trzeba rozszerzyć o histerezę, progi dzień/noc i znak wyniku (dla A i reguł „niżej = gorzej”).
- **Pomocnicza miara gęsta kosztu** (etap D): liczba włączeń na dobę przy progu dającym 1 wyraźnie fałszywy na dobę; wyłapuje migotanie wyniku, którego PR-AUC nie widzi.

## 6. Przepis treningowy

Wspólne: ziarna `0–4` (stała lista), `torch.manual_seed`, `torch.use_deterministic_algorithms(True)`, stała liczba wątków zapisana w konfiguracji; każdy przebieg w MLflow (`MLFLOW_TRACKING_URI=file:ml/mlruns`) z nazwą `etap/model/fałd/ziarno`, parametrami, skrótem danych i wersją kodu. Przedziały niepewności dla miar gęstych (PR-AUC, MAE): bootstrap blokami dni (południe–południe), 1000 powtórzeń; obok rozrzut ziaren.

**Miara gęsta do wyboru (definicja):** PR-AUC wyniku alarmowego względem etykiety `y_h1 ∨ y_h2`, na wierszach treningowych głowicy (sekcja 3). Wynik alarmowy: dla B `s = p(h1)+p(h2)`; dla A `−(cgm_t + 50·P10_30)`; dla reguł analogicznie ze znakiem „niżej = gorzej”. Ta sama definicja dla wszystkich.

### 6.1 LightGBM, prognoza wartości (składnik A)

- Cel: `y_d30` i `y_d60` osobno; trzy modele na horyzont: `objective = quantile` z `alpha` 0,5 (P50, mediana), 0,1 (P10), 0,9 (P90). Wariant Huber tylko w T2 (`alpha` Hubera = 0,3, czyli 15 mg/dL w skali /50; przy domyślnym 1,0 Huber jest w praktyce MSE).
- Ustawienia startowe: `learning_rate 0.03`, `num_leaves 31`, `min_data_in_leaf 300`, `feature_fraction 0.8`, `bagging_fraction 0.8`, `bagging_freq 1`, `lambda_l2 5`. Ograniczeń monotoniczności przy celu kwantylowym LightGBM nie przyjmuje (etap D), więc modele P10/P50/P90 uczą się bez nich; monotoniczność zostaje tylko w K. Pięć ziaren przez `seed`; wynik = średnia. Pokrycie przedziału P10–P90 w etapie D: 74–76% (cel 80%), czyli lekko za wąski.
- **Alarm z prognozy:** alarm, gdy `cgm_t + 50·P10_30 < θ`; wariant: minimum z prognoz 30 i 60.
- Klasyfikator odniesienia na `y_z1`: `objective = binary`, `scale_pos_weight 3`, `min_data_in_leaf 300`, te same ograniczenia monotoniczności.

### 6.2 TCN, detektor niskich (składnik B)

Architektura (TCN v2 właściciela z poprawkami): 4 bloki przyczynowych splotów 1D, jądro 3, dylatacje 1-2-4-8, 48–64 kanałów, połączenia resztkowe, dropout 0,1–0,2. **Pole widzenia** musi pokrywać okno: przy jądrze 3 dylatacje 1-2-4-8 widzą 31 kroków, więc dla L = 48 potrzebne są dylatacje 1-2-4-8-16 (63 kroki) albo L = 32; test długości okna (T3) ma sens tylko z dopasowanym polem widzenia. W etapie D sieć miała 64 kanały (62 tys. parametrów) i najlepszą epokę między 2 a 12 z 40 (E* = 4), czyli szybko się przeucza: w strojeniu niższe `lr`, wyższy dropout i weight decay, najwyżej 20 epok; z ostatniego kroku głowica regresyjna (`y_d30`, `y_d60`) i **jedna głowica softmax** nad `{y_h0, y_h1, y_h2, y_h3, y_brak}`; 40–100 tys. parametrów.

Strata: `Huber(d30, d60; delta 0,3) + w · CE(softmax)` z wagami klas (klasa `brak` waga 1, pozostałe `p`, startowo `p = 3`, `w = 1`); maska wierszy z sekcji 3 (osobna na horyzont).

Pętla: AdamW, `lr 1e-3`, `weight_decay 1e-4`, paczka 512; 1 epoka rozgrzewki, potem cosinus do `lr/20` o długości E*; obcinanie gradientów do normy 1,0; 5 ziaren, wynik = średnia logitów; **bez wczesnego zatrzymania w modelach końcowych** (sekcja 5.2).

Augmentacja tylko w uczeniu: szum gaussowski ±3 mg/dL na kanale CGM; losowe ukrycie grupy kanałów pętli albo wpisów na całe okno z p = 0,15 (flaga braku = 1). Cel: odporność na brak `devicestatus` i wpisów (telefon offline), **nie** wnioski o osobach bez pętli.

Czas, **zmierzony w etapie 2 na komputerze właściciela (Mac):** sieć wielkości TCN v2 na 60 tys. wierszy uczy się 34 s na epokę na procesorze (4 wątki; 8 wątków jest wolniej, bo 4 rdzenie są energooszczędne), czyli około 8 min na model przy 10 epokach i 30 min przy 40. GPU Maca (MPS) jest około 5× szybsze. Wniosek: **sieci uczymy na MPS albo na karcie QNAP**, nie na procesorze; procesor zostaje dla LightGBM. Jedna konfiguracja TCN (5 ziaren × 10 fałdów) to na MPS około 1–3 h. Urządzenie zapisujemy w MLflow (wyniki MPS różnią się od procesora w ostatnich cyfrach; powtarzalność na tym samym urządzeniu). Na macOS PyTorch i LightGBM muszą działać w osobnych procesach (konflikt `libomp`; `ghml/models/tcn_run.py`). Okna 124 tys. × 48 × ~15 kanałów przygotować raz jako tensor float32. Czas etapu D mierzymy i wpisujemy do raportu przed planowaniem etapu E.

### 6.3 Strojenie (Optuna, osobno dla A i B)

- **Jedna liczba jako cel:** TCN: strata walidacyjna CE głowicy softmax (gęsta); LightGBM: PR-AUC alarmu z prognozy `−(cgm_t + 50·P10_30)` na walidacji wewnętrznej (strojony tylko model P10 dla `y_d30`; parametry przenoszone na P50/P90 i `y_d60`). PR-AUC i MAE raportowane obok.
- Cel = średnia po **4 fałdach strojenia**; **jedno wspólne ziarno** dla wszystkich prób (ta sama losowość, żeby TPE nie goniło szumu); przerywanie próby po pierwszym fałdzie strojenia, jeśli wynik jest poniżej mediany dotychczasowych; 50 prób na model; 10 najlepszych sprawdzamy dodatkowo 2 ziarnami; **wybór jednej konfiguracji na fałdach strojenia** według średniej minus odchylenie między ziarnami.
- Przestrzeń TCN: kanały {32, 48, 64, 96}, dylatacje {1-2-4-8, 1-2-4-8-16}, dropout 0–0,3, lr 3e-4–3e-3 (log), weight decay 1e-5–1e-3 (log), `p` 1–5, `w` 0,5–2, szum 0–5 mg/dL, p ukrycia 0–0,3. **L = 48 stałe** (długość okna bada osobno T3).
- Przestrzeń LightGBM: `num_leaves` 15–127, `min_data_in_leaf` 100–1000, `learning_rate` 0,01–0,1 (log), `feature_fraction` 0,5–1, `lambda_l2` 0–20, `min_gain_to_split` 0–1.
- Dopiero po wyborze: konfiguracja uczona z 5 ziarnami na wszystkich fałdach; **wynik główny na fałdach czystych**, fałdy strojenia osobno.
- Czas: wyliczyć z pomiaru etapu D (LightGBM uczy w próbie 1 model na fałd; TCN 1 model na fałd). Strojenie TCN na procesorze Maca nie mieści się w jednej nocy (8–30 min na model), więc liczymy je na MPS albo na karcie QNAP. Jeśli nadal przekracza 6 min/model: 30 prób zamiast 50, 2 fałdy strojenia (2026-04, 2026-09) zamiast 4 i E* ograniczone do 20 epok; zgłosić.

### 6.4 Złożenie i unia (eksperymenty, nie wersja 1)

Złożenie: regresja logistyczna L2 na OOF (`logit(s)` TCN po Platt, `cgm_t + 50·P10_30`, `cgm_t + 50·P50_30`, `b3_uls_min_to_55`, `slope15`, `night`), uczona na OOF z wcześniejszych fałdów, określona od fałdu 2026-03 (≥ 90 dni OOF). Porównanie finalistów wyłącznie na wspólnym zbiorze fałdów; dla fałdów bez złożenia liczy się A. Unia: P = B0 ∪ B3-ULS ∪ model, próg modelu kalibrowany na budżet całej unii.

### 6.5 Kolejność eksperymentów toru 2 (po strojeniu; każda zmiana jedna naraz, przyjęcie według `PLAN.md` 1.4 na fałdach czystych)

1. T5: zestawy cech (a)→(b)→(c)→(d) na A i B;
2. etykieta detektora: `y_z1` (klasyfikator) vs softmax `h0–h3` vs dyskretny hazard;
3. T2: strata regresyjna (kwantylowa vs Huber delta 0,3) i wagi klas `p`;
4. T3: długość okna L {24, 36, 48, 72};
5. T6: okno uczenia (wszystko vs ostatnie 6 miesięcy vs wagi malejące z wiekiem, półokres 90 dni);
6. augmentacja włączona vs wyłączona, plus test „telefon offline” (`PLAN.md` 12.2);
7. T8: GRU i LSTM o podobnej liczbie parametrów, 5 ziaren;
8. T10: krzywa uczenia na fałdzie 2026-08 (uczenie na ostatnich 1, 2, 3, 6 miesiącach i na wszystkim) plus fałd 2025-11 jako punkt;
9. T9 (opcjonalnie): Chronos-2 small bez treningu z IOB/COB jako kowariatami;
10. złożenie (6.4);
11. unia z B3-ULS (6.4).

## 7. Etapy i kryteria odbioru

| Etap | Wynik | Kryterium przejścia |
|---|---|---|
| **A. Plan v4** | `PLAN.md` z poprawkami z sekcji 1; `config/osoba-testowa-1.yaml` z kluczami z 1.10; `Split`/`build.py` z granicą dzienną i testami | commit **bez tagu**; po zatwierdzeniu przez właściciela tag `plan-v4` |
| **B. Zbiór v2** | `dataset-v2.parquet` do 9.10.2026 z etykietami `y_*`, maskami na horyzont, nowymi cechami, `window_at(t)`; `build.py` zapisuje **tylko** `dataset-v2.parquet` i nigdy nie nadpisuje `dataset-v1*.parquet` (zbiór etapu 1 to `dataset-v1-etap1.parquet`, sha 1de91920…; zbiór zbudowany w etapie 2 kodem v4 pod nazwą `dataset-v1.parquet` przemianować na `dataset-v1-v4split.parquet`); testy 1–6 także dla okien TCN (test 1: zmiana dokumentów z `known_at > t` o czasie zdarzenia w (t−4 h, t] nie zmienia okna; test 2: ucięcie w t daje to samo okno) | **bramka regresji:** stare miesiące odtwarzają kolumny cech `dataset-v1` bit w bit; brak powtórzonych nazw kolumn; żadna kolumna `y_*` nie trafia do macierzy cech (test); `max(t) ≤ 2026-10-09 23:59:59 Europe/Warsaw`; liczby epizodów na fałd zgodne z `inventory.md`; wszystkie testy zielone; skrót w `dataset-v2.json` |
| **C. Punkty odniesienia** | B0-rodzina, B0-próg, B1, B3, **B3-ULS**, B4-wierny, B4-5min, B5, B6 na wszystkich fałdach z regułą progu (wariant 1) i histerezą; definicje z sekcji 2 i `PLAN.md` 4; punkty odniesienia i reguła progu (warianty 1, 2, 3b, 5) **są w kodzie etapu 2** (`baselines.py`, `thresholds.py`, `evaluate.py`, szybka symulacja B0 liczy cały okres w sekundy); do dodania: kalibracja na 0,75 budżetu, minimum 30/60 dni OOF, warianty 3 i 4, histereza i znak wyniku w `alerts_sim.py`, cecha `b3_uls_min_to_55` | **odtworzenie karty v0** dla B3-ULS na fałdach XI, XII, III, IV z tolerancją 2 pp (odsetek ostrzeżonych ≥ 15 min) i 0,2 na dobę (koszt): kod etapu 2 na Split v4 daje różnicę 0; po dodaniu histerezy liczby się zmienią i trzeba je zapisać jako nowy punkt odniesienia |
| **D. Modele bazowe** | A i B z ustawieniami startowymi: najpierw 1 fałd, 1 ziarno, **pomiar czasu**; potem 5 ziaren, wersje zatrzymana i douczona, Platt, OOF do `ml/data/osoba-testowa-1/oof/`; szybka symulacja alarmów przy progu wariantu 1 | PR-AUC, MAE, liczba włączeń na dobę, rozrzut ziaren; STOP, jeśli przewidywany czas etapu > 6 h |
| **E. Strojenie** | Optuna według 6.3; E*/N*; jedna konfiguracja na model | tabela 10 najlepszych z rozrzutem, osobno fałdy strojenia i czyste |
| **F. Reguła progu** | cztery warianty na OOF A, B i B3-ULS: realny koszt dzień/noc, odsetek ostrzeżonych ≥ 15 min, różnica wyprzedzenia wobec B3-ULS, rozrzut progu | rekomendacja; wybór wpisuje właściciel do konfiguracji |
| **G. Finaliści** | A i B jako P_model vs P_darmowa: pełna symulacja alarmów na fałdach czystych (i osobno na strojenia), analizy czułości (a) i (b) z `PLAN.md` 3.2 pkt 7 (w kodzie `alerts_sim`: 8a/8b) oraz „telefon offline”, przegląd 20–30 przypadków z wykresami; potem eksperymenty 6.5 | **karta przewagi v1-rozwojowa**; osobny STOP po eksperymentach |
| **H. Zamrożenie** | tag `model-v1`: konfiguracje, lista cech, skaler (stałe), reguła progu, Platt, **procedura uczenia** (skrypt, ziarna, E*/N*), wagi odniesienia (`state_dict`), skrót danych; ładowanie `weights_only=True`; ONNX, jeśli się uda | wymagania wstępne: rzeczywista konfiguracja B0-rodzina (`PLAN.md` 12.8) i decyzja o eksporcie ze starego Nightscouta (`PLAN.md` 12.1) |
| **I. Tryb cichy** | `ghml/silent.py`: co miesiąc dotrenowanie od zera z zamrożoną konfiguracją (`PLAN.md` 2.6), wagi `model-v1` tylko w pierwszym miesiącu i do testu zgodności produkcja–uczenie; próg miesiąca z OOF ostatnich 90 dni z danymi (dla 10–31.10.2026: OOF fałdów VII–IX i opisowego X); liczy A, B, B3-ULS, P_darmowa i P_model dla chwil t ≥ 10.10.2026 z prawdziwym `known_at`; zapisuje alarmy i klasy, **nic nie wysyła**; raport po każdych 25 nowych epizodach z numerem spojrzenia, granicą i statystyką (sekcja 1.1) | pierwszy raport po około 3–4 tygodniach |

| **J. Druga osoba** (sekcja 11) | J0 reguła czyszczenia podwójnego źródła CGM i konfiguracja osoby 2 (teraz); J1 zbiór v2 osoby 2, punkty odniesienia i OOF kalibracyjne na 2025-08..2026-03 (po etapie B); J2 po etapie H: zamrożenie listy kandydatów (tag `kandydaci-osoba2`); J3 jednorazowe otwarcie okna 1.04–9.10.2026: karta „nowy klient”; J4 wnioski do `PLAN.md` | okno wsteczne otwarte dopiero po tagu z J2; kontrola `known_at` (sekcja 11, J0) zrobiona przed J3 |

**Logistyka danych w trybie cichym:** nowe archiwum `mongodump` dostarcza właściciel do `ml/data/osoba-testowa-1/zrodlo/<data>.archive`; agent odtwarza je do lokalnego Mongo i eksportuje do **osobnego** katalogu `raw-<data>/`; `raw/`, `manifest.json` i `known_at.json` z pierwszego eksportu są tylko do odczytu (przedziały importu zamrożone, dokumenty po 2.10.2026 mają prawdziwe `known_at`). Nic nie jest pobierane z QNAP-a ani z produkcji; flaga `--pozwol-zdalny` jest zakazana.

**Karta przewagi v1-rozwojowa** (jedna strona): wiersze B0-70 (opisowo), B0-rodzina, P_darmowa (B0 ∪ B3-ULS), P_model dla A i B; średnia różnica wyprzedzenia na epizod z przedziałem 95% **po odjęciu opóźnienia dostarczenia** (`PLAN.md` 2.2 pkt 8); odsetek ostrzeżonych ≥ 15 min; realny koszt dzień/noc i pełny koszt dla rodziny; krzywe dzień i noc; wyniki według sensora (G6/G7), według miesiąca, osobno fałdy czyste / strojenia / opisowe; rozrzut ziaren; liczba porównań z OOF wykonanych do tej pory (`PLAN.md` 1.4); adnotacje: „`known_at` syntetyczne dla 98% danych”, „miesiące rozwojowe, wynik orientacyjny”, „fałdy VIII–IX częściowo widziane przez eksperymenty poboczne”, „potwierdzenie prospektywne od 10.10.2026”.

## 8. Gdzie liczyć

| Zadanie | Gdzie | Uwagi |
|---|---|---|
| Etapy A–I | komputer właściciela, CPU (albo karta QNAP w kontenerze z limitem pamięci i CPU, bo obok działa produkcja) | wszystko pochodne z danych osoby zostaje w `ml/data/` |
| Strojenie (E) | komputer przez noc albo karta QNAP | po pomiarze czasu z etapu D |
| GRU/LSTM, Chronos-2 small (T8, T9) | karta QNAP 6 GB | mieści się z zapasem |
| Wstępne uczenie na danych publicznych (AZT1D CC BY 4.0, BrisT1D Open), potem dostrojenie lokalnie | Colab (T4) | **poza zakresem etapów A–I**; osobna decyzja właściciela; do Colaba trafiają tylko zbiory publiczne i kod, nigdy dane, OOF, wagi ani skalery pochodne z danych osoby |
| Chronos-2 120M, Gluformer | Colab | tylko badawczo, nie do produktu |

## 11. Etap J: druga osoba i potwierdzenie wsteczne uogólnienia

**Kim jest `osoba-testowa-2`** (inwentaryzacja 10.10.2026, gałąź `claude/osoba-testowa-2-etap0`, commit 11aafb2): osoba ucząca się (AAPS: wiek „teenage”), AAPS z SMB, pompa Accu-Chek Combo, Dexcom G6 przez cały okres; dane 6.08.2025–9.10.2026 szły **na żywo** (prawdziwe `known_at` z `_id`, bez paczek importu); 263 epizody poziomu 1 i 44 poziomu 2 (18,3 na pełny miesiąc; X 2025–II 2026 tylko 5–6 na miesiąc, III–IX 2026 20–39), 19% nocnych, pokrycie CGM 97%; coraz mniej wpisów ręcznych (węglowodany 139 → 19 g na dobę, SMB 91% insuliny bolusowej). Od 12.08.2026 drugie źródło CGM (348–386 odczytów na dobę); 4.10.2026 AAPS 3.3.1.2 → 3.4.2.6. Alarmów tej osoby nie znamy (B0 domyślne).

**Co daje, a czego nie.** Jest mniej różna od osoby 1, niż chcieliśmy (też pętla, też Dexcom, też Combo), więc nie odpowie na pytanie o osoby bez pętli ani o inne sensory. Daje za to dwie rzeczy, których osoba 1 dać nie może: **prawdziwe `known_at`** (sprawdzian naszego syntetycznego założenia) i **nietknięty okres 1.04–9.10.2026 ze 182 epizodami**, który może być potwierdzeniem wstecznym „czy model osoby 1 działa u nowej osoby”, bez czekania do wiosny 2027.

### J0. Decyzje zarejestrowane teraz (przed zajrzeniem w dane poza inwentaryzacją)

1. **Podział osoby 2:** `kalibracja` = 2025-08..2026-03 (około 60–70 epizodów; wyłącznie do reguły progu, uczenia wspólnego i dostrojenia; fałdy miesięczne XI, XII, I, II, III jako OOF kalibracyjne, bez poziomu „strojenia” ani „czystych”); `potwierdzenie wsteczne` = 2026-04-01..2026-10-09 (182 epizody, wykrywalny efekt około 3 min); `potwierdzenie prospektywne` od 10.10.2026 jak u osoby 1. **Nie strojimy niczego na osobie 2:** hiperparametry i E*/N* przejmujemy z osoby 1, bo to jest test „nowy klient”. Propozycja fałdów strojenia i czystych z `config/osoba-testowa-2.yaml` jest odrzucona (spaliłaby potwierdzenie). Klucze: `podzial.kalibracja: ["2025-08", "2026-03"]`, `podzial.faldy_kalibracyjne: [2025-11 … 2026-03]`, `podzial.potwierdzenie_wsteczne: {od_dnia: "2026-04-01", do_dnia: "2026-10-09"}`; `Split` rozszerzony o część `potwierdzenie_wsteczne`, `assign` ją oznacza, a `build.py` buduje ją dopiero po tagu z J2 (osobny plik `dataset-v2-potwierdzenie.parquet`).
2. **Czyszczenie nadmiarowych odczytów CGM** (reguły ustalone z agregatów inwentaryzacji, bez oglądania wyników; zatwierdzone 10.10.2026):
   - **między źródłami:** główne źródło doby = źródło z największą liczbą odczytów tego dnia (istniejące `main`); odczyty źródeł pobocznych odrzucamy, gdy główne ma odczyt w ±2,5 min; z pobocznego dopełniamy tylko przerwy głównego od 7,5 min (czyli gdy brakuje co najmniej jednego odczytu; dosłowne „ponad 10 min” psuło zgodność bit w bit u osoby 1, bo jedna brakująca próbka daje przerwę 598–600 s);
   - **w obrębie jednego źródła** (u osoby 2 od 12.08.2026 nadmiarowe odczyty, 348–386 na dobę, przychodzą z tego samego urządzenia co główne; 28% odstępów to 0,5–2 min z różnymi wartościami): odczyt bliżej niż 2,5 min od poprzedniego **przyjętego** odczytu tego samego źródła odpada, zostaje wcześniejszy. Reguła jest przyczynowa (w chwili t znamy poprzedni przyjęty odczyt), więc działa tak samo online jak offline. U osoby 1 nie zmienia nic (na 100 870 par kolejnych odczytów jednego źródła żadna nie jest bliżej niż 2,5 min). Wariant z rozdzielaniem strumieni po fazie 5-minutowej odrzucony: wymagałby analizy okna wstecznego.
   - **Zakres (wdrożone 10.10.2026, commit 31dad37 na gałęzi osoby 2):** obie reguły obowiązują **wszędzie, gdzie liczy się strumień CGM dla modeli**: etykiety, inwentaryzacja, cechy w `asof.py`. Dwie zatwierdzone różnice wobec pierwszego zapisu: (a) próg „bliżej niż” to **połowa odstępu sensora** (Dexcom 2,5 min; źródła co 1 min, np. Libre przez Juggluco, 30 s), bo stałe 2,5 min wycinałoby dwie trzecie odczytów źródeł jednominutowych; klasa sensora pochodzi z eksportu, więc reguła zostaje przyczynowa; (b) w cechach **nie ma dopełniania przerw z pobocznego źródła**, bo „główne źródło doby” zależy od całej doby, czyli od przyszłości; cechy używają okna ±2,5 min między źródłami. Wynik: osoba 1 bit w bit bez zmian; u osoby 2 w miesiącach kalibracji reguła A nie odrzuciła ani jednego odczytu, w oknie wstecznym odrzuca 2 243 (VIII), 3 305 (IX) i 812 (X do 9.10) odczytów, zgodnie ze zmianą 12.08. **Wyjątek:** odtworzenie B0-rodzina działa na surowych odczytach, bo tak działa produkcja (`buildReadings` usuwa tylko duplikaty co do milisekundy).
   - Testy na danych syntetycznych (dwa źródła; jedno źródło z odstępami 0,5–2 min i różnymi wartościami) i kontrola bit w bit na osobie 1. Dni 12.08.2026 i 4.10.2026 oznaczone jako zmiana reżimu. Pytanie do osoby 2: co zmieniło się 12.08.2026 (drugi telefon, druga aplikacja czytająca G6, nowy nadajnik)?
3. **Kontrola `known_at`** (zanim otworzymy okno wsteczne, na miesiącach kalibracji): B3-ULS i kandydaci policzeni dwa razy, z prawdziwym `known_at` i z syntetycznym według reguły osoby 1 (czas zdarzenia + jej 95. percentyle). Różnica wyprzedzenia i kosztu = oszacowanie błędu karty osoby 1; wpisujemy ją jako adnotację do karty osoby 1. Ogon opóźnień CGM (4,4% odczytów powyżej 15 min, 45 paczek po utracie sieci) potwierdza skalę testu „telefon offline”.
4. **Kalendarz szkolny:** cechy kalendarza szkolnego włączone dla osoby 2 (województwo: do podania przez właściciela); dla osoby 1 (dorosła) są stale „nie dotyczy”, więc w uczeniu wspólnym nie szkodzą.
5. **B0-rodzina osoby 2:** domyślne GlucareHub, chyba że właściciel poda rzeczywiste ustawienia przed J3.
6. **Ryzyko nocy:** liczone opisowo (19% nocnych, mało danych), bez decyzji.
7. **Rodzaj insuliny** obu osób z `devicestatus.configuration` do inwentaryzacji (model, szczyt, DIA, zmiany w czasie); w uczeniu wspólnym W i D cechy `insulin_peak_min` i `insulin_dia_min` są obowiązkowe (sekcja 4), bo inaczej model nie odróżni osoby na Fiaspie od osoby na NovoRapidzie. **Stan z inwentaryzacji 10.10.2026:** obie osoby Rapid-Acting Oref (szczyt 75 min, DIA 5 h), bez zmian w czasie, bez `icfg`; dla tej pary cechy są stałe i nic nie rozróżniają, zostają w kodzie na kolejne osoby.

### J1. Kandydaci na potwierdzeniu wstecznym (zamrażani po etapie H, przed otwarciem okna)

| Kandydat | Uczenie | Próg |
|---|---|---|
| **Z. „nowy klient”** (porównanie główne): zwycięzca etapu G (A albo B) z wagami `model-v1`, **bez dotrenowania** na osobie 2 | tylko osoba 1 | reguła progu z OOF osoby 2 z miesięcy kalibracji, potem krocząco co miesiąc (jak u nowego klienta po około 3 miesiącach) |
| W. model wspólny: ta sama konfiguracja, uczony na osobie 1 (całość rozwojowa) i osobie 2 (do końca poprzedniego miesiąca), dotrenowanie co miesiąc; bez cechy „która osoba”; bez ważenia osób (ważenie = eksperyment) | obie | jak wyżej |
| D. wspólny z dostrojeniem: W, potem dostrojenie na osobie 2 (TCN: E*/4 epok przy lr/10; LightGBM: dalsze N*/4 drzew z `init_model` na wierszach osoby 2) | obie | jak wyżej |
| O. osobisty osoby 2: ta sama konfiguracja, tylko jej dane, krocząco co miesiąc | osoba 2 | jak wyżej |
| P_darmowa osoby 2 = B0-rodzina ∪ B3-ULS | – | reguła progu |

- **Porównanie główne:** Z wobec P_darmowa, miara i trzy wyniki jak w `PLAN.md` 3.3 (różnica wyprzedzenia na epizod, w parach, bootstrap blokami dni). Pozostałe (W, D, O oraz różnice W−Z, D−Z, O−Z) są drugorzędne i tak oznaczone; odpowiadają na pytanie „czy dane nowej osoby poprawiają model i jak szybko”.
- Dla drugiego kandydata osoby 1 (ten, który nie wygrał w G) to samo opisowo.
- Kierunek odwrotny (uczenie na osobie 2, test na fałdach czystych osoby 1): opcjonalnie, opisowo, po J3.
- Wyniki osobno dla G6 (cały okres osoby 2) i według miesiąca; adnotacja o drugim źródle CGM od 12.08.2026 i o zmianie wersji AAPS 4.10.2026.

### J2–J4. Kolejność

1. **J0 teraz** (lokalny Claude Code, gałąź `claude/osoba-testowa-2-etap0`): reguła czyszczenia z testami, konfiguracja z nowymi kluczami, rozszerzenie `Split`, kontrola, że nic nie liczy się na okresie wstecznym; commit. Scalenie do `claude/gallant-noether-93ibt1` w spokojnym momencie (po STOP etapu B Groka, przed „dalej, etap C”).
2. **J1 po etapie B** (agent wykonawczy): zbiór v2 osoby 2 dla miesięcy kalibracji, punkty odniesienia, OOF kalibracyjne, kontrola `known_at` (J0.3). STOP.
3. **J2 po etapie H:** lista kandydatów Z, W, D, O z konfiguracjami i wagami, reguła progu, porównanie główne; commit z tagiem `kandydaci-osoba2`. STOP: właściciel potwierdza.
4. **J3:** jednorazowe zbudowanie `dataset-v2-potwierdzenie.parquet` osoby 2 i policzenie wszystkich kandydatów w oknie 1.04–9.10.2026 krocząco co miesiąc; **karta „nowy klient”** (format karty v1 z sekcji 7, z adnotacjami). STOP.
5. **J4:** wnioski do `PLAN.md` (czy model osoby 1 przenosi się; czy uczenie wspólne albo dostrojenie pomaga i po ilu tygodniach danych nowej osoby); osoba 2 dołącza do trybu cichego od 10.10.2026.

**Czego ten etap nie powie:** nic o osobach bez pętli, o Libre ani o dzieciach poniżej wieku nastoletniego. Do tego potrzebna jest trzecia osoba o innym profilu.

## 9. Najczęstsze błędy, których tu pilnujemy

1. **Przeciek z przyszłości:** cechy z dokumentów po `known_at`, „najbliższy” odczyt zamiast „ostatni znany”, etykiety sięgające za koniec okresu uczenia, okna TCN ze stosu wierszy, `po_zmianie_rezimu` jako cecha. Testy 1–2 z `PLAN.md` 9 i lista wykluczeń z sekcji 4.
2. **Wczesne zatrzymanie, próg albo wybór konfiguracji na miesiącu oceny.** Walidacja wewnętrzna, OOF i poziomy fałdów rozwiązują to strukturalnie; wynik główny tylko na fałdach czystych.
3. **Próg z innej skali.** OOF wcześniejszych modeli ma inną skalę logitów niż model oceniany; Platt na walidacji wewnętrznej każdego modelu (5.3).
4. **Porównanie przy różnym koszcie.** Wszystko przy tym samym budżecie, z tej samej reguły progu i z tą samą histerezą.
5. **Wnioski z jednego ziarna albo z jednego okresu.** Pięć ziaren, cztery fałdy strojenia, cztery czyste.
6. **Miara „wykryte gdziekolwiek przed spadkiem”.** Główna miara: ostrzeżone ≥ 15 min wcześniej i różnica wyprzedzenia na epizod.
7. **Zapobieżone niskie jako fałszywe alarmy.** Klasy z `PLAN.md` 3.2 i analizy czułości (a)/(b).
8. **Ładowanie wag `.pt` zwykłym `torch.load`.** Zawsze `weights_only=True` albo ONNX.
9. **Wnioski o osobach bez pętli** z danych osoby z pętlą (`PLAN.md` 0).
10. **Zbyt optymistyczne szacunki czasu.** Mierzymy, zanim planujemy strojenie.

## 10. Czego potrzebuje agent wykonawczy

- **Świeży klon** gałęzi `claude/gallant-noether-93ibt1` (nie katalog, w którym działa inna sesja). Gałąź na origin musi być kompletna: kod etapu 2 (B3-ULS i inne punkty odniesienia, reguła progu, LightGBM, alarm z prognozy, karta v0) **wypchnięty przez właściciela przed startem**; jeśli w repo go nie ma, agent pisze go w etapie C według definicji z sekcji 2 i `PLAN.md` 4 i odtwarza liczby karty v0.
- Python 3.11; `ml/requirements.txt` plus `ml/requirements-ml.txt` (jest: torch CPU z `--extra-index-url`, lightgbm, scikit-learn, optuna, mlflow, onnx, onnxruntime). `MLFLOW_TRACKING_URI=file:ml/mlruns` **i `MLFLOW_ALLOW_FILE_STORE=true`** (MLflow 3.17 inaczej odmawia zapisu do pliku), Optuna ze składem sqlite w `ml/data/`. Na macOS PyTorch i LightGBM w osobnych procesach (konflikt `libomp`). Sieci na MPS (Mac) albo na karcie QNAP; torch z wersji CPU nie ma CUDA, więc na QNAP-ie potrzebna osobna instalacja z CUDA.
- Lokalne Mongo w Dockerze z odtworzoną kopią (`README.md`, etap 0) albo gotowe `ml/data/osoba-testowa-1/raw/*.jsonl` (około 1,7 GB), plik `ml/data/_lokalne/osoba-testowa-1.env` (agent go nie otwiera; czyta go kod).
- Node ≥ 23.6 i `npm ci` w `backend/` tylko do odświeżania wzorców testu 3.
- Kopia zapasowa `ml/data/` zrobiona przez właściciela przed startem agenta.
- Prawo do commitów na gałąź; bez pull requestów; nic na `main`; bez `--force`.
