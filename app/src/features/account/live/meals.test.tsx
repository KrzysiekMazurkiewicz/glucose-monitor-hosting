import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { JournalEntryDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Monitoring › Karty posiłków: journal meals grouped by name, the comparison of two, the history of one */

const DAY = 86_400_000;
/** names on the demo loop meals (07:30 / 12:30 UTC), like the `meals` mock scenario */
function named(subId: string): Record<string, JournalEntryDto[]> {
  const today = Math.floor(Date.now() / DAY) * DAY;
  const list: JournalEntryDto[] = [];
  for (let d = 1; d <= 6; d++) {
    for (const [h, title] of [[7.5, d % 2 ? 'Owsianka z jabłkiem' : 'Bułka z dżemem'], [12.5, 'Makaron z sosem']] as const) {
      const at = new Date(today - d * DAY + h * 3_600_000).toISOString();
      list.push({ id: `m${d}${h}`, source: 'own', editable: true, at, kind: 'meal', title, carbs: null, insulin: null, minutes: null, intensity: null, value: null, tags: [], note: null, attachedTo: at, nightscout: { state: 'none', syncedAt: null, error: null } });
    }
  }
  return { [subId]: list };
}

describe('Meal cards (/dashboard/meals)', () => {
  it('groups the named meals, compares the two most eaten, shows the measurements line and the history', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => { seedCustomer(db, { menu: 'all' }); db.journal = named(db.subscription!.id); });
    const list = vi.spyOn(api, 'listMealCards');
    renderApp('/dashboard/meals', api);
    const cards = await screen.findAllByTestId('meal-card');
    expect(cards.map((c) => within(c).getByRole('heading', { level: 3 }).textContent)).toEqual(['Makaron z sosem', 'Owsianka z jabłkiem', 'Bułka z dżemem']);
    expect(cards[0]).toHaveTextContent('Obiad · 6 razy');
    expect(within(cards[0]!).getByTestId('meal-line')).toHaveTextContent(/mg\/dL · szczyt po .+ · powrót: /);
    const cmp = screen.getByTestId('meals-compare');
    expect(cmp).toHaveTextContent('Porównanie: Makaron z sosem i Owsianka z jabłkiem');
    expect(within(cmp).getByRole('img')).toHaveAccessibleName(/Średnia zmiana cukru po posiłku/);
    expect(cmp).toHaveTextContent('Ile razy');
    expect(screen.getByTestId('meals-untitled')).toHaveTextContent(/posiłków bez nazwy/);

    // swap the comparison to Bułka
    await user.click(within(cards[1]!).getByRole('checkbox'));
    await user.click(within(cards[2]!).getByRole('checkbox'));
    expect(screen.getByTestId('meals-compare')).toHaveTextContent('Porównanie: Makaron z sosem i Bułka z dżemem');

    await user.click(within(cards[0]!).getByRole('button', { name: /Wszystkie razy/ }));
    expect(within(cards[0]!).getByTestId('meal-history').querySelectorAll('li')).toHaveLength(6);

    await user.click(screen.getByRole('button', { name: '30 dni' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ days: 30 }), expect.anything()));
  });

  it('no named meals yet: explains how a card is made and links to the Journal', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/meals', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    const empty = await screen.findByTestId('meals-empty');
    expect(empty).toHaveTextContent('Nie ma jeszcze kart posiłków');
    expect(within(empty).getByRole('link', { name: 'Otwórz Dziennik' })).toHaveAttribute('href', expect.stringContaining('/dashboard/journal'));
  });

  it('is translated (en)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/meals', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    expect(await screen.findByRole('heading', { level: 1, name: 'Meal cards' })).toBeInTheDocument();
    expect(await screen.findByTestId('meals-empty')).toHaveTextContent('No meal cards yet');
  });
});
