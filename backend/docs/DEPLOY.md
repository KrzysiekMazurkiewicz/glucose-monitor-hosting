# Notatka wdrożeniowa backendu – decyzje wymagane przed produkcją

## 1. Sesja (cookie httpOnly + CSRF) i CORS – DECYZJA PODJĘTA (wdrożona w kodzie)

- Sesja w cookie **`gh_session`**: `HttpOnly; SameSite=Lax; Path=/; Max-Age` = czas życia tokenu (klient 12 h / admin 2 h); `Secure` wg `COOKIE_SECURE` (domyślnie `true` tylko gdy `NODE_ENV=production`; `COOKIE_SECURE=false` jest dla stagingu po HTTP – **nie używać na publicznym HTTPS**, bo przeglądarka wysyłałaby cookie sesji także po `http://`; nierozpoznana wartość = błąd startu). W trybie cookie (`SESSION_BEARER_ENABLED=false`) token nie jest zwracany w treści odpowiedzi (`session: {tokenType:'cookie', expiresAt}`).
- CSRF – wzorzec double-submit: `GET /v1/auth/csrf` zwraca `{csrfToken}` i ustawia cookie **`gh_csrf`** (czytelne dla JS, `SameSite=Lax`, `Secure` w produkcji). Każde `POST/PUT/PATCH/DELETE` uwierzytelnione cookie musi mieć nagłówek **`X-CSRF-Token`** równy cookie `gh_csrf` (porównanie stałoczasowe); inaczej 403 `csrf_invalid`. Wyjątki: żądania z `Authorization: Bearer`, webhooki Stripe (podpis) i endpointy publiczne bez sesji.
- Brak/wygasła/unieważniona sesja w cookie ⇒ 401 `invalid_token`. Wylogowanie (`POST /v1/auth/logout`) czyści oba cookie i podnosi `token_version` (wszystkie urządzenia).
- **Bearer – okres przejściowy**: `SESSION_BEARER_ENABLED=true` (domyślnie) zostawia działające `Authorization: Bearer` i token w treści odpowiedzi logowania. Po przejściu frontu na cookie ustaw `false` (wtedy nagłówek `Authorization` jest ignorowany).
- CORS: `origin` = `CORS_ORIGIN`, `credentials: true`, metody `GET, POST, PUT, PATCH, DELETE, OPTIONS`, nagłówki `content-type, authorization, idempotency-key, x-csrf-token`. **`CORS_ORIGIN` musi być konkretnym originem** (np. `https://app.example.com`, bez końcowego `/`, bez ścieżki); `*`, pusty lub ze ścieżką ⇒ proces odmawia startu. Lista z przecinkami dozwolona, każdy element to pełny origin. Domyślna wartość w kodzie (`http://localhost:5173`) jest developerska – na produkcji ją zmień.
- Front: `fetch(..., { credentials: 'include' })`, przed pierwszą mutacją `GET /v1/auth/csrf`, potem nagłówek `X-CSRF-Token` na każdej mutacji (ponowne pobranie po 403 `csrf_invalid` / po logowaniu).
- **Ograniczenie `SameSite=Lax`:** cookie jest dołączane tylko, gdy front i API są *same-site* (wspólna domena rejestrowalna, np. `app.example.com` i `api.example.com`, albo proxy `/v1/` pod jednym originem). Front na zupełnie innej domenie niż API nie dostanie cookie – wtedy potrzebna jest zmiana na `SameSite=None; Secure` (nie wdrożona).
- Front (`app/`) nie był zmieniany w tym zadaniu; dopóki nie przejdzie na cookie, używa Bearera.

## 1a. Staging w sieci domowej
Pakiet `deploy/staging/` (nginx + backend na fake'ach, HTTP, `NODE_ENV=production`, `COOKIE_SECURE=false`, `ALLOW_FAKES_IN_PRODUCTION=true`): `deploy/staging/README-STAGING.md`. `ALLOW_FAKES_IN_PRODUCTION` odblokowuje tryb fake przy `NODE_ENV=production` wyłącznie z własnym `STRIPE_WEBHOOK_SECRET` – nigdy na produkcji.

## 2. Inne wymagania wdrożeniowe (skrót)
- `NODE_ENV=production` wyłącza tryb fake (`--fakes`/`DEV_FAKES`) – proces odmawia startu.
- `APP_URL` = origin frontu (linki w mailach i powroty ze Stripe); front wymaga fallbacku SPA (`/payment/return`, `/auth/verify`) – patrz `app/DEPLOY.md`.
- Stripe/Redis/Mongo/Docker/S3: zmienne w `.env.example`; nic z tego nie było uruchamiane na prawdziwych usługach (README → „Czego nie zweryfikowano”).


## Proxy, limit żądań i logi (po raporcie QA v3)
- **`TRUST_PROXY`** (domyślnie `false`): komu API wierzy w `X-Forwarded-For`. Limit żądań liczy się per `req.ip`; wcześniej było na sztywno `trustProxy:true`, więc klient wysyłający losowy `X-Forwarded-For` omijał limit logowań. Wartości: `false` | `true` (niebezpieczne) | lista IP/CIDR po przecinku (podsieć sieci, w której stoi proxy); zła wartość zatrzymuje start. **Liczba skoków (np. `1`) nie działa** – Fastify 5.12.5 traktuje liczbę fail-closed (nie ufa nikomu: `req.ip` = adres proxy, wspólny licznik limitu), więc backend odrzuca ją przy starcie. Za Traefikiem/nginx (nadpisują nagłówek) podaj podsieć sieci proxy (`docker network inspect …`); `docker-compose.yml` i staging mają przykładowe domyślne CIDR-y, które trzeba dopasować do swojej sieci. Przy braku proxy zostaw `false`. Uwaga: z `false` za proxy wszyscy klienci mają wspólny licznik (IP proxy).
- **Logi** (`LOG_LEVEL`, domyślnie `info`): JSON (pino) na stdout; access-log (`method`, `path` bez query, `status`, `responseTimeMs`, `requestId`, `ip`), błędy 500 (`unhandled error` z `requestId`; to samo id jest w nagłówku `X-Request-Id`). Redakcja: `Authorization`, `Cookie`, `Set-Cookie`, `X-CSRF-Token`, hasła, `API_SECRET`, tokeny, dane karty, e-maile oraz wzorce (Bearer, JWT, klucze Stripe, numery kart) w tekstach błędów. Ciała żądań nie są logowane. Dev-mailer (`DEV_FAKES`, także staging) zapisuje wiadomości z magic-linkiem do logu własnym mechanizmem (`ctx.log`) – to tryb fake, nie produkcja.
- **`webhook_events.payload`** przechowuje tylko zredukowane zdarzenie (whitelista pól, patrz `docs/WEBHOOKS.md`).
