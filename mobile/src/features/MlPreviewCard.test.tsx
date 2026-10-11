import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import type { MlPreviewItemDto, MlPreviewsDto } from '@/api/dto';
import type { Person } from '@/domain/people';
import i18n from '@/i18n';
import { ML_STALE_MS, MlPreviewView } from './MlPreviewCard';

jest.mock('@/api/client', () => {
  class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return { API_URL: 'https://app.glucarehub.com', api: jest.fn(), ApiError };
});
// SwitchRow pochodzi z settingsParts, który importuje expo-router (karta nie nawiguje)
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined), deleteItemAsync: jest.fn(async () => undefined) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const client = require('@/api/client') as { api: jest.Mock; ApiError: new (status: number, code: string, message: string) => Error };

const now = new Date(2026, 9, 11, 16, 40).getTime();
const t = new Date(2026, 9, 11, 16, 35).getTime();

const person = (units: Person['units'] = 'mg/dl'): Person => ({
  id: 'sub-1', name: 'Zosia', units, readings: [], loop: null, device: null, stats14: null, events: [], plan: null,
});

const item = (over: Partial<MlPreviewItemDto> = {}): MlPreviewItemDto => ({
  subscriptionId: 'sub-1',
  enabled: true,
  at: new Date(now - 2 * 60_000).toISOString(),
  preview: {
    ok: true, t, cgm: 104, noc: false, prog: 62, ponizej_progu: false, model: 'A-test',
    prognoza: { '30': { p10: 82.5, p50: 98.1, p90: 113.4 }, '60': { p10: 70.2, p50: 95, p90: 121.7 } },
  },
  ...over,
});

/** bez sprzątania pamięci zapytań (gcTime: Infinity): inaczej licznik 5 min trzyma proces Jesta po testach */
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const wrap = (qc: QueryClient, ui: ReactElement) => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;

async function renderWith(ui: ReactElement, data?: MlPreviewsDto) {
  const qc = newClient();
  if (data) qc.setQueryData(['live', 'ml-preview'], data);
  const r = await render(wrap(qc, ui));
  return { qc, rerender: (next: ReactElement) => r.rerender(wrap(qc, next)) };
}

/** twarda spacja między liczbą a jednostką, jak w katalogach */
const N = '\u00a0';

describe('MlPreviewView', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('pl');
  });
  beforeEach(() => client.api.mockReset());

  it('cukier za 30 i 60 min z zakresem, odczyt, z którego liczy, brak ostrzeżenia i zastrzeżenie', async () => {
    await renderWith(<MlPreviewView person={person()} item={item()} now={now} />);
    expect(screen.getByText('Prognoza AI')).toBeTruthy();
    expect(screen.getByText('98')).toBeTruthy();
    expect(screen.getByText('(83–113)')).toBeTruthy();
    expect(screen.getByText('95')).toBeTruthy();
    expect(screen.getByText('(70–122)')).toBeTruthy();
    expect(screen.getByLabelText(`Za 30${N}min: około 98${N}mg/dl, zakres od 83 do 113`)).toBeTruthy();
    expect(screen.getByText(`Z odczytu 104${N}mg/dl o 16:35`)).toBeTruthy();
    expect(screen.getByText(`Model nie ostrzega: za 30${N}min cukier nie powinien spaść poniżej 62${N}mg/dl.`)).toBeTruthy();
    expect(screen.getByText(/^Eksperyment: model uczony na danych jednej osoby/)).toBeTruthy();
    expect(screen.queryByText(/Ostatnia prognoza/)).toBeNull();
  });

  it('ostrzeżenie modelu i wartości w mmol/l osoby', async () => {
    const it = item();
    await renderWith(<MlPreviewView person={person('mmol')} item={{ ...it, preview: { ...it.preview!, ponizej_progu: true } }} now={now} />);
    expect(screen.getByText('5,4')).toBeTruthy();
    expect(screen.getByText('(4,6–6,3)')).toBeTruthy();
    expect(screen.getByText(`Model ostrzegłby teraz: za 30${N}min cukier może być poniżej 3,4${N}mmol/l.`)).toBeTruthy();
  });

  it('bez prognozy: powód po ludzku, pierwsza prognoza w drodze, stary wynik z ostrzeżeniem', async () => {
    const { rerender } = await renderWith(<MlPreviewView person={person()} item={item({ preview: { ok: false, t, powod: 'brak świeżego odczytu CGM' } })} now={now} />);
    expect(screen.getByText('Brak prognozy: brak świeżego odczytu z sensora.')).toBeTruthy();
    await rerender(<MlPreviewView person={person()} item={item({ preview: { ok: false, powod: 'serwis modelu: HTTP 422' } })} now={now} />);
    expect(screen.getByText('Brak prognozy: serwis modelu nie odpowiada.')).toBeTruthy();
    await rerender(<MlPreviewView person={person()} item={item({ preview: { ok: false, powod: 'Nightscout niedostępny' } })} now={now} />);
    expect(screen.getByText('Brak prognozy: serwer nie może odczytać Nightscouta.')).toBeTruthy();
    await rerender(<MlPreviewView person={person()} item={item({ preview: null, at: null })} now={now} />);
    expect(screen.getByText('Pierwsza prognoza pojawi się w ciągu kilku minut.')).toBeTruthy();
    await rerender(<MlPreviewView person={person()} item={item({ at: new Date(now - ML_STALE_MS - 5 * 60_000).toISOString() })} now={now} />);
    expect(screen.getByText(`Ostatnia prognoza 20${N}min temu. Serwer jej teraz nie odświeża.`)).toBeTruthy();
    await rerender(<MlPreviewView person={person()} item={item({ enabled: false, preview: null, at: null })} now={now} />);
    expect(screen.queryByText('Pierwsza prognoza pojawi się w ciągu kilku minut.')).toBeNull();
    expect(screen.queryByText(/^Brak prognozy/)).toBeNull();
  });

  it('przełącznik zapisuje ustawienie osoby na serwerze i podmienia je w pamięci; błąd serwera widać na karcie', async () => {
    const off = item({ enabled: false, preview: null, at: null });
    const { qc } = await renderWith(<MlPreviewView person={person()} item={off} now={now} />, { available: true, serverTime: new Date(now).toISOString(), items: [off] });
    client.api.mockResolvedValueOnce({ ...off, enabled: true });
    await act(async () => {
      fireEvent(screen.getByLabelText('Prognoza AI dla tej osoby'), 'valueChange', true);
    });
    expect(client.api).toHaveBeenCalledWith('PUT', '/v1/me/ml-preview/sub-1', { enabled: true });
    expect(qc.getQueryData<MlPreviewsDto>(['live', 'ml-preview'])?.items[0]?.enabled).toBe(true);

    client.api.mockRejectedValueOnce(new client.ApiError(403, 'ml_preview_unavailable', 'no'));
    await act(async () => {
      fireEvent(screen.getByLabelText('Prognoza AI dla tej osoby'), 'valueChange', true);
    });
    expect(screen.getByText('Nie udało się zmienić ustawienia (ml_preview_unavailable).')).toBeTruthy();
  });
});
