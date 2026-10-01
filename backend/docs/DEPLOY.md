# Notatka wdrożeniowa backendu – decyzje wymagane przed produkcją

## 1. CORS / sesja / CSRF – DECYZJA WŁAŚCICIELA (nie zmieniano)
Stan faktyczny kodu (`src/api/app.ts`, bez zmian):
- Sesja = `Authorization: Bearer <JWT>` (token w treści odpowiedzi logowania; brak cookie, brak `Set-Cookie`).
- CORS: `origin` = `CORS_ORIGIN` (lista rozdzielona przecinkami), metody `GET, POST, DELETE, OPTIONS`, nagłówki `content-type, authorization, idempotency-key`, **bez `credentials`**.
- Brak ochrony CSRF (przy Bearer niepotrzebna; przy cookie – konieczna).

**Przed wdrożeniem produkcyjnym właściciel musi zdecydować:**
1. Bearer (token w `sessionStorage` frontu – obecny stan) czy httpOnly cookie. Cookie oznacza: `Set-Cookie` z backendu (`HttpOnly; Secure; SameSite`), `credentials: true` w CORS, ochronę CSRF (token lub `SameSite=Strict` + sprawdzanie `Origin`), zmianę frontu na `credentials: 'include'`.
2. Do czasu decyzji nie wdrażać produkcyjnie z założeniem, że któryś wariant jest „gotowy”: obecny backend realizuje tylko Bearer.

**`CORS_ORIGIN` musi być konkretnym originem** (np. `https://app.example.com`, bez końcowego `/`, bez ścieżki) – nie `*` ani pusty. Gdy front i API są pod jednym originem (proxy `/v1/`), CORS nie jest potrzebny. Domyślna wartość w kodzie (`http://localhost:5173`) jest wyłącznie developerska: na produkcji ją zmień. Lista z przecinkami dozwolona, ale każdy element to pełny origin.

## 2. Inne wymagania wdrożeniowe (skrót)
- `NODE_ENV=production` wyłącza tryb fake (`--fakes`/`DEV_FAKES`) – proces odmawia startu.
- `APP_URL` = origin frontu (linki w mailach i powroty ze Stripe); front wymaga fallbacku SPA (`/payment/return`, `/auth/verify`) – patrz `app/DEPLOY.md`.
- Stripe/Redis/Mongo/Docker/S3: zmienne w `.env.example`; nic z tego nie było uruchamiane na prawdziwych usługach (README → „Czego nie zweryfikowano”).

## Proxy i limit żądań
- **`TRUST_PROXY`** (domyślnie `false`): komu API wierzy w `X-Forwarded-For`. Limit żądań liczy się per `req.ip`; wcześniej było na sztywno `trustProxy:true`, więc klient wysyłający losowy `X-Forwarded-For` omijał limit logowań. Wartości: `false` | `true` (niebezpieczne) | lista IP/CIDR po przecinku (podsieć sieci, w której stoi proxy); zła wartość zatrzymuje start. **Liczba skoków (np. `1`) nie działa** – Fastify 5.12.5 traktuje liczbę fail-closed (nie ufa nikomu: `req.ip` = adres proxy, wspólny licznik limitu), więc backend odrzuca ją przy starcie. Za Traefikiem/nginx (nadpisują nagłówek) podaj podsieć sieci proxy (`docker network inspect …`); `docker-compose.yml` i staging mają przykładowe domyślne CIDR-y, które trzeba dopasować do swojej sieci. Przy braku proxy zostaw `false`. Uwaga: z `false` za proxy wszyscy klienci mają wspólny licznik (IP proxy).
