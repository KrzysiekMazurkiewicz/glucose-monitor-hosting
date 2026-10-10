import type { LiveNativeStatus } from '../../modules/glucose-live';
import { sleepRisk } from './useKeepAlive';

const ok: LiveNativeStatus = { enabled: true, lastError: null, fetchedAt: 1, pushAt: 1, notificationsAllowed: true, batteryUnrestricted: true, widgets: 1, pushAvailable: true };

describe('sleepRisk', () => {
  it('włączony podgląd z kompletem zabezpieczeń: bez ryzyka', () => {
    expect(sleepRisk({ status: ok, unused: 'disabled' })).toBe(false);
    expect(sleepRisk({ status: ok, unused: 'unavailable' })).toBe(false); // system bez tej funkcji
  });
  it('brak zgody na powiadomienia, oszczędzanie baterii albo wstrzymywanie nieużywanej aplikacji: ryzyko', () => {
    expect(sleepRisk({ status: { ...ok, notificationsAllowed: false }, unused: 'disabled' })).toBe(true);
    expect(sleepRisk({ status: { ...ok, batteryUnrestricted: false }, unused: 'disabled' })).toBe(true);
    expect(sleepRisk({ status: ok, unused: 'enabled' })).toBe(true);
  });
  it('podgląd wyłączony albo bez modułu: nic nie pokazujemy', () => {
    expect(sleepRisk({ status: { ...ok, enabled: false, batteryUnrestricted: false }, unused: 'enabled' })).toBe(false);
    expect(sleepRisk({ status: null, unused: 'enabled' })).toBe(false);
  });
});
