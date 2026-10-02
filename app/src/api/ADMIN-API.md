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
Implementing an endpoint = replacing the `notInBackend(...)` line in `http.ts` with the real call.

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

Wanted on `/v1/admin/instances` items (the UI copes without them):
- `subscriptionId`, so an instance can open its client;
- `metrics { cpuPct, ramMb, diskMb, reqPerMin, uptimePct } | null`. Without metrics the table shows "—" and a note.

## To build (UI ready, mock only)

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
| GET | `/v1/admin/settings` | – | `AdminSettingsDto` (seats, prices, trial days, limits, admins) | Settings |
| PUT | `/v1/admin/settings/seats` | `{ total }` (integer, ≥ taken) | `AdminSettingsDto`; 422 `validation_failed` (`total`) | Settings › beta seats |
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

## Not in scope yet

- Adding administrators and roles (Support / Finance): the button is shown disabled ("soon").
- "Account preview" (impersonation) is not offered.
