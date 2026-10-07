# Audyt 2026-10-07 – X-KNOWLEDGE: Przekrój: zdublowana wiedza i założenia jednego rynku

Raport cząstkowy. Zbiorczy raport: [AUDIT-2026-10-07.md](../AUDIT-2026-10-07.md). Kod: `main` 84dbf71.

Przeczytane w całości: 73 plików. Ustalenia: 15 (odrzucone przy weryfikacji: 0).

## Etap 1 – inwentaryzacja obszaru

## X-KNOWLEDGE – inwentaryzacja (stan 84dbf71)

### Fakty liczbowe przekroju
- Trasy: `backend/openapi.yaml` 141 ścieżek / 168 operacji = 168 tras Fastify (porównanie skryptem: 0 różnic w obie strony; pilnuje `backend/test/integration/schema.test.ts:78`).
- Migracje: 42 pliki 001–044; brak numerów 034, 038, 039, 040 (038/039 zarezerwowane w `037_regions.sql:3-4`, 034 i 040 bez opisu); podwójne prefiksy 012 i 018 jako wyjątki w `test/unit/migrations-naming.test.ts`.
- Zmienne środowiskowe backendu: 143 klucze w schemacie `backend/src/config.ts:230-470`.
- Teksty UI: 3 katalogi i18next (`app/src/i18n/locales/{pl,en,de}.json`, po 1375 kluczy) oraz 20 modułów TS z tekstami poza i18next (`*Text.ts`, `text.ts`, `previews/text.ts`, `consoleText.ts`, `backupReadinessText.ts`): 6616 linii. Backend: 74 linie z polskimi literałami w `mail-templates.ts`, 55 w `alerts.ts`.
- Kody błędów: backend rzuca 126 różnych `code`; front `ProblemCode` ma 131; 4 kodów backendu nie ma w `ProblemCode` (`not_ready`, `recipients_follow_account`, `aaps_build_not_entitled`, `push_endpoint_conflict`); 26 kodów z `ProblemCode` nie ma klucza `problem_<code>` (24 bez żadnej obsługi w ekranach).

### Tabela modułów
| plik | za co odpowiada | linie | testy | zależności |
|---|---|---|---|---|
| backend/src/domain/glucose-units.ts | stała 18,01559, toDisplay/fromDisplay, formatGlucoseShort | 47 | unit/glucose-units.test.ts, unit/units-one-constant.test.ts, unit/no-hardcoded-units.test.ts, unit/i18n-format.test.ts | alerts, shifts, meds, glucose, ns-sync, journal, i18n/format |
| backend/src/domain/glycemia-defs.ts | progi 54/70/180/250, zakresy pól, reportBands | 88 | unit/glycemia-defs.test.ts, helpers/unit-vectors.ts → qa/contract/vectors/units.json | tylko dane; walidatory mają własne literały |
| backend/src/domain/country.ts | 249 kodów ISO + XK, normalizeCountry, countryHint | 84 | unit/country.test.ts, unit/currency-vectors.test.ts | plans.suggestCurrency, regions, locale-prefs, account-country |
| backend/src/domain/regions.ts | typy rejestru, resolveRegion | 82 | unit/regions.test.ts, integration/server-registry.test.ts | migracja 037 |
| backend/src/domain/region-rules.ts | flagi funkcji per region (aaps_build) | 38 | unit/region-rules.test.ts, integration/region-aaps.test.ts | region-features.ts |
| backend/src/i18n/languages.ts + catalog/languages.json | rejestr języków (lustro frontu), „kompletność” | 75+14 | unit/i18n-languages.test.ts, i18n-catalogs.test.ts, i18n-registration.test.ts | qa/contract/vectors/locale.json |
| backend/src/i18n/locale.ts, locale-prefs.ts | tag, resolveLocale, język nowego konta | 185+110 | unit/i18n-locale.test.ts, i18n-registration.test.ts, integration/account-locale.test.ts | schemas.ts, auth/public, account-locale |
| backend/src/i18n/zone.ts | FALLBACK_ZONE, pickZone, personZone | 54 | unit/i18n-zone.test.ts | używane tylko isValidZone (schemas, glucose, format) |
| backend/src/i18n/format.ts, messages.ts, catalogs.ts, glossary.ts, catalog/*.json | format liczb/czasu/glikemii, msg() ICU; katalog en ma 1 klucz (common.days) | 171+333+50+57+~30 | unit/i18n-format, i18n-messages, i18n-catalogs, i18n-glossary | brak użycia w kodzie produkcyjnym |
| backend/src/services/alerts.ts | silnik i TEKSTY alarmów (pl/en), Telegram, SMS, push, e-mail | 1960 | unit/alerts, alert-channels, units-one-constant, glycemia-defs; integration/alert-channels*, alert-delivery, shifts-share, modes, onboarding | glucose-units, shifts, alert-channels, outbox |
| backend/src/services/shifts.ts | dyżury, raport z nocy (pl/en) | 357 | unit/shifts.test.ts, unit/units-one-constant.test.ts, integration/shifts-share.test.ts | alerts.notifyRecipients |
| backend/src/infra/mail-templates.ts | 20 szablonów maili pl/en | 204 | unit/mail-templates-brand, host-backup, resend-mailer; integration/alert-delivery, grant-trial, host-backup-alert, domain-cutover | outbox, alerts.alertMailPayload |
| backend/src/services/account-locale.ts | GET/PUT /v1/me/locale | 103 | integration/account-locale.test.ts | front: brak portu |
| backend/src/services/account-country.ts | kraj konta, region_not_open, host↔region | 102 | integration/account-country.test.ts | regions.ts, customer.checkout |
| backend/src/services/regions.ts, region-features.ts, admin-regions.ts, live-subscriptions.ts | odczyt rejestru, bramka regionu, predykat „osoba widoczna” | 24+33+91+9 | integration/server-registry, unit/region-rules | — |
| backend/src/config.ts | 143 zmienne, marka, domyślne (AAPS TZ Warszawa, SMS per plan) | 901 | unit/brand-config, channel-config, push-config, production-config; integration/trust-proxy | wszystkie procesy |
| backend/src/services/instance-spec.ts | env kontenera NS (DISPLAY_UNITS, TIME_FORMAT 24) | 71 | testy runtime/docker-guard | ns-settings |
| backend/src/infra/stripe-provider.ts | sesje Checkout (bez podatku) | 124 | integration/stripe-mock.test.ts | customer.checkout |
| migracje 030, 037, 043 | ekrany planu, regiony, kanały alarmów | 53/81/132 | integration/plan-screens, migration-037, migration-043, migration-041-043 | seed.ts |
| app/src/lib/instanceSettings.ts | MMOL_TO_MGDL 18,01559, walidacja progów NS | 104 | lib/instanceSettings.test.ts, landing/market.test.ts | kreator, market.ts |
| app/src/api/medsRules.ts | MGDL_PER_MMOL 18,016 | 86 | lib/mmolConstant.test.ts, live/medsModel.test.ts | live/model.ts (MMOL), mock |
| app/src/features/account/live/model.ts | fmtValue/fmtDelta/statusOf (18,016; 70/180) | 330 | lib/mmolConstant.test.ts, live/live.test.tsx | Today, Reports, therapyDraft |
| app/src/features/account/live/AlertsPage.tsx | progi (/18), języki odbiorców | 734 | live/alerts.test.tsx, live/alertChannels.test.tsx | alertsText.ts |
| app/src/features/account/live/TeacherPage.tsx, modesModel.ts | fmtValue (/18) – też SharedViewPage; fmtGlucose (/18) | 133+85 | live/school.test.tsx, live/shifts-share.test.tsx, live/modesModel.test.ts | schoolText |
| app/src/features/landing/market.ts, countryHint.ts | rynek: waluta, jednostka, kanał, VAT, disclaimer, UE/EOG; podpowiedź kraju | 177+128 | landing/market.test.ts, currencyVectors.test.ts, alarmLanguages.test.ts, countryHint.test.ts | lib/countries, i18n/languages |
| app/src/lib/countries.ts, wizard/country.ts, CountryField.tsx | kody krajów (lustro), REGION_COUNTRIES, CLOSED_REGIONS | 76+33+90 | lib/countries.test.ts, wizard/Country.test.tsx | market.ts |
| app/src/i18n/languages.ts, index.ts | rejestr języków, ładowanie katalogów | 110+103 | i18n/languages.test.ts, localeVectors.test.ts, locales.test.ts | config.ts, seo |
| app/src/features/landing/legalReview.ts, Disclaimer.tsx, components/MedicalNotice.tsx, legal/LegalPage.tsx | klucze do przeglądu prawnika, zastrzeżenia | 37+24+13+59 | landing/legalReview.test.ts, legalReview.dom.test.tsx | locales |
| app/src/api/problem.ts, lib/i18nHelpers.ts, components/ProblemAlert.tsx | RFC 7807 → komunikat | 210+82+48 | i18n/locales.test.ts (ręczna lista 66 kodów) | locales problem_* |
| app/src/features/entitlements/screenCatalog.ts, landing/catalog.ts, admin/console/planFeatures.ts | ekrany jako funkcje planu | 106+88+102 | landing/catalog.test.ts, entitlements/access.test.ts | NAV_GROUPS; backend 030/seed.ts (bez testu krzyżowego) |
| app/src/config.ts | marka, domena, trialDays 14, termsVersion | 171 | – | i18n/languages |
| qa/contract/vectors/currency.json, units.json | wspólne wektory | 30/123 | currency: backend currency-vectors + app currencyVectors; units: TYLKO backend glucose-units.test.ts | – |

### Wiedza → miejsca → zgodne? → test
| wiedza | miejsca (plik:linia) | zgodne? | test pilnujący |
|---|---|---|---|
| przelicznik mg/dL↔mmol/L | backend domain/glucose-units.ts:15 (18,01559); app lib/instanceSettings.ts:12 (18,01559), landing/market.ts:162 (alias); app api/medsRules.ts:14 (18,016) → live/model.ts:31; app AlertsPage.tsx:60, TeacherPage.tsx:30, modesModel.ts:24 (/18); prototype/assets/view-order.js:29 (18,016) | NIE (3 wartości w app) | backend: units-one-constant, no-hardcoded-units; app: mmolConstant.test.ts zamraża stan (nie wymusza zgodności); units.json nie jest czytany przez front |
| progi 54/70/180/250 | glycemia-defs.ts:15; alerts.ts:51-53; glucose.ts:379,395; analysis.ts:102,147,230,283-311; shifts.ts:264-265,282,286; share.ts:143; school.ts:74-75; journal.ts:207; front live/model.ts:53-54, ReportsPage.tsx:189,230-239, TodayChart.tsx:97-98,195, SharedViewPage.tsx:162-167, shareText.ts:71-85, journalText.ts:31-102, previews/text.ts:39 | wartości tak, źródło wielokrotne | glycemia-defs.test.ts (RULE_DEFS, buildStats, school, therapy, meds, NS); analysis/shifts/share/front – brak |
| pasma raportu w mmol/L | backend glycemia-defs.ts:83-88 (10,1); front ReportsPage.tsx:184-190 (10,0–13,9) | NIE | glycemia-defs.test.ts tylko backend |
| domyślne progi NS 55/80/180/260 | backend ns-settings.ts:27; app lib/instanceSettings.ts:26; CONTRACT.md:138 | tak | zakresy: glycemia-defs.test.ts; domyślne – brak testu krzyżowego |
| kraj → waluta | backend plans.ts:20-36; app landing/market.ts:57-92 | tak | qa/contract/vectors/currency.json + oba testy |
| lista kodów krajów, normalizeCountry | backend domain/country.ts:12-54; app lib/countries.ts:5-55 | tak (lustro) | currencyVectors.test.ts (lista), country.test/countries.test osobno |
| kraj → region, status regionu | migracja 037:18-28 (DB); app lib/countries.ts:29,32 (status zaszyty); alert-channels.ts:63 (+1 → us-east); market.ts:73 | dziś tak; status regionu skopiowany | brak testu krzyżowego |
| kraj → jednostka | tylko app market.ts:65 (landing); kreator WizardContext.tsx:106 zawsze mg/dL | NIE (landing vs kreator) | market.test.ts (tylko landing) |
| UE / strefa euro / EOG | app market.ts:57-60; backend plans.ts:20-21 (EOG brak) | tak dla waluty | currency.json |
| rejestr języków | app i18n/languages.ts:28-39; backend catalog/languages.json; qa/contract/vectors/locale.json | tak | i18n-languages.test.ts, localeVectors.test.ts |
| języki odbiorców alarmów | AlertsPage.tsx:248-250; alerts.ts:307; alert-channels.ts:320 | między sobą tak; z rejestrem NIE (brak sk) i z renderowaniem NIE (tylko pl/en) | brak |
| język treści alarmów/maili/raportu | alerts.ts:169,173 + 12 kopii `startsWith('pl')`; mail-templates.ts:24,198; shifts.ts:278; ns-sync.ts:37-40 (pl/en/de); front market.ts:27 ALARM_LANGUAGES | opis frontu zgodny | alarmLanguages.test.ts (tylko front) |
| język NS / karty ICE | schemas.ts:67 (en,pl,de); ice.ts:35 (pl,en); types.ts:2353 | – | brak |
| strefa zastępcza Europe/Warsaw, 'UTC' = brak | zone.ts:12,39-44 (nieużywane przez serwisy); alerts.ts:314-315; shifts.ts:35; journal.ts:90; therapy.ts:91; ns-sync.ts:109; config.ts:438; app WizardContext.tsx:79; lib/buildWindow.ts:4 | wartość tak, 6 kopii logiki | i18n-zone.test.ts tylko zone.ts |
| kody błędów | backend ProblemError (126); app types.ts:57-212 (131); locales problem_* | NIE (4 + 26) | locales.test.ts:53 z ręczną listą |
| trasy API | openapi.yaml ↔ routes | tak (168/168) | schema.test.ts:78 |
| ekrany = funkcje planu | migracja 030:14-29; seed.ts:14-30; screenCatalog.ts:133-153; NAV_GROUPS; types.ts:282-285 | dziś tak | plan-screens.test (backend), catalog.test (front); brak testu front↔backend |
| nazwy planów | plans.ts:16, migracja 018:147-149, types PlanTier; alertsText.ts:97,255 („plan Rodzina/Family”) | NIE (alertsText) | brak |
| limit SMS per plan | config.ts:302 (klucz = id planu), alert-channels.ts:228-238 | tak dziś | push/channel-config tests |
| limity 20 odbiorców / 6 kanałów / 20 linków | alerts.ts:585-586; share.ts:26 (do UI przez maxLinks) | odbiorcy/kanały nieznane UI | brak komunikatu |
| „nie wyrób medyczny” | locales: beta_short, c_adult, faq_a2, ld_eu_h, m_foot, med_notice, terms_p5, disc_body (×3 jęz.); LEGAL_REVIEW_KEYS legalReview.ts:14-22 | tylko część na liście przeglądu | legalReview.dom.test.tsx |
| VAT | market.ts:106 + lx_* w locales; brak w stripe-provider.ts:69-87 | NIE | brak |
| progi w treści maili (20 min, 26 h) | mail-templates.ts:140,170-175 vs data-sources.ts:26, host-manifest.ts:10 | tak dziś (literały) | brak |
| retencja 60+14, trial 14 | config.ts:346-351, 018:20; mock seed.ts:16 (74); app config.ts:122 | tak | – |

### Założenia jednego rynku → miejsce → skutek przy nowym rynku
| założenie | miejsce | skutek |
|---|---|---|
| alarmy, Telegram, SMS, maile, raport tylko pl/en | alerts.ts:169-173, mail-templates.ts:24,198, shifts.ts:278 | DE/CZ/SK/UA/FR/ES/NL dostają angielski, także gdy UI pozwala wybrać język |
| strefa zastępcza Europe/Warsaw, 'UTC' ≡ brak | alerts.ts:315, shifts.ts:35, therapy.ts:91, journal.ts:90, ns-sync.ts:109 | osoba z UTC liczona w czasie PL (cisza, raport, profil NS) |
| brak UI zmiany języka i strefy konta | front nie woła /v1/me/locale (http.ts, ports.ts) | język i strefa zamrożone z rejestracji |
| jednostka domyślna mg/dL | WizardContext.tsx:106 | UK/CZ/SK/UA/NL muszą ręcznie zmienić |
| liczby progów mg/dL w tekstach | shifts.ts:286, journalText.ts:31, shareText.ts:76, AlertsPage.tsx:664 | rynki mmol widzą mieszane jednostki |
| Nightscout TIME_FORMAT 24, język NS en/pl/de | instance-spec.ts:40, schemas.ts:67 | US/UK 12 h nie domyślnie; CZ/SK/UA bez języka NS w kreatorze |
| karta ICE pl/en | ice.ts:35, types.ts:2353 | karta dla ratownika w DE/CZ/UA po angielsku |
| etykiety funkcji tylko PL/EN | migracja 018:8-9 (label_pl, label_en) | brak etykiet DE/CZ w API planów |
| ceny tylko EUR i PLN, brak GBP/CZK/UAH | seed.ts:7-11, plans.ts:13 | UK/UA/US widzą EUR (fallback) |
| brak VAT w płatności | stripe-provider.ts:69-87 | OSS niepoliczony, faktura bez VAT |
| jeden host na proces | customer.ts:245 (ctx.config.hostId), account-country.ts:37-44 | region bez serwera = 409 region_not_open (bezpieczne) |
| status regionu zaszyty we froncie | lib/countries.ts:32 | otwarcie us-east wymaga buildu frontu |
| region odbiorcy SMS z prefiksu +1 | alert-channels.ts:63 | numery spoza +1 → nadawca eu-central |
| alert backupu hosta po polsku | backup/host-alert.ts:104 | admin nie-PL dostaje PL |
| daty w mailach w UTC | mail-templates.ts:19 | data dnia może różnić się od lokalnej w Ameryce |
| „nie wyrób medyczny” bez bramki rynku | Footer.tsx:67 (beta_short), StepAccount.tsx:163 (c_adult) | rynek US widzi oba sformułowania |

### Obietnice dokumentacji → kod → zgodne?
| obietnica | kod | zgodne? |
|---|---|---|
| zone.ts:11 „One constant instead of a copy of it in every service” | 5 kopii w serwisach (alerts.ts:315, shifts.ts:35, journal.ts:90, therapy.ts:91, ns-sync.ts:109) | NIE |
| backend/README.md:124 i18n „msg() (ICU) i katalogi” jako warstwa wiadomości | alarmy/maile/raport nie używają msg/format | NIE |
| i18n/languages.ts:3 „only a complete language is offered for alarms, the bot and e-mails” | alerts.ts:307, alert-channels.ts:320 przyjmują de/cs/uk | NIE |
| AlertsPage „Język alarmów: Deutsch/čeština/українська” | alerts.ts:173 → en | NIE |
| account-locale.ts:5, openapi `source` „wybór z ekranu ustawień (PUT /v1/me/locale)” | front bez ekranu i portu | NIE |
| units.json:6 „The front tests read the same file” | żaden test app | NIE |
| medsRules.ts:9-14 „the owner decides” | CONTRACT-DIFF §6.32: właściciel zdecydował 18,01559 (2026-10-05) | NIE |
| CONTRACT.md:222 „widok nauczyciela, alarmy i tryby dzielą przez 18” | AlertsPage.tsx:60, TeacherPage.tsx:30, modesModel.ts:24 | tak (opis długu) |
| locales.test.ts:53 „every ProblemCode … has a translated message” | 26 kodów bez klucza | NIE |
| market.ts:17-19, Landing.tsx:199-200, app/README.md:80 „push i SMS gdy powstaną” | P15 wdrożone (alerts.ts:66-74) | NIE |
| app/README.md:6 „Nothing in this app is real” | produkcja beta, Stripe | NIE |
| screenCatalog.ts:97-101 „screen_* rejected until the backend PR” | migracja 030 istnieje | NIE |
| alertsText.ts:97 „w planie Rodzina – eskalacja połączeniem (wkrótce)” | plany trial/standard/plus, brak połączeń | NIE |
| lx_eu „Ceny zawierają VAT dla klientów z UE” | brak podatku w Stripe | NIE (legalReview.ts:7 przyznaje) |
| backend/README.md:40 „Node ≥ 20” | package.json engines ≥24, Dockerfile node:24 | NIE |
| CONTRACT.md:3,5 ścieżka /workspace/ns-hosting, „Backend nie był zmieniany” | nieaktualne | NIE |
| ALERT-CHANNELS.md „dad in Germany in English” | alerts.ts:173 | tak |
| CONTRACT-DIFF.md nagłówek 141/168 | openapi | tak |
| mail „od ponad 20 minut”, „26 godzin” | data-sources.ts:26, host-manifest.ts:10 | tak (literał zdublowany) |
| poprzedni przegląd: data_region w INSERT INTO instances | customer.ts:243-245 | naprawione |
| poprzedni przegląd: predykat „żywe osoby” ×11, fmtG ×2, pathOf ×3, walidator strefy ×2 | live-subscriptions.ts, glucose-units.ts:45, schemas.ts:47 | naprawione (commit 3c30bd8) |
| poprzedni przegląd: 3 stałe mmol w app | jw. | NADAL (zamrożone testem) |
| poprzedni przegląd: agoText ×4 | admin/console/shared.tsx:140, live/model.ts:76, TeacherPage.tsx:33 | NADAL ×3 |
| poprzedni przegląd: US/CA→us-east ×3, normalizeCountry ×2 | jw. | NADAL (lustra) |
| poprzedni przegląd: waluta z IP | landing z rynku (PricingSection.tsx:78); kreator nadal z IP (PlanCards.tsx:39) | częściowo |
| poprzedni przegląd: puste eslint-rules | app/eslint-rules/index.js:8 | NADAL |

## Etap 2 – ustalenia

### AUD-067 · średnie · poprawność · Wybrany język alarmów odbiorcy (Deutsch, čeština, українська) jest zapisywany, ale alarmy wychodzą po angielsku
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#0`) · Status: potwierdzone
Miejsce: `backend/src/services/alerts.ts:307`

```
  locale: z.enum(['pl', 'en', 'de', 'cs', 'uk']).nullable().optional(),
```

**Scenariusz.** Polska rodzina dodaje w Powiadomieniach nianię z Ukrainy i wybiera „Język alarmów: українська” (AlertsPage.tsx:249-250, ten sam enum w alert-channels.ts:320). Backend przyjmuje wartość, ale każdy tekst alarmu wybiera język przez `o.locale?.startsWith('pl') ? 'pl' : 'en'` (alerts.ts:173, 236, 877, 902, 914, 1130). O 3:12 niania dostaje „🔴 [imię dziecka – zamaskowane]: 52 mg/dL ↘ – very low glucose” po angielsku, a w panelu dalej widać „українська”; nic tego nie loguje. Tak samo babcia w Niemczech z „Deutsch”. Odwrotnie: notki „X zajmuje się” i dopisek do kopii w Telegramie (alerts.ts:1551, 1709) idą w języku KONTA, więc odbiorca z własnym `en` dostaje polską linię pod angielskim alarmem. Lista odbiorców nie ma `sk`, choć rejestr ją ma, a languages.ts:3 obiecuje, że do alarmów oferowany jest tylko język kompletny.

**Propozycja.** Zawęzić enum i listę w AlertsPage do języków `complete` z rejestru (dziś en, pl) albo renderować alarmy przez msg() z przetłumaczonymi katalogami, a notki rodziny w języku odbiorcy. Szacunek: 3 h (zawężenie), 3–5 dni (katalogi alarmów).

**Test, którego brakuje.** Test integracyjny: PATCH /v1/me/alerts/recipients/{id} z locale 'uk' → 422 (albo alarm testowy zawiera tekst ukraiński); test frontu: opcje „Język alarmów” = języki `complete` z API.

**Weryfikacja.** Cytat jest w alerts.ts:307, ten sam enum w alert-channels.ts:320, a front oferuje te języki w AlertsPage.tsx:248-250 i 312-313. Każdy tekst wybiera jednak język przez `startsWith('pl') ? 'pl' : 'en'`: alerts.ts:173 (alertMessage), 208 (ruleLabel), 236, 877 (telegramBody), 902 (smsText), 914 (push), 1130, 1300. forRecipient (864-872) podstawia locale odbiorcy, więc 'uk' czy 'de' daje tekst angielski. Notki rodziny w telegramEdits (1551) i afterAction (1709) biorą log.locale, czyli a.locale konta (zapytanie 1472), więc odbiorca z własnym 'en' dostaje polską notkę. Rejestr catalog/languages.json ma sk, a enum odbiorcy nie, natomiast languages.ts:1-3 deklaruje, że do alarmów oferowany jest tylko język kompletny. Alarm dochodzi, ale w języku, którego odbiorca może nie rozumieć, więc waga średnia.

### AUD-049 · średnie · poprawność · Strefa 'UTC' wybrana w kreatorze jest traktowana jak brak strefy – alarmy, cisza, raport i profil NS liczone w czasie Warszawy
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#1`) · Status: potwierdzone
Miejsce: `backend/src/services/alerts.ts:314`

```
export const tzOf = (settings: Record<string, any> | null, accountTz: string | null) =>
  [settings?.timezone, accountTz].find((x) => typeof x === 'string' && x && x !== 'UTC') ?? 'Europe/Warsaw';
```

**Scenariusz.** Rodzina z Islandii albo użytkownik Firefoksa z resistFingerprinting (przeglądarka zgłasza UTC) przechodzi kreator: domyślna strefa to `resolvedOptions().timeZone` = 'UTC' (WizardContext.tsx:79), lista StepNightscout.tsx:26 też oferuje 'UTC'; signup i instancja dostają 'UTC'. Silnik pomija 'UTC' i bierze Europe/Warsaw: godziny ciszy 22:00–07:00 liczy w czasie PL (latem UTC+2), więc „wysoki” i przy muteLow „niski” są wyciszane od 20:00 do 05:00 czasu lokalnego, w Telegramie czas odczytu „03:12” zamiast „01:12”, raport z nocy (shifts.ts:35) i profil wysyłany do Nightscouta (therapy.ts:91, ns-sync.ts:109) w strefie Warszawy. Panel pokazuje „Strefa: Europe/Warsaw” i nie ma żadnego miejsca, żeby to zmienić (front nie woła PUT /v1/me/locale).

**Propozycja.** Rozróżnić „brak strefy” (NULL) od jawnego 'UTC', liczyć strefę jedną funkcją personZone z i18n/zone.ts we wszystkich serwisach i dodać w panelu edycję strefy. Szacunek: 1 dzień.

**Test, którego brakuje.** Test jednostkowy: tzOf({ timezone: 'UTC' }, 'UTC') === 'UTC'; test integracyjny: instancja z settings.timezone='UTC', zegar 20:30 UTC, reguła high → alarm nie jest wyciszony.

**Weryfikacja.** Cytat jest w alerts.ts:314-315. Kreator ustawia timeZone z resolvedOptions() (WizardContext.tsx:77-83, 114), a lista TZS w StepNightscout.tsx:26 zawiera 'UTC'. buildCheckout.ts:12 i 60 wysyłają tę wartość jako timezone konta i settings.timezone instancji, a schemas.ts:17 i 67 ją przyjmuje (isValidZone). Odrzucenie 'UTC' wynika z projektu: accounts.timezone ma DEFAULT 'UTC' (001_init.sql:15), a zone.ts:36-38 traktuje UTC jako „nikt nie podał”. W settings.timezone instancji jawne 'UTC' jest jednak nieodróżnialne od braku strefy. tzOf steruje ciszą nocną (alerts.ts:736 localClock), czasem w Telegramie (879) i notkami (1301, 1553). Tę samą logikę mają shifts.ts:35, journal.ts:90, therapy.ts:91 i share.ts:50. Front nie woła /v1/me/locale (brak w app/src), więc strefy nie da się poprawić. Scenariusz jest rzadki (Islandia, przeglądarka zgłaszająca UTC), więc waga średnia. Tekstu „Strefa: Europe/Warsaw” w panelu nie zweryfikowałem.

**To samo zgłoszono też w:** `F-CARE#19`

### AUD-146 · średnie · duplikacja · Trzy przeliczniki mmol/L w aplikacji (18,01559 / 18,016 / 18) – ten sam odczyt różni się na ekranach, decyzja 18,01559 niewdrożona
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#2`) · Status: potwierdzone
Miejsce: `app/src/features/account/live/TeacherPage.tsx:30`

```
  return units === 'mmol' ? `${new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mgdl / 18)} mmol/L` : `${mgdl} mg/dL`;
```

**Scenariusz.** Dziecko w mmol/L ma odczyt 181 mg/dL: Nightscout, alarm w Telegramie (backend 18,01559) i ekran Dziś (18,016, medsRules.ts:14 → model.ts:31) pokazują 10,0, a widok nauczycielki i link dla babci (SharedViewPage.tsx:12 importuje fmtValue z TeacherPage) pokazują 10,1. Próg alarmu 190 mg/dL w Powiadomieniach (AlertsPage.tsx:60, /18) to „10,6 mmol/L”, a Nightscout pokazuje 10,5; tryby (modesModel.ts:24) też /18. Wyliczenie: 38 z 381 wartości 20–400 mg/dL różni się o 0,1 między /18 a 18,01559; 345 mg/dL: 19,1 (18,016) vs 19,2. CONTRACT-DIFF §6.32 zapisuje decyzję właściciela (18,01559, 2026-10-05), a medsRules.ts:9-14 nadal mówi „the owner decides”; mmolConstant.test.ts:56-62 utrwala /18 w tych trzech plikach zamiast go usuwać, a komentarz units.json:6 („The front tests read the same file”) jest nieprawdziwy.

**Propozycja.** Jeden moduł lib/glucose z MGDL_PER_MMOL = 18,01559 i toDisplay jak w backendzie, wszystkie ekrany przez niego, test frontu na qa/contract/vectors/units.json. Szacunek: 1 dzień.

**Test, którego brakuje.** Test frontu czytający units.json: fmtValue, fmtThreshold, fmtGlucose i TeacherCard dla każdego mg/dL 20–600 dają to samo co tablica toDisplay.mmol.

**Weryfikacja.** Cytat jest w TeacherPage.tsx:30, a SharedViewPage.tsx:12 i SchoolPage.tsx:21 importują ten fmtValue. Dzielenie przez 18 jest też w AlertsPage.tsx:60 i modesModel.ts:24. Inne stałe: medsRules.ts:14 MGDL_PER_MMOL = 18.016 (przez model.ts:31 trafia na Dziś, Raporty, Dziennik i Terapię), a 18.01559 w instanceSettings.ts:12 i market.ts:162. Przeliczyłem: 38 z 381 wartości 20–400 mg/dL różni się o 0,1 między /18 a /18,01559; 181 daje 10,1 vs 10,0, 190 daje 10,6 vs 10,5, a 345 daje 19,1 (18,016) vs 19,2. CONTRACT-DIFF §6.32 zapisuje decyzję 18,01559 z 2026-10-05, a medsRules.ts:9-13 dalej mówi „the owner decides”. mmolConstant.test.ts:56-62 utrwala listę trzech plików z /18. Żaden test w app nie czyta units.json (grep pusty), więc komentarz units.json:6 jest nieprawdziwy.

### AUD-050 · średnie · poprawność · Raport z nocy, Dziennik, link dla babci i historia alarmów piszą progi i wartości w mg/dL bez względu na jednostkę osoby; raport ignoruje progi osoby
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#3`) · Status: potwierdzone
Miejsce: `backend/src/services/shifts.ts:286`

```
    pl ? `W zakresie 70–180: ${s.tir}%${s.lowMin ? ` · poniżej 70: ok. ${s.lowMin} min` : ''}.` : `In range 70–180: ${s.tir}%${s.lowMin ? ` · below 70: about ${s.lowMin} min` : ''}.`,
```

**Scenariusz.** Rodzina w mmol/L (CZ, SK, UK, UA) włącza raport z nocy. O 7:00 Telegram: „Minimum 3,4 mmol/L o 03:12 … W zakresie 70–180: 92% · poniżej 70: ok. 15 min” – liczby 70/180 bez jednostki obok wartości w mmol/L. „Noc spokojna” to stałe 70 i 250 (shifts.ts:264-265, 282), a nie próg niski osoby (np. 80 w regule alarmu). lowMin = liczba odczytów × 5 (shifts.ts:269), więc przy uploaderze co minutę (np. Juggluco) czas poniżej progu jest zawyżony pięciokrotnie. W panelu ta sama osoba widzi w Dzienniku „spadek poniżej 70” (journalText.ts:31), w linku dla babci pasma „W zakresie (70–180)” (shareText.ts:76), a w historii alarmów „Niski 64 mg/dL” (AlertsPage.tsx:664 zawsze dopisuje mg/dL).

**Propozycja.** Pisać progi przez formatGlucoseRange/formatGlucose w jednostce osoby, brać progi z reguł osoby albo z DEFAULT_THRESHOLDS_MGDL i liczyć minuty z odstępów między odczytami. Szacunek: 1 dzień.

**Test, którego brakuje.** Test jednostkowy nightLines({units:'mmol'}) nie zawiera '70–180', zawiera '3,9–10,0 mmol/L'; summarizeNight z odczytami co 1 min przez 15 min poniżej progu → lowMin = 15.

**Weryfikacja.** Cytat jest w shifts.ts:286. Wartości min/max/średnia idą przez formatGlucoseShort w jednostce osoby (282-285), ale progi 70–180 są wpisane na sztywno bez jednostki. „Spokojna noc” to stałe 70 i 250 (262-264, 280). lowMin = low * 5 (269) zakłada odczyty co 5 minut. Odczyty pochodzą z glucose_readings (shifts.ts:331-332), które archiveReadings (glucose.ts:1120-1127) wypełnia wszystkimi odczytami NS bez próbkowania (PK instance_id, at; 008_journal_reports.sql). Przy uploaderze co minutę czas poniżej 70 jest więc zawyżony pięciokrotnie. Front też pisze progi w mg/dL: journalText.ts:31 („spadek poniżej 70”), shareText.ts:76 (pasma 70–180) i AlertsPage.tsx:664 (zawsze „mg/dL”). Raport jest mylący, ale alarmów nie dotyczy, więc waga średnia.

### AUD-051 · średnie · poprawność · Brak w panelu zmiany języka konta i języka/jednostki odbiorcy po dodaniu, choć API to obsługuje – „Jak konto” wskazuje coś, czego nie widać ani nie da się zmienić
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#4`) · Status: potwierdzone-z-korektą
Miejsce: `app/src/features/account/live/AlertsPage.tsx:312`

```
            <option value="">{A.localeAccount}</option>
```

**Scenariusz.** Rodzic zakłada konto z angielskiej strony (accounts.locale = 'en', buildSignup.ts:11), potem przełącza panel na polski – LanguageMenu zmienia tylko localStorage (i18n/index.ts:206-211). Maile o płatności i usunięciu danych, e-mail alarmu właściciela, powitanie bota, raport z nocy i push właściciela dalej idą po angielsku. W Powiadomieniach domyślna opcja to „Jak konto”, ale języka konta nie ma gdzie zobaczyć ani zmienić: front nie ma portu GET/PUT /v1/me/locale (http.ts, ports.ts), choć account-locale.ts:4-5 i openapi (`source: user` = „wybór z ekranu ustawień”) opisują taki ekran. Odbiorcy po dodaniu nie da się zmienić języka ani jednostki: UI woła updateAlertRecipient tylko z `enabled` (AlertsPage.tsx:481). Ten sam brak blokuje poprawkę strefy konta.

**Propozycja.** Dodać ekran ustawień języka, formatu i strefy (GET/PUT /v1/me/locale z obsługą 409 recipients_follow_account) oraz edycję języka i jednostki odbiorcy. Szacunek: 1–2 dni.

**Test, którego brakuje.** Test e2e: zmiana języka w ustawieniach → PUT /v1/me/locale → kolejny e-mail i alarm testowy w nowym języku; test portu http: istnieje updateLocale.

**Weryfikacja.** Cytat jest w AlertsPage.tsx:312. Backend ma GET/PUT /v1/me/locale (routes/me.ts:80-81, account-locale.ts:1-8 opisuje ekran ustawień i 409 recipients_follow_account), a w app/src nie ma żadnego wywołania /me/locale. ports.ts:338 i http.ts:494 pozwalają zmienić locale i units odbiorcy, ale UI woła updateAlertRecipient tylko z { enabled } (AlertsPage.tsx:481). changeLang (i18n/index.ts:94-101) zapisuje język tylko w localStorage. Korekty: buildSignup jest w wizard/buildCheckout.ts:11, a nie w osobnym buildSignup.ts. i18n/index.ts ma 103 linie, więc odwołanie do 206-211 jest błędne; właściwe miejsce to 94-101.

### AUD-093 · średnie · dokumentacja sprzeczna z kodem · Warstwa i18n backendu (msg, format, zone, katalogi) nie jest używana przez alarmy, maile ani raport; dokumentacja twierdzi inaczej, a „kompletność” języka niczego nie znaczy
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#5`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/i18n/zone.ts:11`

```
/** Where an unknown zone goes: the zone of the first market. One constant instead of a copy of it in every service that picks a zone. */
export const FALLBACK_ZONE = 'Europe/Warsaw';
```

**Scenariusz.** Programista przygotowujący rynek CZ czyta backend/README.md:124 i languages.ts, ustawia cs na `reviewed` w catalog/languages.json. Ponieważ en.json ma tylko `common.days`, safetyKeys() jest puste i isLanguageComplete('cs') od razu zwraca true (languages.ts:66-70), więc API ogłasza cs jako kompletny dla alarmów, a żaden alarm, mail ani raport nie przechodzi przez msg() – teksty są w T(pl,en) w alerts.ts:169, mail-templates.ts:24, shifts.ts:278-290. Zmiana strefy zastępczej wymaga poprawek w 6 miejscach (alerts.ts:315, shifts.ts:35, journal.ts:90, therapy.ts:91, ns-sync.ts:109, zone.ts:12), mimo komentarza o jednej stałej.

**Propozycja.** Przepiąć alerts, shifts i mail-templates na msg()+formatGlucose/formatTime+personZone z katalogami zawierającymi klucze alert.*, albo do tego czasu poprawić README i komentarze oraz uznawać język za kompletny dopiero przy niepustej liście kluczy bezpieczeństwa. Szacunek: 3–5 dni (przepięcie), 2 h (dokumentacja i warunek kompletności).

**Test, którego brakuje.** Test, że safetyKeys(en) nie jest puste i że alerts.ts, shifts.ts, mail-templates.ts nie zawierają `startsWith('pl')` ani `?? 'Europe/Warsaw'`.

**Weryfikacja.** Cytat jest w zone.ts:11-12. Poza src/i18n nikt nie importuje FALLBACK_ZONE, pickZone ani messages/format. Serwisy importują tylko isValidZone, languages i locale-prefs, a alarmy, shifts i maile mają własne T(pl,en) i startsWith('pl'). en.json zawiera tylko common.days, więc safetyKeys() jest puste. isLanguageComplete (languages.ts:66-70) dla języka o statusie reviewed zwraca wtedy true, czyli warunek kompletności nic nie sprawdza. Korekty: backend/README.md ma 99 linii, więc linii 124 nie ma. Opis i18n jest w README.md:88 i jest ogólny („język i formaty wiadomości odbiorcy”), nie twierdzi wprost, że alarmy używają msg(); sprzeczność z kodem dotyczy głównie komentarzy zone.ts:11 i languages.ts:1-3. Kopii 'Europe/Warsaw' jest więcej niż 6: dochodzą share.ts:50, glucose.ts:920, aaps/service.ts:77 i admin-limits.ts:297.

### AUD-144 · średnie · testy · 24 kody błędów backendu kończą się komunikatem „Nieoczekiwany błąd. Spróbuj ponownie.”, a test twierdzi, że każdy kod ma tłumaczenie
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#7`) · Status: potwierdzone-z-korektą
Miejsce: `app/src/i18n/locales.test.ts:53`

```
  it('every ProblemCode the client can see has a translated message (no code falls back to "problem_unknown" in any language)', () => {
```

**Scenariusz.** Rodzic dodaje 21. odbiorcę alarmów → 409 recipient_limit_reached; ProblemAlert (lib/i18nHelpers.ts:32-35) nie znajduje `problem_recipient_limit_reached` i pokazuje „Nieoczekiwany błąd. Spróbuj ponownie.” – ponowienie nic nie da. To samo dla channel_limit_reached, push_not_configured, loop_detected i confirmation_required (wpis węglowodanów dla osoby z pętlą: zamiast „wpisz w aplikacji pętli” – ogólny błąd), too_many_questions, journal_at_out_of_range, meal_already_described, check_throttled, aaps_storage_full, aaps_key_*, promo_exists i innych (26 kodów bez klucza, obsłużone w ekranach tylko data_source_rejected i promo_invalid). Test na linii 54-61 sprawdza ręczną listę 66 kodów, nie typ ProblemCode; 4 kodów backendu nie ma w ProblemCode wcale.

**Propozycja.** Wprowadzić tablicę PROBLEM_CODES jako jedno źródło typu ProblemCode, iterować po niej w locales.test.ts i dopisać brakujące komunikaty pl/en/de. Szacunek: 3 h.

**Test, którego brakuje.** Test iterujący po PROBLEM_CODES (i po kodach z opisu Problem.code w openapi) wymaga problem_<code> w en, pl i de.

**Weryfikacja.** Cytat jest w locales.test.ts:53, a test sprawdza ręczną listę kodów z linii 54-61, nie typ ProblemCode. ProblemAlert (i18nHelpers.ts:32-35) dla brakującego klucza zwraca problem_unknown. Wyciągnąłem z backend/src wszystkie kody ProblemError (125) i sprawdziłem pl.json: bez klucza problem_* jest 29 kodów. Są wśród nich recipient_limit_reached (alerts.ts:592), channel_limit_reached, confirmation_required (therapy.ts:123), loop_detected, push_not_configured, too_many_questions, journal_at_out_of_range, meal_already_described, check_throttled, aaps_storage_full i aaps_key_*. Ekrany nie obsługują tych kodów osobno: poza mockiem grep w features nic nie zwraca. Korekta: liczby w tytule (24) i scenariuszu (26) się nie zgadzają; poprawnie jest 29, z czego kilka (promo_*, grant_not_found) to raczej kody panelu admina. Twierdzenia o 4 kodach spoza ProblemCode nie zweryfikowałem.

### AUD-214 · niskie · dokumentacja sprzeczna z kodem · Strona obiecuje „Ceny zawierają VAT dla klientów z UE”, a płatność nie nalicza ani nie zapisuje VAT (brak Stripe Tax, jedna cena EUR)
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#6`) · Status: potwierdzone-z-korektą · Waga zgłoszona: średnie
Miejsce: `app/src/i18n/locales/pl.json:742`

```
  "lx_eu": "Ceny zawierają VAT dla klientów z UE, jeśli dotyczy.",
```

**Scenariusz.** Klient z Niemiec płaci 3,49 EUR kartą. Sesja Checkout (stripe-provider.ts:69-79) nie ma automatic_tax ani tax_rates, więc faktura Stripe jest bez pozycji VAT, a cena jest identyczna dla Słowacji (23%) i Luksemburga (17%); rozliczenie OSS dzieje się poza systemem albo wcale. Tekst pod cennikiem (PricingSection.tsx:85) i legalReview.ts:7 („until P2 wires Stripe Tax”) wiedzą o tym, ale strona i tak twierdzi, że VAT jest w cenie. Przy wejściu na DE/CZ/SK problem rośnie z każdym klientem.

**Propozycja.** Włączyć Stripe Tax (automatic_tax, ceny brutto tax_behavior inclusive) w sesjach Checkout albo do tego czasu zmienić tekst lx_* w trzech językach po konsultacji z księgowym. Szacunek: 1 dzień + księgowy.

**Test, którego brakuje.** Test jednostkowy StripePaymentProvider na stripe-mock: parametry sesji subskrypcji zawierają automatic_tax.enabled = true; poprawności stawki nie da się testem – wymaga księgowego.

**Weryfikacja.** Cytat jest w pl.json:742, a en i de mają go w tej samej linii. stripe-provider.ts (sesje subskrypcji i płatności, ok. 60-85) nie ma automatic_tax ani tax_rates, jest tylko tax_id_collection dla karty (77). Tekst nie jest jednak wprost fałszywy: cena może być ceną brutto, a VAT rozliczany poza systemem, do tego jest zastrzeżenie „jeśli dotyczy”. Klucz jest na liście przeglądu prawnika (legalReview.ts:7 i 17, oznaczony data-legal-review w PricingSection.tsx:85, ścieżka features/pricing, nie landing). Przed startem obok jest napis pr_test_prices (PricingSection.tsx:86). Brak Stripe Tax to więc znany, oznaczony punkt na etapie bety, a nie ukryta sprzeczność. Ryzyko jest podatkowe, nie dotyczy usługi, więc waga niska.

### AUD-215 · niskie · poprawność · Etykiety pasm raportu w mmol/L nakładają się (10,0 w dwóch pasmach) – front liczy je sam zamiast z reportBands
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#8`) · Status: potwierdzone
Miejsce: `app/src/features/account/live/ReportsPage.tsx:189`

```
  return [`${w[0]} <${v(54)}`, `${w[1]} ${v(54)}–${v(69)}`, `${w[2]} ${v(70)}–${v(180)}`, `${w[3]} ${v(181)}–${v(250)}`, `${w[4]} >${v(250)}`];
```

**Scenariusz.** Rodzic drukuje raport dla lekarza w mmol/L: legenda „W zakresie 3,9–10,0” i „Wysoko 10,0–13,9” (181/18,016 = 10,05 → 10,0). Backend ma reportBands (glycemia-defs.ts:83-88) z granicą 10,1 właśnie po to, żeby pasma się nie nakładały, ale nie wysyła ich w API.

**Propozycja.** Zwracać granice pasm z reportBands w ReportDto albo użyć tej samej funkcji w lib/glucose frontu. Szacunek: 2 h.

**Test, którego brakuje.** Test bandLabels('mmol') zgodny z polem reportBands.mmol w qa/contract/vectors/units.json.

**Weryfikacja.** Cytat jest w ReportsPage.tsx:189. v = fmtValue z model.ts:36-38, czyli mgdl/18.016. 181/18,016 = 10,047, co daje 10,0, więc „W zakresie 3,9–10,0” i „Wysoko 10,0–13,9” nakładają się. Backend ma reportBands (glycemia-defs.ts:77-88), którego komentarz opisuje dokładnie ten problem i daje granicę 10,1, ale nie jest używany poza domain (grep). To błąd etykiety, nie danych.

### AUD-308 · niskie · duplikacja · Status regionu i kraje regionu zaszyte we froncie – otwarcie us-east w bazie nie otworzy zamówień
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#9`) · Status: potwierdzone
Miejsce: `app/src/lib/countries.ts:32`

```
export const CLOSED_REGIONS: readonly string[] = ['us-east'];
```

**Scenariusz.** Właściciel uruchamia serwer w us-east i ustawia regions.status = 'active' (wiersz danych z migracji 037). Backend przyjmie zamówienie z US/CA, ale kreator (wizard/country.ts:100-102) dalej pokazuje „lista oczekujących” i blokuje „Dalej”, a strona główna „region USA w przygotowaniu”, dopóki ktoś nie zbuduje frontu ponownie. Ta sama wiedza żyje też w alert-channels.ts:63 (+1 → us-east).

**Propozycja.** Udostępnić w publicznym API status regionów i mapę krajów (np. w /v1/country/hint) i czytać ją we froncie zamiast stałych. Szacunek: 4 h.

**Test, którego brakuje.** Test kreatora: API zwraca us-east active → dla US brak bannera country-closed.

**Weryfikacja.** Cytat jest w countries.ts:32, a REGION_COUNTRIES jest w 29. Komentarz 25-27 sam nazywa to kopią region_countries z migracji 037 (us-east 'preparing', US i CA), do czasu IF6. WAITLIST_COUNTRIES (39) to stała builda. Backend sam pilnuje 409 region_not_open (auth.ts:110, customer.ts:204), więc otwarcie regionu w bazie nie zmieni frontu bez przebudowy. Mapowanie +1 → us-east jest też w alert-channels.ts:63. Ograniczenie jest udokumentowane, a otwarcie regionu i tak wymaga wdrożenia, więc waga niska.

### AUD-216 · niskie · dokumentacja sprzeczna z kodem · UI i dokumentacja obiecują rzeczy nieistniejące: „plan Rodzina – eskalacja połączeniem”, „push i SMS dopiero powstaną”, „Nothing in this app is real”
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#10`) · Status: potwierdzone-z-korektą
Miejsce: `app/src/features/account/live/alertsText.ts:97`

```
  pushIphone: 'iPhone: push z aplikacji nie przebija trybu „Nie przeszkadzać” ani „Skupienie”. Na noc dodaj tej osobie SMS albo – w planie Rodzina – eskalację połączeniem (wkrótce).',
```

**Scenariusz.** Rodzic z iPhonem czyta na ekranie bezpieczeństwa o „planie Rodzina” z eskalacją połączeniem; cennik ma tylko Trial/Standard/Plus (migracja 018:147-149), połączeń nie ma w kodzie. Inne nieaktualne obietnice: market.ts:17-19 i Landing.tsx:199-200 („Push and SMS are not shown until they exist” – P15 wysyła je, alerts.ts:66-74), app/README.md:6 („Nothing in this app is real”), screenCatalog.ts:97-101 (backend jeszcze nie ma screen_* – migracja 030 istnieje), backend/README.md:40 (Node ≥ 20, engines ≥ 24), CONTRACT.md:3,5 (ścieżka /workspace, „Backend nie był zmieniany”).

**Propozycja.** Usunąć zdanie o planie Rodzina do czasu wdrożenia i przejść listę nieaktualnych komentarzy oraz README. Szacunek: 2 h.

**Test, którego brakuje.** Test treści: teksty UI nie wymieniają nazwy planu spoza katalogu (Rodzina/Family); poza tym nie da się testem – przegląd dokumentacji.

**Weryfikacja.** Cytat jest w alertsText.ts:97 (EN w 255) i jest wyświetlany w AlertsPage.tsx:448. Migracja 018 tworzy plany trial, standard i plus, bez planu Rodzina/Family. market.ts:17-19 mówi, że push i SMS dołączą „when P15 ships”, a alerts.ts je wysyła. app/README.md:6 ma „Nothing in this app is real”. CONTRACT.md:3 i 5 mają ścieżkę /workspace i „Backend nie był zmieniany”. Migracja 030_screen_features.sql istnieje. Korekta: „Node ≥ 20” jest w backend/README.md:4, nie w 40; package.json engines ma >=24. Napis „(wkrótce)” łagodzi obietnicę, ale nazwa planu, który nie istnieje, wprowadza w błąd.

**To samo zgłoszono też w:** `F-STORE#17`, `F-TESTS-DOCS#15`

### AUD-409 · niskie · dokumentacja sprzeczna z kodem · „Nie wyrób medyczny” w 8 kluczach na język, tylko część na liście przeglądu prawnika i bez bramki rynku
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#11`) · Status: potwierdzone
Miejsce: `app/src/features/landing/legalReview.ts:14`

```
export const LEGAL_REVIEW_KEYS = [
  'ld_eu_h', 'disc_body',
```

**Scenariusz.** Odwiedzający z USA widzi w stopce „Beta service… Not a medical device” (beta_short, Footer.tsx:67) tuż nad regionalnym zastrzeżeniem „general wellness”, a w kreatorze zgodę c_adult („this is not a medical device”, StepAccount.tsx:163). Klucze beta_short, c_adult, m_foot, faq_a2 i terms_p5 nie są w LEGAL_REVIEW_KEYS, więc nie mają data-legal-review i prawnik ich nie zobaczy przy przeglądzie, choć c_adult to treść zgody.

**Propozycja.** Dopisać te klucze do LEGAL_REVIEW_KEYS i wybierać wariant zastrzeżenia według market.disclaimer. Szacunek: 3 h.

**Test, którego brakuje.** legalReview.dom.test: każdy klucz z frazą „medical device / wyrób medyczny / Medizinprodukt” musi być na liście i oznaczony w DOM.

**Weryfikacja.** Cytat jest w legalReview.ts:14-15. Lista (14-22) zawiera ld_eu_h, disc_body i med_notice, ale nie zawiera beta_short (en.json:121), c_adult (175, treść zgody), faq_a2 (357), m_foot (767) ani terms_p5 (1260). Każdy z nich ma frazę „not a medical device”, a legalReview() oznacza tylko klucze z listy, więc te nie dostaną data-legal-review. Wariant zastrzeżenia nie jest wybierany według rynku dla tych kluczy. Na działanie usługi to nie wpływa, więc waga niska.

### AUD-399 · niskie · dług projektowy · Kreator i kontener Nightscout zakładają rynek PL: mg/dL domyślnie dla każdego kraju, język NS tylko en/pl/de, karta ICE tylko pl/en
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#12`) · Status: potwierdzone
Miejsce: `app/src/features/wizard/WizardContext.tsx:106`

```
    units: 'mgdl',
```

**Scenariusz.** Rodzina z Czech zamawia: strona główna pokazywała jej mmol/L (market.ts:65), a kreator zaznacza mg/dL; języka cs dla Nightscouta nie da się wysłać (schemas.ts:67 enum en/pl/de, WizardContext.tsx:115); kontener ma na sztywno TIME_FORMAT 24 (instance-spec.ts:40), a karta ICE dla ratownika ma tylko pl/en (ice.ts:35). Etykiety funkcji planu istnieją tylko po polsku i angielsku (migracja 018:8-9).

**Propozycja.** Brać domyślną jednostkę z marketFor(kraj).units, listę języków NS z listy Nightscouta i języki ICE z rejestru. Szacunek: 4 h.

**Test, którego brakuje.** Test kreatora: kraj CZ → domyślna jednostka mmol; test schematu: language 'cs' przyjęte.

**Weryfikacja.** Cytat jest w WizardContext.tsx:106. W kreatorze nic nie ustawia jednostki z kraju: setUnits wywołuje tylko RadioGroup w StepNightscout.tsx:273, a market.ts:65 ma zbiór MMOL z CZ, SK, UA i GB, używany tylko na stronie głównej. schemas.ts:67 przyjmuje język NS tylko z en, pl i de. instance-spec.ts:40 ma TIME_FORMAT: '24' na sztywno, a backend/src/services/ice.ts:35 ma ICE_LANGS = ['pl','en']. Użytkownik może ręcznie wybrać mmol, więc waga niska.

### AUD-191 · niskie · poprawność · Kreator nadal ustawia walutę z IP, nie z zadeklarowanego kraju (poprzednie ustalenie naprawione tylko na stronie głównej)
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#13`) · Status: potwierdzone
Miejsce: `app/src/features/plans/PlanCards.tsx:39`

```
  useApplySuggestedCurrency(plans.data);
```

**Scenariusz.** Polka przebywająca w Niemczech wchodzi bezpośrednio na /order/1 (albo przyciskiem „Wypróbuj” z bohatera, który nie ustawia currencyTouched), deklaruje kraj PL; waluta pochodzi z suggestedCurrency liczonego z CF-IPCountry (plans.ts:27-31) = EUR, więc BLIK (tylko PLN) jest niedostępny, dopóki sama nie przełączy waluty. Strona główna od czasu poprzedniego przeglądu bierze walutę z rynku (PricingSection.tsx:78).

**Propozycja.** W kreatorze po wyborze kraju ustawiać walutę przez currencyForCountry(draft.country), jeśli klient jej nie zmienił. Szacunek: 2 h.

**Test, którego brakuje.** Test kreatora: podpowiedź API EUR, kraj PL wybrany → draft.currency = PLN.

**Weryfikacja.** Cytat jest w PlanCards.tsx:39 (useCatalogCurrency, kreator). Waluta pochodzi z suggestedCurrency backendu, liczonego z CF-IPCountry albo Accept-Language (plans.ts:23-31), i jest ustawiana, dopóki nie ma currencyTouched (PlanCards.tsx:30). currencyForCountry z zadeklarowanego kraju wywołuje tylko PricingSection.tsx:59 (strona główna); w features/wizard nie ma powiązania kraj→waluta. Klient może przełączyć walutę ręcznie (PlanCards.tsx:357, StepPayment.tsx:247), więc waga niska.

### AUD-309 · niskie · dług projektowy · Plugin ESLint i18n nadal pusty – nic nie zatrzymuje nowego dzielenia przez 18 ani tekstu na sztywno
Obszar: X-KNOWLEDGE (`X-KNOWLEDGE#14`) · Status: potwierdzone-z-korektą
Miejsce: `app/eslint-rules/index.js:8`

```
  rules: {},
```

**Scenariusz.** Nowy ekran dzieli przez 18 albo wpisuje polski tekst w komponencie: mmolConstant.test.ts łapie tylko literał 18.016 i dokładnie trzy znane pliki z /18, a plugin `glucarehub-i18n` nie ma żadnej reguły i nie jest podpięty w eslint.config.js (stan bez zmian od poprzedniego przeglądu).

**Propozycja.** Dodać reguły (surowy przelicznik glikemii, surowe Intl, tekst w JSX) i podpiąć plugin z listą LEGACY_AREAS. Szacunek: 1 dzień.

**Test, którego brakuje.** RuleTester dla reguły na `mgdl / 18` i `18.016`; lint w CI.

**Weryfikacja.** Plugin w app/eslint-rules/index.js:6-9 ma pustą listę rules, a jego komentarz (1-5) sam mówi, że nie jest podpięty; w eslint.config.js nie ma odwołania. Korekta: zdanie „nic nie zatrzymuje nowego dzielenia przez 18” jest przesadzone. mmolConstant.test.ts:56-62 wymaga, żeby lista plików z /18 równała się dokładnie trzem znanym plikom, więc /18 w nowym pliku wywróci test. Test nie złapie /18 dopisanego w tych trzech plikach, innych przeliczników (np. 18.02) ani tekstu na sztywno w JSX.

## Etap 2a – niezawodność w produkcji

| Punkt | Ocena | Dowód |
|---|---|---|
| 1 | częściowo | msg() nigdy nie rzuca (backend/src/i18n/messages.ts:7-11, 301-310); błędne strefy łapane try/catch (alerts.ts:240, 317-323); podpowiedź kraju z limitem 3 s (countryHint.ts:198, 260-263). Ale zastępcze języki i strefy włączają się po cichu, bez logu (alerts.ts:173, 315; shifts.ts:35). |
| 2 | nie dotyczy | Obszar wiedzy i tekstów; idempotencja wysyłki jest w alerts.ts (dedupeKey alert:<id>, alerts.ts:1221) – oceniana w innym obszarze. |
| 3 | spełnione | Zmiana języka konta i przypięcie odbiorców w jednej transakcji z FOR UPDATE (account-locale.ts:69-101); kraj i region przy checkout w transakcji z FOR KEY SHARE na serwerze (account-country.ts:37-44, customer.ts:206-245). |
| 4 | nie dotyczy | Brak współbieżnych zapisów wiedzy; jedno żądanie podpowiedzi kraju dzielone przez wszystkich (countryHint.ts:207-208, 256). |
| 5 | częściowo | Kraj: kształt przed toUpperCase (country.ts:41-54), strefa max 64 znaki (zone.ts:21), Accept-Language obcięty do 1000 znaków/30 zakresów (locale-prefs.ts:71-77). Ale język odbiorcy to enum niezgodny z rejestrem i renderowaniem (alerts.ts:307, alert-channels.ts:320), a 'UTC' z wejścia jest przepisywane na Warszawę (alerts.ts:315). |
| 6 | częściowo | DST w dyżurach obsłużony (shifts.ts:54-74), godzina 24→00 (alerts.ts:327). Ale 'UTC' = brak strefy (alerts.ts:315, therapy.ts:91), daty w mailach w UTC (mail-templates.ts:19), historia alarmów w strefie przeglądarki (AlertsPage.tsx:649-658), minuty poniżej progu z założenia 5 min (shifts.ts:269). |
| 7 | spełnione | Wszystkie pamięci podręczne ograniczone: locale.ts:59-64 (512), format.ts:35-45 (2048), zone.ts:30 (512), messages.ts:177-178, 202-203. |
| 8 | nie dotyczy | Start i konfiguracja kanałów oceniane w innym obszarze; dla wiedzy: zła wartość GLUCOSE_SOURCE i kanałów nie zatrzymuje startu (config.ts:672-725). |
| 9 | częściowo | msg() raportuje brak tłumaczenia (messages.ts:180-185), ale nie jest używane; wysyłka alarmu po angielsku zamiast wybranego języka i strefa zastępcza nie zostawiają śladu w logu ani w historii (alerts.ts:173, 315, 1130). |
| 10 | nie dotyczy | Obszar bez autoryzacji; jedyny element bezpieczeństwa – normalizacja kraju odporna na look-alike (country.ts:41-54) – spełniony. |
| 11 | nie dotyczy | Kopie zapasowe poza obszarem przekroju wiedzy. |

## Etap 2b – jakość

| Moduł | Ocena | Poziom | Uzasadnienie | Pierwsza zmiana |
|---|---|---|---|---|
| backend/src/domain/glucose-units.ts + glycemia-defs.ts + qa/contract/vectors/units.json | 4/5 | produkcyjny | Jedna stała, wektory generowane z kodu i sprawdzane testem, reportBands bez nakładania; ale glycemia-defs to tylko dane – analysis, shifts, share i cały front mają własne literały. | Przepiąć analysis.ts, shifts.ts i share.ts na DEFAULT_THRESHOLDS_MGDL/reportBands i dopisać je do glycemia-defs.test.ts. |
| backend/src/i18n/* (languages, locale, locale-prefs, zone, format, messages, catalogs) | 3/5 | działa, ale | Kod bardzo staranny i dobrze przetestowany, ale martwy w produkcji: alarmy, maile i raport go nie używają, katalog en ma jeden klucz, więc „kompletność” języka jest pusta. | Przenieść teksty alertMessage/telegramAlert/smsText do catalog/en.json i pl.json z kluczami alert.* i renderować przez msg(). |
| backend/src/services/alerts.ts (warstwa tekstów) | 2/5 | działa, ale | 1960 linii, 13 kopii wyboru języka `startsWith('pl')`, teksty pl/en inline, własna strefa zastępcza; logika dostarczenia solidna, teksty nie do rozszerzenia na nowe rynki. | Wydzielić alarm-text.ts z jedną funkcją locale→tekst (msg) i usunąć T(loc, pl, en). |
| backend/src/infra/mail-templates.ts | 3/5 | działa, ale | Czyste funkcje z escapowaniem i bezpiecznymi URL-ami, ale tylko pl/en, progi (20 min, 26 h) jako literały, daty w UTC. | Przekazywać progi i strefę w payloadzie i przenieść teksty do katalogów. |
| backend/src/services/shifts.ts (raport z nocy) | 3/5 | działa, ale | Dyżury i DST dobrze opisane i przetestowane; raport ma progi 70/180/250 i tekst w mg/dL na sztywno, strefę zastępczą osobno. | nightLines przez formatGlucoseRange i progi osoby. |
| app – przeliczanie glikemii (lib/instanceSettings, api/medsRules, live/model, AlertsPage, TeacherPage, modesModel) | 2/5 | działa, ale | Trzy stałe, test utrwala stan zamiast go naprawiać, wektory units.json nieużyte, decyzja właściciela niewdrożona. | Moduł lib/glucose z 18,01559 i test na units.json; usunąć /18 i 18,016. |
| app – teksty UI (locales/*.json + 20 modułów *Text.ts) | 3/5 | działa, ale | Dwa równoległe systemy tłumaczeń (6616 linii TS poza i18next) z różnym językiem zastępczym (część spada na en, aapsText/therapyText/consoleText/backupReadinessText na pl); liczby progów w mg/dL w tekstach. | Ujednolicić funkcje wyboru języka modułów TS (jedna funkcja pick z fallbackiem en) i usunąć liczby progów z tekstów. |
| app/src/features/landing/market.ts + lib/countries.ts + countryHint.ts | 4/5 | produkcyjny | Jasne źródła rynku, wspólne wektory walut, odporność na brak API; status regionów i kraje regionu skopiowane z bazy. | Czytać status regionów i mapę krajów z API zamiast CLOSED_REGIONS. |
| app/src/api/problem.ts + i18nHelpers + locales problem_* | 3/5 | działa, ale | Solidne mapowanie RFC 7807, ale 26 kodów bez komunikatu, a test chroni ręczną listę. | PROBLEM_CODES jako jedno źródło typu i testu. |
| Dokumentacja (README x3, CONTRACT.md, CONTRACT-DIFF.md, docs/ALERT-CHANNELS.md, komentarze) | 3/5 | działa, ale | Wyjątkowo szczegółowa i w większości zgodna (trasy 168/168, kanały), ale z nieaktualnymi twierdzeniami o mockach, push/SMS, Node, ekranie ustawień i jednej stałej strefy. | Usunąć 10 nieaktualnych twierdzeń z tabeli obietnic (app README:6, market.ts:17-19, Landing.tsx:199-200, screenCatalog.ts:97-101, units.json:6, zone.ts:11, backend README:40, CONTRACT.md:3-5, medsRules.ts:9-14, alertsText.ts:97). |
| Teksty prawne (legalReview.ts, Disclaimer, MedicalNotice, locales) | 3/5 | działa, ale | Mechanizm oznaczania dla prawnika z testem DOM jest dobry, ale lista nie obejmuje zgody c_adult i stopki, a zastrzeżenia nie są bramkowane rynkiem. | Dopisać beta_short, c_adult, m_foot, faq_a2, terms_p5 do LEGAL_REVIEW_KEYS. |

## Co jest dobre i czego nie ruszać

- backend/src/domain/glucose-units.ts:15 – jedna stała 18,01559 w backendzie, a qa/contract/vectors/units.json jest generowany z kodu i sprawdzany (backend/test/unit/glucose-units.test.ts) – nie ruszać, rozszerzyć na front.
- backend/src/domain/glycemia-defs.ts:83-88 – reportBands bez nakładania pasm w mmol/L (10,1 zamiast 10,0).
- qa/contract/vectors/currency.json – reguła kraj→waluta wspólna, testowana po obu stronach (backend/test/unit/currency-vectors.test.ts, app/src/features/landing/currencyVectors.test.ts).
- backend/src/domain/country.ts:41-54 i app/src/lib/countries.ts:49-55 – kształt sprawdzany przed toUpperCase (ß→SS, ſk→SK nie przechodzą jako kraje).
- backend/src/i18n/catalog/languages.json + app/src/i18n/languages.ts – rejestr języków lustrzany i pilnowany testami (i18n-languages.test.ts, localeVectors.test.ts).
- backend/test/integration/schema.test.ts:78 – openapi i trasy Fastify porównywane w obie strony (168/168).
- backend/src/i18n/messages.ts:7-11, 238-299 – msg() nigdy nie rzuca, spada na angielski z angielskimi regułami liczby mnogiej, wartości escapowane per kanał.
- backend/src/services/customer.ts:243-245 i account-country.ts:37-44 – data_region zapisywany jawnie, a host spoza regionu daje 409 zamiast 500 (poprzednie ustalenie naprawione).
- backend/src/services/live-subscriptions.ts:6-9 – jeden predykat „osoba widoczna” zamiast 11 kopii (poprzednie ustalenie naprawione).
- backend/src/domain/glucose-units.ts:45-47 – formatGlucoseShort wspólne dla alarmów i dyżurów.
- app/src/features/landing/market.ts:134-155 – rynek nigdy z języka przeglądarki (US-owe sformułowania nie trafią do czytelnika z UE).
- backend/src/services/alerts.ts:897-910 – SMS nigdy nie zawiera wartości glikemii.
- backend/src/domain/region-rules.ts:15-33 – flagi regionu fail-closed.
- backend/src/config.ts:672-715 – niepełna konfiguracja push/SMS nie zatrzymuje startu (alarmy na innych kanałach działają).
- app/src/features/plans/PlanCards.tsx:321-322 – karta ceny kliknięta na stronie głównej przenosi walutę do kreatora (currencyTouched).

## Do sprawdzenia na produkcji

- Ile kont i osób dostaje strefę zastępczą: `SELECT count(*) FROM accounts WHERE timezone='UTC'` oraz `SELECT count(*) FROM instances WHERE status<>'deleted' AND coalesce(settings->>'timezone','UTC')='UTC'` – te osoby mają ciszę, raport i profil NS w czasie Europe/Warsaw.
- Ilu odbiorców wybrało język, którego backend nie renderuje: `SELECT locale, count(*) FROM alert_recipients WHERE locale IN ('de','cs','uk') GROUP BY 1` – dostają alarmy po angielsku.
- Rozkład języka kont i źródła: `SELECT locale, locale_source, count(*) FROM accounts GROUP BY 1,2` – konta 'en'/'default' z polskim panelem nie mają jak zmienić języka maili i alarmów.
- Osoby w mmol/L z raportem z nocy: `SELECT count(*) FROM instances i JOIN shift_settings s ON s.account_id=i.account_id WHERE s.night_report AND coalesce(i.settings->'instanceSettings'->>'units', i.settings->>'units')='mmol'` – czytają raport z liczbami mg/dL.
- Częstotliwość odczytów: `SELECT instance_id, count(*)/ (extract(epoch from max(at)-min(at))/300) FROM glucose_readings WHERE at > now()-interval '1 day' GROUP BY 1` – wartość >1,5 oznacza odczyty częstsze niż co 5 min i zawyżone „poniżej 70: ok. N min”.
- Stripe Dashboard i księgowy: czy Stripe Tax jest włączony na koncie, czy faktury mają pozycję VAT i czy ceny w EUR/PLN są brutto – kod tego nie ustawia.
- Logi API (access-log z kodami problemów): ile odpowiedzi 4xx z kodami bez komunikatu (recipient_limit_reached, loop_detected, confirmation_required, channel_limit_reached, push_not_configured itd.) – tyle razy klient widział „Nieoczekiwany błąd”.
- W Telegramie testowym konta 'en' z odbiorcą bez własnego języka: kliknąć „Zajmuję się” z innego czatu i sprawdzić, czy notka do rodziny i dopisek pod alarmem są w języku konta, a nie odbiorcy.

## Pliki przeczytane w całości

- `backend/src/domain/glucose-units.ts`
- `backend/src/domain/glycemia-defs.ts`
- `backend/src/domain/country.ts`
- `backend/src/domain/regions.ts`
- `backend/src/domain/region-rules.ts`
- `backend/src/i18n/languages.ts`
- `backend/src/i18n/catalog/languages.json`
- `backend/src/i18n/zone.ts`
- `backend/src/i18n/locale.ts`
- `backend/src/i18n/locale-prefs.ts`
- `backend/src/i18n/catalogs.ts`
- `backend/src/i18n/glossary.ts`
- `backend/src/i18n/glossary.json`
- `backend/src/i18n/catalog/cs.json`
- `backend/src/i18n/catalog/de.json`
- `backend/src/i18n/catalog/en.json`
- `backend/src/i18n/catalog/pl.json`
- `backend/src/i18n/catalog/sk.json`
- `backend/src/i18n/catalog/uk.json`
- `backend/src/i18n/messages.ts`
- `backend/src/i18n/format.ts`
- `backend/src/services/alerts.ts`
- `backend/src/services/shifts.ts`
- `backend/src/infra/mail-templates.ts`
- `backend/src/config.ts`
- `backend/src/services/account-country.ts`
- `backend/src/services/account-locale.ts`
- `backend/src/services/regions.ts`
- `backend/src/services/region-features.ts`
- `backend/src/services/admin-regions.ts`
- `backend/src/services/live-subscriptions.ts`
- `backend/src/services/instance-spec.ts`
- `backend/src/infra/stripe-provider.ts`
- `backend/migrations/037_regions.sql`
- `backend/migrations/043_alert_channels.sql`
- `backend/migrations/030_screen_features.sql`
- `backend/README.md`
- `README.md`
- `qa/contract/vectors/currency.json`
- `qa/contract/vectors/units.json`
- `app/README.md`
- `app/src/api/CONTRACT.md`
- `app/src/features/landing/market.ts`
- `app/src/features/landing/countryHint.ts`
- `app/src/features/landing/Landing.tsx`
- `app/src/features/landing/catalog.ts`
- `app/src/features/landing/legalReview.ts`
- `app/src/features/landing/Disclaimer.tsx`
- `app/src/components/MedicalNotice.tsx`
- `app/src/features/legal/LegalPage.tsx`
- `app/src/features/account/live/AlertsPage.tsx`
- `app/src/features/account/live/TeacherPage.tsx`
- `app/src/features/account/live/modesModel.ts`
- `app/src/lib/mmolConstant.test.ts`
- `app/src/lib/countries.ts`
- `app/src/lib/instanceSettings.ts`
- `app/src/lib/format.ts`
- `app/src/lib/i18nHelpers.ts`
- `app/src/api/medsRules.ts`
- `app/src/api/problem.ts`
- `app/src/components/ProblemAlert.tsx`
- `app/src/features/wizard/country.ts`
- `app/src/features/wizard/CountryField.tsx`
- `app/src/features/wizard/steps/StepPlan.tsx`
- `app/src/features/pricing/PricingSection.tsx`
- `app/src/i18n/languages.ts`
- `app/src/i18n/index.ts`
- `app/src/config.ts`
- `app/src/features/entitlements/screenCatalog.ts`
- `app/src/features/admin/console/planFeatures.ts`
- `app/eslint-rules/index.js`
- `app/eslint-rules/legacyAreas.js`
- `app/eslint.config.js`
