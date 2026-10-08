# Wdrożenie kodu wydania na staging z gita (QNAP)

Procedura wdrożenia samego kodu (obrazy `api` i `orchestrator`, migracje, front) na działający staging. Nie zmienia domeny: cutover jest osobno w `../CUTOVER-KROK-PO-KROKU.md` i dopiero po tym wdrożeniu. Format jest celowo prosty (bez tabel, komendy w krótkich liniach), żeby przeżył kopiowanie z terminala i czatu.

Wszystkie skrypty leżą w tym katalogu i biegną z komputera z klonem repo przez `ssh ... sh -s < plik` (nic nie kopiujesz ręcznie na QNAP-a). Skrypty nie czytają ani nie wypisują plików `.env*`.

## Kiedy wolno zacząć

1. Backend napisał „GOTOWE DO WDROŻENIA" i podał sha oraz wynik testów (pełny zestaw na QNAP-ie na tym kodzie). Dokumenty mogą dojść później, kod się nie zmienia. Sprawdzenie: `git diff --stat SHA_TESTOWANY..HEAD -- backend/src backend/migrations app/src` ma być puste.
2. Krzysztof napisał „jedź".
3. Na QNAP-ie pracuje jedna osoba naraz, a Backend nie ma otwartego połączenia ssh.
4. Ktoś mógł wdrożyć na staging w międzyczasie (tak było 4.10.2026: kod PR #91 poszedł o 22:12, a obrazy `cutover-<sha>`, katalogi `backend.bak-*` i `backups-predeploy/` zostały po tym wdrożeniu). Dlatego krok 1 zawsze zapisuje stan na nowo, a krok 5 przerywa, gdy tag rollback nie wskazuje obrazów działających teraz.

Czego nie robisz nigdy w tym wdrożeniu: nie czytasz i nie zmieniasz `.env.staging` ani `.env.testmode`, nie ruszasz kontenerów `ns-*` ani instancji rodziny, nie restartujesz postgres, mongo, redis, traefik, web ani docker-guard, nie zmieniasz żadnej zmiennej domeny. Jedyny wyjątek to łagodne `nginx -s reload` w kontenerze `web` (kontener nie jest restartowany), które skrypt 05 robi sam, gdy nginx po odtworzeniu `api` trzyma stary adres.

Traefik jako jedyne proxy (`../TRAEFIK-ONLY-QNAP.md`, przełączenie osobnym oknem): gdy obok `docker-compose.yml` stosu leży plik `traefik-only.enabled`, skrypty 01, 05 i 09 same dokładają do polecenia compose nakładkę `docker-compose.traefik-only.yml` (`api` i Traefik instancji stoją wtedy też w sieci `proxy-edge` osobnego projektu proxy, który te skrypty pomijają) i wypisują `compose: + docker-compose.traefik-only.yml`. Bez tego pliku polecenia są dokładnie takie jak dotąd.

## Co się zmieni po wdrożeniu

- Domyślna marka w kodzie to GlucareHub: maile, alarmy, Telegram, User-Agent, nazwy produktów w Stripe. Reply-To maili systemowych to `support@glucarehub.com`. Pole `type` w błędach problem+json wskazuje `https://glucarehub.com/problems/`. Nadawcą jest `MAIL_FROM` z env, a gdy go nie ma, `noreply@send.glucarehub.com`.
- Adresy nowych instancji się nie zmieniają (`BASE_DOMAIN` i `INSTANCE_HOST_SUFFIX` z env), aż do cutoveru.
- Migracje 028 i 029 (kolumny i częściowe indeksy na instancjach, wszystkie wartości NULL, bez zmiany istniejących wierszy; mogą już być zastosowane przez wcześniejsze wdrożenie kodu PR #91) oraz 030 (15 funkcji `screen_*` w planach i w uprawnieniach subskrypcji, wszystkie plany zachowują wszystkie ekrany). Starsze obrazy z nimi działają, więc rollback nie wymaga ruszania bazy (wniosek z SQL, nie z testu starego obrazu).
- Plany i cennik: ekrany menu konta wynikają z funkcji planu, a anulowanie odnowienia nie zabiera zachowanych funkcji przed końcem opłaconego okresu.
- Backup: nowy kod w obrazach (`restore:instances` i status gotowości w API). Samo wdrożenie obrazów nie zmienia działania kontenera kopii zapasowych. Jego wymiana to osobny krok 8 (opis kopii: `../../ops/backup/RUNBOOK-ODTWARZANIE.md`) i wymaga zgody Krzysztofa.
- Front (krok 7) pokazuje markę, menu z planu i kartę „Gotowość odtworzenia". Bez wdrożenia frontu w tym samym oknie publiczny cennik pokazałby 15 dodatkowych punktów przy planach, bo stary front listuje wszystkie funkcje.
- Bez zmian: kontenery `ns-*`, pliki `traefik/dynamic`, bazy Nightscoutów, docker-guard (jego kod się nie zmienił), kontener `web`, pliki env.

## Zawartość wydania z 4.10.2026 (gałąź `claude/release-candidate`)

W środku: `main` do #90 (marka GlucareHub), #91 (kod domeny z poprawkami przeglądu), #72, #83 i #87, marka (`claude/brand-glucarehub`), plany i cennik z panelu admina z zachowaniem funkcji do końca opłaconego okresu (`claude/plans-admin`), kopia całego środowiska i karta „Gotowość odtworzenia" (`claude/backup-dr`, `claude/backup-dr-ui`), a do tego #85, #84, #76 i #81.

Poza wydaniem: #82 (dwa testy skryptowe czerwone, zmienia generowanie konfiguracji nginx) oraz `fix-red-tests` (tylko na życzenie).

## Przygotowanie (komputer z klonem repo)

```
git fetch origin
git switch --detach origin/main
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

Oczekiwane: plik `backups/glucohost-….sql.gz` o sensownym rozmiarze, `gzip -t: OK`, tagi `rollback-RRRRMMDD` (z dopiskiem godziny, gdy taki tag już istnieje; stary tag zostaje, nic nie jest nadpisywane).

**3. Obrazy z gita.** Wgraj kopię commita (z weryfikacją SHA-256 każdego pliku) i zbuduj obrazy. Budowa trwa kilka minut. Jeśli Backend zbudował już obrazy `cand-$SHA` z tego samego commita, ten krok można pominąć (sprawdź: `ssh $Q "/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker images | grep cand-$SHA"`).

```
QNAP=$Q $R/00-wgraj-kopie.sh $SHA
ssh -o ServerAliveInterval=30 $Q \
  "SHA=$SHA COPY=/share/Container/glucohost-test/release-$SHA/backend sh -s" \
  < $R/03-budowa-obrazow.sh
```

**4. Próba migracji na kopii prawdziwej bazy.** Odtwarza ostatni zrzut w jednorazowym Postgresie `ghtest-mig-pg` i uruchamia na nim migracje z nowego obrazu. Dane nie opuszczają QNAP-a, a działający stos nie jest ruszany.

```
ssh $Q "SHA=$SHA sh -s" < $R/04-proba-migracji.sh
```

Oczekiwane: `applied:` z migracjami 028, 029 i 030, liczby instancji i subskrypcji przed i po takie same, oba indeksy hosta istnieją, `canonical_host` ma 0 wierszy, a powtórka daje `applied: []`. Jeśli cokolwiek się nie zgadza, **nie wdrażaj** i pokaż surowy wynik.

**5. Wdrożenie.** Skrypt najpierw symuluje (`--dry-run`) i przerywa, gdy compose widzi dryf konfiguracji. Przed zmianą sprawdza też, że tag rollback wskazuje obrazy, na których kontenery działają teraz (inaczej STOP: uruchom 02 ponownie). Potem sprawdza na sucho, czy nowe obrazy wystartują: kod nowego obrazu ocenia reguły startu (`production-config`) na env działających kontenerów `api` i `orchestrator` (`docker exec … env | docker run --rm -i --network none … dist/scripts/check-production-config.js`), bez sieci, wypisując tylko nazwy zmiennych. Gdy któryś odmówiłby startu, STOP przed zmianą tagów: działają stare obrazy, bez przerwy. Dopiero potem przestawia tagi i odtwarza tylko `api` i `orchestrator`. API jest niedostępne przez kilkadziesiąt sekund. Na końcu sprawdza, czy nginx z kontenera `web` widzi `api`: compose odtwarza oba kontenery równolegle i ich adresy w sieci mogą się zamienić, a nginx trzyma adres z chwili startu (bez tego `/v1/` zwraca 502). Gdy nie widzi, robi łagodne `nginx -s reload` (kontener `web` nie jest restartowany).

```
ssh -o ServerAliveInterval=30 $Q "SHA=$SHA sh -s" < $R/05-wdrozenie.sh
```

Gdy 05 kończy się `STOP: compose widzi dryf konfiguracji` tylko dla `orchestrator` (6.10.2026 zdarzyło się to dwa razy po jednorazowych `compose run orchestrator`, przyczyna jeszcze nieustalona – obserwacja trwa): najpierw porównaj, czy kontener ma te same zmienne, obraz, sieci i montowania co konfiguracja (różnice tylko w nazwach kluczy, bez wartości), a jeśli tak – odtwórz `orchestrator` na **tym samym** obrazie i uruchom 05 jeszcze raz:

```
ssh $Q 'cd /share/Container/glucohost-staging/backend/deploy/staging && <$DC jak w 05> up -d --no-deps orchestrator'
```

Nie rób tego, gdy różni się cokolwiek, czego nie umiesz wyjaśnić (np. zmieniony `.env` bez Twojej wiedzy).

**6. Weryfikacja.**

```
ssh $Q sh -s < $R/06-weryfikacja.sh
curl -s http://192.168.68.140:8089/healthz
curl -s http://192.168.68.140:8089/readyz
```

Front stosu staging to port 8089. Port 8088 na tym QNAP-ie to osobny kontener `glucohost-preview` (inna aplikacja, jej strona zwraca 200 na każdej ścieżce), więc nic nie dowodzi o stagingu.

Kryteria „dobrze": `api` i `orchestrator` w stanie `healthy`, `/healthz` i `/readyz` zwracają 200 wewnątrz kontenera API i przez nginx (skrypt sprawdza `wget` z kontenera `web`, wynik to JSON `{"ok":true...}`, a nie błąd 502), w logach brak wpisów `error` i `fatal` oraz błędów migracji, migracje 028, 029 i 030 są w `schema_migrations`, indeksy `instances_canonical_host_uq` i `instances_legacy_host_uq` istnieją, liczba i stan `ns-*` bez zmian (także start i liczba restartów), sumy plików `traefik/dynamic` identyczne, a różnice w liście kontenerów dotyczą tylko `api` i `orchestrator` (po kroku 8 także `glucohost-backup`). Adres IP `api` może się zmienić: to normalne, o ile sekcja „nginx -> api” pokazuje JSON. Jeśli pokazuje 502, uruchom `docker exec glucohost-staging-web-1 nginx -s reload` (nie restartuj kontenera `web`).

**7. Front.** Buduje lokalnie (Node 24+) i wgrywa do istniejącego katalogu `web/` z kopią `web.bak-front-<znacznik>`, bez restartu nginx. Na końcu sprawdza SHA-256 KAŻDEGO pliku nowej budowy przez HTTP (nie tylko `index.html`) i kończy się błędem, gdy któryś plik jest niezgodny albo zwraca 404. Przestarzałe pliki z `assets/` kasuje dopiero po 3 dniach (zmienna `KEEP_DAYS`): karta przeglądarki otwarta przed wdrożeniem dociąga paczki starego frontu po ich nazwach, więc natychmiastowe skasowanie dawało jej 404.

```
QNAP=$Q $R/07-front.sh cutover
```

Odśwież `http://192.168.68.140:8089/` z wyczyszczonym cache: tytuł karty to GlucareHub.

**8. Kontener kopii zapasowych.** Wymienia kontener `glucohost-backup` na wersję z kandydata: kopia obejmuje cały katalog stosu, manifest dostaje status elementów (`components`), a panel pokaże kartę „Gotowość odtworzenia". Rób to po krokach 1 do 7 i dopiero za zgodą Krzysztofa, bo to kontener, który robi kopie. Kopia commita z kroku 3 wystarcza (zmienna `COPY`).

```
ssh -o ServerAliveInterval=30 $Q \
  "SHA=$SHA COPY=/share/Container/glucohost-test/release-$SHA/backend sh -s" \
  < $R/08-kopie-zapasowe.sh
```

Przed zmianą skrypt sprawdza, że kontener jest zdrowy i nie robi właśnie kopii, że `docker-compose.yml` na QNAP-ie jest taki sam jak w repo, że `Dockerfile` różni się najwyżej komentarzami, że jest miejsce na dysku kopii i że `compose --dry-run` nie widzi dryfu. Gdy cokolwiek się nie zgadza, kończy się komunikatem STOP i niczego nie zmienia. Potem zapisuje kopię konfiguracji (`backup-ctl.bak-...`, bez `.env` i `secrets/`) oraz tag poprzedniego obrazu (`glucohost-backup:prev-...`), podmienia skrypty z repo, buduje obraz, sprawdza go w jednorazowym kontenerze bez sieci (`bash -n`, `restic`, `jq`), odtwarza tylko kontener `glucohost-backup` i zleca jedną kopię tym samym mechanizmem co przycisk w panelu. Nie rusza `.env`, `secrets/`, `state/`, `work/`, `private/`, `logs/`, `docker-compose.yml` ani innych kontenerów.

Oczekiwane: `healthy`, kopia ze statusem `ok` i nowym `snapshot`, w manifeście elementy `postgres`, `mongo`, `config` i `local_disk`. Pierwsza kopia nowej wersji jest większa i dłuższa niż dotychczasowe (dochodzi cały katalog stosu), skrypt wypisuje rozmiar przed i po. Kody wyjścia: 0 dobrze, 1 STOP (nic nie zostało zmienione), 2 po wdrożeniu coś nie działa (rozważ cofnięcie), 3 kopia nie skończyła się w limicie czasu (sprawdź później: `MODE=verify`).

Dwa stany są po tym kroku normalne i nie są błędem wdrożenia: `offsite` jako `disabled` (brak `secrets/rclone.conf`; kopia poza urządzeniem dawniej nazywała się `google_drive`, API czyta obie nazwy) i `restore_test` jako `never_run` (do pierwszego testu odtworzenia z kopii poza urządzeniem; niedzielne 5:30 to tylko kontrola integralności). Panel pokaże wtedy „niegotowe" z tych dwóch powodów. Kolejność dla kopii poza urządzeniem: najpierw ten krok (kontener), dopiero potem `rclone.conf`, bo tryb deploy zleca ręczną kopię, a z `rclone.conf` byłaby to pierwsza wysyłka na Drive (kod wyjścia 3 po 15 min znaczy tylko „jeszcze trwa"). Natomiast `config` jako `error` z tekstem „w .env brakuje: ..." to prawdziwa luka: w `.env` brakuje klucza (np. `ENCRYPTION_KEY`), a kopia bez niego nie wystarczy do odtworzenia. Skrypt wypisuje wtedy tylko nazwy brakujących kluczy, nigdy wartości.

Sam odczyt stanu, bez zmian (z `RUN_NOW=1` zleca przy okazji kopię):

```
ssh $Q "MODE=verify sh -s" < $R/08-kopie-zapasowe.sh
```

**10. Kontener drilla (`glucohost-drill`).** Osobny kontener, który raz na kilka dni odtwarza ostatnią kopię Z DRIVE (nie z dysku) do pamięci tmpfs i sprawdza ją: Postgres, jedną losową instancję Nightscout (10 ostatnich wpisów) i odszyfrowanie próbek sekretów kluczem z odtworzonej konfiguracji. Wynik trafia do manifestu kopii, a panel pokazuje „Gotowe do odtworzenia" dopiero po udanym drillu z Drive. Rób to po kroku 8, gdy kopia już jest na Drive (`secrets/rclone.conf`), za zgodą Krzysztofa i poza godzinami 00:50-01:30. Krok nie rusza kontenera kopii, jego plików ani `secrets/`: kontener dostaje tylko do odczytu `restic.drill.pass` (wymagany, wpisany ręcznie z menedżera haseł; kontener nigdy nie dostaje `restic.pass`, a bez `restic.drill.pass` krok kończy się STOP), `rclone.conf` i opcjonalnie adres pingu (`hc.drill.url`, a gdy go brak, starsza nazwa `healthchecks.restore.url`), a skrypt sprawdza jedynie, że pliki istnieją i nie są puste.

```
ssh -o ServerAliveInterval=30 $Q \
  "SHA=$SHA COPY=/share/Container/glucohost-test/release-$SHA/backend sh -s" \
  < $R/10-drill.sh
ssh -o ServerAliveInterval=30 $Q "MODE=run sh -s" < $R/10-drill.sh
ssh $Q "MODE=verify sh -s" < $R/10-drill.sh
ssh $Q "MODE=rollback sh -s" < $R/10-drill.sh
```

Pierwsze polecenie buduje obraz (ok. 1,1 GB, wymaga ok. 3 GB wolnego miejsca dla dockera i 2,5 GB wolnej pamięci), uruchamia kontener i sprawdza piaskownicę (tmpfs, brak dysku kopii i `docker.sock`). `MODE=run` robi pierwszy drill od razu i czeka na wynik w manifeście (do ok. 60 minut). `MODE=verify` tylko czyta. `MODE=rollback` zatrzymuje i usuwa kontener drilla (kontener kopii zostaje). Wynik `inconclusive` (np. wygasły token Drive, tryb Testing wygasa po 7 dniach) nie oznacza złej kopii, tylko że nie dało się jej sprawdzić. Opis działania, wyników i ograniczeń: [`../../ops/backup/container/DRILL.md`](../../ops/backup/container/DRILL.md).

## Test dymny po wdrożeniu (ręcznie, ok. 10 minut)

Wykonuje QA albo wykonawca po kroku 7, w przeglądarce na `http://192.168.68.140:8089/`.

1. Strona główna i cennik: marka GlucareHub, plany z cenami i funkcjami takimi, jak w panelu admina (bez dodatkowych punktów, które pokazywał stary front po migracji 030).
2. Konto testowe na planie darmowym: menu konta pokazuje tylko ekrany z planu, a niewykupione ekrany mają zachętę do zmiany planu.
3. Panel admina, zakładka Kopie zapasowe: widoczna karta „Gotowość odtworzenia". Stan „niegotowe" jest oczekiwany do czasu kroku 8, a po nim nadal, dopóki nie ma kopii poza urządzeniem (`rclone.conf`) i pierwszego testu odtworzenia z niej.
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

**Po cofnięciu kontenera kopii przy nowym API albo działającym drillu: wyzeruj nowe klucze manifestu.** Stary kontener nie zna nowych kluczy: pisze dawne `components.google_drive`, a `components.offsite`, obiekt `offsite` (szczegóły, np. klasa błędu i kwota) oraz `last_restore_test` z drilla zostają w pliku bez zmian. Nowe API wybiera z `google_drive` i `offsite` wpis z nowszym `last_ok_utc`, więc fałszywe `offsite_stale`, `no_offsite_26h` i mail nie powstają, ale stare szczegóły nadal wprowadzają w błąd. Jako część cofnięcia wykonaj w cofniętym kontenerze:

```
docker exec glucohost-backup bash -c '. /app/common.sh; manifest_set "del(.components.offsite) | del(.offsite) | del(.last_restore_test)"'
```

Drugi powód: healthcheck starego kontenera uznaje `last_restore_test` ze statusem `error` (np. nieudany drill) za chorobę, więc `MODE=rollback` kończy się wtedy w `wait_healthy` kodem 2 mimo poprawnego cofnięcia. Wyzerowanie `last_restore_test` to usuwa; stary kontener nie zna drilla, więc cofnij też drill (`MODE=rollback` kroku 10), żeby nie zapisał wyniku od nowa. Najprościej cofać kontener kopii razem z API (`09-rollback.sh`): stare API w ogóle nie czyta nowych kluczy.

## Wdrożenie 8.10.2026 (naprawione)

- Nowe API odmówiło startu (`Refusing to start with NODE_ENV=production: MONGO_ADMIN_URI has no user and password`), bo reguła startu wymagała od API zmiennej, którą compose daje tylko orchestratorowi. Skrypt 05 czekał na zdrowie do 6 minut, potem 09 cofnął obrazy: strona zwracała 502 przez ok. 7 minut, migracje zostały w bazie (stare obrazy z nimi działają). Naprawa: reguła `MONGO_ADMIN_URI` tylko dla orchestratora, test, który składa env kontenerów tak jak compose stagingu, i sprawdzenie na sucho w kroku 05 przed zmianą tagów.

## Pułapki z wdrożenia 4.10.2026 (naprawione w skryptach)

- Port 8088 to `glucohost-preview`, front stosu staging jest na 8089. Sprawdzaj `docker port glucohost-staging-web-1`.
- Po odtworzeniu `api` nginx trzymał stary adres i zwracał 502 przez około 1,5 minuty (naprawa: krok 5 przeładowuje nginx).
- `comm` w ustawieniach językowych systemu (`pl_PL.UTF-8`) uznał 58 nowych plików frontu za przestarzałe i je skasował, strona dostała 404 na skrypty (naprawa: `LC_ALL=C comm`, bezpiecznik przed skasowaniem i weryfikacja każdego pliku w kroku 7).
- `sh` na QNAP-ie to bash 3.2 w trybie POSIX: bez `<( )`, a skrypty podawane przez `ssh ... sh -s` muszą być całością w `main() {...}; main </dev/null`. Przed wysłaniem: `bash --posix -n plik`. `diff` ma format ujednolicony (`-u`).
- Tag rollback sprzed cudzego wdrożenia wskazywałby zły stan: krok 5 to sprawdza.
- Snapshot kopii nie może zawierać katalogu kontenera kopii (`backup-ctl`, a w domyślnym układzie `host-backup`): `work`, `private` (kopia `rclone.conf`), `state`, logi.

## Znane ograniczenia

- `APP_COMMIT` i `APP_BUILT_AT` w `.env.staging` nie są aktualizowane (nie ruszamy env), więc `/v1/version` pokazuje starą wartość (po wdrożeniu z 4.10.2026: commit `5edecda78649`, ustawiony przy poprzednim wdrożeniu). Ustawia je operator wdrożenia, po czym trzeba odtworzyć sam `api`.
- Menu konta ukrywa ekrany niewykupione w planie tylko w interfejsie. API ich nie blokuje (decyzja do podjęcia osobno).
- Limity globalne w panelu (`buildsPerDay`, `apkFiles`, `fileDays` i inne) działają wstecz na wszystkich, także na kupujących. To luka względem zasady „nie zabieramy do końca umowy", do zrobienia w kolejnym kroku.
- Zachowane funkcje znikają na stałe po braku płatności, także po spóźnionej płatności.
- Kopia poza urządzeniem (Google Drive) wymaga `secrets/rclone.conf`, a „Gotowe do odtworzenia" zapali się dopiero po pierwszym teście odtworzenia z tej kopii (drill), więc do tego czasu karta „Gotowość odtworzenia" zostaje „niegotowe".
- `restore:instances` było testowane tylko na atrapach (nie z prawdziwym Mongo i docker-guardem). Pierwsze użycie zawsze od podglądu.
