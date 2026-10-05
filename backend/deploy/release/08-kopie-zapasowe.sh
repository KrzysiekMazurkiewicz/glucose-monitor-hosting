# 08: KONTENER KOPII ZAPASOWYCH: wymiana kontenera `glucohost-backup` na wersję z kandydata wydania (skrypty backup-dr: kopia całego środowiska
# razem z katalogiem stosu, status elementów w manifeście, restore.sh). Compose i .env kontenera nie są zgadywane: skrypt porównuje je z repo
# i zatrzymuje się (STOP), gdy docker-compose.yml się różni albo Dockerfile zmienia się poza komentarzami.
#
# Tryby (MODE):
#   deploy    (domyślny) sprawdzenia, kopia konfiguracji, tag poprzedniego obrazu, wymiana plików, budowa, kontrola obrazu, wdrożenie, kopia próbna.
#   verify    tylko odczyt: stan kontenera i manifestu. Z RUN_NOW=1 dodatkowo zleca jedną kopię (jak przycisk w panelu).
#   rollback  powrót do poprzedniego obrazu i plików z kopii konfiguracji (punkt powrotu zapisał tryb deploy w $SD/backup-step-rollback.txt).
# Wymaga w trybie deploy: SHA=<7 znaków commita> oraz COPY=<katalog backend/ rozpakowanej kopii na QNAP-ie> (powstaje przez 00-wgraj-kopie.sh).
# Nigdy nie rusza: .env kontenera, secrets/, state/, work/, private/, logs/, docker-compose.yml, requests/ (poza jednym plikiem run-now.json)
# ani innych kontenerów. Nie czyta ani nie wypisuje wartości sekretów (z manifestu i logów wypisuje tylko stan i nazwy).
# Kody wyjścia: 0 dobrze; 1 STOP (warunek wstępny, nic nie zostało zmienione albo zostało cofnięte); 2 po wdrożeniu coś nie działa (rozważ MODE=rollback);
#   3 kopia próbna nie skończyła się w limicie czasu (sprawdź później: MODE=verify).
# Zmienne opcjonalne: BC (katalog compose kontenera, domyślnie z etykiety działającego kontenera), SD (katalog stanu), MIN_FREE_BACKUP_MB (10000),
#   MIN_FREE_DOCKER_MB (3000), LOCK_TRIES (6) i LOCK_WAIT (10 s), HEALTH_TRIES (50) i HEALTH_POLL_S (3 s), BACKUP_TRIES (90) i POLL_S (10 s),
#   HM_NOW (tylko testy: udawana godzina GGMM).
#
# Użycie (z komputera z klonem repo, ssh po kluczu bez hasła):
#   ssh -o ServerAliveInterval=30 krzymaz@ADRES "SHA=abc1234 COPY=/share/Container/glucohost-test/release-abc1234/backend sh -s" < 08-kopie-zapasowe.sh
#   ssh krzymaz@ADRES "MODE=verify sh -s" < 08-kopie-zapasowe.sh
#   ssh -o ServerAliveInterval=30 krzymaz@ADRES "MODE=rollback sh -s" < 08-kopie-zapasowe.sh
#
# Wspólny początek (skrypt jest samowystarczalny, bo biegnie przez: ssh krzymaz@ADRES "ZMIENNE sh -s" < plik).
# Całość wykonuje się z funkcji main wywoływanej z </dev/null: polecenia czytające stdin nie zjedzą reszty skryptu podawanego przez: ssh ... sh -s < plik.
# shellcheck shell=sh disable=SC2016,SC2086

CT=glucohost-backup
# Konfiguracja kontenera kopii objęta kopią zapasową i wymianą. Nigdy: .env, secrets/, state/, work/, private/, requests/, logs/.
CFG_FILES="docker-compose.yml Dockerfile .dockerignore README.md backup.env.example manifest.json docker-compose.extra.yml"
CFG_DIRS="scripts secrets.example"

say() { printf '%s\n' "$*"; }
stop() { say "STOP: $*"; exit 1; }

# Linie wyglądające na sekret (hasło, token, klucz API w postaci nazwa=wartość) nie trafiają na ekran. Kontener sam czyści logi i manifest, to drugi bezpiecznik.
mask() {
  while IFS= read -r l; do
    case "$l" in
      *[Pp][Aa][Ss][Ss]*=*|*[Tt][Oo][Kk][Ee][Nn]*=*|*[Ss][Ee][Cc][Rr][Ee][Tt]*=*|*[Aa][Pp][Ii][_-][Kk][Ee][Yy]*=*) say "(linia ukryta: wygląda na sekret)" ;;
      *) printf '%s\n' "$l" ;;
    esac
  done
}

# Wolne miejsce w MB na systemie plików ścieżki (0, gdy nie da się ustalić).
free_mb() { { df -Pk "$1" 2>/dev/null || df -k "$1" 2>/dev/null; } | awk 'NR>1 {v=$4} END {print int(v/1024)}'; }

# Pliki identyczne (oba istnieją i mają tę samą sumę SHA-256).
same() { [ -f "$1" ] && [ -f "$2" ] && [ "$(sha256sum 2>/dev/null < "$1")" = "$(sha256sum 2>/dev/null < "$2")" ]; }

ct_fmt() { docker inspect "$CT" --format "$1" 2>/dev/null; }
ct_state() { ct_fmt '{{.State.Status}}'; }
ct_health() { ct_fmt '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}'; }
ct_image_id() { ct_fmt '{{.Image}}'; }
img_id() { docker image inspect "$1" --format '{{.Id}}' 2>/dev/null; }
# Odczyt manifestu przez jq z wnętrza kontenera (na QNAP-ie nie ma jq). Manifest nie zawiera sekretów z założenia projektu.
mf() { docker exec "$CT" jq -r "$1" /ctl/state/manifest.json 2>/dev/null; }

sf_get() { grep "^$1=" "$STATE_FILE" 2>/dev/null | head -n 1 | cut -d= -f2-; }

# 0 = blokada przebiegu wolna (nikt nie robi kopii), 1 = zajęta po wszystkich próbach, 2 = nie da się sprawdzić.
# Zlecenia panelu zajmują blokadę na chwilę co minutę, dlatego kilka prób w odstępach.
lock_free() {
  k=0
  while [ "$k" -lt "${LOCK_TRIES:-6}" ]; do
    docker exec "$CT" flock -n -E 86 /ctl/state/run.lock true >/dev/null 2>&1; rc=$?
    [ "$rc" -eq 0 ] && return 0
    [ "$rc" -eq 86 ] || { say "nie udało się sprawdzić blokady przebiegu (kod $rc)"; return 2; }
    k=$((k + 1))
    [ "$k" -lt "${LOCK_TRIES:-6}" ] && sleep "${LOCK_WAIT:-10}"
  done
  return 1
}

wait_healthy() {
  t0=$(date +%s); k=0
  while [ "$k" -lt "${HEALTH_TRIES:-50}" ]; do
    if [ "$(ct_health)" = healthy ]; then say "healthy po $(( $(date +%s) - t0 )) s"; return 0; fi
    k=$((k + 1)); sleep "${HEALTH_POLL_S:-3}"
  done
  say "brak stanu healthy po $(( $(date +%s) - t0 )) s (stan: $(ct_state) / $(ct_health))"
  return 1
}

# Logi kontenera: tylko linie z error/fatal/warn/fail, bez linii podobnych do sekretów, obcięte.
show_logs() { docker logs --tail "${1:-60}" "$CT" 2>&1 | grep -iE 'error|fatal|warn|fail' | mask | cut -c1-200 | tail -n 15; }

# Podsumowanie manifestu: tylko stan i nazwy (komponenty mają krótkie stałe opisy, błędy są oczyszczone przez kontener).
show_manifest() {
  say "--- ostatni przebieg"
  mf '(.last_run // {}) | "status: \(.status // "-"), rodzaj: \(.kind // "-"), start: \(.started_utc // "-"), koniec: \(.finished_utc // "-"), czas: \(.duration_s // "-") s, snapshot: \(.snapshot_id // "-"), uwagi: \(.error // "-")"' | mask | cut -c1-300
  say "--- nośniki"
  mf '(.storage // {}) | "dysk zewnętrzny: \(.external_disk // "-"), kopia poza urządzeniem: \(.offsite // .google_drive // "-")"'
  say "--- elementy kopii (components)"
  mf '(.components // {}) | if length == 0 then "(brak pola components: ostatnia kopia biegła na starych skryptach)" else (to_entries[] | "  \(.key): \(.value.status // "-") (ostatni ok: \(.value.last_ok_utc // "-"))\(if .value.detail then " - " + .value.detail else "" end)") end' | mask | cut -c1-260
  say "--- alarmy i błędy"
  mf '"alarmy: \((.alarms // []) | join(", ") | if . == "" then "brak" else . end), błędy w manifeście: \((.errors // []) | length)"'
  mf '(.errors // [])[-3:][] | "  błąd \(.time_utc // "-") etap \(.stage // "-"): \(.error // "-")"' | mask | cut -c1-260
  say "--- dwie najnowsze kopie na dysku"
  mf '(.backups // [])[0:2][] | "  \(.id // "-") z \(.time_utc // "-"), rodzaj \(.kind // "-"), przetworzono \((.size_bytes // 0) / 1048576 | floor) MB"'
}

# Zabezpieczenie: do kopiowania nigdy nie trafia nic z listy zakazanych (tajne albo żywe dane kontenera).
guard_item() {
  case "$1" in
    .env|.env.*|secrets|secrets/*|state|state/*|work|work/*|private|private/*|requests|requests/*|logs|logs/*|*..*)
      stop "błąd wewnętrzny: $1 nie może być kopiowane" ;;
  esac
}

# Kopiuje wskazane (istniejące) pliki i katalogi z jednego katalogu do drugiego (tar zachowuje tryby) i sprawdza każdy plik sumą SHA-256.
copy_items() { # skąd dokąd element...
  src=$1; dst=$2; shift 2; items=""
  for i in "$@"; do
    guard_item "$i"
    [ -e "$src/$i" ] && items="$items $i"
  done
  [ -n "$items" ] || return 0
  tar -C "$src" -cf - $items | tar -C "$dst" -xf - || return 1
  # tar w potoku nie zgłasza błędu pierwszego procesu, więc każdy plik sprawdzamy osobno
  for i in $items; do
    bad=$(find "$src/$i" -type f | while read -r f; do rel=${f#"$src"/}; same "$f" "$dst/$rel" || printf '%s ' "$rel"; done)
    [ -z "$bad" ] || { say "różnice po kopiowaniu: $bad"; return 1; }
  done
  return 0
}

# Powrót do stanu sprzed budowy, gdy coś zawiedzie przed wymianą kontenera: tag obrazu i pliki konfiguracji. Kontener nie był ruszany.
abort_before_up() {
  say "COFAM zmiany sprzed wdrożenia: $*"
  docker tag "$PREV_ID" "$TAG" && say "tag $TAG wrócił na poprzedni obraz"
  copy_items "$BAK" "$BC" $CFG_FILES $CFG_DIRS && say "pliki konfiguracji przywrócone z $BAK"
  exit 1
}

# Zlecenie kopii tym samym mechanizmem co przycisk w panelu (plik requests/run-now.json) i czekanie na wynik w manifeście.
run_and_wait() {
  RD=$BC/requests
  [ -d "$RD" ] && [ -w "$RD" ] || { say "BŁĄD: katalog zleceń $RD nie istnieje albo nie jest zapisywalny"; exit 2; }
  cur=$(mf '[(.last_run.status // "-"), (.last_run.snapshot_id // "-"), (.last_run.started_utc // "-")] | join(" ")')
  set -- $cur
  old_snap=${2:--}; old_start=${3:--}
  old_mb=$(mf '((.backups // [])[0].size_bytes // 0) / 1048576 | floor')
  if [ -e "$RD/run-now.json" ]; then
    say "w katalogu zleceń już leży run-now.json (zlecenie z panelu): czekam na nie, nie tworzę drugiego"
  else
    tmp="$RD/.run-now.$$"
    printf '{"type":"run_now","backup_id":null,"requested_at":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp" \
      && mv -f "$tmp" "$RD/run-now.json" \
      || { rm -f "$tmp"; say "BŁĄD: nie udało się zapisać zlecenia run-now.json w $RD"; exit 2; }
    say "zlecenie run-now.json zapisane (kontener odbiera zlecenia co minutę)"
  fi
  t0=$(date +%s); k=0; st=-
  while [ "$k" -lt "${BACKUP_TRIES:-90}" ]; do
    cur=$(mf '[(.last_run.status // "-"), (.last_run.snapshot_id // "-"), (.last_run.started_utc // "-")] | join(" ")')
    set -- $cur
    st=${1:--}; snap=${2:--}; started=${3:--}
    if [ "$started" != "$old_start" ]; then
      case "$st" in
        ok|partial)
          if [ "$snap" != "$old_snap" ]; then
            say "kopia zakończona po $(( $(date +%s) - t0 )) s: status $st, snapshot $snap"
            [ "$st" = partial ] && say "UWAGA: status partial (dysk ok, kopia zewnętrzna nieudana)"
            show_manifest
            new_mb=$(mf '((.backups // [])[0].size_bytes // 0) / 1048576 | floor')
            say "rozmiar przetworzonych danych: ${old_mb:-0} MB przed, ${new_mb:-0} MB po (do kopii doszedł katalog stosu)"
            [ "${new_mb:-0}" -gt $(( ${old_mb:-0} * 4 + 2000 )) ] && say "UWAGA: kopia urosła wielokrotnie: sprawdź wolne miejsce na dysku kopii ($(free_mb "$bsrc") MB)"
            ncomp=$(mf '(.components // {}) | length')
            [ "${ncomp:-0}" -ge 5 ] || say "UWAGA: manifest ma ${ncomp:-0} elementów components (oczekiwane co najmniej 5): kontener może nie działać na nowych skryptach"
            return 0
          fi ;;
        error)
          say "BŁĄD: kopia próbna zakończyła się błędem po $(( $(date +%s) - t0 )) s"
          show_manifest
          say "--- logi kontenera (tylko error/fatal/warn/fail)"; show_logs 80
          exit 2 ;;
      esac
    fi
    k=$((k + 1)); sleep "${POLL_S:-10}"
  done
  say "UWAGA: po $(( $(date +%s) - t0 )) s kopia nie zakończyła się (ostatni status: $st). Może jeszcze trwać."
  if [ -e "$RD/run-now.json" ]; then say "Zlecenie nie zostało odebrane: run-now.json nadal leży (kontener odbiera zlecenia co minutę)."; fi
  say "Sprawdź później: MODE=verify. Nie uruchamiaj drugiej kopii, dopóki blokada jest zajęta."
  exit 3
}

verify_mode() {
  say "=== 08/verify: stan kontenera kopii (tylko odczyt)"
  say "kontener: $(ct_state) / $(ct_health), obraz $(ct_fmt '{{.Config.Image}}') $(ct_image_id | cut -c1-19)"
  if docker exec "$CT" test -x /app/restore.sh; then say "restore.sh jest w obrazie (wersja skryptów z kandydata)"
  else say "UWAGA: brak /app/restore.sh (obraz ze starszymi skryptami)"; fi
  show_manifest
  if [ "${RUN_NOW:-0}" = 1 ]; then
    BC=${BC:-$(ct_fmt '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')}
    bsrc=$(ct_fmt '{{range .Mounts}}{{if eq .Destination "/backup"}}{{.Source}}{{end}}{{end}}')
    run_and_wait
  fi
  exit 0
}

deploy() {
  : "${SHA:?ustaw SHA=<7 znaków commita>}"; : "${COPY:?ustaw COPY=<katalog backend/ rozpakowanej kopii na QNAP-ie>}"
  case "$SHA" in
    *[!0-9a-f]*) stop "SHA ma mieć 7 znaków szesnastkowych (jest: $SHA)" ;;
  esac
  [ "${#SHA}" -eq 7 ] || stop "SHA ma mieć 7 znaków (jest: $SHA)"
  SRC=$COPY/ops/backup/container

  say "=== 08/1: sprawdzenia przed zmianą (nic nie jest jeszcze zmieniane)"
  for f in Dockerfile docker-compose.yml scripts/backup.sh scripts/common.sh scripts/requests.sh scripts/healthcheck.sh scripts/entrypoint.sh scripts/crontab scripts/restore.sh scripts/offsite.sh; do
    [ -f "$SRC/$f" ] || stop "brak $SRC/$f (COPY ma wskazywać katalog backend/ z 00-wgraj-kopie.sh; scripts/restore.sh i scripts/offsite.sh to znaczniki wersji z kandydata)"
  done
  [ "$(ct_state)" = running ] || stop "kontener $CT nie działa (stan: $(ct_state))"
  [ "$(ct_health)" = healthy ] || stop "kontener $CT nie jest healthy (stan: $(ct_health)): najpierw ustal przyczynę, nie wymieniam chorego kontenera"
  say "kontener: $(ct_state) / $(ct_health), obraz $(ct_fmt '{{.Config.Image}}')"
  BC=${BC:-$(ct_fmt '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')}
  [ -n "$BC" ] && [ -f "$BC/docker-compose.yml" ] || stop "nie ustalono katalogu compose kontenera kopii (BC='$BC')"
  [ -f "$BC/.env" ] || stop "brak pliku .env obok docker-compose.yml w $BC (nie czytam go, sprawdzam tylko, że jest)"
  for d in scripts secrets state requests work private; do
    [ -d "$BC/$d" ] || stop "brak katalogu $BC/$d: to nie wygląda na katalog działającego kontenera kopii"
  done
  say "katalog compose: $BC"
  TAG=$(ct_fmt '{{.Config.Image}}')
  repo_tag=$(grep -E '^[[:space:]]+image:' "$SRC/docker-compose.yml" | head -n 1 | awk '{print $2}')
  [ "$TAG" = "$repo_tag" ] || stop "nazwa obrazu w compose z repo ($repo_tag) różni się od nazwy działającego kontenera ($TAG)"
  RUN_ID=$(ct_image_id); TAG_ID=$(img_id "$TAG")
  [ -n "$RUN_ID" ] && [ -n "$TAG_ID" ] || stop "nie ustalono identyfikatorów obrazów kontenera i tagu $TAG"

  if ! same "$BC/docker-compose.yml" "$SRC/docker-compose.yml"; then
    say "docker-compose.yml na QNAP-ie różni się od repo (pierwsze 40 linii różnic; plik nie zawiera sekretów):"
    diff "$BC/docker-compose.yml" "$SRC/docker-compose.yml" | head -n 40
    stop "docker-compose.yml się różni: ten krok nie zgaduje, czy to lokalna zmiana operatora. Zdecyduj ręcznie, kontener nie był ruszany."
  fi
  say "docker-compose.yml: identyczny z repo"
  fa=$(grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' "$BC/Dockerfile" | sha256sum | cut -d' ' -f1)
  fb=$(grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' "$SRC/Dockerfile" | sha256sum | cut -d' ' -f1)
  if [ "$fa" != "$fb" ]; then
    say "Dockerfile na QNAP-ie różni się od repo poza komentarzami (pierwsze 40 linii różnic):"
    diff "$BC/Dockerfile" "$SRC/Dockerfile" | head -n 40
    stop "Dockerfile zmienia się poza komentarzami (inna baza albo wersje narzędzi): to nie jest sama wymiana skryptów. Zdecyduj ręcznie, kontener nie był ruszany."
  fi
  say "Dockerfile: bez zmian poza komentarzami"

  if [ -s "$STATE_FILE" ]; then
    if [ "$(sf_get PREV_ID)" != "$RUN_ID" ]; then
      stop "plik stanu $STATE_FILE wskazuje poprzedni obraz $(sf_get PREV_TAG), a kontener działa na innym: krok 08 był już wykonany. Powtórzenie nadpisałoby punkt powrotu. Cofnij (MODE=rollback) albo odłóż plik: mv $STATE_FILE $STATE_FILE.old"
    fi
    say "znaleziono plik stanu z wcześniejszej, niedokończonej próby (kontener nadal na poprzednim obrazie): zostanie zastąpiony"
    if [ "$TAG_ID" != "$RUN_ID" ]; then
      docker tag "$RUN_ID" "$TAG" && say "tag $TAG wrócił na obraz działającego kontenera (pozostałość po przerwanej próbie)"
      TAG_ID=$RUN_ID
    fi
  elif [ "$TAG_ID" != "$RUN_ID" ]; then
    stop "tag $TAG wskazuje inny obraz niż ten, na którym działa kontener, i nie ma pliku stanu: ktoś zbudował obraz poza tym krokiem. Ustal to ręcznie."
  fi

  hm=${HM_NOW:-$(date +%H%M)}
  case "$hm" in
    005[0-9]|01[0-2][0-9]|0130) stop "jest $hm: to okno nocnej kopii (01:00). Wymień kontener poza godzinami 00:50-01:30." ;;
  esac
  bsrc=$(ct_fmt '{{range .Mounts}}{{if eq .Destination "/backup"}}{{.Source}}{{end}}{{end}}')
  drd=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
  fb_mb=$(free_mb "$bsrc"); fd_mb=$(free_mb "$drd")
  say "wolne miejsce: dysk kopii ${fb_mb} MB (minimum ${MIN_FREE_BACKUP_MB:-10000}), katalog dockera ${fd_mb} MB (minimum ${MIN_FREE_DOCKER_MB:-3000})"
  [ -n "$bsrc" ] && [ "${fb_mb:-0}" -ge "${MIN_FREE_BACKUP_MB:-10000}" ] || stop "za mało miejsca na dysku kopii ($bsrc): pierwsza kopia nowej wersji obejmuje cały katalog stosu. Zrób miejsce albo obniż MIN_FREE_BACKUP_MB świadomie."
  [ "${fd_mb:-0}" -ge "${MIN_FREE_DOCKER_MB:-3000}" ] || stop "za mało miejsca dla dockera ($drd): budowa obrazu potrzebuje około 1 GB."
  lock_free; rc=$?
  [ "$rc" -eq 0 ] || stop "kontener właśnie robi kopię albo nie da się sprawdzić blokady (kod $rc): wymiana przerwałaby przebieg. Spróbuj za kilka minut."
  say "blokada przebiegu: wolna (żadna kopia nie trwa)"
  [ "$(mf '.last_run.status // "-"')" != running ] || say "UWAGA: manifest ma status running przy wolnej blokadzie (przerwany przebieg; kontener naprawi to przy następnym starcie)"
  out=$( cd "$BC" && docker compose -f "$BC/docker-compose.yml" --dry-run up -d backup 2>&1 | sed -E 's/time="[^"]*" //' )
  say "bezpiecznik (compose --dry-run up przed zmianą, oczekiwane: $CT Running):"
  printf '%s\n' "$out" | sort -u | head -n 8
  if printf '%s\n' "$out" | grep -q 'Recreate'; then
    stop "compose widzi dryf konfiguracji kontenera jeszcze przed zmianą (ktoś zmienił .env, compose albo obraz po utworzeniu kontenera). Nie wymieniam, kontener nie był ruszany."
  fi
  printf '%s\n' "$out" | grep -qE "Container +$CT +Running" || stop "nie udało się potwierdzić, że compose widzi kontener $CT jako zgodny z konfiguracją (wynik wyżej). Kontener nie był ruszany."
  say "--- stan manifestu przed wdrożeniem"
  show_manifest

  say "=== 08/2: kopia konfiguracji i punkt powrotu"
  BAK="$BC.bak-$(date +%m%d-%H%M)"
  [ -e "$BAK" ] && BAK="$BAK-$(date +%S)"
  [ -e "$BAK" ] && BAK="$BAK-$$"
  mkdir "$BAK" || stop "nie można utworzyć $BAK"
  chmod 700 "$BAK"
  copy_items "$BC" "$BAK" $CFG_FILES $CFG_DIRS || stop "kopia konfiguracji do $BAK nieudana (nic nie zmieniono w $BC)"
  PREV_ID=$RUN_ID
  PREV_TAG=glucohost-backup:prev-$(printf '%s' "${PREV_ID#sha256:}" | cut -c1-12)
  if [ -n "$(img_id "$PREV_TAG")" ] && [ "$(img_id "$PREV_TAG")" != "$PREV_ID" ]; then PREV_TAG="$PREV_TAG-$(date +%H%M%S)"; fi
  docker tag "$PREV_ID" "$PREV_TAG" || stop "docker tag $PREV_TAG nieudany (nic nie zmieniono w $BC)"
  [ -s "$STATE_FILE" ] && cp -p "$STATE_FILE" "$STATE_FILE.prev-$(date +%H%M%S)"
  tmp="$STATE_FILE.tmp.$$"
  {
    printf 'AT=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'SHA=%s\n' "$SHA"
    printf 'BC=%s\n' "$BC"
    printf 'BAK=%s\n' "$BAK"
    printf 'TAG=%s\n' "$TAG"
    printf 'PREV_TAG=%s\n' "$PREV_TAG"
    printf 'PREV_ID=%s\n' "$PREV_ID"
  } > "$tmp" && mv -f "$tmp" "$STATE_FILE" || stop "nie udało się zapisać pliku stanu $STATE_FILE"
  say "kopia konfiguracji: $BAK (bez .env i secrets/)"
  say "poprzedni obraz: $PREV_TAG ($PREV_ID)"
  say "plik stanu (dla MODE=rollback): $STATE_FILE"

  say "=== 08/3: wymiana plików z repo (nie ruszam .env, secrets/, state/, work/, private/, requests/, logs/ ani docker-compose.yml)"
  copy_items "$SRC" "$BC" Dockerfile .dockerignore README.md backup.env.example manifest.json docker-compose.extra.yml scripts secrets.example \
    || abort_before_up "kopiowanie plików z repo nieudane"
  chmod 0755 "$BC"/scripts/*.sh
  extra=""
  for f in "$BC"/scripts/*; do
    [ -e "$SRC/scripts/${f##*/}" ] || extra="$extra ${f##*/}"
  done
  [ -z "$extra" ] || say "UWAGA: w $BC/scripts są pliki, których nie ma w repo (zostają, nie kasuję; trafią do obrazu):$extra"
  say "skrypty wymienione i sprawdzone sumami SHA-256"

  say "=== 08/4: budowa obrazu (docker compose build backup; log: $SD/backup-step-build.log)"
  ( cd "$BC" && docker compose -f "$BC/docker-compose.yml" build backup ) > "$SD/backup-step-build.log" 2>&1; rc=$?
  tail -n 6 "$SD/backup-step-build.log" | cut -c1-200
  [ "$rc" -eq 0 ] || abort_before_up "budowa nieudana (kod $rc); kontener nie był ruszany"
  NEW_ID=$(img_id "$TAG")
  [ -n "$NEW_ID" ] || abort_before_up "po budowie brak obrazu $TAG"
  docker tag "$NEW_ID" "glucohost-backup:cand-$SHA" || abort_before_up "docker tag cand-$SHA nieudany"
  say "nowy obraz: $NEW_ID (tag glucohost-backup:cand-$SHA)"

  say "=== 08/5: kontrola nowego obrazu (składnia skryptów, narzędzia; jednorazowy kontener bez sieci)"
  chk=$(docker run --rm --pull never --name "ghtest-backup-syntax-$$" --network none --read-only --tmpfs /tmp --entrypoint /bin/bash "glucohost-backup:cand-$SHA" \
    -c 'set -e; for f in /app/*.sh; do bash -n "$f"; done; test -x /app/restore.sh; restic version | head -n 1; jq --version' 2>&1); rc=$?
  printf '%s\n' "$chk" | cut -c1-200
  [ "$rc" -eq 0 ] || abort_before_up "kontrola obrazu nieudana (składnia skryptów, brak restore.sh albo brak narzędzi), kod $rc"
  say "obraz przeszedł kontrolę"

  if [ "$NEW_ID" = "$PREV_ID" ]; then
    say "UWAGA: nowy obraz jest identyczny z działającym (skrypty były już wdrożone): wymiana kontenera niepotrzebna, przechodzę do weryfikacji"
  else
    out=$( cd "$BC" && docker compose -f "$BC/docker-compose.yml" --dry-run up -d backup 2>&1 | sed -E 's/time="[^"]*" //' )
    say "symulacja wdrożenia (oczekiwane: $CT Recreate, bez nowych sieci i wolumenów):"
    printf '%s\n' "$out" | sort -u | head -n 10
    printf '%s\n' "$out" | grep -qE "Container +$CT +Recreate" || abort_before_up "compose nie planuje odtworzenia kontenera $CT (wynik wyżej)"
    if printf '%s\n' "$out" | grep -E 'Network|Volume' | grep -qi 'Creat'; then abort_before_up "compose chce utworzyć sieć albo wolumen (dryf)"; fi
    lock_free; rc=$?
    [ "$rc" -eq 0 ] || abort_before_up "w międzyczasie ruszyła kopia albo nie da się sprawdzić blokady (kod $rc)"

    say "=== 08/6: wdrożenie (docker compose up -d backup; odtwarzany jest tylko kontener $CT)"
    out=$( cd "$BC" && docker compose -f "$BC/docker-compose.yml" up -d backup 2>&1 ); rc=$?
    printf '%s\n' "$out" | sed -E 's/time="[^"]*" //' | tail -n 12 | cut -c1-200
    if [ "$rc" -ne 0 ]; then
      say "BŁĄD: compose up zakończył się kodem $rc. Kontener mógł zostać zatrzymany albo usunięty."
      say "Cofnięcie: ssh -o ServerAliveInterval=30 krzymaz@ADRES \"MODE=rollback sh -s\" < backend/deploy/release/08-kopie-zapasowe.sh"
      exit 2
    fi
    wait_healthy || {
      say "BŁĄD: nowy kontener nie jest healthy. Logi (tylko error/fatal/warn/fail):"; show_logs 80
      say "Cofnięcie: ssh -o ServerAliveInterval=30 krzymaz@ADRES \"MODE=rollback sh -s\" < backend/deploy/release/08-kopie-zapasowe.sh"
      exit 2
    }
  fi

  say "=== 08/7: weryfikacja"
  docker exec "$CT" test -x /app/restore.sh || { say "BŁĄD: w działającym kontenerze brak /app/restore.sh (to nie jest nowy obraz). Rozważ MODE=rollback."; exit 2; }
  say "kontener: $(ct_state) / $(ct_health), obraz $(ct_image_id | cut -c1-19), restic: $(docker exec "$CT" restic version 2>/dev/null | head -n 1 | cut -c1-60)"
  say "--- logi startu (tylko error/fatal/warn/fail)"; show_logs 60
  run_and_wait

  gd=$(mf '.components.offsite.status // .components.google_drive.status // "-"'); rt=$(mf '.components.restore_test.status // "-"')
  say "=== KROK 08 ZAKOŃCZONY"
  say "poprzedni obraz: $PREV_TAG, kopia konfiguracji: $BAK, punkt powrotu: $STATE_FILE"
  say "cofnięcie: ssh -o ServerAliveInterval=30 krzymaz@ADRES \"MODE=rollback sh -s\" < backend/deploy/release/08-kopie-zapasowe.sh"
  [ "$gd" != disabled ] || say "informacja: offsite jest disabled (brak secrets/rclone.conf): panel pokaże brak kopii poza urządzeniem, to nie błąd wdrożenia"
  [ "$gd" != error ] || say "UWAGA: offsite ma error: klasa błędu jest w manifeście (offsite.failure_class); kopia lokalna jest nietknięta, dosyłanie ponawia się co godzinę"
  [ "$rt" != never_run ] || say "informacja: restore_test ma never_run (do pierwszego testu odtworzenia z kopii poza urządzeniem; niedzielne 5:30 to tylko kontrola integralności): panel pokaże brak testu, to nie błąd wdrożenia"
  exit 0
}

rollback() {
  [ -s "$STATE_FILE" ] || stop "brak pliku stanu $STATE_FILE: krok 08 nie zapisał punktu powrotu (nie ma do czego wracać)"
  BC=$(sf_get BC); BAK=$(sf_get BAK); TAG=$(sf_get TAG); PREV_ID=$(sf_get PREV_ID); PREV_TAG=$(sf_get PREV_TAG)
  [ -n "$BC" ] && [ -n "$BAK" ] && [ -n "$TAG" ] && [ -n "$PREV_ID" ] || stop "plik stanu $STATE_FILE jest niepełny"
  [ -d "$BAK" ] || stop "brak katalogu kopii konfiguracji $BAK"
  [ -n "$(img_id "$PREV_ID")" ] || stop "brak poprzedniego obrazu $PREV_ID ($PREV_TAG)"
  say "=== 08/rollback: powrót do obrazu $PREV_TAG i plików z $BAK"
  cur=$(img_id "$TAG")
  if [ -n "$cur" ] && [ "$cur" != "$PREV_ID" ]; then
    keep=glucohost-backup:odrzucony-$(date +%m%d-%H%M%S)
    docker tag "$cur" "$keep" && say "wycofywany obraz zachowany jako $keep"
  fi
  docker tag "$PREV_ID" "$TAG" || stop "docker tag $TAG nieudany"
  copy_items "$BAK" "$BC" $CFG_FILES $CFG_DIRS || stop "przywracanie plików z $BAK nieudane (tag obrazu już cofnięty, sprawdź ręcznie)"
  say "pliki konfiguracji przywrócone (pliki dodane przez wdrożenie, np. scripts/restore.sh, zostają: nie kasuję)"
  out=$( cd "$BC" && docker compose -f "$BC/docker-compose.yml" up -d backup 2>&1 ); rc=$?
  printf '%s\n' "$out" | sed -E 's/time="[^"]*" //' | tail -n 12 | cut -c1-200
  [ "$rc" -eq 0 ] || { say "BŁĄD: compose up zakończył się kodem $rc"; exit 2; }
  wait_healthy || { say "BŁĄD: kontener po rollbacku nie jest healthy. Logi:"; show_logs 80; exit 2; }
  say "kontener: $(ct_state) / $(ct_health), obraz $(ct_image_id | cut -c1-19)"
  show_manifest
  say "=== ROLLBACK ZAKOŃCZONY. Kopie wykonane przez nową wersję zostają w repozytorium restic (są poprawne)."
  exit 0
}

main() {
  export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
  SD=${SD:-/share/Container/glucohost-test/deploy-state}
  mkdir -p "$SD"
  # Container Station nie pozwala temu kontu zapisać konfiguracji dockera (permission denied przy compose up/build): własny DOCKER_CONFIG.
  export DOCKER_CONFIG=${DOCKER_CONFIG:-$SD/dockercfg}; mkdir -p "$DOCKER_CONFIG"
  STATE_FILE=$SD/backup-step-rollback.txt
  case "${MODE:-deploy}" in
    deploy) deploy ;;
    verify) verify_mode ;;
    rollback) rollback ;;
    *) stop "MODE ma być jednym z: deploy, verify, rollback (jest: $MODE)" ;;
  esac
}
main </dev/null
