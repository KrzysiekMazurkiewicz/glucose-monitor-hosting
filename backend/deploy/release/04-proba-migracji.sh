# B3b: PRÓBA GENERALNA migracji na KOPII prawdziwej bazy stagingu, w jednorazowym Postgresie ghtest-mig-pg (dane zostają na NAS-ie, nic nie dotyka działającego stosu).
# Zrzut (backup-db.sh) -> Postgres 16 ghtest-mig-pg -> migrate.js z NOWEGO obrazu orchestratora -> porównanie liczników przed/po -> sprzątanie.
# Bez własnej sieci Dockera: Postgres próby ma --network none, a migrate.js wchodzi do jego przestrzeni sieciowej (--network container:) i łączy się
# przez 127.0.0.1. Na QNAP-ie każde `docker network create/rm` przebudowuje Virtual Switch w QTS i restartuje kontener webtop (pulpit właściciela).
# Całość w funkcji main wywoływanej z </dev/null: powłoka parsuje całą funkcję przed wykonaniem, więc polecenia czytające stdin
# (np. docker compose exec -T w backup-db.sh) nie zjedzą reszty skryptu podawanego przez: ssh ... sh -s < plik.
main() {
  export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
  SD=${SD:-/share/Container/glucohost-test/deploy-state}; mkdir -p "$SD"
  IMG=glucohost-orchestrator:cand-${SHA:?ustaw SHA}
  BACKUP=${BACKUP:-$(cat "$SD/plik-kopii" 2>/dev/null)}
  PGIMG=postgres:16.14-alpine3.23
  PG=ghtest-mig-pg; DBURL="postgres://postgres:pw@127.0.0.1:5432/glucohost"
  cleanup() { docker rm -fv "$PG" >/dev/null 2>&1; }
  trap cleanup EXIT
  docker image inspect "$IMG" >/dev/null 2>&1 || { echo "STOP: brak obrazu $IMG"; exit 1; }
  [ -s "$BACKUP" ] || { echo "STOP: brak zrzutu $BACKUP"; exit 1; }
  docker ps -a --format '{{.Names}}' | grep -qx "$PG" && { echo "STOP: $PG już istnieje"; exit 1; }
  docker run -d --name "$PG" --network none --memory 512m -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=glucohost "$PGIMG" >/dev/null || { echo "nie wstał Postgres próby"; exit 1; }
  i=0; until docker exec "$PG" pg_isready -U postgres -d glucohost >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 60 ] || { echo "Postgres próby nie wstał"; exit 1; }; sleep 1; done
  sleep 2
  echo "=== odtwarzam zrzut ($(wc -c < "$BACKUP") B) do kopii (ghtest-mig-pg)"
  gzip -dc "$BACKUP" | docker exec -i "$PG" psql -U postgres -d glucohost -q -v ON_ERROR_STOP=0 > $SD/proba-odtwarzanie.log 2>&1
  echo "linie ERROR przy odtwarzaniu: $(grep -c 'ERROR' $SD/proba-odtwarzanie.log)"; grep 'ERROR' $SD/proba-odtwarzanie.log | sort | uniq -c | sort -rn | head -5 | cut -c1-200
  Q() { docker exec "$PG" psql -U postgres -d glucohost -Atc "$1" 2>&1; }
  snap() {
    for t in instances subscriptions subscription_entitlements features plan_features plans accounts; do
      r=$(Q "SELECT CASE WHEN to_regclass('public.$t') IS NULL THEN '(brak tabeli)' ELSE (SELECT count(*)::text FROM public.$t) END"); printf '  %-26s %s\n' "$t" "$r"
    done
  }
  echo "=== PRZED migracją (kopia prawdziwych danych):"; snap
  echo "  ostatnie migracje: $(Q "SELECT string_agg(name, ', ' ORDER BY name DESC) FROM (SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 4) s")"
  echo "=== migrate.js z nowego obrazu ($IMG):"
  docker run --rm --network "container:$PG" -e DATABASE_URL="$DBURL" "$IMG" node dist/scripts/migrate.js 2>&1 | tail -6
  echo "=== PO migracji:"; snap
  echo "  ostatnie migracje: $(Q "SELECT string_agg(name, ', ' ORDER BY name DESC) FROM (SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 5) s")"
  echo "  indeksy hosta: $(Q "SELECT string_agg(indexname, ', ') FROM pg_indexes WHERE indexname IN ('instances_canonical_host_uq','instances_legacy_host_uq')")"
  echo "  instancje z canonical_host / legacy_host: $(Q "SELECT count(canonical_host)||' / '||count(legacy_host) FROM instances")"
  echo "  entitlements wg źródła: $(Q "SELECT string_agg(source||'='||n, ', ') FROM (SELECT source, count(*) n FROM subscription_entitlements GROUP BY 1) s")"
  echo "=== powtórka (idempotencja, oczekiwane: applied: []):"
  docker run --rm --network "container:$PG" -e DATABASE_URL="$DBURL" "$IMG" node dist/scripts/migrate.js 2>&1 | tail -2
  echo "=== sprzątanie próby (trap): kontener ghtest-mig-pg z wolumenem"
}
main </dev/null
