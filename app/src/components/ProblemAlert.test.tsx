import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { makeProblem } from '@/api/problem';
import { ProblemAlert } from '@/components/ProblemAlert';
import i18n from '@/i18n';
import { setupI18n } from '@/test/render';

describe('ProblemAlert – internal_error', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it.each([
    ['en', /Something went wrong on our side/, 'Reference: req-42'],
    ['pl', /Coś poszło nie tak po naszej stronie/, 'Numer zgłoszenia: req-42'],
    ['de', /Bei uns ist etwas schiefgelaufen/, 'Referenz: req-42'],
  ] as const)('%s: generic message + request id, never the server detail', async (lang, msg, ref) => {
    await act(() => i18n.changeLanguage(lang));
    const p = makeProblem('internal_error', 500, 'Internal Server Error', { detail: 'TypeError: cannot read x of undefined at db.ts:12', requestId: 'req-42' });
    render(<ProblemAlert problem={p} />);
    const box = screen.getByTestId('problem-alert');
    expect(box).toHaveTextContent(msg);
    expect(screen.getByTestId('problem-request-id')).toHaveTextContent(ref);
    expect(box).not.toHaveTextContent(/TypeError|db\.ts/);
    expect(box).toHaveAttribute('data-problem-code', 'internal_error');
    await act(() => i18n.changeLanguage('en'));
  });

  it('no request id header → no reference line', () => {
    render(<ProblemAlert problem={makeProblem('internal_error', 500, 'x')} />);
    expect(screen.queryByTestId('problem-request-id')).not.toBeInTheDocument();
  });
});
