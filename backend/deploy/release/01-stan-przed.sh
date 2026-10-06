# 01: odczyt stanu stosu glucohost-staging PRZED wdrożeniem. Nic nie zmienia poza plikami stanu w $SD. Nie czyta ani nie wypisuje plików .env*.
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
  # Zapis stanu z wcześniejszego przebiegu nie jest kasowany: ląduje w archiwum, bo mógł być punktem odniesienia sprzed cudzego wdrożenia.
  if ls "$SD"/przed-* >/dev/null 2>&1; then
    ARCH="$SD/archiwum-$(date +%m%d-%H%M%S)"; mkdir -p "$ARCH"
    for f in "$SD"/przed-* "$SD"/po-*; do [ -e "$f" ] && mv "$f" "$ARCH/"; done
    echo "poprzedni zapis stanu przeniesiony do $ARCH"
  fi
  echo "=== obrazy działających kontenerów api i orchestrator"
  for s in api orchestrator; do echo "$s: $(docker inspect glucohost-staging-$s-1 --format 'ID={{.Image}} tag={{.Config.Image}} start={{.State.StartedAt}} zdrowie={{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}')"; done
  echo "=== docker compose ps"; $DC ps 2>&1 | tee "$SD/przed-compose-ps.txt"
  echo "=== adresy IP kontenera api (nginx trzyma adres z chwili startu)"
  docker inspect glucohost-staging-api-1 --format '{{range $n,$c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}' | tee "$SD/przed-api-ip.txt"
  echo "=== wszystkie kontenery: stan, start, restarty, obraz -> przed-kontenery.txt"
  docker ps -a --format '{{.Names}}' | sort | while read -r c; do docker inspect "$c" --format '{{.Name}} {{.State.Status}} started={{.State.StartedAt}} restarts={{.RestartCount}} image={{.Image}}'; done | sed 's#^/##' > "$SD/przed-kontenery.txt"
  echo "kontenerów: $(wc -l < "$SD/przed-kontenery.txt")"
  echo "=== ns-* (liczba i stan)"; grep '^ns-' "$SD/przed-kontenery.txt" | awk '{print $1, $2}' | tee "$SD/przed-ns.txt"; echo "razem ns-*: $(wc -l < "$SD/przed-ns.txt")"
  echo "=== traefik/dynamic: sumy kontrolne (bez treści)"; ( cd "$ST/traefik/dynamic" && sha256sum *.yml ) | tee "$SD/przed-traefik.sha"
  echo "=== baza: ostatnie migracje i liczba instancji"
  docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -Atc "SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 5" 2>&1
  docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -Atc "SELECT count(*) FROM instances" 2>&1 | sed 's/^/instancji: /'
  echo "=== miejsce na dysku i pamięć"; df -h /share/CACHEDEV1_DATA | tail -1; free -m | sed -n 2,3p
}
main </dev/null
