import { useApi } from '@/api/context';
import type { GlucoApi } from '@/api/ports';
import { parseSystemVersion } from '@/api/systemVersion';
import type { SystemVersionDto } from '@/api/types';
import { useAsync } from '@/lib/async';

/**
 * How long a successful `GET /v1/version` is reused in this tab.
 * The HTTP response is `Cache-Control: no-store`; this only avoids a second request
 * from the sidebar, the settings section and the footer during one visit.
 */
export const SYSTEM_VERSION_TTL_MS = 5 * 60 * 1000;

interface Hit {
  api: GlucoApi;
  data: SystemVersionDto;
  at: number;
}

let hit: Hit | null = null;
let inflight: { id: number; api: GlucoApi; promise: Promise<SystemVersionDto> } | null = null;
let seq = 0;

export function clearSystemVersionCache(): void {
  hit = null;
  inflight = null;
  seq += 1;
}

/** One shared request per API instance. A failure is not cached, so the next mount tries again. */
export function loadSystemVersion(api: GlucoApi): Promise<SystemVersionDto> {
  const now = Date.now();
  if (hit && hit.api === api && now - hit.at < SYSTEM_VERSION_TTL_MS) return Promise.resolve(hit.data);
  if (inflight && inflight.api === api) return inflight.promise;

  const id = ++seq;
  const promise = api
    .getSystemVersion()
    .then((raw) => {
      const data = parseSystemVersion(raw);
      if (id === seq) hit = { api, data, at: Date.now() };
      return data;
    })
    .finally(() => {
      if (inflight?.id === id) inflight = null;
    });
  inflight = { id, api, promise };
  return promise;
}

export function useSystemVersion() {
  const api = useApi();
  // Not tied to one component's AbortSignal: unmounting the sidebar must not fail the settings view.
  return useAsync(() => loadSystemVersion(api), [api]);
}
