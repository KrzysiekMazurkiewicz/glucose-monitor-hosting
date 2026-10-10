import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/api/client';
import { actOnAlarm, type AlarmAction } from './alarms';

/*
 * „Zajmuję się” / „Drzemka” / „Cofnij” z ekranów aplikacji (Alarmy, ekran alarmu): POST /v1/app/alerts/{id}/act, potem świeża lista alarmów.
 * `result` – komunikat serwera w języku konta („Zapisane: zajmujesz się tym…”) albo błąd sieci / serwera z kodem.
 */
export function useAlarmAction() {
  const { t: tr } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; action: AlarmAction } | null>(null);
  const run = async (id: string, action: AlarmAction) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await actOnAlarm(id, action);
      setResult({ ok: r.ok, text: r.message, action });
      await qc.invalidateQueries({ queryKey: ['live', 'alerts'] });
    } catch (e) {
      setResult({ ok: false, text: tr('alarms.actFailed', { code: e instanceof ApiError ? e.code : 'error' }), action });
    } finally {
      setBusy(false);
    }
  };
  return { busy, result, run, clear: () => setResult(null) };
}
