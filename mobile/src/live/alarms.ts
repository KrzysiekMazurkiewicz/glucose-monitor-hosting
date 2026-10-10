import { api } from '@/api/client';
import type { AppDeviceDto } from '@/api/dto';
import { liveNative, type AlarmNativeStatus, type LiveNative } from '../../modules/glucose-live';
import { ensureNotificationPermission, syncPushToken } from './live';

/*
 * Alarmy na tym telefonie (plan-mobile.md A4/A5): włączenie (PUT /v1/app/device {alarmsEnabled}; serwer zakłada kanał push właściciela, a telefon staje się
 * jego urządzeniem), alarm testowy tylko na push właściciela (POST /v1/app/device/test-alarm), akcje z ekranu alarmu w aplikacji (POST /v1/app/alerts/{id}/act)
 * i ocena „czy ten telefon zadzwoni”. Same alarmy (dźwięk, pełny ekran, przyciski w powiadomieniu) obsługuje moduł natywny: modules/glucose-live (AlarmNotifier).
 */

/** włącza / wyłącza alarmy; przed włączeniem zgoda na powiadomienia i token Firebase na serwerze (bez niego alarm nie ma dokąd iść) */
export async function setPhoneAlarms(on: boolean, native: LiveNative | null = liveNative): Promise<AppDeviceDto> {
  if (on) {
    await ensureNotificationPermission();
    await syncPushToken(native);
  }
  return api<AppDeviceDto>('PUT', '/v1/app/device', { alarmsEnabled: on });
}

export const sendTestAlarm = () => api<{ id: string; queued: boolean }>('POST', '/v1/app/device/test-alarm');

export type AlarmAction = 'ack' | 'snooze' | 'undo';
export const actOnAlarm = (id: string, action: AlarmAction) =>
  api<{ ok: boolean; reason: string; message: string }>('POST', `/v1/app/alerts/${encodeURIComponent(id)}/act`, { action });

/** alarm z wierszem historii na serwerze (alert_log); aktywny alarm bez niego (`live-…`) nie ma na czym zapisać „Zajmuję się” */
export const actionable = (id: string) => /^\d+$/.test(id);

export function alarmNativeStatus(native: LiveNative | null = liveNative): AlarmNativeStatus | null {
  try {
    return native ? native.alarmStatus() : null;
  } catch {
    return null;
  }
}

export type ReadinessKey = 'alarms' | 'push' | 'notif' | 'channel' | 'fsi' | 'dnd' | 'battery';
export interface ReadinessItem {
  key: ReadinessKey;
  ok: boolean;
  /** `false` = tylko ostrzeżenie (nie blokuje dzwonienia w każdej sytuacji) */
  blocking: boolean;
}

/**
 * Czy ten telefon zadzwoni: alarmy włączone na serwerze, token Firebase, zgoda na powiadomienia, kanały alarmów nie wyłączone w systemie, pełny ekran na blokadzie,
 * przebijanie „Nie przeszkadzać” i praca bez oszczędzania baterii. Kolejność = kolejność naprawiania. Bez modułu natywnego (iOS, testy) – tylko stan z serwera.
 */
export function alarmReadiness(device: Pick<AppDeviceDto, 'alarmsEnabled' | 'pushTokenSet'> | undefined, st: AlarmNativeStatus | null, batteryUnrestricted: boolean | null): ReadinessItem[] {
  const out: ReadinessItem[] = [
    { key: 'alarms', ok: !!device?.alarmsEnabled, blocking: true },
    { key: 'push', ok: !!device?.pushTokenSet, blocking: true },
  ];
  if (!st) return out;
  out.push(
    { key: 'notif', ok: st.notificationsAllowed, blocking: true },
    { key: 'channel', ok: st.criticalChannelOn && st.alarmChannelOn, blocking: true },
    { key: 'fsi', ok: st.fullScreenAllowed, blocking: false },
    { key: 'dnd', ok: st.criticalBypassesDnd, blocking: false },
  );
  if (batteryUnrestricted !== null) out.push({ key: 'battery', ok: batteryUnrestricted, blocking: false });
  return out;
}

/** telefon zadzwoni: wszystkie rzeczy blokujące są w porządku */
export const willRing = (items: ReadinessItem[]) => items.every((i) => i.ok || !i.blocking);
