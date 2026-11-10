# 09: ROLLBACK (tylko przy problemie po wdrożeniu): tag rollback -> :staging i :testmode, odtworzenie samych api i orchestrator.
# Nie rusza bazy ani innych usług. Migracje nowego kodu zostają w bazie, więc PRZED zmianą tagów skrypt porównuje je z migracjami obu obrazów
# rollback (AUD-128): migracja, której obraz rollback nie zna, a w ZGODNOSC_MIGRACJI jest niezgodna albo nie ma jej wcale, zatrzymuje cofnięcie
# (STOP bez docker tag i bez up, z opisem i krokami ręcznymi). Świadome obejście dopiero po tych krokach: ROLLBACK_UNSAFE_ACK=043,056 (numery
# migracji, każda blokująca). Błąd odczytu bazy albo obrazu = STOP zawsze. Opis: README.md › Cofnięcie.
# Wspólny początek (skrypt jest samowystarczalny, bo biegnie przez: ssh krzymaz@ADRES "ZMIENNE sh -s" < plik).
# Całość w funkcji main wywoływanej z </dev/null: powłoka parsuje całą funkcję przed wykonaniem, więc polecenia czytające stdin
# (np. docker compose exec -T w backup-db.sh) nie zjedzą reszty skryptu podawanego przez: ssh ... sh -s < plik. Tabela i funkcje niżej tylko się definiują.

# Zgodność wstecz migracji: czy obraz SPRZED migracji działa poprawnie na bazie z nią i z danymi zapisanymi już przez nowy kod (alarmy, płatności,
# logowanie, adresaci alarmów). Jedna linia: plik, zgodna|niezgodna, powód (uzasadnienie: README.md › Cofnięcie). Tabela leży w skrypcie, bo skrypt
# biega z klona operatora przez ssh (plik obok nie dotarłby na QNAP-a), a ocena dotyczy STAREGO kodu i może się zmienić po zbudowaniu obrazu.
# Nową migrację dopisz tu i do README w tym samym PR-ze (pilnuje tego test/unit/rollback-step.test.ts); migracja bez wpisu zatrzymuje cofnięcie
# jak niezgodna. W tekście bez apostrofu (kończy napis).
ZGODNOSC_MIGRACJI='
031_ice_card.sql zgodna nowa tabela; po powrocie: karta ICE osoby usuniętej w czasie cofnięcia zostaje (stary purge jej nie kasuje)
032_meds_readings.sql zgodna nowe tabele; po powrocie: leki i pomiary osoby usuniętej w czasie cofnięcia zostają (stary purge ich nie kasuje)
033_modes.sql zgodna nowe tabele i kolumny NULL; w czasie cofnięcia tryby nie działają (progi z ustawień osoby, bardzo niski bez zmian)
035_payment_invoice_links.sql zgodna kolumny NULL; płatności z czasu cofnięcia nie mają linku do faktury
036_onboarding.sql zgodna nowa tabela
037_regions.sql zgodna kolumna z domyślną eu-central; klucze obce spełnione, dopóki instancje powstają na tym samym hoście
041_locale_model.sql zgodna kolumny NULL albo z domyślną; stary kod zapisuje locale en, pl albo de, a tag en-US czyta jak en
042_push_subscriptions.sql zgodna nowa tabela
043_alert_channels.sql niezgodna odbiorca bez działającego czatu: telegram_send_failed blokuje powtórzenia reguły ok. 7,5 min, a 403 wyłącza całego odbiorcę
044_glucose_stream.sql zgodna nowa tabela; stary kod pobiera odczyty odpytywaniem
045_alert_state_routed_fk.sql zgodna klucz obcy ON DELETE SET NULL usuwa ścieżkę awarii AUD-005, nie dodaje nowej
046_previous_provider_sub.sql zgodna kolumna NULL; w czasie cofnięcia nie działa poprawka AUD-003 (zdarzenia zastąpionej subskrypcji)
047_payment_in_flight.sql zgodna kolumny NULL; w czasie cofnięcia nie działa poprawka AUD-004 (zamówienie z wpłatą w drodze może wygasnąć)
048_email_verification.sql zgodna kolumna NULL i nowa tabela; konto bez potwierdzenia nie ma osób; po powrocie konta z czasu cofnięcia potwierdzają adres
049_glucose_stage_errors.sql zgodna kolumny NULL
050_alert_ack_expiry.sql zgodna kolumna NULL; w czasie cofnięcia „Zajmuję się” nie wygasa (AUD-007), po powrocie takie potwierdzenia od razu wygasają
052_alert_followups_resolved.sql zgodna stary kod kończy wiersze resolved bez edycji i bez powiadomień (notify=false)
055_sms_limit_notices.sql zgodna nowa tabela; w czasie cofnięcia brak powiadomienia o wyczerpanym limicie SMS
056_alert_channel_verification.sql niezgodna stary kod wysyła alarmy na niepotwierdzone kanały e-mail i SMS (AUD-006)
057_email_verification_code.sql zgodna kolumny NULL albo z domyślną
058_provider_cancellations.sql niezgodna stary kod nie wykonuje kolejki provider_cancellations: otwarte zlecenia czekają (w czasie cofnięcia klient po RODO, purge albo nieudanym zakładaniu może zostać obciążony, a purge po RODO nie czeka na anulowanie), a subskrypcji wstrzymanej przez nowy kod nie wznawia po udanym ponowieniu zakładania
061_instance_reconcile_failures.sql zgodna stary kod nie czyta ani nie zapisuje reconcile_failures i reconcile_failed_at; sweep starego kodu znowu dokłada rec-sweep-<id>-<minuta>; po powrocie na nowy kod licznik liczy dalej, a udany reconcile go zeruje
068_share_pin_escalation.sql zgodna stary kod nie czyta nowych kolumn; linki z 6-cyfrowym PIN-em zapisane przez nowy kod są dla niego nieotwieralne (przyjmuje tylko 4 cyfry, więc każda próba to zły PIN, link jest zamknięty a nie otwarty), zablokowany link wraca do zwykłych 5 prób na 15 min, a oczekujący w kolejce mail share_pin_blocked wyjdzie jako wiadomość bez treści (sam temat z nazwą marki); właściciel odwołuje taki link i tworzy nowy
069_app_devices.sql zgodna nowa tabela; stary kod jej nie czyta i nie zna tras /v1/app/*, więc w czasie cofnięcia aplikacja na telefonie nie pobierze danych ani nie odświeży sesji (404 i 401 unauthorized), ale nie traci logowania; po powrocie telefony działają dalej bez ponownego logowania
070_app_live_token.sql zgodna kolumny NULL; stary kod ich nie czyta i nie zna GET /v1/app/live, więc w czasie cofnięcia stałe powiadomienie i widżet telefonu pokazują brak połączenia, a aplikacja działa; po powrocie podgląd wraca sam bez ponownego włączania
071_app_device_status.sql zgodna kolumny NULL; stary kod ich nie czyta i nie zna GET /v1/me/devices, więc w czasie cofnięcia panel nie pokazuje telefonów, a test na telefon nie działa; po powrocie wszystko wraca bez zmian w danych
072_alert_mute_app_edit.sql zgodna szerszy CHECK następstw i kolumna z domyślnym true; stary kod nie zna akcji mute (wyciszony epizod traktuje jak drzemkę do końca epizodu, w historii panelu wpis mute wygląda jak drzemka) i nie czyta app_alerts_edit; po powrocie wszystko działa bez zmian w danych
073_sms_fallback.sql zgodna kolumny z domyślnymi wartościami i szerszy CHECK; stary kod nie zna SMS-a zapasowego, więc SMS-y czekające (waiting) w czasie cofnięcia nie wychodzą (alarm doszedł na telefon), a panel pokazuje je bez opisu; po powrocie nowy kod wysyła te, których alarm nadal trwa
074_app_pairing_codes.sql niezgodna stary kod nie zna roli telefonu opiekuna: sesja telefonu sparowanego kodem dostałaby u niego całe /v1/me* jak właściciel (ustawienia, płatności, numery rodziny), a alarmów na telefony opiekunów i tak nie wysyła
075_ml_preview.sql zgodna kolumny NULL; stary kod ich nie czyta, nie liczy podglądu prognozy AI i nie zna /v1/me/ml-preview, więc w czasie cofnięcia karta prognozy w aplikacji znika; ustawienie mlPreview w instances.settings zostaje i po powrocie podgląd wraca sam
076_aaps_wait_reason.sql zgodna kolumna NULL; stary kod jej nie czyta i nie zna waiting_resources, więc w czasie cofnięcia strona znowu widzi queued; kolejka, backoff i kod 75 działają jak dotąd; po powrocie pole wait_reason jest na miejscu
'

# Kroki ręczne przed cofnięciem: ten sam warunek w SELECT (zapisz id) i w UPDATE; po powrocie na nowy kod włączasz dokładnie zapisane id.
# test/integration/rollback-manual-steps.test.ts wykonuje te zapytania dosłownie (z wyjścia skryptu) na schemacie ze wszystkimi migracjami.
# 043: odbiorca, któremu stary kod nie dośle Telegrama: bez czatu (chat_id NULL) albo z kanałem Telegram wyłączonym lub z błędem trwałym (na 403
#      stary kod wyłącza CAŁEGO odbiorcę, więc po powrocie osoba straciłaby też SMS i push). Odbiorca z samym chat_id, bez kanału, zostaje włączony.
W043="r.enabled AND (r.chat_id IS NULL OR EXISTS (SELECT 1 FROM alert_channels c WHERE c.recipient_id = r.id AND c.kind = 'telegram' AND c.address = r.chat_id AND (NOT c.enabled OR c.failed_at IS NOT NULL)))"
# 056: włączony kanał e-mail albo SMS, na który nowy kod nie wysyła (alert-channels.ts verifiedChannelSql): niepotwierdzony i poza ważnym okresem przejściowym.
W056="c.enabled AND c.kind IN ('sms', 'email') AND c.verified_at IS NULL AND NOT (c.verify_grace AND (c.verify_deadline IS NULL OR c.verify_deadline > now()))"
# 074: żywy telefon opiekuna (B8); po powrocie wraca tylko ten, którego instalacja nie zalogowała się w międzyczasie na nowo (indeks żywych install_id)
W074="d.role = 'caregiver' AND d.revoked_at IS NULL"

say() { printf '%s\n' "$*"; }
# klasa migracji z tabeli: zgodna | niezgodna | pusto (brak wpisu); powód = reszta linii
klasa() { printf '%s\n' "$ZGODNOSC_MIGRACJI" | awk -v m="$1" '$1 == m { print $2 }'; }
powod() { printf '%s\n' "$ZGODNOSC_MIGRACJI" | awk -v m="$1" '$1 == m { sub(/^[^ ]+ [^ ]+ /, ""); print }'; }
# czy numer migracji $1 (NNN_nazwa.sql) jest wśród numerów $2 (rozdzielone spacją). Osobna funkcja, bo case wewnątrz $( ) psuje parser bash 3.2 (QNAP).
potwierdzona() { case " $2 " in *" ${1%%_*} "*) return 0 ;; esac; return 1; }
# linie listy $1, których nie ma w liście $2 (porównanie całych linii, bez pustych)
brakujace() { printf '%s\n' "$1" | while IFS= read -r x; do [ -n "$x" ] || continue; printf '%s\n' "$2" | grep -qxF -- "$x" || printf '%s\n' "$x"; done; }

# co zrobi stary kod i kroki ręczne dla migracji, która blokuje cofnięcie
kroki() {
  case "$1" in
    043_alert_channels.sql)
      say "  Stary kod zna tylko Telegram i e-mail konta. Odbiorca bez działającego czatu (właściciel z push, osoba z samym SMS albo e-mailem) daje"
      say "  telegram_send_failed: alarm dochodzi do reszty, ale wiersz wisi 5 prób (ok. 7,5 min) i blokuje powtórzenia tej reguły. Na czat z blokadą"
      say "  bota (403) stary kod wyłącza całego odbiorcę, więc po powrocie osoba nie dostałaby też SMS ani push. Push i SMS w czasie cofnięcia nie działają."
      say "  Przed cofnięciem (zapisz wypisane id):"
      say "    SELECT r.id FROM alert_recipients r WHERE $W043;"
      say "    UPDATE alert_recipients r SET enabled = false WHERE $W043;"
      say "  Po powrocie na nowy kod:"
      say "    UPDATE alert_recipients SET enabled = true WHERE id IN (<zapisane id>);"
      ;;
    056_alert_channel_verification.sql)
      say "  Stary kod wysyła alarm (imię osoby i cukier) na każdy włączony kanał e-mail i SMS, także niepotwierdzony, a nowy kod czeka na potwierdzenie"
      say "  adresu (AUD-006). Bez tego kroku dane rodziny mogą trafić pod cudzy adres (literówka)."
      say "  Przed cofnięciem (zapisz wypisane id):"
      say "    SELECT c.id FROM alert_channels c WHERE $W056;"
      say "    UPDATE alert_channels c SET enabled = false WHERE $W056;"
      say "  Po powrocie na nowy kod:"
      say "    UPDATE alert_channels SET enabled = true WHERE id IN (<zapisane id>);"
      ;;
    074_app_pairing_codes.sql)
      say "  Stary kod nie zna roli telefonu opiekuna (B8): sesja telefonu babci albo drugiego rodzica sparowanego kodem dostałaby u niego całe /v1/me*"
      say "  jak właściciel (ustawienia, płatności, numery rodziny). Alarmów na telefony opiekunów stary kod i tak nie wysyła (SMS, Telegram i e-mail"
      say "  tych osób działają dalej). Przed cofnięciem telefony opiekunów zostają zawieszone; aplikacja, która w czasie cofnięcia zapyta serwer, wyloguje się"
      say "  i po powrocie potrzebuje nowego kodu z panelu, pozostałe wracają same."
      say "  Przed cofnięciem (zapisz wypisane id):"
      say "    SELECT d.id FROM app_devices d WHERE $W074;"
      say "    UPDATE app_devices d SET revoked_at = now(), revoked_reason = 'rollback' WHERE $W074;"
      say "  Po powrocie na nowy kod:"
      say "    UPDATE app_devices d SET revoked_at = NULL, revoked_reason = NULL WHERE d.id IN (<zapisane id>) AND NOT EXISTS (SELECT 1 FROM app_devices x WHERE x.install_id = d.install_id AND x.revoked_at IS NULL);"
      ;;
    058_provider_cancellations.sql)
      say "  Stary kod nie wykonuje kolejki provider_cancellations (anulowanie, wstrzymanie i wznowienie pobierania u Stripe, PR-14). Otwarte zlecenia"
      say "  czekają, więc w czasie cofnięcia klient po RODO, purge albo nieudanym zakładaniu może zostać obciążony, a purge po RODO nie czeka na anulowanie."
      say "  Pobierania wstrzymanego przez nowy kod stary kod nie wznawia. Zwykle otwartych zleceń jest zero (kolejka kończy je w ciągu minut)."
      say "  Przed cofnięciem: każde wypisane zlecenie wykonaj w Dashboardzie Stripe (cancel = anuluj od razu, pause = Pause payment collection z Void"
      say "  invoices, resume = Resume payment collection). UPDATE jest opcjonalny: bez niego nowy kod po powrocie wykona te zlecenia sam."
      say "    SELECT id, subscription_id, provider_sub_id, action, reason, attempts, last_error FROM provider_cancellations WHERE status <> 'done' ORDER BY id;"
      say "    UPDATE provider_cancellations SET status = 'done', done_at = now(), last_error = 'recznie w Stripe przed cofnieciem' WHERE status <> 'done';"
      say "  Po powrocie na nowy kod: cztery INSERT-y i zapytanie kontrolne z README.md › Cofnięcie (058)."
      ;;
    *)
      if [ -z "$(klasa "$1")" ]; then
        say "  Brak wpisu w ZGODNOSC_MIGRACJI (repo starsze niż wdrożony kod albo migracja dopisana bez klasyfikacji): nie wiadomo, co zrobi stary kod."
        say "  Sprawdź backend/migrations/$1 w aktualnym repo i README.md › Cofnięcie; obejście numerem migracji dopiero po tej ocenie."
      else
        say "  $(powod "$1"). Kroki: README.md › Cofnięcie."
      fi
      ;;
  esac
}

# AUD-128: migracje bazy, których nie zna któryś z obrazów rollback. 0 = można cofać, 1 = STOP (opis wypisany, nic nie zmienione).
sprawdz_migracje() {
  t=$1
  say "=== migracje: baza a obrazy rollback :$t (przed zmianą tagów)"
  # stan bazy tym samym odczytem co w 01 i 06; błąd psql zostaje na ekranie
  db=$(docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -Atc "SELECT name FROM schema_migrations ORDER BY name"); rc=$?
  db=$(printf '%s\n' "$db" | grep -v '^[[:space:]]*$')
  if [ "$rc" -ne 0 ] || [ -z "$db" ]; then
    say "STOP: nie odczytałem migracji z bazy (psql kod $rc, pusty wynik albo błąd wyżej). Nie cofam na ślepo: bez tego nie wiadomo, czy stary kod zadziała na tej bazie. Nic nie zmieniłem."
    return 1
  fi
  say "baza: liczba migracji $(printf '%s\n' "$db" | wc -l | tr -d ' '), ostatnia $(printf '%s\n' "$db" | LC_ALL=C sort | tail -1)"
  nieznane=''
  for img in glucohost-backend glucohost-orchestrator; do
    # migracje obrazu (MIGRATIONS_DIR = /app/dist/migrations): bez sieci i bez zapisu, wzorem sprawdzenia na sucho w 05
    zna=$(docker run --rm --network none --entrypoint ls "$img:$t" dist/migrations); rc=$?
    zna=$(printf '%s\n' "$zna" | grep '\.sql$')
    if [ "$rc" -ne 0 ] || [ -z "$zna" ]; then
      say "STOP: nie odczytałem migracji z obrazu $img:$t (docker run kod $rc, brak plików .sql albo błąd wyżej). Nie cofam na ślepo. Nic nie zmieniłem."
      return 1
    fi
    say "$img:$t: liczba migracji $(printf '%s\n' "$zna" | wc -l | tr -d ' '), ostatnia $(printf '%s\n' "$zna" | LC_ALL=C sort | tail -1)"
    # zbiór, nie „najwyższy numer”: numeracja ma luki, a migracje bywały scalane nie po kolei (040, 041 i 043 po 042)
    nieznane=$(printf '%s\n%s\n' "$nieznane" "$(brakujace "$db" "$zna")" | grep -v '^$' | LC_ALL=C sort -u)
  done
  if [ -z "$nieznane" ]; then
    say "obrazy rollback znają wszystkie migracje bazy"
    return 0
  fi
  say "migracje w bazie, których obraz rollback nie zna (co zrobi na nich stary kod):"
  printf '%s\n' "$nieznane" | while IFS= read -r m; do k=$(klasa "$m"); p=$(powod "$m"); say "  $m: ${k:-BRAK WPISU} – ${p:-nie wiadomo, co zrobi stary kod}"; done
  blok=$(printf '%s\n' "$nieznane" | while IFS= read -r m; do [ "$(klasa "$m")" = zgodna ] || printf '%s\n' "$m"; done)
  if [ -z "$blok" ]; then
    say "wszystkie zgodne wstecz: cofam (uwagi wyżej dotyczą czasu cofnięcia i powrotu na nowy kod)"
    return 0
  fi
  # najpierw same cyfry, przecinki i spacje (bez znaków, które powłoka rozwinęłaby w nazwy plików), potem każdy numer NNN
  case "${ROLLBACK_UNSAFE_ACK:-}" in
    *[!0-9,\ ]*) say "STOP: ROLLBACK_UNSAFE_ACK ma „$ROLLBACK_UNSAFE_ACK”, a przyjmuje tylko numery migracji NNN po przecinku (np. 043,056). Nic nie zmieniłem."; return 1 ;;
  esac
  ack=$(printf '%s' "${ROLLBACK_UNSAFE_ACK:-}" | tr ',' ' ')
  for n in $ack; do
    case "$n" in
      [0-9][0-9][0-9]) ;;
      *) say "STOP: ROLLBACK_UNSAFE_ACK ma „$n”, a przyjmuje tylko numery migracji NNN po przecinku (np. 043,056). Nic nie zmieniłem."; return 1 ;;
    esac
  done
  numery=$(printf '%s\n' "$blok" | sed 's/_.*//' | tr '\n' ',' | sed 's/,$//')
  brak=$(printf '%s\n' "$blok" | while IFS= read -r m; do potwierdzona "$m" "$ack" || printf '%s\n' "$m"; done)
  if [ -z "$brak" ]; then
    say "UWAGA: świadome obejście ROLLBACK_UNSAFE_ACK=$ROLLBACK_UNSAFE_ACK dla: $(printf '%s\n' "$blok" | tr '\n' ' ')– cofam."
    say "Kroki ręczne przed cofnięciem miały być już wykonane. Po powrocie na nowy kod wykonaj kroki „po powrocie” (README.md › Cofnięcie)."
    return 0
  fi
  say "STOP: cofnięcie na :$t przywróciłoby kod, który na tej bazie działa źle. Nic nie zmieniłem (bez docker tag i bez up)."
  printf '%s\n' "$brak" | while IFS= read -r m; do say "--- $m"; kroki "$m"; done
  say "Zapytania wykonaj w bazie stosu (zapisz wypisane id: po powrocie na nowy kod włączysz dokładnie te):"
  say "  ssh -t \$Q DOCKER_CONFIG=$DOCKER_CONFIG /share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker exec -it glucohost-staging-postgres-1 psql -U glucohost -d glucohost"
  say "Dopiero po krokach ręcznych świadome obejście (wymień każdą blokującą migrację):"
  say "  ssh -o ServerAliveInterval=30 \$Q \"ROLLBACK_UNSAFE_ACK=$numery sh -s\" < \$R/09-rollback.sh"
  return 1
}

main() {
  export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
  ST=${ST:-/share/Container/glucohost-staging/backend/deploy/staging}
  SD=${SD:-/share/Container/glucohost-test/deploy-state}
  mkdir -p "$SD"
  # Container Station nie pozwala temu kontu zapisać konfiguracji dockera (permission denied przy compose up/build): własny DOCKER_CONFIG.
  export DOCKER_CONFIG=${DOCKER_CONFIG:-$SD/dockercfg}; mkdir -p "$DOCKER_CONFIG"
  # Ta sama lista czterech plików compose co działający stos (z etykiety kontenera), profil real-deps.
  DC="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file $ST/.env.staging --profile real-deps"
  # Traefik jako jedyne proxy (../TRAEFIK-ONLY-QNAP.md): po przełączeniu api stoi też w sieci edge, więc nakładka musi być w tej liście. Bez pliku-znacznika lista bez zmian.
  if [ -f "$ST/traefik-only.enabled" ]; then DC="$DC -f $ST/docker-compose.traefik-only.yml"; echo "compose: + docker-compose.traefik-only.yml (traefik-only.enabled)"; fi
  cd "$ST" || exit 1
  T=$(cat "$SD/tag-rollback" 2>/dev/null)
  [ -n "$T" ] || { echo "STOP: brak tagu rollback w $SD/tag-rollback"; exit 1; }
  docker image inspect glucohost-backend:$T glucohost-orchestrator:$T >/dev/null 2>&1 || { echo "STOP: brak obrazów :$T"; exit 1; }
  sprawdz_migracje "$T" || exit 1
  docker tag glucohost-backend:$T glucohost-backend:staging
  docker tag glucohost-orchestrator:$T glucohost-orchestrator:testmode
  $DC up -d --no-deps api orchestrator 2>&1
  echo "rollback: compose up kod $?"
  i=0
  while [ $i -lt 120 ]; do
    a=$(docker inspect glucohost-staging-api-1 --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' 2>/dev/null)
    o=$(docker inspect glucohost-staging-orchestrator-1 --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' 2>/dev/null)
    [ "$a" = healthy ] && [ "$o" = healthy ] && break
    i=$((i+1)); sleep 3
  done
  echo "po rollbacku, po $((i*3)) s: api=$a orchestrator=$o"
  # Po odtworzeniu api nginx (kontener web) może trzymać stary adres IP api i zwracać 502: compose odtwarza api i orchestrator równolegle i ich adresy
  # w sieci stosu mogą się zamienić. Łagodne przeładowanie konfiguracji (nginx -s reload) wymusza ponowne rozwiązanie nazwy api. Kontener web NIE jest
  # restartowany, trwające połączenia nie są przerywane.
  echo "=== nginx (web) -> api po odtworzeniu"
  if docker exec glucohost-staging-web-1 wget -q -O /dev/null http://127.0.0.1/healthz 2>/dev/null; then
    echo "nginx widzi api (200), przeładowanie niepotrzebne"
  else
    echo "nginx trzyma stary adres api (błąd proxy): nginx -s reload w kontenerze web (bez restartu kontenera)"
    docker exec glucohost-staging-web-1 nginx -t 2>&1 | cut -c1-160
    docker exec glucohost-staging-web-1 nginx -s reload 2>&1 | cut -c1-160
    sleep 3
    printf '/healthz przez nginx po przeładowaniu: '; docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz 2>&1 | head -c 120; echo
    printf '/readyz przez nginx po przeładowaniu: '; docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/readyz 2>&1 | head -c 160; echo
  fi
}
main </dev/null
