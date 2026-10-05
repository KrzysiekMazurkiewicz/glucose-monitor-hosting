# Uzgodnienia miedzy planami jednostek i i18n (finalne plany zbiorcze jeszcze NIE powstaly)

Czekam na raporty `plan-units-front`, `plan-i18n-mechanism`, `plan-i18n-site`. Po nich powstana `zbiorczy-jednostki.md` i `zbiorczy-i18n.md`. Tu: rozstrzygniecia, ktore juz wyslalem planistom (kraj konta, numeracja migracji 037-041, wlasciciel formaterow glikemii).

---

## Start zadan 3 (i18n) i 4 (jednostki), faza 1 (2026-10-05T08:03:13.162Z, wiadomosc team-leada do wlasciciela)

Dwa kolejne zadania ruszyły w osobnych agentach, każde w fazie 1: tylko badanie repo i plan, bez zmian w kodzie i bez dostępu do NAS-a.

**Internacjonalizacja (P16)**, trzech agentów:
- `plan-i18n-mechanism`: audyt tekstów na sztywno z liczbami (panel, admin, strona, maile i wiadomości z backendu), docelowy mechanizm (klucze EN, PL pełne, DE/CS/UK szkielet, ICU z poprawną liczbą mnogą dla języków słowiańskich), reguła lint blokująca tekst na sztywno, admin po angielsku z tłumaczeniem PL oraz wytyczne dla tłumacza z kontekstem przy każdym kluczu. Zaplanuje też stopniowe wdrożenie lintu, bo równolegle inni agenci dopisują teksty.
- `plan-i18n-recipients`: locale użytkownika i odbiorcy (język, data, 12/24 h, separator, pierwszy dzień tygodnia). Dotyczy to przypadku „babcia po polsku, tata po niemiecku” na jednym koncie.
- `plan-i18n-site`: strona główna z `/pl`, `/en`, `/de`, hreflang i Accept-Language (SEO dla aplikacji SPA), słownik terminów per rynek (HbA1c/A1C, sensor/CGM, Libre kontra Dexcom), formatowanie dat i liczb w panelu oraz ekran zmiany locale.

**Jednostka glikemii jako cecha osoby**, dwóch agentów zamiast jednego:
- `plan-units-backend`: przechowywanie w mg/dL, przeliczanie i zaokrąglanie (progi 3,0/3,9/10,0/13,9), synchronizacja z `DISPLAY_UNITS` Nightscouta w obie strony, domyślna jednostka z kraju konta, treść alarmów i maili oraz test, że przełączenie jednostki nie zmienia momentu alarmu.
- `plan-units-front`: audyt wystąpień „mg/dL” na wszystkich ekranach, wspólna warstwa formatowania, listy progów generowane z definicji, wybór jednostki osoby i test statyczny „0 wystąpień poza warstwą formatowania”.

Zadania dzielą ze sobą kilka rzeczy, więc je uzgodniłem:
- **Kraj konta:** zaprojektuje go tylko `plan-region-model`, a pozostali agenci opiszą tylko swoje potrzeby. Z kraju wynikają region, domyślna jednostka i domyślny język.
- **Dwie osie:** język i formaty liczb należą do odbiorcy, a jednostka glikemii do osoby. Komunikat alarmu to więc wartość w jednostce osoby, z separatorem i językiem odbiorcy.

Po ich raportach zbiorę osobno plan każdego z trzech zadań (regiony, i18n, jednostki), z pytaniami i listą plików, a Ty odpowiesz „ok”. Implementacja pójdzie na osobnych gałęziach od `main` z pełnymi testami, a gotowy produkt dostaniesz do „scal i wdróż”. Mam teraz osiem agentów planujących (trzech od regionów, trzech od i18n, dwóch od jednostek), więc raporty mogą przyjść w dowolnej kolejności.

Kopie zapasowe idą równolegle, bez zmian: hotfix H0 trzeba wdrożyć najpóźniej w sobotę 10.10.

---

## Rozstrzygniecie team-leada do plan-units-front (2026-10-05T08:25:46.015Z)

Kontrakt KRAJU KONTA (wspólna zależność, właścicielem jest plan-region-model; używaj go zamiast własnego pola): `accounts.country` = ISO 3166-1 alfa-2 WIELKIMI literami, nullable (NULL = brak opinii i zachowanie jak dziś); w ISO Wielka Brytania to GB (nie UK), Grecja GR, Kosowo XK; odczyt `GET /v1/me` → `country: string | null`; podpowiedź do formularza `GET /v1/country/hint` → `{ country: 'PL' | null, source: 'ip' | 'language' | null }` (front nie widzi nagłówka CF-IPCountry, więc pyta backend; nic nie zapisuje); zapis tylko deklaracją użytkownika: pole w rejestracji (`POST /v1/signup` + `country?`), `PUT /v1/me/country` (dozwolone, gdy NULL albo przed pierwszą osobą; potem 409 `country_locked`), checkout przy NULL, admin PUT; zmiana kraju NIE rusza istniejących osób (wartości pochodne, jak jednostka, zapisują się na osobie przy jej tworzeniu). Plan jednostek: przy NULL kreator pyta o jednostkę wprost (bez cichego domyślnego wyboru); mapowanie kraj → jednostka trzymaj jako stałą w kodzie pod kluczami ISO (dodaj UA do mmol/L, DE → pytanie). W kroku 1 kreatora pojawi się pole „Kraj” (plan region-product), więc podpowiedź jednostki może się od razu aktualizować po wyborze kraju.

---

## Rozstrzygniecie team-leada do plan-i18n-recipients (2026-10-05T08:25:49.887Z)

Kontrakt KRAJU KONTA (wspólna zależność, właścicielem jest plan-region-model; nie projektuj własnego pola): `accounts.country` = ISO 3166-1 alfa-2 WIELKIMI literami, nullable (NULL = brak opinii i zachowanie jak dziś); w ISO Wielka Brytania to GB (nie UK); odczyt `GET /v1/me` → `country`; podpowiedź `GET /v1/country/hint`; zapis wyłącznie deklaracją użytkownika (rejestracja, `PUT /v1/me/country` do pierwszej osoby, potem wsparcie). Reguły z ich planu, ważne dla Ciebie: backend NIGDY nie przelicza `accounts.locale` z kraju po fakcie, a odbiorcy alarmów NIE dziedziczą kraju konta. Kraj może być wyłącznie podpowiedzią domyślnego locale przy rejestracji (np. przy NULL zostaje język przeglądarki), a mapowania kraj → locale trzymaj jako stałą w kodzie pod kluczami ISO. Uzgodnione też: formater glikemii `formatGlucose(mgdl, {units, locale, labels?})` z planu `plan-units-backend` (wartość w jednostce OSOBY, separator i cyfry z locale ODBIORCY), więc Twój model locale odbiorcy ma dostarczać `locale` dla tego formatera.

---

## Rozstrzygniecie team-leada do plan-i18n-site (2026-10-05T08:25:52.588Z)

Kontrakt KRAJU KONTA (wspólna zależność, właścicielem jest plan-region-model; nie projektuj własnego pola): `accounts.country` = ISO 3166-1 alfa-2 WIELKIMI literami, nullable (NULL = brak opinii); w ISO Wielka Brytania to GB (nie UK); odczyt `GET /v1/me` → `country`; podpowiedź do formularza `GET /v1/country/hint` → `{ country, source: 'ip' | 'language' | null }` (front nie widzi CF-IPCountry, więc pyta backend); zapis tylko deklaracją użytkownika (rejestracja, `PUT /v1/me/country`). Dla Twojego zakresu: rynek (kraj) ≠ język (locale); treść strony per rynek i słownik terminów wiąż z rynkiem, a język z locale użytkownika; w kreatorze zamówienia pojawi się pole „Kraj” w kroku 1 (plan region-product), a mapowania kraj → rynek/locale trzymaj jako stałą w kodzie pod kluczami ISO.

---

## Rozstrzygniecie team-leada do plan-units-backend (2026-10-05T08:27:07.940Z)

Decyzja koordynacyjna (K0): numery migracji: 037 regiony (z `accounts.country`), 038 dziennik zgód, 039 telemetria węzłów, 040 = Twoja migracja jednostek (`040_person_glucose_units.sql`), 041 locale odbiorcy (i18n). Zależność: Twoje K2 po scaleniu migracji 037 (kolumna kraju) i po zmianach regionu w `customer.ts`/`provisioning.ts`. Kolumna miejsca danych to `instances.data_region` (nie `region`). Kraj konta: kontrakt od plan-region-model (ISO-2 wielkie litery, GB nie UK; UA dodaj do mmol/L). Decyzje 1–5 z Twojej części 7 przedstawię właścicielowi razem z planem jednostek po raporcie plan-units-front.

---

## Rozstrzygniecie team-leada do plan-i18n-recipients (2026-10-05T08:27:10.312Z)

Decyzja koordynacyjna: numery migracji: 037 regiony (z `accounts.country`), 038 dziennik zgód, 039 telemetria węzłów, 040 jednostki osoby, 041 = Twoja migracja locale (`041_locale_model.sql`). Twój R2 po scaleniu 037 i 040, bo formater glikemii zależy od jednostki osoby. Wspólny `PATCH /v1/me` uzgodniony z krajem konta: kraj ma własne trasy (`PUT /v1/me/country`, reguły blokady po pierwszej osobie), więc w `PATCH /v1/me` zostaje locale, localeFormat i timezone, bez kraju. Decyzje 1–5 z Twojej części 8 przedstawię właścicielowi razem z planem i18n po raportach plan-i18n-mechanism i plan-i18n-site.

---

## Rozstrzygniecie team-leada do plan-i18n-recipients (2026-10-05T08:29:30.419Z)

Rozstrzygnięcie sprzeczności między planami (wiadomości Wam się minęły): `formatGlucose`, `formatGlucoseDelta`, `formatGlucoseRange` i etykiety jednostek ZOSTAJĄ W TWOIM `backend/src/i18n/format.ts` (to Ty masz locale odbiorcy, `formatToParts`, 12/24 h i katalogi etykiet `common.unit.mgdl` / `common.unit.mmol`). Plan units (`plan-units-backend`) już to przyjął w swojej aktualizacji: jego `backend/src/domain/glucose-units.ts` daje tylko liczby i typ (`GlucoseUnit`, `MGDL_PER_MMOL = 18.0182`, `toDisplay`, `displayFractionDigits`, `fromDisplay`, `personUnits(row)`), a jego test statyczny zabrania dzielenia przez 18.xx i `toFixed` poza tym modułem, więc `format.ts` ma wołać `toDisplay`. Twoje wymagania do formatera (nadpisanie separatora `decimal`, wariant bez jednostki dla zmiany w Telegramie, znaki delty U+2212 i „±0”, zwykła spacja przed jednostką, domyślne etykiety „mg/dL” i „mmol/L”, żeby złote testy nie drgnęły) stają się wymaganiami na Twoją implementację. Cofnij więc zdanie z poprawki, że przyjmujesz `formatGlucose` z modułu jednostek. Kolejność scalania po stronie jednostek: K1 (moduł liczb) przed Twoim R3. Reszta Twojej poprawki (kraj tylko jako podpowiedź przy rejestracji, `PATCH /v1/me` bez kraju, jedna stała `FALLBACK_ZONE`) przyjęta.

---

## Rozstrzygniecie team-leada do plan-units-backend (2026-10-05T08:29:33.158Z)

Potwierdzam podział (Twoja aktualizacja jest właściwa): formatery glikemii i etykiety jednostek są w `backend/src/i18n/format.ts` (plan-i18n-recipients), a Twój `backend/src/domain/glucose-units.ts` daje tylko liczby i typ. W międzyczasie plan-i18n-recipients napisał poprawkę zakładającą odwrotnie (że formater jest u Ciebie); rozstrzygnąłem to u niego: formater zostaje w i18n i woła Twoje `toDisplay`. Nic nie zmieniaj w swoim planie poza tym, co już przesłałeś; wymagania i18n wobec formatera (nadpisanie separatora, wariant bez jednostki, delta U+2212, etykiety jako klucze) są jego sprawą.

---

