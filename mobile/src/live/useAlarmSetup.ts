import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useThisDevice } from '@/data/hooks';
import { alarmNativeStatus, alarmReadiness, willRing, type ReadinessItem } from './alarms';
import { useKeepAlive } from './useKeepAlive';

/*
 * Stan „czy ten telefon zadzwoni” dla karty w Ustawieniach, ekranu „Czy ten telefon Cię obudzi?” i Dziś: serwer (alarmy włączone, token Firebase) i telefon
 * (zgody, kanały, pełny ekran, „Nie przeszkadzać”, bateria). Ustawienia systemu zmieniają się poza aplikacją: odświeżanie po powrocie i co kilka sekund.
 */
export function useAlarmSetup(pollMs = 5_000) {
  const device = useThisDevice();
  const keep = useKeepAlive(pollMs);
  const { reload: keepReload } = keep;
  const { refetch } = device;
  const [status, setStatus] = useState(() => alarmNativeStatus());
  const reload = useCallback(() => {
    setStatus(alarmNativeStatus());
    keepReload();
  }, [keepReload]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        setStatus(alarmNativeStatus());
        void refetch();
      }
    });
    const id = pollMs ? setInterval(() => setStatus(alarmNativeStatus()), pollMs) : undefined;
    return () => {
      sub.remove();
      if (id) clearInterval(id);
    };
  }, [pollMs, refetch]);
  const items: ReadinessItem[] = alarmReadiness(device.data, status, keep.status ? keep.status.batteryUnrestricted : null);
  return { device, status, items, ready: willRing(items), reload };
}
