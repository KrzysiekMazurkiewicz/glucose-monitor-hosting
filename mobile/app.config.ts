import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * app.json plus two build-time switches. GH_ALLOW_HTTP=1 lets a test build talk to a backend over plain HTTP: the emulator to
 * http://10.0.2.2:3000, a phone on the home network to http://<Mac IP>:3000 (README). Builds for testers and the store never set it.
 * GOOGLE_SERVICES_JSON = path to the Firebase config of the app (kept out of the public repo).
 */
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: config.name ?? 'GlucareHub',
  slug: config.slug ?? 'glucarehub',
  android: {
    ...config.android,
    // Firebase (push „są nowe dane” do cukru na blokadzie): ścieżka do google-services.json poza publicznym repo, np. ~/glucarehub-android/google-services.json.
    // Bez niej Firebase nie startuje, a podgląd odświeża zapasowy budzik.
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
  },
  plugins: [...(config.plugins ?? []), ['expo-build-properties', { android: { usesCleartextTraffic: process.env.GH_ALLOW_HTTP === '1' } }]],
});
