import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/*
 * Natywny moduł podglądu cukru na Androidzie (stałe powiadomienie, liczba w pasku stanu, widżet): android/src/main/java/expo/modules/glucoselive.
 * Na innych platformach i w testach Jest modułu nie ma – wtedy `liveNative` jest null, a aplikacja ten podgląd pomija.
 */

export interface LiveNativeStatus {
  enabled: boolean;
  /** null, `offline` (serwer nie odpowiada) albo `signed_out` (serwer odrzucił token podglądu) */
  lastError: string | null;
  fetchedAt: number;
  pushAt: number;
  notificationsAllowed: boolean;
  batteryUnrestricted: boolean;
  widgets: number;
  /** wersja zbudowana z Firebase (google-services.json) */
  pushAvailable: boolean;
}

/** czy telefon zadzwoni przy alarmie (A4/A5) */
export interface AlarmNativeStatus {
  notificationsAllowed: boolean;
  /** kanały alarmów nie zostały wyłączone w ustawieniach systemu */
  criticalChannelOn: boolean;
  alarmChannelOn: boolean;
  /** pełny ekran alarmu na zablokowanym telefonie (Android 14+ – osobna zgoda) */
  fullScreenAllowed: boolean;
  /** kanał alarmów krytycznych ma „Ignoruj Nie przeszkadzać” */
  criticalBypassesDnd: boolean;
  /** „Nie przeszkadzać” jest teraz włączone */
  dndOn: boolean;
}

export interface LiveNative {
  start(apiUrl: string, token: string, strings: string, locale: string): Promise<void>;
  updateStrings(strings: string, locale: string): Promise<void>;
  refresh(): Promise<void>;
  stop(): Promise<void>;
  status(): LiveNativeStatus;
  requestBatteryExemption(): boolean;
  openAppSettings(): boolean;
  requestPinWidget(): boolean;
  getPushToken(): Promise<string | null>;
  /** „Wstrzymaj aktywność aplikacji, jeśli nie jest używana” */
  unusedAppRestrictions(): Promise<'enabled' | 'disabled' | 'unavailable'>;
  openUnusedAppSettings(): boolean;
  alarmStatus(): AlarmNativeStatus;
  openFullScreenSettings(): boolean;
  openAlarmChannelSettings(): boolean;
  /** wylogowanie albo odłączenie telefonu: alarmy znikają z ekranu i przestają dzwonić */
  clearAlarms(): void;
  /** język aplikacji w systemie (Android 13+): "" = jak telefon, null = starszy Android (wybór trzyma aplikacja) */
  appLanguage(): string | null;
  /** ustawia język aplikacji w systemie ("" = jak telefon); false na Androidzie < 13 */
  setAppLanguage(tag: string): boolean;
  /** język telefonu, niezależnie od języka aplikacji (np. „pl-PL”) */
  systemLanguage(): string;
}

export const liveNative: LiveNative | null = Platform.OS === 'android' ? requireOptionalNativeModule<LiveNative>('GlucoseLive') : null;
