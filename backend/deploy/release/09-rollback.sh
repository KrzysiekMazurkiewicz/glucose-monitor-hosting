# 09: ROLLBACK (tylko przy problemie po wdrożeniu): tag rollback -> :staging i :testmode, odtworzenie samych api i orchestrator.
# Nie rusza bazy (migracje 028 i nowsze są addytywne, a stare obrazy z nimi działają: wniosek z SQL, nie z testu) ani innych usług.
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
  # Traefik jako jedyne proxy (../TRAEFIK-ONLY-QNAP.md): po przełączeniu api stoi też w sieci edge, więc nakładka musi być w tej liście. Bez pliku-znacznika lista bez zmian.
  if [ -f "$ST/traefik-only.enabled" ]; then DC="$DC -f $ST/docker-compose.traefik-only.yml"; echo "compose: + docker-compose.traefik-only.yml (traefik-only.enabled)"; fi
  cd "$ST" || exit 1
  T=$(cat "$SD/tag-rollback" 2>/dev/null)
  [ -n "$T" ] || { echo "STOP: brak tagu rollback w $SD/tag-rollback"; exit 1; }
  docker image inspect glucohost-backend:$T glucohost-orchestrator:$T >/dev/null 2>&1 || { echo "STOP: brak obrazów :$T"; exit 1; }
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
