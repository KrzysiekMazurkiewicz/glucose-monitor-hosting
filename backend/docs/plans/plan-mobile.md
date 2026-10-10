# Plan: aplikacja mobilna GlucareHub (Android + iOS)

> Stan kodu, na którym oparto plan: `origin/main` 98472cf (#189, 9.10.2026). Lokalna gałąź w `~/GLUKO` (`claude/umami-stats`) jest stara, więc kod czytano z czystej kopii `~/glucarehub-audyt2/wt/zbiorczy-2b`.
> Decyzja właściciela z 10.10.2026: **wersja 1 = właściciel konta + opiekunowie parujący telefon kodem/QR.**
> Decyzja właściciela z 10.10.2026 (druga): **aplikacja zastępuje SMS.**
> - Powiadomienia pokazują wartość cukru.
> - Cukier jest stale widoczny na blokadzie.
> - Widżety wchodzą do pierwszej wersji.
> - SMS idzie tylko jako zapas, gdy telefon nie potwierdzi doręczenia.
>
> Klikalne makiety hi-fi (19 ekranów): https://claude.ai/artifact/6Ds5R1oV6EeRbxrkPnVr6z
> Decyzja właściciela z 10.10.2026 (trzecia): **najpierw tylko Android, testy na Samsungu; iOS na razie w ogóle nie robimy.** Budowanie lokalnie na Macu (Java 17 + Android SDK), bez EAS. Co to zmienia:
> - F0: konto Apple i wniosek o alarmy krytyczne – później; spike S2 (iOS) i S4 (Live Activity) – później;
> - B5: na razie tylko FCM, APNs później; B10: tylko stałe powiadomienie Androida;
> - A9: tylko Android (stałe powiadomienie + widżet);
> - testy na Samsungu (One UI): „Aplikacje nigdy nieusypiane”, kanał alarmu przebijający „Nie przeszkadzać”, pełny ekran na blokadzie.
> Kod aplikacji: gałąź `claude/mobile-android-a1`, katalog `mobile/`.
> **ZATWIERDZONY przez właściciela 10.10.2026.** Nic nie idzie na serwer ani do sklepu bez „wdróż”. Kopia robocza planu: `~/.claude/plans/teraz-trzeba-zbudowac-na-humble-petal.md`; obowiązuje ten plik w repo.

---

## 0. Kontekst – po co ta aplikacja

**Problem dziś.** „Aplikacją” jest tylko PWA, czyli strona dodana do ekranu głównego. Ma cztery twarde ograniczenia (`backend/docs/ALERT-CHANNELS.md`, `docs/audit/2026-10-07-X-ALARM.md`):
1. Web push **nie przebija „Nie przeszkadzać” ani Skupienia na iPhonie**. Na iPhonie działa dopiero po dodaniu strony do ekranu głównego (iOS 16.4+).
2. Push trafia **tylko do urządzeń właściciela**. Drugi rodzic, babcia czy opiekunka są „odbiorcami” bez konta (Telegram/SMS/e-mail), więc w nocy też ich nic nie budzi. Głosowa eskalacja P6 powstała właśnie przez to.
3. Brak widżetów, ekranu blokady i szybkiego podglądu cukru.
4. Nigdy nie przetestowano push na zablokowanym telefonie (lista „niesprawdzone” w audycie).

**Co da aplikacja natywna:**
- alarmy krytyczne na iOS, które przebijają wyciszenie i „Nie przeszkadzać”, oraz kanał alarmowy na Androidzie;
- **telefony opiekunów** jako pilny kanał alarmów i dyżurów, bez kont;
- **zastąpienie SMS-a:** wartość cukru w powiadomieniu, cukier stale na blokadzie, a SMS tylko jako zapas (mniej kosztów Twilio);
- „Zajmuję się” jednym dotknięciem z ekranu blokady;
- widżety, Live Activity (iOS), stałe powiadomienie (Android) i tryb nocny.

**Zakres.** Aplikacja jest **towarzyszem panelu**. Wersja 1 skupia się na „patrzę i reaguję”: cukier, alarmy, dyżury, opiekunowie. Konfiguracja, płatności, AAPS i Nightscout zostają w panelu WWW.

**Fakty, które ustawiają tempo** (HANDOFF 5.10, `docs/legal/PRZEPLYWY-DANYCH.md`):
- beta, ok. 3 rodziny, serwer na QNAP-ie w domu;
- płatnych kont nie ma przed przeprowadzką do UE;
- regulamin i polityka prywatności to wersje robocze bez danych firmy;
- aplikacji mobilnej nie było w żadnym planie.

Stąd: **najpierw beta przez TestFlight i testy wewnętrzne Google Play**, publikacja w sklepach po spełnieniu warunków prawnych (sekcja 9).

---

## 1. Zasady produktu (stałe dla v1)

1. **Alarm liczy serwer, a telefon jest kanałem.** Silnik orchestratora (co 60 s), ponowienia, „Zajmuję się” na 30/60 min, godziny ciszy i eskalacja dyżurów zostają bez zmian. Dochodzi kanał „telefon z aplikacją” dla właściciela i dla opiekunów.
2. **Stare dane nigdy nie wyglądają na aktualne.** Wiek odczytu jest zawsze widoczny. Po 20 min wartość szarzeje i pojawia się „Brak nowych danych od X min”. Komunikat „Serwer nie odpowiada” jest osobny od „Sensor nie wysyła”: nauczka z AUD-161.
3. **Kilka kanałów naraz.** Telefon nie zastępuje SMS-a ani Telegrama przy bardzo niskim cukrze. Ekran „Czy ten telefon Cię obudzi?” i alarm testowy są obowiązkowe przy pierwszym uruchomieniu.
4. **Odłączenie telefonu = koniec alarmów, i aplikacja to mówi.** Każde wylogowanie, odłączenie lub unieważnienie sesji pokazuje czerwony baner „Ten telefon nie dostaje alarmów”, a serwer wysyła e-mail do właściciela.
5. **Bez zakupów w aplikacji.** Nie ma też przycisków ani linków do płatności. Wytyczna Apple 3.1.3(f) pozwala na to darmowemu towarzyszowi płatnej usługi WWW.
   - Status planu jest widoczny tylko do odczytu.
   - Funkcja spoza planu pokazuje „Niedostępne w planie tej osoby”, bez „Kup”.
6. **„To nie wyrób medyczny”.** Klucz `med_notice` jest na każdym ekranie z cukrem. W sklepie: „nie podejmuj decyzji terapeutycznych wyłącznie na tej podstawie” (Apple 1.4.1).
7. **Wartość cukru w powiadomieniu i na blokadzie** (decyzja właściciela 10.10: aplikacja zastępuje SMS).
   - Przykład treści: „Zosia: bardzo niski cukier · 53 mg/dl ↓ · od 21:47 · dyżur: Tomek”.
   - Treść natywnego push technicznie widzą Apple i Google, tak jak dziś Telegram i Resend (e-mail) widzą treść alarmów. Web Push jest szyfrowany end-to-end.
   - Robimy wpis w `PRZEPLYWY-DANYCH.md` i dopisujemy to do pytania 6 dla prawnika.
   - Kto chce ukryć treść, ma systemowe „Podgląd: gdy odblokowany”.
   - W v2 szyfrowanie treści (rozszerzenie iOS + natywna usługa Androida).
8. **SMS = tryb awaryjny** (decyzja właściciela 10.10). Gdy odbiorca ma telefon z aplikacją i włączonymi alarmami, serwer wysyła push.
   - SMS idzie tylko wtedy, gdy telefon nie potwierdzi odbioru alarmu w ciągu N minut (np. nie ma internetu) i nikt nie kliknął „Zajmuję się”.
   - Proponowane N: 3 min dla bardzo niskiego i braku danych, 10 min dla pozostałych reguł z włączonym SMS-em.
   - Ekran „Czy ten telefon Cię obudzi?” pokazuje, czy numer do SMS-a awaryjnego jest ustawiony.
   - Gdy internet traci telefon dziecka (ten, który wysyła odczyty), działa jak dziś alarm „Brak danych” do opiekunów.
9. **Prywatność techniczna.** Tokeny są tylko w Keychain/Keystore. Wartości cukru nie trafiają do logów ani raportów awarii.
10. **Jeden język z panelem.** Kolory i nazwy są te same co w `app/src/index.css` i `alertsText.ts` / `shiftsText.ts`: „Zajmuję się”, „Bardzo niski cukier”, „Dyżury”, „Godziny ciszy”, „Koniec alarmu”.

---

## 2. Użytkownicy i tryby aplikacji

| | **Właściciel** (konto) | **Opiekun** (sparowany telefon, bez konta) |
|---|---|---|
| Wejście | e-mail + hasło albo 6-cyfrowy kod z e-maila | kod lub QR od właściciela („Mam kod od rodziny”) |
| W systemie | konto + urządzenie (`app_devices`, rola `owner`) | istniejący **odbiorca** (`alert_recipients`) + urządzenie (rola `caregiver`) |
| Widzi cukier | wszystkich osób konta: pełne dane (pętla, sprzęt, statystyki) | **wszystkich osób konta**, bo odbiorcy są dziś na całe konto: bieżąca wartość + wykres 24 h, bez terapii |
| Alarmy | push natywny z wartością cukru | push natywny z wartością cukru; telefon liczy się jako „pilny kanał” w dyżurach; SMS tylko jako zapas |
| Cukier na blokadzie i widżety | tak | tak |
| Zajmuję się / Odłóż / Cofnij | tak (zapisane, z którego telefonu) | tak, jak dziś w Telegramie |
| Dyżury | podgląd + zamiana (v1.1: edycja) | podgląd, „Twój dyżur” |
| Telefony opiekunów | daje kod/QR, widzi listę, odłącza | – |
| Dziennik, tryby, ICE, szkoła | v1.1 | – |
| Konto | urządzenia, wyloguj, usuń konto | odłącz ten telefon, język, jednostka |
| Limity | 10 telefonów na konto | 3 telefony na odbiorcę |

Pełne konta opiekunów odrzucono w v1. Zawężenie opiekuna do jednej osoby wymaga tabeli odbiorca↔osoba i zmienia też Telegram i SMS, więc to temat na v2.

---

## 3. Mapa ekranów

**Wejście:**
- E01 Powitanie
- E02 Logowanie (hasło / kod z e-maila)
- E03 Parowanie opiekuna (QR / kod)
- E04 Uprawnienia i „Czy ten telefon Cię obudzi?” (+ alarm testowy)

**Właściciel – zakładki:** `Dziś · Alarmy · Dyżury · Więcej` (od v1.1 także `Dziennik`).
**Opiekun – zakładki:** `Dziś · Alarmy · Dyżury · Ustawienia`.

| ID | Ekran | Treść / akcje | API | Bramka planu | Faza |
|---|---|---|---|---|---|
| E05 | Dziś | karty osób: wartość, strzałka, Δ/5 min, wiek, mini-wykres 3 h, baner aktywnego alarmu i trybu | `GET /v1/me/glucose/current` (B2), opiekun `GET /v1/care/glucose` | otwarte (jak Start) | MVP |
| E06 | Osoba | wykres 3/6/12/24 h, pasmo 70–180, znaczniki; właściciel: pętla (IOB/COB/bazal/prognoza), sprzęt, TIR 14 dni | `GET /v1/me/glucose` (istnieje) | `screen_today` | MVP |
| E07 | Ekran alarmu | osoba, reguła, wartość (pobrana), od kiedy, kto na dyżurze, kto się zajmuje; Zajmuję się / Odłóż 15 min / Cofnij | `POST /v1/me/alerts/:id/act`, `POST /v1/care/alerts/:id/act` (B7/B8) | darmowe dla `urgent_low`/`no_data` | MVP |
| E08 | Alarmy | „Trwa teraz” + historia 7 dni (opiekun: 24 h) | `GET /v1/me/alerts`, `GET /v1/care/alerts` | jak w panelu | MVP |
| E09 | Oś czasu alarmu | doręczenia per osoba/kanał/telefon, kto kliknął | `GET /v1/me/alerts` (`deliveries` + `device_id`) | – | MVP |
| E10 | Dyżury | teraz/potem, tydzień dzień/noc, „Zamień się dziś” | `GET/PUT /v1/me/shifts`, `PUT …/override`, `GET /v1/care/shifts` | `screen_shifts` | MVP podgląd, v1.1 edycja |
| E11 | Odbiorcy i telefony | odbiorcy, „Dodaj telefon” (kod/QR, ważny 1 h), lista telefonów, odłącz | `POST/DELETE /v1/me/alerts/recipients/:id/app-pairing`, `GET/DELETE /v1/me/devices` | darmowe | MVP |
| E12 | Ten telefon | uprawnienia, alarmy krytyczne, bateria, pełny ekran, ostatni test, „Wyślij alarm testowy” | `PUT /v1/app/device`, `POST /v1/me/alerts/test` | – | MVP |
| E13 | Ustawienia | język, wygląd, blokada Face ID/odcisk, telefony konta, wyloguj, usuń konto | `PUT /v1/me/locale`, `DELETE /v1/me`, `POST /v1/app/auth/logout` | – | MVP |
| E14 | Ustawienia alarmów | reguły i progi, kanały, godziny ciszy, test | `GET/PUT /v1/me/alerts` | jak w panelu | v1.1 |
| E15 | Dziennik | wpisy dnia + dodaj (posiłek/insulina/ruch/notatka) | `/v1/me/journal` CRUD | `screen_journal` | v1.1 |
| E16 | Tryby | aktywny tryb, włącz na 30 min…7 dni, wyłącz | `/v1/me/modes*` | `screen_modes` | v1.1 |
| E17 | Karta ICE / Pakiet szkolny | QR i link do pokazania (edycja w panelu) | `GET /v1/me/ice`, `/v1/me/school` | `screen_ice` / `screen_school` | v1.1 |
| E18 | Tryb nocny | czarne tło, duże cyfry, ekran nie gaśnie | jak E05 | – | v1.1 |
| E19 | Cukier na blokadzie i widżety | iOS: Live Activity + Dynamic Island, widżety blokady i ekranu głównego; Android: stałe powiadomienie + widżet; wartość, strzałka, wiek, mini-wykres; „Brak nowych danych od X min” | push „na żywo” z serwera przy każdym odczycie (B10) + `GET /v1/me/glucose/current` (ETag) | – | **MVP** (decyzja 10.10) |
| E20 | Więcej | Opieka / Zdrowie / Konto, „Pełny panel w przeglądarce” (bez płatności) | – | – | MVP |
| E21 | Osoby i Nightscout, Raport 14 dni, Leki i pomiary, Sprzęt i zapasy, Udostępnianie | podglądy z panelu | istniejące `/v1/me/*` | jak w panelu | v1.2 |

**Zostaje tylko w panelu WWW:**
- zamówienie i „Plan i faktury”; AAPS; zakładanie i usuwanie osób/Nightscouta;
- źródła danych (sekret uploadera); pełne raporty (AGP, druk);
- edycja profilu terapii, edycja ICE i pakietu szkolnego; admin.

---

## 4. Makiety (low-fi)

Treści po polsku, słownictwo z panelu. Po akceptacji planu powstaną z tego **klikalne makiety hi-fi** w kolorach marki (sekcja 13, krok 1).

### M1 Powitanie (E01) i M2 Logowanie (E02)
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│          ◉ GlucareHub          │   │ ←  Zaloguj się                 │
│                                │   │  E-mail                        │
│  Cukier bliskich w telefonie   │   │  [ anna@example.com          ] │
│  i alarmy, które Cię obudzą.   │   │  Hasło                         │
│                                │   │  [ ••••••••••••          👁  ] │
│  [   Mam konto GlucareHub   ]  │   │  [        Zaloguj się        ] │
│  [ Mam kod od rodziny (QR)  ]  │   │  ────────── albo ──────────    │
│                                │   │  [ Wyślij kod na e-mail      ] │
│  Aplikacja dla użytkowników    │   │  Kod z e-maila:                │
│  GlucareHub.                   │   │  [_] [_] [_] [_] [_] [_]       │
│  To nie wyrób medyczny.        │   │                                │
│  Regulamin · Prywatność        │   │  Nie pamiętasz hasła? Zaloguj  │
└────────────────────────────────┘   │  się kodem, potem zmień hasło. │
                                     └────────────────────────────────┘
```
Bez „Załóż konto” i bez cennika (3.1.3(f)). Konto zakłada się w panelu WWW.

### M3 Parowanie: właściciel daje kod (E11) → opiekun łączy (E03)
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│ ←  Telefon dla: Babcia Ela     │   │ ←  Kod od rodziny              │
│  ┌────────────┐                │   │  ┌──────────────────────────┐  │
│  │ ▓▓ ▓▓▓ ▓▓▓ │  Kod:          │   │  │  [ podgląd kamery – QR ]  │  │
│  │ ▓▓▓ ▓ ▓▓▓▓ │  K7XR-48PD-Q2  │   │  └──────────────────────────┘  │
│  │ ▓ ▓▓▓▓ ▓▓▓ │  ważny 1 godz. │   │  albo wpisz: [K7XR]-[48PD]-[Q2]│
│  └────────────┘                │   │                                │
│  1. Zainstaluj GlucareHub      │   │  ✓ Rodzina: Anna K.            │
│  2. „Mam kod od rodziny”       │   │  Będziesz dostawać alarmy:     │
│  3. Zeskanuj albo wpisz kod    │   │   • Zosia   • Kuba             │
│                                │   │  i widzieć ich cukier.         │
│  Telefon dostanie alarmy       │   │  Na liście jako: Babcia Ela    │
│  wszystkich osób konta         │   │                                │
│  i zobaczy ich cukier.         │   │  [      Połącz telefon       ] │
│  [  Wyślij link (SMS/…)     ]  │   │  Właściciel dostanie e-mail    │
└────────────────────────────────┘   │  o nowym telefonie.            │
                                     └────────────────────────────────┘
```

### M4 „Czy ten telefon Cię obudzi?” (E04/E12)
```
┌────────────────────────────────┐
│ ←  Czy ten telefon Cię obudzi? │
│  ✓ Powiadomienia włączone      │
│  ✓ Alarmy krytyczne (iPhone):  │
│    przebijają wyciszenie       │
│  ✗ Oszczędzanie baterii (Andr.)│
│    [ Wyłącz dla GlucareHub ]   │
│  ✓ Pełny ekran alarmu (Andr.)  │
│  ! Ostatni test: nigdy         │
│                                │
│  [   Wyślij alarm testowy   ]  │
│  Przyjdzie w ciągu minuty,     │
│  także przy wyciszonym tel.    │
│  Alarmy z aplikacji CGM zostaw │
│  włączone – to dodatkowy kanał.│
└────────────────────────────────┘
```

### M5 Dziś (E05) i M6 Osoba (E06)
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│ Dziś                    ☾  ⚙   │   │ ←  Zosia                   ⋯   │
│ ┌────────────────────────────┐ │   │  68 ↘ −6 mg/dl · 2 min temu    │
│ │⚠ Zosia: niski cukier, 3 min│ │   │  Tryb „Sport” do 18:00         │
│ │ Anna się tym zajmuje [Zobacz]│ │ ┌────────────────────────────┐ │
│ └────────────────────────────┘ │   │ │250┤                        │ │
│ ┌────────────────────────────┐ │   │ │180┤‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾│ │
│ │ Zosia          ● 2 min temu│ │   │ │   │  ╱‾‾╲     ╱╲           │ │
│ │  68  ↘  −6   mg/dl  NISKI  │ │   │ │ 70┤_╱____╲___╱__╲__.       │ │
│ │  ‾‾\__/‾‾‾\___             │ │   │ │   │ 🍽    💉               │ │
│ │  IOB 0,4 j · COB 12 g      │ │   │ │   └12:00──14:00──16:00──── │ │
│ └────────────────────────────┘ │   │ └────────────────────────────┘ │
│ ┌────────────────────────────┐ │   │  [3h] [6h] [12h] [24h]         │
│ │ Kuba           ● 4 min temu│ │   │  Pętla AAPS · 1 min temu       │
│ │  142 →  +2  mg/dl W NORMIE │ │   │  IOB 0,4 j  COB 12 g  bazal 0,6│
│ │  ‾‾‾\__/‾‾‾‾‾\___          │ │   │  Sensor 9 dni · pompa 61 %     │
│ └────────────────────────────┘ │   │  14 dni: w zakresie 72 %       │
│ To nie wyrób medyczny. …       │   │  [+Posiłek][+Insulina][+Notatka]│
├────────────────────────────────┤   │  (przyciski od v1.1)           │
│  Dziś   Alarmy   Dyżury  Więcej│   └────────────────────────────────┘
└────────────────────────────────┘
```
Kolory jak w panelu: w normie `#0b7a52`, wysoki `#9a5b10`, niski `#b42a2a`, nieaktualny `#5f6d70`. Stan zawsze też słowem (NISKI / W NORMIE), nie tylko kolorem.

### M7 Ekran alarmu (E07) i M8 Ekran blokady
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│████████████ ALARM █████████████│   │             21:48              │
│            Zosia               │   │ ┌────────────────────────────┐ │
│     BARDZO NISKI CUKIER        │   │ │⚠ GlucareHub · Krytyczne    │ │
│                                │   │ │Zosia: b. niski · 53 mg/dl ↓│ │
│            52 ↓                │   │ │od 21:47 · dyżur: Tomek     │ │
│      mg/dl · 1 min temu        │   │ ├─────────────┬──────────────┤ │
│                                │   │ │ Zajmuję się │ Odłóż 15 min │ │
│  Od 21:47 · 2. powtórzenie     │   │ └─────────────┴──────────────┘ │
│  Dyżur: Tomek (bez reakcji)    │   │  (ten sam alarm zmienia się na:│
│ ┌────────────────────────────┐ │   │   „✓ Tomek się tym zajmuje”,   │
│ │      ZAJMUJĘ SIĘ TYM       │ │   │   potem „Koniec alarmu”)       │
│ └────────────────────────────┘ │   │ ┌ Live Activity (na żywo) ───┐ │
│ [ Odłóż 15 min ]  [ Wykres ]   │   │ │Zosia 124 → +2 · 3 min      │ │
│ To nie wyrób medyczny.         │   │ │▁▂▃▄▅▅▄▄▃  dyżur: Tomek     │ │
└────────────────────────────────┘   │ └────────────────────────────┘ │
                                     └────────────────────────────────┘
```
- Powiadomienie pokazuje wartość (zasada 7). Na blokadzie jest też stale Live Activity (iOS) albo stałe powiadomienie (Android) z cukrem wszystkich osób, aktualizowane przy każdym odczycie.
- Na Androidzie ekran alarmu otwiera się na pełnym ekranie także przy zablokowanym telefonie (full-screen intent).
- iPhone przy blokadzie pokazuje tylko powiadomienie, a pełny ekran po jego dotknięciu.
- Powtórzenia, „X się tym zajmuje” i „Koniec alarmu” podmieniają to samo powiadomienie (jeden identyfikator na epizod).

### M9 Alarmy (E08) i oś czasu (E09)
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│ Alarmy                    ⚙    │   │ ←  Zosia · Bardzo niski cukier │
│ TRWA TERAZ                     │   │ 21:47  start: 52 mg/dl         │
│ ┌────────────────────────────┐ │   │ 21:47  push → Tomek (dyżur)  ✓ │
│ │● Zosia · Niski cukier 68 ↘ │ │   │ 21:57  eskalacja do wszystkich │
│ │ od 21:47 · Tomek: zajmuje się│ │ 21:57  push → Anna (iPhone)  ✓ │
│ │ [Zajmuję się]   [Odłóż]    │ │   │ 21:57  SMS → Babcia Ela      ✓ │
│ └────────────────────────────┘ │   │ 21:58  Anna: Zajmuję się       │
│ DZIŚ                           │   │        (iPhone Anny)           │
│ 21:47 Zosia · Niski · Tomek ✓  │   │ 22:20  koniec alarmu: 84 mg/dl │
│ 14:10 Kuba · Wysoki · odłożony │   │ ✓ = doręczone na telefon       │
│ 03:12 Zosia · Brak danych 25min│   │   (od B7; wcześniej „wysłane”) │
│ WCZORAJ …                      │   │                                │
└────────────────────────────────┘   └────────────────────────────────┘
```

### M10 Dyżury (E10)
```
┌────────────────────────────────┐
│ Dyżury                         │
│ ┌────────────────────────────┐ │
│ │ Teraz: Tomek, do 07:00     │ │
│ │ Potem: Anna                │ │
│ │ [ Zamień się dziś ]        │ │
│ └────────────────────────────┘ │
│        Dzień        Noc        │
│  Pn    Anna         Tomek      │
│  Wt    Anna         Anna       │
│  Śr    Tomek        Tomek (zam.)│
│  …                             │
│  Eskalacja do wszystkich: 10 min│
│  Bardzo niski i brak danych:   │
│  zawsze do wszystkich          │
└────────────────────────────────┘
```

### M11 Więcej (E20) i M12 Ustawienia (E13)
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│ Więcej                         │   │ Ustawienia                     │
│ OPIEKA                         │   │ Język: polski               ›  │
│  Odbiorcy i telefony        ›  │   │ Wygląd: jak w systemie      ›  │
│  Tryby                (v1.1) › │   │ Blokada Face ID     [  wył ]   │
│  Karta ICE · Pakiet szkolny  › │   │ Telefony konta              ›  │
│ ZDROWIE                        │   │   iPhone Anny (ten)            │
│  Raport 14 dni        (v1.2) › │   │   Pixel Tomka (opiekun)        │
│ KONTO                          │   │   Samsung Babci Eli (opiekun)  │
│  Ten telefon (test alarmu)  ›  │   │ [ Wyloguj ten telefon ]        │
│  Ustawienia                 ›  │   │   (przestanie dostawać alarmy) │
│  Plan Zosi: Standard do 12.11  │   │ [ Usuń konto i dane ]          │
│  Pomoc · Regulamin · Prywatność│   │ Wersja 1.0.0 (45) · serwer 0.9 │
│  Pełny panel w przeglądarce ↗  │   └────────────────────────────────┘
└────────────────────────────────┘
```
„Plan Zosi” to tylko tekst, bez przycisku. „Pełny panel” otwiera `app.glucarehub.com/dashboard`, nigdy stronę płatności.

### M13 Opiekun: Dziś i Ustawienia
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│ Dziś          (Babcia Ela)     │   │ Ustawienia                     │
│ ┌ Zosia  124 → +2 · 3 min ───┐ │   │ Połączono z rodziną: Anna K.   │
│ │ ▁▂▃▄▅▅▄▃▃  W NORMIE        │ │   │ Alarmy: wszystkie osoby konta  │
│ └────────────────────────────┘ │   │ Język alarmów: polski       ›  │
│ ┌ Kuba   142 → +0 · 4 min ───┐ │   │ Jednostka: mg/dl            ›  │
│ └────────────────────────────┘ │   │ Czy ten telefon Cię obudzi? ›  │
│ Dyżur teraz: Tomek             │   │ [  Odłącz ten telefon  ]       │
│ Twój dyżur: dziś od 19:00      │   │   (przestanie dostawać alarmy) │
├────────────────────────────────┤   │                                │
│ Dziś · Alarmy · Dyżury · Ustaw.│   └────────────────────────────────┘
└────────────────────────────────┘
```

### M14 Widżety i cukier na blokadzie (MVP), tryb nocny (v1.1)
```
 mały (iOS/Android)  średni (iOS/Android)                Tryb nocny (czarne tło)
┌────────────┐      ┌───────────────────────────┐      ┌──────────────────────┐
│ Zosia      │      │ Zosia 124 →  │ Kuba 186 ↗ │      │        Zosia         │
│ 124 →      │      │ ▁▂▃▄▅▅▄▃     │ ▃▄▅▆▇▇▆    │      │         124          │
│ +2 · 3 min │      │ 3 min temu   │ 5 min temu │      │          →           │
└────────────┘      └───────────────────────────┘      │   3 min temu · +2    │
 Blokada iOS: [◔ 124→]  [Zosia 124 → · 3 min]          │ Kuba 142 →  dyżur: T.│
 Android: stałe powiadomienie „Zosia 124 → +2 · 3 min” └──────────────────────┘
```
Widżet zawsze pokazuje wiek odczytu, a przy starych danych szarzeje („Brak nowych danych od 25 min”). iOS odświeża widżety ekranu głównego rzadko (budżet systemu). Dlatego ciągły podgląd dają Live Activity i stałe powiadomienie Androida, aktualizowane pushem z serwera przy każdym odczycie.

### M15 Dziennik (v1.1)
```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│ Dziennik · Zosia          [+]  │   │ Nowy wpis                      │
│ DZIŚ                           │   │ [Posiłek][Insulina][Ruch][Not.]│
│ 13:05 🍽 Obiad 45 g → +62/1,5 h│   │ Węglowodany:  [ 45 ] g         │
│ 13:00 💉 Bolus 3,5 j (z NS)    │   │ Kiedy: teraz ▾                 │
│ 16:30 🏃 Rower 40 min          │   │ Notatka: [                  ]  │
│ 18:00 📝 Katar, gorsza noc?    │   │ ☐ Zapisz też w Nightscoucie    │
└────────────────────────────────┘   │ [          Zapisz           ]  │
                                     └────────────────────────────────┘
```

---

## 5. Architektura aplikacji

**React Native + Expo SDK 57** (stabilne od 30.06.2026, React Native 0.86, Nowa Architektura). Kompilacje „development build”, bez Expo Go. Na SDK 58 przechodzimy, gdy wyjdzie stabilne (wsparcie iOS 27).

Dlaczego Expo:
- ten sam TypeScript i React co w panelu;
- moduły natywne przez Expo Modules API (alarm Androida, rozszerzenia iOS);
- `expo-widgets` (widżety iOS + Live Activities pisane w React) jest stabilne od SDK 56.

Odrzucone: Capacitor/opakowanie strony (ryzyko wytycznej 4.2, a natywne alarmy i tak potrzebne), Flutter oraz osobno Kotlin i Swift (nowe języki, zero współdzielenia z panelem).

| Obszar | Wybór | Uwagi |
|---|---|---|
| Nawigacja | Expo Router: grupy `(auth)`, `(owner)/(tabs)`, `(caregiver)/(tabs)`, `alert/[id]`, `app/pair` | linki uniwersalne tylko pod `/app/*` |
| Klient API | generowany z `backend/openapi.yaml` (`openapi-typescript` + `openapi-fetch`) | spec ma 100 % tras; nie przepisujemy 2900 linii `types.ts` |
| Stan serwera | TanStack Query: 60 s tylko na wierzchu, odświeżenie po powrocie i po pushu, ETag/304 | jak `useGlucose` w panelu |
| Pamięć podręczna | MMKV: ostatni stan + `fetchedAt`, wiek danych widoczny offline | |
| Sekrety | `expo-secure-store` (Keychain/Keystore) | tokeny `gha1.` (15 min) i `ghr1.` (rotowany) |
| Push | `expo-notifications`: **natywny token** (`getDevicePushTokenAsync`), kategorie z akcjami, kanały Androida | serwer mówi wprost do APNs i FCM, bez usługi Expo Push |
| Akcje z powiadomień | „Zajmuję się” / „Odłóż” bez otwierania aplikacji; awaryjnie token akcji v2 z treści push | spike S1/S2 |
| Widżety iOS / Live Activity | `expo-widgets` (SDK 57, tylko iOS), wspólna App Group; Live Activity aktualizowana pushem z serwera (APNs `liveactivity`); po 8 h serwer uruchamia ją od nowa (push-to-start, iOS 17.2+) | **MVP** |
| Android: stałe powiadomienie + widżet | stałe powiadomienie aktualizowane wiadomością FCM przy każdym odczycie; widżet: `react-native-android-widget` albo mały moduł Glance | **MVP**, wybór biblioteki po spike'u S3 |
| Potwierdzenie doręczenia | iOS: Notification Service Extension; Android: natywna usługa FCM. Wysyłają `POST /v1/app/receipt` zaraz po odebraniu alarmu, także przy zabitej aplikacji | **MVP**, na tym opiera się „SMS jako zapas” |
| Wykres | `react-native-svg`, port logiki `TodayChart.tsx` (pasmo, kolory, luki, znaczniki) | Skia tylko, jeśli SVG nie wyrobi |
| Teksty | i18next + react-i18next, PL + EN (DE po ukończeniu w panelu) | test zgodności kluczy jak w panelu |
| Logika wspólna | pakiet `shared/` (czysty TS): jednostki (18,01559), Δ/5 min, strzałki, świeżość, `access`/`screenCatalog`, `problem` | panel może przejść później (porządkuje 3 przeliczniki mmol, UF1) |
| Blokada | `expo-local-authentication` (opcjonalna) | nie blokuje alarmów ani akcji z blokady |
| Inne | `expo-camera` (QR), `expo-keep-awake` (noc), `expo-haptics`, `lucide-react-native` | |
| Testy | Jest + React Native Testing Library; E2E Maestro (iOS Simulator + emulator Androida) | |
| Kompilacje | EAS Build + Submit (development / preview / production) | awaryjnie lokalnie: `expo prebuild` + Xcode/Gradle |
| OTA | EAS Update **wyłączone w v1** | wydania tylko przez sklep, po „wdróż” |

**Struktura w repo** (obok `app/` i `backend/`):
```
mobile/
  app/                 # Expo Router: (auth)/, (owner)/(tabs)/, (caregiver)/(tabs)/, alert/[id].tsx, app/pair.tsx
  src/api/             # klient OpenAPI, odświeżanie tokenu, problem+json, nagłówki X-App-*
  src/features/        # today/, alerts/, shifts/, pairing/, device-check/, settings/ …
  src/notifications/   # rejestracja urządzenia, kanały, kategorie, akcje, kolejka akcji offline
  src/widgets/         # iOS (expo-widgets) + Android
  src/ui/              # tokeny z index.css, przycisk, karta, baner, wykres
  src/i18n/            # pl.json, en.json (+ de.json)
  e2e/                 # Maestro
shared/                # czysty TS, bez DOM i bez import.meta.env
```

**Sesja w aplikacji:**
- logowanie zwraca `accessToken` (15 min) i `refreshToken` (rotowany przy każdym odświeżeniu, 90 dni dla właściciela, 365 dla opiekuna);
- odświeżanie jest tylko jedno naraz; serwer toleruje ponowienie poprzedniego tokenu przez 24 h, bo zgubiona odpowiedź nie może odłączyć telefonu;
- przy 401 `session_revoked` aplikacja pokazuje czerwony baner „Ten telefon nie dostaje alarmów” i ekran logowania;
- `426 app_update_required` przychodzi tylko przy logowaniu, odświeżaniu i parowaniu, nigdy przy odczycie ani akcji alarmu;
- nagłówki `X-App-Platform` i `X-App-Version` idą przy każdym zapytaniu;
- GET ponawiany raz po 429/5xx (jak `http.ts`); `Idempotency-Key` tam, gdzie używa go panel;
- tryb atrap do UI i E2E, bez serwera.

**Wygląd** (z `app/src/index.css`):
- kolor główny `#0e6b5e` (ciemny motyw: `#4fd1c5`), tło `#f6f4ef` / `#0d191c`, powierzchnia `#ffffff` / `#152428`;
- font Plus Jakarta Sans, promienie 10/14/18/22, ikony lucide;
- motyw z systemu; tryb nocny: tło `#000`, cyfry `#FF453A`.

**Dostępność:**
- czytnik ekranu czyta „68 miligramów na decylitr, spada, 2 minuty temu”;
- działa duża czcionka systemowa;
- stan opisany słowem, nie tylko kolorem;
- haptyka przy alarmie.

---

## 6. Backend – zmiany (PR-y B1–B9) i panel WWW (W1–W2)

Projekt sprawdzony na kodzie (`backend/`, commit 26d63f8). Zasady wspólne dla każdego PR:
- migracja z `-- down:`, test `migration-0NN.test.ts` (wzór: `migration-068`), odświeżony `docs/schema.sql`;
- każda trasa w `openapi.yaml` (`schema.test.ts`) i w `SCREEN_ROUTES` albo w nowej tabeli `CARE_ROUTES` (z własnym testem zgodności);
- wpis w `CONTRACT-DIFF.md`; testy przed zmianą;
- **każdy PR można wdrożyć osobno**: bez kluczy APNs/FCM i bez telefonów, które włączyły alarmy, nic się nie wysyła.

**Kluczowe decyzje projektowe:**
1. **Jedna nowa tabela `app_devices`** (migracja 069) trzyma razem urządzenie i jego sesję:
   - rola `owner` albo `caregiver` + `recipient_id`;
   - `install_id`, platforma, `app_id`, `push_token`, `apns_env`, `critical_ok`, `alarms_enabled`;
   - hasze tokenu odświeżania, `revoked_at`.
   - `push_subscriptions` (Web Push) zostaje bez zmian.
2. **Rodzaj kanału zostaje `push`.** Nie dodajemy nowego, bo to wymagałoby zmiany CHECK-ów w 4 kolumnach migracji 043 i wielu `switch`-y.
   - Każdy odbiorca ma jeden wiersz `alert_channels` z `address='devices'`.
   - `targetsOf` rozwija go: dla właściciela na Web Push + jego telefony, dla opiekuna na jego telefony.
   - Znika warunek „push tylko dla właściciela” (`alert-channels.ts:173`).
3. **Tokeny aplikacji osobne od panelu.** Access token `gha1.…` ma osobny klucz pochodny od `JWT_SECRET`, więc panel go nie przyjmie, a aplikacja nie przyjmie tokenu panelu.
   - `resolvePrincipal` przyjmuje je niezależnie od `SESSION_BEARER_ENABLED` i bez CSRF.
   - Limity zapytań liczone są per urządzenie, a nie per IP. Chroni to przed CGNAT u operatorów.
4. **Wylogowanie w panelu nie odłącza telefonów.** Obecny `POST /v1/auth/logout` wylogowuje wszystkie przeglądarki, jak dziś.
   - Wywołane z aplikacji wylogowuje tylko ten telefon.
   - Osobny przycisk „Wyloguj wszędzie (telefony przestaną dostawać alarmy)”.
   - Zmiana hasła odłącza telefony właściciela poza bieżącym (wysyła e-mail, opiekunów nie rusza).
   - ZMIANA KONTRAKTU (tekst w `openapi.yaml`) → decyzja nr 3.
5. **Opiekun nie ma dostępu do `/v1/me*`** (403 `caregiver_scope`). Ma własne trasy `/v1/care/*`: bieżący cukier, alarmy z 24 h, akcje, dyżury do odczytu, swój język i jednostka.
6. **Treść push z wartością cukru** (decyzja 10.10). Projekt agenta zakładał domyślnie brak wartości, jak w SMS-ie; decyzja właściciela to zmienia.
   - Przełącznik serwera `APP_PUSH_VALUES` domyślnie `true`.
   - Test przypina format treści.
   - SMS dalej bez wartości.
7. **Naprawa przy okazji:** `deleteChannel` (`alerts.ts:719`) kasuje dziś wszystkie subskrypcje Web Push konta przy usunięciu dowolnego kanału push. Bez tej poprawki usunięcie telefonu opiekuna skasowałoby push właściciela.

| PR | Cel | Migracja | Nowe trasy |
|---|---|---|---|
| **B1** Podstawy aplikacji | `GET /v1/app/config` (min. wersja per platforma, dostępność push, linki); `.well-known` (AASA tylko dla `/app/*`, `assetlinks.json`); nagłówki `X-App-*` w logu; maskowanie `gha1.`/`ghr1.` w logach | – | `/v1/app/config`, `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json` |
| **B2** Lekki odczyt cukru | `GET /v1/me/glucose/current?hours=1..24`: per osoba `current{status,value,direction,delta5,at}` + odczyty + pętla; słaby ETag → 304; wspólny helper `services/glucose-current.ts` (z `share.ts`) | – | `/v1/me/glucose/current` |
| **B3a** Sesje telefonów właściciela | `app_devices`, `services/app-auth.ts`, `routes/app.ts`; logowanie, odświeżanie z rotacją i tolerancją 24 h, wylogowanie tego telefonu, rejestracja tokenu push | **069** `app_devices` | `/v1/app/auth/login`, `/refresh`, `/logout`, `GET/PUT /v1/app/device` |
| **B3b** Zarządzanie telefonami | lista i odłączanie; `revoke-all`; zmiana hasła (`signOutDevices`); unieważnienie przy `DELETE /v1/me`, `eraseAccount`, `erasePendingSetup` | – | `GET/DELETE /v1/me/devices`, `POST /v1/me/devices/revoke-all` |
| **B4** Logowanie kodem z e-maila | kod 6 cyfr w `magic_links` (hasz), szablon `app_login_code`, zawsze 202, max 10 błędnych kodów na konto na dobę; nigdy linki z panelu (pułapka AUD-001) | **070** `magic_link_code` | `/v1/app/auth/email-code`, `/email-code/verify` |
| **B5** Nadawcy APNs i FCM (bierni) | port `AppPushSender`; `infra/apns.ts` (HTTP/2, JWT ES256), `infra/fcm.ts` (HTTP v1, OAuth RS256), router per platforma, atrapa; konfiguracja fail-safe (`APNS_*`, `FCM_*`, pliki kluczy tylko w orchestratorze); mapowanie błędów na `gone`/`failed`; **w tym samym PR** `app/src/features/legal/dataFlows.ts` + test + teksty `privacy_proc_*` pl/en/de (inaczej CI czerwone) | – | – |
| **B6** Telefon właściciela jako kanał | `targetsOf`, `liveChannelSql`, `kindsFor`, `deliverOne`, `tellFamily`, `notifyRecipients`; budowa treści `appAlertText()`; poprawka `deleteChannel`/`deleteRecipient`; blok `app` w `GET /v1/me/alerts` i w onboardingu | **071** `device_id` w `alert_events` i `alert_deliveries` | – (włączenie przez `PUT /v1/app/device`) |
| **B7** Akcje z sesją i potwierdzenia | podział `actOnAlert` na `resolveActor` + `performAction`; akcja z panelu i z aplikacji (zapis telefonu); token akcji v2 z `deviceId`; potwierdzenie doręczenia → status `delivered`, obowiązkowe, bo od niego zależy SMS awaryjny (B11) | – | `POST /v1/me/alerts/:id/act`, `POST /v1/app/receipt` |
| **B8** Parowanie opiekunów + `/v1/care/*` | kod 10 znaków (Crockford, 1 h, jeden aktywny na odbiorcę) + link `https://app.<domena>/app/pair#t=…`; odbiór tworzy urządzenie opiekuna i włącza jego kanał push; e-mail do właściciela; opiekun z telefonem staje się celem dyżuru | **072** `app_pairing_codes` | `POST/DELETE /v1/me/alerts/recipients/:id/app-pairing`, `POST /v1/app/pair`, `GET/PATCH /v1/care/me`, `GET /v1/care/glucose`, `GET /v1/care/alerts`, `POST /v1/care/alerts/:id/act`, `GET /v1/care/shifts` |
| **B9** Retencja | telefony bez alarmów nieaktywne 180 dni → odłączenie; odłączone wiersze kasowane po 30 dniach, kody parowania po 1 dniu; **nigdy** automatycznie telefonu z włączonymi alarmami (tylko po „gone” od dostawcy) | – | – |
| **B10** Cukier na żywo (decyzja 10.10) | przy każdym nowym odczycie (tick orchestratora) wysyłka do telefonów, które włączyły podgląd: iOS – aktualizacja Live Activity (APNs `liveactivity`, priorytet 5, przy alarmie 10; po 8 h nowa przez push-to-start); Android – wiadomość FCM, z której aplikacja odświeża stałe powiadomienie i widżet; po 15 min bez odczytu serwer sam wysyła stan „Brak nowych danych” | **073** tokeny Live Activity i ustawienie podglądu przy `app_devices` | `PUT /v1/app/device` (tokeny, włącz/wyłącz podgląd) |
| **B11** SMS awaryjny (decyzja 10.10) | gdy odbiorca ma telefon z włączonymi alarmami: SMS czeka; idzie dopiero bez potwierdzenia doręczenia (B7) po 3 min (bardzo niski, brak danych) albo 10 min (reszta z SMS) i bez „Zajmuję się”; limity SMS i treść bez wartości jak dziś; oś czasu pokazuje „SMS awaryjny” | – (kolejka `alert_followups`) | – |

**Panel WWW** (małe PR-y front-endu):
- **W1:** lista telefonów i odłączanie w „Odbiorcy i kanały”; nowe teksty wylogowania („Wyloguj z przeglądarek” / „Wyloguj wszędzie”); po zmianie hasła lista telefonów, które przestaną dostawać alarmy.
- **W2:** przycisk „Dodaj telefon (aplikacja)” przy odbiorcy: QR + kod (ten sam endpoint co w aplikacji).

**Wdrożenie** (lista kontrolna przy B1/B5):
- Cloudflare nie może stawiać wyzwań (Bot Fight Mode) na `/v1/app/*`, `/v1/care/*` i `/.well-known/*`;
- bloki `location = /.well-known/…` w obu plikach nginx `web` (`nginx.conf`, `nginx.traefik-only.conf`); Traefik bez zmian;
- klucze APNs `.p8` i konto serwisowe FCM tylko na serwerze, w katalogu sekretów. Właściciel wkłada je sam, agent nie czyta `.env*` ani `secrets/`.

---

## 7. Alarmy i powiadomienia

| Reguła | iOS (`interruption-level`) | Android (kanał) | Akcje |
|---|---|---|---|
| `urgent_low` Bardzo niski, `no_data` Brak danych | **critical** + dźwięk krytyczny, gdy telefon zgłosił zgodę i serwer ma `APNS_CRITICAL_ALERTS`; inaczej **time-sensitive** | `gh_alarm_critical_v1`: najwyższa ważność, dźwięk alarmu, przebicie DND, pełny ekran | Zajmuję się · Odłóż 15 min |
| `low`, `high`, `fast_drop`, `loop_stale`, alarm testowy | time-sensitive | `gh_alarm_v1` | Zajmuję się · Odłóż |
| `sensor_ending`, `phone_battery` | active | `gh_reminder_v1` | Zajmuję się |
| „X się tym zajmuje”, „Koniec alarmu”, raport z nocy | passive | `gh_update_v1` (cichy) | – |

Zasady:
- **Jeden epizod = jedno powiadomienie.** Identyfikator `a-<instancja>-<reguła>`: powtórzenia, eskalacja, „X się tym zajmuje” i „Koniec alarmu” podmieniają je zamiast dokładać nowe. Podmianę po `tag` na Androidzie sprawdza spike S1.
- **Czas życia:** alarm 1 h (jak dziś `PUSH_TTL_SEC`), aktualizacje i raporty 6 h.
- **Akcja z powiadomienia** idzie przez API z tokenem telefonu, więc wiadomo, który telefon kliknął. Gdy sesja wygasła, użyty zostaje token akcji v2 z treści push. Bez sieci akcja czeka w kolejce, a aplikacja pokazuje „nie wysłano”.
- **Kanały Androida mają wersję w ID**, bo po utworzeniu nie da się zmienić ich dźwięku.
- **Duplikaty:** właściciel z PWA i aplikacją na tym samym telefonie dostanie alarm dwa razy. Aplikacja przy konfiguracji podpowiada wyłączenie push przeglądarki na tym telefonie.
- **Języki:** treść alarmów jest dziś tylko po polsku i angielsku (IB3/IB4 jeszcze nie w main).

Uprawnienia i pułapki:
- **iOS:**
  - alarmy krytyczne wymagają osobnej zgody Apple (formularz; odpowiedź trwa od dni do tygodni) i nie ma gwarancji, że ją dostaniemy;
  - bez zgody zostaje „time-sensitive”, które przebija Skupienie tylko wtedy, gdy użytkownik na to pozwoli;
  - przy logowaniu telefon zgłasza `critical_ok`.
- **Android:**
  - pełny ekran (`USE_FULL_SCREEN_INTENT`) wymaga deklaracji w Play Console i może wymagać zgody użytkownika (Android 14+);
  - przebicie DND wymaga zgody użytkownika: dostęp do „Nie przeszkadzać” albo ustawienie kanału;
  - oszczędzanie baterii wyłączamy przez ekran ustawień, bez restrykcyjnego `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`;
  - dla Samsunga i Xiaomi instrukcja „nie usypiaj aplikacji”.
- **Wartość cukru w powiadomieniu (od MVP, decyzja 10.10):** w treści push, jak w Telegramie i e-mailu; Apple i Google technicznie ją widzą (wpis w przepływach danych). Szyfrowanie treści w v2.
- **Potwierdzenie doręczenia:** iOS: rozszerzenie NSE; Android: natywna usługa FCM. Wysyła `POST /v1/app/receipt` zaraz po odebraniu alarmu, także przy zabitej aplikacji. Brak potwierdzenia w czasie N uruchamia SMS awaryjny (B11).
- **Cukier na blokadzie (B10):**
  - iOS:
    - Live Activity (blokada + Dynamic Island) aktualizowana pushem przy każdym odczycie;
    - system kończy ją po 8 h, więc serwer startuje nową przez push-to-start (iOS 17.2+);
    - Apple ogranicza częstotliwość aktualizacji: odczyt co 5 min mieści się w budżecie, `NSSupportsLiveActivitiesFrequentUpdates` daje zapas (do sprawdzenia w spike'u S4).
  - Android:
    - stałe powiadomienie (na blokadzie i na górnej belce) odświeżane wiadomością FCM;
    - działa też przy zabitej aplikacji (natywna usługa).
  - Brak nowych odczytów przez 15 min → serwer wysyła stan „Brak nowych danych od 15 min”, bo telefon sam tego nie policzy, gdy aplikacja śpi.

---

## 8. Fazy i kolejność

**F0 – przygotowanie** (równolegle; część czeka na Apple, Google i D-U-N-S)

Zadania właściciela (agent ich nie robi):
- **Z0.1** Konto Apple Developer i Google Play Console. Do developmentu i TestFlightu wewnętrznego wystarczy konto indywidualne. Przed publikacją potrzebne konwersja na organizację albo przeniesienie aplikacji (sekcja 9).
- **Z0.2** D-U-N-S i podmiot prawny, od razu, bo trwa tygodnie.
- **Z0.3** Klucz APNs (`.p8`), projekt Firebase (FCM) + konto serwisowe; potem wniosek do Apple o alarmy krytyczne (tekst uzasadnienia przygotuję).
- **Z0.4** Telefony testowe: co najmniej iPhone + Pixel + Samsung/Xiaomi.

Zadania agenta:
- **Z0.5** Klikalne makiety hi-fi → akceptacja.
- **Z0.6** Spike'i na gałęzi `claude/mobile-spike` (kod do wyrzucenia, tylko odpowiedzi):
  - **S1 Android:** FCM (tylko dane, wysoki priorytet), aplikacja zabita, Doze, po restarcie. Sprawdzamy: kanał alarmowy, przebicie DND, pełny ekran, podmianę po `tag`, akcję bez otwierania aplikacji. Jeśli `expo-notifications` nie wystarczy, robimy moduł Kotlin przez Expo Modules API.
  - **S2 iOS:** APNs `time-sensitive` + kategoria z akcjami przy zabitej aplikacji; potem `critical` po zgodzie Apple.
  - **S3:** widżet iOS (`expo-widgets`) i wybór biblioteki widżetu Androida.
  - **S4:** Live Activity aktualizowana z serwera (budżet aktualizacji).

**F1 – backend:** B1 → B2 → B3a → B3b → B4 → B5 → B6 → B7 → B8 → B10 → B11 → B9, potem W1–W2. Każdy PR osobno, po „wdróż”.

**F2 – aplikacja MVP:**

| PR | Zakres | Potrzebuje |
|---|---|---|
| A1 | szkielet Expo, tokeny wyglądu, i18n, klient API, atrapy, CI (typy, lint, Jest), `shared/` | – |
| A2 | logowanie (hasło, kod), sesja, wylogowanie, baner „nie dostaje alarmów” | B3a, B4 |
| A3 | Dziś + Osoba (wykres SVG, pętla, sprzęt, świeżość, offline) | B2 |
| A4 | push: rejestracja, kanały, kategorie, akcje, ekran alarmu, kolejka akcji, potwierdzenie doręczenia (NSE na iOS, natywna usługa na Androidzie) | B5, B6, B7 |
| A5 | „Czy ten telefon Cię obudzi?” + alarm testowy | B6 |
| A6 | Alarmy: trwa teraz, historia, oś czasu | B7 |
| A7 | parowanie: właściciel daje kod, opiekun łączy; tryb opiekuna | B8 |
| A8 | Dyżury (podgląd + zamiana), Ustawienia (telefony, usuń konto, odłącz) | B3b |
| A9 | cukier na blokadzie i widżety: Live Activity + Dynamic Island + widżety blokady i ekranu głównego (iOS), stałe powiadomienie + widżet (Android), stan „brak nowych danych” | B2, B10 |

**F3 – beta z rodzinami** (2–4 tyg.):
- TestFlight (rodziny jako testerzy wewnętrzni) + testy wewnętrzne Google Play;
- tydzień alarmów na sucho według macierzy z sekcji 10;
- poprawki.

**F4 – v1.1:**
- tryb nocny, Dziennik, Tryby, ICE/Szkoła (QR);
- ustawienia alarmów i edycja dyżurów w aplikacji.
- (Widżety, Live Activity, stałe powiadomienie i potwierdzenia doręczeń są już w MVP – decyzja 10.10).

**F5 – publikacja w sklepach.** Warunki: podmiot prawny i konta organizacji, regulamin i polityka po prawniku, hosting w UE (decyzja o płatnych kontach), stanowisko prawnika w sprawie MDR.

**Później (v2):**
- zegarki (Apple Watch, Wear OS), Apple Zdrowie / Health Connect;
- pełne konta opiekunów i zawężenie do wybranych osób;
- szyfrowanie treści push; CarPlay/Android Auto.

**Szacunek** (Claude pisze, właściciel przegląda): F0 ok. 1 tydz. pracy (plus czekanie na Apple i D-U-N-S), F1 ok. 3–4 tyg. (z B10/B11), F2 ok. 4–5 tyg. (z A9), F3 2–4 tyg., v1.1 ok. 2 tyg. Termin F5 zależy od spraw prawnych, nie od kodu.

---

## 9. Sklepy, prawo, koszty

**Apple** (App Review Guidelines i zasady zapisu do programu):
- **5.1.1(ix):** aplikacje z obszaru ochrony zdrowia zgłasza **podmiot prawny**, nie osoba prywatna.
- JDG Apple zapisuje jako konto **indywidualne**, a w sklepie sprzedawcą jest wtedy imię i nazwisko. Do publikacji najpewniej potrzebna jest spółka (np. sp. z o.o.).
- Konto organizacji wymaga: D-U-N-S, prawa do podpisywania umów, działającej strony WWW i e-maila w domenie firmy (np. `@glucarehub.com`).
- **Beta działa bez tego.** TestFlight wewnętrzny obejmuje do 100 osób dodanych jako użytkownicy App Store Connect i nie przechodzi przeglądu Apple. TestFlight zewnętrzny obejmuje do 10 000 osób, z krótkim przeglądem.
- **1.4.1:** aplikacje medyczne są sprawdzane dokładniej i muszą przypominać o konsultacji z lekarzem.
- **5.1.1(v):** obowiązkowe usuwanie konta dotyczy aplikacji, które konta zakładają. My nie zakładamy, ale „Usuń konto” i tak dajemy (`DELETE /v1/me` już jest, z 72 h zwłoki).
- **3.1.3(f):** bez zakupów i bez wezwań do zakupu poza aplikacją.
- Dodatkowo:
  - Privacy Manifest;
  - etykiety prywatności (dane zdrowotne powiązane z użytkownikiem, bez śledzenia);
  - uprawnienie „Time Sensitive”;
  - wniosek o alarmy krytyczne.

**Google Play:**
- Google **zaleca** konto organizacji dla aplikacji zdrowotnych i medycznych; D-U-N-S jest obowiązkowy dla takiego konta. Są doniesienia o odrzuceniach z kont prywatnych, więc traktujemy to jak wymóg.
- Nowe konta prywatne muszą najpierw przejść test zamknięty: 12 testerów przez 14 dni (konta organizacji są zwolnione).
- Deklaracje: aplikacja zdrowotna, Data safety, pełny ekran (FSI).
- Obowiązuje aktualny wymagany poziom docelowego API.

**Prawo:**
- **MDR:** stanowisko prawnika. Reguła 11: oprogramowanie monitorujące z alarmami może być wyrobem klasy IIa/IIb. Alarmy przebijające „Nie przeszkadzać” wzmacniają charakter „monitorujący”.
- **`PRZEPLYWY-DANYCH.md`:** nowe przepływy:
  - APNs (Apple) i FCM (Google): treść alarmu z wartością cukru oraz aktualizacje „na żywo” co odczyt (decyzja 10.10);
  - metadane telefonów (model, wersja, token push);
  - telefony opiekunów widzą cukier wszystkich osób konta;
  - e-maile o nowych telefonach.
- Regulamin i polityka prywatności w wersji dla aplikacji.

**Koszty:**
- Apple 99 USD/rok;
- Google Play 25 USD jednorazowo;
- D-U-N-S bezpłatnie;
- EAS: plan darmowy albo ok. 19 USD/mies.;
- APNs i FCM bez opłat;
- telefony testowe.

**Repo jest publiczne (AUD-148).** W `mobile/` nie ma sekretów. Plik `google-services.json` z ograniczonym kluczem API jest dopuszczalny.

---

## 10. Testy i weryfikacja

**Backend:**
- vitest natywnie na Macu (embedded-postgres), **bez** `container-backup.test.ts`;
- APNs: atrapa serwera `http2.createServer` w procesie testów; sprawdza nagłówki, JWT, cache JWT, mapowanie błędów i to, że klucz nigdy nie trafia do logów;
- FCM: wstrzyknięty `fetch`; sprawdza podpis, cache tokenu OAuth i błędy;
- testy integracyjne:
  - `app-auth`: rotacja, ponowienie poprzedniego tokenu, ponowne użycie → odłączenie, wylogowanie panelu nie rusza telefonów;
  - `alerts-app-push`: identyfikator epizodu, poziomy, test „brak wartości w treści”, `gone` → kanał wyłączony;
  - `care-pairing` i `care-scope`: kody, 403 na `/v1/me*`, dyżur na telefon opiekuna, usunięcie kanału opiekuna nie kasuje push właściciela;
  - `live-updates` (B10): jedna wysyłka na nowy odczyt, stan „brak nowych danych” po 15 min, nowa Live Activity po 8 h, wyłączony podgląd = brak wysyłki;
  - `sms-fallback` (B11):
    - brak potwierdzenia → SMS po N min;
    - potwierdzenie albo „Zajmuję się” → bez SMS-a;
    - odbiorca bez telefonu z aplikacją → SMS jak dziś;
    - limity SMS bez zmian;
- testy zgodności: `schema.test.ts`, `SCREEN_ROUTES` i `CARE_ROUTES`, nginx dla `.well-known`, `dataFlows.test.ts`.

**Aplikacja:**
- Jest: jednostki, Δ, świeżość, mapowanie reguł na kanały, klient API (odświeżanie, 401, 426, 429);
- RNTL: ekrany na atrapach;
- Maestro na symulatorach:
  - logowanie → Dziś → alarm testowy → „Zajmuję się”;
  - parowanie opiekuna;
  - wylogowanie → baner „nie dostaje alarmów”.

**Macierz alarmów na prawdziwych telefonach** (przed betą i przed każdym wydaniem):
- telefon zablokowany; wyciszony; „Nie przeszkadzać”; Skupienie „Sen”; oszczędzanie baterii;
- aplikacja zabita; po restarcie telefonu; 10 min bez sieci i powrót;
- Android: Doze po godzinie bez ruchu; Samsung i Xiaomi;
- mierzymy:
  - czas od odczytu do dzwonka;
  - akcję z blokady;
  - podmianę „Koniec alarmu”;
  - eskalację dyżuru do drugiego telefonu (opiekun);
  - działanie po zmianie hasła właściciela;
  - tryb samolotowy u opiekuna → SMS awaryjny po 3 min;
  - Live Activity / stałe powiadomienie przez całą noc (czy nadąża za odczytami, czy po 8 h startuje od nowa).

**Środowiska:**
- development: staging na QNAP-ie (LAN, port 8089) albo atrapy;
- beta: produkcja (`api.glucarehub.com`).

---

## 11. Ryzyka

| Ryzyko | Skutek | Co robimy |
|---|---|---|
| Apple nie da alarmów krytycznych | iPhone nie przebije wyciszenia | time-sensitive + SMS/Telegram dla bardzo niskiego; P6 (połączenie głosowe) jako plan B |
| Odrzucenie w sklepie (podmiot, 1.4.1, MDR) | brak publikacji | beta przez TestFlight i testy wewnętrzne; sprawy prawne startują w F0 |
| Odłączenie telefonu po cichu (zmiana hasła, ponowne użycie tokenu, usunięcie konta) | brak alarmów | baner w aplikacji, e-mail, tolerancja 24 h przy odświeżaniu, push zależy tylko od odłączenia lub „gone” |
| Opóźnione push (Doze, „zabójcy” aplikacji) | późny alarm | „Czy ten telefon Cię obudzi?”, kilka kanałów, pomiar czasów w becie |
| QNAP w domu = jeden punkt awarii | brak alarmów przy awarii prądu lub sieci | baner „Serwer nie odpowiada”, zewnętrzny watchdog działa, „zostaw alarmy CGM” |
| Cloudflare blokuje klienta natywnego | aplikacja nie działa | wyjątki dla `/v1/app/*`, `/v1/care/*`, `/.well-known/*` |
| Treść push i odczyty „na żywo” u Apple/Google | dane zdrowotne u dostawców | świadoma decyzja (jak Telegram/e-mail dziś); wpis w przepływach, pytanie do prawnika, systemowe ukrywanie podglądu; szyfrowanie treści w v2 |
| Limity Live Activity (8 h, budżet aktualizacji) | podgląd na blokadzie znika albo się spóźnia | ponowny start przez push-to-start, stan „brak nowych danych” wysyłany z serwera, spike S4 przed A9 |
| SMS awaryjny zależy od potwierdzeń z telefonu | brak potwierdzenia = zbędny SMS; zgubiony SMS = brak zapasu | potwierdzenie natywne (NSE/usługa FCM), pomiar w becie, SMS z limitem i bez wartości jak dziś |
| Opiekun widzi wszystkie osoby konta | za szeroki dostęp | jasny tekst przy parowaniu; zawężenie w v2 |
| Rozjazd typów front/mobile/backend | błędy w danych | klient z OpenAPI, testy kontraktu, `shared/` |
| Rozrost zakresu | brak bety | MVP = A1–A8, reszta w v1.1+ |

---

## 12. Kolejka decyzji (pytam po jednej)

1. ~~Kto korzysta z aplikacji~~ → **właściciel + opiekunowie przez parowanie** (10.10.2026).
2. Podmiot prawny i właściciel kont deweloperskich, nazwa wydawcy w sklepie.
3. Wylogowanie w panelu (ZMIANA KONTRAKTU): „wyloguj z przeglądarek” + osobne „wyloguj wszędzie (z telefonami)”. Zalecane, bo inaczej wylogowanie laptopa wyłącza alarmy w telefonie.
4. ~~Wartość cukru w powiadomieniu~~ → **tak, aplikacja zastępuje SMS; SMS tylko awaryjnie** (10.10.2026).
4a. Czas do SMS-a awaryjnego: proponuję 3 min (bardzo niski, brak danych) i 10 min (reszta). Do potwierdzenia przy B11.
5. Raporty awarii: Sentry (region UE) / GlitchTip na QNAP-ie / brak w becie.
6. Identyfikatory: `com.glucarehub.app` (+ `.dev` dla wersji deweloperskiej), nazwa „GlucareHub”, kategoria w sklepie (Medycyna czy Zdrowie i fitness, z prawnikiem).
7. EAS w chmurze czy kompilacje lokalne na Macu.

---

## 13. Następne kroki po akceptacji planu

1. ~~Klikalne makiety hi-fi~~ → **gotowe:** 19 ekranów, https://claude.ai/artifact/6Ds5R1oV6EeRbxrkPnVr6z. Czekam na Twoje uwagi.
2. **Plan w repo:** gałąź `plans/2026-10`, plik `backend/docs/plans/plan-mobile.md`, jako źródło prawdy dla agentów.
3. **Spike'i S1–S2** na prawdziwych telefonach. Ich wynik decyduje o module natywnym Androida.
4. **PR B1** (podstawy aplikacji), potem kolejne według sekcji 8. Każdy po Twoim „ok”, wdrożenie po „wdróż”.

---

## 14. Pliki krytyczne

**Backend:**
- `backend/src/api/session.ts` (`resolvePrincipal`), `backend/src/services/auth.ts` (logout, zmiana hasła, `confirmEmail`), `backend/src/api/rate-budgets.ts`, `backend/src/api/routes/auth.ts`, `backend/src/api/app.ts`; nowe: `backend/src/services/app-auth.ts`, `backend/src/api/routes/app.ts`, `routes/care.ts`
- `backend/src/ports.ts` (+ `AppPushSender`), `backend/src/infra/web-push.ts` (wzór), nowe `backend/src/infra/apns.ts`, `fcm.ts`, `app-push.ts`, `backend/src/fakes/fake-app-push.ts`, `backend/src/runtime.ts`, `backend/src/ctx.ts`
- `backend/src/services/alert-channels.ts` (`targetsOf` :152–187, `liveChannelSql`, `ensurePushChannel`, token akcji :364–391), `backend/src/services/alerts.ts` (`deliverOne` ~:1463, `notifyRecipients` ~:2346, `actOnAlert` :2168, `deleteChannel` :719, budowa treści ~:1088–1119)
- `backend/src/services/retention.ts`, `backend/src/services/customer.ts` (usuwanie konta), `backend/src/services/glucose.ts` + nowe `glucose-current.ts`, `backend/src/logging.ts`
- `backend/src/orchestrator/scheduler.ts` (B10: wysyłka „na żywo” po nowym odczycie), kolejka `alert_followups` w `alerts.ts` (B11: SMS awaryjny)
- `backend/src/config.ts` (`resolveChannels` :744–786), `backend/src/api/screen-gate.ts`, `backend/openapi.yaml`, `backend/CONTRACT-DIFF.md`, `backend/migrations/069–072`, `backend/docs/schema.sql`
- `backend/deploy/staging/nginx.conf`, `nginx.traefik-only.conf`, `backend/docs/ALERT-CHANNELS.md`, `docs/legal/PRZEPLYWY-DANYCH.md`

**Panel WWW:**
- `app/src/features/legal/dataFlows.ts` (+ test), `app/src/features/account/live/AlertsPage.tsx` (W1/W2), teksty wylogowania;
- do przeniesienia: `live/model.ts`, `TodayChart.tsx`, `alertsText.ts`, `shiftsText.ts`, `api/problem.ts`, `entitlements/access.ts`, `screenCatalog.ts`, `index.css`.

**Nowe:** `mobile/`, `shared/`, `.github/workflows/mobile.yml`.

---

## Źródła (zasady sklepów i narzędzi, stan na 10.2026)
- App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- Apple – zapis do programu (osoba vs organizacja): https://developer.apple.com/programs/enroll/
- Google Play – wybór typu konta: https://support.google.com/googleplay/android-developer/answer/13634885
- Google Play – testy dla nowych kont prywatnych: https://support.google.com/googleplay/android-developer/answer/14151465
- Google Play – pełny ekran i usługi pierwszoplanowe: https://support.google.com/googleplay/android-developer/answer/13392821
- Expo SDK 57: https://expo.dev/changelog/sdk-57 · `expo-notifications`: https://docs.expo.dev/versions/latest/sdk/notifications/ · `expo-widgets`: https://docs.expo.dev/versions/latest/sdk/widgets/
- Wysyłanie bezpośrednio przez FCM/APNs: https://docs.expo.dev/push-notifications/sending-notifications-custom/
