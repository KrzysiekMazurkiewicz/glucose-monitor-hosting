import { Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useApi } from '@/api/context';
import type { IcePublicCardDto } from '@/api/types';
import { useAsync } from '@/lib/async';
import { IceCardView } from './IceCardView';
import { icePubText } from './iceText';

/*
 * The emergency view of the ICE card: /i/:token, no login, GET /v1/ice/:token once per visit (no polling: the card is static).
 * It shows only the groups the owner switched on; an unknown, turned-off or blocked link is a 404 → "this link does not work".
 * The card is shown in the language chosen on the card (pl or en) and a button switches to the other one. The token is the whole secret,
 * so the page asks the browser not to send a Referer and not to be indexed; the tab title never carries the person's name.
 */

export function IcePublicPage() {
  const { token = '' } = useParams();
  const api = useApi();
  const [tick, setTick] = useState(0);
  const [pick, setPick] = useState<'pl' | 'en' | null>(null);
  const data = useAsync<IcePublicCardDto>((signal) => api.getIcePublicCard(token, { signal }), [api, token, tick]);
  useEffect(() => {
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex';
    const referrer = document.createElement('meta');
    referrer.name = 'referrer';
    referrer.content = 'no-referrer';
    referrer.dataset.testid = 'ice-referrer';
    document.head.append(robots, referrer);
    return () => { robots.remove(); referrer.remove(); };
  }, []);
  const v = data.data;
  const lang = pick ?? v?.lang ?? 'pl';
  const P = icePubText(lang);
  useEffect(() => {
    const prev = document.title;
    document.title = P.title;
    return () => { document.title = prev; };
  }, [P.title]);
  const gone = !v && data.status === 'error' && data.error?.status === 404;
  const failed = !v && data.status === 'error' && !gone;
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-[560px] flex-col gap-4 bg-background px-4 py-6 text-foreground print:bg-white print:text-black" data-testid="ice-page" lang={lang}>
      {gone ? (
        <section className="rounded-[22px] bg-surface2 p-8 text-center" data-testid="ice-gone"><h1 className="m-0 text-[1.3rem] font-bold">{P.gone}</h1><p className="m-0 mt-2 text-muted">{P.goneP}</p></section>
      ) : failed ? (
        <section className="rounded-[22px] bg-surface2 p-8 text-center" role="alert" data-testid="ice-failed">
          <h1 className="m-0 text-[1.2rem] font-bold">{P.failed}</h1>
          <p className="m-0 mt-2 text-muted">{P.offline}</p>
          <button type="button" className="mt-4 h-11 rounded-[10px] bg-primary px-5 font-semibold text-primary-foreground" onClick={() => setTick((x) => x + 1)}>{P.retry}</button>
        </section>
      ) : !v ? (
        <div className="h-64 animate-pulse rounded-[22px] bg-surface2" aria-hidden="true" />
      ) : (
        <>
          <h1 className="sr-only">{P.title}</h1>
          <IceCardView v={{ ...v, lang }} P={P} />
          <div className="flex flex-wrap justify-center gap-2 print:hidden">
            <button type="button" className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-border bg-surface px-4 text-[0.85rem] font-semibold hover:bg-surface2" onClick={() => setPick(lang === 'pl' ? 'en' : 'pl')} data-testid="ice-lang">{P.switchTo}</button>
            <button type="button" className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-border bg-surface px-4 text-[0.85rem] font-semibold hover:bg-surface2" onClick={() => window.print()} data-testid="ice-print-public"><Printer aria-hidden="true" className="h-4 w-4" />{P.print}</button>
          </div>
        </>
      )}
    </main>
  );
}
