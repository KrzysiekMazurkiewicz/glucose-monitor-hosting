# Domena GlucareHub

Decyzja właściciela z 4.10.2026: marka to GlucareHub, domena `glucarehub.com` jest kupiona. Ten plik opisuje docelowe hosty i przełączenie stagingu. Nie przełącza ruchu i nie zawiera sekretów.

Staging do czasu odbioru zostaje przy `glucohost.xyz-365.com` (panel) i `xyz-365.com` z sufiksem `-gh` (instancje). Plików w `deploy/staging/` ten opis nie zmienia.

## Docelowe hosty

| Host | Rola |
|---|---|
| `glucarehub.com` | strona (apex) |
| `app.glucarehub.com` | front |
| `api.glucarehub.com` | API (`/v1`, w tym `POST /v1/webhooks/stripe`) |
| `<sub>.glucarehub.com` | instancja klienta; `BASE_DOMAIN=glucarehub.com`, `INSTANCE_HOST_SUFFIX` pusty |
| `send.glucarehub.com` | nadawca poczty systemowej |

Apex ma Cloudflare Email Routing, więc adres From nie stoi na `glucarehub.com`. Stoi na `send.`.

## Certyfikat

Wildcard `*.glucarehub.com` oraz osobno apex `glucarehub.com`. Wildcard nie pokrywa apexu. Wyzwanie: DNS-01 (Cloudflare). `send`, `app`, `api` i `<sub>` są etykietami pierwszego poziomu, więc łapie je `*.glucarehub.com`. Głębszy poziom (`a.b.glucarehub.com`) wildcardem pierwszego poziomu nie jest objęty.

## Poczta

- From: `noreply@send.glucarehub.com` (`MAIL_FROM`). Gdy wartość to sam adres, proces dokleja widoczną nazwę z `BRAND` (`GlucareHub <noreply@send.glucarehub.com>`). Gotowe `Nazwa <adres>` zostaje bez zmian.
- Reply-To: `support@glucarehub.com`. To `contacts.support` z `CONTACT_EMAIL_DOMAIN`, nie osobna zmienna.
- Skrzynki na apexie (Email Routing): `support@`, `hello@`, `billing@`, `privacy@`, `security@`.
- W Resend weryfikuje się `send.glucarehub.com` (SPF i DKIM), nie apex.

Te adresy nie są wystawione w HTTP. Nie ma `GET /v1/config` ani innego publicznego endpointu konfiguracji. Front ich z API nie odczyta, dopóki taki endpoint nie powstanie.

## Ciasteczka sesji

`gh_session` i `gh_csrf` są host-only: nagłówek `Set-Cookie` nie ma atrybutu `Domain`. Cookie ustawione przez `api.glucarehub.com` przeglądarka wysyła tylko z powrotem na ten host. Nie idzie na `app.glucarehub.com` ani na `<sub>.glucarehub.com`. Token CSRF front bierze z ciała `GET /v1/auth/csrf` (ciasteczka `gh_csrf` skrypt na `app.` nie odczyta, bo to inny host). Front woła API z `credentials: 'include'` i nagłówkiem `X-CSRF-Token`. `CORS_ORIGIN` musi wskazywać origin frontu.

## Wartości env przy przełączeniu stagingu

Zmienia się env na hoście (nie ten katalog, dopóki odbiór nie każe). Puste szablony URL znaczą „złóż z `APP_URL`”.

| Zmienna | Docelowo | Po co |
|---|---|---|
| `BASE_DOMAIN` | `glucarehub.com` | host instancji `<sub>.glucarehub.com` |
| `INSTANCE_HOST_SUFFIX` | puste | bez `-gh` |
| `APP_URL` | `https://app.glucarehub.com` | linki w mailach i powroty płatności |
| `CORS_ORIGIN` | `https://app.glucarehub.com` | kod zna `CORS_ORIGIN` (lista originów po przecinku), nie `CORS_ORIGINS` |
| `COOKIE_SECURE` | `true` | publiczny HTTPS |
| `MAIL_FROM` | `noreply@send.glucarehub.com` | nadawca na `send.` |
| `MAGIC_LINK_URL_TEMPLATE` | puste albo URL pod `app.glucarehub.com` z `{token}` | magic link |
| `CHECKOUT_SUCCESS_URL_TEMPLATE` | puste albo `https://app.glucarehub.com/payment/return?ctx={ctx}&session_id={CHECKOUT_SESSION_ID}` | powrót ze Stripe (`success_url`) |
| `CHECKOUT_CANCEL_URL_TEMPLATE` | puste albo `https://app.glucarehub.com/payment/return?ctx={ctx}&canceled=1` | anulowanie Stripe (`cancel_url`) |
| `AAPS_DOWNLOAD_BASE_URL` | puste (wtedy `APP_URL`) albo `https://api.glucarehub.com` | link pobrania APK, jeśli telefon ma iść na API |
| `BRAND` | puste (domyślnie `GlucareHub`) | widoczna marka |
| `ERROR_TYPE_BASE_URL` | puste (domyślnie `https://glucarehub.com/problems/`) | pole `type` w problem+json |
| `CONTACT_EMAIL_DOMAIN` | puste (domyślnie `glucarehub.com`) | skrzynki i Reply-To |

Stripe, w panelu dostawcy (wartości sekretów zostają na hoście, nie w repozytorium):

- success i cancel biorą się z szablonów wyżej, nie z osobnego klucza.
- Webhook: `https://api.glucarehub.com/v1/webhooks/stripe`. Nowy endpoint w Stripe dostaje własny sekret podpisu. W env na hoście podmienia się `STRIPE_WEBHOOK_SECRET` na sekret tego endpointu. Stary sekret stagingu nie trafia do gita.

DNS i certyfikat: rekordy `glucarehub.com`, `app`, `api`, `send` oraz wildcard `*` na ten węzeł; resolver Traefika (`TRAEFIK_CERT_RESOLVER`) z DNS-01 na `*.glucarehub.com` i apex. `TRAEFIK_TLS=true`, entrypoint szyfrowany.

Nazwy techniczne zostają: kontenery, sieci, bazy, pliki `glucohost-backup`, klucz `HOSTTAG` restic, domena stagingu `glucohost.xyz-365.com` w plikach `deploy/staging/`.

## Cofnięcie

1. Przywrócić poprzednie wartości: `BASE_DOMAIN` (dziś `xyz-365.com`), `INSTANCE_HOST_SUFFIX` (dziś `-gh`), `APP_URL`, `CORS_ORIGIN`, `COOKIE_SECURE`, `MAIL_FROM` (dziś `noreply@xyz-365.com`), szablony URL i `AAPS_DOWNLOAD_BASE_URL`, jeśli były ustawione.
2. W Stripe z powrotem stary URL webhooka i stary `STRIPE_WEBHOOK_SECRET` na hoście. Można na chwilę zostawić oba endpointy, zanim ruch wróci.
3. DNS: przestać kierować staging na `glucarehub.com` (rekordy z powrotem na dotychczasowy układ `glucohost.xyz-365.com` / `xyz-365.com`). Strefy `glucarehub.com` nie trzeba kasować.
4. Zrestartować API i orchestrator. Routing instancji z nowymi hostami `<sub>.glucarehub.com` trzeba złożyć ponownie (reconcile) albo zostawić stare etykiety `<sub>-gh.xyz-365.com`, jeśli sufiks wraca.
5. Certyfikat nowej domeny może zostać wystawiony. Nie jest używany, dopóki DNS nie wskazuje na ten serwer.

Żadnego sekretu (haseł, kluczy Stripe, `JWT_SECRET`, `ENCRYPTION_KEY`, haseł DNS) ten plik nie podaje i nie powinien.
