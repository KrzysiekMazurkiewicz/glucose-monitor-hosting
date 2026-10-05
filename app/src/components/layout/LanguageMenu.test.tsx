import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import type { LanguageMenuScope } from '@/i18n/languages';
import { setupI18n } from '@/test/render';
import { LanguageMenu } from './LanguageMenu';

beforeEach(async () => {
  window.localStorage.clear();
  await setupI18n('en');
});
afterEach(async () => {
  await act(() => i18n.changeLanguage('en'));
});

/** opens the menu of `scope` and returns what it lists: the language codes in order, and the ones shown as "soon" (disabled) */
async function open(scope: LanguageMenuScope) {
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <LanguageMenu scope={scope} />
      </MemoryRouter>
    </I18nextProvider>,
  );
  await user.click(screen.getByTestId('lang-switch'));
  const items = await screen.findAllByRole('menuitemradio');
  return {
    codes: items.map((item) => item.getAttribute('data-testid')?.replace('lang-option-', '')),
    soon: items.filter((item) => item.getAttribute('aria-disabled') === 'true').map((item) => item.getAttribute('data-testid')?.replace('lang-option-', '')),
  };
}

describe('the language menu reads the language registry, and what it lists depends on where it sits', () => {
  it('the public site bar offers the languages published on the site – German included – and shows the announced ones as "soon"', async () => {
    const { codes, soon } = await open('site');
    expect(codes).toEqual(['en', 'pl', 'de', 'es', 'fr', 'nl']);
    expect(soon).toEqual(['es', 'fr', 'nl']);
  });

  it('the panel bar offers the complete languages only: German stays out until the registry calls it complete', async () => {
    const { codes, soon } = await open('panel');
    expect(codes).toEqual(['en', 'pl', 'es', 'fr', 'nl']);
    expect(soon).toEqual(['es', 'fr', 'nl']);
    expect(screen.queryByTestId('lang-option-de')).toBeNull();
  });

  it('the bar names the current language from the registry, also when the panel does not list it (a visitor who chose German on the site keeps it)', async () => {
    await act(() => i18n.changeLanguage('de'));
    await open('panel');
    expect(screen.getByTestId('lang-switch')).toHaveAccessibleName('Sprache: Deutsch');
    expect(screen.getByTestId('lang-switch')).toHaveTextContent(/^de$/i);
  });
});
