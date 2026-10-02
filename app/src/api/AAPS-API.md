# AAPS app – API contract for the backend

The screen **Konfiguracja › Aplikacja AAPS** (`/dashboard/aaps`, `src/features/account/live/AapsPage.tsx`) is ready
on the front end. It talks to the backend only through the methods below (`src/api/ports.ts`; HTTP adapter
`src/api/http.ts`; types `src/api/types.ts` → `Aaps*`). The mock (`src/api/mock/aaps.ts`) shows the expected behaviour.

General rules are the same as for the rest of `/v1/me/*`:
- session cookie and CSRF (`X-CSRF-Token`) on every POST/DELETE;
- errors as `application/problem+json` with `code`;
- everything is scoped to the account from the session;
- `subscriptionId` picks the person, as in the other screens.

Times are ISO 8601 strings in UTC.

## Endpoints

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/v1/me/aaps?subscriptionId=` | – | `AapsStateDto` |
| GET | `/v1/me/aaps/versions` | – | `AapsVersionsDto` |
| GET | `/v1/me/aaps/builds?subscriptionId=` | – | `AapsBuildDto[]`, newest first |
| GET | `/v1/me/aaps/builds/{id}` | – | `AapsBuildDto` |
| POST | `/v1/me/aaps/builds` | `AapsBuildRequest`, header `Idempotency-Key` | `AapsBuildDto` (status `queued`) |
| DELETE | `/v1/me/aaps/builds/{id}` | – | 204, cancels a `queued` or `building` build |
| POST | `/v1/me/aaps/builds/{id}/download` | – | `AapsDownloadDto` (one-time link) |
| POST | `/v1/me/aaps/keys` | `{ subscriptionId, name, password }` | `AapsKeyDto`, generates a key |
| POST | `/v1/me/aaps/keys/upload` | multipart: `subscriptionId`, `name`, `password`, `file` (.jks) | `AapsKeyDto` |
| POST | `/v1/me/aaps/keys/{id}/backup` | – | `AapsDownloadDto`, link to the encrypted copy |
| DELETE | `/v1/me/aaps/keys/{id}` | – | 204 |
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
  // version reported by AAPS in Nightscout devicestatus, if known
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
  // channels of the "file ready" notice
  keys: AapsKeyDto[]
  files: AapsFileDto[]
  // APKs still downloadable
  consentVersion: string
  // e.g. "2026-10"; the build must confirm this version
}

AapsVersionDto { version, channel: 'stable' | 'old' | 'test', releasedAt, note, minAndroid }
AapsVersionsDto { fetchedAt, versions: AapsVersionDto[] }
// include test versions; the UI hides them behind "Pokaż wersje testowe"

AapsKeyDto { id, name, origin: 'generated' | 'uploaded', createdAt, usedInBuilds, fingerprint, inUse }
// fingerprint = SHA-256 of the signing certificate, in "AA:BB:…" form
AapsFileDto { buildId, version, variant, sizeMb, createdAt, expiresAt }

AapsBuildDto {
  id, subscriptionId, version, variant: 'full' | 'client', keyId, keyName
  status: 'queued' | 'building' | 'done' | 'error' | 'canceled'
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
  // message is shown as is; ref is the code the customer quotes to support
  logs: { at, text, level: 'info' | 'ok' | 'error' }[]
  // SANITIZED: no passwords, keys or tokens
}

AapsBuildRequest {
  subscriptionId, version, variant
  android: '12+' | '10-11' | 'unknown'
  keyId
  consents: { version: consentVersion, accepted: [true, true, true] }
  notify: boolean
}

AapsDownloadDto { url, expiresAt, qrPng: string | null }
// url = one-time link, about 10 min
// qrPng = "data:image/png;base64,…" of the same link; the UI accepts only that prefix and shows a placeholder when it is null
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
AapsBuilderDto { window: AapsBuildWindowDto, next_window_start: Iso | null }
```

- `next_window_start` is an ISO 8601 string **with offset** (e.g. `2026-10-03T02:00:00+02:00`), computed by the backend. **The UI never
  calculates it**: it shows the value in the window's `timezone`, and "—" when the field is missing or `null`.
  With `enabled=false` the admin card says "Od razu – bez okna" without looking at it.
- Validation (the UI checks the same before sending): `start`/`end` match `^([01]\d|2[0-3]):[0-5]\d$`, `start ≠ end`, `days` ⊂ 1..7 without
  repeats and not empty, `timezone` a real IANA zone, `enabled` boolean.
- The window is checked **when a build starts**; changing it never interrupts a running build (the card says so). `503 builder_unavailable`
  is returned only when the builder is switched off while a build is being created.
- Customer screen: while a build is queued, `AapsPage` calls `GET /v1/me/aaps/builder`; when the window is enabled and `next_window_start`
  is present **and the build's `queue.etaStartAt` is not earlier than `next_window_start − 15 min`** (i.e. no window is open right now), the
  queue shows „Start o 02:00” (time in the window's zone) instead of "Start za ok. N min". A failing endpoint just keeps the old text.
  So `queue.etaStartAt` should be window-aware.

Errors (RFC 7807, `application/problem+json`, `code`, translated in PL/EN/DE as `problem_<code>`):

| Code | Status | When |
|---|---|---|
| `aaps_window_invalid` | 422 | the body breaks a rule above; `errors[]` = `{ field: "start" \| "end" \| "timezone" \| "days" \| "enabled", code: "required" \| "format" \| "same" \| "empty" \| "invalid" }` – the card marks those fields |
| `aaps_window_forbidden` | 403 | the session is not an administrator |
| `admin_2fa_required` | 403 | admin session without 2FA (like every `/v1/admin/*`) |

Session cookie + CSRF (`X-CSRF-Token`) on PUT, as everywhere. The mock (`src/api/mock/aaps.ts`, `mockApi.ts`) implements all three
endpoints; default window = 02:00–05:00 Europe/Warsaw every day.

## Error codes the UI expects

| Code | Status | When |
|---|---|---|
| `aaps_not_eligible` | 409 | the person's therapy is not pump / loop |
| `aaps_build_active` | 409 | a build of this person is already queued or running |
| `aaps_limit_reached` | 409 | the daily build limit of the account is used up |
| `aaps_key_invalid` | 422 | the upload is not a keystore, or the password is wrong |
| `aaps_key_in_use` | 409 | the key is being deleted while a running build uses it |
| `aaps_storage_full` | 409 | the account is out of file storage |
| `aaps_build_not_found`, `aaps_key_not_found` | 404 | unknown id, or the file has expired |
| `validation_error` | 422 | `errors[]` names one of: `version`, `keyId`, `consents`, `android` (Android 10–11 cannot install 3.4), `name`, `password` (at least 8 characters) |

## Behaviour the screen relies on

- **Limit.** Builds per day are counted for the whole account. These do not count:
  - a build canceled before it started;
  - a build that failed on our side (`error.countsToLimit = false`).
- **Polling.** While a build is `queued` or `building`, the UI polls `GET /v1/me/aaps` every 10 s (every 3 s in the mock).
- **Which view is shown.** After a build finishes, the UI shows:
  - **done**, when the last build succeeded within the last 24 h;
  - **error**, when the last build failed within the last 24 h.

  After that it shows the overview.
- **Key choice in the wizard.** For "Wygeneruj nowy" the UI first calls `POST /keys`. For "Wgraj własny" it first calls `POST /keys/upload`. In both cases it then sends `POST /builds` with the new `keyId`.
- **What the backend must record.** The UI only sends the consents. The backend stores `consentVersion` with the consent timestamp, the account and the person.
- **Never in the APK.** The Nightscout address and token are not built into the APK. The user enters them in the AAPS setup wizard.
- **Demo mode only.** The "PODGLĄD STANU" bar appears only with the mock API (`MockControl.aapsDemo`). It is never shown with the HTTP API.
