import { config } from '@/config';
import { createHttpApi } from './http';
import type { GlucoApi, MockControl } from './ports';

export interface ApiBundle {
  api: GlucoApi;
  control: MockControl | undefined;
  mode: 'mock' | 'http';
}

/** Chooses the adapter from VITE_API_MODE=mock|http. The mock chunk is dropped from http builds. */
export async function createApi(): Promise<ApiBundle> {
  // compared against the build-time constant so Rollup drops the whole mock bundle from VITE_API_MODE=http builds
  if (import.meta.env.VITE_API_MODE !== 'http') {
    const { createMockBundle } = await import('./mock/bootstrap');
    const { api, control } = createMockBundle();
    return { api, control, mode: 'mock' };
  }
  return { api: createHttpApi(config.apiBaseUrl), control: undefined, mode: 'http' };
}
