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
| GET | `/v1/admin/accounts?limit=200[&q=&status=]` | Clients, Overview, client drawer, refunds (`status=refund`) |
| POST | `/v1/admin/subscriptions/{id}/suspend` · `/resume` · `/unsuspend` | client drawer "Suspend / Resume" |
| POST | `/v1/admin/payments/{id}/mark-refunded` | Payments › Payments to refund |
| GET | `/v1/admin/instances?limit=200` → `{ capacity, items }` | Overview (seats, instances), Server resources, Clients (people) |
| GET | `/v1/admin/webhooks?limit=50` → `{ items }` | Payments › billing events, Overview › needs attention |
| POST | `/v1/admin/webhooks/{id}/resolve` `{ resolution: 'approve' \| 'reject', reason }` | Payments › "Approve / Reject" on `manual_review` |
| GET / PUT | `/v1/admin/aaps/build-window` | APK builds › build window card |

`/v1/admin/instances` items include `subscriptionId` (opens the client) and `metrics` (always `null` until a per-instance sampler exists; the table shows "—").
`capacity` is `{ total, taken, used, free, waitlist }`. `taken` is the slots in use on this host; `waitlist` is rows in `waitlist` with `invited_at IS NULL`.
The beta seat cap (`PUT /v1/admin/settings/seats`) sets `total`. Checkout and provisioning use that cap.
A total above the memory budget (`computeMaxInstances`) or below the seats already taken is **422** `validation_failed` with `errors: [{ field: 'total', code: 'min' | 'max', message: 'Must be at least N' | 'Must be at most N' }]`.
`GET /v1/admin/settings` may include optional `seats.max` (that same budget). The backend does not send `seats.max` yet. The UI treats it as optional and does not guess a number: with `max`, the plus control stops there; without it, the 422 message is the only cap.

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
| GET | `/v1/admin/servers` | – | `AdminServersDto` (nodes with CPU/RAM/disk + 24 h CPU series, `cpu24h` average, `storage` split) | Overview › servers now, Server resources |
| GET | `/v1/admin/activity` | – | `AdminActivityDto` (active today, logins / link opens / alerts 7 d, 30-day daily series, `perSubscription { lastSeenAt, logins7d, logins14[14] }`) | Overview › activity, Clients › activity column, drawer › logins 14 d |
| GET | `/v1/admin/grants` | – | `AdminGrantDto[]` | Special access, Clients (status "Access granted", MRR 0), Overview KPI |
| POST | `/v1/admin/grants` | `AdminGrantRequest { subscriptionId, plan: hosting\|plus, instanceIds: string[] \| null (null = whole account), months: 1\|3\|12\|null (null = no end), reason, note?, notify }` | `AdminGrantDto` (one active grant per subscription: a new one replaces it) | "Grant access" dialog |
| POST | `/v1/admin/grants/{id}/extend` | `{ months }` | `AdminGrantDto` | Special access › "Extend by 3 months" |
| DELETE | `/v1/admin/grants/{id}` | – | 204; 404 `grant_not_found` | Special access › "Revoke" |
| GET | `/v1/admin/revenue` | – | `AdminRevenueDto` (MRR, Δ %, paid 30 d, failed, refunded, `mrr6`) | Payments KPIs + 6-month chart, Overview MRR |
| GET | `/v1/admin/payments` | – | `AdminPaymentDto[]`, newest first | Payments › recent payments |
| GET | `/v1/admin/aaps/builds` | – | `AdminBuildsDto` (runner + current build, queue, stats, recent) | APK builds |
| GET | `/v1/admin/logs?who=all\|admin\|customer\|system\|billing` | – | `AdminLogDto[]`, newest first | Activity & logs (the top search filters it client-side) |
| GET | `/v1/admin/settings` | – | `AdminSettingsDto` (seats with optional `max`, prices, trial days, limits, admins). Settings does not render `prices`. | Settings |
| PUT | `/v1/admin/settings/seats` | `{ total }` (integer) | `AdminSettingsDto`. 422 `validation_failed`, `errors[].field=total`, `errors[].code` `min` (below taken) or `max` (above the memory budget), `message` `Must be at least N` / `Must be at most N` | Settings › beta seats |
| GET | `/v1/admin/clients/{subscriptionId}` | – | `AdminClientDto` (createdAt, people + metrics, payments, admin note) | client drawer |
| PUT | `/v1/admin/clients/{subscriptionId}/note` | `{ note }` (≤ 2000 chars) | 204 | client drawer › admin note |

Every grant, revoke, seat change and webhook resolution should also write a log entry (`who: 'admin'`); the mock does.

## Status shown for a client (front-end rule, `statusOf` in `console/shared.tsx`)

1. `accountStatus = suspended` → "Suspended" ("Suspended by admin" when `suspendedByAdmin`).
2. `past_due` → "Unpaid" with `manual_renewal`, otherwise "Payment failed".
3. An active grant → "Access granted".
4. `plan = trial` → "Trial".
5. Otherwise → "Active".

The "To refund" filter and badge come from `paidWhileAdminSuspended` / `unrefundedPayments` (unchanged).

## Plans › feature matrix and the APK builder flag

`GET /v1/admin/plans` and `PUT /v1/admin/plans/{id}` edit each plan's `features`. The matrix saves only plans whose feature set changed, and previews each of them with `POST /v1/admin/plans/{id}/features/preview` (the response is still per plan; the screen lists those counts together).

`AAPS_BUILDER_ENABLED` is `builderEnabled` on `GET /v1/me/aaps/builder`. An admin session is `403 forbidden` on `/v1/me/*`, and `GET /v1/admin/settings` (`AdminSettingsDto`) has no builder flag. The plans screen therefore treats `GET /v1/admin/aaps/builds` → `runner.state === "off"` as “the builder is switched off”. The backend sets `off` only when the flag is false **and** no build is currently running, so a build that is still finishing hides the warning. A plan that includes `aaps_build` cannot be put on sale while that signal is off.

## Still not in the backend (left as the UI left them)

- Adding administrators and roles (Support / Finance): the button stays disabled ("soon"). `GET /v1/admin/settings` lists existing `role=admin` accounts as `owner`.
- `seats.max` on `GET /v1/admin/settings` (the value of `computeMaxInstances`). Until the backend sends it, the client learns the cap only from the 422 `validation_failed` on `total`.
- "Account preview" (impersonation) is not offered.
- Per-instance CPU/RAM/disk/request metrics (`metrics: null`).
- `getAdminMetrics` and `listAdminEvents` stay `not_in_backend` (they are not a console screen).
