# Mongo as a replica set and change streams on the QNAP (GLUCOSE_SOURCE=changestream)

## Streszczenie po polsku

Runbook przełącza Mongo stosu na QNAP-ie z pojedynczego `mongod` na jednowęzłowy replica set i włącza w orchestratorze change streams
(`GLUCOSE_SOURCE=changestream`): orchestrator dowiaduje się o nowym odczycie w chwili zapisu do Mongo, zamiast co minutę pytać każdego
Nightscouta przez HTTP. Odpytywanie zostaje jako kontrola (pełne 24 h co godzinę, statystyki co 30 min) i jako tryb awaryjny.

Kolejność: kopia Postgresa i wszystkich baz Mongo → klucz (`keyFile`) w osobnym wolumenie Dockera → odtworzenie samego kontenera `mongo`
z nakładką `docker-compose.mongo-replset.yml` → od razu `init-replset.sh` (między tymi dwoma krokami Nightscouty nie zapisują, ok. 1 min) →
sprawdzenie liczby dokumentów (przed = po), Nightscoutów i zapisu z xDripa → `GLUCOSE_SOURCE=changestream` w `.env.testmode` i odtworzenie
razem `api` i `orchestrator` (oba czytają `.env.testmode`; samo `orchestrator` zatrzymałoby następne wdrożenie na kontroli dryfu w 05), ze
sprawdzeniem nginx → api jak w 05 → obserwacja 24 h. Okno ok. 15 minut; dwie osoby korzystające z instancji uprzedzić dzień wcześniej
i tuż przed. Cofnięcie w każdej chwili: `GLUCOSE_SOURCE` usunąć i odtworzyć razem `api` i `orchestrator`, a `mongo` odtworzyć bez nakładki
(dane zostają, sprawdzone; na dłuższe cofnięcie patrz R2).
Samo wdrożenie `main` niczego tu nie przełącza: bez tego runbooka Mongo zostaje bez replica set, a orchestrator odpytuje jak dotąd.

## What this does and why

- Today the orchestrator asks every running Nightscout over HTTP every minute for the last 24 h of readings (`services/glucose.ts`).
  With `GLUCOSE_SOURCE=changestream` it opens one MongoDB change stream (`services/glucose-stream.ts`) and updates the glucose snapshot the
  moment Nightscout writes a reading. Polling stays as the hourly check and takes over automatically whenever the stream is not working.
- Change streams need a replica set. One member is enough; nothing is replicated anywhere, the data stays on the same volume.
- Mongo runs with `--auth`, and a replica set with authentication needs a keyfile. Without it mongod refuses to start
  (`BadValue: security.keyFile is required when authorization is enabled with replica sets`), so the keyfile comes first.
- mongod started with `--replSet` accepts no writes until `rs.initiate()` has run: Nightscout answers uploads with HTTP 500. That is why the
  change is a separate overlay file (never part of a normal deployment) and why step 7 follows step 6 immediately.

What was tested before this runbook was written (Docker, `mongo:7.0.43` with the digest of the stack, `nightscout/cgm-remote-monitor:15.0.8`,
the backend's mongodb driver): the keyfile requirement above; Nightscout without `replicaSet` in its `MONGODB_URI` keeps reading and writing
after the switch (in the test it reconnected by itself; on the QNAP every Nightscout process exited once and its restart policy brought it
back within seconds – see step 6); the orchestrator's `MONGO_ADMIN_URI` (no `replicaSet` either) discovers the set,
creates tenants and watches the whole deployment with the root user; `mongodump` like the backup container works; document counts before =
after; the rollback (mongod without `--replSet` on the same volume) keeps every document and Nightscout writes again; a fresh volume
(new server) starts with the overlay and initiates the same way.

## Before you start

- The backend version with change streams is deployed (`backend/deploy/release`, steps 01–07) and migration 044 is applied:
  ```
  docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -Atc "SELECT name FROM schema_migrations WHERE name='044_glucose_stream.sql'"
  ```
  prints `044_glucose_stream.sql`. If not: stop here, deploy first.
- One person on the QNAP at a time; no deployment, backup restore or drill running. Not between 00:50 and 01:30 (nightly backup).
- Tell the two people who use the instances a day before and again 15 minutes before: "For about one minute Nightscout will not accept
  uploads; xDrip/AAPS keep the readings and send them again. A few minutes later the GlucareHub panel is unavailable for about a minute
  and alarms pause for that minute. Please check the app afterwards." Alarms keep running on the last data while Nightscout cannot write.
- About 15 minutes. Free disk: the Mongo dump is small (megabytes), the oplog grows to at most 1 GB over weeks.

Every command below runs in an ssh session on the QNAP (`ssh krzymaz@192.168.68.140`) unless it says "on your computer".
Set these first in that session (the same values as `backend/deploy/release/*`):

```
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
export DOCKER_CONFIG=/share/Container/glucohost-test/deploy-state/dockercfg; mkdir -p "$DOCKER_CONFIG"
ST=/share/Container/glucohost-staging/backend/deploy/staging
DC="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file $ST/.env.staging --profile real-deps"
# Traefik as the only proxy (../../deploy/TRAEFIK-ONLY-QNAP.md): with the marker file the stack runs with this overlay too – without it,
# recreating api in step 9 would drop it from the proxy-edge network (panel and API unreachable through the edge proxy)
[ -f "$ST/traefik-only.enabled" ] && DC="$DC -f $ST/docker-compose.traefik-only.yml"
MIMG=mongo:7.0.43@sha256:9854f7139445d766a9523571d6f047530c45547460ffcf8259eb2bf4264632ca
# wait until a container is healthy, at most $2 seconds (never an endless loop while Nightscout cannot write)
wait_healthy() {
  n=0
  while [ "$(docker inspect "$1" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' 2>/dev/null)" != healthy ]; do
    n=$((n+3)); if [ "$n" -ge "$2" ]; then echo "STOP: $1 not healthy after $2 s - docker logs --tail 30 $1, then Troubleshooting or rollback"; return 1; fi
    sleep 3
  done
  echo "$1 healthy"
}
# after api was recreated nginx (container web) may keep the old api address and answer 502: gentle reload, as 05-wdrozenie.sh does
nginx_check() {
  if docker exec glucohost-staging-web-1 wget -q -O /dev/null http://127.0.0.1/healthz 2>/dev/null; then echo "nginx -> api OK"; return 0; fi
  echo "nginx keeps the old api address: nginx -s reload (the web container is not restarted)"
  docker exec glucohost-staging-web-1 nginx -t && docker exec glucohost-staging-web-1 nginx -s reload
  sleep 3
  printf '/healthz through nginx: '; docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz 2>&1 | head -c 120; echo
}
```

`MIMG` must be the image of the running `mongo` container: `docker inspect glucohost-staging-mongo-1 --format '{{.Config.Image}}'`.

The two helper scripts (`init-replset.sh`, `count-docs.sh`, this directory) read the root connection string from the orchestrator container's
environment (`MONGO_ADMIN_URI_FROM`), run `mongosh` inside the mongo container (`MONGO_CONTAINER`) and never print the connection string or a
password. Run them from your computer with the repository clone, like the release scripts:

```
# on your computer, in the repository
Q=krzymaz@192.168.68.140
M="DOCKER_CONFIG=/share/Container/glucohost-test/deploy-state/dockercfg MONGO_ADMIN_URI_FROM=glucohost-staging-orchestrator-1 MONGO_CONTAINER=glucohost-staging-mongo-1"
```

## 1. State before (read only)

```
docker ps --format '{{.Names}} {{.Status}}' | grep -E 'glucohost-staging-(mongo|orchestrator|api)|^ns-'
docker inspect glucohost-staging-mongo-1 --format '{{json .Config.Cmd}}'
df -h /share/CACHEDEV1_DATA | tail -1
```

Expected: all `Up ... (healthy)`; the command is `["mongod","--wiredTigerCacheSizeGB","0.25","--auth","--bind_ip_all"]` (no `--replSet`).
Note the `ns-*` containers and their state.

Document counts per database and collection (on your computer):

```
ssh $Q "$M sh -s" < backend/ops/mongo/count-docs.sh > counts-before.txt; echo "exit $?"; wc -l counts-before.txt
```

## 2. Backup

Postgres (the existing script, writes `backups/glucohost-<time>.sql.gz` in `$ST`):

```
cd $ST && ./backup-db.sh
```

All Mongo databases in one compressed archive, next to it. The password stays inside the mongo container: it comes from the container's own
environment and reaches `mongodump` / `mongorestore` as a config file on a file descriptor (`--config=/dev/fd/3`), so it is in no command line
(`ps` on the QNAP) and in no file on disk – like the backup container does it:

```
cd $ST && umask 077 && T=$(date +%Y%m%d-%H%M%S)
MONGO_TOOL='"$@" --config=/dev/fd/3 -u "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin 3<<EOF
password: '"'"'$(printf %s "$MONGO_INITDB_ROOT_PASSWORD" | sed "s/'"'"'/'"''"'/g")'"'"'
EOF'
docker exec glucohost-staging-mongo-1 sh -c "$MONGO_TOOL" sh mongodump --quiet --archive --gzip > backups/mongo-all-$T.archive.gz; echo "dump exit $?"
gzip -t backups/mongo-all-$T.archive.gz && ls -l backups/mongo-all-$T.archive.gz
docker exec -i glucohost-staging-mongo-1 sh -c "$MONGO_TOOL" sh mongorestore --quiet --dryRun --archive --gzip < backups/mongo-all-$T.archive.gz; echo "dry run exit $?"
```

Expected: `dump exit 0`, `gzip -t` silent, a file of some hundred kilobytes or more, `dry run exit 0`. Keep `MONGO_TOOL` in the session:
the data restore at the end of section R uses it too. The archive holds health data: it stays in
`$ST/backups` on the NAS (not in `web/`, not copied off the NAS unencrypted) and can be deleted after 30 days. The nightly backup container
keeps its own encrypted copies independently of this.

## 3. Keyfile (once)

A random key in its own Docker volume: not in the repository, not in `.env`, not readable from the host shell. Owner 999 is the `mongodb`
user of the image, mode 400 is what mongod demands.

```
docker volume create glucohost-staging-mongokey
docker run --rm --network none -v glucohost-staging-mongokey:/key --entrypoint sh $MIMG -c \
  'set -e; umask 077; [ -s /key/keyfile ] || openssl rand -base64 756 > /key/keyfile; chown 999:999 /key/keyfile; chmod 400 /key/keyfile; ls -ln /key/keyfile'
```

Expected: `-r-------- 1 999 999 1024 ... /key/keyfile`. Running it again keeps the existing key. The key is only for members of the set to
trust each other; with one member it protects nothing that the passwords do not, and losing it only means creating a new one.

## 4. The overlay file

On your computer:

```
ssh $Q "cat > /share/Container/glucohost-staging/backend/deploy/staging/docker-compose.mongo-replset.yml" < backend/deploy/staging/docker-compose.mongo-replset.yml
shasum -a 256 backend/deploy/staging/docker-compose.mongo-replset.yml
ssh $Q "sha256sum /share/Container/glucohost-staging/backend/deploy/staging/docker-compose.mongo-replset.yml"
```

The two sums must be equal. Then on the QNAP, a dry run:

```
$DC -f $ST/docker-compose.mongo-replset.yml config --quiet && echo config-ok
$DC -f $ST/docker-compose.mongo-replset.yml --dry-run up -d --no-deps mongo 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
```

Expected: `config-ok`; the dry run recreates only `glucohost-staging-mongo-1` (no other container named). If it names others: stop.

## 5. Window starts

Tell the two users "now". Note the time. Steps 6 and 7 directly one after the other.

## 6. Restart `mongo` with the overlay

```
$DC -f $ST/docker-compose.mongo-replset.yml up -d --no-deps mongo
wait_healthy glucohost-staging-mongo-1 90
docker inspect glucohost-staging-mongo-1 --format '{{json .Config.Cmd}}'
```

Expected: `glucohost-staging-mongo-1 healthy` within about 30 s, the command now ends with
`"--replSet","rs0","--keyFile","/etc/mongo-keyfile/keyfile","--oplogSize","1024"`. From now until step 7 Nightscout cannot write (HTTP 500 to uploads).
On the QNAP (6.10.2026) mongo was healthy after 6 s and steps 6–7 together took about 10 s. Every Nightscout process exited once when its
connection dropped (`TypeError … run-with-callback.js`) and Docker's restart policy started it again within seconds (`RestartCount` 1);
they reconnected to the set without anything else to do. So right after step 7 the `ns-*` containers show `Up … seconds`: that is expected.
`STOP: … not healthy after 90 s` (the container keeps restarting): `docker logs --tail 30 glucohost-staging-mongo-1`, see "Troubleshooting",
or roll back right away (section R2) – every Nightscout is without writes until mongo is back.

## 7. Initiate the replica set

On your computer:

```
ssh $Q "$M RS_HOST=mongo:27017 sh -s" < backend/ops/mongo/init-replset.sh; echo "exit $?"
```

Expected:

```
initiated replica set rs0 with member mongo:27017
OK: replica set rs0 PRIMARY, members: mongo:27017
exit 0
```

`mongo:27017` is the address every client uses (Nightscout containers via `MONGO_INTERNAL_HOST`, the orchestrator and the backup container
via the service name `mongo`); it must not be the container's own hostname. Running the script again prints `already initiated` and exits 0.
Exit codes: 3 = mongod has no `--replSet` (step 6 did not take effect), 5 = the set exists with another member address (Troubleshooting),
1 = connection or authentication problem (the text says which, never the password).

Writes work again from here on. The outage was the time between steps 6 and 7.

## 8. Checks

Counts (on your computer), then compare:

```
ssh $Q "$M sh -s" < backend/ops/mongo/count-docs.sh > counts-after.txt; echo "exit $?"
diff counts-before.txt counts-after.txt && echo "counts equal"
```

Expected: `counts equal`, or only `entries`, `devicestatus` and `treatments` of instances that uploaded in the meantime are higher
(never lower, no line missing). A lower number or a missing collection: stop, roll back (R1, R2) and keep the backup from step 2.

Nightscout containers (on the QNAP):

```
docker ps --format '{{.Names}} {{.Status}}' | grep '^ns-'
for c in $(docker ps --format '{{.Names}}' | grep '^ns-'); do echo "$c: $(docker logs --since 3m $c 2>&1 | grep -c 'not primary') 'not primary' lines in 3 min"; done
```

Expected: the same `ns-*` as in step 1, `Up` and `healthy` (freshly restarted, see step 6). Lines with `not primary` may appear from the minute between steps 6 and 7;
run the loop again 3 minutes later: all 0.

A real upload: ask one of the two users (or use the test instance) to open xDrip+ / AAPS and check that the newest reading reached
Nightscout (Nightscout page or GlucareHub panel "Dziś"). xDrip+ shows failed uploads in its system status; they go out by themselves.

## 9. Switch the orchestrator to change streams

Add one line to `$ST/.env.testmode` with an editor (the file holds secrets: do not print it, do not paste it anywhere):

```
GLUCOSE_SOURCE=changestream
```

`.env.testmode` is the env file of **both** `api` and `orchestrator`, so editing it changes the compose configuration of both. Recreate them
together: recreating only the orchestrator would leave `api` with the old configuration, and the next deployment would stop at its drift
check (`05-wdrozenie.sh`: "STOP: compose widzi dryf konfiguracji"). The overlay is not needed here (it only concerns `mongo`). The panel and
the API are unavailable for about a minute and the orchestrator (alarms) restarts: tell the two users before this step too.

```
$DC --dry-run up -d --no-deps api orchestrator 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
$DC up -d --no-deps api orchestrator
wait_healthy glucohost-staging-api-1 360 && wait_healthy glucohost-staging-orchestrator-1 360
nginx_check
$DC --dry-run up -d --no-deps api orchestrator 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
docker logs --since 3m glucohost-staging-orchestrator-1 2>&1 | grep -E 'GLUCOSE_SOURCE|glucose_stream' | cut -c1-300
docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -c "SELECT mode, mode_reason, mode_since, last_event_at, idle_count, lost_count FROM glucose_stream_state"
```

Expected: the first dry run recreates both containers (`Recreate` for api and orchestrator, nothing else), both become healthy, `nginx -> api OK`
(or the reload line followed by `{"ok":true…}`), and the second dry run shows both `Running` without `Recreate` – the next deployment will not
stop on drift. Then no `glucose_stream_lost` line and no `GLUCOSE_SOURCE ignored`; the table shows `mode = stream`. After the next upload of a running
instance `last_event_at` is a few seconds after it, and so is `updated_at` of that instance in `glucose_snapshots`: the panel shows the
reading at its next refresh instead of after the next polling round (alarms are still evaluated once a minute, as before).

The window ends here. Tell the two users it is done.

## 10. Watch for 24 hours

Once in the evening and the next morning:

```
docker logs --since 12h glucohost-staging-orchestrator-1 2>&1 | grep -E 'glucose_stream_(lost|quiet|idle|reset|back|skipped)' | cut -c1-300
docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost -c "SELECT mode, mode_reason, mode_since, last_event_at, idle_count, lost_count FROM glucose_stream_state"
docker stats --no-stream glucohost-staging-mongo-1 glucohost-staging-orchestrator-1
```

- `glucose_stream_lost` (warn): the stream stopped (Mongo restart, network) and polling took over with a full fetch; it reconnects by itself.
  Single lines around a restart are fine; a line every few minutes is not (Troubleshooting).
- `glucose_stream_quiet` (warn): 5 minutes without any reading from running instances; nothing switches yet. With a single uploader
  (one person's CGM every 5 minutes, sometimes a few seconds late) single lines now and then are normal.
- `glucose_stream_idle` (warn): 10 minutes without any reading; the orchestrator polls until readings come back (`glucose_stream_back`,
  info). At night with no uploader running this is expected; `idle_count` counts it, so it measures real silence, not a late upload.
- `glucose_stream_skipped` (warn): one change could not be stored three times in a row (the line names the database and collection, never
  the document); it was skipped and that instance is fetched in full by polling. Rare; report the line if it repeats.
- `glucose_stream_reset` (warn): the saved position was too old (orchestrator stopped for a long time); full fetch, new stream. Rare.
- Requests to the Nightscouts, before (polling) and after (stream): `docker logs --since 1h glucohost-staging-orchestrator-1 2>&1 | grep 'glucose poll: nightscout requests' | tail -5`.
  With the stream most lines show `"source":"stream"`, `"requests":0` and every running instance under `"skipped"`; requests appear for the
  30-minute statistics and the hourly full window. Lines with `"source":"poll"` mean the stream was not live in that minute (see above).
- The panel shows current readings for both people; alarms arrive as before (`alert_log` has entries if a rule fired).
- Memory of mongo and orchestrator as before (Mongo cache is unchanged at 0.25 GB; the oplog lives on disk, at most 1 GB).

## R. Rollback (any time, in this order)

R1. Orchestrator back to polling: remove the line `GLUCOSE_SOURCE=changestream` from `$ST/.env.testmode` (or set `poll`), then recreate
`api` and `orchestrator` together, as in step 9 (both read the file; only the orchestrator would stop the next deployment on drift):

```
$DC up -d --no-deps api orchestrator
wait_healthy glucohost-staging-api-1 360 && wait_healthy glucohost-staging-orchestrator-1 360
nginx_check
$DC --dry-run up -d --no-deps api orchestrator 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
```

Expected: both healthy, `nginx -> api OK`, the dry run shows both `Running`. (Even without R1 the orchestrator falls back to polling by itself
when Mongo is no longer a replica set; R1 keeps its log quiet and its configuration honest.)

R2. Mongo standalone again: the command from step 6 **without** the overlay file:

```
$DC up -d --no-deps mongo
wait_healthy glucohost-staging-mongo-1 90
docker inspect glucohost-staging-mongo-1 --format '{{json .Config.Cmd}}'
```

The command is the original one again; the data is the same volume. Nightscout reconnects by itself. Repeat step 8 (counts and Nightscout)
against `counts-after.txt`.

mongod logs a startup warning `Document(s) exist in 'system.replset', but started without --replSet ... The TTL collection monitor will not
start`. Nightscout's data does not depend on it (Nightscout 15 creates no TTL indexes), but MongoDB's own expiry stops: its session list
`config.system.sessions` is never cleaned and grows (thousands of entries a day from the healthcheck alone, hundreds of MB over a year), and the
oplog (up to 1 GB) stays in `local`. Root cannot remove the replica set configuration. So R2 is fine for days or a few weeks; a rollback for
longer than that ends in one of two ways, each in its own window with a fresh backup (step 2):
- turn the replica set on again (steps 4–9; the set comes back as PRIMARY by itself), or
- move the data to a fresh volume: dump everything (step 2), stop `mongo`, create a new data volume, point the `mongo` service at it (e.g.
  a small overlay with `volumes: [<new volume>:/data/db]`), start `mongo` (the image creates the root user on the empty volume), restore
  with `mongorestore` (end of this section, without `--dryRun`), check counts as in step 8. Keep the old volume until everything is verified.

R3. Optional, only when the replica set will not be tried again: delete the overlay file from `$ST` and the key volume
(`docker volume rm glucohost-staging-mongokey`). To try again later, do steps 4–9: the set configuration is still in the data, so mongod
comes back as PRIMARY by itself and `init-replset.sh` only reports `already initiated`.

Data restore from the step 2 archive (only if documents are really missing, it overwrites what was uploaded since the dump):

```
docker exec -i glucohost-staging-mongo-1 sh -c "$MONGO_TOOL" sh mongorestore --quiet --drop --archive --gzip < $ST/backups/mongo-all-<time>.archive.gz; echo "restore exit $?"
```

(`MONGO_TOOL` from step 2; in a new ssh session set it again exactly as there.)

## Things to know afterwards

- The release scripts (`backend/deploy/release`, 01–10) never touch `mongo` (`--no-deps api orchestrator`), so they work unchanged.
  Anyone who recreates `mongo` with compose must add `-f $ST/docker-compose.mongo-replset.yml` as the last file. Without it mongod comes
  back standalone: nothing breaks, the orchestrator polls and logs `glucose_stream_lost` with `reason: not a replica set`.
- A QNAP reboot or `docker restart` keeps the container's command, so the set comes back by itself.
- The backup container (`mongodump` to `mongo:27017`) and the drill (its own throw-away mongod) need no change.
- New server (`backend/docker-compose.yml`, service `mongo-saas`): the same steps with `backend/docker-compose.mongo-replset.yml`, the volume
  `glucohost-mongokey` and `RS_HOST=mongo-saas:27017`. On a fresh volume the image creates the root user first, then step 7 works the same.

## Troubleshooting

- **mongod exits right after step 6**, log `security.keyFile is required` or `permissions on /etc/mongo-keyfile/keyfile are too open` /
  `Unable to acquire security key`: step 3 is missing or the file has the wrong owner or mode. Run step 3 again (it fixes owner and mode),
  then step 6. Or roll back with R2.
- **`init-replset.sh` exit 5** (members are not `mongo:27017`): someone ran `rs.initiate()` without a host, so the member is the container's
  hostname, which Nightscout cannot resolve reliably. Fix the member address once:
  ```
  docker exec glucohost-staging-mongo-1 mongosh --quiet --nodb --norc --eval 'const e = encodeURIComponent; const db = new Mongo("mongodb://" + e(process.env.MONGO_INITDB_ROOT_USERNAME) + ":" + e(process.env.MONGO_INITDB_ROOT_PASSWORD) + "@127.0.0.1:27017/?authSource=admin&directConnection=true").getDB("admin"); const cfg = db.adminCommand({ replSetGetConfig: 1 }).config; cfg.members[0].host = "mongo:27017"; cfg.version += 1; print(db.adminCommand({ replSetReconfig: cfg, force: true }).ok)'
  ```
  It prints `1`; the password stays in the container's environment. Then run step 7 again (expect `already initiated` and exit 0).
- **One Nightscout keeps answering HTTP 500** after step 7 (its log still shows `not primary` minutes later): restart only that container,
  `docker restart ns-<name>` (same container, same data; it reconnects on start).
- **`glucose_stream_lost` every few minutes**: `docker logs --since 1h glucohost-staging-orchestrator-1 2>&1 | grep glucose_stream_lost | tail -3`
  shows the error text. Polling covers the snapshots meanwhile; if it does not settle, do R1 and report the lines.
