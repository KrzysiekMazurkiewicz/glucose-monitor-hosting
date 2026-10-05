import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { isAbort } from '@/api/problem';
import type { ModesDto } from '@/api/types';
import { useAsync } from '@/lib/async';
import { useNow } from './hooks';
import { fmtUntil } from './modesModel';
import { modesText } from './modesText';
import { fill } from './text';

/**
 * "Tryb: Sport do 18:00" on the Today screen while a mode is in force for the person on screen. It is only a reminder: any error (also
 * the 403 of an account without the screen feature) simply hides it, and when the end passes it asks the server again (the server ends the
 * mode on its own clock, the browser never decides).
 */
export function ModeBanner({ subscriptionId }: { subscriptionId: string }) {
  const api = useApi();
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const M = modesText(lang);
  const state = useAsync<ModesDto | null>(async (signal) => {
    try {
      return await api.getModes(subscriptionId, { signal });
    } catch (e) {
      if (isAbort(e)) throw e;
      return null;
    }
  }, [api, subscriptionId]);
  const now = useNow(30_000);
  const d = state.data && state.data.subscriptionId === subscriptionId ? state.data : null;
  const a = d?.active ?? null;
  const activeId = a?.id ?? null;
  const endMs = a ? Date.parse(a.endsAt) : null;
  const { reload } = state;
  const asked = useRef('');
  useEffect(() => {
    if (activeId === null || endMs === null || now < endMs) return;
    const key = `${activeId}:${Math.floor(now / 60_000)}`;
    if (asked.current === key) return;
    asked.current = key;
    reload();
  }, [activeId, endMs, now, reload]);
  if (!d || !a) return null;
  return (
    <div role="status" data-testid="mode-banner" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-primary bg-primary-soft px-4 py-3 text-[0.9rem] font-semibold text-primary">
      <span className="min-w-0 break-words">{fill(M.banner, { name: a.name, time: fmtUntil(a.endsAt, d.timeZone, now, lang) })}</span>
      <Link to={`/dashboard/modes?i=${encodeURIComponent(subscriptionId)}`} className="whitespace-nowrap underline">{M.bannerManage}</Link>
    </div>
  );
}
