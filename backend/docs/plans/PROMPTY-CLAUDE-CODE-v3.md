# GlucareHub – pakiet promptów dla Claude Code (wersja 3: Europa → USA, hosting zewnętrzny)

Stan na 5 paź 2026, v0.9.0-beta.1 (commit 5edecda). Każdy prompt jest samodzielny: wklej **blok wspólny** + jeden prompt. Wykonuj w kolejności z tabeli na końcu – pierwsze cztery (P11, P16, P14, P13) to fundamenty, od których zależą wszystkie następne. Po każdym wykonaniu wyślij mi raport w formacie z bloku wspólnego.

Co się zmieniło względem wersji 2: nowe P16 (i18n, angielski jako baza), P14 (region danych), P13 (jednostki per osoba), P15 (kanały alarmów); przepisane pod wiele rynków P2, P1, P5, P6, P8, P9, P12; nowa kolejność.

---

## Blok wspólny (wklej przed każdym promptem)

```
Pracujesz w repozytorium GlucareHub (glucarehub.com) – zarządzany hosting Nightscout
z panelem klienta (/dashboard/*), stroną główną (/) i panelem administratora (/admin/*).

Stan produkcji: v0.9.0-beta.1, jeden serwer qnap-test-1 (QNAP NAS w domu właściciela),
10 instancji (5 zatrzymanych, w tym konta testowe), limit 192 MB RAM na instancję,
MRR 0, 10 miejsc w becie. Stripe działa (karta i BLIK). Kopie nocne tylko na dysk
zewnętrzny NAS-a.

Kierunek produktu (obowiązuje w każdym zadaniu):
- Rynek: najpierw Polska, Czechy, Słowacja, Ukraina; potem Niemcy, Wielka Brytania,
  Francja, Hiszpania, Holandia; potem USA i Kanada. Nic nie może zakładać jednego
  kraju, języka, waluty, jednostki glikemii ani strefy czasowej.
- Angielski jest językiem bazowym kodu i tekstów (klucze, komentarze, teksty
  źródłowe); polski to tłumaczenie. Do czasu wykonania P16 nowe teksty dodawaj
  w istniejącym mechanizmie, ale nigdy na sztywno w komponentach.
- Jednostka glikemii (mg/dL lub mmol/L) jest cechą osoby, nie konta ani kraju.
- Każda osoba/instancja ma region danych (na start eu-central; później us-east).
  Hosting przejdzie z NAS-a do zewnętrznego dostawcy (Hetzner/OVH w UE, później
  Hetzner USA). Nie wiąż niczego z nazwą "qnap-test-1" ani z jednym serwerem.
- Kanały alarmów: push, SMS/telefon, Telegram, e-mail – Telegram nie jest domyślny.
- Budowanie AAPS jest funkcją tylko dla regionu UE (flaga per region).
- To nie wyrób medyczny: żadnych porad dawkowania, żadnych obietnic "zapobiega
  hipoglikemii". Zastrzeżenie na każdym ekranie dotykającym glikemii i insuliny.

Zasady pracy:
1. Zanim cokolwiek zmienisz: zbadaj repo (struktura, stack, routing, billing, i18n,
   testy, backend/ops/). Wypisz pliki, które dotkniesz, i plan. Czekaj na "ok".
2. Nie zmieniaj schematu bazy bez migracji z rollbackiem. Nie usuwaj danych.
3. Teksty UI krótkie, bez żargonu, w tonie istniejących. Dodając tekst, dodaj klucz
   EN i PL.
4. Bez nowych zależności bez uzasadnienia w planie.
5. Każda zmiana logiki ma test. Uruchom testy i lint przed zakończeniem.
6. Dane osobowe klientów z produkcji nie trafiają do kodu, testów ani raportu.

Raport po wykonaniu (dokładnie w tej strukturze, bo sprawdza go druga osoba):
A. Co zrobiłem – 5–10 zdań, bez listy plików.
B. `git diff --stat` i lista migracji bazy.
C. Wynik testów i lintu (wklej podsumowanie), nowe testy – nazwy.
D. Kryteria akceptacji z promptu – każde z oceną: spełnione / częściowo / nie, z dowodem
   (komenda, zrzut, log).
E. Czego świadomie nie zrobiłem i dlaczego; pytania do decyzji.
F. Co sprawdzić ręcznie na produkcji po wdrożeniu (krok po kroku).
G. Ryzyka regresji – co może się zepsuć i jak to zauważyć.
```

---

## P11 – Kopia poza NAS-em i test odtworzenia (NAJPIERW)

```
Zadanie: doprowadzić kopie do stanu "Gotowe do odtworzenia", z regionem w modelu.

Stan z /admin/backups (5 paź 2026): nocna kopia (Postgres, Mongo Nightscoutów,
konfiguracja/.env/vault) działa i trafia na dysk zewnętrzny NAS-a. Panel ocenia:
"Niegotowe do odtworzenia" – brak kopii poza urządzeniem (brak rclone.conf) i brak
testu odtworzenia. Runbook: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Przechowujemy
dane zdrowotne (RODO art. 9). Awaria NAS-a dziś = utrata danych i kluczy instancji.

Zrób:
1. Przeczytaj runbook i skrypty w backend/ops/backup/. Opisz, co jest, czego brakuje.
2. Kopia poza urządzeniem: restic do object storage w UE (Hetzner Object Storage lub
   Backblaze B2 region EU – zaproponuj jeden z kosztem). Konfiguracja przez env/sekret
   poza repo. Po każdej nocnej kopii; retencja 30 dziennych + 12 miesięcznych.
   Bucket per region danych (eu-central dziś; nazewnictwo gotowe na us-east),
   bo dane z regionu nigdy nie opuszczają tego regionu.
3. Test odtworzenia: skrypt na czystym kontenerze/VM odtwarza ostatnią kopię
   (Postgres + losowa instancja Mongo + konfiguracja), uruchamia stos, sprawdza:
   logowanie admina, listę klientów, 10 ostatnich wpisów z odtworzonej instancji.
   Co tydzień; wynik i czas w /admin/backups ("Test odtworzenia · OK · data · 14 min").
4. Wpisy do "Wymaga uwagi" (P9): brak udanej kopii poza urządzeniem > 26 h, brak
   testu > 8 dni, kopia "częściowa" 2 noce z rzędu.
5. Runbook: hasło restic i klucze poza NAS-em, odtworzenie na nowym VPS w 60 minut,
   weryfikacja. Pisany po angielsku, po polsku streszczenie.

Nie rób: nie zmieniaj formatu istniejących kopii; nie usuwaj starych.

Kryteria akceptacji: /admin/backups pokazuje "Gotowe do odtworzenia"; test
odtworzenia przeszedł na maszynie innej niż NAS; runbook wykonalny przez osobę
nieznającą projektu.
```

---

## P16 – i18n: angielski jako baza, lokalizacja per osoba

```
Zadanie: wprowadzić pełną internacjonalizację – teksty, formaty, język per użytkownik,
hreflang na stronie głównej.

Stan: strona ma przełącznik PL i widać inne języki; nie wiem, ile tekstów panelu jest
w mechanizmie i18n, a ile na sztywno. Progi, daty i liczby są formatowane po polsku.

Zrób:
1. Audyt: policz teksty na sztywno w panelu, adminie i stronie (skrypt/grep po JSX
   i szablonach). Wynik w raporcie.
2. Mechanizm: klucze EN jako źródło, pliki tłumaczeń PL (pełne), DE/CS/UK (szkielet
   z tekstem EN jako fallback). Format z liczbą mnogą i interpolacją (ICU). Reguła
   lint, która blokuje commit z tekstem na sztywno w komponentach.
3. Locale użytkownika: język, format daty, 12/24 h, separator dziesiętny, pierwszy
   dzień tygodnia – z ustawień konta, domyślnie z przeglądarki, zmienialne w Pomocy
   / ustawieniach konta. Alarmy, e-maile i wiadomości Telegram w locale ODBIORCY,
   nie właściciela konta (babcia po polsku, tata w Niemczech po niemiecku).
4. Admin po angielsku z polskim tłumaczeniem (admin będzie kiedyś obsługiwany
   przez osobę ze wsparcia z innego kraju).
5. Strona główna: ścieżki /pl, /en, /de…, hreflang, język z nagłówka Accept-Language
   z możliwością zmiany, treść per rynek (P1 to wykorzysta).
6. Słownik terminów per rynek w jednym pliku: HbA1c/A1C, "sensor"/"CGM", nazwy
   dokumentów szkolnych, nazwy urządzeń dominujących (Libre w UE, Dexcom w USA).
7. Nie tłumacz jeszcze wszystkiego na DE/CS/UK – przygotuj mechanizm i wytyczne dla
   tłumacza (kontekst przy każdym kluczu).

Kryteria akceptacji: 0 tekstów na sztywno w panelu klienta (lint zielony); przełączenie
konta na EN zmienia cały panel, e-maile i alarmy; dwie osoby na jednym koncie z różnymi
locale dostają alarm każda w swoim języku i formacie.
```

---

## P14 – Region danych jako cecha osoby i instancji

```
Zadanie: wprowadzić model regionu, żeby przejście na hosting zewnętrzny i otwarcie USA
nie wymagało migracji schematu ani przepisywania provisioningu.

Stan: jeden serwer (qnap-test-1), wszystko zaszyte pod niego; brak pojęcia regionu.

Zrób:
1. Model: `region` (eu-central, us-east; rozszerzalny) na instancji i osobie; rejestr
   serwerów data plane per region (host, pojemność, status) w bazie, edytowany
   w /admin/resources; control plane (Postgres, billing, admin, strona) zostaje
   jeden, w UE.
2. Provisioning: wybór regionu przy tworzeniu osoby – domyślnie z kraju konta
   (UE/EOG/UK → eu-central; USA/Kanada → us-east, dopóki nie istnieje: komunikat
   "region w przygotowaniu, dane trafią do UE" z wymaganą zgodą), zmienialny przez
   admina. Instancja powstaje na serwerze regionu z wolną pojemnością.
3. Domeny: {slug}.ns.glucarehub.com z routingiem do serwera regionu po rekordzie
   w bazie (nie region w nazwie – klient nie musi go widzieć). Wildcard cert per
   region. Stare adresy zachowane (P5).
4. Kopie (P11), metryki (P8) i logi instancji – per region; dane nie opuszczają regionu.
5. Reguły prawne per region: w us-east wymagana osobna zgoda na przetwarzanie danych
   o zdrowiu (ustawy stanowe), inna polityka prywatności i regulamin, ceny bez
   podatku w cenie; w eu-central RODO, ceny z VAT. Flaga funkcji per region:
   Aplikacja AAPS = tylko eu-central.
6. Admin: kolumna "region" w Klientach i Zasobach; filtr; liczniki per region
   w Przeglądzie.
7. Dokument docs/REGIONS.md: jak dodać region (serwer, cert, bucket, flagi, teksty
   prawne).

Nie rób: nie przenoś istniejących instancji; nie twórz us-east w infrastrukturze –
tylko model, routing i wpis "w przygotowaniu".

Kryteria akceptacji: nowa osoba dostaje region i serwer z rejestru; admin widzi region;
provisioning na drugim serwerze testowym w eu-central działa bez zmian w kodzie;
AAPS niewidoczne dla osoby w us-east.
```

---

## P13 – Jednostki glikemii per osoba (mg/dL i mmol/L)

```
Zadanie: jednostka jako cecha osoby, przeliczana wszędzie.

Stan (5 paź 2026): progi w /dashboard/alerts (brak danych, bardzo niski, niski, wysoki,
szybki spadek), w /dashboard/school (niski/wysoki) i wartości w /dashboard/therapy
(ISF, zakres docelowy) to listy w mg/dL zaszyte na sztywno; wykresy, raporty, TIR,
wiadomości alarmów i Dziś pokazują mg/dL.

Zrób:
1. Przechowywanie kanoniczne w mg/dL (tak jak Nightscout), wyświetlanie i wprowadzanie
   w jednostce osoby. Współczynnik 18,0182; mmol/L z jedną cyfrą po przecinku;
   zaokrąglanie progów do sensownych wartości (3,0 / 3,9 / 10,0 / 13,9 zamiast
   przeliczeń z ogonem).
2. Listy progów generowane z definicji (zakres, krok) w obu jednostkach, nie
   wpisywane ręcznie. Domyślne progi w mmol/L odpowiadające 54/70/180/250.
3. Jednostka osoby synchronizowana z ustawieniem Nightscouta tej instancji
   (DISPLAY_UNITS) – jedno źródło, zmiana w panelu zmienia instancję i odwrotnie.
4. Wszystkie miejsca: Dziś, Dziennik, Raporty (AGP, zakresy, średnia, SD, GMI zostaje
   w %), Karty posiłków, Powiadomienia (reguły i treść wiadomości we wszystkich
   kanałach), Dyżury, Udostępnianie (linki), Pakiet szkolny (karta, link
   nauczycielki, QR), Terapia (ISF, cele), Leki i pomiary, Karta ICE, e-maile.
5. Domyślna jednostka przy tworzeniu osoby z kraju konta (UK, IE, CZ, SK, NL, DK, SE,
   NO, FI, CA, AU → mmol/L; DE → pytanie; reszta → mg/dL), zawsze zmienialna.
6. Test regresji: ta sama osoba w obu jednostkach daje identyczne alarmy przy tych
   samych odczytach.

Kryteria akceptacji: 0 wystąpień "mg/dL" na sztywno poza warstwą formatowania;
osoba w mmol/L widzi wszystkie ekrany i dostaje alarmy w mmol/L; przełączenie
jednostki nie zmienia, kiedy alarm się uruchamia.
```

---

## P2 – Jedno źródło prawdy o planie, cennik na wiele rynków, naprawa billingu

```
Zadanie: ujednolicić model planów i uprawnień, wdrożyć cennik per rynek, naprawić to,
co widać w /admin/pricing i /admin/payments.

Co jest nie tak (zweryfikowane 5 paź 2026):
A. Start mówi "Plus w prezencie, bezterminowo, 0 zł"; Plan i faktury tej samej osoby:
   "Okres próbny 14 dni · opłacone do 18 paź". Dwa źródła stanu.
B. /admin/pricing, Plus: "W sprzedaży" i "Polecany", BEZ ceny miesięcznej, rocznie
   60 € / 1400 zł / 60 USD. 1400 zł to nie 60 €.
C. Macierz Standardu: włączone tylko Dziś, Powiadomienia, Pakiet szkolny, Integracje;
   WYŁĄCZONE Dziennik, Raporty, Karty, Dyżury, Udostępnianie, ICE, Terapia, Leki, Tryby,
   Źródła danych, AAPS, Sprzęt. Osobna lista "funkcje planu" (Kopie, Eksport, Wsparcie,
   AAPS) z odznaczonym Wsparciem. Dwa niezależne systemy funkcji.
D. /dashboard/reports: dopisek "później będą częścią pakietu Plus" – usuń.
E. /admin/clients: wiersz = instancja, konto z dwiema instancjami widnieje dwa razy;
   nazwy planów Hosting/Standard/Plus/Próba/Trial.
F. /admin/grants: jedno konto ma dwa aktywne granty; wartość 74,95 zł liczona po cenie
   Standardu, bo Plus nie ma ceny miesięcznej.
G. Stripe: dwie płatności PLN z webhookiem "checkout.session.completed ·
   not_subscription_mode · ignored" – dostęp jest, subskrypcji nie ma, MRR 0. Przyczyna:
   BLIK/P24 nie obsługują subskrypcji. Do tego "provision.failed_after_payment" 1 paź
   bez obsługi.

Docelowy cennik (per osoba; ceny per rynek, NIE przeliczenia):
- Solo: 19,99 zł · 4,99 € · 4,49 £ · 6,99 $ (USD/CAD) miesięcznie; rocznie 10× cena
  miesięczna. Pozycje: Dziś, Dziennik, Raporty, Karty posiłków, Powiadomienia,
  Udostępnianie (5 linków), Karta ICE, Terapia, Leki i pomiary, Tryby, Źródła danych,
  Sprzęt i zapasy; kopie, eksport, wsparcie zwykłe.
- Rodzina: 39,99 zł · 9,99 € · 8,99 £ · 14,99 $ miesięcznie; rocznie 10×. Wszystko
  z Solo + Dyżury, Pakiet szkolny, eskalacja (P6), 20 linków + "Raport dla lekarza",
  Integracje, AAPS (tylko eu-central), wsparcie priorytetowe.
- Trial: jak Rodzina bez AAPS, 14 dni od pierwszego odczytu (max 30 dni od rejestracji).
- Kolejna osoba na koncie: −50%. Early adopter: Solo 14,99 zł bezterminowo, etykieta.
- Zmiany zakresu: istniejący klienci zachowują funkcje ("zachowują" z /admin/pricing).

Zrób:
1. `getEntitlements(personId)` → plan, źródło, data końca, funkcje z flagą i powodem,
   z uwzględnieniem flag regionu (P14). Start, Plan i faktury, Pierwsze kroki, strona,
   blokady modułów – wszystko z niego. Scal "pozycje menu" i "funkcje planu" w jedną
   macierz w konfiguracji edytowanej w /admin/pricing.
2. Migracja nazw: Standard→Solo, Plus→Rodzina, Hosting/Próba→aliasy; stare ID w bazie
   i Stripe. Test: uprawnienia identyczne przed i po.
3. Cennik per waluta w /admin/pricing z walidacją: plan "w sprzedaży" ma cenę
   miesięczną lub roczną w każdej walucie, którą sprzedaje; ostrzeżenie przy odchyleniu
   > 40% od kursu (celowo luźne – ceny per rynek różnią się świadomie); "Polecany"
   tylko dla planu w sprzedaży. Waluta klienta z kraju konta, zmienialna przed kasą.
4. Podatki: Stripe Tax; UE – ceny z VAT w cenie, faktura z VAT kraju klienta (OSS);
   UK – VAT UK; USA/Kanada – cena netto, podatek doliczany przy kasie. Faktury
   w języku klienta.
5. Stripe PLN: karta jako subskrypcja; BLIK/P24 jako jednorazowa z jawną informacją
   "bez automatycznego odnowienia" i przypomnieniami 7 i 1 dzień przed końcem.
   Webhook payment-mode tworzy "subskrypcję ręczną" z datą końca, liczoną do MRR.
   "ignored" nie może być wynikiem udanej płatności.
6. `provision.failed_after_payment`: 3 ponowne próby z backoffem, potem "Wymaga uwagi"
   + e-mail do klienta.
7. /admin/clients: wiersz = konto, instancje w rozwinięciu, region, waluta.
8. /admin/grants: blokada duplikatu; wartość z realnej ceny planu w walucie klienta.
9. Trial od pierwszego odczytu + e-mail 3 dni przed końcem z podsumowaniem z kafelków
   Start.

Kryteria akceptacji: 4 scenariusze (trial bez danych, trial z danymi, grant, Rodzina
z drugą osobą w USD) dają identyczny stan na Start, w Plan i faktury i w Pierwszych
krokach; nie da się zapisać planu w sprzedaży bez ceny; BLIK liczy się do MRR; klient
z krajem US widzi ceny w USD netto, z DE – w EUR brutto; dopisek w Raportach nie istnieje.
```

---

## P15 – Kanały alarmów: push, SMS, Telegram, e-mail jako równorzędne

```
Zadanie: warstwa kanałów powiadomień, w której Telegram jest jednym z kanałów,
a nie jedynym; "Zajmuję się" działa na każdym.

Stan (5 paź 2026): /dashboard/alerts wysyła na Telegram i e-mail; Dyżury wymagają
osób z bota Telegram; "Zajmuję się"/"Drzemka" tylko w Telegramie; push wspomniany
w Pierwszych krokach (PWA) jako "wkrótce". Na rynkach UK/FR/US Telegram jest rzadki.

Zrób:
1. Abstrakcja kanału: push (Web Push dla PWA; interfejs gotowy na natywne APNs/FCM),
   SMS (Twilio, nadawca per region), Telegram (jest), e-mail (jest). Odbiorca = osoba
   z listą kanałów i priorytetem; ta sama osoba może mieć push + SMS.
2. "Zajmuję się" i "Drzemka" na każdym kanale: przycisk akcji w push, odpowiedź "1"/"2"
   na SMS, przyciski w Telegramie (jest), link w e-mailu. Potwierdzenie z jednego
   kanału zatrzymuje ponowienia na wszystkich.
3. Dyżury budowane z odbiorców, nie z użytkowników bota.
4. Doręczenia: status per wysyłka (wysłane / doręczone / potwierdzone / błąd) w historii
   i na kafelku Start "alarmy dostarczone i potwierdzone" (dziś "wkrótce").
5. Koszty SMS logowane per konto; limit miesięczny per plan (Solo 30, Rodzina 100),
   komunikat po wyczerpaniu i przejście na kanały bezpłatne.
6. Treść wiadomości w locale (P16) i jednostce (P13) odbiorcy. Uwaga dla iPhone'a
   zaktualizowana: push z PWA nie przebija "Nie przeszkadzać" – pokazuj to w ustawieniach
   i kieruj do eskalacji (P6).
7. Pierwsze kroki: krok "Zaproś drugiego opiekuna" i "Zainstaluj aplikację" liczone
   z odbiorców i subskrypcji push (P3).

Kryteria akceptacji: alarm testowy dociera na push, SMS, Telegram i e-mail do jednej
osoby; "1" przez SMS zatrzymuje ponowienia i wysyła "X zajmuje się" na pozostałe
kanały; Dyżury działają bez Telegrama.
```

---

## P4 – Rate limiter, który nie blokuje normalnego użycia

```
Zadanie: naprawić limitowanie żądań.

Objaw (5 paź 2026): po kilkunastu przejściach między stronami panelu w 2 minuty
zalogowany użytkownik dostał "rate_limited" na /dashboard/sources, a gość – na bloku
cennika strony głównej.

Zrób:
1. Zbadaj obecny limiter (gdzie, klucz, progi).
2. Budżety: publiczne GET (cennik, FAQ, status) – bez limitu per użytkownik, cache 5 min,
   tylko globalny anty-DDoS; zalogowane GET – min. 600 / 5 min na konto; zapisy – 60 /
   5 min; logowanie, reset hasła, tworzenie instancji, build AAPS – osobne, ostre
   (10 / 15 min). Klucz per konto, nie per IP (rodziny za jednym NAT-em; klienci
   za CGNAT w sieciach komórkowych).
3. 429 z Retry-After; frontend ponawia GET raz bez błędu; błąd po drugim 429.
4. Metryka 429 per endpoint w /admin/logs; "Wymaga uwagi" przy > 50 / h.

Kryteria akceptacji: skrypt odwiedzający 20 podstron 3× w 60 s nie dostaje 429;
15 nieudanych logowań w 5 min dostaje 429.
```

---

## P1 – Strona główna na wiele rynków

```
Zadanie: strona główna opisuje produkt, który istnieje, w języku i realiach rynku
odwiedzającego, i nigdy nie pokazuje błędu zamiast cen.

Co jest nie tak (5 paź 2026): sekcja "Wkrótce" wymienia alarmy Telegram z eskalacją,
link dla babci i szkoły, raport AGP w PDF – działają (/dashboard/alerts, /share,
/school, /reports). Blok cennika pokazuje "rate_limited". Demo pod "zosia-gh.xyz-365.com".
Logi bety: realni użytkownicy najczęściej używają Telegrama, dyżurów, linków szkolnych
i buildów AAPS.

Zrób:
1. Sekcja funkcji z macierzy z P2 (jedno źródło); "Wkrótce" tylko dla: Karta ICE, Leki
   i pomiary, Tryby, Integracje.
2. Treść per rynek z mechanizmu P16: język, jednostka w przykładach (mmol/L dla UK/CZ/
   NL…), urządzenia (Libre 2/3 w UE, Dexcom G7 w USA), waluta i zasada podatku, sekcja
   szkolna (PL: Pakiet szkolny; US: DMMP / plan 504; UK: Individual Healthcare Plan),
   kanał alarmów pokazany w przykładzie (Telegram dla PL/DE/UA, SMS/push dla UK/US).
3. Trzy persony z 2–3 modułami każda (Rodzice: Dyżury, Pakiet szkolny, "Zajmuję się";
   Dorośli: Raporty z przygotowaniem do wizyty, Terapia, Karty posiłków; Opiekunowie
   seniorów: alarm braku danych, link dla rodziny, Sprzęt i zapasy).
4. Strona "Przenieś się z Heroku / Railway / Fly.io / Render / 10BE" (EN, DE, PL):
   import jednym kliknięciem, co się zachowuje, ile trwa. To najważniejsza strona
   SEO – darmowe tiery znikają i ludzie tego szukają.
5. Cennik z cache'a (TTL 5 min), przy błędzie ostatnie znane ceny; waluta z kraju.
6. Demo-domena "name.ns.glucarehub.com"; sekcja "Jak wygląda alarm" z przykładem
   wiadomości; "ceny testowe" pod flagą LAUNCHED.
7. Zastrzeżenie per region: UE "to nie wyrób medyczny"; US w języku FDA "general
   wellness" – bez "zapobiega", "leczy", "wykrywa". Teksty do zatwierdzenia przez
   prawnika – oznacz je w kodzie.
8. hreflang, sitemap per język, tytuły i opisy per rynek.

Kryteria akceptacji: żadna działająca funkcja nie jest "wkrótce"; strona z wyłączonym
API cen renderuje ceny; /en i /de renderują się z poprawnym hreflang; brak regresji
Lighthouse; strona migracji istnieje w EN i PL.
```

---

## P3 – "Pierwsze kroki" podpięte pod rzeczywisty stan

```
Zadanie: checklista /dashboard/steps odzwierciedla stan konta.

Stan 5 paź 2026: 1 z 5 gotowe; kroki 2–5 "WKRÓTCE", choć alarm "brak danych" jest
włączony domyślnie, a źródła danych są w /dashboard/sources.

Warunki "gotowe":
1. Dodaj osobę – ≥1 osoba (z jednostką i regionem).
2. Połącz źródło danych – ≥1 odczyt w ostatnich 24 h (inaczej "ostatni odczyt X temu").
3. Włącz alarm "brak danych" – reguła aktywna i ≥1 odbiorca na dowolnym kanale (P15);
   bez odbiorcy = "prawie gotowe – dodaj odbiorcę".
4. Zaproś drugiego opiekuna – ≥2 odbiorców.
5. Zainstaluj aplikację – subskrypcja push na ≥1 urządzeniu.
6. (Rodzina) Ustaw dyżury.
Przycisk do miejsca wykonania przy każdym kroku; po ukończeniu checklista znika z menu,
dostępna z Pomocy.

Kryteria akceptacji: konto testowe po krokach 1–4 pokazuje 4 z 6 bez ingerencji w bazę;
żaden krok nie ma "WKRÓTCE".
```

---

## P9 – Panel administratora: sesja, "Wymaga uwagi", prawdziwe liczby, regiony

```
Zadanie: poprawić /admin.

Zaobserwowane 5 paź 2026: sesja admina przeżywa nawigację w aplikacji, ale po wejściu
bezpośrednio pod /admin/pricing w nowej karcie pokazała "Dostęp tylko dla właściciela".
"Wymaga uwagi: 0" mimo instancji bez danych 8 h, kopii "niegotowej do odtworzenia",
5 nieudanych buildów w 3 dni i planu w sprzedaży bez ceny. "Otwarcia linków: 0", choć
logi pokazują tworzenie linków. Dodawanie administratorów "wkrótce". Liczniki: "10
klientów" to 10 instancji z ~6 kont, 4 testowe.

Zrób:
1. Sesja: ciasteczko httpOnly, 8 h, odnawianie przy aktywności, przeżywa przeładowanie
   i nową kartę; log wylogowań i wygaśnięć.
2. "Wymaga uwagi" (reguły konfigurowalne): płacący/grant bez odczytów > 2 h w dzień /
   > 1 h w nocy w strefie osoby; kopia poza urządzeniem > 26 h lub test > 8 dni; dysk >
   80%, RAM > 85%, miejsca ≥ 90% per serwer; trial kończy się ≤ 3 dni bez planu; > 50 ×
   429 / h; build nieudany; plan w sprzedaży bez ceny; provision.failed_after_payment;
   silnik alarmów bez heartbeatu > 5 min (P8). Wpis z linkiem i "obsłużone".
3. Licznik otwarć linków: zweryfikuj, napraw.
4. Klienci: wiersz = konto (P2); kolumny plan, źródło, koniec, region, waluta, ostatni
   odczyt, ostatnie logowanie, osoby, stary adres (P5); filtr "do odezwania się";
   eksport CSV z tymi kolumnami.
5. Oznaczenie "konto testowe" wykluczające z liczników Przeglądu, MRR i aktywności.
6. Przegląd: MRR per waluta i łącznie w EUR po kursie z konfiguracji; klienci per region
   i per kraj.
7. Administratorzy: role Wsparcie (podgląd, bez płatności) i Finanse z 2FA (TOTP);
   log działań per admin (jest – rozszerz o rolę).
8. Admin po angielsku z PL (P16) – wsparcie będzie międzynarodowe.

Kryteria akceptacji: nowa karta /admin/pricing po 30 min nie wylogowuje; symulowany brak
danych u płacącego trafia do "Wymaga uwagi" w ≤ 5 min; Przegląd z 3 realnymi kontami
pokazuje "Klienci 3"; drugi admin z rolą Wsparcie nie widzi Płatności.
```

---

## P12 – Builder AAPS: niezawodność, uczciwy czas, tylko region UE

```
Zadanie: podnieść skuteczność buildów AAPS, urealnić komunikaty, ograniczyć do UE.

Stan z /admin/builds i /admin/settings (5 paź 2026): średni build 70–72 min, jeden
builder, okno nocne wyłączone; panel klienta mówi "ok. 20 min". 12 buildów w 3 dni,
5 błędów (~40%) – wszystkie na AAPS 3.3.2.1, 3.4.2.6 buduje się zawsze. Planer
pojemności: "Nie mieści się – 1507,8 z 180 minut" i "25 godzin 7.7999999999999545 minut".
Zdarzenia "aaps.download.issue" bez wyjaśnienia.

Zrób:
1. Diagnoza 3.3.2.1 z logów 5 nieudanych buildów (JDK/Gradle/SDK dla starszej gałęzi).
   Napraw lub ukryj wersję z komunikatem; lista wersji w konfiguracji.
2. Komunikat czasu z mediany 10 ostatnich udanych buildów; powiadomienie o zakończeniu
   kanałami z P15 z linkiem do pobrania.
3. Skrócenie: cache Gradle między buildami, prebuilt obraz z SDK; równoległość 1→2,
   jeśli serwer uniesie (zmierz). Cel < 30 min. Builder jako osobny serwis, który
   po przejściu na hosting zewnętrzny może stać na innej maszynie niż instancje.
4. Przy błędzie: czytelna przyczyna i jedna rada w panelu klienta; pełny log w adminie.
5. Planer pojemności: formatowanie czasu; spójność wolnego dysku (6152 GB vs 814 GB).
6. "aaps.download.issue": ustal znaczenie; pokaż klientowi albo nie loguj jako issue.
7. Flaga regionu (P14): moduł widoczny i budowalny tylko dla osób w eu-central;
   dla innych regionów pozycja menu ukryta, nie "zablokowana".

Kryteria akceptacji: 10 kolejnych buildów 3.4.x bez błędu; komunikat czasu różni się od
mediany o < 20%; klient dostaje powiadomienie; osoba w us-east nie widzi modułu.
```

---

## P5 – Resztki starej marki i domena instancji

```
Zadanie: usunąć ślady "GlucoHost" i przenieść instancje pod domenę marki bez psucia
konfiguracji aplikacji wysyłających dane; schemat domen zgodny z P14.

Znalezione: bot Telegram @GlucoHostAlertsBot, demo-domena zosia-gh.xyz-365.com.
Adres instancji jest wpisany na stałe w xDrip+, AAPS, Loop, Juggluco – stary adres
musi działać bezterminowo.

Zrób:
1. grep: GlucoHost, glucohost, xyz-365 – lista z kontekstem; zamień tylko tam, gdzie
   bezpiecznie; wylistuj pominięte z powodem.
2. Bot: nazwa i handle z env; w README krok BotFather – zmień TYLKO nazwę wyświetlaną.
3. Nowe instancje pod {slug}.ns.glucarehub.com z routingiem do serwera regionu (P14);
   istniejące dostają drugi adres, oba aktywne; w /dashboard/sources "Nowy adres
   (zalecany)" / "Stary adres (działa dalej)". Wildcard cert per region, API_SECRET
   bez zmian.
4. /admin/clients: "używa starego adresu" z ostatniego uploadu.

Kryteria akceptacji: instancja testowa odbiera uploady pod oboma adresami; grep
"GlucoHost" w UI = 0.
```

---

## P8 – Zasoby, limit miejsc, metryki i przejście na hosting zewnętrzny

```
Zadanie: urealnić limit miejsc, mierzyć zużycie per instancja, przygotować przeniesienie
z NAS-a do dostawcy zewnętrznego w modelu regionów.

Dane z /admin (5 paź 2026): 13,8 z 23,4 GB RAM zajęte, ale instancje mają limit 192 MB,
więc 10 instancji to ≤ 2 GB – reszta to NAS, builder, Postgres, Traefik. Limit "10
miejsc" to liczba z konfiguracji. 5 z 10 miejsc zajmują ZATRZYMANE instancje testowe.
"Bez pomiarów – backend nie zbiera CPU, pamięci i dysku instancji". Podział dysku
"System i logi 415,7 GB" jest bezużyteczny.

Zrób:
1. Metryki per instancja z Dockera (CPU, RSS, I/O, rozmiar wolumenu Mongo, zapytania/
   min z Traefika), co minutę, retencja 30 dni; tabela w /admin/resources i kafelek
   "Najwięcej CPU" z realnymi danymi; per serwer i per region.
2. Limit miejsc per serwer = min(konfiguracja, (RAM wolny − rezerwa 4 GB) / 256 MB);
   zatrzymane instancje nie zajmują miejsc. Strona główna pokazuje wolne miejsca
   w regionie odwiedzającego.
3. Zmierz Mongo i Node per instancja; przy OOM/restartach ustaw
   --wiredTigerCacheSizeGB 0.1 i limit 256 MB. Raport z liczbami.
4. Klasyfikacja dysku: Mongo, Postgres, kopie, APK, obrazy Dockera, logi, system, wolne;
   alarm > 80%.
5. Heartbeat silnika alarmów do zewnętrznego monitora (healthchecks.io lub Better
   Stack): jeśli ewaluacja reguł nie uruchomi się przez 5 min, właściciel dostaje
   SMS/telefon spoza własnej infrastruktury. Sprzedajesz alarmy – alarm o alarmach
   jest obowiązkowy.
6. Runbook przeniesienia do hostingu zewnętrznego (docs/MIGRATION-HOSTING.md):
   architektura docelowa – control plane (1 VPS, UE), data plane eu-central (1–2 VPS
   Hetzner Falkenstein/Helsinki lub OVH Warszawa/Gravelines), builder (osobny VPS lub
   ten sam, mierz), object storage per region, zewnętrzny monitoring. Kroki: DNS,
   wildcard cert, przeniesienie wolumenów, okno serwisowe, test uploadów, powrót.
   Koszt miesięczny. Nie wykonuj – opisz i przygotuj skrypty.
7. Infrastruktura jako kod (Ansible lub skrypty bash w backend/ops/) tak, by data
   plane w nowym regionie stawiał się jednym poleceniem.

Kryteria akceptacji: tabela instancji ma CPU/RAM/dysk/zapytania dla każdej działającej
instancji; zatrzymanie zwalnia miejsce; limit zmienia się z RAM; zatrzymanie silnika
alarmów na 6 min powoduje powiadomienie zewnętrzne; runbook i skrypty zrecenzowane.
```

---

## P6 – Eskalacja alarmu połączeniem głosowym (plan Rodzina)

```
Zadanie: ostatni stopień eskalacji, który budzi – połączenie telefoniczne, na warstwie
kanałów z P15.

Dlaczego: push z PWA i Telegram nie przebijają "Nie przeszkadzać" na iPhonie; rodzic
nie zapłaci za alarm nocny, który może nie zadzwonić. Logi bety: Telegram i dyżury
są realnie używane.

Łańcuch (per osoba, domyślne w nawiasach):
1. Alarm → osoba na dyżurze wszystkimi jej kanałami (P15).
2. Brak potwierdzenia przez N min (5) → drugi opiekun.
3. Brak potwierdzenia przez M min (5) → połączenie głosowe do osoby na dyżurze, TTS
   w locale odbiorcy: "GlucareHub. Zosia: low glucose, 3.2, falling. Press 1 to confirm."
   (jednostka i język odbiorcy – P13, P16). "1" = "Zajmuję się".
4. Brak odbioru → drugie połączenie po 2 min (iOS przepuszcza ponowne połączenie z tego
   samego numeru w ciągu 3 minut przez "Nie przeszkadzać"; Android: instrukcja dodania
   numeru do wyjątków), potem drugi opiekun.
Tylko dla: bardzo niski cukier, brak danych w nocy, pętla nie działa (opcjonalnie).
Nigdy dla "wysoki cukier".

Zrób:
1. Twilio Voice z numerem per region/kraj (PL, DE, UK, US – numer lokalny podnosi
   odbieralność); klucze w env; koszt per połączenie w logach; limit miesięczny per
   konto (30) z komunikatem po wyczerpaniu.
2. /dashboard/alerts: sekcja "Eskalacja" (Rodzina; w Solo zablokowana z opisem), numery
   z weryfikacją, czasy N i M, lista reguł.
3. "Zadzwoń testowo"; historia "połączenie · odebrane / nieodebrane / potwierdzone".

Nie rób: nie dzwoń bez jawnego włączenia; nie dzwoń przy "Drzemce"; nie wysyłaj wartości
glikemii SMS-em.

Kryteria akceptacji: symulacja bez reakcji przechodzi 4 stopnie w czasach z ustawień;
"1" zatrzymuje łańcuch; odbiorca w mmol/L i EN słyszy komunikat w mmol/L po angielsku;
limit działa.
```

---

## P7 – Bezpieczny zapis profilu terapii

```
Zadanie: zabezpieczyć edycję profilu w /dashboard/therapy.

Kontekst: ekran zapisuje bazę, ICR, ISF i zakres docelowy do profilu Nightscouta,
z którego korzysta pętla po aktywacji. Na koncie testowym "Zakres docelowy 0–0" i baza
0,1 j/h – walidacja przepuszcza wartości bez sensu.

Zrób:
1. Walidacja w jednostce osoby (P13): baza 0,05–10 j/h, ICR 1–100 g/j, ISF 5–500
   mg/dL/j lub 0,3–28 mmol/L/j, zakres docelowy dolna ≥ 60 mg/dL (3,3), górna ≤ 250
   (13,9), dolna < górna; DIA 2–8 h. Blokada zapisu z wyjaśnieniem.
2. Modal z diffem "było → będzie" + checkbox "Rozumiem, że zmiana trafi do Nightscouta
   i może zostać użyta przez pętlę po aktywacji".
3. Dziennik zmian profilu (kto, kiedy, co, urządzenie) + "Przywróć tę wersję".
4. Odczyt zwrotny po zapisie; rozbieżność = błąd.
5. Zastrzeżenie "nie wyrób medyczny" (per region, P14) przy nagłówku.

Kryteria akceptacji: zapis 0–0 niemożliwy; każda zmiana w dzienniku; przywrócenie
odtwarza profil 1:1.
```

---

## P10 – Panel lekarza (kanał wzrostu) – najpierw specyfikacja

```
Zadanie: zaprojektować i zbudować MVP widoku dla lekarza na bazie linku "Raport dla
lekarza" z /dashboard/share. Działa w każdym kraju tak samo – to kanał wzrostu
niezależny od języka.

Etap 1 – specyfikacja (bez kodu):
1. Konto "lekarz" (imię, nazwisko, placówka, kraj, e-mail; pole na numer prawa
   wykonywania zawodu bez weryfikacji w MVP).
2. Pacjent w /dashboard/share: "Udostępnij lekarzowi" (e-mail lub QR); cofnięcie
   w każdej chwili; pacjent widzi, kiedy lekarz otwierał.
3. Lista pacjentów: imię/inicjały (wybór pacjenta), ostatni odczyt, TIR 14 dni, hipo,
   GMI, flaga "pogorszenie" (TIR −10 pkt); sortowanie po "wymaga uwagi"; jednostka
   per pacjent, język per lekarz.
4. Widok pacjenta = /dashboard/reports + "Pytania do lekarza" + PDF.
5. Notatka lekarza widoczna dla pacjenta; bez edycji profilu i ustawień.
6. Prywatność: tylko raport; każde otwarcie logowane i widoczne; dane pacjenta
   z us-east nie są dostępne lekarzowi spoza USA bez zgody pacjenta (per region).
7. Pętla wzrostu: "Pacjent bez GlucareHub? Wyślij mu link" – kod lekarza, 30 dni trialu.
Oceń, co da się zbudować na linkach z PIN-em, a co wymaga nowego modelu konta.

Etap 2 – implementacja po zatwierdzeniu.

Kryteria akceptacji MVP: lekarz z dwoma pacjentami widzi listę, otwiera raport; pacjent
widzi log otwarć i cofa dostęp natychmiast.
```

---

## Kolejność, zależności, rząd wielkości

| # | Prompt | Zależy od | Dlaczego w tym miejscu | Rząd wielkości |
|---|---|---|---|---|
| P11 | Kopia poza NAS-em + test odtworzenia | – | dziś awaria NAS = utrata danych zdrowotnych | 1–2 dni |
| P16 | i18n, angielski jako baza | – | każdy kolejny prompt pisze teksty w tym mechanizmie | 3–4 dni |
| P14 | Region danych | – | model i routing przed hostingiem zewnętrznym i USA | 2–3 dni |
| P13 | Jednostki per osoba | P16 | UK/CZ/SK/NL/Skandynawia/Kanada liczą w mmol/L | 2–3 dni |
| P2 | Plan, cennik per rynek, Stripe | P14, P16 | Plus za 1400 zł w sprzedaży, MRR 0 mimo wpłat | 4–5 dni |
| P15 | Kanały alarmów | P13, P16 | Telegram nie istnieje na połowie rynków | 3–4 dni |
| P4 | Rate limiter | – | gość dostaje błąd zamiast cennika | 0,5 dnia |
| P1 | Strona główna per rynek | P2, P16 | nikt nie wie, co produkt umie; strona migracji | 2–3 dni |
| P3 | Pierwsze kroki | P15 | produkt wygląda na niedokończony | 1 dzień |
| P9 | Admin | P2, P14 | "Wymaga uwagi" i prawdziwe liczby przed pierwszym płacącym | 2–3 dni |
| P12 | Builder AAPS | P14, P15 | 40% błędów, 70 min vs "20 min", tylko UE | 2–3 dni |
| P5 | Marka i domena | P14 | zaufanie przy danych zdrowotnych | 1–2 dni + DNS |
| P8 | Zasoby, heartbeat, runbook hostingu | P14, P11 | przejście z NAS-a, alarm o alarmach | 3–4 dni |
| P6 | Eskalacja głosowa | P15, P13, P16 | pierwsza funkcja, która sprzedaje Rodzinę | 3–5 dni |
| P7 | Bezpieczny profil | P13 | ryzyko, nie przychód – tanie | 1 dzień |
| P10 | Panel lekarza | P2, P14 | skala, po ustabilizowaniu płatności | 1–2 tyg. |

Poza kodem, równolegle: prawnik health-tech na UE i USA (regulamin, polityka prywatności per region, zgody stanowe, COPPA, język marketingu), rejestracja VAT OSS, konto Twilio z numerami lokalnymi, konto u dostawcy hostingu z podpisaną umową powierzenia (DPA), rozmowa z opiekunami dokumentacji Nightscout o wpisie na listę hosterów, godzinny wywiad z najaktywniejszą osobą z bety.
