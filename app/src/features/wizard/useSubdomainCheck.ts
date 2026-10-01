import { useEffect, useState } from 'react';
import { useApi } from '@/api/context';
import { isAbort } from '@/api/problem';
import type { SubdomainCheckDto } from '@/api/types';
import { subdomainValid } from '@/lib/validation';

export type SubState =
  | { status: 'empty' }
  | { status: 'invalid' }
  | { status: 'checking' }
  | { status: 'available'; name: string }
  | { status: 'unavailable'; result: SubdomainCheckDto }
  | { status: 'error' };

type Remote = { name: string; state: { status: 'available' } | { status: 'unavailable'; result: SubdomainCheckDto } | { status: 'error' } };

/**
 * Debounced live availability check (aborts stale requests). Empty/invalid are derived synchronously during render;
 * only the server answer is state, keyed by the name it belongs to. The result is announced via an aria-live region.
 */
export function useSubdomainCheck(value: string, debounceMs = 350): SubState {
  const api = useApi();
  const name = value.trim().toLowerCase();
  const valid = name !== '' && subdomainValid(name);
  const [remote, setRemote] = useState<Remote | null>(null);

  useEffect(() => {
    if (!valid) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      api.checkSubdomain(name, { signal: ctl.signal }).then(
        (r) => {
          if (!ctl.signal.aborted) setRemote({ name, state: r.available ? { status: 'available' } : { status: 'unavailable', result: r } });
        },
        (e: unknown) => {
          if (!ctl.signal.aborted && !isAbort(e)) setRemote({ name, state: { status: 'error' } });
        },
      );
    }, debounceMs);
    return () => {
      window.clearTimeout(timer);
      ctl.abort();
    };
  }, [api, name, valid, debounceMs]);

  if (!name) return { status: 'empty' };
  if (!valid) return { status: 'invalid' };
  if (!remote || remote.name !== name) return { status: 'checking' };
  if (remote.state.status === 'available') return { status: 'available', name };
  return remote.state;
}
