import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbort, toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';

export type AsyncState<T> =
  | { status: 'loading'; data: T | undefined; error: undefined }
  | { status: 'success'; data: T; error: undefined }
  | { status: 'error'; data: T | undefined; error: ProblemDetails };

/**
 * Minimal data hook: loads on mount / when `deps` change, aborts stale requests,
 * exposes `reload` (keeps old data while refetching) and `setData` for optimistic updates.
 */
export function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[]) {
  const [state, setState] = useState<AsyncState<T>>({ status: 'loading', data: undefined, error: undefined });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  // "adjust state while rendering": when the deps change we are loading again (no effect, no extra commit)
  const [prevDeps, setPrevDeps] = useState<readonly unknown[]>(deps);
  if (prevDeps.length !== deps.length || prevDeps.some((d, i) => !Object.is(d, deps[i]))) {
    setPrevDeps(deps);
    setState((s) => ({ status: 'loading', data: s.data, error: undefined }));
  }

  useEffect(() => {
    const ctl = new AbortController();
    fnRef.current(ctl.signal).then(
      (data) => {
        if (!ctl.signal.aborted) setState({ status: 'success', data, error: undefined });
      },
      (e: unknown) => {
        if (ctl.signal.aborted || isAbort(e)) return;
        setState((s) => ({ status: 'error', data: s.data, error: toProblem(e) }));
      },
    );
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => {
    setState((s) => ({ status: 'loading', data: s.data, error: undefined }));
    setTick((t) => t + 1);
  }, []);
  const setData = useCallback((data: T) => setState({ status: 'success', data, error: undefined }), []);
  return { ...state, reload, setData };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}

/** what useAsync returns (state + reload / setData) */
export type Async<T> = ReturnType<typeof useAsync<T>>;
