import i18n from '@/i18n';
import type { LiveNative, LiveNativeStatus } from '../../modules/glucose-live';
import { disableLive, enableLive, localeTag, nativeStrings, syncLive } from './live';

jest.mock('@/api/client', () => ({ API_URL: 'https://app.glucarehub.com', api: jest.fn() }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '0.2.1' } } }));
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockStore.delete(k)),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { api } = require('@/api/client') as { api: jest.Mock };

function fakeNative(status: Partial<LiveNativeStatus> = {}, pushToken: string | null = 'fcm-1'): LiveNative & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    start: jest.fn(async (url: string, token: string, _strings: string, locale: string) => void calls.push(`start ${url} ${token} ${locale}`)),
    updateStrings: jest.fn(async (_s: string, locale: string) => void calls.push(`strings ${locale}`)),
    refresh: jest.fn(async () => void calls.push('refresh')),
    stop: jest.fn(async () => void calls.push('stop')),
    status: () => ({ enabled: true, lastError: null, fetchedAt: 0, pushAt: 0, notificationsAllowed: true, batteryUnrestricted: false, widgets: 0, pushAvailable: true, ...status }),
    requestBatteryExemption: jest.fn(() => false),
    openAppSettings: jest.fn(() => true),
    requestPinWidget: jest.fn(() => true),
    getPushToken: jest.fn(async () => pushToken),
    unusedAppRestrictions: jest.fn(async () => 'disabled' as const),
    openUnusedAppSettings: jest.fn(() => true),
    alarmStatus: () => ({ notificationsAllowed: true, criticalChannelOn: true, alarmChannelOn: true, fullScreenAllowed: true, criticalBypassesDnd: false, dndOn: false }),
    openFullScreenSettings: jest.fn(() => true),
    openAlarmChannelSettings: jest.fn(() => true),
    clearAlarms: jest.fn(() => void calls.push('clearAlarms')),
    appLanguage: () => '',
    setAppLanguage: jest.fn(() => true),
    systemLanguage: () => 'pl-PL',
  };
}

beforeEach(() => {
  mockStore.clear();
  api.mockReset();
  api.mockImplementation(async (method: string, path: string) => (method === 'POST' && path === '/v1/app/device/live-token' ? { token: 'ghl1.dev.secret' } : {}));
});

describe('nativeStrings', () => {
  it('teksty modułu w języku aplikacji, z miejscami {n} i {who} dla modułu i nazwami wszystkich reguł', async () => {
    await i18n.changeLanguage('pl');
    const s = JSON.parse(nativeStrings(i18n.t));
    expect(s.minAgo).toContain('{n}');
    expect(s.hoursAgo).toContain('{n}');
    expect(s.noNewData).toContain('{n}');
    expect(s.ackedBy).toContain('{who}');
    expect(s.channelName).toBe('Cukier na żywo');
    expect(Object.keys(s.rules)).toEqual(['urgent_low', 'no_data', 'low', 'fast_drop', 'high', 'loop_stale', 'sensor_ending', 'phone_battery']);
    expect(s.rules.urgent_low).toBe(i18n.t('rule.urgent_low'));
    await i18n.changeLanguage('en');
    expect(JSON.parse(nativeStrings(i18n.t)).channelName).toBe('Live glucose');
    await i18n.changeLanguage('de');
    expect(JSON.parse(nativeStrings(i18n.t)).channelName).toBe('Zucker live');
    await i18n.changeLanguage('pl');
  });

  it('język aplikacji → znacznik języka do liczb (przecinek po polsku)', () => {
    expect(localeTag('pl')).toBe('pl-PL');
    expect(localeTag('en')).toBe('en-GB');
    expect(localeTag('de')).toBe('de-DE');
  });
});

describe('enableLive / disableLive / syncLive', () => {
  it('włączenie: token podglądu z serwera, start modułu z adresem serwera, token Firebase do serwera', async () => {
    const n = fakeNative();
    expect(await enableLive(i18n.t, 'pl', n)).toBe(true);
    expect(api).toHaveBeenCalledWith('POST', '/v1/app/device/live-token');
    expect(n.calls).toEqual(['start https://app.glucarehub.com ghl1.dev.secret pl-PL']);
    expect(api).toHaveBeenCalledWith('PUT', '/v1/app/device', expect.objectContaining({ pushToken: 'fcm-1' }));
  });

  it('bez modułu (iOS, testy) nic nie robi; bez Firebase nie wysyła tokenu push', async () => {
    expect(await enableLive(i18n.t, 'pl', null)).toBe(false);
    expect(api).not.toHaveBeenCalled();
    const n = fakeNative({}, null);
    await enableLive(i18n.t, 'en', n);
    expect(api.mock.calls.map((c) => `${c[0]} ${c[1]}`)).toEqual(['POST /v1/app/device/live-token']);
  });

  it('wyłączenie zatrzymuje moduł i usuwa token na serwerze; po utracie sesji tylko moduł', async () => {
    const n = fakeNative();
    await disableLive(n);
    expect(n.calls).toEqual(['stop']);
    expect(api).toHaveBeenCalledWith('DELETE', '/v1/app/device/live-token');
    api.mockClear();
    await disableLive(n, { server: false });
    expect(api).not.toHaveBeenCalled();
  });

  it('start aplikacji z włączonym podglądem: teksty w języku aplikacji i token Firebase', async () => {
    const on = fakeNative({ enabled: true });
    await syncLive(i18n.t, 'en', on);
    expect(on.calls).toEqual(['strings en-GB']);
    expect(api).toHaveBeenCalledWith('PUT', '/v1/app/device', { pushToken: 'fcm-1', appVersion: '0.2.1' });
  });

  it('niewłączony podgląd: propozycja raz na zalogowanie (też po aktualizacji z wersji bez podglądu), potem pytanie o baterię', async () => {
    const off = fakeNative({ enabled: false });
    await syncLive(i18n.t, 'pl', off);
    // teksty modułu zawsze (powiadomienie testowe z panelu przy wyłączonym podglądzie), potem propozycja
    expect(off.calls).toEqual(['strings pl-PL', 'start https://app.glucarehub.com ghl1.dev.secret pl-PL']);
    expect(off.requestBatteryExemption).toHaveBeenCalledTimes(1);
    // drugi start aplikacji (np. użytkownik wyłączył podgląd w Ustawieniach): bez ponownej propozycji
    await syncLive(i18n.t, 'pl', off);
    expect(off.calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
    // wyłączenie w Ustawieniach nie kasuje propozycji; wylogowanie tak – po następnym zalogowaniu znowu
    await disableLive(off);
    await syncLive(i18n.t, 'pl', off);
    expect(off.calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
    await disableLive(off, { server: true, forget: true });
    await syncLive(i18n.t, 'pl', off);
    expect(off.calls.filter((c) => c.startsWith('start'))).toHaveLength(2);
  });

  it('dwa równoczesne starty nie pytają dwa razy', async () => {
    const off = fakeNative({ enabled: false });
    await Promise.all([syncLive(i18n.t, 'pl', off), syncLive(i18n.t, 'pl', off)]);
    expect(off.calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
  });
});
