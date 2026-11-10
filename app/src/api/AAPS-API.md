# AAPS app – API contract for the backend

> **Source of truth: the backend's `openapi.yaml`** (`feat/aaps-builder-backend`; copies in `apk-builder-plan/backend-contract/`).
> This file describes how the front end uses it. Where they differ, openapi wins. Last aligned with openapi + `AAPS-BUILDER.md`
> in the second round (codes, refresh, downloads, builder state, Idempotency-Key).

The screen **Konfiguracja › Aplikacja AAPS** (`/dashboard/aaps`, `src/features/account/live/AapsPage.tsx`) is ready
on the front end. It talks to the backend only through the methods below (`src/api/ports.ts`; HTTP adapter
`src/api/http.ts`; types `src/api/types.ts` → `Aaps*`). The mock (`src/api/mock/aaps.ts`) shows the expected behaviour.

General rules are the same as for the rest of `/v1/me/*`:
- session cookie and CSRF (`X-CSRF-Token`) on every POST/DELETE;
- errors as `application/problem+json` with `code` (see "Problem fields" below);
- everything is scoped to the account from the session;
- `subscriptionId` picks the person, as in the other screens;
- **each person sees only their own keys and builds** (backend 4ad2767): every route by id (`builds/{id}`, `…/download`, `keys/{id}`, `…/backup`, `files/{buildId}`) takes `?subscriptionId=` – the person picked on the screen. A resource of another person of the SAME account is a 404 (`aaps_build_not_found` / `aaps_key_not_found`), indistinguishable from a missing one; the screen shows the problem alert, never foreign data. The front always sends it (the parameter is optional only for old clients);
- **keys are counted per person** (subscription), **build limits per account** (`limits.buildsPerDay` is shared by all people);
- bodies are JSON everywhere except `POST /keys/upload` (multipart; elsewhere the backend answers 415).

Times are ISO 8601 strings in UTC.

## Endpoints

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/v1/me/aaps?subscriptionId=` | – | `AapsStateDto` |
| GET | `/v1/me/aaps/versions` | – | `AapsVersionsDto` |
| POST | `/v1/me/aaps/versions/refresh` | – | `AapsVersionsDto`; throttled (default 5 min, shared): too early → 429 `refresh_throttled` + `Retry-After` |
| GET | `/v1/me/aaps/builds?subscriptionId=` | – | `AapsBuildDto[]`, newest first |
| GET | `/v1/me/aaps/builds/{id}?subscriptionId=` | – | `AapsBuildDto` |
| POST | `/v1/me/aaps/builds` | `AapsBuildRequest`, header **`Idempotency-Key` (required)** | **201** `AapsBuildDto` (status `queued`); a repeat with the same key + body returns the same build |
| DELETE | `/v1/me/aaps/builds/{id}?subscriptionId=` | – | 204, cancels a `queued` or `building` build |
| POST | `/v1/me/aaps/builds/{id}/download?subscriptionId=` | – | `AapsDownloadDto` (one-time link) |
| GET | `/v1/aaps/downloads/{token}` | – | the file (APK or PKCS#12). **Public** (no session), opened by the browser, works **once**, ~10 min; expired / used / unknown → 404 `download_expired` |
| POST | `/v1/me/aaps/keys` | `{ subscriptionId, name, password }` | `AapsKeyDto`, generates a key |
| POST | `/v1/me/aaps/keys/upload` | multipart: `subscriptionId`, `name`, `password`, `file` (.jks / .keystore, **max 256 KiB**; whole body max 320 KB) | `AapsKeyDto` |
| POST | `/v1/me/aaps/keys/{id}/backup?subscriptionId=` | **no body**; optional `{ password }` | `AapsDownloadDto`, link to the encrypted copy |
| DELETE | `/v1/me/aaps/keys/{id}?subscriptionId=` | – | 204 |
| DELETE | `/v1/me/aaps/files/{buildId}` | – | 204 |
| DELETE | `/v1/me/aaps/files?subscriptionId=` | – | 204, deletes every APK of the person; the keys stay |

## Shapes

```ts
AapsStateDto {
  subscriptionId
  eligible: boolean
  // false → the screen shows "X nie potrzebuje AAPS" with a link to People
  therapy: string | null
  // the person's therapy as named in its settings, e.g. "Peny"
  installed: { version, seenAt } | null
  // ALWAYS null for now (the backend does not read devicestatus): the UI then shows "last built version" and hides "sent X ago"
  latest: AapsVersionDto | null
  // the newest stable version
  active: AapsBuildDto | null
  // queued or building – at most one per person
  last: AapsBuildDto | null
  // the newest finished build: done | error | canceled
  lastDone: AapsBuildDto | null
  // the newest successful build
  limits: { buildsToday, buildsPerDay, resetsAt, storageUsedMb, storageLimitMb, filesMax, fileDays }
  // per ACCOUNT
  notify: ('email' | 'telegram')[]
  // channels of the "file ready" notice; the backend sends ['email'] only (openapi lists telegram too – the UI copes with both)
  keys: AapsKeyDto[]
  files: AapsFileDto[]
  // APKs still downloadable
  consentVersion: string
  // e.g. "2026-10"; the build must confirm this version
}

AapsVersionDto { version, channel: 'stable' | 'old' | 'test', releasedAt, note, minAndroid, builderAvailable?, unavailableReason? }
AapsVersionsDto { fetchedAt, versions: AapsVersionDto[] }
// include test versions; the UI hides them behind "Pokaż wersje testowe"
// builderAvailable (boolean) — whether AAPS_BUILDER_IMAGES has an image for this version.
//   absent on an older backend → the UI treats the version as available.
//   false → the wizard hides it (it comes back on its own when the server sets true). No version string is special-cased.
// unavailableReason: null | "no_builder_image"

AapsKeyDto { id, name, origin: 'generated' | 'uploaded', createdAt, usedInBuilds, fingerprint, inUse }
// fingerprint = SHA-256 of the signing certificate, in "AA:BB:…" form
AapsFileDto { buildId, version, variant, sizeMb, createdAt, expiresAt }

AapsBuildDto {
  id, subscriptionId, version, variant: 'full' | 'client', keyId, keyName
  status: 'queued' | 'building' | 'done' | 'error' | 'canceled' | 'waiting_resources'
  // waiting_resources = the row is still queued, but it is not starting. waitReason says why.
  // The API did not rename building/done/error. `running` / `succeeded` / `failed` are not sent.
  waitReason: 'insufficient_memory' | 'outside_build_window' | null  // null unless waiting_resources; absent on an older backend
  nextAttemptAt: Iso | null   // next start attempt, UTC. null = no clock to show
  attemptCount: number        // host refusals. 0 = no retry yet (the UI omits "próba 0")
  stage: 'queued' | 'fetch' | 'compile' | 'sign' | 'done'
  progress: 0..100
  createdAt, startedAt, finishedAt
  queue: { position, running, waiting, etaStartAt } | null
  // while queued; position 1 = next
  etaFinishAt: Iso | null
  waitedMin: number | null
  source: { repo, tag, commit, url } | null
  // url = link to the tag on GitHub
  file: { fileName, sizeMb, sha256, expiresAt } | null
  // set when done
  error: { code, message, ref, countsToLimit } | null
  // known codes are translated by the UI (aaps_builder_busy, aaps_build_timeout, aaps_sign_timeout), any other: message as is;
  // ref is the code the customer quotes to support
  // aaps_builder_busy = AAPS_RETRY_MAX attempts used up (no free RAM on the builder); countsToLimit = false
  logs: { at, text, level: 'info' | 'ok' | 'error' }[]
  // SANITIZED: no passwords, keys or tokens
}

AapsBuildRequest {
  subscriptionId, version, variant
  android: '12+' | '11' | '9-10' | '8' | '7' | 'unknown'
  keyId
  consents: { version: consentVersion, accepted: [true, true, true] }
  notify: boolean
}

AapsDownloadDto { url, expiresAt, qrPng: string | null }
// url = one-time link `/v1/aaps/downloads/<token>`, about 10 min, ONE use
// qrPng is ALWAYS null for now. The UI draws a QR only for a "data:image/png;base64,…" value; with null it shows the link itself
// (open / copy) with a countdown to `expiresAt` instead of a code. After `expiresAt` (or `download_expired`) it offers "Wygenerować nowy link"
```

## Build window (night window of the APK builder)

Decision: APKs are built in the night window **02:00–05:00 Europe/Warsaw**; the hours are variable and set in the admin panel
(`/admin`, card **„Okno budowania APK”**, `src/features/admin/BuildWindowCard.tsx`). Customers can only read the window.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/v1/admin/aaps/build-window` | – | `AapsBuildWindowAdminDto` |
| PUT | `/v1/admin/aaps/build-window` | `AapsBuildWindowDto` | `AapsBuildWindowAdminDto` (the saved window) |
| GET | `/v1/me/aaps/builder` | – | `AapsBuilderDto` (read-only) |

```ts
AapsBuildWindowDto {
  enabled: boolean            // false = no window: a build starts as soon as it reaches the front of the queue ("Buduj całą dobę")
  start: "HH:MM"              // 24 h, 00:00–23:59, in `timezone`
  end: "HH:MM"                // 24 h; end < start = the window runs through midnight (22:00 → 06:00 ends the next day)
  timezone: string            // IANA, default "Europe/Warsaw"
  days: number[]              // ISO weekdays 1 (Mon) … 7 (Sun) on which the window OPENS; at least one, no repeats
}
AapsBuildWindowAdminDto = AapsBuildWindowDto & { next_window_start?: Iso | null }
AapsBuilderDto {
  window: AapsBuildWindowDto
  next_window_start: Iso | null     // the next OPENING of the window
  builderEnabled: boolean           // false = the builder is switched off
  available: boolean                // runner / vault ready; false → creating a key or a build gives 503 builder_unavailable
  inWindow: boolean                 // a window is open right now
  queue: { running, waiting }       // whole builder, all accounts
}
```

- `next_window_start` is an ISO 8601 string **with offset** (e.g. `2026-10-03T02:00:00+02:00`), computed by the backend. **The UI never
  calculates it**: it shows the value in the window's `timezone`, and "—" when the field is missing or `null`.
  With `enabled=false` the admin card says "Od razu – bez okna" without looking at it.
- Validation (the UI checks the same before sending): `start`/`end` match `^([01]\d|2[0-3]):[0-5]\d$`, `start ≠ end`, `days` ⊂ 1..7 without
  repeats and not empty, `timezone` a real IANA zone, `enabled` boolean.
- The window is checked **when a build starts**; changing it never interrupts a running build (the card says so). `503 builder_unavailable`
  is returned only when the builder is switched off while a build is being created.
- Customer screen, **state of the builder** (`GET /v1/me/aaps/builder`, read on page load and with every poll):
  - `builderEnabled = false` **or** `available = false` → a banner „Budowanie chwilowo niedostępne”; the start button of the empty screen and the
    last wizard step are disabled (the server would answer 503 `builder_unavailable` anyway, which has its own message). Nothing else changes: keys,
    history and downloads still work.
  - **`waiting_resources`** (the build is still queued in the database): a status of its own, polled with `GET /v1/me/aaps` every 10 s. Three lines: headline „Czeka na wolne zasoby serwera”, then „Powód: …” (`insufficient_memory` → „za mało wolnej pamięci na serwerze”, `outside_build_window` → „poza oknem budowania”), then „Następna próba o HH:mm (próba N).” `nextAttemptAt` is formatted in **Europe/Warsaw** (24 h, `Intl`). A null `nextAttemptAt` omits the clock; `attemptCount` 0 omits „(próba N)”. The lines share one `role="status"` / `aria-live="polite"` region and do not change when a poll repeats the same fields. A queued build that is **outside the window** is `waiting_resources` on the current API, so this screen is what the customer sees then; a payload that still says `queued` keeps the older queue screen below.
  - **"Start o HH:MM"** in a queued build: the window is enabled, `next_window_start` is present and `inWindow = false` → the start time is the
    **later** of `queue.etaStartAt` and `next_window_start` (the backend's ETA is window-aware, so with a long queue it can be after the opening),
    shown in the window's `timezone`. `inWindow = true` → the plain "Start za ok. N min" from `etaStartAt`. If `inWindow` is missing (older backend)
    the UI falls back to "ETA ≥ next_window_start − 15 min means the window is closed". A failing endpoint (any error) just keeps the old text.
  - the front end never calculates a window start itself.

Errors (RFC 7807, `application/problem+json`, `code`, translated in PL/EN/DE as `problem_<code>`):

| Code | Status | When |
|---|---|---|
| `aaps_window_invalid` | 422 | the body breaks a rule above; `errors[]` = `{ field: "start" \| "end" \| "timezone" \| "days" \| "enabled", code: "required" \| "format" \| "same" \| "empty" \| "invalid" }` – the card marks those fields |
| `aaps_window_forbidden` | 403 | the session is not an administrator |
| `admin_2fa_required` | 403 | admin session without 2FA (like every `/v1/admin/*`) |

Session cookie + CSRF (`X-CSRF-Token`) on PUT, as everywhere. The mock (`src/api/mock/aaps.ts`, `mockApi.ts`) implements all three
endpoints; default window = 02:00–05:00 Europe/Warsaw every day.

## Error codes the UI expects

Problem fields the UI reads (all optional): `limit`, `current`, `resetsAt` (ISO), `cause`, `retryAfterSeconds`, `errors[]`, `requestId`.
`cause` appears only on `aaps_key_invalid` (`not_keystore` | `bad_password` | `unsupported` | `no_key`); the UI ignores any other value.
`retryAfterSeconds` comes from the body, or – on a 429 – from the `Retry-After` header (whole seconds).

| Code | Status | When | What the UI does |
|---|---|---|---|
| `aaps_not_eligible` | 409 | the person's therapy is not pump / loop | message |
| `aaps_build_active` | 409 | a build of this person is already queued or running | message |
| *(type ends with `/problems/aaps-version-unavailable`)* | 409 | the tag is on the list but has no builder image (`builderAvailable: false`) | inline alert with the problem `detail` (not the translated `code`); the form stays usable |
| `aaps_limit_reached` | 409 | the daily build limit of the **account** is used up; has `limit`, `current`, `resetsAt` | „Limit N buildów na dobę jest wykorzystany. Odnowi się o HH:MM” (time of `resetsAt` in the browser's zone) |
| `aaps_key_limit_reached` | 409 | too many keys for this **person** (`AAPS_KEYS_MAX`); has `limit` | message with the number: delete an unused key |
| `aaps_key_invalid` | 422 | the upload is not a keystore, or the password is wrong; `cause` | message |
| `aaps_key_in_use` | 409 | the key is being deleted while a running build uses it | message |
| `aaps_storage_full` | 409 | the account is out of file storage | message |
| `aaps_build_not_found`, `aaps_key_not_found` | 404 | unknown id, or the file has expired | message |
| **`version_not_allowed`** | **400** | the tag is not on the list of `GET /versions` | wizard goes back to step 1, re-reads the list, picks the stable version and says so |
| `versions_unavailable` | 503 | the version list cannot be read (GitHub down, empty cache) | message; the refresh button stays |
| `refresh_throttled` | 429 | `POST /versions/refresh` too early; `Retry-After` / `retryAfterSeconds` | the button is disabled with a countdown "Kolejne odświeżenie za 4:32" |
| `download_expired` | 404 | download token expired, used or unknown (`GET /v1/aaps/downloads/{token}`) | "Link wygasł" + button „Wygenerować nowy link” |
| `builder_unavailable` | 503 | the builder is off / not ready **when a key or build is created** | message (the banner above is shown before that) |
| **`feature_not_in_region`** | **403** | the region that holds this person's data does not offer AAPS (every `/v1/me/aaps*` route; `feature` and `region` on the problem). Not a plan matter | the UI does not get here on purpose: such a person has no menu row and no screen (see **Region** below); a stray 403 is a plain message |
| `validation_error` | 422 | `errors[]` names one of: `version`, `keyId`, `consents`, `android` (the chosen tag does not install on that Android: 11 → 3.3.2.1, 9–10 → 3.2.0.4, 8 → 2.8.2.1, 7 → 2.6.2, 12+/unknown → the current line), `name`, `password` (at least 8 characters; on `/backup` the key's password), **`variant`** (`client` while the server has the client-only variant switched off) | `variant` → step 1, the full variant is selected, a note says so; `password` on `/backup` → a password dialog; other fields → message |
| `idempotency_key_required` / `_invalid` / `_reuse` | 400 / 400 / 422 | `POST /builds` without a key / a bad key / the key used with another body | the UI never triggers them (see below) |

**Build error codes** (in `AapsBuildDto.error.code`, not HTTP problems): `aaps_builder_busy` (after `AAPS_RETRY_MAX` attempts the builder never had
RAM; **does not count to the daily limit**; the screen says "Serwer budujący jest zajęty", no limit used, try later – best in the night window),
`aaps_build_timeout`, `aaps_sign_timeout` (our fault, not counted). Every other code shows `error.message`.

## Behaviour the screen relies on

- **Limit.** Builds per day are counted for the whole account. These do not count:
  - a build canceled before it started;
  - a build that failed on our side (`error.countsToLimit = false`).
- **Region.** `GET /v1/me` → `instance.regionFeatures.aaps_build` says whether the region of THIS person's data offers AAPS (missing = offered: an older backend gates nothing).
  `false` for every person of the account: no AAPS row in the menu (not greyed, no plan badge), and `/dashboard/aaps` (also through the short `/aaps`) shows a notice
  with no way to upgrade. `false` for some of the people: the screen lists only the others and never calls `GET /v1/me/aaps` for the rest (one 403 would take
  the whole screen down). The mock answers like the backend: set `instance.regionFeatures = { aaps_build: false }` and every AAPS call of that person is 403.
- **Polling.** While a build is `queued` or `building`, the UI polls `GET /v1/me/aaps` and `GET /v1/me/aaps/builder` every 10 s (every 3 s in the mock).
- **Which view is shown.** After a build finishes, the UI shows:
  - **done**, when the last build succeeded within the last 24 h;
  - **error**, when the last build failed within the last 24 h.

  After that it shows the overview.
- **Key choice in the wizard.** For "Wygeneruj nowy" the UI first calls `POST /keys`. For "Wgraj własny" it first calls `POST /keys/upload`. In both
  cases it then sends `POST /builds` with the new `keyId`. The created key id is **remembered for the attempt**: when `POST /builds` fails and the
  person presses the button again, the key is not created a second time.
- **Idempotency-Key.** `POST /builds` always carries `Idempotency-Key` (UUID). The wizard keeps it **per attempt**: a retry of the same request
  (same body, e.g. after a network error or 5xx) sends the **same** key, so the server returns the build it already made instead of a second one;
  when anything in the request changed (version, variant, key, consents, notify) a new key is generated.
- **Version list.** `GET /versions` is read when the page opens. The wizard has "Odśwież listę wersji" (`POST /versions/refresh`): spinner while
  it runs, on success the list is replaced and a toast appears, on 429 the button is disabled with a countdown from `Retry-After`.
- **Download.** "Pobierz" calls `POST /builds/{id}/download` and navigates the browser to the returned URL (the file streams, the page stays).
  "Utwórz link na telefon" shows the same kind of link as text with "Otwórz / Kopiuj" and a countdown. The link works once and for ~10 min; the UI
  never opens a link itself except as the person's click. Note: the redemption `GET /v1/aaps/downloads/{token}` is opened by the browser, so an
  expired token shows the backend's JSON 404 in the tab (the UI cannot intercept that) – hence the countdown and the fresh-link button; a
  redirect to the screen would be nicer.
- **Key backup.** `POST /keys/{id}/backup` is sent with no body. If the server answers 422 `validation_error` on `password` (flag
  `AAPS_BACKUP_REQUIRE_PASSWORD`), a dialog asks for the key's password and the call is repeated with `{ password }`.
- **Key file size.** A file over 256 KiB is refused in the browser before the upload (the server's limit; the multipart body is capped at 320 KB).
- **Not shown on purpose.** `installed` is always null (no "installed vs available" line, only "last built"), `qrPng` is always null (no QR),
  `notify` is only `['email']` (the text names the channels it gets).
- **What the backend must record.** The UI only sends the consents. The backend stores `consentVersion` with the consent timestamp, the account and the person.
- **Never in the APK.** The Nightscout address and token are not built into the APK. The user enters them in the AAPS setup wizard.
- **Demo mode only.** The "PODGLĄD STANU" bar appears only with the mock API (`MockControl.aapsDemo`). It is never shown with the HTTP API.
- **Mock scenarios** (`?mock=` names): `aaps-builder-off` (builder off → banner, 503 on keys/builds), `aaps-backup-password` (backup needs the key password → 422),
  `aaps-client-off` (variant `client` → 422 on `variant`). The mock also implements the 5-minute refresh throttle, one-use download tokens
  (`redeemAapsDownload`, mock only), 5 keys per person and the Idempotency-Key replay of `POST /builds`.

## Coming back from a dead download link (`/aaps?download=expired`)

`GET /v1/aaps/downloads/{token}` answers a browser (`Accept: text/html`) for an expired, used or unknown token with **303 → `{APP_URL}/aaps?download=expired`**
(API clients still get 404 `download_expired`). The front:

- forwards `/aaps?download=expired` to `/dashboard/aaps?download=expired` (route `aaps`; any other query is dropped);
- no session → `/login` with `state.from = '/dashboard/aaps?download=expired'`; after a password sign-in the person lands back there (only an own `/dashboard…` path is accepted);
- the AAPS screen shows a `role="alert"` – PL „Link do pobrania wygasł lub został już użyty — wygeneruj nowy” (EN / DE alike) – with **Wygeneruj nowy link**
  (`POST /builds/{id}/download?subscriptionId=` for the picked person's latest finished build; the link is shown on the "Done" view) and **Zamknij komunikat**;
  without a downloadable file only the message and "Close" are offered;
- both buttons remove `download` from the URL (other parameters, e.g. `?i=<person>`, stay).
