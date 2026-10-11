import { PermissionsAndroid, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import type { TFunction } from 'i18next';
import { API_URL, api } from '@/api/client';
import type { RuleKey } from '@/domain/people';
import { localeTagOf } from '@/i18n/languages';
import { liveNative, type LiveNative, type LiveNativeStatus } from '../../modules/glucose-live';

/*
 * Cukier na blokadzie i widżet (plan-mobile.md, A9 na Androidzie). Aplikacja prosi serwer o token podglądu `ghl1.` i oddaje go modułowi natywnemu
 * razem z tekstami w języku aplikacji; dalej moduł sam odświeża powiadomienie i widżet (push z Firebase, zapasowy budzik), także przy zamkniętej aplikacji.
 * Wyłączenie i wylogowanie zatrzymują moduł; token podglądu przestaje działać na serwerze razem z telefonem.
 */

/** podgląd zaproponowany (i włączony) na tym telefonie przy tym zalogowaniu; wyłączenie w Ustawieniach go nie kasuje, wylogowanie tak */
const OFFERED_KEY = 'gh.liveOffered';
let offering = false;

const RULES: RuleKey[] = ['urgent_low', 'no_data', 'low', 'fast_drop', 'high', 'loop_stale', 'sensor_ending', 'phone_battery'];

/** teksty dla modułu natywnego (LiveStrings w LiveModel.kt): {n} i {who} wstawia moduł */
export function nativeStrings(tr: TFunction): string {
  const rules: Record<string, string> = {};
  for (const r of RULES) rules[r] = tr(`rule.${r}`);
  return JSON.stringify({
    channelName: tr('liveView.channelName'),
    channelDescription: tr('liveView.channelDescription'),
    justNow: tr('common.justNow'),
    minAgo: tr('common.minAgo', { n: '{n}' }),
    hoursAgo: tr('common.hAgo', { n: '{n}' }),
    noNewData: tr('liveView.noNewData', { n: '{n}' }),
    noReadings: tr('liveView.noReadings'),
    offline: tr('liveView.offline'),
    signedOut: tr('liveView.signedOut'),
    loading: tr('live.loading'),
    widgetOff: tr('liveView.widgetOff'),
    per5: tr('liveView.per5'),
    rules,
    ackedBy: tr('liveView.ackedBy', { who: '{who}' }),
    testChannelName: tr('liveView.testChannelName'),
    testTitle: tr('liveView.testTitle'),
    testText: tr('liveView.testText'),
    alarmCriticalChannel: tr('liveView.alarmCriticalChannel'),
    alarmChannel: tr('liveView.alarmChannel'),
    reminderChannel: tr('liveView.reminderChannel'),
    updateChannel: tr('liveView.updateChannel'),
    alarmLabel: tr('liveView.alarmLabel'),
    alarmTestLabel: tr('liveView.alarmTestLabel'),
    alarmSilence: tr('liveView.alarmSilence'),
    alarmMuteHint: tr('liveView.alarmMuteHint'),
    alarmOpenApp: tr('liveView.alarmOpenApp'),
    alarmClose: tr('liveView.alarmClose'),
    alarmSending: tr('liveView.alarmSending'),
    alarmFailed: tr('liveView.alarmFailed'),
  });
}

export const localeTag = (language: string) => localeTagOf(language);

export const liveSupported = () => !!liveNative;

export function liveStatus(native: LiveNative | null = liveNative): LiveNativeStatus | null {
  try {
    return native ? native.status() : null;
  } catch {
    return null;
  }
}

/** Android 13+: zgoda na powiadomienia (bez niej zostaje sam widżet); true = jest */
export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  if (typeof Platform.Version === 'number' && Platform.Version < 33) return true;
  const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  if (await PermissionsAndroid.check(perm)) return true;
  return (await PermissionsAndroid.request(perm)) === PermissionsAndroid.RESULTS.GRANTED;
}

/**
 * Włącza podgląd: zgoda na powiadomienia, token podglądu z serwera, start modułu, token Firebase do serwera.
 * Bez modułu (iOS, testy) nic nie robi i zwraca false.
 */
export async function enableLive(tr: TFunction, language: string, native: LiveNative | null = liveNative): Promise<boolean> {
  if (!native) return false;
  await ensureNotificationPermission();
  const { token } = await api<{ token: string }>('POST', '/v1/app/device/live-token');
  await native.start(API_URL, token, nativeStrings(tr), localeTag(language));
  await syncPushToken(native);
  return true;
}

/**
 * Wyłącza podgląd na telefonie; token na serwerze usuwa, gdy sesja jeszcze działa (przy wylogowaniu zniknie i tak razem z telefonem).
 * `forget` (wylogowanie, utrata sesji): po następnym zalogowaniu aplikacja znowu sama zaproponuje podgląd; wyłączenie w Ustawieniach go nie ustawia.
 */
export async function disableLive(native: LiveNative | null = liveNative, opts: { server?: boolean; forget?: boolean } = { server: true }): Promise<void> {
  if (opts.forget) await SecureStore.deleteItemAsync(OFFERED_KEY).catch(() => undefined);
  if (!native) return;
  await native.stop();
  if (opts.server) await api('DELETE', '/v1/app/device/live-token').catch(() => undefined);
}

/**
 * Przy starcie aplikacji z sesją, po zalogowaniu i przy zmianie języka: włączony podgląd dostaje teksty w języku aplikacji i token Firebase;
 * niewłączony jest proponowany raz na zalogowanie (zgoda na powiadomienia, potem pytanie o pracę bez oszczędzania baterii) – także po aktualizacji
 * z wersji bez podglądu. Wyłączony w Ustawieniach zostaje wyłączony.
 */
export async function syncLive(tr: TFunction, language: string, native: LiveNative | null = liveNative): Promise<void> {
  if (!native) return;
  // teksty modułu zawsze (także test z panelu przy wyłączonym podglądzie ma mówić w języku aplikacji)
  await native.updateStrings(nativeStrings(tr), localeTag(language));
  const st = liveStatus(native);
  if (st?.enabled) {
    await syncPushToken(native);
    return;
  }
  // blokada przed pierwszym await: dwa równoczesne starty (zalogowanie i zmiana języka) nie pytają dwa razy
  if (offering) return;
  offering = true;
  try {
    if (await SecureStore.getItemAsync(OFFERED_KEY)) return;
    await SecureStore.setItemAsync(OFFERED_KEY, '1');
    if (await enableLive(tr, language, native)) native.requestBatteryExemption();
  } finally {
    offering = false;
  }
}

/** token Firebase telefonu i wersja aplikacji do serwera (PUT /v1/app/device; wersja widoczna na liście telefonów); bez Firebase w wersji – nic */
export async function syncPushToken(native: LiveNative | null = liveNative): Promise<void> {
  if (!native) return;
  const token = await native.getPushToken().catch(() => null);
  const appVersion = Constants.expoConfig?.version;
  if (token) await api('PUT', '/v1/app/device', { pushToken: token, ...(appVersion ? { appVersion } : {}) }).catch(() => undefined);
}
