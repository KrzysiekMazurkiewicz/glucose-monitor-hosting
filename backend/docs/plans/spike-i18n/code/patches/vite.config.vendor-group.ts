import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { apiModeGuard } from './src/lib/buildGuard';

export default defineConfig({
  plugins: [react(), tailwindcss(), apiModeGuard()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // framework code changes rarely: its own long-cached chunk, so an app deploy does not re-download ~300 kB of React
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler|react-router|i18next|react-i18next|i18next-icu|intl-messageformat|@formatjs[\\/](?:icu-messageformat-parser|icu-skeleton-parser|fast-memoize))[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    // fast polling / short confirmation timeout so polling tests need no sleeps
    env: { VITE_POLL_MS: '15', VITE_CONFIRM_TIMEOUT_MS: '700' },
    restoreMocks: true,
  },
});
