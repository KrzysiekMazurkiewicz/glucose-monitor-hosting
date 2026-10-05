import { useRef, useState } from 'react';
import type { SubscriptionDto } from '@/api/types';
import { PayDialog } from '@/features/dashboard/dialogs';
import type { RowAction } from './billingModel';

/** what the dialog can do: a payment action of the row, or `method` = change the card of an automatic renewal (payment portal) */
type DialogAction = Exclude<RowAction, null> | 'method';

/** the pay / upgrade dialog, mounted only while open; focus goes back to the button that opened it */
export function usePayDialog() {
  const [state, setState] = useState<{ sub: SubscriptionDto; mode: 'pay' | 'resume' | 'upgrade' | 'method'; target?: 'standard' | 'plus' } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = (sub: SubscriptionDto, action: DialogAction, target?: 'standard' | 'plus') => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setState({ sub, mode: action === 'renew' ? 'pay' : action, target });
  };
  const close = () => {
    const el = opener.current;
    opener.current = null;
    setState(null);
    window.setTimeout(() => el?.isConnected && el.focus(), 0);
  };
  const node = state ? <PayDialog open onOpenChange={(o) => { if (!o) close(); }} sub={state.sub} mode={state.mode} target={state.target} /> : null;
  return { open, node };
}
