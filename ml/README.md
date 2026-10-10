# ml/: eksperyment z modelem ostrzegającym o niskim

Plan i zasady: [PLAN.md](PLAN.md). Tło: [research/ml-podpowiedzi.md](../research/ml-podpowiedzi.md). Dane osób są tylko w `ml/data/` (w `.gitignore`) i nigdy nie trafiają do gita.

## Środowisko

Python 3.11, środowisko wirtualne w `ml/.venv` (poza gitem):

```sh
cd ml
python3.11 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m pytest
```

Notatniki tylko bez wyników komórek: przed pierwszym commitem notatnika `nbstripout --install`.

## Etap 0: eksport i inwentaryzacja

1. **Kopia bazy.** Nocna kopia (`mongodump`) bazy `ns_<subdomena>` odtworzona do lokalnego Mongo w Dockerze, nigdy działająca instancja (PLAN 2.1). Bazę najlepiej odtworzyć od razu pod pseudonimem (`mongorestore --nsFrom='ns_$s$.$c$' --nsTo='<osoba>.$c$'`).
2. **Plik źródła** `ml/data/_lokalne/<osoba>.env` (prawa 600), wypełniany ręcznie:
   ```
   GHML_SOURCE_DB=ns_<subdomena>
   GHML_FORBIDDEN_TERMS=imię,inne słowa,których nie może być w wynikach   # opcjonalnie
   ```
   Eksport i raport sprawdzają, że tych słów nie ma w wynikach. Bez tego pliku eksport się nie uruchomi.
3. **Eksport** do surowego JSONL z pseudonimizacją i manifestem:
   ```sh
   .venv/bin/python -m ghml.export --osoba osoba-testowa-1 --opis-zrodla "snapshot restic <id>" --archiwum data/osoba-testowa-1/zrodlo/mongo.archive
   ```
4. **Inwentaryzacja** (PLAN 2.2) do `ml/data/<osoba>/inventory.md` z wykresami PNG obok i `inventory.json` dla kolejnych etapów:
   ```sh
   .venv/bin/python -m ghml.inventory --osoba osoba-testowa-1 [--wojewodztwo mazowieckie]
   ```

## Etap 1: zbiór danych

```sh
.venv/bin/python -m ghml.build --osoba osoba-testowa-1
```

Buduje `ml/data/<osoba>/dataset-v2.parquet` (siatka 5 min okresu rozwojowego: cechy, etykiety na 30 i 60 min, znaczniki,
fałd) i opis `dataset-v2.json` ze skrótem sha256. Od 10.10.2026 okres rozwojowy kończy się 9.10.2026 (PLAN 7, zmiana podziału);
v1 kończył się w kwietniu 2026. `known_at` liczy się według `ml/data/<osoba>/known_at.json` (przedziały importu
i 95. percentyl opóźnienia po imporcie, zamrażane przy pierwszym przebiegu). Danych potwierdzenia (od 10.10.2026, prospektywnie) nie buduje (PLAN 1.1).

Testy z PLAN 9: 1 i 2 w `tests/test_no_future.py`, 3 w `tests/test_golden.py`, 4 w `tests/test_normalize_stage1.py`,
5 w `tests/test_labels*.py`, 6 w `tests/test_alerts_sim.py`. Wzorce testu 3 odświeża `tests/golden/generate.sh`
(node ≥ 23.6 i `npm ci` w `backend/`): oryginalne `evaluateRule` i `evaluateAlerts` z backendu oraz `ar2.js` i `bgnow.js`
z Nightscouta 15.0.8; po zmianie `alerts.ts` trzeba je odświeżyć.

## Etap 2: tor 1 i karta przewagi v0

```sh
.venv/bin/python -m ghml.track1 --osoba osoba-testowa-1
```

Liczy na okresie rozwojowym (surowe dokumenty obcięte do 9.10.2026, zanim cokolwiek się policzy):
- punkty odniesienia z PLAN 4;
- regresję logistyczną, LightGBM, alarm z prognozy, TCN z insuliną i posiłkami i odtworzony TCN v2 właściciela, na 10 fałdach;
- regułę progu (2.6) i ocenę łączną z fałdów z analizami czułości 8a i 8b;
- krzywe kompromisu z przedziałami przy tych samych budżetach (`ghml/curves.py`);
- ocenę według definicji właściciela (`ghml/owner_eval.py`) i porównanie sposobów ustawiania progu (`ghml/thresholds.py`);
- ryzyko nocy (3.4). Wynik w `ml/data/<osoba>/`: `karta-v0.md` z wykresami, `wyniki-v0.json`,
losowe przypadki 8a do przeglądu w `przeglad-8a/` i przebieg w MLflow (`ml/mlruns/`, eksperyment `tor1-karta-v0`).
Sieci uczą się w osobnym procesie (`ghml/models/tcn_run.py`), bo torch i LightGBM nie mogą działać w jednym procesie.
Uczenie odbywa się na GPU Maca (MPS), a zmienna `GHML_URZADZENIE=cpu` wybiera procesor, który da inne liczby. Wynik zapisuje się
w `ml/data/<osoba>/cache/`; zmiana zbioru, wejścia, sieci albo urządzenia liczy go od nowa. Testy kodu etapu 2: `tests/test_stage2.py`; sekwencje TCN w testach 1 i 2 (`tests/test_no_future.py`).

## Układ

`ghml/export.py` eksport i pseudonimizacja, `ghml/inventory.py` raport etapu 0, `ghml/normalize.py` czyszczenie i `known_at`,
`ghml/asof.py` wartości w chwili t, `ghml/labels.py` epizody, interwencje i etykiety, `ghml/features.py` cechy,
`ghml/splits.py` podział, `ghml/baselines.py` B0-rodzina i AR2, `ghml/alerts_sim.py` klasy alarmów, `ghml/build.py` zbiór v1,
`ghml/school_calendar.py` wakacje i ferie, `ghml/evaluate.py` ocena polityk na fałdach, `ghml/models/` modele toru 1 i TCN,
`ghml/track1.py` tor 1, `ghml/curves.py` krzywe z przedziałami, `ghml/night.py` ryzyko nocy, `ghml/report.py` karta v0,
`config/` konfiguracje osób, `tests/` testy.
