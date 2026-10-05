# 03: budowa obrazów api i orchestrator z rozpakowanego, zweryfikowanego commita. Wymaga: SHA=<7 znaków commita> COPY=<katalog backend/ rozpakowanej kopii na QNAP-ie>.
# Działające kontenery nie są ruszane (tagi :staging i :testmode zostają). Nowe tagi: cand-$SHA. Wymaga internetu (npm, apt, repo MongoDB). Uruchamiaj z ssh -o ServerAliveInterval=30.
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
  : "${SHA:?ustaw SHA=<7 znaków commita>}"; : "${COPY:?ustaw COPY=<katalog backend/ kopii na QNAP-ie>}"
  [ -f "$COPY/deploy/staging/Dockerfile" ] && [ -f "$COPY/Dockerfile.orchestrator" ] || { echo "STOP: $COPY nie wygląda na katalog backend/"; exit 1; }
  cd "$COPY" || exit 1
  echo "=== budowa api (kilka minut)"; t0=$(date +%s)
  docker build -f deploy/staging/Dockerfile -t glucohost-backend:cand-$SHA . > "$SD/budowa-api.log" 2>&1; rc1=$?
  echo "api: kod $rc1 ($(($(date +%s)-t0)) s), log: $SD/budowa-api.log"
  echo "=== budowa orchestratora (kilka minut)"; t0=$(date +%s)
  docker build -f Dockerfile.orchestrator -t glucohost-orchestrator:cand-$SHA . > "$SD/budowa-orch.log" 2>&1; rc2=$?
  echo "orchestrator: kod $rc2 ($(($(date +%s)-t0)) s), log: $SD/budowa-orch.log"
  [ "$rc1" = 0 ] && [ "$rc2" = 0 ] || { echo "BUDOWA NIEUDANA: ostatnie linie logów:"; tail -5 "$SD/budowa-api.log" "$SD/budowa-orch.log"; exit 1; }
  docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}' | grep -E ":cand-$SHA "
}
main </dev/null
