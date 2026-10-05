# plan-i18n-mechanism: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 10

---

## [1/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 1/9: audyt frontu

Plan i18n (mechanizm, lint, admin EN, tłumacz) – część 1/9: audyt frontu. Źródło: wt-deploy 6dc6de3, tylko odczyt; nic nie zapisano ani nie zmieniono. Raport ma 9 części, bo zakres obejmuje audyt, projekt, pliki i podział prac; każda część jest samodzielna.
1. Metodologia: skrypt Node przez stdin (bez zapisu) z własnym tokenizerem TSX, bo w drzewie nie ma node_modules (brak AST z TypeScripta). Liczy: tekst JSX z literą; atrybuty tekstowe (aria-label, title, placeholder, alt, label, description…); literały, szablony i ternary w `{}` (dzieci i atrybuty); argumenty `toast/announce/alert/confirm`; właściwości `label/title/text/message/…`; `document.title`.
2. Wyjątki: jednostki (mg/dL, g, h), skróty (AAPS, GMI, CPU), nazwy własne (Telegram, BLIK), kod i CSS, klucze i18n trzymane jako dane, `className/data-testid/id/role/href`, testy, `api/mock`, katalogi tekstów. Kontrola „czy coś umknęło”: każdy literał o co najmniej 2 słowach poza katalogami (258: admin 175 z 3 plików, panel 31, kreator 30, lib/api 18) i krótkie z wielkiej litery (214), przejrzane ręcznie.
3. Skala: 213 plików produkcyjnych, ≈43 tys. linii (panel 74 pliki/18 tys., admin 22/6 tys., kreator i płatności 24/3,5 tys., strona 9, wspólne 29, mock 17/7 tys.); 91 plików testów (63 używają `setupI18n`, 39 przełącza język).
4. Na sztywno w JSX, atrybutach i toastach: 0 zdań. Z 90 trafień surowych odpada 19 kluczy jako dane, 3 CSS/kod i 49 tokenów technicznych; zostaje 19 kandydatów + 1 `document.title`. Realnie: panel klienta 3 (wszystkie techniczne: `adb install -r`, nazwa APK, „ICE ·”), strona główna 1 (dane przykładowe w hero), kreator i płatności 3 (PromoField, placeholder e-mail), wspólne 1 (`PageShell.tsx:7`, fallback tytułu „– Nightscout hosting”), lib/api 2 (komunikaty dla dewelopera), admin 10 (wszystkie w lokalnych obiektach językowych, nie w JSX). Sam lint JSX byłby więc zielony niemal od razu; problem to cztery mechanizmy naraz. Poza liczbami: `index.html` i `manifest.webmanifest` mają statyczny angielski tytuł i opis (do planu strony).
5. Mechanizm 1, react-i18next: `src/i18n/index.ts` + płaskie `locales/{en,pl,de}.json`: 1262 klucze × 3 języki (78/82/87 kB), `{{x}}`, ≈1050 wywołań `t()` + 65 `tl()` w 66 plikach (panel 282, kreator 259, admin 223, strona 124, wspólne 86, auth 25); 95 plików importuje `react-i18next`; 2 komunikaty używają `<Trans>`.
6. Klucze: 872 użyte literalnie, 266 przez szablony `prefix_${x}`, ≈124 kandydatów na martwe; 187 różnych prefiksów (brak struktury). Plural = 7 rodzin × 4 sufiksy (EN trzyma kopie few/many), automatycznie używa ich tylko `days_count`, reszta wybiera sufiks ręcznie. `defaultVariables`: brand w 3 komunikatach, subMax w 4. Język: `detectLang` = `localStorage gh-lang` > `?lang=` > 2 znaki `navigator.language` > EN.

---

## [2/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 2/9: mechanizmy 2-4, rozjazdy

Plan i18n (mechanizm) – część 2/9: audyt – mechanizmy 2–4, rozjazdy, zaszyte założenia.
1. Mechanizm 2: 20 modułów `*Text.ts` (panel 18, admin 2): obiekty `pl` (typ-źródło `typeof pl`) / `en` / `de`, `ALL: Record<string,…>`, akcesor `xText(lang)`, `{x}` wypełniane przez `fill()` (`live/text.ts:589`; 386 wywołań w 43 plikach), 46 plików-konsumentów (78 importów). 2388 liści na język (≈10,8 tys. słów PL, ≈70 kB/język), ale wszystkie 3 języki siedzą w chunkach stron (213 kB razem), nie ładują się leniwie jak JSON. Dane czyste (bez funkcji), ≈25 obiektów plural; `tl()` to tylko cast `t` dla kluczy dynamicznych (`lib/i18nHelpers.ts:7`).
2. Mechanizm 3: lokalne obiekty językowe w 8 plikach, ≈350 napisów: `admin/console/PlanEditor.tsx` (pl/en/de, ≈170), `Backups.tsx`, `Builds.tsx`, `payments/PromoField.tsx` (tylko PL/EN, DE widzi EN), `entitlements/screenCatalog.ts`, `TodayChart.tsx`, `ReportsPage.tsx:187`, `plans/offer.ts` (`FEATURE_LABEL_DE`); plus ≈14 rozgałęzień `startsWith('pl')`/`=== 'pl'`.
3. Mechanizm 4, backend: `infra/mail-templates.ts` (21 szablonów, 66 par `t(l,pl,en)`), `services/alerts.ts` (29 par `T(loc,…)`, 12 ternarek `pl ?`, etykiety reguł, powitania bota, przyciski), `shifts.ts` (8+): ≈136 par PL/EN, razem ≈150–200 komunikatów na język. Tylko PL/EN, więc użytkownik DE dostaje angielski (wyjątek `ns-sync.ts`: pl/en/de); ręczne „za ${n} dni” daje złą odmianę dla 1 dnia. Błędy API są dobre: 242 `ProblemError` (≈115 kodów) z angielskim `detail` dla dewelopera, front tłumaczy po `code` (116 kluczy `problem_*`); luka: 23 kody bez `problem_*` (część mapują lokalnie PromoField i SourcesPage, reszta ⇒ `problem_unknown`). Ten wzorzec zostaje.
4. Rozjazdy: DE w JSON pełny (29 zdań = EN), ale w `*Text` 426 zdań DE to angielski przez spread `...en` (sources 87, share 67, school 50, alerts 40, shifts 39, gear 36, konsola admina 79), czyli „szkielet z fallbackiem EN” już istnieje, tylko niejawnie. 4 moduły (aaps, therapy, console, backupReadiness) spadają do PL, reszta do EN, więc nowy język (CS) pokazałby polski. Rejestr DE: JSON 274×„Sie” vs 12×„du”, moduły 45 vs 32. Plural w 5 miejscach (sufiksy; `plural()` w MealsPage, GearPage, `admin/console/shared.tsx`; `pluralCat` w `limits/model.ts`). Podgląd maili `emails/EmailsPage.tsx` ma własne teksty `m1_*…m4_*`, niezależne od `mail-templates.ts`. Mock: 335 zdań (82 dla dewelopera, 17 polskich seedów); `prototype/` ma własne i18n (poza zakresem).
5. „Jeden język/format” (dla planów odbiorców i strony): `LangCode='en'|'pl'|'de'` (`config.ts:13`), zod `['en','pl','de']` (`api/schemas.ts:7,33`, `openapi.yaml:3035,3044`), `ICE_LANGS=['pl','en']`, DB `features.label_pl/label_en` (migr. 018, 030) + `labelPl/labelEn` w API; `accounts.locale` zapisuje się tylko przy rejestracji (`auth.ts:117`), brak API zmiany, UI nie czyta `me.locale`; 97 z 112 konstruktorów `Intl` bierze surowy kod języka (en ⇒ en-US), a `lib/format.ts` używa `localeOf` (en ⇒ en-GB); `hourCycle:'h23'` ×10; `.replace('.', ',')` w `MealsPage.tsx:36`; backend: `'pl-PL'` ×5, stała `/18`, `Europe/Warsaw` w ≈15 miejscach (+5 w froncie), `CURRENCIES=['EUR','PLN','USD']`, stałe `locale:'pl'` w `backup/host-alert.ts:85`, domyślne 'pl' w `alerts.ts:947` i `shifts.ts:331` przy DB default 'en'; czcionka Plus Jakarta bez cyrylicy (UK ⇒ font systemowy).
6. Już zrobione i zostaje: leniwe ładowanie per język, `<html lang>`, plural CLDR, `problem_*` z testem kompletności, `locales.test.ts`, `brandCopy.test.ts`, `app/scripts/audit.mjs` (trasy × pl/en/de × motyw × szerokość), `accounts.locale` w mailach i alarmach.

---

## [3/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 3/9: silnik, klucze, ICU

Plan i18n (mechanizm) – część 3/9: projekt – silnik, klucze, format ICU.
D1 Silnik: zostaje i18next + react-i18next (95 plików i 63 testy bez zmian), ICU dochodzi przez `i18next-icu` (polecana w dokumentacji i18next, jej README zna i18next ≥26.2) + `intl-messageformat@^11` (peer wtyczki <12). Nowe zależności: front `i18next-icu`, `intl-messageformat`; backend tylko `intl-messageformat`. Po co: plural wielozmiennowy, `select` (rodzaj w PL/CS/UK), tagi i jeden format po obu stronach. Koszt 10–25 kB gz (bundlephobia niejednoznaczne), do zmierzenia w buildzie; budżet ≤ +15 kB gz w vendorze.
D1 odrzucone: własna cienka warstwa (−2 zależności, ale zmiana importów w 95 plikach koliduje z równoległymi gałęziami; to plan B, gdyby spike S0 padł); Lingui (makra, przepisanie wszystkiego); zostanie przy sufiksach i18next (brak `select` i wielu plural, backend bez wspólnego formatu); react-intl (cięższy, inny provider).
D2 Klucze: EN jest źródłem. Nowe klucze `obszar.ekran.element[.wariant]`, lowerCamel, płaski JSON z kropkami (`keySeparator:false`), np. `account.alerts.rule.low.title`. Obszary: common, problem, auth, site, wizard, account, admin oraz `legacy` = obecne `locales/*.json` zostają na miejscu (P11 nie ma konfliktów). 1262 starych kluczy nie przemianowuję hurtem (lista legacy tylko maleje). Pliki: `src/i18n/messages/<obszar>/<lang>.json`, jeden na obszar i język, klucze sortuje `i18n:fix`.
D3 Format ICU w EN, np. `{count, plural, one {# day left} other {# days left}}`; PL musi mieć one/few/many/other („Został # dzień / Zostały # dni / Zostało # dni / Zostało # dnia”). Sprawdziłem `Intl.PluralRules`: CS/SK mają `many` tylko dla ułamków (5 ⇒ other), UK `one` obejmuje 21/31/101, PL 0 ⇒ many; sprawdzarka wymaga kompletu kategorii per język, bo „4 formy” w PL/CS/UK znaczą co innego. Daty, godziny i liczby z preferencją (glikemia, waluta) wchodzą do komunikatu jako gotowe stringi z `useFormat()` (plan strony), nie jako `{x, date}`/`{x, number}` (te nie znają 12/24 h ani separatora). `#` tylko dla liczności. Tagi `<b>…</b>`, `<link>…</link>` zamiast `<Trans>`.

---

## [4/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 4/9: adapter, fallback, API

Plan i18n (mechanizm) – część 4/9: projekt – adapter legacy, fallback i języki, API.
D4 Adapter legacy: wtyczka Vite `src/i18n/vitePlugin.ts` (virtual module, ≈100 linii, bez zależności; wzorzec jak `lib/buildGuard.ts`) scala `locales/*.json` i `messages/*`, zamienia `{{x}}`→`{x}`, scala `days_count_*` w ICU plural (wtyczka ICU nie szuka sufiksów; ręcznie wybierane `lim_*` zostają; do potwierdzenia w S0), wstawia brand/subMax jako stałe buildu, waliduje ICU, wycina metadane. Dzięki temu nowy klucz z gałęzi P11 w starym stylu nadal działa, a w 95 plikach nic się nie zmienia.
D5 Fallback i języki: wypełniany przy buildzie (brak tłumaczenia ⇒ tekst EN w chunku danego języka: 1 request, EN nie pobiera się osobno); szkielet = brak kluczy, nie kopie EN. Rejestr `src/i18n/languages.ts`: kod, endonim, status (source/full/partial/skeleton/planned), `enabled`, wymagane obszary; zastępuje `config.langs/ACTIVE_LANGS/LangCode`. Język wchodzi do menu dopiero, gdy klucze z tagiem `safety`/`legal` (alarmy, zastrzeżenia, zgody) są w 100% przetłumaczone. Jeden fallback (EN) zamiast dzisiejszego mieszania PL/EN.
D6 API frontu: `t(key, vars)` z `useTranslation()` bez zmian; nowe: `useT()` (dokłada brand i terminy słownika rynku jako `term_*`, kontrakt ze słownikiem planu strony), `rich(key, vars, {link: …})` (React dla tagów ICU, zastępuje 2×`<Trans>`), typ `MessageKey` z katalogu EN, `tl()` wygaszane na rzecz map `as const satisfies Record<…, MessageKey>`; `fill()` w okresie przejściowym deleguje do ICU. Sprawdzarka porównuje zmienne w `t('klucz',{…})` z argumentami ICU.
D6 API backendu: `backend/src/i18n` z `tr(ctx, key, vars)`, gdzie `ctx = {lang, locale, timeZone, hourCycle, decimal}` budowany z ODBIORCY (kontrakt z planem odbiorców); katalogi `mail`, `telegram`, `alert`, `report`, `ns-sync`; zmienne escapowane centralnie (`escape:'html'|'none'`, dziś robi to ręcznie `esc()`), tagi `<b>` renderowane per kanał (Telegram HTML / e-mail HTML / tekst). HTTP API nadal nie zwraca tekstu dla człowieka.

---

## [5/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 5/9: lint, commit, admin EN

Plan i18n (mechanizm) – część 5/9: projekt – lint, blokada commita, admin po angielsku.
D7 Reguły bez nowej zależności (odrzucone `eslint-plugin-i18next`: nie widzi `toast()` ani właściwości, tryb jsx-only wymaga długiej listy wykluczeń): lokalna wtyczka `app/eslint-rules`: `i18n/no-hardcoded-text` (JSX text; aria-label/title/placeholder/alt/label…; literały, szablony i ternary w `{}`; argumenty `toast/announce/alert/confirm`; `document.title`; właściwości `label/title/text/…`; wyjątki: bez liter, URL/e-mail/ścieżka, jednostki, skróty, nazwy z listy `doNotTranslate`, klucze), `i18n/no-language-branching` (`startsWith('pl')`, obiekty z kluczami języków poza `i18n/`), `no-restricted-imports` dla `*Text`/`text`, `no-raw-intl` (kontrakt ze stroną). Testy reguł: RuleTester w vitest.
D7 Lista startowa maleje do zera: natywne bulk suppressions ESLint (mamy ESLint 10). Po dodaniu reguł `npx eslint . --suppress-all` zapisuje `eslint-suppressions.json` (licznik per plik i reguła, commitowany); nowe naruszenie i nieaktualny wpis są błędami, więc liczniki tylko spadają; po każdej konwersji `--prune-suppressions`; `npm run i18n:debt` drukuje stan per obszar. Start ≈200 wpisów (78 importów `*Text`, ≈14 rozgałęzień, 8 obiektów językowych, 97 `Intl`, ≈6 literałów), cel 0. Reguła dla panelu klienta jest zielona po usunięciu ≈6 miejsc.
D7 Blokada commita: bramką jest CI (job `app` już robi lint, paczka stagingu czeka na zielone CI) plus zero-zależnościowy hook `.githooks/pre-commit` (eslint na plikach staged + `i18n:check --staged`); `git config core.hooksPath .githooks` raz obejmuje wszystkie worktree repo; włączyć po scaleniu S1 i rebase P11. Backend nie ma lintu: strażnik w vitest (regex, jak `brandCopy.test.ts`) z listą startową; ESLint w backendzie tylko jeśli właściciel woli AST.
D8 Admin: EN źródłem, PL pełny; obszar `admin` wymaga tylko en+pl. „Konwersja bazy” = przeniesienie `consoleText` + `backupReadinessText` + obiektów z PlanEditor/Backups/Builds do `messages/admin/{en,pl,de}.json` (dane są już w 3 językach; DE konsoli ma 131/349), przegląd jakości EN (część to dosłowny przekład z PL), domyślny język /admin = EN (PL po zapisanym wyborze), mail `host_backup_alert` po EN zamiast stałego 'pl'.

---

## [6/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 6/9: kontekst, narzędzia, migracja

Plan i18n (mechanizm) – część 6/9: kontekst dla tłumacza, narzędzia kontroli, migracja `*Text`.
D9 Kontekst: w pliku EN obok klucza wpis `@klucz` (styl ARB, rozumiany przez Crowdin/Weblate/Lokalise): `description` (wymagany), `placement` (button|heading|label|aria|toast|email-subject|email-body|telegram|error|hint|legal), `variables` (nazwa → opis i przykład, sprawdzane z argumentami ICU), `maxLength`, `tone` (neutral|urgent|warm|formal), `tags` (safety|legal|billing|marketing), `note`. Pola maszynowe (gdzie użyte, rodzaj elementu, zrzut z `npm run shots`) generuje eksport dla tłumacza, nie commit. Wymagane dla nowych kluczy; stare (1262 + ≈2400 z `*Text`) mają licznik w `i18n:report` i bramkę „gotowe do tłumaczenia” per obszar.
D9 Wytyczne `src/i18n/TRANSLATING.md` (EN): ton marki (spokojny, rodzinny, bez żargonu, zero porad dawkowania i obietnic „zapobiega”), rejestr per język, ICU dla tłumacza (zmienne bez zmian, komplet kategorii plural z przykładami PL/CS/UK, cytowanie `{ } < #`), jednostki i liczby jako zmienne, lista `doNotTranslate` (Nightscout, AAPS, xDrip+, Loop, LibreLinkUp, GlucareHub, Telegram), terminy per rynek ze słownika strony, unikanie rodzaju gramatycznego, limity długości (DE +30%), typografia cudzysłowów. Osobno `README.md` dla deweloperów: pełne zdania, bez sklejania, jedno pojęcie na klucz, plural przez ICU.
D10 `i18n:check` (CI + hook; Node ESM w `tools/i18n`, wspólne dla app i backendu): składnia ICU; brakujące klucze (PL = błąd, DE/CS/UK = raport pokrycia); osierocone; zgodność zmiennych i tagów źródło↔cel; komplet kategorii plural per język; `maxLength`; sortowanie; zakazane frazy (stare „GlucoHost”, obietnice medyczne); nieużywane klucze (AST + deklarowane prefiksy dynamiczne; dziś ≈124 kandydatów); parytet kodów `ProblemError` z `problem.*` (dziś 23 luki); „zmieniono tekst EN bez zmiany PL w tym samym PR” (diff względem main).
D10 Pseudo-lokalizacja: język dev `en-XA` generowany z EN przez AST ICU (akcenty, +30% długości, `⟦…⟧`, zmienne nietknięte); e2e `pseudo-locale.spec.ts` oblewa widoczny tekst bez znacznika (łapie napisy z API, helperów i `Intl`, czego lint nie widzi); `app/scripts/audit.mjs` dostaje `en-XA` (przepełnienia, kontrast).
D11 Migracja `*Text`: najpierw dane, potem konsumenci. Idempotentny `i18n:migrate-text <moduł>` bierze pl/en/de z modułu, zapisuje do `messages/account.<moduł>`, a moduł zostaje cienkim shimem (konsumenci bez zmian, bezpieczne przy otwartych gałęziach). Potem kodemod na API kompilatora TS (`typescript` jest w devDeps): `T.a.b` ⇒ `t('…')`, `fill(T.x,{n})` ⇒ `t('…',{n})` (386 `fill()` + >1500 odwołań, 46 plików), ≈90% automatycznie, reszta ręcznie (dynamiczne indeksy, tablice, `previews/text.ts` na końcu lub do usunięcia). Weryfikacja: 91 istniejących testów w 3 językach, snapshot liści przed/po, `npm run shots`.

---

## [7/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 7/9: pliki, schemat, testy

Plan i18n (mechanizm) – część 7/9: pliki, schemat, testy.
3. Nowe pliki (kod i komentarze po angielsku): `app/src/i18n/languages.ts` (rejestr języków), `vitePlugin.ts` (+test: scalanie, fallback, adapter legacy, pseudo), `useT.ts`, `rich.tsx`, `resolveLang.ts` (czysta funkcja: konto > zapis > ścieżka > `?lang` > `navigator.languages`), `README.md` (dla deweloperów), `TRANSLATING.md`; `app/src/i18n/messages/<obszar>/{en,pl,…}.json` (katalogi z `@klucz`); `app/eslint-rules/*` (+testy; reguły z części 5); `app/eslint-suppressions.json` (baseline generowany); `tools/i18n/{check,fix,report,debt,migrate-text,add-language}.mjs`; `.githooks/pre-commit`; `app/e2e/pseudo-locale.spec.ts`; backend: `src/i18n/{index,translator,languages}.ts`, `src/i18n/messages/<obszar>/*.json`, `test/unit/{i18nCatalogs,i18nGuard}.test.ts`.
3. Zmieniane: `app/src/i18n/index.ts` (ICU, loadery z virtual module), `config.ts` (rejestr zamiast `langs`), `test/render.tsx`, `components/layout/LanguageMenu.tsx`, `lib/i18nHelpers.ts` (`tl`, `problemMessage`), `eslint.config.js`, `vite.config.ts` (plugin; zmiana uruchomi też workflow staging-bundle na PR), `package.json` (skrypty, 2 zależności), `.github/workflows/ci.yml` (kroki `i18n:check`, `i18n:debt`), `locales.test.ts` i `brandCopy.test.ts` (skan katalogów zamiast importu modułów). Masowo: 20 `*Text.ts` + 46 konsumentów (konwerter + kodemod), 8 plików z obiektami językowymi (ręcznie). Backend: `infra/mail-templates.ts`, `services/alerts.ts`, `shifts.ts`, `ns-sync.ts`, `backup/host-alert.ts`, `api/schemas.ts` (enum z rejestru), `package.json`.
4. Schemat: z mojej strony żadnej migracji, nic nie usuwam. Ostatnia w repo to 036 (035 i 036 na main; nie ma 034; żadna gałąź w repo nie ma 037+); 037 przypada planowi odbiorców. Etykiety cech planów: front bierze po `key` z katalogu, `labelPl/labelEn` zostają fallbackiem (ewentualne `features.labels jsonb` później, osobno).
5. Testy: front vitest (RuleTester ≈60 przypadków, plugin Vite, sprawdzarka, `resolveLang`, `useT/rich`, parytet kodów problem), istniejące 91 testów w 3 językach, e2e pseudo-lokalizacji; backend: parytet katalogów, ICU, kategorie plural, snapshot maili per język (m.in. „za 1 dzień/2 dni/5 dni”), strażnik regexowy, test dwóch odbiorców z różnym `lang` (z planem odbiorców). Uruchomienie: `cd app && npm run lint && npm test && npm run i18n:check`; `cd backend && npm run typecheck && npm test`.

---

## [8/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 8/9: ryzyka i pytania

Plan i18n (mechanizm) – część 8/9: ryzyka, czego nie robię, pytania do właściciela.
6. Ryzyka: (1) zgodność i18next 26.4 + react-i18next 17 + i18next-icu 2.4 + intl-messageformat 11 niezweryfikowana (w fazie 1 nie wolno uruchamiać npm) ⇒ spike S0 z listą: plural pl/cs/uk, `defaultVariables`, `getFixedT`, tagi/`rich`, typy `parseInterpolation:false`, jsdom, rozmiar; (2) rozmiar vendora; (3) konflikty z P11 i regionami (adapter, idempotentny konwerter, małe PR-y, konflikt w katalogu = „weź obie strony + `i18n:fix`”; przed konwersją modułu sprawdzić `git diff --name-only main...<gałąź>` otwartych gałęzi); (4) pułapki ICU (`<` w 2 komunikatach, `#`, 12 apostrofów w EN) – pilnuje sprawdzarka; (5) kryterium „tata w Niemczech po niemiecku” wymaga ludzkiego DE dla ≈80–100 komunikatów `safety` (alarmy, bot, magic link, płatność) – to koszt tłumacza, nie kodu; (6) font UK i `hyphens:auto`; (7) kodemod: reszty ręczne i regresja wizualna.
6. Świadomie nie robię: tłumaczeń DE/CS/UK, zmian schematu, tekstów prawnych per rynek (warstwa treści strony, nie komunikaty ICU), jednostek/walut/stref/formatów (plany odbiorców i strony), `prototype/`, hurtowego przemianowania kluczy. Ręcznie po wdrożeniu: przełączenie PL/EN/DE w panelu i na stronie, mail i alarm testowy Telegram w PL i EN, rozmiar chunków, `<html lang>`, brak „missing key” w konsoli.
7. Pytania (rekomendacja w nawiasie):
Q1 Zgoda na zależności: front `i18next-icu` + `intl-messageformat`, backend `intl-messageformat`? (tak, po spike S0; plan B bez `i18next-icu`).
Q2 Języki w rejestrze: w zleceniu DE/CS/UK, ale Słowacja jest w pierwszej fali rynków. (dodać szkielet `sk`; es/fr/nl tylko „planowane”; język w menu dopiero po 100% `safety`).
Q3 Zwracanie się: PL zostaje „Ty”; DE ma w JSON 274×„Sie” vs 12×„du”, w modułach mieszanie. (DE „du” w panelu, alarmach i mailach, „Sie” tylko w tekstach prawnych; CS/UK/SK potwierdzić z native-reviewerem, domyślnie nieformalnie jak PL).
Q4 Admin domyślnie po angielsku nawet przy polskiej przeglądarce, PL po zapisanym wyborze? (tak).
Q5 Kto tłumaczy komunikaty `safety` na DE/CS/UK/SK i gdzie: PR z JSON w repo czy zewnętrzny TMS (wysłanie tekstów na zewnątrz to decyzja właściciela; w katalogach nie ma danych osobowych)? (start w repo: tłumaczenie maszynowe + weryfikacja native; TMS dopiero przy ≥3 tłumaczach).
Q6 Zakres: konsolidować wszystkie 20 modułów `*Text` i 8 plików z obiektami językowymi w jednym mechanizmie (≈4–6 dni agenta), czy kryterium „0 na sztywno” zamykamy samym lintem (JSX jest już czysty)? (konsolidacja: inaczej każdy nowy język dubluje ≈70 kB w chunkach stron, a fallbacki zostają niespójne).

---

## [9/10] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 9/9: kroki, styki, sekwencjonowanie

Plan i18n (mechanizm) – część 9/9: kroki implementacji (gałęzie od main), styki z planami i z równoległymi pracami.
8. Zasada przejściowa: do scalenia S1 obowiązuje stara reguła (nowe teksty w JSON/`*Text`, nigdy w JSX); po S1 nowe teksty tylko w `messages/*` z `@klucz`, a nowe importy `*Text` blokuje lint.
S0 spike (0,5 d, bez merge, `npm i` tylko w scratch): i18next 26 + react-i18next 17 + i18next-icu + intl-messageformat 11 według listy z części 8; wynik go/no-go albo plan B; pomiar rozmiaru buildu.
S1 `claude/i18n-1-engine-lint` (3–4 d, po S0; addytywny, nic nie przenosi): rejestr języków, plugin Vite + adapter legacy, ICU, `useT/rich/resolveLang`, `tools/i18n` (check/fix/report/debt), reguły ESLint + baseline, hook, CI, README/TRANSLATING, szkielety cs/uk (+sk).
S2 `claude/i18n-2-backend` (3–4 d, równolegle z S1 po S0): `backend/src/i18n`, katalogi, przepisanie `mail-templates.ts`, potem `alerts.ts`/`shifts.ts`/`ns-sync.ts`/`host-alert.ts`; wspólnie z planem odbiorców (`ctx` od odbiorcy, migracja 037): jedna osoba albo ścisła koordynacja `alerts.ts`; backend rozszerza enum `locale` przed włączeniem języka w UI.
S3 `claude/i18n-3*-panel` (4–6 d, po S1): małe→duże: firstStepsNav, therapy, ns, meals, modes, meds, gear, shifts, school, share, ice, journal, sources, alerts, aaps, `live/text.ts`, previews; PR = 1–2 moduły + `--prune-suppressions`; moduły dotykane przez otwarte gałęzie dopiero po ich scaleniu (konwerter jest idempotentny).
S4 `claude/i18n-4-admin-en` (2 d, po scaleniu P11): `consoleText`, `backupReadinessText`, PlanEditor/Backups/Builds ⇒ `admin`, przegląd EN, domyślny EN w /admin.
S5 `claude/i18n-5-rest` (2 d): PromoField, screenCatalog, offer, TodayChart, ReportsPage, `document.title`, 23 kody problem, podgląd maili ze źródła backendu, opcjonalnie przeniesienie kluczy legacy; S6 sprzątanie (1 d): usunięcie shimów i `tl()`, `eslint-suppressions.json` do zera, test „dług = 0”.
Kryteria zlecenia: „0 na sztywno w panelu, lint zielony” = S1 + S3/S5; „konto na EN zmienia panel, maile i alarmy” = S1 + S2 + plan odbiorców; „dwie osoby z różnym locale” = S2 + plan odbiorców.
Styki: T1 rejestr języków ↔ enum `locale` w backendzie/openapi i menu/hreflang (strona); T2 granica komunikat/format: komunikaty dostają gotowe stringi z `useFormat()` i `FormatContext` odbiorcy; T3 `tr(ctx,…)` ↔ model odbiorcy; T4 słownik `term_*` i `doNotTranslate` wspólne z lintem (plik prowadzi plan strony); T5 `resolveLang` używany przez stronę (Accept-Language, ścieżka) i konto; T6 język UI ≠ język treści dokumentu (ICE/szkoła/udostępnienie) ≠ rynek ≠ język instancji Nightscout.
P11: do scalenia dopisują po staremu (bez literałów w JSX); po scaleniu jedno ponowne uruchomienie konwertera zbiera zmiany.

---

## [10/10] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Faza 1 jest gotowa i raport poszedł do `team-lead`. Został wysłany w 9 częściach, a nie w ok. 4, bo dokładnie tak podzieliłem materiał: audyt, projekt, pliki, ryzyka, pytania i kroki. Niczego nie zapisałem ani nie zmieniłem w `wt-deploy`.

Najważniejsze ustalenia:
- **Audyt frontu:** 0 zdań na sztywno w JSX, atrybutach i toastach. Lint JSX byłby więc zielony niemal od razu.
- **Prawdziwy problem to cztery równoległe mechanizmy:**
  - 1262 klucze w `locales/*.json`,
  - 20 modułów `*Text.ts` (2388 napisów na język),
  - 8 plików z lokalnymi obiektami językowymi (ok. 350 napisów),
  - w backendzie ok. 136 par PL/EN wpisanych na sztywno w `mail-templates.ts`, `alerts.ts` i `shifts.ts`.
- **Niemiecki (DE) jest niepełny:**
  - w modułach `*Text` 426 zdań DE to angielski przez spread `...en`,
  - w mailach i alarmach backendu użytkownik DE dostaje angielski,
  - cztery moduły spadają do polskiego zamiast do angielskiego, więc nowy język (np. czeski) pokazałby polski.
- **Zalecany projekt:**
  - zostaje i18next, ICU dochodzi przez `i18next-icu` + `intl-messageformat`,
  - fallback do EN wypełniany przy buildzie,
  - własna reguła ESLint bez nowej zależności,
  - lista wyjątków startowa jako natywne bulk suppressions ESLint, które tylko maleją,
  - kontekst dla tłumacza w plikach EN w stylu ARB (`@klucz`).
- **Schemat bazy:** z mojej strony żadnej migracji. Ostatnia w repo to 036 (brak 034), żadna gałąź nie ma 037+; 037 przypada planowi odbiorców.

Zgodność i18next 26.4, react-i18next 17 i `i18next-icu` 2.4 jest niezweryfikowana, bo w fazie 1 nie wolno uruchamiać npm. Krok S0 w planie to 0,5-dniowy spike z decyzją go/no-go; plan B to własna cienka warstwa bez `i18next-icu`.

Do decyzji właściciela jest sześć pytań (zależności, język `sk`, formalne/nieformalne zwracanie się w DE/CS/UK, domyślny EN w adminie, kto tłumaczy komunikaty `safety`, zakres konsolidacji `*Text`), każde z moją rekomendacją.

Kluczowe pliki odczytane (wszystkie w `wt-deploy`):
- `app/src/i18n/{index.ts,locales.test.ts,locales/*.json}`
- `app/src/config.ts`
- `app/src/lib/{format.ts,i18nHelpers.ts}`
- `app/src/features/account/live/text.ts` i pozostałe `*Text.ts`
- `app/src/features/admin/consoleText.ts`
- `app/eslint.config.js`
- `app/vite.config.ts`
- `backend/src/infra/mail-templates.ts`
- `backend/src/services/alerts.ts`
- `backend/src/api/schemas.ts`
- `.github/workflows/ci.yml`

---

