import type { GlucoApi } from '@/api/ports';
import { normalizeCountry } from '@/lib/countries';
import { readJson, session, writeJson } from '@/lib/storage';

/**
 * The visitor's country as the API guesses it (`GET /v1/country/hint`: CF-IPCountry, then the region of Accept-Language; the browser cannot
 * read that header itself). The app shell asks once per page load for the market of the footer disclaimer and the landing page and reuses
 * the answer for five minutes, in memory and in sessionStorage (`gh-country-hint`, gone with the tab), so a reload or the next page within
 * that time asks nobody. Nothing is stored on the server and nothing outlives the tab; it is only a suggestion, the visitor's own choice
 * (`gh-country`) always wins. The order wizard pre-fills its country field through the same function (WizardContext), so the shell and the
 * wizard share one request and one answer.
 */
export const COUNTRY_HINT_KEY = 'gh-country-hint';
export const COUNTRY_HINT_TTL_MS = 5 * 60_000;
/**
 * How long anybody waits for the hint. It is only a suggestion, so an API that takes the connection and never answers must not hold anything:
 * the wizard's "Continue" with an empty country waits for the hint (it may be about to fill the field), and with a hanging request that was seen to
 * last 7.5 s. After this there is simply no hint: the market stays what the language says, "Continue" asks for the country, nothing is shown, the
 * request is aborted and, being a failure, the missing answer is not remembered (the next ask goes to the API again).
 */
export const COUNTRY_HINT_TIMEOUT_MS = 3_000;

interface Known {
  /** an ISO 3166-1 alpha-2 code; null = the API had no hint for this visitor (also an answer: it is not asked again for five minutes) */
  country: string | null;
  at: number;
}

let memory: Known | null = null;
/** the request in flight, shared by everybody who asks while it runs; tied to the api object, so another api (another test, another session) never reuses it */
let inflight: { api: unknown; request: Promise<string | null> } | null = null;

function fresh(k: Known | null, now: number): k is Known {
  return k !== null && now >= k.at && now - k.at < COUNTRY_HINT_TTL_MS;
}

/**
 * The hint known without a request: a country, null = "the API has no hint for this visitor", undefined = nothing known (or older than
 * five minutes). An entry of another shape in sessionStorage is nothing, never an error.
 */
export function knownCountryHint(now: number = Date.now()): string | null | undefined {
  if (fresh(memory, now)) return memory.country;
  const stored = readJson<Partial<Known>>(session(), COUNTRY_HINT_KEY);
  if (stored && typeof stored.at === 'number' && (stored.country === null || typeof stored.country === 'string')) {
    const known: Known = { country: stored.country === null ? null : normalizeCountry(stored.country), at: stored.at };
    if (fresh(known, now)) {
      memory = known;
      return known.country;
    }
  }
  return undefined;
}

function remember(country: string | null, now: number): void {
  memory = { country, at: now };
  writeJson(session(), COUNTRY_HINT_KEY, memory);
}

/**
 * What an answer says. The country is checked by the backend's own rule (`@/lib/countries`: two ASCII letters, `UK` read as `GB`, a code that is
 * a country), so a proxy or an older backend cannot put anything else into the market. Anything that is not `{ country: string | null }` is no
 * answer (null) and is not remembered.
 */
function countryOf(answer: unknown): { country: string | null } | null {
  if (typeof answer !== 'object' || answer === null || !('country' in answer)) return null;
  const { country } = answer;
  if (country === null) return { country: null };
  return typeof country === 'string' ? { country: normalizeCountry(country) } : null;
}

/**
 * The country hint for the shell: from the five-minute memory when it is fresh, else from the API (one request for everybody who asks while it
 * runs). Never rejects: no answer (network, 429, a body of the wrong shape, nothing within COUNTRY_HINT_TIMEOUT_MS) is no hint (null) and is not
 * remembered, so the market falls back to the language, as before, and the UI says nothing.
 */
export function loadCountryHint(api: Pick<GlucoApi, 'getCountryHint'>, now: () => number = Date.now): Promise<string | null> {
  const known = knownCountryHint(now());
  if (known !== undefined) return Promise.resolve(known);
  if (inflight && inflight.api === api) return inflight.request;
  const ctl = new AbortController();
  const request: Promise<string | null> = new Promise<unknown>((resolve) => {
    // no answer in time is no answer (undefined: `countryOf` takes it for none), and the connection is freed
    const timer = setTimeout(() => {
      resolve(undefined);
      ctl.abort();
    }, COUNTRY_HINT_TIMEOUT_MS);
    let call: Promise<unknown>;
    try {
      call = api.getCountryHint({ signal: ctl.signal });
    } catch {
      clearTimeout(timer);
      resolve(undefined);
      return;
    }
    call.then(
      (answer) => {
        clearTimeout(timer);
        resolve(answer);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  }).then((answer) => {
    const parsed = countryOf(answer);
    if (!parsed) return null;
    remember(parsed.country, now());
    return parsed.country;
  });
  const done = () => {
    if (inflight?.request === request) inflight = null;
  };
  request.then(done, done);
  inflight = { api, request };
  return request;
}

/** tests start from nothing */
export function clearCountryHint(): void {
  memory = null;
  inflight = null;
  try {
    session()?.removeItem(COUNTRY_HINT_KEY);
  } catch {
    /* ignore */
  }
}
