# Przepływy danych osobowych w GlucareHub: materiał dla prawnika

Stan na 8.10.2026, `main` 5c9c372 plus zmiana AUD-184/185 (gałąź `audyt/aud-184-185-teksty-prawne`). Uzupełnione 10.10.2026: aplikacja mobilna na Androida (Firebase Cloud Messaging, punkt 3.8 i tabela w punkcie 5), a wieczorem alarmy na telefonie (treść alarmu z wartością glikemii przez Firebase).

**Czym ten dokument jest.** Opisem tego, co robi kod i konfiguracja wdrożenia w tym repozytorium: jakie dane, gdzie, po co, kto je dostaje i jak długo zostają. Nie jest opinią prawną i niczego nie rozstrzyga. Każde twierdzenie ma ścieżkę do pliku, żeby dało się je sprawdzić. Zdania „do potwierdzenia przez właściciela” dotyczą wartości, które w produkcji mogą różnić się od domyślnych z kodu (zmienne środowiskowe, ustawienia konsoli admina, umowy z dostawcami). Tych plików (`.env*`, `secrets/`) nie czytano.

**Czego tu nie ma.** Danych firmy (nazwa, adres, NIP/REGON, e-mail administratora): wpisze je właściciel w `app/src/config.ts` (`LEGAL_CONTROLLER`, dziś puste, polityka pokazuje wtedy tylko ogólne zdanie z `privacy_p1`). Nie ma też danych żadnego klienta.

**Co zostaje bez zmian.** Baner „Szkic – do weryfikacji przez prawnika przed startem” (`legal_draft`) i wersja dokumentu `2026-09-draft-1` (`app/src/config.ts`, `termsVersion`). Zdejmuje się je i podbija dopiero przy publikacji wersji sprawdzonej.

Spis: 1. Skrót. 2. Osoby, których dane dotyczą. 3. Kategorie danych (konto, płatności, dane zdrowotne, kontakty odbiorców alarmów, linki, logi, dostęp i przenoszenie). 4. Przepływ alarmu. 5. Kto co dostaje. 6. Retencja. 7. Role. 8. Pytania otwarte dla prawnika. 9. Czego brakuje od właściciela. 10. Teksty zmienione w tym PR.

---

## 1. Skrót

GlucareHub to zarządzany hosting Nightscout (oprogramowanie open source do podglądu glikemii z CGM) dla rodzin z cukrzycą typu 1, z alarmami dla rodziny, raportami, kartą ICE i pakietem szkolnym. Dla każdej osoby (zwykle dziecka) działa osobna instancja Nightscout z własną bazą Mongo, a obok niej baza aplikacji w Postgresie.

- **Dane szczególnej kategorii (art. 9):** glikemia, insulina, posiłki, leki, pomiary, rozpoznanie i sprzęt (karta ICE), tryby chorobowe. Dotyczą w dużej części dzieci.
- **Odbiorcy:** Stripe (płatności), Resend (e-mail), Twilio (SMS), Telegram (alarmy), usługi Web Push przeglądarek (Google, Mozilla, Apple, Microsoft), Firebase Cloud Messaging (Google: sygnał „są nowe dane” bez wartości i – po włączeniu alarmów na telefonie – treść alarmu z wartością glikemii, jak w Telegramie), Google Drive (kopia poza serwerem), Cloudflare (cały ruch HTTP i poczta przychodząca). Dodatkowo, na życzenie klienta, chmury producentów CGM (Abbott LibreLinkUp, Dexcom Share). Lista w kodzie: `app/src/features/legal/dataFlows.ts` (`PROCESSORS`); polityka pokazuje każdy wpis, test `dataFlows.test.ts` pilnuje zgodności z `backend/src/infra`.
- **Hosting:** dziś urządzenie NAS właściciela (`backend/ops/backup/RUNBOOK-ODTWARZANIE.md` §14 i §16: „do czasu przejścia hostingu z urządzenia domowego do zewnętrznego dostawcy”). Kraj i zabezpieczenie fizyczne: do potwierdzenia przez właściciela. Polityka mówi „Serwery w UE” (`privacy_p5`, `lm_region_eu_p`).
- **Największe ryzyka znane z kodu:** kopie zapasowe trzymają dane usunięte z produktu do ok. 13 miesięcy (plus kosz Drive), na koncie konsumenckim Google bez umowy powierzenia; cały ruch, także z danymi zdrowotnymi, przechodzi przez Cloudflare z zakończeniem TLS u Cloudflare; treść alarmów (etykieta osoby i, poza SMS-em, wartość glikemii) idzie przez cztery zewnętrzne kanały.

## 2. Osoby, których dane dotyczą

| Kto | Skąd mamy jego dane | Przykład danych |
|---|---|---|
| Właściciel konta (rodzic albo dorosły z T1D) | rejestracja, panel | e-mail, hasło (skrót argon2id), kraj, język, strefa czasowa, zgody, dane płatnicze u Stripe |
| Osoba monitorowana (często dziecko) | Nightscout (uploader albo chmura CGM), wpisy w panelu | glikemia, insulina, posiłki, leki, pomiary, rozpoznanie i sprzęt, nazwa instancji (subdomena wybrana przez rodzinę, zwykle imię albo pseudonim) |
| Odbiorcy alarmów (rodzina, opiekunowie) | dodaje ich właściciel konta | imię, numer telefonu, adres e-mail, czat Telegram, urządzenia push, odpowiedzi SMS |
| Nauczyciel albo opiekun w szkole | dostaje link od rodzica | widzi to, co rodzic wpisał w karcie szkolnej (`school_cards`); żadnych danych nauczyciela nie zapisujemy, tylko licznik otwarć |
| Osoby z karty ICE (kontakty, lekarz) | wpisuje właściciel konta | imię, telefon, uwagi |
| Odwiedzający stronę | przeglądarka | adres IP w logach, ewentualnie statystyki (Umami, bez cookies, patrz 3.6) |

## 3. Kategorie danych

Dla każdej kategorii: dane, gdzie leżą, cel, kto je dostaje, retencja (szczegóły w punkcie 6).

### 3.1 Konto

- **Dane:** e-mail, skrót hasła (argon2id, `backend/src/crypto/password.ts`), kraj deklarowany przy rejestracji, język i format, strefa czasowa, zgody (`consents`: warunki, polityka, zgoda na dane zdrowotne, wersja dokumentu `termsVersion`, czas), dla administratorów sekret TOTP (szyfrowany). Linki logowania (skrót tokenu, ważność 15 minut), sesja w ciasteczku `gh_session` (JWT, 12 godzin), potwierdzenie adresu e-mail (`email_verifications`).
- **Gdzie:** Postgres: `accounts`, `magic_links`, `email_verifications`, `idempotency_keys`, `waitlist` (lista oczekujących: e-mail, plan, język, czas zgody, instancja). Kod: `backend/src/services/auth.ts`, `backend/migrations/001_init.sql`, `048_email_verification.sql`.
- **Cel:** umowa (świadczenie usługi), bezpieczeństwo konta, wersjonowanie zgody.
- **Kto dostaje:** Resend (maile z linkami i kodami), Cloudflare (ruch), kopie zapasowe (Google Drive, zaszyfrowane).
- **Usunięcie:** po żądaniu usunięcia konta e-mail jest zastępowany adresem technicznym, hasło, TOTP, zgody i kraj kasowane (`backend/src/services/retention.ts`, `eraseAccount`). Zostaje `provider_customer_id` (identyfikator klienta Stripe) i wiersze `subscriptions` oraz `payments` bez danych osobowych poza identyfikatorami.

### 3.2 Płatności

- **Dane:** plan, kwota, waluta, metoda płatności, status, daty okresów, identyfikatory Stripe (klienta, subskrypcji, płatności, faktur), kody promocyjne. Numeru karty nie widzimy ani nie przechowujemy; dane do faktury firmowej (nazwa firmy, adres, numer podatkowy) zbiera Stripe na swojej stronie płatności (`backend/src/infra/stripe-provider.ts`, komentarz przy `tax_id_collection`).
- **Gdzie:** Postgres: `subscriptions`, `payments`, `promo_codes`, `promo_redemptions`, `webhook_events` (zdarzenia ze Stripe), `audit_log`. U Stripe: klient (e-mail, `gh_account_id` w metadanych), płatności, faktury.
- **Cel:** umowa, rozliczenia, obowiązki podatkowe i księgowe.
- **Kto dostaje:** Stripe (e-mail konta, identyfikatory konta i zamówienia, plan, kwota, waluta, metoda).
- **Retencja:** `payments` i zużyte kody promocyjne zostają „z mocy przepisów” (komentarz w `retention.ts`), kod ich nie kasuje; konkretny okres ustawowy do wskazania przez prawnika. `webhook_events` przetworzone: 90 dni. Klient w Stripe po usunięciu konta nie jest usuwany (w kodzie nie ma takiego wywołania; `cancel_provider_subscription` tylko anuluje subskrypcję).

### 3.3 Dane zdrowotne (art. 9)

| Dane | Gdzie | Cel | Retencja |
|---|---|---|---|
| Baza Nightscout osoby: odczyty CGM, leczenie (insulina, węglowodany, notatki), profil (bazy, współczynniki, cele), status urządzeń | Mongo, osobna baza na instancję (`instances.mongo_db`), kontener `ns-<sub>` | działanie Nightscout dla klienta | do usunięcia instancji (purge) |
| Migawka i archiwum odczytów: `glucose_snapshots` (ostatnia doba i statystyki), `glucose_readings` (tylko czas i mg/dL), `ns_treatments`, `ns_temp_basals`, `ns_profile_writes` | Postgres | raporty, alarmy, karty posiłków | archiwum 90 dni (`ARCHIVE_DAYS`, starsze kasuje `pruneArchive` w `backend/src/services/glucose.ts`), reszta do purge |
| Wpisy klienta: dziennik (posiłki, insulina, aktywność, notatki, HbA1c), pytania do lekarza, leki i przyjęcia, pomiary dodatkowe (glukoza z palca, masa ciała, ciśnienie, ketony, temperatura) | Postgres: `journal_entries`, `visit_questions`, `medications`, `med_intakes`, `measurements` | raporty, wizyty lekarskie | do purge |
| Karta ICE: imię i nazwisko, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty, lekarz, uwagi | `ice_cards` | pomoc w nagłej sytuacji, link awaryjny | do purge; link nie wygasa sam |
| Karta szkolna: imię dziecka, telefony, instrukcje | `school_cards` | pakiet szkolny, link dla nauczyciela | link wygasa po 180 dniach; karta do purge |
| Tryby alarmów (sport, choroba, noc) i ich historia | `alert_modes`, `alert_mode_activations` | zmiana progów alarmów | zakończone aktywacje 90 dni |
| Historia alarmów: czas, rodzaj, wartość glikemii, doręczenia | `alert_log`, `alert_deliveries`, `alert_events` | alarmy, wyjaśnianie „czy doszło” | 90 dni |
| Dyżury: imiona, grafik, raport z nocy ze statystykami cukru | `shift_settings`, `shift_slots`, `shift_overrides` | podział nocnych dyżurów rodziny | do purge ostatniej osoby konta; `last_report` zerowany przy purge jednej z osób |
| Sprzęt i zapasy | `instance_supplies`, `instance_supply_settings`, `supply_log` | przypomnienia o zapasach | do purge |
| Dane logowania do chmury CGM (login i hasło LibreLinkUp albo Dexcom Share) | `instance_data_sources`, szyfrowane (SecretBox, AES-256-GCM) | pobieranie odczytów | do purge |

Dostęp administratorów serwisu do tych danych: konsola admina z drugim składnikiem (TOTP) i rolami `owner`, `support`, `finance` (`backend/src/services/admin-console.ts`, `backend/migrations/025_admin_panel_role.sql`). Dziennik zdarzeń `audit_log` z założenia bez danych zdrowotnych (komentarz w `backend/src/services/audit.ts`). Notatka administratora przy subskrypcji to wolny tekst do 2000 znaków i może zawierać dane o rodzinie; czyszczona przy purge na żądanie RODO (`purge.ts`).

**Podstawa prawna wg obecnej polityki** (`privacy_p3`): umowa oraz wyraźna zgoda na dane zdrowotne (art. 9 ust. 2 lit. a). Zgoda jest polem przy rejestracji (`consents.healthData`, `backend/src/api/schemas.ts`), zapisywana z wersją dokumentu i czasem. Link do karty ICE wymaga odrębnej zgody przy tworzeniu (`iceLinkBody`, audyt `ice.link_created`).

### 3.4 Kontakty odbiorców alarmów

- **Dane:** imię odbiorcy, numer telefonu (SMS), adres e-mail, identyfikator czatu Telegram, subskrypcje push urządzeń (adres usługi push i klucze), odpowiedzi SMS („1” albo „2” wraz z numerem nadawcy), skróty adresów w prośbach o potwierdzenie.
- **Gdzie:** Postgres: `alert_recipients`, `alert_channels`, `telegram_link_codes`, `push_subscriptions`, `sms_inbound`, `alert_channel_verifications`. Kod: `backend/src/services/alert-channels.ts`, `alert-verify.ts`, `push.ts`.
- **Cel:** dostarczenie alarmu o niskim cukrze do właściwych osób; potwierdzenie „zajmuję się”.
- **Kto dostaje:** Twilio (numer i treść SMS), Telegram (czat i treść), Resend (adres i treść), usługi Web Push (adres subskrypcji i zaszyfrowana treść).
- **Zabezpieczenie adresata:** kanał e-mail i SMS wymaga potwierdzenia przez odbiorcę (kod albo link), alarm nie idzie na adres niepotwierdzony (`alert-verify.ts`); wyjątek to kanały założone przed wprowadzeniem potwierdzenia, które mają okres przejściowy (`verify_grace` do `verify_deadline`, warunek w `alert-channels.ts`). E-mail alarmowy ma link do wypisania (`glucose_alert` w `backend/src/infra/mail-templates.ts`).
- **Retencja:** odpowiedzi SMS 30 dni; prośby o potwierdzenie 30 dni; doręczenia razem z historią alarmów 90 dni; reszta do usunięcia odbiorcy albo konta.

### 3.5 Linki dla szkoły, Udostępnianie, karta ICE

- **Link dla nauczycielki** (`/v1/school/<token>`): token zapisany jako skrót SHA-256 i w postaci zaszyfrowanej; wygasa po `SCHOOL_LINK_TTL_DAYS` (domyślnie 180); zapisujemy tylko czas ostatniego otwarcia (`backend/src/services/school.ts`).
- **Link z Udostępniania** (`/v1/share/<token>`): zakres, opcjonalny PIN, termin ważności wybierany przy tworzeniu (1, 7, 30, 90 albo 365 dni, albo bez limitu: `shareBody`), licznik otwarć; wygasły zostaje 30 dni po terminie, potem kasowany (`backend/src/services/share.ts`, `retention.ts`).
- **Link awaryjny karty ICE** (`/v1/ice/<token>`): nie wygasa sam („karta ma działać na wydruku po latach”, `backend/src/services/ice.ts`), licznik otwarć i czas ostatniego, bez adresów IP; wyłączany przez klienta, przestaje działać przy usuwaniu konta.
- Ścieżki z tokenami nie trafiają do logów (`access_log off` w `backend/deploy/staging/nginx.conf`; redakcja w `backend/src/api/logging.ts`; Traefik krawędzi ma `RequestPath: drop`).

### 3.6 Logi i dane techniczne

- **Log API:** metoda, ścieżka bez query, trasa, status, czas odpowiedzi, **adres IP klienta** (poza dwiema trasami), identyfikator żądania. Bez ciał żądań i odpowiedzi; klucze wrażliwe i e-maile redagowane (`backend/src/api/logging.ts`). Adres klienta pochodzi z nagłówka `CF-Connecting-IP` od Cloudflare (`backend/src/api/client-ip.ts`).
- **Log krawędzi (Traefik):** JSON bez ścieżki i bez nagłówków (`backend/deploy/edge-proxy/traefik.yml`, `accessLog`); adres klienta w nim to adres brzegu Cloudflare.
- **Nginx `web`:** zwykły access log poza trasami z tokenami (`access_log off`).
- **Rotacja:** po rozmiarze, nie po czasie: 10 MB × 3 pliki na kontener w stagingu i produkcji (`backend/deploy/staging/docker-compose.yml`), 10 MB × 5 dla proxy. Rzeczywisty czas życia logów zależy więc od natężenia ruchu: do potwierdzenia przez właściciela.
- **Dane operacyjne w Postgresie:** `audit_log` (365 dni), `email_outbox` (wysłane i nieudane maile z adresem i treścią, 30 dni), `webhook_events` (90 dni), `host_metric_samples` (2 dni, bez danych osobowych), `idempotency_keys` (24 godziny).
- **Statystyki (Umami):** własny serwer, bez cookies, bez stron z tokenami, respektuje Do Not Track; włączone tylko, gdy build frontu ma `VITE_UMAMI_WEBSITE_ID` (`app/src/lib/analytics.ts`, `backend/deploy/umami/`). Czy produkcyjny front tak jest budowany: do potwierdzenia przez właściciela. Jeśli tak, polityka musi to opisać (dziś nie opisuje).
- **Healthchecks.io:** pusty ping po kopii i po teście odtworzenia, bez żadnych identyfikatorów (`backend/docs/OFFSITE-GOOGLE-DRIVE.md`, sekcja 3). Nie jest odbiorcą danych klientów. To samo dotyczy `ALERTS_HEARTBEAT_URL` (ping silnika alarmów). Widzi tylko adres sieciowy serwera.
- **GitHub:** pobieranie listy wersji i źródeł AAPS dla budowania APK (`backend/src/services/aaps/versions.ts`); bez danych klientów w żądaniach. Klucze podpisu klientów (keystore) leżą w szyfrowanym vaulcie na serwerze.

### 3.7 Prawo dostępu i przenoszenia: co działa w panelu (AUD-184)

W produkcji panel nie ma przycisku „wyeksportuj moje dane” (`app/src/features/dashboard/Dashboard.tsx`: `exportAvailable` jest prawdą tylko w trybie mock; `requestExport` w `app/src/api/http.ts` czyta wyłącznie metadane kopii). Teksty serwisu opisują dokładnie to, co działa:

| Co | Gdzie w panelu | Zakres | Po zawieszeniu i przed usunięciem | Kod |
|---|---|---|---|---|
| Plik CSV: odczyty glikemii i wpisy dziennika (własne i z Nightscouta) | Raporty › CSV | 14, 30 albo 90 dni wstecz od dziś | działa (dane z archiwum 90 dni, które nie zależy od kontenera) | `backend/src/services/journal.ts` (`exportCsv`), `GET /v1/me/reports/export.csv` |
| Plik CSV: leki, przyjęcia, pomiary dodatkowe, HbA1c | Leki i pomiary › Pobierz CSV (90 dni) | 90 dni (API przyjmuje do 3 lat, panel prosi o 90) | działa (wymaga uprawnienia `screen_meds`, które zostaje przy zawieszeniu) | `backend/src/services/meds.ts` (`exportMedsCsv`), `GET /v1/me/meds/export.csv` |
| Pełna kopia danych (w tym starsza historia z Mongo) | brak; e-mail na adres prywatności | całość | ręcznie, na prośbę | `privacy_p4`, `privacy_p6` |

Dowód dla kolumny „po zawieszeniu i przed usunięciem”: test `backend/test/integration/csv-after-suspension.test.ts` (konto zawieszone przez admina z zatrzymanym kontenerem, potem `scheduled_deletion` z powodu retencji: oba pliki 200 z danymi). Po żądaniu usunięcia konta (powód `gdpr`) osoba znika z listy w panelu (`listInstances` pomija taki stan), więc pliki trzeba pobrać przed jego wysłaniem; tekst okna usuwania mówi o tym wprost (`del_p`). Archiwum glikemii trzyma najwyżej 90 dni, a okno CSV liczy się od dnia pobrania, więc po zawieszeniu z dnia na dzień obejmuje mniej.

Założenie: plan klienta ma ekrany Raporty i Leki i pomiary. Domyślnie mają je wszystkie plany (`backend/src/seed.ts`, `DEFAULT_FEATURES`: ekrany jako funkcje planu `screen_*`), ale właściciel może odebrać ekran planowi w konsoli admina; wtedy teksty o plikach CSV trzeba zmienić (wł.).

### 3.8 Telefony z aplikacją mobilną (Android, od 10.2026)

- **Dane:** dla każdego telefonu, na którym właściciel konta zalogował się w aplikacji, wiersz `app_devices` (migracje 069–071): identyfikator instalacji aplikacji, platforma, model zgłoszony przez aplikację (np. „moto g86 5G”), wersje aplikacji i systemu, skróty SHA-256 tokenów sesji i tokenu podglądu, token Firebase, czasy (zalogowanie, ostatnia aktywność, ostatni push, ostatnie pobranie danych, odbiór pushu zgłoszony przez telefon), zgody telefonu zgłaszane przy pobraniu (powiadomienia, praca bez oszczędzania baterii) i prośba o test z panelu.
- **Cel:** sesja aplikacji; cukier na ekranie blokady i widżet (telefon pobiera skrót: wartość, trend, wykres 3 h, trwający alarm, `GET /v1/app/live`); sygnał push „są nowe dane”; sekcja „Telefony z aplikacją” w panelu (właściciel widzi, czy telefon działa, wysyła test, odłącza telefon).
- **Kto dostaje:** Google (Firebase Cloud Messaging): token Firebase telefonu, sygnał „są nowe dane” bez wartości glikemii (`backend/src/services/app-live-push.ts`, test `dataFlows.test.ts`) i – gdy właściciel włączy alarmy na telefonie – treść alarmu: etykieta osoby, wartość glikemii, trend, etykiety przycisków i token akcji (`appAlarmData` w `backend/src/services/alerts.ts`; decyzja właściciela 10.10.2026: aplikacja zastępuje SMS). Dane do podglądu na blokadzie telefon pobiera bezpośrednio z serwera; treść alarmów i cukier są widoczne na ekranie blokady (ukrycie treści: ustawienie systemowe telefonu).
- **Retencja:** wylogowanie albo odłączenie w panelu kończy sesję (wiersz zostaje z datą i powodem odłączenia, bez tokenu Firebase); usunięcie konta kasuje wiersze (`eraseAccount` w `backend/src/services/retention.ts`). Kasowania odłączonych wierszy po czasie kod jeszcze nie ma (plan aplikacji, krok B9).
- **Telefony opiekunów (od 11.10.2026, plan aplikacji B8):**
  - Właściciel konta daje odbiorcy alarmów (np. drugiemu rodzicowi albo babci) jednorazowy kod. Opiekun łączy nim swój telefon w aplikacji.
  - Telefon to ten sam wiersz `app_devices` z rolą `caregiver` i odbiorcą, któremu dzwoni.
  - Kod jest ważny godzinę. W bazie jest tylko jego skrót SHA-256 (`app_pairing_codes`, migracja 074), a znika dobę po terminie.
  - Telefon opiekuna widzi cukier, alarmy i dyżury wszystkich osób konta (odbiorcy są na całe konto). Nie widzi profilu terapii, ustawień, płatności ani numerów i adresów rodziny.
  - Po włączeniu alarmów dostaje przez Firebase treść alarmu z wartością glikemii, jak telefon właściciela.
  - Właściciel dostaje e-mail o każdym nowym telefonie opiekuna (Resend, szablon `app_phone_paired`: imię odbiorcy i nazwa telefonu, bez glikemii) i odłącza telefon w panelu.

## 4. Przepływ alarmu o niskim cukrze

1. Odczyty trafiają do instancji Nightscout z uploadera (xDrip+, AAPS, Loop) albo orchestrator pobiera je z chmury CGM klienta (`backend/src/infra/cgm-cloud.ts`, `nightscout-reader.ts`). Ruch do `<sub>.glucarehub.com` przechodzi przez Cloudflare.
2. Orchestrator (`backend/src/services/glucose.ts`) odpytuje instancje i zapisuje migawkę oraz 90-dniowe archiwum w Postgresie.
3. Pętla opieki (`backend/src/services/alerts.ts`) ocenia reguły i zapisuje alarm w `alert_log`.
4. Doręczenie, osobno dla każdego odbiorcy i kanału (`alerts.ts`, funkcja doręczająca; wynik w `alert_deliveries`):

| Kanał | Odbiorca zewnętrzny | Co wychodzi | Funkcja treści |
|---|---|---|---|
| Telegram | Telegram (Bot API) | identyfikator czatu; tytuł z etykietą osoby, **wartością glikemii**, trendem; przyciski reakcji | `alertMessage` |
| E-mail | Resend | adres odbiorcy; ten sam tytuł i szczegóły z **wartością glikemii** (skład przy wysyłce, w kolejce `email_outbox` tylko identyfikator alarmu) | `alertMailPayload`, szablon `glucose_alert` |
| Web Push | usługa push przeglądarki | adres subskrypcji; treść zaszyfrowana (RFC 8291) z etykietą, **wartością glikemii**, trendem | `pushPayload` |
| SMS | Twilio | numer; **bez wartości glikemii**: marka, etykieta osoby, rodzaj alarmu (np. „niski cukier”), instrukcja odpowiedzi 1/2, link do panelu | `smsText` (test `alert-channels.test.ts`: „SMS: treść bez wartości glikemii”) |

   **Etykieta osoby** to nazwa instancji z dużą literą (`personOf`, `alerts.ts`), czyli subdomena wybrana przez rodzinę: często imię dziecka, ale nie musi.
5. Odpowiedzi: SMS „1/2” wraca webhookiem Twilio (`/v1/webhooks/twilio/sms`, status doręczenia `/v1/webhooks/twilio/status`; podpis HMAC), przyciski Telegram przez long polling `getUpdates`, przycisk push i link w e-mailu przez `/v1/alerts/act`. Zapis w `alert_events`, `sms_inbound`.
6. Nie wszystkie kanały są włączone domyślnie: SMS i push wymagają konfiguracji kluczy po stronie serwera (`TWILIO_*`, `PUSH_VAPID_*`, `TELEGRAM_BOT_TOKEN`, `RESEND_API_KEY`; `backend/src/config.ts`), a kanały opcjonalne z błędną konfiguracją nie zatrzymują startu. Które kanały są włączone w produkcji: do potwierdzenia przez właściciela.

## 5. Kto co dostaje

Wspólna zasada dla wszystkich: dostaje tylko to, co niezbędne dla jego roli w opisanym przepływie; poniżej stan faktyczny z kodu.

| Podmiot | Rola w usłudze | Dane | Skąd w repo | Umowa powierzenia | Poza EOG |
|---|---|---|---|---|---|
| **Stripe** | płatności, faktury | e-mail konta, identyfikatory konta i zamówienia, plan, kwota, waluta; dane karty i firmy wpisywane u Stripe | `backend/src/infra/stripe-provider.ts` | do potwierdzenia przez właściciela | może: pytanie 3 |
| **Resend** | poczta transakcyjna z `send.glucarehub.com` | adres odbiorcy, temat i treść (potwierdzenia, płatności, zawieszenie i usunięcie, alarmy e-mail z wartością glikemii) | `backend/src/infra/resend-mailer.ts`, `mail-templates.ts` (27 szablonów) | do potwierdzenia przez właściciela | może: pytanie 3 (region konta Resend nieznany z repo) |
| **Twilio** | SMS | numer odbiorcy, treść SMS (etykieta osoby, rodzaj alarmu, link do panelu), status doręczenia, koszt | `backend/src/infra/twilio.ts`, `alerts.ts` (`smsText`) | do potwierdzenia przez właściciela | może: pytanie 3 |
| **Telegram** | alarmy w komunikatorze | identyfikator czatu, treść alarmu z wartością glikemii, odpowiedzi z przycisków | `backend/src/infra/telegram.ts` | brak (Bot API na warunkach Telegrama): pytanie 2 | może: pytanie 3 |
| **Web Push** (Google FCM, Mozilla autopush, Apple, Microsoft WNS) | powiadomienia w przeglądarce | adres subskrypcji urządzenia, zaszyfrowana treść; serwis wywołuje wyłącznie te hosty (`backend/src/domain/push-endpoint.ts`) | `backend/src/infra/web-push.ts` | brak (usługi przeglądarek): pytanie 2 | może: pytanie 3 |
| **Firebase Cloud Messaging (Google)** | powiadomienia aplikacji mobilnej na Androida: sygnał „są nowe dane” dla ekranu blokady i widżetu, test z panelu, alarmy na telefonie | token Firebase telefonu; sygnał `{t: "live"}` (test: z `test=1`) bez wartości glikemii; alarm (`t: "alarm"`): etykieta osoby, wartość glikemii, trend, przyciski i token akcji, jak w Telegramie; wysyła tylko orchestrator, kluczem konta usługi z katalogu sekretów serwera | `backend/src/infra/fcm.ts`, `backend/src/services/app-live-push.ts`, `backend/src/services/alerts.ts` (`appAlarmData`) | brak (warunki Firebase): pytanie 2 | może: pytanie 3 |
| **Google Drive** | kopia zapasowa poza serwerem | zaszyfrowane (restic, klucz u nas) pliki kopii całego serwisu: Postgres, bazy Mongo `ns_*`, pliki `.env*` stosu, vault; Google widzi szyfrogram i metadane | `backend/ops/backup/container/scripts/offsite.sh`, `backend/docs/OFFSITE-GOOGLE-DRIVE.md` §9 | **brak**: konto konsumenckie, bez umowy powierzenia i wyboru regionu (`RUNBOOK-ODTWARZANIE.md` §14: „faza przejściowa, decyzja prawnika”) | region nieznany: pytanie 3 |
| **Cloudflare** | DNS, proxy i CDN, TLS, Email Routing | cały ruch panelu, API, strony i instancji Nightscout (adresy IP, nagłówki, treść żądań i odpowiedzi, także dane zdrowotne), poczta przychodząca na `support@`, `hello@`, `billing@`, `privacy@`, `security@` | `backend/deploy/DOMENA-GLUCAREHUB.md` §1 (rekordy proxied), `backend/deploy/edge-proxy/dynamic/10-glucarehub.yml` (`cloudflare-only`), `cloudflare-ips.yml` | do potwierdzenia przez właściciela | tak, globalna sieć: pytanie 3 |
| **Abbott LibreLinkUp** | źródło danych, jeśli klient je wybierze | login i hasło klienta do LibreLinkUp (z naszego serwera), odczyty pobierane przez nas | `backend/src/infra/cgm-cloud.ts`, `backend/src/services/data-sources.ts` | nie dotyczy: konto klienta u producenta | USA/region konta: pytanie 3 |
| **Dexcom Share** | j.w. | j.w. | j.w. | nie dotyczy | j.w. |

Poczta przychodząca (żądania RODO na `privacy@`) przechodzi przez Email Routing strefy w Cloudflare (`backend/deploy/DOMENA-GLUCAREHUB.md`: „Skrzynki … zostają na apexie (Email Routing)”) do skrzynki wskazanej w jego konfiguracji; dostawca tej skrzynki: do potwierdzenia przez właściciela.

## 6. Retencja

„Kod” to wartość domyślna z repozytorium. Test `app/src/features/legal/dataFlows.test.ts` porównuje liczby z `RETENTION` z kodem backendu, a `PrivacyPolicy.test.tsx` pilnuje, że polityka pokazuje te same liczby. **Każdą z wartości w kolumnie „Kod” trzeba potwierdzić jako wartość produkcyjną (do potwierdzenia przez właściciela):** zmienne środowiskowe produkcji mogą ją zmieniać, a okres po zawieszeniu ustawia też konsola admina.

| Co | Kod | Skąd | Uwagi |
|---|---|---|---|
| Dane po zawieszeniu konta (brak płatności, koniec subskrypcji, decyzja admina) | 60 dni od zawieszenia | `RETENTION_DAYS`, `backend/src/domain/retention-days.ts`; konsola admina ogranicza do 30–90 (`admin-limits.ts`) | potem wiadomość ostrzegawcza |
| Od ostrzeżenia do usunięcia | co najmniej 14 dni | `DELETION_WARNING_DAYS`, `backend/src/config.ts`; `subscriptions.ts` (`send_deletion_warning`) | łącznie domyślnie 74 dni od zawieszenia; data w panelu (`dataRetainedUntil`) |
| Od żądania usunięcia konta do usunięcia | 72 godziny | `GDPR_DELETE_DELAY_HOURS`, `backend/src/config.ts`; `purge.ts` | w kodzie nie ma „anuluj usunięcie”; sesje unieważniane od razu; zakres usuwanych danych w 3.1 i 3.3 |
| Konto bez potwierdzonego adresu i bez osób | 7 dni | `UNVERIFIED_ACCOUNT_TTL_DAYS`, `retention.ts` | |
| Historia alarmów, doręczenia, zakończone tryby | 90 dni | `ALERT_LOG_RETENTION_DAYS` | doręczenia kasowane kaskadowo z `alert_log` |
| Dziennik zdarzeń (`audit_log`) | 365 dni | `AUDIT_LOG_RETENTION_DAYS` | bez danych zdrowotnych |
| Kolejka wysłanych maili | 30 dni | `OUTBOX_RETENTION_DAYS` | adres i treść |
| Zdarzenia ze Stripe | 90 dni | `WEBHOOK_EVENTS_RETENTION_DAYS` | wymagające wyjaśnienia zostają |
| Odpowiedzi SMS od odbiorców | 30 dni | `SMS_INBOUND_KEEP_DAYS`, `retention.ts` | numer i treść |
| Archiwum odczytów w Postgresie | 90 dni | `ARCHIVE_DAYS`, `glucose.ts` | baza Nightscout trzyma pełną historię do usunięcia instancji |
| Link dla nauczyciela | 180 dni | `SCHOOL_LINK_TTL_DAYS` | |
| Wygasły link z Udostępniania | jeszcze 30 dni | `SHARE_LINK_KEEP_DAYS`, `retention.ts` | |
| Linki logowania, kody Telegram | 30 dni po wygaśnięciu, 1 dzień | `retention.ts` | |
| Kopie zapasowe na dysku serwera | 7 dziennych, 4 tygodniowe, 6 miesięcznych | `KEEP_DAILY`, `KEEP_WEEKLY`, `KEEP_MONTHLY`, `backend/ops/backup/container/scripts/common.sh` i `docker-compose.yml` | restic, szyfrowane |
| Kopie na Google Drive | 30 dziennych i 12 miesięcznych, plus kosz Drive 30 dni | `KEEP_B_DAILY`, `KEEP_B_MONTHLY` (`secrets/offsite.env`); `OFFSITE-GOOGLE-DRIVE.md` | dane usunięte z produktu mogą zostać do ok. 13 miesięcy (plus kosz): `RUNBOOK-ODTWARZANIE.md` §14 |
| Lista oczekujących (`waitlist`) | bez terminu w kodzie | `retention.ts`, `purge.ts` | kasowana tylko przy usunięciu konta (po e-mailu) i przy purge instancji: pytanie 13 |
| Logi techniczne kontenerów | rotacja po rozmiarze (10 MB × 3 albo × 5 plików) | `docker-compose.yml` | brak stałego terminu |
| Dane księgowe (`payments`) | bez kasowania w kodzie | `retention.ts` (komentarz) | okres ustawowy: pytanie 16 |

**Zastrzeżenie o panelu (poza tym PR, AUD-125).** Karta „Kopie zapasowe” w panelu pokazuje „Przechowywanie: 14 dni” (`BACKUP_RETENTION_DAYS`, `backend/src/config.ts`) i listę kopii starego systemu per instancja, który w produkcji nic nie zapisuje (bez S3). To nie opisuje kopii hosta wyżej. Naprawa wymaga zmiany API, więc jest zgłoszona osobno.

## 7. Role: administrator czy podmiot przetwarzający

Obecny tekst (`privacy_p1`): „Operator usługi jest administratorem danych konta i przetwarza dane o glikemii w Twoim imieniu.” Z kodu wynika podział, który zasługuje na rozstrzygnięcie:

- **Dane konta, płatności, logi, bezpieczeństwo:** operator sam ustala cele i środki (rejestracja, rozliczenia, rate limiting, audyt). Administrator.
- **Instancja Nightscout (baza Mongo osoby):** sama w sobie jest usługą hostingową na zlecenie klienta; opis „w Twoim imieniu” pasuje do tej części. Wątpliwość budzi to, co operator robi z tymi danymi poza hostingiem (następny punkt).
- **Funkcje, które operator sam dokłada nad Nightscoutem:** kopia 90 dni w Postgresie, raporty, karty posiłków, alarmy do wielu odbiorców czterema kanałami, Dyżury, karta ICE, pakiet szkolny, kopie zapasowe, statystyki. Cele i środki ustala operator (projekt produktu), choć na polecenie klienta, który je włącza.
- **Wyjątek domowy (art. 2 ust. 2 lit. c):** rodzic, który monitoruje własne dziecko w ramach czynności czysto osobistych lub domowych, może nie podlegać RODO jako administrator. Wtedy umowa powierzenia z „klientem” nie ma zastosowania, a operator jest administratorem własnych operacji. Odbiorcy alarmów to osoby trzecie dodane przez klienta.

Kto jest administratorem którego zbioru, to pytanie 1.

## 8. Pytania otwarte dla prawnika

Przy każdym: co jest w kodzie i czego potrzeba. „Wł.” oznacza pytanie także do właściciela.

1. **Role (art. 4 pkt 7 i 8, art. 28).** Patrz punkt 7. Czy operator jest administratorem całości, czy podmiotem przetwarzającym dla danych Nightscout? Czy potrzebny jest wzorzec umowy powierzenia z klientami, czy wyjątek domowy go wyklucza? Wynik zmienia treść `privacy_p1` i wpisu w `LEGAL_CONTROLLER`.
2. **Umowy powierzenia z dostawcami (art. 28 ust. 3).** Stripe, Resend, Twilio, Cloudflare: czy umowy (zwykle akceptowane online w koncie) są zawarte i na jakich warunkach (wł.). Google Drive: konto konsumenckie bez umowy (`OFFSITE-GOOGLE-DRIVE.md` §9, `RUNBOOK-ODTWARZANIE.md` §14), plan to magazyn obiektowy w UE z umową (`RUNBOOK` §16). Telegram, usługi Web Push i Firebase Cloud Messaging: czy są odbiorcami, podmiotami przetwarzającymi, czy niezależnymi administratorami? Abbott i Dexcom: niezależni administratorzy po stronie klienta?
3. **Transfery poza EOG (rozdział V).** Polityka mówi tylko, że każdy z odbiorców „może przetwarzać dane poza EOG” i że podstawa zostanie opisana po weryfikacji (`privacy_proc_eea`); mechanizmu (decyzja o adekwatności, standardowe klauzule i inne) kod ani dokumenty w repo nie rozstrzygają i nie jest on tu twierdzony. Kogo dotyczy: Stripe, Resend, Twilio, Telegram, usługi Web Push (Google, Mozilla, Apple, Microsoft), Google (Firebase Cloud Messaging, Drive), Cloudflare, Abbott, Dexcom. Pytania: czy transfer jest po naszej stronie (Cloudflare, Resend, Twilio, Stripe, Drive), czy dostawca jest samodzielnym administratorem (Telegram, Web Push, producenci CGM); czy Cloudflare z zakończeniem TLS i dostępem do treści ruchu to dopuszczalna architektura dla danych zdrowotnych; czy hasło „Serwery w UE” na stronie (`lm_region_eu_p`, `privacy_p5`) wymaga doprecyzowania.
4. **Dane zdrowotne dzieci: art. 9 ust. 2 lit. a i art. 8.** Zgodę w imieniu osoby monitorowanej składa właściciel konta checkboxem przy rejestracji (`consents.healthData`). Czy to wystarcza dla dziecka, w tym w przedziale wieku, w którym samo może zgodzić się na usługę społeczeństwa informacyjnego; jak operator ma weryfikować władzę rodzicielską; jak wygląda wycofanie zgody (dziś: usunięcie konta lub linku ICE); czy zgoda ma być osobna dla każdej osoby monitorowanej. Nauczyciele i odbiorcy alarmów widzą dane dziecka bez własnej zgody: podstawa dla tych przepływów.
5. **DPIA (art. 35).** Przetwarzanie danych zdrowotnych dzieci, stałe monitorowanie, alarmy, wiele rynków. Czy ocena skutku jest wymagana i kto ją przygotuje. Ten dokument może być bazą opisu przetwarzania.
6. **Minimalizacja treści alarmów.** SMS ma etykietę osoby i rodzaj alarmu, ale nie ma wartości glikemii; Telegram, e-mail i push mają etykietę i wartość. Etykieta to nazwa instancji (subdomena) wybrana przez rodzinę, więc często imię dziecka. Treść SMS jest nieszyfrowana u operatora telekomunikacyjnego i na ekranie blokady (komentarz przy `smsText`). Czy imię dziecka w alarmie jest dopuszczalne; czy zalecić pseudonim albo tryb „bez nazwy w powiadomieniu”. To decyzja produktowa i prawna; kodu nie zmieniano. Aplikacja mobilna: od wersji z alarmami (10.10.2026) treść alarmu z wartością glikemii idzie przez Firebase do telefonu właściciela, który włączył alarmy w aplikacji (decyzja właściciela: aplikacja zastępuje SMS; plan `plan-mobile.md` na gałęzi `plans/2026-10`), czyli jest też u Google (a przy iPhonie będzie u Apple). Do oceny razem z tym pytaniem.
7. **Rejestr czynności (art. 30).** Czy obowiązuje (dane szczególnej kategorii, przetwarzanie nie jest sporadyczne). Ten dokument i `PROCESSORS`/`RETENTION` są materiałem do rejestru; potrzebna jest forma wymagana prawem i wskazanie osoby odpowiedzialnej.
8. **Procedura naruszeń (art. 33 i 34).** W repo są alarmy operacyjne (kopie, awaria pobierania, `OPS_ALERT_EMAIL`, `BACKUP_ALERT_EMAIL`, healthchecks.io) i skrzynka `security@`, ale nie ma procedury naruszeń ochrony danych: kto ocenia, termin 72 godzin do organu, zawiadomienie osób, rejestr naruszeń, wzór dla klientów. Który organ nadzorczy jest właściwy dla każdego rynku (PL, DE, UK).
9. **Retencja kopii a prawo do usunięcia (art. 17) i AUD-040.** Dane usunięte z produktu zostają w kopiach: dysk 7/4/6, Drive 30 dziennych i 12 miesięcznych, plus kosz 30 dni, czyli do ok. 13 miesięcy; to jest opisane w polityce (`privacy_ret_backup`). Dodatkowo odtworzenie z kopii przywraca osoby usunięte po dacie snapshotu (`backend/src/services/restore-instances.ts`; ślad usunięcia znika razem z bazą), a runbook nie każe ponownie stosować usunięć. Czy taki okres jest dopuszczalny („dane poza użyciem”, tylko odtwarzanie po awarii), czy skrócić `KEEP_B_*`, czy wymagać procedury ponownego stosowania usunięć po odtworzeniu (wł.: decyzja o retencji).
10. **Prawo dostępu i przenoszenia (art. 15 i 20).** W panelu: pliki CSV (Raporty: glikemia i wpisy dziennika z 14, 30 lub 90 dni; Leki i pomiary: 90 dni), działają także po zawieszeniu i przed usunięciem danych (test `backend/test/integration/csv-after-suspension.test.ts`); po żądaniu usunięcia konta osoba znika z panelu, więc CSV trzeba pobrać wcześniej. Pełna kopia (np. wieloletnia historia z Mongo) tylko na prośbę e-mailem, ręcznie, bez automatu. Polityka obiecuje termin z art. 12 ust. 3 (bez zbędnej zwłoki, najpóźniej w ciągu miesiąca od otrzymania żądania; `privacy_p4`): czy tak zapisać, czy inaczej. Czy CSV spełnia art. 20 (ustrukturyzowany, powszechnie używany format). Jak weryfikować wnioskodawcę (wł.: dziś adres z konta).
11. **Informowanie odbiorców alarmów (art. 14).** Odbiorców dodaje właściciel konta; po stronie odbiorcy jest potwierdzenie kodem albo linkiem i wypis jednym kliknięciem. Czy treść wiadomości potwierdzającej i stopka maila spełniają obowiązek informacyjny, czy potrzebna jest osobna informacja.
12. **Statystyki i pliki cookies.** Umami: własny serwer, bez cookies. Czy wymaga wzmianki w polityce i czy podstawa to uzasadniony interes. Wł.: czy produkcja ma włączone `VITE_UMAMI_WEBSITE_ID`. Ciasteczka `gh_session` i `gh_csrf` są technicznie niezbędne.
13. **Logi i dane bez terminu.** Log API zawiera adres IP klienta; rotacja po rozmiarze, nie po czasie. Czy wskazać okres i podstawę; wł.: rzeczywisty czas życia logów. Podobnie lista oczekujących (`waitlist`: e-mail, plan, zgoda): kod nie ma jej terminu ważności, wpis znika tylko z kontem albo instancją. Czy ustalić okres.
14. **Stripe po usunięciu konta.** Klient w Stripe (e-mail, nazwa i adres z faktur, historia) zostaje; kod go nie usuwa, a `provider_customer_id` zostaje w zanonimizowanym koncie. Czy usuwać klienta w Stripe, czy zostawić na czas obowiązków księgowych; jaki jest status Stripe wobec tych danych.
15. **Dostęp administratorów.** Zakres danych zdrowotnych widocznych w konsoli admina, rola `support`, notatki wolnym tekstem. Czy wystarczy 2FA i rola, czy potrzebny rejestr dostępów i upoważnienia pracowników (wł.: kto ma konta admina).
16. **Dane księgowe.** Które dane i na jaki okres ustawowy zostają po usunięciu konta (`payments`, faktury u Stripe, zużyte kody promocyjne). Kod nie kasuje ich wcale.
17. **Wersje dokumentów i zgody.** Zgoda zapisuje `termsVersion` (`2026-09-draft-1`). Po publikacji wersji sprawdzonej w kodzie nie ma mechanizmu ponownej akceptacji przez istniejących klientów; jak to rozwiązać.
18. **Braki formalne polityki wg art. 13.** Poza zakresem tego PR, do uzupełnienia przez prawnika: prawo do cofnięcia zgody (poza linkiem ICE), prawo do ograniczenia przetwarzania i sprzeciwu, skarga do organu nadzorczego, obowiązek podania danych, informacja o braku zautomatyzowanego podejmowania decyzji, ewentualny IOD, podstawa każdego celu osobno (umowa, zgoda, obowiązek prawny, uzasadniony interes).
19. **Rynki i języki.** Polityka istnieje po polsku, angielsku i niemiecku; region USA jest „w przygotowaniu” (lista oczekujących). Czy dla każdego rynku potrzebna osobna wersja i inne przepisy (UK GDPR, prawo USA przy otwarciu regionu).
20. **Stwierdzenia marketingowe.** „Zgodnie z RODO” i „Serwery w UE” na stronie głównej (`lm_region_eu_p`) oraz „nie jesteś od nas uzależniony, możesz w każdej chwili przenieść się na własny serwer” (`l2_tr2_p`; przeniesienie wymaga pełnej kopii danych, dostępnej na prośbę): czy wymagają zmiany do czasu zatwierdzenia dokumentów.

## 9. Czego brakuje od właściciela

- **Dane administratora:** nazwa, adres, NIP/REGON (lub inne numery), e-mail kontaktowy. Wpisać w `app/src/config.ts` (`LEGAL_CONTROLLER`); polityka pokaże je od razu po zbudowaniu frontu.
- **Wartości produkcyjne retencji** (tabela w punkcie 6): `RETENTION_DAYS` oraz ustawienie „dane po zawieszeniu” w konsoli admina, `DELETION_WARNING_DAYS`, `GDPR_DELETE_DELAY_HOURS`, `UNVERIFIED_ACCOUNT_TTL_DAYS`, `ALERT_LOG_RETENTION_DAYS`, `AUDIT_LOG_RETENTION_DAYS`, `OUTBOX_RETENTION_DAYS`, `WEBHOOK_EVENTS_RETENTION_DAYS`, `SCHOOL_LINK_TTL_DAYS`, `KEEP_*` i `KEEP_B_*`. Najprościej ustawić produkcję na wartości domyślne z kodu. Jeśli któraś ma być inna, polityka pokazuje dziś wartość domyślną, więc trzeba zmienić `RETENTION` w `app/src/features/legal/dataFlows.ts` razem z oczekiwaniem w `dataFlows.test.ts` (test porównuje `RETENTION` z domyślnymi wartościami kodu).
- **Umowy z dostawcami:** które umowy powierzenia i które mechanizmy transferu są zawarte (Stripe, Resend, Twilio, Cloudflare, Google); region konta Resend i Twilio; dostawca skrzynki za Cloudflare Email Routing.
- **Hosting:** kraj i zabezpieczenie fizyczne serwera produkcyjnego; szyfrowanie wolumenów.
- **Włączone kanały alarmów w produkcji** (SMS, push, Telegram, e-mail) i nadawca SMS.
- **Statystyki:** czy produkcyjny build frontu ma `VITE_UMAMI_WEBSITE_ID`.
- **Konta administracyjne:** kto ma konto w konsoli admina i z jaką rolą.
- **Czas życia logów** na serwerze (rotacja po rozmiarze).

## 10. Teksty zmienione w tym PR (do przeglądu)

Baner „Szkic” i wersja dokumentu bez zmian. Zmienione albo nowe klucze (`app/src/i18n/locales/{pl,en,de}.json`, te same klucze we wszystkich trzech):

- **O eksporcie (AUD-184), teraz mówią, co działa w panelu (pliki CSV z Raportów i z Leków i pomiarów) i że pełną kopię wysyłamy na prośbę e-mailem:** `faq_a5`, `faq_a7`, `lm_region_eu_p`, `bk_susp`, `cancel_p2`, `del_p`, `del_cd_p`, `del_cd_p_admin`, `del_cd_p_sched`, `del_sched_p`, `susp_p2`, `dun_s_p` (nieużywany), `act_export_csv` (dawniej `act_export_soon`), `terms_p4`, `privacy_p4`.
- **Polityka prywatności (AUD-185), nowe:** blok administratora `privacy_ctrl_*` (pokazuje się po uzupełnieniu `LEGAL_CONTROLLER`), odbiorcy i podmioty przetwarzające `privacy_proc_*` (jeden klucz na odbiorcę, nagłówek, wstęp i zdanie o transferach), okresy przechowywania `privacy_ret_*`. Istniejące `privacy_p1` i `privacy_p5` bez zmian.
- **Aplikacja mobilna (10.10.2026), nowy:** `privacy_proc_fcm` (Firebase Cloud Messaging; wieczorem uzupełniony o treść alarmów z wartością glikemii). Test `dataFlows.test.ts` przypina treść sygnału do kodu wysyłki.
- **Testy:** `app/src/i18n/exportPromises.test.ts`, `app/src/features/dashboard/ExportTexts.http.test.tsx`, `app/src/features/legal/PrivacyPolicy.test.tsx`, `app/src/features/legal/dataFlows.test.ts`, `backend/test/integration/csv-after-suspension.test.ts`.
