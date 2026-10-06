# Traefik as the only proxy (TR1): full migration from Nginx Proxy Manager on the QNAP, and the VPS layout

## Streszczenie po polsku

- **Dziś (produkcja na QNAP-ie):** router (80/443) → Nginx Proxy Manager (TLS) → GlucareHub (`web` z `/v1` → `api`, wewnętrzny Traefik → `ns-<sub>`) **oraz wszystkie inne usługi** w domenach właściciela (np. `xyz-365.com`). **Wdrożenie `main` niczego tu nie zmienia**: nowe pliki leżą obok, a skrypty `release/01`, `05` i `09` dokładają nakładkę dopiero, gdy istnieje plik `traefik-only.enabled` (krok 2).
- **Cel:** router 443 i 80 → **jeden Traefik `edge`** dla WSZYSTKICH hostów; NPM można wyłączyć. GlucareHub: tylko przez Cloudflare (`gh-protect`), API bierze adres klienta z `CF-Connecting-IP` tylko od Traefika. Pozostałe hosty: tak jak w NPM (bez wymogu Cloudflare, chyba że NPM miał listę dostępu).
- **Hosty z NPM:** eksport `/data/nginx` i `/data/access` jednym poleceniem (sekcja 2.1), konwerter `ops/traefik/npm-to-traefik.mjs` robi z nich `20-npm-migrated.yml`, raport z listą TODO (czego nie umiał przetłumaczyć – nic nie zgaduje) i skrypt `curl` do sprawdzenia każdego hosta.
- **Adres krawędzi – wariant A (zalecany na QNAP-ie):** `edge` dostaje **własny adres w LAN-ie** w tej samej sieci qnet co NPM (np. wolny adres poza pulą DHCP). W UniFi zmienia się wtedy **tylko adres docelowy** (Forward IP) dwóch reguł: z adresu NPM na adres krawędzi, porty 443/80 bez zmian; cofnięcie = stary adres z powrotem. Ta sama sieć co NPM = te same osiągalne usługi (także kontenery w innych sieciach macvlan, do których sam QNAP często nie dociera). **Wariant B (zapasowy):** porty 18443/18081 na adresie QNAP-a i zmiana portów docelowych w UniFi. Sekcja 2.0.
- **AdGuard / DNS w LAN-ie:** jeśli lokalny DNS (np. AdGuard Home) ma przepisania nazw na adres NPM, po przełączeniu nazwy hostów z NPM wskazują adres krawędzi, a przepisania nazw GlucareHub się usuwa (GlucareHub tylko przez Cloudflare, także z LAN-u) – sekcja 6.5, po polsku.
- **Uprawnienia plików:** Traefik działa jako root bez `CAP_DAC_OVERRIDE` – pliki w `traefik/dynamic` 644, katalog certyfikatów należy do roota (1.3, 1.7); po każdym kopiowaniu sprawdzenie `permission denied` w logach obu Traefików.
- **Kolejność:** przygotowanie bez wpływu na ruch (krok 1) → start `edge` i przeniesienie `api` (krok 2, ok. 30–60 s przerwy jak przy wdrożeniu) → test **każdego** hosta z LAN-u przez Traefika, zanim cokolwiek się przełączy (krok 3) → **zmiana dwóch reguł na routerze UniFi** (krok 4, ok. 5 min, opis po polsku w sekcji 6) → obserwacja → dopiero potem `docker stop` NPM (sekcja 9).
- **Cofnięcie:** w UniFi przywrócić zanotowane porty docelowe NPM (sekundy; NPM działa do końca obserwacji). Pełne cofnięcie kroku 2: sekcja 7.2.
- **Pułapka:** jeśli publikowanie portu na QNAP-ie podmienia adres źródłowy na bramkę Dockera, allowlisty (Cloudflare, listy dostępu z NPM) przestaną działać. Krok 3.1 to sprawdza **przed** przełączeniem. Bramki Dockera nigdy nie dopisuj do allowlist.
- **Certyfikaty (zalecane):** Let's Encrypt przez **DNS-01 w Cloudflare** dla obu stref (token tylko *Zone → DNS → Edit*, plik obok certyfikatów) – certyfikaty powstają **przed** przełączeniem, bez portu 80 (sekcja 2.3). Zapasowo: kopie plików, których używa dziś NPM (zachowanie TLS bez zmian; NPM po zatrzymaniu nic już nie odnawia, sekcja 8) i certyfikaty origin Cloudflare dla GlucareHub.
- **Cloudflare:** trybu SSL stref nie zmieniamy (Full lub Full strict działa; Flexible dawałby pętlę przekierowań), rekordy DNS bez zmian (ten sam adres publiczny), reguły Origin Rules niepotrzebne (sekcja 10).
- **VPS:** te same pliki, inne wartości w `.env.staging` (sekcja 12).

## 1. What changes

Today (QNAP, `backend/deploy/staging`, compose project `glucohost-staging`):

```
Internet → (Cloudflare for proxied hosts) → router :443/:80 → Nginx Proxy Manager
             ├─ glucohost.xyz-365.com, glucarehub.com, app., api.   → web:80 (nginx: SPA + proxy /v1 → api:3000)
             ├─ <sub>-gh.xyz-365.com                               → traefik:80 (only-npm) → ns-<sub>:1337
             └─ every other host of NPM (other services)           → their upstreams (LAN addresses, containers, ports on the NAS)
```

Target:

```
Internet → (Cloudflare) → router :443/:80 → <EDGE_LAN_IP>:443/:80 (variant A) or NAS :18443/:18081 (variant B) → edge (Traefik)
             ├─ GlucareHub: <domain>, app., api., PLATFORM_EXTRA_HOSTS, ns-<sub>     Cloudflare only (gh-protect / only-npm)
             │     → web:80 (SPA), /v1/… and api.<domain> → api:3000, ns-<sub>:1337
             ├─ hosts migrated from NPM (20-npm-migrated.yml)                        the same rules as in NPM (no Cloudflare requirement)
             └─ :80 without a router → permanent redirect to https; Let's Encrypt HTTP-01 on :80
```

Files (all opt-in; nothing running reads them until this runbook):

| File | Role |
|---|---|
| `staging/docker-compose.traefik-only.yml` | overlay: service `edge` (ports `EDGE_HTTPS_PORT` 18443 / `EDGE_HTTP_PORT` 18081, `host.docker.internal`), network `glucohost-edge` (`EDGE_NET`.0/24, Traefik `.2`, api `.3`), `api` joins it (`TRUST_PROXY` + `CLIENT_IP_HEADER*` = Traefik's `/32`), optional nginx variant for `web` |
| `staging/docker-compose.traefik-only.local.yml` | yours, git-ignored: networks of migrated upstream containers and stream ports (step 1.8) |
| `staging/traefik-only/traefik.yml` | static Traefik config: entrypoints `web` (:443, TLS) and `http` (:80), `ping`; resolvers `le` (HTTP-01) and `cf` (DNS-01); file provider only; no dashboard; JSON access log without paths |
| `staging/traefik-only/dynamic/10-platform.yml` | GlucareHub routers and the shared middlewares `gh-protect` (Cloudflare only + HSTS + header hygiene), `gh-instance` (Cloudflare only + noindex + header hygiene, for instances), `gh-hsts`, `gh-headers`, `platform-noindex`; catch-all :80 → https |
| `staging/traefik-only/dynamic/cloudflare-ips.yml` | middleware `cloudflare-only` (generated) |
| `staging/nginx.traefik-only.conf` | nginx without `/v1` (for a VPS; the QNAP keeps `nginx.conf` while LAN access uses `/v1`) |
| `../ops/traefik/npm-to-traefik.mjs` | NPM export → `20-npm-migrated.yml` + report + curl checks (Node ≥ 18, no dependencies) |
| `../ops/traefik/update-cloudflare-ips.sh` | refreshes the Cloudflare ranges (allowlist, `only-npm`); any error = no file changed |
| `../ops/traefik/smoke.sh` | the whole layout in local Docker, including hosts converted from a fictional NPM export |

Design decisions:

- **Entrypoint `web` is :443.** The orchestrator writes `entryPoints: [TRAEFIK_ENTRYPOINT]` into every `ns-<sub>.yml` (QNAP: `web`, `TRAEFIK_TLS=false`) and rewrites existing files only after the domain cutover. With TLS on the entrypoint those files work on the edge unchanged and keep working for the NPM-era Traefik (its `web` is plain :80) until the router is switched.
- **No entrypoint-wide middlewares.** Hosts migrated from NPM must keep NPM's behaviour: no Cloudflare requirement (unless their NPM access list said so), HSTS only where NPM had it. GlucareHub routers carry their protection themselves: platform routers `gh-protect` (+ `platform-noindex` with `PLATFORM_NOINDEX`, as NPM did on the staging server); instance routers `only-npm` (QNAP files; after the switch a chain of the Cloudflare allowlist + `platform-noindex` + `gh-headers`, step 4.2) or `gh-instance@file` (`TRAEFIK_ROUTER_MIDDLEWARES`, VPS and later the QNAP). Instances get no HSTS – NPM sent none for them.
- **:80 is real now.** Plain-HTTP hosts from NPM and Let's Encrypt HTTP-01 need it; everything without its own :80 router gets a permanent redirect to https (router `edge-http-to-https`, priority 1).
- **Client address.** For GlucareHub the API reads `CF-Connecting-IP` itself, only when the TCP peer is the edge Traefik (`<EDGE_NET>.2/32`, a fixed address – not the gateway `.1`, which is the NAS itself and every container with `network_mode: host`). The edge trusts no forwarded headers (no `trustedIPs`, not even Cloudflare's – QA N4 W7): every upstream gets `X-Real-Ip` and `X-Forwarded-For` = the TCP peer, as NPM sent them (`X-Real-IP $remote_addr`) – see "Visitor headers".
- **Not on `back`.** The edge, facing the internet, is not in the network of Postgres/Redis/Mongo; it reaches `web` through `front`, the API through `edge`, instances through `glucohost-ns`, migrated containers through the networks you add in step 1.8.
- **Timeouts.** No total limit for reading a request (`readTimeout: 0s`): Traefik's limit covers the whole request with its body, nginx only limits pauses between reads, and any total limit would cut an upload that works through NPM today (slow xDrip/AAPS uploads, photo/video libraries, a host with a 2 GB body limit). Price: a client that sends very slowly or nothing keeps its connection until it closes (nginx: 60 s of silence) – no Traefik 3.7 setting limits only the pauses; bounded by the edge's `mem_limit`. Upstream answers have no limit, except GlucareHub's API: 5 s to connect, 30 s to answer, as nginx `web` gave it.
- **`/v1/…` straight to the API with nginx's headers.** The API needs the client from `CF-Connecting-IP` from a fixed address, so `/v1/…` does not pass nginx `web`; the edge adds the response headers nginx adds there today (server level, and the strict set for `/v1/school/`, `/v1/share/`, `/v1/ice/`; a test compares them with `nginx.conf`) and the same 5 s / 30 s. Not repeated: nginx's `client_max_body_size 128k` (the API has 64 KB itself, 413 either way) and its `/v1/webhooks…` method/path filter (the API answers 404/405 itself).
- **Block exploits (owner's decision).** NPM's "Block Common Exploits" (on most hosts) answers 403 for a short list of regular expressions on the query string (SQL/file injection, `<script>`, `GLOBALS`/`_REQUEST`, spam words) and a few User-Agent strings. Traefik without plugins can match a User-Agent (`HeaderRegexp`) and single query parameters, but not the raw query string, so it cannot repeat the list; a WAF plugin would add a dependency running in the edge. Proposal: for hosts proxied by Cloudflare, Cloudflare's free managed WAF ruleset (zone → Security → WAF) – broader than NPM's list; for the others a conscious drop (the list is easy to bypass and the applications validate their input). Not translated until the owner decides; the report lists the hosts.
- **Visitor headers.** No `forwardedHeaders.trustedIPs` on the edge: Traefik drops `X-Forwarded-*` and `X-Real-Ip` that arrive (from Cloudflare too, which passes a visitor's through) and sets `X-Real-Ip`/`X-Forwarded-For` to the TCP peer and `X-Forwarded-Host`/`-Proto`/`-Port` itself. Migrated hosts get what NPM gave them: behind Cloudflare a Cloudflare edge, DNS-only hosts and the LAN the real client (Vaultwarden's `IP_HEADER`, fail2ban); nobody can inject an address. Cost: behind Cloudflare `X-Forwarded-For` holds only the Cloudflare edge, not the client chain NPM appended to. GlucareHub is not affected: the API takes `CF-Connecting-IP` from the edge's fixed address only, and `cloudflare-only`/`only-npm` (`ipAllowList` without `ipStrategy`) match the TCP peer, never `X-Forwarded-For`; `gh-headers` still removes `X-Real-Ip`/`X-Forwarded-Host` for GlucareHub upstreams.
- **HTTP/2.** Hosts with `http2 off` in NPM get the TLS option `npm-http1` (ALPN `http/1.1` only). GlucareHub's own NPM entries also had it off for the old panel host and instances; through Cloudflare the origin gets HTTP/1.1 unless the zone enables "HTTP/2 to Origin", so nothing is set there.
- **Old Traefik on the shared directory.** The NPM-era Traefik on the QNAP runs v3.1.7 (the overlay's edge: v3.7.13, pinned). Both read every file of `traefik/dynamic` (`10-platform.yml`, `cloudflare-ips.yml`, the `only-npm` chain, `20-npm-migrated.yml`, `ns-<sub>.yml`) without errors – checked with traefik v3.1.7 and v3.7.13.

## 2. Before the window (material and decisions)

**2.0 Where the edge listens: variant A (own LAN address, recommended on the QNAP) or B (ports on the NAS).** First look at NPM on the NAS (`PATH` and `NPM` as in 2.1):

```
docker inspect "$NPM" --format '{{.HostConfig.NetworkMode}} | {{range $k, $v := .NetworkSettings.Networks}}{{$k}}={{$v.IPAddress}} gw={{$v.Gateway}} {{end}}'
docker exec "$NPM" ip route 2>/dev/null || docker exec "$NPM" cat /proc/net/route   # hex, bytes reversed: gateway 01201DAC = 172.29.32.1
docker version --format '{{.Server.Version}}'; docker compose version
```

- **A – own LAN address (NPM runs like this: its own address in the QNAP's `qnet` network, no published ports).** The edge joins the same `qnet` network with a new static address `<EDGE_LAN_IP>` (step 1.8) and listens on 443/80 there itself. Same network as NPM = the same upstreams reachable (containers with their own LAN addresses, also in other macvlan networks, which the NAS itself usually cannot reach); clients' real addresses without NAT; parallel tests before the switch with `curl --resolve <host>:443:<EDGE_LAN_IP>`; in UniFi only the **Forward IP** changes (NPM's address → `<EDGE_LAN_IP>`, ports unchanged) and rollback is the old address. `<EDGE_LAN_IP>`: same subnet as NPM's `qnet` address, **outside the DHCP range** of that LAN in UniFi (Settings → Networks → <LAN> → DHCP range), not in UniFi's client list, no answer to `ping -c 3 <EDGE_LAN_IP>` from a LAN computer, and not used by a container (`docker network inspect <qnet network> --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'`).
  **Default route: the same layout as NPM (STOP criterion).** Answers to internet clients leave through the container's default route. On Docker up to 27 a container with several networks takes it from the network whose name sorts first (`priority:` in compose does not change it, nor does joining networks after start – measured on Docker 27.3). On the QNAP (Docker 27.1, Compose 2.29: no `gw_priority`) NPM itself works exactly like that: its default route is the Docker bridge `glucohost-staging-front` (172.29.32.1), its `qnet` subnet is direct on the `qnet` interface – the NAS forwards its answers. The edge must have **the same layout**: `docker exec glucohost-staging-edge-1 ip route` → `default via <gateway of a Docker bridge>` (with the overlay's networks: `<EDGE_NET>.1` of `glucohost-edge`, the first name) and `<qnet subnet> dev ethN … src <EDGE_LAN_IP>`; compare with NPM's (second command of 2.0; on the QNAP NPM has no `ip`, `/proc/net/route` lists the gateway in hex, bytes reversed: `01201DAC` → 172.29.32.1). The default for the QNAP is this NPM layout, without any wrapper. Only if NPM's default route is the LAN router does the edge need it too: `gw_priority: 1` (Docker 28+, Compose 2.33+), or – a last resort with a security cost – the `edge-route` wrapper below (tested on Docker 27.3). **STOP** if the layout differs from NPM's, and **always** before the switch: check 3.4 through `<EDGE_LAN_IP>` from mobile data must get an answer – otherwise B.
- **B – ports on the NAS** (`EDGE_BIND=<NAS LAN IP>`, 18443/18081, as described below): no new address, UniFi changes the **Forward Port** (443 → 18443, 80 → 18081). Upstreams with their own LAN address in a macvlan/`qnet` network may be unreachable from a bridge container through the NAS – step 3.2 shows them as 502/504; and the client address check 3.1 is a STOP criterion.

Write down the variant; the commands below show B's values where they differ (`EDGE=<NAS>:18443`), A uses `EDGE=<EDGE_LAN_IP>`, ports 443/80.

**2.1 Export NPM and convert (no effect on anything).** On the NAS (`ssh krzymaz@192.168.68.140`):

```
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
NPM=$(docker ps --format '{{.Names}} {{.Image}}' | awk '/nginx-proxy-manager/ {print $1; exit}'); echo "NPM container: $NPM"
docker exec "$NPM" tar -C /data -czf - nginx access > /share/Container/npm-export-$(date +%Y%m%d).tgz
```

Only `/data/nginx` (the configuration files NPM generates, including hand-written entries) and `/data/access` (htpasswd **hashes** of access lists). No keys, no database. Treat the archive and everything made from it as sensitive (password hashes): keep it on the NAS or delete it from the laptop after use; never commit it.

On a computer with the repository (Node 18 or newer), from the repo root:

```
scp krzymaz@192.168.68.140:/share/Container/npm-export-*.tgz . && mkdir -p npm-export && tar -xzf npm-export-*.tgz -C npm-export
node backend/ops/traefik/npm-to-traefik.mjs --in npm-export --out 20-npm-migrated.yml --report npm-report.md --checks npm-checks.sh --edge-ip 192.168.68.140
```

(Without Node on the laptop: copy `npm-to-traefik.mjs` next to the archive on the NAS and run `docker run --rm -v "$PWD":/w -w /w node:24-alpine node npm-to-traefik.mjs …` there.)

Certificates per host: `--tls-default npm` (default) keeps the very certificate NPM serves today (a copy, step 1.3); `--tls <domain or host>=<mode>` per domain, the longest suffix wins: `le` (Let's Encrypt HTTP-01), `cf` (DNS-01 at Cloudflare), `cf-wildcard` (one `*.<domain>` certificate), `origin:<name>` (Cloudflare origin certificate file – only for hosts proxied by Cloudflare), `file:<name>`. **Recommended: `--tls <zone>=cf-wildcard`** for each zone on Cloudflare (one Let's Encrypt wildcard certificate per zone, issued by DNS-01 before the switch, 2.3); fallback `npm` (copies). Access lists: **`--users-file-dir /certs/access`** – basic auth then reads NPM's htpasswd file in the edge (`usersFile`), the hashes are neither in the export you carry around nor in the YAML; the report lists the `docker cp` per list (step 1.3). GlucareHub entries (upstream `glucohost-staging-*`) are skipped automatically, with NPM's headers and locations listed for comparison; more with `--skip-host`. Then the export may be only `nginx` (`tar … nginx`, without `access`).

```
node backend/ops/traefik/npm-to-traefik.mjs --in npm-export --out 20-npm-migrated.yml --report npm-report.md --checks npm-checks.sh \
  --tls <zone>=cf-wildcard --users-file-dir /certs/access --edge-ip <NAS LAN IP>
```

**2.2 Review the report (`npm-report.md`).** Every **TODO** must be resolved or consciously accepted before step 4 – the converter leaves out what it cannot translate 1:1 (advanced config, unknown directives, deny rules, loopback upstreams, broken `.err` files, unusual redirect codes …) instead of guessing; such a host is NOT served by Traefik until you fix it (in NPM and export again, or by hand in a separate file under `traefik/dynamic/`). Also read: **Docker networks** (upstreams given as container names, step 1.8), **certificates to copy** (step 1.3), **streams** (entrypoints and ports, step 1.8), and the per-host table (notes: block exploits and asset caching are not translated).

**2.3 Certificates – recommended: DNS-01 at Cloudflare for every zone (before the switch, no port 80 needed).** Cloudflare dashboard → My Profile (top right) → **API Tokens** → *Create Token* → template **Edit zone DNS** → Permissions: `Zone` · `DNS` · `Edit` **and** (*+ Add more*) `Zone` · `Zone` · `Read` (Traefik's DNS client looks the zone up first; without it issuing fails); Zone Resources: *Include* · *Specific zone* · each zone of the edge (GlucareHub's and the zone of the migrated hosts; one token may list several zones) – nothing else (no *All zones*, no account permissions); optional *Client IP Address Filtering*: the public address of the LAN; TTL: none or a date you will renew. *Continue to summary* → *Create Token*, copy it once into the file `traefik-only/certs/cloudflare-dns-api-token` on the NAS (`umask 077; cat > …`, paste, Ctrl-D; never into `.env.staging`, the repo, chat or mail). Then `EDGE_CERT_RESOLVER=cf` (2.4; GlucareHub `<domain>` + `*.<domain>`) and `--tls <zone>=cf-wildcard` in the converter (2.1). The first start of the edge asks Let's Encrypt (section 8: limits, staging CA); certificates exist before step 4 and step 3 already sees them. Traefik renews with the same token (about every 60 days), so it stays as long as the edge uses `cf`; revoke it on the same page when that ends or if it leaks.

Fallback without a token – **origin certificates for GlucareHub:** Cloudflare dashboard → zone → SSL/TLS → Origin Server → Create certificate: `glucarehub.com, *.glucarehub.com` and the same for `xyz-365.com` while the old panel host and `<sub>-gh.xyz-365.com` instances exist. Save as `glucarehub.pem/.key` and `xyz-365.pem/.key` (never in the repo, chat or mail). Origin certificates are trusted only by Cloudflare: fine for GlucareHub (always proxied), not for hosts that are not proxied (grey cloud) – those keep their NPM copy or Let's Encrypt.

**2.4 Values for `.env.staging`** (step 2.1):

```
PLATFORM_DOMAIN=glucarehub.com
PLATFORM_EXTRA_HOSTS=glucohost.xyz-365.com
PLATFORM_NOINDEX=1                      # staging: noindex on <domain>, app., api. as NPM sent it
EDGE_CERT_RESOLVER=cf                   # recommended (2.3); fallback: EDGE_TLS_CERT_NAMES=glucarehub,xyz-365 (origin files)
EDGE_BIND=192.168.68.140                # variant B; variant A: leave the default 127.0.0.1 (the edge listens on its own LAN address)
EDGE_HTTPS_PORT=18443
EDGE_HTTP_PORT=18081
EDGE_NET=10.213.66
```

`EDGE_NET` (network `EDGE_NET.0/24`, Traefik `.2`, api `.3`) must not overlap any Docker network or route on the QNAP (`docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'`; `ip route`). Ports 18443/18081 must be free on the NAS (`netstat -tln | grep -E ':(18443|18081) '` prints nothing; QTS uses 8080/443 and NPM its own). The first certificate name is also the default certificate.

**2.5 Cloudflare (read only now).** Section 10: note the SSL/TLS mode of every zone (Overview). Full or Full (strict): nothing to change. Flexible: STOP for that zone – Cloudflare would talk plain HTTP to :80 and forced-HTTPS hosts would loop; decide per zone first.

**2.6 UniFi: zapisz obecne reguły (bez zmian, tylko odczyt).** Szczegóły w sekcji 6, krok 6.1.

**2.7 Backups (5 min):** the NPM export from 2.1, a screenshot of the NPM host list, `traefik/dynamic` and `.env.staging` (step 1.2). No database copy is needed (no schema or data change); release step 02 can make one anyway.

**2.8 Who to tell:** the two people using instances and the users of the other services – a short break of the panel/API and alarms (≈30–60 s, step 2.3: `api` and `orchestrator` restart as in every release) and a possible reconnect of live charts at the switch.

## 3. Step 1 – prepare on the NAS (no change for users)

Commands on the QNAP, one person at a time, nobody else deploying:

```
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
export DOCKER_CONFIG=/share/Container/glucohost-test/deploy-state/dockercfg
ST=/share/Container/glucohost-staging/backend/deploy/staging
NPM=$(docker ps --format '{{.Names}} {{.Image}}' | awk '/nginx-proxy-manager/ {print $1; exit}')
cd "$ST"
```

**1.1 Files.** From the release copy of the commit (`QNAP=… backend/deploy/release/00-wgraj-kopie.sh <ref>` creates `/share/Container/glucohost-test/release-<sha>/backend` with checksums verified):

```
R=/share/Container/glucohost-test/release-<sha>/backend
cp "$R/deploy/staging/docker-compose.traefik-only.yml" "$R/deploy/staging/nginx.traefik-only.conf" "$ST/"
mkdir -p "$ST/traefik-only/dynamic" "$ST/traefik-only/certs"
cp "$R/deploy/staging/traefik-only/traefik.yml" "$ST/traefik-only/"
cp "$R/deploy/staging/traefik-only/dynamic/"*.yml "$ST/traefik-only/dynamic/"
mkdir -p "$ST/../../ops/traefik" && cp "$R/ops/traefik/update-cloudflare-ips.sh" "$R/ops/traefik/npm-to-traefik.mjs" "$ST/../../ops/traefik/"
```

**1.2 Backups.** `TS=$(date +%m%d-%H%M); cp -a traefik/dynamic "traefik/dynamic.bak-$TS"; cp .env.staging ".env.staging.bak-$TS"`

**1.3 Certificates** into `$ST/traefik-only/certs/`, then **owned by root**: `sudo chown -R 0:0 traefik-only/certs && sudo chmod 700 traefik-only/certs && sudo find traefik-only/certs -type d -exec chmod 700 {} + && sudo find traefik-only/certs -type f -exec chmod 600 {} +`. Traefik runs as root **without `CAP_DAC_OVERRIDE`** (`cap_drop: [ALL]`): a 600 file or 700 directory of your user is unreadable for it (tested on a volume owned by uid 1000: `permission denied`; owned by 0:0 with the same modes: readable). Check: `sudo ls -lnR traefik-only/certs` – uid 0 everywhere:
- recommended (2.3): only the Cloudflare token file `cloudflare-dns-api-token` (chmod 600) – Traefik fetches the certificates itself into `/acme/acme.json`;
- access lists listed in the report (`--users-file-dir /certs/access`), copied straight from NPM on the NAS, never through another computer: `mkdir -p traefik-only/certs/access && docker cp "$NPM":/data/access/<id> traefik-only/certs/access/<id> && chmod 600 traefik-only/certs/access/<id>`, then the `chown` above;
- fallback: GlucareHub origin certificates from 2.3 (`scp` from the computer where you saved them);
- the NPM certificates listed in the report, e.g. `docker cp -L "$NPM":/etc/letsencrypt/live/npm-1/fullchain.pem traefik-only/certs/npm-le-npm-1.pem` and the same for `privkey.pem` → `.key` (`-L` follows NPM's symlinks). Check the expiry of each copy: `openssl x509 -in traefik-only/certs/npm-le-npm-1.pem -noout -subject -enddate` (if `openssl` exists on the NAS) – section 8 moves them to Let's Encrypt in Traefik before that date.

**1.4 Fresh Cloudflare ranges** (optional; the repo copy is dated in its header): `sh ../../ops/traefik/update-cloudflare-ips.sh --out traefik-only/dynamic/cloudflare-ips.yml` (no `curl` on the NAS: download `https://www.cloudflare.com/ips-v4` and `ips-v6` elsewhere and add `--from <dir>`; exit 1 = nothing changed).

**1.5 Platform files into the shared directory.** The directory must stay writable for uid 1000 (the orchestrator); if your user cannot write there, use `sudo` for this `cp` and the scripts in 1.6/1.7, without changing the owner. The NPM-era Traefik reads the same directory but gets only unused middleware definitions (no `PLATFORM_DOMAIN`):

```
cp traefik-only/dynamic/cloudflare-ips.yml traefik-only/dynamic/10-platform.yml traefik/dynamic/
sleep 5; docker logs --since 1m glucohost-staging-traefik-1 2>&1 | grep -E 'ERR|error' || echo "traefik: no errors"
```

**1.6 Transition `only-npm` = NPM + Cloudflare** (plain allowlist, no other change for the running NPM path). The NPM address is the one in `00-only-npm.yml` (cross-check: `docker network inspect glucohost-staging-front --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'`):

```
grep sourceRange traefik/dynamic/00-only-npm.yml
NPM_IP=172.29.32.4          # the address from the line above
sh ../../ops/traefik/update-cloudflare-ips.sh --name only-npm --extra "$NPM_IP/32" --out traefik/dynamic/00-only-npm.yml
```

Check at once: an instance through NPM still answers (`curl -s -o /dev/null -w '%{http_code}\n' https://<sub>-gh.xyz-365.com/api/v1/status` → 200 or 401, not 403) and the NPM-era Traefik log has no `ERR`. If not: `cp traefik/dynamic.bak-$TS/00-only-npm.yml traefik/dynamic/` and stop.

**1.7 Migrated hosts.** Put the converter output (2.1; or run it here on the export) into the shared directory. It is a template guarded by `PLATFORM_DOMAIN`, so the NPM-era Traefik ignores it:

```
cp /path/to/20-npm-migrated.yml traefik/dynamic/20-npm-migrated.yml && chmod 644 traefik/dynamic/20-npm-migrated.yml
```

**644, never 600:** both Traefiks run as root without `CAP_DAC_OVERRIDE` and read files of the NAS user only through "others"; one unreadable file stops the whole file provider (tested: `Cannot start the provider *file.Provider … permission denied`) – the NPM-era Traefik would then lose every instance router at its next restart. The file holds no secrets with `--users-file-dir` (without it, it holds hashes: `sudo chown 0:0` + 600 instead). After **every** copy into `traefik/dynamic` (1.5–1.7, 4.2, section 9) check both logs:

```
sleep 5; for c in glucohost-staging-traefik-1 glucohost-staging-edge-1; do docker logs --since 2m "$c" 2>&1 | grep -iE 'permission denied|Cannot start the provider' && echo "STOP: $c cannot read traefik/dynamic"; done
ls -ln traefik/dynamic   # every file readable by others (-rw-r--r--)
```

**1.8 Networks and streams of migrated hosts (only if the report lists them).** For every container name in the report: `docker inspect <name> --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'`. Write `$ST/docker-compose.traefik-only.local.yml`:

```yaml
name: glucohost-staging
networks:
  npm-apps:                      # one entry per network found above
    name: <network name>
    external: true
services:
  edge:
    networks:
      npm-apps: {}
    ports:                       # streams from the report: a free NAS port; the router forwards the public port to it (section 6)
      - "192.168.68.140:12222:2222"
```

and add the stream entrypoints from the report to `traefik-only/traefik.yml` (`entryPoints:`).

**Variant A (2.0):** the same file also puts the edge into NPM's `qnet` network with its own address (network name and subnet from the first command of 2.0). When NPM's default route is a Docker bridge (the QNAP today), nothing else – the edge gets the same layout:

```yaml
name: glucohost-staging
networks:
  lan:
    name: <qnet network of NPM>        # e.g. qnet-static-eth0-xxxxxx
    external: true
services:
  edge:
    networks:
      lan:
        ipv4_address: <EDGE_LAN_IP>
```

Only if NPM's default route is the LAN router: add `gw_priority: 1` under `ipv4_address` (Docker 28+ with Compose 2.33+; an older Compose stops at `$DC config` with `Additional property gw_priority is not allowed`), or – **not recommended** – the `edge-route` wrapper. Warning: it keeps `NET_ADMIN` in a container that faces the internet and sits in the LAN (`qnet`): whoever takes over Traefik can then give the container any IP or MAC address in the LAN (impersonate the router or another device, intercept traffic). Use it only after an explicit decision, and only if NPM itself routes through the LAN router:

```yaml
name: glucohost-staging
networks:
  lan:
    name: <qnet network of NPM>
    external: true
services:
  edge:
    cap_add: [NET_ADMIN]
    entrypoint: ["/bin/sh", "-c", "ip route replace default via \"$$EDGE_LAN_GW\" || exit 1; exec /entrypoint.sh \"$$@\"", "edge-route"]
    environment:
      EDGE_LAN_GW: <LAN router>        # the gateway of the qnet network (2.0)
    networks:
      lan:
        ipv4_address: <EDGE_LAN_IP>
```

After step 2.3 (**STOP** otherwise, 2.0): `docker exec glucohost-staging-edge-1 ip route` has the same layout as NPM's (default route through a Docker bridge, the `qnet` subnet direct with `src <EDGE_LAN_IP>`; with the wrapper: `default via <LAN router>` and `docker exec glucohost-staging-edge-1 cat /proc/1/comm` → `traefik`). From a LAN computer `curl -sk -o /dev/null -w '%{http_code}\n' https://<EDGE_LAN_IP>/` answers (404: no router for a bare address = the edge is listening). Services on the NAS itself: through the LAN address of the NAS (the service must listen on it) or `host.docker.internal` (the Docker bridge of the host; already in the overlay).

## 4. Step 2 – start the edge and move the API onto the edge network (API and orchestrator restart, ≈30–60 s)

**2.1 Variables.** Append the values from 2.4 to `.env.staging`. `.env.staging` is also the `env_file` of `api` **and** `orchestrator`, so from now on both differ from their configuration: continue with 2.2–2.3 in the same session (a release run in between would stop at the drift check of `release/05`, which is safe but blocks it).

**2.2 Dry run.**

```
DC="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml -f $ST/docker-compose.traefik-only.yml --env-file $ST/.env.staging --profile real-deps"
[ -f "$ST/docker-compose.traefik-only.local.yml" ] && DC="$DC -f $ST/docker-compose.traefik-only.local.yml"
$DC config --quiet && echo CONFIG_OK
$DC config | grep -E 'TRUST_PROXY|CLIENT_IP_HEADER'
$DC --dry-run up -d --no-deps api orchestrator edge 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
```

**STOP** unless `TRUST_PROXY` is a comma-separated list of IP/CIDR entries only, e.g. `172.29.28.0/22,10.213.66.2/32` (the overlay appends the edge Traefik to the value from `.env.staging`; `false,…` or `true,…` makes the API refuse to start). Fix `TRUST_PROXY` in `.env.staging` to the `back` subnet and repeat. `CLIENT_IP_HEADER: cf-connecting-ip`, `CLIENT_IP_HEADER_FROM: 10.213.66.2/32` (with your `EDGE_NET`).

Expected dry run: network `glucohost-edge` and volume `glucohost-edge-acme` created, `api` and `orchestrator` recreated, `edge` created; nothing else (no `web`, `traefik`, `postgres`, `mongo`, `docker-guard`, `ns-*`, NPM).

**2.3 Marker and start.** The marker makes `release/01`, `05` and `09` use the overlay from now on (they print `compose: + docker-compose.traefik-only.yml`):

```
touch "$ST/traefik-only.enabled"
$DC up -d --no-deps api orchestrator edge
# nginx keeps the old api address after a recreate (known 502), as in release/05:
docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz || docker exec glucohost-staging-web-1 nginx -s reload
$DC --dry-run up -d --no-deps api orchestrator 2>&1 | grep Recreate || echo "no drift: release/05 will pass its check"
```

The orchestrator restarts as in every release: right after a care tick and not during an active `urgent_low`/`no_data` episode (docs/DEPLOY.md, P15 (ii)).

**2.4 Checks.**

```
docker inspect glucohost-staging-edge-1 --format '{{.State.Health.Status}}'          # healthy
docker logs glucohost-staging-edge-1 2>&1 | grep -E 'ERR|error' || echo "edge: no errors"   # certificate, router or network errors show here
docker inspect glucohost-staging-api-1 --format '{{.State.Health.Status}} {{range $n, $c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}'
docker inspect glucohost-staging-orchestrator-1 --format '{{.State.Health.Status}}'   # healthy (up to ~60 s)
docker exec glucohost-staging-api-1 node -e "console.log(process.env.TRUST_PROXY, process.env.CLIENT_IP_HEADER, process.env.CLIENT_IP_HEADER_FROM)"
```

The API is `<EDGE_NET>.3` in `glucohost-edge`, the edge `<EDGE_NET>.2`. Everything still goes through NPM (users see nothing but the restart).

## 5. Step 3 – test every host through the edge BEFORE the router (STOP criteria)

**3.1 Source address from the LAN.** From a computer in the LAN (not the NAS): `curl -sk --resolve app.glucarehub.com:18443:192.168.68.140 https://app.glucarehub.com:18443/ -o /dev/null -w '%{http_code}\n'` (variant A: `--resolve app.glucarehub.com:443:<EDGE_LAN_IP> https://app.glucarehub.com/`) → **403** (GlucareHub is Cloudflare-only). On the NAS: `docker logs --since 5m glucohost-staging-edge-1 2>&1 | grep '"DownstreamStatus":403' | tail -3` – `ClientAddr` must be the LAN computer's address (`192.168.68.x`). **STOP** if it is a Docker gateway (`172.x.x.1`, `10.x.x.1`): published ports hide the client and every allowlist (Cloudflare, NPM access lists) would break. Never allow the gateway address in `cloudflare-only`, `only-npm` or an access list – that would let everyone in. Remove the edge (7.2) and report `docker info` (`userland-proxy`, iptables).

**3.2 Every migrated host.** From the same LAN computer, with the script generated in 2.1:

```
EDGE=192.168.68.140 HTTPS_PORT=18443 HTTP_PORT=18081 sh npm-checks.sh
EDGE=<EDGE_LAN_IP> HTTPS_PORT=443 HTTP_PORT=80 sh npm-checks.sh          # variant A
```

It calls each host with `curl --resolve <host>:<port>:<edge>` and compares with **the expected answer of that host**: the application (2xx/3xx), `401` for NPM access lists with a password, 2xx/3xx or `403` for address-only access lists, `301` to `https://<host>` on :80 for forced-SSL hosts, the target in `Location` for redirection hosts. Anything else is `FAIL` – also 400, 403 and 500 (404 = no router, 502/503/504 = upstream not reachable from the edge, 000 = no connection/TLS) – and must be fixed before step 4: usually a missing network (1.8), a service listening only on the NAS loopback, or an application that trusts only NPM. For every https host it also checks the **certificate without `-k`**: trusted (Let's Encrypt) or, for origin certificates, issued by Cloudflare. **STOP** before step 4 if any host shows `TRAEFIK DEFAULT CERT` or an untrusted chain (the certificate is not there yet: section 8, edge log `acme`). GlucareHub (not in the script) the same way, from the LAN computer:

```
for h in <domain> app.<domain> api.<domain> <extra host> <sub>-gh.<zone>; do printf '%s: ' "$h"; openssl s_client -connect <edge>:<port> -servername "$h" </dev/null 2>/dev/null | openssl x509 -noout -issuer; done
```

→ `Let's Encrypt` (resolver `cf`) or `CloudFlare Origin` (origin files); `TRAEFIK DEFAULT CERT` = **STOP**. **400 from an application that trusts only NPM as its proxy** (Home Assistant: `http: trusted_proxies` in `configuration.yaml`; other apps with a "trusted proxies" setting): add the address the edge connects from – variant A `<EDGE_LAN_IP>`, variant B the NAS's LAN address – next to NPM's (keep NPM's for the rollback), restart the app, check again. Compare with the same host through NPM (`curl -sk -o /dev/null -w '%{http_code}\n' https://<host>/`).
Websockets and logins: put the host names into the hosts file of the test computer pointing to `192.168.68.140` and open `https://<host>:18443/` in a browser (applications that redirect to absolute `https://<host>/` URLs leave the test port; use it for what works).

**3.3 GlucareHub through Cloudflare (optional canary, recommended).** GlucareHub answers only Cloudflare, so the LAN test is the 403 above. To test the real Cloudflare path before the switch: router – temporary forward external 8443 → `192.168.68.140:18443` (8443 is a Cloudflare HTTPS origin port); Cloudflare DNS (zone glucarehub.com): proxied record `edge-test`; a router file:

```
cat > traefik/dynamic/15-canary.yml <<'EOF'
{{- if env "PLATFORM_DOMAIN" }}
http:
  routers:
    canary-web:
      rule: "Host(`edge-test.glucarehub.com`)"
      entryPoints: ["web"]
      service: platform-web
      middlewares: ["gh-protect", "platform-noindex"]
      priority: 10
    canary-v1:
      rule: "Host(`edge-test.glucarehub.com`) && PathPrefix(`/v1/`)"
      entryPoints: ["web"]
      service: platform-api
      middlewares: ["gh-protect", "platform-noindex"]
      priority: 20
{{- end }}
EOF
```

and Cloudflare → Rules → Origin Rules: *Hostname equals `edge-test.glucarehub.com`* → Destination Port 8443. `https://edge-test.glucarehub.com/` → panel and login work; the API log (`docker logs --since 5m glucohost-staging-api-1 2>&1 | grep '"path":"/v1/auth/login"' | tail -1`) shows `"ip"` = your public address (as on `https://www.cloudflare.com/cdn-cgi/trace`), not a Cloudflare range and not `10.213.66.x`. Afterwards delete the rule, the record, `15-canary.yml` and the 8443 forward.

**3.4 Source address and answer path from outside.** Keep (or create) a temporary forward of a spare external port → `192.168.68.140:18443` (variant A: → `<EDGE_LAN_IP>:443` – this also proves that answers to internet clients find their way back, see the default route in 2.0; no answer at all = STOP, use variant B); from a phone on mobile data open `https://<public IP>:<that port>/` → "Forbidden" (403); in the edge log `ClientAddr` of that 403 must be the phone's public address (`https://www.cloudflare.com/cdn-cgi/trace` on the phone, `ip=`). Gateway address → STOP (as 3.1). Remove the temporary forward.

## 6. Step 4 – przełączenie na routerze UniFi (krok po kroku, po polsku)

Cel: dwie istniejące reguły przekierowania portów (port 443 i port 80 z internetu), które dziś wskazują Nginx Proxy Managera, mają wskazywać Traefika (`edge`):
- **wariant A** (krawędź ma własny adres w LAN-ie, 2.0): zmienia się tylko **adres docelowy** – z adresu NPM na `<EDGE_LAN_IP>`; porty 443 i 80 zostają;
- **wariant B** (porty na QNAP-ie): adres QNAP-a, inne porty docelowe – **443 → 18443** i **80 → 18081**.

Nic innego na routerze się nie zmienia. Sama zmiana trwa ok. 5 minut, z testami 15–30 minut.

**6.1 Zanotuj obecne reguły (przed oknem, sam odczyt).**
1. Otwórz aplikację UniFi Network (przeglądarka: adres konsoli, np. `https://unifi.ui.com` → Twoja konsola, albo adres bramy w LAN).
2. Znajdź przekierowania portów. Zależnie od wersji:
   - UniFi Network 9.x: **Settings (Ustawienia) → Routing → Port Forwarding**;
   - UniFi Network 8.x i starsze: **Settings → Firewall & Security → Port Forwarding**;
   - jeśli nie widzisz: pole wyszukiwania w Ustawieniach, wpisz „Port Forwarding”.
3. Dla każdej reguły z portem WAN **443** i **80** (także reguły na inne porty, które prowadzą do NPM, np. dla strumieni TCP/UDP z raportu) zapisz: nazwę, interfejs WAN, port WAN („Port”/„From”), adres docelowy („Forward IP”; to adres NPM z kroku 2.0 – własny adres NPM w LAN-ie albo adres QNAP-a), port docelowy („Forward Port”), protokół (TCP/UDP/oba) i ograniczenie źródła (jeśli jest). Zrób zrzut ekranu każdej reguły. **Te wartości to Twoje cofnięcie.**
4. Jeśli reguła 443 lub 80 wskazuje inny adres niż NPM (2.0) – zatrzymaj się i wyjaśnij, co tam działa, zanim cokolwiek zmienisz.
5. Wariant A: upewnij się jeszcze raz, że `<EDGE_LAN_IP>` jest poza zakresem DHCP tej sieci (Settings → Networks → sieć LAN → DHCP Range) i nie ma go na liście klientów (Client Devices).

**6.2 Przełączenie (w oknie, po zielonym kroku 3).**

Wariant A:
1. Edytuj regułę portu WAN **443**: zmień tylko **Forward IP** (adres docelowy) z adresu NPM na **`<EDGE_LAN_IP>`**. Forward Port zostaje **443**, protokół TCP, port WAN 443. Zapisz (Apply/Save).
2. Edytuj regułę portu WAN **80**: **Forward IP** → **`<EDGE_LAN_IP>`**, Forward Port zostaje **80**. Zapisz.
3. Strumienie z raportu (jeśli są): Forward IP → `<EDGE_LAN_IP>`, port bez zmian (krawędź słucha na nim na swoim adresie, entrypoint z raportu w `traefik.yml`).

Wariant B:
1. Edytuj regułę portu WAN **443**: zmień tylko **Forward Port** (port docelowy) na **18443** (wartość `EDGE_HTTPS_PORT`). Adres docelowy zostaje 192.168.68.140, protokół TCP, port WAN 443. Zapisz (Apply/Save).
2. Edytuj regułę portu WAN **80**: **Forward Port** → **18081** (`EDGE_HTTP_PORT`). Zapisz.
3. Strumienie z raportu (jeśli są): Forward Port → port z pliku `docker-compose.traefik-only.local.yml` (np. 2222 → 12222).

W obu wariantach:
1. UniFi stosuje zmianę po kilku sekundach. Otwarte połączenia mogą jeszcze chwilę iść do NPM – odśwież strony.
2. Od razu na QNAP-ie (krok 4.2 poniżej): `only-npm` dostaje noindex i nagłówki GlucareHub (jak w NPM).
3. Lokalny DNS: krok 6.5 (AdGuard).

**6.3 Sprawdzenie z zewnątrz (telefon na danych komórkowych, Wi-Fi wyłączone).**
1. Otwórz kolejno: `https://glucarehub.com/`, `https://app.glucarehub.com/` (zaloguj się), `https://glucohost.xyz-365.com/`, jedną instancję (Nightscout, wykres na żywo przez kilka minut) i **każdy host z raportu konwersji** (`https://<host>/`; hosty po HTTP: `http://<host>/`). Oczekiwane odpowiedzi jak w kroku 3.2.
2. Na QNAP-ie: `docker logs --since 10m glucohost-staging-edge-1 2>&1 | grep -c DownstreamStatus` rośnie (ruch idzie przez Traefika), a `docker logs --since 10m "$NPM" 2>&1 | tail` przestaje dostawać nowe żądania.
3. Adresy klientów w logu API: `docker logs --since 10m glucohost-staging-api-1 2>&1 | grep -o '"ip":"[^"]*"' | sort | uniq -c | sort -rn | head` – prawdziwe adresy (nie zakresy Cloudflare, nie `10.213.66.x`).
4. `curl -s https://api.glucarehub.com/healthz` → `{"ok":true…}`; testowe zdarzenie webhooka Stripe (jeśli płatności włączone) → 2xx.

**6.4 Cofnięcie (sekundy).** W tych samych regułach wpisz z powrotem zanotowane w 6.1 porty docelowe (Forward Port; wariant B) albo adres docelowy NPM (Forward IP; wariant A) i zapisz; jeśli zmieniałeś AdGuarda, przywróć też zanotowane w 6.5 odpowiedzi. Ruch wraca do NPM, który przez cały czas obserwacji działa. Zrób to, gdy cokolwiek z 6.3 nie działa i nie da się tego od razu wyjaśnić, gdy w logu krawędzi widać 403 dla adresów z zakresów Cloudflare albo gdy użytkownicy zgłaszają błędy. Na QNAP-ie nic nie trzeba zmieniać (krawędź może dalej działać).

**6.5 Lokalny DNS (AdGuard Home), jeśli go używasz – po polsku, krok po kroku.** Urządzenia w LAN-ie mogą dostawać z lokalnego DNS-u adres NPM zamiast adresu publicznego (tzw. przepisania DNS). Po przełączeniu nadal trafiałyby do NPM, a po jego zatrzymaniu – donikąd. Konfiguracji AdGuarda nie trzeba nikomu wysyłać; wszystko robisz w jego panelu.
1. Otwórz panel AdGuard Home (adres jego interfejsu w LAN-ie, zaloguj się).
2. Wejdź w **Filters (Filtry) → DNS rewrites (Przepisania DNS)**.
3. Znajdź wszystkie wpisy, których odpowiedź (**Answer**) to adres NPM z kroku 2.0 – także wpisy z gwiazdką (np. `*.<strefa>`). Zrób zrzut ekranu listy. **To Twoje cofnięcie.**
4. **Nazwy GlucareHub** (`<domena>`, `app.`, `api.`, dodatkowy adres panelu z `PLATFORM_EXTRA_HOSTS`, instancje `<sub>.<domena>` i `<sub>-gh.<strefa>`): **usuń** te wpisy (kosz), nie przestawiaj ich. Krawędź wpuszcza GlucareHub tylko z Cloudflare, więc z LAN-u wprost dałaby 403; bez przepisania komputery w LAN-ie idą jak wszyscy przez Cloudflare (działa, gdy działa internet). Świadomie nie dopuszczamy sieci LAN obok zakresów Cloudflare: urządzenie w LAN-ie mogłoby wtedy podać dowolny `CF-Connecting-IP`, a API przyjmuje go od krawędzi jako adres klienta (limity logowań, log). Panel z LAN-u bez internetu: `http://<adres QNAP-a>:<STAGING_PORT>` jak dotąd.
5. **Pozostałe nazwy** (hosty z NPM): wariant A – w każdym wpisie kliknij edycję (ołówek), zmień **Answer** na `<EDGE_LAN_IP>` i zapisz (Save). Wariant B: adres QNAP-a nie zadziała (krawędź słucha tam na 18443/18081) – zostaw te wpisy do czasu zatrzymania NPM, a wtedy usuń je (urządzenia pójdą przez adres publiczny routera).
6. **Wpis z gwiazdką** (np. `*.<strefa>` → adres NPM), który obejmuje też nazwy GlucareHub: przestaw go jak w punkcie 5, a dla każdej nazwy GlucareHub z tej strefy dodaj osobny wpis z odpowiedzią `A` (AdGuard Home: odpowiedź `A` albo `AAAA` = zostaw prawdziwy rekord z DNS-u – wyjątek od gwiazdki; sprawdź w pomocy swojego panelu, że Twoja wersja to obsługuje). Jeśli nie obsługuje: zamiast gwiazdki dodaj osobne wpisy dla każdej nazwy z raportu konwersji.
7. Sprawdź z komputera w LAN-ie: `nslookup <host z NPM> <adres AdGuarda>` → `<EDGE_LAN_IP>` (wariant A); `nslookup app.<domena> <adres AdGuarda>` → adresy Cloudflare (nie adres NPM ani krawędzi). Wyczyść pamięć DNS (zamknij i otwórz przeglądarkę; macOS: `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`) i otwórz kilka hostów z raportu – działają tak jak z telefonu w 6.3.
6. Inne miejsca, gdzie może być adres NPM: lokalne rekordy DNS w UniFi (Settings → Routing → DNS / „DNS Records”), plik `hosts` na komputerach. Zmień je tak samo.
7. Cofnięcie: przywróć w AdGuardzie zanotowane w punkcie 3 odpowiedzi.

**4.2 (on the NAS, right after 6.2) – instance routers get what NPM added for them.** The old path is no longer used, so `only-npm` becomes a chain – X-Robots-Tag noindex (as NPM), header hygiene, no HSTS (NPM sent none for instances) – still with NPM's address, so 6.4 keeps working:

```
sh ../../ops/traefik/update-cloudflare-ips.sh --name only-npm --extra "$NPM_IP/32" --chain platform-noindex,gh-headers --out traefik/dynamic/00-only-npm.yml
```

## 7. Rollback

**7.1 Traffic back to NPM:** section 6.4 (UniFi, seconds). Remove temporary forwards from step 3 if any are left.

**7.2 Remove the edge as well (only if the API on the edge network itself is the problem).** `ST`, `DC` as in 2.2:

```
rm "$ST/traefik-only.enabled"
$DC stop edge
DC_OLD="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file $ST/.env.staging --profile real-deps"
$DC_OLD up -d --no-deps api orchestrator   # api back to `back` only, without the header settings; orchestrator: same env_file
docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz || docker exec glucohost-staging-web-1 nginx -s reload
$DC_OLD --dry-run up -d --no-deps api orchestrator 2>&1 | grep Recreate || echo "no drift: release/05 will pass its check"
```

The added variables in `.env.staging` are harmless (restore `.env.staging.bak-$TS` only if you want the file as before, then `$DC_OLD up -d --no-deps api orchestrator` again). `10-platform.yml`, `cloudflare-ips.yml`, `20-npm-migrated.yml` and `00-only-npm.yml` may stay (the NPM-era Traefik gets no routers from the first three, and `only-npm` still allows NPM); to restore exactly: `cp traefik/dynamic.bak-$TS/00-only-npm.yml traefik/dynamic/` and delete the other three. Never delete `traefik/dynamic` itself.

## 8. Certificates: Let's Encrypt in Traefik

- **Where:** `/acme/acme.json` in the volume `glucohost-edge-acme` (survives restarts and recreation of the edge). Traefik renews 30 days before expiry.
- **Resolvers:** `le` = HTTP-01 on :80 (needs the router's port 80 on the edge, i.e. after step 4; single names, no wildcards); `cf` = DNS-01 at Cloudflare (works before the switch, wildcards possible; token with `Zone · DNS · Edit` + `Zone · Zone · Read` for those zones only (2.3), saved as `traefik-only/certs/cloudflare-dns-api-token`, chmod 600 – the overlay passes `CF_DNS_API_TOKEN_FILE`, so `api`, which shares `.env.staging`, never gets it). For GlucareHub: `EDGE_CERT_RESOLVER=cf` (recommended, 2.3) instead of origin files.
- **Moving a migrated host from its NPM copy:** run the converter again with `--tls <host or domain>=le` (or `cf`, `cf-wildcard`), copy the new `20-npm-migrated.yml` into `traefik/dynamic/` (Traefik reloads it), check the edge log (`acme` lines; errors name the domain) and `curl -sv https://<host>/ 2>&1 | grep -E 'issuer|expire'`. Hosts proxied by Cloudflare: prefer `cf` (DNS-01) – HTTP-01 through Cloudflare depends on its handling of `/.well-known/acme-challenge`. Do this well before the copies expire (dates from 1.3): **NPM no longer renews them once it is stopped.**
- **Let's Encrypt limits** (per registered domain and account): 50 certificates per domain per week, 300 new orders per account per 3 hours, 5 failed validations per host name per hour, 5 identical certificates per week. Many hosts at once: move them in batches of a few, check each batch before the next, and prefer one `cf-wildcard` certificate per domain where all hosts share it. First tests against the staging CA (`caServer: https://acme-staging-v02.api.letsencrypt.org/directory` under the resolver in `traefik.yml`, restart the edge; remove it and delete the staging entries from `acme.json` afterwards).
- **Transition copies:** the NPM certificates copied in 1.3 work unchanged until their expiry date; no copy is needed for hosts already on `le`/`cf`.

## 9. After the switch: observation, then stop NPM

- **Day 1–7:** watch the edge log for 403 from Cloudflare ranges (outdated list → `update-cloudflare-ips.sh`), 404/502 per host (`grep '"DownstreamStatus":50'`), the API log for client addresses, complaints about the other services. NPM keeps running untouched (rollback 6.4).
- **Before stopping NPM, local name resolution:** nothing in the LAN may still point to NPM's address – AdGuard Home DNS rewrites (section 6.5; in variant B they still do until now), local DNS records in UniFi, `hosts` files on the computers in the LAN (`grep <NPM address> /etc/hosts`, Windows: `C:\Windows\System32\drivers\etc\hosts`). Change or remove them first, otherwise those devices lose the services when NPM stops.
- **Stop NPM (after a week without rollback):** on the NAS
  ```
  docker update --restart=no "$NPM"
  docker stop "$NPM"
  ```
  Nothing is deleted: its data (`/data`, letsencrypt) stays in its volumes. Undo: `docker update --restart=unless-stopped "$NPM" && docker start "$NPM"`, then the router back (6.4). Keep the stopped container and its volumes for a few weeks; remove them only by an explicit decision later.
- **Then:** regenerate `only-npm` without NPM's address, still as a chain: `sh ../../ops/traefik/update-cloudflare-ips.sh --name only-npm --chain platform-noindex,gh-headers --out traefik/dynamic/00-only-npm.yml`; set `TRAEFIK_ROUTER_MIDDLEWARES=gh-instance@file` for new instances (orchestrator env, recreate it the same way as in 2.3); move the NPM certificate copies to resolvers (section 8).
- **Cloudflare ranges** monthly (cron or by hand): `sh $ST/../../ops/traefik/update-cloudflare-ips.sh --out $ST/traefik/dynamic/cloudflare-ips.yml` and the `only-npm` command above (dynamic files: Traefik reloads them, no restart; the edge's static file has no Cloudflare list). Keep the repo copy in sync.
- `WEB_NGINX_CONF=./nginx.traefik-only.conf` only if LAN access to the panel on port 8089 is no longer needed.

## 10. Cloudflare: what to change and what not

- **SSL/TLS mode: do not change it.** Full and Full (strict) both work with the edge (origin certificates for GlucareHub, the NPM copies / Let's Encrypt for the other hosts). Flexible would send plain HTTP to :80, where forced-HTTPS hosts and GlucareHub redirect → loop; if a zone is Flexible today, decide for that zone before step 4. Changing the mode of a whole zone affects every host in it – never as part of this switch.
- **DNS records: unchanged** (same public address; the router decides where 443/80 go). Proxied (orange) or DNS-only (grey) stays as it is; origin certificates only for proxied hosts.
- **Origin Rules: none needed** (the router sends 443 to the edge). Remove the canary rule of 3.3 if you created it.
- **Always Use HTTPS, HSTS, firewall rules of the zones: unchanged.** Optional later: Authenticated Origin Pulls (mTLS) for GlucareHub – not part of this runbook.

## 11. Dashboard (off by default)

Preferred: reach it only through SSH. Add to `traefik-only/traefik.yml`: `api: { dashboard: true }` and an entrypoint `dashboard: { address: ":18082" }` (not 8080: QTS uses it); publish it only on the NAS loopback (`- "127.0.0.1:18082:18082"` in `docker-compose.traefik-only.local.yml`); add a router file:

```yaml
http:
  routers:
    dashboard:
      rule: "PathPrefix(`/api`) || PathPrefix(`/dashboard`)"
      entryPoints: ["dashboard"]
      service: api@internal
      middlewares: ["dashboard-auth"]     # defined below: instance containers share a network with the edge and could reach :18082
```

then `ssh -L 18082:127.0.0.1:18082 krzymaz@192.168.68.140` and open `http://127.0.0.1:18082/dashboard/`. The entrypoint has no Cloudflare allowlist and is reachable from the Docker networks of the edge (instances included) – hence basic auth, and the port published only on 127.0.0.1.

Through Cloudflare instead (a host `traefik.<domain>` on the `web` entrypoint): `cloudflare-only` plus basic auth on the edge, and **your own address checked at Cloudflare** – a WAF custom rule for that hostname (*Hostname equals `traefik.<domain>` and IP Source Address is not in `<your public IP>`* → Block) or Cloudflare Access. The edge cannot check your address itself: it trusts no forwarded headers (design decisions), so behind Cloudflare it only sees Cloudflare's address:

```yaml
http:
  routers:
    dashboard:
      rule: "Host(`traefik.glucarehub.com`)"
      entryPoints: ["web"]
      service: api@internal
      middlewares: ["cloudflare-only", "dashboard-auth"]
  middlewares:
    dashboard-auth:
      basicAuth:
        usersFile: /certs/dashboard.htpasswd     # htpasswd -nB admin > traefik-only/certs/dashboard.htpasswd; root-owned, chmod 600 (1.3)
```

Without the Cloudflare rule only the password protects it – do not publish it that way. Turn it off again by removing the router file and `dashboard: true`.

## 12. Same layout on a VPS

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
TRAEFIK_ROUTER_MIDDLEWARES=gh-instance@file
```

Copy `traefik-only/dynamic/cloudflare-ips.yml` and `10-platform.yml` into `traefik/dynamic/` (no `00-only-npm.yml`, no NPM). The NPM-era `traefik` service of `docker-compose.test-mode.yml` has no published ports and nothing to do there; stop it or leave it idle. Open 80/443 in the provider's firewall (Docker-published ports bypass `ufw`) – for GlucareHub only Cloudflare ranges are needed, other hosts decide themselves – and repeat checks 3.1/3.4. Create `traefik-only.enabled` only if the QNAP release scripts are reused there.

## 13. Smoke test (local Docker, no QNAP)

```
cd backend && npm ci && npm run build && cd ..
backend/ops/traefik/smoke.sh          # ≈2–3 min; prints PASS/FAIL per check; exit 0 = green
```

It starts the edge with these files, the nginx variant, a stand-in API with the backend's client-address code, stand-in instances with files written by the orchestrator's `FileRouteWriter`, the NPM-era Traefik on the same directory, and hosts converted by `npm-to-traefik.mjs` from a fictional NPM export (`ops/traefik/smoke/npm-export`: proxy with force SSL, HSTS and a custom location, access list with a password, plain-HTTP host, redirection host, a GlucareHub entry that must be skipped). Clients are containers inside a real Cloudflare range (173.245.48.0/24) and outside it (198.51.100.0/24). It cannot prove how the QNAP publishes ports or what the router does – that is steps 3 and 6.

## 14. Known limits and differences from NPM

- Not translated (listed per host in the report): NPM "block exploits" and asset caching (no Traefik equivalent without plugins), advanced config and other nginx directives (TODO), `deny <address>` rules (TODO, host left out), redirect codes other than 301/302/307/308 (TODO), regex/exact custom locations with an upstream path (TODO).
- NPM access lists with "satisfy any" (password OR address) become password AND address in Traefik (stricter; TODO in the report).
- `proxy_set_header Authorization ""` (NPM without "Pass Auth to Host") = the header is removed for the upstream (`removeHeader` of basic auth, or a header removal on locations with `auth_basic off`); any other fixed `Authorization` value is a TODO and is never printed.
- GlucareHub on the edge is Cloudflare-only on every host (`gh-protect`/`gh-instance`); NPM required Cloudflare only for `<sub>-gh` instances. Hosts of the zone that are DNS-only (grey cloud) would get 403 – check in Cloudflare DNS before step 4. `/v1/…` and `api.<domain>` go straight to the API (NPM sent them through nginx `web`).
- Upstreams behind Cloudflare get only the Cloudflare edge in `X-Forwarded-For` (NPM appended it to the client chain Cloudflare sent); `X-Real-Ip` is the TCP peer as in NPM.
- No limit for reading a request (`readTimeout: 0s`, design decisions): slow clients keep connections longer than with nginx (60 s of silence).
- `cloudflare-only` trusts every Cloudflare customer's traffic (Workers share Cloudflare addresses; their `CF-Connecting-IP` is the Worker's, not forgeable). IPv6 clients of the API are limited per full address.
- `cloudflare-ips.yml` must follow Cloudflare's list (section 9); an outdated list blocks only new Cloudflare addresses (403), it never opens anything.
- The QNAP-specific checks (port publishing, router, Cloudflare) are manual (steps 3 and 6).
