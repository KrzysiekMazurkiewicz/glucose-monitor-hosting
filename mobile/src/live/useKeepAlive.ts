import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { liveNative, type LiveNativeStatus } from '../../modules/glucose-live';
import { liveStatus } from './live';

/*
 * Ochrona cukru na blokadzie przed usypianiem przez Androida: zgoda na powiadomienia, praca bez oszczędzania baterii i wyłączone
 * „Wstrzymaj aktywność aplikacji, jeśli nie jest używana” (po kilku miesiącach bez otwierania Android odbiera zgody, a push w tle nie liczy się
 * jako używanie). Stan zmienia się w ustawieniach systemu, więc odświeżamy go po powrocie do aplikacji i co kilka sekund.
 */

export type UnusedState = 'enabled' | 'disabled' | 'unavailable';

export interface KeepAlive {
  status: LiveNativeStatus | null;
  unused: UnusedState;
  reload: () => void;
}

export function useKeepAlive(pollMs = 5_000): KeepAlive {
  const [status, setStatus] = useState(() => liveStatus());
  const [unused, setUnused] = useState<UnusedState>('unavailable');
  const refreshUnused = useCallback(() => {
    void liveNative
      ?.unusedAppRestrictions()
      .then(setUnused)
      .catch(() => setUnused('unavailable'));
  }, []);
  const reload = useCallback(() => {
    setStatus(liveStatus());
    refreshUnused();
  }, [refreshUnused]);
  useEffect(() => {
    // stan zgód jest już świeży z useState; tu tylko asynchroniczne „wstrzymywanie nieużywanej aplikacji”
    refreshUnused();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') reload();
    });
    const id = pollMs ? setInterval(reload, pollMs) : undefined;
    return () => {
      sub.remove();
      if (id) clearInterval(id);
    };
  }, [reload, refreshUnused, pollMs]);
  return { status, unused, reload };
}

/** czy telefon może uśpić włączony podgląd: brak zgody na powiadomienia, oszczędzanie baterii albo wstrzymywanie nieużywanej aplikacji */
export function sleepRisk(k: Pick<KeepAlive, 'status' | 'unused'>): boolean {
  if (!k.status?.enabled) return false;
  return !k.status.notificationsAllowed || !k.status.batteryUnrestricted || k.unused === 'enabled';
}
