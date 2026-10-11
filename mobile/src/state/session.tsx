import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { disableLive } from '@/live/live';
import { liveNative } from '../../modules/glucose-live';
import { apiConfigured, login as apiLogin, logout as apiLogout, onSessionLost, pair as apiPair, restore } from '@/api/client';

/*
 * Who uses this phone and where the data comes from.
 *  - `live`: the server (A2) – the owner signed in with the password, or a caregiver's phone connected with a code from the family (B8: second parent,
 *    grandmother; its screens read /v1/care/*); real persons, glucose, alarms and rota.
 *  - `demo`: the sample family (A1) – the "preview" button, and the only mode of a build without EXPO_PUBLIC_API_URL.
 * The sample alarm state (On it / Snooze) is kept here too.
 */

export type Mode = 'none' | 'owner' | 'caregiver';
export type Source = 'demo' | 'live';
export type AlarmState = 'open' | 'acked' | 'snoozed';

interface Session {
  /** restoring a saved sign-in is done (screens wait for it) */
  ready: boolean;
  mode: Mode;
  source: Source;
  /** the server signed this phone out (reuse of an old token, removed in the panel, account deleted): the welcome screen says so */
  sessionLost: boolean;
  /** owner with the server; throws ApiError (invalid_credentials, email_not_verified, network, …) */
  signInLive: (email: string, password: string) => Promise<void>;
  /** sample family as the owner */
  signInOwner: () => void;
  /** sample family as a caregiver */
  pairCaregiver: () => void;
  /** a caregiver's phone with the server (code from the family); throws ApiError (pairing_code_invalid, caregiver_phone_limit, network, …) */
  pairLive: (code: string) => Promise<void>;
  signOut: () => Promise<void>;
  alarm: AlarmState;
  /** when this phone pressed "On it" or "Snooze" (epoch ms) */
  alarmActedAt: number | null;
  ack: () => void;
  snooze: () => void;
  undo: () => void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [ready, setReady] = useState(!apiConfigured);
  const [mode, setMode] = useState<Mode>('none');
  const [source, setSource] = useState<Source>('demo');
  const [sessionLost, setSessionLost] = useState(false);
  const [alarm, setAlarm] = useState<AlarmState>('open');
  const [alarmActedAt, setAlarmActedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!apiConfigured) return;
    let alive = true;
    void restore()
      .then((role) => {
        if (alive && role) {
          setMode(role);
          setSource('live');
        }
      })
      .finally(() => alive && setReady(true));
    const off = onSessionLost(() => {
      // data of the signed-out account must not show up for the next sign-in; the lock-screen view stops (its token died with the phone) and the alarms
      // on the screen go (their buttons would still act for the family up to 48 h)
      qc.removeQueries({ queryKey: ['live'] });
      void disableLive(undefined, { server: false, forget: true }).catch(() => undefined);
      liveNative?.clearAlarms();
      setMode('none');
      setSource('demo');
      setSessionLost(true);
    });
    return () => {
      alive = false;
      off();
    };
  }, [qc]);

  const value = useMemo<Session>(() => {
    const resetAlarm = () => {
      setAlarm('open');
      setAlarmActedAt(null);
    };
    return {
      ready,
      mode,
      source,
      sessionLost,
      signInLive: async (email, password) => {
        await apiLogin(email.trim(), password);
        qc.removeQueries({ queryKey: ['live'] });
        setSessionLost(false);
        setSource('live');
        setMode('owner');
      },
      signInOwner: () => {
        setSessionLost(false);
        setSource('demo');
        setMode('owner');
      },
      pairCaregiver: () => {
        setSessionLost(false);
        setSource('demo');
        setMode('caregiver');
      },
      pairLive: async (code) => {
        await apiPair(code);
        qc.removeQueries({ queryKey: ['live'] });
        setSessionLost(false);
        setSource('live');
        setMode('caregiver');
      },
      signOut: async () => {
        if (source === 'live') {
          // the lock-screen view first: removing its token needs the session that the logout ends; then the alarms on the screen go
          await disableLive(undefined, { server: true, forget: true }).catch(() => undefined);
          await apiLogout().catch(() => undefined);
          liveNative?.clearAlarms();
        }
        qc.removeQueries({ queryKey: ['live'] });
        setMode('none');
        setSource('demo');
        resetAlarm();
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
      undo: resetAlarm,
    };
  }, [qc, ready, mode, source, sessionLost, alarm, alarmActedAt]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
