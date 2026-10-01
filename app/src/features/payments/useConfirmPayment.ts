import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/api/context';
import { isAbort } from '@/api/problem';
import type { MeDto, SubscriptionDto } from '@/api/types';
import { config } from '@/config';
import { clearPendingPayment, pendingPaymentSubscription } from './pendingPayment';

export type ConfirmPhase = 'confirming' | 'timeout';
export type ConfirmContext = 'order' | 'renewal' | 'upgrade';
export type ConfirmResult = { kind: 'active'; instanceId: string | null } | { kind: 'admin' } | { kind: 'gone' };

/** exponential backoff: pollMs, 2×, 4×, 8× … capped at 8 × pollMs (≈ 1.2 s → 9.6 s with the default 1200 ms) */
export function backoffDelay(attempt: number, pollMs: number): number {
  return Math.min(pollMs * 2 ** attempt, pollMs * 8);
}

/**
 * After the Stripe success URL the redirect proves nothing – the webhook is the source of truth and may lag.
 * Polls GET /v1/me/subscription with exponential backoff until the payment shows up (subscription `active`,
 * or for a first order: the instance started provisioning) or `timeoutMs` passes. Network errors count as "not yet".
 * `refresh()` restarts the polling (the "refresh" button on the timeout message).
 */
export function useConfirmPayment(
  ctx: ConfirmContext,
  onDone: (r: ConfirmResult) => void,
  opts: { pollMs?: number; timeoutMs?: number } = {},
) {
  const api = useApi();
  const pollMs = opts.pollMs ?? config.pollMs;
  const timeoutMs = opts.timeoutMs ?? config.confirmTimeoutMs;
  const [phase, setPhase] = useState<ConfirmPhase>('confirming');
  const [run, setRun] = useState(0);
  const [lastStatus, setLastStatus] = useState<SubscriptionDto['status'] | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    const started = Date.now();
    let attempt = 0;
    let timer = 0;
    // the instance the checkout was opened for (several per account); none stored → the account's main one
    const subscriptionId = pendingPaymentSubscription();
    const instanceOf = (me: MeDto) => (subscriptionId ? me.instances?.find((x) => x.subscription.id === subscriptionId)?.instance : undefined) ?? me.instance;
    const done = (r: ConfirmResult) => {
      clearPendingPayment();
      onDone(r);
    };
    const tick = async () => {
      if (ctl.signal.aborted) return;
      try {
        const sub = await api.getSubscription({ signal: ctl.signal, subscriptionId });
        if (ctl.signal.aborted) return;
        setLastStatus(sub.status);
        if (sub.suspensionReason === 'admin') return done({ kind: 'admin' });
        if (sub.status === 'deleted') return done({ kind: 'gone' });
        // trial → paid: the trial is already active – done only when the paid plan is in place
        if (sub.status === 'active' && (ctx !== 'upgrade' || sub.plan.priceMinor > 0)) {
          const me = ctx === 'order' ? await api.getMe({ signal: ctl.signal }) : null;
          return done({ kind: 'active', instanceId: (me && instanceOf(me)?.id) ?? null });
        }
        if (ctx === 'order' && sub.status === 'pending') {
          // first payment settled when the backend has started building the instance
          const me = await api.getMe({ signal: ctl.signal });
          const ins = instanceOf(me);
          if (ins?.provisioning?.step) return done({ kind: 'active', instanceId: ins.id });
        }
      } catch (e) {
        if (isAbort(e) || ctl.signal.aborted) return;
        // transient error: keep polling until the timeout
      }
      if (Date.now() - started >= timeoutMs) {
        setPhase('timeout');
        return;
      }
      timer = window.setTimeout(() => void tick(), backoffDelay(attempt++, pollMs));
    };
    void tick();
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
    };
    // onDone is intentionally not a dependency: it only navigates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, ctx, pollMs, timeoutMs, run]);

  const refresh = useCallback(() => {
    setPhase('confirming');
    setRun((n) => n + 1);
  }, []);

  return { phase, refresh, lastStatus };
}
