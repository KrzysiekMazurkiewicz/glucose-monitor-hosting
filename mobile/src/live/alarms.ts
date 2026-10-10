import { api } from '@/api/client';
import type { AlertRule, AppDeviceDto, LastTestDto } from '@/api/dto';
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

export type AlarmAction = 'ack' | 'snooze' | 'undo' | 'mute';

/**
 * „Wycisz ten alarm” (do końca epizodu: bez powtórzeń i eskalacji, kolejny epizod dzwoni od nowa) – tylko alarmy z przyciskami poza bardzo niskim cukrem
 * i brakiem danych (tam „Zajmuję się” celowo wygasa po 30 min; serwer odrzuca `not_mutable`). Wyciszony „niski” nie ucisza „bardzo niskiego”.
 */
const MUTABLE: ReadonlySet<AlertRule> = new Set<AlertRule>(['low', 'high', 'fast_drop', 'loop_stale']);
export const muteAllowed = (rule: AlertRule) => MUTABLE.has(rule);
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

/** test, który po tylu minutach nadal nie dotarł (`sent`, `queued`), uznajemy za niedoręczony */
export const TEST_LATE_MS = 3 * 60_000;

/**
 * Wynik ostatniego alarmu testowego na tym telefonie (GET /v1/app/device → `lastTest`; właściciel 10.10.2026: wynik ma zostać po ponownym wejściu na ekran).
 * `pending` = jeszcze w drodze: ekran odpytuje serwer co kilka sekund. Klucze tekstów `check.test.*`, `at` / `doneAt` do godziny w tekście.
 */
export function testState(t: LastTestDto | null | undefined, now: number): { tone: 'ok' | 'warn' | 'bad'; key: string; at: number; doneAt: number; pending: boolean } | null {
  if (!t) return null;
  const at = Date.parse(t.at);
  const doneAt = Date.parse(t.updatedAt);
  const late = now - at > TEST_LATE_MS;
  switch (t.status) {
    case 'delivered':
      return { tone: 'ok', key: 'check.test.delivered', at, doneAt, pending: false };
    case 'confirmed':
      return { tone: 'ok', key: 'check.test.confirmed', at, doneAt, pending: false };
    case 'queued':
    case 'sent':
      return late
        ? { tone: 'bad', key: 'check.test.late', at, doneAt, pending: false }
        : { tone: 'warn', key: t.status === 'queued' ? 'check.test.queued' : 'check.test.waiting', at, doneAt, pending: true };
    default:
      return { tone: 'bad', key: 'check.test.missed', at, doneAt, pending: false };
  }
}
