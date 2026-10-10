# Przepis na szkolenie: model ostrzegający o niskim dla jednej osoby

Stan na 10.10.2026. Ten dokument uzupełnia `PLAN.md` (protokół eksperymentu: dane, ocena, reguła decyzji) o **konkretny przepis treningowy**: jakie modele, jakie etykiety, jakie ustawienia, w jakiej kolejności i co ma wyjść na końcu. Gdzie `PLAN.md` i ten plik się różnią, obowiązuje sekcja 1 poniżej (poprawki), a resztę rozstrzyga `PLAN.md`.

Osoba: `osoba-testowa-1` (dorosła, AAPS z SMB i Dynamic ISF, Dexcom G6 do stycznia 2026, G7 od marca 2026, ponad rok danych, 424 epizody poziomu 1). Dane leżą tylko w `ml/data/` i nigdy nie trafiają do gita.

---

## 0. Co już wiemy (etapy 0–2 i eksperymenty poboczne)

| Źródło | Wynik | Wniosek |
|---|---|---|
| Karta v0 (fałdy XI, XII, III, IV; 130 epizodów) | TCN z insuliną i posiłkami: +4,4 min wyprzedzenia na epizod wobec najlepszej darmowej reguły [2,2; 6,8]. LightGBM: +3,7 min [0,7; 7,0]. Oba przekraczają budżet fałszywych alarmów w dzień (1,6–2,0 na dobę zamiast 1) | model pomaga, ale próg ustawiony na starszych miesiącach nie przenosi się na nowsze |
| Karta v0 | najlepsza darmowa reguła to B3-ULS (prognoza liniowa ≤ 55 w 20 min): 41% epizodów ostrzeżonych ≥ 15 min wcześniej; prognoza AAPS 23% | przeciwnikiem modelu jest prosta reguła, nie AAPS |
| Karta v0, krzywe przy stałym budżecie | w dzień: alarm z prognozy 45%, TCN 38%, B3-ULS 35%, LightGBM-klasyfikator 32% | próg w mg/dL (alarm z prognozy) przenosi się lepiej niż próg na prawdopodobieństwie |
| Karta v0 | ryzyko nocy o 21:30: AUC 0,54 | wynik negatywny; nie rozwijamy |
| Eksperymenty poboczne właściciela (test 19.09–10.10, 29 epizodów) | TCN v2: 90–93% „wykrytych” przy 0,5–0,8 FA/dobę, mediana wyprzedzenia 10 min; LightGBM najlepsze MAE (16,9 / 25,6) | TCN rozpoznaje dobrze, ale większość wykryć przychodzi 5–15 min przed spadkiem; wyniki na walidacji były niższe (75–77%) |
| Literatura (`research/ml-podpowiedzi.md`, sekcja 7) | ML dodaje do prostych reguł kilka procent, insulina i węglowodany około 2,5%; wygrywają małe modele; zwycięzca BrisT1D to LightGBM na CPU | nie oczekujemy cudu; celem jest kilka **prawdziwych i powtarzalnych** minut wyprzedzenia |

**Uczciwe oczekiwanie:** dobrze wyszkolony model da rodzinie kilka minut więcej na epizod i kilkanaście punktów procentowych więcej epizodów ostrzeżonych ≥ 15 min wcześniej, przy tym samym koszcie alarmów. Jeśli ktoś pokazuje 93% przy 10 min wyprzedzenia, to miara, nie model, robi wrażenie.

## 1. Poprawki do `PLAN.md` v3 (do wpisania jako v4)

1. **Miesiące potwierdzenia maj–październik 2026 są zużyte.** Eksperymenty poboczne uczyły na danych do lipca, a walidowały i testowały na sierpniu–październiku. Te miesiące przechodzą do rozwojowych. **Potwierdzenie liczymy prospektywnie na danych od 10.10.2026** (tryb cichy, prawdziwe `known_at`). Przy około 35 epizodach miesięcznie moc z `PLAN.md` 2.2 przyjdzie około marca–kwietnia 2027; pierwsza ocena po 25 nowych epizodach, kolejne co 25 (granice sekwencyjne).
2. **Fałdy rozwojowe:** 2025-11, 2025-12, 2026-03, 2026-04, 2026-05, 2026-06, 2026-07, 2026-08, 2026-09 (październik do 9.10 jako ostatni, niepełny fałd tylko opisowo). Do strojenia (Optuna) używamy 4 fałdów: 2025-12, 2026-04, 2026-06, 2026-09; wynik końcowy zawsze na wszystkich.
3. **Wczesne zatrzymanie i wybór modelu nigdy na miesiącu oceny.** Walidacja wewnętrzna = ostatnie 21 dni z danymi przed fałdem, z 1 dniem przerwy. Miesiąc oceny służy wyłącznie do liczenia wyniku.
4. **Główny model to para, nie jeden model** (sekcja 2): prognoza wartości (LightGBM) plus detektor niskich (TCN), z regułą B3-ULS jako podłogą. Sekcja 6 `PLAN.md` („sieci uczymy jako prognozy, nie klasyfikatory”) zostaje dla prognozy wartości; detektor niskich jest klasyfikatorem wielohoryzontowym, bo tego potrzebuje alarm.
5. **Etykiety wielohoryzontowe** (sekcja 3) obok obecnej `z1`.
6. **Reguła progu:** do wyboru spośród trzech wariantów (90 dni z danymi, 30 dni, próg dostrajany codziennie z okna 14 dni), na wynikach poza próbą. Wybór zapada przed zamrożeniem i jest wpisywany do konfiguracji.
7. **Ryzyko nocy (Z5):** zamknięte jako wynik negatywny.
8. **Obliczenia:** wszystko na komputerze właściciela (CPU) albo na karcie QNAP. **Dane osoby nie idą do Colaba.** Colab tylko do uczenia na danych publicznych (sekcja 8).
9. **Eksperymenty poboczne** (Gluformer, GlucoFM, TCN v1/v2) zapisane w `PLAN.md` 6.1 jako eksploracyjne, z adnotacją o licencjach niekomercyjnych Gluformera i GlucoFM (nie do produktu).

## 2. Jaki model: decyzja i uzasadnienie

**Para modeli plus reguła:**

| Składnik | Co robi | Dlaczego |
|---|---|---|
| **A. LightGBM, prognoza wartości** | przewiduje zmianę cukru za 30 i 60 min (mediana i kwantyle P10/P90) | najlepsze MAE ze wszystkiego, co testowano; CPU; z P10 powstaje **alarm z prognozy** z progiem w mg/dL, który miał najlepszą krzywą przy stałym budżecie |
| **B. TCN, detektor niskich** | daje szansę początku epizodu w oknach 15–30, 30–45 i 45–60 min | najdłuższe wyprzedzenie w karcie v0; 40–100 tys. parametrów, 0,5 MB, licencja bez ograniczeń, inferencja poniżej 1 ms na CPU |
| **C. B3-ULS, reguła** | prognoza liniowa ≤ 55 w 20 min | działa z samego CGM u każdego klienta; podłoga, poniżej której model nie może spaść; też jako cecha do złożenia |
| **D. Złożenie (stacking)** | regresja logistyczna na wynikach A, B, C poza próbą | tanie, zwykle stabilniejsze niż każdy składnik osobno |

Ostateczną politykę alarmu wybieramy spośród: alarm z prognozy (A), TCN (B), złożenie (D). Kryterium: miara z `PLAN.md` 3.3 na wszystkich fałdach.

**Czego nie używamy i dlaczego:**
- Gluformer, GlucoFM: licencje niekomercyjne; architektury na 135M parametrów nie mają sensu dla jednej osoby.
- Duże transformery: za mało danych (około 60 tys. kroków, 1,3 tys. dodatnich).
- Chronos-2: tylko jako opcjonalne porównanie badawcze (T9 w `PLAN.md`), nie kandydat do produktu na tym etapie.
- Klasyfikator LightGBM na `z1`: zostaje jako punkt odniesienia, ale w karcie v0 był najsłabszy z modeli.

## 3. Etykiety

Wszystkie etykiety z surowego `entries.sgv` po deduplikacji (nigdy z wygładzonego `suggested.bg`), epizody według `PLAN.md` 2.5 (`ghml/labels.py`).

| Etykieta | Definicja | Do czego |
|---|---|---|
| `z1` (istniejąca) | początek epizodu poziomu 1 w (t, t+30] | zgodność z kartą v0, klasyfikator odniesienia |
| `h0` | początek epizodu w (t, t+15] | pełny obraz; alarm z tej głowicy jest „spóźniony” |
| `h1` | początek epizodu w (t+15, t+30] | **główna głowica alarmu** |
| `h2` | początek epizodu w (t+30, t+45] | wyprzedzenie 30–45 min |
| `h3` | początek epizodu w (t+45, t+60] | pomocnicza |
| `ttl` | minuty do pierwszego odczytu < 70, obcięte na 60 | wariant regresyjny (T1 dla detektora) |
| `z4_30`, `z4_60` (istniejące) | cukier za 30 i 60 min | prognoza wartości |
| `d30`, `d60` | `(z4 − cgm_t) / 50` | cel LightGBM i głowicy regresyjnej TCN (zmiana łatwiejsza niż wartość) |

**Wynik detektora do alarmu:** `s = 1 − (1 − h1)(1 − h2)`, czyli „epizod zacznie się 15–45 min od teraz”. Alternatywa do porównania: `s = h1 + h2 + h3`.

**Maska wierszy treningowych** (`training_mask` w `labels.py`): poza epizodem i jego 15-minutowym potwierdzeniem końca, bez wyniku nieznanego, z odczytem CGM nie starszym niż 10 min, cukier ≥ 70. Głowice regresyjne: dodatkowo `z4` niepuste.

## 4. Cechy

Źródło prawdy: `ghml/features.py`. Każda cecha w chwili t liczona tylko z dokumentów z `known_at ≤ t`.

**Dla LightGBM (tabela, jeden wiersz na krok):**
- CGM: `cgm`, `cgm_age_min`, `d5`, `d15`, `d30`, `slope15`, `slope30`, `accel`, `min60`, `max60`, `std60`, `mean120`, `n60`, `below70_now`, `share_below70_24h`, `min_since_low_start`, `in_low_run`;
- czas: `hour_sin`, `hour_cos`, `dow`, `weekend`, `holiday`, `night`;
- pętla (`loop_features`): IOB, COB, aktywność insuliny, baza tymczasowa względem profilu, minuty zerowej bazy w 30 min, suma SMB 30/60 min, `eventualBG`, minimum `predBGs` na 30 i 60 min, `sensitivityRatio`, `carbsReq`, cel tymczasowy i powód, wiek `devicestatus`;
- wpisy terapii (`treatment_features`, do T5 b): bolusy `NORMAL` 30/60/120 min, węglowodany 30/60/120 min, minuty od posiłku, własna aktywna insulina i węglowodany z profilu;
- sprzęt: wiek wkłucia i sensora, pierwsze 2 h sensora;
- dodatkowo jako cechy: wyniki reguł B3-ULS i B5 (minimum `predBGs`), bo model może się nauczyć, kiedy im ufać.

**Dla TCN (sekwencja L = 48 kroków = 4 h, kanały):** `cgm`, `d5`, IOB, COB, aktywność insuliny, baza względem profilu, SMB w kroku, węglowodany w kroku, cel, `hour_sin`, `hour_cos`, plus flaga braku dla każdego kanału, który może brakować (CGM, pętla, wpisy). Skalowanie stałymi (średnia, odchylenie) ustalonymi raz i zapisanymi w konfiguracji, jak w TCN v2 właściciela; nie dopasowywać skalera do danych oceny.

**Zestawy do porównania (T5):** (a) CGM + czas; (b) + wpisy terapii; (c) + pętla; (d) + sprzęt. Dla osoby z pętlą zestaw (b) nie może zawierać SMB, baz tymczasowych ani IOB z AAPS.

## 5. Fałdy, walidacja wewnętrzna, próg

```
          ... | uczenie ............................ | 1 dzień | walidacja wewn. 21 dni | 1 dzień | MIESIĄC OCENY |
                                                     ^ wczesne zatrzymanie i wybór liczby drzew tylko tutaj
          wyniki poza próbą z WCZEŚNIEJSZYCH miesięcy oceny -> reguła progu dla tego miesiąca
```

1. **Fałd = miesiąc oceny.** Uczenie na wszystkim wcześniejszym (z pominięciem miesięcy bez danych), walidacja wewnętrzna = ostatnie 21 dni z danymi przed fałdem, 1 dzień przerwy po obu stronach.
2. **Wczesne zatrzymanie:** TCN na PR-AUC głowic `h1`+`h2` na walidacji wewnętrznej (cierpliwość 6 epok); LightGBM na stracie walidacji wewnętrznej (`early_stopping_rounds` 200).
3. **Wyniki poza próbą (OOF):** prognozy modelu na miesiącu oceny zapisujemy do pliku. Z nich liczy się: reguła progu dla kolejnych miesięcy, kalibracja, złożenie (stacking), krzywe i karta.
4. **Reguła progu** (jeden z trzech wariantów, wybrany w etapie F): próg dla miesiąca k liczony wyłącznie z OOF z miesięcy wcześniejszych, tak, żeby wyraźnie fałszywe mieściły się w budżecie (dzień ≤ 1 na dobę, noc ≤ 2 na tydzień; osobne progi dzień/noc). Dla pierwszego fałdu (listopad) OOF powstaje z fałdu wewnętrznego: uczenie na sierpniu–wrześniu, prognoza na październiku.
5. **Kalibracja:** Platt (regresja logistyczna na logit wyniku) dopasowana na OOF z wcześniejszych fałdów. Dotyczy komunikatów „X% ryzyka”; alarmu nie zmienia.

## 6. Przepis treningowy

### 6.1 LightGBM, prognoza wartości (składnik A)

- Cel: `d30` i `d60` osobno; trzy modele na horyzont: `objective = huber` (mediana) oraz `quantile` z `alpha` 0,1 i 0,9.
- Ustawienia startowe: `learning_rate 0.03`, `num_leaves 31`, `min_data_in_leaf 300`, `feature_fraction 0.8`, `bagging_fraction 0.8`, `bagging_freq 1`, `lambda_l2 5`, `n_estimators 3000` z wczesnym zatrzymaniem. Pięć ziaren przez `seed` bagowania; wynik = średnia.
- **Alarm z prognozy:** alarm, gdy `cgm_t + 50·P10_30 < θ` (θ w mg/dL, z reguły progu; typowo 70–90). Wariant: minimum z prognoz 30 i 60.
- Klasyfikator odniesienia na `z1`: `objective = binary`, `scale_pos_weight 3`, `min_data_in_leaf 300`, monotoniczność: malejąca po `cgm`, rosnąca po `−slope15`.

### 6.2 TCN, detektor niskich (składnik B)

Architektura (jak TCN v2 właściciela, z poprawkami):
- 4 bloki przyczynowych splotów 1D, jądro 3, dylatacje 1-2-4-8, 48–64 kanałów, połączenia resztkowe, dropout 0,1–0,2, GELU albo ReLU;
- wyjścia z ostatniego kroku: głowica regresyjna (`d30`, `d60`), głowica klasyfikacyjna (`h0`, `h1`, `h2`, `h3`), opcjonalnie `ttl`;
- około 40–100 tys. parametrów. Większy model nie ma na czym się uczyć.

Strata: `Huber(d30, d60) + w · BCE(h0..h3, pos_weight p)`, startowo `w = 1`, `p = 3`; maska wierszy z sekcji 3.

Pętla uczenia:
- AdamW, `lr 1e-3`, `weight_decay 1e-4`, paczka 512, najwyżej 40 epok;
- harmonogram: 1 epoka rozgrzewki, potem cosinus do `lr/20`;
- obcinanie gradientów do normy 1,0;
- wczesne zatrzymanie na PR-AUC (`h1`+`h2`) walidacji wewnętrznej, cierpliwość 6, zapis najlepszych wag;
- **5 ziaren**, wynik = średnia logitów; raportujemy rozrzut między ziarnami;
- **augmentacja tylko w uczeniu:** szum gaussowski ±3 mg/dL na kanale CGM; losowe ukrycie grupy kanałów pętli albo wpisów na całe okno z p = 0,15 (flaga braku = 1). To przygotowuje model na telefon offline i na osoby bez pętli.

Czas: około 1 min na model na CPU (8 wątków), czyli 5 ziaren × 9 fałdów ≈ 45 min na jedną konfigurację.

### 6.3 Strojenie (Optuna)

- Osobno dla TCN i LightGBM. Cel: średnia PR-AUC (`h1`+`h2`, a dla LightGBM: MAE `d30` przy `cgm_t < 120` i PR-AUC alarmu z prognozy) na **4 fałdach strojenia** (2025-12, 2026-04, 2026-06, 2026-09), jedno ziarno na próbę.
- TPE, 150 prób TCN i 150 prób LightGBM, `MedianPruner` po 3 epokach (TCN) / 300 drzewach (LightGBM).
- Przestrzeń TCN: kanały {32, 48, 64, 96}, dylatacje {1-2-4-8, 1-2-4-8-16}, L {24, 36, 48, 72}, dropout 0–0,3, lr 3e-4–3e-3 (log), weight decay 1e-5–1e-3 (log), `p` 1–5, `w` 0,5–2, szum 0–5 mg/dL, p ukrycia 0–0,3.
- Przestrzeń LightGBM: `num_leaves` 15–127, `min_data_in_leaf` 100–1000, `learning_rate` 0,01–0,1 (log), `feature_fraction` 0,5–1, `lambda_l2` 0–20, `min_gain_to_split` 0–1.
- Po strojeniu: 5 najlepszych konfiguracji uczymy z 5 ziarnami na **wszystkich** fałdach; wybór = średnia minus jedno odchylenie między ziarnami (karzemy niestabilne).
- Szacowany czas na CPU: TCN 150 prób × 4 fałdy × ~1 min ≈ 10 h bez przerywania, realnie 4–6 h z przerywaniem; LightGBM podobnie. Jedna noc na komputerze. Na karcie QNAP 3–5× szybciej. Colab niepotrzebny.

### 6.4 Złożenie (składnik D)

Regresja logistyczna (z regularyzacją L2) na OOF: logit wyniku TCN `s`, `cgm_t + 50·P10_30`, `cgm_t + 50·P50_30`, wynik B3-ULS (minuty do 55 z prognozy liniowej), `slope15`, `night`. Uczona na OOF z wcześniejszych fałdów, oceniana na kolejnych, jak każdy model. Nic więcej: złożenie ma być proste.

### 6.5 Kolejność eksperymentów toru 2 (po strojeniu)

Każda zmiana jedna naraz, przyjęcie według `PLAN.md` 1.4 (przedział wyklucza zero i zysk większy niż rozrzut ziaren):
1. T5: zestawy cech (a)→(b)→(c)→(d) na TCN i LightGBM;
2. etykieta: `z1` vs `h1`+`h2` vs `ttl`;
3. T2: strata regresyjna (Huber vs kwantylowa) i `p` dla BCE;
4. T3: długość okna L;
5. T6: okno uczenia (wszystko vs ostatnie 6 miesięcy vs wagi malejące z wiekiem danych, półokres 90 dni);
6. augmentacja włączona vs wyłączona, osobno test „telefon offline” (`PLAN.md` 12.2);
7. T8: GRU i LSTM o podobnej liczbie parametrów jako kontrola, 5 ziaren;
8. T10: krzywa uczenia na ostatnim fałdzie (1, 2, 3, 6, 9 miesięcy);
9. T9 (opcjonalnie): Chronos-2 small bez treningu z IOB/COB jako kowariatami.

## 7. Co ma wyjść (kryteria odbioru)

| Etap | Wynik | Kryterium przejścia |
|---|---|---|
| A. Plan v4 | `PLAN.md` z poprawkami z sekcji 1, zatwierdzony przez właściciela | commit z tagiem `plan-v4` |
| B. Zbiór v2 | `dataset-v2.parquet` dla miesięcy rozwojowych do 9.10.2026, z nowymi etykietami i cechami; testy 1–6 z `PLAN.md` 9 przechodzą także dla sekwencji TCN | wszystkie testy zielone; skrót w `dataset-v2.json` |
| C. Punkty odniesienia | B0-rodzina, B0-próg, B3, B3-ULS, B4, B5, B6 na wszystkich 9 fałdach z regułą progu | tabela i krzywe zapisane w MLflow |
| D. Modele bazowe | LightGBM (A) i TCN (B) z ustawieniami startowymi, 5 ziaren, OOF zapisane | PR-AUC i MAE na fałdach, rozrzut ziaren |
| E. Strojenie | Optuna dla A i B, 5 najlepszych z 5 ziarnami | tabela 10 najlepszych z rozrzutem |
| F. Reguła progu | porównanie trzech wariantów na OOF: realny koszt dzień/noc i wyprzedzenie względem B3-ULS | wybór wpisany do `config/osoba-testowa-1.yaml` |
| G. Finaliści | alarm z prognozy, TCN, złożenie: pełna symulacja alarmów (`alerts_sim.py`) na wszystkich fałdach, analizy czułości 8a/8b, przegląd 20–30 przypadków z wykresami | **karta przewagi v1-rozwojowa** |
| H. Zamrożenie | tag `model-v1`: konfiguracje, wagi, skaler, reguła progu, kalibracja, skrót danych | wagi zapisane bezpiecznie (`state_dict`, ładowanie `weights_only=True`, opcjonalnie ONNX) |
| I. Tryb cichy | skrypt nocny: nowe dane od 10.10.2026 → wyniki A, B, D, B3-ULS → zapis alarmów bez wysyłania; raport co 25 nowych epizodów | pierwszy raport po około 3–4 tygodniach |

**Karta przewagi v1-rozwojowa** (jedna strona): wiersze B0-70 (opisowo), B0-rodzina, P_darmowa (B0 ∪ B3-ULS), P_model dla każdego finalisty; średnia różnica wyprzedzenia na epizod z przedziałem 95%; odsetek ostrzeżonych ≥ 15 min; realny koszt dzień/noc i pełny koszt dla rodziny; krzywe dzień i noc; wyniki według sensora (G6/G7) i według miesiąca; rozrzut ziaren; adnotacja „`known_at` syntetyczne dla 98% danych; miesiące rozwojowe, wynik orientacyjny; potwierdzenie prospektywne od 10.10.2026”.

## 8. Gdzie liczyć

| Zadanie | Gdzie | Uwagi |
|---|---|---|
| Etapy B, C, D, F, G, I | komputer właściciela, CPU | minuty do godzin |
| Strojenie (E) | komputer przez noc albo karta QNAP (kontener z limitem pamięci i CPU, bo obok działa produkcja) | 4–6 h CPU na model |
| GRU/LSTM, Chronos-2 small | karta QNAP 6 GB | mieści się z zapasem |
| **Wstępne uczenie na danych publicznych** (AZT1D CC BY 4.0, BrisT1D Open), potem dostrojenie lokalnie | **Colab (T4)** | jedyne sensowne użycie Colaba; wagi wracają na komputer, dane osoby nie wychodzą |
| Chronos-2 120M, Gluformer | Colab | tylko badawczo, nie do produktu |

**Zasada:** dane `osoba-testowa-1` nie opuszczają komputera właściciela i QNAP-a. Do Colaba trafiają tylko zbiory publiczne.

## 9. Najczęstsze błędy, których tu pilnujemy

1. **Przeciek z przyszłości:** cechy z dokumentów po `known_at`, okna CGM „najbliższy” zamiast „ostatni znany”, etykiety sięgające za koniec okresu uczenia. Pilnują testy 1–2 z `PLAN.md` 9; muszą obejmować sekwencje TCN.
2. **Wczesne zatrzymanie i próg na miesiącu oceny.** Zawyża wynik o kilka punktów. Walidacja wewnętrzna i OOF rozwiązują to strukturalnie.
3. **Strojenie na jednym okresie.** Dopasowuje ustawienia do 7 tygodni. Cztery fałdy strojenia, wszystkie fałdy do wyniku.
4. **Porównanie przy różnym koszcie.** Każdy model i każda reguła dostaje próg z tej samej reguły progu i jest oceniany przy tym samym budżecie.
5. **Wnioski z jednego ziarna.** Rozrzut między ziarnami bywa większy niż różnica między modelami.
6. **Miara „wykryte gdziekolwiek przed spadkiem”.** Zawyża wyniki wszystkim; alarm 2 minuty przed spadkiem rodzinie nie pomaga. Główna miara: ostrzeżone ≥ 15 min wcześniej i różnica wyprzedzenia na epizod.
7. **Zapobieżone niskie jako fałszywe alarmy.** Klasy „prawie”, „zapobieżony”, „prawdopodobnie leczony” z `PLAN.md` 3.2 i 12.9.
8. **Ładowanie wag `.pt` zwykłym `torch.load`.** Wykonuje kod z pliku. Zawsze `weights_only=True` albo ONNX.
9. **Wnioski o osobach bez pętli** z danych osoby z pętlą. Zakaz z `PLAN.md` 0.

## 10. Czego potrzebuje agent wykonawczy

- Python 3.11, pakiety z `requirements.txt` plus: `lightgbm`, `scikit-learn`, `torch` (CPU), `optuna`, `mlflow`; opcjonalnie `onnx`, `onnxruntime`, `chronos-forecasting`.
- Lokalne Mongo w Dockerze z odtworzoną kopią (`README.md`, etap 0) albo gotowe pliki `ml/data/osoba-testowa-1/raw/*.jsonl`.
- Node ≥ 23.6 i `npm ci` w `backend/` tylko do odświeżania wzorców testu 3.
- Prawo do commitów na gałąź `claude/gallant-noether-93ibt1`; bez pull requestów; nic na `main`.
