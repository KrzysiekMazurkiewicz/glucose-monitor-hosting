import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { renderApp, setupI18n } from '@/test/render';

beforeEach(async () => {
  window.localStorage.clear();
  await setupI18n('en');
});
afterEach(async () => {
  await act(() => i18n.changeLanguage('en'));
});

describe('language switcher (compact dropdown)', () => {
  it('shows only the language code in the bar and the full names in the list', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const trigger = await screen.findByTestId('lang-switch');
    expect(trigger).toHaveTextContent(/^en$/i);
    expect(trigger).toHaveAccessibleName('Language: English');
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('English'), expect.stringContaining('Polski'), expect.stringContaining('Deutsch')]));
    expect(screen.getByRole('menuitemradio', { name: /English/ })).toBeChecked();
    expect(screen.getByRole('menuitemradio', { name: /Español/ })).toHaveAttribute('aria-disabled', 'true');
  });

  it('choosing a language switches the UI, <html lang>, the stored value and the accessible names (PL → DE)', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.click(await screen.findByTestId('lang-switch'));
    await user.click(await screen.findByTestId('lang-option-pl'));
    await waitFor(() => expect(document.documentElement.lang).toBe('pl'));
    expect(window.localStorage.getItem('gh-lang')).toBe('pl');
    expect(screen.getByTestId('lang-switch')).toHaveAccessibleName('Język: Polski');
    expect(screen.getByTestId('menu-toggle')).toHaveAccessibleName('Menu');
    await user.click(screen.getByTestId('lang-switch'));
    await user.click(await screen.findByTestId('lang-option-de'));
    await waitFor(() => expect(document.documentElement.lang).toBe('de'));
    expect(screen.getByTestId('lang-switch')).toHaveAccessibleName('Sprache: Deutsch');
    expect(screen.getByTestId('menu-toggle')).toHaveAccessibleName('Menü');
    expect(screen.getAllByRole('navigation', { name: 'Hauptnavigation' }).length).toBeGreaterThan(0);
  });

  it('Escape closes the list and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const trigger = await screen.findByTestId('lang-switch');
    await user.click(trigger);
    await screen.findAllByRole('menuitemradio');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0));
    expect(trigger).toHaveFocus();
  });
});

describe('icon-only sign-in button in the bar', () => {
  it.each([['en', 'Sign in'], ['pl', 'Zaloguj się'], ['de', 'Anmelden']] as const)('%s: has an aria-label (and title) from i18n', async (lang, label) => {
    await act(() => i18n.changeLanguage(lang));
    renderApp('/');
    const link = (await screen.findAllByRole('link', { name: label })).find((a) => a.getAttribute('href') === '/login')!;
    expect(link).toHaveAttribute('aria-label', label);
    expect(link).toHaveAttribute('title', label);
  });
});

describe('mobile menu (sheet)', () => {
  it('hamburger: aria-expanded toggles, the sheet is a labelled dialog with the navigation, Esc closes and restores focus', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const btn = await screen.findByTestId('menu-toggle');
    expect(btn).toHaveAccessibleName('Menu');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    await user.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    const nav = within(dialog).getByRole('navigation', { name: 'Main navigation' });
    // the sections of the landing page, as in the "Strona glowna v2" mock-up
    for (const name of ['For whom', 'Features', 'How it works', 'Pricing', 'FAQ']) expect(within(nav).getByRole('link', { name })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true); // focus moved into the sheet
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(btn).toHaveFocus();
  });

  it('follows the language: PL names, and a link click closes the sheet', async () => {
    const user = userEvent.setup();
    await act(() => i18n.changeLanguage('pl'));
    const { router } = renderApp('/');
    await user.click(await screen.findByTestId('menu-toggle'));
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    expect(within(dialog).getByRole('button', { name: 'Zamknij' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('link', { name: 'Cennik' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pricing'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
