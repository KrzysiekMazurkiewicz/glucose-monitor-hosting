# plan-i18n-mechanism: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 21

---

## [1/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 1/9: audyt frontu

Plan i18n (mechanizm, lint, admin EN, tłumacz) – część 1/9: audyt frontu. Źródło: wt-deploy 6dc6de3, tylko odczyt; nic nie zapisano ani nie zmieniono. Raport ma 9 części, bo zakres obejmuje audyt, projekt, pliki i podział prac; każda część jest samodzielna.
1. Metodologia: skrypt Node przez stdin (bez zapisu) z własnym tokenizerem TSX, bo w drzewie nie ma node_modules (brak AST z TypeScripta). Liczy: tekst JSX z literą; atrybuty tekstowe (aria-label, title, placeholder, alt, label, description…); literały, szablony i ternary w `{}` (dzieci i atrybuty); argumenty `toast/announce/alert/confirm`; właściwości `label/title/text/message/…`; `document.title`.
2. Wyjątki: jednostki (mg/dL, g, h), skróty (AAPS, GMI, CPU), nazwy własne (Telegram, BLIK), kod i CSS, klucze i18n trzymane jako dane, `className/data-testid/id/role/href`, testy, `api/mock`, katalogi tekstów. Kontrola „czy coś umknęło”: każdy literał o co najmniej 2 słowach poza katalogami (258: admin 175 z 3 plików, panel 31, kreator 30, lib/api 18) i krótkie z wielkiej litery (214), przejrzane ręcznie.
3. Skala: 213 plików produkcyjnych, ≈43 tys. linii (panel 74 pliki/18 tys., admin 22/6 tys., kreator i płatności 24/3,5 tys., strona 9, wspólne 29, mock 17/7 tys.); 91 plików testów (63 używają `setupI18n`, 39 przełącza język).
4. Na sztywno w JSX, atrybutach i toastach: 0 zdań. Z 90 trafień surowych odpada 19 kluczy jako dane, 3 CSS/kod i 49 tokenów technicznych; zostaje 19 kandydatów + 1 `document.title`. Realnie: panel klienta 3 (wszystkie techniczne: `adb install -r`, nazwa APK, „ICE ·”), strona główna 1 (dane przykładowe w hero), kreator i płatności 3 (PromoField, placeholder e-mail), wspólne 1 (`PageShell.tsx:7`, fallback tytułu „– Nightscout hosting”), lib/api 2 (komunikaty dla dewelopera), admin 10 (wszystkie w lokalnych obiektach językowych, nie w JSX). Sam lint JSX byłby więc zielony niemal od razu; problem to cztery mechanizmy naraz. Poza liczbami: `index.html` i `manifest.webmanifest` mają statyczny angielski tytuł i opis (do planu strony).
5. Mechanizm 1, react-i18next: `src/i18n/index.ts` + płaskie `locales/{en,pl,de}.json`: 1262 klucze × 3 języki (78/82/87 kB), `{{x}}`, ≈1050 wywołań `t()` + 65 `tl()` w 66 plikach (panel 282, kreator 259, admin 223, strona 124, wspólne 86, auth 25); 95 plików importuje `react-i18next`; 2 komunikaty używają `<Trans>`.
6. Klucze: 872 użyte literalnie, 266 przez szablony `prefix_${x}`, ≈124 kandydatów na martwe; 187 różnych prefiksów (brak struktury). Plural = 7 rodzin × 4 sufiksy (EN trzyma kopie few/many), automatycznie używa ich tylko `days_count`, reszta wybiera sufiks ręcznie. `defaultVariables`: brand w 3 komunikatach, subMax w 4. Język: `detectLang` = `localStorage gh-lang` > `?lang=` > 2 znaki `navigator.language` > EN.

---

## [2/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 2/9: mechanizmy 2-4, rozjazdy

Plan i18n (mechanizm) – część 2/9: audyt – mechanizmy 2–4, rozjazdy, zaszyte założenia.
1. Mechanizm 2: 20 modułów `*Text.ts` (panel 18, admin 2): obiekty `pl` (typ-źródło `typeof pl`) / `en` / `de`, `ALL: Record<string,…>`, akcesor `xText(lang)`, `{x}` wypełniane przez `fill()` (`live/text.ts:589`; 386 wywołań w 43 plikach), 46 plików-konsumentów (78 importów). 2388 liści na język (≈10,8 tys. słów PL, ≈70 kB/język), ale wszystkie 3 języki siedzą w chunkach stron (213 kB razem), nie ładują się leniwie jak JSON. Dane czyste (bez funkcji), ≈25 obiektów plural; `tl()` to tylko cast `t` dla kluczy dynamicznych (`lib/i18nHelpers.ts:7`).
2. Mechanizm 3: lokalne obiekty językowe w 8 plikach, ≈350 napisów: `admin/console/PlanEditor.tsx` (pl/en/de, ≈170), `Backups.tsx`, `Builds.tsx`, `payments/PromoField.tsx` (tylko PL/EN, DE widzi EN), `entitlements/screenCatalog.ts`, `TodayChart.tsx`, `ReportsPage.tsx:187`, `plans/offer.ts` (`FEATURE_LABEL_DE`); plus ≈14 rozgałęzień `startsWith('pl')`/`=== 'pl'`.
3. Mechanizm 4, backend: `infra/mail-templates.ts` (21 szablonów, 66 par `t(l,pl,en)`), `services/alerts.ts` (29 par `T(loc,…)`, 12 ternarek `pl ?`, etykiety reguł, powitania bota, przyciski), `shifts.ts` (8+): ≈136 par PL/EN, razem ≈150–200 komunikatów na język. Tylko PL/EN, więc użytkownik DE dostaje angielski (wyjątek `ns-sync.ts`: pl/en/de); ręczne „za ${n} dni” daje złą odmianę dla 1 dnia. Błędy API są dobre: 242 `ProblemError` (≈115 kodów) z angielskim `detail` dla dewelopera, front tłumaczy po `code` (116 kluczy `problem_*`); luka: 23 kody bez `problem_*` (część mapują lokalnie PromoField i SourcesPage, reszta ⇒ `problem_unknown`). Ten wzorzec zostaje.
4. Rozjazdy: DE w JSON pełny (29 zdań = EN), ale w `*Text` 426 zdań DE to angielski przez spread `...en` (sources 87, share 67, school 50, alerts 40, shifts 39, gear 36, konsola admina 79), czyli „szkielet z fallbackiem EN” już istnieje, tylko niejawnie. 4 moduły (aaps, therapy, console, backupReadiness) spadają do PL, reszta do EN, więc nowy język (CS) pokazałby polski. Rejestr DE: JSON 274×„Sie” vs 12×„du”, moduły 45 vs 32. Plural w 5 miejscach (sufiksy; `plural()` w MealsPage, GearPage, `admin/console/shared.tsx`; `pluralCat` w `limits/model.ts`). Podgląd maili `emails/EmailsPage.tsx` ma własne teksty `m1_*…m4_*`, niezależne od `mail-templates.ts`. Mock: 335 zdań (82 dla dewelopera, 17 polskich seedów); `prototype/` ma własne i18n (poza zakresem).
5. „Jeden język/format” (dla planów odbiorców i strony): `LangCode='en'|'pl'|'de'` (`config.ts:13`), zod `['en','pl','de']` (`api/schemas.ts:7,33`, `openapi.yaml:3035,3044`), `ICE_LANGS=['pl','en']`, DB `features.label_pl/label_en` (migr. 018, 030) + `labelPl/labelEn` w API; `accounts.locale` zapisuje się tylko przy rejestracji (`auth.ts:117`), brak API zmiany, UI nie czyta `me.locale`; 97 z 112 konstruktorów `Intl` bierze surowy kod języka (en ⇒ en-US), a `lib/format.ts` używa `localeOf` (en ⇒ en-GB); `hourCycle:'h23'` ×10; `.replace('.', ',')` w `MealsPage.tsx:36`; backend: `'pl-PL'` ×5, stała `/18`, `Europe/Warsaw` w ≈15 miejscach (+5 w froncie), `CURRENCIES=['EUR','PLN','USD']`, stałe `locale:'pl'` w `backup/host-alert.ts:85`, domyślne 'pl' w `alerts.ts:947` i `shifts.ts:331` przy DB default 'en'; czcionka Plus Jakarta bez cyrylicy (UK ⇒ font systemowy).
6. Już zrobione i zostaje: leniwe ładowanie per język, `<html lang>`, plural CLDR, `problem_*` z testem kompletności, `locales.test.ts`, `brandCopy.test.ts`, `app/scripts/audit.mjs` (trasy × pl/en/de × motyw × szerokość), `accounts.locale` w mailach i alarmach.

---

## [3/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 3/9: silnik, klucze, ICU

Plan i18n (mechanizm) – część 3/9: projekt – silnik, klucze, format ICU.
D1 Silnik: zostaje i18next + react-i18next (95 plików i 63 testy bez zmian), ICU dochodzi przez `i18next-icu` (polecana w dokumentacji i18next, jej README zna i18next ≥26.2) + `intl-messageformat@^11` (peer wtyczki <12). Nowe zależności: front `i18next-icu`, `intl-messageformat`; backend tylko `intl-messageformat`. Po co: plural wielozmiennowy, `select` (rodzaj w PL/CS/UK), tagi i jeden format po obu stronach. Koszt 10–25 kB gz (bundlephobia niejednoznaczne), do zmierzenia w buildzie; budżet ≤ +15 kB gz w vendorze.
D1 odrzucone: własna cienka warstwa (−2 zależności, ale zmiana importów w 95 plikach koliduje z równoległymi gałęziami; to plan B, gdyby spike S0 padł); Lingui (makra, przepisanie wszystkiego); zostanie przy sufiksach i18next (brak `select` i wielu plural, backend bez wspólnego formatu); react-intl (cięższy, inny provider).
D2 Klucze: EN jest źródłem. Nowe klucze `obszar.ekran.element[.wariant]`, lowerCamel, płaski JSON z kropkami (`keySeparator:false`), np. `account.alerts.rule.low.title`. Obszary: common, problem, auth, site, wizard, account, admin oraz `legacy` = obecne `locales/*.json` zostają na miejscu (P11 nie ma konfliktów). 1262 starych kluczy nie przemianowuję hurtem (lista legacy tylko maleje). Pliki: `src/i18n/messages/<obszar>/<lang>.json`, jeden na obszar i język, klucze sortuje `i18n:fix`.
D3 Format ICU w EN, np. `{count, plural, one {# day left} other {# days left}}`; PL musi mieć one/few/many/other („Został # dzień / Zostały # dni / Zostało # dni / Zostało # dnia”). Sprawdziłem `Intl.PluralRules`: CS/SK mają `many` tylko dla ułamków (5 ⇒ other), UK `one` obejmuje 21/31/101, PL 0 ⇒ many; sprawdzarka wymaga kompletu kategorii per język, bo „4 formy” w PL/CS/UK znaczą co innego. Daty, godziny i liczby z preferencją (glikemia, waluta) wchodzą do komunikatu jako gotowe stringi z `useFormat()` (plan strony), nie jako `{x, date}`/`{x, number}` (te nie znają 12/24 h ani separatora). `#` tylko dla liczności. Tagi `<b>…</b>`, `<link>…</link>` zamiast `<Trans>`.

---

## [4/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 4/9: adapter, fallback, API

Plan i18n (mechanizm) – część 4/9: projekt – adapter legacy, fallback i języki, API.
D4 Adapter legacy: wtyczka Vite `src/i18n/vitePlugin.ts` (virtual module, ≈100 linii, bez zależności; wzorzec jak `lib/buildGuard.ts`) scala `locales/*.json` i `messages/*`, zamienia `{{x}}`→`{x}`, scala `days_count_*` w ICU plural (wtyczka ICU nie szuka sufiksów; ręcznie wybierane `lim_*` zostają; do potwierdzenia w S0), wstawia brand/subMax jako stałe buildu, waliduje ICU, wycina metadane. Dzięki temu nowy klucz z gałęzi P11 w starym stylu nadal działa, a w 95 plikach nic się nie zmienia.
D5 Fallback i języki: wypełniany przy buildzie (brak tłumaczenia ⇒ tekst EN w chunku danego języka: 1 request, EN nie pobiera się osobno); szkielet = brak kluczy, nie kopie EN. Rejestr `src/i18n/languages.ts`: kod, endonim, status (source/full/partial/skeleton/planned), `enabled`, wymagane obszary; zastępuje `config.langs/ACTIVE_LANGS/LangCode`. Język wchodzi do menu dopiero, gdy klucze z tagiem `safety`/`legal` (alarmy, zastrzeżenia, zgody) są w 100% przetłumaczone. Jeden fallback (EN) zamiast dzisiejszego mieszania PL/EN.
D6 API frontu: `t(key, vars)` z `useTranslation()` bez zmian; nowe: `useT()` (dokłada brand i terminy słownika rynku jako `term_*`, kontrakt ze słownikiem planu strony), `rich(key, vars, {link: …})` (React dla tagów ICU, zastępuje 2×`<Trans>`), typ `MessageKey` z katalogu EN, `tl()` wygaszane na rzecz map `as const satisfies Record<…, MessageKey>`; `fill()` w okresie przejściowym deleguje do ICU. Sprawdzarka porównuje zmienne w `t('klucz',{…})` z argumentami ICU.
D6 API backendu: `backend/src/i18n` z `tr(ctx, key, vars)`, gdzie `ctx = {lang, locale, timeZone, hourCycle, decimal}` budowany z ODBIORCY (kontrakt z planem odbiorców); katalogi `mail`, `telegram`, `alert`, `report`, `ns-sync`; zmienne escapowane centralnie (`escape:'html'|'none'`, dziś robi to ręcznie `esc()`), tagi `<b>` renderowane per kanał (Telegram HTML / e-mail HTML / tekst). HTTP API nadal nie zwraca tekstu dla człowieka.

---

## [5/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 5/9: lint, commit, admin EN

Plan i18n (mechanizm) – część 5/9: projekt – lint, blokada commita, admin po angielsku.
D7 Reguły bez nowej zależności (odrzucone `eslint-plugin-i18next`: nie widzi `toast()` ani właściwości, tryb jsx-only wymaga długiej listy wykluczeń): lokalna wtyczka `app/eslint-rules`: `i18n/no-hardcoded-text` (JSX text; aria-label/title/placeholder/alt/label…; literały, szablony i ternary w `{}`; argumenty `toast/announce/alert/confirm`; `document.title`; właściwości `label/title/text/…`; wyjątki: bez liter, URL/e-mail/ścieżka, jednostki, skróty, nazwy z listy `doNotTranslate`, klucze), `i18n/no-language-branching` (`startsWith('pl')`, obiekty z kluczami języków poza `i18n/`), `no-restricted-imports` dla `*Text`/`text`, `no-raw-intl` (kontrakt ze stroną). Testy reguł: RuleTester w vitest.
D7 Lista startowa maleje do zera: natywne bulk suppressions ESLint (mamy ESLint 10). Po dodaniu reguł `npx eslint . --suppress-all` zapisuje `eslint-suppressions.json` (licznik per plik i reguła, commitowany); nowe naruszenie i nieaktualny wpis są błędami, więc liczniki tylko spadają; po każdej konwersji `--prune-suppressions`; `npm run i18n:debt` drukuje stan per obszar. Start ≈200 wpisów (78 importów `*Text`, ≈14 rozgałęzień, 8 obiektów językowych, 97 `Intl`, ≈6 literałów), cel 0. Reguła dla panelu klienta jest zielona po usunięciu ≈6 miejsc.
D7 Blokada commita: bramką jest CI (job `app` już robi lint, paczka stagingu czeka na zielone CI) plus zero-zależnościowy hook `.githooks/pre-commit` (eslint na plikach staged + `i18n:check --staged`); `git config core.hooksPath .githooks` raz obejmuje wszystkie worktree repo; włączyć po scaleniu S1 i rebase P11. Backend nie ma lintu: strażnik w vitest (regex, jak `brandCopy.test.ts`) z listą startową; ESLint w backendzie tylko jeśli właściciel woli AST.
D8 Admin: EN źródłem, PL pełny; obszar `admin` wymaga tylko en+pl. „Konwersja bazy” = przeniesienie `consoleText` + `backupReadinessText` + obiektów z PlanEditor/Backups/Builds do `messages/admin/{en,pl,de}.json` (dane są już w 3 językach; DE konsoli ma 131/349), przegląd jakości EN (część to dosłowny przekład z PL), domyślny język /admin = EN (PL po zapisanym wyborze), mail `host_backup_alert` po EN zamiast stałego 'pl'.

---

## [6/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 6/9: kontekst, narzędzia, migracja

Plan i18n (mechanizm) – część 6/9: kontekst dla tłumacza, narzędzia kontroli, migracja `*Text`.
D9 Kontekst: w pliku EN obok klucza wpis `@klucz` (styl ARB, rozumiany przez Crowdin/Weblate/Lokalise): `description` (wymagany), `placement` (button|heading|label|aria|toast|email-subject|email-body|telegram|error|hint|legal), `variables` (nazwa → opis i przykład, sprawdzane z argumentami ICU), `maxLength`, `tone` (neutral|urgent|warm|formal), `tags` (safety|legal|billing|marketing), `note`. Pola maszynowe (gdzie użyte, rodzaj elementu, zrzut z `npm run shots`) generuje eksport dla tłumacza, nie commit. Wymagane dla nowych kluczy; stare (1262 + ≈2400 z `*Text`) mają licznik w `i18n:report` i bramkę „gotowe do tłumaczenia” per obszar.
D9 Wytyczne `src/i18n/TRANSLATING.md` (EN): ton marki (spokojny, rodzinny, bez żargonu, zero porad dawkowania i obietnic „zapobiega”), rejestr per język, ICU dla tłumacza (zmienne bez zmian, komplet kategorii plural z przykładami PL/CS/UK, cytowanie `{ } < #`), jednostki i liczby jako zmienne, lista `doNotTranslate` (Nightscout, AAPS, xDrip+, Loop, LibreLinkUp, GlucareHub, Telegram), terminy per rynek ze słownika strony, unikanie rodzaju gramatycznego, limity długości (DE +30%), typografia cudzysłowów. Osobno `README.md` dla deweloperów: pełne zdania, bez sklejania, jedno pojęcie na klucz, plural przez ICU.
D10 `i18n:check` (CI + hook; Node ESM w `tools/i18n`, wspólne dla app i backendu): składnia ICU; brakujące klucze (PL = błąd, DE/CS/UK = raport pokrycia); osierocone; zgodność zmiennych i tagów źródło↔cel; komplet kategorii plural per język; `maxLength`; sortowanie; zakazane frazy (stare „GlucoHost”, obietnice medyczne); nieużywane klucze (AST + deklarowane prefiksy dynamiczne; dziś ≈124 kandydatów); parytet kodów `ProblemError` z `problem.*` (dziś 23 luki); „zmieniono tekst EN bez zmiany PL w tym samym PR” (diff względem main).
D10 Pseudo-lokalizacja: język dev `en-XA` generowany z EN przez AST ICU (akcenty, +30% długości, `⟦…⟧`, zmienne nietknięte); e2e `pseudo-locale.spec.ts` oblewa widoczny tekst bez znacznika (łapie napisy z API, helperów i `Intl`, czego lint nie widzi); `app/scripts/audit.mjs` dostaje `en-XA` (przepełnienia, kontrast).
D11 Migracja `*Text`: najpierw dane, potem konsumenci. Idempotentny `i18n:migrate-text <moduł>` bierze pl/en/de z modułu, zapisuje do `messages/account.<moduł>`, a moduł zostaje cienkim shimem (konsumenci bez zmian, bezpieczne przy otwartych gałęziach). Potem kodemod na API kompilatora TS (`typescript` jest w devDeps): `T.a.b` ⇒ `t('…')`, `fill(T.x,{n})` ⇒ `t('…',{n})` (386 `fill()` + >1500 odwołań, 46 plików), ≈90% automatycznie, reszta ręcznie (dynamiczne indeksy, tablice, `previews/text.ts` na końcu lub do usunięcia). Weryfikacja: 91 istniejących testów w 3 językach, snapshot liści przed/po, `npm run shots`.

---

## [7/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 7/9: pliki, schemat, testy

Plan i18n (mechanizm) – część 7/9: pliki, schemat, testy.
3. Nowe pliki (kod i komentarze po angielsku): `app/src/i18n/languages.ts` (rejestr języków), `vitePlugin.ts` (+test: scalanie, fallback, adapter legacy, pseudo), `useT.ts`, `rich.tsx`, `resolveLang.ts` (czysta funkcja: konto > zapis > ścieżka > `?lang` > `navigator.languages`), `README.md` (dla deweloperów), `TRANSLATING.md`; `app/src/i18n/messages/<obszar>/{en,pl,…}.json` (katalogi z `@klucz`); `app/eslint-rules/*` (+testy; reguły z części 5); `app/eslint-suppressions.json` (baseline generowany); `tools/i18n/{check,fix,report,debt,migrate-text,add-language}.mjs`; `.githooks/pre-commit`; `app/e2e/pseudo-locale.spec.ts`; backend: `src/i18n/{index,translator,languages}.ts`, `src/i18n/messages/<obszar>/*.json`, `test/unit/{i18nCatalogs,i18nGuard}.test.ts`.
3. Zmieniane: `app/src/i18n/index.ts` (ICU, loadery z virtual module), `config.ts` (rejestr zamiast `langs`), `test/render.tsx`, `components/layout/LanguageMenu.tsx`, `lib/i18nHelpers.ts` (`tl`, `problemMessage`), `eslint.config.js`, `vite.config.ts` (plugin; zmiana uruchomi też workflow staging-bundle na PR), `package.json` (skrypty, 2 zależności), `.github/workflows/ci.yml` (kroki `i18n:check`, `i18n:debt`), `locales.test.ts` i `brandCopy.test.ts` (skan katalogów zamiast importu modułów). Masowo: 20 `*Text.ts` + 46 konsumentów (konwerter + kodemod), 8 plików z obiektami językowymi (ręcznie). Backend: `infra/mail-templates.ts`, `services/alerts.ts`, `shifts.ts`, `ns-sync.ts`, `backup/host-alert.ts`, `api/schemas.ts` (enum z rejestru), `package.json`.
4. Schemat: z mojej strony żadnej migracji, nic nie usuwam. Ostatnia w repo to 036 (035 i 036 na main; nie ma 034; żadna gałąź w repo nie ma 037+); 037 przypada planowi odbiorców. Etykiety cech planów: front bierze po `key` z katalogu, `labelPl/labelEn` zostają fallbackiem (ewentualne `features.labels jsonb` później, osobno).
5. Testy: front vitest (RuleTester ≈60 przypadków, plugin Vite, sprawdzarka, `resolveLang`, `useT/rich`, parytet kodów problem), istniejące 91 testów w 3 językach, e2e pseudo-lokalizacji; backend: parytet katalogów, ICU, kategorie plural, snapshot maili per język (m.in. „za 1 dzień/2 dni/5 dni”), strażnik regexowy, test dwóch odbiorców z różnym `lang` (z planem odbiorców). Uruchomienie: `cd app && npm run lint && npm test && npm run i18n:check`; `cd backend && npm run typecheck && npm test`.

---

## [8/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 8/9: ryzyka i pytania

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

## [9/21] 2026-10-05T08:40:06.252Z | Plan i18n mechanizm 9/9: kroki, styki, sekwencjonowanie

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

## [10/21] 2026-10-05T08:40:06.252Z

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

## [11/21] 2026-10-05T08:54:25.383Z | Korekta 1/3 planu mechanizmu: liczby, backend, biblioteka

Plan i18n (mechanizm) – KOREKTA 1/3 (zastępuje wskazane punkty z części 1–9): liczby, backend, biblioteka; po uzgodnieniach z plan-i18n-recipients i plan-i18n-site.
Liczby (część 2/9 liczyła linie, nie wystąpienia): backend: `mail-templates.ts` 68 `t(l,pl,en)` + 11 krotek `[pl,en]`; `alerts.ts` 38 `T(loc,…)` + 14 ternarek `pl ?` + 8 etykiet reguł; `shifts.ts` 9 ternarek ⇒ ≈145–150 par PL/EN (zgodnie z planem odbiorców; moje „≈136” było za niskie). Front: `fill()` 432 wywołania w 43 plikach (nie 386). `LangCode`: `config.ts:9` (nie 13), `ACTIVE_LANGS` `config.ts:145`, `api/types.ts:372,398,446` i `LocalizedText` (`:1133`, en wymagane, reszta opcjonalna; incydenty statusu), backend `api/schemas.ts:7,33`. `Europe/Warsaw`: 8 zapasów strefy osoby (lista planu odbiorców) + ≈7 dalszych (okno AAPS, limity admina, config). mg/dL i mmol: 269 wystąpień w 25 plikach, ale w `*Text` tylko 18 (text.ts 9, alertsText 5, mealsText 2, shareText 2) i w JSON 5 komunikatów.
Migracje: z mojej strony żadnej; obowiązuje numeracja team-leada (037 regiony … 041 locale odbiorców); zdanie „037 przypada planowi odbiorców” z części 7/9 jest nieaktualne.
K1 Backend (zastępuje D6-backend i krok S2): przyjmuję układ planu odbiorców: `backend/src/i18n/{locale,format,zone,messages}.ts` + `catalog/{en,pl,de,cs,uk}.json` (płaski JSON; przestrzenie `alert.*`, `telegram.*`, `night.*`, `mail.<szablon>.*`, `common.*`, dodatkowo `nsNote.*` dla `ns-sync`). Wycofuję własne `backend/src/i18n/{index,translator,languages}.ts`, `messages/<obszar>/` i `test/unit/{i18nCatalogs,i18nGuard}.test.ts`; strażnikiem backendu jest ich `no-locale-literals.test.ts` (wzór `no-staging-domain.test.ts`). S2 znika jako osobny krok: to ich R1/R3/R4. Mój wkład: format katalogu (płaski JSON + `@klucz` w EN: description, placement/channel, maxLength, variables, tags), reguły ICU, `tools/i18n` z funkcją `checkCatalogs` używaną także w vitest backendu, wytyczne tłumacza. To odblokowuje R1 (czekał na decyzję o bibliotece i formacie).
K2 Biblioteka: backend `intl-messageformat` 12.x dopuszczalna (bez i18next); front 11.x, bo `i18next-icu` ma peer <12; różne majory nie przeszkadzają (ta sama składnia, parser z node_modules danego pakietu), ujednolicić na 12, jeśli S0 pokaże, że wtyczka działa z `overrides`. Uzasadnienie zależności backendu: jedyny dojrzały silnik ICU w Node bez globalnego stanu (locale per wywołanie), 2 zależności bezpośrednie, ta sama składnia co front; odrzucone: i18next w backendzie (globalny stan, drugi format), dalsze `T(loc,pl,en)` (nie skaluje się na 5 języków, brak plural). Pakowanie JSON: w `backend/src` nie ma dziś importów JSON; `tsconfig.json` ma `resolveJsonModule` i `NodeNext`, więc rekomenduję `import … with { type: 'json' }` (tsc emituje do `dist`), do sprawdzenia w R1 (`npm run build`, obraz); plan B: `COPY` w obu Dockerfile.

---

## [12/21] 2026-10-05T08:54:25.383Z | Korekta 2/3 planu mechanizmu: lint, słownik, języki

Plan i18n (mechanizm) – KOREKTA 2/3 (zastępuje wskazane punkty z części 1–9): lint, słownik terminów, języki, wytyczne.
K3 Wyjątki lintu (zastępuje „bulk suppressions” z D7 i „start ≈200 wpisów”): globy obszarów w jednym pliku `app/eslint-rules/legacyAreas.js` (konwencja plan-i18n-site), wspólne dla reguł rodziny legacy: `no-language-branching` (w tym obiekty z kluczami języków), import `*Text`, `no-raw-intl` strony, literały we właściwościach `label/title/text/…`. `features/admin/**` na liście do S4 (P11 dopisuje tam nowe i zmieniane pliki z `*Text`/`Intl`), reszta według stanu (account, dashboard, entitlements do S3; wizard, payments, plans do S5). `no-hardcoded-text` dla JSX, atrybutów, `toast/announce` i `document.title` działa wszędzie od S1 (obecne ≈6 miejsc poprawiam albo oznaczam `eslint-disable` z powodem). Test `legacyAreas.test.ts` oblewa glob bez naruszeń (obszar skonwertowany musi zniknąć z listy), `npm run i18n:debt` liczy naruszenia także w wyłączonych obszarach: stan startowy 78 importów `*Text` w 46 plikach, ≈14 rozgałęzień językowych, 8 plików z obiektami językowymi, 97 surowych `Intl`; cel 0. Powód zmiany: nowe pliki z P11 łamałyby liczniki per plik, `eslint-suppressions.json` konfliktowałby przy równoległych PR, a nieaktualny wpis wywalałby CI. Blokada commita (CI + `.githooks/pre-commit`) bez zmian.
K4 Słownik terminów (styk ze stroną): terminy jako płaskie argumenty ICU `{term_a1c}` wstrzykiwane przez `useT()` (front) i `msg()` (backend), a nie zagnieżdżanie `$t(glossary:…)`, bo przy `i18nFormat` i18next pomija własną interpolację i zagnieżdżanie (README `i18next-icu`; do potwierdzenia w S0). Słownik ma być czystymi danymi (bez logiki), bo backend potrzebuje lustrzanej kopii z testem zgodności (maile i alarmy też mówią „sensor/CGM”, HbA1c/A1C). `readMessages(lang, {fallback})` w `app/src/i18n/readMessages.ts` (Node-only, bez Vite) czyta legacy + `messages/*`, wypełnia EN, usuwa `@klucz`, konwertuje `{{x}}`; używa jej mój plugin i plugin strony (meta, <noscript>).
K5 Języki: jedna lista kodów w `app/src/i18n/languages.ts` (źródło; `enabled` = menu aplikacji); `siteLocales` strony typowane `Record<LangCode,…>` z testem równości kluczy; backend `SUPPORTED_LANGS` lustrzane z testem zgodności; wspólna lista: en, pl, de, cs, sk, uk (+ es, fr, nl planowane). DE live na stronie publicznej jest poprawne (strona używa tylko `t()` z JSON); luki DE dotyczą panelu (426 zdań w `*Text`).
K6 Wytyczne i reguły treści: `select` nie służy do rodzaju gramatycznego (płci nie znamy; poprawka D1); formy bezrodzajowe („potwierdził(a)” w `shifts.ts` ⇒ „Potwierdzenie: Anna”), imiona i nazwy trybów to dane, w `telegram.*` tylko `<b>`/`<i>` (sprawdza `checkCatalogs` per przestrzeń), liczby/godziny/jednostki jako gotowe stringi, `#` tylko dla liczności całkowitych (ułamki: sformatowany string + osobny `count`), termin ze słownika tylko w mianowniku albo nieodmienny.

---

## [13/21] 2026-10-05T08:54:25.383Z | Korekta 3/3 planu mechanizmu: kroki, kolejność, pytania

Plan i18n (mechanizm) – KOREKTA 3/3 (zastępuje część 9/9 i fragmenty 8/9): kroki, kolejność scalania, pytania.
Kroki po zmianach: S0 spike bez zmian (lista dopisana o: `$t()` nie działa z ICU, `defaultVariables` w `parse`, import JSON `with { type: 'json' }` w backendzie). S1 `claude/i18n-1-engine-lint`: bez zmian poza `readMessages`, `legacyAreas.js` zamiast bulk suppressions i `tools/i18n` z funkcją `checkCatalogs`; jest addytywny i niezależny od migracji, więc może wejść zaraz po P11 albo równolegle z regionami (dotyka `vite.config.ts`, `eslint.config.js`, `package.json`, `ci.yml`, `i18n/index.ts`; konflikty minimalne). S2 znika: backend to R1/R3/R4 planu odbiorców (R1 odblokowany decyzjami K1–K2).
S3 (`*Text`) dzielę na dwa etapy. „Dane” (konwerter + shim, konsumenci bez zmian) dla 16 modułów bez mg/dL: od razu po S1. Moduły z mg/dL (`text.ts`, `alertsText.ts`, `mealsText.ts`, `shareText.ts`) oraz etap „konsumenci” (kodemod) dopiero po krokach frontowych planu units, bo ci sami agenci edytują te same strony i modele (TherapyPage, MealsPage, AlertsPage, `model.ts`, `medsModel.ts`, `modesModel.ts`, StepNightscout); inaczej konflikty w tych samych plikach. S4 (admin) po scaleniu P11, S5 i S6 bez zmian.
Do Twojej kolejności scalania (P11 → region → units K1 → i18n R3 → units K2 → K4 → K5): S1 i R1 niezależne od migracji i mogą iść wcześnie; S3-dane po S1; S3-konsumenci i S5 po K5 units; S4 po P11.
Pytania do właściciela: bez zmian merytorycznych, ale zachodzą na plan odbiorców i warto je połączyć: Q2 (lista języków) = lista kodów en/pl/de/cs/sk/uk (+ es/fr/nl planowane) z planu odbiorców, więc jedno pytanie; Q5 (kto weryfikuje komunikaty `safety` w DE/CS/UK/SK) = Q3 planu odbiorców, więc jedno pytanie; Q1 (zależności) obejmuje też backendowe `intl-messageformat` z planu odbiorców, więc decyzja jest wspólna (front: `i18next-icu` + `intl-messageformat` 11.x; backend: `intl-messageformat` 12.x).
Ryzyka dodatkowe: konflikt z krokami frontowymi planu units (patrz S3); brak precedensu importu JSON w backendzie (do sprawdzenia w R1); jeśli S0 padnie, plan B (własna warstwa bez `i18next-icu`) zmienia tylko front, a backend i format katalogów zostają.

---

## [14/21] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-site] Mechanizm: zgoda poza czterema różnicami

[result truncated — this drain's results exceeded 16000 characters; ask the agent for it via SendMessage]

---

## [15/21] 2026-10-05T08:54:25.383Z | Korekta 4/4 planu mechanizmu: S1a/S1b, legacyAreas, słownik

Plan i18n (mechanizm) – KOREKTA 4/4 (zastępuje szczegóły S1 z części 9/9 oraz K3–K5 z korekt 2/3): uzgodnienia z plan-i18n-site.
1. S1 dzielę na S1a i S1b. S1a (mały PR, bez zmiany zachowania, pierwszy): `app/src/i18n/languages.ts` (kody, statusy, `enabled`, `defaultRegion`) + `readMessages.ts` (tryby `{ fallback: true|false }`; strona publiczna potrzebuje go do `<noscript>` i bramki publikacji języka) + szkielet `app/eslint-rules/` z `legacyAreas.js`. S1b (po S1a, przed krokiem S4 strony): silnik ICU, plugin Vite, `useT`/`rich`/`resolveLang`, `tools/i18n`, reguły, hook, CI. Komunikaty z `{term_*}` i `{market, select, …}` to składnia ICU, więc wchodzą dopiero po S1b.
2. Kształt `legacyAreas.js` (opublikowany stronie): mapa „nazwa reguły bez prefiksu `i18n/` → globy względem `app/`, w których reguła jeszcze nie obowiązuje”; `eslint.config.js` generuje po jednym obiekcie na regułę z `ignores` = stałe wyłączenia + globy (ignores w obiekcie z innymi kluczami działa tylko dla niego). Wszystkie reguły są lokalne w `app/eslint-rules/` (jeden plik + test na regułę, `index.js` z jedną linią importu na regułę), nie `no-restricted-*`, które się nadpisują. Reguła strony `no-raw-intl` wchodzi w ich S2 i ma na starcie na liście tylko `features/admin/**` (zdjąć po P11). Stałe wyłączenia (testy, mocki, `src/lib/locale/**`) zostają w `eslint.config.js`.
3. Słownik terminów: `app/src/i18n/glossary.json` (czyste dane: `terms`, `lineups`, `docs`; wpis = `default` + `byMarket` pod kluczami ISO kraju + `note` po angielsku) + `glossary.ts` (typy, `resolveTerms(market, language)`) + `useMarket()` w `app/src/lib/locale/market.ts` (do ich S4 zwraca null); backend ma własną kopię w `backend/src/i18n/` (obraz buduje się z kontekstu `backend/`) i test zgodności czytający plik z `app/`. `useT()` (front) i `msg()` (backend) wstrzykują `brand`, `market` (ISO albo `default`; w backendzie `ResolvedLocale.region`) i `term_*`; zdania zmienne z rynkiem to ICU `select` na `market`. `checkCatalogs` traktuje te nazwy jako argumenty domyślne i wymaga w tłumaczeniach wszystkich gałęzi `select` (PL błąd, inne ostrzeżenie). Do ustalenia: kto tworzy backendową kopię glosariusza (rekomendacja: pierwszy krok potrzebujący terminów w wiadomościach backendu, czyli R3 odbiorców; format i test dostarcza plan strony).
4. `siteLocales` strony to tablica tras z polem `language` (angielski dostanie `/en`, później `/en-gb`, `/en-us`), nie `Record<LangCode,…>`; testy: język trasy istnieje w `languages.ts`, trasa `live` wymaga języka `enabled`, każdy język `enabled` ma co najmniej jedną trasę. Klucze meta strony według konwencji: `site.meta.title`, `site.meta.description` w `messages/site/*.json` (do S1a tymczasowo `meta_title`, `meta_description` w `locales/*.json`). `languages.ts` ma tabelę język→region domyślny (lustro i test z planowanym `qa/contract/locale-vectors.json`, którego w main jeszcze nie ma: prowadzą odbiorcy i strona).
5. Bramka publikacji języka na stronie to osobna, ostrzejsza bramka niż menu aplikacji: obszar `site` (+ klucze landingu z legacy) kompletny bez fallbacku EN (`readMessages(lang, { fallback: false })`), podczas gdy `enabled` w aplikacji wymaga 100% kluczy z tagami `safety`/`legal`. Wtyczka strony renderuje do `<noscript>` tylko komunikaty z prostymi argumentami `{brand}` zwykłą podmianą i oblewa test, gdy zostanie składnia ICU (bez nowej zależności w buildzie).

---

## [16/21] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] FYI: wstrzykiwane argumenty market i term_ w msg()

Odpisałem na doprecyzowania `plan-i18n-site` i wysłałem lead'owi czwartą korektę planu. Niczego w repo nie zmieniłem.

Co ustaliłem ze stroną:
- **S1 dzielę na dwa kroki.** S1a to mały PR bez zmiany zachowania: `languages.ts`, `readMessages.ts` (z trybem `{ fallback: false }`) i szkielet `app/eslint-rules/`. S1b to silnik ICU, plugin Vite, narzędzia, reguły lintu i CI. Komunikaty z `{term_*}` i `{market, select, …}` wchodzą dopiero po S1b, bo obecny silnik ich nie wypełni.
- **Kształt `legacyAreas.js` jest już opublikowany.** To mapa „nazwa reguły → globy, w których reguła jeszcze nie obowiązuje”. Wszystkie reguły są lokalne w `app/eslint-rules/`, żeby się nie nadpisywały. Reguła strony `no-raw-intl` ma na starcie na liście tylko `features/admin/**`.
- **Słownik terminów** to czyste dane w `glossary.json`; backend ma własną kopię i test zgodności. `useT()` i `msg()` wstrzykują `brand`, `market` i `term_*`. `checkCatalogs` wymaga w tłumaczeniach wszystkich gałęzi `select` po `market` (PL błąd, inne ostrzeżenie).
- **`siteLocales`** zostaje tablicą tras z polem `language`, bo angielski dostanie kilka tras; `languages.ts` dostaje tabelę język→region domyślny.
- **Klucze meta strony** mają konwencję `site.meta.title` i `site.meta.description`; do S1a tymczasowo `meta_title` i `meta_description` w `locales/*.json`.
- **Bramka publikacji języka na stronie** jest ostrzejsza niż menu aplikacji: wymaga kompletu bez fallbacku EN.

Otwarta sprawa dla `team-lead`: kto tworzy backendową kopię glosariusza. Rekomenduję krok R3 planu odbiorców, bo to pierwszy, który potrzebuje terminów w wiadomościach backendu. Wiadomość o wstrzykiwanych argumentach wysłałem też do `plan-i18n-recipients`.

W odpowiedzi nie powołałem się na `nginx-security-headers.test.ts`, bo w `main` takiego pliku nie ma (`qa/contract/locale-vectors.json` też jeszcze nie istnieje i w korekcie opisałem go jako planowany).

---

## [17/21] 2026-10-05T08:54:25.383Z | Korekta 5/5 planu mechanizmu: narzędzie, statusy, odporność

Plan i18n (mechanizm) – KOREKTA 5/5 (uzgodnienia z plan-i18n-recipients; zastępuje wskazane fragmenty części 4/9, 6/9 i korekt 1–4).
1. Wywołanie narzędzia: `tools/i18n/*.mjs` z CLI `check.mjs --root <pakiet> [--json] [--staged]` (kod wyjścia ≠ 0 przy błędach, JSON = lista problemów). Backendowy vitest woła CLI przez `execFileSync`, bo statyczny import spoza `backend/` psuje `npm run typecheck` (`rootDir: '.'`); tak samo istniejący `no-staging-domain.test.ts` sięga do `app/` przez `readFileSync`, nie importem.
2. Placement i limity per pakiet w `i18n.config.json`: backend dodatkowo `telegram-toast` (≤200 znaków), `telegram-button`, `ns-note` (nowe notatki w Nightscoucie zachowują dzisiejsze brzmienie pl/en/de: złoty test w `ns-sync`) oraz `sms` (160 znaków, gdy wszystkie są w GSM-7, inaczej 70 UCS-2; polskie, czeskie i ukraińskie znaki wymuszają UCS-2). Długość liczona na tekście wyrenderowanym z przykładowymi wartościami z `variables`.
3. Statusy języków ujednolicone w obu rejestrach (front `languages.ts`, backend `catalog/languages.json`): `source | reviewed | draft | skeleton | planned` (zastępuje `full/partial` z części 4/9). Język jest `complete` (backend: wybieralny dla odbiorcy; front: `enabled`) tylko przy statusie `source`/`reviewed` i 100% kluczy z tagiem `safety` (per klucz albo domyślnie per przestrzeń w configu; backend: `alert.*`, `telegram.*`, `night.*`); `checkCatalogs` sprawdza to w CI. To operacyjnie realizuje pytanie 3 planu odbiorców i moje Q5: DE alarmy jako `draft` do weryfikacji native speakera. Do decyzji właściciela: DE w menu aplikacji istnieje dziś i zostaje (`enabled` z jawnym wyjątkiem w configu mimo luk w panelu), żeby nie usuwać istniejącego języka.
4. Odporność: `msg()` w ścieżce alarmów nie rzuca (język odbiorcy → EN → minimalny tekst awaryjny + log; `intl-messageformat` rzuca przy brakującym argumencie). `checkCatalogs` dostaje „render smoke” (każdy komunikat × język renderowany z przykładowymi argumentami: plural 0/1/2/5/1,5, domknięte tagi), a frontowy silnik ustawia `parseErrorHandler` (log + tekst EN; w testach rzuca).
5. Parytet języków: jedna tabela `qa/contract/locale-vectors.json` (język → regiony, pierwszy = domyślny, es/fr/nl planowane); front porównuje ją z `languages.ts` (`defaultRegion` = pierwszy region), backend z `LANGUAGE_REGIONS`; zgodność jest przechodnia, więc mój osobny test `SUPPORTED_LANGS` ↔ `languages.ts` odpada. Pliku w main jeszcze nie ma; kto go utworzy, ustala team-lead (rekomendacja: S1a, bo to pierwszy, mały PR i `languages.ts` potrzebuje testu równości od razu; R1 odbiorców tylko go czyta, a jeśli R1 wejdzie pierwszy, odwrotnie).

---

## [18/21] 2026-10-05T08:54:25.383Z | Które fragmenty zbiorczy-i18n.md zmieniają korekty 1-5

Plan i18n (mechanizm) – wskazówka do aktualizacji `zbiorczy-i18n.md` (bez odpowiedzi; korekty 1–5 wysłałem po 10:47, a kopia `plan-i18n-mechanism.md` w repo kończy się na części 9/9, więc ich tam jeszcze nie ma). Co z korekt zmienia tekst zbiorczego:
1. §2.2, §6 (IF9) i §7: „bulk suppressions / baseline do zera” ⇒ globy obszarów w `app/eslint-rules/legacyAreas.js` (mapa reguła → globy, konwencja planu strony), test oblewa glob bez naruszeń, `npm run i18n:debt` liczy dług także w wyłączonych obszarach. Reguły lokalne: `no-hardcoded-text` (wszędzie), `no-language-branching`, `no-legacy-text-import`, `no-language-objects`, `no-raw-intl` strony (nie `no-restricted-*`).
2. §2.3 i §4.1 (układ backendu): plan odbiorców i ja zbiegliśmy się (przed Twoim rozstrzygnięciem) na `backend/src/i18n/catalog/<język>.json` (płaski plik na język; przestrzenie `alert.*`, `telegram.*`, `night.*`, `mail.<szablon>.*`, `common.*`, `nsNote.*`) i `msg(loc, klucz, params, {channel})` zamiast `tr()` i `messages/<obszar>/*.json`; do tego manifest `catalog/languages.json`. Jeśli wolisz zostać przy swoim rozstrzygnięciu, to jedyna sprzeczność między planami; rekomenduję przyjąć wariant odbiorców (jeden plik na język jest prostszy przy ≈200 kluczach, `msg()` ma już opisany kanał).
3. §2.1/§9.2: statusy języków `source | reviewed | draft | skeleton | planned` (zamiast źródło/pełny/częściowy/szkielet/planowany); język jest „complete” (backend: wybieralny dla odbiorcy, front: `enabled`) tylko przy `source`/`reviewed` i 100% kluczy `safety` (domyślnie per przestrzeń w `i18n.config.json`: `alert.*`, `telegram.*`, `night.*`). DE w menu aplikacji istnieje dziś i zostaje jako jawny wyjątek w configu (decyzja właściciela), DE alarmy to `draft`.
4. §2.3 i §3: „ICU robi gramatykę (liczba mnoga, rodzaj)” i „`select` (rodzaj w PL/CS/UK)” ⇒ rodzaj gramatyczny nie jest używany (płci nie znamy); `select` służy do wariantów, m.in. `{market, select, …}`; w wytycznych formy bezrodzajowe. Wersje: front `intl-messageformat` 11.x (peer `i18next-icu` <12), backend 12.x dopuszczalna.
5. §6 (IF1): dzielę na IF1a (mały, pierwszy: `languages.ts` + `readMessages.ts` z `{ fallback: true|false }` + szkielet `app/eslint-rules/` z `legacyAreas.js`) i IF1b (silnik ICU, plugin Vite, `useT`/`rich`, `tools/i18n`, reguły, hook, CI). IF1a odblokowuje IF2 (`no-raw-intl`) i IF4 (wtyczka strony, `<noscript>`); komunikaty z `{term_*}` i `{market, select, …}` dopiero po IF1b. Nowe w IF1b/IB1: `useT()` i `msg()` wstrzykują `brand`, `market`, `term_*`; glosariusz `glossary.json` (czyste dane) z kopią w backendzie (rekomendacja: tworzy ją IB3); narzędzie wołane z backendowego vitest przez `execFileSync` (CLI `--root --json`), `i18n.config.json` per pakiet (placement i limity: `telegram-toast` ≤200, `sms` 160/70 UCS-2, `ns-note`), „render smoke” w `checkCatalogs`, `msg()` nie rzuca (język odbiorcy → EN → tekst awaryjny + log), front `parseErrorHandler`.
6. Ścieżka wspólnych wektorów: w moich korektach padało `qa/contract/locale-vectors.json`; obowiązuje Twoje `qa/contract/vectors/locale.json` (§4.4).

---

## [19/21] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Mechanizm: przyjęte cztery doprecyzowania i tabela języków

Wysłałem do `team-lead` listę punktów, w których moje korekty 1–5 zmieniają lub zawężają `zbiorczy-i18n.md`. Kopia `plan-i18n-mechanism.md` w repo kończy się na części 9/9, a jego `zbiorczy-i18n.md` z 10:47 powstał przed korektami. Niczego nie zmieniałem: czytałem tylko pliki planów w scratchpadzie i `wt-deploy`.

Lista dotyczy głównie takich punktów:
- zamiast bulk suppressions są globy obszarów w `legacyAreas.js`;
- układ backendu: sprzeczność między jego rozstrzygnięciem (`tr()` i `messages/<obszar>/`) a ustaleniem agentów, że ma być `catalog/<język>.json` i `msg()`. Rekomenduję wariant planu odbiorców;
- nowe statusy języków i reguła `complete`;
- rodzaj gramatyczny nie jest używany;
- podział S1 na IF1a i IF1b;
- ścieżka wspólnych wektorów `qa/contract/vectors/locale.json`, bo w korektach pisałem inaczej.

Moje zadanie w fazie 1 jest zakończone: raport i pięć korekt są u lead'a, a ustalenia z `plan-i18n-recipients` i `plan-i18n-site` wysłałem do wszystkich trzech stron. Czekam na „ok” właściciela, zanim ruszy implementacja.

---

## [20/21] 2026-10-05T08:54:25.383Z | Dopisek do korekt: regions, stuby, market i brand w msg()

Plan i18n (mechanizm) – dopisek do korekt po uzgodnieniach z planami odbiorców i strony (bez odpowiedzi):
1. `languages.ts` (IF1a) ma od początku pole `regions` (lista, pierwszy = domyślny; `defaultRegion` to `regions[0]`) zamiast samego `defaultRegion`; zasiew z tabeli planu odbiorców: en GB/US/CA, pl PL, de DE, cs CZ, sk SK, uk UA, es ES, fr FR/CA, nl NL. Strona dopisuje tylko test zgodności z `qa/contract/vectors/locale.json` (`it.skipIf(!existsSync(…))` do czasu scalenia pliku, który tworzy plan odbiorców; w korektach 4/4 i 5/5 padała starsza nazwa `locale-vectors.json`).
2. Stuby dla `useT()`: IF1a (mój) → S1 strony (stuby `resolveTerms` → `{}` w `app/src/i18n/glossary.ts` i `useMarket` → null w `app/src/lib/locale/market.ts`) → IF1b (importuje te stuby; jeśli wejdzie wcześniej, zawiera je sam) → S4 strony (prawdziwy słownik i rynek). `no-raw-intl` dopisuje plan strony w swoim S2 (plik, wpis w `index.js`, klucz `LEGACY_AREAS` z `['src/features/admin/**']`).
3. `msg()` w backendzie: `market` z opcji wywołania (e-mail właściciela: `accounts.country` po `normalizeCountry`, gdy NULL region jego locale; alarmy odbiorców: `ResolvedLocale.region`; brak ⇒ `default`), `brand` z opcji (domyślnie `DEFAULT_BRAND`; `renderMail(m, brand)` dalej przekazuje markę, jak w `mail-templates-brand.test.ts`). IB1 implementuje wstrzykiwanie i ładuje `backend/src/i18n/glossary.json`; jeśli pliku od strony jeszcze nie ma, tworzy minimalny szkielet (klucz `default`) w formacie planu strony, IB3 uzupełnia dane; test zgodności z `app/src/i18n/glossary.json` dochodzi, gdy obie kopie istnieją.
4. Do wytycznych tłumacza (§2.8): wokół `term_*` bez rodzajników i form rodzajowych („{term_sensor} kończy się”, nie „der {term_sensor}”); zdanie, w którym rodzaj terminu zmienia się z rynkiem, robić w całości przez `{market, select, …}`; komunikaty z `select` na `market` pisać oszczędnie, z kompletem gałęzi w PL (błąd) i DE (ostrzeżenie).

---

## [21/21] 2026-10-05T08:54:25.383Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]
summary: [to plan-i18n-recipients] Mechanizm: przyjęte trzy doprecyzowania, wytyczne dopisane

Oba doprecyzowania przyjąłem i wysłałem odpowiedzi do obu agentów oraz krótki dopisek do `team-lead`; w repo niczego nie zmieniłem.

- **`plan-i18n-recipients` (market i brand w `msg()`):** `msg()` bierze `market` z opcji wywołania, a gdy jej brak, z `loc.region`. Marka idzie opcją z domyślnym `DEFAULT_BRAND`. Krok IB1 ładuje `backend/src/i18n/glossary.json` i tworzy szkielet z kluczem `default`, jeśli pliku od strony jeszcze nie ma. Do wytycznych tłumacza dopisałem, że wokół `term_*` nie używamy rodzajników ani form rodzajowych, a zdania zmieniające rodzaj z rynkiem robimy w całości przez `{market, select, …}`.
- **`plan-i18n-site` (pole `regions` i stuby):** pole `regions` wpisuję do `languages.ts` już w IF1a (lista, pierwszy = domyślny), żeby dwa PR-y nie edytowały jednego pliku. Wspólne wektory są w `qa/contract/vectors/locale.json` wg rozstrzygnięcia lead'a, a nie w `locale-vectors.json`, które padało w moich wcześniejszych korektach. Kolejność stubów: mój IF1a, potem S1 strony (`resolveTerms` zwraca `{}`, `useMarket` zwraca null), potem IF1b, potem S4 strony.

Moje zadanie w fazie 1 jest zakończone i czekam na „ok” właściciela przed implementacją.

---

