import { describe, expect, it } from 'vitest';
import { loadEnv, type ResolvedConfig } from 'vite';
import { apiModeBuildError, apiModeGuard } from './buildGuard';

describe('production build guard (VITE_API_MODE)', () => {
  it('http build passes; mock or unset fails unless VITE_ALLOW_MOCK_BUILD=true', () => {
    expect(apiModeBuildError({ VITE_API_MODE: 'http' })).toBeNull();
    expect(apiModeBuildError({})).toMatch(/^VITE_API_MODE is not set: .*mock API.*VITE_API_MODE=http.*VITE_ALLOW_MOCK_BUILD=true/);
    expect(apiModeBuildError({ VITE_API_MODE: 'mock' })).toMatch(/^VITE_API_MODE is "mock"/);
    expect(apiModeBuildError({ VITE_API_MODE: 'HTTP' })).not.toBeNull();
    expect(apiModeBuildError({ VITE_API_MODE: 'mock', VITE_ALLOW_MOCK_BUILD: 'true' })).toBeNull();
    expect(apiModeBuildError({ VITE_ALLOW_MOCK_BUILD: 'true' })).toBeNull();
    for (const v of ['1', 'yes', 'TRUE', '']) expect(apiModeBuildError({ VITE_ALLOW_MOCK_BUILD: v }), v).not.toBeNull();
  });

  it('the plugin runs only for `vite build` and throws from configResolved', () => {
    const plugin = apiModeGuard();
    expect(plugin.apply).toBe('build');
    const resolved = (env: Record<string, string>) => () => (plugin.configResolved as (c: ResolvedConfig) => void)({ env } as unknown as ResolvedConfig);
    expect(resolved({ MODE: 'production' })).toThrow(/VITE_API_MODE is not set/);
    expect(resolved({ MODE: 'production', VITE_API_MODE: 'http' })).not.toThrow();
    expect(resolved({ MODE: 'e2e', VITE_API_MODE: 'mock', VITE_ALLOW_MOCK_BUILD: 'true' })).not.toThrow();
  });

  it('.env.e2e opts in, so `vite build --mode e2e` (Playwright, screenshot scripts) keeps working', () => {
    const env = loadEnv('e2e', '.', 'VITE_');
    expect(env).toMatchObject({ VITE_API_MODE: 'mock', VITE_ALLOW_MOCK_BUILD: 'true' });
    expect(apiModeBuildError(env)).toBeNull();
  });
});
