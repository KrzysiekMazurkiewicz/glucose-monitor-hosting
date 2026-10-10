# Podpowiedzi z danych (ML): badanie i plan

Stan na 10.10.2026. Dokument planistyczny, nie specyfikacja. Powstał z badania w pięciu obszarach (problemy ludzi z T1D, dane AAPS w Nightscoucie, stan wiedzy o modelach, konkurencja, regulacje), w którym każdy obszar sprawdzał osobny weryfikator szukający błędów.

**Pewność źródeł.** Wszystko o danych AAPS i Nightscouta (sekcja 6) sprawdzono w kodzie źródłowym: AAPS master 3.4.2.6 (commit 936ed3c), tag 4.0.0-beta1, cgm-remote-monitor 15.0.8. To wysoka pewność. Liczby z badań naukowych pochodzą w większości z abstraktów i wyników wyszukiwania, bo strony czasopism (PMC, arXiv, JMIR, Nature) były niedostępne ze środowiska badania. Kierunek jest pewny, ale konkretne liczby trzeba sprawdzić w pełnych tekstach, zanim trafią do materiałów sprzedażowych.

Kwestie prawne (RODO przy treningu, MDR i AI Act przy ostrzeżeniach na żywo) to osobny temat do rozwiązania. Kolejność etapów w sekcji 5 ustawia funkcje najbardziej wrażliwe na końcu.

---

## 1. Wniosek w skrócie

- **Przewaga nie bierze się z „lepszej prognozy cukru”.** Prognoza krótkoterminowa jest nasycona. Na OhioT1DM uczciwie liczone wyniki to około 18,6 mg/dL błędu na 30 min i 31,7 na 60 min. Dla porównania: „ostatnia wartość” daje 23,4/38,4, a prosta regresja liniowa 20,2/34,2. Insulina i węglowodany jako dodatkowe dane poprawiają wynik o około 2,5%. Producenci CGM mają już alerty predykcyjne w swoich aplikacjach (Dexcom Urgent Low Soon, Medtronic Guardian 4, Roche SmartGuide Predict), a AAPS liczy własne prognozy (`predBGs`) i sygnał `carbsReq`.
- **Przewaga bierze się z tego, co mamy tylko my:**
  - widzimy każde źródło danych (Libre, Dexcom, xDrip+, AAPS, peny) i całą rodzinę;
  - mamy niezawodne kanały alarmów z potwierdzeniem (SMS, Telegram, push, e-mail);
  - mamy ponad rok danych od wielu osób, czyli modele wspólne z personalizacją;
  - wiemy, którą wersję AAPS zbudowaliśmy komu;
  - mówimy po polsku.

  Polskie i europejskie hostingi Nightscouta (diab.ninja, nightscout.cloud, ns.10be.de, nightscout4u, T1Pal) sprzedają hosting, nie analitykę.
- **Co budować:** detektory zdarzeń i wzorców oraz mądrzejsze alarmy, a nie doradztwo dawkowania. Wykrywanie zdarzeń (niski za 30–60 min, ryzyko nocy, pominięty bolus, awaria wkłucia, spadek od ucisku) ma najlepsze poparcie w badaniach i mieści się w zasadzie „podpowiada, nie leczy”.
- **Czego nie robić:** podpowiedzi „zmień ISF/CR/dawkę” z czarnej skrzynki. Model uczony na danych z pętli uczy się zachowania algorytmu, a nie fizjologii. W badaniach takie modele mylą nawet kierunek działania insuliny, choć mają niski błąd prognozy (sekcja 7).
- **Sprzęt nie jest ograniczeniem.** Zwycięzca konkursu BrisT1D (Kaggle 2024, prognoza na 1 h) użył LightGBM na samym procesorze, około 2 godzin obliczeń. Karta 6 GB wystarczy na małe sieci, Colab na większe przeszukiwania.

## 2. Co najbardziej przeszkadza ludziom z T1D

Kolejność według tego, ile może pomóc podpowiedź z danych Nightscouta:

| # | Problem | Kogo dotyczy | Co dają badania | Czy podpowiedź pomoże |
|---|---|---|---|---|
| 1 | Strach przed niskim w nocy i przerwany sen | rodzice dzieci | 68,8% rodziców świeżo zdiagnozowanych dzieci ma złą jakość snu, średnio 5,9 h; 63% sprawdza cukier w nocy kilka razy w tygodniu. Strach rodziców bardziej wiąże się ze zmiennością nocnego cukru niż z rzeczywistymi niskimi (Monzon 2023). Lepszy sen był głównym motywem budowy pętli DIY dla 80% opiekunów (ankieta OPEN). | tak: poranny raport nocy, poziom ryzyka nocy przy kładzeniu spać, mniej fałszywych alarmów |
| 2 | Zmęczenie alarmami | rodzice, osoby z pętlą | Dorośli z pętlą częściej dostają alarmy kilka razy dziennie niż osoby z samym CGM (49% vs 32%) i częściej je ignorują (OR 1,86; JMIR Diabetes 2026). Około 25% opiekunów przestaje reagować na powtarzające się alarmy. | tak: alarmy z kontekstem (IOB, COB, czy pętla już działa), oznaczanie prawdopodobnych spadków od ucisku, audyt alarmów |
| 3 | Niezawodność pętli i sensora | osoby z AAPS | Najżywsze problemy w AAPS: Omnipod DASH na Androidzie 15/16 (#3471, otwarte od 10.2024), zła delta Libre przez Juggluco (#3688), zgodność wersji AAPS z Androidem (3.4 wymaga Androida 12+). | tak, bez ML: strażnik pętli i sprzętu, ostrzeżenia o wersjach |
| 4 | Pominięty lub spóźniony bolus | nastolatki, dzieci szkolne | 65% nastolatków pomija co najmniej jeden bolus tygodniowo (dane sprzed epoki pętli). | tak, ale u osób w Full Closed Loop / UAM brak bolusa jest normą, więc detektor musi najpierw rozpoznać tryb |
| 5 | Awaria wkłucia i choroba | pompy, pętle | około 4 awarie wkłucia na osobę rocznie (3,3% zestawów), ryzyko kwasicy ketonowej | tak: uporczywie wysoko mimo maksymalnej pracy pętli, statystyki według wieku i miejsca wkłucia (AAPS 3.4 zapisuje miejsce) |
| 6 | Zmiana zapotrzebowania (wzrost, dojrzewanie, cykl) | dzieci, nastolatki, kobiety | ustawienia profilu się dezaktualizują | tak, jako wzorce do omówienia z diabetologiem, nie jako nowe ustawienia |
| 7 | Sport, tłuste posiłki | wszyscy | zależy od tego, czy są wpisy (aktywność, cele tymczasowe) | częściowo; najpierw sprawdzić pokrycie wpisów w naszych danych |
| 8 | Opieka w szkole (Polska) | rodzice | pielęgniarka kilka godzin w tygodniu, nauczyciel nie musi pomagać (dane Federacji Diabetyków 2013–2020) | pośrednio: wersja raportu i alarmów dla szkoły |

Zasada przekrojowa: wypalenie i stres dotyczą około jednej trzeciej nastolatków i dorosłych. Lepiej mniej podpowiedzi, ale ważniejszych (np. „3 rzeczy tygodnia”), a sukces mierzyć także liczbą alarmów i przebudzeń, nie tylko czasem w zakresie (TIR).

## 3. Konkurencja i luka

- **Producenci CGM** mają albo generatywne podpowiedzi o jedzeniu i stylu życia (Dexcom Stelo, Smart Food Logging, Abbott Libre Assist; wszystkie zastrzegają „bez porad medycznych”), albo krótkoterminowe alerty predykcyjne wbudowane w urządzenie (Dexcom: niski 55 mg/dL w ciągu 20 min; Medtronic Guardian 4: 10–60 min). Każdy działa tylko z własnym sensorem.
- **Doradztwo co do ustawień** to produkty dopuszczone do obrotu i kierowane do lekarza: DreaMed Advisor Pro (FDA De Novo; badanie ADVICE4U: TIR 50,2% vs 51,6% u lekarzy, osoby z pompą bez pętli), Tidepool Loop (FDA klasa II). Aplikacja Medtronic Sugar.IQ z prognozą 1–4 h została wycofana w 2022.
- **Open source:** AAPS ma `predBGs`, Dynamic ISF, Autotune (w wydaniach od 3.4, ukryty plikiem `enable_autotune`, przebudowywany w 4.0.0-beta1) i `carbsReq` (niski przewidywany w ciągu 45 min nawet przy zerowej bazie). Do opieki rodziny służy AAPSClient, a AAPS 4.0 dodaje klientów na iOS i desktop. Nightscout sam ma alerty „pętla nie działa”, zbiornik, bateria, wiek wkłucia i sensora oraz prognozę AR2. Są jednak w większości domyślnie wyłączone i działają tylko w przeglądarce, przez Pushover albo IFTTT.
- **Wtyczki LLM do Nightscouta** (serwery MCP itp.) są niszowe (kilkanaście repozytoriów, kilka gwiazdek) i wymagają konfiguracji. Warto skopiować ich bezpieczny wzorzec: dostęp tylko do odczytu, statystyki liczone deterministycznie, blokada treści o dawkowaniu.
- **Luka:** warstwa dla rodziny, która rozumie stan pętli i źródło danych, działa dla każdego (z pętlą i bez) i niezawodnie dostarcza mniej, ale ważniejszych sygnałów po polsku.
- **Nie warto konkurować w:** liczeniu węglowodanów ze zdjęcia, ogólnych poradach AI o stylu życia (Dexcom, Abbott i Gluroo dają to za darmo) i samym Autotune (oref0-autotune działa na danych Nightscouta, był hostowany AutotuneWeb).

## 4. Trzy grupy osób

Grupę ustala system automatycznie, codziennie, z ostatnich 14 dni:

| Grupa | Rozpoznanie w kodzie | Dane |
|---|---|---|
| A. Sam sensor | `instance_data_sources.kind` = `linkup` / `dexcomshare` albo uploader bez wpisów | odczyty CGM |
| B. Peny lub pompa bez pętli | wpisy w `journal_entries` (posiłki, insulina, aktywność z intensywnością), `med_intakes` z lekami `insulin_long` / `insulin_rapid`, tryby (sport, choroba), brak pętli | CGM i wpisy ręczne |
| C. Pętla | `glucose_snapshots.loop_seen_at` (devicestatus z `openaps` albo `loop`) | pełne dane AAPS / Loop / Trio |

W grupie C rozpoznajemy jeszcze tryb: hybrydowy (bolusy do posiłków) albo Full Closed Loop / UAM (posiłki bez bolusa, seria SMB). Ktoś z pętlą, której telefon jest offline, chwilowo trafia do grupy A, a model działa dalej, tylko słabiej.

Konsekwencje dla modelu:
- dane z pętli nie zastąpią grup A i B, bo pętla wygładza przebieg cukru; potrzebne są prawdziwe osoby z grup A i B w treningu i w teście;
- w grupie B brak wpisu nie znaczy „nie było insuliny”, więc pominiętą dawkę zgłaszamy jako pytanie, nie jako fakt;
- wyniki zawsze podajemy osobno dla grup A, B i C.

## 5. Funkcje w etapach

### Etap 1: bez ML (szybka przewaga, zbiera etykiety)

| Funkcja | Grupy | Dane | Miara sukcesu |
|---|---|---|---|
| **Strażnik pętli i sprzętu.** Pętla nie działa N min (stopniowo), telefon offline, przerwy i szum sensora, wiek wkłucia i sensora, baterie, zbiornik. Eskalacja przez nasze kanały z potwierdzeniem i osobą zapasową. | C (część także A, B) | devicestatus, treatments, tryby pracy AAPS 3.4 (`OPEN_LOOP`, `CLOSED_LOOP`, `DISCONNECTED_PUMP`, `SUSPENDED_*` …), `OpenAPS Offline` | czas do reakcji, liczba nieodebranych przestojów |
| **Ostrzeżenia o wersjach AAPS.** „Twoja wersja ma znaną poprawkę bezpieczeństwa, przebuduj” albo „ta wersja nie działa z Twoim Androidem”. | C z naszego buildera | `aaps_builds` (wiemy, co komu zbudowaliśmy) | odsetek osób na wersjach z poprawkami |
| **Poranny raport nocy i tygodniowe podsumowanie po polsku.** TIR, czas poniżej zakresu, zmienność nocy, ile alarmów było realnych, „najlepszy dzień”, bloki pory dnia. Statystyki liczone deterministycznie; LLM co najwyżej pisze opis, z kontrolą zgodności z liczbami i blokadą treści o dawkach. Osobna wersja dla szkoły. | A, B, C | `glucose_readings`, `ns_treatments`, `alert_log` | otwarcia raportu, ankieta „czy pomogło” |
| **Audyt alarmów i przyciski oceny.** „Niepotrzebny alarm” i „spadek od ucisku” przy alarmie. To zarazem etykiety do uczenia. | A, B, C | `alert_log`, `alert_events` (ack, undo, snooze, delivered) | alarmy na noc, odsetek potwierdzonych |

### Etap 2: ML, najpierw w trybie cichym

| Funkcja | Grupy | Punkt odniesienia do pokonania | Co mówią badania |
|---|---|---|---|
| **Ostrzeżenie o niskim za 30–60 min dla rodziny**, uzupełnienie, nigdy zamiast alarmów progowych | A, B, C | dzisiejszy alarm progowy, AR2 Nightscouta, w grupie C `carbsReq` i krzywe `predBGs` AAPS | próg na „ostatniej wartości” daje F2 0,63 (30 min) / 0,43 (60 min), LSTM 0,70–0,72 / 0,48–0,54. Sam model dodaje mało; zysk musi przyjść z kontekstu (stan pętli, osobiste wzorce, logika alarmu). Przy rzadkich niskich łatwo o dużo fałszywych alarmów. |
| **Ryzyko nocy** przy kładzeniu spać, zwłaszcza po sporcie | A, B, C | odsetek nocy z niskim w historii osoby | AUC około 0,75–0,80 dla prognozy całej nocy, więc tylko poziomy ryzyka (niskie, średnie, wysokie), nie obietnica |
| **Pominięty bolus** | B, C hybrydowa | prosta reguła „wzrost w kształcie posiłku bez wpisu” | czułość 49–90%, 0,1–2,4 fałszywych na dobę, opóźnienie 28–61 min (głównie symulacje) |
| **Podejrzenie awarii wkłucia albo choroby** | C, pompy | reguła: uporczywie wysoko, IOB rośnie, `sensitivityRatio` przy limicie osoby | czułość 72–88% przy 0,2–0,3 fałszywych na dobę (małe badania) |
| **Prawdopodobny spadek od ucisku**, oznaczenie w raporcie i przy alarmie, nigdy wyciszenie | A, B, C | reguła: stromy nocny spadek bez wyjaśnienia insuliną, potem odbicie | brak wiarygodnych danych o częstości; walidacja na naszych etykietach |

### Etap 3: wzorce i dryf (do omówienia z diabetologiem)

- Raport przed wizytą (mamy już `visit_questions`): powtarzalne wzorce z dowodami, np. „po śniadaniach w dni szkolne średnio +80 mg/dL przez 3 tygodnie”, „niskie w nocy po dniach z WF”, „pętla co noc mocno obniża bazę między 2 a 4”, „zapotrzebowanie dobowe (TDD) wzrosło o 15% od ostatniej zmiany profilu”.
- Forma: pytanie z dowodem, z kontrolą fałszywych odkryć, bez nowych wartości ustawień.
- Cykl, sport i choroba jako etykiety wzorców, a nie wejścia prognozy.

### Czego nie robimy

- doradztwa dawek i nowych wartości ISF/CR/baz z modelu uczonego na danych z pętli;
- wyciszania ani zastępowania alarmów progowych modelem;
- liczenia węglowodanów ze zdjęcia i ogólnych porad AI.

## 6. Dane: co jest w Nightscoucie

### Osoby z AAPS (bez dotykania telefonu)

- **entries:** CGM co 5 min (Libre 3 przez Juggluco może co 1 min).
- **treatments:** każdy bolus i SMB, bazy tymczasowe, węglowodany, zmiany profilu, cele tymczasowe (z powodem: `Activity`, `Eating Soon`, `Hypo`, `Automation`, `Wear`, `Custom`), `Exercise`, wymiana wkłucia, insuliny i sensora (od 3.4 z miejscem: `location`, `arrow`), wyniki kalkulatora bolusa, zmiany trybu pracy (od 3.4).
- **devicestatus:** około 288 dokumentów na dobę (czasem 2–3 na cykl), a w każdym `openaps.iob` (`iob`, `basaliob`, `activity`) oraz `openaps.suggested`: `bg`, `eventualBG`, `targetBG`, `insulinReq`, `carbsReq`, `COB`, `IOB`, `sensitivityRatio`, `variable_sens`, `reason`, `predBGs` (`IOB`, `ZT`, `COB`, `UAM`).
- **Profil faktycznie obowiązujący:** dokumenty `treatments` z `eventType` = `Note` i polem `profileJson`.

### Ustawienia AAPS

- **W wersjach 3.x** `devicestatus.configuration` (mniej więcej co godzinę) zawiera: algorytm, włączenie Dynamic ISF i jego współczynnik, model i szczyt insuliny, wtyczkę wrażliwości, limity autosens, maksymalny bolus i węglowodany, wygładzanie.
- **Czego nie ma w 3.x:** maks. IOB, maks. bazy, przełączników SMB i UAM. Trzeba je wywnioskować: SMB z `treatments`, UAM z obecności `predBGs.UAM`, limity z `reason`, gdy zostały osiągnięte. Od 3.4 SMB może przełączać automatyzacja.
- **AAPS 4.0.0-beta1** (8.10.2026): ustawienia trafiają do kolekcji `settings` (dokumenty `aaps` i `aaps-state`, m.in. `use_smb`, `use_uam`, `openapsmb_max_iob`, `smbmaxminutes`, `openapsma_max_basal`). Są nadpisywane, więc trzeba robić codzienną kopię, żeby mieć historię. Wersja 4.0 usuwa też NSClient v1 i dodaje krzywe insuliny przy każdym bolusie (`icfg`).

### Czego nie ma

- **Tętno i kroki:** AAPS zbiera je z Wear OS i Garmina, ale żadna wersja nie wysyła ich do Nightscouta, a w telefonie znikają po 186 dniach. xDrip+ wysyła je tylko w trybie inżynierskim. Badania pokazują zysk 2–9% dla prognozy, i to nie u osób z T1D. Na teraz pomijamy.
- **Skład posiłków, stres, choroba:** brak, chyba że są wpisane jako tryb, notatka albo cel tymczasowy.

### Inne źródła

- **Loop:** `devicestatus.loop` z jedną krzywą prognozy.
- **Trio:** pola w stylu openaps, plus ISF, CR i TDD, ale niestandardowe typy bolusa (`SMB`, `Bolus`).
- **xDrip+ i mosty chmurowe** (LibreLinkUp, Dexcom Share): sam CGM i wpisy ręczne, bez IOB i COB. Model musi wtedy sam policzyć aktywność insuliny z wpisów.

### Pułapki przy przygotowaniu danych (z kodu źródłowego)

1. Pomijać dokumenty z `isValid: false` (miękkie usunięcia).
2. Dwa formaty klienta. NSClient v1 (socket): brak `utcOffset`, `created_at` jako tekst, pole `isSMB`. NSClient v3 (REST): `date` + `utcOffset`, `app: "AAPS"`, `identifier`, bez `isSMB`. Czas trzymać w UTC (ms), a strefę brać z `utcOffset` v3, w przeciwnym razie Europe/Warsaw.
3. Typ bolusa z pola `type` (`NORMAL` / `SMB` / `PRIMING`), nigdy z `eventType`. Każdy bolus nie-SMB, także korekta, ma `eventType` = `Meal Bolus`. Bolusy `PRIMING` odrzucić.
4. Węglowodany poniżej 12 g mają `eventType` = `Carb Correction`.
5. `devicestatus`: deduplikacja po `openaps.suggested.timestamp`. Blok `enacted` jest tylko przy nowej bazie tymczasowej, a `enacted.smb` to nie podany SMB. Podane SMB brać z `treatments`.
6. `suggested.bg` i `predBGs[0]` są wygładzone, jeśli włączone jest wygładzanie. Etykiety (prawdziwy cukier) brać z `entries.sgv`.
7. `predBGs`: najwyżej 48 punktów łącznie z bieżącym (około 3 h 55 min), przycinane na płaskim końcu. Brak `UAM` nie dowodzi, że UAM był wyłączony.
8. `ZT` to scenariusz „długa zerowa baza”, bezpiecznik, a nie neutralna prognoza. Model porównujemy z krzywymi `IOB`/`COB`/`UAM` w oknach, w których pętla potem nic nie zmieniła.
9. Znaczenie `predBGs` zależy od wtyczki (SMB, Dynamic ISF, AutoISF). Dla każdego dokumentu zapisywać algorytm i tryb ISF z `configuration` albo `algorithm` / `runningDynamicIsf`.
10. `profileJson` jest tekstem JSON (trzeba go sparsować), a `timeshift` i `originalTimeshift` są w milisekundach. Nightscout ignoruje procent i przesunięcie AAPS, więc jego raporty używają profilu bazowego. Profil obowiązujący bierzemy tylko z dokumentów `Note`.
11. Nightscout 15.0.8 czyści napisy przy zapisie: `eventType` `<none>` zamienia na `''`. Traktować oba jako to samo.
12. Duplikaty z równoległych uploaderów (xDrip+ / most i AAPS): deduplikacja po urządzeniu i czasie.
13. Jednostki mmol/L i mg/dL mieszane.
14. W AAPS przed 3.4.2.0 COB w rzadkich przypadkach był liczony źle. Cechy z COB trzeba rozróżniać według wersji.
15. Libre z AAPS jest od 3.4 źródłem „zaufanym” (SMB zawsze dozwolone), a szum sensora zależy od modelu (Dexcom, Libre, Syai, Ottai, iCan, Sibionics …). Detektory szumu i ucisku muszą znać sensor.

### Najpierw zmierzyć (skrypt na QNAP, wynik bez danych osobowych)

Dla każdej instancji:
- liczba i rozmiar dokumentów w kolekcjach;
- dni danych;
- grupa A/B/C i tryb pętli (hybrydowy czy FCL);
- klient v1 czy v3;
- wersje AAPS;
- czy `suggested` ma `consoleLog` / `consoleError`;
- pokrycie wpisów (posiłki, insulina, tryby, aktywność);
- liczba epizodów poniżej 70 i poniżej 54, w tym nocnych.

Na tej podstawie decydujemy, na czym uczymy i czy potrzebne są dane publiczne.

## 7. Stan wiedzy o modelach

| Temat | Co wiadomo | Pewność |
|---|---|---|
| Prognoza 30/60 min (OhioT1DM, uczciwa reprodukcja) | ostatnia wartość 23,4/38,4; regresja liniowa 20,2/34,2; LSTM 18,6/31,7 mg/dL; insulina i węglowodany: −2,5% | średnia (powtarzalny, ale nierecenzowany kod) |
| GlucoBench | na małych zbiorach wygrywa regresja liniowa; największy zbiór: transformer lepszy tylko o około 3% | wysoka (tabele w repo) |
| Modele fundamentalne | GluFormer (Nature 2026): około 135M parametrów, okno 25 tys., nie mieści się na 6 GB i służy innym zadaniom. GlucoFM (Google 2026): wagi niepubliczne. Chronos-2 (od 10.2025, wariant small 28M) przyjmuje insulinę i węglowodany jako dodatkowe dane bez treningu, kandydat na start nowych osób. Czy dostrajanie pomaga, jest niejasne. | średnia |
| Wspólny model czy osobisty | najlepiej wspólny model dostrojony do osoby po 2–4 tygodniach; dla nowych osób model bez dostrajania | średnia |
| Dane z pętli (zaburzenie przyczynowe) | modele uczone na danych z pętli uczą się reakcji algorytmu; potrafią mylić kierunek działania insuliny i w symulacji dawkują gorzej mimo niższego błędu prognozy | kierunek pewny, liczby niesprawdzone |
| Tętno, kroki | +2–9% dla prognozy, dowody nie z T1D | niska |
| Zwycięzca BrisT1D (Kaggle 2024) | LightGBM, sam procesor, około 2 h | wysoka (repo) |

**Dane publiczne:**
- **MetaboNet:** część publiczna plus część na umowę o udostępnienie danych (DUA), obejmująca OpenAPS Data Commons (n=181), T1DEXI, Tidepool, OhioT1DM i DiaTrend.
- **Glucose-ML** (ponad 20 zbiorów):
  - AZT1D na licencji CC BY 4.0 (użycie komercyjne dozwolone z podaniem źródła);
  - T1DEXIP (nastolatki);
  - T1DiabetesGranada (Hiszpania).
- **BrisT1D Open.**
- **Benchmark z rankingiem:** MetaboNet-Glucose (30–120 min).

## 8. Arena: jak uczyć i porównywać

1. **Zadania i miary ustalone z góry.**
   - Ostrzeżenia oceniamy po: odsetku trafnych alarmów, fałszywych alarmach na noc lub dobę, wyprzedzeniu względem dzisiejszego alarmu progowego i odsetku złapanych niskich.
   - Prognozę oceniamy po: błędzie w mg/dL (osobno w zakresie niskim), siatce błędów, opóźnieniu względem rzeczywistości.
2. **Bez podglądania przyszłości.**
   - Podział po czasie: uczymy na starszych miesiącach, testujemy na nowszych.
   - Test na osobach, których model nie widział.
   - Symulacja comiesięcznego dotrenowania.
   - Cechy tylko z informacji znanych w danej chwili: wpis jest widoczny od czasu zapisu w Nightscoucie, nie od czasu zdarzenia.
3. **Drabinka modeli.** Każdy szczebel musi pokonać poprzedni:
   1. ostatnia wartość i regresja liniowa;
   2. AR2 Nightscouta i AAPS (`carbsReq`, krzywe `predBGs`);
   3. LightGBM;
   4. LightGBM poprawiający błąd AAPS;
   5. mała sieć (LSTM, TCN);
   6. Chronos-2 na start nowych osób;
   7. wstępny trening na danych publicznych.
4. **Warianty uczenia:**
   - model na osobę;
   - wspólny model;
   - wspólny model dostrojony do osoby;
   - wspólny model plus osobisty próg;
   - jeden model z ukrywaniem danych albo osobny na grupę A/B/C;
   - zestawy cech;
   - funkcja straty z większą karą za przeoczony niski;
   - przedziały zamiast jednej liczby.
5. **Uczciwe rozstrzyganie:**
   - ten sam zamrożony zestaw testowy dla wszystkich;
   - marginesy niepewności przez losowanie dni z powtórzeniami;
   - „u ilu osób wygrał”;
   - kilka ziaren losowości;
   - Optuna do strojenia, MLflow na QNAP-ie do zapisu wyników;
   - kalibracja („30% szans” ma się sprawdzać w 30% przypadków);
   - wyniki w podgrupach: dzieci i dorośli, noc i dzień, po posiłku, typ sensora, grupy A/B/C.
6. **Symulacja polityki alarmów** na historii: progi, drzemka, łączenie powtórzeń. Liczy się to, co dostanie rodzina, a nie surowy wynik modelu.
7. **Od areny do produkcji:**
   - tryb cichy: model liczy na żywo i zapisuje prognozy, ale nie alarmuje;
   - po kilku tygodniach porównanie z rzeczywistością;
   - włączenie u ochotników;
   - pilnowanie dryfu danych (nowy sensor, nowa wersja AAPS);
   - automatyczny powrót do poprzedniej wersji modelu.

## 9. Architektura

- **Trening (offline):** dane z odtworzonej nocnej kopii Mongo na osobnej maszynie albo z osobnego użytkownika Mongo tylko do odczytu. Produkcja nie dostaje obciążenia, a przy okazji testujemy odtwarzanie kopii. Dalej przygotowanie i pseudonimizacja do Parquet (siatka 5 min) i trening na karcie QNAP albo w Colabie. Kontener treningu musi mieć limity zasobów, bo na QNAP-ie działa produkcja i silnik alarmów. Postgres trzyma tylko 90 dni (`ARCHIVE_DAYS`), więc pełna historia jest tylko w Mongo.
- **Działanie na żywo (online):** osobny mały kontener (Python, LightGBM na procesorze) czyta ostatnie godziny z `glucose_readings` / `ns_treatments` / migawek albo zdarzenia ze strumienia zmian Mongo (`glucose-stream.ts`). Zapisuje wyniki do nowej tabeli podpowiedzi. Silnik alarmów traktuje je jako osobny rodzaj alarmu z własnymi ustawieniami, a flaga trybu cichego jest domyślnie włączona.
- **Etykiety od ludzi:** przyciski przy alarmie („niepotrzebny”, „spadek od ucisku”) i przy podpowiedzi („trafne”, „nietrafne”).

## 10. Kolejne kroki

1. Skrypt inwentaryzacji danych (sekcja 6) uruchomiony na QNAP-ie; wynik bez danych osobowych.
2. Przygotowanie danych do Parquet z pułapkami z sekcji 6, z testami na prawdziwych dokumentach AAPS v1 i v3.
3. Arena z punktami odniesienia (ostatnia wartość, regresja liniowa, AR2, `carbsReq`, `predBGs`) i pierwszy LightGBM ostrzegający o niskim, z wynikami osobno dla grup A/B/C.
4. Równolegle etap 1 bez ML: strażnik pętli, raport nocy, audyt alarmów z przyciskami oceny.
5. Tryb cichy na produkcji, ocena po 4 tygodniach, potem kolejne detektory z etapu 2.

## Źródła (wybór)

- AAPS (kod): https://github.com/nightscout/AndroidAPS (master 936ed3c, tag 4.0.0-beta1), m.in. `plugins/aps/.../loop/LoopPlugin.kt`, `core/interfaces/.../aps/RT.kt`, `plugins/aps/.../openAPSSMB/DetermineBasalSMB.kt`, `plugins/sync/.../nsclientV3/extensions/TherapyEventExtension.kt`, `core/data/.../model/RM.kt`, `core/data/.../model/TT.kt`, `core/keys/.../DoubleKey.kt`
- Dokumentacja AAPS: https://github.com/openaps/AndroidAPSdocs (ReleaseNotes, Autotune, FullClosedLoop, CompatiblesCgms, KeyAapsFeatures, RemoteMonitoring)
- Nightscout 15.0.8: https://github.com/nightscout/cgm-remote-monitor (`lib/server/websocket.js`, `lib/server/purifier.js`, `lib/profilefunctions.js`, `lib/plugins/openaps.js`, `lib/plugins/ar2.js`)
- oref0: https://github.com/openaps/oref0/blob/master/lib/determine-basal/determine-basal.js
- Reprodukcja OhioT1DM: https://github.com/benchohrabdou/glucose-forecasting-ohiot1dm
- GlucoBench: https://github.com/IrinaStatsLab/GlucoBench
- GlucoFM-Bench (replikacja): https://github.com/oliviashen953/glucofm-bench-replication
- GluFormer: https://github.com/Guylu/GluFormer
- Chronos: https://github.com/amazon-science/chronos-forecasting
- MetaboNet: https://github.com/replicahealth/metabonet_processor, https://github.com/replicahealth/glucose-prediction-submission-toolkit
- Glucose-ML: https://github.com/Augmented-Health-Lab/Glucose-ML-Project
- BrisT1D: https://github.com/scuya2050/brist1d_blood_glucose_prediction_competition
- Problemy ludzi (do sprawdzenia w pełnych tekstach): Van Name 2018 https://onlinelibrary.wiley.com/doi/10.1111/pedi.12525 ; ankieta OPEN https://pmc.ncbi.nlm.nih.gov/articles/PMC8218212/ ; alarmy u osób z pętlą (JMIR Diabetes 2026) https://diabetes.jmir.org/2026/1/e97122/PDF ; przegląd o zmęczeniu alarmami https://pmc.ncbi.nlm.nih.gov/articles/PMC12731774/ ; awarie wkłucia https://pmc.ncbi.nlm.nih.gov/articles/PMC9353978
- ADVICE4U (DreaMed): https://link.springer.com/article/10.1038/s41591-020-1045-7
- Issues AAPS: https://github.com/nightscout/AndroidAPS/issues/3471 , https://github.com/nightscout/AndroidAPS/issues/3688
