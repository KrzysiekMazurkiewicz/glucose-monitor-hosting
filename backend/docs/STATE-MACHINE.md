# Maszyna stanów subskrypcji

Źródło prawdy: `src/domain/state-machine.ts` – **czysta funkcja** `transition(from, event, ctx) → {ok, to, effects} | {ok:false, reason}`.
Bez I/O i bez zegara (czas w `ctx.now`). Skutki (pola czasu, kolejka, poczta, audyt) wykonuje jedyny „wykonawca”: `applyEvent()` w `src/services/subscriptions.ts`,
zawsze pod `SELECT … FOR UPDATE` na wierszu subskrypcji. Testy tabelaryczne: `test/unit/state-machine.test.ts` (wszystkie 8×13 par status×zdarzenie:
34 dozwolone + 70 zabronionych – liczby zmierzone, porównanie z niezależnie spisaną specyfikacją w obie strony).

## Diagram

```mermaid
stateDiagram-v2
    [*] --> pending_payment: checkout (plan płatny)
    pending_payment --> provisioning: PAYMENT_SUCCEEDED (także plan za 0)
    pending_payment --> deleted: CHECKOUT_EXPIRED (brak zasobów do sprzątania)
    provisioning --> active: PROVISION_OK
    provisioning --> failed: PROVISION_FAILED (pełny rollback zasobów; wstrzymanie pobierania u dostawcy)
    failed --> provisioning: PROVISION_RETRY (admin)
    active --> past_due: PAYMENT_OVERDUE (grace 7 dni)
    past_due --> active: PAYMENT_SUCCEEDED
    past_due --> suspended: GRACE_EXPIRED (po grace_until)
    active --> suspended: SUBSCRIPTION_ENDED / ADMIN_SUSPEND
    past_due --> suspended: SUBSCRIPTION_ENDED / ADMIN_SUSPEND
    suspended --> active: PAYMENT_SUCCEEDED (tylko gdy suspended_by_admin=false) / ADMIN_RESUME (unsuspend)
    suspended --> suspended: PAYMENT_SUCCEEDED gdy suspended_by_admin=true (noop: płatność zapisana, status bez zmian)
    suspended --> scheduled_deletion: RETENTION_WARNING_DUE (po retencji; mail ostrzegawczy)
    scheduled_deletion --> active: PAYMENT_SUCCEEDED (tylko retention, NIE RODO, tylko suspended_by_admin=false)
    scheduled_deletion --> active: ADMIN_RESUME (tylko suspended_by_admin=true + retention)
    scheduled_deletion --> deleted: DELETION_DUE (tylko now >= delete_after; anulowanie u dostawcy)
    pending_payment --> scheduled_deletion: GDPR_DELETE_REQUESTED
    provisioning --> scheduled_deletion: GDPR_DELETE_REQUESTED
    failed --> scheduled_deletion: GDPR_DELETE_REQUESTED
    active --> scheduled_deletion: GDPR_DELETE_REQUESTED
    past_due --> scheduled_deletion: GDPR_DELETE_REQUESTED
    suspended --> scheduled_deletion: GDPR_DELETE_REQUESTED
    deleted --> [*]
```

Nie ma krawędzi `suspended → deleted`. Jedyne wejścia do `deleted`: `scheduled_deletion --DELETION_DUE-->` oraz `pending_payment --CHECKOUT_EXPIRED-->`
(porzucony koszyk; nic nie zostało utworzone).

## Twarde reguły (egzekwowane w kodzie i testowane)

1. **`suspended` nigdy nie kasuje danych.** Skutek zawieszenia to wyłącznie `stop` kontenera (`reconcileInstance`). Mongo, użytkownik Mongo, wolumeny i backupy zostają.
   Retencja backupów (14 dni) zawsze zostawia najnowszą kopię instancji (`pruneBackups`); zawieszeni klienci nie dostają nowych dumpów, bo dane się nie zmieniają.
2. **Usunięcie nie następuje przed `delete_after`.** Sprawdzane 3 razy: guard `DELETION_DUE` w maszynie stanów, warunek w `purgeSubscription` pod `FOR UPDATE`, filtr `delete_after <= now` w schedulerze.
   Wywołanie „na siłę” przed terminem zwraca `not_due`.
3. **Usunięcie z retencji wymaga wysłanego maila ostrzegawczego** (`deletion_warned_at`); przy wysyłce ostrzeżenia `delete_after` jest podnoszone do co najmniej `now + DELETION_WARNING_DAYS` (klient zawsze dostaje pełne okno).
4. **RODO**: żądanie usunięcia z dowolnego stanu → `scheduled_deletion` z oknem `GDPR_DELETE_DELAY_HOURS` (domyślnie 72 h, na pomyłkę/kontakt z supportem). Zatrzymuje rozliczanie u dostawcy i unieważnia sesje. Anulowanie u dostawcy jest zapisywane w tej samej transakcji do trwałej kolejki (`provider_cancellations`, ponawiane do skutku), a purge czeka, aż będzie `done` (wynik `waiting_for_provider`, audyt `subscription.purge_waiting_for_provider_cancel` raz) – PR-14, AUD-056.
   Płatność po żądaniu RODO **nie wskrzesza** konta (guard `deletion_requested_by_customer`; webhook trafia do `manual_review`). Po purge konto jest anonimizowane; dane księgowe (`payments`) zostają.
5. **Usunięcie jest atomowe z zasobami**: `purgeSubscription` kasuje kontener/Mongo/backupy *przed* commitem zmiany stanu. Awaria w połowie → rollback transakcji, stan nadal `scheduled_deletion`, kolejny tick schedulera dokończy (operacje kasowania są idempotentne).
6. **Koniec usługi bez płatności zatrzymuje rozliczenia u dostawcy** (PR-14, AUD-009). Efekty kolejkowane w transakcji przejścia (`provider_cancellations`, `src/services/provider-cancellations.ts`): `cancel_provider_subscription` przy `GDPR_DELETE_REQUESTED` i `DELETION_DUE` (każda subskrypcja u dostawcy związana z naszą: przypięta, oczekująca SEPA i odpięta przejściem na płatność jednorazową), `pause_provider_billing` przy `PROVISION_FAILED` (Stripe `pause_collection` z `void`: faktury z czasu wstrzymania unieważniane), `resume_provider_billing` przy `PROVISION_OK`, tylko po wcześniejszym wstrzymaniu. **Zawieszenie przez admina wstrzymuje pobieranie** (decyzja właściciela 9.10.2026, R2B-1): `admin_pause_provider_billing` przy `ADMIN_SUSPEND` subskrypcji cyklicznej u dostawcy (`billing_mode='recurring'` z `provider_sub_id`; powód zlecenia `admin_suspend`, te same parametry Stripe), `admin_resume_provider_billing` przy `ADMIN_RESUME` (powód `admin_resume`). Wstrzymanie ma właściciela: wznowienie zdejmuje tylko wstrzymanie swojego rodzaju, więc wznowienie przez admina nie wznowi pobierania wstrzymanego po nieudanym zakładaniu, a `PROVISION_OK` – wstrzymanego przez zawieszenie. Płatność jednorazowa i odnowienie ręczne (BLIK, P24) oraz okres próbny nie dostają zlecenia. Anulowanie (RODO, purge) wygrywa: po nim kolejka niczego nie wstrzymuje ani nie wznawia.

## Ręczne zawieszenie przez admina (`suspended_by_admin`) – odporne na płatności, ale objęte retencją

Flaga chroni konto przed **wznowieniem wpłatą**, nie przed upływem czasu: `ADMIN_SUSPEND` ustawia `suspended_at`, `warn_deletion_at` (= +`RETENTION_DAYS`) i `delete_after` dokładnie jak zawieszenie za brak płatności. Po terminie scheduler przenosi konto do `scheduled_deletion` (mail), a po kolejnych `DELETION_WARNING_DAYS` następuje purge. **`unsuspend` zeruje zegar** (`clear_dunning`: `suspended_at`, `warn_deletion_at`, `delete_after`, `deletion_warned_at`, flaga); ponowne zawieszenie startuje nowe 60 dni.

Kolumna `subscriptions.suspended_by_admin boolean NOT NULL DEFAULT false` (migracja `002_suspended_by_admin.sql`).

| Zdarzenie / sytuacja | Zachowanie |
|---|---|
| `ADMIN_SUSPEND` (z `active`/`past_due`) | `→ suspended`, efekty jak dotąd (`set_retention`, `reconcile_instance` = stop kontenera) + `set_admin_suspension` ⇒ `suspended_by_admin=true` + `admin_pause_provider_billing` ⇒ zlecenie `pause` (powód `admin_suspend`) w kolejce `provider_cancellations` dla subskrypcji cyklicznej u dostawcy (reguła 6); już wstrzymane z innego powodu – bez drugiego zlecenia |
| `PAYMENT_SUCCEEDED` w `suspended` / `scheduled_deletion` (retention) przy fladze | **noop bez efektów**: status bez zmian, kontener nie jest wznawiany (brak `reconcile_instance`), `clear_dunning` nie jest wykonywany (`suspended_at`, `delete_after` zostają). Wpłata zostaje zapisana w `payments`, a `current_period_end`/`next_billing_at` przedłużone (robi to wywołujący: `applyEvent` z `set`, bo `noop && set` nadal wykonuje UPDATE). Dotyczy też spóźnionej wpłaty (`skipped_stale`: gałąź „revive” pomija konta z flagą) |
| `PAYMENT_SUCCEEDED` bez flagi (zawieszenie z `past_due`/końca subskrypcji) | bez zmian: `→ active`, `clear_dunning`, `reconcile_instance` (test regresji) |
| `ADMIN_RESUME` = akcja admina **unsuspend** (`POST /v1/admin/subscriptions/:id/unsuspend`; starsze `…/resume` używa tego samego zdarzenia) | `→ active`, `clear_dunning` zeruje też `suspended_by_admin=false`, `reconcile_instance` wznawia kontener. Z `scheduled_deletion` dozwolone tylko przy fladze i `deletion_reason=retention` (guard `not_admin_suspended_retention`; nie cofa żądania RODO). `unsuspend` odmawia (409 `not_suspended_by_admin`) gdy flaga jest false. Audyt: `subscription.ADMIN_RESUME` z `reason=unsuspend`; wymaga sesji admina z 2FA jak cały panel. `admin_resume_provider_billing` ⇒ zlecenie `resume` (powód `admin_resume`) tylko wtedy, gdy ostatnim zleceniem tej subskrypcji u dostawcy jest wstrzymanie z powodu `admin_suspend` |
| `RETENTION_WARNING_DUE` (także przy fladze) | **ten sam zegar co brak płatności**: guard `retentionElapsed` (`now >= warn_deletion_at` = `suspended_at + RETENTION_DAYS`, domyślnie 60 dni) → `scheduled_deletion` + mail ostrzegawczy; `delete_after` podnoszone do ≥ `now + DELETION_WARNING_DAYS` (domyślnie 14 dni), purge dopiero po nim. Zawieszenie przez admina **nie jest bezterminowe** (wcześniej guard `admin_suspension_hold` wstrzymywał retencję do `delete_after`; usunięty). Płatność na koncie z flagą nie przesuwa zegara |
| `GDPR_DELETE_REQUESTED` | bez zmian (z każdego stanu → `scheduled_deletion`); flaga nie blokuje RODO |

Flaga nigdy nie otwiera ścieżki do `deleted`; **nie ma krawędzi `suspended → deleted`** – droga zawsze prowadzi przez `scheduled_deletion` (test `retention-methods.test.ts`). `clear_dunning` (jedyne miejsce zdejmujące flagę) wykonuje się tylko przy `→ active`.

### Widok klienta

`status` bez zmian (`suspended`). Nowe opcjonalne pole `suspensionReason: 'payment' | 'admin' | null` w `GET /v1/me/subscription` (i `subscription` w `GET /v1/me`): tylko gdy `status=suspended` (także `scheduled_deletion`), w pozostałych stanach `null`.
`GET /v1/me` zwraca ponadto na górnym poziomie `suspendedAt` (= `suspended_at`) i `dataDeletionAt` (= `delete_after` = `subscription.dataRetainedUntil`) – ISO albo `null`, `null` gdy konto nie jest zawieszone (`status≠suspended`, także po odwieszeniu i w `scheduled_deletion`: wtedy patrz `subscription.dataRetainedUntil`).
Dla `suspensionReason='admin'`: `POST /v1/me/renew` i `POST /v1/checkout` zwracają **409** `application/problem+json` (`type=https://glucarehub.com/problems/suspended-by-admin` przy domyślnym `ERROR_TYPE_BASE_URL`, `code=suspended_by_admin`, `suspensionReason='admin'`), bo płatność nie odblokuje konta; `renewalRequired=false`. Eksport danych (`/v1/me/backups`), profil, kontakt z supportem i RODO (`DELETE /v1/me`) pozostają dostępne.

## Czasy

| Pole | Ustawiane | Wartość |
|---|---|---|
| `grace_until` | wejście w `past_due` | `graceBase + GRACE_DAYS` (webhook: czas przetworzenia; `manual_renewal`: **koniec okresu**, żeby opóźnienie tyknięcia schedulera nie dawało darmowych dni) |
| `suspended_at` | wejście w `suspended` (brak płatności **i** `ADMIN_SUSPEND`) | `now`; zerowane przy `→ active` (też `unsuspend`) |
| `warn_deletion_at` | wejście w `suspended` | `now + RETENTION_DAYS` (domyślnie 60; konfigurowalne; ten sam zegar dla zawieszenia przez admina) – wtedy mail ostrzegawczy i `scheduled_deletion` |
| `delete_after` | `suspended`: `warn_deletion_at + DELETION_WARNING_DAYS` (najwcześniejszy możliwy termin); `send_deletion_warning`: `max(obecny, now + DELETION_WARNING_DAYS)`; RODO: `now + GDPR_DELETE_DELAY_HOURS` | widoczne dla klienta jako `dataRetainedUntil` |
| `current_period_end` | płatność (`invoice.paid` / `payment_intent.succeeded`), nie `customer.subscription.updated` | `recurring`: z faktury dostawcy; `manual_renewal`: `max(koniec okresu, moment wpłaty) + okres planu` |

Arytmetyka dat: UTC (`addInterval`), miesiące przycinane do długości miesiąca z **kotwicą** `anchor_day` (31 sty → 28 lut → 31 mar; 29 lut + rok = 28 lut), „N dni” = N×24 h (zmiana czasu w Europe/Warsaw nie przesuwa terminów).
Strefa konta (`accounts.timezone`) służy wyłącznie do formatowania dat w mailach.

## Mapowanie na stany widoczne dla klienta (uzgodnione z UI)

| Stan wewnętrzny | `status` w API klienta | Uwagi |
|---|---|---|
| `pending_payment`, `provisioning`, `failed` | `pending` | szczegóły w `instance.provisioning {step, failed, waitlisted}` |
| `active` | `active` | |
| `past_due` | `past_due` | `graceUntil` |
| `suspended`, `scheduled_deletion` | `suspended` | `dataRetainedUntil` (= `delete_after`), `deletionScheduled`, `deletionRequestedByCustomer`, `suspensionReason` (`payment`\|`admin`) |
| `deleted` | `deleted` | wiersz niewidoczny dla klienta (konto zanonimizowane) |

**Żadna akcja klienta nie prowadzi wprost do `deleted`**: `DELETE /v1/me` → `scheduled_deletion`; `cancel` → `suspended` po końcu okresu.

## Zdarzenia

| Zdarzenie | Źródło |
|---|---|
| `PAYMENT_SUCCEEDED` | webhook `invoice.paid` / `payment_intent.succeeded`; plan za 0 przy checkoucie; grant admina (`reason=grant`, aktor admin, bez wpłaty) przywraca `past_due` / `suspended` / `scheduled_deletion` z retencji – przy `suspended_by_admin` grant używa `ADMIN_RESUME` |
| `PAYMENT_OVERDUE` | `invoice.payment_failed`, `subscription.updated(past_due/unpaid)`, scheduler (koniec okresu `manual_renewal`) |
| `GRACE_EXPIRED` | scheduler po `grace_until` |
| `SUBSCRIPTION_ENDED` | `customer.subscription.deleted`; scheduler przy `cancel_at_period_end` |
| `ADMIN_SUSPEND` / `ADMIN_RESUME` | admin (2FA), audytowane z powodem wpisanym przez admina (`meta.adminReason`, wymagany w ciele żądania); `ADMIN_SUSPEND` ustawia `suspended_by_admin`, `ADMIN_RESUME` (unsuspend) zdejmuje. `ADMIN_SUSPEND` wstrzymuje pobieranie opłat subskrypcji cyklicznej u dostawcy płatności, a `ADMIN_RESUME` wznawia to wstrzymanie (reguła 6) |
| `RETENTION_WARNING_DUE` | scheduler po `warn_deletion_at` |
| `DELETION_DUE` | scheduler po `delete_after` (przez `purgeSubscription`) |
| `GDPR_DELETE_REQUESTED` | `DELETE /v1/me` |
| `PROVISION_OK` / `PROVISION_FAILED` / `PROVISION_RETRY` | saga / admin |
| `CHECKOUT_EXPIRED` | scheduler: `pending_payment` bez nowej sesji przez `CHECKOUT_TTL_HOURS` (od `checkout_session_at`, dla starszych wierszy od `created_at`), a przy wpłacie w drodze (`payment_pending_at`, SEPA) dopiero po `PENDING_PAYMENT_MAX_DAYS`; po commicie sesja u dostawcy zamknięta, anulowanie subskrypcji u dostawcy w trwałej kolejce |
