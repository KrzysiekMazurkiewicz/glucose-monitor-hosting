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
  # Traefik jako jedyne proxy (../TRAEFIK-ONLY-QNAP.md): po przełączeniu api stoi też w sieci edge, więc nakładka musi być w tej liście. Bez pliku-znacznika lista bez zmian.
  if [ -f "$ST/traefik-only.enabled" ]; then DC="$DC -f $ST/docker-compose.traefik-only.yml"; echo "compose: + docker-compose.traefik-only.yml (traefik-only.enabled)"; fi
  : "${SHA:?ustaw SHA=<7 znaków commita>}"
  cd "$ST" || exit 1
  for i in glucohost-backend glucohost-orchestrator; do
    docker image inspect $i:cand-$SHA >/dev/null 2>&1 || { echo "STOP: brak obrazu $i:cand-$SHA (uruchom 03)"; exit 1; }
  done
  [ -s "$SD/tag-rollback" ] || { echo "STOP: brak tagu rollback (uruchom 02)"; exit 1; }
  T=$(cat "$SD/tag-rollback")
  echo "tag rollback: $T"
  # Tag rollback musi wskazywać obrazy, na których kontenery działają TERAZ. Gdy ktoś wdrożył w międzyczasie (albo 02 nie było po ostatnim wdrożeniu),
  # cofnięcie wróciłoby do starszego stanu, a nie do tego sprzed tego wdrożenia: wtedy STOP.
  for pair in "api:glucohost-backend" "orchestrator:glucohost-orchestrator"; do
    svc=${pair%%:*}; img=${pair#*:}
    cid=$(docker inspect glucohost-staging-$svc-1 --format '{{.Image}}')
    rid=$(docker image inspect "$img:$T" --format '{{.Id}}' 2>/dev/null)
    [ "$cid" = "$rid" ] || { echo "STOP: $img:$T wskazuje ${rid:-brak}, a $svc działa na $cid. Tag rollback jest nieaktualny. Uruchom 02 ponownie."; exit 1; }
  done
  echo "tag rollback zgodny z działającymi obrazami api i orchestrator"
  echo "=== bezpiecznik: symulacja przed zmianą obrazów (oczekiwane: oba kontenery Running, bez Recreate)"
  out=$($DC --dry-run up -d --no-deps api orchestrator 2>&1); rc=$?
  echo "$out" | sed -E 's/time="[^"]*" //' | sort -u
  # symulacja, która sama się nie udała (zły plik compose, brak obrazu, błąd demona), nie jest „brakiem dryfu”
  [ "$rc" -eq 0 ] || { echo "STOP: symulacja compose zakończyła się kodem $rc (wynik wyżej). Nie wdrażam."; exit 1; }
  echo "$out" | grep -q 'Recreate' && { echo "STOP: compose widzi dryf konfiguracji jeszcze przed zmianą obrazów. Nie wdrażam."; exit 1; }
  # Sprawdzenie na sucho (wdrożenie 8.10.2026: nowe API odmówiło startu, bo reguła wymagała zmiennej, której compose mu nie daje, a strona przez 7 min
  # zwracała 502): kod nowego obrazu ocenia reguły startu na env DZIAŁAJĄCEGO kontenera (bezpiecznik wyżej = ten env to konfiguracja compose).
  # Bez sieci, nic nie zapisuje, wypisuje tylko nazwy zmiennych. Gdy nie przejdzie, STOP przed zmianą tagów: działają stare obrazy, bez przerwy.
  echo "=== sprawdzenie na sucho: reguły startu nowych obrazów na konfiguracji działających kontenerów"
  for pair in "api:glucohost-backend" "orchestrator:glucohost-orchestrator"; do
    svc=${pair%%:*}; img=${pair#*:}
    docker exec glucohost-staging-$svc-1 env | docker run --rm -i --network none --entrypoint node "$img:cand-$SHA" dist/scripts/check-production-config.js "$svc"
    rc=$?
    [ "$rc" -eq 0 ] || { echo "STOP: nowy $svc odmówiłby startu albo nie dało się tego sprawdzić (kod $rc, nazwy zmiennych wyżej). Nic nie zmieniłem."; exit 1; }
  done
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
