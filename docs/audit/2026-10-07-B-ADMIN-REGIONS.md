# Audyt 2026-10-07 – B-ADMIN-REGIONS: Konsola admina, regiony, domena, i18n backendu

Raport cząstkowy. Zbiorczy raport: [AUDIT-2026-10-07.md](../AUDIT-2026-10-07.md). Kod: `main` 84dbf71.

Przeczytane w całości: 48 plików. Ustalenia: 21 (odrzucone przy weryfikacji: 0).

## Etap 1 – inwentaryzacja obszaru

## B-ADMIN-REGIONS: inwentaryzacja (checkout 84dbf71)

### Moduły

| Plik | Za co odpowiada | Linie | Testy (pliki) | Zależności od innych obszarów |
|---|---|---|---|---|
| backend/src/services/admin-console.ts | granty (nadanie/przedłużenie/odebranie), notatka, karta klienta, płatności, MRR/przychody, aktywność, dziennik audytu, ustawienia panelu, miejsca w becie, zasoby serwerów (metryki CPU), widok buildów AAPS | 775 | integration/admin-console.test.ts, integration/grant-trial.test.ts, integration/plan-entitlements.test.ts, integration/admin-seats.test.ts, integration/admin-regions.test.ts (/servers) | orchestrator/capacity, services/plans (grant features), outbox, audit, aaps/queue-model, host-metrics, admin-regions, admin-limits, domain/capacity |
| backend/src/services/admin-limits.ts | limity AAPS i retencji (override w admin_settings, wersja, blokada), role panelu, podgląd pojemności (dysk, builder, pamięć, kogo dotknie) | 495 | unit/admin-limits.test.ts, integration/admin-limits.test.ts, unit/retention-days.test.ts | orchestrator/capacity, aaps/window (isIanaZone, localParts), domain/retention-days, audit |
| backend/src/services/admin-regions.ts | liczniki per region (osoby, klienci, serwery, miejsca) i rejestr serwerów tylko do odczytu | 91 | integration/admin-regions.test.ts | services/regions, orchestrator/capacity (SLOT_STATUSES) |
| backend/src/services/admin.ts | listy kont/instancji/webhooków, review webhooka, suspend/resume/unsuspend, oznaczenie zwrotu, ponowienie provisioningu | 146 | integration/admin-suspend.test.ts, integration/api.test.ts, integration/webhooks.test.ts, integration/webhook-payload.test.ts, integration/qa-contract.test.ts, integration/pass4.test.ts, integration/contract-backend.test.ts | services/subscriptions (applyEvent), services/webhooks, orchestrator/provisioning, orchestrator/capacity |
| backend/src/services/host-metrics.ts | CPU (/proc/stat delta), RAM (/proc/meminfo), dysk (statfs /) | 64 | brak bezpośrednich (pośrednio /v1/admin/servers w admin-console.test.ts) | fs |
| backend/src/services/host-label.ts | etykieta węzła z HOST_LABEL | 3 | pośrednio integration/server-registry.test.ts | config |
| backend/src/services/system-status.ts | publiczny stan usługi z heartbeatów i sond | 50 | integration/public-status.test.ts, integration/orchestrator-loops.test.ts | orchestrator/loops (orchestrator_heartbeats), services/customer.publicStatus |
| backend/src/services/server-registry.ts | rejestracja HOST_ID w `servers` przy starcie API/orchestratora | 56 | integration/server-registry.test.ts, integration/account-country.test.ts, integration/api-startup.test.ts | api/startup.ts, orchestrator/main.ts |
| backend/src/services/regions.ts | odczyty `regions`, `region_countries`, homeRegionOf | 24 | integration/server-registry.test.ts, integration/account-country.test.ts | domain/regions |
| backend/src/services/region-features.ts | bramka funkcji per region (AAPS) | 33 | unit/region-rules.test.ts, integration/region-aaps.test.ts | live-subscriptions, api/routes/aaps.ts, aaps/service.ts |
| backend/src/services/domain-cutover.ts | przejście domeny instancji: migrate/rollback/expire/notify, bramki zakresu | 573 | integration/domain-cutover.test.ts, integration/instance-address-cutover.test.ts, unit/cutover-scope.test.ts, unit/domain-cutover-args.test.ts, unit/cutover-review.test.ts | infra/traefik-file, orchestrator/routing (legacyAccepted), outbox, scripts/domain-cutover.ts, orchestrator/scheduler (tick legacyHosts) |
| backend/src/services/instance-address.ts | publiczny URL instancji, widok legacy, dopasowanie etykiety legacy | 58 | unit/cutover-scope.test.ts, unit/cutover-review.test.ts, integration/instance-address-cutover.test.ts | domain/subdomain, instance-spec |
| backend/src/services/instance-spec.ts | nazwy (kontener, baza, użytkownik Mongo), host, ContainerSpec Nightscout | 71 | unit/misc.test.ts, unit/docker-guard.test.ts, unit/docker-runtime-ownership.test.ts, unit/traefik-file.test.ts, unit/probe-status.test.ts, unit/instance-host-suffix.test.ts, integration/contract-backend.test.ts | ns-settings, domain/subdomain, infra/docker-runtime (hardening) |
| backend/src/services/urls.ts | szablony URL magic link i powrotu z checkoutu | 6 | pośrednio integration/contract-backend.test.ts, integration/pass4.test.ts | config |
| backend/src/services/restore-instances.ts | odbudowa użytkowników Mongo, kontenerów i tras po odtworzeniu baz | 126 | integration/restore-instances.test.ts | orchestrator/routing, data-sources, instance-spec, ports (mongo, runtime), scripts/restore-instances.ts |
| backend/src/domain/country.ts | lista ISO 3166-1 + XK, normalizeCountry, countryHint | 84 | unit/country.test.ts, unit/currency-vectors.test.ts, app/src/lib/countries.test.ts (parzystość listy) | api/schemas, account-country, locale-prefs |
| backend/src/domain/regions.ts | typy regionów/serwerów, walidatory, resolveRegion | 82 | unit/regions.test.ts, integration/server-registry.test.ts | migracja 037 |
| backend/src/domain/region-rules.ts | flagi funkcji per region (fail closed) | 38 | unit/region-rules.test.ts, integration/region-aaps.test.ts | customer.ts (regionFeaturesOf) |
| backend/src/domain/time.ts | Clock/FakeClock, addDays, addInterval | 69 | unit/time.test.ts + harness i większość integracyjnych (FakeClock) | całe API |
| backend/src/i18n/languages.ts | rejestr języków, „complete”, klucze bezpieczeństwa | 75 | unit/i18n-languages.test.ts, unit/i18n-catalogs.test.ts, unit/i18n-registration.test.ts, integration/account-locale.test.ts | api/schemas, account-locale |
| backend/src/i18n/zone.ts | isValidZone, pickZone, personZone, displayZone, FALLBACK_ZONE | 54 | unit/i18n-zone.test.ts | api/schemas, glucose.ts (tylko isValidZone) |
| backend/src/i18n/glossary.ts + glossary.json | glosariusz terminów per rynek (pusty) | 57 + 5 | unit/i18n-glossary.test.ts, unit/i18n-messages.test.ts | brak użycia produkcyjnego |
| backend/src/i18n/locale.ts | parsowanie/normalizacja tagu, domyślne formaty regionu, resolveLocale | 185 | unit/i18n-locale.test.ts, unit/i18n-format.test.ts, unit/i18n-messages.test.ts, unit/i18n-registration.test.ts | account-locale, api/schemas |
| backend/src/i18n/locale-prefs.ts | forma zapisu locale, prefsOf, registrationLocale, Accept-Language | 110 | unit/i18n-registration.test.ts, integration/account-locale.test.ts | routes/auth.ts, routes/public.ts, customer.ts, account-locale |
| backend/src/i18n/format.ts | formatowanie czasu, dat, liczb, glikemii | 171 | unit/i18n-format.test.ts | brak użycia produkcyjnego |
| backend/src/i18n/messages.ts | msg(): ICU, fallback do EN, kanały text/telegram/email | 333 | unit/i18n-messages.test.ts | brak użycia produkcyjnego |
| backend/src/i18n/catalogs.ts + catalog/*.json | ładowanie katalogów (6 języków) | 50 + 42 | unit/i18n-catalogs.test.ts, unit/i18n-languages.test.ts | languages.ts |
| backend/src/seed.ts | katalog startowy planów, cen, funkcji, trial_days | 85 | test/helpers/harness.ts (wszystkie integracyjne), integration/plan-screens.test.ts, integration/migration-037/041/043/044 | api/main.ts (tylko tryb dev), scripts/seed.ts, migracje 018/030 (ta sama wiedza) |

### Akcje admina

Wszystkie trasy `/v1/admin/*` są w zakresie `requireAdmin` (role=admin + sesja z TOTP, api/app.ts:141-144, 174-178). Rola panelu (`accounts.panel_role`) jest sprawdzana tylko tam, gdzie wpisano „owner”.

| Akcja | Trasa | Rola / 2FA | Audyt (plik:linia) | Odwracalna? |
|---|---|---|---|---|
| Nadanie grantu | POST /v1/admin/grants | każdy admin + 2FA | services/admin-console.ts:151 | tak (DELETE), ale poprzedni grant kasowany bez śladu (admin-console.ts:143) |
| Przedłużenie grantu | POST /v1/admin/grants/:id/extend | każdy admin + 2FA | admin-console.ts:181 | nie wprost (tylko odebranie) |
| Odebranie grantu | DELETE /v1/admin/grants/:id | każdy admin + 2FA | admin-console.ts:202 | tak (ponowne nadanie) |
| Notatka | PUT /v1/admin/clients/:id/note | każdy admin + 2FA | admin-console.ts:212 | tak |
| Miejsca w becie | PUT /v1/admin/settings/seats | owner (admin-console.ts:516) | admin-console.ts:538 | tak |
| Limity | PUT /v1/admin/settings/limits | owner (admin-limits.ts:220) | admin-limits.ts:261 | tak |
| Podgląd limitów | POST /v1/admin/settings/limits/preview | owner (admin-limits.ts:406) | brak (odczyt) | n/d |
| Review webhooka | POST /v1/admin/webhooks/:id/resolve | każdy admin + 2FA | admin.ts:76 (reject), admin.ts:81 (approve) | approve: nie (stosuje zdarzenie płatności) |
| Zawieszenie / wznowienie / zdjęcie zawieszenia | POST /v1/admin/subscriptions/:id/{suspend,resume,unsuspend} | każdy admin + 2FA | services/subscriptions.ts:132 (applyEvent) | tak |
| Oznaczenie zwrotu | POST /v1/admin/payments/:id/mark-refunded | każdy admin + 2FA | admin.ts:137 | nie (brak cofnięcia) |
| Ponowienie provisioningu | POST /v1/admin/subscriptions/:id/retry-provisioning | każdy admin + 2FA | przez applyEvent (orchestrator/provisioning.ts:243 → subscriptions.ts:132) | n/d |
| Kraj konta | PUT /v1/admin/clients/:id/country | każdy admin + 2FA | services/account-country.ts:99 | tak |
| Usunięcie konta | POST /v1/admin/clients/:id/delete-account | owner (admin-account-deletion.ts:102-103) | admin-account-deletion.ts:74, :84 | nie (purge) |
| Cennik | PUT /v1/admin/plans/:id | każdy admin + 2FA | services/plans.ts:637 | tak |
| Kody promocyjne | POST/PATCH /v1/admin/promo-codes | każdy admin + 2FA | services/promo.ts:190, :202 | tak (wyłączenie) |
| Kopia hosta: uruchom / usuń | POST /v1/admin/backups/run, DELETE /v1/admin/backups/:id | każdy admin + 2FA | backup/host-requests.ts:193, :249 | usunięcie: nie |
| Okno budowania AAPS | PUT /v1/admin/aaps/build-window | każdy admin + 2FA (app.ts:147-151) | services/aaps/settings.ts:35 | tak |
| Przejście domeny (migrate/rollback/expire/notify) | CLI scripts/domain-cutover.ts | powłoka operatora | tylko JSON na stdout (scripts/domain-cutover.ts:54-56), bez audit_log | migrate↔rollback; expire nie |
| Wygaszenie starego hosta | tick maintenance (scheduler.ts:109-116) | system | brak (log no-op, domain-cutover.ts:270) | nie |
| Odtworzenie instancji | CLI scripts/restore-instances.ts | powłoka operatora | stdout JSON | nic nie kasuje |

### Regiony i flagi

| Region | Status | Funkcje | Gdzie egzekwowane (plik:linia) |
|---|---|---|---|
| eu-central | active, domyślny (migrations/037_regions.sql:19) | aaps_build: true (domain/region-rules.ts:20) | otwarcie regionu: services/account-country.ts:19-23; region nowej osoby = region serwera HOST_ID: account-country.ts:37-45; FK host+region: 037_regions.sql:56-57; bramka AAPS: api/routes/aaps.ts:66 i services/aaps/service.ts:64 |
| us-east | preparing (037_regions.sql:20), kraje US, CA (037_regions.sql:28) | aaps_build: false (region-rules.ts:21) | 409 region_not_open: account-country.ts:19-23, :58-61, :81; front: kopia w app/src/lib/countries.ts:29, :32 |
| region bez wpisu w REGION_FEATURES | wg tabeli regions | wszystko wyłączone (region-rules.ts:29-33) | jw. |
| status serwera (pending/active/retired), servers.max_instances | rejestr (037_regions.sql:33-43) | — | NIE egzekwowane przy zakładaniu osoby (account-country.ts:39 sprawdza tylko data_region); używane tylko w widokach admin-regions.ts:47, :63 |
| Zgody | brak dziennika zgód regionalnych (migracja 038 zarezerwowana, 037_regions.sql:3) | — | — |

### Katalogi i18n backendu

| Język | Status (catalog/languages.json) | Klucze (wiadomości / wymagane z EN) | Fallback |
|---|---|---|---|
| en | source | 1/1 (`common.days`) + metadane | ostatnie ogniwo, potem placeholder `[i18n:key]` (messages.ts:251-263) |
| pl | reviewed | 1/1 | EN z regułami EN (messages.ts:269-293); „complete” = true, bo EN nie ma żadnego klucza bezpieczeństwa |
| de | draft | 1/1 | EN |
| cs | skeleton | 1/1 | EN |
| sk | skeleton | 1/1 | EN |
| uk | skeleton | 1/1 | EN |
| es, fr, nl | planned | brak pliku | EN |

Alarmy, Telegram i e-maile NIE używają tych katalogów: tekst jest w ternarach PL/EN w services/alerts.ts:169, :173, :236 i infra/mail-templates.ts:24; `msg()`, `format.ts`, `glossary.ts` oraz `pickZone/personZone/displayZone` nie mają żadnego wywołania w kodzie produkcyjnym (tylko testy).

### Weryfikacja ustaleń z poprzedniego przeglądu (w tym obszarze)

| Ustalenie | Stan na 84dbf71 |
|---|---|
| brak data_region w INSERT INTO instances | naprawione: services/customer.ts:243-246 zapisuje `data_region` jawnie |
| ensureLocalServer tylko przy AUTO_MIGRATE | naprawione: api/startup.ts:14-25 rejestruje host zawsze |
| walidator strefy ×2 | nadal: i18n/zone.ts:20 (konstruktor Intl) i services/aaps/window.ts:19 (supportedValuesOf) z inną semantyką (Europe/Kyiv) |
| nazwy krajów ×2, normalizeCountry ×2 | nadal dwie kopie (domain/country.ts, app/src/lib/countries.ts), ale pilnowane testem parzystości (app/src/lib/countries.test.ts:40-44, backend/test/unit/country.test.ts:118-125) |
| US/CA→us-east ×3 | teraz ×2: migracja 037:28 i app/src/lib/countries.ts:29 (test w app przypina literał, nie porównuje z bazą); market.ts korzysta już z REGION_COUNTRIES |
| fmtG ×2 | nadal: services/alerts.ts:168, services/shifts.ts:274, a obok nieużywany i18n/format.ts:147 (trzecia ścieżka) |

## Etap 2 – ustalenia

### AUD-017 · wysokie · poprawność · Grant admina nie przywraca usługi: subskrypcja past_due/suspended z aktywnym grantem dalej idzie do zawieszenia i usunięcia
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#0`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-console.ts:143`

```
    await tx.query(`DELETE FROM admin_grants WHERE subscription_id=$1`, [sub.id]);
```

**Scenariusz.** Karta rodzica nie przeszła, subskrypcja jest past_due. Admin w panelu Granty (lista klientów nie filtruje statusu, app/src/features/admin/console/Grants.tsx:158) nadaje „compensation” bezterminowo; klient dostaje mail admin_access_granted, a GET /v1/me/subscription pokazuje grant i renewalRequired=false (customer.ts:505, :518). adminCreateGrant nie wywołuje applyEvent, a liveSub (admin-console.ts:66) przyjmuje każdy status poza deleted. Grant chroni tylko przed przejściem active→past_due (scheduler.ts:198); suspendAfterGrace (scheduler.ts:217), warnBeforeDeletion i purgeDue grantu nie sprawdzają. Po grace_until stan zmienia się na suspended, kontener Nightscout jest zatrzymywany i nocne alarmy przestają działać. Po retencji następuje purge, a grant zostaje (purge.ts:71 tylko czyści notatkę). Klient nie widzi prośby o płatność, bo w jego oczach ma dostęp.

**Propozycja.** W transakcji nadania i przedłużenia grantu dla subskrypcji past_due/suspended(retention) wywołać zdarzenie przywracające (jak ADMIN_RESUME/PAYMENT_SUCCEEDED z reason=grant), a w suspendAfterGrace/warnBeforeDeletion/purgeDue dodać warunek NOT activeGrantSql; dla pending_payment/failed zwracać 409. Szacunek: 1 dzień.

**Test, którego brakuje.** Test integracyjny: subskrypcja past_due z grace_until w przeszłości → POST /v1/admin/grants → tick maintenance → status nadal active i kontener działa; analogicznie dla suspended z warn_deletion_at w przeszłości (brak scheduled_deletion).

**Weryfikacja.** adminCreateGrant (admin-console.ts:133-167) sprawdza tylko liveSub, czyli status <> 'deleted' (linia 66). Nie wywołuje applyEvent i nie zmienia statusu subskrypcji. activeGrantSql występuje wyłącznie w markOverdue (scheduler.ts:198) i sendRenewalReminders (:249). suspendAfterGrace (:216-219) bierze każde past_due z grace_until <= now, a warnBeforeDeletion i purgeDue grantu nie sprawdzają. Maszyna stanów (domain/state-machine.ts:130, GRACE_EXPIRED -> suspended + reconcile_instance) też nie zna grantów. customer.ts:518 ustawia renewalRequired=false, gdy grant istnieje, więc klient nie widzi prośby o płatność. purge.ts:71 tylko zeruje notatkę. Front nie filtruje klientów po statusie (Grants.tsx:157-158). Scenariusz jest realny i odtwarzalny.

**Sceptyk.** Potwierdzam, sekwencja przechodzi przez wszystkie strażniki. (1) Subskrypcja manual_renewal (próba albo BLIK) przekracza current_period_end bez grantu. markOverdue (scheduler.ts:191-212) stosuje PAYMENT_OVERDUE, więc status zmienia się na past_due i grace_until = koniec okresu + GRACE_DAYS (domyślnie 7, config.ts:346). (2) Admin nadaje grant, czyli dokładnie to, do czego służy „tester”/„compensation”. adminCreateGrant (admin-console.ts:133-167) sprawdza tylko liveSub, czyli status <> 'deleted' (:66), i assertInstances. Kasuje stary grant, wstawia nowy i wysyła mail admin_access_granted, ale nie woła applyEvent i nie zmienia statusu. Lista klientów w dialogu (Grants.tsx:157-158) nie filtruje po statusie. (3) Następny tick: suspendAfterGrace (scheduler.ts:215-219) wybiera status='past_due' AND grace_until <= now bez activeGrantSql. Reguła GRACE_EXPIRED (state-machine.ts:130) ma tylko strażnik gracePassed i daje suspended + reconcile_instance, więc kontener jest zatrzymywany, a Nightscout i jego alarmy przestają działać. (4) warnBeforeDeletion (:221-231) i purgeDue (:233-239) też nie sprawdzają grantu, więc po RETENTION_DAYS dane idą do purge. activeGrantSql występuje tylko w markOverdue (:198) i sendRenewalReminders (:249). (5) Klient dostaje renewalRequired=false, bo !grant (customer.ts:518), i widzi „dostęp przyznany”, więc nie płaci. Jedyną drogą wyjścia z suspended jest ADMIN_RESUME albo płatność. Wpływ: obecnie (beta, ~10 instancji) granty są nadawane właśnie testerom i rodzinie, często po wygaśnięciu próby, więc scenariusz jest bardzo prawdopodobny. Szkodą jest wyłączenie monitoringu glikemii osoby, której admin świadomie dał dostęp, a w końcu skasowanie danych. Docelowo przy ~1000 użytkowników i grantach kompensacyjnych po awariach skala rośnie. Waga wysoka jest uzasadniona.

**To samo zgłoszono też w:** `B-MONEY#6`

### AUD-086 · średnie · niezawodność · Automatyczne wygaszenie starego hosta nie sprawdza, czy mail o zmianie wyszedł ani czy uploadery nadal piszą na stary adres
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#1`) · Status: potwierdzone · Waga zgłoszona: wysokie
Miejsce: `backend/src/services/domain-cutover.ts:383`

```
      if (!row.legacy_host || !row.legacy_until || new Date(row.legacy_until).getTime() > o.now.getTime()) continue;
```

**Scenariusz.** Po cutoverze (proxy krawędzi od 6.10.2026) operator robi migrate, ale zapomina o `--notify --apply` albo mail ma status failed. Po LEGACY_HOST_DAYS=60 dniach tick maintenance (scheduler.ts:109-116, maintenance:true) zdejmuje router `<sub>-gh.xyz-365.com` bez pytania. xDrip/AAPS babci, skonfigurowany na stary URL, dostaje 404/TLS. Odczyty przestają trafiać do Nightscouta, a alarm niskiego cukru oparty na świeżych danych nie ma z czego się policzyć. Zostaje najwyżej alarm braku danych, o ile osoba go ma. Runbook sam przyznaje: „wygaszenie ticka nie pyta o nic i po nim uploader ze starym adresem traci dane po cichu” (deploy/DOMENA-GLUCAREHUB.md:134). Jedynym zabezpieczeniem jest ręczna kontrola w T-14.

**Propozycja.** W gałęzi expire pomijać (z ostrzeżeniem i wpisem do rep.errors) wiersze z domain_notice_sent_at IS NULL albo z outboxem domain_moved ≠ sent, a na 7 dni przed legacy_until wysyłać do admina alert z listą instancji. Szacunek: 4 h.

**Test, którego brakuje.** Test integracyjny runDomainCutover({action:'expire', maintenance:true}) dla wiersza z legacy_until w przeszłości i domain_notice_sent_at NULL: legacy_host zostaje, errors>0; dziś test domain-cutover.test.ts wygasza bez warunku.

**Weryfikacja.** Gałąź expire (domain-cutover.ts:381-397) i expireLocked (:422-437) sprawdzają tylko legacy_host/legacy_until, blocked() i status subskrypcji. domain_notice_sent_at jest wczytywane do Row (:208, :214), ale w expire w ogóle nie jest używane. Stanu outboxu domain_moved też nic nie sprawdza. Tick (scheduler.ts:109-116) woła expire z maintenance:true bez żadnej bramki. LEGACY_HOST_DAYS ma domyślnie 60 (config.ts:245). Runbook deploy/DOMENA-GLUCAREHUB.md:134 sam przyznaje, że wygaszenie ticka nie pyta o nic. Jedynym zabezpieczeniem jest więc ręczna kontrola.

**Sceptyk.** Mechanizm potwierdzam. Gałąź expire (domain-cutover.ts:381-397) filtruje tylko po legacy_host i legacy_until <= now oraz po blocked(row). expireLocked (:422-437) pod blokadą sprawdza tylko stillDue, zeruje legacy_host i legacy_until i przepisuje trasę bez starego Host. domain_notice_sent_at jest wczytane (:208, :214), ale w expire nieużywane. Stanu email_outbox 'domain_moved' nic nie sprawdza. Tick (scheduler.ts:109-116) woła expire z maintenance:true i dryRun:false, a LEGACY_HOST_DAYS ma domyślnie 60 (config.ts:245). Sekwencja: migrate --apply ustawia legacy_until = now+60d (:552), operator pomija `--notify --apply` (backend/deploy/DOMENA-GLUCAREHUB.md:116-117) albo mail jest failed. Pomija też kontrolę T-14 (:134), która jest wyłącznie proceduralna. Po 60 dniach tick zdejmuje router *-gh.xyz-365.com, a uploader (xDrip/AAPS) dostaje 404 i nie trafiają do Nightscouta nowe odczyty. Obniżam wagę do średniej, z trzech powodów. (a) Zdarzenie jest jednorazowe: dotyczy tylko instancji istniejących przed cutoverem (dziś ~10, operator zna je osobiście; część wyłączona przez --except). W docelowym wdrożeniu na ~1000 użytkowników nowe instancje nie mają legacy_host, więc wpływ jest tam zerowy. (b) Lokalne alarmy na telefonie z sensorem (xDrip/AAPS) dalej działają. Tracą zdalni opiekunowie i followerzy Nightscouta, a typowe aplikacje followerów zgłaszają brak danych. (c) Proponowana poprawka, czyli bramka na domain_notice_sent_at, ogranicza tylko część ryzyka. Uploader może pisać na stary adres mimo wysłanego maila, a tego kod nie wykrywa (brak sprawdzenia ruchu na legacy host). Pozostaje realna, cicha utrata zdalnego monitoringu w oknie migracji (wygaszenie ok. 5.12.2026), więc ustalenie nie jest obalone.

### AUD-087 · średnie · bezpieczeństwo · Role panelu support/finance ograniczone tylko w 4 akcjach; mogą zawieszać konta, zatwierdzać webhooki z force, kasować kopie hosta i zmieniać cennik
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#2`) · Status: potwierdzone
Miejsce: `backend/src/api/routes/admin.ts:30`

```
  app.post('/v1/admin/subscriptions/:id/suspend', async (req) => adminSuspend(ctx, principalOf(req).accountId, idParam.parse(req.params).id));
```

**Scenariusz.** Pracownik z panel_role='finance' (migracja 025 opisuje go jako rolę bez zapisu limitów) loguje się z 2FA. requireAdmin (app.ts:141-144) sprawdza tylko role=admin i TOTP. panel_role jest sprawdzane wyłącznie w assertLimitsWriter (seats, limits, preview) i przy delete-account. Ten sam pracownik może więc: zawiesić subskrypcję (kontener stop, alarmy stop), zatwierdzić webhook z force (admin.ts:79), usunąć kopię hosta (routes/admin-backups.ts:16-21), zmienić cenę planu, utworzyć kod 90% i nadać bezterminowy grant Plus. Z zewnątrz rola wygląda na ograniczoną (panel pokazuje ją w adminSettings), a w rzeczywistości ogranicza tylko odczyt kart limitów.

**Propozycja.** Wprowadzić macierz uprawnień per trasa (np. preHandler requirePanelRole(['owner']) dla suspend/resume/webhook approve/backups delete/plans/promo/grants, finance: płatności i zwroty, support: notatki, kraj, retry) i test przechodzący po wszystkich trasach /v1/admin. Szacunek: 1 dzień.

**Test, którego brakuje.** Test integracyjny iterujący po app.printRoutes() dla /v1/admin/* z kontem panel_role='support' i 'finance', oczekujący 403 dla tras zapisu spoza dozwolonej listy.

**Weryfikacja.** requireAdmin (api/app.ts:142-145) sprawdza tylko role=admin i otp. panel_role sprawdzają wyłącznie assertLimitsWriter (admin-limits.ts:174, wołane w admin-limits.ts:220, :406 i admin-console.ts:516) oraz admin-account-deletion.ts:102-103. Trasy suspend/resume, webhooks resolve (approve = force), grants, plans, promo-codes (admin.ts) i backups delete (admin-backups.ts:16-21) nie mają żadnej kontroli roli. Korekta opisu: migracja 025 deklaruje ograniczenie tylko do limitów i podglądu pojemności, więc to luka projektowa (brak macierzy uprawnień), a nie złamanie jawnej obietnicy. Waga średnia jest adekwatna.

**To samo zgłoszono też w:** `F-ADMIN#8`, `X-ISOLATION#3`, `B-API#7`, `B-AAPS#9`

### AUD-088 · średnie · poprawność · Token z --only/--except/CUTOVER_EXCLUDE dopasowuje też krótszą subdomenę (ola-mama → ola)
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#3`) · Status: potwierdzone
Miejsce: `backend/src/services/domain-cutover.ts:228`

```
function tokenMatches(subdomain: string, token: string): boolean {
```

**Scenariusz.** W bazie są dwie osoby: `ola` i `ola-mama`, obie to poprawne subdomeny. Operator uruchamia `domain-cutover.js --only ola-mama --apply`. tokenMatches('ola','ola-mama') liczy etykietę 'ola-mama' jako `ola` z sufiksem '-mama' (HOST_SUFFIX_RE akceptuje), bo legacyLabelMatches dostaje pustą listę dozwolonych sufiksów (instance-address.ts:48-49). W efekcie `ola` też jest migrowana: startuje jej 60-dniowy zegar wygaszenia starego hosta, chociaż operator jej nie wskazał. Odwrotnie, `CUTOVER_EXCLUDE=ola-mama` wyłącza także `ola`, więc jej stary host nigdy nie wygaśnie, a mail nie wyjdzie.

**Propozycja.** W tokenMatches najpierw porównać token z subdomeną dokładnie, a dopasowanie etykiety legacy dopuszczać tylko z sufiksami z konfiguracji (`legacyLabelMatches(subdomain, host, hostSuffixes(cfg))`). Szacunek: 2 h.

**Test, którego brakuje.** Test jednostkowy isCutoverExcluded('ola', cfg, ['ola-mama']) === false i integracyjny migrate z only:['ola-mama'] przy istniejących 'ola' i 'ola-mama' – zmienia tylko jedną.

**Weryfikacja.** tokenMatches('ola','ola-mama') zamienia token na host 'ola-mama.skip.test'. legacyLabelMatches (instance-address.ts:38-51) dostaje etykietę 'ola-mama', która zaczyna się od 'ola-'. Sufiks '-mama' przechodzi isValidHostSuffix (HOST_SUFFIX_RE w domain/subdomain.ts:16-17), a allowedSuffixes nie jest podane, więc linia 49 zwraca true. tokenMatches jest używane i przez inOnly (:288), i przez isCutoverExcluded (:239-241, w tym CUTOVER_EXCLUDE w ticku). Oba skutki opisane w ustaleniu zachodzą.

### AUD-089 · średnie · niezawodność · Wygaszanie w ticku nie zostawia śladu: log to no-op, a błędy wierszy (r.errors) giną
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#4`) · Status: potwierdzone
Miejsce: `backend/src/services/domain-cutover.ts:270`

```
  const log = o.log ?? (() => undefined);
```

**Scenariusz.** Tick maintenance woła runDomainCutover bez `log` (scheduler.ts:111-114) i zapisuje tylko r.changed do raportu. Pętla loguje raport wyłącznie przy errors (loops.ts:99), a r.errors do rep.errors nie trafia. Gdy o 3:12 zniknie router starego hosta albo writeRoute rzuci dla wiersza, w logach i w audit_log nie ma ani słowa. Na pytanie „od kiedy xDrip Ani nie wysyła” zostaje tylko instances.updated_at. CLI cutoveru też pisze tylko na stdout, bez audit_log.

**Propozycja.** Domyślny log przez ctx.log (info dla changed, warn dla error) plus wpis audit 'instance.legacy_host_expired', a w schedulerze dopisywanie r.errors do rep.errors. Szacunek: 2 h.

**Test, którego brakuje.** Test integracyjny runMaintenanceTick z wygasającym legacy_host: oczekiwany wpis audit_log action='instance.legacy_host_expired' i, przy writerze rzucającym błąd, rep.errors niepuste.

**Weryfikacja.** scheduler.ts:111-115 woła runDomainCutover bez log i zapisuje tylko rep.legacyExpired = r.changed. r.errors nie trafia do rep.errors. guard (:316-327) łapie wyjątki wiersza, zwiększa result.errors i loguje przez no-op. Loop (orchestrator/loops.ts:101) loguje tylko res.errors, więc błąd wiersza nie zostawia śladu. Ani expireLocked, ani CLI (scripts/domain-cutover.ts, tylko console.log) nie piszą do audit_log.

### AUD-033 · średnie · poprawność · MRR porównuje kwoty w jednostkach drobnych różnych walut i pokazuje tylko jedną walutę
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#5`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-console.ts:308`

```
  let currency = 'EUR';
```

**Scenariusz.** Są 4 aktywne subskrypcje EUR po 349 (razem 1396 jednostek drobnych) i 1 PLN po 1499. Pętla wybiera walutę o największej sumie jednostek drobnych, czyli PLN (1499 > 1396), choć 4×3,49 EUR to ok. 60 zł. Kafel MRR na Przeglądzie pokazuje 14,99 zł, a 4 klienci EUR znikają. mrr6, paid30d i refunded30d też filtrują tylko tę jedną walutę, a failed30d liczy wszystkie. Przy rynkach PL/CZ/SK/UA i DE/FR (PLN, CZK, EUR) liczba jest systematycznie zaniżona i myląca. Test admin-console.test.ts:221 sprawdza tylko jedną walutę.

**Propozycja.** Zwracać MRR per waluta (mapa currency → minor) albo przeliczać po stałym kursie z konfiguracji z jawnym oznaczeniem, a wybór „głównej” waluty robić po liczbie subskrypcji, nie po sumie jednostek drobnych. Szacunek: 4 h.

**Test, którego brakuje.** Test integracyjny /v1/admin/revenue z 4 subskrypcjami EUR i 1 PLN: odpowiedź zawiera obie waluty (albo EUR jako główną z 4×349).

**Weryfikacja.** adminRevenue (admin-console.ts:278-351) sumuje monthlyMinor per waluta i wybiera walutę z największą sumą jednostek drobnych (linie 308-310). mrr6 (:318-324), paid (:330-333) i refunded (:336-340) filtrują tylko tę walutę, a failed (:334) liczy wszystkie. Ceny 349 EUR i 1499 PLN w jednostkach drobnych istnieją równolegle (seed.ts:7-11, migracja 018:216-218), więc opisany przykład jest arytmetycznie poprawny. Błąd dotyczy tylko wskaźnika w panelu, ale jest systematyczny.

### AUD-090 · średnie · niezawodność · „Alarmy wysłane, 7 dni” liczy wszystkie maile poza magic linkiem i pomija Telegram/SMS/push
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#6`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-console.ts:399`

```
  const alertsSent7d = Number((await ctx.db.query(
```

**Scenariusz.** Kafel w Przeglądzie ma etykietę „Alarmy wysłane, 7 dni” (app/src/features/admin/consoleText.ts:65). Liczba obejmuje payment_received, renewal_reminder, instance_ready, domain_moved, admin_access_* i inne szablony e-mail, ale nie obejmuje alarmów wysłanych Telegramem, SMS-em ani pushem (alert_deliveries, migracja 043). Gdy wysyłka alarmów leży, a działają maile rozliczeniowe, admin nadal widzi liczbę > 0 i nie ma powodu sprawdzać.

**Propozycja.** Liczyć z alert_deliveries (status wysłany, per kanał) i osobno pokazywać nieudane doręczenia z 7 dni. Szacunek: 2 h.

**Test, którego brakuje.** Test integracyjny: tylko mail payment_received w outboxie (sent) → alertsSent7d === 0; dostarczenie alarmu przez Telegram w alert_deliveries → liczba rośnie.

**Weryfikacja.** Zapytanie (admin-console.ts:399-402) liczy wszystkie wysłane maile z email_outbox poza magic_link, w tym rozliczeniowe. Etykieta to 'Alarmy wysłane, 7 dni' (app/src/features/admin/consoleText.ts:65, Overview.tsx:189). Alarmy idą też innymi kanałami: alert_deliveries z migracji 043:66 (Telegram/SMS), których zapytanie nie obejmuje. Maile glucose_alert (alerts.ts:1202, :1221) się liczą, ale giną wśród innych szablonów. Opis jest trafny.

**To samo zgłoszono też w:** `F-ADMIN#7`, `X-ALARM#17`, `X-SCALE#18`

### AUD-091 · średnie · dokumentacja sprzeczna z kodem · Rejestr serwerów jest tylko dekoracją: status pending/retired i max_instances nie blokują zakładania osób
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#8`) · Status: potwierdzone
Miejsce: `backend/src/services/server-registry.ts:12`

```
 * - The first server of an empty registry is `active`. Any later unknown host is `pending` and logged as a warning: an unexpected
```

**Scenariusz.** Komentarz obiecuje, że host w stanie pending nie obsługuje ludzi. regionForNewPerson (account-country.ts:39) sprawdza jednak tylko servers.data_region, a provisioning i capacity w ogóle nie czytają servers. Nowy HOST_ID (pending) albo serwer wycofany (retired) przyjmuje zamówienia. servers.max_instances nie jest nigdzie egzekwowane. Limit miejsc `beta_seats` jest globalny, ale usedSlots liczy per host_id (orchestrator/capacity.ts:11), więc przy dwóch węzłach każdy dostaje pełny limit. Karta regionu (admin-regions.ts:61-64) pokazuje „miejsca” jako sumę max_instances, której nic nie wymusza.

**Propozycja.** W regionForNewPerson wymagać servers.status='active' (inaczej 409 region_not_open) i wliczać max_instances serwera do capacitySnapshot; poprawić opis beta_seats na „na węzeł” albo liczyć globalnie. Szacunek: 4 h.

**Test, którego brakuje.** Test integracyjny: servers.status='pending' dla HOST_ID → POST /v1/checkout zwraca 409; max_instances=1 przy jednej działającej instancji → capacity_full.

**Weryfikacja.** regionForNewPerson (account-country.ts:38-46) sprawdza tylko servers.data_region, bez status. W kodzie (grep 'max_instances' / status serwera) nic nie wymusza status='active' ani servers.max_instances. Kolumny czytają tylko admin-regions.ts:35, :63 i :86-90 do wyświetlenia. Migracja 037:32 deklaruje, że max_instances NULL oznacza tylko globalny limit, czyli wartość niepusta powinna ograniczać. usedSlots liczy per host_id (orchestrator/capacity.ts:10-13), a beta_seats to jedno globalne ustawienie. Dokumentacja jest sprzeczna z kodem.

### AUD-092 · średnie · niezawodność · Zmiana HOST_ID: start bez odmowy, a wszystkie istniejące instancje zostają bez sond, alarmów i kopii
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#9`) · Status: potwierdzone
Miejsce: `backend/src/services/server-registry.ts:50` · **sprawdzone osobiście w kodzie**

```
      ctx.log.warn(fields, 'HOST_ID is not in the server registry: registered as pending (activate it when this host is meant to serve people, or fix HOST_ID if the host is already registered under another id)');
```

**Scenariusz.** Przy przenosinach na VPS (Hetzner) operator wpisuje nowy HOST_ID=hetzner-1. Orchestrator startuje i rejestruje host jako pending z jednym ostrzeżeniem. Wszystkie pętle filtrują instancje po host_id = HOST_ID (scheduler.ts:339, glucose.ts:799, ns-sync.ts:140, glucose-stream.ts:329, backup/service.ts:34), więc instancje z host_id='qnap-test-1' wypadają z sond zdrowia, z oceny alarmów i z nocnej kopii. Przez to, że pending niczego nie blokuje, nowe zamówienia idą na nowy host, więc panel wygląda na działający. Zakaz zmiany HOST_ID jest tylko w dokumentacji (TEST-MODE-QNAP.md:70).

**Propozycja.** Przy starcie orchestratora odmówić startu (exit ≠ 0), gdy HOST_ID nie ma w rejestrze, a istnieją nieusunięte instancje na innych hostach bez żywego heartbeatu; wymusić jawną flagę do świadomej zmiany. Szacunek: 3 h.

**Test, którego brakuje.** Test integracyjny ensureLocalServer/startu orchestratora z instancjami na host_id='old' i HOST_ID='new': oczekiwany wyjątek startu zamiast ostrzeżenia.

**Weryfikacja.** ensureLocalServer (server-registry.ts:18-56) przy nieznanym HOST_ID wstawia pending w regionie domyślnym i tylko ostrzega. orchestrator/main.ts:14 nie przerywa startu. Pętle filtrują po host_id: healthCheck (scheduler.ts:338-340), glucose.ts:799-801, backup/service.ts:34 i inne. Nowy host w regionie domyślnym przechodzi regionForNewPerson, więc przyjmuje zamówienia. Zakaz zmiany jest tylko w deploy/staging/TEST-MODE-QNAP.md:70.

**To samo zgłoszono też w:** `B-ORCH-DB#6`

### AUD-253 · niskie · poprawność · Liczniki Przeglądu ucięte limitami (konta 200, aktywność 500) i liczą zamówienia, nie klientów
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#10`) · Status: potwierdzone · Waga zgłoszona: średnie
Miejsce: `backend/src/services/admin-console.ts:361` · waga ustalona przy scalaniu duplikatów (było: średnie)

```
    `SELECT id, account_id FROM subscriptions WHERE status <> 'deleted' ORDER BY created_at DESC LIMIT 500`,
```

**Scenariusz.** Przy planowanych ok. 1000 użytkowników adminActivity bierze tylko 500 najnowszych subskrypcji, więc „Aktywni dziś n z total” i dzienna aktywność są zaniżone. Kafel „Klienci” to rows.length z GET /v1/admin/accounts?limit=200 (app/src/api/http.ts:603), a backend (admin.ts:18-28) nie zwraca żadnej sumy, więc liczba zatrzymuje się na 200. Do tego to wiersze konto×subskrypcja, a nie konta. Karta regionu liczy jako klientów konta z instancją 'requested' (porzucony checkout) albo 'failed' (admin-regions.ts:40). Nie ma też pojęcia konta testowego, więc konta właściciela są wliczane.

**Propozycja.** Dodać do /v1/admin/accounts i /v1/admin/activity sumy liczone w SQL (count DISTINCT account_id, per status) zamiast liczenia stron na froncie, a w regionach liczyć klientów tylko z instancjami w SLOT_STATUSES. Szacunek: 1 dzień.

**Test, którego brakuje.** Test integracyjny z 600 subskrypcjami: activity.accounts === 600 i /v1/admin/accounts zwraca total === 600.

**Weryfikacja.** adminActivity ucina dane do 500 subskrypcji (admin-console.ts:360-362) i accounts.size liczy tylko z nich. listAdminCustomers (app/src/api/http.ts:603) pobiera ?limit=200 bez paginacji, a Overview.tsx:70 pokazuje rows.length. Backend adminListAccounts (services/admin.ts:18-28) nie zwraca total, a JOIN konto×subskrypcja×instancja daje wiele wierszy na konto. admin-regions.ts:39-41 liczy klientów z każdej nieusuniętej instancji. Przy SEATS_TECHNICAL_MAX=1000 (domain/capacity.ts:17) limity są osiągalne.

**To samo zgłoszono też w:** `X-SCALE#17`

### AUD-093 · średnie · dług projektowy · Backendowy system i18n (msg, format, glosariusz, pickZone) jest nieużywany; alarmy i maile mają osobne ternary PL/EN
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#11`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/i18n/languages.ts:3`

```
 * "complete" means for one: only a complete language is offered for alarms, the bot and e-mails.
```

**Scenariusz.** msg(), format.ts, glossary.ts i pickZone/personZone/displayZone nie mają żadnego wywołania produkcyjnego (grep: tylko testy). Alarmy biorą tekst z `loc === 'pl' ? pl : en` (services/alerts.ts:169, :173, :236), maile z mail-templates.ts:24, a notatki NS z ns-sync.ts:47-48. Katalog EN ma jeden klucz (`common.days`) i zero kluczy bezpieczeństwa, więc isLanguageComplete('pl') zwraca true, chociaż sprawdza pusty zbiór. Klient z CZ/SK/UA (rynki fazy 1) może ustawić cs/sk/uk (schemas.ts:37), a nocne alarmy i tak dostaje po angielsku. Formatowanie glikemii istnieje w trzech wersjach: alerts.ts:168, shifts.ts:274 i i18n/format.ts:147.

**Propozycja.** Przenieść teksty alarmów, Telegrama i maili do catalog/en.json (namespace alert./telegram./night.) i renderować je przez msg()/formatGlucose, a do tego czasu oznaczyć moduł jako nieużywany i nie liczyć „complete” z pustego katalogu. Szacunek: 3 dni.

**Test, którego brakuje.** Test kontraktowy: każdy tekst alarmu wysyłany przez alerts.ts ma klucz w catalog/en.json; isLanguageComplete zwraca false, gdy safetyKeys(en) jest puste.

**Weryfikacja.** Grep potwierdza, że i18n/messages.ts (msg), format.ts, glossary.ts i pickZone nie mają importów produkcyjnych. Używane są tylko languages, locale-prefs, locale i isValidZone. en.json ma jeden klucz common.days, więc safetyKeys jest puste i isLanguageComplete('pl') jest spełnione bezwarunkowo (languages.ts:54-70). alerts.ts:169 to ternary PL/EN. Korekta 1: formatowanie glikemii nie ma trzech kopii. alerts.ts:168 i shifts.ts:274 używają wspólnego formatGlucoseShort (domain/glucose-units.ts:45), więc kopie są dwie. Korekta 2: cs/sk/uk mają status 'skeleton' (catalog/languages.json), API zwraca je jako complete=false, a angielski dla nich to zaprojektowany fallback, nie błąd.

**To samo zgłoszono też w:** `X-KNOWLEDGE#5`

### AUD-094 · średnie · duplikacja · FALLBACK_ZONE miał być jedynym miejscem, a strefa jest wybierana w ponad 10 kopiach o różnej semantyce (UTC, Europe/Kyiv)
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#12`) · Status: potwierdzone
Miejsce: `backend/src/i18n/zone.ts:11`

```
/** Where an unknown zone goes: the zone of the first market. One constant instead of a copy of it in every service that picks a zone. */
```

**Scenariusz.** Literał 'Europe/Warsaw' z własną logiką wyboru występuje w share.ts:50, alerts.ts:315, therapy.ts:91, journal.ts:90, shifts.ts:35, glucose.ts:920, :1157, ns-sync.ts:109, aaps/service.ts:77, aaps/cleanup.ts:82 i admin-limits.ts:297. Jedne kopie odrzucają 'UTC', inne nie, a pickZone nie ma ani jednego wywołania. Walidator ×2 nadal istnieje: aaps/window.ts:19 używa Intl.supportedValuesOf, które w Node 22 (ICU 77) nie zawiera 'Europe/Kyiv' (sprawdzone: false). Konto z UA ze strefą 'Europe/Kyiv' (przyjętą przez isValidZone przy rejestracji) ma więc dzienny limit buildów AAPS liczony od północy warszawskiej, o godzinę przesunięty.

**Propozycja.** Zastąpić lokalne kopie wywołaniem personZone/pickZone z i18n/zone.ts, a isIanaZone usunąć na rzecz isValidZone. Szacunek: 1 dzień.

**Test, którego brakuje.** Test jednostkowy: isIanaZone('Europe/Kyiv') vs isValidZone('Europe/Kyiv') (dziś różne wyniki) oraz test integracyjny limitu AAPS dla konta z timezone='Europe/Kyiv' (reset o 00:00 Kyiv).

**Weryfikacja.** Grep znajduje literał 'Europe/Warsaw' z lokalną logiką w share.ts:50, alerts.ts:315, therapy.ts:91, journal.ts:90, shifts.ts:35, glucose.ts:920 i :1157, ns-sync.ts:109, aaps/service.ts:77, aaps/cleanup.ts:82 i admin-limits.ts:297. pickZone i FALLBACK_ZONE są używane tylko w i18n. isIanaZone (aaps/window.ts:18-21) opiera się na Intl.supportedValuesOf, a komentarz w zone.ts:16-18 sam przyznaje, że ta lista nie ma 'Europe/Kyiv'. accountTz (aaps/service.ts:75-78) zamienia więc Kyiv na Warszawę i dzień limitu przesuwa się o godzinę.

**To samo zgłoszono też w:** `B-GLUCOSE-CARE#11`, `X-ALARM#15`, `B-ALERTS#21`, `X-ISOLATION#15`

### AUD-252 · niskie · niezawodność · Publiczny status maskuje padniętą pętlę opieki na jednym hoście świeżym heartbeatem innego; sama awaria alarmów to tylko „degraded”
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#7`) · Status: potwierdzone-z-korektą · Waga zgłoszona: średnie
Miejsce: `backend/src/services/system-status.ts:25`

```
    `SELECT DISTINCT ON (loop) loop, finished_at, stale_after_ms, failed_tasks FROM orchestrator_heartbeats ORDER BY loop, finished_at DESC`,
```

**Scenariusz.** Tabela ma wiersz per (host_id, loop) (migracja 020), ale serviceState bierze najnowszy wiersz każdej pętli ze wszystkich hostów. Po dodaniu drugiego węzła (VPS albo us-east) orchestrator hosta A stoi, a pętla care hosta B chodzi. /v1/status pokazuje alerts=operational, chociaż osoby na hoście A nie dostają alarmów. Dodatkowo nawet przy jednym hoście care=outage przy działającym maintenance daje status ogólny 'degraded' (linie 46-48), a nie 'outage'.

**Propozycja.** Liczyć stan pętli per host_id z rejestru servers (status active) i brać najgorszy, a care=outage traktować jako outage całości (alarmy to główna usługa). Szacunek: 3 h.

**Test, którego brakuje.** Test integracyjny public-status: dwa host_id, care na jednym przeterminowane, na drugim świeże → components.alerts === 'outage' (dziś 'operational').

**Weryfikacja.** Mechanizm jest prawdziwy: tabela ma PK (host_id, loop) (migracja 020:26-37), a zapytanie bierze najnowszy wiersz pętli ze wszystkich hostów. Dziś produkcja to jeden serwer, więc maskowanie przez drugi host jest hipotetyczne. Druga część to udokumentowana decyzja (komentarz system-status.ts:20: awaria całości dopiero, gdy stoi cały orchestrator). Komponent 'alerts' i tak pokazuje wtedy 'outage' (linia 42). Waga obniżona do niskiej.

### AUD-254 · niskie · poprawność · Podgląd limitów liczy „dzisiejsze” buildy w UTC, a egzekwowanie w strefie Warszawy
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#13`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-limits.ts:353`

```
    `SELECT b.account_id, b.created_at, COALESCE(NULLIF(a.timezone, ''), 'UTC') AS timezone
```

**Scenariusz.** accounts.timezone to 'UTC', dopóki nikt jej nie ustawi (zone.ts:37-38: „UTC means nobody said”). impactedOf przyjmuje UTC jako prawdziwą strefę (zoneOf, linia 297, akceptuje 'UTC'), a aaps/service.ts:77 zamienia 'UTC' na Europe/Warsaw. Między 00:00 a 02:00 czasu polskiego podgląd „ile kont przekroczy nowy limit” liczy inne okno dnia niż faktyczna blokada, więc owner dostaje złą liczbę przed zapisem limitu.

**Propozycja.** Używać w impactedOf tej samej funkcji strefy konta co aaps/service.ts (docelowo personZone z i18n/zone.ts). Szacunek: 1 h.

**Test, którego brakuje.** Test integracyjny previewAdminLimits o 23:30 UTC z buildem z 23:10 UTC dla konta z timezone='UTC' – wynik zgodny z usage() z aaps/service.

**Weryfikacja.** impactedOf (admin-limits.ts:347-361) używa localDayStart, a ten zoneOf (:295-303). isIanaZone dokłada 'UTC' do zbioru (aaps/window.ts:19), więc 'UTC' zostaje UTC. Egzekwowanie w aaps/service.ts:77 zamienia 'UTC' na Europe/Warsaw. Okna dnia różnią się o 1-2 h, a dotyczy to tylko podglądu.

### AUD-255 · niskie · niezawodność · Restore-instances bierze tylko instancje z bieżącym HOST_ID i przy niezgodności kończy się sukcesem z pustym raportem
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#14`) · Status: potwierdzone
Miejsce: `backend/src/services/restore-instances.ts:56`

```
       FROM instances WHERE host_id=$1 AND status IN ('running','stopped','provisioning') ORDER BY subdomain`,
```

**Scenariusz.** Odtworzenie na nowym sprzęcie z innym HOST_ID (np. przy przejściu QNAP→VPS z nowym .env): restore-instances --apply zwraca considered: 0, errors: 0 i kod 0. Runbook (RUNBOOK-ODTWARZANIE.md §8, §11) nie wspomina, że HOST_ID musi być identyczny. Operator po godzinie walki może uznać krok za zrobiony, a żaden Nightscout nie wstaje (deploy/release/README.md:200: skrypt testowany tylko na atrapach).

**Propozycja.** Raportować liczbę nieusuniętych instancji z innym host_id i kończyć kodem ≠ 0, gdy considered=0 przy niepustej tabeli; dopisać wymóg HOST_ID do runbooka. Szacunek: 1 h.

**Test, którego brakuje.** Test integracyjny restoreInstances z instancjami na host_id='old' i config.hostId='new' → report zawiera ostrzeżenie i skrypt kończy się kodem 1.

**Weryfikacja.** Zapytanie (restore-instances.ts:54-58) filtruje po ctx.config.hostId. Skrypt (scripts/restore-instances.ts:30-46) zwraca kod 1 tylko przy errors>0, więc considered=0 kończy się kodem 0. Ryzyko jest jednak małe. Runbook (ops/backup/RUNBOOK-ODTWARZANIE.md:90, :103-110) odtwarza oryginalny .env ze snapshotu, więc HOST_ID zostaje. Lista kontrolna :206 wymaga, żeby podgląd pokazał mongoTenant/container przy każdej instancji, a pusty raport by ją oblał. Waga niska jest właściwa.

### AUD-256 · niskie · poprawność · Zatwierdzenie webhooka poza transakcją nadpisuje review_resolution także przy wyścigu z odrzuceniem
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#15`) · Status: potwierdzone
Miejsce: `backend/src/services/admin.ts:80`

```
  await ctx.db.query(`UPDATE webhook_events SET review_resolution='approved', reviewed_by=$2, reviewed_at=$3, review_reason=$4 WHERE id=$1`, [id, adminId, now, reason]);
```

**Scenariusz.** Dwóch adminów otwiera to samo zdarzenie w manual_review. A klika „odrzuć” (status=rejected), a B w tym samym czasie „zatwierdź”. Sprawdzenie statusu B w linii 69 przeszło przed commitem A, processWebhookEvent zwraca 'already_done', a UPDATE bez warunku statusu wpisuje review_resolution='approved', reviewed_by=B. Audyt pokazuje webhook.review_approved z outcome 'already_done' na zdarzeniu odrzuconym, więc ślad decyzji o płatności jest sprzeczny.

**Propozycja.** Zapis review i audyt wykonać w tej samej transakcji co processWebhookEvent, z warunkiem status='manual_review' na zablokowanym wierszu. Szacunek: 2 h.

**Test, którego brakuje.** Test integracyjny: równoległe resolve(reject) i resolve(approve) → dokładnie jedno się udaje, drugie 409 not_in_review.

**Weryfikacja.** Sprawdzenie statusu (admin.ts:67-69) odbywa się bez blokady. processWebhookEvent (webhooks.ts:78-81) blokuje wiersz i dla statusu 'rejected' zwraca 'already_done', więc płatność nie zostanie zastosowana. Bezwarunkowy UPDATE w linii 80 nadpisuje jednak review_resolution na 'approved' na odrzuconym zdarzeniu, a audyt zapisuje sprzeczny ślad. Skutek dotyczy tylko zapisu, więc waga jest niska.

### AUD-257 · niskie · poprawność · Zasoby serwerów: CPU próbkowane tylko przy otwarciu strony, puste przedziały jako 0%, dane innych węzłów z lokalnego hosta
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#16`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-console.ts:558`

```
    out.push(xs.length ? Math.round((xs.reduce((a, s) => a + Number(s.cpu_pct), 0) / xs.length) * 10) / 10 : 0);
```

**Scenariusz.** Próbka CPU powstaje tylko w GET /v1/admin/servers (linie 565-571) i jest średnią od poprzedniego wywołania w tym procesie, czasem z kilku godzin, zapisaną pod „teraz”. Wykres 24 h ma więc prawie same zera, a nie „brak danych”, i admin uznaje węzeł za bezczynny. Dla obcych węzłów diskTotalGb to dysk lokalnego hosta (`mine ? diskTotal : diskTotal`, linia 624), lokalizacja i nazwa pomijają rejestr (linie 613, 618), status nigdy nie jest 'down', a Mongo zawsze ma 0 GB (linia 636).

**Propozycja.** Próbkować metryki w pętli maintenance orchestratora, zwracać null dla pustych przedziałów, a dla innych węzłów brać label/location z rejestru i stan z heartbeatu. Szacunek: 4 h.

**Test, którego brakuje.** Test jednostkowy seriesOf: przedział bez próbek zwraca null; test integracyjny dwóch hostów sprawdzający, że diskTotalGb obcego węzła nie jest lokalnym.

**Weryfikacja.** host_metric_samples jest zapisywane wyłącznie w adminServers (admin-console.ts:565-572, grep nie znajduje innych miejsc). seriesOf zwraca 0 dla pustego przedziału. Linia 624 ma `diskTotalGb: mine ? diskTotal : diskTotal`. location bierze się z config tylko dla własnego hosta (:619), a name z hostLabelOf, który dla obcego węzła zwraca id (host-label.ts:2-3), mimo że rejestr ma label/location. status nigdy nie jest 'down', a mongo ma na sztywno gb: 0 (:636).

**To samo zgłoszono też w:** `F-ADMIN#15`

### AUD-258 · niskie · poprawność · Grant „12 miesięcy” trwa 360 dni (miesiąc = 30 dni), choć domain/time ma arytmetykę kalendarzową
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#17`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-console.ts:16`

```
const MONTH = 30 * DAY;
```

**Scenariusz.** Admin nadaje fundacji grant „12 miesięcy” (consoleText.ts:159) 1 marca. until wypada 24 lutego następnego roku, a nie 1 marca. Klient dostaje przypomnienie (scheduler.ts:270) i traci dostęp 5 dni wcześniej, niż obiecał admin. To samo dotyczy przedłużenia (linia 179).

**Propozycja.** Liczyć until przez addInterval(now, 'month', months) z domain/time.ts. Szacunek: 1 h.

**Test, którego brakuje.** Test integracyjny: grant 12 miesięcy z 2026-03-01 → until 2027-03-01.

**Weryfikacja.** until = now + months*MONTH (admin-console.ts:138), przedłużenie robi to samo (:179). 12 miesięcy to 360 dni, więc grant nadany 2026-03-01 kończy się 2027-02-24. UI pokazuje '12 miesięcy' (consoleText.ts:159). addInterval istnieje w domain/time.ts:49.

### AUD-269 · niskie · duplikacja · Postęp buildu AAPS liczony w dwóch kopiach (konsola admina i API klienta)
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#18`) · Status: potwierdzone
Miejsce: `backend/src/services/admin-console.ts:645`

```
function buildProgress(status: string, stage: string, started: Date | null, now: Date, medianMs: number): number {
```

**Scenariusz.** buildProgress (admin-console.ts:645-652) i progressOf (aaps/service.ts:102-110) mają te same stałe (95/8/10..90) i tę samą formułę. Zmiana etapów buildera poprawiona w jednym miejscu daje adminowi i klientowi różne procenty tego samego buildu.

**Propozycja.** Wydzielić jedną funkcję do aaps/queue-model.ts i użyć jej w obu miejscach. Szacunek: 30 min.

**Test, którego brakuje.** Test jednostkowy porównujący wynik dla tych samych wejść w obu widokach (po scaleniu zbędny).

**Weryfikacja.** buildProgress (admin-console.ts:645-652) i progressOf (aaps/service.ts:102-110) mają te same stałe 100/95/8/10-90 i tę samą formułę. Różnią się tylko źródłem mediany: medianBuildMs kontra model?.medianMs ?? 20 min. Taki rozjazd może już dziś dawać różne procenty.

### AUD-259 · niskie · duplikacja · Seed powtarza katalog z migracji 018/030 i nic nie pilnuje zgodności
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#19`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/seed.ts:7`

```
export const DEFAULT_PRICE_CELLS = [
```

**Scenariusz.** Plany, ceny (349/3490/1499), funkcje i 15 ekranów są zapisane w seed.ts oraz w migracjach 018_plan_catalog.sql:187-225 i 030_screen_features.sql:14-29. Harness najpierw migruje, potem seeduje z ON CONFLICT DO NOTHING, więc rozjazd seed↔migracja jest niewidoczny w testach. Dev (api/main.ts:12) i produkcja mogą mieć różny katalog.

**Propozycja.** Zostawić katalog tylko w migracjach (seed sprowadzić do no-op albo do asercji zgodności) albo dodać test porównujący SCREEN_FEATURES/DEFAULT_PRICE_CELLS z bazą po samych migracjach. Szacunek: 2 h.

**Test, którego brakuje.** Test integracyjny: świeża baza po migracjach, bez seedPlans → features i plan_prices równe DEFAULT_PRICE_CELLS/SCREEN_FEATURES.

**Weryfikacja.** Duplikacja jest prawdziwa: ceny w seed.ts:7-11 i migracji 018:216-218, ekrany w seed.ts:14-30 i migracji 030. Harness seeduje po migracjach (test/helpers/harness.ts:124). Korekta: nie jest prawdą, że nic nie pilnuje zgodności. test/integration/plan-screens.test.ts:129-158 kasuje funkcje screen_*, wykonuje sam SQL migracji 030 i porównuje klucze z SCREEN_FEATURES. Niesprawdzone zostają tylko ceny (DEFAULT_PRICE_CELLS) i etykiety ekranów.

### AUD-308 · niskie · duplikacja · Front ma na sztywno region us-east zamknięty i kraje US/CA; otwarcie regionu w bazie wymaga wydania frontu
Obszar: B-ADMIN-REGIONS (`B-ADMIN-REGIONS#20`) · Status: potwierdzone
Miejsce: `app/src/lib/countries.ts:29`

```
export const REGION_COUNTRIES: Readonly<Record<string, readonly string[]>> = { 'us-east': ['US', 'CA'] };
```

**Scenariusz.** Właściciel otwiera us-east (UPDATE regions SET status='active'). Backend przyjmuje zamówienia z US/CA, ale formularz od razu pokazuje listę oczekujących dla WAITLIST_COUNTRIES (countries.ts:32-39), więc klienci z USA nie mogą zamówić, dopóki nie wyjdzie nowy build frontu. Test countries.test.ts:101-102 przypina literał, a nie zgodność z region_countries.

**Propozycja.** Udostępnić publiczny odczyt regionów (status + kraje) i budować WAITLIST_COUNTRIES z odpowiedzi API. Szacunek: 4 h.

**Test, którego brakuje.** Test kontraktowy front↔backend: REGION_COUNTRIES i CLOSED_REGIONS równe zawartości regions/region_countries po migracji 037.

**Weryfikacja.** countries.ts:29-39 ma na sztywno REGION_COUNTRIES, CLOSED_REGIONS=['us-east'] i WAITLIST_COUNTRIES. wizard/country.ts:25 od razu kieruje US/CA na listę oczekujących. Komentarz (:24-28) sam to przyznaje jako tymczasowe (IF6). Otwarcie regionu i tak wymaga serwera w us-east (regionForNewPerson), więc to nie jest samo UPDATE regions. Waga niska.

## Etap 2a – niezawodność w produkcji

| Punkt | Ocena | Dowód |
|---|---|---|
| 1 | częściowo | Puste catch z komentarzem tylko przy /proc i statfs (host-metrics.ts:33, :49, :61) oraz w reporterze i18n (messages.ts:206-208) – celowe. Błędy wierszy cutoveru liczone (domain-cutover.ts:309-320), ale w ticku log = no-op (domain-cutover.ts:270), a r.errors nie trafia do raportu pętli (scheduler.ts:111-115). restore-instances łapie błąd per instancję i liczy errors (restore-instances.ts:119-122). Brak timeoutów nie dotyczy (I/O tylko do Postgresa i plików). |
| 2 | spełnione | ensureLocalServer idempotentny pod advisory lock (server-registry.ts:22-46); powiadomienie o domenie z dedupe_key i znacznikiem (domain-cutover.ts:444-486); restore tylko ensure*, istniejący kontener nietknięty (restore-instances.ts:84, :91-93); mark-refunded idempotentny (admin.ts:134); drugi migrate nie przedłuża legacy_until (domain-cutover.ts:548). |
| 3 | częściowo | Limity i miejsca: zapis + audyt w jednej transakcji (admin-limits.ts:232-266, admin-console.ts:526-542). Grant nie zmienia cyklu życia subskrypcji (admin-console.ts:142-163; scheduler.ts:217). Approve webhooka: przetworzenie, review i audyt w osobnych krokach (admin.ts:79-81). expireLocked: najpierw commit w bazie, potem plik (domain-cutover.ts:423-435) – bezpieczna kolejność; migrateOne: najpierw plik, potem baza (domain-cutover.ts:550-554), ponowienie naprawia. |
| 4 | częściowo | Blokady: pg_advisory_xact_lock dla seats/limits/rejestru (admin-console.ts:527, admin-limits.ts:233, server-registry.ts:23), FOR UPDATE przy wygaszaniu (domain-cutover.ts:424-427), wersja 409 stale_version (admin-limits.ts:236-238). Wyścig reject/approve (admin.ts:69, :80). beta_seats globalne, a liczone per host (orchestrator/capacity.ts:11). Status publiczny nie rozróżnia hostów (system-status.ts:25). |
| 5 | spełnione | Zod na trasach admina (api/schemas.ts:101-116, routes/admin.ts:15-16), ręczna walidacja limitów z błędami pól (admin-limits.ts:192-217, :405-431), normalizeCountry sprawdza kształt przed toUpperCase (domain/country.ts:44-54), Accept-Language obcięte do 1000 znaków i 30 zakresów (locale-prefs.ts:76), tag ≤35 znaków (locale.ts:75), strefa ≤64 (zone.ts:21), argumenty CLI cutoveru (domain-cutover.ts:45-81). |
| 6 | częściowo | Zegar wstrzykiwany w serwisach (admin-console.ts:138, admin.ts:66, domain-cutover.ts:259), arytmetyka okresów w UTC (domain/time.ts:49-69). Wyjątki: Date.now w cache limitów (admin-limits.ts:122), miesiąc = 30 dni w grantach (admin-console.ts:16), dzień UTC zamiast strefy konta w podglądzie (admin-limits.ts:353), Europe/Kyiv odrzucane przez isIanaZone (aaps/window.ts:19-21), statystyki „dziś” w UTC (admin-console.ts:694). |
| 7 | spełnione | Ograniczone cache: locale.ts:59-64 (512), format.ts:35-45 (2048), zone.ts:30 (512), messages.ts:177-178, :202, :215; czyszczenie próbek CPU starszych niż 2 dni (admin-console.ts:571). Drobne N+1: grantDto per grant (admin-console.ts:113), kolejka buildów (admin-console.ts:678-684). |
| 8 | częściowo | Rejestracja hosta przy starcie API i orchestratora (api/startup.ts:14-25, orchestrator/main.ts:13-14); HOST_ID sprawdzany tylko pod kątem długości (server-registry.ts:20); nieznany HOST_ID przy istniejących instancjach daje tylko ostrzeżenie (server-registry.ts:49-51); graceful shutdown orchestratora (orchestrator/main.ts:46-59). |
| 9 | częściowo | Wygaszanie starego hosta bez logu i audytu (domain-cutover.ts:270), CLI cutoveru tylko na stdout (scripts/domain-cutover.ts:54-56); „Alarmy wysłane” liczy maile rozliczeniowe (admin-console.ts:399-401); status publiczny maskuje host (system-status.ts:25); reporter i18n przez console.* bez requestId (messages.ts:180-185); dziennik admina tylko 200 ostatnich wpisów (admin-console.ts:456). Plus: heartbeat bez danych klientów (system-status.ts:9-31), logi zmian limitów bez danych osobowych (admin-limits.ts:158-161). |
| 10 | częściowo | Cały /v1/admin za role=admin + TOTP (api/app.ts:141-144); owner wymagany tylko dla limitów, miejsc i usunięcia konta (admin-limits.ts:174-179, admin-account-deletion.ts:102-103), reszta zapisu dla każdej roli (routes/admin.ts:25-91, routes/admin-backups.ts:11-21). Kontener NS: AUTH_DEFAULT_ROLES=denied (instance-spec.ts:43), CapDrop ALL, no-new-privileges, PidsLimit (infra/docker-runtime.ts:74); MONGODB_URI z hasłem w env (instance-spec.ts:24) – standard Nightscouta. Region fail closed (region-rules.ts:29-33). |
| 11 | częściowo | restore-instances odtwarza użytkownika Mongo, kontener i trasę z Postgresa i ENCRYPTION_KEY, domyślnie jako podgląd (restore-instances.ts:52-126), z jasnym błędem złego klucza (restore-instances.ts:43-50); działa tylko dla host_id = HOST_ID (restore-instances.ts:56); testowany wyłącznie na atrapach (backend/deploy/release/README.md:200). |

## Etap 2b – jakość

| Moduł | Ocena | Poziom | Uzasadnienie | Pierwsza zmiana |
|---|---|---|---|---|
| backend/src/services/admin-console.ts | 3/5 | działa, ale | 775 linii, 8 niezależnych odpowiedzialności (granty, przychody, aktywność, dziennik, ustawienia, miejsca, serwery, buildy). Tylko jeden test bezpośredni (integracja przez HTTP). Grant nie jest powiązany z cyklem życia subskrypcji, MRR jest jednowalutowe, są N+1, duplikat buildProgress, `!` i `as` na wynikach SQL. Komentarze „dlaczego” są tylko miejscami (np. 195-196, 479-480). | Naprawić nadawanie grantu (przywrócenie past_due/suspended) i wydzielić granty do services/grants.ts, a przychody i aktywność do osobnego modułu. |
| backend/src/services/admin-limits.ts | 4/5 | produkcyjny | Dobra dokumentacja polityki (1-19), wersjonowanie i blokada, walidacja pól z czytelnymi błędami, retencja RODO dociskana i logowana raz. Mankamenty: Date.now zamiast ctx.clock (122), własny wybór strefy (296-304) i role panelu mieszane z limitami. | Przenieść panelRoles/assertLimitsWriter do osobnego modułu uprawnień i użyć wspólnej funkcji strefy konta. |
| backend/src/services/admin.ts | 3/5 | działa, ale | Krótkie funkcje, transakcje przy suspend/resume i zwrocie. Approve webhooka poza transakcją, a lista kont zwraca złączenie bez sum i bez paginacji po kontach. | Objąć approve/reject jedną transakcją z warunkiem status='manual_review'. |
| backend/src/services/admin-regions.ts + regions.ts + server-registry.ts + domain/regions.ts + domain/region-rules.ts + region-features.ts | 4/5 | produkcyjny | Czyste funkcje domenowe, fail closed, złożony FK host+region, idempotentna rejestracja pod blokadą, dwie linie bramki AAPS. Rejestr (status, max_instances) nie jest jednak egzekwowany, a komentarze obiecują więcej, niż robi kod. | Wymagać servers.status='active' w regionForNewPerson i wliczać max_instances do pojemności. |
| backend/src/services/host-metrics.ts + host-label.ts + system-status.ts | 3/5 | działa, ale | Proste i bez danych klientów, ale CPU zależy od tego, kiedy ktoś otworzy stronę, etykieta węzła ma dwa źródła (env i rejestr), a status publiczny nie rozróżnia hostów. | Liczyć heartbeat per host z rejestru i próbkować metryki w pętli orchestratora. |
| backend/src/services/domain-cutover.ts | 3/5 | działa, ale | Staranne bramki (--apply, CutoverRefused, held/excluded), blokada przy wygaszaniu, sporo testów. Jednak 573 linie z czterema akcjami w jednej funkcji, dopasowanie tokenów za szerokie, wygaszanie bez warunku powiadomienia i bez logu w ticku. | Zablokować automatyczne expire bez wysłanego domain_moved i podpiąć log/audit w ticku. |
| backend/src/services/instance-spec.ts + instance-address.ts + urls.ts | 5/5 | produkcyjny | Jedno miejsce budowy hosta i specyfikacji kontenera, whitelist env, AUTH_DEFAULT_ROLES=denied, healthcheck, czyste funkcje dobrze pokryte testami. | W legacyLabelMatches wymagać jawnej listy sufiksów (bez domyślnego „dowolny poprawny”). |
| backend/src/services/restore-instances.ts | 4/5 | działa, ale | Podgląd domyślnie, nic nie kasuje, jasny raport i błąd klucza. Ogranicza się do bieżącego HOST_ID bez ostrzeżenia, testowany tylko na atrapach. | Raportować instancje z innym host_id i kończyć kodem ≠ 0 przy pustym wyniku. |
| backend/src/domain/country.ts + backend/src/domain/time.ts | 5/5 | produkcyjny | Czyste, udokumentowane, z testami wektorów i parzystości front/back. Jedyny drobiazg: FakeClock w module produkcyjnym. | Przenieść FakeClock do test/helpers. |
| backend/src/i18n/* | 3/5 | działa, ale | Kod wysokiej jakości (total functions, ograniczone cache, escaping per kanał, wektory kontraktowe), ale messages/format/glossary/pickZone nie są używane w produkcji. Katalogi mają po jednym kluczu, a „complete” liczone jest z pustego zbioru kluczy bezpieczeństwa. | Przenieść teksty alarmów z services/alerts.ts do catalog/en.json i renderować przez msg(). |
| backend/src/seed.ts | 3/5 | działa, ale | Idempotentny, ale powtarza wiedzę z migracji 018/030 bez testu zgodności i ma zasięg tylko dev/skryptu. | Zastąpić seed asercją zgodności z katalogiem po migracjach. |

## Co jest dobre i czego nie ruszać

- Cały zakres /v1/admin/* za role=admin i sesją z TOTP w jednym hooku zakresu, więc nowa trasa nie ominie 2FA (backend/src/api/app.ts:141-144, :174-178).
- Optymistyczne wersjonowanie + pg_advisory_xact_lock + 409 stale_version przy zapisie limitów i miejsc (backend/src/services/admin-limits.ts:232-238; backend/src/services/admin-console.ts:526-531).
- Retencja RODO dociśnięta do 30–90 przy odczycie efektywnym, z jednorazowym ostrzeżeniem bez danych klientów (backend/src/services/admin-limits.ts:135-164).
- Flagi regionów fail closed: region bez wpisu ma wszystko wyłączone (backend/src/domain/region-rules.ts:15-33), a bramka AAPS ma dwie linie: hook tras i resolver osoby (backend/src/services/region-features.ts:23-33; backend/src/services/aaps/service.ts:64).
- Złożony FK instances(host_id, data_region) → servers(id, data_region) i 409 region_not_open zamiast 500 (backend/migrations/037_regions.sql:56-57; backend/src/services/account-country.ts:37-45).
- normalizeCountry sprawdza kształt przed toUpperCase (ß, ﬁ, ſ) i ma test parzystości z frontem (backend/src/domain/country.ts:40-54; app/src/lib/countries.test.ts:40-44).
- Rejestracja HOST_ID idempotentna, pod blokadą, nie nadpisuje edycji (backend/src/services/server-registry.ts:22-46); po poprzednim przeglądzie rejestracja działa niezależnie od AUTO_MIGRATE (backend/src/api/startup.ts:14-25).
- Cutover: dry-run domyślnie, --apply wymaga --only albo --all-confirmed z denylistą, odmowa przy nieznanej nowej domenie (backend/src/services/domain-cutover.ts:44-81, :123-139, :168-174, :331-335); wygaszanie pod FOR UPDATE nie wpisuje starego hosta z powrotem (domain-cutover.ts:421-437).
- restore-instances: podgląd domyślnie, nic nie kasuje, czytelny błąd złego ENCRYPTION_KEY (backend/src/services/restore-instances.ts:43-50, :83-118).
- Specyfikacja kontenera NS: AUTH_DEFAULT_ROLES=denied, heap z limitu pamięci, env z whitelisty, bez etykiet traefik w trybie file (backend/src/services/instance-spec.ts:23, :43-46, :52-61) oraz hardening w runtime (backend/src/infra/docker-runtime.ts:71-75).
- msg() nigdy nie rzuca, waliduje argumenty plural, escapuje wartości per kanał i ma wyraźny placeholder (backend/src/i18n/messages.ts:238-263, :301-310) – gotowe do podpięcia pod alarmy.
- Dziennik admina pokazuje akcje spoza słownika tylko, gdy pasują do SAFE_ACTION (backend/src/services/admin-console.ts:435-439).
- Oznaczenie zwrotu idempotentne, pod FOR UPDATE, z warunkiem wpisu received_on_admin_suspended (backend/src/services/admin.ts:126-140).

## Do sprawdzenia na produkcji

- Role panelu: `SELECT email, panel_role, totp_enabled FROM accounts WHERE role='admin' AND deleted_at IS NULL` – czy poza ownerem istnieją konta support/finance, które dziś mają pełny zapis.
- Granty na nieaktywnych subskrypcjach: `SELECT s.id, s.status, s.grace_until, s.warn_deletion_at FROM admin_grants g JOIN subscriptions s ON s.id=g.subscription_id WHERE (g.until IS NULL OR g.until > now()) AND s.status <> 'active'` – każdy wiersz to osoba, której grozi zawieszenie mimo grantu.
- Stan cutoveru przed wygaszeniem: `SELECT subdomain, legacy_host, legacy_until, domain_notice_sent_at FROM instances WHERE legacy_host IS NOT NULL ORDER BY legacy_until` oraz `SELECT status, count(*) FROM email_outbox WHERE template='domain_moved' GROUP BY 1`; w logach dostępu Traefika (edge-proxy) policzyć żądania na hosty `*-gh.xyz-365.com` z ostatnich 7 dni per host.
- Kolizje prefiksów dla tokenów cutoveru: `SELECT a.subdomain, b.subdomain FROM instances a JOIN instances b ON b.subdomain LIKE a.subdomain || '-%' WHERE a.status<>'deleted' AND b.status<>'deleted'` i porównanie z CUTOVER_EXCLUDE / RESERVED_SUBDOMAINS_EXTRA.
- Spójność HOST_ID: `SELECT host_id, count(*) FROM instances WHERE status<>'deleted' GROUP BY 1`, `SELECT id, data_region, status, max_instances FROM servers` i HOST_ID z .env.testmode/.env.staging – muszą wskazywać ten sam host.
- Heartbeaty: `SELECT host_id, loop, finished_at, stale_after_ms, failed_tasks FROM orchestrator_heartbeats` – czy są wiersze po starych HOST_ID i czy /v1/status zgadza się z rzeczywistym stanem pętli care.
- Strefy kont z rynków docelowych: `SELECT timezone, count(*) FROM accounts GROUP BY 1` – czy są 'Europe/Kyiv' (odrzucane przez isIanaZone) i ile kont ma domyślne 'UTC'.
- Waluty w MRR: `SELECT price_currency, count(*), sum(locked_price_minor) FROM subscriptions WHERE status IN ('active','past_due') GROUP BY 1` – porównać z kaflem MRR w panelu.
- Metryki hosta w kontenerze na QNAP: porównać ramTotalGb/ramUsedGb i dysk z /v1/admin/servers z `free -m` i `df` na NAS-ie (czy /proc/meminfo w kontenerze pokazuje cały NAS, a statfs('/') wolumen Dockera).
- restore-instances nigdy nie działał z prawdziwym Mongo i docker-guardem (backend/deploy/release/README.md:200): wykonać próbę DR (§15 runbooka) na osobnej maszynie i sprawdzić `mongoTenant: present`, `container: present` dla każdej instancji.
- Język alarmów: dla konta z locale cs/sk/uk wyzwolić testowy alarm i sprawdzić, w jakim języku przychodzi e-mail i Telegram (oczekiwany wynik według kodu: angielski).

## Pliki przeczytane w całości

- `backend/src/services/admin-console.ts`
- `backend/src/services/admin-limits.ts`
- `backend/src/services/admin-regions.ts`
- `backend/src/services/admin.ts`
- `backend/src/services/host-metrics.ts`
- `backend/src/services/host-label.ts`
- `backend/src/services/system-status.ts`
- `backend/src/services/server-registry.ts`
- `backend/src/services/regions.ts`
- `backend/src/services/region-features.ts`
- `backend/src/services/domain-cutover.ts`
- `backend/src/services/instance-address.ts`
- `backend/src/services/instance-spec.ts`
- `backend/src/services/urls.ts`
- `backend/src/services/restore-instances.ts`
- `backend/src/domain/country.ts`
- `backend/src/domain/regions.ts`
- `backend/src/domain/region-rules.ts`
- `backend/src/domain/time.ts`
- `backend/src/i18n/languages.ts`
- `backend/src/i18n/zone.ts`
- `backend/src/i18n/glossary.ts`
- `backend/src/i18n/glossary.json`
- `backend/src/i18n/locale.ts`
- `backend/src/i18n/locale-prefs.ts`
- `backend/src/i18n/format.ts`
- `backend/src/i18n/messages.ts`
- `backend/src/i18n/catalogs.ts`
- `backend/src/i18n/catalog/en.json`
- `backend/src/i18n/catalog/pl.json`
- `backend/src/i18n/catalog/de.json`
- `backend/src/i18n/catalog/cs.json`
- `backend/src/i18n/catalog/sk.json`
- `backend/src/i18n/catalog/uk.json`
- `backend/src/i18n/catalog/languages.json`
- `backend/src/seed.ts`
- `backend/src/api/routes/admin.ts`
- `backend/src/api/routes/admin-backups.ts`
- `backend/src/api/startup.ts`
- `backend/src/services/account-country.ts`
- `backend/src/services/grants.ts`
- `backend/src/orchestrator/capacity.ts`
- `backend/src/orchestrator/main.ts`
- `backend/scripts/restore-instances.ts`
- `backend/scripts/seed.ts`
- `backend/scripts/domain-cutover.ts`
- `backend/migrations/037_regions.sql`
- `backend/migrations/025_admin_panel_role.sql`
