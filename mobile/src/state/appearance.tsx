import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

export type Appearance = 'system' | 'light' | 'dark';

const AppearanceContext = createContext<{ appearance: Appearance; setAppearance: (a: Appearance) => void }>({
  appearance: 'system',
  setAppearance: () => undefined,
});

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearance] = useState<Appearance>('system');
  const value = useMemo(() => ({ appearance, setAppearance }), [appearance]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export const useAppearance = () => useContext(AppearanceContext);
