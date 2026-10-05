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

describe('ProblemAlert – validation_failed field errors', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it.each([
    // CONTRACT CHANGE (seats unlocked): `max` is the technical bound of the field, no longer the server memory limit, so the text says so
    ['en', 'max', 'Must be at most 10', /At most 10 seats \(upper bound of the field\)/],
    ['pl', 'max', 'Must be at most 10', /Maksymalnie 10 miejsc \(górna granica pola\)/],
    ['de', 'max', 'Must be at most 10', /Höchstens 10 Plätze \(obere Grenze des Feldes\)/],
    ['en', 'min', 'Must be at least 8', /At least 8 \(that many are taken\)/],
    ['pl', 'min', 'Must be at least 8', /Co najmniej 8 \(tyle jest zajętych\)/],
    ['de', 'min', 'Must be at least 8', /Mindestens 8 \(so viele sind belegt\)/],
  ] as const)('%s %s is the translated field error, not the generic unexpected error', async (lang, code, message, msg) => {
    await act(() => i18n.changeLanguage(lang));
    const p = makeProblem('validation_failed', 422, 'Seat limit is out of range', {
      detail: message,
      errors: [{ field: 'total', code, message }],
    });
    render(<ProblemAlert problem={p} />);
    const box = screen.getByTestId('problem-alert');
    expect(box).toHaveTextContent(msg);
    expect(box).not.toHaveTextContent(/Unexpected error|Nieoczekiwany błąd|Unerwarteter Fehler/);
    expect(box).not.toHaveTextContent(message);
    expect(box).toHaveAttribute('data-problem-code', 'validation_failed');
    await act(() => i18n.changeLanguage('en'));
  });

  it('a validation_failed without a known field still has its own sentence', () => {
    render(<ProblemAlert problem={makeProblem('validation_failed', 422, 'Seat limit is out of range')} />);
    expect(screen.getByTestId('problem-alert')).toHaveTextContent(/outside the allowed range/);
    expect(screen.getByTestId('problem-alert')).not.toHaveTextContent(/Unexpected error/);
  });
});
