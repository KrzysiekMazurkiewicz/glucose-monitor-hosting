# 02: kopia bazy (backup-db.sh) + tagi rollback obecnych obrazów api i orchestrator. Nic nie restartuje.
# Tag dostaje wyłącznie obraz, na którym kontener faktycznie działa (sprawdzam ID). Tag rollback: ROLLBACK_TAG (domyślnie rollback-RRRRMMDD).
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
  cd "$ST" || exit 1
  echo "=== backup-db.sh"
  ./backup-db.sh || { echo "BACKUP NIEUDANY, przerywam (nic nie otagowano)"; exit 1; }
  LAST=$(ls -1t "$ST"/backups/glucohost-*.sql.gz | head -1)
  echo "plik: $LAST"; ls -la "$LAST"
  echo "rozmiar: $(wc -c < "$LAST") B, gzip -t: $(gzip -t "$LAST" && echo OK)"
  echo "CREATE TABLE w zrzucie: $(gzip -dc "$LAST" | grep -c '^CREATE TABLE ')"
  echo "COPY public.instances w zrzucie: $(gzip -dc "$LAST" | grep -c '^COPY public.instances ')"
  echo "$LAST" > "$SD/plik-kopii"
  echo "=== tagi rollback"
  T=${ROLLBACK_TAG:-rollback-$(date +%Y%m%d)}
  if docker image inspect glucohost-backend:$T >/dev/null 2>&1 || docker image inspect glucohost-orchestrator:$T >/dev/null 2>&1; then T=$T-$(date +%H%M); fi
  for pair in "api:glucohost-backend:staging" "orchestrator:glucohost-orchestrator:testmode"; do
    svc=${pair%%:*}; tag=${pair#*:}
    cid=$(docker inspect glucohost-staging-$svc-1 --format '{{.Image}}')
    tid=$(docker image inspect "$tag" --format '{{.Id}}')
    if [ "$cid" != "$tid" ]; then echo "STOP: $svc działa na $cid, a tag $tag wskazuje $tid. Nie taguję."; exit 1; fi
    echo "$svc: kontener i tag $tag zgodne ($cid)"
  done
  docker tag glucohost-backend:staging glucohost-backend:$T && docker tag glucohost-orchestrator:testmode glucohost-orchestrator:$T || { echo "docker tag nieudany"; exit 1; }
  echo "$T" > "$SD/tag-rollback"
  echo "otagowano jako :$T"; docker images --format '{{.Repository}}:{{.Tag}} {{.ID}}' | grep -E ":$T "
}
main </dev/null
