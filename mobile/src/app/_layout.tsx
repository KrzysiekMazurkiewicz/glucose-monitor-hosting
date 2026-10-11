import { followSystemLanguage } from '@/i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { Lock } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { router, Stack } from 'expo-router';
import { useLocales } from 'expo-localization';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
  useFonts,
} from '@expo-google-fonts/plus-jakarta-sans';
import { AppearanceProvider } from '@/state/appearance';
import { AppLockProvider, useAppLock } from '@/state/appLock';
import { Button, Txt } from '@/ui/primitives';
import { SessionProvider, useSession } from '@/state/session';
import { useTheme } from '@/ui/theme';
import { syncLive } from '@/live/live';
import { liveNative } from '../../modules/glucose-live';

void SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

export default function RootLayout() {
  const [loaded] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
  });
  useEffect(() => {
    if (loaded) void SplashScreen.hideAsync();
  }, [loaded]);
  if (!loaded) return null;
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AppearanceProvider>
          <SessionProvider>
            <Navigation />
          </SessionProvider>
        </AppearanceProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

function Navigation() {
  const t = useTheme();
  const { sessionLost, source } = useSession();
  const { t: tr, i18n } = useTranslation();
  const locales = useLocales();
  useEffect(() => {
    if (sessionLost) router.replace('/');
  }, [sessionLost]);
  // język telefonu albo aplikacji zmieniony w ustawieniach systemu: aplikacja mówi nim od razu, bez ponownego uruchomienia
  useEffect(() => {
    followSystemLanguage();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') followSystemLanguage();
    });
    return () => sub.remove();
  }, [locales]);
  // cukier na blokadzie: teksty w języku aplikacji i token Firebase przy starcie i zmianie języka, świeże dane po powrocie do aplikacji
  useEffect(() => {
    if (source !== 'live') return;
    void syncLive(tr, i18n.language).catch(() => undefined);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void liveNative?.refresh().catch(() => undefined);
    });
    return () => sub.remove();
  }, [source, tr, i18n.language]);
  return (
    <AppLockProvider prompt={tr('lock.prompt')} cancel={tr('common.cancel')}>
      <StatusBar style={t.scheme === 'dark' ? 'light' : 'dark'} />
      <BehindLock>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.background }, animation: 'slide_from_right' }}>
          <Stack.Screen name="alarm/[id]" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
        </Stack>
      </BehindLock>
      <LockOverlay />
    </AppLockProvider>
  );
}

/** ekrany pod zasłoną blokady: niewidoczne także dla czytnika ekranu (TalkBack przeczytałby cukier spod zasłony) */
function BehindLock({ children }: { children: ReactNode }) {
  const { ready, locked } = useAppLock();
  const hidden = !ready || locked;
  return (
    <View style={{ flex: 1 }} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={hidden}>
      {children}
    </View>
  );
}

/** blokada odciskiem palca: zasłania ekrany aplikacji i od razu prosi o odblokowanie (alarmy działają w module natywnym, poza nią) */
function LockOverlay() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { ready, locked, unlock } = useAppLock();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!ready || !locked) return;
    void unlock().then((ok) => setFailed(!ok));
  }, [ready, locked, unlock]);
  if (ready && !locked) return null;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.background, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }]}>
      {ready ? (
        <>
          <Lock size={44} color={t.primary} />
          <Txt size={22} weight="extrabold" style={{ textAlign: 'center' }} accessibilityRole="header">
            {tr('lock.title')}
          </Txt>
          <Button label={tr('lock.unlock')} onPress={() => void unlock().then((ok) => setFailed(!ok))} style={{ alignSelf: 'stretch' }} />
          {failed ? (
            <Txt size={14} color={t.muted} style={{ textAlign: 'center' }}>
              {tr('lock.failed')}
            </Txt>
          ) : null}
          <Txt size={13} color={t.muted} style={{ textAlign: 'center' }}>
            {tr('lock.alarmsWork')}
          </Txt>
        </>
      ) : null}
    </View>
  );
}
