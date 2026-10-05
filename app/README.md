# GlucareHub – frontend (Beta)

React 19 + TypeScript (strict) + Vite + Tailwind + shadcn-style components (Radix) + react-router + react-i18next.
The product name is GlucareHub (`VITE_BRAND`, default in `src/config.ts`). Customer Nightscout addresses are `<name>.<VITE_DOMAIN>`. A production build (`vite build`, mode `production`) uses `glucarehub.com` and `https://api.glucarehub.com` when those variables are unset. Dev, Vitest and `vite build --mode e2e` keep the placeholder domain `example.test`.

**Nothing in this app is real**: payments, e-mails and the backend are mocks, prices are test prices, legal texts are drafts.

## Run

```bash
npm install
npm run dev          # mock API (default), http://localhost:5173
npm run build        # tsc -b && vite build  → dist/; needs VITE_API_MODE=http (or VITE_ALLOW_MOCK_BUILD=true for a demo build), see below
npm run preview      # serve dist/ (needs SPA fallback, see below)
npm run lint         # eslint (incl. jsx-a11y), 0 warnings allowed to stay
npm test             # Vitest + Testing Library (jsdom)
npm run e2e          # Playwright (builds with --mode e2e and serves on :4173)
npm run audit        # overflow (390/1440) + AA contrast + axe over routes × PL/EN/DE × light/dark
npm run shots        # screenshots → screens/*.png + montage screens/przeglad-app.png
```

TypeScript: `tsc` is TypeScript 7 (`@typescript/native` = alias of `typescript@7`); the `typescript` package is an alias of `@typescript/typescript6` (TS 6 API, binary `tsc6`), because typescript-eslint does not support TS 7 yet (TS 7.0 ships no API). When typescript-eslint supports TS ≥ 7.1, drop both aliases.

Playwright uses its own Chromium; to use a system Chrome: `PW_CHROME_PATH=/usr/bin/google-chrome npm run e2e`
(one-off browser install otherwise: `npx playwright install chromium`).

## API layer (ports & adapters)

| File | Role |
|---|---|
| `src/api/types.ts` | DTOs, account state machine (`pending→active→past_due→suspended→deleted`), RFC 7807 `ProblemDetails` |
| `src/api/ports.ts` | `GlucoApi` interface – the only thing the UI depends on |
| `src/api/http.ts` | real adapter (`fetch` with `credentials: 'include'`, httpOnly session cookie + CSRF header, one retry on 403 `csrf_invalid`, `Idempotency-Key`, problem mapping) |
| `src/api/mock/*` | in-memory adapter (state in `sessionStorage`, never secrets), idempotency semantics, BLIK/PayPal/card flows, provisioning simulation |
| `src/api/index.ts` | `createApi()` picks the adapter by `VITE_API_MODE=mock\|http` (the in-memory backend is a separate lazy chunk and is tree-shaken out of `VITE_API_MODE=http` builds; only the demo-menu scenario names remain in the bundle) |
| `src/api/CONTRACT.md` | endpoints, DTOs, conventions and open questions for the backend |

Env: `VITE_API_MODE` (`mock`), `VITE_API_BASE_URL` (backend **origin** without `/v1`, the adapter adds it), `VITE_CSRF_COOKIE` (default `gh_csrf`), `VITE_CSRF_HEADER` (default `X-CSRF-Token`), `VITE_POLL_MS`, `VITE_CONFIRM_TIMEOUT_MS`, `VITE_MOCK_LATENCY_MS`, `VITE_MOCK_STEP_MS`, `VITE_MOCK_CONFIRM_MS`, `VITE_MOCK_BLIK_RECURRING`. The API contract (paths, DTOs, what is missing in the backend, open questions) is `src/api/CONTRACT.md`. See `.env.example`; `.env.e2e` has fast timings for tests.

## Demo scenarios (mock mode only)

Append `?mock=<name>[,<name>]` to any URL – it resets the demo data and applies the scenario:
`active`, `trial`, `canceled`, `pastdue`, `suspended` (non-payment), `suspended-admin` (suspended by the administrator – no pay button), `admin` (signed-in admin with 2FA; demo data has unrefunded payments), `admin-no-2fa` (admin session without 2FA → 403 `admin_2fa_required`), `confirming` (back from Stripe, webhook delayed → "Confirming your payment"), `confirm-hold` (webhook never arrives → timeout message; combine: `confirming,confirm-hold`), `empty`, `full` (no seats → waiting list), `offline` (network error), `paypal` (capabilities report PayPal), `blik-recurring`, `provision-hold`, `provision-fail`, `slow` (loading states).
Admin sign-in in the mock (`/admin/login`): any `admin@…`/`owner@…` e-mail, any password except `wrong`, any 6-digit code except `000000` (a code can be used once).
Example: `/dashboard?mock=suspended`. The "Demo scenarios" button at the screen edge lists them.
Payment is one redirect to Stripe Checkout (mock page `/mock/checkout/…`: approve / decline / abandon); there is no BLIK code input in the app. Test values: subdomain `kasia-cgm` is taken, `admin`/`test`/`demo`… reserved.

## Against the real backend

```bash
VITE_API_MODE=http VITE_API_BASE_URL=https://api.glucarehub.com npm run build
```
`vite build` refuses to run without `VITE_API_MODE=http` (`src/lib/buildGuard.ts`): the default mock mode would ship the in-memory backend (fake sign-in and payments) with nothing on screen saying so. A deliberate demo build sets `VITE_ALLOW_MOCK_BUILD=true`; `.env.e2e` does, so `npm run e2e` and `vite build --mode e2e` keep working. The dev server, `vite preview` and Vitest are not affected.
Backend env that must match the front origin: `APP_URL`, `CORS_ORIGIN`, `CHECKOUT_SUCCESS_URL_TEMPLATE` / `CHECKOUT_CANCEL_URL_TEMPLATE`
(`/payment/return?ctx=…`), `MAGIC_LINK_URL_TEMPLATE`. Details, nginx and Traefik examples: **`DEPLOY.md`**. Smoke results against the backend on fakes:
`/workspace/smoke/SMOKE.md` and `src/api/CONTRACT.md` §11. The session is an httpOnly cookie (`gh_session`) with CSRF (`gh_csrf` + `X-CSRF-Token`); the frontend never stores a token. The frontend and the API must be same-site (e.g. `app.glucarehub.com` + `api.glucarehub.com`) and the backend's `CORS_ORIGIN` must be the exact frontend origin (CORS with credentials).

Roles: `GET /me` → `role`. Admins go to `/admin` (sign in at `/admin/login` with e-mail + password + TOTP); customers never see the admin panel.

## Hosting

Real paths are used (no hash routing except the e-mail magic link, which `src/lib/hashRoute.ts` rewrites), so the host must serve `index.html`
for every non-file path, including `/payment/return` and `/auth/verify` – see `DEPLOY.md`. `/mock/checkout/*` exists only in mock mode.

## Accessibility notes

WCAG 2.1 AA target: skip link, focus moves to `<main>` on navigation and to the step heading in the wizard (announced through a polite live region),
error summary with `role="alert"` and links to fields, `aria-invalid`/`aria-describedby` on fields, Radix dialogs (focus trap, Esc, focus return),
44 px touch targets, `prefers-reduced-motion`, long German words wrap (`hyphens`, `overflow-wrap`) – checked by `npm run audit` and `e2e/a11y.spec.ts`.
Automated checks do not replace a manual screen-reader pass (not done).

## i18n

`src/i18n/locales/{en,pl,de}.json` (identical key sets, typed keys). English is the default; PL/DE by stored choice, `?lang=` or a matching browser language.
The one list of languages is the registry `src/i18n/languages.ts`: it says which languages the app ships a catalog for (`isLang`, i18next), which are published on the public site (the `/xx` routes, hreflang, the site's language switcher: `site`) and which are offered in the panel's menu (`enabled`: only complete languages, so German is on the site but not in the panel menu yet). ES/FR/NL are listed in both menus as "soon" (disabled).
Language-prefixed public pages: `/en`, `/pl`, `/de` (landing) and `/<lang>/migrate` are the language of the page (read from the address before the first render, so there is no flash of another language and `<html lang>` is right from the start; the address only fills an EMPTY stored choice, a link in another language never overwrites it) and the hreflang targets; the `x-default` is the English version (`/en`). The unprefixed paths show the visitor's language and canonicalise to that language version; links on a language page keep the prefix.

## Landing page per market (P1)

`src/features/landing/market.ts` derives the visitor's market from a country code: glucose unit of the examples (mmol/L for UK, IE, CZ, SK, UA, NL, Nordics, CA – the approved country → unit table; DE and the rest mg/dL), devices named first (Libre in the EU, Dexcom G7 in the US), the alarm channel in the example (Telegram for PL/DE/UA/CZ/SK, the e-mail alarm elsewhere: only channels the product has, push and SMS come back with the channel layer P15), the school section (PL school pack, US DMMP / 504, UK IHP), the tax line and the regional disclaimer (EU "not a medical device", US "general wellness").
The country comes from these sources only, in order: `?country=XX` / the "Prices for" picker (stored as `gh-country`), the market of a one-region language address (`/pl` → PL, `/de` → DE, by the registry `src/i18n/languages.ts`: a language page looks the same to a crawler from the US and to a reader on holiday), the API hint `GET /v1/country/hint` (CF-IPCountry, then the region of Accept-Language; loaded once for the whole shell by `<MarketHint />` into the market store, so the footer disclaimer and every page agree with the landing page; `src/features/landing/countryHint.ts` keeps the answer for 5 minutes in memory and in `sessionStorage`, nothing longer, and a missing answer is simply no hint, also an API that does not answer within 3 seconds (`COUNTRY_HINT_TIMEOUT_MS`), so a hanging request never holds the wizard's "Continue"), else the generic EU market. The language of the UI or of the browser is NOT a source (an en-US browser in Berlin is an EU reader; the US wording, a US region "in preparation" or mmol/L for an en-GB tag must never reach an EU reader through a language tag, before the hint arrives or when the API is down): a language gives the language of the text and nothing else. The "how an alarm looks" sample shows what the product really sends: the backend writes alarms in Polish and English only, so a page in another language (German) shows the English sample with a note in its own language (`ALARM_LANGUAGES` in `market.ts`; `alarmLanguages.test.ts` keeps the catalogues in step, and the button is "On it" like in the bot and the panel). The picker also sets the order currency by the one rule `currencyForCountry` (PL → PLN, EU → EUR, rest → USD), falling back to EUR where the catalogue has no price in it. Texts a lawyer must approve are listed in `src/features/landing/legalReview.ts` and tagged `data-legal-review` in the DOM (`legalReview.dom.test.tsx` renders the pages of every market and fails when a listed key is not marked, or a mark is not on the list).
Feature cards come from the same catalogue as the account menu and the plans (`src/features/landing/catalog.ts`); "coming soon" is whatever the account menu marks `soon` (today only Integrations), and `catalog.test.ts` ties that flag to the router (a module is "soon" exactly when it has no page of its own).
The price block uses a 5-minute cache (`src/features/pricing/plansCache.ts`, memory + `localStorage`); when the API fails it shows the last known prices (or the bundled snapshot `lastKnownPlans.ts` on a first visit) with a note and a retry, never an error; an API that does not answer within 5 seconds (`PRICE_BLOCK_TIMEOUT_MS`) counts as failed for the block, so it never hangs on "Loading plans…". The order, billing, entitlement and panel screens (`usePlans` → `loadCatalogue`) have no last known prices to fall back to, so they wait longer (`CATALOGUE_TIMEOUT_MS`, 10 s: an API that answers in 5–6 s is slow, not down) and show their error with a retry after that; the request is aborted when the last caller has given up. A cache entry or an API answer of the wrong shape is dropped (`isPlansCatalog`) instead of crashing the page, concurrent askers (the price block, the parts of the page that name the trial length, and `usePlans` of the order, billing and panel screens, which read through the same cache by `loadCatalogue` – one place reads `GET /v1/plans`, with a shape check and the time limit; a failure there is an error, never the last known prices) share one request, and `lastKnownPlans.test.ts` pins the bundled snapshot to the mock catalogue. `VITE_LAUNCHED=true` removes the "test prices" note (unset, `false` or `0` keep it: a forgotten variable can only make the page more cautious) – the front build for the cutover must set it (together with `VITE_SITE_INDEXABLE=true`, see below) unless the owner wants the note to stay until sales start; `backend/deploy/release/07-front.sh` passes the environment on to `vite build`, so the two variables go in front of the command (`backend/deploy/CUTOVER-KROK-PO-KROKU.md`, step B6).
SEO: `src/seo/useSeo.ts` sets title, description, canonical and hreflang per page; `vite build` emits `sitemap.xml` and `robots.txt` (`src/seo/sitemapPlugin.ts`, origin from `VITE_SITE_URL`, default `https://<VITE_DOMAIN>`). The sitemap lists canonical URLs only (the language versions of the landing and migration pages, plus `/status`, `/terms`, `/privacy`, `/contact`; no `lastmod`). A build is NOT indexable by default: its `robots.txt` is `Disallow: /` and the public pages carry `noindex, nofollow`, until `VITE_SITE_INDEXABLE=true` – set it, together with `VITE_LAUNCHED=true`, when building the front for the public domain (the cutover build; see `backend/deploy/CUTOVER-KROK-PO-KROKU.md`). `/migrate` is the "move from Heroku / Railway / Fly.io / Render / 10BE" page (EN/PL/DE).
