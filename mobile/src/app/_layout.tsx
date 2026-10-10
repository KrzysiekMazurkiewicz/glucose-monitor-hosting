import '@/i18n';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useTranslation } from 'react-i18next';
import { router, Stack } from 'expo-router';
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
  useEffect(() => {
    if (sessionLost) router.replace('/');
  }, [sessionLost]);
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
    <>
      <StatusBar style={t.scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.background }, animation: 'slide_from_right' }}>
        <Stack.Screen name="alarm/[id]" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
      </Stack>
    </>
  );
}
