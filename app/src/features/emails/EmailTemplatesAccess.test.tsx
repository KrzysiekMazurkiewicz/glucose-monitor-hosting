import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveEmailTemplatesPublic, config } from '@/config';
import { seedAdmin, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

const setPublic = (v: boolean) => ((config as { emailTemplatesPublic: boolean }).emailTemplatesPublic = v);

describe('resolveEmailTemplatesPublic (build-time switch VITE_SHOW_EMAIL_TEMPLATES)', () => {
  it('explicit true/false wins; unset = open only in dev and mock builds', () => {
    expect(resolveEmailTemplatesPublic({ VITE_SHOW_EMAIL_TEMPLATES: 'true', VITE_API_MODE: 'http' })).toBe(true);
    expect(resolveEmailTemplatesPublic({ VITE_SHOW_EMAIL_TEMPLATES: 'false', VITE_API_MODE: 'mock', DEV: true })).toBe(false);
    expect(resolveEmailTemplatesPublic({ VITE_API_MODE: 'http' })).toBe(false);
    expect(resolveEmailTemplatesPublic({ VITE_API_MODE: 'http', DEV: false })).toBe(false);
    expect(resolveEmailTemplatesPublic({ VITE_API_MODE: 'mock' })).toBe(true);
    expect(resolveEmailTemplatesPublic({ VITE_API_MODE: 'http', DEV: true })).toBe(true);
  });
});

describe('e-mail templates: admin / dev-demo only', () => {
  const original = config.emailTemplatesPublic;
  beforeEach(async () => {
    await setupI18n('en');
  });
  afterEach(() => setPublic(original));

  it('regular customer (production-like build): no "E-mail templates" button on the account page, no footer link', async () => {
    setPublic(false);
    const api = makeApi((db) => seedCustomer(db, { status: 'active' }));
    renderApp('/dashboard/people', api, false, 'http');
    await screen.findByTestId('instance-badge');
    expect(screen.queryByTestId('emails-link')).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/emails"]')).toBeNull();
  });

  it('regular customer opening /emails is redirected away (landing page), the templates never render', async () => {
    setPublic(false);
    const api = makeApi((db) => seedCustomer(db, { status: 'active' }));
    const { router } = renderApp('/emails', api, false, 'http');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(screen.queryByTestId('mail-welcome')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid^="mail-"]')).toBeNull();
  });

  it('anonymous visitor opening /emails is redirected too', async () => {
    setPublic(false);
    const { router } = renderApp('/emails', makeApi(), false, 'http');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('admin (2FA session) can open /emails and sees the footer link', async () => {
    setPublic(false);
    const api = makeApi((db) => seedAdmin(db));
    const { router } = renderApp('/emails', api, false, 'http');
    await waitFor(() => expect(document.querySelector('[data-testid^="mail-"]')).not.toBeNull());
    expect(router.state.location.pathname).toBe('/emails');
    expect(document.querySelector('footer a[href="/emails"]')).not.toBeNull();
  });

  it('dev / demo build (emailTemplatesPublic): the button is on the account page and /emails opens for a regular customer', async () => {
    setPublic(true);
    const api = makeApi((db) => seedCustomer(db, { status: 'active' }));
    const { router } = renderApp('/dashboard/people', api);
    expect(await screen.findByTestId('emails-link')).toHaveAttribute('href', '/emails');
    await router.navigate('/emails');
    await waitFor(() => expect(document.querySelector('[data-testid^="mail-"]')).not.toBeNull());
    expect(router.state.location.pathname).toBe('/emails');
  });
});
