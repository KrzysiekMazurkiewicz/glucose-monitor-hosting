# Porządek P1 ↔ i18n: co jest w dwóch miejscach i jak to sprowadzić do jednego (analiza `qa-p1`, 5.10.2026)

Zlecenie właściciela (5.10.2026 ok. 13:40): przed wdrożeniem P1 ma nie być tego samego w dwóch miejscach. Ten plik jest wejściem dla agenta `i18n-p1-reconcile` (po scaleniu P1) i dla korekty planu IF2/IF4/IF6 w `zbiorczy-i18n.md`. Stan: P1 (druga sesja, gałąź `claude/amazing-feynman-x3q043`, ref `claude/p1-on-main`) dostał raport QA z 17 ustaleniami; paczka poprawek F1–F16 jest robiona na `claude/p1-fixes`; dopiero po jej scaleniu startuje refaktor opisany niżej. `origin/main` ma już IF1a (rejestr języków `app/src/i18n/languages.ts`, `readMessages.ts`, wektory `qa/contract/vectors/locale.json`) i RL1.

## 1. Co P1 już pokrywa z planu i18n
- **IF2 (rdzeń locale, rynek):** `features/landing/market.ts` (rynek z kraju, `normalizeCountry`, `countryFromLanguage`, `currencyForCountry`, przykłady glikemii), `marketStore.ts` (`gh-country`, `?country=`), `useMarket.ts` (ta sama nazwa co stub `useMarket()` w `lib/locale/market.ts` z planu, ale inny kontrakt: `useMarket(suggested) → {market, chosen, setCountry}`), `config.ts` (`siteUrl`, `launched`, `demoInstanceHost`).
- **IF4 (strona publiczna):** `seo/publicRoutes.ts` (lista języków, strony, `alternatesOf`, `sitemapXml`, `robotsTxt`, `splitLangPrefix`, `withLang`), `seo/sitemapPlugin.ts` (zalążek `siteShells()`: ten sam hook `generateBundle`, te same pliki, bez `pl|en|de/index.html`), `seo/useSeo.ts` (canonical i hreflang w runtime; plan: statyczny HTML w shellach, `Layout` zdejmuje je z tras aplikacji i daje `noindex`), `router.tsx` (`:lang` + `LangScope`), `LanguageMenu` (nawigacja po prefiksie), `Footer` (link migracji, `Disclaimer`).
- **IF6 (rynek i słownik):** `market.devices` odpowiada `lineup`, `schoolDoc` i klucze `ls_*` odpowiadają `doc`; natomiast `region`, `disclaimer`, `taxRule`, `euOnly` to REGION (model regionów), a `channel` to kanały P15, nie słownik rynku.

## 2. Gdzie P1 koliduje z `languages.ts` i z planem
- **Trzy listy języków:** `SEO_LANGS` (`publicRoutes.ts`), `ACTIVE_LANGS`/`config.langs` (używane przez `isLang` w `LangScope` i `LanguageMenu`) i rejestr `languages.ts`. Plan: rejestr plus tabela tras `siteLocales`.
- **Niemiecki:** rejestr ma `draft`, więc `enabled = false` i DE zniknie z `LanguageMenu` (jeden komponent w `Header` i `PanelHeader`), a `/de`, `/de/migrate` i hreflang `de` zostają. Przełącznik strony musi czytać `siteLocales` (kompletność obszaru `site`), przełącznik panelu `enabled`; inaczej odwiedzający na `/de` nie wróci do DE. `languages.test.ts` („registry vs config.langs”) przechodzi, dopóki `config.langs` istnieje; po jego usunięciu muszą być już przepięte `LangScope` i `SEO_LANGS`.
- **`og:locale`** (`useSeo.ts`) i `config.langs[].locale` powielają `regions[0]` rejestru.
- **Nazwy:** `VITE_SITE_URL` (P1) kontra plan `VITE_SITE_ORIGIN` + `VITE_SITE_INDEXABLE` (domyślnie false); klucze meta `seo_home_*`/`seo_mig_*` kontra `site.meta.*`; `useMarket` P1 kontra `useMarket` IF2/IF6.
- **Rynek:** plan mówi „nigdy z IP”, P1 bierze `CF-IPCountry` (decyzja lidera: na adresie z prefiksem języka o jednym regionie rynek = ten region; IP tylko jako domyślna wartość pickera na `/en`). Backendowe `suggestedCountry` w `GET /v1/plans` dubluje `GET /v1/country/hint` z RL2 (inny `normalizeCountry`: RL2 mapuje UK→GB i odrzuca XX/T1/ZZ). Region danych `us-east` na sztywno w `market.ts` dubluje `region_countries` z RL1 (dziś zgodne: US, CA).
- **Brak `negotiateRootLocale()`:** u P1 `/` pokazuje wykryty język; plan: `replaceState` na adres języka, `/` ma treść i canonical `/en`, `x-default` → `/en`.
- **IF1b/IF3:** P1 dodaje ok. 15 literałów w JSX (`3 h`, `GMI`, `QR`, godziny w makiecie) i surowy `Intl.NumberFormat` w `market.ts`: reguły `no-hardcoded-text` i `no-raw-intl` je złapią (dopisać `features/landing/**` do `legacyAreas`).

## 3. Stan docelowy (domyślnie, zgodnie ze STATUS: rejestr = źródło języków i regionów)
- **Zostaje jako jądro IF4:** czyste funkcje `publicRoutes.ts` (z testami), `sitemapPlugin` (do rozbudowy do `siteShells()`), `useSeo` (fallback runtime), `LangScope` i `LanguageMenu.pick`; testy `Landing.test.tsx` i e2e `landing-markets` jako siatka bezpieczeństwa refaktoru.
- **`SEO_LANGS` i `isLang` w `LangScope`** z `siteLocales` (odwołanie do `languages.ts`); `og:locale` z `${code}-${regions[0]}`.
- **`market.ts` rozbić:** rozstrzyganie rynku → `lib/locale/market.ts`; fakty rynku → słownik (`devices` → `lineup`, `schoolDoc` → `doc`); `region`, `disclaimer`, `taxRule`, `euOnly` z profilu regionu (RL2), nie z listy US/CA w kodzie; `exampleGlucose` → `formats.glucose` + `defaultUnitFor` z planu jednostek (UA mmol/L, DE „pytanie”); jedna stała 18,01559 (po UF1 z `lib/glucose`).
- **Jedno źródło podpowiedzi kraju:** RL2 `GET /v1/country/hint` albo `suggestedCountry`, nie oba (po RL2 funkcja wspólna w `domain/country.ts`).
- **`07-front.sh`:** poprawka wykluczenia `index.html` po nazwie dopiero z IF4 (strony `pl/index.html` złamią dziś kroki 3–4).

## 4. Kolejność
1. Poprawki F1–F16 w P1 (`claude/p1-fixes`, agent `qa-p1`) → testy (front lokalnie, backend celowany na QNAP-ie) → scalenie P1.
2. Agent `i18n-p1-reconcile`: refaktor z pkt 3 bez zmiany zachowania strony; przed wdrożeniem P1.
3. Dopiero potem IF2 ‖ IF4/IF6 liczone od tego stanu; plan w `zbiorczy-i18n.md` skorygowany o to, co P1 już zrobił (IF4 sprowadza się do prerenderu shelli, negocjacji korzenia, przełącznika i dokumentów hostów; IF2/IF6 do przeniesienia rynku i słownika).
