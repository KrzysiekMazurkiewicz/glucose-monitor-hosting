import type { Config } from 'tailwindcss';

const v = (name: string) => `var(--${name})`;

export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    container: { center: true, padding: '1.25rem', screens: { '2xl': '1160px' } },
    extend: {
      colors: {
        background: v('bg'),
        surface: v('surface'),
        surface2: v('surface2'),
        foreground: v('text'),
        muted: v('muted'),
        border: v('border'),
        'input-border': v('input-border'),
        primary: { DEFAULT: v('primary'), hover: v('primary-h'), foreground: v('on-primary'), soft: v('primary-soft') },
        accent: { DEFAULT: v('accent'), soft: v('accent-soft') },
        ok: { DEFAULT: v('ok'), bg: v('ok-bg') },
        warn: { DEFAULT: v('warn'), bg: v('warn-bg') },
        bad: { DEFAULT: v('bad'), bg: v('bad-bg') },
        info: { DEFAULT: v('info'), bg: v('info-bg') },
        g: { ok: v('g-ok'), 'ok-bg': v('g-ok-bg'), high: v('g-high'), 'high-bg': v('g-high-bg'), low: v('g-low'), 'low-bg': v('g-low-bg'), stale: v('g-stale'), 'stale-bg': v('g-stale-bg'), soon: v('g-soon') },
      },
      borderRadius: { DEFAULT: '10px', lg: '14px', xl: '18px' },
      boxShadow: { card: v('shadow') },
      fontFamily: {
        sans: ['"Plus Jakarta Sans Variable"', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      keyframes: {
        shimmer: { '0%': { backgroundPosition: '200% 0' }, '100%': { backgroundPosition: '-200% 0' } },
        'fade-in': { from: { opacity: '0', transform: 'translateY(4px)' }, to: { opacity: '1', transform: 'none' } },
      },
      animation: { shimmer: 'shimmer 1.6s linear infinite', 'fade-in': 'fade-in .18s ease-out' },
    },
  },
  plugins: [],
} satisfies Config;
