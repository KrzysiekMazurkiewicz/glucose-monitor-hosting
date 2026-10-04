# Wdrożenie kodu wydania na staging z gita (QNAP)

Procedura wdrożenia samego kodu (obrazy `api` i `orchestrator`, migracje, front) na działający staging. Nie zmienia domeny: cutover jest osobno w `../CUTOVER-KROK-PO-KROKU.md` i dopiero po tym wdrożeniu. Format jest celowo prosty (bez tabel, komendy w krótkich liniach), żeby przeżył kopiowanie z terminala i czatu.

Wszystkie skrypty leżą w tym katalogu i biegną z komputera z klonem repo przez `ssh ... sh -s < plik` (nic nie kopiujesz ręcznie na QNAP-a). Skrypty nie czytają ani nie wypisują plików `.env*`.

## Kiedy wolno zacząć

1. Backend napisał „GOTOWE DO WDROŻENIA" i podał sha oraz wynik testów (pełny zestaw na QNAP-ie na tym kodzie). Dokumenty mogą dojść później, kod się nie zmienia. Sprawdzenie: `git diff --stat SHA_TESTOWANY..HEAD -- backend/src backend/migrations app/src` ma być puste.
2. Krzysztof napisał „jedź".
3. Na QNAP-ie pracuje jedna osoba naraz, a Backend nie ma otwartego połączenia ssh.

Czego nie robisz nigdy w tym wdrożeniu: nie czytasz i nie zmieniasz `.env.staging` ani `.env.testmode`, nie ruszasz kontenerów `ns-*` ani instancji rodziny, nie restartujesz postgres, mongo, redis, traefik, web ani docker-guard, nie zmieniasz żadnej zmiennej domeny.

## Co się zmieni po wdrożeniu

- Domyślna marka w kodzie to GlucareHub: maile, alarmy, Telegram, User-Agent, nazwy produktów w Stripe. Reply-To maili systemowych to `support@glucarehub.com`. Pole `type` w błędach problem+json wskazuje `https://glucarehub.com/problems/`. Nadawcą jest `MAIL_FROM` z env, a gdy go nie ma, `noreply@send.glucarehub.com`.
- Adresy nowych instancji się nie zmieniają (`BASE_DOMAIN` i `INSTANCE_HOST_SUFFIX` z env), aż do cutoveru.
- Migracje 028 i 029 (kolumny i częściowe indeksy na instancjach, wszystkie wartości NULL, bez zmiany istniejących wierszy) oraz 030 (15 funkcji `screen_*` w planach i w uprawnieniach subskrypcji). Starsze obrazy z nimi działają, więc rollback nie wymaga ruszania bazy (wniosek z SQL, nie z testu starego obrazu).
- Plany i cennik: ekrany menu konta wynikają z funkcji planu, a anulowanie odnowienia nie zabiera zachowanych funkcji przed końcem opłaconego okresu.
- Backup: nowy kod w obrazach (`restore:instances` i status gotowości w API). Samo wdrożenie obrazów nie zmienia działania kontenera kopii zapasowych. Jego wymiana to osobny krok 8 (opis kopii: `../../ops/backup/RUNBOOK-ODTWARZANIE.md`) i wymaga zgody Krzysztofa.
- Front (krok 7) pokazuje markę, menu z planu i kartę „Gotowość odtworzenia". Bez wdrożenia frontu w tym samym oknie publiczny cennik pokazałby 15 dodatkowych punktów przy planach, bo stary front listuje wszystkie funkcje.
- Bez zmian: kontenery `ns-*`, pliki `traefik/dynamic`, bazy Nightscoutów, docker-guard (jego kod się nie zmienił), kontener `web`, pliki env.

## Przygotowanie (komputer z klonem repo)

```
git fetch origin
git switch --detach origin/claude/release-candidate
Q=krzymaz@192.168.68.140
R=backend/deploy/release
SHA=$(git rev-parse --short=7 HEAD)
echo "wdrażam $SHA"
```

## Kroki

**1. Stan przed (tylko odczyt).** Zapisuje stan do `/share/Container/glucohost-test/deploy-state` i wypisuje go. Porównasz z nim wynik kroku 6.

```
ssh $Q sh -s < $R/01-stan-przed.sh
```

**2. Kopia bazy i tagi rollback.** Uruchom tuż przed wdrożeniem (kopia musi być świeża). Skrypt przerywa, gdy obraz działającego kontenera nie zgadza się z tagiem, i nigdy nie taguje na ślepo.

```
ssh $Q sh -s < $R/02-kopia-i-tagi-rollback.sh
```

Oczekiwane: plik `backups/glucohost-….sql.gz` o sensownym rozmiarze, `gzip -t: OK`, tagi `rollback-RRRRMMDD`.

**3. Obrazy z gita.** Wgraj kopię commita (z weryfikacją SHA-256 każdego pliku) i zbuduj obrazy. Budowa trwa kilka minut. Jeśli Backend zbudował już obrazy `cand-$SHA` z tego samego commita, ten krok można pominąć (sprawdź: `ssh $Q "/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker images | grep cand-$SHA"`).

```
QNAP=$Q $R/00-wgraj-kopie.sh
ssh -o ServerAliveInterval=30 $Q \
  "SHA=$SHA COPY=/share/Container/glucohost-test/release-$SHA/backend sh -s" \
  < $R/03-budowa-obrazow.sh
```

**4. Próba migracji na kopii prawdziwej bazy.** Odtwarza ostatni zrzut w jednorazowym Postgresie `ghtest-mig-pg` i uruchamia na nim migracje z nowego obrazu. Dane nie opuszczają QNAP-a, a działający stos nie jest ruszany.

```
ssh $Q "SHA=$SHA sh -s" < $R/04-proba-migracji.sh
```

Oczekiwane: `applied:` z migracjami 028, 029 i 030, liczby instancji i subskrypcji przed i po takie same, oba indeksy hosta istnieją, `canonical_host` ma 0 wierszy, a powtórka daje `applied: []`. Jeśli cokolwiek się nie zgadza, **nie wdrażaj** i pokaż surowy wynik.

**5. Wdrożenie.** Skrypt najpierw symuluje (`--dry-run`) i przerywa, gdy compose widzi dryf konfiguracji. Potem przestawia tagi i odtwarza tylko `api` i `orchestrator`. API jest niedostępne przez kilkadziesiąt sekund.

```
ssh -o ServerAliveInterval=30 $Q "SHA=$SHA sh -s" < $R/05-wdrozenie.sh
```

**6. Weryfikacja.**

```
ssh $Q sh -s < $R/06-weryfikacja.sh
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.68.140:8088/healthz
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.68.140:8088/readyz
```

Kryteria „dobrze": `api` i `orchestrator` w stanie `healthy`, `/healthz` i `/readyz` zwracają 200 (także przez port 8088, co potwierdza, że nginx widzi nowy kontener API), w logach brak wpisów `error` i `fatal` oraz błędów migracji, migracje 028, 029 i 030 są w `schema_migrations`, indeksy `instances_canonical_host_uq` i `instances_legacy_host_uq` istnieją, liczba i stan `ns-*` bez zmian (także start i liczba restartów), sumy plików `traefik/dynamic` identyczne, a różnice w liście kontenerów dotyczą tylko `api` i `orchestrator`. Jeśli adres IP `api` zmienił się, a przez port 8088 jest 502, nginx trzyma stary adres: nie restartuj `web` na własną rękę, zgłoś to.

**7. Front.** Buduje lokalnie (Node 24+) i wgrywa do istniejącego katalogu `web/` z kopią `web.bak-front-<znacznik>`, bez restartu nginx.

```
QNAP=$Q $R/07-front.sh staging
```

Odśwież `http://192.168.68.140:8088/` z wyczyszczonym cache: tytuł karty to GlucareHub.

**8. Kontener kopii zapasowych.** Wymienia kontener `glucohost-backup` na wersję z kandydata: kopia obejmuje cały katalog stosu, manifest dostaje status elementów (`components`), a panel pokaże kartę „Gotowość odtworzenia". Rób to po krokach 1 do 7 i dopiero za zgodą Krzysztofa, bo to kontener, który robi kopie. Kopia commita z kroku 3 wystarcza (zmienna `COPY`).

```
ssh -o ServerAliveInterval=30 $Q \
  "SHA=$SHA COPY=/share/Container/glucohost-test/release-$SHA/backend sh -s" \
  < $R/08-kopie-zapasowe.sh
```

Przed zmianą skrypt sprawdza, że kontener jest zdrowy i nie robi właśnie kopii, że `docker-compose.yml` na QNAP-ie jest taki sam jak w repo, że `Dockerfile` różni się najwyżej komentarzami, że jest miejsce na dysku kopii i że `compose --dry-run` nie widzi dryfu. Gdy cokolwiek się nie zgadza, kończy się komunikatem STOP i niczego nie zmienia. Potem zapisuje kopię konfiguracji (`backup-ctl.bak-...`, bez `.env` i `secrets/`) oraz tag poprzedniego obrazu (`glucohost-backup:prev-...`), podmienia skrypty z repo, buduje obraz, sprawdza go w jednorazowym kontenerze bez sieci (`bash -n`, `restic`, `jq`), odtwarza tylko kontener `glucohost-backup` i zleca jedną kopię tym samym mechanizmem co przycisk w panelu. Nie rusza `.env`, `secrets/`, `state/`, `work/`, `private/`, `logs/`, `docker-compose.yml` ani innych kontenerów.

Oczekiwane: `healthy`, kopia ze statusem `ok` i nowym `snapshot`, w manifeście elementy `postgres`, `mongo`, `config` i `local_disk`. Pierwsza kopia nowej wersji jest większa i dłuższa niż dotychczasowe (dochodzi cały katalog stosu), skrypt wypisuje rozmiar przed i po. Kody wyjścia: 0 dobrze, 1 STOP (nic nie zostało zmienione), 2 po wdrożeniu coś nie działa (rozważ cofnięcie), 3 kopia nie skończyła się w limicie czasu (sprawdź później: `MODE=verify`).

Dwa stany są po tym kroku normalne i nie są błędem wdrożenia: `google_drive` jako `disabled` (brak `secrets/rclone.conf`) i `restore_test` jako `never_run` (test odtworzenia startuje w niedzielę o 5:30). Panel pokaże wtedy „niegotowe" z tych dwóch powodów. Natomiast `config` jako `error` z tekstem „w .env brakuje: ..." to prawdziwa luka: w `.env` brakuje klucza (np. `ENCRYPTION_KEY`), a kopia bez niego nie wystarczy do odtworzenia. Skrypt wypisuje wtedy tylko nazwy brakujących kluczy, nigdy wartości.

Sam odczyt stanu, bez zmian (z `RUN_NOW=1` zleca przy okazji kopię):

```
ssh $Q "MODE=verify sh -s" < $R/08-kopie-zapasowe.sh
```

## Test dymny po wdrożeniu (ręcznie, ok. 10 minut)

Wykonuje QA albo wykonawca po kroku 7, w przeglądarce na `http://192.168.68.140:8088/`.

1. Strona główna i cennik: marka GlucareHub, plany z cenami i funkcjami takimi, jak w panelu admina (bez dodatkowych punktów, które pokazywał stary front po migracji 030).
2. Konto testowe na planie darmowym: menu konta pokazuje tylko ekrany z planu, a niewykupione ekrany mają zachętę do zmiany planu.
3. Panel admina, zakładka Kopie zapasowe: widoczna karta „Gotowość odtworzenia". Stan „niegotowe" jest oczekiwany do czasu kroku 8, a po nim nadal, dopóki nie ma kopii zewnętrznej (`rclone.conf`) i pierwszego testu odtworzenia.
4. Nowa instancja (konto testowe, plan darmowy): powstaje, adres `nazwa-gh.xyz-365.com` odpowiada (200 albo 401 na `/api/v1/status`), mail „instancja gotowa" ma markę GlucareHub.
5. Istniejące instancje (`ns-antekk`, `ns-m2lmajaloop`, `ns-patrycja`, `ns-test111`) nadal działają pod dotychczasowymi adresami.

## Cofnięcie

Gdy cokolwiek z kroku 6 nie jest w porządku: zatrzymaj się, zbierz surowe logi i wróć na obrazy rollback. Bazy nie ruszaj ręcznie.

```
ssh -o ServerAliveInterval=30 $Q sh -s < $R/09-rollback.sh
```

Front cofasz kopią z kroku 7 (zastąp `ZNACZNIK` znacznikiem z nazwy kopii):

```
ssh $Q 'cd /share/Container/glucohost-staging/backend/deploy/staging \
  && cp -a web.bak-front-ZNACZNIK/. web/'
```

Kontener kopii zapasowych (krok 8) cofasz osobno. Wraca poprzedni obraz i poprzednie skrypty z kopii konfiguracji, a kopie zrobione przez nową wersję zostają w repozytorium restic (są poprawne).

```
ssh -o ServerAliveInterval=30 $Q "MODE=rollback sh -s" < $R/08-kopie-zapasowe.sh
```

## Znane ograniczenia

- `APP_COMMIT` i `APP_BUILT_AT` w `.env.staging` nie są aktualizowane (nie ruszamy env), więc `/v1/version` pokaże starą wartość.
- Menu konta ukrywa ekrany niewykupione w planie tylko w interfejsie. API ich nie blokuje (decyzja do podjęcia osobno).
- Limity globalne w panelu (`buildsPerDay`, `apkFiles`, `fileDays` i inne) działają wstecz na wszystkich, także na kupujących. To luka względem zasady „nie zabieramy do końca umowy", do zrobienia w kolejnym kroku.
- Zachowane funkcje znikają na stałe po braku płatności, także po spóźnionej płatności.
- `restore:instances` było testowane tylko na atrapach (nie z prawdziwym Mongo i docker-guardem). Pierwsze użycie zawsze od podglądu.
