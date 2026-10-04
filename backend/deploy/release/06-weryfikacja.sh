# 06: weryfikacja po wdrożeniu (tylko odczyt: docker inspect/exec GET, psql SELECT, sha256sum). Porównuje ze stanem zapisanym przez 01. Żadnych plików .env*.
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
  ST=${ST:-/share/Container/glucohost-staging/backend/deploy/staging}
  PSQL="docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -Atc"
  echo "=== stos po wdrożeniu"
  docker ps -a --filter label=com.docker.compose.project=glucohost-staging --format '{{.Names}}|{{.Status}}|{{.Image}}' | sort | tr '|' '\t'
  echo "=== obrazy działających kontenerów api i orchestrator"
  for s in api orchestrator; do echo "$s: $(docker inspect glucohost-staging-$s-1 --format 'ID={{.Image}} tag={{.Config.Image}} start={{.State.StartedAt}} restarty={{.RestartCount}}')"; done
  echo "=== /healthz i /readyz API (wewnątrz kontenera, 127.0.0.1:3000)"
  for p in healthz readyz; do printf '%s -> ' $p; docker exec glucohost-staging-api-1 node -e "require('http').get('http://127.0.0.1:3000/$p',r=>{console.log(r.statusCode);process.exit(0)}).on('error',e=>{console.log('ERR '+e.message);process.exit(1)})"; done
  echo "=== nginx (kontener web) -> api: /healthz i /readyz przez proxy (wykrywa nieaktualny adres api trzymany przez nginx; błąd HTTP wypisze wget)"
  for p in healthz readyz; do printf '%s -> ' $p; docker exec glucohost-staging-web-1 wget -q -O - "http://127.0.0.1/$p" 2>&1 | head -c 200; echo; done
  echo "port opublikowany przez web: $(docker port glucohost-staging-web-1 80/tcp 2>&1 | head -1)  (8088 to osobny kontener glucohost-preview, nie ten stos)"
  echo "=== /healthz orchestratora (wewnątrz kontenera)"
  docker exec glucohost-staging-orchestrator-1 node -e "const p=process.env.ORCHESTRATOR_HEALTH_PORT||8081; require('http').get('http://127.0.0.1:'+p+'/healthz',r=>{console.log(r.statusCode);process.exit(0)}).on('error',e=>{console.log('ERR '+e.message);process.exit(1)})"
  for c in api orchestrator; do
    n=glucohost-staging-$c-1
    echo "=== logi $c: linie o migracjach (max 15)"; docker logs $n 2>&1 | grep -i 'migrat' | cut -c1-240 | head -15
    echo "=== logi $c: wpisy poziomu error/fatal (max 15)"; docker logs $n 2>&1 | grep -E '"level":"(error|fatal)"|"level":(50|60)[,}]' | cut -c1-240 | head -15
    echo "(linii logu $c: $(docker logs $n 2>&1 | wc -l); error/fatal: $(docker logs $n 2>&1 | grep -cE '"level":"(error|fatal)"|"level":(50|60)[,}]'))"
  done
  echo "=== migracje 028 i nowsze w bazie"; $PSQL "SELECT name || '  ' || applied_at::text FROM schema_migrations WHERE name >= '028' ORDER BY name" 2>&1
  echo "=== indeksy hosta instancji"; $PSQL "SELECT indexname FROM pg_indexes WHERE indexname IN ('instances_canonical_host_uq','instances_legacy_host_uq') ORDER BY 1" 2>&1
  echo "=== instancje: razem / z canonical_host / z legacy_host"; $PSQL "SELECT count(*) || ' / ' || count(canonical_host) || ' / ' || count(legacy_host) FROM instances" 2>&1
  echo "=== wszystkie kontenery: różnice przed -> po (oczekiwane tylko api i orchestrator)"
  docker ps -a --format '{{.Names}}' | sort | while read -r c; do docker inspect "$c" --format '{{.Name}} {{.State.Status}} started={{.State.StartedAt}} restarts={{.RestartCount}} image={{.Image}}'; done | sed 's#^/##' > "$SD/po-kontenery.txt"
  echo "kontenerów przed: $(wc -l < "$SD/przed-kontenery.txt"), po: $(wc -l < "$SD/po-kontenery.txt")"
  # diff na QNAP-ie (busybox) wypisuje format ujednolicony: stąd -u i filtr na linie z + i - (bez nagłówków ---/+++).
  diff -u "$SD/przed-kontenery.txt" "$SD/po-kontenery.txt" | grep -E '^[-+]' | grep -vE '^(---|\+\+\+)' | awk '{print $1, $2, $3, $4}' | sed 's/^/  /'
  echo "=== ns-*: liczba i stan przed -> po"
  grep '^ns-' "$SD/po-kontenery.txt" | awk '{print $1, $2}' > "$SD/po-ns.txt"
  echo "przed: $(wc -l < "$SD/przed-ns.txt"), po: $(wc -l < "$SD/po-ns.txt")"
  diff "$SD/przed-ns.txt" "$SD/po-ns.txt" && echo "ns-*: BEZ ZMIAN (liczba i stan)"
  # Bez podstawiania procesów <( ): zdalne sh to bash w trybie POSIX i takiej składni nie przyjmuje.
  grep '^ns-' "$SD/przed-kontenery.txt" > "$SD/przed-ns-pelne.txt"
  grep '^ns-' "$SD/po-kontenery.txt" > "$SD/po-ns-pelne.txt"
  diff "$SD/przed-ns-pelne.txt" "$SD/po-ns-pelne.txt" && echo "ns-*: BEZ ZMIAN (start, restarty, obraz identyczne)"
  echo "=== traefik/dynamic: sumy kontrolne przed -> po (bez treści)"
  ( cd "$ST/traefik/dynamic" && sha256sum *.yml ) > "$SD/po-traefik.sha"
  diff "$SD/przed-traefik.sha" "$SD/po-traefik.sha" && echo "traefik/dynamic: BEZ ZMIAN ($(wc -l < "$SD/po-traefik.sha") plików, sumy identyczne)"
  echo "=== adres IP api przed -> po (nginx trzyma adres z chwili startu: przy zmianie sprawdź sekcję nginx -> api powyżej)"
  echo "przed: $(cat "$SD/przed-api-ip.txt")"
  echo "po:    $(docker inspect glucohost-staging-api-1 --format '{{range $n,$c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}')"
}
main </dev/null
