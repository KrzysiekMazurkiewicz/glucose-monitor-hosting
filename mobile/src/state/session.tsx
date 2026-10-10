import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/*
 * Who uses this phone and the state of the sample alarm. A1 works on sample data only: nothing here talks to the
 * server yet. Sign-in (A2) and pairing (A7) will replace the in-memory mode with device sessions from the backend.
 */

export type Mode = 'none' | 'owner' | 'caregiver';
export type AlarmState = 'open' | 'acked' | 'snoozed';

interface Session {
  mode: Mode;
  signInOwner: () => void;
  pairCaregiver: () => void;
  signOut: () => void;
  alarm: AlarmState;
  /** when this phone pressed "On it" or "Snooze" (epoch ms) */
  alarmActedAt: number | null;
  ack: () => void;
  snooze: () => void;
  undo: () => void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>('none');
  const [alarm, setAlarm] = useState<AlarmState>('open');
  const [alarmActedAt, setAlarmActedAt] = useState<number | null>(null);
  const value = useMemo<Session>(
    () => ({
      mode,
      signInOwner: () => setMode('owner'),
      pairCaregiver: () => setMode('caregiver'),
      signOut: () => {
        setMode('none');
        setAlarm('open');
        setAlarmActedAt(null);
      },
      alarm,
      alarmActedAt,
      ack: () => {
        setAlarm('acked');
        setAlarmActedAt(Date.now());
      },
      snooze: () => {
        setAlarm('snoozed');
        setAlarmActedAt(Date.now());
      },
      undo: () => {
        setAlarm('open');
        setAlarmActedAt(null);
      },
    }),
    [mode, alarm, alarmActedAt],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
