import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { GlucoseItemDto, JournalKind, MeDto } from '@/api/types';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { buttonVariants } from '@/components/ui/button';
import { previewText } from '@/features/account/previews/text';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { cn } from '@/lib/utils';
import { EntryDialog } from './EntryDialog';
import { useAccountMe, useGlucose, useNow } from './hooks';
import { ARROW, ago, chartModel, deltaPer5, fmtDelta, fmtValue, gearRows, personName, statusOf, type GlucoseStatus } from './model';
import { fill, liveText, type LiveText } from './text';

/*
 * "Dziś" (Today) on real data – the layout of the "Moje konto v4" mock-up: person cards, the current value with its
 * change, a chart with meal / insulin / activity markers (and the loop forecast), loop / devices / GMI / CV, time in
 * five ranges, plus the phone and night views. Data: GET /v1/me/glucose (refreshed every minute).
 */

type View = 0 | 1 | 2; // desktop | phone | night
/** the quick-add buttons under the chart, in the order of the copy: meal, insulin note, activity, note */
const QUICK: JournalKind[] = ['meal', 'insulin', 'activity', 'note'];
const RANGES = [3, 6, 12, 24] as const;
const BAND_COLORS = ['#9B1C1C', '#E05A5A', '#16A36E', '#F2B45A', '#B4532A'];
const BAND_OK: ((v: number) => boolean)[] = [(v) => v < 1, (v) => v < 4, (v) => v > 70, (v) => v < 25, (v) => v < 5];
// marker circles in the mock-up colours; a dark letter where white would fall under 4.5:1
const MARK = [
  { bg: '#E39A2E', fg: '#14201E' },
  { bg: '#4F72B8', fg: '#FFFFFF' },
  { bg: '#3FA372', fg: '#14201E' },
];
const TONE: Record<GlucoseStatus, { fg: string; soft: string; hex: string }> = {
  ok: { fg: 'text-g-ok', soft: 'bg-g-ok-bg', hex: '#0B7A52' },
  high: { fg: 'text-g-high', soft: 'bg-g-high-bg', hex: '#9A5B10' },
  low: { fg: 'text-g-low', soft: 'bg-g-low-bg', hex: '#B42A2A' },
  stale: { fg: 'text-g-stale', soft: 'bg-g-stale-bg', hex: '#5F6D70' },
  none: { fg: 'text-g-stale', soft: 'bg-g-stale-bg', hex: '#5F6D70' },
};

function Seg<T extends string | number>({ label, items, value, onChange, format }: { label: string; items: readonly T[]; value: T; onChange: (v: T) => void; format?: (v: T) => string }) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
      {items.map((v) => (
        <button
          key={String(v)}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={cn('whitespace-nowrap rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', v === value ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}
        >
          {format ? format(v) : String(v)}
        </button>
      ))}
    </div>
  );
}

/** everything one person card / the main panel shows, already formatted */
interface Person {
  g: GlucoseItemDto;
  name: string;
  status: GlucoseStatus;
  statusLabel: string;
  value: string | null;
  arrow: string;
  delta: string;
  deltaShort: string;
  trend: string;
  ago: string;
  unit: string;
  staleMin: number;
}

function toPerson(g: GlucoseItemDto, now: number, lang: string, L: LiveText): Person {
  const last = g.readings[g.readings.length - 1];
  const status = statusOf(g, now);
  const unit = g.units === 'mmol' ? L.today.units.mmol : L.today.units.mgdl;
  const staleMin = last ? Math.round((now - last[0]) / 60_000) : 0;
  const d = status === 'stale' ? null : deltaPer5(g);
  const dir = last?.[2] ?? null;
  return {
    g,
    name: personName(g.subdomain),
    status,
    statusLabel: fill(L.today.status[status], { m: staleMin }),
    value: last ? fmtValue(last[1], g.units, lang) : null,
    arrow: status === 'stale' || !dir ? '·' : ARROW[dir],
    delta: d === null ? L.today.noReadings : fill(L.today.deltaPer5, { d: fmtDelta(d, g.units, lang), u: unit }),
    deltaShort: d === null ? L.dash : fill(L.today.deltaShort, { d: fmtDelta(d, g.units, lang) }),
    trend: status === 'stale' ? L.trend.last : dir ? L.trend[dir] : L.trend.none,
    ago: last ? ago(last[0], now, lang) : L.today.status.none,
    unit,
    staleMin,
  };
}

export function TodayPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const L = liveText(lang);
  const s = previewText(lang).today;
  const me = useAccountMe();
  const customer = !!me.data;
  const glucose = useGlucose(customer);
  const now = useNow();
  const [pick, setPick] = useState<string | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>(6);
  const [view, setView] = useState<View>(0);
  const [adding, setAdding] = useState<{ kind: JournalKind; subscriptionId: string } | null>(null);

  const date = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <span className="text-[0.8rem] text-muted">{date.charAt(0).toUpperCase() + date.slice(1)}</span>
        <PageHeading title={s.title} className="!m-0 text-[2rem] font-extrabold tracking-[-0.035em]" />
      </div>
      {glucose.data?.length ? (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-[0.75rem] text-muted">{s.viewsLabel}</span>
          <Seg label={s.viewsLabel} items={[0, 1, 2] as View[]} value={view} onChange={setView} format={(v) => s.views[v]!} />
        </div>
      ) : null}
    </div>
  );

  let body: React.ReactNode;
  if ((me.status === 'loading' && !me.data) || (glucose.status === 'loading' && !glucose.data)) {
    body = (
      <div aria-busy="true" className="flex flex-col gap-4" data-testid="today-loading">
        <p role="status" className="m-0 text-muted">{L.loading}</p>
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  } else if (me.status === 'error' && !me.data) {
    body = <ProblemAlert problem={me.error} onRetry={me.reload} />;
  } else if (glucose.status === 'error' && !glucose.data) {
    body = <ProblemAlert problem={glucose.error} onRetry={glucose.reload} />;
  } else {
    const items = glucose.data ?? [];
    if (!items.length) {
      body = (
        <section className="flex flex-col items-start gap-3 rounded-[18px] border border-border bg-surface p-6" data-testid="today-none">
          <h2 className="m-0 text-[1.1rem] font-bold">{L.today.noneH}</h2>
          <p className="m-0 max-w-[40em] text-muted">{L.today.noneP}</p>
          <Link to="/order/1" className={cn(buttonVariants(), 'no-underline')}>{L.today.noneCta}</Link>
        </section>
      );
    } else {
      const people = items.map((g) => toPerson(g, now, lang, L));
      const p = people.find((x) => x.g.subscriptionId === pick) ?? people[0]!;
      body = view === 0
        ? <Desktop people={people} p={p} setPick={setPick} range={range} setRange={setRange} now={now} lang={lang} L={L} me={me.data ?? null} onAdd={(k) => setAdding({ kind: k, subscriptionId: p.g.subscriptionId })} />
        : <PhoneView people={people} p={p} setPick={setPick} night={view === 2} now={now} lang={lang} L={L} onAdd={(k) => setAdding({ kind: k, subscriptionId: p.g.subscriptionId })} />;
    }
  }

  return (
    <AccountShell current="today" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="today">
        {header}
        {body}
      </div>
      {adding ? <EntryDialog open onOpenChange={(o) => { if (!o) setAdding(null); }} subscriptionId={adding.subscriptionId} initialKind={adding.kind} onSaved={() => undefined} /> : null}
    </AccountShell>
  );
}

function Desktop({ people, p, setPick, range, setRange, now, lang, L, me, onAdd }: { people: Person[]; p: Person; setPick: (id: string) => void; range: number; setRange: (r: (typeof RANGES)[number]) => void; now: number; lang: string; L: LiveText; me: MeDto | null; onAdd: (k: JournalKind) => void }) {
  const s = previewText(lang).today;
  const g = p.g;
  const tone = TONE[p.status];
  const chart = chartModel(g, now, range, L);
  const pct = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 });
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const ticks = [range, (range * 2) / 3, range / 3].map((h) => `−${num.format(h)} h`).concat(s.now, ...(chart.forecast ? [s.plus30] : []));
  const mmol = g.units === 'mmol';
  const axis = [250, 180, 70].map((v) => fmtValue(v, g.units, lang));
  const loop = g.loop && now - g.loop.at < 6 * 3_600_000 ? g.loop : null;
  const gear = gearRows(g, now, lang, L);
  const lastIns = !loop ? [...g.treatments].reverse().find((x) => x.kind === 'insulin') : undefined;
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  const st = g.stats14 && g.stats14.readings > 0 ? g.stats14 : null;
  const instance = me?.instances?.find((x) => x.subscription.id === g.subscriptionId)?.instance ?? null;
  const notRunning = instance && instance.state !== 'online' && instance.state !== 'provisioning';
  const letter = (k: number) => s.legend[k]!.charAt(0);

  return (
    <>
      <div role="group" aria-label={s.peopleLabel} className="flex flex-wrap gap-3">
        {people.map((q) => {
          const qt = TONE[q.status];
          const on = q.g.subscriptionId === g.subscriptionId;
          return (
            <button
              key={q.g.subscriptionId}
              type="button"
              aria-pressed={on}
              onClick={() => setPick(q.g.subscriptionId)}
              data-testid={`today-person-${q.g.subdomain}`}
              className={cn('flex min-w-0 flex-[1_1_220px] items-center gap-3 rounded-2xl border-2 bg-surface px-4 py-3.5 text-left text-foreground', on ? 'border-foreground' : 'border-border')}
            >
              <span aria-hidden="true" className={cn('grid h-[38px] w-[38px] shrink-0 place-items-center rounded-full font-bold', qt.soft, qt.fg)}>{q.name.charAt(0)}</span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[0.95rem] font-bold">{q.name}</span>
                <span className="text-[0.75rem] text-muted">{q.ago}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5">
                <span className={cn('whitespace-nowrap text-[1.5rem] font-extrabold tracking-[-0.03em]', qt.fg)}>{q.value ?? L.dash} {q.value ? q.arrow : ''}</span>
                <span className="whitespace-nowrap text-[0.7rem] text-muted">{q.deltaShort}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-5">
        <section className="flex min-w-0 flex-[2_1_500px] flex-col gap-[18px] rounded-[18px] border border-border bg-surface p-5 sm:p-6" aria-label={p.name}>
          {g.unreachable ? (
            <p role="status" data-testid="today-unreachable" className="m-0 rounded-xl bg-g-high-bg px-3.5 py-3 text-[0.8rem] font-semibold text-g-high">{L.today.unreachable}</p>
          ) : null}
          {p.status === 'stale' ? (
            <Link to="/dashboard/people" data-testid="today-stale" className="flex flex-wrap justify-between gap-3 rounded-xl bg-g-low-bg px-3.5 py-3 text-[0.8rem] font-semibold text-g-low no-underline hover:text-g-low">
              <span>{fill(L.today.staleBanner, { m: p.staleMin })}</span>
              <span className="whitespace-nowrap">{L.today.check}</span>
            </Link>
          ) : null}
          {p.status === 'none' ? (
            <div className="flex flex-col gap-2" data-testid="today-empty">
              <h2 className="m-0 text-[1.1rem] font-bold">{notRunning ? L.today.stoppedH : L.today.emptyH}</h2>
              <p className="m-0 max-w-[40em] text-[0.9rem] text-muted">{notRunning ? L.today.stoppedP : g.fetchedAt ? L.today.emptyP : L.today.waiting}</p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex flex-wrap items-end gap-3.5">
                  <span data-testid="today-value" className={cn('text-[3.75rem] font-extrabold leading-[0.85] tracking-[-0.06em] sm:text-[4.75rem]', tone.fg)}>{p.value}</span>
                  <div className="flex flex-col gap-[5px] pb-0.5">
                    <span className={cn('self-start whitespace-nowrap rounded-full px-[9px] py-[3px] text-[0.75rem] font-bold', tone.fg, tone.soft)}>{p.statusLabel}</span>
                    <span className="text-[1.125rem] font-bold sm:whitespace-nowrap">{p.arrow} {p.delta}</span>
                    <span className="text-[0.8rem] text-muted sm:whitespace-nowrap">{p.unit} · {p.trend} · {p.ago}</span>
                  </div>
                </div>
                <Seg label={s.rangeLabel} items={RANGES} value={range as (typeof RANGES)[number]} onChange={setRange} format={(v) => `${v} h`} />
              </div>

              <div className="flex gap-2.5">
                <div aria-hidden="true" className={cn('relative h-[200px] shrink-0 text-[0.75rem] text-muted', mmol ? 'w-8' : 'w-7')}>
                  <span className="absolute right-0 top-[15px] -translate-y-1/2">{axis[0]}</span>
                  <span className="absolute right-0 top-[92px] -translate-y-1/2">{axis[1]}</span>
                  <span className="absolute right-0 top-[177px] -translate-y-1/2">{axis[2]}</span>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="relative h-[200px]" role="img" aria-label={fill(L.today.chartAlt, { h: range })}>
                    <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="absolute inset-0 block h-full w-full overflow-visible">
                      <defs>
                        <linearGradient id="gh-today-area" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0" stopColor="var(--chart-line)" stopOpacity=".22" />
                          <stop offset="1" stopColor="var(--chart-line)" stopOpacity="0" />
                        </linearGradient>
                      </defs>
                      <line x1="0" y1="15" x2="600" y2="15" stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />
                      <line x1="0" y1="190" x2="600" y2="190" stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />
                      <rect x="0" y="92" width="600" height="85" rx="8" fill="var(--chart-band)" />
                      {chart.area ? <path d={chart.area} fill="url(#gh-today-area)" /> : null}
                      <path data-testid="today-line" d={chart.line} fill="none" stroke="var(--chart-line)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                      {chart.forecast ? <path data-testid="today-forecast" d={chart.forecast} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" strokeDasharray="2 6" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : null}
                    </svg>
                    {chart.markers.map((m, i) => (
                      <span
                        key={i}
                        title={m.title}
                        data-testid="today-marker"
                        className="absolute grid h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-[0.7rem] font-extrabold shadow-[0_0_0_2px_var(--surface)]"
                        style={{ left: `${(m.x / 600) * 100}%`, top: `calc(${m.y / 2}% - 20px)`, background: MARK[m.kind]!.bg, color: MARK[m.kind]!.fg }}
                      >
                        {letter(m.kind)}
                      </span>
                    ))}
                    {chart.last ? (
                      <span
                        className="absolute -ml-[7px] -mt-[7px] h-3.5 w-3.5 rounded-full bg-[var(--chart-line)] shadow-[0_0_0_3px_var(--surface),0_2px_6px_rgba(14,107,94,0.35)]"
                        style={{ left: `${(chart.last.x / 600) * 100}%`, top: `${chart.last.y / 2}%` }}
                      />
                    ) : null}
                  </div>
                  <div aria-hidden="true" data-testid="today-ticks" className="flex justify-between text-[0.7rem] text-muted">
                    {ticks.map((x) => <span key={x}>{x}</span>)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-[0.75rem] text-muted">
                {s.legend.map((l, i) => (
                  <span key={l} className="flex items-center gap-1.5"><span aria-hidden="true" className="h-3.5 w-3.5 rounded-full" style={{ background: MARK[i]!.bg }} />{l}</span>
                ))}
                {chart.forecast && loop ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="w-4 border-t-2 border-dotted border-[var(--chart-line)]" />{s.forecast.replace('AAPS', loop.app)}</span> : null}
              </div>
            </>
          )}

          <div className="flex flex-col gap-2 border-t border-border pt-3.5">
            <div className="flex flex-wrap gap-2">
              {s.actions.map((a, i) => (
                <button key={a} type="button" onClick={() => onAdd(QUICK[i] ?? 'note')} data-testid={`today-add-${QUICK[i] ?? 'note'}`} className="h-9 whitespace-nowrap rounded-[10px] border border-border bg-surface px-3.5 text-[0.8rem] font-semibold hover:bg-surface2">
                  {a}
                </button>
              ))}
            </div>
            <span className="text-[0.75rem] text-g-high [text-wrap:pretty]">{s.actionsNote}</span>
          </div>
        </section>

        <section className="flex min-w-0 flex-[1_1_280px] flex-col gap-3" aria-label={s.gearH}>
          {loop ? (
            <div className="flex flex-col gap-3.5 rounded-2xl bg-[#14201E] p-[18px] text-[#F6F4EF] dark:border dark:border-white/10" data-testid="today-loop">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#8FA09C]">{s.loopH} · {loop.app}</span>
                <span className="flex items-center gap-1.5 text-[0.75rem] text-[#7FDCB5]"><span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-[#3FB68B]" />{ago(loop.at, now, lang)}</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-0.5"><span className="text-[0.75rem] text-[#8FA09C]">{s.loop[0]}</span><span className="text-[1.25rem] font-bold">{loop.iob !== null ? fill(L.today.iob, { n: num.format(loop.iob) }) : L.dash}</span></div>
                <div className="flex flex-col gap-0.5"><span className="text-[0.75rem] text-[#8FA09C]">{s.loop[1]}</span><span className="text-[1.25rem] font-bold">{loop.cob !== null ? fill(L.today.cob, { n: loop.cob }) : L.dash}</span></div>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[0.75rem] text-[#8FA09C]">{s.loop[2]}</span>
                <span className="text-[0.95rem] font-semibold">{loop.basalRate !== null && loop.basalMinutesLeft ? fill(L.today.basal, { r: num.format(loop.basalRate), m: loop.basalMinutesLeft }) : L.today.basalNone}</span>
              </div>
            </div>
          ) : null}
          {lastIns ? (
            <div className="flex flex-col gap-1 rounded-2xl border border-border bg-surface p-4">
              <span className="text-[0.75rem] text-muted">{s.lastIns}</span>
              <span className="text-[0.95rem] font-bold">{fill(L.today.lastIns, { u: num.format(lastIns.insulin ?? 0), time: time.format(lastIns.at) })}</span>
            </div>
          ) : null}
          <div className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface p-[18px]" data-testid="today-gear">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-muted">{s.gearH}</span>
              <Link to="/dashboard/gear" className="text-[0.75rem] font-semibold">{s.details}</Link>
            </div>
            {gear.length ? gear.map((r) => (
              <div key={r.key} className="flex flex-col gap-[5px]">
                <div className="flex justify-between gap-2.5 text-[0.8rem]"><span className="text-muted">{r.label}</span><span className="whitespace-nowrap font-bold">{r.value}</span></div>
                <div aria-hidden="true" className="h-[5px] overflow-hidden rounded-[3px] bg-surface2"><div className="h-full" style={{ width: `${r.fill}%`, background: r.warn ? '#E39A2E' : 'var(--primary)' }} /></div>
                {r.note ? <span className={cn('text-[0.75rem] font-semibold', r.warn ? 'text-g-high' : 'text-muted')}>{r.note}</span> : null}
              </div>
            )) : <p className="m-0 text-[0.8rem] text-muted">{L.today.gear.none}</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1 rounded-2xl border border-border bg-surface px-4 py-3.5"><span className="text-[0.75rem] text-muted">{s.gmi}</span><span data-testid="today-gmi" className="text-[1.375rem] font-extrabold tracking-[-0.03em]">{st?.gmi != null ? pct.format(st.gmi / 100) : L.dash}</span></div>
            <div className="flex flex-col gap-1 rounded-2xl border border-border bg-surface px-4 py-3.5"><span className="text-[0.75rem] text-muted">{s.cv}</span><span className="text-[1.375rem] font-extrabold tracking-[-0.03em]">{st?.cv != null ? pct.format(st.cv / 100) : L.dash}</span></div>
          </div>
        </section>
      </div>

      <section className="flex flex-col gap-4 rounded-[18px] border border-border bg-surface px-5 py-[22px] sm:px-6" aria-labelledby="today-tir-h">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="today-tir-h" className="m-0 text-[0.95rem] font-bold">{s.tirH}</h2>
          <span className="text-[0.75rem] text-muted">{st ? fill(L.today.sensorActive, { p: pct.format(Math.min(1, st.readings / st.expected)) }) : s.tirP}</span>
        </div>
        {st ? (
          <>
            <div aria-hidden="true" className="flex h-3.5 gap-0.5 overflow-hidden rounded-[7px]">
              {st.bands.map((v, i) => <div key={i} style={{ width: `${Math.max(v, 0.6)}%`, background: BAND_COLORS[i] }} />)}
            </div>
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-3 p-0" data-testid="today-bands">
              {st.bands.map((v, i) => {
                const ok = BAND_OK[i]!(v);
                return (
                  <li key={i} className="flex flex-col gap-[3px]">
                    <span className="flex items-center gap-1.5 text-[0.75rem] text-muted"><span aria-hidden="true" className="h-2 w-2 rounded-[2px]" style={{ background: BAND_COLORS[i] }} />{s.bands[i]}</span>
                    <span className="text-[1.375rem] font-extrabold tracking-[-0.03em]">{pct.format(v / 100)}</span>
                    <span className={cn('text-[0.75rem] font-semibold', ok ? 'text-g-ok' : 'text-g-high')}>{s.goal} {s.targets[i]} · {ok ? s.ok : s.off}</span>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="m-0 text-[0.85rem] text-muted">{L.today.noStats}</p>
        )}
      </section>
    </>
  );
}

/** Phone (and night) view of the same screen, as in the mock-up – a fixed-size device illustration. */
function PhoneView({ people, p, setPick, night, now, lang, L, onAdd }: { people: Person[]; p: Person; setPick: (id: string) => void; night: boolean; now: number; lang: string; L: LiveText; onAdd: (k: JournalKind) => void }) {
  const s = previewText(lang).today;
  const g = p.g;
  const chart = chartModel(g, now, 6, L);
  const clock = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(now);
  // night colours are the mock-up's, lifted where needed so that every text keeps ≥ 4.5:1 on black
  const ph = night
    ? { bg: '#000000', fg: '#E5574C', muted: '#D0463B', chipMuted: '#E0675E', num: '#FF453A', line: '#C7372D', band: 'rgba(255,69,58,.10)', card: '#120403', border: '#2A0B09', title: s.phone.nightTitle, desc: s.phone.nightDesc }
    : { bg: '#F6F4EF', fg: '#14201E', muted: '#5F6D70', chipMuted: '#5F6D70', num: TONE[p.status].hex, line: '#0E6B5E', band: '#DDEEE6', card: '#FFFFFF', border: '#E7E3DA', title: s.phone.dayTitle, desc: s.phone.dayDesc };
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const gear = gearRows(g, now, lang, L);
  const loop = g.loop && now - g.loop.at < 6 * 3_600_000 ? g.loop : null;
  const chips = [
    ...(loop ? [{ k: `${loop.app} · ${ago(loop.at, now, lang)}`, v: `${loop.iob !== null ? fill(L.today.iob, { n: num.format(loop.iob) }) : L.dash} · ${loop.cob !== null ? fill(L.today.cob, { n: loop.cob }) : L.dash}` }] : []),
    ...gear.filter((r) => r.key === 'sensor' || r.key === 'phone').map((r) => ({ k: r.label, v: r.value })),
  ].slice(0, 2);
  return (
    <div className="flex flex-wrap items-center justify-center gap-10 py-2">
      <div
        data-testid={night ? 'today-phone-night' : 'today-phone-day'}
        className="flex h-[740px] w-[360px] max-w-full flex-col overflow-hidden rounded-[46px] border-[10px] border-[#0B0F0E] shadow-[0_30px_60px_-30px_rgba(20,32,30,0.45)]"
        style={{ background: ph.bg }}
      >
        <div className="flex justify-between px-[26px] pt-3.5 text-[0.8rem] font-bold" style={{ color: ph.fg }}>
          <span>{clock}</span>
          <span aria-hidden="true" className="-mt-1 h-[22px] w-[70px] rounded-xl bg-[#0B0F0E]" />
          <span aria-hidden="true">●●●</span>
        </div>
        <div role="group" aria-label={s.peopleLabel} className="flex gap-1.5 px-[18px] pt-[18px]">
          {people.map((q) => {
            const on = q.g.subscriptionId === g.subscriptionId;
            return (
              <button
                key={q.g.subscriptionId}
                type="button"
                aria-pressed={on}
                onClick={() => setPick(q.g.subscriptionId)}
                className="h-[34px] min-w-0 flex-1 truncate rounded-full border px-1 text-[0.8rem] font-bold"
                style={{
                  background: on ? (night ? '#2A0B09' : '#14201E') : 'transparent',
                  color: on ? (night ? '#FF453A' : '#FFFFFF') : night ? '#D0463B' : '#4A5654',
                  borderColor: night ? '#2A0B09' : on ? '#14201E' : '#E1DCD1',
                }}
              >
                {q.name}
              </button>
            );
          })}
        </div>
        <div className="flex flex-col gap-0.5 px-6 pt-[26px]">
          <span className="text-[0.875rem] font-semibold" style={{ color: ph.muted }}>{p.name} · {p.ago}</span>
          <div className="flex items-end gap-2.5">
            <span className="text-[6.5rem] font-extrabold leading-[0.9] tracking-[-0.06em] min-[400px]:text-[7.5rem]" style={{ color: ph.num }}>{p.value ?? L.dash}</span>
            {p.value ? <span className="pb-3 text-[2.5rem] font-bold" style={{ color: ph.num }}>{p.arrow}</span> : null}
          </div>
          <span className="text-[1.125rem] font-bold" style={{ color: ph.fg }}>{p.delta}</span>
          <span className="text-[0.8rem]" style={{ color: ph.muted }}>{p.unit} · {p.statusLabel}</span>
        </div>
        <div className="px-[18px] pt-[22px]" aria-hidden="true">
          <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="block h-[130px] w-full overflow-visible">
            <rect x="0" y="92" width="600" height="85" rx="10" fill={ph.band} />
            <path d={chart.line} fill="none" stroke={ph.line} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            {chart.forecast ? <path d={chart.forecast} fill="none" stroke={ph.line} strokeWidth="2.5" strokeDasharray="2 6" vectorEffect="non-scaling-stroke" /> : null}
          </svg>
        </div>
        <div className="flex flex-col gap-2 p-[18px]">
          {chips.map((c) => (
            <div key={c.k} className="flex justify-between gap-2.5 rounded-[14px] border px-3.5 py-3 text-[0.8rem]" style={{ background: ph.card, borderColor: ph.border, color: ph.fg }}>
              <span style={{ color: ph.chipMuted }}>{c.k}</span>
              <span className="text-right font-bold">{c.v}</span>
            </div>
          ))}
        </div>
        <div className="flex-1" />
        <div className="flex gap-2 px-[18px] pb-[22px]">
          {s.phone.actions.map((a, i) => (
            <button key={a} type="button" onClick={() => onAdd(i === 0 ? 'meal' : 'note')} className="h-12 flex-1 rounded-[14px] border text-[0.875rem] font-bold" style={{ background: ph.card, borderColor: ph.border, color: ph.fg }}>{a}</button>
          ))}
        </div>
      </div>
      <div className="flex flex-[0_1_300px] flex-col gap-3">
        <h2 className="m-0 text-[1.125rem] font-bold tracking-[-0.02em]">{ph.title}</h2>
        <p className="m-0 text-[0.875rem] leading-relaxed text-muted [text-wrap:pretty]">{ph.desc}</p>
        <p className="m-0 text-[0.75rem] text-muted">{s.phone.note}</p>
      </div>
    </div>
  );
}
