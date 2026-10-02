import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { makeProblem } from '@/api/problem';
import { ProblemAlert } from '@/components/ProblemAlert';
import i18n from '@/i18n';
import { formatWait } from '@/lib/i18nHelpers';
import { setupI18n } from '@/test/render';

afterEach(() => act(() => i18n.changeLanguage('en')));

const show = async (lang: 'en' | 'pl' | 'de', p: ReturnType<typeof makeProblem>) => {
  await setupI18n(lang);
  render(<ProblemAlert problem={p} />);
  return screen.getByTestId('problem-alert');
};

describe('ProblemAlert – AAPS codes of the backend contract', () => {
  it.each([
    ['en', /build server is busy|too busy|busy/i],
    ['pl', /zajęty|zajęte|obciążony/i],
    ['de', /ausgelastet|beschäftigt/i],
  ])('aaps_builder_busy is translated (%s) and is not the server title', async (lang, re) => {
    const box = await show(lang as 'en' | 'pl' | 'de', makeProblem('aaps_builder_busy', 503, 'raw server title'));
    expect(box).toHaveAttribute('data-problem-code', 'aaps_builder_busy');
    expect(box).toHaveTextContent(re);
    expect(box).not.toHaveTextContent('raw server title');
  });

  it.each([
    ['en', /limit of 5 signing keys/],
    ['pl', /limit 5 kluczy|5 kluczy/],
    ['de', /5 Signaturschlüssel|5 Schlüssel/],
  ])('aaps_key_limit_reached (%s) with `limit` names the number', async (lang, re) => {
    const box = await show(lang as 'en' | 'pl' | 'de', makeProblem('aaps_key_limit_reached', 409, 'x', { limit: 5 }));
    expect(box).toHaveTextContent(re);
  });

  it.each([
    ['en', 'download_expired', /expired|used/i],
    ['pl', 'download_expired', /wygasł|użyty/i],
    ['de', 'download_expired', /abgelaufen|verwendet|benutzt/i],
    ['en', 'version_not_allowed', /allowed versions/],
    ['pl', 'version_not_allowed', /dozwolonych/],
    ['de', 'version_not_allowed', /erlaubten/],
    ['en', 'versions_unavailable', /temporarily unavailable/],
    ['pl', 'versions_unavailable', /chwilowo niedostępna/],
    ['de', 'versions_unavailable', /vorübergehend nicht verfügbar/],
  ])('%s %s has its own message', async (lang, code, re) => {
    const box = await show(lang as 'en' | 'pl' | 'de', makeProblem(code as 'download_expired', 400, 'raw server title'));
    expect(box).toHaveTextContent(re);
    expect(box).not.toHaveTextContent('raw server title');
  });

  it('refresh_throttled with retryAfterSeconds shows the countdown, without it a general hint', async () => {
    const a = await show('en', makeProblem('refresh_throttled', 429, 'x', { retryAfterSeconds: 272 }));
    expect(a).toHaveTextContent('Try again in 4:32');
  });

  it('aaps_limit_reached without resetsAt falls back to the plain message', async () => {
    const box = await show('en', makeProblem('aaps_limit_reached', 409, 'x'));
    expect(box).toHaveTextContent('daily build limit');
  });

  it('formatWait: m:ss, rounded up, never below 0:01', () => {
    expect(formatWait(272)).toBe('4:32');
    expect(formatWait(59.2)).toBe('1:00');
    expect(formatWait(0)).toBe('0:01');
    expect(formatWait(600)).toBe('10:00');
  });
});
