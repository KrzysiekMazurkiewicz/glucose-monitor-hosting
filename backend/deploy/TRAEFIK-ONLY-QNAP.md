# Traefik as the only proxy (TR1): QNAP switch runbook and the VPS layout

## Streszczenie po polsku

- **Dziś (produkcja na QNAP-ie):** Cloudflare → router (443) → Nginx Proxy Manager (TLS) → `web` (nginx: front + proxy `/v1` → `api`) albo → wewnętrzny Traefik (:80) → `ns-<sub>:1337`. **Wdrożenie `main` niczego tu nie zmienia**: nowe pliki są obok, a skrypty `release/01`, `05`, `09` dokładają nakładkę dopiero, gdy na QNAP-ie istnieje plik `traefik-only.enabled` (tworzysz go w kroku 2 tego runbooka; ten krok odtwarza `api` i `orchestrator`, jak każde wdrożenie, bo oba czytają `.env.staging`).
- **Cel:** Cloudflare → router → **jeden Traefik `edge`** (TLS, tylko adresy Cloudflare, HSTS) → `web` (pliki SPA), `api` (ścieżki `/v1/…` i host `api.<domena>`), `ns-<sub>`. Bez NPM w drodze do GlucareHub.
- **Jak bezpiecznie:** nowy Traefik działa **obok** starego i czyta ten sam katalog `traefik/dynamic`; dzisiejsze pliki `ns-<sub>.yml` (entrypoint `web`, `only-npm@file`) działają w obu bez przepisywania. Przełączenie to ustawienie w Cloudflare (Origin Rule: port 8443 dla hostów GlucareHub) albo na routerze; **cofnięcie = wyłączenie reguły / port z powrotem na NPM**, bez zmian plików. Inne usługi w NPM (np. Nightscouty Zosi) zostają na NPM.
- **Adres klienta:** API bierze go z `CF-Connecting-IP`, ale tylko od Traefika (stały adres w sieci `edge`, `CLIENT_IP_HEADER_FROM` = ten adres `/32`, więc nie od hosta ani kontenerów z siecią hosta); spoza Cloudflare Traefik odpowiada 403, więc nagłówka nie da się podrobić. Nagłówków `X-Real-Ip` i `X-Forwarded-Host` od odwiedzającego Traefik nie przekazuje dalej. Bez tego limit żądań liczyłby się per adres krawędzi Cloudflare.
- **Pułapka:** jeśli publikowanie portu na QNAP-ie podmienia adres źródłowy na bramkę Dockera, allowlista odrzuci cały ruch Cloudflare. Krok 3 to sprawdza **przed** przełączeniem (żądanie z LAN-u i z zewnątrz, odczyt `ClientAddr` w logu). Bramki Dockera **nigdy** nie dopisuj do allowlisty.
- **Czas:** przygotowanie ok. 30–45 min (bez ruchu klientów), samo przełączenie 15–30 min z testami. Kolejność: po wdrożeniu `main` i dniu obserwacji, osobnym oknem, z kopią przed.
- **Tryb SSL w Cloudflare:** krawędź działa z Full i Full (strict). Trybu całej strefy `xyz-365.com` nie zmieniaj bez sprawdzenia hostów NPM (sekcja 2, punkty 2 i 5); reguła Origin Rules dla `*-gh.xyz-365.com` też dopiero po porównaniu z listą hostów NPM.
- **VPS:** te same pliki, inne wartości w `.env.staging` (sekcja „Same layout on a VPS”).

## 1. What changes and what does not

Today (QNAP, `backend/deploy/staging`, compose project `glucohost-staging`):

```
Internet → Cloudflare → router :443 → Nginx Proxy Manager (TLS, Cloudflare real IP)
             ├─ glucohost.xyz-365.com, glucarehub.com, app., api.   → web:80 (nginx: SPA + proxy /v1 → api:3000)
             └─ <sub>-gh.xyz-365.com                               → traefik:80 (only-npm) → ns-<sub>:1337
```

Target:

```
Internet → Cloudflare → router :8443 (or :443) → edge (Traefik, :443 TLS, cloudflare-only, HSTS)
             ├─ <domain>, app.<domain>, PLATFORM_EXTRA_HOSTS     → web:80   (SPA files, security headers)
             ├─ the same hosts, /v1/…                            → api:3000 (same origin, the front is unchanged)
             ├─ api.<domain>                                     → api:3000 (webhooks, monitoring)
             └─ ns-<sub>.yml routers (orchestrator)              → ns-<sub>:1337
```

New files (all opt-in, nothing running reads them until this runbook):

| File | Role |
|---|---|
| `staging/docker-compose.traefik-only.yml` | overlay: service `edge`, network `glucohost-edge` (`EDGE_NET`.0/24, Traefik `.2`, api `.3`), `api` joins it (`TRUST_PROXY` + `CLIENT_IP_HEADER*` = Traefik's `/32`), optional nginx variant for `web` |
| `staging/traefik-only/traefik.yml` | static Traefik config: entrypoints `web` (:443, TLS, `cloudflare-only` + `edge-headers` for every router), `http` (:80 → https), `ping` (:8082, not published); file provider only; no dashboard; JSON access log without paths |
| `staging/traefik-only/dynamic/10-platform.yml` | routers for panel and API (Go template, values from the `edge` environment; empty without `PLATFORM_DOMAIN`), HSTS, noindex for extra hosts, TLS certificates |
| `staging/traefik-only/dynamic/cloudflare-ips.yml` | middleware `cloudflare-only` (generated) |
| `staging/nginx.traefik-only.conf` | nginx without `/v1` (for a VPS; the QNAP keeps `nginx.conf` while NPM and LAN access use `/v1`) |
| `../ops/traefik/update-cloudflare-ips.sh` | refreshes the Cloudflare ranges (dynamic file + `trustedIPs` of the static file); any error = no file changed |
| `../ops/traefik/smoke.sh` | the whole layout in local Docker (no QNAP) |

Design decisions that matter during the switch:

- **Entrypoint `web` is :443.** The orchestrator writes `entryPoints: [TRAEFIK_ENTRYPOINT]` into every `ns-<sub>.yml`; the QNAP runs `TRAEFIK_ENTRYPOINT=web`, `TRAEFIK_TLS=false`. The orchestrator rewrites existing files only for instances with a stored `canonical_host` (after the domain cutover), so changing those variables would leave old files behind. With TLS on the entrypoint the existing files work on the edge unchanged, and the same files keep working for the NPM-era Traefik (its `web` is plain :80). Orchestrator variables do not change in this runbook.
- **`only-npm` gets the Cloudflare ranges.** Every existing instance router references `only-npm@file`. Step 1.6 regenerates `00-only-npm.yml` as "NPM container + Cloudflare ranges". For the NPM-era Traefik nothing changes (it has no published port, only NPM reaches it); on the edge Cloudflare passes. The edge additionally applies `cloudflare-only` to every router on its own.
- **Client address.** Traefik keeps Cloudflare's `X-Forwarded-For` (trusted ranges) and appends the Cloudflare edge; it cannot copy `CF-Connecting-IP` without a plugin. The API therefore reads `CF-Connecting-IP` itself (`CLIENT_IP_HEADER=cf-connecting-ip`), only when the TCP peer is the edge Traefik (`CLIENT_IP_HEADER_FROM` = `<EDGE_NET>.2/32`, a fixed address; not the whole subnet, whose `.1` is the Docker gateway = the NAS itself and every container with `network_mode: host`). nginx is not in that network: it reaches the API through `back` and passes client headers unchanged. Header missing or not one IP: the old rule (`TRUST_PROXY` + `X-Forwarded-For`), i.e. the Cloudflare edge, never a forged entry. The ipAllowList itself checks the TCP peer, never a header. Proven by `test/integration/client-ip-header.test.ts` and the smoke test.
- **Not on `back`.** The edge, facing the internet, is not in the network of Postgres/Redis/Mongo; it reaches `web` through `front` and the API through `edge`.
- **Headers to upstreams.** From trusted (Cloudflare) addresses Traefik keeps `X-Forwarded-*` and `X-Real-Ip`, and Cloudflare passes such headers sent by a visitor. The entrypoint middleware `edge-headers` therefore removes `X-Real-Ip` and `X-Forwarded-Host` and sets `X-Forwarded-Proto: https` for every upstream (Nightscout, nginx, API). Today NPM sets `X-Real-IP` to the client for instances; after the switch instances get no `X-Real-Ip`, only `X-Forwarded-For` (Cloudflare's list + the Cloudflare edge) and `CF-Connecting-IP`. The API reads none of the removed headers.
- **Timeouts.** Traefik v3 reads a whole request (body included) in at most 60 s by default; the edge uses 300 s (slow xDrip/AAPS uploads). Upgraded connections are not bound by it: the smoke test keeps an instance websocket idle for 75 s, and with `readTimeout: 10s` a 20 s idle websocket survived while a 20 s upload was cut (499).

## 2. Before the window (decisions and material)

1. **Which path?** Nginx Proxy Manager on the QNAP also serves other things under `xyz-365.com` (e.g. Zosia's Nightscouts, other home services). Moving the router's port 443 to Traefik would cut them off.
   - **Path A (recommended while NPM serves anything else):** Cloudflare sends only GlucareHub hostnames to origin port **8443** (Cloudflare → Rules → Origin Rules → Destination Port; 8443 is one of Cloudflare's HTTPS origin ports), the router forwards external 8443 → `192.168.68.140:8443`. Port 443 stays on NPM for everything else. Rollback = disable the rule.
   - **Path B:** router port 443 → `192.168.68.140:8443`. Only when NPM serves nothing else, or the other services were added to the edge as extra routers (a file like `traefik/dynamic/20-home.yml` with their `Host()` rules and services; they then become Cloudflare-only too). Rollback = router back to NPM.
2. **Certificates (default: Cloudflare origin certificates).** Cloudflare dashboard → zone → SSL/TLS → Origin Server → Create certificate: RSA, hostnames `glucarehub.com, *.glucarehub.com`, 15 years. Same for zone `xyz-365.com` (`xyz-365.com, *.xyz-365.com`), needed while the old panel host and `<sub>-gh.xyz-365.com` instances exist. Save as `glucarehub.pem` / `glucarehub.key` and `xyz-365.pem` / `xyz-365.key` (PEM; keys never in the repo, chat or mail). SSL/TLS mode: the edge works with **Full** and **Full (strict)** (an origin certificate passes both); **Flexible/Off would talk plain HTTP and never reach the routers**. The mode applies to the whole zone, and NPM serves other hosts of `xyz-365.com`: check the current mode (SSL/TLS → Overview) and **do not change the zone mode** if it already is Full or Full (strict). If it is Flexible, do not switch the whole zone without checking every NPM host (item 5): set Full (strict) only for the GlucareHub hostnames with a Configuration Rule (Rules → Configuration Rules → SSL), the same hostnames as the Origin Rules in step 4. An origin certificate is trusted only by Cloudflare, so direct tests with `curl` need `-k`. Alternative without files: `EDGE_CERT_RESOLVER=cf` (section 8).
3. **Values for `.env.staging`** (step 2.1):
   ```
   PLATFORM_DOMAIN=glucarehub.com
   PLATFORM_EXTRA_HOSTS=glucohost.xyz-365.com
   EDGE_TLS_CERT_NAMES=glucarehub,xyz-365
   EDGE_BIND=192.168.68.140
   EDGE_HTTPS_PORT=8443
   EDGE_HTTP_PORT=18081
   EDGE_NET=10.213.66
   ```
   `EDGE_NET` (first three octets: network `EDGE_NET.0/24`, Traefik `.2`, api `.3`) must not overlap any Docker network or route on the QNAP (`docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'`; `ip route`). The two ports must be free on the NAS (QTS itself, NPM and other containers use some: `netstat -tln | grep -E ':(8443|18081) '` prints nothing; otherwise pick other NAS ports – the router's external port for path A must stay one of Cloudflare's HTTPS origin ports, 8443, 2053, 2083, 2087 or 2096, and the router maps it to the NAS port). The first certificate name is also the default certificate.
4. **Backups (5 min):** NPM: screenshot of the proxy host list and a copy of the manual entries (`/data/nginx/proxy_host/*.conf` inside the NPM container or its data volume), plus `traefik/dynamic` and `.env.staging` (step 1.2). A fresh database copy is not needed for this change (no schema or data change), but the release step 02 can make one.
5. **Which hosts does NPM serve?** Needed for the SSL mode (item 2) and the Origin Rule expression (step 4): every host of `xyz-365.com` that is not GlucareHub must stay on NPM. List them: NPM panel → Hosts → Proxy Hosts (plus the manual entries: `docker exec <npm container> sh -c 'grep -h server_name /data/nginx/proxy_host/*.conf'`). Write down which ones match `*-gh.xyz-365.com` – only GlucareHub instances may (`RESERVED_SUBDOMAINS_EXTRA` keeps the others out of the instance names, TEST-MODE-QNAP.md); anything else that matches must get its own exact rule exclusion in step 4.
6. **Who to tell:** the two people using instances – a short break of the panel/API and of alarms (≈30–60 s, step 2.3: `api` and `orchestrator` restart as in every release) and a possible reconnect of live charts at the switch.

## 3. Step 1 – prepare (no change for users)

Commands run on the QNAP (`ssh krzymaz@192.168.68.140`), one person at a time, nobody else deploying.

```
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
export DOCKER_CONFIG=/share/Container/glucohost-test/deploy-state/dockercfg
ST=/share/Container/glucohost-staging/backend/deploy/staging
cd "$ST"
```

**1.1 Files.** From the release copy of the commit (`QNAP=… backend/deploy/release/00-wgraj-kopie.sh <ref>` creates `/share/Container/glucohost-test/release-<sha>/backend` with checksums verified):

```
R=/share/Container/glucohost-test/release-<sha>/backend
cp "$R/deploy/staging/docker-compose.traefik-only.yml" "$R/deploy/staging/nginx.traefik-only.conf" "$ST/"
mkdir -p "$ST/traefik-only/dynamic" "$ST/traefik-only/certs"
cp "$R/deploy/staging/traefik-only/traefik.yml" "$ST/traefik-only/"
cp "$R/deploy/staging/traefik-only/dynamic/"*.yml "$ST/traefik-only/dynamic/"
mkdir -p "$ST/../../ops/traefik" && cp "$R/ops/traefik/update-cloudflare-ips.sh" "$ST/../../ops/traefik/"
```

**1.2 Backups.**

```
TS=$(date +%m%d-%H%M)
cp -a traefik/dynamic "traefik/dynamic.bak-$TS"
cp .env.staging ".env.staging.bak-$TS"
```

**1.3 Certificates.** Copy the four files into `$ST/traefik-only/certs/` (e.g. `scp` from the computer where you saved them), then `chmod 700 traefik-only/certs; chmod 600 traefik-only/certs/*.key`. Check: `openssl x509 -in traefik-only/certs/glucarehub.pem -noout -subject -enddate` (if `openssl` exists on the NAS).

**1.4 Fresh Cloudflare ranges** (optional, the repo copy is dated in its header):

```
sh ../../ops/traefik/update-cloudflare-ips.sh --out traefik-only/dynamic/cloudflare-ips.yml --static traefik-only/traefik.yml
```

No `curl` on the NAS: download `https://www.cloudflare.com/ips-v4` and `ips-v6` elsewhere, copy them into a directory and add `--from <dir>`. Exit 1 = nothing changed (read the message).

**1.5 Platform files into the shared directory** (the NPM-era Traefik has no `PLATFORM_DOMAIN`, so `10-platform.yml` defines nothing there; `cloudflare-ips.yml` only defines an unused middleware). The directory must stay writable for uid 1000 (the orchestrator); if your user cannot write there, run this `cp` and the script in 1.6 with `sudo`, without changing the directory's owner:

```
cp traefik-only/dynamic/cloudflare-ips.yml traefik-only/dynamic/10-platform.yml traefik/dynamic/
sleep 5; docker logs --since 1m glucohost-staging-traefik-1 2>&1 | grep -E 'ERR|error' || echo "traefik: no errors"
```

**1.6 Transition `only-npm` = NPM + Cloudflare.** The NPM address is the one already in `00-only-npm.yml` (cross-check with `docker network inspect glucohost-staging-front --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'`):

```
grep sourceRange traefik/dynamic/00-only-npm.yml
NPM_IP=172.29.32.4          # the address from the line above
sh ../../ops/traefik/update-cloudflare-ips.sh --name only-npm --extra "$NPM_IP/32" --out traefik/dynamic/00-only-npm.yml
grep -c '"' traefik/dynamic/00-only-npm.yml    # Cloudflare ranges + NPM (23 with the lists of 2026-10)
```

The file is replaced atomically. Check the old path at once: an instance through NPM still answers (`curl -s -o /dev/null -w '%{http_code}\n' https://<sub>-gh.xyz-365.com/api/v1/status` → 200 or 401, not 403) and `docker logs --since 1m glucohost-staging-traefik-1 | grep -E 'ERR|error'` is empty. If not: `cp traefik/dynamic.bak-$TS/00-only-npm.yml traefik/dynamic/` and stop.

## 4. Step 2 – start the edge and move the API onto the edge network (API restarts ≈30 s)

**2.1 Variables.** Append the values from section 2, item 3, to `.env.staging`. `.env.staging` is also the `env_file` of `api` **and** `orchestrator` (`docker-compose.test-mode.yml`), so from this moment both running containers differ from their configuration: continue with 2.2–2.3 in the same session and recreate both (a release run in between, or after recreating only `api`, would stop at the drift check of `release/05`, which is safe but blocks the release).

**2.2 Dry run.** Same list of files as the release scripts, plus the overlay:

```
DC="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml -f $ST/docker-compose.traefik-only.yml --env-file $ST/.env.staging --profile real-deps"
$DC config --quiet && echo CONFIG_OK
$DC config | grep -E 'TRUST_PROXY|CLIENT_IP_HEADER'
$DC --dry-run up -d --no-deps api orchestrator edge 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
```

**STOP** unless `TRUST_PROXY` is a comma-separated list of IP/CIDR entries only, e.g. `172.29.28.0/22,10.213.66.2/32` (the overlay appends the edge Traefik to the value from `.env.staging`; `false,…` or `true,…` makes the API refuse to start, which would take the panel down until 7.2). Fix `TRUST_PROXY` in `.env.staging` to the `back` subnet (README-STAGING.md, "TRUST_PROXY") and repeat. `CLIENT_IP_HEADER: cf-connecting-ip`, `CLIENT_IP_HEADER_FROM: 10.213.66.2/32` (with your `EDGE_NET`).

Expected dry run: network `glucohost-edge` and volume `glucohost-edge-acme` created, `api` and `orchestrator` recreated, `edge` created; nothing else (no `web`, `traefik`, `postgres`, `mongo`, `docker-guard`, `ns-*`). Anything else: stop and compare with the drift check of `release/05-wdrozenie.sh`.

**2.3 Marker and start.** The marker makes `release/01`, `05` and `09` use the overlay from now on (they print `compose: + docker-compose.traefik-only.yml`).

```
touch "$ST/traefik-only.enabled"
$DC up -d --no-deps api orchestrator edge
# nginx keeps the old api address after a recreate (known 502), as in release/05:
docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz || docker exec glucohost-staging-web-1 nginx -s reload
$DC --dry-run up -d --no-deps api orchestrator 2>&1 | grep Recreate || echo "no drift: release/05 will pass its check"
```

The orchestrator restarts as in every release: do it right after a care tick and not during an active `urgent_low`/`no_data` episode (docs/DEPLOY.md, P15 (ii)).

**2.4 Checks.**

```
docker inspect glucohost-staging-edge-1 --format '{{.State.Health.Status}}'          # healthy
docker logs glucohost-staging-edge-1 2>&1 | grep -E 'ERR|error' || echo "edge: no errors"   # certificate or router errors show here
docker inspect glucohost-staging-api-1 --format '{{.State.Health.Status}} {{range $n, $c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}'
docker inspect glucohost-staging-orchestrator-1 --format '{{.State.Health.Status}}'   # healthy (up to ~60 s)
docker exec glucohost-staging-api-1 node -e "console.log(process.env.TRUST_PROXY, process.env.CLIENT_IP_HEADER, process.env.CLIENT_IP_HEADER_FROM)"
```

The API's address in `glucohost-edge` is `<EDGE_NET>.3`, the edge's `<EDGE_NET>.2`; `TRUST_PROXY` = back subnet + `<EDGE_NET>.2/32`; the header settings are `cf-connecting-ip` and `<EDGE_NET>.2/32`. The panel through NPM works as before (users see nothing but the ≈30 s restart).

## 5. Step 3 – checks before any traffic moves (STOP criteria)

**3.1 Source address from the LAN.** From a computer in the LAN (not the NAS):

```
curl -sk --resolve app.glucarehub.com:8443:192.168.68.140 https://app.glucarehub.com:8443/ -o /dev/null -w '%{http_code}\n'    # 403
```

On the NAS: `docker logs --since 5m glucohost-staging-edge-1 2>&1 | grep '"DownstreamStatus":403' | tail -3`. `ClientAddr` (the TCP peer; `ClientHost` may come from `X-Forwarded-For`) must be the LAN computer's address (`192.168.68.x`). **STOP** if it is a Docker gateway (`172.x.x.1`, `10.x.x.1`, `192.168.x.1` of a Docker network): published ports then hide the client (userland proxy / NAT of Container Station) and every Cloudflare request would get 403. Never allow the gateway address in `cloudflare-only` or `only-npm` – that would let the whole internet in. Remove the edge (section 7.2) and report `docker info` (`userland-proxy`, iptables).

**3.2 Source address from outside.** Router: forward external TCP 8443 → `192.168.68.140:8443` (needed for path A anyway). From a phone on mobile data (Wi-Fi off) open `https://<public IP>:8443/` (certificate warning is expected) → "Forbidden" (403). On the phone, `https://www.cloudflare.com/cdn-cgi/trace` shows its address (`ip=`); `ClientAddr` of that 403 in the edge log must be that address. Gateway address → STOP (as 3.1).

**3.3 Canary through Cloudflare.** Cloudflare DNS (zone glucarehub.com): proxied record `edge-test` → the same target as `app`. A router for it, as a file in the shared directory (a template like `10-platform.yml`: without `PLATFORM_DOMAIN` the NPM-era Traefik gets nothing from it; no restart and no `.env.staging` change, so `api` does not drift):

```
cat > traefik/dynamic/15-canary.yml <<'EOF'
{{- if env "PLATFORM_DOMAIN" }}
http:
  routers:
    canary-web:
      rule: "Host(`edge-test.glucarehub.com`)"
      entryPoints: ["web"]
      service: platform-web
      middlewares: ["platform-noindex"]
      priority: 10
    canary-v1:
      rule: "Host(`edge-test.glucarehub.com`) && PathPrefix(`/v1/`)"
      entryPoints: ["web"]
      service: platform-api
      middlewares: ["platform-noindex"]
      priority: 20
{{- end }}
EOF
```

Cloudflare → Rules → Origin Rules → create: *Hostname equals `edge-test.glucarehub.com`* → Destination Port 8443. Optionally a second rule for one test instance (e.g. `test111-gh.xyz-365.com` in zone xyz-365.com; its existing `ns-*.yml` router is already on the edge).

- `https://edge-test.glucarehub.com/` → the panel; log in; open the dashboard. Response header `strict-transport-security: max-age=31536000` and `x-robots-tag: noindex, nofollow` (extra host).
- API log: `docker logs --since 5m glucohost-staging-api-1 2>&1 | grep '"path":"/v1/auth/login"' | tail -1` → `"ip"` is your public address (as in `cdn-cgi/trace`), **not** a Cloudflare range and not `10.213.66.x`.
- Edge log: `ClientAddr` of these requests lies in a Cloudflare range; no 403 for them.
- Test instance (if added): Nightscout opens, the live chart moves, leave it idle for 5 minutes – still live (websocket); an upload from xDrip/AAPS arrives.

Any failure: delete the Origin Rule, fix, repeat. Users are not affected by anything in step 3.

## 6. Step 4 – the switch (15–30 min with checks)

**Path A.** Cloudflare → Origin Rules (Destination Port 8443):
- zone **glucarehub.com**: rule "GlucareHub → edge", *All incoming requests*;
- zone **xyz-365.com**: rule "GlucareHub (old addresses) → edge", custom expression `(http.host eq "glucohost.xyz-365.com") or (http.host wildcard "*-gh.xyz-365.com")` (if the editor does not offer `wildcard`: `ends_with(http.host, "-gh.xyz-365.com")`). Other hosts of the zone stay on 443/NPM. **Before enabling it** compare the expression with the NPM host list from section 2, item 5: every NPM host it matches must be a GlucareHub instance; a foreign host that matches (it would get 404 from the edge) is excluded with `and not http.host in {"<host>"}`. Use Cloudflare's rule preview / trace for one foreign host and one instance host.
Delete the canary rule from 3.3 (the zone rule covers it), `traefik/dynamic/15-canary.yml` and the `edge-test` DNS record.

**Path B.** Router: external 443 → `192.168.68.140:8443` (instead of NPM). Only if NPM serves nothing else.

**Checks right after** (browser with a fresh profile, phone on mobile data):
1. `https://glucarehub.com/`, `https://app.glucarehub.com/` and the old `https://glucohost.xyz-365.com/` load; login and the dashboard work.
2. `curl -s https://api.glucarehub.com/healthz` → `{"ok":true…}`; `/readyz` → 200.
3. API log: client addresses are real (not Cloudflare ranges, not `10.213.66.x`): `docker logs --since 10m glucohost-staging-api-1 2>&1 | grep -o '"ip":"[^"]*"' | sort | uniq -c | sort -rn | head`.
4. One instance: Nightscout opens, live chart moves (websocket), upload from xDrip/AAPS arrives; the Nightscout API answers (`/api/v1/status`).
5. Stripe (if paid plans are on): Dashboard → Webhooks → send a test event to `https://api.glucarehub.com/v1/webhooks/stripe` → 2xx. Twilio (if on): an SMS reply reaches the panel.
6. Edge log: 403s only from addresses outside Cloudflare (`grep '"DownstreamStatus":403'`); many 403s with `ClientAddr` from a Cloudflare range mean an outdated list → run `update-cloudflare-ips.sh` (section 9) – or roll back.

## 7. Rollback

**7.1 Traffic back to NPM (seconds, no file changes).** Path A: disable both Origin Rules (and the canary rule). Path B: router 443 back to the NPM port. Cloudflare goes to NPM again. Then close the router forward of the external port 8443 from 3.2 (the edge answers only Cloudflare, but scanners would still see its certificate); the edge itself may keep running. Do it when: the panel or instances return 403/5xx for normal users, API logs show Cloudflare or Docker addresses instead of clients, websockets drop, uploads fail, or anything unexplained in the first 30 minutes.

**7.2 Remove the edge as well (only if the API on the edge network itself is the problem).** `ST` and `DC` as in 2.2.

```
rm "$ST/traefik-only.enabled"
$DC stop edge
DC_OLD="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file $ST/.env.staging --profile real-deps"
$DC_OLD up -d --no-deps api orchestrator   # api back to `back` only, without the header settings; orchestrator: same env_file
$DC_OLD --dry-run up -d --no-deps api orchestrator 2>&1 | grep Recreate || echo "no drift: release/05 will pass its check"
docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz || docker exec glucohost-staging-web-1 nginx -s reload
```

The added variables in `.env.staging` are harmless (restore `.env.staging.bak-$TS` only if you want the file as before, then `$DC_OLD up -d --no-deps api orchestrator` again). `10-platform.yml`, `cloudflare-ips.yml` and the transition `00-only-npm.yml` can stay (the NPM-era Traefik ignores the first two; the third only adds ranges it never sees); to restore exactly: `cp traefik/dynamic.bak-$TS/00-only-npm.yml traefik/dynamic/` and delete the two files. Never delete `traefik/dynamic` itself.

## 8. Certificates: the ACME alternative

Instead of origin certificates: `EDGE_CERT_RESOLVER=cf` (and no `EDGE_TLS_CERT_NAMES`). The edge then asks Let's Encrypt for `<domain>` + `*.<domain>` through DNS-01. Token: Cloudflare → My Profile → API Tokens → *Edit zone DNS* for that zone only; save it as `traefik-only/certs/cloudflare-dns-api-token` (chmod 600; the overlay passes `CF_DNS_API_TOKEN_FILE`, never the token itself, so `api` – which shares `.env.staging` – does not get it). The account and certificates live in the volume `glucohost-edge-acme`. Covers one zone; the old `xyz-365.com` hosts still need a file certificate (both variables may be set together). Works with Cloudflare SSL mode Full (strict).

## 9. After the switch

- **Day 1–7:** watch the edge log for 403 from Cloudflare ranges, the API log for client addresses, 5xx in the edge log (`"DownstreamStatus":5`), websocket complaints. The release scripts now include the overlay (marker): `release/05` recreates `api` with the edge network as before.
- **Cloudflare ranges** change rarely; refresh monthly (cron on the NAS or by hand) – both files, the second only while the transition `only-npm` is in use (`NPM_IP` as in 1.6):
  ```
  sh $ST/../../ops/traefik/update-cloudflare-ips.sh --out $ST/traefik/dynamic/cloudflare-ips.yml --static $ST/traefik-only/traefik.yml
  sh $ST/../../ops/traefik/update-cloudflare-ips.sh --name only-npm --extra "$NPM_IP/32" --out $ST/traefik/dynamic/00-only-npm.yml
  ```
  Dynamic files reload by themselves. When the script prints `updated: …traefik.yml`, restart the edge (`$DC restart edge`, a few seconds) for the new `trustedIPs`. Keep a copy of the repo file in sync: run the script in the repo and commit.
- **When NPM no longer serves GlucareHub** (after a week without rollback): regenerate `00-only-npm.yml` without `--extra` (Cloudflare only); optionally set `TRAEFIK_ROUTER_MIDDLEWARES=cloudflare-only@file` for new instances (existing files keep `only-npm@file`, which then means the same); remove the GlucareHub hosts from NPM. `WEB_NGINX_CONF=./nginx.traefik-only.conf` only if LAN access to the panel on port 8089 is no longer needed (it uses `/v1` of nginx).
- **Other services in NPM** stay on 443 (path A). To move the router's 443 to the edge later, give each of them a router in a file under `traefik/dynamic/` (their containers must share a network with the edge) and accept that they become Cloudflare-only too.

## 10. Dashboard (off by default)

Preferred: reach it only through SSH. Add to `traefik-only/traefik.yml`: `api: { dashboard: true }` and an entrypoint `dashboard: { address: ":18082" }` (not 8080: QTS uses it); publish it only on the NAS loopback (`- "127.0.0.1:18082:18082"` in the overlay `ports`); add a router file:

```yaml
http:
  routers:
    dashboard:
      rule: "PathPrefix(`/api`) || PathPrefix(`/dashboard`)"
      entryPoints: ["dashboard"]
      service: api@internal
      middlewares: ["dashboard-auth"]     # defined below: instance containers share a network with the edge and could reach :18082
```

then `ssh -L 18082:127.0.0.1:18082 krzymaz@192.168.68.140` and open `http://127.0.0.1:18082/dashboard/`. The `cloudflare-only` middleware is only on the `web` entrypoint, so this one is reachable from the Docker networks of the edge (instances included) – hence basic auth, and the port published only on 127.0.0.1.

Through Cloudflare instead (a host `traefik.<domain>` on the `web` entrypoint, still Cloudflare-only): basic auth plus an allowlist of your own address, read from Cloudflare's `X-Forwarded-For` (`depth: 1` = the last entry, written by Cloudflare; checked with traefik v3.7.13 behind a trusted Cloudflare range: `X-Forwarded-For: 9.9.9.9` passes, a forged `9.9.9.9, 8.8.8.8` gets 403):

```yaml
http:
  routers:
    dashboard:
      rule: "Host(`traefik.glucarehub.com`)"
      entryPoints: ["web"]
      service: api@internal
      middlewares: ["dashboard-auth", "dashboard-ip"]
  middlewares:
    dashboard-auth:
      basicAuth:
        usersFile: /certs/dashboard.htpasswd     # htpasswd -nB admin > traefik-only/certs/dashboard.htpasswd; chmod 600
    dashboard-ip:
      ipAllowList:
        sourceRange: ["<your public IP>/32"]
        ipStrategy:
          depth: 1
```

Cloudflare Access in front of `traefik.<domain>` is a good addition. Turn it off again by removing the router file and `dashboard: true`.

## 11. Same layout on a VPS

The same compose files (`docker-compose.yml`, `docker-compose.test-mode.yml`, optionally `docker-compose.stripe.yml`, `docker-compose.traefik-only.yml`) and the same `traefik-only/` files; only `.env.staging` / `.env.testmode` values differ:

```
EDGE_BIND=0.0.0.0
EDGE_HTTPS_PORT=443
EDGE_HTTP_PORT=80
PLATFORM_DOMAIN=glucarehub.com
EDGE_TLS_CERT_NAMES=glucarehub          # or EDGE_CERT_RESOLVER=cf
WEB_NGINX_CONF=./nginx.traefik-only.conf
STAGING_BIND=127.0.0.1                  # the `web` port only for local checks
TRUST_PROXY=<subnet of glucohost-staging-back>   # docker network inspect glucohost-staging-back --format '{{(index .IPAM.Config 0).Subnet}}'
# .env.testmode (orchestrator)
TRAEFIK_MODE=file
TRAEFIK_ENTRYPOINT=web
TRAEFIK_TLS=false
TRAEFIK_ROUTER_MIDDLEWARES=cloudflare-only@file
```

Copy `traefik-only/dynamic/cloudflare-ips.yml` and `10-platform.yml` into `traefik/dynamic/` (no `00-only-npm.yml` needed: there is no NPM; instance files use `cloudflare-only@file`). The NPM-era `traefik` service of `docker-compose.test-mode.yml` has no published ports and nothing to do there; stop it (`docker compose … stop traefik`) or leave it idle. Open 80/443 only for Cloudflare ranges in the provider's firewall as well (Docker-published ports bypass `ufw`), and repeat checks 3.1/3.2 – on a Linux host with iptables the source address is kept, but verify. Create `traefik-only.enabled` only if the QNAP release scripts are reused there.

## 12. Smoke test (local Docker, no QNAP)

```
cd backend && npm ci && npm run build && cd ..
backend/ops/traefik/smoke.sh          # ≈2 min; prints PASS/FAIL per check; exit 0 = green
```

It starts the edge with these files, the nginx variant, a stand-in API with the backend's client-address code, stand-in instances with files written by the orchestrator's `FileRouteWriter`, and the NPM-era Traefik on the same directory. Clients are containers in a network inside a real Cloudflare range (173.245.48.0/24) and outside it (198.51.100.0/24). It covers: redirect 80 → 443, routing, 403 for non-Cloudflare sources (also with a forged `CF-Connecting-IP`), the API seeing the client from `CF-Connecting-IP` and never a forged `X-Forwarded-For`, the nginx path unchanged, websocket idle 75 s, a 70 s upload and an 8 MB upload, HSTS and noindex, no dashboard, no token paths in the access log, and the NPM-era Traefik still serving instances only to NPM. It cannot prove how the QNAP publishes ports – that is step 3.

## 13. Known limits

- The allowlist trusts every Cloudflare customer's traffic (Workers of any account come from Cloudflare addresses; their `CF-Connecting-IP` is the Worker's egress address, which is shared, not forgeable). Stronger: Cloudflare Authenticated Origin Pulls (mTLS) – a `tls.options` client-auth block in `10-platform.yml`, not done here.
- IPv6 clients are limited per full address (as today); rotating addresses inside one /64 is not grouped.
- `cloudflare-ips.yml` must follow Cloudflare's list (section 9); an outdated list blocks only the new Cloudflare addresses (403), it never opens anything.
- The QNAP-specific checks (port publishing, router, Cloudflare rules) are manual (step 3); the smoke test cannot see them.
