import type { Plugin } from 'vite';

/**
 * Without VITE_API_MODE=http the bundle uses the in-memory mock API (fake sign-in, fake payments), and nothing at runtime says so.
 * Returns why such a build must stop, or null. Demo builds and the e2e build opt in with VITE_ALLOW_MOCK_BUILD=true.
 */
export function apiModeBuildError(env: Record<string, string | undefined>): string | null {
  if (env.VITE_API_MODE === 'http' || env.VITE_ALLOW_MOCK_BUILD === 'true') return null;
  return (
    `VITE_API_MODE is ${env.VITE_API_MODE ? `"${env.VITE_API_MODE}"` : 'not set'}: this build would ship the in-memory mock API instead of the real backend. ` +
    'Set VITE_API_MODE=http for staging/production (see DEPLOY.md), or VITE_ALLOW_MOCK_BUILD=true for a deliberate demo build.'
  );
}

/** Vite plugin: `vite build` fails early (before bundling) when apiModeBuildError says so. Dev server, preview and vitest are not affected. */
export function apiModeGuard(): Plugin {
  return {
    name: 'glucohost:api-mode-guard',
    apply: 'build',
    configResolved(config) {
      const problem = apiModeBuildError(config.env);
      if (problem) throw new Error(problem);
    },
  };
}
