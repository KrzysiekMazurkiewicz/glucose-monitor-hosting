# Alert channels (P15): push, SMS, Telegram, e-mail

**Streszczenie po polsku na końcu.**

## What changed

Until P15 an alarm recipient *was* a Telegram chat. Now a recipient (`alert_recipients`) is a **person** with a name, an optional
language (`locale`) and glucose unit (`units`), and a list of **channels** (`alert_channels`): `telegram` (chat id), `sms` (E.164 number),
`push` (the Web Push devices of the account owner, see below) and `email`. Every alarm goes to every enabled channel of every enabled recipient
of the account, rendered in the **recipient's** language and unit (grandma in Polish and mg/dL, dad in Germany in German and mmol/L, from
the same alarm). The account owner's e-mail stays a separate, implicit channel (the `email` flag of a rule), exactly as before.

Alarm texts exist in Polish, English and German (`src/i18n/alert-lang.ts`, owner's decision of 11 Oct 2026; the German was not checked by a native
speaker); a recipient in any other language gets English. Everything a person reads is in that person's language (their `locale`, else the account's):
the alarm itself, the welcome of the bot, the line added to their Telegram copy when someone presses "On it", the note "X is on it", the night report
and the answer to a button they pressed.

"On it" / "Snooze" / "Undo" work from every channel through one core (`applyAction` in `services/alerts.ts`):

| channel  | how the recipient answers                                   | `alert_events.via` |
|----------|-------------------------------------------------------------|--------------------|
| Telegram | inline buttons (unchanged)                                  | `telegram`         |
| push     | notification action buttons → `POST /v1/alerts/act` (token) | `push`             |
| SMS      | reply `1` (on it), `2` (snooze), `3` (undo), `0`/`STOP`      | `sms`              |
| e-mail   | link `/#/alerts/act?token=…` → page with ONE confirm button → `POST /v1/alerts/act` | `email` |

One confirmation stops the repeats on **all** channels (it sets `alert_state.acked_by`, as before). The other recipients get a short
"X is on it" note on the channels that did not carry a copy to edit: Telegram chats without a copy, every push device, and SMS only to
people who received that alarm by SMS (cost). Telegram copies are edited in place (as before), also when the click came from SMS or push.

On-call (`shifts.ts`) is a roster of recipients, but an alarm goes to the person on duty alone only when that person has an URGENT channel for the rule (Telegram, SMS or push, switched on
in the rule and available on the server). A person with only an e-mail address does not take the alarm over: it goes to everyone at once, because nobody has to read a mailbox in time to wait
`escalateMin` for it. Without "On it" after `escalateMin` the escalation goes to everyone on their channels, e-mail recipients (not the owner) included: an e-mail is slower than the other
channels, but better than silence for a person who has nothing else (in the alarm history the escalation row shows `email: true`, and the e-mails in `delivered`, `events[]` and `deliveries[]`).
The owner's mailbox is mailed once, with the first alarm, and not again (the account e-mail or the owner's own e-mail channel with the same address: `sameMailbox`); when that skipped
mailbox is the only target of the escalation row, the row ends `skipped` (nothing is retried, no new row follows). The night report goes by the free channels (Telegram, push).

## Deliveries, costs, limits

`alert_deliveries` holds one row per (alarm, recipient channel): `sent` (handed to the provider), `delivered` (provider confirmed:
Telegram at once, SMS after Twilio's status callback), `confirmed` (the recipient answered on that channel), `failed`, `skipped`
(SMS limit, no sender). `GET /v1/me/alerts` returns them per history row (`deliveries`) and the Start tile counts delivered and
acknowledged alarms of 14 days (`GET /v1/me/glucose` → `alerts14`).

SMS cost (`cost_micros`, `cost_currency`) comes from Twilio's status callback. The monthly limit per account (calendar month, UTC) is the
highest limit of the account's live plans, `SMS_MONTHLY_LIMITS` (default `trial=100,standard=30,plus=100`; after P2: `solo=30,family=100`).
When it is used up, SMS is skipped (`skipped` / `sms_limit`), the alarm still goes by the free channels and the panel shows the limit and
the reset date (`channels.sms` in `GET /v1/me/alerts`).

**"Very low" (`urgent_low`) always goes by SMS, outside the limit** (owner's decision, 8 Oct 2026, PR-12 / AUD-073): the limit does not
block it and it does not count towards it (`SMS_OUTSIDE_LIMIT`; `channels.sms.used` leaves it out), also the "X is on it" note sent by
SMS after it. Its cost is recorded in `alert_deliveries` like any SMS, so the monthly limit no longer caps the SMS cost of an account
(budget on Twilio's side, see the conditions below). "No readings" stays within the limit.

**The owner gets one notice when the limit runs out** (same decision): the first SMS skipped for the limit in a month sends the account
owner a short message by a free channel – Telegram and push of the owner recipient (`is_owner`), or, without them, an e-mail to the
confirmed account address (template `sms_limit_reached`). Once per limit month: `sms_limit_notices` (migration 055) holds one row per
(account, month); when nothing could be sent, the row is dropped and the next skipped SMS tries again. The text has no names, numbers
or values: the limit, the reset date, "very low still goes by SMS", and a hint to add Telegram or push for people who have SMS only.

**"No readings" (`no_data`): SMS at most every 3 h on the first day, then at most once a day** (owner's decisions, 6 and 8 Oct 2026).
The alarm repeats every hour until someone taps "On it", so a sensor that is off for days used to send an SMS every hour, also at night,
and could use up the monthly limit before a later "very low". The first alarm of an episode always carries SMS. In the first 24 h of an
episode a repeat row carries SMS only when no SMS of this episode went out in the last 3 h (`NO_DATA_SMS_FIRST_DAY_MS`), after that only
when none went out in the last 24 h: "went out" = a delivery `sms` with status `sent`, `delivered` or `confirmed` (counted from the time
of its alarm row); `skipped` (limit, no sender) and `failed` (also Twilio's "undelivered") do not count, so the next hourly repeat tries
SMS again. Telegram, push and e-mail keep repeating every hour; the first alarm of an episode, the on-call escalation and the
"alarm over" message (never by SMS) are unchanged; other rules are unchanged. Replies by SMS still work for 12 h after the SMS
(`SMS_REPLY_WINDOW_MS`); after that "On it" is the Telegram / push button or the e-mail link.

**An SMS never carries the glucose value** (unencrypted transport, visible on the lock screen): only the person, the kind of alarm and how
to reply.

**Alphanumeric sender: no reply instruction** (owner's decision, 8 Oct 2026, PR-12). In production the sender is the name "GlucareHub"
(`TWILIO_FROM=GlucareHub`, sending to Poland only), which cannot receive SMS, so "1" / "2" would never arrive. When the sender of a
message is not an E.164 number (`smsSenderTakesReplies`), the alarm and test SMS leave out "Reply 1 = on it, 2 = snooze"; the panel link
stays. `GET /v1/me/alerts` → `channels.sms.replies` is `true` only when every configured sender is a number (`smsRepliesWork`); the panel
shows the hint "Reply "1" to the SMS = On it" at the phone field only then, otherwise a hint that an alarm SMS cannot be answered. With a number in `TWILIO_FROM` / `TWILIO_SENDERS` replies work as before. "On it" for an SMS-only person then needs another
channel (the on-call escalation still fires after `escalateMin`); a tokenised "On it" link in the SMS is a separate topic (longer SMS,
higher cost).

## Push: one store of devices

The devices live **only** in `push_subscriptions` (migration 042: `PUT` / `DELETE /v1/me/push-subscriptions`, the same call the *Install the
app* step of the first-steps list makes). The push channel in `alert_channels` is **one row of the owner recipient** (`is_owner`, the person
named after the account's e-mail, renamable in the panel; `address` = `devices`, no keys): it switches the owner's devices on / off, carries the
permanent failure and the delivery rows (`alert_deliveries.channel_id`, the `act` token). Saving the first subscription creates the owner
recipient and the channel (`ensurePushChannel`); removing the last device (e.g. signing out with "Turn off the alarms") keeps the channel with its
settings, marked `noDevices` (AUD-026: the panel warns, an alarm records a `skipped` delivery with `no_devices`, the next device uses the channel
again); deleting the channel in the panel (after a confirmation, AUD-153) unregisters every device. When an alarm is sent, `targetsOf` expands the channel into one target per device (`Target.device`), so each device
gets its own send, its own result in `delivery.ch` (`<channelId>:<deviceId>`) and its own `alert_deliveries` row; one transient failure retries
only that device. The push service answering 404 / 410 deletes that device from `push_subscriptions`; after the last one the channel gets
`failed_at` and a recipient without another working channel is muted until a device subscribes again. The service worker `public/sw.js` is
registered lazily, when the owner turns notifications on (`src/lib/push.ts`), never at app start.

Phones with the mobile app (`app_devices`, plan-mobile.md B6 and B8) are push devices as well:
- **The owner's phones** (signed in with the password) belong to the owner's push channel, next to the browsers.
- **A caregiver's phone** (role `caregiver`, `recipient_id`) is paired with a one-time code. The owner creates the code for a recipient who is not the owner (second parent, grandmother): `POST /v1/me/alerts/recipients/{id}/app-pairing` → `POST /v1/app/pair`.
  - It belongs to that recipient's own push channel. The channel is created when the phone turns alarms on.
  - So on-call, escalation, the backup (Telegram and SMS after the phone) and "X is on it" work for that person as for any channel.
  - Deleting that channel turns alarms off on the caregiver's phones and leaves the owner's browsers alone.
  - The caregiver's session has only `/v1/app/*` and `/v1/care/*`.

**Phones with the mobile app (plan-mobile.md B6/B7, 10.10.2026).** The owner's phones that turned alarms on in the app (`app_devices`: `alarms_enabled`,
a Firebase token, a live session – `alarmPhoneSql`) are devices of the same owner's push channel: `targetsOf` expands it into one target per phone
(`Target.phone`, key `<channelId>:app:<phoneId>`) before the browsers. Turning alarms on (`PUT /v1/app/device {alarmsEnabled: true}`) creates or
re-enables the channel like a browser subscription. The orchestrator sends through Firebase (`ctx.appPush`, `appAlarmData`): the alarm text and value like
Web Push, the buttons' labels and action token, the episode key (repeats, "X is on it" and the end of the alarm replace the same notification) and the
receipt address. The push kind is available for a rule when the server has Web Push **or** Firebase, so phones get alarms on a server without VAPID keys.
The phone confirms the receipt (`POST /v1/app/receipt`: `sent` → `delivered`; `provider_ref` = `app:<phoneId>`), acts from the notification with the
token (`POST /v1/alerts/act`) or from the app's alarm screen (`POST /v1/app/alerts/{id}/act`, the owner through the push channel), and asks for a test
that goes only to the owner's push devices (`POST /v1/app/device/test-alarm`). Firebase answering `gone` clears the phone's token (the app registers a
new one at its next start). `noDevices` counts phones too; `GET /v1/me/alerts` reports them in `channels.push.phones`.

**The phone first, Telegram and SMS as the backup (B11; owner's request, 11 Oct 2026).** For a person whose phone took the alarm (Firebase accepted the
push), Telegram and SMS wait: an `alert_deliveries` row with status `waiting` and `due_at` = now + the account's minutes (`accounts.sms_fallback_min`,
default 3, `PUT /v1/me/alerts/sms-fallback`). The orchestrator (`flushBackups`: the `live` loop every 15 s and the care tick) sends both when the time is
up, unless the phone confirmed the receipt, someone acted (on it, snooze, mute) or the episode ended (`skipped` with `phone_confirmed`, `handled`,
`over`). They go together, because Telegram reports no delivery and needs the same internet as the app: when the phone is offline, only SMS reaches it.
A backup Telegram message is stored as a copy of the alarm (`delivery.messages` / `delivery.chats`), so actions and the end of the episode edit it.
Such a person gets the end of the alarm, the "X is on it" note and the family notes (on-call, SMS limit) only on the phone. A failed push to the phone
sends Telegram and SMS at once; 0 minutes sends everything at once. The receipt carries `shown` (app 0.5.1+): a phone whose notifications or alarm
channel are off answers `shown: false`, the delivery becomes `failed` / `notifications_off` and the backup goes out at once. A phone that receives
alarms or the lock-screen view stays signed in (`extendPhoneSession`, at most once a day); a silent phone with alarms on makes the owner get the
`app_phone_expiring` e-mail 7 days before its session ends (`warnExpiringPhones`, maintenance tick), because after that it no longer rings.

**Endpoint policy (QA review of the push layer).** The server POSTs to every stored endpoint, so `PUT /v1/me/push-subscriptions` accepts only
addresses of the browsers' push services (`src/domain/push-endpoint.ts`: `fcm.googleapis.com`, `*.push.services.mozilla.com`,
`web.push.apple.com`, `*.notify.windows.com`; https, ASCII, no port, no user info) with keys of exactly 87 and 22 base64url characters, and keeps at
most 10 devices per account (the least recently seen drops out). An endpoint registered on another account moves only with the same keys (the
same browser after a login on another account; otherwise 409 `push_endpoint_conflict`, audit `push.moved`). The sender (`src/infra/web-push.ts`)
checks the same policy before every send (a row that predates it is `gone`, no request is made) and never follows redirects, so neither a stored
address nor a push service's answer can point the server at an internal host. `keys.p256dh` must be a real P-256 point (422 otherwise); a stored key that is not one, or an
`auth` of the wrong size, is `gone`. An encryption exception with valid keys (the host's crypto broke, e.g. after a Node or OpenSSL update) is `failed`, never `gone`: a fault of
the system must not delete the subscriptions of every account.

## Who sends what (API and orchestrator are two processes)

Only the **orchestrator** has the Telegram bot, the Twilio client and the VAPID key (`runtime.ts`); the API has none of them (and on the QNAP
staging no internet). Two consequences:

- The panel's *Send a test* (`POST /v1/me/alerts/test`) is processed by the API: it saves the test and leaves it queued, the orchestrator sends it
  to every channel on its next tick (a process that does have the senders, e.g. the tests, sends it at once).
- "On it" / "Snooze" / "Undo" from SMS (Twilio webhook), a push button and the e-mail link are accepted by the API: the action is saved and the repeats
  stop at once, but the API cannot edit the Telegram copies or send "X is on it" to the rest of the family. It writes one row to `alert_followups`
  and the orchestrator does that in the care tick (`flushFollowups`), from the **current** state of the alarm (an action overtaken by a later one
  leaves no stale line). Telegram buttons are handled by the orchestrator itself and do it immediately.
- When an episode ends with "alarm over", the evaluation queues one `resolved` row per alarm of that episode in `alert_followups` (migration 052),
  and `flushFollowups` edits the Telegram copies of those alarms for everyone who got one (on-call person and escalation included): the original
  text, "✋ X is on it since HH:MM" if someone took it, and "✅ Alarm over at HH:MM" (PL „✅ Alarm minął o HH:MM”), with only "Open the chart" left
  – no "On it", "Snooze" or "Undo". Once per episode (a retried "alarm over" does not repeat it), an edit error is only logged, and an old button
  still answers "This alarm is already over". Follow-ups of actions go first and the step has a 15 s budget per tick (the rest waits for the next).
  Push notifications and SMS cannot be edited; the test alarm has no episode.

## Permanent failures

A Telegram chat that blocked the bot, the last push device the push service reports gone (404/410) and a number Twilio rejects for good
(21211, 21614, …) set `alert_channels.failed_at` and disable the channel; a recipient with no working channel is muted (`enabled=false`),
so the family sees it in the panel. Turning the channel on again clears the failure; so does unmuting the recipient (it gives its failed
channels another chance, as it always did for a blocked Telegram bot), and a new push subscription also unmutes an owner who was muted only
because of that.

## Configuration

| variable | who reads it | meaning |
|---|---|---|
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | orchestrator (send), API (webhook signature) | empty SID = SMS unavailable |
| `TWILIO_FROM` | orchestrator | default sender (E.164 or alphanumeric) |
| `TWILIO_SENDERS` | orchestrator | sender per data region, `eu-central=+48…,us-east=+1…`; until P14 the region comes from the number prefix (`+1` → us-east) |
| `SMS_MONTHLY_LIMITS` | API, orchestrator | per plan id; default `trial=100,standard=30,plus=100`. **Reminder before turning Twilio on: set it** (recommendation for the trial plan: 10-20, e.g. `trial=15,standard=30,plus=100`), because the SMS of trial accounts are paid by the company; the real cost per delivery is stored (`alert_deliveries.cost_micros`, from the Twilio status webhook), so it can be counted after a week of staging |
| `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT` | API (public key to the browser), orchestrator (signing) | all three, each in its format (the public key alone would let browsers subscribe devices the server never uses); an incomplete or malformed set switches push off but does **not** stop the start (see below); none = push unavailable (409 `push_not_configured`); **changing the pair invalidates every subscription** |
| `PUBLIC_API_URL` | API, orchestrator | Twilio webhooks and the push action URL; default `APP_URL`; must start with `http://` or `https://`, otherwise it falls back to `APP_URL` and SMS is switched off (the webhook signature is computed from this address) |

**An optional channel never stops the start (fail-safe).** An incomplete or malformed configuration of push (`PUSH_VAPID_*`) or SMS (`TWILIO_ACCOUNT_SID` = `AC` + 32 hex characters,
`TWILIO_AUTH_TOKEN`, a sender in `TWILIO_FROM` / `TWILIO_SENDERS`, `PUBLIC_API_URL`) used to throw at start: API and orchestrator in a crash loop (`restart: unless-stopped`) meant no
alarm on any channel, Telegram included. Now the channel is unavailable (push: 409 `push_not_configured`; SMS: nothing is sent, the webhooks answer 400 because there is no token),
the process logs ONE error per channel with the variable NAMES only (`{ channel, problem: incomplete | invalid, variables: [...] }`, never a value; look for
`optional channel … is disabled` in `docker logs` of the API and the orchestrator right after a restart), and the panel says "Channel push / SMS: incomplete server configuration"
(`GET /v1/me/alerts` → `channels.push.misconfigured` / `channels.sms.misconfigured`). The alarm goes through the other channels. After fixing `.env`: restart the API and the orchestrator
and check that the log line is gone.

Generate VAPID keys once: `node -e "import('./dist/src/infra/web-push.js').then(m=>console.log(m.generateVapidKeys()))"` (after `npm run build`)
or `npx web-push generate-vapid-keys`. The service worker's buttons call `<PUBLIC_API_URL>/v1/alerts/act` from the app origin: keep the API
on the same origin (the default) or allow that origin in the `connect-src` of nginx's `location = /sw.js` and in `CORS_ORIGIN`. Twilio console → the number → *A message comes in*: `POST <PUBLIC_API_URL>/v1/webhooks/twilio/sms`.
The status callback is passed by the backend on every send. Both webhooks verify `X-Twilio-Signature` against
`<PUBLIC_API_URL> + path` – `PUBLIC_API_URL` must be exactly the public origin Twilio calls (no trailing slash, same scheme and host).

No new dependencies: Twilio is a `fetch` to the REST API (`src/infra/twilio.ts`); Web Push (VAPID ES256 + RFC 8291 aes128gcm) is
`node:crypto` (`src/infra/web-push.ts`, decryption round-trip in `test/unit/alert-channels.test.ts`).

## Data model (migration 043)

- `alert_recipients`: `chat_id` nullable, `+locale`, `+units`, `+is_owner`.
- `alert_channels` (recipient_id, kind, address, label, priority, enabled, verified_at, failed_at); existing chats back-filled. No push keys here:
  the push channel is one row per owner and its devices are `push_subscriptions` (042).
  Recipients inserted by older code with only `chat_id` get their Telegram channel on the first send (`syncLegacyChats`).
- `alert_rules`: `+sms`, `+push` (NULL = default of the rule: SMS only for `no_data`, `urgent_low`, `low`; push for all).
- `alert_log`: `+sms`, `+push`; `delivery` JSON gains `ch` (outcome per channel id) and `kinds` (channels per recipient).
- `alert_events`: `channel` also `sms` / `push`, `+via`.
- `alert_deliveries`, `sms_inbound` (dedupe of Twilio inbound webhooks by `MessageSid`).
- `telegram_link_codes.+recipient_id` (a link that attaches Telegram to an existing person).
- `alert_followups` (alert_id, action, actor_name, actor_channel_id, notify, at, done_at): the queue above. Migration 052 adds `action = 'resolved'` (end of episode, `actor_name` empty).

Down steps are in the comment at the end of the migration file.

## API

New: `POST /v1/me/alerts/recipients`, `POST /v1/me/alerts/recipients/{id}/channels`, `PATCH`/`DELETE …/channels/{channelId}`,
`POST /v1/alerts/act` (public, token), `POST /v1/webhooks/twilio/sms`, `POST /v1/webhooks/twilio/status`. Push devices: `PUT`/`DELETE /v1/me/push-subscriptions` (P3).
Changed: `GET /v1/me/alerts` (`channels.sms`, `channels.push`, recipients with `channels`, history `deliveries`, rules `sms`/`push`),
`PUT /v1/me/alerts` (optional `sms`/`push` per rule), `PATCH /v1/me/alerts/recipients/{id}` (`locale`, `units`),
`POST /v1/me/alerts/telegram/link` (optional `recipientId`), `GET /v1/me/shifts` (`channelsAvailable`, `channels`),
`GET /v1/me/onboarding` (`channels`, step `channels.sms/push`; the second-caregiver step counts recipients of any channel and no longer
disappears without a Telegram bot), `GET /v1/me/glucose` (`alerts14`). Details: `openapi.yaml`.

AUD-006 (PR-13, migration 056): an e-mail or SMS channel of a recipient gets alarms (and the panel test) only after the address is confirmed –
e-mail by a one-time link (`/#/alerts/confirm?token=…`, 7 days, `POST /v1/alerts/confirm`), SMS by a 6-digit code typed by the owner
(`POST …/channels/{channelId}/verify`; new link or code: `POST …/channels/{channelId}/resend`). Actions (`POST /v1/alerts/act`, SMS replies) count only from a
confirmed channel (`reason: unverified` otherwise). Every alarm e-mail carries an unsubscribe link and `List-Unsubscribe` (one-click `POST /v1/alerts/unsubscribe`).
Channels from before the migration keep getting alarms, get one request and are switched off 14 days after it without a confirmation. Limits:
`ALERT_TEST_DAILY_LIMIT` (tests per account per day, default 20), `ALERT_EMAIL_DAILY_LIMIT` (alarm e-mails per address per day, default 100).

## Front-end

`public/sw.js` shows the push alarm with action buttons and posts the action with the token from the payload (no session needed – the
recipient may have no account); it has no `fetch` handler and no cache. `/alerts/act` (also `/#/alerts/act`) is the e-mail link's landing page: it only ASKS. Opening it saves nothing (a link scanner that
opens the page and runs its script cannot acknowledge an alarm nobody looked at); the one button, "Confirm: I'm on it" (`?action=snooze` /
`?action=undo` get their own), posts once with the token, and a second tap while the request is on its way saves nothing twice. After the answer
"Undo" is a button too. The token and `POST /v1/alerts/act` are unchanged; the sentence in the e-mail says to confirm on the page.
The token (valid 48 h) never stays in the query of the address: `src/lib/hashRoute.ts` moves it into the URL fragment (`/alerts/act?action=ack#token=…`),
which is neither sent to the server nor part of a Referer, so it reaches no access log (the nginx `combined` format writes the Referer of the lazy page chunk and of the API call).
The path form with the token in the query (a pasted address) is covered by nginx `location = /alerts/act` (the SPA document without an access log, `Referrer-Policy: no-referrer`,
the full header set): copy `deploy/staging/nginx.conf` to the server and `nginx -s reload`.
Push is turned on per device in Notifications → *Push on this device* or in *First steps* (one module, `src/lib/push.ts`); iPhone needs the home-screen app (iOS 16.4+) and **push does not break through Do Not Disturb**
(shown in the panel; the night-time answer is SMS now and the voice escalation of P6 later).

---

## Streszczenie (PL)

Odbiorca alarmów to teraz osoba z listą kanałów: Telegram, SMS (Twilio), push (PWA) i e-mail – Telegram jest jednym z kanałów, nie
jedynym. Alarm idzie na każdy włączony kanał każdego odbiorcy, w jego języku i jednostce. „Zajmuję się” / „Drzemka” działa z każdego
kanału (przyciski w Telegramie i push, odpowiedź „1”/„2” na SMS, link w e-mailu) i jedno potwierdzenie wstrzymuje ponowienia na
wszystkich (na 30 min przy bardzo niskim i braku danych, na 60 min przy reszcie – potem, gdy warunek trwa, wracają); reszta rodziny dostaje „X zajmuje się”. Link w e-mailu otwiera stronę z jednym przyciskiem „Potwierdź: zajmuję się”: samo otwarcie
niczego nie zapisuje (skaner linków wykonujący JS nie potwierdzi alarmu), zapis idzie dopiero po kliknięciu. Token z linku (ważny 48 h) front od razu przenosi z zapytania do
fragmentu adresu (`#token=…`), więc nie trafia do access-logów ani do Referera, a nginx `location = /alerts/act` (bez access-loga, `no-referrer`) chroni wariant ścieżkowy. Dyżury układa się z odbiorców, ale alarm idzie najpierw tylko do osoby na dyżurze, gdy ma ona pilny kanał dla tej reguły (Telegram, SMS, push); osoba tylko z e-mailem nie przejmuje alarmu (idzie od razu do wszystkich), bo skrzynki nikt nie musi czytać na bieżąco. Doręczenia są liczone per kanał
(`alert_deliveries`) – widać je w historii i na kafelku Start. SMS nie niesie wartości glikemii, kosztuje i ma limit miesięczny z planu
(`SMS_MONTHLY_LIMITS`, domyślnie trial 100 / standard 30 / plus 100; przed włączeniem Twilio ustaw go świadomie, rekomendacja dla trialu to 10–20, bo SMS-y
kont próbnych idą na koszt firmy); po wyczerpaniu alarm idzie kanałami bezpłatnymi, a panel pokazuje komunikat. Konfiguracja: `TWILIO_*`,
`PUSH_VAPID_*`, `PUBLIC_API_URL` (tabela wyżej; niepełny albo błędny zestaw nie zatrzymuje startu: kanał jest niedostępny, błąd w logu zawiera same nazwy zmiennych, a panel pokazuje „Kanał X: niepełna konfiguracja serwera”); webhook Twilio dla numeru: `POST <PUBLIC_API_URL>/v1/webhooks/twilio/sms`. Push z PWA nie
przebija na iPhonie „Nie przeszkadzać” – panel to pokazuje i kieruje do SMS / eskalacji (P6).
Telefon z aplikacją idzie pierwszy: osoba, której telefon przyjął alarm, dostaje Telegram i SMS dopiero, gdy telefon nie potwierdzi odbioru w czasie z ustawień (domyślnie 3 min) i nikt nie zareaguje – wtedy oba naraz, bo Telegram nie potwierdza doręczenia i potrzebuje tego samego internetu co aplikacja. „Koniec alarmu” i notki taka osoba dostaje tylko na telefon; 0 min = wszystko naraz. Telefon z wyłączonymi powiadomieniami zgłasza, że alarmu nie pokazał (`shown: false`), i zapas idzie od razu. Telefon, który odbiera alarmy, nie traci sesji; milczący – e-mail do właściciela 7 dni przed jej końcem.
Wysyła wyłącznie orchestrator (bot, Twilio, klucz VAPID); API zapisuje akcje z SMS, push i e-maila oraz test z panelu, a edycje kopii w Telegramie, notki
„X zajmuje się” i sam test wysyła orchestrator z kolejki w najbliższym ticku (`alert_followups`, `flushFollowups`). Po „koniec alarmu” kopie alarmów epizodu
w Telegramie tracą „Zajmuję się” i „Drzemkę” (zostaje „Otwórz wykres”) i dostają dopisek „✅ Alarm minął o HH:MM” – raz na epizod, z tej samej kolejki (AUD-065).

---

## Znane ograniczenia i warunki włączenia SMS

Ustalenia przeglądu QA (qa-p15) świadomie niepoprawiane przed scaleniem. Część idzie do backlogu, część to warunki, które trzeba spełnić przed włączeniem SMS na produkcji. Procedury wdrożeniowe
(cofnięcie obrazów, restart orchestratora w trakcie epizodu, `nginx -s reload`) są w `docs/DEPLOY.md` (punkt „P15: wdrożenie, restart i cofnięcie”).

### Historia alarmów i ponowienia
- **Opis „komu wysłano” po ponowieniu bywa pomylony (Q7).** `alert_log.delivered` („Kamil · Telegram; Ola · SMS”) składa `deliveredText` z tablicy `delivery.names` i kluczy `delivery.kinds`, a JSONB
  w PostgreSQL nie zachowuje kolejności kluczy: po ponowieniu imię może dostać kanały innej osoby (w próbie QA 11 na 12 prób z sześcioma odbiorcami i dwoma rodzajami kanałów). Dotyczy tylko tego tekstu
  w historii; `alert_deliveries` (osoba × kanał × status) jest poprawne i to z niego czytaj, kto co dostał. Dla samego Telegrama bez zmian. Poprawka w backlogu: trzymać `{ name, kinds }` per odbiorca.
- **Wiersz w trakcie ponowienia z poprzedniego wydania pokazuje tylko nowych odbiorców (Q10).** Wiersz zapisany kodem sprzed kanałów (`delivery` tylko z `tg`, bez `ch`) po wdrożeniu nie dubluje
  Telegrama (kto już dostał, jest pomijany), ale `delivered` wymienia tylko tych, którzy dostali po wdrożeniu. Jednorazowo przy wdrożeniu i tylko w tekście historii.
- **Kolejka dostarcza „co najmniej raz”.** `delivery` zapisuje się dopiero na końcu wiersza, więc po padzie procesu albo po przekroczeniu dzierżawy (2 min) każdy kanał może pójść drugi raz (SMS = koszt).
  Wysyłka jest sekwencyjna: wolny dostawca (Twilio, usługa push) wydłuża tik dla wszystkich kont (budżet 30 s liczy się tylko między wierszami). Restart orchestratora: `docs/DEPLOY.md`.
- **Przyciski push na iPhonie i stare powiadomienia (Q16).** „Zajmuję się” / „Drzemka” w powiadomieniu push na iOS mogą nie działać (Web Push na iOS prawdopodobnie bez przycisków akcji, niezweryfikowane
  na prawdziwym iPhonie; zostaje link w e-mailu i SMS). Stare powiadomienie push z przyciskami zostaje na ekranie po „koniec alarmu” (kopie w Telegramie tracą wtedy przyciski – AUD-065; stary przycisk push odpowiada „Ten alarm już minął”). Podpowiedź `almost` w Pierwszych krokach nadal mówi
  „dodaj odbiorcę (Telegram, SMS, push)”, a push dostaje tylko właściciel. Telegram: `delivery.messages` i `delivery.chats` są kluczowane samym `message_id` (unikalnym tylko w obrębie czatu; zachowanie
  sprzed P15, atrapa w testach ma globalne id), do sprawdzenia na prawdziwym Telegramie.
- **Przycisk Telegrama czeka na wysyłkę notek (Q13).** `answerCallbackQuery` idzie po `tellFamily`, które wysyła SMS i push (do 10 s każdy), a `pollTelegram` jest sekwencyjny, więc awaria Twilio spowalnia
  przyciski Telegrama wszystkich kont. Backlog: notki „X zajmuje się” także dla Telegrama przez `alert_followups`.

### SMS: treść i koszt (Q12)
- Wszystkie szablony SMS idą w UCS-2 (półpauza „–” i polskie znaki), więc 112–131 znaków to 2 segmenty = dwukrotny koszt; tekst z samego ASCII mieści się w jednym segmencie.
- Notki „X zajmuje się” wysyłane SMS-em nie mają `statusCallbackUrl`: ich koszt i status nigdy nie dopiszą się do `alert_deliveries`.
- ~~„Odpowiedz 1 = zajmuję się, 2 = drzemka” jest w treści także przy nadawcy alfanumerycznym~~ – od PR-12 SMS z nadawcy alfanumerycznego jej nie ma (odpowiedzi działają tylko z numerem w `TWILIO_FROM` / `TWILIO_SENDERS`), a podpowiedź w panelu przy polu numeru obiecuje odpowiedź tylko przy `channels.sms.replies: true`.

### Push: urządzenia i klucze
- **Limit 10 urządzeń (F3):** przy zapisie 11. wypada najdawniej ZAPISANE urządzenie. Front woła `PUT /v1/me/push-subscriptions` tylko przy ręcznym włączeniu, więc `last_seen_at` to czas zapisu,
  a nie ostatniej aktywności; przy 11. urządzeniu może to być główny telefon, który trzeba włączyć od nowa.
- **Brak `pushsubscriptionchange` w `sw.js` (F4):** gdy przeglądarka sama zmieni subskrypcję, stara dostaje 410 i znika, a push trzeba włączyć na urządzeniu ponownie ręcznie.
- **Niepasująca para VAPID i rotacja kluczy (Q19):** `loadConfig` sprawdza tylko kształt kluczy. Para „prywatny A, publiczny B” przechodzi start (na Node 24 podpis JWT nie rzuca, na Node 26 rzuca „Invalid JWK EC key”),
  a rozjazd wykrywa dopiero usługa push (401 / 403). Te odpowiedzi, także 403 po ZMIANIE pary, są `failed`, a nie `gone` (tylko 404 / 410), więc urządzenia wpadają w ponowienia (5 prób na alarm)
  i nigdy nie są sprzątane. Po zmianie pary kluczy wyczyść subskrypcje, a użytkownicy włączają push od nowa: `DELETE FROM push_subscriptions;`. Kanały push
  zostają wtedy „bez urządzeń” (panel ostrzega, a alarm zapisuje pominięcie `no_devices`, AUD-026), a „Włącz na tym urządzeniu” zastępuje subskrypcję przeglądarki
  zrobioną starym kluczem nową (AUD-150; przed PR-23 front zapisywał starą). Dawne `DELETE FROM alert_channels WHERE kind = 'push';` nie jest potrzebne. W backlogu: samokontrola przy starcie orchestratora (próbny JWT zweryfikowany kluczem publicznym; przy rozjeździe
  ostrzeżenie i wyłączenie push) albo mapowanie powtarzających się 401 / 403 urządzenia na `gone` po N dniach.
- **Przeniesienie endpointu między kontami naraz w obie strony (Q17, D):** ta sama przeglądarka zapisana równocześnie na koncie A (z urządzenia B) i na koncie B (z urządzenia A) bierze blokady
  właścicieli w odwrotnej kolejności; Postgres przerywa jedną transakcję (deadlock 40P01), a to żądanie kończy się błędem 500 do ponowienia. Stan zostaje spójny, a sytuacja jest praktycznie
  nieistotna (jedna przeglądarka należy w danej chwili do jednego konta); ewentualna poprawka: blokady właścicieli w kolejności id.

### Konfiguracja kanałów opcjonalnych (Q14)
- **Cicha dezaktywacja kanału po błędnej konfiguracji (F):** kanał wyłączony przez niepełne lub błędne `PUSH_VAPID_*`, `TWILIO_*` albo `PUBLIC_API_URL` jest widoczny tylko w logu (`optional channel … is disabled`)
  i na stronie Powiadomień (`misconfigured`); docelowo powinien być też wiersz w widoku admina (zdrowie systemu), żeby literówka w `.env` nie czekała na zauważenie w logu.

### Warunki przed włączeniem SMS na produkcji (Q15; nie blokują scalenia)
Przyjmuje się dowolny numer E.164 (także premium i zagraniczny), a limit miesięczny jest per konto, bez limitu globalnego: to wektor kosztu (SMS pumping).
Od AUD-006 (PR-13, migracja 056) numer dostaje alarmy dopiero po potwierdzeniu kodem, a test z panelu ma limit dobowy. Przed włączeniem Twilio na produkcji:
1. ✅ weryfikacja numeru (PR-13): po dodaniu numer dostaje SMS z 6-cyfrowym kodem (24 h, bez danych osoby), właściciel wpisuje kod w panelu
   (`POST …/channels/{id}/verify`; 5 błędnych = blokada kodu, nowy kod najwyżej raz na minutę, 5 na dobę na numer, 30 na dobę na konto); do potwierdzenia
   numer nie dostaje alarmów ani testu, a jego „1” / „2” nic nie zapisuje (odpowiedź z wyjaśnieniem); „STOP” / „0” działa zawsze. Numery dodane przed
   migracją dostają jedną prośbę, gdy Twilio zacznie działać, i 14 dni na potwierdzenie (potem kanał wyłączony z audytem). Zostaje: SMS z kodem nie liczy się
   do `SMS_MONTHLY_LIMITS` (koszt ogranicza limit próśb), a Geo Permissions (pkt 3) chronią przed numerami premium;
2. `SMS_MONTHLY_LIMITS` świadomie: trial 10–20 (np. `trial=15,standard=30,plus=100`), bo SMS-y kont próbnych idą na koszt firmy (DECYZJA właściciela: limit zostaje po stronie właściciela, kod bez zmian). PR-12: limity planów bez zmian, ale „brak danych” zużywa ich mniej (pierwsza doba: SMS co 3 h zamiast co godzinę, czyli do 8 na odbiorcę; potem raz na dobę), a bardzo niski cukier idzie poza limitem – limit nie ogranicza już kosztu SMS konta, więc budżet dzienny w Twilio (p. 3) jest jedynym górnym ogranicznikiem;
3. Twilio Geo Permissions ograniczone do krajów obsługiwanych (na start tylko Polska, nadawca alfanumeryczny „GlucareHub” – decyzja właściciela 8.10.2026) i budżet dzienny (Usage Triggers);
4. umowa powierzenia przetwarzania (DPA) z Twilio, jak z Resend;
5. test z panelu liczy się do limitu SMS, ale od PR-13 ma limit `ALERT_TEST_DAILY_LIMIT` (domyślnie 20 na dobę na konto, 429 `test_daily_limit`; nadal raz na minutę
   na osobę) i idzie tylko na potwierdzone numery – przy limicie planu 30 SMS / miesiąc kilka testów nadal może go wyczerpać, więc limit planu ustawiać świadomie (pkt 2);
6. ~~odbiorca tylko-SMS po wyczerpaniu limitu dostaje `skipped` / `sms_limit` bez powiadomienia właściciela~~ – zrobione w PR-12: bardzo niski cukier idzie SMS-em zawsze (poza limitem), a właściciel dostaje raz na miesiąc limitu powiadomienie bezpłatnym kanałem (Telegram / push, inaczej e-mail). „Brak danych” zostaje w limicie (decyzja do potwierdzenia, czy pierwsza doba też ma iść poza limitem); pozostałe reguły po wyczerpaniu dalej `skipped` / `sms_limit`.
