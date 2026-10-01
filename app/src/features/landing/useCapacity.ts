import { useApi } from '@/api/context';
import { useAsync } from '@/lib/async';

/** Beta seats from GET /v1/status; while unknown (loading/error) we assume open so the CTA never blocks on a network hiccup. */
export function useCapacity() {
  const api = useApi();
  const q = useAsync(async (signal) => (await api.getStatus({ signal })).capacity, [api]);
  const free = q.data ? Math.max(0, q.data.free) : null;
  return { ...q, free, full: free === 0 };
}
