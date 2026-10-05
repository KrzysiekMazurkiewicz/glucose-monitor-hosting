# Orchestrator – szkic dla wdrożenia na QNAP i dla QA

> Status: **kod napisany i przetestowany na fake'ach** (runtime, Mongo, S3, poczta, Stripe). Prawdziwy Docker, Mongo, Redis, MinIO/S3, Traefik, Stripe i `mongodump`
> **nie były uruchamiane** (brak ich na maszynie deweloperskiej) – patrz README, sekcja „Czego nie zweryfikowano”. Niczego nie wdrożono na QNAP.

## Zasoby i pojemność

- Limit na instancję: `INSTANCE_MEM_LIMIT_MB` = **192 MB** (kontener Nightscout; `--max-old-space-size` = 66% limitu, czyli 126 MB).
- `max_instances = floor((NODE_MEMORY_MB − NODE_RESERVE_MB) / INSTANCE_MEM_LIMIT_MB)`; domyślnie (24576 − 12800) / 192 = **61**.
  Rezerwa 12800 MB to założenie: system + Mongo (cache 1 GB + narzut, `mem_limit 2g`) + Postgres + Redis + Traefik + API + orchestrator + zapas na piki. **Do zmierzenia na QNAP**; liczby to założenia, nie pomiar.
- Slot zajmują instancje `provisioning`, `running` i `stopped` (zawieszeni wracają po płatności, więc rezerwujemy im miejsce). Brak miejsca ⇒ **waitlist**, nie błąd (klient dostaje `status=pending`, `instance.provisioning.waitlisted=true`); scheduler ponawia `retryWaitlisted`.
- Rezerwacja slotu odbywa się pod blokadą doradczą węzła (`pg_advisory_lock`), więc równoległe checkouty nie przekroczą limitu (test: `provisioning.test.ts`, wyścig o ostatni slot).
- Jeden węzeł (`HOST_ID`); kolumna `instances.host_id` przygotowuje pod wiele węzłów, ale **harmonogramowanie wielowęzłowe nie jest zaimplementowane**.

## Saga zakładania instancji (`instance.provision`)

| # | Krok | Idempotencja |
|---|---|---|
| 1 | `capacity` – rezerwacja slotu | pod blokadą doradczą; ponowienie nie zajmuje drugiego slotu |
| 2 | `mongo` – baza `ns_<id>` + użytkownik `readWrite` tylko na tę bazę | nazwy i zaszyfrowane hasło zapisane w DB **przed** utworzeniem; ponowienie = create-or-update |
| 3 | `container` – `ensureContainer` | ta sama nazwa `ns-<subdomena>` ⇒ ten sam kontener |
| 4 | `probe` – `GET /api/v1/status` (do 10 prób) | tylko odczyt |
| 5 | `finalize` – instancja `running`, subskrypcja `PROVISION_OK`, mail | w jednej transakcji |

- Błąd kroku (po 2 próbach w kroku) albo ostatnia próba joba ⇒ **rollback** (usunięcie kontenera i bazy/użytkownika) ⇒ subskrypcja `failed`, mail; klient/admin ponawia (`retry-provisioning`).
- Crash procesu w połowie (test z `SimulatedCrash` po każdym kroku) ⇒ retry joba wznawia od początku bez duplikatów i bez osieroconych zasobów.
- Jedna saga na instancję naraz (`withAdvisoryLock('provision:<id>')`; drugi worker dostaje `locked`).
- Sekrety: `API_SECRET` i hasło Mongo szyfrowane AES-256-GCM (`ENCRYPTION_KEY`, AAD = tabela:kolumna:id), nigdy w logach ani audycie. Utrata `ENCRYPTION_KEY` = utrata możliwości odtworzenia haseł instancji (**trzymać kopię klucza osobno od backupu bazy**).

## Reconcile

`reconcileInstance` robi **wyłącznie** `start`/`stop`: `active`/`past_due` ⇒ działa; `suspended`/`scheduled_deletion` ⇒ zatrzymany. Nigdy nie usuwa Mongo, wolumenów ani backupów.
Restart na żądanie klienta: `POST /v1/me/instance/restart` (Idempotency-Key opcjonalny, tylko `running`).

## Retencja (scheduler: `warnBeforeDeletion`)

Konto w `suspended` z `warn_deletion_at <= now` dostaje `RETENTION_WARNING_DUE` → `scheduled_deletion` + mail `deletion_warning`. **Dotyczy też zawieszenia przez admina** (`suspended_by_admin`): ten sam zegar co brak płatności – `RETENTION_DAYS` (60) od zawieszenia, potem `DELETION_WARNING_DAYS` (14) do purge; oba parametry konfigurowalne env. `unsuspend` zeruje zegar. Nigdy `suspended → deleted` w jednym kroku: jeden tick wykonuje tylko jedno przejście.

## Purge (jedyne miejsce kasowania danych)

`purgeSubscription`: patrz `docs/STATE-MACHINE.md`. Kolejność: kontener → baza/użytkownik Mongo → obiekty backupów → wiersz instancji (`deleted`, sekrety wyzerowane) → `DELETION_DUE` → (RODO) anonimizacja konta.
Usunięcie wymaga `now >= delete_after`, a dla retencji także wysłanego maila ostrzegawczego. Awaria w połowie ⇒ rollback transakcji DB, ponowienie przez scheduler (operacje kasowania są idempotentne).
Uwaga: usunięcie zasobów zewnętrznych (Docker/Mongo/S3) nie jest transakcyjne z DB – przy awarii po skasowaniu kontenera, a przed commitem, stan DB nadal mówi „instancja istnieje”; ponowienie jest bezpieczne, bo `remove`/`dropTenant`/`delete` są idempotentne.

## Scheduler: trzy pętle (`src/orchestrator/loops.ts`)

| Pętla | Rytm (env) | Zadania |
|---|---|---|
| `maintenance` (`runMaintenanceTick`) | `SCHEDULER_TICK_SECONDS` (60) | `overdue` (koniec okresu manual_renewal bez wpłaty) → `graceExpired` → `retentionWarning` → `purge` → `reminders` → `checkoutExpiry` → `waitlist` → `legacyHosts` (zdejmuje stary Host po `legacy_until`; nie wysyła maila) → `routes` → `health` (sondy instancji: 8 naraz, budżet 20 s; niesprawdzone idą na początek następnego przebiegu) → `webhookSweep` → `jobSweep` (`sweepLostJobs`: odtwarza utracone joby provisioning/reconcile po awarii Redisa) → `idempotencyPurge` → `outbox` → `aaps` |
| `care` (`runCareTick`) | `CARE_TICK_SECONDS` (60) | `glucose` → `sources` → `supplies` → `alerts` (ocena reguł, wysyłka na kanały odbiorców, e-maile alarmów) → `followups` (następstwa akcji przyjętych przez API) → `nightReports` → `journalSync` |
| `telegram` (`runTelegramTick`) | `TELEGRAM_POLL_TIMEOUT_SECONDS` (25) | long polling bota: `/start`, `/stop`, przyciski „Zajmuję się” / drzemka – obsługiwane od razu, bez czekania na tick; tylko z `TELEGRAM_BOT_TOKEN` |

- Każda pętla ma własną osłonę: następny przebieg startuje dopiero po końcu poprzedniego (reszta interwału albo od razu, jeśli przebieg trwał dłużej) – wolne sondy instancji nie opóźniają alarmów, a long polling nie czeka na rozliczenia.
- Każde zadanie w osobnym `try/catch` – awaria jednego nie blokuje pozostałych; błędy trafiają do raportu przebiegu i logu. Każda zmiana rozliczeń pod `FOR UPDATE`, więc dwa równoległe przebiegi nie zdublują efektu.
- **Kilka orchestratorów** (np. chwilowo przy wdrożeniu): ocenę reguł alarmów (`orchestrator:alerts`) i czytanie bota (`orchestrator:telegram`, dwa `getUpdates` naraz = 409 z Telegrama) robi tylko ten, który ma blokadę doradczą Postgresa (`pg_try_advisory_lock`; zwalniana też przy zerwaniu połączenia). Drugi jest w `standby`: wysyła kolejkę alarmów (wiersze zajmowane atomowo), resztę zadań robi normalnie. Zalecany nadal jeden orchestrator na węzeł.
- `runSchedulerTick` = wszystkie trzy części po kolei (Telegram bez czekania) – testy i ręczne uruchomienie.
- Wszystkie terminy liczone z wstrzykiwanego zegara (`Clock`) – w testach `FakeClock`.

**Zdrowie**: `GET`/`HEAD /healthz` na `ORCHESTRATOR_HEALTH_PORT` (8081, tylko `node:http`; `0` = wyłączone) i `ORCHESTRATOR_HEALTH_HOST` (domyślnie `127.0.0.1`, tylko adres IP) – 200, gdy każda pętla skończyła przebieg w ostatnich 3 interwałach (przed pierwszym: od startu procesu), inaczej 503; w treści tylko `{status, stale: [nazwy stojących pętli]}` (czasy przebiegów i błędy: log i `orchestrator_heartbeats`). Inne ścieżki 404, inne metody 405. Serwer działa w procesie, który wysyła alarmy, więc ma krótkie limity: nagłówki 3 s, żądanie 5 s, keep-alive 1 s, maks. 20 nagłówków (4 KB) i 16 połączeń naraz. **Nie ustawiaj `0.0.0.0`**: orchestrator jest w sieci `ns-saas` (staging: `glucohost-ns`) razem z kontenerami Nightscout klientów, które widziałyby `http://orchestrator:8081/healthz`. Port nie jest publikowany na hoście; używa go `healthcheck` w `docker-compose.yml` i `deploy/staging/docker-compose.test-mode.yml` (`start_period` 60 s). Ostatni przebieg każdej pętli trafia też do `orchestrator_heartbeats` (węzeł, pętla, czasy, nazwy zadań z błędem) – z tego liczy się publiczny status (`GET /v1/status`).

## Skróty glukozy (`src/services/glucose.ts`, zadanie `glucose` w ticku)
Orchestrator to jedyny proces w sieci instancji, więc to on czyta Nightscouta (`http://ns-<subdomena>:1337`, nagłówek `api-secret` = sha1 sekretu): co tick dla każdej działającej instancji tego hosta (najdawniej odświeżane najpierw, 4 naraz, budżet 40 s) – odczyty i wpisy z 24 h oraz 5 ostatnich devicestatus; co 30 min także 14 dni odczytów (statystyki) i wiek sensora / wkłucia / insuliny. Wynik trafia do `glucose_snapshots` (jeden wiersz na instancję), `GET /v1/me/glucose` tylko go czyta. Błąd pobrania zapisuje `error`/`error_at` i zostawia ostatnie dane. Purge kasuje skrót. W trybie fake'ów (dev/staging bez Dockera) dane daje `FakeNightscoutReader`. Te same pobrania zasilają archiwum `glucose_readings` / `ns_treatments` (90 dni, dla dziennika i raportów): co tick dopisywane są odczyty nowsze niż ostatni zapisany i wpisy z 24 h, a raz na dobę pobierane jest pełne 90 dni wstecz (uzupełnia luki po przerwach). Odczyty starsze niż 92 dni są kasowane raz na godzinę.

## Change streams Mongo (`GLUCOSE_SOURCE=changestream`, `src/services/glucose-stream.ts`)
Domyślnie (`GLUCOSE_SOURCE=poll` albo brak zmiennej) wszystko działa jak wyżej: odpytywanie Nightscoutów przez HTTP. Z `GLUCOSE_SOURCE=changestream` orchestrator otwiera jeden change stream na poziomie wdrożenia (`client.watch()` na `MONGO_ADMIN_URI`, użytkownik root: uprawnienia `changeStream` i `find` na wszystkich bazach) z filtrem: `insert`/`update`/`replace`/`delete` w kolekcjach `entries`, `treatments`, `devicestatus` baz `ns_*`, `fullDocument: 'updateLookup'`. Baza spoza mapy „baza → działająca instancja tego węzła” jest pomijana (log `debug`); mapa jest przeładowywana co minutę, od razu po założeniu i purge instancji (`instancesChanged()` po commicie) oraz przy zdarzeniu z nieznanej bazy. Każde zdarzenie aktualizuje skrót i archiwum tą samą logiką co odpytywanie, a dopiero potem jego `_id` (resume token) trafia do `glucose_stream_state` (migracja 044, wiersz na `HOST_ID`): restart wznawia od tego miejsca bez utraty, a powtórzone zdarzenie niczego nie dubluje.
- **Bez replica set strumień się nie uruchomi** (change streams wymagają replica set; jednowęzłowy wystarcza). Orchestrator nie przerywa wtedy startu: ostrzeżenie w logu (`glucose_stream_lost`, `reason: not a replica set`), tryb `poll` w `glucose_stream_state` i zwykłe odpytywanie; strumień próbuje ponownie co kilka minut. Tak samo nieznana wartość `GLUCOSE_SOURCE` (ostrzeżenie `GLUCOSE_SOURCE ignored`, poll) i `INSTANCE_RUNTIME=fake` (bez prawdziwego Mongo). Przełączenie Mongo w replica set to osobny, ręczny runbook: `ops/mongo/REPLSET-QNAP.md` (nakładka `docker-compose.mongo-replset.yml`, keyFile, `ops/mongo/init-replset.sh`); samo wdrożenie `main` niczego nie przełącza. `MONGO_ADMIN_URI` nie potrzebuje `replicaSet=rs0` (sterownik sam wykrywa zestaw; z tym parametrem i Mongo bez replica set orchestrator nie połączyłby się wcale).
- **Utrata strumienia** (restart Mongo, sieć, błąd zapisu skrótu): tryb `poll`, od razu pełne pobranie 24 h wszystkich instancji w najbliższym ticku i ponowienia z rosnącą przerwą (5 s … 5 min). Pozycja odrzucona przez serwer (oplog przewinięty po długim postoju): pełne pobranie i nowy strumień od teraz (`glucose_stream_reset`).
- **Heartbeat**: 5 minut bez zdarzenia z którejkolwiek działającej instancji = `warn` (`glucose_stream_idle`), `idle_count + 1` w `glucose_stream_state` (metryka pod heartbeat silnika alarmów) i odpytywanie wszystkich instancji do pierwszego zdarzenia (`glucose_stream_back`, `info`). Bez działających instancji cisza nie jest alarmem.
- Logi do obserwacji: `glucose_stream_lost`, `glucose_stream_idle`, `glucose_stream_reset`, `glucose_stream_back`; stan: `SELECT mode, mode_reason, last_event_at, idle_count, lost_count FROM glucose_stream_state`.

## Dziennik → Nightscout (`src/services/ns-sync.ts`, zadanie `journalSync` w ticku)
Wpisy dziennika w stanie `pending` trafiają do `/api/v1/treatments` instancji (POST nowy, PUT zmieniony; usunięte w panelu – DELETE z kolejki `ns_deletions`). Każdy ma `enteredBy: GlucareHub` (wpisy zapisane wcześniej jako `GlucoHost` są nadal rozpoznawane) i `glucohost_id` (klucz techniczny, zostaje), więc archiwum go nie importuje. Domyślnie posiłek i insulina idą jako notatka tekstowa (`Note`, bez pól `carbs` / `insulin`) – pętla ich nie użyje; wartości (`Carb Correction`, `Correction Bolus`) tylko po włączeniu i potwierdzeniu w ustawieniach osoby i gdy pętla nie była aktywna od 7 dni (`glucose_snapshots.loop_seen_at`). Nieudany zapis zostaje w kolejce (max 20 prób, błąd widoczny w panelu). To samo zadanie przy pobieraniu odczytów zapisuje profil terapii (`glucose_snapshots.profile`, co 30 min) i bazy tymczasowe pętli (`ns_temp_basals`, 90 dni), jeśli osoba nie wyłączyła pobierania terapii.

Profil edytowany w panelu (`PUT /v1/me/therapy/profile`, kolejka `ns_profile_writes`) zapisuje to samo zadanie (`syncProfiles`): nowy dokument `/api/v1/profile` z najnowszym `startDate` (aktywny), wrażliwość i cele w jednostkach instancji. Po zapisie podgląd terapii pokazuje go od razu. Przy pętli zapis wymaga świadomego potwierdzenia (`confirmLoop: true`, inaczej 409 `loop_detected`) – pętla użyje profilu z Nightscouta dopiero po jego aktywacji w swojej aplikacji.

## Dane osobowe i retencja (`src/services/retention.ts`, zadanie `retention` w ticku; migracja 021)
- **Purge** kasuje też dane logowania do chmury CGM (`instance_data_sources`), kartę szkolną z linkiem, kartę ICE z linkiem awaryjnym (`ice_cards`: dane zdrowotne i numery telefonów), otwarte rezerwacje kodów promocyjnych, linki Udostępniania tej instancji, a przy RODO notatki admina (`subscriptions.admin_note`, `admin_grants.note`). Przy purge ostatniej subskrypcji konta (także retencja, nie tylko RODO) znikają `shift_settings` (w tym `last_report`: imiona i statystyki cukru, art. 9), `shift_slots`, `shift_overrides` i pozostałe `share_links`. Gdy zostaje inna subskrypcja, grafik dyżurów zostaje, a `last_report` jest zerowany. `eraseAccount` (RODO, także konto bez subskrypcji) robi to samo z dyżurami i linkami oraz kasuje e-mail, hasło, 2FA, zgody, sesje, linki logowania, odbiorców alarmów z kanałami i doręczeniami (`alert_deliveries`), subskrypcje push, klucze idempotencji oraz maile w outboxie i wpis na liście oczekujących na ten adres. Zostają `payments`, zużyte `promo_redemptions`, subdomena (wiersz instancji `deleted`) i `audit_log` (bez PII, kasowany niżej).
- **`retention`** – partie po 1000 (max 20 na tabelę w ticku), 0 = nie kasuj: `email_outbox` `sent`/`failed` starsze niż `OUTBOX_RETENTION_DAYS` (30); `webhook_events` `processed`/`ignored`/`skipped_stale` – `WEBHOOK_EVENTS_RETENTION_DAYS` (90; `manual_review`, `failed`, `rejected` zostają); `alert_log` poza `queued` – `ALERT_LOG_RETENTION_DAYS` (90); `audit_log` – `AUDIT_LOG_RETENTION_DAYS` (365); linki logowania 30 dni po wygaśnięciu, kody Telegrama dzień po, linki Udostępniania 30 dni po `expires_at` (GET /v1/me/share ich nie kasuje); odpowiedzi SMS od odbiorców alarmów (`sms_inbound`: numer i treść) 30 dni po przyjęciu (`alert_deliveries` znikają razem z wierszem `alert_log`). Szyfruje też jawne tokeny linków szkolnych sprzed 021.
- **Outbox** (`flushOutbox`): wiersz zajmowany jedną instrukcją (`sending` + `claimed_at`, `FOR UPDATE SKIP LOCKED`), mail wysyłany poza transakcją z kluczem `outbox-<id>`, potem `sent` albo ponowienie z backoffem w `send_after` (0, 1, 2, 4 … 60 min; po 10 próbach `failed`). `sending` starszy niż 10 min (crash procesu) wraca do kolejki.
- **Link dla nauczycielki**: w bazie SHA-256 tokenu (wyszukiwanie) i token zaszyfrowany SecretBox; wygasa po `SCHOOL_LINK_TTL_DAYS` (180) – 404 jak wyłączony, rodzic tworzy nowy. `Referrer-Policy: no-referrer` w API i na stronie `/s/:token`.
- **Link awaryjny Karty ICE**: jak link szkolny (SHA-256 do wyszukiwania i szyfrogram SecretBox), ale bez wygasania: karta ma działać z wydruku po latach, więc link kończy się dopiero wyłączeniem przez właściciela albo purge. Widok `GET /v1/ice/:token` działa także po utracie ekranu `screen_ice` przez plan i przy zawieszonej subskrypcji (do końca okresu przechowywania, domyślnie 60 dni od zawieszenia); 404 dla usuniętego konta, instancji, subskrypcji `deleted` i każdego `scheduled_deletion` (po retencji albo z powodu RODO). Token nie trafia do access-loga nginx (`/i/`, `/v1/ice/`: `access_log off`) ani do logów API (redakcja ścieżki).

## Powiadomienia (`src/services/alerts.ts`, zadania `alerts` w ticku)
`evaluateAlerts` liczy reguły ze skrótu glukozy i kolejkuje wiersze `queued` w `alert_log`; `flushAlerts` je wysyła: każdy odbiorca konta na swoich włączonych kanałach (Telegram, SMS przez Twilio, push na urządzenia właściciela, e-mail – `docs/ALERT-CHANNELS.md`), e-mail właściciela konta przez outbox. Bot, Twilio i klucz VAPID ma tylko orchestrator (API ich nie ma).
- **Zajmowanie kolejki**: wiersz bierze jeden przebieg naraz (`UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED) RETURNING`, dzierżawa `claimed_until` 2 min). Drugi orchestrator albo równoległy przebieg nie wyśle tego samego alarmu; po awarii procesu wiersz wraca do kolejki po dzierżawie. Przebieg ma budżet 30 s (reszta czeka na następny).
- **Ponowienia**: chwilowy błąd kanału (Telegram, SMS, push: timeout, 5xx, sieć) ⇒ ponowienie po 30 s, 1, 2 i 4 min (`next_attempt_at`, `attempts`) tylko do kanałów (przy push: urządzeń), które jeszcze nie dostały (`delivery.ch`, `delivery.tg`). Status końcowy dopiero po 5. próbie: `sent` (wszyscy), `partial` (część), `failed` (nikt), `skipped` (brak kanału, limit SMS). Kanał po błędzie trwałym (czat zablokował bota, numer odrzucony przez Twilio, ostatnie urządzenie push wygasło) jest wyłączany od razu, bez ponowień (`alert_channels.failed_at`), a odbiorca bez innego działającego kanału wyciszony.
- **Spóźnione alarmy**: jeśli przed ponowieniem epizod się skończył, zaczął się nowy albo ktoś kliknął „Zajmuję się” – alarm nie wychodzi (`last_error = episode_over`). Przyciski obsługuje równolegle pętla Telegrama, więc w trakcie wysyłki stan jest czytany ponownie przed każdym kolejnym odbiorcą i przed e-mailem: po „Zajmuję się” reszta nie dostaje alarmu ani e-maila, bez ponowień (kto już dostał, zostaje w `delivered`).
- **Cofnij**: w jednej transakcji zdejmuje potwierdzenie z `alert_state` i z `alert_log` (`acked_at` / `acked_by` → null, ślad w `undone_at` / `undone_by`) i dopisuje wiersz `alert_events` (`ack` / `undo` / `snooze`). Po eskalacji albo końcu epizodu zostaje „Nie da się już cofnąć” i historia się nie zmienia. Alarm testowy ma te same przyciski (także drzemkę), ale nie dostaje wiersza `alert_state`. Każde naciśnięcie jest w logu `info` (`telegram button`: kto, id alarmu, akcja, wynik, powód) – bez tokenu i bez treści wiadomości.
- **Kto dostał**: udana wysyłka dopisuje `alert_events` (`delivered`, odbiorca, `telegram`, `sms`, `push` albo `email`) i wiersz `alert_deliveries` (per odbiorca i kanał, push per urządzenie) w tej samej transakcji co `delivered` / `delivery`. „Zajmuję się” edytuje kopię alarmu u każdego odbiorcy z `delivery.chats` (`✋ <imię> zajmuje się od HH:MM`). „Cofnij” jest tylko na wiadomości osoby, która potwierdziła; u pozostałych zostaje sam „Otwórz wykres” albo nic. Cofnięcie przywraca przyciski na wszystkich kopiach. Krótka notka „X zajmuje się” idzie na kanały, które nie dostały kopii do edycji (czaty Telegrama bez kopii, urządzenia push, SMS tylko do tych, którzy dostali alarm SMS-em). Akcje z SMS, przycisku push i linku w e-mailu przyjmuje API, które nie ma nadawców: zapisuje je od razu (ponowienia stają), a edycje kopii i notki wysyła orchestrator z kolejki `alert_followups` w ticku `care` (krok `followups`).
- **Test z panelu** (`POST /v1/me/alerts/test`): proces z nadawcami (testy, tryb jednoprocesowy) zajmuje tylko ten wiersz (`rule=test`) tą samą dzierżawą co `flushAlerts` i wysyła go od razu, raz; pętla `care` nie wysyła go drugi raz. API nie ma nadawców, więc zostawia test w kolejce, a orchestrator wysyła go na wszystkie kanały w najbliższym ticku `care`. Prawdziwe alarmy dalej czekają na tick.
- **Epizod**: `alert_state.last_queued_at` wyznacza rytm ponowień alarmu (np. co 15 min przy bardzo niskim cukrze), `last_sent_at` = ostatnie dostarczenie; „koniec alarmu” dostaje tylko rodzina, do której alarm faktycznie dotarł. Następny alarm epizodu nie powstaje, póki poprzedni się ponawia.
- **E-mail bez danych zdrowotnych w bazie poczty**: `email_outbox.payload` alarmu to tylko `{ locale, alertId, link }` (e-mail odbiorcy: także `channelId`). Treść (imię osoby, wartość, strzałka) składa `alertMailPayload` w chwili wysyłki z `alert_log` i skrótu glukozy – tych samych danych, które panel pokazuje w historii i które purge kasuje z instancją. Alarm już usunięty ⇒ ogólna wiadomość „szczegóły w panelu”. Migracja 020 czyści tytuł i treść ze starych wierszy outboxu. Wiadomość nadal przechodzi przez dostawcę poczty (Resend) – to wymaga DPA (patrz „Znane ryzyka”, p. 5).

## Backup (`src/backup/`)

- Nocny (`BACKUP_HOUR_UTC`, domyślnie 02 UTC): dla każdej instancji `running`/`stopped` z bazą: `mongodump --archive --gzip` **tylko bazy tenanta, na jego danych uwierzytelniających** → `openssl enc -aes-256-cbc -pbkdf2 -iter 600000` (hasło `BACKUP_PASSPHRASE`) → S3 (`backups/<instanceId>/<czas>.archive.enc`), wiersz w `backups` z `sha256` niezaszyfrowanego dumpu.
  (Dlaczego openssl a nie age: brak dodatkowej binarki; format weryfikowalny standardowym narzędziem. Bez uwierzytelnienia integralności szyfrogramu – integralność sprawdza `sha256` przy restore.)
- Zatrzymane instancje: kopia tylko jeśli żadnej nie mają (dane się nie zmieniają).
- Retencja `BACKUP_RETENTION_DAYS` = 14; **zawsze zostaje najnowsza kopia instancji** (test). Zawieszony klient nie traci kopii do czasu purge.
- `restoreTest`/`ops/backup/restore-test.sh`: odszyfrowanie, weryfikacja `sha256`, `mongorestore` do **czystej, jednorazowej** instancji Mongo – nigdy do produkcyjnej. Test integracyjny używa fake'owego dumpera (round-trip szyfrowania, sha, retencja); prawdziwego `mongodump/mongorestore` **nie uruchamiano**.
- Do ustalenia: lokalizacja backupów poza QNAP (inny dysk / zewnętrzny S3) – kopia na tym samym sprzęcie nie chroni przed awarią sprzętu.

## Wymagania wdrożeniowe (lista kontrolna, nic z tego nie zostało wykonane)

1. DNS: wildcard `*.BASE_DOMAIN` + rekord `api.` / `app.`; token Cloudflare (DNS-01) dla Traefika; `ACME_EMAIL`.
2. Sekrety w `.env` (wzór `.env.example`): `JWT_SECRET` (≥32 znaki), `ENCRYPTION_KEY` (base64, 32 B), `BACKUP_PASSPHRASE`, `STRIPE_*`, hasła Postgres/Mongo/Redis.
3. Stripe: konto, ceny (`plans.stripe_price_id`), endpoint webhooka, przypięta wersja API (docs/WEBHOOKS.md).
4. `docker compose up` – **nie był uruchamiany**; `DOCKER_GID` hosta dla proxy.
5. `npm run migrate`, `seed`, `create-admin` (hasło + TOTP).
6. Obiekty S3/MinIO i bucket na backupy; wypróbować `restore-test.sh`.
7. Test obciążeniowy 30–50 instancji Nightscout na docelowym sprzęcie (weryfikacja założenia 192 MB i rezerwy).

## Dostęp do Dockera: `docker-guard`

Orchestrator **nie dostaje surowego socketu**. Rozmawia z własnym proxy polityk (`src/infra/docker-guard.ts`, kontener `docker-socket-proxy`), bo gotowe proxy (Tecnativa) filtrują po ścieżce/metodzie, nie po etykiecie ani treści `create`.
Polityka deny-by-default (34 testy jednostkowe): dozwolone tylko `_ping`, `version`, lista/inspekcja kontenerów z `saas=true`, `create` z nazwą `ns-<subdomena>` i ciałem spełniającym politykę (obraz `nightscout/cgm-remote-monitor*`, sieć `ns-saas`, limit pamięci ≤ 512 MB,
brak privileged / bindów / urządzeń / portów / cap_add / host-network/pid/ipc), `start|stop|restart` i `DELETE` tylko dla `saas=true`. Wszystko inne (exec, logs, images, volumes, networks, build…) ⇒ 403.
Ograniczenia: to własny kod (wymaga przeglądu bezpieczeństwa); ochrona zależy od tego, że sieć `backend` jest `internal` i tylko orchestrator ma dostęp; TOCTOU między sprawdzeniem etykiety a akcją jest akceptowane (etykietę ustawia tylko sam proxy przy create).

Traefik używa osobnego proxy **tylko-do-odczytu** (`wollomatic/socket-proxy:1.13.1`; flagi `-allowfrom`, `-allowGET`, `-allowHEAD`, `-listenip` sprawdzone w README projektu, ale kontener **nie był uruchomiony**).

## Znane ryzyka

1. **Traefik przez proxy ro widzi ENV kontenerów** (`/containers/{id}/json`), a więc `API_SECRET` i URI Mongo klientów. Traefik jest zaufanym komponentem w sieci wewnętrznej, ale to rozszerza powierzchnię ataku. Alternatywa (zaimplementowana: `TRAEFIK_MODE=file`, `src/infra/traefik-file.ts`, opis: `deploy/staging/TEST-MODE-QNAP.md`, niesprawdzona z prawdziwym Traefikiem): Traefik z file providerem (konfiguracja routerów generowana przez orchestrator) – wymaga zmiany.
2. **Pojedynczy węzeł / pojedynczy Mongo**: awaria = niedostępność wszystkich instancji; backup nocny ⇒ RPO do 24 h.
3. Jeden współdzielony Mongo dla tenantów (izolacja użytkownikiem `readWrite` na jednej bazie, nie osobnym procesem); limit pamięci WiredTiger 1 GB może być za mały przy dziesiątkach aktywnych instancji – do zmierzenia.
4. Wersja Nightscouta: `NS_IMAGE` musi być przypięty do tagu wersji albo digestu – przy `NODE_ENV=production` brak tagu lub `:latest` zatrzymuje start (wyjątek: `ALLOW_UNPINNED_NS_IMAGE=true`). Domyślna wartość w kodzie (`:latest`) zostaje tylko dla dev/testów.
5. Dane zdrowotne (glukoza) = szczególna kategoria danych (RODO art. 9): potrzebne DPA z dostawcami, DPIA, polityka retencji/transferów; **poza zakresem kodu**.
6. Poczta: jest `ResendMailer` (API Resend, `RESEND_API_KEY` + `MAIL_FROM`; testy z podstawionym `fetch`, **nigdy nie wysłał prawdziwego maila**). Bez klucza maile tylko trafiają do logu (`LoggingFakeMailer`). Alternatywa SMTP nie jest zaimplementowana.
