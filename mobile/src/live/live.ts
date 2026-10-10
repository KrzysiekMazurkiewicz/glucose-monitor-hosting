import { PermissionsAndroid, Platform } from 'react-native';
import type { TFunction } from 'i18next';
import { API_URL, api } from '@/api/client';
import type { RuleKey } from '@/domain/people';
import { liveNative, type LiveNative, type LiveNativeStatus } from '../../modules/glucose-live';

/*
 * Cukier na blokadzie i widżet (plan-mobile.md, A9 na Androidzie). Aplikacja prosi serwer o token podglądu `ghl1.` i oddaje go modułowi natywnemu
 * razem z tekstami w języku aplikacji; dalej moduł sam odświeża powiadomienie i widżet (push z Firebase, zapasowy budzik), także przy zamkniętej aplikacji.
 * Wyłączenie i wylogowanie zatrzymują moduł; token podglądu przestaje działać na serwerze razem z telefonem.
 */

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
  });
}

export const localeTag = (language: string) => (language === 'en' ? 'en-GB' : 'pl-PL');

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

/** wyłącza podgląd na telefonie; token na serwerze usuwa, gdy sesja jeszcze działa (przy wylogowaniu zniknie i tak razem z telefonem) */
export async function disableLive(native: LiveNative | null = liveNative, opts: { server?: boolean } = { server: true }): Promise<void> {
  if (!native) return;
  await native.stop();
  if (opts.server) await api('DELETE', '/v1/app/device/live-token').catch(() => undefined);
}

/** przy starcie aplikacji i zmianie języka: teksty modułu w języku aplikacji, odświeżenie, token Firebase */
export async function syncLive(tr: TFunction, language: string, native: LiveNative | null = liveNative): Promise<void> {
  if (!native) return;
  const st = liveStatus(native);
  if (!st?.enabled) return;
  await native.updateStrings(nativeStrings(tr), localeTag(language));
  await syncPushToken(native);
}

/** token Firebase telefonu do serwera (PUT /v1/app/device); bez Firebase w wersji – nic */
export async function syncPushToken(native: LiveNative | null = liveNative): Promise<void> {
  if (!native) return;
  const token = await native.getPushToken().catch(() => null);
  if (token) await api('PUT', '/v1/app/device', { pushToken: token }).catch(() => undefined);
}
