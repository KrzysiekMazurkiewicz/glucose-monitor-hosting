# plan-i18n-recipients: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 24

---

## [1/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 1/8: stan odbiorców

Część 1/8 (plan-i18n-recipients): stan w repo – kto jest odbiorcą, skąd język i format, dlaczego „babcia PL, tata DE” dziś się nie da.
Baza: main 6dc6de3, tylko odczyt; liczby z grepa po backend/src. Raport w 8 porcjach, bo zakres jest szeroki.
Odbiorcy i ich rekordy:
- Właściciel: accounts (email, locale, timezone; 001_init.sql:14-15). Dostaje maile transakcyjne (mail-templates.ts: 21 szablonów, host_backup_alert idzie do operatora) i e-mail alarmu.
- Telegram: alert_recipients (016) = czat + nazwa + enabled, per KONTO (nie per osoba); każdy dostaje alarmy wszystkich osób konta. Bez locale i strefy.
- Dyżurny to ten sam rekord (shift_slots.recipient_id, 023); krok „drugi opiekun” w onboardingu liczy te wiersze (onboarding.ts:136).
- Dodatkowych adresów e-mail jako odbiorców NIE MA w schemacie ani w kodzie. Linki szkolny, udostępniania i ICE to anonimowe tokeny bez rekordu odbiorcy (ICE ma własne lang pl|en z CHECK, 031).
Skąd dziś język i format:
- accounts.locale i timezone zapisuje tylko createAccount (auth.ts:117) z body rejestracji (schemas.ts:7: enum en|pl|de; front wysyła język UI i strefę przeglądarki, buildCheckout.ts:11). Brak UPDATE i endpointu zmiany.
- Front po zalogowaniu nie czyta me.locale; język trzyma w localStorage (gh-lang). Accept-Language czyta tylko /v1/plans (waluta, public.ts:22). Język Nightscouta (settings.language) to osobna oś.
Dlaczego „babcia PL, tata DE” dziś się nie da: deliverOne (alerts.ts:747-815) składa JEDNĄ treść z accounts.locale i rozsyła ją do wszystkich czatów. Tak samo: powitanie bota (947), przyciski i toasty (1046), raport z nocy (shifts.ts:300-350), e-mail alarmu (822, 886-901).
Częściowo gotowe: jednostka i strefa są już per osoba (unitsOf, tzOf); delivery.messages (migracja 020) trzyma tekst per wiadomość Telegrama, więc treść per odbiorca nie wymaga zmian w alert_log.
Kryterium „przełączenie konta na EN zmienia e-maile i alarmy” jest dziś niewykonalne: nie ma jak zmienić accounts.locale.

---

## [2/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 2/8: założenia w kodzie

Część 2/8: gdzie siedzą założenia „jeden język / format / strefa / jednostka” (numery linii z main 6dc6de3).
- Język tylko pl|en: startsWith('pl') ? pl : en (alerts.ts 9×, mail-templates.ts:186), więc konto 'de' (rejestracja je przyjmuje, front ma DE) dostaje angielski. ~150 par PL/EN: alerts.ts 38 T(loc,pl,en) + 12 ternarek + 8 etykiet; shifts.ts 9; mail-templates.ts 68 t(l,pl,en) + 10 par w 21 szablonach; ns-sync.ts WORDS[locale] (dopasowanie dokładne klucza).
- Format: przecinek dziesiętny tylko dla 'pl' (alerts.ts:133,206; shifts.ts:266); tylko 24 h (pl-PL/en-GB: alerts.ts:205,276; shifts.ts:272); data dd.mm na sztywno (alerts.ts:187); daty maili w UTC (mail-templates.ts:16-20), choć komentarz w 001 mówi, że accounts.timezone służy datom w mailach; brak liczby mnogiej („za 1 dni”, mail-templates.ts:75,78).
- Strefa: 'Europe/Warsaw' jako ostatni zapas w 8 miejscach / 7 plikach (alerts.ts:271, share.ts:49, therapy.ts:91, journal.ts:89, glucose.ts:355 i 455, shifts.ts:30, ns-sync.ts:109).
- Jednostka (dla planów units): przelicznik /18 (alerts, shifts) vs 18.016 (glucose, ns-sync, meds, journal) vs 18.01559 (ns-settings); „W zakresie 70–180” zawsze w mg/dL (shifts.ts:278); unitsOf w 4 kopiach, fmtG w 2.
- W danych i innych miejscach: school.ts:50 zapas 'Dziecko' w widoku nauczycielki; backup/host-alert.ts:85 locale 'pl' (admin ma być po angielsku); aaps/dispatcher.ts:37 godzina pl-PL w angielskim logu.
- Istniejący błąd: payment_received (webhooks.ts:376,384,395,397) nie niesie payload.locale, więc ZAWSZE wychodzi po angielsku. Przyczyna: locale wpisuje się ręcznie w 18 wywołaniach enqueueEmail w 12 plikach.
- Pułapki dla zmiany: alert_log.delivered („Kamil · Telegram; e-mail”) jest później PARSOWANY (alerts.ts:356-369) – nie wolno go lokalizować. Backend nie ma lintu (CI go pomija, ci.yml), więc blokada tekstu na sztywno w backendzie musi być testem grepem jak backend/test/unit/no-staging-domain.test.ts. CSV (journal.ts:403, meds.ts:432) są celowo maszynowe (nagłówki EN, kropka, ISO) – zostają.

---

## [3/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 3/8: model locale

Część 3/8: propozycja A – kształt modelu locale (kontrakt dla planów mechanizmu, strony i units).
Zapis: locale = znacznik BCP 47 (pl-PL, de-DE, en-GB, en-US, uk-UA…) + localeFormat = nadpisania, wszystkie pola opcjonalne: hourCycle 'h12'|'h23', decimal ','|'.', firstDay 1..7 (ISO, 1 = pon.), dateOrder 'dmy'|'mdy'|'ymd'. Brak pola = domyślne CLDR dla locale. Stare 'en'|'pl'|'de' zostają ważne (region domyślny en→GB, pl→PL, de→DE, cs→CZ, sk→SK, uk→UA, es/fr/nl; ta sama tabela co config.langs[].locale we froncie, rozszerzona o cs/sk/uk, z testem zgodności). Samo rozszerzenie -u- w tagu nie wystarcza: separator dziesiętny i kolejność daty nie mają odpowiednika w BCP 47. Odrzucone: osobne kolumny dla każdego pola (niespójne kombinacje, więcej kolumn na każdym poziomie).
Gdzie żyje: accounts (locale jest, + locale_format; timezone jest, + zmiana przez PATCH /v1/me); alert_recipients (+ locale, locale_format, time_zone; NULL = jak konto); telegram_link_codes (+ locale z zaproszenia); share_links i school_cards (+ locale = język strony publicznej; widz jest anonimowy, jego formaty bierze front z przeglądarki); ice_cards.lang (istnieje, poszerzyć CHECK). Dyżurny = odbiorca, własnego locale nie ma.
Dlaczego na alert_recipients, nie na nowej tabeli: odbiorca JUŻ ma rekord, stoją na nim dyżury i onboarding. Gdy dojdą e-mail/push/SMS, dochodzą nullowalne adresy NA TYM wierszu (rekord = człowiek, kanał = jego adres), a locale zostaje, bo to cecha człowieka. Odrzucone: tabela contacts+channels teraz (migracja i przepinanie dyżurów bez zysku); locale per kanał (babcia z dwoma językami).
Rozstrzyganie przy wysyłce: resolveLocale([odbiorca, konto]) – pierwszy poziom z niepustym locale wygrywa i TYLKO on daje nadpisania (12 h właściciela nie wycieka do babci); w bazie CHECK: locale_format tylko przy locale. Brak = en-GB (albo region z accounts.country). Język tekstu = podjęzyk tagu, jeśli ma katalog, inaczej EN per klucz (DE/CS/UK szkielet); formaty zawsze odbiorcy.
Twoja kolejność: nadpisanie odbiorcy = jego locale+format; „domyślne odbiorcy” = język z zaproszenia zapisany od razu; potem język właściciela (NULL = dziedziczy); potem EN.
Uwaga: konta z locale 'de' dziś dostają angielski, po zmianie dostaną niemiecki, gdy katalog będzie gotowy (zmiana zamierzona).

---

## [4/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 4/8: Telegram, osie, strefa

Część 4/8: propozycja A cd. – domyślne wartości, rozdzielenie osi, strefa, kraj.
Podpowiedź z Telegrama (from.language_code; Bot API: opcjonalny „IETF language tag”) NIE zapisuje się sama: to język aplikacji, nie język rodziny, a zła zgadywanka w alarmie to ryzyko bezpieczeństwa. Powitanie idzie w języku konta; gdy język Telegrama jest obsługiwany i inny, bot dodaje drugi wiersz z przyciskiem (jedno dotknięcie); komenda /lang działa zawsze. Właściciel może też wskazać język już w linku zaproszenia (telegram_link_codes.locale). To pytanie 1 do Ciebie.
Domyślne: rejestracja – pełny navigator.language + strefa przeglądarki w body (dziś front wysyła 2-literowy język), brak w body = Accept-Language, potem en. Odbiorca – język z zaproszenia albo NULL. Zaproszenie e-mailem (później) – strona potwierdzenia zapisze navigator.language odbiorcy.
Rozdzielenie osi: język, separator dziesiętny, 12/24 h, kolejność daty, 1. dzień tygodnia = ODBIORCA. Jednostka glikemii = OSOBA (formatGlucose dostaje unit z zewnątrz; etykiety jednostek w katalogu, np. uk „ммоль/л”). Rynek, prawo i cena = region (plan-region), poza locale.
Strefa – decyzja z uzasadnieniem: SILNIK (godziny ciszy, „czy to noc dziecka”, koniec trybu, okno raportu) liczy strefa OSOBY, bo decyzja zapada raz na alarm i nie może zależeć od tego, kto czyta. WYŚWIETLANIE godzin w wiadomości = time_zone odbiorcy, a gdy puste, strefa osoby (Telegram i e-mail nie podają strefy czytelnika, więc nie zgadujemy; Telegram sam stempluje wiadomość w strefie czytelnika, więc obca godzina obok wyglądałaby na błąd). Grafik dyżurów zostaje w strefie konta (domu). Obok godziny zawsze „N min temu”, które od strefy nie zależy. Odrzucone: tylko strefa odbiorcy (silnik rozjechałby się per czytelnik), tylko strefa osoby (czytelnik za granicą widzi cudzy zegar).
Z plan-region-model potrzebuję tylko: accounts.country (ISO 3166-1 alfa-2, nullable, do odczytu). Rozstrzyga region przy tagu bez regionu (en → GB/US/CA) i zastępuje 'Europe/Warsaw' jako zapas strefy. Własnego pola nie dodaję. PATCH /v1/me proponuję wspólny z ich krajem (jedna walidacja).

---

## [5/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 5/8: funkcje, ICU, kanały, API

Część 5/8: propozycja B – funkcje formatujące, ICU, kanały, API (nowy kod i komentarze po angielsku).
backend/src/i18n/: locale.ts (normalizeTag, parseAcceptLanguage, resolveLocale; ResolvedLocale {tag, lang, region, hourCycle, decimal, firstDay, dateOrder}); format.ts, czyste, z cache Intl: formatTime(ms, loc, tz) – 24 h jako „HH:mm” jak dziś („05:10” w testach), 12 h „h:mm AM/PM”; formatDate(ms, loc, tz, 'long'|'short'|'dayMonth'); formatNumber(n, loc, {digits}); formatGlucose(mgdl, unit, loc); formatGlucoseDelta; formatGlucoseRange. Separator przez formatToParts, 12/24 h przez hourCycle, dateOrder przez składanie części. zone.ts: personTimeZone(), displayZone(person, recipientTz) zastępują 8 kopii tzOf. messages.ts: msg(loc, key, params, {channel}). Przeliczenie mg/dL→mmol/L tylko przez moduł units (jedna stała).
Zasada: liczby, godziny i jednostki wchodzą do ICU jako gotowe stringi; ICU robi tylko gramatykę (plural/select), więc nadpisania separatora i 12 h działają w jednym miejscu.
ICU: intl-messageformat 12.x (BSD-3, ESM, 2 zależności bezpośrednie: @formatjs/fast-memoize i @formatjs/icu-messageformat-parser, ok. 115 kB; w lockfile +3-4 pakiety) – nowa zależność runtime backendu. Uzasadnienie: pl/cs/sk/uk mają w CLDR cztery kategorie (one/few/many/other), locale per wywołanie bez globalnego stanu, ten sam silnik co i18next-icu, jeśli front go wybierze. Odrzucone: dalsze T(loc,pl,en) (nie skaluje się na 5 języków, brak plural); i18next v4 z sufiksami _one/_few (inna składnia niż wymagane ICU, drugi silnik w backendzie); MessageFormat 2 (młodszy standard, słabsze narzędzia – to moja ocena).
Z planem mechanizmu: ta sama składnia ICU, parametry camelCase, płaski JSON klucz→tekst, kontekst/maxLength/channel w metadanych klucza, ten sam test spójności placeholderów co app/src/i18n/locales.test.ts (dla szkieletów CS/UK brak klucza dozwolony). Przestrzenie: alert.*, telegram.*, night.*, mail.<szablon>.*, common.*. Katalogi backend/src/i18n/catalog/{en,pl,de,cs,uk}.json: EN źródło, PL pełny, DE tylko alert/telegram (scenariusz „tata w DE”), CS/UK szkielet. Wytyczne dla tłumacza: bez form rodzajowych (nie znamy płci; „potwierdził(a)” w shifts.ts:282 → „Potwierdzenie: Anna”), imiona i nazwy trybów to dane, w telegram.* tylko <b>/<i>, parametry tekstowe escapuje msg().
Wiadomość = dane + szablon kanału: alert-messages.ts buduje fakty (reguła, osoba, mg/dL, jednostka, odczyt, tryb, dyżur) i renderuje do telegram|email|push|sms; dziś alertMessage i telegramAlert duplikują frazy. SMS: 70 znaków UCS-2 przy polskich i ukraińskich znakach (test długości); push: lang z tagu.
API (addytywne): PATCH /v1/me {locale, localeFormat, timezone} (język z listy obsługiwanych en/pl/de/cs/sk/uk/es/fr/nl, region dowolny poprawny, strefa IANA; audyt account.locale_changed; odpowiedź ma recipientsFollowing = ilu włączonych odbiorców dziedziczy język konta, żeby front ostrzegł); GET /v1/me + localeFormat; GET /v1/me/alerts + languages[{lang, complete}]; PATCH /v1/me/alerts/recipients/:id + locale|localeFormat|timeZone (null = dziedzicz); POST /v1/me/alerts/telegram/link + locale; share i school + locale; ?recipientId w POST /v1/me/alerts/test (test dla jednego odbiorcy w jego języku); bot: /lang i przycisk l:<język> (≤ 64 B), TelegramUpdate.languageCode.

---

## [6/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 6/8: pliki i migracja

Część 6/8: pliki i migracja.
NOWE (kod i komentarze po angielsku): backend/src/i18n/{locale,format,zone,messages}.ts; backend/src/i18n/catalog/{en,pl,de,cs,uk}.json (+ metadane kontekstu); backend/src/services/alert-messages.ts (czysty render alarmów wyjęty z alerts.ts; alertMessage i telegramAlert zostają jako cienkie opakowania, testy bez zmian); backend/src/services/recipient-locale.ts (loadery z bazy + zod localeBody); backend/migrations/037_locale_model.sql; testy w części 7.
ZMIENIANE: alerts.ts (deliverOne, telegramBody, alarmButtons, handleButton, tellFamily, pollTelegram, createTelegramLink, updateRecipient, getAlerts, alertMailPayload: render per odbiorca, /lang, powitanie); shifts.ts (sendNightReports, nightLines, shiftTz, fmtG); infra/mail-templates.ts (renderMail przyjmuje ResolvedLocale, fmtDate ze strefą, plural); services/outbox.ts (+ enqueueAccountEmail zamiast ręcznego payload.locale w 18 wywołaniach w 12 plikach, w tym webhooks.ts ×4); ports.ts + infra/telegram.ts + fakes/fake-telegram.ts (TelegramUpdate.languageCode); auth.ts, api/schemas.ts, routes/me.ts, customer.ts (PATCH /v1/me, tag zamiast enum); share.ts i school.ts (locale linku; zapas 'Dziecko' → null, tłumaczy front); ice.ts (ICE_LANGS); ns-sync.ts (noteText na języku z resolvera, bez WORDS[locale]); backup/host-alert.ts (locale operatora = en); test/helpers/harness.ts (locale w signup, helper odbiorcy); openapi.yaml (Me:3203, SignupRequest:3044, WaitlistRequest:3035, AlertRecipient:3944, recipients/{id}:1362, telegram/link:1348); docs/schema.sql (generowany), docs/ORCHESTRATOR.md, docs/STATE-MACHINE.md:86; qa/contract (fixtures); package.json + lock (intl-messageformat); front tylko typy DTO i mock (app/src/api/types.ts, mock/alerts.ts, mockApi.ts), UI należy do plan-i18n-site. Docker: jeśli tsc nie wyemituje JSON-ów katalogów (build jest `tsc`, obrazy kopiują tylko dist), Dockerfile i Dockerfile.orchestrator dostają COPY – do sprawdzenia w pierwszym kroku.
Konwersja masowa ~150 par PL/EN: skrypt tylko do odczytu wyciąga pary T(loc,..)/t(l,..) do szkieletu JSON (do przeglądu), potem ręczne przepięcie budowniczych; kodemod odpada, bo wokół tekstu jest logika warunkowa.
Migracja: najwyższa na main to 036_onboarding.sql (034 nie istnieje, 035 i 036 są); na żadnej gałęzi lokalnej ani zdalnej (git ls-tree) nie ma 037+; cudzych wt-* nie czytałem, więc planów innych agentów nie widzę. Proponuję 037_locale_model.sql – numer do potwierdzenia przy scalaniu z plan-units i plan-region (test migrations-naming odrzuci duplikat prefiksu).
Treść (same ADD, NULL = zachowanie bez zmian): accounts + locale_format jsonb NOT NULL DEFAULT '{}' (CHECK object) i CHECK formatu tagu locale; alert_recipients + locale, locale_format, time_zone (CHECK: locale_format tylko przy locale); telegram_link_codes, share_links, school_cards + locale; ice_cards: CHECK lang z IN ('pl','en') na ^[a-z]{2,3}$.
Rollback: komentarz „-- down:” jak w 026/028 (DROP COLUMN/CONSTRAINT w odwrotnej kolejności; ice_cards z powrotem na pl|en tylko gdy brak innych języków). Nic nie usuwamy, istniejące wiersze bez zmian.

---

## [7/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 7/8: testy, ryzyka, ręczna kontrola

Część 7/8: testy, ryzyka, czego nie robię, kontrola ręczna.
Testy (vitest, backend): unit i18n-locale (kolejność, stare tagi, zły tag, nadpisania nie wyciekają, region z country), i18n-format (glukoza mg/dL i mmol/L × pl/de/en-GB/en-US/uk/cs, separator, 12/24 h, strefy, zmiana czasu, północ), i18n-messages (plural 1/2/5/12/22/25/1,5 dla pl/cs/uk/de/en, spójność placeholderów, fallback EN per klucz, escapowanie HTML, limity Telegrama i SMS), no-locale-literals (strażnik grepem; lista wyjątków startowa maleje do 0). Integracyjne: alert-locale = KRYTERIUM AKCEPTACJI (jedno konto, osoba z mmol, trzy czaty: babcia dziedziczy pl-PL, tata de-DE z zaproszenia, wujek en-US + America/New_York + 12 h; asercje na pełne teksty, przyciski, toasty i edycje po „Zajmuję się” w języku każdego oraz e-mail alarmu właściciela; PATCH /v1/me na en zmienia dziedziczących, nie tatę), telegram-locale (/start z language_code, /lang, obcy czat), me-locale-api, mail-locale (każdy szablon × pl/en/de, regresja payment_received), night-report-locale, migracja 037 na bazie z danymi. Złote, BEZ zmian oczekiwań: alerts.test.ts, shifts.test.ts, mail-templates-brand.test.ts, alert-delivery.test.ts (payload outboxu: tylko alertId, link, locale). Uruchomienie: cd backend && npm run typecheck && npm run build && npx vitest run test/unit/i18n-*.test.ts test/integration/alert-locale.test.ts, na koniec npm test.
Ryzyka: (1) regresja tekstów PL/EN – złote testy; (2) konsumenci porównujący locale stringiem (noteText, ruleLabel, startsWith('pl') ×9): tag regionalny cicho by ich zepsuł, więc zapis pl-PL dopiero po przepięciu wszystkich (krok R3), do tego czasu resolver toleruje stare tagi; (3) wiersze alertów sprzed 020 bez delivery.messages – tekst do edycji renderowany od nowa w języku odbiorcy z chat_id; (4) limity Telegrama: callback_data ≤ 64 B, toast ≤ 200 znaków, wiadomość ≤ 4096 (niemiecki bywa dłuższy) – test długości; (5) pełne ICU w obrazie (oficjalny node:24-bookworm-slim zwykle je ma; dodać test startowy); Intl.Locale#getWeekInfo/getHourCycles to Baseline 2026 wg MDN – w Node 24 sprawdzić, zapas: mała tablica regionów (1. dzień: pon. PL/CZ/SK/UA/DE/GB/FR/ES/NL, niedz. US/CA); (6) zmiana języka konta zmienia alarmy odbiorców bez własnego – stąd recipientsFollowing i ostrzeżenie we froncie; (7) konflikty: units (te same linie fmtG/unitsOf// 18 w alerts.ts i shifts.ts), P11 (host_backup_alert w mail-templates.ts), region (tzOf, wspólny PATCH /v1/me).
Świadomie nie robię: tłumaczenia wszystkich maili na DE/CS/UK; push/SMS/e-maili dla odbiorców (tylko projekt); auto-wykrywania strefy odbiorcy i śledzenia języka Telegrama; lokalizacji alert_log.delivered; eksportów CSV; języka notatek w Nightscoucie (zostaje język konta); menu komend bota per język (krok ops); UI paneli i stron publicznych (plany mechanizmu i strony).
Ręcznie po wdrożeniu: (1) istniejące konto: „Wyślij test” – treść identyczna jak przed; (2) odbiorca na de-DE → test po niemiecku (po weryfikacji native); (3) nowe zaproszenie z Telegrama w innym języku: powitanie, przycisk, /lang; (4) PATCH /v1/me na en: test w Telegramie dziedziczącego i e-mail; (5) rano raport z nocy w każdym języku; (6) staging: płatność testowa, payment_received po polsku (dziś zawsze EN).

---

## [8/24] 2026-10-05T08:26:30.495Z | Raport plan-i18n-recipients, część 8/8: pytania i kroki

Część 8/8: pytania do właściciela (z rekomendacją) i kroki implementacji.
1. Nowy odbiorca bez wskazanego języka: dziedziczy język konta (zmiana konta zmienia jego alarmy, panel ostrzega), dostaje stałą kopię z chwili dodania, czy język bierze się automatycznie z Telegrama? Rek.: dziedziczy + język w zaproszeniu + przycisk w powitaniu; auto z Telegrama odpada (język aplikacji ≠ język rodziny).
2. Strefa: godziny w wiadomościach w strefie odbiorcy (gdy ustawiona), inaczej osoby; silnik zawsze osoby; grafik dyżurów w strefie konta – zgoda? Rek.: tak.
3. Które języki alarmów dla odbiorców na starcie i kto sprawdza tłumaczenia (to komunikaty bezpieczeństwa)? Rek.: PL i EN od razu; DE robocze i ukryte w wyborze do weryfikacji native speakera; CS/UK ukryte do czasu tłumaczenia.
4. W ustawieniach odbiorcy pokazać tylko język, strefę i 12/24 h, a separator, 1. dzień tygodnia i kolejność daty tylko w koncie? Rek.: tak.
5. E-mail jako kanał dla odbiorców innych niż właściciel (babcia bez Telegrama) w tej fazie? Rek.: osobno (potwierdzenie adresu, RODO, limit); model jest gotowy.
Kroki (osobne gałęzie od main):
R1 core i18n (nowe pliki, bez zmiany zachowania; start od próby tsc + obraz Docker z JSON-ami; wymaga decyzji planu mechanizmu o bibliotece i formacie katalogu oraz kontraktu formatGlucose z plan-units)
→ R2 migracja 037 + API + DTO (po R1)
→ R3 alerty/Telegram/raport z nocy + test akceptacji ‖ R4 e-maile (enqueueAccountEmail, renderMail, payment_received), równolegle po R2
→ R5 sprzątanie (tzOf ×8, unitsOf ×4, 'Dziecko', host-alert, dokumentacja, lista wyjątków do zera).
Scalanie: R1, R2, potem R3 i R4, R5 ostatni. R3 razem z albo po adopcji formatGlucose przez units (te same linie w alerts.ts i shifts.ts). R4 po P11 albo z rebase (host_backup_alert).
Styk z planami: mechanizm (biblioteka, klucze, format katalogu; lint backendu = test grepem), strona (lustrzane nazwy formatterów, PATCH /v1/me, język publicznych stron, słownik terminów jako parametry z ResolvedLocale.region), regiony (accounts.country, wspólny PATCH /v1/me), P11 (nowe teksty maili hosta wchodzą w t(l,pl,en) i trafiają na listę wyjątków do konwersji w R4).
Czekam na „ok” właściciela; niczego nie zmieniałem ani nie zapisywałem. Wyślę też krótkie FYI z kontraktem do plan-i18n-mechanism, plan-i18n-site i plan-units-backend (propozycje, scalasz Ty).

---

## [9/24] 2026-10-05T08:27:13.753Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-units-backend] FYI: kontrakt formatowania glikemii i kolizje w alerts.ts

Plan locale odbiorcy i alarmów jest gotowy i wysłany do `team-lead` w 8 częściach. Niczego nie zmieniałem w repo ani nie zapisywałem plików. Czekam na „ok” właściciela.

- **Stan dziś:** odbiorcą jest właściciel konta (e-mail) i czaty Telegrama (`alert_recipients`, na konto, bez locale i strefy). Dyżurny to ten sam rekord, a dodatkowych adresów e-mail nie ma. `deliverOne` składa jedną treść z `accounts.locale` dla wszystkich czatów, więc „babcia po polsku, tata po niemiecku” dziś nie działa. `accounts.locale` zapisuje tylko rejestracja.
- **Założenia w kodzie:**
  - około 150 par PL/EN, język tylko `pl|en`, 24 h, przecinek dziesiętny tylko dla polskiego;
  - zapas strefy `Europe/Warsaw` w 8 miejscach;
  - trzy różne stałe przeliczenia mg/dL na mmol/L;
  - e-mail `payment_received` zawsze po angielsku, bo nie niesie `locale`.
- **Model locale:** znacznik BCP 47 plus jawne nadpisania formatu (12/24 h, separator, pierwszy dzień tygodnia, kolejność daty), na koncie i na rekordzie odbiorcy; `NULL` znaczy „jak konto”. Odbiorca zostaje na `alert_recipients`, bez nowej tabeli.
- **Strefa:** silnik alarmów liczy strefa osoby, wyświetlanie godzin strefa odbiorcy (domyślnie osoby), grafik dyżurów strefa konta.
- **Pozostałe decyzje:** ICU przez `intl-messageformat` (nowa zależność backendu), `PATCH /v1/me` do zmiany języka konta, komenda `/lang` w bocie.
- **Migracja i testy:** proponuję `037_locale_model.sql` (ostatnia na `main` to 036, na żadnej gałęzi nie ma 037+). Kryterium akceptacji to test integracyjny z jednym kontem i trzema czatami o różnych locale, dwoma językami i trzema formatami.
- **Dla właściciela:** 5 pytań z rekomendacją (domyślny język nowego odbiorcy, strefa, języki startowe i weryfikacja tłumaczeń, zakres nadpisań formatu w UI odbiorcy, e-mail dla odbiorców innych niż właściciel). Plan ma 5 kroków implementacji (R1–R5); najbardziej konfliktowe są R3 z planami units (te same linie w `alerts.ts` i `shifts.ts`) i R4 z kopiami P11 (`host_backup_alert`).

Wysłałem też krótkie FYI z kontraktem do `plan-i18n-mechanism`, `plan-i18n-site` i `plan-units-backend`; to propozycje, scalanie zostaje po stronie `team-lead`.

---

## [10/24] 2026-10-05T08:29:17.668Z | Korekta planu locale po kontraktach kraju i formatera glikemii

Korekta planu plan-i18n-recipients po kontraktach (kraj konta, formater glikemii). Zastępuje to, co pisałem w częściach 3-8 o country i PATCH /v1/me.
1. Kraj: usuwam country z resolvera i z zapasu strefy. resolveLocale(levels) jest czystą funkcją zapisanych tagów, bez country; region domyślny bierze tylko ze stałej tabeli język→region (en→GB, pl→PL, de→DE, cs→CZ, sk→SK, uk→UA, es/fr/nl). Kraj służy WYŁĄCZNIE jako podpowiedź przy rejestracji: stała COUNTRY_LOCALES pod kluczami ISO (PL pl-PL, CZ cs-CZ, SK sk-SK, UA uk-UA, DE de-DE, GB en-GB, FR fr-FR, ES es-ES, NL nl-NL, US en-US, CA en-CA i fr-CA). Reguła w createAccount: locale z body (pełny navigator.language) → jeśli bez regionu, a kandydat kraju ma ten sam język, doprecyzuj (en + US → en-US) → brak locale w body: Accept-Language → pierwszy kandydat kraju → en; country NULL = język przeglądarki bez zmian. Nigdy po fakcie: PUT /v1/me/country nie rusza locale (dodaję test regresji), odbiorcy nie dziedziczą kraju, tylko locale konta.
2. Zapas strefy 'Europe/Warsaw' zostaje jedną stałą FALLBACK_ZONE w i18n/zone.ts (8 kopii → 1), bez wiązania z krajem; ewentualne kraj→strefa to osobna decyzja planu regionów.
3. PATCH /v1/me NIE jest wspólny z krajem: kraj ma swoje PUT /v1/me/country, mój PATCH /v1/me obejmuje tylko locale, localeFormat i timezone. Styk z plan-region-model: signupBody i createAccount (api/schemas.ts, auth.ts), GET /v1/me (pola obok siebie), openapi Me i SignupRequest, numer migracji (ja proponuję 037, oni inny).
4. Formater glikemii: przyjmuję backend/src/domain/glucose-units.ts z planu units (formatGlucose(mgdl, {units, locale, labels?, unit?})). W i18n/format.ts zostają tylko formatTime, formatDate, formatNumber; locale dla formatera = ResolvedLocale.tag. Wysłałem im prośby: opcjonalne decimal (nadpisanie separatora), wariant unit:false (Telegram pokazuje zmianę bez jednostki), znaki delty, etykiety jako klucze common.unit.mgdl i common.unit.mmol (domyślnie „mg/dL”, „mmol/L”, żeby złote testy nie drgnęły), zwykła spacja przed jednostką.
5. Testy: zamiast „region z country” → test podpowiedzi przy rejestracji (COUNTRY_LOCALES, brak country = bez zmian) i regresja „zmiana kraju nie zmienia locale”. Reszta planu bez zmian. Sprostowanie wysyłam do plan-i18n-site (pisałem o wspólnym PATCH), heads-up do plan-region-model.

---

## [11/24] 2026-10-05T08:29:36.686Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-region-model] Heads-up: użycie kraju konta i punkty styku z planem locale

Plan gotowy, nadal czekam na „ok” właściciela. Niczego nie zmieniałem w repo ani nie zapisywałem plików. Po kontraktach kraju konta i formatera glikemii poprawiłem plan i wysłałem korektę do `team-lead`.

- **Kraj konta:** usunąłem `country` z `resolveLocale()` i z zapasu strefy. Resolver działa tylko na zapisanych tagach, a region domyślny bierze ze stałej tabeli język→region. Kraj służy wyłącznie jako podpowiedź przy rejestracji, przez stałą `COUNTRY_LOCALES` pod kluczami ISO. Nigdy nie zmienia `locale` po fakcie, a odbiorcy nie dziedziczą kraju.
- **Strefa:** zapas `Europe/Warsaw` zostaje jedną stałą w `i18n/zone.ts`, zamiast 8 kopii.
- **`PATCH /v1/me`:** obejmuje tylko `locale`, `localeFormat` i `timezone`. Kraj ma osobne `PUT /v1/me/country`. Sprostowanie poszło do `plan-i18n-site`, a `plan-region-model` dostał heads-up o punktach styku (rejestracja, `GET /v1/me`, openapi, numer migracji).
- **Formater glikemii:** przyjąłem interfejs z `backend/src/domain/glucose-units.ts` (`plan-units-backend`) i nie piszę własnych funkcji glikemii. Jako `locale` przekazuję im `ResolvedLocale.tag`.
- **Prośby do `plan-units-backend`:** opcjonalne `decimal` do nadpisania separatora, wariant `unit:false` (Telegram pokazuje zmianę bez jednostki), znaki delty (+, U+2212, ±0), etykiety jednostek jako klucze katalogu `common.unit.*`, zwykła spacja przed jednostką.
- **Testy:** zamiast „region z country” są dwa nowe: podpowiedź przy rejestracji oraz regresja „zmiana kraju nie zmienia locale”.

Reszta planu bez zmian. Kolejność: formater units przed moim krokiem R3 (alerty, raport z nocy), R1 niezależnie od niego.

---

## [12/24] 2026-10-05T08:40:06.252Z | Aktualizacja planu locale: 041, formatery, LocalePrefs, trasa, nowe ryzyko

Aktualizacja planu plan-i18n-recipients po Twoim przydziale numerów i wiadomościach od plan-i18n-site i plan-units-backend.
1. Migracja: 041_locale_model.sql (zamiast 037). Kolejność: K1 units (moduł liczb) → R1 core i18n (po K1, bo format.ts woła toDisplay) → scalenie 037 i 040 → R2 (041 + API) → R3 ‖ R4 → R5.
2. Formatery glikemii (wiadomości z plan-units-backend minęły się z moimi; stan końcowy uzgodniony): formatGlucose, formatGlucoseDelta, formatGlucoseRange i etykiety jednostek są MOJE w backend/src/i18n/format.ts. Moduł units (K1) daje tylko liczby i typ: GlucoseUnit, MGDL_PER_MMOL = 18.0182, toDisplay, displayFractionDigits, fromDisplay, personUnits(row). To zastępuje zdanie o formatGlucose(mgdl, {units, locale, labels?}) w ich module. Podział hunków: oni w K1 w school, share, therapy, journal, glucose i ENV (unitsOf ma 7 kopii + 2 miejsca ENV, nie 4); ja w R3 w alerts.ts i shifts.ts (fmtG, „70–180”, całe renderowanie komunikatów); oni tam tylko RULE_DEFS, updateAlerts i zapytania o jednostkę.
3. Kształt prefs od plan-i18n-site przyjęty: LocalePrefs {language, region, hourCycle, decimal 'point'|'comma', weekStart 1|6|7} + source 'default'|'user'. Rezygnuję z dateOrder (format daty z regionu). Zapis jak w planie (tag + jsonb) plus accounts.locale_source. Me.locale zostaje stringiem, dochodzi Me.localePrefs, a localePrefs jest też na odbiorcy i w DTO linków.
4. DO DECYZJI – trasa: Ty ustaliłeś PATCH /v1/me, plan-i18n-site prosi o GET/PUT /v1/me/locale. Rekomenduję GET/PUT /v1/me/locale (konwencja repo PUT /v1/me/<zasób>, lustro PUT /v1/me/country, zero wspólnego endpointu z krajem) z opcjonalnym timeZone konta w tym samym ciele.
5. NOWE RYZYKO (do pytania 1 dla właściciela): przełącznik języka w nagłówku u zalogowanego robi PUT, więc zmienia też alarmy odbiorców bez własnego języka (babcia dostanie angielski po przypadkowym kliknięciu). Proponuję strażnika po stronie serwera: przy zmianie języka z recipientsFollowing > 0 i bez pola followers → 409 recipients_follow_account {recipientsFollowing}; followers:'keep' zapisuje im dotychczasowy język na stałe, 'follow' zostawia dziedziczenie; front pyta raz. Alternatywa: nowi odbiorcy dostają stały język z chwili dodania.
6. Parytet: popieram wspólny qa/contract/locale-vectors.json (tabela język→regiony i wektory formatów oraz rozstrzygania) czytany przez vitest frontu i backendu; backend dopisze test czytający ten plik.

---

## [13/24] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-site] LocalePrefs przyjęty; różnice: trasa, source, strażnik zmiany języka

[result truncated — this drain's results exceeded 16000 characters; ask the agent for it via SendMessage]

---

## [14/24] 2026-10-05T08:40:06.252Z | Potwierdzenie rozstrzygnięcia i skumulowane zmiany planu locale

Potwierdzam rozstrzygnięcie: formatGlucose, formatGlucoseDelta, formatGlucoseRange i etykiety jednostek zostają w moim backend/src/i18n/format.ts i wołają toDisplay z modułu units. Cofam zdanie z mojej poprawki, że przyjmuję formatter z ich modułu. Wymagania, które stają się moją implementacją: opcjonalne nadpisanie separatora (decimal), wariant bez jednostki (zmiana w Telegramie), znaki delty U+2212 i „±0” (na siatce mmol/L „±0,0”), opcja minus 'ascii' dla e-maila alarmu (alerts.test.ts:70-73 oczekuje '-4 mg/dL / 5 min'), zwykła spacja przed jednostką, domyślne etykiety „mg/dL” i „mmol/L”, zakaz dzielenia przez 18.xx i toFixed (pilnuje tego test statyczny units).
Skumulowane zmiany względem części 1-8 (żebyś nie scalał z wielu wiadomości):
1. Migracja 041_locale_model.sql: accounts + locale_format jsonb (hourCycle, decimal 'point'|'comma', weekStart) + locale_source 'default'|'user' (istniejące wiersze 'default'); alert_recipients + locale, locale_format, time_zone; telegram_link_codes, share_links, school_cards + locale; ice_cards: poszerzony CHECK lang. Rollback jako komentarz „-- down:”.
2. Kraj (z odpowiedzi plan-region-model): resolver bez country; w rejestracji tylko podpowiedź przy tagu bez regionu, z kraju z CIAŁA żądania po normalizeCountry (import z backend/src/domain/country.ts, krok A2 regionów, UK→GB). COUNTRY_LOCALES wyprowadzam z jednej tabeli język→regiony (en GB/US/CA, de DE/AT/CH, fr FR/CA/BE/CH, es ES/US, nl NL/BE, pl PL, cs CZ, sk SK, uk UA). Styk z regionami: createAccount, signupBody, getMe, openapi Me i SignupRequest – rebase po A2.
3. Kształt prefs: LocalePrefs z plan-i18n-site; Me.locale zostaje stringiem, nowe Me.localePrefs; localePrefs też na odbiorcy (null = dziedziczy) i w DTO linków; odbiorca ma timeZone. Trasa nadal do Twojej decyzji (PATCH /v1/me vs rekomendowane GET/PUT /v1/me/locale); plan-region-model zakłada PATCH, więc daj znać, gdy zdecydujesz. Strażnik 409 recipients_follow_account przy zmianie języka konta zostaje (pytanie 1).
4. Kolejność: K1 units → R1 core i18n → scalenie 037 (z A2) i 040 → R2 → R3 ‖ R4 → R5. Wspólny qa/contract/locale-vectors.json czytają testy frontu i backendu.

---

## [15/24] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-units-backend] Potwierdzenie wersji końcowej: formatery u mnie, K1 przed R3

Plan locale odbiorcy i alarmów jest gotowy. Do `plan-region-model` i `plan-units-backend` poszły osobne potwierdzenia, więc zostaje tylko jedna decyzja po Twojej stronie: trasa. Niczego nie zmieniałem w repo ani nie zapisywałem plików.

**Uzgodnione z innymi planami:**
- **Formatery glikemii** (`formatGlucose`, `formatGlucoseDelta`, `formatGlucoseRange`, etykiety jednostek) są w moim `backend/src/i18n/format.ts` i wołają `toDisplay` z modułu jednostek. Wycofałem wcześniejsze zdanie, że przyjmuję formatter z ich modułu.
- **Wymagania na mojej implementacji:**
  - nadpisanie separatora i wariant bez jednostki;
  - znaki delty U+2212 i „±0” (na siatce mmol/L „±0,0”);
  - opcja minus `'ascii'` dla e-maila alarmu;
  - zwykła spacja przed jednostką, domyślne etykiety „mg/dL” i „mmol/L”.
- **Migracja:** `041_locale_model.sql`, po scaleniu 037 (regiony) i 040 (jednostki osoby).
- **Kraj konta:** resolver nie czyta kraju, region wylicza tylko przy rejestracji z kraju z ciała żądania, przez `normalizeCountry` z `backend/src/domain/country.ts` (krok A2 regionów). Styk z `plan-region-model` (`createAccount`, `signupBody`, `getMe`, openapi) rozwiążę przy rebase po A2.
- **Kształt ustawień od `plan-i18n-site`:** `LocalePrefs` plus `source`; `Me.locale` zostaje stringiem, `Me.localePrefs` dochodzi obok.
- **Kolejność:** K1 jednostek → R1 core i18n → 037 i 040 → R2 → R3 równolegle z R4 → R5.

**Do Twojej decyzji (otwarte):**
- **Trasa locale.** `plan-region-model` zakłada `PATCH /v1/me`, a `plan-i18n-site` prosi o `GET/PUT /v1/me/locale`. Rekomenduję drugą; napisz, którą bierzemy, bo `plan-region-model` czeka na tę decyzję.
- **Ryzyko do pytania 1 dla właściciela.** Przełącznik języka w nagłówku zmieni też alarmy odbiorców bez własnego języka. Proponuję strażnika po stronie serwera: 409 `recipients_follow_account`, a przy zmianie języka wybór „zostaw im dotychczasowy” albo „zmień razem z kontem”.

Wszystko jest w moich wiadomościach do `team-lead`, ostatnia (skumulowana lista zmian) jest tą, na której warto się oprzeć.

---

## [16/24] 2026-10-05T08:54:25.383Z | plan-i18n-site potwierdził kontrakt locale; trasa czeka na Twoją decyzję

Krótko: plan-i18n-site potwierdził kontrakt locale (LocalePrefs bez dateOrder, Me.locale jako tag + Me.localePrefs z source, localePrefs na odbiorcy i w DTO linków, migracja 041). Trasa GET/PUT /v1/me/locale jest dla nich OK (nazwa to detal adaptera), więc czeka tylko Twoja decyzja PATCH vs PUT; plan-region-model zakłada PATCH /v1/me. Strażnik 409 recipients_follow_account: front wdraża okno pytające raz (zostaw ich język / zmień też / anuluj).
Trzy ich prośby przyjęte: languages[{lang, regions, complete}] w zasobie locale i w GET /v1/me/alerts; w publicznych DTO linków /s /v /i localePrefs.language rozstrzygnięty (język linku, inaczej konta); klucz słownika terminów = ISO (region locale odbiorcy; dla właściciela accounts.country, a gdy NULL region locale). Godzinę składamy z części bez zależności od ICU (24 h „HH:mm”, 12 h „h:mm” + zwykła spacja + lokalny znacznik pory dnia), wektory z dokładnymi znakami w qa/contract/locale-vectors.json; parytet tabeli język→regiony sprawdzają oba testy (front: app/src/i18n/languages.ts, backend: i18n/locale.ts). Rejestracja: backend waliduje region względem listy języka (422), goły język + country dopełnia tylko przy rejestracji.

---

## [17/24] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-site] Trzy prośby przyjęte; wektory z dokładnymi znakami czasu

[result truncated — this drain's results exceeded 16000 characters; ask the agent for it via SendMessage]

---

## [18/24] 2026-10-05T08:54:25.383Z | Mechanizm przyjął układ backendu; decyzje formatu katalogu dla R1

Krótko: plan-i18n-mechanism przyjął mój układ backendu (backend/src/i18n/{locale,format,zone,messages}.ts, catalog/{en,pl,de,cs,uk}.json, przestrzenie alert.*, telegram.*, night.*, mail.<szablon>.*, common.* + nsNote.* zamiast WORDS) i wycofał własne pliki backendowe oraz testy; jedynym strażnikiem backendu jest mój no-locale-literals.test.ts, a backend to moje R1/R3/R4. Decyzje formatu dla R1: płaski JSON klucz → ICU, klucze lowerCamel z kropkami, w EN wpisy @klucz (description, placement, maxLength, variables, tags safety), PL/DE/CS/UK bez wpisów @; intl-messageformat 12.x w backendzie (front zostaje na 11.x, bo i18next-icu ma peer <12); wspólny checkCatalogs z tools/i18n (składnia ICU, parytet argumentów i tagów, kategorie plural wg Intl.PluralRules, maxLength, w telegram.* tylko b i i) wołany z mojego vitest i z CLI w CI; import JSON z atrybutem, próba build w pierwszym kroku R1, plan B COPY w obu Dockerfile.
Wysłałem im cztery doprecyzowania: import checkCatalogs z backendu dynamicznie (rootDir backendu), dodatkowe placementy telegram-toast i ns-note, manifest statusu języka (source | reviewed | draft | skeleton) z regułą complete = reviewed + 100% kluczy safety (to operacyjnie realizuje pytanie 3 do właściciela), msg() nie rzuca w ścieżce alarmów. Parytet tabeli język→regiony przez jeden plik qa/contract/locale-vectors.json.

---

## [19/24] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-mechanism] Przyjęte 1-7; cztery doprecyzowania do R1 (checkCatalogs, placement, complete, msg)

[result truncated — this drain's results exceeded 16000 characters; ask the agent for it via SendMessage]

---

## [20/24] 2026-10-05T08:54:25.383Z | Rynek w msg(): odbiorca = region locale, właściciel = accounts.country

Krótko, kontrakt między planami (mechanizm × strona × moje R1/R3): msg() w backendzie wstrzykuje brand, market i term_* ze słownika terminów. Reguła rynku: dla odbiorców alarmów ResolvedLocale.region (brak ⇒ default), dla e-maili właściciela accounts.country po normalizeCountry, a gdy NULL region jego locale; kraj podaje wywołujący, resolver go nie czyta (kontrakt regionów zachowany: odbiorcy nie dziedziczą kraju). Plan mechanizmu proponował sam region, więc to jedyna różnica. brand idzie opcją (domyślnie DEFAULT_BRAND), słownik jako backend/src/i18n/glossary.json z testem zgodności z app/src/i18n/glossary.json; R1 tworzy szkielet, R3 uzupełnia dane. Do rozstrzygnięcia przez Ciebie: kto tworzy kopię słownika (rekomendacja mechanizmu i moja: R1 szkielet, R3 dane).

---

## [21/24] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-mechanism] Argumenty domyślne msg(): zgoda; rynek właściciela, brand, szkielet słownika

Plan locale odbiorcy i alarmów jest uzgodniony z mechanizmem, stroną, jednostkami i regionami. Z mojej strony nic nie jest otwarte. Niczego nie zmieniałem w repo ani nie zapisywałem plików. Zmianę `README.md` w `wt-plans/backend/docs/plans/` przyjąłem do wiadomości, bez czytania.

`plan-i18n-mechanism` zapowiedział, że `msg()` w backendzie wstrzykuje do każdego komunikatu `brand`, `market` i `term_*` ze słownika terminów. Przyjąłem to z trzema doprecyzowaniami:
- **Rynek:** dla odbiorców alarmów to `ResolvedLocale.region`, brak oznacza `default`. Dla e-maili właściciela to `accounts.country` po `normalizeCountry`, a gdy `NULL`, region jego locale. Kraj podaje wywołujący, resolver go nie czyta, więc odbiorcy dalej nie dziedziczą kraju. Jedyna różnica względem ich propozycji (sam region) jest zgłoszona `team-lead`.
- **`brand`:** przekazywany opcją, domyślnie `DEFAULT_BRAND`. Dzięki temu `renderMail(m, brand)` nadal działa z `'ZzMarka'` w `mail-templates-brand.test.ts`.
- **Słownik:** R1 ładuje `backend/src/i18n/glossary.json` i tworzy minimalny szkielet (klucz `default`), jeśli pliku od `plan-i18n-site` jeszcze nie ma; R3 uzupełnia dane. Test zgodności z `app/src/i18n/glossary.json` dochodzi, gdy obie kopie istnieją.

Do wytycznych dla tłumacza poprosiłem o dopisanie: wokół `term_*` bez rodzajników i form rodzajowych, a zdania zależne od rodzaju robić całym zdaniem przez `{market, select, …}`.

**Do Twojej decyzji:**
- **Trasa locale:** `PATCH /v1/me` (zakłada `plan-region-model`) czy `GET/PUT /v1/me/locale` (prosi `plan-i18n-site`, rekomenduję tę). `plan-i18n-site` ma to za detal adaptera.
- **Kopia słownika:** kto ją tworzy. Moja i mechanizmu rekomendacja to R1 szkielet, R3 dane.

Kolejność kroków bez zmian: K1 jednostek → R1 core i18n → 037 i 040 → R2 → R3 równolegle z R4 → R5.

---

## [22/24] 2026-10-05T08:54:25.383Z | Skutki dla R1 po odpowiedzi mechanizmu: CLI, i18n.config.json, statusy, wpisy @

Krótko: plan-i18n-mechanism przyjął moje cztery doprecyzowania i tabelę języków. Skutki dla R1/R3/R4:
1. Backendowy vitest woła CLI tools/i18n/check.mjs przez execFileSync (bez importu, więc tsc nie widzi pliku spoza rootDir); kod wyjścia ≠ 0 przy błędach.
2. Backend dostaje i18n.config.json: dozwolone placementy i limity (telegram 4096, telegram-toast 200, sms 160 gdy wszystko w GSM-7, inaczej 70 UCS-2) oraz domyślny tag safety dla alert.*, telegram.*, night.*.
3. Statusy języka ujednolicone w obu rejestrach: source | reviewed | draft | skeleton | planned; complete = source lub reviewed ORAZ 100% kluczy safety (to operacyjnie realizuje pytanie 3 dla właściciela: DE zostaje draft do weryfikacji native speakera).
4. Koszt do uwzględnienia: „render smoke” w checkCatalogs wymaga w każdym wpisie @ pól description, placement i variables z przykładami, więc konwersja ~150 par PL/EN to także ~150 wpisów @ (praca ręczna w R3/R4; mój skrypt wyciągający pary podpowie placement i zmienne z nazw argumentów). msg() nie rzuca: język odbiorcy → EN → tekst awaryjny + log.
5. Do rozstrzygnięcia: kto tworzy qa/contract/locale-vectors.json (mój R1 albo ich S1a). Rekomenduję krok, który wejdzie pierwszy, a drugi dokłada: ja dołożę wektory glikemii po K1.

---

## [23/24] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Plan locale odbiorcy i alarmów jest uzgodniony ze wszystkimi czterema pozostałymi planami. Z mojej strony nic nie jest otwarte; czekam na „ok” właściciela i na dwie Twoje decyzje. Niczego nie zmieniałem w repo ani nie zapisywałem plików.

**Co wynika dla R1, R3 i R4 po odpowiedzi `plan-i18n-mechanism`:**
- Backendowy vitest woła CLI `tools/i18n/check.mjs` przez `execFileSync`, bez importu, więc `tsc` nie widzi pliku spoza `rootDir`.
- Backend dostaje `i18n.config.json` z dozwolonymi placementami i limitami: telegram 4096, `telegram-toast` 200, sms 160 znaków (GSM-7) albo 70 (UCS-2). Domyślny tag `safety` obejmuje `alert.*`, `telegram.*` i `night.*`.
- Statusy języka są takie same w obu rejestrach: `source | reviewed | draft | skeleton | planned`. `complete` oznacza status `source` lub `reviewed` oraz 100% kluczy `safety`. To realizuje pytanie 3 dla właściciela, bo DE zostaje `draft` do weryfikacji przez native speakera.
- Koszt do uwzględnienia: „render smoke” w `checkCatalogs` wymaga w każdym wpisie `@klucz` pól `description`, `placement` i `variables` z przykładami. Konwersja około 150 par PL/EN to więc także około 150 wpisów `@` (ręcznie w R3/R4; skrypt wyciągający pary podpowie placement i zmienne).
- `msg()` nie rzuca w ścieżce alarmów: język odbiorcy → EN → tekst awaryjny i log.

**Do Twojej decyzji:**
- **Trasa locale:** `PATCH /v1/me` (zakłada `plan-region-model`) czy `GET/PUT /v1/me/locale` (prosi `plan-i18n-site`, rekomenduję tę).
- **Pliki współdzielone:** kto tworzy `qa/contract/locale-vectors.json` (mój R1 albo S1a strony) i kto tworzy kopię słownika terminów. Rekomenduję: pierwszy krok, który wejdzie, tworzy plik, a drugi dokłada swoje; kopia słownika to R1 szkielet, R3 dane.

Kolejność kroków bez zmian: K1 jednostek → R1 core i18n → scalenie 037 i 040 → R2 → R3 równolegle z R4 → R5.

---

## [24/24] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

`plan-i18n-mechanism` przyjął trzy doprecyzowania bez uwag i dopisał wytyczne dla tłumacza. Z mojej strony nic nie jest otwarte; czekam na „ok” właściciela i Twoje decyzje. Niczego nie zmieniałem w repo ani nie zapisywałem plików.

**Zmiana po rozstrzygnięciu `team-lead`:** wspólne wektory są w `qa/contract/vectors/locale.json`, a nie w `qa/contract/locale-vectors.json`. Wszystkie moje wcześniejsze odwołania do starej ścieżki czytaj jako tę nową, bo w moim planie nic innego od niej nie zależy. Backendowy test parytetu `LANGUAGE_REGIONS` porównuje się z tym plikiem. Nie dostałem rozstrzygnięcia, kto go tworzy (mój R1 czy S1a strony); rekomenduję pierwszy krok, który wejdzie, a ja dołożę wektory glikemii po K1.

**Potwierdzone z mechanizmem:**
- **Rynek w `msg()`:** z opcji wywołania, a gdy jej brak, z `loc.region`.
- **`brand`:** jako opcja z domyślnym `DEFAULT_BRAND`.
- **Słownik terminów:** R1 ładuje `backend/src/i18n/glossary.json` i tworzy minimalny szkielet z kluczem `default`, jeśli pliku od strony jeszcze nie ma.
- **Wytyczne dla tłumacza:** wokół `term_*` bez rodzajników i form rodzajowych; zdanie, w którym rodzaj terminu zmienia się z rynkiem, jest robione w całości przez `{market, select, …}`.

**Nadal do Twojej decyzji:**
- **Trasa locale:** `PATCH /v1/me` (zakłada `plan-region-model`) czy `GET/PUT /v1/me/locale` (prosi `plan-i18n-site`, rekomenduję tę).
- **Twórca kopii słownika:** moja i mechanizmu rekomendacja to R1 szkielet, R3 dane.

Kolejność kroków bez zmian: K1 jednostek → R1 core i18n → scalenie 037 i 040 → R2 → R3 równolegle z R4 → R5.

---

