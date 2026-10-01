import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { local } from '@/lib/storage';

export type Theme = 'light' | 'dark';
const KEY = 'gh-theme';

interface ThemeCtx {
  theme: Theme;
  toggle: () => void;
  set: (t: Theme) => void;
}
const Ctx = createContext<ThemeCtx | null>(null);

function initial(): Theme {
  const a = document.documentElement.dataset['theme'];
  return a === 'dark' ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(initial);
  const set = useCallback((t: Theme) => {
    document.documentElement.dataset['theme'] = t;
    try {
      local()?.setItem(KEY, t);
    } catch {
      /* ignore */
    }
    setTheme(t);
  }, []);
  const value = useMemo(() => ({ theme, set, toggle: () => set(theme === 'dark' ? 'light' : 'dark') }), [theme, set]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTheme(): ThemeCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('ThemeProvider missing');
  return v;
}
