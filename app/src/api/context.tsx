import { createContext, useContext, type ReactNode } from 'react';
import type { GlucoApi, MockControl } from './ports';

interface ApiContextValue {
  api: GlucoApi;
  /** defined only in mock mode */
  control: MockControl | undefined;
  mode: 'mock' | 'http';
}

const ApiContext = createContext<ApiContextValue | null>(null);

export function ApiProvider({
  api,
  control,
  mode,
  children,
}: {
  api: GlucoApi;
  control?: MockControl | undefined;
  mode: 'mock' | 'http';
  children: ReactNode;
}) {
  return <ApiContext.Provider value={{ api, control, mode }}>{children}</ApiContext.Provider>;
}

function useApiContext(): ApiContextValue {
  const v = useContext(ApiContext);
  if (!v) throw new Error('ApiProvider is missing');
  return v;
}

export function useApi(): GlucoApi {
  return useApiContext().api;
}

export function useMockControl(): MockControl | undefined {
  return useApiContext().control;
}

export function useApiMode(): 'mock' | 'http' {
  return useApiContext().mode;
}
