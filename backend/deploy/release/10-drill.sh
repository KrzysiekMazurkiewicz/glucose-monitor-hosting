# 10: KONTENER DRILLA (glucohost-drill): osobny kontener, który raz w tygodniu odtwarza ostatnią kopię Z DRIVE (kopii poza urządzeniem) do tmpfs
# i sprawdza, że da się z niej postawić dane (Postgres, jedna instancja Nightscout, odszyfrowanie sekretów). Wynik trafia do manifestu kopii.
# Krok NIE rusza kontenera kopii `glucohost-backup` (jego obrazu, compose, .env, secrets/ ani danych), ani żadnego innego kontenera. Drill dostaje
# własny katalog compose obok katalogu kontenera kopii (DD, domyślnie `drill-ctl`), własną sieć z wyjściem na internet i z secrets/ tylko pliki
# potrzebne do odczytu (restic.drill.pass, rclone.conf, adres pingu: hc.drill.url albo starsza nazwa healthchecks.restore.url), wszystkie tylko do
# odczytu. Nie wypisuje wartości sekretów i żadnej nie zapamiętuje: sprawdza, czy pliki istnieją i nie są puste, a przy adresie pingu (`grep -q`, bez
# wyjścia) tylko to, czy plik ma linię, która nie jest komentarzem ani pustą (jak czyta go hc_ping: skopiowany szablon ma same komentarze).
#
# Hasło drilla: WYMAGANY jest secrets/restic.drill.pass, wpisany ręcznie z menedżera haseł (0600). Kontener dostaje tylko ten plik, nigdy
# secrets/restic.pass, więc udany drill dowodzi, że hasło z menedżera otwiera kopię (password_source=separate). Bez tego pliku (albo gdy jest
# pusty) krok kończy się STOP i niczego nie zmienia.
#
# Tryby (MODE):
#   deploy    (domyślny) sprawdzenia, kopia plików drilla do DD, budowa obrazu, kontrola obrazu, uruchomienie, kontrola piaskownicy.
#   verify    tylko odczyt: stan kontenera, piaskownica (tmpfs, brak dysku kopii i docker.sock), wynik ostatniego drilla z manifestu.
#   run       uruchamia JEDEN drill teraz (jak z crona) i czeka na wynik w manifeście (do ok. 66 min); nic poza kontenerem drilla nie rusza.
#   rollback  zatrzymuje i usuwa kontener drilla (obraz i pliki w DD zostają). Kontener kopii nie jest ruszany.
# Wymaga w trybie deploy: SHA=<7 znaków commita> oraz COPY=<katalog backend/ rozpakowanej kopii na QNAP-ie> (powstaje przez 00-wgraj-kopie.sh).
# Kody wyjścia: 0 dobrze; 1 STOP (warunek wstępny, nic nie zostało zmienione albo zostało cofnięte); 2 po wdrożeniu coś nie działa (rozważ MODE=rollback)
#   albo drill (MODE=run) zakończył się wynikiem innym niż ok; 3 drill (MODE=run) jeszcze trwa po czasie oczekiwania (sprawdź później: MODE=verify).
# Zmienne opcjonalne: BC (katalog compose kontenera kopii, domyślnie z etykiety działającego kontenera), DD (katalog drilla), SD (katalog stanu wdrożeń),
#   DRILL_MEM (1536m), DRILL_TMPFS_MB (1024), MIN_FREE_DOCKER_MB (3000), MIN_FREE_RAM_MB (2560), HEALTH_TRIES (50) i HEALTH_POLL_S (3 s),
#   RUN_TRIES (400) i POLL_S (10 s), HM_NOW (tylko testy: udawana godzina GGMM), DRILL_SOURCE_ONLY (tylko testy: wczytaj funkcje bez uruchamiania).
#
# Użycie (z komputera z klonem repo, ssh po kluczu bez hasła; kontener kopii zostaje, krok wymaga zgody właściciela i godziny poza 00:50-01:30):
#   ssh -o ServerAliveInterval=30 krzymaz@ADRES "SHA=abc1234 COPY=/share/Container/glucohost-test/release-abc1234/backend sh -s" < 10-drill.sh
#   ssh krzymaz@ADRES "MODE=verify sh -s" < 10-drill.sh
#   ssh -o ServerAliveInterval=30 krzymaz@ADRES "MODE=run sh -s" < 10-drill.sh
#   ssh krzymaz@ADRES "MODE=rollback sh -s" < 10-drill.sh
#
# Całość wykonuje się z funkcji main wywoływanej z </dev/null: polecenia czytające stdin nie zjedzą reszty skryptu podawanego przez: ssh ... sh -s < plik.
# shellcheck shell=sh disable=SC2016,SC2086

CT=glucohost-drill
BCT=glucohost-backup
# Pliki drilla w repo (względem $COPY/ops/backup/container) i skrypty, które muszą być na miejscu.
DRILL_FILES="Dockerfile.drill docker-compose.drill.yml .dockerignore"
DRILL_SCRIPTS="common.sh drill-lib.sh restore-drill-local.sh drill-verify.mjs entrypoint.drill.sh healthcheck.drill.sh crontab.drill"

say() { printf '%s\n' "$*"; }
stop() { say "STOP: $*"; exit 1; }

# Wolne miejsce w MB na systemie plików ścieżki (0, gdy nie da się ustalić).
free_mb() { { df -Pk "$1" 2>/dev/null || df -k "$1" 2>/dev/null; } | awk 'NR>1 {v=$4} END {print int(v/1024)}'; }
ram_mb() { awk '/^MemAvailable:/ {print int($2/1024); f=1} END {if (!f) print 0}' /proc/meminfo 2>/dev/null || echo 0; }

ct_fmt() { docker inspect "$CT" --format "$1" 2>/dev/null; }
ct_state() { ct_fmt '{{.State.Status}}'; }
ct_health() { ct_fmt '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}'; }
bct_fmt() { docker inspect "$BCT" --format "$1" 2>/dev/null; }
# Odczyt manifestu przez jq z wnętrza kontenera drilla (na QNAP-ie nie ma jq). Manifest nie zawiera sekretów z założenia projektu.
mf() { docker exec "$CT" jq -r "$1" /ctl/state/manifest.json 2>/dev/null; }

wait_healthy() {
  t0=$(date +%s); k=0
  while [ "$k" -lt "${HEALTH_TRIES:-50}" ]; do
    if [ "$(ct_health)" = healthy ]; then say "healthy po $(( $(date +%s) - t0 )) s"; return 0; fi
    k=$((k + 1)); sleep "${HEALTH_POLL_S:-3}"
  done
  say "brak stanu healthy po $(( $(date +%s) - t0 )) s (stan: $(ct_state) / $(ct_health))"
  return 1
}

# Logi kontenera: tylko linie z error/fatal/warn/fail, obcięte. Kontener drilla loguje wyłącznie fazy, czasy i liczby.
show_logs() { docker logs --tail "${1:-60}" "$CT" 2>&1 | grep -iE 'error|fatal|warn|fail' | cut -c1-200 | tail -n 15; }

# Piaskownica drilla: tylko odczyt, nie zmienia niczego. Zwraca 1, gdy coś jest niezgodne z założeniami (kontener nie ma prawa widzieć dysku kopii).
check_sandbox() {
  bad=0
  mounts=$(ct_fmt '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}')
  if printf '%s\n' "$mounts" | grep -qE '^/backup$|docker\.sock'; then say "BŁĄD: kontener drilla widzi dysk kopii albo docker.sock"; bad=1; fi
  if printf '%s\n' "$mounts" | grep -qE '^/run/secrets$'; then say "BŁĄD: cały katalog secrets/ jest zamontowany (mają być tylko trzy pliki)"; bad=1; fi
  # restic.pass (hasło kopii) nie może być w kontenerze drilla: ani jako cel montowania, ani jako źródło pod inną nazwą
  srcs=$(ct_fmt '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}')
  if printf '%s\n%s\n' "$mounts" "$srcs" | grep -qE '(^|/)restic\.pass$'; then say "BŁĄD: w kontenerze drilla jest zamontowany restic.pass (ma być tylko restic.drill.pass)"; bad=1; fi
  [ "$(ct_fmt '{{.Config.User}}')" = "1000:100" ] || { say "BŁĄD: kontener nie działa jako 1000:100"; bad=1; }
  [ "$(ct_fmt '{{.HostConfig.ReadonlyRootfs}}')" = true ] || { say "BŁĄD: system plików kontenera nie jest tylko do odczytu"; bad=1; }
  for d in /drill /ctl/private; do
    [ "$(docker exec "$CT" stat -f -c %T "$d" 2>/dev/null)" = tmpfs ] || { say "BŁĄD: $d nie jest tmpfs"; bad=1; }
  done
  docker exec "$CT" test ! -e /backup || { say "BŁĄD: w kontenerze istnieje /backup"; bad=1; }
  docker exec "$CT" test ! -e /run/secrets/restic.pass || { say "BŁĄD: w kontenerze istnieje /run/secrets/restic.pass"; bad=1; }
  [ "$bad" -eq 0 ] && say "piaskownica: tmpfs w /drill i /ctl/private, brak /backup, docker.sock i restic.pass, użytkownik 1000:100, system plików tylko do odczytu"
  return "$bad"
}

show_last() {
  say "--- ostatni wynik drilla (manifest)"
  mf '"liczba prób: \((.drills // []) | length); ostatnia: \(((.drills // [])[-1] // {}) | "\(.outcome // "-") klasa=\(.failure_class // "-") czas=\(.duration_s // "-") s hasło=\(.password_source // "-") koniec=\(.finished_utc // "-")")"'
  mf '(.last_restore_test // null) | if . == null then "last_restore_test: brak" else "last_restore_test: \(.outcome // .status // "-") źródło=\(.source // "-") migawka=\(.snapshot_id // "-") instancja=\(.instance_ref // "-") czas=\(.duration_s // "-") s" end'
  mf '(.components.restore_test // {}) | "komponent restore_test: \(.status // "-") (ostatni ok: \(.last_ok_utc // "-"))"'
}

# Czy plik ma linię z adresem, tak jak czyta go hc_ping: linię, która nie jest pusta ani komentarzem (#)? Skopiowany szablon hc.drill.url ma same
# komentarze, więc nie jest adresem i nie może przesłaniać starszej nazwy. grep -q nic nie wypisuje, a skrypt nie zachowuje żadnej wartości.
has_url_line() { grep -qE '^[[:space:]]*[^#[:space:]]' "$1" 2>/dev/null; }

# Ścieżki hosta ustalone z działającego kontenera kopii (bez czytania .env i bez zgadywania) oraz plik hasła drilla. Ustawia zmienne globalne.
discover() {
  state_src=$(bct_fmt '{{range .Mounts}}{{if eq .Destination "/ctl/state"}}{{.Source}}{{end}}{{end}}')
  sec_src=$(bct_fmt '{{range .Mounts}}{{if eq .Destination "/run/secrets"}}{{.Source}}{{end}}{{end}}')
  [ -n "$state_src" ] && [ -d "$state_src" ] || stop "nie ustalono katalogu state/ kontenera kopii (z montowań $BCT)"
  [ -n "$sec_src" ] && [ -d "$sec_src" ] || stop "nie ustalono katalogu secrets/ kontenera kopii (z montowań $BCT)"
  [ -s "$sec_src/rclone.conf" ] || stop "brak secrets/rclone.conf (albo pusty): bez niego nie ma kopii poza urządzeniem, więc nie ma czego sprawdzać"
  [ -s "$sec_src/restic.drill.pass" ] || stop "brak secrets/restic.drill.pass (albo pusty): utwórz go (tryb 0600) i wpisz ręcznie hasło restic z menedżera haseł; nie kopiuj restic.pass, drill nie dostaje restic.pass"
  pass_file="$sec_src/restic.drill.pass"
  # the ping address: secrets/hc.drill.url, or the older name healthchecks.restore.url (the container mounts either as /run/secrets/hc.drill.url);
  # with neither, an empty placeholder in the directory of the drill (hc_kind=none). Only the placeholder is ever created or truncated here.
  if has_url_line "$sec_src/hc.drill.url"; then hc_file="$sec_src/hc.drill.url"; hc_kind=real
  elif has_url_line "$sec_src/healthchecks.restore.url"; then hc_file="$sec_src/healthchecks.restore.url"; hc_kind=legacy
  else hc_file="$DD/hc.drill.url.empty"; hc_kind=none; fi
}

# Plik .env katalogu drilla: same ścieżki i ustawienia zasobów, żadnych sekretów (tryb 600).
write_env() {
  umask 077
  {
    printf 'DRILL_STATE_DIR=%s\n' "$state_src"
    printf 'DRILL_PASS_FILE=%s\n' "$pass_file"
    printf 'DRILL_RCLONE_CONF=%s\n' "$sec_src/rclone.conf"
    printf 'DRILL_HC_FILE=%s\n' "$hc_file"
    printf 'DRILL_MEM=%s\n' "${DRILL_MEM:-1536m}"
    printf 'DRILL_TMPFS_MB=%s\n' "${DRILL_TMPFS_MB:-1024}"
  } > "$DD/.env.tmp" && mv -f "$DD/.env.tmp" "$DD/.env"
}

deploy() {
  : "${SHA:?ustaw SHA=<7 znaków commita>}"; : "${COPY:?ustaw COPY=<katalog backend/ rozpakowanej kopii na QNAP-ie>}"
  case "$SHA" in
    *[!0-9a-f]*) stop "SHA ma mieć 7 znaków szesnastkowych (jest: $SHA)" ;;
  esac
  [ "${#SHA}" -eq 7 ] || stop "SHA ma mieć 7 znaków (jest: $SHA)"
  SRC=$COPY/ops/backup/container

  say "=== 10/1: sprawdzenia przed zmianą (nic nie jest jeszcze zmieniane)"
  for f in $DRILL_FILES; do [ -f "$SRC/$f" ] || stop "brak $SRC/$f (COPY ma wskazywać katalog backend/ z 00-wgraj-kopie.sh)"; done
  for f in $DRILL_SCRIPTS; do [ -f "$SRC/scripts/$f" ] || stop "brak $SRC/scripts/$f"; done
  [ "$(bct_fmt '{{.State.Status}}')" = running ] || stop "kontener $BCT nie działa: z jego montowań ustalam ścieżki hosta"
  BC=${BC:-$(bct_fmt '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')}
  [ -n "$BC" ] && [ -d "$BC" ] || stop "nie ustalono katalogu compose kontenera kopii (BC='$BC')"
  DD=${DD:-$(dirname "$BC")/drill-ctl}
  say "katalog compose kontenera kopii: $BC (nie jest ruszany)"
  say "katalog drilla: $DD"

  hm=${HM_NOW:-$(date +%H%M)}
  case "$hm" in
    005[0-9]|01[0-2][0-9]|0130) stop "jest $hm: to okno nocnej kopii (01:00). Wdrażaj poza godzinami 00:50-01:30." ;;
  esac
  drd=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
  fd_mb=$(free_mb "$drd"); fr_mb=$(ram_mb)
  say "wolne miejsce dla dockera: ${fd_mb} MB (minimum ${MIN_FREE_DOCKER_MB:-3000}); wolna pamięć: ${fr_mb} MB (minimum ${MIN_FREE_RAM_MB:-2560})"
  [ "${fd_mb:-0}" -ge "${MIN_FREE_DOCKER_MB:-3000}" ] || stop "za mało miejsca dla dockera ($drd): budowa obrazu drilla potrzebuje ok. 2 GB."
  [ "${fr_mb:-0}" -ge "${MIN_FREE_RAM_MB:-2560}" ] || stop "za mało wolnej pamięci: drill dostaje ${DRILL_MEM:-1536m}, a reszta ma dalej obsługiwać produkcję."
  discover   # przed mkdir: STOP z powodu sekretów (rclone.conf, restic.drill.pass) nie zostawia po sobie nawet pustego katalogu drilla
  mkdir -p "$DD" || stop "nie można utworzyć $DD"
  say "hasło drilla: secrets/restic.drill.pass (osobny plik wpisany z menedżera haseł; kontener nie dostaje restic.pass, więc udany drill dowodzi, że hasło z menedżera działa)"
  case "$hc_kind" in
    real) say "ping healthchecks: jest secrets/hc.drill.url" ;;
    legacy) say "ping healthchecks: jest secrets/healthchecks.restore.url (starsza nazwa; kontener widzi go jako hc.drill.url)" ;;
    *)
      if [ -s "$sec_src/hc.drill.url" ]; then say "ping healthchecks: secrets/hc.drill.url nie ma linii z adresem (same komentarze?): drill nie pinguje (pusty plik zastępczy)"
      else say "ping healthchecks: brak secrets/hc.drill.url: drill nie pinguje (pusty plik zastępczy)"; fi ;;
  esac
  if [ "$hc_kind" = none ]; then : > "$hc_file" || stop "nie można utworzyć pliku zastępczego $hc_file"; fi

  say "=== 10/2: pliki drilla do $DD (kontener kopii i jego pliki nietknięte)"
  for f in $DRILL_FILES; do cp -f "$SRC/$f" "$DD/$f" || stop "kopiowanie $f nieudane"; done
  rm -rf "$DD/scripts.new" && mkdir -p "$DD/scripts.new" && cp -R "$SRC/scripts/." "$DD/scripts.new/" || stop "kopiowanie scripts/ nieudane"
  chmod 0755 "$DD"/scripts.new/*.sh "$DD"/scripts.new/drill-verify.mjs
  rm -rf "$DD/scripts.prev"; [ -d "$DD/scripts" ] && mv "$DD/scripts" "$DD/scripts.prev"
  mv "$DD/scripts.new" "$DD/scripts" || stop "podmiana scripts/ nieudana"
  write_env || stop "nie udało się zapisać $DD/.env"
  say "zapisano $DD/.env (ścieżki i zasoby, bez sekretów), wersja skryptów: $SHA"

  say "=== 10/3: budowa obrazu (docker compose build; log: $SD/drill-step-build.log)"
  ( cd "$DD" && docker compose -f "$DD/docker-compose.drill.yml" build drill ) > "$SD/drill-step-build.log" 2>&1; rc=$?
  tail -n 5 "$SD/drill-step-build.log" | cut -c1-200
  [ "$rc" -eq 0 ] || stop "budowa nieudana (kod $rc); kontener nie został uruchomiony"

  say "=== 10/4: kontrola obrazu (składnia skryptów i narzędzia; jednorazowy kontener bez sieci)"
  chk=$(docker run --rm --pull never --name "ghtest-drill-syntax-$$" --network none --read-only --tmpfs /tmp --entrypoint /bin/bash glucohost-drill:restic-0.19.1 \
    -c 'set -e; for f in /app/*.sh; do bash -n "$f"; done; restic version | head -n 1; rclone version | head -n 1; mongod --version | head -n 1; mongosh --version; node --version; postgres --version' 2>&1); rc=$?
  printf '%s\n' "$chk" | cut -c1-200
  [ "$rc" -eq 0 ] || stop "kontrola obrazu nieudana (składnia skryptów albo brak narzędzi), kod $rc; kontener nie został uruchomiony"

  say "=== 10/5: uruchomienie (docker compose up -d drill)"
  out=$( cd "$DD" && docker compose -f "$DD/docker-compose.drill.yml" up -d drill 2>&1 ); rc=$?
  printf '%s\n' "$out" | tail -n 8 | cut -c1-200
  [ "$rc" -eq 0 ] || { say "BŁĄD: compose up zakończył się kodem $rc. Cofnięcie: MODE=rollback"; exit 2; }
  wait_healthy || { say "BŁĄD: kontener drilla nie jest healthy. Logi:"; show_logs 60; say "Cofnięcie: MODE=rollback"; exit 2; }

  say "=== 10/6: kontrola piaskownicy"
  check_sandbox || { say "Piaskownica niezgodna z założeniami. Cofnięcie: MODE=rollback"; exit 2; }
  say "kontener: $(ct_state) / $(ct_health), obraz $(ct_fmt '{{.Config.Image}}')"
  say "=== KROK 10 ZAKOŃCZONY"
  say "Pierwszy drill ręcznie (po kilku minutach, poza oknem 00:50-01:30): MODE=run. Potem co noc o 06:00 drill biegnie sam, gdy jest należny (--if-due)."
  say "cofnięcie: ssh krzymaz@ADRES \"MODE=rollback sh -s\" < backend/deploy/release/10-drill.sh"
  exit 0
}

verify_mode() {
  say "=== 10/verify: stan kontenera drilla (tylko odczyt)"
  [ -n "$(ct_state)" ] || stop "kontener $CT nie istnieje (krok 10 jeszcze nie wykonany?)"
  say "kontener: $(ct_state) / $(ct_health), obraz $(ct_fmt '{{.Config.Image}}')"
  docker exec "$CT" sh -c 'restic version | head -n 1; mongod --version | head -n 1; node --version' 2>/dev/null | cut -c1-120
  check_sandbox || say "UWAGA: piaskownica niezgodna z założeniami (zob. wyżej)"
  show_last
  say "--- logi startu (tylko error/fatal/warn/fail)"; show_logs 60
  exit 0
}

run_mode() {
  say "=== 10/run: jeden drill teraz (z kopii poza urządzeniem; czas do 60 min)"
  [ "$(ct_state)" = running ] || stop "kontener $CT nie działa (krok 10 jeszcze nie wykonany?)"
  hm=${HM_NOW:-$(date +%H%M)}
  case "$hm" in
    005[0-9]|01[0-2][0-9]|0130) stop "jest $hm: to okno nocnej kopii (01:00). Uruchom drill poza godzinami 00:50-01:30." ;;
  esac
  before=$(mf '((.drills // [])[-1] // {}) | .finished_utc // "-"')
  say "poprzednia próba zakończyła się: ${before:--}"
  docker exec -d "$CT" /app/restore-drill-local.sh || stop "nie udało się uruchomić drilla"
  say "drill uruchomiony w kontenerze (logi: docker logs $CT; sprawdzam manifest co ${POLL_S:-10} s)"
  t0=$(date +%s); k=0
  while [ "$k" -lt "${RUN_TRIES:-400}" ]; do
    cur=$(mf '((.drills // [])[-1] // {}) | .finished_utc // "-"')
    if [ -n "$cur" ] && [ "$cur" != "-" ] && [ "$cur" != "$before" ]; then
      say "drill zakończony po $(( $(date +%s) - t0 )) s"
      show_last
      [ "$(mf '((.drills // [])[-1] // {}) | .outcome // "-"')" = ok ] && exit 0
      say "Wynik inny niż ok. failed = dowód złej kopii albo zerwanego łańcucha odtwarzania; inconclusive = nie dało się sprawdzić (np. token Drive wygasł, brak sieci)."
      exit 2
    fi
    k=$((k + 1)); sleep "${POLL_S:-10}"
  done
  say "UWAGA: po $(( $(date +%s) - t0 )) s drill nie zapisał wyniku (limit czasu skryptu to 60 min). Sprawdź później: MODE=verify."
  exit 3
}

rollback() {
  say "=== 10/rollback: zatrzymanie i usunięcie kontenera drilla (kontener kopii nie jest ruszany)"
  BC=${BC:-$(bct_fmt '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')}
  DD=${DD:-$(dirname "$BC")/drill-ctl}
  [ -f "$DD/docker-compose.drill.yml" ] || stop "brak $DD/docker-compose.drill.yml: nie ma czego cofać"
  out=$( cd "$DD" && docker compose -f "$DD/docker-compose.drill.yml" down 2>&1 ); rc=$?
  printf '%s\n' "$out" | tail -n 6 | cut -c1-200
  [ "$rc" -eq 0 ] || { say "BŁĄD: compose down zakończył się kodem $rc"; exit 2; }
  say "=== ROLLBACK ZAKOŃCZONY. Obraz i pliki w $DD zostają (ponowny deploy je nadpisze). Wyniki drilla w manifeście kopii zostają."
  exit 0
}

main() {
  export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
  SD=${SD:-/share/Container/glucohost-test/deploy-state}
  mkdir -p "$SD"
  # Container Station nie pozwala temu kontu zapisać konfiguracji dockera (permission denied przy compose up/build): własny DOCKER_CONFIG.
  export DOCKER_CONFIG=${DOCKER_CONFIG:-$SD/dockercfg}; mkdir -p "$DOCKER_CONFIG"
  case "${MODE:-deploy}" in
    deploy) deploy ;;
    verify) verify_mode ;;
    run) run_mode ;;
    rollback) rollback ;;
    *) stop "MODE ma być jednym z: deploy, verify, run, rollback (jest: $MODE)" ;;
  esac
}
[ -n "${DRILL_SOURCE_ONLY:-}" ] || main </dev/null
