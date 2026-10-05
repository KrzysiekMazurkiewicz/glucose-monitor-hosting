# plan-i18n-site: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 18

---

## [1/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 1/7: stan dzisiejszy strony, SEO i formatow

Część 1/7 plan-i18n-site: stan dzisiejszy strony, SEO i formatów (faza 1, niczego nie zmieniałem). Źródło: wt-deploy 6dc6de3 (= origin/main = staging). Uwaga: lokalny ref `main` w głównym repo to stary d9b8f61, więc gałęzie implementacyjne muszą startować z `origin/main`.
Skrót: front formatuje wszystko przez Intl, ale z jednym stałym regionem na język i bez nadpisań; strona główna to jedna neutralna SPA bez canonical, hreflang, robots.txt i sitemapy; język konta nigdzie nie jest czytany ani zmieniany. Proponuję bez nowych zależności: prerender samych stron publicznych wtyczką Vite, negocjację języka po stronie klienta, jeden moduł formaterów z nadpisaniami i jeden plik słownika.
STRONA I INFRA
- `app/index.html` to jeden neutralny plik dla każdej ścieżki (`lang="en"`, angielski title i description, jeden inline-skrypt motywu). Hash CSP tego skryptu siedzi w 7 blokach `backend/deploy/staging/nginx.conf`, a `backend/test/integration/nginx-security-headers.test.ts` wymaga dokładnie jednego inline `<script>`. Brak canonical, hreflang, OG, robots.txt, sitemap.xml (`app/public/` ma tylko ikony i manifest); fallback `try_files … /index.html` oddaje HTML SPA także dla `/robots.txt` i `/sitemap.xml`.
- `router.tsx`: `Landing` jest na `/` i pseudo-ścieżkach `/who /features /how /pricing /faq` (scroll do sekcji); żadna ścieżka nie niesie języka; nieznana ścieżka to NotFound ze statusem 200. Na sztywno w `Landing.tsx`: lista urządzeń (`SOURCES`, :16) i przykład hero `mg/dL` (:63, :116) oraz `6,8%` (:94, :133), czyli przecinek w każdym języku. Ok. 32 komunikaty EN niosą twierdzenia zależne od regionu i płatności (UE, RODO, BLIK: `trust_eu`, `l2_tr1_*`, `faq_a7`, `pricing_foot`, `units_mgdl`).
- Cloudflare → NPM (ręczny vhost `npm-glucohost.conf`, na stagingu `X-Robots-Tag: noindex, nofollow`) → kontener `web` (nginx). Docelowo (`DOMENA-GLUCAREHUB.md`) apex, `app.` i `api.` wskazują na TEN SAM `web`, czyli jedna SPA na trzech hostach. Backend czyta `Accept-Language` i `CF-IPCountry` tylko do sugestii waluty (`services/plans.ts:22`).
- `07-front.sh`, `build-front.sh` i `build-bundle.sh` wołają `vite build` wprost, więc generowanie stron musi siedzieć w buildzie Vite (wtyczka jak `apiModeGuard`), nie w skrypcie npm. `07-front.sh` wyklucza po NAZWIE każdy `index.html` (krok 3), a krok 4 wysyła tylko główny: `/pl/index.html` nie dojechałby na QNAP.
JĘZYK I FORMATY DZIŚ (grep po app/src, bez testów i mocków)
- `detectLang()` (`i18n/index.ts:33`): localStorage `gh-lang` → `?lang=` → 2 litery `navigator.language` (bez listy i regionu) → `en`; `changeLang()` zapisuje tylko localStorage i `<html lang>`. `accounts.locale` jedzie przy rejestracji i waitliście (`buildCheckout.ts:11`), ale UI go nie czyta (zero `me.locale`), a endpointu zmiany nie ma. Przełącznik tylko w `LanguageMenu`; ekranu Ustawień nie ma, „Pomoc” to mailto (`AccountNav.tsx`). Częściowo zrobione: DE kompletny (1262 klucze jak EN i PL, pilnuje `locales.test.ts`), ES/FR/NL „soon”, CS/SK/UK brak.
- `config.ts:136-148` mapuje język na stały region (en→en-GB, pl→pl-PL, de→de-DE) i korzysta z tego tylko `lib/format.ts` (~118 wywołań: formatDate 63, formatMoney 29, formatNumber 12, formatDateTime 11). Reszta omija mapowanie: 59 × `new Intl.DateTimeFormat(lang…)` (30 plików) i 30 × `Intl.NumberFormat(lang…)` (17 plików) dostaje gołe `en` = en-US, więc EN ma dwa formaty naraz (helpery en-GB, reszta en-US: „Oct 5”, zegar 12 h). Panel klienta ma 81 konstruktorów Intl w 21 plikach (GearPage 9, TherapyPage 8), admin 20 w 11; 8 technicznych (`en-CA`, `sv-SE`: klucze dni) ma zostać niezależnych od języka.
- Zero nadpisań: `hourCycle:'h23'` wymuszone w 10 miejscach (8 wyświetlających); 4 listy godzin na sztywno 24 h (`AlertsPage.tsx:36`, `ShiftsPage.tsx:29`, `TherapyPage.tsx:37`, oś `SharedViewPage.tsx:255`); tydzień zawsze od poniedziałku (ISO: `ShiftsPage.tsx:31`, dni okna AAPS); w 4 miejscach `toFixed` daje kropkę (`instanceSettings.ts:43`, `instanceErrors.ts:62`, `StepNightscout.tsx:62`, `PlanEditor.tsx:213`; 17 innych to współrzędne SVG i zostają).
- Polski i jeden kraj: `SchoolPage.tsx:90,247` (`fmtValue(…,'pl')`: karta szkolna drukuje przecinek zawsze), `IcePublicPage.tsx:35` (domyślnie `'pl'`), strefa `Europe/Warsaw` w `lib/buildWindow.ts:4-5`, `WizardContext.tsx:75,77`, `MedsPage.tsx:72`; lista stref kreatora (`StepNightscout.tsx:26`) ma 14 pozycji bez Pragi i Bratysławy, choć `timezoneOptions()` w `lib/buildWindow.ts` zna całą Europę. `LangCode` to zamknięta unia en|pl|de w `config.ts:9`, `api/types.ts:372,398,446` i `backend/src/api/schemas.ts:7,33`.
- mmol/L jest formatowane w ok. 10 miejscach z czterema stałymi (18 na sztywno w `TeacherPage.tsx:30`, `AlertsPage.tsx:57`, `modesModel.ts:24`; 18.016; 18.01559; `MGDL_PER_MMOL`): temat plan-units, ale wszystkie mają wołać jedno `formats.glucose()` z mojego modułu.

---

## [2/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 2/7: strona publiczna, hreflang, negocjacja jezyka

Część 2/7 plan-i18n-site: propozycja dla strony publicznej (punkt 5).
Co daje SPA bez SSR: Google renderuje JS, ale hreflang i canonical opisuje w HTML, nagłówku HTTP i sitemapie (trzy równoważne metody; o JS dokumentacja milczy). Podglądy linków i część crawlerów (m.in. AI) zwykle JS nie wykonują i widzą pusty `<div id="root">` z angielskim tytułem.
D1 adresy: `/pl /en /de`, później `/cs /sk /uk`; angielski regionalny `/en-gb /en-us /en-ca` dopiero przy starcie tych rynków (`/en` zostaje ogólnym). Uwaga: `uk` to ukraiński, rynek brytyjski to `en-gb`. `/` to wejście bez języka: ta sama zawartość co `/en` (canonical `/en`, `x-default` → `/en`). Jedna tabela `app/src/site/siteLocales.ts`: ścieżka, język, region, rynek, hreflang, og:locale, status `live|draft`. W menu, routerze, hreflang, sitemapie i negocjacji jest tylko `live` = język w 100% przetłumaczony (Google odradza stron z przetłumaczonym samym szkieletem). DE jest kompletny, więc idzie od razu; szkielety CS/SK/UK czekają ukryte.
D2 prerender tylko stron publicznych, bez SSR: wtyczka Vite `siteShells()` (wzorem `buildGuard.ts`: czysta funkcja + cienki wrapper; `enforce: 'post'`, do potwierdzenia spike'iem na Vite 8) w `generateBundle` emituje `pl|en|de/index.html`, `sitemap.xml` i `robots.txt` ze zbudowanego `index.html` i komunikatów (jedna funkcja `readMessages`). Strona ma `<html lang>`, title, description, canonical, komplet hreflang (z sobą samą) + `x-default`, og/twitter (obraz tylko gdy jest asset), `<noscript>` z hero, nawigacją i FAQ (czytelne dla crawlerów bez JS, bez CLS) oraz `modulepreload` paczki języka. CSP i nagłówki bez zmian: skrypt motywu jest bajt w bajt ten sam (test sprawdza hash w wygenerowanych stronach), a `location /` z `try_files $uri $uri/ /index.html` serwuje `/pl` bez zmian w nginx.conf (do sprawdzenia na stagingu: `curl -I /pl` = 200 bez 301; awaryjnie `try_files $uri $uri/index.html /index.html`). Pozostałe ścieżki dostają ten sam `index.html`, więc `Layout` w runtime zdejmuje z nich canonical i hreflang, a trasom aplikacji (dashboard, admin, order, login, payment, provision, auth, waitlist, emails) ustawia `noindex`, jak już robią strony tokenowe; `/terms /privacy /contact /status` zostają indeksowalne.
Build i hosty: `VITE_SITE_ORIGIN` (domyślnie `https://${config.domain}`) i `VITE_SITE_INDEXABLE` (domyślnie false; `07-front.sh cutover` ustawia true): build niezaindeksowalny daje `noindex` i `Disallow: /`, więc staging nie trafi do indeksu nawet bez nagłówka z NPM. Indeksowany tylko apex; `app.` i `api.` dostają w NPM `X-Robots-Tag: noindex, nofollow` (dopisać do kroku A4 w `CUTOVER-KROK-PO-KROKU.md` i do `DOMENA-GLUCAREHUB.md`). W Cloudflare mają być wyłączone Rocket Loader (przepisuje skrypty, psuje hash CSP; skrypty konkurenta w `research/diab.html` mają jego sygnaturę `type="<hash>-module"`) i Email Address Obfuscation (przepisuje adresy w HTML).
D3 język z Accept-Language po stronie klienta, jak istniejące `normalizeHashRoute` w `main.tsx`: `negotiateRootLocale()` przed utworzeniem routera przepisuje WYŁĄCZNIE dokładne `/` przez `history.replaceState` (zachowuje `?query#hash`): `?lang=` → zapisany wybór → pierwszy pasujący tag z `navigator.languages` (cała lista) → `en`. Pętli nie ma z konstrukcji: cel nigdy nie jest `/`, adresy językowe i reszta nie są ruszane, zero odpowiedzi 3xx; jawny adres językowy nigdy nie jest przekierowywany (Google: nie przekierowuj automatycznie między wersjami językowymi). Boty bez JS zostają na `/` (treść `/en`), a każdy język ma adres, sitemapę, hreflang i linki w `<noscript>`; bez sniffingu UA. Zapamiętanie: przełącznik zapisuje `gh-lang` (plus pierwsze wejście na adres językowy, gdy nic nie zapisano); na stronie głównej przełącznik przechodzi na adres docelowego języka; zalogowany: patrz część 3.
Odrzucone: (a) tylko JS w head: kruche dla podglądów i crawlerów bez JS; (b) pełny SSR/SSG lub headless prerender w deployu: komponenty SSR-safe, drugi cel buildu, przeglądarka w ścieżce wdrożenia, koszt wysoki, zysk mały skoro Google renderuje JS (wrócić, jeśli Search Console pokaże problem); (c) negocjacja w nginx (`map $http_accept_language` + 302) lub regułą Cloudflare: ręcznie wdrażany plik i reload na QNAP, nietestowalne w e2e, reguły CF poza repo, a Cloudflare daje 302 domyślnie 20 min cache, gdy kiedyś włączy się cache HTML (docs); (d) subdomeny językowe kolidują z wildcardem instancji `<sub>.glucarehub.com`, ccTLD to koszt operacyjny.

---

## [3/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 3/7: ksztalt locale, formatery, ekran ustawien

Część 3/7 plan-i18n-site: kształt locale po stronie frontu, formatery i ekran ustawień (punkt 3, front). Z tego korzystają plany odbiorców i jednostek.
Model: `LocalePrefs = { language: LangCode; region: RegionCode; hourCycle: null|'h23'|'h12'; decimal: null|'point'|'comma'; weekStart: null|1|6|7 }`, null = wg regionu. Region z krótkiej listy per język (en: GB/US/CA, de: DE/AT/CH, fr: FR/CA/BE/CH, es: ES/US, nl: NL/BE, reszta jeden), bo tag `język-region` musi istnieć w CLDR; efektywny tag Intl to `${language}-${region}` z `-u-nu-latn`. „Format daty” = region (osobnego pola kolejności dat nie robię, pytanie 3). Poza obiektem zostają strefa czasowa (konto, osoba lub odbiorca) i jednostka glikemii (osoba). Ten sam obiekt niesie odbiorca (Telegram, e-mail, dyżurny, link szkolny); wysłałem ten kształt plan-i18n-recipients.
Formatery: `createFormats(prefs): Formats`, czysta fabryka z cache'em instancji Intl (dziś konstruktory powstają przy każdym renderze): `number`, `glucose(value, unit)` (value już w tej jednostce; mg/dL całkowite, mmol/L jedno miejsce, separator użytkownika, bez grupowania), `percent`, `money(minor, cur)`, `date(at, 'short'|'medium'|'long'|'weekday', {timeZone})`, `time`, `dateTime`, `timeOfDay('07:30')` (etykieta wg 12/24 h, wartość na drucie zostaje 24 h), `weekday(isoDay, 'short'|'long')`, `weekOrder()`, `firstDay`, `relative`, `list(items, 'and'|'or')`. Separator: podmiana części `decimal` z `formatToParts`, a grupa tysięcy dostaje znak z konwencji (przecinek dziesiętny → spacja nierozdzielająca, kropka → przecinek). 12/24 h przez `hourCycle`, nie `hour12`. Tydzień: `Intl.Locale.getWeekInfo()` (Baseline od lipca 2026) z detekcją funkcji i małą tabelą zapasową (US/CA niedziela, reszta rynków poniedziałek); obraca tylko kolejność wyświetlania (siatka Dyżurów, wybór dni okna AAPS), dane na drucie zostają ISO (pon = 1).
Podłączenie: `LocaleProvider` (pod `AuthProvider`) trzyma prefs i wystawia `useFormats()`. Dla 89 dzisiejszych wywołań `Intl.DateTimeFormat|NumberFormat(lang, …)` drop-in `dtf(lang, opts)` i `nf(lang, opts)` o tych samych sygnaturach (kodemod regexem): gdy `lang` = język aktywny stosują aktywne prefs, inaczej `defaultPrefs(lang)`, więc czyste funkcje i testy zostają deterministyczne, a `lib/format.ts` zachowuje sygnatury (118 wywołań bez ruszania). RelativeTimeFormat i ListFormat (8 miejsc) idą przez `formats.relative/list`. Reguła ESLint (`no-restricted-syntax`, bez wtyczek) zakazuje `new Intl.DateTimeFormat|NumberFormat|RelativeTimeFormat|ListFormat` z argumentem innym niż literał oraz `toLocale*String` poza `lib/locale/`; wyjątki globami obszarów (start: `features/admin/**`, maleje do zera), więc techniczne `'en-CA'` (klucze dni) przechodzą. Re-render po zmianie prefs: własne zdarzenie w `react.bindI18n` albo `useSyncExternalStore` (spike w S1). Pola edycji pokazują liczby w separatorze użytkownika, parsowanie zostaje tolerancyjne na `,` i `.`.
Pierwszeństwo źródeł: adres językowy lub `?lang=` (ten widok) → konto, ale tylko gdy `source:'user'` → localStorage (`gh-lang` + nowy `gh-locale`) → przeglądarka (`navigator.languages`, region z tagu) → en/GB. Konto nie może wygrać z urządzeniem, dopóki ktoś go świadomie nie ustawił, bo dzisiejsze `accounts.locale` to kopia języka UI z rejestracji. Zalogowany zmienia język w nagłówku = zapis do konta (jeden język UI, maili i alarmów właściciela). Strony tokenowe (`/s /v /i`) biorą prefs z DTO linku lub odbiorcy; admin zostaje lokalny (`/v1/me*` odpowiada adminowi 403). `gh-lang` w localStorage nie przechodzi z `glucarehub.com` na `app.glucarehub.com` (inne originy): mostem jest konto; cookie z `Domain=.glucarehub.com` odpada (współdzielone z instancjami klientów).
Ekran: nowy `/dashboard/settings` (always-on, grupa Konto obok Planu i faktur) z kartą „Język i formaty”: język, format regionalny, 12/24 h, separator, pierwszy dzień tygodnia (każde „Auto”) i podgląd na żywo („Dziś 14:05, 5 paź 2026, 6,8 mmol/L, tydzień od poniedziałku”). Zapis `PUT /v1/me/locale` (API z planu odbiorców; do czasu backendu w `MockApi`). Komponent pól (`LocaleFields`) wchodzi też do edytora odbiorcy w planie odbiorców. Natywne `<input type="date|time">` (Pricing, MedsPage, IcePage, BuildWindowCard) ignorują prefs aplikacji: ograniczenie do opisania.

---

## [4/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 4/7: rynek, slownik terminow, tresc per rynek, punkty styku

Część 4/7 plan-i18n-site: rynek, słownik terminów i treść per rynek (punkty 5 i 6) oraz punkty styku.
Osie (nazwy w kodzie, żeby ich nie mieszać): `language` (od użytkownika), `region` formatów (część `LocalePrefs`), `market` (kraj konta lub strony: terminy, urządzenia, dokumenty), region danych (infrastruktura, plan-region) i region dostawcy (LibreLinkUp/Dexcom Share, `api/types.ts:1701`). Rynek wynika z konta (kraj z planu regionów), z adresu językowego na stronie publicznej albo jest `null` (profil domyślny „UE”), nigdy z IP. `app/src/i18n/markets.ts`: `MarketId` (pl cs sk ua de gb fr es nl us ca), `country`, `regionId` (z planu regionów, nie duplikuję), `defaultUnit` (wypełnia plan-units; jednostka i tak jest per osoba). Tabela `siteLocales` wskazuje rynek (`/en` = `null`, przyszłe `/en-gb` = `gb`).
Słownik: jeden plik `app/src/i18n/glossary.ts`, trzy rodzaje wpisów, każdy z obowiązkowym `note` po angielsku (kontekst dla tłumacza): `term` (`a1c`: domyślnie HbA1c, `us` i `ca` A1C; `cgm`; `sensor`), `lineup` (kolejność urządzeń: UE Libre przed Dexcom, `us` odwrotnie; zasila pasek „Works with” w `Landing.tsx`, `firstStepsText`, kolejność w `SourcesPage` i presety `gearText`), `doc` (nazwy dokumentów szkolnych per rynek i język z krótką formą, np. brytyjski Individual Healthcare Plan/IHP, amerykańskie DMMP i plan 504, francuski PAI; do potwierdzenia z ekspertem rynku). Resolver `resolveTerms(market, language)`: rynek+język → język → rynek+en → en. Widoczność urządzeń (np. AAPS tylko w UE) zostaje flagą regionu; słownik tylko nazywa i porządkuje.
Wiązanie z mechanizmem (mechanizm-neutralne, wysłałem to plan-i18n-mechanism): przy i18next przestrzeń `glossary` zasilana `addResourceBundle` dla bieżącej pary (rynek, język) i `$t(glossary:a1c)` w komunikatach (bez zmian w wywołaniach `t()`); przy samym ICU domyślne argumenty `{term_a1c}` (nazwy płaskie); kod i moduły `*Text.ts` wołają `term('a1c')`. Reguła dla tłumaczy: termin tylko w mianowniku lub nieodmienny, inaczej słowo piszemy wprost (PL: sensor/sensora). Komunikaty dostają liczby i daty jako gotowe stringi z `Formats`, bez `{n, number}` w ICU, bo nadpisania użytkownika tamtędy nie przejdą. Test: każde odwołanie istnieje, każdy wpis ma `note` i `en`.
Treść per rynek dla P1, trzy warstwy: (1) ten sam komunikat + fakty rynku jako zmienne (terminy, `hosting` zamiast „Servers in the EU”, przykład hero z danych rynku zamiast `mg/dL` i `6,8%` na sztywno); (2) pojedyncze zdania przez kontekst i18next (`trust_hosting_us` z fallbackiem na `trust_hosting`); (3) osobna sekcja lub komponent tylko gdy zmienia się układ. Tekst prawny, cena i twierdzenia o hostingu zależą od REGIONU (plan-region-*), język tylko wybiera tłumaczenie tego tekstu; `/terms` i `/privacy` zostają bez prefiksu językowego.
Punkty styku: z plan-i18n-mechanism: wiązanie słownika, jedna reguła `no-restricted-syntax` z selektorami obu planów (w flat config dwie reguły o tej samej nazwie się nie sumują), klucze meta strony, status języków `live|draft`; z plan-i18n-recipients: kształt `LocalePrefs`, `GET/PUT /v1/me/locale`, `source`, wspólne wektory `qa/contract/locale-vectors.json`; z plan-units: `formats.glucose`, `defaultUnit`, jedna stała mmol; z plan-region-*: rynek↔region, fakty o hostingu, legal; z P11: `features/admin/**` na koniec, a wyjątki lintu globami, żeby nowe pliki z gałęzi P11 nie wywalały lintu (P11 edytuje m.in. `Backups.tsx`, `BackupReadiness.tsx`, `Overview.tsx`, `shared.tsx`, które mają 7 miejsc z Intl).

---

## [5/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 5/7: pliki, schemat, testy

Część 5/7 plan-i18n-site: pliki, schemat, testy.
NOWE (kod i komentarze po angielsku): `app/src/site/siteLocales.ts` (tabela języków publicznych, `localeFromPath`, `pathFor`, klaster hreflang) + test; `app/src/site/siteBuild.ts` (czyste funkcje stron, sitemapy i robots + wtyczka `siteShells()`) + `siteBuild.test.ts`; `app/src/lib/siteLocale.ts` (`negotiateRootLocale`) + test; `app/src/lib/locale/{prefs,formats,legacy}.ts` (`legacy` = `dtf`/`nf`) i `LocaleProvider.tsx` + testy; `qa/contract/locale-vectors.json` (wspólne wektory z backendem); `app/src/i18n/markets.ts` i `glossary.ts` + test; `app/src/features/account/live/SettingsPage.tsx` i `LocaleFields.tsx` + test; `app/e2e/site-locales.spec.ts` i `locale-formats.spec.ts`; `app/public/og-image.png` (grafika od właściciela, jedna dla wszystkich języków).
ZMIENIANE: `vite.config.ts` (wtyczka), `main.tsx` (negocjacja, `LocaleProvider`), `router.tsx` (trasy języków generowane z tabeli wewnątrz `WizardScope` + `LocaleRoute`), `i18n/index.ts` (`detectLang`: adres i cała lista przeglądarki), `config.ts` (tabela języków ze statusem, koniec stałego `localeOf`), `lib/format.ts` (na `dtf`/`nf`, sygnatury bez zmian), `LanguageMenu.tsx` (nawigacja na adres języka + zapis do konta), `Footer.tsx` (prawdziwe linki do wersji językowych), `Layout.tsx` (strażnik SEO), `Landing.tsx` (urządzenia i przykład z danych rynku), `AccountNav.tsx` i `entitlements/screenCatalog.ts` (wiersz settings), `api/{ports,types,http,mock/mockApi}.ts` + `CONTRACT.md` (locale), `test/render.tsx` (reset prefs), `en|pl|de.json` (2 klucze `meta_title`, `meta_description` i klucze ekranu), `eslint.config.js` (reguła).
MASOWO: ok. 37 plików z Intl (59 DateTimeFormat, 30 NumberFormat, 8 innych) kodemodem `new Intl.DateTimeFormat(` → `dtf(` i `new Intl.NumberFormat(` → `nf(` w features/account, dashboard, wizard i lib (admin po P11, 20 miejsc); ręcznie: 4 listy godzin, 2 miejsca w `SchoolPage`, `TZS` w kreatorze → `timezoneOptions()`, 4 `toFixed` wyświetlania.
DEPLOY: `backend/deploy/release/07-front.sh` (wykluczenie po ścieżce, strony językowe wysyłane na końcu, krok 6 sprawdza też `/pl /en /de` bajt w bajt), `backend/deploy/staging/build-front.sh` (przekazanie `SITE_ORIGIN` i `SITE_INDEXABLE`), `DOMENA-GLUCAREHUB.md` i `CUTOVER-KROK-PO-KROKU.md` (krok A4: noindex na `app.` i `api.`, ustawienia Cloudflare), `app/DEPLOY.md`, `app/README.md`. `nginx.conf` bez zmian (opcjonalnie `try_files … $uri/index.html`).
SCHEMAT: moje kroki nie zmieniają bazy. Ostatnia migracja na origin/main to `036_onboarding.sql` (034 to pusta luka), żadna gałąź nie ma 037+. Migracja prefs konta i odbiorców należy do planu odbiorców (najbliższy wolny numer 037, rollback jako komentarz `down` wg konwencji repo); nic nie usuwamy: istniejące `accounts.locale` zostaje jako `source:'default'`.
TESTY (`cd app && npx tsc -b --noEmit && npm run lint && npm test`; e2e `npm run e2e` lokalnie, bo CI go dziś nie uruchamia): `prefs.test.ts` (lista przeglądarki, region z listy języka, gołe `en` → GB), `formats.test.ts` (macierz 6 lokalizacji × 12/24 h, separator, tydzień, północ jako 00:05 a nie 24:05, `glucose` mg/dL i mmol/L), `vectors.test.ts` (wektory wspólne z backendem), `legacy.test.ts` (`dtf`/`nf` = Intl bez prefs), `glossary.test.ts` (łańcuch, `note`, odwołania, kolejność Libre/Dexcom), `siteBuild.test.ts` (jeden inline-skrypt równy temu z `index.html`, czyli hash CSP; canonical; wzajemność hreflang; `x-default`; sitemapa; `noindex` przy buildzie niezaindeksowalnym; brak języków `draft`), `siteLocale.test.ts` (tylko `/`, brak pętli, `?query#hash`, lista języków), `SettingsPage.test.tsx`; poprawić `modesModel.test.ts:45,63` (zakładają „Oct 6”). E2E: `/pl /en /de` (html lang, title, canonical i hreflang w surowym HTML przez `request.get`), `/` z `locale: 'pl-PL'` ląduje na `/pl`, bot bez JS zostaje na `/`, przełącznik zmienia adres i zapamiętuje, 12/24 h zmienia oś wykresu Dziś, separator `6,8` ↔ `6.8`, niedziela jako pierwszy dzień w Dyżurach; do macierzy `npm run audit` dodać `/pl /en /de`. Backend: `nginx-security-headers.test.ts` bez zmian, dopóki nie dodajemy `location`.

---

## [6/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 6/7: ryzyka, czego nie robie, kontrola reczna

Część 6/7 plan-i18n-site: ryzyka, czego świadomie nie robię, kontrola ręczna na produkcji.
RYZYKA
1. `07-front.sh`: błąd w wykluczeniu zostawi front bez stron językowych albo skasuje pliki (skrypt ma już bezpiecznik `comm`); sprawdzić na kopii `web/` i `/pl` bajt w bajt.
2. Cloudflare lub NPM przepisze HTML (Rocket Loader, obfuskacja e-maili): zepsuty hash CSP blokuje skrypt motywu; kontrola SHA `curl` vs origin i konsola bez naruszeń CSP.
3. Zmiana domyślnego formatu EN (en-US → en-GB w 89 miejscach, 2 testy): widoczna dla użytkowników EN, stąd pytanie 5.
4. Stan modułowy prefs (wrappery `dtf`/`nf`): przeciek między testami (reset w `test/render.tsx`) i brak re-renderu poza komponentami z `useTranslation`; test „zmiana 12/24 h odświeża wykres Dziś”.
5. Granica originów apex ↔ `app.`: język z localStorage nie przechodzi, po linku z maila wraca wykryty z przeglądarki, dopóki konto nie niesie preferencji.
6. Natywne `<input type="date|time">` ignorują prefs aplikacji.
7. Ukraiński: czcionka Plus Jakarta Sans (self-host, podzbiory latin i latin-ext, `main.tsx`) może nie mieć pełnej cyrylicy (sprawdzić przed `/uk`); Nightscout nie ma `uk` w `LANGUAGE` (lista `NS_LANGUAGES` kopiuje upstream, bez `hu`), więc dla UA język samego Nightscouta to en lub ru. Nieznane ścieżki zwracają 200 (soft 404).
8. Eksport CSV (`reports|meds export.csv`) jest maszynowy (`,` i `.`), więc Excel w PL/DE/CZ otworzy go w jednej kolumnie: poza zakresem, osobna decyzja.
NIE ROBIĘ: SSR/SSG, JSON-LD (test „jeden inline-skrypt” trzeba by zawęzić do skryptów wykonywalnych), własnego formatera kolejności daty, stron `/en-gb` i `/en-us` (tylko miejsce w tabeli), trzeciej warstwy treści per rynek, ekranu ustawień admina, HbA1c w mmol/mol (plan-units), tłumaczeń CS/SK/UK poza szkieletem, tekstów prawnych per region (plan-region), języków karty ICE poza pl/en (właściciel ekranu).
RĘCZNIE NA PRODUKCJI (po `07-front.sh cutover`)
1. `curl -sI https://glucarehub.com/pl` daje 200 bez 301, a `curl -s … | grep -E 'html lang|canonical|hreflang'` pokazuje komplet; to samo dla `/en` i `/de`.
2. `/robots.txt` i `/sitemap.xml` to prawdziwe pliki (nie HTML SPA), sitemapa ma 3 adresy z wzajemnymi `xhtml:link`.
3. Strona z `curl` ma jeden inline-skrypt równy temu z origin; konsola przeglądarki bez naruszeń CSP; Rocket Loader i Email Address Obfuscation wyłączone.
4. `curl -sI https://app.glucarehub.com/` ma `X-Robots-Tag: noindex, nofollow`, apex go nie ma; staging (build niezaindeksowalny) ma `noindex` i `Disallow: /`.
5. Przeglądarka z językiem pl, de, fr: `/` ląduje na `/pl`, `/de`, `/en`; w zakładce Network brak 3xx; zmiana języka w menu zmienia adres, a po powrocie na `/` wybór jest zapamiętany.
6. Zalogowany: język z nagłówka po odświeżeniu ten sam; w Ustawieniach 12 h pokazuje AM/PM na osi wykresu Dziś, separator zamienia `6,8` i `6.8`, niedziela jako pierwszy dzień zmienia siatkę Dyżurów; e-mail i alarm przychodzą w wybranym języku (część planu odbiorców).
7. Search Console: dodać sitemapę, zbadać `/pl`, po kilku dniach raport hreflang; podgląd linku (LinkedIn, Facebook Debugger) pokazuje tytuł i opis w języku strony.

---

## [7/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 7/7: pytania do wlasciciela i kroki implementacji

Część 7/7 plan-i18n-site: pytania do właściciela (6, z rekomendacją) i kroki implementacji.
PYTANIA
1. Adresy: `/pl /en /de` (później `/cs /sk /uk`, a dla angielskiego `/en-gb /en-us /en-ca` dopiero przy starcie tych rynków); `/` pokazuje wersję angielską (canonical `/en`, `x-default`) i w przeglądarce przeskakuje na język odwiedzającego; w reklamach i na wizytówkach zawsze adres z prefiksem (`glucarehub.com/pl`). Zgoda? Rekomendacja: tak.
2. Bramka publikacji: do menu, hreflang i sitemapy wchodzi tylko język w 100% przetłumaczony. DE jest kompletny i idzie od razu; CS/SK/UK jako szkielet są ukryte do czasu tłumaczenia (Google odradza stron z przetłumaczonym samym szkieletem). Rekomendacja: tak.
3. Zakres „formatu daty”: „Format regionalny” (kraj: data, separator, zegar, tydzień) + trzy niezależne nadpisania (12/24 h, separator dziesiętny, pierwszy dzień tygodnia). Osobnego pola kolejności dat (dd.mm kontra mm/dd) nie budować: wymaga własnego formatera, a anglojęzycznych pokrywa wybór GB/US/CA. Rekomendacja: tak.
4. Miejsce zmiany: nowy ekran „Ustawienia konta” (`/dashboard/settings`) + przełącznik w nagłówku, który u zalogowanego zapisuje do konta (jeden język UI, maili i alarmów właściciela); „Pomoc” zostaje mailto. Rekomendacja: tak.
5. Domyślny region angielskiego bez regionu w przeglądarce: GB (zegar 24 h, „5 Oct”); `en-US` tylko, gdy przeglądarka tak mówi. Zmienia to dzisiejszy wygląd EN w 89 miejscach (dziś większość to US: „3:05 PM”, „Oct 5”) i 2 testy. Rekomendacja: tak, rynki startowe to UE.
6. Zakres SEO: indeksować tylko apex (`app.` i `api.` dostają `X-Robots-Tag: noindex`), potrzebny obraz OG 1200×630 bez tekstu, jeden dla wszystkich języków (w repo go nie ma); JSON-LD dopiero później. Rekomendacja: tak.
KROKI (osobne gałęzie z `origin/main`)
S1 rdzeń locale (czyste dodatki, bez zmian UI): `lib/locale/*`, tabela języków, wektory, reguła lint z wyjątkami per glob, spike re-renderu. Scalić pierwszy: odblokowuje plan-units (`formats.glucose`), S2 i S5.
S2 podłączenie panelu (po S1): `LocaleProvider`, `lib/format.ts` na `dtf`/`nf`, kodemod w account, dashboard, wizard, lib, 4 listy godzin, `SchoolPage`, testy. Omija pliki, które przepisuje plan-units (`model.ts` fmtValue i fmtDelta, `TeacherPage.tsx:30`, `AlertsPage.tsx:57`, `modesModel.ts:24`, `instanceSettings.ts:43`, `instanceErrors.ts:62`, `StepNightscout.tsx:62`, `TherapyPage.tsx:131`).
S3 strona publiczna (niezależna od S2): tabela, wtyczka, trasy, negocjacja, przełącznik, stopka, `07-front.sh`, dokumenty hostów, e2e. Potrzebuje 2 kluczy `meta_*` w trzech JSON-ach: wprowadzić przed konwersją katalogu przez plan-i18n-mechanism albo przez nich.
S4 słownik i rynek (po infrastrukturze komunikatów z planu mechanizmu): `markets.ts`, `glossary.ts`, wiązanie, podpięcie `Landing`, `firstStepsText`, `SourcesPage`, `gearText`; pod P1.
S5 ekran ustawień i API (po S1 i S2 oraz API z planu odbiorców; do tego czasu mock): `SettingsPage`, `LocaleFields`, wiersz nawigacji, port/mock/http, zapis z nagłówka.
S6 admin: `features/admin/**` (20 miejsc) po scaleniu P11, zdjęcie ostatnich wyjątków lintu.
Kolejność scalania: S1 → (S2 ∥ S3) → S4 → S5 → S6. Do uzgodnienia przy łączeniu planów: kształt `LocalePrefs` i `source` (recipients), wiązanie słownika i jedna reguła `no-restricted-syntax` (mechanism), `formats.glucose` i `defaultUnit` (units), rynek↔region i fakty o hostingu (region), wspólne wektory `qa/contract/locale-vectors.json` (recipients).

---

## [8/18] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-mechanism] Trzy punkty styku: slownik, formatery, strona publiczna

Wysłałem do `team-lead` cały raport fazy 1 w 7 częściach: stan, propozycja strony publicznej, kształt locale, rynek i słownik, pliki z testami, ryzyka oraz 6 pytań i kroki implementacji. Niczego w repo nie zmieniałem ani nie zapisywałem. Kod czytałem z `wt-deploy` (6dc6de3, czyli `origin/main` i staging), a sieć służyła tylko do dokumentacji: Google, Cloudflare, MDN, i18next, Nightscout.

Warto wiedzieć:
- **Brak nowych zależności.** Prerender stron publicznych robi wtyczka Vite, negocjacja języka działa po stronie klienta, a formatery opierają się na `Intl`.
- **Lokalny `main` jest przestarzały.** Wskazuje d9b8f61, a prawdą jest `origin/main`, więc gałęzie implementacyjne muszą startować stamtąd.
- **Dziś nie ma nic do hreflang ani nadpisań formatów.** Strona główna to jedna neutralna SPA bez canonical, hreflang, robots.txt i sitemapy, a `accounts.locale` nigdzie nie jest czytane. Nadpisań 12/24 h, separatora i pierwszego dnia tygodnia nie ma.
- **Błąd w `07-front.sh`.** Wyklucza po nazwie każdy `index.html` i wysyła tylko główny, więc strony `/pl/index.html` nie dojechałyby na QNAP. Trzeba to poprawić razem z funkcją.
- **Migracje.** Ostatnia na `origin/main` to `036_onboarding.sql`, a `034` to pusta luka. Żadna gałąź nie ma 037+. Moje kroki nie zmieniają bazy; migracja preferencji konta i odbiorców należy do planu odbiorców (najbliższy wolny numer 037).

Dwóm pozostałym agentom planującym wysłałem krótkie propozycje kształtu preferencji i wiązania słownika, żeby plany się zgadzały. Do `plan-i18n-recipients` poszedł kształt `LocalePrefs`, do `plan-i18n-mechanism` wiązanie słownika, gotowe stringi w komunikatach i klucze meta strony. Odpowiedzi nie dostałem.

Najważniejsze pliki referencyjne (tylko do odczytu):
- `app/index.html`
- `app/src/router.tsx`
- `app/src/i18n/index.ts`
- `app/src/config.ts`
- `app/src/lib/format.ts`
- `backend/deploy/staging/nginx.conf`
- `backend/deploy/release/07-front.sh`
- `backend/test/integration/nginx-security-headers.test.ts`

---

## [9/18] 2026-10-05T08:40:06.252Z | plan-i18n-site 8/8: aktualizacja po kontrakcie kraju i uzgodnieniu z recipients

Część 8/8 plan-i18n-site: aktualizacja po kontrakcie kraju konta (od Ciebie) i uzgodnieniu z plan-i18n-recipients. Zmiany względem części 2 do 7:
1. Rynek = kraj konta, klucze ISO wielkimi literami (GB, nie UK). Poprawka błędu w części 4: `MarketId` to `PL CZ SK UA DE GB FR ES NL US CA` (nie `cs`, `ua`, `gb`). Źródło rynku: `me.country` (nullable, NULL = profil domyślny „UE”); w kreatorze kraj wybrany w kroku 1 (plan region-product; podpowiedź z `GET /v1/country/hint` zostaje po ich stronie); na stronie publicznej rynek adresu językowego z `siteLocales`; nigdy z IP (IP to tylko podpowiedź do formularza kraju). Jeden hook `useMarket()`: `me.country` → kraj z kreatora → rynek adresu → null. Własnego pola kraju nie projektuję. Stała `COUNTRY_PROFILES` pod kluczami ISO w `markets.ts`: język domyślny, region formatów, adres językowy, `defaultUnit` (wypełnia plan-units); kraj bez profilu (np. AT, CH) dostaje profil domyślny. Klucz słownika to ISO kraju; backend dla odbiorców (nie mają kraju) użyje regionu ich locale: te same klucze, więc spójnie.
2. Kontrakt locale z recipients (propozycja, scalasz Ty): `LocalePrefs` bez `dateOrder`, `Me.locale` zostaje tagiem (`pl-PL`), nowe `Me.localePrefs?` = LocalePrefs + `source`, ten sam obiekt jako `localePrefs` (null = dziedziczy) na odbiorcy i w DTO linków `/s /v /i`; odbiorca ma też `timeZone` (null = strefa osoby). Migracja 041, nie 037 jak pisałem w części 5. Trasa: recipients rekomenduje `GET/PUT /v1/me/locale` (ciało z opcjonalnym `timeZone` konta), Ty rozstrzygasz; front chowa to za portem, więc nazwa trasy to detal adaptera.
3. Rejestracja i waitlist: front wysyła znormalizowany tag (region tylko z przeglądarki i tylko ważny dla języka, inaczej goły język, żeby backend dopełnił go krajem) + `country`; backend odrzuca 422 region spoza listy języka, więc surowego `navigator.language` (np. `en-PL` z macOS) nie wysyłam. Tabela język→regiony (pierwszy = domyślny: en GB/US/CA, de DE/AT/CH, fr FR/CA/BE/CH, es ES/US, nl NL/BE, pl PL, cs CZ, sk SK, uk UA) trafia do `qa/contract/locale-vectors.json` jako źródło prawdy, a nowa `app/src/i18n/languages.ts` (zastępuje `config.langs`) ma test zgodności z tym plikiem.
4. Strażnik zmiany języka (409 `recipients_follow_account`): przełącznik w nagłówku i Ustawienia zapisują `PUT`; przy 409 front pokazuje raz okno „N osób dostaje alarmy w Twoim języku: zostawić ich dotychczasowy (`followers:'keep'`) czy zmienić też (`'follow'`)?” z przyciskiem Anuluj, który cofa też język interfejsu; bez odbiorców okna nie ma. To zastępuje „header = zwykły zapis” z części 3 (przypadkowe kliknięcie nie zmieni już babci języka alarmów). Pierwszeństwo źródeł: adres → konto `source:'user'` → localStorage → przeglądarka → konto `source:'default'` → en.
5. Strony tokenowe `/s /v /i`: język z DTO (null = język konta), formaty z przeglądarki widza, nie z odbiorcy (poprawka części 3). Po zmianie `school.ts:50` na `null` front tłumaczy zapas imienia dziecka w `TeacherPage.tsx:49` (nowy klucz w katalogu; do planu mechanizmu).
6. Parytet z backendem (`formatTime/formatDate/formatNumber/formatGlucose`): nazwy lustrzane (`time`, `date`, `number`, `glucose`). Poprawka części 3: `glucose(mgdl, unit, {decimal})` bierze mg/dL i jednostkę OSOBY; siatka wyświetlania z modułu units (mg/dL całkowite, mmol jedno miejsce, połówka od zera), potem `Intl` ze stałą liczbą miejsc, bez grupowania. Godzina składana z części w strefie, nie z surowego Intl: 24 h `HH:mm`, 12 h `h:mm AM/PM`, więc wektory są dokładne mimo różnic silników i wersji ICU.
7. Edytor odbiorcy i Ustawienia: wiersz odbiorcy w `AlertsPage.tsx` (`Channels`, :236-306) dostaje rozwijane „Język i formaty” (`LocaleFields`, strefa odbiorcy z `timezoneOptions()`); `updateAlertRecipient` (`ports.ts:317`) przyjmie `localePrefs` i `timeZone`, a `createTelegramLink` (`ports.ts:316`) język nowej osoby. Karta Ustawień dostaje też strefę konta. Języki powiadomień z `languages[{lang, complete}]` (poprosiłem recipients o to także w `GET /v1/me`; niepełny język = „maile i alarmy po angielsku”).
Kroki: S1 dostaje `languages.ts` i wektory; S4 zależy od `Me.country` z planu regionów (do tego czasu rynek z adresu, inaczej null); S5 dostaje okno 409, edytor odbiorcy i strefę konta.

---

## [10/18] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Potwierdzenie kontraktu locale, trzy prosby

[result truncated — this drain's results exceeded 16000 characters; ask the agent for it via SendMessage]

---

## [11/18] 2026-10-05T08:54:25.383Z | plan-i18n-site 9/9: korekta do 8/8 po odpowiedzi recipients

Część 9/9 plan-i18n-site: korekta do części 8/8 po odpowiedzi plan-i18n-recipients (z ich strony kontrakt locale jest zamknięty, scalasz Ty).
1. `languages[{lang, regions, complete}]` przychodzi w zasobie locale (GET i PUT `/v1/me/locale`) i w `GET /v1/me/alerts`, nie w `GET /v1/me` (Me zostaje szczupłe), więc karta Ustawień czyta zasób locale. `regions[0]` = region domyślny, `complete` = katalog backendu (alarmy, Telegram, e-maile); kompletność interfejsu zostaje po mojej stronie (status języka w `languages.ts`).
2. Publiczne widoki `/s /v /i` zwracają `localePrefs.language` rozstrzygnięty (język linku, a gdy brak, język konta; nigdy null), formaty widza biorę z jego przeglądarki; po stronie właściciela `localePrefs` może być null (= język konta). To poprawia część 8/8 pkt 5. ICE: `IceLang = 'pl'|'en'` (`api/types.ts:2135`) zastępuje `LangCode`, domyślnie język konta zamiast `'pl'` (`IcePublicPage.tsx:35`); `icePubText` (`iceText.ts:294`) zna dziś tylko pl i en, choć sekcja `de.pub` istnieje (:213), więc wystarczy wybór po `LangCode` z fallbackiem na en.
3. Rynek właściciela w UI = `me.country ?? region z localePrefs`: tak samo liczy backend dla e-maili właściciela (dla odbiorców alarmów region ich locale), więc ten sam termin (A1C kontra HbA1c) nie rozjedzie się między ekranem a e-mailem. To zawęża „NULL = brak opinii” z Twojego kontraktu: dla NULL działa region formatów, a nie sam profil domyślny. Propozycja do Twojej decyzji (gdyby plan regionów chciał inaczej, zmienia się jedna linia w `useMarket()` i jedna w resolverze backendu). Kraj podaje wywołujący, resolver kraju nie czyta.
4. Dokładna reguła godziny do wektorów (poprawia część 8/8 pkt 6): 24 h `HH:mm`; 12 h `h:mm` + zwykła spacja U+0020 + lokalny znacznik pory dnia z `formatToParts` (nie literalne AM/PM); dwukropek zawsze. Test backendu porówna `LANGUAGE_REGIONS` (`i18n/locale.ts`) z `qa/contract/locale-vectors.json`, mój test porówna z tym plikiem `languages.ts`; wektory dostaną ujemne delty glikemii zaokrąglane od zera, także z nadpisanym `decimal`.

---

## [12/18] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

[result truncated — this drain's results exceeded 16000 characters; ask the agent for it via SendMessage]

---

## [13/18] 2026-10-05T08:54:25.383Z | plan-i18n-site 10/10: korekta po uzgodnieniu z plan-i18n-mechanism

Część 10/10 plan-i18n-site: korekta części 2 do 7 po uzgodnieniu z plan-i18n-mechanism (wybrali ICU przez `i18next-icu`; scalasz Ty).
1. Wiązanie słownika (poprawia część 4): zagnieżdżanie `$t(glossary:…)` odpada, bo przy ICU i18next pomija własną interpolację i zagnieżdżanie (do potwierdzenia w ich spike S0). Terminy idą jako płaskie argumenty `{term_a1c}` wstrzykiwane przez `useT()` (front) i `msg()` (backend) z `resolveTerms(market, language)`. Słownik to czyste dane JSON bez logiki, `app/src/i18n/glossary.json`, plus `glossary.ts` z typami i resolverem; backend ma własną kopię w `backend/src/i18n/` (obraz buduje się z kontekstu `backend/`) i test zgodności czytający plik z `app/`. Zdania zależne od rynku w całości przez ICU `select` na wstrzykiwanym `{market}` (ISO lub `default`), zamiast kontekstu i18next. Interfejs, który dałem im od razu: `resolveTerms(market | null, language)` i `useMarket()` (do mojego S4 zwraca null).
2. Jedna lista języków: `app/src/i18n/languages.ts` (kody, status `enabled`, tabela język→regiony) jest źródłem; `siteLocales` zostaje TABLICĄ tras z polem `language: LangCode` (nie `Record` po języku, bo angielski dostanie kilka tras), z testami: język trasy istnieje, trasa `live` wymaga języka `enabled`, każdy `enabled` język ma trasę. Luki DE (426 zdań w modułach `*Text`, wg nich) dotyczą panelu; strona publiczna używa tylko `t()` z kompletnego JSON, więc `/de` zostaje `live`; bramka publikacji języka = obszar `site` kompletny bez fallbacku EN.
3. Katalog komunikatów: `readMessages(lang, { fallback })` dostarczają oni (`app/src/i18n/readMessages.ts`, pierwszy mały PR); mój S3 (wtyczka stron) zależy od niego, do tego czasu `meta_title` i `meta_description` w `locales/*.json`, potem `messages/site/*.json` z kluczami `@meta_*`. Wtyczka renderuje do `<noscript>` tylko komunikaty z prostymi argumentami zwykłą podmianą (test oblewa, gdy zostanie składnia ICU), więc bez nowej zależności w buildzie.
4. Lint (poprawia część 3): zamiast `no-restricted-syntax` robię lokalną regułę `no-raw-intl` w `app/eslint-rules/`, czytającą wspólną listę `legacyAreas.js` (mapa reguła → globy; wyjątki per obszar, nie per plik; ich test oblewa glob bez naruszeń, `npm run i18n:debt` pokazuje postęp). Wchodzi w moim S2 razem z kodemodem, z listą startową tylko `features/admin/**` (po S2 reszta jest już na `dtf`/`nf`), do zdjęcia w S6 po P11; to też usuwa problem zlewania dwóch reguł o tej samej nazwie.
Kolejność zależności po zmianie: ich S0/S1 (`readMessages`, lint z `legacyAreas.js`) przed moimi S2 (reguła) i S3 (wtyczka); S1 rdzeń locale i S4 słownik zostają niezależne.

---

## [14/18] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-mechanism] Przyjmuje 4 roznice: ICU argumenty, readMessages, lista jezykow, lint

Wysłałem do `team-lead` część 10/10 raportu, korektę po uzgodnieniu z `plan-i18n-mechanism`. Niczego w repo nie zmieniałem. Zmiany poniżej scalasz Ty razem z planami pozostałych agentów.

- **Słownik terminów:** zagnieżdżanie `$t(glossary:…)` odpada, bo mechanizm wybrał ICU przez `i18next-icu`. Terminy idą jako płaskie argumenty `{term_a1c}`, wstrzykiwane przez `useT()` (front) i `msg()` (backend) z `resolveTerms(market, language)`. Słownik to czyste dane JSON w `app/src/i18n/glossary.json`; backend ma własną kopię i test zgodności. Zdania zależne od rynku w całości robimy przez ICU `select` na argumencie `{market}`, a nie przez kontekst i18next. To poprawia część 4.
- **Lista języków:** `app/src/i18n/languages.ts` jest jedynym źródłem kodów, statusów i tabeli język→regiony. `siteLocales` zostaje tablicą tras z polem `language: LangCode`, a nie `Record` po języku, bo angielski dostanie kilka tras. `/de` zostaje `live`: luki DE (426 zdań w modułach `*Text`, według mechanizmu) dotyczą panelu, a strona publiczna korzysta z kompletnego JSON.
- **Katalog komunikatów:** `readMessages(lang, { fallback })` dostarczają oni jako pierwszy mały PR. Moja wtyczka stron zależy od niego. Do tego czasu `meta_title` i `meta_description` trafiają do `locales/*.json`. Do `<noscript>` renderuję tylko komunikaty z prostymi argumentami zwykłą podmianą, więc bez nowej zależności w buildzie.
- **Lint:** zamiast `no-restricted-syntax` robię lokalną regułę `no-raw-intl` w `app/eslint-rules/`, czytającą wspólną listę wyjątków `legacyAreas.js`. Wchodzi w moim S2 razem z kodemodem, z listą startową tylko `features/admin/**`; zdejmuję ją w S6 po P11. To poprawia część 3 i rozwiązuje problem zlewania dwóch reguł o tej samej nazwie.
- **Kolejność zależności:** ich S0/S1 (`readMessages` i lint z `legacyAreas.js`) idą przed moim S2 (reguła) i S3 (wtyczka). Mój rdzeń locale (S1) i słownik (S4) zostają niezależne.

Do `plan-i18n-mechanism` poszła odpowiedź z tymi samymi doprecyzowaniami. Prosiłem w niej o `readMessages.ts` w pierwszym małym PR, o tryb `{ fallback: false }` i o wczesne opublikowanie kształtu `legacyAreas.js`.

---

## [15/18] 2026-10-05T08:54:25.383Z | plan-i18n-site 11/11: zbiorcza lista krokow po uzgodnieniach (zastepuje czesc 7)

Część 11/11 plan-i18n-site: zbiorcza lista kroków po uzgodnieniach z plan-i18n-mechanism i plan-i18n-recipients. Zastępuje kroki z części 7 i korekty z 8 do 10; reszta planu bez zmian. Wszystkie gałęzie z `origin/main`.
WARUNEK WSTĘPNY (mechanizm): S1a (mały PR bez zmiany zachowania: `app/src/i18n/languages.ts`, `readMessages.ts` z `{ fallback: true|false }`, szkielet `app/eslint-rules/` z `legacyAreas.js` w kształcie `LEGACY_AREAS = { '<reguła bez prefiksu i18n/>': [globy względem app/, tylko tymczasowe] }`). S1b (silnik ICU, `useT`, reguły, hook, CI) musi być przed moim S4, bo `{term_*}` i `select` na `{market}` to składnia ICU.
MOJE KROKI
S1 rdzeń locale (po S1a, bez zmian UI i bez reguły lint): `app/src/lib/locale/{prefs,formats,legacy,market}.ts` + testy; pole `regions` w `languages.ts` (`defaultRegion = regions[0]`) i test zgodności z `qa/contract/locale-vectors.json` (plik tworzy plan odbiorców, do tego czasu `it.skipIf(!existsSync)`); stuby `resolveTerms` (zwraca `{}`) w `i18n/glossary.ts` i `useMarket` (null) w `lib/locale/market.ts`, których potrzebuje ich `useT()` od S1b; spike re-renderu po zmianie prefs. Scalić przed ich S1b.
S2 podłączenie panelu (po S1): `LocaleProvider` w `main.tsx`, `lib/format.ts` na `dtf`/`nf`, kodemod w account, dashboard, wizard, lib, system, 4 listy godzin, `SchoolPage`; w tym samym PR reguła `no-raw-intl` (`app/eslint-rules/no-raw-intl.js` + test, wpis w `index.js`, `LEGACY_AREAS['no-raw-intl'] = ['src/features/admin/**']`; stałe wyłączenia `src/lib/locale/**`, testy, mocki w `eslint.config.js`). Omija pliki przepisywane przez plan-units.
S3 strona publiczna (po S1a, równolegle z S1 i S2): `siteLocales` (tablica tras z `language: LangCode`), wtyczka `siteShells()` na `readMessages`, trasy, negocjacja, przełącznik, stopka, `07-front.sh`, dokumenty hostów, e2e. Klucze `site.meta.title|description` z metadanymi `@` w `messages/site/{en,pl,de}.json` (do S1a: `meta_title|meta_description` w `locales/*.json`).
S4 słownik i rynek (po moim S1 i ich S1b): `glossary.json` (+ `markets.ts` z kluczami ISO i `COUNTRY_PROFILES`), prawdziwy `resolveTerms` i `useMarket` (`me.country ?? region z localePrefs`), podpięcie `Landing`, `firstStepsText`, `SourcesPage`, `gearText`. Kopię backendową `backend/src/i18n/glossary.json` z testem zgodności robi krok backendowy (mechanizm/odbiorcy) po moim S4. Komunikaty z `{market, select, …}` oszczędnie, z kompletem gałęzi w PL i DE (`checkCatalogs` inaczej zgłosi błąd).
S5 ekran Ustawień i API (po S1 i S2, API odbiorców najpierw w `MockApi`): `SettingsPage`, `LocaleFields`, wiersz nawigacji, `ports/types/http/mock` (`Me.localePrefs?`, zasób locale z `languages[{lang, regions, complete}]`), przełącznik w nagłówku z oknem 409, edytor odbiorcy w `AlertsPage` (język, formaty, strefa) i język przy linku do Telegrama, rejestracja i waitlist z tagiem + `country`, `TeacherPage.tsx:49` (zapas imienia po zmianie `school.ts:50`), ICE na `LangCode`; teksty w `messages/settings/*.json`.
S6 admin (po scaleniu P11): `features/admin/**` (20 miejsc), zdjęcie ostatniego globu z `LEGACY_AREAS['no-raw-intl']`.
KOLEJNOŚĆ: S1a → (S1 ∥ S3) → S2 → ich S1b → S4 → S5 → S6.
Pytanie 2 do właściciela w poprawionym brzmieniu: strona i kreator po niemiecku są kompletne, ale w panelu wg planu mechanizmu brakuje tłumaczenia ok. 426 zdań w modułach `*Text` (luki maleją z konwersją). Publikować `/de` mimo to? Rekomendacja: tak, bo bramką publikacji jest obszar `site`, a luki dotyczą panelu. Do Twojej decyzji pozostają: nazwa trasy (`GET/PUT /v1/me/locale` kontra `PATCH /v1/me`) i reguła rynku `me.country ?? region z localePrefs` (część 9 pkt 3).

---

## [16/18] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-mechanism] Potwierdzenie S1a/S1b i podzialu odpowiedzialnosci za stuby

Wysłałem do `team-lead` część 11/11, czyli zbiorczą listę kroków po uzgodnieniach z `plan-i18n-mechanism` i `plan-i18n-recipients`. Zastępuje kroki z części 7 i korekty z 8–10. Do `plan-i18n-mechanism` poszło też potwierdzenie podziału S1a/S1b.

Co ustaliłem z mechanizmem:
- **Kolejność:** S1a mechanizmu, potem mój S1, potem S1b mechanizmu, potem mój S4.
- **Pole `regions` w `languages.ts`:** dopisuję je w moim S1 i dodaję test zgodności z plikiem wektorów.
- **Stuby `resolveTerms` i `useMarket`:** dostarcza mój S1, bo ich `useT()` potrzebuje ich od S1b.
- **Reguła `no-raw-intl`:** wchodzi w moim S2 razem z kodemodem, z listą startową tylko `features/admin/**`.

Po przeczytaniu `scratchpad/plans/STATUS.md` zostają dwie sprawy:
- **Plany skończone:** plany planistów są komplet i czekają na „ok” właściciela, więc niczego więcej nie wysyłam, chyba że ktoś o to poprosi.
- **Ścieżka wektorów:** w planie zbiorczym lidera wspólne wektory są w `qa/contract/vectors/{locale,units}.json`. Moje wiadomości podają starszą ścieżkę `qa/contract/locale-vectors.json`, a obowiązuje wersja lidera.

Pliku `wt-plans/backend/docs/plans/README.md` nie czytałem. Stan repo i plików nie zmieniałem.

---

## [17/18] 2026-10-05T08:58:10.191Z | plan-i18n-site 12/12: drobna korekta do 11/11 (regions w S1a, sciezka wektorow)

Część 12/12 plan-i18n-site: drobna korekta do części 11/11 po odpowiedzi plan-i18n-mechanism (ma pierwszeństwo przed 11/11 w pliku planu).
1. Pole `regions` w `app/src/i18n/languages.ts` wpisuje już ich S1a (lista, pierwszy = domyślny, `defaultRegion` to `regions[0]`), żeby dwa PR-y nie edytowały jednego pliku. Mój S1 dopisuje tylko test zgodności z wektorami, a stuby `resolveTerms` (`{}`) i `useMarket` (null) zostają w moim S1, przed ich S1b.
2. Obowiązujący zasiew tabeli język→regiony (z planu odbiorców): en GB/US/CA, pl PL, de DE, cs CZ, sk SK, uk UA, es ES, fr FR/CA, nl NL. Jest zgodny z listą rynków właściciela, więc moja szersza lista z części 3 i 8 (AT, CH, BE, es-US) jest zbędna; rozszerzenie to dopisanie do jednego pliku wektorów i do `languages.ts`.
3. Ścieżka wspólnych wektorów według Twojego rozstrzygnięcia (`zbiorczy-i18n.md` §4.4): `qa/contract/vectors/locale.json` (jednostki `vectors/units.json`), nie `qa/contract/locale-vectors.json` jak w moich wcześniejszych częściach. Plik tworzy plan odbiorców; test frontu ma `skipIf(!existsSync(…))` do czasu jego scalenia.

---

## [18/18] 2026-10-05T08:58:10.191Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem do `team-lead` część 12/12, drobną korektę do 11/11 po ostatniej odpowiedzi `plan-i18n-mechanism`. Mój plan jest kompletny (części 1–12), niczego w repo nie zmieniałem ani nie zapisywałem i niczego więcej nie wysyłam, dopóki ktoś o to nie poprosi.

Korekta dotyczy trzech rzeczy:
- **Pole `regions` w `languages.ts`:** wpisuje je już S1a mechanizmu (pierwszy region z listy jest domyślny). Mój S1 dodaje tylko test zgodności z wektorami oraz stuby `resolveTerms` i `useMarket`.
- **Tabela język→regiony:** obowiązuje zasiew z planu odbiorców: en GB/US/CA, pl PL, de DE, cs CZ, sk SK, uk UA, es ES, fr FR/CA, nl NL. Pasuje do listy rynków właściciela, więc moja szersza lista z części 3 i 8 (AT, CH, BE, es-US) jest zbędna.
- **Ścieżka wspólnych wektorów:** `qa/contract/vectors/locale.json` (jednostki: `vectors/units.json`), zgodnie z Twoim rozstrzygnięciem w `zbiorczy-i18n.md`. Test frontu ma `skipIf(!existsSync(…))` do czasu, aż plan odbiorców scali ten plik.

Powiadomienie o zmianie pliku pamięci `projekt-wydanie-2026-10-05.md` nie wymagało żadnej akcji z mojej strony.

---

