import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { Db } from '@/api/mock/db';
import type { MockApi } from '@/api/mock/mockApi';
import type { PlanDto } from '@/api/types';
import i18n from '@/i18n';
import { PRICE_BLOCK_TIMEOUT_MS, clearCachedPlans } from '@/features/pricing/plansCache';
import { makeApi as makeMockApi, renderApp as renderMockApp, setupI18n } from '@/test/render';
import { COUNTRY_HINT_KEY } from './countryHint';
import { resetMarketStore } from './marketStore';

/**
 * The mock visitor is in Poland unless told otherwise (`flags.countryHint`, RL2). These tests pick the market themselves (the browser
 * language, `?country=`, an address, `hint()`), so by default the API here cannot place the visitor.
 */
const makeApi = (prepare?: (db: Db) => void) =>
  makeMockApi((db) => {
    db.flags.countryHint = null;
    prepare?.(db);
  });
const renderApp = (route: string, api: MockApi = makeApi(), ...rest: [keepStorage?: boolean, mode?: 'mock' | 'http']) => renderMockApp(route, api, ...rest);

/** the browser's language list (jsdom reports en-US, which is a real market: Dexcom first, DMMP) */
function browser(...languages: string[]) {
  Object.defineProperty(window.navigator, 'languages', { value: languages, configurable: true });
  Object.defineProperty(window.navigator, 'language', { value: languages[0], configurable: true });
}
/** GET /v1/country/hint answers with this country (what CF-IPCountry gives the backend); returns the spy, to count the requests */
function hint(api: MockApi, country: string | null) {
  return vi.spyOn(api, 'getCountryHint').mockResolvedValue({ country, source: country ? 'ip' : null });
}
const disclaimers = () => screen.getAllByTestId('disclaimer').map((d) => d.getAttribute('data-disclaimer'));
/** which kinds of disclaimer the page shows now, once each */
const disclaimerKinds = () => [...new Set(disclaimers())];
/** GET /v1/country/hint that answers when the test says so: the window in which the page has no hint yet */
function lateHint(api: MockApi) {
  let resolve!: (answer: { country: string | null; source: 'ip' | null }) => void;
  const asked = vi.spyOn(api, 'getCountryHint').mockImplementation(() => new Promise((r) => (resolve = r)));
  return { asked, answer: (country: string | null) => resolve({ country, source: country ? 'ip' : null }) };
}
/** every market and disclaimer kind the page shows at ANY moment (the DOM is read after every change): a flicker leaves two entries */
function watchMarkets() {
  const markets: string[] = [];
  const kinds: string[] = [];
  const note = () => {
    for (const el of document.querySelectorAll('[data-market]')) {
      const v = el.getAttribute('data-market');
      if (v && !markets.includes(v)) markets.push(v);
    }
    for (const el of document.querySelectorAll('[data-disclaimer]')) {
      const v = el.getAttribute('data-disclaimer');
      if (v && !kinds.includes(v)) kinds.push(v);
    }
  };
  const observer = new MutationObserver(note);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  return {
    seen: () => {
      note();
      return { markets, kinds };
    },
    stop: () => observer.disconnect(),
  };
}

beforeEach(async () => {
  window.localStorage.clear();
  clearCachedPlans();
  resetMarketStore();
  window.history.replaceState(null, '', '/');
  // tests pin the browser to a plain "en" and pick markets explicitly
  browser('en');
  await setupI18n('en');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(() => i18n.changeLanguage('en'));
});

describe('landing page per market (P1)', () => {
  it('"coming soon" is only what the account menu marks soon (Integrations): ICE card, medication, modes and the old promises are feature cards', async () => {
    renderApp('/');
    const soon = await screen.findByTestId('coming-soon');
    const soonNames = within(soon).getAllByRole('heading', { level: 4 }).map((h) => h.textContent);
    expect(soonNames).toEqual(['Integrations']);
    expect(within(soon).queryByTestId('plan-badge')).toBeNull(); // a "soon" module is in no plan as a working screen: no badge
    for (const k of ['alerts', 'shifts', 'share', 'school', 'reports', 'today', 'ice', 'meds', 'modes']) {
      expect(screen.getByTestId(`module-${k}`)).toBeInTheDocument();
      expect(within(soon).queryByTestId(`soon-${k}`)).toBeNull();
    }
    expect(screen.queryByText(/AGP report as PDF/)).toBeNull();
    // the plan badge comes from the catalogue: Reports is on the higher plan, Today and the ICE card on the lower one
    await waitFor(() => expect(within(screen.getByTestId('module-reports')).getByTestId('plan-badge')).toHaveTextContent('in Plus'));
    expect(within(screen.getByTestId('module-today')).getByTestId('plan-badge')).toHaveTextContent('in Standard');
    expect(within(screen.getByTestId('module-ice')).getByTestId('plan-badge')).toHaveTextContent('in Standard');
    expect(within(screen.getByTestId('module-aaps')).getByText('EU region only')).toBeInTheDocument();
  });

  it('English UI without a country hint is the generic EU market: mg/dL, Libre first, e-mail alarm example, EU disclaimer, VAT line', async () => {
    renderApp('/');
    expect(await screen.findByTestId('hero-value')).toHaveTextContent('142');
    expect(screen.getByTestId('works-with').firstElementChild).toHaveTextContent(/Libre/);
    // only channels the product has: the e-mail alarm, no SMS, no push, no "reply 1/2", no on-call escalation in the example
    const alarm = screen.getByTestId('alarm-example');
    expect(alarm).toHaveAttribute('data-channel', 'email');
    expect(within(alarm).getByTestId('alarm-email-note')).toHaveTextContent('keep your CGM app alarms on');
    expect(alarm.textContent).not.toMatch(/SMS|push|Reply 1|on it|language and unit/i);
    expect(screen.getByTestId('alarm-message')).toHaveTextContent('Zoe: low glucose, 64 mg/dL and falling.');
    expect(screen.getAllByTestId('disclaimer')[0]).toHaveAttribute('data-disclaimer', 'eu');
    expect(screen.getByTestId('pricing-foot')).toHaveTextContent('Prices include VAT');
    expect(screen.getByTestId('pricing-test-prices')).toBeInTheDocument(); // LAUNCHED is off in tests
    expect(screen.getByTestId('demo-host')).toHaveTextContent('zoe.ns.example.test');
  });

  it('?country=GB: mmol/L in every example, IHP school section, UK VAT line, mmol thresholds on the school card', async () => {
    window.history.replaceState(null, '', '/?country=GB');
    renderApp('/');
    expect(await screen.findByTestId('hero-value')).toHaveTextContent('7.9');
    expect(screen.getByTestId('hero-alarm')).toHaveTextContent('3.6 mmol/L');
    expect(screen.getByTestId('alarm-message')).toHaveTextContent('3.6 mmol/L');
    expect(screen.getByTestId('school-section')).toHaveAttribute('data-doc', 'uk');
    expect(screen.getByRole('heading', { name: /Individual Healthcare Plan/ })).toBeInTheDocument();
    expect(screen.getByTestId('pricing-foot')).toHaveTextContent('Prices include VAT where applicable.');
    expect(screen.getByTestId('trust')).toHaveAttribute('data-region', 'eu-central');
  });

  it('?country=US: Dexcom G7 first, DMMP / 504 section, net prices, wellness disclaimer without prevent/treat/detect, US region note', async () => {
    window.history.replaceState(null, '', '/?country=US');
    renderApp('/');
    expect((await screen.findByTestId('works-with')).firstElementChild).toHaveTextContent(/Dexcom G7/);
    expect(screen.getByTestId('school-section')).toHaveAttribute('data-doc', 'us');
    expect(screen.getByRole('heading', { name: /DMMP and the 504 plan/ })).toBeInTheDocument();
    expect(screen.getByTestId('pricing-foot')).toHaveTextContent('exclude any applicable sales tax');
    const disc = screen.getAllByTestId('disclaimer')[0]!;
    expect(disc).toHaveAttribute('data-disclaimer', 'us');
    expect(disc).toHaveTextContent('general wellness');
    expect(disc.textContent).not.toMatch(/\b(prevent|treat|detect)/i);
    expect(screen.getByTestId('trust')).toHaveAttribute('data-region', 'us-east');
    expect(screen.getByTestId('hero-region')).toHaveTextContent('US region in preparation');
    // the approved regions model: the region is not open, the way in is the waiting list – no consent flow is promised
    expect(screen.getByTestId('trust')).toHaveTextContent('Join the waiting list');
    expect(screen.getByTestId('trust').textContent).not.toMatch(/consent|nothing moves/i);
    expect(screen.getByTestId('trust-waitlist')).toHaveAttribute('href', '/waitlist');
    // the school link has no PIN (a PIN exists only in Sharing)
    expect(screen.getByTestId('school-section').textContent).not.toMatch(/PIN/);
  });

  it('Polish page (/pl) → Polish market: Telegram example, school pack, PLN; the country picker switches market and currency', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/pl');
    expect(await screen.findByTestId('alarm-example')).toHaveAttribute('data-channel', 'telegram');
    // the Telegram example shows what the bot really does: "I'm on it" and the default 15-minute snooze, on-call escalation
    expect(within(screen.getByTestId('alarm-example')).getByText('Drzemka 15 min')).toBeInTheDocument();
    expect(screen.getByTestId('school-section')).toHaveAttribute('data-doc', 'pl');
    expect(screen.getByTestId('alarm-message')).toHaveTextContent('Zosia: niski cukier, 64 mg/dL, spada.');
    const select = screen.getByTestId('pricing-country') as HTMLSelectElement;
    expect(select.value).toBe('PL');
    await user.selectOptions(select, 'CZ');
    expect(window.localStorage.getItem('gh-country')).toBe('CZ');
    await waitFor(() => expect(screen.getByTestId('hero-value')).toHaveTextContent('7,9'));
    expect(screen.getByTestId('alarm-example')).toHaveAttribute('data-channel', 'telegram');
    expect(screen.getByTestId('school-section')).toHaveAttribute('data-doc', 'generic');
    // the currency switcher follows the picked market (EUR for Czechia)
    await waitFor(() => expect(screen.getByRole('group', { name: 'Waluta' }).querySelector('[aria-pressed="true"]')).toHaveTextContent('EUR'));
  });

  it('price API down: the price block still renders prices (last known), says so, and offers a retry that recovers', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const real = api.getPlans.bind(api);
    let down = true;
    vi.spyOn(api, 'getPlans').mockImplementation(async (o) => {
      if (down) throw new ApiError(makeProblem('rate_limited', 429, 'Too many requests'));
      return real(o);
    });
    renderApp('/', api);
    expect(await screen.findByTestId('pricing-stale')).toHaveTextContent('last known prices');
    expect(screen.getByTestId('plan-card-standard')).toBeInTheDocument();
    expect(screen.queryByText('rate_limited')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    down = false;
    await user.click(screen.getByTestId('pricing-retry'));
    await waitFor(() => expect(screen.queryByTestId('pricing-stale')).toBeNull());
    expect(screen.getByTestId('plan-card-plus')).toBeInTheDocument();
  });

  it('a price cache of another shape (an older release) never takes the page down: prices come from the API, or the last known ones when it is down', async () => {
    const poisoned = JSON.stringify({ at: Date.now(), data: { suggestedCurrency: 'EUR', items: [{ id: 'standard', name: 'Standard', tier: 'standard' }] } });
    window.localStorage.setItem('gh-plans-cache', poisoned);
    renderApp('/');
    expect(await screen.findByTestId('plan-card-standard')).toHaveTextContent('€3.49');
    expect(screen.queryByText('Something went wrong')).toBeNull();
    cleanup();
    clearCachedPlans();
    window.localStorage.setItem('gh-plans-cache', poisoned);
    const api = makeApi();
    vi.spyOn(api, 'getPlans').mockRejectedValue(new ApiError(makeProblem('rate_limited', 429, 'Too many requests')));
    renderApp('/', api);
    expect(await screen.findByTestId('pricing-stale')).toBeInTheDocument();
    expect(screen.getByTestId('plan-card-standard')).toHaveTextContent('€3.49');
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('a second visit within 5 minutes renders prices from the cache without calling the API again', async () => {
    const api = makeApi();
    const spy = vi.spyOn(api, 'getPlans');
    const first = renderApp('/', api);
    await screen.findByTestId('plan-card-standard');
    expect(spy).toHaveBeenCalledTimes(1);
    first.unmount();
    renderApp('/', api);
    await screen.findByTestId('plan-card-standard');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('storage that throws on read never takes a page down: the market store sits in the footer of every page', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    renderApp('/', makeApi());
    expect(await screen.findByTestId('hero-value')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    cleanup();
    renderApp('/terms', makeApi());
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(/terms/i);
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('the length of the trial is data, not text: the description of the page and the migration page name what the catalogue says', async () => {
    const api = makeApi();
    const real = api.getPlans.bind(api);
    vi.spyOn(api, 'getPlans').mockImplementation(async (o) => {
      const catalog = await real(o);
      return { ...catalog, items: catalog.items.map((p) => (p.tier === 'trial' ? { ...p, trialDays: 30 } : p)) };
    });
    renderApp('/', api);
    await screen.findByTestId('plan-card-standard');
    await waitFor(() => expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute('content', expect.stringContaining('30 days free')));
    cleanup();
    renderApp('/migrate', api);
    expect(await screen.findAllByText(/Free for 30 days/)).toHaveLength(2); // under the first button and in the closing band
    expect(screen.getByTestId('migrate-page').textContent).toMatch(/30 days free, no card/);
    expect(screen.getByTestId('migrate-page').textContent).not.toMatch(/14 days/);
  });

  it('labelled blocks have a role (an aria-label / aria-labelledby on a plain div is not announced): the persona chips and the two columns of the migration page are groups', async () => {
    renderApp('/');
    await screen.findByTestId('personas');
    expect(screen.getAllByRole('group', { name: 'Modules for this' })).toHaveLength(3);
    cleanup();
    renderApp('/migrate');
    await screen.findByTestId('migrate-page');
    expect(screen.getByRole('group', { name: 'What carries over' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'What does not carry over' })).toBeInTheDocument();
  });

  it('head: localized title, description, canonical and hreflang en/pl/de/x-default (= the English version, a canonical URL); cleaned up when leaving the page', async () => {
    const r = renderApp('/');
    await screen.findByTestId('hero-value');
    await waitFor(() => expect(document.title).toBe('GlucareHub – managed Nightscout hosting for families'));
    const hreflangs = [...document.head.querySelectorAll('link[rel="alternate"][hreflang]')].map((l) => [l.getAttribute('hreflang'), l.getAttribute('href')]);
    expect(hreflangs).toEqual([
      ['en', 'http://localhost:4173/en'],
      ['pl', 'http://localhost:4173/pl'],
      ['de', 'http://localhost:4173/de'],
      ['x-default', 'http://localhost:4173/en'],
    ]);
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'http://localhost:4173/en');
    expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute('content', expect.stringContaining('Your own Nightscout in minutes'));
    // the test build is not indexable (no VITE_SITE_INDEXABLE): the page says so as well as robots.txt
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
    await act(() => r.router.navigate('/status'));
    await waitFor(() => expect(document.head.querySelectorAll('link[rel="alternate"][hreflang]')).toHaveLength(0));
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });

  it('og:locale is the default locale tag of the page\'s language with an underscore (en_GB, pl_PL, de_DE), read from the language registry', async () => {
    for (const [route, expected] of [['/en', 'en_GB'], ['/pl', 'pl_PL'], ['/de', 'de_DE']] as const) {
      cleanup();
      renderApp(route);
      await screen.findByTestId('hero-value');
      await waitFor(() => expect(document.head.querySelector('meta[property="og:locale"]')).toHaveAttribute('content', expected));
    }
  });

  it('internal links of a language page keep the prefix (the Polish page links to /pl/migrate, its footer and logo too); plain pages stay plain', async () => {
    const r = renderApp('/pl');
    await screen.findByTestId('migrate-teaser');
    expect(within(screen.getByTestId('migrate-teaser')).getByRole('link')).toHaveAttribute('href', '/pl/migrate');
    expect(screen.getByTestId('footer-migrate')).toHaveAttribute('href', '/pl/migrate');
    expect(within(screen.getByTestId('site-header')).getAllByRole('link')[0]).toHaveAttribute('href', '/pl');
    await act(() => r.router.navigate('/status'));
    await waitFor(() => expect(screen.getByTestId('footer-migrate')).toHaveAttribute('href', '/migrate'));
    expect(within(screen.getByTestId('site-header')).getAllByRole('link')[0]).toHaveAttribute('href', '/');
  });

  it('/de renders the German landing page with a German canonical; the language menu moves the address with the language', async () => {
    const user = userEvent.setup();
    const r = renderApp('/de');
    await waitFor(() => expect(document.documentElement.lang).toBe('de'));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Der Zucker Ihrer Liebsten auf Ihrem Handy.');
    await waitFor(() => expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'http://localhost:4173/de'));
    expect(document.title).toBe('GlucareHub – verwaltetes Nightscout-Hosting für Familien');
    await user.click(screen.getByTestId('lang-switch'));
    await user.click(await screen.findByTestId('lang-option-pl'));
    await waitFor(() => expect(r.router.state.location.pathname).toBe('/pl'));
    await waitFor(() => expect(document.documentElement.lang).toBe('pl'));
  });

  it('/xx is not a language: 404', async () => {
    renderApp('/xx');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(/not found|404/i);
  });
});

describe('migration page (P1 §4)', () => {
  it('/migrate names the five sources, four steps, what carries over and what does not, in EN', async () => {
    renderApp('/migrate');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Move your Nightscout from Heroku, Railway, Fly.io, Render or 10BE');
    expect(within(screen.getByTestId('migrate-steps')).getAllByRole('listitem')).toHaveLength(4);
    expect(within(screen.getByTestId('migrate-keep')).getAllByRole('listitem')).toHaveLength(6);
    expect(within(screen.getByTestId('migrate-lose')).getAllByRole('listitem')).toHaveLength(3);
    // honest about today (owner's decision): no self-service import button, no support form that does not exist, no promise of a duration;
    // the import is done by our team by hand, the way in is an e-mail to support, and no connection string or password is asked for – the page
    // names a connection string once, in the warning against sending one
    expect(screen.getByText(/there is no self-service button yet/)).toBeInTheDocument();
    const page = screen.getByTestId('migrate-page');
    expect(page.textContent).not.toMatch(/support form|under an hour|in minutes/i);
    expect(page.textContent).toMatch(/Our team does the import by hand/);
    expect(page.textContent?.match(/connection string/gi)).toHaveLength(1);
    expect(page.textContent).toMatch(/never send passwords or a connection string by e-mail/);
    expect(within(screen.getByTestId('migrate-steps')).getByRole('link', { name: /@/ })).toHaveAttribute('href', expect.stringMatching(/^mailto:/));
    await waitFor(() => expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'http://localhost:4173/en/migrate'));
    expect(document.head.querySelector('link[rel="alternate"][hreflang="pl"]')).toHaveAttribute('href', 'http://localhost:4173/pl/migrate');
  });

  it('/pl/migrate is the Polish version and the landing links to the page', async () => {
    renderApp('/pl/migrate');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Przenieś swój Nightscout z Heroku, Railway, Fly.io, Render lub 10BE');
    await waitFor(() => expect(document.title).toBe('Przenieś Nightscout z Heroku, Railway, Fly.io, Render lub 10BE – GlucareHub'));
  });
});

describe('one market for the whole shell: the landing page, the migration page and the footer agree for the same visitor', () => {
  it('EU visitor with an en-US browser (API hint DE): the EU disclaimer, once, in the footer, never the US wording', async () => {
    browser('en-US', 'en');
    const api = makeApi();
    hint(api, 'DE');
    renderApp('/', api);
    await waitFor(() => expect(document.querySelector('section[data-market="DE"]')).not.toBeNull());
    expect(disclaimers()).toEqual(['eu']); // the footer's: the only one on a page
  });

  it('the same visitor on the migration page and on a page without the landing (terms): the EU disclaimer once the hint is known', async () => {
    browser('en-US', 'en');
    const api = makeApi();
    hint(api, 'DE');
    renderApp('/migrate', api);
    await screen.findByTestId('migrate-page');
    await waitFor(() => expect(disclaimers()).toEqual(['eu']));
    cleanup();
    renderApp('/terms', api);
    await waitFor(() => expect(disclaimers()).toEqual(['eu']));
  });

  it('US visitor (API hint US): the US wording in the footer, and the page agrees with it', async () => {
    browser('en-US', 'en');
    const api = makeApi();
    hint(api, 'US');
    renderApp('/', api);
    await waitFor(() => expect(document.querySelector('section[data-market="US"]')).not.toBeNull());
    expect(disclaimers()).toEqual(['us']);
  });

  it('the regional disclaimer is shown once on a page, in the footer: the landing and the migration page do not repeat it in their bodies', async () => {
    renderApp('/');
    await screen.findByTestId('hero-value');
    expect(screen.getAllByTestId('disclaimer')).toHaveLength(1);
    expect(within(screen.getByRole('contentinfo')).getByTestId('disclaimer')).toBeInTheDocument();
    cleanup();
    renderApp('/migrate');
    await screen.findByTestId('migrate-page');
    expect(screen.getAllByTestId('disclaimer')).toHaveLength(1);
    expect(within(screen.getByRole('contentinfo')).getByTestId('disclaimer')).toBeInTheDocument();
  });

  it('the shell asks the API for the country once and keeps the answer for five minutes: the next page does not ask again', async () => {
    browser('en-US', 'en');
    const api = makeApi();
    const asked = hint(api, 'DE');
    renderApp('/migrate', api);
    await waitFor(() => expect(disclaimers()).toEqual(['eu']));
    cleanup();
    renderApp('/terms', api, true); // the next page of the same tab: its sessionStorage stays
    await waitFor(() => expect(disclaimers()).toEqual(['eu']));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.sessionStorage.getItem(COUNTRY_HINT_KEY) ?? 'null')).toMatchObject({ country: 'DE' });
  });

  it('the order wizard and the app shell share the one country-hint request: /order/1 asks once, and a page opened within five minutes asks nobody', async () => {
    const api = makeApi();
    const asked = hint(api, 'DE');
    renderApp('/order/1', api);
    const select = (await screen.findByLabelText('Country')) as HTMLSelectElement;
    await waitFor(() => expect(select).toHaveValue('DE')); // the wizard pre-fills its field from the hint
    expect(asked).toHaveBeenCalledTimes(1); // and the shell made no request of its own
    cleanup();
    renderApp('/', api);
    await waitFor(() => expect(document.querySelector('section[data-market="DE"]')).not.toBeNull()); // the shell's market from the same answer
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('a country hint that cannot be had changes nothing and shows nothing: the page stays the generic EU market, with no error', async () => {
    browser('en-GB', 'en');
    const api = makeApi();
    const asked = vi.spyOn(api, 'getCountryHint').mockRejectedValue(new ApiError(makeProblem('rate_limited', 429, 'Too many requests')));
    renderApp('/', api);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(await screen.findByTestId('hero-value')).toHaveTextContent('142'); // an en-GB browser is no market: mg/dL, not mmol/L
    expect(disclaimerKinds()).toEqual(['eu']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(window.sessionStorage.getItem(COUNTRY_HINT_KEY)).toBeNull(); // no answer is not remembered
  });

  it('a language address with one region fixes the market: /pl is Poland, /de is Germany, whatever the IP says (a crawler from the US sees the same page)', async () => {
    browser('en-US', 'en');
    const api = makeApi();
    hint(api, 'US');
    renderApp('/pl', api);
    await screen.findByTestId('plan-card-standard'); // the hint has arrived by now
    expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'PL');
    expect(screen.getByTestId('school-section')).toHaveAttribute('data-doc', 'pl');
    expect(screen.getByTestId('works-with').firstElementChild).toHaveTextContent(/Libre/);
    expect(screen.getByTestId('alarm-example')).toHaveAttribute('data-channel', 'telegram');
    expect(disclaimers()).toEqual(['eu']);
    cleanup();
    renderApp('/de', api);
    await screen.findByTestId('plan-card-standard');
    expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'DE');
    expect(disclaimers()).toEqual(['eu']);
  });

  it('/en has three regions, so it says nothing about the market: the API hint decides there; an explicit choice beats any address', async () => {
    browser('en-GB', 'en');
    const api = makeApi();
    hint(api, 'US');
    renderApp('/en', api);
    await waitFor(() => expect(document.querySelector('section[data-market="US"]')).not.toBeNull());
    cleanup();
    resetMarketStore(); // a fresh page load with ?country= in the URL
    window.history.replaceState(null, '', '/pl?country=CZ');
    renderApp('/pl', api);
    await screen.findByTestId('plan-card-standard');
    expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'CZ');
  });

  it('the "Prices for" picker uses the one currency rule and falls back to EUR where the catalogue has no price in the currency (USD today)', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const select = await screen.findByTestId('pricing-country');
    await screen.findByTestId('plan-card-standard');
    const pressed = () => screen.getByRole('group', { name: 'Currency' }).querySelector('[aria-pressed="true"]')?.textContent;
    await user.selectOptions(select, 'US'); // USD by the rule, no USD prices in the mock catalogue → EUR, and the prices stay visible
    await waitFor(() => expect(pressed()).toBe('EUR'));
    expect(screen.getByTestId('plan-card-standard')).toHaveTextContent('€3.49');
    await user.selectOptions(select, 'PL');
    await waitFor(() => expect(pressed()).toBe('PLN'));
  });

  it('…and it picks USD for the UK and the US when the catalogue has USD prices', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const real = api.getPlans.bind(api);
    vi.spyOn(api, 'getPlans').mockImplementation(async (o) => {
      const catalog = await real(o);
      return { ...catalog, items: catalog.items.map((p) => (p.tier === 'standard' ? { ...p, prices: { month: { ...p.prices.month, USD: { priceMinor: 399, purchasable: true } }, year: { ...p.prices.year, USD: { priceMinor: 3990, purchasable: true } } } } : p)) };
    });
    renderApp('/', api);
    const select = await screen.findByTestId('pricing-country');
    await screen.findByTestId('plan-card-standard');
    const pressed = () => screen.getByRole('group', { name: 'Currency' }).querySelector('[aria-pressed="true"]')?.textContent;
    await user.selectOptions(select, 'GB');
    await waitFor(() => expect(pressed()).toBe('USD'));
    await user.selectOptions(select, 'US');
    await waitFor(() => expect(pressed()).toBe('USD'));
  });
});

describe('the price block is in the currency of the market the page shows, not of the IP (the order wizard keeps the API hint)', () => {
  /** the visitor's IP is in `country`: GET /v1/country/hint and the `suggestedCurrency` of GET /v1/plans say so, as CF-IPCountry makes the backend say */
  const fromIp = (country: string) => makeApi((db) => { db.flags.countryHint = country; });
  const pressed = (name: string) => screen.getByRole('group', { name }).querySelector('[aria-pressed="true"]')?.textContent;

  it('/pl read from a German IP: PLN before the picker or the switcher is touched, like the Polish VAT line; a currency the visitor picks stays', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = fromIp('DE');
    expect((await api.getPlans()).suggestedCurrency).toBe('EUR'); // what the API suggests for this visitor
    renderApp('/pl', api);
    await screen.findByTestId('plan-card-standard');
    await waitFor(() => expect(pressed('Waluta')).toBe('PLN'));
    expect(screen.getByTestId('plan-card-standard')).toHaveTextContent('14,99');
    expect(screen.getByTestId('currency-hint')).toHaveTextContent('PLN');
    expect(screen.getByTestId('pricing-country')).toHaveAttribute('data-chosen', 'false');
    await user.click(within(screen.getByRole('group', { name: 'Waluta' })).getByRole('button', { name: 'EUR' }));
    await waitFor(() => expect(pressed('Waluta')).toBe('EUR'));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(pressed('Waluta')).toBe('EUR');
  });

  it('/en?country=GB read from a Polish IP: the market of the UK, whose currency (USD) the catalogue has no price in, so EUR, not the PLN of the IP', async () => {
    const api = fromIp('PL');
    expect((await api.getPlans()).suggestedCurrency).toBe('PLN');
    window.history.replaceState(null, '', '/en?country=GB');
    renderApp('/en', api);
    await screen.findByTestId('plan-card-standard');
    expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'GB');
    await waitFor(() => expect(pressed('Currency')).toBe('EUR'));
    expect(screen.getByTestId('plan-card-standard')).toHaveTextContent('€3.49');
  });

  it('the picker names a country the list does not have as "Other EU country" when it is a member of the EU (EUR) and "Other" when it is not', async () => {
    // ME, XK, AD, MC, SM and VA pay in euro but are not in the EU: "Other", still EUR
    for (const [country, option, currency] of [['IT', 'EU', 'EUR'], ['NO', 'OTHER', 'EUR'], ['CH', 'OTHER', 'EUR'], ['ME', 'OTHER', 'EUR'], ['XK', 'OTHER', 'EUR']] as const) {
      cleanup();
      resetMarketStore();
      clearCachedPlans();
      renderApp('/', fromIp(country));
      await waitFor(() => expect(document.querySelector('section[data-market]'), country).toHaveAttribute('data-market', country));
      expect((screen.getByTestId('pricing-country') as HTMLSelectElement).value, country).toBe(option);
      await screen.findByTestId('plan-card-standard');
      await waitFor(() => expect(pressed('Currency'), country).toBe(currency));
    }
  });

  it('the picker names the countries in the language of the page (the browser\'s names, as in the order form) and the two catch-alls in our words', async () => {
    const names = {
      pl: ['Polska', 'Czechy', 'Słowacja', 'Ukraina', 'Niemcy', 'Wielka Brytania', 'Francja', 'Hiszpania', 'Holandia', 'Stany Zjednoczone', 'Kanada', 'Inny kraj UE', 'Inny'],
      en: ['Poland', 'Czechia', 'Slovakia', 'Ukraine', 'Germany', 'United Kingdom', 'France', 'Spain', 'Netherlands', 'United States', 'Canada', 'Other EU country', 'Other'],
      de: ['Polen', 'Tschechien', 'Slowakei', 'Ukraine', 'Deutschland', 'Vereinigtes Königreich', 'Frankreich', 'Spanien', 'Niederlande', 'Vereinigte Staaten', 'Kanada', 'Anderes EU-Land', 'Anderes'],
    } as const;
    for (const lang of ['pl', 'en', 'de'] as const) {
      cleanup();
      resetMarketStore();
      clearCachedPlans();
      await act(() => i18n.changeLanguage(lang));
      renderApp(`/${lang}`);
      const select = (await screen.findByTestId('pricing-country')) as HTMLSelectElement;
      expect([...select.options].map((o) => o.value), lang).toEqual(['PL', 'CZ', 'SK', 'UA', 'DE', 'GB', 'FR', 'ES', 'NL', 'US', 'CA', 'EU', 'OTHER']);
      expect([...select.options].map((o) => o.textContent), lang).toEqual(names[lang]);
    }
  });

  it('a card of the price block opens the wizard in the currency the card showed: /pl from a German IP stays PLN, /en?country=GB from a Polish IP stays EUR', async () => {
    const order = async (route: string, group: string) => {
      const card = await screen.findByTestId('plan-card-standard');
      await waitFor(() => expect(pressed(group), route).toBe(route === '/pl' ? 'PLN' : 'EUR'));
      const user = userEvent.setup();
      await user.click(within(card).getAllByRole('link').find((a) => a.getAttribute('href') === '/order/1')!);
      await screen.findByTestId('step-heading');
      await act(() => new Promise((r) => setTimeout(r, 20))); // the wizard's own currency effect has had its turn
      return pressed(group);
    };
    await setupI18n('pl');
    renderApp('/pl', fromIp('DE'));
    expect(await order('/pl', 'Waluta')).toBe('PLN');
    cleanup();
    resetMarketStore();
    clearCachedPlans();
    await act(() => i18n.changeLanguage('en'));
    window.history.replaceState(null, '', '/en?country=GB');
    renderApp('/en', fromIp('PL'));
    expect(await order('/en?country=GB', 'Currency')).toBe('EUR');
  });

  it('the order wizard still takes the currency the API suggests from the IP', async () => {
    renderApp('/order/1', fromIp('PL'));
    await screen.findByTestId('step-heading');
    await waitFor(() => expect(pressed('Currency')).toBe('PLN'));
  });
});

describe('the language of the UI and of the browser never picks the market: an EU reader with an en-US, en-CA or en-GB browser is an EU reader', () => {
  it.each(['en-US', 'en-CA', 'en-GB'])('%s browser, no hint yet and then none: the generic EU market on / and /en from the first render to the last – never the US or UK variant, no change of layout or unit', async (tag) => {
    for (const route of ['/', '/en']) {
      cleanup();
      resetMarketStore();
      browser(tag, 'en');
      const api = makeApi();
      const hint = lateHint(api);
      const watch = watchMarkets();
      renderApp(route, api);
      expect(await screen.findByTestId('hero-value')).toHaveTextContent('142'); // mg/dL, also for en-GB
      expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'EU');
      expect(disclaimerKinds()).toEqual(['eu']);
      expect(screen.getByTestId('works-with').firstElementChild).toHaveTextContent(/Libre/);
      expect(screen.getByTestId('alarm-example')).toHaveAttribute('data-channel', 'email');
      await waitFor(() => expect(hint.asked).toHaveBeenCalled());
      hint.answer(null); // the API has no hint for this visitor
      await screen.findByTestId('plan-card-standard');
      await act(async () => {});
      expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'EU');
      expect(watch.seen(), route).toEqual({ markets: ['EU'], kinds: ['eu'] });
      watch.stop();
    }
  });

  it('an API that is down leaves the generic EU market for the whole visit, the footer of /terms and /privacy included', async () => {
    browser('en-US', 'en');
    const api = makeApi();
    vi.spyOn(api, 'getCountryHint').mockRejectedValue(new ApiError(makeProblem('rate_limited', 429, 'Too many requests')));
    const watch = watchMarkets();
    renderApp('/', api);
    expect(await screen.findByTestId('hero-value')).toHaveTextContent('142');
    cleanup();
    for (const path of ['/terms', '/privacy']) {
      renderApp(path, api);
      await screen.findByRole('heading', { level: 1 });
      expect(disclaimerKinds(), path).toEqual(['eu']);
      cleanup();
    }
    expect(watch.seen()).toEqual({ markets: ['EU'], kinds: ['eu'] });
    watch.stop();
  });

  it('the market changes only when the API places the visitor: a hint for the US turns the EU page into the US one (and a hint for Germany keeps it EU wording)', async () => {
    browser('en-GB', 'en');
    const api = makeApi();
    const hint = lateHint(api);
    const watch = watchMarkets();
    renderApp('/en', api);
    expect(await screen.findByTestId('hero-value')).toHaveTextContent('142');
    await waitFor(() => expect(hint.asked).toHaveBeenCalled());
    hint.answer('US');
    await waitFor(() => expect(document.querySelector('section[data-market="US"]')).not.toBeNull());
    expect(disclaimerKinds()).toEqual(['us']);
    expect(watch.seen()).toEqual({ markets: ['EU', 'US'], kinds: ['eu', 'us'] });
    watch.stop();
    cleanup();
    resetMarketStore();
    const german = makeApi();
    const late = lateHint(german);
    renderApp('/en', german);
    await screen.findByTestId('hero-value');
    await waitFor(() => expect(late.asked).toHaveBeenCalled());
    late.answer('DE');
    await waitFor(() => expect(document.querySelector('section[data-market="DE"]')).not.toBeNull());
    expect(disclaimerKinds()).toEqual(['eu']);
  });

  it('a Polish UI on an address without a language is the generic EU market in Polish text until the API places the visitor in Poland; /pl is Poland at once', async () => {
    await setupI18n('pl');
    const api = makeApi();
    const hint = lateHint(api);
    renderApp('/', api);
    expect(await screen.findByTestId('alarm-example')).toHaveAttribute('data-channel', 'email');
    expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'EU');
    await waitFor(() => expect(hint.asked).toHaveBeenCalled());
    hint.answer('PL');
    await waitFor(() => expect(screen.getByTestId('alarm-example')).toHaveAttribute('data-channel', 'telegram'));
    cleanup();
    resetMarketStore();
    renderApp('/pl', makeApi());
    expect(await screen.findByTestId('alarm-example')).toHaveAttribute('data-channel', 'telegram');
    expect(document.querySelector('section[data-market]')).toHaveAttribute('data-market', 'PL');
  });
});

describe('the alarm sample shows what the product really sends: Polish or English, never a German alarm that does not exist', () => {
  it('the German page shows the English sample – message, buttons, the "taken" line and the hero card – with a German note that alarm texts are in English', async () => {
    renderApp('/de', makeApi());
    const example = await screen.findByTestId('alarm-example');
    expect(example).toHaveAttribute('data-alarm-lang', 'en');
    expect(screen.getByTestId('alarm-message')).toHaveTextContent('Zoe: low glucose, 64 mg/dL and falling. Last reading 2 min ago.');
    expect(within(example).getByText('On it')).toBeInTheDocument();
    expect(within(example).getByText('Snooze 15 min')).toBeInTheDocument();
    expect(within(example).getByText(/is on it – the others see it/)).toBeInTheDocument();
    expect(screen.getByTestId('alarm-lang-note')).toHaveTextContent('Alarmtexte derzeit auf Englisch');
    expect(screen.getByText('Low glucose – check what is going on')).toBeInTheDocument(); // the hero card
    // the German prose around the sample names the button the product really has
    expect(example.textContent).toContain('„On it“');
    expect(example.textContent).not.toMatch(/Ich kümmere mich/);
  });

  it('a number in the sample follows the language of the sample, not of the page: a German page in an mmol/L market shows "3.6 mmol/L" like the English alert', async () => {
    window.history.replaceState(null, '', '/de?country=CZ');
    renderApp('/de', makeApi());
    expect(await screen.findByTestId('alarm-message')).toHaveTextContent('Zoe: low glucose, 3.6 mmol/L and falling.');
    expect(screen.getByTestId('hero-alarm')).toHaveTextContent('3.6 mmol/L');
  });

  it('the Polish page shows the Polish sample (the product sends Polish alarms) and the English page the English one: no note on either', async () => {
    await setupI18n('pl');
    renderApp('/pl', makeApi());
    const polish = await screen.findByTestId('alarm-example');
    expect(polish).toHaveAttribute('data-alarm-lang', 'pl');
    expect(within(polish).getByText('Zajmuję się')).toBeInTheDocument();
    expect(screen.queryByTestId('alarm-lang-note')).toBeNull();
    cleanup();
    resetMarketStore();
    window.history.replaceState(null, '', '/en?country=DE'); // a Telegram market, so the sample has its buttons
    await act(() => i18n.changeLanguage('en'));
    renderApp('/en', makeApi());
    const english = await screen.findByTestId('alarm-example');
    expect(english).toHaveAttribute('data-alarm-lang', 'en');
    expect(within(english).getByText('On it')).toBeInTheDocument();
    expect(screen.queryByTestId('alarm-lang-note')).toBeNull();
  });
});

describe('the price block and the beta seats', () => {
  const hrefs = (el: HTMLElement) => within(el).getAllByRole('link').map((a) => a.getAttribute('href'));

  it('a full beta sends the cards of the price block to the waiting list, free seats to the order form – from the one status request of the page', async () => {
    const full = makeApi((db) => void (db.capacity = { ...db.capacity, taken: db.capacity.total }));
    const status = vi.spyOn(full, 'getStatus');
    renderApp('/', full);
    const card = await screen.findByTestId('plan-card-standard');
    await waitFor(() => expect(hrefs(card)).toContain('/waitlist'));
    expect(hrefs(card)).not.toContain('/order/1');
    expect(status).toHaveBeenCalledTimes(2); // the header and the page; the price block asks nobody
    cleanup();
    clearCachedPlans();
    renderApp('/', makeApi());
    const open = await screen.findByTestId('plan-card-standard');
    expect(hrefs(open)).toContain('/order/1');
    expect(hrefs(open)).not.toContain('/waitlist');
  });
});

describe('a plan of a tier the front does not know', () => {
  it('does not switch the page to the bundled prices: the price block shows the live catalogue, the new plan included, with no "last known" note', async () => {
    const api = makeApi();
    const real = api.getPlans.bind(api);
    vi.spyOn(api, 'getPlans').mockImplementation(async (o) => {
      const catalog = await real(o);
      const standard = catalog.items.find((p) => p.tier === 'standard')!;
      return { ...catalog, items: [...catalog.items, { ...standard, id: 'gold', name: 'Gold', tier: 'gold' as PlanDto['tier'] }] };
    });
    renderApp('/', api);
    expect(await screen.findByTestId('plan-card-gold')).toBeInTheDocument();
    expect(screen.getByTestId('plan-card-standard')).toBeInTheDocument();
    expect(screen.queryByTestId('pricing-stale')).toBeNull();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });
});

describe('the price block with an API that accepts the connection and never answers', () => {
  it('shows "Loading plans…" only until the time limit; then the last known prices with the note and a retry – never for ever', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); // time runs, and the test can jump
    try {
      const api = makeApi();
      vi.spyOn(api, 'getPlans').mockImplementation(() => new Promise(() => undefined));
      renderApp('/', api);
      await screen.findByTestId('hero-value');
      expect(screen.getByText('Loading plans…')).toBeInTheDocument();
      expect(screen.queryByTestId('plan-card-standard')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
      });
      expect(await screen.findByTestId('pricing-stale')).toHaveTextContent('last known prices');
      expect(screen.getByTestId('plan-card-standard')).toBeInTheDocument();
      expect(screen.queryByText('Loading plans…')).toBeNull();
      expect(screen.getByTestId('pricing-retry')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
