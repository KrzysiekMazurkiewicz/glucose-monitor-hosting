# Audyt 2026-10-07 – B-GLUCOSE-CARE: Odczyty i opieka

Raport cząstkowy. Zbiorczy raport: [AUDIT-2026-10-07.md](../AUDIT-2026-10-07.md). Kod: `main` 84dbf71.

Przeczytane w całości: 29 plików. Ustalenia: 20 (odrzucone przy weryfikacji: 0).

## Etap 1 – inwentaryzacja obszaru

## B-GLUCOSE-CARE – inwentaryzacja (stan 84dbf71)

### Moduły
| Plik | Odpowiada za | Linie | Testy (pliki) | Zależności od innych obszarów |
|---|---|---|---|---|
| backend/src/services/glucose.ts | build* (odczyty, wpisy, bazy tymczasowe, zdarzenia terapii, profil, pętla, sprzęt, stats14), pobieranie przyrostowe (increment*, planFetch, pollMemory), zadanie `pollGlucose`/`pollOne`, archiwum 90 dni + `pruneArchive`, `applyGlucoseChange` (strumień), widok GET /v1/me/glucose | 1220 | unit: glucose, glucose-events, glucose-incremental, glucose-text, glucose-time, glycemia-defs, units-one-constant, alerts; integration: glucose-incremental, glucose-fractional-ms, glucose-note-surrogate, glucose-stream-apply, glucose-billing, alerts*, journal-reports, nightscout-real (pomijany bez NS_REAL_URL) | domain/glucose-units, i18n/zone, db.withTx, live-subscriptions, ctx.nightscout/secretBox/glucoseFeed; migawkę czytają alerts.ts, school, share, supplies, therapy; scheduler.ts:142 |
| backend/src/services/glucose-stream.ts | change stream Mongo (MONGO_ADMIN_URI), resume token, tryby stream/poll/idle, heartbeat 5/10 min, mapa baza→instancja, pomijanie zdarzenia po 3 błędach | 380 | integration: glucose-stream, glucose-stream-hooks, glucose-stream-apply | sterownik mongodb, tabela glucose_stream_state (044), instances.mongo_db/host_id; orchestrator/main.ts:16, purge.ts:84, provisioning.ts:177, reconcile.ts:27 |
| backend/src/services/ns-sync.ts | dziennik → NS (POST/PUT/DELETE treatments), profil z panelu → POST /api/v1/profile, `valuesAllowed` (blokada pętli 7 dni) | 243 | integration: ns-sync-therapy, nightscout-real; unit: therapy, units-one-constant | glucose (ENTERED_BY, TherapyProfile), glucose-units, scheduler.ts:160 |
| backend/src/services/ns-settings.ts | whitelista instanceSettings z checkoutu, walidacja progów/jednostek, ENV kontenera NS | 127 | unit: glycemia-defs; integration: contract-backend, pass4 | customer.checkout, instance-spec.buildContainerSpec |
| backend/src/services/data-sources.ts | źródła: uploader / LibreLinkUp / Dexcom Share, sonda logowania, ENV `connect`, automatyczne sprawdzanie ucichłych źródeł, konfiguracja uploadera (API secret) | 283 | integration: data-sources (+ onboarding, lifecycle, instance-address-cutover przez trasy) | infra/cgm-cloud, audit, outbox, kolejka (instance.reconfigure/restart, source.check), orchestrator/handlers, provisioning, reconcile, restore-instances |
| backend/src/services/therapy.ts | preferencje osoby (dziennik→NS, wartości, terapia), widok terapii, dawki dzienne, edycja profilu | 277 | unit: therapy, glycemia-defs; integration: ns-sync-therapy | analysis, ns-sync, customer.findLiveSub, audit |
| backend/src/services/analysis.ts | czyste funkcje: reakcja na posiłek/ruch, hipo, periodStats, AGP, profile dzienne, wnioski, basalByDay, karty posiłków | 436 | unit: analysis, therapy | glucose.buildStats; używany przez journal, therapy, share |
| backend/src/services/journal.ts | dziennik (własne + NS), karty posiłków, raporty, eksport CSV, pytania do lekarza | 460 | integration: journal-reports, meds, ns-sync-therapy, rate-limit-budgets; brak testu jednostkowego | analysis, therapy.dailyTherapy, glucose.ARCHIVE_DAYS; meds.ts importuje target/csvCell |
| backend/src/services/meds.ts | leki, przyjęcia, pomiary dodatkowe, CSV (screen_meds) | 462 | unit: meds-rules, glycemia-defs; integration: meds | journal (target, csvCell), plans.assertScreenEntitled |
| backend/src/services/modes.ts | trasy trybów (CRUD, aktywacja, dezaktywacja, historia) | 231 | integration: modes | alerts (onePerson, mergeRules, tzOf, unitsOf), mode-rules, plans, audit |
| backend/src/services/mode-rules.ts | granice trybów, bazowe⊕tryb, loadActiveMode, closeStaleActivations | 172 | unit: mode-rules, glycemia-defs; integration: modes | alerts.evaluateAlerts (alerts.ts:13, 716-731) |
| backend/src/services/supplies.ts | zapasy: prognoza, dostawy, odejmowanie wymian z migawki, przypomnienia e-mail | 260 | unit: supplies; integration: supplies | glucose (DeviceState), outbox, scheduler.ts:144 |
| backend/src/services/school.ts | karta szkolna, link nauczycielki, widok publiczny, szyfrowanie starych tokenów | 221 | unit: school, glycemia-defs; integration: school | crypto/password.sha256Hex, secretBox, retention.ts:126, api/routes/public.ts:75 |
| backend/src/services/share.ts | linki udostępniania now/report, PIN, widok publiczny, „kto ma dostęp” | 235 | integration: shifts-share; unit: shifts | analysis (periodStats, agp), retention.ts:124, public.ts:85 |
| backend/src/services/ice.ts | karta ICE, link awaryjny, publicCard (podgląd = widok publiczny) | 292 | unit: ice; integration: ice | plans (screen_ice), public.ts:80 |
| backend/src/infra/nightscout-reader.ts | HTTP do `ns-<sub>:1337`, nagłówek api-secret (SHA-1), timeout 5 s | 57 | integration: nightscout-real (pomijany w CI); w testach FakeNightscoutReader | instance-spec.containerNameFor; runtime.ts:79 (`new HttpNightscoutReader()` – domyślny timeout) |
| backend/src/infra/cgm-cloud.ts | sonda logowania LibreLinkUp / Dexcom Share (timeout 15 s) | 85 | unit: cgm-cloud | runtime.ts:69 |
| **Razem** | | **5441** | | |

### Zapytania do Nightscouta i Mongo
| Miejsce | Co pobiera | Jak często | Limit / okno |
|---|---|---|---|
| glucose.ts:864 | entries sgv – pełne okno | 1. tick po starcie, co ≥1 h, po wątpliwości, co tick przy strumieniu „gęstym” | count=400, date ≥ now−24 h |
| glucose.ts:867 | entries przyrostowo | co tick (60 s) przy poll; przy stream tylko kontrola | count=60, date ≥ najnowszy−30 min−1 ms |
| glucose.ts:865 | treatments – pełne okno | jak wyżej | count=300, created_at ≥ now−24 h |
| glucose.ts:868-869 | treatments przyrostowo | co tick | count=200, created_at ≥ najnowszy−3 h |
| glucose.ts:870 | devicestatus | co tick | count=5 |
| glucose.ts:914 | entries 14 dni (stats14) | co 30 min | count=4500, od max(now−14 d, created_at) |
| glucose.ts:915-918 | treatments Sensor Start / Sensor Change / Site Change / Insulin Change | co 30 min | count=1 każde |
| glucose.ts:929 | profile.json | co 30 min (read_therapy) | count=1 |
| glucose.ts:940 | Profile Switch sprzed okna | co 30 min lub gdy brak profileBefore | count=10, created_at < now−24 h |
| glucose.ts:966-967 | entries + treatments 90 dni (backfill) | raz na dobę na instancję; przy błędzie co tick | count=27000 / 5000 |
| glucose-stream.ts:194 | `hello` (replica set) | przy każdym otwarciu sesji | – |
| glucose-stream.ts:231-233, 59 | change stream insert/update/replace/delete na ns_*.entries/treatments/devicestatus, fullDocument=updateLookup | ciągle (maxAwait 1 s) | jeden kursor na węzeł |
| ns-sync.ts:148 | POST /api/v1/profile | co tick dla pending | LIMIT 50, 20 prób |
| ns-sync.ts:202/205/208 | PUT / POST /api/v1/treatments | co tick | LIMIT 100, 20 prób, budżet 20 s |
| ns-sync.ts:231 | DELETE /api/v1/treatments/:id | co tick | LIMIT 100, 20 prób |
| cgm-cloud.ts:52,65 / 78 | LibreLinkUp login + connections / Dexcom AuthenticatePublisherAccount | setDataSource (każde wywołanie), checkDataSource (≥60 s), verifySource, checkStaleSources (co 30 min na źródło, LIMIT 20/tick, sekwencyjnie) | timeout 15 s na żądanie |

### Linki tokenowe
| Rodzaj | Generowanie | Entropia | Wygasanie | Cofanie | Co ujawnia | Limit prób |
|---|---|---|---|---|---|---|
| Udostępnianie `/v/:token` | share.ts:118 randomBytes(24); hash share.ts:124; token_enc SecretBox (AAD `share_links.token:<id>`) | 192 bity | 1/7/30/90/365 dni albo bez limitu (share.ts:34,124); wygasłe kasuje retention.ts:124 | DELETE share.ts:134 | `person` = subdomena z wielkiej litery, etykieta, jednostki, bieżący odczyt+strzałka+delta5, wykres 3 h (now) albo raport 14 dni z AGP (report) | 30/min/IP (public.ts:85); PIN 4 cyfry, 5 prób/15 min, licznik zerowany przy blokadzie (share.ts:27-28,180) |
| Szkoła `/s/:token` | school.ts:131 randomBytes(24); hash + SecretBox school.ts:138 | 192 bity | SCHOOL_LINK_TTL_DAYS=180 (config.ts:403, school.ts:132) | revokeSchoolLink school.ts:149; nowy link unieważnia stary | imię (lub „Dziecko”), klasa, stan, wartość (opcjonalnie), strzałka, delta5, instrukcje, glukagon, kontakty z telefonami, progi | 30/min/IP (public.ts:75) |
| ICE `/i/:token` | ice.ts:248 randomBytes(24); hash + SecretBox ice.ts:250-251 | 192 bity | nie wygasa (świadomie, ice.ts:22) | revokeIceLink ice.ts:265 (także bez ekranu) | pola z publicFields (imię, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty; domyślnie ukryte data ur., lekarz, uwagi), updatedAt | 30/min/IP (public.ts:80) |

### Zapisy do Nightscouta
| Typ | Warunek | Idempotencja | Bezpieczeństwo dawkowania |
|---|---|---|---|
| Note (posiłek/insulina jako tekst, notatka, HbA1c, opis posiłku z pętli) | journal_to_ns (domyślnie true), instancja running, ns_state=pending, ns_attempts<20 (ns-sync.ts:173-184) | `identifier` i `glucohost_id` = id wpisu (ns-sync.ts:72-75); PUT dla ns_id, przy dowolnym błędzie PUT → POST (ns-sync.ts:200-206) | bez pól carbs/insulin (ns-sync.ts:77, 83) |
| Carb Correction (carbs) / Correction Bolus (insulin) | ns_values + ns_values_confirmed_at + brak loop_seen_at w 7 dni (ns-sync.ts:86-89), nie attached_to | jak wyżej | blokada wg devicestatus openaps/loop (glucose.ts:983); przełączenie trybu ponownie synchronizuje wszystkie wpisy z ns_id bez limitu czasu (therapy.ts:146) |
| Exercise (duration) | kind=activity | jak wyżej | n/d |
| DELETE treatment | wpis z ns_id usunięty w panelu (journal.ts:332-338) | 404 = sukces (nightscout-reader.ts:49) | usuwa tylko dokument z ns_id wpisu |
| Profil (nowy dokument) | edycja w panelu; przy pętli `confirmLoop` (therapy.ts:248) | brak klucza; requested_at chroni przed nadpisaniem nowszej edycji (ns-sync.ts:150-153) | zakresy zod (therapy.ts:32-63); store z jednym profilem; timezone/carbs_hr/delay nadpisywane (ns-sync.ts:104-118) |

### Tabele obszaru i retencja
| Tabela | Klucz | Retencja / zapis |
|---|---|---|
| glucose_snapshots | instance_id | 1 wiersz/instancję, upsert (glucose.ts:974-979, 1089) |
| glucose_readings | (instance_id, at) | 92 dni (glucose.ts:1147-1148), ON CONFLICT DO NOTHING |
| ns_treatments | (instance_id, at, kind) | 92 dni, ON CONFLICT DO NOTHING |
| ns_temp_basals | (instance_id, at) | 92 dni, ON CONFLICT DO NOTHING |
| glucose_stream_state | host_id | 1 wiersz/węzeł |
| share_links | id, token_hash UNIQUE | wygasłe kasuje retention |
| school_cards / ice_cards | instance_id, token_hash UNIQUE | do purge |
| journal_entries, visit_questions, medications, med_intakes, measurements, instance_supplies, supply_log, ns_profile_writes, ns_deletions | – | bez retencji w obszarze (do purge) |

### Weryfikacja ustaleń poprzedniego przeglądu (w obszarze)
| Ustalenie | Stan w 84dbf71 |
|---|---|
| predykat „żywe osoby” ×11 | listy osób używają `liveSubscriptionSql()` (glucose.ts:1191, data-sources.ts:101, supplies.ts:108, school.ts:87, share.ts:56, ice.ts:176); widoki publiczne mają własne listy statusów (share.ts:166, school.ts:180, ice.ts:286 – ICE świadomie inna) |
| stałe mmol | w obszarze jedna stała MGDL_PER_MMOL (domain/glucose-units.ts:15): glucose.ts:269, meds.ts:184, ns-settings.ts:47 (fromDisplay), ns-sync.ts:101 (toDisplay), journal.ts:413 |
| walidator / reguła strefy | `isValidZone` tylko glucose.ts:275; reguła strefy osoby skopiowana: therapy.ts:91, journal.ts:90, share.ts:49, alerts.ts:315, glucose.ts:920 (wariant bez strefy konta), glucose.ts:1157, ns-sync.ts:109; `personZone` (i18n/zone.ts:47) nieużywany przez serwisy |
| unitsOf | share.ts:48, school.ts:48, therapy.ts:92, alerts.ts:330, shifts.ts:297 + inline journal.ts:89, glucose.ts:1199 |

## Etap 2 – ustalenia

### AUD-015 · wysokie · niezawodność · Statystyki 14 dni, backfill 90 dni i zapis archiwum blokują zapis świeżej migawki 24 h – nowy niski cukier nie daje alarmu
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#0`) · Status: potwierdzone · Waga zgłoszona: krytyczne
Miejsce: `backend/src/services/glucose.ts:966`

```
      ns(`/api/v1/entries/sgv.json?count=27000&find[date][$gte]=${from}`, 'backfill'),
```

**Scenariusz.** Produkcja domyślnie odpytuje (GLUCOSE_SOURCE puste = poll, config.ts:719/747), czytnik ma timeout 5 s (nightscout-reader.ts:13; runtime.ts:79 tworzy go bez argumentów). pollOne najpierw pobiera odczyty 24 h, ale w tym samym wywołaniu robi też: co 30 min 4500 odczytów z 14 dni (l. 914), raz na dobę 27 000 odczytów + 5000 wpisów z 90 dni (l. 965-968) i INSERT-y archiwum (l. 957-971); migawka zapisuje się dopiero w l. 974. Gdy NS na QNAP odpowiada na żądanie 90/14 dni wolniej niż 5 s (np. podczas nocnego mongodump o BACKUP_HOUR_UTC=2, orchestrator/main.ts:31) albo dowolny INSERT archiwum rzuci błąd, pollOne rzuca wyjątek: świeże odczyty są wyrzucane, a backfilled_at/stats_at nie zmieniają się, więc KAŻDY następny tick powtarza to samo ciężkie żądanie i znów nie zapisuje migawki. Silnik alarmów dla low/urgent_low zwraca 'hold', gdy ostatni odczyt ma >15 min (alerts.ts:77, 113-114), więc nowy niski cukier dziecka w nocy nie wywołuje alarmu; po 20 min przychodzi tylko 'brak odczytów… sprawdź telefon i sensor' (alerts.ts:188), co kieruje rodzinę do złej przyczyny, a panel pokazuje 'nieosiągalna'.

**Propozycja.** Zapisywać migawkę 24 h (i loop_seen_at) zaraz po jej zbudowaniu, a statystyki, profil, backfill i archiwum wykonywać potem w osobnych try/catch z własnym (dłuższym dla backfillu) timeoutem i osobnym znacznikiem błędu, tak by ich porażka nigdy nie cofała świeżych odczytów. Szacunek: 1 dzień.

**Test, którego brakuje.** Test integracyjny: FakeNightscoutReader rzuca dla ścieżek z count=27000 i count=4500; po pollGlucose glucose_snapshots.fetched_at = teraz, data.readings zawiera nowy odczyt 60 mg/dL, a evaluateAlerts kolejkuje 'low'. Dziś takiego testu nie ma (count=27000 nie występuje w backend/test).

**Weryfikacja.** Sprawdzone: pollOne (glucose.ts:874-985) pobiera okno 24 h, potem w tym samym wywołaniu stats14 (l. 911-918, co 30 min), profil/profileBefore, INSERT-y archiwum (l. 957-961) i backfill 90 dni (l. 963-972); migawka zapisuje się dopiero w l. 974. Wyjątek z backfillu/archiwum przerywa pollOne, catch w pollGlucose (l. 825-833) zapisuje tylko error/error_at, a backfilled_at (l. 979) i stats_at (l. 977) się nie zmieniają, więc każdy kolejny tick powtarza ciężkie żądanie. Czytnik ma timeout 5 s (nightscout-reader.ts:13, runtime.ts:79 bez argumentów), GLUCOSE_SOURCE puste = poll (config.ts:719). Silnik alarmów: low/urgent_low zwraca 'hold' przy odczycie starszym niż 15 min (alerts.ts:77,112-114). Znalazłem dodatkową, deterministyczną ścieżkę: ns_treatments.carbs numeric(6,1) i insulin numeric(6,2) (migracja 008:17-18), a buildTreatments (l. 116-118) nie ogranicza wartości – wpis z carbs ≥ 100000 albo insulin ≥ 10000 (literówka w Careportalu) daje 'numeric field overflow' w archiveTreatments w każdym ticku przez 24 h, a przez backfill nawet 90 dni – migawka zamrożona, alarmy niskiego nie wychodzą. Brak testu (count=27000 nie występuje w backend/test). Waga krytyczna uzasadniona (alarm może nie dojść).

**Sceptyk.** Potwierdzam mechanizm, ale obniżam wagę. Sprawdziłem: pollOne (backend/src/services/glucose.ts:874-985) zapisuje migawkę dopiero w l. 974-979, po stats14 (l. 908-918), INSERT-ach archiwum (l. 957-961) i backfillu 90 dni (l. 963-972). Wyjątek trafia do catch w worker (l. 825-833), który zapisuje tylko error/error_at i czyści pollMemory. stats_at i backfilled_at się nie zmieniają, więc następny tick powtarza to samo ciężkie żądanie. HttpNightscoutReader (backend/src/infra/nightscout-reader.ts:13, 20-31) ma jeden AbortController na 5 s, który obejmuje też res.json() całej odpowiedzi. runtime.ts:79 tworzy czytnik bez argumentów. Produkcja działa w trybie poll: changestream to opcjonalna nakładka (REPLSET-QNAP.md, docker-compose.mongo-replset.yml). Sekwencja 1 (deterministyczna): w Careportalu ktoś wpisuje carbs=100000 albo insulin=10000. buildTreatments (l. 107-118) przepuszcza tę wartość, archiveTreatments (l. 1131-1139) wstawia ją do ns_treatments.carbs numeric(6,1) / insulin numeric(6,2) (008_journal_reports.sql:17-18, żadna późniejsza migracja tego nie zmienia), a Postgres zgłasza 'numeric field overflow'. Dzieje się to w każdym ticku przez 24 h z okna, a przez backfill do 90 dni. Migawka jest zamrożona, low/urgent_low dają 'hold' (alerts.ts:72,77,111-113). Sekwencja 2 (probabilistyczna): backfilled_at przesuwa się o ok. jeden tick na dobę, więc w końcu termin backfillu wypada w oknie nocnego mongodump (orchestrator/main.ts:29-34). Żądanie 27 000 dokumentów nie mieści się w 5 s, każdy tick je powtarza i migawka nie zapisuje się do końca obciążenia. Dlaczego nie krytyczne: no_data liczy wiek od ostatniego odczytu zamrożonej migawki (alerts.ts:102-107). Po 20 min wychodzi więc alarm 'brak odczytów' (free, breaksQuiet, SMS/push, ponowienie co 60 min, RULE_DEFS l. 48), a rodzina nie zostaje całkiem bez sygnału. Dostaje sygnał opóźniony o ok. 20 min i z mylącą przyczyną, a produkt sam zastrzega, że to podgląd dodatkowy do alarmów aplikacji CGM (alerts.ts:25-26). Ścieżka z przepełnieniem wymaga absurdalnej wartości. Ścieżka z timeoutem zależy od obciążenia QNAP. Wpływ: w becie (ok. 10 instancji, jeden QNAP z nocnym dumpem) realny, ale okresowy. Docelowo (ok. 1000 instancji, 90 dni historii każda) codzienne zapytania o 27 000 dokumentów i powtarzanie ich w każdym ticku po porażce zwiększają szansę na trwałe zablokowanie. Wada jest prawdziwa i łatwa do naprawy, waga: wysoka.

**To samo zgłoszono też w:** `X-ALARM#2`

### AUD-016 · wysokie · niezawodność · Sekwencyjne sondowanie chmur CGM (do 20 × 15–30 s) w ticku opieki przed oceną alarmów
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#1`) · Status: potwierdzone
Miejsce: `backend/src/services/data-sources.ts:266`

```
    const p = await ctx.cgmCloud.probe(r.kind as 'linkup' | 'dexcomshare', { region: r.region!, username: r.username!, password: ctx.secretBox.decrypt(r.password_enc!, pwdCtx(r.instance_id)) });
```

**Scenariusz.** runCareTick (orchestrator/scheduler.ts:142-146) wykonuje kolejno glucose → sources → supplies → alerts. checkStaleSources bierze do 20 źródeł (l. 261) i dla każdego czeka na probe: timeout 15 s na logowanie i 15 s na listę połączeń (cgm-cloud.ts:30, 41, 65-68). Przy awarii lub zawieszeniu LibreView wszystkie źródła linkup naraz nie mają odczytu >20 min i kwalifikują się do sprawdzenia, więc tick opieki stoi do 300–600 s, zanim evaluateAlerts oceni alarmy WSZYSTKICH osób (także z xDrip/AAPS). Wynik 'unreachable' ustawia checked_at (recordProbe), więc powtarza się co 30 min na źródło, a przy setkach źródeł w każdym ticku. Zapytanie (l. 256-263) nie filtruje po host_id, więc przy kilku węzłach każdy orchestrator loguje się na te same konta (więcej prób u Abbotta, ryzyko blokady).

**Propozycja.** Przenieść checkStaleSources za ocenę alarmów (albo do pętli maintenance / zadania BullMQ) z równoległością, łącznym budżetem czasu i filtrem i.host_id. Szacunek: 3 h.

**Test, którego brakuje.** Test schedulera: fałszywy cgmCloud z opóźnieniem 15 s i 5 ucichłymi źródłami linkup; asercja, że evaluateAlerts zostaje wywołane przed pierwszym probe (lub że alarm low jest w alert_log w < 5 s od startu ticku).

**Weryfikacja.** runCareTick (orchestrator/scheduler.ts:142-148) wykonuje kolejno glucose → sources → supplies → alerts; ctx.cgmCloud jest ustawiany w orchestratorze (runtime.ts:69). checkStaleSources (data-sources.ts:254-283) bierze do 20 wierszy (LIMIT 20) i probe wykonuje sekwencyjnie w pętli for/await; HttpCgmCloud ma timeout 15 s na każde z dwóch żądań LibreLinkUp (cgm-cloud.ts:30, 41, 65-68). Przy zawieszonym (nie odrzucającym) API producenta tick opieki stoi do ~5-10 min przed evaluateAlerts. Zapytanie nie filtruje po i.host_id (l. 256-262), w przeciwieństwie do pollGlucose/syncJournal. Wynik 'unreachable' ustawia checked_at (recordProbe), więc to samo źródło wraca po 30 min. Scenariusz wymaga zawieszenia połączeń (przy szybkim błędzie DNS/odmowie opóźnienie jest małe), ale opóźnienie alarmów wszystkich osób jest realne – waga wysoka.

**Sceptyk.** Potwierdzam. Pętla care (orchestrator/loops.ts:98-107, 143) uruchamia następny przebieg dopiero po końcu poprzedniego. runCareTick (orchestrator/scheduler.ts:142-147) wykonuje kolejno pollGlucose → checkStaleSources → syncSupplies → evaluateAlerts. checkStaleSources (data-sources.ts:254-283) bierze do 20 źródeł (LIMIT 20). Kwalifikuje źródło linkup/dexcomshare bez odczytu przez 20 min (STALE_MS l. 26) i niesprawdzane od 30 min (l. 29), bez filtra i.host_id. Każde probe wykonuje sekwencyjnie przez await. HttpCgmCloud (infra/cgm-cloud.ts:30, 41, 61-65) ma AbortSignal.timeout(15 s) na logowanie i drugie 15 s na /llu/connections. Wyjątek z abortu kończy się dopiero po 15 s i zwraca 'unreachable', a recordProbe ustawia checked_at. Sekwencja: LibreView odpowiada wolno albo zawiesza połączenia (nie odrzuca ich od razu), wszystkie konta linkup tracą odczyty, a po 20 min wszystkie kwalifikują się do sondy. W tym ticku pętla care czeka 20×15 s = 300 s (zawieszony login) albo do 600 s (zawieszona lista połączeń). Przez ten czas nie ma ani pollGlucose, ani evaluateAlerts dla innych osób (xDrip/AAPS ze świeżymi odczytami). Ich niski cukier wychodzi z opóźnieniem 5-10 min. Ograniczenie: checked_at wyklucza źródło na 30 min. W becie (kilka źródeł chmurowych) jest to więc pojedyncze opóźnienie rzędu dziesiątek sekund do ~2 min raz na 30 min. Docelowo (setki źródeł linkup) kolejne paczki po 20 źródeł zajmują każdy tick przez cały czas awarii, a /healthz pokaże pętlę care jako przestarzałą po 3 min. Brak filtra host_id przy kilku węzłach mnoży logowania na te same konta (ryzyko 'locked'). Przy szybkich błędach (DNS, 5xx) opóźnienie jest pomijalne, więc scenariusz wymaga zawieszonych połączeń. Taki wzorzec awarii zdarza się jednak w realnych usługach, a skutek dotyka alarmów wszystkich osób. Waga: wysoka (w becie umiarkowana).

**To samo zgłoszono też w:** `B-ORCH-DB#3`, `X-ALARM#3`, `X-SCALE#2`

### AUD-076 · średnie · poprawność · Insulina z Nightscouta zaokrąglana do 0,1 j – mikrobolusy SMB systematycznie zawyżają bolus i TDD
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#2`) · Status: potwierdzone-z-korektą · Waga zgłoszona: wysokie
Miejsce: `backend/src/services/glucose.ts:118`

```
    if (insulin && insulin > 0) out.push({ at, kind: 'insulin', insulin: round1(insulin) });
```

**Scenariusz.** AAPS/Loop dziecka podaje SMB w krokach pompy 0,05 j (Dana, Omnipod, Medtrum). buildTreatments zapisuje round1(insulin): 0,05→0,1; 0,15→0,2; 0,25→0,3 (sprawdzone w node: suma 0,05…0,50 = 2,75 j daje 3,00 j), a SMB 0,01–0,04 j daje 0 j. Wartość trafia do migawki i do archiwum ns_treatments (kolumna numeric(6,2), migracja 008, zmieściłaby 0,05), stamtąd do dailyTherapy (therapy.ts:160-178: bolus, tdd), raportu (journal.ts:382, 385-386) i Dziennika. Przy ~30 SMB/dobę z końcówką ,x5 bolus jest zawyżony o ~1,5 j/dobę (przy TDD 12 j ok. 12 %), a lekarz dostaje zawyżone TDD w raporcie.

**Propozycja.** Zapisywać insulinę z dokładnością 0,01 j (round2) w buildTreatments i archiwum, a zaokrąglać dopiero przy wyświetlaniu. Szacunek: 2 h (plus jednorazowe uzupełnienie archiwum backfillem).

**Test, którego brakuje.** Unit: buildTreatments([{eventType:'Correction Bolus', insulin:0.05, created_at}]) → insulin 0.05; integracja: 10 SMB po 0,05 j → GET /v1/me/therapy days[].bolus = 0.5. Dziś glucose.test.ts:24-33 utrwala 4.25 → 4.3.

**Weryfikacja.** Kod potwierdzony: round1 = Math.round(n*10)/10 (l. 57), więc 0,05→0,1, 0,15→0,2, 0,25→0,3; kolumna ns_treatments.insulin numeric(6,2) (migracja 008:18) zmieściłaby 0,05. Wartość idzie do dailyTherapy (therapy.ts:160-178 sumuje r.insulin w bolus i tdd) i raportu (journal.ts:382). Test glucose.test.ts:24-33 utrwala 4.25→4.3. Korekta skali: zawyżenie dotyczy tylko dawek z końcówką ,x5 (średnio ok. 0,025 j na SMB przy losowym rozkładzie, ~0,75 j/dobę przy 30 SMB, ok. 5-6 % TDD 12 j), a nie ~1,5 j jak przy założeniu, że wszystkie SMB kończą się na 5. To systematyczne przekłamanie raportu, ale bez wpływu na alarmy czy dawkowanie przez pętlę – waga średnia, nie wysoka.

### AUD-077 · średnie · poprawność · Archiwum (ns_treatments, glucose_readings, ns_temp_basals) nie odzwierciedla edycji ani usunięć w Nightscoucie
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#3`) · Status: potwierdzone
Miejsce: `backend/src/services/glucose.ts:1134`

```
    `INSERT INTO ns_treatments(instance_id, at, kind, carbs, insulin, minutes, text)
```

**Scenariusz.** Rodzic wpisuje w Careportalu bolus 10 j zamiast 1 j, potem poprawia lub usuwa wpis w Nightscoucie. Migawka wykrywa zmianę ('changed' → pełne okno, l. 715), ale archiwum ma PK (instance_id, at, kind) (migracja 008) i INSERT … ON CONFLICT DO NOTHING, a dobowy backfill też tylko dopisuje. Przez 90 dni Dziennik (journal.ts:148), dawki dzienne i TDD (therapy.ts:161) oraz raport pokazują 10 j. Tak samo poprawione odczyty z tą samą chwilą (kalibracja) i skrócone przez AAPS bazy tymczasowe (ns_temp_basals PK instance_id, at) – baza dzienna zawyżona.

**Propozycja.** W pełnym oknie i backfillu zastępować archiwum instancji w objętym przedziale (DELETE … WHERE instance_id AND at BETWEEN + INSERT w jednej transakcji) zamiast tylko dopisywać. Szacunek: 1 dzień.

**Test, którego brakuje.** Integracja: pollGlucose z wpisem 10 j, potem fake NS przy pełnym oknie/backfillu zwraca ten sam created_at z 1 j (wariant: brak wpisu) → ns_treatments ma 1 j / brak wiersza, GET /v1/me/therapy bolus = 1.

**Weryfikacja.** archiveTreatments (glucose.ts:1131-1139), archiveReadings (l. 1119-1129) i archiveTempBasals (l. 1108-1116) robią wyłącznie INSERT … ON CONFLICT DO NOTHING; PK ns_treatments (instance_id, at, kind) (migracja 008:21), ns_temp_basals (instance_id, at) (migracja 009:39). Jedyne DELETE na tych tabelach to pruneArchive po 92 dniach (l. 1148-1150) i purge instancji (orchestrator/purge.ts:41-43) – brak ścieżki korygującej edycję/usunięcie w NS. Dziennik czyta ns_treatments (journal.ts:148), terapia też (therapy.ts:161-163). Poprawiony w NS bolus pozostaje w raportach do 90 dni. Waga średnia adekwatna.

### AUD-078 · średnie · bezpieczeństwo · PIN linku udostępniania (4 cyfry) da się zgadnąć w ~10–21 dni – licznik zerowany po każdej blokadzie, właściciel nic nie widzi
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#4`) · Status: potwierdzone
Miejsce: `backend/src/services/share.ts:180`

```
          SET pin_fails = CASE WHEN pin_fails + 1 >= $3 THEN 0 ELSE pin_fails + 1 END,
```

**Scenariusz.** Link 'report' z PIN-em i ważnością 'bez limitu' (share.ts:34) wycieka (przekazany e-mail, zrzut ekranu). Po 5. błędzie zapytanie (l. 178-185) zeruje pin_fails i blokuje na 15 min, potem znów 5 prób – bez końca: 480 prób/dobę na link niezależnie od IP (limit 30/min/IP w public.ts:85 nie pomaga), czyli 50 % szans po ~10 dniach i pewność po ~21 dniach dla 10 000 PIN-ów. Właściciel nie dostaje sygnału (brak audytu nieudanych prób, listShare pokazuje tylko views), a po trafieniu obcy widzi bieżący cukier i 14-dniowy raport z AGP. Każdy znający URL może też w kółko blokować prawowitego odbiorcę (lekarza) na 15 min. Test shifts-share.test.ts:227-241 utrwala reset licznika.

**Propozycja.** Eskalować blokadę (np. po 3 blokadach link nieaktywny do decyzji właściciela), zapisywać audyt/e-mail 'share.pin_locked' i przejść na PIN 6-cyfrowy. Szacunek: 3 h.

**Test, którego brakuje.** Integracja: 4 cykle po 5 złych PIN-ów z przesunięciem zegara o 16 min → 4. cykl zwraca trwałą blokadę, a w audit_log jest wpis share.pin_locked.

**Weryfikacja.** sharedView (share.ts:165-198): PIN 4 cyfry (createShare l. 128), PIN_TRIES=5, LOCK_MS=15 min (l. 27-28); przy 5. próbie licznik zeruje się i ustawia blokadę, po jej wygaśnięciu znów 5 prób – bez eskalacji. To ok. 480 prób/dobę, 10 000 PIN-ów → ~50 % po ~10 dniach. 'days: null' = bez limitu ważności (l. 34). Brak audytu nieudanych prób (audit tylko przy create/revoke). Test shifts-share.test.ts:227-241 potwierdza reset po 16 min. Warunek wstępny to wyciek 192-bitowego tokenu, więc PIN jest drugim czynnikiem – waga średnia odpowiednia.

**To samo zgłoszono też w:** `F-CARE#10`

### AUD-079 · średnie · bezpieczeństwo · PUT /v1/me/data-source loguje się u Abbotta/Dexcomu bez odstępu – wyrocznia haseł i ryzyko blokady wspólnego IP
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#5`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/services/data-sources.ts:151`

```
      const p = await ctx.cgmCloud.probe(b.kind, { region: b.region, username: b.username, password });
```

**Scenariusz.** Zalogowany klient z działającą instancją wysyła PUT /v1/me/data-source z dowolnym e-mailem i hasłem (trasa me.ts:242 bez własnego rateLimit; ogólny budżet zapisu 60/5 min na sesję). Serwer loguje się z adresu IP GlucareHub i zwraca rozróżnialne kody (bad_credentials, terms, no_connection, locked, ok) – można sprawdzać cudze hasła LibreLinkUp/Dexcom. CHECK_MIN_GAP_MS, który według komentarza (l. 27) ogranicza logowania 'ręcznie i automatycznie', działa tylko w checkDataSource (l. 185). Abbott/Dexcom mogą zablokować wspólny adres wyjściowy, z którego pobierają też wtyczki connect wszystkich kontenerów – wszyscy klienci LibreLinkUp tracą odczyty (no_data).

**Propozycja.** Zastosować ten sam odstęp 60 s per instancja i dzienny limit prób per konto także w setDataSource (oraz rateLimit trasy jak przy checkout). Szacunek: 2 h.

**Test, którego brakuje.** Integracja: dwa PUT /v1/me/data-source w ciągu 60 s z różnymi hasłami → drugi 429 check_throttled, fake cgmCloud.probe wywołany raz.

**Weryfikacja.** setDataSource (data-sources.ts:139-171) nie ma odstępu CHECK_MIN_GAP_MS (używany tylko w checkDataSource l. 185); trasa me.ts:242 bez własnego rateLimit (tylko ogólny budżet 'write' per sesja, rate-budgets.ts). Korekta: synchroniczne probe w API działa tylko przy CGM_CHECK_FROM_API=true (config.ts:278 domyślnie false; runtime.ts:69). W domyślnej konfiguracji PUT zapisuje 'pending' i zleca instance.reconfigure, a orchestrator wywołuje verifySource (orchestrator/handlers.ts:30), zapisując error_code widoczny w GET /v1/me/data-sources – wyrocznia działa asynchronicznie, a każdy PUT dodatkowo odtwarza kontener NS. Atak wymaga płatnej subskrypcji z działającą instancją. Ryzyko blokady wspólnego IP u Abbotta/Dexcomu realne – średnie.

### AUD-080 · średnie · niezawodność · Błąd pobrania instancji nie jest logowany – nie da się ustalić, dlaczego alarm nie doszedł o 3:12
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#6`) · Status: potwierdzone
Miejsce: `backend/src/services/glucose.ts:825`

```
      } catch (e) {
        failed++;
        // następny tick tej instancji: pełne okno (pamięć o zapisanej migawce już nie obowiązuje)
```

**Scenariusz.** Rodzic zgłasza brak alarmu o 3:12. W logach jest tylko zbiorcza linia na tick 'glucose poll: nightscout requests' z failed=1 (l. 846); catch (l. 825-833) nie loguje instanceId, etapu ani czasu, a glucose_snapshots.error trzyma tylko ostatni błąd i jest zerowany przy następnym udanym pobraniu (l. 975-977). Timeout daje AbortError 'This operation was aborted' bez ścieżki (nightscout-reader.ts:21-29), więc nie wiadomo, czy padły odczyty 24 h, statystyki czy backfill. Historii nie da się odtworzyć.

**Propozycja.** W catch logować ctx.log.warn z instanceId, etapem (entries/treatments/devicestatus/stats/profile/backfill/archive), czasem trwania i komunikatem, a w czytniku dołączać ścieżkę do błędu timeoutu. Szacunek: 2 h.

**Test, którego brakuje.** Integracja: reader rzuca dla backfillu → w logach testu wpis z instanceId i stage='backfill'.

**Weryfikacja.** catch w pollGlucose (glucose.ts:825-834) nie woła ctx.log – tylko failed++ i zapis error/error_at w glucose_snapshots (nadpisywany przy kolejnym błędzie, zerowany przy sukcesie l. 974-977). Jedyna linia logu to zbiorcza metryka (l. 843-847) bez instanceId i etapu. HttpNightscoutReader przy timeoucie przerywa AbortControllerem bez dołączenia ścieżki (nightscout-reader.ts:21-32), więc komunikat to ogólny AbortError. Nie da się odtworzyć, który etap zawiódł o konkretnej godzinie. Istotny dług obserwowalności w ścieżce alarmów – średnie.

### AUD-081 · średnie · niezawodność · LIMIT 200 i sortowanie po fetched_at: przy >200 osobach na hoście aktywne osoby nie dostają kontroli, a zawieszone instancje zjadają budżet
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#7`) · Status: potwierdzone
Miejsce: `backend/src/services/glucose.ts:800`

```
      ORDER BY g.fetched_at NULLS FIRST, i.id LIMIT 200`,
```

**Scenariusz.** Plan: ~1000 osób na VPS. Przy GLUCOSE_SOURCE=changestream każde zdarzenie ustawia fetched_at=teraz (l. 1089), więc 200 wierszy z ORDER BY fetched_at to osoby ciche lub z błędem, a controlDue (l. 812) liczy się tylko dla nich. Aktywne osoby ponad limit nigdy nie dostają stats14, wieku sensora (alarm sensor_ending używa device.sensorStartedAt), profilu, backfillu ani godzinnego pełnego okna (edycje, usunięcia, odczyty wsteczne). W trybie poll instancje z błędem/zawieszone (najstarsze fetched_at) idą pierwsze: przy timeoucie 5 s ok. 32 takie instancje zużywają cały budżet 40 s (4 workery, l. 730-731), więc zdrowe nie są odpytywane w tym ticku.

**Propozycja.** Wybierać kandydatów wg terminu kontroli (stats_at, backfilled_at, ostatnie pełne okno) bez stałego LIMIT, a instancje z error_at odsuwać na koniec z rosnącym odstępem. Szacunek: 0,5 dnia.

**Test, którego brakuje.** Integracja: 201 działających instancji w trybie stream ze zdarzeniami dla wszystkich → po 30 min symulowanego czasu stats_at każdej ustawione; wariant poll: 40 instancji z zawieszonym readerem nie blokuje odpytania zdrowej w tym samym ticku.

**Weryfikacja.** Zapytanie (l. 796-802) bierze 200 instancji wg najstarszego fetched_at. W trybie changestream applyGlucoseChange ustawia fetched_at=teraz przy każdym zdarzeniu (l. 1089), więc aktywne osoby ponad 200 nie trafiają do rows i controlDue (l. 812, 995+) ich nie ocenia – brak stats14, wieku sensora, profilu, backfillu i godzinnego pełnego okna. W trybie poll błąd nie aktualizuje fetched_at (catch zapisuje tylko error_at), więc instancje z błędem idą pierwsze; budżet 40 s, 4 workery (l. 730-731, 819) – zawieszone instancje z timeoutem 5 s mogą zjeść tick. Problem ujawnia się dopiero przy >200 instancjach na hosta (beta), stąd średnie.

**To samo zgłoszono też w:** `X-ALARM#8`, `X-SCALE#0`, `X-SCALE#13`

### AUD-082 · średnie · poprawność · Statystyki „14 dni” dla CGM co minutę liczone z ~3 dni (count=4500)
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#8`) · Status: potwierdzone
Miejsce: `backend/src/services/glucose.ts:914`

```
      ns(`/api/v1/entries/sgv.json?count=4500&find[date][$gte]=${from}`),
```

**Scenariusz.** Libre 3 przez Juggluco/xDrip+ wysyła odczyt co minutę (~20 160 dokumentów w 14 dni). Żądanie z count=4500 zwraca tylko najnowsze ~75 h, a buildStats liczy okno from=teraz−14 dni (l. 912, 921): kafel Start pokazuje TIR, GMI, CV i 'noce' z ~3 dni jako 14-dniowe (nights.total≈3, readings 4500 przy expected 4032). Backfill count=27000 (l. 966) obejmuje tak ~19 z 90 dni.

**Propozycja.** Liczyć stats14 z archiwum Postgres (glucose_readings, dopisywanego co tick) albo stronicować zapytanie po dacie zamiast limitu count. Szacunek: 3 h.

**Test, którego brakuje.** Integracja: fake NS z odczytami co 1 min przez 14 dni → stats14.nights.total ≥ 13, a najstarszy odczyt w statystyce ≈ teraz−14 dni.

**Weryfikacja.** Statystyki pobierają count=4500 (l. 914), a buildStats (l. 372-405) liczy z oknem from=teraz−14 dni i expected=(to−from)/5 min; przy CGM co minutę (Juggluco/xDrip+ z Libre) 4500 najnowszych dokumentów to ~75 h, więc TIR/GMI/CV i noce opisane jako 14-dniowe pochodzą z ~3 dni (nights.total≈3). Backfill count=27000 (l. 966) przy 1 odczycie/min obejmuje ~19 dni z 90. Archiwum glucose_readings mogłoby to policzyć poprawnie. Potwierdzone, średnie.

**To samo zgłoszono też w:** `X-SCALE#12`

### AUD-083 · średnie · poprawność · Zapis profilu z panelu zastępuje cały magazyn profili NS jednym profilem i nadpisuje strefę, carbs_hr i delay
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#9`) · Status: potwierdzone
Miejsce: `backend/src/services/ns-sync.ts:118`

```
    store: { [p.name]: store },
```

**Scenariusz.** Osoba na penach ma w Nightscoucie profile 'Dzień' i 'Sport' (albo magazyn wgrany przez AAPS) oraz zmiany profilu w treatments. Edycja bazy w panelu (therapy.ts:244-267) → syncProfiles wysyła nowy dokument, którego store ma tylko jeden profil, ze strefą z ustawień konta zamiast strefy profilu NS (l. 109, therapy.ts:254) i z twardymi carbs_hr=20, delay=20 (l. 106-107). Nowy dokument staje się aktywny: 'Sport' znika, Profile Switch na niego przestaje się rozwiązywać, a przy innej strefie harmonogram bazy przesuwa się o różnicę stref. glucose_snapshots.profile jest potem ustawiany z żądania (l. 155), nie z odczytu NS, więc panel pokazuje sukces bez weryfikacji.

**Propozycja.** Budować dokument z aktualnego magazynu NS (GET /api/v1/profile.json), podmieniając tylko edytowany profil i zachowując jego timezone/carbs_hr/delay, a po POST odczytać profil i porównać. Szacunek: 0,5 dnia.

**Test, którego brakuje.** Integracja: fake NS z dwoma profilami w store i timezone 'America/New_York' → po syncProfiles nowy dokument zawiera oba profile i tę samą strefę.

**Weryfikacja.** profileDoc (ns-sync.ts:99-127) buduje store z jednym profilem, z twardymi carbs_hr: 20, delay: 20 (l. 106-107) i timezone z p.timezone; updateProfile (therapy.ts:244-267) ustawia timezone: tzOf(p) – strefę z ustawień instancji/konta (therapy.ts:91), nie z profilu NS (buildProfile w glucose.ts:275 czyta p.timezone, ale nie jest używany przy zapisie). syncProfiles (l. 133-163) POST-uje nowy dokument, który jako najnowszy staje się aktywny, a glucose_snapshots.profile ustawia z żądania (l. 155), bez odczytu NS. Pozostałe profile magazynu znikają z aktywnego dokumentu. Potwierdzone, średnie.

**To samo zgłoszono też w:** `F-HEALTH#5`

### AUD-084 · średnie · niezawodność · Synchronizacja dziennika, usunięć i profilu poddaje się na zawsze po 20 próbach (~20 min awarii NS)
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#10`) · Status: potwierdzone
Miejsce: `backend/src/services/ns-sync.ts:20`

```
const MAX_ATTEMPTS = 20;
```

**Scenariusz.** Restart NAS, odtworzenie kontenera NS po zmianie źródła danych albo awaria NS dłuższa niż 20 min w nocy. syncJournal co tick (60 s) próbuje każdy wpis pending i zwiększa ns_attempts; po 20 próbach wpis wypada z zapytania (l. 181) na stałe – licznik zeruje tylko edycja wpisu lub przełączenie preferencji. ns_deletions po 20 próbach zostają bez zapisu błędu (l. 234-236), więc usunięty w panelu wpis zostaje w NS. Zmiana profilu (ns_profile_writes) wisi jako pending, a GET /v1/me/therapy pokazuje ją jako bieżący profil (therapy.ts:219, 225).

**Propozycja.** Zastąpić twardy limit polem next_attempt_at z wykładniczym odstępem (np. do 6 h) i zerować próby, gdy instancja znów odpowiada. Szacunek: 3 h.

**Test, którego brakuje.** Integracja: fake NS rzuca przez 25 ticków, potem działa → wpis dziennika ostatecznie 'synced', ns_deletions pusta, profil 'synced'.

**Weryfikacja.** syncJournal filtruje e.ns_attempts < 20 (l. 181-183), ns_deletions d.attempts < 20 (l. 225-228), syncProfiles w.attempts < 20 (l. 141-143); tick opieki domyślnie co 60 s (orchestrator/loops.ts:41), więc ~20 min awarii NS wystarcza. Zerowanie ns_attempts tylko przy edycji wpisu (journal.ts:322) lub przełączeniu preferencji (therapy.ts:142,146). Błąd usunięcia nie zapisuje komunikatu (l. 234-236). GET /v1/me/therapy pokazuje profil pending jako bieżący (therapy.ts:219, 225). Brak wykładniczego odstępu. Potwierdzone, średnie.

**To samo zgłoszono też w:** `F-HEALTH#1`

### AUD-094 · średnie · duplikacja · Reguła strefy osoby, jednostek i wyboru osoby skopiowana w 6–7 serwisach; stats14 liczy noce w innej strefie
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#11`) · Status: potwierdzone
Miejsce: `backend/src/services/glucose.ts:920`

```
    const tz = typeof row.settings?.timezone === 'string' ? row.settings.timezone : 'Europe/Warsaw';
```

**Scenariusz.** i18n/zone.ts:47 ma personZone (ustawienia → konto → Warsaw, z walidacją), ale żaden serwis go nie używa. Kopie: therapy.ts:91, journal.ts:90, share.ts:49, alerts.ts:315 (ustawienia → konto), glucose.ts:920 (tylko ustawienia → Warsaw), glucose.ts:1157 (profil NS → ustawienia → Warsaw), ns-sync.ts:109. Instancja bez settings.timezone (pole opcjonalne, schemas.ts:67) dla konta w America/New_York: 'noce 00–06' w stats14 liczone w czasie Warszawy (18:00–24:00 lokalnie), a raporty i alarmy w strefie konta. Analogicznie unitsOf ×5 (share.ts:48, school.ts:48, therapy.ts:92, alerts.ts:330, shifts.ts:297) + inline journal.ts:89 i glucose.ts:1199 oraz zapytanie 'osoby konta' w school.ts:83, ice.ts:172, share.ts:52, supplies.ts:106, data-sources.ts:99.

**Propozycja.** Użyć personZone() oraz jednego helpera unitsOf/personFor we wszystkich serwisach obszaru. Szacunek: 0,5 dnia.

**Test, którego brakuje.** Unit: dla settings bez timezone i konta 'America/New_York' strefa w pollOne/buildStats, therapy, journal i share jest ta sama; test-grep zakazujący literału 'Europe/Warsaw' w backend/src/services.

**Weryfikacja.** personZone (i18n/zone.ts:47) nie jest nigdzie importowany (grep). Kopie reguły: therapy.ts:91, journal.ts:90, share.ts:49-50, alerts.ts:315 (ustawienia → konto → Warsaw), glucose.ts:920 (tylko ustawienia → Warsaw, bez konta i walidacji), glucose.ts:1157, ns-sync.ts:109. settings.timezone jest opcjonalne (api/schemas.ts:67), więc dla instancji bez strefy i konta w innej strefie stats14 liczy noce 00-06 w czasie Warszawy, a raporty/alarmy w strefie konta – realna rozbieżność. Duplikacja unitsOf również obecna (share.ts:48, school.ts:48, therapy.ts:92). Średnie.

### AUD-085 · średnie · niezawodność · Każdy nieznany status logowania LibreLinkUp traktowany jako złe hasło
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#12`) · Status: potwierdzone
Miejsce: `backend/src/infra/cgm-cloud.ts:64`

```
    if (login.json.status !== 0 || !token || !userId) return { ok: false, error: 'bad_credentials' };
```

**Scenariusz.** Abbott okresowo wymusza nowszą wersję aplikacji (tu stały nagłówek version '4.16.0', l. 17); odpowiedź z innym niezerowym statusem (np. wymóg minimalnej wersji) kończy się kodem bad_credentials. Skutki: PUT /v1/me/data-source odrzuca poprawne hasło komunikatem 'The login or password was not accepted' (data-sources.ts:124, 152), a checkStaleSources oznacza wszystkie źródła linkup jako error i wysyła każdemu właścicielowi e-mail data_source_error z kodem bad_credentials (data-sources.ts:270-279) – masowa, myląca informacja.

**Propozycja.** Mapować na bad_credentials tylko znany status złego hasła, a nieznane statusy na osobny kod (np. 'unsupported') z ostrzeżeniem w logu zawierającym status. Szacunek: 1 h.

**Test, którego brakuje.** Unit cgm-cloud: logowanie zwraca {status: 920, data: {minimumVersion: '4.17.0'}} → error różny od bad_credentials.

**Weryfikacja.** linkup() (cgm-cloud.ts:49-75) obsługuje tylko 429, ≥500, redirect, kroki tou/pp/verifyEmail; każdy inny niezerowy status (np. wymóg minimalnej wersji przy stałym LINKUP_VERSION '4.16.0', l. 17) mapuje na bad_credentials. Skutki: setDataSource odrzuca poprawne hasło komunikatem 'The login or password was not accepted' (data-sources.ts:124,152), a checkStaleSources oznacza źródło jako error i wysyła e-mail data_source_error z kodem bad_credentials (l. 270-279, dedupe raz na dobę). Gdy Abbott wymusi nowszą wersję, prawdopodobnie przestaje też działać wtyczka connect, więc wszystkie źródła linkup staną się 'stale' i dostaną mylący e-mail. Średnie.

### AUD-245 · niskie · bezpieczeństwo · Ochrona CSV przed formułami omijana tekstem zaczynającym się od „-cyfra”
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#13`) · Status: potwierdzone
Miejsce: `backend/src/services/journal.ts:400`

```
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
```

**Scenariusz.** Notatka w Nightscoucie (zapisana przez dowolną osobę z dostępem do Careportalu/API, np. drugiego opiekuna) albo tytuł wpisu "-1+cmd|' /C calc'!A0": warunek !/^-?\d/ uznaje tekst za liczbę i nie dodaje apostrofu; lekarz otwiera CSV z raportu (GET /v1/me/reports/export.csv) w Excelu i komórka staje się formułą. Nieobsłużone są też tabulator i CR na początku. Tę samą funkcję używa eksport leków (meds.ts:459).

**Propozycja.** Pomijać apostrof tylko dla pełnych liczb (/^-?\d+([.,]\d+)?$/), a każdy inny tekst zaczynający się od = + - @ \t \r poprzedzać apostrofem. Szacunek: 30 min.

**Test, którego brakuje.** Unit: csvCell("-1+cmd|' /C calc'!A0") zaczyna się od apostrofu; csvCell('-5') pozostaje '-5'.

**Weryfikacja.** csvCell (journal.ts:396-402): tekst zaczynający się od '-' i cyfry (np. "-1+cmd|' /C calc'!A0") nie dostaje apostrofu; nie obsługuje też \t i \r na początku. Używane w exportCsv (l. 417) i eksporcie leków (meds.ts:459). Notatki NS trafiają do archiwum przez buildTreatments (clipText 120 znaków, bez sanitacji formuł). Eksport pobiera właściciel konta z własnych danych, więc skutek ograniczony – niskie.

### AUD-246 · niskie · poprawność · Usunięcie wpisu w trakcie zapisu do NS zostawia w Nightscoucie osierocony wpis (także węglowodany jako wartość)
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#14`) · Status: potwierdzone
Miejsce: `backend/src/services/ns-sync.ts:213`

```
        `UPDATE journal_entries SET ns_id=$2, ns_state=CASE WHEN updated_at=$3 THEN 'synced' ELSE 'pending' END, ns_synced_at=$4, ns_error=NULL, ns_attempts=0 WHERE id=$1`,
```

**Scenariusz.** Tryb wartości włączony (osoba bez pętli). Rodzic dodaje posiłek 40 g i od razu go usuwa. Jeśli DELETE z panelu (journal.ts:329-339) trafi w trakcie POST w syncJournal: wpis nie miał jeszcze ns_id, więc nie powstaje ns_deletions; POST tworzy w NS 'Carb Correction', a UPDATE nie znajduje wiersza (rowCount niesprawdzany). Węglowodany zostają w Nightscoucie na stałe (COB w NS/xDrip+), choć w panelu wpisu nie ma.

**Propozycja.** Sprawdzać rowCount UPDATE-u i przy 0 dodawać ns_deletions dla zwróconego _id. Szacunek: 1 h.

**Test, którego brakuje.** Integracja z hookiem w fake kliencie NS: usunięcie wpisu między POST a UPDATE → wiersz w ns_deletions z tym _id.

**Weryfikacja.** syncJournal czyta wiersze (l. 175-185), potem POST do NS (l. 205-207) i UPDATE bez sprawdzenia rowCount (l. 212-215). deleteEntry (journal.ts:329-339) dodaje ns_deletions tylko gdy row.ns_id jest już ustawione; usunięcie w oknie między SELECT a UPDATE zostawia w NS wpis bez śladu w panelu (Carb Correction przy trybie wartości, inaczej Note). Okno czasowe wąskie (czas jednego POST, timeout 5 s) – niskie.

### AUD-247 · niskie · poprawność · Teksty wysyłane poza aplikację zakładają rynek PL: notatki NS tylko pl/en/de po dokładnym kluczu locale, „Dziecko”, ICE tylko pl/en
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#15`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/services/ns-sync.ts:47`

```
  const w = WORDS[locale] ?? WORDS.en!;
```

**Scenariusz.** Konto z locale 'de-AT', 'cs' albo 'uk' (format language-REGION dozwolony od migracji 041): WORDS[locale] nie istnieje, więc notatki w Nightscoucie/xDrip+ rodziny są po angielsku z kropką dziesiętną (l. 47-48), także dla Niemca z Austrii. Publiczna karta szkolna podaje nauczycielce w Czechach polskie 'Dziecko' (school.ts:51), a karta ICE ma tylko języki pl/en (ice.ts:35) – na rynki CZ/SK/UA/DE.

**Propozycja.** Rozwiązywać język przez resolveLocale (część językowa), dodać słowniki rynków, a zamiast 'Dziecko' zwracać null i tłumaczyć w aplikacji. Szacunek: 3 h.

**Test, którego brakuje.** Unit: noteText(e, 'de-AT') zawiera 'Mahlzeit'; teacherView z pustym imieniem zwraca childName null.

**Weryfikacja.** WORDS ma tylko pl/en/de (ns-sync.ts:36-40), a noteText szuka po dokładnym kluczu locale. Korekta przykładu: 'de-AT' nie jest dozwolone (i18n/catalog/languages.json: de tylko DE), a storedLocale (i18n/locale-prefs.ts:36-37) zapisuje język z regionem domyślnym jako sam kod ('pl', 'de'), więc pl/de działają. Problem realnie dotyczy języków cs, sk, uk, es, fr, nl (w rejestrze, dozwolonych przez migrację 041) – notatki w NS po angielsku. 'Dziecko' w publicznej karcie szkolnej potwierdzone (school.ts:51), ICE_LANGS = ['pl','en'] (ice.ts:35). Niskie.

### AUD-248 · niskie · poprawność · Profile dzienne raportu gubią dzień zmiany czasu (DST), gdy raport otwarto tuż po północy
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#16`) · Status: potwierdzone
Miejsce: `backend/src/services/analysis.ts:212`

```
    const d = clock(to - i * DAY).day;
```

**Scenariusz.** Raport 14 dni (journal.ts:379) otwarty 5 kwietnia 2026 o 00:30 w Europe/Warsaw: dni wyznaczane jako to − i·24 h trafiają dla dat sprzed zmiany czasu na 23:30 dnia poprzedniego, więc lista nie ma 2026-03-29, a ma dodatkowo 2026-03-22 (sprawdzone w node: …03-28 03-30…). Dotyczy pierwszej godziny po północy przez 14 dni po wiosennej zmianie czasu.

**Propozycja.** Wyznaczać kolejne dni lokalne kalendarzowo (lokalna data 'to' minus i dni) zamiast odejmować 24 h. Szacunek: 1 h.

**Test, którego brakuje.** Unit: dailyProfiles(pts, Date.parse('2026-04-04T22:30:00Z'), 14, 'Europe/Warsaw') zawiera date '2026-03-29'.

**Weryfikacja.** dailyProfiles (analysis.ts:207-235) wyznacza dni jako to − i·24 h. Dla to=2026-04-04T22:30Z (00:30 CEST 5.04) i i=7: 2026-03-28T22:30Z = 23:30 CET 28.03, więc 29.03 (dzień zmiany czasu) wypada z listy, a doliczany jest 22.03; jesienią analogicznie duplikat usuwany przez includes skraca listę. Wywoływane z getReport (journal.ts:379). Dotyczy krótkiego okna po północy – niskie.

### AUD-249 · niskie · dokumentacja sprzeczna z kodem · Komentarz obiecuje pełne dni lokalne w terapii, a kod liczy ostatnie N×24 h
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#17`) · Status: potwierdzone
Miejsce: `backend/src/services/therapy.ts:213`

```
  // pełne dni lokalne: od północy (q.days dni temu) do teraz
  const from = now - q.days * DAY;
```

**Scenariusz.** Rodzic otwiera Terapię o 9:00: pierwszy element days[] obejmuje tylko 15 h, a dzisiejszy 9 h, więc tabela dawek dziennych pokazuje dwa dni z zaniżonym bolusem i węglowodanami obok pełnych (średnie liczone przez q.days są poprawne). Rodzic lub lekarz porównuje te dni z resztą i widzi fałszywy spadek.

**Propozycja.** Liczyć from od lokalnej północy q.days dni temu albo oznaczać w odpowiedzi dni niepełne. Szacunek: 1 h.

**Test, którego brakuje.** Integracja: GET /v1/me/therapy o 09:00 lokalnie → days[0] obejmuje dane od 00:00 albo ma flagę partial.

**Weryfikacja.** getTherapy (therapy.ts:209-216) liczy from = now − q.days·24 h mimo komentarza o pełnych dniach lokalnych; dailyTherapy (l. 171-172) tworzy dni dla t od from co 6 h, więc pierwszy i dzisiejszy dzień są niepełne i mają zaniżone bolus/węglowodany bez flagi. Średnie dzielone przez q.days są poprawne. Niskie.

### AUD-250 · niskie · bezpieczeństwo · Widok linku udostępniania ujawnia subdomenę Nightscouta, a test, który ma tego pilnować, przechodzi tylko dzięki wielkości liter
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#18`) · Status: potwierdzone
Miejsce: `backend/src/services/share.ts:202`

```
    person: personOf(r.subdomain),
```

**Scenariusz.** Nagłówek pliku (l. 19) obiecuje, że link nie pokazuje adresu Nightscouta, a test shifts-share.test.ts:211 sprawdza, że odpowiedź nie zawiera subdomeny. Widok zwraca jednak person = subdomena z wielką pierwszą literą (l. 47, 202); test przechodzi wyłącznie dlatego, że toContain rozróżnia wielkość liter. Odbiorca linku (np. trener) poznaje adres instancji <subdomena>.glucarehub.com, zwykle imię dziecka. Karta szkolna celowo tego unika (school.ts:50-51). Odczyt NS jest zablokowany (AUTH_DEFAULT_ROLES=denied, instance-spec.ts:43), więc skutek ogranicza się do ujawnienia adresu i imienia.

**Propozycja.** Zwracać etykietę lub imię nadane przez właściciela zamiast subdomeny i porównywać w teście bez wielkości liter. Szacunek: 1 h.

**Test, którego brakuje.** W shifts-share.test.ts: expect(JSON.stringify(v.json).toLowerCase()).not.toContain(a.subdomain).

**Weryfikacja.** personOf (share.ts:47) to subdomena z wielką pierwszą literą, zwracana w publicznym widoku (l. 201-202), choć nagłówek pliku (l. 19) deklaruje, że link nie pokazuje adresu Nightscouta. Test shifts-share.test.ts:211 używa JSON.stringify(...).not.toContain(a.subdomain) – rozróżnia wielkość liter, więc przechodzi tylko dzięki kapitalizacji. Karta szkolna celowo używa publicChildName (school.ts:50-51). NS ma AUTH_DEFAULT_ROLES=denied (instance-spec.ts:43), więc ujawniany jest tylko adres/imię – niskie.

**To samo zgłoszono też w:** `F-CARE#13`, `X-ISOLATION#8`

### AUD-251 · niskie · wydajność · Zdarzenie strumienia czeka na blokadę instancji trzymaną przez cały pollOne – strumień wszystkich osób stoi
Obszar: B-GLUCOSE-CARE (`B-GLUCOSE-CARE#19`) · Status: potwierdzone
Miejsce: `backend/src/services/glucose.ts:1045`

```
  return withInstanceLock(c.instanceId, async () => {
```

**Scenariusz.** Przy GLUCOSE_SOURCE=changestream GlucoseStream.handle stosuje zdarzenia sekwencyjnie (glucose-stream.ts:222, 255), a applyGlucoseChange czeka na blokadę instancji. Jeśli w tej chwili pollOne tej instancji robi statystyki 14 dni, profil i backfill 90 dni (kilka etapów po 5 s plus INSERT ~26 tys. wierszy), zdarzenia wszystkich innych osób czekają w kursorze tyle samo – odczyty i alarmy reszty rodzin spóźniają się o czas backfillu jednej instancji (rośnie, jeśli backfill dostanie dłuższy timeout).

**Propozycja.** Nie czekać w handle na zajętą instancję (odłożyć zdarzenie lub requestFull dla niej) albo trzymać blokadę tylko na czas zapisu migawki, a nie całego pollOne. Szacunek: 3 h.

**Test, którego brakuje.** Integracja: reader z opóźnieniem 10 s dla backfillu instancji A, zdarzenie dla A, zaraz potem dla B → migawka B zaktualizowana w < 1 s.

**Weryfikacja.** withInstanceLock (glucose.ts:1010-1018) to kolejka obietnic per instancja; pollGlucose trzyma ją przez cały pollOne (l. 823), łącznie ze statystykami, profilem i backfillem. GlucoseStream przetwarza zdarzenia sekwencyjnie (glucose-stream.ts:220-224, handle l. 237+ z await this.opts.apply), więc zdarzenie instancji w trakcie pollOne wstrzymuje strumień wszystkich osób na czas tego pollOne (kilka etapów po ≤5 s). Dotyczy tylko GLUCOSE_SOURCE=changestream (nie domyślne) – niskie.

## Etap 2a – niezawodność w produkcji

| Punkt | Ocena | Dowód |
|---|---|---|
| 1 | częściowo | Każde HTTP ma timeout (nightscout-reader.ts:21-22 – 5 s, cgm-cloud.ts:41 – 15 s), ale pula Postgres bez statement_timeout/connectionTimeoutMillis (db.ts:17). Połykające catch: glucose.ts:930-932 i 942-944 (profil – świadomie), ns-sync.ts:203-206 (każdy błąd PUT → POST, przyczyna gubiona), ns-sync.ts:234 (błąd DELETE bez treści), cgm-cloud.ts:35-37 (każdy wyjątek = unreachable bez logu). Ponowienia bez odstępu z twardym limitem 20 (ns-sync.ts:20, 181). Błąd części niekrytycznej przerywa krytyczną (glucose.ts:913-979). |
| 2 | spełnione | Archiwum ON CONFLICT DO NOTHING (glucose.ts:1113, 1125, 1136); powtórzone zdarzenie strumienia nic nie dubluje (addMissing glucose.ts:1021-1024, mergeReadings 588-593); token zapisywany dopiero po apply (glucose-stream.ts:276); identifier = id wpisu (ns-sync.ts:73-75); DELETE 404 = sukces (nightscout-reader.ts:49); e-maile z dedupeKey (supplies.ts:255, data-sources.ts:277); optymistyczne odejmowanie zapasów (supplies.ts:229). Zastrzeżenie: ponowienie POST zależy od upsertu NS po identifier – niesprawdzane w CI (nightscout-real.test.ts:16 skipIf). |
| 3 | częściowo | applyGlucoseChange: migawka w transakcji z FOR UPDATE, archiwum po commit (glucose.ts:1046-1100). pollOne: archiwum przed migawką bez transakcji, migawka zależy od statystyk/backfillu (glucose.ts:957-983); archiwum nie odzwierciedla edycji/usunięć NS (1134-1136); deleteEntry dwa zapytania bez transakcji (journal.ts:332-339); profil nie jest odczytywany zwrotnie z NS (ns-sync.ts:150-156); reminded_at przed enqueueEmail bez transakcji (supplies.ts:249-252). |
| 4 | częściowo | Blokada per instancja w pamięci procesu (glucose.ts:1009-1018) + FOR UPDATE OF g w strumieniu (1050), pollMemory w pamięci (753) – poprawne przy jednym orchestratorze na węzeł (main.ts:30). Tryby: FOR UPDATE wiersza instancji + indeks częściowy (modes.ts:203-216). PIN: atomowa rezerwacja próby (share.ts:178-185). Luki: checkStaleSources i syncSupplies bez filtra host_id (data-sources.ts:256-263, supplies.ts:212-218); wyścig deleteEntry z syncJournal (ns-sync.ts:212-215); strumień czeka na blokadę pollOne (glucose.ts:1045). |
| 5 | spełnione | Wszystkie body/query przez zod .strict (journal.ts:50-66, therapy.ts:19-63, meds.ts:100-147, modes.ts:26-38, school.ts:24-36, share.ts:30-36, ice.ts:77-96, data-sources.ts:31-45); tokeny publiczne sprawdzane regexem przed zapytaniem (share.ts:155, school.ts:170, ice.ts:277); dane z NS czyszczone i ograniczane (glucose.ts:65-80, 90, 137, 199, readWindowLists 505-553); CHECK-i w migracjach 008/014/015/032/033. Brak limitu rozmiaru odpowiedzi NS (res.json() na 27 000 dokumentów, nightscout-reader.ts:29). |
| 6 | częściowo | Zegar wstrzykiwany (ctx.clock) w logice; Date.now() tylko w budżetach (glucose.ts:813, ns-sync.ts:170). Strefy z fallbackiem do UTC (analysis.ts:106-118, glucose.ts:385-390), ale reguła strefy osoby skopiowana z rozbieżnością (glucose.ts:920 vs therapy.ts:91); DST gubi dzień w dailyProfiles (analysis.ts:211-212); niepełne dni wbrew komentarzowi (therapy.ts:213-214); tryby: started_at <= now < ends_at (mode-rules.ts:151); okna wygasania linków na instantach UTC (share.ts:165, school.ts:179). |
| 7 | spełnione | Sprzątanie pollMemory (glucose.ts:840) i blokad (1016); timery czytnika zwalniane w finally (nightscout-reader.ts:30-32, 53-55); sleep strumienia czyści timer (glucose-stream.ts:370-378); cache stref ograniczony (i18n/zone.ts:29); archiwum przycinane co godzinę (glucose.ts:1143-1151); INSERT archiwum w paczkach po 5000 (glucose.ts:1120). |
| 8 | spełnione | Strumień nigdy nie blokuje startu: brak replica set/błąd = odpytywanie z ponowieniem rosnącym do 5 min (glucose-stream.ts:12-16, 177-190); nieznana wartość GLUCOSE_SOURCE = poll z ostrzeżeniem (config.ts:747-751); stop() zamyka kursor i klienta (glucose-stream.ts:165-171), main.ts:50-58 zatrzymuje pętle przed strumieniem; po restarcie pusta pamięć = pełne okno (glucose.ts:738-742). |
| 9 | częściowo | Dobre metryki strumienia (glucose_stream_quiet/idle/lost/skipped/reset: glucose-stream.ts:207, 262, 286, 292, 309) i liczniki w glucose_stream_state; jedna linia metryk na tick (glucose.ts:846); connection string wycinany (glucose-stream.ts:92). Brak logu per instancja przy błędzie pobrania (glucose.ts:825-833), w bazie tylko ostatni błąd kasowany przy sukcesie (977), timeout bez ścieżki; brak korelacji tick → alarm. W logach strumienia nazwa bazy ns_<subdomena> (glucose-stream.ts:247, 263) – subdomena bywa imieniem dziecka. |
| 10 | częściowo | Tokeny 192 bity, w bazie SHA-256 + SecretBox z AAD (share.ts:118-124, school.ts:131-138, ice.ts:248-251); trasy publiczne 30/min/IP i no-referrer (public.ts:75-88); każde zapytanie panelu zawężone do account_id/instancji osoby (np. journal.ts:144, meds.ts:213, modes.ts:151, data-sources.ts:101); hasła CGM szyfrowane (data-sources.ts:156) i niezwracane (view: hasPassword); NS z AUTH_DEFAULT_ROLES=denied (instance-spec.ts:43). Luki: PIN 4 cyfry z resetem licznika (share.ts:180), wyrocznia logowań CGM bez odstępu (data-sources.ts:151), hasło CGM jawne w ENV kontenera (instance-spec.ts:46), subdomena w widoku linku (share.ts:202). |
| 11 | częściowo | Migawka i archiwum 90 dni odtwarzalne z Nightscouta (pełne okno po restarcie, backfill co dobę: glucose.ts:963-973); pozycja strumienia z resume tokenem i bezpiecznym resetem (glucose-stream.ts:198-213). Dziennik, leki, pomiary, karty szkolna/ICE, zapasy i tryby istnieją tylko w Postgresie (kopie poza obszarem). Tokeny linków i hasła CGM szyfrowane SecretBox (share.ts:70, data-sources.ts:149) – odtworzenie bez tego samego ENCRYPTION_KEY psuje wyświetlanie linków i pobieranie z chmury (wyszukiwanie po hashu działa). |

## Etap 2b – jakość

| Moduł | Ocena | Poziom | Uzasadnienie | Pierwsza zmiana |
|---|---|---|---|---|
| backend/src/services/glucose.ts | 3/5 | działa, ale | Świetne komentarze „dlaczego” i czyste funkcje build*/increment* z testami, ale 1220 linii łączy pięć odpowiedzialności (budowa, przyrost, zadanie orchestratora, strumień, widok API); pollOne (~135 linii) miesza ścieżkę krytyczną z niekrytyczną; Record<string, any> w PollRow/buildProfile/buildLoop; literał 'Europe/Warsaw' w dwóch miejscach. | Rozdzielić pollOne na etapy z osobną obsługą błędów (migawka → zapis, potem statystyki/profil/backfill/archiwum) i rozbić plik na glucose-build / glucose-poll / glucose-view. |
| backend/src/services/glucose-stream.ts | 4/5 | produkcyjny | Mała klasa z wstrzykiwanym apply i klientem, jasne stany, obsługa zdarzenia-trucizny, resetu pozycji i dwustopniowego heartbeatu; testy integracyjne z fałszywym strumieniem. Minus: sekwencyjne handle zależne od blokady pollOne. | Nie czekać w handle na blokadę zajętej instancji (odłożyć zdarzenie / requestFull). |
| backend/src/services/ns-sync.ts | 3/5 | działa, ale | Jasna polityka bezpieczeństwa dawkowania i idempotencja przez identifier, ale catch-all PUT→POST, twardy limit 20 prób bez odstępu, profil nadpisujący cały magazyn NS, słowniki pl/en/de z dokładnym kluczem locale. | Pole next_attempt_at z wykładniczym odstępem zamiast MAX_ATTEMPTS. |
| backend/src/services/ns-settings.ts | 4/5 | produkcyjny | Jedna whitelista, walidacja jednostek bez zgadywania, testy kontraktu; minus – cichy powrót do domyślnych NS przy niezgodnym schemacie (l. 113) bez logu. | Logować ostrzeżenie, gdy zapisane instanceSettings nie przechodzą schematu. |
| backend/src/services/data-sources.ts | 3/5 | działa, ale | Czytelny przepływ i dbałość o sekrety, ale sondowanie producenta sekwencyjnie w ticku opieki i bez host_id, brak odstępu przy zapisie źródła, wiele `!` na polach Row. | Przenieść checkStaleSources poza ścieżkę alarmów i dodać odstęp 60 s do setDataSource. |
| backend/src/services/therapy.ts | 3/5 | działa, ale | Logika poprawna i zawężona do konta, ale kopie tzOf/unitsOf/person, komentarz o pełnych dniach sprzeczny z kodem, PersonRow.settings jako any. | Użyć wspólnych helperów osoby, strefy (personZone) i jednostek. |
| backend/src/services/analysis.ts | 4/5 | produkcyjny | Czyste funkcje z testami jednostkowymi, jasne nazwy i komentarze; drobne: DST w dailyProfiles, epizod hipo zakłada odczyty co 5 min (l. 137), drugi wariant formatowania czasu lokalnego obok glucose.ts:366. | Wyznaczać dni lokalne kalendarzowo w dailyProfiles i użyć localClock także w buildStats. |
| backend/src/services/journal.ts | 3/5 | działa, ale | Dobre zawężenie do konta i walidacja zod, ale brak testów jednostkowych summarize/itemsFor, deleteEntry bez transakcji, luka w csvCell, a target()/csvCell są importowane przez meds.ts (granica modułów). | Przenieść target i csvCell do modułu współdzielonego i objąć deleteEntry transakcją. |
| backend/src/services/meds.ts | 4/5 | produkcyjny | Jedna funkcja reguł dla zapisu, zmiany i testów, uprawnienie ekranu na każdej trasie, deduplikacja indeksem; zależny od journal.ts (target, csvCell). | Korzystać ze wspólnego modułu osoby/CSV zamiast importu z journal.ts. |
| backend/src/services/modes.ts + mode-rules.ts | 4/5 | produkcyjny | Trzy warstwy granic (zod, CHECK 033, sanitizeMode), migawka wartości w aktywacji, blokada wiersza instancji, testy jednostkowe i integracyjne; kruche ENTITLED_SQL.replace('$2', '$1') (mode-rules.ts:168). | Zastąpić podmianę tekstu SQL funkcją przyjmującą numer placeholdera. |
| backend/src/services/supplies.ts | 4/5 | produkcyjny | Czyste supplyOutlook/nextReminder z testami, optymistyczne odejmowanie; drobne: reminded_at ustawiane przed kolejką e-maili bez transakcji. | Zapis reminded_at i enqueueEmail w jednej transakcji. |
| backend/src/services/school.ts + share.ts + ice.ts | 3/5 | działa, ale | Bezpieczne tokeny, publicCard jako jedno źródło widoku ICE, ukrywanie wartości w szkole; ale trzy kopie generowania/hashowania/linku tokenu i people/onePerson, różne listy statusów w widokach publicznych, PIN z resetem licznika, subdomena w widoku linku. | Wspólny moduł linków publicznych (token, hash, AAD, regex, warunek „konto żyje”) i eskalacja blokady PIN. |
| backend/src/infra/nightscout-reader.ts | 4/5 | produkcyjny | Prosty, z timeoutem i sekretem w nagłówku SHA-1; jeden timeout 5 s dla 60 i 27 000 dokumentów, błąd timeoutu bez ścieżki. | Timeout per wywołanie (dłuższy dla backfillu) i ścieżka w komunikacie błędu przerwania. |
| backend/src/infra/cgm-cloud.ts | 3/5 | działa, ale | Treść odpowiedzi producenta nie wychodzi poza plik, timeouty są; ale `any`, catch-all bez logu, nieznane statusy LinkUp mapowane na bad_credentials, stała wersja aplikacji. | Rozróżnić nieznane statusy (osobny kod + log ze statusem). |

## Co jest dobre i czego nie ruszać

- glucose.ts:59-80 – NOT_STORABLE/clipText/jsonbText: tekst z NS (samotne surogaty, U+0000) nie wywraca zapisu jsonb i nie zamraża migawki.
- glucose.ts:409-442 i 621-722 – opisany model pobierania przyrostowego z kontrolą not_array/saturated/out_of_range/changed/over_limit i pełnym oknem co godzinę.
- glucose.ts:1005-1018 + 1046-1052 – blokada per instancja i FOR UPDATE OF g: odpytywanie nie nadpisuje migawki zaktualizowanej przez strumień.
- glucose-stream.ts:253-268 – zdarzenie, którego nie da się zastosować, pomijane po 3 próbach z pełnym pobraniem tej jednej instancji (nie blokuje innych).
- glucose-stream.ts:198-213 – odrzucony resume token → pełne pobranie wszystkich i nowy strumień, bez utraty danych.
- glucose-stream.ts:279-301 – dwustopniowy heartbeat (5 min ostrzeżenie, 10 min odpytywanie) z licznikami idle_count/lost_count.
- ns-sync.ts:11-14, 66-89 – domyślnie notatka tekstowa; wartości tylko po jawnym potwierdzeniu i bez pętli w 7 dni; opis posiłku z pętli zawsze jako notatka.
- ns-sync.ts:73-75 – identifier = id wpisu dziennika, by ponowienie POST nie dublowało wpisu.
- share.ts:175-191 – atomowa rezerwacja próby PIN: równoległe zgadywanie nie omija limitu (test shifts-share.test.ts:234-238).
- school.ts:189-199 – ukryta wartość cukru nie opuszcza serwera (ani wartość, ani delta).
- ice.ts:116-137 – publicCard jako jedyne źródło widoku publicznego i podglądu właściciela.
- mode-rules.ts:22-101 – tryb może tylko podnieść próg niski; granice w trzech warstwach (zod, CHECK 033, sanitizeMode), urgent_low i no_data poza zasięgiem trybu.
- data-sources.ts:121-136 i cgm-cloud.ts:4-7 – klient dostaje tylko kod błędu; hasło i odpowiedź producenta nie trafiają do API, logów ani audytu.
- domain/glucose-units.ts:15 – jedna stała 18.01559 używana w całym obszarze (glucose.ts:269, meds.ts:184, ns-settings.ts:47, ns-sync.ts:101, journal.ts:413).
- instance-spec.ts:43 – AUTH_DEFAULT_ROLES=denied: znajomość subdomeny nie daje odczytu Nightscouta.

## Do sprawdzenia na produkcji

- Czas odpowiedzi NS na count=27000 i count=4500 na QNAP, także o 02:00 UTC (mongodump): z hosta orchestratora `time curl -s -H 'api-secret: <sha1>' 'http://ns-<sub>:1337/api/v1/entries/sgv.json?count=27000&find[date][$gte]=<ms>' -o /dev/null`; oraz `SELECT instance_id, error, error_at FROM glucose_snapshots WHERE error IS NOT NULL` – szukać 'aborted'.
- Które GLUCOSE_SOURCE działa na produkcji i jak zachowuje się strumień: log 'orchestrator started' (pole glucoseSource) i `SELECT * FROM glucose_stream_state`.
- Czy obraz NS (NS_IMAGE) robi upsert POST /api/v1/treatments po `identifier` (ponowienie po timeoucie PUT nie tworzy duplikatu): na stagingu dwa razy POST tego samego dokumentu i porównać _id; uruchomić nightscout-real.test.ts z NS_REAL_URL.
- Czy /api/v1/treatments.json zwraca dokumenty z isValid:false (miękkie usunięcie przez AAPS NSClient v3) – build* ich nie odfiltrowują: na instancji z AAPS `find[isValid]=false&count=10`.
- Czy nieuwierzytelniony endpoint NS (status.json, /api/v2/properties) ujawnia extendedSettings.connect z hasłem LibreLinkUp/Dexcom z ENV: curl bez tokenu na instancji ze źródłem linkup.
- Kto na hoście ma dostęp do `docker inspect` kontenerów ns-* (CONNECT_*_PASSWORD, API_SECRET, MONGODB_URI w ENV): członkowie grupy docker, docker-guard.
- Aktualna minimalna wersja aplikacji LibreLinkUp i treść odpowiedzi logowania przy zbyt starej wersji – porównać z LINKUP_VERSION '4.16.0' i mapowaniem w cgm-cloud.ts:64.
- Ile instancji ma CGM co minutę: `SELECT instance_id, jsonb_array_length(data->'readings') FROM glucose_snapshots ORDER BY 2 DESC` – wartości bliskie 400 oznaczają obcięte stats14.
- Czas ticku opieki i wpływ zadania sources: `SELECT loop, duration_ms, finished_at FROM orchestrator_heartbeats WHERE loop='care'` w czasie awarii LibreView.
- Linki z PIN-em bez terminu i ślady zgadywania: `SELECT count(*) FROM share_links WHERE pin_hash IS NOT NULL AND expires_at IS NULL`; `SELECT id, pin_fails, locked_until FROM share_links WHERE locked_until IS NOT NULL`.
- Czy coś utknęło po 20 próbach: `SELECT count(*) FROM journal_entries WHERE ns_state='pending' AND ns_attempts>=20`; `SELECT count(*) FROM ns_deletions WHERE attempts>=20`; `SELECT * FROM ns_profile_writes WHERE state='pending' AND attempts>=20`.
- Czy ENCRYPTION_KEY jest przechowywany w kopii oddzielnej od bazy (bez niego po odtworzeniu nie działają linki share/school/ICE w panelu ani pobieranie z LibreLinkUp/Dexcom).
- Ile osób z pętlą AAPS ma włączone odbieranie wpisów z NS (NSClient) – przed zapisem wartości chroni je wyłącznie loop_seen_at z devicestatus.

## Pliki przeczytane w całości

- `backend/src/services/glucose.ts`
- `backend/src/services/glucose-stream.ts`
- `backend/src/services/ns-sync.ts`
- `backend/src/services/ns-settings.ts`
- `backend/src/services/data-sources.ts`
- `backend/src/services/therapy.ts`
- `backend/src/services/analysis.ts`
- `backend/src/services/journal.ts`
- `backend/src/services/meds.ts`
- `backend/src/services/modes.ts`
- `backend/src/services/mode-rules.ts`
- `backend/src/services/supplies.ts`
- `backend/src/services/school.ts`
- `backend/src/services/share.ts`
- `backend/src/services/ice.ts`
- `backend/src/infra/nightscout-reader.ts`
- `backend/src/infra/cgm-cloud.ts`
- `backend/src/domain/glucose-units.ts`
- `backend/src/i18n/zone.ts`
- `backend/src/orchestrator/main.ts`
- `backend/src/services/live-subscriptions.ts`
- `backend/migrations/007_glucose_snapshots.sql`
- `backend/migrations/008_journal_reports.sql`
- `backend/migrations/009_nightscout_sync_therapy.sql`
- `backend/migrations/010_therapy_profile_edit.sql`
- `backend/migrations/014_data_sources.sql`
- `backend/migrations/015_supplies.sql`
- `backend/migrations/019_school.sql`
- `backend/migrations/044_glucose_stream.sql`
