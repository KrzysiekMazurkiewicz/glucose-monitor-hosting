# Umami – statystyki odwiedzin (osobny kontener obok aplikacji, za Twoim Traefikiem)

Bez cookies, bez bannera, dane zostają na serwerze. Własny Postgres, osobny od bazy aplikacji. Do Umami trafia tylko ścieżka strony (bez query i hasha, więc bez tokenów magic linku i `session_id` Stripe) oraz kilka nazwanych zdarzeń.

## Jak to jest połączone

```
przeglądarka ─► Traefik `proxy` ─ Host aplikacji + /gh-stats.js (GET) lub /gh-stats/collect (POST) ─► umami 10.213.66.6:3000 ─► umami-db
                      └──────── reszta (SPA, /v1, instancje) jak dotąd: web .5, api .3, Traefik instancji .4
panel Umami: http://<UMAMI_BIND>:3015 (tylko LAN, nie przez Traefika)
```

- Trasa: `backend/deploy/edge-proxy/dynamic/40-umami.yml` (priorytet 25, nad `platform-web` 10; middleware `gh-protect` z `10-glucarehub.yml`: tylko Cloudflare, HSTS, higiena nagłówków). Hosty te same co panelu (`PLATFORM_DOMAIN`, `app.`, `PLATFORM_EXTRA_HOSTS`).
- Ten sam origin co aplikacja, więc CSP zostaje bez zmian, a nginx `web` nie jest zaangażowany.
- Umami dołącza do sieci `proxy-edge` pod stałym adresem `10.213.66.6` (`UMAMI_EDGE_IP`). Adres jest w pliku trasy; zmienisz go razem z `UMAMI_URL` w środowisku `edge`.
- Gdy Umami nie działa: te dwa adresy dają 502, aplikacja działa normalnie (skrypt się nie ładuje, front ignoruje błąd).

## Uruchomienie (QNAP)

1. `proxy` działa (tworzy sieć `proxy-edge`).
2. `/share/Container/glucohost-umami/`: `./init-env.sh 192.168.68.140 3015`, potem `docker compose --env-file .env.umami up -d`.
3. Plik trasy do `/share/Container/proxy/dynamic/40-umami.yml` (Traefik wczytuje sam). Sprawdź w pulpicie Traefika, że router `umami-collect@file` jest `enabled`.
4. Panel `http://<UMAMI_BIND>:3015`: logowanie `admin` / `umami`, **od razu zmień hasło**. Settings → Websites → Add website → skopiuj **Website ID**.
5. Zbuduj front z `VITE_UMAMI_WEBSITE_ID=<id>` i wgraj (`07-front.sh cutover`). Bez tej zmiennej front nic nie wysyła.
6. Test: `curl -s -o /dev/null -w '%{http_code}\n' https://app.<domena>/gh-stats.js` → 200 (z Cloudflare), a `curl -X POST …/gh-stats/collect` bez ciała → 4xx od Umami (nie 404 z `web`).

## Co jest mierzone

- Odsłony stron (`/`, `/order/1…4`, `/payment/return`, `/dashboard`…). Pomijane: `/admin*`, `/auth/*`.
- `cta_click` z `place` = `hero` albo `bottom` (przyciski „Zacznij” na stronie głównej).
- Przeglądarki z Do Not Track nie są mierzone.

## Backup i aktualizacja

- Backup: `docker exec glucohost-umami-umami-db-1 pg_dump -U umami umami | gzip > umami-$(date +%F).sql.gz`.
- Aktualizacja: `docker compose --env-file .env.umami pull && docker compose --env-file .env.umami up -d` (Umami sam migruje bazę). Po pierwszym pobraniu przypnij digest obrazu w `docker-compose.yml`.
- Panel z internetu: osobna trasa w Traefiku (HTTPS, mocne hasło, najlepiej za Cloudflare Access jak `pulpit`). Nie jest zrobiona.
