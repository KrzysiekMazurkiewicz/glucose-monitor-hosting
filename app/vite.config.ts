import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { apiModeGuard } from './src/lib/buildGuard';
import { sitemapPlugin } from './src/seo/sitemapPlugin';

export default defineConfig({
  plugins: [react(), tailwindcss(), apiModeGuard(), sitemapPlugin()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // framework code changes rarely: its own long-cached chunk, so an app deploy does not re-download ~300 kB of React
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler|react-router|i18next|react-i18next)[\\/]/, priority: 10 },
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
    // vitest's 5 s default is shorter than the 5 s async-util wait set in src/test/setup.ts, so a slow machine would time out the test before the wait
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
