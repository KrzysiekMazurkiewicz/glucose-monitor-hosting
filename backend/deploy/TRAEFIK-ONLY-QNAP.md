# Traefik as the only proxy (TR1): the server's edge proxy as its own project, NPM migrated to it, GlucareHub behind it

> **Wykonane na QNAP-ie 6.10.2026:** projekt `proxy` działa, router przełączony na niego o 09:11, NPM zatrzymany o 09:21 (kontener i dane zostają jako zapas; usunięcie po tygodniu spokoju, sekcja 9). Opis niżej to procedura i stan sprzed przełączenia – zostaje jako instrukcja dla nowego serwera.


## Streszczenie po polsku

- **Dziś (produkcja na QNAP-ie):** router (80/443) → Nginx Proxy Manager (osobny kontener, TLS) → GlucareHub (`web` z `/v1` → `api`, Traefik instancji → `ns-<sub>`) **oraz wszystkie inne usługi** w domenach właściciela (np. `xyz-365.com`). **Wdrożenie `main` niczego tu nie zmienia**: nowe pliki leżą obok, a skrypty `release/01`, `05` i `09` dokładają nakładkę stosu dopiero, gdy istnieje plik `traefik-only.enabled` (krok 2.3).
- **Cel:** pozbyć się NPM (nginx) i mieć **jedno proxy na cały QNAP, niezależne od projektu GLUKO**: Cloudflare → router 443/80 → **Traefik – osobny projekt `proxy`** (własny katalog `/share/Container/proxy`, własny compose, własny restart) → aplikacje domowe i GlucareHub. Na końcu NPM zostaje wyłączony (sekcja 9). **GlucareHub to dla proxy zwykły backend**, jak dla NPM: `web`, `api` i Traefik instancji pod stałymi adresami `.5`, `.3`, `.4` w sieci proxy `proxy-edge` (API bierze adres klienta z `CF-Connecting-IP` tylko od proxy `.2`). **Zależność biegnie tylko w stronę stos → proxy:** proxy nie dołącza do żadnej sieci stosu i nie czyta jego plików (`ns-<sub>.yml`), więc wstaje także przy zatrzymanym, usuniętym albo przeniesionym stosie. Gdy stos przeniesie się na inny serwer, z proxy znikają tylko trasy GlucareHub (sekcja 12), a domowe aplikacje działają dalej.
- **Wewnątrz GLUKO zostają `web` (pliki SPA) i Traefik stosu (instancje)** – to części aplikacji, nie proxy serwera; jadą razem ze stosem, gdy ten zmieni serwer. Stos dostaje tylko małą nakładkę (opt-in, plik-znacznik): `api`, Traefik instancji i `web` dołączają do sieci `proxy-edge`; bez znacznika wszystko bez zmian.
- **Hosty z NPM:** eksport `/data/nginx` jednym poleceniem (2.1), konwerter `ops/traefik/npm-to-traefik.mjs` robi z nich `20-npm-migrated.yml`, raport z listą TODO (nic nie zgaduje) i skrypt `curl` sprawdzający każdy host (oczekiwany kod, certyfikat bez `-k`).
- **Adres proxy – wariant A (zalecany na QNAP-ie):** własny adres w LAN-ie w tej samej sieci qnet co NPM, z MAC-iem zarezerwowanym w UniFi. W UniFi zmienia się tylko **adres docelowy** (Forward IP) dwóch reguł; cofnięcie = stary adres. **Wariant B:** porty 18443/18081 na adresie QNAP-a. Sekcja 2.0.
- **Trasy:** proxy (sieci `proxy-edge` + qnet) dostaje układ jak NPM: trasa domyślna przez mostek Dockera (`proxy-edge`), sieć qnet wprost – STOP, jeśli inny; test z danych komórkowych przed przełączeniem obowiązkowy, ponowny test trasy po przeprowadzce GLUKO.
- **AdGuard / DNS w LAN-ie:** przepisania nazw hostów z NPM → adres proxy, przepisania nazw GlucareHub usunąć (sekcja 6.5, po polsku).
- **Uprawnienia plików:** Traefik działa jako root bez `CAP_DAC_OVERRIDE` – pliki w `dynamic/` 644, `certs/` należy do roota (1.3); po każdym kopiowaniu sprawdzenie `permission denied` w logach.
- **Kolejność:** katalog proxy (krok 1, bez wpływu na ruch) → start proxy i dołączenie stosu (krok 2, ok. 30–60 s przerwy panelu jak przy wdrożeniu i kilka sekund instancji) → test **każdego** hosta przez proxy, zanim cokolwiek się przełączy (krok 3) → **zmiana dwóch reguł w UniFi** (krok 4, sekcja 6) → obserwacja → dopiero potem `docker stop` NPM (sekcja 9).
- **Cofnięcie:** w UniFi przywrócić zanotowany adres/porty NPM (sekundy; NPM działa do końca obserwacji). Pełne cofnięcie stosu: 7.2.
- **Certyfikaty (zalecane):** Let's Encrypt przez **DNS-01 w Cloudflare** dla obu stref (token `Zone·DNS·Edit` + `Zone·Zone·Read`, plik); powstają **przed** przełączeniem (2.3). Zapasowo kopie certyfikatów NPM i certyfikaty origin dla GlucareHub.
- **Cloudflare:** trybu SSL stref nie zmieniamy, rekordy DNS bez zmian (sekcja 10).
- **VPS:** ten sam układ – proxy osobno, stos dołącza do jego sieci (sekcja 13).

## 1. What changes

Today (QNAP):

```
Internet → (Cloudflare for proxied hosts) → router :443/:80 → Nginx Proxy Manager (its own container, LAN address in qnet + front network)
             ├─ glucohost.xyz-365.com, glucarehub.com, app., api.   → web:80 (nginx: SPA + proxy /v1 → api:3000)          [stack glucohost-staging]
             ├─ <sub>-gh.xyz-365.com, <sub>.glucarehub.com          → the stack's instance Traefik:80 (only-npm) → ns-<sub>:1337
             └─ every other host of NPM (home services)            → their upstreams (LAN addresses, containers, ports on the NAS)
```

Target:

```
Internet → (Cloudflare) → router :443/:80 → proxy (project `proxy`, /share/Container/proxy): <EDGE_LAN_IP>:443/:80 (A) or NAS :18443/:18081 (B)
             ├─ hosts migrated from NPM (dynamic/20-npm-migrated.yml)          the same rules as in NPM (no Cloudflare requirement)
             ├─ GlucareHub (docker-compose.glucarehub.yml + dynamic/10-glucarehub.yml, Cloudflare only) – only while the stack runs here:
             │     <domain>, app., extra hosts → web <EDGE_NET>.5:80 · /v1/… and api.<domain> → api <EDGE_NET>.3:3000 (all via proxy-edge)
             │     instances → the stack's instance Traefik <EDGE_NET>.4:80 via proxy-edge → ns-<sub>:1337
             └─ :80 without a router → permanent redirect to https; Let's Encrypt HTTP-01 on :80
```

Files (all opt-in; nothing running reads them until this runbook):

| File | Role |
|---|---|
| `edge-proxy/docker-compose.yml` | project `proxy`: service `edge` (Traefik, file provider only, hardened), its network `proxy-edge` (`EDGE_NET`.0/24, `ip_range` .128/25, proxy `.2`), volume `proxy-acme`, ports `EDGE_BIND`:18443/18081 |
| `edge-proxy/docker-compose.glucarehub.yml` | overlay of the proxy while GlucareHub runs on the server: `PLATFORM_*` and the backend URLs (`<EDGE_NET>`.5/.3/.4); no network of the stack |
| `edge-proxy/traefik.yml` | static Traefik config: entrypoints `web` (:443, TLS) and `http` (:80), `ping`; resolvers `le` (HTTP-01) and `cf` (DNS-01); no trusted forwarded headers; no dashboard; JSON access log without paths |
| `edge-proxy/dynamic/00-edge.yml` | what every host shares: :80 → https catch-all, TLS defaults, certificate files (`EDGE_TLS_CERT_NAMES`) |
| `edge-proxy/dynamic/cloudflare-ips.yml` | middleware `cloudflare-only` (generated) |
| `edge-proxy/dynamic/10-glucarehub.yml` | GlucareHub routers and middlewares (`gh-protect`, `gh-instance`, nginx's `/v1` headers); nothing without `PLATFORM_DOMAIN` |
| `edge-proxy/env.example`, `.gitignore` | template of the proxy's `.env`; `.env`, `certs/`, `dynamic/20-npm-migrated.yml`, `docker-compose.local.yml` stay on the server |
| `staging/docker-compose.traefik-only.yml` | the stack's overlay: `api` joins `proxy-edge` at `.3` (`TRUST_PROXY` + `CLIENT_IP_HEADER*` = the proxy's `/32`), the instance Traefik at `.4` with `traefik/traefik.behind-proxy.yml`, `web` at `.5`, optional nginx variant |
| `staging/traefik/traefik.behind-proxy.yml` | the instance Traefik's static file behind the proxy: trusts the proxy's X-Forwarded-*, no total read limit |
| `staging/nginx.traefik-only.conf` | nginx without `/v1` (for a VPS; the QNAP keeps `nginx.conf` while LAN access uses `/v1`) |
| `../ops/traefik/npm-to-traefik.mjs` | NPM export → `20-npm-migrated.yml` + report + curl checks (Node ≥ 18, no dependencies) |
| `../ops/traefik/update-cloudflare-ips.sh` | refreshes the Cloudflare ranges (`cloudflare-only`, `only-npm`); any error = no file changed |
| `../ops/traefik/smoke.sh` | the whole layout in local Docker (two projects, isolated networks), including hosts converted from a fictional NPM export |

Design decisions:

- **The proxy is its own project, like NPM – and replaces it.** It belongs to the server, not to the GlucareHub (GLUKO) project: its own directory, compose project, restart and release rhythm; the stack can move to another server without touching the home services (section 12). The release scripts of the stack never start, stop or recreate it. Inside the stack stay `web` (the SPA files) and the stack's own Traefik (instances): parts of the application, not the server's proxy; they move with the stack.
- **GlucareHub as an ordinary backend, dependency only stack → proxy.** `web` (`.5`), the API (`.3`) and the instance Traefik (`.4`) join the proxy's network `proxy-edge` at fixed addresses (stack overlay); the proxy joins no network of the stack and reads no file of it (the orchestrator's `ns-<sub>.yml` stay with the instance Traefik, whose `only-npm` allows the proxy and whose static file trusts it). So the proxy of the whole server starts with the stack stopped, removed or moved (smoke: stack removed with its networks → the proxy starts, home hosts answer); GlucareHub routes then answer 502. (Joining the stack's `front` network instead would make the proxy fail to start without the stack – "network … declared as external, but could not be found" – and `front` cannot give fixed addresses: no user-configured subnet, Docker refuses `--ip`.)
- **No entrypoint-wide middlewares.** Hosts migrated from NPM keep NPM's behaviour (no Cloudflare requirement unless their NPM access list said so, HSTS only where NPM had it). GlucareHub routers carry their protection: panel/API `gh-protect` (Cloudflare only, HSTS, header hygiene, + `platform-noindex` with `PLATFORM_NOINDEX`), instances `gh-instance` (Cloudflare only, noindex, header hygiene, no HSTS – as NPM).
- **:80 is real now.** Plain-HTTP hosts from NPM and Let's Encrypt HTTP-01 need it; everything without its own :80 router gets a permanent redirect to https (`edge-http-to-https`, priority 1, `00-edge.yml`).
- **Client address.** The API reads `CF-Connecting-IP` itself, only when the TCP peer is the proxy (`<EDGE_NET>.2/32`, a fixed address – not the gateway `.1`, which is the NAS itself and every container with `network_mode: host`). The proxy trusts no forwarded headers (no `trustedIPs`, not even Cloudflare's – QA N4 W7): every upstream gets `X-Real-Ip`/`X-Forwarded-For` = the TCP peer, as NPM sent them; a visitor cannot inject an address. `cloudflare-only` (`ipAllowList` without `ipStrategy`) matches the TCP peer.
- **Not on `back`.** The proxy, facing the internet, is not in the network of Postgres/Redis/Mongo; it reaches only `web`, the API and the instance Traefik (proxy-edge) and the networks of migrated containers you add (1.7).
- **Timeouts.** No total limit for reading a request (`readTimeout: 0s`, also on the instance Traefik behind the proxy): Traefik's limit covers the whole request with its body, nginx only limits pauses between reads, and any total limit would cut an upload that works through NPM today. Price: a client that sends very slowly or nothing keeps its connection until it closes (nginx: 60 s of silence); bounded by the proxy's `mem_limit`. GlucareHub's API: 5 s to connect, 30 s to answer, as nginx `web` gave it.
- **`/v1/…` straight to the API with nginx's headers.** The edge adds the response headers nginx adds there today (server level, and the strict set for `/v1/school/`, `/v1/share/`, `/v1/ice/`; a test compares them with `nginx.conf`) and the same 5 s / 30 s. Not repeated: nginx's `client_max_body_size 128k` (the API has 64 KB itself, 413 either way) and its `/v1/webhooks…` method/path filter (the API answers 404/405 itself).
- **HTTP/2.** Hosts with `http2 off` in NPM get the TLS option `npm-http1` (ALPN `http/1.1` only).
- **Block exploits (owner's decision).** NPM's "Block Common Exploits" answers 403 for a short list of regular expressions on the query string and a few User-Agent strings. Traefik without plugins cannot match the raw query string; a WAF plugin would add a dependency. Proposal: Cloudflare's free managed WAF ruleset for proxied hosts, a conscious drop for the others. Not translated until the owner decides.
- **Old Traefik versions.** The instance Traefik on the QNAP runs v3.1.7 today; with the overlay it is recreated from the stack's pinned image (v3.7.13). Both read `traefik.behind-proxy.yml`, `only-npm` and the `ns-<sub>.yml` files without errors.

## 2. Before the window (material and decisions)

Shell on the NAS (`ssh krzymaz@192.168.68.140`), one person at a time, nobody else deploying:

```
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
export DOCKER_CONFIG=/share/Container/glucohost-test/deploy-state/dockercfg
PX=/share/Container/proxy                                              # the proxy's own directory
ST=/share/Container/glucohost-staging/backend/deploy/staging           # the GlucareHub stack
NPM=$(docker ps --format '{{.Names}} {{.Image}}' | awk '/nginx-proxy-manager/ {print $1; exit}'); echo "NPM container: $NPM"
DCP="docker compose -f $PX/docker-compose.yml -f $PX/docker-compose.glucarehub.yml -f $PX/docker-compose.local.yml"
DC="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml -f $ST/docker-compose.traefik-only.yml --env-file $ST/.env.staging --profile real-deps"
```

**2.0 Where the proxy listens: variant A (own LAN address, recommended on the QNAP) or B (ports on the NAS).** First look at NPM:

```
docker inspect "$NPM" --format '{{.HostConfig.NetworkMode}} | {{range $k, $v := .NetworkSettings.Networks}}{{$k}}={{$v.IPAddress}} gw={{$v.Gateway}} {{end}}'
docker exec "$NPM" ip route 2>/dev/null || docker exec "$NPM" cat /proc/net/route   # hex, bytes reversed: gateway 01201DAC = 172.29.32.1
docker version --format '{{.Server.Version}}'; docker compose version
```

- **A – own LAN address (NPM runs like this: its own address in the QNAP's `qnet` network, no published ports).** The proxy joins the same `qnet` network with a new static address `<EDGE_LAN_IP>` and a fixed MAC address (`mac_address`, reserved for it in UniFi: Settings → Client Devices / Networks → DHCP → fixed IP for that MAC), in `docker-compose.local.yml` (1.7), and listens on 443/80 there itself. Same network as NPM = the same upstreams reachable (containers with their own LAN addresses, also in other macvlan networks, which the NAS itself usually cannot reach); clients' real addresses without NAT; parallel tests before the switch with `curl --resolve <host>:443:<EDGE_LAN_IP>`; in UniFi only the **Forward IP** changes and rollback is the old address. `<EDGE_LAN_IP>`: same subnet as NPM's `qnet` address, **outside the DHCP range** of that LAN (or reserved for the proxy's MAC), no answer to `ping -c 3 <EDGE_LAN_IP>`, not used by a container (`docker network inspect <qnet network> --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'`).
  **Default route: the same layout as NPM (STOP criterion).** Answers to internet clients leave through the container's default route. On Docker up to 27 a container with several networks takes it from the network whose name sorts first (`priority:` in compose does not change it, nor does joining networks after start – measured on Docker 27.3). NPM on the QNAP (Docker 27.1, Compose 2.29) works exactly like that: default route through the Docker bridge `glucohost-staging-front` (172.29.32.1), its `qnet` subnet direct – the NAS forwards its answers. The proxy has two networks, `proxy-edge` and `qnet-…`; `proxy-edge` sorts first, so it gets **the same kind of layout**: `docker exec proxy-edge-1 ip route` → `default via <EDGE_NET>.1` (the `proxy-edge` bridge; the gateway is pinned to `.1` in the compose file) and `<qnet subnet> dev ethN … src <EDGE_LAN_IP>` (checked on stand-in networks, Docker 27.3); compare with NPM's (second command): both answer the internet through a Docker bridge of the NAS. The layout does not change when the stack goes (section 12 repeats the check). **STOP** if the layout differs from NPM's, and **always** before the switch: check 3.4 through `<EDGE_LAN_IP>` from mobile data must get an answer – otherwise B. Only if NPM itself routes through the LAN router would the proxy need that too: `gw_priority: 1` on the LAN network (Docker 28+, Compose 2.33+), or – **not recommended** – an `edge-route` wrapper (`cap_add: [NET_ADMIN]`, `ip route replace default via <LAN router>` before Traefik starts; tested on Docker 27.3). Warning: it keeps `NET_ADMIN` in a container that faces the internet and sits in the LAN: whoever takes over Traefik can then give the container any IP or MAC address in the LAN (impersonate the router or another device, intercept traffic). Only after an explicit decision.
- **B – ports on the NAS** (`EDGE_BIND=<NAS LAN IP>`, 18443/18081 in the proxy's `.env`): no new address, UniFi changes the **Forward Port** (443 → 18443, 80 → 18081). Upstreams with their own LAN address in a macvlan/`qnet` network may be unreachable from a bridge container through the NAS – step 3.2 shows them as 502/504; and the client address check 3.1 is a STOP criterion.

Write down the variant; the commands below show B's values where they differ (`EDGE=192.168.68.140`, ports 18443/18081), A uses `EDGE=<EDGE_LAN_IP>`, ports 443/80.

**2.1 Export NPM and convert (no effect on anything).**

```
docker exec "$NPM" tar -C /data -czf - nginx > /share/Container/npm-export-$(date +%Y%m%d).tgz
```

Only `/data/nginx` (the configuration files NPM generates, including hand-written entries). No keys, no database, no htpasswd hashes (`--users-file-dir` below reads them on the NAS). On a computer with the repository (Node 18 or newer), from the repo root:

```
scp krzymaz@192.168.68.140:/share/Container/npm-export-*.tgz . && mkdir -p npm-export && tar -xzf npm-export-*.tgz -C npm-export
node backend/ops/traefik/npm-to-traefik.mjs --in npm-export --out 20-npm-migrated.yml --report npm-report.md --checks npm-checks.sh \
  --tls <zone>=cf-wildcard --users-file-dir /certs/access --edge-ip <NAS LAN IP>
```

(Without Node on the laptop: `docker run --rm --network none -v "$PWD":/w -w /w node:24-alpine node npm-to-traefik.mjs …` next to the archive on the NAS.)

Certificates per host: `--tls-default npm` (default) keeps the very certificate NPM serves today (a copy, 1.3); `--tls <domain or host>=<mode>` per domain, the longest suffix wins: `le` (HTTP-01), `cf` (DNS-01 at Cloudflare), `cf-wildcard` (one `*.<domain>` certificate), `origin:<name>` (Cloudflare origin certificate – only for proxied hosts), `file:<name>`. **Recommended: `--tls <zone>=cf-wildcard`** for each zone on Cloudflare (issued by DNS-01 before the switch, 2.3); fallback `npm`. Access lists: **`--users-file-dir /certs/access`** – basic auth reads NPM's htpasswd file in the proxy (`usersFile`), the report lists the `docker cp` per list (1.3). GlucareHub entries (upstream `glucohost-staging-*`) are skipped automatically, with NPM's headers and locations listed for comparison; more with `--skip-host`. The output is a plain dynamic file for the proxy (no template guard: the home hosts do not depend on GlucareHub settings).

**2.2 Review the report (`npm-report.md`).** Every **TODO** must be resolved or consciously accepted before step 4 – the converter leaves out what it cannot translate 1:1 instead of guessing; such a host is NOT served until you fix it (in NPM and export again, or by hand in a separate file in `$PX/dynamic/`). Also read: Docker networks (1.7), certificates and access lists to copy (1.3), streams (1.7), the per-host table.

**2.3 Certificates – recommended: DNS-01 at Cloudflare for every zone (before the switch, no port 80 needed).** Cloudflare dashboard → My Profile → **API Tokens** → *Create Token* → template **Edit zone DNS** → Permissions: `Zone` · `DNS` · `Edit` **and** (*+ Add more*) `Zone` · `Zone` · `Read` (Traefik's DNS client looks the zone up first; without it issuing fails); Zone Resources: *Include* · *Specific zone* · each zone of the proxy (one token may list several) – nothing else (no *All zones*, no account permissions); TTL: none or a date you will renew. Save it once as a file on the NAS, readable only by you (`$PX/secrets/cloudflare.token`, 600) – never into `.env`, the repo, chat or mail. Step 1.3 copies it as root into `$PX/certs/`. Then `EDGE_CERT_RESOLVER=cf` (2.4) and `--tls <zone>=cf-wildcard` (2.1). The first start of the proxy asks Let's Encrypt (section 8); certificates exist before step 4. Traefik renews with the same token (about every 60 days), so it stays as long as the proxy uses `cf`; revoke it when that ends or if it leaks.

Fallback without a token – **origin certificates for GlucareHub:** Cloudflare → zone → SSL/TLS → Origin Server → Create certificate `glucarehub.com, *.glucarehub.com` (and the old panel zone); files `<name>.pem/.key` in `$PX/certs/`, `EDGE_TLS_CERT_NAMES=<names>`. Trusted only by Cloudflare: fine for GlucareHub (always proxied), not for DNS-only hosts.

**2.4 Values.** The proxy's `.env` (from `env.example`; no secrets): `EDGE_NET`, variant B: `EDGE_BIND`/ports, `EDGE_CERT_RESOLVER=cf`, `PLATFORM_DOMAIN=glucarehub.com`, `PLATFORM_EXTRA_HOSTS=glucohost.xyz-365.com`, `PLATFORM_NOINDEX=1` (staging: noindex as NPM sent it), `PLATFORM_INSTANCE_HOSTS=-gh.xyz-365.com,.glucarehub.com` (the instance host suffixes NPM sent to the instance Traefik). The stack's `.env.staging`: nothing new with the default `EDGE_NET` (10.213.66); a different one must be set in both files. `EDGE_NET.0/24` must not overlap any Docker network or route on the NAS (`docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'`; `ip route`); with another `EDGE_NET` also change the proxy's address in `traefik/traefik.behind-proxy.yml`.

**2.5 Cloudflare (read only now).** Section 10: note the SSL/TLS mode of every zone. Full or Full (strict): nothing to change. Flexible: STOP for that zone. GlucareHub records must be **proxied** (the proxy lets GlucareHub in from Cloudflare only).

**2.6 UniFi: zapisz obecne reguły i zarezerwuj adres proxy (bez zmian ruchu).** Sekcja 6, krok 6.1; wariant A: rezerwacja `<EDGE_LAN_IP>` dla MAC-a proxy.

**2.7 Backups (5 min):** the NPM export from 2.1, a screenshot of the NPM host list, the stack's `traefik/dynamic` and `.env.staging` (1.2). No database copy is needed.

**2.8 Who to tell:** the users of instances and of the other services – a short break of the panel/API and alarms (≈30–60 s, step 2.3: `api` and `orchestrator` restart as in every release), a few seconds for instances (their Traefik is recreated), a possible reconnect of live charts at the switch.

## 3. Step 1 – prepare the proxy directory (no change for users)

**1.1 Files.** From the release copy of the commit (`QNAP=… backend/deploy/release/00-wgraj-kopie.sh <ref>` creates `/share/Container/glucohost-test/release-<sha>/backend` with checksums verified):

```
R=/share/Container/glucohost-test/release-<sha>/backend
mkdir -p "$PX/dynamic" "$PX/certs" "$PX/tools"
cp "$R/deploy/edge-proxy/docker-compose.yml" "$R/deploy/edge-proxy/docker-compose.glucarehub.yml" "$R/deploy/edge-proxy/traefik.yml" "$R/deploy/edge-proxy/env.example" "$PX/"
cp "$R/deploy/edge-proxy/dynamic/00-edge.yml" "$R/deploy/edge-proxy/dynamic/cloudflare-ips.yml" "$R/deploy/edge-proxy/dynamic/10-glucarehub.yml" "$PX/dynamic/"
cp "$R/ops/traefik/update-cloudflare-ips.sh" "$R/ops/traefik/npm-to-traefik.mjs" "$PX/tools/"
cp "$R/deploy/staging/docker-compose.traefik-only.yml" "$R/deploy/staging/nginx.traefik-only.conf" "$ST/"
cp "$R/deploy/staging/traefik/traefik.behind-proxy.yml" "$ST/traefik/"
chmod 644 "$PX"/*.yml "$PX"/dynamic/*.yml "$ST/traefik/traefik.behind-proxy.yml"
```

**1.2 Backups.** `TS=$(date +%m%d-%H%M); cp -a "$ST/traefik/dynamic" "$ST/traefik/dynamic.bak-$TS"; cp "$ST/.env.staging" "$ST/.env.staging.bak-$TS"`

**1.3 Certificates, token and access lists – owned by root.** Traefik runs as root **without `CAP_DAC_OVERRIDE`** (`cap_drop: [ALL]`): a 600 file or 700 directory of your user is unreadable for it (tested on a volume owned by uid 1000: `permission denied`; owned by 0:0 with the same modes: readable).

```
sudo install -o 0 -g 0 -m 600 "$PX/secrets/cloudflare.token" "$PX/certs/cloudflare-dns-api-token"     # recommended (2.3)
mkdir -p "$PX/certs/access" && docker cp "$NPM":/data/access/<id> "$PX/certs/access/<id>"              # each access list of the report
sudo chown -R 0:0 "$PX/certs" && sudo find "$PX/certs" -type d -exec chmod 700 {} + && sudo find "$PX/certs" -type f -exec chmod 600 {} +
sudo ls -lnR "$PX/certs"     # uid 0 everywhere
```

Fallback files (origin certificates from 2.3, NPM copies from the report: `docker cp -L "$NPM":/etc/letsencrypt/live/npm-N/fullchain.pem "$PX/certs/npm-le-npm-N.pem"` and `privkey.pem` → `.key`) go there before the `chown`. Check the expiry of each copy (`openssl x509 -noout -enddate`); section 8 moves them to Let's Encrypt before that date.

**1.4 Fresh Cloudflare ranges** (optional; the repo copy is dated in its header): `sh "$PX/tools/update-cloudflare-ips.sh" --out "$PX/dynamic/cloudflare-ips.yml"` (no `curl` on the NAS: download `https://www.cloudflare.com/ips-v4` and `ips-v6` elsewhere and add `--from <dir>`; exit 1 = nothing changed).

**1.5 Migrated hosts:** `cp /path/to/20-npm-migrated.yml "$PX/dynamic/" && chmod 644 "$PX/dynamic/20-npm-migrated.yml"`. **644, never 600** in `dynamic/`: one unreadable file stops the whole file provider (tested: `Cannot start the provider *file.Provider … permission denied`). `ls -ln "$PX/dynamic"` – every file `-rw-r--r--`.

**1.6 `only-npm` of the instance Traefik: Cloudflare ranges + NPM + the proxy.** The instance Traefik serves only sources in its `only-npm`; `update-cloudflare-ips.sh` always writes the Cloudflare ranges into it (they never reach it directly – it has no published port) plus every `--extra`: today NPM, now also the proxy's `<EDGE_NET>.2/32` – no change for the running NPM path. NPM's address is the one in `00-only-npm.yml` today:

```
grep sourceRange "$ST/traefik/dynamic/00-only-npm.yml"
NPM_IP=172.29.32.4          # the address from the line above
sh "$PX/tools/update-cloudflare-ips.sh" --name only-npm --extra "$NPM_IP/32" --extra "10.213.66.2/32" --out "$ST/traefik/dynamic/00-only-npm.yml"
sleep 5; for c in glucohost-staging-traefik-1 proxy-edge-1; do docker logs --since 2m "$c" 2>&1 | grep -iE 'permission denied|Cannot start the provider' && echo "STOP: $c"; done
```

Check at once: an instance through NPM still answers (`curl -s -o /dev/null -w '%{http_code}\n' https://<sub>-gh.xyz-365.com/api/v1/status` → 200 or 401, not 403). If not: `cp "$ST/traefik/dynamic.bak-$TS/00-only-npm.yml" "$ST/traefik/dynamic/"` and stop. Never allow a Docker gateway (`.1`) there.

**1.7 `docker-compose.local.yml` of the proxy (yours, never in git).** Variant A: the LAN network with the proxy's address and reserved MAC; for every container name in the report's "Docker networks" its network; stream ports:

```yaml
name: proxy
networks:
  lan:
    name: <qnet network of NPM>        # e.g. qnet-static-eth0-xxxxxx (2.0)
    external: true
  # npm-apps: { name: <network of a migrated upstream container>, external: true }
services:
  edge:
    networks:
      lan:
        ipv4_address: <EDGE_LAN_IP>
        mac_address: <MAC reserved in UniFi>   # e.g. 02:42:…; Docker 25+/Compose 2.23+ (per-network MAC)
    # ports: ["<NAS LAN IP>:12222:2222"]       # streams from the report (variant B); entrypoints in traefik.yml
```

Variant B: only the networks of migrated containers (or an empty `services: {}`); `EDGE_BIND=<NAS LAN IP>` in `.env`. Services on the NAS itself: through its LAN address or `host.docker.internal` (in the base file).

**1.8 The proxy's `.env`:** `cp "$PX/env.example" "$PX/.env"`, values from 2.4 (`chmod 600` is fine – compose reads it, Traefik does not).

## 4. Step 2 – start the proxy, then connect the stack

**2.1 Start the proxy (no traffic reaches it yet).**

```
cd "$PX" && $DCP config --quiet && echo CONFIG_OK && $DCP up -d
sleep 20; docker inspect proxy-edge-1 --format '{{.State.Health.Status}}'          # healthy
docker logs proxy-edge-1 2>&1 | grep -E 'ERR|error|permission denied' || echo "proxy: no errors"
docker exec proxy-edge-1 ip route                                                   # variant A: the same layout as NPM (2.0) – STOP otherwise
docker logs proxy-edge-1 2>&1 | grep -iE 'acme|certificate' | tail                  # certificates for each zone (first issuance 1–2 min)
```

From a LAN computer (variant A): `curl -sk -o /dev/null -w '%{http_code}\n' https://<EDGE_LAN_IP>/` → 404 (no router for a bare address = the proxy listens). GlucareHub routes answer 502/504 until 2.3 (the API and the instance Traefik are not in `proxy-edge` yet) – expected.

**2.2 Dry run of the stack.**

```
$DC config --quiet && echo CONFIG_OK
$DC config | grep -E 'TRUST_PROXY|CLIENT_IP_HEADER'
$DC --dry-run up -d --no-deps api orchestrator traefik web 2>&1 | sed -E 's/time="[^"]*" //' | sort -u
```

**STOP** unless `TRUST_PROXY` is a comma-separated list of IP/CIDR entries only, e.g. `172.29.28.0/22,10.213.66.2/32` (`false,…` or `true,…` makes the API refuse to start): fix `TRUST_PROXY` in `.env.staging` to the `back` subnet and repeat. `CLIENT_IP_HEADER: cf-connecting-ip`, `CLIENT_IP_HEADER_FROM: 10.213.66.2/32`. Expected dry run: `api`, `orchestrator`, `traefik` and `web` recreated; nothing else (no `web`, `postgres`, `mongo`, `docker-guard`, `ns-*`, NPM, proxy). The `traefik` image is the stack's pinned v3.7.13 (`docker pull` it first if the NAS does not have it).

**2.3 Marker and connect.** The marker makes `release/01`, `05` and `09` use the stack overlay from now on (they print `compose: + docker-compose.traefik-only.yml`):

```
touch "$ST/traefik-only.enabled"
$DC up -d --no-deps api orchestrator traefik web
# nginx keeps the old api address after a recreate (known 502), as in release/05:
docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz || docker exec glucohost-staging-web-1 nginx -s reload
$DC --dry-run up -d --no-deps api orchestrator 2>&1 | grep Recreate || echo "no drift: release/05 will pass its check"
```

The orchestrator restarts as in every release: right after a care tick and not during an active `urgent_low`/`no_data` episode (docs/DEPLOY.md, P15 (ii)). Instances and the panel through NPM are back as soon as the instance Traefik and `web` are up (seconds).

**2.4 Checks.**

```
docker inspect glucohost-staging-api-1 --format '{{.State.Health.Status}} {{range $n, $c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}'   # proxy-edge=10.213.66.3
docker inspect glucohost-staging-traefik-1 --format '{{range $n, $c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}'                      # proxy-edge=10.213.66.4
docker inspect glucohost-staging-web-1 --format '{{range $n, $c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}'                          # proxy-edge=10.213.66.5 (+ front, back)
docker exec proxy-edge-1 wget -q -O - http://10.213.66.5/nginx-health                                      # ok
docker inspect glucohost-staging-orchestrator-1 --format '{{.State.Health.Status}}'
docker exec glucohost-staging-api-1 node -e "console.log(process.env.TRUST_PROXY, process.env.CLIENT_IP_HEADER, process.env.CLIENT_IP_HEADER_FROM)"
docker exec proxy-edge-1 wget -q -O - http://10.213.66.3:3000/healthz                                      # {"ok":true…}
docker logs --since 5m glucohost-staging-traefik-1 2>&1 | grep -E 'ERR|error|permission denied' || echo "instance Traefik: no errors"
```

Everything still goes through NPM.

## 5. Step 3 – test every host through the proxy BEFORE the router (STOP criteria)

**3.1 Source address from the LAN.** From a computer in the LAN (not the NAS): `curl -sk --resolve app.glucarehub.com:443:<EDGE_LAN_IP> https://app.glucarehub.com/ -o /dev/null -w '%{http_code}\n'` (variant B: `:18443:192.168.68.140` and `https://app.glucarehub.com:18443/`) → **403** (GlucareHub is Cloudflare-only). On the NAS: `docker logs --since 5m proxy-edge-1 2>&1 | grep '"DownstreamStatus":403' | tail -3` – `ClientAddr` must be the LAN computer's address. **STOP** if it is a Docker gateway (`172.x.x.1`, `10.x.x.1`): published ports hide the client and every allowlist would break. Never allow a gateway address in `cloudflare-only`, `only-npm` or an access list.

**3.2 Every migrated host, and the certificates.** From the same LAN computer, with the script generated in 2.1:

```
EDGE=<EDGE_LAN_IP> HTTPS_PORT=443 HTTP_PORT=80 sh npm-checks.sh          # variant A
EDGE=192.168.68.140 HTTPS_PORT=18443 HTTP_PORT=18081 sh npm-checks.sh     # variant B
```

It compares each host with **its expected answer** (the application 2xx/3xx, `401` for password access lists, `301` to `https://<host>` on :80 for forced-SSL hosts, the target for redirection hosts); anything else is `FAIL` – also 400, 403 and 500 – and must be fixed before step 4 (a missing network 1.7, a service only on the NAS loopback, or **an application that trusts only NPM as its proxy**: Home Assistant `http: trusted_proxies` – add the proxy's address, `<EDGE_LAN_IP>` in variant A, the NAS's in B, next to NPM's, restart the app). It also checks each **certificate without `-k`**; **STOP** before step 4 if any host shows `TRAEFIK DEFAULT CERT` or an untrusted chain. GlucareHub (not in the script):

```
for h in glucarehub.com app.glucarehub.com api.glucarehub.com glucohost.xyz-365.com <sub>-gh.xyz-365.com; do printf '%s: ' "$h"; openssl s_client -connect <EDGE_LAN_IP>:443 -servername "$h" </dev/null 2>/dev/null | openssl x509 -noout -issuer; done
```

→ `Let's Encrypt` (resolver `cf`) or `CloudFlare Origin`; `TRAEFIK DEFAULT CERT` = **STOP**. Websockets and logins: put the host names into the hosts file of the test computer pointing to the proxy and open them in a browser.

**3.3 GlucareHub through Cloudflare (optional canary).** UniFi: temporary forward external 8443 → `<EDGE_LAN_IP>:443` (B: `192.168.68.140:18443`); Cloudflare DNS: proxied record `edge-test`; `$PX/dynamic/15-canary.yml` (mode 644) with routers `Host(\`edge-test.glucarehub.com\`)` → services `platform-web` / `platform-api` (`PathPrefix(\`/v1/\`)`), middlewares `gh-protect` and `platform-noindex`, priorities 10/20; Cloudflare → Rules → Origin Rules: hostname `edge-test.glucarehub.com` → port 8443. Panel and login work; the API log shows your public address as `"ip"`. Afterwards delete the rule, the record, `15-canary.yml` and the 8443 forward.

**3.4 Source address and answer path from outside (always).** A temporary forward of a spare external port → `<EDGE_LAN_IP>:443` (B: `192.168.68.140:18443`); from a phone on mobile data open `https://<public IP>:<that port>/` → Traefik's "404 page not found" = answers find their way back (the default route, 2.0); no answer at all = **STOP**, use variant B. In the proxy log `ClientAddr` = the phone's public address (gateway address → STOP as 3.1). Remove the temporary forward.

## 6. Step 4 – przełączenie na routerze UniFi (krok po kroku, po polsku)

Cel: dwie istniejące reguły przekierowania portów (port 443 i port 80 z internetu), które dziś wskazują Nginx Proxy Managera, mają wskazywać proxy krawędzi (projekt `proxy`):
- **wariant A** (proxy ma własny adres w LAN-ie, 2.0): zmienia się tylko **adres docelowy** – z adresu NPM na `<EDGE_LAN_IP>`; porty 443 i 80 zostają;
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
3. Strumienie z raportu (jeśli są): Forward IP → `<EDGE_LAN_IP>`, port bez zmian (proxy słucha na nim na swoim adresie, entrypoint z raportu w jego `traefik.yml`).

Wariant B:
1. Edytuj regułę portu WAN **443**: zmień tylko **Forward Port** (port docelowy) na **18443** (wartość `EDGE_HTTPS_PORT`). Adres docelowy zostaje 192.168.68.140, protokół TCP, port WAN 443. Zapisz (Apply/Save).
2. Edytuj regułę portu WAN **80**: **Forward Port** → **18081** (`EDGE_HTTP_PORT`). Zapisz.
3. Strumienie z raportu (jeśli są): Forward Port → port z pliku `docker-compose.local.yml` proxy (np. 2222 → 12222).

W obu wariantach:
1. UniFi stosuje zmianę po kilku sekundach. Otwarte połączenia mogą jeszcze chwilę iść do NPM – odśwież strony.
2. Lokalny DNS: krok 6.5 (AdGuard).

**6.3 Sprawdzenie z zewnątrz (telefon na danych komórkowych, Wi-Fi wyłączone).**
1. Otwórz kolejno: `https://glucarehub.com/`, `https://app.glucarehub.com/` (zaloguj się), `https://glucohost.xyz-365.com/`, jedną instancję (Nightscout, wykres na żywo przez kilka minut) i **każdy host z raportu konwersji** (`https://<host>/`; hosty po HTTP: `http://<host>/`). Oczekiwane odpowiedzi jak w kroku 3.2.
2. Na QNAP-ie: `docker logs --since 10m proxy-edge-1 2>&1 | grep -c DownstreamStatus` rośnie (ruch idzie przez Traefika), a `docker logs --since 10m "$NPM" 2>&1 | tail` przestaje dostawać nowe żądania.
3. Adresy klientów w logu API: `docker logs --since 10m glucohost-staging-api-1 2>&1 | grep -o '"ip":"[^"]*"' | sort | uniq -c | sort -rn | head` – prawdziwe adresy (nie zakresy Cloudflare, nie `10.213.66.x`).
4. `curl -s https://api.glucarehub.com/healthz` → `{"ok":true…}`; testowe zdarzenie webhooka Stripe (jeśli płatności włączone) → 2xx.

**6.4 Cofnięcie (sekundy).** W tych samych regułach wpisz z powrotem zanotowane w 6.1 porty docelowe (Forward Port; wariant B) albo adres docelowy NPM (Forward IP; wariant A) i zapisz; jeśli zmieniałeś AdGuarda, przywróć też zanotowane w 6.5 odpowiedzi. Ruch wraca do NPM, który przez cały czas obserwacji działa. Zrób to, gdy cokolwiek z 6.3 nie działa i nie da się tego od razu wyjaśnić, gdy w logu krawędzi widać 403 dla adresów z zakresów Cloudflare albo gdy użytkownicy zgłaszają błędy. Na QNAP-ie nic nie trzeba zmieniać (proxy może dalej działać).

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

## 7. Rollback

**7.1 Traffic back to NPM:** section 6.4 (UniFi, seconds). Remove temporary forwards from step 3 if any are left. The proxy may keep running.

**7.2 Disconnect the stack as well (only if the API, the instance Traefik or `web` on `proxy-edge` is the problem):**

```
rm "$ST/traefik-only.enabled"
DC_OLD="docker compose -f $ST/docker-compose.yml -f $ST/docker-compose.test-mode.yml -f $ST/docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file $ST/.env.staging --profile real-deps"
$DC_OLD up -d --no-deps api orchestrator traefik web   # api, the instance Traefik and web back to their own networks and files
docker exec glucohost-staging-web-1 wget -q -O - http://127.0.0.1/healthz || docker exec glucohost-staging-web-1 nginx -s reload
$DC_OLD --dry-run up -d --no-deps api orchestrator 2>&1 | grep Recreate || echo "no drift: release/05 will pass its check"
```

`only-npm` with the proxy's extra address is harmless (restore `$ST/traefik/dynamic.bak-$TS/00-only-npm.yml` to be exact). The proxy project can stay or go: `cd "$PX" && $DCP down` (its volume `proxy-acme` stays; `docker compose … down -v` only by decision). Never delete `$ST/traefik/dynamic` itself.

## 8. Certificates: Let's Encrypt in Traefik

- **Where:** `/acme/acme.json` in the volume `proxy-acme` of the proxy project (survives restarts and recreation of the proxy). Traefik renews 30 days before expiry.
- **Resolvers:** `le` = HTTP-01 on :80 (needs the router's port 80 on the edge, i.e. after step 4; single names, no wildcards); `cf` = DNS-01 at Cloudflare (works before the switch, wildcards possible; token with `Zone · DNS · Edit` + `Zone · Zone · Read` for those zones only (2.3), copied as root into `$PX/certs/cloudflare-dns-api-token`, 600 (1.3) – only the proxy reads it, through `CF_DNS_API_TOKEN_FILE`). For GlucareHub: `EDGE_CERT_RESOLVER=cf` in the proxy's `.env` (recommended, 2.3) instead of origin files.
- **Moving a migrated host from its NPM copy:** run the converter again with `--tls <host or domain>=le` (or `cf`, `cf-wildcard`), copy the new `20-npm-migrated.yml` into `$PX/dynamic/` (mode 644; Traefik reloads it), check the proxy log (`acme` lines; errors name the domain) and `curl -sv https://<host>/ 2>&1 | grep -E 'issuer|expire'`. Hosts proxied by Cloudflare: prefer `cf` (DNS-01) – HTTP-01 through Cloudflare depends on its handling of `/.well-known/acme-challenge`. Do this well before the copies expire (dates from 1.3): **NPM no longer renews them once it is stopped.**
- **Let's Encrypt limits** (per registered domain and account): 50 certificates per domain per week, 300 new orders per account per 3 hours, 5 failed validations per host name per hour, 5 identical certificates per week. Many hosts at once: move them in batches of a few, check each batch before the next, and prefer one `cf-wildcard` certificate per domain where all hosts share it. First tests against the staging CA (`caServer: https://acme-staging-v02.api.letsencrypt.org/directory` under the resolver in the proxy's `traefik.yml`, `$DCP restart edge`; remove it and delete the staging entries from `acme.json` afterwards).
- **Transition copies:** the NPM certificates copied in 1.3 work unchanged until their expiry date; no copy is needed for hosts already on `le`/`cf`.

## 9. Step 5 – observation, then NPM off (the end of the migration)

- **Day 1–7:** watch the proxy log for 403 from Cloudflare ranges (outdated list → `update-cloudflare-ips.sh`), 404/502 per host (`grep '"DownstreamStatus":50'`), the API log for client addresses, complaints about the other services. NPM keeps running untouched (rollback 6.4).
- **Before stopping NPM, local name resolution:** nothing in the LAN may still point to NPM's address – AdGuard Home DNS rewrites (section 6.5; in variant B they still do until now), local DNS records in UniFi, `hosts` files on the computers in the LAN (`grep <NPM address> /etc/hosts`, Windows: `C:\Windows\System32\drivers\etc\hosts`). Change or remove them first, otherwise those devices lose the services when NPM stops.
- **Stop NPM (after a week without rollback):** on the NAS
  ```
  docker update --restart=no "$NPM"
  docker stop "$NPM"
  ```
  Nothing is deleted: its data (`/data`, letsencrypt) stays in its volumes. Undo: `docker update --restart=unless-stopped "$NPM" && docker start "$NPM"`, then the router back (6.4). Keep the stopped container and its volumes for a few weeks; remove them only by an explicit decision later.
- **Then:** `only-npm` of the instance Traefik without NPM's address – the Cloudflare ranges (always written by the script; they never reach it directly) and the proxy: `sh $PX/tools/update-cloudflare-ips.sh --name only-npm --extra "<EDGE_NET>.2/32" --out $ST/traefik/dynamic/00-only-npm.yml` (log check of 1.6); move NPM certificate copies to resolvers (section 8).
- **Cloudflare ranges** monthly (cron or by hand): `sh $PX/tools/update-cloudflare-ips.sh --out $PX/dynamic/cloudflare-ips.yml` (dynamic file: the proxy reloads it, no restart; nothing in its static file depends on the list). Keep the repo copy in sync.
- `WEB_NGINX_CONF=./nginx.traefik-only.conf` only if LAN access to the panel on port 8089 is no longer needed.

**End state – the migration is complete:** the router sends 443/80 to the proxy (project `proxy`); the proxy serves every host of the QNAP – the home applications (`20-npm-migrated.yml`) and GlucareHub (`10-glucarehub.yml`); inside the GLUKO stack run `web` and the stack's instance Traefik behind it; **NPM is stopped with its restart policy off** (`docker update --restart=no` + `docker stop`), its data untouched, undo as above. Removing the NPM container and its volumes is a separate, later decision.

## 10. Cloudflare: what to change and what not

- **SSL/TLS mode: do not change it.** Full and Full (strict) both work with the proxy (origin certificates for GlucareHub, the NPM copies / Let's Encrypt for the other hosts). Flexible would send plain HTTP to :80, where forced-HTTPS hosts and GlucareHub redirect → loop; if a zone is Flexible today, decide for that zone before step 4. Changing the mode of a whole zone affects every host in it – never as part of this switch.
- **DNS records: unchanged** (same public address; the router decides where 443/80 go). Proxied (orange) or DNS-only (grey) stays as it is; origin certificates only for proxied hosts.
- **Origin Rules: none needed** (the router sends 443 to the edge). Remove the canary rule of 3.3 if you created it.
- **Always Use HTTPS, HSTS, firewall rules of the zones: unchanged.** Optional later: Authenticated Origin Pulls (mTLS) for GlucareHub – not part of this runbook.

## 11. Dashboard (off by default)

Preferred: reach it only through SSH. Add to the proxy's `traefik.yml`: `api: { dashboard: true }` and an entrypoint `dashboard: { address: ":18082" }` (not 8080: QTS uses it); publish it only on the NAS loopback (`- "127.0.0.1:18082:18082"` in the proxy's `docker-compose.local.yml`); add a router file to `$PX/dynamic/`:

```yaml
http:
  routers:
    dashboard:
      rule: "PathPrefix(`/api`) || PathPrefix(`/dashboard`)"
      entryPoints: ["dashboard"]
      service: api@internal
      middlewares: ["dashboard-auth"]     # defined below: containers sharing a network with the proxy could reach :18082
```

then `ssh -L 18082:127.0.0.1:18082 krzymaz@192.168.68.140` and open `http://127.0.0.1:18082/dashboard/`. The entrypoint has no Cloudflare allowlist and is reachable from the Docker networks of the proxy – hence basic auth, and the port published only on 127.0.0.1.

Through Cloudflare instead (a host `traefik.<domain>` on the `web` entrypoint): `cloudflare-only` plus basic auth on the proxy, and **your own address checked at Cloudflare** – a WAF custom rule for that hostname (*Hostname equals `traefik.<domain>` and IP Source Address is not in `<your public IP>`* → Block) or Cloudflare Access. The proxy cannot check your address itself: it trusts no forwarded headers (design decisions), so behind Cloudflare it only sees Cloudflare's address:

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
        usersFile: /certs/dashboard.htpasswd     # htpasswd -nB admin > $PX/certs/dashboard.htpasswd; root-owned, chmod 600 (1.3)
```

Without the Cloudflare rule only the password protects it – do not publish it that way. Turn it off again by removing the router file and `dashboard: true`.

## 12. Moving the GlucareHub stack to another server

The proxy and every other host stay; only GlucareHub's part of the proxy goes away. Order:

1. **New server:** the same layout there – its own proxy project (`deploy/edge-proxy` with `docker-compose.glucarehub.yml` and `dynamic/10-glucarehub.yml`, section 13) and the stack with the overlay (`traefik-only.enabled`). Certificates for GlucareHub on the new proxy (DNS-01 works before any DNS change). Test it through a temporary record or `curl --resolve` (step 3 there).
2. **Cloudflare:** point the GlucareHub records (`<domain>`, `app`, `api`, instances, the old panel host) to the new server's public address. Wait for traffic to arrive there (the new proxy's log) and the old proxy's GlucareHub routers to fall silent.
3. **This server, the proxy:** drop GlucareHub from it:
   ```
   rm "$PX/dynamic/10-glucarehub.yml"                       # the GlucareHub routers disappear at once (file provider)
   DCP="docker compose -f $PX/docker-compose.yml -f $PX/docker-compose.local.yml"      # without docker-compose.glucarehub.yml from now on
   cd "$PX" && $DCP up -d                                   # recreates `edge` without the GlucareHub variables
   docker exec proxy-edge-1 ip route                        # unchanged: default via <EDGE_NET>.1 (proxy-edge), <qnet subnet> … src <EDGE_LAN_IP>
   ```
   Remove `PLATFORM_*` and `GH_*` from `$PX/.env` (unused now). `cloudflare-ips.yml` stays if a migrated host uses `cloudflare-only`; the home hosts (`20-npm-migrated.yml`) and `00-edge.yml` stay untouched. The certificates of GlucareHub in `proxy-acme` expire unused.
4. **This server, the stack:** stopped there by its own procedure (data moved, backups); `rm "$ST/traefik-only.enabled"` before its compose files go. The network `proxy-edge` stays with the proxy (empty apart from it); the stack's going changes nothing for the proxy, which never depended on it. **Re-test after the move:** the proxy's route (above) and, from mobile data, a home host (`https://<home host>/`) – both as before.

AdGuard: remove local rewrites of GlucareHub names, if any are left (6.5). Nothing on the router changes (the home hosts keep using this proxy).

**What stays on the QNAP after GLUKO moves:** the proxy project in `$PX` – Traefik with `traefik.yml`, `dynamic/00-edge.yml`, `dynamic/cloudflare-ips.yml`, `dynamic/20-npm-migrated.yml`, `docker-compose.yml` + `docker-compose.local.yml`, `.env` (without `PLATFORM_*`/`GH_*`), `certs/`, the volume `proxy-acme` and the (now empty) network `proxy-edge`; the router rules 443/80 to the proxy; the home applications behind it. Gone: `docker-compose.glucarehub.yml`, `dynamic/10-glucarehub.yml`, every GlucareHub router and its backends (`web`, `api`, the instance Traefik moved with the stack). NPM stays stopped (section 9) until it is removed by decision.

## 13. Same layout on a VPS

The proxy as its own project there too (`deploy/edge-proxy`), the stack joins its network:

```
# proxy .env (directory of the proxy)
EDGE_BIND=0.0.0.0
EDGE_HTTPS_PORT=443
EDGE_HTTP_PORT=80
EDGE_CERT_RESOLVER=cf                   # or EDGE_TLS_CERT_NAMES=<origin certificate files>
PLATFORM_DOMAIN=glucarehub.com
PLATFORM_INSTANCE_HOSTS=.glucarehub.com
# stack .env.staging / .env.testmode
WEB_NGINX_CONF=./nginx.traefik-only.conf
STAGING_BIND=127.0.0.1                  # the `web` port only for local checks
TRUST_PROXY=<subnet of glucohost-staging-back>   # docker network inspect glucohost-staging-back --format '{{(index .IPAM.Config 0).Subnet}}'
TRAEFIK_MODE=file
TRAEFIK_ENTRYPOINT=web
TRAEFIK_TLS=false
TRAEFIK_ROUTER_MIDDLEWARES=only-npm@file
```

Proxy files as in 1.1 (no `20-npm-migrated.yml` unless other hosts live there), `docker-compose.local.yml` not needed; start it first (it creates `proxy-edge`), then the stack with `docker-compose.traefik-only.yml` (`traefik-only.enabled` only if the QNAP release scripts are reused). `only-npm` of the instance Traefik = the Cloudflare ranges (written by the script, never reaching it directly) + the proxy: `update-cloudflare-ips.sh --name only-npm --extra "<EDGE_NET>.2/32" --out <stack>/traefik/dynamic/00-only-npm.yml`. Open 80/443 in the provider's firewall (Docker-published ports bypass `ufw`) and repeat checks 3.1/3.4.

## 14. Smoke test (local Docker, no QNAP)

```
cd backend && npm ci && npm run build && cd ..
backend/ops/traefik/smoke.sh          # ≈3 min; prints PASS/FAIL per check; exit 0 = green
```

Two compose projects as on the server: the proxy from the real `deploy/edge-proxy` files (plus a test overlay: client networks, no published ports, a home-service stand-in) with hosts converted by `npm-to-traefik.mjs` from a fictional NPM export, and stand-ins of the stack (a stand-in API with the backend's client-address code, nginx without `/v1`, the instance Traefik with `traefik.behind-proxy.yml`, `only-npm` and files written by the orchestrator's `FileRouteWriter`, two instances). Every network of the test is `internal` (no gateway): nothing reaches the LAN or the internet. Clients are containers inside a real Cloudflare range (173.245.48.0/24) and outside it (198.51.100.0/24). It cannot prove how the QNAP publishes ports or what the router does – that is steps 3 and 6.

## 15. Known limits and differences from NPM

- Not translated (listed per host in the report): NPM "block exploits" and asset caching (no Traefik equivalent without plugins), advanced config and other nginx directives (TODO), `deny <address>` rules (TODO, host left out), redirect codes other than 301/302/307/308 (TODO), regex/exact custom locations with an upstream path (TODO).
- NPM access lists with "satisfy any" (password OR address) become password AND address in Traefik (stricter; TODO in the report).
- `proxy_set_header Authorization ""` (NPM without "Pass Auth to Host") = the header is removed for the upstream (`removeHeader` of basic auth, or a header removal on locations with `auth_basic off`); any other fixed `Authorization` value is a TODO and is never printed.
- GlucareHub on the proxy is Cloudflare-only on every host (`gh-protect`/`gh-instance`); NPM required Cloudflare only for `<sub>-gh` instances. Hosts of the zone that are DNS-only (grey cloud) would get 403 – check in Cloudflare DNS before step 4. `/v1/…` and `api.<domain>` go straight to the API (NPM sent them through nginx `web`).
- Upstreams behind Cloudflare get only the Cloudflare edge in `X-Forwarded-For` (NPM appended it to the client chain Cloudflare sent); `X-Real-Ip` is the TCP peer as in NPM.
- No limit for reading a request (`readTimeout: 0s`, design decisions): slow clients keep connections longer than with nginx (60 s of silence).
- `cloudflare-only` trusts every Cloudflare customer's traffic (Workers share Cloudflare addresses; their `CF-Connecting-IP` is the Worker's, not forgeable). IPv6 clients of the API are limited per /64 prefix (the rate-limit key takes the network, not the full address).
- `cloudflare-ips.yml` must follow Cloudflare's list (monthly, section 9); an outdated list blocks only new Cloudflare addresses (403), it never opens anything.
- The QNAP-specific checks (port publishing, routes, router, Cloudflare) are manual (steps 3 and 6).
- The instance Traefik behind the proxy trusts the proxy's X-Forwarded-*: instances get `X-Forwarded-Proto: https` and `X-Forwarded-For` = Cloudflare edge, proxy (NPM sent the real client there from `CF-Connecting-IP`).
