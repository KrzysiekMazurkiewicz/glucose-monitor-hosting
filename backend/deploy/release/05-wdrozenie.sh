# 05: WDROŻENIE: obrazy cand-$SHA stają się :staging i :testmode, potem odtworzenie TYLKO api i orchestrator (up -d --no-deps).
# Nie restartuje postgres, mongo, redis, traefik, web ani docker-guard. Wymaga: SHA=<7 znaków> oraz wcześniej 02 (tag rollback) i 03 (obrazy).
# Wspólny początek (skrypt jest samowystarczalny, bo biegnie przez: ssh krzymaz@ADRES "ZMIENNE sh -s" < plik).
# Całość w funkcji main wywoływanej z </dev/null: powłoka parsuje całą funkcję przed wykonaniem, więc polecenia czytające stdin
# (np. docker compose exec -T w backup-db.sh) nie zjedzą reszty skryptu podawanego przez: ssh ... sh -s < plik.
main() {
  export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
  ST=${ST:-/share/Container/glucohost-staging/backend/deploy/staging}
  SD=${SD:-/share/Container/glucohost-test/deploy-state}
  mkdir -p "$SD"
  # Container Station nie pozwala temu kontu zapisać konfiguracji dockera (permission denied przy compose up/build): własny DOCKER_CONFIG.
  export DOCKER_CONFIG=${DOCKER_CONFIG:-$SD/dockercfg}; mkdir -p "$DOCKER_CONFIG"
  # Ta sama lista czterech plików compose co działający stos (z etykiety kontenera), profil real-deps.
  DC="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file $ST/.env.staging --profile real-deps"
  : "${SHA:?ustaw SHA=<7 znaków commita>}"
  cd "$ST" || exit 1
  for i in glucohost-backend glucohost-orchestrator; do
    docker image inspect $i:cand-$SHA >/dev/null 2>&1 || { echo "STOP: brak obrazu $i:cand-$SHA (uruchom 03)"; exit 1; }
  done
  [ -s "$SD/tag-rollback" ] || { echo "STOP: brak tagu rollback (uruchom 02)"; exit 1; }
  echo "tag rollback: $(cat "$SD/tag-rollback")"
  echo "=== bezpiecznik: symulacja przed zmianą obrazów (oczekiwane: oba kontenery Running, bez Recreate)"
  out=$($DC --dry-run up -d --no-deps api orchestrator 2>&1)
  echo "$out" | sed -E 's/time="[^"]*" //' | sort -u
  echo "$out" | grep -q 'Recreate' && { echo "STOP: compose widzi dryf konfiguracji jeszcze przed zmianą obrazów. Nie wdrażam."; exit 1; }
  docker tag glucohost-backend:cand-$SHA glucohost-backend:staging
  docker tag glucohost-orchestrator:cand-$SHA glucohost-orchestrator:testmode
  date +%s > "$SD/wdrozenie.start"
  echo "=== docker compose up -d --no-deps api orchestrator"
  $DC up -d --no-deps api orchestrator 2>&1
  echo "compose up: kod $?"
  echo "=== czekam na zdrowie (do 6 min)"
  i=0
  while [ $i -lt 120 ]; do
    a=$(docker inspect glucohost-staging-api-1 --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' 2>/dev/null)
    o=$(docker inspect glucohost-staging-orchestrator-1 --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' 2>/dev/null)
    [ "$a" = healthy ] && [ "$o" = healthy ] && break
    i=$((i+1)); sleep 3
  done
  echo "po $((i*3)) s: api=$a orchestrator=$o"
  [ "$a" = healthy ] && [ "$o" = healthy ] || echo "UWAGA: nie ma stanu healthy, rozważ cofnięcie (09-rollback.sh) i pokaż surowe logi"
}
main </dev/null
