import { Lock, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useApi } from '@/api/context';
import type { SharedViewDto } from '@/api/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { isStale, POLL_MS, usePublicPoll } from './publicPoll';
import { shareText, type ShareText } from './shareText';
import { fmtValue } from './TeacherPage';
import { fill } from './text';

/*
 * The read-only view of a link from Udostępnianie – /v/:token, no login, GET /v1/share/:token (every minute for
 * „current glucose”). A PIN-protected link asks for the PIN first; the PIN goes in the X-Share-Pin header only
 * (as many digits as `pinLength` says: 6, or 4 on a link made before AUD-078). After the third lock the link is off until its owner unlocks it.
 * `now`: the value with its arrow, the state and a 3-hour chart. `report`: 14 days – time in ranges, average,
 * GMI, CV and the AGP – printable for the doctor.
 * Never a green card the answers no longer back (AUD-021): a reading older than 20 minutes, or no successful refresh for as long, turns the state grey;
 * a failed refresh shows a banner with the time of the last good one; 404 and 410 are "this link does not work" and drop the data; the footer shows
 * when the data was last fetched.
 */

const ARROW: Record<string, string> = { DoubleUp: '⇈', SingleUp: '↑', FortyFiveUp: '↗', Flat: '→', FortyFiveDown: '↘', SingleDown: '↓', DoubleDown: '⇊' };
const TONE = {
  ok: 'bg-[#E4F4EC] text-[#0B5E40] dark:bg-[#123A2C] dark:text-[#9FE6C6]',
  low: 'bg-[#B42A2A] text-white',
  high: 'bg-[#FBEFD9] text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]',
  stale: 'bg-surface2 text-foreground',
  none: 'bg-surface2 text-foreground',
} as const;
const BAND_COLORS = ['#8E1B1B', '#D9534F', '#1F9D6B', '#F0A93B', '#C26A0A'];

function ago(iso: string | null, now: number, S: ShareText): string {
  if (!iso) return '';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return m < 1 ? S.v.ago.now! : m < 90 ? fill(S.v.ago.min!, { n: m }) : fill(S.v.ago.h!, { n: Math.round(m / 60) });
}

/** the state the server would send for a reading that old: grey, no number */
function asStale(v: SharedViewDto): SharedViewDto {
  const c = v.current;
  return v.scope === 'now' && (c.status === 'ok' || c.status === 'low' || c.status === 'high') ? { ...v, current: { ...c, status: 'stale', value: null, delta5: null } } : v;
}

export function SharedViewPage() {
  const { token = '' } = useParams();
  // keyed by the link: its PIN and its last good view never reach another link
  return <SharedView key={token} token={token} />;
}

function SharedView({ token }: { token: string }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = shareText(lang);
  const api = useApi();
  const [pin, setPin] = useState<string | null>(null);
  const poll = usePublicPoll<SharedViewDto>((signal) => api.getSharedView(token, pin, { signal }), [api, token, pin], {
    // the report does not change by the minute; the current glucose does
    every: ({ view }) => (view?.scope === 'now' ? POLL_MS : null),
    passThrough: (p) => p.code === 'pin_required' || p.code === 'pin_invalid' || p.code === 'pin_locked',
  });
  useEffect(() => {
    const metas = [['robots', 'noindex'], ['referrer', 'no-referrer']].map(([name, content]) => {
      const m = document.createElement('meta');
      m.name = name!;
      m.content = content!;
      document.head.appendChild(m);
      return m;
    });
    return () => metas.forEach((m) => m.remove());
  }, []);

  const { view: v, okAt, now } = poll;
  const code = poll.refused?.code;
  // a PIN problem wins over the last data shown; a revoked / expired link (404, 410) wins over everything; only a failed refresh keeps the last view, with a note
  const askPin = code === 'pin_required' || code === 'pin_invalid';
  const locked = code === 'pin_locked';
  const shown = v && isStale(v.current.at, okAt, now) ? asStale(v) : v;
  const day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric' });
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });

  return (
    <main className={cn('mx-auto flex min-h-screen w-full flex-col gap-4 bg-background px-4 py-6 text-foreground print:max-w-none print:p-0', v?.scope === 'report' ? 'max-w-[880px]' : 'max-w-[560px]')} data-testid="shared-page">
      {poll.gone ? (
        <Notice title={S.v.gone} text={S.v.goneP} testId="shared-gone" />
      ) : askPin ? (
        <PinForm S={S} wrong={code === 'pin_invalid'} triesLeft={poll.refused?.triesLeft} length={poll.refused?.pinLength ?? 4} onPin={(p) => { setPin(p); poll.reload(); }} />
      ) : locked ? (
        poll.refused?.blocked ? <Notice title={S.v.blockedH} text={S.v.blocked} testId="shared-blocked" /> : <Notice title={S.v.pinH} text={S.v.locked} testId="shared-locked" />
      ) : !shown && poll.offline ? (
        <section className="rounded-[22px] bg-surface2 p-8 text-center" role="alert"><b className="block text-[1.2rem]">{S.v.stale}</b><p className="m-0 mt-2 text-muted">{S.v.offline}</p><button type="button" className="mt-3 rounded-[10px] border border-border bg-surface px-4 py-2 font-semibold" disabled={poll.loading} onClick={poll.reload}>{S.v.retry}</button></section>
      ) : !shown ? (
        <div className="h-64 animate-pulse rounded-[22px] bg-surface2" aria-hidden="true" />
      ) : (
        <>
          {poll.offline ? <p className="m-0 rounded-[10px] bg-[#FBEFD9] px-3 py-2 text-center text-[0.85rem] text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" role="alert" data-testid="shared-offline">{fill(S.v.refreshFailed, { time: time.format(okAt) })}</p> : null}
          {shown.scope === 'now' ? <NowView v={shown} S={S} lang={lang} now={now} okAt={okAt} /> : <ReportView v={shown} S={S} lang={lang} />}
          <footer className="flex flex-col gap-1 text-center text-[0.75rem] text-muted">
            <span>{S.v.sharedBy}</span>
            {shown.expiresAt ? <span>{fill(S.v.validUntil, { date: day.format(Date.parse(shown.expiresAt)) })}</span> : null}
            <span>{S.v.foot}</span>
          </footer>
        </>
      )}
    </main>
  );
}

function Notice({ title, text, testId }: { title: string; text: string; testId: string }) {
  return <section className="rounded-[22px] bg-surface2 p-8 text-center" data-testid={testId}><b className="block text-[1.3rem]">{title}</b><p className="m-0 mt-2 text-muted">{text}</p></section>;
}

function PinForm({ S, wrong, triesLeft, length, onPin }: { S: ShareText; wrong: boolean; triesLeft: number | undefined; length: number; onPin: (p: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <section className="flex flex-col items-center gap-3 rounded-[22px] bg-surface2 p-8 text-center" data-testid="shared-pin">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-primary-soft text-primary"><Lock aria-hidden="true" className="h-6 w-6" /></span>
      <h1 className="m-0 text-[1.3rem]">{S.v.pinH}</h1>
      <p className="m-0 max-w-[360px] text-muted">{S.v.pinP}</p>
      <form className="flex flex-wrap items-end justify-center gap-2" onSubmit={(e) => { e.preventDefault(); if (value.length === length) onPin(value); }}>
        <label className="grid gap-1 text-left text-[0.8rem] font-semibold">{fill(S.v.pinLabel, { n: length })}
          <Input value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, length))} inputMode="numeric" autoComplete="one-time-code" maxLength={length} className="w-40 text-center font-mono text-[1.4rem] tracking-[0.3em]" data-testid="shared-pin-input" />
        </label>
        <Button type="submit" disabled={value.length !== length} data-testid="shared-pin-go">{S.v.pinGo}</Button>
      </form>
      {wrong ? <p className="m-0 text-[0.9rem] font-semibold text-[#B42A2A]" role="alert">{triesLeft !== undefined ? fill(S.v.pinWrong, { n: triesLeft }) : S.v.pinWrongNoCount}</p> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ current glucose */

function NowView({ v, S, lang, now, okAt }: { v: SharedViewDto; S: ShareText; lang: string; now: number; okAt: number }) {
  const c = v.current;
  const value = c.value !== null && (c.status === 'ok' || c.status === 'low' || c.status === 'high') ? `${fmtValue(c.value, v.units, lang)} ${c.direction ? ARROW[c.direction] ?? '' : ''}` : null;
  const head = S.v[c.status];
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  return (
    <>
      <section className={cn('flex flex-col gap-2 rounded-[22px] p-7 text-center sm:p-9', TONE[c.status])} data-testid="shared-now" data-status={c.status} role="status" aria-live="polite">
        <span className="text-[1rem] font-semibold opacity-90">{v.person}</span>
        {value ? <b className="block text-[3.5rem] font-extrabold leading-none tracking-[-0.03em] sm:text-[4.5rem]">{value}</b> : null}
        <b className="block text-[1.4rem]">{head}</b>
        {c.at ? <span className="text-[0.9rem] opacity-80">{fill(S.v.reading, { ago: ago(c.at, now, S) })}</span> : null}
      </section>
      {v.chart && v.chart.length > 1 ? (
        <section className="rounded-xl border border-border bg-surface p-4" aria-labelledby="shared-chart-h">
          <h2 id="shared-chart-h" className="m-0 mb-2 text-[0.95rem] font-bold">{S.v.chartH}</h2>
          <Chart pts={v.chart} now={now} label={S.v.chartLabel} />
        </section>
      ) : null}
      <p className="m-0 text-center text-[0.75rem] text-muted" data-testid="shared-refreshed">{fill(S.v.refreshed, { time: time.format(okAt) })}</p>
    </>
  );
}

function Chart({ pts, now, label }: { pts: [number, number][]; now: number; label: string }) {
  const W = 600;
  const H = 180;
  const from = now - 3 * 3_600_000;
  const lo = 40;
  const hi = Math.max(300, ...pts.map(([, y]) => y + 20));
  const x = (t: number) => ((t - from) / (now - from)) * W;
  const y = (g: number) => H - ((Math.min(hi, Math.max(lo, g)) - lo) / (hi - lo)) * H;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label} data-testid="shared-chart">
      <rect x={0} y={y(180)} width={W} height={y(70) - y(180)} className="fill-[#1F9D6B]/10" />
      <line x1={0} x2={W} y1={y(70)} y2={y(70)} className="stroke-[#D9534F]/50" strokeDasharray="4 4" />
      <line x1={0} x2={W} y1={y(180)} y2={y(180)} className="stroke-[#F0A93B]/60" strokeDasharray="4 4" />
      <text x={W - 2} y={y(180) - 4} textAnchor="end" className="fill-current text-[11px] opacity-60">180</text>
      <text x={W - 2} y={y(70) + 13} textAnchor="end" className="fill-current text-[11px] opacity-60">70</text>
      <polyline fill="none" className="stroke-primary" strokeWidth={2.5} strokeLinejoin="round" points={pts.map(([t, g]) => `${x(t).toFixed(1)},${y(g).toFixed(1)}`).join(' ')} />
      {pts.map(([t, g]) => <circle key={t} cx={x(t)} cy={y(g)} r={2.5} className={g < 70 ? 'fill-[#D9534F]' : g > 180 ? 'fill-[#F0A93B]' : 'fill-primary'} />)}
    </svg>
  );
}

/* ------------------------------------------------------------------ 14-day report */

function ReportView({ v, S, lang }: { v: SharedViewDto; S: ShareText; lang: string }) {
  const r = v.report!;
  const day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const g = (n: number | null) => (n === null ? '—' : fmtValue(n, v.units, lang));
  const pct = (n: number) => `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(n)}%`;
  const tiles: [string, string, string?][] = [
    [S.v.mean, g(r.mean)],
    [S.v.gmi, r.gmi === null ? '—' : pct(r.gmi)],
    [S.v.cv, r.cv === null ? '—' : pct(r.cv)],
    [S.v.active, pct(r.activePct)],
    [S.v.hypos, String(r.hypos.count), fill(S.v.hyposNote, { night: r.hypos.night, severe: r.hypos.severe })],
  ];
  return (
    <div className="flex flex-col gap-4" data-testid="shared-report">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="text-[0.85rem] text-muted">{v.person}</span>
          <h1 className="m-0 text-[1.8rem] font-extrabold tracking-[-0.03em]">{S.v.reportH}</h1>
          <span className="text-[0.9rem] text-muted">{fill(S.v.period, { from: day.format(Date.parse(r.from)), to: day.format(Date.parse(r.to)) })}</span>
        </div>
        <Button variant="secondary" size="sm" onClick={() => window.print()} className="print:hidden"><Printer aria-hidden="true" className="h-4 w-4" />{S.v.print}</Button>
      </header>
      <section className="rounded-xl border border-border bg-surface p-5" aria-labelledby="shared-tir-h" data-testid="shared-tir">
        <h2 id="shared-tir-h" className="m-0 mb-3 text-[1rem] font-bold">{S.v.tir}</h2>
        <div className="flex h-6 w-full overflow-hidden rounded-full" aria-hidden="true">
          {r.bands.map((b, i) => (b > 0 ? <span key={i} style={{ width: `${b}%`, background: BAND_COLORS[i] }} /> : null))}
        </div>
        <ul className="m-0 mt-3 grid max-w-[420px] list-none gap-1.5 p-0">
          {[...r.bands].map((b, i) => [b, i] as const).reverse().map(([b, i]) => (
            <li key={i} className="flex items-center gap-2 text-[0.9rem]">
              <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: BAND_COLORS[i] }} aria-hidden="true" />
              <span className="flex-1">{S.v.bands[i]}</span>
              <b>{pct(b)}</b>
            </li>
          ))}
        </ul>
      </section>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map(([k, val, note]) => (
          <div key={k} className="rounded-xl border border-border bg-surface p-4">
            <span className="block text-[0.8rem] text-muted">{k}</span>
            <b className="block text-[1.4rem]">{val}</b>
            {note ? <span className="text-[0.75rem] text-muted">{note}</span> : null}
          </div>
        ))}
      </div>
      <section className="rounded-xl border border-border bg-surface p-5" aria-labelledby="shared-agp-h">
        <h2 id="shared-agp-h" className="m-0 mb-3 text-[1rem] font-bold">{S.v.agpH}</h2>
        <Agp agp={r.agp} label={S.v.agpLabel} />
        <ul className="m-0 mt-2 flex list-none flex-wrap gap-4 p-0 text-[0.8rem] text-muted">
          {S.v.agpLegend.map((x, i) => (
            <li key={x} className="flex items-center gap-1.5">
              <span className={cn('inline-block h-2.5 w-5 rounded-sm', i === 0 ? 'bg-primary' : i === 1 ? 'bg-primary/40' : i === 2 ? 'bg-primary/15' : 'border border-[#1F9D6B] bg-[#1F9D6B]/10')} aria-hidden="true" />{x}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Agp({ agp, label }: { agp: ([number, number, number, number, number] | null)[]; label: string }) {
  const W = 720;
  const H = 220;
  const lo = 40;
  const hi = 350;
  const x = (i: number) => (i / 47) * W;
  const y = (g: number) => H - ((Math.min(hi, Math.max(lo, g)) - lo) / (hi - lo)) * H;
  const pts = agp.map((p, i) => (p ? { i, p } : null)).filter((q): q is { i: number; p: [number, number, number, number, number] } => !!q);
  const band = (a: number, b: number) => [...pts.map(({ i, p }) => `${x(i).toFixed(1)},${y(p[b]!).toFixed(1)}`), ...[...pts].reverse().map(({ i, p }) => `${x(i).toFixed(1)},${y(p[a]!).toFixed(1)}`)].join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H + 18}`} className="h-auto w-full" role="img" aria-label={label} data-testid="shared-agp">
      <rect x={0} y={y(180)} width={W} height={y(70) - y(180)} className="fill-[#1F9D6B]/10 stroke-[#1F9D6B]/40" />
      {pts.length > 1 ? (
        <>
          <polygon points={band(0, 4)} className="fill-primary/15" />
          <polygon points={band(1, 3)} className="fill-primary/40" />
          <polyline fill="none" className="stroke-primary" strokeWidth={2.5} points={pts.map(({ i, p }) => `${x(i).toFixed(1)},${y(p[2]).toFixed(1)}`).join(' ')} />
        </>
      ) : null}
      {[0, 6, 12, 18, 24].map((h) => (
        <text key={h} x={(h / 24) * W} y={H + 14} textAnchor={h === 0 ? 'start' : h === 24 ? 'end' : 'middle'} className="fill-current text-[11px] opacity-60">{`${String(h).padStart(2, '0')}:00`}</text>
      ))}
    </svg>
  );
}
