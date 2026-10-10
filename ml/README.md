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

## Układ

`ghml/export.py` eksport i pseudonimizacja, `ghml/normalize.py` czas zdarzenia, `known_at` i odczyty CGM (w etapie 0 tylko to),
`ghml/labels.py` epizody niskich, `ghml/inventory.py` raport, `ghml/school_calendar.py` wakacje i ferie, `tests/` testy.
