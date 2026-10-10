import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * app.json plus one build-time switch. GH_ALLOW_HTTP=1 lets a test build talk to a backend over plain HTTP: the emulator to
 * http://10.0.2.2:3000, a phone on the home network to http://<Mac IP>:3000 (README). Builds for testers and the store never set it.
 */
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: config.name ?? 'GlucareHub',
  slug: config.slug ?? 'glucarehub',
  plugins: [...(config.plugins ?? []), ['expo-build-properties', { android: { usesCleartextTraffic: process.env.GH_ALLOW_HTTP === '1' } }]],
});
