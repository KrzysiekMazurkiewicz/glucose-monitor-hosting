# Plan: model na danych jednej osoby

Cel: sprawdzić, jaką przewagę daje model w porównaniu z najlepszym alarmem, jaki rodzina może mieć dziś, i przećwiczyć różne sposoby uczenia na ponad roku danych jednej osoby. Tło i źródła: `research/ml-podpowiedzi.md` (sekcja 6: pułapki w danych AAPS; sekcja 8: arena).

Stan na 10.10.2026. **Wersja 4:** wersja 3 z poprawkami z `TRENING.md` sekcja 1 (zebrane w sekcji 13; zmienione miejsca oznaczone „v4”). Wersja 3: wersja 2 (po recenzji trzech niezależnych recenzentów: metodyka i statystyka, realność danych, przewaga produktowa) uzupełniona o wynik etapu 0 i decyzje właściciela dla osoba-testowa-1 (sekcja 12). Danych nie ma w repozytorium i nie wolno ich tu dodawać (sekcja 9).

---

## Skrót

1. **Eksport i inwentaryzacja.** Z odtworzonej kopii bazy, nigdy z działającej instancji. Inwentaryzacja liczy epizody i opóźnienia danych, wykrywa importy i zmiany sprzętu, a na tej podstawie wybiera punkt cięcia danych i liczy, jaką różnicę w ogóle da się wykryć.
2. **Dane bez podglądania przyszłości.** Każdy dokument jest widoczny dopiero od chwili, gdy trafił do Nightscouta. Automatyczne testy tego pilnują.
3. **Tor 1, minimum (MVP): czy model daje przewagę.**
   - Tylko ostrzeżenie o niskim za 30 min.
   - Uczciwe punkty odniesienia, każdy strojony do tego samego kosztu fałszywych alarmów, w tym najlepszy alarm, jaki rodzina może ustawić dziś w GlucareHub.
   - Modele: regresja logistyczna i LightGBM.
   - Osobno dzień i noc. Wynik: karta przewagi v0 na miesiącach rozwojowych.
4. **Tor 2: ćwiczenie różnych sposobów uczenia.** Na prognozie wartości i gęstych miarach, gdzie różnice da się zmierzyć. Zmianę przyjmujemy tylko, gdy jej zysk jest większy niż szum.
5. **Zamrożenie i jednorazowe potwierdzenie.**
   - Konfigurację zapisujemy w gicie z tagiem.
   - Potem jeden raz liczymy wynik na miesiącach potwierdzenia, które do tej pory leżały nietknięte.
   - Wynik ma trzy możliwe postacie: przewaga, brak istotnej przewagi, nierozstrzygnięte.
6. **Nierozstrzygnięte albo przewaga:** model działa w trybie cichym na nowych danych (prospektywnie), z oceną co 25 nowych epizodów.

## 0. Na jakie pytania odpowiadamy

| # | Pytanie | Gdzie |
|---|---|---|
| P1 | O ile wcześniej i ile więcej niskich ostrzeże system „alarm rodziny + model” w porównaniu z „alarm rodziny + najlepszy darmowy sygnał”, przy tym samym koszcie fałszywych alarmów w dzień i w nocy? | Tor 1 |
| P2 | Czy model jest lepszy od tego, co już jest za darmo: próg ustawiony wyżej, trend, AR2 Nightscouta, prognoza AAPS i `carbsReq`? Porównujemy polityki alarmowe, nie „czy model prognozuje lepiej niż AAPS”. | Tor 1 |
| P3 | Który sposób uczenia jest najlepszy dla tej osoby? | Tor 2 |
| P4 | Ile miesięcy danych trzeba? Odpowiedź orientacyjna, na gęstych miarach. | Tor 2 |
| P5 | Co u tej osoby dodają wpisy terapii (bolusy, węglowodany) i stan pętli w porównaniu z samym CGM? | Tor 2 |
| P6 | Czy wieczorem da się ocenić ryzyko niskiego w nocy lepiej niż prostą regułą? | Tor 1, drugie MVP |

**Zakaz nadinterpretacji.** Wyniki dotyczą tej jednej osoby. Na danych z pętli wyniki „sam CGM” nie mówią, jak model zadziała u osób bez pętli: pętla wygładza cukier i zapobiega części niskich. Karta przewagi nie może zawierać wniosków o grupach A i B. Do tego potrzebne są prawdziwe osoby z tych grup.

## 1. Zasady (ustalone przed wynikami)

1. **Miesiące potwierdzenia są nietknięte do etapu 5.** Nie liczymy na nich niczego, także punktów odniesienia ani inwentaryzacji wyników (poza zliczeniem epizodów). **v4:** dla osoba-testowa-1 potwierdzenie jest prospektywne: dane od 10.10.2026 (po czasie zdarzenia); wszystko do 9.10.2026 23:59:59 Europe/Warsaw jest rozwojowe (13.1).
2. **Wstępna rejestracja.** Przed otwarciem miesięcy potwierdzenia zapisujemy w gicie z tagiem: tabelę podziałów, definicje, główną miarę, regułę decyzji, punkty pracy, listę cech, konfigurację zwycięzcy i skrót danych.
3. **Wybór na gęstych miarach, decyzja na alarmach.** Warianty wybieramy na miarach liczonych dla każdego 5-minutowego kroku (dużo próbek). Symulację alarmów, która ma mało epizodów, robimy tylko dla 2–3 ostatnich kandydatów i do decyzji.
4. **Zmianę przyjmujemy tylko, gdy wygrywa wyraźnie.** Przedział niepewności zysku musi wykluczać zero, a zysk musi być większy niż wahanie między ziarnami losowości. Inaczej zostaje prostsza wersja. Liczbę wykonanych porównań zapisujemy.
5. **Bez podglądania przyszłości.** Pilnują tego testy z sekcji 9.
6. **Pełna powtarzalność:** MLflow zapisuje konfigurację, ziarno, skrót danych i wyniki.
7. **Dane poza gitem.** `ml/data/` i `ml/mlruns/` są w `.gitignore`. Notatniki commitujemy bez wyników komórek (`nbstripout`).

## 2. Dane

### 2.1 Eksport

- **Dane z GlucareHub:** nocną kopię (`mongodump`) bazy `ns_<subdomena>` odtwarzamy na osobnej maszynie i czytamy przez pymongo. `mongorestore` zachowuje `_id`. Nigdy nie odpytujemy działającej instancji: kontener Nightscouta ma około 192 MB pamięci, a zapytanie o miesiąc `devicestatus` może go zabić. Wtedy AAPS przestaje wysyłać dane, a rodzina dostaje alarm „brak danych”.
- **Inny Nightscout:**
  - stronicowanie kursorem, rosnąco po polu czasu danej kolekcji, potem po `_id`;
  - strony po 500–1000 dokumentów, ze sprawdzeniem, że strona jest niepełna na końcu;
  - nakładanie granic stron i usuwanie duplikatów po `_id`;
  - w API v3 projekcja pól bez `consoleLog`;
  - ograniczona szybkość zapytań.
- **Pseudonimizacja już przy eksporcie:**
  - usuwamy `notes`, `enteredBy` i nazwy profili;
  - nazwy urządzeń zastępujemy skrótem;
  - subdomenę (często imię dziecka) zastępujemy pseudonimem.
- **Manifest:**
  - liczby dokumentów na kolekcję na dzień;
  - min/max każdego pola czasu;
  - uzgodnienie liczb źródło–eksport na miesiąc;
  - wersje Nightscouta i AAPS, sposób eksportu, parametry zapytań, sumy kontrolne.

### 2.2 Inwentaryzacja (etap 0, przed jakimkolwiek modelem)

Raport zawiera:
1. **Pokrycie miesięcznie** dla każdej kolekcji. CGM: procent oczekiwanych odczytów, przerwy. `devicestatus`: procent dni z `openaps.suggested`, `predBGs`, `carbsReq`, `iob`, `configuration`. Sprawdzamy też, czy kiedyś nie wyczyszczono starych `devicestatus`.
2. **Opóźnienia danych:** rozkład (`known_at` − czas zdarzenia) na kolekcję, źródło i miesiąc (mediana, 95. percentyl, maksimum). Wykrywanie importów: dużo dokumentów wstawionych w ciągu kilku minut, z czasami zdarzeń rozrzuconymi na godziny, albo miesiąc z medianą opóźnienia powyżej 1 h.
3. **Epizody niskich** (definicja w 2.5): poziom 1 i 2, w dzień (07–22) i w nocy (22–07), na miesiąc.
4. **Grupa i tryb:**
   - pętla albo nie; tryb hybrydowy albo Full Closed Loop / UAM;
   - klient v1 albo v3 (w czasie);
   - wersje AAPS; algorytm i tryb ISF;
   - wygładzanie;
   - główne źródło CGM w każdym okresie.
5. **Zmiany reżimu** na osi czasu: typ sensora, wersja AAPS, Dynamic ISF, duże zmiany profilu, przejście z v1 na v3.
6. **Pokrycie wpisów:** bolusy, węglowodany (także drobne korekty, czyli prawdopodobne leczenie niskiego), cele tymczasowe z powodem (`Activity`, `Hypo`, `Eating Soon`), ćwiczenia, wymiany wkłucia i sensora.
7. **Kalendarz:** które miesiące to wakacje szkolne i ferie.
8. **Opóźnienie dostarczenia:** sensor → uploader → Nightscout. Odejmujemy je od wyprzedzenia w karcie.
9. **Dzisiejsza konfiguracja alarmów rodziny,** jeśli to osoba z GlucareHub: progi `low` / `urgent_low`, aktywne tryby (noc 80, sport 90, choroba 80), godziny ciszy, `muteLow`, czy włączony `fast_drop`. Do tego, czy rodzina dostaje alarmy predykcyjne gdzie indziej (Dexcom Urgent Low Soon, xDrip+, powiadomienia AAPS).

**Wybór punktu cięcia i wykrywalny efekt.** Miesiące dzielimy na rozwojowe i potwierdzenia (sekcja 2.6). Cięcie wybieramy tak, żeby na potwierdzenie przypadło co najmniej 50 epizodów poziomu 1 i co najmniej 6 miesięcy, jeśli dane na to pozwalają. Z liczby epizodów liczymy minimalny wykrywalny efekt (dla odsetka w parach około 2,8 × √(p_niezgodnych / n)) i wpisujemy go do planu przed etapem 1. Jeśli epizodów jest za mało na rozsądny efekt, mówimy to od razu: potwierdzenie przejdzie do trybu cichego.

**Bramka dla cech pętli:** dane pętli muszą być obecne zarówno w miesiącach uczenia, jak i w miesiącach oceny. Inaczej pomijamy cechy pętli, B5, B6 i M3.

**Wynik etapu 0 dla osoba-testowa-1 (zatwierdzony 10.10.2026, raport w `ml/data/osoba-testowa-1/inventory.md`):**
- Dane 6.08.2025 – 10.10.2026, CGM co 5 min. Cała historia do 2.10.2026 wstawiona jednym importem (98% entries, treatments i devicestatus), bez `srvCreated`; prawdziwe `known_at` tylko od 2.10.2026 (2.3).
- Przerwa bez CGM, pętli i wpisów 4.01 – 13.03.2026, przyczyna nieznana, danych nie odzyskamy. Miesiąc z pokryciem CGM poniżej 50% nie liczy się do podziału (styczeń i luty 2026).
- Sensor: Dexcom G6 przez AAPS do stycznia 2026, Dexcom G7 od 13.03.2026. Pętla AAPS z SMB i Dynamic ISF przez cały okres, tryb hybrydowy. Bramka dla cech pętli: spełniona.
- Epizody: poziom 1 424 (dzień 278, noc 146), poziom 2 88 (dzień 47, noc 41). Definicja główna z 2.5; wariant ostrzejszy (odczyt co najmniej 15 min po początku, 319 epizodów poziomu 1) tylko jako analiza czułości.
- Podział: rozwojowe do końca kwietnia 2026, potwierdzenie maj–październik 2026 (2.6). Potwierdzenie ma 5 pełnych miesięcy i 10 dni, czyli mniej niż 6: świadoma decyzja, żeby miesiące rozwojowe zawierały G7.
- **Wykrywalny efekt** dla potwierdzenia: 201 epizodów poziomu 1 (dzień 137, noc 64; 117 dni z epizodem), 29 poziomu 2. Test dwustronny 5%, moc 80%:

  | n epizodów poziomu 1 | n | odsetek ostrzeżonych, p_niezgodnych 0,1 / 0,2 / 0,3 (pp) | średnia różnica wyprzedzenia, SD 10 / 15 / 20 min (min) |
  |---|---|---|---|
  | wszystkie | 201 | 6,2 / 8,8 / 10,8 | 2,0 / 3,0 / 3,9 |
  | dzień | 137 | 7,6 / 10,7 / 13,1 | 2,4 / 3,6 / 4,8 |
  | noc | 64 | 11,1 / 15,7 / 19,2 | 3,5 / 5,2 / 7,0 |
  | dni z epizodem (ostrożnie, bootstrap blokami dobowymi) | 117 | 8,2 / 11,6 / 14,2 | 2,6 / 3,9 / 5,2 |

  Margines +5 min jest wykrywalny łącznie i w dzień; w nocy tylko przy SD do około 14 min.
- Pkt 9, B0-rodzina: do czasu podania rzeczywistej konfiguracji domyślne ustawienia GlucareHub (`low` 70, `urgent_low` 54, bez trybów, `fast_drop` wyłączony). Rzeczywiste ustawienia właściciel może podać przed etapem 5. Do 2.10.2026 osoba miała alarmy aplikacji Dexcom G7 i AAPS, nie GlucareHub (sekcja 11).

### 2.3 Czyszczenie i czas „wiadomo od” (`known_at`)

- **Lista pułapek** z `research/ml-podpowiedzi.md`, sekcja 6:
  - `isValid: false`;
  - formaty v1 i v3;
  - typ bolusa z pola `type`, bez `PRIMING`;
  - SMB z `treatments`;
  - profil obowiązujący z dokumentów `Note` / `profileJson` (tekst JSON, przesunięcie w ms);
  - `eventType` `''` i `<none>` to to samo;
  - mg/dL.
- **`known_at` to filtr widoczności, nie czas zdarzenia.** Cecha w chwili t liczy się z dokumentów, dla których `known_at ≤ t`, każdy ze swoim własnym czasem zdarzenia. Węglowodany zjedzone o 12:00, a wpisane o 12:40, są dla modelu widoczne od 12:40, ale krzywa ich wchłaniania zaczyna się od 12:00.
- **Źródło `known_at`:** `srvCreated` albo czas z ObjectId `_id`, nie wcześniej niż czas zdarzenia. Dotyczy wszystkich kolekcji, także `entries` (uzupełnianie po utracie sygnału) i `devicestatus` (wysyłka hurtem po powrocie telefonu).
- **Bloki zaimportowanych danych** (wykryte w 2.2) i dokumenty z `_id` bez czasu: `known_at` = czas zdarzenia + typowe opóźnienie tej kolekcji i tego źródła z okresów bez importu. Udział takich `known_at` raportujemy.
- **osoba-testowa-1 (decyzja 10.10.2026, wariant B):** zaimportowane jest 98% dokumentów, więc:
  - `known_at` = czas zdarzenia + 95. percentyl opóźnienia z 7,3 dnia po imporcie, osobno dla entries, devicestatus i treatments;
  - analiza czułości dla wpisów terapii: opóźnienie +15 i +30 min;
  - test odporności: symulowane okresy offline telefonu (losowe 1–2% godzin, opóźnienie 15–60 min dla wszystkich kolekcji); wynik nie może się istotnie zmienić;
  - adnotacja w karcie przewagi: „`known_at` syntetyczne dla 98% danych”;
  - jeśli właściciel poda adres poprzedniego Nightscouta, eksportujemy z niego według 2.1 („Inny Nightscout”) i przeliczamy przed etapem 5.
- **Dokumenty edytowane** (`srvModified` − `srvCreated` > 5 min) oznaczamy; wyniki z nimi i bez nich. Zamiar pętli (planowana baza tymczasowa) bierzemy z `devicestatus` w chwili t, nie z końcowego dokumentu w `treatments`.
- **`devicestatus`:** usuwanie duplikatów tylko dla dokumentów z `suggested.timestamp`, po kluczu (urządzenie, `suggested.timestamp`), ze scaleniem pól i najwcześniejszym `known_at`. Dokumenty bez `openaps` (bateria, pompa) to osobne strumienie.
- **Duplikaty `treatments` po przejściu v1→v3 albo ponownej synchronizacji AAPS:** klucz `pumpId` + `pumpType` + `pumpSerial` albo (typ, ilość, czas ±1 s). Inaczej aktywna insulina się podwaja.
- **CGM:**
  - jedno główne źródło na okres; duplikaty z innych uploaderów ±2 min odrzucamy;
  - granice 20–600 jak w backendzie (`buildReadings`);
  - wartości graniczne sensora (39/40 „LOW”) zostawiamy jako poniżej 54.
- **Strefa czasowa:** przesunięcie z `utcOffset` (v3) albo z `dateString`; w ostateczności Europe/Warsaw. Wykrywamy wyjazdy. Kontrola zgrania czasów: SMB w `treatments` względem `suggested.timestamp` i `entries.date`. **osoba-testowa-1:** zawsze Europe/Warsaw, bo import zapisał `utcOffset` = 0 we wszystkich dokumentach; wyjazdów nie wykrywamy (sekcja 11).

### 2.4 Wartości w chwili t

- **CGM:** ostatni odczyt z `date ≤ t` i `known_at ≤ t` (złączenie wstecz, nigdy „najbliższy”). Wiek odczytu jest cechą. Odczyt starszy niż 10 min to brak dla cech; dla B0 obowiązuje świeżość 15 min jak w `alerts.ts`.
- **devicestatus:** ostatni z `known_at ≤ t`, nie starszy niż 10 min.
- **Siatka 5-minutowa** tylko indeksuje chwile t. Nie przesuwa zdarzeń w czasie.
- **Cechy związane z niskimi** („teraz poniżej 70”, „ostatni potwierdzony epizod”) liczy detektor działający na bieżąco. Epizod istnieje dla cech dopiero od chwili, gdy dało się go potwierdzić (15 min po początku).

### 2.5 Definicje

| Pojęcie | Definicja |
|---|---|
| Epizod poziomu 1 | liczony w czasie, na surowych odczytach po deduplikacji. Początek: pierwszy odczyt poniżej 70, po którym odczyty zostają poniżej 70 przez co najmniej 15 min, bez przerwy dłuższej niż 10 min (przy danych co 1 min: co najmniej 12 z 15 min pokryte). Koniec: 15 min na poziomie co najmniej 70. Zgodnie z konsensusem międzynarodowym. |
| Epizod poziomu 2 | jak wyżej, poniżej 54 |
| Dzień / noc | noc 22:00–07:00 (jak godziny ciszy), dzień 07:00–22:00 |
| Leczenie / interwencja | węglowodany co najmniej 5 g (zwłaszcza `Carb Correction`), cel tymczasowy z powodem `Hypo` albo wstrzymanie pompy. Używane tylko do oceny wyniku, nigdy jako cecha przed swoim `known_at`. |
| Wynik nieznany | w oknie [t, t+H+15 min] pokrycie CGM poniżej 80% albo przerwa dłuższa niż 15 min |
| Podejrzany spadek od ucisku | noc, spadek szybszy niż 2 mg/dL/min, bez bolusa, SMB ani węglowodanów i bez celu `Hypo` w oknie, odbicie w ciągu 30 min. Tylko analiza czułości. Wynik główny zawsze na wszystkich epizodach. Znacznik sprawdzamy ręcznie na próbce. |
| Start sensora | pierwsze 2 h po starcie albo po wykrytej przerwie rozgrzewania. Tylko analiza czułości. |

**Wiersze treningowe:**
- bez kroków w trakcie epizodu i 15 min potwierdzenia jego końca;
- etykiety z nieznanym wynikiem odrzucone;
- etykiety zawsze z surowego `entries.sgv`, nigdy z wygładzonego `suggested.bg`.

### 2.6 Podział w czasie

Przykład dla 14 miesięcy (m1 to najstarszy). Rzeczywiste cięcie ustala inwentaryzacja według 2.2.

| Część | Miesiące | Do czego |
|---|---|---|
| Rozwojowe | m1–m8 | wszystko w torach 1 i 2 |
| ↳ fałdy zewnętrzne | m4, m5, m6, m7, m8 | każdy fałd: uczenie na wszystkich wcześniejszych miesiącach, przerwa 1 dzień, ocena na tym miesiącu. Wyniki łączymy ze wszystkich fałdów (około 5 miesięcy ocen poza próbą). |
| ↳ strojenie (Optuna) | wewnątrz miesięcy uczenia danego fałdu | nigdy na miesiącu oceny |
| Potwierdzenie | m9–m14 | raz, w etapie 5. Okno przesuwne co miesiąc: model uczony na wszystkim wcześniejszym, z zamrożonymi ustawieniami i zamrożoną regułą progu. Tak samo jak na produkcji. |

**Reguła progu alarmu (zamrożona):** próg dla miesiąca k to wartość, która dała zadany koszt fałszywych alarmów na wynikach poza próbą z 3 poprzednich miesięcy. Tak samo dla modeli i dla każdego punktu odniesienia.

**Sezonowość, rozstrzygnięta teraz, bez furtki po fakcie:** wynik potwierdzenia jest główny, a raportujemy go także osobno dla miesięcy szkolnych i wakacji. Jeśli dane obejmują lato 2025, cecha „wakacje” ma przykłady w uczeniu.

**Podział dla osoba-testowa-1 (zatwierdzony 10.10.2026):**

| Część | Miesiące | Uwagi |
|---|---|---|
| Rozwojowe (v4) | sierpień 2025 – 9.10.2026 (koniec dnia Europe/Warsaw, `data_end_ms`) | bez danych 4.01 – 13.03.2026; styczeń i luty 2026 nie liczą się do podziału; miesiące V–X 2026 zużyte przez eksperymenty poboczne (6.1) |
| ↳ fałdy strojenia (v4) | grudzień 2025, kwiecień, czerwiec, wrzesień 2026 | Optuna, wybór E*/N*, wybór konfiguracji (13.2) |
| ↳ fałdy czyste (v4) | marzec, maj, lipiec, sierpień 2026 | wynik główny karty, przyjmowanie zmian |
| ↳ fałdy opisowe (v4) | listopad 2025 (krótkie uczenie), październik 2026 do 9.10 (niepełny) | tylko opisowo |
| Potwierdzenie (v4) | prospektywne od 10.10.2026 | co miesiąc dotrenowanie od zera z zamrożoną konfiguracją i regułą progu; test sekwencyjny z 13.1 |

Wersja 3 (zastąpiona przez v4): rozwojowe VIII 2025 – IV 2026, fałdy XI, XII, III, IV, potwierdzenie V–X 2026.

- Reguła progu i fałdy używają „ostatnich 90 dni z danymi” zamiast 3 poprzednich miesięcy kalendarzowych: dni bez danych się nie liczą, więc przerwa nie skraca okna kalibracji.
- **Reguła progu w etapie 2 (decyzja 10.10.2026):** próg fałdu ustawiamy na wynikach poza próbą z dni okna kalibracji, dla których takie wyniki istnieją. Dla pierwszego fałdu (listopad) wcześniejszych nie ma, więc wyniki daje fałd wewnętrzny: uczenie na sierpniu–wrześniu (z przerwą 1 dnia), przewidywanie października. Model fałdu przewiduje też dni bez własnego fałdu aż do następnego (np. 1–3.01.2026 przewiduje model grudniowy). Punkty odniesienia bez uczenia kalibrujemy na tych samych dniach co modele, żeby porównanie było przy tym samym koszcie. Progi osobne dla dnia i nocy.
- Pierwsze dni po przerwie to jednocześnie start G7: oznaczamy je jako zmianę reżimu.
- Wyniki zawsze także według sensora (G6 / G7). Wszystkie miesiące potwierdzenia są na G7.
- Osoba dorosła z pętlą AAPS: bez cechy kalendarza szkolnego i bez wyników według miesięcy szkolnych. Zostają dzień tygodnia, weekend i polskie święta państwowe.

## 3. Ocena alarmów (wspólna dla modeli i punktów odniesienia)

### 3.1 Polityka, którą oceniamy

Model jest dodatkiem, alarm progowy zostaje. Rodzina dostaje więc:
- **P_model** = B0-rodzina ∪ model;
- **P_darmowa** = B0-rodzina ∪ najlepszy darmowy sygnał.

Porównujemy te dwie polityki w parach, na tych samych epizodach.

### 3.2 Zasady symulacji

1. **Stan alarmu.** Model daje wynik co 5 min. Alarm jest włączony, dopóki wynik jest co najmniej równy progowi. Powiadomienie przy włączeniu, ponowienie co 30 min (jak `repeatMin` reguły `low`). Ponowienie nigdy nie blokuje uznania epizodu za ostrzeżony.
2. **Klasy każdego alarmu:**
   - **trafny:** epizod zaczyna się w ciągu H + 15 min (H = 30), czyli z 15 min zapasu na zbyt wczesne ostrzeżenie;
   - **prawie:** bez epizodu, ale minimum w oknie poniżej 80 albo krótki spadek poniżej 70;
   - **zapobieżony:** bez epizodu, ale w oknie była interwencja (2.5);
   - **wyraźnie fałszywy:** żaden z powyższych;
   - **spóźniony:** wyprzedzenie mniejsze niż minimalne; osobna kategoria, poza trafnością;
   - **nieznany:** wynik nieznany (2.5); poza wszystkimi miarami, tylko liczony.
3. **Alarmy w trakcie epizodu** i w czasie potwierdzania jego końca nie są liczone.
4. **Epizod użytecznie ostrzeżony:** alarm był co najmniej 15 min przed początkiem epizodu i przed pierwszą interwencją. Wyprzedzenie: od pierwszego takiego alarmu do początku epizodu, 0 dla nieostrzeżonych, najwyżej 45 min.
5. **Koszt (punkty pracy, osobno dzień i noc):** liczymy tylko wyraźnie fałszywe. Budżety, zatwierdzone 10.10.2026: **dzień co najwyżej 1 na dobę, noc co najwyżej 2 na tydzień**. Liczymy na godziny z danymi.
6. **Pełny koszt dla rodziny,** raportowany zawsze: wszystkie dodatkowe powiadomienia P_model ponad samo B0-rodzina (także trafne i ponowienia), na noc i na dzień, plus rozkład 5 najgorszych nocy.
7. **Analizy czułości dla niewpisanego leczenia niskich** (osoba-testowa-1 prawie go nie wpisuje: 63 `Carb Correction`, 0 celów `Hypo`). Wynik główny bez zmian; w każdej analizie czułości progi stroimy od nowa tą samą regułą.
   - (a) Klasa „prawdopodobnie leczony” rozpoznawana z kształtu CGM (definicja poprawiona 10.10.2026, po etapie 1):
     - w oknie alarmu minimum poniżej 100 mg/dL (przy 80 klasa pokrywała się z „prawie”);
     - wzrost co najmniej 2 mg/dL/min przez 15 min, który zaczyna się w ciągu 30 min od minimum;
     - bez bolusa i SMB od 30 min przed minimum do początku wzrostu (SMB z UAM po zjedzeniu jest normalny);
     - bez wpisanych węglowodanów (wpisane to interwencja, klasa „zapobieżony”);
     - klasę sprawdzamy po „prawie” i „zapobieżonym”, więc w wariancie 8a alarmy „prawdopodobnie leczony” nie liczą się do wyraźnie fałszywych: wariant zmienia koszt.
   - (b) Próg klasy „prawie” 90 zamiast 80.

### 3.3 Główna miara i reguła decyzji (propozycja do zatwierdzenia przed etapem 3)

**Główna miara:** średnia różnica wyprzedzenia na epizod poziomu 1 (P_model minus P_darmowa, w parach, minuty), przy punktach pracy z 3.2. Ta miara ma więcej mocy niż sam odsetek: liczy się każdy epizod.

**Niepewność:**
- bootstrap blokami „od południa do południa”, żeby nie ciąć nocy, z korektą BCa;
- analiza czułości z blokami tygodniowymi i sesjami sensora;
- test McNemara na epizodach, w których polityki się różnią, jako kontrola.

**Margines znaczącej przewagi** (zatwierdzony 10.10.2026): średnio co najmniej **+5 min na epizod**. To mniej więcej tyle, co ostrzeżenie co czwartego epizodu 20 min wcześniej.

**Trzy możliwe wyniki:**

| Wynik | Warunek | Co dalej |
|---|---|---|
| Przewaga | dolna granica przedziału > 0, estymata ≥ +5 min i koszt dla rodziny w budżecie (zrealizowany koszt fałszywych alarmów najwyżej 1,3 × budżet) | tryb cichy na produkcji, potem pilotaż |
| Brak istotnej przewagi | górna granica przedziału < +5 min | przewaga jest w produkcie (dostawa, kontekst pętli, raporty), nie w modelu |
| Nierozstrzygnięte | pozostałe przypadki | tryb cichy na nowych danych z oceną co 25 nowych epizodów (granice sekwencyjne typu O'Brien–Fleming); nie wolno tego czytać jako „brak przewagi” |

**Miary pomocnicze:**
- odsetek epizodów użytecznie ostrzeżonych;
- pole pod krzywą „ostrzeżone” od „wyraźnie fałszywe na dobę” w zakresie 0,25–2;
- epizody poziomu 2 opisowo (bez progu decyzji, bo jest ich bardzo mało; dla P_model alarm nigdy nie przychodzi później niż B0);
- spójność w miesiącach potwierdzenia, opisowo: w ilu model jest lepszy, czy któryś miesiąc wyraźnie gorszy.

**Przegląd przypadków:** 20–30 epizodów, które model złapał, a darmowa polityka nie (i odwrotnie), z wykresami. Służy do kontroli artefaktów i przecieków oraz do opisu w karcie.

### 3.4 Ryzyko nocy (drugie MVP)

**v4: zamknięte jako wynik negatywny** (karta v0: AUC 0,54; 13.7). Opis poniżej zostaje dla porządku.

- **Kiedy i co:** prognoza o 21:30 na okno 22:00–07:00. Tylko noce z co najmniej 80% pokryciem CGM. Noc, w której o 21:30 trwa już epizod, ma osobną kategorię.
- **Punkt odniesienia:** regresja logistyczna na cukrze o 21:30, aktywnej insulinie i węglowodanach, wysiłku tego dnia (cel tymczasowy `Activity`, `Exercise`) i „niski wcześniej dziś”.
- **Ocena:** łącznie na wszystkich nocach z fałdów. Miary: Brier skill score względem częstości z okresu uczenia i względem reguły odniesienia, AUC z przedziałem niepewności. Kalibracja Platt na wynikach poza próbą z wcześniejszych fałdów.
- **Wynik dla rodziny:** 3 poziomy ryzyka.
- **Kryterium:** dolna granica BSS > 0 względem reguły odniesienia.

## 4. Punkty odniesienia (każdy ze swoim pokrętłem)

Każdy punkt odniesienia ma parametr strojony tą samą regułą progu (2.6) do tych samych punktów pracy co model. Inaczej porównanie wypada przy różnych kosztach i jest nieuczciwe.

| Kod | Co | Pokrętło |
|---|---|---|
| **B0-rodzina** | dzisiejszy alarm tej rodziny: rzeczywiste progi `low` / `urgent_low`, tryby, cisza; wierne odtworzenie `evaluateRule` i maszyny epizodów z `evaluateAlerts` (`alerts.ts`): świeżość 15 min, włączenie poniżej progu, wyłączenie od progu +5, ponowienia. Odtwarzane zdarzeniowo na surowych odczytach według `known_at`, z tikiem 60 s. | brak: to stała część obu polityk |
| B0-70 | domyślny próg 70 | tylko opisowo w karcie („dziś domyślnie”), nigdy jako przeciwnik |
| B0-próg | ten sam alarm z wyższym progiem | próg 70–110 |
| B0-próg-spadek | „poniżej X i spada” (strzałka trendu) | próg X |
| B1 | szybki spadek (`fast_drop`) | 1,5–6 mg/dL/min |
| B3 | trend liniowy z 15 i 30 min; alarm, gdy prognoza w horyzoncie spada poniżej θ | θ |
| B3-ULS | w stylu Dexcom Urgent Low Soon: prognoza liniowa ≤ 55 w ciągu 20 min | próg prognozy |
| B4-wierny | AR2 Nightscouta, dokładny port `lib/plugins/ar2.js` (log względem 140, współczynniki [−0,723; 1,716], 6 kroków, alarm z `avgLoss`), sprawdzony testem wzorcowym przez uruchomienie oryginału w node | progi `avgLoss` |
| B4-5min | ta sama rekurencja AR2 na siatce 5-min, przedłużona do 12 kroków | θ |
| B5 | `predBGs` AAPS: minimum w horyzoncie z krzywych `IOB` / `COB` / `UAM` (dwa warianty łączenia, wybór na fałdach). Bez `ZT`. Kotwica w czasie: ostatni `entries.date` ≤ `suggested.timestamp`. Przycięte krzywe dopełnione ostatnią wartością. Korekta przesunięcia o (surowe sgv − `suggested.bg`). Wiek `devicestatus` najwyżej 10 min według `known_at`. | θ |
| B5-mimo-zera | jak B5, ale tylko gdy pętla już ustawiła zerową bazę | θ |
| B6 | `carbsReq` (gramy), gdy `carbsReqWithin` ≤ horyzont | próg w gramach |
| **Darmowa polityka** | najlepsza z powyższych na fałdach. U osoby z pętlą: B5/B6, gdy `devicestatus` świeży, w przeciwnym razie AR2. Zawsze w połączeniu z B0-rodzina. | wybór na fałdach |

Dla każdego punktu odniesienia raportujemy pokrycie, czyli przez jaką część czasu w ogóle mógł zadziałać.

## 5. Tor 1: MVP (ramy czasowe: około 1–2 tygodni pracy po etapie 1)

- **Zadanie:** tylko ostrzeżenie o niskim poziomu 1 na 30 min (Z1). Poziom 2 jako podanaliza opisowa. Potem ryzyko nocy (3.4).
- **Cechy w MVP:** CGM i czas, a u osoby z pętlą także stan pętli z `devicestatus`. Wpisy terapii (`treatments`) w MVP służą tylko do oceny wyniku (interwencje), nie jako cechy. Dzięki temu MVP omija największe ryzyko błędów `known_at`.
- **Modele:** regresja logistyczna i LightGBM z ustawieniami domyślnymi, mocno uregulowane (duży `min_data_in_leaf`, monotoniczność względem cukru i nachylenia). Wariant „alarm z prognozy”: regresja zmiany cukru na 30 min, alarm, gdy minimum prognozy w horyzoncie spada poniżej strojonego θ. Wszystko na procesorze, bez Optuny.
- **Ocena:** łącznie z fałdów rozwojowych m4–m8 (2.6), dzień i noc osobno.
- **Wynik:** karta przewagi v0 z wierszami:
  - B0-70 opisowo;
  - B0-rodzina;
  - najlepsza darmowa polityka po strojeniu;
  - LightGBM;
  - krzywe kompromisu dla dnia i nocy;
  - wstępny werdykt.

  Wynik jest z miesięcy rozwojowych, więc orientacyjny i raczej optymistyczny.

Karta v0 odpowiada wstępnie na P1, P2 i P6, zanim zainwestujemy w tor 2.

## 6. Tor 2: ćwiczenie różnych sposobów uczenia

Tu jest miejsce na eksperymenty. Ocena na gęstych miarach, łącznie z fałdów rozwojowych:
- **Z4, prognoza 30 i 60 min:** MAE w mg/dL, osobno według cukru w chwili t (poniżej 100, 100–180, powyżej 180; to jest znane w chwili prognozy), do tego obciążenie i RMSE;
- **zastępcza miara Z1:** log-loss i PR-AUC na krokach.

Przyjęcie zmiany według zasady 1.4. Sieci uczymy jako prognozy (nie klasyfikatory), po 5 ziaren. LightGBM też kilka ziaren.

| Kod | Co porównujemy | Czego się dowiemy |
|---|---|---|
| T1 | cel: wartość cukru czy zmiana względem teraz | — |
| T2 | strata: kwadratowa, Huber, większa waga zakresu niskiego, kwantylowa (P10/P50/P90) | czy da się lepiej trafiać w niskie i podawać przedział |
| T3 | długość historii na wejściu: 1, 2, 3, 6 h | ile przeszłości trzeba |
| T4 | strojenie: Optuna (wewnątrz miesięcy uczenia każdego fałdu) czy ustawienia domyślne, oceniane na fałdach zewnętrznych | czy strojenie jest warte zachodu |
| T5 | zestawy cech według źródła, po strojeniu: (a) CGM + czas; (b) + wpisy terapii: bolusy `NORMAL`, węglowodany i własna aktywna insulina oraz węglowodany z profilu; (c) + stan pętli: `iob`/`cob` AAPS, SMB, bazy tymczasowe, `predBGs`, `carbsReq`, `sensitivityRatio`, cele tymczasowe; (d) + sprzęt i kontekst: wiek wkłucia i sensora, ćwiczenia | P5 dla tej osoby |
| T6 | okno uczenia: wszystko, ostatnie 6 miesięcy, wagi malejące z wiekiem danych | czy stare dane pomagają |
| T7 | dotrenowanie: raz czy co miesiąc | jak często dotrenowywać |
| T8 | rodziny modeli: Ridge, LightGBM, GRU, LSTM, TCN | czy sieci biją LightGBM |
| T9 | Chronos-2 bez treningu (z insuliną i węglowodanami jako dodatkowe dane) czy z dostrojeniem | ile daje gotowy model |
| T10 | krzywa uczenia: w ostatnim fałdzie uczenie na ostatnich 1, 2, 3, 6 miesiącach i na wszystkich dostępnych | P4, orientacyjnie |
| T11 | opcjonalnie: połączenie modeli; wstępny trening na AZT1D (CC BY 4.0), potem dostrojenie | czy coś jeszcze pomaga |

**Uwagi do cech:**
- Dla osoby z pętlą cechy „wpisy terapii” nie mogą zawierać nic, co pętla zrobiła sama (SMB, bazy tymczasowe, `iob` AAPS), inaczej T5 (b) i (c) są tym samym.
- Dla osoby bez pętli insulinę długodziałającą trzeba odróżnić od krótkiej i nie liczyć jej w aktywnej insulinie; jeśli typu nie da się ustalić, pomijamy aktywną insulinę.
- Profil: z dokumentów `Note` (AAPS), w przeciwnym razie z historii kolekcji `profile`; źródło zapisujemy.
- Trybów GlucareHub (sport, choroba) nie używamy: ich historia ma tylko 90 dni. Odpowiednikiem na cały rok są cele tymczasowe i `Exercise` w Nightscoucie.

Na końcu toru 2: 2–3 najlepsze konfiguracje przechodzą pełną symulację alarmów na fałdach rozwojowych. Wybieramy jedną. **v4:** w wersji 1 są to dokładnie dwie: A (alarm z prognozy LightGBM) i B (detektor TCN), 13.4; wynik główny tylko na fałdach czystych.

### 6.1 Eksperymenty poboczne (eksploracyjne) (v4)

Wykonane przez właściciela poza protokołem, przed v4; wyniki są **eksploracyjne** i nie wchodzą do karty.
- **Zakres:** TCN v1 i v2, Gluformer, GlucoFM, LightGBM (prognoza); uczenie do VII 2026, walidacja VIII – 18.IX 2026, test 19.IX – 10.X 2026 (29 epizodów).
- **Wyniki:** TCN v2 90–93% „wykrytych” przy 0,5–0,8 fałszywych na dobę, mediana wyprzedzenia 10 min (na walidacji 75–77%); LightGBM najlepsze MAE (16,9 / 25,6 mg/dL). Miara „wykryte” = alarm w dowolnej chwili przed spadkiem, więc większość wykryć to 5–15 min; nieporównywalna z miarą główną (3.2 pkt 4, 3.3).
- **Zużycie danych:** miesiące V–X 2026 widziane, dlatego nie mogą być potwierdzeniem (13.1); fałdy 2026-08 i 2026-09 wpłynęły na wybór architektury TCN v2 i karta oznacza je jako „częściowo widziane”.
- **Licencje:** Gluformer i GlucoFM mają licencje niekomercyjne, więc nie do produktu; tylko jako oznaczone porównanie badawcze za zgodą właściciela.

## 7. Zamrożenie, potwierdzenie, karta przewagi

1. **Zamrożenie.** Commit z tagiem: konfiguracja zwycięzcy, lista cech, reguła progu, punkty pracy, definicje, tabela podziałów, skrót danych. Od tej chwili nic się nie zmienia.
2. **Potwierdzenie (raz):** okno przesuwne po miesiącach potwierdzenia dla P_model i P_darmowa, wynik według 3.3.
3. **Karta przewagi v1** (jedna strona):
   - tabela: B0-70 (opisowo), B0-rodzina, P_darmowa, P_model;
   - przedziały niepewności;
   - krzywe dzień i noc;
   - pełny koszt dla rodziny;
   - wynik (przewaga / brak / nierozstrzygnięte);
   - opis po ludzku. Format, **nie wynik**: „Na N epizodów niskich: dziś alarm odezwał się dopiero przy spadku. Z modelem X z nich było ostrzeżonych średnio Y min wcześniej (po odjęciu opóźnienia dostarczenia), kosztem Z dodatkowych alarmów na tydzień w nocy”.
   - Bez wniosków o grupach A i B.

## 8. Po potwierdzeniu: tryb cichy (etap 6)

- **Dlaczego trzeba:** historia nie powie wszystkiego. Dawne niskie były już kształtowane przez istniejące alarmy i reakcje rodziny, więc „ostrzeżony w danych historycznych” nie znaczy „zapobiegnięty”.
- **Jak:** model liczy na żywo w kontenerze obok produkcji i zapisuje prognozy, ale nie alarmuje.
- **Zgodność uczenia z produkcją:** produkcja czyta Postgres (`glucose_readings`, `ns_treatments`, migawki) po normalizacji w TypeScripcie, więc potrzebny jest test zgodności na wspólnym oknie danych.
- **Ocena:** co 25 nowych epizodów, z granicami sekwencyjnymi z 3.3.

## 9. Narzędzia, testy, układ repozytorium

**Środowisko:**
- Python 3.11.
- Biblioteki: pandas, pyarrow, pymongo, LightGBM, scikit-learn, PyTorch, Optuna, MLflow (zapis do pliku), chronos-forecasting, matplotlib.
- Gdzie liczyć:
  - tor 1 i większość toru 2 na procesorze;
  - sieci na karcie 6 GB w QNAP (kontener z limitem pamięci i procesora, bo obok działa produkcja) albo w Colabie.

**Testy, które muszą przechodzić:**
1. **Bez przyszłości (przez `known_at`).** Usuwamy albo zmieniamy wszystkie surowe dokumenty z `known_at > t`, także te z czasem zdarzenia ≤ t. Uruchamiamy cały ciąg: surowe → normalizacja → wartości w chwili t → etykiety → cechy. Sprawdzamy, że cechy w chwili t się nie zmieniły.
2. **Ucięcie.** Cechy liczone na danych uciętych w chwili t są równe cechom z pełnych danych.
3. **Zgodność wzorcowa między językami.** `evaluateRule` i maszyna epizodów z `alerts.ts` oraz `ar2.js` uruchomione w node na tych samych przykładach dają to samo co porty w Pythonie.
4. **Normalizacja** na przykładowych dokumentach:
   - AAPS v1 i v3: bolus, SMB, `PRIMING`, `Carb Correction`, `Note` z `profileJson`;
   - zdublowany `devicestatus` i `devicestatus` bez `openaps`;
   - duplikaty po przejściu v1→v3;
   - edytowany dokument.
5. **Epizody** na danych co 1 min, co 5 min, ze zdublowanymi odczytami, z wartościami granicznymi sensora i z przerwami.
6. **Symulacja alarmów:** po jednym przypadku na każdą klasę z 3.2, plus przypadki ponowienia, granicy epizodu i wyniku nieznanego.

```
ml/
  PLAN.md
  README.md               jak uruchomić
  requirements.txt
  config/                 konfiguracje (YAML), tabela podziałów, zamrożone wersje
  ghml/
    export.py             kopia Mongo / API Nightscouta → surowy JSONL + manifest, pseudonimizacja
    inventory.py          raport z 2.2, wykrywalny efekt, wybór cięcia
    normalize.py          pułapki AAPS v1/v3, deduplikacja, known_at, strefy czasowe
    asof.py               wartości w chwili t (złączenie wstecz, wiek, detektor niskich na bieżąco)
    labels.py             epizody, interwencje, wynik nieznany, Z1/Z4/Z5
    features.py           cechy według źródła (CGM, wpisy terapii, pętla, sprzęt)
    splits.py             fałdy rozwojowe, potwierdzenie, reguła progu
    baselines.py          B0-rodzina, B0-próg, B1, B3, B3-ULS, B4, B5, B6
    models/               logistyczna, Ridge, LightGBM, GRU/LSTM/TCN, Chronos-2
    alerts_sim.py         polityki, klasy alarmów, punkty pracy, pełny koszt
    evaluate.py           miary gęste i alarmowe, bootstrap blokowy, McNemar, przegląd przypadków
    report.py             karta przewagi
  notebooks/              Colab: 01_eksport, 02_inwentaryzacja, 03_arena (bez wyników komórek)
  tests/                  testy 1–6, golden/ z przykładami dla node
  data/                   (.gitignore)
  mlruns/                 (.gitignore)
```

## 10. Kolejność pracy

| Etap | Co | Wynik | Kryterium przejścia |
|---|---|---|---|
| 0 | eksport i inwentaryzacja | raport 2.2, wykrywalny efekt, punkt cięcia, konfiguracja B0-rodzina | zatwierdzone: cięcie, budżety, margines, reguła decyzji (wpisane do planu i zacommitowane) |
| 1 | czyszczenie, wartości w chwili t, etykiety, podziały, testy 1–6 | zbiór danych w wersji 1 (Parquet ze skrótem) | wszystkie testy przechodzą |
| 2 | tor 1: symulacja alarmów, punkty odniesienia, logistyczna i LightGBM | karta przewagi v0 (dzień, noc), ryzyko nocy | — |
| 3 | tor 2: T1–T10 (T11 opcjonalnie) | najlepsza konfiguracja, wnioski P3–P5 | — |
| 4 | pełna symulacja alarmów dla 2–3 kandydatów na fałdach, wybór, przegląd przypadków | zwycięzca | — |
| 5 | zamrożenie (commit z tagiem) i jednorazowe potwierdzenie | karta przewagi v1 i jeden z trzech wyników | — |
| 6 | tryb cichy na produkcji | ocena co 25 epizodów | — |

## 11. Ograniczenia przy jednej osobie

- Wynik dotyczy tej osoby. Uogólnienie wymaga kolejnych osób i testu na osobie, której model nie widział.
- Epizodów poziomu 2 jest za mało na decyzje, więc tylko opis.
- Zmiany reżimu (sensor, wersja AAPS, ustawienia, wzrost dziecka): analiza czułości z wyłączeniem okresów wokół zmian, a jeśli sensor się zmieniał, wyniki według typu sensora.
- Pętla zapobiega wielu niskim. Model uczy się przewidywać te, którym pętla nie zapobiegła. P2 to porównanie polityk alarmowych, nie dowód, że model prognozuje lepiej niż AAPS.
- Zapobieżone niskie (interwencje) i spadki od ucisku mają osobne klasy i analizy czułości, żeby nie zniekształcały wyniku w żadną stronę.
- **Strefa czasowa:** u osoba-testowa-1 zawsze Europe/Warsaw (import zapisał `utcOffset` = 0). Wyjazdów nie wykrywamy, więc doby w podróży mogą być przesunięte.
- **Dawne alarmy:** do 2.10.2026 osoba-testowa-1 miała alarmy aplikacji Dexcom G7 i AAPS, nie GlucareHub. Niskie w historii kształtowały tamte alarmy i reakcje na nie, a nie B0-rodzina. Alarm w stylu Dexcom Urgent Low Soon odtwarza B3-ULS.
- **Syntetyczne `known_at`** dla 98% danych (2.3): test „bez przyszłości” na prawdziwych czasach wstawienia jest możliwy tylko na danych od 2.10.2026 i w trybie cichym. Okresy offline telefonu w historii są niewidoczne; ich wpływ szacuje test odporności z 2.3.
- **Sensor:** zmiana Dexcom G6 → G7 tuż po przerwie w danych (13.03.2026). Miesiące rozwojowe są głównie na G6, potwierdzenie w całości na G7, więc wyniki zawsze także według sensora.

## 12. Ustalenia (zatwierdzone 10.10.2026, po etapie 0)

1. **Źródło danych osoba-testowa-1:** instancja GlucareHub, nocna kopia odtworzona lokalnie. Historia do 2.10.2026 przeniesiona jednym importem z poprzedniego Nightscouta. Nie wiadomo, czy tamten jeszcze działa; jeśli właściciel poda adres, eksport według 2.1 i przeliczenie przed etapem 5.
2. **`known_at`:** wariant B z 2.3: czas zdarzenia + 95. percentyl opóźnienia po imporcie, osobno na kolekcję; analiza czułości +15 i +30 min dla wpisów terapii; test odporności z symulowanymi okresami offline; adnotacja w karcie.
3. **Strefa czasowa:** zawsze Europe/Warsaw, bez wykrywania wyjazdów (2.3, 11).
4. **Przerwa 4.01 – 13.03.2026:** przyczyna nieznana, danych nie odzyskamy. Miesiące bez danych nie liczą się do podziału; reguła progu i fałdy liczą „ostatnie 90 dni z danymi”; pierwsze dni po przerwie (start G7) oznaczone jako zmiana reżimu (2.6).
5. **Cięcie:** rozwojowe do końca kwietnia 2026 (fałdy: listopad, grudzień, marzec, kwiecień), potwierdzenie maj–październik 2026; wykrywalny efekt w 2.2; wyniki zawsze także według sensora.
6. **Definicja epizodu:** główna z 2.5; wariant ostrzejszy tylko jako analiza czułości.
7. **Kalendarz:** osoba dorosła, bez cechy kalendarza szkolnego; dzień tygodnia, weekend i polskie święta państwowe zostają.
8. **B0-rodzina:** domyślne ustawienia GlucareHub (`low` 70, `urgent_low` 54, bez trybów, `fast_drop` wyłączony), rzeczywiste możliwe przed etapem 5.
9. **Leczenie niskich:** dwie analizy czułości z 3.2 pkt 7; wynik główny bez zmian.
10. **Budżety fałszywych alarmów** (dzień najwyżej 1 na dobę, noc najwyżej 2 na tydzień) i **margines** +5 min na epizod: zatwierdzone bez zmian. Trzy możliwe wyniki z 3.3: bez zmian.
11. **Zgoda osoby,** której dane dotyczą: jest.
12. **Po etapie 1 (zatwierdzone 10.10.2026):** Z1 to początek epizodu poziomu 1 w (t, t + 30 min], a zapas +15 min stosujemy tylko przy ocenie alarmów (3.2); epizod bez znanego końca wyłącza wiersze treningowe do ostatniego odczytu poniżej progu + 30 min; definicja 8a poprawiona (3.2 pkt 7); reguła progu dla pierwszego fałdu z fałdu wewnętrznego (2.6).

Otwarte: gdzie liczymy sieci w torze 2 (tylko QNAP czy także Colab; w Colabie dane trafiłyby do Google). **v4: rozstrzygnięte w 13.8: wyłącznie lokalnie, bez Colaba w etapach A–I.**

Pkt 5 (cięcie) zastąpiony w v4 przez 13.1–13.2 i 13.10.

## 13. Poprawki wersji 4 (z `TRENING.md` sekcja 1, 10.10.2026)

Gdzie ta sekcja przeczy wcześniejszym, obowiązuje ta sekcja. Etapy A–I i przepis treningowy: `TRENING.md`.

1. **Potwierdzenie prospektywne.** Miesiące maj–październik 2026 przechodzą do rozwojowych. Potwierdzenie liczymy na danych od 10.10.2026 według protokołu z 2.6 (co miesiąc dotrenowanie od zera z zamrożoną konfiguracją i zamrożoną regułą progu). **Test sekwencyjny zarejestrowany z góry:** główna miara jak w 3.3 (różnica wyprzedzenia P_model − P_darmowa na epizod), najwyżej 201 epizodów poziomu 1, spojrzenia po 25, 50, …, 200 epizodach (8 spojrzeń), granice O'Brien–Fleming z funkcją wydatkowania alfa Lan–DeMets, dwustronny 5%; decyzja tylko po przekroczeniu granicy albo po 201 epizodach. Każdy raport podaje numer spojrzenia, granicę i statystykę.
2. **Trzy poziomy fałdów rozwojowych.**
   - **Strojenia** (Optuna, wybór liczby epok i drzew, wybór konfiguracji): 2025-12, 2026-04, 2026-06, 2026-09.
   - **Czyste** (wynik główny karty, przyjmowanie zmian z `TRENING.md` 6.5): 2026-03, 2026-05, 2026-07, 2026-08.
   - **Opisowe:** 2025-11 (tylko ~9 tygodni uczenia; punkt krzywej uczenia T10) i 2026-10 do 9.10 (niepełny).
   - Fałdy 2026-08 i 2026-09 wpłynęły na wybór architektury TCN v2 (6.1); karta oznacza je jako „częściowo widziane”. Wynik na wszystkich fałdach raportujemy osobno, z adnotacją; różnica między fałdami strojenia a czystymi to miara optymizmu strojenia.
   - Zmiana wobec 2.6: strojenie na miesiącach oceny wybranych fałdów zamiast zagnieżdżonego; w zamian wynik główny tylko na fałdach czystych.
3. **Walidacja wewnętrzna tylko do wyboru długości uczenia, potem douczanie na całym oknie.** Ostatnie 21 dni z danymi przed fałdem (z 1 dniem przerwy po obu stronach) służą wyłącznie do wyboru liczby epok E* (TCN) i liczby drzew (LightGBM) na fałdach strojenia (mediana po fałdach i ziarnach, na gęstej stracie, nie na PR-AUC). Każdy model końcowy jest potem uczony na **całym** oknie uczenia (z ostatnimi 21 dniami) przez dokładnie E* epok / tyle drzew, bez wczesnego zatrzymania. Miesiąc oceny nigdy nie wpływa na uczenie.
4. **Wersja 1 to jeden kandydat główny i jeden pretendent,** nie trzy składniki: A = alarm z prognozy LightGBM (próg w mg/dL), B = detektor TCN. Każdy oceniany jako P_model = B0-rodzina ∪ model, przeciwnik P_darmowa = B0-rodzina ∪ B3-ULS (zmiana wobec „najlepszej darmowej polityki” z 4). Złożenie modeli i unia z B3-ULS to eksperymenty `TRENING.md` 6.5 nr 10 i 11 (budżet fałszywych alarmów liczony dla całej polityki).
5. **Etykiety wielohoryzontowe** (`TRENING.md` 3) z przedrostkiem `y_`; głowica klasyfikacyjna jako softmax nad wykluczającymi się przedziałami.
6. **Reguła progu:** cztery warianty (`TRENING.md` 5.4), wybrane w etapie F na wynikach poza próbą; wyniki klasyfikatorów przed regułą progu sprowadzane do wspólnej skali; próg kalibrowany na 0,75 budżetu, żeby koszt zrealizowany mieścił się w 1,3 × budżet (3.3). Stan alarmu z histerezą, identyczną dla modeli i reguł.
7. **Ryzyko nocy (Z5, 3.4):** zamknięte jako wynik negatywny (AUC 0,54).
8. **Obliczenia wyłącznie lokalnie.** W etapach A–I nie używamy Colaba ani żadnej usługi zdalnej; wszystko pochodne z danych osoby (zbiory, OOF, wagi, skalery, wykresy) zostaje w `ml/data/`. Wstępne uczenie na danych publicznych (`TRENING.md` 8) jest poza zakresem etapów A–I. Zastępuje „Gdzie liczyć” z 9.
9. **Eksperymenty poboczne** (Gluformer, GlucoFM, TCN v1/v2) opisane w 6.1, z adnotacją o licencjach niekomercyjnych i o zużyciu miesięcy V–X 2026.
10. **Granica dzienna w konfiguracji:** `podzial.rozwojowe: ["2025-08", "2026-10"]`, `podzial.rozwojowe_do_dnia: "2026-10-09"` (koniec dnia Europe/Warsaw), `podzial.potwierdzenie: {tryb: prospektywne, od_dnia: "2026-10-10"}`, `podzial.faldy_strojenia`, `podzial.faldy_czyste`, `podzial.faldy_opisowe`. `Split` i `build.py` honorują granicę dzienną (koniec siatki i `data_end_ms`); cięcie po **czasie zdarzenia**, nigdy przez modyfikację plików w `ml/data/`. Stałe skalowania okna TCN (`TRENING.md` 4) w `skalowanie_tcn` tej samej konfiguracji.

11. **Eksperymenty poboczne: szczegóły z odpowiedzi właściciela (uzupełnienie 6.1, 10.10.2026).**
    - Okna: fałd A uczony do 30.06.2026 i oceniany na lipcu (wczesne zatrzymanie i próg też na lipcu); fałd B uczony do 31.07.2026, walidacja 1.08–18.09, test 19.09–10.10.2026.
    - `known_at`: nieznane; skrypt właściciela prawdopodobnie liczy `ins_1h` i `carb_2h` po czasie zdarzenia, więc widzi wpisy przed ich wpisaniem.
    - Kolumny wyników: MAE +30 / +60 (mg/dL), wykryte niskie (alarm w dowolnej chwili do 30 albo 60 min przed początkiem epizodu, bez minimalnego wyprzedzenia), fałszywe na dobę, noc (wykryte z 5).
    - Liczby: LightGBM 16,9 / 25,6, 72%, 0,7, 1 z 5; Gluformer dostrojony 18,4 / 29,0, 93%, 0,6, 5 z 5; GlucoFM + LightGBM 17,1 / 26,0, 76%, 0,7, 1 z 5; TCN v1 18,0 / 27,2, 97%, 1,3, 5 z 5.
    - Pliki TCN v2 (konfiguracja, kod, wagi trzech ziaren, opis wyników) w `ml/data/osoba-testowa-1/zewnetrzne/tcn_v2/`; wag nie ładujemy (`TRENING.md` 9 pkt 8), odtworzenie w ghml uczy sieć od nowa.
12. **Dane od 10.10.2026 przed zamrożeniem.** Nie wchodzą do eksportów ani do eksperymentów, także pobocznych.
    - Tempo: 33–38 epizodów poziomu 1 na miesiąc, więc 201 epizodów (13.1) przyjdzie około marca–kwietnia 2027.
    - W potwierdzeniu `known_at` są prawdziwe, a od 2.10.2026 alarmy daje GlucareHub, więc B0-rodzina i reakcje rodziny są rzeczywiste, nie symulowane.
13. **Tryb cichy (polecenie właściciela 10.10.2026, po akceptacji etapu 2).** Obok siebie liczą się zamrożony zwycięzca, TCN v2 właściciela, B3-ULS i LightGBM, na danych od 10.10.2026 z prawdziwym `known_at`. Zapis prognoz i alarmów, bez wysyłania czegokolwiek (zgodne z `TRENING.md` 7, etap I).
14. **Karta v0 etapu 2 (przed v4) zawiera:**
    - wiersze TCN z insuliną i posiłkami (sekwencja 2 h) i odtworzonego TCN v2 właściciela (cechy przez `known_at`, w tym profil z `Note`/`profileJson`, `ins_1h`, `carb_2h`); testy 1 i 2 obejmują okna obu sieci;
    - porównanie wszystkich polityk z PLAN 4 przy tych samych budżetach: krzywe dla dnia i nocy z przedziałami 95% z bootstrapu blokowego po dobach, te same losowania dla wszystkich polityk (różnice sparowane), odsetek ostrzeżonych przy budżecie, pole pod krzywą; B0-próg 80, 85 i 90 jako stałe punkty;
    - ocenę według definicji właściciela (wykryte w ciągu 60 min, fałszywe na dobę, alarm tylko przy cukrze ≥ 70) z rozkładem wyprzedzenia w przedziałach po 5 min;
    - porównanie sposobów ustawiania progu: wyższy z dwóch poprzednich okresów oceny (reguła właściciela), 90 dni, 30 dni, codziennie z 30 dni.
15. **Wnioski techniczne z etapu 2 dla etapów C–I.**
    - PyTorch i LightGBM nie mogą działać w jednym procesie na macOS (każdy ma własny `libomp`: proces pada albo się zawiesza, zależnie od kolejności ładowania). Sieci uczą się w osobnym procesie (`ghml/models/tcn_run.py`).
    - Uczenie na GPU Maca (MPS) jest powtarzalne na tym sprzęcie, ale daje inne liczby niż procesor; urządzenie jest w kluczu pamięci podręcznej wyników.
    - Na krzywych kompromisu próg z kwantyla nie może być równy minimum wyniku: przy wynikach z masą w zerze (B4-wierny, B6) daje alarm włączony bez przerwy, z jednym włączeniem i pozornie zerowym kosztem.
    - B5 ma podłogę prognoz AAPS 39 mg/dL, więc jego krzywa nie schodzi poniżej około 0,4 wyraźnie fałszywych na dobę.
16. **Ryzyko nocy na 10 fałdach** (karta v0 rozszerzona, LightGBM): BSS względem reguły odniesienia 0,10 [0,00; 0,19], AUC 0,56 [0,48; 0,64], czyli kryterium z 3.4 na granicy. Punkt 7 opiera się na wyniku z 4 fałdów (AUC 0,54); decyzja z punktu 7 bez zmian, do ewentualnego przeglądu przez właściciela.
17. **Druga osoba i potwierdzenie wsteczne uogólnienia (`TRENING.md` 11, decyzje J0 z 10.10.2026).** `osoba-testowa-2`: miesiące 2025-08..2026-03 to kalibracja (fałdy kalibracyjne XI–III; tylko reguła progu, uczenie wspólne i dostrojenie, niczego nie stroimy na tej osobie), 1.04–9.10.2026 to zamrożone potwierdzenie wsteczne modeli osoby 1 u nowej osoby (budowane i liczone dopiero po tagu `kandydaci-osoba2`), od 10.10.2026 potwierdzenie prospektywne jak u osoby 1. Czyszczenie strumienia CGM (`TRENING.md` 11 J0.2) obowiązuje obie osoby w etykietach, inwentaryzacji i cechach: między źródłami ±2,5 min i dopełnianie tylko przerw głównego źródła od 7,5 min; w obrębie źródła reguła A z progiem równym połowie odstępu sensora (Dexcom 2,5 min, pozostałe 30 s). B0-rodzina działa na surowych odczytach, jak produkcja.
18. **Ustalenia etapu C (zatwierdzone 10.10.2026).** Histereza (`TRENING.md` 5.4): prognozy i reguły w mg/dL wyłączają się, gdy prognoza przez 2 kroki jest wyżej niż próg + 5 mg/dL; wyniki bez jednostki mg/dL (B1: szybkość spadku, B4-wierny: strata AR2, B6: carbsReq, prawdopodobieństwa klasyfikatorów) wyłączają się po 2 krokach poniżej 0,8·progu. Dni kalibracji progu są wspólne dla punktów odniesienia i modeli: ostatnie 90 dni z danymi i wynikami poza próbą, licząc od fałdu wewnętrznego (u osoby 1 od 2025-10). Przy minimum 60 dni dla nocy (`TRENING.md` 5.4) próg nocy w listopadzie (31 dni) jest nieokreślony; to fałd opisowy.
19. **Reguła progu po etapie D (decyzja właściciela 11.10.2026, `TRENING.md` 5.4).** Zastępuje definicję kosztu z 3.2 pkt 5 dla wszystkich polityk od etapu C: (1) koszt do budżetu to wyraźnie fałszywe **powiadomienia**, czyli włączenie i każde ponowienie co 30 min, dopóki alarm trwa; klasa alarmu = klasa jego włączenia, a powiadomienie liczy się do dnia albo nocy według swojej pory; (2) próg szukany od strony ostrożnej: idąc od najmniej czułego kandydata, ostatni przed pierwszym przekroczeniem budżetu; (3) polityka, której alarm (B0-rodzina ∪ sygnał) jest włączony przez więcej niż 25% czasu z danymi CGM w którymś fałdzie, jest zdegenerowana i raportowana jako nieważna. Powód: przy koszcie z samych włączeń i szukaniu od najczulszego alarm z prognozy dostał w etapie D próg 200 mg/dL (alarm prawie stale włączony, 30,7 powiadomienia na dobę). Etapy C, D i J1 przeliczone 11.10.2026 bez ponownego uczenia; bramka etapu C (karta v0 kodem etapu 2) zostaje przy regule z etapu 2.
20. **Reguła progu wybrana po etapie F (decyzja właściciela 11.10.2026): wariant 3** (`TRENING.md` 5.4): próg dnia liczony codziennie z ostatnich 14 dni z wynikami poza próbą, próg nocy z ostatnich 90 dni, dla wszystkich polityk (`regula_progu.wariant` w konfiguracji osoby). Na fałdach czystych A +6,8 min wobec B3-ULS (wariant 1: +6,4), a B i K przestają tracić przez za ostrożny próg z prawdopodobieństwa (B −3,1 → +0,9, K −3,0 → −0,2). Od etapu G wszystkie oceny alarmów liczą się tym wariantem.
