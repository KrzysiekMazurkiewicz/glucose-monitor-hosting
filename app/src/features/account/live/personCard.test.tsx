import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AVATAR_TONES, freshnessOf, FRESH_MINUTES, PersonAvatar, PersonCard, personTone, type PersonCardProps } from './PersonCard';
import { PersonPicker } from './PersonPicker';

const base: PersonCardProps = {
  name: 'Patrycja',
  tone: 3,
  freshness: 'fresh',
  freshnessLabel: 'Data is fresh',
  ago: '6 min ago',
  value: '205',
  arrow: '→',
  delta: '−1 / 5 min',
  dash: '—',
  valueClass: 'text-g-high',
  valueSr: 'mg/dL, High',
  testId: 'card',
};

describe('personTone / freshnessOf', () => {
  it('gives the same person the same colour every time, and always one of the palette hues', () => {
    expect(personTone('patrycja')).toBe(personTone('patrycja'));
    expect(personTone('Patrycja')).toBe(personTone('patrycja')); // the key is compared case-insensitively
    for (const k of ['a', 'zosia', 'mama', 'tata', 'dziadek', 'second-kid', '', 'ąęś']) {
      const t = personTone(k);
      expect(Number.isInteger(t) && t >= 0 && t < AVATAR_TONES, k).toBe(true);
    }
  });

  it('spreads people over the hues instead of putting them all on one', () => {
    const names = ['zosia', 'mama', 'tata', 'dziadek', 'babcia', 'antek', 'patrycja', 'ola', 'kuba', 'ewa', 'jan', 'maja', 'piotr', 'ania', 'wojtek', 'lena'];
    expect(new Set(names.map(personTone)).size).toBeGreaterThanOrEqual(5);
  });

  it('fresh up to 10 min, aging after that, none without readings', () => {
    expect(freshnessOf(true, 0)).toBe('fresh');
    expect(freshnessOf(true, FRESH_MINUTES)).toBe('fresh');
    expect(freshnessOf(true, FRESH_MINUTES + 1)).toBe('aging');
    expect(freshnessOf(true, 47)).toBe('aging');
    expect(freshnessOf(false, 0)).toBe('none');
    expect(freshnessOf(false, 99)).toBe('none');
  });
});

describe('PersonAvatar', () => {
  it('shows the initial in the person colour, decoratively (hidden from screen readers)', () => {
    render(<PersonAvatar name="Łucja" tone={2} />);
    const a = screen.getByTestId('person-avatar');
    expect(a).toHaveTextContent('Ł');
    expect(a).toHaveAttribute('aria-hidden', 'true');
    expect(a).toHaveAttribute('data-tone', '2');
    expect(a.style.background).toBe('var(--avatar-2-bg)');
    expect(a.style.color).toBe('var(--avatar-2-fg)');
  });

  it('takes the first character, not the first code unit, and falls back to ? for an empty name', () => {
    const { rerender } = render(<PersonAvatar name="😀 Ola" tone={0} />);
    expect(screen.getByTestId('person-avatar')).toHaveTextContent('😀');
    rerender(<PersonAvatar name="  " tone={0} />);
    expect(screen.getByTestId('person-avatar')).toHaveTextContent('?');
  });

  it('keeps a wild tone inside the palette', () => {
    render(<PersonAvatar name="A" tone={-3} />);
    expect(screen.getByTestId('person-avatar')).toHaveAttribute('data-tone', String(AVATAR_TONES - 3));
  });

  it('draws the freshness dot only on the big avatar', () => {
    const { container, rerender } = render(<PersonAvatar name="A" tone={0} freshness="aging" />);
    expect(container.querySelector('[data-fresh="aging"]')).not.toBeNull();
    rerender(<PersonAvatar name="A" tone={0} size="sm" freshness="aging" />);
    expect(container.querySelector('[data-fresh]')).toBeNull();
  });
});

describe('PersonCard', () => {
  it('without onSelect it is a plain card, not a button: nothing to press for the only person', () => {
    render(<PersonCard {...base} />);
    const card = screen.getByTestId('card');
    expect(card.tagName).toBe('DIV');
    expect(card).not.toHaveAttribute('aria-pressed');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('with onSelect it is a toggle button: aria-pressed follows the choice, click and keyboard select it', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { rerender } = render(<PersonCard {...base} onSelect={onSelect} selected={false} />);
    const btn = screen.getByRole('button', { name: /Patrycja/ });
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    await user.click(btn);
    expect(onSelect).toHaveBeenCalledTimes(1);
    btn.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenCalledTimes(3);
    rerender(<PersonCard {...base} onSelect={onSelect} selected />);
    expect(screen.getByRole('button', { name: /Patrycja/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('the chosen card is marked by shape and brand colour, the others are not (no thick dark frame any more)', () => {
    const { rerender } = render(<PersonCard {...base} onSelect={() => undefined} selected />);
    const chosen = screen.getByTestId('card').className;
    expect(chosen).toMatch(/border-primary\/70/);
    expect(chosen).toMatch(/before:bg-primary/);
    expect(chosen).not.toMatch(/border-2|border-foreground/);
    rerender(<PersonCard {...base} onSelect={() => undefined} selected={false} />);
    const idle = screen.getByTestId('card').className;
    expect(idle).toMatch(/border-border/);
    expect(idle).not.toMatch(/border-2|border-foreground|before:bg-primary/);
  });

  it('shows name, age, value with trend and change; the value uses the colour of its range and tabular digits', () => {
    render(<PersonCard {...base} />);
    const card = screen.getByTestId('card');
    expect(card).toHaveTextContent('Patrycja');
    expect(card).toHaveTextContent('6 min ago');
    expect(card).toHaveTextContent('−1 / 5 min');
    const value = within(card).getByTestId('person-card-value');
    expect(value).toHaveTextContent('205 →');
    expect(value.className).toMatch(/text-g-high/);
    expect(value.className).toMatch(/tabular-nums/);
  });

  it('puts exactly one full stop after the freshness label, however the translation ends', () => {
    const { rerender } = render(<PersonCard {...base} freshnessLabel="Daten älter als 10 Min." />);
    expect(screen.getByTestId('card')).toHaveTextContent('Daten älter als 10 Min. 6 min ago');
    expect(screen.getByTestId('card')).not.toHaveTextContent('Min..');
    rerender(<PersonCard {...base} freshnessLabel="Data is fresh" />);
    expect(screen.getByTestId('card')).toHaveTextContent('Data is fresh. 6 min ago');
  });

  it('reads out the freshness and the unit with the range for screen readers, and hides the decorative initial', () => {
    render(<PersonCard {...base} onSelect={() => undefined} />);
    const btn = screen.getByRole('button');
    expect(btn).toHaveAccessibleName('Patrycja Data is fresh. 6 min ago 205 → mg/dL, High −1 / 5 min');
    expect(within(btn).getByTestId('person-avatar')).toHaveAttribute('aria-hidden', 'true');
  });

  it('without readings it shows the dash (no arrow) in the grey tone and says there is no data', () => {
    render(<PersonCard {...base} value={null} arrow="·" freshness="none" freshnessLabel="No readings" ago="No readings" delta="—" valueClass="text-g-stale" valueSr="" />);
    const value = screen.getByTestId('person-card-value');
    expect(value).toHaveTextContent(/^—$/);
    expect(value.className).toMatch(/text-g-stale/);
    expect(screen.getByTestId('person-avatar').querySelector('[data-fresh="none"]')).not.toBeNull();
  });
});

describe('PersonPicker (pills on the other account screens)', () => {
  const rows = [
    { sub: { id: 'sub_1' }, instance: { subdomain: 'zosia' } },
    { sub: { id: 'sub_2' }, instance: { subdomain: 'mama' } },
  ];

  it('keeps the names as the accessible names and adds the person avatar as a decoration', async () => {
    const user = userEvent.setup();
    const pick = vi.fn();
    render(<PersonPicker label="Osoby" rows={rows as never} picked={rows[0] as never} pick={pick} />);
    expect(screen.getByRole('group', { name: 'Osoby' })).toBeInTheDocument();
    const zosia = screen.getByRole('button', { name: 'Zosia' });
    const mama = screen.getByRole('button', { name: 'Mama' });
    expect(zosia).toHaveAttribute('aria-pressed', 'true');
    expect(mama).toHaveAttribute('aria-pressed', 'false');
    expect(within(zosia).getByTestId('person-avatar')).toHaveAttribute('data-tone', String(personTone('zosia')));
    expect(within(mama).getByTestId('person-avatar')).toHaveAttribute('data-tone', String(personTone('mama')));
    await user.click(mama);
    expect(pick).toHaveBeenCalledWith('sub_2');
  });

  it('is not shown for a single person', () => {
    const { container } = render(<PersonPicker label="Osoby" rows={rows.slice(0, 1) as never} picked={rows[0] as never} pick={() => undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
