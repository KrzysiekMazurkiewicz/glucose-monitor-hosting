import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/api/context';
import { isAbort, isServerFault, makeProblem, toProblem } from '@/api/problem';
import type { ExportDto, ProblemDetails } from '@/api/types';
import { config } from '@/config';
import { useIdempotencyKey } from '@/lib/idempotency';

/**
 * Data export. The backend only has GET /v1/me/backups (metadata, no file); a full export (POST exports + download link)
 * is "brak w backendzie" – the mock simulates it, the http adapter answers "ready" without a link (the UI then says so).
 */
export function useExport() {
  const api = useApi();
  const key = useIdempotencyKey();
  const [exp, setExp] = useState<ExportDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => () => ctl.current?.abort(), []);

  const start = useCallback(
    async (backupId?: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      ctl.current?.abort();
      const c = new AbortController();
      ctl.current = c;
      try {
        let e = await api.requestExport(key.keyFor(backupId ?? 'all'), backupId);
        key.settle();
        setExp(e);
        let errors = 0;
        while (e.status === 'queued' && !c.signal.aborted) {
          await new Promise((r) => window.setTimeout(r, Math.min(config.pollMs, 600)));
          try {
            e = await api.getExport(e.id, { signal: c.signal });
            errors = 0;
            setExp(e);
          } catch (err) {
            if (isAbort(err)) return;
            errors += 1;
            if (errors >= 5) throw err;
          }
        }
        if (e.status === 'failed') setError(makeProblem('server_error', 500, 'Export failed'));
      } catch (err) {
        const p = toProblem(err);
        if (p.code !== 'network_error' && !isServerFault(p)) key.settle();
        if (!isAbort(err)) setError(p);
      } finally {
        setBusy(false);
      }
    },
    [api, busy, key],
  );

  return { exp, busy, error, start, clear: () => setExp(null) };
}
