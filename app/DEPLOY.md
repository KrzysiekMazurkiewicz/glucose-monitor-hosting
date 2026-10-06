# Wdrożenie frontu (SPA) – fallback tras, nginx, Traefik

Front to statyczny build (`dist/`) z **routingiem ścieżkowym** (bez `#`). Serwer WWW musi oddawać `index.html` dla **każdej** ścieżki, która nie jest plikiem, bo
adresy wchodzą „z zewnątrz” (powrót ze Stripe, link z maila, odświeżenie strony):

| Ścieżka | Skąd |
|---|---|
| `/payment/return?ctx=order\|renewal&session_id=…` | sukces Stripe Checkout |
| `/payment/return?ctx=order\|renewal&canceled=1` | anulowanie na stronie Stripe |
| `/auth/verify?token=…` (oraz `/#/auth/verify?token=…` – link z maila backendu, hash nie trafia do serwera; front sam go przepisuje) | magic link |
| `/admin`, `/admin/login`, `/dashboard`, `/login`, `/order/1…4`, `/provision/:id` | zwykła nawigacja i odświeżenie |

Bez fallbacku pierwsze wejście na `/payment/return` lub `/auth/verify` daje 404 zamiast aplikacji – to najczęstsza przyczyna „płatność przeszła, ale strona nie działa”.
Pliki z `assets/` mają hashe w nazwach: cache `immutable`; `index.html` – `no-cache`. Brakujący plik z rozszerzeniem (np. `/assets/stary.js`) powinien dać 404, a nie `index.html`.

## 1. Build

```bash
VITE_API_MODE=http VITE_API_BASE_URL=https://api.glucarehub.com npm run build   # → dist/
```
`VITE_API_BASE_URL` to **origin** backendu bez `/v1` (adapter dokleja `/v1`). Puste = ten sam origin (wtedy proxy `/v1/` – przykład niżej). Zmienne `VITE_*` są wkompilowane w build.
`/mock/checkout/*` istnieje tylko w trybie mock – w buildzie `http` nie ma tej trasy.
**`vite build` bez `VITE_API_MODE=http` kończy się błędem** (`src/lib/buildGuard.ts`): domyślny tryb to mock API w pamięci przeglądarki (udawane logowanie i płatności), a działający build tego nie zdradza. Świadomy build demonstracyjny: `VITE_ALLOW_MOCK_BUILD=true` (tak robi `.env.e2e` dla Playwrighta).

Po wdrożeniu stare pliki `assets/*-<hash>.js` znikają. Karta otwarta przed wdrożeniem przy przejściu na kolejną stronę dostaje 404 na chunk: front raz sam przeładuje stronę (znacznik w `sessionStorage`, bez pętli), a jeśli plik dalej nie istnieje, pokaże ekran „nowa wersja” z przyciskiem odświeżenia. Dlatego `index.html` musi mieć `no-cache`.

## 2. Zmienne po stronie backendu (muszą zgadzać się z adresem frontu)

| Zmienna | Wartość | Po co |
|---|---|---|
| `APP_URL` | `https://app.example.com` (bez końcowego `/`) | baza dla linków w mailach i redirectów płatności |
| `CORS_ORIGIN` | `https://app.example.com` (dokładny origin; przy proxy tego samego originu CORS nie jest potrzebny) | backend zezwala tylko na nagłówki `content-type, authorization, idempotency-key`, bez `credentials` |
| `CHECKOUT_SUCCESS_URL_TEMPLATE` | domyślnie `${APP_URL}/payment/return?ctx={ctx}&session_id={CHECKOUT_SESSION_ID}` | **nie zmieniać**, front tego oczekuje (nie zmieniaj też nazw parametrów) |
| `CHECKOUT_CANCEL_URL_TEMPLATE` | domyślnie `${APP_URL}/payment/return?ctx={ctx}&canceled=1` | ekran anulowania działa tylko z `canceled=1` |
| `MAGIC_LINK_URL_TEMPLATE` | domyślnie `${APP_URL}/#/auth/verify?token={token}` | zostaw hashowy – token w fragmencie nie trafia do logów serwera WWW |
| `PAYPAL_ENABLED` | `false`/`true` | PayPal w UI pojawia się tylko gdy backend go zgłasza w `GET /v1/billing/capabilities` |

Sesja: httpOnly cookie `gh_session` + CSRF (`gh_csrf` → nagłówek `X-CSRF-Token`), front nie trzyma tokenu (`src/api/CONTRACT.md` §0). Wymagania: front i API **same-site** (np. `app.domena.pl` + `api.domena.pl`) oraz `CORS_ORIGIN` na backendzie = dokładny origin frontu (CORS z `credentials`). `VITE_AUTH_MODE` już nie istnieje.

## 3. nginx

Wariant A – front i API pod tym samym hostem (proxy `/v1/`, **bez CORS**; build z pustym `VITE_API_BASE_URL`):

```nginx
server {
  listen 443 ssl http2;
  server_name app.example.com;
  # ssl_certificate ...; ssl_certificate_key ...;

  root /var/www/glucohost/dist;
  index index.html;

  # API (backend Fastify na :3000). Ustaw APP_URL=https://app.example.com
  location /v1/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Authorization $http_authorization;
  }

  # Hashowane zasoby: cache na rok. Brakujący plik = 404 (NIE index.html).
  location /assets/ {
    try_files $uri =404;
    add_header Cache-Control "public, max-age=31536000, immutable";
  }

  # index.html zawsze świeży (inaczej po wdrożeniu użytkownik dostanie stare nazwy plików z hashami)
  location = /index.html {
    add_header Cache-Control "no-cache";
  }

  # Fallback SPA: /payment/return, /auth/verify, /admin/login, /order/3 … → index.html
  location / {
    try_files $uri $uri/ /index.html;
    add_header Cache-Control "no-cache";
  }
}
```

Wariant B – API na innym hoście (`api.glucarehub.com`): usuń `location /v1/`, zbuduj front z `VITE_API_BASE_URL=https://api.glucarehub.com` i ustaw na backendzie `CORS_ORIGIN` na dokładny origin frontu.
Minimalny fallback (bez cache) to jedna linia: `location / { try_files $uri /index.html; }`.

## 4. Traefik

Traefik sam nie robi `try_files` – jest routerem. Standardowy układ: **kontener nginx serwuje `dist/` z fallbackiem SPA** (konfiguracja jak wyżej, sam blok `location /` + `/assets/`), a Traefik kieruje do niego ruch i terminuje TLS. API idzie osobnym routerem po ścieżce `/v1` (ten sam host → bez CORS).

`docker-compose.yml`:

```yaml
services:
  web:
    image: nginx:1.27-alpine
    volumes:
      - ./dist:/usr/share/nginx/html:ro
      - ./deploy/spa.conf:/etc/nginx/conf.d/default.conf:ro   # server { root /usr/share/nginx/html; location /assets/ {...} location / { try_files $uri $uri/ /index.html; } }
    labels:
      - traefik.enable=true
      - traefik.http.routers.glucohost-web.rule=Host(`app.example.com`)
      - traefik.http.routers.glucohost-web.entrypoints=websecure
      - traefik.http.routers.glucohost-web.tls.certresolver=letsencrypt
      - traefik.http.routers.glucohost-web.priority=1
      - traefik.http.services.glucohost-web.loadbalancer.server.port=80

  api:
    image: glucohost-backend:latest      # własny obraz backendu
    environment:
      APP_URL: https://app.example.com
      CORS_ORIGIN: https://app.example.com
    labels:
      - traefik.enable=true
      - traefik.http.routers.glucohost-api.rule=Host(`app.example.com`) && PathPrefix(`/v1`)
      - traefik.http.routers.glucohost-api.entrypoints=websecure
      - traefik.http.routers.glucohost-api.tls.certresolver=letsencrypt
      - traefik.http.routers.glucohost-api.priority=10     # wyższy niż router frontu
      - traefik.http.services.glucohost-api.loadbalancer.server.port=3000
```

`deploy/spa.conf` (kontener `web`):

```nginx
server {
  listen 80;
  root /usr/share/nginx/html;
  index index.html;
  location /assets/ { try_files $uri =404; add_header Cache-Control "public, max-age=31536000, immutable"; }
  location = /index.html { add_header Cache-Control "no-cache"; }
  location / { try_files $uri $uri/ /index.html; add_header Cache-Control "no-cache"; }
}
```

Build dla tego układu: `VITE_API_BASE_URL=` (puste, ten sam origin). Jeśli wolisz API pod `api.glucarehub.com`, dodaj drugi router z `Host(...)` i zbuduj front z pełnym originem + `CORS_ORIGIN`.

**Serwer GlucareHub (QNAP, docelowo VPS) – Traefik jako jedyne proxy:** ten sam układ, ale Traefik bez providera docker (tylko pliki), jako osobny projekt proxy serwera `backend/deploy/edge-proxy` (routery GlucareHub w `dynamic/10-glucarehub.yml`: `<domena>` i `app.<domena>` → `web`, ścieżki `/v1/` tych hostów i `api.<domena>` → `api:3000`; stos dołącza nakładką `backend/deploy/staging/docker-compose.traefik-only.yml`), nginx `web` bez `/v1` w `backend/deploy/staging/nginx.traefik-only.conf` (te same nagłówki bezpieczeństwa i fallback SPA co `nginx.conf`). Front budowany jak dziś (`build-front.sh`, pusty `VITE_API_BASE_URL`), więc nic się w nim nie zmienia. Przełączenie z Nginx Proxy Managera (razem ze wszystkimi innymi hostami NPM, konwerter `backend/ops/traefik/npm-to-traefik.mjs`) i cofnięcie: `backend/deploy/TRAEFIK-ONLY-QNAP.md`. Do czasu przełączenia produkcja na QNAP-ie nadal idzie przez NPM i `nginx.conf` z `/v1`.

## 5. Sprawdzenie po wdrożeniu (curl)

```bash
for p in / /payment/return?ctx=order\&canceled=1 /auth/verify?token=x /admin/login /order/3; do
  curl -s -o /dev/null -w "%{http_code} $p\n" https://app.example.com$p     # wszystkie 200 (index.html)
done
curl -s -o /dev/null -w "%{http_code} (404 oczekiwane)\n" https://app.example.com/assets/nie-ma.js
curl -s https://app.example.com/v1/billing/capabilities   # {"methods":[…],"blikMode":…,"reminderDays":[…]}
```
Dla originu innego niż API dodatkowo: `curl -si -X OPTIONS https://api.glucarehub.com/v1/checkout -H 'Origin: https://app.glucarehub.com' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type,authorization,idempotency-key'` → 204 z `access-control-allow-origin: https://app.glucarehub.com`.
Lokalnie to samo robi serwer smoke'a (`/workspace/smoke/serve.mjs`): fallback SPA + CORS, patrz `/workspace/smoke/SMOKE.md`.
