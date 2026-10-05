import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '@/api/context';
import type { GlucoApi, MockControl } from '@/api/ports';
import { loadCatalogue, readCachedPlans } from '@/features/pricing/plansCache';
import i18n from '@/i18n';
import { makeApi, setupI18n } from '@/test/render';
import { MockMenu } from './MockMenu';

const realLocation = window.location;

beforeEach(async () => {
  await setupI18n('en');
  // jsdom cannot navigate: the menu ends a scenario with a full reload (window.location.assign)
  Object.defineProperty(window, 'location', { value: { ...realLocation, assign: vi.fn() }, writable: true, configurable: true });
});
afterEach(async () => {
  Object.defineProperty(window, 'location', { value: realLocation, writable: true, configurable: true });
  await act(() => i18n.changeLanguage('en'));
});

describe('the demo scenario menu', () => {
  it('drops the cached plan catalogue when a scenario is picked: the scenario resets the mock database, and the reload that follows must not read a catalogue from before it', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    await loadCatalogue(api); // cached, in memory and in localStorage
    expect(readCachedPlans()).not.toBeNull();
    const apply = vi.fn();
    const control = { apply, scenarios: [] } as unknown as MockControl;
    render(
      <I18nextProvider i18n={i18n}>
        <ApiProvider api={api as GlucoApi} control={control} mode="mock">
          <MockMenu />
        </ApiProvider>
      </I18nextProvider>,
    );
    await user.click(screen.getByTestId('mock-menu-toggle'));
    const items = screen.getByRole('list').querySelectorAll('li button');
    await user.click(items[items.length - 1]!); // the last scenario: "reset"
    expect(apply).toHaveBeenCalledTimes(1);
    expect(readCachedPlans()).toBeNull();
    expect(window.localStorage.getItem('gh-plans-cache')).toBeNull();
    expect(window.location.assign).toHaveBeenCalledWith('/');
  });
});
