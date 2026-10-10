import { useColorScheme } from 'react-native';
import type { Level } from '@/domain/glucose';
import { useAppearance } from '@/state/appearance';

/* Colour tokens of the web panel (app/src/index.css), light and dark. */

const light = {
  scheme: 'light' as 'light' | 'dark',
  primary: '#0e6b5e',
  primaryPressed: '#0a5a4f',
  primarySoft: '#e3f0ec',
  onPrimary: '#ffffff',
  background: '#f6f4ef',
  surface: '#ffffff',
  surface2: '#f1ede5',
  text: '#14201e',
  textSoft: '#2b3836',
  muted: '#4a5654',
  border: '#e7e3da',
  borderStrong: '#d9d4c8',
  divider: '#efebe3',
  danger: '#b42a2a',
  dangerSoft: '#fbe4e4',
  dangerText: '#8f1f1f',
  warning: '#9a5b10',
  warningSoft: '#fbf0de',
  success: '#0b7a52',
  successSoft: '#e4f4ec',
  alarm: '#9b1c1c',
  overlay: 'rgba(20,32,30,0.45)',
  chartBand: '#e4f4ec',
  chartGrid: '#cfe5dc',
  lineHigh: '#c77a12',
  lineLow: '#c42f2f',
  meal: '#e39a2e',
  insulin: '#4f72b8',
};

export type Theme = typeof light;

const dark: Theme = {
  scheme: 'dark',
  primary: '#4fd1c5',
  primaryPressed: '#7fe2d8',
  primarySoft: '#173a3b',
  onPrimary: '#0d191c',
  background: '#0d191c',
  surface: '#152428',
  surface2: '#1c3237',
  text: '#eaf3f2',
  textSoft: '#cfe0df',
  muted: '#a9bfc1',
  border: '#2c464b',
  borderStrong: '#3a565b',
  divider: '#24393d',
  danger: '#ff9aa6',
  dangerSoft: '#3d1820',
  dangerText: '#ffc2c9',
  warning: '#ffc978',
  warningSoft: '#3a2a0e',
  success: '#7cdca3',
  successSoft: '#153524',
  alarm: '#9b1c1c',
  overlay: 'rgba(0,0,0,0.6)',
  chartBand: '#153524',
  chartGrid: '#24493a',
  lineHigh: '#ffc978',
  lineLow: '#ff9aa6',
  meal: '#e39a2e',
  insulin: '#7d9be0',
};

export function useTheme(): Theme {
  const system = useColorScheme();
  const { appearance } = useAppearance();
  const scheme = appearance === 'system' ? system : appearance;
  return scheme === 'dark' ? dark : light;
}

export const radius = { sm: 10, md: 14, lg: 18, xl: 22, pill: 999 } as const;

export const font = {
  regular: 'PlusJakartaSans_400Regular',
  medium: 'PlusJakartaSans_500Medium',
  semibold: 'PlusJakartaSans_600SemiBold',
  bold: 'PlusJakartaSans_700Bold',
  extrabold: 'PlusJakartaSans_800ExtraBold',
} as const;

export type FontWeight = keyof typeof font;

/** colours of a glucose level: big value, chip background and chip text */
export function levelColors(t: Theme, level: Level | 'stale'): { value: string; chipBg: string; chipFg: string } {
  switch (level) {
    case 'veryLow':
      return { value: t.scheme === 'dark' ? t.danger : t.alarm, chipBg: t.scheme === 'dark' ? t.danger : t.alarm, chipFg: t.scheme === 'dark' ? '#3d1820' : '#ffffff' };
    case 'low':
      return { value: t.danger, chipBg: t.dangerSoft, chipFg: t.danger };
    case 'inRange':
      return { value: t.text, chipBg: t.successSoft, chipFg: t.success };
    case 'high':
      return { value: t.warning, chipBg: t.warningSoft, chipFg: t.warning };
    case 'veryHigh':
      return { value: t.warning, chipBg: t.warning, chipFg: t.scheme === 'dark' ? '#3a2a0e' : '#ffffff' };
    case 'stale':
      return { value: t.muted, chipBg: t.surface2, chipFg: t.muted };
  }
}
