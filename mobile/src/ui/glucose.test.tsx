import '@/i18n';
import { render, screen } from '@testing-library/react-native';
import i18n from '@/i18n';
import { samplePeople } from '@/mock/sample';
import { PersonCard } from './glucose';

const now = new Date(2026, 9, 10, 21, 48).getTime();

describe('PersonCard', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('pl');
  });

  it('shows the latest value, the arrow, the level and the age of the reading', async () => {
    const [zosia] = samplePeople(now);
    await render(<PersonCard person={zosia!} now={now} />);
    expect(screen.getByText('Zosia')).toBeTruthy();
    expect(screen.getByText('53')).toBeTruthy();
    expect(screen.getByText('BARDZO NISKI')).toBeTruthy();
    expect(screen.getByText('1 min temu')).toBeTruthy();
  });

  it('greys out a person without new data and says how old the last reading is', async () => {
    const [, kuba] = samplePeople(now);
    const later = now + 30 * 60_000;
    await render(<PersonCard person={kuba!} now={later} />);
    expect(screen.getByText('STARE DANE')).toBeTruthy();
    expect(screen.getByText('Brak nowych danych: ostatni odczyt 34 min temu')).toBeTruthy();
  });

  it('today since midnight (time in range, lowest, highest) and, for the owner, the sensor day and batteries', async () => {
    const [zosia] = samplePeople(now);
    const { rerender } = await render(<PersonCard person={zosia!} now={now} />);
    expect(screen.getByText(/^Dziś: w zakresie \d+% · min \d+ · max \d+$/)).toBeTruthy();
    expect(screen.getByLabelText('Wykres cukru z ostatnich 3 godzin')).toBeTruthy();
    expect(screen.queryByText(/sensor: /)).toBeNull();
    await rerender(<PersonCard person={zosia!} now={now} showLoop />);
    expect(screen.getByText(/^sensor: \d+\. dzień/)).toBeTruthy();
  });

  it('shows the loop line only when asked (owner view)', async () => {
    const [zosia] = samplePeople(now);
    const { rerender } = await render(<PersonCard person={zosia!} now={now} />);
    expect(screen.queryByText(/Pętla AAPS/)).toBeNull();
    await rerender(<PersonCard person={zosia!} now={now} showLoop />);
    expect(screen.getByText(/Pętla AAPS/)).toBeTruthy();
  });
});
