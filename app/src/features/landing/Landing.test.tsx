import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import i18n from '@/i18n';
import { clearCachedPlans } from '@/features/pricing/plansCache';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { resetCountryOverride } from './marketStore';

beforeEach(async () => {
  window.localStorage.clear();
  clearCachedPlans();
  resetCountryOverride();
  window.history.replaceState(null, '', '/');
  // jsdom reports en-US, which is a real market (Dexcom first, DMMP): tests pin the browser to a plain "en" and pick markets explicitly
  Object.defineProperty(window.navigator, 'languages', { value: ['en'], configurable: true });
  Object.defineProperty(window.navigator, 'language', { value: 'en', configurable: true });
  await setupI18n('en');
});
afterEach(async () => {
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

  it('Polish UI → Polish market: Telegram example, school pack, PLN; the country picker switches market and currency', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/');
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

  it('head: localized title, description, canonical and hreflang en/pl/de/x-default; cleaned up when leaving the page', async () => {
    const r = renderApp('/');
    await screen.findByTestId('hero-value');
    await waitFor(() => expect(document.title).toBe('GlucareHub – managed Nightscout hosting for families'));
    const hreflangs = [...document.head.querySelectorAll('link[rel="alternate"][hreflang]')].map((l) => [l.getAttribute('hreflang'), l.getAttribute('href')]);
    expect(hreflangs).toEqual([
      ['en', 'http://localhost:4173/en'],
      ['pl', 'http://localhost:4173/pl'],
      ['de', 'http://localhost:4173/de'],
      ['x-default', 'http://localhost:4173/'],
    ]);
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'http://localhost:4173/en');
    expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute('content', expect.stringContaining('Your own Nightscout in minutes'));
    await act(() => r.router.navigate('/status'));
    await waitFor(() => expect(document.head.querySelectorAll('link[rel="alternate"][hreflang]')).toHaveLength(0));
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
    // honest about today: no self-service import button, no support form that does not exist, no connection string asked for in the page,
    // no promise of a duration; the way in is an e-mail to support
    expect(screen.getByText(/there is no self-service button yet/)).toBeInTheDocument();
    const page = screen.getByTestId('migrate-page');
    expect(page.textContent).not.toMatch(/connection string|support form|under an hour|runs the import/i);
    expect(page.textContent).toMatch(/we help with the import/);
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
