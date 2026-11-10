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

Gdy cokolwiek z kroku 6 nie jest w porządku: zatrzymaj się, zbierz surowe logi i wróć na obrazy rollback. Schematu bazy nie cofasz: migracje nowego kodu zostają, a stary kod działa na nich.

```
ssh -o ServerAliveInterval=30 $Q sh -s < $R/09-rollback.sh
```

Zanim 09 przestawi tagi, porównuje migracje w bazie (`schema_migrations`, ten sam odczyt co w 01 i 06) z migracjami obu obrazów rollback (`dist/migrations`, przez `docker run --rm --network none`). Każdą migrację z bazy, której któryś obraz rollback nie zna, ocenia według tabeli `ZGODNOSC_MIGRACJI` na początku skryptu (ta sama klasyfikacja z uzasadnieniem jest niżej, w „Zgodność wstecz migracji”).

- Wszystkie zgodne: cofa jak dotąd i wypisuje, czego w czasie cofnięcia brakuje i co zrobić po powrocie.
- Choć jedna niezgodna albo bez wpisu: STOP bez `docker tag` i bez `up`, z opisem, co zrobi stary kod, i z krokami ręcznymi (zapytania przed cofnięciem i po powrocie na nowy kod).
- Błąd odczytu bazy albo obrazu: STOP. Skrypt nie cofa na ślepo, a zmienna niżej tu nie pomaga.

Kroki ręczne to jedyny przypadek, w którym przy cofnięciu zmieniasz dane w bazie. Wykonujesz je w psql bazy stosu i zapisujesz id wypisane przez SELECT: po powrocie na nowy kod włączasz dokładnie te.

```
ssh -t $Q DOCKER_CONFIG=/share/Container/glucohost-test/deploy-state/dockercfg \
  /share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker exec -it \
  glucohost-staging-postgres-1 psql -U glucohost -d glucohost
```

Dopiero potem świadomie obchodzisz STOP, wymieniając numer każdej blokującej migracji. Brak któregoś numeru albo inny format niż `NNN,NNN` daje STOP.

```
ssh -o ServerAliveInterval=30 $Q "ROLLBACK_UNSAFE_ACK=043,056 sh -s" < $R/09-rollback.sh
```

Kroki dla migracji niezgodnych (09 wypisuje te same zapytania, każde w jednej linii).

043, przed cofnięciem: odbiorcy, którym stary kod nie dośle Telegrama (bez czatu albo z kanałem Telegram wyłączonym lub z błędem trwałym).

```
SELECT r.id FROM alert_recipients r WHERE r.enabled
  AND (r.chat_id IS NULL OR EXISTS (SELECT 1 FROM alert_channels c
  WHERE c.recipient_id = r.id AND c.kind = 'telegram' AND c.address = r.chat_id
  AND (NOT c.enabled OR c.failed_at IS NOT NULL)));
UPDATE alert_recipients r SET enabled = false WHERE r.enabled
  AND (r.chat_id IS NULL OR EXISTS (SELECT 1 FROM alert_channels c
  WHERE c.recipient_id = r.id AND c.kind = 'telegram' AND c.address = r.chat_id
  AND (NOT c.enabled OR c.failed_at IS NOT NULL)));
```

043, po powrocie na nowy kod:

```
UPDATE alert_recipients SET enabled = true WHERE id IN (<zapisane id>);
```

056, przed cofnięciem: włączone kanały e-mail i SMS, na które nowy kod nie wysyła (niepotwierdzone i poza ważnym okresem przejściowym).

```
SELECT c.id FROM alert_channels c WHERE c.enabled AND c.kind IN ('sms', 'email')
  AND c.verified_at IS NULL
  AND NOT (c.verify_grace AND (c.verify_deadline IS NULL OR c.verify_deadline > now()));
UPDATE alert_channels c SET enabled = false WHERE c.enabled AND c.kind IN ('sms', 'email')
  AND c.verified_at IS NULL
  AND NOT (c.verify_grace AND (c.verify_deadline IS NULL OR c.verify_deadline > now()));
```

056, po powrocie na nowy kod:

```
UPDATE alert_channels SET enabled = true WHERE id IN (<zapisane id>);
```

058, przed cofnięciem: otwarte zlecenia kolejki anulowań (PR-14). Każde wypisane zlecenie wykonaj w Dashboardzie Stripe: `cancel` – anuluj subskrypcję od razu, `pause` – „Pause payment collection” z opcją „Void invoices”, `resume` – „Resume payment collection”. UPDATE jest opcjonalny: bez niego nowy kod po powrocie wykona te zlecenia sam, bo wywołania są idempotentne. Zwykle otwartych zleceń jest zero.

```
SELECT id, subscription_id, provider_sub_id, action, reason, attempts, last_error FROM provider_cancellations
  WHERE status <> 'done' ORDER BY id;
UPDATE provider_cancellations SET status = 'done', done_at = now(), last_error = 'recznie w Stripe przed
  cofnieciem' WHERE status <> 'done';
```

058, po powrocie na nowy kod: zlecenia za to, co w czasie cofnięcia zrobił stary kod. Wykona je pętla maintenance w ciągu minuty, a ponowne uruchomienie niczego nie dubluje (zapytania sprawdza `test/integration/migration-058.test.ts` › „kroki ręczne cofnięcia za 058”). Kolejno: wznowienie pobierania subskrypcji wstrzymanej, którą stary kod przywrócił; wstrzymanie po nieudanym zakładaniu; anulowanie po purge i wygaśnięciu zamówienia; anulowanie zastąpionych subskrypcji.

```
INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at,
  created_at) SELECT s.id, s.provider_sub_id, 'resume', 'after_rollback', now(), now() FROM subscriptions s
  WHERE s.status IN ('active', 'past_due') AND s.provider_sub_id IS NOT NULL AND (SELECT c.action FROM
  provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY (c.action = 'cancel') DESC,
  c.id DESC LIMIT 1) = 'pause';
INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at,
  created_at) SELECT s.id, s.provider_sub_id, 'pause', 'after_rollback', now(), now() FROM subscriptions s
  WHERE s.status = 'failed' AND s.provider_sub_id IS NOT NULL AND COALESCE((SELECT c.action FROM
  provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY (c.action = 'cancel') DESC,
  c.id DESC LIMIT 1), 'resume') = 'resume';
INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at,
  created_at) SELECT DISTINCT s.id, p.id, 'cancel', 'after_rollback', now(), now() FROM subscriptions s CROSS
  JOIN LATERAL (VALUES (s.provider_sub_id), (s.pending_provider_sub_id), (s.previous_provider_sub_id)) AS
  p(id) WHERE s.status = 'deleted' AND p.id IS NOT NULL ON CONFLICT (provider_sub_id) WHERE action = 'cancel'
  DO NOTHING;
INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at,
  created_at) SELECT DISTINCT a.entity_id::uuid, a.meta->>'old', 'cancel', 'after_rollback', now(), now() FROM
  audit_log a WHERE a.action = 'subscription.provider_replaced' AND a.entity_type = 'subscription' AND
  a.meta->>'old' IS NOT NULL ON CONFLICT (provider_sub_id) WHERE action = 'cancel' DO NOTHING;
```

Kontrola zaraz po INSERT-ach (ma zwrócić 0 wierszy), a po kilku minutach `SELECT count(*) FROM provider_cancellations WHERE status <> 'done';` ma dać 0. Pozostałe wiersze `failed` sprawdzasz w Stripe.

```
SELECT s.id, s.status, s.provider_sub_id, l.action AS last_action FROM subscriptions s LEFT JOIN LATERAL
  (SELECT c.action FROM provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY
  (c.action = 'cancel') DESC, c.id DESC LIMIT 1) l ON true WHERE s.provider_sub_id IS NOT NULL AND ((s.status
  IN ('active', 'past_due') AND l.action = 'pause') OR (s.status = 'failed' AND COALESCE(l.action, 'resume') =
  'resume') OR (s.status = 'deleted' AND COALESCE(l.action, 'none') <> 'cancel'));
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

### Zgodność wstecz migracji (AUD-128)

Niezgodna: obraz sprzed migracji, uruchomiony na bazie z nią i z danymi zapisanymi już przez nowy kod, łamie zasadę o najwyższym priorytecie (alarm nie dochodzi albo blokuje powtórzenia, dane rodziny trafiają na niepotwierdzony adres, wpłata bez usługi, której nic nie wykryje) albo psuje logowanie, a zapobiega temu krok ręczny na danych przed cofnięciem. Zgodna: stary kod działa tak jak przed wdrożeniem tej migracji, a jej poprawki i funkcje w czasie cofnięcia nie działają. Lista wymienia te ważne dla alarmów i płatności oraz kroki po powrocie.

Ocena pochodzi z kodu obrazu sprzed migracji (wydania 4.10, 5.10 i 6.10), nie z testu starego obrazu. Punkt odniesienia: 8.10.2026 cofnięto obrazy z 9f5c552 na wydanie z 6.10 przy bazie z migracjami 045–057 i stare API oraz orchestrator wstały zdrowe. 056 wtedy nie zaszkodziła, bo tuż po migracji każdy kanał e-mail i SMS był potwierdzony albo w okresie przejściowym.

Nową migrację dopisz tu i do `ZGODNOSC_MIGRACJI` w `09-rollback.sh` w tym samym PR-ze (pilnuje tego `test/unit/rollback-step.test.ts`).

- `031_ice_card.sql` – zgodna: nowa tabela `ice_cards`, stary kod jej nie zna. Purge wydania 4.10 nie kasuje kart ICE (nowy kasuje), więc karta osoby usuniętej w czasie cofnięcia zostaje: po powrocie usuń karty instancji o statusie `deleted`.
- `032_meds_readings.sql` – zgodna: nowe tabele leków, przyjęć i pomiarów. Jak przy 031: stary purge ich nie kasuje, więc po powrocie usuń wiersze subskrypcji o statusie `deleted`.
- `033_modes.sql` – zgodna: nowe tabele i kolumny `alert_log.mode_*` (NULL). W czasie cofnięcia tryby (Sport, Choroba, Noc) nie działają: progi „niski” i „wysoki” wracają do ustawień osoby (tryb mógł niski tylko podnieść), „bardzo niski” i „brak danych” bez zmian. Stary purge nie kasuje trybów.
- `035_payment_invoice_links.sql` – zgodna: kolumny NULL, a CHECK dotyczy tylko nich, więc zapisy starego kodu przechodzą. Płatności z czasu cofnięcia nie mają linku do faktury.
- `036_onboarding.sql` – zgodna: nowa tabela; w czasie cofnięcia nie ma listy „Pierwsze kroki”.
- `037_regions.sql` – zgodna: `instances.data_region` ma domyślną `eu-central`, a klucz obcy `(host_id, data_region)` wskazuje wiersz `servers` tego samego hosta (zasiany migracją, rejestrowany przy starcie API), więc instancje zakładane starym kodem na tym hoście przechodzą. `accounts.country` i `waitlist.country` zapisuje tylko nowy kod.
- `041_locale_model.sql` – zgodna: nowe kolumny NULL albo z domyślną. CHECK `accounts.locale` przepuszcza wszystko, co zapisuje stary kod (`en`, `pl`, `de`), a tag z regionem od nowego kodu (`en-US`) stary kod czyta przez `startsWith('pl')`, czyli jak angielski.
- `042_push_subscriptions.sql` – zgodna: nowa tabela.
- `043_alert_channels.sql` – niezgodna: `chat_id` może być NULL. Kod sprzed 043 wysyła Telegram do każdego włączonego odbiorcy. Przy `chat_id` NULL (właściciel z push, osoba z samym SMS albo e-mailem) Telegram odpowiada błędem, a wiersz alarmu wisi 5 prób (ok. 7,5 min) z `telegram_send_failed` i blokuje powtórzenia tej reguły. Na 403 (bot zablokowany, kanał z błędem trwałym) stary kod wyłącza całego odbiorcę, więc po powrocie osoba nie dostałaby też SMS ani push. Push i SMS w czasie cofnięcia nie działają wcale. Odbiorców dopisanych starym kodem nowy kod po powrocie sam uzupełnia o kanał Telegram (`syncLegacyChats`). Kroki: wyżej.
- `044_glucose_stream.sql` – zgodna: nowa tabela; stary kod pobiera odczyty odpytywaniem i nie zna `GLUCOSE_SOURCE`.
- `045_alert_state_routed_fk.sql` – zgodna: klucz obcy `ON DELETE SET NULL` zeruje wskazanie usuniętego odbiorcy, więc stary kod nie trafia już na wiszące `routed_to` (awaria AUD-005). Nowej ścieżki błędu nie dodaje.
- `046_previous_provider_sub.sql` – zgodna: kolumna NULL. W czasie cofnięcia nie działa poprawka AUD-003 (rozpoznawanie zdarzeń zastąpionej subskrypcji u dostawcy po przejściu na Plus płacony jednorazowo): po powrocie sprawdź subskrypcje zawieszone w tym czasie.
- `047_payment_in_flight.sql` – zgodna: kolumny NULL. W czasie cofnięcia nie działa poprawka AUD-004: stary kod zamyka każde `pending_payment` starsze niż `CHECKOUT_TTL_HOURS` od `created_at`, także z wpłatą w drodze (SEPA), i nie anuluje subskrypcji u dostawcy z `pending_provider_sub_id`. Wpłata, która dojdzie później, trafia do przeglądu ręcznego (`manual_review`), więc nie ginie po cichu: po powrocie sprawdź takie wpłaty w panelu admina.
- `048_email_verification.sql` – zgodna: kolumna NULL i nowa tabela. Nowy kod nie dopuszcza konta bez potwierdzenia do zamówienia, więc takie konto nie ma osób ani alarmów. W czasie cofnięcia logowanie hasłem bez potwierdzenia znowu działa (AUD-001), a konta założone w tym czasie po powrocie muszą potwierdzić adres (do tego czasu bez logowania hasłem i bez alarmów e-mailem na adres konta).
- `049_glucose_stage_errors.sql` – zgodna: kolumny NULL.
- `050_alert_ack_expiry.sql` – zgodna: kolumna NULL. W czasie cofnięcia „Zajmuję się” nie wygasa (AUD-007), więc potwierdzony epizod nie wraca z ponowieniami. Po powrocie potwierdzenia z tego czasu (bez `acked_at`) od razu wygasają i ponowienia wracają.
- `052_alert_followups_resolved.sql` – zgodna: stary `flushFollowups` kończy wiersze `resolved` bez edycji i bez powiadomień (nowy kod wstawia je z `notify=false`). Kopie alarmów w Telegramie zostają z przyciskami po końcu epizodu.
- `055_sms_limit_notices.sql` – zgodna: nowa tabela; w czasie cofnięcia nie wychodzi powiadomienie o wyczerpanym limicie SMS.
- `056_alert_channel_verification.sql` – niezgodna: kod sprzed 056 wysyła alarm (imię osoby, wartość cukru) na każdy włączony kanał e-mail i SMS, także niepotwierdzony, a nowy kod czeka na potwierdzenie adresu (AUD-006). Kanał dodany po wdrożeniu 056 z literówką w adresie dostałby dane rodziny. Kroki: wyżej.
- `057_email_verification_code.sql` – zgodna: kolumny NULL albo z domyślną; kod sprzed 048 tej tabeli nie używa.
- `058_provider_cancellations.sql` – niezgodna: kod sprzed PR-14 nie wykonuje kolejki `provider_cancellations`. Otwarte zlecenia (anulowanie przy RODO i purge, wstrzymanie pobierania po nieudanym zakładaniu, wznowienie) czekają, więc w czasie cofnięcia klient może zostać obciążony, a purge po RODO nie czeka na anulowanie. Pobierania wstrzymanego przez nowy kod stary kod nie wznawia, także po udanym ponowieniu zakładania. Zwykle otwartych zleceń jest zero. Kroki: wyżej.
- `061_instance_reconcile_failures.sql` – zgodna: nowe kolumny `instances.reconcile_failures` (domyślnie 0) i `reconcile_failed_at` (NULL). Kod sprzed PR-17 ich nie czyta ani nie zapisuje, a jego sweep znowu dokłada zadania `rec-sweep-<id>-<minuta>` co minutę. W czasie cofnięcia brakujący kontener nie wraca sam (AUD-010). Po powrocie licznik liczy dalej, a udany reconcile go zeruje.
- `068_share_pin_escalation.sql` – zgodna: kod sprzed PR-24 nie czyta nowych kolumn `share_links` (`pin_len`, `pin_fail_since`, `pin_locks`, `pin_blocked_at`). Linki z 6-cyfrowym PIN-em są dla niego nieotwieralne (zamknięte, nie otwarte), zablokowany link wraca do zwykłych 5 prób na 15 min, a mail `share_pin_blocked` czekający w kolejce wyjdzie bez treści. Właściciel odwołuje taki link i tworzy nowy; po powrocie nic nie trzeba poprawiać.
- `069_app_devices.sql` – zgodna: nowa tabela `app_devices` (telefony z aplikacją i ich sesje). Kod sprzed B3a jej nie czyta i nie zna tras `/v1/app/*`, więc w czasie cofnięcia aplikacja na telefonie nie pobierze danych ani nie odświeży sesji (404, a token `gha1.` dostaje 401 `unauthorized`). Aplikacja nie kasuje wtedy logowania, bo robi to tylko po `session_revoked`. Po powrocie telefony działają dalej bez ponownego logowania; panel WWW działa przez cały czas.
- `070_app_live_token.sql` – zgodna: kolumny `app_devices.live_token_hash`, `live_token_at`, `live_pushed_at` i `live_push_reading_at` (NULL). Kod sprzed A9 ich nie czyta, nie wysyła pushy do telefonów i nie zna `GET /v1/app/live`, więc w czasie cofnięcia stałe powiadomienie z cukrem i widżet na telefonie pokazują brak połączenia z serwerem (aplikacja i panel działają). Po powrocie podgląd wraca sam przy najbliższym odpytaniu, bez ponownego włączania.
- `071_app_device_status.sql` – zgodna: kolumny `app_devices.live_fetched_at`, `phone_state`, `push_received_at`, `test_requested_at`, `test_sent_at` (NULL). Kod sprzed tej zmiany ich nie czyta i nie zna `/v1/me/devices`, więc w czasie cofnięcia panel nie pokazuje sekcji „Telefony z aplikacją” (nowy front dostaje 404 i ją ukrywa), a test na telefon nie działa. Telefony działają dalej; po powrocie nic nie trzeba poprawiać.
- `072_alert_mute_app_edit.sql` – zgodna: szerszy CHECK akcji w `alert_followups` (dochodzi `mute`; `alert_events.action` nie ma CHECK-a od migracji 043) i kolumna `accounts.app_alerts_edit` (domyślnie true). Kod sprzed tej zmiany nie zna akcji „Wycisz ten alarm”: epizod wyciszony przed cofnięciem traktuje jak drzemkę do końca epizodu (to samo zachowanie), a wpis `mute` w historii panelu wygląda jak drzemka; przełącznika zmian alarmów z aplikacji nie czyta. Po powrocie nic nie trzeba poprawiać.
- `073_sms_fallback.sql` – zgodna: kolumny `accounts.sms_fallback_min` (domyślnie 3) i `alert_deliveries.due_at` (NULL) oraz status doręczenia `waiting`. Kod sprzed tej zmiany nie zna SMS-a zapasowego: SMS-y czekające (`waiting`) w czasie cofnięcia nie wychodzą (alarm doszedł na telefon odbiorcy), a panel pokazuje je bez opisu. Po powrocie nowy kod wysyła te, których alarm nadal trwa i nikt nie zareagował.
- `074_app_pairing_codes.sql` – niezgodna: tabela kodów parowania telefonów opiekunów (B8). Problem nie leży w tabeli, tylko w telefonach, które z jej pomocą powstały (`app_devices.role = 'caregiver'`). Kod sprzed B8 nie zna tej roli: sesja telefonu babci albo drugiego rodzica dostałaby u niego całe `/v1/me*` jak właściciel (ustawienia, płatności, numery rodziny). Alarmów na te telefony stary kod i tak nie wysyła (SMS, Telegram i e-mail tych osób działają dalej).
  - Przed cofnięciem zawieś telefony opiekunów i zapisz wypisane id:
    `SELECT d.id FROM app_devices d WHERE d.role = 'caregiver' AND d.revoked_at IS NULL;`
    `UPDATE app_devices d SET revoked_at = now(), revoked_reason = 'rollback' WHERE d.role = 'caregiver' AND d.revoked_at IS NULL;`
  - Po powrocie na nowy kod przywróć zapisane:
    `UPDATE app_devices d SET revoked_at = NULL, revoked_reason = NULL WHERE d.id IN (<zapisane id>) AND NOT EXISTS (SELECT 1 FROM app_devices x WHERE x.install_id = d.install_id AND x.revoked_at IS NULL);`
  - Aplikacja opiekuna, która w czasie cofnięcia zapytała serwer, wylogowała się i potrzebuje nowego kodu z panelu (Powiadomienia › odbiorca › „Dodaj telefon”). Pozostałe telefony wracają same.
- `075_ml_preview.sql` – zgodna: kolumny `glucose_snapshots.ml_preview` i `ml_preview_at` (NULL) z podglądem prognozy AI (eksperyment: konta z listy `admin_settings.ml_preview_accounts`, osoby z `instances.settings.mlPreview`). Kod sprzed tej zmiany ich nie czyta, nie liczy prognozy i nie zna `GET/PUT /v1/me/ml-preview`, więc w czasie cofnięcia karta prognozy w aplikacji znika (404 – aplikacja ją ukrywa). Ustawienie `mlPreview` zostaje w `instances.settings`; po powrocie podgląd wraca sam.
- `076_aaps_wait_reason.sql` – zgodna: kolumna `aaps_builds.wait_reason` (NULL). Kod sprzed tej zmiany jej nie czyta i nie zna statusu `waiting_resources`, więc w czasie cofnięcia strona znowu widzi `queued`. Kolejka, backoff i kod 75 hosta działają jak dotąd (`not_before`, `attempts`). Po powrocie pole jest na miejscu i API znowu pokazuje powód czekania.

## Wdrożenie 8.10.2026 (naprawione)

- Nowe API odmówiło startu (`Refusing to start with NODE_ENV=production: MONGO_ADMIN_URI has no user and password`), bo reguła startu wymagała od API zmiennej, którą compose daje tylko orchestratorowi. Skrypt 05 czekał na zdrowie do 6 minut, potem 09 cofnął obrazy: strona zwracała 502 przez ok. 7 minut, migracje zostały w bazie (stare obrazy wstały na nich zdrowe; dziś 09 sam porównuje migracje bazy z obrazem rollback, patrz „Zgodność wstecz migracji”). Naprawa: reguła `MONGO_ADMIN_URI` tylko dla orchestratora, test, który składa env kontenerów tak jak compose stagingu, i sprawdzenie na sucho w kroku 05 przed zmianą tagów.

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
