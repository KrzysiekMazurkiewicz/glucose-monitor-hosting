import { Phone } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useApi } from '@/api/context';
import type { TeacherViewDto } from '@/api/types';
import { cn } from '@/lib/utils';
import { isStale, POLL_MS, usePublicPoll } from './publicPoll';
import { schoolText, type SchoolText } from './schoolText';
import { fill } from './text';

/*
 * The teacher view of the school pack – /s/:token, no login, GET /v1/school/:token every minute. Only the state
 * (fine / low / high / no data), the value with its arrow and the parent's instructions; no charts, nothing to
 * interpret. When the parent hid the number (`showValue` false) the API sends no value and the card shows the trend in words.
 * Low is red with "what to do", the glucagon place and the parents' phones as tap-to-call buttons.
 * An unknown, turned-off or expired link is a 404 (or 410) → "this link does not work", also when the page had data before.
 * The page never keeps a green card that the answers no longer back (AUD-021): a reading older than 20 minutes, or no successful refresh for as long, turns the
 * card grey ("no current data"); a failed refresh shows a banner with the time of the last good one; the footer shows when the data was last fetched.
 */

const ARROW: Record<string, string> = { DoubleUp: '⇈', SingleUp: '↑', FortyFiveUp: '↗', Flat: '→', FortyFiveDown: '↘', SingleDown: '↓', DoubleDown: '⇊' };
const TONE = {
  ok: 'bg-[#E4F4EC] text-[#0B5E40] dark:bg-[#123A2C] dark:text-[#9FE6C6]',
  low: 'bg-[#B42A2A] text-white',
  high: 'bg-[#FBEFD9] text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]',
  stale: 'bg-surface2 text-foreground',
  none: 'bg-surface2 text-foreground',
} as const;

export function fmtValue(mgdl: number, units: 'mg/dl' | 'mmol', lang: string): string {
  return units === 'mmol' ? `${new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mgdl / 18)} mmol/L` : `${mgdl} mg/dL`;
}

function agoText(iso: string | null, now: number, S: SchoolText): string {
  if (!iso) return '';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return m < 1 ? S.t.ago.now! : m < 90 ? fill(S.t.ago.min!, { n: m }) : fill(S.t.ago.h!, { n: Math.round(m / 60) });
}

/** the big state card – the same on the teacher page and as the preview in the panel */
export function TeacherCard({ v, S, lang, now, compact = false }: { v: TeacherViewDto; S: SchoolText; lang: string; now: number; compact?: boolean }) {
  const current = v.status === 'ok' || v.status === 'low' || v.status === 'high';
  const arrow = v.direction ? ARROW[v.direction] ?? '' : '';
  const value = v.value !== null && current ? `${fmtValue(v.value, v.units, lang)} ${arrow}` : null;
  // the number is hidden (not sent at all): the trend arrow and its words instead
  const trend = !value && current && arrow && v.direction ? { arrow, words: S.t.trend[v.direction] ?? '' } : null;
  const head = v.status === 'ok' ? S.t.ok : v.status === 'low' ? S.t.low : v.status === 'high' ? S.t.high : v.status === 'stale' ? S.t.stale : S.t.none;
  return (
    <section className={cn('flex flex-col gap-2 rounded-[22px] text-center', compact ? 'p-5' : 'p-7 sm:p-9', TONE[v.status])} data-testid="teacher-card" data-status={v.status} role="status" aria-live="polite">
      <span className={cn('font-semibold opacity-90', compact ? 'text-[0.85rem]' : 'text-[1rem]')}>{v.childName}{v.className ? ` · ${v.className}` : ''}</span>
      {value ? <b className={cn('block font-extrabold tracking-[-0.03em]', compact ? 'text-[2.2rem]' : 'text-[3.5rem] leading-none sm:text-[4.5rem]')} data-testid="teacher-value">{value}</b> : null}
      {trend ? (
        <span className="flex items-center justify-center gap-2" data-testid="teacher-trend">
          <b aria-hidden="true" className={cn('font-extrabold leading-none', compact ? 'text-[2rem]' : 'text-[3rem] sm:text-[3.5rem]')}>{trend.arrow}</b>
          <span className={cn('font-semibold', compact ? 'text-[0.95rem]' : 'text-[1.2rem]')}>{trend.words}</span>
        </span>
      ) : null}
      <b className={cn('block', compact ? 'text-[1rem]' : 'text-[1.4rem] sm:text-[1.6rem]')}>{head}</b>
      {v.status === 'stale' ? <span className="text-[0.95rem] opacity-80">{fill(S.t.staleP, { ago: agoText(v.at, now, S) })}</span> : null}
      {v.status === 'none' ? <span className="text-[0.95rem] opacity-80">{S.t.noneP}</span> : null}
      {current && v.at ? <span className="text-[0.85rem] opacity-80">{fill(S.t.reading, { ago: agoText(v.at, now, S) })}</span> : null}
      {v.instruction ? (
        <div className={cn('mt-2 rounded-2xl p-4 text-left', v.status === 'low' ? 'bg-white text-[#14201E]' : 'bg-white/70 dark:bg-black/20')} data-testid="teacher-instruction">
          <b className="block text-[0.8rem] uppercase tracking-[0.06em] opacity-70">{S.t.whatToDo}</b>
          <p className={cn('m-0 whitespace-pre-line', compact ? 'text-[0.9rem]' : 'text-[1.15rem] leading-snug')}>{v.instruction}</p>
          {v.status === 'low' && v.glucagon ? <p className="m-0 mt-2 text-[0.9rem]"><b>{S.t.glucagon}:</b> {v.glucagon}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

/** the state the server would send for a reading that old: grey, no number, no instructions (they belong to a state we can no longer vouch for) */
function asStale(v: TeacherViewDto): TeacherViewDto {
  return v.status === 'ok' || v.status === 'low' || v.status === 'high' ? { ...v, status: 'stale', value: null, delta5: null, instruction: '' } : v;
}

export function TeacherPage() {
  const { token = '' } = useParams();
  // keyed by the link: the last good view of one link can never show up under another
  return <TeacherView key={token} token={token} />;
}

function TeacherView({ token }: { token: string }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = schoolText(lang);
  const api = useApi();
  const poll = usePublicPoll<TeacherViewDto>((signal) => api.getTeacherView(token, { signal }), [api, token], { every: () => POLL_MS });
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  useEffect(() => {
    // the token is the whole secret – never send it on in a Referer (links, polls, anything the page loads)
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    meta.dataset.testid = 'teacher-referrer';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  const { view: v, okAt, now } = poll;
  const shown = v && isStale(v.at, okAt, now) ? asStale(v) : v;
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-[560px] flex-col gap-4 bg-background px-4 py-6 text-foreground" data-testid="teacher-page">
      {poll.gone ? (
        <section className="rounded-[22px] bg-surface2 p-8 text-center" data-testid="teacher-gone"><b className="block text-[1.3rem]">{S.t.gone}</b><p className="m-0 mt-2 text-muted">{S.t.goneP}</p></section>
      ) : !shown && poll.offline ? (
        <section className="rounded-[22px] bg-surface2 p-8 text-center" role="alert"><b className="block text-[1.2rem]">{S.t.stale}</b><p className="m-0 mt-2 text-muted">{S.t.offline}</p><button type="button" className="mt-3 rounded-[10px] border border-border bg-surface px-4 py-2 font-semibold" disabled={poll.loading} onClick={poll.reload}>{S.t.retry}</button></section>
      ) : !shown ? (
        <div className="h-64 animate-pulse rounded-[22px] bg-surface2" aria-hidden="true" />
      ) : (
        <>
          {poll.offline ? <p className="m-0 rounded-[10px] bg-[#FBEFD9] px-3 py-2 text-center text-[0.9rem] font-semibold text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" role="alert" data-testid="teacher-offline">{fill(S.t.refreshFailed, { time: time.format(okAt) })}</p> : null}
          <TeacherCard v={shown} S={S} lang={lang} now={now} />
          {shown.contacts.length ? (
            <section className="flex flex-col gap-2" aria-label={S.t.call}>
              <b className="text-[0.85rem] text-muted">{S.t.call}</b>
              {shown.contacts.map((c) => (
                <a key={`${c.name}${c.phone}`} href={`tel:${c.phone.replace(/[^0-9+]/g, '')}`} className="flex items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3.5 text-foreground no-underline hover:bg-surface2">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Phone aria-hidden="true" className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1"><b className="block">{c.name}</b><span className="text-muted">{c.phone}</span></span>
                </a>
              ))}
            </section>
          ) : null}
          <p className="m-0 text-center text-[0.75rem] text-muted" data-testid="teacher-refreshed">{fill(S.t.refreshed, { time: time.format(okAt) })}</p>
          <p className="m-0 text-center text-[0.75rem] text-muted">{S.t.foot}</p>
        </>
      )}
    </main>
  );
}
