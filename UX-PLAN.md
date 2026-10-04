# GlucareHub (dawniej robocza nazwa GlucoHost) – plan UX i wymagania backendu

> Nazwa produktu jest **robocza** i zmienia się w jednym miejscu: `prototype/assets/config.js` → `GH.cfg.brand` (domena instancji: `GH.cfg.domain`). Prototyp: `prototype/index.html` (czysty HTML/CSS/JS, zero zasobów zewnętrznych, działa z `file://`). Skróty URL: `?lang=pl|en|de`, `?theme=dark|light`, `?reset=1`, `?noproto=1` (ukrywa menu ekranów prototypu).

## 1. Persony

| Persona | Kontekst | Potrzeby | Obawy | Konsekwencje dla UI |
|---|---|---|---|---|
| **Rodzic dziecka z T1D** (np. Anna, 38 l.) | Śledzi glikemię dziecka w szkole/nocą; często zmęczona, mało czasu, średnia wiedza techniczna | Uruchomić w kilka minut, alarmy, udostępnienie drugiemu rodzicowi/nauczycielowi | „Czy to zadziała w nocy?”, „Czy dane są bezpieczne?”, „Co jak się wyłączy?” | Prosty kreator, jasne komunikaty o dostępności (beta bez SLA), RODO, strona statusu, duże cele dotykowe |
| **Dorosły z T1D** (np. Piotr, 29 l.) | Zna CGM/xDrip+/AAPS, chce własny Nightscout bez utrzymywania serwera | Kontrola: własny adres, API_SECRET, jednostki, progi, eksport | Vendor lock-in, utrata historii | Pola zaawansowane widoczne, eksport i kopie w panelu, brak „ukrytych” ograniczeń |
| **Opiekun / partner / dziadkowie** (np. Ola) | Ogląda cudzy Nightscout, płaci lub jest dopisywana | Prostota, czytelność, mało konfiguracji | Pomyłka w konfiguracji, nieczytelne alarmy | Konta obserwatorów (plan Plus), duży kontrast, język lokalny |

## 2. Główny flow

```mermaid
flowchart TD
    A[Landing: hero + cennik + status beta] --> B{Wolne miejsca beta?}
    B -- nie --> W[Formularz listy oczekujących] --> WM[E-mail: pozycja na liście] --> B2[Zaproszenie gdy zwolni się miejsce]
    B -- tak --> C[Krok 1: plan i okres]
    B2 --> C
    C --> D[Krok 2: konto + zgody RODO/regulamin/dane zdrowotne]
    D --> E[Krok 3: dane Nightscout: subdomena, API_SECRET, jednostki, progi, źródło, strefa, język]
    E --> F{Cena > 0?}
    F -- nie --> G[Krok 4: bez płatności, data końca triala, zgoda na odnawianie]
    F -- tak --> H[Krok 4: PayPal / BLIK / karta + zgoda na odnawianie]
    H -- BLIK odrzucony --> H2[Komunikat błędu: nowy kod lub PayPal] --> H
    G --> P[Zakładanie instancji: płatność, kontener, baza, SSL, gotowe]
    H --> P
    P --> M1[E-mail: potwierdzenie]
    P --> DASH[Panel klienta]
    DASH --> R[E-mail: przypomnienie 3 dni przed]
    R --> Q{Płatność udana?}
    Q -- tak --> DASH
    Q -- nie --> PD[Dunning: baner + ponowienia] --> S{Opłacone w terminie?}
    S -- tak --> DASH
    S -- nie --> SU[Instancja zawieszona, dane zachowane 60+14 dni] --> DEL[Usunięcie po okresie karencji / eksport]
    DASH --> CAN[Anulowanie: dostęp do końca okresu] --> SU
```

## 3. Zasady UX dla zdrowia

1. **Spokój i jasność** – jeden główny cel na ekran, ciepłe tło (#FAF7F2), wyciszone kolory; czerwień tylko dla realnych błędów/zawieszenia.
2. **Uczciwość o dostępności** – oznaczenie **Beta**, brak obietnicy SLA (cennik, regulamin, stopka, FAQ, status). Liczby uptime na statusie są *zmierzone*, nie *obiecane*.
3. **To nie wyrób medyczny** – stały disclaimer w stopce + zgoda w kreatorze (checkbox). Zalecenie: „zostaw alarmy w aplikacji CGM”.
4. **Kontrast i dostępność (WCAG 2.1 AA)** – kontrast ≥ 4,5:1 (sprawdzany skryptem `tools/audit.mjs` w 2 motywach × 3 językach × 2 szerokościach), cele dotykowe ≥ 44 px, focus widoczny, `aria-live` dla dostępności subdomeny/postępu, brak informacji przekazywanej samym kolorem (badge = ikona kropki + tekst), `prefers-reduced-motion`.
5. **Dane zdrowotne = RODO art. 9** – osobna, wyraźna zgoda; eksport i usunięcie konta w panelu; dane logowania do źródeł szyfrowane; hasła/sekrety nie trafiają do `localStorage`.
6. **Nie strasz, informuj** – dunning w 3 etapach (przypomnienie → nieudana płatność z terminem → zawieszenie z zachowaniem danych i eksportem).
7. **Zero wiedzy technicznej** – domyślne wartości, generator API_SECRET z miernikiem siły, live-sprawdzanie adresu, podpowiedzi per źródło danych.
8. **Odwracalność** – anulowanie z potwierdzeniem i możliwością wznowienia, restart z ostrzeżeniem, usunięcie konta wymaga wpisania słowa.

## 4. Mapa ekranów (hash-routes)

| Ekran | Route | Uwagi |
|---|---|---|
| Landing (hero, jak to działa, cennik, FAQ, stopka) | `#/`, `#/how`, `#/pricing`, `#/faq` | pasek wolnych miejsc beta, przełączniki okres/waluta |
| Kreator 1–4 | `#/order/1` … `#/order/4` | podsumowanie zamówienia z boku; `?demo=1` wypełnia dane |
| Stan: BLIK odrzucony | `#/order/4/blik-error` | |
| Stan: cena 0 zł | `#/order/4/free?demo=1` | „Bez płatności – karta niepotrzebna” |
| Zakładanie instancji | `#/provision` (`?hold=3` – zatrzymany krok) | animowany progres, link do instancji |
| Panel klienta | `#/dashboard` | instancja, subskrypcja, **backupy (ostatni backup, eksport)**, faktury, ustawienia, strefa ryzyka |
| Stany panelu | `#/dashboard/pastdue`, `/suspended`, `/empty`, `/loading` | dunning banner, zawieszenie, pusty, skeleton |
| Panel admina | `#/admin` | MRR, klienci, filtr, zawieś/wznów, miejsca beta, ostatnie webhooki |
| Maile | `#/emails` | potwierdzenie + przypomnienie 3 dni przed |
| **Status** | `#/status` (docelowo `status.<domena>`) | komponenty, instancje online/offline, 30 dni, incydenty |
| **Lista oczekujących** | `#/waitlist` | gdy limit osiągnięty (`#/sim/full` symuluje) |
| Regulamin / Prywatność | `#/terms`, `#/privacy` | regulamin zawiera ostrzeżenie o becie |

## 5. Rekomendacje konwersji (rynek zagraniczny)

- **Trial bez karty (0 zł/€0)** – najniższa bariera; konkurenci dają 1–2 tyg. (nightscout.cloud: 1 tydzień; diab.ninja: 7 dni „napisz do nas”). Prototyp: 14 dni, przypomnienie 3 dni przed końcem, zawieszenie zamiast usunięcia.
- **Roczna zniżka widoczna na przełączniku** (prototyp: ok. 17% – „2 miesiące gratis”) oraz pokazanie ceny/mies. przy rozliczeniu rocznym.
- **Pricing psychology**: 3 plany, środkowy wyróżniony („Most popular”), kotwica w planie Plus, ceny kończące się na .49/.99 lub okrągłe roczne; waluta lokalna (EUR domyślnie, PLN dla PL, USD) – nightscout.pro podaje, że lokalne waluty oszczędzają klientom opłat bankowych.
- **Zaufanie**: serwery w UE, RODO, otwarty status z incydentami, eksport/usunięcie danych, brak ukrytego SLA. Uczciwe „beta, bez SLA” ogranicza rozczarowania.
- **Limit miejsc + lista oczekujących** jako mechanizm niedoboru (prawdziwego, nie sztucznego) – pasek wolnych miejsc na landingu.
- **Minimalizacja tarcia**: subdomena z live-checkiem, generator sekretu, PayPal/BLIK/karta, magic link zamiast hasła.
- **Językowo**: EN domyślnie, PL/DE pełne; ES/FR/NL w przełączniku jako „wkrótce”. Format dat/walut przez `Intl`.

## 6. Płatności – wnioski z sieci (stan na 2026-09-30)

- **Stripe + BLIK**: strona Stripe (docs.stripe.com/payments/blik) podaje BLIK w PLN dla klientów z Polski; „Recurring payments: Yes (Private preview)”. Changelog Stripe (2026-04-22) dodaje BLIK do Stripe Billing (Subscriptions, Invoices, Checkout) jako *off-session recurring* w Polsce, tylko PLN, mandat elastyczny (Model O), do 2000 PLN/transakcję; wymaga wersji API `2026-04-22.preview`. BLIK podaje, że płatności cykliczne działają w 8 bankach (PKO BP, Millennium, Erste, ING, Alior, Nest, Credit Agricole, SGB). → **Realne, ale świeże i (wg dokumentacji) w preview – zweryfikować dostęp na koncie.** Konta Stripe z wielu krajów (m.in. DE, IE, FR, GB, US, PL) mogą przyjmować BLIK.
- **Stripe + PayPal**: PayPal przez Stripe dostępny dla firm z listy krajów europejskich (m.in. PL, DE, NL, IE, FR, ES); waluty m.in. EUR, USD, PLN; „Recurring payments: Yes, but might require approval”; wspiera Subscriptions i Invoicing.
- **PayPal bezpośrednio + BLIK**: dokumentacja PayPal (developer.paypal.com/blik) – BLIK tylko PLN, redirect, tylko *order capture*; **„Billing agreements … are not supported”** → BLIK przez PayPal **nie nadaje się do subskrypcji**.
- **Wniosek**: najprostsza architektura na start = **Stripe Billing jako jeden dostawca** (karty + PayPal (po akceptacji) + BLIK recurring (po włączeniu preview)) z webhookami; fallback dla BLIK: jednorazowa płatność BLIK + ręczne odnowienie (przypomnienie e-mail) lub BLIK zapisany (reusable BLIK off-session) po zatwierdzeniu. Przelewy24/PayU jako alternatywa dla PL – niesprawdzane w tym badaniu (**brak danych**).
- Uwaga podatkowa: sprzedaż B2C do UE → VAT OSS; Stripe Tax / faktury. Do potwierdzenia z księgowym.

## 7. Wymagania dla backendu wynikające z UI

### Endpointy (REST, JSON)
| Endpoint | Cel |
|---|---|
| `POST /auth/register`, `POST /auth/login`, `POST /auth/magic-link`, `POST /auth/logout` | konto (hasło lub magic link), zgody zapisane z timestampem i wersją regulaminu |
| `GET /plans?currency=` | plany, ceny, okresy (źródło prawdy dla landingu i kreatora) |
| `GET /capacity` | wolne miejsca beta (`total`, `taken`) |
| `POST /waitlist` | zapis na listę (email, plan, źródło, zgoda), zwraca pozycję |
| `GET /subdomains/check?name=` | dostępność (rate-limit, blacklista zastrzeżonych: admin, status, api…) |
| `POST /orders` | tworzy zamówienie + Stripe Checkout/SetupIntent; zwraca `client_secret`/URL |
| `POST /payments/blik` | kod BLIK 6 cyfr → potwierdzenie (lub przez Payment Element) |
| `GET /instances/:id`, `POST /instances/:id/restart`, `POST /instances/:id/secret`, `POST /instances/:id/export` | panel klienta |
| `GET /instances/:id/backups`, `POST /instances/:id/backups/export` | lista backupów (data, rozmiar), pobranie |
| `POST /subscription/cancel`, `POST /subscription/resume`, `POST /subscription/change-plan` | zarządzanie subskrypcją |
| `GET /invoices`, `GET /invoices/:id/pdf` | historia płatności |
| `DELETE /account` | usunięcie konta i danych (RODO), po wpisaniu potwierdzenia |
| `GET /status` (publiczne, cache) | komponenty, liczba instancji online/offline, incydenty, uptime 30 dni |
| `GET /admin/customers`, `POST /admin/customers/:id/suspend|resume`, `GET /admin/metrics` | panel admina (MRR, statusy), rola `owner`, audit log |

### Webhooki i zdarzenia
- **Stripe**: `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated|deleted`, `payment_method.attached`, `charge.dispute.created`, `mandate.updated` (BLIK). Weryfikacja podpisu, idempotencja po `event.id`.
- **PayPal** (jeśli bezpośrednio): `BILLING.SUBSCRIPTION.ACTIVATED|CANCELLED|SUSPENDED|PAYMENT.FAILED`, `PAYMENT.SALE.COMPLETED`.
- **Zdarzenia wewnętrzne**: `instance.provision.requested/step/ready/failed`, `instance.suspended/resumed`, `reminder.due_in_3d`, `dunning.retry`, `backup.completed/failed`, `waitlist.invited`.

### Maszyna stanów
`trial → active → past_due (ponowienia D+1, D+3, D+5) → suspended (dane 60+14 dni: 60 dni zawieszenia + 14 dni okresu karencji; łącznie 74 dni do usunięcia) → deleted`; `active → canceled (dostęp do końca okresu) → suspended → deleted`. Cena 0: trial kończy się zawieszeniem bez karty.

### Provisioning
Kolejka zadań (idempotentne kroki): kontener Nightscout → baza (Mongo/Postgres) → cert SSL (Let’s Encrypt, wildcard DNS) → reverse proxy (Traefik/Caddy na QNAP – **sprawdzić zasoby sprzętu, izolację i backup off-box**) → healthcheck → mail „gotowe”. Limit miejsc egzekwowany po stronie serwera.

### Niefunkcjonalne
Szyfrowanie sekretów (KMS/sops), brak przechowywania danych kart (tokeny), backupy (np. co 6–24 h, retencja wg planu, off-box), monitoring + publiczny status, logi audytowe, RODO (rejestr czynności, DPA z procesorami, DPIA – dane zdrowotne), rate-limity, e-mail transakcyjny (SPF/DKIM/DMARC).

## 8. Konkurencja (tylko dane z pobranych stron, 2026-09-30)

Pełna tabela: `research/porownanie-konkurencji.md`.

| Usługa | Plan | Cena | Co w cenie | Trial |
|---|---|---|---|---|
| diab.ninja | Standard | 45 PLN/rok | auto-aktualizacje, monitoring 99,9%, SSL, backupy codzienne 30 dni, subdomena, import ustawień, alerty | 7 dni – „napisz do nas” |
| nightscout.cloud | 1 plan | 2 EUR/mies. | 10 GB bazy, wszystkie moduły, subdomena + SSL, 99,9%, UE, 2FA/passkeys, import Dexcom/LibreLink/Glooko/CareLink/Tandem | 1 tydzień |
| nightscout.pro | 1 plan | £3.99 / 1 mies. | hands-off, unlimited storage/transfer, auto-aktualizacje | brak danych |
| nightscout4u.com | Regular – Yearly | €36 / instancję / rok | 99% uptime, do 5 instancji, zewn. MongoDB, env vars, raporty i eksport, 1,5 GB, priorytetowe wsparcie; +4 GB €5/rok, +9 GB €10/rok | brak danych (są „trial terms”) |
| ns.10be.de | 1/3/6/12 mies. | €4.99 / €13.99 / €25.99 / €49.99 (od 01.10.2026: 5.99 / 16.99 / 30.99 / 59.99) | unlimited storage/traffic, monitoring, status page, importy, eksport CSV, backupy 47 dni, 99,0% uptime | brak danych |

**Pozycjonowanie GlucareHub (prototyp)**: Standard €3.49/mies. (€34.90/rok) – w środku stawki (10be €4.99–5.99, nightscout.cloud €2, nightscout.pro £3.99, 4u ≈ €3/mies. przy rocznym); wyróżniki: trial 14 dni bez karty, PayPal+BLIK+karta, PL/EN/DE, uczciwe „beta bez SLA”, publiczny status, backupy i eksport w panelu. Ceny w prototypie są testowe.

## 9. Ryzyka / do decyzji
- Prawne: regulamin i polityka prywatności (szkic) – weryfikacja prawnika; dane zdrowotne (art. 9), DPIA; brak roszczeń medycznych.
- Operacyjne: hosting na QNAP – dostępność łącza/zasilania, backup off-site, limit miejsc zależny od RAM/CPU.
- Płatności: BLIK recurring w Stripe – potwierdzić dostęp (preview) i wymogi; PayPal recurring w Stripe „may require approval”.
- Marka: GlucareHub (dawniej robocza nazwa „GlucoHost”), domena glucarehub.com. Znak towarowy do sprawdzenia.
