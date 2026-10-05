// @ts-nocheck - t() is typed against the global CustomTypeOptions (legacy catalog), these tests use ad-hoc keys on throw-away instances
// SPIKE A3(i): a component with useTranslation() and an ICU plural, rendered in jsdom with the repo's existing setup
// (src/test/setup.ts is loaded by vitest.setupFiles; the helpers in src/test/render.tsx build the full app, so here the same
// pieces are used on a minimal tree: I18nextProvider + testing-library).
import { render, screen, act } from '@testing-library/react';
import { I18nextProvider, Trans, useTranslation } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { makeI18n } from './engine';

const resources = {
  en: { translation: {
    left: '{count, plural, one {# day left} other {# days left}} on {brand}',
    legal: 'For GDPR write to <privacyLink/>.',
  } },
  pl: { translation: {
    left: 'Zostało: {count, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}} w {brand}',
    legal: 'W sprawach RODO napisz na adres <privacyLink/>.',
  } },
};

function Days({ n }: { n: number }) {
  const { t, i18n } = useTranslation();
  return <p data-testid="days" lang={i18n.language}>{t('left', { count: n })}</p>;
}

describe('A3(i) jsdom + react-i18next 17 + i18next-icu', () => {
  it('useTranslation().t renders an ICU plural with default variables, and re-renders after changeLanguage', async () => {
    const i18n = await makeI18n(resources, { lng: 'en', defaultVariables: { brand: 'GlucareHub' } });
    render(<I18nextProvider i18n={i18n}><Days n={5} /></I18nextProvider>);
    expect(screen.getByTestId('days').textContent).toBe('5 days left on GlucareHub');
    await act(async () => { await i18n.changeLanguage('pl'); });
    expect(screen.getByTestId('days').textContent).toBe('Zostało: 5 dni w GlucareHub');
    expect(screen.getByTestId('days').getAttribute('lang')).toBe('pl');
  });

  it('the two existing <Trans components={{…}}> usages keep working with ICU: the self-closing <privacyLink/> passes through ICU as literal text and react-i18next turns it into the element', async () => {
    const i18n = await makeI18n(resources, { lng: 'pl' });
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <p><Trans i18nKey="legal" components={{ privacyLink: <a href="mailto:privacy@x.y">privacy@x.y</a> }} /></p>
      </I18nextProvider>,
    );
    expect(container.innerHTML).toBe('<p>W sprawach RODO napisz na adres <a href="mailto:privacy@x.y">privacy@x.y</a>.</p>');
  });

  it('numbers in jsdom use the Node ICU data: pl decimal comma and grouping', async () => {
    const i18n = await makeI18n({ pl: { translation: { n: '{count, plural, other {#}}' } } }, { lng: 'pl' });
    expect(i18n.t('n', { count: 1.5 })).toBe('1,5');
    expect(i18n.t('n', { count: 12345 })).toBe('12\u00a0345'); // CLDR: the pl grouping separator is U+00A0 NO-BREAK SPACE
  });
});
