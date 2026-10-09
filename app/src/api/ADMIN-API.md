# Admin console – API contract for the backend

The admin console (`/admin`, `/admin/:screen`; `src/features/admin/AdminPage.tsx` + `src/features/admin/console/*`) is built
1:1 from the "Panel admina" mock-up. It has a dark sidebar, a top bar and 8 screens: Overview, Clients, Special access,
Payments, Server resources, APK builds, Activity & logs and Settings. It also has a client drawer (`?client=<subscriptionId>`)
and a "Grant access" dialog.

The console talks to the backend only through the methods in `src/api/ports.ts` (HTTP adapter `src/api/http.ts`, types
`src/api/types.ts` → section "admin console"). The mock (`src/api/mock/adminConsole.ts` + `MockApi`) shows the expected
behaviour and data shapes.

General rules are the same as for the rest of `/v1/admin/*`:
- the admin session has 2FA (TOTP), so every route answers 403 `admin_2fa_required` without it;
- CSRF (`X-CSRF-Token`) is sent on every POST/PUT/DELETE;
- errors are `application/problem+json` with `code`;
- times are ISO 8601 UTC and amounts are minor units with `currency`.

**Missing in the backend.** When an endpoint does not exist yet, the HTTP adapter rejects with `not_in_backend` (status 501).
The screen then shows a dashed "Not in the backend yet" note naming the endpoint, and the rest of the console keeps working.
The console endpoints below are implemented. `not_in_backend` remains only for customer features that are still mock-only
(`getAdminMetrics`, `listAdminEvents`, invoices, plan change, and the rest listed in `http.ts`) and for anything this file marks as out of scope.

## Already wired (real backend)

| Method | Path | Used by |
|---|---|---|
| GET | `/v1/admin/accounts?[q=&status=&region=&subscriptionId=&limit=&offset=]` → `{ items, total, counts, regions }`; `limit` / `offset` count ACCOUNTS, `total` and the sums are counted by the server over all pages (see "The client list" below) | Clients (the Region column and filter use `items[].region`, the data region of the person; null = no person), Overview tiles and sidebar badge (`counts`), client drawer (`subscriptionId`), refunds (`status=refund`), "needs attention" (`status=past_due`), CSV, grant picker |
| POST | `/v1/admin/subscriptions/{id}/suspend` · `/resume` · `/unsuspend` `{ reason }` (3–500 characters after trimming; 422 `validation_error` without it). `suspend` answers `{ id, status, deleteAfter }` | client drawer "Suspend / Resume" (a dialog with the effects and the reason, see "Confirmations" below) |
| GET | `/v1/admin/clients/{subscriptionId}/impact` → `AdminClientImpactDto` (`people[]` of the whole account, `suspend`, `resume`, `removePerson`) | the dialogs "Delete account", "Suspend", "Resume" (read when they open) |
| POST | `/v1/admin/clients/{subscriptionId}/delete-person` `{ confirmEmail }` → 202 `{ subscriptionId, accountId, deleteAfter, peopleLeft }`; owner of the panel only | client drawer › "Delete account" › "Delete only this person" |
| POST | `/v1/admin/payments/{id}/mark-refunded` | Payments › Payments to refund |
| GET | `/v1/admin/instances?limit=200[&offset=]` → `{ capacity, total, items }` (live instances only, no `deleted`; `total` counted by the server; `items[].email` is the owner; `items[].region` and `serverId`; `hostId` stays the label). The console reads every page | Overview (seats, instances), Server resources (Region and Client columns), Clients (people) |
| GET | `/v1/admin/webhooks?limit=50` → `{ items, total }` | Payments › "Latest events" (a preview of the 50 latest of any status, no actions) |
| GET | `/v1/admin/webhooks?status=manual_review\|failed&limit=50&offset=0` → `{ items, total }` (`total` = all events in that status, whatever the page) | Overview › needs attention, the counter in the top bar, Payments › "To review" and "Ended with an error" (paged with "Show more"). What waits for a human is read by status, never cut out of the latest 50 (AUD-020) |
| GET | `/v1/admin/webhooks/{id}/review` → `AdminWebhookReviewDto` (`customer`, `received`, `expected[]`, `reason`) | Payments › "Approve" dialog |
| POST | `/v1/admin/webhooks/{id}/resolve` `{ resolution: 'approve' \| 'reject', reason }` → `{ id, status, resolution, lastError }` (an approval that left the event in `manual_review` has `resolution: null`; `reason` is required for BOTH, 3–500 characters after trimming, else 422 `validation_error` on `reason`) | Payments › "Approve / Reject" on `manual_review`: both open a dialog with a required reason |
| POST | `/v1/admin/webhooks/{id}/retry` (no body; owner of the panel only; → `{ id, status }`; 409 `not_failed`, 502 `webhook_retry_failed`) | Payments › "Retry" on an event that ended with an error (AUD-061). One processing per event: two clicks or two requests are one |
| POST | `/v1/admin/subscriptions/{id}/retry-provisioning` | client drawer › "Retry setup" for a client whose set-up failed (AUD-175); `409 transition_not_allowed` when it is not failed |
| GET | `/v1/admin/attention` → `{ total, sources: [{ key, count }] }` | Overview › needs attention: a summary row for what the server counts beyond the rows listed (failed provider orders have only this row). An unknown `key` is shown as a generic row, never dropped |
| GET / PUT | `/v1/admin/aaps/build-window` | APK builds › build window card |

`/v1/admin/instances` items include `subscriptionId` (opens the client), `email` (the owner of the account) and `metrics` (always `null` until a per-instance sampler exists; the table shows "—").
`capacity` is `{ total, taken, used, free, waitlist }`. `taken` is the slots in use on this host; `waitlist` is rows in `waitlist` with `invited_at IS NULL`.
The beta seat cap (`PUT /v1/admin/settings/seats`) sets `total`. Checkout and provisioning use that cap.
A total above the memory budget (`computeMaxInstances`) or below the seats already taken is **422** `validation_failed` with `errors: [{ field: 'total', code: 'min' | 'max', message: 'Must be at least N' | 'Must be at most N' }]`.
`GET /v1/admin/settings` may include optional `seats.max` (that same budget). The backend does not send `seats.max` yet. The UI treats it as optional and does not guess a number: with `max`, the plus control stops there; without it, the 422 message is the only cap.

### Instance limits (editable)

`limits` on `GET /v1/admin/settings` keeps the effective values `buildsPerDay`, `apkFiles`, `apkStorageMb`, `fileDays`, `dataAfterSuspendDays` and adds:

- `bounds`: `{ [field]: { min, max } }` — the editor never hard-codes these (the mock’s proposal is buildsPerDay 1–20, apkFiles 1–10, apkStorageMb 50–2000, fileDays 1–90, dataAfterSuspendDays 30–90; the last pair is a hard GDPR Art. 9 floor and ceiling);
- `defaults`: the same five fields, used by “Restore default”;
- `version`: integer, sent back on every write.

Until `bounds`, `defaults` and `version` are present the card stays read-only.

`PUT /v1/admin/settings/limits` is atomic. The body is only the fields that change, plus `version`. `200` is `{ value, version }` (`value` is the five saved numbers, `version` is the new one). The screen shows those, not the previous field values. Shortening a limit does **not** delete files or suspension data that already have a deadline; it applies to new files and new suspensions only.

- `409` `stale_version` — someone else saved. The problem carries the current `version` and nothing is written. The screen says so, reloads, and keeps the unsaved draft so the two can be compared.
- `422` `validation_failed` — `errors[]` items are `{ field, code: min | max | type, message }`. `bounds` on the same problem lists the limit fields that failed (not `accounts`). The message is shown on that field (the English `message` is not shown).
- `403` `forbidden` — Support and Finance, on the write and on the preview. The fields are read-only and there is no save button. The screen says the limits are read-only, not the generic “no access” problem. The owner is the admin whose email matches `admins[]` with `role: owner`.

`POST /v1/admin/settings/limits/preview` changes nothing. Body: `{ limits?:` partial, `accounts?:` number `}`. `accounts` is an integer from 0 to 1_000_000. Above that the server returns 422 `validation_failed` with `errors[{ field: 'accounts', code: 'max' }]`. The UI does not clip the typed number; it shows that error on the field. Omit `accounts` to use today’s active accounts (`accountStatus = active`); the response `assumptions.accounts` is that count. The beta-seat scenario sends `accounts = seats.total`.

Response (every figure is computed by the server; the UI only formats it, names the worst resource, and — when the numbers determine one — offers a lower value):

- `assumptions`: `accounts`, `avgApkMb` and `avgBuildMinutes` as `{ value, source: measured | assumed }`, `builderConcurrency`, `buildWindow` (`start: 02:00`, `end: 05:00`, `tz: Europe/Warsaw`, `minutes: 180` — the zone field is `tz`), `diskTotalMb`, `diskFreeMb` (null when free space could not be read).
- `disk`: `currentUsedMb` and `worstCaseMb` (numbers), `freeAfterWorstCaseMb` (number or null), `status`.
- `builders`: `worstCaseBuildsPerDay`, `worstCaseMinutes`, `windowMinutes`, `status` (`ok` | `warn` | `over`).
- `dataAfterSuspend`: `currentMb`, `worstCaseMb` (numbers).
- `impacted`: `accountsOverNewLimits`, `byLimit` with all five keys (each a count, including 0).

`status` is `ok` (under 70%), `warn` (70–100%), `over` (over 100%). When free disk cannot be measured, `diskTotalMb`, `diskFreeMb` and `freeAfterWorstCaseMb` are null and `disk.status` is `unknown`. `source: assumed` is labelled “assumption, not measured”. NaN and Infinity are shown as “—”.

Save is allowed on `ok`, after a confirmation on `warn`, and on `unknown` with a warning that capacity was not measured. `over` disables save and names the limit to lower. The mock (`src/api/mock/adminLimits.ts`) is deterministic: today’s defaults are `ok`, every beta seat on the defaults is `warn`, a large account count is `over`. `?mock=admin,limits-unknown` leaves disk unmeasured; `?mock=admin,limits-assumed` marks the averages as assumptions. A write with the wrong `version` is `409`; a value outside `bounds` or not an integer is `422`.

This shape follows OpenAPI on `main` (PR #71). `src/api/types.ts` matches that contract: `buildWindow.tz`, preview `accounts` max 1_000_000, and PUT `{ value, version }`.

## Implemented

Node CPU/RAM/disk on `GET /v1/admin/servers` are read from the host the API process runs on (`/proc/stat`, `/proc/meminfo`, `statfs /`).
Other `host_id` values only report instance counts and reserved memory. `reqPerMin` is 0 (not measured). The 24 h CPU series is 48 buckets of 30 minutes; a bucket with no sample is 0.
Per-instance metrics stay `null`.

`GET /v1/admin/activity` counts `audit_log` rows `customer.login` (password login and magic-link verify; no token, no password).
Link opens are `magic_links.used_at`. "Alerts" are sent operational emails (`email_outbox.status=sent`, template other than `magic_link`) — counts only, no body.
Nothing from glucose or therapy settings is written into these series.

Grant `valueMinor` comes from the `plans` table (monthly PLN standard = hosting). Plus uses a plan whose id contains `plus` when one exists; otherwise the same amount as hosting.
`GET /v1/admin/settings` still returns `prices` the same way. The Settings screen does not render them and shows no amounts: plan prices and features are edited only in Cennik i promocje (`/admin/pricing`). The screen shows the trial length and a link.
The grant dialog's preview still multiplies the mock-up prices (29 / 42 PLN) on the client; the saved grant and the grants list use the server amount.
MRR ignores subscriptions covered by an active grant and plans with price 0. One currency: the one with the largest current MRR. No FX conversion.
An admin note is stored on the subscription and is not copied into `audit_log`.

Every grant, revoke, seat change and note update writes an audit row (`who: admin`). The log endpoint returns a short English label and a target (email or subdomain), never `meta`.

| Method | Path | Body / query | Response | Screen |
|---|---|---|---|---|
| GET | `/v1/admin/servers` | – | `AdminServersDto` (nodes with CPU/RAM/disk + 24 h CPU series, `cpu24h` average, `storage` split; **regions (RL4):** every node has `id` (HOST_ID), `region`, `registryStatus`, `maxInstances`, and `registry[]` is the whole server registry, read-only, also servers with no instances) | Overview › servers now, Server resources (node cards with id and region, the registry table) |
| GET | `/v1/admin/regions` | – | `AdminRegionsDto { items[] }`: one entry per region of the registry, the default first; counters only (`servers { active, total }`, `people { total, requested, waitlisted, provisioning, running, stopped, failed }`, `clients`, `seats { taken, total \| null }`; `total` null = a server without a limit of its own, the global beta-seat limit applies). Read-only: the console cannot create or edit servers and regions (they are changed in the database until the move to hosting). | Overview › Regions card (each region links to `/admin/clients?region=<key>`) |
| GET | `/v1/admin/activity` | – | `AdminActivityDto` (active today, logins / link opens / alerts 7 d, 30-day daily series, `perSubscription { lastSeenAt, logins7d, logins14[14] }`) | Overview › activity, Clients › activity column, drawer › logins 14 d |
| GET | `/v1/admin/grants` | – | `AdminGrantDto[]`: only grants that last (`until` null or later than now); an ended grant stays stored (grace counts from its end) but is not listed | Special access, Clients (status "Access granted", MRR 0), Overview KPI |
| POST | `/v1/admin/grants` | `AdminGrantRequest { subscriptionId, plan: hosting\|plus, instanceIds: string[] \| null (null = whole account), months: 1\|3\|12\|null (null = no end), reason, note?, notify }` | `AdminGrantDto` (one active grant per subscription: a new one replaces it). An unpaid or suspended client (`past_due`, `suspended`, also after the deletion warning) is `active` again in the same step, grace and retention dates cleared. 409 `grant_not_allowed` (unpaid order, failed provisioning, deletion the client asked for), 409 `grant_recurring_not_supported` (card subscription at the payment provider: a grant does not pause its payments); after a 409 nothing is saved | "Grant access" dialog (a client with `billingMode: recurring` gets the reason instead of the summary and no submit) |
| POST | `/v1/admin/grants/{id}/extend` | `{ months }` | `AdminGrantDto`; like granting (the same restore and the same 409s, the date unchanged after a 409); an ended grant counts from now | Special access › "Extend by 3 months" |
| DELETE | `/v1/admin/grants/{id}` | – | 204; 404 `grant_not_found` | Special access › "Revoke" |
| GET | `/v1/admin/revenue` | – | `AdminRevenueDto` (MRR, Δ %, paid 30 d, failed, refunded, `mrr6`) | Payments KPIs + 6-month chart, Overview MRR |
| GET | `/v1/admin/payments` | – | `AdminPaymentDto[]`, newest first | Payments › recent payments |
| GET | `/v1/admin/aaps/builds` | – | `AdminBuildsDto` (runner + current build, queue, stats, recent) | APK builds |
| GET | `/v1/admin/logs?who=all\|admin\|customer\|system\|billing` | – | `AdminLogDto[]`, newest first | Activity & logs (the top search filters it client-side) |
| GET | `/v1/admin/settings` | – | `AdminSettingsDto` (seats with optional `max`, prices, trial days, limits, admins). Settings does not render `prices`. `limits` keeps the five effective numbers and adds `bounds`, `defaults` and `version` (see below). | Settings |
| PUT | `/v1/admin/settings/seats` | `{ total }` (integer) | `AdminSettingsDto`. 422 `validation_failed`, `errors[].field=total`, `errors[].code` `min` (below taken) or `max` (above the memory budget), `message` `Must be at least N` / `Must be at most N` | Settings › beta seats |
| PUT | `/v1/admin/settings/limits` | partial limit fields + required `version` | `{ value, version }`. `value` is the five numbers. 409 `stale_version` (`version` = current, nothing written). 422 `validation_failed`, `errors[{ field, code: min\|max\|type }]`, plus `bounds` for the limit fields that failed. 403 `forbidden` for Support / Finance. | Settings › limits |
| POST | `/v1/admin/settings/limits/preview` | `{ limits?: partial, accounts?: number }` (accounts 0…1_000_000) | Capacity preview. No side effects. Omit `accounts` for today’s active accounts. Above 1_000_000: 422 `validation_failed`, `errors[{ field: accounts, code: max }]`. 403 `forbidden` for Support / Finance. `buildWindow.tz`. | Settings › “Will it fit?” |
| GET | `/v1/admin/clients/{subscriptionId}` | – | `AdminClientDto` (createdAt, `country` of the account, people + `region` + metrics, payments, admin note) | client drawer (facts: Country and Region, read-only; each person line ends with its region) |
| PUT | `/v1/admin/clients/{subscriptionId}/note` | `{ note }` (≤ 2000 chars) | 204 | client drawer › admin note |
| PUT | `/v1/admin/clients/{subscriptionId}/country` | `{ country }` (ISO 3166-1 alpha-2; `UK` is read as `GB`) | 200 `{ country }`. Any time, any country, audited (`account.country_changed`); the owner's `country_locked` and the closed regions do not apply to support. 404 `subscription_not_found`, 422 `validation_error` on `country`. The API only: the drawer shows the country (name and code, read-only), the console has no control to change it. | client drawer › Country (display) |

Every grant, revoke, seat change and webhook resolution should also write a log entry (`who: 'admin'`); the mock does.

## Confirmations before the dangerous actions (PR-21: AUD-023, AUD-174, AUD-179)

- **Delete account.** The dialog reads `GET /v1/admin/clients/{id}/impact` when it opens and lists EVERY person of the account (subdomain, plan, state, "this person" marked), not the rows a search left on the client list. Both deletions stay off until that list has been read and the account e-mail is typed. "Delete the account for good" is `POST …/delete-account` (every person, no window, no e-mail to the customer). "Delete only this person" is `POST …/delete-person`: the customer's own removal path (`requestInstanceRemoval`: the 72 h window, an e-mail to the customer, the login and the other people stay); the dialog gives the date from `removePerson.deleteAfter`.
- **Suspend / Resume.** The button opens a dialog with the effects (from `impact`: the Nightscout stops and so do the alarms of this person, the customer gets an e-mail, the date the data can be deleted = `suspend.deleteAfter`, a payment does not restore the account) and a required reason (3–500 characters after trimming; the button stays off without it). **A suspension pauses charging at the payment provider** (owner decision 9.10.2026): the dialog says so when `suspend.billingPaused` (a recurring subscription at the provider; the invoices of the suspension are voided), and a payment that still comes in (an invoice already on its way) lands under "To refund". The reason goes to the audit log (`meta.adminReason`), not to the customer. Resume says that charging starts again when `resume.billingResumes` (the suspension by the admin paused it), that no payment is recorded and, when `resume.periodEnded`, that the scheduler suspends the account again.
- **Approve a webhook.** "Approve" opens a dialog (`GET …/review`): the customer, the amount expected and the amount received (a payment event), why the event waits, and a required reason of the admin. The answer of `POST …/resolve` is shown as it is: `processed` / `ignored` / `skipped_stale` mean the event was approved and left the list; `status: manual_review` with `resolution: null` means the approval changed nothing (a dispute, a payment for a subscription deleted under GDPR…), the dialog says so with the reason and the event stays on the list, where "Reject" closes it. 409 `not_in_review` = somebody was first.
- **Reject a webhook (R2B-2).** "Reject" opens a dialog too, never a one-click action with a fixed phrase: the event (type, date), why it waits, what rejecting does (the subscription of the customer stays as it is, the event leaves the queue and cannot be approved afterwards, nothing is refunded) and a required reason of the admin (the button stays off below 3 characters after trimming; the server wants the same for `reject` as for `approve`). It reads nothing from the server (everything is in the row of the list), sends `POST …/resolve` `{ resolution: 'reject', reason }` with the trimmed reason, which the backend keeps on the event (`review_reason`) and in the audit log (`webhook.review_rejected`, `meta.reason`). A refusal (409 `not_in_review`: somebody was first) stays in the dialog with the reason kept while the lists are read again; on success the toast says the event is closed without effect and the event leaves the queue at once. The mock keeps the same rule (422 `validation_error` on `reason`).
- **Mock.** The demo console keeps the billing events (`MockConsole.webhooks`, `reviews`): one waiting event with a customer and 2.00 PLN received for 29.00 PLN expected. A test can put a `charge.dispute.created` event there to see the approval that changes nothing.

## Regions in the console (RL4, read-only)

- **Clients.** The *Region* column shows `AdminCustomerDto.region` (the data region of the person of the subscription; a dash = no person). Under the status chips a second row of chips filters by region (`All regions` + one chip per region the clients are in); the choice lives in the address as `?region=<key>` (`/admin/clients?region=eu-central`), so the Overview can link to it, and it stays when the drawer opens. Counts are faceted: a status chip counts inside the chosen region, a region chip inside the chosen status. The region is a parameter of the list (`region=`), so it works on all clients, not on a loaded page; the numbers on the chips are the server's. *Export CSV* has a `region` column, last, and writes only what the filters show (every page of them).
- **Client drawer.** *Country* (name and code from `AdminClientDto.country`) and *Region* (the regions of the people), no editing here: the country is changed with `PUT /v1/admin/clients/{subscriptionId}/country`.
- **Server resources.** Node cards show the node id (`nodes[].id`) and region; the instance table has a *Region* column; below the disk card the *Server registry* (`registry[]`: id, region, state, label, location, instance limit, instances) is a read-only table.
- **Overview.** The *Regions* card (`GET /v1/admin/regions`): per region the state (Active / Being prepared), people (running of total), clients, servers (active of total) and seats (taken of total, or "(global limit)" when a server has no limit of its own).
- **Older backends.** A server that does not send the new fields shows the same screens without them (no node ids, no registry table, a dash in the Region columns); the Regions card then shows the error of `GET /v1/admin/regions` and the rest of the Overview works.
- **Mock.** The demo customers are all in `eu-central`; set `db.adminCustomers[i].region` (e.g. `'us-east'`) to move a client's people to another region. The mock registry is the two demo servers (`ns-1`, `ns-2`, active, no limit of their own); `us-east` is *Being prepared* with no server.

## The client list (PR-20: search, filters and sums are the server's)

`GET /v1/admin/accounts` is read page by page; nothing is filtered or counted in the browser any more.

- **Unit.** `limit` (1–200, default 50) and `offset` count *accounts*. A person is a subscription, so an account with three people is one account and three rows: a page has `limit` accounts and `items` holds all their rows (newest account first). `total`, `counts` and `regions` count accounts (`count(DISTINCT account_id)`), so "Showing X–Y of N", the numbers on the chips and the Overview tiles use one unit.
- **Parameters.** `q` (a piece of the account e-mail or of the subdomain of a person; `%`, `_` and `\` mean themselves), `status`, `region` (the data region of the person), `subscriptionId` (only that person's row: the client drawer), `limit`, `offset`. The adapter sends `status=all` (the clients: accounts with a subscription) when no status is given.
- **`status`.** `all`, `active`, `trial`, `granted`, `past_due` (= `unpaid` + `payment_failed`), `payment_failed`, `unpaid`, `suspended`, `refund`, `failed` (a set-up that failed after a payment). A person has ONE of active / trial / granted / unpaid / payment_failed / suspended / failed (or is still being set up: only in `all`); `refund` overlaps them. The chips of the Clients screen map to these keys: All, Active, Trial, Payment failed → `payment_failed`, Unpaid, Access granted, Suspended, To refund. The `failed` of the API is not the chip "Payment failed".
- **Answer.** `items`, `total` (accounts matching q, status and region), `counts` (accounts per status, narrowed by q and region, not by status: the numbers on the status chips and the Overview tiles), `regions { total, items[{ key, count }] }` (accounts per region of the person, narrowed by q and status, not by region: the numbers on the region chips; `total` is the "All regions" chip). `items[].peopleInAccount` is the number of people of the whole account whatever the filters are (what "Delete account" removes).
- **Adapter.** `listAdminCustomerPage(query)` is one page. `listAdminCustomers(query)` reads every page (200 accounts at a time, stops at 100 pages) for what has to be complete: the CSV, the refunds (`status=refund`), the past-due clients of "needs attention", the grant picker. `listAdminInstances()` reads every page of `/instances` too.
- **Who reads what.** The Clients screen reads its own page (the top search, the chip, the region and the page are its parameters; a change of any of them goes back to page 1). The Overview tiles and the sidebar badge read `counts` from a one-row request (`limit=1`) that the top search does not narrow. The client drawer asks for its row by `subscriptionId`.
- **Mock.** `customerPage()` in `mock/adminConsole.ts` does what the backend does in SQL, over the demo customers (accounts are e-mails; `granted` comes from the mock grants).

## Status shown for a client (front-end rule, `statusOf` in `console/shared.tsx`; the server's `status` keys follow the same rules)

1. `accountStatus = suspended` → "Suspended" ("Suspended by admin" when `suspendedByAdmin`).
2. `past_due` → "Unpaid" with `manual_renewal`, otherwise "Payment failed".
3. A grant that lasts (`until` null or later than now) → "Access granted". An ended grant does not count.
4. `plan = trial` → "Trial".
5. Otherwise → "Active".

The "To refund" filter and badge come from `paidWhileAdminSuspended` / `unrefundedPayments` (unchanged).

## Plans › feature matrix and the APK builder flag

`GET /v1/admin/plans` and `PUT /v1/admin/plans/{id}` edit each plan's `features`. The matrix saves only plans whose feature set changed, and previews each of them with `POST /v1/admin/plans/{id}/features/preview` (the response is still per plan; the screen lists those counts together).

`AAPS_BUILDER_ENABLED` is `builderEnabled` on `GET /v1/me/aaps/builder`. An admin session is `403 forbidden` on `/v1/me/*`, and `GET /v1/admin/settings` (`AdminSettingsDto`) has no builder flag. The plans screen therefore treats `GET /v1/admin/aaps/builds` → `runner.state === "off"` as “the builder is switched off”. The backend sets `off` only when the flag is false **and** no build is currently running, so a build that is still finishing hides the warning. A plan that includes `aaps_build` cannot be put on sale while that signal is off.

`limits.bounds`, `limits.defaults`, `limits.version`, `PUT /v1/admin/settings/limits` and `POST /v1/admin/settings/limits/preview` are on `main` (PR #71). The HTTP adapter calls them; the mock answers with the same contract (`{ value, version }`, `buildWindow.tz`, `accounts` max 1_000_000).

## Still not in the backend (left as the UI left them)

- Adding administrators and roles (Support / Finance): the button stays disabled ("soon"). `GET /v1/admin/settings` lists existing `role=admin` accounts as `owner`.
- `seats.max` on `GET /v1/admin/settings` (the value of `computeMaxInstances`). Until the backend sends it, the client learns the cap only from the 422 `validation_failed` on `total`.
- "Account preview" (impersonation) is not offered.
- Per-instance CPU/RAM/disk/request metrics (`metrics: null`).
- `getAdminMetrics` and `listAdminEvents` stay `not_in_backend` (they are not a console screen).
