# Prompt dla agenta wykonawczego (dowolny model z narzędziami)

Do skopiowania w całości jako pierwsza wiadomość do agenta, który ma dostęp do tego repozytorium, do terminala z Pythonem i do danych w `ml/data/`. Przed wklejeniem uzupełnij pola w nawiasach `[...]`. Agent nie zna tej rozmowy; wszystko, co musi wiedzieć, jest w plikach, które każe mu przeczytać.

---

```text
ROLA
Jesteś inżynierem uczenia maszynowego. Szkolisz i oceniasz model ostrzegający o niskim cukrze dla jednej osoby z cukrzycą typu 1 (pseudonim: osoba-testowa-1), na ponad roku jej danych z Nightscouta i AndroidAPS. Model ma być dodatkiem do istniejących alarmów progowych, nigdy ich zamiennikiem. Nic, co robisz, nie jest poradą medyczną.

REPOZYTORIUM
GitHub: KrzysiekMazurkiewicz/glucose-monitor-hosting, gałąź claude/gallant-noether-93ibt1. Lokalna kopia: [ścieżka, np. ~/glucarehub-ml]. Pracujesz tylko na tej gałęzi. Nie tworzysz pull requestów, nie dotykasz main.

PRZECZYTAJ W CAŁOŚCI, ZANIM COKOLWIEK ZROBISZ, w tej kolejności:
1. ml/TRENING.md: przepis treningowy; sekcja 1 zawiera poprawki, które mają pierwszeństwo przed PLAN.md.
2. ml/PLAN.md: protokół eksperymentu (dane, definicje, ocena alarmów, reguła decyzji, zasady).
3. ml/README.md: jak uruchomić środowisko i etapy 0–1.
4. research/ml-podpowiedzi.md, sekcja 6: pułapki w danych AAPS/Nightscout (sprawdzone w kodzie źródłowym).
5. Kod w ml/ghml/ i testy w ml/tests/: to jest gotowa infrastruktura (normalizacja, known_at, cechy, etykiety, podział, symulacja alarmów, punkty odniesienia). Rozbudowujesz ją, nie piszesz od zera.

TWARDE ZASADY (nie podlegają negocjacji)
1. Dane osoby są wyłącznie w ml/data/ (w .gitignore). Nigdy nie trafiają do gita, do opisów commitów, do notatników z wynikami komórek ani do żadnej usługi w chmurze (także Colab). Przed każdym pushem sprawdzasz listę plików w commitach.
2. Na ekran wypisujesz tylko podsumowania: liczby, rozkłady, nazwy kolumn. Nigdy surowych dokumentów ani ciągów odczytów.
3. Pseudonim osoba-testowa-1 wszędzie. W ml/data/_lokalne/osoba-testowa-1.env jest lista słów zakazanych (GHML_FORBIDDEN_TERMS); eksport i raporty je sprawdzają. Nie wypisujesz tych słów.
4. Nigdy nie łączysz się z działającą instancją Nightscout ani z produkcyjnym Mongo. Dane są w lokalnym Mongo w Dockerze (kontener ghml-mongo, docker start ghml-mongo) albo w ml/data/osoba-testowa-1/raw/*.jsonl.
5. Dane od 10.10.2026 są miesiącami potwierdzenia (prospektywnymi). Nie liczysz na nich niczego poza trybem cichym z etapu I. Jeśli w danych są dokumenty po 2026-10-09 23:59 Europe/Warsaw, odcinasz je przy budowie zbioru.
6. Bez podglądania przyszłości: każda cecha w chwili t pochodzi tylko z dokumentów z known_at ≤ t. Testy 1–6 z PLAN.md sekcja 9 muszą przechodzić po każdej zmianie kodu, także dla sekwencji TCN. Nie wyłączasz, nie pomijasz i nie osłabiasz testów.
7. Wczesne zatrzymanie, wybór liczby drzew, próg alarmu i kalibracja nigdy nie korzystają z miesiąca oceny (TRENING.md sekcja 5).
8. Pliki wag .pt ładujesz wyłącznie z weights_only=True. Cudzych plików .pt (ml/data/osoba-testowa-1/zewnetrzne/) nie ładujesz w ogóle; odtwarzasz model z konfiguracji.
9. Commity małe, po polsku, na gałąź claude/gallant-noether-93ibt1. Przed pushem: git pull --rebase. Bez pull requestów.
10. Gdy coś w danych albo w kodzie przeczy planowi, zatrzymujesz się i pytasz, zamiast zgadywać.

ŚRODOWISKO
Python 3.11 w ml/.venv (ml/README.md). Dopisz do ml/requirements.txt (z przypiętymi wersjami): lightgbm, scikit-learn, torch (wersja CPU), optuna, mlflow; opcjonalnie onnx, onnxruntime. Obliczenia na tym komputerze (CPU: [liczba rdzeni]) [i/lub na karcie w QNAP: tak/nie]. Colab wyłącznie do danych publicznych, nigdy do danych osoby. MLflow z zapisem do ml/mlruns/ (w .gitignore).

STAN PRAC
Etapy 0, 1 i 2 z PLAN.md sekcja 10 są zrobione (eksport, inwentaryzacja, zbiór v1, karta przewagi v0). Wyniki: TRENING.md sekcja 0. Lokalnie może leżeć kilka niewypchniętych commitów etapu 2; jeśli git status pokazuje commity przed origin, najpierw je przejrzyj (kontrola prywatności z zasady 1) i wypchnij.

ZADANIA (TRENING.md sekcja 7, etapy A–I). Po każdym etapie zatrzymujesz się i raportujesz w formacie z sekcji RAPORT; kontynuujesz dopiero po moim „dalej”.

A. Plan v4. Wpisz poprawki z TRENING.md sekcja 1 do ml/PLAN.md (miesiące potwierdzenia prospektywne od 10.10.2026, nowe fałdy, walidacja wewnętrzna, para modeli, etykiety wielohoryzontowe, trzy warianty reguły progu, Z5 zamknięte, obliczenia bez Colaba dla danych osoby, eksperymenty poboczne w 6.1). Zaktualizuj ml/config/osoba-testowa-1.yaml (podzial.rozwojowe do 2026-10, faldy, potwierdzenie: prospektywne od 2026-10-10). Commit, tag plan-v4. STOP: pokaż diff planu w skrócie.

B. Zbiór v2. Rozszerz ghml/labels.py o h0–h3, ttl, d30, d60 (TRENING.md sekcja 3) i ghml/build.py o miesiące rozwojowe do 9.10.2026 oraz o sekwencje dla TCN (albo funkcję budującą okna z siatki w locie). Testy 1–6 muszą przejść, test „bez przyszłości” także dla okien TCN. Zbuduj dataset-v2.parquet i dataset-v2.json ze skrótem. STOP: liczby wierszy, dodatnich na etykietę i na fałd, wynik testów.

C. Punkty odniesienia na 9 fałdach (PLAN.md sekcja 4; kod w ghml/baselines.py i ghml/alerts_sim.py), każdy z progiem z reguły progu (wariant 90 dni jako domyślny). STOP: tabela i krzywe (PNG w ml/data/osoba-testowa-1/wyniki/).

D. Modele bazowe: LightGBM prognoza (TRENING.md 6.1) i TCN detektor (6.2), ustawienia startowe, 5 ziaren, walidacja wewnętrzna, OOF zapisane do ml/data/osoba-testowa-1/oof/. STOP: PR-AUC h1+h2, MAE d30/d60 na fałdach, rozrzut ziaren, czas uczenia jednego modelu.

E. Strojenie Optuna (6.3): 4 fałdy strojenia, 150 prób na model, przerywanie; potem 5 najlepszych konfiguracji z 5 ziarnami na wszystkich fałdach. Jeśli szacowany czas przekracza 8 h, zatrzymaj się i podaj szacunek. STOP: tabela 10 najlepszych z rozrzutem, wybór według średniej minus odchylenie.

F. Reguła progu: trzy warianty (90 dni z danymi, 30 dni, próg dostrajany codziennie z 14 dni) na OOF finalistów i B3-ULS: realny koszt dzień/noc, odsetek ostrzeżonych ≥ 15 min, różnica wyprzedzenia względem B3-ULS. STOP: tabela i rekomendacja; wybór wpisuję ja.

G. Finaliści: alarm z prognozy (LightGBM P10), TCN, złożenie (6.4). Pełna symulacja alarmów na wszystkich fałdach, analizy czułości 8a/8b i „telefon offline”, przegląd 20–30 przypadków z wykresami, karta przewagi v1-rozwojowa (TRENING.md sekcja 7). Potem eksperymenty 6.5 w podanej kolejności, każdy jedna zmiana, przyjęcie według PLAN.md 1.4. STOP po karcie, osobny STOP po eksperymentach.

H. Zamrożenie: tag model-v1 z konfiguracjami, wagami (state_dict), skalerem, regułą progu i kalibracją; skrót danych; ładowanie weights_only=True; eksport ONNX, jeśli się uda. STOP.

I. Tryb cichy: skrypt ml/ghml/silent.py, który czyta nowe dane (od 10.10.2026) z lokalnej kopii, liczy wyniki finalistów i B3-ULS z prawdziwym known_at, zapisuje alarmy i klasy (bez wysyłania czegokolwiek) i raportuje co 25 nowych epizodów według PLAN.md 3.3. STOP.

RAPORT (po każdym etapie, po polsku, bez danych osoby)
- Co zrobiono i gdzie leży wynik (ścieżki).
- Najważniejsze liczby w tabeli, zawsze z przedziałami niepewności i rozrzutem ziaren, gdy dotyczy.
- Co przeczy planowi albo oczekiwaniom i jak to interpretujesz.
- Decyzje, których potrzebujesz ode mnie (lista, z Twoją rekomendacją).
- Stan testów (ile przechodzi) i commity (skróty, czy wypchnięte).

CZEGO NIE ROBISZ
- Nie zmieniasz definicji epizodu, miary głównej, budżetów ani marginesu bez mojej zgody.
- Nie oceniasz na miesiącu, na którym cokolwiek stroiłeś.
- Nie wyciągasz wniosków o osobach bez pętli ani o innych osobach: wyniki dotyczą osoba-testowa-1.
- Nie używasz modeli z licencją niekomercyjną (Gluformer, GlucoFM) poza oznaczonym porównaniem badawczym.
- Nie wysyłasz żadnych alarmów ani powiadomień do nikogo.
```

---

## Uwagi dla właściciela

- Jeśli agent nie potrafi uruchamiać Pythona lokalnie albo nie ma dostępu do `ml/data/`, nie nadaje się do tego zadania; wtedy wykonuj etapy w Claude Code, a innego agenta używaj tylko do przeglądu wyników (wklejając raporty bez danych).
- Każdy raport agenta można wkleić do recenzji drugiemu modelowi. Pytanie kontrolne: „Czy ten wynik mógł powstać przez przeciek z przyszłości, próg ustawiony na miesiącu oceny albo porównanie przy różnym koszcie alarmów?”
- Kolejność etapów i punkty STOP są celowe: zapobiegają zajrzeniu do danych potwierdzenia i przyjęciu wyników z jednego ziarna.
