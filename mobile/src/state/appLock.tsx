import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

/*
 * Blokada aplikacji odciskiem palca (E13, polecenie właściciela 10.10.2026: „wejście na odcisk palca”). Opcjonalna, domyślnie wyłączona. Zamyka ekrany aplikacji
 * (cukier, historia, ustawienia) po starcie i po powrocie z tła dłuższym niż minuta; awaryjnie PIN / wzór telefonu. Nie blokuje alarmów: dzwonienie,
 * pełny ekran alarmu, przyciski „Zajmuję się” / „Wycisz” i cukier na blokadzie działają w module natywnym, poza tą blokadą.
 */

const KEY = 'gh.appLock';
/** krótkie wyjście (podgląd SMS-a, zmiana aplikacji) nie zamyka; dłuższe tak */
export const LOCK_GRACE_MS = 60_000;

/** po powrocie do aplikacji: zamknąć? (`backgroundAt` = kiedy aplikacja zeszła w tło, null = nie schodziła) */
export function shouldLock(enabled: boolean, backgroundAt: number | null, now: number): boolean {
  return enabled && backgroundAt !== null && now - backgroundAt > LOCK_GRACE_MS;
}

export type LockSetupResult = 'ok' | 'not_enrolled' | 'cancelled';

interface AppLock {
  /** odczyt ustawienia skończony (do tego czasu ekrany są zakryte) */
  ready: boolean;
  enabled: boolean;
  locked: boolean;
  unlock: () => Promise<boolean>;
  /** włączenie wymaga jednego udanego odblokowania (żeby nie zamknąć się bez odcisku); wyłączenie od razu */
  setEnabled: (on: boolean) => Promise<LockSetupResult>;
}

const LockContext = createContext<AppLock | null>(null);

async function authenticate(prompt: string, cancel: string): Promise<boolean> {
  try {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: prompt, cancelLabel: cancel, disableDeviceFallback: false });
    return r.success;
  } catch {
    return false;
  }
}

export function AppLockProvider({ children, prompt, cancel }: { children: ReactNode; prompt: string; cancel: string }) {
  const [ready, setReady] = useState(false);
  const [enabled, setEnabledState] = useState(false);
  const [locked, setLocked] = useState(false);
  const backgroundAt = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    void SecureStore.getItemAsync(KEY)
      .then((v) => {
        if (!alive) return;
        setEnabledState(v === '1');
        setLocked(v === '1');
      })
      .catch(() => undefined)
      .finally(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') backgroundAt.current = Date.now();
      else if (s === 'active') {
        if (shouldLock(enabled, backgroundAt.current, Date.now())) setLocked(true);
        backgroundAt.current = null;
      }
    });
    return () => sub.remove();
  }, [enabled]);

  const unlock = useCallback(async () => {
    const ok = await authenticate(prompt, cancel);
    if (ok) setLocked(false);
    return ok;
  }, [prompt, cancel]);

  const setEnabled = useCallback(
    async (on: boolean): Promise<LockSetupResult> => {
      if (on) {
        // wystarczy blokada ekranu telefonu (PIN, wzór, hasło) – odcisk palca albo twarz, gdy są; bez żadnej nie ma czym odblokować
        if ((await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return 'not_enrolled';
        if (!(await authenticate(prompt, cancel))) return 'cancelled';
      }
      await SecureStore.setItemAsync(KEY, on ? '1' : '0');
      setEnabledState(on);
      setLocked(false);
      return 'ok';
    },
    [prompt, cancel],
  );

  const value = useMemo(() => ({ ready, enabled, locked, unlock, setEnabled }), [ready, enabled, locked, unlock, setEnabled]);
  return <LockContext.Provider value={value}>{children}</LockContext.Provider>;
}

export function useAppLock(): AppLock {
  const v = useContext(LockContext);
  if (!v) throw new Error('useAppLock outside AppLockProvider');
  return v;
}
